/**
 * Capability record schema, naming, workspace/scope predicates, and durable
 * store read/write helpers.
 * @module supermemory/capability/records
 */
import { readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import type { ToolMemory } from '../schema.ts'
import { newId, workspaceKeyOf, type Store } from '../store.ts'
import {
  capabilitySkillNames,
  isShellIdentity,
  parseSkillMarkdown,
  type CapabilityFacts,
} from '../skill-forge.ts'

export type { CapabilityFacts } from '../skill-forge.ts'

/** Serialized record marker (distinguishes new JSON from legacy CompositeSpec). */
export const CAPABILITY_SCHEMA = 'sm.capability/1'

/** Tool prefix of the execution face. sm_composite_* is retired for good. */
export const CAPABILITY_PREFIX = 'sm_cap_'

export const CHANGELOG_MAX = 20
export const PROPOSAL_TTL_MS = 30 * 86400000
export const PROPOSAL_MAX = 20

/** Logical name -> registered tool name (git-sync-supermemory -> sm_cap_git_sync_supermemory). */
export function capabilityToolName(name: string): string {
  const slug = String(name ?? '').replace(/^sm_cap_|^sm_composite_|^sm-/, '').trim()
    .replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 41)
  return CAPABILITY_PREFIX + (slug || 'capability')
}

/** Logical name -> skill name (git-sync-supermemory -> sm-git-sync-supermemory). */
export function capabilitySkillName(name: string): string {
  return capabilitySkillNames(name).skillName
}

