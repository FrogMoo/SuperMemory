/**
 * Capability lazy idempotent migration, version monotonicity, health counter
 * reconciliation, and knowledge-face doc sync.
 * @module supermemory/capability/migration
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { BUILTIN_CAPABILITIES } from '../builtin-capabilities.ts'
import { workspaceKeyOf, type Store } from '../store.ts'
import {
  adoptCapabilityDocVersion,
  archiveCapabilitySkill,
  archivedCapabilityDocFiles,
  archiveShellSkills,
  capabilityDocPath,
  capabilitySkillNames,
  isShellIdentity,
  parseSkillMarkdown,
  readSkillVersionAt,
  resolveCapabilityRoot,
  resolveSkillRoot,
  upsertCapabilitySkill,
} from '../skill-forge.ts'
import {
  CAPABILITY_SCHEMA,
  CHANGELOG_MAX,
  capabilityLogicalName,
  capabilityRows,
  capabilitySkillName,
  capabilityToolName,
  isShellUnit,
  legacyCapabilityRecord,
  readCapabilityRow,
  saveCapabilityRecord,
  str,
  type CapabilityRecord,
  type CapabilityRow,
} from './records.ts'

export interface CapabilityMigrationReport {
  migratedCapabilities: number
  migratedKnowledge: number
  retiredComposites: number
  linkedSkills: number
  generatedSkills: number
  expiredProposals: number
  archivedShells: number
  retiredShellUnits: number
  dedupedKnowledge: number
  movedDocs: number
  archivedDocDirs: number
  skippedManualDocs: number
  versionsReconciled: number
  healthReconciled: number
  changed: boolean
}

/** Retire one unit row without deleting it (audit + rollback stay possible). */
async function retireUnitRow(store: Store, id: string): Promise<void> {
  await store.toolMemory.update(id, (row) => ({ ...row, status: 'retired', enabled: false }))
}

/**
 * R51: idempotently retire every adopted tool-order shell unit.
 */
export async function retireShellUnits(store: Store, options: { dryRun?: boolean } = {}): Promise<Array<{ id: string; name: string }>> {
  const retired: Array<{ id: string; name: string }> = []
  for (const entry of capabilityRows(store)) {
    if (entry.record.kind === 'proposal') continue
    if (entry.row.status === 'retired') continue
    if (!isShellUnit(entry.record)) continue
    retired.push({ id: entry.id, name: entry.record.name })
    if (!options.dryRun) {
      try { await retireUnitRow(store, entry.id) } catch { /* one broken row never blocks cleanup */ }
    }
  }
  return retired
}

function normalizePathKey(path: string): string {
  try { return resolve(path).replace(/\\/g, '/').toLowerCase() } catch { return String(path ?? '').replace(/\\/g, '/').toLowerCase() }
}

export interface CapabilityDocMigrationReport {
  moved: number
  archivedDirs: number
  skippedManual: number
  skippedShells: number
  changed: boolean
  entries: Array<{ name: string; from: string; to: string; archivePath?: string }>
}

function skillRootOf(file: string): string | undefined {
  try {
    const normalized = resolve(file).replace(/\\/g, '/')
    const lower = normalized.toLowerCase()
    const marker = '/.dsh/skills/'
    const index = lower.lastIndexOf(marker)
    if (index >= 0) return resolve(normalized.slice(0, index + marker.length - 1))
    const homeSkills = resolve(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'skills').replace(/\\/g, '/')
    if (lower.startsWith(homeSkills.toLowerCase() + '/')) return resolve(homeSkills)
  } catch { /* a broken path is not a skill root */ }
  return undefined
}

/**
 * R52: move capability knowledge faces OUT of every host skill root.
 */
