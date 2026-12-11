/**
 * TopicSet data layer: CRUD, membership, and the per-session routing table.
 * All writes go through the `supermemory` domain; reads are synchronous.
 * Writes are AWAITED by callers that read the result back immediately — the
 * domain updates its in-memory map only when a queued write lands.
 * @module supermemory/topicsets
 */
import type { Store } from './store.ts'
import { newId } from './store.ts'
import type { Routing, TopicSet } from './schema.ts'

export interface CreateTopicSetInput {
  workspaceKey: string
  title: string
  summary?: string
  keywords?: string[]
  defaultModel?: TopicSet['defaultModel']
}

export async function createTopicSet(store: Store, input: CreateTopicSetInput): Promise<string> {
  const now = Date.now()
  const topicSetId = newId('ts')
  const record: TopicSet = {
    workspaceKey: input.workspaceKey,
    title: input.title,
    summary: input.summary ?? '',
    keywords: input.keywords ?? [],
    status: 'active',
    defaultModel: input.defaultModel,
    members: [],
    shapeFingerprint: '',
    shapeGeneratedAt: 0,
    createdAt: now,
    updatedAt: now,
    lastActiveAt: now,
  }
  await store.topicsets.put(topicSetId, record)
  return topicSetId
}

export function getTopicSet(store: Store, topicSetId: string): TopicSet | undefined {
  return store.topicsets.get(topicSetId)
}

export function listTopicSets(store: Store, workspaceKey: string): Array<[string, TopicSet]> {
  const out: Array<[string, TopicSet]> = []
  for (const entry of store.topicsets.entries()) {
    if (sameWorkspaceKey(entry[1].workspaceKey, workspaceKey) && entry[1].status === 'active') out.push(entry)
  }
  out.sort((a, b) => b[1].lastActiveAt - a[1].lastActiveAt)
  return out
}

/** Topic-set ids of one workspace (episodes/dispatches join through them). */
export function topicSetIdsOf(store: Store, workspaceKey: string): Set<string> {
  const ids = new Set<string>()
  for (const [id, record] of store.topicsets.entries()) {
    if (sameWorkspaceKey(record.workspaceKey, workspaceKey)) ids.add(id)
  }
  return ids
}

export async function touchTopicSet(store: Store, topicSetId: string): Promise<void> {
  const existing = store.topicsets.get(topicSetId)
  if (!existing) return
  await store.topicsets.update(topicSetId, (record) => ({ ...record, lastActiveAt: Date.now(), updatedAt: Date.now() }))
    .catch(() => { /* touch is best-effort */ })
}

/**
 * R19 需求⑥: write the LLM-generated title + tags + body back to one set.
 *
 * The title is only overwritten when the generator produced a non-empty one;
 * an absent field keeps the current value, so a partially parsed model answer
 * can never blank the index. `fingerprint`/`generatedAt` are recorded only on a
 * successful generation (see topic-shape.ts) — the caller decides that.
 */
export async function updateTopicSetShape(
  store: Store,
  topicSetId: string,
  shape: { title?: string; summary?: string; keywords?: string[]; fingerprint?: string; generatedAt?: number },
): Promise<void> {
  await store.topicsets.update(topicSetId, (record) => ({
    ...record,
    ...(shape.title ? { title: shape.title } : {}),
    ...(shape.summary !== undefined ? { summary: shape.summary } : {}),
    ...(shape.keywords !== undefined ? { keywords: shape.keywords } : {}),
    ...(shape.fingerprint !== undefined ? { shapeFingerprint: shape.fingerprint } : {}),
    ...(shape.generatedAt !== undefined ? { shapeGeneratedAt: shape.generatedAt } : {}),
    updatedAt: Date.now(),
  })).catch(() => { /* the old values stay authoritative on a write failure */ })
}

export async function updateTopicSetSummary(store: Store, topicSetId: string, summary: string, keywords?: string[]): Promise<void> {
  await store.topicsets.update(topicSetId, (record) => ({
    ...record,
    summary,
    ...(keywords ? { keywords } : {}),
    updatedAt: Date.now(),
  })).catch(() => { /* summary update is best-effort */ })
}