/** Normalise any historical name form to the logical kebab slug. */
export function capabilityLogicalName(name: string): string {
  const raw = String(name ?? '').trim()
  const stripped = raw.replace(/^sm_cap_|^sm_composite_|^sm-/, '')
  const slug = stripped.replace(/_/g, '-').replace(/[^a-zA-Z0-9-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase()
  return slug || 'capability'
}

export type CapabilityKind = 'capability' | 'knowledge' | 'proposal'
export type CapabilitySource = 'builtin' | 'manual' | 'auto' | 'migrated'

/**
 * One unified capability definition (persisted as JSON in tool_memory.entry).
 */
export interface CapabilityRecord {
  schema: string
  /** Logical kebab name, e.g. git-sync-supermemory / fix-skill-forge. */
  name: string
  kind: CapabilityKind
  title: string
  description: string
  tags: string[]
  /** Entry command; '' for knowledge-only capabilities. */
  entry: string
  /** High-confidence auto-drafted entry (never executed until verified). */
  entryDraft: string
  /** True only after a human enabled the drafted entry. */
  entryVerified: boolean
  doc: string
  /** Execution directory (a capability with scope is workspace-bound). */
  scope: string
  runnable: boolean
  /** Enabled/disabled BOTH faces at once. */
  enabled: boolean
  dryRunArg: string
  writeConfirm: boolean
  routeNote: string
  source: CapabilitySource
  /** Task signature this capability aggregates (auto proposals/accepted). */
  taskKey: string
  version: number
  updatedAt: number
  changelog: string[]
  /** Knowledge face absolute path. */
  skillPath: string
  /** Hash of the human prose (facts block excluded). */
  bodyHash: string
  /** Hash of the last generated facts block. */
  factsHash: string
  facts: CapabilityFacts
  loadCount: number
  runCount: number
  successCount: number
  failCount: number
  consecutiveFailures: number
  lastUsedAt?: number
  lastStatus?: 'completed' | 'failed'
  lastDryRun?: boolean
  lastExitCode?: number
  lastSummary?: string
  builtin: boolean
  builtinVersion?: number
  /** Proposal-only fields. */
  proposalStatus?: 'pending' | 'accepted' | 'declined'
  expiresAt?: number
  draftBody?: string
  acceptedId?: string
}

/** A row plus its parsed record (the listing/projection unit). */
export interface CapabilityRow {
  id: string
  row: ToolMemory
  record: CapabilityRecord
}

export interface CapabilityInput {
  /** Logical name (git-sync-supermemory). Tool name is derived. */
  name: string
  title?: string
  description: string
  /** Entry command. Empty = knowledge-only. */
  entry?: string
  entryDraft?: string
  doc?: string
  scope?: string
  runnable?: boolean
  dryRunArg?: string
  writeConfirm?: boolean
  routeNote?: string
  tags?: string[]
  changelog?: string
  source?: CapabilitySource
  taskKey?: string
  /** Optional six-section body; absent = generated skeleton. */
  body?: string
}

function num(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

/** Normalise a record read from any historical shape (never throws). */
export function normalizeCapabilityRecord(raw: Record<string, unknown>, row?: ToolMemory): CapabilityRecord {
  const isNew = raw.schema === CAPABILITY_SCHEMA
  const kind: CapabilityKind = raw.kind === 'proposal' || raw.kind === 'knowledge' || row?.kind === 'knowledge' || row?.kind === 'proposal'
    ? (raw.kind === 'proposal' || row?.kind === 'proposal' ? 'proposal' : 'knowledge')
    : 'capability'
  const name = isNew
    ? capabilityLogicalName(str(raw.name))
    : capabilityLogicalName(str(raw.name) || str(row?.trigger) || 'capability')
  const usage = (raw.usage && typeof raw.usage === 'object' ? raw.usage : {}) as Record<string, unknown>
  const facts = (raw.facts && typeof raw.facts === 'object' ? raw.facts : {}) as CapabilityFacts
  const entryDraft = str(raw.entryDraft ?? row?.entryDraft)
  const entry = kind === 'capability' || raw.kind === 'capability' ? str(raw.entry) : str(raw.entry)
  const enabled = raw.enabled === undefined
    ? (row?.enabled === false ? false : row?.status !== 'retired')
    : Boolean(raw.enabled)
  return {
    schema: CAPABILITY_SCHEMA,
    name,
    kind,
    title: str(raw.title) || name,
    description: str(raw.description) || str(row?.description),
    tags: Array.isArray(raw.tags) ? raw.tags.map((tag) => String(tag)).slice(0, 8) : (row?.tags ?? []),
    entry,
    entryDraft,
    entryVerified: Boolean(raw.entryVerified ?? row?.entryVerified ?? (entry && !entryDraft)),
    doc: str(raw.doc),
    scope: str(raw.scope),
    runnable: raw.runnable === undefined ? Boolean(entry) : Boolean(raw.runnable),
    enabled,
    dryRunArg: str(raw.dryRunArg),
    writeConfirm: Boolean(raw.writeConfirm),
    routeNote: str(raw.routeNote),
    source: (str(raw.source) as CapabilitySource) || (str(row?.source) as CapabilitySource) || 'manual',
    taskKey: str(raw.taskKey ?? row?.taskKey),
    version: Math.max(1, num(raw.version, 1)),
    updatedAt: num(raw.updatedAt ?? row?.createdAt, Date.now()),
    changelog: Array.isArray(raw.changelog) ? raw.changelog.map((line) => String(line)).slice(0, CHANGELOG_MAX) : [],
    skillPath: str(raw.skillPath ?? row?.skillPath),
    bodyHash: str(raw.bodyHash ?? row?.bodyHash),
    factsHash: str(raw.factsHash ?? row?.factsHash),
    facts,
    loadCount: Math.max(0, num(raw.loadCount, num(row?.loadCount))),
    runCount: Math.max(0, num(raw.runCount, num(row?.runCount, num(row?.useCount)))),
    successCount: Math.max(0, num(raw.successCount, num(usage.successCount))),
    failCount: Math.max(0, num(raw.failCount, num(usage.failCount))),
    consecutiveFailures: Math.max(0, num(raw.consecutiveFailures, num(usage.consecutiveFailures))),
    ...(num(raw.lastUsedAt ?? usage.lastUsedAt) > 0 ? { lastUsedAt: num(raw.lastUsedAt ?? usage.lastUsedAt) } : {}),
    ...((raw.lastStatus ?? usage.lastStatus) ? { lastStatus: (raw.lastStatus ?? usage.lastStatus) as 'completed' | 'failed' } : {}),
    ...(raw.lastDryRun !== undefined ? { lastDryRun: Boolean(raw.lastDryRun) } : (usage.lastDryRun !== undefined ? { lastDryRun: Boolean(usage.lastDryRun) } : {})),
    ...(raw.lastExitCode !== undefined ? { lastExitCode: num(raw.lastExitCode) } : (usage.lastExitCode !== undefined ? { lastExitCode: num(usage.lastExitCode) } : {})),
    ...(typeof (raw.lastSummary ?? usage.lastSummary) === 'string' ? { lastSummary: String(raw.lastSummary ?? usage.lastSummary).slice(0, 200) } : {}),
    builtin: Boolean(raw.builtin),
    ...(raw.builtinVersion !== undefined ? { builtinVersion: num(raw.builtinVersion) } : {}),
    ...(raw.proposalStatus ? { proposalStatus: raw.proposalStatus as CapabilityRecord['proposalStatus'] } : {}),
    ...(raw.expiresAt !== undefined ? { expiresAt: num(raw.expiresAt) } : {}),
    ...(typeof raw.draftBody === 'string' ? { draftBody: raw.draftBody } : {}),
    ...(typeof raw.acceptedId === 'string' ? { acceptedId: raw.acceptedId } : {}),
  }
}

/** Convert one legacy CompositeSpec capability definition (pre-R50). */
export function legacyCapabilityRecord(spec: Record<string, unknown>, row?: ToolMemory): CapabilityRecord {
  return normalizeCapabilityRecord({
    ...spec,
    schema: CAPABILITY_SCHEMA,
    kind: 'capability',
    entry: spec.entry,
    entryVerified: true,
    source: 'migrated',
  }, row)
}

function skillPathOfLegacyRow(row: ToolMemory): string {
  const entry = str(row.entry)
  if (!entry) return ''
  if (entry.startsWith('{')) {
    try {
      const parsed = JSON.parse(entry) as Record<string, unknown>
      return str(parsed.skillPath) || str(parsed.entryPath)
    } catch { return '' }
  }
  return entry
}

function skillNameOfLegacyRow(row: ToolMemory): string {
  const trigger = str(row.trigger)
  const fromTrigger = /skill\/(.+)$/.exec(trigger)?.[1]
  if (fromTrigger) return fromTrigger
  const path = skillPathOfLegacyRow(row)
  const match = /[\\/]([^\\/]+)[\\/]SKILL\.md$/.exec(path)
  return match ? match[1] : (str(row.title) || 'skill')
}

/** Parse one row into a unified record; undefined for legacy sequence/unknown rows. */
export function readCapabilityRow(row: ToolMemory | undefined, id = ''): CapabilityRow | undefined {
  if (!row) return undefined
  if (row.kind === 'proposal') {
    let raw: Record<string, unknown>
    try { raw = JSON.parse(row.entry) as Record<string, unknown> } catch { return undefined }
    const record = normalizeCapabilityRecord(raw, row)
    record.kind = 'proposal'
    record.proposalStatus = (raw.proposalStatus as CapabilityRecord['proposalStatus']) ?? 'pending'
    return { id, row, record }
  }
  if (row.kind === 'knowledge' || row.kind === 'skill') {
    const path = row.kind === 'skill' ? skillPathOfLegacyRow(row) : (row.skillPath ?? '')
    if (row.entry.startsWith('{')) {
      try {
        const raw = JSON.parse(row.entry) as Record<string, unknown>
        if (raw.schema === CAPABILITY_SCHEMA) {
          const record = normalizeCapabilityRecord(raw, row)
          record.kind = 'knowledge'
          if (!record.skillPath && path) record.skillPath = path
          return { id, row, record }
        }
      } catch { /* fall through to file parsing */ }
    }
    let file: ReturnType<typeof parseSkillMarkdown>
    if (path) {
      try { file = parseSkillMarkdown(readFileSync(path, 'utf8'), '') } catch { file = undefined }
    }
    const name = file?.name || skillNameOfLegacyRow(row)
    const record = normalizeCapabilityRecord({
      schema: CAPABILITY_SCHEMA,
      name,
      kind: 'knowledge',
      title: row.title || name,
      description: file?.description || row.description,
      entry: '',
      entryVerified: false,
      runnable: false,
      source: str(row.source) || 'migrated',
      taskKey: file?.taskKey ?? row.taskKey,
      version: file?.version ?? 1,
      changelog: file?.changelog ?? [],
      bodyHash: file?.bodyHash ?? row.bodyHash,
      factsHash: file?.factsHash ?? row.factsHash,
      skillPath: path,
    }, row)
    return { id, row, record }
  }
  if (row.kind !== 'capability' && row.kind !== 'composite' && row.kind !== 'workflow') return undefined
  let raw: Record<string, unknown>
  try { raw = JSON.parse(row.entry) as Record<string, unknown> } catch { return undefined }
  if (!raw || typeof raw !== 'object') return undefined
  if (raw.schema === CAPABILITY_SCHEMA) return { id, row, record: normalizeCapabilityRecord(raw, row) }
  if (raw.kind !== 'capability' || !str(raw.entry)) return undefined
  return { id, row, record: legacyCapabilityRecord(raw, row) }
}

/** Build the durable row projection for one record. */
export function rowOfRecord(record: CapabilityRecord, workspaceKey?: string, createdAt?: number): ToolMemory {
  return {
    ...(workspaceKey ? { workspaceKey } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    kind: record.kind,
    title: record.title,
    tags: record.tags.slice(0, 8),
    trigger: record.kind === 'proposal' ? ('proposal/' + record.name) : ('capability/' + record.name),
    description: record.description,
    entry: JSON.stringify(record),
    useCount: record.runCount,
    status: record.kind === 'proposal'
      ? (record.proposalStatus === 'pending' ? 'active' : 'retired')
      : (record.enabled === false ? 'retired' : 'active'),
    ...(record.skillPath ? { skillPath: record.skillPath } : {}),
    enabled: record.enabled !== false,
    loadCount: record.loadCount,
    runCount: record.runCount,
    source: record.source,
    ...(record.taskKey ? { taskKey: record.taskKey } : {}),
    entryDraft: record.entryDraft,
    entryVerified: record.entryVerified,
    ...(record.bodyHash ? { bodyHash: record.bodyHash } : {}),
    ...(record.factsHash ? { factsHash: record.factsHash } : {}),
  } as ToolMemory
}

/** True when the record has a usable execution face. */
export function isExecutable(record: CapabilityRecord): boolean {
  return record.kind === 'capability' && Boolean(record.entry) && record.runnable !== false && record.enabled !== false
}

/** Every unified record (capability/knowledge/proposal), broken rows skipped. */
export function capabilityRows(store: Store, workspaceKey?: string): CapabilityRow[] {
  const out: CapabilityRow[] = []
  for (const [id, row] of store.toolMemory.entries()) {
    if (!row || !['capability', 'knowledge', 'proposal', 'composite', 'skill', 'workflow'].includes(row.kind)) continue
    const parsed = readCapabilityRow(row, id)
    if (!parsed) continue
    if (workspaceKey !== undefined && !capabilityAppliesToWorkspace(parsed.record, workspaceKey, row.workspaceKey)) continue
    out.push(parsed)
  }
  return out.sort((left, right) => left.record.name.localeCompare(right.record.name))
}

/** Compatibility projection for the old capability list surface. */
export function capabilityRecordsOf(store: Store, workspaceKey?: string): Array<{ id: string; spec: CapabilityRecord; useCount: number; status: string; createdAt?: number }> {
  return capabilityRows(store, workspaceKey)
    .filter((entry) => entry.record.kind === 'capability')
    .map((entry) => ({
      id: entry.id,
      spec: entry.record,
      useCount: entry.record.runCount,
      status: entry.row.status,
      ...(entry.row.createdAt !== undefined ? { createdAt: entry.row.createdAt } : {}),
    }))
}

function normalizeCapabilityWorkspaceKey(key: string | undefined): string {
  const value = String(key ?? '').trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, '')
  if (!value || value === 'unknown') return ''
  return process.platform === 'win32' ? value.toLowerCase() : value
}

/** A capability belongs to a workspace via row ownership or scope. */
export function capabilityAppliesToWorkspace(
  record: Pick<CapabilityRecord, 'scope'>,
  callerWorkspace: string | undefined,
  rowWorkspaceKey?: string,
): boolean {
  if (callerWorkspace === undefined) return true
  const ownRaw = (rowWorkspaceKey && rowWorkspaceKey !== 'unknown' ? rowWorkspaceKey : undefined)
    || (record.scope ? workspaceKeyOf(record.scope) : undefined)
  const own = normalizeCapabilityWorkspaceKey(ownRaw)
  if (!own) return true
  const caller = normalizeCapabilityWorkspaceKey(callerWorkspace)
  if (!caller) return false
  return own === caller
}

/** A caller cwd is inside the capability scope (equal or descendant). */
export function scopeContains(scope: string | undefined, cwd: string | undefined): boolean {
  if (!scope || !cwd) return true
  try {
    const base = resolve(scope).replace(/[\\/]+$/, '').toLowerCase()
    const target = resolve(cwd).replace(/[\\/]+$/, '').toLowerCase()
    return target === base || target.startsWith(base + sep)
  } catch {
    return false
  }
}

export function findCapabilityRow(store: Store, options: { id?: string; name?: string; workspaceKey?: string }): CapabilityRow | undefined {
  if (options.id) return readCapabilityRow(store.toolMemory.get(options.id), options.id)
  if (!options.name) return undefined
  const target = capabilityLogicalName(options.name)
  const wantedWs = options.workspaceKey !== undefined ? normalizeCapabilityWorkspaceKey(options.workspaceKey) : ''
  for (const candidate of capabilityRows(store)) {
    if (candidate.record.name !== target) continue
    const candidateWs = normalizeCapabilityWorkspaceKey(candidate.row.workspaceKey)
    if (wantedWs && candidateWs && candidateWs !== wantedWs) continue
    return candidate
  }
  return undefined
}

export async function saveCapabilityRecord(store: Store, record: CapabilityRecord, options: { id?: string; workspaceKey?: string; createdAt?: number } = {}): Promise<string> {
  if (options.id) {
    await store.toolMemory.update(options.id, (row) => ({
      ...row,
      ...rowOfRecord(record, options.workspaceKey ?? row.workspaceKey, row.createdAt ?? options.createdAt),
    }))
    return options.id
  }
  const id = newId('tm')
  await store.toolMemory.put(id, rowOfRecord(record, options.workspaceKey ?? (record.scope ? workspaceKeyOf(record.scope) : undefined), options.createdAt ?? Date.now()))
  return id
}

/** R51: a unit that is really a legacy tool-order shell. */
export function isShellUnit(record: Pick<CapabilityRecord, 'name' | 'description' | 'source' | 'kind' | 'entry' | 'draftBody'>): boolean {
  if (record.kind === 'capability' && String(record.entry ?? '').trim()) return false
  return isShellIdentity({
    name: record.name,
    description: record.description,
    source: record.source,
    body: record.draftBody,
  })
}

export function isValidCapabilityName(name: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}$/.test(String(name ?? ''))
}

/** Build + validate one capability record (pure). */
export function buildCapabilityRecord(input: CapabilityInput): { status: 'ok'; record: CapabilityRecord } | { status: 'error'; message: string } {
  const rawName = String(input.name ?? '').trim()
  if (!isValidCapabilityName(rawName)) {
    return { status: 'error', message: '能力名称只能包含字母/数字/-/_（≤41 字符）且以字母或数字开头。' }
  }
  const logical = capabilityLogicalName(rawName)
  const description = String(input.description ?? '').trim()
  if (!description) return { status: 'error', message: '描述不能为空（模型靠它路由到本能力）。' }
  if (description.length > 500) return { status: 'error', message: '描述过长（≤500 字符）。' }
  const entry = String(input.entry ?? '').trim()
  const entryDraft = String(input.entryDraft ?? '').trim()
  if (entry.length > 300 || entryDraft.length > 300) return { status: 'error', message: '入口命令过长（≤300 字符）。' }
  const kind: 'capability' | 'knowledge' = entry || entryDraft ? 'capability' : 'knowledge'
  const record: CapabilityRecord = {
    schema: CAPABILITY_SCHEMA,
    name: logical,
    kind,
    title: String(input.title ?? '').trim().slice(0, 80) || logical,
    description,
    tags: (input.tags && input.tags.length > 0 ? input.tags : [logical]).map((tag) => String(tag).slice(0, 24)).slice(0, 8),
    entry,
    entryDraft,
    entryVerified: Boolean(entry) && !entryDraft,
    doc: String(input.doc ?? '').trim().slice(0, 300),
    scope: String(input.scope ?? '').trim().slice(0, 300),
    runnable: Boolean(entry) && (input.runnable === undefined ? true : Boolean(input.runnable)),
    enabled: true,
    dryRunArg: String(input.dryRunArg ?? '').trim().slice(0, 80),
    writeConfirm: Boolean(input.writeConfirm),
    routeNote: String(input.routeNote ?? '').trim().slice(0, 500),
    source: input.source ?? 'manual',
    taskKey: String(input.taskKey ?? '').trim().slice(0, 120),
    version: 1,
    updatedAt: Date.now(),
    changelog: [],
    skillPath: '',
    bodyHash: '',
    factsHash: '',
    facts: {},
    loadCount: 0,
    runCount: 0,
    successCount: 0,
    failCount: 0,
    consecutiveFailures: 0,
    builtin: false,
  }
  if (kind === 'capability' && entryDraft && !entry) {
    record.entryVerified = false
    record.runnable = false
  }
  return { status: 'ok', record }
}

export function capabilityRate(runCount: number, loadCount: number): number {
  return loadCount > 0 ? Math.round((runCount / loadCount) * 100) / 100 : 0
}
