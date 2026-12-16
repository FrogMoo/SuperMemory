/**
 * Unified capability (R50 / R52 / R54 / R55): public facade + lifecycle mutations.
 *
 * Subdomain layout under `src/capability/`:
 * - `records.ts`   — schema, naming, workspace/scope predicates, store CRUD
 * - `migration.ts` — lazy migration, doc move, version monotonicity, health reconcile
 * - `index-doc.ts` — pre-step compact index card & `sm_cap_doc` on-demand loader
 * - `executor.ts`  — execution engine, tool def, visibility gates, counters & health
 * - `proposals.ts` — pending knowledge proposals & high-confidence entry draft
 *
 * @module supermemory/capability
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type * as Tools from '@deepseek-ai/dsh-tools'
import { BUILTIN_CAPABILITIES } from './builtin-capabilities.ts'
import { loadHostModule } from './host.ts'
import type { ToolMemory } from './schema.ts'
import {
  archiveCapabilityDoc,
  archiveCapabilitySkill,
  bodyHashOf,
  parseSkillMarkdown,
  resolveCapabilityRoot,
  splitFactsBlock,
} from './skill-forge.ts'
import { workspaceKeyOf, type Store } from './store.ts'
import {
  capabilityToolDef,
  capabilityVisibleToCaller,
  capabilityWhenGate,
  disposeCapabilityTool,
  trackLiveCapability,
} from './capability/executor.ts'
import {
  migrateCapabilities,
  syncCapabilitySkill,
} from './capability/migration.ts'
import {
  CHANGELOG_MAX,
  buildCapabilityRecord,
  capabilityLogicalName,
  capabilityRows,
  capabilitySkillName,
  capabilityToolName,
  findCapabilityRow,
  isExecutable,
  readCapabilityRow,
  rowOfRecord,
  saveCapabilityRecord,
  type CapabilityInput,
  type CapabilityRecord,
  type CapabilityRow,
} from './capability/records.ts'

export type { CapabilityFacts } from './skill-forge.ts'

export {
  CAPABILITY_SCHEMA,
  CAPABILITY_PREFIX,
  capabilityToolName,
  capabilitySkillName,
  capabilityLogicalName,
  normalizeCapabilityRecord,
  legacyCapabilityRecord,
  readCapabilityRow,
  rowOfRecord,
  isExecutable,
  capabilityRows,
  capabilityRecordsOf,
  capabilityAppliesToWorkspace,
  scopeContains,
  findCapabilityRow,
  saveCapabilityRecord,
  isShellUnit,
  isValidCapabilityName,
  buildCapabilityRecord,
  capabilityRate,
  type CapabilityKind,
  type CapabilitySource,
  type CapabilityRecord,
  type CapabilityRow,
  type CapabilityInput,
} from './capability/records.ts'

export {
  retireShellUnits,
  migrateCapabilityDocs,
  versionRestoreLine,
  reconcileCapabilityVersions,
  reconcileCapabilityHealth,
  migrateCapabilities,
  syncCapabilitySkill,
  type CapabilityMigrationReport,
  type CapabilityDocMigrationReport,
  type VersionReconcileReport,
  type HealthReconcileResult,
} from './capability/migration.ts'

export {
  CAPABILITY_INDEX_MAX,
  CAPABILITY_INDEX_BUDGET,
  capabilityIndexRelevance,
  sortCapabilityIndexRows,
  capabilityIndexHint,
  capabilityIndexBadge,
  renderCapabilityIndex,
  capabilityWhenToUse,
  extractCapabilitySection,
  loadCapabilityDoc,
  capabilityBodyOf,
  type CapabilityIndexInput,
  type CapabilityDocLoad,
} from './capability/index-doc.ts'

export {
  liveCapabilityToolNames,
  liveCapabilityNames,
  trackLiveCapability,
  disposeCapabilityTool,
  callerCwdOf,
  capabilityExecEnv,
  runCapability,
  capabilityToolDescription,
  capabilityToolDef,
  capabilityVisibleToCaller,
  capabilityWhenGate,
  bumpCapabilityRun,
  bumpCapabilityLoad,
  capabilityHealthOf,
  type CapabilityRunResult,
  type CapabilityHealth,
} from './capability/executor.ts'

export {
  pendingProposalsOf,
  createProposal,
  acceptProposal,
  declineProposal,
  expireProposals,
  normalizeCommand,
  highConfidenceEntryDraft,
  type ProposalInput,
  type ProposalResult,
  type EntryDraftDecision,
} from './capability/proposals.ts'

interface ScopedCapabilityEntry {
  rowId: string
  toolName: string
  definition: unknown
  gate: (context: unknown) => boolean
}

interface ScopedCapabilityRegistryHost {
  entries: Map<string, ScopedCapabilityEntry>
  source: {
    get(name: string, scope?: unknown): unknown
    getAll(scope?: unknown): readonly unknown[]
  }
  includeDisposer?: () => void
  sync(): void
}

type IncludeCapableTools = {
  include?: (registry: { get(name: string, scope?: unknown): unknown; getAll(scope?: unknown): readonly unknown[] }) => () => void
  register?: (def: unknown, options?: { when?: (context: unknown) => boolean }) => () => void
}

// Host shared per OWNERSHIP CONTEXT, never per `ctx.tools` read: Cordis 4.x
// returns a fresh traceable Proxy on every property access (`ctx.tools !== ctx.tools`),
// so a WeakMap keyed by that proxy misses every time and leaves one include layer
// per registration. The plugin context object is stable for the lifetime of the
// plugin instance and changes on reload, which is exactly the lifetime of the host.
const scopedCapabilityHosts = new WeakMap<object, ScopedCapabilityRegistryHost>()

function getScopedCapabilityHost(
  owner: object | undefined,
  toolsService: IncludeCapableTools & object,
): ScopedCapabilityRegistryHost {
  if (!owner) return buildScopedCapabilityHost(toolsService)
  const existing = scopedCapabilityHosts.get(owner)
  if (existing) return existing
  const host = buildScopedCapabilityHost(toolsService)
  scopedCapabilityHosts.set(owner, host)
  return host
}

function buildScopedCapabilityHost(toolsService: IncludeCapableTools & object): ScopedCapabilityRegistryHost {
  const entries = new Map<string, ScopedCapabilityEntry>()
  const visibleFor = (scope: unknown): ScopedCapabilityEntry[] => {
    const out: ScopedCapabilityEntry[] = []
    const seenNames = new Set<string>()
    for (const item of entries.values()) {
      if (scope !== undefined && !item.gate({ agent: scope })) continue
      if (seenNames.has(item.toolName)) continue
      seenNames.add(item.toolName)
      out.push(item)
    }
    return out
  }
  const source = {
    get(name: string, scope?: unknown): unknown {
      for (const item of entries.values()) {
        if (item.toolName !== name) continue
        if (scope !== undefined && !item.gate({ agent: scope })) continue
        return item.definition
      }
      return undefined
    },
    getAll(scope?: unknown): readonly unknown[] {
      return visibleFor(scope).map((item) => item.definition)
    },
  }
  const host: ScopedCapabilityRegistryHost = {
    entries,
    source,
    sync() {
      if (host.includeDisposer) {
        try { host.includeDisposer() } catch { /* already disposed */ }
        host.includeDisposer = undefined
      }
      if (entries.size > 0 && typeof toolsService.include === 'function') {
        host.includeDisposer = toolsService.include(source)
      }
    },
  }
  return host
}

