/**
 * Shared UI primitives & formatting helpers for the SuperMemory panel.
 * @module supermemory/client/panel/primitives
 */
import { createElement as h, type ReactElement, type ReactNode } from 'react'
import type { HubBranchView, ToolView, TranslateFn } from './types.ts'

export function kindLabel(kind: ToolView['kind'] | undefined, t: TranslateFn): string {
  if (kind === 'capability') return t('tool.kind.capability')
  if (kind === 'knowledge') return t('tool.kind.knowledge')
  if (kind === 'proposal') return t('tool.kind.proposal')
  return t('tool.kind.sequence')
}

export function fmtPct(rate: number | undefined, hasDenominator: boolean): string {
  if (!hasDenominator || rate === undefined || !Number.isFinite(rate)) return '—'
  return `${Math.round(rate * 100)}%`
}

export function capabilityDetail(tool: ToolView, t: TranslateFn): ReactNode[] {
  const rows: ReactNode[] = []
  const row = (key: string, label: string, value: ReactNode): void => {
    rows.push(h('div', { key, className: 'sm-kv' },
      h('span', { key: 'k', className: 'sm-kv-k' }, label),
      h('span', { key: 'v', className: 'sm-kv-v' }, value),
    ))
  }
  const code = (key: string, value: string): ReactNode => h('code', { key, className: 'sm-code' }, value)
  row('kind', t('tool.detail.kind'), kindLabel(tool.kind, t))
  if (tool.version !== undefined) {
    row('version', t('tool.detail.version'),
      `v${tool.version}`
      + (tool.builtin && tool.builtinVersion !== undefined
        ? ` · ${t('tool.detail.builtin', { version: tool.builtinVersion })}`
        : ''))
  }
  if (tool.createdAt !== undefined || tool.usage?.lastUsedAt !== undefined) {
    row('created', t('tool.detail.created'), fmtTime(tool.createdAt))
    row('lastUsed', t('tool.detail.lastUsed'), fmtTime(tool.usage?.lastUsedAt))
  }
  if (tool.entry) row('entry', t('tool.detail.entry'), code('code', tool.entry))
  if (tool.entryDraft) {
    row('entryDraft', t('tool.detail.entryDraft'),
      h('span', null, code('code', tool.entryDraft),
        tool.entryVerified ? null : h('span', { key: 'w', className: 'sm-warn' }, t('tool.detail.unverified'))))
  }
  if (tool.skillPath) row('skill', t('tool.detail.skill'), code('code', tool.skillPath))
  if (tool.kind === 'proposal' && tool.expiresAt !== undefined) row('expires', t('tool.detail.expires'), fmtTime(tool.expiresAt))
  if (tool.doc) {
    row('doc', t('tool.detail.doc'),
      h('span', null, code('code', tool.doc),
        tool.docMissing ? h('span', { key: 'w', className: 'sm-warn' }, t('tool.detail.missing')) : null))
  }
  if (tool.scope) {
    row('scope', t('tool.detail.scope'),
      h('span', null, code('code', tool.scope),
        tool.scopeMissing ? h('span', { key: 'w', className: 'sm-warn' }, t('tool.detail.missing')) : null))
  }
  if (tool.routeNote) row('route', t('tool.detail.route'), tool.routeNote)
  if (tool.kind === 'capability') {
    const how = tool.runnable === false
      ? t('tool.detail.noRun')
      : [
          tool.dryRunArg ? `${t('tool.detail.dryRun')}（${tool.dryRunArg}）` : t('tool.detail.realRun'),
          tool.writeConfirm ? t('tool.detail.confirm') : null,
        ].filter(Boolean).join(' · ')
    row('run', t('tool.detail.run'), how)
  }
  const usage = tool.usage
  const runCount = tool.runCount ?? tool.useCount ?? 0
  const loadCount = tool.loadCount ?? 0
  const stats = [
    `${t('tool.runCount')} ${runCount}`,
    `${t('tool.loadCount')} ${loadCount}`,
    `${t('tool.conversion')} ${fmtPct(tool.loadsToRuns, loadCount > 0)}`,
    `${t('tool.successRate')} ${fmtPct(tool.successRate, runCount > 0)}`,
    usage ? `${t('tool.detail.success')} ${usage.successCount} / ${t('tool.detail.fail')} ${usage.failCount}` : null,
    usage && usage.consecutiveFailures >= 2 ? `${t('tool.detail.streak')} ${usage.consecutiveFailures}` : null,
    usage?.lastStatus
      ? `${t('tool.detail.last')} ${usage.lastStatus === 'completed' ? t('tool.detail.ok') : t('tool.detail.failed')}${usage.lastDryRun ? `（${t('tool.detail.preview')}）` : ''}`
      : null,
  ].filter(Boolean).join(' · ')
  row('stats', t('tool.detail.stats'), stats)
  if (usage?.lastSummary) row('lastSummary', t('tool.detail.lastSummary'), usage.lastSummary)
  if (tool.notes && tool.notes.length > 0) {
    rows.push(h('div', { key: 'notes', className: 'sm-kv' },
      h('span', { key: 'k', className: 'sm-kv-k' }, t('tool.detail.health')),
      h('ul', { key: 'v', className: 'sm-kv-v sm-notes' },
        tool.notes.map((note, index) => h('li', { key: index }, note))),
    ))
  }
  if (tool.steps.length > 0) row('steps', t('tool.steps'), tool.steps.join(' → '))
  if (tool.parameters.length > 0) row('params', t('tool.params'), tool.parameters.join('、'))
  return rows
}

