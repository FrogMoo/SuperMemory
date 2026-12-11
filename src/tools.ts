/**
 * Model-visible tools. P0 shipped `memory_remember` / `memory_recall`; P1 adds
 * `memory_dispatch` (async fan-out), `memory_topicsets`, `memory_new_topicset`
 * and `memory_set_model`. Definitions are built with the host's `defineTool`
 * (loaded through the host anchor) so argument/output validation runs on the
 * host's own machinery.
 * @module supermemory/tools
 */
import type { Context } from '@deepseek-ai/cordis'
import type * as Tools from '@deepseek-ai/dsh-tools'
import { runDispatch, type DispatchDeps } from './dispatch.ts'
import { listInterruptedDispatches, renderInterruptedList, resumeDispatch, type ResumeDeps, type ResumeResult } from './resume.ts'
import { loadHostModule } from './host.ts'
import { applyModelSelection, askDefaultModel, enumerateModels, type ModelDeps } from './model.ts'
import { recallMemories, type RecallOptions } from './recall.ts'
import { rankTopicSetsForRecall } from './topicset-plan.ts'
import { deactivateTopicSet, switchTopicSet } from './topicset-actions.ts'
import { createRerankCache, planRecall, type RerankCache } from './retrieval-plan.ts'
import { createModelRerankRunner } from './rerank-model.ts'
import {
  collectionTierNote, collectionWritePolicy, findMemoryConflict, listCollections, migrateFlatMemories,
  resolveCollectionForEntry, touchCollection,
  type CollectionAssignment, type MemoryConflictFinding,
} from './memory-collections.ts'
// R30 需求①: 版本化写路径的唯一入口（就地更新 + 升版 + 历史归档）。
import {
  createMemoryVersioned, currentVersionOf, findMemoryByKey, memoryContentUnchanged, memoryHistoryOf,
  memoryVersionsSupported, migrateMemoryVersions, updateMemoryVersioned,
} from './memory-versions.ts'
// R27 需求④.2: 一条写入整形为 1..N 条原子记忆（无模型时保持 1 条）。
import { splitMemoryEntries } from './memory-split.ts'
import { CAPABILITY_ROUTING_RULES } from './route.ts'
import { clipMarked } from './clip.ts'
import { TITLE_MAX, assessConclusion, deriveTitle, mergeTags, normalizeTags, renderRecordLine, tagsOfBody } from './retrieval.ts'
import { fillTopicShapeOnCreate, noteTopicSetActivated } from './topic-shape.ts'
import type { Episode, FileMapEntry, Memory, Requirement, Signal } from './schema.ts'
import type { Store } from './store.ts'
import { newId, workspaceKeyOf } from './store.ts'
import { createTopicSet, getRouting, listTopicSets, setRouting, topicSetIdsOf } from './topicsets.ts'
import { TOPIC_SET_TITLE_MAX_CHARS, clipEllipsis } from './title.ts'
import { questionsForHub, raiseQuestion, renderQuestionList, resolveQuestions } from './questions.ts'
import { RESUME_NEXT_ACTION } from './round-end.ts'

export interface ToolsDeps {
  ctx: Context
  store: Store
  dispatch: DispatchDeps
  model: ModelDeps
  logger: { warn: (msg: string) => void; info: (msg: string) => void }
}

export interface ToolsConfig {
  rememberEnabled: boolean
  recall: {
    maxItems: number
    minScore: number
    halfLifeDays: number
    profile: 'legacy' | 'balanced' | 'strict'
    shadow: boolean
    rerank: {
      enabled: boolean
      shadow: boolean
      topK: number
      timeoutMs: number
      minCandidates: number
      tieRatio: number
      minQueryTokens: number
      sendBody: boolean
      vetoBelow: number
    }
  }
}

interface ToolExec {
  agent?: { id?: string; session?: { header?: { cwd?: string } } }
}

/** The receipt/error shape `memory_dispatch` returns (matches its output schema). */
interface DispatchResult {
  status: 'dispatched' | 'error' | 'need-confirm'
  dispatchId?: string
  branchSessionId?: string
  groupId?: string
  topicSetId?: string
  message?: string
  /** R24: 收口提示（与 dispatch.ts 的回执同源）。 */
  nextAction?: string
  /** R23: need-confirm 负载（与 dispatch.ts 同源）：候选话题集与判定理由。 */
  candidates?: Array<{ id: string; title: string; score: number }>
  reason?: string
  branches?: Array<{ branchSessionId?: string; task: string; status: 'dispatched' | 'error' | 'need-confirm' }>
}

