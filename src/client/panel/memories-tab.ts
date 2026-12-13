/**
 * Memories 3-level drilldown views (collections → entries → detail/history) & edit modal.
 * @module supermemory/client/panel/memories-tab
 */
import { createElement as h, type ReactNode } from 'react'
import { Button, EmptyState, deriveTitleClient, fmtTime, splitTags, tagChips } from './primitives.ts'
import type { MemoryCollectionView, MemoryDetailView, MemoryView, TranslateFn } from './types.ts'

export interface EditingMemoryDraft {
  id: string
  title: string
  tags: string[]
  text: string
  key?: string
}

export interface MemoriesTabProps {
  t: TranslateFn
  memoryQuery: string
  setMemoryQuery: (value: string) => void
  filteredCollections: MemoryCollectionView[]
  onRefreshCollections: () => void
  onOpenCollection: (id: string) => void
}

export function renderMemoriesTab(p: MemoriesTabProps): ReactNode {
  const { t } = p
  const collectionList: ReactNode = p.filteredCollections.length === 0
    ? h(EmptyState, { key: 'empty', label: t('memory.collection.empty'), hint: t('memory.collection.empty.hint') })
    : h('div', { key: 'cards', className: 'sm-list' },
        p.filteredCollections.map((collection) =>
          h('div', {
            key: collection.id || 'ungrouped', className: 'sm-card',
            'data-clickable': 'true',
            title: t('memory.collection.open'),
            style: { cursor: 'pointer' },
            onClick: () => p.onOpenCollection(collection.id),
          },
            h('div', { key: 'head', className: 'sm-row' },
              h('h3', { key: 'title' }, collection.title),
              h('span', { key: 'count', className: 'sm-badge' }, t('memory.group.count', { count: collection.count })),
            ),
            tagChips(collection.tags),
            h('div', { key: 'meta', className: 'sm-sub' }, `${t('memory.updated')}：${fmtTime(collection.latestUpdatedAt)}`),
          ),
        ),
      )

  return [
    h('div', { key: 'search', className: 'sm-form' },
      h('input', {
        key: 'input', className: 'sm-input', value: p.memoryQuery, placeholder: t('memory.collection.search'),
        onChange: (event: { target: { value: string } }) => p.setMemoryQuery(event.target.value),
      }),
      h(Button, { key: 'go', label: t('hub.refresh'), onClick: p.onRefreshCollections }),
    ),
    collectionList,
  ]
}

export interface MemoryCollectionProps {
  t: TranslateFn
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
  const { t } = p
  const entryRow = (memory: MemoryView): ReactNode =>
    h('div', { key: memory.id, className: 'sm-item' },
      h('div', {
        key: 'head', className: 'sm-row', 'data-clickable': 'true',
        title: t('memory.detail.open'),
        style: { cursor: 'pointer' },
        onClick: () => p.onOpenDetail(memory.id),
      },
        h('span', { key: 'title', className: 'sm-title' }, memory.title || deriveTitleClient(memory.text)),
        h('span', { key: 'ver', className: 'sm-badge' }, `v${memory.version ?? 1}`),
        h('span', { key: 'st', className: 'sm-badge' }, memory.status),
      ),
      tagChips(memory.tags, p.query),
      h('div', { className: 'sm-body-text' }, memory.text),
      h('div', { className: 'sm-sub' },
        `${t('memory.updated')}：${fmtTime(memory.updatedAt)}`,
        ` · ${t('memory.source')}：${memory.sourceSessionId || '—'}`,
      ),
      h('div', { className: 'sm-actions' },
        memory.sourceSessionId
          ? h(Button, {
              key: 'loc', label: t('memory.locate'),
              onClick: () => p.onOpenSession(memory.sourceSessionId),
            })
          : null,
        h(Button, {
          key: 'edit', label: t('memory.edit'),
          onClick: () => p.onEdit({ id: memory.id, title: memory.title, tags: memory.tags, text: memory.text, key: memory.key }),
        }),
        h(Button, {
          key: 'toggle', label: memory.status === 'active' ? t('memory.disable') : t('memory.enable'),
          onClick: () => p.onToggleStatus(memory.id, memory.status === 'active' ? 'superseded' : 'active'),
        }),
        p.confirmDeleteMemory === memory.id
          ? h(Button, {
              key: 'delYes', variant: 'danger', label: t('memory.deleteConfirm'),
              onClick: () => p.onDelete(memory.id),
            })
          : h(Button, {
              key: 'del', variant: 'danger', label: t('memory.delete'),
              onClick: () => p.setConfirmDeleteMemory(memory.id),
            }),
        p.confirmDeleteMemory === memory.id
          ? h(Button, { key: 'delNo', label: t('memory.cancel'), onClick: () => p.setConfirmDeleteMemory(undefined) })
          : null,
      ),
    )

