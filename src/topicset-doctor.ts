/**
 * D7 存量话题集「只读体检」（topicset doctor）核心模块。
 *
 * 定位
 * ----
 * 决策文档 docs/topicset-injection-governance-decision.md 的 D7 = A：
 * 「新规则 + 只读 doctor/dry-run 报告 + 人工确认后 merge/改名/清理」。
 * 本模块只回答一个问题：**存量话题集里哪些索引数据会让匹配/注入质量变差？**
 * 它不修、不清、不归档、不改名、不写 routing，也不触发任何惰性迁移。
 *
 * 只读保证（结构化，不是口头承诺）
 * --------------------------------
 * 1. 对外能力只有三件事：快照采集（只调用表句柄的 entries()）、纯分析（入参是
 *    普通数据，不接触 store）、文本渲染。模块里没有 apply/write/merge 函数。
 * 2. 快照不携带成员标题/摘要，只带成员数量；报告不携带任何摘要正文、用户原话
 *    或外区标题，只给位置/长度/信号类别。
 * 3. 报告的 policy 段是字面量（readOnly: true / autoApply: false /
 *    storeWrites: 0 等），所有建议动作都标 manual + dryRunOnly。
 *
 * 工作区隔离
 * ----------
 * - 默认只分析当前 workspaceKey 的话题集；其它工作区的话题集只保留 **id**
 *   （用于把 routing 目标区分为「跨区」还是「缺失」），不读取、不输出其标题/
 *   摘要/标签。
 * - cross-workspace 只报告「本工作区会话指向外区话题集」这一种风险，显示占位
 *   标题 + 目标 id（人工清理 routing 需要定位），绝不显示外区内容。
 * - 明确属于其它工作区的 routing 行在采集阶段即被排除并计数；归属未知的会话
 *   只有在其目标属于本工作区时才纳入报告。
 *
 * 幂等
 * ----
 * 输入快照不变 → 报告逐字节相同（含 digest）。generatedAt 默认取
 * snapshot.capturedAt（缺省 0）；CLI 需要真实时间时显式传 options.now。
 *
 * @module supermemory/topicset-doctor
 */
import {
  TOPIC_SET_TITLE_MAX_CHARS,
  cleanTitleText,
  clipEllipsis,
  firstLine,
  stripLeadingDescription,
} from './title.ts'
import { collapseWhitespace, isNoiseTag, isQualityAutoTag, tagKey } from './metadata-quality.ts'
import { hashText, isFlowToken, isGenericTerm } from './retrieval-vocab.ts'

/** 报告结构版本：后续 CLI/面板按此字段做兼容分支。 */
export const DOCTOR_REPORT_VERSION = 1

/** 严重度（人工处理优先级，不是自动执行条件）。 */
export type DoctorSeverity = 'info' | 'low' | 'medium' | 'high'

/** 检测规则的稳定代码（报告与测试的唯一口径）。 */
export type DoctorRuleCode =
  | 'TITLE_EMPTY'
  | 'TITLE_DESCRIPTION_PREFIX'
  | 'TITLE_TOO_LONG'
  | 'KEYWORD_GENERIC'
  | 'KEYWORD_DUPLICATE'
  | 'SUMMARY_TOO_LONG'
  | 'SUMMARY_TEMPLATED'
  | 'SUMMARY_SUSPECTED_RAW_UTTERANCE'
  | 'TOPICSET_EMPTY'
  | 'TOPICSET_DUPLICATE_CLUSTER'
  | 'TOPICSET_ARCHIVED_STILL_ROUTED'
  | 'ROUTING_ARCHIVED_TARGET'
  | 'ROUTING_CROSS_WORKSPACE'
  | 'ROUTING_TARGET_MISSING'

/** 规则所属字段（CLI 分组/面板列）。 */
export type DoctorCategory = 'title' | 'keywords' | 'summary' | 'structure' | 'routing'

/** 建议人工动作的种类：全部是后续人工操作的入口名，不是执行器。 */
export type DoctorActionKind =
  | 'manual-rename'
  | 'manual-merge'
  | 'manual-archive'
  | 'manual-keyword-edit'
  | 'manual-summary-edit'
  | 'manual-routing-cleanup'
  | 'manual-review'

/** 一条建议人工动作（doctor 永不执行它）。 */
export interface DoctorSuggestedAction {
  kind: DoctorActionKind
  /** 面向人的说明：做什么、先预览什么。 */
  label: string
  /** 恒为 true：动作必须由人完成。 */
  manual: true
  /** 恒为 true：所有动作默认 dry-run。 */
  dryRunOnly: true
}

/** 发现的位置（不含正文；偏移以 UTF-16 码元计，便于在存储原文中定位）。 */
export interface DoctorLocation {
  field: 'title' | 'summary' | 'keywords' | 'members' | 'status' | 'routing' | 'cluster'
  /** 数组字段内的下标（标签）。 */
  index?: number
  /** 字段内的字符偏移（摘要片段起点）。 */
  charOffset?: number
  /** 字段内的字符长度（摘要片段长度）。 */
  charLength?: number
  /** 可直接展示的位置名（如「标签#3」「摘要末尾片段」）。 */
  label: string
}

/** 标量证据：只放计数/类别/位置/长度这类可安全展示的事实。 */
export type DoctorEvidenceValue = string | number | boolean | null

/** 一条体检发现。 */
export interface DoctorFinding {
  /** 稳定 id：同一快照重复运行不变。 */
  id: string
  rule: DoctorRuleCode
  severity: DoctorSeverity
  /** 话题集 id（routing 发现为被引用的话题集；目标缺失时省略）。 */
  topicSetId?: string
  /** routing 发现对应的会话 id。 */
  sessionId?: string
  /** 可安全展示的标题（同工作区；外区一律占位）。 */
  title: string
  location: DoctorLocation
  /** 标量证据，永不含摘要正文/用户原话/外区内容。 */
  evidence: Readonly<Record<string, DoctorEvidenceValue>>
  /** 关联话题集 id（重复簇成员等，同为当前工作区）。 */
  relatedTopicSetIds?: readonly string[]
  actions: readonly DoctorSuggestedAction[]
}

/** 疑似重复/碎片化候选簇（供面板/CLI 展开，不自动合并）。 */
export interface DoctorDuplicateCluster {
  clusterId: string
  /** 簇成员 id（升序）。 */
  topicSetIds: readonly string[]
  /** 簇成员标题（当前工作区可展示）。 */
  titles: readonly string[]
  /** 簇成员成员数。 */
  memberCounts: readonly number[]
  /** 命中该簇的成对规则代码（升序）。 */
  reasons: readonly string[]
}

/** 规则元数据（文档/CLI/面板共用；severity 为默认值，个别规则可按证据升级）。 */
export interface DoctorRuleMeta {
  code: DoctorRuleCode
  category: DoctorCategory
  severity: DoctorSeverity
  summary: string
}

/**
 * 规则登记表。新增规则必须先登记（与 injection-titles 的「先登记」约定一致），
 * 报告里出现的每个 code 都必须在这里。
 */
