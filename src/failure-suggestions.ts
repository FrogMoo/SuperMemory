/**
 * Single source of truth for branch failure recovery suggestions and mandatory
 * model-switch classification, shared by BOTH the host (`src/panel/sessions.ts`)
 * and the browser client (`src/client/panel/failure-view.ts`).
 *
 * Pure and dependency-free (no Node, Cordis, React, or DOM imports).
 * @module supermemory/failure-suggestions
 */

export interface FailureSuggestionInput {
  status: string
  category?: string
  cutOff?: boolean
  retryable: boolean
  needsModelChange: boolean
  canResume: boolean
}

/**
 * A deterministic model/quota/auth/route failure (or an already-classified
 * non-retryable one) cannot be resumed on the original model: the recovery UI
 * must make a model choice mandatory instead of offering "keep current".
 */
export function mustSwitchModelOf(
  failure: Pick<FailureSuggestionInput, 'category' | 'retryable' | 'needsModelChange'> | undefined,
): boolean {
  if (!failure) return false
  if (failure.needsModelChange) return true
  return Boolean(failure.category) && failure.retryable === false
}

/**
 * Machine keys (`branch.failure.suggestion.*`) for the failure recovery card.
 * Derived solely from structured fields so host and client never diverge.
 */
export function failureSuggestionKeys(
  failure: FailureSuggestionInput,
  hasBlockingQuestion: boolean,
): string[] {
  const keys: string[] = []
  if (!failure.canResume) keys.push('noResume')
  else if (mustSwitchModelOf(failure)) keys.push('modelChange')
  else if (failure.cutOff || failure.status === 'interrupted') keys.push('interrupted')
  else if (failure.retryable) keys.push('retryable')
  else keys.push('generic')
  if (hasBlockingQuestion) keys.push('blocking')
  keys.push('ignore')
  return keys
}