export async function setTopicSetModel(store: Store, topicSetId: string, model: TopicSet['defaultModel']): Promise<void> {
  await store.topicsets.update(topicSetId, (record) => ({ ...record, defaultModel: model, updatedAt: Date.now() }))
    .catch(() => { /* model update is best-effort */ })
}

export async function addMember(
  store: Store,
  topicSetId: string,
  member: { sessionId: string; kind: 'root' | 'fork'; title?: string; model?: string },
): Promise<void> {
  await store.topicsets.update(topicSetId, (record) => {
    if (record.members.some((m) => m.sessionId === member.sessionId)) return record
    const now = Date.now()
    return {
      ...record,
      members: [...record.members, {
        sessionId: member.sessionId,
        kind: member.kind,
        title: member.title ?? '',
        summary: '',
        status: 'live',
        model: member.model,
        modelOverridden: false,
        lastActiveAt: now,
      }],
      lastActiveAt: now,
      updatedAt: now,
    }
  })
}

export async function updateMember(
  store: Store,
  topicSetId: string,
  sessionId: string,
  patch: Partial<{ title: string; summary: string; status: 'live' | 'idle'; model: string; reasoningEffort: string; modelOverridden: boolean }>,
): Promise<void> {
  await store.topicsets.update(topicSetId, (record) => ({
    ...record,
    members: record.members.map((m) => (m.sessionId === sessionId
      ? { ...m, ...patch, lastActiveAt: Date.now() }
      : m)),
    updatedAt: Date.now(),
  })).catch(() => { /* member update is best-effort */ })
}

/** Routing table: one row per session. */
export function getRouting(store: Store, sessionId: string): Routing | undefined {
  return store.routing.get(sessionId)
}

/**
 * Default number of CONSECUTIVE low-relevance turns after which an activation is
 * considered suspended (D3 decision A).
 *
 * D3 is expressed through the EXISTING `driftCount` column — no new storage
 * field and no schema change: `driftCount >= driftTurns` means "挂起"
 * (stop injecting the activation card and stop inheriting the activation in
 * dispatch), while `activeTopicSetId`, members, episodes and requirements are
 * kept as history. Explicit activation (@ / panel / /memory switch) resets the
 * counter and resumes it.
 */
export const STICKY_DRIFT_SUSPEND_TURNS = 3

/**
 * Routing patch (R30 / D2–D3).
 *
 * `activeTopicSetId: null` is the EXPLICIT CANCEL expression: the stored id is
 * removed while the row (and its drift counter) survives. Omitting the field
 * keeps the current id; a string activates. An absent id already means "no
 * activation", so cancellation needs no new column and no schema bump.
 */
export interface RoutingPatch {
  activeTopicSetId?: string | null
  driftCount?: number
}

export async function setRouting(store: Store, sessionId: string, patch: RoutingPatch): Promise<void> {
  const existing = store.routing.get(sessionId)
  const requested = patch.activeTopicSetId !== undefined ? patch.activeTopicSetId : existing?.activeTopicSetId
  const active = typeof requested === 'string' && requested.trim() ? requested.trim() : undefined
  const next: Routing = {
    ...(active ? { activeTopicSetId: active } : {}),
    driftCount: patch.driftCount !== undefined ? Math.max(0, Math.trunc(patch.driftCount)) : existing?.driftCount ?? 0,
    updatedAt: Date.now(),
  }
  await store.routing.put(sessionId, next)
}

/**
 * Canonical form for comparing two workspace keys.
 *
 * `workspaceKeyOf` returns a realpath, but stored/fixture keys may keep the
 * other separator or a different drive-letter case; on Windows the same
 * directory must not be read as "another workspace". Path case matters on
 * POSIX, so the lowercasing is Windows-only.
 */
export function normalizeWorkspaceKey(key: string | undefined): string {
  const value = String(key ?? '').trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? value.toLowerCase() : value
}

