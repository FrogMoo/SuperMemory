/**
 * Compact capability index rendering (pre-step) and on-demand knowledge-face
 * loading (`sm_cap_doc`).
 * @module supermemory/capability/index-doc
 */
import { existsSync, readFileSync } from 'node:fs'
import { charCount, clipAtBoundary } from '../clip.ts'
import { injectionTitle } from '../injection-titles.ts'
import { tokenize } from '../recall.ts'
import { isGenericTerm } from '../retrieval-vocab.ts'
import { parseSkillMarkdown, splitFactsBlock } from '../skill-forge.ts'
import type { Store } from '../store.ts'
import {
  capabilityLogicalName,
  capabilityRows,
  capabilitySkillName,
  capabilityToolName,
  saveCapabilityRecord,
  type CapabilityRecord,
} from './records.ts'

/** R52: how many capabilities the pre-step index card may carry. */
export const CAPABILITY_INDEX_MAX = 8

/** R52: default character budget for the capability index card. */
export const CAPABILITY_INDEX_BUDGET = 1600

export interface CapabilityIndexInput {
  name: string
  title: string
  description: string
  scope?: string
  whenToUse?: string
  entry?: string
  runnable?: boolean
  entryDraft?: string
  entryVerified?: boolean
  enabled?: boolean
  kind?: string
  status?: string
  loadCount?: number
  runCount?: number
  lastUsedAt?: number
}

function specificQueryTokens(query: string | undefined): Set<string> {
  const out = new Set<string>()
  for (const token of tokenize(String(query ?? ''))) if (!isGenericTerm(token)) out.add(token)
  return out
}

/** P0-2: capability relevance by query, never alphabetical order. */
export function capabilityIndexRelevance(row: CapabilityIndexInput, query: string | undefined): number {
  const tokens = specificQueryTokens(query)
  if (tokens.size === 0) return 0
  const titleBag = new Set(tokenize(row.title ?? ''))
  const nameBag = new Set(tokenize((row.name ?? '').replace(/[-_]/g, ' ')))
  const descBag = new Set(tokenize(row.description ?? ''))
  const scopeBag = new Set(tokenize(row.scope ?? ''))
  let score = 0
  for (const token of tokens) {
    if (titleBag.has(token)) score += 4
    else if (nameBag.has(token)) score += 3
    else if (scopeBag.has(token)) score += 2
    else if (descBag.has(token)) score += 1
  }
  return score
}

/**
 * P0-2 / Q11: sort by query relevance, then executable-first and recent use.
 */
export function sortCapabilityIndexRows(rows: CapabilityIndexInput[], query?: string): CapabilityIndexInput[] {
  const tokens = specificQueryTokens(query)
  return [...rows].sort((left, right) => {
    const leftScore = capabilityIndexRelevance(left, query)
    const rightScore = capabilityIndexRelevance(right, query)
    if (leftScore !== rightScore) return rightScore - leftScore
    const executable = (row: CapabilityIndexInput): number => row.entry && row.runnable !== false ? 1 : 0
    if (executable(left) !== executable(right)) return executable(right) - executable(left)
    const usage = (row: CapabilityIndexInput): number => (row.runCount ?? 0) * 2 + (row.loadCount ?? 0)
    if (usage(left) !== usage(right)) return usage(right) - usage(left)
    if (tokens.size === 0) return left.name.localeCompare(right.name)
    return left.name.localeCompare(right.name)
  })
}

/** R54: the index line's「何时用」sentence prefers the human TITLE. */
export function capabilityIndexHint(row: CapabilityIndexInput): string {
  const title = String(row.title ?? '').trim()
  const name = String(row.name ?? '').trim()
  const supplied = String(row.whenToUse ?? '').replace(/\s+/g, ' ').trim()
  if (title && title !== name) {
    if (supplied && supplied.includes(title)) return supplied
    const scope = String(row.scope ?? '').trim()
    return scope ? '在 ' + scope + ' 内遇到「' + title + '」类任务时加载。' : '遇到「' + title + '」类任务时加载。'
  }
  return supplied || String(row.description ?? '').replace(/\s+/g, ' ').trim()
}

