/**
 * Async dispatch (§1.3): the hub model calls `memory_dispatch`, the plugin
 * records the dispatch, acquires a branch (continue / fork / new), wakes it
 * with `followup`, and returns a receipt immediately — the hub never blocks.
 * Observation and delivery live in observe.ts; startup retries in reconcile.ts.
 * @module supermemory/dispatch
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage, createUserMessage as CreateUserMessage } from '@deepseek-ai/dsh-llm'
import { loadHostModule } from './host.ts'
import { liveSessionOf, sessionPersistenceOf } from './services.ts'
import type { Dispatch, TopicSet } from './schema.ts'
import type { Store } from './store.ts'
import { newId, workspaceKeyOf } from './store.ts'
import {
  checkTopicSetUsable, createTopicSet, getTopicSet, rankMembers, recordBranchAcquisition,
  resolveStickyTopicSet, touchTopicSet, updateMember,
  type StickyResolution,
} from './topicsets.ts'
import {
  autoTopicSetTitle, findVerifyTopicSet, matchTopicSetForTask, renderTopicSetConfirm,
  verifyTopicSetTitle,
} from './topicset-match.ts'
import type { TopicPolicyMode } from './topicset-plan.ts'
import { sessionTitleOf } from './session-title/resolve.ts'
import { ensureMemberTitle } from './session-title/member.ts'
import { syncDispatchTitle } from './session-title/durable.ts'
import { applySessionTitle } from './session-title/gate.ts'
import { dispatchSource } from './chat-card.ts'
import { hubSelection, type ModelSelection } from './model.ts'
// R62: the single model-resolution entry + the branch guard.
import {
  ModelUnavailableError, agentCwdOf, describeSelection, ensureAgentModel, isModelUnavailable,
  noModelMessage, resolveModelForSession, type ModelResolution,
} from './model-resolve.ts'
import { branchTagsFor, branchTitleFor } from './branch-meta.ts'
// R63 (Q12-Q17): relevance-driven branch lifecycle (pure decision + bounded handoff).
import {
  candidateFactsFor, derivePurpose, evaluateReuse, renderAcquireNote, serializeDiagnostics,
  type PurposeProfile, type ReuseDiagnostics,
} from './branch-purpose.ts'
import {
  buildHandoffSummary, latestDeliveredContextChars, renderHandoffBlock, type HandoffSummary,
} from './branch-handoff.ts'
import { groupComplete, groupEpisodeSummaries, groupRelayExists, groupRelayText, newGroupId } from './group.ts'
import { attachBranchToWorkspace } from './workspace.ts'
import { noteTopicSetActivated } from './topic-shape.ts'
import { applyCapabilities, resolveCapabilities, type CapabilityProfile, type ResolvedCapability } from './capabilities.ts'
import { buildDispatchScript } from './script-delegation.ts'
import { isOpenDispatch } from './hub-branches.ts'
import { recordHubSession, resolveRole } from './role.ts'
import { DISPATCH_NEXT_ACTION } from './round-end.ts'
import { reportBranchFailure, type ObserveDeps } from './observe.ts'
import {
  branchErrorPatch, classifyBranchError, extractBranchError, groupStopBlock, type BranchErrorInfo,
} from './model-errors.ts'
import { openModelBlockingQuestion } from './questions.ts'

export interface DispatchConfig {
  enabled: boolean
  idleReleaseMs: number
}

export interface DispatchDeps {
  ctx: Context
  store: Store
  logger: { warn: (msg: string) => void; info: (msg: string) => void }
  /** R30/D1: 与 route/prestep 相同的决策档位（legacy / candidate-gated / unified）。 */
  planMode?: TopicPolicyMode
  /** R30/D3: 与 route 相同的「连续低相关挂起」阈值。 */
  driftTurns?: number
  /** R24 test seam: host message factory (默认经 host 锚加载 @deepseek-ai/dsh-llm)。 */
  createMessage?: typeof CreateUserMessage
}

/** R63: per-group acquisition counts for the group receipt (hub-visible). */
function renderGroupAcquireSummary(
  store: Store,
  receipts: Array<{ result: DispatchResult }>,
): string {
  const counts = { reused: 0, continued: 0, new: 0, forked: 0 }
  let unknown = 0
  for (const row of receipts) {
    const dispatchId = row.result.dispatchId
    if (!dispatchId) {
      unknown += 1
      continue
    }
    const record = store.dispatches.get(dispatchId)
    const action = record?.acquireAction
    if (action === 'reused' || action === 'continued' || action === 'new' || action === 'forked') counts[action] += 1
    else unknown += 1
  }
  const parts: string[] = []
  if (counts.reused > 0) parts.push('自动复用 ' + counts.reused)
  if (counts.continued > 0) parts.push('显式继续 ' + counts.continued)
  if (counts.forked > 0) parts.push('fork ' + counts.forked)
  if (counts.new > 0) parts.push('新建 ' + counts.new)
  if (unknown > 0) parts.push('未获取分支 ' + unknown)
  return parts.length > 0 ? '分支获取：' + parts.join(' / ') : '分支获取：见各任务结果'
}

/** R63: hub-visible note of the durable acquisition decision of one dispatch. */
function acquireNoteFor(store: Store, dispatchId: string | undefined): string {
  if (!dispatchId) return ''
  const row = store.dispatches.get(dispatchId)
  if (!row) return ''
  const base = renderAcquireNote(row.acquireAction, row.acquireReason)
  if (!base) return ''
  // The tool output schema is a shared-file concern; the relevance numbers ride
  // the human-readable receipt instead (machine data is on the dispatch row).
  try {
    const diagnostics = JSON.parse(String(row.acquireDiagnostics ?? '{}')) as {
      candidatesConsidered?: number
      topicTier?: string
      continuityTier?: string
      chosen?: { topic?: number; continuity?: number; reuseCount?: number }
    }
    const considered = Number(diagnostics.candidatesConsidered) || 0
    if (considered === 0) return base
    const chosen = diagnostics.chosen
    if (chosen && typeof chosen.topic === 'number' && typeof chosen.continuity === 'number') {
      return base + '（候选 ' + considered + ' · 主题 ' + chosen.topic.toFixed(2)
        + ' / 连续 ' + chosen.continuity.toFixed(2) + ' · 复用 ' + (Number(chosen.reuseCount) || 0) + ' 次）'
    }
    const topic = String(diagnostics.topicTier ?? 'low')
    const continuity = diagnostics.continuityTier ? ' / 连续 ' + String(diagnostics.continuityTier) : ''
    return base + '（候选 ' + considered + ' · 主题 ' + topic + continuity + '）'
  } catch {
    return base
  }
}

/** ObserveDeps view for the failure relay (no settle loop is started). */
function observeDepsFor(deps: DispatchDeps): ObserveDeps {
  return {
    ctx: deps.ctx,
    store: deps.store,
    logger: deps.logger,
    config: { enabled: true, maxTokensPolicy: 'fail' },
    ...(deps.createMessage ? { createMessage: deps.createMessage as never } : {}),
  }
}

interface ToolExec {
  agent?: { id?: string; session?: { header?: { cwd?: string } } }
}

/** The receipt/error shape `memory_dispatch` returns. */
export interface DispatchResult {
  status: 'dispatched' | 'error' | 'need-confirm'
  dispatchId?: string
  branchSessionId?: string
  groupId?: string
  topicSetId?: string
  message?: string
  /** R24: 收口提示——回执即结束本轮，不要 wait_agent/轮询等分支。 */
  nextAction?: string
  /**
   * R23: the need-confirm payload. When a task is only MEDIUM similar to an
   * existing set the plugin neither creates a set nor dispatches: it returns
   * these candidates so the hub can ask the user which set to reuse (or to
   * force a fresh one with forceNewTopicSet).
   */
  candidates?: Array<{ id: string; title: string; score: number }>
  reason?: string
  /** R19 协同①: one row per task of a parallel group (receipts are observable). */
  branches?: Array<{ branchSessionId?: string; task: string; status: 'dispatched' | 'error' | 'need-confirm'; action?: AcquireActionCode }>
  /**
   * R63 (plan §10.5): STRUCTURED acquisition outcome of the dispatch. The reason
   * text keeps its historical "action:reason" form for backward compatibility;
   * the fields below make the same decision machine-readable without parsing it.
   */
  action?: AcquireActionCode
  /** Present only when an existing branch was reused/continued. */
  reused?: { branchSessionId: string; reuseCount: number; purposeMatch: boolean }
  /** The two relevance dimensions are reported separately, never merged. */
  dimensions?: { topicSimilarity: SimilarityTierCode; continuity: SimilarityTierCode }
  candidatesConsidered?: number
  rejected?: Array<{ branchSessionId: string; why: string }>
}

/** The acquisition actions a receipt can name (see branch-purpose.ts). */
export type AcquireActionCode = 'reused' | 'continued' | 'new' | 'forked'
type SimilarityTierCode = 'high' | 'mid' | 'low'

/** Live branch registry: sessionId → AgentHandle-ish { agent, dispose }. */
export interface BranchHandle {
  agent: Agent
  dispose(): Promise<void>
}


export const branchHandles = new Map<string, BranchHandle>()

let createMessage: typeof CreateUserMessage | undefined
async function messageFactory(): Promise<typeof CreateUserMessage> {
  if (!createMessage) {
    const llm = await loadHostModule('@deepseek-ai/dsh-llm')
    createMessage = llm.createUserMessage as typeof CreateUserMessage
  }
  return createMessage
}

/**
 * Parse the "provider/model" text stored on a topic-set member, plus the optional
 * R61 reasoning-effort field stored beside it. A member override must keep BOTH
 * or a resumed branch silently falls back to the model's default effort.
 */
export function parseMemberModel(raw: string | undefined, reasoningEffort?: string): ModelSelection | undefined {
  if (!raw) return undefined
  const slash = raw.indexOf('/')
  if (slash <= 0 || slash === raw.length - 1) return undefined
  return {
    provider: raw.slice(0, slash),
    model: raw.slice(slash + 1),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  }
}

function agentCwd(agent: unknown): string | undefined {
  return (agent as { session?: { header?: { cwd?: string } } })?.session?.header?.cwd
}

/** R61: apply an explicit route to a live branch and persist the override. */
async function applyBranchModelOverride(
  ctx: Context,
  store: Store,
  topicSetId: string,
  branchSessionId: string,
  selection: ModelSelection,
): Promise<void> {
  try {
    const agent = ctx.agents.get(branchSessionId as never)
    agent?.model.select(selection as never)
  } catch { /* a host-owned agent may not accept the selection; the wake still proceeds */ }
  try {
    await updateMember(store, topicSetId, branchSessionId, {
      model: selection.provider + '/' + selection.model,
      reasoningEffort: selection.reasoningEffort ?? '',
      modelOverridden: true,
    })
  } catch { /* membership is best-effort */ }
}

/**
 * R62: the branch guard used by every acquisition path.
 *
 * An agent that already records a route is kept as-is; a missing one is filled
 * from the precedence chain and persisted; when NOTHING resolves the dispatch
 * must fail BEFORE a turn starts — the host would otherwise fail that turn as
 * UNKNOWN with no route (the very symptom this round removes).
 */
