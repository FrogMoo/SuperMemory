/**
 * SuperMemory — DSH 跨会话记忆与中枢/分支协同插件。
 *
 * 架构与模块说明见 `docs/architecture.md`：覆盖事实记忆与版本控制、两级检索与
 * 去偏（R63）、话题集注入治理（D1–D7）、中枢/分支异步派发与 relay 交付、
 * 会话命名独立化（R59）、统一能力（R50–R55）及双管理界面（DSH 面板 + Web 管理台）。
 * 宿主包经 loadHostModule 锚定 `process.argv[1]` 解析；Config 用 schemastery；
 * 存储走 storageDomain `supermemory`（v2，兼容 v1，共 19 表）。
 * @module supermemory
 */
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { attachCommands, type CommandsDeps } from './commands.ts'
import { detachIdleBranches } from './dispatch.ts'
import { unarchiveAllKnownLegacyBranches } from './workspace.ts'
import { attachMaintenance } from './maintenance.ts'
import type { ModelDeps } from './model.ts'
import { attachObserve, flushObserve, settleInterruptedDispatches } from './observe.ts'
import { attachToolActivity } from './activity.ts'
import { createTracker } from './inrequest.ts'
import { attachPreStep } from './prestep.ts'
import type { ToolizeConfig } from './toolize.ts'
import { runReconciliation } from './reconcile.ts'
import { renderBranchRestoreSummary, restoreBranchSessions } from './branch-restore.ts'
import { migrateTruncatedTitles } from './title-migration.ts'
import { migrateHubSessionTitles } from './hub-title-migration.ts'
import { attachSessionTitles, startupSessionTitles } from './session-title/index.ts'
import { attachSessionDeletion } from './session-cleanup.ts'
import { knownWorkspaceKeys, migrateHubSessionRecords } from './hub-records-migration.ts'
import { applyMemoryOrganize } from './memory-organize.ts'
import { PLUGIN_REPO_ROOT } from './builtin-capabilities.ts'
import { notifyInterruptedDispatches, type NotifyState } from './resume.ts'
import { attachRoute, type RouteDeps } from './route.ts'
import { createTopicTurnResolver } from './topicset-turn.ts'
import { attachPanel } from './panel.ts'
import { openStoreWithRetry, workspaceKeyOf, type Store } from './store.ts'
import { attachTools, type ToolsDeps } from './tools.ts'
import { attachWebui } from './webui.ts'
import { isHubSession } from './hub-branches.ts'
import { HUB_ROLE_TEXT } from './hub-role-text.ts'
import { injectionTitle } from './injection-titles.ts'
import { backfillHubRecords } from './role.ts'
import { ROLE_GUARD_VERSION, roleGuardDecision } from './role-guard.ts'
import { mergeLockedHubPolicies } from './hub-policy.ts'
// R62: boot-time lazy repair of live plugin-owned hubs that lost their model.
import { repairPluginHubModels } from './hub-model-repair.ts'
import { attachDefaultModelOnCreate } from './model-resolve.ts'
import { promptRegistryOf } from './services.ts'
import './source.ts'

export const name = 'supermemory'

/** Services this plugin consumes; the fiber stays PENDING until all exist. */
export const inject = [
  'sessions', 'tools', 'storageDomain', 'sessionPersistence',
  'commands', 'systemPrompt', 'userQuestions', 'agents', 'workspaceRegistry',
]

/**
 * Config for the profile patch: every knob is documented in Chinese because the
 * settings page renders these descriptions verbatim.
 */
export interface Config {
  enabled: boolean
  recall: {
    maxItems: number
    minScore: number
    halfLifeDays: number
    maxChars: number
    injectStyle: 'gentle' | 'plain'
    /** R63: legacy rollback vs balanced/strict layered retrieval. */
    profile: 'legacy' | 'balanced' | 'strict'
    /** When legacy is active, compute balanced alongside and only log the diff. */
    shadow: boolean
    /** Conditional rerank; default disabled + shadow, never sends body. */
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
    /** R52: compact capability index card for hub/branch sessions. */
    capabilityIndex: {
      enabled: boolean
      maxItems: number
      maxChars: number
    }
    repeat: {
      enabled: boolean
      everySteps: number
      maxCardsPerRequest: number
      maxCharsPerRequest: number
      dedupe: boolean
      hotSignal: boolean
    }
  }
  route: {
    enabled: boolean
    driftTurns: number
    driftThreshold: number
    hint: boolean
    /** R30/D1：legacy | candidate-gated | unified（默认安全灰度 candidate-gated）。 */
    planProfile: 'legacy' | 'candidate-gated' | 'unified'
    /** R30/P2：candidate-gated 下对 unified 做 shadow（只记录 diff）。 */
    topicShadow: boolean
    /** 单张话题卡的 token 上限（≤ 模块硬上限 480）。 */
    topicMaxTokens: number
    /** 保留键（未实现，不会生效）。 */
    llmFallback: boolean
    classifierProvider: string
    classifierModel: string
  }
  dispatch: {
    enabled: boolean
    idleReleaseMs: number
  }
  observe: {
    enabled: boolean
    maxTokensPolicy: 'deliver-partial' | 'fail'
    interruptAfterMs: number
  }
  maintenance: {
    enabled: boolean
    signalsThreshold: number
    summaryEveryTurns: number
    /** R45 legacy switch: auto-register composite tools (off by default). */
    autoToolize: boolean
    /** R45: auto-register composite tools (the legacy one-click entrance). */
    autoComposite: boolean
    /** R45: repeated work becomes a DSH skill (the default path). */
    autoSkill: boolean
    /** R48: same task must recur in ≥N sessions/dispatches (default 2). */
    skillMinSessions: number
    /** R48: auto-create/update only within this recency window (days). */
    skillRecencyDays: number
    toolizeCooldownMs: number
    toolizeMax: number
    toolizeMinSteps: number
    toolizeMinDistinctTools: number
    nearMissHint: boolean
    recycleIdleToolDays: number
  }
  ui: {
    enabled: boolean
    token: string
    carrier: 'own' | 'auto'
  }
}

