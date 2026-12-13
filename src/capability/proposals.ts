/**
 * Auto knowledge proposals and high-confidence entry draft evaluation.
 * @module supermemory/capability/proposals
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { resolveCapabilityRoot, type CapabilityFacts } from '../skill-forge.ts'
import type { Store } from '../store.ts'
import type { TaskSample } from '../task-signature.ts'
import { syncCapabilitySkill } from './migration.ts'
import {
  CAPABILITY_SCHEMA,
  CHANGELOG_MAX,
  PROPOSAL_MAX,
  PROPOSAL_TTL_MS,
  capabilityLogicalName,
  capabilityRows,
  isValidCapabilityName,
  normalizeCapabilityRecord,
  readCapabilityRow,
  saveCapabilityRecord,
  type CapabilityRecord,
  type CapabilityRow,
  type CapabilitySource,
} from './records.ts'

export interface ProposalInput {
  workspaceKey: string
  name: string
  title: string
  description: string
  body: string
  facts?: CapabilityFacts
  taskKey?: string
  scope?: string
  entryDraft?: string
  dryRunArg?: string
  writeConfirm?: boolean
  source?: CapabilitySource
  now?: number
}

export interface ProposalResult {
  status: 'created' | 'updated' | 'rejected' | 'unchanged'
  id?: string
  name: string
  message: string
}

export function pendingProposalsOf(store: Store, workspaceKey?: string): CapabilityRow[] {
  return capabilityRows(store)
    .filter((entry) => entry.record.kind === 'proposal'
      && entry.record.proposalStatus === 'pending'
      && (!workspaceKey || !entry.row.workspaceKey || entry.row.workspaceKey === workspaceKey))
}

/** Create/update one pending proposal. Pending proposals never consume the 8-skill cap. */
export async function createProposal(store: Store, input: ProposalInput): Promise<ProposalResult> {
  const now = input.now ?? Date.now()
  const logical = capabilityLogicalName(input.name)
  if (!isValidCapabilityName(logical)) return { status: 'rejected', name: logical, message: '提案名称不合法：' + logical }
  const existing = capabilityRows(store).find((entry) => entry.record.kind === 'proposal'
    && entry.record.name === logical
    && (entry.row.workspaceKey ?? '') === (input.workspaceKey ?? ''))
  const record: CapabilityRecord = normalizeCapabilityRecord({
    schema: CAPABILITY_SCHEMA,
    name: logical,
    kind: 'proposal',
    title: input.title,
    description: input.description,
    entry: '',
    entryDraft: input.entryDraft ?? '',
    entryVerified: false,
    runnable: false,
    scope: input.scope ?? '',
    source: input.source ?? 'auto',
    taskKey: input.taskKey ?? '',
    version: 1,
    updatedAt: now,
    changelog: ['自动知识草稿（待接受）'],
    draftBody: input.body,
    facts: input.facts ?? {},
    proposalStatus: 'pending',
    expiresAt: now + PROPOSAL_TTL_MS,
  })
  record.kind = 'proposal'
  if (existing) {
    const merged: CapabilityRecord = { ...record, version: existing.record.version, changelog: existing.record.changelog }
    await saveCapabilityRecord(store, merged, { id: existing.id, workspaceKey: input.workspaceKey, createdAt: existing.row.createdAt })
    return { status: 'updated', id: existing.id, name: logical, message: '已刷新待接受的知识草稿。' }
  }
  if (pendingProposalsOf(store, input.workspaceKey).length >= PROPOSAL_MAX) {
    return { status: 'rejected', name: logical, message: '待处理提案已达上限 ' + PROPOSAL_MAX + ' 条：先接受/拒绝或清空。' }
  }
  const id = await saveCapabilityRecord(store, record, { workspaceKey: input.workspaceKey })
  return { status: 'created', id, name: logical, message: '已写入待接受提案（知识草稿，无执行面）。' }
}