function ensureBranchAgent(
  ctx: Context,
  store: Store,
  logger: { info: (msg: string) => void; warn: (msg: string) => void },
  agent: unknown,
  facts: {
    topicSetDefault?: ModelSelection | undefined
    memberOverride?: ModelSelection | undefined
    explicit?: ModelSelection | undefined
    hubModel?: ModelSelection | undefined
    cwd?: string | undefined
  },
): void {
  const ensured = ensureAgentModel(
    { ctx, store },
    {
      agent,
      kind: 'branch',
      ...(facts.cwd ? { cwd: facts.cwd } : {}),
      ...(facts.topicSetDefault ? { topicSetDefault: facts.topicSetDefault } : {}),
      ...(facts.memberOverride ? { memberOverride: facts.memberOverride } : {}),
      ...(facts.explicit ? { explicit: facts.explicit } : {}),
      ...(facts.hubModel ? { hubSelection: facts.hubModel } : {}),
    },
  )
  if (!ensured.ok) throw new ModelUnavailableError(ensured.message ?? noModelMessage('branch'))
  if (ensured.action === 'applied' && ensured.selection) {
    logger.info('supermemory: branch model ← ' + describeSelection(ensured.selection) + '（来源：' + String(ensured.source) + '）')
  }
}

/**
 * Capability inheritance for branches (R9).
 *
 * A session created bare by `ctx.agents.create()` composes only the HOST
 * plugins: it gets `memory_*`, shell-independent session tools, and whatever
 * the Host registers — but NOT the tools its preset contributes (file tools,
 * bash, …). That is why a dispatched branch could not read, edit, or build
 * anything. The fix is the ordinary host composition path: name the preset in
 * `meta.agentPreset` and mount it onto the agent's scoped context inside the
 * creation/resume `setup` callback (exactly what the session controller and
 * the headless runner do).
 *
 * The permission mode travels the same way. Sandbox mode and approval policy
 * are durable session events (`sandbox/mode`, `approval/policy`), so appending
 * the hub's effective values makes the branch as capable as the hub — an
 * unattended branch must not stall on an approval the hub would auto-answer.
 */
interface PresetRegistryLike {
  presetForSession(session: unknown): string | null
  mount(agentCtx: Context, id: string): Promise<unknown>
  defaultId?: string
  composedPreset?(ctx: Context): string | undefined
  resolve?(id?: string): Promise<{ id: string; broken?: unknown }>
  list?(): Promise<Array<{ id: string; broken?: unknown }>>
}

interface PermissionPresetsLike {
  current(session: unknown): string
}

interface SandboxPolicyLike {
  resolve(request: { session?: unknown }): { mode?: string }
  overrideOf?(session: unknown): string | undefined
}

interface ApprovalLike {
  overrideOf(session: unknown): string | undefined
  config?: { policy?: string }
}

/** One session's durable append channel (structural view of the host Session). */
interface AppendableSession {
  append(type: string, data: unknown): void
}

/** Composition facts copied from the hub into every branch it dispatches. */
export interface HubComposition {
  /** Agent preset the hub runs under (undefined when the host composes no roster). */
  presetId?: string
  /** Effective sandbox mode of the hub session. */
  sandboxMode?: string
  /** Effective approval policy of the hub session. */
  approvalPolicy?: string
}

function serviceOf<T>(ctx: Context, name: string): T | undefined {
  try {
    return (ctx as unknown as { get?(key: string): unknown }).get?.(name) as T | undefined
  } catch {
    return undefined
  }
}

function sessionOf(agent: unknown): unknown {
  return (agent as { session?: unknown } | undefined)?.session
}

function agentToolsOf(agentCtx: unknown): unknown {
  if (!agentCtx || typeof agentCtx !== 'object') return undefined
  const scoped = agentCtx as { get?: (key: string) => unknown; tools?: unknown }
  if (typeof scoped.get === 'function') {
    try {
      const viaGet = scoped.get('tools')
      if (viaGet !== undefined) return viaGet
    } catch { /* fall through to property lookup */ }
  }
  try {
    return scoped.tools
  } catch {
    return undefined
  }
}

/** Read the hub's preset and permission facts, each independently optional. */
export function hubComposition(ctx: Context, hubAgent: unknown): HubComposition {
  const session = sessionOf(hubAgent)
  if (!session) return {}
  const out: HubComposition = {}
  try {
    const presets = serviceOf<PresetRegistryLike>(ctx, 'agentPresets')
    const hubCtx = (hubAgent as { ctx?: Context } | undefined)?.ctx
    const presetId = presets?.presetForSession(session)
      ?? (hubCtx ? presets?.composedPreset?.(hubCtx) : undefined)
      ?? (session as { header?: { agentPreset?: string } }).header?.agentPreset
    if (presetId) out.presetId = presetId
  } catch { /* no projection: the header read above already covered the common case */ }
  try {
    const sandbox = serviceOf<SandboxPolicyLike>(ctx, 'sandboxPolicy')
    const mode = sandbox?.resolve?.({ session }).mode ?? sandbox?.overrideOf?.(session)
    if (mode) out.sandboxMode = mode
  } catch { /* permission services absent (headless/minimal profiles) */ }
  try {
    const approval = serviceOf<ApprovalLike>(ctx, 'approval')
    const policy = approval?.overrideOf?.(session) ?? approval?.config?.policy
    if (policy) out.approvalPolicy = policy
  } catch { /* same: degrade to the deployment default */ }
  return out
}

/**
 * Install DSH's model-selection pre-step onto a plugin-created/resumed agent.
 *
 * The 0.3 session controller does this in its own setup alongside the preset
 * mount (dsh-api-session-controller/src/agent.ts:271-274); agents this plugin
 * creates never pass through it, so the same listener is installed here. The
 * host export is loaded lazily through the host anchor, so a unit context
 * without DSH packages silently degrades and a host that ships dsh-agent
 * installs it. Returns whether the listener was installed.
 */
export async function installHostModelSelection(
  agentCtx: Context,
  logger: { warn: (msg: string) => void; info?: (msg: string) => void },
  loader: (specifier: string) => Promise<unknown> = loadHostModule,
): Promise<boolean> {
  let agentPkg: { installModelSelection?: unknown } | undefined
  try {
    agentPkg = await loader('@deepseek-ai/dsh-agent') as { installModelSelection?: unknown } | undefined
  } catch (error) {
    // Host-free unit contexts cannot resolve the package: stay quiet. A real
    // host that fails any other way must surface the degradation.
    const code = String((error as { code?: unknown } | undefined)?.code ?? '')
    if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') {
      logger.warn?.('supermemory: installModelSelection load failed (' + String(error).slice(0, 160) + '); model-switch notices stay disabled')
    }
    return false
  }
  const install = agentPkg?.installModelSelection
  if (typeof install !== 'function') {
    logger.warn?.('supermemory: host @deepseek-ai/dsh-agent does not export installModelSelection; model-switch notices stay disabled')
    return false
  }
  try {
    (install as (ctx: Context) => unknown).call(agentPkg, agentCtx)
    return true
  } catch (error) {
    logger.warn?.('supermemory: installModelSelection failed (' + String(error).slice(0, 160) + '); model-switch notices stay disabled')
    return false
  }
}

/**
 * Build the pre-publication `setup` callback that installs the host model-
 * selection listener, mounts the preset onto the fresh agent scope and copies
 * the hub's permission facts (same order as the DSH 0.3 session controller).
 *
 * Exported as the seam scripts/mechanism-smoke.mjs drives (F5): the branch
 * capability contract must hold without a DSH host.
 *
 * Mount is best-effort on purpose: a roster that lost the preset must not fail
 * the dispatch (the branch still gets the Host tools and the relay channel),
 * but the degradation is logged so the cause is visible.
 */
export function compositionSetup(
  ctx: Context,
  wanted: HubComposition,
  logger: { warn: (msg: string) => void; info?: (msg: string) => void },
  capabilities?: ResolvedCapability,
  options: { hostLoader?: (specifier: string) => Promise<unknown> } = {},
): (agentCtx: Context, agent: unknown) => Promise<void> {
  return async (agentCtx, agent) => {
    const session = sessionOf(agent)
    const presets = serviceOf<PresetRegistryLike>(ctx, 'agentPresets')
    let presetId = wanted.presetId
    try {
      // A resumed branch logs the preset it actually ran under; that record
      // wins over the hub's so a resumed session keeps one composition.
      const recorded = session ? presets?.presetForSession(session) : null
      if (recorded) presetId = recorded
    } catch { /* projection unreadable: keep the requested preset */ }
    if (!presetId && typeof presets?.defaultId === 'string' && presets.defaultId.trim()) {
      // DSH 0.3 disables per-agent tools on the host plane and mounts them
      // only through presets; fall back to the host default preset so a fresh
      // or pre-0.3 session never runs as a tool-less bare shell.
      presetId = presets.defaultId.trim()
    }
    await installHostModelSelection(agentCtx, logger, options.hostLoader)
    if (presets && presetId) {
      try {
        await presets.mount(agentCtx, presetId)
      } catch (error) {
        logger.warn(`supermemory: agent preset「${presetId}」mount failed for a branch (${String(error).slice(0, 160)}); the branch keeps host tools only`)
      }
    }
    // R18: the capability profile is enforced on the BRANCH scope only. The
    // preset was mounted above, so `registrations.getAll(agent)` now reports
    // the tools the branch would really see (including under PTC roots).
    if (capabilities) {
      const applied = applyCapabilities(
        agentToolsOf(agentCtx),
        agent,
        capabilities,
        logger,
      )
      if (applied.status === 'applied' && applied.denied.length > 0) {
        logger.info?.(`supermemory: branch capability「${capabilities.profile}」applied (${applied.denied.length} tools denied)`)
      }
    }
    if (!(session as AppendableSession | undefined)?.append) return
    try {
      if (wanted.sandboxMode) (session as AppendableSession).append('sandbox/mode', { mode: wanted.sandboxMode, source: 'delegation' })
      if (wanted.approvalPolicy) (session as AppendableSession).append('approval/policy', { policy: wanted.approvalPolicy, source: 'delegation' })
    } catch (error) {
      logger.warn(`supermemory: permission inheritance failed for a branch (${String(error).slice(0, 160)})`)
    }
  }
}

/**
 * Where a dispatch landed and WHY (R30 需求⑥, D2/D3).
 *
 * The receipt must name the set AND the path that chose it, so the hub can relay
 * it without guessing — and so the "auto paths do not change the activation"
 * rule is visible in the receipt itself (`未改变激活集`).
 */
type TopicSetSourceCode = 'explicit' | 'sticky' | 'verify' | 'force-new' | 'reused' | 'auto-created'

interface DispatchLanding {
  topicSetId: string
  title: string
  source: TopicSetSourceCode
  /** True when this dispatch created the set. */
  created: boolean
  /** Rejected candidate landings (archived / cross-workspace / suspended sticky). */
  skipped: string[]
}

