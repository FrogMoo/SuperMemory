/**
 * Panel topic sets, hub/branch sessions, in-panel chat, title mutations, and
 * sidebar session badge RPC handlers.
 * @module supermemory/panel/sessions
 */
import type { Context } from '@deepseek-ai/cordis'
import type { UserMessage, createUserMessage as CreateUserMessage } from '@deepseek-ai/dsh-llm'
import { capabilityRows, isShellUnit } from '../capability.ts'
import { resolveCapabilities } from '../capabilities.ts'
import { branchCapabilityProfile, latestBranchMeta } from '../branch-meta.ts'
import { branchHandles, compositionSetup, createAgentWithSideOrigin, parseMemberModel } from '../dispatch.ts'
import { loadHostModule } from '../host.ts'
import {
  BRANCH_CARD_EXCERPT_CHARS,
  compareDispatchesNewestFirst,
  hubsByBranch,
  isOpenDispatch,
  isUnresolvedFailure,
  latestTaskByBranch,
  listHubBranches as listHubBranchesStore,
  listWorkspaceBranches,
  projectBranch,
  taskExcerpt,
  type HubBranchView,
} from '../hub-branches.ts'
import { categoryLabel, isDeterministicCategory, stageLabel, type BranchErrorCategory, type BranchErrorStage, type BranchFailureReasonKey } from '../model-errors.ts'
import { failureSuggestionKeys, mustSwitchModelOf } from '../failure-suggestions.ts'
import { resolveQuestions } from '../questions.ts'
import { isCutOffDispatch, resumeDispatch } from '../resume.ts'
import { isLegacyHubTitle, isPluginBranchId, listHubSessions as listHubSessionsHost } from '../hub-sessions.ts'
import { listCollections } from '../memory-collections.ts'
import { currentVersionOf } from '../memory-versions.ts'
import type { ModelSelection } from '../model.ts'
import {
  agentCwdOf,
  ensureAgentModel,
  markPluginCreatedSession,
  noModelMessage,
  resolveModelForSession,
  type EnsureAgentModelResult,
} from '../model-resolve.ts'
import { mergeTags, normalizeTags, tagsOfBody } from '../retrieval.ts'
import { recordHubSession, resolveRole } from '../role.ts'
import { renameSessionWithDurables, resetSessionWithDurables, titleKindOf } from '../session-title/durable.ts'
import { applySessionTitle } from '../session-title/gate.ts'
import { isSessionLive, readHostTitle } from '../session-title/host.ts'
import { ensureMemberTitle } from '../session-title/member.ts'
import { finalizeHubTitleFromMessage } from '../session-title/observe.ts'
import { clipTitleBytes, composeHubTitle, isNeutralTitle, validateManualTitle } from '../session-title/policy.ts'
import { reconcileSessionTitle } from '../session-title/reconcile.ts'
import { resolveSessionTitle } from '../session-title/resolve.ts'
import { hubRecord, memberTitleOf, titleRow } from '../session-title/state.ts'
import { newId, workspaceKeyOf, type Store } from '../store.ts'
import { TOPIC_SET_TITLE_MAX_CHARS, clipEllipsis } from '../title.ts'
import { fillTopicShapeOnCreate } from '../topic-shape.ts'
import {
  addMember,
  createTopicSet as createTopicSetStore,
  getTopicSet,
  listTopicSets as listTopicSetsStore,
  setRouting,
  topicSetIdsOf,
  touchTopicSet,
  updateTopicSetSummary as updateTopicSetSummaryStore,
} from '../topicsets.ts'
import { attachBranchToWorkspace } from '../workspace.ts'
import { trackOwnedHandle } from '../owned-handles.ts'
import {
  panelTitleLogger,
  type BranchDetailView,
  type BranchDispatchSummary,
  type BranchFailureDetail,
  type BranchQuestionSummary,
  type HubSessionRow,
  type HubState,
  type MemoryView,
  type MutationResult,
  type PanelServiceDeps,
  type RunningBranchesSnapshot,
  type RunningBranchItem,
  type SessionBadge,
  type SessionChatView,
  type SessionMessageView,
  type SessionOptions,
  type TopicSetView,
} from './types.ts'

interface ChatSessionQueryLike {
  readSurface?(sessionId: string): Promise<{ session?: { id?: string }; events?: Array<{ seq?: number; type?: string; data?: unknown }> }>
  readTitleSnapshots?(sessionIds: readonly string[]): Promise<Array<{
    sessionId?: string
    status?: 'fulfilled' | 'rejected'
    value?: { title?: { title?: string } }
  }>>
}

interface ChatAgentsLike {
  get?(sessionId: string): { followup?(message: UserMessage): unknown } | undefined
  resume?(options: {
    resumeSessionId: string
    setup?: (agentCtx: Context, agent: unknown) => Promise<void>
  }): Promise<{ agent: { followup(message: UserMessage): unknown } }>
}

interface SessionHandle {
  agent: { followup(message: UserMessage): unknown }
  dispose?: () => void
}

let createMessage: typeof CreateUserMessage | undefined
async function messageFactory(): Promise<typeof CreateUserMessage> {
  if (!createMessage) {
    const llm = await loadHostModule('@deepseek-ai/dsh-llm')
    createMessage = llm.createUserMessage as typeof CreateUserMessage
  }
  return createMessage
}

export function setPanelMessageFactory(factory: typeof CreateUserMessage | undefined): void {
  createMessage = factory
}

export function buildTopicSetOpening(store: Store, topicSetIds: string[], message: string | undefined): string {
  const body = String(message ?? '').trim()
  if (!body) return ''
  const sets = topicSetIds
    .map((id) => store.topicsets.get(id))
    .filter((record): record is NonNullable<ReturnType<Store['topicsets']['get']>> => !!record)
  const titles = sets.map((record) => record.title).join('、')
  const tags = [...new Set(sets.flatMap((record) => record.keywords))].filter(Boolean)
  const summary = sets.map((record) => record.summary).filter(Boolean).join(' ')
  const lines = [
    `[supermemory-topic-set] 话题集：${titles}${tags.length > 0 ? ` ｜标签: ${tags.join('、')}` : ''}`,
    ...(summary ? [`话题集梗概：${summary}`] : []),
    '',
    `用户开场：${body}`,
  ]
  return lines.join('\n')
}

function hostRuntimeState(ctx: Context | undefined, sessionId: string): { known: boolean; running: boolean; attached: boolean } {
  if (!ctx) return { known: false, running: false, attached: false }
  const getter = ctx as unknown as {
    get?: (name: string) => unknown
    agents?: { get?: (id: string) => { status?: string } | undefined }
    sessions?: { get?: (id: string) => unknown }
  }
  const agents = (typeof getter.get === 'function' ? getter.get('agents') : undefined) as { get?: (id: string) => { status?: string } | undefined } | undefined
    ?? getter.agents
  const sessions = (typeof getter.get === 'function' ? getter.get('sessions') : undefined) as { get?: (id: string) => unknown } | undefined
    ?? getter.sessions
  const hasHostCheck = Boolean(typeof agents?.get === 'function' || typeof sessions?.get === 'function')
  if (!hasHostCheck) return { known: false, running: false, attached: false }
  let agent: { status?: string } | undefined
  try { agent = agents?.get?.(sessionId) } catch { agent = undefined }
  let sessionObj: unknown
  try { sessionObj = sessions?.get?.(sessionId) } catch { sessionObj = undefined }
  const running = agent?.status === 'running'
  const attached = Boolean(agent || sessionObj)
  return { known: true, running, attached }
}

function branchDispatchStatusMap(store: Store): Map<string, 'working' | 'failed' | 'idle'> {
  const grouped = new Map<string, Array<{ status: string; failureIgnoredAt?: number; updatedAt: number; createdAt: number }>>()
  for (const [, row] of store.dispatches.entries()) {
    const branchId = String(row.branchSessionId ?? '')
    if (!branchId) continue
    const list = grouped.get(branchId)
    if (list) list.push(row)
    else grouped.set(branchId, [row])
  }
  const out = new Map<string, 'working' | 'failed' | 'idle'>()
  for (const [branchId, rows] of grouped.entries()) {
    if (rows.some((row) => isOpenDispatch(row as never))) {
      out.set(branchId, 'working')
      continue
    }
    const sorted = [...rows].sort(compareDispatchesNewestFirst)
    const latest = sorted[0]
    if (latest && isUnresolvedFailure(latest as never)) {
      out.set(branchId, 'failed')
    } else {
      out.set(branchId, 'idle')
    }
  }
  return out
}

/**
 * Per-store indexes the topic-set projection needs.
 *
 * R63 perf: every one of these scans the whole dispatch table. Building them
 * inside topicSetViewOf made listAllTopicSets O(sets × dispatches); a list call
 * now builds them once and passes the index in, so the cost is O(dispatches).
 */
interface TopicSetIndexes {
  hubCounts: ReturnType<typeof hubsByBranch>
  latestTasks: ReturnType<typeof latestTaskByBranch>
  branchMeta: ReturnType<typeof latestBranchMeta>
  dispatchStatuses: ReturnType<typeof branchDispatchStatusMap>
}

function topicSetIndexes(store: Store): TopicSetIndexes {
  return {
    hubCounts: hubsByBranch(store),
    latestTasks: latestTaskByBranch(store),
    branchMeta: latestBranchMeta(store),
    dispatchStatuses: branchDispatchStatusMap(store),
  }
}

