/**
 * Branch session detail renderer: header metadata, tags, session summary,
 * failure cause & recovery controls, open questions, recent dispatches,
 * and the "浏览完整内容" button into the full conversation view.
 *
 * R63: the failure card is fully client-localized. The host only ships
 * structured facts (status / cutOff / retryable / needsModelChange / canResume),
 * so an English UI never renders the host's Chinese prose.
 * @module supermemory/client/panel/branch-detail
 */
import { createElement as h, type ReactNode } from 'react'
import { Button, EmptyState, branchAgo, branchStatusKey, fmtTime, tagChips } from './primitives.ts'
import { dispatchRowTitle, dispatchStatusLabel } from './row-helpers.ts'
export { dispatchRowTitle, dispatchStatusLabel } from './row-helpers.ts'
import { failureCategoryText, failureReasonText, failureStageText, failureSuggestionKeys, mustSwitchModelOf } from './failure-view.ts'
import type { BranchDetailView, ModelCatalogView, TranslateFn } from './types.ts'

export interface BranchDetailProps {
  t: TranslateFn
  branchSessionId: string
  detail?: BranchDetailView
  loading?: boolean
  busy?: boolean
  catalog?: ModelCatalogView
  /** True while the model catalog is being (re)loaded after a failure. */
  resumeModel: string
  setResumeModel: (value: string) => void
  /** Reload the runtime model catalog (the failure card's retry entry). */
  onRefreshCatalogs: () => void
  /** Two-step ignore: request opens the confirmation, cancel closes it. */
  ignoreConfirm: boolean
  onIgnoreRequest: () => void
  onIgnoreCancel: () => void
  onBack: () => void
  onRefresh: () => void
  onBrowseFull: (sessionId: string) => void
  onOpenDsh: (sessionId: string) => void
  onOpenTopic?: (topicSetId: string) => void
  onRename?: (sessionId: string, currentTitle: string) => void
  onResetTitle?: (sessionId: string) => void
  onResumeBranch: (sessionId: string) => void
  onIgnoreFailure: (sessionId: string) => void
  /** Dispatch ids currently expanded in the collapsible 「派发记录」 list. */
  expandedDispatches?: ReadonlySet<string>
  onToggleDispatch?: (dispatchId: string) => void
  /** Compact mode when rendered inside DSH's narrow right sidebar. */
  compact?: boolean
}

