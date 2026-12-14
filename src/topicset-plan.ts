/**
 * 统一话题集决策层（R30 / D1–D7 的 P1 模块）。
 *
 * 已接线：route/prestep 通过 `topicset-turn.ts` 共享同一轮 plan；dispatch 经
 * `topicset-match.ts` 复用同一分档定义；memory_recall 经
 * `rankTopicSetsForRecall` 复用同一候选生成与排序；/memory doctor 走只读 doctor。
 *
 * 治理决策文档：docs/topicset-injection-governance-decision.md
 *   D1=B 系统治理：四入口（prestep / inject / explicit / dispatch）共用同一套
 *        「候选生成 → L0 噪声过滤 → 相关性门控 → 分档 → 诊断 → 预算」决策，
 *        但**保留各入口策略差异**：提示卡不切换、派发才建集、medium 才确认。
 *   D2=A 任何自动路径都不改写 `routing.activeTopicSetId`；自动匹配只产出
 *        「归属记录」（decision.ownership），激活只来自显式 @ / 管理台 / switch。
 *   D3=A 连续 N 轮（默认 3）低相关后**挂起**激活卡注入与 sticky 派发继承，
 *        历史归属全部保留；显式 @ 重新激活并把 drift 归零。
 *   D4=A 注入侧低相关一律 abstain；派发侧保留 high / medium / none 三档。
 *   D5=A 显式 @ 先规范化（NFKC + 空白折叠 + 拉丁大小写）再**精确匹配**；
 *        多命中列候选、**绝不 activate**；无法唯一匹配不切换。
 *   D6=A 候选 ≤3、激活卡成员 ≤6 行、接入共享 token 预算；预算不足**整卡不注入**
 *        （绝不注入半张卡）。
 *   D7 不属于本模块（只读 doctor 在后续阶段）。
 *
 * 设计约束：
 * - **纯模块**：不依赖 DSH 宿主、不读 store、不写库、不发网络请求；输入是
 *   显式的候选池 + 查询文本 + 激活态，输出是 decision / items / diagnostics /
 *   budget。这样 prestep、route 提示、dispatch 与显式 @ 都能在任意上下文里
 *   调用同一函数，smoke 也能直接驱动。
 * - **不改变存储 schema**：drift 仍复用 `routing.driftCount`，归属仍写派发
 *   记录/成员，本模块只给出「该不该、算多少」的判定。
 * - **诊断只落 id / hash / 计数 / 原因码**：不含查询正文、不含话题集标题/梗概，
 *   shadow 对比与日志可以放心落盘。
 * - **阈值集中**：所有可校准的数值都在 {@link TOPIC_PLAN_LIMITS} 里，调用方
 *   不得自带魔法数；shadow 期只改这一处。
 * - **失败安全**：gate / 预算 / 诊断任一环节不成立时，退回「不注入 / 不切换」，
 *   绝不退回「无条件注入」。
 *
 * @module supermemory/topicset-plan
 */
import { queryWeights, tokenize } from './recall.ts'
import { estimateTokens, hashText } from './retrieval-vocab.ts'
import { clipCodepoints, collapseWhitespace, isQualityAutoTag, titleSignalWeight } from './metadata-quality.ts'
import { allocateSharedBudget, normalizeRetrievalQuery, type BudgetDemand } from './retrieval-plan.ts'
import { injectionTitle } from './injection-titles.ts'
import { sameWorkspaceKey } from './topicsets.ts'

// ---------------------------------------------------------------------------
// 1. 阈值与上限（单一事实来源；shadow 期只校准这里）
// ---------------------------------------------------------------------------

/**
 * 话题决策的全部可校准数值。**任何调用方都不得自带阈值**：候选条数、成员
 * 行数、分数 floor、BM25 参数、预算下限都从这里读，shadow 期改这一处即可。
 */
export const TOPIC_PLAN_LIMITS = Object.freeze({
  /** 候选卡最多展示的话题集条数（D6）。 */
  maxCandidates: 3,
  /** 激活卡最多展示的分支行数（D6）。 */
  maxMemberLines: 6,
  /** 激活卡梗概最多保留的码点数。 */
  maxSummaryChars: 120,
  /** 候选卡每个话题集梗概最多保留的码点数。 */
  candidateSummaryChars: 80,
  /** 激活卡标题最多保留的码点数（与 TOPIC_SET_TITLE_MAX_CHARS=60 对齐）。 */
  maxTitleChars: 60,
  /** 一张卡的最小可读 token 预算；低于它整卡不注入（D6）。 */
  minCardTokens: 40,
  /** 一张卡的最大 token 上限（硬护栏，超出继续降级）。 */
  maxCardTokens: 480,
  /** 连续低相关轮数达到该值时挂起激活卡注入与 sticky 继承（D3）。 */
  defaultDriftTurns: 3,
  /** 当前激活集与查询的归一化相关度低于该值即视为「低相关」。 */
  activeRelevanceFloor: 0.02,
  /** 常规自动候选需要的不同有效意图信号数（D4 / 回归断言）。 */
  minIntentTerms: 2,
  /** 候选至少要有的索引信号数（title/tags，summary 单独命中不算）。 */
  minIndexHits: 1,
  /** 判为 high 需要的**不同**索引信号数（单标题命中不得越级）。 */
  minHighIndexHits: 2,
  /** 各入口的基础分数 floor（归一化 0~1）。 */
  scoreFloor: Object.freeze({
    prestep: 0.1,
    inject: 0.1,
    explicit: 0,
    dispatch: 0.06,
  }),
  /** 判为 high 的归一化分数 floor。 */
  highFloor: 0.18,
  /** 字段权重：标题 ×4 / 标签 ×3 / 梗概 ×1（与记忆检索同一套权重）。 */
  fieldWeights: Object.freeze({ title: 4, tags: 3, summary: 1 }),
  /** BM25 参数（与 retrieval-plan 保持一致）。 */
  bm25: Object.freeze({ k1: 1.2, b: 0.75 }),
})

/** 候选卡条数上限（D6）。 */
export const MAX_TOPIC_CANDIDATES = TOPIC_PLAN_LIMITS.maxCandidates
/** 激活卡成员行数上限（D6）。 */
export const MAX_ACTIVE_MEMBER_LINES = TOPIC_PLAN_LIMITS.maxMemberLines

/**
 * legacy 回退路径沿用的旧阈值。它们**刻意**与旧实现一致（topicset-match.ts
 * 的 6 / 2 与 recall.ts 的 3 / 2 / 1），因为 D1 要求「切回 legacy 后行为与
 * 改造前一致」。新逻辑一律走上面那套 BM25 阈值。
 */
export const LEGACY_TOPIC_SCORE = Object.freeze({ title: 3, tags: 2, summary: 1 })
export const LEGACY_MATCH_HIGH_THRESHOLD = 6
export const LEGACY_MATCH_MEDIUM_THRESHOLD = 2
export const LEGACY_ACTIVE_BONUS = 2
export const LEGACY_RECENT_BONUS = 1
export const LEGACY_RECENT_WINDOW_MS = 7 * 86_400_000

/** 决策/策略模式。 */
export type TopicPolicyMode = 'legacy' | 'candidate-gated' | 'unified'

/** 全部策略模式（供配置校验与 shadow 遍历）。 */
export const TOPIC_POLICY_MODES: readonly TopicPolicyMode[] = ['legacy', 'candidate-gated', 'unified']

/**
 * 默认策略模式：**安全灰度**（D1=B）。
 *
 * - `candidate-gated` 是上线默认：统一门控 + 统一分档 + 精确 @ + 只记归属；
 * - `unified` 与其共用同一决策层，额外开启完整统一排序；灰度期以 shadow 方式
 *   并行计算并只记录差异，确认稳定后再切换配置；
 * - `legacy` 仅用于回滚，切回只改配置，不回滚数据。
 *
 * D2「dispatch 永不激活」在三种模式下都是硬约束，不随配置回退。
 */
export const DEFAULT_TOPIC_POLICY_MODE: TopicPolicyMode = 'candidate-gated'

/** 四个调用入口（策略不同，决策层相同）。 */
export type TopicEntry = 'prestep' | 'inject' | 'explicit' | 'dispatch'

/** 全部入口（顺序固定，供配置与测试遍历）。 */
export const TOPIC_ENTRIES: readonly TopicEntry[] = ['prestep', 'inject', 'explicit', 'dispatch']

/** 查询质量（与 retrieval-plan 的 QueryQuality 同义）。 */
export type TopicQueryQuality = 'ok' | 'short' | 'generic-only' | 'empty'

/** 分档。low 只在 legacy 回退路径里出现（旧行为 score>0 即候选）。 */
export type TopicTier = 'high' | 'medium' | 'low'

/**
 * 决策种类。命名刻意区分「展示候选」与「激活」：
 * - `activate-explicit` 唯一允许改写激活集（仅显式 @ 精确唯一命中）；
 * - `inject-active` 注入当前激活集卡片（不改变归属）；
 * - `hint-candidates` 只提示候选，**绝不**激活；
 * - `ask-user` 歧义/中等相似：列候选、等用户裁决，**绝不**激活；
 * - `reuse` 派发 high：复用现有集并**记录归属**（不改激活集，D2）；
 * - `create-new` 派发 none：允许调用方按旧规则新建并记录归属（不改激活集）；
 * - `none` abstain / 无候选。
 */
export type TopicDecisionKind =
  | 'activate-explicit'
  | 'inject-active'
  | 'hint-candidates'
  | 'ask-user'
  | 'reuse'
  | 'create-new'
  | 'none'

/** 激活权限：只有 `allowed` 的决策才可以写 `routing.activeTopicSetId`。 */
export type TopicActivation = 'allowed' | 'forbidden'

// ---------------------------------------------------------------------------
// 2. 数据模型
// ---------------------------------------------------------------------------

/**
 * 归属记录意图（D2）：自动路径只允许「记录这次工作属于哪个话题集」，绝不允许
 * 借记录改写 `routing.activeTopicSetId`。`record-new` 还没有 id（由调用方
 * 按旧规则新建后再回填），所以 `topicSetId` 可选。
 */
export interface TopicOwnership {
  intent: 'record-reuse' | 'record-new'
  topicSetId?: string
}

/** 候选池里的一条话题集（`TopicSet` 结构上可直接传入）。 */
export interface TopicSetLike {
  id: string
  title: string
  summary?: string
  keywords?: readonly string[]
  /** 缺省视为 active（与旧匹配器一致：只有显式非 active 才排除）。 */
  status?: string
  workspaceKey?: string
  lastActiveAt?: number
  defaultModel?: { provider: string; model: string }
  members?: readonly TopicMemberLike[]
}

/** 激活卡需要的成员投影。 */
export interface TopicMemberLike {
  sessionId?: string
  title?: string
  status?: string
  model?: string
}

/** 激活（sticky）输入。 */
export interface TopicActiveInput {
  topicSetId: string
  /** 复用 `routing.driftCount`，不新增存储字段（D3）。 */
  driftCount?: number
}

/** 预算输入：`grantedTokens` 优先（调用方已分配），否则用 `totalTokens` 参与共享预算。 */
export interface TopicBudgetInput {
  /** 共享 token 预算总量（与记忆/分支/能力卡同一预算池）。 */
  totalTokens?: number
  /** 已经分配好的额度（调用方走 allocateSharedBudget 后传回）。 */
  grantedTokens?: number
  /** 本卡在共享预算里的相关度权重（0~1），缺省用顶候选归一化分。 */
  relevance?: number
}

/** 决策输入。 */
export interface TopicPlanInput {
  entry: TopicEntry
  /** 用户文本（可含注入信封 / @mention / 流程令牌，L0 会剥离）。 */
  query: string
  /** 候选池；调用方应只传**同工作区、active** 的话题集，本模块仍会再过滤一次。 */
  pool: Iterable<TopicSetLike>
  /** 策略模式；缺省取入口默认（unified）。 */
  mode?: TopicPolicyMode
  /** 入口策略覆盖（只允许收窄，不允许放宽激活）。 */
  policy?: TopicEntryPolicyOverrides
  /** 工作区键；提供时跨工作区的条目会被排除并计数。 */
  workspaceKey?: string
  /** 当前激活集（routing）。 */
  active?: TopicActiveInput
  /** 显式 @ 名字（不传则从 query 里解析）。 */
  mention?: string
  /** 连续低相关轮数阈值（D3，缺省 3）。 */
  driftTurns?: number
  /** 评估时刻（测试传固定值）。 */
  now?: number
  /** 候选上限覆盖（不超过 TOPIC_PLAN_LIMITS.maxCandidates）。 */
  maxCandidates?: number
  /** 预算。 */
  budget?: TopicBudgetInput
  /** 单张话题卡的 token 上限（只能收紧 TOPIC_PLAN_LIMITS.maxCardTokens）。 */
  maxCardTokens?: number
  /** legacy 注入侧的 drift 阈值（旧配置语义，仅 legacy 使用）。 */
  legacyDriftThreshold?: number
}