export function topicSetViewOf(
  store: Store,
  id: string,
  topicSet: ReturnType<typeof getTopicSet>,
  ctx?: Context,
  indexes?: TopicSetIndexes,
): TopicSetView {
  if (!topicSet) return { id, title: id, tags: [], summary: '', sessions: 0, live: 0, idle: 0, failed: 0, offline: 0, branches: [] }
  // Callers that project many sets must pass the shared index; a single-set
  // call still works on its own (tests / one-off lookups).
  const { hubCounts, latestTasks, branchMeta, dispatchStatuses } = indexes ?? topicSetIndexes(store)

  let liveCount = 0
  let idleCount = 0
  let failedCount = 0
  let offlineCount = 0

  const branches = topicSet.members.map((m) => {
    const isBranch = m.kind === 'fork' || isPluginBranchId(m.sessionId)
    const hubCount = isBranch ? hubCounts.get(m.sessionId)?.length : undefined
    const meta = branchMeta.get(m.sessionId)
    const runtime = hostRuntimeState(ctx, m.sessionId)
    const dispStatus = isBranch ? dispatchStatuses.get(m.sessionId) : undefined

    let status: 'working' | 'live' | 'failed' | 'idle' | 'offline' | 'unknown'
    if (isBranch) {
      if (dispStatus === 'working' || runtime.running) status = 'working'
      else if (dispStatus === 'failed') status = 'failed'
      else if (dispStatus === 'idle') status = 'idle'
      else if (runtime.known) status = runtime.attached ? 'idle' : 'offline'
      else status = 'unknown'
    } else {
      if (runtime.running) status = 'live'
      else if (runtime.known) status = runtime.attached ? 'idle' : 'offline'
      else status = m.status === 'live' ? 'unknown' : 'offline'
    }

    if (status === 'working' || status === 'live') liveCount += 1
    else if (status === 'failed') failedCount += 1
    else if (status === 'idle') idleCount += 1
    else if (status === 'offline') offlineCount += 1

    return {
      sessionId: m.sessionId,
      kind: (isBranch ? 'fork' : 'root') as 'root' | 'fork',
      title: (isBranch ? meta?.title : '') || m.title,
      status,
      ...(m.model ? { model: m.model } : {}),
      ...(isBranch ? { topicSetId: id, topicSetTitle: topicSet.title } : {}),
      ...(hubCount ? { hubs: hubCount } : {}),
      ...(isBranch && latestTasks.get(m.sessionId)
        ? { task: taskExcerpt(latestTasks.get(m.sessionId)!, BRANCH_CARD_EXCERPT_CHARS) }
        : {}),
      ...(isBranch && meta && meta.tags.length > 0 ? { tags: [...meta.tags] } : {}),
    }
  })

  return {
    id,
    title: topicSet.title,
    tags: topicSet.keywords,
    summary: topicSet.summary,
    sessions: topicSet.members.length,
    live: liveCount,
    idle: idleCount,
    failed: failedCount,
    offline: offlineCount,
    status: topicSet.status,
    branches,
    ...(topicSet.defaultModel ? { model: `${topicSet.defaultModel.provider}/${topicSet.defaultModel.model}` } : {}),
  }
}

export function listTopicSets(deps: PanelServiceDeps, cwd: string): TopicSetView[] {
  const workspaceKey = workspaceKeyOf(cwd)
  // One index per call: the projection is the same for every topic set.
  const indexes = topicSetIndexes(deps.store)
  return listTopicSetsStore(deps.store, workspaceKey)
    .map(([id, topicSet]) => topicSetViewOf(deps.store, id, topicSet, deps.ctx, indexes))
}

export function hubState(deps: PanelServiceDeps, cwd: string, sessionId: string): HubState {
  const workspaceKey = workspaceKeyOf(cwd)
  const topicSetIndexesForHub = topicSetIndexes(deps.store)
  const topicSets = listTopicSetsStore(deps.store, workspaceKey).map(([id, topicSet]) => topicSetViewOf(deps.store, id, topicSet, deps.ctx, topicSetIndexesForHub))
  const collections = new Map(listCollections(deps.store, workspaceKey))
  const memories: MemoryView[] = []
  for (const [id, record] of deps.store.memories.entries()) {
    if (record.workspaceKey !== workspaceKey) continue
    const collection = record.collectionId ? collections.get(record.collectionId) : undefined
    memories.push({
      id, title: record.title, tags: record.keywords, text: record.text, key: record.key, status: record.status,
      sourceSessionId: record.sourceSessionId,
      createdAt: record.createdAt, updatedAt: record.updatedAt,
      version: currentVersionOf(record),
      ...(collection
        ? { collectionId: record.collectionId, collectionTitle: collection.title, collectionTags: [...collection.keywords] }
        : {}),
    })
  }
  memories.sort((a, b) => b.updatedAt - a.updatedAt)
  let requirements = 0
  for (const [, record] of deps.store.requirements.entries()) {
    if (record.workspaceKey === workspaceKey && record.status === 'open') requirements++
  }
  const ownSetIds = topicSetIdsOf(deps.store, workspaceKey)
  let episodes = 0
  for (const [, episode] of deps.store.episodes.entries()) {
    if (episode.topicSetId && ownSetIds.has(episode.topicSetId)) episodes++
  }
  let dispatches = 0
  for (const [, record] of deps.store.dispatches.entries()) {
    if (record.status === 'delivered' || record.status === 'failed' || record.status === 'interrupted') continue
    if (record.topicSetId && !ownSetIds.has(record.topicSetId)) continue
    dispatches++
  }
  let tools = 0
  for (const entry of capabilityRows(deps.store, workspaceKey)) {
    const record = entry.record
    if (isShellUnit(record)) continue
    if (record.kind === 'proposal' && (record.proposalStatus !== 'pending' || entry.row.status === 'retired')) continue
    tools++
  }
  return {
    sessionId,
    workspaceKey,
    topicSets,
    memories,
    counts: { memories: memories.length, requirements, episodes, dispatches, tools },
  }
}

export function listHubSessions(deps: PanelServiceDeps, cwd: string): Promise<HubSessionRow[]> {
  return listHubSessionsHost(deps.ctx, deps.store, cwd)
}

export function listHubBranches(deps: PanelServiceDeps, cwd: string, hubSessionId: string, limit = 20): HubBranchView[] {
  const id = String(hubSessionId ?? '').trim()
  if (!id) return []
  const workspaceKey = workspaceKeyOf(cwd)
  const rows = listHubBranchesStore(deps.store, id, limit)
  return rows.filter((row) => {
    if (!row.topicSetId) return true
    const topicSet = deps.store.topicsets.get(row.topicSetId)
    return !topicSet || topicSet.workspaceKey === workspaceKey
  })
}

export async function renameSessionTitle(deps: PanelServiceDeps, cwd: string, sessionId: string, title: string): Promise<MutationResult> {
  const id = String(sessionId ?? '').trim()
  if (!id) return { status: 'error', message: '缺少会话 id。' }
  const ctx = deps.ctx
  if (!ctx) return { status: 'error', message: '宿主上下文不可用，无法改名。' }
  const validated = validateManualTitle(String(title ?? ''))
  if (!validated.ok) return { status: 'error', message: validated.error }
  const row = titleRow(deps.store, id)
  const kind = titleKindOf(deps.store, id, row?.kind)
  const result = await renameSessionWithDurables({ ctx, store: deps.store, logger: panelTitleLogger }, {
    sessionId: id,
    title: validated.title,
    workspaceKey: row?.workspaceKey || workspaceKeyOf(cwd),
    kind,
    defer: true,
  })
  if (result.outcome === 'skipped' && result.reason === 'session-not-live') {
    return { status: 'error', message: '会话未运行：打开该会话后再重命名（不会在后台恢复会话）。', id, needsOpen: true }
  }
  if (result.outcome === 'host' || result.outcome === 'fallback' || result.outcome === 'already') {
    return { status: 'ok', message: '已重命名为「' + result.title + '」。', id }
  }
  return { status: 'error', message: '重命名失败：' + (result.reason ?? '宿主未接受该标题'), id }
}

export async function resetSessionTitle(deps: PanelServiceDeps, cwd: string, sessionId: string): Promise<MutationResult> {
  const id = String(sessionId ?? '').trim()
  if (!id) return { status: 'error', message: '缺少会话 id。' }
  const ctx = deps.ctx
  if (!ctx) return { status: 'error', message: '宿主上下文不可用，无法恢复自动命名。' }
  const row = titleRow(deps.store, id)
  const kind = titleKindOf(deps.store, id, row?.kind)
  const result = await resetSessionWithDurables({ ctx, store: deps.store, logger: panelTitleLogger }, {
    sessionId: id,
    workspaceKey: row?.workspaceKey || workspaceKeyOf(cwd),
    kind,
    defer: true,
  })
  if (result.outcome === 'skipped') {
    if (result.reason === 'no-auto-title') {
      return { status: 'error', message: '没有可恢复的自动标题（该会话尚未记录自动命名）；请直接重命名。', id }
    }
    if (result.reason === 'session-not-live') {
      return { status: 'error', message: '会话未运行：打开会话后再恢复自动命名（不会在后台恢复会话）。', id, needsOpen: true }
    }
    if (result.reason === 'no-row') {
      return { status: 'error', message: '该会话没有命名记录，无法恢复自动命名。', id }
    }
  }
  if (result.outcome === 'host' || result.outcome === 'fallback' || result.outcome === 'already') {
    return { status: 'ok', message: '已恢复自动命名：「' + result.title + '」。', id }
  }
  return { status: 'error', message: '恢复自动命名失败：' + (result.reason ?? '宿主未接受该标题'), id }
}

export async function repairSessionTitle(deps: PanelServiceDeps, cwd: string, sessionId: string): Promise<MutationResult> {
  const id = String(sessionId ?? '').trim()
  if (!id) return { status: 'error', message: '缺少会话 id。' }
  const ctx = deps.ctx
  if (!ctx) return { status: 'error', message: '宿主上下文不可用，无法修复标题。' }
  if (!isSessionLive(ctx, id)) {
    return {
      status: 'ok',
      message: '会话未运行：打开该会话后会自动修复标题（不会在后台恢复会话）。',
      id,
      needsOpen: true,
    }
  }
  const row = titleRow(deps.store, id)
  if (row?.state === 'user-locked') {
    return { status: 'error', message: '标题已被人工锁定；请使用「恢复自动命名」。', id }
  }
  const workspace = row?.workspaceKey || workspaceKeyOf(cwd)
  const kind = titleKindOf(deps.store, id, row?.kind)
  const host = readHostTitle(ctx, id)?.title ?? ''
  if (!row && host && !isNeutralTitle(host, workspace) && !isLegacyHubTitle(host)) {
    return { status: 'ok', message: '当前标题已包含主题，无需修复。', id }
  }
  let result = await reconcileSessionTitle({ ctx, store: deps.store, logger: panelTitleLogger }, id, {
    reason: 'panel-repair',
    defer: true,
  })
  if (!result) {
    const mirror = hubRecord(deps.store, id)?.title ?? ''
    const target = (mirror && !isNeutralTitle(mirror, workspace)) ? clipTitleBytes(mirror)
      : (row?.autoTitle || row?.desiredTitle || '')
        || (kind === 'hub' ? composeHubTitle(workspace, '') : memberTitleOf(deps.store, id))
    if (!target) return { status: 'error', message: '没有可修复的标题（没有镜像或自动标题）。', id }
    result = await applySessionTitle({ ctx, store: deps.store, logger: panelTitleLogger }, {
      sessionId: id,
      workspaceKey: workspace,
      kind,
      explicitTitle: target,
      source: 'reconcile',
      force: true,
      defer: true,
    })
  }
  if (result.outcome === 'host' || result.outcome === 'fallback' || result.outcome === 'already') {
    return { status: 'ok', message: '已修复标题：「' + result.title + '」。', id }
  }
  if (result.outcome === 'locked') {
    return { status: 'error', message: '宿主标题已被外部改名，已标记为用户锁定；可用「恢复自动命名」。', id }
  }
  return { status: 'error', message: '修复失败：' + (result.reason ?? result.outcome), id }
}