/**
 * Project the plugin Config onto the tool-ization knobs (one place, so the
 * maintenance loop and the boot cleanup never disagree).
 *
 * R49: the pair below governs PENDING PROPOSALS ONLY. No configuration value
 * can make the automatic entrances register a composite anymore — that path was
 * removed, and memory_toolize accept / register are the only two entrances.
 */
export function toolizeConfig(config: Config): ToolizeConfig {
  return {
    // Legacy pair kept for compatibility: true = a crossing may leave a pending
    // proposal for a valuable (business-object) sequence; false = write nothing.
    enabled: config.maintenance.autoComposite || config.maintenance.autoToolize,
    autoSkill: config.maintenance.autoSkill,
    skillMinSessions: config.maintenance.skillMinSessions,
    skillRecencyDays: config.maintenance.skillRecencyDays,
    threshold: config.maintenance.signalsThreshold,
    cooldownMs: config.maintenance.toolizeCooldownMs,
    maxActive: config.maintenance.toolizeMax,
    minSteps: config.maintenance.toolizeMinSteps,
    minDistinctTools: config.maintenance.toolizeMinDistinctTools,
    nearMissHint: config.maintenance.nearMissHint,
    recycleIdleDays: config.maintenance.recycleIdleToolDays,
  }
}

export const Config: Schema<Config> = Schema.object({
  enabled: Schema.boolean().description('插件总开关').default(true),
  recall: Schema.object({
    maxItems: Schema.natural().description('recall 注入条数上限').default(5),
    minScore: Schema.natural().description('recall 注入最低分').default(1),
    halfLifeDays: Schema.natural().description('时间衰减半衰期（天）').default(14),
    maxChars: Schema.natural().description('recall 卡片字符上限').default(2400),
    injectStyle: Schema.union([Schema.const('gentle'), Schema.const('plain')])
      .description('注入语气：gentle 温和起步 / plain 直陈').default('gentle'),
    profile: Schema.union([Schema.const('legacy'), Schema.const('balanced'), Schema.const('strict')])
      .description('R63 检索档位：legacy=旧行为可回滚 / balanced=BM25+三道门+abstain（默认）/ strict=更严索引门').default('balanced'),
    shadow: Schema.boolean().description('R63：legacy 档位下同时计算 balanced 并只记录诊断（灰度和回滚观察用）').default(false),
    rerank: Schema.object({
      enabled: Schema.boolean().description('R63：条件 rerank（默认关；只有候选歧义时调用，失败保持规则顺序）').default(false),
      shadow: Schema.boolean().description('R63：rerank 先 shadow（只记录会怎么改，不改变注入顺序）').default(true),
      topK: Schema.natural().description('rerank 候选白名单上限（默认 8）').default(8),
      timeoutMs: Schema.natural().description('rerank 超时毫秒（默认 3000；超时保持 L1 顺序）').default(3000),
      minCandidates: Schema.natural().description('触发 rerank 的最少候选数（默认 4）').default(4),
      tieRatio: Schema.number().description('前两名分差比例阈值（默认 0.25，表示歧义时触发）').default(0.25),
      minQueryTokens: Schema.natural().description('查询至少多少 token 时触发 rerank（默认 6）').default(6),
      sendBody: Schema.boolean().description('R63：是否把候选正文前 200 字发给模型（默认否，只发 id/标题/标签/集合）').default(false),
      vetoBelow: Schema.natural().description('相关性低于该值即否决（0-3，默认 1 = 只否决 0；2/3 更严格）').default(1),
    }).description('条件 rerank 参数（默认关闭且 shadow；无模型时确定性走规则）').default({}),
    capabilityIndex: Schema.object({
      enabled: Schema.boolean().description('R52：中枢/分支会话注入「可用能力」索引卡（默认开；正文用 sm_cap_doc 按需读取，不进入 available_skills）').default(true),
      maxItems: Schema.natural().description('能力索引卡最多几条（默认 8，硬上限 8）').default(8),
      maxChars: Schema.natural().description('能力索引卡字符预算（遵守 R47 裁剪与省略标记）').default(1600),
    }).description('可用能力索引卡参数').default({}),
    repeat: Schema.object({
      enabled: Schema.boolean().description('过程内再召回开关（需求 A：同一请求执行过程中继续召回，不只在开头注入一次）').default(true),
      everySteps: Schema.natural().description('自上次召回后又执行了多少次工具调用才再次召回（默认 3，保守；每次召回后计数清零）').default(3),
      maxCardsPerRequest: Schema.natural().description('同一请求内召回卡片总数上限（含开头那张）').default(4),
      maxCharsPerRequest: Schema.natural().description('同一请求内召回卡片字符总量上限').default(6000),
      dedupe: Schema.boolean().description('已注入过的 memory id 不再重复注入').default(true),
      hotSignal: Schema.boolean().description('高信号变化提前触发：工具报错，或与已有记忆关键词重合度显著上升（新路径单独出现不算，避免每读一个文件就注入）').default(true),
    }).description('过程内再召回参数').default({}),
  }).description('检索注入参数').default({}),
  route: Schema.object({
    enabled: Schema.boolean().description('话题集路由开关').default(true),
    driftTurns: Schema.natural().description('连续多少轮低相关后**挂起**激活卡注入与 sticky 派发继承（默认 3；挂起后保留历史归属，显式激活/恢复才清零）').default(3),
    driftThreshold: Schema.number().description('legacy 回滚路径的归一化重合度阈值（0~1，默认 0.2）。新决策路径用统一门控，不再读这个值；旧默认 1 表示要求 100% 重合，已修正').default(0.2),
    hint: Schema.boolean().description('通过门控的话题候选注入静默提示卡（不询问、不切换激活集）').default(true),
    planProfile: Schema.union([Schema.const('legacy'), Schema.const('candidate-gated'), Schema.const('unified')])
      .description('话题决策档位：legacy=旧行为可回滚 / candidate-gated=安全灰度默认（统一门控+精确@+统一分档）/ unified=完整统一排序（灰度期建议 candidate-gated + shadow）').default('candidate-gated'),
    topicShadow: Schema.boolean().description('candidate-gated 下同时计算 unified 并只记录差异（不改变注入/派发结果，默认开）').default(true),
    topicMaxTokens: Schema.natural().description('单张话题卡 token 上限（硬上限 480；预算不足时整卡不注入，不注入半张卡）').default(480),
    llmFallback: Schema.boolean().description('（未实现）当前版本没有 LLM 语义回退路径，此开关不会生效；保留键只为旧配置可加载').default(false),
    classifierProvider: Schema.string().description('（未实现）LLM 分类器 provider；当前版本不读取').default(''),
    classifierModel: Schema.string().description('（未实现）LLM 分类器模型；当前版本不读取').default(''),
  }).description('话题集路由参数').default({}),
  dispatch: Schema.object({
    enabled: Schema.boolean().description('异步派发开关').default(true),
    idleReleaseMs: Schema.natural().description('分支空闲释放毫秒数（D5：释放前确认无未交付 outbox）').default(1800000),
  }).description('派发参数').default({}),
  observe: Schema.object({
    enabled: Schema.boolean().description('分支观察与投递开关').default(true),
    maxTokensPolicy: Schema.union([Schema.const('deliver-partial'), Schema.const('fail')])
      .description('max-tokens 终态处理').default('deliver-partial'),
    interruptAfterMs: Schema.natural().description('需求 D：派发超过多少毫秒没有任何分支活动就判定中断并补发回执（默认 15 分钟）').default(900000),
  }).description('观察投递参数').default({}),
  maintenance: Schema.object({
    enabled: Schema.boolean().description('维护循环开关').default(true),
    signalsThreshold: Schema.natural().description('工具化序列阈值（同一短流程出现次数）').default(3),
    summaryEveryTurns: Schema.natural().description('话题集梗概滚动更新间隔（轮）').default(10),
    autoSkill: Schema.boolean().description('R45/R48：重复任务自动沉淀为 DSH skill（写入 <仓库>/.dsh/skills，模型目录可路由；默认开。任务级签名 + 跨会话阈值，宁可不生成也不生成工具序列壳子）').default(true),
    skillMinSessions: Schema.natural().description('R48：同一任务签名至少跨几个会话/派发才自动生成 skill（默认 2；同会话重复不算）').default(2),
    skillRecencyDays: Schema.natural().description('R48：任务签名的时间衰减窗口（天）：超过这么多天没再出现的任务不再自动新增/升版（默认 30）').default(30),
    autoComposite: Schema.boolean().description('R49：允许把「有业务对象」的重复工具序列记为待接受提议（默认关；宽泛工具序列如 run_code>run_code 一律不生成候选）。无论开关如何，阈值跨越/启动扫尾/过程内重复都不会自动注册组合工具——组合工具只能由用户显式 memory_toolize accept 或 register 产生').default(false),
    autoToolize: Schema.boolean().description('需求 B 的旧开关（向后兼容的 autoComposite 别名）：true 也只生成待接受提议，不注册组合工具').default(false),
    toolizeCooldownMs: Schema.natural().description('（R49 停用，保留键兼容旧配置）自动注册已移除，不存在自动固化冷却').default(60000),
    toolizeMax: Schema.natural().description('（R49 停用，保留键兼容旧配置）显式 accept 不受数量上限约束').default(8),
    toolizeMinSteps: Schema.natural().description('自动固化的最少步数（默认 2）').default(2),
    toolizeMinDistinctTools: Schema.natural().description('自动固化要求的最少不同工具数（默认 2；同一工具重复不构成流程）').default(2),
    nearMissHint: Schema.boolean().description('模型手工执行组合工具前几步时，注入一句可直接调用组合工具的提示（走 post-execute additionalContexts，真实可见）').default(true),
    recycleIdleToolDays: Schema.natural().description('零使用组合工具回收天数（0=关闭，只记录不回收）').default(0),
  }).description('维护循环参数').default({}),
  ui: Schema.object({
    enabled: Schema.boolean().description('Web 管理台总开关（/supermemory 路由）').default(true),
    token: Schema.string().description('管理台访问令牌：留空=每次启动随机生成；off=不校验（仅可信 loopback）；其他值=固定令牌').default(''),
    carrier: Schema.union([Schema.const('own'), Schema.const('auto')])
      .description('HTTP 载体：own=自有 loopback 端口（与 GUI 不同源，侧边栏 browser tab 能打开，默认）；auto=优先宿主 webServer（GUI 同源，省一个端口，但侧边栏 browser tab 会以「应用自身」为由拒绝打开，仅适合系统浏览器）').default('own'),
  }).description('Web 管理台参数').default({}),
}).description('SuperMemory 记忆插件配置').default({})