/** Two workspace keys name the same workspace (empty/unknown never matches). */
export function sameWorkspaceKey(a: string | undefined, b: string | undefined): boolean {
  const left = normalizeWorkspaceKey(a)
  const right = normalizeWorkspaceKey(b)
  if (!left || !right) return false
  if (left === 'unknown' || right === 'unknown') return false
  return left === right
}

/** Explicit cancel (取消激活): drop the active id, keep the row and its history. */
export async function clearRoutingActivation(store: Store, sessionId: string): Promise<void> {
  await setRouting(store, sessionId, { activeTopicSetId: null, driftCount: 0 })
}

/** Current suspension state of one session's activation (D3). */
export interface StickySuspension {
  suspended: boolean
  driftCount: number
  driftTurns: number
}

/**
 * D3 helper: is the session's activation suspended by consecutive
 * low-relevance turns? Read-only; `driftTurns` is the configured threshold.
 */
export function stickySuspension(
  store: Store,
  sessionId: string,
  driftTurns: number = STICKY_DRIFT_SUSPEND_TURNS,
): StickySuspension {
  const driftCount = Math.max(0, Math.trunc(Number(store.routing.get(sessionId)?.driftCount) || 0))
  const turns = Math.max(1, Math.trunc(Number(driftTurns) || STICKY_DRIFT_SUSPEND_TURNS))
  return { suspended: driftCount >= turns, driftCount, driftTurns: turns }
}

/**
 * Count one low-relevance turn and report the resulting suspension state.
 *
 * This is the wiring point route.ts can call instead of hand-maintaining
 * `driftCount`: the counter is clamped at the threshold (so it cannot grow
 * forever), and reaching it means "suspended" WITHOUT clearing the activation.
 */
export async function noteRoutingDrift(
  store: Store,
  sessionId: string,
  driftTurns: number = STICKY_DRIFT_SUSPEND_TURNS,
): Promise<StickySuspension> {
  const before = stickySuspension(store, sessionId, driftTurns)
  if (before.suspended) return before
  const next = Math.min(before.driftTurns, before.driftCount + 1)
  await setRouting(store, sessionId, { driftCount: next })
  return { ...before, driftCount: next, suspended: next >= before.driftTurns }
}

/** Why an activation cannot be inherited as a dispatch target (D3 / F4). */
export type StickyUnavailableReason = 'none' | 'missing' | 'cross-workspace' | 'archived' | 'suspended'

export type StickyResolution =
  | { available: true; topicSetId: string; title: string; driftCount: number }
  | { available: false; reason: StickyUnavailableReason; topicSetId?: string; title?: string }

/**
 * Resolve the session's sticky activation into a VALID dispatch target.
 *
 * "Sticky" means "inherit the activation", so every guardrail applies:
 * the set must exist, belong to the SAME workspace, still be ACTIVE (archived
 * is not a dispatch target), and the activation must not be suspended by drift.
 * A rejected candidate is reported with a typed reason instead of silently
 * falling through, so the receipt/log can say why the dispatch landed elsewhere.
 */
export function resolveStickyTopicSet(
  store: Store,
  sessionId: string,
  options: { workspaceKey?: string; driftTurns?: number } = {},
): StickyResolution {
  const topicSetId = store.routing.get(sessionId)?.activeTopicSetId
  if (!topicSetId) return { available: false, reason: 'none' }
  const topicSet = store.topicsets.get(topicSetId)
  if (!topicSet) return { available: false, reason: 'missing', topicSetId }
  const title = String(topicSet.title ?? '')
  if (options.workspaceKey && !sameWorkspaceKey(topicSet.workspaceKey, options.workspaceKey)) {
    return { available: false, reason: 'cross-workspace', topicSetId, title }
  }
  if (topicSet.status !== 'active') return { available: false, reason: 'archived', topicSetId, title }
  const suspension = stickySuspension(store, sessionId, options.driftTurns ?? STICKY_DRIFT_SUSPEND_TURNS)
  if (suspension.suspended) return { available: false, reason: 'suspended', topicSetId, title }
  return { available: true, topicSetId, title, driftCount: suspension.driftCount }
}