/** 徽标：可执行 / 仅知识 / 入口待验证。 */
export function capabilityIndexBadge(row: CapabilityIndexInput): string {
  if (row.entryDraft && !row.entryVerified) return '入口待验证'
  if (row.entry && row.runnable !== false) return '可执行'
  return '仅知识'
}

/**
 * R52: the compact capability index injected into hub/branch sessions.
 */
export function renderCapabilityIndex(rows: CapabilityIndexInput[], options: {
  maxItems?: number
  budget?: number
  query?: string
} = {}): { text: string; included: number; omitted: number; truncated: boolean } {
  const maxItems = Math.max(1, Math.min(options.maxItems ?? CAPABILITY_INDEX_MAX, CAPABILITY_INDEX_MAX))
  const budget = Math.max(160, options.budget ?? CAPABILITY_INDEX_BUDGET)
  const eligible = sortCapabilityIndexRows(
    rows.filter((row) => row.enabled !== false && row.status !== 'retired' && row.kind !== 'proposal'),
    options.query,
  )
  if (eligible.length === 0) return { text: '', included: 0, omitted: 0, truncated: false }
  const header = injectionTitle('capability') + '（仅中枢/分支会话注入；正文按需读取）'
  const footer = '正文用 sm_cap_doc 加载：sm_cap_doc { name: "<能力名>" }；中枢只读，执行需派发分支；第三方 skill 仍走宿主 skill 目录。'
  const lines = eligible.map((row) => {
    const hint = capabilityIndexHint(row)
    const clipped = clipAtBoundary(hint, 80) || hint.slice(0, 80)
    return '- ' + row.name + ' [' + capabilityIndexBadge(row) + ']：' + clipped
  })
  let kept = lines.slice(0, maxItems)
  let omitted = lines.length - kept.length
  const build = (): string => [
    header,
    ...kept,
    ...(omitted > 0 ? ['… 省略 ' + omitted + ' 条（sm_cap_doc 可逐个读取）'] : []),
    footer,
  ].join('\n')
  while (kept.length > 0 && charCount(build()) > budget) {
    kept = kept.slice(0, -1)
    omitted += 1
  }
  const text = build()
  if (kept.length === 0 && charCount(text) > budget) {
    return { text: clipAtBoundary(header + '…（预算不足，正文用 sm_cap_doc 读取）', budget), included: 0, omitted: lines.length, truncated: true }
  }
  return { text, included: kept.length, omitted, truncated: omitted > 0 }
}

/** Derive the "when to use" sentence for one capability. */
export function capabilityWhenToUse(record: Pick<CapabilityRecord, 'title' | 'description' | 'scope'>): string {
  if (record.scope) return '在 ' + record.scope + ' 内遇到「' + record.title + '」类任务时加载。'
  return record.description
}

/** Extract one `## <section>` block from a capability body. */
export function extractCapabilitySection(body: string, section: string): { text: string; headings: string[] } | undefined {
  const wanted = String(section ?? '').trim().replace(/^#+\s*/, '').toLowerCase()
  if (!wanted) return undefined
  const lines = String(body ?? '').split(/\r?\n/)
  const headings: string[] = []
  let start = -1
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^##\s+(.+?)\s*$/.exec(lines[index] ?? '')
    if (!match) continue
    headings.push(match[1])
    if (start < 0 && match[1].toLowerCase() === wanted) start = index
  }
  if (start < 0) return { text: '', headings }
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index] ?? '')) { end = index; break }
  }
  return { text: lines.slice(start, end).join('\n').trim(), headings }
}

export interface CapabilityDocLoad {
  status: 'ok' | 'error'
  message: string
  name?: string
  title?: string
  body?: string
  factsBlock?: string
  entry?: string
  scope?: string
  dryRunArg?: string
  writeConfirm?: boolean
  whenToUse?: string
  headings?: string[]
  loadCount?: number
}

/**
 * R52: load one capability knowledge body on demand (the `sm_cap_doc` tool's
 * single source of truth).
 */