const PROMPT_TEXT = [  injectionTitle('pluginPrompt'),
  '- 涉及历史结论、约定、构建命令、文件用途、"之前说过/做过什么"时，先调用 memory_recall 检索再作答。',
  '- 用户明确要求记住某事、或某事实值得跨会话保留时，调用 memory_remember 写入（按工作区隔离）：',
  '  只写结论性、可复用的事实/决策/约定（标题 + 标签 + 正文），禁止把过程流水账、临时步骤、工具调用日志写进记忆。',
  '- 对话连续性：用户在当前对话框直接对话时，你就在当前对话的上下文中继续回答，不要询问是否切换话题、不要自行切换话题集；',
  '  话题集只在用户显式 @话题集名、执行 /memory switch，或调用 memory_topicsets 的 activate 时才切换；',
  '  /memory switch off 或 memory_topicsets 的 deactivate 可取消激活（历史归属保留）。候选卡/候选列表/recall 的 topicSets 都只是候选，不等于激活或归属。',
  '- 实质工作必须开新对话执行：当用户提出问题需要实际操作（读改文件、执行命令、多步调研、修复与验证等）时，',
  '  调用 memory_dispatch 把任务派发到话题集分支会话中完成，由分支汇报结果——不要在主对话框里直接完成整套操作或长篇大论；',
  '  主对话框（中枢）只做：判断、派发、收到 relay 结果后轻量转述与交付用户要的最终信息；不要直接读改文件、执行命令或长篇推理。',
  '  派发后即结束本轮回复，不要 wait_agent 等待分支；分支完成后 relay 会自动开启新一轮对话。',
  '  派发前用 capabilities 设定分支能力边界（改代码/跑命令用 full，只审阅用 read，纯编辑用 read-write，汇总/轻量核对用 minimal）；',
  '  纯问答、简单确认、记忆检索类问题不要派发。',
  '- 用户要求可视化管理记忆/打开记忆面板时：SuperMemory 面板已内置在左侧边栏（插件/自动化任务下方的"超级记忆"入口），',
  '  直接提示用户点击该入口即可；memory_ui 返回的浏览器管理台链接仅在用户明确要求外部链接时给出。',
  '- 对话中可能出现 ' + injectionTitle('memory') + ' / ' + injectionTitle('topic') + ' / ' + injectionTitle('topicCandidate') + ' 注入卡片：仅供参考，',
  '  与用户当前指令冲突时以当前指令为准；' + injectionTitle('topicCandidate') + ' 只是候选列表，不代表已切换话题。',
].join('\n')

