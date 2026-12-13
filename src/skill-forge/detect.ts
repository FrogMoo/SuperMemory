/**
 * Repeated-task detection, signal observation, and skill-draft generation.
 * @module supermemory/skill-forge/detect
 */
import type { Signal } from '../schema.ts'
import type { Store } from '../store.ts'
import {
  extractTaskSignature,
  taskNameSimilarity,
  type TaskSample,
  type TaskSignature,
} from '../task-signature.ts'
import {
  parseTaskSamples,
  renderTaskSkillBody,
  taskSkillDescription,
  taskSkillWhenToUse,
  workflowFacts,
} from './markdown.ts'
import {
  clipDescription,
  isReadableTaskSkillName,
  kebabCase,
  skillNameForCapability,
  skillNameForTask,
  taskSignalKey,
  workspaceSkillToken,
} from './naming.ts'
import {
  countAutoSkills,
  findSkillFile,
  persistSkillDraft,
  readSkillFiles,
  resolveSkillRoot,
} from './storage.ts'
import {
  SKILL_MAX_PER_ROOT,
  SKILL_MIN_SESSIONS,
  SKILL_RECENCY_DAYS,
  SKILL_SIMILARITY_MAX,
  type DetectTaskOptions,
  type SkillDraft,
  type SkillRootInfo,
  type SkillWriteResult,
  type TaskObservationResult,
} from './types.ts'

/** Recover the task signature stored in one durable task signal. */
export function signatureFromSignal(signal: Signal, samples: TaskSample[]): TaskSignature | undefined {
  const withTask = [...samples].reverse().find((sample) => typeof sample.task === 'string' && sample.task.trim().length >= 6)
  if (!withTask) return undefined
  const merged: TaskSample = {
    task: withTask.task,
    tools: samples.flatMap((sample) => sample.tools),
    args: samples.flatMap((sample) => sample.args),
  }
  const signature = extractTaskSignature(merged)
  if (!signature) return undefined
  if (signal.pattern.startsWith('task:') && signal.pattern.slice(5) !== signature.key) return undefined
  return signature
}

/**
 * Build a draft from one repeated TASK signal.
 */
export function draftSkillFromTaskSignal(
  signal: Signal,
  samples: TaskSample[],
  options: { sharedToken?: string; signature?: TaskSignature; sessions?: number } = {},
): SkillDraft | undefined {
  const signature = options.signature ?? signatureFromSignal(signal, samples)
  if (!signature) return undefined
  const name = skillNameForTask(signature, options.sharedToken)
  if (!isReadableTaskSkillName(name)) return undefined
  const facts = workflowFacts(samples)
  const occurrences = Math.max(1, signal.count)
  const sessions = Math.max(1, options.sessions ?? (signal.sessions?.length ?? 1))
  const description = taskSkillDescription(signature, facts)
  const draft: SkillDraft = {
    name,
    title: signature.title,
    description,
    whenToUse: taskSkillWhenToUse(signature),
    tags: ['skill', 'task', ...signature.keywords].slice(0, 8),
    body: '',
    taskKey: signature.key,
    source: {
      kind: 'task',
      key: 'task/' + signature.key,
      label: signature.title,
      occurrences,
      sessions,
    },
    facts: {
      commands: facts.commands,
      files: facts.files,
      patterns: facts.patterns,
      taskTexts: facts.taskTexts,
      commandCounts: facts.commandCounts,
      fileCounts: facts.fileCounts,
    },
  }
  draft.body = renderTaskSkillBody(draft, signature, samples, { occurrences, sessions })
  return draft
}

/** Minimal capability shape skill-forge reads from a tool_memory row. */
interface CapabilityRowSpec {
  name?: string
  kind?: string
  title?: string
  description?: string
  entry?: string
  doc?: string
  scope?: string
  routeNote?: string
  dryRunArg?: string
  writeConfirm?: boolean
  version?: number
}