export function Button(props: {
  label: string
  onClick?: (event: any) => void
  variant?: 'primary' | 'danger'
  size?: 'sm'
  disabled?: boolean
  title?: string
  className?: string
}): ReactElement {
  return h('button', {
    type: 'button',
    className: ['sm-btn', props.className].filter(Boolean).join(' '),
    'data-variant': props.variant,
    'data-size': props.size,
    disabled: props.disabled,
    title: props.title,
    onClick: props.onClick,
  }, props.label)
}

/** Illustration-style empty state. */
export function EmptyState(props: { label: string; hint?: string }): ReactElement {
  return h('div', { className: 'sm-empty' },
    h('svg', {
      key: 'art', className: 'sm-empty-art', width: 48, height: 48, viewBox: '0 0 48 48',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round',
      strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
    },
      h('rect', { key: 'a', x: 9, y: 13, width: 30, height: 23, rx: 4 }),
      h('path', { key: 'b', d: 'M9 20h30' }),
      h('circle', { key: 'c', cx: 15, cy: 17, r: 1.4, fill: 'currentColor', stroke: 'none' }),
      h('path', { key: 'd', d: 'M16 27h12' }),
      h('path', { key: 'e', d: 'M16 31h8' }),
    ),
    h('div', { key: 'label', className: 'sm-empty-label' }, props.label),
    props.hint ? h('div', { key: 'hint', className: 'sm-empty-hint' }, props.hint) : null,
  )
}

/** Coarse relative time for branch cards, localized (no date lib). */
export function branchAgo(at: number, t: TranslateFn): string {
  if (!Number.isFinite(at) || at <= 0) return '—'
  const delta = Math.max(0, Date.now() - at)
  if (delta < 60_000) return t('branches.ago.just')
  if (delta < 3_600_000) return t('branches.ago.min', { count: Math.floor(delta / 60_000) })
  if (delta < 86_400_000) return t('branches.ago.hour', { count: Math.floor(delta / 3_600_000) })
  return t('branches.ago.day', { count: Math.floor(delta / 86_400_000) })
}