/** Human-readable reason why a sticky activation was NOT inherited. */
function stickySkipNote(sticky: StickyResolution): string {
  if (sticky.available) return ''
  const title = sticky.title ? `『${sticky.title}』` : ''
  switch (sticky.reason) {
    case 'archived': return `原激活话题集${title}已归档，未继承`
    case 'cross-workspace': return `原激活话题集${title}属于其他工作区，未继承`
    case 'suspended': return `原激活话题集${title}连续低相关已挂起，未继承`
    case 'missing': return '原激活话题集已不存在，未继承'
    default: return ''
  }
}

/** The model-facing landing line of a receipt (id + title + why). */
function renderLanding(landing: DispatchLanding): string {
  const set = `话题集『${landing.title}』（${landing.topicSetId}）`
  const head = (() => {
    switch (landing.source) {
      case 'explicit': return `落点：显式指定${set}`
      case 'sticky': return `落点：继承本会话激活${set}`
      case 'verify': return `落点：验证集${set}${landing.created ? '（首次新建）' : '（复用已有）'}`
      case 'force-new': return `落点：强制新建${set}`
      case 'reused': return `落点：高相似复用${set}`
      default: return `落点：自动新建${set}`
    }
  })()
  // D2 (decision A): a dispatch RECORDS ownership but never writes routing.
  const parts = [head, '未改变激活集']
  if (landing.skipped.length > 0) parts.push(...landing.skipped)
  return parts.join('；')
}

/**
 * The dispatch tool body. `tasks[]` (2+) becomes one parallel group (D6);
 * a single `task` is the single-dispatch path. Returns receipts immediately;
 * the hub never blocks beyond branch acquisition.
 *
 * R19 协同①: parallel groups were silently weaker than advertised. The old code
 * mapped every group task to `new` (so `continue`/`auto` reuse was impossible)
 * and acquisition always ranked `members[0]`, so two similar tasks could be
 * steered at one branch and merged into a single conversation. Group tasks now
 * CLAIM distinct branches (`claimed`), each task reuses an idle topic-set branch
 * when one ranks and otherwise gets its own fresh branch, and one task's
 * exception no longer aborts the remaining tasks (it becomes an annotated
 * failure member, so the single group relay still accounts for every task).
 *
 * R19 协同③: a branch belongs to its TOPIC SET, not to the hub that created it.
 * `acquireBranch` never scopes reuse by `hubSessionId`; any hub of the same set
 * can continue an idle branch (that is what "共享" means here), while a busy
 * branch is never silently merged into — `auto` falls back to a fresh branch and
 * only an explicit `mode=continue` queues behind the busy branch.
 */
export async function runDispatch(
  deps: DispatchDeps,
  args: {
    topicSetId?: string
    task?: string
    tasks?: string[]
    mode?: 'auto' | 'continue' | 'fork' | 'new'
    /** R18: capability boundary granted to the branch(es); default 'read-write'. */
    capabilities?: CapabilityProfile | string
    /** R23: bypass topic-set matching and always create a fresh set. */
    forceNewTopicSet?: boolean
    /** R23: 'verify' routes the dispatch into the workspace's 「<目录名> · 验证」 set. */
    kind?: 'verify'
    /**
     * R63 (Q12-Q17): explicit duty declaration. Not exposed as a tool parameter
     * yet (tools.ts is a shared file); the integration list in the R63 report
     * adds memory_dispatch.purpose, which runDispatch already accepts.
     */
    purpose?: string
    /** R61: explicit route for a redispatch/continuation (internal; not a tool param). */
    model?: ModelSelection
    /** R61: internal continuation bypasses the pending-model-question gate. */
    bypassModelBlock?: boolean
  },
  exec: ToolExec,
): Promise<DispatchResult> {
  const { ctx, store, logger } = deps
  const hubSessionId = String(exec.agent?.id ?? '')
  const cwd = agentCwd(exec.agent)
  if (!hubSessionId || !cwd) {
    return { status: 'error', message: '无法确定中枢会话或工作区（agent 会话缺少 cwd），已拒绝派发。' }
  }
  const workspaceKey = workspaceKeyOf(cwd)
  // R61: a pending blocking model/quota decision stops NEW dispatches. The
  // error relay + question already reached the hub; silently dispatching more
  // work onto the same exhausted route is exactly what the user banned.
  if (!args.bypassModelBlock) {
    const pending = openModelBlockingQuestion(store, workspaceKey)
    if (pending) {
      return {
        status: 'error',
        message: '存在未裁决的模型/额度错误（问题 ' + pending.id + '，派发 ' + (pending.question.dispatchId ?? '?')
          + '）。请先用 memory_questions 汇总询问用户；裁决后用 memory_resume 带 provider/model（可选 reasoningEffort）继续原分支，或明确停止后再派发。',
        reason: 'model-blocked',
      }
    }
  }

  // ---- resolve the task text first: an empty task must never create a set ----
  const firstTask = (args.task ?? args.tasks?.[0] ?? '').trim()
  const hasAnyTask = Boolean(firstTask)
    || (args.tasks ?? []).some((entry) => String(entry ?? '').trim().length > 0)
  if (!hasAnyTask) {
    return { status: 'error', message: 'task 不能为空。' }
  }

  // ---- resolve the topic set (R23 gate + R30 D2/D3) ----
  // Precedence: explicit id > forceNewTopicSet > kind:'verify' > sticky
  // inheritance (same workspace, still ACTIVE, not drift-suspended) >
  // similarity match (high=reuse / medium=ask / none=auto-create).
  //
  // F5: forceNew/verify are EXPLICIT intents and therefore come BEFORE plain
  // sticky inheritance; a sticky that is archived, cross-workspace or suspended
  // is not even resolvable, so it cannot swallow them either.
  //
  // D2 (decision A): NO branch below writes routing.activeTopicSetId. A dispatch
  // records its own topicSetId (ownership stays traceable) while activation
  // stays an explicit user act (@ / panel / /memory switch). The old setRouting
  // calls are gone on purpose.
  let topicSetId: string | undefined
  let topicSetSource: TopicSetSourceCode = 'auto-created'
  let landingCreated = false
  const skipped: string[] = []

  if (args.topicSetId?.trim()) {
    // ② explicit: it must be a LIVE set of THIS workspace (never a foreign or
    // archived one), validated before anything is created or recorded.
    const explicitId = args.topicSetId.trim()
    const check = checkTopicSetUsable(store, explicitId, workspaceKey, { requireActive: true })
    if (!check.ok) return { status: 'error', message: check.message, reason: check.code }
    topicSetId = explicitId
    topicSetSource = 'explicit'
  }

  if (!topicSetId && args.forceNewTopicSet) {
    topicSetId = await createTopicSet(store, { workspaceKey, title: autoTopicSetTitle(firstTask) })
    topicSetSource = 'force-new'
    landingCreated = true
    // R19 需求⑥: the set's own shape (tags/summary) is refreshed by content, not
    // by "activation" — dispatch no longer activates anything.
    noteTopicSetActivated({ ctx, store, logger }, topicSetId)
    logger.info(`supermemory: dispatch force-created topic set ${topicSetId} (activation unchanged)`)
  }

  if (!topicSetId && args.kind === 'verify') {
    // 按项目验证集：一次性验证任务归拢到「<目录名> · 验证」，优先复用已有的。
    const existing = findVerifyTopicSet(store, workspaceKey)
    if (existing) {
      topicSetId = existing
      topicSetSource = 'verify'
      logger.info(`supermemory: dispatch reused verify topic set ${topicSetId} (activation unchanged)`)
    } else {
      topicSetId = await createTopicSet(store, { workspaceKey, title: verifyTopicSetTitle(workspaceKey) })
      topicSetSource = 'verify'
      landingCreated = true
      logger.info(`supermemory: dispatch created verify topic set ${topicSetId} (activation unchanged)`)
    }
    noteTopicSetActivated({ ctx, store, logger }, topicSetId)
  }

  // Sticky is resolved ONCE: it is both the inheritance candidate (③) and the
  // ordering bonus input of the similarity match (④).
  const sticky = resolveStickyTopicSet(store, hubSessionId, {
    workspaceKey,
    ...(deps.driftTurns !== undefined ? { driftTurns: deps.driftTurns } : {}),
  })
  if (!topicSetId) {
    if (sticky.available) {
      topicSetId = sticky.topicSetId
      topicSetSource = 'sticky'
      logger.info(`supermemory: dispatch inherits sticky topic set ${topicSetId} (activation unchanged)`)
    } else if (sticky.reason !== 'none') {
      // D3/F4: an archived / cross-workspace / drifted activation is NOT
      // inherited; the dispatch falls through to matching instead of landing in
      // a dead set, and the receipt names the skipped candidate.
      skipped.push(stickySkipNote(sticky))
      logger.info(`supermemory: sticky topic set not inherited (${sticky.reason}); falling back to similarity match`)
    }
  }

  if (!topicSetId) {
    // R23 匹配复用：同工作区内按任务与现有话题集的相似度三档处置。
    const match = matchTopicSetForTask(store, {
      task: firstTask,
      ...(args.tasks ? { tasks: args.tasks } : {}),
      workspaceKey,
      ...(sticky.available ? { activeTopicSetId: sticky.topicSetId } : {}),
      ...(deps.planMode ? { mode: deps.planMode } : {}),
    })
    if (match.tier === 'high' && match.topicSetId) {
      topicSetId = match.topicSetId
      topicSetSource = 'reused'
      // R19 需求⑥: the shape refresh is content-gated and throttled.
      noteTopicSetActivated({ ctx, store, logger }, topicSetId)
      logger.info(`supermemory: dispatch reused topic set ${topicSetId} (score ${match.score}, signals ${match.signals}, activation unchanged)`)
    } else if (match.tier === 'medium') {
      // Neither create nor dispatch: the hub turns this into ONE user question.
      logger.info(`supermemory: dispatch needs topic-set confirmation (top score ${match.score}, signals ${match.signals})`)
      return {
        status: 'need-confirm',
        message: renderTopicSetConfirm(match),
        candidates: match.candidates.slice(0, 5),
        reason: match.reason,
      }
    } else {
      // An auto-created set is named after the task that created it, through the
      // SAME cleaning chain as session titles (F8): markup, descriptive lead-ins
      // («任务：」「背景：」「仓库根：」「R31：»), first line, ellipsis clip.
      topicSetId = await createTopicSet(store, { workspaceKey, title: autoTopicSetTitle(firstTask) })
      topicSetSource = 'auto-created'
      landingCreated = true
      noteTopicSetActivated({ ctx, store, logger }, topicSetId)
      logger.info(`supermemory: dispatch auto-created topic set ${topicSetId} (activation unchanged)`)
    }
  }
  if (!topicSetId) return { status: 'error', message: '话题集解析失败（未解析出目标集）。' }
  const resolvedTopicSetId = topicSetId
  const topicSet = getTopicSet(store, resolvedTopicSetId)
  if (!topicSet) return { status: 'error', message: '话题集解析失败。' }
  await touchTopicSet(store, resolvedTopicSetId)
  const landing: DispatchLanding = {
    topicSetId: resolvedTopicSetId,
    title: String(topicSet.title ?? ''),
    source: topicSetSource,
    created: landingCreated,
    skipped,
  }
  const landingText = renderLanding(landing)

  const hubModel = hubSelection(exec.agent)
  const composition = hubComposition(ctx, exec.agent)
  const capabilities = resolveCapabilities(args.capabilities)
  const mode = args.mode ?? 'auto'
  const tasks = (args.tasks ?? []).map((t) => String(t ?? '').trim()).filter(Boolean)
  if (tasks.length >= 2) {
    // ---- parallel group (D6): one DISTINCT branch per task, single relay later ----
    const groupId = newGroupId()
    // `continue` inside a group would queue two parallel tasks into one branch,
    // which is exactly the merge this round removes; treat it as `auto` (reuse an
    // idle branch, else create a fresh one). `fork`/`new` keep their meaning.
    const groupMode: 'auto' | 'fork' | 'new' = mode === 'fork' ? 'fork' : mode === 'new' ? 'new' : 'auto'
    const claimed = new Set<string>()
    const receipts: Array<{ task: string; result: DispatchResult }> = []
    // R61: a deterministic model/quota error stops further members of THIS
    // group. Remaining tasks are recorded as explicitly skipped members so the
    // single group relay still accounts for every task honestly.
    let blocked: { category: string; message: string; source: string } | undefined
    for (const task of tasks) {
      let result: DispatchResult
      if (blocked) {
        const skippedId = await recordGroupBlocked(deps, {
          topicSetId: resolvedTopicSetId, task, hubSessionId, groupId,
          category: blocked.category,
          message: blocked.message,
          source: blocked.source,
        })
        receipts.push({
          task,
          result: {
            status: 'error', dispatchId: skippedId, groupId, topicSetId: resolvedTopicSetId,
            message: '未派发：并行组前序成员发生确定性模型错误，等待用户裁决。',
          },
        })
        continue
      }
      try {
        result = await dispatchOne(deps, {
          topicSetId: resolvedTopicSetId, topicSet, task, cwd, hubSessionId, hubModel, composition, capabilities,
          mode: groupMode, kind: args.kind, groupId, excludeBranches: claimed,
          ...(args.purpose ? { purpose: args.purpose } : {}),
          ...(args.model ? { modelOverride: args.model } : {}),
        })
      } catch (error) {
        // One task must not abort the group: record it as a failed member so
        // groupComplete() waits for every task and the relay annotates it.
        const failed = await recordGroupFailure(deps, {
          topicSetId: resolvedTopicSetId, task, hubSessionId, groupId, error,
        })
        result = {
          status: 'error', dispatchId: failed, groupId, topicSetId: resolvedTopicSetId,
          message: `分支派发异常：${String(error).slice(0, 200)}`,
        }
      }
      if (result.branchSessionId) claimed.add(result.branchSessionId)
      // A pre-start/wake failure already recorded its error fields; stop the
      // rest of the group when it is deterministic.
      const row = result.dispatchId ? store.dispatches.get(result.dispatchId) : undefined
      const block = row ? groupStopBlock(row) : undefined
      if (block) blocked = { ...block, source: String(result.dispatchId) }
      receipts.push({ task, result })
    }
    const ok = receipts.filter((row) => row.result.status === 'dispatched').length
    logger.info(`supermemory: group ${groupId} dispatched ${ok}/${tasks.length} (distinct branches: ${claimed.size})`)
    const firstId = receipts[0]?.result.dispatchId
    return {
      status: ok > 0 ? 'dispatched' : 'error',
      ...(firstId ? { dispatchId: firstId } : {}),
      groupId,
      topicSetId: resolvedTopicSetId,
      nextAction: DISPATCH_NEXT_ACTION,
      branches: receipts.map((row) => ({
        ...(row.result.branchSessionId ? { branchSessionId: row.result.branchSessionId } : {}),
        task: row.task,
        status: row.result.status,
        // R63: each group member names how its branch was acquired.
        ...(row.result.action ? { action: row.result.action } : {}),
      })),
      message: ok > 0
        ? `已派发 ${ok}/${tasks.length} 个分支任务（组 ${groupId}，每个任务独占一个分支并行执行；`
          + renderGroupAcquireSummary(store, receipts) + '）；' + landingText
          + '；全部到达终态后只回送一次汇总，失败成员会单独标注。'
        : `全部任务派发失败（组 ${groupId}）。`
          + `；话题集落点：『${landing.title}』（${landing.topicSetId}）；未改变激活集。`,
    }
  }

  const task = firstTask
  if (!task) return { status: 'error', message: 'task 不能为空。' }
  const one = await dispatchOne(deps, {
    topicSetId: resolvedTopicSetId, topicSet, task, cwd, hubSessionId, hubModel, composition, capabilities, mode, kind: args.kind,
    ...(args.purpose ? { purpose: args.purpose } : {}),
    ...(args.model ? { modelOverride: args.model } : {}),
  })
  // R63: the receipt explains WHY the branch was reused or created.
  const acquireNote = acquireNoteFor(store, one.dispatchId)
  if (one.status === 'dispatched') {
    // R30 需求⑥: EVERY landing states the set (id + title) and the path that
    // chose it — explicit/sticky used to be silent, which left the hub guessing.
    return { ...one, message: `已派发到分支 ${one.branchSessionId ?? ''}；${landingText}${acquireNote}；完成后结果会主动送回本会话。` }
  }
  return one
}

