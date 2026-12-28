/**
 * Pure, React-free UI helpers for branch/dispatch status mapping and
 * accessible clickable-row event guarding.
 *
 * Kept free of React/DOM imports so client smoke tests can assert every branch
 * directly under Node without a React runtime.
 * @module supermemory/client/panel/row-helpers
 */
import type { TranslateFn } from './types.ts'

/**
 * Map the 7 schema dispatch statuses to localized labels and semantic tones.
 * Unknown statuses fall back to a neutral localized label and never leak raw text.
 */
export function dispatchStatusLabel(status: string, t: TranslateFn): { label: string; tone?: string } {
  switch (status) {
    case 'delivered':
      return { label: t('branch.dispatch.delivered'), tone: 'success' }
    case 'dispatched':
      return { label: t('branch.dispatch.dispatched'), tone: 'accent' }
    case 'observed':
      return { label: t('branch.dispatch.observed'), tone: 'accent' }
    case 'summarized':
      return { label: t('branch.dispatch.summarized'), tone: 'accent' }
    case 'queued':
      return { label: t('branch.dispatch.queued') }
    case 'failed':
      return { label: t('branch.dispatch.failed'), tone: 'danger' }
    case 'interrupted':
      return { label: t('branch.dispatch.interrupted'), tone: 'warn' }
    default:
      return { label: t('branch.dispatch.unknown') }
  }
}

/** Explicit dictionary key for a branch status (never constructs an unchecked template key). */
export function branchStatusKey(status: string): string {
  switch (status) {
    case 'working': return 'branches.working'
    case 'live': return 'branches.live'
    case 'idle': return 'branches.idle'
    case 'failed': return 'branches.failed'
    case 'offline': return 'branches.offline'
    default: return 'branches.unknown'
  }
}

