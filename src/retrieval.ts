/**
 * The retrieval shape shared by every SuperMemory record (R10).
 *
 * A record is **title + tags + body**, never one undifferentiated blob:
 * - `title` is what a human scans and what recall scores highest;
 * - `tags` (stored as `keywords` on memories/topic sets, `tags` on tools) are
 *   the cheap index a query matches before any body text is read;
 * - the body stays the authoritative content.
 *
 * Keeping the derivation here means the tool layer, the maintenance pass, and
 * both UIs agree on what "title from a body" and "tags from free text" mean.
 * @module supermemory/retrieval
 */
import { keywordsOf } from './extract.ts'
import {
  clipCodepoints, collapseWhitespace, firstClause, firstTitleLine,
  isQualityAutoTag, tagKey, textFormatKey, truncateCodepoints,
} from './metadata-quality.ts'

/** Hard caps shared by stores, UIs, and export. */
export const TITLE_MAX = 48
export const TAG_MAX = 12
export const TAG_LENGTH_MAX = 24

/**
 * R19 需求⑧: a memory is a CONCLUSION, not a transcript.
 *
 * The write path is the last line of defence after the tool description and
 * the hub/system prompts: a body above {@link MEMORY_TEXT_MAX} characters, one
 * that is a wall of numbered steps/commands, or a long fenced command dump is
 * rejected with an actionable message. Everything else (a multi-line
 * conclusion, a bulleted decision list) is accepted — the heuristic is
 * deliberately conservative so a legitimate fact is never lost.
 */
export const MEMORY_TEXT_MAX = 1500

/** Step-line markers that signal a process log rather than a conclusion. */
const STEP_LINE = /^\s*(?:步骤\s*\d+|第[一二三四五六七八九十0-9]+步|step\s*\d+|\d{1,2}[.)、]\s+)/i

export type ConclusionAssessment = { ok: true } | { ok: false; message: string }

/** Classify one memory body before it is written. */
export function assessConclusion(input: string): ConclusionAssessment {
  const text = String(input ?? '').trim()
  if (!text) return { ok: false, message: '正文不能为空。' }
  if (Array.from(text).length > MEMORY_TEXT_MAX) {
    return {
      ok: false,
      message: `正文过长（${Array.from(text).length} 字，上限 ${MEMORY_TEXT_MAX}）：记忆只存结论，请压缩为可复用的事实/决策；过程步骤请留在会话里。`,
    }
  }
  const lines = text.split(/\r?\n/)
  const stepLines = lines.filter((line) => STEP_LINE.test(line)).length
  if (stepLines >= 3) {
    return {
      ok: false,
      message: '这段内容像过程流水账（多条编号步骤）：记忆只存结论性、可复用的事实/决策，请改写为结论。',
    }
  }
  if (lines.length >= 25) {
    return {
      ok: false,
      message: `正文行数过多（${lines.length} 行）：请只保留结论性事实/决策，过程记录不必写入记忆。`,
    }
  }
  if (text.includes('```') && Array.from(text).length > 700) {
    return {
      ok: false,
      message: '长代码块看起来是过程材料：记忆只存结论（命令结论、约定、决策），不要粘贴大段输出。',
    }
  }
  return { ok: true }
}

/**
 * Derive a human title from a body when the caller supplied none.
 *
 * M1（Q01/A1）: the order of operations is the fix.
 * 1. **先取第一个非空行**（`\r?\n` 切行）——旧实现先压空白，换行句界永久消失，
 *    首行信息被后续内容稀释；
 * 2. 剥行首 Markdown 标记与列表编号（`#`、`>`、`- `、`1.`）；
 * 3. 压空白；
 * 4. 取首个句/分句（中文标点直接切；ASCII 标点要求后面是空白，`v1.2.3` 不被切坏）；
 * 5. 按 **Unicode 码点** 裁剪到 {@link TITLE_MAX}，超长以省略号收尾（不会切开代理对）；
 * 6. 空输入回落到 fallback（同样按码点裁剪，与正文路径同一套规则）。
 */
export function deriveTitle(body: string, fallback = ''): string {
  const line = firstTitleLine(body)
  const clause = firstClause(line) || line
  const title = clipCodepoints(clause, TITLE_MAX)
  if (title) return title
  // fallback 与正文标题走同一条裁剪路径（旧实现直接 slice，可能切开代理对）。
  return clipCodepoints(collapseWhitespace(String(fallback ?? '')), TITLE_MAX)
}

/**
 * Normalise whatever a caller passed as tags (array, comma text, undefined).
 *
 * M1（Q02）: dedupe is **case-insensitive** (`Git` / `git` / `GIT` are one tag)
 * while the FIRST spelling is kept for display; every tag is truncated by
 * Unicode code points, and the cap stays {@link TAG_MAX}.
 */
export function normalizeTags(input: unknown): string[] {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[,，、;；|\s]+/)
      : []
  const out: string[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    const tag = collapseWhitespace(String(entry ?? '')).replace(/^#+/, '').trim()
    if (!tag) continue
    // 超长标签硬截断（不加省略号：标签是索引，不是句子）。
    const capped = truncateCodepoints(tag, TAG_LENGTH_MAX)
    const key = tagKey(capped)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(capped)
    if (out.length >= TAG_MAX) break
  }
  return out
}

