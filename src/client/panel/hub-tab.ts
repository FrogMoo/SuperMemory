/**
 * Hub tab view renderer: session composer card, launch receipt, hub branches, and current session card.
 * @module supermemory/client/panel/hub-tab
 */
import { createElement as h, type ReactNode } from 'react'
import { BranchList, Button, tagChips } from './primitives.ts'
import { workspaceIdentityOf } from './row-helpers.ts'
import type {
  AgentPresetView,
  HubBranchView,
  HubSessionView,
  ModelCatalogView,
  PermissionCatalogView,
  TopicSetView,
  TranslateFn,
} from './types.ts'

export interface HubTabProps {
  t: TranslateFn
  sessionId: string
  isSelectedFromRail?: boolean
  workspaces: Array<{ workspaceId?: string; id?: string; path: string; title?: string }>
  launchCwd: string
  /** Stable selected Workspace key (workspaceId on 0.4+, legacy id/path otherwise). */
  launchWorkspaceKey: string
  changeWorkspace: (path: string) => void
  presets: AgentPresetView[]
  catalog?: ModelCatalogView
  permissions?: PermissionCatalogView
  launchPreset: string
  setLaunchPreset: (value: string) => void
  launchModel: string
  setLaunchModel: (value: string) => void
  launchPermission: string
  setLaunchPermission: (value: string) => void
  launchSets: TopicSetView[]
  launchSelected: string[]
  toggleLaunchSet: (id: string) => void
  showNewSet: boolean
  toggleShowNewSet: () => void
  launchNewTitle: string
  setLaunchNewTitle: (value: string) => void
  onLaunchCreateSet: () => void
  createdSet?: { title: string; tags: string[] }
  composerText: string
  setComposerText: (value: string) => void
  launching: boolean
  onStartLaunch: (mode: 'chat' | 'bare') => void
  receipt?: { id: string; message: string; kind: 'hub' | 'sets' }
  onOpenSession: (id: string) => void
  onDismissReceipt: () => void
  hubBranches: HubBranchView[]
  onOpenBranch: (id: string) => void
  onBrowseHubChat: (id: string) => void
  currentHubRow?: HubSessionView
  onRefreshHub: () => void
  onOpenTitleEditor: (sessionId: string, current: string, kind: 'hub' | 'branch') => void
  onResetTitle: (sessionId: string) => void
  onRepairTitle: (sessionId: string) => void
  /** A panel-wide mutation is running: branch rows disable their inline actions. */
  busy?: boolean
  /** Two-step ignore: which branch row has its confirmation open. */
  ignoreConfirmId?: string
  onIgnoreRequest: (sessionId: string) => void
  onIgnoreCancel: () => void
  onIgnoreBranchFailure: (sessionId: string) => void
}