/** 门控策略。 */
export interface TopicGatePolicy {
  minIntentTerms: number
  minIndexHits: number
  minHighIndexHits: number
  scoreFloor: number
  highFloor: number
}

/** 单入口策略。入口差异只体现在这些字段上。 */
export interface TopicEntryPolicy {
  entry: TopicEntry
  mode: TopicPolicyMode
  gate: TopicGatePolicy
  /** 是否允许激活（只有 explicit 为 true，且仍要求唯一精确命中）。 */
  mayActivate: boolean
  /** 是否允许生成候选提示卡（提示卡永不激活）。 */
  hint: boolean
  maxCandidates: number
  /** 归属记录：none = 不记；record = 允许调用方写派发记录（不改激活集）。 */
  ownership: 'none' | 'record'
  /** 显式 @ 是否走规范化精确匹配（D5；默认 true，legacy 模式另行处理）。 */
  explicitExact: boolean
  /** 自动入口是否要求查询质量 = ok。 */
  requireQueryQuality: boolean
}

/** 入口策略覆盖（gate 可局部覆盖）。 */
export interface TopicEntryPolicyOverrides extends Partial<Omit<TopicEntryPolicy, 'entry' | 'gate'>> {
  gate?: Partial<TopicGatePolicy>
}

/** 空的门控拒绝计数（不产生任何拒绝时的常量，避免各处重复字面量）。 */
const NO_REJECT: TopicDiagnostics['gateRejected'] = { index: 0, floor: 0, distinct: 0, total: 0 }

const BASE_GATE: TopicGatePolicy = {
  minIntentTerms: TOPIC_PLAN_LIMITS.minIntentTerms,
  minIndexHits: TOPIC_PLAN_LIMITS.minIndexHits,
  minHighIndexHits: TOPIC_PLAN_LIMITS.minHighIndexHits,
  scoreFloor: TOPIC_PLAN_LIMITS.scoreFloor.inject,
  highFloor: TOPIC_PLAN_LIMITS.highFloor,
}

/**
 * 四入口默认策略。差异是**刻意的**，不是重复实现：
 * - prestep / inject：只提示、永不激活；要求查询质量 ok（D4 abstain）；
 * - explicit：允许激活（唯一精确命中），不注入候选卡，单信号查询也接受；
 * - dispatch：只记归属（D2）、不激活、不注入卡；medium 请用户裁决。
 */
export const DEFAULT_TOPIC_ENTRY_POLICIES: Readonly<Record<TopicEntry, TopicEntryPolicy>> = Object.freeze({
  prestep: {
    entry: 'prestep',
    mode: DEFAULT_TOPIC_POLICY_MODE,
    gate: { ...BASE_GATE, scoreFloor: TOPIC_PLAN_LIMITS.scoreFloor.prestep },
    mayActivate: false,
    hint: true,
    maxCandidates: TOPIC_PLAN_LIMITS.maxCandidates,
    ownership: 'none',
    explicitExact: true,
    requireQueryQuality: true,
  },
  inject: {
    entry: 'inject',
    mode: DEFAULT_TOPIC_POLICY_MODE,
    gate: { ...BASE_GATE, scoreFloor: TOPIC_PLAN_LIMITS.scoreFloor.inject },
    mayActivate: false,
    hint: true,
    maxCandidates: TOPIC_PLAN_LIMITS.maxCandidates,
    ownership: 'none',
    explicitExact: true,
    requireQueryQuality: true,
  },
  explicit: {
    entry: 'explicit',
    mode: DEFAULT_TOPIC_POLICY_MODE,
    gate: { ...BASE_GATE, scoreFloor: TOPIC_PLAN_LIMITS.scoreFloor.explicit },
    mayActivate: true,
    hint: false,
    maxCandidates: TOPIC_PLAN_LIMITS.maxCandidates,
    ownership: 'none',
    explicitExact: true,
    requireQueryQuality: false,
  },
  dispatch: {
    entry: 'dispatch',
    mode: DEFAULT_TOPIC_POLICY_MODE,
    // dispatch 的单信号查询只到 medium（请用户裁决），绝不到 high；HIGH 仍要求
    // 两个独立索引片段（tierOfTopicScore），所以这里只放宽「至少一个意图词」。
    gate: { ...BASE_GATE, minIntentTerms: 1, scoreFloor: TOPIC_PLAN_LIMITS.scoreFloor.dispatch },
    mayActivate: false,
    hint: false,
    maxCandidates: TOPIC_PLAN_LIMITS.maxCandidates,
    ownership: 'record',
    explicitExact: true,
    requireQueryQuality: false,
  },
})

/** 冻结的默认策略（误改即抛错的深冻结视图）。 */
export function defaultTopicEntryPolicy(entry: TopicEntry): TopicEntryPolicy {
  const base = DEFAULT_TOPIC_ENTRY_POLICIES[entry]
  return { ...base, gate: { ...base.gate } }
}

/** 解析一个入口的最终策略（mode 覆盖 > policy.mode > 默认）。 */
export function resolveTopicEntryPolicy(
  entry: TopicEntry,
  overrides: { mode?: TopicPolicyMode; policy?: TopicEntryPolicyOverrides } = {},
): TopicEntryPolicy {
  const base = DEFAULT_TOPIC_ENTRY_POLICIES[entry]
  const patch = overrides.policy ?? {}
  const gatePatch = patch.gate ?? {}
  const next: TopicEntryPolicy = {
    ...base,
    ...patch,
    entry,
    gate: { ...base.gate, ...gatePatch },
    mode: overrides.mode ?? patch.mode ?? base.mode,
    // D2 硬约束：非 explicit 入口无论配置怎么写都不得获得激活权限。
    mayActivate: entry === 'explicit' ? (patch.mayActivate ?? base.mayActivate) : false,
  }
  if (next.maxCandidates > TOPIC_PLAN_LIMITS.maxCandidates) next.maxCandidates = TOPIC_PLAN_LIMITS.maxCandidates
  if (next.maxCandidates < 1) next.maxCandidates = 1
  return next
}

/** 归一化后的查询（只保留决策需要的字段）。 */
export interface TopicQuery {
  normalized: string
  tokens: string[]
  terms: Array<{ term: string; weight: number }>
  intentTerms: string[]
  quality: TopicQueryQuality
  removed: { envelope: boolean; flow: string[]; generic: string[] }
}

/** 一条通过门控的候选（带渲染所需的标题/梗概）。 */
export interface TopicCandidateItem {
  topicSetId: string
  title: string
  summary: string
  score: number
  /** BM25 归一化分（0~1）。 */
  normalized: number
  tier: TopicTier
  distinctTerms: number
  indexHits: number
  titleHits: number
  tagHits: number
  summaryHits: number
  /** 原因码（如 `index:title+tags`），不含正文。 */
  reasons: string[]
}

/** 决策结果。 */
export interface TopicDecision {
  kind: TopicDecisionKind
  entry: TopicEntry
  /** 是否允许调用方改写激活集（仅 activate-explicit）。 */
  activation: TopicActivation
  /** 归属记录（派发复用/新建时由调用方写入派发记录/成员，**不写 routing**，D2）。 */
  ownership?: TopicOwnership
  /** 指向的话题集（inject-active / reuse / activate-explicit）。 */
  topicSetId?: string
  tier?: TopicTier
  abstained: boolean
  /** 原因码（ASCII，不含正文）。 */
  reason: string
}

/** 漂移状态（D3）：调用方把 `current` 写回 `routing.driftCount`。 */
export interface TopicDriftState {
  previous: number
  current: number
  driftTurns: number
  suspended: boolean
  relevant: boolean
  activeStatus: 'active' | 'archived' | 'foreign' | 'missing' | 'none'
}

/** 预算摘要。 */
export interface TopicBudgetSummary {
  key: 'topic'
  /**
   * - `none`：不参与预算（dispatch 只做归属判定，不进上下文）；
   * - `unbounded`：不传预算 = 旧行为（只按条数/行数上限裁剪）；
   * - `shared`：接入共享 token 预算（allocateSharedBudget）；
   * - `explicit`：调用方已分配好额度（grantedTokens）。
   */
  mode: 'none' | 'unbounded' | 'shared' | 'explicit'
  totalTokens: number
  demandTokens: number
  grantedTokens: number
  usedTokens: number
  sufficient: boolean
}

/** 候选池排除计数。 */
export interface TopicPoolExclusion {
  crossWorkspace: number
  archived: number
  emptyTitle: number
}

/** 结构化诊断：只含 id / hash / 计数 / 原因码，**不含查询或话题正文**。 */
export interface TopicDiagnostics {
  entry: TopicEntry
  mode: TopicPolicyMode
  workspaceHash: string
  queryHash: string
  queryTokens: number
  intentTokens: number
  quality: TopicQueryQuality
  removed: { envelope: boolean; flow: number; generic: number }
  poolSize: number
  excluded: TopicPoolExclusion
  candidateCount: number
  gateRejected: TopicGateRejection
  /** 经过门控并排序裁剪后的候选（id + 标题 hash + 分数 + 原因码）。 */
  selected: Array<{ id: string; titleHash: string; score: number; normalized: number; tier: TopicTier; reason: string }>
  decision: TopicDecisionKind
  reason: string
  tier?: TopicTier
  abstained: boolean
  activation: TopicActivation
  drift: TopicDriftState
  budget: TopicBudgetSummary
  legacy?: { score: number; tier: TopicTier; activation: boolean } | undefined
}

/** 卡片的种类（与决策种类严格区分）。 */
export type TopicCardKind = 'active' | 'candidates' | 'ask-user' | 'none'

/** 卡片计划。预算不足时 `injected=false` 且 `text=''`（整卡不注入）。 */
export interface TopicCardPlan {
  kind: TopicCardKind
  lines: string[]
  text: string
  tokens: number
  candidates: number
  members: number
  injected: boolean
  budget: { totalTokens: number; grantedTokens: number; tokens: number; sufficient: boolean; degraded: number }
  reason: string
}

/** 一次决策的完整结果（四入口共用）。 */
export interface TopicPlanResult {
  decision: TopicDecision
  items: TopicCandidateItem[]
  diagnostics: TopicDiagnostics
  budget: TopicBudgetSummary
  query: TopicQuery
  drift: TopicDriftState
  /** 只有 prestep / inject / explicit 会产出卡片；dispatch 恒为 none。 */
  card: TopicCardPlan
  /** 激活卡要展示的视图（仅 inject-active / activate-explicit）；供预算重渲染复用。 */
  active?: TopicActiveView
}

/** shadow 对比（legacy vs unified），只含 id/hash/计数/布尔。 */
export interface TopicShadowDelta {
  entry: TopicEntry
  workspaceHash: string
  queryHash: string
  legacy: {
    decision: TopicDecisionKind
    reason: string
    activation: TopicActivation
    abstained: boolean
    ids: string[]
    tiers: TopicTier[]
  }
  unified: {
    decision: TopicDecisionKind
    reason: string
    activation: TopicActivation
    abstained: boolean
    ids: string[]
    tiers: TopicTier[]
  }
  diff: {
    decisionChanged: boolean
    abstainChanged: boolean
    activationChanged: boolean
    orderChanged: boolean
    tierChanged: boolean
    addedIds: string[]
    removedIds: string[]
  }
  counts: { legacyItems: number; unifiedItems: number }
}

/** shadow 结果（legacy 保持注入/派发结果，unified 只记录 diff）。 */
export interface TopicShadowResult {
  legacy: TopicPlanResult
  unified: TopicPlanResult
  delta: TopicShadowDelta
}

// ---------------------------------------------------------------------------
// 3. L0：查询归一化 / 显式 @ 解析
// ---------------------------------------------------------------------------

