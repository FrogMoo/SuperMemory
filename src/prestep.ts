/**
 * Per-step context injection: the opening recall card and the in-request repeat
 * cards, on the layered retrieval plan (R63).
 *
 * Waterfall etiquette: always call next() and pass the FULL downstream decision
 * through (including startsRequestSeries), only appending messages.
 * A batch that carries a user-source message opens a new request (opening
 * recall + fresh request state); every other step is a tool continuation and
 * goes to the repeat path.
 *
 * P0 (R63): topic sets are ALWAYS filtered by workspaceKey — the old call
 * passed every workspace's topic sets into the hint matcher (R8 leak).
 * @module supermemory/prestep
 */
import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { UserMessage, createUserMessage as CreateUserMessage } from '@deepseek-ai/dsh-llm'
import { loadHostModule } from './host.ts'
import {
  buildRetrievalQuery,
  canInjectCard,
  commitCard,
  commitScan,
  freshItems,
  recallScoped,
  remainingChars,
  renderRepeatCard,
  triggerOf,
  type RepeatConfig,
  type Tracker,
} from './inrequest.ts'
import { charCount, clipAtBoundary } from './clip.ts'
import { matchTopicSets, renderRecallCard, type RecallOptions } from './recall.ts'
import { listTopicSets } from './topicsets.ts'
import {
  allocateSharedBudget, createRerankCache,
  planRecall, renderDiagnosticLine, shadowCompare,
  type RerankPolicy, type RetrievalProfile, type RerankCache,
} from './retrieval-plan.ts'
import { createModelRerankRunner } from './rerank-model.ts'
import { capabilityIndexRelevance, sortCapabilityIndexRows } from './capability.ts'
import './services.ts'
import type { Store } from './store.ts'
import { workspaceKeyOf } from './store.ts'
import { isHubSession, listHubBranches, listTopicSetBranches, renderHubBranchesCard } from './hub-branches.ts'
import { capabilityRows, renderCapabilityIndex } from './capability.ts'
import { resolveRole } from './role.ts'
import { injectionSource } from './source.ts'
import { estimateTokens } from './retrieval-vocab.ts'

export interface PreStepConfig {
  enabled: boolean
  maxItems: number
  minScore: number
  halfLifeDays: number
  maxChars: number
  injectStyle: 'gentle' | 'plain'
  /** R63: legacy is the rollback path; balanced/strict use the layered plan. */
  profile: RetrievalProfile
  /** When legacy is active, compute balanced alongside and only log the diff. */
  shadow: boolean
  /** Conditional rerank; disabled + shadow by default (no per-turn model call). */
  rerankPolicy: RerankPolicy
  /** R52: compact capability index (hub/branch sessions only). */
  capabilityIndex: {
    enabled: boolean
    maxItems: number
    maxChars: number
  }
  repeat: RepeatConfig
  tracker: Tracker
}

/** Plain text of one message's content blocks. */
function textOf(message: UserMessage): string {
  return (message.content ?? [])
    .map((block) => (block.type === 'text' ? String(block.text ?? '') : ''))
    .filter(Boolean)
    .join('\n')
}

/** Options shared by the opening recall and every repeat recall (legacy path). */
function recallOptions(config: PreStepConfig): RecallOptions {
  return { limit: config.maxItems, minScore: config.minScore, halfLifeDays: config.halfLifeDays, now: Date.now() }
}

/**
 * R47: the re-fetch clue carried by every omission note. The user's own words
 * are the best memory_recall query, so the note quotes a short, cleaned slice.
 */
function clipQueryHint(userText: string): string {
  const clean = String(userText ?? '').replace(/\s+/g, ' ').trim()
  const clipped = clipAtBoundary(clean, 24) || clean.slice(0, 24)
  return '「' + clipped + '」'
}

function relevance01(value: number): number {
  if (!(value > 0)) return 0
  return value / (value + 10)
}

