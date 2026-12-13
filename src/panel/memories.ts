/**
 * Panel memory, collection, and version history RPC handlers.
 * @module supermemory/panel/memories
 */
import {
  collectionTierNote,
  listCollections,
  resolveCollectionForEntry,
  touchCollection,
} from '../memory-collections.ts'
import { splitMemoryEntries } from '../memory-split.ts'
import {
  createMemoryVersioned,
  currentVersionOf,
  findMemoryByKey,
  memoryContentUnchanged,
  memoryHistoryOf,
  updateMemoryVersioned,
} from '../memory-versions.ts'
import { tokenize } from '../recall.ts'
import { TITLE_MAX, assessConclusion, deriveTitle, mergeTags, normalizeTags, tagsOfBody } from '../retrieval.ts'
import { workspaceKeyOf } from '../store.ts'
import type {
  MemoryCollectionView,
  MemoryDetailView,
  MemoryShapeView,
  MemoryVersionView,
  MemoryView,
  MutationResult,
  PanelServiceDeps,
} from './types.ts'

const UNGROUPED_TITLE = '未归集'

export function listMemories(deps: PanelServiceDeps, cwd: string, query?: string, limit?: number): MemoryView[] {
  const workspaceKey = workspaceKeyOf(cwd)
  const tokens = query ? new Set(tokenize(query)) : new Set<string>()
  const collections = new Map(listCollections(deps.store, workspaceKey))
  const rows: Array<{ view: MemoryView; score: number }> = []
  for (const [id, record] of deps.store.memories.entries()) {
    if (record.workspaceKey !== workspaceKey) continue
    const titleBag = new Set(tokenize(record.title ?? ''))
    const tagBag = new Set(tokenize(record.keywords.join(' ')))
    const bodyBag = new Set(tokenize(`${record.text} ${record.key ?? ''}`))
    let score = 0
    for (const token of tokens) {
      if (titleBag.has(token)) score += 4
      else if (tagBag.has(token)) score += 3
      else if (bodyBag.has(token)) score += 1
    }
    if (tokens.size > 0 && score === 0) continue
    const collection = record.collectionId ? collections.get(record.collectionId) : undefined
    rows.push({
      score,
      view: {
        id, title: record.title, tags: record.keywords, text: record.text, key: record.key, status: record.status,
        sourceSessionId: record.sourceSessionId,
        createdAt: record.createdAt, updatedAt: record.updatedAt,
        version: currentVersionOf(record),
        ...(collection
          ? { collectionId: record.collectionId, collectionTitle: collection.title, collectionTags: [...collection.keywords] }
          : {}),
      },
    })
  }
  rows.sort((a, b) => b.score - a.score || b.view.updatedAt - a.view.updatedAt)
  const cap = Math.max(1, Math.min(200, Number(limit) || 100))
  return rows.slice(0, cap).map((row) => row.view)
}

