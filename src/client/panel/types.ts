/**
 * Client-side view contracts & host panel API interface for SuperMemory.
 * Shared across `src/client/panel/*`, `src/client/panel-page.tsx`, and `src/client/index.ts`.
 * @module supermemory/client/panel/types
 */

export type TranslateFn = (key: string, params?: Record<string, string | number>) => string

export interface TopicSetView {
  id: string
  title: string
  /** Tags (host `keywords`): the index the 话题集 tab filters on. */
  tags: string[]
  summary: string
  /** Session count (R11): how many sessions this topic set holds. */
  sessions: number
  /** How many of those sessions are actively running/working right now. */
  live: number
  idle?: number
  failed?: number
  offline?: number
  /** R30 需求③: lifecycle (the hub's 全部话题集 view lists archived sets too). */
  status?: 'active' | 'archived'
  branches: Array<{
    sessionId: string
    kind: 'root' | 'fork'
    title: string
    status: string
    model?: string
    topicSetId?: string
    topicSetTitle?: string
    hubs?: number
    /** 最新一次派发的任务摘要（重启后仅凭持久台账也能认出分支）。 */
    task?: string
    /** R30 需求④: 分支标签（来自最新一次派发记录）。 */
    tags?: string[]
  }>
  model?: string
}

export interface MemoryView {
  id: string
  title: string
  tags: string[]
  text: string
  key?: string
  status: string
  sourceSessionId: string
  createdAt: number
  updatedAt: number
  /**
   * R28 需求④: the 记忆集合 this entry belongs to (host listMemories/hubState
   * 透出；undefined = 未归集). Memories are displayed grouped by collection.
   */
  collectionId?: string
  collectionTitle?: string
  collectionTags?: string[]
  /**
   * R30 需求①: 当前版本号（旧记录读作 1）。记忆页签的条目行显示 vN 徽标，
   * 详情页列出全部历史版本。
   */
  version?: number
}

/**
 * R30 需求②: 记忆页签第一级——记忆集合卡片。条目数/最近更新由宿主聚合
 * （未归集是一张 id 为 '' 的虚拟卡片，保证旧数据不丢）。
 */
export interface MemoryCollectionView {
  id: string
  title: string
  tags: string[]
  summary: string
  count: number
  latestUpdatedAt: number
  status: string
  createdAt: number
  updatedAt: number
}

/** R30 需求①: 一条历史版本（完整快照）。 */
export interface MemoryVersionView {
  version: number
  updatedAt: number
  title: string
  tags: string[]
  text: string
  changeType: 'create' | 'update' | 'migrate'
  collectionId?: string
}

/** R30 需求②: 记忆详情（当前字段 + 版本序列，最后一条即当前版本）。 */
export interface MemoryDetailView {
  view: MemoryView
  versions: MemoryVersionView[]
}

/** R39: 「中枢权限」动态目录的一条目录项（运行时工具名或前缀规则）。 */
export interface HubCatalogItem {
  name: string
  /** 首行描述摘要（宿主截断到 140 字）。 */
  description?: string
  /** 前缀项（如 `schedule_`），渲染时带 `*`。 */
  prefix?: boolean
  /** 锁定项：面板禁用取消勾选。 */
  locked?: boolean
  /** 实操执行类工具：带风险提示。 */
  risk?: boolean
  /** 每项附加说明的 locale key 后缀（如 pluginManager）。 */
  noteKey?: string
  /** 当前存储白名单命中（精确或前缀）。 */
  enabled: boolean
  /** 运行时可用性；undefined=未知（内置回退无法核验）。 */
  available?: boolean
  /** 白名单有、运行时无（只在失效组里）。 */
  stale?: boolean
  /** R40: 合成项——不在全局注册面，但中枢会话实际可用（永不失效、清理不移除）。 */
  synthetic?: boolean
  /** 归属来源 id（source:* / stale）。 */
  source: string
}

