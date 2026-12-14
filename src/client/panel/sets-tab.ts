/**
 * Topic sets tab & topic detail view renderers.
 * @module supermemory/client/panel/sets-tab
 */
import { createElement as h, type ReactNode } from 'react'
import { Button, EmptyState, clickableRowProps, tagChips } from './primitives.ts'
import type { TopicSetView, TranslateFn } from './types.ts'

function memberStatusBadge(t: TranslateFn, status: string): ReactNode {
  if (status === 'working') {
    return h('span', { key: 's', className: 'sm-badge', 'data-tone': 'success' }, t('topic.status.working'))
  }
  if (status === 'live') {
    return h('span', { key: 's', className: 'sm-badge', 'data-tone': 'success' }, t('topic.status.live'))
  }
  if (status === 'failed') {
    return h('span', { key: 's', className: 'sm-badge', 'data-tone': 'danger' }, t('topic.status.failed'))
  }
  if (status === 'offline') {
    return h('span', { key: 's', className: 'sm-badge' }, t('topic.status.offline'))
  }
  if (status === 'unknown') {
    return h('span', { key: 's', className: 'sm-badge' }, t('topic.status.unknown'))
  }
  return h('span', { key: 's', className: 'sm-badge' }, t('topic.status.idle'))
}

function topicStatusBadges(t: TranslateFn, topicSet: TopicSetView): ReactNode[] {
  const idle = topicSet.idle ?? 0
  const failed = topicSet.failed ?? 0
  const offline = topicSet.offline ?? 0
  return [
    h('span', { key: 'n', className: 'sm-badge' }, t('sets.sessions', { count: topicSet.sessions })),
    topicSet.live > 0
      ? h('span', { key: 'l', className: 'sm-badge', 'data-tone': 'success' }, t('sets.live', { count: topicSet.live }))
      : null,
    idle > 0
      ? h('span', { key: 'i', className: 'sm-badge' }, t('sets.idle', { count: idle }))
      : null,
    failed > 0
      ? h('span', { key: 'f', className: 'sm-badge', 'data-tone': 'danger' }, t('sets.failed', { count: failed }))
      : null,
    offline > 0
      ? h('span', { key: 'o', className: 'sm-badge' }, t('sets.offline', { count: offline }))
      : null,
    topicSet.model ? h('span', { key: 'm', className: 'sm-badge' }, topicSet.model) : null,
  ]
}

export interface SetsTabProps {
  t: TranslateFn
  setsQuery: string
  setSetsQuery: (value: string) => void
  filteredSets: TopicSetView[]
  totalSets: number
  onRefresh: () => void
  onOpenTopic: (id: string) => void
}

export function renderSetsTab(p: SetsTabProps): ReactNode {
  const { t } = p
  return [
    h('div', { key: 'search', className: 'sm-toolbar' },
      h('input', {
        key: 'input', className: 'sm-input', value: p.setsQuery,
        placeholder: t('sets.search'),
        onChange: (event: { target: { value: string } }) => p.setSetsQuery(event.target.value),
      }),
      p.setsQuery ? h(Button, { key: 'clear', label: t('sets.clear'), onClick: () => p.setSetsQuery('') }) : null,
      h(Button, { key: 'refresh', label: t('hub.refresh'), onClick: p.onRefresh }),
    ),
    h('div', { key: 'stats', className: 'sm-stats-line' },
      h('span', { key: 'count' }, t('sets.stats', {
        shown: p.filteredSets.length, total: p.totalSets,
      })),
    ),
    h('div', { key: 'list', className: 'sm-list' },
      p.filteredSets.length === 0
        ? h(EmptyState, { key: 'empty', label: t('sets.empty'), hint: t('sets.empty.hint') })
        : p.filteredSets.map((topicSet) =>
            h('div', {
              key: topicSet.id, className: 'sm-item', 'data-clickable': 'true',
              onClick: () => p.onOpenTopic(topicSet.id),
            },
              h('div', { key: 'row', className: 'sm-row' },
                h('span', { key: 'title', className: 'sm-title' }, topicSet.title),
                ...topicStatusBadges(t, topicSet),
              ),
              tagChips(topicSet.tags),
              h('div', { key: 'summary', className: 'sm-body-text' }, topicSet.summary || t('sets.noBody')),
              h('div', { key: 'actions', className: 'sm-actions' },
                h(Button, {
                  key: 'open', size: 'sm', label: t('sets.open'),
                  onClick: (event: { stopPropagation: () => void }) => {
                    event.stopPropagation()
                    p.onOpenTopic(topicSet.id)
                  },
                }),
              ),
            ),
          ),
    ),
  ]
}

export interface TopicDetailProps {
  t: TranslateFn
  topicSet?: TopicSetView
  reply: string
  setReply: (value: string) => void
  summaryDraft?: string
  setSummaryDraft: (value: string) => void
  summaryTagsDraft?: string[]
  setSummaryTagsDraft: (value: string[]) => void
  onBack: () => void
  onOpenBranch: (branchSessionId: string) => void
  onSelectHub: (hubSessionId: string) => void
  onSendFollowup: (id: string, text: string) => void
  onSaveSummary: (id: string, summary: string, tags: string[]) => void
}

