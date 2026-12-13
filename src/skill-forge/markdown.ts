/**
 * Markdown rendering, frontmatter parsing, workflow facts extraction, and
 * unified capability facts-block composition.
 * @module supermemory/skill-forge/markdown
 */
import {
  extractCommandFamilies,
  extractFileFacts,
  type TaskSample,
  type TaskSignature,
} from '../task-signature.ts'
import {
  capabilitySkillNames,
  clampName,
  clipDescription,
  kebabCase,
  shortHash,
} from './naming.ts'
import {
  META,
  SKILL_CHANGELOG_MAX,
  SKILL_NAME_RE,
  type CapabilityFacts,
  type CapabilitySkillInput,
  type ManualSkillInput,
  type ParsedSkill,
  type SkillDraft,
  type WorkflowFacts,
} from './types.ts'

/** Parse durable task samples (broken/legacy entries skipped). */
export function parseTaskSamples(raw: string[]): TaskSample[] {
  const out: TaskSample[] = []
  for (const entry of raw) {
    try {
      const parsed = JSON.parse(entry) as TaskSample
      if (parsed && Array.isArray(parsed.tools) && Array.isArray(parsed.args)) out.push(parsed)
    } catch { /* one broken sample is skipped */ }
  }
  return out
}

/** Extract human-relevant facts from recorded samples (no secrets copied). */
export function extractWorkflowFacts(samples: TaskSample[]): { commands: string[]; files: string[]; patterns: string[] } {
  const facts = workflowFacts(samples)
  return { commands: facts.commands, files: facts.files, patterns: facts.patterns }
}

function countMapPush(map: Map<string, number>, value: unknown, max = 160): void {
  if (typeof value !== 'string') return
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text || text.length > max) return
  map.set(text, (map.get(text) ?? 0) + 1)
}

function topEntries(map: Map<string, number>, limit: number): Array<{ value: string; count: number }> {
  // First-seen order (Map insertion), NOT frequency: a repeated turn must not
  // reshuffle the definition and bump the version just because a command ran
  // again. Counts are only used for the "seen more than once" pitfall.
  return [...map.entries()]
    .slice(0, limit)
    .map(([value, count]) => ({ value, count }))
}

/** One sample's fact extraction (exported for smoke assertions). */
export function workflowFacts(samples: TaskSample[]): WorkflowFacts {
  const commands = new Map<string, number>()
  const files = new Map<string, number>()
  const patterns = new Map<string, number>()
  const taskTexts = new Set<string>()
  for (const sample of samples) {
    if (typeof sample.task === 'string' && sample.task.trim()) {
      const task = sample.task.replace(/\s+/g, ' ').trim()
      if (task) taskTexts.add(task.slice(0, 200))
    }
    sample.tools.forEach((tool, index) => {
      const args = sample.args[index] ?? {}
      if (tool === 'bash' || tool === 'terminal' || tool === 'shell') countMapPush(commands, args.command)
      if (tool === 'grep' || tool === 'glob') countMapPush(patterns, args.pattern, 120)
      if (tool === 'read' || tool === 'edit' || tool === 'write') {
        const path = args.file_path ?? args.path
        countMapPush(files, path, 200)
      }
    })
  }
  // Path facts also come from commands and task text (真实工作碰过的文件族).
  for (const file of extractFileFacts(samples).files) {
    if (!files.has(file)) files.set(file, 1)
  }
  const commandFamilies = extractCommandFamilies(samples).commands
  const commandEntries = topEntries(commands, 8)
  const fileEntries = topEntries(files, 10)
  return {
    commands: commandEntries.map((entry) => entry.value),
    files: fileEntries.map((entry) => entry.value),
    patterns: topEntries(patterns, 6).map((entry) => entry.value),
    taskTexts: [...taskTexts].slice(-4),
    commandCounts: commandEntries.map((entry) => ({ command: entry.value, count: entry.count })),
    fileCounts: fileEntries.map((entry) => ({ file: entry.value, count: entry.count })),
    commandFamilies,
  }
}