/** Register one capability tool; returns its disposer. Replaces a previous handle. */
export async function registerCapabilityTool(ctx: Context, store: Store, entry: CapabilityRow, workspaceKey?: string): Promise<() => void> {
  const toolName = capabilityToolName(entry.record.name)
  const effectiveWs = workspaceKey ?? entry.row.workspaceKey
  disposeCapabilityTool(toolName, entry.id)
  const tools = await loadHostModule('@deepseek-ai/dsh-tools') as typeof Tools
  const workspaceGate = capabilityWhenGate(entry.record, effectiveWs)
  // R55: two independent conditions — the existing workspace/scope rule, and
  // the role rule that hides the execution face from hub steps.
  const gate = (context: unknown): boolean => capabilityVisibleToCaller(store, context) && workspaceGate(context)
  const definition = tools.defineTool(capabilityToolDef(store, entry.record, entry.id, effectiveWs) as never)
  const toolsService = (ctx as unknown as { tools?: IncludeCapableTools }).tools
  // DSH 0.3.x removed `{ when }` on `tools.register()` and introduced composable
  // scoped registries via `tools.include({ get, getAll })`. Mount capabilities
  // through a per-host scoped ToolSource so each Agent only sees capabilities
  // belonging to its own workspace (and hubs never see `sm_cap_*`).
  if (toolsService && typeof toolsService.include === 'function') {
    const host = getScopedCapabilityHost(ctx as unknown as object, toolsService)
    host.entries.set(entry.id, { rowId: entry.id, toolName, definition, gate })
    host.sync()
    const disposer = () => {
      if (host.entries.delete(entry.id)) host.sync()
    }
    trackLiveCapability(toolName, disposer, entry.id)
    return disposer
  }
  // DSH 0.2.x fallback (and legacy test mocks): `register(def, { when })`.
  // The host allows exactly one global registration per tool name, so release a
  // previous handle for this name (or a legacy name-tracked one) before the new
  // registration, then track the new handle BY ROW so disable/delete/edit can
  // release exactly this row's registration.
  disposeCapabilityTool(toolName)
  // 0.3 declares `register(definition)` with one argument; this branch only
  // runs on 0.2.x or legacy mocks, so the 2-arg call is made through a local
  // structural view (compiles against both host type baselines).
  const legacyTools = ctx.tools as unknown as {
    register(def: unknown, options?: { when?: (context: unknown) => boolean }): () => void
  }
  const disposer = legacyTools.register(definition, { when: gate })
  trackLiveCapability(toolName, disposer, entry.id)
  return disposer
}