/** Attach all tools; returns the effect disposer. */
export async function attachTools(ctx: Context, deps: ToolsDeps, config: ToolsConfig): Promise<() => void> {
  const { store } = deps
  const tools = await loadHostModule('@deepseek-ai/dsh-tools') as typeof Tools
  const disposers: Array<() => void> = []
  // R63 (Q07-Q09): conditional rerank uses the REAL JSON adapter (llm-json.ts),
  // but only when the config enables it (default false). The verdict cache is
  // shared by every explicit recall and never stores bodies.
  const rerankCache: RerankCache | undefined = config.recall.rerank.enabled ? createRerankCache() : undefined

  if (config.rememberEnabled) {
    disposers.push(ctx.tools.register(tools.defineTool({
      name: 'memory_remember',
      description: '将一条【结论性】事实记忆写入 SuperMemory：跨会话持久、按工作区隔离。只记结论——可复用的事实、决策、约定、构建命令、文件用途；'
        + '禁止记录过程流水账（先做了什么、执行了哪些命令、第几步、工具调用日志、大段输出），这些留在会话里。'
        + '必须同时给出 title + tags + 正文：标题是一句可扫读的结论（≤48 字），标签是 3–8 个短词（检索索引），正文自包含。'
        + '过长（>1500 字）或明显是步骤/命令日志的内容会被拒绝，请先改写成结论。'
        + '记忆按「记忆集合 + 条目」组织：集合归属由大模型在候选集合中判定（加到某个已有集合，还是新建一个；无模型时退化为标题/标签/正文相似度匹配，'
        + '高/中相似直接复用该集合并追加条目，低相似才新建集合）；可用 collection 指定集合标题、collectionId 指定集合 id。'
        + '一条写入若含多个事实，会先被整形为多条原子记忆（每条独立标题/标签/正文，最多 5 条，回执的 entries 逐条说明归入哪个集合）。'
        + '版本控制（R30）：同一 key 且内容不同 → 就地更新该记忆并 version+1（旧版本归档进 memory_versions，可用 memory_history 溯源）；'
        + '同一 key 且内容相同 → 幂等返回、不升版；无 key → 新建 v1 并写入历史。',
      parameters: {
        text: { type: 'string', required: true, description: '结论正文（自包含、可复用的事实/决策；不要过程流水账）' },
        key: { type: 'string', description: '可选稳定键；同一事实更新时传相同 key' },
        title: { type: 'string', required: true, description: '结论标题（≤48 字）：一句可扫读的话，检索时权重最高' },
        tags: {
          type: 'array',
          required: true,
          description: '标签（3–8 个短词）：检索索引，与正文分离',
          items: { type: 'string' },
        },
        // R22 需求⑤: 相关集合优先复用；显式指定用于模型已经知道该写哪一集的情况。
        collection: { type: 'string', description: '可选：目标记忆集合标题（同名/相似集合会被复用，否则以该标题新建）' },
        collectionId: { type: 'string', description: '可选：目标记忆集合 id（必须已存在）' },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['stored', 'updated', 'conflict', 'duplicate'], required: true },
            memoryId: { type: 'string' },
            title: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
            // R30 需求①: 该记忆的当前版本号（updated=升版后的新版本号）。
            version: { type: 'integer', description: '当前记忆的版本号（同 key 更新后为升版后的新版本）' },
            // R22 需求④⑤: which memory collection the entry landed in, and how.
            collectionId: { type: 'string', description: '所属记忆集合 id' },
            collectionTitle: { type: 'string', description: '所属记忆集合标题' },
            collectionTier: {
              type: 'string',
              enum: ['high', 'medium', 'low', 'explicit', 'llm'],
              description: '复用档位：high/medium=命中已有集合，llm=模型判定，low=新建集合，explicit=调用方指定',
            },
            collectionCreated: { type: 'boolean', description: '本次是否新建了集合' },
            // R27 需求④.2: 一条写入可被整形为多条原子记忆；entries 逐条回执。
            split: { type: 'integer', description: '本次写入被拆分为几条原子记忆（1=未拆分）' },
            entries: {
              type: 'array',
              description: '逐条原子记忆的写入结果（各自的内存 id/标题/标签/所属集合）',
              items: {
                type: 'object',
                properties: {
                  memoryId: { type: 'string' },
                  title: { type: 'string' },
                  tags: { type: 'array', items: { type: 'string' } },
                  collectionId: { type: 'string', description: '所属记忆集合 id' },
                  collectionTitle: { type: 'string', description: '所属记忆集合标题' },
                  collectionTier: {
                    type: 'string',
                    enum: ['high', 'medium', 'low', 'explicit', 'llm'],
                    description: '复用档位：high/medium=命中已有集合，llm=模型判定，low=新建集合，explicit=调用方指定',
                  },
                },
                additionalProperties: false,
              },
            },
            message: { type: 'string', required: true },
            conflict: {
              type: 'object',
              properties: {
                memoryId: { type: 'string', required: true },
                text: { type: 'string', required: true },
              },
              additionalProperties: false,
            },
          },
          additionalProperties: false,
        },
        render: (_args, value) => [{ type: 'text', text: String((value as { message?: string }).message ?? '') }],
      },
      async execute(args: { text: string; key?: string; title?: string; tags?: string[] | string; collection?: string; collectionId?: string }, exec: ToolExec) {
        const cwd = exec.agent?.session?.header?.cwd
        if (!cwd) return { status: 'conflict' as const, message: '无法确定当前工作区（agent 会话缺少 cwd），已拒绝写入。' }
        const workspaceKey = workspaceKeyOf(cwd)
        const text = String(args.text ?? '').trim()
        if (!text) return { status: 'conflict' as const, message: 'text 不能为空。' }
        // R19 需求⑧: the write path enforces "结论, not transcript" even when a
        // model ignores the description — overlength / step logs are refused
        // with an actionable message instead of polluting recall.
        const verdict = assessConclusion(text)
        if (!verdict.ok) return { status: 'conflict' as const, message: verdict.message }
        const key = args.key?.trim() || undefined
        const title = String(args.title ?? '').trim().slice(0, TITLE_MAX) || deriveTitle(text)
        const tags = mergeTags(normalizeTags(args.tags), tagsOfBody(text))
        if (!title) return { status: 'conflict' as const, message: '标题不能为空：请给出一句可扫读的结论标题。' }
        if (tags.length === 0) return { status: 'conflict' as const, message: '至少需要 1 个标签（3–8 个短词）作为检索索引。' }
        const now = Date.now()

        // R22 需求④: assign legacy flat records to collections before deciding
        // where this entry goes — a reused collection must include the entries
        // that already exist for the same tags/title.
        await migrateFlatMemories(store, workspaceKey, now)
        // R30 需求①: 旧记忆补 v1 历史（幂等；没有历史表时自动跳过）。
        await migrateMemoryVersions(store, workspaceKey, now)

        // R27 需求④.2: 一条写入先「整形」为 1..N 条原子记忆。有模型时才调用
        // （一次；无模型/预判不通过/失败都保持 1 条，与旧行为一致）。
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
        // R30 需求①: 同 key 就地更新（version+1，旧版本归档）的结果。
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
          // R30 需求①: 同 key 且存在 → 就地更新 + 升版（取代旧的「冲突不覆盖」）。
          // 拆分后每条是独立事实，调用方的单个 key 无法标识 N 行，因此只有
          // 未拆分写入才走同 key 更新。
          const sameKey = !split && key ? findMemoryByKey(store, workspaceKey, key) : undefined
          if (sameKey) {
            const [memoryId, existing] = sameKey
            // 幂等快速判定：内容三要素都没变、调用方也没指定集合时，直接回报
            // 「未重复写入」——先不解析集合归属，避免顺手新建一个空集合。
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
                ...collectionWritePolicy(config.recall.profile),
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
              // 幂等：同 key 同内容 → 不升版、不写历史。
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
          // 无 key（或拆分写入）：按正文判重，相同内容不重复写入。
          const existing = findMemoryConflict(store, workspaceKey, { text: entry.text })
          if (existing) {
            duplicates.push(existing)
            continue
          }
          // R22 需求⑤ + R27 需求④.3: prefer an existing related collection over
          // opening a new one; with a model available the MODEL decides which
          // candidate to reuse (or that a new set is warranted).
          const assignment = await resolveCollectionForEntry(
            store, workspaceKey, { title: entry.title, keywords: entryTags, text: entry.text }, {
              ...(args.collectionId ? { collectionId: String(args.collectionId) } : {}),
              ...(args.collection ? { collection: String(args.collection) } : {}),
              now,
              deps: decisionDeps,
              ...collectionWritePolicy(config.recall.profile),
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
            // A split write stores independent facts; the caller's single key
            // cannot identify N rows, so it is not carried over.
            ...(!split && key ? { key } : {}),
            ...(assignment.collectionId ? { collectionId: assignment.collectionId } : {}),
            sourceSessionId: String((exec.agent as { id?: string } | undefined)?.id ?? 'tool'),
            sourceSeq: 0,
          }, now)
          if (assignment.collectionId) await touchCollection(store, assignment.collectionId, now)
          stored.push({ memoryId, title: entry.title, text: entry.text, tags: entryTags, assignment })
        }

        // R30 需求①: 同 key 就地更新 —— 回执报「已更新到 vN」（附集合归属说明）。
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
          // 每条都已存在：与旧行为一致地回报 duplicate，不写任何行。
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
          // R30 需求①: 新建记忆的版本号（v1，历史行同步归档）。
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
      },
    })))
  }

  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_recall',
    description: '检索 SuperMemory：结论性事实记忆（memories）、归档梗概（episodes）、需求（requirements）与项目文件地图（filemap），按当前工作区隔离，'
      + '关键词 + 时间衰减规则评分。回答"之前说过什么/做过什么"类问题前先用本工具检索；记忆只存结论，不是过程日志。'
      + '记忆采用两级检索：先按查询匹配「记忆集合」，再在集合内精选条目（标题×4/标签×3/正文×1 + 集合级上下文），'
      + '命中的记忆条目会带上所属集合的 id/标题/标签与 version（当前版本号；历史版本用 memory_history 溯源）；'
      + 'collections 是命中的记忆集合（按分排序）。'
      + '返回的 topicSets 是**显式查询**得到的相关话题候选（同一候选层与排序；具体查询可宽查，空/短/通用词查询不返回候选；只是候选）。'
      + '候选不等于激活或归属：不要因为命中就新建/切换话题集；需要归属时用返回的 id 显式派发，'
      + '要切换当前对话的激活集只能由用户显式 @、面板激活、/memory switch 或 memory_topicsets 的 activate。',
    parameters: {
      query: { type: 'string', required: true, description: '检索问题或关键词' },
      limit: { type: 'integer', description: `返回条数上限，默认 ${config.recall.maxItems}` },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['memory', 'episode', 'requirement', 'file'], required: true },
                id: { type: 'string', required: true },
                title: { type: 'string', description: '标题：检索命中的索引字段，优先阅读' },
                tags: { type: 'array', items: { type: 'string' }, description: '标签' },
                text: { type: 'string', required: true, description: '正文' },
                // R30 需求①: recall 只返回当前版本；version 供溯源（memory_history）。
                version: { type: 'integer', description: '当前记忆的版本号（仅 memory 类条目）' },
                // R22 需求④: the memory collection this entry belongs to.
                collectionId: { type: 'string', description: '所属记忆集合 id（未归集时为空）' },
                collectionTitle: { type: 'string', description: '所属记忆集合标题' },
                collectionTags: { type: 'array', items: { type: 'string' }, description: '所属记忆集合标签' },
                score: { type: 'number', required: true },
                createdAt: { type: 'integer' },
              },
              additionalProperties: false,
            },
          },
          total: { type: 'integer', required: true },
          // R19 需求⑧ / R30 D4: 显式查询的相关话题候选；不代表激活或归属。
          topicSets: {
            type: 'array',
            description: '显式查询返回的相关话题候选（同一候选层/排序；具体查询可宽查，低质量查询为空；只是候选，不代表激活或归属）',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                tags: { type: 'array', items: { type: 'string' } },
                score: { type: 'number', required: true },
              },
              additionalProperties: false,
            },
          },
          // R22 需求④⑤: the memory collections matched by this query (stage 1).
          collections: {
            type: 'array',
            description: '命中的记忆集合（两级检索第一级，按匹配分排序）',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                tags: { type: 'array', items: { type: 'string' } },
                score: { type: 'number', required: true },
                tier: { type: 'string', enum: ['high', 'medium', 'low'] },
              },
              additionalProperties: false,
            },
          },
          explain: { type: 'string', description: '一句话说明：命中几条、门控拒绝多少、集合/rerank 状态（不含正文）' },
          diagnostics: {
            type: 'object',
            description: '结构化诊断：只含 id/hash/计数，不落正文',
            properties: {
              queryHash: { type: 'string' },
              queryTokens: { type: 'integer' },
              intentTokens: { type: 'integer' },
              candidateCount: { type: 'integer' },
              collectionsMatched: { type: 'integer' },
              abstained: { type: 'boolean' },
              reason: { type: 'string' },
              budgetUsedTokens: { type: 'integer' },
              gateRejected: {
                type: 'object',
                properties: {
                  distinct: { type: 'integer' }, index: { type: 'integer' },
                  score: { type: 'integer' }, total: { type: 'integer' },
                },
                additionalProperties: false,
              },
              rerank: { type: 'object', properties: { status: { type: 'string' }, changed: { type: 'integer' } }, additionalProperties: false },
              injected: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', required: true },
                    score: { type: 'number' },
                    collectionBoost: { type: 'number' },
                    reason: { type: 'string' },
                  },
                  additionalProperties: false,
                },
              },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      render: (_args, value) => {
        const items = (value as { items?: Array<{ title?: string; text: string; tags?: string[]; collectionTitle?: string }> }).items ?? []
        const topicSets = (value as { topicSets?: Array<{ title: string }> }).topicSets ?? []
        const collections = (value as { collections?: Array<{ title: string }> }).collections ?? []
        const collectionHint = collections.length > 0 ? `\n相关记忆集合：${collections.map((c) => c.title).join('、')}` : ''
        const hint = (topicSets.length > 0 ? `\n相关话题集（显式查询候选，不代表激活/归属）：${topicSets.map((topicSet) => topicSet.title).join('、')}` : '') + collectionHint
        const explain = (value as { explain?: string }).explain ? `\n${(value as { explain?: string }).explain}` : ''
        if (items.length === 0) return [{ type: 'text', text: `（未检索到相关记忆）${hint}${explain}` }]
        return [{
          type: 'text',
          text: items.map((item, i) => `${i + 1}. ${renderRecordLine({ title: item.title, text: item.text, tags: item.tags, collection: item.collectionTitle })}`).join('\n') + hint,
        }]
      },
    },
    async execute(args: { query: string; limit?: number }, exec: ToolExec) {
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
        /** R30 需求①: 该记忆的当前版本号（recall 只返回当前版本）。 */
        version?: number
      }> = []
      // R22 需求④⑤: two-stage retrieval — legacy flat records are folded into
      // collections first, then stage 1 ranks collections and stage 2 ranks the
      // entries (direct title/tag/body score + collection-level context).
      await migrateFlatMemories(store, workspaceKey, options.now)
      // R30 需求①: 旧记忆补 v1 历史（幂等；没有历史表时自动跳过）。
      await migrateMemoryVersions(store, workspaceKey, options.now)
      const collections = listCollections(store, workspaceKey)
      const memories: Array<[string, Memory]> = []
      const versions = new Map<string, number>()
      for (const entry of store.memories.entries()) {
        if (entry[1].workspaceKey !== workspaceKey || entry[1].status !== 'active') continue
        memories.push(entry)
        versions.set(entry[0], currentVersionOf(entry[1]))
      }
      // R63: explicit recall uses the SAME collection-aware plan as auto injection,
      // but in the 'tool' scenario it stays wider (weak/index-less hits are kept
      // with an explain/diagnostic instead of abstaining).
      // R63 rerank: token-based, never a new candidate — the adapter only scores
      // the L1 whitelist. Disabled by default; shadow by default when enabled.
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
      const collectionRecall = { collections: plan.collections }
      const explain = plan.decision.abstained
        ? '未检索到足够相关的记忆（' + plan.decision.reason + '）；可换关键词或查看 diagnostics。'
        : '按「' + plan.decision.profile + '」档位命中 ' + plan.items.length + ' 条记忆；'
          + '不同词覆盖 ' + plan.diagnostics.intentTokens + '，门控拒绝 '
          + (plan.diagnostics.gateRejected.distinct + plan.diagnostics.gateRejected.index + plan.diagnostics.gateRejected.score)
          + '，集合命中 ' + plan.diagnostics.collectionsMatched + '，rerank=' + plan.diagnostics.rerank.status + '。'
      // Workspace isolation (D4): episodes have no workspaceKey of their own —
      // they join through their topic set. Without this filter a recall in
      // workspace A surfaced workspace B's archived summaries.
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
      // P2: the project file map answers "这个文件干什么".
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
      // R30/D4: topic candidates come from the SAME candidate layer / ordering as
      // route/prestep/dispatch. Explicit recall may be broader (single signal),
      // but it stays a CANDIDATE list — never an activation or ownership claim.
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
        ? '；topicSets 是显式查询的候选（不代表激活/归属；切换只走显式 @、面板或 /memory switch）'
        : (topicRanking.query.quality !== 'ok'
            ? '；查询为空/过短/过泛，未返回话题候选（显式查询的宽查只放宽分数，不放宽查询质量）'
            : '')
      return {
        items: items.slice(0, options.limit),
        total: items.length,
        topicSets,
        collections: collectionRecall.collections.map((match) => ({
          id: match.collectionId, title: match.title, tags: match.keywords, score: match.score, tier: match.tier,
        })),
        explain: explain + topicNote,
        diagnostics: plan.diagnostics,
      }
    },
  })))

  // R30 需求①: 记忆版本历史（溯源）。同一 key 的就地更新会把旧版本归档进
  // memory_versions，本工具按 key 或 memoryId 读出全部版本。
  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_history',
    description: '查看一条记忆的全部历史版本（版本号/时间/标题/标签/正文/changeType），用于溯源「这个结论以前是什么」。'
      + '入参 key 或 memoryId 二选一（都不传时返回空）。memory_recall 只返回当前版本；本工具返回该记忆的完整版本序列。',
    parameters: {
      key: { type: 'string', description: '记忆的稳定键（与 memory_remember 的 key 一致）' },
      memoryId: { type: 'string', description: '记忆 id（memory_recall 回执里的 id）' },
      limit: { type: 'integer', description: '返回版本数上限，默认 20' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          memoryId: { type: 'string', required: true },
          title: { type: 'string', description: '当前标题' },
          currentVersion: { type: 'integer', required: true },
          versions: {
            type: 'array',
            required: true,
            description: '全部历史版本（按版本号升序；最后一条即当前版本）',
            items: {
              type: 'object',
              properties: {
                version: { type: 'integer', required: true },
                updatedAt: { type: 'integer', required: true },
                title: { type: 'string' },
                tags: { type: 'array', items: { type: 'string' } },
                text: { type: 'string', required: true },
                changeType: { type: 'string', enum: ['create', 'update', 'migrate'] },
                collectionId: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
          total: { type: 'integer', required: true },
          message: { type: 'string', required: true },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: String((value as { message?: string }).message ?? '') }],
    },
    async execute(args: { key?: string; memoryId?: string; limit?: number }, exec: ToolExec) {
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
        // 旧记忆若还没补 v1 历史（例如从未 recall/remember 过），先惰性补齐再读。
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
    },
  })))

  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_topicsets',
    description: '列出当前工作区的话题集（标题/梗概/分支状态/默认模型），或查看单个话题集的详情。'
      + '显式动作（唯一会改变当前对话激活集的工具入口）：action=activate 且 topicSet=<名称> 做规范化唯一匹配后激活/恢复（重名只列候选、不切换）；'
      + 'action=deactivate 取消激活（保留历史归属）。'
      + '注意：列表/候选不等于激活；用户没显式要求时不要自行激活或新建重复集。',
    parameters: {
      topicSetId: { type: 'string', description: '可选；提供则返回该话题集详情' },
      action: { type: 'string', enum: ['list', 'activate', 'deactivate'], description: '默认 list；activate/deactivate 是显式用户动作' },
      topicSet: { type: 'string', description: 'action=activate 时的名称（规范化精确匹配；也接受标题+空格的唯一前缀）' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                tags: { type: 'array', items: { type: 'string' }, description: '标签（keywords）' },
                summary: { type: 'string', required: true, description: '正文/梗概' },
                sessions: { type: 'integer', required: true, description: '该话题集下的会话数' },
                branches: { type: 'integer', required: true, description: '同 sessions（兼容字段）' },
                model: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
          total: { type: 'integer', required: true },
          status: { type: 'string', enum: ['ok', 'error'], description: '显式动作结果；list 时为 ok' },
          activeTopicSetId: { type: 'string', description: '当前会话的激活话题集 id（未激活时缺省）' },
          message: { type: 'string', description: '显式动作的回执（拒绝/歧义/取消都会说明）' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => {
        const v = value as { status?: string; message?: string }
        if (v.status === 'error') return [{ type: 'text', text: v.message ?? '操作失败。' }]
        const items = (value as {
          items?: Array<{ title: string; tags?: string[]; summary: string; sessions?: number; branches?: number; model?: string }>
        }).items ?? []
        if (v.message && items.length === 0) return [{ type: 'text', text: v.message }]
        if (items.length === 0) return [{ type: 'text', text: '（当前工作区暂无话题集）' }]
        return [{
          type: 'text',
          text: items.map((i) => {
            const count = i.sessions ?? i.branches ?? 0
            const tags = i.tags && i.tags.length > 0 ? ` ｜标签: ${i.tags.join('、')}` : ''
            return `- 【${i.title}】${count} 个会话${i.model ? ' · ' + i.model : ''}${tags}${i.summary ? '：' + clipMarked(i.summary, 80) : ''}`
          }).join('\n'),
        }]
      },
    },
    async execute(args: { topicSetId?: string; action?: 'list' | 'activate' | 'deactivate'; topicSet?: string }, exec: ToolExec) {
      const cwd = exec.agent?.session?.header?.cwd
      if (!cwd) return { items: [], total: 0, status: 'error' as const, message: '无法确定当前工作区。' }
      const workspaceKey = workspaceKeyOf(cwd)
      const sessionId = String(exec.agent?.id ?? '')
      const action = args.action ?? 'list'
      if (action !== 'list' && !sessionId) {
        return { items: [], total: 0, status: 'error' as const, message: '无法确定当前会话，显式激活/取消未执行。' }
      }
      if (action === 'deactivate') {
        const result = await deactivateTopicSet(store, sessionId)
        return { items: [], total: 0, status: 'ok' as const, message: result.message }
      }
      if (action === 'activate') {
        if (!String(args.topicSet ?? '').trim()) {
          return { items: [], total: 0, status: 'error' as const, message: 'action=activate 需要 topicSet=<话题集名称>；未改变激活集。' }
        }
        const result = await switchTopicSet(
          store,
          { sessionId, workspaceKey, name: String(args.topicSet).trim() },
          { ctx, logger: deps.logger },
        )
        const active = getRouting(store, sessionId)?.activeTopicSetId
        return {
          items: [], total: 0,
          status: result.ok ? 'ok' as const : 'error' as const,
          message: result.message,
          ...(active ? { activeTopicSetId: active } : {}),
        }
      }
      const toItem = (id: string, topicSet: {
        title: string
        summary: string
        keywords: string[]
        members: unknown[]
        defaultModel?: { provider: string; model: string }
      }) => ({
        id,
        title: topicSet.title,
        tags: topicSet.keywords,
        summary: topicSet.summary,
        sessions: topicSet.members.length,
        branches: topicSet.members.length,
        ...(topicSet.defaultModel ? { model: `${topicSet.defaultModel.provider}/${topicSet.defaultModel.model}` } : {}),
      })
      if (args.topicSetId) {
        const topicSet = store.topicsets.get(String(args.topicSetId))
        if (!topicSet) return { items: [], total: 0 }
        return { items: [toItem(String(args.topicSetId), topicSet)], total: 1 }
      }
      const items = listTopicSets(store, workspaceKey).map(([id, topicSet]) => toItem(id, topicSet))
      return { items, total: items.length }
    },
  })))

  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_new_topicset',
    description: '为当前讨论新建一个话题集（可按提示选择默认模型），并立即激活。'
      + '必须同时给出 title + tags + summary，不要只给标题：标题是一句可扫读的话，标签是 3–8 个检索短词，'
      + '正文说明这个话题集到底要做什么。显式开新话题时使用；不确定时先 memory_topicsets 查看已有话题集。',
    parameters: {
      title: { type: 'string', required: true, description: '话题集标题（简短）' },
      tags: {
        type: 'array',
        description: '标签（3–8 个短词）：检索索引，必填建议；缺省会用标题/摘要派生',
        items: { type: 'string' },
      },
      summary: { type: 'string', description: '正文/梗概（≤500 字）：这个话题集到底要做什么，必填建议' },
      askModel: { type: 'boolean', description: '是否询问默认模型；默认询问' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['created', 'error'], required: true },
          topicSetId: { type: 'string' },
          title: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          model: { type: 'string' },
          message: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => {
        const v = value as { status: string; title?: string; tags?: string[]; model?: string; message?: string }
        if (v.status === 'created') {
          return [{ type: 'text', text: `已创建并激活话题集『${v.title ?? ''}』${v.tags && v.tags.length > 0 ? '（标签：' + v.tags.join('、') + '）' : ''}${v.model ? '（默认模型 ' + v.model + '）' : ''}` }]
        }
        return [{ type: 'text', text: v.message ?? '创建失败。' }]
      },
    },
    async execute(args: { title: string; tags?: string[] | string; summary?: string; askModel?: boolean }, exec: ToolExec) {
      const cwd = exec.agent?.session?.header?.cwd
      const sessionId = String(exec.agent?.id ?? '')
      if (!cwd || !sessionId) return { status: 'error' as const, message: '无法确定当前会话。' }
      const workspaceKey = workspaceKeyOf(cwd)
      let model
      if (args.askModel !== false) {
        model = await askDefaultModel(deps.model, exec.agent)
      }
      // Whole up to TOPIC_SET_TITLE_MAX_CHARS, "…" beyond (was slice(0, 40)).
      const title = clipEllipsis(String(args.title ?? '').trim(), TOPIC_SET_TITLE_MAX_CHARS)
      if (!title.trim()) return { status: 'error' as const, message: '标题不能为空。' }
      // R18: the three layers are always written. A model that forgot tags gets
      // the title/body vocabulary as a fallback, never an empty index.
      // Topic-set text (title + summary), not a memory body: keep the index.
      const tags = mergeTags(normalizeTags(args.tags), tagsOfBody(`${title} ${args.summary ?? ''}`, { shortFactGuard: false }))
      const topicSetId = await createTopicSet(store, {
        workspaceKey,
        title,
        keywords: tags,
        summary: String(args.summary ?? '').slice(0, 500),
        ...(model ? { defaultModel: model } : {}),
      })
      await setRouting(store, sessionId, { activeTopicSetId: topicSetId, driftCount: 0 })
      // R19 需求⑥: only a caller that supplied no tags AND no body needs the
      // model fallback (the tool contract asks for both, so this is a degraded
      // path, not the normal one — no extra token burn on a well-formed call).
      const explicitTags = normalizeTags(args.tags)
      if (explicitTags.length === 0 || !String(args.summary ?? '').trim()) {
        try {
          await fillTopicShapeOnCreate(
            { ctx: deps.ctx, store, logger: deps.logger },
            topicSetId,
            '',
            { tags: explicitTags.length === 0, summary: !String(args.summary ?? '').trim() },
          )
        } catch (error) {
          deps.logger.warn('supermemory: topic-set shape generation skipped: ' + String(error).slice(0, 160))
        }
      }
      noteTopicSetActivated({ ctx: deps.ctx, store, logger: deps.logger }, topicSetId)
      const stored = store.topicsets.get(topicSetId)
      return {
        status: 'created' as const,
        topicSetId,
        title: stored?.title ?? title,
        tags: stored?.keywords ?? tags,
        ...(model ? { model: `${model.provider}/${model.model}` } : {}),
      }
    },
  })))

  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_dispatch',
    description: '把实质工作异步派发到话题集的分支会话（在全新对话中执行，不在主对话框直接完成操作）：插件先落账，随即唤醒分支并立即返回回执，'
      + '本会话（中枢）不阻塞。分支完成后结果会以 relay 形式主动送回本会话。'
      + '中枢只做判断、派发与汇总：不要自己读改文件/跑命令，把操作交给分支。'
      + '简单问答不要派发——上下文卡/recall 能答的中枢直接答。'
      + '需求多或复杂时用 tasks[] 拆成多个分支并行协同：每个任务一个独立分支，全部到达终态后只回送一次汇总，失败成员单独标注；'
      + '并行组里的任务必须自包含、互不依赖，不要把一个可拆分的大任务塞进单个分支串行做。'
      + 'mode 语义：auto（默认）复用空闲的匹配分支、否则新建，绝不在忙碌分支里合并另一个任务；'
      + 'continue 显式续派同一条分支（忙则排队，用于同一任务的后续）；fork 从父分支最近已完成轮次开新分支；new 强制新建。'
      + '分支归属话题集、可被同一话题集下的多个中枢复用/共享（不按中枢隔离）；不要为同一件工作反复新建分支造成重复或分裂。'
      + '话题集匹配（未显式给 topicSetId 且本会话没有激活话题集时）：插件按任务与同工作区现有话题集的相似度三档处置——'
      + '高相似：直接复用该话题集（不新建，回执注明复用了哪个集）；'
      + '中等相似：不派发也不新建，返回 need-confirm 与候选列表（id/标题/分数），中枢应立即用 ask_user_question 转问用户：'
      + '复用哪个候选（用户选定后带 topicSetId 重新派发）、强制新建（forceNewTopicSet=true）还是改述任务；'
      + '低相似/无候选：才自动新建（标题=任务首行）。跨工作区的话题集绝不参与匹配。'
      + '可选 purpose：用一句话显式声明本任务的「用途」（如「修复构建脚本」「验证 R63 全量冒烟」）。'
      + '不填时插件从任务文本派生用途指纹；用途判定决定 auto 是否复用：'
      + '同一用途的直接后续才复用，主题相近但职责不同会新建分支并附前序结论摘要，用途不明确一律新建。'
      + '一次性验证类任务传 kind:"verify"：归入「<工作区目录名> · 验证」话题集（优先复用已有的），不要为每次验证新建话题集。'
      + '派发前优先考虑复用已有话题集；确认必须开新话题时才用 forceNewTopicSet=true，不要人为制造碎片化。'
      + 'capabilities 在派发前设定分支的能力边界（写进分支首条消息并尽量用 tools.restrict 落实）：'
      + 'full=与中枢一致（可读写文件 + 跑命令，改代码/构建/验证时用）；'
      + 'read-write=可读改文件但不能跑命令（默认，纯代码编辑/审阅改动用）；'
      + 'read=只读审阅（不能写文件、不能跑命令，只做分析/评审）；'
      + 'minimal=最小（只读文件 + memory_* / send_message / wait_agent，做汇总或轻量核对）。'
      + '派发前先想清楚是否需要改代码/跑命令，不要一律用 full。'
      + '分支遇到需要用户裁决的问题会用 memory_raise_question 上交中枢（永不直接问用户）；'
      + '收到 relay 或用户新消息时用 memory_questions 汇总所有分支的问题，再用 ask_user_question 一次提问。'
      + 'R61 错误闸门：分支发生额度/配额/鉴权/模型路由等确定性错误时，插件会回送真实错误并生成阻塞问题；'
      + '在用户裁决前本工具会拒绝新的派发。先用 memory_questions 汇总询问，用户选定后调用 memory_resume 带 dispatchId 与 provider/model（可选 reasoningEffort）继续原分支。'
      + 'R24 收口：本工具立即返回回执、不阻塞；拿到回执后请直接结束本轮回复——不要调用 wait_agent 等分支、不要轮询分支状态。'
      + '分支完成后 relay 会作为新消息自动送达本会话并开启新一轮对话，届时再汇总转述。',
    parameters: {
      task: { type: 'string', description: '单个任务描述（自包含）；与 tasks 二选一' },
      tasks: {
        type: 'array',
        description: '多个任务描述（2 个以上）→ 并行组，全部终态后单次汇总回送',
        items: { type: 'string' },
      },
      topicSetId: { type: 'string', description: '目标话题集；省略则用本会话当前激活的话题集' },
      forceNewTopicSet: { type: 'boolean', description: '强制新建话题集（绕过相似度匹配复用）；默认 false' },
      kind: { type: 'string', enum: ['verify'], description: '任务性质：verify=一次性验证，归入「<工作区目录名> · 验证」话题集（优先复用已有的）' },
      mode: { type: 'string', enum: ['auto', 'continue', 'fork', 'new'], description: '分支获取方式；默认 auto' },
      purpose: {
        type: 'string',
        description: '可选：显式声明本任务的用途（如「修复构建脚本」）。不填则由任务文本派生用途指纹；'
          + '用途是 auto 复用的判定依据（同一用途的直接后续才复用，职责不同会新建并附前序结论摘要）。',
      },
      capabilities: {
        type: 'string',
        enum: ['read', 'read-write', 'full', 'minimal'],
        description: '分支能力边界（默认 read-write）：full=读写+命令（改代码/构建用）；'
          + 'read-write=读写无命令（默认）；read=只读审阅；minimal=只读+记忆/汇总类工具。越界由插件在分支作用域内限制。',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['dispatched', 'error', 'need-confirm'], required: true },
          dispatchId: { type: 'string' },
          branchSessionId: { type: 'string' },
          groupId: { type: 'string' },
          topicSetId: { type: 'string' },
          message: { type: 'string' },
          // R23: need-confirm payload — the hub offers these to the user.
          candidates: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                score: { type: 'number' },
              },
              additionalProperties: false,
            },
          },
          reason: { type: 'string' },
          // R63 (plan §10.5): structured acquisition outcome (optional; older
          // hosts/readers keep using reason/message unchanged).
          action: { type: 'string', enum: ['reused', 'continued', 'new', 'forked'] },
          reused: {
            type: 'object',
            description: '复用/续派时：被复用分支、累计复用次数（仅观测，不封存）、用途是否一致',
            properties: {
              branchSessionId: { type: 'string', required: true },
              reuseCount: { type: 'integer' },
              purposeMatch: { type: 'boolean' },
            },
            additionalProperties: false,
          },
          dimensions: {
            type: 'object',
            description: '两个相关性维度分别报告（主题相似度 / 任务连续性），不合并成单一总分',
            properties: {
              topicSimilarity: { type: 'string', enum: ['high', 'mid', 'low'] },
              continuity: { type: 'string', enum: ['high', 'mid', 'low'] },
            },
            additionalProperties: false,
          },
          candidatesConsidered: { type: 'integer', description: '参与判定的候选分支数' },
          rejected: {
            type: 'array',
            description: '未通过硬门槛的候选及其原因（busy/last-failed/last-interrupted/sealed/capability-mismatch/branch-purpose-unclear）',
            items: {
              type: 'object',
              properties: {
                branchSessionId: { type: 'string', required: true },
                why: { type: 'string', required: true },
              },
              additionalProperties: false,
            },
          },
          // R23: the hub ends its turn on this receipt instead of polling.
          nextAction: { type: 'string' },
          // R19 协同①: a parallel group reports every task + the branch it got,
          // so the hub can name the branches in its own summary immediately.
          branches: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                branchSessionId: { type: 'string' },
                task: { type: 'string', required: true },
                status: { type: 'string', required: true },
                action: { type: 'string', enum: ['reused', 'continued', 'new', 'forked'] },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      render: (_args, value) => {
        const v = value as {
          status: string; branchSessionId?: string; groupId?: string; message?: string; nextAction?: string
          candidates?: Array<{ id?: string; title?: string; score?: number }>
          reason?: string
          branches?: Array<{ branchSessionId?: string; task: string; status: string }>
        }
        if (v.status === 'need-confirm') {
          const lines = [v.message ?? '任务与现有话题集中等相似，尚未派发，等待用户裁决。']
          if (v.candidates && v.candidates.length > 0) {
            lines.push('候选话题集：')
            v.candidates.forEach((row, index) => {
              lines.push(`${index + 1}. 『${row.title ?? ''}』（${row.id ?? ''}${row.score !== undefined ? `，分数 ${row.score}` : ''}）`)
            })
          }
          if (v.reason) lines.push('判定理由：' + v.reason)
          return [{ type: 'text', text: lines.join('\n') }]
        }
        if (v.status === 'dispatched') {
          const lines = [v.message ?? `已派发到分支 ${v.branchSessionId}；完成后结果会主动送回本会话。`]
          // R24: the last line tells the hub to END this turn (relay starts the next one).
          if (v.nextAction) lines.push(v.nextAction)
          if (v.branches && v.branches.length > 0) {
            lines.push('分支清单：')
            v.branches.forEach((row, index) => {
              lines.push(`${index + 1}. ${row.status === 'dispatched' ? '✅' : '❌'} ${clipMarked(String(row.task ?? ''), 40)}`
                + `${row.branchSessionId ? ` → ${row.branchSessionId}` : ''}`)
            })
          }
          return [{ type: 'text', text: lines.join('\n') }]
        }
        return [{ type: 'text', text: v.message ?? '派发失败。' }]
      },
    },
    async execute(
      args: {
        task?: string
        tasks?: string[]
        topicSetId?: string
        mode?: 'auto' | 'continue' | 'fork' | 'new'
        capabilities?: 'read' | 'read-write' | 'full' | 'minimal'
        forceNewTopicSet?: boolean
        kind?: 'verify'
        /** R63: explicit duty declaration; omitted = derived from the task. */
        purpose?: string
      },
      exec: ToolExec,
    ): Promise<DispatchResult> {
      // The tool contract is a receipt/error VALUE, never a thrown exception:
      // an unexpected storage/agent failure must not surface as a tool crash.
      try {
        return await runDispatch(deps.dispatch, args, exec)
      } catch (error) {
        deps.logger.warn(`supermemory: memory_dispatch threw: ${String(error).slice(0, 200)}`)
        return { status: 'error', message: `派发异常：${String(error).slice(0, 200)}` }
      }
    },
  })))

  // E: 中断任务续跑。插件被中断/关闭后分支会话保留（不删除），恢复后由用户
  // 决定继续哪些：无参=清单；带 dispatchIds=续跑（优先续接被保留的分支会话，
  // 会话无法恢复才带「原始任务 + 已完成部分」上下文重派发到新分支）。
  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_resume',
    description: '继续被中断的任务（插件重载/关闭或 DSH 退出导致；分支会话已保留，未删除）。'
      + '无参 = 返回被中断任务清单（dispatchId、话题集、任务摘要、分支会话标识、中断时间、已完成部分）；'
      + '带 dispatchIds（可多个）= 续跑指定任务：优先续接被保留的分支会话（同一会话同一日志续投「原始任务 + 已完成部分」），'
      + '会话无法恢复时才带同样上下文重派发到新分支，并用 resumeOf/resumedBy 在台账关联原 dispatchId。'
      + '已交付、仍在进行中的任务不会被续跑。'
      + 'R61：自主失败（例如额度/配额/鉴权/模型路由错误）经用户裁决后可续跑——传 allowFailed=true，并用 provider/model（可选 reasoningEffort）指定修改后的模型；'
      + '确定性错误不允许 retrySameModel=true（原模型重试），可重试的瞬时错误才允许。续跑会携带原任务、已完成部分和真实错误上下文，避免重复已完成副作用。'
      + 'R24 收口：续跑同样立即返回、不阻塞；返回后请直接结束本轮回复，不要 wait_agent 或轮询等待分支——分支完成后 relay 会自动开启新一轮对话。',
    parameters: {
      dispatchIds: {
        type: 'array',
        description: '要续跑的 dispatchId（多个）；省略 = 只返回被中断任务清单',
        items: { type: 'string' },
      },
      capabilities: {
        type: 'string',
        enum: ['read', 'read-write', 'full', 'minimal'],
        description: '续跑分支能力边界（默认 read-write，与 memory_dispatch 一致）',
      },
      provider: { type: 'string', description: 'R61：用户裁决后的新模型 provider（配合 model 使用）' },
      model: { type: 'string', description: 'R61：用户裁决后的新模型 id（配合 provider 使用）' },
      reasoningEffort: { type: 'string', description: 'R61：新模型的思考强度（留空=模型默认；会按模型能力校验）' },
      allowFailed: { type: 'boolean', description: 'R61：允许续跑自主失败的派发（仅在用户已回答模型错误问题后使用）' },
      retrySameModel: { type: 'boolean', description: 'R61：原模型重试（仅适合可重试错误；确定性额度/鉴权/路由错误禁止）' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['listed', 'resumed', 'partial', 'error'], required: true },
          items: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                dispatchId: { type: 'string', required: true },
                topicSetId: { type: 'string' },
                topicSetTitle: { type: 'string' },
                task: { type: 'string', required: true },
                branchSessionId: { type: 'string', required: true },
                branchTitle: { type: 'string', required: true },
                hubSessionId: { type: 'string', required: true },
                status: { type: 'string', required: true },
                interruptedAt: { type: 'integer', required: true },
                partial: { type: 'string' },
                groupId: { type: 'string' },
                resumeOf: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
          results: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                dispatchId: { type: 'string', required: true },
                status: { type: 'string', required: true },
                mode: { type: 'string' },
                newDispatchId: { type: 'string' },
                branchSessionId: { type: 'string' },
                message: { type: 'string', required: true },
              },
              additionalProperties: false,
            },
          },
          total: { type: 'integer', required: true },
          message: { type: 'string', required: true },
          // R24: 续跑成功后同样提示结束本轮（清单查询不带）。
          nextAction: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: String((value as { message?: string }).message ?? '') }],
    },
    async execute(
      args: {
        dispatchIds?: string[]
        capabilities?: 'read' | 'read-write' | 'full' | 'minimal'
        provider?: string
        model?: string
        reasoningEffort?: string
        allowFailed?: boolean
        retrySameModel?: boolean
      },
      exec: ToolExec,
    ) {
      // The tool contract is a receipt VALUE, never a thrown exception.
      try {
        const cwd = exec.agent?.session?.header?.cwd
        if (!cwd) {
          return { status: 'error' as const, items: [], results: [], total: 0, message: '无法确定当前工作区。' }
        }
        const ids = (args.dispatchIds ?? []).map((id) => String(id ?? '').trim()).filter(Boolean)
        const resumeDeps: ResumeDeps = { ctx: deps.ctx, store, logger: deps.logger }
        if (ids.length === 0) {
          const views = listInterruptedDispatches(store, { workspaceKey: workspaceKeyOf(cwd) })
          return {
            status: 'listed' as const,
            items: views.map((view) => ({
              dispatchId: view.dispatchId,
              ...(view.topicSetId ? { topicSetId: view.topicSetId } : {}),
              ...(view.topicSetTitle ? { topicSetTitle: view.topicSetTitle } : {}),
              task: view.task,
              branchSessionId: view.branchSessionId,
              branchTitle: view.branchTitle,
              hubSessionId: view.hubSessionId,
              status: view.status,
              interruptedAt: view.interruptedAt,
              ...(view.partial ? { partial: view.partial } : {}),
              ...(view.groupId ? { groupId: view.groupId } : {}),
              ...(view.resumeOf ? { resumeOf: view.resumeOf } : {}),
            })),
            results: [],
            total: views.length,
            message: renderInterruptedList(views),
          }
        }
        const results: ResumeResult[] = []
        // R61: a user-decided model change travels as one exact selection; the
        // provider/model pair is required together, effort is optional.
        const selection = args.provider && args.model
          ? {
              provider: String(args.provider),
              model: String(args.model),
              ...(args.reasoningEffort ? { reasoningEffort: String(args.reasoningEffort) } : {}),
            }
          : undefined
        if ((args.provider && !args.model) || (!args.provider && args.model)) {
          return { status: 'error' as const, items: [], results: [], total: 0, message: 'provider 与 model 必须成对提供。' }
        }
        for (const id of ids) {
          results.push(await resumeDispatch(resumeDeps, id, {
            exec,
            ...(args.capabilities ? { capabilities: args.capabilities } : {}),
            ...(selection ? { model: selection } : {}),
            ...(args.allowFailed ? { acceptFailure: true } : {}),
            ...(args.retrySameModel ? { retrySameModel: true } : {}),
          }))
        }
        const resumed = results.filter((row) => row.status === 'resumed').length
        const status: 'resumed' | 'partial' | 'error' = resumed === results.length
          ? 'resumed'
          : resumed > 0 ? 'partial' : 'error'
        const message = results.map((row, index) =>
          index + 1 + '. ' + (row.status === 'resumed' ? '✅' : '❌') + ' ' + row.dispatchId + '：' + row.message).join('\n')
        return {
          status, items: [], results, total: results.length, message,
          ...(resumed > 0 ? { nextAction: RESUME_NEXT_ACTION } : {}),
        }
      } catch (error) {
        deps.logger.warn(`supermemory: memory_resume threw: ${String(error).slice(0, 200)}`)
        return { status: 'error' as const, items: [], results: [], total: 0, message: `续跑异常：${String(error).slice(0, 200)}` }
      }
    },
  })))

  // R20: the branch-side question channel. A branch records the question and
  // keeps working; only the HUB ever talks to the user, aggregating every
  // branch's questions into one ask_user_question.
  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_raise_question',
    description: '【仅分支会话使用】把需要用户裁决的问题结构化上交中枢，由中枢汇总所有分支的问题后统一向用户提问。'
      + '分支不要直接向用户提问、也不要因为提问而卡住不干活：非阻塞问题（blocking=false，默认）上交后继续按最合理解释推进并完成实质工作，'
      + '把做出的假设写进最终汇报；只有真正阻断、非用户裁决无法继续时才 blocking=true，并同时给出 progress（已完成进度）与 defaultPlan（默认备选方案）。'
      + '中枢不要调用本工具——中枢需要用户裁决时直接用 ask_user_question。',
    parameters: {
      title: { type: 'string', required: true, description: '问题标题（≤80 字）：一句可扫读的话' },
      question: { type: 'string', required: true, description: '要用户裁决的具体问题（写清背景与取舍）' },
      options: { type: 'array', items: { type: 'string' }, description: '可选：给用户的候选答案（每个一句）' },
      severity: { type: 'string', enum: ['low', 'medium', 'high'], description: '可选：严重度，默认 medium' },
      blocking: { type: 'boolean', description: '是否阻塞：true=非用户裁决无法继续（应同时给 progress 与 defaultPlan）；默认 false' },
      progress: { type: 'string', description: '可选：已完成的进度（阻塞时必填，便于中枢向用户说明代价）' },
      defaultPlan: { type: 'string', description: '可选：用户不裁决时分支将采用的默认备选方案（阻塞时必填）' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['recorded', 'error'], required: true },
          questionId: { type: 'string' },
          dispatchId: { type: 'string' },
          blocking: { type: 'boolean' },
          message: { type: 'string', required: true },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: String((value as { message?: string }).message ?? '') }],
    },
    async execute(
      args: {
        title: string
        question: string
        options?: string[]
        severity?: 'low' | 'medium' | 'high'
        blocking?: boolean
        progress?: string
        defaultPlan?: string
      },
      exec: ToolExec,
    ) {
      const sessionId = String(exec.agent?.id ?? '')
      if (!sessionId) return { status: 'error' as const, message: '无法确定当前会话。' }
      try {
        return await raiseQuestion(store, sessionId, args)
      } catch (error) {
        deps.logger.warn(`supermemory: memory_raise_question threw: ${String(error).slice(0, 200)}`)
        return { status: 'error' as const, message: `上交失败：${String(error).slice(0, 200)}` }
      }
    },
  })))

  // R20: the hub-side aggregation view over the same table. Listing and
  // resolving live in one tool so a hub can ask once, record the answer and
  // keep the queue clean without a second round trip.
  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_questions',
    description: '【中枢汇总用】列出 / 结清分支通过 memory_raise_question 上交的问题：含来源分支、是否阻塞、已完成进度与默认备选方案。'
      + '收到 relay 或用户新消息时先调用本工具，把各分支的问题去重、按主题合并成一份清单，再用 ask_user_question 一次向用户提问；'
      + '非阻塞问题且分支已按最合理解释完成时不必提问，在汇报里列出假设即可。'
      + '用户答复后用 resolve 传入问题 id 结清（可带 answer），再用 memory_dispatch 把裁决派回对应分支。',
    parameters: {
      status: { type: 'string', enum: ['open', 'resolved', 'all'], description: '要列出的话题状态；默认 open（待处理）' },
      resolve: { type: 'array', items: { type: 'string' }, description: '可选：已向用户提问/已裁决的问题 id，传入即标记 resolved' },
      answer: { type: 'string', description: '可选：用户答复原文，随 resolve 一起记录' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['listed', 'resolved', 'error'], required: true },
          items: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                dispatchId: { type: 'string' },
                topicSetId: { type: 'string' },
                branchSessionId: { type: 'string', required: true },
                branchTask: { type: 'string' },
                title: { type: 'string', required: true },
                question: { type: 'string', required: true },
                options: { type: 'array', items: { type: 'string' } },
                severity: { type: 'string' },
                blocking: { type: 'boolean', required: true },
                progress: { type: 'string' },
                defaultPlan: { type: 'string' },
                status: { type: 'string', required: true },
                createdAt: { type: 'integer' },
              },
              additionalProperties: false,
            },
          },
          total: { type: 'integer', required: true },
          blocking: { type: 'integer', required: true },
          resolved: { type: 'integer' },
          message: { type: 'string', required: true },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: String((value as { message?: string }).message ?? '') }],
    },
    async execute(
      args: { status?: 'open' | 'resolved' | 'all'; resolve?: string[]; answer?: string },
      exec: ToolExec,
    ) {
      const cwd = exec.agent?.session?.header?.cwd
      const sessionId = String(exec.agent?.id ?? '')
      if (!cwd) {
        return { status: 'error' as const, items: [], total: 0, blocking: 0, resolved: 0, message: '无法确定当前工作区。' }
      }
      const workspaceKey = workspaceKeyOf(cwd)
      const wanted = args.status === 'resolved' || args.status === 'all' ? args.status : 'open'
      const resolveIds = (args.resolve ?? []).map((id) => String(id ?? '').trim()).filter(Boolean)
      let resolved = 0
      if (resolveIds.length > 0) {
        // Only questions this hub can actually see may be closed: an untrusted
        // id must never resolve another workspace's question.
        const visible = new Set(
          questionsForHub(store, workspaceKey, sessionId || undefined, 'open').map((row) => row.id),
        )
        resolved = await resolveQuestions(store, resolveIds.filter((id) => visible.has(id)), args.answer)
      }
      const rows = questionsForHub(store, workspaceKey, sessionId || undefined, wanted)
      const items = rows.map(({ id, question }) => ({
        id,
        ...(question.dispatchId ? { dispatchId: question.dispatchId } : {}),
        ...(question.topicSetId ? { topicSetId: question.topicSetId } : {}),
        branchSessionId: question.branchSessionId,
        ...(question.branchTask ? { branchTask: question.branchTask } : {}),
        title: question.title,
        question: question.question,
        ...(question.options.length > 0 ? { options: question.options } : {}),
        severity: question.severity,
        blocking: question.blocking,
        ...(question.progress ? { progress: question.progress } : {}),
        ...(question.defaultPlan ? { defaultPlan: question.defaultPlan } : {}),
        status: question.status,
        createdAt: question.createdAt,
      }))
      const listText = renderQuestionList(rows)
      const message = resolved > 0 ? `已标记 ${resolved} 个问题为已解决。

${listText}` : listText
      return {
        status: resolveIds.length > 0 ? 'resolved' as const : 'listed' as const,
        items,
        total: rows.length,
        blocking: rows.filter((row) => row.question.blocking).length,
        resolved,
        message,
      }
    },
  })))

  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_set_model',
    description: '设置话题集默认模型或单个分支的模型覆盖（含思考强度 reasoningEffort）。省略 provider/model 时返回当前可用的'
      + 'providers/models 目录供选择（运行时枚举，可能为空——空目录时可直接自由输入）。'
      + '思考强度按该精确模型的能力校验：不支持的档位会被拒绝，留空表示使用模型默认。',
    parameters: {
      topicSetId: { type: 'string', description: '按话题集设置（默认模型）' },
      branchSessionId: { type: 'string', description: '按分支设置（覆盖）' },
      provider: { type: 'string', description: '提供方 id' },
      model: { type: 'string', description: '模型 id' },
      reasoningEffort: { type: 'string', description: '可选推理强度' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['applied', 'catalog', 'error'], required: true },
          applied: { type: 'string' },
          live: { type: 'boolean' },
          catalog: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                provider: { type: 'string', required: true },
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
              },
              additionalProperties: false,
            },
          },
          message: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => {
        const v = value as { status: string; applied?: string; catalog?: Array<{ provider: string; id: string }>; message?: string }
        if (v.status === 'applied') return [{ type: 'text', text: `已设置模型：${v.applied}` }]
        if (v.status === 'catalog') {
          const list = (v.catalog ?? []).map((m) => `${m.provider}/${m.id}`).join('、')
          return [{ type: 'text', text: `可用模型目录：${list || '（空——可直接自由输入 provider 与 model）'}` }]
        }
        return [{ type: 'text', text: v.message ?? '设置失败。' }]
      },
    },
    async execute(args: { topicSetId?: string; branchSessionId?: string; provider?: string; model?: string; reasoningEffort?: string }) {
      if (!args.provider || !args.model) {
        const { models } = await enumerateModels(deps.ctx)
        return { status: 'catalog' as const, catalog: models.slice(0, 40) }
      }
      if (!args.topicSetId && !args.branchSessionId) {
        return { status: 'error' as const, message: '必须指定 topicSetId 或 branchSessionId。' }
      }
      const result = await applyModelSelection(deps.model, { topicSetId: args.topicSetId, branchSessionId: args.branchSessionId }, {
        provider: String(args.provider),
        model: String(args.model),
        ...(args.reasoningEffort ? { reasoningEffort: String(args.reasoningEffort) } : {}),
      })
      if (result.error) return { status: 'error' as const, message: result.error }
      if (!result.applied) return { status: 'error' as const, message: '未找到目标。' }
      return { status: 'applied' as const, applied: result.applied, live: result.live }
    },
  })))

  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_scan',
    description: '扫描当前工作区的文件并刷新项目地图（filemap）：规则化标注角色、按 hash 失效陈旧条目。'
      + '之后 memory_recall 能回答"这个文件干什么"。等价于 /memory scan。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['scanned', 'error'], required: true },
          scanned: { type: 'integer' },
          added: { type: 'integer' },
          stale: { type: 'integer' },
          total: { type: 'integer' },
          message: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => {
        const v = value as { status: string; scanned?: number; added?: number; stale?: number; total?: number; message?: string }
        if (v.status === 'scanned') {
          return [{ type: 'text', text: `扫描 ${v.scanned} 个文件：新增 ${v.added}，失效/更新 ${v.stale}，当前共 ${v.total} 条。` }]
        }
        return [{ type: 'text', text: v.message ?? '扫描失败。' }]
      },
    },
    async execute(_args: Record<string, never>, exec: ToolExec) {
      const cwd = exec.agent?.session?.header?.cwd
      if (!cwd) return { status: 'error' as const, message: '无法确定当前工作区。' }
      try {
        const { scanWorkspace, filemapEntries } = await import('./filemap.ts')
        const result = await scanWorkspace(store, cwd)
        const total = filemapEntries(store, workspaceKeyOf(cwd)).length
        return { status: 'scanned' as const, scanned: result.scanned, added: result.added, stale: result.stale, total }
      } catch (error) {
        return { status: 'error' as const, message: `扫描失败：${String(error).slice(0, 200)}` }
      }
    },
  })))

  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_export',
    description: '把当前工作区的 SuperMemory 内容（激活话题集、事实记忆、未完成需求、归档梗概、项目文件地图）'
      + '导出为 Markdown 文件（写入工作区根目录的 .supermemory-export.md），供 git 共享。等价于 /memory export。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['exported', 'error'], required: true },
          path: { type: 'string' },
          memories: { type: 'integer' },
          requirements: { type: 'integer' },
          files: { type: 'integer' },
          message: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => {
        const v = value as { status: string; path?: string; message?: string }
        return [{ type: 'text', text: v.status === 'exported' ? `已导出到 ${v.path}` : (v.message ?? '导出失败。') }]
      },
    },
    async execute(_args: Record<string, never>, exec: ToolExec) {
      const cwd = exec.agent?.session?.header?.cwd
      if (!cwd) return { status: 'error' as const, message: '无法确定当前工作区。' }
      try {
        const { writeFileSync } = await import('node:fs')
        const { buildExport } = await import('./export.ts')
        const workspaceKey = workspaceKeyOf(cwd)
        const activeTopicSetId = store.routing.get(String(exec.agent?.id ?? ''))?.activeTopicSetId
        const result = buildExport(store, workspaceKey, activeTopicSetId)
        const target = `${cwd.replace(/[\\/]+$/, '')}/.supermemory-export.md`
        writeFileSync(target, result.text, 'utf8')
        return { status: 'exported' as const, path: target, memories: result.memories, requirements: result.requirements, files: result.files }
      } catch (error) {
        return { status: 'error' as const, message: `导出失败：${String(error).slice(0, 200)}` }
      }
    },
  })))

  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_ui',
    description: '打开 SuperMemory 可视化管理台（Plan A）：返回当前可用的管理台 URL（含一次性令牌）。'
      + '用户要求「可视化管理记忆 / 打开记忆面板 / 记忆管理台」时调用本工具，并把返回的 URL 原样作为 Markdown 链接交付；'
      + '管理台未启用时不要反复重试，退回 /memory 命令族即可。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['ready', 'unavailable'], required: true },
          url: { type: 'string' },
          port: { type: 'integer' },
          message: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => {
        const v = value as { status: string; url?: string; message?: string }
        return [{ type: 'text', text: v.status === 'ready' ? `记忆管理台：${v.url}` : (v.message ?? '管理台不可用。') }]
      },
    },
    async execute(_args: Record<string, never>, exec: ToolExec) {
      const { getWebui } = await import('./webui.ts')
      const webui = getWebui()
      if (!webui?.enabled) {
        return {
          status: 'unavailable' as const,
          message: '管理台未启用（ui.enabled=false）。可用 /memory 命令族替代。',
        }
      }
      const cwd = exec.agent?.session?.header?.cwd
      const sessionId = String(exec.agent?.id ?? '') || undefined
      return {
        status: 'ready' as const,
        url: webui.url(sessionId, cwd ? workspaceKeyOf(cwd) : undefined),
        port: webui.port,
      }
    },
  })))

  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_toolize',
    description: '重复工作的固化入口（R50/R52 单一能力：知识面 .dsh/capabilities/<name>.md + 执行面 sm_cap_<name>）：'
      + '① 列出待接受提案、能力与仅知识草稿；② accept/decline 处理提案（接受后创建能力；高置信入口草稿必须人工「启用执行」才会 runnable）；'
      + '③ register 注册/更新能力：给 entry 产可执行能力（固定入口，默认预演、写操作 confirm=true），不给 entry 则仅知识（六节知识面文件，事实块自动维护；会话里用 sm_cap_doc 读取）；'
      + '④ enabled + name 同时启停知识面与执行面；⑤ refresh-builtin 刷新内置能力与健康度；⑥ cleanup 清理历史工具序列行/待处理提案/宽泛序列信号并归档工具序列壳子 skill（幂等、可回滚）。'
      + '执行面绝不自动执行；能力连续失败时更新事实块/文档而不是绕过闸门。'
      + CAPABILITY_ROUTING_RULES,
    parameters: {
      accept: { type: 'boolean', description: '接受一个待处理提案（缺省第一个；可用 name 指定）' },
      decline: { type: 'boolean', description: '拒绝一个待处理提案（缺省第一个；可用 name 指定）' },
      register: { type: 'boolean', description: '注册/更新能力：给 entry 产可执行能力；不给 entry 产仅知识能力' },
      skill: { type: 'boolean', description: 'register 时强制仅知识（即使给了 entry 也不注册执行面）' },
      body: { type: 'string', description: '知识面正文（Markdown 六节）；缺省生成骨架。事实块由插件自动维护，块外散文保留' },
      whenToUse: { type: 'string', description: '保留参数（R48 兼容）：知识面何时加载由 description 表达' },
      enabled: { type: 'boolean', description: '配合 name：同时启用/停用知识面与执行面' },
      name: { type: 'string', description: '逻辑名（字母/数字/-/_，如 git-sync-supermemory）：工具名派生 sm_cap_git_sync_supermemory，知识面文件派生 <名称>.md' },
      title: { type: 'string', description: '标题（人类可读）' },
      description: { type: 'string', description: '路由描述（知识面/执行面共用）：写清「何时用/何时优先用它」，这是模型路由依据，短而具体' },
      entry: { type: 'string', description: '入口命令，如 "pnpm git:sync"（固定入口，不接受任意参数透传）' },
      doc: { type: 'string', description: '文档路径（相对仓库根），如 "docs/git-sync.md"' },
      scope: { type: 'string', description: '适用范围：入口命令的执行目录，如 "F:\\10-SuperMemory"（通常是仓库根）' },
      runnable: { type: 'boolean', description: '是否允许执行；缺省 true（有 entry 时）' },
      dryRunArg: { type: 'string', description: '预演参数，如 "--dry-run"；定义后默认预演执行' },
      writeConfirm: { type: 'boolean', description: 'true=真实执行可能写远端/改状态，必须显式 confirm=true' },
      tags: { type: 'array', description: '标签（3–8 个短词，检索索引）', items: { type: 'string' } },
      refreshBuiltin: { type: 'boolean', description: '刷新内置能力：store 缺失则播种、旧于内置版本则升级（现场更新保留），并返回差异报告与各能力健康度（含执行/加载次数与转化率）' },
      cleanup: { type: 'boolean', description: 'R50 清理：退役历史工具序列行（不注册）、清空待处理提案、清理宽泛序列信号、归档工具序列壳子 skill（移到 <skills 根>-archive，可回滚）；幂等' },
      changelog: { type: 'string', description: 'register 同名更新时的一行变更说明（写入 changelog，最新在前；缺省自动生成）' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['listed', 'accepted', 'declined', 'none', 'registered', 'refreshed', 'cleaned', 'error'], required: true },
          archived: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', required: true },
                root: { type: 'string', required: true },
                archivePath: { type: 'string', required: true },
              },
              additionalProperties: false,
            },
          },
          archivedCount: { type: 'integer' },
          archivedSkills: { type: 'integer' },
          retiredComposites: { type: 'integer' },
          clearedProposals: { type: 'integer' },
          prunedSignals: { type: 'integer' },
          pendingBefore: { type: 'integer' },
          pendingAfter: { type: 'integer' },
          expiredProposals: { type: 'integer' },
          retired: { type: 'array', items: { type: 'string' } },
          archiveRoots: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                root: { type: 'string', required: true },
                scanned: { type: 'integer' },
                archived: { type: 'integer' },
              },
              additionalProperties: false,
            },
          },
          pending: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                pattern: { type: 'string', required: true },
                count: { type: 'integer', required: true },
              },
              additionalProperties: false,
            },
          },
          proposals: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', required: true },
                title: { type: 'string' },
                description: { type: 'string', required: true },
                version: { type: 'integer' },
                taskKey: { type: 'string' },
                source: { type: 'string' },
                entryDraft: { type: 'string' },
                entryVerified: { type: 'boolean' },
                expiresAt: { type: 'integer' },
              },
              additionalProperties: false,
            },
          },
          units: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                logicalName: { type: 'string', required: true },
                kind: { type: 'string', required: true },
                title: { type: 'string' },
                description: { type: 'string' },
                badges: { type: 'array', items: { type: 'string' } },
                entry: { type: 'string' },
                entryDraft: { type: 'string' },
                entryVerified: { type: 'boolean' },
                doc: { type: 'string' },
                scope: { type: 'string' },
                runnable: { type: 'boolean' },
                enabled: { type: 'boolean' },
                status: { type: 'string' },
                version: { type: 'integer' },
                loadCount: { type: 'integer' },
                runCount: { type: 'integer' },
                loadsToRuns: { type: 'number' },
                successRate: { type: 'number' },
                successCount: { type: 'integer' },
                failCount: { type: 'integer' },
                consecutiveFailures: { type: 'integer' },
                lastStatus: { type: 'string' },
                skillPath: { type: 'string' },
                source: { type: 'string' },
                taskKey: { type: 'string' },
                builtin: { type: 'boolean' },
                notes: { type: 'array', items: { type: 'string' } },
              },
              additionalProperties: false,
            },
          },
          tool: { type: 'string' },
          message: { type: 'string' },
          entryDraft: { type: 'boolean' },
          capabilities: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', required: true },
                logicalName: { type: 'string' },
                title: { type: 'string' },
                entry: { type: 'string' },
                doc: { type: 'string' },
                scope: { type: 'string' },
                runnable: { type: 'boolean' },
                dryRunArg: { type: 'string' },
                writeConfirm: { type: 'boolean' },
                status: { type: 'string' },
                useCount: { type: 'integer' },
                runCount: { type: 'integer' },
                loadCount: { type: 'integer' },
                loadsToRuns: { type: 'number' },
                version: { type: 'integer' },
                lastStatus: { type: 'string' },
                live: { type: 'boolean' },
                entryDraft: { type: 'string' },
                entryVerified: { type: 'boolean' },
              },
              additionalProperties: false,
            },
          },
          skills: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', required: true },
                title: { type: 'string' },
                description: { type: 'string', required: true },
                version: { type: 'integer' },
                useCount: { type: 'integer' },
                loadCount: { type: 'integer' },
                enabled: { type: 'boolean' },
                status: { type: 'string' },
                path: { type: 'string' },
                source: { type: 'string' },
                occurrences: { type: 'integer' },
              },
              additionalProperties: false,
            },
          },
          builtin: {
            type: 'object',
            properties: {
              seeded: { type: 'array', items: { type: 'string' } },
              upgraded: { type: 'array', items: { type: 'string' } },
              current: { type: 'array', items: { type: 'string' } },
              localNewer: { type: 'array', items: { type: 'string' } },
              otherWorkspace: { type: 'integer' },
              health: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string', required: true },
                    kind: { type: 'string' },
                    builtin: { type: 'boolean' },
                    builtinVersion: { type: 'integer' },
                    version: { type: 'integer' },
                    entry: { type: 'string' },
                    entryDraft: { type: 'string' },
                    entryVerified: { type: 'boolean' },
                    runCount: { type: 'integer' },
                    loadCount: { type: 'integer' },
                    loadsToRuns: { type: 'number' },
                    successRate: { type: 'number' },
                    useCount: { type: 'integer' },
                    successCount: { type: 'integer' },
                    failCount: { type: 'integer' },
                    consecutiveFailures: { type: 'integer' },
                    lastStatus: { type: 'string' },
                    docMissing: { type: 'boolean' },
                    scopeMissing: { type: 'boolean' },
                    live: { type: 'boolean' },
                    notes: { type: 'array', items: { type: 'string' } },
                  },
                  additionalProperties: false,
                },
              },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      render: (_args, value) => {
        const v = value as {
          status: string
          proposals?: Array<{ name: string; description: string; entryDraft?: string }>
          pending?: Array<{ pattern: string; count: number }>
          units?: Array<{
            name: string; logicalName?: string; kind: string; badges?: string[]; version?: number
            loadCount?: number; runCount?: number; loadsToRuns?: number; successRate?: number
            lastStatus?: string; entry?: string; entryDraft?: string; notes?: string[]
          }>
          capabilities?: Array<{ name: string; entry: string; dryRunArg?: string; writeConfirm?: boolean; status?: string; runCount?: number; loadCount?: number }>
          skills?: Array<{ name: string; version?: number; loadCount?: number; useCount?: number; enabled?: boolean }>
          tool?: string
          message?: string
          entryDraft?: boolean
          archived?: Array<{ name: string; root: string; archivePath: string }>
          archivedCount?: number
          archivedSkills?: number
          retiredUnits?: number
          retiredUnitNames?: string[]
          retiredComposites?: number
          clearedProposals?: number
          prunedSignals?: number
          pendingBefore?: number
          pendingAfter?: number
          expiredProposals?: number
          retired?: string[]
          archiveRoots?: Array<{ root: string; scanned?: number; archived?: number }>
          builtin?: {
            seeded: string[]; upgraded: string[]; current: string[]; localNewer: string[]
            health: Array<{
              name: string; builtin?: boolean; builtinVersion?: number; version?: number; entry?: string
              runCount?: number; loadCount?: number; loadsToRuns?: number; successRate?: number
              useCount?: number; successCount?: number; failCount?: number; consecutiveFailures?: number
              lastStatus?: string; docMissing?: boolean; scopeMissing?: boolean; live?: boolean; notes?: string[]
            }>
          }
        }
        if (v.status === 'refreshed') {
          const b = v.builtin
          const parts: string[] = [v.message ?? '已刷新内置能力。']
          if (b) {
            if (b.seeded.length) parts.push('播种：' + b.seeded.join('、'))
            if (b.upgraded.length) parts.push('升级：' + b.upgraded.join('、'))
            if (b.current.length) parts.push('已最新：' + b.current.join('、'))
            if (b.localNewer.length) parts.push('现场更新（保留）：' + b.localNewer.join('、'))
            for (const h of b.health) {
              const head = '- ' + h.name + (h.builtin ? '（内置）' : '') + ' v' + (h.version ?? 0)
                + '：执行 ' + (h.runCount ?? h.useCount ?? 0) + ' / 加载 ' + (h.loadCount ?? 0)
                + '（转化率 ' + (h.loadsToRuns ?? 0) + '，成功率 ' + (h.successRate ?? 0) + '，连续失败 ' + (h.consecutiveFailures ?? 0) + '）'
              parts.push(head + (h.notes && h.notes.length ? '\n  ' + h.notes.join('\n  ') : ''))
            }
          }
          return [{ type: 'text', text: parts.join('\n') }]
        }
        if (v.status === 'cleaned') {
          const archived = (v.archived ?? [])
          const counts: string[] = []
          const skillCount = v.archivedSkills ?? v.archivedCount ?? archived.length
          if (skillCount > 0) counts.push('归档壳子 skill ' + skillCount + ' 个')
          if ((v.retiredUnits ?? 0) > 0) counts.push('退役已收编壳子单元 ' + (v.retiredUnits ?? 0) + ' 个' + (v.retiredUnitNames?.length ? '（' + v.retiredUnitNames.join('、') + '）' : ''))
          if ((v.retiredComposites ?? 0) > 0) counts.push('退役历史工具序列行 ' + (v.retiredComposites ?? 0) + ' 个' + (v.retired?.length ? '（' + v.retired.join('、') + '）' : ''))
          if ((v.clearedProposals ?? 0) > 0) counts.push('清空待处理提案 ' + (v.clearedProposals ?? 0) + ' 条')
          if ((v.expiredProposals ?? 0) > 0) counts.push('过期提案 ' + (v.expiredProposals ?? 0) + ' 条')
          if ((v.prunedSignals ?? 0) > 0) counts.push('清理宽泛序列信号 ' + (v.prunedSignals ?? 0) + ' 条')
          const head = counts.length > 0 ? '已清理：' + counts.join('；') + '。' : '没有需要清理的自动生成物（人工/manual 能力与知识面未改动）。'
          const tail = 'pending ' + (v.pendingBefore ?? 0) + ' → ' + (v.pendingAfter ?? 0)
          const lines = archived.map((entry) => '- ' + entry.name + ' → ' + entry.archivePath + '（原根：' + entry.root + '）')
          return [{ type: 'text', text: [head + ' ' + tail, ...(lines.length > 0 ? ['归档明细（未删除，可在 <skills 根>-archive 回滚；manifest 已记录原名/时间/原因）：', ...lines] : [])].join('\n') }]
        }
        if (v.status === 'listed') {
          const proposals = (v.proposals ?? []).map((p) => '- ' + p.name + '：' + p.description + (p.entryDraft ? '（入口草稿 ' + p.entryDraft + '，未验证）' : '（仅知识）'))
          const units = (v.units ?? []).map((u) => '- ' + u.name + ' [' + (u.kind === 'knowledge' ? '仅知识' : u.kind === 'capability' ? '可执行' : '提案') + ']'
            + (u.badges ?? []).map((badge) => ' [' + badge + ']').join('')
            + ' v' + (u.version ?? 1) + '：执行 ' + (u.runCount ?? 0) + ' / 加载 ' + (u.loadCount ?? 0)
            + '（转化率 ' + (u.loadsToRuns ?? 0) + '，成功率 ' + (u.successRate ?? 0) + '）'
            + (u.lastStatus ? '，最后 ' + u.lastStatus : '') + (u.entry ? '，入口 ' + u.entry : '')
            + (u.entryDraft ? '，入口草稿 ' + u.entryDraft + '（未验证）' : ''))
          const parts: string[] = []
          if (proposals.length > 0) parts.push('待接受提案：\n' + proposals.join('\n'))
          if (units.length > 0) parts.push('能力（知识面 + 执行面）：\n' + units.join('\n'))
          return [{ type: 'text', text: parts.length > 0 ? parts.join('\n\n') : '（没有待接受提案，也没有已注册的能力或知识草稿）' }]
        }
        if (v.status === 'accepted') return [{ type: 'text', text: '已接受提案：' + (v.tool ?? '') + '。' + (v.entryDraft ? '入口草稿未验证：请在面板点「启用执行」后才会 runnable=true。' : '已创建仅知识能力。') }]
        if (v.status === 'registered') return [{ type: 'text', text: v.message ?? ('已注册能力 ' + (v.tool ?? '') + '。') }]
        if (v.status === 'declined') return [{ type: 'text', text: '已拒绝该提案。' }]
        if (v.status === 'none') return [{ type: 'text', text: '（没有待接受的提案）' }]
        return [{ type: 'text', text: v.message ?? '操作失败。' }]
      },
    },
    async execute(
      args: {
        accept?: boolean
        decline?: boolean
        register?: boolean
        skill?: boolean
        body?: string
        whenToUse?: string
        enabled?: boolean
        name?: string
        title?: string
        description?: string
        entry?: string
        doc?: string
        scope?: string
        runnable?: boolean
        dryRunArg?: string
        writeConfirm?: boolean
        tags?: string[]
        refreshBuiltin?: boolean
        cleanup?: boolean
        changelog?: string
      },
      exec: ToolExec,
    ) {
      const cwd = exec.agent?.session?.header?.cwd
      const workspaceKey = cwd ? workspaceKeyOf(cwd) : undefined
      const {
        capabilityRows, capabilityHealthOf, capabilityLogicalName, capabilityToolName, isShellUnit,
        mergeBuiltinCapabilities, registerCapability, registerCapabilityTool, liveCapabilityNames,
        setCapabilityEnabled, acceptProposal, declineProposal, pendingProposalsOf,
      } = await import('./capability.ts')
      if (args.refreshBuiltin) {
        const report = await mergeBuiltinCapabilities(store, { logger: deps.logger })
        // Re-register changed/seed rows (runtime refresh: the model sees new semantics now).
        for (const changed of report.changed) {
          const current = capabilityRows(store).find((entry) => entry.record.name === changed.record.name)
          if (current && current.record.kind === 'capability' && current.record.entry && current.record.runnable !== false) {
            try { await registerCapabilityTool(ctx, store, current, current.row.workspaceKey) } catch { /* boot re-registers */ }
          }
        }
        const health = capabilityHealthOf(store, workspaceKey)
        const otherWorkspace = Math.max(0, capabilityRows(store).filter((entry) => entry.record.kind !== 'proposal').length - health.length)
        deps.logger.info('supermemory: refresh-builtin (seeded ' + report.seeded.length + ', upgraded ' + report.upgraded.length + ', current ' + report.current.length + ')')
        return {
          status: 'refreshed' as const,
          message: '内置能力已刷新：播种 ' + report.seeded.length + '、升级 ' + report.upgraded.length + '、已最新 ' + report.current.length + '、现场更新保留 ' + report.localNewer.length + '。'
            + (otherWorkspace > 0 ? '另有 ' + otherWorkspace + ' 个能力属于其他工作区，本工作区不暴露。' : ''),
          builtin: {
            seeded: report.seeded,
            upgraded: report.upgraded,
            current: report.current,
            localNewer: report.localNewer,
            health: health.map((h) => ({
              name: h.name,
              kind: h.kind,
              builtin: h.builtin,
              ...(h.builtinVersion !== undefined ? { builtinVersion: h.builtinVersion } : {}),
              version: h.version,
              entry: h.entry,
              ...(h.entryDraft ? { entryDraft: h.entryDraft } : {}),
              entryVerified: h.entryVerified,
              runCount: h.runCount,
              loadCount: h.loadCount,
              loadsToRuns: h.loadsToRuns,
              successRate: h.successRate,
              useCount: h.runCount,
              successCount: h.successCount,
              failCount: h.failCount,
              consecutiveFailures: h.consecutiveFailures,
              ...(h.lastStatus ? { lastStatus: h.lastStatus } : {}),
              docMissing: h.docMissing,
              scopeMissing: h.scopeMissing,
              live: h.live,
              notes: h.notes,
            })),
          },
        }
      }
      if (args.cleanup) {
        const { cleanupToolize } = await import('./toolize.ts')
        const { discoverSkillRoots } = await import('./skill-forge.ts')
        const result = await cleanupToolize({
          store,
          roots: discoverSkillRoots({ store, cwd, dshHome: process.env.DSH_HOME }),
          dropPending: true,
        })
        deps.logger.info('supermemory: cleanup retired ' + result.retiredCount + ' legacy sequence row(s), cleared '
          + result.clearedProposals + ' proposal(s), archived ' + result.archivedCount + ' shell skill(s)')
        return {
          status: 'cleaned' as const,
          message: '已清理：退役历史工具序列行 ' + result.retiredCount + '，清空待处理提案 ' + result.clearedProposals
            + '，归档壳子 skill ' + result.archivedCount + '（扫描 ' + result.scannedSkills + ' 个文件）。',
          archived: result.archived.map((entry) => ({ name: entry.name, root: entry.root, archivePath: entry.archivePath })),
          archivedCount: result.archivedCount,
          archivedSkills: result.archivedCount,
          retiredUnits: result.retiredShellUnits,
          retiredUnitNames: result.retiredShellNames,
          retiredComposites: result.retiredCount,
          clearedProposals: result.clearedProposals,
          prunedSignals: result.prunedSignals,
          pendingBefore: result.pendingBefore,
          pendingAfter: result.pendingAfter,
          expiredProposals: result.expiredProposals,
          retired: result.retired.map((item) => item.name),
          archiveRoots: result.archiveRoots.map((root) => ({ root: root.root, scanned: root.scanned, archived: root.archived })),
        }
      }
      if (args.enabled !== undefined && args.name && !args.register && !args.accept && !args.decline && !args.refreshBuiltin
        && !args.body && !args.description && !args.entry && !args.skill) {
        const logical = capabilityLogicalName(String(args.name))
        const target = capabilityRows(store, workspaceKey).find((entry) => entry.record.name === logical || entry.id === String(args.name))
        if (!target) return { status: 'error' as const, message: '找不到该能力：' + args.name }
        const result = await setCapabilityEnabled(ctx, store, target.id, Boolean(args.enabled))
        if (result.status === 'error') return { status: 'error' as const, message: result.message }
        deps.logger.info('supermemory: capability ' + target.record.name + (args.enabled ? ' enabled' : ' disabled'))
        return { status: 'registered' as const, tool: target.record.name, message: result.message }
      }
      if (args.register) {
        if (!args.name || !args.description) {
          return { status: 'error' as const, message: 'register 需要 name 与 description（description 是模型路由依据，写清「何时用」）。' }
        }
        const wantKnowledge = args.skill === true || !args.entry
        const ws = workspaceKey ?? (args.scope ? workspaceKeyOf(args.scope) : undefined)
        const result = await registerCapability(ctx, store, {
          name: String(args.name),
          ...(args.title ? { title: args.title } : {}),
          description: String(args.description),
          ...(wantKnowledge ? {} : { entry: String(args.entry) }),
          ...(args.doc ? { doc: args.doc } : {}),
          ...(args.scope ? { scope: args.scope } : {}),
          ...(args.runnable !== undefined ? { runnable: args.runnable } : {}),
          ...(args.dryRunArg ? { dryRunArg: args.dryRunArg } : {}),
          ...(args.writeConfirm !== undefined ? { writeConfirm: args.writeConfirm } : {}),
          ...(args.tags ? { tags: args.tags } : {}),
          ...(args.body ? { body: args.body } : {}),
          ...(args.changelog ? { changelog: args.changelog } : {}),
          source: 'manual',
        }, ws)
        if (result.status === 'error') return { status: 'error' as const, message: result.message }
        deps.logger.info('supermemory: capability ' + result.name + ' registered via memory_toolize')
        return { status: 'registered' as const, tool: result.name, message: result.message }
      }
      const pending = pendingProposalsOf(store, workspaceKey)
      if (!args.accept && !args.decline) {
        // R51: a legacy tool-order shell is never a unit in the model-visible
        // catalog — even when a retired/adopted row still exists in storage.
        const rows = capabilityRows(store, workspaceKey).filter((entry) => entry.record.kind !== 'proposal' && !isShellUnit(entry.record))
        const health = new Map(capabilityHealthOf(store, workspaceKey).map((row) => [row.id, row]))
        const unitOf = (entry: (typeof rows)[number]) => {
          const record = entry.record
          const h = health.get(entry.id)
          const name = record.kind === 'capability' ? capabilityToolName(record.name) : ('sm-' + record.name)
          const badges = [record.kind === 'capability' ? '可执行' : '仅知识', ...(record.source === 'auto' ? ['自动'] : []), ...(entry.record.entryDraft && !entry.record.entryVerified ? ['入口待验证'] : [])]
          return {
            id: entry.id,
            name,
            logicalName: record.name,
            kind: record.kind,
            title: record.title,
            description: record.description,
            badges,
            entry: record.entry,
            entryDraft: entry.record.entryDraft,
            entryVerified: entry.record.entryVerified,
            doc: record.doc,
            scope: record.scope,
            runnable: record.runnable !== false,
            enabled: record.enabled !== false,
            status: entry.row.status,
            version: record.version,
            loadCount: record.loadCount,
            runCount: record.runCount,
            loadsToRuns: h?.loadsToRuns ?? 0,
            successRate: h?.successRate ?? 0,
            successCount: record.successCount,
            failCount: record.failCount,
            consecutiveFailures: record.consecutiveFailures,
            ...(record.lastStatus ? { lastStatus: record.lastStatus } : {}),
            skillPath: record.skillPath,
            source: record.source,
            ...(record.taskKey ? { taskKey: record.taskKey } : {}),
            builtin: record.builtin,
            notes: h?.notes ?? [],
          }
        }
        const units = rows.map(unitOf)
        return {
          status: 'listed' as const,
          proposals: pending.map((entry) => ({
            name: entry.record.name,
            title: entry.record.title,
            description: entry.record.description,
            version: entry.record.version,
            ...(entry.record.taskKey ? { taskKey: entry.record.taskKey } : {}),
            source: entry.record.source,
            entryDraft: entry.record.entryDraft,
            entryVerified: entry.record.entryVerified,
            ...(entry.record.expiresAt !== undefined ? { expiresAt: entry.record.expiresAt } : {}),
          })),
          units,
          capabilities: units.filter((unit) => unit.kind === 'capability').map((unit) => ({
            name: unit.name,
            logicalName: unit.logicalName,
            title: unit.title,
            entry: unit.entry,
            doc: unit.doc,
            scope: unit.scope,
            runnable: unit.runnable,
            dryRunArg: rows.find((entry) => entry.id === unit.id)?.record.dryRunArg,
            writeConfirm: Boolean(rows.find((entry) => entry.id === unit.id)?.record.writeConfirm),
            status: unit.status,
            useCount: unit.runCount,
            runCount: unit.runCount,
            loadCount: unit.loadCount,
            loadsToRuns: unit.loadsToRuns,
            version: unit.version,
            ...(unit.lastStatus ? { lastStatus: unit.lastStatus } : {}),
            live: liveCapabilityNames().includes(unit.name),
            entryDraft: unit.entryDraft,
            entryVerified: unit.entryVerified,
          })),
          skills: units.map((unit) => ({
            name: 'sm-' + unit.logicalName,
            title: unit.title,
            description: unit.description,
            version: unit.version,
            useCount: unit.loadCount,
            loadCount: unit.loadCount,
            enabled: unit.enabled,
            status: unit.status,
            path: unit.skillPath,
            source: unit.source,
            occurrences: 1,
          })),
        }
      }
      if (pending.length === 0) return { status: 'none' as const }
      const logical = args.name ? capabilityLogicalName(String(args.name)) : undefined
      const target = (logical ? pending.find((entry) => entry.record.name === logical) : undefined) ?? pending[0]
      if (args.decline) {
        const result = await declineProposal(store, target.id)
        if (result.status === 'error') return { status: 'error' as const, message: result.message }
        return { status: 'declined' as const }
      }
      const result = await acceptProposal(ctx, store, target.id)
      if (result.status === 'error') return { status: 'error' as const, message: result.message }
      deps.logger.info('supermemory: accepted proposal ' + (result.name ?? target.record.name))
      return { status: 'accepted' as const, ...(result.name ? { tool: result.name } : {}), message: result.message, entryDraft: Boolean(result.entryDraft) }
    },
  })))

  // R52: capability knowledge is loaded ON DEMAND — never through the host's
  // skill tool. The model sees a compact index card; this tool returns the body.
  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'sm_cap_doc',
    description: '按需读取一个固化能力的知识面正文（SuperMemory 单能力：知识面 + 执行面 sm_cap_*）。'
      + '仅在中枢/分支会话需要具体步骤、判断标准或失败坑时调用；能力索引卡里的 name 直接填进来。'
      + '可选 section 只返回某个「## 小节」。只返回 enabled 且可读取的能力；停用/不存在会明确报错。'
      + 'R55 职责边界：本工具对中枢只读（判断能力是否适用）；执行面 sm_cap_* 在中枢被 HUB_CAPABILITY_EXEC_DENIED 拒绝，'
      + '要用 memory_dispatch 派发到分支执行。普通会话（非中枢/非分支）调用会被明确拒绝。'
      + '不要用宿主 skill 工具加载固化能力——第三方 skill 才走 skill 目录。成功加载会给该能力 loadCount+1。',
    parameters: {
      name: { type: 'string', required: true, description: '能力逻辑名（如 git-sync-supermemory），或 sm_cap_* / sm-* 形式' },
      section: { type: 'string', description: '可选：只取某个二级小节（如「关键坑」「验证方式」）' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['ok', 'error'], required: true },
          message: { type: 'string', required: true },
          name: { type: 'string' },
          title: { type: 'string' },
          body: { type: 'string' },
          factsBlock: { type: 'string' },
          entry: { type: 'string' },
          scope: { type: 'string' },
          dryRunArg: { type: 'string' },
          writeConfirm: { type: 'boolean' },
          whenToUse: { type: 'string' },
          loadCount: { type: 'integer' },
          headings: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
      render: (_args: unknown, value: unknown) => {
        const v = value as { status?: string; message?: string; body?: string; factsBlock?: string; entry?: string; whenToUse?: string; name?: string; title?: string }
        if (v.status === 'error') return [{ type: 'text', text: '能力加载失败：' + String(v.message ?? '未知错误') }]
        const head = '能力：' + (v.name ?? '') + (v.title ? '（' + v.title + '）' : '') + '\n'
          + (v.whenToUse ? '何时用：' + v.whenToUse + '\n' : '')
          + (v.entry ? '执行面：' + v.entry + '\n' : '执行面：仅知识\n')
        const facts = v.factsBlock ? '\n\n' + v.factsBlock : ''
        return [{ type: 'text', text: head + '\n' + String(v.body ?? '') + facts }]
      },
    },
    async execute(args: Record<string, unknown>, exec: ToolExec) {
      const cwd = exec.agent?.session?.header?.cwd
      const workspaceKey = cwd ? workspaceKeyOf(cwd) : undefined
      const { loadCapabilityDoc } = await import('./capability.ts')
      const result = await loadCapabilityDoc(
        store,
        workspaceKey,
        String(args.name ?? ''),
        typeof args.section === 'string' && args.section.trim() ? args.section : undefined,
      )
      if (result.status === 'error') {
        return {
          status: 'error' as const,
          message: result.message,
          ...(result.headings ? { headings: result.headings } : {}),
        }
      }
      return {
        status: 'ok' as const,
        message: result.message,
        name: result.name,
        title: result.title,
        body: result.body,
        factsBlock: result.factsBlock,
        entry: result.entry,
        scope: result.scope,
        dryRunArg: result.dryRunArg,
        writeConfirm: result.writeConfirm,
        whenToUse: result.whenToUse,
        loadCount: result.loadCount,
        ...(result.headings ? { headings: result.headings } : {}),
      }
    },
  })))


  return () => {
    for (const dispose of disposers) dispose()
  }
}