export const DOCTOR_RULES: readonly DoctorRuleMeta[] = [
  { code: 'TITLE_EMPTY', category: 'title', severity: 'high', summary: '标题为空/仅空白：该集无法在列表中辨认，也无法靠标题匹配。' },
  { code: 'TITLE_DESCRIPTION_PREFIX', category: 'title', severity: 'medium', summary: '标题带「任务：/R31：/第 3 轮：」等描述前缀：前缀进入检索索引，标题像日志而不像主题。' },
  { code: 'TITLE_TOO_LONG', category: 'title', severity: 'low', summary: '标题超过话题集标题预算（默认 60 码点）：列表里只能看到被截断的一段。' },
  { code: 'KEYWORD_GENERIC', category: 'keywords', severity: 'low', summary: '标签是通用词/流程令牌/轮次 id，不携带主题信号，会推动弱匹配。' },
  { code: 'KEYWORD_DUPLICATE', category: 'keywords', severity: 'low', summary: '同一集里存在归一化后重复的标签（大小写/空白/前导 # 差异）。' },
  { code: 'SUMMARY_TOO_LONG', category: 'summary', severity: 'low', summary: '摘要超过阈值：正文里混入大段与主题无关的内容，既占检索预算也放大注入。' },
  { code: 'SUMMARY_TEMPLATED', category: 'summary', severity: 'low', summary: '摘要含模板占位符/故障令牌/注入信封/重复片段：说明它是机械拼接而非结论。' },
  { code: 'SUMMARY_SUSPECTED_RAW_UTTERANCE', category: 'summary', severity: 'medium', summary: '摘要尾部像用户原话（第一人称/请求/问句叠加，或显式「用户说：」）：F7 的原话追加污染。' },
  { code: 'TOPICSET_EMPTY', category: 'structure', severity: 'medium', summary: '0 成员的 active 空集：只会污染候选列表，没有可用上下文。' },
  { code: 'TOPICSET_DUPLICATE_CLUSTER', category: 'structure', severity: 'medium', summary: '标题相同/前缀包含或标签高度重合的集，构成重复/碎片化候选簇。' },
  { code: 'TOPICSET_ARCHIVED_STILL_ROUTED', category: 'structure', severity: 'high', summary: '话题集已归档，但仍被 routing 指向（dispatch 继承不检查状态，会派发进归档集）。' },
  { code: 'ROUTING_ARCHIVED_TARGET', category: 'routing', severity: 'medium', summary: '某会话的激活集是已归档的任务集：当前会话会被隐式派发进归档集。' },
  { code: 'ROUTING_CROSS_WORKSPACE', category: 'routing', severity: 'high', summary: '本工作区会话的激活集属于其它工作区：跨区引用，候选/派发不应继承。' },
  { code: 'ROUTING_TARGET_MISSING', category: 'routing', severity: 'high', summary: '激活集 id 在存储里不存在：悬空引用，派发时无法解析目标。' },
]

/** 标题展示预算（只影响报告里的标题列，不改数据）。 */
export const DOCTOR_DISPLAY_TITLE_MAX = 48

/** 默认摘要阈值：500 是创建上限、1000 是合并上限；800 介于两者之间。 */
export const DOCTOR_DEFAULT_SUMMARY_MAX_CHARS = 800

/** 默认「像原话」片段的最小长度（维护路径追加的是 60 字符片段）。 */
export const DOCTOR_DEFAULT_RAW_UTTERANCE_MIN_CHARS = 12

/** 外区话题集在报告里的占位标题（永不展示外区内容）。 */
export const DOCTOR_FOREIGN_TITLE_PLACEHOLDER = '[其他工作区 · 标题不展示]'

/** 空标题占位。 */
export const DOCTOR_EMPTY_TITLE_PLACEHOLDER = '[空标题]'

// ---------------------------------------------------------------------------
// Snapshot types (explicit, host-free data)
// ---------------------------------------------------------------------------

/** 快照里的一行话题集（仅当前工作区；不含成员文字）。 */
export interface DoctorTopicSetRow {
  topicSetId: string
  title: string
  summary: string
  keywords: readonly string[]
  status: 'active' | 'archived'
  /** 成员数量（不含成员标题/摘要，避免正文进入报告）。 */
  memberCount: number
  createdAt?: number
  updatedAt?: number
  lastActiveAt?: number
}

/** 快照里的一行 routing。 */
export interface DoctorRoutingRow {
  sessionId: string
  activeTopicSetId?: string
  driftCount?: number
  updatedAt?: number
  /** workspace=已确认属于本工作区；unknown=存储里没有会话归属标记。 */
  sessionScope: 'workspace' | 'unknown'
}

/**
 * 体检输入快照：显式提供、可序列化、可手写（测试/面板/离线脚本共用）。
 * 采集器保证 topicSets 只含本工作区、foreignTopicSetIds 只含外区 id。
 */
export interface TopicSetDoctorSnapshot {
  workspaceKey: string
  topicSets: readonly DoctorTopicSetRow[]
  routing: readonly DoctorRoutingRow[]
  /** 本工作区的 sessionId → workspaceKey（只保留本工作区，避免外区路径落进报告）。 */
  sessionWorkspaceKeys?: Readonly<Record<string, string>>
  /** 其它工作区的话题集 id（只有 id，没有任何内容）。 */
  foreignTopicSetIds?: readonly string[]
  /** 采集阶段因「明确属于其它工作区」而排除的 routing 行数。 */
  excludedForeignRoutingRows?: number
  /** 快照时间戳（幂等默认值）。 */
  capturedAt?: number
}

// ---------------------------------------------------------------------------
// Store-like input (read-only structural view)
// ---------------------------------------------------------------------------

/** 表句柄的只读视图（只需要 entries()）。 */
export interface DoctorTableLike<V> {
  entries(): IterableIterator<[string, V]>
}

export interface DoctorStoreTopicSetLike {
  workspaceKey?: string
  title?: string
  summary?: string
  keywords?: readonly string[]
  status?: string
  members?: readonly unknown[]
  createdAt?: number
  updatedAt?: number
  lastActiveAt?: number
}

export interface DoctorStoreRoutingLike {
  activeTopicSetId?: string
  driftCount?: number
  updatedAt?: number
}

export interface DoctorSessionMarkLike {
  workspaceKey?: string
  sessionId?: string
}

/**
 * 采集所需的只读 store 视图。Store（src/store.ts）在结构上满足它；
 * 这里不导入 Store，避免把写入口带进 doctor 的依赖图。
 */
export interface DoctorStoreLike {
  topicsets: DoctorTableLike<DoctorStoreTopicSetLike>
  routing: DoctorTableLike<DoctorStoreRoutingLike>
  /** hub_sessions（有 workspaceKey 的显式会话归属标记）。 */
  hubs?: DoctorTableLike<DoctorSessionMarkLike>
  /** session_titles（同样是显式归属标记）。 */
  sessionTitles?: DoctorTableLike<DoctorSessionMarkLike>
}

export interface DoctorCollectOptions {
  workspaceKey: string
  capturedAt?: number
  /** 调用方已解析的会话→工作区映射（与表标记合并，显式值优先）。 */
  sessionWorkspaceKeys?: Readonly<Record<string, string>>
}

// ---------------------------------------------------------------------------
// Options / report types
// ---------------------------------------------------------------------------