/** R39: 目录分组——每个来源一组，失效条目单列最后一组。 */
export interface HubCatalogGroup {
  /** 来源 id：source:supermemory / source:composite / source:mcp:<server> / source:schedule / source:host / source:declared:<slug> / stale。 */
  id: string
  /** 宿主给的显示名（客户端对已知 id 优先本地化，未知 id 用它）。 */
  label: string
  kind: 'source' | 'stale'
  /** 归属是否为推断（宿主定义无来源字段时的命名规则）。 */
  inferred: boolean
  /** 产生该归属的规则说明。 */
  hint?: string
  /** R40: 该组只存在于合成宿主会话面。 */
  synthetic?: boolean
  items: HubCatalogItem[]
  total: number
  enabledCount: number
}

/** R39: 一次目录生成的来源信息（新鲜度 + 降级）。 */
export interface HubCatalogMeta {
  generatedAt: number
  mode: 'dynamic' | 'fallback'
  toolCount: number
  /** R40: `toolCount` 中合成宿主会话项的个数。 */
  syntheticCount: number
  groupCount: number
  anyDeclaredSource: boolean
  warning?: string
}

/** R39: 中枢权限页签快照（宿主 getHubPolicy 的投影）。 */
export interface HubPolicyView {
  workspaceKey: string
  tools: string[]
  prefixes: string[]
  /** stored=工作区自有；default=旧库无记录/读失败回退的内置默认。 */
  source: 'stored' | 'default'
  locked: string[]
  defaults: { tools: string[]; prefixes: string[] }
  /** 动态目录：运行时全部工具按来源分组 + 失效条目组。 */
  catalog: HubCatalogGroup[]
  catalogMeta: HubCatalogMeta
  /** 白名单里有、运行时已不存在的条目（一键清理用）。 */
  stale: HubCatalogItem[]
}

