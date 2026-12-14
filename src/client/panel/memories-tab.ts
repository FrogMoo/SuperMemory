/**
 * Memories 3-level drilldown views (collections → entries → detail/history) & edit modal.
 * @module supermemory/client/panel/memories-tab
 */
import { createElement as h, type ReactNode } from 'react'
import { Button, EmptyState, deriveTitleClient, fmtTime, splitTags, tagChips } from './primitives.ts'
import type { MemoryCollectionView, MemoryDetailView, MemoryView, TranslateFn } from './types.ts'

export type MemoryLayout = 'card' | 'list' | 'compact'

export interface EditingMemoryDraft {
  id: string
  title: string
  tags: string[]
  text: string
  key?: string
}

function layoutSwitcher(
  t: TranslateFn,
  layout: MemoryLayout,
  onChange: (next: MemoryLayout) => void,
): ReactNode {
  return h('div', { key: 'layout', className: 'sm-seg', role: 'group' },
    (['card', 'list', 'compact'] as const).map((mode) =>
      h('button', {
        key: mode,
        type: 'button',
        className: 'sm-seg-btn',
        'data-active': String(layout === mode),
        onClick: () => onChange(mode),
      }, t(`memory.layout.${mode}`)),
    ),
  )
}

export interface MemoriesTabProps {
  t: TranslateFn
  layout: MemoryLayout
  onLayoutChange: (next: MemoryLayout) => void
  memoryQuery: string
  setMemoryQuery: (value: string) => void
  filteredCollections: MemoryCollectionView[]
  onRefreshCollections: () => void
  onOpenCollection: (id: string) => void
}

export function renderMemoriesTab(p: MemoriesTabProps): ReactNode {
  const { t, layout } = p
  const renderCollections = (): ReactNode => {
    if (p.filteredCollections.length === 0) {
      return h(EmptyState, { key: 'empty', label: t('memory.collection.empty'), hint: t('memory.collection.empty.hint') })
    }
    if (layout === 'list') {
      return h('div', { key: 'list', className: 'sm-list' },
        p.filteredCollections.map((collection) =>
          h('div', {
            key: collection.id || 'ungrouped', className: 'sm-item',
            'data-clickable': 'true',
            title: t('memory.collection.open'),
            onClick: () => p.onOpenCollection(collection.id),
          },
            h('div', { key: 'row', className: 'sm-row-between' },
              h('div', { key: 'left', className: 'sm-row' },
                h('span', { key: 'title', className: 'sm-title' }, collection.title),
                h('span', { key: 'count', className: 'sm-badge', 'data-tone': 'accent' }, t('memory.group.count', { count: collection.count })),
              ),
              h('span', { key: 'meta', className: 'sm-sub' }, `${t('memory.updated')}：${fmtTime(collection.latestUpdatedAt)}`),
            ),
            tagChips(collection.tags),
          ),
        ),
      )
    }
    if (layout === 'compact') {
      return h('div', { key: 'compact', className: 'sm-mem-list' },
        p.filteredCollections.map((collection) =>
          h('div', {
            key: collection.id || 'ungrouped', className: 'sm-mem-row',
            title: t('memory.collection.open'),
            onClick: () => p.onOpenCollection(collection.id),
          },
            h('div', { key: 'main', className: 'sm-mem-row-main' },
              h('div', { key: 'top', className: 'sm-mem-row-top' },
                h('span', { key: 'title', className: 'sm-mem-row-title' }, collection.title),
                collection.tags.slice(0, 4).map((tag) => h('span', { key: tag, className: 'sm-tag' }, tag)),
              ),
            ),
            h('div', { key: 'right', className: 'sm-mem-row-right' },
              h('span', { key: 'count', className: 'sm-badge', 'data-tone': 'accent' }, t('memory.group.count', { count: collection.count })),
              h('span', { key: 'at', className: 'sm-sub' }, fmtTime(collection.latestUpdatedAt)),
            ),
          ),
        ),
      )
    }
    return h('div', { key: 'cards', className: 'sm-grid' },
      p.filteredCollections.map((collection) =>
        h('div', {
          key: collection.id || 'ungrouped', className: 'sm-card',
          'data-clickable': 'true',
          title: t('memory.collection.open'),
          onClick: () => p.onOpenCollection(collection.id),
        },
          h('div', { key: 'head', className: 'sm-card-head' },
            h('h3', { key: 'title' }, collection.title),
            h('span', { key: 'count', className: 'sm-badge', 'data-tone': 'accent' }, t('memory.group.count', { count: collection.count })),
          ),
          tagChips(collection.tags),
          h('div', { key: 'meta', className: 'sm-sub', style: { marginTop: 8 } }, `${t('memory.updated')}：${fmtTime(collection.latestUpdatedAt)}`),
        ),
      ),
    )
  }

  return [
    h('div', { key: 'search', className: 'sm-toolbar' },
      h('input', {
        key: 'input', className: 'sm-input', value: p.memoryQuery, placeholder: t('memory.collection.search'),
        onChange: (event: { target: { value: string } }) => p.setMemoryQuery(event.target.value),
      }),
      p.memoryQuery ? h(Button, { key: 'clear', label: t('sets.clear'), onClick: () => p.setMemoryQuery('') }) : null,
      layoutSwitcher(t, layout, p.onLayoutChange),
      h(Button, { key: 'go', label: t('hub.refresh'), onClick: p.onRefreshCollections }),
    ),
    renderCollections(),
  ]
}