/** Build a routing skill for a repeated CAPABILITY execution (task type). */
export function draftSkillFromCapability(
  spec: CapabilityRowSpec,
  useCount: number,
  options: { sharedToken?: string } = {},
): SkillDraft | undefined {
  const name = String(spec.name ?? '').trim()
  if (!name) return undefined
  const title = String(spec.title ?? name)
  const entry = String(spec.entry ?? '').trim()
  const label = title
  const whenToUse = '再次遇到「' + title + '」类重复事务、且已有能力入口 ' + (entry || name) + ' 时加载；先预演、再按写操作确认规则实跑。'
  const description = clipDescription('遇到「' + title + '」类重复工作时加载：入口 ' + (entry || name) + '、预演/确认规则、关键坑与验证方式（已反复执行）。')
  const facts = { commands: entry ? [entry] : [], files: [], patterns: [] }
  const body = [
    '# ' + title,
    '',
    '> 由 SuperMemory 从重复执行的能力沉淀（已反复执行）。能力本身由 sm_cap_* 工具一键执行；本 skill 说明何时优先用它、以及失败时怎么判断。',
    '',
    '## 何时用（触发条件）',
    '',
    '- 任务属于「' + title + '」这一类，且已有能力入口 `' + (entry || name) + '`。',
    '- 需要先看计划、再决定是否真实执行（默认预演）。',
    '',
    '## 决策清单',
    '',
    '1. 先运行能力默认预演（' + (spec.dryRunArg || '若定义') + '），看输出与退出码。',
    '2. ' + (spec.writeConfirm ? '真实执行可能写远端/改状态：必须显式 confirm=true；不要绕过确认。' : '确认预演结果符合预期后再实跑。'),
    '3. 连续失败时不要手敲同一串命令绕过能力：用 memory_toolize register 同名更新能力或修订文档（version+1、changelog 记录原因）。',
    '4. 完成后按「验证方式」核对，并把新坑补进 ' + (spec.doc || '文档') + '。',
    '',
    '## 步骤纲要',
    '',
    '1. `' + (entry || name) + '` — 入口命令（在 ' + (spec.scope || '适用范围') + ' 内执行）。',
    '2. 预演 → 确认 → 实跑；失败按「关键坑」处理。',
    '',
    '## 关键坑',
    '',
    '- 能力未生效时先确认当前工作区在适用范围（' + (spec.scope || '未声明') + '）内。',
    '- 预演参数缺失而能力标记了写操作确认时，能力会拒绝预演；这不是故障。',
    '- 不要为了「快」跳过 dry-run 或 confirm 闸门。',
    '',
    '## 验证方式',
    '',
    '- 看能力返回的 exitCode / stdout / stderr，而不是只看「命令似乎跑了」。',
    '- 文档与现状不符时更新 ' + (spec.doc || '文档') + ' 并升版。',
    '',
    '## 反例（不要这样用）',
    '',
    '- 一次性任务或不同工作区：不要套用本 skill 的入口。',
    '- 能力连续失败仍反复执行：先更新能力定义或文档，不要绕过。',
    '',
    '## 调用与命中统计',
    '',
    '- 能力执行次数：' + Math.max(1, useCount) + '。',
    '- 模型加载次数：由 sm_cap_doc 成功加载时累加（转化率分母）。',
  ].join('\n')
  return {
    name: skillNameForCapability(name, options.sharedToken),
    title,
    description,
    whenToUse,
    tags: ['skill', 'capability', ...(spec.scope ? [kebabCase(spec.scope, 20)].filter(Boolean) : [])],
    body,
    facts,
    source: { kind: 'capability', key: 'capability/' + name, label, occurrences: Math.max(1, useCount) },
  }
}

/** Distinct sessions/dispatches recorded for one task signal. */
export function signalSessionCount(signal: Signal, samples: TaskSample[] = []): number {
  const recorded = signal.sessions ?? []
  if (recorded.length > 0) return recorded.length
  const fromSamples = samples.map((sample) => sample.sessionId).filter((value): value is string => Boolean(value))
  return new Set(fromSamples).size
}

/**
 * Repeated-TASK detection (R48). Only `task:<signature>` signals qualify.
 */
