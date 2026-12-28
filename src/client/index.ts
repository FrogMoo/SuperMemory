/**
 * SuperMemory client half (browser): mounts the panel remote (host half in
 * src/panel.ts), registers the left-sidebar "超级记忆" panel launcher, the
 * main-column panel page (hub session by default; topic sets and their
 * sessions at the second level; memory browsing/management; composite-tool
 * editing), the New-session entry (the shell's 新建会话 control CREATES a hub
 * session immediately with host defaults and shows the in-place receipt — no
 * dialog, no choice step; 需求①), and a 「分支」 badge on topic-set sessions in
 * the sidebar (hub vs branch at a glance).
 * @module supermemory/client
 */
import type { Context } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { PANEL_REMOTE } from './remote.ts'
import { en, NS, zh } from './locales.ts'
import { SupermemoryIcon } from './icon.tsx'
import { SupermemoryPanelPage } from './panel-page.tsx'
import type { BranchDetailView, HubBranchView, HubPolicyView, HubSessionView, MemoryCollectionView, MemoryDetailView, MemoryShape, MemoryView, ModelDefaultsView, ModelReasoningView, MutationResult, PanelApi, RunningBranchesSnapshot, SessionBadge, SessionChatView, SkillView, TopicSetView } from './panel-page.tsx'
import { NewSessionChoice } from './new-session.tsx'
import { SupermemorySessionBadge, invalidateBadge } from './session-badge.tsx'
import { resetBadgeCache } from './badge-cache.ts'
import { setPluginActive } from './plugin-state.ts'
import { attachChatCards } from './chat-card.tsx'
import { attachRightSidebar, nativeSidebarChatAddress } from './right-sidebar.tsx'
import { clearPendingPanelNav, publishPanelNav, type PanelNavTarget } from './open-dispatch.ts'
import { recentWorkspaceOf, workspaceIdentityOf, type WorkspaceSnapshotItem } from './panel/row-helpers.ts'

export const name = 'dsh-supermemory-client'

/** Services this client half needs. */
export const inject = ['slots', 'locale', 'remote', 'uiWorkspace']

/** The panel id shared by the sidebar launcher and the main-slot key. */
const PANEL_ID = 'supermemory' as MainPanelId

type Translator = (key: string, params?: Record<string, string | number>) => string

/** Unwrap one RemoteResult, throwing a readable error on failure. */
function unwrap<T>(result: RemoteResult<T>): T {
  if (result.ok) return result.value
  const failure = result.error as RemoteFailure
  throw new Error(failure?.message ?? 'remote call failed')
}

type RemoteNamespace = Record<string, ((...args: unknown[]) => Promise<RemoteResult<unknown>>)>

function readPanelNamespace(ctx: Context): RemoteNamespace | undefined {
  try {
    // Cordis 4.2.2+ normalizes associated service names to `:` (`remote:supermemoryPanel`);
    // fall back to the legacy `.` spelling for older Cordis hosts and test mocks.
    return (ctx.get('remote:supermemoryPanel') ?? ctx.get('remote.supermemoryPanel')) as RemoteNamespace | undefined
  } catch {
    return undefined
  }
}

/**
 * Build the panel API the components use: every host-panel call goes through
 * the mounted remote namespace; navigation goes through uiWorkspace.
 */
