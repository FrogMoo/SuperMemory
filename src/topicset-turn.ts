/**
 * 每轮共享的话题决策协调器（R30 / D6 的等价结构）。
 *
 * route 与 prestep 是两个独立的 `agent/pre-step` 监听（Cordis waterfall：
 * 先注册的在外层，prestep 先调用 next() → route 内层执行，然后 prestep 再继续）。
 * 如果没有协调，同一轮会各算一次 plan、各写一次 drift，预算也无法共享。本模块
 * 用「session + turn + step」缓存**同一份** TopicPlanResult：
 *
 *  - 第一个到达的监听计算 plan 并执行唯一一次状态写入（显式激活 / drift 计数）；
 *  - 第二个监听复用同一对象，因此候选卡、记忆卡话题行、分支段与派发匹配的
 *    id 与顺序天然一致；
 *  - 卡片预算由 prestep 在拿到记忆/分支/能力需求后用 {@link rerenderTopicCard}
 *    统一重建（候选卡/激活卡都进同一个共享池），route 不再独立追加卡片。
 *
 * 写入边界（D2）：本模块**只**允许写 `routing.activeTopicSetId` 的路径是
 * plan 的 `activate-explicit`（用户显式 @，且唯一精确命中）；drift 计数只写
 * `driftCount`，绝不改变激活集。dispatch 永不经过这里。
 * @module supermemory/topicset-turn
 */
import type { Context } from '@deepseek-ai/cordis'
import {
  compareTopicPlans, planTopicSets, renderTopicDiagnosticLine, renderTopicShadowLine,
  type TopicActiveInput, type TopicBudgetInput, type TopicEntry, type TopicPlanInput, type TopicPlanResult,
  type TopicPolicyMode, type TopicSetLike, type TopicShadowDelta,
} from './topicset-plan.ts'
import { getRouting, noteRoutingDrift, setRouting, touchTopicSet } from './topicsets.ts'
import { noteTopicSetActivated } from './topic-shape.ts'
import type { Store } from './store.ts'

/** 一轮决策请求（由 route / prestep 共同构造；entry 只影响策略，不影响缓存键）。 */
export interface TopicTurnRequest {
  sessionId: string
  /** 来自 pre-step payload；缺省时退化为一次无缓存决策（测试/直接调用）。 */
  turn?: number
  step?: number
  entry: TopicEntry
  query: string
  pool: readonly TopicSetLike[]
  workspaceKey: string
  mode?: TopicPolicyMode
  driftTurns?: number
  now?: number
  maxCardTokens?: number
  budget?: TopicBudgetInput
}

/** 一次共享决策的结果。 */
export interface TopicTurnState {
  plan: TopicPlanResult
  /** 可落盘的一行诊断（只含 id/hash/计数/原因码，无正文）。 */
  diagnostic: string
  /** candidate-gated 下并行计算的 unified 差异（只记录，不改变行为）。 */
  shadow?: TopicShadowDelta
}

export interface TopicTurnDeps {
  store: Store
  /** 可选：显式激活后的索引形状刷新（无宿主时跳过）。 */
  ctx?: Context
  logger?: { info?: (msg: string) => void; warn?: (msg: string) => void }
  mode: TopicPolicyMode
  driftTurns: number
  /** 灰度：candidate-gated 时对 unified 做 shadow（默认 true）。 */
  shadow: boolean
  maxCardTokens?: number
}

/** 无状态的一次决策（直接 routeBatch 调用 / 测试用；不共享缓存）。 */
export async function resolveTopicTurnOnce(deps: TopicTurnDeps, request: TopicTurnRequest): Promise<TopicTurnState> {
  return computeTopicTurn(deps, request)
}

/** 共享协调器：同一 session+turn+step 只计算一次。 */
export interface TopicTurnResolver {
  resolve(request: TopicTurnRequest): Promise<TopicTurnState>
  /** 测试/诊断：清空缓存。 */
  clear(): void
  /** 缓存条目数（测试断言同一轮只算一次）。 */
  size(): number
}

const CACHE_MAX = 32
const CACHE_TTL_MS = 120_000

function cacheKeyOf(request: TopicTurnRequest): string | undefined {
  const sessionId = String(request.sessionId ?? '').trim()
  const turn = Number(request.turn)
  const step = Number(request.step)
  if (!sessionId || !Number.isFinite(turn) || !Number.isFinite(step)) return undefined
  return sessionId + ':' + turn + ':' + step
}