/** 显式标签之外最多补位几条正文关键词（「少而准」，不硬凑数量）。 */
const AUTO_FILL_MAX = 3
/** 完全没有显式标签时，正文关键词最多取几条作为索引。 */
const AUTO_ONLY_MAX = 8

/**
 * The record's tag list: the caller's explicit tags first, then a BOUNDED number
 * of high-quality body keywords.
 *
 * M1（Q02）: the old rule was all-or-nothing — any explicit tag suppressed the
 * body vocabulary entirely, so a single hand-written tag left the index nearly
 * empty. The new rule is asymmetric on purpose:
 * - explicit tags always win and are never filtered (the caller knows best);
 * - body keywords may fill up to {@link AUTO_FILL_MAX} extra slots, and only if
 *   they pass {@link isQualityAutoTag} (no round/dispatch/group identifiers,
 *   no single characters, no pure numbers);
 * - there is **no minimum count**: a record with one good tag keeps one tag —
 *   「少而准」beats「硬凑 3–8 个」;
 * - with no explicit tags at all the body vocabulary is the index (capped at
 *   {@link AUTO_ONLY_MAX}).
 */
export function mergeTags(tags: string[], autoKeywords: string[]): string[] {
  const explicit = normalizeTags(tags)
  const out = [...explicit]
  const seen = new Set(explicit.map((tag) => tagKey(tag)))
  const limit = explicit.length > 0 ? Math.min(TAG_MAX, explicit.length + AUTO_FILL_MAX) : Math.min(TAG_MAX, AUTO_ONLY_MAX)
  for (const keyword of autoKeywords) {
    if (out.length >= limit) break
    const rawTag = collapseWhitespace(String(keyword ?? '')).replace(/^#+/, '').trim()
    if (!rawTag || !isQualityAutoTag(rawTag)) continue
    const capped = truncateCodepoints(rawTag, TAG_LENGTH_MAX)
    const key = tagKey(capped)
    if (!key || seen.has(key)) continue
    // 与已有标签互为子串时不重复收录（「构建」不跟在「构建命令」后面）。
    if (out.some((tag) => {
      const existing = tagKey(tag)
      return existing.includes(key) || key.includes(existing)
    })) continue
    seen.add(key)
    out.push(capped)
  }
  return out
}

  /** 短事实阈值：正文不到这么多码点时，不做自动关键词补位（避免正文复述）。 */
const SHORT_FACT_MAX = 16

/**
 * Tags of a free-form body, normalised (used when a record carries none).
 *
 * M1（Q02）: the body vocabulary is an INDEX, so only quality auto tags pass
 * (no round/dispatch identifiers, no single characters, no pure numbers).
 *
 * 短事实守卫：关键词就是整段正文时（正文只有一个词/一句），它不构成索引——
 * 正文本身已经可被检索，把它再记成标签只是「正文复述」，还会让短事实的
 * 标签看起来像正文的拷贝（与 Q01/A4-1 的 title===text 同源）。
 *
 * R63 integration: shortFactGuard:false is for TOPIC-SET text (title + summary),
 * not a memory body. A set is a container whose own title is part of the index;
 * treating the union as a "short fact" left a new set index-less, which
 * contradicts "omitted tags are derived from title/body". Memory bodies keep the
 * guard (the default).
 */
export function tagsOfBody(body: string, options: { shortFactGuard?: boolean } = {}): string[] {
  const guard = options.shortFactGuard !== false
  const bodyKey = textFormatKey(body)
  // 短事实（≤ {@link SHORT_FACT_MAX} 码点）：正文本身就是一个短语，拆词得到的「标签」
  // 只是把正文再复述一遍，不构成索引——直接不补位（显式标签不受影响）。
  if (guard && Array.from(bodyKey).length < SHORT_FACT_MAX) return []
  return normalizeTags(keywordsOf(body).filter((tag) => {
    if (!isQualityAutoTag(tag)) return false
    return tagKey(tag) !== bodyKey
  }))
}

/**
 * M1（Q01/A4-1）: the short-fact guard the recall scorer will use — when the
 * title is just a restatement of the body, the title must not be scored twice.
 *
 * Exported here (the retrieval-shape module) so the recall side has one import
 * point; the rule itself lives in `metadata-quality.ts` as a pure function and
 * is covered by `scripts/memory-metadata-smoke.mjs`. Wiring it into
 * `recall.ts` is a separate change (this task deliberately does not edit it).
 */
export { isTitleRedundant, titleSignalWeight } from './metadata-quality.ts'

/**
 * The card line every UI and the model-facing render share.
 *
 * R22 需求④: an entry may name its memory collection — the collection is part of
 * the record's context (like a topic set for episodes), so the line carries it
 * only when the caller knows it. Existing callers pass nothing and are unchanged.
 */
export function renderRecordLine(record: { title?: string; text: string; tags?: readonly string[]; collection?: string }): string {
  const title = record.title?.trim()
  const tags = (record.tags ?? []).filter(Boolean)
  const head = title && title !== record.text.trim() ? `【${title}】` : ''
  const tail = tags.length > 0 ? ` ｜标签: ${tags.join('、')}` : ''
  const collection = record.collection?.trim() ? ` ｜集合: ${record.collection.trim()}` : ''
  return `${head}${record.text}${tail}${collection}`
}
