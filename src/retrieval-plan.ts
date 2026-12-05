/**
 * Layered retrieval plan (R63 / Q01, Q06-Q11, Q18).
 *
 * 一条共享流水线，自动注入（prestep）与显式工具（memory_recall）只在入参和
 * 输出形态上不同，排序逻辑相同：
 *
 *   L0 normalize  剥注入信封 / 流程令牌 / 通用词 / 工具噪声（纯函数）
 *   L1 rules      BM25+IDF 候选 + 三道门（词数/索引/分数；legacy 可回滚）
 *   L2 rerank     仅 topK 白名单；shadow；失败保持 L1；只否决/重排不新增
 *   L3 dedupe     跨轮 id + 近重复 + 同集合限流
 *   L4 budget     token 估算；共享预算；优先高相关记忆
 *   L5 observe    结构化诊断只落 id/hash，不落正文
 *
 * Host-free：本模块不依赖 DSH 宿主，smoke 可直接跑。
 * @module supermemory/retrieval-plan
 */
import {
  recallMemories, tokenize,
  type RecallItem, type RecallOptions,
} from './recall.ts'
import { titleSignalWeight } from './metadata-quality.ts'
import {
  listCollections, recallEntriesWithCollections,
  type CollectionMatch,
} from './memory-collections.ts'
import {
  estimateTokens, extractToolEvidence, hashText, isFlowToken, isGenericTerm, normalizeSpace, stripEnvelope,
} from './retrieval-vocab.ts'
import type { Memory, MemoryCollection } from './schema.ts'
import type { Store } from './store.ts'

export type RetrievalProfile = 'legacy' | 'balanced' | 'strict'
export type RetrievalScenario = 'prestep' | 'tool'
export type QueryQuality = 'ok' | 'short' | 'generic-only' | 'empty'

export interface WeightedTerm {
  term: string
  weight: number
  source: 'intent' | 'evidence'
}

export interface NormalizedQuery {
  raw: string
  normalized: string
  tokens: string[]
  intentTerms: string[]
  evidenceTerms: string[]
  terms: WeightedTerm[]
  /** Explicit recall may fall back to generic tokens when intent is empty. */
  fallbackTerms: string[]
  quality: QueryQuality
  removed: { envelope: boolean; flow: string[]; generic: string[] }
}

/** L0: strip envelopes, flow ids, generic words; separate intent from tool evidence. */
export function normalizeRetrievalQuery(
  text: string,
  options: { evidence?: string; evidenceWeight?: number; maxChars?: number; maxTokens?: number; scenario?: RetrievalScenario } = {},
): NormalizedQuery {
  const maxChars = Math.max(64, options.maxChars ?? 2000)
  const maxTokens = Math.max(8, options.maxTokens ?? 200)
  const rawText = String(text ?? '')
  const stripped = stripEnvelope(rawText).slice(0, maxChars)
  const normalized = normalizeSpace(stripped)
  const allTokens = tokenize(normalized)
  const flow: string[] = []
  const generic: string[] = []
  const intentTerms: string[] = []
  for (const token of allTokens) {
    if (isFlowToken(token)) { flow.push(token); continue }
    if (isGenericTerm(token)) { generic.push(token); continue }
    if (!intentTerms.includes(token)) intentTerms.push(token)
    if (intentTerms.length >= maxTokens) break
  }
  const fallbackTerms = [...new Set(allTokens.filter((token) => !isFlowToken(token)))].slice(0, maxTokens)
  const evidenceText = options.evidence ? extractToolEvidence(options.evidence, 600) : ''
  const evidenceTokens = tokenize(evidenceText)
  const evidenceTerms: string[] = []
  for (const token of evidenceTokens) {
    if (isFlowToken(token) || isGenericTerm(token)) continue
    if (!evidenceTerms.includes(token)) evidenceTerms.push(token)
    if (evidenceTerms.length >= Math.min(40, maxTokens)) break
  }
  const terms: WeightedTerm[] = intentTerms.map((term) => ({ term, weight: 1, source: 'intent' as const }))
  const evidenceWeight = Math.max(0.05, Math.min(0.6, options.evidenceWeight ?? 0.35))
  for (const term of evidenceTerms) {
    const existing = terms.find((candidate) => candidate.term === term)
    if (existing) continue
    terms.push({ term, weight: evidenceWeight, source: 'evidence' })
  }
  const quality: QueryQuality = intentTerms.length >= 2
    ? 'ok'
    : intentTerms.length === 1
      ? 'short'
      : allTokens.length === 0 || (flow.length > 0 && generic.length === 0)
        ? 'empty'
        : 'generic-only'
  return {
    raw: rawText,
    normalized,
    tokens: allTokens,
    intentTerms,
    evidenceTerms,
    terms,
    fallbackTerms,
    quality,
    removed: { envelope: stripped !== rawText.trim(), flow, generic },
  }
}