/** Why a caller-named topic set cannot be used as a target. */
export type TopicSetRejectCode = 'not-found' | 'cross-workspace' | 'archived'

export type TopicSetCheck =
  | { ok: true; topicSet: TopicSet }
  | { ok: false; code: TopicSetRejectCode; message: string }

/**
 * Validate a caller-named (explicit) topic set: it must exist, belong to the
 * session's workspace and (by default) still be active. Cross-workspace is
 * checked BEFORE archived so a foreign set never leaks its title/state.
 */
export function checkTopicSetUsable(
  store: Store,
  topicSetId: string,
  workspaceKey: string,
  options: { requireActive?: boolean } = {},
): TopicSetCheck {
  const id = String(topicSetId ?? '').trim()
  if (!id) return { ok: false, code: 'not-found', message: '话题集 id 为空。' }
  const record = store.topicsets.get(id)
  if (!record) return { ok: false, code: 'not-found', message: `话题集 ${id} 不存在。` }
  if (!sameWorkspaceKey(record.workspaceKey, workspaceKey)) {
    return {
      ok: false,
      code: 'cross-workspace',
      message: `话题集 ${id} 属于其他工作区（${String(record.workspaceKey ?? '')}），不能作为本会话的派发目标。`,
    }
  }
  if ((options.requireActive ?? true) && record.status !== 'active') {
    return { ok: false, code: 'archived', message: `话题集 ${id} 已归档，不能作为派发目标（归档不等于删除，但不再参与匹配）。` }
  }
  return { ok: true, topicSet: record }
}

/**
 * Explicit re-activation / resume (恢复): validate the target, then activate it
 * and reset the drift counter. Wiring point for @ / panel / /memory switch.
 */
export async function restoreRoutingActivation(
  store: Store,
  sessionId: string,
  topicSetId: string,
  workspaceKey: string,
): Promise<{ ok: boolean; message: string }> {
  const check = checkTopicSetUsable(store, topicSetId, workspaceKey, { requireActive: true })
  if (!check.ok) return { ok: false, message: check.message }
  await setRouting(store, sessionId, { activeTopicSetId: topicSetId.trim(), driftCount: 0 })
  return { ok: true, message: `已激活话题集『${String(check.topicSet.title ?? '')}』。` }
}

/** Members of one topic set that look relevant to a task (rule: keyword overlap). */
export function rankMembers(
  topicSet: TopicSet,
  taskTokens: Set<string>,
): TopicSet['members'] {
  return [...topicSet.members].sort((a, b) => {
    const score = (m: TopicSet['members'][number]) => {
      // NOTE: the old [...m.title, ...m.summary] spread the STRINGS into single
      // characters, so bag.has(wordToken) was always false and ranking silently
      // degraded to lastActiveAt (which also broke the auto/fork decision).
      const bag = new Set([m.title, m.summary].join(' ').toLowerCase().split(/[\s,，。.;；:：]+/).filter(Boolean))
      let hits = 0
      for (const token of taskTokens) if (bag.has(token)) hits++
      return hits
    }
    return score(b) - score(a) || b.lastActiveAt - a.lastActiveAt
  })
}

// ---------------------------------------------------------------------------
// R63 (Q12-Q17): branch purpose, reuse observation and explicit sealing.
// Reuse COUNT is observation only (Q15 final decision: no gate, no cap).
// ---------------------------------------------------------------------------

/** The stable duty fields persisted on one topic-set member. */
export interface BranchPurposeFields {
  purpose: string
  purposeKey: string
  purposeKind: string
  purposeScope: string[]
  purposeDeliverable: string
}