/** Local YYYY-MM-DD HH:mm for lifecycle timestamps. */
export function fmtTime(at?: number): string {
  if (at === undefined || !Number.isFinite(at) || at <= 0) return '—'
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export { branchStatusKey, clickableRowProps, isInteractiveClickTarget } from './row-helpers.ts'
import { branchStatusKey, clickableRowProps } from './row-helpers.ts'

/** Hub's linked branches card, reused by the Hub tab and in-panel chat view. */
export function BranchList(props: {
  rows: HubBranchView[]
  t: TranslateFn
  onOpen: (sessionId: string) => void
  compact?: boolean
  /** A panel-wide mutation is running: disable the inline actions (ignore/rename). */
  busy?: boolean
  /** sessionId whose two-step ignore confirmation is open. */
  ignoreConfirmId?: string
  onRename?: (row: HubBranchView) => void
  onReset?: (row: HubBranchView) => void
  onIgnoreRequest?: (row: HubBranchView) => void
  onIgnoreCancel?: () => void
  onIgnoreFailure?: (row: HubBranchView) => void
}): ReactElement {
  const rows = Array.isArray(props.rows) ? props.rows : []
  const { t, onOpen } = props
  const stop = (event: { stopPropagation: () => void }): void => event.stopPropagation()
  return h('div', { key: 'branches', className: 'sm-card' },
    h('div', { key: 'head', className: 'sm-card-head' },
      h('div', { key: 'left', className: 'sm-row' },
        h('h3', { key: 'title' }, t('branches.title')),
        h('span', { key: 'count', className: 'sm-badge', 'data-tone': rows.length > 0 ? 'accent' : undefined }, String(rows.length)),
      ),
    ),
    rows.length === 0
      ? h(EmptyState, { key: 'empty', label: t('branches.empty'), hint: props.compact ? undefined : t('branches.empty.hint') })
      : h('div', { key: 'list', className: 'sm-list' },
          rows.map((row) =>
            h('div', {
              key: row.branchSessionId, className: 'sm-item',
              title: `${row.title} · ${row.branchSessionId}`,
              ...clickableRowProps(() => onOpen(row.branchSessionId)),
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
              // Ignore is only offered as a two-step confirm: every BranchList
              // caller supplies onIgnoreRequest (hub card, in-panel chat); a caller
              // that only supplies onIgnoreFailure gets no button, never a one-click
              // destructive action.
              props.onRename || props.onReset || (row.status === 'failed' && props.onIgnoreRequest)
                ? h('div', { key: 'title-actions', className: 'sm-actions' },
                    row.status === 'failed' && props.onIgnoreRequest
                      ? (props.ignoreConfirmId === row.branchSessionId && props.onIgnoreFailure
                          // Two-step ignore: the first click opens this inline explanation;
                          // only the explicit confirm button runs the mutation.
                          ? h('span', { key: 'ignore-confirm', className: 'sm-ignore-confirm', onClick: stop },
                              h('span', { key: 'text', className: 'sm-desc' }, t('branch.failure.ignore.confirm')),
                              h('span', { key: 'acts', className: 'sm-actions' },
                                h(Button, {
                                  key: 'yes', size: 'sm', variant: 'danger',
                                  label: t('branch.failure.ignore.confirmAction'), disabled: props.busy,
                                  onClick: () => props.onIgnoreFailure?.(row),
                                }),
                                h(Button, { key: 'no', size: 'sm', label: t('memory.cancel'), onClick: () => props.onIgnoreCancel?.() }),
                              ),
                            )
                          : h('span', { key: 'ignore', onClick: stop },
                              h(Button, {
                                key: 'b', size: 'sm', label: t('branch.failure.ignore'),
                                title: t('branch.failure.ignoreTip'), disabled: props.busy,
                                onClick: () => props.onIgnoreRequest?.(row),
                              })))
                      : null,
                    props.onRename
                      ? h('span', { key: 'rename', onClick: stop },
                          h(Button, { key: 'b', size: 'sm', label: t('title.rename'), onClick: () => props.onRename?.(row) }))
                      : null,
                    row.titleState === 'user-locked' && props.onReset
                      ? h('span', { key: 'reset', onClick: stop },
                          h(Button, { key: 'b', size: 'sm', label: t('title.reset'), onClick: () => props.onReset?.(row) }))
                      : null,
                  )
                : null,
            ),
          ),
        ),
  )
}

/** Tag chips: the record's index fields, rendered beside the title. */
export function tagChips(tags: string[], needle = ''): ReactElement | null {
  const list = (tags ?? []).filter(Boolean)
  if (list.length === 0) return null
  const lowered = needle.trim().toLowerCase()
  return h('div', { className: 'sm-tags' },
    list.map((tag) =>
      h('span', {
        key: tag,
        className: 'sm-tag',
        'data-hit': String(lowered.length > 0 && tag.toLowerCase().includes(lowered)),
        title: tag,
      }, tag),
    ),
  )
}

/** Split a tag input ("a，b c" / "a,b") into the array the host expects. */
export function splitTags(raw: string): string[] {
  return String(raw ?? '').split(/[,，、;；\s]+/).map((tag) => tag.trim()).filter(Boolean)
}

/** Client-side title fallback for records written before titles existed. */
export function deriveTitleClient(body: string): string {
  const clean = String(body ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const clause = clean.split(/[。！？；;.!?]/)[0]?.trim() || clean
  return clause.length <= 48 ? clause : `${clause.slice(0, 47)}…`
}

/** UTF-8 byte length for R59 80-byte session title budget. */
export function titleBytes(value: string): number {
  try {
    return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(value).length : value.length * 3
  } catch {
    return value.length * 3
  }
}