export interface CapabilityDeps {
  register: (ctx: Context, store: Store, entry: CapabilityRow, workspaceKey?: string) => Promise<() => void>
}

export function defaultCapabilityDeps(): CapabilityDeps {
  return { register: registerCapabilityTool }
}

async function ensureSkillFor(store: Store, entry: CapabilityRow, workspaceKey: string | undefined, options: { draftBody?: string; changelog?: string } = {}): Promise<CapabilityRow> {
  if (!workspaceKey || workspaceKey === 'unknown' || !isAbsolute(workspaceKey) || !existsSync(workspaceKey)) return entry
  let root: string
  try { root = resolveCapabilityRoot(workspaceKey).root } catch { return entry }
  try { await syncCapabilitySkill(store, entry, root, options) } catch { /* knowledge face is best-effort */ }
  return readCapabilityRow(store.toolMemory.get(entry.id), entry.id) ?? entry
}

async function registerIfExecutable(ctx: Context | undefined, store: Store, entry: CapabilityRow, workspaceKey: string | undefined, deps?: CapabilityDeps): Promise<void> {
  if (!ctx) return
  if (!isExecutable(entry.record)) {
    disposeCapabilityTool(capabilityToolName(entry.record.name), entry.id)
    return
  }
  const toolsService = (ctx as unknown as { tools?: { register?: unknown; include?: unknown } }).tools
  const hasRegistry = typeof toolsService?.include === 'function' || typeof toolsService?.register === 'function'
  if (!hasRegistry) return
  try {
    const seam = deps ?? defaultCapabilityDeps()
    await seam.register(ctx, store, entry, workspaceKey)
  } catch { /* a host without a registry keeps the durable row */ }
}

