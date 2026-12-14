/**
 * Branch purpose and relevance-driven reuse (R63 / Q12-Q17).
 *
 * This module is the PURE decision layer for branch lifecycle. It answers three
 * questions without any host dependency:
 *
 *  1. What is this branch FOR? ({@link PurposeProfile}, a stable, deterministic
 *     duty fingerprint derived from the task kind, deliverable, file scope and
 *     CJK-aware tokens — NOT from a model call and NOT from the first title).
 *  2. Is a NEW task a continuation of that duty, or merely related? Topic
 *     similarity and task continuity are scored SEPARATELY (Q12/Q14): high topic
 *     + high continuity is an automatic continuation; high topic + low
 *     continuity is a different duty (new branch + handoff summary); weak topic
 *     or unclear purpose is a fresh branch.
 *  3. Which candidate wins when several are eligible? Continuity, purpose
 *     consistency, scope/deliverable relevance; lastActive is only the tie-break
 *     (Q17 cross-hub sharing goes through the same gates).
 *
 * Hard gates evaluated BEFORE any score (Q13/Q16):
 *  - busy (an open dispatch) is never auto-reused;
 *  - the latest terminal dispatch must be healthy ('delivered'); known
 *    failed/interrupted branches are never auto-reused;
 *  - the capability profile must be satisfied and identical ('' = legacy
 *    unknown, allowed but flagged for a capability re-apply on live reuse);
 *  - the branch purpose must be clear and not explicitly sealed.
 *
 * Q15 (final decision): reuse COUNT is deliberately NOT a gate. A branch reused
 * many times stays eligible as long as it is healthy and the task is a genuine
 * same-duty continuation; the count is recorded for observation only and there
 * is no maximum. Explicit sealing remains available for a human decision.
 *
 * Grey zone policy (Q14/Q15): when the result is neither a clear continuation
 * nor a clear weak match, the decision is NEW + handoff summary + a structured
 * observation entry. The model is never asked to second-guess the call in the
 * same turn.
 *
 * Zero-migration compatibility: legacy members have no purpose/capability
 * fields. Their purpose is DERIVED from the member title / latest dispatch task;
 * an unknown capability or unknown health is allowed (flagged), so old media
 * keeps working and only known-bad states are excluded.
 * @module supermemory/branch-purpose
 */
import type { Dispatch, TopicSet } from './schema.ts'
import type { Store } from './store.ts'
import { compareDispatchesNewestFirst, isOpenDispatch } from './hub-branches.ts'

/** Rule version: bump it when tokenisation/derivation changes (old keys fade). */
export const PURPOSE_RULE_VERSION = 'r63-v1'

/** Topic similarity above this is "high" (same subject). */
export const TOPIC_HIGH_THRESHOLD = 0.5
/** Below this the new task is weakly related to the set/branch. */
export const TOPIC_LOW_THRESHOLD = 0.2
/** Continuity above this is a direct follow-up of the same duty. */
export const CONTINUITY_HIGH_THRESHOLD = 0.7
/** Age is OBSERVED only (Q17): older than this logs a warning, never a gate. */
export const AGE_OBSERVATION_DAYS = 30
/** Context size is OBSERVED only (Q17): larger than this logs a warning. */
export const CONTEXT_OBSERVATION_CHARS = 120000

export type PurposeSource = 'explicit' | 'derived' | 'stored'

/** A branch's stable duty fingerprint. */
export interface PurposeProfile {
  version: string
  /** Deterministic key: same duty -> same key (kind+deliverable+scope+top tokens). */
  key: string
  /** Human-readable duty label, e.g. "修复 · src · full". */
  label: string
  /** Task nature (fix / feature / refactor / review / release / docs / test / verify / general). */
  kind: string
  /** What the task must produce (code / tests / docs / release / analysis / unknown). */
  deliverable: string
  /** Normalised file-directory scope (top two segments, sorted). */
  scope: string[]
  /** CJK-aware tokens (bigrams for Han runs; ASCII words >= 2 chars). */
  tokens: string[]
  source: PurposeSource
}

