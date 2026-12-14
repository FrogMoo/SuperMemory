/**
 * Capability execution engine, live tool handle registry, visibility gates,
 * run/load counters, and health snapshot projection.
 * @module supermemory/capability/executor
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { BUILTIN_CAPABILITIES } from '../builtin-capabilities.ts'
import { resolveRole } from '../role.ts'
import { CAPABILITY_ROUTING_RULES } from '../route.ts'
import { workspaceKeyOf, type Store } from '../store.ts'
import { reconcileCapabilityHealth } from './migration.ts'
import {
  capabilityAppliesToWorkspace,
  capabilityLogicalName,
  capabilityRows,
  capabilitySkillName,
  capabilityToolName,
  isExecutable,
  readCapabilityRow,
  saveCapabilityRecord,
  scopeContains,
  type CapabilityRecord,
} from './records.ts'

/** Live registrations of the execution face (tool name / row id -> disposer). */
const liveCapabilities = new Map<string, () => void>()
const liveCapabilitiesByRow = new Map<string, { toolName: string; dispose: () => void }>()
export const liveCapabilityToolNames = new Set<string>()

function syncLiveCapabilityNames(): void {
  liveCapabilityToolNames.clear()
  for (const toolName of liveCapabilities.keys()) liveCapabilityToolNames.add(toolName)
  for (const entry of liveCapabilitiesByRow.values()) liveCapabilityToolNames.add(entry.toolName)
}

export function liveCapabilityNames(): string[] {
  return [...liveCapabilityToolNames]
}

export function trackLiveCapability(toolName: string, disposer: () => void, rowId?: string): void {
  if (rowId) {
    liveCapabilitiesByRow.set(rowId, { toolName, dispose: disposer })
  } else {
    liveCapabilities.set(toolName, disposer)
  }
  syncLiveCapabilityNames()
}

export function disposeCapabilityTool(toolName: string, rowId?: string): void {
  if (rowId) {
    const entry = liveCapabilitiesByRow.get(rowId)
    if (entry) {
      try { entry.dispose() } catch { /* already gone */ }
      liveCapabilitiesByRow.delete(rowId)
      syncLiveCapabilityNames()
      return
    }
    // DSH 0.2.x registers ONE global tool per name and this module historically
    // tracked that handle by tool name only, so a rowId-scoped dispose (disable/
    // delete/edit/rebuild) used to miss the handle and leave `sm_cap_*` visible
    // after the capability was stopped. A rowId miss must therefore fall back to
    // that row's own tool name — and ONLY the name layer: other rows tracked by
    // row id (DSH 0.3.x scoped sources) stay untouched.
    const fallback = liveCapabilities.get(toolName)
    if (fallback) {
      try { fallback() } catch { /* already gone */ }
      liveCapabilities.delete(toolName)
    }
    syncLiveCapabilityNames()
    return
  }
  const dispose = liveCapabilities.get(toolName)
  if (dispose) { try { dispose() } catch { /* already gone */ } }
  liveCapabilities.delete(toolName)
  for (const [id, entry] of [...liveCapabilitiesByRow.entries()]) {
    if (entry.toolName !== toolName) continue
    try { entry.dispose() } catch { /* already gone */ }
    liveCapabilitiesByRow.delete(id)
  }
  syncLiveCapabilityNames()
}

/** One capability execution result (tool output and the webui endpoint share it). */
export interface CapabilityRunResult {
  status: 'completed' | 'failed' | 'needs-confirm'
  exitCode?: number
  stdout: string
  stderr: string
  durationMs: number
  dryRun: boolean
  command: string
  summary: string
}

const OUTPUT_CLIP = 8000
const TIMEOUT_MS = 120000
const PATH_SEP = process.platform === 'win32' ? ';' : ':'

function clipOutput(text: string): string {
  return text.length > OUTPUT_CLIP ? text.slice(0, OUTPUT_CLIP) + '\n…（输出过长已截断，原 ' + text.length + ' 字符）' : text
}

