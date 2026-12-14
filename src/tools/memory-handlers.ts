/**
 * Execution handlers for `memory_remember`, `memory_recall`, and `memory_history`.
 * @module supermemory/tools/memory-handlers
 */
import { clipMarked } from '../clip.ts'
import {
  collectionTierNote,
  findMemoryConflict,
  migrateFlatMemories,
  resolveCollectionForEntry,
  touchCollection,
  type CollectionAssignment,
  type CollectionWritePolicy,
  type MemoryConflictFinding,
} from '../memory-collections.ts'
import { splitMemoryEntries } from '../memory-split.ts'
import {
  createMemoryVersioned,
  currentVersionOf,
  findMemoryByKey,
  memoryContentUnchanged,
  memoryHistoryOf,
  memoryVersionsSupported,
  migrateMemoryVersions,
  updateMemoryVersioned,
} from '../memory-versions.ts'
import { recallMemories, type RecallOptions } from '../recall.ts'
import { createModelRerankRunner } from '../rerank-model.ts'
import { TITLE_MAX, assessConclusion, deriveTitle, mergeTags, normalizeTags, renderRecordLine, tagsOfBody } from '../retrieval.ts'
import { planRecall, type RerankCache } from '../retrieval-plan.ts'
import type { Episode, FileMapEntry, Memory, Requirement } from '../schema.ts'
import { workspaceKeyOf } from '../store.ts'
import { rankTopicSetsForRecall } from '../topicset-plan.ts'
import { listTopicSets, topicSetIdsOf } from '../topicsets.ts'
import type { ToolExec, ToolsConfig, ToolsDeps } from '../tools.ts'