/** Inputs for purpose derivation. */
export interface PurposeInput {
  task: string
  /** Fallback text when the task is empty (member title / stored label). */
  title?: string
  /** Dispatch nature ('verify' when the hub used kind:'verify'). */
  kind?: string
  capability?: string
  topicTags?: readonly string[]
  /** Explicit purpose declared by the hub (integration: memory_dispatch.purpose). */
  explicit?: string
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/
const TOKEN_RE = /[\p{L}\p{N}_]+/gu

/** Generic phrases removed before tokenising (they never identify a duty). */
const STOP_PHRASES: readonly string[] = [
  '以及', '并且', '这个', '那个', '这些', '那些', '需要', '可以', '进行', '一下',
  '继续', '接着', '然后', '已经', '现在', '任务', '需求', '内容', '部分', '相关',
  '问题', '使用', '通过', '支持', '结果', '信息', '时间', '用户', '工作',
]

/** ASCII words too generic to identify a duty. */
const ASCII_STOP: ReadonlySet<string> = new Set([
  'the', 'and', 'for', 'with', 'task', 'please', 'code', 'use', 'add', 'update',
  'fix', 'a', 'an', 'of', 'to', 'in', 'on', 'by', 'is', 'are', 'be', 'it',
  'this', 'that', 'new', 'old',
])

/** Single Han characters that carry no duty signal on their own. */
const CHAR_STOP: ReadonlySet<string> = new Set([
  '的', '了', '和', '与', '及', '在', '是', '把', '对', '从', '到', '为', '这', '那',
  '个', '些', '上', '下', '中', '里', '我', '你', '他', '她', '们', '都', '就', '还',
  '也', '又', '很', '更', '最', '被', '让', '给', '用', '做', '把', '呢', '吧', '啊',
])

/** Lower-case and strip generic phrases (longest first so overlaps cannot mangle). */
function normalizeText(text: string): string {
  let out = String(text ?? '').toLowerCase()
  const phrases = [...STOP_PHRASES].sort((left, right) => right.length - left.length)
  for (const phrase of phrases) out = out.split(phrase).join(' ')
  return out
}

/**
 * CJK-aware tokenizer: Han runs become bigrams (a single Han char is dropped,
 * unless part of a mixed run handled as ASCII), Latin/number runs become
 * lower-case words of length >= 2. Bigrams are what makes "修构建" and
 * "修构建 甲" share the same duty tokens (the ordinal suffix is dropped).
 */
export function tokenize(text: string): string[] {
  const source = normalizeText(text)
  const out: string[] = []
  const seen = new Set<string>()
  const push = (token: string): void => {
    if (!token || seen.has(token)) return
    seen.add(token)
    out.push(token)
  }
  const flushCjk = (run: string): void => {
    if (run.length < 2) return
    for (let index = 0; index + 1 < run.length; index += 1) {
      const bigram = run.slice(index, index + 2)
      if (CHAR_STOP.has(bigram[0]) && CHAR_STOP.has(bigram[1])) continue
      push(bigram)
    }
  }
  const flushAscii = (run: string): void => {
    const token = run.toLowerCase()
    if (token.length >= 2 && !ASCII_STOP.has(token)) push(token)
  }
  let cjkRun = ''
  let asciiRun = ''
  const flushAll = (): void => {
    flushCjk(cjkRun)
    flushAscii(asciiRun)
    cjkRun = ''
    asciiRun = ''
  }
  TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TOKEN_RE.exec(source)) !== null) {
    for (const char of match[0]) {
      if (CJK_RE.test(char)) {
        flushAscii(asciiRun)
        asciiRun = ''
        cjkRun += char
      } else {
        flushCjk(cjkRun)
        cjkRun = ''
        asciiRun += char
      }
    }
    flushAll()
  }
  return out
}