export function listAllTopicSets(deps: PanelServiceDeps, cwd: string): TopicSetView[] {
  const workspaceKey = workspaceKeyOf(cwd)
  const rows: TopicSetView[] = []
  const ordered: Array<[string, NonNullable<ReturnType<typeof getTopicSet>>]> = []
  for (const [id, topicSet] of deps.store.topicsets.entries()) {
    if (topicSet.workspaceKey !== workspaceKey) continue
    ordered.push([id, topicSet])
  }
  ordered.sort((a, b) =>
    (a[1].status === 'archived' ? 1 : 0) - (b[1].status === 'archived' ? 1 : 0)
    || b[1].lastActiveAt - a[1].lastActiveAt)
  // R63 perf: build the dispatch indexes once, not once per topic set.
  const indexes = topicSetIndexes(deps.store)
  for (const [id, topicSet] of ordered) rows.push(topicSetViewOf(deps.store, id, topicSet, deps.ctx, indexes))
  return rows
}

export function listAllBranches(deps: PanelServiceDeps, cwd: string, topicSetId?: string, limit = 100): HubBranchView[] {
  const workspaceKey = workspaceKeyOf(cwd)
  const setId = String(topicSetId ?? '').trim()
  const rows = listWorkspaceBranches(deps.store, workspaceKey, limit)
  return setId ? rows.filter((row) => row.topicSetId === setId) : rows
}

const DEFAULT_RECENT_BRANCH_WINDOW_MS = 10 * 60_000
const RECENT_BRANCH_LIMIT = 12
const COMPLETED_BRANCH_LIMIT = 50

/**
 * Live snapshot for the DSH right-sidebar branch overview.
 *
 * Returns BOTH hub-scoped (`hubSessionId`) and workspace-scoped lists in one
 * lightweight call, partitioned cleanly into running / failed / completed (all
 * branches dispatched by the hub or workspace) plus the recent window.
 */
export function listRunningBranches(
  deps: PanelServiceDeps,
  cwd: string,
  hubSessionId?: string,
  recentWindowMs = DEFAULT_RECENT_BRANCH_WINDOW_MS,
): RunningBranchesSnapshot {
  const now = Date.now()
  const workspaceKey = workspaceKeyOf(cwd)
  const hubId = String(hubSessionId ?? '').trim()
  const windowMs = Number.isFinite(Number(recentWindowMs)) && Number(recentWindowMs) >= 0
    ? Number(recentWindowMs)
    : DEFAULT_RECENT_BRANCH_WINDOW_MS

  if (!workspaceKey) {
    return {
      hubRunning: [], hubFailed: [], hubCompleted: [], hubRecent: [],
      workspaceRunning: [], workspaceFailed: [], workspaceCompleted: [], workspaceRecent: [],
      now,
    }
  }

  const allRows = listWorkspaceBranches(deps.store, workspaceKey, 200)
  const branchIds = new Set(allRows.map((row) => row.branchSessionId))

  // Single pass over dispatches for open-start timestamps, latest model/capability, and failure reasons.
  const openStart = new Map<string, number>()
  const latestRow = new Map<string, NonNullable<ReturnType<Store['dispatches']['get']>>>()
  for (const [, row] of deps.store.dispatches.entries()) {
    const branchId = String(row.branchSessionId ?? '')
    if (!branchId || !branchIds.has(branchId)) continue
    if (isOpenDispatch(row)) {
      const prev = openStart.get(branchId)
      const created = Number(row.createdAt) || Number(row.updatedAt) || now
      if (prev === undefined || created < prev) openStart.set(branchId, created)
    }
    const prevLatest = latestRow.get(branchId)
    if (!prevLatest || compareDispatchesNewestFirst(row, prevLatest) < 0) {
      latestRow.set(branchId, row)
    }
  }

  const workspaceRunning: RunningBranchItem[] = []
  const workspaceFailed: RunningBranchItem[] = []
  const workspaceCompleted: RunningBranchItem[] = []
  const workspaceRecent: RunningBranchItem[] = []

  for (const row of allRows) {
    const runtime = hostRuntimeState(deps.ctx, row.branchSessionId)
    const liveRunning = runtime.running
    const status: RunningBranchItem['status'] = (row.status === 'working' || liveRunning) ? 'working' : row.status
    const latest = latestRow.get(row.branchSessionId)
    const startedAt = openStart.get(row.branchSessionId)
      ?? (Number(latest?.createdAt) || Number(row.lastActivityAt) || now)

    let failureReason: string | undefined
    let failureReasonKey: RunningBranchItem['failureReasonKey']
    let failureReasonParams: Record<string, string> | undefined
    let canQuickResume: boolean | undefined
    if (status === 'failed' && latest && isUnresolvedFailure(latest)) {
      const explained = explainFailureReason(latest)
      failureReason = explained.reason
      failureReasonKey = explained.reasonKey
      failureReasonParams = explained.reasonParams
      const category = latest.errorCategory as BranchErrorCategory | undefined
      const deterministic = isDeterministicCategory(category)
      const cutOff = isCutOffDispatch(latest)
      const retryable = typeof latest.errorRetryable === 'boolean' ? latest.errorRetryable : cutOff
      const canResume = !latest.resumedBy || Boolean(deps.store.dispatches.get(latest.resumedBy)?.status === 'failed')
      canQuickResume = canResume && !mustSwitchModelOf({
        ...(category ? { category } : {}),
        retryable,
        needsModelChange: deterministic,
      })
    }

    let openQuestions = 0
    let latestQuestionAt = 0
    for (const qid of questionIdsForBranch(deps.store, row.branchSessionId)) {
      const q = deps.store.questions.get(qid)
      if (!q || q.branchSessionId !== row.branchSessionId || q.status !== 'open') continue
      const qOwner = questionWorkspaceKey(deps.store, q)
      if (qOwner && qOwner !== workspaceKey) continue
      openQuestions += 1
      const qAt = Number(q.createdAt) || 0
      if (qAt > latestQuestionAt) latestQuestionAt = qAt
    }

    const item: RunningBranchItem = {
      branchSessionId: row.branchSessionId,
      title: row.title,
      tags: [...row.tags],
      task: row.task,
      status,
      liveRunning,
      openDispatches: row.openDispatches,
      dispatches: row.dispatches,
      startedAt,
      lastActivityAt: row.lastActivityAt,
      hubSessionId: row.hubSessionId,
      hubs: [...row.hubs],
      shared: row.shared,
      ...(row.topicSetId ? { topicSetId: row.topicSetId } : {}),
      ...(row.topicSetTitle ? { topicSetTitle: row.topicSetTitle } : {}),
      ...(row.groupId ? { groupId: row.groupId } : {}),
      ...(latest?.model ? { model: latest.model } : {}),
      ...(latest?.capability ? { capability: latest.capability } : {}),
      ...(failureReason ? { failureReason } : {}),
      ...(failureReasonKey ? { failureReasonKey } : {}),
      ...(failureReasonParams ? { failureReasonParams } : {}),
      ...(canQuickResume !== undefined ? { canQuickResume } : {}),
      ...(openQuestions > 0 ? { openQuestions, latestQuestionAt } : {}),
    }

    if (status === 'working') {
      workspaceRunning.push(item)
    } else if (status === 'failed') {
      workspaceFailed.push(item)
      if (windowMs > 0 && row.lastActivityAt >= now - windowMs) workspaceRecent.push(item)
    } else {
      workspaceCompleted.push(item)
      if (windowMs > 0 && row.lastActivityAt >= now - windowMs) workspaceRecent.push(item)
    }
  }

  workspaceRunning.sort((a, b) => b.startedAt - a.startedAt || b.lastActivityAt - a.lastActivityAt)
  workspaceFailed.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  workspaceCompleted.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  workspaceRecent.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  if (workspaceCompleted.length > COMPLETED_BRANCH_LIMIT) workspaceCompleted.length = COMPLETED_BRANCH_LIMIT
  if (workspaceRecent.length > RECENT_BRANCH_LIMIT) workspaceRecent.length = RECENT_BRANCH_LIMIT

  const belongsToHub = (item: RunningBranchItem): boolean =>
    Boolean(hubId && (item.hubSessionId === hubId || item.hubs.includes(hubId)))

  const hubRunning = hubId ? workspaceRunning.filter(belongsToHub) : []
  const hubFailed = hubId ? workspaceFailed.filter(belongsToHub) : []
  const hubCompleted = hubId ? workspaceCompleted.filter(belongsToHub) : []
  const hubRecent = hubId ? workspaceRecent.filter(belongsToHub) : []

  return {
    hubRunning, hubFailed, hubCompleted, hubRecent,
    workspaceRunning, workspaceFailed, workspaceCompleted, workspaceRecent,
    now,
  }
}

/**
 * Resolve the workspace a dispatch/question row belongs to.
 *
 * A dispatch row carries no workspace field of its own (the durable schema keys
 * the topic set, not the dispatch), so ownership is derived in priority order:
 * the row's own `workspaceKey` when present (fixtures / newer media), the owning
 * topic set, the hub that dispatched it, and finally the branch naming row.
 * `undefined` means "no provable owner" and keeps legacy behaviour (visible), so
 * an old row without any workspace evidence never disappears from its own region.
 */
function rowWorkspaceKey(store: Store, row: {
  workspaceKey?: string
  topicSetId?: string
  hubSessionId?: string
  branchSessionId?: string
}): string | undefined {
  const direct = String(row.workspaceKey ?? '').trim()
  if (direct) return direct
  if (row.topicSetId) {
    const topicSet = store.topicsets.get(row.topicSetId)
    if (topicSet?.workspaceKey) return topicSet.workspaceKey
  }
  if (row.hubSessionId) {
    const hub = store.hubs?.get?.(row.hubSessionId)
    if (hub?.workspaceKey) return hub.workspaceKey
  }
  const branchId = String(row.branchSessionId ?? '').trim()
  if (branchId) {
    const naming = store.sessionTitles?.get?.(branchId)
    if (naming?.workspaceKey) return naming.workspaceKey
  }
  return undefined
}