export async function loadCapabilityDoc(store: Store, workspaceKey: string | undefined, rawName: string, section?: string): Promise<CapabilityDocLoad> {
  const raw = String(rawName ?? '').trim()
  if (!raw) return { status: 'error', message: '缺少能力名。' }
  const logical = capabilityLogicalName(raw)
  const rows = capabilityRows(store, workspaceKey)
  const entry = rows.find((row) => row.record.name === logical)
    ?? rows.find((row) => capabilityToolName(row.record.name) === raw)
    ?? rows.find((row) => capabilitySkillName(row.record.name) === raw)
  if (!entry) {
    if (workspaceKey !== undefined) {
      const other = capabilityRows(store).find((row) =>
        row.record.name === logical
        || capabilityToolName(row.record.name) === raw
        || capabilitySkillName(row.record.name) === raw)
      if (other) {
        return {
          status: 'error',
          message: '能力「' + raw + '」属于其他工作区（' + (other.row.workspaceKey || other.record.scope || '其他目录') + '），当前工作区不可读取（工作区隔离）。',
        }
      }
    }
    return { status: 'error', message: '能力不存在：' + raw + '（可在「固化能力」面板查看可用能力）。' }
  }
  const record = entry.record
  if (record.kind === 'proposal') return { status: 'error', message: '能力「' + record.name + '」还是待接受提案，尚未生成知识面。' }
  if (record.enabled === false || entry.row.status === 'retired') return { status: 'error', message: '能力「' + record.name + '」已停用：不加载知识面。' }
  if (record.kind === 'capability' && record.runnable === false) return { status: 'error', message: '能力「' + record.name + '」的执行面尚未启用（入口待验证）：先人工启用执行。' }
  const path = String(record.skillPath ?? '').trim()
  if (!path || !existsSync(path)) return { status: 'error', message: '能力「' + record.name + '」的知识面文件缺失：' + (path || '（未生成）') + '；在面板保存正文可重建。' }
  let parsed: ReturnType<typeof parseSkillMarkdown>
  try { parsed = parseSkillMarkdown(readFileSync(path, 'utf8'), capabilitySkillName(record.name)) } catch { parsed = undefined }
  if (!parsed) return { status: 'error', message: '能力「' + record.name + '」的知识面文件解析失败：' + path }
  const fullBody = parsed.body
  let body = fullBody
  let headings: string[] | undefined
  if (section !== undefined && String(section).trim() !== '') {
    const found = extractCapabilitySection(fullBody, section)
    if (!found) {
      headings = extractCapabilitySection(fullBody, '__none__')?.headings ?? []
      return { status: 'error', message: '知识面没有小节「' + String(section).trim() + '」；可用小节：' + (headings.join('、') || '（无二级标题）'), headings }
    }
    if (!found.text) {
      headings = found.headings
      return { status: 'error', message: '知识面没有小节「' + String(section).trim() + '」；可用小节：' + (found.headings.join('、') || '（无二级标题）'), headings: found.headings }
    }
    body = found.text
    headings = found.headings
  }
  const next: CapabilityRecord = { ...record, loadCount: record.loadCount + 1 }
  try {
    await saveCapabilityRecord(store, next, { id: entry.id, workspaceKey: entry.row.workspaceKey, createdAt: entry.row.createdAt })
  } catch { /* the readable body is more important than one counter */ }
  return {
    status: 'ok',
    message: '已加载能力「' + record.name + '」的知识面（sm_cap_doc）。',
    name: record.name,
    title: record.title,
    body,
    factsBlock: splitFactsBlock(fullBody).facts,
    entry: record.entry,
    scope: record.scope,
    dryRunArg: record.dryRunArg,
    writeConfirm: Boolean(record.writeConfirm),
    whenToUse: capabilityWhenToUse(record),
    ...(headings ? { headings } : {}),
    loadCount: next.loadCount,
  }
}

/** R52: current knowledge-face body (frontmatter stripped) for the panel editor. */
export function capabilityBodyOf(record: Pick<CapabilityRecord, 'name' | 'skillPath'>): string {
  const path = String(record.skillPath ?? '').trim()
  if (!path || !existsSync(path)) return ''
  try {
    return parseSkillMarkdown(readFileSync(path, 'utf8'), capabilitySkillName(record.name))?.body ?? ''
  } catch {
    return ''
  }
}