export async function executeRemember(
  deps: ToolsDeps,
  collectionPolicy: CollectionWritePolicy,
  args: { text: string; key?: string; title?: string; tags?: string[] | string; collection?: string; collectionId?: string },
  exec: ToolExec,
) {
  const { store } = deps
  const cwd = exec.agent?.session?.header?.cwd
  if (!cwd) return { status: 'conflict' as const, message: '无法确定当前工作区（agent 会话缺少 cwd），已拒绝写入。' }
  const workspaceKey = workspaceKeyOf(cwd)
  const text = String(args.text ?? '').trim()
  if (!text) return { status: 'conflict' as const, message: 'text 不能为空。' }
  const verdict = assessConclusion(text)
  if (!verdict.ok) return { status: 'conflict' as const, message: verdict.message }
  const key = args.key?.trim() || undefined
  const title = String(args.title ?? '').trim().slice(0, TITLE_MAX) || deriveTitle(text)
  const tags = mergeTags(normalizeTags(args.tags), tagsOfBody(text))
  if (!title) return { status: 'conflict' as const, message: '标题不能为空：请给出一句可扫读的结论标题。' }
  if (tags.length === 0) return { status: 'conflict' as const, message: '至少需要 1 个标签（3–8 个短词）作为检索索引。' }
  const now = Date.now()

  await migrateFlatMemories(store, workspaceKey, now)
  await migrateMemoryVersions(store, workspaceKey, now)

  const decisionDeps = {
    ctx: deps.ctx,
    logger: deps.logger,
    ...(exec.agent?.id ? { sessionId: String(exec.agent.id) } : {}),
  }
  const drafts = (await splitMemoryEntries(decisionDeps, text, { title, tags })) ?? [{ title, tags, text }]
  const atomic = drafts.filter((draft) => draft.text && assessConclusion(draft.text).ok)
  const entries = atomic.length > 0 ? atomic : [{ title, tags, text }]
  const split = entries.length > 1

  const stored: Array<{
    memoryId: string
    title: string
    text: string
    tags: string[]
    assignment: CollectionAssignment
  }> = []
  const updated: Array<{
    memoryId: string
    title: string
    text: string
    tags: string[]
    version: number
    assignment: CollectionAssignment
  }> = []
  const duplicates: MemoryConflictFinding[] = []

  for (const entry of entries) {
    const entryTags = mergeTags(entry.tags, tags)
    const sameKey = !split && key ? findMemoryByKey(store, workspaceKey, key) : undefined
    if (sameKey) {
      const [memoryId, existing] = sameKey
      if (!args.collectionId && !args.collection
        && memoryContentUnchanged(existing, { title: entry.title, text: entry.text, tags: entryTags })) {
        return {
          status: 'duplicate' as const,
          memoryId,
          title: existing.title ?? '',
          tags: [...(existing.keywords ?? [])],
          version: currentVersionOf(existing),
          ...(existing.collectionId ? { collectionId: existing.collectionId } : {}),
          message: `该 key 已存相同内容，未重复写入（当前 v${currentVersionOf(existing)}）。`,
        }
      }
      const assignment = await resolveCollectionForEntry(
        store, workspaceKey, { title: entry.title, keywords: entryTags, text: entry.text }, {
          ...(args.collectionId ? { collectionId: String(args.collectionId) } : {}),
          ...(args.collection ? { collection: String(args.collection) } : {}),
          now,
          deps: decisionDeps,
          ...collectionPolicy,
        },
      )
      if ('error' in assignment) {
        return {
          status: 'conflict' as const,
          message: assignment.error
            + (assignment.candidates && assignment.candidates.length > 0
              ? `候选集合：${assignment.candidates.map((c) => `「${c.title}」(${c.collectionId})`).join('、')}`
              : ''),
        }
      }
      const result = await updateMemoryVersioned(store, workspaceKey, memoryId, {
        title: entry.title, text: entry.text, tags: entryTags,
        ...(assignment.collectionId ? { collectionId: assignment.collectionId } : {}),
      }, now)
      if (!result) {
        return { status: 'conflict' as const, message: `key「${key}」对应的记忆不存在或不属于当前工作区。` }
      }
      if (result.status === 'unchanged') {
        return {
          status: 'duplicate' as const,
          memoryId,
          title: existing.title ?? '',
          tags: [...(existing.keywords ?? [])],
          version: result.version,
          ...(existing.collectionId ? { collectionId: existing.collectionId } : {}),
          ...(existing.collectionId ? { collectionTitle: assignment.title } : {}),
          message: `该 key 已存相同内容，未重复写入（当前 v${result.version}）`
            + (assignment.title ? `（所属集合「${assignment.title}」）` : ''),
        }
      }
      if (assignment.collectionId) await touchCollection(store, assignment.collectionId, now)
      updated.push({ memoryId, title: entry.title, text: entry.text, tags: entryTags, version: result.version, assignment })
      continue
    }

    const existing = findMemoryConflict(store, workspaceKey, { text: entry.text })
    if (existing) {
      duplicates.push(existing)
      continue
    }

    const assignment = await resolveCollectionForEntry(
      store, workspaceKey, { title: entry.title, keywords: entryTags, text: entry.text }, {
        ...(args.collectionId ? { collectionId: String(args.collectionId) } : {}),
        ...(args.collection ? { collection: String(args.collection) } : {}),
        now,
        deps: decisionDeps,
        ...collectionPolicy,
      },
    )
    if ('error' in assignment) {
      return {
        status: 'conflict' as const,
        message: assignment.error
          + (assignment.candidates && assignment.candidates.length > 0
            ? `候选集合：${assignment.candidates.map((c) => `「${c.title}」(${c.collectionId})`).join('、')}`
            : ''),
      }
    }
    const memoryId = await createMemoryVersioned(store, workspaceKey, {
      title: entry.title, text: entry.text, tags: entryTags,
      ...(!split && key ? { key } : {}),
      ...(assignment.collectionId ? { collectionId: assignment.collectionId } : {}),
      sourceSessionId: String((exec.agent as { id?: string } | undefined)?.id ?? 'tool'),
      sourceSeq: 0,
    }, now)
    if (assignment.collectionId) await touchCollection(store, assignment.collectionId, now)
    stored.push({ memoryId, title: entry.title, text: entry.text, tags: entryTags, assignment })
  }

  if (updated.length > 0 && stored.length === 0) {
    const row = updated[0]
    const tierNote = collectionTierNote(row.assignment)
    const line = renderRecordLine({
      title: row.title, text: row.text, tags: row.tags, collection: row.assignment.title,
    })
    return {
      status: 'updated' as const,
      memoryId: row.memoryId,
      title: row.title,
      tags: row.tags,
      version: row.version,
      ...(row.assignment.collectionId ? { collectionId: row.assignment.collectionId } : {}),
      ...(row.assignment.title ? { collectionTitle: row.assignment.title } : {}),
      collectionTier: row.assignment.tier,
      collectionCreated: row.assignment.created,
      message: `已更新到 v${row.version}（旧版本已归档，可用 memory_history 溯源）：${tierNote === null ? line : `${tierNote} → ${line}`}`,
    }
  }

  if (stored.length === 0) {
    const found = duplicates[0]
    return {
      status: 'duplicate' as const,
      memoryId: found.memoryId,
      title: found.title,
      tags: found.tags,
      ...(found.collectionId ? { collectionId: found.collectionId } : {}),
      ...(found.collectionTitle ? { collectionTitle: found.collectionTitle } : {}),
      ...(split ? { split: entries.length } : {}),
      message: '相同记忆已存在，未重复写入。'
        + (found.collectionTitle ? `（所属集合「${found.collectionTitle}」）` : '')
        + (split ? `（已拆分为 ${entries.length} 条，均已存在）` : ''),
    }
  }

  const first = stored[0]
  const tierNote = collectionTierNote(first.assignment)
  const lines = stored.map((row) => renderRecordLine({
    title: row.title, text: row.text, tags: row.tags, collection: row.assignment.title,
  }))
  const skipped = duplicates.length > 0 ? `\n其中 ${duplicates.length} 条已存在，未重复写入。` : ''
  const keyNote = key && split ? `\n（拆分写入未沿用 key「${key}」：每条原子记忆是独立事实）` : ''
  return {
    status: 'stored' as const,
    memoryId: first.memoryId,
    title: first.title,
    tags: first.tags,
    version: 1,
    ...(first.assignment.collectionId ? { collectionId: first.assignment.collectionId } : {}),
    ...(first.assignment.title ? { collectionTitle: first.assignment.title } : {}),
    collectionTier: first.assignment.tier,
    collectionCreated: first.assignment.created,
    split: entries.length,
    entries: stored.map((row) => ({
      memoryId: row.memoryId,
      title: row.title,
      tags: row.tags,
      ...(row.assignment.collectionId ? { collectionId: row.assignment.collectionId } : {}),
      ...(row.assignment.title ? { collectionTitle: row.assignment.title } : {}),
      collectionTier: row.assignment.tier,
    })),
    message: split
      ? `已拆分为 ${entries.length} 条原子记忆：\n${lines.map((line, index) => `${index + 1}. ${line}`).join('\n')}${skipped}${keyNote}`
      : `${tierNote === null ? `已记住：${lines[0]}` : `${tierNote}：${lines[0]}`}${keyNote}`,
  }
}