export interface CorpusStats { n: number; avgdl: number; df: Map<string, number>; lengths: Map<string, number> }

/** Build per-workspace corpus statistics. Callers pass only this workspace's memories. */
export function buildCorpusStats(memories: Array<[string, Memory]>): CorpusStats {
  const df = new Map<string, number>()
  const lengths = new Map<string, number>()
  let total = 0
  for (const [id, memory] of memories) {
    const tokens = [
      ...tokenize(memory.title ?? ''),
      ...tokenize((memory.keywords ?? []).join(' ')),
      ...tokenize(memory.text ?? ''),
    ]
    lengths.set(id, tokens.length)
    total += tokens.length
    for (const term of new Set(tokens)) df.set(term, (df.get(term) ?? 0) + 1)
  }
  return { n: memories.length, avgdl: memories.length > 0 ? total / memories.length : 0, df, lengths }
}

function idfOf(term: string, stats: CorpusStats): number {
  const n = stats.n
  const df = stats.df.get(term) ?? 0
  if (n <= 0 || df <= 0) return 0
  return Math.log(1 + (n - df + 0.5) / (df + 0.5))
}

function bagOf(text: string): Map<string, number> {
  const bag = new Map<string, number>()
  for (const token of tokenize(text)) bag.set(token, (bag.get(token) ?? 0) + 1)
  return bag
}

export interface ScoreDetail {
  raw: number
  normalized: number
  direct: number
  distinctTerms: number
  intentDistinctTerms: number
  titleHits: number
  tagHits: number
  bodyHits: number
  bodyDeep: boolean
  titleIsBody: boolean
  reasons: string[]
}

const BM25_K1 = 1.2
const BM25_B = 0.75

/** L1 rule score: field-weighted BM25 over title/tags/body (title ×4 / tags ×3 / body ×1). */
export function scoreEntryBm25(memory: Memory, query: NormalizedQuery, stats: CorpusStats): ScoreDetail {
  const titleBag = bagOf(memory.title ?? '')
  const tagBag = bagOf((memory.keywords ?? []).join(' '))
  const bodyBag = bagOf(memory.text ?? '')
  const docLength = [...titleBag.values()].reduce((sum, value) => sum + value, 0)
    + [...tagBag.values()].reduce((sum, value) => sum + value, 0)
    + [...bodyBag.values()].reduce((sum, value) => sum + value, 0)
  const avgdl = stats.avgdl > 0 ? stats.avgdl : Math.max(1, docLength)
  // Same single predicate as legacy rawScore (metadata-quality.ts): a short fact
  // whose title restates the body contributes no title weight, so the same words
  // are never counted as both title ×4 and body ×1.
  const titleIsBody = titleSignalWeight(memory.title, memory.text) === 0
  let raw = 0
  let maxRaw = 0
  let distinctTerms = 0
  let intentDistinctTerms = 0
  let titleHits = 0
  let tagHits = 0
  let bodyHits = 0
  let bodyDeep = false
  for (const term of query.terms) {
    const titleTf = titleBag.get(term.term) ?? 0
    const tagTf = tagBag.get(term.term) ?? 0
    const bodyTf = bodyBag.get(term.term) ?? 0
    const idf = idfOf(term.term, stats)
    maxRaw += term.weight * 4 * idf
    if (titleTf === 0 && tagTf === 0 && bodyTf === 0) continue
    distinctTerms += 1
    if (term.source === 'intent') intentDistinctTerms += 1
    if (titleTf > 0) titleHits += 1
    if (tagTf > 0) tagHits += 1
    if (bodyTf > 0) bodyHits += 1
    if (bodyTf >= 2) bodyDeep = true
    // One field per term (highest available); the title copy of a short fact
    // must not double-count the same words as the body.
    let tf = 0
    let weight = 0
    if (titleTf > 0 && !titleIsBody) { tf = titleTf; weight = 4 }
    else if (tagTf > 0) { tf = tagTf; weight = 3 }
    else if (bodyTf > 0) { tf = bodyTf; weight = 1 }
    if (tf === 0) continue
    const saturation = (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + BM25_B * (docLength / Math.max(1, avgdl))))
    raw += term.weight * weight * idf * saturation
  }
  const normalized = maxRaw > 0 ? raw / maxRaw : 0
  const reasons: string[] = []
  if (titleHits > 0) reasons.push('title')
  if (tagHits > 0) reasons.push('tags')
  if (bodyHits > 0) reasons.push('body')
  if (titleIsBody) reasons.push('title=body-no-double-count')
  return {
    raw,
    normalized,
    direct: raw,
    distinctTerms,
    intentDistinctTerms,
    titleHits,
    tagHits,
    bodyHits,
    bodyDeep,
    titleIsBody,
    reasons,
  }
}

