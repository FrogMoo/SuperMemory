/**
 * In-panel chat view, model-defaults settings card, left hub rail, and rename modal renderers.
 * @module supermemory/client/panel/chat-and-settings
 */
import { createElement as h, type ReactNode } from 'react'
import { isRailCurrent } from '../../rail-selection.ts'
import { BranchList, Button, EmptyState, titleBytes } from './primitives.ts'
import type {
  HubBranchView,
  HubSessionView,
  ModelCatalogView,
  ModelDefaultsView,
  ModelReasoningView,
  SessionChatView,
  TranslateFn,
} from './types.ts'

export interface ChatViewProps {
  t: TranslateFn
  sessionId: string
  chatData?: SessionChatView
  chatBranches: HubBranchView[]
  chatDraft: string
  setChatDraft: (value: string) => void
  chatSending: boolean
  chatError?: string
  onRefresh: () => void
  onOpenSession: (id: string) => void
  onOpenChat: (id: string) => void
  onSend: () => void
  onOpenTitleEditor: (sessionId: string, current: string, kind: 'hub' | 'branch') => void
  onResetTitle: (sessionId: string) => void
}

export function renderChatView(p: ChatViewProps): ReactNode {
  const { t } = p
  return h('div', { key: 'chat', className: 'sm-chat' },
    h('div', { key: 'head', className: 'sm-chat-head' },
      h('span', { key: 'title', className: 'sm-title' }, p.chatData?.title || p.sessionId.slice(-8)),
      p.chatData?.live
        ? h('span', { key: 'live', className: 'sm-badge' }, t('chat.live'))
        : h('span', { key: 'cold', className: 'sm-badge' }, t('chat.cold')),
      p.chatData?.truncated ? h('span', { key: 'tr', className: 'sm-badge' }, t('chat.truncated')) : null,
      h('span', { key: 'grow', style: { flex: 1 } }),
      h(Button, { key: 'refresh', size: 'sm', label: t('chat.refresh'), onClick: p.onRefresh }),
      h(Button, { key: 'open', size: 'sm', label: t('chat.open'), onClick: () => p.onOpenSession(p.sessionId) }),
    ),
    p.chatError ? h('div', { key: 'err', className: 'sm-error' }, p.chatError) : null,
    p.chatData?.note ? h('div', { key: 'note', className: 'sm-muted' }, p.chatData.note) : null,
    p.chatBranches.length > 0 ? BranchList({
      rows: p.chatBranches,
      t,
      onOpen: p.onOpenChat,
      compact: true,
      onRename: (row) => p.onOpenTitleEditor(row.branchSessionId, row.title, 'branch'),
      onReset: (row) => p.onResetTitle(row.branchSessionId),
    }) : null,
    (p.chatData?.messages ?? []).length === 0 && !p.chatData?.note
      ? h(EmptyState, { key: 'empty', label: t('chat.empty'), hint: t('chat.empty.hint') })
      : h('div', { key: 'msgs', className: 'sm-list' },
          (p.chatData?.messages ?? []).map((message) =>
            h('div', { key: `${message.role}-${message.seq}`, className: 'sm-msg', 'data-role': message.role },
              h('span', { key: 'role', className: 'sm-msg-role' },
                message.role === 'user' ? t('chat.you')
                  : message.role === 'assistant' ? t('chat.assistant')
                    : t('chat.tool')),
              h('div', { key: 'text', className: 'sm-msg-text' }, message.text),
            ),
          ),
        ),
    h('div', { key: 'bar', className: 'sm-chat-bar' },
      h('textarea', {
        key: 'input', className: 'sm-textarea', value: p.chatDraft, rows: 3,
        placeholder: t('chat.placeholder'),
        onChange: (event: { target: { value: string } }) => p.setChatDraft(event.target.value),
        onKeyDown: (event: { key: string; ctrlKey?: boolean; metaKey?: boolean; preventDefault: () => void }) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            p.onSend()
          }
        },
      }),
      h(Button, {
        key: 'send', variant: 'primary', label: t('chat.send'),
        disabled: p.chatSending || !p.chatDraft.trim(),
        onClick: p.onSend,
      }),
    ),
    h('div', { key: 'hint', className: 'sm-muted' }, t('chat.hint')),
  )
}

export interface ModelDefaultsCardProps {
  t: TranslateFn
  cwd: string
  catalog?: ModelCatalogView
  modelDefaults?: ModelDefaultsView
  hubModelDraft: string
  onHubModelChange: (next: string) => void
  hubEffortDraft: string
  setHubEffortDraft: (next: string) => void
  hubReasoning?: ModelReasoningView
  branchModelDraft: string
  onBranchModelChange: (next: string) => void
  branchEffortDraft: string
  setBranchEffortDraft: (next: string) => void
  branchReasoning?: ModelReasoningView
  onSave: () => void
  onReset: () => void
}