export function renderHubTab(p: HubTabProps): ReactNode {
  const { t } = p

  const composerView: ReactNode = h('div', { key: 'composer', className: 'sm-card sm-dispatch' },
    h('div', { key: 'head', className: 'sm-card-head' },
      h('h3', { key: 'title' }, t('composer.title')),
      h('span', { key: 'desc', className: 'sm-muted' }, t('composer.desc')),
    ),
    h('textarea', {
      key: 'input', className: 'sm-textarea', rows: 3,
      value: p.composerText,
      placeholder: t('composer.placeholder'),
      onChange: (event: { target: { value: string } }) => p.setComposerText(event.target.value),
      onKeyDown: (event: { key: string; ctrlKey?: boolean; metaKey?: boolean; preventDefault: () => void }) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault()
          p.onStartLaunch('chat')
        }
      },
    }),
    h('div', { key: 'opts', className: 'sm-composer-opts' },
      h('label', { key: 'ws', className: 'sm-opt' },
        h('span', { key: 'label', className: 'sm-opt-label' }, t('launch.workspace')),
        h('select', {
          key: 'select', className: 'sm-opt-select', value: p.launchWorkspaceKey,
          onChange: (event: { target: { value: string } }) => p.changeWorkspace(event.target.value),
        },
          p.workspaces.length === 0
            ? h('option', { key: 'current', value: p.launchWorkspaceKey }, p.launchCwd || '—')
            : [
                ...(p.launchCwd && !p.workspaces.some((workspace) =>
                  workspaceIdentityOf(workspace) === p.launchWorkspaceKey || workspace.path === p.launchCwd)
                  ? [h('option', { key: 'current', value: p.launchWorkspaceKey }, p.launchCwd)]
                  : []),
                ...p.workspaces.map((workspace) => {
                  const key = workspaceIdentityOf(workspace)
                  return h('option', {
                    key,
                    value: key,
                    title: workspace.path,
                  }, workspace.title || workspace.path)
                }),
              ],
        ),
      ),
      h('label', { key: 'preset', className: 'sm-opt' },
        h('span', { key: 'label', className: 'sm-opt-label' }, t('launch.preset')),
        h('select', {
          key: 'select', className: 'sm-opt-select', value: p.launchPreset,
          onChange: (event: { target: { value: string } }) => p.setLaunchPreset(event.target.value),
        },
          h('option', { key: 'default', value: '' }, t('launch.default')),
          p.presets.map((preset) =>
            h('option', {
              key: preset.id, value: preset.id,
              title: preset.description || undefined,
            }, (preset.name || preset.id) + (preset.isDefault ? `（${t('launch.defaultMark')}）` : '')),
          ),
        ),
      ),
      h('label', { key: 'model', className: 'sm-opt' },
        h('span', { key: 'label', className: 'sm-opt-label' }, t('launch.model')),
        h('select', {
          key: 'select', className: 'sm-opt-select', value: p.launchModel,
          onChange: (event: { target: { value: string } }) => p.setLaunchModel(event.target.value),
        },
          h('option', { key: 'default', value: '' }, t('launch.default')),
          (p.catalog?.models ?? []).map((model) =>
            h('option', {
              key: `${model.provider}/${model.id}`, value: `${model.provider}/${model.id}`,
              title: model.name || undefined,
            }, `${model.provider}/${model.id}`),
          ),
        ),
      ),
      h('label', { key: 'permission', className: 'sm-opt' },
        h('span', { key: 'label', className: 'sm-opt-label' }, t('launch.permission')),
        h('select', {
          key: 'select', className: 'sm-opt-select', value: p.launchPermission,
          onChange: (event: { target: { value: string } }) => p.setLaunchPermission(event.target.value),
        },
          h('option', {
            key: 'default', value: '',
            title: (p.permissions?.options ?? []).find((option) => option.value === p.permissions?.defaultPreset)?.description || undefined,
          }, p.permissions?.defaultPreset ? `${t('launch.default')}（${p.permissions.defaultPreset}）` : t('launch.default')),
          (p.permissions?.options ?? []).map((option) =>
            h('option', { key: option.value, value: option.value, title: option.description || undefined }, option.name || option.value),
          ),
        ),
      ),
    ),
    h('div', { key: 'sets', className: 'sm-composer-sets' },
      h('span', { key: 'label', className: 'sm-opt-label' }, t('launch.sets')),
      p.launchSets.length === 0
        ? h('span', { key: 'empty', className: 'sm-muted' }, t('composer.setsEmpty'))
        : p.launchSets.map((topicSet) =>
            h('button', {
              key: topicSet.id, type: 'button', className: 'sm-chip',
              'data-active': String(p.launchSelected.includes(topicSet.id)),
              onClick: () => p.toggleLaunchSet(topicSet.id),
            }, topicSet.title),
          ),
      h('button', {
        key: 'new', type: 'button', className: 'sm-chip', 'data-dashed': 'true',
        onClick: p.toggleShowNewSet,
      }, t('composer.newSet')),
    ),
    p.showNewSet
      ? h('div', { key: 'newset', className: 'sm-form', style: { marginTop: 8, marginBottom: 0 } },
          h('input', {
            key: 'input', className: 'sm-input', value: p.launchNewTitle,
            placeholder: t('newSession.create'),
            onChange: (event: { target: { value: string } }) => p.setLaunchNewTitle(event.target.value),
          }),
          h(Button, {
            key: 'add', label: t('topic.create'), disabled: !p.launchNewTitle.trim() || !p.launchCwd,
            onClick: p.onLaunchCreateSet,
          }),
        )
      : null,
    p.createdSet
      ? h('div', { key: 'createdSet', className: 'sm-set-created' },
          h('span', { key: 'badge', className: 'sm-badge' }, t('sets.created')),
          h('span', { key: 'title' }, p.createdSet.title),
          p.createdSet.tags.length > 0 ? tagChips(p.createdSet.tags) : null,
        )
      : null,
    h('div', { key: 'actions', className: 'sm-actions' },
      h(Button, {
        key: 'send', variant: 'primary', label: t('composer.start'),
        disabled: p.launching || !p.composerText.trim() || !p.launchCwd,
        onClick: () => p.onStartLaunch('chat'),
      }),
      h(Button, {
        key: 'createOnly', label: t('composer.createOnly'), title: t('composer.createOnly.hint'),
        disabled: p.launching || !p.launchCwd,
        onClick: () => p.onStartLaunch('bare'),
      }),
      h('span', { key: 'hint', className: 'sm-muted' }, t('composer.hint')),
    ),
  )

  const receiptView: ReactNode = p.receipt
    ? h('div', { key: 'receipt', className: 'sm-receipt' },
        h('div', { key: 'row', className: 'sm-row' },
          h('span', { key: 'mark', className: 'sm-badge', 'data-tone': 'accent' }, p.receipt.kind === 'sets' ? t('composer.receipt.sets') : t('composer.receipt.hub')),
          h('span', { key: 'text', className: 'sm-title' }, p.receipt.message),
        ),
        h('div', { key: 'meta', className: 'sm-id-mono' }, p.receipt.id),
        h('div', { key: 'actions', className: 'sm-actions' },
          p.receipt.id
            ? h(Button, { key: 'open', size: 'sm', variant: 'primary', label: t('composer.open'), onClick: () => p.onOpenSession(p.receipt!.id) })
            : null,
          h(Button, { key: 'dismiss', size: 'sm', label: t('composer.dismiss'), onClick: p.onDismissReceipt }),
        ),
      )
    : null

  const activeHubId = p.currentHubRow?.sessionId || p.sessionId

  const currentHubCard: ReactNode = h('div', { key: 'current', className: 'sm-card sm-form-col' },
    h('div', { key: 'head', className: 'sm-card-head', style: { marginBottom: 0 } },
      h('div', { key: 'left', className: 'sm-row' },
        h('h3', { key: 'title' }, p.isSelectedFromRail ? t('hub.selected') : t('hub.current')),
        activeHubId
          ? (p.currentHubRow?.live
              ? h('span', { key: 'live', className: 'sm-badge', 'data-tone': 'success' }, t('side.running'))
              : h('span', { key: 'off', className: 'sm-badge' }, t('hub.offline')))
          : null,
        p.currentHubRow?.topicSetTitle
          ? h('span', { key: 'set', className: 'sm-badge', 'data-tone': 'accent' }, t('branches.set', { title: p.currentHubRow.topicSetTitle }))
          : null,
      ),
      h(Button, { key: 'refresh', size: 'sm', label: t('hub.refresh'), onClick: p.onRefreshHub }),
    ),
    p.currentHubRow
      ? h('div', { key: 'title-row', className: 'sm-title' }, p.currentHubRow.title)
      : (!activeHubId ? h('div', { key: 'none', className: 'sm-muted' }, t('hub.current.none')) : null),
    activeHubId ? h('div', { key: 'sid', className: 'sm-id-mono' }, activeHubId) : null,
    activeHubId
      ? h('div', { key: 'title-actions', className: 'sm-actions' },
          h(Button, {
            key: 'browse', size: 'sm', variant: 'primary', label: t('hub.browseFull'),
            onClick: () => p.onBrowseHubChat(activeHubId),
          }),
          h(Button, {
            key: 'open', size: 'sm', label: t('chat.open'),
            onClick: () => p.onOpenSession(activeHubId),
          }),
          p.currentHubRow
            ? h(Button, {
                key: 'rename', size: 'sm', label: t('title.rename'),
                onClick: () => p.onOpenTitleEditor(p.currentHubRow!.sessionId, p.currentHubRow!.title, 'hub'),
              })
            : null,
          p.currentHubRow?.titleState === 'user-locked'
            ? h(Button, { key: 'reset', size: 'sm', label: t('title.reset'), onClick: () => p.onResetTitle(p.currentHubRow!.sessionId) })
            : null,
          p.currentHubRow?.titleRepairable
            ? h(Button, { key: 'repair', size: 'sm', label: t('title.repair'), onClick: () => p.onRepairTitle(p.currentHubRow!.sessionId) })
            : null,
        )
      : null,
  )

  return [
    receiptView,
    currentHubCard,
    BranchList({
      rows: p.hubBranches,
      t,
      onOpen: p.onOpenBranch,
      busy: p.busy,
      ignoreConfirmId: p.ignoreConfirmId,
      onRename: (row) => p.onOpenTitleEditor(row.branchSessionId, row.title, 'branch'),
      onReset: (row) => p.onResetTitle(row.branchSessionId),
      onIgnoreRequest: (row) => p.onIgnoreRequest(row.branchSessionId),
      onIgnoreCancel: p.onIgnoreCancel,
      onIgnoreFailure: (row) => p.onIgnoreBranchFailure(row.branchSessionId),
    }),
    composerView,
  ]
}