/** True unless the row provably belongs to ANOTHER workspace. */
function rowVisibleToWorkspace(store: Store, workspaceKey: string, row: {
  workspaceKey?: string
  topicSetId?: string
  hubSessionId?: string
  branchSessionId?: string
}): boolean {
  const owner = rowWorkspaceKey(store, row)
  return !owner || owner === workspaceKey
}

/** A question's workspace: the dispatch it hangs off first, then its own fields. */
function questionWorkspaceKey(store: Store, question: {
  dispatchId?: string
  workspaceKey?: string
  topicSetId?: string
  hubSessionId?: string
  branchSessionId?: string
}): string | undefined {
  if (question.dispatchId) {
    const dispatchRow = store.dispatches.get(question.dispatchId)
    if (dispatchRow) {
      const owner = rowWorkspaceKey(store, dispatchRow)
      if (owner) return owner
    }
  }
  return rowWorkspaceKey(store, question)
}

function partialFromOutbox(store: Store, dispatchId: string): string {
  const payload = store.outbox.get('dlv-' + dispatchId)?.payload ?? ''
  const marker = '已完成部分：'
  const at = payload.indexOf(marker)
  if (at < 0) return ''
  const rest = payload.slice(at + marker.length)
  return (rest.split('\n')[0] ?? '').trim()
}

export interface ExplainedFailureReason {
  reason: string
  /** Set only for a host-synthesized reason; a real provider message never sets it. */
  reasonKey?: BranchFailureReasonKey
  reasonParams?: Record<string, string>
}

/**
 * Explain a failed dispatch's reason without inventing provider evidence.
 *
 * A real `errorMessage` (the provider's own words) is returned untouched and
 * never gets a `reasonKey`. Only the fallback branches below are synthesized:
 * they carry a stable machine key so the panel can localize them, while `reason`
 * stays as the host-side fallback for an unknown key / an old client.
 */
export function explainFailureReason(row: {
  status: string
  turnEndReason?: string
  errorCategory?: string
  errorMessage?: string
}): ExplainedFailureReason {
  const msg = String(row.errorMessage ?? '').trim()
  if (msg) return { reason: msg }
  const reason = String(row.turnEndReason ?? '').trim()
  if (/resume-wake-failed/i.test(reason)) {
    return { reason: '续跑唤醒分支失败：原分支可能未就绪、缺少模型配置或唤醒超时。', reasonKey: 'resumeWakeFailed' }
  }
  if (/aborted/i.test(reason)) {
    return { reason: '分支执行被中止（可能由手动停止、插件重载或宿主关闭触发）。', reasonKey: 'aborted' }
  }
  if (/silent/i.test(reason)) {
    return { reason: '分支长时间无活动输出，超时后被判定为中断。', reasonKey: 'silent' }
  }
  if (/branch-died/i.test(reason)) {
    return { reason: '重启后原分支进程已退出，未完成当前任务。', reasonKey: 'branchDied' }
  }
  if (/max-tokens/i.test(reason)) {
    return { reason: '模型单次回复达到最大 token 上限而被截断。', reasonKey: 'maxTokens' }
  }
  if (/error/i.test(reason)) {
    return { reason: '分支执行过程中发生错误（具体输出请点击「浏览完整内容」查看）。', reasonKey: 'branchError' }
  }
  if (row.status === 'interrupted') {
    return reason
      ? { reason: `任务执行中断（${reason}）。`, reasonKey: 'interrupted', reasonParams: { reason } }
      : { reason: '任务执行过程中被中断，会话日志已保留。', reasonKey: 'interruptedNoReason' }
  }
  return reason
    ? { reason: `分支以失败状态结束（${reason}）。`, reasonKey: 'failed', reasonParams: { reason } }
    : { reason: '分支执行失败，请点击「浏览完整内容」查看最后一条错误日志。', reasonKey: 'failedNoReason' }
}

/**
 * Generic per-table secondary index (`branchSessionId -> recordId[]`) shared
 * across `dispatches`, `topicsets`, and `questions` so frequent
 * `getBranchDetail` polling resolves a branch in O(k) instead of scanning all
 * N rows across three tables on every poll.
 *
 * Invalidated automatically on `put` / `delete` / `deleteMany` (and on `size`
 * changes for frozen tables). `update` is also hooked: an in-place update that
 * leaves the indexed branch key(s) unchanged keeps the index hot (zero rescan)
 * while still reading fresh row fields via O(1) `get(id)`; an in-place update
 * that changes branch ownership/membership immediately invalidates the index.
 */
interface BranchIndexEntry {
  byBranch: Map<string, string[]>
  size: number
  dirty: boolean
}

function createBranchTableIndex<TRow>(extractBranchIds: (row: TRow) => readonly string[]): {
  idsFor(table: {
    get(key: string): TRow | undefined
    entries(): IterableIterator<[string, TRow]>
    size?: number
  }, branchSessionId: string): string[]
} {
  const indexes = new WeakMap<object, BranchIndexEntry>()
  const hooked = new WeakSet<object>()

  const signatureOf = (row: TRow | undefined): string => {
    if (!row) return ''
    return extractBranchIds(row).join('\0')
  }

  const hookTable = (table: object): void => {
    const target = table as Record<string, unknown>
    if (!target || typeof target !== 'object' || hooked.has(target)) return
    hooked.add(target)
    const markDirty = (): void => {
      const cached = indexes.get(target)
      if (cached) cached.dirty = true
    }
    for (const method of ['put', 'delete', 'deleteMany'] as const) {
      const orig = target[method]
      if (typeof orig !== 'function') continue
      try {
        target[method] = function wrappedTableMutation(this: unknown, ...args: unknown[]) {
          markDirty()
          return (orig as (...a: unknown[]) => unknown).apply(this, args)
        }
      } catch {
        // Frozen / non-writable mock table: size-check fallback still guarantees consistency.
      }
    }
    const origUpdate = target.update
    if (typeof origUpdate === 'function') {
      try {
        target.update = function wrappedTableUpdate(this: unknown, ...args: unknown[]) {
          const key = typeof args[0] === 'string' ? args[0] : ''
          const getter = typeof target.get === 'function'
            ? (target.get as (k: string) => TRow | undefined)
            : undefined
          const beforeSig = key && getter ? signatureOf(getter.call(this, key)) : null
          const result = (origUpdate as (...a: unknown[]) => unknown).apply(this, args)
          const checkAfter = (): void => {
            if (!key || !getter || beforeSig === null) { markDirty(); return }
            const afterSig = signatureOf(getter.call(this, key))
            if (beforeSig !== afterSig) markDirty()
          }
          if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
            return (result as Promise<unknown>).then((val) => { checkAfter(); return val })
          }
          checkAfter()
          return result
        }
      } catch {
        // Frozen / non-writable mock table: size-check fallback still guarantees consistency.
      }
    }
  }

  return {
    idsFor(table, branchSessionId) {
      const tableObj = table as unknown as object
      hookTable(tableObj)
      const size = typeof table.size === 'number' ? table.size : -1
      let entry = indexes.get(tableObj)
      if (!entry || entry.dirty || (size >= 0 && entry.size !== size)) {
        const byBranch = new Map<string, string[]>()
        for (const [rowId, row] of table.entries()) {
          for (const branchId of extractBranchIds(row)) {
            if (!branchId) continue
            const bucket = byBranch.get(branchId)
            if (bucket) bucket.push(rowId)
            else byBranch.set(branchId, [rowId])
          }
        }
        entry = { byBranch, size: size >= 0 ? size : byBranch.size, dirty: false }
        indexes.set(tableObj, entry)
      }
      return entry.byBranch.get(branchSessionId) ?? []
    },
  }
}

const dispatchBranchIndex = createBranchTableIndex<NonNullable<ReturnType<Store['dispatches']['get']>>>((row) => {
  const id = String(row.branchSessionId ?? '')
  return id ? [id] : []
})

const topicSetBranchIndex = createBranchTableIndex<NonNullable<ReturnType<Store['topicsets']['get']>>>((row) =>
  (row.members ?? []).map((member) => String(member.sessionId ?? '')).filter(Boolean),
)

const questionBranchIndex = createBranchTableIndex<NonNullable<ReturnType<Store['questions']['get']>>>((row) => {
  const id = String(row.branchSessionId ?? '')
  return id ? [id] : []
})

function dispatchIdsForBranch(store: Store, branchSessionId: string): string[] {
  return dispatchBranchIndex.idsFor(store.dispatches, branchSessionId)
}

function topicSetIdsForBranch(store: Store, branchSessionId: string): string[] {
  return topicSetBranchIndex.idsFor(store.topicsets, branchSessionId)
}

function questionIdsForBranch(store: Store, branchSessionId: string): string[] {
  return questionBranchIndex.idsFor(store.questions, branchSessionId)
}