export async function migrateCapabilityDocs(store: Store, options: {
  capabilityRoot?: string
  now?: number
  logger?: { info: (msg: string) => void }
} = {}): Promise<CapabilityDocMigrationReport> {
  const now = options.now ?? Date.now()
  const report: CapabilityDocMigrationReport = {
    moved: 0, archivedDirs: 0, skippedManual: 0, skippedShells: 0, changed: false, entries: [],
  }
  for (const entry of capabilityRows(store)) {
    const record = entry.record
    if (record.kind === 'proposal' || entry.row.status === 'retired') continue
    const oldPath = String(record.skillPath ?? '').trim()
    if (!oldPath) continue
    const oldRoot = skillRootOf(oldPath)
    if (!oldRoot) continue
    const owned = entry.row.workspaceKey ?? (record.scope ? workspaceKeyOf(record.scope) : undefined)
    if (!owned || owned === 'unknown' || !isAbsolute(owned) || !existsSync(owned)) continue
    const newRoot = options.capabilityRoot ?? resolveCapabilityRoot(owned).root
    const newPath = capabilityDocPath(newRoot, record.name)
    const oldExists = existsSync(oldPath)
    const newExists = existsSync(newPath)
    if (oldExists) {
      let parsed: ReturnType<typeof parseSkillMarkdown>
      try { parsed = parseSkillMarkdown(readFileSync(oldPath, 'utf8'), capabilitySkillName(record.name)) } catch { parsed = undefined }
      if (!parsed) continue
      if (parsed.source === 'sequence' || isShellIdentity({ name: parsed.name, description: parsed.description, source: parsed.source, body: parsed.body })) {
        report.skippedShells += 1
        continue
      }
      if (parsed.source !== 'capability') {
        report.skippedManual += 1
        continue
      }
      if (!newExists) {
        try {
          mkdirSync(newRoot, { recursive: true })
          copyFileSync(oldPath, newPath)
        } catch (error) {
          options.logger?.info('supermemory: capability doc copy failed ' + oldPath + ': ' + String(error).slice(0, 120))
          continue
        }
      }
      const oldSkillRoot = dirname(dirname(oldPath))
      const oldSkillName = basename(dirname(oldPath))
      let archivePath: string | undefined
      try {
        const archived = await archiveCapabilitySkill(oldSkillRoot, oldSkillName, {
          now,
          reason: 'R52 能力知识面迁移：从宿主 skill 目录移出到 .dsh/capabilities（可回滚）',
        })
        archivePath = archived?.archivePath
        if (archived) report.archivedDirs += 1
      } catch { /* archive failure keeps the old row path for the next pass */ }
      if (!archivePath) continue
      const next: CapabilityRecord = { ...record, skillPath: newPath }
      await saveCapabilityRecord(store, next, { id: entry.id, workspaceKey: entry.row.workspaceKey, createdAt: entry.row.createdAt })
      report.moved += 1
      report.changed = true
      report.entries.push({ name: record.name, from: oldPath, to: newPath, archivePath })
      options.logger?.info('supermemory: capability doc moved ' + record.name + ' -> ' + newPath)
      continue
    }
    if (newExists) {
      const next: CapabilityRecord = { ...record, skillPath: newPath }
      await saveCapabilityRecord(store, next, { id: entry.id, workspaceKey: entry.row.workspaceKey, createdAt: entry.row.createdAt })
      report.moved += 1
      report.changed = true
      report.entries.push({ name: record.name, from: oldPath, to: newPath })
    }
  }
  return report
}

export interface VersionReconcileReport {
  reconciled: number
  changed: boolean
  entries: Array<{ name: string; version: number; path?: string; restoredFrom?: string }>
}

/** R54: one-line explanation written into the knowledge face when a version is restored. */
export function versionRestoreLine(version: number, restoredFrom?: string): string {
  if (!restoredFrom) return 'v' + version + ': 知识面版本与能力记录对齐（R54 单调化）'
  let source = ''
  try { source = basename(dirname(restoredFrom)) } catch { source = '' }
  return 'v' + version + ': R52 迁移到 .dsh/capabilities，保留归档版本' + (source ? '（源自归档 ' + source + '）' : '')
}

/**
 * R54: enforce the monotonic knowledge-face version ledger.
 */