/** Derive a concise single-line title for a collapsible dispatch record header. */
export function dispatchRowTitle(row: { dispatchId: string; title?: string; task?: string }, max = 72): string {
  const explicit = String(row.title ?? '').replace(/\s+/g, ' ').trim()
  if (explicit) return explicit.length > max ? `${explicit.slice(0, max - 1)}…` : explicit
  const firstLine = String(row.task ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s#>*\-•]+/, '').replace(/\s+/g, ' ').trim())
    .find(Boolean) ?? ''
  if (!firstLine) return row.dispatchId
  return firstLine.length > max ? `${firstLine.slice(0, max - 1)}…` : firstLine
}

/**
 * Resolve the active session's workspace path from a `useWorkspaces` snapshot
 * without guessing an unrelated workspace when multiple workspaces are open.
 *
 * DSH 0.4's `WorkspaceSnapshot` carries `{ items, archivedSessionIds,
 * pinnedSessionIds, state, phase, error }` and has no `activeId`/`currentId`,
 * so membership lookup by `sessionIds` is authoritative; a single-workspace
 * snapshot is the only unambiguous fallback when the session owner is absent.
 */
export function resolveWorkspaceCwdFromSnapshot(
  hubSessionId: string,
  state: {
    items?: readonly WorkspaceSnapshotItem[]
  } | undefined,
): string {
  const items = state?.items ?? []
  if (hubSessionId) {
    for (const item of items) {
      if (Array.isArray(item?.sessionIds) && item.sessionIds.includes(hubSessionId)) {
        if (typeof item.path === 'string' && item.path) return item.path
      }
    }
  }
  if (items.length === 1 && typeof items[0]?.path === 'string' && items[0].path) {
    return items[0].path
  }
  return ''
}

/** One Workspace row as exposed by the shell's `useWorkspaces` snapshot (0.2–0.4). */
export interface WorkspaceSnapshotItem {
  /** DSH 0.4+ stable Workspace identity. */
  workspaceId?: string
  /** Legacy 0.2/0.3 identity (same role as workspaceId). */
  id?: string
  path?: unknown
  title?: string
  sessionIds?: readonly string[]
  /** DSH 0.4+ Workspace creation timestamp (ISO string or epoch ms). */
  createdAt?: unknown
}

/** Stable identity of a Workspace row: workspaceId (0.4+) → id (legacy) → path (last resort). */
export function workspaceIdentityOf(item: WorkspaceSnapshotItem | undefined): string {
  const modern = typeof item?.workspaceId === 'string' ? item.workspaceId.trim() : ''
  if (modern) return modern
  const legacy = typeof item?.id === 'string' ? item.id.trim() : ''
  if (legacy) return legacy
  return typeof item?.path === 'string' ? item.path : ''
}

/**
 * Pick the most recently active Workspace using the same ordering as DSH 0.4's
 * `UiWorkspaceService.startSession` (`recentWorkspace`): highest `updatedAt`
 * among member sessions, falling back to `createdAt` when a Workspace has no
 * loaded sessions. Returns undefined when no Workspace has a valid path.
 */
export function recentWorkspaceOf(
  items: readonly WorkspaceSnapshotItem[] | undefined,
  sessionsById?: Readonly<Record<string, { updatedAt?: unknown } | undefined>>,
): { workspaceId: string; path: string } | undefined {
  let chosen: (WorkspaceSnapshotItem & { path: string }) | undefined
  let chosenTime = Number.NEGATIVE_INFINITY
  let hasTimestamp = false
  for (const item of items ?? []) {
    if (typeof item?.path !== 'string' || !item.path) continue
    let latest = Number.NEGATIVE_INFINITY
    if (sessionsById && Array.isArray(item.sessionIds)) {
      for (const sid of item.sessionIds) {
        const updatedAt = sessionsById[sid]?.updatedAt
        if (typeof updatedAt === 'number' && Number.isFinite(updatedAt)) {
          latest = Math.max(latest, updatedAt)
        }
      }
    }
    if (latest === Number.NEGATIVE_INFINITY) {
      const created = item.createdAt
      if (typeof created === 'number' && Number.isFinite(created)) {
        latest = created
      } else if (typeof created === 'string' && created) {
        const parsed = Date.parse(created)
        if (Number.isFinite(parsed)) latest = parsed
      }
    }
    if (latest > Number.NEGATIVE_INFINITY) hasTimestamp = true
    if (chosen === undefined || latest > chosenTime) {
      chosen = item as WorkspaceSnapshotItem & { path: string }
      chosenTime = latest
    }
  }
  if (!chosen || !hasTimestamp) return undefined
  return { workspaceId: workspaceIdentityOf(chosen), path: chosen.path }
}

/**
 * Resolve the `<select>` value so it always matches an `<option>` identity key
 * even on first render (before `workspaceId` hydrates) or for legacy Workspaces
 * whose `id !== path`.
 */
export function resolveSelectedWorkspaceKey(
  options: ReadonlyArray<{ key: string; path: string }>,
  workspaceId: string,
  cwd: string,
): string {
  if (workspaceId && options.some((option) => option.key === workspaceId)) return workspaceId
  if (cwd) {
    const byPath = options.find((option) => option.path === cwd)
    if (byPath) return byPath.key
  }
  return cwd
}

/**
 * Resolve the panel's selected Workspace without collapsing two Workspaces that
 * share one main directory. `workspaceId` is the identity sent to the Host;
 * `path` remains the plugin's durable workspaceKey/cwd for its own data.
 */
export function resolveWorkspaceSelection(
  items: readonly WorkspaceSnapshotItem[] | undefined,
  options: {
    sessionId?: string
    sessionCwd?: string
    rememberedId?: string
    rememberedPath?: string
    currentId?: string
    currentPath?: string
  } = {},
): { workspaceId: string; path: string } {
  const rows = (items ?? []).filter((item): item is WorkspaceSnapshotItem & { path: string } =>
    typeof item?.path === 'string' && item.path.length > 0)
  const pick = (item: WorkspaceSnapshotItem & { path: string }): { workspaceId: string; path: string } => ({
    workspaceId: workspaceIdentityOf(item),
    path: item.path,
  })
  if (options.currentId) {
    const hit = rows.find((item) => workspaceIdentityOf(item) === options.currentId)
    if (hit) return pick(hit)
  }
  if (options.currentPath) {
    const hit = rows.find((item) => item.path === options.currentPath)
    if (hit) return pick(hit)
  }
  if (options.sessionId) {
    const hit = rows.find((item) => Array.isArray(item.sessionIds) && item.sessionIds.includes(options.sessionId!))
    if (hit) return pick(hit)
  }
  if (options.rememberedId) {
    const hit = rows.find((item) => workspaceIdentityOf(item) === options.rememberedId)
    if (hit) return pick(hit)
  }
  if (options.rememberedPath) {
    const hit = rows.find((item) => item.path === options.rememberedPath)
    if (hit) return pick(hit)
  }
  if (options.sessionCwd) {
    const hit = rows.find((item) => item.path === options.sessionCwd)
    if (hit) return pick(hit)
  }
  if (rows.length > 0) return pick(rows[0])
  return { workspaceId: '', path: options.sessionCwd || '' }
}

/**
 * Snapshot signature used by the right sidebar to refresh an open branch detail
 * only when meaningful branch state changes (status, dispatch counts, activity,
 * topic-set rename/reassignment, or new/resolved questions).
 */
export function branchSnapshotSignature(item: {
  status: string
  openDispatches: number
  dispatches: number
  lastActivityAt: number
  topicSetId?: string
  topicSetTitle?: string
  openQuestions?: number
  latestQuestionAt?: number
} | undefined): string {
  if (!item) return ''
  return [
    item.status,
    item.openDispatches,
    item.dispatches,
    item.lastActivityAt,
    item.topicSetId ?? '',
    item.topicSetTitle ?? '',
    item.openQuestions ?? 0,
    item.latestQuestionAt ?? 0,
  ].join(':')
}

const INTERACTIVE_DESCENDANT_SELECTOR = 'button, a, input, textarea, select, label, [role="button"], [data-stop-row-click]'

/**
 * True when a click originated inside an interactive descendant of a clickable
 * row (e.g. an inline `<button>`, `<input>`, or link) rather than the row
 * itself, so row activation ignores it even if the child didn't stopPropagation.
 */
export function isInteractiveClickTarget(target: unknown, currentTarget: unknown): boolean {
  if (!target || target === currentTarget) return false
  const node = target as { closest?: (selector: string) => unknown }
  if (typeof node.closest !== 'function') return false
  const matched = node.closest(INTERACTIVE_DESCENDANT_SELECTOR)
  return Boolean(matched && matched !== currentTarget)
}

/**
 * Props that turn a row into an accessible clickable surface.
 *
 * R63 accessibility: a branch row is a real control (role=button, tabindex=0)
 * and Enter/Space activate it. Both click and keyboard handlers ignore events
 * originating from inner interactive controls, so a real `<button>` inside the
 * row keeps its own activation even without manual `stopPropagation()`.
 */
export function clickableRowProps(onActivate: () => void): Record<string, unknown> {
  return {
    role: 'button',
    tabIndex: 0,
    'data-clickable': 'true',
    onClick: (event?: { target?: unknown; currentTarget?: unknown }) => {
      if (event && isInteractiveClickTarget(event.target, event.currentTarget)) return
      onActivate()
    },
    onKeyDown: (event: {
      key?: string
      target?: unknown
      currentTarget?: unknown
      preventDefault?: () => void
    }) => {
      if (event.target !== event.currentTarget) return
      const key = String(event.key ?? '')
      if (key !== 'Enter' && key !== ' ' && key !== 'Spacebar') return
      event.preventDefault?.()
      onActivate()
    },
  }
}