export function detectRepeatedTransactions(
  store: Store,
  workspaceKey: string,
  options: DetectTaskOptions,
): SkillDraft[] {
  const threshold = Math.max(1, options.threshold)
  const capThreshold = Math.max(1, options.capabilityThreshold ?? threshold)
  const minSessions = Math.max(1, options.minSessions ?? SKILL_MIN_SESSIONS)
  const now = options.now ?? Date.now()
  const recencyMs = Math.max(0, options.recencyDays ?? SKILL_RECENCY_DAYS) * 86400000
  const existing = options.root ? readSkillFiles(options.root) : []
  const candidates: SkillDraft[] = []
  for (const [, signal] of store.signals.entries()) {
    if (signal.workspaceKey !== workspaceKey) continue
    if (!signal.pattern.startsWith('task:')) continue
    if (signal.count < threshold) continue
    if (recencyMs > 0 && now - signal.lastSeen > recencyMs) continue
    const samples = parseTaskSamples(signal.samples ?? [])
    const sessions = signalSessionCount(signal, samples)
    if (sessions < minSessions) continue
    const draft = draftSkillFromTaskSignal(signal, samples, {
      ...(options.sharedToken ? { sharedToken: options.sharedToken } : {}),
      sessions,
    })
    if (draft) candidates.push(draft)
  }
  for (const [, record] of store.toolMemory.entries()) {
    if (record.kind !== 'composite') continue
    if (record.status !== 'active' || record.useCount < capThreshold) continue
    let spec: CapabilityRowSpec
    try {
      spec = JSON.parse(record.entry) as CapabilityRowSpec
    } catch { continue }
    if (spec.kind !== 'capability') continue
    if (record.workspaceKey && record.workspaceKey !== workspaceKey) continue
    const draft = draftSkillFromCapability(spec, record.useCount, { sharedToken: options.sharedToken })
    if (draft) candidates.push(draft)
  }
  candidates.sort((left, right) => right.source.occurrences - left.source.occurrences)
  const accepted: SkillDraft[] = []
  const names = new Set(existing.map((entry) => entry.name))
  const tokenOf = (name: string): string | undefined => /^sm-(ws[a-z0-9]{5})-/.exec(name)?.[1]
  for (const candidate of candidates) {
    if (candidate.source.kind === 'task' && !isReadableTaskSkillName(candidate.name)) continue
    const candidateToken = tokenOf(candidate.name)
    const byTaskKey = candidate.taskKey
      ? existing.find((entry) => {
          if (entry.parsed.taskKey !== candidate.taskKey) return false
          const fileToken = tokenOf(entry.name)
          return !candidateToken || !fileToken || candidateToken === fileToken
        })
      : undefined
    if (byTaskKey) {
      accepted.push({ ...candidate, name: byTaskKey.name })
      continue
    }
    const draft = candidate
    if (names.has(draft.name)) continue
    const draftToken = candidateToken
    const similar = [...names].some((name) => {
      const otherToken = tokenOf(name)
      if (draftToken && otherToken && draftToken !== otherToken) return false
      return taskNameSimilarity(name, draft.name) >= SKILL_SIMILARITY_MAX
    })
    if (similar) continue
    names.add(draft.name)
    accepted.push(draft)
  }
  return accepted
}

/**
 * Sync every detected repeated TASK into skill files.
 */
export async function syncRepeatedTransactions(
  store: Store,
  workspaceKey: string,
  scope: SkillRootInfo,
  options: { threshold: number; capabilityThreshold?: number; minSessions?: number; recencyDays?: number; now?: number },
): Promise<{ drafts: SkillDraft[]; results: SkillWriteResult[] }> {
  const sharedToken = scope.shared ? workspaceSkillToken(workspaceKey) : undefined
  const existing = readSkillFiles(scope.root)
  const drafts = detectRepeatedTransactions(store, workspaceKey, {
    threshold: options.threshold,
    ...(options.capabilityThreshold !== undefined ? { capabilityThreshold: options.capabilityThreshold } : {}),
    ...(options.minSessions !== undefined ? { minSessions: options.minSessions } : {}),
    ...(options.recencyDays !== undefined ? { recencyDays: options.recencyDays } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(sharedToken ? { sharedToken } : {}),
    root: scope.root,
  })
  const results: SkillWriteResult[] = []
  let fileCount = countAutoSkills(existing, sharedToken)
  for (const draft of drafts) {
    try {
      if (!findSkillFile(scope.root, draft.name)) {
        if (fileCount >= SKILL_MAX_PER_ROOT) continue
        fileCount += 1
      }
      results.push(await persistSkillDraft(store, workspaceKey, draft, { root: scope.root, ...(options.now !== undefined ? { now: options.now } : {}) }))
    } catch (error) {
      results.push({ status: 'error', name: draft.name, version: 0, message: String(error).slice(0, 160) })
    }
  }
  return { drafts, results }
}

/** Only keep arguments the body can actually use; never store result blobs. */
function compactArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of ['command', 'description', 'file_path', 'path', 'pattern', 'glob', 'cwd', 'query', 'name']) {
    const value = args[key]
    if (typeof value === 'string' && value.length > 0 && value.length <= 400) out[key] = value
  }
  return out
}