export async function createMemory(
  deps: PanelServiceDeps,
  cwd: string,
  text: string,
  key?: string,
  title?: string,
  tags?: string[] | string,
): Promise<MutationResult> {
  const workspaceKey = workspaceKeyOf(cwd)
  const body = String(text ?? '').trim()
  if (!body) return { status: 'error', message: '记忆文本不能为空。' }
  const cleanTitle = String(title ?? '').trim().slice(0, TITLE_MAX) || deriveTitle(body)
  const cleanTags = mergeTags(normalizeTags(tags), tagsOfBody(body))
  const stableKey = key?.trim() || undefined
  const now = Date.now()
  const sameKey = stableKey ? findMemoryByKey(deps.store, workspaceKey, stableKey) : undefined
  if (sameKey) {
    const [memoryId, existing] = sameKey
    if (memoryContentUnchanged(existing, { title: cleanTitle, text: body, tags: cleanTags })) {
      return {
        status: 'ok',
        id: memoryId,
        message: `该 key 已存相同内容，未重复写入（当前 v${currentVersionOf(existing)}）。`,
      }
    }
    const decisionDeps = { ctx: deps.ctx, logger: { warn: (msg: string) => console.warn(msg) } }
    const assignment = await resolveCollectionForEntry(
      deps.store, workspaceKey, { title: cleanTitle, keywords: cleanTags, text: body },
      { now, deps: decisionDeps, ...deps.collectionPolicy },
    )
    if ('error' in assignment) return { status: 'error', message: assignment.error }
    const result = await updateMemoryVersioned(deps.store, workspaceKey, memoryId, {
      title: cleanTitle, text: body, tags: cleanTags,
      ...(assignment.collectionId ? { collectionId: assignment.collectionId } : {}),
    }, now)
    if (!result) return { status: 'error', message: 'key 对应的记忆不存在或不属于当前工作区。' }
    if (result.status === 'unchanged') {
      return { status: 'ok', message: `该 key 已存相同内容，未重复写入（当前 v${result.version}）。`, id: memoryId }
    }
    if (assignment.collectionId) await touchCollection(deps.store, assignment.collectionId, now)
    return {
      status: 'ok',
      id: memoryId,
      message: `已更新到 v${result.version}（旧版本已归档，可在详情里查看历史）${assignment.title ? `，归入记忆集合「${assignment.title}」` : ''}。`,
    }
  }
  for (const [memoryId, record] of deps.store.memories.entries()) {
    if (record.workspaceKey !== workspaceKey || record.status !== 'active') continue
    if (record.text.trim().toLowerCase() === body.toLowerCase()) {
      return { status: 'ok', message: '相同记忆已存在。', id: memoryId }
    }
  }
  const decisionDeps = { ctx: deps.ctx, logger: { warn: (msg: string) => console.warn(msg) } }
  const drafts = (await splitMemoryEntries(decisionDeps, body, { title: cleanTitle, tags: cleanTags }))
    ?? [{ title: cleanTitle, tags: cleanTags, text: body }]
  const atomic = drafts.filter((draft) => draft.text && assessConclusion(draft.text).ok)
  const entries = atomic.length > 0 ? atomic : [{ title: cleanTitle, tags: cleanTags, text: body }]
  const split = entries.length > 1
  const created: Array<{ id: string; collectionTitle: string; note: string | null }> = []
  const duplicateIds: string[] = []
  for (const entry of entries) {
    if (split) {
      let exists = false
      for (const [memoryId, record] of deps.store.memories.entries()) {
        if (record.workspaceKey !== workspaceKey || record.status !== 'active') continue
        if (record.text.trim().toLowerCase() === entry.text.toLowerCase()) {
          exists = true
          duplicateIds.push(memoryId)
          break
        }
      }
      if (exists) continue
    }
    const entryTags = mergeTags(entry.tags, cleanTags)
    const assignment = await resolveCollectionForEntry(
      deps.store, workspaceKey, { title: entry.title, keywords: entryTags, text: entry.text },
      { now, deps: decisionDeps, ...deps.collectionPolicy },
    )
    if ('error' in assignment) return { status: 'error', message: assignment.error }
    const memoryId = await createMemoryVersioned(deps.store, workspaceKey, {
      title: entry.title, text: entry.text, tags: entryTags,
      ...(split ? {} : (stableKey ? { key: stableKey } : {})),
      ...(assignment.collectionId ? { collectionId: assignment.collectionId } : {}),
      sourceSessionId: '',
      sourceSeq: 0,
    }, now)
    if (assignment.collectionId) await touchCollection(deps.store, assignment.collectionId, now)
    created.push({ id: memoryId, collectionTitle: assignment.title, note: collectionTierNote(assignment) })
  }
  if (created.length === 0) {
    return { status: 'ok', message: '相同记忆已存在，未重复写入。', ...(duplicateIds[0] ? { id: duplicateIds[0] } : {}) }
  }
  const first = created[0]
  const skipped = duplicateIds.length > 0 ? `其中 ${duplicateIds.length} 条已存在，未重复写入。` : ''
  return {
    status: 'ok',
    id: first.id,
    message: split
      ? `已拆分为 ${created.length} 条记忆，分别归入：${created.map((row) => row.collectionTitle ? `「${row.collectionTitle}」` : '未归集').join('、')}。${skipped}`
      : `已记住（v1）${first.note ? `（${first.note}）` : ''}。${skipped}`,
  }
}