/** Register one capability (manual path and builtin seed). */
export async function registerCapability(
  ctx: Context | undefined,
  store: Store,
  input: CapabilityInput,
  workspaceKey?: string,
  deps?: CapabilityDeps,
): Promise<{ status: 'ok' | 'error'; message: string; id?: string; name?: string; tool?: string }> {
  const built = buildCapabilityRecord(input)
  if (built.status === 'error') return { status: 'error', message: built.message }
  const record = built.record
  const own = workspaceKey ?? (record.scope ? workspaceKeyOf(record.scope) : undefined)
  const existing = findCapabilityRow(store, { name: record.name, ...(own ? { workspaceKey: own } : {}) })
  let id: string
  let next: CapabilityRecord
  if (existing) {
    const changeLine = String(input.changelog ?? '').trim().slice(0, 200)
      || ('更新能力定义（入口 ' + (record.entry || '无') + (record.doc ? '，文档 ' + record.doc : '') + '）')
    next = {
      ...record,
      loadCount: existing.record.loadCount,
      runCount: existing.record.runCount,
      successCount: existing.record.successCount,
      failCount: existing.record.failCount,
      consecutiveFailures: existing.record.consecutiveFailures,
      ...(existing.record.lastUsedAt !== undefined ? { lastUsedAt: existing.record.lastUsedAt } : {}),
      ...(existing.record.lastStatus ? { lastStatus: existing.record.lastStatus } : {}),
      ...(existing.record.lastDryRun !== undefined ? { lastDryRun: existing.record.lastDryRun } : {}),
      ...(existing.record.lastExitCode !== undefined ? { lastExitCode: existing.record.lastExitCode } : {}),
      ...(existing.record.lastSummary ? { lastSummary: existing.record.lastSummary } : {}),
      version: existing.record.version + 1,
      updatedAt: Date.now(),
      changelog: [changeLine, ...existing.record.changelog].slice(0, CHANGELOG_MAX),
    }
    id = await saveCapabilityRecord(store, next, { id: existing.id, workspaceKey: own ?? existing.row.workspaceKey, createdAt: existing.row.createdAt })
  } else {
    next = {
      ...record,
      version: 1,
      updatedAt: Date.now(),
      changelog: [String(input.changelog ?? '').trim().slice(0, 200) || ('注册能力（入口 ' + (record.entry || '仅知识') + '）')],
    }
    id = await saveCapabilityRecord(store, next, { workspaceKey: own })
  }
  let entry = readCapabilityRow(store.toolMemory.get(id), id) as CapabilityRow
  entry = await ensureSkillFor(store, entry, own ?? entry.row.workspaceKey, { ...(input.body ? { draftBody: input.body } : {}), ...(input.changelog ? { changelog: input.changelog } : {}) })
  await registerIfExecutable(ctx, store, entry, own ?? entry.row.workspaceKey, deps)
  const toolName = capabilityToolName(entry.record.name)
  return {
    status: 'ok',
    id,
    name: entry.record.name,
    tool: entry.record.kind === 'capability' ? toolName : capabilitySkillName(entry.record.name),
    message: (existing ? '已更新能力 ' : '已注册能力 ') + entry.record.name
      + '（v' + entry.record.version + '，' + (entry.record.entry ? '入口 ' + entry.record.entry : '仅知识') + '；'
      + (entry.record.kind === 'capability' ? '执行面工具 ' + toolName : '无执行面') + '；知识面 ' + (entry.record.skillPath || '待生成') + '）。',
  }
}