/**
 * Record a group member whose dispatch threw before a record was written. A
 * missing row would make `groupComplete` skip the task entirely (the relay then
 * claims "N 成功 / 0 失败" while a task silently vanished). Returns the id.
 */
async function recordGroupFailure(
  deps: DispatchDeps,
  input: { topicSetId: string; task: string; hubSessionId: string; groupId: string; error: unknown },
): Promise<string> {
  const dispatchId = newId('dsp')
  const now = Date.now()
  // R30 需求④: even a failed member carries the branch title/tags mapping, so a
  // retry (or the panel's branch rows) keeps one identity vocabulary.
  const topicSet = deps.store.topicsets.get(input.topicSetId)
  const info = classifyBranchError({ stage: 'group-member', extracted: extractBranchError(input.error) })
  try {
    await deps.store.dispatches.put(dispatchId, {
      topicSetId: input.topicSetId,
      groupId: input.groupId,
      branchSessionId: '',
      task: input.task,
      hubSessionId: input.hubSessionId,
      startSeq: 0,
      status: 'failed',
      turnEndReason: `dispatch-error: ${String(input.error).slice(0, 120)}`,
      title: branchTitleFor(input.task),
      tags: branchTagsFor({ topicTags: topicSet?.keywords, task: input.task }),
      // No capability was ever granted to a member that failed before acquisition.
      capability: '',
      ...branchErrorPatch(info),
      createdAt: now,
      updatedAt: now,
    })
    const row = deps.store.dispatches.get(dispatchId)
    if (row) await reportBranchFailure(observeDepsFor(deps), dispatchId, row, info, { deliver: true })
  } catch (error) {
    deps.logger.warn(`supermemory: group failure record failed: ${String(error).slice(0, 160)}`)
  }
  return dispatchId
}

/**
 * R61: record a group task that was NOT dispatched because an earlier member
 * hit a deterministic model/quota error. It is terminal so the single group
 * relay still accounts for every task; the real error stays on the source row.
 */
async function recordGroupBlocked(
  deps: DispatchDeps,
  input: {
    topicSetId: string
    task: string
    hubSessionId: string
    groupId: string
    category: string
    message: string
    source: string
  },
): Promise<string> {
  const dispatchId = newId('dsp')
  const now = Date.now()
  const topicSet = deps.store.topicsets.get(input.topicSetId)
  const reason = '前序成员 ' + input.source + ' 发生确定性模型错误（' + input.category + '）；未派发本任务。'
  try {
    await deps.store.dispatches.put(dispatchId, {
      topicSetId: input.topicSetId,
      groupId: input.groupId,
      branchSessionId: '',
      task: input.task,
      hubSessionId: input.hubSessionId,
      startSeq: 0,
      status: 'failed',
      turnEndReason: 'model-blocked',
      title: branchTitleFor(input.task),
      tags: branchTagsFor({ topicTags: topicSet?.keywords, task: input.task }),
      capability: '',
      errorStage: 'group-blocked',
      errorCategory: input.category,
      errorMessage: reason + (input.message ? ' 源错误：' + input.message : ''),
      errorRetryable: false,
      errorAt: now,
      createdAt: now,
      updatedAt: now,
    })
  } catch (error) {
    deps.logger.warn(`supermemory: group blocked record failed: ${String(error).slice(0, 160)}`)
  }
  return dispatchId
}