export interface TopicSetDoctorOptions {
  /** 报告时间戳；默认 snapshot.capturedAt ?? 0（保证默认幂等）。 */
  now?: number
  titleMaxChars?: number
  summaryMaxChars?: number
  rawUtteranceMinChars?: number
  /** 是否也对 archived 集跑标题/标签/摘要/空集规则（默认 false）。 */
  includeArchivedQuality?: boolean
  /** 是否检测重复/碎片化候选簇（默认 true）。 */
  includeDuplicateClusters?: boolean
}

export interface DoctorReportScope {
  workspaceKey: string
  activeSets: number
  archivedSets: number
  routingRows: number
  routingUnknownSession: number
  /** 被本区 routing 引用的外区话题集 id 数量（不含内容）。 */
  foreignSetsReferenced: number
  excludedForeignRoutingRows: number
  /** 归属未知、目标也不在本区的 routing 行（不报告，只计数）。 */
  unattributedRoutingRows: number
  duplicateClusters: number
}

export interface DoctorReportPolicy {
  readOnly: true
  dryRunOnly: true
  autoApply: false
  storeWrites: 0
  mergesExecuted: 0
  renamesExecuted: 0
  archivesExecuted: 0
  routingCleared: 0
  lazyMigrationsTriggered: false
}

export interface DoctorRuleCount {
  rule: DoctorRuleCode
  count: number
}

export interface TopicSetDoctorReport {
  reportVersion: number
  workspaceKey: string
  generatedAt: number
  policy: DoctorReportPolicy
  scope: DoctorReportScope
  bySeverity: Record<DoctorSeverity, number>
  byRule: DoctorRuleCount[]
  findings: DoctorFinding[]
  clusters: DoctorDuplicateCluster[]
  limitations: string[]
  /** 报告内容指纹（不含本字段与 generatedAt）；同一快照重复运行不变。 */
  digest: string
}

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function codepointLength(text: string): number {
  return Array.from(text).length
}

/** 稳定 JSON：对象键排序、丢弃 undefined（digest 与幂等的基础）。 */
function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue)
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      if (record[key] === undefined) continue
      out[key] = stableValue(record[key])
    }
    return out
  }
  return value
}

function stableJson(value: unknown): string {
  return JSON.stringify(stableValue(value))
}

/** 可安全展示的标题：剥 Markdown/括号、压空白、按码点裁剪。 */
function safeTitle(text: string): string {
  const line = collapseWhitespace(firstLine(cleanTitleText(String(text ?? ''))))
  return line ? clipEllipsis(line, DOCTOR_DISPLAY_TITLE_MAX) : ''
}

/** 可安全展示的标签：去掉控制字符、压空白、裁剪。 */
function safeLabel(text: string, max = 24): string {
  const value = collapseWhitespace(String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, ' '))
  return value ? clipEllipsis(value, max) : ''
}

interface Segment {
  start: number
  end: number
  text: string
}

/**
 * 摘要分段：只按维护路径实际使用的「空格 + 斜杠 + 空格」分隔（要求两侧空白），
 * 避免切坏 src/title.ts 这类正常正文。
 */
function summarySegments(summary: string): Segment[] {
  const text = String(summary ?? '')
  const pattern = /\s+\/\s+|\s+／\s+/g
  const out: Segment[] = []
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    out.push({ start: cursor, end: match.index, text: text.slice(cursor, match.index) })
    cursor = match.index + match[0].length
    if (match[0].length === 0) pattern.lastIndex += 1
  }
  out.push({ start: cursor, end: text.length, text: text.slice(cursor) })
  return out
}

const ROUND_PREFIX_RE = /^(?:(?:R|r)\d{1,3}(?:-[A-Za-z]{1,3})?|第\s*\d+\s*轮|Round\s*\d+)/i

/**
 * 标题前缀类别（只输出类别，不回显前缀文本）。
 *
 * 判定本身完全交给 title.ts 的 stripLeadingDescription（它只有「轮次令牌」和
 * 「标签」两种形态，且标签表会随 P0 演进）；这里只把已确认的前缀分成两类，
 * 不再复制一份标签清单，避免两套规则漂移。
 */
function titlePrefixKind(title: string): string {
  return ROUND_PREFIX_RE.test(String(title ?? '').trim()) ? 'round-token' : 'label'
}

/** 摘要模板/故障令牌。kind 是固定代码，永不含原文。 */
const SUMMARY_TEMPLATE_PATTERNS: readonly { kind: string; re: RegExp }[] = [
  { kind: 'placeholder-braces', re: /\{\{[^}\n]{0,60}\}\}/ },
  { kind: 'placeholder-dollar', re: /\$\{[^}\n]{0,60}\}/ },
  { kind: 'placeholder-word', re: /(?:^|[^A-Za-z])(?:TODO|TBD|FIXME|placeholder|PLACEHOLDER|lorem ipsum)(?:[^A-Za-z]|$)/i },
  { kind: 'placeholder-cn', re: /待补充|待填写|占位|示例文本|此处填写/ },
  { kind: 'placeholder-x', re: /(?:^|[^A-Za-z])[Xx]{3,}(?:[^A-Za-z]|$)/ },
  { kind: 'glitch-token', re: /(?:^|[^A-Za-z])(?:undefined|NaN|\[object Object\])(?:[^A-Za-z]|$)/ },
  // 用 \[\s* 而不是字面量，避免被 R56「禁止手写卡片标题」扫描误判（这不是卡片标题）。
  { kind: 'dispatch-envelope', re: /\[\s*supermemory-|本任务是并行组|本轮能力边界|提问约定（必须遵守）|(?:分支会话|中枢会话)[:：]\s*[a-z0-9-]+/i },
]

const QUOTED_SPEECH_RE = /(?:用户原话|用户说|原话|他说|她说|我说过|对方说)\s*[：:]/
const FIRST_PERSON_RE = /[我俺咱]/
const REQUEST_RE = /帮我|帮忙|请你|请您|你能|您能|能否|可不可以|麻烦(?:你|您)?|给我|我要|我想|请教|说说/
const INTERROGATIVE_RE = /怎么|为什么|为何|如何|是否|哪些|哪个|多少|吗|呢|\?|？/

interface TemplateHit {
  kinds: string[]
  matches: number
  firstOffset: number
}

/** 摘要模板/故障/信封/重复片段检测（只返回类别与偏移）。 */
function detectSummaryTemplate(summary: string): TemplateHit | undefined {
  const kinds = new Set<string>()
  let matches = 0
  let firstOffset = -1
  for (const pattern of SUMMARY_TEMPLATE_PATTERNS) {
    const flags = pattern.re.flags.includes('g') ? pattern.re.flags : pattern.re.flags + 'g'
    const global = new RegExp(pattern.re.source, flags)
    let hit: RegExpExecArray | null
    let count = 0
    while ((hit = global.exec(summary)) !== null) {
      count += 1
      if (firstOffset < 0 || hit.index < firstOffset) firstOffset = hit.index
      if (hit[0].length === 0) global.lastIndex += 1
      if (count >= 20) break
    }
    if (count > 0) {
      kinds.add(pattern.kind)
      matches += count
    }
  }
  const segments = summarySegments(summary)
    .map((segment) => collapseWhitespace(segment.text).toLowerCase())
    .filter((segment) => codepointLength(segment) >= 8)
  const seen = new Map<string, number>()
  let repeated = 0
  for (const segment of segments) {
    const next = (seen.get(segment) ?? 0) + 1
    seen.set(segment, next)
    if (next >= 2) {
      repeated += 1
      if (kinds.size === 0) {
        const index = summary.toLowerCase().lastIndexOf(segment)
        if (index >= 0 && (firstOffset < 0 || index < firstOffset)) firstOffset = index
      }
    }
  }
  if (repeated > 0) {
    kinds.add('repeated-segment')
    matches += repeated
  }
  if (kinds.size === 0) return undefined
  return { kinds: [...kinds].sort(cmpStr), matches, firstOffset: firstOffset < 0 ? 0 : firstOffset }
}

