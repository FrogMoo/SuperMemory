/**
 * DSH 0.3 right-sidebar page + session-header shortcut for monitoring and
 * opening SuperMemory branch sessions.
 *
 * - Registers a singleton right-sidebar tab (`sidebarRightTabs` +
 *   `sidebar.right.pane.tab`) titled 「超级记忆」 with a guide entry.
 * - Registers a compact session-header utility button
 *   (`conversation.session.header.utilities`) showing a live running count and
 *   opening/focusing the right-sidebar tab in one click.
 * - Shows ALL branches dispatched by the current hub (default, with 1-click
 *   toggle to the whole workspace), cleanly grouped into:
 *     1. 运行中 (`working`, with live elapsed timer)
 *     2. 失败待处理 (`failed`, with inline quick resume / two-step ignore)
 *     3. 已完成 (`idle`, every completed branch dispatched by this hub)
 * - Clicking any branch opens it using DSH's NATIVE right-sidebar conversation
 *   viewer (`dsh-resource://subagentchat/session/<id>`), giving real-time token
 *   streaming, native markdown/tool/approval rendering, and native follow-up
 *   input instead of a custom chat re-implementation.
 *
 * Gracefully no-ops on DSH 0.2 shells that do not expose `sidebarRight` /
 * `sidebarRightTabs`.
 * @module supermemory/client/right-sidebar
 */