/** Accept a pending proposal -> a real capability (knowledge only, or entryDraft pending verification). */
export async function acceptProposal(
  _ctx: Context | undefined,
  store: Store,
  id: string,
  options: { root?: string; now?: number } = {},
): Promise<{ status: 'ok' | 'error'; message: string; id?: string; name?: string; entryDraft?: boolean }> {
  const proposal = readCapabilityRow(store.toolMemory.get(id), id)
  if (!proposal || proposal.record.kind !== 'proposal') return { status: 'error', message: '提案不存在。' }
  if (proposal.record.proposalStatus !== 'pending') return { status: 'error', message: '提案已处理（不是待接受状态）。' }
  const workspaceKey = proposal.row.workspaceKey ?? 'unknown'
  let root = options.root
  if (!root && workspaceKey !== 'unknown') {
    try { root = resolveCapabilityRoot(workspaceKey).root } catch { root = undefined }
  }
  if (root) {
    const autoCount = capabilityRows(store).filter((entry) => entry.record.source === 'auto'
      && entry.record.kind !== 'proposal'
      && Boolean(entry.record.skillPath)
      && resolve(entry.record.skillPath).toLowerCase().startsWith(resolve(root).toLowerCase())).length
    if (autoCount >= 8) return { status: 'error', message: '该 skills 根自动生成上限 8 个已满：先停用/删除一个再接受。' }
  }
  const now = options.now ?? Date.now()
  const record = proposal.record
  const kind: 'capability' | 'knowledge' = record.entryDraft ? 'capability' : 'knowledge'
  const accepted: CapabilityRecord = {
    ...record,
    kind,
    version: 1,
    updatedAt: now,
    changelog: ['接受自动提案（' + (record.entryDraft ? '入口草稿待人工验证' : '仅知识') + '）', ...record.changelog].slice(0, CHANGELOG_MAX),
    proposalStatus: 'accepted',
    entry: '',
    entryVerified: false,
    runnable: false,
    enabled: true,
    source: record.source === 'manual' ? 'manual' : 'auto',
  }
  const capId = await saveCapabilityRecord(store, accepted, { workspaceKey })
  const entry = readCapabilityRow(store.toolMemory.get(capId), capId) as CapabilityRow
  let synced = entry
  if (root) {
    try {
      await syncCapabilitySkill(store, entry, root, { draftBody: record.draftBody, now, changelog: '接受自动提案：生成知识面' })
    } catch { /* skill write failure does not lose the capability row */ }
    synced = readCapabilityRow(store.toolMemory.get(capId), capId) as CapabilityRow
  }
  const done: CapabilityRecord = { ...record, proposalStatus: 'accepted', acceptedId: capId }
  await saveCapabilityRecord(store, done, { id, workspaceKey, createdAt: proposal.row.createdAt })
  return { status: 'ok', message: '已接受提案：创建' + (kind === 'capability' ? '可执行能力（入口草稿待人工「启用执行」）' : '仅知识能力') + ' ' + synced.record.name + '。', id: capId, name: synced.record.name, entryDraft: kind === 'capability' }
}

export async function declineProposal(store: Store, id: string): Promise<{ status: 'ok' | 'error'; message: string }> {
  const proposal = readCapabilityRow(store.toolMemory.get(id), id)
  if (!proposal || proposal.record.kind !== 'proposal') return { status: 'error', message: '提案不存在。' }
  const record: CapabilityRecord = { ...proposal.record, proposalStatus: 'declined', updatedAt: Date.now() }
  await saveCapabilityRecord(store, record, { id, workspaceKey: proposal.row.workspaceKey, createdAt: proposal.row.createdAt })
  return { status: 'ok', message: '已拒绝提案 ' + record.name + '。' }
}

/** Expire stale pending proposals (30 days). Idempotent. */
export async function expireProposals(store: Store, now = Date.now()): Promise<number> {
  let expired = 0
  for (const entry of capabilityRows(store)) {
    if (entry.record.kind !== 'proposal' || entry.record.proposalStatus !== 'pending') continue
    if (entry.record.expiresAt !== undefined && entry.record.expiresAt >= now) continue
    const record: CapabilityRecord = { ...entry.record, proposalStatus: 'declined', updatedAt: now, changelog: ['提案超 30 天未处理：自动过期', ...entry.record.changelog].slice(0, CHANGELOG_MAX) }
    await saveCapabilityRecord(store, record, { id: entry.id, workspaceKey: entry.row.workspaceKey, createdAt: entry.row.createdAt })
    expired += 1
  }
  return expired
}

export interface EntryDraftDecision {
  status: 'ok' | 'none'
  reason: string
  entry?: string
  dryRunArg?: string
  writeConfirm?: boolean
  samples?: number
  sessions?: number
}

/** Collapse whitespace and strip the dry-run suffix so samples group together. */
export function normalizeCommand(command: string): { command: string; dryRunArg?: string } {
  let value = String(command ?? '').replace(/\s+/g, ' ').trim()
  let dryRunArg: string | undefined
  const match = /\s(--dry-run|--preview|-n)$/.exec(value)
  if (match) {
    dryRunArg = match[1]
    value = value.slice(0, match.index).trim()
  }
  value = value.replace(/^pnpm\s+run\s+/, 'pnpm ').replace(/^npm\s+run\s+/, 'npm run ')
  return { command: value, ...(dryRunArg ? { dryRunArg } : {}) }
}