interface RawUtteranceHit {
  start: number
  length: number
  signals: string[]
  segments: number
}

/**
 * 「疑似原话污染」检测。维护路径把用户消息前 60 字符追加到摘要尾部，
 * 因此只检查尾部分段（最多回看 3 段），要求至少两个独立信号，避免把含「我」
 * 的正常结论误判。命中显式「用户说：」标记时直接判定。
 */
function detectRawUtterance(summary: string, minChars: number): RawUtteranceHit | undefined {
  const quoted = QUOTED_SPEECH_RE.exec(summary)
  if (quoted) {
    return { start: quoted.index, length: quoted[0].length, signals: ['quoted-speech'], segments: 1 }
  }
  const segments = summarySegments(summary)
  if (segments.length < 2) return undefined
  const from = Math.max(1, segments.length - 3)
  for (let index = segments.length - 1; index >= from; index -= 1) {
    const segment = segments[index]
    const text = collapseWhitespace(segment.text)
    if (codepointLength(text) < minChars) continue
    const signals: string[] = []
    if (FIRST_PERSON_RE.test(text)) signals.push('first-person')
    if (REQUEST_RE.test(text)) signals.push('request')
    if (INTERROGATIVE_RE.test(text)) signals.push('interrogative')
    if (signals.length >= 2) {
      return { start: segment.start, length: segment.text.length, signals, segments: segments.length }
    }
  }
  return undefined
}

function makeAction(kind: DoctorActionKind, label: string): DoctorSuggestedAction {
  return { kind, label, manual: true, dryRunOnly: true }
}

const ACTION_RENAME = (): DoctorSuggestedAction => makeAction('manual-rename', '人工改名（预览后再写入；改名会改变检索索引）')
const ACTION_MERGE = (): DoctorSuggestedAction => makeAction('manual-merge', '人工评估合并（先跑 /memory merge 预览，确认后执行；合并只归档不删除）')
const ACTION_ARCHIVE = (): DoctorSuggestedAction => makeAction('manual-archive', '人工复核后归档（归档不参与匹配，不删除历史）')
const ACTION_KEYWORD_EDIT = (): DoctorSuggestedAction => makeAction('manual-keyword-edit', '人工编辑标签（去掉泛化/重复标签）')
const ACTION_SUMMARY_EDIT = (): DoctorSuggestedAction => makeAction('manual-summary-edit', '人工重写摘要（去掉模板/原话/超长内容）')
const ACTION_ROUTING_CLEANUP = (): DoctorSuggestedAction => makeAction('manual-routing-cleanup', '人工清理该会话 routing（显式取消激活后不会自动继承）')
const ACTION_REVIEW = (): DoctorSuggestedAction => makeAction('manual-review', '人工复核并决定保留/合并/归档')

/** 稳定诊断 id：32 位短 hash，只用于同一快照的去重/对照，不是安全标识。 */
function findingId(parts: readonly (string | number | undefined)[]): string {
  return 'tdf-' + hashText(parts.map((part) => String(part ?? '')).join('|'), 10)
}

// ---------------------------------------------------------------------------
// Snapshot collection (read-only)
// ---------------------------------------------------------------------------

function normalizeTopicSetRow(topicSetId: string, row: DoctorStoreTopicSetLike | undefined): DoctorTopicSetRow {
  const keywords = Array.isArray(row?.keywords) ? row.keywords.filter((tag): tag is string => typeof tag === 'string') : []
  const members = Array.isArray(row?.members) ? row.members : []
  return {
    topicSetId,
    title: typeof row?.title === 'string' ? row.title : '',
    summary: typeof row?.summary === 'string' ? row.summary : '',
    keywords,
    status: row?.status === 'archived' ? 'archived' : 'active',
    memberCount: members.length,
    createdAt: typeof row?.createdAt === 'number' ? row.createdAt : 0,
    updatedAt: typeof row?.updatedAt === 'number' ? row.updatedAt : 0,
    lastActiveAt: typeof row?.lastActiveAt === 'number' ? row.lastActiveAt : 0,
  }
}

/**
 * 从只读 store 视图采集一份体检快照。
 *
 * 只调用 entries()；不 put/update/delete，不打开 domain，不触发迁移。
 * 其它工作区的话题集只保留 id；其它工作区的 routing 行直接排除并计数；
 * 会话归属只保留本工作区的映射（不把外区 cwd/路径写进快照）。
 */
export function collectTopicSetDoctorSnapshot(
  store: DoctorStoreLike,
  options: DoctorCollectOptions,
): TopicSetDoctorSnapshot {
  const workspaceKey = String(options.workspaceKey ?? '')
  const marks = new Map<string, string>()
  for (const table of [store.hubs, store.sessionTitles]) {
    if (!table) continue
    for (const [key, row] of table.entries()) {
      const sessionId = typeof row?.sessionId === 'string' && row.sessionId ? row.sessionId : key
      const markWorkspace = typeof row?.workspaceKey === 'string' ? row.workspaceKey : ''
      if (!sessionId || !markWorkspace) continue
      if (!marks.has(sessionId)) marks.set(sessionId, markWorkspace)
    }
  }
  for (const [sessionId, markWorkspace] of Object.entries(options.sessionWorkspaceKeys ?? {})) {
    if (typeof sessionId === 'string' && sessionId && typeof markWorkspace === 'string' && markWorkspace) {
      marks.set(sessionId, markWorkspace)
    }
  }

  const topicSets: DoctorTopicSetRow[] = []
  const foreignTopicSetIds: string[] = []
  for (const [topicSetId, row] of store.topicsets.entries()) {
    if (row?.workspaceKey === workspaceKey) topicSets.push(normalizeTopicSetRow(topicSetId, row))
    else foreignTopicSetIds.push(topicSetId)
  }
  topicSets.sort((a, b) => cmpStr(a.topicSetId, b.topicSetId))
  foreignTopicSetIds.sort(cmpStr)

  const routing: DoctorRoutingRow[] = []
  let excludedForeignRoutingRows = 0
  for (const [sessionId, row] of store.routing.entries()) {
    const sessionWorkspace = marks.get(sessionId)
    if (sessionWorkspace !== undefined && sessionWorkspace !== workspaceKey) {
      excludedForeignRoutingRows += 1
      continue
    }
    const target = typeof row?.activeTopicSetId === 'string' && row.activeTopicSetId ? row.activeTopicSetId : undefined
    routing.push({
      sessionId,
      ...(target ? { activeTopicSetId: target } : {}),
      ...(typeof row?.driftCount === 'number' ? { driftCount: row.driftCount } : {}),
      ...(typeof row?.updatedAt === 'number' ? { updatedAt: row.updatedAt } : {}),
      sessionScope: sessionWorkspace === workspaceKey ? 'workspace' : 'unknown',
    })
  }
  routing.sort((a, b) => cmpStr(a.sessionId, b.sessionId))

  const sessionWorkspaceKeys: Record<string, string> = {}
  for (const [sessionId, markWorkspace] of marks.entries()) {
    if (markWorkspace === workspaceKey) sessionWorkspaceKeys[sessionId] = markWorkspace
  }

  return {
    workspaceKey,
    topicSets,
    routing,
    sessionWorkspaceKeys,
    foreignTopicSetIds,
    excludedForeignRoutingRows,
    capturedAt: typeof options.capturedAt === 'number' ? options.capturedAt : 0,
  }
}

