/**
 * Host session stop / permanent-deletion lifecycle hooks (DSH 0.4.0-rc.1+).
 *
 * DSH 0.4.0-rc.1 introduced `workspaceRegistry.deleteSession(sessionId)`, which
 * cascades permanent deletion from a root session into all `origin: 'subagent'`
 * and `origin: 'side'` descendants:
 *   1. Before acquiring persistence write locks, DSH dispatches
 *      `workspace/session-stop` (`{ sessionIds }`) and waits for AgentHandle
 *      owners to release/dispose them so write handles close cleanly.
 *   2. After removal from persistence and the workspace registry, DSH
 *      dispatches `workspace/session-deleted` (`{ sessionIds }`).
 *
 * This module wires both events:
 *   - `releaseStoppedBranches` cancels/disposes plugin-held branch handles in
 *     `branchHandles` on `workspace/session-stop` (supporting both `0.4.0-rc.1`
 *     `{ sessionIds }` and `0.4.0-alpha.1` `{ sessionId }`).
 *   - `purgeDeletedSessions` cleans session-keyed/session-linked runtime rows
 *     (`hubs`, `sessionTitles`, `routing`, `hotcache`, `topicsets.members`,
 *     `dispatches`, `outbox`, `questions`) while preserving durable user
 *     knowledge (`memories`, `episodes`, `requirements`, `toolMemory`, etc.).
 * @module supermemory/session-cleanup
 */
import type { Context } from '@deepseek-ai/cordis'
import { branchHandles } from './dispatch.ts'
import { clearOwnedHandles, ownedHandleOf, releaseAgentHandle, takeOwnedHandle, untrackOwnedHandle } from './owned-handles.ts'
import type { Store } from './store.ts'

export interface SessionCleanupLogger {
  info(msg: string): void
  warn(msg: string): void
}

export interface SessionStopPayload {
  readonly sessionIds?: readonly string[]
  readonly sessionId?: string
}

export interface SessionDeletedPayload {
  readonly sessionIds?: readonly string[]
}

export interface SessionPurgeSummary {
  readonly sessions: number
  readonly hubs: number
  readonly sessionTitles: number
  readonly routing: number
  readonly hotcache: number
  readonly topicSetsUpdated: number
  readonly membersRemoved: number
  readonly dispatches: number
  readonly outbox: number
  readonly questions: number
  readonly signals: number
  readonly metaMarkers: number
}

/** Normalize session ids from either `{ sessionIds }` (0.4.0-rc.1+) or `{ sessionId }` (0.4.0-alpha.1). */
export function extractSessionIds(payload: SessionStopPayload | SessionDeletedPayload | undefined | null): string[] {
  if (!payload || typeof payload !== 'object') return []
  const seen = new Set<string>()
  const out: string[] = []
  const add = (value: unknown): void => {
    if (typeof value !== 'string') return
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed)) return
    seen.add(trimmed)
    out.push(trimmed)
  }
  if (Array.isArray(payload.sessionIds)) {
    for (const id of payload.sessionIds) add(id)
  }
  if ('sessionId' in payload) {
    add(payload.sessionId)
  }
  return out
}

/**
 * Release plugin-held branch handles for stopped/deleting sessions so DSH can
 * acquire persistence write locks for deletion (and archive-with-stop cancels
 * any running branch turn cleanly).
 */
export async function releaseStoppedBranches(
  sessionIds: readonly string[],
  logger: SessionCleanupLogger,
): Promise<string[]> {
  const released: string[] = []
  const tasks: Array<Promise<void>> = []
  for (const rawId of sessionIds) {
    const id = typeof rawId === 'string' ? rawId.trim() : ''
    if (!id) continue
    const branch = branchHandles.get(id)
    if (branch) branchHandles.delete(id)
    const owned = takeOwnedHandle(id)
    if (!branch && !owned) continue
    released.push(id)
    tasks.push((async () => {
      if (branch) await releaseAgentHandle(id, branch, logger)
      if (owned) await releaseAgentHandle(id, owned, logger)
    })())
  }
  if (tasks.length > 0) {
    await Promise.allSettled(tasks)
  }
  return released
}

