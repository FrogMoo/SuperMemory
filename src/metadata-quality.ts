/**
 * 元数据质量的纯函数底座（M1：标题 / 标签 / 版本判定的确定性规则）。
 *
 * 这些函数被 `retrieval.ts`（deriveTitle / normalizeTags / mergeTags）、
 * `extract.ts`（关键词切段）、`memory-versions.ts`（内容变更判定）与
 * `memory-split.ts`（原子条目标签兜底）共用，本身不依赖任何其它插件模块，
 * 因此可以独立单测（见 `scripts/memory-metadata-smoke.mjs`）。
 *
 * 设计取向（对应方案 Q01–Q05 的推荐项）：
 * - 能在纯函数里表达的约束不交给模型；
 * - 一切裁剪按 **Unicode 码点**，绝不在代理对中间切断；
 * - 只处理**新写入**，不触碰存量数据（迁移另案）。
 * @module supermemory/metadata-quality
 */

/** 省略号（标题截断用；标签截断不用，避免标签里出现 …）。 */
export const ELLIPSIS = '…'

/**
 * 按码点裁剪到最多 `max` 个码点；超长时保留前 `max-1` 个码点并以省略号收尾。
 * 与 `String.slice` 的区别：不会把 emoji / 罕用汉字的代理对切成孤立半区。
 */
export function clipCodepoints(text: string, max: number, ellipsis = ELLIPSIS): string {
  const chars = Array.from(String(text ?? ''))
  if (max <= 0) return ''
  if (chars.length <= max) return chars.join('')
  if (max === 1) return Array.from(ellipsis)[0] ?? ''
  return chars.slice(0, max - 1).join('') + ellipsis
}

/** 按码点硬截断（不追加省略号）——标签这类短索引不适合出现「…」。 */
export function truncateCodepoints(text: string, max: number): string {
  const chars = Array.from(String(text ?? ''))
  return chars.length <= max ? chars.join('') : chars.slice(0, Math.max(0, max)).join('')
}

/** 行首的 Markdown / 列表编号标记（逐层剥离，允许叠加）。 */
const LINE_MARKERS: RegExp[] = [
  /^#{1,6}\s*/, // 标题
  /^>\s*/, // 引用
  /^[-*+]\s+/, // 无序列表
  /^\d{1,3}[.)、]\s*/, // 有序列表 / 编号
]

/**
 * 剥掉行首标记。只剥行首（行内的 `#`/`-` 是正文），且允许多层叠加
 * （例如 `> 1. 结论`）。
 */
export function stripLineMarkers(line: string): string {
  let value = String(line ?? '')
  let changed = true
  let guard = 0
  while (changed && guard < 8) {
    changed = false
    guard += 1
    for (const pattern of LINE_MARKERS) {
      const next = value.replace(pattern, '')
      if (next !== value) {
        value = next
        changed = true
      }
    }
  }
  return value
}

/** 空白压缩（含全角空格），用于标题/标签的格式归一。 */
export function collapseWhitespace(text: string): string {
  return String(text ?? '').replace(/[\s\u3000]+/g, ' ').trim()
}

/**
 * 标题来源行：**先取第一个非空行**，再剥标记、压空白。
 *
 * 旧实现先 `replace(/\s+/g,' ')` 把换行压成空格，`\n` 的句界因此永久消失，
 * 首行信息被后续内容稀释。先按行取首行是 Q01/A1 的第一步。
 */
export function firstTitleLine(text: string): string {
  const lines = String(text ?? '').split(/\r?\n/)
  for (const line of lines) {
    const stripped = collapseWhitespace(stripLineMarkers(line))
    if (stripped) return stripped
  }
  return ''
}

/** CJK 句读终止符（总在句界处切分）。 */
const CJK_SENTENCE_END = new Set(['。', '！', '？', '；'])
/** ASCII 句读终止符：只有后面跟着空白或行尾时才当句界，避免切坏 v1.2.3 / file.txt。 */
const ASCII_SENTENCE_END = new Set(['.', '!', '?', ';'])

/**
 * 一行里的首个句/分句。中文标点直接切；ASCII 标点要求后面是空白或行尾，
 * 因此 `v1.2.3 发布` / `a.b` 不会被切成 `v1`。
 */