export async function updateMemory(
  deps: PanelServiceDeps,
  cwd: string,
  id: string,
  text: string,
  key?: string,
  title?: string,
  tags?: string[] | string,
): Promise<MutationResult> {
  const workspaceKey = workspaceKeyOf(cwd)
  const record = deps.store.memories.get(id)
  if (!record || record.workspaceKey !== workspaceKey) return { status: 'error', message: '记忆不存在或不属于当前工作区。' }
  const body = String(text ?? '').trim()
  if (!body) return { status: 'error', message: '记忆文本不能为空。' }
  const verdict = assessConclusion(body)
  if (!verdict.ok) return { status: 'error', message: verdict.message }
  const result = await updateMemoryVersioned(deps.store, workspaceKey, id, {
    text: body,
    ...(key !== undefined ? { key: key.trim() || undefined } : {}),
    ...(title !== undefined
      ? { title: String(title).trim().slice(0, TITLE_MAX) || deriveTitle(body) }
      : {}),
    ...(tags !== undefined
      ? { tags: mergeTags(normalizeTags(tags), tagsOfBody(body)) }
      : {}),
  })
  if (!result) return { status: 'error', message: '记忆不存在或不属于当前工作区。' }
  if (result.status === 'unchanged') {
    return { status: 'ok', message: `内容没有变化，未升版（当前 v${result.version}）。`, id }
  }
  return { status: 'ok', message: `已更新到 v${result.version}（旧版本已归档）。`, id }
}

export async function deleteMemory(deps: PanelServiceDeps, cwd: string, id: string): Promise<MutationResult> {
  const workspaceKey = workspaceKeyOf(cwd)
  const record = deps.store.memories.get(id)
  if (!record || record.workspaceKey !== workspaceKey) return { status: 'error', message: '记忆不存在或不属于当前工作区。' }
  await deps.store.memories.delete(id)
  return { status: 'ok', message: '已删除。', id }
}

export async function setMemoryStatus(deps: PanelServiceDeps, cwd: string, id: string, status: string): Promise<MutationResult> {
  const workspaceKey = workspaceKeyOf(cwd)
  const record = deps.store.memories.get(id)
  if (!record || record.workspaceKey !== workspaceKey) return { status: 'error', message: '记忆不存在或不属于当前工作区。' }
  if (status !== 'active' && status !== 'superseded') return { status: 'error', message: 'status 仅支持 active / superseded。' }
  await deps.store.memories.update(id, (r) => ({ ...r, status, updatedAt: Date.now() }))
  return { status: 'ok', message: status === 'active' ? '已启用。' : '已停用。', id }
}

export function listMemoryCollections(deps: PanelServiceDeps, cwd: string): MemoryCollectionView[] {
  const workspaceKey = workspaceKeyOf(cwd)
  const stats = new Map<string, { count: number; latest: number }>()
  for (const [, record] of deps.store.memories.entries()) {
    if (record.workspaceKey !== workspaceKey) continue
    const id = record.collectionId ?? ''
    const row = stats.get(id) ?? { count: 0, latest: 0 }
    row.count += 1
    if (record.updatedAt > row.latest) row.latest = record.updatedAt
    stats.set(id, row)
  }
  const rows: MemoryCollectionView[] = []
  for (const [id, collection] of listCollections(deps.store, workspaceKey)) {
    const row = stats.get(id) ?? { count: 0, latest: collection.updatedAt }
    rows.push({
      id,
      title: collection.title,
      tags: [...collection.keywords],
      summary: collection.summary,
      count: row.count,
      latestUpdatedAt: row.latest,
      status: collection.status,
      createdAt: collection.createdAt,
      updatedAt: collection.updatedAt,
    })
  }
  const loose = stats.get('')
  if (loose && loose.count > 0) {
    rows.push({
      id: '',
      title: UNGROUPED_TITLE,
      tags: [],
      summary: '',
      count: loose.count,
      latestUpdatedAt: loose.latest,
      status: 'active',
      createdAt: 0,
      updatedAt: loose.latest,
    })
  }
  rows.sort((a, b) => b.latestUpdatedAt - a.latestUpdatedAt || a.title.localeCompare(b.title))
  return rows
}

