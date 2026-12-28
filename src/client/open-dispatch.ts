/**
 * Hub-session receipt signal (需求①: 点击「新会话」立即创建中枢会话).
 *
 * The shell's 新建会话 control used to pop this plugin's choice dialog (R3–R27)
 * and, after R28, merely opened the panel and switched to the hub tab — it
 * created NOTHING, so on an already-open hub tab the click had no visible
 * effect at all. Both entries now CREATE a hub session with host defaults and
 * hand the result to the panel, which renders it as the same in-place receipt
 * the composer produces (message + session id + 「打开会话」).
 *
 * A plain module-level broadcast, not a host service: the shell click can fire
 * while the panel page is not mounted (fresh panel mount defaults to the hub
 * tab), so when nobody is listening the receipt is kept as `pending` and the
 * next panel mount consumes it through {@link takePendingHubReceipt}. Zero
 * dependencies and no document/window reference at module scope, which keeps
 * the module SSR-safe and harmless inside the wrapped client bundle.
 * @module supermemory/client/open-dispatch
 */

/** One in-place launch receipt: created session id, host message, flavour. */
export interface HubSessionReceipt {
  /** Created session id; '' when creation failed (message-only receipt). */
  id: string
  /** Host confirmation / failure text, rendered verbatim. */
  message: string
  kind: 'hub' | 'sets'
}

type HubReceiptListener = (receipt: HubSessionReceipt) => void

const listeners = new Set<HubReceiptListener>()

/** The receipt a not-yet-mounted panel should show on mount. */
let pending: HubSessionReceipt | undefined

/**
 * Deliver one receipt to every live listener (each mounted panel page) and
 * keep it for the next mount when nobody is listening yet. One throwing
 * listener never blocks the others.
 */
export function publishHubReceipt(receipt: HubSessionReceipt): void {
  if (listeners.size === 0) pending = receipt
  for (const listener of [...listeners]) {
    try {
      listener(receipt)
    } catch {
      // A broken consumer is its own problem; the session already exists.
    }
  }
}

/**
 * Subscribe to receipts. Returns the unsubscribe function; call it from the
 * effect cleanup so a remount never leaks a listener.
 */