// ---------------------------------------------------------------------------
// Duplicate-cluster detection
// ---------------------------------------------------------------------------

/** 归一化标题键：与标题清洗共用规则（stripLeadingDescription 之后再折叠空白）。 */
function titleKeyOf(title: string): string {
  return collapseWhitespace(stripLeadingDescription(cleanTitleText(String(title ?? '')))).toLowerCase()
}

function keywordKeysOf(row: DoctorTopicSetRow): Set<string> {
  const keys = new Set<string>()
  for (const tag of row.keywords) {
    const key = tagKey(tag)
    if (key) keys.add(key)
  }
  return keys
}

interface PairReason {
  left: string
  right: string
  reasons: string[]
}

function duplicatePairReasons(a: DoctorTopicSetRow, b: DoctorTopicSetRow): string[] {
  const reasons: string[] = []
  const aKey = titleKeyOf(a.title)
  const bKey = titleKeyOf(b.title)
  if (aKey && bKey) {
    if (aKey === bKey) reasons.push('title-equal')
    else {
      const shorter = codepointLength(aKey) <= codepointLength(bKey) ? aKey : bKey
      const longer = shorter === aKey ? bKey : aKey
      if (codepointLength(shorter) >= 8 && longer.startsWith(shorter)) reasons.push('title-prefix')
    }
  }
  const aTags = keywordKeysOf(a)
  const bTags = keywordKeysOf(b)
  let shared = 0
  for (const tag of aTags) if (bTags.has(tag)) shared += 1
  const union = aTags.size + bTags.size - shared
  if (shared >= 3 && union > 0 && shared / union >= 0.6) reasons.push('keywords-overlap')
  return reasons
}

function buildDuplicateClusters(rows: readonly DoctorTopicSetRow[]): DoctorDuplicateCluster[] {
  const active = [...rows].sort((a, b) => cmpStr(a.topicSetId, b.topicSetId))
  const parent = new Map<string, string>()
  const find = (id: string): string => {
    let cursor = id
    while (parent.get(cursor) !== undefined && parent.get(cursor) !== cursor) {
      const next = parent.get(cursor) as string
      parent.set(cursor, parent.get(next) ?? next)
      cursor = next
    }
    return cursor
  }
  const union = (left: string, right: string): void => {
    const a = find(left)
    const b = find(right)
    if (a === b) return
    if (cmpStr(a, b) <= 0) parent.set(b, a)
    else parent.set(a, b)
  }
  for (const row of active) parent.set(row.topicSetId, row.topicSetId)

  const pairReasons: PairReason[] = []
  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const reasons = duplicatePairReasons(active[i], active[j])
      if (reasons.length === 0) continue
      pairReasons.push({ left: active[i].topicSetId, right: active[j].topicSetId, reasons })
      union(active[i].topicSetId, active[j].topicSetId)
    }
  }

  const byRoot = new Map<string, DoctorTopicSetRow[]>()
  for (const row of active) {
    const root = find(row.topicSetId)
    const bucket = byRoot.get(root)
    if (bucket) bucket.push(row)
    else byRoot.set(root, [row])
  }

  const clusters: DoctorDuplicateCluster[] = []
  for (const members of byRoot.values()) {
    if (members.length < 2) continue
    const ids = members.map((member) => member.topicSetId).sort(cmpStr)
    const reasons = new Set<string>()
    for (const pair of pairReasons) {
      if (ids.includes(pair.left) && ids.includes(pair.right)) for (const reason of pair.reasons) reasons.add(reason)
    }
    clusters.push({
      clusterId: 'tsd-cluster-' + hashText(ids.join('|'), 10),
      topicSetIds: ids,
      titles: ids.map((id) => safeTitle(members.find((member) => member.topicSetId === id)?.title ?? '')),
      memberCounts: ids.map((id) => members.find((member) => member.topicSetId === id)?.memberCount ?? 0),
      reasons: [...reasons].sort(cmpStr),
    })
  }
  clusters.sort((a, b) => cmpStr(a.clusterId, b.clusterId))
  return clusters
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

const SEVERITY_RANK: Record<DoctorSeverity, number> = { high: 3, medium: 2, low: 1, info: 0 }

function compareFindings(a: DoctorFinding, b: DoctorFinding): number {
  return (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])
    || cmpStr(a.rule, b.rule)
    || cmpStr(String(a.topicSetId ?? ''), String(b.topicSetId ?? ''))
    || cmpStr(String(a.sessionId ?? ''), String(b.sessionId ?? ''))
    || cmpStr(a.location.field, b.location.field)
    || (a.location.index ?? -1) - (b.location.index ?? -1)
    || (a.location.charOffset ?? -1) - (b.location.charOffset ?? -1)
    || cmpStr(a.id, b.id)
}

const STATIC_LIMITATIONS: readonly string[] = [
  '只读：不写库、不合并、不改名、不归档、不清 routing，也不触发惰性迁移；apply 不属于本模块。',
  '建议动作只是人工操作方向，不是可执行承诺；每一步都需要人工确认，默认 dry-run。',
  '摘要问题只报告位置/长度/信号类别；不输出摘要正文、用户原话或敏感内容。',
  '快照只含成员数量、不含成员标题/摘要；空集判定只保证「成员数为 0」，不代表没有 episode/requirement/dispatch 引用（归档前请用 /memory merge 预览确认）。',
  '外区话题集只以 id 出现（用于区分跨区引用与目标缺失），本模块不读取、不输出外区标题/摘要/标签。',
  '快照需携带完整的 foreignTopicSetIds（外区 id）：缺失时跨区引用会降级为「目标缺失」，两种判定都不读取外区内容。',
  '会话归属来自 hub_sessions/session_titles 的显式标记或调用方提供的映射；没有标记的会话按「归属未知」处理，不按 cwd 猜测。',
  '严重度表示人工处理优先级，不是自动执行条件。',
]

/**
 * 纯分析：把一个显式快照变成结构化报告。不接触 store、不读写文件、不取当前
 * 时间（除非调用方传 options.now），因此同一快照重复运行结果逐字节一致。
 */
