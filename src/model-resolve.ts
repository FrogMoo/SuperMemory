/**
 * R62: ONE model-resolution entry for every session this plugin creates,
 * resumes or wakes.
 *
 * The defect this module removes: `createHubSession`, `createTopicSetSession`
 * and `acquireBranch` treated "no `model_defaults` row" as "create a bare
 * agent" (no `AgentOptions`, no recorded selection). The host's
 * `Agent.preStep` then threw
 *   `agent "<id>" has no provider/model: set AgentOptions.provider and
 *     AgentOptions.model or record a model selection`
 * on the first turn — which reached the user as an "UNKNOWN" failure with no
 * route. The gap was never only creation: every resume/wake entry (panel send,
 * memory_resume, reconcile, branch restore, dispatch resume, relay delivery to
 * a hub) could drive a session that has neither an options route nor a durable
 * `model/selection` event.
 *
 * Precedence (one fixed order for hubs and branches):
 *   1. `explicit`          — the composer choice / memory_set_model / a user
 *                             continuation route from memory_resume;
 *   2. `memberOverride`    — a persisted per-branch override (`/memory model
 *                             branch`, the panel) — a user decision, so it ranks
 *                             immediately below an explicit argument;
 *   3. `topicSetDefault`   — the topic set's own default model;
 *   4. `workspace`         — the workspace's kind default (hub | branch);
 *   5. `hub`               — the hub agent's CURRENT selection;
 *   6. `host`              — the host default:
 *                             `ctx.agentDefaultModel.currentSelection()`;
 *   7. nothing              — the caller MUST refuse to create/wake, with a
 *                             clear, actionable message (never a bare agent).
 *
 * Persistence is the second half of the fix: `agent.model.select()` appends a
 * durable `model/selection` event, so the route survives a restart — including
 * the host GUI's own resume, which only supplies its own default. Before R62
 * the route lived only in the creation-time options and was gone after the
 * process restarted.
 *
 * The host services are read through optional `ctx.get(...)` calls: this module
 * must not add an `inject` requirement for a deployment (headless/minimal
 * profile) that does not load `agentDefaultModel`; it simply degrades to
 * "no host default".
 * @module supermemory/model-resolve
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from './model.ts'
import { hubSelection } from './model.ts'
import { defaultModelFor } from './model-defaults.ts'
import { workspaceKeyOf, type Store } from './store.ts'

/** Where a resolved route came from (audit trail, relay text, logging). */
export type ModelSource =
  | 'explicit'
  | 'member'
  | 'topic-set'
  | 'workspace'
  | 'hub'
  | 'host'
  /** The agent already reported a selection; nothing was resolved or written. */
  | 'existing'
  | 'none'

/** One resolution outcome: a route (when any) and where it came from. */
export interface ModelResolution {
  /** The route to apply; absent only when NOTHING could be resolved. */
  selection?: ModelSelection
  source: ModelSource
}

/** What the resolver may read (both optional: a test/headless call degrades). */
export interface ModelResolveDeps {
  ctx?: Context
  store?: Store
}

/** The facts the precedence order is computed from. */
export interface ModelResolveInput {
  /** Caller-chosen route: composer pick, memory_set_model, memory_resume model. */
  explicit?: ModelSelection | undefined
  /** A persisted per-branch override (a user decision). */
  memberOverride?: ModelSelection | undefined
  /** The topic set's own default model. */
  topicSetDefault?: ModelSelection | undefined
  /** 'hub' or 'branch': which workspace default applies. */
  kind: 'hub' | 'branch'
  /** Workspace key (canonical) or its cwd; either is accepted. */
  workspaceKey?: string | undefined
  cwd?: string | undefined
  /** The hub agent whose current selection is the 5th fallback. */
  hubAgent?: unknown
  /** The hub's current selection when the agent object is unavailable. */
  hubSelection?: ModelSelection | undefined
}

