/**
 * Panel topic sets, hub/branch sessions, in-panel chat, title mutations, and
 * sidebar session badge RPC handlers.
 * @module supermemory/panel/sessions
 */
import type { Context } from '@deepseek-ai/cordis'
import type { UserMessage, createUserMessage as CreateUserMessage } from '@deepseek-ai/dsh-llm'
import { latestBranchMeta } from '../branch-meta.ts'
import { branchHandles, compositionSetup, parseMemberModel } from '../dispatch.ts'
import { loadHostModule } from '../host.ts'
import {
  BRANCH_CARD_EXCERPT_CHARS,
  hubsByBranch,
  latestTaskByBranch,
  listHubBranches as listHubBranchesStore,
  listWorkspaceBranches,
  taskExcerpt,
  type HubBranchView,
} from '../hub-branches.ts'
import { isLegacyHubTitle, isPluginBranchId, listHubSessions as listHubSessionsHost } from '../hub-sessions.ts'
import { listCollections } from '../memory-collections.ts'
import { currentVersionOf } from '../memory-versions.ts'
import type { ModelSelection } from '../model.ts'
import {
  agentCwdOf,
  ensureAgentModel,
  noModelMessage,
  resolveModelForSession,
  type EnsureAgentModelResult,
} from '../model-resolve.ts'
import { mergeTags, normalizeTags, tagsOfBody } from '../retrieval.ts'
import { recordHubSession, resolveRole } from '../role.ts'
import type { ToolMemory } from '../schema.ts'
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
import { fillTopicShapeOnCreate, noteTopicSetActivated } from '../topic-shape.ts'
import {
  addMember,
  createTopicSet as createTopicSetStore,
  getRouting,
  getTopicSet,
  listTopicSets as listTopicSetsStore,
  sameWorkspaceKey,
  setRouting,
  topicSetIdsOf,
  touchTopicSet,
  updateTopicSetSummary as updateTopicSetSummaryStore,
} from '../topicsets.ts'
import { attachBranchToWorkspace } from '../workspace.ts'
import {
  panelTitleLogger,
  type HubSessionRow,
  type HubState,
  type MemoryView,
  type MutationResult,
  type PanelServiceDeps,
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

const resumedChatHandles = new Map<string, { agent: { followup(message: UserMessage): unknown } }>()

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

function toolApplies(record: Pick<ToolMemory, 'workspaceKey' | 'entry'>, workspaceKey: string | undefined): boolean {
  if (!workspaceKey) return true
  if (record.workspaceKey) return record.workspaceKey === workspaceKey
  try {
    const spec = JSON.parse(record.entry) as { scope?: string }
    if (spec.scope) return workspaceKeyOf(spec.scope) === workspaceKey
  } catch { /* a broken definition counts as global */ }
  return true
}

export function topicSetViewOf(store: Store, id: string, topicSet: ReturnType<typeof getTopicSet>): TopicSetView {
  if (!topicSet) return { id, title: id, tags: [], summary: '', sessions: 0, live: 0, branches: [] }
  const hubCounts = hubsByBranch(store)
  const latestTasks = latestTaskByBranch(store)
  const branchMeta = latestBranchMeta(store)
  return {
    id,
    title: topicSet.title,
    tags: topicSet.keywords,
    summary: topicSet.summary,
    sessions: topicSet.members.length,
    live: topicSet.members.filter((member) => member.status === 'live').length,
    status: topicSet.status,
    branches: topicSet.members.map((m) => {
      const isBranch = m.kind === 'fork' || isPluginBranchId(m.sessionId)
      const hubCount = isBranch ? hubCounts.get(m.sessionId)?.length : undefined
      const meta = branchMeta.get(m.sessionId)
      return {
        sessionId: m.sessionId,
        kind: (isBranch ? 'fork' : 'root') as 'root' | 'fork',
        title: (isBranch ? meta?.title : '') || m.title,
        status: m.status,
        ...(m.model ? { model: m.model } : {}),
        ...(isBranch ? { topicSetId: id, topicSetTitle: topicSet.title } : {}),
        ...(hubCount ? { hubs: hubCount } : {}),
        ...(isBranch && latestTasks.get(m.sessionId)
          ? { task: taskExcerpt(latestTasks.get(m.sessionId)!, BRANCH_CARD_EXCERPT_CHARS) }
          : {}),
        ...(isBranch && meta && meta.tags.length > 0 ? { tags: [...meta.tags] } : {}),
      }
    }),
    ...(topicSet.defaultModel ? { model: `${topicSet.defaultModel.provider}/${topicSet.defaultModel.model}` } : {}),
  }
}

export function listTopicSets(deps: PanelServiceDeps, cwd: string): TopicSetView[] {
  const workspaceKey = workspaceKeyOf(cwd)
  return listTopicSetsStore(deps.store, workspaceKey).map(([id, topicSet]) => topicSetViewOf(deps.store, id, topicSet))
}

export async function activate(deps: PanelServiceDeps, sessionId: string, topicSetId: string): Promise<boolean> {
  const topicSet = deps.store.topicsets.get(topicSetId)
  if (!topicSet) return false
  if (topicSet.status !== 'active') return false
  const sessionWorkspace = deps.store.hubs?.get?.(sessionId)?.workspaceKey
  if (sessionWorkspace && !sameWorkspaceKey(topicSet.workspaceKey, sessionWorkspace)) return false
  await setRouting(deps.store, sessionId, { activeTopicSetId: topicSetId, driftCount: 0 })
  await touchTopicSet(deps.store, topicSetId)
  noteTopicSetActivated({ ctx: deps.ctx, store: deps.store, logger: { warn: (msg) => console.warn(msg) } }, topicSetId)
  return true
}

export function activeTopicSet(deps: PanelServiceDeps, sessionId: string): TopicSetView | undefined {
  const active = getRouting(deps.store, sessionId)?.activeTopicSetId
  if (!active) return undefined
  const topicSet = deps.store.topicsets.get(active)
  if (!topicSet) return undefined
  return topicSetViewOf(deps.store, active, topicSet)
}

export function hubState(deps: PanelServiceDeps, cwd: string, sessionId: string): HubState {
  const workspaceKey = workspaceKeyOf(cwd)
  const topicSets = listTopicSetsStore(deps.store, workspaceKey).map(([id, topicSet]) => topicSetViewOf(deps.store, id, topicSet))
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
  for (const [, record] of deps.store.toolMemory.entries()) {
    if (record.kind !== 'composite') continue
    if (!toolApplies(record, workspaceKey)) continue
    tools++
  }
  return {
    sessionId,
    workspaceKey,
    ...(getRouting(deps.store, sessionId)?.activeTopicSetId
      ? { activeTopicSetId: getRouting(deps.store, sessionId)!.activeTopicSetId }
      : {}),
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
  for (const [id, topicSet] of ordered) rows.push(topicSetViewOf(deps.store, id, topicSet))
  return rows
}

export function listAllBranches(deps: PanelServiceDeps, cwd: string, topicSetId?: string, limit = 100): HubBranchView[] {
  const workspaceKey = workspaceKeyOf(cwd)
  const setId = String(topicSetId ?? '').trim()
  const rows = listWorkspaceBranches(deps.store, workspaceKey, limit)
  return setId ? rows.filter((row) => row.topicSetId === setId) : rows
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
    try {
      const handle = await agents.resume({
        resumeSessionId: id,
        setup: compositionSetup(ctx, {}, { warn: (msg) => console.warn(msg) }),
      })
      resumedChatHandles.set(id, handle)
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

async function createSessionWithOptions(
  ctx: Context | undefined,
  cwd: string,
  options: SessionOptions,
): Promise<{ sessionId: string; handle: SessionHandle } | { error: string }> {
  if (!ctx) return { error: '宿主上下文不可用，无法创建会话。' }
  if (!cwd) return { error: '无法确定工作区。' }
  const sessionId = newId('session')
  const meta: Record<string, unknown> = { cwd }
  if (options.agentPreset) meta.agentPreset = options.agentPreset
  const agentOptions: Record<string, unknown> = {}
  if (options.model?.provider && options.model?.model) {
    agentOptions.provider = options.model.provider
    agentOptions.model = options.model.model
    if (options.model.reasoningEffort) agentOptions.reasoningEffort = options.model.reasoningEffort
  }
  let handle: SessionHandle
  try {
    handle = await ctx.agents.create({
      sessionId: sessionId as never,
      meta: meta as never,
      ...(Object.keys(agentOptions).length > 0 ? { agentOptions: agentOptions as never } : {}),
    }) as unknown as SessionHandle
  } catch (error) {
    return { error: `创建会话失败：${String(error).slice(0, 200)}` }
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
    { agent: handle?.agent, kind, workspaceKey, ...(selection ? { explicit: selection } : {}) },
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
      await attachBranchToWorkspace(ctx, sessionId, cwd, { warn: () => {}, info: () => {} })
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
      await attachBranchToWorkspace(deps.ctx, created.sessionId, cwd, { warn: () => {}, info: () => {} })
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
    try {
      const handle = await ctx.agents.resume({
        resumeSessionId: target.sessionId as never,
        ...(resumeRoute ? { agentOptions: { ...resumeRoute } } : {}),
      })
      branchHandles.set(target.sessionId, { agent: handle.agent, dispose: () => handle.dispose() })
      sessionId = target.sessionId
    } catch { /* fall through to a fresh branch */ }
  }
  if (!sessionId) {
    if (!route.selection) return { status: 'error', message: noModelMessage('branch', '创建分支会话') }
    sessionId = newId('branch')
    try {
      const handle = await ctx.agents.create({
        sessionId: sessionId as never,
        meta: { cwd },
        agentOptions: { ...route.selection },
      })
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
      await attachBranchToWorkspace(ctx, sessionId, cwd, { warn: () => {}, info: () => {} })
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