/** PATH fallback so node/pnpm resolve even when the host inherited a stripped PATH. */
export function capabilityExecEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base }
  const variants = Object.keys(env).filter((name) => name.toLowerCase() === 'path')
  const key = variants[0] ?? 'PATH'
  for (const variant of variants.slice(1)) delete env[variant]
  const parts = String(env[key] ?? '').split(PATH_SEP).map((part) => part.trim()).filter(Boolean)
  const seen = new Set(parts.map((part) => (process.platform === 'win32' ? part.toLowerCase() : part)))
  const candidates: string[] = []
  const add = (dir: string | undefined): void => { if (dir && isAbsolute(dir)) candidates.push(dir) }
  add(dirname(process.execPath))
  add(env.PNPM_HOME)
  if (process.platform === 'win32') {
    if (env.APPDATA) add(join(env.APPDATA, 'npm'))
    if (env.LOCALAPPDATA) add(join(env.LOCALAPPDATA, 'pnpm'))
    if (env.ProgramFiles) add(join(env.ProgramFiles, 'nodejs'))
    if (env['ProgramFiles(x86)']) add(join(env['ProgramFiles(x86)'], 'nodejs'))
  }
  for (const dir of candidates) {
    const dedupe = process.platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(dedupe) || !existsSync(dir)) continue
    seen.add(dedupe)
    parts.push(dir)
  }
  env[key] = parts.join(PATH_SEP)
  return env
}

/** Execute one capability entry inside its scope (default dry-run; writeConfirm gate). */
export function runCapability(record: CapabilityRecord, options: { dryRun?: boolean; confirm?: boolean } = {}): CapabilityRunResult {
  if (record.kind !== 'capability' || !record.entry) {
    return { status: 'failed', stdout: '', stderr: '', durationMs: 0, dryRun: Boolean(options.dryRun), command: '', summary: '不是可执行的能力（缺少入口命令）。' }
  }
  if (record.runnable === false || record.enabled === false) {
    return { status: 'failed', stdout: '', stderr: '', durationMs: 0, dryRun: Boolean(options.dryRun), command: record.entry, summary: '该能力未开放执行（runnable/enabled=false）。' }
  }
  const dryRun = options.dryRun !== undefined ? Boolean(options.dryRun) : (options.confirm === true ? false : Boolean(record.dryRunArg))
  const command = dryRun && record.dryRunArg ? record.entry + ' ' + record.dryRunArg : record.entry
  if (dryRun && record.writeConfirm && !record.dryRunArg) {
    return { status: 'failed', stdout: '', stderr: '', durationMs: 0, dryRun, command, summary: '该能力标记了写操作确认但未定义预演参数，无法预演；确认执行请显式传 confirm=true。' }
  }
  if (!dryRun && record.writeConfirm && options.confirm !== true) {
    return { status: 'needs-confirm', stdout: '', stderr: '', durationMs: 0, dryRun, command, summary: '该能力真实执行可能写远端/改状态：确认执行请显式传 confirm=true；只要预演可保持缺省。' }
  }
  const started = Date.now()
  const child = spawnSync(command, {
    shell: true,
    cwd: record.scope && record.scope.trim() ? record.scope : process.cwd(),
    encoding: 'utf8',
    timeout: TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    env: capabilityExecEnv(),
  })
  const durationMs = Date.now() - started
  const exitCode = typeof child.status === 'number' ? child.status : undefined
  const failed = Boolean(child.error) || exitCode === undefined
  return {
    status: failed ? 'failed' : (exitCode === 0 ? 'completed' : 'failed'),
    exitCode,
    stdout: clipOutput(String(child.stdout ?? '')),
    stderr: clipOutput(String(child.stderr ?? '')),
    durationMs,
    dryRun,
    command,
    summary: command + ' → ' + (child.error ? '启动失败：' + String(child.error).slice(0, 120) : 'exit ' + exitCode) + '（' + (dryRun ? '预演' : '实跑') + '，' + durationMs + 'ms）',
  }
}

/** Model-visible description of one capability (routing note + semantics + rules). */
export function capabilityToolDescription(record: CapabilityRecord): string {
  const semantics = '（能力：在适用范围 ' + (record.scope || '当前目录') + ' 内执行入口命令 ' + record.entry + ' 的固定入口；'
    + (record.dryRunArg ? '默认追加预演参数 ' + record.dryRunArg + '（只读不改）；' : '')
    + (record.writeConfirm ? '真实执行可能写远端/改状态：confirm=true 表示确认真实执行；' : '')
    + (record.doc ? '详细流程见 ' + record.doc + '；' : '')
    + '返回 exitCode/stdout/stderr/durationMs。）'
  return record.description + (record.routeNote ? '。' + record.routeNote : '') + semantics + '\n' + CAPABILITY_ROUTING_RULES
}

