/**
 * Panel capability, proposal, and skill RPC handlers.
 * @module supermemory/panel/capabilities
 */
import { readFileSync } from 'node:fs'
import {
  acceptProposal as acceptCapabilityProposal,
  bumpCapabilityRun,
  capabilityBodyOf,
  capabilityHealthOf,
  capabilityRows,
  capabilitySkillName,
  capabilityToolName,
  declineProposal as declineCapabilityProposal,
  deleteCapability,
  editCapability,
  isShellUnit,
  liveCapabilityToolNames,
  runCapability,
  setCapabilityEnabled,
  updateCapabilitySkillBody,
  type CapabilityRunResult,
} from '../capability.ts'
import type { SkillView } from '../skill-forge.ts'
import { workspaceKeyOf } from '../store.ts'
import type { MutationResult, PanelServiceDeps, ToolView } from './types.ts'

export function listTools(deps: PanelServiceDeps, cwd?: string): ToolView[] {
  const workspaceKey = cwd ? workspaceKeyOf(cwd) : undefined
  const health = new Map(capabilityHealthOf(deps.store, workspaceKey).map((row) => [row.id, row]))
  const rows: ToolView[] = []
  for (const entry of capabilityRows(deps.store, workspaceKey)) {
    const record = entry.record
    if (isShellUnit(record)) continue
    if (record.kind === 'proposal' && (record.proposalStatus !== 'pending' || entry.row.status === 'retired')) continue
    const h = health.get(entry.id)
    const name = record.kind === 'capability' ? capabilityToolName(record.name) : ('sm-' + record.name)
    rows.push({
      id: entry.id,
      name,
      logicalName: record.name,
      title: record.title,
      tags: record.tags,
      description: record.description,
      steps: [],
      parameters: [],
      useCount: record.runCount,
      status: entry.row.status,
      live: liveCapabilityToolNames.has(name),
      createdAt: entry.row.createdAt,
      kind: record.kind,
      entry: record.entry,
      doc: record.doc,
      scope: record.scope,
      runnable: record.runnable !== false,
      dryRunArg: record.dryRunArg,
      writeConfirm: record.writeConfirm,
      entryDraft: record.entryDraft,
      entryVerified: record.entryVerified,
      enabled: record.enabled !== false,
      loadCount: record.loadCount,
      runCount: record.runCount,
      loadsToRuns: h?.loadsToRuns ?? (record.loadCount > 0 ? record.runCount / record.loadCount : 0),
      successRate: h?.successRate ?? (record.runCount > 0 ? record.successCount / record.runCount : 0),
      successCount: record.successCount,
      failCount: record.failCount,
      consecutiveFailures: record.consecutiveFailures,
      ...(record.lastStatus ? { lastStatus: record.lastStatus } : {}),
      ...(record.lastUsedAt !== undefined ? { lastUsedAt: record.lastUsedAt } : {}),
      ...(record.lastDryRun !== undefined ? { lastDryRun: record.lastDryRun } : {}),
      ...(record.lastSummary ? { lastSummary: record.lastSummary } : {}),
      skillPath: record.skillPath,
      body: capabilityBodyOf(record),
      source: record.source,
      ...(record.taskKey ? { taskKey: record.taskKey } : {}),
      routeNote: record.routeNote,
      builtin: record.builtin,
      ...(record.builtinVersion !== undefined ? { builtinVersion: record.builtinVersion } : {}),
      scopeMissing: h?.scopeMissing ?? false,
      docMissing: h?.docMissing ?? false,
      notes: h?.notes ?? [],
      version: record.version,
      usage: {
        useCount: record.runCount,
        successCount: record.successCount,
        failCount: record.failCount,
        consecutiveFailures: record.consecutiveFailures,
        ...(record.lastUsedAt !== undefined ? { lastUsedAt: record.lastUsedAt } : {}),
        ...(record.lastStatus ? { lastStatus: record.lastStatus } : {}),
        ...(record.lastDryRun !== undefined ? { lastDryRun: record.lastDryRun } : {}),
        ...(record.lastExitCode !== undefined ? { lastExitCode: record.lastExitCode } : {}),
        ...(record.lastSummary ? { lastSummary: record.lastSummary } : {}),
      },
      ...(record.kind === 'proposal' ? { proposalStatus: record.proposalStatus } : {}),
      ...(record.expiresAt !== undefined ? { expiresAt: record.expiresAt } : {}),
    })
  }
  const rank = (row: ToolView): number => {
    if (row.kind === 'proposal') return 0
    if (row.enabled === false || row.status === 'retired') return 3
    if (row.kind === 'capability') return 1
    return 2
  }
  rows.sort((left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name))
  return rows
}

export async function acceptProposal(deps: PanelServiceDeps, _cwd: string, id: string): Promise<MutationResult> {
  if (!deps.ctx) return { status: 'error', message: '宿主上下文不可用，无法接受提案。' }
  const result = await acceptCapabilityProposal(deps.ctx, deps.store, id)
  return result.status === 'ok'
    ? { status: 'ok', message: result.message, ...(result.id ? { id: result.id } : {}) }
    : { status: 'error', message: result.message }
}

