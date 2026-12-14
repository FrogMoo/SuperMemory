/**
 * Synchronous single-flight re-entry lock for panel mutations.
 *
 * React's `busy` state updates asynchronously across renders, so rapid double
 * clicks can invoke `run()` twice before the button's `disabled` prop commits.
 * Checking and acquiring a synchronous ref lock at the very top of `run()`
 * guarantees at most one mutation executes at a time and `busy` never resets
 * prematurely.
 * @module supermemory/client/panel/mutation-lock
 */

export interface MutableLockRef {
  current: boolean
}

/**
 * Run `task` only if `lockRef.current` is currently `false`.
 * Acquires the lock synchronously before the first `await`, and releases it in
 * `finally`. Returns `true` if `task` executed, `false` if dropped as re-entrant.
 */
export async function runSingleFlight(
  lockRef: MutableLockRef,
  task: () => Promise<void>,
): Promise<boolean> {
  if (lockRef.current) return false
  lockRef.current = true
  try {
    await task()
    return true
  } finally {
    lockRef.current = false
  }
}

export interface BranchNotice {
  text: string
  tone?: 'ok' | 'error'
}

export interface QuickBranchActionsDeps {
  api: {
    resumeBranch(cwd: string, branchId: string, options?: { retrySameModel?: boolean }): Promise<{ status: string; message?: string }>
    ignoreBranchFailure(cwd: string, branchId: string): Promise<{ status: string; message?: string }>
  }
  cwd: string
  lockRef: MutableLockRef
  t: (key: string) => string
  onBusyChange: (branchId: string) => void
  onNotice: (notice: BranchNotice | undefined) => void
  onClearIgnoreConfirm: () => void
  onRefresh: () => void
}

/**
 * Shared synchronous single-flight handlers for right-sidebar quick actions
 * (`quickResume` and `ignoreFailure`). Both handlers share the SAME `lockRef`,
 * so rapid double clicks or simultaneous clicks across both actions execute at
 * most one RPC at a time and always release the lock in `finally`.
 */
export function createQuickBranchActions(deps: QuickBranchActionsDeps): {
  quickResume: (branchId: string) => Promise<boolean>
  ignoreFailure: (branchId: string) => Promise<boolean>
} {
  const quickResume = (branchId: string): Promise<boolean> => {
    if (!deps.cwd) {
      deps.onNotice({ text: deps.t('rightSidebar.empty.noWorkspace'), tone: 'error' })
      return Promise.resolve(false)
    }
    return runSingleFlight(deps.lockRef, async () => {
      deps.onBusyChange(branchId)
      deps.onNotice(undefined)
      try {
        const res = await deps.api.resumeBranch(deps.cwd, branchId, { retrySameModel: true })
        if (res.status === 'ok') {
          deps.onNotice({ text: res.message || deps.t('rightSidebar.preview.resumed'), tone: 'ok' })
          deps.onRefresh()
        } else {
          deps.onNotice({ text: res.message || deps.t('error.generic'), tone: 'error' })
        }
      } catch (err) {
        deps.onNotice({ text: err instanceof Error ? err.message : String(err), tone: 'error' })
      } finally {
        deps.onBusyChange('')
      }
    })
  }

  const ignoreFailure = (branchId: string): Promise<boolean> => {
    if (!deps.cwd) {
      deps.onNotice({ text: deps.t('rightSidebar.empty.noWorkspace'), tone: 'error' })
      return Promise.resolve(false)
    }
    return runSingleFlight(deps.lockRef, async () => {
      deps.onBusyChange(branchId)
      deps.onNotice(undefined)
      try {
        const res = await deps.api.ignoreBranchFailure(deps.cwd, branchId)
        if (res.status === 'ok') {
          deps.onClearIgnoreConfirm()
          deps.onNotice({ text: res.message || deps.t('rightSidebar.preview.ignored'), tone: 'ok' })
          deps.onRefresh()
        } else {
          deps.onNotice({ text: res.message || deps.t('error.generic'), tone: 'error' })
        }
      } catch (err) {
        deps.onNotice({ text: err instanceof Error ? err.message : String(err), tone: 'error' })
      } finally {
        deps.onBusyChange('')
      }
    })
  }

  return { quickResume, ignoreFailure }
}

export interface GuardedBranchDetailLoadDeps<TDetail> {
  branchId: string
  cwd: string
  silent: boolean
  seqRef: { current: number }
  selectedRef: { current: string }
  t: (key: string) => string
  fetchDetail: (cwd: string, branchId: string) => Promise<TDetail | undefined>
  onDetail: (detail: TDetail | undefined) => void
  onLoading: (loading: boolean) => void
  onNotice: (notice: BranchNotice | undefined) => void
  onNeedsCatalog?: () => void
  needsCatalog?: (detail: TDetail | undefined) => boolean
}

/**
 * Guarded branch-detail loader shared with the right sidebar.
 *
 * When `cwd` is unavailable (e.g. multiple workspaces open and the current
 * session's owner cannot be determined), immediately resets `loading` to
 * `false` and surfaces a clear "unable to determine workspace" notice instead
 * of leaving the panel stuck on "loading…".
 */
export async function loadBranchDetailGuarded<TDetail>(
  deps: GuardedBranchDetailLoadDeps<TDetail>,
): Promise<boolean> {
  if (!deps.branchId) return false
  if (!deps.cwd) {
    deps.onDetail(undefined)
    deps.onLoading(false)
    if (!deps.silent) {
      deps.onNotice({ text: deps.t('rightSidebar.empty.noWorkspace'), tone: 'error' })
    }
    return false
  }
  const seq = ++deps.seqRef.current
  if (!deps.silent) deps.onLoading(true)
  try {
    const next = await deps.fetchDetail(deps.cwd, deps.branchId)
    if (deps.selectedRef.current !== deps.branchId || deps.seqRef.current !== seq) return false
    deps.onDetail(next)
    if (deps.needsCatalog?.(next)) deps.onNeedsCatalog?.()
    return true
  } catch (err) {
    if (deps.selectedRef.current !== deps.branchId || deps.seqRef.current !== seq) return false
    if (!deps.silent) deps.onNotice({ text: err instanceof Error ? err.message : String(err), tone: 'error' })
    return false
  } finally {
    // Always clear loading when the LATEST request for the active branch
    // settles — even when this request was `silent`. Otherwise a silent refresh
    // that preempts an initial non-silent load leaves `loading` stuck at `true`
    // forever (whether the silent request succeeds, returns undefined, or fails).
    // Stale requests (`seqRef.current !== seq`) never clear a newer request's
    // loading state.
    if (deps.selectedRef.current === deps.branchId && deps.seqRef.current === seq) {
      deps.onLoading(false)
    }
  }
}
