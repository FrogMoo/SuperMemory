/**
 * R63 (Q07-Q09): the MODEL seam of conditional rerank.
 *
 * The rule layer (retrieval-plan.ts) decides WHEN rerank may run and WHAT the
 * model is allowed to see; this module only connects that request to the
 * repository's existing JSON-call adapter (llm-json.ts, the same seam used by
 * collection decisions and atomic splitting). Nothing here changes ranking by
 * itself: the answer is validated (whitelist / integer 0-3) and applied by the
 * planner, and a NEW branch is never created by a model verdict.
 *
 * Privacy (Q09=D5): the request is built by retrieval-plan.buildRerankRequest,
 * which sends id + title + tags + collection and only includes the 200-char body
 * when the caller explicitly set sendBody. This module forwards that object
 * verbatim — it never adds fields, never sends a full memory.
 *
 * Safety: rerank is DISABLED by default and runs in SHADOW by default
 * (DEFAULT_RERANK_POLICY), so wiring this runner does not put a model call on
 * every turn. No model / no ctx -> the factory returns undefined and the plan
 * reports 'unavailable' instead of falling back to noisy injection.
 * @module supermemory/rerank-model
 */
import type { Context } from '@deepseek-ai/cordis'
import { askLlmJson, type LlmJsonLogger } from './llm-json.ts'
import type { RerankRequest, RerankRunner } from './retrieval-plan.ts'

/** One rerank answer, validated by retrieval-plan.parseRerankAnswer. */
export const RERANK_SYSTEM_PROMPT = [
  '你是记忆检索的相关性评审。只输出一个 JSON 对象，不要代码围栏、不要解释。',
  '格式：{"scores":[{"id":"候选 id","relevance":0,"reason":"一句理由（≤40字）"}]}',
  '规则：',
  '- id 必须来自给定候选，不能编造；',
  '- relevance 是 0–3 的整数：0=与查询无关，1=弱相关，2=相关，3=直接命中；',
  '- 只评估给定候选，不要新增候选、不要输出候选之外的内容。',
].join('\n')

/**
 * The user half of the prompt: ONLY the whitelisted fields of the request.
 * Exported for the smoke tests (privacy guard: no body unless sendBody).
 */
export function buildRerankUserPrompt(request: RerankRequest): string {
  const lines: string[] = ['查询：' + String(request.query ?? '').slice(0, 200), '候选：']
  for (const item of request.items.slice(0, 16)) {
    const parts = ['id=' + item.id, '标题=' + String(item.title ?? '')]
    if (item.tags.length > 0) parts.push('标签=' + item.tags.join('、'))
    if (item.collection) parts.push('集合=' + item.collection)
    if (item.body) parts.push('正文摘要=' + String(item.body).slice(0, 200))
    lines.push('- ' + parts.join(' ｜'))
  }
  return lines.join('\n')
}

export interface RerankModelDeps {
  /** Host context; without it there is no model and the factory returns undefined. */
  ctx?: Context
  logger?: LlmJsonLogger
  /** The acting session, so the hub model is preferred (see llm-json.ts). */
  sessionId?: string
  /** Hard deadline for one call (the planner also applies its own timeout). */
  timeoutMs?: number
  /** Completion cap for the answer (bounded per request). */
  maxTokens?: number
}

/**
 * Build the model-backed runner for conditional rerank.
 *
 * Returns undefined when no context is available: the planner then records
 * 'unavailable' and keeps the L1 rule order — it never fabricates verdicts and
 * never falls back to injecting weak candidates. This factory does NOT enable
 * rerank; the policy (default enabled=false, shadow=true) stays authoritative.
 */
export function createModelRerankRunner(deps: RerankModelDeps = {}): RerankRunner | undefined {
  if (!deps.ctx) return undefined
  const ctx = deps.ctx
  return async (request: RerankRequest): Promise<unknown> => {
    if (!request || !Array.isArray(request.items) || request.items.length === 0) return undefined
    const answer = await askLlmJson(
      {
        ctx,
        ...(deps.logger ? { logger: deps.logger } : {}),
        ...(deps.sessionId ? { sessionId: deps.sessionId } : {}),
      },
      {
        system: RERANK_SYSTEM_PROMPT,
        user: buildRerankUserPrompt(request),
        maxTokens: Math.max(120, Math.min(1200, Number(deps.maxTokens) || 500)),
        ...(deps.timeoutMs && deps.timeoutMs > 0 ? { timeoutMs: deps.timeoutMs } : {}),
      },
    )
    return answer
  }
}