export async function declineProposal(deps: PanelServiceDeps, _cwd: string, id: string): Promise<MutationResult> {
  const result = await declineCapabilityProposal(deps.store, id)
  return result.status === 'ok' ? { status: 'ok', message: result.message } : { status: 'error', message: result.message }
}

export async function editTool(
  deps: PanelServiceDeps,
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
    steps?: Array<{ tool: string; arguments: Record<string, unknown> }>
    parameters?: Array<{ name: string; step: number; key: string; description: string }>
  },
): Promise<MutationResult> {
  if (!deps.ctx) return { status: 'error', message: '宿主上下文不可用，无法修改能力。' }
  const current = capabilityRows(deps.store).find((entry) => entry.id === id)
  if (!current) return { status: 'error', message: '能力不存在。' }
  if (typeof patch.body === 'string') {
    const bodyResult = await updateCapabilitySkillBody(deps.store, id, patch.body)
    if (bodyResult.status === 'error') return { status: 'error', message: bodyResult.message }
    return { status: 'ok', message: bodyResult.message, id }
  }
  const result = await editCapability(deps.ctx, deps.store, id, patch)
  return result.status === 'ok' ? { status: 'ok', message: result.message, id } : { status: 'error', message: result.message }
}

export async function deleteTool(deps: PanelServiceDeps, id: string): Promise<MutationResult> {
  if (!deps.ctx) return { status: 'error', message: '宿主上下文不可用，无法删除能力。' }
  const result = await deleteCapability(deps.ctx, deps.store, id)
  return result.status === 'ok' ? { status: 'ok', message: result.message, id } : { status: 'error', message: result.message }
}

export function listSkills(deps: PanelServiceDeps, cwd: string): SkillView[] {
  const workspaceKey = workspaceKeyOf(cwd)
  return capabilityRows(deps.store, workspaceKey)
    .filter((entry) => entry.record.kind !== 'proposal')
    .map((entry) => {
      const record = entry.record
      const updatedAt = record.updatedAt
      try {
        if (record.skillPath) {
          const parsed = readFileSync(record.skillPath, 'utf8')
          void parsed
        }
      } catch { /* missing file keeps the row value */ }
      return {
        name: capabilitySkillName(record.name),
        title: record.title,
        description: record.description,
        ...(record.scope ? { whenToUse: '在 ' + record.scope + ' 内遇到「' + record.title + '」类任务时加载。' } : {}),
        version: record.version,
        useCount: record.loadCount,
        enabled: record.enabled !== false,
        status: entry.row.status === 'retired' ? 'retired' : 'active',
        path: record.skillPath,
        ...(record.source ? { source: record.source } : {}),
        occurrences: 1,
        updatedAt,
        changelog: record.changelog,
      } as SkillView
    })
    .sort((left, right) => left.name.localeCompare(right.name))
}

export async function updateSkill(
  deps: PanelServiceDeps,
  cwd: string,
  name: string,
  patch: { enabled?: boolean; description?: string },
): Promise<MutationResult> {
  const workspaceKey = workspaceKeyOf(cwd)
  const trimmed = String(name ?? '').trim()
  if (!trimmed) return { status: 'error', message: '缺少能力名。' }
  const logical = trimmed.replace(/^sm-|^sm_cap_/, '').replace(/_/g, '-')
  const entry = capabilityRows(deps.store, workspaceKey).find((candidate) =>
    candidate.record.name === logical || capabilitySkillName(candidate.record.name) === trimmed || capabilityToolName(candidate.record.name) === trimmed)
  if (!entry) return { status: 'error', message: '找不到该能力：' + trimmed }
  if (typeof patch?.description === 'string') {
    const result = await editCapability(deps.ctx, deps.store, entry.id, { description: patch.description, changelog: '更新路由描述' })
    if (result.status === 'error') return { status: 'error', message: result.message }
  }
  if (typeof patch?.enabled === 'boolean') {
    const result = await setCapabilityEnabled(deps.ctx, deps.store, entry.id, patch.enabled)
    if (result.status === 'error') return { status: 'error', message: result.message }
  }
  return { status: 'ok', message: '已更新能力（知识面与执行面已同步，事实块已刷新）。' }
}

export async function runTool(
  deps: PanelServiceDeps,
  id: string,
  options: { dryRun?: boolean; confirm?: boolean } = {},
): Promise<CapabilityRunResult> {
  const parsed = capabilityRows(deps.store).find((entry) => entry.id === id)
  if (!parsed) {
    return { status: 'failed', stdout: '', stderr: '', durationMs: 0, dryRun: Boolean(options.dryRun), command: '', summary: '能力不存在。' }
  }
  const result = runCapability(parsed.record, { dryRun: options.dryRun, confirm: options.confirm })
  if (result.status !== 'needs-confirm') await bumpCapabilityRun(deps.store, id, result)
  return result
}