  return h('div', { key: 'mc' },
    h('div', { key: 'crumb', className: 'sm-row' },
      h(Button, { key: 'back', label: t('memory.back'), onClick: p.onBack }),
      h('span', { key: 'path', className: 'sm-muted' },
        `${t('tab.memories')} / ${p.collectionTitle ?? p.collectionId}`),
    ),
    h('div', { key: 'search', className: 'sm-form' },
      h('input', {
        key: 'input', className: 'sm-input', value: p.query, placeholder: t('memory.search'),
        onChange: (event: { target: { value: string } }) => p.setQuery(event.target.value),
      }),
      h(Button, { key: 'go', label: t('hub.refresh'), onClick: p.onRefresh }),
    ),
    p.memories.length === 0
      ? h(EmptyState, { key: 'empty', label: t('memory.empty'), hint: t('memory.empty.hint') })
      : h('div', { key: 'list', className: 'sm-list' }, p.memories.map(entryRow)),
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
  return h('div', { key: 'md' },
    h('div', { key: 'crumb', className: 'sm-row' },
      h(Button, { key: 'back', label: t('memory.back'), onClick: p.onBack }),
      h('span', { key: 'path', className: 'sm-muted' },
        `${t('tab.memories')} / ${detail.view.collectionTitle || t('memory.group.ungrouped')} / ${detail.view.title || deriveTitleClient(detail.view.text)}`),
    ),
    h('div', { key: 'head', className: 'sm-row' },
      h('span', { key: 'title', className: 'sm-title' }, detail.view.title || deriveTitleClient(detail.view.text)),
      h('span', { key: 'ver', className: 'sm-badge' }, `v${detail.view.version ?? 1}`),
      h('span', { key: 'st', className: 'sm-badge' }, detail.view.status),
    ),
    tagChips(detail.view.tags, p.query),
    h('div', { key: 'body', className: 'sm-body-text' }, detail.view.text),
    h('div', { key: 'meta', className: 'sm-sub' },
      `${t('memory.updated')}：${fmtTime(detail.view.updatedAt)}`,
      detail.view.key ? ` · key ${detail.view.key}` : '',
      detail.view.sourceSessionId ? ` · ${t('memory.source')}：${detail.view.sourceSessionId}` : '',
    ),
    h('div', { key: 'actions', className: 'sm-actions' },
      h(Button, {
        key: 'edit', label: t('memory.edit'),
        onClick: () => p.onEdit({
          id: detail.view.id, title: detail.view.title, tags: detail.view.tags, text: detail.view.text, key: detail.view.key,
        }),
      }),
      h(Button, {
        key: 'toggle', label: detail.view.status === 'active' ? t('memory.disable') : t('memory.enable'),
        onClick: () => p.onToggleStatus(detail.view.id, detail.view.status === 'active' ? 'superseded' : 'active'),
      }),
      p.confirmDeleteMemory === detail.view.id
        ? h(Button, {
            key: 'delYes', variant: 'danger', label: t('memory.deleteConfirm'),
            onClick: () => p.onDelete(detail.view.id, detail.view.collectionId ?? ''),
          })
        : h(Button, {
            key: 'del', variant: 'danger', label: t('memory.delete'),
            onClick: () => p.setConfirmDeleteMemory(detail.view.id),
          }),
      p.confirmDeleteMemory === detail.view.id
        ? h(Button, { key: 'delNo', label: t('memory.cancel'), onClick: () => p.setConfirmDeleteMemory(undefined) })
        : null,
    ),
    h('div', { key: 'history', className: 'sm-form-col' },
      h('div', { key: 'label', className: 'sm-form-label' },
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
                  h('span', { key: 'ver', className: 'sm-badge' }, `v${row.version}`),
                  h('span', { key: 'type', className: 'sm-badge' }, t(`memory.history.${row.changeType}`)),
                  h('span', { key: 'title', className: 'sm-title' }, row.title || '—'),
                  h('span', { key: 'at', className: 'sm-sub' }, fmtTime(row.updatedAt)),
                ),
                tagChips(row.tags),
                open ? h('div', { key: 'text', className: 'sm-body-text' }, row.text) : null,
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
