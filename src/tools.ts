/**
 * Model-visible tools (15 fixed tools): declarative schemas & registration
 * facade delegating heavy execution logic to `src/tools/*`.
 *
 * Subdomain layout under `src/tools/`:
 * - `memory-handlers.ts`     — `memory_remember`, `memory_recall`, `memory_history`
 * - `topicset-handlers.ts`   — `memory_topicsets`, `memory_new_topicset`, `memory_set_model`
 * - `collab-handlers.ts`     — `memory_resume`, `memory_raise_question`, `memory_questions`
 * - `capability-handlers.ts` — `memory_scan`, `memory_export`, `memory_ui`, `memory_toolize`
 *
 * @module supermemory/tools
 */
import type { Context } from '@deepseek-ai/cordis'
import type * as Tools from '@deepseek-ai/dsh-tools'
import { clipMarked } from './clip.ts'
import { runDispatch, type DispatchDeps } from './dispatch.ts'
import { loadHostModule } from './host.ts'
import { collectionWritePolicy } from './memory-collections.ts'
import type { ModelDeps } from './model.ts'
import { renderRecordLine } from './retrieval.ts'
import { createRerankCache, type RerankCache } from './retrieval-plan.ts'
import { RESUME_NEXT_ACTION } from './round-end.ts'
import { CAPABILITY_ROUTING_RULES } from './route.ts'
import { workspaceKeyOf, type Store } from './store.ts'
import {
  executeExport,
  executeScan,
  executeToolize,
  executeUi,
  renderToolizeOutput,
} from './tools/capability-handlers.ts'
import {
  executeQuestions,
  executeRaiseQuestion,
  executeResume,
} from './tools/collab-handlers.ts'
import {
  executeHistory,
  executeRecall,
  executeRemember,
} from './tools/memory-handlers.ts'
import {
  executeNewTopicset,
  executeSetModel,
  executeTopicsets,
} from './tools/topicset-handlers.ts'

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

export interface ToolExec {
  agent?: { id?: string; session?: { header?: { cwd?: string } } }
}

interface DispatchResult {
  status: 'dispatched' | 'error' | 'need-confirm'
  dispatchId?: string
  branchSessionId?: string
  groupId?: string
  topicSetId?: string
  message?: string
  nextAction?: string
  candidates?: Array<{ id: string; title: string; score: number }>
  reason?: string
  branches?: Array<{ branchSessionId?: string; task: string; status: 'dispatched' | 'error' | 'need-confirm' }>
}