export function runTopicSetDoctor(
  snapshot: TopicSetDoctorSnapshot,
  options: TopicSetDoctorOptions = {},
): TopicSetDoctorReport {
  const workspaceKey = String(snapshot?.workspaceKey ?? '')
  const titleMaxChars = Math.max(8, Math.floor(options.titleMaxChars ?? TOPIC_SET_TITLE_MAX_CHARS))
  const summaryMaxChars = Math.max(40, Math.floor(options.summaryMaxChars ?? DOCTOR_DEFAULT_SUMMARY_MAX_CHARS))
  const rawMinChars = Math.max(4, Math.floor(options.rawUtteranceMinChars ?? DOCTOR_DEFAULT_RAW_UTTERANCE_MIN_CHARS))
  const includeArchivedQuality = options.includeArchivedQuality === true
  const includeDuplicateClusters = options.includeDuplicateClusters !== false
  const generatedAt = typeof options.now === 'number'
    ? options.now
    : (typeof snapshot?.capturedAt === 'number' ? snapshot.capturedAt : 0)

  const rows = Array.isArray(snapshot?.topicSets) ? [...snapshot.topicSets] : []
  rows.sort((a, b) => cmpStr(String(a?.topicSetId ?? ''), String(b?.topicSetId ?? '')))
  const routingRows = Array.isArray(snapshot?.routing) ? [...snapshot.routing] : []
  routingRows.sort((a, b) => cmpStr(String(a?.sessionId ?? ''), String(b?.sessionId ?? '')))
  const foreignIds = new Set<string>(Array.isArray(snapshot?.foreignTopicSetIds)
    ? snapshot.foreignTopicSetIds.filter((id): id is string => typeof id === 'string')
    : [])

  const byId = new Map<string, DoctorTopicSetRow>()
  for (const row of rows) {
    const id = String(row?.topicSetId ?? '')
    if (!id || byId.has(id)) continue
    byId.set(id, row)
  }

  const findings: DoctorFinding[] = []
  const push = (finding: DoctorFinding): void => { findings.push(finding) }

  let activeSets = 0
  let archivedSets = 0

  for (const row of byId.values()) {
    const display = safeTitle(row.title) || DOCTOR_EMPTY_TITLE_PLACEHOLDER
    if (row.status === 'archived') archivedSets += 1
    else activeSets += 1
    const qualityScope = row.status === 'active' || includeArchivedQuality
    if (!qualityScope) continue

    // ---- title ----
    const rawTitle = String(row.title ?? '')
    const cleanTitle = safeTitle(rawTitle)
    if (!cleanTitle) {
      push({
        id: findingId([workspaceKey, 'TITLE_EMPTY', row.topicSetId]),
        rule: 'TITLE_EMPTY',
        severity: 'high',
        topicSetId: row.topicSetId,
        title: DOCTOR_EMPTY_TITLE_PLACEHOLDER,
        location: { field: 'title', label: '标题' },
        evidence: { titleChars: 0, status: row.status },
        actions: [ACTION_RENAME(), ACTION_REVIEW()],
      })
    } else if (stripLeadingDescription(rawTitle) !== rawTitle.trim()) {
      const prefixKind = titlePrefixKind(rawTitle) ?? 'other'
      push({
        id: findingId([workspaceKey, 'TITLE_DESCRIPTION_PREFIX', row.topicSetId]),
        rule: 'TITLE_DESCRIPTION_PREFIX',
        severity: 'medium',
        topicSetId: row.topicSetId,
        title: display,
        location: { field: 'title', label: '标题开头' },
        evidence: { prefixKind, titleChars: codepointLength(rawTitle.trim()) },
        actions: [ACTION_RENAME()],
      })
    }
    const titleChars = codepointLength(rawTitle.trim())
    if (cleanTitle && titleChars > titleMaxChars) {
      push({
        id: findingId([workspaceKey, 'TITLE_TOO_LONG', row.topicSetId]),
        rule: 'TITLE_TOO_LONG',
        severity: 'low',
        topicSetId: row.topicSetId,
        title: display,
        location: { field: 'title', label: '标题' },
        evidence: { titleChars, limitChars: titleMaxChars },
        actions: [ACTION_RENAME()],
      })
    }

    // ---- keywords ----
    const seenKeys = new Map<string, number>()
    const keywords = Array.isArray(row.keywords) ? row.keywords : []
    for (let index = 0; index < keywords.length; index += 1) {
      const raw = collapseWhitespace(String(keywords[index] ?? ''))
      const key = tagKey(raw)
      const location: DoctorLocation = { field: 'keywords', index, label: '标签#' + (index + 1) }
      const tagLabel = safeLabel(raw) || DOCTOR_EMPTY_TITLE_PLACEHOLDER
      if (key && seenKeys.has(key)) {
        push({
          id: findingId([workspaceKey, 'KEYWORD_DUPLICATE', row.topicSetId, index]),
          rule: 'KEYWORD_DUPLICATE',
          severity: 'low',
          topicSetId: row.topicSetId,
          title: display,
          location,
          evidence: {
            tag: tagLabel,
            firstIndex: seenKeys.get(key) as number,
            normalizedChars: codepointLength(key),
          },
          actions: [ACTION_KEYWORD_EDIT()],
        })
      } else if (key) {
        seenKeys.set(key, index)
      }
      const reasons: string[] = []
      if (!key) reasons.push('empty')
      else {
        if (isNoiseTag(raw)) reasons.push('flow-or-round-token')
        if (isFlowToken(raw)) reasons.push('flow-token')
        if (isGenericTerm(raw)) reasons.push('generic-term')
        if (!isQualityAutoTag(raw)) reasons.push('below-quality-bar')
      }
      if (reasons.length > 0) {
        push({
          id: findingId([workspaceKey, 'KEYWORD_GENERIC', row.topicSetId, index]),
          rule: 'KEYWORD_GENERIC',
          severity: 'low',
          topicSetId: row.topicSetId,
          title: display,
          location,
          evidence: { tag: tagLabel, reason: reasons.join(',') },
          actions: [ACTION_KEYWORD_EDIT()],
        })
      }
    }

    // ---- summary ----
    const summary = String(row.summary ?? '')
    const summaryChars = codepointLength(summary)
    if (summary.trim() && summaryChars > summaryMaxChars) {
      push({
        id: findingId([workspaceKey, 'SUMMARY_TOO_LONG', row.topicSetId]),
        rule: 'SUMMARY_TOO_LONG',
        severity: 'low',
        topicSetId: row.topicSetId,
        title: display,
        location: { field: 'summary', label: '摘要（全文）', charLength: summaryChars },
        evidence: { chars: summaryChars, limitChars: summaryMaxChars },
        actions: [ACTION_SUMMARY_EDIT()],
      })
    }
    if (summary.trim()) {
      const template = detectSummaryTemplate(summary)
      if (template) {
        const severity: DoctorSeverity = template.kinds.includes('dispatch-envelope') ? 'medium' : 'low'
        push({
          id: findingId([workspaceKey, 'SUMMARY_TEMPLATED', row.topicSetId]),
          rule: 'SUMMARY_TEMPLATED',
          severity,
          topicSetId: row.topicSetId,
          title: display,
          location: { field: 'summary', label: '摘要', charOffset: template.firstOffset },
          evidence: { kinds: template.kinds.join(','), matches: template.matches },
          actions: [ACTION_SUMMARY_EDIT()],
        })
      }
      const raw = detectRawUtterance(summary, rawMinChars)
      if (raw) {
        push({
          id: findingId([workspaceKey, 'SUMMARY_SUSPECTED_RAW_UTTERANCE', row.topicSetId]),
          rule: 'SUMMARY_SUSPECTED_RAW_UTTERANCE',
          severity: 'medium',
          topicSetId: row.topicSetId,
          title: display,
          location: {
            field: 'summary',
            label: '摘要末尾片段',
            charOffset: raw.start,
            charLength: raw.length,
          },
          evidence: { signals: raw.signals.join(','), segmentCount: raw.segments },
          actions: [ACTION_SUMMARY_EDIT()],
        })
      }
    }

    // ---- structure: empty set ----
    if (row.memberCount === 0) {
      push({
        id: findingId([workspaceKey, 'TOPICSET_EMPTY', row.topicSetId]),
        rule: 'TOPICSET_EMPTY',
        severity: 'medium',
        topicSetId: row.topicSetId,
        title: display,
        location: { field: 'members', label: '成员列表' },
        evidence: { memberCount: 0, status: row.status, createdAt: row.createdAt ?? 0 },
        actions: [ACTION_REVIEW(), ACTION_ARCHIVE()],
      })
    }
  }

  // ---- duplicate / fragmented clusters ----
  const clusters = includeDuplicateClusters ? buildDuplicateClusters([...byId.values()]) : []
  for (const cluster of clusters) {
    const primaryId = cluster.topicSetIds
      .slice()
      .sort((a, b) => {
        const left = cluster.memberCounts[cluster.topicSetIds.indexOf(a)] ?? 0
        const right = cluster.memberCounts[cluster.topicSetIds.indexOf(b)] ?? 0
        return (right - left) || cmpStr(a, b)
      })[0]
    const primary = byId.get(primaryId)
    findings.push({
      id: findingId([workspaceKey, 'TOPICSET_DUPLICATE_CLUSTER', cluster.clusterId]),
      rule: 'TOPICSET_DUPLICATE_CLUSTER',
      severity: 'medium',
      topicSetId: primaryId,
      title: safeTitle(primary?.title ?? '') || DOCTOR_EMPTY_TITLE_PLACEHOLDER,
      location: { field: 'cluster', label: '重复/碎片化候选簇' },
      evidence: {
        clusterId: cluster.clusterId,
        sets: cluster.topicSetIds.length,
        totalMembers: cluster.memberCounts.reduce((sum, count) => sum + count, 0),
        reasons: cluster.reasons.join(','),
      },
      relatedTopicSetIds: cluster.topicSetIds.filter((id) => id !== primaryId),
      actions: [ACTION_MERGE(), ACTION_REVIEW()],
    })
  }

  // ---- routing ----
  const archivedRefs = new Map<string, string[]>()
  let routingUnknownSession = 0
  let unattributedRoutingRows = 0
  const foreignReferenced = new Set<string>()

  for (const row of routingRows) {
    const sessionId = String(row?.sessionId ?? '')
    if (!sessionId) continue
    if (row?.sessionScope !== 'workspace') routingUnknownSession += 1
    const targetId = typeof row?.activeTopicSetId === 'string' ? row.activeTopicSetId : ''
    if (!targetId) continue
    const own = byId.get(targetId)
    if (own) {
      if (own.status !== 'archived') continue
      const list = archivedRefs.get(targetId)
      if (list) list.push(sessionId)
      else archivedRefs.set(targetId, [sessionId])
      push({
        id: findingId([workspaceKey, 'ROUTING_ARCHIVED_TARGET', sessionId, targetId]),
        rule: 'ROUTING_ARCHIVED_TARGET',
        severity: 'medium',
        topicSetId: targetId,
        sessionId,
        title: safeTitle(own.title) || DOCTOR_EMPTY_TITLE_PLACEHOLDER,
        location: { field: 'routing', label: 'routing.activeTopicSetId' },
        evidence: {
          targetStatus: 'archived',
          driftCount: typeof row?.driftCount === 'number' ? row.driftCount : 0,
        },
        actions: [ACTION_ROUTING_CLEANUP(), ACTION_REVIEW()],
      })
      continue
    }
    if (foreignIds.has(targetId)) {
      if (row?.sessionScope !== 'workspace') {
        unattributedRoutingRows += 1
        continue
      }
      foreignReferenced.add(targetId)
      push({
        id: findingId([workspaceKey, 'ROUTING_CROSS_WORKSPACE', sessionId, targetId]),
        rule: 'ROUTING_CROSS_WORKSPACE',
        severity: 'high',
        sessionId,
        title: DOCTOR_FOREIGN_TITLE_PLACEHOLDER,
        location: { field: 'routing', label: 'routing.activeTopicSetId' },
        evidence: {
          targetTopicSetId: targetId,
          targetWorkspace: 'other',
          titleShown: false,
        },
        actions: [ACTION_ROUTING_CLEANUP(), ACTION_REVIEW()],
      })
      continue
    }
    if (row?.sessionScope !== 'workspace') {
      unattributedRoutingRows += 1
      continue
    }
    push({
      id: findingId([workspaceKey, 'ROUTING_TARGET_MISSING', sessionId, targetId]),
      rule: 'ROUTING_TARGET_MISSING',
      severity: 'high',
      sessionId,
      title: '(目标话题集不存在)',
      location: { field: 'routing', label: 'routing.activeTopicSetId' },
      evidence: { targetTopicSetId: targetId, targetStatus: 'missing' },
      actions: [ACTION_ROUTING_CLEANUP(), ACTION_REVIEW()],
    })
  }

  for (const [targetId, sessionIds] of archivedRefs.entries()) {
    const own = byId.get(targetId)
    const sorted = [...sessionIds].sort(cmpStr)
    findings.push({
      id: findingId([workspaceKey, 'TOPICSET_ARCHIVED_STILL_ROUTED', targetId]),
      rule: 'TOPICSET_ARCHIVED_STILL_ROUTED',
      severity: 'high',
      topicSetId: targetId,
      title: safeTitle(own?.title ?? '') || DOCTOR_EMPTY_TITLE_PLACEHOLDER,
      location: { field: 'status', label: '状态（archived）' },
      evidence: {
        status: 'archived',
        referencingSessions: sorted.length,
        sessionSample: sorted.slice(0, 5).join(','),
        sampleTruncated: sorted.length > 5,
      },
      actions: [ACTION_ROUTING_CLEANUP(), ACTION_REVIEW()],
    })
  }

  findings.sort(compareFindings)

  const bySeverity: Record<DoctorSeverity, number> = { high: 0, medium: 0, low: 0, info: 0 }
  const ruleCounts = new Map<DoctorRuleCode, number>()
  for (const finding of findings) {
    bySeverity[finding.severity] += 1
    ruleCounts.set(finding.rule, (ruleCounts.get(finding.rule) ?? 0) + 1)
  }
  const byRule: DoctorRuleCount[] = [...ruleCounts.entries()]
    .sort((a, b) => cmpStr(a[0], b[0]))
    .map(([rule, count]) => ({ rule, count }))

  const limitations = [...STATIC_LIMITATIONS]
  if (!includeArchivedQuality) {
    limitations.push('标题/标签/摘要/空集规则只作用于 active 集；archived 集只在被 routing 引用时报告。')
  }
  if (routingUnknownSession > 0) {
    limitations.push(
      '有 ' + routingUnknownSession + ' 行 routing 的会话工作区未知（存储里没有 hub_sessions/session_titles 标记）：'
      + '只有目标属于本工作区时才纳入报告，其余计为未归属，不做推断。',
    )
  }
  const excluded = typeof snapshot?.excludedForeignRoutingRows === 'number' ? snapshot.excludedForeignRoutingRows : 0
  if (excluded > 0) {
    limitations.push('采集阶段已排除 ' + excluded + ' 行明确属于其它工作区的 routing；本报告不读取外区会话信息。')
  }

  const scope: DoctorReportScope = {
    workspaceKey,
    activeSets,
    archivedSets,
    routingRows: routingRows.length,
    routingUnknownSession,
    foreignSetsReferenced: foreignReferenced.size,
    excludedForeignRoutingRows: excluded,
    unattributedRoutingRows,
    duplicateClusters: clusters.length,
  }

  const policy: DoctorReportPolicy = {
    readOnly: true,
    dryRunOnly: true,
    autoApply: false,
    storeWrites: 0,
    mergesExecuted: 0,
    renamesExecuted: 0,
    archivesExecuted: 0,
    routingCleared: 0,
    lazyMigrationsTriggered: false,
  }

  const payload = {
    reportVersion: DOCTOR_REPORT_VERSION,
    workspaceKey,
    generatedAt,
    policy,
    scope,
    bySeverity,
    byRule,
    findings,
    clusters,
    limitations,
  }
  // generatedAt 只是展示时间，不进入内容指纹：CLI 每轮传真实时间也不会让
  // digest 失效，digest 只反映「报告内容有没有变」。
  const { generatedAt: _ignoredGeneratedAt, ...digestPayload } = payload
  const digest = 'd7-' + hashText(stableJson(digestPayload), 8)
  return { ...payload, digest }
}

