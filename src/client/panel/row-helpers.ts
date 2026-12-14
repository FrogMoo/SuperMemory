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
 */
export function resolveWorkspaceCwdFromSnapshot(
  hubSessionId: string,
  state: {
    activeId?: string
    currentId?: string
    items?: Array<{ id?: string; path?: unknown; sessionIds?: readonly string[] }>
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
  const activeId = state?.activeId || state?.currentId
  if (activeId) {
    const active = items.find((item) => item?.id === activeId)
    if (typeof active?.path === 'string' && active.path) return active.path
  }
  if (items.length === 1 && typeof items[0]?.path === 'string' && items[0].path) {
    return items[0].path
  }
  return ''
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