export function renderModelDefaultsCard(p: ModelDefaultsCardProps): ReactNode {
  const { t } = p
  const choices = p.catalog?.models ?? []
  const known = (value: string): boolean => choices.some((model) => `${model.provider}/${model.id}` === value)
  const select = (key: string, value: string, onChange: (next: string) => void): ReactNode =>
    h('select', {
      key, className: 'sm-opt-select', value,
      onChange: (event: { target: { value: string } }) => onChange(String(event.target.value)),
    },
      h('option', { key: 'follow', value: '' }, t('settings.models.follow')),
      choices.map((model) => {
        const id = `${model.provider}/${model.id}`
        return h('option', { key: id, value: id, title: model.name || undefined }, id)
      }),
      value && !known(value) ? h('option', { key: 'custom', value }, value) : null,
    )

  const effortControl = (
    key: string,
    value: string,
    info: ModelReasoningView | undefined,
    onChange: (next: string) => void,
  ): ReactNode => {
    if (info?.known && info.efforts.length > 0) {
      const ids = info.efforts.map((effort) => effort.id)
      return h('select', {
        key, className: 'sm-opt-select', value,
        onChange: (event: { target: { value: string } }) => onChange(String(event.target.value)),
      },
        h('option', { key: 'follow', value: '' },
          info.defaultEffort
            ? t('settings.models.effortDefault', { effort: info.defaultEffort })
            : t('settings.models.effortFollow')),
        info.efforts.map((effort) => h('option', { key: effort.id, value: effort.id, title: effort.description || undefined }, effort.id + (effort.name && effort.name !== effort.id ? ' · ' + effort.name : ''))),
        value && !ids.includes(value) ? h('option', { key: 'custom', value }, value) : null,
      )
    }
    if (info?.known) {
      return h('input', {
        key, className: 'sm-input', value: '', disabled: true,
        placeholder: t('settings.models.effortNone'),
      })
    }
    return h('input', {
      key, className: 'sm-input', value,
      placeholder: t('settings.models.effortPlaceholder'),
      onChange: (event: { target: { value: string } }) => onChange(String(event.target.value)),
    })
  }

  return h('div', { key: 'models', className: 'sm-card' },
    h('div', { key: 'head', className: 'sm-row' },
      h('h3', { key: 'title' }, t('settings.models.title')),
      h('span', { key: 'source', className: 'sm-badge' },
        p.modelDefaults?.source === 'stored' ? t('hubPolicy.source.stored') : t('hubPolicy.source.default')),
    ),
    h('div', { key: 'hint', className: 'sm-muted' }, t('settings.models.hint')),
    h('div', { key: 'form', className: 'sm-form' },
      h('label', { key: 'hub', className: 'sm-opt' },
        h('span', { key: 'label', className: 'sm-opt-label' }, t('settings.models.hub')),
        select('hub', p.hubModelDraft, p.onHubModelChange),
        h('span', { key: 'effortLabel', className: 'sm-opt-label' }, t('settings.models.effort')),
        effortControl('hubEffort', p.hubEffortDraft, p.hubReasoning, p.setHubEffortDraft),
      ),
      h('label', { key: 'branch', className: 'sm-opt' },
        h('span', { key: 'label', className: 'sm-opt-label' }, t('settings.models.branch')),
        select('branch', p.branchModelDraft, p.onBranchModelChange),
        h('span', { key: 'effortLabel', className: 'sm-opt-label' }, t('settings.models.effort')),
        effortControl('branchEffort', p.branchEffortDraft, p.branchReasoning, p.setBranchEffortDraft),
      ),
    ),
    h('div', { key: 'actions', className: 'sm-actions' },
      h(Button, {
        key: 'save', variant: 'primary', label: t('settings.models.save'),
        disabled: !p.cwd, onClick: p.onSave,
      }),
      h(Button, {
        key: 'reset', label: t('settings.models.reset'),
        disabled: !p.cwd, onClick: p.onReset,
      }),
    ),
    h('div', { key: 'precedence', className: 'sm-desc' }, t('settings.models.precedence')),
  )
}

export interface SideRailProps {
  t: TranslateFn
  hubs: HubSessionView[]
  view: { kind: string; id?: string }
  sessionId: string
  launching: boolean
  onOpenChat: (sessionId: string) => void
  onOpenTitleEditor: (sessionId: string, current: string, kind: 'hub' | 'branch') => void
  onCreateHubNow: () => void
}