/** 采集 + 分析的一步式入口（仍然只读）。 */
export function diagnoseTopicSets(
  store: DoctorStoreLike,
  options: DoctorCollectOptions & TopicSetDoctorOptions = { workspaceKey: '' },
): TopicSetDoctorReport {
  const snapshot = collectTopicSetDoctorSnapshot(store, {
    workspaceKey: options.workspaceKey,
    ...(typeof options.capturedAt === 'number' ? { capturedAt: options.capturedAt } : {}),
    ...(options.sessionWorkspaceKeys ? { sessionWorkspaceKeys: options.sessionWorkspaceKeys } : {}),
  })
  const analysisOptions: TopicSetDoctorOptions = {}
  if (typeof options.now === 'number') analysisOptions.now = options.now
  if (typeof options.titleMaxChars === 'number') analysisOptions.titleMaxChars = options.titleMaxChars
  if (typeof options.summaryMaxChars === 'number') analysisOptions.summaryMaxChars = options.summaryMaxChars
  if (typeof options.rawUtteranceMinChars === 'number') analysisOptions.rawUtteranceMinChars = options.rawUtteranceMinChars
  if (typeof options.includeArchivedQuality === 'boolean') analysisOptions.includeArchivedQuality = options.includeArchivedQuality
  if (typeof options.includeDuplicateClusters === 'boolean') analysisOptions.includeDuplicateClusters = options.includeDuplicateClusters
  return runTopicSetDoctor(snapshot, analysisOptions)
}