/** Enable/disable BOTH faces of one capability. */
export async function setCapabilityEnabled(ctx: Context | undefined, store: Store, id: string, enabled: boolean): Promise<{ status: 'ok' | 'error'; message: string; name?: string }> {
  const entry = readCapabilityRow(store.toolMemory.get(id), id)
  if (!entry) return { status: 'error', message: '能力不存在。' }
  const next: CapabilityRecord = {
    ...entry.record,
    enabled,
    updatedAt: Date.now(),
    version: entry.record.version + 1,
    changelog: [(enabled ? '启用' : '停用') + '（知识面与执行面同时生效）', ...entry.record.changelog].slice(0, CHANGELOG_MAX),
  }
  const row: ToolMemory = rowOfRecord(next, entry.row.workspaceKey, entry.row.createdAt)
  row.status = enabled ? 'active' : 'retired'
  await store.toolMemory.update(id, () => row)
  if (next.skillPath) {
    try {
      const { writeFileSync } = await import('node:fs')
      const text = readFileSync(next.skillPath, 'utf8').replace(/disable-model-invocation: (true|false)/, 'disable-model-invocation: ' + String(!enabled))
      writeFileSync(next.skillPath, text, 'utf8')
    } catch { /* file edit is best-effort; row status is authoritative */ }
  }
  const updated = readCapabilityRow(store.toolMemory.get(id), id) ?? entry
  if (enabled) await registerIfExecutable(ctx, store, updated, entry.row.workspaceKey)
  else disposeCapabilityTool(capabilityToolName(entry.record.name), entry.id)
  return { status: 'ok', message: (enabled ? '已启用 ' : '已停用 ') + entry.record.name + '（知识面与执行面已同步）。', name: entry.record.name }
}

/** Human gate for an auto-drafted entry: draft becomes the verified entry. */
export async function enableCapabilityEntryDraft(ctx: Context | undefined, store: Store, id: string): Promise<{ status: 'ok' | 'error'; message: string; name?: string }> {
  const entry = readCapabilityRow(store.toolMemory.get(id), id)
  if (!entry) return { status: 'error', message: '能力不存在。' }
  if (!entry.record.entryDraft) return { status: 'error', message: '该能力没有待启用的入口草稿。' }
  const next: CapabilityRecord = {
    ...entry.record,
    kind: 'capability',
    entry: entry.record.entryDraft,
    entryDraft: '',
    entryVerified: true,
    runnable: true,
    version: entry.record.version + 1,
    updatedAt: Date.now(),
    changelog: ['人工启用执行：入口草稿已确认为入口命令（entryVerified=true）', ...entry.record.changelog].slice(0, CHANGELOG_MAX),
  }
  const row: ToolMemory = rowOfRecord(next, entry.row.workspaceKey, entry.row.createdAt)
  await store.toolMemory.update(id, () => row)
  let updated = readCapabilityRow(store.toolMemory.get(id), id) as CapabilityRow
  updated = await ensureSkillFor(store, updated, entry.row.workspaceKey, { changelog: '人工启用执行（入口草稿已验证）' })
  await registerIfExecutable(ctx, store, updated, entry.row.workspaceKey)
  return { status: 'ok', message: '已启用执行：' + updated.record.name + ' → ' + updated.record.entry + '。', name: updated.record.name }
}