/** R41 需求①b: 设置页签的默认模型快照（宿主 getModelDefaults 的投影）。 */
export interface ModelSelectionView {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface ModelDefaultsView {
  workspaceKey: string
  /** 新建中枢会话的默认模型；缺省=跟随宿主默认。 */
  hub?: ModelSelectionView
  /** 新派发分支会话的默认模型；缺省=跟随话题集/中枢/宿主默认。 */
  branch?: ModelSelectionView
  source: 'stored' | 'default'
}

/** R61: exact-route reasoning efforts (host getModelReasoning projection). */
export interface ModelReasoningView {
  provider: string
  model: string
  /** false = the host could not read exact metadata; never invent options. */
  known: boolean
  efforts: Array<{ id: string; name: string; description?: string }>
  defaultEffort?: string
}

/** R45: 设置页签「已生成的 skills」快照（宿主 listSkills 的投影）。 */
export interface SkillView {
  name: string
  title: string
  description: string
  whenToUse?: string
  version: number
  useCount: number
  enabled: boolean
  status: 'active' | 'retired'
  path: string
  source?: string
  occurrences: number
  updatedAt: number
  changelog: string[]
}

export interface ToolView {
  id: string
  name: string
  title: string
  tags: string[]
  description: string
  steps: string[]
  parameters: string[]
  useCount: number
  status: string
  live: boolean
  kind?: 'sequence' | 'capability' | 'knowledge' | 'proposal'
  logicalName?: string
  entry?: string
  doc?: string
  scope?: string
  runnable?: boolean
  dryRunArg?: string
  writeConfirm?: boolean
  routeNote?: string
  entryDraft?: string
  entryVerified?: boolean
  enabled?: boolean
  loadCount?: number
  runCount?: number
  loadsToRuns?: number
  successRate?: number
  successCount?: number
  failCount?: number
  consecutiveFailures?: number
  lastStatus?: 'completed' | 'failed'
  lastUsedAt?: number
  lastDryRun?: boolean
  lastSummary?: string
  skillPath?: string
  /** R52: knowledge-face body (frontmatter stripped) for the panel editor. */
  body?: string
  source?: string
  taskKey?: string
  proposalStatus?: 'pending' | 'accepted' | 'declined'
  expiresAt?: number
  builtin?: boolean
  builtinVersion?: number
  scopeMissing?: boolean
  docMissing?: boolean
  notes?: string[]
  version?: number
  createdAt?: number
  usage?: {
    useCount: number
    successCount: number
    failCount: number
    consecutiveFailures: number
    lastUsedAt?: number
    lastStatus?: 'completed' | 'failed'
    lastDryRun?: boolean
    lastExitCode?: number
    lastSummary?: string
  }
}

/** One agent-preset row of the host roster (hub quick launcher). */
export interface AgentPresetView {
  id: string
  name?: string
  description?: string
  isDefault: boolean
}

/** Runtime provider/model catalog (hub quick launcher). */
export interface ModelCatalogView {
  providers: Array<{ id: string; name: string }>
  models: Array<{ provider: string; id: string; name: string }>
}

/** One permission-preset option of the host catalog (hub quick launcher). */
export interface PermissionPresetView {
  value: string
  name: string
  description?: string
}

/** The host permission catalog (hub quick launcher). */
export interface PermissionCatalogView {
  options: PermissionPresetView[]
  defaultPreset: string
}

/** Quick-launcher choices applied to the created session (R7). */
export interface SessionOptions {
  agentPreset?: string
  model?: { provider: string; model: string; reasoningEffort?: string }
  permission?: string
  /** DSH 0.4+: exact target Workspace for the new session (disambiguates shared main directories). */
  workspaceId?: string
}

export interface HubState {
  sessionId: string
  workspaceKey: string
  topicSets: TopicSetView[]
  memories: MemoryView[]
  counts: { memories: number; requirements: number; episodes: number; dispatches: number; tools: number }
}

export interface MutationResult {
  status: 'ok' | 'error'
  message: string
  id?: string
  /** R59: the action needs the session opened first (cold; never resumed). */
  needsOpen?: boolean
}

/**
 * Sidebar badge projection for one session (mirrors the host SessionBadge).
 */
export type SessionBadge =
  | { kind: 'hub' }
  | { kind: 'hub-set'; topicSetId: string; topicSetTitle: string }
  | { kind: 'branch'; topicSetId: string; topicSetTitle: string; status: string }
  | { kind: 'none' }
  | { kind: 'unknown' }

export interface HubSessionView {
  sessionId: string
  title: string
  titleState?: 'provisional' | 'named' | 'user-locked' | 'deferred' | ''
  autoTitleAvailable?: boolean
  titleRepairable?: boolean
  live: boolean
  updatedAt: number
  createdAt: number
  origin: 'hub'
  cwd: string
  workspaceKey: string
  topicSetId?: string
  topicSetTitle?: string
  branches: number
  workingBranches: number
}

export interface HubBranchView {
  branchSessionId: string
  title: string
  titleState?: 'provisional' | 'named' | 'user-locked' | 'deferred' | ''
  autoTitleAvailable?: boolean
  tags: string[]
  task: string
  hubSessionId: string
  topicSetId?: string
  topicSetTitle?: string
  status: 'working' | 'idle' | 'failed'
  openDispatches: number
  dispatches: number
  groupId?: string
  lastActivityAt: number
  hubs: string[]
  shared: boolean
  /** R63: explicit human seal — never auto-reused, manual resume still allowed. */
  sealed?: boolean
}

export interface BranchFailureDetail {
  dispatchId: string
  status: string
  stage?: string
  stageLabel?: string
  category?: string
  categoryLabel?: string
  code?: string
  turnEndReason?: string
  reason: string
  /**
   * Host-synthesized reason key (`branch.failure.reason.<key>`). Unset when the
   * provider's own message is shown; unknown values fall back to `reason`.
   */
  reasonKey?: string
  /** Interpolation values for `reasonKey` (raw machine tokens only). */
  reasonParams?: Record<string, string>
  message?: string
  provider?: string
  model?: string
  retryable: boolean
  deterministic: boolean
  occurredAt: number
  partial?: string
  canResume: boolean
  needsModelChange: boolean
  /**
   * True when the host classified this failure as an interruption cut-off
   * (aborted / branch-died / silent). The panel must branch on this flag, not
   * on the localized turnEndReason text.
   */
  cutOff?: boolean
  /**
   * Machine keys (`branch.failure.suggestion.*`), never prose. The panel derives
   * its own localized list from `status` / `cutOff` / `retryable` /
   * `needsModelChange` / `canResume` and only uses this array as a transport
   * hint, so an English UI never shows the host's Chinese text.
   */
  suggestions: string[]
}

/** The 7 durable dispatch lifecycle states defined in `src/schema.ts`. */
export type DispatchStatus =
  | 'queued'
  | 'dispatched'
  | 'observed'
  | 'summarized'
  | 'delivered'
  | 'failed'
  | 'interrupted'

export interface BranchDispatchSummary {
  dispatchId: string
  status: DispatchStatus
  title?: string
  task: string
  createdAt: number
  updatedAt: number
  turnEndReason?: string
  errorCategory?: string
  errorMessage?: string
  model?: string
  capability?: string
  ignored?: boolean
}

export interface BranchQuestionSummary {
  id: string
  title: string
  question: string
  options: string[]
  severity: string
  blocking: boolean
  progress?: string
  defaultPlan?: string
  createdAt: number
}

export interface BranchDetailView {
  branchSessionId: string
  title: string
  titleState?: 'provisional' | 'named' | 'user-locked' | 'deferred' | ''
  autoTitleAvailable?: boolean
  tags: string[]
  status: 'working' | 'idle' | 'failed'
  online: boolean
  topicSetId?: string
  topicSetTitle?: string
  hubSessionId: string
  hubs: string[]
  shared: boolean
  groupId?: string
  model?: string
  capability?: string
  purpose?: string
  sealed?: boolean
  reuseCount?: number
  dispatches: number
  openDispatches: number
  lastActivityAt: number
  createdAt?: number
  failure?: BranchFailureDetail
  openQuestions: BranchQuestionSummary[]
  recentDispatches: BranchDispatchSummary[]
}

export interface SessionMessageView {
  seq: number
  role: 'user' | 'assistant' | 'tool'
  text: string
  at: number
}

export interface SessionChatView {
  sessionId: string
  title: string
  live: boolean
  messages: SessionMessageView[]
  truncated: boolean
  note?: string
}

export interface MemoryShape {
  title: string
  tags: string[]
}

export interface RunningBranchItem {
  branchSessionId: string
  title: string
  tags: string[]
  task: string
  status: 'working' | 'idle' | 'failed'
  liveRunning: boolean
  openDispatches: number
  dispatches: number
  startedAt: number
  lastActivityAt: number
  hubSessionId: string
  hubs: string[]
  shared: boolean
  topicSetId?: string
  topicSetTitle?: string
  groupId?: string
  model?: string
  capability?: string
  failureReason?: string
  failureReasonKey?: string
  failureReasonParams?: Record<string, string>
  canQuickResume?: boolean
  openQuestions?: number
  latestQuestionAt?: number
}

export interface RunningBranchesSnapshot {
  hubRunning: RunningBranchItem[]
  hubFailed?: RunningBranchItem[]
  hubCompleted?: RunningBranchItem[]
  hubRecent: RunningBranchItem[]
  workspaceRunning: RunningBranchItem[]
  workspaceFailed?: RunningBranchItem[]
  workspaceCompleted?: RunningBranchItem[]
  workspaceRecent: RunningBranchItem[]
  now: number
}

/** Injected face: host-panel calls plus navigation, built in apply(). */
export interface PanelApi {
  loadHub(cwd: string, sessionId: string): Promise<HubState>
  listMemories(cwd: string, query?: string): Promise<MemoryView[]>
  listMemoryCollections(cwd: string): Promise<MemoryCollectionView[]>
  listMemoriesByCollection(cwd: string, collectionId: string, query?: string): Promise<MemoryView[]>
  getMemoryDetail(cwd: string, id: string): Promise<MemoryDetailView | undefined>
  getHubPolicy(cwd: string): Promise<HubPolicyView>
  setHubPolicy(cwd: string, patch: { tools?: string[]; prefixes?: string[]; reset?: boolean }): Promise<MutationResult>
  cleanupStaleHubPolicy(cwd: string): Promise<MutationResult>
  getModelDefaults(cwd: string): Promise<ModelDefaultsView>
  setModelDefaults(cwd: string, patch: { hub?: ModelSelectionView | null; branch?: ModelSelectionView | null; reset?: boolean }): Promise<MutationResult>
  getModelReasoning(provider: string, model: string): Promise<ModelReasoningView>
  listSkills(cwd: string): Promise<SkillView[]>
  updateSkill(cwd: string, name: string, patch: { enabled?: boolean; description?: string }): Promise<MutationResult>
  createMemory(cwd: string, text: string, key?: string, title?: string, tags?: string[]): Promise<MutationResult>
  updateMemory(cwd: string, id: string, text: string, key?: string, title?: string, tags?: string[]): Promise<MutationResult>
  deleteMemory(cwd: string, id: string): Promise<MutationResult>
  setMemoryStatus(cwd: string, id: string, status: string): Promise<MutationResult>
  createTopicSet(cwd: string, title: string, tags?: string[], summary?: string): Promise<MutationResult>
  updateTopicSetSummary(id: string, summary: string, tags?: string[]): Promise<MutationResult>
  createTopicSetSession(cwd: string, ids: string[], options?: SessionOptions, firstMessage?: string): Promise<MutationResult>
  createHubSession(cwd: string, options?: SessionOptions, firstMessage?: string): Promise<MutationResult>
  followupTopicSet(cwd: string, topicSetId: string, text: string): Promise<MutationResult>
  listTools(cwd?: string): Promise<ToolView[]>
  editTool(id: string, patch: Record<string, unknown>): Promise<MutationResult>
  deleteTool(id: string): Promise<MutationResult>
  runTool(id: string, options?: { dryRun?: boolean; confirm?: boolean }): Promise<{
    status: 'completed' | 'failed' | 'needs-confirm'
    exitCode?: number
    stdout: string
    stderr: string
    durationMs: number
    dryRun: boolean
    command: string
    summary: string
  }>
  acceptProposal(cwd: string, id: string): Promise<MutationResult>
  declineProposal(cwd: string, id: string): Promise<MutationResult>
  sessionBadge(sessionId: string): Promise<SessionBadge>
  listHubSessions(cwd: string): Promise<HubSessionView[]>
  renameSessionTitle(cwd: string, sessionId: string, title: string): Promise<MutationResult>
  resetSessionTitle(cwd: string, sessionId: string): Promise<MutationResult>
  repairSessionTitle(cwd: string, sessionId: string): Promise<MutationResult>
  listHubBranches(cwd: string, hubSessionId: string, limit?: number): Promise<HubBranchView[]>
  listAllTopicSets(cwd: string): Promise<TopicSetView[]>
  listAllBranches(cwd: string, topicSetId?: string, limit?: number): Promise<HubBranchView[]>
  listRunningBranches(cwd: string, hubSessionId?: string, recentWindowMs?: number): Promise<RunningBranchesSnapshot>
  getBranchDetail(cwd: string, branchSessionId: string): Promise<BranchDetailView | undefined>
  resumeBranch(
    cwd: string,
    branchSessionId: string,
    options?: { retrySameModel?: boolean; provider?: string; model?: string; reasoningEffort?: string },
  ): Promise<MutationResult>
  ignoreBranchFailure(cwd: string, branchSessionId: string): Promise<MutationResult>
  readSessionMessages(sessionId: string, limit?: number): Promise<SessionChatView>
  sendSessionMessage(sessionId: string, text: string): Promise<MutationResult>
  suggestMemoryShape(text: string): Promise<MemoryShape>
  invalidateBadges(sessionId?: string): void
  openSession(sessionId: string): boolean
  /**
   * Unified native DSH conversation opener for branch sessions (shared by the
   * SuperMemory main panel's 「浏览完整内容」 and the right sidebar): opens the
   * native DSH `subagentchat` right-sidebar tab when the right sidebar is
   * mounted, and falls back to `openSession` (native DSH main conversation)
   * when invoked from the full-screen panel or DSH 0.2.
   */
  openNativeBranch(branchSessionId: string): void
  startSession(): void
  loadTopicSets(cwd: string): Promise<TopicSetView[]>
  listAgentPresets(): Promise<AgentPresetView[]>
  listModelCatalog(): Promise<ModelCatalogView>
  listPermissions(): Promise<PermissionCatalogView>
}

export interface PanelPageProps {
  useWorkspaces: <S>(selector: (state: { items: Array<{ workspaceId?: string; id?: string; path: string; title?: string; sessionIds?: readonly string[] }> }) => S) => S
  useSessions: <S>(selector: (state: { byId: Record<string, { id: string; retainedBy?: { mainView?: number } }> }) => S) => S
  t: TranslateFn
  api: PanelApi
}