export async function apply(ctx: Context, config: Config) {
  const logger = ctx.logger('supermemory')
  if (!config?.enabled) {
    logger.info('supermemory: disabled by config')
    return
  }

  // Storage domain: a failure degrades memory features, never the session.
  let store: Store | undefined
  try {
    store = await openStoreWithRetry(ctx.storageDomain, logger)
  } catch (error) {
    logger.warn(`supermemory: storage domain unavailable, memory features disabled: ${String(error)}`)
  }
  ctx.effect(() => () => { void store?.close().catch(() => {}) }, 'supermemory: domain')
  // R33 需求②: seed positive hub records from durable evidence written by
  // earlier rounds (topic-set root members + every dispatch's hubSessionId).
  // Resolution also reads those directly; the rows make the mark explicit.
  if (store) {
    void backfillHubRecords(store, logger).catch((error) => {
      logger.warn('supermemory: hub record backfill failed: ' + String(error).slice(0, 160))
    })
    // R55: one-time merge of the locked hub entries (sm_cap_doc) into stored
    // policy rows. The guard already allows locked entries without the row;
    // this makes the durable row truthful and is idempotent.
    void mergeLockedHubPolicies(store).then((result) => {
      if (result.updated > 0) {
        logger.info('supermemory: merged locked hub policy entries into ' + result.updated
          + ' workspace row(s): ' + result.added.join(', '))
      }
    }).catch((error) => {
      logger.warn('supermemory: hub policy locked-entry merge failed: ' + String(error).slice(0, 160))
    })
  }

  const modelDeps: ModelDeps = { ctx, store: store as Store, logger }

  try {
    const toolsDeps: ToolsDeps = {
      ctx,
      store: store as Store,
      dispatch: { ctx, store: store as Store, logger, planMode: config.route.planProfile, driftTurns: config.route.driftTurns },
      model: modelDeps,
      logger,
    }
    const disposeTools = await attachTools(ctx, toolsDeps, {
      rememberEnabled: true,
      recall: {
        maxItems: config.recall.maxItems,
        minScore: config.recall.minScore,
        halfLifeDays: config.recall.halfLifeDays,
        profile: config.recall.profile,
        shadow: config.recall.shadow,
        rerank: config.recall.rerank,
      },
    })
    ctx.effect(() => disposeTools, 'supermemory: tools')
  } catch (error) {
    logger.warn(`supermemory: tool registration failed: ${String(error)}`)
  }

  // R32 需求①②: harden the hub/branch division of labour at RUNTIME, not in
  // prompt text. `ctx.tools.guard` is DSH's monotonic pre-dispatch seam: it
  // runs after every pre-execute policy/approval and before the tool body, so a
  // denial is final. One guard covers both rules:
  //   - a branch (or any non-hub) may not call plugin_manager's mutating
  //     actions (disable/enable/install/remove) — that would kill its own agent;
  //   - a hub may not call hands-on execution tools; it must dispatch instead.
  // The relay link stays intact because memory_dispatch / recall / questions /
  // send_message and the read-only inspection tools are NOT denied, and the
  // PTC `run_code` transport necessarily remains allowed (it is how a hub
  // invokes memory_dispatch at all; see role-guard.ts + DEV-NOTES §42).
  ctx.effect(() => {
    const tools = ctx.tools as unknown as {
      guard?: (guard: (exec: { name: string; arguments: unknown; agent?: unknown }) => unknown) => () => void
    }
    // R33 需求⑧: a missing/failed guard is NOT a log line people never read.
    // The failure is logged AND persisted to the meta row 'role-guard' (survives
    // reloads, visible to the panel/console) so a silently unguarded host is
    // diagnosable. A success also stamps the row (installed/version).
    const markGuard = (patch: Record<string, unknown>): void => {
      try {
        const current = store?.meta.get('role-guard') ?? {}
        void store?.meta.put('role-guard', { ...current, ...patch }).catch(() => {})
      } catch { /* marker is best-effort; the warning below is the primary alert */ }
    }
    if (typeof tools.guard !== 'function') {
      logger.warn('supermemory: [ALERT] ctx.tools.guard unavailable; hub/branch runtime guard NOT installed (host limitation)')
      markGuard({ roleGuardFailedAt: Date.now(), roleGuardVersion: ROLE_GUARD_VERSION, roleGuardError: 'ctx.tools.guard unavailable' })
      return () => {}
    }
    try {
      const dispose = tools.guard((exec) => roleGuardDecision(
        store, exec.agent, exec.name, exec.arguments,
        (message) => logger.warn(message),
      ))
      markGuard({ roleGuardInstalledAt: Date.now(), roleGuardVersion: ROLE_GUARD_VERSION })
      return dispose
    } catch (error) {
      logger.warn('supermemory: [ALERT] ctx.tools.guard registration failed; hub/branch runtime guard NOT installed: '
        + String(error).slice(0, 200))
      markGuard({
        roleGuardFailedAt: Date.now(),
        roleGuardVersion: ROLE_GUARD_VERSION,
        roleGuardError: String(error).slice(0, 300),
      })
      return () => {}
    }
  }, 'supermemory: role guard')

  // Per-step context: opening recall (P0) + in-request repeat cards (需求 A).
  // agent/pre-step is the only supported place to append model-visible, logged
  // messages on EVERY step of a request (see inrequest.ts header).
  const tracker = createTracker()
  // R30/D6: ONE per-turn topic decision shared by route + prestep. Prestep owns
  // the card sink (it is the listener that knows every card's demand), so route
  // suppresses its own card and the shared token budget can include the topic
  // card without double computation or inconsistent candidates.
  const topicTurn = store
    ? createTopicTurnResolver({
        store,
        ctx,
        logger,
        mode: config.route.planProfile,
        driftTurns: config.route.driftTurns,
        shadow: config.route.topicShadow,
        maxCardTokens: config.route.topicMaxTokens,
      })
    : undefined
  ctx.effect(() => attachPreStep(ctx, store, {
    enabled: true,
    maxItems: config.recall.maxItems,
    minScore: config.recall.minScore,
    halfLifeDays: config.recall.halfLifeDays,
    maxChars: config.recall.maxChars,
    injectStyle: config.recall.injectStyle,
    profile: config.recall.profile,
    shadow: config.recall.shadow,
    rerankPolicy: config.recall.rerank,
    capabilityIndex: config.recall.capabilityIndex,
    repeat: config.recall.repeat,
    tracker,
    topic: {
      enabled: config.route.enabled,
      hint: config.route.hint,
      mode: config.route.planProfile,
      driftTurns: config.route.driftTurns,
      shadow: config.route.topicShadow,
      maxTokens: config.route.topicMaxTokens,
    },
    ...(topicTurn ? { topicTurn } : {}),
  }, logger), 'supermemory: pre-step')

  // Tool activity: repeat-recall input, composite near-miss records and live
  // auto-toolization, on the supported post-execute waterfall.
  ctx.effect(() => attachToolActivity(ctx, store, tracker, {
    repeat: config.recall.repeat,
    nearMissHint: config.maintenance.nearMissHint,
  }, logger), 'supermemory: tool-activity')

  const routeDeps: RouteDeps = {
    store: store as Store,
    ...(store ? { ctx } : {}),
    config: {
      enabled: config.route.enabled,
      driftTurns: config.route.driftTurns,
      driftThreshold: config.route.driftThreshold,
      hint: config.route.hint,
      planProfile: config.route.planProfile,
      topicShadow: config.route.topicShadow,
      topicMaxTokens: config.route.topicMaxTokens,
      llmFallback: config.route.llmFallback,
    },
    ...(topicTurn ? { topicTurn } : {}),
    // Prestep injects the topic card after allocating the shared budget.
    ...(store ? { suppressCard: true } : {}),
    logger,
  }
  ctx.effect(() => attachRoute(ctx, routeDeps), 'supermemory: route')

  // Boot order matters (R49 + R51): cleanup/ARCHIVE runs BEFORE migration and
  // rebuild. Shell skills must be judged and moved out of the skill roots first;
  // R50's migration refreshed every row's SKILL.md, which re-created an archived
  // shell under its canonical path with `sm-source: capability` — the next scan
  // then saw a new unit. Idempotent — safe on every start.
  if (store) {
    void (async () => {
      try {
        const { cleanupToolize, sweepTaskProposals } = await import('./toolize.ts')
        const { discoverSkillRoots } = await import('./skill-forge.ts')
        const toolize = toolizeConfig(config)
        // R50: cleanup retires legacy sequence rows and archives shell skills.
        // Pending KNOWLEDGE proposals must SURVIVE a reload (panel accept/reject,
        // 30-day expiry) — only the explicit memory_toolize cleanup clears them.
        const cleanup = await cleanupToolize({
          store,
          roots: discoverSkillRoots({ store, cwd: process.cwd(), dshHome: process.env.DSH_HOME }),
          dropPending: false,
        })
        if (cleanup.retiredCount > 0) {
          logger.info('supermemory: retired ' + cleanup.retiredCount + ' legacy auto sequence composite(s): '
            + cleanup.retired.map((item) => item.name).join(', '))
        }
        if (cleanup.clearedProposals > 0 || cleanup.prunedSignals > 0) {
          logger.info('supermemory: proposal cleanup cleared ' + cleanup.clearedProposals + ' pending, pruned '
            + cleanup.prunedSignals + ' broad sequence signal(s)')
        }
        if (cleanup.archivedCount > 0) {
          logger.info('supermemory: archived ' + cleanup.archivedCount + ' legacy shell skill(s) under '
            + cleanup.archiveRoots.filter((root) => root.archived > 0).map((root) => root.root).join(', '))
        }
        if (cleanup.retiredShellUnits > 0) {
          logger.info('supermemory: retired ' + cleanup.retiredShellUnits + ' adopted shell unit(s): '
            + cleanup.retiredShellNames.join(', '))
        }
        // R50: durable TASK signatures that already crossed become pending
        // knowledge proposals (never files, never tools).
        await sweepTaskProposals(store, toolize, logger)
        const { rebuildCapabilities } = await import('./capability.ts')
        const count = await rebuildCapabilities(ctx, store)
        if (count > 0) logger.info('supermemory: rebuilt ' + count + ' capability tool(s) (sm_cap_*)')
      } catch (error) {
        logger.warn(`supermemory: capability rebuild failed: ${String(error).slice(0, 200)}`)
      }
    })()
  }

  ctx.effect(() => attachObserve(ctx, {
    ctx,
    store: store as Store,
    config: {
      enabled: config.observe.enabled,
      maxTokensPolicy: config.observe.maxTokensPolicy,
    },
    logger,
  }), 'supermemory: observe')

  ctx.effect(() => attachMaintenance(ctx, store, {
    enabled: config.maintenance.enabled,
    signalsThreshold: config.maintenance.signalsThreshold,
    summaryEveryTurns: config.maintenance.summaryEveryTurns,
    autoToolize: config.maintenance.autoComposite || config.maintenance.autoToolize,
    autoSkill: config.maintenance.autoSkill,
    skillMinSessions: config.maintenance.skillMinSessions,
    skillRecencyDays: config.maintenance.skillRecencyDays,
    toolizeCooldownMs: config.maintenance.toolizeCooldownMs,
    toolizeMax: config.maintenance.toolizeMax,
    toolizeMinSteps: config.maintenance.toolizeMinSteps,
    toolizeMinDistinctTools: config.maintenance.toolizeMinDistinctTools,
    nearMissHint: config.maintenance.nearMissHint,
    recycleIdleToolDays: config.maintenance.recycleIdleToolDays,
    // R63: auto-extracted facts follow the configured collection write policy.
    collectionProfile: config.recall.profile,
  }, logger), 'supermemory: maintenance')

  const commandDeps: CommandsDeps = {
    ctx,
    store,
    model: modelDeps,
    logger,
    workspaceKeyOfCwd: workspaceKeyOf,
  }
  ctx.effect(() => attachCommands(ctx, commandDeps), 'supermemory: commands')

  // §1.5: host-side panel data channel for the (deferred) sidebar client half.
  ctx.effect(() => attachPanel(ctx, store, { collectionProfile: config.recall.profile }), 'supermemory: panel')

  // Plan A: visual memory console (no client bundle).
  ctx.effect(() => attachWebui(ctx, store, {
    enabled: config.ui?.enabled ?? true,
    token: config.ui?.token ?? '',
    carrier: config.ui?.carrier ?? 'own',
    // R63: the console's collection writes use the same policy as every tool.
    collectionProfile: config.recall.profile,
  }, logger), 'supermemory: web-console')

  // Both host baselines declare `ctx.systemPrompt` differently (0.2.2's vendored
  // Context omits it; 0.3's is `SystemPrompt`); the structural helper compiles
  // under either baseline and returns the live service at runtime.
  const promptRegistry = promptRegistryOf(ctx)
  ctx.effect(() => {
    const dispose = promptRegistry?.section({
      name: 'supermemory:role',
      order: 900,
      text: PROMPT_TEXT,
    })
    return dispose ?? (() => {})
  }, 'supermemory: prompt')

  // R18 需求⑤: hub-role section (order 901, right after the memory rules). The
  // provider reads the initiating agent at assembly time — `currentInitiator()`
  // is the agent whose turn triggered this prompt — and contributes NOTHING
  // when that agent is not a hub. R35: "hub" is resolveRole's POSITIVE judgement
  // (hub_sessions record / topic-set ROOT member / a session that dispatched),
  // so a topic-set root DOES get the hub prompt; branches and subagents do not.
  ctx.effect(() => {
    const dispose = promptRegistry?.section({
    name: 'supermemory:hub-role',
    order: 901,
    text: (context: unknown) => {
      let agent: unknown
      try {
        agent = ctx.agents.currentInitiator()
      } catch {
        agent = undefined
      }
      if (!agent) {
        // No initiator boundary (e.g. a host that assembles outside a turn):
        // the assembling scope is the Agent, which is the same subject.
        agent = (context as { scope?: unknown } | undefined)?.scope
      }
      return isHubSession(store, agent) ? HUB_ROLE_TEXT : ''
    },
    })
    return dispose ?? (() => {})
  }, 'supermemory: prompt (hub role)')

  // §2.4: startup reconciliation, detached.
  if (store) {
    runReconciliation({
      ctx, store, logger,
      observe: { enabled: config.observe.enabled, maxTokensPolicy: config.observe.maxTokensPolicy, interruptAfterMs: config.observe.interruptAfterMs },
    })
    // One-time title repair: refresh rows damaged by the pre-2026-11-18
    // truncation (12/40-char topic titles, 16-char task snippets).
    // Marker-guarded via store.meta.titles and content-idempotent, so a
    // restart never repeats the work; a manual re-scan is /memory titles.
    void migrateTruncatedTitles({ ctx, store, logger }).catch((error) => {
      logger.warn('supermemory: title migration failed: ' + String(error).slice(0, 160))
    })
    // R41 需求③: one-time cleanup of plugin session names — branded hubs
    // ('SuperMemory 中枢 · <id4>') and pre-R31 hubs ('新会话 · <id4>') become
    // DIRECT work descriptions (first user message, else the neutral 「新会话」);
    // plugin branch host titles lose a known topic-set prefix and leading


    // 「R31：」「R32 」「项目：」「背景：」 tokens; durable dispatch/member/hub
    // titles are cleaned too. Marker-guarded (meta row 'hub-titles', version 3),
    // reads the live title so a human rename is never overwritten. R42 made the
    // marker converge; R59 RETIRES its pending-rename hook — the naming service
    // (session_titles deferred + the new marker) owns cold ids now, so two
    // owners can never rename one session on its first event.
    // Before a branded hub is renamed it receives its positive hub record — the
    // R35 hub-record migration used that prefix as evidence, and the record is
    // what role resolution actually reads. The record migration still runs after
    // this one (it also covers hubs whose title never carried the prefix).


    void migrateHubSessionTitles({ ctx, store, logger })
      .catch((error) => {
        logger.warn('supermemory: hub title migration failed: ' + String(error).slice(0, 160))
      })
      .then(() => migrateHubSessionRecords({ ctx, store, logger, workspaceKeys: knownWorkspaceKeys(store) }))
      .catch((error) => {
        logger.warn('supermemory: hub record migration failed: ' + String(error).slice(0, 160))
      })
      // R62: after the hub records exist, give every LIVE plugin-owned hub the
      // durable model it was missing (idempotent, bounded, live-only). Cold hubs
      // are repaired lazily by the send/resume guard instead of being resumed.
      .then(() => {
        const repaired = repairPluginHubModels({ ctx, store, logger })
        if (repaired.repaired > 0) {
          logger.info('supermemory: model repair pass: ' + repaired.repaired + ' live hub(s) repaired — '
            + repaired.details.join('；'))
        }
        if (repaired.failed.length > 0) {
          logger.warn('supermemory: model repair pass had ' + repaired.failed.length + ' failure(s)')
        }
      })
    // R59 Phase 1b: the old R42 pending-title hook is RETIRED. The naming
    // service owns cold ids now (session_titles deferred + the new marker's
    // pending set); keeping the old hook would let two owners rename the same
    // session on its first event. The legacy pass above stays marker-guarded for
    // the pre-R59 durable cleanup only.
    // R59: the naming service replaces the R43 first-message hook. It owns the
    // durable intent (session_titles), the single host write entry (gate) and
    // the deferred observer — a listener never writes inside the host's event
    // publication stack (that is how the R43 hook lost every rename).
    const titleDeps = { ctx, store, logger }
    ctx.effect(() => attachSessionTitles(titleDeps), 'supermemory: session-titles')
    ctx.effect(() => attachSessionDeletion(ctx, store, logger), 'supermemory: session-deletion')
    ctx.effect(() => attachDefaultModelOnCreate(ctx, store, logger), 'supermemory: default-model-on-create')
    // R59 Phase 1b: migrate the existing corpus once (new 'session-titles' v1
    // marker: adopt topic-bearing host titles, repair neutral hosts from the
    // mirror, cold ids into pending), then reconcile named/deferred rows. Both
    // halves are detached and best-effort: a naming failure never blocks load.
    // Every host write is deferred by the gate; cold sessions are never resumed.
    void startupSessionTitles(titleDeps).catch((error) => {
      logger.warn('supermemory: session-title startup pass failed: ' + String(error).slice(0, 200))
    })
    // R23: one-time memory re-layout into the R22 collection model. Marker-
    // guarded (meta row `organize-<digest>`), only targets this plugin
    // repo's workspace, and every destructive step is SHA-guarded against
    // bodies edited after the plan was authored. It runs HERE, through the
    // live domain, because the JSON backend's `single` layout rewrites the
    // whole unit on every write — an offline edit behind a running host would
    // be lost. `/memory-organize` previews/applies it manually.
    void applyMemoryOrganize(store, workspaceKeyOf(PLUGIN_REPO_ROOT), { logger }).catch((error) => {
      logger.warn('supermemory: memory organize failed: ' + String(error).slice(0, 200))
    })
    // D: a dispatch that died before it could relay (crash/reload between settle and
    // deliver) is backfilled here; open dispatches wait for the periodic sweep.
    void settleInterruptedDispatches(
      { ctx, store, config: { enabled: config.observe.enabled, maxTokensPolicy: config.observe.maxTokensPolicy, interruptAfterMs: config.observe.interruptAfterMs }, logger },
      { timeoutMs: 0, terminalOnly: true, reason: '启动对账补发历史中断' },
    ).catch(() => { /* startup backfill is best-effort */ })
  }

  // D5 + E: idle branch sweep. 只摘除插件侧 handle——分支会话保留、可续接
  // （acquireBranch 的 live→resume 与 memory_resume 都依赖它），绝不调用
  // handle.dispose()；同一轮里做投递自愈、中断巡检与中断清单主动触达。
  if (store) {
    const releaseStore = store
    const observeConfig = { enabled: config.observe.enabled, maxTokensPolicy: config.observe.maxTokensPolicy, interruptAfterMs: config.observe.interruptAfterMs }
    // E: 每个 hub 的中断清单通知签名去重（清单变化才再通知，不刷屏）。
    const noticeState: NotifyState = { signatures: new Map() }
    const timer = setInterval(() => {
      try {
        // Self-healing delivery: re-send relays that were stranded while the hub
        // was offline (startup reconciliation alone is not a retry loop).
        void flushObserve({ ctx, store: releaseStore, config: observeConfig, logger })
          .catch(() => { /* flush is best-effort */ })
        // D: a branch that died (stop/crash/reload) never emits turn/end, so the
        // timeout sweep is the only thing that turns silence into a relay.
        void settleInterruptedDispatches({ ctx, store: releaseStore, config: observeConfig, logger }, { timeoutMs: config.observe.interruptAfterMs })
          .catch(() => { /* interrupt sweep is best-effort */ })
        // E: preserve branch sessions — release the plugin-side handle only.
        detachIdleBranches(releaseStore, Date.now(), config.dispatch.idleReleaseMs, logger)
        // E: 巡检后把（新的）中断清单推给 hub；签名去重，hub 不在线则 outbox 自愈重投。
        void notifyInterruptedDispatches({ ctx, store: releaseStore, config: observeConfig, logger }, { state: noticeState })
          .catch(() => { /* interrupted notice is best-effort */ })
      } catch { /* sweep is best-effort */ }
    }, 300000)
    ctx.effect(() => () => clearInterval(timer), 'supermemory: release-sweep')

    // E: 恢复后主动检查被中断任务（需求：用户决定续跑）。等启动对账三路径跑完
    // （约 10s）再出清单，否则刚被对账判死的派发还没进台账；hub 不在线时由上面
    // 的巡检补投（outbox pending + flushObserve 自愈）。
    const noticeTimer = setTimeout(() => {
      void notifyInterruptedDispatches({ ctx, store: releaseStore, config: observeConfig, logger }, { state: noticeState })
        .catch(() => { /* startup notice is best-effort */ })
    }, 10000)
    ctx.effect(() => () => clearTimeout(noticeTimer), 'supermemory: resume-notice')

    // E+（分支保留续）：重启后从持久台账重建分支注册表——把所有保留的分支会话
    // 重新 attach 到宿主（ctx.agents.resume），分支会话因此重新出现在 GUI 会话
    // 列表，标题与成员状态同步恢复。语义与 detachIdleBranches 一致：只 attach、
    // 绝不 dispose，也不投递任何消息。错开对账路径 3（5s 后启动），35s 再补一次
    // 接住启动竞态（旧实例刚释放 persistence 句柄）下的恢复失败；重跑幂等。
    const restoreTimers: Array<ReturnType<typeof setTimeout>> = []
    const runBranchRestore = (label: string): void => {
      void restoreBranchSessions({ ctx, store: releaseStore, logger })
        .then((outcome) => {
          if (outcome.resumed.length > 0 || outcome.failed.length > 0 || outcome.live.length > 0) {
            logger.info(renderBranchRestoreSummary(outcome) + '（' + label + '）')
          }
        })
        .catch((error) => {
          logger.warn('supermemory: branch restore failed: ' + String(error).slice(0, 160))
        })
    }
    // One-time, per-workspace recovery of legacy branches that were
    // auto-archived by an earlier build (new branches use native origin='side').
    // Discovers real workspaces from store (topicsets / sessionTitles / hubs)
    // instead of process.cwd(), and marks each migrated workspace in store.meta.
    restoreTimers.push(setTimeout(() => {
      void unarchiveAllKnownLegacyBranches(ctx, releaseStore, logger)
        .catch(() => { /* best-effort */ })
    }, 2000))
    restoreTimers.push(setTimeout(() => runBranchRestore('启动恢复'), 5000))
    restoreTimers.push(setTimeout(() => runBranchRestore('启动补恢复'), 35000))
    ctx.effect(() => () => { for (const timer of restoreTimers) clearTimeout(timer) }, 'supermemory: branch-restore')

    // D: disposing the plugin (reload/disable) kills live branch handles, so the
    // hub must learn about it instead of waiting forever for a turn/end.
    ctx.effect(() => () => {
      void settleInterruptedDispatches(
        { ctx, store: releaseStore, config: observeConfig, logger },
        { timeoutMs: 0, reason: '插件重载/卸载导致分支中断' },
      ).catch(() => { /* dispose settlement is best-effort */ })
    }, 'supermemory: settle-on-dispose')
  }

  logger.info(`supermemory: active (store=${store ? 'open' : 'degraded'})`)
}