export async function reconcileCapabilityVersions(store: Store, options: {
  capabilityRoot?: string
  skillsRoot?: string
  now?: number
  logger?: { info: (msg: string) => void }
} = {}): Promise<VersionReconcileReport> {
  const now = options.now ?? Date.now()
  const report: VersionReconcileReport = { reconciled: 0, changed: false, entries: [] }
  for (const entry of capabilityRows(store)) {
    const record = entry.record
    if (record.kind === 'proposal' || entry.row.status === 'retired') continue
    const owned = entry.row.workspaceKey ?? (record.scope ? workspaceKeyOf(record.scope) : undefined)
    let root = options.capabilityRoot
    let skillsRoot = options.skillsRoot
    const usable = owned && owned !== 'unknown' && isAbsolute(owned) && existsSync(owned)
    if (!root && usable) {
      try { root = resolveCapabilityRoot(owned).root } catch { root = undefined }
    }
    if (!skillsRoot && usable) {
      try { skillsRoot = resolveSkillRoot(owned).root } catch { skillsRoot = undefined }
    }
    if (!root) continue
    const livePath = String(record.skillPath ?? '').trim()
    const docPath = livePath && existsSync(livePath) ? livePath : capabilityDocPath(root, record.name)
    const archived = archivedCapabilityDocFiles(root, record.name, skillsRoot)
      .map((file) => ({ file, version: readSkillVersionAt(file) }))
      .filter((row) => row.version > 0)
      .sort((left, right) => right.version - left.version)
    if (!existsSync(docPath)) {
      if (archived.length === 0) continue
      try {
        mkdirSync(dirname(docPath), { recursive: true })
        copyFileSync(archived[0].file, docPath)
      } catch { continue }
    }
    const fileVersion = readSkillVersionAt(docPath)
    const preserved = Math.max(record.version, fileVersion, archived[0]?.version ?? 0)
    if (preserved <= record.version && preserved <= fileVersion) continue
    const restoredFrom = (archived[0] && archived[0].version > Math.max(record.version, fileVersion)) ? archived[0].file : undefined
    const line = versionRestoreLine(preserved, restoredFrom)
    let restoredHistory: string[] = []
    if (restoredFrom) {
      try {
        const parsed = parseSkillMarkdown(readFileSync(restoredFrom, 'utf8'), capabilitySkillNames(record.name).skillName)
        restoredHistory = parsed?.changelog ?? []
      } catch { restoredHistory = [] }
    }
    const adopted = adoptCapabilityDocVersion({
      path: docPath,
      name: record.name,
      title: record.title,
      tags: record.tags,
      version: preserved,
      changelogLine: line,
      ...(restoredHistory.length > 0 ? { extraChangelog: restoredHistory } : {}),
      now,
    })
    if (adopted.status === 'error') {
      options.logger?.info('supermemory: capability version reconcile failed ' + record.name + ': ' + adopted.message)
      continue
    }
    const next: CapabilityRecord = {
      ...record,
      version: adopted.version,
      updatedAt: now,
      changelog: (record.changelog[0] === line ? record.changelog : [line, ...record.changelog]).slice(0, CHANGELOG_MAX),
      skillPath: docPath,
      ...(adopted.bodyHash ? { bodyHash: adopted.bodyHash } : {}),
      ...(adopted.factsHash ? { factsHash: adopted.factsHash } : {}),
    }
    const builtin = BUILTIN_CAPABILITIES.find((candidate) => capabilityLogicalName(candidate.name) === record.name)
    if (builtin) {
      next.builtin = true
      next.builtinVersion = builtin.version
    }
    await saveCapabilityRecord(store, next, { id: entry.id, workspaceKey: entry.row.workspaceKey, createdAt: entry.row.createdAt })
    report.reconciled += 1
    report.changed = true
    report.entries.push({ name: record.name, version: adopted.version, path: docPath, ...(restoredFrom ? { restoredFrom } : {}) })
    options.logger?.info('supermemory: capability version reconciled ' + record.name + ' -> v' + adopted.version + (restoredFrom ? '（恢复归档版本）' : ''))
  }
  return report
}