function decay(createdAt: number, now: number, halfLifeDays: number): number {
  const ageDays = Math.max(0, (now - createdAt) / 86_400_000)
  return Math.pow(0.5, ageDays / Math.max(1, halfLifeDays))
}

export interface PlanItem extends RecallItem {
  directScore: number
  collectionBoost: number
  collectionId: string
  collectionTitle: string
  collectionTags: string[]
  reason: string
  fingerprint: string
}

export interface RankedCollection extends CollectionMatch {
  sharedTerms: string[]
  dimensions: number
}

/** Stage 1 (balanced): only collections sharing >=2 non-generic terms / >=2 dimensions. */
export function rankCollectionsForQuery(
  collections: Array<[string, MemoryCollection]>,
  query: NormalizedQuery,
  profile: RetrievalProfile = 'balanced',
  limit = 3,
): RankedCollection[] {
  const terms = query.intentTerms.length > 0 ? query.intentTerms : query.fallbackTerms
  if (terms.length === 0) return []
  const matches: RankedCollection[] = []
  for (const [collectionId, row] of collections) {
    if (row.status === 'archived') continue
    const titleBag = bagOf(row.title ?? '')
    const tagBag = bagOf((row.keywords ?? []).join(' '))
    const bodyBag = bagOf(row.summary ?? '')
    const sharedTerms: string[] = []
    let score = 0
    let dimensions = 0
    let titleHit = 0
    let tagHit = 0
    let bodyHit = 0
    for (const term of terms) {
      const inTitle = titleBag.has(term)
      const inTags = tagBag.has(term)
      const inBody = bodyBag.has(term)
      if (!inTitle && !inTags && !inBody) continue
      sharedTerms.push(term)
      if (inTitle) { titleHit += 1; score += 4 }
      if (inTags) { tagHit += 1; score += 3 }
      if (inBody) { bodyHit += 1; score += 1 }
    }
    if (titleHit > 0) dimensions += 1
    if (tagHit > 0) dimensions += 1
    if (bodyHit > 0) dimensions += 1
    const strict = profile === 'strict'
    const minShared = strict ? 2 : 2
    if (sharedTerms.length < minShared || dimensions < 2) continue
    const tier = score >= (strict ? 3.2 : 2.4) && dimensions >= 2 ? 'high' : score >= 1 ? 'medium' : 'low'
    if (tier === 'low') continue
    matches.push({ collectionId, title: row.title, keywords: [...(row.keywords ?? [])], score, tier, sharedTerms, dimensions })
  }
  matches.sort((left, right) => right.score - left.score || right.sharedTerms.length - left.sharedTerms.length)
  return matches.slice(0, Math.max(1, Math.min(limit, 8)))
}

function tokensFor(item: RecallItem): number {
  return estimateTokens(item.text) + estimateTokens(item.title ?? '') + estimateTokens((item.keywords ?? []).join(' ')) + 2
}

function shingles(text: string): Set<string> {
  const normalized = normalizeSpace(text).toLowerCase()
  const out = new Set<string>()
  for (let index = 0; index + 2 < normalized.length; index += 1) out.add(normalized.slice(index, index + 3))
  return out
}

/** Near-duplicate: >=0.85 3-gram Jaccard, or a near-identical normalized body. */
export function isNearDuplicate(left: string, right: string): boolean {
  const a = normalizeSpace(left).toLowerCase()
  const b = normalizeSpace(right).toLowerCase()
  if (!a || !b) return false
  if (a === b) return true
  const shorter = a.length <= b.length ? a : b
  const longer = a.length <= b.length ? b : a
  if (shorter.length >= 24 && longer.includes(shorter) && shorter.length / longer.length >= 0.85) return true
  const sa = shingles(a)
  const sb = shingles(b)
  if (sa.size === 0 || sb.size === 0) return false
  let intersection = 0
  for (const shingle of sa) if (sb.has(shingle)) intersection += 1
  return intersection / Math.max(sa.size, sb.size) >= 0.85
}

export interface RetrievalDiagnostics {
  queryHash: string
  queryTokens: number
  intentTokens: number
  candidateCount: number
  gateRejected: { distinct: number; index: number; score: number; total: number }
  collectionsMatched: number
  rerank: { status: string; changed: number }
  injected: Array<{ id: string; score: number; collectionBoost: number; reason: string }>
  abstained: boolean
  reason: string
  budgetUsedTokens: number
}

export interface RetrievalDecision {
  abstained: boolean
  reason: string
  profile: RetrievalProfile
}

