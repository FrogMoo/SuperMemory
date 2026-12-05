/**
 * Sidebar-badge cache and revalidation policy (需求⑤: 「中枢徽标有时消失」修复).
 *
 * Deliberately REACT-FREE: the whole decision surface (durability, TTL, single-
 * flight revalidation, bounded retry, failed-read preservation) lives here so it
 * can be exercised headlessly by scripts/badge-smoke.mjs without a DOM or a
 * React runtime. The component in session-badge.tsx only subscribes, renders and
 * arms timers around these pure functions.
 *
 * Invariants that the fix must keep (each has a badge-smoke assertion):
 *  - positive evidence (branch / hub / hub-set) never expires;
 *  - invalidation marks dirty and never deletes (stale-while-revalidate);
 *  - a failed or unknown read keeps the last good badge;
 *  - a none observation expires after NEGATIVE_BADGE_TTL_MS and is re-read;
 *  - retries are bounded (BADGE_RETRY_MAX) and then stop.
 * @module supermemory/client/badge-cache
 */
import type { SessionBadge } from './panel-page.tsx'

/**
 * Module-level cache keyed by session id. Membership changes only when a topic
 * set gains/loses a member or is archived, and rows unmount while scrolling or
 * filtering, so one read per id keeps the sidebar cheap.
 *
 * R18 需求③ (根因): the old cache stored ANY successful answer forever. A session
 * that was a hub at read time stayed `{kind:'hub'}` in the cache even after it
 * became a topic-set branch (dispatch adds the member seconds later), so the
 * sidebar badge never appeared until a page refresh dropped the module.
 *
 * 需求⑤（「中枢徽标有时消失」修复）— the cache is now STALE-WHILE-REVALIDATE:
 *  - POSITIVE evidence (`branch` / `hub` / `hub-set`) is durable: membership is
 *    already true and only a real archive changes it, so it never expires and a
 *    mounted row keeps rendering it (the old 8 s TTL made a hub badge blink
 *    every 8 seconds whenever a read was slow or failing);
 *  - `none` is a NEGATIVE observation with a short TTL, and expiry TRIGGERS an
 *    active re-read (a `none` branch-* id gets its member row seconds after its
 *    dispatch, and a backend backfill turns `none` into `hub`) — so a temporary
 *    `none` can no longer stick for the whole mount lifetime;
 *  - INVALIDATION ONLY MARKS DIRTY (`dirtyBadges`) and re-renders; it never
 *    deletes an entry, so a refresh/title mutation can no longer blank a badge
 *    synchronously. The re-read replaces the value when it lands;
 *  - a FAILED read (rejection, or the host's typed `unknown`) keeps the last
 *    successful badge and retries with a bounded exponential backoff
 *    ({@link BADGE_RETRY_MAX}); no unbounded background retry, and every timer
 *    is cleared on unmount / sessionId change.
 */
interface BadgeCacheEntry {
  badge: SessionBadge
  at: number
}

/** A `none` observation is re-read after this delay; positive evidence never expires. */
export const NEGATIVE_BADGE_TTL_MS = 8000
/** Failed-read retries: 1 s, 2 s, 4 s, then stop (the row stays on its last value). */
export const BADGE_RETRY_MAX = 3
export const BADGE_RETRY_BASE_MS = 1000

const badgeCache = new Map<string, BadgeCacheEntry>()
/** Ids whose next look MUST re-read (refresh / mutation), without blanking. */
const dirtyBadges = new Set<string>()
/** Mounted rows subscribe here so invalidateBadge() asks them to revalidate. */
const listeners = new Set<(sessionId?: string) => void>()

/** Is this observation POSITIVE (durable) evidence? */
export function isDurableBadge(badge: SessionBadge | undefined): boolean {
  return badge !== undefined && badge.kind !== 'none' && badge.kind !== 'unknown'
}

/**
 * Pure revalidation decision. A row re-reads when it was marked dirty, has no
 * observation yet, or holds a `none` older than the negative TTL. A positive
 * observation is used as-is (stale-while-revalidate: it keeps rendering while
 * any re-read is in flight, and only a real answer replaces it).
 */
export function shouldRevalidate(input: {
  entry: BadgeCacheEntry | undefined
  dirty: boolean
  now: number
  ttlMs?: number
}): boolean {
  if (input.dirty) return true
  if (!input.entry) return true
  if (isDurableBadge(input.entry.badge)) return false
  return input.now - input.entry.at >= (input.ttlMs ?? NEGATIVE_BADGE_TTL_MS)
}

/** Pure bounded backoff: `undefined` means "stop retrying". */
export function nextRetryDelay(failures: number, baseMs = BADGE_RETRY_BASE_MS): number | undefined {
  //  = consecutive failures INCLUDING the one that just happened.
  // 1 → 1 s, 2 → 2 s, 3 → 4 s; the 4th gives up (BADGE_RETRY_MAX retries).
  if (failures <= 0) return baseMs
  if (failures > BADGE_RETRY_MAX) return undefined
  return baseMs * 2 ** (failures - 1)
}

/** What one read produced, as the cache should record it. */
export interface BadgeReadOutcome {
  /** Write this entry (a real answer) — undefined means "keep what we had". */
  entry?: BadgeCacheEntry
  /** The read failed or was typed `unknown`: keep the old badge, retry. */
  failed: boolean
}

/**
 * Pure merge of one read into the cache entry. `undefined` = rejection;
 * `{kind:'unknown'}` = the host could not read (store not ready / table threw).
 * Both KEEP the previous entry — a failed read must never fabricate or erase a
 * badge — while a real answer (including a real `none`) replaces it.
 */
export function applyBadgeRead(previous: BadgeCacheEntry | undefined, result: SessionBadge | undefined, now: number): BadgeReadOutcome {
  if (!result || result.kind === 'unknown') return { failed: true }
  const unchanged = previous && previous.badge.kind === result.kind
    && JSON.stringify(previous.badge) === JSON.stringify(result)
  return { entry: { badge: result, at: unchanged ? previous!.at : now }, failed: false }
}

/** Read the cached observation (never consumes the dirty flag). */
export function peekBadgeEntry(sessionId: string): BadgeCacheEntry | undefined {
  return badgeCache.get(sessionId)
}

/** Consume the dirty flag for one id (a re-read is about to start). */
export function takeBadgeDirty(sessionId: string): boolean {
  return dirtyBadges.delete(sessionId)
}

/**
 * Invalidate the badge of one session (or every session) WITHOUT blanking it.
 *
 * Called after a panel hub refresh, after a dispatch receipt and after a real
 * membership mutation. The mounted rows re-read in the background; their
 * current badge keeps rendering until (and unless) a different answer arrives.
 */
export function invalidateBadge(sessionId?: string): void {
  if (sessionId) {
    dirtyBadges.add(sessionId)
  } else {
    for (const id of badgeCache.keys()) dirtyBadges.add(id)
  }
  for (const listener of [...listeners]) {
    try {
      listener(sessionId)
    } catch { /* one broken row must not block the others */ }
  }
}
/** Write one observation into the cache (a real answer only). */
export function writeBadgeEntry(sessionId: string, entry: BadgeCacheEntry): void {
  badgeCache.set(sessionId, entry)
}

/** Subscribe a mounted row; returns the disposer. */
export function subscribeBadge(listener: (sessionId?: string) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Test seam: forget every observation and dirty mark. */
export function resetBadgeCache(): void {
  badgeCache.clear()
  dirtyBadges.clear()
}