import type { Context } from '@deepseek-ai/cordis'
import { createElement as h, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { NS } from './locales.ts'
import { isPluginActive, subscribePluginActive } from './plugin-state.ts'
import { SupermemoryIcon } from './icon.tsx'
import type { PanelNavTarget } from './open-dispatch.ts'
import { renderBranchDetail } from './panel/branch-detail.ts'
import { failureReasonText, mustSwitchModelOf } from './panel/failure-view.ts'
import { createQuickBranchActions, loadBranchDetailGuarded, runSingleFlight } from './panel/mutation-lock.ts'
import { branchAgo } from './panel/primitives.ts'
import { branchSnapshotSignature, isInteractiveClickTarget, resolveWorkspaceCwdFromSnapshot } from './panel/row-helpers.ts'
export { resolveWorkspaceCwdFromSnapshot } from './panel/row-helpers.ts'
import { installCss } from './panel/styles.ts'
import type {
  BranchDetailView,
  ModelCatalogView,
  PanelApi,
  RunningBranchItem,
  RunningBranchesSnapshot,
  TranslateFn,
} from './panel/types.ts'

/** Unique provider/slot key for the right-sidebar tab body. */
export const RIGHT_BRANCHES_ID = '@frogmoo/dsh-supermemory/running-branches'

/** Tab kind passed to `ctx.sidebarRight.openTab(...)`. */
export const RIGHT_BRANCHES_KIND = 'supermemory-running-branches'

/** Built-in DSH 0.3 resource URI that renders a native conversation inside the right sidebar. */
export function nativeSidebarChatAddress(sessionId: string): string {
  return `dsh-resource://subagentchat/session/${encodeURIComponent(sessionId)}`
}

const RIGHT_CSS_ID = 'dsh-supermemory-right-sidebar-css'
const ACTIVE_POLL_MS = 2500
const IDLE_POLL_MS = 10_000
const RECENT_WINDOW_MS = 10 * 60_000

export const RIGHT_SIDEBAR_CSS = `
@keyframes sm-rb-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.82)}}

/* ---- session header utility trigger ---- */
.sm-rb-hdr-btn{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);font-family:inherit;font-size:12px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease,border-color .12s ease}
.sm-rb-hdr-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-rb-hdr-btn[data-active="true"]{color:var(--dsw-alias-label-primary,#f9fafb);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 35%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 10%,transparent)}
.sm-rb-hdr-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-state-success-primary,#22c55e);animation:sm-rb-pulse 1.6s ease-in-out infinite}
.sm-rb-hdr-dot[data-muted="true"]{background:var(--dsw-alias-link,#7aaaff);animation:none;opacity:.85}
.sm-rb-hdr-count{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:999px;font-size:10.5px;font-weight:650;line-height:1;background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 22%,transparent);color:var(--dsw-alias-state-success-primary,#22c55e)}
.sm-rb-hdr-count[data-muted="true"]{background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.1));color:var(--dsw-alias-label-secondary,#a1a1aa)}

/* ---- right sidebar tab root ---- */
.sm-rb-root{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary,#f9fafb);background:var(--dsw-alias-bg-base,#151517);font-size:12.5px;line-height:1.45;-webkit-font-smoothing:antialiased}
.sm-rb-root *{box-sizing:border-box}
.sm-rb-top{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:var(--dsw-alias-bg-base,#151517);flex:none}
.sm-rb-top-row{display:flex;align-items:center;gap:6px;min-width:0}
.sm-rb-title{font-size:13px;font-weight:650;color:var(--dsw-alias-label-primary,#f9fafb);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-rb-grow{flex:1;min-width:4px}
.sm-rb-seg{display:inline-flex;align-items:center;padding:2px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));background:var(--dsw-alias-bg-layer-1,#1f1f21);gap:2px;width:100%}
.sm-rb-seg-btn{flex:1;display:inline-flex;align-items:center;justify-content:center;gap:5px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);padding:4px 8px;font-size:11.5px;font-weight:500;font-family:inherit;cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease}
.sm-rb-seg-btn:hover{color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-rb-seg-btn[data-active="true"]{background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-primary,#f9fafb);font-weight:650}
.sm-rb-seg-num{font-size:10.5px;padding:0 5px;border-radius:999px;background:rgba(255,255,255,.08);color:inherit;line-height:15px}

.sm-rb-summary-bar{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-rb-summary-pills{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.sm-rb-stamp{font-size:10.5px;color:var(--dsw-alias-label-secondary,#a1a1aa);opacity:.78;font-variant-numeric:tabular-nums;white-space:nowrap}

.sm-rb-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));border-radius:7px;background:var(--dsw-alias-bg-layer-1,#1f1f21);color:var(--dsw-alias-label-primary,#f9fafb);padding:4px 8px;font-size:11.5px;font-weight:500;font-family:inherit;line-height:1.25;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease}
.sm-rb-btn:hover:not(:disabled){border-color:var(--dsw-alias-border-l1,rgba(255,255,255,.26));background:var(--dsw-alias-bg-layer-2,#2c2c2e)}
.sm-rb-btn:disabled{opacity:.5;cursor:not-allowed}
.sm-rb-btn[data-variant="primary"]{background:var(--dsw-alias-link,#3b82f6);border-color:transparent;color:#fff;font-weight:600}
.sm-rb-btn[data-variant="primary"]:hover:not(:disabled){filter:brightness(1.08)}
.sm-rb-btn[data-variant="ghost"]{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-rb-btn[data-variant="ghost"]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-rb-btn[data-variant="danger"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 45%,transparent);color:var(--dsw-alias-state-error-primary,#f87171);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 10%,transparent)}

.sm-rb-body{flex:1;min-height:0;overflow:auto;padding:10px 12px 18px;display:flex;flex-direction:column;gap:10px}
.sm-rb-group{display:flex;flex-direction:column;gap:8px}
.sm-rb-group + .sm-rb-group{margin-top:4px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.sm-rb-section-head{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px;font-weight:650;color:var(--dsw-alias-label-secondary,#a1a1aa);padding:2px 2px}
.sm-rb-section-toggle{display:flex;align-items:center;gap:6px;width:100%;padding:4px 5px;border:none;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);font-family:inherit;font-size:11.5px;font-weight:650;cursor:pointer;text-align:left;transition:background .12s ease,color .12s ease}
.sm-rb-section-toggle:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06));color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-rb-chevron{display:inline-block;width:12px;text-align:center;font-size:10px;transition:transform .14s ease}
.sm-rb-chevron[data-open="true"]{transform:rotate(90deg)}

.sm-rb-card{display:flex;flex-direction:column;gap:6px;padding:10px 11px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:var(--dsw-alias-bg-layer-1,#1f1f21);cursor:pointer;transition:border-color .14s ease,background .14s ease,box-shadow .14s ease}
.sm-rb-card:hover{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 60%,transparent);box-shadow:0 2px 10px rgba(0,0,0,.16)}
.sm-rb-card:focus-visible{outline:2px solid var(--dsw-alias-link,#7aaaff);outline-offset:2px}
.sm-rb-card[data-state="working"]{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 35%,transparent)}
.sm-rb-card[data-state="failed"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 38%,transparent)}
.sm-rb-card-head{display:flex;align-items:center;gap:6px;min-width:0}
.sm-rb-card-title{flex:1;min-width:0;font-weight:650;font-size:12.5px;color:var(--dsw-alias-label-primary,#f9fafb);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-rb-task{font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word;line-height:1.45}
.sm-rb-meta-row{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.sm-rb-pill{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:550;line-height:16px;background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-secondary,#a1a1aa);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-rb-pill[data-tone="working"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 18%,transparent);color:var(--dsw-alias-state-success-primary,#22c55e)}
.sm-rb-pill[data-tone="done"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 14%,transparent);color:var(--dsw-alias-state-success-primary,#4ade80)}
.sm-rb-pill[data-tone="failed"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 18%,transparent);color:var(--dsw-alias-state-error-primary,#f87171)}
.sm-rb-pill[data-tone="accent"]{background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 16%,transparent);color:var(--dsw-alias-link,#7aaaff)}
.sm-rb-elapsed{font-size:11px;color:var(--dsw-alias-state-success-primary,#4ade80);font-variant-numeric:tabular-nums;white-space:nowrap}
.sm-rb-ago{font-size:11px;color:var(--dsw-alias-label-secondary,#a1a1aa);white-space:nowrap}
.sm-rb-err-line{font-size:11.5px;color:var(--dsw-alias-state-error-primary,#f87171);line-height:1.4;word-break:break-word}

.sm-rb-empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:6px;padding:22px 14px;border:1px dashed var(--dsw-alias-border-l2,rgba(255,255,255,.12));border-radius:10px;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-rb-empty-title{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-rb-empty-hint{font-size:11.5px;line-height:1.5}
.sm-rb-switch-hint{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 12%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 30%,transparent);font-size:11.5px;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-rb-banner{padding:6px 9px;border-radius:8px;font-size:11.5px;line-height:1.4;background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 14%,transparent);color:var(--dsw-alias-state-success-primary,#4ade80)}
.sm-rb-banner[data-tone="error"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 14%,transparent);color:var(--dsw-alias-state-error-primary,#f87171)}

/* ---- narrow-pane adjustments when rendering shared renderBranchDetail ---- */
.sm-rb-detail{flex:1;min-height:0;overflow:auto;padding:10px 12px 18px;display:flex;flex-direction:column;gap:10px}
.sm-rb-detail .sm-card,.sm-rb-detail .sm-failure-card{padding:11px 12px;border-radius:10px}
.sm-rb-detail .sm-meta-grid{grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:6px}
.sm-rb-detail .sm-crumb{gap:6px;padding-bottom:6px}
.sm-rb-rename-bar{display:flex;align-items:center;gap:6px;padding:8px 10px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-alias-bg-layer-1,#1f1f21)}
.sm-rb-rename-input{flex:1;min-width:0;padding:5px 8px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));background:var(--dsw-alias-bg-base,#151517);color:var(--dsw-alias-label-primary,#f9fafb);font-family:inherit;font-size:12px;outline:none}
.sm-rb-rename-input:focus{border-color:var(--dsw-alias-link,#7aaaff)}
`

export function installRightSidebarCss(): void {
  if (typeof document === 'undefined') return
  if (document.getElementById(RIGHT_CSS_ID)) return
  const style = document.createElement('style')
  style.id = RIGHT_CSS_ID
  style.textContent = RIGHT_SIDEBAR_CSS
  document.head.appendChild(style)
}

/** Human-readable running duration (`已运行 1 分 24 秒`). */
export function formatElapsed(startedAt: number, now: number, t: TranslateFn): string {
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000))
  if (sec < 60) return t('rightSidebar.elapsed.sec', { count: sec })
  const totalMin = Math.floor(sec / 60)
  const remSec = sec % 60
  if (totalMin < 60) return t('rightSidebar.elapsed.min', { min: totalMin, sec: remSec })
  const hour = Math.floor(totalMin / 60)
  const remMin = totalMin % 60
  return t('rightSidebar.elapsed.hour', { hour, min: remMin })
}

function fmtClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

// ---- Standard DSH slot hook types for reliable session/cwd resolution ----

type UseSessionsHook = <S>(selector: (state: {
  byId?: Record<string, {
    id?: string
    cwd?: unknown
    header?: { cwd?: unknown }
    retainedBy?: { mainView?: number }
  }>
}) => S) => S

type UseWorkspacesHook = <S>(selector: (state: {
  activeId?: string
  currentId?: string
  items?: Array<{ workspaceId?: string; id?: string; path?: unknown; title?: string; sessionIds?: readonly string[] }>
}) => S) => S