export function renderBranchDetail(p: BranchDetailProps): ReactNode {
  const { t, detail } = p
  if (!detail) {
    const loading = p.loading !== false
    return h('div', { key: 'bd-missing', className: 'sm-list' },
      h('div', { key: 'crumb', className: 'sm-crumb' },
        h(Button, { key: 'back', size: 'sm', label: t('branch.back'), onClick: p.onBack }),
        h(Button, { key: 'refresh', size: 'sm', label: t('hub.refresh'), disabled: p.busy || loading, onClick: p.onRefresh }),
      ),
      loading
        // First frame after opening a branch: an explicit loading line, never a
        // flash of "not found" while getBranchDetail is still in flight.
        ? h('div', { key: 'loading', className: 'sm-muted' }, t('branch.loading'))
        : h(EmptyState, { key: 'empty', label: t('branch.notFound'), hint: t('branch.notFound.hint') }),
    )
  }

  const failure = detail.failure
  const modelChoices = p.catalog?.models ?? []
  const mustSwitchModel = mustSwitchModelOf(failure)
  const resumeDisabled = Boolean(p.busy) || (mustSwitchModel && !p.resumeModel)
  const hasBlockingQuestion = detail.openQuestions.some((question) => question.blocking)
  const suggestionKeys = failure ? failureSuggestionKeys(failure, hasBlockingQuestion) : []
  const stageText = failure ? failureStageText(failure, t) : ''
  const categoryText = failure ? failureCategoryText(failure, t) : ''
  const reasonText = failure ? failureReasonText(failure, t) : ''

  return h('div', { key: 'bd', className: 'sm-list' },
    h('div', { key: 'crumb', className: 'sm-crumb' },
      h(Button, { key: 'back', size: 'sm', label: t('branch.back'), onClick: p.onBack }),
      h('span', { key: 'path', className: 'sm-muted' }, `${t('tab.branches')} / ${detail.title}`),
      h('span', { key: 'grow', style: { flex: 1 } }),
      h(Button, { key: 'refresh', size: 'sm', label: t('hub.refresh'), disabled: p.busy, onClick: p.onRefresh }),
    ),

    // ---- Header & primary actions ----
    h('div', { key: 'head-card', className: 'sm-card sm-form-col' },
      h('div', { key: 'top', className: 'sm-row-between' },
        h('div', { key: 'title-row', className: 'sm-row' },
          h('h3', { key: 'title', style: { fontSize: 15 } }, detail.title),
          h('span', { key: 'state', className: 'sm-badge', 'data-state': detail.status }, t(branchStatusKey(detail.status))),
          h('span', {
            key: 'online', className: 'sm-badge',
            'data-tone': detail.online ? 'success' : undefined,
          }, detail.online ? t('branch.online') : t('branch.offline')),
          // R63: a sealed branch is never auto-reused, but manual resume and an
          // explicit dispatch still work — say so instead of hiding the fact.
          detail.sealed
            ? h('span', {
                key: 'sealed', className: 'sm-badge', 'data-tone': 'warn',
                title: t('branch.sealed.tip'),
              }, t('branch.sealed'))
            : null,
          detail.topicSetTitle
            ? h('span', {
                key: 'set', className: 'sm-badge', 'data-tone': 'accent',
                style: detail.topicSetId && p.onOpenTopic ? { cursor: 'pointer' } : undefined,
                onClick: detail.topicSetId && p.onOpenTopic ? () => p.onOpenTopic?.(detail.topicSetId!) : undefined,
              }, t('branches.set', { title: detail.topicSetTitle }))
            : null,
          detail.shared
            ? h('span', { key: 'shared', className: 'sm-badge', 'data-tone': 'accent', title: detail.hubs.join(', ') }, t('branches.shared', { count: detail.hubs.length - 1 }))
            : null,
          detail.groupId ? h('span', { key: 'grp', className: 'sm-badge', 'data-tone': 'accent' }, t('branches.group')) : null,
        ),
      ),
      detail.tags.length > 0 ? tagChips(detail.tags) : null,
      // Sealing only blocks automatic reuse; say that out loud next to the badge.
      detail.sealed ? h('div', { key: 'sealed-note', className: 'sm-desc' }, t('branch.sealed.tip')) : null,
      h('div', { key: 'sid', className: 'sm-id-mono' }, detail.branchSessionId),
      h('div', { key: 'meta', className: 'sm-meta-grid' },
        detail.purpose
          ? h('div', { key: 'purpose', className: 'sm-meta-cell' },
              h('span', { className: 'sm-meta-k' }, t('branch.meta.purpose')),
              h('span', { className: 'sm-meta-v', title: detail.purpose }, detail.purpose),
            )
          : null,
        h('div', { key: 'model', className: 'sm-meta-cell' },
          h('span', { className: 'sm-meta-k' }, t('branch.meta.model')),
          h('span', { className: 'sm-meta-v', title: detail.model || '—' }, detail.model || '—'),
        ),
        detail.capability
          ? h('div', { key: 'cap', className: 'sm-meta-cell' },
              h('span', { className: 'sm-meta-k' }, t('branch.meta.capability')),
              h('span', { className: 'sm-meta-v' }, detail.capability),
            )
          : null,
        h('div', { key: 'dispatches', className: 'sm-meta-cell' },
          h('span', { className: 'sm-meta-k' }, t('branch.dispatches.title')),
          h('span', { className: 'sm-meta-v' }, t('branches.dispatches', { count: detail.dispatches })),
        ),
        h('div', { key: 'last', className: 'sm-meta-cell' },
          h('span', { className: 'sm-meta-k' }, t('branch.meta.lastActive')),
          h('span', { className: 'sm-meta-v', title: fmtTime(detail.lastActivityAt) }, `${branchAgo(detail.lastActivityAt, t)} · ${fmtTime(detail.lastActivityAt)}`),
        ),
      ),
      h('div', { key: 'actions', className: 'sm-actions' },
        h(Button, {
          key: 'browse', variant: 'primary', label: t('branch.browseFull'),
          onClick: () => p.onBrowseFull(detail.branchSessionId),
        }),
        h(Button, {
          key: 'dsh', label: t('branch.openDsh'),
          onClick: () => p.onOpenDsh(detail.branchSessionId),
        }),
        p.onRename
          ? h(Button, {
              key: 'rename', size: 'sm', label: t('title.rename'),
              onClick: () => p.onRename?.(detail.branchSessionId, detail.title),
            })
          : null,
        detail.titleState === 'user-locked' && p.onResetTitle
          ? h(Button, {
              key: 'reset', size: 'sm', label: t('title.reset'),
              onClick: () => p.onResetTitle?.(detail.branchSessionId),
            })
          : null,
      ),
    ),

    // ---- Failure diagnosis & recovery card ----
    failure
      ? h('div', { key: 'failure', className: 'sm-failure-card' },
          h('div', { key: 'fhead', className: 'sm-row-between' },
            h('div', { key: 'left', className: 'sm-row' },
              h('h3', { key: 'title' }, t('branch.failure.title')),
              stageText
                ? h('span', { key: 'stage', className: 'sm-badge', 'data-tone': 'danger' }, t('branch.failure.stageValue', { value: stageText }))
                : null,
              categoryText
                ? h('span', { key: 'cat', className: 'sm-badge', 'data-tone': 'warn' }, t('branch.failure.categoryValue', { value: categoryText }))
                : null,
              failure.turnEndReason
                ? h('code', { key: 'turn', className: 'sm-code', title: failure.turnEndReason }, failure.turnEndReason)
                : null,
            ),
            h('span', { key: 'at', className: 'sm-sub' }, fmtTime(failure.occurredAt)),
          ),
          // Use the existing branch.failure.code label for the structured code.
          failure.code
            ? h('div', { key: 'fcode', className: 'sm-kv' },
                h('span', { key: 'k', className: 'sm-kv-k' }, t('branch.failure.code')),
                h('code', { key: 'v', className: 'sm-code' }, failure.code),
              )
            : null,
          h('div', { key: 'reason-wrap', className: 'sm-form-col' },
            h('div', { key: 'label', className: 'sm-form-label' }, t('branch.failure.reason')),
            h('div', { key: 'reason', className: 'sm-failure-reason' }, reasonText),
          ),
          failure.model
            ? h('div', { key: 'fmodel', className: 'sm-kv' },
                h('span', { key: 'k', className: 'sm-kv-k' }, t('branch.failure.model')),
                h('span', { key: 'v', className: 'sm-kv-v' },
                  h('code', { className: 'sm-code' }, failure.provider ? `${failure.provider}/${failure.model}` : failure.model)),
              )
            : null,
          failure.partial
            ? h('div', { key: 'partial', className: 'sm-subcard' },
                h('div', { key: 'label', className: 'sm-form-label' }, t('branch.failure.partial')),
                h('div', { key: 'body', className: 'sm-body-text', 'data-open': 'true' }, failure.partial),
              )
            : null,
          suggestionKeys.length > 0
            ? h('div', { key: 'sug', className: 'sm-subcard' },
                h('div', { key: 'label', className: 'sm-form-label' }, t('branch.failure.suggestions')),
                h('ol', { key: 'list', className: 'sm-bullet-list' },
                  suggestionKeys.map((key) => h('li', { key }, t(`branch.failure.suggestion.${key}`))),
                ),
              )
            : null,
          h('div', { key: 'recover', className: 'sm-form-col' },
            failure.canResume && modelChoices.length > 0
              ? h('div', { key: 'inputs', className: 'sm-form-row' },
                  h('label', { key: 'mopt', className: 'sm-opt' },
                    h('span', { key: 'l', className: 'sm-opt-label' }, t('branch.failure.selectModel')),
                    h('select', {
                      key: 'sel', className: 'sm-opt-select', value: p.resumeModel,
                      onChange: (event: { target: { value: string } }) => p.setResumeModel(event.target.value),
                    },
                      // A must-switch-model failure has no usable "keep current"
                      // option: offering it would send the user into a refused resume.
                      // The disabled placeholder keeps the controlled select honest
                      // (value '' matches a real option, so nothing looks pre-picked).
                      mustSwitchModel
                        ? h('option', { key: 'pick', value: '', disabled: true }, t('branch.failure.selectModel.placeholder'))
                        : h('option', { key: 'keep', value: '' }, t('branch.failure.keepModel')),
                      modelChoices.map((model) => {
                        const id = `${model.provider}/${model.id}`
                        return h('option', { key: id, value: id }, id)
                      }),
                    ),
                  ),
                  mustSwitchModel
                    ? h('span', { key: 'req', className: 'sm-desc' }, t('branch.failure.selectModel.required'))
                    : null,
                )
              : failure.canResume
                // An empty/failed catalog must say so and offer a retry instead of
                // silently rendering no model picker at all.
                ? h('div', { key: 'catalog', className: 'sm-subcard' },
                    h('div', { key: 'l', className: 'sm-form-label' }, t('branch.failure.selectModel')),
                    h('div', { key: 'text', className: 'sm-muted' }, t('branch.failure.catalogEmpty')),
                    h('div', { key: 'acts', className: 'sm-actions' },
                      h(Button, {
                        key: 'retryCatalog', size: 'sm', label: t('branch.failure.catalogRetry'),
                        disabled: p.busy, onClick: p.onRefreshCatalogs,
                      }),
                    ),
                  )
                : null,
            h('div', { key: 'ract', className: 'sm-actions' },
              failure.canResume
                ? h(Button, {
                    key: 'resume', variant: 'primary',
                    label: (mustSwitchModel || p.resumeModel) ? t('branch.failure.resumeWithModel') : t('branch.failure.resume'),
                    disabled: resumeDisabled,
                    title: mustSwitchModel && !p.resumeModel ? t('branch.failure.selectModel.required') : undefined,
                    onClick: () => p.onResumeBranch(detail.branchSessionId),
                  })
                : null,
              p.ignoreConfirm
                ? h('div', { key: 'ignore-confirm', className: 'sm-ignore-confirm' },
                    h('div', { key: 'text', className: 'sm-desc' }, t('branch.failure.ignore.confirm')),
                    h('div', { key: 'acts', className: 'sm-actions' },
                      h(Button, {
                        key: 'ignoreYes', size: 'sm', variant: 'danger',
                        label: t('branch.failure.ignore.confirmAction'), disabled: p.busy,
                        onClick: () => p.onIgnoreFailure(detail.branchSessionId),
                      }),
                      h(Button, { key: 'ignoreNo', size: 'sm', label: t('memory.cancel'), onClick: p.onIgnoreCancel }),
                    ),
                  )
                : h(Button, {
                    key: 'ignore',
                    label: t('branch.failure.ignore'),
                    title: t('branch.failure.ignoreTip'),
                    disabled: p.busy,
                    onClick: p.onIgnoreRequest,
                  }),
              h(Button, {
                key: 'browse', size: 'sm', label: t('branch.browseFull'),
                onClick: () => p.onBrowseFull(detail.branchSessionId),
              }),
              h(Button, {
                key: 'dsh', size: 'sm', label: t('branch.openDsh'),
                onClick: () => p.onOpenDsh(detail.branchSessionId),
              }),
            ),
          ),
        )
      : null,

    // ---- Open questions card (if any) ----
    detail.openQuestions.length > 0
      ? h('div', { key: 'questions', className: 'sm-card sm-form-col' },
          h('div', { key: 'head', className: 'sm-card-head', style: { marginBottom: 0 } },
            h('h3', { key: 'title' }, t('branch.questions.title')),
            h('span', { key: 'cnt', className: 'sm-badge', 'data-tone': 'warn' }, String(detail.openQuestions.length)),
          ),
          detail.openQuestions.map((question) =>
            h('div', { key: question.id, className: 'sm-subcard' },
              h('div', { key: 'qhead', className: 'sm-row-between' },
                h('div', { key: 'left', className: 'sm-row' },
                  h('span', { key: 't', className: 'sm-title' }, question.title || question.id),
                  // A blocking question is what actually stops the next dispatch, so
                  // the card has to show it (and its answers) at a glance.
                  h('span', {
                    key: 'blocking', className: 'sm-badge',
                    'data-tone': question.blocking ? 'danger' : undefined,
                  }, question.blocking ? t('branch.question.blocking') : t('branch.question.nonBlocking')),
                  question.severity
                    ? h('span', { key: 'sev', className: 'sm-badge' }, t('branch.question.severityValue', { value: question.severity }))
                    : null,
                ),
                h('span', { key: 'at', className: 'sm-sub' }, fmtTime(question.createdAt)),
              ),
              h('div', { key: 'qbody', className: 'sm-body-text', 'data-open': 'true' }, question.question),
              question.options.length > 0
                ? h('div', { key: 'opts', className: 'sm-form-col' },
                    h('div', { key: 'l', className: 'sm-form-label' }, t('branch.question.options')),
                    h('ul', { key: 'ul', className: 'sm-bullet-list' },
                      question.options.map((option, index) => h('li', { key: index }, option)),
                    ),
                  )
                : null,
              question.progress ? h('div', { key: 'prog', className: 'sm-sub' }, question.progress) : null,
              question.defaultPlan
                ? h('div', { key: 'plan', className: 'sm-subcard' },
                    h('div', { key: 'l', className: 'sm-form-label' }, t('branch.question.defaultPlan')),
                    h('div', { key: 'body', className: 'sm-body-text', 'data-open': 'true' }, question.defaultPlan),
                  )
                : null,
            ),
          ),
        )
      : null,

    // ---- Collapsible dispatches timeline (title + fold) ----
    h('div', { key: 'dispatches', className: 'sm-card sm-form-col' },
      h('div', { key: 'head', className: 'sm-card-head', style: { marginBottom: 0 } },
        h('div', { key: 'left', className: 'sm-row' },
          h('h3', { key: 'title' }, t('branch.dispatches.title')),
          h('span', { key: 'cnt', className: 'sm-badge' }, String(detail.recentDispatches.length)),
        ),
      ),
      detail.recentDispatches.length === 0
        ? h('div', { key: 'empty', className: 'sm-muted' }, t('branch.dispatches.empty'))
        : h('div', { key: 'list', className: 'sm-list' },
            detail.recentDispatches.map((row) => {
              const st = dispatchStatusLabel(row.status, t)
              const open = Boolean(p.expandedDispatches?.has(row.dispatchId))
              const rowTitle = dispatchRowTitle(row)
              return h('div', {
                key: row.dispatchId,
                className: 'sm-dispatch-row',
                'data-status': row.status,
                'data-open': open ? 'true' : undefined,
              },
                h('button', {
                  key: 'toggle',
                  type: 'button',
                  className: 'sm-dispatch-toggle',
                  'aria-expanded': open,
                  onClick: () => p.onToggleDispatch?.(row.dispatchId),
                },
                  h('span', { key: 'ch', className: 'sm-dispatch-chev', 'data-open': open ? 'true' : undefined, 'aria-hidden': true }, '▸'),
                  h('span', { key: 'st', className: 'sm-badge', 'data-tone': st.tone }, st.label),
                  row.ignored ? h('span', { key: 'ign', className: 'sm-badge' }, t('branch.dispatch.ignored')) : null,
                  h('span', { key: 'title', className: 'sm-dispatch-title', title: rowTitle }, rowTitle),
                  h('span', { key: 'at', className: 'sm-sub sm-dispatch-time' }, fmtTime(row.updatedAt || row.createdAt)),
                ),
                open
                  ? h('div', { key: 'body', className: 'sm-dispatch-body' },
                      h('div', { key: 'meta', className: 'sm-row' },
                        row.model ? h('span', { key: 'm', className: 'sm-badge' }, row.model) : null,
                        row.capability ? h('span', { key: 'c', className: 'sm-badge' }, row.capability) : null,
                        row.turnEndReason ? h('code', { key: 'r', className: 'sm-code' }, row.turnEndReason) : null,
                        h('span', { key: 'id', className: 'sm-id-mono' }, row.dispatchId),
                      ),
                      row.task ? h('div', { key: 'task', className: 'sm-body-text', 'data-open': 'true' }, row.task) : null,
                      row.errorMessage ? h('div', { key: 'err', className: 'sm-sub sm-error-text' }, row.errorMessage) : null,
                    )
                  : null,
              )
            }),
          ),
    ),
  )
}