export interface PlanResult {
  items: PlanItem[]
  collections: RankedCollection[]
  query: NormalizedQuery
  decision: RetrievalDecision
  diagnostics: RetrievalDiagnostics
  rerank: { status: string; changed: number; shadowOrder?: string[] }
}

export interface RerankPolicy {
  enabled: boolean
  shadow: boolean
  topK: number
  timeoutMs: number
  minCandidates: number
  tieRatio: number
  minQueryTokens: number
  sendBody: boolean
  vetoBelow: number
}

export const DEFAULT_RERANK_POLICY: RerankPolicy = {
  enabled: false,
  shadow: true,
  topK: 8,
  timeoutMs: 3000,
  minCandidates: 4,
  tieRatio: 0.25,
  minQueryTokens: 6,
  sendBody: false,
  vetoBelow: 1,
}

export interface RerankRequestItem {
  id: string
  title: string
  tags: string[]
  collection?: string
  body?: string
}

export interface RerankRequest {
  query: string
  items: RerankRequestItem[]
}

export type RerankRunner = (request: RerankRequest) => Promise<unknown>

export interface RerankVerdict { id: string; relevance: number; reason?: string }

export interface RerankOutcome { status: string; changed: number; items: PlanItem[]; shadowOrder?: string[] }

/** Should this request call the model? Cheap, deterministic trigger. */
export function shouldRerank(items: PlanItem[], query: NormalizedQuery, policy: RerankPolicy): boolean {
  if (!policy.enabled) return false
  if (items.length < Math.max(2, policy.minCandidates)) return false
  if (query.intentTerms.length >= Math.max(1, policy.minQueryTokens)) return true
  const first = items[0]?.directScore ?? 0
  const second = items[1]?.directScore ?? 0
  if (first <= 0) return false
  return (first - second) / first <= Math.max(0, policy.tieRatio)
}

/** Build the ONLY data the model may see: no body unless explicitly enabled. */
export function buildRerankRequest(query: NormalizedQuery, items: PlanItem[], policy: RerankPolicy): RerankRequest {
  const topK = Math.max(1, Math.min(policy.topK, 16))
  return {
    query: query.normalized.slice(0, 200),
    items: items.slice(0, topK).map((item) => ({
      id: item.memoryId,
      title: item.title ?? '',
      tags: [...(item.keywords ?? [])],
      ...(item.collectionTitle ? { collection: item.collectionTitle } : {}),
      ...(policy.sendBody ? { body: String(item.text ?? '').slice(0, 200) } : {}),
    })),
  }
}

/** Validate model output: integer relevance 0-3, ids must be in the whitelist. */
export function parseRerankAnswer(raw: unknown, allowedIds: ReadonlySet<string>): RerankVerdict[] | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const holder = raw as { scores?: unknown; items?: unknown; verdicts?: unknown }
  const list = Array.isArray(raw) ? raw : Array.isArray(holder.scores) ? holder.scores : Array.isArray(holder.items) ? holder.items : Array.isArray(holder.verdicts) ? holder.verdicts : undefined
  if (!list || list.length === 0) return undefined
  const out: RerankVerdict[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const row = entry as { id?: unknown; relevance?: unknown; score?: unknown; reason?: unknown }
    const id = typeof row.id === 'string' ? row.id : ''
    const value = typeof row.relevance === 'number' ? row.relevance : typeof row.score === 'number' ? row.score : Number.NaN
    if (!id || !allowedIds.has(id) || !Number.isInteger(value) || value < 0 || value > 3) continue
    out.push({ id, relevance: value, ...(typeof row.reason === 'string' && row.reason ? { reason: row.reason.slice(0, 120) } : {}) })
  }
  return out.length > 0 ? out : undefined
}

/** Apply verdicts: only removes (relevance <= vetoBelow) or reorders existing items. */
export function applyRerank(items: PlanItem[], verdicts: readonly RerankVerdict[], policy: RerankPolicy): { items: PlanItem[]; changed: number } {
  const order = new Map(verdicts.map((verdict, index) => [verdict.id, { relevance: verdict.relevance, index }]))
  const kept = items.filter((item) => {
    const verdict = order.get(item.memoryId)
    // "vetoBelow" is the score a verdict must REACH to stay; default 1 keeps
    // relevance 1-3 and vetoes only 0. A higher value is stricter.
    return !verdict || verdict.relevance >= Math.max(1, policy.vetoBelow)
  })
  const scoreOf = (item: PlanItem): number => order.get(item.memoryId)?.relevance ?? -1
  const before = items.map((item) => item.memoryId).join('>')
  const sorted = [...kept].sort((left, right) => scoreOf(right) - scoreOf(left) || items.indexOf(left) - items.indexOf(right))
  const after = sorted.map((item) => item.memoryId).join('>')
  return { items: sorted, changed: before === after ? 0 : Math.abs(items.length - sorted.length) + 1 }
}