function useResolvedContext(props: {
  sessionId?: string
  resolveCwd: (sessionId?: string) => string
  useSessions?: UseSessionsHook
  useWorkspaces?: UseWorkspacesHook
}): { hubSessionId: string; cwd: string } {
  const propSessionId = String(props.sessionId ?? '')
  const hookSessionInfo = typeof props.useSessions === 'function'
    ? props.useSessions((state) => {
        const byId = state?.byId ?? {}
        if (propSessionId) {
          const direct = byId[propSessionId]
          const directCwd = direct?.cwd ?? direct?.header?.cwd
          if (typeof directCwd === 'string' && directCwd) {
            return `${propSessionId}\0${directCwd}`
          }
        }
        for (const row of Object.values(byId)) {
          if ((row?.retainedBy?.mainView ?? 0) <= 0) continue
          const sid = String(row?.id ?? propSessionId)
          const rowCwd = row?.cwd ?? row?.header?.cwd
          if (typeof rowCwd === 'string' && rowCwd) return `${sid}\0${rowCwd}`
        }
        return `${propSessionId}\0`
      })
    : `${propSessionId}\0`

  const sep = hookSessionInfo.indexOf('\0')
  const hubSessionId = (sep >= 0 ? hookSessionInfo.slice(0, sep) : propSessionId) || propSessionId
  const sessionCwd = sep >= 0 ? hookSessionInfo.slice(sep + 1) : ''

  const workspaceCwd = typeof props.useWorkspaces === 'function'
    ? props.useWorkspaces((state) => resolveWorkspaceCwdFromSnapshot(hubSessionId, state))
    : ''

  const cwd = sessionCwd || workspaceCwd || props.resolveCwd(hubSessionId) || ''
  return { hubSessionId, cwd }
}

// ---- Shared lightweight snapshot cache (dedupes header button + right sidebar polling) ----

interface SnapshotEntry {
  key: string
  cwd: string
  hubSessionId: string
  api: PanelApi
  snapshot?: RunningBranchesSnapshot
  error?: string
  loading: boolean
  refreshing: boolean
  lastRefreshedAt: number
  inFlight: boolean
  pendingRefresh: boolean
  listeners: Set<() => void>
  timer?: ReturnType<typeof setTimeout>
  visibilityHandler?: () => void
}

const snapshotPool = new Map<string, SnapshotEntry>()

function notifyEntry(entry: SnapshotEntry): void {
  for (const listener of entry.listeners) {
    try { listener() } catch { /* isolated subscriber */ }
  }
}

function scheduleNextPoll(entry: SnapshotEntry): void {
  if (entry.timer) {
    clearTimeout(entry.timer)
    entry.timer = undefined
  }
  if (entry.listeners.size === 0) return
  if (typeof document !== 'undefined' && document.hidden) return
  const hasRunning = (entry.snapshot?.workspaceRunning.length ?? 0) > 0
  const delay = hasRunning ? ACTIVE_POLL_MS : IDLE_POLL_MS
  entry.timer = setTimeout(() => {
    entry.timer = undefined
    void fetchSnapshot(entry, false)
  }, delay)
}

async function fetchSnapshot(entry: SnapshotEntry, manual: boolean): Promise<void> {
  if (entry.listeners.size === 0) return
  if (entry.inFlight) {
    if (manual) {
      entry.pendingRefresh = true
      entry.refreshing = true
      notifyEntry(entry)
    }
    return
  }
  if (entry.timer) {
    clearTimeout(entry.timer)
    entry.timer = undefined
  }
  if (!entry.cwd) {
    entry.loading = false
    entry.refreshing = false
    entry.snapshot = undefined
    entry.error = undefined
    notifyEntry(entry)
    return
  }
  entry.inFlight = true
  if (manual) {
    entry.refreshing = true
    notifyEntry(entry)
  }
  try {
    const snap = await entry.api.listRunningBranches(entry.cwd, entry.hubSessionId || undefined, RECENT_WINDOW_MS)
    entry.snapshot = snap
    entry.error = undefined
    entry.lastRefreshedAt = Date.now()
  } catch (error) {
    entry.error = error instanceof Error ? error.message : String(error)
  } finally {
    entry.inFlight = false
    entry.loading = false
    const runAgain = entry.pendingRefresh && entry.listeners.size > 0
    entry.pendingRefresh = false
    if (!runAgain) entry.refreshing = false
    notifyEntry(entry)
    if (runAgain) {
      void fetchSnapshot(entry, true)
    } else {
      scheduleNextPoll(entry)
    }
  }
}

function subscribeRunningSnapshot(
  api: PanelApi,
  cwd: string,
  hubSessionId: string,
  onChange: () => void,
): {
  get: () => {
    snapshot?: RunningBranchesSnapshot
    loading: boolean
    refreshing: boolean
    lastRefreshedAt: number
    error?: string
  }
  refresh: (manual?: boolean) => void
  dispose: () => void
} {
  const key = `${cwd}\0${hubSessionId}`
  let entry = snapshotPool.get(key)
  if (!entry) {
    entry = {
      key,
      cwd,
      hubSessionId,
      api,
      loading: Boolean(cwd),
      refreshing: false,
      lastRefreshedAt: 0,
      inFlight: false,
      pendingRefresh: false,
      listeners: new Set(),
    }
    if (typeof document !== 'undefined') {
      const handler = () => {
        if (!document.hidden && entry && entry.listeners.size > 0) {
          void fetchSnapshot(entry, false)
        }
      }
      entry.visibilityHandler = handler
      document.addEventListener('visibilitychange', handler)
    }
    snapshotPool.set(key, entry)
  } else {
    entry.api = api
  }
  entry.listeners.add(onChange)
  if (!entry.snapshot && !entry.inFlight) {
    void fetchSnapshot(entry, false)
  } else if (!entry.timer) {
    scheduleNextPoll(entry)
  }

  return {
    get: () => ({
      snapshot: entry!.snapshot,
      loading: entry!.loading,
      refreshing: entry!.refreshing,
      lastRefreshedAt: entry!.lastRefreshedAt,
      error: entry!.error,
    }),
    refresh: (manual = true) => { void fetchSnapshot(entry!, manual) },
    dispose: () => {
      entry!.listeners.delete(onChange)
      if (entry!.listeners.size === 0) {
        if (entry!.timer) clearTimeout(entry!.timer)
        if (entry!.visibilityHandler && typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', entry!.visibilityHandler)
        }
        snapshotPool.delete(key)
      }
    },
  }
}

function useRunningBranches(api: PanelApi, cwd: string, hubSessionId: string): {
  snapshot?: RunningBranchesSnapshot
  loading: boolean
  refreshing: boolean
  lastRefreshedAt: number
  error?: string
  refresh: (manual?: boolean) => void
} {
  const [, bump] = useState(0)
  const subRef = useRef<ReturnType<typeof subscribeRunningSnapshot> | undefined>(undefined)

  useEffect(() => {
    const sub = subscribeRunningSnapshot(api, cwd, hubSessionId, () => bump((n) => n + 1))
    subRef.current = sub
    bump((n) => n + 1)
    return () => {
      sub.dispose()
      if (subRef.current === sub) subRef.current = undefined
    }
  }, [api, cwd, hubSessionId])

  const state = subRef.current?.get() ?? {
    snapshot: undefined,
    loading: Boolean(cwd),
    refreshing: false,
    lastRefreshedAt: 0,
    error: undefined,
  }
  const refresh = useCallback((manual = true) => { subRef.current?.refresh(manual) }, [])
  return { ...state, refresh }
}

// ---- Component 1: Session Header Utility Button ----