function uniqueCompact(values: Array<string | undefined>, cap: number): string[] {
  const out: string[] = []
  for (const value of values) {
    if (!value || out.includes(value)) continue
    out.push(value)
  }
  return out.slice(-cap)
}

/**
 * Record ONE task occurrence for this workspace.
 */
export async function recordTaskObservation(
  store: Store,
  workspaceKey: string,
  observation: TaskSample,
  options: { threshold?: number; minSessions?: number; now?: number } = {},
): Promise<TaskObservationResult | undefined> {
  if (!workspaceKey || workspaceKey === 'unknown') return undefined
  const signature = extractTaskSignature(observation)
  if (!signature) return undefined
  const now = options.now ?? Date.now()
  const key = signature.key
  const signalKey = taskSignalKey(workspaceKey, key)
  const existing = store.signals.get(signalKey)
  const sample: TaskSample = {
    tools: observation.tools.slice(0, 60),
    args: observation.args.slice(0, 60).map(compactArgs),
    ...(observation.task ? { task: observation.task.replace(/\s+/g, ' ').slice(0, 2000) } : {}),
    ...(observation.sessionId ? { sessionId: observation.sessionId } : {}),
    ...(observation.dispatchId ? { dispatchId: observation.dispatchId } : {}),
    ...(observation.topicSetId ? { topicSetId: observation.topicSetId } : {}),
    at: now,
  }
  const samples = [...(existing?.samples ?? []), JSON.stringify(sample)].slice(-5)
  const sessions = uniqueCompact([...(existing?.sessions ?? []), observation.sessionId], 20)
  const dispatches = uniqueCompact([...(existing?.dispatches ?? []), observation.dispatchId], 10)
  const count = (existing?.count ?? 0) + 1
  const signal: Signal = {
    workspaceKey,
    pattern: 'task:' + key,
    count,
    lastSeen: now,
    examples: [...(existing?.examples ?? []), signature.title].slice(-3),
    sequence: observation.tools.slice(0, 8),
    samples,
    sessions,
    dispatches,
  }
  await store.signals.put(signalKey, signal)
  const threshold = Math.max(1, options.threshold ?? 3)
  const minSessions = Math.max(1, options.minSessions ?? SKILL_MIN_SESSIONS)
  return { signature, key, count, sessions: sessions.length, crossed: count >= threshold && sessions.length >= minSessions }
}

/**
 * Persist the skill for one crossed task signal (runtime hook + tests).
 */
export async function persistTaskSkillForSignature(
  store: Store,
  workspaceKey: string,
  signatureKey: string,
  options: { threshold: number; minSessions?: number; recencyDays?: number; now?: number; root?: string; shared?: boolean },
): Promise<SkillWriteResult | undefined> {
  if (!workspaceKey || workspaceKey === 'unknown') return undefined
  const scope = options.root
    ? { root: options.root, scope: 'project' as const, shared: Boolean(options.shared), note: '' }
    : resolveSkillRoot(workspaceKey)
  const sharedToken = scope.shared ? workspaceSkillToken(workspaceKey) : undefined
  const drafts = detectRepeatedTransactions(store, workspaceKey, {
    threshold: options.threshold,
    ...(options.minSessions !== undefined ? { minSessions: options.minSessions } : {}),
    ...(options.recencyDays !== undefined ? { recencyDays: options.recencyDays } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(sharedToken ? { sharedToken } : {}),
    root: scope.root,
  })
  const draft = drafts.find((candidate) => candidate.taskKey === signatureKey)
  if (!draft) return undefined
  if (!findSkillFile(scope.root, draft.name)) {
    if (countAutoSkills(readSkillFiles(scope.root), sharedToken) >= SKILL_MAX_PER_ROOT) return undefined
  }
  return persistSkillDraft(store, workspaceKey, draft, {
    root: scope.root,
    ...(options.now !== undefined ? { now: options.now } : {}),
  })
}