export function createTopicTurnResolver(deps: TopicTurnDeps): TopicTurnResolver {
  const done = new Map<string, { state: TopicTurnState; at: number }>()
  const pending = new Map<string, Promise<TopicTurnState>>()
  const purge = (): void => {
    const now = Date.now()
    for (const [key, entry] of done) {
      if (now - entry.at > CACHE_TTL_MS) done.delete(key)
    }
    while (done.size > CACHE_MAX) {
      const oldest = done.keys().next().value
      if (oldest === undefined) break
      done.delete(oldest)
    }
  }
  return {
    async resolve(request) {
      const key = cacheKeyOf(request)
      if (!key) return computeTopicTurn(deps, request)
      const cached = done.get(key)
      if (cached) return cached.state
      const running = pending.get(key)
      if (running) return running
      const task = computeTopicTurn(deps, request).then((state) => {
        purge()
        done.set(key, { state, at: Date.now() })
        return state
      }).finally(() => {
        pending.delete(key)
      })
      pending.set(key, task)
      return task
    },
    clear() { done.clear(); pending.clear() },
    size() { return done.size },
  }
}

async function computeTopicTurn(deps: TopicTurnDeps, request: TopicTurnRequest): Promise<TopicTurnState> {
  const sessionId = String(request.sessionId ?? '').trim()
  const routing = sessionId ? getRouting(deps.store, sessionId) : undefined
  const active: TopicActiveInput | undefined = routing?.activeTopicSetId
    ? { topicSetId: routing.activeTopicSetId, driftCount: routing.driftCount }
    : undefined
  const input: TopicPlanInput = {
    entry: request.entry,
    query: request.query,
    pool: request.pool,
    workspaceKey: request.workspaceKey,
    mode: request.mode ?? deps.mode,
    driftTurns: request.driftTurns ?? deps.driftTurns,
    ...(active ? { active } : {}),
    ...(request.now !== undefined ? { now: request.now } : {}),
    ...(request.maxCardTokens !== undefined || deps.maxCardTokens !== undefined
      ? { maxCardTokens: request.maxCardTokens ?? deps.maxCardTokens }
      : {}),
    ...(request.budget ? { budget: request.budget } : {}),
  }
  const plan = planTopicSets(input)
  // ---- 唯一一次状态写入（D2/D3）----
  if (sessionId) {
    try {
      if (plan.decision.kind === 'activate-explicit' && plan.decision.activation === 'allowed' && plan.decision.topicSetId) {
        const topicSetId = plan.decision.topicSetId
        await setRouting(deps.store, sessionId, { activeTopicSetId: topicSetId, driftCount: 0 })
        await touchTopicSet(deps.store, topicSetId)
        if (deps.ctx) {
          noteTopicSetActivated(
            {
              ctx: deps.ctx,
              store: deps.store,
              logger: {
                warn: deps.logger?.warn ?? (() => {}),
                ...(deps.logger?.info ? { info: deps.logger.info } : {}),
              },
            },
            topicSetId,
          )
        }
      } else if (routing?.activeTopicSetId) {
        const current = Math.max(0, Math.trunc(Number(plan.drift.current) || 0))
        const previous = Math.max(0, Math.trunc(Number(routing.driftCount) || 0))
        // 漂移增量统一走 topicsets.ts 的 noteRoutingDrift（与 /memory status、
        // resolveStickyTopicSet 共用同一计数/封顶语义）；归零只写 driftCount，
        // 绝不触碰 activeTopicSetId。显式 @ 已在上面处理。
        if (current > previous) {
          await noteRoutingDrift(deps.store, sessionId, plan.drift.driftTurns)
        } else if (current === 0 && previous > 0) {
          await setRouting(deps.store, sessionId, { driftCount: 0 })
        }
        if (plan.decision.kind === 'inject-active') await touchTopicSet(deps.store, routing.activeTopicSetId)
      }
    } catch (error) {
      deps.logger?.warn?.('supermemory: topic routing write skipped: ' + String(error).slice(0, 160))
    }
  }
  const diagnostic = renderTopicDiagnosticLine(plan.diagnostics)
  let shadow: TopicShadowDelta | undefined
  if (deps.shadow && (request.mode ?? deps.mode) === 'candidate-gated') {
    try {
      const unified = planTopicSets({ ...input, mode: 'unified' })
      shadow = compareTopicPlans(plan, unified)
      deps.logger?.info?.('supermemory: topic shadow ' + renderTopicShadowLine(shadow))
    } catch (error) {
      deps.logger?.warn?.('supermemory: topic shadow skipped: ' + String(error).slice(0, 160))
    }
  }
  deps.logger?.info?.('supermemory: topic diag ' + diagnostic)
  return { plan, diagnostic, ...(shadow ? { shadow } : {}) }
}