export function getBranchDetail(deps: PanelServiceDeps, cwd: string, branchSessionId: string): BranchDetailView | undefined {
  const id = String(branchSessionId ?? '').trim()
  if (!id) return undefined
  const workspaceKey = workspaceKeyOf(cwd)

  const dispatchEntries: Array<[string, NonNullable<ReturnType<Store['dispatches']['get']>>]> = []
  for (const dispatchId of dispatchIdsForBranch(deps.store, id)) {
    const row = deps.store.dispatches.get(dispatchId)
    if (!row || String(row.branchSessionId ?? '') !== id) continue
    // Cross-workspace guard: it may NOT depend on row.topicSetId being set (a
    // dispatch without a set, or with a deleted set, used to leak its branch
    // details here). Ownership falls back to the hub record/naming row.
    if (!rowVisibleToWorkspace(deps.store, workspaceKey, row)) continue
    dispatchEntries.push([dispatchId, row])
  }
  dispatchEntries.sort((a, b) => compareDispatchesNewestFirst(a[1], b[1]))
  let memberRow: NonNullable<ReturnType<Store['topicsets']['get']>>['members'][number] | undefined
  let memberSetId: string | undefined
  let memberSetTitle: string | undefined
  let memberSetRecord: NonNullable<ReturnType<Store['topicsets']['get']>> | undefined
  for (const setId of topicSetIdsForBranch(deps.store, id)) {
    const topicSet = deps.store.topicsets.get(setId)
    if (!topicSet || topicSet.workspaceKey !== workspaceKey) continue
    const found = topicSet.members.find((m) => m.sessionId === id)
    if (found) {
      memberRow = found
      memberSetId = setId
      memberSetTitle = topicSet.title
      memberSetRecord = topicSet
      break
    }
  }

  // Project ONLY this branch's visible dispatches directly instead of calling
  // listWorkspaceBranches (which scanned, grouped, and projected every branch
  // in the workspace on every poll), passing the already-indexed member row so
  // projectBranch never rescans store.topicsets.
  const projected = dispatchEntries.length > 0
    ? projectBranch(
        deps.store,
        id,
        dispatchEntries.map(([, row]) => row),
        memberRow && memberSetId && memberSetRecord
          ? { topicSetId: memberSetId, topicSet: memberSetRecord, member: memberRow }
          : null,
      )
    : undefined

  if (!projected && dispatchEntries.length === 0 && !memberRow) return undefined

  // Gather open questions for this branch via per-branch index (O(k)).
  const openQuestions: BranchQuestionSummary[] = []
  for (const qid of questionIdsForBranch(deps.store, id)) {
    const q = deps.store.questions.get(qid)
    if (!q || q.branchSessionId !== id || q.status !== 'open') continue
    const questionOwner = questionWorkspaceKey(deps.store, q)
    if (questionOwner && questionOwner !== workspaceKey) continue
    openQuestions.push({
      id: qid,
      title: q.title,
      question: q.question,
      options: [...(q.options ?? [])],
      severity: q.severity,
      blocking: Boolean(q.blocking),
      ...(q.progress ? { progress: q.progress } : {}),
      ...(q.defaultPlan ? { defaultPlan: q.defaultPlan } : {}),
      createdAt: q.createdAt,
    })
  }
  openQuestions.sort((a, b) => (b.blocking ? 1 : 0) - (a.blocking ? 1 : 0) || b.createdAt - a.createdAt)

  const latestDispatchEntry = dispatchEntries[0]
  const latestDispatch = latestDispatchEntry?.[1]

  const status: 'working' | 'idle' | 'failed' = projected?.status
    ?? (dispatchEntries.some(([, row]) => isOpenDispatch(row))
      ? 'working'
      : latestDispatch && isUnresolvedFailure(latestDispatch)
        ? 'failed'
        : 'idle')

  const latestFailedEntry = dispatchEntries.find(([, row]) => isUnresolvedFailure(row))
  let failure: BranchFailureDetail | undefined
  if (status === 'failed' && latestFailedEntry) {
    const [failDispatchId, failRow] = latestFailedEntry
    const category = failRow.errorCategory as BranchErrorCategory | undefined
    const deterministic = isDeterministicCategory(category)
    const cutOff = isCutOffDispatch(failRow)
    const retryable = typeof failRow.errorRetryable === 'boolean' ? failRow.errorRetryable : cutOff
    const needsModelChange = deterministic
    let partial = String(failRow.partialSummary ?? '').trim() || partialFromOutbox(deps.store, failDispatchId)
    if (!partial) {
      let bestEnd = -1
      for (const [, ep] of deps.store.episodes.entries()) {
        if (ep.branchSessionId !== id && ep.sourceSessionId !== id) continue
        if (!rowVisibleToWorkspace(deps.store, workspaceKey, { topicSetId: ep.topicSetId, branchSessionId: id })) continue
        const end = Number(ep.timeEnd) || 0
        if (end >= bestEnd && ep.summary) {
          bestEnd = end
          partial = ep.summary
        }
      }
    }
    const explainedReason = explainFailureReason(failRow)
    // Computed before the projection so the machine suggestion keys agree with
    // the rendered recovery controls (a superseded dispatch cannot be resumed).
    const canResume = !failRow.resumedBy || Boolean(deps.store.dispatches.get(failRow.resumedBy)?.status === 'failed')
    failure = {
      dispatchId: failDispatchId,
      status: failRow.status,
      ...(failRow.errorStage ? { stage: failRow.errorStage, stageLabel: stageLabel(failRow.errorStage as BranchErrorStage) } : {}),
      ...(category ? { category, categoryLabel: categoryLabel(category) } : {}),
      ...(failRow.errorCode ? { code: failRow.errorCode } : {}),
      ...(failRow.turnEndReason ? { turnEndReason: failRow.turnEndReason } : {}),
      reason: explainedReason.reason,
      ...(explainedReason.reasonKey ? { reasonKey: explainedReason.reasonKey } : {}),
      ...(explainedReason.reasonParams ? { reasonParams: explainedReason.reasonParams } : {}),
      ...(failRow.errorMessage ? { message: failRow.errorMessage } : {}),
      ...(failRow.errorProvider ? { provider: failRow.errorProvider } : {}),
      ...(failRow.errorModel ? { model: failRow.errorModel } : {}),
      retryable,
      deterministic,
      occurredAt: failRow.errorAt ?? failRow.updatedAt ?? failRow.createdAt,
      ...(partial ? { partial } : {}),
      canResume,
      needsModelChange,
      ...(cutOff ? { cutOff: true } : {}),
      suggestions: failureSuggestionKeys({
        status: failRow.status,
        ...(category ? { category } : {}),
        cutOff,
        retryable,
        needsModelChange,
        canResume,
      }, openQuestions.some((q) => q.blocking)),
    }
  }

  const runtime = hostRuntimeState(deps.ctx, id)
  const model = latestDispatch?.model || memberRow?.model || undefined
  const capability = latestDispatch?.capability || memberRow?.capability || undefined
  const createdAt = dispatchEntries.length > 0
    ? dispatchEntries[dispatchEntries.length - 1][1].createdAt
    : memberRow?.lastActiveAt

  const recentDispatches: BranchDispatchSummary[] = dispatchEntries.slice(0, 30).map(([dispatchId, row]) => ({
    dispatchId,
    status: row.status,
    ...(row.title ? { title: row.title } : {}),
    task: row.task,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.turnEndReason ? { turnEndReason: row.turnEndReason } : {}),
    ...(row.errorCategory ? { errorCategory: row.errorCategory } : {}),
    ...(row.errorMessage ? { errorMessage: row.errorMessage } : {}),
    ...(row.model ? { model: row.model } : {}),
    ...(row.capability ? { capability: row.capability } : {}),
    ...(row.failureIgnoredAt ? { ignored: true } : {}),
  }))

  const memberTags = Array.isArray((memberRow as { tags?: string[] } | undefined)?.tags)
    ? ((memberRow as { tags?: string[] }).tags ?? [])
    : []
  const mergedTags = [...new Set([...(projected?.tags ?? []), ...memberTags].filter(Boolean))]

  return {
    branchSessionId: id,
    title: projected?.title || memberRow?.title || id,
    titleState: projected?.titleState ?? titleRow(deps.store, id)?.state ?? '',
    autoTitleAvailable: projected?.autoTitleAvailable ?? false,
    tags: mergedTags,
    status,
    online: runtime.attached,
    ...(projected?.topicSetId ?? memberSetId ? { topicSetId: projected?.topicSetId ?? memberSetId } : {}),
    ...(projected?.topicSetTitle ?? memberSetTitle ? { topicSetTitle: projected?.topicSetTitle ?? memberSetTitle } : {}),
    hubSessionId: projected?.hubSessionId ?? latestDispatch?.hubSessionId ?? '',
    hubs: projected?.hubs ?? (latestDispatch?.hubSessionId ? [latestDispatch.hubSessionId] : []),
    shared: projected?.shared ?? false,
    ...(projected?.groupId ? { groupId: projected.groupId } : {}),
    ...(model ? { model } : {}),
    ...(capability ? { capability } : {}),
    ...(projected?.purpose || memberRow?.purpose ? { purpose: projected?.purpose || memberRow?.purpose } : {}),
    ...(projected?.sealed || memberRow?.sealed ? { sealed: true } : {}),
    ...(projected?.reuseCount ? { reuseCount: projected.reuseCount } : {}),
    dispatches: projected?.dispatches ?? dispatchEntries.length,
    openDispatches: projected?.openDispatches ?? dispatchEntries.filter(([, row]) => isOpenDispatch(row)).length,
    lastActivityAt: projected?.lastActivityAt ?? latestDispatch?.updatedAt ?? memberRow?.lastActiveAt ?? 0,
    ...(createdAt ? { createdAt } : {}),
    ...(failure ? { failure } : {}),
    openQuestions,
    recentDispatches,
  }
}

export async function resumeBranch(
  deps: PanelServiceDeps,
  cwd: string,
  branchSessionId: string,
  options: { retrySameModel?: boolean; provider?: string; model?: string; reasoningEffort?: string } = {},
): Promise<MutationResult> {
  if (!deps.ctx) return { status: 'error', message: '宿主上下文不可用，无法续跑分支。' }
  const id = String(branchSessionId ?? '').trim()
  if (!id) return { status: 'error', message: '缺少分支会话 id。' }
  const workspaceKey = workspaceKeyOf(cwd)
  const candidates: Array<[string, NonNullable<ReturnType<Store['dispatches']['get']>>]> = []
  for (const [dispatchId, row] of deps.store.dispatches.entries()) {
    if (String(row.branchSessionId ?? '') !== id) continue
    // Never continue a branch whose ledger proves another workspace owns it,
    // including dispatches that carry no topicSetId (deleted set / no set).
    if (!rowVisibleToWorkspace(deps.store, workspaceKey, row)) continue
    if (row.status === 'failed' || row.status === 'interrupted') candidates.push([dispatchId, row])
  }
  candidates.sort((a, b) => compareDispatchesNewestFirst(a[1], b[1]))
  const target = candidates[0]
  if (!target) return { status: 'error', message: '该分支没有失败或中断的派发记录需要续跑。' }
  const [dispatchId, row] = target
  const provider = String(options?.provider ?? '').trim()
  const modelId = String(options?.model ?? '').trim()
  const reasoningEffort = String(options?.reasoningEffort ?? '').trim()
  const model: ModelSelection | undefined = provider && modelId
    ? { provider, model: modelId, ...(reasoningEffort ? { reasoningEffort } : {}) }
    : undefined
  const isDet = isDeterministicCategory(row.errorCategory)
  const result = await resumeDispatch(
    { ctx: deps.ctx, store: deps.store, logger: panelTitleLogger },
    dispatchId,
    {
      acceptFailure: true,
      ...(model ? { model } : { retrySameModel: options?.retrySameModel !== false && !isDet }),
    },
  )
  return result.status === 'resumed'
    ? { status: 'ok', message: result.message, ...(result.newDispatchId ? { id: result.newDispatchId } : {}) }
    : { status: 'error', message: result.message }
}