/** Tiny TTL+LRU cache for rerank verdicts; never stores bodies. */
export function createRerankCache(options: { ttlMs?: number; max?: number; now?: () => number } = {}) {
  const ttl = Math.max(1000, options.ttlMs ?? 3_600_000)
  const max = Math.max(1, options.max ?? 500)
  const map = new Map<string, { at: number; verdicts: RerankVerdict[] }>()
  const now = options.now ?? Date.now
  return {
    get(key: string): RerankVerdict[] | undefined {
      const hit = map.get(key)
      if (!hit) return undefined
      if (now() - hit.at > ttl) { map.delete(key); return undefined }
      map.delete(key); map.set(key, hit)
      return hit.verdicts
    },
    set(key: string, verdicts: RerankVerdict[]): void {
      map.delete(key)
      map.set(key, { at: now(), verdicts })
      while (map.size > max) { const oldest = map.keys().next(); if (oldest.done) break; map.delete(oldest.value) }
    },
    size(): number { return map.size },
  }
}

export type RerankCache = ReturnType<typeof createRerankCache>

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rerank-timeout')), Math.max(1, timeoutMs))
    promise.then((value) => { clearTimeout(timer); resolve(value) }, (error) => { clearTimeout(timer); reject(error) })
  })
}

/** L2: conditional rerank. Failure NEVER falls back to noise; it keeps L1 order. */
export async function rerankPlan(
  items: PlanItem[],
  query: NormalizedQuery,
  policy: RerankPolicy,
  options: { runner?: RerankRunner; cache?: RerankCache } = {},
): Promise<RerankOutcome> {
  if (!policy.enabled) return { status: 'disabled', changed: 0, items }
  if (!options.runner) return { status: 'unavailable', changed: 0, items }
  if (!shouldRerank(items, query, policy)) return { status: 'not-triggered', changed: 0, items }
  const topK = Math.max(1, Math.min(policy.topK, 16))
  const head = items.slice(0, topK)
  const allowed = new Set(head.map((item) => item.memoryId))
  const cache = options.cache
  const cacheKey = hashText(query.normalized + '|' + head.map((item) => item.memoryId + ':' + item.fingerprint).join(','))
  let verdicts = cache?.get(cacheKey)
  let status = 'applied'
  if (!verdicts) {
    try {
      const request = buildRerankRequest(query, items, policy)
      const raw = await withTimeout(options.runner(request), policy.timeoutMs)
      // A runner that yields nothing (no model / call failed / non-JSON answer
      // from the adapter) is a FAILED call, not a malformed verdict: keep L1.
      if (raw === undefined || raw === null) return { status: 'failed', changed: 0, items }
      const parsed = parseRerankAnswer(raw, allowed)
      if (!parsed) return { status: 'invalid', changed: 0, items }
      verdicts = parsed
      cache?.set(cacheKey, parsed)
    } catch (error) {
      status = String((error as Error)?.message ?? '').includes('timeout') ? 'timeout' : 'failed'
      return { status, changed: 0, items }
    }
  }
  const applied = applyRerank(items, verdicts, policy)
  if (policy.shadow) {
    return { status: 'shadow', changed: 0, items, shadowOrder: applied.items.map((item) => item.memoryId) }
  }
  return { status, changed: applied.changed, items: applied.items }
}

export interface RecallPlanOptions {
  profile?: RetrievalProfile
  scenario?: RetrievalScenario
  limit?: number
  minScore?: number
  halfLifeDays?: number
  now?: number
  /** Shared TOKEN budget (Q11); the caller may pass remaining tokens. */
  budgetTokens?: number
  excludeIds?: Iterable<string>
  recentIds?: Iterable<string>
  evidence?: string
  evidenceWeight?: number
  rerankPolicy?: Partial<RerankPolicy>
  rerankRunner?: RerankRunner
  rerankCache?: RerankCache
}

function planItemOf(item: RecallItem, extra: Partial<PlanItem> = {}): PlanItem {
  const fingerprint = hashText(normalizeSpace(item.text).toLowerCase(), 8)
  return {
    ...item,
    directScore: item.score,
    collectionBoost: 0,
    collectionId: '',
    collectionTitle: '',
    collectionTags: [],
    reason: 'legacy',
    fingerprint,
    ...extra,
  }
}