/** One dispatch: record → acquire → wake → receipt. Shared by both paths. */
async function dispatchOne(
  deps: DispatchDeps,
  input: {
    topicSetId: string
    topicSet: TopicSet
    task: string
    cwd: string
    hubSessionId: string
    hubModel?: ModelSelection
    composition: HubComposition
    /** R18: capability profile enforced on the branch scope + written into the script. */
    capabilities: ResolvedCapability
    mode: 'auto' | 'continue' | 'fork' | 'new'
    /** R23: the dispatch's nature ('verify' rides the branch tags). */
    kind?: 'verify'
    /** R63: explicit duty declaration (integration: memory_dispatch.purpose). */
    purpose?: string
    groupId?: string
    /** R19 协同①: branches already claimed by this group (never reuse them). */
    excludeBranches?: Set<string>
    /** R61: explicit route for a user-decided continuation. */
    modelOverride?: ModelSelection
  },
): Promise<DispatchResult> {
  const { ctx, store, logger } = deps
  // `kind: taskKind` — the function's own `kind` below is the acquisition kind
  // ('root' | 'fork'); the input's is the dispatch nature ('verify').
  const { topicSetId, topicSet, task, cwd, hubSessionId, hubModel, composition, capabilities, mode, kind: taskKind, groupId, excludeBranches, modelOverride, purpose: explicitPurpose } = input

  // R63: derive the NEW task's duty BEFORE recording; the dispatch row carries
  // it (panel/relay/next dispatches can read one durable vocabulary).
  const taskPurpose = derivePurpose({
    task,
    ...(taskKind ? { kind: taskKind } : {}),
    capability: capabilities.profile,
    topicTags: topicSet.keywords,
    ...(explicitPurpose ? { explicit: explicitPurpose } : {}),
  })

  const dispatchId = newId('dsp')
  const now = Date.now()
  const record: Dispatch = {
    topicSetId,
    groupId,
    branchSessionId: '',
    task,
    hubSessionId,
    // filled after acquisition: the branch log position this dispatch starts from
    startSeq: 0,
    status: 'queued',
    // R30 需求④: the explicit branch title/tags are recorded WITH the dispatch
    // (DSH has no native session tags — see branch-meta.ts), so every surface
    // reads one durable mapping instead of re-deriving it per view.
    title: branchTitleFor(task),
    tags: branchTagsFor({ topicTags: topicSet.keywords, task, kind: taskKind, capability: capabilities.profile }),
    // R33 需求⑦: the granted capability rides the dispatch row so a relay card
    // can name it without reverse-engineering the tag snapshot.
    capability: capabilities.profile,
    // R63: the task's duty + how the branch was acquired (filled after acquire).
    purpose: taskPurpose.label,
    purposeKey: taskPurpose.key,
    purposeKind: taskPurpose.kind,
    // R61: trace the requested route on the dispatch row (optional fields).
    ...(modelOverride ? { model: modelOverride.provider + '/' + modelOverride.model } : {}),
    ...(modelOverride?.reasoningEffort ? { reasoningEffort: modelOverride.reasoningEffort } : {}),
    createdAt: now,
    updatedAt: now,
  }
  await store.dispatches.put(dispatchId, record)
  // R33 需求②: dispatching is itself a positive hub act — mark the hub record
  // (workspace-scoped) so the role guard/prompt do not depend on the old
  // "top-level session" inference.
  await recordHubSession(store, {
    sessionId: hubSessionId,
    workspaceKey: workspaceKeyOf(cwd),
    source: 'dispatch',
  })

  // ---- acquire the branch (R63: relevance-driven decision) ----
  let branchSessionId: string
  let handle: BranchHandle | undefined
  let kind: 'root' | 'fork' = 'root'
  let acquisition: AcquisitionOutcome | undefined
  try {
    const acquired = await acquireBranch(deps, {
      topicSetId, topicSet, task, cwd, mode, hubModel, composition, capabilities, taskPurpose,
      ...(excludeBranches && excludeBranches.size > 0 ? { exclude: excludeBranches } : {}),
      ...(modelOverride ? { modelOverride } : {}),
    })
    acquisition = acquired
    branchSessionId = acquired.sessionId
    handle = acquired.handle
    kind = acquired.kind
  } catch (error) {
    // R61: a pre-branch failure must still reach the hub with the REAL error
    // (provider/model unknown here, but code/message/stage are known) and a
    // blocking question when it is deterministic.
    // R62: "no provider/model" is a deterministic ROUTE problem, not an unknown
    // failure — report it as model-route with the actionable message so the hub
    // raises the right blocking question instead of relaying UNKNOWN.
    const route = resolveModelForSession(
      { ctx, store },
      {
        explicit: modelOverride,
        ...(topicSet.defaultModel ? { topicSetDefault: topicSet.defaultModel } : {}),
        kind: 'branch',
        workspaceKey: workspaceKeyOf(cwd),
        ...(hubModel ? { hubSelection: hubModel } : {}),
      },
    )
    const info: BranchErrorInfo = isModelUnavailable(error)
      ? {
          stage: 'branch-acquire',
          category: 'model-route',
          code: 'MODEL_UNAVAILABLE',
          message: String((error as Error).message ?? error).slice(0, 2000),
          retryable: false,
          deterministic: true,
          action: 'ask-user',
          ...(route.selection ? { provider: route.selection.provider, model: route.selection.model } : {}),
        }
      : classifyBranchError({ stage: 'branch-acquire', extracted: extractBranchError(error) })
    const failedRecord: Dispatch = { ...record, status: 'failed', ...branchErrorPatch(info), updatedAt: Date.now() }
    await store.dispatches.update(dispatchId, (r) => ({ ...r, status: 'failed', ...branchErrorPatch(info), updatedAt: Date.now() }))
    await reportBranchFailure(observeDepsFor(deps), dispatchId, failedRecord, info, { deliver: true })
    return {
      status: 'error',
      dispatchId,
      ...(groupId ? { groupId } : {}),
      message: isModelUnavailable(error) ? String((error as Error).message ?? error) : `分支获取失败：${String(error).slice(0, 200)}`,
    }
  }

  await store.dispatches.update(dispatchId, (r) => ({
    ...r,
    branchSessionId,
    // §2.2: startSeq is the BRANCH log position this dispatch's input starts from
    startSeq: liveSessionOf(ctx, branchSessionId)?.seq ?? 0,
    status: 'dispatched',
    // R63: the acquisition outcome + bounded relevance diagnostics (durable).
    ...(acquisition
      ? {
          purpose: acquisition.taskPurpose.label,
          purposeKey: acquisition.taskPurpose.key,
          purposeKind: acquisition.taskPurpose.kind,
          acquireAction: acquisition.action,
          acquireReason: acquisition.reason,
          acquireDiagnostics: serializeDiagnostics(acquisition.diagnostics),
          ...(acquisition.handoff ? { handoff: acquisition.handoff.text.slice(0, 600) } : {}),
        }
      : {}),
    updatedAt: Date.now(),
  }))
  if (acquisition) {
    logger.info('supermemory: dispatch ' + dispatchId + ' branch acquire ' + acquisition.action
      + ':' + acquisition.reason + ' → ' + branchSessionId)
  }

  // ---- membership + naming + workspace visibility ----
  // Bookkeeping only: a failed member write must not lose the dispatch that is
  // already recorded and about to be woken. Requirement C: the member title AND
  // the host session title are set here, so a NEW branch, a resumed branch and a
  // fork all leave the unnamed state behind (a reused member keeps its first
  // stable title; the host title is only applied while the session has none).
  try {
    // R41 需求③b: the branch title is the task itself — no topic-set prefix and
    // no 「R31：」lead-in; the host title and the member title read the same.
    const named = await ensureMemberTitle(store, topicSetId, { sessionId: branchSessionId, kind }, topicSet.title, task, { taskOnly: true })
    // A CONTINUE reuses the branch's stable title: the new dispatch row must
    // carry it too, or the newest-row projection would rename the branch card.
    await syncDispatchTitle(store, dispatchId, named)
    const applied = await applySessionTitle({ ctx, store, logger }, {
      sessionId: branchSessionId,
      kind: 'branch',
      explicitTitle: named,
      source: 'dispatch',
    })
    if (applied.outcome === 'host' || applied.outcome === 'fallback') {
      logger.info(`supermemory: named branch ${branchSessionId.slice(0, 20)} 「${applied.title}」 via ${applied.outcome}`)
    }
  } catch (error) {
    logger.warn(`supermemory: branch naming failed for ${branchSessionId}: ${String(error).slice(0, 160)}`)
  }
  // R63: member bookkeeping — a NEW/forked branch stamps its stable purpose;
  // a reused branch keeps the established duty (backfill only). The reuse counter
  // is OBSERVATION ONLY (Q15 final decision: never a gate, no cap).
  if (acquisition) {
    try {
      const branchPurpose = acquisition.branchPurpose
      await recordBranchAcquisition(store, topicSetId, branchSessionId, {
        action: acquisition.action,
        capability: capabilities.profile,
        ...(acquisition.contextChars && acquisition.contextChars > 0 ? { contextChars: acquisition.contextChars } : {}),
        purpose: {
          purpose: branchPurpose.label,
          purposeKey: branchPurpose.key,
          purposeKind: branchPurpose.kind,
          purposeScope: branchPurpose.scope,
          purposeDeliverable: branchPurpose.deliverable,
        },
        stampPurpose: acquisition.action === 'new' || acquisition.action === 'forked',
      })
    } catch (error) {
      logger.warn('supermemory: branch purpose bookkeeping failed: ' + String(error).slice(0, 160))
    }
  }
  try {
    await attachBranchToWorkspace(ctx, branchSessionId, cwd, logger, hubSessionId)
  } catch (error) {
    logger.warn(`supermemory: workspace attach failed for ${branchSessionId}: ${String(error).slice(0, 160)}`)
  }

  // ---- wake the branch ----
  try {
    const factory = deps.createMessage ?? await messageFactory()
    // R18 需求④: the capability boundary is written into the branch's own first
    // message (not only enforced by the scope), so a host without the restrict
    // seam still sees the contract. R19: group membership is stated too, so the
    // branch knows its result is aggregated with sibling tasks.
    const script = buildDispatchScript({
      task,
      capabilities: capabilities.profile,
      topicTitle: topicSet.title,
      branchSessionId,
      dispatchId,
      // R30 需求⑥: the branch's first message names the hub session its result
      // is relayed back to (the dispatch record's hubSessionId is the target).
      hubSessionId,
    })
    // R63 (Q14): a NEW branch created for a related-but-different duty gets a
    // bounded conclusion summary; a reused branch never inherits the log.
    const handoffBlock = acquisition?.handoff ? renderHandoffBlock(acquisition.handoff) : ''
    // R32 需求③: the branch's first message keeps source.kind 'user' (R25 recency)
    // but carries the dispatch marker, so the plugin's client card can render it
    // as the SAME collapsible card as a hub→branch relay without losing the
    // task/topic-set/capability/receipt fields.
    const hubTitle = sessionTitleOf(ctx, store, hubSessionId)
    const message = factory({
      content: [{
        type: 'text',
        text: groupId
          ? script + (handoffBlock ? '\n\n' + handoffBlock : '')
            + `\n\n本任务是并行组 ${groupId} 的一员：只负责这一个任务；全部成员到达终态后由中枢统一汇总，不要等待其他分支。`
          : script + (handoffBlock ? '\n\n' + handoffBlock : ''),
      }],
      // R25: 派发输入以 kind 'user' 落账——宿主会话列表的 recency（lastPromptAt）
      // 只对 user/message 且 source.kind === 'user' 刷新，复用/续跑的分支因此能
      // 立即置顶。归属仍由 observe 的首个匹配扫描保证（见 observe.ts）。
      source: dispatchSource({
        fromSessionId: hubSessionId,
        ...(hubTitle ? { fromTitle: hubTitle } : {}),
        task,
        topicSetTitle: topicSet.title,
        capability: capabilities.profile,
        dispatchId,
        ...(groupId ? { groupId } : {}),
        status: 'dispatched',
      }) as never,
    })
    if (!handle) throw new Error('分支句柄缺失（acquireBranch 未返回 handle）')
    const seqBefore = liveSessionOf(ctx, branchSessionId)?.seq
    handle.agent.followup(message as UserMessage)
    // R22 需求①: the receipt must reach the hub IMMEDIATELY. This used to await
    // a 300ms `setTimeout` probe that re-read the branch log to "confirm the
    // input landed"; that probe only refined a log line (the startSeq update
    // below is the same pre-followup position), while keeping the hub's tool
    // call — and therefore its turn — open. `followup()` durably splices the
    // input even while a branch is busy, so observation/reconciliation own
    // everything after the wake: no hub-side wait, no polling, no sleep.
    if (typeof seqBefore === 'number') {
      await store.dispatches.update(dispatchId, (r) => ({ ...r, startSeq: seqBefore, updatedAt: Date.now() }))
    }
    logger.info(`supermemory: branch ${branchSessionId.slice(0, 20)} followup queued at seq ${String(seqBefore ?? 'unknown')}; observation settles the turn`)
  } catch (error) {
    logger.warn(`supermemory: branch followup threw: ${String(error).slice(0, 300)}`)
    // R61: wake failures (quota/billing checked at wake time, bad route) are
    // reported with the real error; the branch EXISTS, so a user-chosen model
    // can continue it later via memory_resume.
    const info = classifyBranchError({
      stage: 'branch-wake',
      extracted: extractBranchError(error),
      ...(modelOverride ? { route: modelOverride } : {}),
    })
    const failedRecord: Dispatch = { ...record, branchSessionId, status: 'failed', ...branchErrorPatch(info), updatedAt: Date.now() }
    await store.dispatches.update(dispatchId, (r) => ({ ...r, status: 'failed', ...branchErrorPatch(info), updatedAt: Date.now() }))
    await reportBranchFailure(observeDepsFor(deps), dispatchId, failedRecord, info, { deliver: true })
    return { status: 'error', dispatchId, ...(groupId ? { groupId } : {}), branchSessionId, message: `分支唤醒失败：${String(error).slice(0, 200)}` }
  }

  logger.info(`supermemory: dispatched ${dispatchId} → ${branchSessionId}`)
  return {
    dispatchId, branchSessionId, status: 'dispatched', topicSetId,
    nextAction: DISPATCH_NEXT_ACTION,
    // R63 (plan §10.5): the hub-visible, STRUCTURED acquisition outcome. The
    // "action:reason" text stays for backward compatibility (existing receipts
    // and the smoke contract already read it), while action/reused/dimensions/
    // candidates let the hub explain WHY without parsing that string.
    ...(acquisition ? {
      action: acquisition.action,
      reason: acquisition.action + ':' + acquisition.reason,
      ...(acquisition.action === 'reused' || acquisition.action === 'continued'
        ? {
            reused: {
              branchSessionId,
              reuseCount: Number(acquisition.reuseCount) || 0,
              purposeMatch: Boolean(acquisition.diagnostics.purposeMatch),
            },
          }
        : {}),
      ...(acquisition.diagnostics.topicTier && acquisition.diagnostics.continuityTier
        ? {
            dimensions: {
              topicSimilarity: acquisition.diagnostics.topicTier,
              continuity: acquisition.diagnostics.continuityTier,
            },
          }
        : {}),
      candidatesConsidered: acquisition.diagnostics.candidatesConsidered,
      rejected: acquisition.diagnostics.rejected.slice(0, 8),
    } : {}),
    ...(groupId ? { groupId } : {}),
  }
}