/** File paths mentioned in a task -> normalised top-two directory scopes. */
export function extractFileScope(task: string): string[] {
  const text = String(task ?? '')
  const pattern = /(?:[A-Za-z]:)?[\\/]?(?:[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.-]+/g
  const out = new Set<string>()
  let match: RegExpExecArray | null
  pattern.lastIndex = 0
  while ((match = pattern.exec(text)) !== null) {
    const raw = match[0]
      .replace(/\\/g, '/')
      .replace(/^[A-Za-z]:\//, '')
      .replace(/^\.\//, '')
      .replace(/^\/+/, '')
    const parts = raw.split('/').filter(Boolean)
    if (parts.length === 0) continue
    const last = parts[parts.length - 1]
    const dirs = parts.length > 1 && /\.[A-Za-z0-9]+$/.test(last) ? parts.slice(0, -1) : parts
    const key = dirs.slice(0, 2).join('/').toLowerCase()
    if (key) out.add(key)
  }
  return [...out].sort()
}

const KIND_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ['verify', /(^|\s)verify|验证(?!码)|验收/iu],
  ['fix', /修复|修正|修好|修一下|修|修改|解决|缺陷|故障|报错|错误|异常|卡死|卡住|失效|bug|regression|回归/iu],
  ['feature', /实现|新增|添加|增加|支持|开发|功能|补齐|补全|完善|优化|改进|美化|调整|feat|implement/iu],
  ['refactor', /重构|整理|清理|拆分|迁移|refactor/iu],
  ['review', /评审|审阅|复核|盘点|调研|分析|排查|检查|定位|诊断|查明|查看|review/iu],
  ['release', /发布|打包|版本|上线|release|tag/iu],
  ['docs', /文档|说明|readme|注释|docs?/iu],
  ['test', /测试|用例|冒烟|smoke|单测/iu],
]

/** Classify a task's nature (fix / feature / ... / general). */
export function classifyKind(task: string, explicitKind?: string): string {
  if (explicitKind === 'verify') return 'verify'
  if (explicitKind === 'test') return 'test'
  const text = String(task ?? '')
  for (const [kind, pattern] of KIND_RULES) if (pattern.test(text)) return kind
  return 'general'
}

/** Classify what the task must produce (code / tests / docs / release / analysis / unknown). */
export function classifyDeliverable(task: string, kind: string): string {
  const text = String(task ?? '')
  if (/文档|说明|readme|注释|docs?/iu.test(text)) return 'docs'
  if (/测试|用例|冒烟|smoke|单测/iu.test(text)) return 'tests'
  if (/发布|打包|上线|release|tag/iu.test(text)) return 'release'
  if (/评审|审阅|复核|盘点|调研|分析|方案|排查|检查|定位|诊断|查明/iu.test(text)) return 'analysis'
  if (kind === 'fix' || kind === 'feature' || kind === 'refactor') return 'code'
  return 'unknown'
}

const KIND_LABEL: Readonly<Record<string, string>> = {
  verify: '验证',
  fix: '修复',
  feature: '实现',
  refactor: '重构',
  review: '评审',
  release: '发布',
  docs: '文档',
  test: '测试',
  general: '任务',
}

/** Short, bounded text (code-point safe enough for labels). */
function clip(text: string, max: number): string {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (value.length <= max) return value
  return value.slice(0, Math.max(0, max - 1)) + '…'
}

/** FNV-1a 32-bit; deterministic across processes (stable purpose keys). */
export function stableHash(input: string): string {
  let hash = 0x811c9dc5
  const text = String(input ?? '')
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Derive the stable duty profile of one task.
 *
 * The key deliberately EXCLUDES the capability profile: capability consistency
 * is a separate hard gate (Q16), so the same duty keeps one key across a
 * capability change instead of silently splitting the branch identity.
 */
export function derivePurpose(input: PurposeInput): PurposeProfile {
  const task = String(input.task ?? '').trim()
  const title = String(input.title ?? '').trim()
  const basis = task || title
  const kind = classifyKind(basis, input.kind)
  const deliverable = classifyDeliverable(basis, kind)
  const scope = extractFileScope(basis)
  const explicit = String(input.explicit ?? '').replace(/\s+/g, ' ').trim()
  const tokens = tokenize((explicit ? explicit + ' ' : '') + basis + ' ' + title)
  const keyTokens = [...new Set(tokens)].sort().slice(0, 3).join(',')
  // When the caller explicitly declares a purpose (e.g. memory_dispatch.purpose),
  // hash that explicit declaration directly so two tasks carrying the same
  // explicit purpose always share one stable purposeKey regardless of wording
  // differences in their task bodies.
  const key = explicit
    ? 'p1-exp-' + stableHash(explicit.toLowerCase())
    : 'p1-' + stableHash([PURPOSE_RULE_VERSION, kind, deliverable, scope.join(','), keyTokens].join('|'))
  // Label prefers the topic keyword that actually appears in the task (readable
  // and stable), then the file scope, then the first substantive token.
  const matchedTag = (input.topicTags ?? [])
    .map((tag) => String(tag ?? '').trim())
    .find((tag) => tag.length >= 2 && basis.includes(tag))
  const labelToken = matchedTag || (scope.length > 0 ? scope[0] : (tokens.length > 0 ? tokens[0] : ''))
  const label = explicit
    ? clip(explicit, 60)
    : clip((KIND_LABEL[kind] ?? kind) + (labelToken ? ' · ' + labelToken : ''), 60)
  return {
    version: PURPOSE_RULE_VERSION,
    key,
    label,
    kind,
    deliverable,
    scope,
    tokens,
    source: explicit ? 'explicit' : 'derived',
  }
}

/** Is the purpose specific enough to gate reuse on? (Q13: unclear -> new) */
export function purposeClarity(profile: PurposeProfile | undefined): boolean {
  if (!profile) return false
  if (profile.source === 'explicit' && profile.label.trim().length >= 2) return true
  if (profile.tokens.length === 0) return false
  return profile.kind !== 'general' || profile.deliverable !== 'unknown' || profile.scope.length > 0
}

/** Rebuild a stored purpose (member/dispatch row) without model calls. */
export function purposeFromStored(input: {
  purpose?: string
  purposeKey?: string
  purposeKind?: string
  purposeScope?: readonly string[]
  purposeDeliverable?: string
  fallbackTask?: string
  fallbackTitle?: string
  kind?: string
  topicTags?: readonly string[]
}): PurposeProfile | undefined {
  const label = String(input.purpose ?? '').trim()
  const storedKey = String(input.purposeKey ?? '').trim()
  if (!label && !storedKey) return undefined
  const basis = [label, input.fallbackTitle, input.fallbackTask].filter((part) => String(part ?? '').trim()).join(' ')
  // Self-heal legacy stored rows that recorded 'general'/'unknown' under older
  // narrower rules: re-classify from the stored label/title/task when generic.
  const storedKind = String(input.purposeKind ?? '').trim()
  const kind = storedKind && storedKind !== 'general' ? storedKind : classifyKind(basis, input.kind)
  const storedDeliverable = String(input.purposeDeliverable ?? '').trim()
  const deliverable = storedDeliverable && storedDeliverable !== 'unknown'
    ? storedDeliverable
    : classifyDeliverable(basis, kind)
  const storedScope = (input.purposeScope ?? []).map((part) => String(part).toLowerCase()).filter(Boolean).sort()
  const scope = storedScope.length > 0 ? storedScope : extractFileScope(basis)
  const tokens = tokenize(basis)
  const keyTokens = [...new Set(tokens)].sort().slice(0, 3).join(',')
  const key = storedKey || ('p1-' + stableHash([PURPOSE_RULE_VERSION, kind, deliverable, scope.join(','), keyTokens].join('|')))
  return {
    version: PURPOSE_RULE_VERSION,
    key,
    label: label || clip((KIND_LABEL[kind] ?? kind) + (scope[0] ? ' · ' + scope[0] : ''), 60),
    kind,
    deliverable,
    scope,
    tokens,
    source: 'stored',
  }
}

/** Ledger facts of one branch, read from the dispatch table. */
export interface BranchLedgerRow {
  status: Dispatch['status']
  failureIgnoredAt?: number
  task: string
  capability: string
  purpose: string
  purposeKey: string
  hubSessionId: string
  at: number
}

export interface BranchLedgerFacts {
  branchSessionId: string
  dispatches: number
  openDispatches: number
  latest?: BranchLedgerRow
  lastTerminal?: BranchLedgerRow
  /** Up to 5 most recent dispatch tasks for this branch (retains multi-turn vocabulary). */
  recentTasks: string[]
  hubs: string[]
  lastActivityAt: number
}

function rowAt(row: Dispatch): number {
  return Math.max(Number(row.updatedAt) || 0, Number(row.createdAt) || 0)
}

/** Collect the durable ledger facts of one branch (pure read). */
export function branchLedgerFacts(store: Store | undefined, branchSessionId: string): BranchLedgerFacts {
  const facts: BranchLedgerFacts = {
    branchSessionId,
    dispatches: 0,
    openDispatches: 0,
    recentTasks: [],
    hubs: [],
    lastActivityAt: 0,
  }
  if (!store || !branchSessionId) return facts
  let latestRow: Dispatch | undefined
  let lastTerminalRow: Dispatch | undefined
  const matchedRows: Dispatch[] = []
  for (const [, row] of store.dispatches.entries()) {
    if (String(row.branchSessionId ?? '') !== branchSessionId) continue
    matchedRows.push(row)
    const at = rowAt(row)
    const entry: BranchLedgerRow = {
      status: row.status,
      ...(row.failureIgnoredAt ? { failureIgnoredAt: row.failureIgnoredAt } : {}),
      task: String(row.task ?? ''),
      capability: String(row.capability ?? ''),
      purpose: String(row.purpose ?? ''),
      purposeKey: String(row.purposeKey ?? ''),
      hubSessionId: String(row.hubSessionId ?? ''),
      at,
    }
    facts.dispatches += 1
    if (isOpenDispatch(row)) facts.openDispatches += 1
    if (entry.hubSessionId && !facts.hubs.includes(entry.hubSessionId)) facts.hubs.push(entry.hubSessionId)
    if (at > facts.lastActivityAt) facts.lastActivityAt = at
    if (!latestRow || compareDispatchesNewestFirst(row, latestRow) < 0) {
      latestRow = row
      facts.latest = entry
    }
    if (!isOpenDispatch(row) && (!lastTerminalRow || compareDispatchesNewestFirst(row, lastTerminalRow) < 0)) {
      lastTerminalRow = row
      facts.lastTerminal = entry
    }
  }
  matchedRows.sort(compareDispatchesNewestFirst)
  facts.recentTasks = matchedRows
    .slice(0, 5)
    .map((row) => String(row.task ?? '').trim())
    .filter(Boolean)
  return facts
}

export type BranchHealth = 'busy' | 'healthy' | 'failed' | 'interrupted' | 'unknown'

/** Health of a branch: busy > latest terminal verdict > legacy unknown. */
export function branchHealth(facts: BranchLedgerFacts): BranchHealth {
  if (facts.openDispatches > 0) return 'busy'
  const terminal = facts.lastTerminal
  if (!terminal) return 'unknown'
  if (terminal.status === 'delivered') return 'healthy'
  if ((terminal.status === 'failed' || terminal.status === 'interrupted') && terminal.failureIgnoredAt) return 'healthy'
  if (terminal.status === 'failed') return 'failed'
  if (terminal.status === 'interrupted') return 'interrupted'
  return 'unknown'
}

/** One topic-set member as the reuse decision sees it. */
export interface CandidateFacts {
  member: TopicSet['members'][number]
  branchSessionId: string
  title: string
  ledger: BranchLedgerFacts
  purpose?: PurposeProfile
  purposeClear: boolean
  health: BranchHealth
  sealed: boolean
  capability: string
  lastActiveAt: number
  /** R63 (Q12): tokens of the branch's latest DELIVERY summary (成果), if any. */
  outcomeTokens: string[]
}

/** Tokens of one branch's latest delivered summary (episode 成果摘要). */
function latestOutcomeTokens(store: Store | undefined, branchSessionId: string): string[] {
  if (!store) return []
  let bestSummary = ''
  let bestAt = -1
  for (const [, episode] of store.episodes.entries()) {
    if (String(episode.branchSessionId ?? '') !== branchSessionId) continue
    const at = Number(episode.timeEnd) || 0
    if (at < bestAt) continue
    bestAt = at
    bestSummary = [String(episode.summary ?? ''), ...(episode.nextSteps ?? [])].join(' ')
  }
  return bestSummary ? tokenize(bestSummary) : []
}

/** Build candidate facts for one stored member. */
export function candidateFactsFor(
  store: Store | undefined,
  topicSet: TopicSet,
  member: TopicSet['members'][number],
  now: number = Date.now(),
): CandidateFacts {
  const ledger = branchLedgerFacts(store, member.sessionId)
  const title = String(member.title ?? '').trim()
  const stored = purposeFromStored({
    purpose: member.purpose,
    purposeKey: member.purposeKey,
    purposeKind: member.purposeKind,
    purposeScope: member.purposeScope,
    purposeDeliverable: member.purposeDeliverable,
    fallbackTask: ledger.latest?.task ?? '',
    fallbackTitle: title,
    topicTags: topicSet.keywords,
  })
  const derived = stored ?? purposeFromStored({
    purpose: ledger.latest?.purpose ?? '',
    purposeKey: ledger.latest?.purposeKey ?? '',
    fallbackTask: ledger.latest?.task ?? '',
    fallbackTitle: title,
    topicTags: topicSet.keywords,
  }) ?? derivePurpose({
    task: ledger.latest?.task ?? '',
    title,
    topicTags: topicSet.keywords,
  })
  const lastActiveAt = Math.max(Number(member.lastActiveAt) || 0, ledger.lastActivityAt)
  void now
  return {
    member,
    branchSessionId: member.sessionId,
    title,
    ledger,
    purpose: derived,
    purposeClear: purposeClarity(derived),
    health: branchHealth(ledger),
    sealed: Boolean(member.sealed),
    capability: String(ledger.latest?.capability ?? member.capability ?? ''),
    lastActiveAt,
    outcomeTokens: latestOutcomeTokens(store, member.sessionId),
  }
}

export type SimilarityTier = 'high' | 'mid' | 'low'

function tierOf(score: number, high: number, low: number): SimilarityTier {
  if (score >= high) return 'high'
  if (score >= low) return 'mid'
  return 'low'
}

/** Overlap coefficient: |A∩B| / min(|A|,|B|) — robust to very different task lengths. */
export function overlapCoefficient(left: readonly string[], right: readonly string[]): number {
  const a = new Set(left)
  const b = new Set(right)
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const token of a) if (b.has(token)) shared += 1
  return shared / Math.min(a.size, b.size)
}

function jaccard(left: readonly string[], right: readonly string[]): number {
  const a = new Set(left)
  const b = new Set(right)
  if (a.size === 0 && b.size === 0) return 1
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const token of a) if (b.has(token)) shared += 1
  return shared / (a.size + b.size - shared)
}

function containsText(haystack: string, needle: string): boolean {
  if (!needle || needle.length < 2) return false
  return String(haystack ?? '').toLowerCase().includes(needle.toLowerCase())
}

/** Tokens of a topic set's title + keywords (the durable subject vocabulary). */
export function topicTokensOf(topicSet: Pick<TopicSet, 'title' | 'keywords'>): string[] {
  return tokenize([String(topicSet.title ?? ''), ...(topicSet.keywords ?? [])].join(' '))
}

function branchVocabulary(candidate: CandidateFacts): string[] {
  const recent = candidate.ledger.recentTasks?.length
    ? candidate.ledger.recentTasks
    : (candidate.ledger.latest?.task ? [candidate.ledger.latest.task] : [])
  return [
    ...(candidate.purpose?.tokens ?? []),
    ...tokenize(recent.join(' ')),
    ...candidate.outcomeTokens,
  ]
}

/**
 * Topic similarity: task↔branch token overlap combined with topic-set signal
 * (literal tag hits OR tokenized title/keyword overlap). Auto-created topic
 * sets start with empty keywords and a full-sentence title; using tokenized
 * topic overlap keeps sparse metadata from capping similarity below 0.50.
 */
export function topicSimilarity(
  task: string,
  taskTokens: readonly string[],
  candidate: CandidateFacts,
  topicSet: Pick<TopicSet, 'title' | 'keywords'>,
  taskScope: readonly string[] = [],
): number {
  const branchTokens = branchVocabulary(candidate)
  const rawOverlap = overlapCoefficient(taskTokens, branchTokens)
  const branchScope = candidate.purpose?.scope ?? []
  const scopeOverlap = taskScope.length > 0 && branchScope.length > 0
    ? jaccard(taskScope, branchScope)
    : 0
  // Sharing the exact same file/directory scope within the topic set is itself
  // strong subject evidence (prevents long Chinese task descriptions from
  // diluting a shared file path below TOPIC_HIGH_THRESHOLD).
  const overlap = scopeOverlap > 0
    ? Math.max(rawOverlap, scopeOverlap * 0.6 + rawOverlap * 0.4)
    : rawOverlap
  const tags = [...(topicSet.keywords ?? []), ...(topicSet.title ? [topicSet.title] : [])]
    .map((tag) => String(tag ?? '').trim())
    .filter((tag) => tag.length >= 2)
  let hits = 0
  for (const tag of tags) if (containsText(task, tag)) hits += 1
  const tagHit = tags.length === 0 ? 0 : Math.min(1, hits / Math.min(2, tags.length))
  const topicTokens = topicTokensOf(topicSet)
  const topicTokenOverlap = overlapCoefficient(taskTokens, topicTokens)
  const topicSignal = Math.max(tagHit, topicTokenOverlap)
  if (tags.length === 0 && topicTokens.length === 0) {
    return Math.max(0, Math.min(1, overlap))
  }
  const combined = Math.max(
    overlap * 0.65 + topicSignal * 0.35,
    overlap * 0.5 + tagHit * 0.5,
  )
  return Math.max(0, Math.min(1, combined))
}

const FOLLOW_UP_RE = /(继续|接着|下一步|补做|补充|紧随|然后做|上一次|上次|刚才|同一|后续|再修|再改|再补|再调|顺便|接着做|进一步|一起修|一并)/iu

/** A new task that explicitly points back at the branch's last task. */
export function isFollowUpTask(task: string): boolean {
  return FOLLOW_UP_RE.test(String(task ?? ''))
}

/** Continuity: is the new task the SAME duty directly continued? */
export function taskContinuity(input: {
  task: string
  taskPurpose: PurposeProfile
  candidate: CandidateFacts
}): {
  score: number
  purposeMatch: boolean
  directContinuation: boolean
  scopeAgreement: number
  deliverableMatch: number
  kindMatch: number
  overlap: number
  followUp: boolean
} {
  const branch = input.candidate.purpose
  const branchTokens = branchVocabulary(input.candidate)
  const overlap = overlapCoefficient(input.taskPurpose.tokens, branchTokens)
  const explicitLabelMatch = Boolean(
    branch
    && input.taskPurpose.source === 'explicit'
    && branch.label.trim().toLowerCase() === input.taskPurpose.label.trim().toLowerCase(),
  )
  const purposeMatch = Boolean(branch && (branch.key === input.taskPurpose.key || explicitLabelMatch))
  const newScope = input.taskPurpose.scope
  const oldScope = branch?.scope ?? []
  // When neither task cites explicit file paths, scope is neutral-compatible
  // rather than a conflict; explicit conflicting paths still penalize cleanly.
  let scopeAgreement = 0.75
  if (newScope.length > 0 && oldScope.length > 0) scopeAgreement = jaccard(newScope, oldScope)
  else if (newScope.length > 0 || oldScope.length > 0) scopeAgreement = 0.45
  const newKind = input.taskPurpose.kind
  const oldKind = branch?.kind ?? 'general'
  const newDeliverable = input.taskPurpose.deliverable
  const oldDeliverable = branch?.deliverable ?? 'unknown'
  // Same-target investigation -> fix/feature hand-in-hand continuation (when
  // capability gate already passed): the branch already holds the investigation
  // context for this exact issue.
  const investigationToAction = oldKind === 'review'
    && (newKind === 'fix' || newKind === 'feature')
    && newDeliverable === 'code'
    && overlap >= 0.6
  const deliverableMatch = newDeliverable === oldDeliverable && newDeliverable !== 'unknown'
    ? 1
    : (investigationToAction ? 0.8 : (newDeliverable === 'unknown' || oldDeliverable === 'unknown' ? 0.5 : 0))
  const kindMatch = newKind === oldKind && newKind !== 'general'
    ? 1
    : (investigationToAction ? 0.8 : (newKind === 'general' || oldKind === 'general' ? 0.5 : 0))
  const followUp = isFollowUpTask(input.task)
  const score = 0.3 * overlap
    + 0.2 * scopeAgreement
    + 0.25 * deliverableMatch
    + 0.2 * kindMatch
    + 0.1 * (followUp ? 1 : 0)
    + 0.25 * (purposeMatch ? 1 : 0)
  const directContinuation = purposeMatch
    || (followUp && scopeAgreement >= 0.75 && deliverableMatch === 1 && kindMatch === 1 && overlap >= 0.35)
  return {
    score: Math.max(0, Math.min(1, score)),
    purposeMatch,
    directContinuation,
    scopeAgreement,
    deliverableMatch,
    kindMatch,
    overlap,
    followUp,
  }
}

/** One scored candidate (diagnostics + the decision). */
export interface ScoredCandidate {
  facts: CandidateFacts
  topic: number
  topicTier: SimilarityTier
  continuity: number
  continuityTier: SimilarityTier
  purposeMatch: boolean
  directContinuation: boolean
  scopeAgreement: number
  deliverableMatch: number
  score: number
  eligible: boolean
  /** Gate that rejected this candidate (absent when eligible). */
  rejection?: string
  ageDays: number
  contextChars: number | null
  warnings: string[]
}

/** Input of the pure reuse decision. */
export interface ReuseInput {
  mode: 'auto' | 'continue' | 'fork' | 'new'
  task: string
  taskPurpose: PurposeProfile
  requestedCapability: string
  topicSet: Pick<TopicSet, 'title' | 'keywords'>
  now: number
}

/** Result of the pure reuse decision. */
export interface ReuseDecision {
  action: 'reuse' | 'new' | 'fork'
  reason: string
  chosen?: ScoredCandidate
  /** Candidates that qualify as a same-duty continuation (try in order). */
  reuseOrder: ScoredCandidate[]
  /** All candidates, best first (explicit continue uses this order). */
  order: ScoredCandidate[]
  handoffFrom?: string
  observation: boolean
  diagnostics: ReuseDiagnostics
}

/** Structured diagnostics (persisted as JSON on the dispatch row). */
export interface ReuseDiagnostics {
  ruleVersion: string
  mode: string
  action: string
  reason: string
  candidatesConsidered: number
  eligible: number
  topicTier?: SimilarityTier
  continuityTier?: SimilarityTier
  purposeMatch?: boolean
  chosen?: {
    branchSessionId: string
    topic: number
    continuity: number
    purposeMatch: boolean
    score: number
    reuseCount: number
  }
  rejected: Array<{ branchSessionId: string; why: string }>
  observation?: 'grey-zone'
  handoffFrom?: string
  ageDays?: number
  contextChars?: number
  warnings: string[]
}

function gateOf(candidate: CandidateFacts, requestedCapability: string): string | undefined {
  if (candidate.health === 'busy') return 'busy'
  if (candidate.health === 'failed') return 'last-failed'
  if (candidate.health === 'interrupted') return 'last-interrupted'
  if (candidate.sealed) return 'sealed'
  if (!candidate.purposeClear) return 'branch-purpose-unclear'
  const known = String(candidate.capability ?? '').trim()
  if (known && known !== requestedCapability) return 'capability-mismatch'
  return undefined
}

function rankByScore(left: ScoredCandidate, right: ScoredCandidate): number {
  if (right.score !== left.score) return right.score - left.score
  return right.facts.lastActiveAt - left.facts.lastActiveAt
}

/**
 * Evaluate one new task against the candidate pool (PURE).
 *
 * Mode semantics preserved from the host contract:
 *  - new: never reuse;
 *  - fork: the caller may fork an explicit parent, otherwise a fresh branch;
 *  - continue: explicit user intent -> bypass the new-task gates (busy queues);
 *  - auto: hard gates + high topic & high continuity only.
 */
export function evaluateReuse(input: ReuseInput, candidates: readonly CandidateFacts[]): ReuseDecision {
  const warnings: string[] = []
  const scored: ScoredCandidate[] = candidates.map((facts) => {
    const topic = topicSimilarity(input.task, input.taskPurpose.tokens, facts, input.topicSet, input.taskPurpose.scope)
    const continuity = taskContinuity({ task: input.task, taskPurpose: input.taskPurpose, candidate: facts })
    const ageDays = facts.lastActiveAt > 0 ? Math.max(0, Math.round((input.now - facts.lastActiveAt) / 86400000)) : -1
    const observedContext = Number(facts.member.lastContextChars) || 0
    const contextChars = observedContext > 0 ? observedContext : null
    const rejection = gateOf(facts, input.requestedCapability)
    const candidateWarnings: string[] = []
    if (facts.health === 'unknown') candidateWarnings.push('health-unknown-legacy')
    if (!String(facts.capability ?? '').trim()) candidateWarnings.push('capability-unknown-legacy')
    if (ageDays > AGE_OBSERVATION_DAYS) candidateWarnings.push('branch-older-than-' + AGE_OBSERVATION_DAYS + 'd')
    if (observedContext > CONTEXT_OBSERVATION_CHARS) candidateWarnings.push('context-large-observed')
    const score = continuity.score * 0.5
      + topic * 0.25
      + (continuity.purposeMatch ? 0.15 : 0)
      + continuity.scopeAgreement * 0.06
      + continuity.deliverableMatch * 0.04
    return {
      facts,
      topic,
      topicTier: tierOf(topic, TOPIC_HIGH_THRESHOLD, TOPIC_LOW_THRESHOLD),
      continuity: continuity.score,
      continuityTier: tierOf(continuity.score, CONTINUITY_HIGH_THRESHOLD, 0.35),
      purposeMatch: continuity.purposeMatch,
      directContinuation: continuity.directContinuation,
      scopeAgreement: continuity.scopeAgreement,
      deliverableMatch: continuity.deliverableMatch,
      score: Math.max(0, Math.min(1, score)),
      eligible: rejection === undefined,
      ...(rejection ? { rejection } : {}),
      ageDays,
      contextChars,
      warnings: candidateWarnings,
    }
  })
  scored.sort(rankByScore)
  const rejected = scored
    .filter((entry) => entry.rejection !== undefined)
    .map((entry) => ({ branchSessionId: entry.facts.branchSessionId, why: String(entry.rejection) }))
  const diagnosticsBase: ReuseDiagnostics = {
    ruleVersion: PURPOSE_RULE_VERSION,
    mode: input.mode,
    action: 'new',
    reason: '',
    candidatesConsidered: scored.length,
    eligible: scored.filter((entry) => entry.eligible).length,
    rejected,
    warnings,
  }

  if (input.mode === 'new') {
    return { action: 'new', reason: 'new-explicit', reuseOrder: [], order: [], observation: false, diagnostics: { ...diagnosticsBase, reason: 'new-explicit' } }
  }
  if (input.mode === 'fork') {
    return { action: 'fork', reason: 'fork-explicit', reuseOrder: [], order: [], observation: false, diagnostics: { ...diagnosticsBase, action: 'fork', reason: 'fork-explicit' } }
  }
  if (input.mode === 'continue') {
    if (scored.length === 0) {
      return { action: 'new', reason: 'no-candidate', reuseOrder: [], order: [], observation: false, diagnostics: { ...diagnosticsBase, reason: 'no-candidate' } }
    }
    const chosen = scored[0]
    return {
      action: 'reuse',
      reason: 'explicit-continue',
      chosen,
      reuseOrder: [chosen],
      order: scored,
      observation: false,
      diagnostics: {
        ...diagnosticsBase,
        action: 'reuse',
        reason: 'explicit-continue',
        topicTier: chosen.topicTier,
        continuityTier: chosen.continuityTier,
        purposeMatch: chosen.purposeMatch,
        chosen: {
          branchSessionId: chosen.facts.branchSessionId,
          topic: chosen.topic,
          continuity: chosen.continuity,
          purposeMatch: chosen.purposeMatch,
          score: chosen.score,
          reuseCount: Number(chosen.facts.member.reuseCount) || 0,
        },
        ageDays: chosen.ageDays >= 0 ? chosen.ageDays : undefined,
        warnings: [...warnings, ...chosen.warnings],
      },
    }
  }

  // ---- auto ----
  if (!purposeClarity(input.taskPurpose)) {
    return { action: 'new', reason: 'task-purpose-unclear', reuseOrder: [], order: scored, observation: false, diagnostics: { ...diagnosticsBase, reason: 'task-purpose-unclear' } }
  }
  if (scored.length === 0) {
    return { action: 'new', reason: 'no-candidate', reuseOrder: [], order: [], observation: false, diagnostics: { ...diagnosticsBase, reason: 'no-candidate' } }
  }
  const eligible = scored.filter((entry) => entry.eligible)
  if (eligible.length === 0) {
    const priority = ['last-failed', 'last-interrupted', 'capability-mismatch', 'sealed', 'branch-purpose-unclear', 'busy']
    let reason = 'no-eligible-candidate'
    for (const candidateReason of priority) {
      if (rejected.some((entry) => entry.why === candidateReason)) {
        reason = candidateReason
        break
      }
    }
    return { action: 'new', reason, reuseOrder: [], order: scored, observation: false, diagnostics: { ...diagnosticsBase, reason } }
  }
  const reuseOrder = eligible
    .filter((entry) => entry.topicTier === 'high' && (entry.continuityTier === 'high' || entry.directContinuation))
    .sort(rankByScore)
  const best = reuseOrder[0] ?? eligible[0]
  if (reuseOrder.length > 0) {
    return {
      action: 'reuse',
      reason: 'same-purpose-continuation',
      chosen: reuseOrder[0],
      reuseOrder,
      order: scored,
      observation: false,
      diagnostics: {
        ...diagnosticsBase,
        action: 'reuse',
        reason: 'same-purpose-continuation',
        topicTier: reuseOrder[0].topicTier,
        continuityTier: reuseOrder[0].continuityTier,
        purposeMatch: reuseOrder[0].purposeMatch,
        chosen: {
          branchSessionId: reuseOrder[0].facts.branchSessionId,
          topic: reuseOrder[0].topic,
          continuity: reuseOrder[0].continuity,
          purposeMatch: reuseOrder[0].purposeMatch,
          score: reuseOrder[0].score,
          reuseCount: Number(reuseOrder[0].facts.member.reuseCount) || 0,
        },
        ageDays: reuseOrder[0].ageDays >= 0 ? reuseOrder[0].ageDays : undefined,
        warnings: [...warnings, ...reuseOrder[0].warnings],
      },
    }
  }
  // Not a clear continuation: decide WHY, and whether a handoff summary helps.
  const bestByTopic = [...eligible].sort((left, right) => (right.topic - left.topic) || (right.score - left.score))[0] ?? best
  if (bestByTopic && bestByTopic.topicTier === 'high') {
    return {
      action: 'new',
      reason: 'same-topic-different-duty',
      reuseOrder: [],
      order: scored,
      handoffFrom: bestByTopic.facts.branchSessionId,
      observation: false,
      diagnostics: {
        ...diagnosticsBase,
        reason: 'same-topic-different-duty',
        topicTier: bestByTopic.topicTier,
        continuityTier: bestByTopic.continuityTier,
        purposeMatch: bestByTopic.purposeMatch,
        handoffFrom: bestByTopic.facts.branchSessionId,
        ageDays: bestByTopic.ageDays >= 0 ? bestByTopic.ageDays : undefined,
        warnings: [...warnings, ...bestByTopic.warnings],
      },
    }
  }
  const anyRelated = eligible.some((entry) => entry.topicTier !== 'low')
  if (!anyRelated) {
    return { action: 'new', reason: 'weak-topic', reuseOrder: [], order: scored, observation: false, diagnostics: { ...diagnosticsBase, reason: 'weak-topic' } }
  }
  return {
    action: 'new',
    reason: 'grey-zone',
    reuseOrder: [],
    order: scored,
    handoffFrom: bestByTopic?.facts.branchSessionId,
    observation: true,
    diagnostics: {
      ...diagnosticsBase,
      reason: 'grey-zone',
      observation: 'grey-zone',
      topicTier: bestByTopic?.topicTier,
      continuityTier: bestByTopic?.continuityTier,
      purposeMatch: bestByTopic?.purposeMatch,
      handoffFrom: bestByTopic?.facts.branchSessionId,
      ageDays: bestByTopic && bestByTopic.ageDays >= 0 ? bestByTopic.ageDays : undefined,
      warnings: [...warnings, ...(bestByTopic?.warnings ?? [])],
    },
  }
}

/** One-line, hub-visible explanation of a reuse/new decision (receipt text). */
export function renderAcquireNote(action: string | undefined, reason: string | undefined): string {
  const mode = String(action ?? '').trim()
  const why = String(reason ?? '').trim()
  if (!mode && !why) return ''
  if (mode === 'reused' || mode === 'continued' || mode === 'reuse') {
    if (why === 'explicit-continue') return '（分支：显式继续，忙则排队）'
    if (why === 'same-purpose-continuation') return '（分支：同一用途的直接后续，自动复用）'
    return '（分支：复用已有分支' + (why ? '，原因 ' + why : '') + '）'
  }
  const labels: Readonly<Record<string, string>> = {
    'new-explicit': '显式要求新建',
    'fork-explicit': '显式 fork 继承前缀',
    'fork-failed-new': 'fork 失败，改为新建',
    'fork-no-parent': '无可 fork 的父分支，改为新建',
    'same-topic-different-duty': '主题相关但职责不同，新建并附前序结论摘要',
    'grey-zone': '相关性处于灰色区间，保守新建并附前序结论摘要',
    'weak-topic': '与现有分支弱相关，全新分支',
    'task-purpose-unclear': '新任务用途不明确，不自动复用',
    'branch-purpose-unclear': '现有分支用途不明确，不自动复用',
    'capability-mismatch': '能力档位不一致，默认新建',
    'last-failed': '最近一次派发失败，不自动复用',
    'last-interrupted': '最近一次派发中断，不自动复用',
    'sealed': '原分支已显式封存，不自动复用',
    busy: '相关分支都在忙，新建',
    'resume-failed-new': '复用分支无法恢复，新建',
    'no-candidate': '没有可复用候选，新建',
    'no-eligible-candidate': '候选均未通过门禁，新建',
  }
  const label = labels[why] ?? (why || '新建')
  return '（分支：' + label + '）'
}

/** Persistable diagnostics JSON, bounded so a dispatch row stays small. */
export function serializeDiagnostics(diagnostics: ReuseDiagnostics, limit = 1600): string {
  try {
    const text = JSON.stringify(diagnostics)
    return text.length <= limit ? text : text.slice(0, Math.max(0, limit - 1)) + '…'
  } catch {
    return ''
  }
}
