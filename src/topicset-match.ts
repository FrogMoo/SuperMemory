/**
 * Dispatch-side topic-set matching (R23, 治本「派发即建集」碎片化).
 *
 * R30/D4: 这一层不再维护第二套相似度/门控。候选生成、索引信号、分档全部委托
 * 给 `topicset-plan.ts` 的 dispatch 入口（与 route/prestep/memory_recall 共用
 * 同一套 BM25 与「高分需要两个独立索引片段」规则）；本模块只做：
 *  - 工作区/归档池过滤（plan 也会再过滤一次，纵深防御）；
 *  - plan 决策 → high / medium / none 的 dispatch 契约映射；
 *  - verify 集命名、自动标题清洗、need-confirm 回执文案；
 *  - 合并聚类使用的标题相似度（单独口径，不参与派发路由）。
 *
 * Pure and host-free: it reads a Store-like surface only, so the smoke harness
 * and the read-only replay tooling can drive it without a DSH host.
 * @module supermemory/topicset-match
 */
import { matchTopicSets } from './recall.ts'
import { DEFAULT_TOPIC_POLICY_MODE, planTopicSets, type TopicCandidateItem, type TopicPolicyMode } from './topicset-plan.ts'
import { sameWorkspaceKey } from './topicsets.ts'
import { TOPIC_SET_TITLE_MAX_CHARS, cleanTitleText, clipEllipsis, firstLine, stripLeadingDescription } from './title.ts'
import type { TopicSet } from './schema.ts'
import type { Store } from './store.ts'

/** Suffix of the per-workspace verification set (dispatch kind: 'verify'). */
export const VERIFY_TOPIC_SET_SUFFIX = ' · 验证'

export interface TopicSetCandidate {
  id: string
  title: string
  score: number
}

export type TopicMatchTier = 'high' | 'medium' | 'none'

export interface TopicSetMatchResult {
  tier: TopicMatchTier
  /** The set to reuse; only present for tier 'high'. */
  topicSetId?: string
  /** 归一化相关度（0~1），仅用于排序/展示，不再与活跃加分相加。 */
  score: number
  /** 与 {@link score} 相同（旧字段名保留，语义已统一为归一化分）。 */
  baseScore: number
  /** 通过门控的独立索引片段数（title/keywords；summary 不计）。 */
  signals: number
  candidates: TopicSetCandidate[]
  reason: string
}

export interface TopicSetMatchInput {
  task?: string
  tasks?: string[]
  workspaceKey: string
  activeTopicSetId?: string
  /** 策略模式（默认 candidate-gated / 配置传入）。 */
  mode?: TopicPolicyMode
  /** Evaluation moment for the recency bonus (tests/replay pass a fixed one). */
  now?: number
}

/** One query text for the matcher (a parallel group joins its tasks). */
export function matchQueryText(input: { task?: string; tasks?: string[] }): string {
  const single = String(input.task ?? '').trim()
  if (single) return single
  return (input.tasks ?? []).map((entry) => String(entry ?? '').trim()).filter(Boolean).join('\n')
}