/** Batch-delete keys via `deleteMany` when available, falling back to per-key `delete`. */
async function deleteKeys(
  table: { delete(key: string): Promise<boolean>; deleteMany?(keys: readonly string[]): Promise<number> },
  keys: readonly string[],
): Promise<number> {
  if (keys.length === 0) return 0
  if (typeof table.deleteMany === 'function') {
    return await table.deleteMany(keys)
  }
  let removed = 0
  for (const key of keys) {
    if (await table.delete(key)) removed += 1
  }
  return removed
}

/**
 * Purge session-scoped and session-linked runtime state for permanently deleted
 * host sessions. Durable workspace knowledge (memories, episodes, requirements,
 * capabilities, policies, topic-set definitions) is intentionally preserved.
 */
export async function purgeDeletedSessions(
  store: Store,
  sessionIds: readonly string[],
  logger: SessionCleanupLogger,
  now: number = Date.now(),
): Promise<SessionPurgeSummary> {
  const deleted = new Set<string>()
  for (const raw of sessionIds) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (trimmed) deleted.add(trimmed)
  }
  if (deleted.size === 0) {
    return {
      sessions: 0, hubs: 0, sessionTitles: 0, routing: 0, hotcache: 0,
      topicSetsUpdated: 0, membersRemoved: 0, dispatches: 0, outbox: 0, questions: 0, signals: 0, metaMarkers: 0,
    }
  }

  for (const id of deleted) {
    branchHandles.delete(id)
    untrackOwnedHandle(id)
  }

  const hubKeys: string[] = []
  for (const [key, row] of store.hubs.entries()) {
    if (deleted.has(key) || deleted.has(row.sessionId)) hubKeys.push(key)
  }
  const hubs = await deleteKeys(store.hubs, hubKeys)

  const titleKeys: string[] = []
  for (const [key, row] of store.sessionTitles.entries()) {
    if (deleted.has(key) || deleted.has(row.sessionId)) titleKeys.push(key)
  }
  const sessionTitles = await deleteKeys(store.sessionTitles, titleKeys)

  const routingKeys = [...deleted].filter((id) => store.routing.get(id) !== undefined)
  const routing = await deleteKeys(store.routing, routingKeys)

  const hotcacheKeys = [...deleted].filter((id) => store.hotcache.get(id) !== undefined)
  const hotcache = await deleteKeys(store.hotcache, hotcacheKeys)

  let topicSetsUpdated = 0
  let membersRemoved = 0
  for (const [topicSetId, topicSet] of store.topicsets.entries()) {
    const remaining = topicSet.members.filter((member) => !deleted.has(member.sessionId))
    if (remaining.length === topicSet.members.length) continue
    membersRemoved += topicSet.members.length - remaining.length
    topicSetsUpdated += 1
    await store.topicsets.put(topicSetId, {
      ...topicSet,
      members: remaining,
      updatedAt: now,
    })
  }

  // Dispatches are also the live branch's durable ledger (title, tags,
  // capability profile, task history). Delete the row only when the branch
  // itself is gone; when only the hub was deleted while the branch survives,
  // detach `hubSessionId` so the branch keeps its ledger without pointing at a
  // dead hub.
  const dispatchKeys: string[] = []
  const deletedDispatchIds = new Set<string>()
  const detachedHubDispatchIds = new Set<string>()
  const deletedHubGroupIds = new Set<string>()
  let dispatchesDetached = 0
  for (const [dispatchId, record] of [...store.dispatches.entries()]) {
    const branchGone = deleted.has(record.branchSessionId)
    const hubGone = record.hubSessionId.length > 0 && deleted.has(record.hubSessionId)
    if (hubGone && record.groupId) deletedHubGroupIds.add(record.groupId)
    if (branchGone) {
      dispatchKeys.push(dispatchId)
      deletedDispatchIds.add(dispatchId)
      continue
    }
    if (hubGone) {
      detachedHubDispatchIds.add(dispatchId)
      dispatchesDetached += 1
      await store.dispatches.put(dispatchId, {
        ...record,
        hubSessionId: '',
        updatedAt: now,
      })
    }
  }
  const dispatches = (await deleteKeys(store.dispatches, dispatchKeys)) + dispatchesDetached

  // Outbox rows deliver relays TO the hub. Drop entries whose branch/dispatch
  // was deleted, whose sender was deleted, OR whose destination hub was
  // permanently deleted (they can never be delivered and would otherwise stay
  // pending forever). Outbox rows for live branches targeting OTHER live hubs
  // are untouched.
  const outboxKeys: string[] = []
  for (const [deliveryId, item] of store.outbox.entries()) {
    const byDispatch = item.dispatchId !== undefined
      && (deletedDispatchIds.has(item.dispatchId) || detachedHubDispatchIds.has(item.dispatchId))
    const byGroup = item.groupId !== undefined && deletedHubGroupIds.has(item.groupId)
    const bySender = item.fromSessionId !== undefined && deleted.has(item.fromSessionId)
    if (byDispatch || byGroup || bySender) outboxKeys.push(deliveryId)
  }
  const outbox = await deleteKeys(store.outbox, outboxKeys)

  // Questions belong to the branch that raised them: delete when the branch (or
  // its dispatch) is gone; if only the hub was deleted while the branch lives,
  // detach `hubSessionId` so the question stays visible on the branch detail.
  const questionKeys: string[] = []
  let questionsDetached = 0
  for (const [questionId, item] of [...store.questions.entries()]) {
    const byBranch = deleted.has(item.branchSessionId)
    const byDispatch = item.dispatchId !== undefined && deletedDispatchIds.has(item.dispatchId)
    if (byBranch || byDispatch) {
      questionKeys.push(questionId)
      continue
    }
    const byHub = item.hubSessionId !== undefined && deleted.has(item.hubSessionId)
    if (byHub) {
      questionsDetached += 1
      const { hubSessionId: _detached, ...rest } = item
      await store.questions.put(questionId, { ...rest, updatedAt: now })
    }
  }
  const questions = (await deleteKeys(store.questions, questionKeys)) + questionsDetached

  // Task signals are runtime aggregation state: drop deleted Session/dispatch
  // references from both the id lists and the bounded samples, prune malformed
  // or unattributed samples when a row is touched, and recompute count/lastSeen
  // so deleted sessions can never keep a signal above the auto-skill threshold.
  let signals = 0
  if (store.signals) {
    for (const [key, signal] of [...store.signals.entries()]) {
      const sessions = signal.sessions ?? []
      const dispatchesList = signal.dispatches ?? []
      const samples = signal.samples ?? []
      const nextSessions = sessions.filter((id) => !deleted.has(id))
      const nextDispatches = dispatchesList.filter((id) => !deletedDispatchIds.has(id))
      let sampleHitDeleted = false
      const nextSamples: string[] = []
      const sampleSessionIds = new Set<string>()
      const survivingSampleAts: number[] = []
      for (const raw of samples) {
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch {
          // Malformed non-JSON sample: drop when cleaning this row.
          continue
        }
        if (!parsed || typeof parsed !== 'object') continue
        const sample = parsed as { sessionId?: unknown; dispatchId?: unknown; at?: unknown }
        const sid = typeof sample.sessionId === 'string' ? sample.sessionId.trim() : ''
        const did = typeof sample.dispatchId === 'string' ? sample.dispatchId.trim() : ''
        if (!sid && !did) continue
        if ((sid && deleted.has(sid)) || (did && deletedDispatchIds.has(did))) {
          sampleHitDeleted = true
          continue
        }
        nextSamples.push(raw)
        if (sid) sampleSessionIds.add(sid)
        if (typeof sample.at === 'number' && Number.isFinite(sample.at) && sample.at > 0) {
          survivingSampleAts.push(sample.at)
        }
      }
      const rowTouched = nextSessions.length !== sessions.length
        || nextDispatches.length !== dispatchesList.length
        || sampleHitDeleted
      if (!rowTouched) continue
      signals += 1
      const survivingSessions = new Set<string>([...nextSessions, ...sampleSessionIds])
      if (survivingSessions.size === 0 && nextDispatches.length === 0) {
        await store.signals.delete(key)
        continue
      }
      const removedSessions = sessions.length - nextSessions.length
      const removedSamples = samples.length - nextSamples.length
      const removed = Math.max(removedSessions, removedSamples)
      const floor = Math.max(nextSamples.length, survivingSessions.size)
      const nextCount = Math.max(floor, signal.count - removed)
      const nextLastSeen = survivingSampleAts.length > 0
        ? Math.max(...survivingSampleAts)
        : signal.lastSeen
      await store.signals.put(key, {
        ...signal,
        count: nextCount,
        lastSeen: nextLastSeen,
        sessions: nextSessions,
        dispatches: nextDispatches,
        samples: nextSamples,
      })
    }
  }

  // Pending title-repair markers must not keep retrying a permanently deleted
  // Session on every startup. Processed ids are historical and stay untouched.
  let metaMarkers = 0
  if (store.meta) {
    for (const [markerKey, pendingField] of [
      ['session-titles', 'sessionTitlesPendingIds'],
      ['hub-titles', 'hubTitlesPendingIds'],
    ] as const) {
      const marker = store.meta.get(markerKey) as Record<string, unknown> | undefined
      const pending = marker?.[pendingField]
      if (!marker || !Array.isArray(pending)) continue
      const next = pending.filter((id) => typeof id !== 'string' || !deleted.has(id))
      if (next.length === pending.length) continue
      metaMarkers += 1
      await store.meta.put(markerKey, { ...marker, [pendingField]: next })
    }
  }

  const totalTouched = hubs + sessionTitles + routing + hotcache + membersRemoved + dispatches + outbox + questions + signals + metaMarkers
  if (totalTouched > 0) {
    logger.info(
      `supermemory: cleaned state for ${deleted.size} deleted session(s) `
      + `(hubs=${hubs}, titles=${sessionTitles}, members=${membersRemoved}, `
      + `dispatches=${dispatches}, outbox=${outbox}, questions=${questions}, signals=${signals}, meta=${metaMarkers})`,
    )
  }
  return {
    sessions: deleted.size,
    hubs,
    sessionTitles,
    routing,
    hotcache,
    topicSetsUpdated,
    membersRemoved,
    dispatches,
    outbox,
    questions,
    signals,
    metaMarkers,
  }
}