export interface RunningBranchesHeaderButtonProps {
  sessionId?: string
  useSessions?: UseSessionsHook
  useWorkspaces?: UseWorkspacesHook
  api: PanelApi
  resolveCwd: (sessionId?: string) => string
  openTab: () => void
  t: TranslateFn
}

export function RunningBranchesHeaderButton(props: RunningBranchesHeaderButtonProps): ReactElement | null {
  useEffect(() => { installRightSidebarCss() }, [])
  const [active, setActive] = useState(() => isPluginActive())
  useEffect(() => subscribePluginActive(setActive), [])
  const { hubSessionId, cwd } = useResolvedContext(props)
  const { snapshot } = useRunningBranches(props.api, active ? cwd : '', active ? hubSessionId : '')
  if (!active) return null

  const hubCount = snapshot?.hubRunning.length ?? 0
  const wsCount = snapshot?.workspaceRunning.length ?? 0
  const hasHubRunning = hubCount > 0
  const hasWsOnly = !hasHubRunning && wsCount > 0

  const title = hasHubRunning
    ? props.t('rightSidebar.headerBtn.running', { count: hubCount })
    : hasWsOnly
      ? props.t('rightSidebar.headerBtn.wsRunning', { count: wsCount })
      : props.t('rightSidebar.headerBtn.tip')

  return h('button', {
    type: 'button',
    className: 'sm-rb-hdr-btn',
    'data-active': hasHubRunning ? 'true' : undefined,
    title,
    'aria-label': title,
    onClick: props.openTab,
  },
    h(SupermemoryIcon, { size: 14, active: hasHubRunning }),
    h('span', { key: 'lbl' }, props.t('rightSidebar.headerBtn')),
    hasHubRunning
      ? h('span', { key: 'dot', className: 'sm-rb-hdr-dot', 'aria-hidden': true })
      : hasWsOnly
        ? h('span', { key: 'dot-m', className: 'sm-rb-hdr-dot', 'data-muted': 'true', 'aria-hidden': true })
        : null,
    hasHubRunning
      ? h('span', { key: 'cnt', className: 'sm-rb-hdr-count' }, String(hubCount))
      : hasWsOnly
        ? h('span', { key: 'cnt-m', className: 'sm-rb-hdr-count', 'data-muted': 'true' }, String(wsCount))
        : null,
  )
}

// ---- Component 2: Right Sidebar Branch Overview Tab ----

export interface RunningBranchesSidebarTabProps {
  sessionId?: string
  useSessions?: UseSessionsHook
  useWorkspaces?: UseWorkspacesHook
  api: PanelApi
  resolveCwd: (sessionId?: string) => string
  selectPanel: (targetTab?: PanelNavTarget) => boolean
  openBranchInSidebar: (branchSessionId: string) => void
  t: TranslateFn
}

type BranchScope = 'hub' | 'workspace'

function itemFailureReason(item: RunningBranchItem, t: TranslateFn): string {
  if (!item.failureReason && !item.failureReasonKey) return ''
  return failureReasonText({
    reason: item.failureReason ?? '',
    reasonKey: item.failureReasonKey,
    reasonParams: item.failureReasonParams,
  }, t)
}