function diagnosticsOf(
  query: NormalizedQuery,
  items: PlanItem[],
  decision: RetrievalDecision,
  extra: {
    candidateCount: number;
    gateRejected: RetrievalDiagnostics['gateRejected'];
    collectionsMatched: number;
    rerank: { status: string; changed: number };
  },
): RetrievalDiagnostics {
  return {
    queryHash: hashText(query.normalized, 8),
    queryTokens: query.terms.length,
    intentTokens: query.intentTerms.length,
    candidateCount: extra.candidateCount,
    gateRejected: extra.gateRejected,
    collectionsMatched: extra.collectionsMatched,
    rerank: extra.rerank,
    injected: items.map((item) => ({ id: item.memoryId, score: Math.round(item.score * 1000) / 1000, collectionBoost: item.collectionBoost, reason: item.reason })),
    abstained: decision.abstained,
    reason: decision.reason,
    budgetUsedTokens: items.reduce((sum, item) => sum + estimateTokens(item.text), 0),
  }
}

/** Select the fallback terms explicit recall may use when the intent is generic. */
function effectiveTerms(query: NormalizedQuery, scenario: RetrievalScenario): NormalizedQuery {
  if (scenario !== 'tool') return query
  if (query.terms.length > 0) return query
  if (query.fallbackTerms.length === 0) return query
  return {
    ...query,
    terms: query.fallbackTerms.map((term) => ({ term, weight: 0.5, source: 'intent' as const })),
    quality: 'generic-only',
  }
}

function gateFor(
  detail: ScoreDetail,
  profile: RetrievalProfile,
  scenario: RetrievalScenario,
): { pass: boolean; reason: string } {
  if (scenario === 'tool') {
    if (detail.distinctTerms === 0) return { pass: false, reason: 'no-term-hit' }
    return { pass: true, reason: detail.titleHits + detail.tagHits > 0 ? 'index' : 'body-weak' }
  }
  if (detail.intentDistinctTerms < 2) return { pass: false, reason: 'min-distinct' }
  const index = detail.titleHits + detail.tagHits
  const strict = profile === 'strict'
  if (strict) {
    if (index < 1) return { pass: false, reason: 'index-gate' }
  } else if (index < 1 && !detail.bodyDeep) {
    return { pass: false, reason: 'index-gate' }
  }
  const floor = strict ? 0.22 : 0.08
  if (detail.normalized < floor) return { pass: false, reason: 'score-gate' }
  return { pass: true, reason: detail.titleHits + detail.tagHits > 0 ? 'index' : 'body-deep' }
}

/** L3: cross-turn id dedupe + near-duplicate + per-collection cap. */
export function dedupePlanItems(
  items: PlanItem[],
  options: { excludeIds?: Iterable<string>; recentIds?: Iterable<string>; collectionCap?: number } = {},
): PlanItem[] {
  const excluded = new Set<string>(options.excludeIds ?? [])
  for (const id of options.recentIds ?? []) excluded.add(id)
  const collectionCap = Math.max(1, options.collectionCap ?? 3)
  const kept: PlanItem[] = []
  const perCollection = new Map<string, number>()
  for (const item of items) {
    if (excluded.has(item.memoryId)) continue
    if (kept.some((existing) => isNearDuplicate(existing.text, item.text))) continue
    if (item.collectionId) {
      const used = perCollection.get(item.collectionId) ?? 0
      if (used >= collectionCap) continue
      perCollection.set(item.collectionId, used + 1)
    }
    kept.push(item)
  }
  return kept
}

/** L4: shared budget by demand and relevance; never a fixed 70% split. */
export interface BudgetDemand { key: string; demand: number; relevance?: number }
export function allocateSharedBudget(total: number, groups: readonly BudgetDemand[]): Map<string, number> {
  const totalInt = Math.max(0, Math.floor(total))
  const allocations = new Map<string, number>()
  const remainingGroups = groups.map((group) => ({ ...group, demand: Math.max(0, Math.floor(group.demand)), relevance: Math.max(0, Math.min(1, group.relevance ?? 0.5)) }))
  let remaining = totalInt
  for (let pass = 0; pass < 4 && remaining > 0; pass += 1) {
    const active = remainingGroups.filter((group) => group.demand > 0)
    if (active.length === 0) break
    const weights = active.map((group) => Math.max(0.15, group.demand) * (0.35 + group.relevance))
    const sum = weights.reduce((left, right) => left + right, 0)
    let granted = 0
    active.forEach((group, index) => {
      const share = Math.floor(remaining * weights[index] / Math.max(1, sum))
      const current = allocations.get(group.key) ?? 0
      const add = Math.max(0, Math.min(group.demand - current, share))
      if (add > 0) { allocations.set(group.key, current + add); group.demand -= add; granted += add }
    })
    remaining -= granted
    if (granted === 0) break
  }
  for (const group of groups) if (!allocations.has(group.key)) allocations.set(group.key, 0)
  return allocations
}