function buildApi(
  ctx: Context,
  openNativeBranch: (branchSessionId: string) => void,
  onTransportFailure?: () => void,
): PanelApi | undefined {
  const initialNamespace = readPanelNamespace(ctx)
  if (!initialNamespace) return undefined
  const call = async <T>(method: string, ...args: unknown[]): Promise<T> => {
    const namespace = readPanelNamespace(ctx) ?? initialNamespace
    const fn = namespace[method]
    if (typeof fn !== 'function') throw new Error(`supermemoryPanel.${method} unavailable`)
    try {
      const result = await fn(...args) as RemoteResult<T>
      if (!result || result.ok !== true) onTransportFailure?.()
      return unwrap(result)
    } catch (error) {
      onTransportFailure?.()
      throw error
    }
  }
  return {
    loadHub: (cwd, sessionId) => call('hubState', cwd, sessionId),
    listMemories: (cwd, query) => call('listMemories', cwd, query, 200),
    createMemory: (cwd, text, key, title, tags) => call('createMemory', cwd, text, key, title, tags),
    updateMemory: (cwd, id, text, key, title, tags) => call('updateMemory', cwd, id, text, key, title, tags),
    deleteMemory: (cwd, id) => call('deleteMemory', cwd, id),
    setMemoryStatus: (cwd, id, status) => call('setMemoryStatus', cwd, id, status),
    // R30 需求②: 记忆页签两级页——集合卡片统计 / 集合内条目 / 记忆详情（含历史版本）。
    listMemoryCollections: (cwd) => call<MemoryCollectionView[]>('listMemoryCollections', cwd),
    listMemoriesByCollection: (cwd, collectionId, query) => call<MemoryView[]>('listMemoriesByCollection', cwd, collectionId, query, 200),
    getMemoryDetail: (cwd, id) => call<MemoryDetailView | undefined>('getMemoryDetail', cwd, id),
    // R36 需求②: 「设置 → 中枢权限」——白名单快照 / 保存（含 reset）。
    getHubPolicy: (cwd) => call<HubPolicyView>('getHubPolicy', cwd),
    setHubPolicy: (cwd, patch) => call<MutationResult>('setHubPolicy', cwd, patch),
    cleanupStaleHubPolicy: (cwd) => call<MutationResult>('cleanupStaleHubPolicy', cwd),
    // R41 需求①b: 设置页签的默认模型（中枢会话 / 分支会话）。
    getModelDefaults: (cwd) => call<ModelDefaultsView>('getModelDefaults', cwd),
    setModelDefaults: (cwd, patch) => call<MutationResult>('setModelDefaults', cwd, patch),
    // R61: exact-route reasoning efforts (settings UI).
    getModelReasoning: (provider, model) => call<ModelReasoningView>('getModelReasoning', provider, model),
    // R45: 设置页签「已生成的 skills」——快照 / 启用停用 / 改路由描述。
    listSkills: (cwd) => call<SkillView[]>('listSkills', cwd),
    updateSkill: (cwd, name, patch) => call<MutationResult>('updateSkill', cwd, name, patch),
    createTopicSet: (cwd, title, tags, summary) => call('createTopicSet', cwd, title, tags, summary),
    listHubSessions: (cwd) => call<HubSessionView[]>('listHubSessions', cwd),
    // R59 Phase 1b-2: 会话标题管理。
    renameSessionTitle: (cwd, sessionId, title) => call<MutationResult>('renameSessionTitle', cwd, sessionId, title),
    resetSessionTitle: (cwd, sessionId) => call<MutationResult>('resetSessionTitle', cwd, sessionId),
    repairSessionTitle: (cwd, sessionId) => call<MutationResult>('repairSessionTitle', cwd, sessionId),
    // R19 协同②: the hub's branch association (read model over dispatches).
    listHubBranches: (cwd, hubSessionId, limit) => call<HubBranchView[]>('listHubBranches', cwd, hubSessionId, limit),
    // R30 需求③: the hub manages EVERY topic set (archived included) and sees
    // every branch session across sets (optionally filtered to one set).
    listAllTopicSets: (cwd) => call<TopicSetView[]>('listAllTopicSets', cwd),
    listAllBranches: (cwd, topicSetId, limit) => call<HubBranchView[]>('listAllBranches', cwd, topicSetId, limit),
    listRunningBranches: (cwd, hubSessionId, recentWindowMs) => call<RunningBranchesSnapshot>('listRunningBranches', cwd, hubSessionId, recentWindowMs),
    getBranchDetail: (cwd, branchSessionId) => call<BranchDetailView | undefined>('getBranchDetail', cwd, branchSessionId),
    resumeBranch: (cwd, branchSessionId, options) => call<MutationResult>('resumeBranch', cwd, branchSessionId, options),
    ignoreBranchFailure: (cwd, branchSessionId) => call<MutationResult>('ignoreBranchFailure', cwd, branchSessionId),
    // R19 需求⑤: in-panel conversation (host reads sessionQuery.readSurface).
    readSessionMessages: (sessionId, limit) => call<SessionChatView>('readSessionMessages', sessionId, limit),
    sendSessionMessage: (sessionId, text) => call<MutationResult>('sendSessionMessage', sessionId, text),
    suggestMemoryShape: (text) => call<MemoryShape>('suggestMemoryShape', text),
    // R18 需求③: the badge cache is module-level; a hub refresh / dispatch receipt
    // is exactly when topic-set membership may have changed, so the panel asks
    // for a re-read instead of leaving a stale hub badge in the sidebar.
    invalidateBadges: (sessionId) => { invalidateBadge(sessionId) },
    updateTopicSetSummary: (id, summary, tags) => call('updateTopicSetSummary', id, summary, tags),
    createTopicSetSession: (cwd, ids, options, firstMessage) => call('createTopicSetSession', cwd, ids, options, firstMessage),
    createHubSession: (cwd, options, firstMessage) => call('createHubSession', cwd, options, firstMessage),
    followupTopicSet: (cwd, topicSetId, text) => call('followupTopicSet', cwd, topicSetId, text),
    listTools: (cwd) => call('listTools', cwd),
    editTool: (id, patch) => call('editTool', id, patch),
    deleteTool: (id) => call('deleteTool', id),
    // R50: 统一能力的执行面（默认预演）与提案接受/拒绝。
    runTool: (id, options) => call('runTool', id, options),
    acceptProposal: (cwd, id) => call<MutationResult>('acceptProposal', cwd, id),
    declineProposal: (cwd, id) => call<MutationResult>('declineProposal', cwd, id),
    listAgentPresets: () => call('listAgentPresets'),
    listModelCatalog: () => call('listModelCatalog'),
    listPermissions: () => call('listPermissions'),
    sessionBadge: (sessionId) => call<SessionBadge>('sessionBadge', sessionId),
    // The shell owns both navigations; a missing service must not throw inside
    // a click handler (ctx.get is typed as possibly-undefined), and returns
    // false so callers like `launchNewHubSession` can fall back cleanly.
    openSession: (sessionId) => {
      try {
        const ui = ctx.get('uiWorkspace')
        if (typeof ui?.openSession !== 'function') return false
        ui.openSession(sessionId as never)
        return true
      } catch {
        return false
      }
    },
    openNativeBranch,
    startSession: () => { ctx.get('uiWorkspace')?.startSession() },
    loadTopicSets: (cwd) => call('listTopicSets', cwd) as Promise<TopicSetView[]>,
  }
}