export function renderSideRail(p: SideRailProps): ReactNode {
  const { t } = p
  return h('aside', { key: 'side', className: 'sm-side' },
    h('div', { key: 'head', className: 'sm-side-head', title: t('side.authority') },
      h('span', { key: 'title' }, t('side.title')),
      h('span', { key: 'count', className: 'sm-side-count' }, t('side.count', { count: p.hubs.length })),
    ),
    p.hubs.length === 0
      ? h('div', { key: 'empty', className: 'sm-side-empty' }, `${t('side.empty')} · ${t('side.empty.hint')}`)
      : h('div', { key: 'list', className: 'sm-side-list' },
          p.hubs.map((hubRow) => {
            const current = isRailCurrent(p.view, hubRow.sessionId, p.sessionId)
            return h('div', { key: hubRow.sessionId, className: 'sm-hub-row' },
              h('button', {
                key: 'open',
                type: 'button',
                className: 'sm-hub',
                'data-current': String(current),
                title: `${hubRow.title}${hubRow.topicSetTitle ? ` · 话题集 ${hubRow.topicSetTitle}` : ''} · ${hubRow.sessionId}`,
                onClick: () => p.onOpenChat(hubRow.sessionId),
              },
                hubRow.live
                  ? h('span', { key: 'dot', className: 'sm-dot', title: t('side.running') })
                  : null,
                h('span', { key: 'title', className: 'sm-hub-title' }, hubRow.title || hubRow.sessionId.slice(-4)),
                hubRow.topicSetTitle
                  ? h('span', { key: 'set', className: 'sm-hub-meta sm-hub-set', title: `${t('badge.hubSet.tip', { title: hubRow.topicSetTitle })}` }, hubRow.topicSetTitle)
                  : null,
                hubRow.branches > 0
                  ? h('span', {
                      key: 'branches', className: 'sm-hub-meta',
                      title: t('side.branches', { count: hubRow.branches, working: hubRow.workingBranches }),
                    }, hubRow.workingBranches > 0 ? `${hubRow.branches}·${hubRow.workingBranches}` : String(hubRow.branches))
                  : null,
                current ? h('span', { key: 'cur', className: 'sm-hub-meta' }, t('side.current')) : null,
              ),
              h('button', {
                key: 'rename', type: 'button', className: 'sm-hub-more',
                title: t('title.rename'), 'aria-label': t('title.rename'),
                onClick: () => p.onOpenTitleEditor(hubRow.sessionId, hubRow.title, 'hub'),
              }, '⋯'),
            )
          }),
        ),
    h('div', { key: 'foot', className: 'sm-side-foot' },
      h(Button, {
        key: 'new', className: 'sm-newhub', size: 'sm', label: t('side.new'),
        title: t('composer.title'),
        disabled: p.launching,
        onClick: p.onCreateHubNow,
      }),
    ),
  )
}

export interface TitleModalProps {
  t: TranslateFn
  editor?: { sessionId: string; current: string; kind: 'hub' | 'branch' }
  draft: string
  setDraft: (value: string) => void
  error: string
  setError: (value: string) => void
  busy: boolean
  onClose: () => void
  onSave: () => void
}

export function renderTitleModal(p: TitleModalProps): ReactNode {
  const { t, editor } = p
  if (!editor) return null
  const bytes = titleBytes(p.draft)
  return h('div', {
    key: 'title-modal', className: 'sm-modal-backdrop',
    onClick: p.onClose,
  },
    h('div', {
      key: 'dialog', className: 'sm-modal', role: 'dialog', 'aria-modal': 'true',
      onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
    },
      h('h3', { key: 'title' }, t('title.rename.title')),
      h('p', { key: 'hint', className: 'sm-modal-hint' }, t('title.rename.hint')),
      h('div', { key: 'current', className: 'sm-sub' }, t('title.rename.current', { title: editor.current })),
      h('input', {
        key: 'input', className: 'sm-input', value: p.draft, autoFocus: true,
        onChange: (event: { target: { value: string } }) => { p.setDraft(event.target.value); p.setError('') },
      }),
      h('div', {
        key: 'bytes',
        className: bytes > 80 ? 'sm-error' : 'sm-sub',
      },
        bytes > 80
          ? t('title.bytes.over', { bytes })
          : t('title.bytes', { bytes })),
      p.error ? h('div', { key: 'err', className: 'sm-error' }, p.error) : null,
      h('div', { key: 'actions', className: 'sm-actions' },
        h(Button, {
          key: 'save', variant: 'primary', label: t('title.save'),
          disabled: p.busy || !p.draft.trim() || bytes > 80,
          onClick: p.onSave,
        }),
        h(Button, { key: 'cancel', label: t('title.cancel'), onClick: p.onClose }),
      ),
    ),
  )
}