/** Budget-aware card assembly for the balanced/strict path (shared budget). */
function pickBudgets(input: {
  /** One shared TOKEN budget (Q11); the renderer's char caps are derived from it. */
  totalTokens: number
  memoryDemand: number
  branchDemand: number
  capabilityDemand: number
  memoryRelevance: number
  capabilityRelevance: number
}): { memory: number; branch: number; capability: number } {
  const allocations = allocateSharedBudget(input.totalTokens, [
    { key: 'memory', demand: input.memoryDemand, relevance: input.memoryRelevance },
    { key: 'branch', demand: input.branchDemand, relevance: 0.25 },
    { key: 'capability', demand: input.capabilityDemand, relevance: input.capabilityRelevance },
  ])
  return {
    memory: allocations.get('memory') ?? 0,
    branch: allocations.get('branch') ?? 0,
    capability: allocations.get('capability') ?? 0,
  }
}

/** Attach the recall-injecting pre-step listener. Returns the effect disposer. */
export function attachPreStep(
  ctx: Context,
  store: Store | undefined,
  config: PreStepConfig,
  logger: { warn: (msg: string) => void; info?: (msg: string) => void },
): () => void {
  if (!store || !config.enabled) return () => {}
  const activeStore: Store = store
  // R63 (Q07-Q09): the REAL model seam, wired but inert by default. The factory
  // is only consulted when the policy enables rerank (default false), and a
  // wrapper with shadow=true only records the proposed order. No model call is
  // made on turns where rerank is off/unavailable — the rule layer stays the
  // deterministic floor. The cache is per-plugin and never stores bodies.
  const rerankCache: RerankCache | undefined = config.rerankPolicy.enabled ? createRerankCache() : undefined
  let createMessage: typeof CreateUserMessage | undefined
  const ensureFactory = async () => {
    if (!createMessage) {
      const llm = await loadHostModule('@deepseek-ai/dsh-llm')
      createMessage = llm.createUserMessage as typeof CreateUserMessage
    }
    return createMessage
  }
  const build = async (text: string, kind: 'memory' | 'memoryRepeat') => {
    const factory = await ensureFactory()
    return factory({ content: [{ type: 'text', text }], source: injectionSource(kind, { form: 'recall' }) })
  }
  const buildNotice = async (text: string, kind: 'branch' | 'capability') => {
    const factory = await ensureFactory()
    return factory({ content: [{ type: 'text', text }], source: injectionSource(kind) })
  }
  /**
   * R63: the rerank runner for THIS session. undefined when rerank is disabled
   * (default) or the host exposes no model — in both cases planRecall records
   * 'unavailable' and keeps the L1 order instead of inventing scores.
   */
  const rerankRunnerFor = (sessionId: string) => config.rerankPolicy.enabled
    ? createModelRerankRunner({
        ctx,
        logger,
        ...(sessionId ? { sessionId } : {}),
        timeoutMs: config.rerankPolicy.timeoutMs,
      })
    : undefined

  return ctx.on('agent/pre-step', async (payload, next) => {
    let decision: PreStepDecision
    try {
      decision = await next()
    } catch (error) {
      logger.warn('supermemory: pre-step next() failed: ' + String(error))
      throw error
    }
    if (decision.kind !== 'enter') return decision
    const agent = payload.agent as unknown as { id?: string; session?: { header?: { cwd?: string } } }
    const sessionId = String(agent?.id ?? '')
    const workspaceKey = workspaceKeyOf(agent?.session?.header?.cwd)
    const turn = Number(payload.turn) || 0
    const step = Number(payload.step) || 0
    try {
      const messages = decision.messages ?? []
      const userText = messages
        .filter((message) => message.source?.kind === 'user')
        .map(textOf)
        .filter(Boolean)
        .join('\n')
        .slice(0, 2000)
      if (userText) {
        const state = config.tracker.begin(sessionId, turn, step, userText)
        const rerankRunner = rerankRunnerFor(sessionId)
        // P0-1: only THIS workspace's topic sets may enter the hint. The old
        // matcher was handed every workspace's table (R8 cross-workspace leak).
        const topicSets = matchTopicSets(listTopicSets(activeStore, workspaceKey), userText, 3)
        const recallHint = '复取：memory_recall ' + clipQueryHint(userText)
        const recentIds = [...state.injectedHistory.keys()]

        // Shadow: compute balanced for observation while injecting legacy.
        if (config.profile === 'legacy' && config.shadow) {
          try {
            const comparison = await shadowCompare(activeStore, workspaceKey, userText, {
              scenario: 'prestep',
              limit: config.maxItems,
              halfLifeDays: config.halfLifeDays,
              now: Date.now(),
              recentIds,
              rerankPolicy: config.rerankPolicy,
            })
            logger.info?.('supermemory: recall shadow ' + renderDiagnosticLine(comparison.balanced.diagnostics))
          } catch (error) {
            logger.warn('supermemory: recall shadow skipped: ' + String(error).slice(0, 160))
          }
        }

        // ---- capability / branch candidates are gathered before the memory
        // card so the balanced path can share ONE budget across the three cards.
        let branchesCard = ''
        let branchRows: ReturnType<typeof listHubBranches> = []
        let branchSections: Array<{ title: string; rows: ReturnType<typeof listTopicSetBranches> }> = []
        if (isHubSession(activeStore, agent)) {
          try {
            branchSections = topicSets
              .slice(0, 2)
              .map((set) => ({ title: set.title, rows: listTopicSetBranches(activeStore, set.id, 4) }))
              .filter((section) => section.rows.length > 0)
            branchRows = listHubBranches(activeStore, sessionId)
            branchesCard = renderHubBranchesCard(branchRows, { now: Date.now(), ...(branchSections.length > 0 ? { topicSets: branchSections } : {}) })
          } catch (error) {
            logger.warn('supermemory: hub branch card skipped: ' + String(error).slice(0, 160))
          }
        }
        let capabilityCard = ''
        let capabilityRowsForCard: Array<{ name: string; title: string; description: string; scope?: string; whenToUse?: string; entry?: string; runnable?: boolean; entryDraft?: string; entryVerified?: boolean; enabled?: boolean; kind?: string; status?: string; loadCount?: number; runCount?: number; lastUsedAt?: number }> = []
        let capabilityRelevance = 0
        if (config.capabilityIndex.enabled) {
          try {
            const role = resolveRole(activeStore, agent)
            if (role.role === 'hub' || role.role === 'branch') {
              const rows = workspaceKey ? capabilityRows(activeStore, workspaceKey) : []
              capabilityRowsForCard = rows.map((entry) => ({
                name: entry.record.name,
                title: entry.record.title,
                description: entry.record.description,
                ...(entry.record.scope ? { scope: entry.record.scope } : {}),
                ...(entry.record.scope ? { whenToUse: '在 ' + entry.record.scope + ' 内遇到「' + entry.record.title + '」类任务时加载。' } : {}),
                entry: entry.record.entry,
                runnable: entry.record.runnable,
                entryDraft: entry.record.entryDraft,
                entryVerified: entry.record.entryVerified,
                enabled: entry.record.enabled,
                kind: entry.record.kind,
                status: entry.row.status,
                loadCount: entry.record.loadCount,
                runCount: entry.record.runCount,
                ...(entry.record.lastUsedAt !== undefined ? { lastUsedAt: entry.record.lastUsedAt } : {}),
              }))
              capabilityRowsForCard = sortCapabilityIndexRows(capabilityRowsForCard, userText)
              capabilityRelevance = Math.min(1, (capabilityRowsForCard[0] ? capabilityIndexRelevance(capabilityRowsForCard[0], userText) : 0) / 12)
            }
          } catch (error) {
            logger.warn('supermemory: capability index card skipped: ' + String(error).slice(0, 160))
          }
        }
        const renderCapability = (budget: number): string => capabilityRowsForCard.length === 0 ? '' : renderCapabilityIndex(capabilityRowsForCard, {
          maxItems: config.capabilityIndex.maxItems,
          budget,
          query: userText,
        }).text
        const capabilityFull = renderCapability(Math.max(config.capabilityIndex.maxChars, config.maxChars))

        // ---- memory cards
        let card = ''
        let injectedItems: Array<{ memoryId: string; title: string; text: string; score: number; createdAt: number; keywords: string[] }> = []
        if (config.profile === 'legacy') {
          const items = recallScoped(activeStore, workspaceKey, userText, recallOptions(config))
          injectedItems = items
          // Legacy rollback: exactly the old render call (kept for source/DOM parity).
          card = renderRecallCard(items, config.injectStyle, topicSets, { budget: config.maxChars, hint: recallHint })
        } else {
          const plan = await planRecall(activeStore, workspaceKey, userText, {
            profile: config.profile,
            scenario: 'prestep',
            limit: config.maxItems,
            halfLifeDays: config.halfLifeDays,
            now: Date.now(),
            recentIds,
            rerankPolicy: config.rerankPolicy,
            ...(rerankRunner ? { rerankRunner } : {}),
            ...(rerankRunner && rerankCache ? { rerankCache } : {}),
          })
          logger.info?.('supermemory: recall diag ' + renderDiagnosticLine(plan.diagnostics))
          injectedItems = plan.items
          const memoryFull = plan.items.length > 0 ? renderRecallCard(plan.items, config.injectStyle, topicSets) : ''
          const budgets = pickBudgets({
            // Token estimates are the single budget unit. CJK ≈ 1 token/char,
            // so using the token budget as the renderer's char cap is
            // conservative (Latin text gets slightly less room, never more).
            totalTokens: config.maxChars,
            memoryDemand: estimateTokens(memoryFull),
            branchDemand: estimateTokens(branchesCard),
            capabilityDemand: estimateTokens(capabilityFull),
            memoryRelevance: plan.items[0] ? relevance01(plan.items[0].score) : 0,
            capabilityRelevance,
          })
          // budget:0 means "unbounded" to the renderer — never pass it by accident.
          if (memoryFull && budgets.memory >= 160) {
            card = renderRecallCard(plan.items, config.injectStyle, topicSets, { budget: budgets.memory, hint: recallHint })
          }
          if (!card && plan.items.length > 0) {
            // The memory allocation was too small to render a meaningful card;
            // do not fall back to noise, just leave the card out.
            logger.info?.('supermemory: recall card skipped (budget) ' + renderDiagnosticLine(plan.diagnostics))
          }
          // Branch card shares the budget: shrink rows (never hard-slice text).
          if (branchesCard) {
            if (budgets.branch < 120) branchesCard = ''
            else if (charCount(branchesCard) > budgets.branch) {
              const maxItems = Math.max(1, Math.min(8, Math.floor(budgets.branch / 110)))
              branchesCard = renderHubBranchesCard(branchRows, { now: Date.now(), maxItems, ...(branchSections.length > 0 ? { topicSets: branchSections } : {}) })
              if (charCount(branchesCard) > budgets.branch) branchesCard = ''
            }
          }
          // Capability gets its shared allocation plus any memory allocation it
          // did not use (memory is still preferred: it was allocated first).
          let capabilityBudget = budgets.capability
          // If the memory card could not be rendered, its allocation is reused
          // rather than silently burning budget.
          if (!card) capabilityBudget += budgets.memory
          capabilityCard = capabilityBudget >= 160 ? renderCapability(capabilityBudget) : ''
          // Q06/Q10: a generic/short/empty request must not trigger ANY automatic
          // card (memory, branch or capability). Explicit memory_recall is
          // scenario='tool' and unaffected.
          if (plan.decision.abstained && plan.decision.reason.startsWith('query-')) {
            branchesCard = ''
            capabilityCard = ''
          }
        }
        // Legacy path keeps its old independent capability budget (rollback).
        if (config.profile === 'legacy') {
          capabilityCard = capabilityRowsForCard.length > 0
            ? renderCapabilityIndex(capabilityRowsForCard, {
                maxItems: config.capabilityIndex.maxItems,
                budget: Math.min(config.capabilityIndex.maxChars, config.maxChars),
                query: userText,
              }).text
            : ''
        }
        if (!card && !branchesCard && !capabilityCard) return decision
        const appended = []
        if (card) {
          const message = await build(card, 'memory')
          commitCard(state, step, injectedItems, charCount(card))
          appended.push(message)
        }
        if (branchesCard) appended.push(await buildNotice(branchesCard, 'branch'))
        if (capabilityCard) appended.push(await buildNotice(capabilityCard, 'capability'))
        const totalChars = charCount(card) + charCount(branchesCard) + charCount(capabilityCard)
        logger.info?.('supermemory: prestep cards chars=' + totalChars + ' tokens≈' + estimateTokens(card + branchesCard + capabilityCard))
        return { ...decision, messages: [...messages, ...appended] }
      }
      // Tool continuation: requirement A repeat path.
      if (!config.repeat.enabled) return decision
      const state = config.tracker.ensure(sessionId, turn, step)
      if (!canInjectCard(state, config.repeat)) return decision
      const reason = triggerOf(state, step, config.repeat)
      if (!reason) return decision
      if (config.profile === 'legacy') {
        const query = buildRetrievalQuery(state).intent
        if (!query) { commitScan(state, step); return decision }
        const items = freshItems(recallScoped(activeStore, workspaceKey, query, recallOptions(config)), state, config.repeat)
        // R47/R50: budget-aware repeat card; kept verbatim for legacy rollback.
        const text = renderRepeatCard(items, config.injectStyle, '', {
          budget: Math.min(config.maxChars, remainingChars(state, config.repeat)),
          hint: '复取：memory_recall ' + clipQueryHint(query),
        })
        if (!text || items.length === 0) { commitScan(state, step); return decision }
        const message = await build(text, 'memoryRepeat')
        commitCard(state, step, items, charCount(text))
        return { ...decision, messages: [...messages, message] }
      }
      const retrievalQuery = buildRetrievalQuery(state)
      if (!retrievalQuery.intent && !retrievalQuery.evidence) { commitScan(state, step); return decision }
      const repeatRerankRunner = rerankRunnerFor(sessionId)
      const budget = Math.min(config.maxChars, remainingChars(state, config.repeat))
      const plan = await planRecall(activeStore, workspaceKey, retrievalQuery.intent, {
        profile: config.profile,
        scenario: 'prestep',
        limit: config.maxItems,
        halfLifeDays: config.halfLifeDays,
        now: Date.now(),
        budgetTokens: budget,
        excludeIds: state.injectedIds,
        recentIds: [...state.injectedHistory.keys()],
        evidence: retrievalQuery.evidence,
        evidenceWeight: 0.35,
        rerankPolicy: config.rerankPolicy,
        ...(repeatRerankRunner ? { rerankRunner: repeatRerankRunner } : {}),
        ...(repeatRerankRunner && rerankCache ? { rerankCache } : {}),
      })
      logger.info?.('supermemory: recall repeat diag ' + renderDiagnosticLine(plan.diagnostics))
      const items = plan.items
      const repeatBudget = Math.min(config.maxChars, remainingChars(state, config.repeat))
      if (repeatBudget <= 0) { commitScan(state, step); return decision }
      const text = renderRepeatCard(items, config.injectStyle, '', {
        budget: repeatBudget,
        hint: '复取：memory_recall ' + clipQueryHint(retrievalQuery.intent || retrievalQuery.evidence),
      })
      if (!text || items.length === 0) { commitScan(state, step); return decision }
      const message = await build(text, 'memoryRepeat')
      commitCard(state, step, items, charCount(text))
      return { ...decision, messages: [...messages, message] }
    } catch (error) {
      logger.warn('supermemory: recall injection skipped: ' + String(error).slice(0, 200))
      return decision
    }
  })
}