/** Last path segment of a workspace key (both separators), e.g. 'SuperMemory'. */
export function workspaceDirName(workspaceKey: string): string {
  const raw = String(workspaceKey ?? '')
  const parts = raw.split(/[\\/]+/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : raw
}

/** Title of the per-workspace verification set, e.g. 「SuperMemory · 验证」. */
export function verifyTopicSetTitle(workspaceKey: string): string {
  return clipEllipsis(`${workspaceDirName(workspaceKey)}${VERIFY_TOPIC_SET_SUFFIX}`, TOPIC_SET_TITLE_MAX_CHARS)
}

/**
 * Find the workspace's verification set: an exact title match first, then a
 * containment match (either direction) so a hand-renamed variant still counts.
 * Archived sets never match. Read-only.
 */
export function findVerifyTopicSet(store: Store, workspaceKey: string): string | undefined {
  const expected = verifyTopicSetTitle(workspaceKey)
  let contained: string | undefined
  for (const [id, record] of store.topicsets.entries()) {
    // Same workspace through the shared normaliser: a stored key spelled with the
    // other separator or drive-letter case is the SAME workspace, never a reason
    // to mint a second verification set.
    if (!sameWorkspaceKey(record.workspaceKey, workspaceKey)) continue
    if (record.status !== 'active') continue
    const title = String(record.title ?? '').trim()
    if (title === expected) return id
    if (!contained && title.length >= 4 && (title.includes(expected) || expected.includes(title))) contained = id
  }
  return contained
}

/**
 * Title of an AUTO-CREATED topic set from its creating task (R30 / F8).
 *
 * The raw task keeps its descriptive lead-ins («任务：」「背景：」「仓库根：»,
 * «R31：») and those prefixes used to enter the index as if they were part of
 * the topic. The title therefore reuses the ONE cleaning chain already used for
 * session titles (markup → leading description → first line → ellipsis clip).
 */
export function autoTopicSetTitle(task: string): string {
  const cleaned = firstLine(cleanTitleText(task))
  const stripped = firstLine(stripLeadingDescription(cleaned))
  return clipEllipsis(stripped || cleaned || '未命名任务', TOPIC_SET_TITLE_MAX_CHARS)
}

const CANDIDATE_POOL_LIMIT = 8

/** One plan candidate → the dispatch-side candidate shape. */
function toCandidate(item: TopicCandidateItem): TopicSetCandidate {
  return { id: item.topicSetId, title: item.title, score: Math.round(item.normalized * 1000) / 1000 }
}

/**
 * Score a dispatch task against the existing topic sets of ONE workspace and
 * dispose by tier, through the SHARED decision layer.
 *
 * Guardrails: same workspace only (cross-workspace never matches), archived
 * sets skipped, read-only. AUTO-CREATE remains the caller's job; this function
 * never writes (D2: dispatch records ownership, never activation).
 */
export function matchTopicSetForTask(store: Store, input: TopicSetMatchInput): TopicSetMatchResult {
  const query = matchQueryText(input)
  const workspaceKey = String(input.workspaceKey ?? '')
  if (!query || !workspaceKey || workspaceKey === 'unknown') {
    return {
      tier: 'none', score: 0, baseScore: 0, signals: 0, candidates: [],
      reason: '没有可匹配的任务文本，或工作区未知。',
    }
  }
  const pool: Array<{ id: string; title: string; summary?: string; keywords?: string[]; status?: string; workspaceKey?: string; lastActiveAt?: number }> = []
  for (const [id, record] of store.topicsets.entries()) {
    if (!sameWorkspaceKey(record.workspaceKey, workspaceKey)) continue
    if (record.status !== 'active') continue
    pool.push({
      id,
      title: String(record.title ?? ''),
      summary: String(record.summary ?? ''),
      keywords: [...(record.keywords ?? [])],
      status: record.status,
      workspaceKey: record.workspaceKey,
      lastActiveAt: record.lastActiveAt,
    })
  }
  if (pool.length === 0) {
    return {
      tier: 'none', score: 0, baseScore: 0, signals: 0, candidates: [],
      reason: '同工作区内没有可匹配的活跃话题集，按现状自动新建。',
    }
  }
  const plan = planTopicSets({
    entry: 'dispatch',
    query,
    pool,
    workspaceKey,
    mode: input.mode ?? DEFAULT_TOPIC_POLICY_MODE,
    ...(input.activeTopicSetId ? { active: { topicSetId: input.activeTopicSetId } } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
    maxCandidates: CANDIDATE_POOL_LIMIT,
  })
  const top = plan.items[0]
  const candidates = plan.items.slice(0, CANDIDATE_POOL_LIMIT).map(toCandidate)
  const tier: TopicMatchTier = plan.decision.kind === 'reuse'
    ? 'high'
    : plan.decision.kind === 'ask-user' ? 'medium' : 'none'
  const score = top ? Math.round(top.normalized * 1000) / 1000 : 0
  const signals = top?.indexHits ?? 0
  if (tier === 'high' && plan.decision.topicSetId) {
    return {
      tier: 'high',
      topicSetId: plan.decision.topicSetId,
      score,
      baseScore: score,
      signals,
      candidates,
      reason: `与话题集『${top?.title ?? ''}』高相似（归一化相关度 ${score}，独立索引片段 ${signals} 个），直接复用、不新建。`,
    }
  }
  if (tier === 'medium' && top) {
    return {
      tier: 'medium',
      score,
      baseScore: score,
      signals,
      candidates,
      reason: `与话题集『${top.title}』中等相似（归一化相关度 ${score}，独立索引片段 ${signals} 个；需要至少两个片段且分数过线才是 high），不派发也不新建，等用户裁决。`,
    }
  }
  return {
    tier: 'none',
    score,
    baseScore: score,
    signals,
    candidates,
    reason: top
      ? `最高归一化相关度 ${score} 未达到可复用门槛（或索引信号不足），按现状自动新建。`
      : '任务与同工作区话题集没有足够的关键词/索引重叠，按现状自动新建。',
  }
}

/** The hub-facing need-confirm text (directly transcribable to the user). */
export function renderTopicSetConfirm(result: TopicSetMatchResult): string {
  const lines = [
    `任务与现有话题集中等相似（最高归一化相关度 ${result.score}），尚未派发、也未新建话题集。`,
    '候选话题集：',
  ]
  result.candidates.slice(0, 5).forEach((row, index) => {
    lines.push(`${index + 1}. 『${row.title}』（${row.id}，相关度 ${row.score}）`)
  })
  lines.push('请用户裁决后重试：复用某个候选（带 topicSetId 派发）、强制新建（forceNewTopicSet=true），或改述任务。')
  return lines.join('\n')
}

/**
 * Symmetric pairwise similarity of two topic sets, for MERGE clustering
 * (topicset-merge.ts).
 *
 * The comparison is TITLE vs TITLE through the same scorer (matchTopicSets):
 * one set's title is the query, the other set's title is the only candidate
 * field. Summaries are deliberately NOT read here — an LLM-generated summary
 * is project boilerplate ("该话题集的目标是…") that makes every set of a
 * single-project workspace look alike (measured on the real store: title +
 * summary scoring merges all 20 active sets into one component at any
 * threshold ≤ 25). The title is the identity label a human judges "same
 * topic" by, and merging is a heavy, hard-to-reverse decision, so it requires
 * title evidence. No dispatch guardrails (active/recency bonuses) apply:
 * this is a catalog decision, not a routing one.
 */
export function topicSetPairScore(a: TopicSet, b: TopicSet): number {
  const titleOf = (set: TopicSet) => String(set.title ?? '')
  const candidate = (set: TopicSet) => [[titleOf(set), { title: titleOf(set), summary: '', keywords: [], status: 'active' }]]
  const forward = matchTopicSets(candidate(b) as never, titleOf(a), 1)[0]?.score ?? 0
  const backward = matchTopicSets(candidate(a) as never, titleOf(b), 1)[0]?.score ?? 0
  return Math.max(forward, backward)
}