export function RunningBranchesSidebarTab(props: RunningBranchesSidebarTabProps): ReactElement | null {
  useEffect(() => {
    installCss()
    installRightSidebarCss()
  }, [])
  const [active, setActive] = useState(() => isPluginActive())
  useEffect(() => subscribePluginActive(setActive), [])

  const { api, t, openBranchInSidebar } = props
  const { hubSessionId, cwd } = useResolvedContext(props)

  const [scope, setScope] = useState<BranchScope>('hub')
  const [completedOpenOverride, setCompletedOpenOverride] = useState<boolean | undefined>(undefined)
  const [clockMs, setClockMs] = useState<number>(() => Date.now())
  const [actionBusyId, setActionBusyId] = useState<string>('')
  const quickActionLock = useRef(false)
  const [ignoreConfirmId, setIgnoreConfirmId] = useState<string>('')
  const [notice, setNotice] = useState<{ text: string; tone?: 'ok' | 'error' } | undefined>(undefined)

  // Shared Branch Detail state (same content as SuperMemory main panel's branch detail)
  const [selectedBranchId, setSelectedBranchId] = useState<string>('')
  const [branchDetail, setBranchDetail] = useState<BranchDetailView | undefined>(undefined)
  const [branchDetailLoading, setBranchDetailLoading] = useState(false)
  const [catalog, setCatalog] = useState<ModelCatalogView | undefined>(undefined)
  const [resumeModel, setResumeModel] = useState('')
  const [detailIgnoreConfirm, setDetailIgnoreConfirm] = useState(false)
  const [expandedDispatches, setExpandedDispatches] = useState<ReadonlySet<string>>(() => new Set())
  const [renameDraft, setRenameDraft] = useState<{ id: string; value: string } | undefined>(undefined)
  const [detailBusy, setDetailBusy] = useState(false)
  const detailBusyLock = useRef(false)
  const detailSeqRef = useRef(0)
  const selectedBranchRef = useRef('')
  useEffect(() => { selectedBranchRef.current = selectedBranchId }, [selectedBranchId])

  const { snapshot, loading, refreshing, lastRefreshedAt, error, refresh } = useRunningBranches(
    api,
    active ? cwd : '',
    active ? hubSessionId : '',
  )

  const refreshDetailCatalog = useCallback(async () => {
    try {
      const next = await api.listModelCatalog()
      setCatalog(next)
    } catch { /* catalog is optional when offline */ }
  }, [api])

  const loadBranchDetail = useCallback(async (branchId: string, silent = false) => {
    await loadBranchDetailGuarded({
      branchId,
      cwd,
      silent,
      seqRef: detailSeqRef,
      selectedRef: selectedBranchRef,
      t,
      fetchDetail: (targetCwd, targetId) => api.getBranchDetail(targetCwd, targetId),
      onDetail: setBranchDetail,
      onLoading: setBranchDetailLoading,
      onNotice: setNotice,
      needsCatalog: (next) => Boolean(next?.failure?.canResume),
      onNeedsCatalog: () => { void refreshDetailCatalog() },
    })
  }, [api, cwd, refreshDetailCatalog, t])

  const openDetail = useCallback((branchId: string) => {
    selectedBranchRef.current = branchId
    lastSnapSigRef.current = { branchId, sig: '' }
    setSelectedBranchId(branchId)
    setBranchDetail(undefined)
    setBranchDetailLoading(Boolean(cwd))
    setResumeModel('')
    setDetailIgnoreConfirm(false)
    setExpandedDispatches(new Set())
    setRenameDraft(undefined)
    setNotice(cwd ? undefined : { text: t('rightSidebar.empty.noWorkspace'), tone: 'error' })
  }, [cwd, t])

  useEffect(() => {
    if (!selectedBranchId) return
    void loadBranchDetail(selectedBranchId, false)
  }, [selectedBranchId, loadBranchDetail])

  // Sync open detail when the already-polled snapshot sees the branch change
  // (status / dispatch count / activity / topic-set title / open questions),
  // avoiding redundant 3s scans.
  const selectedSnapSig = useMemo(() => {
    if (!selectedBranchId || !snapshot) return ''
    const all = [
      ...snapshot.workspaceRunning,
      ...(snapshot.workspaceFailed ?? []),
      ...(snapshot.workspaceCompleted ?? []),
    ]
    const hit = all.find((item) => item.branchSessionId === selectedBranchId)
    return branchSnapshotSignature(hit)
  }, [selectedBranchId, snapshot])

  const lastSnapSigRef = useRef<{ branchId: string; sig: string }>({ branchId: '', sig: '' })
  useEffect(() => {
    if (!selectedBranchId || !selectedSnapSig) return
    const prev = lastSnapSigRef.current
    if (prev.branchId === selectedBranchId && prev.sig && prev.sig !== selectedSnapSig) {
      void loadBranchDetail(selectedBranchId, true)
    }
    lastSnapSigRef.current = { branchId: selectedBranchId, sig: selectedSnapSig }
  }, [selectedBranchId, selectedSnapSig, loadBranchDetail])

  const toggleDispatch = useCallback((dispatchId: string) => {
    setExpandedDispatches((prev) => {
      const next = new Set(prev)
      if (next.has(dispatchId)) next.delete(dispatchId)
      else next.add(dispatchId)
      return next
    })
  }, [])

  const onDetailResume = useCallback((branchId: string) => {
    if (!cwd) return
    void runSingleFlight(detailBusyLock, async () => {
      setDetailBusy(true)
      setNotice(undefined)
      try {
        const failure = branchDetail?.failure
        const options: { retrySameModel?: boolean; provider?: string; model?: string } = {}
        if (resumeModel) {
          const slash = resumeModel.indexOf('/')
          if (slash > 0) {
            options.provider = resumeModel.slice(0, slash)
            options.model = resumeModel.slice(slash + 1)
          }
        } else if (failure && failure.retryable && !mustSwitchModelOf(failure)) {
          options.retrySameModel = true
        }
        const res = await api.resumeBranch(cwd, branchId, options)
        if (res.status === 'ok') {
          setNotice({ text: res.message || t('rightSidebar.preview.resumed'), tone: 'ok' })
          setResumeModel('')
          refresh(true)
          await loadBranchDetail(branchId, true)
        } else {
          setNotice({ text: res.message || t('error.generic'), tone: 'error' })
        }
      } catch (err) {
        setNotice({ text: err instanceof Error ? err.message : String(err), tone: 'error' })
      } finally {
        setDetailBusy(false)
      }
    })
  }, [api, branchDetail?.failure, cwd, loadBranchDetail, refresh, resumeModel, t])

  const onDetailIgnore = useCallback((branchId: string) => {
    if (!cwd) return
    void runSingleFlight(detailBusyLock, async () => {
      setDetailBusy(true)
      setNotice(undefined)
      try {
        const res = await api.ignoreBranchFailure(cwd, branchId)
        if (res.status === 'ok') {
          setDetailIgnoreConfirm(false)
          setNotice({ text: res.message || t('rightSidebar.preview.ignored'), tone: 'ok' })
          refresh(true)
          await loadBranchDetail(branchId, true)
        } else {
          setNotice({ text: res.message || t('error.generic'), tone: 'error' })
        }
      } catch (err) {
        setNotice({ text: err instanceof Error ? err.message : String(err), tone: 'error' })
      } finally {
        setDetailBusy(false)
      }
    })
  }, [api, cwd, loadBranchDetail, refresh, t])

  const onDetailSaveRename = useCallback(() => {
    if (!cwd || !renameDraft) return
    const nextTitle = renameDraft.value.trim()
    if (!nextTitle) return
    const targetId = renameDraft.id
    void runSingleFlight(detailBusyLock, async () => {
      setDetailBusy(true)
      setNotice(undefined)
      try {
        const res = await api.renameSessionTitle(cwd, targetId, nextTitle)
        if (res.status === 'ok') {
          setRenameDraft(undefined)
          setNotice({ text: res.message || t('ok.saved'), tone: 'ok' })
          refresh(true)
          await loadBranchDetail(targetId, true)
        } else {
          setNotice({ text: res.message || t('error.generic'), tone: 'error' })
        }
      } catch (err) {
        setNotice({ text: err instanceof Error ? err.message : String(err), tone: 'error' })
      } finally {
        setDetailBusy(false)
      }
    })
  }, [api, cwd, loadBranchDetail, refresh, renameDraft, t])

  const onDetailResetTitle = useCallback((branchId: string) => {
    if (!cwd) return
    void runSingleFlight(detailBusyLock, async () => {
      setDetailBusy(true)
      setNotice(undefined)
      try {
        const res = await api.resetSessionTitle(cwd, branchId)
        if (res.status === 'ok') {
          setNotice({ text: res.message || t('ok.saved'), tone: 'ok' })
          refresh(true)
          await loadBranchDetail(branchId, true)
        } else {
          setNotice({ text: res.message || t('error.generic'), tone: 'error' })
        }
      } catch (err) {
        setNotice({ text: err instanceof Error ? err.message : String(err), tone: 'error' })
      } finally {
        setDetailBusy(false)
      }
    })
  }, [api, cwd, loadBranchDetail, refresh, t])

  const runningItems = useMemo(
    () => (scope === 'hub' ? (snapshot?.hubRunning ?? []) : (snapshot?.workspaceRunning ?? [])),
    [scope, snapshot],
  )
  const failedItems = useMemo(() => {
    if (!snapshot) return []
    if (scope === 'hub') {
      return snapshot.hubFailed ?? snapshot.hubRecent.filter((r) => r.status === 'failed')
    }
    return snapshot.workspaceFailed ?? snapshot.workspaceRecent.filter((r) => r.status === 'failed')
  }, [scope, snapshot])
  const completedItems = useMemo(() => {
    if (!snapshot) return []
    if (scope === 'hub') {
      return snapshot.hubCompleted ?? snapshot.hubRecent.filter((r) => r.status !== 'failed')
    }
    return snapshot.workspaceCompleted ?? snapshot.workspaceRecent.filter((r) => r.status !== 'failed')
  }, [scope, snapshot])

  const hubTotal = (snapshot?.hubRunning.length ?? 0)
    + (snapshot?.hubFailed?.length ?? 0)
    + (snapshot?.hubCompleted?.length ?? 0)
  const wsTotal = (snapshot?.workspaceRunning.length ?? 0)
    + (snapshot?.workspaceFailed?.length ?? 0)
    + (snapshot?.workspaceCompleted?.length ?? 0)
  const scopedTotal = runningItems.length + failedItems.length + completedItems.length

  // Tick elapsed timer smoothly once per second while any visible branch is running.
  useEffect(() => {
    if (runningItems.length === 0) return
    setClockMs(Date.now())
    const id = setInterval(() => setClockMs(Date.now()), 1000)
    return () => clearInterval(id)
  }, [runningItems.length])

  const quickActions = useMemo(() => createQuickBranchActions({
    api,
    cwd,
    lockRef: quickActionLock,
    t,
    onBusyChange: setActionBusyId,
    onNotice: setNotice,
    onClearIgnoreConfirm: () => setIgnoreConfirmId(''),
    onRefresh: () => refresh(true),
  }), [api, cwd, refresh, t])

  const onQuickResume = useCallback((branchId: string) => {
    void quickActions.quickResume(branchId)
  }, [quickActions])

  const onIgnoreFailure = useCallback((branchId: string) => {
    void quickActions.ignoreFailure(branchId)
  }, [quickActions])

  const completedOpen = completedOpenOverride ?? true
  if (!active) return null

  // ---- Shared Branch Detail mode (matches SuperMemory main panel's branch detail) ----
  if (selectedBranchId) {
    return h('div', { className: 'sm-rb-root' },
      h('div', { key: 'detail-wrap', className: 'sm-rb-detail' },
        notice ? h('div', { key: 'notice', className: 'sm-rb-banner', 'data-tone': notice.tone }, notice.text) : null,
        renameDraft
          ? h('div', { key: 'rename', className: 'sm-rb-rename-bar' },
              h('input', {
                key: 'in',
                className: 'sm-rb-rename-input',
                value: renameDraft.value,
                disabled: detailBusy,
                onChange: (event: { target: { value: string } }) => setRenameDraft({ id: renameDraft.id, value: event.target.value }),
                onKeyDown: (event: { key: string; preventDefault: () => void }) => {
                  if (event.key === 'Enter') { event.preventDefault(); onDetailSaveRename() }
                  if (event.key === 'Escape') { event.preventDefault(); setRenameDraft(undefined) }
                },
              }),
              h('button', {
                key: 'save', type: 'button', className: 'sm-rb-btn', 'data-variant': 'primary',
                disabled: detailBusy || !renameDraft.value.trim(),
                onClick: onDetailSaveRename,
              }, t('memory.save')),
              h('button', {
                key: 'cancel', type: 'button', className: 'sm-rb-btn', 'data-variant': 'ghost',
                disabled: detailBusy,
                onClick: () => setRenameDraft(undefined),
              }, t('memory.cancel')),
            )
          : null,
        renderBranchDetail({
          t,
          branchSessionId: selectedBranchId,
          detail: branchDetail,
          loading: branchDetailLoading,
          busy: detailBusy,
          catalog,
          resumeModel,
          setResumeModel,
          onRefreshCatalogs: () => { void refreshDetailCatalog() },
          ignoreConfirm: detailIgnoreConfirm,
          onIgnoreRequest: () => setDetailIgnoreConfirm(true),
          onIgnoreCancel: () => setDetailIgnoreConfirm(false),
          onBack: () => {
            setSelectedBranchId('')
            setBranchDetail(undefined)
            setBranchDetailLoading(false)
            setDetailIgnoreConfirm(false)
            setRenameDraft(undefined)
            setNotice(undefined)
          },
          onRefresh: () => {
            refresh(true)
            void loadBranchDetail(selectedBranchId, false)
          },
          onBrowseFull: (id) => openBranchInSidebar(id),
          onOpenDsh: (id) => api.openSession(id),
          onRename: (id, currentTitle) => setRenameDraft({ id, value: currentTitle }),
          onResetTitle: onDetailResetTitle,
          onResumeBranch: onDetailResume,
          onIgnoreFailure: onDetailIgnore,
          expandedDispatches,
          onToggleDispatch: toggleDispatch,
          compact: true,
        }),
      ),
    )
  }

  const renderCard = (item: RunningBranchItem) => {
    const isWorking = item.status === 'working'
    const isFailed = item.status === 'failed'
    const errText = isFailed ? itemFailureReason(item, t) : ''
    const busyThis = actionBusyId === item.branchSessionId
    return h('div', {
      key: item.branchSessionId,
      className: 'sm-rb-card',
      'data-state': isWorking ? 'working' : isFailed ? 'failed' : 'idle',
      role: 'button',
      tabIndex: 0,
      onClick: (event: { target?: unknown; currentTarget?: unknown }) => {
        if (isInteractiveClickTarget(event?.target, event?.currentTarget)) return
        openDetail(item.branchSessionId)
      },
      onKeyDown: (event: { key: string; target?: unknown; currentTarget?: unknown; preventDefault: () => void }) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          openDetail(item.branchSessionId)
        }
      },
    },
      h('div', { key: 'h', className: 'sm-rb-card-head' },
        isWorking ? h('span', { key: 'dot', className: 'sm-rb-hdr-dot', 'aria-hidden': true }) : null,
        h('span', { key: 'title', className: 'sm-rb-card-title', title: item.title }, item.title),
        isWorking
          ? h('span', { key: 'el', className: 'sm-rb-elapsed' }, formatElapsed(item.startedAt, clockMs, t))
          : h('span', { key: 'st', className: 'sm-rb-pill', 'data-tone': isFailed ? 'failed' : 'done' },
              isFailed ? t('rightSidebar.recent.failed') : t('rightSidebar.recent.done')),
      ),
      item.task ? h('div', { key: 'task', className: 'sm-rb-task' }, item.task) : null,
      errText ? h('div', { key: 'err', className: 'sm-rb-err-line' }, errText) : null,
      h('div', { key: 'meta', className: 'sm-rb-meta-row' },
        item.topicSetTitle
          ? h('span', { key: 'ts', className: 'sm-rb-pill', 'data-tone': 'accent' }, item.topicSetTitle)
          : null,
        item.groupId ? h('span', { key: 'grp', className: 'sm-rb-pill', 'data-tone': 'accent' }, t('branches.group')) : null,
        item.shared ? h('span', { key: 'sh', className: 'sm-rb-pill' }, t('branches.shared', { count: item.hubs.length - 1 })) : null,
        !isWorking ? h('span', { key: 'ago', className: 'sm-rb-ago' }, branchAgo(item.lastActivityAt, t)) : null,
        h('span', { key: 'grow', className: 'sm-rb-grow' }),
        h('button', {
          key: 'native',
          type: 'button',
          className: 'sm-rb-btn',
          'data-variant': 'ghost',
          onClick: (event: { stopPropagation: () => void }) => {
            event.stopPropagation()
            openBranchInSidebar(item.branchSessionId)
          },
        }, t('rightSidebar.openNative')),
        h('button', {
          key: 'open',
          type: 'button',
          className: 'sm-rb-btn',
          'data-variant': 'ghost',
          onClick: (event: { stopPropagation: () => void }) => {
            event.stopPropagation()
            api.openSession(item.branchSessionId)
          },
        }, t('rightSidebar.preview.openMain')),
      ),
      isFailed
        ? h('div', { key: 'fail-acts', className: 'sm-rb-meta-row' },
            item.canQuickResume
              ? h('button', {
                  key: 'res',
                  type: 'button',
                  className: 'sm-rb-btn',
                  'data-variant': 'primary',
                  disabled: Boolean(actionBusyId),
                  onClick: (event: { stopPropagation: () => void }) => {
                    event.stopPropagation()
                    void onQuickResume(item.branchSessionId)
                  },
                }, t('rightSidebar.preview.resume'))
              : null,
            ignoreConfirmId !== item.branchSessionId
              ? h('button', {
                  key: 'ign',
                  type: 'button',
                  className: 'sm-rb-btn',
                  'data-variant': 'danger',
                  disabled: Boolean(actionBusyId),
                  onClick: (event: { stopPropagation: () => void }) => {
                    event.stopPropagation()
                    setIgnoreConfirmId(item.branchSessionId)
                  },
                }, t('rightSidebar.preview.ignore'))
              : [
                  h('button', {
                    key: 'ign-ok',
                    type: 'button',
                    className: 'sm-rb-btn',
                    'data-variant': 'danger',
                    disabled: busyThis,
                    onClick: (event: { stopPropagation: () => void }) => {
                      event.stopPropagation()
                      void onIgnoreFailure(item.branchSessionId)
                    },
                  }, t('rightSidebar.preview.ignoreConfirm')),
                  h('button', {
                    key: 'ign-cancel',
                    type: 'button',
                    className: 'sm-rb-btn',
                    'data-variant': 'ghost',
                    disabled: busyThis,
                    onClick: (event: { stopPropagation: () => void }) => {
                      event.stopPropagation()
                      setIgnoreConfirmId('')
                    },
                  }, t('action.dismiss')),
                ],
          )
        : null,
    )
  }

  return h('div', { className: 'sm-rb-root' },
    h('div', { key: 'top', className: 'sm-rb-top' },
      h('div', { key: 'r1', className: 'sm-rb-top-row' },
        h(SupermemoryIcon, { size: 15, active: runningItems.length > 0 }),
        h('span', { key: 'title', className: 'sm-rb-title' }, t('rightSidebar.title')),
        runningItems.length > 0
          ? h('span', { key: 'cnt', className: 'sm-rb-pill', 'data-tone': 'working' },
              t('rightSidebar.running.count', { count: runningItems.length }))
          : null,
        h('span', { key: 'grow', className: 'sm-rb-grow' }),
        h('button', {
          key: 'ref',
          type: 'button',
          className: 'sm-rb-btn',
          'data-variant': 'ghost',
          disabled: refreshing,
          onClick: () => {
            setNotice(undefined)
            refresh(true)
          },
        }, refreshing ? t('rightSidebar.refreshing') : t('hub.refresh')),
        h('button', {
          key: 'panel',
          type: 'button',
          className: 'sm-rb-btn',
          'data-variant': 'ghost',
          onClick: () => {
            const ok = props.selectPanel('branches')
            if (!ok) {
              setNotice({ text: t('rightSidebar.openPanel.failed'), tone: 'error' })
            }
          },
        }, t('rightSidebar.openPanel')),
      ),
      h('div', { key: 'seg', className: 'sm-rb-seg', role: 'tablist' },
        h('button', {
          key: 'hub',
          type: 'button',
          role: 'tab',
          'aria-selected': scope === 'hub',
          className: 'sm-rb-seg-btn',
          'data-active': scope === 'hub' ? 'true' : undefined,
          onClick: () => setScope('hub'),
        },
          h('span', { key: 'l' }, t('rightSidebar.scope.hub')),
          h('span', { key: 'n', className: 'sm-rb-seg-num' }, String(hubTotal)),
        ),
        h('button', {
          key: 'ws',
          type: 'button',
          role: 'tab',
          'aria-selected': scope === 'workspace',
          className: 'sm-rb-seg-btn',
          'data-active': scope === 'workspace' ? 'true' : undefined,
          onClick: () => setScope('workspace'),
        },
          h('span', { key: 'l' }, t('rightSidebar.scope.workspace')),
          h('span', { key: 'n', className: 'sm-rb-seg-num' }, String(wsTotal)),
        ),
      ),
      cwd
        ? h('div', { key: 'sum', className: 'sm-rb-summary-bar' },
            h('div', { key: 'pills', className: 'sm-rb-summary-pills' },
              h('span', { key: 'all', className: 'sm-rb-pill' }, t('rightSidebar.stats.total', { count: scopedTotal })),
              runningItems.length > 0
                ? h('span', { key: 'run', className: 'sm-rb-pill', 'data-tone': 'working' },
                    t('rightSidebar.stats.running', { count: runningItems.length }))
                : null,
              completedItems.length > 0
                ? h('span', { key: 'done', className: 'sm-rb-pill', 'data-tone': 'done' },
                    t('rightSidebar.stats.completed', { count: completedItems.length }))
                : null,
              failedItems.length > 0
                ? h('span', { key: 'fail', className: 'sm-rb-pill', 'data-tone': 'failed' },
                    t('rightSidebar.stats.failed', { count: failedItems.length }))
                : null,
            ),
            lastRefreshedAt > 0
              ? h('span', { key: 'at', className: 'sm-rb-stamp' },
                  t('rightSidebar.refreshedAt', { time: fmtClock(lastRefreshedAt) }))
              : null,
          )
        : null,
    ),

    h('div', { key: 'body', className: 'sm-rb-body' },
      notice ? h('div', { key: 'notice', className: 'sm-rb-banner', 'data-tone': notice.tone }, notice.text) : null,
      error ? h('div', { key: 'err', className: 'sm-rb-banner', 'data-tone': 'error' }, error) : null,

      !cwd
        ? h('div', { key: 'no-ws', className: 'sm-rb-empty' },
            h('div', { className: 'sm-rb-empty-title' }, t('rightSidebar.empty.noWorkspace')),
          )
        : loading && scopedTotal === 0
          ? h('div', { key: 'load', className: 'sm-rb-empty' },
              h('div', { className: 'sm-rb-empty-hint' }, t('rightSidebar.preview.loading')),
            )
          : scopedTotal === 0
            ? [
                h('div', { key: 'empty', className: 'sm-rb-empty' },
                  h('div', { className: 'sm-rb-empty-title' },
                    scope === 'hub' ? t('rightSidebar.empty.hubAll') : t('rightSidebar.empty.workspaceAll')),
                  h('div', { className: 'sm-rb-empty-hint' },
                    scope === 'hub' ? t('rightSidebar.empty.hubHint') : t('rightSidebar.empty.workspaceHint')),
                ),
                scope === 'hub' && wsTotal > 0
                  ? h('div', { key: 'ws-hint', className: 'sm-rb-switch-hint' },
                      h('span', { key: 'txt' }, t('rightSidebar.empty.wsAllHint', { count: wsTotal })),
                      h('button', {
                        key: 'sw', type: 'button', className: 'sm-rb-btn', 'data-variant': 'primary',
                        onClick: () => setScope('workspace'),
                      }, t('rightSidebar.empty.switchWs')),
                    )
                  : null,
              ]
            : [
                // 1. Running section
                runningItems.length > 0
                  ? h('div', { key: 'grp-run', className: 'sm-rb-group' },
                      h('div', { key: 'head', className: 'sm-rb-section-head' },
                        h('span', { key: 'l' }, t('rightSidebar.running.heading')),
                        h('span', { key: 'c', className: 'sm-rb-pill', 'data-tone': 'working' }, String(runningItems.length)),
                      ),
                      ...runningItems.map(renderCard),
                    )
                  : null,

                // 2. Failed section (needs attention)
                failedItems.length > 0
                  ? h('div', { key: 'grp-fail', className: 'sm-rb-group' },
                      h('div', { key: 'head', className: 'sm-rb-section-head' },
                        h('span', { key: 'l' }, t('rightSidebar.failed.heading')),
                        h('span', { key: 'c', className: 'sm-rb-pill', 'data-tone': 'failed' }, String(failedItems.length)),
                      ),
                      ...failedItems.map(renderCard),
                    )
                  : null,

                // 3. Completed section (all finished branches dispatched by this hub/workspace)
                completedItems.length > 0
                  ? h('div', { key: 'grp-done', className: 'sm-rb-group' },
                      h('button', {
                        key: 'toggle',
                        type: 'button',
                        className: 'sm-rb-section-toggle',
                        'aria-expanded': completedOpen,
                        onClick: () => setCompletedOpenOverride(!completedOpen),
                      },
                        h('span', { key: 'ch', className: 'sm-rb-chevron', 'data-open': completedOpen ? 'true' : undefined }, '▸'),
                        h('span', { key: 'l' }, t('rightSidebar.completed.heading')),
                        h('span', { key: 'grow', className: 'sm-rb-grow' }),
                        h('span', { key: 'c', className: 'sm-rb-pill', 'data-tone': 'done' }, String(completedItems.length)),
                      ),
                      ...(completedOpen ? completedItems.map(renderCard) : []),
                    )
                  : null,
              ],
    ),
  )
}