/** Edit one capability definition (panel / memory_toolize). */
export async function editCapability(
  ctx: Context | undefined,
  store: Store,
  id: string,
  patch: {
    title?: string
    tags?: string[]
    description?: string
    entry?: string
    doc?: string
    scope?: string
    runnable?: boolean
    dryRunArg?: string
    writeConfirm?: boolean
    routeNote?: string
    status?: string
    enabled?: boolean
    body?: string
    changelog?: string
  },
): Promise<{ status: 'ok' | 'error'; message: string; id?: string }> {
  const entry = readCapabilityRow(store.toolMemory.get(id), id)
  if (!entry) return { status: 'error', message: '能力不存在。' }
  const record: CapabilityRecord = { ...entry.record }
  if (patch.title !== undefined) record.title = String(patch.title).slice(0, 80)
  if (patch.tags !== undefined) record.tags = patch.tags.map((tag) => String(tag)).slice(0, 8)
  if (patch.description !== undefined) record.description = String(patch.description).slice(0, 500)
  if (patch.entry !== undefined) {
    record.entry = String(patch.entry).slice(0, 300)
    if (record.entry) { record.entryVerified = true; record.kind = 'capability' }
    record.runnable = Boolean(record.entry)
  }
  if (patch.doc !== undefined) record.doc = String(patch.doc).slice(0, 300)
  if (patch.scope !== undefined) record.scope = String(patch.scope).slice(0, 300)
  if (patch.runnable !== undefined) record.runnable = Boolean(patch.runnable) && Boolean(record.entry)
  if (patch.dryRunArg !== undefined) record.dryRunArg = String(patch.dryRunArg).slice(0, 80)
  if (patch.writeConfirm !== undefined) record.writeConfirm = Boolean(patch.writeConfirm)
  if (patch.routeNote !== undefined) record.routeNote = String(patch.routeNote).slice(0, 500)
  if (patch.status !== undefined && patch.status !== 'active' && patch.status !== 'retired') {
    return { status: 'error', message: 'status 仅支持 active / retired。' }
  }
  if (patch.enabled !== undefined) record.enabled = Boolean(patch.enabled)
  if (patch.status !== undefined) record.enabled = patch.status === 'active'
  record.version = record.version + 1
  record.updatedAt = Date.now()
  record.changelog = [String(patch.changelog ?? '').trim().slice(0, 200) || '更新能力定义', ...record.changelog].slice(0, CHANGELOG_MAX)
  const row = rowOfRecord(record, entry.row.workspaceKey, entry.row.createdAt)
  await store.toolMemory.update(id, () => row)
  let updated = readCapabilityRow(store.toolMemory.get(id), id) as CapabilityRow
  updated = await ensureSkillFor(store, updated, entry.row.workspaceKey, { ...(patch.changelog ? { changelog: patch.changelog } : {}), ...(patch.body ? { draftBody: patch.body } : {}) })
  if (updated.record.enabled === false || !isExecutable(updated.record)) disposeCapabilityTool(capabilityToolName(updated.record.name), updated.id)
  else await registerIfExecutable(ctx, store, updated, entry.row.workspaceKey)
  return { status: 'ok', message: '已更新能力 ' + updated.record.name + '（v' + updated.record.version + '）。', id }
}

/** Edit the human prose of one capability's knowledge face (facts block preserved). */
export async function updateCapabilitySkillBody(store: Store, id: string, body: string): Promise<{ status: 'ok' | 'error'; message: string }> {
  const entry = readCapabilityRow(store.toolMemory.get(id), id)
  if (!entry) return { status: 'error', message: '能力不存在。' }
  if (!entry.record.skillPath) return { status: 'error', message: '该能力还没有知识面文件。' }
  try {
    const { writeFileSync } = await import('node:fs')
    const text = readFileSync(entry.record.skillPath, 'utf8')
    const parsed = parseSkillMarkdown(text, capabilitySkillName(entry.record.name))
    if (!parsed) return { status: 'error', message: '知识面文件解析失败，未修改。' }
    const endOfFrontmatter = text.indexOf(parsed.body)
    const frontmatter = endOfFrontmatter >= 0 ? text.slice(0, endOfFrontmatter) : ''
    const split = splitFactsBlock(parsed.body)
    const nextBody = (String(body).trim() + (split.hasBlock ? '\n\n' + split.facts : '')).trim()
    writeFileSync(entry.record.skillPath, frontmatter + nextBody + '\n', 'utf8')
    const next: CapabilityRecord = {
      ...entry.record,
      bodyHash: bodyHashOf(nextBody),
      version: entry.record.version + 1,
      updatedAt: Date.now(),
      changelog: ['人工编辑知识面正文（事实块保留）', ...entry.record.changelog].slice(0, CHANGELOG_MAX),
    }
    await saveCapabilityRecord(store, next, { id, workspaceKey: entry.row.workspaceKey, createdAt: entry.row.createdAt })
    return { status: 'ok', message: '正文已保存（事实块保留）。' }
  } catch (error) {
    return { status: 'error', message: '保存正文失败：' + String(error).slice(0, 160) }
  }
}

