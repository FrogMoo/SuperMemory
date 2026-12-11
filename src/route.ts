/**
 * Pre-step topic-set routing (§1.2): explicit mention → sticky + drift →
 * keyword candidates, then the context card.
 *
 * R30/D1: 决策不再在本文件里各写一套。候选生成、L0 噪声过滤、相关性门控、
 * 分档、诊断与预算全部由 `topicset-plan.ts` 统一给出；本文件只负责：
 *  - 把 plan 的四类决策映射成 route 的 outcome（激活卡 / 候选提示 / 无）；
 *  - 通过共享协调器（`topicset-turn.ts`）保证同一轮只计算一次、只写一次状态；
 *  - 明确候选卡永不切换激活集（D2），显式 @ 才允许激活（D5）。
 *
 * Waterfall etiquette: always `next()` first and pass the full decision
 * through; we only append the topicset context message.
 * @module supermemory/route
 */
import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { UserMessage, createUserMessage as CreateUserMessage } from '@deepseek-ai/dsh-llm'
import { loadHostModule } from './host.ts'
import { injectionTitle } from './injection-titles.ts'
import { injectionSource } from './source.ts'
import type { Store } from './store.ts'
import { workspaceKeyOf } from './store.ts'
import { resolveRole } from './role.ts'
import { listTopicSets } from './topicsets.ts'
import {
  renderActiveTopicLines, type TopicPolicyMode, type TopicSetLike,
} from './topicset-plan.ts'
import {
  resolveTopicTurnOnce, type TopicTurnResolver,
} from './topicset-turn.ts'
import type { TopicSet } from './schema.ts'

/**
 * 固化能力（capability）的路由规则——模型可见文案的单一事实来源：
 * memory_toolize 的工具描述与每个能力工具的描述都引用它（src/tools.ts /
 * src/composite.ts）。规则要点：scope 内高频事务优先固化/更新能力，不要每次
 * 现敲命令；能力连续失败或文档与现状不符时必须更新能力，而不是绕过它。
 */
export const CAPABILITY_ROUTING_RULES = '固化能力（capability）路由规则：'
  + '① 在能力适用范围（scope）内遇到高频事务（git 同步/提交/推送、构建、验证、测试、发布等）时，优先调用已固化能力（sm_cap_*，默认预演、写操作 confirm=true 确认真实执行），不要每次现敲命令；'
  + '② 重复工作先沉淀经验：判断型、易变的流程用 memory_toolize register 产出/更新能力知识面（描述写「何时用」，正文写触发条件/步骤/关键坑/验证；模型用 sm_cap_doc 按需读取，不要用宿主 skill 工具加载能力），不要满足于一次性工作；确实需要固定入口命令时才固化能力（入口命令 + 文档 + 适用范围）；'
  + '③ 能力执行连续失败、或文档与现状不符时，必须用 memory_toolize register 同名更新能力（version+1、changelog 记录原因），不要绕过它手敲命令；'
  + '④ 用 memory_toolize refresh-builtin 刷新内置能力并查看差异报告与健康度（使用次数、成败分列、连续失败、文档/适用范围缺失、零使用），按信号决定更新还是停用；'
  + '⑤ 职责边界（R55）：中枢只能只读检查——用 sm_cap_doc 读知识面判断是否适用，执行必须 memory_dispatch 派发到分支（sm_cap_* 在中枢被 HUB_CAPABILITY_EXEC_DENIED 拒绝）；分支才是执行者（默认预演，写操作 confirm=true）。'

/** 激活卡尾行的收口文案（中枢专用；与 R24 同源）。 */
export const TOPIC_ACTIVE_CARD_NOTE = '如需把实质工作分派到分支，调用 memory_dispatch；本会话是中枢，只做判断与整合；派发回执后立即结束本轮回复，分支完成后 relay 会自动开启新一轮对话。'

export interface RouteConfig {
  enabled: boolean
  /** 连续低相关轮数达到该值即挂起激活卡注入与 sticky 继承（D3）。 */
  driftTurns: number
  /** **legacy 回滚路径** 的归一化重合度阈值（0~1）。新决策路径不读它。 */
  driftThreshold: number
  /** 关键词命中时注入静默提示卡片（不询问、不切换激活话题集）。 */
  hint: boolean
  /** R30/D1：legacy / candidate-gated / unified（默认安全灰度 candidate-gated）。 */
  planProfile: TopicPolicyMode
  /** R30/P2：candidate-gated 下对 unified 做 shadow（只记录差异）。 */
  topicShadow: boolean
  /** 单张话题卡的 token 上限（只能收紧模块硬上限）。 */
  topicMaxTokens?: number
  /**
   * 保留键（**未实现**）：当前版本没有任何 LLM 语义回退路径，这个开关不会生效。
   * 保留是为了旧配置能继续加载；不要把「已配置」当成「已启用」。
   */
  llmFallback?: boolean
}