// ---- Defensive DSH 0.3 registration ----

export interface AttachRightSidebarOptions {
  api: PanelApi
  t: TranslateFn
  resolveCwd: (sessionId?: string) => string
  selectPanel: (targetTab?: PanelNavTarget) => boolean
}

type SidebarRightTabsLike = NonNullable<Context['sidebarRightTabs']>
type SidebarRightLike = NonNullable<Context['sidebarRight']>

function registerIntoScope(
  scope: Context,
  tabs: SidebarRightTabsLike,
  sidebarRight: SidebarRightLike,
  options: AttachRightSidebarOptions,
): () => void {
  const { api, t, resolveCwd, selectPanel } = options
  const openTab = (): void => {
    try {
      sidebarRight.openTab(RIGHT_BRANCHES_KIND)
    } catch (error) {
      console.error('supermemory: failed to open right-sidebar tab', error)
    }
  }
  const openBranchInSidebar = (branchSessionId: string): void => {
    api.openNativeBranch(branchSessionId)
  }

  const disposers: Array<() => void> = []
  const track = (disposer: unknown): void => {
    if (typeof disposer === 'function') disposers.push(disposer as () => void)
  }

  track(tabs.register({
    id: RIGHT_BRANCHES_ID,
    kind: RIGHT_BRANCHES_KIND,
    multiple: false,
    priority: 'extension',
    title: () => t('rightSidebar.title'),
    guide: [{
      id: 'running-branches',
      order: 45,
      title: () => t('rightSidebar.guideTitle'),
      description: () => t('rightSidebar.guideDesc'),
      icon: SupermemoryIcon,
    }],
  }))

  track(scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
    name: 'sidebar.right.pane.tab',
    key: RIGHT_BRANCHES_ID,
    locale: NS,
    inject: () => ({ api, resolveCwd, selectPanel, openBranchInSidebar }),
  }, RunningBranchesSidebarTab as never)))

  track(scope.slots.inject('conversation.session.header.utilities', () => scope.slots.register({
    name: 'conversation.session.header.utilities',
    id: 'supermemory-running-branches',
    order: 20,
    locale: NS,
    inject: () => ({ api, resolveCwd, openTab }),
  }, RunningBranchesHeaderButton as never)))

  let disposed = false
  const disposeAll = (): void => {
    if (disposed) return
    disposed = true
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      try { disposers[i]() } catch { /* isolated disposer */ }
    }
    disposers.length = 0
  }
  if (typeof scope.effect === 'function') {
    scope.effect(() => disposeAll, 'supermemory: right-sidebar bundle')
  }
  return disposeAll
}