export function renderTopicDetail(p: TopicDetailProps): ReactNode {
  const { t, topicSet } = p
  if (!topicSet) {
    return h(EmptyState, { key: 'missing', label: t('hub.empty'), hint: t('hub.empty.hint') })
  }
  return [
    h(Button, { key: 'back', className: 'sm-back', label: t('topic.back'), onClick: p.onBack }),
    h('div', { key: 'card', className: 'sm-card' },
      h('div', { key: 'head', className: 'sm-card-head' },
        h('h3', { key: 'title' }, topicSet.title),
      ),
      tagChips(topicSet.tags),
      h('div', { key: 'meta', className: 'sm-row', style: { marginTop: 8 } },
        ...topicStatusBadges(t, topicSet),
      ),
    ),
    h('div', { key: 'members', className: 'sm-card' },
      h('div', { key: 'head', className: 'sm-card-head' },
        h('h3', { key: 'title' }, t('topic.members')),
        h('span', { key: 'count', className: 'sm-badge' }, String(topicSet.branches.length)),
      ),
      topicSet.branches.length === 0
        ? h(EmptyState, { label: t('topic.noMembers') })
        : h('div', { className: 'sm-list' },
            topicSet.branches.map((branch) =>
              h('div', {
                key: branch.sessionId,
                className: 'sm-item',
                // Keyboard-reachable like a real control; inner buttons keep their
                // own activation (clickableRowProps ignores bubbled events).
                ...clickableRowProps(() => (branch.kind === 'fork'
                  ? p.onOpenBranch(branch.sessionId)
                  : p.onSelectHub(branch.sessionId))),
              },
                h('div', { className: 'sm-row' },
                  h('span', { className: 'sm-title' }, branch.title || branch.sessionId.slice(0, 12)),
                  h('span', { key: 'k', className: 'sm-badge', 'data-tone': branch.kind === 'fork' ? 'accent' : undefined }, branch.kind === 'fork' ? t('topic.branch') : t('topic.root')),
                  memberStatusBadge(t, branch.status),
                  branch.kind === 'fork' && branch.topicSetTitle
                    ? h('span', { key: 'own', className: 'sm-badge', title: t('branches.ownSet') }, branch.topicSetTitle)
                    : null,
                  branch.kind === 'fork' && (branch.hubs ?? 0) > 1
                    ? h('span', { key: 'sh', className: 'sm-badge', 'data-tone': 'accent' }, t('branches.shared', { count: (branch.hubs ?? 1) - 1 }))
                    : null,
                  branch.model ? h('span', { key: 'm', className: 'sm-badge' }, branch.model) : null,
                ),
                h('div', { className: 'sm-id-mono' }, branch.sessionId),
                branch.task ? h('div', { key: 'task', className: 'sm-sub' }, t('topic.taskValue', { value: branch.task })) : null,
                branch.tags && branch.tags.length > 0 ? tagChips(branch.tags) : null,
              ),
            ),
          ),
    ),
    h('div', { key: 'reply', className: 'sm-card' },
      h('h3', null, t('topic.reply')),
      h('textarea', {
        key: 'input', className: 'sm-textarea', value: p.reply,
        placeholder: t('topic.reply.placeholder'),
        onChange: (event: { target: { value: string } }) => p.setReply(event.target.value),
      }),
      h('div', { className: 'sm-actions' },
        h(Button, {
          key: 'send', variant: 'primary', label: t('topic.reply.send'), disabled: !p.reply.trim(),
          onClick: () => p.onSendFollowup(topicSet.id, p.reply.trim()),
        }),
      ),
    ),
    h('div', { key: 'summary', className: 'sm-card' },
      h('h3', null, t('topic.summary')),
      h('div', { className: 'sm-form-label' }, t('memory.tags')),
      h('input', {
        key: 'tags', className: 'sm-input', value: (p.summaryTagsDraft ?? topicSet.tags).join('，'),
        placeholder: t('memory.tags.placeholder'),
        onChange: (event: { target: { value: string } }) => p.setSummaryTagsDraft(
          String(event.target.value).split(/[,，、;；\s]+/).map((tag) => tag.trim()).filter(Boolean),
        ),
      }),
      h('div', { key: 'bodyLabel', className: 'sm-form-label', style: { marginTop: 6 } }, t('memory.body')),
      h('textarea', {
        key: 'input', className: 'sm-textarea', value: p.summaryDraft ?? topicSet.summary,
        onChange: (event: { target: { value: string } }) => p.setSummaryDraft(event.target.value),
      }),
      h('div', { className: 'sm-actions' },
        h(Button, {
          key: 'save', label: t('topic.summary.save'),
          onClick: () => p.onSaveSummary(
            topicSet.id,
            (p.summaryDraft ?? topicSet.summary).slice(0, 500),
            p.summaryTagsDraft ?? topicSet.tags,
          ),
        }),
      ),
    ),
  ]
}
