/**
 * SuperMemory main panel shell (the `main` slot keyed by panel id 'supermemory').
 * Owns panel state, workspace coordination, host RPC orchestration, and the
 * Branches / Tools / Hub-Policy views; delegates pure tab renderers, modals,
 * primitives, types, and styles to `./panel/*`.
 * @module supermemory/client/panel-page
 */
import { createElement as h, useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { subscribeHubReceipt, takePendingHubReceipt, type HubSessionReceipt } from './open-dispatch.ts'
import { installCss } from './panel/styles.ts'
import {
  Button, EmptyState, branchAgo, capabilityDetail, fmtTime, kindLabel, splitTags, tagChips, titleBytes,
} from './panel/primitives.ts'
import { renderHubTab } from './panel/hub-tab.ts'
import { renderSetsTab, renderTopicDetail } from './panel/sets-tab.ts'
import {
  renderMemoriesTab, renderMemoryCollection, renderMemoryDetail, renderMemoryModal,
  type EditingMemoryDraft,
} from './panel/memories-tab.ts'
import {
  renderChatView, renderModelDefaultsCard, renderSideRail, renderTitleModal,
} from './panel/chat-and-settings.ts'
import type {
  AgentPresetView,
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
  SessionBadge,
  SessionChatView,
  SessionMessageView,
  SessionOptions,
  SkillView,
  ToolView,
  TopicSetView,
} from './panel/types.ts'

type View =
  | { kind: 'hub' }
  | { kind: 'sets' }
  | { kind: 'topic'; id: string }
  // R44 需求②: 全部分支会话（跨话题集）独立页签。
  | { kind: 'branches' }
  | { kind: 'memories' }
  // R30 需求②: 记忆两级页——集合内条目 / 单条记忆详情（含历史版本）。
  | { kind: 'memory-collection'; id: string }
  | { kind: 'memory-detail'; id: string }
  | { kind: 'tools' }
  // R36 需求② / R41 需求①a: 「设置」页签（默认模型 + 中枢权限，单一入口）。
  | { kind: 'settings' }
  | { kind: 'chat'; id: string }

/** The SuperMemory main panel page. */
export function SupermemoryPanelPage(props: PanelPageProps): ReactElement {
  installCss()
  const { t, api } = props
  const [view, setView] = useState<View>({ kind: 'hub' })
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
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const [query, setQuery] = useState('')
  const [memoryQuery, setMemoryQuery] = useState('')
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
  const cwd = useMemo(
    () => workspacePath || sessionCwd || workspaces[0]?.path || '',
    [workspacePath, sessionCwd, workspaces],
  )

  useEffect(() => {
    if (workspacePath) {
      if (workspaces.length === 0 || workspaces.some((workspace) => workspace.path === workspacePath)) return
    }
    let remembered = ''
    try {
      remembered = localStorage.getItem('sm-panel-ws') || ''
    } catch { /* private mode */ }
    const known = (path: string): boolean => workspaces.length === 0 || workspaces.some((workspace) => workspace.path === path)
    const next = remembered && known(remembered) ? remembered : (sessionCwd || workspaces[0]?.path || '')
    if (next) setWorkspacePath(next)
  }, [sessionCwd, workspacePath, workspaces])

  const [lastSessionCwd, setLastSessionCwd] = useState('')
  useEffect(() => {
    if (!sessionCwd) return
    if (lastSessionCwd && lastSessionCwd !== sessionCwd) setWorkspacePath(sessionCwd)
    if (sessionCwd !== lastSessionCwd) setLastSessionCwd(sessionCwd)
  }, [sessionCwd, lastSessionCwd])

  const changeWorkspace = useCallback((path: string): void => {
    if (!path || path === workspacePath) return
    setWorkspacePath(path)
    try {
      localStorage.setItem('sm-panel-ws', path)
    } catch { /* private mode */ }
    setHub(undefined)
    setHubs([])
    setHubBranches([])
    setChatBranches([])
    setAllSets([])
    setAllBranches([])
    setBranchFilter('')
    setLaunchSelected([])
    setLaunchSets([])
    setReceipt(undefined)
    setCreatedSet(undefined)
    setTools([])
    setMemoryCollections([])
    setCollectionMemories([])
    setMemoryDetail(undefined)
    setChatData(undefined)
    setChatDraft('')
    setChatError(undefined)
    setView({ kind: 'hub' })
  }, [workspacePath])

  const refreshHub = useCallback(async () => {
    if (!cwd) return
    setLoading(true)
    setError(undefined)
    try {
      const [state, hubRows, branchRows, setRows, allBranchRows] = await Promise.all([
        api.loadHub(cwd, sessionId),
        api.listHubSessions(cwd).then((rows) => rows, () => [] as HubSessionView[]),
        sessionId
          ? api.listHubBranches(cwd, sessionId).then((rows) => rows, () => [] as HubBranchView[])
          : Promise.resolve([] as HubBranchView[]),
        api.listAllTopicSets(cwd).then((rows) => rows, () => [] as TopicSetView[]),
        api.listAllBranches(cwd).then((rows) => rows, () => [] as HubBranchView[]),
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
  }, [api, cwd, sessionId, t])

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

  const refreshHubPolicyCatalog = useCallback(async () => {
    if (!cwd) return
    try {
      const next = await api.getHubPolicy(cwd)
      setHubPolicy(next)
      setHubPolicyDraft((draft) => draft ?? { tools: [...next.tools], prefixes: [...next.prefixes] })
    } catch (loadError) {
      setError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    }
  }, [api, cwd, t])

  const refreshMemoryViews = useCallback((): void => {
    if (view.kind === 'memory-collection') void refreshCollectionMemories(view.id)
    else if (view.kind === 'memory-detail') void refreshMemoryDetail(view.id)
    else void refreshMemoryCollections()
    void refreshHub()
  }, [view, refreshCollectionMemories, refreshMemoryDetail, refreshMemoryCollections, refreshHub])

  const openMemoryDetail = useCallback((id: string): void => {
    setExpandedVersion(undefined)
    setMemoryDetail(undefined)
    setView({ kind: 'memory-detail', id })
  }, [])

  const backFromMemoryDetail = useCallback((): void => {
    setExpandedVersion(undefined)
    setView({ kind: 'memory-collection', id: memoryDetail?.view.collectionId ?? '' })
  }, [memoryDetail])

  const refreshTools = useCallback(async () => {
    if (!cwd) return
    try {
      setTools(await api.listTools(cwd))
    } catch (loadError) {
      setError(`${t('error.load')}: ${String(loadError instanceof Error ? loadError.message : loadError)}`)
    }
  }, [api, cwd, t])

  useEffect(() => { void refreshHub() }, [refreshHub])
  useEffect(() => {
    if (view.kind === 'memories') void refreshMemoryCollections()
  }, [view, refreshMemoryCollections])
  useEffect(() => {
    if (view.kind === 'memory-collection') void refreshCollectionMemories(view.id)
  }, [view, refreshCollectionMemories])
  useEffect(() => {
    if (view.kind === 'memory-detail') void refreshMemoryDetail(view.id)
  }, [view, refreshMemoryDetail])
  useEffect(() => {
    if (view.kind === 'settings') {
      void refreshHubPolicy()
      void refreshModelDefaults()
    }
  }, [view, refreshHubPolicy, refreshModelDefaults])
  useEffect(() => { if (view.kind === 'tools') void refreshTools() }, [view, refreshTools])
  useEffect(() => {
    if (view.kind !== 'branches' || !cwd) return
    if (allBranches.length > 0) return
    void api.listAllBranches(cwd).then(setAllBranches, () => [] as HubBranchView[])
  }, [view, cwd, api, allBranches.length])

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

  const openChat = useCallback((id: string): void => {
    setChatData(undefined)
    setChatDraft('')
    setChatError(undefined)
    setView({ kind: 'chat', id })
  }, [])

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
    if (view.kind === 'chat') openChat(view.id)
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
    let alive = true
    void api.listAgentPresets().then((rows) => { if (alive) setPresets(rows) }, () => { /* keep default */ })
    void api.listModelCatalog().then((rows) => { if (alive) setCatalog(rows) }, () => { /* keep default */ })
    void api.listPermissions().then((rows) => { if (alive) setPermissions(rows) }, () => { /* keep default */ })
    return () => { alive = false }
  }, [api])

  useEffect(() => {
    if (!cwd) return
    let alive = true
    void api.loadTopicSets(cwd).then((rows) => {
      if (!alive) return
      setLaunchSets(rows)
      setLaunchSelected((current) => current.filter((id) => rows.some((row) => row.id === id)))
    }, () => { if (alive) setLaunchSets([]) })
    return () => { alive = false }
  }, [api, cwd])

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
      const result = await api.createHubSession(launchCwd, {}, '')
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
  }, [api, launchCwd, refreshHub, t])

  const startLaunch = async (mode: 'chat' | 'bare' = 'chat'): Promise<void> => {
    if (!launchCwd) { setError(t('launch.needWorkspace')); return }
    const text = composerText.trim()
    if (mode === 'chat' && !text) return
    setLaunching(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const options: SessionOptions = {}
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

  const run = async (action: () => Promise<MutationResult | boolean>, after?: () => void): Promise<void> => {
    setNotice(undefined)
    setError(undefined)
    try {
      const result = await action()
      if (result === true) { setNotice(t('ok.saved')); after?.(); return }
      if (result && result.status === 'ok') setNotice(result.message)
      else if (result) setError(result.message)
      if (result && result.status === 'ok') api.invalidateBadges()
      after?.()
    } catch (actionError) {
      setError(`${t('error.generic')}: ${String(actionError instanceof Error ? actionError.message : actionError)}`)
    }
  }

  const tabActive = (kind: View['kind']): boolean => {
    if (view.kind === kind) return true
    if (kind === 'hub') return view.kind === 'chat'
    if (kind === 'sets') return view.kind === 'topic'
    if (kind === 'memories') return view.kind === 'memory-collection' || view.kind === 'memory-detail'
    return false
  }

  const tabProps = (kind: View['kind']) => ({
    'data-active': String(tabActive(kind)),
    className: 'sm-tab',
    onClick: () => setView(
      kind === 'hub' ? { kind: 'hub' }
        : kind === 'sets' ? { kind: 'sets' }
          : kind === 'branches' ? { kind: 'branches' }
            : kind === 'memories' ? { kind: 'memories' }
              : kind === 'settings' ? { kind: 'settings' }
                : { kind: 'tools' },
    ),
  })

  const currentHubRow = sessionId ? hubs.find((row) => row.sessionId === sessionId) : undefined
  const hubView: ReactNode = renderHubTab({
    t,
    sessionId,
    workspaces,
    launchCwd,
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
    onOpenChat: openChat,
    currentHubRow,
    onRefreshHub: () => { void refreshHub() },
    onOpenTitleEditor: openTitleEditor,
    onResetTitle: (id) => { void resetTitle(id) },
    onRepairTitle: (id) => { void repairTitle(id) },
  })

  // R44 需求②: 「分支会话」页签——全部分支（跨话题集）。
  const branchesView: ReactNode = [
    h('div', { key: 'filters', className: 'sm-form' },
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
      h(Button, {
        key: 'clear', label: t('sets.clear'),
        onClick: () => { setBranchFilter(''); setBranchQuery('') },
      }),
    ),
    h('div', { key: 'stats', className: 'sm-muted' }, t('branches.stats', {
      shown: filteredBranchRows.length, total: allBranches.length,
    })),
    h('div', { key: 'list', className: 'sm-list' },
      filteredBranchRows.length === 0
        ? h(EmptyState, { key: 'empty', label: t('hub.allBranches.empty'), hint: t('hub.allBranches.hint') })
        : filteredBranchRows.map((row) =>
            h('div', {
              key: row.branchSessionId, className: 'sm-item', 'data-clickable': 'true',
              title: `${row.title} · ${row.branchSessionId}`,
              onClick: () => openChat(row.branchSessionId),
            },
              h('div', { key: 'row', className: 'sm-row' },
                h('span', { key: 'title', className: 'sm-title' }, row.title),
                h('span', { key: 'state', className: 'sm-badge', 'data-state': row.status }, t(`branches.${row.status}`)),
                row.shared
                  ? h('span', { key: 'shared', className: 'sm-badge', title: row.hubs.join('、') }, t('branches.shared', { count: row.hubs.length - 1 }))
                  : null,
                row.groupId ? h('span', { key: 'grp', className: 'sm-badge' }, t('branches.group')) : null,
              ),
              h('div', { key: 'meta', className: 'sm-sub' },
                `${row.topicSetTitle ? t('branches.set', { title: row.topicSetTitle }) : t('branches.noSet')} · `
                + `${branchAgo(row.lastActivityAt, t)} · ${t('branches.dispatches', { count: row.dispatches })}`,
              ),
              row.tags && row.tags.length > 0 ? tagChips(row.tags) : null,
              h('div', { key: 'id', className: 'sm-sub' }, row.branchSessionId),
              h('div', { key: 'title-actions', className: 'sm-actions' },
                h('span', { key: 'rename', onClick: (event: { stopPropagation: () => void }) => event.stopPropagation() },
                  h(Button, { key: 'b', label: t('title.rename'), onClick: () => openTitleEditor(row.branchSessionId, row.title, 'branch') })),
                row.titleState === 'user-locked'
                  ? h('span', { key: 'reset', onClick: (event: { stopPropagation: () => void }) => event.stopPropagation() },
                      h(Button, { key: 'b', label: t('title.reset'), onClick: () => void resetTitle(row.branchSessionId) }))
                  : null,
              ),
            ),
          ),
    ),
  ]

  const setsView: ReactNode = renderSetsTab({
    t,
    setsQuery,
    setSetsQuery,
    filteredSets,
    totalSets: hub?.topicSets.length ?? 0,
    activeTopicSetId: hub?.activeTopicSetId,
    onOpenTopic: (id) => {
      setView({ kind: 'topic', id })
      setSummaryDraft(undefined)
      setSummaryTagsDraft(undefined)
      setReply('')
    },
    onActivateTopic: (id) => { void run(async () => api.activate(sessionId, id), () => void refreshHub()) },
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
    onBack: () => setView({ kind: 'sets' }),
    onActivate: (id) => { void run(async () => api.activate(sessionId, id), () => void refreshHub()) },
    onOpenChat: openChat,
    onSendFollowup: (id, text) => {
      void run(async () => api.followupTopicSet(cwd, id, text), () => { setReply('') })
    },
    onSaveSummary: (id, summary, tags) => {
      void run(async () => api.updateTopicSetSummary(id, summary, tags), () => {
        setSummaryDraft(undefined)
        setSummaryTagsDraft(undefined)
        void refreshHub()
      })
    },
  })

  const memoriesView: ReactNode = renderMemoriesTab({
    t,
    memoryQuery,
    setMemoryQuery,
    filteredCollections,
    onRefreshCollections: () => { void refreshMemoryCollections() },
    onOpenCollection: (id) => setView({ kind: 'memory-collection', id }),
  })

  const memoryCollectionView: ReactNode = renderMemoryCollection({
    t,
    collectionId: view.kind === 'memory-collection' ? view.id : '',
    collectionTitle: currentCollection?.title,
    query,
    setQuery,
    memories: collectionMemories,
    confirmDeleteMemory,
    setConfirmDeleteMemory,
    onBack: () => setView({ kind: 'memories' }),
    onRefresh: () => { if (view.kind === 'memory-collection') void refreshCollectionMemories(view.id) },
    onOpenDetail: openMemoryDetail,
    onOpenSession: (id) => api.openSession(id),
    onEdit: (draft) => setEditingMemory(draft),
    onToggleStatus: (id, nextStatus) => {
      void run(async () => api.setMemoryStatus(cwd, id, nextStatus), () => void refreshMemoryViews())
    },
    onDelete: (id) => {
      void run(async () => api.deleteMemory(cwd, id), () => {
        setConfirmDeleteMemory(undefined)
        void refreshMemoryViews()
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
      void run(async () => api.setMemoryStatus(cwd, id, nextStatus), () => void refreshMemoryViews())
    },
    onDelete: (id, collectionId) => {
      void run(async () => api.deleteMemory(cwd, id), () => {
        setConfirmDeleteMemory(undefined)
        setView({ kind: 'memory-collection', id: collectionId })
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

  const cleanHubPolicyStale = (): void => void run(async () => {
    if (!hubPolicyDraft) return { status: 'error' as const, message: t('hubPolicy.loading') }
    const saved = await api.setHubPolicy(cwd, { tools: hubPolicyDraft.tools, prefixes: hubPolicyDraft.prefixes })
    if (saved.status !== 'ok') return saved
    return api.cleanupStaleHubPolicy(cwd)
  }, () => void refreshHubPolicy())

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
      className: 'sm-item',
      'data-locked': String(disabled),
      title,
    },
      h('input', {
        key: 'box', type: 'checkbox', checked, disabled,
        onChange: () => hubPolicyToggle(entry.name, entry.prefix === true),
      }),
      h('span', { key: 'name', className: 'sm-title' }, entry.prefix === true ? `${entry.name}*` : entry.name),
      locked ? h('span', { key: 'lock', className: 'sm-badge' }, t('hubPolicy.locked')) : null,
      entry.noteKey === 'capabilityDoc'
        ? h('span', { key: 'capdoc', className: 'sm-badge', title: t('hubPolicy.note.capabilityDoc.tip') }, t('hubPolicy.note.capabilityDoc'))
        : null,
      entry.noteKey === 'capabilityExecDenied'
        ? h('span', { key: 'capexec', className: 'sm-badge', title: t('hubPolicy.note.capabilityExecDenied.tip') }, t('hubPolicy.note.capabilityExecDenied'))
        : null,
      entry.noteKey === 'sessionReadonly'
        ? h('span', { key: 'sessionro', className: 'sm-badge', title: t('hubPolicy.note.sessionReadonly.tip') }, t('hubPolicy.note.sessionReadonly'))
        : null,
      prefixCovered ? h('span', { key: 'prefix', className: 'sm-badge' }, t('hubPolicy.viaPrefix')) : null,
      entry.risk === true ? h('span', { key: 'risk', className: 'sm-badge' }, t('hubPolicy.risk')) : null,
      entry.synthetic === true
        ? h('span', { key: 'synthetic', className: 'sm-badge', title: t('hubPolicy.synthetic.tip') }, t('hubPolicy.synthetic'))
        : null,
      entry.stale === true ? h('span', { key: 'stale', className: 'sm-badge' }, t('hubPolicy.stale.badge')) : null,
      entry.noteKey === 'pluginManager' && !locked
        ? h('span', { key: 'note', className: 'sm-sub' }, t('hubPolicy.note.pluginManager'))
        : null,
      entry.description ? h('div', { key: 'desc', className: 'sm-desc' }, entry.description) : null,
    )
  }

  const hubPolicyGroupCard = (group: HubCatalogGroup, items: HubCatalogItem[]): ReactNode => {
    const collapsed = hubPolicyCollapsed.includes(group.id)
    const enabled = group.items.filter((item) => item.locked === true
      || hubPolicySelected(item.name, item.prefix === true)
      || (item.prefix !== true && hubPolicyPrefixCovered(item.name))).length
    const isStale = group.kind === 'stale'
    return h('div', { key: group.id, className: 'sm-card' },
      h('div', { key: 'head', className: 'sm-row' },
        h('button', {
          key: 'chev', type: 'button', className: 'sm-chevbtn',
          title: collapsed ? t('hubPolicy.group.expand') : t('hubPolicy.group.collapse'),
          onClick: () => toggleHubPolicyGroup(group.id),
        }, collapsed ? '▸' : '▾'),
        h('h3', { key: 'title', style: { margin: 0 } }, hubPolicyGroupLabel(group)),
        group.inferred
          ? h('span', { key: 'inferred', className: 'sm-badge', title: t('hubPolicy.inferred.tip') }, t('hubPolicy.inferred'))
          : null,
        group.synthetic === true
          ? h('span', { key: 'synthetic', className: 'sm-badge', title: t('hubPolicy.synthetic.tip') }, t('hubPolicy.synthetic'))
          : null,
        h('span', { key: 'count', className: 'sm-badge' },
          hubPolicyNeedle.length > 0
            ? t('hubPolicy.group.match', { count: items.length, total: group.total })
            : t('hubPolicy.group.count', { count: group.total })),
        h('span', { key: 'enabled', className: 'sm-badge' },
          t('hubPolicy.group.enabled', { enabled })),
        isStale
          ? h(Button, {
              key: 'clean', size: 'sm', label: t('hubPolicy.stale.clean', { count: group.items.length }),
              title: t('hubPolicy.stale.tip'),
              disabled: group.items.every((item) => item.locked === true),
              onClick: () => cleanHubPolicyStale(),
            })
          : null,
      ),
      group.hint && !collapsed ? h('div', { key: 'hint', className: 'sm-muted' }, group.hint) : null,
      collapsed ? null : h('div', { key: 'rows', className: 'sm-list' }, items.map(hubPolicySwitch)),
    )
  }

  const hubPolicyView: ReactNode = !hubPolicy || !hubPolicyDraft
    ? h(EmptyState, { key: 'loading', label: t('hubPolicy.loading'), hint: t('hubPolicy.loading.hint') })
    : h('div', { key: 'hp' },
        h('div', { key: 'head', className: 'sm-card' },
          h('div', { key: 'line', className: 'sm-row' },
            h('span', { key: 'model', className: 'sm-title' },
              t('hubPolicy.model', { count: hubPolicyCount })),
            h('span', { key: 'source', className: 'sm-badge' },
              hubPolicy.source === 'stored' ? t('hubPolicy.source.stored') : t('hubPolicy.source.default')),
            h('span', { key: 'mode', className: 'sm-badge' },
              hubPolicy.catalogMeta.mode === 'fallback' ? t('hubPolicy.catalog.fallback') : t('hubPolicy.catalog.dynamic')),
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
          h('div', { key: 'hint', className: 'sm-muted' }, t('hubPolicy.hint')),
          h('div', { key: 'actions', className: 'sm-actions' },
            h(Button, {
              key: 'reset', label: t('hubPolicy.reset'),
              onClick: () => void run(async () => api.setHubPolicy(cwd, { reset: true }), () => void refreshHubPolicy()),
            }),
            h(Button, {
              key: 'save', variant: 'primary', label: t('hubPolicy.save'),
              onClick: () => void run(async () => api.setHubPolicy(cwd, {
                tools: hubPolicyDraft.tools, prefixes: hubPolicyDraft.prefixes,
              }), () => void refreshHubPolicy()),
            }),
          ),
          h('div', { key: 'search', className: 'sm-form' },
            h('input', {
              key: 'searchInput', className: 'sm-input', value: hubPolicyQuery,
              placeholder: t('hubPolicy.search.placeholder'),
              onChange: (event: { target: { value: string } }) => setHubPolicyQuery(event.target.value),
            }),
            h(Button, { key: 'refresh', label: t('hubPolicy.refresh'), onClick: () => void refreshHubPolicyCatalog() }),
          ),
          h('div', { key: 'add', className: 'sm-form' },
            h('input', {
              key: 'input', className: 'sm-input', value: hubPolicyCustom,
              placeholder: t('hubPolicy.custom.placeholder'),
              onChange: (event: { target: { value: string } }) => setHubPolicyCustom(event.target.value),
              onKeyDown: (event: { key: string }) => { if (event.key === 'Enter') hubPolicyAddCustom() },
            }),
            h(Button, { key: 'addBtn', label: t('hubPolicy.custom.add'), onClick: () => hubPolicyAddCustom() }),
          ),
        ),
        hubPolicyFiltered.length === 0
          ? h(EmptyState, { key: 'noMatch', label: t('hubPolicy.empty'), hint: t('hubPolicy.empty.hint') })
          : h('div', { key: 'groups', className: 'sm-list' },
              hubPolicyFiltered.map((row) => hubPolicyGroupCard(row.group, row.items))),
      )

  // ---- 固化能力页签 (R50/R52) -----------------------------------------------
  const toolsView: ReactNode = [
    h('div', { key: 'list', className: 'sm-list' },
      tools.length === 0
        ? h(EmptyState, { key: 'empty', label: t('tool.empty'), hint: t('tool.empty.hint') })
        : tools.map((tool) =>
            h('div', { key: tool.id, className: 'sm-item' },
              h('div', {
                key: 'head', className: 'sm-row', 'data-clickable': 'true',
                title: t('tool.detail.toggle'),
                style: { cursor: 'pointer' },
                onClick: () => setExpandedTool(expandedTool === tool.id ? undefined : tool.id),
              },
                h('span', { key: 'caret', className: 'sm-caret' }, expandedTool === tool.id ? '▾' : '▸'),
                h('span', { key: 'title', className: 'sm-title' }, tool.title || tool.name),
                h('span', { key: 'kind', className: 'sm-badge' }, kindLabel(tool.kind, t)),
                tool.source === 'auto' ? h('span', { key: 'auto', className: 'sm-badge' }, t('tool.badge.auto')) : null,
                tool.entryDraft && !tool.entryVerified
                  ? h('span', { key: 'draft', className: 'sm-badge' }, t('tool.badge.draft'))
                  : null,
                h('span', { key: 'status', className: 'sm-badge' }, tool.enabled === false ? 'retired' : tool.status),
                h('span', { key: 'live', className: 'sm-badge' }, tool.live ? t('tool.live') : t('tool.offline')),
              ),
              tagChips(tool.tags),
              expandedTool === tool.id
                ? h('div', { key: 'detail', className: 'sm-detail' }, capabilityDetail(tool, t))
                : null,
              editingTool && editingTool.id === tool.id
                ? h('div', { key: 'edit' },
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
                      key: 'body', className: 'sm-textarea', value: editingTool.body, rows: 12,
                      placeholder: t('tool.body.placeholder'),
                      onChange: (event: { target: { value: string } }) => setEditingTool({ ...editingTool, body: event.target.value }),
                    }),
                    h('div', { className: 'sm-actions' },
                      h(Button, {
                        key: 'save', variant: 'primary', label: t('tool.desc.save'),
                        onClick: () => void run(async () => api.editTool(tool.id, {
                          title: editingTool.title, tags: editingTool.tags, description: editingTool.description,
                        }), () => { setEditingTool(undefined); void refreshTools() }),
                      }),
                      h(Button, {
                        key: 'saveBody', label: t('tool.body.save'),
                        onClick: () => void run(async () => api.editTool(tool.id, { body: editingTool.body }), () => { setEditingTool(undefined); void refreshTools() }),
                      }),
                      h(Button, { key: 'cancel', label: t('memory.cancel'), onClick: () => setEditingTool(undefined) }),
                    ),
                  )
                : h('div', { key: 'desc' },
                    h('div', { className: 'sm-body-text' }, tool.description || '—'),
                    h('div', { className: 'sm-actions' },
                      tool.kind === 'proposal'
                        ? h(Button, {
                            key: 'accept', variant: 'primary', label: t('tool.accept'),
                            onClick: () => void run(async () => api.acceptProposal(cwd, tool.id), () => void refreshTools()),
                          })
                        : null,
                      tool.kind === 'proposal'
                        ? h(Button, {
                            key: 'decline', label: t('tool.decline'),
                            onClick: () => void run(async () => api.declineProposal(cwd, tool.id), () => void refreshTools()),
                          })
                        : null,
                      tool.kind === 'capability' && tool.entry
                        ? h(Button, {
                            key: 'preview', label: t('tool.preview'),
                            onClick: () => void run(async () => {
                              const result = await api.runTool(tool.id)
                              const detail = [result.summary, result.stdout ? result.stdout.slice(0, 1200) : '', result.stderr ? result.stderr.slice(0, 800) : '']
                                .filter(Boolean).join('\n')
                              return { status: result.status === 'failed' ? 'error' as const : 'ok' as const, message: detail }
                            }),
                          })
                        : null,
                      tool.entryDraft && !tool.entryVerified
                        ? h(Button, {
                            key: 'enableRun', variant: 'primary', label: t('tool.enableRun'),
                            onClick: () => void run(async () => api.editTool(tool.id, { entry: tool.entryDraft, changelog: '人工启用执行（入口草稿已验证）' }), () => void refreshTools()),
                          })
                        : null,
                      tool.kind !== 'proposal'
                        ? h(Button, {
                            key: 'edit', label: t('tool.desc.edit'),
                            onClick: () => setEditingTool({ id: tool.id, title: tool.title, tags: tool.tags, description: tool.description, body: tool.body ?? '' }),
                          })
                        : null,
                      tool.kind !== 'proposal'
                        ? (tool.status === 'active'
                            ? h(Button, {
                                key: 'retire', variant: 'danger', label: t('tool.retire'),
                                onClick: () => void run(async () => api.editTool(tool.id, { status: 'retired' }), () => void refreshTools()),
                              })
                            : h(Button, {
                                key: 'enable', variant: 'primary', label: t('tool.enable'),
                                onClick: () => void run(async () => api.editTool(tool.id, { status: 'active' }), () => void refreshTools()),
                              }))
                        : null,
                      confirmDeleteTool === tool.id
                        ? h(Button, {
                            key: 'delYes', variant: 'danger', label: t('tool.deleteConfirm'),
                            onClick: () => void run(async () => api.deleteTool(tool.id), () => { setConfirmDeleteTool(undefined); void refreshTools(); void refreshHub() }),
                          })
                        : h(Button, {
                            key: 'del', variant: 'danger', label: t('tool.delete'),
                            onClick: () => setConfirmDeleteTool(tool.id),
                          }),
                      confirmDeleteTool === tool.id
                        ? h(Button, { key: 'delNo', label: t('memory.cancel'), onClick: () => setConfirmDeleteTool(undefined) })
                        : null,
                    ),
                  ),
              tool.steps.length > 0
                ? h('div', { className: 'sm-sub' }, t('tool.steps') + '：' + tool.steps.join(' → '))
                : h('div', { className: 'sm-sub' },
                    t('tool.detail.entry') + '：' + (tool.entry || '—')
                    + ' · ' + t('tool.detail.scope') + '：' + (tool.scope || '—')
                    + ' · ' + t('tool.detail.skill') + '：' + (tool.skillPath || '—')),
              h('div', { className: 'sm-sub' },
                t('tool.runCount') + '：' + (tool.runCount ?? tool.useCount)
                + ' · ' + t('tool.loadCount') + '：' + (tool.loadCount ?? 0)
                + ' · ' + t('tool.conversion') + '：' + (tool.loadsToRuns ?? 0)
                + ' · ' + t('tool.successRate') + '：' + (tool.successRate ?? 0)
                + ' · ' + t('tool.detail.last') + '：' + (tool.lastStatus ?? '—')),
              tool.version !== undefined || tool.usage?.lastStatus
                || tool.createdAt !== undefined || tool.usage?.lastUsedAt !== undefined
                ? h('div', { key: 'capmeta', className: 'sm-sub' },
                    `${tool.version !== undefined ? `版本 v${tool.version} · ` : ''}`
                    + (tool.usage?.lastStatus
                      ? `最近执行 ${tool.usage.lastStatus === 'completed' ? '成功' : '失败'}${tool.usage.lastDryRun ? '（预演）' : ''}`
                        + ` · 成功 ${tool.usage.successCount}/失败 ${tool.usage.failCount}`
                        + (tool.usage.consecutiveFailures >= 2 ? ` · 连续失败 ${tool.usage.consecutiveFailures}` : '')
                      : '')
                    + (tool.createdAt !== undefined || tool.usage?.lastUsedAt !== undefined
                      ? `${tool.version !== undefined || tool.usage?.lastStatus ? ' · ' : ''}`
                        + `${t('tool.detail.created')} ${fmtTime(tool.createdAt)}`
                        + ` · ${t('tool.detail.lastUsed')} ${fmtTime(tool.usage?.lastUsedAt)}`
                      : ''))
                : null,
            ),
          ),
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
        onRefresh: () => { void loadChat(view.id) },
        onOpenSession: (id) => api.openSession(id),
        onOpenChat: openChat,
        onSend: () => { void sendChat(view.id) },
        onOpenTitleEditor: openTitleEditor,
        onResetTitle: (id) => { void resetTitle(id) },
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

  const settingsView: ReactNode = h('div', { key: 'settings' },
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
      onReset: () => { void run(async () => api.setModelDefaults(cwd, { reset: true }), () => void refreshModelDefaults()) },
    }),
    h('div', { key: 'policyTitle', className: 'sm-section-title' }, t('settings.policy.title')),
    hubPolicyView,
  )

  const body = view.kind === 'hub' ? hubView
    : view.kind === 'sets' ? setsView
      : view.kind === 'topic' ? topicView
        : view.kind === 'branches' ? branchesView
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
    onOpenChat: openChat,
    onOpenTitleEditor: openTitleEditor,
    onCreateHubNow: () => { void createHubNow() },
  })

  const bodyScroll = h('div', { key: 'body', className: 'sm-body' },
    loading ? h('div', { key: 'loading', className: 'sm-muted' }, '…') : null,
    error ? h('div', { key: 'error', className: 'sm-error' }, error) : null,
    notice ? h('div', { key: 'notice', className: 'sm-ok' }, notice) : null,
    body,
  )

  const wsOptions: Array<{ path: string; label: string }> = workspaces.map((workspace) => ({
    path: workspace.path,
    label: workspace.title || workspace.path,
  }))
  if (cwd && !wsOptions.some((option) => option.path === cwd)) wsOptions.unshift({ path: cwd, label: cwd })

  const memoryModal: ReactNode = renderMemoryModal({
    t,
    draft: editingMemory,
    setDraft: setEditingMemory,
    onSave: (draft) => {
      void run(async () => api.updateMemory(
        cwd, draft.id, draft.text, draft.key, draft.title, draft.tags,
      ), () => { setEditingMemory(undefined); void refreshMemoryViews() })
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
              key: 'select', className: 'sm-ws-select', value: cwd,
              title: cwd,
              onChange: (event: { target: { value: string } }) => changeWorkspace(event.target.value),
            }, wsOptions.map((option) => h('option', { key: option.path, value: option.path }, option.label))),
          )
        : hub ? h('span', { key: 'sub', className: 'sm-head-sub' }, hub.workspaceKey) : null,
      hub
        ? h('div', { key: 'pills', className: 'sm-pills' },
            h('span', { key: 'sets', className: 'sm-pill' }, `${t('tab.sets')} ${hub.topicSets.length}`),
            h('span', { key: 'mem', className: 'sm-pill' }, `${t('tab.memories')} ${hub.counts.memories}`),
            h('span', { key: 'tools', className: 'sm-pill' }, `${t('tab.tools')} ${hub.counts.tools}`),
          )
        : null,
    ),
    h('div', { key: 'tabs', className: 'sm-tabs' },
      h('button', { key: 'hub', ...tabProps('hub') }, t('tab.hub')),
      h('button', { key: 'sets', ...tabProps('sets') }, t('tab.sets')),
      h('button', { key: 'branches', ...tabProps('branches') }, t('tab.branches')),
      h('button', { key: 'memories', ...tabProps('memories') }, t('tab.memories')),
      h('button', { key: 'tools', ...tabProps('tools') }, t('tab.tools')),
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