/**
 * Mount the right-sidebar tab and session-header utility button when running on
 * a DSH 0.3 shell that provides `sidebarRight` and `sidebarRightTabs`.
 * On DSH 0.2 (where those services do not exist), this is a clean no-op.
 * Returns a disposer that tears down the scope and every registered surface.
 */
export function attachRightSidebar(ctx: Context, options: AttachRightSidebarOptions): () => void {
  const injectable = ctx as unknown as {
    inject?: (deps: readonly string[], callback: (scope: Context) => void) => unknown
  }
  let disposed = false
  const disposers: Array<() => void> = []
  if (typeof injectable.inject === 'function') {
    const handle = injectable.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
      if (disposed) return
      const tabs = (scope.get('sidebarRightTabs') ?? scope.sidebarRightTabs) as SidebarRightTabsLike | undefined
      const sidebarRight = (scope.get('sidebarRight') ?? scope.sidebarRight) as SidebarRightLike | undefined
      if (!tabs || !sidebarRight) return
      disposers.push(registerIntoScope(scope, tabs, sidebarRight, options))
    })
    return () => {
      if (disposed) return
      disposed = true
      for (let i = disposers.length - 1; i >= 0; i -= 1) {
        try { disposers[i]() } catch { /* isolated disposer */ }
      }
      disposers.length = 0
      if (typeof handle === 'function') {
        try { (handle as () => void)() } catch { /* isolated disposer */ }
      } else if (handle && typeof (handle as { dispose?: () => unknown }).dispose === 'function') {
        try { void Promise.resolve((handle as { dispose: () => unknown }).dispose()).catch(() => {}) } catch { /* isolated disposer */ }
      }
    }
  }
  const tabs = (ctx.get('sidebarRightTabs') ?? ctx.sidebarRightTabs) as SidebarRightTabsLike | undefined
  const sidebarRight = (ctx.get('sidebarRight') ?? ctx.sidebarRight) as SidebarRightLike | undefined
  if (!tabs || !sidebarRight) return () => {}
  return registerIntoScope(ctx, tabs, sidebarRight, options)
}