/** A complete provider+model pair (effort preserved), or undefined. */
export function asSelection(value: unknown): ModelSelection | undefined {
  if (!value || typeof value !== 'object') return undefined
  const row = value as { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
  const provider = typeof row.provider === 'string' ? row.provider.trim() : ''
  const model = typeof row.model === 'string' ? row.model.trim() : ''
  if (!provider || !model) return undefined
  const effort = typeof row.reasoningEffort === 'string' ? row.reasoningEffort.trim() : ''
  return { provider, model, ...(effort ? { reasoningEffort: effort } : {}) }
}

/** Structural view of the host Agent's model knob (@deepseek-ai/dsh-agent). */
export interface AgentModelLike {
  current?: () => unknown
  select?: (selection: unknown) => void
}

/** The agent's model knob, when the host exposes one. */
export function agentModelOf(agent: unknown): AgentModelLike | undefined {
  const model = (agent as { model?: unknown } | undefined)?.model
  if (!model || typeof model !== 'object') return undefined
  return model as AgentModelLike
}

/** Whether the agent can both read and write its selection. */
export function agentSupportsModel(agent: unknown): boolean {
  const model = agentModelOf(agent)
  return Boolean(model && typeof model.current === 'function' && typeof model.select === 'function')
}

/** The agent's CURRENT route (a recorded selection, else its options). */
export function readAgentSelection(agent: unknown): ModelSelection | undefined {
  const model = agentModelOf(agent)
  if (!model || typeof model.current !== 'function') return undefined
  try { return asSelection(model.current()) } catch { return undefined }
}

/** The agent session's cwd (workspace of the session, not of the caller). */
export function agentCwdOf(agent: unknown): string | undefined {
  const cwd = (agent as { session?: { header?: { cwd?: string } } } | undefined)?.session?.header?.cwd
  return typeof cwd === 'string' && cwd ? cwd : undefined
}

/**
 * The HOST default model (`ctx.agentDefaultModel.currentSelection()`).
 *
 * Read through `ctx.get` on purpose: no `inject` entry is added, so a profile
 * without the service (or an older host) answers undefined instead of throwing.
 * An empty provider/model pair is NOT a selection: the host config can be blank
 * while the service still exists, and treating an empty pair as a route is
 * exactly the kind of fabricated model this round removes.
 */
export function hostDefaultSelection(ctx?: Context): ModelSelection | undefined {
  if (!ctx) return undefined
  try {
    const service = (ctx as unknown as { get?: (name: string) => unknown }).get?.('agentDefaultModel') as
      | { currentSelection?: () => unknown }
      | undefined
    if (!service || typeof service.currentSelection !== 'function') return undefined
    return asSelection(service.currentSelection())
  } catch {
    return undefined
  }
}

/** Human label of one source (relay text, diagnostics). */
export function sourceLabel(source: ModelSource): string {
  switch (source) {
    case 'explicit': return '显式选择'
    case 'member': return '分支级覆盖'
    case 'topic-set': return '话题集默认'
    case 'workspace': return '工作区默认'
    case 'hub': return '中枢当前模型'
    case 'host': return '宿主默认'
    case 'existing': return '会话已有模型'
    case 'none': return '无'
  }
}

/** "provider/model（思考强度 x）" for messages and audit lines. */
export function describeSelection(selection: ModelSelection | undefined): string {
  if (!selection) return '（无）'
  return selection.provider + '/' + selection.model + (selection.reasoningEffort ? '（思考强度 ' + selection.reasoningEffort + '）' : '')
}

/** Same provider+model, ignoring the effort. */
export function sameModelRoute(left: ModelSelection | undefined, right: ModelSelection | undefined): boolean {
  if (!left || !right) return false
  return left.provider === right.provider && left.model === right.model
}

/** Same complete selection (an absent effort is its own value; '' = absent). */
export function sameModelSelection(left: ModelSelection | undefined, right: ModelSelection | undefined): boolean {
  if (!left || !right) return false
  const effortLeft = left.reasoningEffort ? left.reasoningEffort.trim() : ''
  const effortRight = right.reasoningEffort ? right.reasoningEffort.trim() : ''
  return left.provider === right.provider && left.model === right.model && effortLeft === effortRight
}

/** Shared actionable hint appended to every "no model" message. */
export const NO_MODEL_HINT = '请先在 SuperMemory 面板「设置 → 默认模型」中为该类会话选择模型，'
  + '或用 memory_set_model / 启动器显式指定 provider/model，也可以在宿主设置里配置默认模型后重试。'

/** One actionable, user-facing reason why a session cannot run. */
export function noModelMessage(kind: 'hub' | 'branch', action = '运行'): string {
  const what = kind === 'hub' ? '中枢会话' : '分支会话'
  return '该' + what + '没有可用模型（provider/model 均未设置），无法' + action + '：' + NO_MODEL_HINT
}

/**
 * A create/wake refusal that means "no provider/model", not a provider outage.
 *
 * Typed so the dispatch/reconcile/panel paths can report category
 * `model-route` (deterministic → a blocking question) instead of "UNKNOWN".
 */
export class ModelUnavailableError extends Error {
  readonly code = 'MODEL_UNAVAILABLE'
  constructor(message: string) {
    super(message)
    this.name = 'ModelUnavailableError'
  }
}

/** Type guard that also tolerates a cross-module copy of the class. */
export function isModelUnavailable(error: unknown): error is ModelUnavailableError {
  return error instanceof ModelUnavailableError
    || (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'MODEL_UNAVAILABLE')
}

/** Resolve one session's route by the fixed precedence order above. */
export function resolveModelForSession(deps: ModelResolveDeps, input: ModelResolveInput): ModelResolution {
  const explicit = asSelection(input.explicit)
  if (explicit) return { selection: explicit, source: 'explicit' }
  const member = asSelection(input.memberOverride)
  if (member) return { selection: member, source: 'member' }
  const topicDefault = asSelection(input.topicSetDefault)
  if (topicDefault) return { selection: topicDefault, source: 'topic-set' }
  const key = String(input.workspaceKey ?? '').trim() || (input.cwd ? workspaceKeyOf(input.cwd) : '')
  if (key) {
    const workspaceDefault = asSelection(defaultModelFor(deps.store, key, input.kind))
    if (workspaceDefault) return { selection: workspaceDefault, source: 'workspace' }
  }
  const hub = asSelection(input.hubSelection) ?? asSelection(hubSelection(input.hubAgent))
  if (hub) return { selection: hub, source: 'hub' }
  const host = hostDefaultSelection(deps.ctx)
  if (host) return { selection: host, source: 'host' }
  return { source: 'none' }
}

/** Input of {@link ensureAgentModel}: the resolution facts plus the agent. */
export interface EnsureAgentModelInput extends ModelResolveInput {
  agent: unknown
  /**
   * When true (brand-new plugin-created session), apply the resolved selection
   * even if the host factory pre-populated a different live fallback route.
   */
  force?: boolean
}

/** Outcome of the guard. `ok:false` means the caller must NOT start a turn. */
export interface EnsureAgentModelResult {
  ok: boolean
  /**
   * kept = the agent already had a model (never overwritten; for the SAME route
   *        select() is still called, which persists a creation-only fallback);
   * applied = this call resolved + persisted a route the agent did not have;
   * none = nothing resolvable → refuse;
   * unsupported = the host exposes no model knob (nothing to verify/write).
   */
  action: 'kept' | 'applied' | 'none' | 'unsupported'
  selection?: ModelSelection
  source?: ModelSource
  /** Actionable text for the refusal (and the audit line when applied). */
  message?: string
}

/**
 * The universal guard: make sure ONE agent has a model before its turn starts.
 *
 * Rules (the user's explicit selection is never overwritten):
 *  - the agent already reports a DIFFERENT selection → keep it untouched;
 *  - the agent reports the SAME selection → `select()` it: a no-op when it is
 *    recorded, and the durable write when the route only came from the
 *    creation-time options (the restart-losing case);
 *  - the agent reports NOTHING → resolve by precedence and `select()` it;
 *  - nothing resolves → `ok:false` with an actionable message (callers must
 *    refuse to create/followup — the host would otherwise fail the turn as
 *    UNKNOWN with no route).
 *
 * Never throws; every host read/write is defensive.
 */
export function ensureAgentModel(deps: ModelResolveDeps, input: EnsureAgentModelInput): EnsureAgentModelResult {
  const model = agentModelOf(input.agent)
  const resolution = resolveModelForSession(deps, input)
  if (!model || typeof model.current !== 'function' || typeof model.select !== 'function') {
    const current = readAgentSelection(input.agent)
    return {
      ok: true,
      action: 'unsupported',
      ...(current ? { selection: current, source: 'existing' as ModelSource } : {}),
      message: '宿主 agent 未暴露 model 接口：无法校验或写入模型，交由宿主路由决定。',
    }
  }
  const current = readAgentSelection(input.agent)
  if (current) {
    if (resolution.selection && sameModelSelection(current, resolution.selection)) {
      try {
        // Already the same route: select() is a NO-OP when the session recorded
        // it, and the durable write when the route only came from the creation
        // options. `action` stays 'kept' because the route itself is unchanged.
        model.select(resolution.selection)
        return {
          ok: true,
          action: 'kept',
          selection: current,
          source: resolution.source,
          message: '会话模型已确认为 ' + describeSelection(current) + '（来源：' + sourceLabel(resolution.source) + '）。',
        }
      } catch {
        // A host-owned/read-only agent: the live route still works for THIS
        // process, so this is a keep, not a refusal.
        return { ok: true, action: 'kept', selection: current, source: 'existing' }
      }
    }
    if (!input.force || !resolution.selection) {
      return { ok: true, action: 'kept', selection: current, source: 'existing' }
    }
  }
  if (!resolution.selection) {
    return { ok: false, action: 'none', source: 'none', message: noModelMessage(input.kind) }
  }
  const described = describeSelection(resolution.selection)
  const origin = sourceLabel(resolution.source)
  try {
    model.select(resolution.selection)
  } catch (error) {
    return {
      ok: false,
      action: 'none',
      selection: resolution.selection,
      source: resolution.source,
      message: '已解析到模型 ' + described + '（来源：' + origin + '），但写入会话失败：'
        + String(error).slice(0, 160) + '。' + NO_MODEL_HINT,
    }
  }
  const after = readAgentSelection(input.agent)
  if (!after) {
    return {
      ok: false,
      action: 'none',
      selection: resolution.selection,
      source: resolution.source,
      message: '已把模型 ' + described + '（来源：' + origin + '）写入会话，但会话仍报告没有模型；请重试，'
        + '或在面板「设置 → 默认模型」中显式保存后再试。',
    }
  }
  return {
    ok: true,
    action: 'applied',
    selection: after,
    source: resolution.source,
    message: '会话模型已补全为 ' + describeSelection(after) + '（来源：' + origin + '）。',
  }
}

/**
 * Sessions currently being created by SuperMemory itself (which already ran
 * `resolveModelForSession` with explicit/topic-set precedence and will persist
 * via `guardCreatedModel`). The `agent/created` hook skips these so it never
 * overwrites an explicit composer model choice with the workspace default.
 */
const pluginCreatedSessions = new Set<string>()

/** Mark one session id while `createSessionWithOptions` is in flight. */
export function markPluginCreatedSession(sessionId: string): () => void {
  const id = String(sessionId ?? '').trim()
  if (!id) return () => {}
  pluginCreatedSessions.add(id)
  return () => { pluginCreatedSessions.delete(id) }
}

function hasRecordedModelSelection(agent: unknown): boolean {
  try {
    const session = (agent as {
      session?: { snapshotEvents?: () => ReadonlyArray<{ type?: unknown }> }
    } | undefined)?.session
    if (typeof session?.snapshotEvents !== 'function') return false
    const events = session.snapshotEvents()
    if (!Array.isArray(events)) return false
    return events.some((event) => event?.type === 'model/selection')
  } catch {
    return false
  }
}

function isTopLevelUserTab(agent: unknown, sessionId: string): boolean {
  if (!sessionId) return false
  if (sessionId.startsWith('branch-') || sessionId.startsWith('fork-')) return false
  const header = (agent as {
    session?: {
      header?: {
        origin?: unknown
        delegationDepth?: unknown
        parentSession?: unknown
      }
    }
  } | undefined)?.session?.header
  if (header?.origin === 'subagent' || header?.origin === 'side') return false
  if (typeof header?.delegationDepth === 'number' && header.delegationDepth > 0) return false
  if (header?.parentSession !== undefined && header?.parentSession !== null) return false
  return true
}

/**
 * Apply the workspace's configured SuperMemory hub default model to newly
 * created DSH conversation tabs (`agent/created` with `source === 'startup'`).
 *
 * Without this hook, tabs created natively by DSH (per-workspace "+", new-tab
 * button, `startSession()`, `/new`) only inherit the host default model and
 * ignore SuperMemory Settings → Default models. Explicit per-tab selections
 * (already recorded `model/selection` events, or a live route that differs
 * from the host default) are preserved untouched.
 */
export function attachDefaultModelOnCreate(
  ctx: Context | undefined,
  store: Store | undefined,
  logger?: { info?(msg: string): void; warn?(msg: string): void },
): () => void {
  const host = ctx as unknown as {
    on?: (event: string, listener: (payload: { agent?: unknown; source?: unknown }) => void) => (() => void) | void
  } | undefined
  if (!host || typeof host.on !== 'function' || !store) return () => {}
  const off = host.on('agent/created', (payload) => {
    try {
      if (payload?.source !== 'startup') return
      const agent = payload.agent
      const sessionId = String(
        (agent as { id?: unknown; session?: { id?: unknown } } | undefined)?.id
        ?? (agent as { session?: { id?: unknown } } | undefined)?.session?.id
        ?? '',
      ).trim()
      if (!isTopLevelUserTab(agent, sessionId)) return
      if (pluginCreatedSessions.has(sessionId)) return
      const cwd = agentCwdOf(agent)
      if (!cwd) return
      const workspaceKey = workspaceKeyOf(cwd)
      const configured = asSelection(defaultModelFor(store, workspaceKey, 'hub'))
      if (!configured) return
      const model = agentModelOf(agent)
      if (!model || typeof model.select !== 'function') return
      if (hasRecordedModelSelection(agent)) return
      const current = readAgentSelection(agent)
      const hostDefault = hostDefaultSelection(ctx)
      if (
        current
        && (!hostDefault || !sameModelSelection(current, hostDefault))
        && !sameModelSelection(current, configured)
      ) {
        // Caller explicitly chose a non-default model for this new tab: keep it.
        return
      }
      model.select(configured)
      logger?.info?.('supermemory: new session ' + sessionId + ' default model ← ' + describeSelection(configured) + '（工作区默认）')
    } catch (error) {
      logger?.warn?.('supermemory: apply default model on new session failed: ' + String(error).slice(0, 160))
    }
  })
  return typeof off === 'function' ? off : () => {}
}