export interface MemoryCollectionProps {
  t: TranslateFn
  layout: MemoryLayout
  onLayoutChange: (next: MemoryLayout) => void
  collectionId: string
  collectionTitle?: string
  query: string
  setQuery: (value: string) => void
  memories: MemoryView[]
  confirmDeleteMemory?: string
  setConfirmDeleteMemory: (id: string | undefined) => void
  onBack: () => void
  onRefresh: () => void
  onOpenDetail: (id: string) => void
  onOpenSession: (sessionId: string) => void
  onEdit: (draft: EditingMemoryDraft) => void
  onToggleStatus: (id: string, nextStatus: string) => void
  onDelete: (id: string) => void
}

export function renderMemoryCollection(p: MemoryCollectionProps): ReactNode {
  const { t, layout } = p
  const entryActions = (memory: MemoryView): ReactNode =>
    h('div', { className: 'sm-actions', onClick: (event: { stopPropagation: () => void }) => event.stopPropagation() },
      memory.sourceSessionId
        ? h(Button, {
            key: 'loc', size: 'sm', label: t('memory.locate'),
            onClick: () => p.onOpenSession(memory.sourceSessionId),
          })
        : null,
      h(Button, {
        key: 'edit', size: 'sm', label: t('memory.edit'),
        onClick: () => p.onEdit({ id: memory.id, title: memory.title, tags: memory.tags, text: memory.text, key: memory.key }),
      }),
      h(Button, {
        key: 'toggle', size: 'sm', label: memory.status === 'active' ? t('memory.disable') : t('memory.enable'),
        onClick: () => p.onToggleStatus(memory.id, memory.status === 'active' ? 'superseded' : 'active'),
      }),
      p.confirmDeleteMemory === memory.id
        ? h(Button, {
            key: 'delYes', size: 'sm', variant: 'danger', label: t('memory.deleteConfirm'),
            onClick: () => p.onDelete(memory.id),
          })
        : h(Button, {
            key: 'del', size: 'sm', variant: 'danger', label: t('memory.delete'),
            onClick: () => p.setConfirmDeleteMemory(memory.id),
          }),
      p.confirmDeleteMemory === memory.id
        ? h(Button, { key: 'delNo', size: 'sm', label: t('memory.cancel'), onClick: () => p.setConfirmDeleteMemory(undefined) })
        : null,
    )

  const entryListRow = (memory: MemoryView): ReactNode =>
    h('div', { key: memory.id, className: 'sm-item' },
      h('div', {
        key: 'head', className: 'sm-row', 'data-clickable': 'true',
        title: t('memory.detail.open'),
        style: { cursor: 'pointer' },
        onClick: () => p.onOpenDetail(memory.id),
      },
        h('span', { key: 'title', className: 'sm-title' }, memory.title || deriveTitleClient(memory.text)),
        h('span', { key: 'ver', className: 'sm-badge', 'data-tone': 'accent' }, `v${memory.version ?? 1}`),
        h('span', { key: 'st', className: 'sm-badge', 'data-tone': memory.status === 'active' ? 'success' : undefined }, memory.status === 'active' ? t('tool.status.active') : t('tool.status.retired')),
      ),
      tagChips(memory.tags, p.query),
      h('div', { className: 'sm-body-text' }, memory.text),
      h('div', { className: 'sm-row-between' },
        h('span', { key: 'updated', className: 'sm-sub' }, `${t('memory.updated')}：${fmtTime(memory.updatedAt)}`),
        memory.sourceSessionId ? h('span', { key: 'src', className: 'sm-id-mono' }, `${t('memory.source')}：${memory.sourceSessionId.slice(-12)}`) : null,
      ),
      entryActions(memory),
    )

  const entryCard = (memory: MemoryView): ReactNode =>
    h('div', { key: memory.id, className: 'sm-mem-card' },
      h('div', {
        key: 'head', className: 'sm-row', 'data-clickable': 'true',
        title: t('memory.detail.open'),
        style: { cursor: 'pointer' },
        onClick: () => p.onOpenDetail(memory.id),
      },
        h('span', { key: 'title', className: 'sm-title' }, memory.title || deriveTitleClient(memory.text)),
        h('span', { key: 'ver', className: 'sm-badge', 'data-tone': 'accent' }, `v${memory.version ?? 1}`),
        h('span', { key: 'st', className: 'sm-badge', 'data-tone': memory.status === 'active' ? 'success' : undefined }, memory.status === 'active' ? t('tool.status.active') : t('tool.status.retired')),
      ),
      tagChips(memory.tags, p.query),
      h('div', {
        key: 'body', className: 'sm-body-text',
        style: { cursor: 'pointer' },
        onClick: () => p.onOpenDetail(memory.id),
      }, memory.text),
      h('div', { key: 'foot', className: 'sm-mem-card-foot' },
        h('div', { key: 'meta', className: 'sm-row-between' },
          h('span', { key: 'updated', className: 'sm-sub' }, fmtTime(memory.updatedAt)),
          memory.sourceSessionId ? h('span', { key: 'src', className: 'sm-id-mono' }, memory.sourceSessionId.slice(-10)) : null,
        ),
        entryActions(memory),
      ),
    )

  const entryCompactRow = (memory: MemoryView): ReactNode =>
    h('div', {
      key: memory.id, className: 'sm-mem-row',
      title: t('memory.detail.open'),
      onClick: () => p.onOpenDetail(memory.id),
    },
      h('div', { key: 'main', className: 'sm-mem-row-main' },
        h('div', { key: 'top', className: 'sm-mem-row-top' },
          h('span', { key: 'title', className: 'sm-mem-row-title' }, memory.title || deriveTitleClient(memory.text)),
          h('span', { key: 'ver', className: 'sm-badge', 'data-tone': 'accent' }, `v${memory.version ?? 1}`),
          h('span', { key: 'st', className: 'sm-badge', 'data-tone': memory.status === 'active' ? 'success' : undefined }, memory.status === 'active' ? t('tool.status.active') : t('tool.status.retired')),
          memory.tags.slice(0, 3).map((tag) => h('span', { key: tag, className: 'sm-tag' }, tag)),
        ),
        h('div', { key: 'preview', className: 'sm-mem-row-preview' }, memory.text.replace(/\s+/g, ' ').trim()),
      ),
      h('div', {
        key: 'right', className: 'sm-mem-row-right',
        onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
      },
        h('span', { key: 'at', className: 'sm-sub' }, fmtTime(memory.updatedAt)),
        h(Button, {
          key: 'edit', size: 'sm', label: t('memory.edit'),
          onClick: () => p.onEdit({ id: memory.id, title: memory.title, tags: memory.tags, text: memory.text, key: memory.key }),
        }),
      ),
    )

  const entriesNode = p.memories.length === 0
    ? h(EmptyState, { key: 'empty', label: t('memory.empty'), hint: t('memory.empty.hint') })
    : layout === 'card'
      ? h('div', { key: 'cards', className: 'sm-mem-compact-grid' }, p.memories.map(entryCard))
      : layout === 'compact'
        ? h('div', { key: 'compact', className: 'sm-mem-list' }, p.memories.map(entryCompactRow))
        : h('div', { key: 'list', className: 'sm-list' }, p.memories.map(entryListRow))

  return h('div', { key: 'mc', className: 'sm-list' },
    h('div', { key: 'crumb', className: 'sm-crumb' },
      h(Button, { key: 'back', size: 'sm', label: t('memory.back'), onClick: p.onBack }),
      h('span', { key: 'path', className: 'sm-muted' },
        `${t('tab.memories')} / ${p.collectionTitle ?? p.collectionId}`),
    ),
    h('div', { key: 'search', className: 'sm-toolbar' },
      h('input', {
        key: 'input', className: 'sm-input', value: p.query, placeholder: t('memory.search'),
        onChange: (event: { target: { value: string } }) => p.setQuery(event.target.value),
      }),
      p.query ? h(Button, { key: 'clear', label: t('sets.clear'), onClick: () => p.setQuery('') }) : null,
      layoutSwitcher(t, layout, p.onLayoutChange),
      h(Button, { key: 'go', label: t('hub.refresh'), onClick: p.onRefresh }),
    ),
    entriesNode,
  )
}