/** Fit already-ranked items into a TOKEN budget; drops tail items, never clips silently. */
export function fitPlanItemsToBudget(items: PlanItem[], budgetTokens: number): PlanItem[] {
  if (!budgetTokens || budgetTokens <= 0) return items
  const kept: PlanItem[] = []
  let used = 0
  for (const item of items) {
    const cost = tokensFor(item)
    if (kept.length > 0 && used + cost > budgetTokens) break
    kept.push(item)
    used += cost
  }
  return kept
}

/**
 * Shared orchestration for auto injection and explicit tool recall.
 * Differences are inputs/outputs only: profile, scenario, limits, rerank.
 */
export async function planRecall(
  store: Store,
  workspaceKey: string,
  queryText: string,
  options: RecallPlanOptions = {},
): Promise<PlanResult> {
  const profile = options.profile ?? 'balanced'
  const scenario = options.scenario ?? 'prestep'
  const now = options.now ?? Date.now()
  const query = effectiveTerms(normalizeRetrievalQuery(queryText, {
    ...(options.evidence ? { evidence: options.evidence } : {}),
    ...(options.evidenceWeight !== undefined ? { evidenceWeight: options.evidenceWeight } : {}),
    scenario,
  }), scenario)
  const collections = listCollections(store, workspaceKey)
  const memories: Array<[string, Memory]> = []
  for (const entry of store.memories.entries()) {
    if (entry[1].workspaceKey !== workspaceKey || entry[1].status !== 'active') continue
    memories.push(entry)
  }
  const baseOptions: RecallOptions = {
    limit: Math.max(1, Math.min(50, options.limit ?? 8)),
    minScore: options.minScore ?? 1,
    halfLifeDays: options.halfLifeDays ?? 14,
    now,
  }
  const policy: RerankPolicy = { ...DEFAULT_RERANK_POLICY, ...(options.rerankPolicy ?? {}) }
  const reject = { distinct: 0, index: 0, score: 0, total: 0 }

  if (profile === 'legacy') {
    let items: PlanItem[]
    let legacyCollections: CollectionMatch[] = []
    if (scenario === 'tool' && collections.length > 0) {
      const legacy = recallEntriesWithCollections(collections, memories, queryText, baseOptions)
      items = legacy.items.map((item) => planItemOf(item, {
        directScore: item.directScore,
        collectionId: item.collectionId,
        collectionTitle: item.collectionTitle,
        collectionTags: item.collectionTags,
        reason: 'legacy-collection',
      }))
      legacyCollections = legacy.collections
    } else {
      items = recallMemories(memories, queryText, baseOptions).map((item) => planItemOf(item, { reason: 'legacy' }))
    }
    items = dedupePlanItems(items, {
      ...(options.excludeIds ? { excludeIds: options.excludeIds } : {}),
      ...(options.recentIds ? { recentIds: options.recentIds } : {}),
    })
    const rerank = await rerankPlan(items, query, policy, {
      ...(options.rerankRunner ? { runner: options.rerankRunner } : {}),
      ...(options.rerankCache ? { cache: options.rerankCache } : {}),
    })
    items = rerank.items
    items = fitPlanItemsToBudget(items, options.budgetTokens ?? 0)
    const decision: RetrievalDecision = { abstained: items.length === 0, reason: items.length === 0 ? 'legacy-empty' : 'legacy', profile }
    return {
      items,
      collections: legacyCollections.map((match) => ({ ...match, sharedTerms: [], dimensions: 0 })),
      query,
      decision,
      diagnostics: diagnosticsOf(query, items, decision, {
        candidateCount: memories.length,
        gateRejected: reject,
        collectionsMatched: legacyCollections.length,
        rerank: { status: rerank.status, changed: rerank.changed },
      }),
      rerank: { status: rerank.status, changed: rerank.changed, ...(rerank.shadowOrder ? { shadowOrder: rerank.shadowOrder } : {}) },
    }
  }

  if (scenario === 'prestep' && query.quality !== 'ok') {
    const decision: RetrievalDecision = { abstained: true, reason: 'query-' + query.quality, profile }
    return {
      items: [], collections: [], query, decision,
      diagnostics: diagnosticsOf(query, [], decision, { candidateCount: memories.length, gateRejected: reject, collectionsMatched: 0, rerank: { status: 'not-run', changed: 0 } }),
      rerank: { status: 'not-run', changed: 0 },
    }
  }
  if (query.terms.length === 0) {
    const decision: RetrievalDecision = { abstained: true, reason: 'query-empty', profile }
    return {
      items: [], collections: [], query, decision,
      diagnostics: diagnosticsOf(query, [], decision, { candidateCount: memories.length, gateRejected: reject, collectionsMatched: 0, rerank: { status: 'not-run', changed: 0 } }),
      rerank: { status: 'not-run', changed: 0 },
    }
  }
  const stats = buildCorpusStats(memories)
  const ranked = rankCollectionsForQuery(collections, query, profile, 3)
  const boostByCollection = new Map(ranked.map((match) => [match.collectionId, match]))
  let items: PlanItem[] = []
  let gatedOut = 0
  for (const [memoryId, memory] of memories) {
    const detail = scoreEntryBm25(memory, query, stats)
    const gate = gateFor(detail, profile, scenario)
    if (!gate.pass) {
      gatedOut += 1
      if (gate.reason === 'min-distinct') reject.distinct += 1
      else if (gate.reason === 'index-gate') reject.index += 1
      else reject.score += 1
      continue
    }
    const collection = memory.collectionId ? boostByCollection.get(memory.collectionId) : undefined
    const collectionBoost = collection ? Math.min(collection.score, 12) * 0.5 : 0
    items.push({
      memoryId,
      title: memory.title ?? '',
      text: memory.text,
      score: (detail.direct + collectionBoost) * decay(memory.createdAt, now, baseOptions.halfLifeDays),
      createdAt: memory.createdAt,
      keywords: memory.keywords ?? [],
      directScore: detail.direct,
      collectionBoost,
      collectionId: collection?.collectionId ?? '',
      collectionTitle: collection?.title ?? '',
      collectionTags: collection ? [...collection.keywords] : [],
      reason: gate.reason + ':' + detail.reasons.join('+'),
      fingerprint: hashText(normalizeSpace(memory.text).toLowerCase(), 8),
    })
  }
  reject.total = gatedOut
  items.sort((left, right) => right.score - left.score || right.directScore - left.directScore || right.createdAt - left.createdAt)
  if (items.length === 0) {
    const decision: RetrievalDecision = { abstained: true, reason: 'no-candidate-after-gates', profile }
    return {
      items: [], collections: ranked, query, decision,
      diagnostics: diagnosticsOf(query, [], decision, { candidateCount: memories.length, gateRejected: reject, collectionsMatched: ranked.length, rerank: { status: 'not-run', changed: 0 } }),
      rerank: { status: 'not-run', changed: 0 },
    }
  }
  items = dedupePlanItems(items, {
    ...(options.excludeIds ? { excludeIds: options.excludeIds } : {}),
    ...(options.recentIds ? { recentIds: options.recentIds } : {}),
    collectionCap: 3,
  })
  items = items.slice(0, baseOptions.limit)
  const rerank = await rerankPlan(items, query, policy, {
    ...(options.rerankRunner ? { runner: options.rerankRunner } : {}),
    ...(options.rerankCache ? { cache: options.rerankCache } : {}),
  })
  items = rerank.items
  items = fitPlanItemsToBudget(items, options.budgetTokens ?? 0)
  const decision: RetrievalDecision = {
    abstained: items.length === 0,
    reason: items.length === 0 ? 'dedupe-or-rerank-veto' : scenario === 'tool' ? 'explicit-broad' : 'selected',
    profile,
  }
  return {
    items,
    collections: ranked,
    query,
    decision,
    diagnostics: diagnosticsOf(query, items, decision, {
      candidateCount: memories.length,
      gateRejected: reject,
      collectionsMatched: ranked.length,
      rerank: { status: rerank.status, changed: rerank.changed },
    }),
    rerank: { status: rerank.status, changed: rerank.changed, ...(rerank.shadowOrder ? { shadowOrder: rerank.shadowOrder } : {}) },
  }
}

/** Shadow comparison for legacy rollback: compute balanced but inject legacy. */
export async function shadowCompare(
  store: Store,
  workspaceKey: string,
  queryText: string,
  options: RecallPlanOptions = {},
): Promise<{ legacy: PlanResult; balanced: PlanResult }> {
  const legacy = await planRecall(store, workspaceKey, queryText, { ...options, profile: 'legacy' })
  const balanced = await planRecall(store, workspaceKey, queryText, { ...options, profile: 'balanced' })
  return { legacy, balanced }
}

/** Compact one-line diagnostic for logs (no body). */
export function renderDiagnosticLine(diagnostics: RetrievalDiagnostics): string {
  return JSON.stringify({
    q: diagnostics.queryHash,
    qt: diagnostics.queryTokens,
    it: diagnostics.intentTokens,
    cand: diagnostics.candidateCount,
    reject: diagnostics.gateRejected,
    coll: diagnostics.collectionsMatched,
    rerank: diagnostics.rerank,
    abstain: diagnostics.abstained,
    reason: diagnostics.reason,
    ids: diagnostics.injected.map((item) => item.id),
    tok: diagnostics.budgetUsedTokens,
  })
}