export function callerCwdOf(agent: unknown): string | undefined {
  const record = agent as {
    cwd?: unknown
    session?: { cwd?: unknown; header?: { cwd?: unknown } }
  } | undefined
  const candidates = [record?.session?.header?.cwd, record?.session?.cwd, record?.cwd]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate
  }
  return undefined
}

function callerCwd(exec: { agent?: unknown }): string | undefined {
  return callerCwdOf(exec.agent)
}

/** The single model-visible tool of one capability (fixed entry, dry_run/confirm only). */
export function capabilityToolDef(store: Store, record: CapabilityRecord, rowId: string, workspaceKey?: string) {
  return {
    name: capabilityToolName(record.name),
    description: capabilityToolDescription(record),
    parameters: {
      dry_run: { type: 'boolean', description: 'true=强制预演；缺省时若能力定义了预演参数则自动预演' },
      confirm: { type: 'boolean', description: '真实执行写操作能力（writeConfirm）时的二次确认，必须为 true' },
    } as never,
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['completed', 'failed', 'needs-confirm'], required: true },
          exitCode: { type: 'integer' },
          stdout: { type: 'string' },
          stderr: { type: 'string' },
          durationMs: { type: 'integer' },
          dryRun: { type: 'boolean' },
          command: { type: 'string' },
          summary: { type: 'string', required: true },
        },
        additionalProperties: false,
      },
      render: (_args: unknown, value: unknown) => {
        const v = value as { status?: string; summary?: string }
        return [{ type: 'text', text: (v.status === 'needs-confirm' ? '需要确认：' : '') + String(v.summary ?? '') }]
      },
    },
    async execute(args: Record<string, unknown>, exec: { signal: AbortSignal; agent?: unknown; toolSet?: unknown }) {
      const parsed = readCapabilityRow(store.toolMemory.get(rowId), rowId)
      if (!parsed || !isExecutable(parsed.record)) {
        return { status: 'failed' as const, stdout: '', stderr: '', durationMs: 0, dryRun: false, command: '', summary: '能力不存在或已停用。' }
      }
      const recordNow = parsed.record
      const effectiveWs = (parsed.row.workspaceKey && parsed.row.workspaceKey !== 'unknown'
        ? parsed.row.workspaceKey
        : undefined) ?? (workspaceKey && workspaceKey !== 'unknown' ? workspaceKey : undefined)
      const hasBoundWorkspace = Boolean(effectiveWs || (recordNow.scope && recordNow.scope.trim()))
      const cwd = callerCwd(exec)
      if (exec.agent && !cwd && hasBoundWorkspace) {
        return { status: 'failed' as const, stdout: '', stderr: '', durationMs: 0, dryRun: false, command: recordNow.entry, summary: '无法确定当前会话工作区，拒绝执行工作区限定能力（工作区隔离）。' }
      }
      if (cwd && recordNow.scope && !scopeContains(recordNow.scope, cwd)) {
        return { status: 'failed' as const, stdout: '', stderr: '', durationMs: 0, dryRun: false, command: recordNow.entry, summary: '当前目录不在能力适用范围 ' + recordNow.scope + ' 内：不执行（scope 外拒绝）。' }
      }
      if (cwd && hasBoundWorkspace && !capabilityAppliesToWorkspace(recordNow, workspaceKeyOf(cwd), effectiveWs)) {
        return { status: 'failed' as const, stdout: '', stderr: '', durationMs: 0, dryRun: false, command: recordNow.entry, summary: '该能力适用于其他工作区：不执行（工作区隔离）。' }
      }
      const result = runCapability(recordNow, {
        ...(typeof args.dry_run === 'boolean' ? { dryRun: args.dry_run } : {}),
        ...(typeof args.dryRun === 'boolean' ? { dryRun: args.dryRun } : {}),
        ...(typeof args.confirm === 'boolean' ? { confirm: args.confirm } : {}),
      })
      if (result.status !== 'needs-confirm') await bumpCapabilityRun(store, rowId, result)
      if (result.status === 'failed') {
        const latest = readCapabilityRow(store.toolMemory.get(rowId), rowId)
        const failures = latest?.record.consecutiveFailures ?? 0
        if (failures >= 2) {
          return { ...result, summary: result.summary + '\n连续失败 ' + failures + ' 次：请更新本能力的事实块/文档（version+1、changelog 记录原因），不要绕过闸门。' }
        }
      }
      return result
    },
  }
}

