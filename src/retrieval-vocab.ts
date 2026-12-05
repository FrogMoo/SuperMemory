/**
 * Retrieval vocabulary (R63 / Q01/Q06-Q11/Q18).
 *
 * 单一来源的检索词法约定，供 recall / retrieval-plan / memory-collections 共用：
 * - 通用词黑名单：一个通用词命中不得单独构成「相关」，也不得推动集合复用；
 * - 流程令牌（dsp-、branch-、grp-、R\d+ 前缀）不参与查询匹配；
 * - 注入信封剥离：pre-step 的 userText 可能夹带 dispatch 包装或记忆卡；
 * - token 估算：预算统一用 token，不再各条链路各算一套字符数。
 *
 * Host-free：smoke 可直接在 Node 类型剥离下运行。
 * @module supermemory/retrieval-vocab
 */

/** 通用词：命中它们不代表主题相关（中文按 bigram 形态收录）。 */
export const GENERIC_TERMS: ReadonlySet<string> = new Set([
  '记忆', '问题', '任务', '更新', '修复', '修改', '命令', '构建', '测试', '配置',
  '系统', '项目', '工作', '需要', '可以', '这个', '那个', '一下', '进行', '使用',
  '通过', '支持', '相关', '内容', '文件', '代码', '方案', '结果', '信息', '时间',
  '用户', '不是', '没有', '以及', '或者', '如果', '因为', '所以', '现在', '然后',
  '已经', '还是', '就是', '什么', '怎么', '如何', '为何', '哪些', '哪个', '一个',
  '一些', '这种', '那种', '时候', '地方', '东西', '部分', '方面', '过程', '步骤',
  '方式', '方法', '情况', '要求', '注意', '检查', '查看', '看看', '告诉', '知道',
  '觉得', '可能', '应该', '必须', '继续', '开始', '完成', '实现', '保证',
  '的', '了', '是', '在', '和', '与', '或', '也', '都', '很', '把', '被', '让',
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'about', 'after',
  'before', 'when', 'then', 'than', 'all', 'any', 'some', 'not', 'but', 'can',
  'could', 'should', 'would', 'will', 'must', 'need', 'use', 'using', 'make',
  'get', 'set', 'run', 'task', 'tasks', 'work', 'file', 'files', 'code', 'issue',
  'fix', 'update', 'add', 'remove', 'change', 'problem', 'question', 'feature',
  'memory', 'recall', 'test', 'tests', 'build', 'command', 'commands', 'please',
])

/** 单字虚词/疑问词：由它们组成的 bigram 同样是通用碎片。 */
const GENERIC_CHARS: ReadonlySet<string> = new Set([
  '这', '个', '那', '些', '什', '么', '怎', '样', '问', '题', '的', '了', '是', '在',
  '和', '与', '或', '也', '都', '很', '把', '被', '让', '吗', '呢', '吧', '啊', '呀',
  '哦', '嗯', '我', '你', '他', '它', '们', '此', '该', '其', '之', '就', '还', '又',
  '再', '太', '更', '最', '不', '没', '有', '无', '可', '能', '要', '会', '应', '需',
  '得', '到', '过', '着', '地', '所', '以', '因', '为', '如', '果', '但', '而', '并',
  '且', '者', '随', '后', '前', '改', '修', '复', '做', '用', '跑', '看', '解', '决', '处', '理',
])

/** 问句/结构标记：只在极短查询里作为“无意图”的证据。 */
export const STOP_TERMS: ReadonlySet<string> = new Set([
  '吗', '呢', '吧', '啊', '呀', '哦', '嗯', '请', '帮我', '帮忙', '看看', '能否',
  '是否', '这里', '那里', '我们', '你们', '他们', '它', '其', '之',
])

const FLOW_PATTERNS: readonly RegExp[] = [
  /^(?:dsp|branch|grp|session|dispatch|hub|msg|evt|task)-[a-z0-9][a-z0-9-]*$/i,
  /^r\d+$/i,
  /^v\d+(?:\.\d+)*$/i,
  /^[0-9a-f]{7,40}$/i,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
]

/** 是否流程令牌（不参与检索匹配，也不占查询 token 预算）。 */
export function isFlowToken(token: string): boolean {
  const value = String(token ?? '').trim()
  if (!value) return true
  return FLOW_PATTERNS.some((pattern) => pattern.test(value))
}

/** 是否通用词（通用词不得单独构成相关，也不得推动集合复用）。 */
export function isGenericTerm(token: string): boolean {
  const value = String(token ?? '').trim().toLowerCase()
  if (!value) return true
  if (GENERIC_TERMS.has(value) || STOP_TERMS.has(value)) return true
  // 单个汉字/单个字母几乎不携带主题；拉丁长度 <2 也丢弃。
  if (/^[\u4e00-\u9fff]$/.test(value)) return true
  // Bigrams made only of function/query words (个问, 题怎, 么改) are fragments,
  // not topics; drop them even though the two-char form is not in the list.
  if (/^[\u4e00-\u9fff]{2}$/.test(value) && [...value].every((char) => GENERIC_CHARS.has(char))) return true
  if (/^[a-z0-9]$/i.test(value)) return true
  return false
}

