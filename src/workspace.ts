/**
 * Workspace visibility for branch sessions (§1.5 / P1) and one-time recovery
 * of legacy archived branches.
 *
 * - Newly created / forked branches carry `origin: 'side'` in their session
 *   header (DSH 0.3+), so DSH natively hides them from the left sidebar even
 *   when the SuperMemory plugin is disabled/closed — no archiving required.
 * - Legacy branches created before `origin: 'side'` stay ordinary sessions
 *   (marked with the 「分支」 badge while the plugin is enabled, and shown as
 *   plain sessions if the plugin is disabled). `unarchiveLegacyBranches`
 *   restores any `branch-*` / `fork-*` sessions previously auto-archived into
 *   `archivedSessionIds`, without touching user-archived `session-*` rows.
 * @module supermemory/workspace
 */
import { realpathSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import { isPluginBranchId } from './hub-sessions.ts'
import { workspaceKeyOf, type Store } from './store.ts'

export const LEGACY_BRANCH_UNARCHIVE_MARKER = 'legacy-branch-unarchive'
export const LEGACY_BRANCH_UNARCHIVE_VERSION = 1

/** Structural view of the workspace registry service (DSH 0.2 + 0.3). */
interface WorkspaceRegistryLike {
  resolveByPath(path: string): Promise<{
    attachSession(sessionId: string): Promise<void>
    sessionIds?: readonly string[] | ReadonlySet<string>
  } | undefined>
  create(path: string, title?: string): Promise<{ attachSession(sessionId: string): Promise<void> }>
  archivedSessionIds?: readonly string[]
  unarchiveSession?(sessionId: string): Promise<void>
}

export interface UnarchiveLegacyOptions {
  /** Durable store used for workspace ownership resolution and the one-time marker. */
  store?: Pick<Store, 'meta' | 'topicsets' | 'dispatches' | 'hubs' | 'sessionTitles'>
  /** Current workspace path (resolved to canonical workspace key). */
  cwd?: string
  /** Explicit canonical workspace key (takes precedence over `cwd`). */
  workspaceKey?: string
  logger?: { warn?: (msg: string) => void; info?: (msg: string) => void }
}

function registryOf(ctx: Context | undefined): WorkspaceRegistryLike | undefined {
  if (!ctx) return undefined
  const host = ctx as unknown as {
    get?: (name: string) => unknown
    workspaceRegistry?: WorkspaceRegistryLike
  }
  return (typeof host.get === 'function' ? host.get('workspaceRegistry') : undefined) as WorkspaceRegistryLike | undefined
    ?? host.workspaceRegistry
}

export async function attachBranchToWorkspace(
  ctx: Context,
  branchSessionId: string,
  cwd: string,
  logger: { warn: (msg: string) => void; info: (msg: string) => void },
): Promise<void> {
  const registry = registryOf(ctx)
  if (!registry) {
    logger.warn('supermemory: workspaceRegistry unavailable; branch stays ungrouped')
    return
  }
  let path: string
  try {
    path = realpathSync(cwd)
  } catch {
    path = cwd
  }
  let workspace = await registry.resolveByPath(path)
  if (!workspace) {
    workspace = await registry.create(path)
    logger.info(`supermemory: created workspace for ${path}`)
  }
  await workspace.attachSession(branchSessionId)
}

/** Collect every branch session id provably belonging to `workspaceKey`. */
async function collectWorkspaceOwnedBranchIds(
  registry: WorkspaceRegistryLike,
  workspaceKey: string,
  cwd: string | undefined,
  store: UnarchiveLegacyOptions['store'],
): Promise<Set<string>> {
  const owned = new Set<string>()
  if (cwd && typeof registry.resolveByPath === 'function') {
    let resolvedPath = cwd
    try { resolvedPath = realpathSync(cwd) } catch { /* keep raw cwd */ }
    try {
      const ws = await registry.resolveByPath(resolvedPath)
      const sessionIds = ws?.sessionIds
      if (sessionIds) {
        for (const id of sessionIds) {
          if (typeof id === 'string' && isPluginBranchId(id)) owned.add(id)
        }
      }
    } catch { /* best-effort workspace lookup */ }
  }
  if (!store) return owned
  if (store.topicsets) {
    for (const [, topicSet] of store.topicsets.entries()) {
      if (topicSet.workspaceKey !== workspaceKey) continue
      for (const member of topicSet.members) {
        if (isPluginBranchId(member.sessionId)) owned.add(member.sessionId)
      }
    }
  }
  if (store.sessionTitles) {
    for (const [sid, row] of store.sessionTitles.entries()) {
      if (row.workspaceKey === workspaceKey && isPluginBranchId(sid)) owned.add(sid)
    }
  }
  if (store.dispatches) {
    for (const [, row] of store.dispatches.entries()) {
      const branchId = String(row.branchSessionId ?? '')
      if (!branchId || !isPluginBranchId(branchId)) continue
      let owner: string | undefined
      if (row.topicSetId) owner = store.topicsets?.get?.(row.topicSetId)?.workspaceKey
      if (!owner && row.hubSessionId) owner = store.hubs?.get?.(row.hubSessionId)?.workspaceKey
      if (!owner) owner = store.sessionTitles?.get?.(branchId)?.workspaceKey
      if (owner === workspaceKey) owned.add(branchId)
    }
  }
  return owned
}

/**
 * Collect every real workspace key present in the durable store (`topicsets`,
 * `sessionTitles`, `hubs`). Used by startup migration so launching DSH from an
 * install directory or shortcut (where `process.cwd()` is not a project
 * workspace) still discovers real workspaces accurately.
 */
export function collectKnownBranchWorkspaceKeys(
  store: Pick<Store, 'topicsets' | 'sessionTitles' | 'hubs'> | undefined,
): string[] {
  if (!store) return []
  const keys = new Set<string>()
  const add = (value: unknown): void => {
    const key = String(value ?? '').trim()
    if (key && key !== 'unknown') keys.add(key)
  }
  if (store.topicsets) {
    for (const [, topicSet] of store.topicsets.entries()) add(topicSet.workspaceKey)
  }
  if (store.sessionTitles) {
    for (const [, row] of store.sessionTitles.entries()) add(row.workspaceKey)
  }
  if (store.hubs) {
    for (const [, row] of store.hubs.entries()) add(row.workspaceKey)
  }
  return [...keys]
}

/**
 * One-time, workspace-scoped recovery of plugin branch sessions (`branch-*` /
 * `fork-*`) that were auto-archived by an earlier build.
 *
 * - Scoped strictly to `workspaceKey` (never touches other workspaces' archived
 *   branches or any user-archived `session-*` sessions).
 * - Only persists the completion marker in `store.meta` when `ownedIds.size > 0`
 *   (so an unrelated `process.cwd()` install directory never gets stamped).
 * - Subsequent startups skip already-migrated workspaces so later manual
 *   archives by the user are permanently preserved.
 */
export async function unarchiveLegacyBranches(
  ctx: Context | undefined,
  options: UnarchiveLegacyOptions = {},
): Promise<{ unarchived: string[]; failed: number; skipped?: boolean }> {
  const registry = registryOf(ctx)
  if (!registry || typeof registry.unarchiveSession !== 'function') {
    return { unarchived: [], failed: 0, skipped: true }
  }
  const targetWorkspaceKey = (options.workspaceKey ?? '').trim()
    || (options.cwd ? workspaceKeyOf(options.cwd) : '')
  if (!targetWorkspaceKey || targetWorkspaceKey === 'unknown') {
    return { unarchived: [], failed: 0, skipped: true }
  }

  const meta = options.store?.meta
  const existingMarker = meta?.get?.(LEGACY_BRANCH_UNARCHIVE_MARKER)
  const completedWorkspaces = existingMarker?.legacyBranchUnarchiveVersion === LEGACY_BRANCH_UNARCHIVE_VERSION
    ? (existingMarker.legacyBranchUnarchiveWorkspaces ?? [])
    : []
  if (completedWorkspaces.includes(targetWorkspaceKey)) {
    return { unarchived: [], failed: 0, skipped: true }
  }

  const archived = Array.isArray(registry.archivedSessionIds) ? [...registry.archivedSessionIds] : []
  const ownedIds = await collectWorkspaceOwnedBranchIds(registry, targetWorkspaceKey, options.cwd, options.store)
  // Do not stamp a completion marker for an unknown/unrelated directory that
  // owns zero plugin branches (e.g. DSH's install directory when launched from
  // a shortcut).
  if (ownedIds.size === 0) {
    return { unarchived: [], failed: 0, skipped: true }
  }
  const targets = archived.filter((id) => isPluginBranchId(id) && ownedIds.has(id))

  const unarchived: string[] = []
  let failed = 0
  for (const id of targets) {
    try {
      await registry.unarchiveSession(id)
      unarchived.push(id)
    } catch {
      failed += 1
    }
  }

  if (failed === 0 && meta && typeof meta.put === 'function') {
    const nextWorkspaces = completedWorkspaces.includes(targetWorkspaceKey)
      ? completedWorkspaces
      : [...completedWorkspaces, targetWorkspaceKey]
    await meta.put(LEGACY_BRANCH_UNARCHIVE_MARKER, {
      ...(existingMarker ?? {}),
      legacyBranchUnarchiveVersion: LEGACY_BRANCH_UNARCHIVE_VERSION,
      legacyBranchUnarchiveAt: Date.now(),
      legacyBranchUnarchiveWorkspaces: nextWorkspaces,
    })
  }

  if (unarchived.length > 0) {
    options.logger?.info?.(
      `supermemory: restored ${unarchived.length} previously archived legacy branch session(s) in workspace ${targetWorkspaceKey}`,
    )
  }
  return { unarchived, failed, skipped: false }
}

/**
 * Production startup wiring: discover every real workspace recorded in `store`
 * (`topicsets` / `sessionTitles` / `hubs`) and run the one-time legacy-branch
 * unarchive migration per workspace (never relying on `process.cwd()`).
 */
export async function unarchiveAllKnownLegacyBranches(
  ctx: Context | undefined,
  store: Pick<Store, 'meta' | 'topicsets' | 'dispatches' | 'hubs' | 'sessionTitles'> | undefined,
  logger?: { warn?: (msg: string) => void; info?: (msg: string) => void },
): Promise<{ unarchived: string[]; failed: number; workspaces: string[] }> {
  const workspaceKeys = collectKnownBranchWorkspaceKeys(store)
  const unarchived: string[] = []
  const workspaces: string[] = []
  let failed = 0
  for (const workspaceKey of workspaceKeys) {
    const outcome = await unarchiveLegacyBranches(ctx, { store, workspaceKey, logger })
    if (!outcome.skipped) workspaces.push(workspaceKey)
    unarchived.push(...outcome.unarchived)
    failed += outcome.failed
  }
  return { unarchived, failed, workspaces }
}