/**
 * Pure branch-selection plan (R19 协同①③), exported as the test seam.
 *
 * `busy` is the set of branches with an open dispatch; `exclude` the branches a
 * parallel group already claimed. The rules are:
 *  - `new`: never reuse (candidates empty);
 *  - `fork`: fork the best ranked member (when any);
 *  - `continue`: rank order as-is, INCLUDING busy branches (explicit queueing);
 *  - `auto`: rank order restricted to IDLE branches — a busy branch is never
 *    merged into implicitly. No idle candidate means a fresh branch.
 * Hub identity is deliberately absent: branches belong to the topic set and any
 * hub of that set may continue one (cross-hub sharing).
 */
export function branchCandidates(
  topicSet: TopicSet,
  task: string,
  mode: 'auto' | 'continue' | 'fork' | 'new',
  busy: ReadonlySet<string>,
  exclude?: ReadonlySet<string>,
  /** R33 需求④: roles resolved from the store; hub members are never branches. */
  isHubMember?: (sessionId: string) => boolean,
): { forkParent?: TopicSet['members'][number]; candidates: TopicSet['members'] } {
  const taskTokens = new Set(task.toLowerCase().split(/[\s,，。;；:：]+/).filter(Boolean))
  // R33 需求④: reusing a topic-set ROOT member as a branch made one session
  // simultaneously `isBranchSession === true` and `isHubSession === true` (the
  // R32 contradiction). The production caller passes resolveRole's predicate so
  // a root member that resolves to HUB is excluded, while a panel-created
  // `branch-*` session that was recorded as a root member stays reusable.
  const ranked = rankMembers(topicSet, taskTokens)
    .filter((member) => !(isHubMember?.(member.sessionId) ?? false))
    .filter((member) => !exclude?.has(member.sessionId))
  if (mode === 'new') return { candidates: [] }
  return {
    ...(mode === 'fork' && ranked.length > 0 ? { forkParent: ranked[0] } : {}),
    // Only `continue` may queue behind a busy branch; `auto` and a fork's
    // fallback reuse IDLE branches only (a failed fork must not merge tasks).
    candidates: mode === 'continue'
      ? ranked
      : ranked.filter((member) => !busy.has(member.sessionId)),
  }
}

/** Branches with at least one open dispatch (the `busy` input of the plan). */
export function busyBranches(store: Store): Set<string> {
  const busy = new Set<string>()
  for (const [, record] of store.dispatches.entries()) {
    if (record.branchSessionId && isOpenDispatch(record)) busy.add(record.branchSessionId)
  }
  return busy
}

/** One successful acquisition plus the R63 relevance decision it came from. */
interface AcquisitionOutcome {
  sessionId: string
  handle?: BranchHandle
  kind: 'root' | 'fork'
  action: 'reused' | 'new' | 'forked' | 'continued'
  reason: string
  /** The NEW task's duty (written on the dispatch row). */
  taskPurpose: PurposeProfile
  /** The branch's stable duty (stamped on a new member, backfilled on reuse). */
  branchPurpose: PurposeProfile
  reuseCount?: number
  diagnostics: ReuseDiagnostics
  handoff?: HandoffSummary
  /** Bounded context observation of the reused branch (chars, 0 = unknown). */
  contextChars?: number
}

/** Re-scope a decision's diagnostics to the outcome that actually happened. */
function decisionDiagnostics(diagnostics: ReuseDiagnostics, action: string, reason: string): ReuseDiagnostics {
  return { ...diagnostics, action, reason }
}

/**
 * R63 (Q16): a LIVE branch keeps a host scope from its previous grant, so a
 * reuse must re-apply the currently granted capability profile. Best-effort:
 * an older host/fake context reports 'unsupported' and the script contract still
 * states the boundary (never throws, never blocks the dispatch).
 */
function reapplyCapabilitiesForReuse(
  ctx: Context,
  agent: unknown,
  capabilities: ResolvedCapability,
  logger: { warn: (msg: string) => void; info?: (msg: string) => void },
): void {
  try {
    // DSH 0.3 `tools.restrict()` requires the agent's SCOPED context (`agent.ctx.tools`);
    // calling it on the unscoped plugin `ctx.tools` throws. Fall back to `ctx.tools`
    // only for legacy/mock hosts where `agent.ctx` is absent.
    const agentCtx = (agent as { ctx?: unknown } | undefined)?.ctx
    const tools = agentToolsOf(agentCtx) ?? agentToolsOf(ctx)
    const applied = applyCapabilities(tools, agent, capabilities, logger)
    if (applied.status === 'applied' && applied.denied.length > 0) {
      logger.info?.('supermemory: capability re-applied on live branch reuse ('
        + capabilities.profile + ', ' + applied.denied.length + ' tools denied)')
    } else if (applied.status === 'failed') {
      logger.warn('supermemory: capability re-apply on live reuse failed: ' + String(applied.message ?? '').slice(0, 160))
    }
  } catch (error) {
    logger.warn('supermemory: capability re-apply on live reuse threw: ' + String(error).slice(0, 160))
  }
}

/**
 * Branch acquisition order (R63): the pure reuse decision (branch-purpose.ts)
 * decides WHICH branch, if any; this function only executes it.
 *
 *  - auto: hard gates (busy / health / capability / sealed / purpose) then a
 *    same-duty continuation reuses; everything else creates a NEW branch with a
 *    bounded handoff summary when the task was related but not a continuation.
 *  - continue: explicit user intent bypasses the new-task gates (busy queues)
 *    and tries the ranked candidates in order.
 *  - fork: explicit prefix inheritance only; a failed fork falls back to NEW and
 *    never silently merges the task into an unrelated idle branch.
 *  - new: always a fresh branch.
 *
 * Model resolution and live/resume mechanics are unchanged from R62.
 */