export async function executeRecall(
  deps: ToolsDeps,
  config: ToolsConfig,
  rerankCache: RerankCache | undefined,
  args: { query: string; limit?: number },
  exec: ToolExec,
) {
  const { store } = deps
  const cwd = exec.agent?.session?.header?.cwd
  if (!cwd) return { items: [], total: 0, topicSets: [], collections: [] }
  const workspaceKey = workspaceKeyOf(cwd)
  const query = String(args.query ?? '').trim()
  if (!query) return { items: [], total: 0, topicSets: [], collections: [] }
  const options: RecallOptions = {
    limit: Math.max(1, Math.min(20, Number(args.limit) || config.recall.maxItems)),
    minScore: config.recall.minScore,
    halfLifeDays: config.recall.halfLifeDays,
    now: Date.now(),
  }
  const items: Array<{
    kind: 'memory' | 'episode' | 'requirement' | 'file'
    id: string
    title: string
    tags: string[]
    text: string
    score: number
    createdAt: number
    collectionId?: string
    collectionTitle?: string
    collectionTags?: string[]
    version?: number
  }> = []

  await migrateFlatMemories(store, workspaceKey, options.now)
  await migrateMemoryVersions(store, workspaceKey, options.now)

  const versions = new Map<string, number>()
  for (const entry of store.memories.entries()) {
    if (entry[1].workspaceKey !== workspaceKey || entry[1].status !== 'active') continue
    versions.set(entry[0], currentVersionOf(entry[1]))
  }

  const rerankRunner = config.recall.rerank.enabled
    ? createModelRerankRunner({
        ctx: deps.ctx,
        logger: deps.logger,
        ...(exec.agent?.id ? { sessionId: String(exec.agent.id) } : {}),
        timeoutMs: config.recall.rerank.timeoutMs,
      })
    : undefined

  const plan = await planRecall(store, workspaceKey, query, {
    profile: config.recall.profile,
    scenario: 'tool',
    limit: options.limit,
    halfLifeDays: options.halfLifeDays,
    now: options.now,
    minScore: options.minScore,
    rerankPolicy: config.recall.rerank,
    ...(rerankRunner ? { rerankRunner } : {}),
    ...(rerankRunner && rerankCache ? { rerankCache } : {}),
  })

  for (const item of plan.items) {
    items.push({
      kind: 'memory', id: item.memoryId, title: item.title, tags: item.keywords,
      text: item.text, score: item.score, createdAt: item.createdAt,
      collectionId: item.collectionId,
      collectionTitle: item.collectionTitle,
      collectionTags: item.collectionTags,
      version: versions.get(item.memoryId) ?? 1,
    })
  }

  const explain = plan.decision.abstained
    ? '未检索到足够相关的记忆（' + plan.decision.reason + '）；可换关键词或查看 diagnostics。'
    : '按「' + plan.decision.profile + '」档位命中 ' + plan.items.length + ' 条记忆；'
      + '不同词覆盖 ' + plan.diagnostics.intentTokens + '，门控拒绝 '
      + (plan.diagnostics.gateRejected.distinct + plan.diagnostics.gateRejected.index + plan.diagnostics.gateRejected.score)
      + '，集合命中 ' + plan.diagnostics.collectionsMatched + '，rerank=' + plan.diagnostics.rerank.status + '。'

  const ownTopicSetIds = topicSetIdsOf(store, workspaceKey)
  const episodes: Array<[string, Episode]> = []
  for (const entry of store.episodes.entries()) {
    const topicSetId = entry[1].topicSetId
    if (!topicSetId || !ownTopicSetIds.has(topicSetId)) continue
    if (entry[1].summary) episodes.push([entry[0], entry[1]])
  }
  for (const item of recallMemories(
    episodes.map(([id, episode]) => [id, {
      workspaceKey: '', title: '', text: episode.summary, keywords: [], sourceSessionId: episode.sourceSessionId,
      sourceSeq: episode.sourceSeqStart, status: 'active' as const, version: 1, createdAt: episode.timeStart, updatedAt: episode.timeEnd,
    }]),
    query, options,
  )) {
    items.push({ kind: 'episode', id: item.memoryId, title: item.title, tags: item.keywords, text: item.text, score: item.score, createdAt: item.createdAt })
  }

  const requirements: Array<[string, Requirement]> = []
  for (const entry of store.requirements.entries()) {
    if (entry[1].workspaceKey === workspaceKey && entry[1].status === 'open') requirements.push(entry)
  }
  for (const item of recallMemories(
    requirements.map(([id, req]) => [id, {
      workspaceKey: req.workspaceKey, title: '', text: req.text, keywords: req.constraints, sourceSessionId: req.sourceSessionId,
      sourceSeq: req.sourceSeq, status: 'active' as const, version: 1, createdAt: req.createdAt, updatedAt: req.createdAt,
    }]),
    query, options,
  )) {
    items.push({ kind: 'requirement', id: item.memoryId, title: item.title, tags: item.keywords, text: item.text, score: item.score, createdAt: item.createdAt })
  }

  const filemap: Array<[string, FileMapEntry]> = []
  for (const entry of store.filemap.entries()) {
    if (entry[1].workspaceKey === workspaceKey) filemap.push(entry)
  }
  for (const item of recallMemories(
    filemap.map(([key, entry]) => [key, {
      workspaceKey: entry.workspaceKey,
      title: entry.path,
      text: `${entry.role ? entry.role + '：' : ''}${entry.summary}`.trim() || entry.path,
      keywords: entry.keywords,
      sourceSessionId: '', sourceSeq: 0, status: 'active' as const, version: 1, createdAt: entry.annotatedAt, updatedAt: entry.annotatedAt,
    }]),
    query, options,
  )) {
    items.push({ kind: 'file', id: item.memoryId, title: item.title, tags: item.keywords, text: item.text, score: item.score, createdAt: item.createdAt })
  }

  items.sort((a, b) => b.score - a.score || b.createdAt - a.createdAt)

  const topicRows = listTopicSets(store, workspaceKey)
  const topicRanking = rankTopicSetsForRecall(
    topicRows.map(([id, topicSet]) => ({
      id,
      title: topicSet.title,
      summary: topicSet.summary,
      keywords: topicSet.keywords,
      status: topicSet.status,
      workspaceKey: topicSet.workspaceKey,
      lastActiveAt: topicSet.lastActiveAt,
    })),
    query,
    { workspaceKey, maxCandidates: 5 },
  )
  const topicTags = new Map(topicRows.map(([id, topicSet]) => [id, [...topicSet.keywords]]))
  const topicSets = topicRanking.items.map((item) => ({
    id: item.topicSetId,
    title: item.title,
    tags: topicTags.get(item.topicSetId) ?? [],
    score: Math.round(item.normalized * 1000) / 1000,
  }))
  const topicNote = topicSets.length > 0
    ? '；topicSets 是显式查询的候选（不代表激活/归属；切换只走显式 @话题集名、/memory switch 或 memory_topicsets 的 activate）'
    : (topicRanking.query.quality !== 'ok'
        ? '；查询为空/过短/过泛，未返回话题候选（显式查询的宽查只放宽分数，不放宽查询质量）'
        : '')

  return {
    items: items.slice(0, options.limit),
    total: items.length,
    topicSets,
    collections: plan.collections.map((match) => ({
      id: match.collectionId, title: match.title, tags: match.keywords, score: match.score, tier: match.tier,
    })),
    explain: explain + topicNote,
    diagnostics: plan.diagnostics,
  }
}