export interface MemoryDetailProps {
  t: TranslateFn
  detail?: MemoryDetailView
  query: string
  expandedVersion?: string
  setExpandedVersion: (key: string | undefined) => void
  confirmDeleteMemory?: string
  setConfirmDeleteMemory: (id: string | undefined) => void
  onBack: () => void
  onEdit: (draft: EditingMemoryDraft) => void
  onToggleStatus: (id: string, nextStatus: string) => void
  onDelete: (id: string, collectionId: string) => void
}

export function renderMemoryDetail(p: MemoryDetailProps): ReactNode {
  const { t, detail } = p
  if (!detail) {
    return h(EmptyState, { key: 'missing', label: t('memory.empty'), hint: t('memory.empty.hint') })
  }
  const detailVersions = detail.versions ?? []
  return h('div', { key: 'md', className: 'sm-list' },
    h('div', { key: 'crumb', className: 'sm-crumb' },
      h(Button, { key: 'back', size: 'sm', label: t('memory.back'), onClick: p.onBack }),
      h('span', { key: 'path', className: 'sm-muted' },
        `${t('tab.memories')} / ${detail.view.collectionTitle || t('memory.group.ungrouped')} / ${detail.view.title || deriveTitleClient(detail.view.text)}`),
    ),
    h('div', { key: 'card', className: 'sm-card sm-form-col' },
      h('div', { key: 'head', className: 'sm-row' },
        h('span', { key: 'title', className: 'sm-title' }, detail.view.title || deriveTitleClient(detail.view.text)),
        h('span', { key: 'ver', className: 'sm-badge', 'data-tone': 'accent' }, `v${detail.view.version ?? 1}`),
        h('span', { key: 'st', className: 'sm-badge', 'data-tone': detail.view.status === 'active' ? 'success' : undefined }, detail.view.status === 'active' ? t('tool.status.active') : t('tool.status.retired')),
      ),
      tagChips(detail.view.tags, p.query),
      h('div', { key: 'body', className: 'sm-body-text', 'data-open': 'true' }, detail.view.text),
      h('div', { key: 'meta', className: 'sm-sub' },
        `${t('memory.updated')}：${fmtTime(detail.view.updatedAt)}`,
        detail.view.key ? ` · key ${detail.view.key}` : '',
        detail.view.sourceSessionId ? ` · ${t('memory.source')}：${detail.view.sourceSessionId}` : '',
      ),
      h('div', { key: 'actions', className: 'sm-actions' },
        h(Button, {
          key: 'edit', size: 'sm', label: t('memory.edit'),
          onClick: () => p.onEdit({
            id: detail.view.id, title: detail.view.title, tags: detail.view.tags, text: detail.view.text, key: detail.view.key,
          }),
        }),
        h(Button, {
          key: 'toggle', size: 'sm', label: detail.view.status === 'active' ? t('memory.disable') : t('memory.enable'),
          onClick: () => p.onToggleStatus(detail.view.id, detail.view.status === 'active' ? 'superseded' : 'active'),
        }),
        p.confirmDeleteMemory === detail.view.id
          ? h(Button, {
              key: 'delYes', size: 'sm', variant: 'danger', label: t('memory.deleteConfirm'),
              onClick: () => p.onDelete(detail.view.id, detail.view.collectionId ?? ''),
            })
          : h(Button, {
              key: 'del', size: 'sm', variant: 'danger', label: t('memory.delete'),
              onClick: () => p.setConfirmDeleteMemory(detail.view.id),
            }),
        p.confirmDeleteMemory === detail.view.id
          ? h(Button, { key: 'delNo', size: 'sm', label: t('memory.cancel'), onClick: () => p.setConfirmDeleteMemory(undefined) })
          : null,
      ),
    ),
    h('div', { key: 'history', className: 'sm-form-col' },
      h('div', { key: 'label', className: 'sm-section-title' },
        `${t('memory.history')}（${detailVersions.length}）`),
      detailVersions.length === 0
        ? h('div', { key: 'none', className: 'sm-muted' }, t('memory.history.none'))
        : h('div', { key: 'rows', className: 'sm-list' },
            detailVersions.map((row) => {
              const rowKey = `${detail.view.id}:${row.version}`
              const open = p.expandedVersion === rowKey
              return h('div', { key: rowKey, className: 'sm-item' },
                h('div', {
                  key: 'head', className: 'sm-row', 'data-clickable': 'true',
                  title: t('memory.history.toggle'),
                  style: { cursor: 'pointer' },
                  onClick: () => p.setExpandedVersion(open ? undefined : rowKey),
                },
                  h('span', { key: 'caret', className: 'sm-caret' }, open ? '▾' : '▸'),
                  h('span', { key: 'ver', className: 'sm-badge', 'data-tone': 'accent' }, `v${row.version}`),
                  h('span', { key: 'type', className: 'sm-badge' }, t(`memory.history.${row.changeType}`)),
                  h('span', { key: 'title', className: 'sm-title' }, row.title || '—'),
                  h('span', { key: 'at', className: 'sm-sub' }, fmtTime(row.updatedAt)),
                ),
                tagChips(row.tags),
                open ? h('div', { key: 'text', className: 'sm-body-text', 'data-open': 'true' }, row.text) : null,
              )
            }),
          ),
    ),
  )
}