/** R55: a hub never SEES the execution surface (`sm_cap_*`) in its tool list. */
export function capabilityVisibleToCaller(store: Store, context: unknown): boolean {
  const agent = (context as { agent?: unknown } | undefined)?.agent
  if (!agent) return true
  try {
    return resolveRole(store, agent).role !== 'hub'
  } catch {
    return true
  }
}

/** Registration-side visibility gate (same semantics as execute). */
export function capabilityWhenGate(record: Pick<CapabilityRecord, 'scope'>, rowWorkspaceKey: string | undefined): (context: unknown) => boolean {
  return (context: unknown): boolean => {
    try {
      const agent = (context as { agent?: unknown } | undefined)?.agent
      if (!agent) return true
      const cwd = callerCwdOf(agent)
      const effectiveWs = rowWorkspaceKey && rowWorkspaceKey !== 'unknown' ? rowWorkspaceKey : undefined
      const hasBoundWorkspace = Boolean(effectiveWs || (record.scope && record.scope.trim()))
      if (!cwd) return !hasBoundWorkspace
      if (record.scope && !scopeContains(record.scope, cwd)) return false
      return capabilityAppliesToWorkspace(record, workspaceKeyOf(cwd), effectiveWs)
    } catch {
      return false
    }
  }
}

/** Record one actual execution (needs-confirm does not count). */
export async function bumpCapabilityRun(store: Store, id: string, result: CapabilityRunResult): Promise<void> {
  const parsed = readCapabilityRow(store.toolMemory.get(id), id)
  if (!parsed) return
  const record = parsed.record
  const succeeded = result.status === 'completed'
  const next: CapabilityRecord = {
    ...record,
    runCount: record.runCount + 1,
    successCount: succeeded ? record.successCount + 1 : record.successCount,
    failCount: succeeded ? record.failCount : record.failCount + 1,
    consecutiveFailures: succeeded ? 0 : record.consecutiveFailures + 1,
    lastUsedAt: Date.now(),
    lastStatus: succeeded ? 'completed' : 'failed',
    lastDryRun: result.dryRun,
    ...(typeof result.exitCode === 'number' ? { lastExitCode: result.exitCode } : {}),
    ...(result.summary ? { lastSummary: result.summary.slice(0, 200) } : {}),
  }
  try { await saveCapabilityRecord(store, next, { id, workspaceKey: parsed.row.workspaceKey, createdAt: parsed.row.createdAt }) } catch { /* counters are advisory */ }
}

/** Record one model-side skill load (knowledge face). */
export async function bumpCapabilityLoad(store: Store, callerWorkspaceKey: string | undefined, skillName: string): Promise<boolean> {
  for (const entry of capabilityRows(store)) {
    if (entry.record.kind === 'proposal') continue
    if (capabilitySkillName(entry.record.name) !== skillName) continue
    if (callerWorkspaceKey && entry.row.workspaceKey && callerWorkspaceKey !== entry.row.workspaceKey) continue
    const next: CapabilityRecord = { ...entry.record, loadCount: entry.record.loadCount + 1 }
    try {
      await saveCapabilityRecord(store, next, { id: entry.id, workspaceKey: entry.row.workspaceKey, createdAt: entry.row.createdAt })
      return true
    } catch { return false }
  }
  return false
}

/** One capability's maintenance snapshot. */
export interface CapabilityHealth {
  id: string
  name: string
  title?: string
  kind: 'capability' | 'knowledge'
  entry: string
  entryDraft?: string
  entryVerified: boolean
  doc?: string
  scope?: string
  status: string
  enabled: boolean
  live: boolean
  builtin: boolean
  builtinVersion?: number
  version: number
  loadCount: number
  runCount: number
  loadsToRuns: number
  successRate: number
  successCount: number
  failCount: number
  consecutiveFailures: number
  lastUsedAt?: number
  lastStatus?: 'completed' | 'failed'
  lastDryRun?: boolean
  lastSummary?: string
  skillPath?: string
  bodyHash?: string
  factsHash?: string
  docMissing: boolean
  scopeMissing: boolean
  notes: string[]
}