/**
 * Dismiss/ignore unresolved failure records on a branch so it returns to `idle`
 * and remains healthy/eligible for future hub dispatches (auto reuse, continue,
 * fork) without deleting its dispatch history.
 *
 * R63 scope: only the *blocking* questions that belong to the failures being
 * ignored are resolved (Question.dispatchId ∈ ignored dispatches). A branch's
 * unrelated open questions keep their answers intact — the old code closed
 * every open question of the branch, which silently threw away questions about
 * other dispatches.
 *
 * `failureIgnoredAt` is only written on terminal failure rows
 * (`isUnresolvedFailure`), so a running/queued dispatch is never touched: the
 * operating state cannot be "ignored" through this path.
 */
export async function ignoreBranchFailure(
  deps: PanelServiceDeps,
  cwd: string,
  branchSessionId: string,
): Promise<MutationResult> {
  const id = String(branchSessionId ?? '').trim()
  if (!id) return { status: 'error', message: '缺少分支会话 id。' }
  const workspaceKey = workspaceKeyOf(cwd)
  const now = Date.now()

  const targetIds: string[] = []
  for (const [dispatchId, row] of deps.store.dispatches.entries()) {
    if (String(row.branchSessionId ?? '') !== id) continue
    // Same ownership guard as getBranchDetail/resumeBranch: a foreign branch's
    // failure may not be settled (nor its questions resolved) from here.
    if (!rowVisibleToWorkspace(deps.store, workspaceKey, row)) continue
    if (isUnresolvedFailure(row)) targetIds.push(dispatchId)
  }

  for (const dispatchId of targetIds) {
    await deps.store.dispatches.update(dispatchId, (record) => ({
      ...record,
      failureIgnoredAt: now,
    }))
  }

  // R63: resolve ONLY the open *blocking* questions tied to the failures being
  // ignored (Question.dispatchId ∈ ignored dispatches). The old code closed
  // every open question of the branch, silently discarding questions that
  // belonged to other dispatches and were never answered.
  const ignoredDispatches = new Set(targetIds)
  const openQuestionIds: string[] = []
  for (const [qid, question] of deps.store.questions.entries()) {
    if (question.branchSessionId !== id || question.status !== 'open') continue
    if (!question.blocking) continue
    if (!question.dispatchId || !ignoredDispatches.has(question.dispatchId)) continue
    const owner = questionWorkspaceKey(deps.store, question)
    if (owner && owner !== workspaceKey) continue
    openQuestionIds.push(qid)
  }
  const resolvedCount = openQuestionIds.length > 0
    ? await resolveQuestions(deps.store, openQuestionIds, '用户已在面板忽略该分支的失败问题')
    : 0

  if (targetIds.length === 0 && resolvedCount === 0) {
    return { status: 'ok', message: '该分支当前没有待处理的失败问题。', id }
  }
  const extra = resolvedCount > 0 ? `，并结清了 ${resolvedCount} 条与这次失败关联的阻塞提问` : ''
  return {
    status: 'ok',
    message: `已忽略该分支的 ${targetIds.length} 条失败记录${extra}；分支已恢复空闲，后续中枢会话可正常调起。`,
    id,
  }
}

export async function readSessionMessages(
  deps: PanelServiceDeps,
  sessionId: string,
  projectEvents: (events: ReadonlyArray<{ seq?: number; type?: string; time?: number; data?: unknown }>, limit?: number) => { messages: SessionMessageView[]; truncated: boolean },
  limit = 80,
): Promise<SessionChatView> {
  const id = String(sessionId ?? '').trim()
  if (!id) return { sessionId: '', title: '', live: false, messages: [], truncated: false, note: '缺少会话 id。' }
  const ctx = deps.ctx
  let live = false
  let agents: ChatAgentsLike | undefined
  try {
    agents = ctx?.get?.('agents') as ChatAgentsLike | undefined
    live = !!agents?.get?.(id)
  } catch { live = false }
  let query: ChatSessionQueryLike | undefined
  try {
    query = ctx?.get?.('sessionQuery') as ChatSessionQueryLike | undefined
  } catch {
    query = undefined
  }
  let observedTitle = ''
  try {
    if (query?.readTitleSnapshots) {
      const observations = await query.readTitleSnapshots([id])
      const observed = observations.find((row) => row.status === 'fulfilled' && row.sessionId === id)
      const value = observed?.value?.title?.title
      if (typeof value === 'string' && value.trim()) observedTitle = value.trim()
    }
  } catch { /* a title failure keeps the id suffix */ }
  const title = resolveSessionTitle(ctx, deps.store, id) || observedTitle || id.slice(-4)
  if (!query?.readSurface) {
    return {
      sessionId: id, title, live, messages: [], truncated: false,
      note: '宿主未提供 sessionQuery，无法读取会话消息；可在 DSH 中打开该会话查看。',
    }
  }
  try {
    const surface = await query.readSurface(id)
    const projected = projectEvents(surface?.events ?? [], limit)
    return { sessionId: id, title, live, messages: projected.messages, truncated: projected.truncated }
  } catch (error) {
    return {
      sessionId: id, title, live, messages: [], truncated: false,
      note: `读取会话失败：${String(error).slice(0, 160)}`,
    }
  }
}

function memberModelFacts(store: Store, sessionId: string): { topicSetDefault?: ModelSelection; memberOverride?: ModelSelection } {
  try {
    for (const [, topicSet] of store.topicsets.entries()) {
      const member = topicSet.members.find((row) => row.sessionId === sessionId)
      if (!member) continue
      return {
        ...(topicSet.defaultModel ? { topicSetDefault: topicSet.defaultModel } : {}),
        ...(member.model ? { memberOverride: parseMemberModel(member.model, member.reasoningEffort) } : {}),
      }
    }
  } catch { /* unreadable membership = no member facts */ }
  return {}
}

export async function sendSessionMessage(deps: PanelServiceDeps, sessionId: string, text: string): Promise<MutationResult> {
  const id = String(sessionId ?? '').trim()
  const body = String(text ?? '').trim()
  if (!id) return { status: 'error', message: '缺少会话 id。' }
  if (!body) return { status: 'error', message: '消息不能为空。' }
  if (Array.from(body).length > 8000) return { status: 'error', message: '消息过长（上限 8000 字）。' }
  const ctx = deps.ctx
  if (!ctx) return { status: 'error', message: '宿主上下文不可用。' }
  let agents: ChatAgentsLike | undefined
  try {
    agents = ctx.get?.('agents') as ChatAgentsLike | undefined
  } catch {
    agents = undefined
  }
  if (!agents) return { status: 'error', message: '宿主未提供 agents 服务，无法发送消息。' }
  let agent = agents.get?.(id)
  let resumed = false
  if (!agent) {
    if (typeof agents.resume !== 'function') {
      return { status: 'error', message: '该会话未运行，且宿主不支持恢复；请点「打开会话」在 DSH 中打开后再发送。' }
    }
    // A branch keeps the capability profile it was dispatched with: resume mounts the
    // preset (and its tools) again, so the restriction must be re-applied too.
    const resumedRole = (() => {
      try { return resolveRole(deps.store, { id }).role } catch { return 'other' as const }
    })()
    const resumedCapability = resumedRole === 'branch' ? branchCapabilityProfile(deps.store, id) : undefined
    try {
      const handle = await agents.resume({
        resumeSessionId: id,
        setup: compositionSetup(
          ctx,
          {},
          { warn: (msg) => console.warn(msg) },
          resumedCapability ? resolveCapabilities(resumedCapability) : undefined,
        ),
      })
      trackOwnedHandle(id, handle)
      agent = handle.agent
      resumed = true
    } catch (error) {
      return {
        status: 'error',
        message: `会话未运行且恢复失败：${String(error).slice(0, 160)}。请点「打开会话」在 DSH 中打开后再发送。`,
      }
    }
  }
  try {
    if (typeof agent?.followup !== 'function') return { status: 'error', message: '该会话的 agent 不可写（followup 不可用）。' }
    const role = (() => {
      try { return resolveRole(deps.store, { id }).role } catch { return 'other' as const }
    })()
    const kind: 'hub' | 'branch' = role === 'branch' ? 'branch' : 'hub'
    const facts = memberModelFacts(deps.store, id)
    const sessionCwd = agentCwdOf(agent)
    const guarded = ensureAgentModel(
      { ctx, store: deps.store },
      {
        agent,
        kind,
        ...(sessionCwd ? { cwd: sessionCwd } : {}),
        ...(facts.topicSetDefault ? { topicSetDefault: facts.topicSetDefault } : {}),
        ...(kind === 'branch' && facts.memberOverride ? { memberOverride: facts.memberOverride } : {}),
      },
    )
    if (!guarded.ok) return { status: 'error', id, message: guarded.message ?? noModelMessage(kind) }
    let message: UserMessage
    try {
      const factory = await messageFactory()
      message = factory({ content: [{ type: 'text', text: body }], source: { kind: 'user' } })
    } catch (error) {
      return { status: 'error', id, message: `宿主消息工厂不可用：${String(error).slice(0, 160)}` }
    }
    agent.followup(message)
    void finalizeHubTitleFromMessage({ ctx, store: deps.store, logger: panelTitleLogger }, id, body, 'panel').catch(() => {})
    return { status: 'ok', message: resumed ? '会话已恢复，消息已发送。' : '消息已发送。', id }
  } catch (error) {
    return { status: 'error', message: `发送失败：${String(error).slice(0, 160)}` }
  }
}