/** Attach all tools; returns the effect disposer. */
export async function attachTools(ctx: Context, deps: ToolsDeps, config: ToolsConfig): Promise<() => void> {
  const { store } = deps
  const tools = await loadHostModule('@deepseek-ai/dsh-tools') as typeof Tools
  const disposers: Array<() => void> = []
  const rerankCache: RerankCache | undefined = config.recall.rerank.enabled ? createRerankCache() : undefined
  const writePolicy = collectionWritePolicy(config.recall.profile)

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
        tags: { type: 'array', required: true, description: '标签（3–8 个短词）：检索索引，与正文分离', items: { type: 'string' } },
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
            version: { type: 'integer', description: '当前记忆的版本号（同 key 更新后为升版后的新版本）' },
            collectionId: { type: 'string', description: '所属记忆集合 id' },
            collectionTitle: { type: 'string', description: '所属记忆集合标题' },
            collectionTier: {
              type: 'string',
              enum: ['high', 'medium', 'low', 'explicit', 'llm'],
              description: '复用档位：high/medium=命中已有集合，llm=模型判定，low=新建集合，explicit=调用方指定',
            },
            collectionCreated: { type: 'boolean', description: '本次是否新建了集合' },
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
      execute: (args: { text: string; key?: string; title?: string; tags?: string[] | string; collection?: string; collectionId?: string }, exec: ToolExec) =>
        executeRemember(deps, writePolicy, args, exec),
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
      + '要切换当前对话的激活集只能由用户显式 @话题集名、执行 /memory switch，或调用 memory_topicsets 的 activate。',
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
                version: { type: 'integer', description: '当前记忆的版本号（仅 memory 类条目）' },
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
    execute: (args: { query: string; limit?: number }, exec: ToolExec) =>
      executeRecall(deps, config, rerankCache, args, exec),
  })))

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
    execute: (args: { key?: string; memoryId?: string; limit?: number }, exec: ToolExec) =>
      executeHistory(deps, args, exec),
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
    execute: (args: { topicSetId?: string; action?: 'list' | 'activate' | 'deactivate'; topicSet?: string }, exec: ToolExec) =>
      executeTopicsets(ctx, deps, args, exec),
  })))

  disposers.push(ctx.tools.register(tools.defineTool({
    name: 'memory_new_topicset',
    description: '为当前讨论新建一个话题集（可按提示选择默认模型），并立即激活。'
      + '必须同时给出 title + tags + summary，不要只给标题：标题是一句可扫读的话，标签是 3–8 个检索短词，'
      + '正文说明这个话题集到底要做什么。显式开新话题时使用；不确定时先 memory_topicsets 查看已有话题集。',
    parameters: {
      title: { type: 'string', required: true, description: '话题集标题（简短）' },
      tags: { type: 'array', description: '标签（3–8 个短词）：检索索引，必填建议；缺省会用标题/摘要派生', items: { type: 'string' } },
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
    execute: (args: { title: string; tags?: string[] | string; summary?: string; askModel?: boolean }, exec: ToolExec) =>
      executeNewTopicset(deps, args, exec),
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
      tasks: { type: 'array', description: '多个任务描述（2 个以上）→ 并行组，全部终态后单次汇总回送', items: { type: 'string' } },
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
          candidates: {
            type: 'array',
            items: {
              type: 'object',
              properties: { id: { type: 'string' }, title: { type: 'string' }, score: { type: 'number' } },
              additionalProperties: false,
            },
          },
          reason: { type: 'string' },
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
              properties: { branchSessionId: { type: 'string', required: true }, why: { type: 'string', required: true } },
              additionalProperties: false,
            },
          },
          nextAction: { type: 'string' },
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
        purpose?: string
      },
      exec: ToolExec,
    ): Promise<DispatchResult> {
      try {
        return await runDispatch(deps.dispatch, args, exec)
      } catch (error) {
        deps.logger.warn(`supermemory: memory_dispatch threw: ${String(error).slice(0, 200)}`)
        return { status: 'error', message: `派发异常：${String(error).slice(0, 200)}` }
      }
    },
  })))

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
      dispatchIds: { type: 'array', description: '要续跑的 dispatchId（多个）；省略 = 只返回被中断任务清单', items: { type: 'string' } },
      capabilities: { type: 'string', enum: ['read', 'read-write', 'full', 'minimal'], description: '续跑分支能力边界（默认 read-write，与 memory_dispatch 一致）' },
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
          nextAction: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: String((value as { message?: string }).message ?? '') }],
    },
    execute: (args: { dispatchIds?: string[]; capabilities?: 'read' | 'read-write' | 'full' | 'minimal'; provider?: string; model?: string; reasoningEffort?: string; allowFailed?: boolean; retrySameModel?: boolean }, exec: ToolExec) =>
      executeResume(deps, RESUME_NEXT_ACTION, args, exec),
  })))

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
    execute: (args: { title: string; question: string; options?: string[]; severity?: 'low' | 'medium' | 'high'; blocking?: boolean; progress?: string; defaultPlan?: string }, exec: ToolExec) =>
      executeRaiseQuestion(deps, args, exec),
  })))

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
    execute: (args: { status?: 'open' | 'resolved' | 'all'; resolve?: string[]; answer?: string }, exec: ToolExec) =>
      executeQuestions(deps, args, exec),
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
    execute: (args: { topicSetId?: string; branchSessionId?: string; provider?: string; model?: string; reasoningEffort?: string }) =>
      executeSetModel(deps, args),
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
    execute: (_args: Record<string, never>, exec: ToolExec) => executeScan(deps, exec),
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
    execute: (_args: Record<string, never>, exec: ToolExec) => executeExport(deps, exec),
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
    execute: (_args: Record<string, never>, exec: ToolExec) => executeUi(exec),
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
            items: { type: 'object', properties: { name: { type: 'string', required: true }, root: { type: 'string', required: true }, archivePath: { type: 'string', required: true } }, additionalProperties: false },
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
            items: { type: 'object', properties: { root: { type: 'string', required: true }, scanned: { type: 'integer' }, archived: { type: 'integer' } }, additionalProperties: false },
          },
          pending: {
            type: 'array',
            items: { type: 'object', properties: { pattern: { type: 'string', required: true }, count: { type: 'integer', required: true } }, additionalProperties: false },
          },
          proposals: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', required: true }, title: { type: 'string' }, description: { type: 'string', required: true },
                version: { type: 'integer' }, taskKey: { type: 'string' }, source: { type: 'string' },
                entryDraft: { type: 'string' }, entryVerified: { type: 'boolean' }, expiresAt: { type: 'integer' },
              },
              additionalProperties: false,
            },
          },
          units: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true }, name: { type: 'string', required: true }, logicalName: { type: 'string', required: true },
                kind: { type: 'string', required: true }, title: { type: 'string' }, description: { type: 'string' },
                badges: { type: 'array', items: { type: 'string' } }, entry: { type: 'string' }, entryDraft: { type: 'string' },
                entryVerified: { type: 'boolean' }, doc: { type: 'string' }, scope: { type: 'string' }, runnable: { type: 'boolean' },
                enabled: { type: 'boolean' }, status: { type: 'string' }, version: { type: 'integer' }, loadCount: { type: 'integer' },
                runCount: { type: 'integer' }, loadsToRuns: { type: 'number' }, successRate: { type: 'number' },
                successCount: { type: 'integer' }, failCount: { type: 'integer' }, consecutiveFailures: { type: 'integer' },
                lastStatus: { type: 'string' }, skillPath: { type: 'string' }, source: { type: 'string' },
                taskKey: { type: 'string' }, builtin: { type: 'boolean' }, notes: { type: 'array', items: { type: 'string' } },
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
                name: { type: 'string', required: true }, logicalName: { type: 'string' }, title: { type: 'string' },
                entry: { type: 'string' }, doc: { type: 'string' }, scope: { type: 'string' }, runnable: { type: 'boolean' },
                dryRunArg: { type: 'string' }, writeConfirm: { type: 'boolean' }, status: { type: 'string' },
                useCount: { type: 'integer' }, runCount: { type: 'integer' }, loadCount: { type: 'integer' },
                loadsToRuns: { type: 'number' }, version: { type: 'integer' }, lastStatus: { type: 'string' },
                live: { type: 'boolean' }, entryDraft: { type: 'string' }, entryVerified: { type: 'boolean' },
              },
              additionalProperties: false,
            },
          },
          skills: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', required: true }, title: { type: 'string' }, description: { type: 'string', required: true },
                version: { type: 'integer' }, useCount: { type: 'integer' }, loadCount: { type: 'integer' },
                enabled: { type: 'boolean' }, status: { type: 'string' }, path: { type: 'string' },
                source: { type: 'string' }, occurrences: { type: 'integer' },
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
                    name: { type: 'string', required: true }, kind: { type: 'string' }, builtin: { type: 'boolean' },
                    builtinVersion: { type: 'integer' }, version: { type: 'integer' }, entry: { type: 'string' },
                    entryDraft: { type: 'string' }, entryVerified: { type: 'boolean' }, runCount: { type: 'integer' },
                    loadCount: { type: 'integer' }, loadsToRuns: { type: 'number' }, successRate: { type: 'number' },
                    useCount: { type: 'integer' }, successCount: { type: 'integer' }, failCount: { type: 'integer' },
                    consecutiveFailures: { type: 'integer' }, lastStatus: { type: 'string' }, docMissing: { type: 'boolean' },
                    scopeMissing: { type: 'boolean' }, live: { type: 'boolean' }, notes: { type: 'array', items: { type: 'string' } },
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
      render: renderToolizeOutput,
    },
    execute: (args: Parameters<typeof executeToolize>[2], exec: ToolExec) => executeToolize(ctx, deps, args, exec),
  })))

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
      const { callerCwdOf, loadCapabilityDoc } = await import('./capability.ts')
      const cwd = callerCwdOf(exec.agent)
      const workspaceKey = cwd ? workspaceKeyOf(cwd) : (exec.agent ? 'unknown' : undefined)
      const result = await loadCapabilityDoc(
        store,
        workspaceKey,
        String(args.name ?? ''),
        typeof args.section === 'string' && args.section.trim() ? args.section : undefined,
      )
      if (result.status === 'error') {
        return { status: 'error' as const, message: result.message, ...(result.headings ? { headings: result.headings } : {}) }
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