/** Delete one capability: archive its knowledge file (never hard-delete), unregister, drop row. */
export async function deleteCapability(ctx: Context | undefined, store: Store, id: string): Promise<{ status: 'ok' | 'error'; message: string; archivePath?: string }> {
  const entry = readCapabilityRow(store.toolMemory.get(id), id)
  if (!entry) return { status: 'error', message: '能力不存在。' }
  disposeCapabilityTool(capabilityToolName(entry.record.name), entry.id)
  let archivePath: string | undefined
  if (entry.record.skillPath) {
    if (/\.md$/i.test(entry.record.skillPath)) {
      const archived = await archiveCapabilityDoc(dirname(entry.record.skillPath), entry.record.name, { reason: '能力删除：知识面归档' })
      archivePath = archived?.archivePath
    } else {
      const root = dirname(dirname(entry.record.skillPath))
      const archived = await archiveCapabilitySkill(root, capabilitySkillName(entry.record.name), { reason: '能力删除：知识面归档' })
      archivePath = archived?.archivePath
    }
  }
  await store.toolMemory.delete(id)
  return { status: 'ok', message: '已删除能力 ' + entry.record.name + (archivePath ? '（知识面已归档到 ' + archivePath + '，可回滚）' : '') + '。', ...(archivePath ? { archivePath } : {}) }
}

export interface BuiltinMergeReport {
  seeded: string[]
  upgraded: string[]
  current: string[]
  localNewer: string[]
  changed: CapabilityRow[]
}

export async function mergeBuiltinCapabilities(store: Store, _options: { logger?: { info: (msg: string) => void } } = {}): Promise<BuiltinMergeReport> {
  const report: BuiltinMergeReport = { seeded: [], upgraded: [], current: [], localNewer: [], changed: [] }
  for (const builtin of BUILTIN_CAPABILITIES) {
    const target = capabilityLogicalName(builtin.name)
    const existing = capabilityRows(store).find((entry) => entry.record.name === target)
    if (!existing) {
      const { changelog: builtinChangelog, ...builtinBase } = builtin
      const built = buildCapabilityRecord({ ...builtinBase, source: 'builtin', ...(builtinChangelog?.[0] ? { changelog: builtinChangelog[0] } : {}) })
      if (built.status === 'error') continue
      built.record.version = builtin.version
      built.record.changelog = [...(builtin.changelog ?? [])]
      built.record.builtin = true
      built.record.builtinVersion = builtin.version
      built.record.entryVerified = true
      built.record.source = 'builtin'
      const id = await saveCapabilityRecord(store, built.record, { workspaceKey: builtin.scope ? workspaceKeyOf(builtin.scope) : undefined })
      const entry = readCapabilityRow(store.toolMemory.get(id), id) as CapabilityRow
      const synced = await ensureSkillFor(store, entry, entry.row.workspaceKey, { changelog: '内置能力播种：生成知识面' })
      report.seeded.push(synced.record.name)
      report.changed.push(synced)
      continue
    }
    const builtinSeen = existing.record.builtinVersion
    const definitionOlder = existing.record.version < builtin.version
      || (builtinSeen !== undefined && builtinSeen < builtin.version)
    if (!definitionOlder) {
      if (builtinSeen === undefined && existing.record.version > builtin.version) report.localNewer.push(existing.record.name)
      else report.current.push(existing.record.name)
      continue
    }
    const { changelog: upgradeChangelog, ...upgradeBase } = builtin
    const built = buildCapabilityRecord({ ...upgradeBase, source: 'builtin', ...(upgradeChangelog?.[0] ? { changelog: upgradeChangelog[0] } : {}) })
    if (built.status === 'error') continue
    const next: CapabilityRecord = {
      ...existing.record,
      ...built.record,
      loadCount: existing.record.loadCount,
      runCount: existing.record.runCount,
      successCount: existing.record.successCount,
      failCount: existing.record.failCount,
      consecutiveFailures: existing.record.consecutiveFailures,
      ...(existing.record.lastUsedAt !== undefined ? { lastUsedAt: existing.record.lastUsedAt } : {}),
      ...(existing.record.lastStatus ? { lastStatus: existing.record.lastStatus } : {}),
      version: Math.max(existing.record.version, builtin.version),
      updatedAt: Date.now(),
      changelog: [...(builtin.changelog ?? []), ...existing.record.changelog].slice(0, CHANGELOG_MAX),
      builtin: true,
      builtinVersion: builtin.version,
      entryVerified: true,
    }
    const previousScopeKey = existing.record.scope ? workspaceKeyOf(existing.record.scope) : undefined
    const nextScopeKey = next.scope ? workspaceKeyOf(next.scope) : undefined
    const inherited = Boolean(existing.row.workspaceKey && previousScopeKey && existing.row.workspaceKey === previousScopeKey)
    const workspaceKey = inherited && nextScopeKey ? nextScopeKey : existing.row.workspaceKey
    await saveCapabilityRecord(store, next, { id: existing.id, workspaceKey, createdAt: existing.row.createdAt })
    const updated = readCapabilityRow(store.toolMemory.get(existing.id), existing.id) as CapabilityRow
    const synced = await ensureSkillFor(store, updated, workspaceKey, { changelog: '内置能力升级：刷新知识面事实块' })
    report.upgraded.push(synced.record.name)
    report.changed.push(synced)
  }
  return report
}