export interface RouteDeps {
  store: Store
  config: RouteConfig
  logger: { warn: (msg: string) => void; info: (msg: string) => void }
  /** Host context (R19 需求⑥: activation may refresh the set's LLM shape). */
  ctx?: Context
  /** 与 prestep 共享的每轮协调器；缺省时本文件做一次无缓存决策（测试路径）。 */
  topicTurn?: TopicTurnResolver
  /** prestep 负责按共享预算注入话题卡时，route 不再自己追加（避免双卡）。 */
  suppressCard?: boolean
}

interface RouteOutcome {
  topicSetId?: string
  created?: string
  card?: string
  /** R57: which registered card the `card` text is — the source label follows it. */
  cardKind?: 'topic' | 'topicCandidate'
}

function textOf(message: UserMessage): string {
  return (message.content ?? [])
    .map((block: { type: string; text?: string }) => (block.type === 'text' ? String(block.text ?? '') : ''))
    .filter(Boolean).join('\n')
}

/** 把 plan 的激活卡补上中枢收口文案（卡片本身仍由 plan 渲染/裁剪）。 */
function withActiveNote(text: string): string {
  if (!text) return text
  return text.includes('派发回执后立即结束本轮回复') ? text : text + '\n' + TOPIC_ACTIVE_CARD_NOTE
}

/** 本轮候选池：同工作区、active（listTopicSets 已按 lastActiveAt 排序）。 */
function candidatePool(store: Store, workspaceKey: string): TopicSetLike[] {
  return listTopicSets(store, workspaceKey).map(([id, topicSet]) => ({
    id,
    title: topicSet.title,
    summary: topicSet.summary,
    keywords: topicSet.keywords,
    status: topicSet.status,
    workspaceKey: topicSet.workspaceKey,
    lastActiveAt: topicSet.lastActiveAt,
    ...(topicSet.defaultModel ? { defaultModel: topicSet.defaultModel } : {}),
    members: topicSet.members,
  }))
}

/**
 * Run routing for one user batch. Returns the outcome (possibly empty when
 * routing declines); never throws — a routing failure must not block the hub.
 *
 * Only hub sessions route: branches (plugin-created topicset members) and
 * delegated sessions (subagents, `delegationDepth > 0`) are skipped, so a
 * worker is never parked on a routing confirmation.
 */
export async function routeBatch(
  ctx: Context | undefined,
  deps: RouteDeps,
  agent: unknown,
  sessionId: string,
  text: string,
  signal?: AbortSignal,
  position: { turn?: number; step?: number } = {},
): Promise<RouteOutcome> {
  const { store, config, logger } = deps
  if (!config.enabled || !text.trim()) return {}
  const header = (agent as { session?: { header?: { cwd?: string; delegationDepth?: number } } })?.session?.header
  const workspaceKey = workspaceKeyOf(header?.cwd)
  if ((header?.delegationDepth ?? 0) > 0) return {}
  if (isBranchSession(store, sessionId)) return {}
  const mode = config.planProfile
  const request = {
    sessionId,
    entry: 'inject' as const,
    query: text,
    pool: candidatePool(store, workspaceKey),
    workspaceKey,
    mode,
    driftTurns: config.driftTurns,
    ...(position.turn !== undefined ? { turn: position.turn } : {}),
    ...(position.step !== undefined ? { step: position.step } : {}),
    ...(config.topicMaxTokens !== undefined ? { maxCardTokens: config.topicMaxTokens } : {}),
  }
  const state = deps.topicTurn
    ? await deps.topicTurn.resolve(request)
    : await resolveTopicTurnOnce({
        store,
        ...(deps.ctx ? { ctx: deps.ctx } : {}),
        logger,
        mode,
        driftTurns: config.driftTurns,
        shadow: config.topicShadow,
        ...(config.topicMaxTokens !== undefined ? { maxCardTokens: config.topicMaxTokens } : {}),
      }, request)
  const plan = state.plan
  const decision = plan.decision
  if (decision.kind === 'activate-explicit' && decision.activation === 'allowed') {
    return {
      ...(decision.topicSetId ? { topicSetId: decision.topicSetId } : {}),
      ...(plan.card.injected ? { card: withActiveNote(plan.card.text), cardKind: 'topic' } : {}),
    }
  }
  if (decision.kind === 'inject-active') {
    return {
      ...(decision.topicSetId ? { topicSetId: decision.topicSetId } : {}),
      ...(plan.card.injected ? { card: withActiveNote(plan.card.text), cardKind: 'topic' } : {}),
    }
  }
  if ((decision.kind === 'hint-candidates' || decision.kind === 'ask-user') && config.hint && plan.card.injected) {
    return { card: plan.card.text, cardKind: 'topicCandidate' }
  }
  return {}
}