export function listMemoriesByCollection(
  deps: PanelServiceDeps,
  cwd: string,
  collectionId: string,
  query?: string,
  limit?: number,
): MemoryView[] {
  const workspaceKey = workspaceKeyOf(cwd)
  const wanted = collectionId ?? ''
  const tokens = query ? new Set(tokenize(query)) : new Set<string>()
  const collections = new Map(listCollections(deps.store, workspaceKey))
  const rows: Array<{ view: MemoryView; score: number }> = []
  for (const [id, record] of deps.store.memories.entries()) {
    if (record.workspaceKey !== workspaceKey) continue
    if ((record.collectionId ?? '') !== wanted) continue
    const titleBag = new Set(tokenize(record.title ?? ''))
    const tagBag = new Set(tokenize(record.keywords.join(' ')))
    const bodyBag = new Set(tokenize(`${record.text} ${record.key ?? ''}`))
    let score = 0
    for (const token of tokens) {
      if (titleBag.has(token)) score += 4
      else if (tagBag.has(token)) score += 3
      else if (bodyBag.has(token)) score += 1
    }
    if (tokens.size > 0 && score === 0) continue
    const collection = record.collectionId ? collections.get(record.collectionId) : undefined
    rows.push({
      score,
      view: {
        id, title: record.title, tags: record.keywords, text: record.text, key: record.key, status: record.status,
        sourceSessionId: record.sourceSessionId,
        createdAt: record.createdAt, updatedAt: record.updatedAt,
        version: currentVersionOf(record),
        ...(collection
          ? { collectionId: record.collectionId, collectionTitle: collection.title, collectionTags: [...collection.keywords] }
          : {}),
      },
    })
  }
  rows.sort((a, b) => b.score - a.score || b.view.updatedAt - a.view.updatedAt)
  const cap = Math.max(1, Math.min(200, Number(limit) || 100))
  return rows.slice(0, cap).map((row) => row.view)
}

export function getMemoryDetail(deps: PanelServiceDeps, cwd: string, id: string): MemoryDetailView | undefined {
  const workspaceKey = workspaceKeyOf(cwd)
  const record = deps.store.memories.get(id)
  if (!record || record.workspaceKey !== workspaceKey) return undefined
  const collections = new Map(listCollections(deps.store, workspaceKey))
  const collection = record.collectionId ? collections.get(record.collectionId) : undefined
  const view: MemoryView = {
    id, title: record.title, tags: record.keywords, text: record.text, key: record.key, status: record.status,
    sourceSessionId: record.sourceSessionId,
    createdAt: record.createdAt, updatedAt: record.updatedAt,
    version: currentVersionOf(record),
    ...(collection
      ? { collectionId: record.collectionId, collectionTitle: collection.title, collectionTags: [...collection.keywords] }
      : {}),
  }
  const versions: MemoryVersionView[] = memoryHistoryOf(deps.store, id).map((row) => ({
    version: row.version,
    updatedAt: row.updatedAt,
    title: row.title ?? '',
    tags: [...(row.tags ?? [])],
    text: row.text,
    changeType: row.changeType,
    ...(row.collectionId ? { collectionId: row.collectionId } : {}),
  }))
  return { view, versions }
}

export function suggestMemoryShape(text: string): MemoryShapeView {
  const body = String(text ?? '').trim()
  return { title: deriveTitle(body), tags: mergeTags([], tagsOfBody(body)) }
}
