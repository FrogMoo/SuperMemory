/**
 * Pure recovery-view decisions for the branch failure card.
 *
 * Kept free of React/DOM so the panel's client simulation can assert them
 * directly (no react runtime is available to the smoke scripts).
 * @module supermemory/client/panel/failure-view
 */
import type { BranchFailureDetail, TranslateFn } from './types.ts'
export { failureSuggestionKeys, mustSwitchModelOf } from '../../failure-suggestions.ts'

/**
 * Translate `key` and fall back to host-provided copy when the dictionary has
 * no entry for it. The shell returns the raw key for a missing entry; a real
 * translation is never empty, so both cases safely fall back.
 */
export function localizedOr(
  t: TranslateFn,
  key: string,
  fallback: string | undefined,
  params?: Record<string, string | number>,
): string {
  let text = ''
  try { text = t(key, params) } catch { text = '' }
  if (text && text !== key) return text
  return fallback ?? ''
}

/** Localized stage badge. Unknown/custom stages keep the host's own label. */
export function failureStageText(failure: BranchFailureDetail, t: TranslateFn): string {
  const stage = String(failure.stage ?? '').trim()
  if (!stage) return failure.stageLabel ?? ''
  return localizedOr(t, `branch.failure.stage.${stage}`, failure.stageLabel)
}

/** Localized category badge. Unknown/custom categories keep the host's label. */
export function failureCategoryText(failure: BranchFailureDetail, t: TranslateFn): string {
  const category = String(failure.category ?? '').trim()
  if (!category) return failure.categoryLabel ?? ''
  return localizedOr(t, `branch.failure.category.${category}`, failure.categoryLabel)
}

/**
 * Localized reason for host-synthesized failures. A provider `message` (no
 * `reasonKey`) and any unknown key keep the host's original `reason` text, so
 * real diagnostics are never hidden or replaced by a guessed translation.
 */
export function failureReasonText(
  failure: Pick<BranchFailureDetail, 'reason' | 'reasonKey' | 'reasonParams'>,
  t: TranslateFn,
): string {
  const key = String(failure.reasonKey ?? '').trim()
  if (!key) return failure.reason
  return localizedOr(t, `branch.failure.reason.${key}`, failure.reason, failure.reasonParams)
}
