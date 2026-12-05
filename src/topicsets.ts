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
    if (entry[1].workspaceKey === workspaceKey && entry[1].status === 'active') out.push(entry)
  }
  out.sort((a, b) => b[1].lastActiveAt - a[1].lastActiveAt)
  return out
}

/** Topic-set ids of one workspace (episodes/dispatches join through them). */
export function topicSetIdsOf(store: Store, workspaceKey: string): Set<string> {
  const ids = new Set<string>()
  for (const [id, record] of store.topicsets.entries()) {
    if (record.workspaceKey === workspaceKey) ids.add(id)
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

export async function setRouting(store: Store, sessionId: string, patch: { activeTopicSetId?: string; driftCount?: number }): Promise<void> {
  const existing = store.routing.get(sessionId)
  const next: Routing = {
    activeTopicSetId: patch.activeTopicSetId !== undefined ? patch.activeTopicSetId : existing?.activeTopicSetId,
    driftCount: patch.driftCount !== undefined ? patch.driftCount : existing?.driftCount ?? 0,
    updatedAt: Date.now(),
  }
  await store.routing.put(sessionId, next)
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