export function capabilityHealthOf(store: Store, workspaceKey?: string): CapabilityHealth[] {
  const out: CapabilityHealth[] = []
  for (const entry of capabilityRows(store, workspaceKey)) {
    if (entry.record.kind === 'proposal') continue
    const health = reconcileCapabilityHealth(entry.record)
    const record = health.record
    if (record.kind === 'proposal') continue
    const builtin = BUILTIN_CAPABILITIES.find((candidate) => capabilityLogicalName(candidate.name) === record.name)
    const scopeMissing = Boolean(record.scope && !existsSync(record.scope))
    const docMissing = Boolean(record.doc && record.scope && !scopeMissing && !existsSync(join(record.scope, record.doc)))
    const notes: string[] = []
    if (record.consecutiveFailures >= 2) notes.push('连续失败 ' + record.consecutiveFailures + ' 次：更新能力定义/事实块/文档（version+1、changelog 记录原因），不要绕过')
    if (record.runCount > 0 && record.successCount === 0 && record.failCount > 0) notes.push('从未成功执行过：入口命令或适用范围需要修订')
    if (scopeMissing) notes.push('适用范围目录不存在：' + record.scope)
    if (docMissing) notes.push('文档缺失：' + record.doc)
    if (record.runCount === 0 && record.loadCount === 0) notes.push('零使用/零加载：确认路由描述是否说清何时用它')
    if (record.loadCount > 0 && record.runCount === 0) notes.push('有加载无执行：检查知识面是否说清执行面入口')
    if (record.kind === 'capability' && !liveCapabilityToolNames.has(capabilityToolName(record.name))) notes.push('执行面未注册（重启或 refresh-builtin 后生效）')
    if (record.entryDraft && !record.entryVerified) notes.push('入口草稿未验证：人工在面板点「启用执行」后才会 runnable=true')
    if (health.changed) notes.push('历史统计已校正（R54：runCount=success+fail，lastStatus 与最近结果一致）')
    const builtinSeen = record.builtinVersion
    if (builtin && (builtinSeen !== undefined ? builtinSeen < builtin.version : record.version < builtin.version)) notes.push('现场版本旧于内置 v' + builtin.version + '：memory_toolize refresh-builtin 可升级')
    if (builtin && builtinSeen === undefined && record.version > builtin.version) notes.push('现场版本新于内置 v' + builtin.version + '（本地维护中）')
    const successRate = record.runCount > 0 ? record.successCount / record.runCount : 0
    const loadsToRuns = record.loadCount > 0 ? record.runCount / record.loadCount : 0
    out.push({
      id: entry.id,
      name: record.name,
      ...(record.title ? { title: record.title } : {}),
      kind: record.kind,
      entry: record.entry,
      ...(record.entryDraft ? { entryDraft: record.entryDraft } : {}),
      entryVerified: record.entryVerified,
      ...(record.doc ? { doc: record.doc } : {}),
      ...(record.scope ? { scope: record.scope } : {}),
      status: entry.row.status,
      enabled: record.enabled !== false,
      live: liveCapabilityToolNames.has(capabilityToolName(record.name)),
      builtin: Boolean(builtin),
      ...(builtin ? { builtinVersion: builtin.version } : {}),
      version: record.version,
      loadCount: record.loadCount,
      runCount: record.runCount,
      loadsToRuns,
      successRate,
      successCount: record.successCount,
      failCount: record.failCount,
      consecutiveFailures: record.consecutiveFailures,
      ...(record.lastUsedAt !== undefined ? { lastUsedAt: record.lastUsedAt } : {}),
      ...(record.lastStatus ? { lastStatus: record.lastStatus } : {}),
      ...(record.lastDryRun !== undefined ? { lastDryRun: record.lastDryRun } : {}),
      ...(record.lastSummary ? { lastSummary: record.lastSummary } : {}),
      ...(record.skillPath ? { skillPath: record.skillPath } : {}),
      ...(record.bodyHash ? { bodyHash: record.bodyHash } : {}),
      ...(record.factsHash ? { factsHash: record.factsHash } : {}),
      docMissing,
      scopeMissing,
      notes,
    })
  }
  return out
}