const ENVELOPE_LINE_PATTERNS: readonly RegExp[] = [
  /^\s*\[supermemory/i,
  /^\s*\[SuperMemory/i,
  /^\s*\[系统提示/i,
  /^\s*<\/?system-reminder>/i,
  /^\s*<\/?available_skills>/i,
  /^\s*Current working directory:/i,
  /^\s*当前工作目录[:：]/,
  /^\s*Current DSH file policy:/i,
  /^\s*当前 DSH 文件策略[:：]/,
  /^\s*Time sampled/i,
  /^\s*时间[:：]\s*\d{4}-\d{2}-\d{2}/,
  /^\s*任务集[:：]/, /^\s*话题集[:：]\s*[^。]{0,60}$/,
  /^\s*分支会话[:：]\s*[a-z0-9-]+$/i,
  /^\s*中枢会话[:：]\s*[a-z0-9-]+$/i,
  /^\s*本任务是并行组/,
  /^\s*你是该话题集的一个工作分支/,
  /^\s*提问约定（必须遵守）/,
  /^\s*本轮能力边界[:：]/,
  /^\s*遇到分歧按「最合理解释」/,
  /^\s*以下是交付物/,
  /^\s*相关话题集[:：]/,
  /^\s*以下记忆可能与本话题相关/,
  /^\s*记忆只存结论性事实/,
  /^\s*记忆采用两级检索/,
]

/**
 * Strip injected envelopes from a user text before query planning. It removes
 * WHOLE envelope lines only; the actual user task/body is preserved.
 */
export function stripEnvelope(text: string): string {
  const lines = String(text ?? '').split(/\r?\n/)
  const kept = lines.filter((line) => !ENVELOPE_LINE_PATTERNS.some((pattern) => pattern.test(line)))
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Collapse whitespace (query/body normal form). */
export function normalizeSpace(text: string): string {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

const CJK_RE = /[\u4e00-\u9fff]/

/**
 * Estimate tokens consistently across the retrieval stack:
 * one CJK char = 1 token; Latin words = ceil(chars / 4); punctuation = 0.
 * Deterministic and intentionally conservative (used for budget, not billing).
 */
export function estimateTokens(text: string): number {
  const value = String(text ?? '')
  if (!value) return 0
  let tokens = 0
  let latinChars = 0
  for (const char of value) {
    if (CJK_RE.test(char)) {
      tokens += 1
      if (latinChars > 0) { tokens += Math.ceil(latinChars / 4); latinChars = 0 }
      continue
    }
    if (/[A-Za-z0-9]/.test(char)) { latinChars += 1; continue }
    if (latinChars > 0) { tokens += Math.ceil(latinChars / 4); latinChars = 0 }
  }
  if (latinChars > 0) tokens += Math.ceil(latinChars / 4)
  return tokens
}

/** 短确定性 hash（诊断只落 id/hash，不落正文）。 */
export function hashText(text: string, length = 8): string {
  let hash = 0x811c9dc5
  const value = String(text ?? '')
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36).padStart(Math.max(1, Math.min(8, length)), '0').slice(0, length)
}

/** Split a text into path/error/symbol evidence (tool output as SECONDARY evidence). */
const EVIDENCE_PATH_RE = /(?:[A-Za-z]:[\\/]|(?:^|[\s"'`(]))(?:[\w.@+-]+[\\/])+[\w.@+-]+|\b[\w.-]+\.(?:ts|tsx|js|mjs|cjs|json|md|yml|yaml|sh|ps1|py|go|rs|java|kt)\b/g
const EVIDENCE_ERROR_RE = /(?:error|exception|failed|failure|fatal|ENOENT|EACCES|EPERM|TypeError|ReferenceError|SyntaxError|错误|失败|异常|报错)/i
const EVIDENCE_SYMBOL_RE = /`[^`\n]{2,80}`|\b[A-Za-z_$][A-Za-z0-9_$]{2,}(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+/g

/**
 * Tool output is evidence, not intent: keep only paths, symbols and error
 * lines. A 10KB stdout log must not become ten thousand query terms.
 */
export function extractToolEvidence(text: string, maxChars = 600): string {
  const raw = String(text ?? '')
  if (!raw) return ''
  const out: string[] = []
  const paths = raw.match(EVIDENCE_PATH_RE) ?? []
  out.push(...paths.slice(0, 12))
  const symbols = raw.match(EVIDENCE_SYMBOL_RE) ?? []
  out.push(...symbols.slice(0, 12))
  for (const line of raw.split(/\r?\n/)) {
    if (!EVIDENCE_ERROR_RE.test(line)) continue
    const clean = normalizeSpace(line)
    if (clean) out.push(clean.slice(0, 140))
    if (out.length >= 24) break
  }
  return [...new Set(out)].join('\n').slice(0, Math.max(0, maxChars)).trim()
}