/**
 * True when the session is one of this plugin's branch sessions.
 *
 * R35: the local R19 rule (prefix + fork member) was a SECOND branch authority —
 * it missed `dispatches.branchSessionId`, so a dispatch branch reached through
 * `mode: continue` on a non-`branch-*` id could be routed as a hub. Resolution
 * now goes through {@link resolveRole}, the single authority (branch facts win,
 * then positive hub marks, otherwise other).
 */
function isBranchSession(store: Store, sessionId: string): boolean {
  return resolveRole(store, { id: sessionId }).role === 'branch'
}

/** The model-facing topicset context card (§1.2 final step) — command output. */
export function renderCard(topicSet: TopicSet | undefined): string {
  if (!topicSet) return ''
  const lines = renderActiveTopicLines({
    topicSetId: '',
    title: topicSet.title,
    summary: topicSet.summary,
    ...(topicSet.defaultModel ? { defaultModel: topicSet.defaultModel } : {}),
    members: topicSet.members,
  })
  lines.push(TOPIC_ACTIVE_CARD_NOTE)
  return lines.join('\n')
}

/**
 * Attach routing to the pre-step waterfall. `next()` is always called and the
 * full decision passed through; only the context message is appended.
 *
 * When prestep owns topic-card injection (`suppressCard`), this listener still
 * runs the shared decision (activation/drift) but does not append a card: the
 * single sink then applies the shared token budget with the other cards.
 */
export function attachRoute(ctx: Context, deps: RouteDeps): () => void {
  if (!deps.config.enabled) return () => {}
  let createMessage: typeof CreateUserMessage | undefined
  const ensureFactory = async () => {
    if (!createMessage) {
      const llm = await loadHostModule('@deepseek-ai/dsh-llm')
      createMessage = llm.createUserMessage as typeof CreateUserMessage
    }
    return createMessage
  }

  return ctx.on('agent/pre-step', async (payload, next) => {
    let decision: PreStepDecision
    try {
      decision = await next()
    } catch (error) {
      deps.logger.warn(`supermemory: route next() failed: ${String(error)}`)
      throw error
    }
    if (decision.kind !== 'enter') return decision
    const messages = decision.messages ?? []
    if (!messages.some((m) => m.source?.kind === 'user')) return decision
    try {
      const sessionId = String(payload.agent?.id ?? '')
      const text = messages.map(textOf).filter(Boolean).join('\n')
      // Same numeric defaults as prestep (0 when the host omits them): both
      // listeners must derive the SAME cache key, or the turn would be planned
      // twice and drift would be counted twice.
      const payloadTurn = Number((payload as { turn?: unknown }).turn) || 0
      const payloadStep = Number((payload as { step?: unknown }).step) || 0
      const outcome = await routeBatch(ctx, deps, payload.agent, sessionId, text, payload.signal, {
        turn: payloadTurn,
        step: payloadStep,
      })
      if (!outcome.card || deps.suppressCard) return decision
      const factory = await ensureFactory()
      // R57: the card label (host 「上下文注入 <label>」) names the card the same
      // way its first line does — the registered kind, not a generic kind.
      const cardSource = outcome.cardKind === 'topicCandidate'
        ? injectionSource('topicCandidate', { form: 'recall' })
        : injectionSource('topic', { form: 'recall' })
      const card = factory({
        content: [{ type: 'text', text: outcome.card }],
        source: cardSource,
      })
      return { ...decision, messages: [...decision.messages, card] }
    } catch (error) {
      deps.logger.warn(`supermemory: routing skipped: ${String(error).slice(0, 200)}`)
      return decision
    }
  })
}