/** One acquisition outcome recorded on the owning member (purpose + counters). */
export interface BranchAcquisitionRecord {
  action: 'reused' | 'new' | 'forked' | 'continued'
  /** Capability profile granted to the branch (drift detection). */
  capability?: string
  /** Bounded context observation (chars of the latest delivered episode). */
  contextChars?: number
  /**
   * The duty to persist. NEW/forked branches stamp it; a reused branch keeps its
   * established purpose and only backfills when it has none (stability, Q12).
   */
  purpose?: BranchPurposeFields
  /** Force the stamp even on reuse (explicit purpose change; default false). */
  stampPurpose?: boolean
}

function isReuseAction(action: BranchAcquisitionRecord['action']): boolean {
  return action === 'reused' || action === 'continued'
}

/**
 * Record one acquisition on the member row: last activity, granted capability,
 * reuse counter (observation only), and the purpose (new = stamp, reused =
 * backfill only). Best-effort: a missing set/member never fails a dispatch.
 */
export async function recordBranchAcquisition(
  store: Store,
  topicSetId: string,
  sessionId: string,
  input: BranchAcquisitionRecord,
): Promise<boolean> {
  const record = store.topicsets.get(topicSetId)
  if (!record || !record.members.some((member) => member.sessionId === sessionId)) return false
  const now = Date.now()
  try {
    await store.topicsets.update(topicSetId, (row) => ({
      ...row,
      members: row.members.map((member) => {
        if (member.sessionId !== sessionId) return member
        const stampPurpose = input.purpose !== undefined
          && (input.stampPurpose === true || !String(member.purpose ?? '').trim())
        return {
          ...member,
          lastActiveAt: now,
          lastAcquireAt: now,
          status: 'live',
          ...(input.capability ? { capability: input.capability } : {}),
          ...(typeof input.contextChars === 'number' && input.contextChars > 0 ? { lastContextChars: input.contextChars } : {}),
          reuseCount: (Number(member.reuseCount) || 0) + (isReuseAction(input.action) ? 1 : 0),
          ...(stampPurpose && input.purpose
            ? {
                purpose: input.purpose.purpose,
                purposeKey: input.purpose.purposeKey,
                purposeKind: input.purpose.purposeKind,
                purposeScope: [...input.purpose.purposeScope],
                purposeDeliverable: input.purpose.purposeDeliverable,
                purposeUpdatedAt: now,
              }
            : {}),
        }
      }),
      updatedAt: now,
    }))
    return true
  } catch {
    return false
  }
}

/** Explicit human seal (Q15: preserved, but NEVER triggered by a reuse count). */
export async function sealBranch(
  store: Store,
  topicSetId: string,
  sessionId: string,
  reason = '',
): Promise<boolean> {
  const record = store.topicsets.get(topicSetId)
  if (!record || !record.members.some((member) => member.sessionId === sessionId)) return false
  const now = Date.now()
  try {
    await store.topicsets.update(topicSetId, (row) => ({
      ...row,
      members: row.members.map((member) => (member.sessionId === sessionId
        ? { ...member, sealed: true, sealReason: String(reason ?? '').slice(0, 200), sealedAt: now }
        : member)),
      updatedAt: now,
    }))
    return true
  } catch {
    return false
  }
}

/** Remove an explicit seal (the human decision remains reversible). */
export async function unsealBranch(
  store: Store,
  topicSetId: string,
  sessionId: string,
): Promise<boolean> {
  const record = store.topicsets.get(topicSetId)
  if (!record || !record.members.some((member) => member.sessionId === sessionId)) return false
  const now = Date.now()
  try {
    await store.topicsets.update(topicSetId, (row) => ({
      ...row,
      members: row.members.map((member) => (member.sessionId === sessionId
        ? { ...member, sealed: false, sealReason: '', sealedAt: undefined }
        : member)),
      updatedAt: now,
    }))
    return true
  } catch {
    return false
  }
}

/** Read one member row (panel/tests; no host dependency). */
export function branchMemberOf(
  store: Store,
  topicSetId: string,
  sessionId: string,
): TopicSet['members'][number] | undefined {
  return store.topicsets.get(topicSetId)?.members.find((member) => member.sessionId === sessionId)
}