/** Boot/refresh rebuild: migrate, merge builtins, register every executable face. */
export async function rebuildCapabilities(
  ctx: Context,
  store: Store,
  deps?: {
    register?: (ctx: Context, store: Store, entry: CapabilityRow, workspaceKey?: string) => Promise<() => void>
    logger?: { info: (msg: string) => void; warn?: (msg: string) => void }
  },
): Promise<number> {
  try {
    const migration = await migrateCapabilities(store, { ...(deps?.logger ? { logger: deps.logger } : {}) })
    if (migration.changed) deps?.logger?.info('supermemory: capability migration — caps ' + migration.migratedCapabilities + ', knowledge ' + migration.migratedKnowledge + ', retired sequences ' + migration.retiredComposites + ', linked skills ' + migration.linkedSkills + ', archived shells ' + migration.archivedShells + ', retired shell units ' + migration.retiredShellUnits + ', deduped knowledge ' + migration.dedupedKnowledge)
  } catch (error) {
    deps?.logger?.warn?.('supermemory: capability migration failed: ' + String(error).slice(0, 160))
  }
  try {
    const merged = await mergeBuiltinCapabilities(store, { ...(deps?.logger ? { logger: deps.logger } : {}) })
    if (merged.seeded.length > 0 || merged.upgraded.length > 0) {
      deps?.logger?.info('supermemory: builtin capabilities — seeded ' + merged.seeded.join(',') + '; upgraded ' + merged.upgraded.join(','))
    }
  } catch { /* merge failure never blocks boot */ }
  const seam = deps?.register ?? registerCapabilityTool
  let registered = 0
  for (const entry of capabilityRows(store)) {
    if (!isExecutable(entry.record)) { disposeCapabilityTool(capabilityToolName(entry.record.name), entry.id); continue }
    try {
      await seam(ctx, store, entry, entry.row.workspaceKey)
      registered += 1
    } catch { /* a broken definition is skipped, never blocks boot */ }
  }
  return registered
}