export function firstClause(line: string): string {
  const value = String(line ?? '')
  const chars = Array.from(value)
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index]
    if (CJK_SENTENCE_END.has(char)) return chars.slice(0, index).join('').trim()
    if (ASCII_SENTENCE_END.has(char)) {
      const next = chars[index + 1]
      if (next === undefined || /\s/.test(next)) return chars.slice(0, index).join('').trim()
    }
  }
  return value.trim()
}

/** 标题的格式归一键：压空白 + 去首尾 + 大小写折叠（纯格式差异不产生新版本）。 */
export function titleFormatKey(text: string | undefined): string {
  return collapseWhitespace(String(text ?? '')).toLowerCase()
}

/** 正文的格式归一键：与标题同一套（空白折叠 + 大小写折叠 + 去首尾）。 */
export function textFormatKey(text: string | undefined): string {
  return collapseWhitespace(String(text ?? '')).toLowerCase()
}

/** 标签去重键：去前导 `#`、压空白、大小写折叠（`Git` 与 `git` 视为同一个）。 */
export function tagKey(tag: string): string {
  return collapseWhitespace(String(tag ?? '')).replace(/^#+/, '').trim().toLowerCase()
}

/**
 * 无语义标识：轮次令牌、派发/分支/并行组 id、版本号、步骤编号。它们适合出现在
 * 任务文本里，但作为检索标签只会污染索引（Q02「过滤轮次/dispatch/group 等标识」）。
 * 注意：只匹配整条标签，不做子串匹配（`R30` 过滤，`R3000 端口` 不过滤）。
 */
const NOISE_TAG = /^(?:r\d{1,3}(?:-[a-z]{1,3})?|dsp[-_][a-z0-9][a-z0-9_-]*|branch[-_][a-z0-9][a-z0-9_-]*|fork[-_][a-z0-9][a-z0-9_-]*|grp[-_][a-z0-9][a-z0-9_-]*|v?\d+(?:\.\d+)+|第?\d+轮|step[-_]?\d+)$/i

/** 是否是「无语义标识」标签。 */
export function isNoiseTag(tag: string): boolean {
  const value = collapseWhitespace(String(tag ?? '')).replace(/^#+/, '').trim()
  if (!value) return true
  return NOISE_TAG.test(value)
}

/**
 * 自动补位标签的质量门槛（**显式标签不过这道门**）：
 * - 至少 2 个码点（单字/单符号不构成索引）；
 * - 至少含一个字母、数字或汉字（纯标点、纯符号丢弃）；
 * - 不是纯数字/版本号；
 * - 不是轮次/派发/分支这类无语义标识。
 */
export function isQualityAutoTag(tag: string): boolean {
  const value = collapseWhitespace(String(tag ?? '')).replace(/^#+/, '').trim()
  if (!value) return false
  if (Array.from(value).length < 2) return false
  if (isNoiseTag(value)) return false
  if (!/[a-z0-9\u4e00-\u9fff]/i.test(value)) return false
  if (/^[\d.\-_+#]+$/.test(value)) return false
  return true
}

/**
 * 短事实守卫：标题与正文是同一段文字时，标题不应再被算一次分（Q01/A4-1）。
 *
 * 判定宽松但保守：
 * - 归一后完全相同 → 冗余；
 * - 正文以标题开头且余下内容很短（≤ {@link REDUNDANT_TITLE_SLACK} 码点）→ 视作
 *   「标题是正文的缩写复述」，同样冗余。
 * 只提供判定，是否据此调整打分由调用方（recall 侧，另案）决定。
 */
const REDUNDANT_TITLE_SLACK = 8

/** 标题是否不携带正文之外的额外信号（短事实）。 */
export function isTitleRedundant(title: string | undefined, text: string | undefined): boolean {
  const titleKey = titleFormatKey(title)
  const textKey = textFormatKey(text)
  if (!titleKey || !textKey) return false
  if (titleKey === textKey) return true
  if (!textKey.startsWith(titleKey)) return false
  const rest = Array.from(textKey).length - Array.from(titleKey).length
  return rest >= 0 && rest <= REDUNDANT_TITLE_SLACK
}

/** 标题打分权重：冗余时为 0，否则为 1（整数，调用方自行乘算）。 */
export function titleSignalWeight(title: string | undefined, text: string | undefined): number {
  return isTitleRedundant(title, text) ? 0 : 1
}