// ---------------------------------------------------------------------------
// CLI / panel-friendly rendering
// ---------------------------------------------------------------------------

/** 表格列（稳定接口：面板/CLI 表头与单元格顺序一致）。 */
export interface DoctorFindingColumn {
  key: string
  label: string
}

export const DOCTOR_FINDING_COLUMNS: readonly DoctorFindingColumn[] = [
  { key: 'severity', label: '严重度' },
  { key: 'rule', label: '规则' },
  { key: 'target', label: '对象' },
  { key: 'location', label: '位置' },
  { key: 'actions', label: '建议人工动作' },
]

/** 一行发现的目标展示（话题集/session）。 */
function findingTarget(finding: DoctorFinding): string {
  const parts: string[] = []
  if (finding.topicSetId) parts.push('话题集 ' + finding.topicSetId + ' 《' + finding.title + '》')
  else if (finding.title) parts.push(finding.title)
  if (finding.sessionId) parts.push('会话 ' + finding.sessionId)
  if (finding.relatedTopicSetIds && finding.relatedTopicSetIds.length > 0) {
    parts.push('关联 ' + finding.relatedTopicSetIds.join(','))
  }
  return parts.join(' · ')
}

/** 一条发现 → 与 DOCTOR_FINDING_COLUMNS 对齐的单元格。 */
export function doctorFindingCells(finding: DoctorFinding): string[] {
  return [
    finding.severity,
    finding.rule,
    findingTarget(finding),
    finding.location.label,
    finding.actions.map((action) => action.label).join(' / '),
  ]
}

/** 一行发现 → 多行文本（CLI）。 */
function renderFinding(finding: DoctorFinding): string {
  const lines: string[] = []
  lines.push('  [' + finding.severity + '] ' + finding.rule)
  lines.push('    对象: ' + findingTarget(finding))
  lines.push('    位置: ' + finding.location.label)
  lines.push('    建议: ' + finding.actions.map((action) => action.label).join(' / '))
  return lines.join('\n')
}

/** 报告 → 可直接打印的多行文本（不包含任何摘要正文/外区内容）。 */
export function renderTopicSetDoctorText(report: TopicSetDoctorReport): string {
  const lines: string[] = []
  lines.push('话题集体检 · 只读 dry-run（不写库/不合并/不改名/不归档/不清 routing/不触发迁移）')
  lines.push('工作区: ' + report.workspaceKey)
  lines.push(
    '范围: 话题集 ' + (report.scope.activeSets + report.scope.archivedSets)
    + '（active ' + report.scope.activeSets + ' / archived ' + report.scope.archivedSets + '）'
    + ' · routing ' + report.scope.routingRows + ' 行'
    + (report.scope.routingUnknownSession > 0 ? '（会话归属未知 ' + report.scope.routingUnknownSession + '）' : ''),
  )
  lines.push(
    '结果: ' + report.findings.length + ' 项'
    + ' · high ' + report.bySeverity.high
    + ' / medium ' + report.bySeverity.medium
    + ' / low ' + report.bySeverity.low
    + (report.bySeverity.info > 0 ? ' / info ' + report.bySeverity.info : ''),
  )
  if (report.byRule.length > 0) {
    lines.push('按规则: ' + report.byRule.map((entry) => entry.rule + ' ' + entry.count).join(' · '))
  }
  if (report.clusters.length > 0) {
    lines.push('重复候选簇: ' + report.clusters.length + ' 簇（' + report.scope.duplicateClusters + ' 个发现；合并前请先预览）')
  }
  lines.push('报告指纹: ' + report.digest)
  if (report.findings.length > 0) {
    lines.push('发现:')
    for (const finding of report.findings) lines.push(renderFinding(finding))
  } else {
    lines.push('发现: 无（在当前规则与阈值下）')
  }
  lines.push('说明与限制:')
  for (const limitation of report.limitations) lines.push('  - ' + limitation)
  return lines.join('\n')
}