function isInteractive(command: string): boolean {
  if (/(^|\s)-[a-z]*i[a-z]*(\s|$)/.test(command)) return true
  if (/\b(vim?|nvim|nano|notepad|code|emacs)\b/.test(command)) return true
  if (/(^|\s)(read|select|pause)(\s|$)/.test(command)) return true
  if (/set\s+\/p/i.test(command)) return true
  if (/[<>]/.test(command)) return true
  return false
}

function hasPlaceholderOrTemp(command: string): boolean {
  if (/[{}]/.test(command)) return true
  if (/\$\{/.test(command)) return true
  if (/(^|[\s/"'])(\/tmp|%temp%|\$tmp|c:\\users\\[^\\]+\\appdata\\local\\temp)/i.test(command)) return true
  if (/\.tmp\b|\.temp\b|mkdtemp/i.test(command)) return true
  return false
}

function allowedCommandFamily(command: string, scriptNames: string[]): boolean {
  if (/^pnpm\s+git:sync(\s|$)/.test(command)) return true
  const script = /^(?:pnpm|npm)(?:\s+run)?\s+([a-zA-Z0-9:_.-]+)(?:\s|$)/.exec(command)
  if (script) return scriptNames.includes(script[1])
  if (/^(?:node\s+)?(?:\.\/)?scripts\/[A-Za-z0-9._-]+\.(?:mjs|cjs|js|sh)(?:\s|$)/.test(command)) return true
  if (/^bash\s+(?:\.\/)?scripts\/[A-Za-z0-9._-]+\.sh(?:\s|$)/.test(command)) return true
  return false
}

function readScriptNames(scope: string | undefined): string[] {
  if (!scope) return []
  try {
    const pkg = JSON.parse(readFileSync(join(scope, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> }
    return Object.keys(pkg.scripts ?? {})
  } catch {
    return []
  }
}

/** Decide whether the samples justify one auto-drafted entry command. */
export function highConfidenceEntryDraft(
  samples: TaskSample[],
  options: { scope?: string; workspaceRoot?: string; scriptNames?: string[] } = {},
): EntryDraftDecision {
  const scope = options.scope ? resolve(options.scope) : undefined
  if (scope && options.workspaceRoot && resolve(options.workspaceRoot).toLowerCase() !== scope.toLowerCase()) {
    return { status: 'none', reason: 'scope 不是仓库根（' + scope + ' ≠ ' + resolve(options.workspaceRoot) + '）' }
  }
  const scriptNames = options.scriptNames ?? readScriptNames(scope)
  const stats = new Map<string, { samples: number; sessions: Set<string>; dryRunArg?: string }>()
  for (const [index, sample] of samples.entries()) {
    if (sample.ok !== true) continue
    const session = sample.sessionId ?? ('sample-' + index)
    for (const arg of sample.args) {
      const raw = typeof arg.command === 'string' ? arg.command : ''
      if (!raw) continue
      const normalized = normalizeCommand(raw)
      const bucket = stats.get(normalized.command) ?? { samples: 0, sessions: new Set<string>(), ...(normalized.dryRunArg ? { dryRunArg: normalized.dryRunArg } : {}) }
      bucket.samples += 1
      bucket.sessions.add(session)
      if (normalized.dryRunArg && !bucket.dryRunArg) bucket.dryRunArg = normalized.dryRunArg
      stats.set(normalized.command, bucket)
    }
  }
  const candidates = [...stats.entries()]
    .filter(([command, bucket]) => bucket.samples >= 3 && bucket.sessions.size >= 2 && allowedCommandFamily(command, scriptNames)
      && !isInteractive(command) && !hasPlaceholderOrTemp(command))
    .sort((left, right) => right[1].samples - left[1].samples)
  if (candidates.length === 0) {
    return { status: 'none', reason: '没有满足高置信条件的命令（≥3 样本、≥2 会话、全部 exit 0、非交互、允许的命令家族、无占位符/临时路径）' }
  }
  const [command, bucket] = candidates[0]
  const readOnly = /(?:^|\s)(typecheck|smoke|test|lint|check|status|log|diff|verify)(?:\s|$)/.test(command)
  return {
    status: 'ok',
    reason: '高置信候选：' + bucket.samples + ' 个样本、' + bucket.sessions.size + ' 个会话、全部 exit 0；命令家族在允许列表',
    entry: command,
    ...(bucket.dryRunArg ? { dryRunArg: bucket.dryRunArg } : {}),
    writeConfirm: !readOnly,
    samples: bucket.samples,
    sessions: bucket.sessions.size,
  }
}