export async function createTopicSet(
  deps: PanelServiceDeps,
  cwd: string,
  title: string,
  tags?: string[] | string,
  summary?: string,
): Promise<MutationResult> {
  const workspaceKey = workspaceKeyOf(cwd)
  const name = String(title ?? '').trim()
  if (!name) return { status: 'error', message: '标题不能为空。' }
  const body = String(summary ?? '').slice(0, 500)
  const explicitTags = normalizeTags(tags)
  const keywords = mergeTags(explicitTags, tagsOfBody(`${name} ${body}`, { shortFactGuard: false }))
  const id = await createTopicSetStore(deps.store, {
    workspaceKey,
    title: clipEllipsis(name, TOPIC_SET_TITLE_MAX_CHARS),
    summary: body,
    keywords,
  })
  let shapeNote = ''
  try {
    const shape = await fillTopicShapeOnCreate(
      { ctx: deps.ctx, store: deps.store, logger: { warn: (msg) => console.warn(msg) } },
      id,
      body,
      { tags: explicitTags.length === 0, summary: body.trim().length === 0 },
    )
    if (shape) shapeNote = '（已由模型补全索引）'
  } catch (error) {
    console.warn('supermemory: topic-set shape generation skipped: ' + String(error).slice(0, 160))
  }
  const stored = deps.store.topicsets.get(id)
  const finalTags = stored?.keywords ?? keywords
  const tagText = finalTags.length > 0 ? `（标签：${finalTags.join('、')}）` : ''
  return { status: 'ok', message: `已创建话题集『${stored?.title ?? clipEllipsis(name, TOPIC_SET_TITLE_MAX_CHARS)}』${tagText}${shapeNote}。`, id }
}

export async function updateTopicSetSummary(
  deps: PanelServiceDeps,
  id: string,
  summary: string,
  tags?: string[] | string,
): Promise<MutationResult> {
  const record = deps.store.topicsets.get(id)
  if (!record) return { status: 'error', message: '话题集不存在。' }
  const nextKeywords = tags !== undefined ? normalizeTags(tags) : record.keywords
  await updateTopicSetSummaryStore(deps.store, id, String(summary ?? '').slice(0, 500), nextKeywords)
  return { status: 'ok', message: '标签与正文已更新。', id }
}

function applyPermission(ctx: Context | undefined, sessionId: string, preset: string | undefined): void {
  if (!preset || !ctx) return
  try {
    const service = ctx.get('permissionPresets') as { set?(session: unknown, name: string): void } | undefined
    const agent = ctx.agents.get(sessionId as never) as { session?: unknown } | undefined
    if (!service || typeof service.set !== 'function' || !agent?.session) return
    service.set(agent.session, preset)
  } catch (error) {
    console.warn('supermemory: permission preset apply failed: ' + String(error).slice(0, 160))
  }
}

function defaultAgentPresetId(ctx: Context | undefined): string | undefined {
  if (!ctx) return undefined
  try {
    const service = (ctx as unknown as { get?: (key: string) => unknown }).get?.('agentPresets') as
      | { defaultId?: unknown }
      | undefined
    const id = typeof service?.defaultId === 'string' ? service.defaultId.trim() : ''
    return id || undefined
  } catch {
    return undefined
  }
}

/**
 * Verify a preset identity BEFORE it lands in `meta.agentPreset`.
 *
 * DSH 0.3 resolves the recorded `agentPreset` again when the GUI opens or
 * resumes a session (`presets.resolve(id)` throws `agent-preset/not-found`),
 * so writing an unknown or broken id makes a session that was created fine
 * unopenable later. The explicit request wins when it resolves; otherwise the
 * host default is tried; if neither resolves no preset is recorded and the
 * setup callback's own defaultId fallback takes over. A host registry without
 * `resolve` (older DSH 0.2.x / test doubles) is trusted as before.
 */
async function validatedAgentPresetId(ctx: Context | undefined, requested: string | undefined): Promise<string | undefined> {
  if (!ctx) return requested
  let service: { resolve?: (id?: string) => Promise<{ id: string; broken?: unknown }>; defaultId?: unknown } | undefined
  try {
    service = (ctx as unknown as { get?: (key: string) => unknown }).get?.('agentPresets') as typeof service
  } catch {
    service = undefined
  }
  if (!service) return requested
  const fallback = defaultAgentPresetId(ctx)
  if (typeof service.resolve !== 'function') return requested ?? fallback
  const candidates: string[] = []
  for (const id of [requested, fallback]) if (id && !candidates.includes(id)) candidates.push(id)
  for (const candidate of candidates) {
    try {
      const row = await service.resolve(candidate)
      if (row?.broken !== undefined) {
        console.warn(`supermemory: agent preset「${candidate}」failed to activate (${String(row.broken).slice(0, 160)}); falling back`)
        continue
      }
      return row?.id ?? candidate
    } catch (error) {
      console.warn(`supermemory: agent preset「${candidate}」is not available (${String(error).slice(0, 160)}); falling back`)
    }
  }
  return undefined
}

async function createSessionWithOptions(
  ctx: Context | undefined,
  cwd: string,
  options: SessionOptions,
): Promise<{ sessionId: string; handle: SessionHandle } | { error: string }> {
  if (!ctx) return { error: '宿主上下文不可用，无法创建会话。' }
  if (!cwd) return { error: '无法确定工作区。' }
  const sessionId = newId('session')
  const requested = typeof options.agentPreset === 'string' && options.agentPreset.trim()
    ? options.agentPreset.trim()
    : undefined
  const requestedPreset = await validatedAgentPresetId(ctx, requested)
  const meta: Record<string, unknown> = { cwd }
  if (requestedPreset) meta.agentPreset = requestedPreset
  const agentOptions: Record<string, unknown> = {}
  if (options.model?.provider && options.model?.model) {
    agentOptions.provider = options.model.provider
    agentOptions.model = options.model.model
    if (options.model.reasoningEffort) agentOptions.reasoningEffort = options.model.reasoningEffort
  }
  let handle: SessionHandle
  const unmarkCreated = markPluginCreatedSession(sessionId)
  try {
    handle = await ctx.agents.create({
      sessionId: sessionId as never,
      meta: meta as never,
      setup: compositionSetup(
        ctx,
        requestedPreset ? { presetId: requestedPreset } : {},
        { warn: (msg) => console.warn(msg) },
      ),
      ...(Object.keys(agentOptions).length > 0 ? { agentOptions: agentOptions as never } : {}),
    }) as unknown as SessionHandle
  } catch (error) {
    return { error: `创建会话失败：${String(error).slice(0, 200)}` }
  } finally {
    unmarkCreated()
  }
  applyPermission(ctx, sessionId, options.permission)
  return { sessionId, handle }
}

function guardCreatedModel(
  deps: PanelServiceDeps,
  sessionId: string,
  handle: { agent?: unknown } | undefined,
  kind: 'hub' | 'branch',
  workspaceKey: string,
  selection?: ModelSelection,
): EnsureAgentModelResult {
  const result = ensureAgentModel(
    { ctx: deps.ctx, store: deps.store },
    {
      agent: handle?.agent,
      kind,
      workspaceKey,
      ...(selection ? { explicit: selection, force: true } : {}),
    },
  )
  if (!result.ok) {
    console.warn('supermemory: ' + sessionId + ' has no usable model: ' + String(result.message))
  } else if (result.action === 'applied' && result.selection) {
    console.info('supermemory: ' + sessionId + ' model ← ' + result.selection.provider + '/' + result.selection.model
      + '（来源：' + String(result.source) + '）')
  }
  return result
}

async function deliverFirstMessage(handle: SessionHandle, text: string | undefined): Promise<true | false | string> {
  const body = String(text ?? '').trim()
  if (!body) return false
  try {
    const factory = await messageFactory()
    const message = factory({
      content: [{ type: 'text', text: body }],
      source: { kind: 'user' },
    })
    handle.agent.followup(message as UserMessage)
    return true
  } catch (error) {
    return String(error).slice(0, 200)
  }
}

export async function createTopicSetSession(
  deps: PanelServiceDeps,
  cwd: string,
  topicSetIds: string[],
  options: SessionOptions = {},
  firstMessage = '',
): Promise<MutationResult> {
  const ctx = deps.ctx
  if (!ctx) return { status: 'error', message: '宿主上下文不可用，无法创建会话。' }
  const ids = (topicSetIds ?? []).filter((id) => deps.store.topicsets.get(id))
  if (ids.length === 0) return { status: 'error', message: '请至少选择一个有效话题集。' }
  if (!cwd) return { status: 'error', message: '无法确定工作区。' }
  const titles = ids.map((id) => deps.store.topicsets.get(id)?.title ?? id)
  const workspaceKey = workspaceKeyOf(cwd)
  const topicSetDefault = ids
    .map((id) => deps.store.topicsets.get(id)?.defaultModel)
    .find((value) => Boolean(value?.provider && value?.model))
  const resolved = resolveModelForSession(
    { ctx, store: deps.store },
    { explicit: options.model, ...(topicSetDefault ? { topicSetDefault } : {}), kind: 'hub', workspaceKey },
  )
  if (!resolved.selection) return { status: 'error', message: noModelMessage('hub', '创建话题集会话') }
  const created = await createSessionWithOptions(ctx, cwd, { ...options, model: resolved.selection })
  if ('error' in created) return { status: 'error', message: created.error }
  const sessionId = created.sessionId
  trackOwnedHandle(sessionId, created.handle)
  const guarded = guardCreatedModel(deps, created.sessionId, created.handle, 'hub', workspaceKey, resolved.selection)
  try {
    const named = await ensureMemberTitle(deps.store, ids[0], { sessionId, kind: 'root' }, titles.join('、'), '')
    for (const id of ids.slice(1)) {
      await addMember(deps.store, id, { sessionId, kind: 'root', title: named })
      await touchTopicSet(deps.store, id)
    }
    await touchTopicSet(deps.store, ids[0])
    const applied = await applySessionTitle({ ctx, store: deps.store, logger: panelTitleLogger }, {
      sessionId,
      workspaceKey,
      kind: 'hub',
      explicitTitle: named,
      source: 'topicset-root',
    })
    await recordHubSession(deps.store, {
      sessionId,
      workspaceKey,
      title: applied.title || named,
      source: 'topicset-root',
    })
    try {
      await attachBranchToWorkspace(ctx, sessionId, cwd, { warn: () => {}, info: () => {} }, undefined, options.workspaceId)
    } catch { /* workspace attach is best-effort */ }
    if (!guarded.ok) {
      return {
        status: 'error',
        id: sessionId,
        message: `已创建话题集会话（${titles.join('、')}），但没有可用模型，首条消息未发送：` + (guarded.message ?? noModelMessage('hub')),
      }
    }
    const delivered = await deliverFirstMessage(created.handle, buildTopicSetOpening(deps.store, ids, firstMessage))
    const base = `已创建话题集会话（${titles.join('、')}）`
    if (delivered === true) return { status: 'ok', message: `${base}并发送首条消息。`, id: sessionId }
    if (typeof delivered === 'string') return { status: 'ok', message: `${base}，但首条消息发送失败：${delivered}`, id: sessionId }
    return { status: 'ok', message: `${base}。`, id: sessionId }
  } catch (error) {
    return { status: 'error', message: `创建会话失败：${String(error).slice(0, 200)}` }
  }
}