/** R54: one coherent health reading for a record (legacy stats folded in). */
export interface HealthReconcileResult {
  record: CapabilityRecord
  changed: boolean
  legacyFolded: boolean
}

/** R54: make the health counters tell ONE story. */
export function reconcileCapabilityHealth(record: CapabilityRecord): HealthReconcileResult {
  const successCount = Math.max(0, Number(record.successCount) || 0)
  const failCount = Math.max(0, Number(record.failCount) || 0)
  const runs = successCount + failCount
  const previousRuns = Math.max(0, Number(record.runCount) || 0)
  const runCount = Math.max(previousRuns, runs)
  const legacyFolded = runs > previousRuns
  const consecutiveFailures = failCount === 0
    ? 0
    : Math.min(Math.max(0, Number(record.consecutiveFailures) || 0), failCount)
  let lastStatus: 'completed' | 'failed' | undefined = record.lastStatus
  if (consecutiveFailures > 0) lastStatus = 'failed'
  else if (lastStatus === 'failed' && successCount > 0) lastStatus = 'completed'
  else if (!lastStatus && runCount > 0) lastStatus = successCount > 0 ? 'completed' : 'failed'
  const changed = runCount !== record.runCount
    || consecutiveFailures !== record.consecutiveFailures
    || lastStatus !== record.lastStatus
  if (!changed) return { record, changed: false, legacyFolded: false }
  return {
    record: {
      ...record,
      runCount,
      consecutiveFailures,
      ...(lastStatus ? { lastStatus } : {}),
    },
    changed: true,
    legacyFolded,
  }
}

/** Synchronise one capability's knowledge face file. */
export async function syncCapabilitySkill(
  store: Store,
  entry: CapabilityRow,
  root: string,
  options: { now?: number; changelog?: string; draftBody?: string } = {},
): Promise<{ status: string; version: number; path?: string; bodyHash?: string; factsHash?: string; body?: string; factsBlock?: string } | undefined> {
  const record = entry.record
  if (record.kind === 'proposal') return undefined
  if (isShellUnit(record)) return undefined
  const input = {
    name: record.name,
    title: record.title,
    description: record.description,
    ...(record.entry ? { entry: record.entry } : {}),
    ...(!record.entry && record.entryDraft ? { entryDraft: record.entryDraft } : {}),
    ...(record.scope ? { scope: record.scope } : {}),
    ...(record.doc ? { doc: record.doc } : {}),
    ...(record.dryRunArg ? { dryRunArg: record.dryRunArg } : {}),
    writeConfirm: record.writeConfirm,
    runnable: record.runnable,
    ...(record.taskKey ? { taskKey: record.taskKey } : {}),
    tags: record.tags,
    source: record.source,
    version: record.version,
    ...(record.routeNote ? { routeNote: record.routeNote } : {}),
    facts: record.facts,
  }
  const result = await upsertCapabilitySkill({
    store,
    workspaceKey: entry.row.workspaceKey ?? (record.scope ? workspaceKeyOf(record.scope) : 'unknown'),
    root,
    input,
    ...(options.draftBody ?? record.draftBody ? { draftBody: options.draftBody ?? record.draftBody } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.changelog ? { changelog: options.changelog } : {}),
    ...(record.bodyHash ? { previousBodyHash: record.bodyHash } : {}),
  })
  const next: CapabilityRecord = {
    ...record,
    skillPath: result.path ?? record.skillPath,
    bodyHash: result.bodyHash ?? record.bodyHash,
    factsHash: result.factsHash ?? record.factsHash,
    version: Math.max(record.version, Math.floor(Number(result.version) || 0)),
  }
  if (result.status !== 'error') {
    await saveCapabilityRecord(store, next, { id: entry.id, workspaceKey: entry.row.workspaceKey, createdAt: entry.row.createdAt })
  }
  return result
}

