/**
 * Plugin-owned Agent handles outside the branch reuse registry.
 *
 * DSH 0.4.0-rc.1 permanently deletes a Session only after its
 * `workspace/session-stop` listeners release every live write handle. The
 * plugin creates/owns hub handles (panel new hub / topic-set session) and
 * handles resumed for in-panel chat; they must be tracked here so the stop
 * listener can cancel and dispose them, just like branchHandles.
 * @module supermemory/owned-handles
 */

export interface ReleasableAgentHandle {
  /** Structural Agent surface is read defensively at release time. */
  agent?: unknown
  dispose?: () => Promise<void> | void
}

export interface HandleReleaseLogger {
  warn(msg: string): void
}

const ownedHandles = new Map<string, ReleasableAgentHandle>()

/** Remember one plugin-owned handle by its Session id. */
export function trackOwnedHandle(sessionId: string, handle: ReleasableAgentHandle | undefined): void {
  const id = String(sessionId ?? '').trim()
  if (id && handle) ownedHandles.set(id, handle)
}

/** Drop one tracked handle without disposing it. */
export function untrackOwnedHandle(sessionId: string): void {
  ownedHandles.delete(String(sessionId ?? '').trim())
}

/** Read the tracked handle for tests/diagnostics. */
export function ownedHandleOf(sessionId: string): ReleasableAgentHandle | undefined {
  return ownedHandles.get(String(sessionId ?? '').trim())
}

/** Remove and return one tracked handle. */
export function takeOwnedHandle(sessionId: string): ReleasableAgentHandle | undefined {
  const id = String(sessionId ?? '').trim()
  const handle = ownedHandles.get(id)
  if (handle) ownedHandles.delete(id)
  return handle
}

/** Cancel a running owned Agent and dispose its handle; never throws. */
export async function releaseAgentHandle(
  sessionId: string,
  handle: ReleasableAgentHandle,
  logger: HandleReleaseLogger,
): Promise<void> {
  try {
    const agent = handle.agent as { status?: string; cancel?: (cause: { kind: 'parent' | 'user' }) => void } | undefined
    if (agent?.status === 'running' && typeof agent.cancel === 'function') {
      agent.cancel({ kind: 'parent' })
    }
  } catch (error) {
    logger.warn(`supermemory: cancel stopped session ${sessionId.slice(0, 13)} failed: ${String(error).slice(0, 160)}`)
  }
  try {
    await handle.dispose?.()
  } catch (error) {
    logger.warn(`supermemory: dispose stopped session ${sessionId.slice(0, 13)} failed: ${String(error).slice(0, 160)}`)
  }
}

/** Clear all tracked handle references without invoking dispose (used on plugin teardown when the host fiber disposes owned agents). */
export function clearOwnedHandles(): void {
  ownedHandles.clear()
}

/** Dispose every still-tracked owned handle (used by tests / explicit teardown). */
export async function disposeAllOwnedHandles(logger: HandleReleaseLogger): Promise<string[]> {
  const entries: Array<[string, ReleasableAgentHandle]> = []
  for (const id of [...ownedHandles.keys()]) {
    const handle = takeOwnedHandle(id)
    if (handle) entries.push([id, handle])
  }
  await Promise.allSettled(entries.map(([id, handle]) => releaseAgentHandle(id, handle, logger)))
  return entries.map(([id]) => id)
}
