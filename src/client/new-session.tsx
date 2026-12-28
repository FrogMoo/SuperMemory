/**
 * New-session entry (需求①: 「新会话」 must have an immediate, visible effect).
 *
 * The click on the shell's 新建会话 control (sidebar header / sidebar new-session
 * row / a workspace row's 新会话 action) now CREATES a hub session right away
 * with host defaults — current workspace, default agent preset / model /
 * permission, no topic set (a hub session owns no set; the panel's dispatch
 * card still picks the sticky/auto set when dispatching) — and hands the
 * receipt to the panel, which renders it in place (message + session id +
 * 「打开会话」). No choice dialog, no type picker, no waiting for a form: one
 * click, one session.
 *
 * Why an interceptor instead of a slot: this shell exposes no "new session
 * action" slot to replace (the verified vocabulary is sidebar.panellist /
 * sidebar.session.row.leading / sidebar.workspaces.session.row.action /
 * sidebar.footer.action — the sidebar's own 新建会话 row renders
 * `sidebar.session.action`, which ADDS a control instead of replacing it), so
 * the entry lives in `shell.overlay` (a global render slot) and installs a
 * capture-phase document listener that matches the control by accessible name
 * (aria-label / title / text). Capture runs before the shell's own bubble
 * handler, so a matched click never creates the shell's plain session behind
 * the panel.
 *
 * Degradation is explicit and never a dead button: without the panel api, a
 * resolvable workspace, or a matching label, the click is NOT prevented and the
 * shell's own new-session flow runs untouched. If the session was created but
 * the panel could not be revealed (no layout service), the created session is
 * opened directly so the click still has a visible result.
 *
 * R43 ①: two surfaces are skipped because they are OUR OWN and merely contain
 * matching text — the panel (`[data-sm-panel]`, whose in-panel controls act
 * locally) and a SuperMemory chat card (`[data-supermemory-card]`), whose head
 * button's accessible name is 「来自 <来源会话> 的执行请求」 and therefore
 * matches the pattern whenever the source session is named 「新会话」.
 * @module supermemory/client/new-session
 */
import { useEffect, useRef, type ReactElement } from 'react'
import { invalidateBadge } from './badge-cache.ts'
import {
  isNewSessionControl,
  isPerWorkspaceNewSessionAction,
  launchNewHubSession,
  type LaunchNewHubSessionApi,
} from './open-dispatch.ts'
import { isPluginActive } from './plugin-state.ts'
export { isNewSessionControl, launchNewHubSession } from './open-dispatch.ts'

/** The slice of the panel api the entry needs (host `createHubSession`). */
export type NewSessionApi = LaunchNewHubSessionApi

export interface NewSessionChoiceProps {
  /** Locale-bound translator injected by the shell slot owner (no text is rendered here). */
  t?: (key: string, params?: Record<string, string | number>) => string
  /** Panel api (host createHubSession + the two navigation fallbacks). */
  api?: NewSessionApi
  /** Current workspace path (main-view session cwd, else the first workspace). */
  cwd?: () => string
  /** DSH 0.4+: exact Workspace identity for the current workspace (disambiguates shared directories). */
  workspaceId?: () => string
  /**
   * Open the SuperMemory panel in the shell's main column. Returns false when
   * the host layout service is unavailable, so the caller can fall back to
   * opening the created session directly.
   */
  selectPanel?: () => boolean
}

/** The New-session entry: an interceptor that renders nothing. */
export function NewSessionChoice(props: NewSessionChoiceProps): ReactElement | null {
  const api = props.api
  const cwd = props.cwd
  const workspaceId = props.workspaceId
  const selectPanel = props.selectPanel
  const creatingRef = useRef(false)
  // Capture-phase interception of the shell's New-session control. Capture runs
  // before any bubble handler, so a matched click never creates the shell's
  // plain session alongside the hub session we create and open.
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onCapture = (event: MouseEvent): void => {
      if (!isPluginActive()) return
      const target = event.target
      if (!(target instanceof Element)) return
      // Our own panel must never re-trigger the entry: its 「＋ 新中枢会话」
      // button and every in-panel control already act locally.
      if (target.closest('[data-sm-panel]') !== null) return
      // R43 ①: skip SuperMemory chat cards in the conversation area.
      if (target.closest('[data-supermemory-card]') !== null) return
      // Never hijack clicks inside the workspace/session list (session rows
      // named 「… · 新会话」, their `⋯` action menus, or per-workspace `+`
      // buttons) or inside the conversation view (e.g. 「在新对话中分支」).
      if (target.closest('[data-slot="sidebar.workspaces"], [data-slot^="conversation."]') !== null) return
      const control = target.closest('button, [role="button"], a')
      if (control === null) return
      const candidates = [
        control.getAttribute('aria-label'),
        control.getAttribute('title'),
        control.textContent,
      ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      if (candidates.length === 0) return
      // If any explicit label identifies a per-workspace action, bail out even
      // if visible textContent says 「新会话」.
      if (candidates.some((value) => isPerWorkspaceNewSessionAction(value))) return
      if (!candidates.some((value) => isNewSessionControl(value))) return
      // No api or no workspace: leave the click alone, the shell's own
      // new-session flow (with its workspace picker) is the honest fallback.
      if (typeof api?.createHubSession !== 'function') return
      const workspace = typeof cwd === 'function' ? String(cwd() ?? '') : ''
      if (!workspace) return
      const targetWorkspaceId = typeof workspaceId === 'function' ? String(workspaceId() ?? '').trim() : ''
      event.preventDefault()
      event.stopPropagation()
      if (creatingRef.current) return
      creatingRef.current = true
      void launchNewHubSession({
        api,
        workspace,
        ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
        selectPanel,
        onCreated: (id) => { invalidateBadge(id) },
      }).finally(() => {
        creatingRef.current = false
      })
    }
    document.addEventListener('click', onCapture, true)
    return () => document.removeEventListener('click', onCapture, true)
  }, [api, cwd, workspaceId, selectPanel])
  return null
}