/**
 * Routing description: short, specific, "when to load", never a tool order.
 * Statistics deliberately stay OUT of the description/body so repeated
 * detection of the same facts stays byte-identical (frontmatter occurrences
 * carries the counters instead).
 */
export function taskSkillDescription(signature: TaskSignature, facts: WorkflowFacts): string {
  const scope = facts.files.length > 0 ? '涉及 ' + facts.files.slice(0, 2).join('、') : (signature.commands.length > 0 ? '常用命令 ' + signature.commands.slice(0, 2).join('、') : '任务对象 ' + signature.objects.join('、'))
  return clipDescription('当任务属于「' + signature.title + '」这一类（' + scope + '）时加载：真实步骤、关键坑与验证方式（任务级经验，不是工具序列）。')
}

/** Routing hint for the catalog (frontmatter whenToUse). */
export function taskSkillWhenToUse(signature: TaskSignature): string {
  return '任务文本与对象和「' + signature.title + '」相近时加载；只是工具顺序相同、任务对象不同，不要套用。'
}

function confidenceWord(confidence: number): string {
  if (confidence >= 0.8) return '高'
  if (confidence >= 0.6) return '中'
  return '低'
}

function code(text: string): string {
  return '`' + text.replace(/`/g, '\\`') + '`'
}

/**
 * Markdown body for one repeated TASK. The six required sections are built
 * from recorded commands/files/requests; anything the samples do not justify
 * says 「待补充」 instead of inventing a trap or a step.
 */
export function renderTaskSkillBody(
  draft: SkillDraft,
  signature: TaskSignature,
  samples: TaskSample[],
  _meta: { occurrences: number; sessions: number },
): string {
  const facts = workflowFacts(samples)
  const tools = new Set(samples.flatMap((sample) => sample.tools))
  const verification = facts.commands.filter((command) => extractCommandFamilies([{ tools: ['bash'], args: [{ command }] }]).commands.some((family) => /typecheck|build|smoke|test|lint|check/i.test(family)))
  const lines: string[] = []
  lines.push('# ' + draft.title)
  lines.push('')
  lines.push('> 由 SuperMemory 从重复任务自动沉淀（任务级经验，不是工具序列）。可以手工编辑：再次识别到同一任务时只更新统计，不会覆盖人工修改。')
  lines.push('> 置信度：' + confidenceWord(signature.confidence) + '（样本信息' + (signature.confidence >= 0.8 ? '充分' : '有限，缺的细节标为「待补充」') + '）。')
  lines.push('')
  lines.push('## 何时用（触发条件）')
  lines.push('')
  lines.push('- 任务属于「' + draft.title + '」这一类' + (facts.files.length > 0 ? '，通常涉及 ' + facts.files.slice(0, 3).map(code).join('、') : '') + '。')
  if (facts.taskTexts.length > 0) {
    lines.push('- 历史请求样本（原样截取，用于判断是否同类）：')
    for (const task of facts.taskTexts) lines.push('  - 「' + task.slice(0, 90) + (task.length > 90 ? '…' : '') + '」')
  } else {
    lines.push('- 待补充：样本没有记录任务文本，无法判断触发条件。')
  }
  if (facts.commandFamilies.length > 0) lines.push('- 历史命令家族：' + facts.commandFamilies.slice(0, 5).map(code).join('、') + '。')
  lines.push('- 只是工具顺序相同、任务对象不同（不同仓库/目录/文件族）时不要套用。')
  lines.push('')
  lines.push('## 决策清单')
  lines.push('')
  let step = 1
  if (facts.files.length > 0) {
    lines.push(step + '. 先核对当前实现/现状：读 ' + facts.files.slice(0, 3).map(code).join('、') + '，确认这次改动是否落在同一对象上。')
    step += 1
  } else {
    lines.push(step + '. 待补充：样本没有记录具体文件；先定位这次任务的真实对象，再决定是否复用。')
    step += 1
  }
  if (facts.commands.length > 0) {
    lines.push(step + '. 需要执行命令时优先复用历史命令形态：' + facts.commands.slice(0, 3).map(code).join('、') + '；先确认它们对当前目录/分支仍然成立。')
    step += 1
  } else {
    lines.push(step + '. 待补充：样本没有记录可复用命令。')
    step += 1
  }
  lines.push(step + '. 中途出现失败或与样本不同的分支时，按「关键坑」停下判断，不要机械跑完整个步骤。')
  step += 1
  lines.push(step + '. 完成后按「验证方式」核对，并把新发现的坑补进本文件（同名更新会升版并保留 changelog）。')
  lines.push('')
  lines.push('## 步骤纲要')
  lines.push('')
  let outline = 1
  if (facts.files.length > 0) {
    lines.push(outline + '. 读取/定位：' + facts.files.slice(0, 3).map((file) => code(file)).join('、') + '。')
    outline += 1
  }
  if (facts.commandCounts.length > 0) {
    lines.push(outline + '. 执行/修改：按历史命令形态推进，样本中的命令：')
    for (const entry of facts.commandCounts.slice(0, 6)) {
      lines.push('   - ' + code(entry.command))
    }
    outline += 1
  }
  if (verification.length > 0) {
    lines.push(outline + '. 验证：' + [...new Set(verification)].slice(0, 4).map(code).join('、') + '。')
    outline += 1
  }
  if (outline === 1) lines.push('1. 待补充：样本没有记录文件、命令或验证步骤，无法给出可复用纲要。')
  lines.push('')
  lines.push('## 关键坑')
  lines.push('')
  const repeated = facts.commandCounts.filter((entry) => entry.count >= 2)
  for (const entry of repeated.slice(0, 3)) {
    lines.push('- ' + code(entry.command) + ' 在样本里多次出现：重跑前先确认上一次是否失败/是否幂等，不要为了「重试」重复有副作用的命令。')
  }
  if (tools.has('edit') || tools.has('write')) lines.push('- 样本里有精确编辑：先读目标文件，再只改必要片段，避免整文件覆盖并行改动。')
  if (tools.has('grep') || tools.has('glob')) lines.push('- 检索空结果不等于不存在：换关键词，或直接读目标文件核对。')
  if (repeated.length === 0) lines.push('- 待补充：样本没有记录失败与回退细节，不要臆造具体报错或解决方式。')
  lines.push('- 把 skill 当成免确认的写操作快捷方式：写操作仍需按原流程确认与验证。')
  lines.push('')
  lines.push('## 验证方式')
  lines.push('')
  if (verification.length > 0) {
    lines.push('- 历史样本实际跑过的验证命令：' + [...new Set(verification)].slice(0, 5).map(code).join('、') + '。')
  } else {
    lines.push('- 待补充：历史样本没有记录验证命令；按仓库约定跑 typecheck / 相关 smoke 并记录结果。')
  }
  lines.push('- 用可观察结果核对（命令 exit code、文件内容、测试输出），不要凭印象宣称完成。')
  lines.push('')
  lines.push('## 反例（不要这样用）')
  lines.push('')
  lines.push('- 只是工具序列相同（例如同样是 read → edit → bash）但任务对象不同：这不是同一件事，不要加载。')
  lines.push('- 一次性任务、或目标文件/目录族明显不同：按新情况判断，不要套历史步骤。')
  lines.push('- 把 skill 当捷径跳过验证或用户确认：步骤可以复用，闸门不能跳过。')
  lines.push('')
  lines.push('## 调用与命中统计')
  lines.push('')
  lines.push('- 任务出现次数：由插件写入 frontmatter 的 sm-occurrences（面板可见）。')
  lines.push('- 模型加载次数：由宿主 skill 工具加载时累加。')
  lines.push('- 最近识别时间：见 frontmatter 的 sm-updated-at（插件更新，正文不随时间变化）。')
  return lines.join('\n')
}

/** Neutral six-section skeleton for a skill without sampled facts (manual). */
export function renderSkillBody(draft: SkillDraft): string {
  const facts = draft.facts ?? { commands: [], files: [], patterns: [] }
  const lines: string[] = []
  lines.push('# ' + draft.title)
  lines.push('')
  lines.push('> ' + (draft.source.kind === 'manual' ? '手工登记的 skill。' : '由 SuperMemory 生成的 skill。')
    + '可以手工编辑：再次识别到同一任务时只更新统计，不会覆盖人工修改。')
  lines.push('')
  lines.push('## 何时用（触发条件）')
  lines.push('')
  lines.push('- ' + (draft.description || '待补充：写清什么任务下加载它。'))
  lines.push('')
  lines.push('## 决策清单')
  lines.push('')
  lines.push('1. 待补充：先确认这次任务与 skill 描述是否同类。')
  lines.push('2. 待补充：列出执行前必须核对的事实。')
  lines.push('')
  lines.push('## 步骤纲要')
  lines.push('')
  if (facts.commands.length === 0 && facts.files.length === 0) {
    lines.push('1. 待补充：样本不足，没有可复用的步骤。')
  } else {
    let index = 1
    for (const file of facts.files) lines.push((index++) + '. 读取/定位 ' + code(file) + '。')
    for (const command of facts.commands) lines.push((index++) + '. 执行 ' + code(command) + '。')
  }
  lines.push('')
  lines.push('## 关键坑')
  lines.push('')
  lines.push('- 待补充：样本不足，未记录失败与回退细节。')
  lines.push('')
  lines.push('## 验证方式')
  lines.push('')
  lines.push('- 待补充：写清可观察的验证命令与预期结果。')
  lines.push('')
  lines.push('## 反例（不要这样用）')
  lines.push('')
  lines.push('- 一次性任务或对象不同：不要套用。')
  return lines.join('\n')
}

/** Full SKILL.md text: YAML frontmatter + body. */
export function renderSkillMarkdown(draft: SkillDraft, meta: { version: number; updatedAt: number; renderedHash: string; changelog: string[]; enabled: boolean; bodyHash?: string; factsHash?: string }): string {
  const q = (value: string): string => JSON.stringify(String(value ?? ''))
  const lines = [
    '---',
    'name: ' + draft.name,
    'description: ' + q(clipDescription(draft.description)),
    ...(draft.whenToUse ? ['whenToUse: ' + q(clipDescription(draft.whenToUse))] : []),
    'disable-model-invocation: ' + String(!meta.enabled),
    META.enabled + ': ' + String(meta.enabled),
    META.version + ': ' + String(meta.version),
    META.updatedAt + ': ' + String(meta.updatedAt),
    META.source + ': ' + q(draft.source.kind),
    META.occurrences + ': ' + String(Math.max(0, draft.source.occurrences)),
    ...(draft.taskKey ? [META.taskKey + ': ' + q(draft.taskKey)] : []),
    META.renderedHash + ': ' + q(meta.renderedHash),
    ...(meta.bodyHash ? [META.bodyHash + ': ' + q(meta.bodyHash)] : []),
    ...(meta.factsHash ? [META.factsHash + ': ' + q(meta.factsHash)] : []),
    META.changelog + ': ' + JSON.stringify(meta.changelog.slice(0, SKILL_CHANGELOG_MAX)),
    '---',
    '',
    draft.body.trim(),
    '',
  ]
  return lines.join('\n')
}

/** Parse one SKILL.md (missing/invalid metadata never throws). */
export function parseSkillMarkdown(text: string, fallbackName = ''): ParsedSkill | undefined {
  const raw = String(text ?? '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  if (!match) return undefined
  const fields = new Map<string, string>()
  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    fields.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim())
  }
  const str = (key: string): string | undefined => {
    const value = fields.get(key)
    if (value === undefined) return undefined
    if (value.startsWith('"')) {
      try { return String(JSON.parse(value)) } catch { return value.replace(/^"|"$/g, '') }
    }
    return value
  }
  const num = (key: string, fallback: number): number => {
    const value = Number(fields.get(key))
    return Number.isFinite(value) ? value : fallback
  }
  const name = str('name') ?? fallbackName
  const description = str('description')
  if (!name || !SKILL_NAME_RE.test(name) || description === undefined) return undefined
  let changelog: string[] = []
  const rawChangelog = fields.get(META.changelog)
  if (rawChangelog) {
    try {
      const parsed = JSON.parse(rawChangelog) as unknown
      if (Array.isArray(parsed)) changelog = parsed.map((entry) => String(entry)).slice(0, SKILL_CHANGELOG_MAX)
    } catch { /* keep [] */ }
  }
  return {
    name,
    description,
    ...(str('whenToUse') ? { whenToUse: str('whenToUse') } : {}),
    enabled: fields.get('disable-model-invocation') !== 'true' && fields.get(META.enabled) !== 'false',
    version: num(META.version, 1),
    updatedAt: num(META.updatedAt, 0),
    ...(str(META.source) ? { source: str(META.source) } : {}),
    occurrences: num(META.occurrences, 0),
    ...(str(META.taskKey) ? { taskKey: str(META.taskKey) } : {}),
    ...(str(META.renderedHash) ? { renderedHash: str(META.renderedHash) } : {}),
    ...(str(META.bodyHash) ? { bodyHash: str(META.bodyHash) } : {}),
    ...(str(META.factsHash) ? { factsHash: str(META.factsHash) } : {}),
    changelog,
    body: raw.slice(match[0].length).trim(),
  }
}

/** Content hash used to detect human edits (body only; metadata excluded). */
export function skillContentHash(description: string, body: string): string {
  return shortHash(description.trim() + '\u0000' + body.trim(), 8)
}

// ---------------------------------------------------------------------------
// R50 事实块（facts block）与统一能力知识面
// ---------------------------------------------------------------------------

export const FACTS_START = '<!-- sm:facts:start -->'
export const FACTS_END = '<!-- sm:facts:end -->'

/** Render the deterministic facts block (marker included, no surrounding prose). */
export function renderFactsBlock(facts: CapabilityFacts): string {
  const lines: string[] = [FACTS_START, '### 事实（自动维护）', '']
  const bullet = (label: string, value: string): void => {
    lines.push('- ' + label + '：' + value)
  }
  const inline = (values: Array<string | undefined>): string => values.filter((value): value is string => Boolean(value && value.trim())).join(' · ')
  if (facts.entry) bullet('入口', '`' + facts.entry + '`')
  else bullet('入口', '仅知识（无入口命令）')
  if (facts.scope) bullet('适用范围', '`' + facts.scope + '`')
  if (facts.dryRunArg) bullet('预演参数', '`' + facts.dryRunArg + '`（默认预演）')
  if (facts.writeConfirm !== undefined) bullet('写操作确认', facts.writeConfirm ? '真实执行必须 confirm=true' : '非写操作')
  if (facts.verify && facts.verify.length > 0) bullet('验证命令', facts.verify.map((item) => '`' + item + '`').join('、'))
  if (facts.commands && facts.commands.length > 0) bullet('历史命令', facts.commands.map((item) => '`' + item + '`').join('、'))
  if (facts.files && facts.files.length > 0) bullet('涉及文件', facts.files.map((item) => '`' + item + '`').join('、'))
  if (facts.pitfalls && facts.pitfalls.length > 0) bullet('失败坑', inline(facts.pitfalls))
  lines.push(FACTS_END)
  return lines.join('\n')
}

/** Stable hash of the fact block (order-normalised input). */
export function factsHashOf(facts: CapabilityFacts): string {
  return shortHash(JSON.stringify({
    entry: facts.entry ?? '',
    scope: facts.scope ?? '',
    dryRunArg: facts.dryRunArg ?? '',
    writeConfirm: facts.writeConfirm === undefined ? null : facts.writeConfirm,
    verify: [...(facts.verify ?? [])],
    commands: [...(facts.commands ?? [])],
    files: [...(facts.files ?? [])],
    pitfalls: [...(facts.pitfalls ?? [])],
  }), 8)
}

/** Split a body into prose and the facts block (no marker = hasBlock false). */
export function splitFactsBlock(body: string): { prose: string; facts: string; hasBlock: boolean } {
  const text = String(body ?? '')
  const start = text.indexOf(FACTS_START)
  const end = text.indexOf(FACTS_END)
  if (start < 0 || end < start) return { prose: text.trim(), facts: '', hasBlock: false }
  const prose = (text.slice(0, start) + text.slice(end + FACTS_END.length)).trim()
  return { prose, facts: text.slice(start, end + FACTS_END.length), hasBlock: true }
}

/** Replace (or append) the facts block; prose is never rewritten. */
export function applyFactsBlock(body: string, block: string): string {
  const split = splitFactsBlock(body)
  const head = split.prose.trim()
  if (split.hasBlock) return (head ? head + '\n\n' : '') + block
  const section = '## 事实（自动维护）'
  const existing = head.includes(section)
  if (existing) {
    return (head ? head + '\n\n' : '') + block
  }
  return (head ? head + '\n\n' : '') + section + '\n\n' + block
}

/** Hash of the human prose (facts block excluded) — detects human edits. */
export function bodyHashOf(body: string): string {
  return shortHash(splitFactsBlock(body).prose.replace(/\s+/g, ' ').trim(), 8)
}

/** Six-section prose for a capability skill (no facts block; facts are appended). */
export function renderCapabilityProse(input: CapabilitySkillInput): string {
  const lines: string[] = []
  lines.push('# ' + input.title)
  lines.push('')
  lines.push('> 由 SuperMemory 固化为单一能力：本文件是知识面（何时用、怎么判断），执行面是 '
    + (input.runnable && input.entry ? '工具 `' + capabilitySkillNames(input.name).toolName + '`' : '未开放（仅知识）') + '。')
  lines.push('>')
  lines.push('> 本文件位于 `.dsh/capabilities/<name>.md`，不进入宿主 available_skills；模型在会话里按需调用 `sm_cap_doc` 读取。')
  lines.push('> 自动维护只刷新文末「事实」块；块外散文可以手工编辑，不会被自动覆盖。')
  lines.push('')
  lines.push('## 何时用（触发条件）')
  lines.push('')
  lines.push('- ' + (input.description || '待补充：写清什么任务下加载它。'))
  if (input.routeNote) lines.push('- ' + input.routeNote)
  if (input.scope) lines.push('- 当前工作区在适用范围 `' + input.scope + '` 内，且已有该能力的入口（或仅需要这套判断）。')
  lines.push('')
  lines.push('## 决策清单')
  lines.push('')
  lines.push('1. 先确认本能力与当前任务同类（对象/目录/文件族一致），再看事实块里的入口与范围。')
  lines.push('2. ' + (input.writeConfirm
    ? '真实执行可能写远端/改状态：先默认预演，确认真实执行时必须显式 confirm=true。'
    : '先默认预演（有 dryRunArg 时自动附加），确认输出与退出码符合预期后再实跑。'))
  lines.push('3. 连续失败或事实块与现状不符时，更新能力定义（version+1、changelog 记录原因），不要手敲命令绕过。')
  lines.push('4. 完成后按「验证方式」核对，并把新发现的坑补进本文件（自动刷新只动事实块）。')
  lines.push('')
  lines.push('## 步骤纲要')
  lines.push('')
  lines.push('1. 读取事实块，确认入口、scope、预演参数与验证命令。')
  lines.push('2. ' + (input.entry
    ? '调用 `' + capabilitySkillNames(input.name).toolName + '`（固定入口 `' + input.entry + '`，不接受任意参数透传）。'
    : '按事实块里的判断推进；本能力没有执行面，不要凭空执行命令。'))
  lines.push('3. 失败时按「关键坑」停下判断，不要机械重试。')
  lines.push('')
  lines.push('## 关键坑')
  lines.push('')
  lines.push('- scope 外的会话不会执行该能力（工作区隔离）；先确认当前目录在适用范围。')
  if (input.writeConfirm) lines.push('- writeConfirm 能力没有 confirm=true 时只返回「需要确认」，不会执行。')
  lines.push('- 连续失败时先更新能力定义/事实块，不要绕过闸门。')
  lines.push('')
  lines.push('## 验证方式')
  lines.push('')
  if (input.doc) lines.push('- 详细流程见 `' + input.doc + '`；执行结果看 exitCode/stdout/stderr，而不是「命令似乎跑了」。')
  else lines.push('- 看入口命令的 exitCode/stdout/stderr；没有可观察结果就不要宣称完成。')
  lines.push('- 事实块与文件内容不一致时，以文件/命令输出为准并更新事实块。')
  lines.push('')
  lines.push('## 反例（不要这样用）')
  lines.push('')
  lines.push('- 一次性任务、对象不同、或当前工作区不在 scope 内：不要套用。')
  lines.push('- 把知识面当免确认快捷方式：写操作仍需 confirm 与验证。')
  return lines.join('\n')
}

/** Deterministic six-section + facts bundle for one capability. */
export function buildCapabilitySkill(input: CapabilitySkillInput): {
  name: string
  title: string
  description: string
  whenToUse?: string
  prose: string
  body: string
  facts: CapabilityFacts
  factsBlock: string
  bodyHash: string
  factsHash: string
} {
  const names = capabilitySkillNames(input.name)
  const extra = input.facts ?? {}
  const union = (left: string[] | undefined, right: string[] | undefined): string[] => [...new Set([...(left ?? []), ...(right ?? [])])]
  const facts: CapabilityFacts = {
    ...(input.entry ? { entry: input.entry } : {}),
    ...(input.scope ? { scope: input.scope } : {}),
    ...(input.dryRunArg ? { dryRunArg: input.dryRunArg } : {}),
    ...(input.writeConfirm !== undefined ? { writeConfirm: input.writeConfirm } : {}),
    verify: union(input.entry ? [input.entry] : [], extra.verify),
    commands: [...(extra.commands ?? [])],
    files: union(input.doc ? [input.doc] : [], extra.files),
    pitfalls: union(
      input.entry ? ['scope 外拒绝执行；连续失败先更新能力定义/事实块，不要绕过闸门。'] : ['仅知识能力：没有执行面，不要凭空执行命令。'],
      extra.pitfalls,
    ),
  }
  const factsBlock = renderFactsBlock(facts)
  const prose = renderCapabilityProse(input)
  const body = applyFactsBlock(prose, factsBlock)
  return {
    name: names.skillName,
    title: input.title,
    description: clipDescription(input.description),
    ...(input.scope ? { whenToUse: '在 ' + input.scope + ' 内遇到「' + input.title + '」类任务时加载。' } : {}),
    prose,
    body,
    facts,
    factsBlock,
    bodyHash: bodyHashOf(body),
    factsHash: factsHashOf(facts),
  }
}

/**
 * Build one manual skill draft from memory_toolize.register. The body is the
 * caller's guidance; when absent, a skeleton with the required sections is
 * produced so the file is still a usable skill rather than an empty stub.
 */
export function draftSkillFromManual(input: ManualSkillInput, options: { sharedToken?: string } = {}): SkillDraft {
  const slug = kebabCase(input.name.replace(/^sm-/, ''), 32) || 'skill'
  const name = clampName('sm-' + (options.sharedToken ? options.sharedToken + '-' : '') + slug)
  const title = String(input.title ?? '').trim() || input.name
  const description = clipDescription(input.description)
  const body = String(input.body ?? '').trim()
  const facts = { commands: [], files: [], patterns: [] }
  return {
    name,
    title,
    description,
    ...(input.whenToUse ? { whenToUse: clipDescription(input.whenToUse) } : {}),
    tags: (input.tags && input.tags.length > 0 ? input.tags : ['skill', 'manual']).slice(0, 8),
    body: body || renderSkillBody({
      name, title, description, tags: [], body: '',
      source: { kind: 'manual', label: '手工登记', occurrences: 1 }, facts,
    }),
    source: { kind: 'manual', label: '手工登记', occurrences: 1 },
    facts,
  }
}