export interface MemoryModalProps {
  t: TranslateFn
  draft?: EditingMemoryDraft
  setDraft: (next: EditingMemoryDraft | undefined) => void
  onSave: (draft: EditingMemoryDraft) => void
}

export function renderMemoryModal(p: MemoryModalProps): ReactNode {
  const { t, draft } = p
  if (!draft) return null
  return h('div', {
    key: 'memory-modal', className: 'sm-modal-backdrop',
    onClick: () => p.setDraft(undefined),
  },
    h('div', {
      key: 'dialog', className: 'sm-modal', role: 'dialog', 'aria-modal': 'true',
      onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
    },
      h('h3', { key: 'title' }, t('memory.modal.title')),
      h('p', { key: 'hint', className: 'sm-modal-hint' }, t('memory.modal.hint')),
      h('div', { key: 'meta', className: 'sm-form-row' },
        h('input', {
          key: 't', className: 'sm-input', value: draft.title, placeholder: t('memory.title.placeholder'),
          onChange: (event: { target: { value: string } }) => p.setDraft({ ...draft, title: event.target.value }),
        }),
        h('input', {
          key: 'tags', className: 'sm-input', value: draft.tags.join('，'), placeholder: t('memory.tags.placeholder'),
          onChange: (event: { target: { value: string } }) => p.setDraft({ ...draft, tags: splitTags(event.target.value) }),
        }),
      ),
      h('textarea', {
        key: 'body', className: 'sm-textarea', value: draft.text,
        placeholder: t('memory.new.placeholder'),
        onChange: (event: { target: { value: string } }) => p.setDraft({ ...draft, text: event.target.value }),
      }),
      h('div', { key: 'actions', className: 'sm-actions' },
        h(Button, {
          key: 'save', variant: 'primary', label: t('memory.save'),
          onClick: () => p.onSave(draft),
        }),
        h(Button, { key: 'cancel', label: t('memory.cancel'), onClick: () => p.setDraft(undefined) }),
      ),
    ),
  )
}