/**
 * Lazy, idempotent migration: convert every legacy row exactly once.
 */
export async function migrateCapabilities(store: Store, options: {
  root?: string
  capabilityRoot?: string
  now?: number
  logger?: { info: (msg: string) => void }
} = {}): Promise<CapabilityMigrationReport> {
  const now = options.now ?? Date.now()
  const report: CapabilityMigrationReport = {
    migratedCapabilities: 0, migratedKnowledge: 0, retiredComposites: 0,
    linkedSkills: 0, generatedSkills: 0, expiredProposals: 0,
    archivedShells: 0, retiredShellUnits: 0, dedupedKnowledge: 0,
    movedDocs: 0, archivedDocDirs: 0, skippedManualDocs: 0,
    versionsReconciled: 0, healthReconciled: 0, changed: false,
  }
  const roots = new Set<string>()
  if (options.root) roots.add(options.root)
  for (const [, row] of store.toolMemory.entries()) {
    if (!row.workspaceKey || row.workspaceKey === 'unknown' || !isAbsolute(row.workspaceKey) || !existsSync(row.workspaceKey)) continue
    try { roots.add(resolveSkillRoot(row.workspaceKey).root) } catch { /* no project root */ }
  }
  try {
    const archived = await archiveShellSkills({ roots: [...roots], store, now })
    report.archivedShells = archived.totalArchived
    if (archived.totalArchived > 0) report.changed = true
  } catch { /* archiving never blocks migration */ }
  const seen = new Map<string, string>()
  for (const [id, row] of [...store.toolMemory.entries()]) {
    if (row.status === 'retired' && (row.kind === 'skill' || row.kind === 'knowledge')) continue
    if (row.kind === 'composite' || row.kind === 'workflow') {
      let raw: Record<string, unknown> | undefined
      try { raw = JSON.parse(row.entry) as Record<string, unknown> } catch { raw = undefined }
      if (!raw || raw.kind !== 'capability' || !str(raw.entry)) {
        if (row.status !== 'retired') {
          await store.toolMemory.update(id, (record) => ({ ...record, status: 'retired' }))
          report.retiredComposites += 1
          report.changed = true
        }
        continue
      }
      const record = legacyCapabilityRecord(raw, row)
      const key = (row.workspaceKey ?? 'global') + '|' + record.name
      if (seen.has(key)) {
        await store.toolMemory.update(id, (r) => ({ ...r, status: 'retired' }))
        report.retiredComposites += 1
        continue
      }
      seen.set(key, id)
      await saveCapabilityRecord(store, record, { id, workspaceKey: row.workspaceKey, createdAt: row.createdAt ?? now })
      report.migratedCapabilities += 1
      report.changed = true
      options.logger?.info('supermemory: migrated capability ' + record.name + ' -> ' + capabilityToolName(record.name))
      continue
    }
    if (row.kind === 'proposal') {
      const parsed = readCapabilityRow(row, id)
      if (parsed && parsed.record.expiresAt !== undefined && parsed.record.expiresAt < now && parsed.record.proposalStatus === 'pending') {
        parsed.record.proposalStatus = 'declined'
        await saveCapabilityRecord(store, parsed.record, { id, workspaceKey: row.workspaceKey, createdAt: row.createdAt })
        report.expiredProposals += 1
      }
      continue
    }
    if (row.kind === 'skill') {
      const parsed = readCapabilityRow(row, id)
      if (!parsed) continue
      const record = parsed.record
      if (isShellUnit(record)) {
        await retireUnitRow(store, id)
        report.retiredShellUnits += 1
        report.changed = true
        continue
      }
      record.kind = 'knowledge'
      record.entry = ''
      record.runnable = false
      record.source = record.source === 'manual' ? 'manual' : 'migrated'
      const key = (row.workspaceKey ?? 'global') + '|' + record.name
      if (seen.has(key)) continue
      seen.set(key, id)
      await saveCapabilityRecord(store, record, { id, workspaceKey: row.workspaceKey, createdAt: row.createdAt })
      report.migratedKnowledge += 1
      report.changed = true
      continue
    }
    if (row.kind === 'knowledge' || row.kind === 'capability') {
      const parsed = readCapabilityRow(row, id)
      if (!parsed) continue
      if (isShellUnit(parsed.record)) {
        await retireUnitRow(store, id)
        report.retiredShellUnits += 1
        report.changed = true
        continue
      }
      const key = (row.workspaceKey ?? 'global') + '|' + parsed.record.name
      if (seen.has(key)) continue
      seen.set(key, id)
      let legacy = false
      try { legacy = (JSON.parse(row.entry) as Record<string, unknown>).schema !== CAPABILITY_SCHEMA } catch { legacy = true }
      if (legacy) {
        await saveCapabilityRecord(store, parsed.record, { id, workspaceKey: row.workspaceKey, createdAt: row.createdAt })
        report.changed = true
      }
      continue
    }
  }
  try {
    const docs = await migrateCapabilityDocs(store, { now, ...(options.capabilityRoot ? { capabilityRoot: options.capabilityRoot } : {}), ...(options.logger ? { logger: options.logger } : {}) })
    report.movedDocs = docs.moved
    report.archivedDocDirs = docs.archivedDirs
    report.skippedManualDocs = docs.skippedManual
    if (docs.changed) report.changed = true
  } catch (error) {
    options.logger?.info('supermemory: capability doc migration failed: ' + String(error).slice(0, 160))
  }
  try {
    const versions = await reconcileCapabilityVersions(store, {
      now,
      ...(options.capabilityRoot ? { capabilityRoot: options.capabilityRoot } : {}),
      ...(options.root ? { skillsRoot: options.root } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
    })
    report.versionsReconciled = versions.reconciled
    if (versions.changed) report.changed = true
  } catch (error) {
    options.logger?.info('supermemory: capability version reconcile failed: ' + String(error).slice(0, 160))
  }
  for (const entry of capabilityRows(store)) {
    if (entry.record.kind === 'proposal' || entry.row.status === 'retired') continue
    const health = reconcileCapabilityHealth(entry.record)
    if (!health.changed) continue
    await saveCapabilityRecord(store, health.record, { id: entry.id, workspaceKey: entry.row.workspaceKey, createdAt: entry.row.createdAt })
    report.healthReconciled += 1
    report.changed = true
  }
  const capabilityPaths = new Map<string, string>()
  for (const entry of capabilityRows(store)) {
    if (entry.record.kind !== 'capability' || !entry.record.skillPath) continue
    capabilityPaths.set(normalizePathKey(entry.record.skillPath), entry.record.name)
  }
  for (const entry of capabilityRows(store)) {
    if (entry.record.kind !== 'knowledge' || entry.row.status === 'retired' || !entry.record.skillPath) continue
    if (!capabilityPaths.has(normalizePathKey(entry.record.skillPath))) continue
    await retireUnitRow(store, entry.id)
    report.dedupedKnowledge += 1
    report.changed = true
  }
  for (const entry of capabilityRows(store)) {
    if (entry.record.kind === 'proposal') continue
    if (entry.row.status === 'retired') continue
    if (isShellUnit(entry.record)) {
      await retireUnitRow(store, entry.id)
      report.retiredShellUnits += 1
      report.changed = true
      continue
    }
    let root = options.capabilityRoot
    const owned = entry.row.workspaceKey
    if (!root && owned && owned !== 'unknown' && isAbsolute(owned) && existsSync(owned)) {
      try { root = resolveCapabilityRoot(owned).root } catch { root = undefined }
    }
    if (!root) continue
    try {
      const result = await syncCapabilitySkill(store, entry, root, { now })
      if (result && result.status === 'created') report.generatedSkills += 1
      if (result && result.status !== 'unchanged') report.changed = true
    } catch { /* a broken skill root never blocks migration */ }
  }
  return report
}