/**
 * Resolve the workspace a click-created hub session should live in.
 *
 * The MAIN-VIEW session's own cwd wins: with more than one workspace open,
 * `workspaces.items[0].path` points the session (and every later write) at the
 * wrong project. When no main-view session is active (e.g. welcome view or
 * panel visible), we mirror DSH 0.4's `recentWorkspace` (most recently updated
 * session / workspace) and the panel's remembered workspace selection instead
 * of reading non-existent snapshot fields.
 */
function resolveWorkspaceTarget(ctx: Context, targetSessionId?: string): { cwd: string; workspaceId: string } {
  let cwd = ''
  let sessionId = targetSessionId || ''
  const panelVisible = !targetSessionId
    && typeof document !== 'undefined'
    && typeof document.querySelector === 'function'
    && document.querySelector('[data-sm-panel]') !== null
  let sessionsById: Record<string, { id?: unknown; retainedBy?: { mainView?: number }; cwd?: unknown; header?: { cwd?: unknown }; updatedAt?: unknown }> = {}
  try {
    const sessions = ctx.get('sessions') as
      | { list?: { getSnapshot?: () => { byId?: typeof sessionsById } } }
      | undefined
    sessionsById = sessions?.list?.getSnapshot?.()?.byId ?? {}
    if (!panelVisible) {
      if (targetSessionId) {
        const direct = sessionsById[targetSessionId]
        const directCwd = direct?.cwd ?? direct?.header?.cwd
        if (typeof directCwd === 'string' && directCwd) cwd = directCwd
      }
      if (!cwd) {
        for (const [id, session] of Object.entries(sessionsById)) {
          if ((session?.retainedBy?.mainView ?? 0) <= 0) continue
          if (!sessionId) sessionId = String(session.id ?? id)
          const found = session.cwd ?? session.header?.cwd
          if (typeof found === 'string' && found) {
            cwd = found
            break
          }
        }
      }
    }
  } catch {
    // The service is absent on older shells; fall through to the workspace list.
  }
  try {
    const workspaces = ctx.get('workspaces') as
      | { list?: { getSnapshot?: () => { items?: readonly WorkspaceSnapshotItem[] } } }
      | undefined
    const snap = workspaces?.list?.getSnapshot?.()
    const items = snap?.items ?? []
    if (sessionId) {
      const matched = items.find((item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(sessionId))
      if (matched) {
        return {
          cwd: cwd || (typeof matched.path === 'string' ? matched.path : ''),
          workspaceId: workspaceIdentityOf(matched),
        }
      }
      // Do not guess another workspace's path when multiple workspaces are open
      // and the target session's workspace could not be identified.
      if (items.length === 1 && typeof items[0]?.path === 'string' && items[0].path) {
        return { cwd: cwd || items[0].path, workspaceId: workspaceIdentityOf(items[0]) }
      }
      return { cwd, workspaceId: '' }
    }
    const readRemembered = (): { cwd: string; workspaceId: string } | undefined => {
      try {
        if (typeof localStorage === 'undefined') return undefined
        const rememberedId = (localStorage.getItem('sm-panel-ws-id') || '').trim()
        const rememberedPath = (localStorage.getItem('sm-panel-ws') || '').trim()
        const remembered = (rememberedId ? items.find((item) => workspaceIdentityOf(item) === rememberedId) : undefined)
          ?? (rememberedPath ? items.find((item) => item.path === rememberedPath) : undefined)
        if (remembered && typeof remembered.path === 'string' && remembered.path) {
          return { cwd: remembered.path, workspaceId: workspaceIdentityOf(remembered) }
        }
      } catch { /* private mode / non-browser */ }
      return undefined
    }
    if (panelVisible) {
      const remembered = readRemembered()
      if (remembered) return remembered
    }
    // No main-view session (e.g. welcome view): mirror DSH 0.4's
    // `recentWorkspace(items, sessions.byId)`, then fall back to the panel's
    // remembered workspace selection before `items[0]`.
    const recent = recentWorkspaceOf(items, sessionsById)
    if (recent) return { cwd: recent.path, workspaceId: recent.workspaceId }
    const remembered = readRemembered()
    if (remembered) return remembered
    for (const item of items) {
      if (typeof item?.path === 'string' && item.path) return { cwd: item.path, workspaceId: workspaceIdentityOf(item) }
    }
  } catch {
    // The service is absent on older shells; '' makes the entry defer to the shell.
  }
  return { cwd, workspaceId: '' }
}

function resolveCwd(ctx: Context, targetSessionId?: string): string {
  return resolveWorkspaceTarget(ctx, targetSessionId).cwd
}

/**
 * Open the SuperMemory panel in the shell's main column — the same
 * `layout.selectPanel(PANEL_ID)` call the shell's plugin-manager makes.
 *
 * The shell provides the layout service as a reflected value and its own
 * plugins read it as `ctx.layout`; `ctx.get('layout')` is the abstracted form.
 * Both are tried, because the reflected property is the verified one while
 * `get` keeps this working if the property is renamed. Returns false when
 * neither is usable, so the caller can fall back to opening the created
 * session directly — never a dead click.
 */
interface LayoutLike {
  selectPanel?: (id: string | null) => unknown
}

function selectSuperPanel(ctx: Context, injectedLayout?: LayoutLike, targetTab?: PanelNavTarget): boolean {
  try {
    const holder = ctx as unknown as {
      layout?: LayoutLike
      root?: { get?: (name: string) => unknown; layout?: LayoutLike }
    }
    const layout = injectedLayout
      ?? holder.layout
      ?? (ctx.get('layout') as LayoutLike | undefined)
      ?? holder.root?.layout
      ?? (holder.root?.get?.('layout') as LayoutLike | undefined)
    const select = layout?.selectPanel
    if (typeof select !== 'function') return false
    if (targetTab) publishPanelNav(targetTab)
    void Promise.resolve(select.call(layout, PANEL_ID)).catch(() => {
      if (targetTab) clearPendingPanelNav()
      try {
        ctx.get('uiWorkspace')?.startSession()
      } catch {
        // Older shell: nothing else to fall back to.
      }
    })
    return true
  } catch {
    if (targetTab) clearPendingPanelNav()
    return false
  }
}

function disposeHandle(handle: unknown): void {
  if (typeof handle === 'function') {
    try { void Promise.resolve((handle as () => unknown)()).catch(() => {}) } catch { /* isolated disposer */ }
  } else if (handle && typeof (handle as { dispose?: () => unknown }).dispose === 'function') {
    try { void Promise.resolve((handle as { dispose: () => unknown }).dispose()).catch(() => {}) } catch { /* isolated disposer */ }
  }
}

const ACTIVE_PROBE_MS = 3000
const INACTIVE_PROBE_MS = 5000
const CONFIRM_FAILURE_MS = 500
const FAST_PROBE_MS = 200
const FAILURE_THRESHOLD = 2

/**
 * Register the SuperMemory surfaces. Every registration is defensive: a
 * failure in one contribution must not take down the others (or the boot).
 *
 * Host-liveness sync: DSH builds the client bundle graph once at startup, so
 * disabling the host plugin (via Plugin Manager or `config.enabled = false`)
 * unregisters the host `supermemoryPanel` service without necessarily stopping
 * this browser fiber. A lightweight `ping` watchdog dynamically unmounts ALL
 * client UI surfaces (sidebar launcher, 「中枢/分支/话题集」 badges, main panel,
 * new-session interceptor, chat cards, right sidebar + header button) when the
 * host plugin is off, and cleanly remounts them if re-enabled.
 * @param ctx - browser root context.
 */
export async function apply(ctx: Context): Promise<void> {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'supermemory: dictionaries')

  // Mount the panel remote (host descriptors registered in src/panel.ts) and
  // retain its disposer so client fiber disposal cleanly unmounts it.
  let unmountRemote: (() => unknown) | undefined
  try {
    const remote = ctx.get('remote') as { $mount: (contribution: unknown) => Promise<() => unknown> } | undefined
    if (remote && typeof remote.$mount === 'function') {
      unmountRemote = await remote.$mount(PANEL_REMOTE)
    }
  } catch (error) {
    console.error('supermemory: panel remote mount failed', error)
  }

  // Capture optional DSH 0.3 `sidebarRight` service so `api.openNativeBranch`
  // works identically from BOTH the SuperMemory main panel and the right sidebar.
  type SidebarRightLike = NonNullable<Context['sidebarRight']>
  let sidebarRightService: SidebarRightLike | undefined
  const openNativeBranch = (branchSessionId: string): void => {
    const id = String(branchSessionId ?? '').trim()
    if (!id) return
    const sr = sidebarRightService
      ?? ((ctx as unknown as { sidebarRight?: SidebarRightLike }).sidebarRight)
      ?? (ctx.get('sidebarRight') as SidebarRightLike | undefined)
    if (sr && typeof sr.openResource === 'function') {
      const mountedSnapshot = sr.mounted?.getSnapshot?.()
      // Only open inside the right sidebar when it is actually mounted (or the
      // host doesn't expose `mounted`). When called from the full-screen
      // SuperMemory main panel, `mounted` is undefined, so fall through to
      // `uiWorkspace.openSession(id)` which opens DSH's native conversation directly.
      if (!sr.mounted || mountedSnapshot !== undefined) {
        try {
          sr.openResource(nativeSidebarChatAddress(id), { kind: 'subagentchat' })
          return
        } catch (error) {
          console.error('supermemory: native right-sidebar conversation open failed; falling back to openSession', error)
        }
      }
    }
    ctx.get('uiWorkspace')?.openSession(id as never)
  }

  let scheduleFastProbe: (() => void) | undefined
  const api = buildApi(ctx, openNativeBranch, () => { scheduleFastProbe?.() })
  if (!api) {
    console.error('supermemory: panel remote unavailable; the panel stays empty')
    setPluginActive(false)
    resetBadgeCache()
    disposeHandle(unmountRemote)
    return
  }
  const t: Translator = (key, params) => {
    const bound = ctx.locale.bind(NS)
    return bound(key, params as never)
  }

  // Capture optional `layout` / `sidebarRight` services via Cordis injection:
  // in Cordis 4, reflected services not listed in root `inject` only bind inside
  // an injected scope (fixing dead clicks on `selectPanel`).
  let layoutService: LayoutLike | undefined
  const serviceHandles: unknown[] = []
  const injectable = ctx as unknown as {
    inject?: (deps: readonly string[], callback: (scope: Context) => void) => unknown
  }
  if (typeof injectable.inject === 'function') {
    try {
      serviceHandles.push(injectable.inject(['layout'], (scope) => {
        const found = ((scope as unknown as { layout?: LayoutLike }).layout ?? scope.get('layout')) as LayoutLike | undefined
        layoutService = found
        scope.effect(() => () => {
          if (layoutService === found) layoutService = undefined
        }, 'supermemory: layout ref')
      }))
    } catch (error) {
      console.error('supermemory: layout binding registration failed', error)
    }
    try {
      serviceHandles.push(injectable.inject(['sidebarRight'], (scope) => {
        const found = ((scope as unknown as { sidebarRight?: SidebarRightLike }).sidebarRight ?? scope.get('sidebarRight')) as SidebarRightLike | undefined
        sidebarRightService = found
        scope.effect(() => () => {
          if (sidebarRightService === found) sidebarRightService = undefined
        }, 'supermemory: sidebarRight ref')
      }))
    } catch (error) {
      console.error('supermemory: sidebarRight binding registration failed', error)
    }
  }

  /**
   * Mount every client UI surface independently and return a single disposer
   * that cleanly tears them all down when the host plugin is disabled.
   */
  const mountSurfaces = (): (() => void) => {
    const disposers: Array<() => void> = []
    const contribute = (label: string, attach: () => unknown): void => {
      try {
        const handle = attach()
        if (handle !== undefined) disposers.push(() => disposeHandle(handle))
      } catch (error) {
        console.error(`supermemory: ${label} registration failed`, error)
      }
    }

    // 0. hub↔branch collapsible chat cards in conversation view.
    contribute('chat card', () => attachChatCards(ctx))

    // 1. the left-sidebar launcher, beside the plugin/automation panel rows.
    contribute('panel launcher', () => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: PANEL_ID,
      order: 25,
      locale: NS,
      label: () => t('panel'),
    }, SupermemoryIcon as never)))

    // 2. the main-column panel page (hub session by default).
    contribute('panel page', () => ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: PANEL_ID,
      locale: NS,
      inject: () => ({ api }),
    }, SupermemoryPanelPage as never)))

    // 3. the New-session entry: intercepts the global 新会话 control, creates a
    //    hub session with workspace defaults, and opens the new conversation
    //    tab directly via `api.openSession(id)` (no jump to the SuperMemory panel).
    contribute('new-session entry', () => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay',
      id: 'supermemory-new-session',
      order: 30,
      locale: NS,
      inject: () => ({
        api,
        cwd: () => resolveCwd(ctx),
        workspaceId: () => resolveWorkspaceTarget(ctx).workspaceId,
        selectPanel: () => selectSuperPanel(ctx, layoutService),
      }),
    }, NewSessionChoice as never)))

    // 4. the sidebar session-row badge (「分支」/「话题集」/「中枢」).
    contribute('session badge', () => {
      const dispose = ctx.slots.inject('sidebar.session.row.trailing', () => ctx.slots.register({
        name: 'sidebar.session.row.trailing',
        id: 'supermemory-branch',
        order: 30,
        locale: NS,
        inject: () => ({ api }),
      }, SupermemorySessionBadge as never))
      // Re-validate cached badges on plugin mount/re-enable so rows recover
      // their badges immediately without a full reload.
      invalidateBadge()
      return dispose
    })

    // 5. DSH 0.3 right-sidebar page + session-header utility button.
    contribute('right sidebar running branches', () => attachRightSidebar(ctx, {
      api,
      t,
      resolveCwd: (sessionId) => resolveCwd(ctx, sessionId),
      selectPanel: (targetTab) => selectSuperPanel(ctx, layoutService, targetTab),
    }))

    let cleaned = false
    return () => {
      if (cleaned) return
      cleaned = true
      for (let i = disposers.length - 1; i >= 0; i -= 1) {
        try { disposers[i]() } catch { /* isolated disposer */ }
      }
      disposers.length = 0
    }
  }

  /** Probe whether the host SuperMemory plugin is currently active. */
  const probeHost = async (): Promise<boolean> => {
    const namespace = readPanelNamespace(ctx)
    const ping = namespace?.ping
    if (typeof ping !== 'function') return false
    try {
      const result = await ping() as RemoteResult<{ enabled?: unknown }> | undefined
      if (!result || result.ok !== true) return false
      const value = result.value as { enabled?: unknown } | undefined
      return value?.enabled !== false
    } catch {
      return false
    }
  }

  let disposed = false
  let mountedDisposer: (() => void) | undefined
  let consecutiveFailures = 0
  let probeTimer: ReturnType<typeof setTimeout> | undefined
  let probing = false
  let pendingFastProbe = false

  const clearProbeTimer = (): void => {
    if (probeTimer !== undefined) {
      if (typeof clearTimeout === 'function') clearTimeout(probeTimer)
      probeTimer = undefined
    }
  }

  const activate = (): void => {
    if (disposed || mountedDisposer) return
    setPluginActive(true)
    mountedDisposer = mountSurfaces()
  }

  const deactivate = (): void => {
    setPluginActive(false)
    resetBadgeCache()
    const current = mountedDisposer
    mountedDisposer = undefined
    if (current) {
      try { current() } catch { /* isolated disposer */ }
    }
  }

  const scheduleProbe = (delayMs: number): void => {
    if (disposed || typeof setTimeout !== 'function') return
    clearProbeTimer()
    probeTimer = setTimeout(() => {
      probeTimer = undefined
      void runProbe()
    }, Math.max(1, delayMs))
    // Never keep a Node.js headless smoke process alive because of the watchdog.
    const unrefable = probeTimer as unknown as { unref?: () => void }
    if (typeof unrefable.unref === 'function') unrefable.unref()
  }

  const runProbe = async (): Promise<void> => {
    if (disposed) return
    if (probing) {
      pendingFastProbe = true
      return
    }
    if (typeof document !== 'undefined' && document.hidden) {
      scheduleProbe(mountedDisposer ? ACTIVE_PROBE_MS : INACTIVE_PROBE_MS)
      return
    }
    probing = true
    try {
      const alive = await probeHost()
      if (disposed) return
      if (alive) {
        consecutiveFailures = 0
        activate()
        scheduleProbe(ACTIVE_PROBE_MS)
      } else if (mountedDisposer) {
        consecutiveFailures += 1
        if (consecutiveFailures >= FAILURE_THRESHOLD) {
          deactivate()
          scheduleProbe(INACTIVE_PROBE_MS)
        } else {
          scheduleProbe(CONFIRM_FAILURE_MS)
        }
      } else {
        scheduleProbe(INACTIVE_PROBE_MS)
      }
    } finally {
      probing = false
      if (!disposed && pendingFastProbe) {
        pendingFastProbe = false
        scheduleProbe(FAST_PROBE_MS)
      }
    }
  }

  scheduleFastProbe = () => {
    if (disposed || !mountedDisposer) return
    if (probing) {
      pendingFastProbe = true
      return
    }
    scheduleProbe(FAST_PROBE_MS)
  }

  const onWake = (): void => {
    if (disposed) return
    if (typeof document !== 'undefined' && document.hidden) return
    scheduleProbe(FAST_PROBE_MS)
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', onWake)
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onWake)
  }

  ctx.effect(() => () => {
    disposed = true
    scheduleFastProbe = undefined
    clearProbeTimer()
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('focus', onWake)
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onWake)
    }
    deactivate()
    for (let i = serviceHandles.length - 1; i >= 0; i -= 1) {
      disposeHandle(serviceHandles[i])
    }
    serviceHandles.length = 0
    disposeHandle(unmountRemote)
    unmountRemote = undefined
  }, 'supermemory: client lifecycle')

  // Initial host-liveness check: when the host plugin is active, mount every
  // surface immediately before apply() resolves; when already disabled, stay
  // hidden and keep watching so re-enabling restores the UI automatically.
  const initialAlive = await probeHost()
  if (disposed) return
  if (initialAlive) {
    activate()
    scheduleProbe(ACTIVE_PROBE_MS)
  } else {
    deactivate()
    scheduleProbe(INACTIVE_PROBE_MS)
  }
}