export function subscribeHubReceipt(listener: HubReceiptListener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Take the receipt published before this panel mounted (and clear it, so a
 * later remount never shows a stale creation). Undefined when there is none.
 */
export function takePendingHubReceipt(): HubSessionReceipt | undefined {
  const receipt = pending
  pending = undefined
  return receipt
}

/** Targeted main-panel tab navigation signal (e.g. right-sidebar 「管理全部分支」 → branches tab). */
export type PanelNavTarget = 'hub' | 'sets' | 'branches' | 'memories' | 'tools' | 'settings'

type PanelNavListener = (target: PanelNavTarget) => void

const navListeners = new Set<PanelNavListener>()
let pendingNav: PanelNavTarget | undefined

export function publishPanelNav(target: PanelNavTarget): void {
  if (navListeners.size === 0) pendingNav = target
  for (const listener of [...navListeners]) {
    try {
      listener(target)
    } catch {
      // Isolated consumer
    }
  }
}

export function subscribePanelNav(listener: PanelNavListener): () => void {
  navListeners.add(listener)
  return () => { navListeners.delete(listener) }
}

export function takePendingPanelNav(): PanelNavTarget | undefined {
  const target = pendingNav
  pendingNav = undefined
  return target
}

/** Discard any queued panel-tab intent when panel navigation could not proceed. */
export function clearPendingPanelNav(): void {
  pendingNav = undefined
}

/** Minimal panel API slice required by the global New-session action. */
export interface LaunchNewHubSessionApi {
  createHubSession(
    cwd: string,
    options?: Record<string, unknown>,
    firstMessage?: string,
  ): Promise<{ status: string; message: string; id?: string }>
  /** Returns false when the shell cannot navigate (e.g. `uiWorkspace` unavailable). */
  openSession?(sessionId: string): boolean | void
  startSession?(): void
}

/**
 * Create a new hub session and open its conversation tab directly (instead of
 * jumping into the SuperMemory panel). Falls back to revealing the panel only
 * when creation fails (so the actionable error receipt is visible) or when the
 * shell does not expose `openSession` / `openSession` reports failure.
 */
export async function launchNewHubSession(input: {
  api: LaunchNewHubSessionApi
  workspace: string
  workspaceId?: string
  selectPanel?: () => boolean
  onCreated?: (sessionId: string) => void
}): Promise<{ opened: 'session' | 'panel' | 'fallback'; sessionId?: string }> {
  const { api, workspace, workspaceId, selectPanel, onCreated } = input
  const options = workspaceId ? { workspaceId } : {}
  try {
    const result = await api.createHubSession(workspace, options, '')
    if (result && result.status === 'ok' && result.id) {
      onCreated?.(result.id)
      if (typeof api.openSession === 'function') {
        let opened = false
        try {
          opened = api.openSession(result.id) !== false
        } catch {
          opened = false
        }
        if (opened) {
          return { opened: 'session', sessionId: result.id }
        }
      }
      publishHubReceipt({ id: result.id, message: result.message, kind: 'hub' })
      if (typeof selectPanel === 'function' && selectPanel() === true) {
        return { opened: 'panel', sessionId: result.id }
      }
      return { opened: 'fallback', sessionId: result.id }
    }
    publishHubReceipt({
      id: '',
      message: result?.message || '创建中枢会话失败',
      kind: 'hub',
    })
    if (typeof selectPanel === 'function' && selectPanel() === true) {
      return { opened: 'panel' }
    }
    api.startSession?.()
    return { opened: 'fallback' }
  } catch (error) {
    publishHubReceipt({
      id: '',
      message: '创建中枢会话失败：' + String(error instanceof Error ? error.message : error),
      kind: 'hub',
    })
    if (typeof selectPanel === 'function' && selectPanel() === true) {
      return { opened: 'panel' }
    }
    api.startSession?.()
    return { opened: 'fallback' }
  }
}

/**
 * Exact accessible names of the shell's GLOBAL New-session controls (sidebar
 * collapsed icon button + sidebar new-session row), in zh and en plus common
 * variants. Anchored on purpose so session titles containing 「新会话」
 * (e.g. `10-SuperMemory · 新会话`), their `⋯` menus (`会话“10-SuperMemory · 新会话”的操作`),
 * and conversation fork buttons (`在新对话中分支`) can NEVER match.
 */
const NEW_SESSION_CONTROL = /^(?:(?:新建|新的?)\s*会话|新建对话|新对话|new\s+(?:session|chat|conversation))$/i

/** Trailing keyboard shortcut hint appended inside the sidebar New-session row (e.g. `新会话 Ctrl + N`, `New Session ⌘ N`). */
const TRAILING_SHORTCUT = /(?:\s+(?:ctrl|cmd|command|meta|alt|option|shift|⌘|⌃|⌥|⇧)(?:\s*\+\s*|\s+)[a-z0-9]+)+$/i

/**
 * A workspace ROW's own action ("在“X”中新建会话" / "New session in X"): that
 * control belongs to one workspace the overlay cannot see, so it keeps the
 * shell's own behaviour — intercepting it here would create the session in the
 * MAIN-VIEW workspace instead of the clicked one.
 */
const PER_WORKSPACE_ACTION = /^(?:在.*中\s*(?:新建|新的?)\s*(?:会话|对话)|new\s+(?:session|chat|conversation)\s+in\b)/i

/** Normalize one candidate label (trim, collapse whitespace, strip shortcut badge). */
export function normalizeNewSessionLabel(value: string): string {
  const collapsed = value.replace(/\s+/g, ' ').trim()
  if (!collapsed) return ''
  return collapsed.replace(TRAILING_SHORTCUT, '').trim()
}

/** Whether a label explicitly refers to a per-workspace `+` New-session action. */
export function isPerWorkspaceNewSessionAction(value: string): boolean {
  const normalized = normalizeNewSessionLabel(value)
  return Boolean(normalized) && PER_WORKSPACE_ACTION.test(normalized)
}

/** Whether an accessible name/value describes the shell's global New-session control. */
export function isNewSessionControl(value: string): boolean {
  const normalized = normalizeNewSessionLabel(value)
  if (!normalized) return false
  if (PER_WORKSPACE_ACTION.test(normalized)) return false
  return NEW_SESSION_CONTROL.test(normalized)
}
