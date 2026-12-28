/**
 * SuperMemory main panel shell (the `main` slot keyed by panel id 'supermemory').
 * Owns panel state, workspace coordination, host RPC orchestration, and the
 * Branches / Tools / Hub-Policy views; delegates pure tab renderers, modals,
 * primitives, types, and styles to `./panel/*`.
 * @module supermemory/client/panel-page
 */
import { createElement as h, useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import {
  subscribeHubReceipt,
  subscribePanelNav,
  takePendingHubReceipt,
  takePendingPanelNav,
  type HubSessionReceipt,
  type PanelNavTarget,
} from './open-dispatch.ts'
import { installCss } from './panel/styles.ts'
import {
  Button, EmptyState, branchAgo, branchStatusKey, capabilityDetail, clickableRowProps, fmtPct, fmtTime, kindLabel, splitTags, tagChips, titleBytes,
} from './panel/primitives.ts'
import { runSingleFlight } from './panel/mutation-lock.ts'
import { resolveSelectedWorkspaceKey, resolveWorkspaceSelection, workspaceIdentityOf } from './panel/row-helpers.ts'
import { renderHubTab } from './panel/hub-tab.ts'
import { renderSetsTab, renderTopicDetail } from './panel/sets-tab.ts'
import { renderBranchDetail } from './panel/branch-detail.ts'
import { mustSwitchModelOf } from './panel/failure-view.ts'
import {
  renderMemoriesTab, renderMemoryCollection, renderMemoryDetail, renderMemoryModal,
  type EditingMemoryDraft,
  type MemoryLayout,
} from './panel/memories-tab.ts'
import {
  renderChatView, renderModelDefaultsCard, renderSideRail, renderTitleModal,
} from './panel/chat-and-settings.ts'
import type {
  AgentPresetView,
  BranchDetailView,
  HubBranchView,
  HubCatalogGroup,
  HubCatalogItem,
  HubPolicyView,
  HubSessionView,
  HubState,
  MemoryCollectionView,
  MemoryDetailView,
  MemoryView,
  ModelCatalogView,
  ModelDefaultsView,
  ModelReasoningView,
  MutationResult,
  PanelPageProps,
  PermissionCatalogView,
  SessionChatView,
  SessionOptions,
  ToolView,
  TopicSetView,
} from './panel/types.ts'

export type {
  AgentPresetView,
  BranchDetailView,
  BranchDispatchSummary,
  BranchFailureDetail,
  BranchQuestionSummary,
  HubBranchView,
  HubCatalogGroup,
  HubCatalogItem,
  HubCatalogMeta,
  HubPolicyView,
  HubSessionView,
  HubState,
  MemoryCollectionView,
  MemoryDetailView,
  MemoryShape,
  MemoryVersionView,
  MemoryView,
  ModelCatalogView,
  ModelDefaultsView,
  ModelReasoningView,
  ModelSelectionView,
  MutationResult,
  PanelApi,
  PanelPageProps,
  PermissionCatalogView,
  PermissionPresetView,
  RunningBranchItem,
  RunningBranchesSnapshot,
  SessionBadge,
  SessionChatView,
  SessionMessageView,
  SessionOptions,
  SkillView,
  ToolView,
  TopicSetView,
} from './panel/types.ts'

type View =
  | { kind: 'hub'; id?: string }
  | { kind: 'sets' }
  | { kind: 'topic'; id: string }
  // R44 需求②: 全部分支会话（跨话题集）独立页签。
  | { kind: 'branches' }
  | { kind: 'branch-detail'; id: string; returnTo?: View }
  | { kind: 'memories' }
  // R30 需求②: 记忆两级页——集合内条目 / 单条记忆详情（含历史版本）。
  | { kind: 'memory-collection'; id: string }
  | { kind: 'memory-detail'; id: string }
  | { kind: 'tools' }
  // R36 需求② / R41 需求①a: 「设置」页签（默认模型 + 中枢权限，单一入口）。
  | { kind: 'settings' }
  | { kind: 'chat'; id: string; returnTo?: View }

/**
 * How many branch sessions the cross-topic-set list loads.
 *
 * R63: the list is a WINDOW, not the workspace total. The UI must say "loaded
 * N of the most recent N" instead of pretending the loaded rows are everything
 * (and it must not page in the whole ledger just to make a count honest).
 */
export const BRANCH_LIST_WINDOW = 100

/** The SuperMemory main panel page. */
export function SupermemoryPanelPage(props: PanelPageProps): ReactElement {
  installCss()
  const { t, api } = props
  const [view, setView] = useState<View>({ kind: 'hub' })
  // Navigation identity for the branch-detail view: a request/response pair is
  // only valid for the branch it was issued for. `viewRef` is read inside async
  // callbacks (state would be stale), and the sequence number invalidates any
  // in-flight response as soon as the user navigates away.
  const viewRef = useRef<View>({ kind: 'hub' })
  const branchDetailSeqRef = useRef(0)
  useEffect(() => { viewRef.current = view }, [view])
  const [hub, setHub] = useState<HubState | undefined>()
  const [memoryCollections, setMemoryCollections] = useState<MemoryCollectionView[]>([])
  const [collectionMemories, setCollectionMemories] = useState<MemoryView[]>([])
  const [memoryDetail, setMemoryDetail] = useState<MemoryDetailView | undefined>()
  const [hubPolicy, setHubPolicy] = useState<HubPolicyView | undefined>()
  const [hubPolicyDraft, setHubPolicyDraft] = useState<{ tools: string[]; prefixes: string[] } | undefined>()
  const [hubPolicyCustom, setHubPolicyCustom] = useState('')
  const [hubPolicyQuery, setHubPolicyQuery] = useState('')
  const [hubPolicyCollapsed, setHubPolicyCollapsed] = useState<string[]>([])
  const [modelDefaults, setModelDefaults] = useState<ModelDefaultsView | undefined>()
  const [hubModelDraft, setHubModelDraft] = useState('')
  const [branchModelDraft, setBranchModelDraft] = useState('')
  const [hubEffortDraft, setHubEffortDraft] = useState('')
  const [branchEffortDraft, setBranchEffortDraft] = useState('')
  const [hubReasoning, setHubReasoning] = useState<ModelReasoningView | undefined>()
  const [branchReasoning, setBranchReasoning] = useState<ModelReasoningView | undefined>()
  const [tools, setTools] = useState<ToolView[]>([])
  const [toolQuery, setToolQuery] = useState('')
  const [toolFilter, setToolFilter] = useState<'all' | 'capability' | 'knowledge' | 'retired'>('all')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const busyLockRef = useRef(false)
  const [error, setError] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const [query, setQuery] = useState('')
  const [memoryQuery, setMemoryQuery] = useState('')
  const [memoryLayout, setMemoryLayout] = useState<MemoryLayout>(() => {
    try {
      const saved = localStorage.getItem('sm-panel-mem-layout')
      if (saved === 'card' || saved === 'list' || saved === 'compact') return saved
    } catch { /* private mode */ }
    return 'card'
  })
  const [setsQuery, setSetsQuery] = useState('')
  const [reply, setReply] = useState('')
  const [summaryDraft, setSummaryDraft] = useState<string | undefined>()
  const [summaryTagsDraft, setSummaryTagsDraft] = useState<string[] | undefined>()
  const [editingMemory, setEditingMemory] = useState<EditingMemoryDraft | undefined>()
  const [titleEditor, setTitleEditor] = useState<{ sessionId: string; current: string; kind: 'hub' | 'branch' } | undefined>()
  const [titleDraft, setTitleDraft] = useState('')
  const [titleError, setTitleError] = useState('')
  const [titleBusy, setTitleBusy] = useState(false)
  const [editingTool, setEditingTool] = useState<{ id: string; title: string; tags: string[]; description: string; body: string } | undefined>()
  const [confirmDeleteTool, setConfirmDeleteTool] = useState<string | undefined>()
  const [expandedTool, setExpandedTool] = useState<string | undefined>()
  const [confirmDeleteMemory, setConfirmDeleteMemory] = useState<string | undefined>()
  const [expandedVersion, setExpandedVersion] = useState<string | undefined>()
  const [presets, setPresets] = useState<AgentPresetView[]>([])
  const [catalog, setCatalog] = useState<ModelCatalogView | undefined>()
  const [permissions, setPermissions] = useState<PermissionCatalogView | undefined>()
  const [workspacePath, setWorkspacePath] = useState('')
  // DSH 0.4+: Workspace identity is workspaceId, not its (possibly shared) path.
  const [workspaceId, setWorkspaceId] = useState('')
  const [launchPreset, setLaunchPreset] = useState('')
  const [launchModel, setLaunchModel] = useState('')
  const [launchPermission, setLaunchPermission] = useState('')
  const [launchSets, setLaunchSets] = useState<TopicSetView[]>([])
  const [launchSelected, setLaunchSelected] = useState<string[]>([])
  const [launchNewTitle, setLaunchNewTitle] = useState('')
  const [launching, setLaunching] = useState(false)
  const [composerText, setComposerText] = useState('')
  const [showNewSet, setShowNewSet] = useState(false)
  const [receipt, setReceipt] = useState<{ id: string; message: string; kind: 'hub' | 'sets' } | undefined>()
  const [hubs, setHubs] = useState<HubSessionView[]>([])
  const [hubBranches, setHubBranches] = useState<HubBranchView[]>([])
  const [chatBranches, setChatBranches] = useState<HubBranchView[]>([])
  const [allSets, setAllSets] = useState<TopicSetView[]>([])
  const [allBranches, setAllBranches] = useState<HubBranchView[]>([])
  const [branchFilter, setBranchFilter] = useState('')
  const [branchQuery, setBranchQuery] = useState('')
  const [branchDetail, setBranchDetail] = useState<BranchDetailView | undefined>()
  const [branchDetailLoading, setBranchDetailLoading] = useState(false)
  const [expandedDispatches, setExpandedDispatches] = useState<ReadonlySet<string>>(() => new Set())
  const [resumeModel, setResumeModel] = useState('')
  // Two-step ignore: the first click only opens the explanation for this branch.
  const [ignoreConfirm, setIgnoreConfirm] = useState<string | undefined>()
  const [createdSet, setCreatedSet] = useState<{ title: string; tags: string[] } | undefined>()
  const [chatData, setChatData] = useState<SessionChatView | undefined>()
  const [chatDraft, setChatDraft] = useState('')
  const [chatSending, setChatSending] = useState(false)
  const [chatError, setChatError] = useState<string | undefined>()

  const workspaces = props.useWorkspaces((state) => state.items)
  const sessionId = props.useSessions((state) => {
    for (const session of Object.values(state.byId)) {
      if ((session.retainedBy?.mainView ?? 0) > 0) return session.id
    }
    return ''
  })
  const sessionCwd = props.useSessions((state) => {
    for (const session of Object.values(state.byId)) {
      if ((session.retainedBy?.mainView ?? 0) > 0) {
        return String((session as { header?: { cwd?: string } }).header?.cwd ?? '')
      }
    }
    return ''
  })
  const selectedWorkspace = useMemo(
    () => workspaces.find((workspace) => workspaceIdentityOf(workspace) === workspaceId),
    [workspaces, workspaceId],
  )
  const cwd = useMemo(
    () => selectedWorkspace?.path || workspacePath || sessionCwd || workspaces[0]?.path || '',
    [selectedWorkspace, workspacePath, sessionCwd, workspaces],
  )
  const launchWorkspaceId = workspaceId || (selectedWorkspace ? workspaceIdentityOf(selectedWorkspace) : '')

  useEffect(() => {
    if (workspaceId) {
      const current = workspaces.find((workspace) => workspaceIdentityOf(workspace) === workspaceId)
      if (current) {
        if (current.path !== workspacePath) setWorkspacePath(current.path)
        return
      }
    }
    if (workspacePath) {
      const current = workspaces.find((workspace) => workspace.path === workspacePath)
      if (current) {
        const id = workspaceIdentityOf(current)
        if (id !== workspaceId) setWorkspaceId(id)
        return
      }
      if (workspaces.length === 0) return
    }
    let rememberedId = ''
    let rememberedPath = ''
    try {
      rememberedId = localStorage.getItem('sm-panel-ws-id') || ''
      rememberedPath = localStorage.getItem('sm-panel-ws') || ''
    } catch { /* private mode */ }
    const next = resolveWorkspaceSelection(workspaces, {
      sessionId,
      sessionCwd,
      rememberedId,
      rememberedPath,
    })
    if (next.workspaceId !== workspaceId) setWorkspaceId(next.workspaceId)
    if (next.path && next.path !== workspacePath) setWorkspacePath(next.path)
  }, [sessionId, sessionCwd, workspaceId, workspacePath, workspaces])

  const [lastSessionId, setLastSessionId] = useState('')
  useEffect(() => {
    if (!sessionId || sessionId === lastSessionId) return
    if (workspaces.length === 0) return
    const owner = workspaces.find((workspace) =>
      Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId))
    if (owner) {
      setWorkspaceId(workspaceIdentityOf(owner))
      setWorkspacePath(owner.path)
    } else if (sessionCwd) {
      setWorkspaceId('')
      setWorkspacePath(sessionCwd)
    }
    setLastSessionId(sessionId)
  }, [sessionId, sessionCwd, workspaces, lastSessionId])

  const changeWorkspace = useCallback((identity: string): void => {
    const item = workspaces.find((workspace) => workspaceIdentityOf(workspace) === identity)
      ?? workspaces.find((workspace) => workspace.path === identity)
    const nextPath = item?.path ?? identity
    const nextId = item ? workspaceIdentityOf(item) : ''
    if (!nextPath || (nextPath === workspacePath && nextId === workspaceId)) return
    setWorkspaceId(nextId)
    setWorkspacePath(nextPath)
    try {
      localStorage.setItem('sm-panel-ws', nextPath)
      if (nextId) localStorage.setItem('sm-panel-ws-id', nextId)
    } catch { /* private mode */ }
    setHub(undefined)
    setHubs([])
    setHubBranches([])
    setChatBranches([])
    setAllSets([])
    setAllBranches([])
    setBranchFilter('')
    setBranchQuery('')
    setSetsQuery('')
    setMemoryQuery('')
    setQuery('')
    setToolQuery('')
    setToolFilter('all')
    setLaunchSelected([])
    setLaunchSets([])
    setReceipt(undefined)
    setCreatedSet(undefined)
    setTools([])
    setEditingTool(undefined)
    setConfirmDeleteTool(undefined)
    setExpandedTool(undefined)
    setMemoryCollections([])
    setCollectionMemories([])
    setMemoryDetail(undefined)
    setEditingMemory(undefined)
    setConfirmDeleteMemory(undefined)
    setExpandedVersion(undefined)
    setHubPolicy(undefined)
    setHubPolicyDraft(undefined)
    setHubPolicyCustom('')
    setHubPolicyQuery('')
    setModelDefaults(undefined)
    setHubModelDraft('')
    setBranchModelDraft('')
    setHubEffortDraft('')
    setBranchEffortDraft('')
    setHubReasoning(undefined)
    setBranchReasoning(undefined)
    setNotice(undefined)
    setError(undefined)
    setChatData(undefined)
    setChatDraft('')
    setChatError(undefined)
    setBranchDetail(undefined)
    setResumeModel('')
    setView({ kind: 'hub' })
  }, [workspaceId, workspacePath, workspaces])

  const changeMemoryLayout = useCallback((next: MemoryLayout): void => {
    setMemoryLayout(next)
    try {
      localStorage.setItem('sm-panel-mem-layout', next)
    } catch { /* private mode */ }
  }, [])

  const switchView = useCallback((next: View): void => {
    setError(undefined)
    setNotice(undefined)
    setConfirmDeleteTool(undefined)
    setConfirmDeleteMemory(undefined)
    setEditingTool(undefined)
    // Never carry an armed ignore confirmation across views.
    setIgnoreConfirm(undefined)
    if (next.kind === 'memory-collection') setQuery('')
    // A branch-detail view is valid only for its own branch. Entering a detail
    // always starts from a loading frame (never the previous branch's data), and
    // leaving it drops the loaded detail so it cannot be operated on later.
    const nextBranchId = next.kind === 'branch-detail' ? next.id : ''
    branchDetailSeqRef.current += 1
    setBranchDetail(undefined)
    setBranchDetailLoading(nextBranchId !== '')
    if (nextBranchId === '') setResumeModel('')
    viewRef.current = next
    setView(next)
  }, [])

  const refreshLaunchSets = useCallback(async () => {
    if (!cwd) return
    try {
      const rows = await api.loadTopicSets(cwd)
      setLaunchSets(rows)
      setLaunchSelected((current) => current.filter((id) => rows.some((row) => row.id === id)))
    } catch {
      setLaunchSets([])
    }
  }, [api, cwd])

  const refreshBranches = useCallback(async () => {
    if (!cwd) return
    try {
      const [branchRows, setRows] = await Promise.all([
        // Explicit window: the stats line reports what was actually loaded.
        api.listAllBranches(cwd, undefined, BRANCH_LIST_WINDOW)
          .then((rows) => rows, () => [] as HubBranchView[]),
        api.listAllTopicSets(cwd).then((rows) => rows, () => [] as TopicSetView[]),
      ])
      setAllBranches(branchRows)
      setAllSets(setRows)
    } catch (loadError) {
      setError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    }
  }, [api, cwd, t])

  const refreshCatalogs = useCallback(async () => {
    const [presetRows, catalogView, permissionView] = await Promise.all([
      api.listAgentPresets().catch(() => undefined),
      api.listModelCatalog().catch(() => undefined),
      api.listPermissions().catch(() => undefined),
    ])
    if (presetRows) setPresets(presetRows)
    if (catalogView) setCatalog(catalogView)
    if (permissionView) setPermissions(permissionView)
  }, [api])

  const activeHubId = (view.kind === 'hub' && view.id) ? view.id : sessionId

  const refreshHub = useCallback(async () => {
    if (!cwd) return
    setLoading(true)
    setError(undefined)
    try {
      const [state, hubRows, branchRows, setRows, allBranchRows] = await Promise.all([
        api.loadHub(cwd, activeHubId),
        api.listHubSessions(cwd).then((rows) => rows, () => [] as HubSessionView[]),
        activeHubId
          ? api.listHubBranches(cwd, activeHubId).then((rows) => rows, () => [] as HubBranchView[])
          : Promise.resolve([] as HubBranchView[]),
        api.listAllTopicSets(cwd).then((rows) => rows, () => [] as TopicSetView[]),
        api.listAllBranches(cwd, undefined, BRANCH_LIST_WINDOW)
          .then((rows) => rows, () => [] as HubBranchView[]),
      ])
      setHub(state)
      setHubs(hubRows)
      setHubBranches(branchRows)
      setAllSets(setRows)
      setAllBranches(allBranchRows)
      api.invalidateBadges()
    } catch (loadError) {
      setError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    } finally {
      setLoading(false)
    }
  }, [api, cwd, activeHubId, t])

  const refreshBranchDetail = useCallback(async (branchSessionId: string) => {
    if (!cwd || !branchSessionId) return
    // Entry guard: only the branch the user is actually looking at may start a
    // request or take a sequence number. A stale RPC callback (title rename /
    // repair / reset or ignore / resume issued while view A was mounted) must not
    // bump the sequence here: doing so would cancel the request the CURRENT view
    // (C) already started, and C would then settle on an empty "not found" frame.
    // switchView() owns the loading frame for navigation, so a stale call must
    // not touch loading either — it simply returns.
    const target = viewRef.current
    if (target.kind !== 'branch-detail' || target.id !== branchSessionId) return
    const seq = ++branchDetailSeqRef.current
    setBranchDetailLoading(true)
    try {
      const detail = await api.getBranchDetail(cwd, branchSessionId)
      // A late response is only applied when it still belongs to the branch the
      // user is looking at: navigating away bumps the sequence, and a host reply
      // for another branch id is dropped rather than rendered under this title.
      if (seq !== branchDetailSeqRef.current) return
      const current = viewRef.current
      if (current.kind !== 'branch-detail' || current.id !== branchSessionId) return
      if (detail && detail.branchSessionId !== branchSessionId) return
      setBranchDetail(detail)
      // The failure card's resume model picker reads the runtime catalog, so a
      // detail refresh also refreshes it: an empty catalog can then be retried
      // from the card without leaving the branch view.
      void refreshCatalogs()
    } catch (loadError) {
      if (seq !== branchDetailSeqRef.current) return
      setError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    } finally {
      if (seq === branchDetailSeqRef.current) setBranchDetailLoading(false)
    }
  }, [api, cwd, t, refreshCatalogs])

  const refreshMemoryCollections = useCallback(async () => {
    if (!cwd) return
    try {
      setMemoryCollections(await api.listMemoryCollections(cwd))
    } catch (loadError) {
      setError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    }
  }, [api, cwd, t])

  const refreshCollectionMemories = useCallback(async (collectionId: string) => {
    if (!cwd) return
    try {
      setCollectionMemories(await api.listMemoriesByCollection(cwd, collectionId, query.trim() || undefined))
    } catch (loadError) {
      setError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    }
  }, [api, cwd, query, t])

  const refreshMemoryDetail = useCallback(async (id: string) => {
    if (!cwd) return
    try {
      setMemoryDetail(await api.getMemoryDetail(cwd, id))
    } catch (loadError) {
      setError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    }
  }, [api, cwd, t])

  const loadModelReasoning = useCallback(async (
    value: string,
    setter: (view: ModelReasoningView | undefined) => void,
  ) => {
    const slash = value.indexOf('/')
    if (slash <= 0) { setter(undefined); return }
    try {
      setter(await api.getModelReasoning(value.slice(0, slash), value.slice(slash + 1)))
    } catch {
      setter(undefined)
    }
  }, [api])

  const refreshModelDefaults = useCallback(async () => {
    if (!cwd) return
    try {
      const next = await api.getModelDefaults(cwd)
      setModelDefaults(next)
      const hubValue = next.hub ? `${next.hub.provider}/${next.hub.model}` : ''
      const branchValue = next.branch ? `${next.branch.provider}/${next.branch.model}` : ''
      setHubModelDraft(hubValue)
      setBranchModelDraft(branchValue)
      setHubEffortDraft(next.hub?.reasoningEffort ?? '')
      setBranchEffortDraft(next.branch?.reasoningEffort ?? '')
      void loadModelReasoning(hubValue, setHubReasoning)
      void loadModelReasoning(branchValue, setBranchReasoning)
    } catch (loadError) {
      setError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    }
  }, [api, cwd, t, loadModelReasoning])

  const refreshHubPolicy = useCallback(async () => {
    if (!cwd) return
    try {
      const next = await api.getHubPolicy(cwd)
      setHubPolicy(next)
      setHubPolicyDraft({ tools: [...next.tools], prefixes: [...next.prefixes] })
      setHubPolicyCustom('')
    } catch (loadError) {
      setError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    }
  }, [api, cwd, t])

  const refreshHubPolicyCatalog = useCallback(async (showNotice = false) => {
    if (!cwd) return
    try {
      const next = await api.getHubPolicy(cwd)
      setHubPolicy(next)
      setHubPolicyDraft((draft) => draft ?? { tools: [...next.tools], prefixes: [...next.prefixes] })
      if (showNotice) setNotice(t('hubPolicy.refreshed'))
    } catch (loadError) {
      setError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    }
  }, [api, cwd, t])

  const refreshMemoryViews = useCallback(async (): Promise<void> => {
    const tasks: Array<Promise<unknown>> = [refreshHub(), refreshMemoryCollections()]
    if (view.kind === 'memory-collection') tasks.push(refreshCollectionMemories(view.id))
    else if (view.kind === 'memory-detail') tasks.push(refreshMemoryDetail(view.id))
    await Promise.all(tasks)
  }, [view, refreshCollectionMemories, refreshMemoryDetail, refreshMemoryCollections, refreshHub])

  const openMemoryDetail = useCallback((id: string): void => {
    setExpandedVersion(undefined)
    setMemoryDetail(undefined)
    switchView({ kind: 'memory-detail', id })
  }, [switchView])

  const backFromMemoryDetail = useCallback((): void => {
    setExpandedVersion(undefined)
    switchView({ kind: 'memory-collection', id: memoryDetail?.view.collectionId ?? '' })
  }, [memoryDetail, switchView])

  const refreshTools = useCallback(async () => {
    if (!cwd) return
    try {
      setTools(await api.listTools(cwd))
    } catch (loadError) {
      setError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    }
  }, [api, cwd, t])

  const refreshCurrentView = useCallback(async (quiet = false): Promise<void> => {
    if (!cwd) return
    const tasks: Array<Promise<unknown>> = [refreshHub()]
    if (view.kind === 'hub' || view.kind === 'sets' || view.kind === 'topic') {
      tasks.push(refreshLaunchSets(), refreshTools())
    } else if (view.kind === 'branches') {
      tasks.push(refreshBranches())
    } else if (view.kind === 'branch-detail') {
      tasks.push(refreshBranchDetail(view.id))
    } else if (view.kind === 'memories') {
      tasks.push(refreshMemoryCollections())
    } else if (view.kind === 'memory-collection') {
      tasks.push(refreshCollectionMemories(view.id), refreshMemoryCollections())
    } else if (view.kind === 'memory-detail') {
      tasks.push(refreshMemoryDetail(view.id))
    } else if (view.kind === 'tools') {
      tasks.push(refreshTools())
    } else if (view.kind === 'settings') {
      tasks.push(quiet ? refreshHubPolicyCatalog(false) : refreshHubPolicy())
      if (!quiet) tasks.push(refreshModelDefaults(), refreshCatalogs())
    }
    await Promise.all(tasks)
  }, [
    cwd, view, refreshHub, refreshLaunchSets, refreshTools, refreshBranches, refreshBranchDetail,
    refreshMemoryCollections, refreshCollectionMemories, refreshMemoryDetail,
    refreshHubPolicy, refreshHubPolicyCatalog, refreshModelDefaults, refreshCatalogs,
  ])

  // R63: the per-view effect below is the single refresh driver. The old
  // mount-time refreshHub+refreshTools effect (and a separate refreshLaunchSets
  // effect) ran on the same first frame as it, loading the same data twice.
  useEffect(() => {
    if (view.kind === 'hub') {
      void refreshHub()
      void refreshLaunchSets()
      void refreshTools()
    } else if (view.kind === 'sets' || view.kind === 'topic') {
      void refreshHub()
      void refreshLaunchSets()
    } else if (view.kind === 'branches') {
      void refreshBranches()
    } else if (view.kind === 'branch-detail') {
      void refreshBranchDetail(view.id)
    } else if (view.kind === 'memories') {
      void refreshMemoryCollections()
    } else if (view.kind === 'memory-collection') {
      void refreshCollectionMemories(view.id)
    } else if (view.kind === 'memory-detail') {
      void refreshMemoryDetail(view.id)
    } else if (view.kind === 'tools') {
      void refreshTools()
      void refreshHub()
    } else if (view.kind === 'settings') {
      void refreshHubPolicy()
      void refreshModelDefaults()
      void refreshCatalogs()
    }
  }, [
    view, refreshHub, refreshLaunchSets, refreshBranches, refreshBranchDetail,
    refreshMemoryCollections, refreshCollectionMemories, refreshMemoryDetail,
    refreshTools, refreshHubPolicy, refreshModelDefaults, refreshCatalogs,
  ])

  // Auto-refresh the active tab when returning to the panel window after chatting.
  const lastFocusRefreshRef = useRef(0)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const trigger = (): void => {
      if (document.hidden) return
      const now = Date.now()
      if (now - lastFocusRefreshRef.current < 2500) return
      lastFocusRefreshRef.current = now
      void refreshCurrentView(true)
    }
    window.addEventListener('focus', trigger)
    document.addEventListener('visibilitychange', trigger)
    return () => {
      window.removeEventListener('focus', trigger)
      document.removeEventListener('visibilitychange', trigger)
    }
  }, [refreshCurrentView])

  useEffect(() => {
    const show = (incoming: HubSessionReceipt): void => {
      setView({ kind: 'hub' })
      setReceipt(incoming)
      void refreshHub()
    }
    const unsubscribe = subscribeHubReceipt(show)
    const pending = takePendingHubReceipt()
    if (pending) show(pending)
    return unsubscribe
  }, [refreshHub])

  useEffect(() => {
    const navigate = (target: PanelNavTarget): void => {
      setView({ kind: target })
    }
    const unsubscribe = subscribePanelNav(navigate)
    const pendingTarget = takePendingPanelNav()
    if (pendingTarget) navigate(pendingTarget)
    return unsubscribe
  }, [])

  const loadChat = useCallback(async (id: string): Promise<void> => {
    try {
      const [data, branches] = await Promise.all([
        api.readSessionMessages(id, 80),
        cwd ? api.listHubBranches(cwd, id).then((rows) => rows, () => [] as HubBranchView[]) : Promise.resolve([] as HubBranchView[]),
      ])
      setChatData(data)
      setChatBranches(branches)
      setChatError(undefined)
    } catch (loadError) {
      setChatError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    }
  }, [api, cwd, t])

  const openChat = useCallback((id: string, returnTo?: View): void => {
    setChatData(undefined)
    setChatDraft('')
    setChatError(undefined)
    // Route through switchView so opening a chat also drops the previous
    // branch's loaded detail (returning later must reload, never reuse it).
    switchView({ kind: 'chat', id, ...(returnTo ? { returnTo } : {}) })
  }, [switchView])

  const toggleDispatch = useCallback((dispatchId: string): void => {
    setExpandedDispatches((prev) => {
      const next = new Set(prev)
      if (next.has(dispatchId)) next.delete(dispatchId)
      else next.add(dispatchId)
      return next
    })
  }, [])

  const openBranchDetail = useCallback((id: string, returnTo?: View): void => {
    setBranchDetail(undefined)
    // Mark the first frame as loading: without this the renderer sees
    // `detail === undefined && !loading` for one frame and flashes 「未找到」.
    setBranchDetailLoading(true)
    setExpandedDispatches(new Set())
    setResumeModel('')
    setIgnoreConfirm(undefined)
    switchView({ kind: 'branch-detail', id, ...(returnTo ? { returnTo } : {}) })
  }, [switchView])

  const selectHub = useCallback((id: string): void => {
    switchView({ kind: 'hub', id })
  }, [switchView])

  useEffect(() => {
    if (view.kind !== 'chat') return
    const id = view.id
    void loadChat(id)
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) void loadChat(id)
    }, 2500)
    return () => clearInterval(timer)
  }, [loadChat, view])

  const sendChat = async (id: string): Promise<void> => {
    const text = chatDraft.trim()
    if (!text) return
    setChatSending(true)
    setChatError(undefined)
    try {
      const result = await api.sendSessionMessage(id, text)
      if (result.status === 'ok') {
        setChatDraft('')
        await loadChat(id)
      } else {
        setChatError(result.message)
      }
    } catch (sendError) {
      setChatError(`${t('error.generic')}: ${String(sendError instanceof Error ? sendError.message : sendError)}`)
    } finally {
      setChatSending(false)
    }
  }

  // ---- R59 Phase 1b-2: session-title actions --------------------------------
  const openTitleEditor = (targetSessionId: string, current: string, kind: 'hub' | 'branch'): void => {
    setTitleEditor({ sessionId: targetSessionId, current, kind })
    setTitleDraft(current)
    setTitleError('')
  }
  const refreshAfterTitle = (): void => {
    void refreshHub()
    if (view.kind === 'chat') void loadChat(view.id)
    if (view.kind === 'branch-detail') void refreshBranchDetail(view.id)
  }
  const saveTitle = async (): Promise<void> => {
    if (!titleEditor) return
    const value = titleDraft.trim()
    const bytes = titleBytes(value)
    if (!value) { setTitleError(t('title.empty')); return }
    if (bytes > 80) { setTitleError(t('title.bytes.over', { bytes })); return }
    setTitleBusy(true)
    setTitleError('')
    try {
      const result = await api.renameSessionTitle(cwd, titleEditor.sessionId, value)
      if (result.status !== 'ok') { setTitleError(result.message); return }
      setNotice(result.message)
      setTitleEditor(undefined)
      refreshAfterTitle()
    } catch (actionError) {
      setTitleError(t('title.failed', { message: String(actionError instanceof Error ? actionError.message : actionError) }))
    } finally {
      setTitleBusy(false)
    }
  }
  const resetTitle = async (targetSessionId: string): Promise<void> => {
    const confirmed = typeof window === 'undefined' || typeof window.confirm !== 'function'
      || window.confirm(t('title.reset.confirm'))
    if (!confirmed) return
    setNotice(undefined)
    setError(undefined)
    try {
      const result = await api.resetSessionTitle(cwd, targetSessionId)
      if (result.status === 'ok') { setNotice(result.message); refreshAfterTitle() }
      else setError(result.message)
    } catch (actionError) {
      setError(t('title.failed', { message: String(actionError instanceof Error ? actionError.message : actionError) }))
    }
  }
  const repairTitle = async (targetSessionId: string): Promise<void> => {
    setNotice(undefined)
    setError(undefined)
    try {
      const result = await api.repairSessionTitle(cwd, targetSessionId)
      if (result.status === 'ok') { setNotice(result.message); if (!result.needsOpen) refreshAfterTitle() }
      else setError(result.message)
    } catch (actionError) {
      setError(t('title.failed', { message: String(actionError instanceof Error ? actionError.message : actionError) }))
    }
  }

  useEffect(() => {
    void refreshCatalogs()
  }, [refreshCatalogs])

  // refreshLaunchSets no longer has its own mount effect: the hub/sets/topic
  // branch of the per-view effect above already loads it (and does so again on
  // every view switch, which is the context it belongs to).
  const launchCwd = cwd

  const launchCreateSet = async (): Promise<void> => {
    const title = launchNewTitle.trim()
    if (!title || !launchCwd) return
    setError(undefined)
    try {
      const created = await api.createTopicSet(launchCwd, title)
      if (created.status !== 'ok' || !created.id) { setError(created.message); return }
      const id = created.id
      setLaunchNewTitle('')
      const rows = await api.loadTopicSets(launchCwd)
      setLaunchSets(rows)
      setLaunchSelected((current) => (current.includes(id) ? current : [...current, id]))
      const createdRow = rows.find((row) => row.id === id)
      setCreatedSet(createdRow
        ? { title: createdRow.title, tags: createdRow.tags }
        : { title: created.message, tags: [] })
      void refreshHub()
    } catch (createError) {
      setError(`${t('error.generic')}: ${String(createError instanceof Error ? createError.message : createError)}`)
    }
  }

  const createHubNow = useCallback(async (): Promise<void> => {
    if (!launchCwd) { setError(t('launch.needWorkspace')); return }
    setLaunching(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const result = await api.createHubSession(launchCwd, launchWorkspaceId ? { workspaceId: launchWorkspaceId } : {}, '')
      if (result.status === 'ok' && result.id) {
        setView({ kind: 'hub' })
        setReceipt({ id: result.id, message: result.message, kind: 'hub' })
        setComposerText('')
        void refreshHub()
      } else {
        setError(result.message)
      }
    } catch (createError) {
      setError(`${t('error.generic')}: ${String(createError instanceof Error ? createError.message : createError)}`)
    } finally {
      setLaunching(false)
    }
  }, [api, launchCwd, launchWorkspaceId, refreshHub, t])

  const startLaunch = async (mode: 'chat' | 'bare' = 'chat'): Promise<void> => {
    if (!launchCwd) { setError(t('launch.needWorkspace')); return }
    const text = composerText.trim()
    if (mode === 'chat' && !text) return
    setLaunching(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const options: SessionOptions = launchWorkspaceId ? { workspaceId: launchWorkspaceId } : {}
      if (launchPreset) options.agentPreset = launchPreset
      if (launchModel) {
        const slash = launchModel.indexOf('/')
        if (slash > 0) options.model = { provider: launchModel.slice(0, slash), model: launchModel.slice(slash + 1) }
      }
      if (launchPermission) options.permission = launchPermission
      const ids = launchSelected
      const opening = mode === 'chat' ? text : ''
      const result = ids.length > 0
        ? await api.createTopicSetSession(launchCwd, ids, options, opening)
        : await api.createHubSession(launchCwd, options, opening)
      if (result.status === 'ok' && result.id) {
        setComposerText('')
        setReceipt({ id: result.id, message: result.message, kind: ids.length > 0 ? 'sets' : 'hub' })
        void refreshHub()
      } else {
        setError(result.message)
      }
    } catch (launchError) {
      setError(`${t('error.generic')}: ${String(launchError instanceof Error ? launchError.message : launchError)}`)
    } finally {
      setLaunching(false)
    }
  }

  const filteredBranchRows = useMemo(() => {
    const needle = branchQuery.trim().toLowerCase()
    return allBranches.filter((row) => {
      if (branchFilter && row.topicSetId !== branchFilter) return false
      if (!needle) return true
      const haystack = [
        row.title, row.branchSessionId, row.topicSetTitle ?? '',
        ...(row.tags ?? []),
      ].join(' ').toLowerCase()
      return haystack.includes(needle)
    })
  }, [allBranches, branchFilter, branchQuery])

  const filteredSets = useMemo(() => {
    const needle = setsQuery.trim().toLowerCase()
    const rows = hub?.topicSets ?? []
    if (!needle) return rows
    const inIndex = (topicSet: TopicSetView): boolean =>
      topicSet.title.toLowerCase().includes(needle)
      || topicSet.tags.some((tag) => tag.toLowerCase().includes(needle))
    return [
      ...rows.filter(inIndex),
      ...rows.filter((topicSet) => !inIndex(topicSet) && topicSet.summary.toLowerCase().includes(needle)),
    ]
  }, [hub, setsQuery])

  const filteredCollections = useMemo(() => {
    const needle = memoryQuery.trim().toLowerCase()
    if (!needle) return memoryCollections
    return memoryCollections.filter((collection) =>
      collection.title.toLowerCase().includes(needle)
      || collection.tags.some((tag) => tag.toLowerCase().includes(needle)))
  }, [memoryCollections, memoryQuery])

  const currentTopicSet = view.kind === 'topic'
    ? hub?.topicSets.find((topicSet) => topicSet.id === view.id)
    : undefined

  const currentCollection = view.kind === 'memory-collection'
    ? memoryCollections.find((collection) => collection.id === view.id)
    : undefined

  const run = async (
    action: () => Promise<MutationResult | boolean>,
    after?: () => void | Promise<void>,
  ): Promise<void> => {
    await runSingleFlight(busyLockRef, async () => {
      setBusy(true)
      setNotice(undefined)
      setError(undefined)
      try {
        const result = await action()
        if (result === true) {
          setNotice(t('ok.saved'))
          await after?.()
          return
        }
        if (result && result.status === 'ok') {
          setNotice(result.message)
          api.invalidateBadges()
          await after?.()
        } else if (result) {
          setError(result.message)
        }
      } catch (actionError) {
        setError(`${t('error.generic')}: ${String(actionError instanceof Error ? actionError.message : actionError)}`)
      } finally {
        setBusy(false)
      }
    })
  }

  const tabActive = (kind: View['kind']): boolean => {
    if (view.kind === kind) return true
    if (kind === 'hub') return view.kind === 'chat' && view.returnTo?.kind !== 'branch-detail'
    if (kind === 'sets') return view.kind === 'topic'
    if (kind === 'branches') return view.kind === 'branch-detail' || (view.kind === 'chat' && view.returnTo?.kind === 'branch-detail')
    if (kind === 'memories') return view.kind === 'memory-collection' || view.kind === 'memory-detail'
    return false
  }

  const tabProps = (kind: View['kind']) => ({
    'data-active': String(tabActive(kind)),
    className: 'sm-tab',
    onClick: () => switchView(
      kind === 'hub' ? { kind: 'hub' }
        : kind === 'sets' ? { kind: 'sets' }
          : kind === 'branches' ? { kind: 'branches' }
            : kind === 'memories' ? { kind: 'memories' }
              : kind === 'settings' ? { kind: 'settings' }
                : { kind: 'tools' },
    ),
  })

  // Two-step ignore: the first click only opens a scoped explanation, the second
  // (confirm) runs the mutation. The result message is surfaced by run() in the
  // panel notice banner, so what the user sees is the host's real outcome.
  const requestIgnoreFailure = useCallback((branchSessionId: string): void => {
    setIgnoreConfirm(branchSessionId)
    setNotice(undefined)
    setError(undefined)
  }, [])
  const cancelIgnoreFailure = useCallback((): void => { setIgnoreConfirm(undefined) }, [])
  const ignoreBranchFailureAction = (branchSessionId: string): void => {
    setIgnoreConfirm(undefined)
    void run(
      async () => api.ignoreBranchFailure(cwd, branchSessionId),
      async () => {
        const tasks: Array<Promise<unknown>> = [refreshBranches(), refreshHub()]
        if (view.kind === 'branch-detail' && view.id === branchSessionId) {
          tasks.push(refreshBranchDetail(branchSessionId))
        }
        await Promise.all(tasks)
      },
    )
  }

  const wsOptions: Array<{ key: string; path: string; label: string }> = workspaces.map((workspace) => ({
    key: workspaceIdentityOf(workspace),
    path: workspace.path,
    label: workspace.title || workspace.path,
  }))
  if (cwd && !wsOptions.some((option) => option.path === cwd)) wsOptions.unshift({ key: cwd, path: cwd, label: cwd })
  const selectedWorkspaceKey = resolveSelectedWorkspaceKey(wsOptions, workspaceId, cwd)

  const currentHubRow = activeHubId ? hubs.find((row) => row.sessionId === activeHubId) : undefined
  const hubView: ReactNode = renderHubTab({
    t,
    sessionId: activeHubId,
    isSelectedFromRail: view.kind === 'hub' && Boolean(view.id && view.id !== sessionId),
    workspaces,
    launchCwd,
    launchWorkspaceKey: selectedWorkspaceKey,
    changeWorkspace,
    presets,
    catalog,
    permissions,
    launchPreset,
    setLaunchPreset,
    launchModel,
    setLaunchModel,
    launchPermission,
    setLaunchPermission,
    launchSets,
    launchSelected,
    toggleLaunchSet: (id) => setLaunchSelected((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]),
    showNewSet,
    toggleShowNewSet: () => setShowNewSet((value) => !value),
    launchNewTitle,
    setLaunchNewTitle,
    onLaunchCreateSet: () => { void launchCreateSet() },
    createdSet,
    composerText,
    setComposerText,
    launching,
    onStartLaunch: (mode) => { void startLaunch(mode) },
    receipt,
    onOpenSession: (id) => api.openSession(id),
    onDismissReceipt: () => setReceipt(undefined),
    hubBranches,
    onOpenBranch: (id) => openBranchDetail(id, view),
    onBrowseHubChat: (id) => openChat(id, view),
    currentHubRow,
    onRefreshHub: () => { void refreshHub() },
    onOpenTitleEditor: openTitleEditor,
    onResetTitle: (id) => { void resetTitle(id) },
    onRepairTitle: (id) => { void repairTitle(id) },
    busy,
    ignoreConfirmId: ignoreConfirm,
    onIgnoreRequest: requestIgnoreFailure,
    onIgnoreCancel: cancelIgnoreFailure,
    onIgnoreBranchFailure: ignoreBranchFailureAction,
  })

  // R44 需求②: 「分支会话」页签——全部分支（跨话题集）。
  const branchesView: ReactNode = [
    h('div', { key: 'filters', className: 'sm-toolbar' },
      h('label', { key: 'set', className: 'sm-opt' },
        h('span', { key: 'text', className: 'sm-opt-label' }, t('hub.allBranches.filter')),
        h('select', {
          key: 'select', className: 'sm-opt-select', value: branchFilter,
          onChange: (event: { target: { value: string } }) => setBranchFilter(event.target.value),
        },
          h('option', { key: 'all', value: '' }, t('hub.allBranches.allSets')),
          allSets.map((topicSet) =>
            h('option', { key: topicSet.id, value: topicSet.id }, topicSet.title)),
        ),
      ),
      h('input', {
        key: 'search', className: 'sm-input', value: branchQuery,
        placeholder: t('branches.search'),
        onChange: (event: { target: { value: string } }) => setBranchQuery(event.target.value),
      }),
      branchFilter || branchQuery
        ? h(Button, {
            key: 'clear', label: t('sets.clear'),
            onClick: () => { setBranchFilter(''); setBranchQuery('') },
          })
        : null,
      h(Button, { key: 'refresh', label: t('hub.refresh'), onClick: () => { void refreshBranches() } }),
    ),
    h('div', { key: 'stats', className: 'sm-stats-line' },
      // R63: never claim the loaded window is the workspace total. "loaded N"
      // is what the API returned (the most recent BRANCH_LIST_WINDOW rows).
      h('span', { key: 'count' },
        t('branches.stats', { shown: filteredBranchRows.length, loaded: allBranches.length }),
        allBranches.length >= BRANCH_LIST_WINDOW
          ? ` ${t('branches.stats.capped', { limit: BRANCH_LIST_WINDOW })}`
          : ''),
    ),
    h('div', { key: 'list', className: 'sm-list' },
      filteredBranchRows.length === 0
        ? h(EmptyState, { key: 'empty', label: t('hub.allBranches.empty'), hint: t('hub.allBranches.hint') })
        : filteredBranchRows.map((row) =>
            h('div', {
              key: row.branchSessionId, className: 'sm-item',
              title: `${row.title} · ${row.branchSessionId}`,
              ...clickableRowProps(() => openBranchDetail(row.branchSessionId, { kind: 'branches' })),
            },
              h('div', { key: 'row', className: 'sm-row' },
                h('span', { key: 'title', className: 'sm-title' }, row.title),
                h('span', { key: 'state', className: 'sm-badge', 'data-state': row.status }, t(branchStatusKey(row.status))),
                row.sealed
                  ? h('span', { key: 'sealed', className: 'sm-badge', 'data-tone': 'warn', title: t('branch.sealed.tip') }, t('branch.sealed'))
                  : null,
                row.shared
                  ? h('span', { key: 'shared', className: 'sm-badge', 'data-tone': 'accent', title: row.hubs.join(', ') }, t('branches.shared', { count: row.hubs.length - 1 }))
                  : null,
                row.groupId ? h('span', { key: 'grp', className: 'sm-badge', 'data-tone': 'accent' }, t('branches.group')) : null,
              ),
              h('div', { key: 'meta', className: 'sm-row-between' },
                h('span', { key: 'info', className: 'sm-sub' },
                  `${row.topicSetTitle ? t('branches.set', { title: row.topicSetTitle }) : t('branches.noSet')} · `
                  + `${branchAgo(row.lastActivityAt, t)} · ${t('branches.dispatches', { count: row.dispatches })}`),
                h('span', { key: 'id', className: 'sm-id-mono' }, row.branchSessionId.slice(-12)),
              ),
              row.tags && row.tags.length > 0 ? tagChips(row.tags) : null,
              h('div', { key: 'title-actions', className: 'sm-actions' },
                row.status === 'failed'
                  ? (ignoreConfirm === row.branchSessionId
                      ? h('span', {
                          key: 'ignore-confirm', className: 'sm-ignore-confirm',
                          onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
                        },
                          h('span', { key: 'text', className: 'sm-desc' }, t('branch.failure.ignore.confirm')),
                          h('span', { key: 'acts', className: 'sm-actions' },
                            h(Button, {
                              key: 'yes', size: 'sm', variant: 'danger',
                              label: t('branch.failure.ignore.confirmAction'), disabled: busy,
                              onClick: () => ignoreBranchFailureAction(row.branchSessionId),
                            }),
                            h(Button, { key: 'no', size: 'sm', label: t('memory.cancel'), onClick: cancelIgnoreFailure }),
                          ),
                        )
                      : h('span', {
                          key: 'ignore',
                          onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
                        },
                          h(Button, {
                            key: 'b', size: 'sm', label: t('branch.failure.ignore'),
                            title: t('branch.failure.ignoreTip'), disabled: busy,
                            onClick: () => requestIgnoreFailure(row.branchSessionId),
                          })))
                  : null,
                h('span', { key: 'rename', onClick: (event: { stopPropagation: () => void }) => event.stopPropagation() },
                  h(Button, { key: 'b', size: 'sm', label: t('title.rename'), onClick: () => openTitleEditor(row.branchSessionId, row.title, 'branch') })),
                row.titleState === 'user-locked'
                  ? h('span', { key: 'reset', onClick: (event: { stopPropagation: () => void }) => event.stopPropagation() },
                      h(Button, { key: 'b', size: 'sm', label: t('title.reset'), onClick: () => void resetTitle(row.branchSessionId) }))
                  : null,
              ),
            ),
          ),
    ),
  ]

  const resumeBranchAction = (branchSessionId: string): void => {
    const options: { retrySameModel?: boolean; provider?: string; model?: string } = {}
    const failure = branchDetail?.branchSessionId === branchSessionId ? branchDetail.failure : undefined
    if (resumeModel) {
      const slash = resumeModel.indexOf('/')
      if (slash > 0) {
        options.provider = resumeModel.slice(0, slash)
        options.model = resumeModel.slice(slash + 1)
      }
    } else if (failure && failure.retryable && !mustSwitchModelOf(failure)) {
      // Only a genuinely retryable failure may reuse the original model. Sending
      // retrySameModel=true for a must-switch-model failure made the host refuse
      // the resume after the fact; the UI now never asks for it.
      options.retrySameModel = true
    }
    void run(
      async () => api.resumeBranch(cwd, branchSessionId, options),
      async () => {
        await Promise.all([refreshBranchDetail(branchSessionId), refreshBranches(), refreshHub()])
      },
    )
  }

  const branchDetailView: ReactNode = view.kind === 'branch-detail'
    ? renderBranchDetail({
        t,
        branchSessionId: view.id,
        detail: branchDetail,
        loading: branchDetailLoading,
        busy,
        catalog,
        resumeModel,
        setResumeModel,
        onRefreshCatalogs: () => { void refreshCatalogs() },
        ignoreConfirm: ignoreConfirm === view.id,
        onIgnoreRequest: () => requestIgnoreFailure(view.id),
        onIgnoreCancel: cancelIgnoreFailure,
        onBack: () => {
          // Leaving the detail resets its transient state, so reopening another
          // branch never shows the previous branch's data or loading flag.
          setBranchDetail(undefined)
          setBranchDetailLoading(false)
          setIgnoreConfirm(undefined)
          switchView(view.returnTo ?? { kind: 'branches' })
        },
        // refreshBranchDetail() also reloads the model catalog, so the failure
        // card's model picker is retried by the same button.
        onRefresh: () => { void refreshBranchDetail(view.id) },
        onBrowseFull: (id) => api.openNativeBranch(id),
        onOpenDsh: (id) => api.openSession(id),
        onOpenTopic: (topicSetId) => switchView({ kind: 'topic', id: topicSetId }),
        onRename: (id, title) => openTitleEditor(id, title, 'branch'),
        onResetTitle: (id) => { void resetTitle(id) },
        onResumeBranch: resumeBranchAction,
        onIgnoreFailure: ignoreBranchFailureAction,
        expandedDispatches,
        onToggleDispatch: toggleDispatch,
      })
    : null

  const setsView: ReactNode = renderSetsTab({
    t,
    setsQuery,
    setSetsQuery,
    filteredSets,
    totalSets: hub?.topicSets.length ?? 0,
    onRefresh: () => { void refreshHub(); void refreshLaunchSets() },
    onOpenTopic: (id) => {
      switchView({ kind: 'topic', id })
      setSummaryDraft(undefined)
      setSummaryTagsDraft(undefined)
      setReply('')
    },
  })

  const topicView: ReactNode = renderTopicDetail({
    t,
    topicSet: currentTopicSet,
    reply,
    setReply,
    summaryDraft,
    setSummaryDraft,
    summaryTagsDraft,
    setSummaryTagsDraft,
    onBack: () => switchView({ kind: 'sets' }),
    onOpenBranch: (branchSessionId) => openBranchDetail(branchSessionId, view),
    onSelectHub: selectHub,
    onSendFollowup: (id, text) => {
      void run(async () => api.followupTopicSet(cwd, id, text), async () => {
        setReply('')
        await refreshHub()
      })
    },
    onSaveSummary: (id, summary, tags) => {
      void run(async () => api.updateTopicSetSummary(id, summary, tags), async () => {
        setSummaryDraft(undefined)
        setSummaryTagsDraft(undefined)
        await Promise.all([refreshHub(), refreshLaunchSets()])
      })
    },
  })

  const memoriesView: ReactNode = renderMemoriesTab({
    t,
    layout: memoryLayout,
    onLayoutChange: changeMemoryLayout,
    memoryQuery,
    setMemoryQuery,
    filteredCollections,
    onRefreshCollections: () => { void refreshMemoryCollections(); void refreshHub() },
    onOpenCollection: (id) => switchView({ kind: 'memory-collection', id }),
  })

  const memoryCollectionView: ReactNode = renderMemoryCollection({
    t,
    layout: memoryLayout,
    onLayoutChange: changeMemoryLayout,
    collectionId: view.kind === 'memory-collection' ? view.id : '',
    collectionTitle: currentCollection?.title,
    query,
    setQuery,
    memories: collectionMemories,
    confirmDeleteMemory,
    setConfirmDeleteMemory,
    onBack: () => switchView({ kind: 'memories' }),
    onRefresh: () => { if (view.kind === 'memory-collection') void refreshCollectionMemories(view.id) },
    onOpenDetail: openMemoryDetail,
    onOpenSession: (id) => api.openSession(id),
    onEdit: (draft) => setEditingMemory(draft),
    onToggleStatus: (id, nextStatus) => {
      void run(async () => api.setMemoryStatus(cwd, id, nextStatus), async () => { await refreshMemoryViews() })
    },
    onDelete: (id) => {
      void run(async () => api.deleteMemory(cwd, id), async () => {
        setConfirmDeleteMemory(undefined)
        await refreshMemoryViews()
      })
    },
  })

  const memoryDetailView: ReactNode = renderMemoryDetail({
    t,
    detail: memoryDetail,
    query,
    expandedVersion,
    setExpandedVersion,
    confirmDeleteMemory,
    setConfirmDeleteMemory,
    onBack: backFromMemoryDetail,
    onEdit: (draft) => setEditingMemory(draft),
    onToggleStatus: (id, nextStatus) => {
      void run(async () => api.setMemoryStatus(cwd, id, nextStatus), async () => { await refreshMemoryViews() })
    },
    onDelete: (id, collectionId) => {
      void run(async () => api.deleteMemory(cwd, id), async () => {
        setConfirmDeleteMemory(undefined)
        setView({ kind: 'memory-collection', id: collectionId })
        await Promise.all([refreshMemoryCollections(), refreshCollectionMemories(collectionId), refreshHub()])
      })
    },
  })

  // ---- R39/R55/R60: 中枢权限动态目录 ---------------------------------------
  const hubPolicySelected = (name: string, prefix = false): boolean => {
    if (!hubPolicyDraft) return false
    return prefix ? hubPolicyDraft.prefixes.includes(name) : hubPolicyDraft.tools.includes(name)
  }
  const hubPolicyToggle = (name: string, prefix = false): void => {
    if (!hubPolicyDraft) return
    if (prefix) {
      const has = hubPolicyDraft.prefixes.includes(name)
      setHubPolicyDraft({
        ...hubPolicyDraft,
        prefixes: has
          ? hubPolicyDraft.prefixes.filter((entry) => entry !== name)
          : [...hubPolicyDraft.prefixes, name],
      })
      return
    }
    const has = hubPolicyDraft.tools.includes(name)
    setHubPolicyDraft({
      ...hubPolicyDraft,
      tools: has
        ? hubPolicyDraft.tools.filter((entry) => entry !== name)
        : [...hubPolicyDraft.tools, name],
    })
  }
  const hubPolicyAddCustom = (): void => {
    const name = hubPolicyCustom.trim()
    if (!name || !hubPolicyDraft) return
    if (!hubPolicyDraft.tools.includes(name)) {
      setHubPolicyDraft({ ...hubPolicyDraft, tools: [...hubPolicyDraft.tools, name] })
    }
    setHubPolicyCustom('')
  }
  const hubPolicyPrefixCovered = (name: string): boolean => Boolean(hubPolicyDraft
    && !hubPolicyDraft.tools.includes(name)
    && hubPolicyDraft.prefixes.some((prefix) => prefix.length > 0 && name.startsWith(prefix)))

  const hubPolicyGroupLabel = (group: HubCatalogGroup): string => {
    if (group.id === 'stale') return t('hubPolicy.group.stale')
    if (group.id === 'source:supermemory') return t('hubPolicy.source.supermemory')
    if (group.id === 'source:composite') return t('hubPolicy.source.composite')
    if (group.id === 'source:schedule') return t('hubPolicy.source.schedule')
    if (group.id === 'source:session') return t('hubPolicy.source.session')
    if (group.id === 'source:host-session') return t('hubPolicy.source.hostSession')
    if (group.id === 'source:host') return t('hubPolicy.source.host')
    if (group.id.startsWith('source:mcp:')) return t('hubPolicy.source.mcp', { server: group.id.slice('source:mcp:'.length) })
    return group.label
  }

  const hubPolicyCount = hubPolicyDraft
    ? hubPolicyDraft.tools.length + hubPolicyDraft.prefixes.length
    : 0
  const hubPolicyNeedle = hubPolicyQuery.trim().toLowerCase()
  const hubPolicyFiltered = (hubPolicy?.catalog ?? [])
    .map((group) => {
      const label = hubPolicyGroupLabel(group)
      const groupHit = hubPolicyNeedle.length > 0
        && (label.toLowerCase().includes(hubPolicyNeedle) || group.label.toLowerCase().includes(hubPolicyNeedle))
      const items = groupHit
        ? group.items
        : group.items.filter((item) => hubPolicyNeedle.length === 0
          || item.name.toLowerCase().includes(hubPolicyNeedle)
          || (item.description ?? '').toLowerCase().includes(hubPolicyNeedle))
      return { group, items }
    })
    .filter((row) => row.items.length > 0)

  const toggleHubPolicyGroup = (id: string): void => {
    setHubPolicyCollapsed((current) => current.includes(id)
      ? current.filter((entry) => entry !== id)
      : [...current, id])
  }

  const hubPolicyDirty = Boolean(hubPolicy && hubPolicyDraft && (
    [...hubPolicy.tools].sort().join('\0') !== [...hubPolicyDraft.tools].sort().join('\0')
    || [...hubPolicy.prefixes].sort().join('\0') !== [...hubPolicyDraft.prefixes].sort().join('\0')
  ))

  const cleanHubPolicyStale = (): void => void run(async () => {
    if (!hubPolicyDraft) return { status: 'error' as const, message: t('hubPolicy.loading') }
    const saved = await api.setHubPolicy(cwd, { tools: hubPolicyDraft.tools, prefixes: hubPolicyDraft.prefixes })
    if (saved.status !== 'ok') return saved
    return api.cleanupStaleHubPolicy(cwd)
  }, async () => { await refreshHubPolicy() })

  const hubPolicySwitch = (entry: HubCatalogItem): ReactNode => {
    const locked = entry.locked === true || (hubPolicy?.locked ?? []).includes(entry.name)
    const prefixCovered = !locked && entry.prefix !== true && hubPolicyPrefixCovered(entry.name)
    const checked = locked || prefixCovered || hubPolicySelected(entry.name, entry.prefix === true)
    const disabled = locked || prefixCovered
    const title = locked
      ? t('hubPolicy.locked.tip')
      : prefixCovered
        ? t('hubPolicy.viaPrefix.tip')
        : entry.risk === true
          ? t('hubPolicy.risk.tip')
          : entry.description
    return h('label', {
      key: `${entry.source}:${entry.name}`,
      className: 'sm-policy-row',
      'data-locked': String(disabled),
      title,
    },
      h('input', {
        key: 'box', type: 'checkbox', checked, disabled,
        onChange: () => hubPolicyToggle(entry.name, entry.prefix === true),
      }),
      h('div', { key: 'main', className: 'sm-policy-main' },
        h('div', { key: 'top', className: 'sm-row' },
          h('span', { key: 'name', className: 'sm-policy-name' }, entry.prefix === true ? `${entry.name}*` : entry.name),
          locked ? h('span', { key: 'lock', className: 'sm-badge', 'data-tone': 'accent' }, t('hubPolicy.locked')) : null,
          entry.noteKey === 'capabilityDoc'
            ? h('span', { key: 'capdoc', className: 'sm-badge', 'data-tone': 'success', title: t('hubPolicy.note.capabilityDoc.tip') }, t('hubPolicy.note.capabilityDoc'))
            : null,
          entry.noteKey === 'capabilityExecDenied'
            ? h('span', { key: 'capexec', className: 'sm-badge', 'data-tone': 'danger', title: t('hubPolicy.note.capabilityExecDenied.tip') }, t('hubPolicy.note.capabilityExecDenied'))
            : null,
          entry.noteKey === 'sessionReadonly'
            ? h('span', { key: 'sessionro', className: 'sm-badge', 'data-tone': 'success', title: t('hubPolicy.note.sessionReadonly.tip') }, t('hubPolicy.note.sessionReadonly'))
            : null,
          prefixCovered ? h('span', { key: 'prefix', className: 'sm-badge', 'data-tone': 'accent' }, t('hubPolicy.viaPrefix')) : null,
          entry.risk === true ? h('span', { key: 'risk', className: 'sm-badge', 'data-tone': 'warn' }, t('hubPolicy.risk')) : null,
          entry.synthetic === true
            ? h('span', { key: 'synthetic', className: 'sm-badge', title: t('hubPolicy.synthetic.tip') }, t('hubPolicy.synthetic'))
            : null,
          entry.stale === true ? h('span', { key: 'stale', className: 'sm-badge', 'data-tone': 'danger' }, t('hubPolicy.stale.badge')) : null,
        ),
        entry.noteKey === 'pluginManager' && !locked
          ? h('div', { key: 'note', className: 'sm-sub' }, t('hubPolicy.note.pluginManager'))
          : null,
        entry.description ? h('div', { key: 'desc', className: 'sm-desc' }, entry.description) : null,
      ),
    )
  }

  const hubPolicyGroupCard = (group: HubCatalogGroup, items: HubCatalogItem[]): ReactNode => {
    const collapsed = hubPolicyCollapsed.includes(group.id)
    const enabled = group.items.filter((item) => item.locked === true
      || hubPolicySelected(item.name, item.prefix === true)
      || (item.prefix !== true && hubPolicyPrefixCovered(item.name))).length
    const isStale = group.kind === 'stale'
    return h('div', { key: group.id, className: 'sm-card sm-form-col' },
      h('div', { key: 'head', className: 'sm-row-between' },
        h('div', { key: 'left', className: 'sm-row' },
          h('button', {
            key: 'chev', type: 'button', className: 'sm-chevbtn',
            title: collapsed ? t('hubPolicy.group.expand') : t('hubPolicy.group.collapse'),
            onClick: () => toggleHubPolicyGroup(group.id),
          }, collapsed ? '▸' : '▾'),
          h('h3', { key: 'title' }, hubPolicyGroupLabel(group)),
          group.inferred
            ? h('span', { key: 'inferred', className: 'sm-badge', title: t('hubPolicy.inferred.tip') }, t('hubPolicy.inferred'))
            : null,
          group.synthetic === true
            ? h('span', { key: 'synthetic', className: 'sm-badge', title: t('hubPolicy.synthetic.tip') }, t('hubPolicy.synthetic'))
            : null,
        ),
        h('div', { key: 'right', className: 'sm-row' },
          h('span', { key: 'count', className: 'sm-badge' },
            hubPolicyNeedle.length > 0
              ? t('hubPolicy.group.match', { count: items.length, total: group.total })
              : t('hubPolicy.group.count', { count: group.total })),
          h('span', { key: 'enabled', className: 'sm-badge', 'data-tone': enabled > 0 ? 'accent' : undefined },
            t('hubPolicy.group.enabled', { enabled })),
          isStale
            ? h(Button, {
                key: 'clean', size: 'sm', variant: 'danger', label: t('hubPolicy.stale.clean', { count: group.items.length }),
                title: t('hubPolicy.stale.tip'),
                disabled: busy || group.items.every((item) => item.locked === true),
                onClick: () => cleanHubPolicyStale(),
              })
            : null,
        ),
      ),
      group.hint && !collapsed ? h('div', { key: 'hint', className: 'sm-muted' }, group.hint) : null,
      collapsed ? null : h('div', { key: 'rows', className: 'sm-list' }, items.map(hubPolicySwitch)),
    )
  }

  const hubPolicyView: ReactNode = !hubPolicy || !hubPolicyDraft
    ? h(EmptyState, { key: 'loading', label: t('hubPolicy.loading'), hint: t('hubPolicy.loading.hint') })
    : h('div', { key: 'hp', className: 'sm-list' },
        h('div', { key: 'head', className: 'sm-card sm-form-col' },
          h('div', { key: 'line', className: 'sm-row-between' },
            h('div', { key: 'left', className: 'sm-row' },
              h('span', { key: 'model', className: 'sm-title' },
                t('hubPolicy.model', { count: hubPolicyCount })),
              h('span', { key: 'source', className: 'sm-badge', 'data-tone': hubPolicy.source === 'stored' ? 'accent' : undefined },
                hubPolicy.source === 'stored' ? t('hubPolicy.source.stored') : t('hubPolicy.source.default')),
              h('span', { key: 'mode', className: 'sm-badge', 'data-tone': hubPolicy.catalogMeta.mode === 'fallback' ? 'warn' : 'success' },
                hubPolicy.catalogMeta.mode === 'fallback' ? t('hubPolicy.catalog.fallback') : t('hubPolicy.catalog.dynamic')),
              hubPolicyDirty ? h('span', { key: 'dirty', className: 'sm-badge', 'data-tone': 'warn' }, t('hubPolicy.dirty')) : null,
            ),
            h('div', { key: 'actions', className: 'sm-row' },
              h(Button, {
                key: 'reset', size: 'sm', label: t('hubPolicy.reset'), disabled: busy,
                onClick: () => void run(async () => api.setHubPolicy(cwd, { reset: true }), async () => { await refreshHubPolicy() }),
              }),
              h(Button, {
                key: 'save', size: 'sm', variant: 'primary', label: t('hubPolicy.save'), disabled: busy,
                onClick: () => void run(async () => api.setHubPolicy(cwd, {
                  tools: hubPolicyDraft.tools, prefixes: hubPolicyDraft.prefixes,
                }), async () => { await refreshHubPolicy() }),
              }),
            ),
          ),
          h('div', { key: 'meta', className: 'sm-muted' },
            t('hubPolicy.catalog.meta', { tools: hubPolicy.catalogMeta.toolCount, groups: hubPolicy.catalogMeta.groupCount }),
            hubPolicy.catalogMeta.syntheticCount > 0
              ? ' · ' + t('hubPolicy.catalog.synthetic', { count: hubPolicy.catalogMeta.syntheticCount })
              : '',
            ' · ',
            t('hubPolicy.lastRefresh', { time: fmtTime(hubPolicy.catalogMeta.generatedAt) })),
          hubPolicy.catalogMeta.warning
            ? h('div', { key: 'warning', className: 'sm-warnbox' }, hubPolicy.catalogMeta.warning)
            : null,
          h('div', { key: 'hint', className: 'sm-desc' }, t('hubPolicy.hint')),
          h('div', { key: 'search', className: 'sm-toolbar' },
            h('input', {
              key: 'searchInput', className: 'sm-input', value: hubPolicyQuery,
              placeholder: t('hubPolicy.search.placeholder'),
              onChange: (event: { target: { value: string } }) => setHubPolicyQuery(event.target.value),
            }),
            hubPolicyQuery ? h(Button, { key: 'clearSearch', label: t('sets.clear'), onClick: () => setHubPolicyQuery('') }) : null,
            h(Button, { key: 'refresh', label: t('hubPolicy.refresh'), onClick: () => void refreshHubPolicyCatalog(true) }),
          ),
          h('div', { key: 'add', className: 'sm-toolbar' },
            h('input', {
              key: 'input', className: 'sm-input', value: hubPolicyCustom,
              placeholder: t('hubPolicy.custom.placeholder'),
              onChange: (event: { target: { value: string } }) => setHubPolicyCustom(event.target.value),
              onKeyDown: (event: { key: string }) => { if (event.key === 'Enter') hubPolicyAddCustom() },
            }),
            h(Button, { key: 'addBtn', label: t('hubPolicy.custom.add'), disabled: !hubPolicyCustom.trim(), onClick: () => hubPolicyAddCustom() }),
          ),
        ),
        hubPolicyFiltered.length === 0
          ? h(EmptyState, { key: 'noMatch', label: t('hubPolicy.empty'), hint: t('hubPolicy.empty.hint') })
          : h('div', { key: 'groups', className: 'sm-list' },
              hubPolicyFiltered.map((row) => hubPolicyGroupCard(row.group, row.items))),
      )

  // ---- 固化能力页签 (R50/R52) -----------------------------------------------
  const pendingTools = useMemo(() => tools.filter((tool) => tool.kind === 'proposal'), [tools])
  const capabilityItems = useMemo(() => tools.filter((tool) => tool.kind !== 'proposal'), [tools])
  const filteredCapabilityItems = useMemo(() => {
    const needle = toolQuery.trim().toLowerCase()
    return capabilityItems.filter((tool) => {
      const retired = tool.enabled === false || tool.status === 'retired'
      if (toolFilter === 'capability' && (tool.kind !== 'capability' || retired)) return false
      if (toolFilter === 'knowledge' && (tool.kind !== 'knowledge' || retired)) return false
      if (toolFilter === 'retired' && !retired) return false
      if (!needle) return true
      const haystack = [tool.title, tool.name, tool.logicalName ?? '', tool.description, tool.entry ?? '', ...(tool.tags ?? [])]
        .join(' ').toLowerCase()
      return haystack.includes(needle)
    })
  }, [capabilityItems, toolFilter, toolQuery])

  const filteredPendingTools = useMemo(() => {
    const needle = toolQuery.trim().toLowerCase()
    if (!needle) return pendingTools
    return pendingTools.filter((tool) =>
      [tool.title, tool.name, tool.logicalName ?? '', tool.description, ...(tool.tags ?? [])]
        .join(' ').toLowerCase().includes(needle))
  }, [pendingTools, toolQuery])

  const renderToolCard = (tool: ToolView): ReactNode => {
    const isProposal = tool.kind === 'proposal'
    const isRetired = !isProposal && (tool.enabled === false || tool.status === 'retired')
    const isExpanded = expandedTool === tool.id
    const runCount = tool.runCount ?? tool.useCount ?? 0
    const loadCount = tool.loadCount ?? 0
    const refreshToolsAndHub = async (): Promise<void> => {
      await Promise.all([refreshTools(), refreshHub()])
    }
    return h('div', {
      key: tool.id,
      className: 'sm-item',
      'data-proposal': isProposal ? 'true' : undefined,
      'data-retired': isRetired ? 'true' : undefined,
    },
      h('div', {
        key: 'head', className: 'sm-row', 'data-clickable': 'true',
        title: t('tool.detail.toggle'),
        style: { cursor: 'pointer' },
        onClick: () => setExpandedTool(isExpanded ? undefined : tool.id),
      },
        h('span', { key: 'caret', className: 'sm-caret' }, isExpanded ? '▾' : '▸'),
        h('span', { key: 'title', className: 'sm-title' }, tool.title || tool.name),
        h('span', {
          key: 'kind', className: 'sm-badge',
          'data-tone': isProposal ? 'warn' : (tool.kind === 'capability' ? 'accent' : undefined),
        }, kindLabel(tool.kind, t)),
        tool.source === 'auto' ? h('span', { key: 'auto', className: 'sm-badge' }, t('tool.badge.auto')) : null,
        tool.entryDraft && !tool.entryVerified
          ? h('span', { key: 'draft', className: 'sm-badge', 'data-tone': 'warn' }, t('tool.badge.draft'))
          : null,
        h('span', {
          key: 'status', className: 'sm-badge',
          'data-tone': isProposal ? 'warn' : (isRetired ? undefined : 'success'),
        }, isProposal ? t('tool.status.pending') : (isRetired ? t('tool.status.retired') : t('tool.status.active'))),
        tool.kind === 'capability'
          ? h('span', { key: 'live', className: 'sm-badge', 'data-tone': tool.live ? 'success' : undefined }, tool.live ? t('tool.live') : t('tool.offline'))
          : null,
      ),
      tagChips(tool.tags),
      editingTool && editingTool.id === tool.id
        ? h('div', { key: 'edit', className: 'sm-form-col' },
            h('div', { key: 'title', className: 'sm-form-row' },
              h('input', {
                key: 't', className: 'sm-input', value: editingTool.title, placeholder: t('memory.title.placeholder'),
                onChange: (event: { target: { value: string } }) => setEditingTool({ ...editingTool, title: event.target.value }),
              }),
              h('input', {
                key: 'tags', className: 'sm-input', value: editingTool.tags.join('，'), placeholder: t('memory.tags.placeholder'),
                onChange: (event: { target: { value: string } }) => setEditingTool({ ...editingTool, tags: splitTags(event.target.value) }),
              }),
            ),
            h('textarea', {
              key: 'input', className: 'sm-textarea', value: editingTool.description,
              onChange: (event: { target: { value: string } }) => setEditingTool({ ...editingTool, description: event.target.value }),
            }),
            h('div', { className: 'sm-form-label' }, t('tool.body.label')),
            h('textarea', {
              key: 'body', className: 'sm-textarea', value: editingTool.body, rows: 10,
              placeholder: t('tool.body.placeholder'),
              onChange: (event: { target: { value: string } }) => setEditingTool({ ...editingTool, body: event.target.value }),
            }),
            h('div', { className: 'sm-actions' },
              h(Button, {
                key: 'save', size: 'sm', variant: 'primary', label: t('tool.desc.save'), disabled: busy,
                onClick: () => void run(async () => api.editTool(tool.id, {
                  title: editingTool.title, tags: editingTool.tags, description: editingTool.description,
                }), async () => { setEditingTool(undefined); await refreshToolsAndHub() }),
              }),
              h(Button, {
                key: 'saveBody', size: 'sm', label: t('tool.body.save'), disabled: busy,
                onClick: () => void run(async () => api.editTool(tool.id, { body: editingTool.body }), async () => { setEditingTool(undefined); await refreshToolsAndHub() }),
              }),
              h(Button, { key: 'cancel', size: 'sm', label: t('memory.cancel'), onClick: () => setEditingTool(undefined) }),
            ),
          )
        : h('div', { key: 'desc', className: 'sm-body-text', 'data-open': isExpanded ? 'true' : undefined }, tool.description || '—'),
      !isProposal
        ? h('div', { key: 'metrics', className: 'sm-metrics' },
            h('span', { key: 'runs', className: 'sm-metric' }, t('tool.metric.runs'), h('strong', null, String(runCount))),
            h('span', { key: 's1', className: 'sm-metric-sep' }, '·'),
            h('span', { key: 'loads', className: 'sm-metric' }, t('tool.metric.loads'), h('strong', null, String(loadCount))),
            h('span', { key: 's2', className: 'sm-metric-sep' }, '·'),
            h('span', { key: 'conv', className: 'sm-metric' }, t('tool.metric.conversion'), h('strong', null, fmtPct(tool.loadsToRuns, loadCount > 0))),
            h('span', { key: 's3', className: 'sm-metric-sep' }, '·'),
            h('span', { key: 'succ', className: 'sm-metric' }, t('tool.metric.successRate'), h('strong', null, fmtPct(tool.successRate, runCount > 0))),
            tool.version !== undefined
              ? [h('span', { key: 's4', className: 'sm-metric-sep' }, '·'), h('span', { key: 'ver', className: 'sm-metric' }, t('tool.metric.version'), h('strong', null, `v${tool.version}`))]
              : null,
            tool.usage?.lastStatus
              ? [
                  h('span', { key: 's5', className: 'sm-metric-sep' }, '·'),
                  h('span', { key: 'last', className: 'sm-metric' },
                    `${t('tool.detail.last')} `,
                    h('strong', null, `${tool.usage.lastStatus === 'completed' ? t('tool.detail.ok') : t('tool.detail.failed')}${tool.usage.lastDryRun ? `（${t('tool.detail.preview')}）` : ''}`)),
                ]
              : null,
            tool.entry
              ? [h('span', { key: 's6', className: 'sm-metric-sep' }, '·'), h('code', { key: 'entry', className: 'sm-code' }, tool.entry)]
              : null,
          )
        : (tool.expiresAt !== undefined
            ? h('div', { key: 'exp', className: 'sm-sub' }, `${t('tool.detail.expires')}：${fmtTime(tool.expiresAt)}`)
            : null),
      isExpanded
        ? h('div', { key: 'detail', className: 'sm-detail' }, capabilityDetail(tool, t))
        : null,
      !(editingTool && editingTool.id === tool.id)
        ? h('div', { key: 'actions', className: 'sm-actions' },
            isProposal
              ? h(Button, {
                  key: 'accept', size: 'sm', variant: 'primary', label: t('tool.accept'), disabled: busy,
                  onClick: () => void run(async () => api.acceptProposal(cwd, tool.id), refreshToolsAndHub),
                })
              : null,
            isProposal
              ? h(Button, {
                  key: 'decline', size: 'sm', label: t('tool.decline'), disabled: busy,
                  onClick: () => void run(async () => api.declineProposal(cwd, tool.id), refreshToolsAndHub),
                })
              : null,
            tool.kind === 'capability' && tool.entry
              ? h(Button, {
                  key: 'preview', size: 'sm', label: t('tool.preview'), disabled: busy,
                  onClick: () => void run(async () => {
                    const result = await api.runTool(tool.id)
                    const detail = [result.summary, result.stdout ? result.stdout.slice(0, 1200) : '', result.stderr ? result.stderr.slice(0, 800) : '']
                      .filter(Boolean).join('\n')
                    return { status: result.status === 'failed' ? 'error' as const : 'ok' as const, message: detail }
                  }, async () => { await refreshTools() }),
                })
              : null,
            tool.entryDraft && !tool.entryVerified
              ? h(Button, {
                  key: 'enableRun', size: 'sm', variant: 'primary', label: t('tool.enableRun'), disabled: busy,
                  onClick: () => void run(async () => api.editTool(tool.id, { entry: tool.entryDraft, changelog: '人工启用执行（入口草稿已验证）' }), refreshToolsAndHub),
                })
              : null,
            !isProposal
              ? h(Button, {
                  key: 'edit', size: 'sm', label: t('tool.desc.edit'), disabled: busy,
                  onClick: () => setEditingTool({ id: tool.id, title: tool.title, tags: tool.tags, description: tool.description, body: tool.body ?? '' }),
                })
              : null,
            !isProposal
              ? (!isRetired
                  ? h(Button, {
                      key: 'retire', size: 'sm', variant: 'danger', label: t('tool.retire'), disabled: busy,
                      onClick: () => void run(async () => api.editTool(tool.id, { status: 'retired' }), refreshToolsAndHub),
                    })
                  : h(Button, {
                      key: 'enable', size: 'sm', variant: 'primary', label: t('tool.enable'), disabled: busy,
                      onClick: () => void run(async () => api.editTool(tool.id, { status: 'active' }), refreshToolsAndHub),
                    }))
              : null,
            confirmDeleteTool === tool.id
              ? h(Button, {
                  key: 'delYes', size: 'sm', variant: 'danger', label: t('tool.deleteConfirm'), disabled: busy,
                  onClick: () => void run(async () => api.deleteTool(tool.id), async () => { setConfirmDeleteTool(undefined); await refreshToolsAndHub() }),
                })
              : h(Button, {
                  key: 'del', size: 'sm', variant: 'danger', label: t('tool.delete'), disabled: busy,
                  onClick: () => setConfirmDeleteTool(tool.id),
                }),
            confirmDeleteTool === tool.id
              ? h(Button, { key: 'delNo', size: 'sm', label: t('memory.cancel'), onClick: () => setConfirmDeleteTool(undefined) })
              : null,
          )
        : null,
    )
  }

  const toolsView: ReactNode = [
    h('div', { key: 'toolbar', className: 'sm-toolbar' },
      h('input', {
        key: 'search', className: 'sm-input', value: toolQuery,
        placeholder: t('tool.search'),
        onChange: (event: { target: { value: string } }) => setToolQuery(event.target.value),
      }),
      toolQuery ? h(Button, { key: 'clear', label: t('sets.clear'), onClick: () => setToolQuery('') }) : null,
      h(Button, { key: 'refresh', label: t('hub.refresh'), onClick: () => { void refreshTools(); void refreshHub() } }),
    ),
    h('div', { key: 'filters', className: 'sm-stats-line' },
      h('div', { key: 'pills', className: 'sm-filter-pills' },
        (['all', 'capability', 'knowledge', 'retired'] as const).map((kind) =>
          h('button', {
            key: kind, type: 'button', className: 'sm-chip',
            'data-active': String(toolFilter === kind),
            onClick: () => setToolFilter(kind),
          }, t(`tool.filter.${kind}`))),
      ),
      h('span', { key: 'count' }, t('tool.stats.summary', {
        shown: filteredPendingTools.length + filteredCapabilityItems.length,
        total: tools.length,
      })),
    ),
    filteredPendingTools.length > 0
      ? h('div', { key: 'proposals', className: 'sm-list' },
          h('div', { key: 'phead', className: 'sm-section-head' },
            h('span', { key: 'title', className: 'sm-section-title' },
              t('tool.section.proposals'),
              h('span', { key: 'cnt', className: 'sm-badge', 'data-tone': 'warn' }, String(filteredPendingTools.length))),
            h('span', { key: 'hint', className: 'sm-section-hint' }, t('tool.section.proposals.hint')),
          ),
          filteredPendingTools.map(renderToolCard),
        )
      : null,
    h('div', { key: 'caps', className: 'sm-list' },
      pendingTools.length > 0
        ? h('div', { key: 'chead', className: 'sm-section-head' },
            h('span', { key: 'title', className: 'sm-section-title' },
              t('tool.section.capabilities'),
              h('span', { key: 'cnt', className: 'sm-badge' }, String(filteredCapabilityItems.length))),
          )
        : null,
      filteredCapabilityItems.length === 0 && filteredPendingTools.length === 0
        ? h(EmptyState, { key: 'empty', label: t('tool.empty'), hint: t('tool.empty.hint') })
        : filteredCapabilityItems.map(renderToolCard),
    ),
  ]

  const chatView: ReactNode = view.kind === 'chat'
    ? renderChatView({
        t,
        sessionId: view.id,
        chatData,
        chatBranches,
        chatDraft,
        setChatDraft,
        chatSending,
        chatError,
        backLabel: view.returnTo?.kind === 'branch-detail'
          ? t('chat.backToBranch')
          : view.returnTo?.kind === 'hub'
            ? t('chat.backToHub')
            : t('chat.back'),
        onBack: view.returnTo ? () => switchView(view.returnTo!) : undefined,
        onRefresh: () => { void loadChat(view.id) },
        onOpenSession: (id) => api.openSession(id),
        onOpenBranch: (id) => openBranchDetail(id, view),
        onSend: () => { void sendChat(view.id) },
        onOpenTitleEditor: openTitleEditor,
        onResetTitle: (id) => { void resetTitle(id) },
        busy,
        ignoreConfirmId: ignoreConfirm,
        onIgnoreRequest: requestIgnoreFailure,
        onIgnoreCancel: cancelIgnoreFailure,
        onIgnoreFailure: ignoreBranchFailureAction,
      })
    : null

  const saveModelDefaults = (): void => void run(async () => {
    const parse = (text: string, effort: string): { provider: string; model: string; reasoningEffort?: string } | null => {
      const slash = text.indexOf('/')
      if (slash <= 0) return null
      return {
        provider: text.slice(0, slash),
        model: text.slice(slash + 1),
        ...(effort.trim() ? { reasoningEffort: effort.trim() } : {}),
      }
    }
    return api.setModelDefaults(cwd, {
      hub: hubModelDraft ? parse(hubModelDraft, hubEffortDraft) : null,
      branch: branchModelDraft ? parse(branchModelDraft, branchEffortDraft) : null,
    })
  }, () => void refreshModelDefaults())

  const settingsView: ReactNode = h('div', { key: 'settings', className: 'sm-list' },
    renderModelDefaultsCard({
      t,
      cwd,
      catalog,
      modelDefaults,
      hubModelDraft,
      onHubModelChange: (next) => {
        setHubModelDraft(next)
        setHubEffortDraft('')
        void loadModelReasoning(next, setHubReasoning)
      },
      hubEffortDraft,
      setHubEffortDraft,
      hubReasoning,
      branchModelDraft,
      onBranchModelChange: (next) => {
        setBranchModelDraft(next)
        setBranchEffortDraft('')
        void loadModelReasoning(next, setBranchReasoning)
      },
      branchEffortDraft,
      setBranchEffortDraft,
      branchReasoning,
      onSave: saveModelDefaults,
      onReset: () => { void run(async () => api.setModelDefaults(cwd, { reset: true }), async () => { await refreshModelDefaults() }) },
    }),
    h('div', { key: 'policyTitle', className: 'sm-section-title' }, t('settings.policy.title')),
    hubPolicyView,
  )

  const body = view.kind === 'hub' ? hubView
    : view.kind === 'sets' ? setsView
      : view.kind === 'topic' ? topicView
        : view.kind === 'branches' ? branchesView
          : view.kind === 'branch-detail' ? branchDetailView
            : view.kind === 'memories' ? memoriesView
              : view.kind === 'memory-collection' ? memoryCollectionView
                : view.kind === 'memory-detail' ? memoryDetailView
                  : view.kind === 'settings' ? settingsView
                    : view.kind === 'chat' ? chatView
                      : toolsView

  const sideRail = renderSideRail({
    t,
    hubs,
    view,
    sessionId,
    launching,
    onSelectHub: selectHub,
    onOpenTitleEditor: openTitleEditor,
    onCreateHubNow: () => { void createHubNow() },
  })

  const bodyScroll = h('div', { key: 'body', className: 'sm-body' },
    h('div', { key: 'inner', className: 'sm-body-inner' },
      loading ? h('div', { key: 'loading', className: 'sm-muted' }, '…') : null,
      error
        ? h('div', { key: 'error', className: 'sm-banner sm-error' },
            h('span', { key: 'text', className: 'sm-banner-text' }, error),
            h('button', { key: 'close', type: 'button', className: 'sm-banner-close', title: t('action.dismiss'), onClick: () => setError(undefined) }, '×'),
          )
        : null,
      notice
        ? h('div', { key: 'notice', className: 'sm-banner sm-ok' },
            h('span', { key: 'text', className: 'sm-banner-text' }, notice),
            h('button', { key: 'close', type: 'button', className: 'sm-banner-close', title: t('action.dismiss'), onClick: () => setNotice(undefined) }, '×'),
          )
        : null,
      body,
    ),
  )

  const memoryModal: ReactNode = renderMemoryModal({
    t,
    draft: editingMemory,
    setDraft: setEditingMemory,
    onSave: (draft) => {
      void run(async () => api.updateMemory(
        cwd, draft.id, draft.text, draft.key, draft.title, draft.tags,
      ), async () => { setEditingMemory(undefined); await refreshMemoryViews() })
    },
  })

  const titleModal: ReactNode = renderTitleModal({
    t,
    editor: titleEditor,
    draft: titleDraft,
    setDraft: setTitleDraft,
    error: titleError,
    setError: setTitleError,
    busy: titleBusy,
    onClose: () => setTitleEditor(undefined),
    onSave: () => { void saveTitle() },
  })

  const main = h('main', { key: 'main', className: 'sm-main' },
    h('div', { key: 'head', className: 'sm-head' },
      h('span', { key: 'brand', className: 'sm-brand' }, t('panel.title')),
      wsOptions.length > 0
        ? h('label', { key: 'ws', className: 'sm-ws' },
            h('span', { key: 'label', className: 'sm-opt-label' }, t('workspace.label')),
            h('select', {
              key: 'select', className: 'sm-ws-select', value: selectedWorkspaceKey,
              title: cwd,
              onChange: (event: { target: { value: string } }) => changeWorkspace(event.target.value),
            }, wsOptions.map((option) => h('option', { key: option.key, value: option.key, title: option.path }, option.label))),
          )
        : hub ? h('span', { key: 'sub', className: 'sm-head-sub' }, hub.workspaceKey) : null,
      h('div', { key: 'pills', className: 'sm-pills' },
        hub
          ? [
              h('button', { key: 'sets', type: 'button', className: 'sm-pill', onClick: () => switchView({ kind: 'sets' }) },
                t('tab.sets'), h('strong', null, String(hub.topicSets.length))),
              h('button', { key: 'mem', type: 'button', className: 'sm-pill', onClick: () => switchView({ kind: 'memories' }) },
                t('tab.memories'), h('strong', null, String(hub.counts.memories))),
              h('button', { key: 'tools', type: 'button', className: 'sm-pill', onClick: () => switchView({ kind: 'tools' }) },
                t('tab.tools'), h('strong', null, String(hub.counts.tools))),
            ]
          : null,
        h(Button, {
          key: 'refreshAll', size: 'sm', label: t('hub.refresh'),
          title: t('action.refreshAll'),
          disabled: loading || busy,
          onClick: () => { void refreshCurrentView(false) },
        }),
      ),
    ),
    h('div', { key: 'tabs', className: 'sm-tabs' },
      h('button', { key: 'hub', ...tabProps('hub') }, t('tab.hub')),
      h('button', { key: 'sets', ...tabProps('sets') },
        t('tab.sets'),
        hub && hub.topicSets.length > 0 ? h('span', { key: 'c', className: 'sm-tab-count' }, String(hub.topicSets.length)) : null),
      h('button', { key: 'branches', ...tabProps('branches') },
        t('tab.branches'),
        // '+' marks the window cap: the badge must not look like a total.
        allBranches.length > 0
          ? h('span', { key: 'c', className: 'sm-tab-count' },
              allBranches.length >= BRANCH_LIST_WINDOW ? `${allBranches.length}+` : String(allBranches.length))
          : null),
      h('button', { key: 'memories', ...tabProps('memories') },
        t('tab.memories'),
        hub && hub.counts.memories > 0 ? h('span', { key: 'c', className: 'sm-tab-count' }, String(hub.counts.memories)) : null),
      h('button', { key: 'tools', ...tabProps('tools') },
        t('tab.tools'),
        pendingTools.length > 0
          ? h('span', { key: 'p', className: 'sm-tab-count', 'data-tone': 'warn' }, String(pendingTools.length))
          : (hub && hub.counts.tools > 0 ? h('span', { key: 'c', className: 'sm-tab-count' }, String(hub.counts.tools)) : null)),
      h('button', { key: 'settings', ...tabProps('settings') }, t('tab.settings')),
    ),
    bodyScroll,
  )

  return h('div', { className: 'sm-panel', 'data-sm-panel': 'true' },
    h('div', { key: 'shell', className: 'sm-shell' }, sideRail, main),
    memoryModal,
    titleModal,
  )
}