export async function executeHistory(
  deps: ToolsDeps,
  args: { key?: string; memoryId?: string; limit?: number },
  exec: ToolExec,
) {
  const { store } = deps
  const cwd = exec.agent?.session?.header?.cwd
  if (!cwd) return { memoryId: '', currentVersion: 0, versions: [], total: 0, message: '无法确定当前工作区（agent 会话缺少 cwd）。' }
  const workspaceKey = workspaceKeyOf(cwd)
  const key = args.key?.trim() || undefined
  const memoryId = args.memoryId?.trim() || undefined
  if (!key && !memoryId) {
    return { memoryId: '', currentVersion: 0, versions: [], total: 0, message: '请给出 key 或 memoryId（二选一）。' }
  }
  let found: [string, Memory] | undefined
  if (memoryId) {
    const record = store.memories.get(memoryId)
    if (record && record.workspaceKey === workspaceKey) found = [memoryId, record]
  }
  if (!found && key) found = findMemoryByKey(store, workspaceKey, key)
  if (!found) {
    return {
      memoryId: memoryId ?? '', currentVersion: 0, versions: [], total: 0,
      message: `没有找到记忆${key ? `（key「${key}」）` : `（id ${memoryId}）`}：它可能不属于当前工作区，或已被删除。`,
    }
  }
  const [id, memory] = found
  const cap = Math.max(1, Math.min(50, Number(args.limit) || 20))
  let rows = memoryHistoryOf(store, id)
  if (rows.length === 0) {
    await migrateMemoryVersions(store, workspaceKey)
    rows = memoryHistoryOf(store, id)
  }
  const current = currentVersionOf(memory)
  const versions = rows.slice(-cap).map((row) => ({
    version: row.version,
    updatedAt: row.updatedAt,
    title: row.title ?? '',
    tags: [...(row.tags ?? [])],
    text: row.text,
    changeType: row.changeType,
    ...(row.collectionId ? { collectionId: row.collectionId } : {}),
  }))
  const title = memory.title ?? ''
  const noHistory = memoryVersionsSupported(store) ? '' : '（当前存储域没有 memory_versions 表，无法提供历史）'
  const lines = versions.map((row) =>
    `v${row.version}（${new Date(row.updatedAt).toLocaleString('zh-CN', { hour12: false })}，${row.changeType}）${row.title ? ` ${row.title}` : ''}：${clipMarked(String(row.text ?? ''), 80)}`)
  return {
    memoryId: id,
    title,
    currentVersion: current,
    versions,
    total: versions.length,
    message: `「${title || id}」共 ${versions.length} 个版本（当前 v${current}）${noHistory}：\n${lines.join('\n') || '（无历史行）'}`,
  }
}