/**
 * Subscribe to DSH workspace session stop & permanent-deletion events.
 * Safe on DSH 0.2/0.3 hosts that never emit these events (listeners simply stay idle).
 */
export function attachSessionDeletion(
  ctx: Context,
  store: Store | undefined,
  logger: SessionCleanupLogger,
): () => void {
  const host = ctx as unknown as {
    on?: (event: string, listener: (payload: unknown) => void | Promise<void>) => (() => void) | void
  }
  if (typeof host.on !== 'function') return () => {}

  const offStop = host.on('workspace/session-stop', async (payload: unknown) => {
    const ids = extractSessionIds(payload as SessionStopPayload)
    if (ids.length === 0) return
    await releaseStoppedBranches(ids, logger)
  })

  const offDeleted = host.on('workspace/session-deleted', async (payload: unknown) => {
    const ids = extractSessionIds(payload as SessionDeletedPayload)
    if (ids.length === 0) return
    if (!store) {
      for (const id of ids) {
        branchHandles.delete(id)
        untrackOwnedHandle(id)
      }
      return
    }
    try {
      await purgeDeletedSessions(store, ids, logger)
    } catch (error) {
      logger.warn(`supermemory: session-deleted cleanup failed: ${String(error).slice(0, 160)}`)
    }
  })

  const offDisposed = host.on('agent/disposed', (payload: unknown) => {
    const agent = (payload && typeof payload === 'object' && 'agent' in payload)
      ? (payload as { agent?: unknown }).agent
      : payload
    const id = String(
      (agent as { id?: unknown; session?: { id?: unknown } } | undefined)?.id
      ?? (agent as { session?: { id?: unknown } } | undefined)?.session?.id
      ?? (payload as { sessionId?: unknown; id?: unknown } | undefined)?.sessionId
      ?? (payload as { id?: unknown } | undefined)?.id
      ?? '',
    ).trim()
    if (!id) return
    const branch = branchHandles.get(id)
    if (branch && (agent === undefined || branch.agent === agent)) {
      branchHandles.delete(id)
    }
    const owned = ownedHandleOf(id)
    if (owned && (agent === undefined || owned.agent === undefined || owned.agent === agent)) {
      untrackOwnedHandle(id)
    }
  })

  return () => {
    try { offStop?.() } catch { /* best-effort */ }
    try { offDeleted?.() } catch { /* best-effort */ }
    try { offDisposed?.() } catch { /* best-effort */ }
    // On plugin disable/reload within the same Node process, Cordis disposes
    // every agent owned by this fiber via `ownerCtx.effect`; clear the module-
    // level maps so a subsequent re-enable never reuses stale disposed handles.
    branchHandles.clear()
    clearOwnedHandles()
  }
}