/**
 * 话题标题/名字的规范键（D5）：NFKC（全角→半角）、空白折叠、去前导 @、
 * 拉丁大小写折叠。显式 @ 的精确匹配与标题清洗共用这一套，避免两套规则。
 */
export function normalizeTopicKey(text: string): string {
  let value = String(text ?? '')
  try {
    value = value.normalize('NFKC')
  } catch {
    // 老运行时没有 NFKC 时退化为原样（不抛错，匹配会变严格而不是变宽松）。
  }
  // 先折叠空白再剥前导 @（`  ＠R30` 这类带前导空格的输入才剥得掉）。
  return collapseWhitespace(value).replace(/^[@＠]+\s*/, '').toLowerCase()
}

/** 短提及的终止字符：名字在第一个空白/句读/冒号处结束。 */
const MENTION_TOKEN_STOP = /[\s@＠,，。;；:：、!！?？()（）[\]【】<>《》"'“”‘’]/

/**
 * 标题键在名字之后允许出现的边界字符。
 *
 * 冒号是**必需项**：真实标题大量以「R30：…」「任务：…」「背景：…」开头，
 * 旧实现只认空白（`titleKey.startsWith(name + ' ')`），于是这些集合既不能
 * 用完整标题 @、也不能用 R30/任务 这类首词 @ 命中（D5 运行态回归根因）。
 * 这里用「名字后紧跟边界」而不是「放开冒号继续吞字符」：名字本身仍然在
 * 第一个冒号处截断，普通消息 `@user: hello` 不会被吞成一整段正文。
 */
const MENTION_TITLE_BOUNDARY = /[\s:·•\-—_/,，.。;；、!！?？()（）[\]【】<>《》"'“”‘’]/

/** `@` 之后完整名字捕获的最大码点数（真实标题上限 60，这里只防病态输入）。 */
const MENTION_TAIL_MAX = 200

/**
 * 取一段名字的首个「词」：到第一个空白/冒号/句读为止。不要求输入带 `@`，
 * 因此 `/memory switch R30` 与 `@R30` 共用同一套短名规则。
 */
export function firstTopicMentionToken(text: string): string | undefined {
  const value = String(text ?? '').trim().replace(/^[@＠]+\s*/, '')
  if (!value) return undefined
  const out: string[] = []
  for (const ch of value) {
    if (MENTION_TOKEN_STOP.test(ch)) break
    out.push(ch)
  }
  const token = out.join('').trim()
  return token || undefined
}

/**
 * 取 `@` 之后到行尾的完整名字（保留内部冒号/括号/空格），供「完整标题精确
 * 匹配」使用。冒号在这里**不是**终止符——标题「R30：记忆版本控制…」必须能
 * 被完整复制进来命中；但这段文本只用于**逐字相等**，永不参与前缀/子串匹配，
 * 所以不会因为「吞长文」而误激活。
 */
export function extractTopicMentionTail(text: string): string | undefined {
  const match = String(text ?? '').match(/(?:^|[^\w@＠])[@＠]([^\n\r]+)/)
  if (!match) return undefined
  const raw = [...collapseWhitespace(match[1]).trim()].slice(0, MENTION_TAIL_MAX).join('').trim()
  return raw || undefined
}

/**
 * 从用户文本里解析第一个 `@短名字`。要求 @ 前有边界（邮箱里的 @ 不算），
 * 且名字不含空白/@/句读/冒号（冒号是终止符，见 {@link MENTION_TOKEN_STOP}）。
 * 返回**原始**名字（归一化由调用方决定）。
 */
export function extractTopicMention(text: string): string | undefined {
  const source = String(text ?? '')
  const match = source.match(/(?:^|[^\w@＠])[@＠]/)
  if (!match || match.index === undefined) return undefined
  return firstTopicMentionToken(source.slice(match.index + match[0].length))
}

/**
 * 标题键是否被「名字键」命中（D5 的单处规则）：完全相等，或名字之后紧跟
 * 边界字符。绝不做双向子串包含。
 */
export function topicTitleMatchesName(titleKey: string, nameKey: string): boolean {
  if (!titleKey || !nameKey) return false
  if (titleKey === nameKey) return true
  if (!titleKey.startsWith(nameKey)) return false
  const rest = titleKey.slice(nameKey.length)
  return rest.length > 0 && MENTION_TITLE_BOUNDARY.test(rest[0])
}

/** 显式名字解析的输入形状（store 记录与候选池条目都满足）。 */
export interface TopicNameRecord {
  id: string
  title: string
}

/** 显式名字解析结果的命中来源（诊断/回执用，不含正文）。 */
export type TopicNameMatchedBy = 'full-exact' | 'short' | 'none'

/** 显式名字解析结果：唯一、歧义（列候选）、零命中。 */
export interface TopicNameMatch<T extends TopicNameRecord> {
  kind: 'one' | 'many' | 'none'
  matchedBy: TopicNameMatchedBy
  records: T[]
}

/**
 * 显式名字解析（D5，**唯一实现**）：route/prestep 的 `@`、`/memory switch`
 * 与 `memory_topicsets` 的 activate 共用这一套语义。
 *
 * 两级、顺序固定：
 * 1. **完整标题精确匹配**：整段名字规范化后与标题逐字相等。唯一 → 命中；
 *    多命中 → 歧义。带冒号的完整标题（`R30：…`/`任务：…`/`背景：…`）
 *    因此一定能用完整标题 @ 激活。
 * 2. **受边界约束的短提及**：名字的首个词（到空白/冒号/句读为止）与标题
 *    完全相等，或是标题前缀且前缀后紧跟边界字符（空白/冒号/标点）。唯一 →
 *    命中；多命中 → 歧义。`@R30`、`@任务` 这类首词因此可以激活**唯一**集合，
 *    而「R30：甲」「R30：乙」并存时只列候选、绝不切换。
 *
 * 任一级都不做双向子串、不做模糊匹配；短提及少于 2 个码点不参与前缀扩展。
 */
export function resolveTopicName<T extends TopicNameRecord>(
  pool: readonly T[],
  rawName: string,
): TopicNameMatch<T> {
  const fullKey = normalizeTopicKey(rawName)
  if (!fullKey) return { kind: 'none', matchedBy: 'none', records: [] }
  const exact = pool.filter((record) => normalizeTopicKey(record.title) === fullKey)
  if (exact.length > 0) {
    return { kind: exact.length === 1 ? 'one' : 'many', matchedBy: 'full-exact', records: [...exact] }
  }
  const shortKey = normalizeTopicKey(firstTopicMentionToken(rawName) ?? '')
  if ([...shortKey].length < 2) return { kind: 'none', matchedBy: 'none', records: [] }
  const short = pool.filter((record) => topicTitleMatchesName(normalizeTopicKey(record.title), shortKey))
  if (short.length > 0) {
    return { kind: short.length === 1 ? 'one' : 'many', matchedBy: 'short', records: [...short] }
  }
  return { kind: 'none', matchedBy: 'none', records: [] }
}

/**
 * 自动注入面的统一质量门（D4）：只有「具体查询」（记忆检索判定为 ok 且至少
 * 一个意图词）才允许出现话题候选——候选卡、记忆卡的「相关话题集」提示行、
 * 分支清单共用这一处判定。
 *
 * 显式 `memory_recall` 的具体查询可以更宽（单信号/低分仍返回候选），但
 * empty/short/generic-only 查询一律没有候选——「宽查」不是对低质量查询破例。
 */
export function topicCandidatesAllowed(query: Pick<TopicQuery, 'quality' | 'intentTerms'>): boolean {
  return query.quality === 'ok' && query.intentTerms.length > 0
}

/**
 * 自动注入面的话题候选（记忆卡提示行 / 分支清单数据源）：与候选卡**同一**
 * 质量门。plan 未提示候选、abstain、或查询质量不足时一律为空。
 */
export function autoTopicCandidateItems(
  plan: Pick<TopicPlanResult, 'decision' | 'query' | 'items'>,
): TopicCandidateItem[] {
  if (plan.decision.kind !== 'hint-candidates') return []
  if (plan.decision.abstained) return []
  if (!topicCandidatesAllowed(plan.query)) return []
  return [...plan.items]
}

/**
 * L0：复用记忆检索的查询归一化（信封 / 流程令牌 / 通用词 / 双字碎片同一条
 * 规则），只保留话题决策需要的字段。`generic-only` / `empty` 一律 abstain。
 */
export function normalizeTopicQuery(text: string): TopicQuery {
  const normalized = normalizeRetrievalQuery(text, { scenario: 'prestep' })
  return {
    normalized: normalized.normalized,
    tokens: normalized.tokens,
    terms: normalized.terms.map((term) => ({ term: term.term, weight: term.weight })),
    intentTerms: normalized.intentTerms,
    quality: normalized.quality,
    removed: {
      envelope: normalized.removed.envelope,
      flow: normalized.removed.flow,
      generic: normalized.removed.generic,
    },
  }
}

/**
 * 话题侧重算查询质量：一个**词**（片段）就是单信号查询，无论它被切成多少
 * bigram。记忆检索的 `quality`（按 token 数）在话题侧过于宽松——「会话命名」
 * 会被算成 3 个信号，直接推开自动候选门，这就是短查询越级的一半根因。
 */
export function reviseTopicQueryQuality(query: TopicQuery): TopicQuery {
  if (query.quality === 'empty') return query
  if (query.intentTerms.length === 0) return { ...query, quality: 'generic-only' }
  const segments = querySegments(query.terms.map((term) => term.term)).length
  if (segments < 2) return { ...query, quality: 'short' }
  return query
}

// ---------------------------------------------------------------------------
// 4. 候选池过滤（跨工作区 / 归档）
// ---------------------------------------------------------------------------

/**
 * 候选池过滤（D1 已有防线：跨工作区零泄漏、归档不参与匹配）。
 *
 * 调用方本应只传同工作区 active 集；这里再过滤一次是**纵深防御**：即使上游
 * 传错池，决策层也不会把别的项目或已归档的集推荐出去。
 */
export function filterTopicPool(
  pool: readonly TopicSetLike[],
  workspaceKey?: string,
): { pool: TopicSetLike[]; excluded: TopicPoolExclusion } {
  const excluded: TopicPoolExclusion = { crossWorkspace: 0, archived: 0, emptyTitle: 0 }
  const kept: TopicSetLike[] = []
  const scope = String(workspaceKey ?? '').trim()
  for (const record of pool) {
    const recordScope = String(record.workspaceKey ?? '').trim()
    // 只有双方都声明了工作区时才比较：缺省工作区的旧数据不能因此被丢弃，
    // 但调用方一旦声明了工作区，别的项目就绝不会进入候选。比较走共享的
    // 规范化（分隔符/Windows 盘符大小写），避免同一目录被当成两个工作区。
    if (scope && recordScope && !sameWorkspaceKey(recordScope, scope)) {
      excluded.crossWorkspace += 1
      continue
    }
    const status = String(record.status ?? 'active')
    if (status !== 'active') {
      excluded.archived += 1
      continue
    }
    if (!String(record.title ?? '').trim()) {
      excluded.emptyTitle += 1
      continue
    }
    kept.push(record)
  }
  return { pool: kept, excluded }
}

/** 参与索引匹配的标签：噪声标签（R30 / dsp-xxx / 版本号）不构成索引信号。 */
function indexTagsOf(record: TopicSetLike): string[] {
  const tags = (record.keywords ?? []).map((tag) => String(tag ?? '').trim()).filter(Boolean)
  return tags.filter((tag) => isQualityAutoTag(tag))
}

// ---------------------------------------------------------------------------
// 5. 统一 BM25 / IDF 打分
// ---------------------------------------------------------------------------

interface TopicCorpus {
  n: number
  avgdl: number
  df: Map<string, number>
}

function bagOf(text: string): Map<string, number> {
  const bag = new Map<string, number>()
  for (const token of tokenize(text)) bag.set(token, (bag.get(token) ?? 0) + 1)
  return bag
}

function bagSize(bag: Map<string, number>): number {
  let total = 0
  for (const count of bag.values()) total += count
  return total
}

/** 语料统计只覆盖**本次候选池**（同工作区、active），保证 IDF 是局部可比的。 */
export function buildTopicCorpus(pool: readonly TopicSetLike[]): TopicCorpus {
  const df = new Map<string, number>()
  let total = 0
  for (const record of pool) {
    const tokens = [
      ...tokenize(record.title ?? ''),
      ...tokenize(indexTagsOf(record).join(' ')),
      ...tokenize(record.summary ?? ''),
    ]
    total += tokens.length
    for (const term of new Set(tokens)) df.set(term, (df.get(term) ?? 0) + 1)
  }
  return { n: pool.length, avgdl: pool.length > 0 ? total / pool.length : 0, df }
}

function topicIdf(term: string, corpus: TopicCorpus): number {
  const df = corpus.df.get(term) ?? 0
  if (corpus.n <= 0 || df <= 0) return 0
  return Math.log(1 + (corpus.n - df + 0.5) / (df + 0.5))
}

/** 单条话题集的打分明细。 */
export interface TopicScoreDetail {
  raw: number
  normalized: number
  maxRaw: number
  distinctTerms: number
  titleHits: number
  tagHits: number
  summaryHits: number
  /** 索引信号数（title / tags）；**summary 命中不计入**。 */
  indexHits: number
  /**
   * 不同**片段**数：查询侧被命中的不同词片段数。
   *
   * 为什么需要它：CJK 双字切分会让一个词（「会话命名」→ 会话/话命/命名）变成三个
   * token，「会话命名」单独出现就凑够了 minIntentTerms=2 —— 这就是「短查询越级」
   * 与「Phase 0 天气」误命中的根因。片段把互为子串的 token 合并成一段，所以
   * 「单个词」永远只算 1 个信号。
   */
  segments: number
  reasons: string[]
}

/**
 * 两个 token 是否属于同一个词：互为子串，或（CJK bigram 相邻）前者末字 ===
 * 后者首字。相邻判定是必需的——「会话」「话命」「命名」互不为子串，但它们是
 * 「会话命名」连在一起的三个 bigram，必须算**一个**信号。
 */
function tokensOverlap(left: string, right: string): boolean {
  if (!left || !right) return false
  if (left.includes(right) || right.includes(left)) return true
  const cjk = /^[\u4e00-\u9fff]+$/
  if (!cjk.test(left) || !cjk.test(right)) return false
  return [...left].pop() === [...right][0] || [...right].pop() === [...left][0]
}

/**
 * 查询侧片段：把互为子串的 token 合并成一段（并保留顺序）。
 *
 * 「会话命名」tokenize 成 会话/话命/命名 三个 bigram，但它们只是**同一个词**的
 * 切片；如果不合并，「一个词」就会凑成 3 个「不同意图信号」，短查询因此越级。
 * 合并规则刻意保守：只合并「其中一个是另一个的子串」的 token，所以「记忆版本
 * 控制」与「routing」仍是两段（它们互不为子串）。
 */
export function querySegments(terms: readonly string[]): string[][] {
  const values: string[] = []
  for (const term of terms) {
    const value = String(term ?? '').trim()
    if (value && !values.includes(value)) values.push(value)
  }
  // 先给每个 token 建组，再对**组与组**做合并传播直到不再变化：这样
  // 会话/话命/命名 会经由共同子串传递合并成一段（单遍扫描做不到——会话与命名
  // 互不为子串，但它们都包含「命」... 实际是 话命 同时包含于两者之间）。
  const groups: string[][] = values.map((value) => [value])
  let merged = true
  while (merged) {
    merged = false
    for (let left = 0; left < groups.length && !merged; left += 1) {
      for (let right = left + 1; right < groups.length && !merged; right += 1) {
        const a = groups[left]
        const b = groups[right]
        if (a.some((x) => b.some((y) => tokensOverlap(x, y)))) {
          groups[left] = [...a, ...b]
          groups.splice(right, 1)
          merged = true
        }
      }
    }
  }
  // 顺序稳定：按每组第一个 token 在查询中的原位置排序。
  groups.sort((a, b) => values.indexOf(a[0]) - values.indexOf(b[0]))
  return groups
}

/**
 * 统一打分：字段加权 BM25（title ×4 / tags ×3 / summary ×1）+ 文档长度归一化。
 *
 * 四个必须点（对应回归断言）：
 * 1. 一个 term 只按它命中的**最高权重字段**计一次分，避免同一份文字在标题和
 *    梗概里被重复计分（标题复述梗概时由 metadata-quality 的
 *    {@link titleSignalWeight} 把标题权重归零）。
 * 2. **summary 命中不产生索引信号**：indexHits 只数 title/tags，因此「只在
 *    梗概里出现过」的候选过不了门（D4）。
 * 3. 归一化分母是**查询里每个 token 的字段上界之和**，所以 normalized ∈ [0,1]，
 *    floor 是可解释的比值而不是随语料漂移的绝对值。
 * 4. 信号按**片段**计数（{@link querySegments}）：一个中文词不会因为 bigram
 *    切片而被算成多个信号。
 */
export function scoreTopicSetBm25(
  record: TopicSetLike,
  query: TopicQuery,
  corpus: TopicCorpus,
): TopicScoreDetail {
  const titleBag = bagOf(record.title ?? '')
  const tagBag = bagOf(indexTagsOf(record).join(' '))
  const summaryBag = bagOf(record.summary ?? '')
  const docLength = bagSize(titleBag) + bagSize(tagBag) + bagSize(summaryBag)
  const avgdl = corpus.avgdl > 0 ? corpus.avgdl : Math.max(1, docLength)
  const { k1, b } = TOPIC_PLAN_LIMITS.bm25
  const weights = TOPIC_PLAN_LIMITS.fieldWeights
  // 与记忆检索同一条判定：标题等于/复述梗概时不再计标题权重。
  const titleRedundant = titleSignalWeight(record.title, record.summary) === 0
  const segmentOf = new Map<string, number>()
  querySegments(query.terms.map((term) => term.term)).forEach((group, index) => {
    for (const member of group) if (!segmentOf.has(member)) segmentOf.set(member, index)
  })
  const hitSegments = new Set<number>()
  let raw = 0
  let maxRaw = 0
  let distinctTerms = 0
  let titleHits = 0
  let tagHits = 0
  let summaryHits = 0
  for (const term of query.terms) {
    const idf = topicIdf(term.term, corpus)
    maxRaw += term.weight * weights.title * idf
    const titleTf = titleRedundant ? 0 : (titleBag.get(term.term) ?? 0)
    const tagTf = tagBag.get(term.term) ?? 0
    const summaryTf = summaryBag.get(term.term) ?? 0
    if (titleTf === 0 && tagTf === 0 && summaryTf === 0) continue
    distinctTerms += 1
    const segment = segmentOf.get(term.term)
    if (segment !== undefined) hitSegments.add(segment)
    // 索引信号按片段计：同一片段里的多个 bigram 只贡献一次 title/tag 命中。
    // 原始计数只用于 reasons/诊断（片段去重后的计数在函数末尾统一重算）。
    if (titleTf > 0) titleHits += 1
    if (tagTf > 0) tagHits += 1
    if (summaryTf > 0) summaryHits += 1
    let tf = 0
    let fieldWeight = 0
    if (titleTf > 0) {
      tf = titleTf
      fieldWeight = weights.title
    } else if (tagTf > 0) {
      tf = tagTf
      fieldWeight = weights.tags
    } else {
      tf = summaryTf
      fieldWeight = weights.summary
    }
    if (tf <= 0 || fieldWeight <= 0) continue
    const saturation = (tf * (k1 + 1))
      / (tf + k1 * (1 - b + b * (docLength / Math.max(1, avgdl))))
    raw += term.weight * fieldWeight * idf * saturation
  }
  // 归一化分必须落在 0..1：BM25 的 tf 饱和在 tf>1 且 docLength≈avgdl 时会略大于 1，
  // 若直接相除，floor 就失去「可解释比值」的含义。
  const normalized = maxRaw > 0 ? Math.min(1, raw / maxRaw) : 0
  // 索引信号按片段去重：一个片段在标题里出现一次就只算一个 title 信号。
  const indexSegments = new Set<number>()
  const titleSegments = new Set<number>()
  const tagSegments = new Set<number>()
  for (const term of query.terms) {
    const segment = segmentOf.get(term.term)
    if (segment === undefined) continue
    if (!titleRedundant && (titleBag.get(term.term) ?? 0) > 0) titleSegments.add(segment)
    if ((tagBag.get(term.term) ?? 0) > 0) tagSegments.add(segment)
    if (titleSegments.has(segment) || tagSegments.has(segment)) indexSegments.add(segment)
  }
  const reasons: string[] = []
  if (titleSegments.size > 0) reasons.push('title')
  if (tagSegments.size > 0) reasons.push('tags')
  if (summaryHits > 0) reasons.push('summary')
  if (titleRedundant) reasons.push('title=summary')
  return {
    raw,
    normalized,
    maxRaw,
    distinctTerms,
    titleHits: titleSegments.size,
    tagHits: tagSegments.size,
    summaryHits,
    indexHits: indexSegments.size,
    segments: hitSegments.size,
    reasons,
  }
}

// ---------------------------------------------------------------------------
// 6. legacy 回退打分（与改造前逐条对齐）
// ---------------------------------------------------------------------------

/** 旧 `matchTopicSets` 的加权（queryWeights 1/√count；title×3 / tags×2 / summary×1）。 */
export function legacyTopicScore(record: TopicSetLike, query: { terms: Map<string, number> }): number {
  const titleBag = bagOf(record.title ?? '')
  const tagBag = bagOf((record.keywords ?? []).map(String).join(' '))
  const summaryBag = bagOf(record.summary ?? '')
  let score = 0
  for (const [term, weight] of query.terms) {
    score += weight * LEGACY_TOPIC_SCORE.title * Math.min(titleBag.get(term) ?? 0, 2)
    score += weight * LEGACY_TOPIC_SCORE.tags * Math.min(tagBag.get(term) ?? 0, 2)
    score += weight * LEGACY_TOPIC_SCORE.summary * Math.min(summaryBag.get(term) ?? 0, 2)
  }
  return score
}

/** 旧 route 提示用的分数：命中词数 / √(索引词数)。 */
export function legacyHintScore(record: TopicSetLike, tokens: Set<string>): number {
  if (tokens.size === 0) return 0
  const bag = new Set(tokenize(`${record.title ?? ''} ${record.summary ?? ''} ${(record.keywords ?? []).join(' ')}`))
  let hits = 0
  for (const token of tokens) if (bag.has(token)) hits += 1
  return hits / Math.sqrt(bag.size || 1)
}

/** 旧 @ 匹配：双向子串，首个命中。 */
export function matchLegacyMention(pool: readonly TopicSetLike[], mention: string): TopicSetLike | undefined {
  const name = String(mention ?? '').trim()
  if (!name) return undefined
  for (const record of pool) {
    const title = String(record.title ?? '').trim()
    if (title.length < 2) continue
    if (title === name || title.includes(name) || name.includes(title)) return record
  }
  return undefined
}

// ---------------------------------------------------------------------------
// 7. 分档
// ---------------------------------------------------------------------------

/**
 * 统一分档（D4 回归断言的核心）：
 * - high 需要**至少两个不同索引信号**（title/tags）且过 highFloor —— 单标题
 *   命中无论叠加多少 bonus 都不会越级；
 * - 其余通过基础门控的都算 medium（值得提示 / 值得让用户裁决）；
 * - low 只属于 legacy 回退路径。
 */
export function tierOfTopicScore(
  detail: Pick<TopicScoreDetail, 'indexHits' | 'normalized' | 'segments'>,
  gate: Pick<TopicGatePolicy, 'minHighIndexHits' | 'highFloor'> = BASE_GATE,
): TopicTier {
  // 单信号守卫：一个词（片段）命中标题 + 一个片段命中标签 = 2 个索引片段，但
  // 只有 1 个意图片段时不得判 high —— 这就是「单标题命中 + 活跃/近期加分 =
  // HIGH」的旧缺陷。high 必须同时满足：≥2 个索引片段、≥2 个命中片段、分数 floor。
  if (
    detail.segments >= 2
    && detail.indexHits >= gate.minHighIndexHits
    && detail.normalized >= gate.highFloor
  ) return 'high'
  return 'medium'
}

// ---------------------------------------------------------------------------
// 8. 卡片渲染与预算（纯选择 / 裁剪）
// ---------------------------------------------------------------------------

/** 激活卡视图。 */
export interface TopicActiveView {
  topicSetId: string
  title: string
  summary?: string
  defaultModel?: { provider: string; model: string }
  members?: readonly TopicMemberLike[]
}

function memberLabel(member: TopicMemberLike): string {
  return String(member.title ?? '').trim() || String(member.sessionId ?? '').trim() || '（未命名分支）'
}

/** 激活卡：标题 + 梗概 + 默认模型 + **最多 N 行**分支。 */
export function renderActiveTopicLines(
  active: TopicActiveView,
  options: { maxMemberLines?: number; maxSummaryChars?: number; maxTitleChars?: number } = {},
): string[] {
  const limit = Math.max(1, Math.min(
    TOPIC_PLAN_LIMITS.maxMemberLines,
    Math.floor(options.maxMemberLines ?? TOPIC_PLAN_LIMITS.maxMemberLines),
  ))
  const title = clipCodepoints(String(active.title ?? ''), options.maxTitleChars ?? TOPIC_PLAN_LIMITS.maxTitleChars)
  const lines = [`${injectionTitle('topic')}${title ? ' ' + title : ''}`]
  const summary = clipCodepoints(
    collapseWhitespace(String(active.summary ?? '')),
    options.maxSummaryChars ?? TOPIC_PLAN_LIMITS.maxSummaryChars,
  )
  lines.push(summary ? `梗概：${summary}` : '梗概：（暂无，随对话滚动更新）')
  if (active.defaultModel) {
    lines.push(`默认模型：${active.defaultModel.provider}/${active.defaultModel.model}`)
  }
  const members = [...(active.members ?? [])].slice(0, limit)
  if (members.length > 0) {
    lines.push('分支：')
    for (const member of members) {
      const model = member.model ? ` · ${member.model}` : ''
      lines.push(`- ${memberLabel(member)}（${member.status ?? 'live'}${model}）`)
    }
  }
  return lines
}

/** 候选卡：标题 + 最多 N 条候选 + 一句「未切换」。 */
export function renderTopicCandidateLines(
  items: readonly TopicCandidateItem[],
  options: { maxCandidates?: number; maxSummaryChars?: number } = {},
): string[] {
  const limit = Math.max(1, Math.min(
    TOPIC_PLAN_LIMITS.maxCandidates,
    Math.floor(options.maxCandidates ?? TOPIC_PLAN_LIMITS.maxCandidates),
  ))
  const lines = [
    injectionTitle('topicCandidate'),
    '检测到可能与当前对话相关的历史话题（未切换，当前对话继续）：',
  ]
  for (const item of items.slice(0, limit)) {
    const summary = clipCodepoints(
      collapseWhitespace(item.summary ?? ''),
      options.maxSummaryChars ?? TOPIC_PLAN_LIMITS.candidateSummaryChars,
    )
    lines.push(`- 『${clipCodepoints(item.title, TOPIC_PLAN_LIMITS.maxTitleChars)}』${summary ? `：${summary}` : ''}`)
  }
  lines.push('需要切换时：在消息里 @话题集名，或执行 /memory switch <话题集名>。')
  return lines
}

/** ask-user 卡：列候选、明确「未切换」，供中枢转述给用户。 */
export function renderTopicAskUserLines(
  items: readonly TopicCandidateItem[],
  options: { maxCandidates?: number } = {},
): string[] {
  const limit = Math.max(1, Math.min(
    TOPIC_PLAN_LIMITS.maxCandidates,
    Math.floor(options.maxCandidates ?? TOPIC_PLAN_LIMITS.maxCandidates),
  ))
  const lines = [
    injectionTitle('topicCandidate'),
    '匹配到多个或中等相似的话题，**尚未切换**；请确认后再决定：',
  ]
  items.slice(0, limit).forEach((item, index) => {
    lines.push(`${index + 1}. 『${clipCodepoints(item.title, TOPIC_PLAN_LIMITS.maxTitleChars)}』（${item.topicSetId}，${item.tier}）`)
  })
  lines.push('确认之前不会改变当前激活话题集；也可以补充说明或强制新建。')
  return lines
}

/** 卡片种类由决策种类唯一决定（绝不把候选卡当成激活卡）。 */
export function cardKindOfDecision(kind: TopicDecisionKind): TopicCardKind {
  if (kind === 'inject-active' || kind === 'activate-explicit') return 'active'
  if (kind === 'hint-candidates') return 'candidates'
  if (kind === 'ask-user') return 'ask-user'
  return 'none'
}

/** 卡片构建输入。 */
export interface TopicCardInput {
  decision: TopicDecision
  items?: readonly TopicCandidateItem[]
  active?: TopicActiveView
  maxCandidates?: number
  maxMemberLines?: number
  /** 可用 token 额度；0/缺省 = 不限（只按上限裁剪）。 */
  grantedTokens?: number
  /** 共享预算总量（仅用于回报）。 */
  totalTokens?: number
  /** 低于该 token 数视为不可读（缺省 TOPIC_PLAN_LIMITS.minCardTokens）。 */
  minTokens?: number
  /** 是否允许按 3→2→1 降级；默认允许。 */
  degrade?: boolean
  /** 单卡 token 硬上限（只会收紧模块上限，不会被调用方放大）。 */
  maxTokens?: number
}

function emptyTopicCard(reason: string, budget: TopicCardPlan['budget']): TopicCardPlan {
  return {
    kind: 'none',
    lines: [],
    text: '',
    tokens: 0,
    candidates: 0,
    members: 0,
    injected: false,
    budget,
    reason,
  }
}

/**
 * 纯卡片的**选择 / 裁剪 / 预算**helper（D6）：
 * - 候选 ≤3、成员 ≤6 行（硬上限，不接受调用方更大值）；
 * - 共享预算：`grantedTokens` 是调用方从 {@link allocateTopicCardBudget} 拿到
 *   的额度；未给时用 `totalTokens` / 不限；
 * - 不足时先按 3→2→1 降级（同一张卡少几行），仍放不下或低于最小可读预算则
 *   **整卡不注入**（返回空文本），绝不注入半张卡；
 * - 任何异常路径都返回空卡，不会退回「无条件注入」。
 */
export function buildTopicCard(input: TopicCardInput): TopicCardPlan {
  const kind = cardKindOfDecision(input.decision.kind)
  const totalTokens = Math.max(0, Math.floor(input.totalTokens ?? 0))
  const granted = Math.max(0, Math.floor(input.grantedTokens ?? 0))
  const minTokens = Math.max(1, Math.floor(input.minTokens ?? TOPIC_PLAN_LIMITS.minCardTokens))
  const maxTokens = Math.max(minTokens, Math.min(
    TOPIC_PLAN_LIMITS.maxCardTokens,
    Math.floor(input.maxTokens ?? TOPIC_PLAN_LIMITS.maxCardTokens),
  ))
  const budgetBase = {
    totalTokens,
    grantedTokens: granted,
    tokens: 0,
    sufficient: false,
    degraded: 0,
  }
  if (kind === 'none') return emptyTopicCard('decision-none', budgetBase)
  const items = [...(input.items ?? [])]
  const candidateCap = Math.max(1, Math.min(TOPIC_PLAN_LIMITS.maxCandidates, Math.floor(input.maxCandidates ?? TOPIC_PLAN_LIMITS.maxCandidates)))
  const memberCap = Math.max(1, Math.min(TOPIC_PLAN_LIMITS.maxMemberLines, Math.floor(input.maxMemberLines ?? TOPIC_PLAN_LIMITS.maxMemberLines)))
  if (kind === 'active' && !input.active) return emptyTopicCard('active-view-missing', budgetBase)
  if ((kind === 'candidates' || kind === 'ask-user') && items.length === 0) return emptyTopicCard('no-candidates', budgetBase)
  const candidateSteps = input.degrade === false
    ? [candidateCap]
    : [...new Set([candidateCap, Math.min(2, candidateCap), 1])]
  const memberSteps = input.degrade === false
    ? [memberCap]
    : [...new Set([memberCap, Math.min(4, memberCap), Math.min(2, memberCap)])]
  const render = (candidateCount: number, memberCount: number): string[] => {
    if (kind === 'active') return renderActiveTopicLines(input.active as TopicActiveView, { maxMemberLines: memberCount })
    if (kind === 'candidates') return renderTopicCandidateLines(items, { maxCandidates: candidateCount })
    return renderTopicAskUserLines(items, { maxCandidates: candidateCount })
  }
  const attempts: Array<{ lines: string[]; candidates: number; members: number; step: number }> = []
  let step = 0
  for (const candidateCount of candidateSteps) {
    for (const memberCount of memberSteps) {
      attempts.push({ lines: render(candidateCount, memberCount), candidates: candidateCount, members: memberCount, step })
      step += 1
    }
  }
  // 预算不限（0）时只取第一版（最大信息量）。
  const pool = granted > 0 ? attempts : attempts.slice(0, 1)
  for (const attempt of pool) {
    const text = attempt.lines.join('\n')
    const tokens = estimateTokens(text)
    if (tokens > maxTokens) continue
    if (granted > 0 && (tokens > granted || tokens < minTokens)) continue
    const budget = { ...budgetBase, tokens, sufficient: true, degraded: attempt.step }
    return {
      kind,
      lines: attempt.lines,
      text,
      tokens,
      candidates: kind === 'active' ? 0 : Math.min(attempt.candidates, items.length),
      members: kind === 'active' ? Math.min(attempt.members, (input.active?.members ?? []).length) : 0,
      injected: true,
      budget,
      reason: attempt.step === 0 ? 'fit' : 'fit-degraded',
    }
  }
  if (granted > 0 && granted < minTokens) return emptyTopicCard('budget-below-min', budgetBase)
  return emptyTopicCard('budget-insufficient', budgetBase)
}

/** 这张卡在共享预算里的需求声明（供 allocateSharedBudget 直接使用）。 */
export function topicCardDemand(demandTokens: number, relevance: number): BudgetDemand {
  return { key: 'topic', demand: Math.max(0, Math.floor(demandTokens)), relevance: Math.max(0, Math.min(1, relevance)) }
}

/**
 * 把话题卡接入**共享 token 预算**（与记忆 / 分支 / 能力卡同一池）。调用方把
 * 所有卡片的 {@link BudgetDemand} 一起交给它，取回 `'topic'` 的额度。
 */
export function allocateTopicCardBudget(totalTokens: number, groups: readonly BudgetDemand[]): Map<string, number> {
  return allocateSharedBudget(totalTokens, groups)
}

// ---------------------------------------------------------------------------
// 9. 主决策函数
// ---------------------------------------------------------------------------

function clampInt(value: number, min: number, max: number): number {
  const numeric = Number.isFinite(value) ? Math.floor(value) : min
  return Math.max(min, Math.min(max, numeric))
}

function activeStatusOf(
  activeId: string,
  rawPool: readonly TopicSetLike[],
  workspaceKey?: string,
): { record: TopicSetLike | undefined; status: TopicDriftState['activeStatus'] } {
  const record = rawPool.find((entry) => entry.id === activeId)
  if (!record) return { record: undefined, status: 'missing' }
  const status = String(record.status ?? 'active')
  if (status !== 'active') return { record, status: 'archived' }
  const scope = String(workspaceKey ?? '').trim()
  const recordScope = String(record.workspaceKey ?? '').trim()
  if (scope && recordScope && !sameWorkspaceKey(recordScope, scope)) return { record, status: 'foreign' }
  return { record, status: 'active' }
}

function activeViewOf(record: TopicSetLike | undefined): TopicActiveView | undefined {
  if (!record) return undefined
  return {
    topicSetId: record.id,
    title: String(record.title ?? ''),
    summary: String(record.summary ?? ''),
    ...(record.defaultModel ? { defaultModel: record.defaultModel } : {}),
    members: [...(record.members ?? [])],
  }
}

function decisionOf(
  entry: TopicEntry,
  kind: TopicDecisionKind,
  reason: string,
  options: { topicSetId?: string; tier?: TopicTier; abstained?: boolean; ownership?: 'none' | 'record' } = {},
): TopicDecision {
  const activation: TopicActivation = kind === 'activate-explicit' ? 'allowed' : 'forbidden'
  const decision: TopicDecision = {
    kind,
    entry,
    activation,
    abstained: options.abstained ?? (kind === 'none' || kind === 'ask-user'),
    reason,
  }
  if (options.topicSetId) decision.topicSetId = options.topicSetId
  if (options.tier) decision.tier = options.tier
  if (options.ownership === 'record' && kind === 'reuse' && options.topicSetId) {
    decision.ownership = { intent: 'record-reuse', topicSetId: options.topicSetId }
  } else if (options.ownership === 'record' && kind === 'create-new') {
    // 新建时还没有 id：调用方新建后回填，但仍不写 routing（D2）。
    decision.ownership = { intent: 'record-new' }
  }
  return decision
}

/** 门控拒绝计数（index / floor / distinct 三个原因 + 总数）。 */
export interface TopicGateRejection {
  index: number
  floor: number
  distinct: number
  total: number
}

interface CandidateScan {
  items: TopicCandidateItem[]
  gateRejected: TopicGateRejection
}

/**
 * 统一候选扫描：打分 → 基础门控 → 分档 → 排序 → 截断。
 * 门控顺序固定（index 先于 floor），诊断里的原因码因此稳定可解释。
 */
export function scanTopicCandidates(
  pool: readonly TopicSetLike[],
  query: TopicQuery,
  options: { gate: TopicGatePolicy; maxCandidates: number; corpus?: TopicCorpus; now?: number },
): CandidateScan {
  const corpus = options.corpus ?? buildTopicCorpus(pool)
  const gate = options.gate
  const gateRejected = { index: 0, floor: 0, distinct: 0, total: 0 }
  const items: TopicCandidateItem[] = []
  for (const record of pool) {
    const detail = scoreTopicSetBm25(record, query, corpus)
    if (detail.segments === 0) continue
    // 「至少 N 个不同有效意图信号」按**片段**计：一个中文词即一个信号，
    // bigram 切片不得把一个词放大成多个信号（短查询越级的根因）。
    if (detail.segments < gate.minIntentTerms) {
      gateRejected.distinct += 1
      gateRejected.total += 1
      continue
    }
    if (detail.indexHits < gate.minIndexHits) {
      // 只在梗概里出现过：不得单独过门（D4 回归断言）。
      gateRejected.index += 1
      gateRejected.total += 1
      continue
    }
    if (detail.normalized < gate.scoreFloor) {
      gateRejected.floor += 1
      gateRejected.total += 1
      continue
    }
    const tier = tierOfTopicScore(detail, gate)
    items.push({
      topicSetId: record.id,
      title: String(record.title ?? ''),
      summary: String(record.summary ?? ''),
      score: Math.round(detail.raw * 1000) / 1000,
      normalized: Math.round(detail.normalized * 1000) / 1000,
      tier,
      distinctTerms: detail.distinctTerms,
      indexHits: detail.indexHits,
      titleHits: detail.titleHits,
      tagHits: detail.tagHits,
      summaryHits: detail.summaryHits,
      reasons: [`${tier}:index`, ...detail.reasons],
    })
  }
  // 排序只用可解释的信号：归一化相关度 → 原始分 → 最近活跃（仅 tie-break）。
  const lastActive = new Map<string, number>()
  for (const record of pool) lastActive.set(record.id, Number(record.lastActiveAt) || 0)
  items.sort((left, right) =>
    right.normalized - left.normalized
    || right.score - left.score
    || (lastActive.get(right.topicSetId) ?? 0) - (lastActive.get(left.topicSetId) ?? 0))
  const limit = Math.max(1, Math.min(TOPIC_PLAN_LIMITS.maxCandidates, Math.floor(options.maxCandidates)))
  return { items: items.slice(0, limit), gateRejected }
}

/** legacy 候选扫描（旧 matchTopicSets：score > 0 即候选，无门控）。 */
function scanLegacyCandidates(
  pool: readonly TopicSetLike[],
  rawQuery: string,
  maxCandidates: number,
): TopicCandidateItem[] {
  const terms = queryWeights(rawQuery)
  const scored: TopicCandidateItem[] = []
  for (const record of pool) {
    const score = legacyTopicScore(record, { terms })
    if (score <= 0) continue
    const tier: TopicTier = score >= LEGACY_MATCH_HIGH_THRESHOLD
      ? 'high'
      : score >= LEGACY_MATCH_MEDIUM_THRESHOLD ? 'medium' : 'low'
    scored.push({
      topicSetId: record.id,
      title: String(record.title ?? ''),
      summary: String(record.summary ?? ''),
      score: Math.round(score * 1000) / 1000,
      normalized: 0,
      tier,
      distinctTerms: terms.size,
      indexHits: 0,
      titleHits: 0,
      tagHits: 0,
      summaryHits: 0,
      reasons: ['legacy:score'],
    })
  }
  scored.sort((left, right) => right.score - left.score)
  return scored.slice(0, Math.max(1, Math.min(TOPIC_PLAN_LIMITS.maxCandidates, maxCandidates)))
}

/** legacy 注入提示扫描（旧 route 提示：命中词数 / √索引词数）。 */
function scanLegacyHints(pool: readonly TopicSetLike[], rawQuery: string, maxCandidates: number): TopicCandidateItem[] {
  const tokens = new Set(tokenize(rawQuery))
  const scored: TopicCandidateItem[] = []
  for (const record of pool) {
    const score = legacyHintScore(record, tokens)
    if (score <= 0) continue
    const tier: TopicTier = score >= LEGACY_MATCH_HIGH_THRESHOLD
      ? 'high'
      : score >= LEGACY_MATCH_MEDIUM_THRESHOLD ? 'medium' : 'low'
    scored.push({
      topicSetId: record.id,
      title: String(record.title ?? ''),
      summary: String(record.summary ?? ''),
      score: Math.round(score * 1000) / 1000,
      normalized: 0,
      tier,
      distinctTerms: tokens.size,
      indexHits: 0,
      titleHits: 0,
      tagHits: 0,
      summaryHits: 0,
      reasons: ['legacy:hint'],
    })
  }
  scored.sort((left, right) => right.score - left.score)
  return scored.slice(0, Math.max(1, Math.min(TOPIC_PLAN_LIMITS.maxCandidates, maxCandidates)))
}

/**
 * 统一话题决策（四入口共用）。
 *
 * 返回值固定为 `{ decision, items, diagnostics, budget }`（外加 query / drift /
 * card 三个只读辅助字段）。**纯函数**：同样的输入永远得到同样的输出，不读
 * store、不写库、不调模型。
 */
export function planTopicSets(input: TopicPlanInput): TopicPlanResult {
  const now = Number.isFinite(input.now) ? Number(input.now) : Date.now()
  const policy = resolveTopicEntryPolicy(input.entry, {
    ...(input.mode ? { mode: input.mode } : {}),
    ...(input.policy ? { policy: input.policy } : {}),
  })
  const mode = policy.mode
  const driftTurns = clampInt(input.driftTurns ?? TOPIC_PLAN_LIMITS.defaultDriftTurns, 1, 10)
  const rawPool = Array.from(input.pool ?? [])
  const { pool, excluded } = filterTopicPool(rawPool, input.workspaceKey)
  const query = reviseTopicQueryQuality(normalizeTopicQuery(input.query))
  // 显式名字有两份视图（D5）：
  // - full：@ 之后到行尾的整段（保留内部冒号/空格），只用于完整标题逐字相等；
  // - short：首个词（到空白/冒号/句读为止），用于受边界约束的首词/短 ID 匹配；
  // - input.mention 是调用方已解析好的名字，两种视图都直接用它。
  const mentionInput = String(input.mention ?? '').trim()
  const mentionFull = mentionInput || extractTopicMentionTail(input.query)
  const mentionShort = mentionInput || extractTopicMention(input.query)
  const corpus = buildTopicCorpus(pool)
  const maxCandidates = Math.max(1, Math.min(
    TOPIC_PLAN_LIMITS.maxCandidates,
    Math.floor(input.maxCandidates ?? policy.maxCandidates),
  ))
  const maxCardTokens = Math.max(TOPIC_PLAN_LIMITS.minCardTokens, Math.min(
    TOPIC_PLAN_LIMITS.maxCardTokens,
    Math.floor(input.maxCardTokens ?? TOPIC_PLAN_LIMITS.maxCardTokens),
  ))

  // ---- 激活 / 漂移（D3）：复用 routing.driftCount，不新增字段 ----
  const activeId = String(input.active?.topicSetId ?? '').trim()
  const activeInfo = activeId
    ? activeStatusOf(activeId, rawPool, input.workspaceKey)
    : { record: undefined, status: 'none' as const }
  const previousDrift = clampInt(input.active?.driftCount ?? 0, 0, driftTurns)
  const activeRecord = activeInfo.record
  const activeInPool = activeRecord ? pool.includes(activeRecord) : false
  const activeDetail = activeRecord && activeInPool ? scoreTopicSetBm25(activeRecord, query, corpus) : undefined
  // 「相关」必须至少两个不同意图片段：单个词重合不算相关（否则挂起永远触发
  // 不了，D3 的退出路径形同虚设）。
  const activeRelevant = Boolean(
    activeInfo.status === 'active'
    && activeDetail
    && query.quality === 'ok'
    && activeDetail.segments >= policy.gate.minIntentTerms
    && activeDetail.indexHits >= policy.gate.minIndexHits
    && activeDetail.normalized >= TOPIC_PLAN_LIMITS.activeRelevanceFloor,
  )
  // D3：一旦挂起（连续低相关达到阈值），就保持挂起，直到**显式激活/恢复**把
  // driftCount 清零；一轮「碰巧像相关」不得自动解除挂起，否则又回到
  // 「停一轮→继续注入」的旧缺陷。显式 @ 走的是本函数更早的 explicit 分支，
  // 它直接返回 drift.current=0，不受这里约束。
  const suspendedBefore = previousDrift >= driftTurns
  const driftBase: TopicDriftState = activeId
    ? {
        previous: previousDrift,
        current: activeInfo.status === 'active' && activeInPool && !suspendedBefore
          ? (activeRelevant ? 0 : Math.min(driftTurns, previousDrift + 1))
          : previousDrift,
        driftTurns,
        suspended: false,
        relevant: activeRelevant && !suspendedBefore,
        activeStatus: activeInfo.status,
      }
    : { previous: 0, current: 0, driftTurns, suspended: false, relevant: false, activeStatus: 'none' }
  driftBase.suspended = driftBase.current >= driftTurns && !isUntransferableActiveStatus(activeInfo.status)
  const drift = driftBase

  const workspaceHash = hashText(String(input.workspaceKey ?? ''), 8)
  const queryHash = hashText(query.normalized, 8)

  const buildResult = (
    decision: TopicDecision,
    items: TopicCandidateItem[],
    gateRejected: TopicGateRejection,
    overrides: {
      drift?: TopicDriftState
      legacy?: TopicDiagnostics['legacy']
      active?: TopicActiveView
      cardItem?: TopicCandidateItem
    } = {},
  ): TopicPlanResult => {
    const resolvedDrift = overrides.drift ?? drift
    // 激活卡必须针对真实的 topicSetId 找到记录：inject-active 是当前激活集；
    // activate-explicit 在显式 @ 的当下尚未写 routing，必须按 decision 里的 id 找，
    // 否则会渲染成旧激活集（展示错卡 = 最糟的一类回归）。
    const activeForCard = decision.kind === 'inject-active' || decision.kind === 'activate-explicit'
      ? (overrides.active ?? activeViewOf(
          rawPool.find((record) => record.id === decision.topicSetId)
            ?? rawPool.find((record) => record.id === activeId),
        ))
      : undefined
    // 卡片要展示的东西：候选用 items；激活卡不需要；结果型卡片由调用方显式给。
    const cardItems = overrides.cardItem
      ? [overrides.cardItem]
      : (cardKindOfDecision(decision.kind) === 'active' ? [] : items)
    // 预算：先量「满卡」需求，再走共享预算分配，最后按真实额度重建。
    const probe = buildTopicCard({
      decision,
      items: cardItems,
      ...(activeForCard ? { active: activeForCard } : {}),
      maxCandidates,
      maxMemberLines: TOPIC_PLAN_LIMITS.maxMemberLines,
      maxTokens: maxCardTokens,
    })
    const demandTokens = probe.tokens
    const totalTokens = Math.max(0, Math.floor(input.budget?.totalTokens ?? 0))
    const explicitGrant = input.budget?.grantedTokens
    const relevance = input.budget?.relevance !== undefined
      ? Math.max(0, Math.min(1, input.budget.relevance))
      : items[0]?.normalized ?? (decision.kind === 'inject-active' ? 0.5 : 0)
    let grantedTokens = 0
    let budgetMode: TopicBudgetSummary['mode'] = 'none'
    let budgetBounded = false
    // dispatch 只做归属判定、不进上下文，因此不参与预算。其余入口一律按共享
    // 预算计量（即使本次决策不产生卡片，也如实回报需求/额度，便于 shadow 校准
    // 「这张卡值不值得占预算」；卡片本身仍为空，绝不注入半张卡）。
    const cardKind = cardKindOfDecision(decision.kind)
    if (decision.entry === 'dispatch') {
      budgetMode = 'none'
    } else if (explicitGrant !== undefined) {
      budgetMode = 'explicit'
      budgetBounded = true
      grantedTokens = Math.max(0, Math.floor(explicitGrant))
    } else if (totalTokens > 0) {
      budgetMode = 'shared'
      budgetBounded = true
      grantedTokens = allocateTopicCardBudget(totalTokens, [topicCardDemand(demandTokens, relevance)]).get('topic') ?? 0
    } else {
      // 不传预算 = 旧行为：只按条数/行数上限裁剪，不因「额度」丢卡。
      budgetMode = 'unbounded'
    }
    // 有卡可注入 = 决策本身会产出卡片，且（若给了额度）额度够付最小可读预算。
    const cardClaimable = cardKind !== 'none' && (!budgetBounded || grantedTokens >= TOPIC_PLAN_LIMITS.minCardTokens)
    const card = budgetMode === 'none' || cardKind === 'none'
      ? emptyTopicCard(cardKind === 'none' ? 'no-card-for-decision' : 'no-card-for-entry', {
          totalTokens, grantedTokens, tokens: 0, sufficient: budgetMode === 'none' ? true : cardClaimable,
          degraded: 0,
        })
      : buildTopicCard({
          decision,
          items: cardItems,
          ...(activeForCard ? { active: activeForCard } : {}),
          maxCandidates,
          maxMemberLines: TOPIC_PLAN_LIMITS.maxMemberLines,
          maxTokens: maxCardTokens,
          ...(budgetBounded ? { grantedTokens } : {}),
          totalTokens,
        })
    const budget: TopicBudgetSummary = {
      key: 'topic',
      mode: budgetMode,
      totalTokens,
      demandTokens,
      grantedTokens,
      usedTokens: card.tokens,
      // sufficient 回答的是「这张卡是否没被预算挡掉」：没有卡片可注入时为 true，
      // 有卡片时以实际注入为准。
      sufficient: budgetMode === 'none' || budgetMode === 'unbounded'
        ? true
        : (cardKind === 'none' ? true : card.injected),
    }
    const diagnostics: TopicDiagnostics = {
      entry: decision.entry,
      mode,
      workspaceHash,
      queryHash,
      queryTokens: query.tokens.length,
      intentTokens: query.intentTerms.length,
      quality: query.quality,
      removed: { envelope: query.removed.envelope, flow: query.removed.flow.length, generic: query.removed.generic.length },
      poolSize: pool.length,
      excluded,
      candidateCount: pool.length,
      gateRejected,
      selected: items.map((item) => ({
        id: item.topicSetId,
        titleHash: hashText(normalizeTopicKey(item.title), 8),
        score: Math.round(item.score * 1000) / 1000,
        normalized: Math.round(item.normalized * 1000) / 1000,
        tier: item.tier,
        reason: item.reasons.join('+'),
      })),
      decision: decision.kind,
      reason: decision.reason,
      ...(decision.tier ? { tier: decision.tier } : {}),
      abstained: decision.abstained,
      activation: decision.activation,
      drift: resolvedDrift,
      budget,
      ...(overrides.legacy ? { legacy: overrides.legacy } : {}),
    }
    return {
      decision, items, diagnostics, budget, query, drift: resolvedDrift, card,
      ...(activeForCard ? { active: activeForCard } : {}),
    }
  }

  // ------------------------------------------------------------------ legacy
  if (mode === 'legacy') {
    const legacyTerms = queryWeights(query.normalized)
    // legacy @：双向子串、首个命中即切换（改造前的 route 行为）。
    if (input.entry !== 'dispatch' && mentionShort) {
      const hit = matchLegacyMention(pool, mentionShort)
      if (hit) {
        const nextDrift = { ...drift, previous: previousDrift, current: 0, suspended: false, relevant: true }
        return buildResult(
          decisionOf('explicit', 'activate-explicit', 'legacy-explicit-substring', { topicSetId: hit.id }),
          [],
          NO_REJECT,
          {
            drift: nextDrift,
            active: activeViewOf(hit),
            legacy: { score: 1, tier: 'high', activation: true },
          },
        )
      }
    }
    if (input.entry === 'explicit') {
      // legacy 下没有命中就不再继续（旧实现命中不了就返回空）。
      return buildResult(
        decisionOf('explicit', 'none', 'legacy-explicit-no-match', { abstained: true }),
        [],
        NO_REJECT,
        { legacy: { score: 0, tier: 'low', activation: false } },
      )
    }
    if (input.entry === 'dispatch') {
      const candidates = scanLegacyCandidates(pool, query.normalized, maxCandidates)
      const scored = candidates.map((item) => {
        let score = item.score
        if (activeId && item.topicSetId === activeId) score += LEGACY_ACTIVE_BONUS
        const record = rawPool.find((entry) => entry.id === item.topicSetId)
        if (record && (Number(record.lastActiveAt) || 0) >= now - LEGACY_RECENT_WINDOW_MS) score += LEGACY_RECENT_BONUS
        return { item, score: Math.round(score * 1000) / 1000 }
      })
      scored.sort((left, right) => right.score - left.score)
      const ranked = scored.map(({ item, score }) => ({ ...item, score }))
      const top = ranked[0]
      if (!top || top.score < LEGACY_MATCH_MEDIUM_THRESHOLD) {
        return buildResult(
          decisionOf('dispatch', 'create-new', 'legacy-none', { ownership: 'record' }),
          ranked,
          NO_REJECT,
          { legacy: { score: top?.score ?? 0, tier: 'low', activation: false } },
        )
      }
      if (top.score >= LEGACY_MATCH_HIGH_THRESHOLD) {
        return buildResult(
          decisionOf('dispatch', 'reuse', 'legacy-high', { topicSetId: top.topicSetId, tier: 'high', ownership: 'record', abstained: false }),
          ranked,
          NO_REJECT,
          { cardItem: top, legacy: { score: top.score, tier: 'high', activation: true } },
        )
      }
      return buildResult(
        decisionOf('dispatch', 'ask-user', 'legacy-medium', { topicSetId: top.topicSetId, tier: 'medium', abstained: false }),
        ranked,
        NO_REJECT,
        { cardItem: top, legacy: { score: top.score, tier: 'medium', activation: false } },
      )
    }
    // legacy 注入：score > 0 即提示（不激活、不改归属）；sticky 用旧 drift 阈值。
    if (activeId && activeInfo.status === 'active' && activeRecord) {
      const threshold = Number.isFinite(input.legacyDriftThreshold) ? Number(input.legacyDriftThreshold) : 1
      const tokens = new Set(tokenize(query.normalized))
      const overlap = legacyHintScore(activeRecord, tokens)
      if (overlap >= threshold) {
        return buildResult(
          decisionOf(input.entry, 'inject-active', 'legacy-active', { topicSetId: activeId }),
          [],
          NO_REJECT,
          { drift: { ...drift, previous: previousDrift, current: 0, relevant: true, suspended: false }, legacy: { score: overlap, tier: 'high', activation: false } },
        )
      }
    }
    if (input.entry === 'prestep') {
      const items = scanLegacyCandidates(pool, query.normalized, maxCandidates)
      if (items.length > 0) {
        return buildResult(
          decisionOf('prestep', 'hint-candidates', 'legacy-hint', { tier: items[0].tier, abstained: false }),
          items,
          NO_REJECT,
          { legacy: { score: items[0].score, tier: items[0].tier, activation: false } },
        )
      }
      return buildResult(
        decisionOf('prestep', 'none', 'legacy-empty', { abstained: true }),
        [],
        NO_REJECT,
        { legacy: { score: 0, tier: 'low', activation: false } },
      )
    }
    const hints = scanLegacyHints(pool, query.normalized, maxCandidates)
    if (hints.length > 0) {
      return buildResult(
        decisionOf('inject', 'hint-candidates', 'legacy-route-hint', { tier: hints[0].tier, abstained: false }),
        hints,
        NO_REJECT,
        { legacy: { score: hints[0].score, tier: hints[0].tier, activation: false } },
      )
    }
    return buildResult(
      decisionOf('inject', 'none', 'legacy-empty', { abstained: true }),
      [],
      NO_REJECT,
      { legacy: { score: 0, tier: 'low', activation: false } },
    )
  }

  // ------------------------------------------------- 显式 @（D5，unified 精确）
  const explicitRequested = input.entry === 'explicit'
    || (Boolean(mentionFull) && input.entry !== 'dispatch')
  if (explicitRequested) {
    if (!mentionFull) {
      return buildResult(
        decisionOf(input.entry, 'none', 'explicit-no-mention', { abstained: true }),
        [],
        NO_REJECT,
      )
    }
    if (!policy.explicitExact) {
      // 仅当调用方显式覆盖 policy.explicitExact=false 时保留旧子串匹配；
      // 默认（含 candidate-gated）一律走下面的两级唯一解析（D5）。
      const hit = matchLegacyMention(pool, mentionShort ?? mentionFull)
      if (!hit) {
        return buildResult(
          decisionOf('explicit', 'none', 'candidate-gated-explicit-no-match', { abstained: true }),
          [],
          NO_REJECT,
        )
      }
      const nextDrift = { ...drift, previous: previousDrift, current: 0, suspended: false, relevant: true }
      return buildResult(
        decisionOf('explicit', 'activate-explicit', 'candidate-gated-explicit-substring', { topicSetId: hit.id }),
        [],
        NO_REJECT,
        { drift: nextDrift, active: activeViewOf(hit) },
      )
    }
    // 两级解析（与 /memory switch、memory_topicsets activate 共用
    // {@link resolveTopicName}）：
    //   1) 完整标题逐字相等（含冒号标题必须能用完整标题 @）；
    //   2) 受边界约束的首词/短 ID（名字后必须是空白/冒号/标点）。
    // 任一多命中 → 列候选、绝不激活；零命中 → 不切换（D5）。
    const resolved = resolveTopicName(pool, mentionFull)
    if (resolved.kind === 'one') {
      const record = resolved.records[0]
      const nextDrift = { ...drift, previous: previousDrift, current: 0, suspended: false, relevant: true }
      return buildResult(
        decisionOf('explicit', 'activate-explicit', 'explicit-' + resolved.matchedBy, { topicSetId: record.id }),
        [],
        NO_REJECT,
        { drift: nextDrift, active: activeViewOf(record) },
      )
    }
    if (resolved.kind === 'many') {
      const ambiguous = resolved.records
      const items: TopicCandidateItem[] = ambiguous.slice(0, maxCandidates).map((record) => ({
        topicSetId: record.id,
        title: String(record.title ?? ''),
        summary: String(record.summary ?? ''),
        score: 0,
        normalized: 0,
        tier: 'medium',
        distinctTerms: 0,
        indexHits: 0,
        titleHits: 0,
        tagHits: 0,
        summaryHits: 0,
        reasons: ['explicit:ambiguous'],
      }))
      return buildResult(
        decisionOf('explicit', 'ask-user', 'explicit-ambiguous', { abstained: false }),
        items,
        NO_REJECT,
        {
          cardItem: {
            topicSetId: items[0].topicSetId,
            title: items[0].title,
            summary: '',
            score: 0,
            normalized: 0,
            tier: 'medium',
            distinctTerms: 0,
            indexHits: 0,
            titleHits: 0,
            tagHits: 0,
            summaryHits: 0,
            reasons: ['explicit:ambiguous'],
          },
        },
      )
    }
    // 无法唯一精确匹配 → 不切换（D5），也不退化成模糊匹配。
    return buildResult(
      decisionOf('explicit', 'none', 'explicit-no-exact-match', { abstained: true }),
      [],
      NO_REJECT,
    )
  }

  // ------------------------------------------------------ 自动路径的质量门
  // D4：注入侧（prestep / inject）低相关一律 abstain —— 通用词、短查询、纯流程
  // 令牌都不生成候选卡。dispatch 不注入卡片，所以这里只记账、继续走到分档：
  // 它需要知道「这一轮与激活集是否相关」才能推进 drift（D3 的退出路径）。
  const lowQuality = (policy.requireQueryQuality && query.quality !== 'ok')
    || querySegments(query.terms.map((term) => term.term)).length < policy.gate.minIntentTerms
  if (lowQuality && input.entry !== 'dispatch') {
    return buildResult(
      decisionOf(input.entry, 'none', policy.requireQueryQuality ? `query-${query.quality}` : 'min-intent', { abstained: true }),
      [],
      NO_REJECT,
      {
        drift: { ...drift, current: activeId ? Math.min(driftTurns, previousDrift + 1) : 0 },
      },
    )
  }

  // ------------------------------------------------------------ sticky（D3）
  if (activeId && activeInfo.status === 'active' && activeRecord) {
    if (drift.suspended) {
      // 挂起：不注入激活卡、不被 dispatch 继承；历史归属保留。候选提示仍然允许
      // （它不改变归属），但激活只能靠显式 @ 恢复。
      if (input.entry === 'dispatch') {
        // 挂起后 dispatch 不再 sticky 继承，落到相似度分档。
      } else {
        const scan = scanTopicCandidates(pool, query, { gate: policy.gate, maxCandidates, corpus })
        if (scan.items.length > 0 && policy.hint) {
          return buildResult(
            decisionOf(input.entry, 'hint-candidates', 'active-suspended', { tier: scan.items[0].tier, abstained: false }),
            scan.items,
            scan.gateRejected,
            { cardItem: scan.items[0] },
          )
        }
        return buildResult(
          decisionOf(input.entry, 'none', 'active-suspended', { abstained: true }),
          [],
          scan.gateRejected,
        )
      }
    } else if (activeRelevant) {
      // dispatch 不注入卡片：相关激活集对派发而言就是「高相似复用」，只记归属。
      if (input.entry === 'dispatch') {
        return buildResult(
          decisionOf('dispatch', 'reuse', 'active-relevant', {
            topicSetId: activeId, tier: 'high', ownership: 'record', abstained: false,
          }),
          [],
          NO_REJECT,
        )
      }
      return buildResult(
        decisionOf(input.entry, 'inject-active', 'active-relevant', { topicSetId: activeId }),
        [],
        NO_REJECT,
      )
    } else if (input.entry === 'dispatch') {
      // 低相关的 sticky：不继承（新一轮匹配），drift 已由上面的 current 记账。
    } else {
      // 低相关但未到挂起阈值：不注入激活卡（D4 abstain），也不提示弱候选。
      return buildResult(
        decisionOf(input.entry, 'none', 'active-low-relevance', { abstained: true }),
        [],
        NO_REJECT,
      )
    }
  }

  // -------------------------------------------------------- 候选与分档（D4）
  const scan = scanTopicCandidates(pool, query, { gate: policy.gate, maxCandidates, corpus })
  if (input.entry === 'dispatch') {
    const top = scan.items[0]
    if (!top) {
      return buildResult(
        decisionOf('dispatch', 'create-new', 'no-candidate', { ownership: 'record' }),
        [],
        scan.gateRejected,
      )
    }
    if (top.tier === 'high') {
      return buildResult(
        decisionOf('dispatch', 'reuse', 'high', { topicSetId: top.topicSetId, tier: 'high', ownership: 'record', abstained: false }),
        scan.items,
        scan.gateRejected,
        { cardItem: top },
      )
    }
    return buildResult(
      decisionOf('dispatch', 'ask-user', 'medium', { topicSetId: top.topicSetId, tier: top.tier, abstained: false }),
      scan.items,
      scan.gateRejected,
      { cardItem: top },
    )
  }
  if (scan.items.length > 0) {
    return buildResult(
      decisionOf(input.entry, 'hint-candidates', 'candidates', { tier: scan.items[0].tier, abstained: false }),
      scan.items,
      scan.gateRejected,
    )
  }
  return buildResult(
    decisionOf(input.entry, 'none', 'no-candidate-after-gates', { abstained: true }),
    [],
    scan.gateRejected,
  )
}

/**
 * 归档 / 跨区 / 已删除的激活集**本来就不该被继承**（D3 第 3 节「一个需要修正
 * 的例外」）：这不是「低相关挂起」，而是不可继承，所以不算 suspended。
 */
function isUntransferableActiveStatus(status: TopicDriftState['activeStatus']): boolean {
  return status === 'archived' || status === 'foreign' || status === 'missing' || status === 'none'
}

// ---------------------------------------------------------------------------
// 10. shadow 对比（P2：只记录 diff，不改变注入/派发结果）
// ---------------------------------------------------------------------------

/** 影子对比：同一输入分别算 legacy 与 unified，并给出只含 id/计数的差异。 */
export function shadowTopicPlans(input: TopicPlanInput): TopicShadowResult {
  const legacy = planTopicSets({ ...input, mode: 'legacy' })
  const unified = planTopicSets({ ...input, mode: 'unified' })
  return { legacy, unified, delta: compareTopicPlans(legacy, unified) }
}

/** 比较两次决策（legacy vs unified），输出结构化差异（无正文）。 */
export function compareTopicPlans(legacy: TopicPlanResult, unified: TopicPlanResult): TopicShadowDelta {
  const legacyIds = legacy.items.map((item) => item.topicSetId)
  const unifiedIds = unified.items.map((item) => item.topicSetId)
  const legacySet = new Set(legacyIds)
  const unifiedSet = new Set(unifiedIds)
  return {
    entry: unified.decision.entry,
    workspaceHash: unified.diagnostics.workspaceHash,
    queryHash: unified.diagnostics.queryHash,
    legacy: {
      decision: legacy.decision.kind,
      reason: legacy.decision.reason,
      activation: legacy.decision.activation,
      abstained: legacy.decision.abstained,
      ids: legacyIds,
      tiers: legacy.items.map((item) => item.tier),
    },
    unified: {
      decision: unified.decision.kind,
      reason: unified.decision.reason,
      activation: unified.decision.activation,
      abstained: unified.decision.abstained,
      ids: unifiedIds,
      tiers: unified.items.map((item) => item.tier),
    },
    diff: {
      decisionChanged: legacy.decision.kind !== unified.decision.kind,
      abstainChanged: legacy.decision.abstained !== unified.decision.abstained,
      activationChanged: legacy.decision.activation !== unified.decision.activation,
      orderChanged: legacyIds.length === unifiedIds.length
        && legacyIds.some((id, index) => id !== unifiedIds[index]),
      tierChanged: legacy.items.some((item, index) => unified.items[index]?.tier !== item.tier),
      addedIds: unifiedIds.filter((id) => !legacySet.has(id)),
      removedIds: legacyIds.filter((id) => !unifiedSet.has(id)),
    },
    counts: { legacyItems: legacy.items.length, unifiedItems: unified.items.length },
  }
}

/** 一行可落盘的 shadow 诊断（只有 hash / id / 计数 / 原因码）。 */
export function renderTopicShadowLine(delta: TopicShadowDelta): string {
  return JSON.stringify({
    e: delta.entry,
    w: delta.workspaceHash,
    q: delta.queryHash,
    l: { d: delta.legacy.decision, a: delta.legacy.abstained, n: delta.counts.legacyItems, ids: delta.legacy.ids },
    u: { d: delta.unified.decision, a: delta.unified.abstained, n: delta.counts.unifiedItems, ids: delta.unified.ids },
    diff: delta.diff,
  })
}

/** 一行可落盘的决策诊断（**无正文**；可直接进日志）。 */
export function renderTopicDiagnosticLine(diagnostics: TopicDiagnostics): string {
  return JSON.stringify({
    e: diagnostics.entry,
    m: diagnostics.mode,
    w: diagnostics.workspaceHash,
    q: diagnostics.queryHash,
    qt: diagnostics.queryTokens,
    it: diagnostics.intentTokens,
    quality: diagnostics.quality,
    pool: diagnostics.poolSize,
    ex: diagnostics.excluded,
    reject: diagnostics.gateRejected,
    d: diagnostics.decision,
    r: diagnostics.reason,
    tier: diagnostics.tier,
    abstain: diagnostics.abstained,
    act: diagnostics.activation,
    drift: diagnostics.drift,
    budget: diagnostics.budget,
    ids: diagnostics.selected.map((item) => item.id),
    th: diagnostics.selected.map((item) => item.titleHash),
  })
}

/**
 * 预算分配完成后，用**同一决策**重建卡片（D6 共享预算）。
 *
 * planTopicSets 在不知道记忆/分支/能力卡需求时可以给出「满卡」，但真正注入前
 * 必须由调用方把本卡的共享额度传进来：额度不足时整卡不注入，绝不注入半张。
 */
export function rerenderTopicCard(
  plan: TopicPlanResult,
  grantedTokens: number,
  totalTokens: number,
  maxCardTokens?: number,
): TopicCardPlan {
  if (plan.card.kind === 'none' || plan.decision.kind === 'none' || plan.decision.entry === 'dispatch') {
    return plan.card
  }
  const maxTokens = Math.max(TOPIC_PLAN_LIMITS.minCardTokens, Math.min(
    TOPIC_PLAN_LIMITS.maxCardTokens,
    Math.floor(maxCardTokens ?? TOPIC_PLAN_LIMITS.maxCardTokens),
  ))
  return buildTopicCard({
    decision: plan.decision,
    items: plan.items,
    ...(plan.active ? { active: plan.active } : {}),
    maxCandidates: TOPIC_PLAN_LIMITS.maxCandidates,
    maxMemberLines: TOPIC_PLAN_LIMITS.maxMemberLines,
    maxTokens,
    grantedTokens: Math.max(0, Math.floor(grantedTokens)),
    totalTokens: Math.max(0, Math.floor(totalTokens)),
  })
}

/** 显式查询（memory_recall / 命令）的话题候选：同一候选生成与排序，门控放宽。 */
export interface TopicRecallRanking {
  items: TopicCandidateItem[]
  query: TopicQuery
  excluded: TopicPoolExclusion
  gateRejected: TopicGateRejection
}

/**
 * 显式查询的话题候选排序（D4）：与自动注入共用同一 BM25、同一排序、同一
 * 索引信号定义，只是**允许单信号与低分**（用户主动问，不是自动塞上下文）。
 * 通用词/空查询仍然没有候选；摘要单独命中仍然不算索引信号。
 */
export function rankTopicSetsForRecall(
  pool: Iterable<TopicSetLike>,
  rawQuery: string,
  options: { workspaceKey?: string; maxCandidates?: number } = {},
): TopicRecallRanking {
  const { pool: kept, excluded } = filterTopicPool(Array.from(pool), options.workspaceKey)
  const query = reviseTopicQueryQuality(normalizeTopicQuery(rawQuery))
  // D4 复验（问题 2）：显式查询的「宽」只放宽分数与信号数，**不放宽查询质量**。
  // empty / short / generic-only 一律零候选——与自动 plan（prestep/inject 的
  // 低质量 abstain）共用 {@link topicCandidatesAllowed} 这一处判定，避免
  // 「自动候选卡 abstain、记忆卡话题行却还在」的两套标准。
  if (!topicCandidatesAllowed(query) || query.terms.length === 0) {
    return { items: [], query, excluded, gateRejected: { ...NO_REJECT } }
  }
  const corpus = buildTopicCorpus(kept)
  const gate: TopicGatePolicy = {
    minIntentTerms: 1,
    minIndexHits: TOPIC_PLAN_LIMITS.minIndexHits,
    minHighIndexHits: TOPIC_PLAN_LIMITS.minHighIndexHits,
    scoreFloor: 0,
    highFloor: TOPIC_PLAN_LIMITS.highFloor,
  }
  const scan = scanTopicCandidates(kept, query, {
    gate,
    maxCandidates: options.maxCandidates ?? TOPIC_PLAN_LIMITS.maxCandidates,
    corpus,
  })
  return { items: scan.items, query, excluded, gateRejected: scan.gateRejected }
}