export async function createHubSession(
  deps: PanelServiceDeps,
  cwd: string,
  options: SessionOptions = {},
  firstMessage = '',
): Promise<MutationResult> {
  const workspaceKey = workspaceKeyOf(cwd)
  const resolved = resolveModelForSession(
    { ctx: deps.ctx, store: deps.store },
    { explicit: options.model, kind: 'hub', workspaceKey },
  )
  if (!resolved.selection) return { status: 'error', message: noModelMessage('hub', '创建中枢会话') }
  const created = await createSessionWithOptions(deps.ctx, cwd, { ...options, model: resolved.selection })
  if ('error' in created) return { status: 'error', message: created.error }
  trackOwnedHandle(created.sessionId, created.handle)
  const guarded = guardCreatedModel(deps, created.sessionId, created.handle, 'hub', workspaceKey, resolved.selection)
  let title = ''
  if (deps.ctx) {
    const result = await applySessionTitle({ ctx: deps.ctx, store: deps.store, logger: panelTitleLogger }, {
      sessionId: created.sessionId,
      workspaceKey,
      kind: 'hub',
      topicText: firstMessage,
      source: 'panel',
    })
    try {
      await attachBranchToWorkspace(deps.ctx, created.sessionId, cwd, { warn: () => {}, info: () => {} }, undefined, options.workspaceId)
    } catch { /* workspace attach is best-effort */ }
    title = result.title
  }
  await recordHubSession(deps.store, {
    sessionId: created.sessionId,
    workspaceKey,
    title,
    source: 'panel',
  })
  if (!guarded.ok) {
    return {
      status: 'error',
      id: created.sessionId,
      message: '已创建中枢会话，但没有可用模型，首条消息未发送：' + (guarded.message ?? noModelMessage('hub')),
    }
  }
  const delivered = await deliverFirstMessage(created.handle, firstMessage)
  if (delivered === true) return { status: 'ok', message: '已创建中枢会话并发送首条消息。', id: created.sessionId }
  if (typeof delivered === 'string') return { status: 'ok', message: `中枢会话已创建，但首条消息发送失败：${delivered}`, id: created.sessionId }
  return { status: 'ok', message: '已创建中枢会话。', id: created.sessionId }
}

export async function followupTopicSet(
  deps: PanelServiceDeps,
  cwd: string,
  topicSetId: string,
  text: string,
): Promise<MutationResult> {
  const ctx = deps.ctx
  if (!ctx) return { status: 'error', message: '宿主上下文不可用，无法回复。' }
  const topicSet = getTopicSet(deps.store, topicSetId)
  if (!topicSet) return { status: 'error', message: '话题集不存在。' }
  const body = String(text ?? '').trim()
  if (!body) return { status: 'error', message: '回复内容不能为空。' }
  if (!cwd) return { status: 'error', message: '无法确定工作区。' }
  let sessionId: string | undefined
  for (const member of [...topicSet.members].sort((a, b) => b.lastActiveAt - a.lastActiveAt)) {
    if (branchHandles.has(member.sessionId)) { sessionId = member.sessionId; break }
  }
  if (!sessionId) {
    for (const member of [...topicSet.members].sort((a, b) => b.lastActiveAt - a.lastActiveAt)) {
      if (ctx.agents.get(member.sessionId as never)) { sessionId = member.sessionId; break }
    }
  }
  const route = resolveModelForSession(
    { ctx, store: deps.store },
    { kind: 'branch', workspaceKey: workspaceKeyOf(cwd), ...(topicSet.defaultModel ? { topicSetDefault: topicSet.defaultModel } : {}) },
  )
  if (!sessionId && topicSet.members.length > 0) {
    const target = [...topicSet.members].sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
    const memberRoute = target.model ? parseMemberModel(target.model, target.reasoningEffort) : undefined
    const resumeRoute = memberRoute ?? route.selection
    const resumeCapability = branchCapabilityProfile(deps.store, target.sessionId)
    try {
      const handle = await ctx.agents.resume({
        resumeSessionId: target.sessionId as never,
        ...(resumeRoute ? { agentOptions: { ...resumeRoute } as never } : {}),
        setup: compositionSetup(
          ctx,
          {},
          { warn: (msg) => console.warn(msg) },
          resumeCapability ? resolveCapabilities(resumeCapability) : undefined,
        ),
      })
      branchHandles.set(target.sessionId, { agent: handle.agent, dispose: () => handle.dispose() })
      sessionId = target.sessionId
    } catch { /* fall through to a fresh branch */ }
  }
  if (!sessionId) {
    if (!route.selection) return { status: 'error', message: noModelMessage('branch', '创建分支会话') }
    sessionId = newId('branch')
    const defaultPreset = await validatedAgentPresetId(ctx, undefined)
    const ownerSessionId = topicSet.members.find((member) => member.kind === 'root')?.sessionId
      ?? topicSet.members[0]?.sessionId
    try {
      // Keep `origin: 'side'` so branches stay out of the native left sidebar
      // (§1.5), but NEVER set `parentSession` on a fresh root branch: DSH 0.4
      // cascades deletion from `parentSession` into `origin: 'side'` children.
      // Workspace ownership is passed directly to `attachBranchToWorkspace`.
      const handle = await createAgentWithSideOrigin(ctx, {
        sessionId: sessionId as never,
        meta: {
          cwd,
          origin: 'side' as const,
          ...(defaultPreset ? { agentPreset: defaultPreset } : {}),
        } as never,
        setup: compositionSetup(
          ctx,
          defaultPreset ? { presetId: defaultPreset } : {},
          { warn: (msg) => console.warn(msg) },
        ),
        agentOptions: { ...route.selection } as never,
      }, { warn: (msg) => console.warn(msg) }, 'branch')
      branchHandles.set(sessionId, { agent: handle.agent, dispose: () => handle.dispose() })
    } catch (error) {
      return { status: 'error', message: `创建分支失败：${String(error).slice(0, 200)}` }
    }
    const named = await ensureMemberTitle(deps.store, topicSetId, { sessionId, kind: 'root' }, topicSet.title, body)
    await applySessionTitle({ ctx, store: deps.store, logger: panelTitleLogger }, {
      sessionId,
      kind: 'branch',
      explicitTitle: named,
      source: 'panel',
    })
    try {
      // A fresh panel branch belongs to the Workspace that already accounts the
      // topic set's hub/root session; prefer that exact membership over a path guess.
      await attachBranchToWorkspace(ctx, sessionId, cwd, { warn: () => {}, info: () => {} }, ownerSessionId)
    } catch { /* best-effort */ }
  }
  try {
    const factory = await messageFactory()
    const message = factory({
      content: [{
        type: 'text',
        text: `[supermemory-panel-reply]\n话题集：${topicSet.title}\n用户回复：${body}\n\n`
          + '你是该话题集的工作分支：按用户回复继续执行并汇报结果。遇到分歧按最合理解释执行，不要停下来等确认；'
          + '需要用户裁决时用 memory_raise_question 上交中枢汇总（不要在本分支里直接向用户提问）。',
      }],
      source: { kind: 'user' },
    })
    const agent = branchHandles.get(sessionId)?.agent ?? ctx.agents.get(sessionId as never)
    if (!agent) return { status: 'error', message: '分支会话不在线，回复未送达。', id: sessionId }
    const memberRow = topicSet.members.find((row) => row.sessionId === sessionId)
    const memberOverride = memberRow?.model ? parseMemberModel(memberRow.model, memberRow.reasoningEffort) : undefined
    const guarded = ensureAgentModel(
      { ctx, store: deps.store },
      {
        agent,
        kind: 'branch',
        cwd,
        ...(topicSet.defaultModel ? { topicSetDefault: topicSet.defaultModel } : {}),
        ...(memberOverride ? { memberOverride } : {}),
      },
    )
    if (!guarded.ok) return { status: 'error', id: sessionId, message: guarded.message ?? noModelMessage('branch') }
    agent.followup(message as UserMessage)
    await touchTopicSet(deps.store, topicSetId)
    return { status: 'ok', message: '已送入话题集分支。', id: sessionId }
  } catch (error) {
    return { status: 'error', message: `回复失败：${String(error).slice(0, 200)}`, id: sessionId }
  }
}

function hubRecordOf(store: Store, sessionId: string): boolean | undefined {
  const hubs = store?.hubs as { get?: (key: string) => unknown } | undefined
  if (!hubs || typeof hubs.get !== 'function') return undefined
  try {
    return Boolean(hubs.get(sessionId))
  } catch {
    return undefined
  }
}

export function sessionBadge(deps: PanelServiceDeps, sessionId: string): SessionBadge {
  const pluginBranch = isPluginBranchId(sessionId)
  let bestFork: { topicSetId: string; title: string; status: string; lastActiveAt: number } | undefined
  let bestRoot: { topicSetId: string; title: string; lastActiveAt: number } | undefined
  let scanFailed = false
  try {
    for (const [topicSetId, topicSet] of deps.store.topicsets.entries()) {
      if (topicSet.status !== 'active') continue
      for (const member of topicSet.members) {
        if (member.sessionId !== sessionId) continue
        if (pluginBranch || member.kind === 'fork') {
          if (!bestFork || member.lastActiveAt > bestFork.lastActiveAt) {
            bestFork = { topicSetId, title: topicSet.title, status: member.status, lastActiveAt: member.lastActiveAt }
          }
        } else if (!bestRoot || member.lastActiveAt > bestRoot.lastActiveAt) {
          bestRoot = { topicSetId, title: topicSet.title, lastActiveAt: member.lastActiveAt }
        }
      }
    }
  } catch {
    scanFailed = true
  }
  if (bestFork) {
    return { kind: 'branch', topicSetId: bestFork.topicSetId, topicSetTitle: bestFork.title, status: bestFork.status }
  }
  if (bestRoot) {
    return { kind: 'hub-set', topicSetId: bestRoot.topicSetId, topicSetTitle: bestRoot.title }
  }
  if (isPluginBranchId(sessionId)) return { kind: 'none' }
  const record = hubRecordOf(deps.store, sessionId)
  if (record === undefined) return { kind: 'unknown' }
  if (record) return { kind: 'hub' }
  if (scanFailed) return { kind: 'unknown' }
  return { kind: 'none' }
}