async function acquireBranch(
  deps: DispatchDeps,
  input: {
    topicSetId: string
    topicSet: TopicSet
    task: string
    cwd: string
    mode: 'auto' | 'continue' | 'fork' | 'new'
    hubModel?: ModelSelection
    composition: HubComposition
    capabilities: ResolvedCapability
    /** R63: the new task's derived duty (purpose gate + scoring). */
    taskPurpose: PurposeProfile
    /** R19 协同①: branches claimed by the current group (skip them). */
    exclude?: Set<string>
    /** R61: explicit route (user-chosen continuation) wins over every default. */
    modelOverride?: ModelSelection
  },
): Promise<AcquisitionOutcome> {
  const { ctx, store, logger } = deps
  const { topicSetId, topicSet, task, cwd, mode, hubModel, composition, capabilities, taskPurpose, exclude, modelOverride } = input
  // R62 (P0): ONE resolution entry for branches too. Explicit override >
  // persisted member override (per candidate, below) > topic-set default >
  // workspace branch default > the hub's current selection > the HOST default.
  const workspaceKey = workspaceKeyOf(cwd)
  const route = resolveModelForSession(
    { ctx, store },
    {
      explicit: modelOverride,
      ...(topicSet.defaultModel ? { topicSetDefault: topicSet.defaultModel } : {}),
      kind: 'branch',
      workspaceKey,
      ...(hubModel ? { hubSelection: hubModel } : {}),
    },
  )
  const agentOptions = route.selection
  const now = Date.now()
  const busy = busyBranches(store)
  const isHubMember = (sessionId: string): boolean => resolveRole(store, { id: sessionId }).role === 'hub'
  const plan = branchCandidates(topicSet, task, mode, busy, exclude, isHubMember)
  // R63: for an AUTO decision, busy members are excluded from acquisition by the
  // pure plan but still participate in the DIAGNOSTICS — so the receipt can say
  // "the related branch is busy" instead of a vague "no candidate". They are
  // never eligible for reuse.
  const busyDiagnostics = mode === 'auto'
    ? topicSet.members.filter((member) => busy.has(member.sessionId)
      && !(exclude?.has(member.sessionId) ?? false)
      && !isHubMember(member.sessionId)
      && !plan.candidates.some((candidate) => candidate.sessionId === member.sessionId))
    : []
  const candidates = [...plan.candidates, ...busyDiagnostics]
    .map((member) => candidateFactsFor(store, topicSet, member, now))
  const decision = evaluateReuse({
    mode,
    task,
    taskPurpose,
    requestedCapability: capabilities.profile,
    topicSet,
    now,
  }, candidates)
  logger.info('supermemory: branch acquire decision ' + decision.action + ':' + decision.reason
    + ' (mode=' + mode + ', candidates=' + decision.diagnostics.candidatesConsidered
    + ', eligible=' + decision.diagnostics.eligible + ')')
  // R63 (Q17): age/context are OBSERVATIONS — warn, never gate.
  const observed = decision.diagnostics.warnings.filter((warning) =>
    warning !== 'health-unknown-legacy' && warning !== 'capability-unknown-legacy')
  if (observed.length > 0) {
    logger.warn('supermemory: branch reuse observation (non-blocking): ' + observed.join(', '))
  }

  const createFresh = async (
    action: 'new',
    reason: string,
    handoff?: HandoffSummary,
  ): Promise<AcquisitionOutcome> => {
    // R62: a fresh branch has NO recorded selection to fall back on — refuse the
    // dispatch with the actionable reason instead of creating a bare agent.
    if (!agentOptions) throw new ModelUnavailableError(noModelMessage('branch', '创建分支会话'))

    const sessionId = newId('branch')
    const handle = await createAgentWithSideOrigin(ctx, {
      sessionId: sessionId as never,
      meta: { cwd, origin: 'side', ...(composition.presetId ? { agentPreset: composition.presetId } : {}) } as never,
      setup: compositionSetup(ctx, composition, logger, capabilities),
      // ReasoningEffortId is branded in the 0.3 baseline; the plugin stores the
      // route as plain strings (durable text) — same cast convention as sessionId.
      agentOptions: { ...agentOptions } as never,
    }, logger, 'branch')
    // R62: persist the route so the branch survives a bare resume later.
    ensureBranchAgent(ctx, store, logger, handle.agent, {
      cwd,
      ...(topicSet.defaultModel ? { topicSetDefault: topicSet.defaultModel } : {}),
      ...(modelOverride ? { explicit: modelOverride } : {}),
      ...(hubModel ? { hubModel } : {}),
    })
    const branch: BranchHandle = { agent: handle.agent, dispose: () => handle.dispose() }
    branchHandles.set(sessionId, branch)
    return {
      sessionId,
      handle: branch,
      kind: 'root',
      action,
      reason,
      taskPurpose,
      branchPurpose: taskPurpose,
      diagnostics: decisionDiagnostics(decision.diagnostics, action, reason),
      ...(handoff ? { handoff } : {}),
      contextChars: 0,
    }
  }

  // ---- explicit fork: inherit a prefix, otherwise create (never merge) ----
  if (mode === 'fork') {
    if (plan.forkParent) {
      const forked = await forkFromParent(ctx, store, plan.forkParent.sessionId, cwd, agentOptions, composition, capabilities, logger)
      if (forked) {
        return {
          ...forked,
          kind: 'fork',
          action: 'forked',
          reason: 'fork-explicit',
          taskPurpose,
          branchPurpose: taskPurpose,
          diagnostics: decisionDiagnostics(decision.diagnostics, 'forked', 'fork-explicit'),
          contextChars: 0,
        }
      }
      return createFresh('new', 'fork-failed-new')
    }
    return createFresh('new', 'fork-no-parent')
  }

  // ---- existing-branch attempts (reuse / explicit continue) ----
  const attemptOrder = mode === 'continue'
    ? decision.order
    : (decision.action === 'reuse' ? decision.reuseOrder : [])
  for (const picked of attemptOrder) {
    const target = picked.facts.member
    const branchPurpose = picked.facts.purpose ?? taskPurpose
    const contextChars = latestDeliveredContextChars(store, target.sessionId)
    const action: 'reused' | 'continued' = mode === 'continue' ? 'continued' : 'reused'
    const reason = decision.reason
    // live handle held by this plugin
    const held = branchHandles.get(target.sessionId)
    if (held) {
      // R61: a user-chosen continuation must apply to a LIVE branch too.
      if (modelOverride) await applyBranchModelOverride(ctx, store, topicSetId, target.sessionId, modelOverride)
      // R62: self-heal a live branch that has no route (a pre-R62 branch), and
      // refuse the dispatch when nothing resolves rather than waking it.
      ensureBranchAgent(ctx, store, logger, held.agent, {
        cwd,
        ...(topicSet.defaultModel ? { topicSetDefault: topicSet.defaultModel } : {}),
        ...(modelOverride ? { explicit: modelOverride } : {}),
        ...(hubModel ? { hubModel } : {}),
      })
      // R63 (Q16): re-apply the granted profile on LIVE reuse.
      reapplyCapabilitiesForReuse(ctx, held.agent, capabilities, logger)
      return {
        sessionId: target.sessionId,
        handle: held,
        kind: target.kind,
        action,
        reason,
        taskPurpose,
        branchPurpose,
        reuseCount: Number(target.reuseCount) || 0,
        diagnostics: decisionDiagnostics(decision.diagnostics, action, reason),
        contextChars,
      }
    }
    // Live registry agent (e.g. the user opened this branch session in the GUI,
    // or a topic-set session was created through the panel). Host-owned: driven
    // without being disposed, and the caller requires a handle.
    const live = ctx.agents.get(target.sessionId as never)
    if (live) {
      if (modelOverride) await applyBranchModelOverride(ctx, store, topicSetId, target.sessionId, modelOverride)
      ensureBranchAgent(ctx, store, logger, live, {
        cwd,
        ...(topicSet.defaultModel ? { topicSetDefault: topicSet.defaultModel } : {}),
        ...(modelOverride ? { explicit: modelOverride } : {}),
        ...(hubModel ? { hubModel } : {}),
      })
      // R63 (Q16): re-apply the granted profile on LIVE reuse.
      reapplyCapabilitiesForReuse(ctx, live, capabilities, logger)
      await updateMember(store, topicSetId, target.sessionId, { status: 'live' })
      return {
        sessionId: target.sessionId,
        handle: { agent: live, dispose: async () => { /* host-owned: never disposed here */ } },
        kind: target.kind,
        action,
        reason,
        taskPurpose,
        branchPurpose,
        reuseCount: Number(target.reuseCount) || 0,
        diagnostics: decisionDiagnostics(decision.diagnostics, action, reason),
        contextChars,
      }
    }
    // resume the persisted session
    try {
      // A per-member model override (panel / /memory model branch) only exists
      // as durable text: it must WIN on resume, otherwise the recorded override
      // silently degrades to the topic-set default.
      const memberModel = parseMemberModel(target.model, target.reasoningEffort)
      // R62 precedence: explicit user override > persisted member override >
      // topic-set/workspace/hub/host chain (the same resolver as creation).
      const resumeOptions = memberModel
        ? resolveModelForSession(
            { ctx, store },
            {
              explicit: modelOverride,
              memberOverride: memberModel,
              ...(topicSet.defaultModel ? { topicSetDefault: topicSet.defaultModel } : {}),
              kind: 'branch',
              workspaceKey,
              ...(hubModel ? { hubSelection: hubModel } : {}),
            },
          ).selection ?? memberModel
        : agentOptions
      const handle = await ctx.agents.resume({
        resumeSessionId: target.sessionId as never,
        ...(resumeOptions ? { agentOptions: { ...resumeOptions } as never } : {}),
        setup: compositionSetup(ctx, composition, logger, capabilities),
      })
      // R62: a resumed session may record no selection and get no default from
      // its own log — persist one now, or fail before the wake starts.
      ensureBranchAgent(ctx, store, logger, handle.agent, {
        cwd,
        ...(topicSet.defaultModel ? { topicSetDefault: topicSet.defaultModel } : {}),
        ...(memberModel ? { memberOverride: memberModel } : {}),
        ...(modelOverride ? { explicit: modelOverride } : {}),
        ...(hubModel ? { hubModel } : {}),
      })
      const branch: BranchHandle = { agent: handle.agent, dispose: () => handle.dispose() }
      branchHandles.set(target.sessionId, branch)
      await updateMember(store, topicSetId, target.sessionId, { status: 'live' })
      return {
        sessionId: target.sessionId,
        handle: branch,
        kind: target.kind,
        action,
        reason,
        taskPurpose,
        branchPurpose,
        reuseCount: Number(target.reuseCount) || 0,
        diagnostics: decisionDiagnostics(decision.diagnostics, action, reason),
        contextChars,
      }
    } catch (error) {
      logger.warn('supermemory: resume ' + target.sessionId + ' failed: ' + String(error).slice(0, 160))
      // try the next candidate: one unreadable persisted branch must not turn a
      // reusable-work dispatch into a brand-new branch if a sibling is idle.
    }
  }

  // A related-but-not-continuable task gets a bounded conclusion summary.
  const handoff = decision.handoffFrom ? buildHandoffSummary(store, decision.handoffFrom) : undefined
  const reason = attemptOrder.length > 0 ? 'resume-failed-new' : decision.reason
  return createFresh('new', reason, handoff)
}

/**
 * Narrow compatibility predicate: true ONLY when the host explicitly rejected
 * the `meta.origin` schema field/option (DSH 0.2 hosts that predate
 * `origin: 'side'`). Never matches unrelated errors that merely contain the
 * word "origin" (e.g. CORS origin, git origin, origin server, original error).
 */
export function isUnsupportedOriginError(error: unknown): boolean {
  if (!error) return false
  if (typeof error === 'object') {
    const record = error as {
      code?: unknown
      field?: unknown
      key?: unknown
      keys?: unknown
      issues?: unknown
    }
    const code = String(record.code ?? '').toUpperCase()
    if (code === 'UNSUPPORTED_ORIGIN' || code === 'INVALID_META_ORIGIN') return true
    if (
      (code === 'UNRECOGNIZED_KEYS' || code === 'INVALID_META' || code === 'ERR_INVALID_META')
      && (
        record.field === 'origin'
        || record.key === 'origin'
        || (Array.isArray(record.keys) && record.keys.includes('origin'))
      )
    ) {
      return true
    }
    if (Array.isArray(record.issues)) {
      for (const issue of record.issues) {
        if (!issue || typeof issue !== 'object') continue
        const item = issue as { code?: unknown; keys?: unknown; path?: unknown }
        if (item.code === 'unrecognized_keys' && Array.isArray(item.keys) && item.keys.includes('origin')) {
          return true
        }
        if (
          Array.isArray(item.path)
          && item.path[item.path.length - 1] === 'origin'
          && (item.code === 'invalid_type' || item.code === 'invalid_enum_value' || item.code === 'invalid_literal' || item.code === 'unrecognized_keys')
        ) {
          return true
        }
      }
    }
  }
  const msg = error instanceof Error ? error.message : String(error)
  return (
    /unrecognized\s+key(?:s)?\b[^.\n]*['"`]?origin['"`]?/i.test(msg)
    || /unknown\s+(?:meta\s+)?(?:key|field|property|option|parameter)\s*[:=]?\s*['"`]?origin['"`]?/i.test(msg)
    || /unexpected\s+(?:meta\s+)?(?:key|field|property|option)\s*[:=]?\s*['"`]?origin['"`]?/i.test(msg)
    || /unsupported\s+(?:session\s+|meta\s+)?(?:key|field|property|option)?\s*['"`]?(?:meta\.)?origin['"`]?/i.test(msg)
    || /['"`](?:meta\.)?origin['"`]\s+(?:is\s+)?(?:not\s+(?:supported|allowed|recognized|valid)|unsupported|unknown|unexpected)/i.test(msg)
    || /invalid\s+(?:meta\.)?origin\b/i.test(msg)
  )
}

/**
 * Best-effort check for whether `sessionId` was already created in memory or
 * persistence before a failed `ctx.agents.create` threw, so a compatibility
 * retry never creates a duplicate session.
 */
async function sessionAlreadyExists(ctx: Context, sessionId: string): Promise<boolean> {
  try {
    if (ctx.agents?.get?.(sessionId as never)) return true
  } catch { /* ignore */ }
  try {
    const sessions = (ctx as unknown as { sessions?: { get?: (id: string) => unknown } }).sessions
    if (sessions?.get?.(sessionId)) return true
  } catch { /* ignore */ }
  const persistence = (ctx as unknown as {
    sessionPersistence?: {
      stat?(id: string): Promise<unknown>
      open?(id: string, access: 'read'): Promise<{ close(): Promise<void> }>
    }
  }).sessionPersistence
  if (!persistence) return false
  if (typeof persistence.stat === 'function') {
    try {
      return Boolean(await persistence.stat(sessionId))
    } catch {
      return false
    }
  }
  if (typeof persistence.open === 'function') {
    try {
      const h = await persistence.open(sessionId, 'read')
      try { await h.close() } catch { /* ignore */ }
      return true
    } catch {
      return false
    }
  }
  return false
}

/**
 * Call `ctx.agents.create` with `meta.origin = 'side'`, retrying ONCE without
 * `origin` ONLY when the host specifically rejects the `origin` meta field AND
 * the session was not already partially created.
 */
export async function createAgentWithSideOrigin(
  ctx: Context,
  createOptions: Parameters<typeof ctx.agents.create>[0],
  logger: { warn: (msg: string) => void },
  kind: 'branch' | 'fork',
): Promise<Awaited<ReturnType<typeof ctx.agents.create>>> {
  try {
    return await ctx.agents.create(createOptions)
  } catch (error) {
    const meta = (createOptions as { meta?: Record<string, unknown> }).meta
    const sessionId = String((createOptions as { sessionId?: unknown }).sessionId ?? '')
    if (!meta || !('origin' in meta) || !isUnsupportedOriginError(error)) {
      throw error
    }
    if (sessionId && await sessionAlreadyExists(ctx, sessionId)) {
      logger.warn(`supermemory: ${kind} ${sessionId} already exists after origin error; skipping duplicate create retry`)
      throw error
    }
    logger.warn(`supermemory: host rejected meta.origin for ${kind} ${sessionId || '(new)'}; retrying without origin (${String(error).slice(0, 160)})`)
    const { origin: _dropped, ...restMeta } = meta
    return await ctx.agents.create({ ...createOptions, meta: restMeta } as never)
  }
}

/** Structural slice of DSH 0.3+/0.4+ ReadonlySessionData.fork(). */
interface ForkableSessionView {
  fork?(childId: string, options: { at: number; meta?: Record<string, unknown> }): Promise<unknown>
  persistedEventCount?: number
}

/** Structural slice of DSH 0.3+/0.4+ AgentRegistry.createFromData(). */
interface AgentsWithCreateFromData {
  createFromData?(
    data: unknown,
    options: Record<string, unknown>,
  ): Promise<Awaited<ReturnType<Context['agents']['create']>>>
}

/** Fork a seeded child from the parent's last completed-turn prefix (§1.3). */
export async function forkFromParent(
  ctx: Context,
  store: Store,
  parentSessionId: string,
  cwd: string,
  route: ModelSelection | undefined,
  composition: HubComposition,
  capabilities: ResolvedCapability,
  logger: { warn: (msg: string) => void },
): Promise<{ sessionId: string; handle?: BranchHandle } | undefined> {
  try {
    const parent = ctx.agents.get(parentSessionId as never)
    if (!parent) return undefined
    const boundary = ctx.agents.turnBoundaryOf(parent.session as never) as {
      openTurnStartSeq: number | null
      lastTurn: number
    }
    const sessionWithView = parent.session as unknown as {
      seq?: unknown
      readonlyView?: () => ForkableSessionView
    }
    const view = typeof sessionWithView?.readonlyView === 'function' ? sessionWithView.readonlyView() : undefined

    // DSH turnBoundary semantics (dsh-agent): `openTurnStartSeq` is set to the
    // `turn/start` seq while a turn is open and reset to `null` on `turn/end`.
    //   - Mid-turn (`openTurnStartSeq !== null`): fork strictly before the open
    //     turn (`0 .. openTurnStartSeq - 1`).
    //   - Idle (`openTurnStartSeq === null`): when at least one turn has ended
    //     (`lastTurn > 0`), every committed event (`0 .. session.seq - 1`) is a
    //     completed-turn prefix.
    let cut: number | undefined
    if (typeof boundary.openTurnStartSeq === 'number' && Number.isFinite(boundary.openTurnStartSeq)) {
      cut = boundary.openTurnStartSeq
    } else if (typeof boundary.lastTurn === 'number' && boundary.lastTurn > 0) {
      if (typeof sessionWithView?.seq === 'number' && Number.isFinite(sessionWithView.seq)) {
        cut = sessionWithView.seq
      } else if (typeof view?.persistedEventCount === 'number' && Number.isFinite(view.persistedEventCount)) {
        cut = view.persistedEventCount
      }
    } else {
      logger.warn(`supermemory: fork skipped — parent ${parentSessionId} has no completed turns`)
      return undefined
    }
    if (cut !== undefined && cut <= 0) {
      logger.warn(`supermemory: fork skipped — parent ${parentSessionId} has no completed events before seq ${cut}`)
      return undefined
    }
    const sessionId = newId('fork')
    const setup = compositionSetup(ctx, composition, logger, capabilities)
    const forkMeta = {
      cwd,
      origin: 'side' as const,
      parentSession: parentSessionId as never,
      ...(composition.presetId ? { agentPreset: composition.presetId } : {}),
    }

    // DSH 0.4+ removed seeded inputs (`seed` / `inheritedEventCount` / `meta.isSeeded`)
    // from `ctx.agents.create()` (throws `AGENT_INVALID_OPTIONS`) and requires
    // `parent.session.readonlyView().fork()` + `ctx.agents.createFromData()`.
    // DSH 0.3 also supports this exact flow (with `mode: 'create'`, which 0.4 ignores).
    const createFromData = (ctx.agents as unknown as AgentsWithCreateFromData).createFromData

    let created: Awaited<ReturnType<typeof ctx.agents.create>>
    if (typeof view?.fork === 'function' && typeof createFromData === 'function') {
      if (cut === undefined || cut <= 0) {
        logger.warn(`supermemory: fork skipped — parent ${parentSessionId} has no closed-turn boundary`)
        return undefined
      }
      const forkAt = cut - 1
      let childData: unknown
      try {
        childData = await view.fork(sessionId, { at: forkAt, meta: forkMeta })
      } catch (error) {
        if (!isUnsupportedOriginError(error)) throw error
        logger.warn(`supermemory: host rejected meta.origin for fork ${sessionId}; retrying without origin (${String(error).slice(0, 160)})`)
        const { origin: _dropped, ...restMeta } = forkMeta
        childData = await view.fork(sessionId, { at: forkAt, meta: restMeta })
      }
      created = await createFromData.call(ctx.agents, childData, {
        mode: 'create',
        setup,
        ...(route ? { agentOptions: { ...route } } : {}),
      })
    } else {
      // Legacy fallback for DSH 0.2 hosts without `readonlyView().fork` + `createFromData`.
      const persistence = sessionPersistenceOf(ctx)
      if (!persistence) throw new Error('sessionPersistence unavailable')
      const handle = await persistence.open(parentSessionId, 'read')
      const { events } = cut !== undefined ? await handle.read(0, cut) : await handle.read(0)
      await handle.close()
      const inheritedCount = cut ?? events.length
      if (inheritedCount <= 0) {
        logger.warn(`supermemory: fork skipped — parent ${parentSessionId} has no completed events to seed`)
        return undefined
      }
      created = await createAgentWithSideOrigin(ctx, {
        sessionId: sessionId as never,
        seed: events as never,
        inheritedEventCount: inheritedCount as never,
        meta: { ...forkMeta, isSeeded: true } as never,
        setup,
        ...(route ? { agentOptions: { ...route } as never } : {}),
      } as Parameters<typeof ctx.agents.create>[0], logger, 'fork')
    }
    // R62: keep a route the seed already recorded; otherwise persist the resolved
    // one. No route at all → the caller falls back to a fresh branch, which then
    // refuses with the actionable message (never a bare agent).
    const ensured = ensureAgentModel(
      { ctx, store },
      {
        agent: created.agent,
        kind: 'branch',
        cwd,
        ...(route ? { explicit: route } : {}),
      },
    )
    if (!ensured.ok) {
      logger.warn('supermemory: fork ' + sessionId + ' has no usable model: ' + String(ensured.message))
      return undefined
    }
    const branch: BranchHandle = { agent: created.agent, dispose: () => created.dispose() }
    branchHandles.set(sessionId, branch)
    return { sessionId, handle: branch }
  } catch (error) {
    logger.warn(`supermemory: fork from ${parentSessionId} failed (non-compatibility error; degrading to fresh branch): ${String(error).slice(0, 200)}`)
    return undefined
  }
}

/** Release idle branch handles (decision D5: never before outbox is empty). */
export function releasableBranches(store: Store, now: number, idleReleaseMs: number): string[] {
  const out: string[] = []
  // dispatchId → branchSessionId, for the D5 outbox check
  const dispatchBranch = new Map<string, string>()
  const dispatchHasHub = new Set<string>()
  for (const [dispatchId, record] of store.dispatches.entries()) {
    if (record.branchSessionId) dispatchBranch.set(dispatchId, record.branchSessionId)
    if (typeof record.hubSessionId === 'string' && record.hubSessionId.trim().length > 0) {
      dispatchHasHub.add(dispatchId)
    }
  }
  const blocked = new Set<string>()
  for (const [deliveryId, item] of store.outbox.entries()) {
    if (item.status !== 'pending' && item.status !== 'relayed') continue
    if (!item.dispatchId || !dispatchHasHub.has(item.dispatchId)) continue
    const branch = dispatchBranch.get(item.dispatchId)
    if (branch) blocked.add(branch)
    void deliveryId
  }
  for (const [sessionId] of branchHandles) {
    if (blocked.has(sessionId)) continue
    const member = findMember(store, sessionId)
    if (!member) continue
    if (now - member.lastActiveAt < idleReleaseMs) continue
    out.push(sessionId)
  }
  return out
}

/**
 * E: 保留分支会话——空闲分支只释放插件侧 handle（从 branchHandles 摘除），
 * 绝不调用 handle.dispose()：宿主语义是停 loop、关闭写句柄、注销 agent，而分支
 * 会话的持久日志与可恢复性必须留下（acquireBranch 的 live→resume 路径随时续接，
 * memory_resume 也依赖它继续被中断的任务）。判定沿用 releasableBranches
 * （D5：有未交付 outbox 的分支不释放）。
 */
export function detachIdleBranches(
  store: Store,
  now: number,
  idleReleaseMs: number,
  logger: { info: (msg: string) => void },
): string[] {
  const detached: string[] = []
  for (const sessionId of releasableBranches(store, now, idleReleaseMs)) {
    if (branchHandles.delete(sessionId)) {
      detached.push(sessionId)
      logger.info(`supermemory: detached idle branch ${sessionId.slice(0, 13)}（会话保留，可续接）`)
    }
  }
  return detached
}

function findMember(store: Store, sessionId: string): { lastActiveAt: number } | undefined {
  for (const [, topicSet] of store.topicsets.entries()) {
    const member = topicSet.members.find((m) => m.sessionId === sessionId)
    if (member) return member
  }
  return undefined
}
