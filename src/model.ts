/**
 * Model management (§1.4): topic-set default models chosen at creation time
 * from a RUNTIME enumeration (`ctx.llm.listProviders()` + `listModels()`),
 * with the hub model, free input, and an empty-catalog fallback; per-set and
 * per-branch overrides through `agent.model.select()`.
 * @module supermemory/model
 */
import type { Context } from '@deepseek-ai/cordis'
import type { TopicSet } from './schema.ts'
import type { Store } from './store.ts'
import { setTopicSetModel, updateMember } from './topicsets.ts'

export interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface ModelDeps {
  ctx: Context
  store: Store
  logger: { warn: (msg: string) => void; info: (msg: string) => void }
}

interface LlmRuntimeLike {
  listProviders(): Array<{ id: string; name: string }>
  listModels(provider: string): Promise<Array<{ provider: string; id: string; name: string }>>
  /**
   * R61: exact-route metadata (host LlmRuntime.resolveModelInfo). Optional so an
   * older host degrades to "unknown", never to a fabricated effort list.
   */
  resolveModelInfo?(provider: string, model: string, signal?: AbortSignal): Promise<unknown>
}

/** One adapter-owned reasoning effort. */
export interface ReasoningEffortInfo {
  id: string
  name: string
  description?: string
}

/** Selectable reasoning efforts of one exact provider/model route. */
export interface ModelReasoningInfo {
  efforts: ReasoningEffortInfo[]
  defaultEffort?: string
}

/** The host LLM runtime, or undefined when the service is absent. */
function llmRuntime(ctx: Context): LlmRuntimeLike | undefined {
  try {
    return (ctx as unknown as { get?(name: string): unknown }).get?.('llm') as LlmRuntimeLike | undefined
  } catch {
    return undefined
  }
}

/**
 * R61: ask the host for the reasoning efforts of one exact model route.
 *
 * `undefined` means "metadata unavailable" (older host / adapter without the
 * seam). An EMPTY efforts array is a real answer: the model exposes no selectable
 * effort, so a non-empty override must be rejected rather than faked.
 */
export async function resolveModelReasoning(ctx: Context, provider: string, model: string): Promise<ModelReasoningInfo | undefined> {
  const llm = llmRuntime(ctx)
  if (!llm || typeof llm.resolveModelInfo !== 'function') return undefined
  if (!provider || !model) return undefined
  try {
    const info = await llm.resolveModelInfo(provider, model)
    const reasoning = (info as { reasoning?: { efforts?: unknown[]; defaultEffort?: unknown } } | undefined)?.reasoning
    if (!reasoning) return { efforts: [] }
    const efforts: ReasoningEffortInfo[] = []
    for (const raw of reasoning.efforts ?? []) {
      if (!raw || typeof raw !== 'object') continue
      const row = raw as { id?: unknown; name?: unknown; description?: unknown }
      const id = String(row.id ?? '').trim()
      if (!id) continue
      efforts.push({
        id,
        name: String(row.name ?? id),
        ...(typeof row.description === 'string' && row.description ? { description: row.description } : {}),
      })
    }
    return {
      efforts,
      ...(typeof reasoning.defaultEffort === 'string' && reasoning.defaultEffort ? { defaultEffort: reasoning.defaultEffort } : {}),
    }
  } catch {
    return undefined
  }
}

/** Validation outcome of one explicit reasoning effort. */
export type ReasoningValidation =
  | { ok: true; info?: ModelReasoningInfo }
  | { ok: false; message: string; allowed: string[] }

/**
 * Reject an effort the exact route does not expose. Empty effort always passes
 * (it means "the model's own default"). Unknown metadata also passes: the plugin
 * must not claim a model list it could not read, and the request itself remains
 * the final authority.
 */
export async function validateReasoningEffort(ctx: Context, selection: ModelSelection): Promise<ReasoningValidation> {
  const effort = String(selection.reasoningEffort ?? '').trim()
  if (!effort) return { ok: true }
  const info = await resolveModelReasoning(ctx, selection.provider, selection.model)
  if (!info) return { ok: true }
  const allowed = info.efforts.map((row) => row.id)
  if (allowed.length === 0) {
    return {
      ok: false,
      allowed,
      message: '模型 ' + selection.provider + '/' + selection.model + ' 未暴露可选择的思考强度；请留空使用模型默认强度。',
    }
  }
  if (!allowed.includes(effort)) {
    return {
      ok: false,
      allowed,
      message: '模型 ' + selection.provider + '/' + selection.model + ' 不支持思考强度「' + effort + '」；可用：' + allowed.join(' / ') + '。',
    }
  }
  return { ok: true, info }
}

/** The hub agent's current selection, when readable. */
export function hubSelection(agent: unknown): ModelSelection | undefined {
  const current = (agent as { model?: { current?: () => ModelSelection | undefined } })?.model?.current?.()
  if (current?.provider && current?.model) return { provider: current.provider, model: current.model, ...(current.reasoningEffort ? { reasoningEffort: current.reasoningEffort } : {}) }
  return undefined
}

/** Runtime enumeration of provider/model options for the question UI. */
export async function enumerateModels(ctx: Context): Promise<{ providers: Array<{ id: string; name: string }>; models: Array<{ provider: string; id: string; name: string }> }> {
  // ctx.get (never the ctx.llm property): the cordis proxy getter throws
  // "cannot get property without inject" for a service this plugin does not
  // declare, and 'llm' is not in src/index.ts's inject list — the property
  // read used to throw inside every caller's try/catch and degrade to an
  // empty catalog. ctx.get has no inject requirement.
  let llm: LlmRuntimeLike | undefined
  try {
    llm = (ctx as unknown as { get?(name: string): unknown }).get?.('llm') as LlmRuntimeLike | undefined
  } catch {
    llm = undefined
  }
  if (!llm) return { providers: [], models: [] }
  const providers = llm.listProviders()
  const models: Array<{ provider: string; id: string; name: string }> = []
  for (const provider of providers) {
    try {
      const list = await llm.listModels(provider.id)
      for (const m of list) models.push({ provider: m.provider || provider.id, id: m.id, name: m.name || m.id })
    } catch { /* an adapter without a catalog is legal; keep the others */ }
  }
  return { providers, models }
}

/**
 * Ask for a topic-set default model. Falls back to the hub model when the
 * question channel is unavailable (headless / no client).
 */
export async function askDefaultModel(deps: ModelDeps, agent: unknown): Promise<TopicSet['defaultModel'] | undefined> {
  const { ctx, logger } = deps
  const hub = hubSelection(agent)
  try {
    const { models } = await enumerateModels(ctx)
    const options = [
      ...(hub ? [{ label: '跟随中枢模型', description: `${hub.provider}/${hub.model}` }] : []),
      ...models.slice(0, 12).map((m) => ({ label: `${m.provider}/${m.id}`, description: m.name })),
    ]
    if (options.length === 0) {
      // empty catalog fallback: free input only
      const answer = await ctx.userQuestions.ask({
        questions: [{
          id: 'supermemory-model',
          header: '默认模型',
          question: '该话题集使用哪个默认模型？当前没有可用目录，请直接输入 provider 与 model（如 step step-5-preview）。',
        }],
        ...(agent ? { agent: agent as never } : {}),
      })
      return parseFreeInput(answer?.answers?.[0]?.custom ?? answer?.answers?.[0]?.selected?.[0])
    }
    const answer = await ctx.userQuestions.ask({
      questions: [{
        id: 'supermemory-model',
        header: '默认模型',
        question: '该话题集使用哪个默认模型？',
        options,
      }],
      ...(agent ? { agent: agent as never } : {}),
    })
    const selected = answer?.answers?.[0]?.selected?.[0] ?? ''
    const custom = answer?.answers?.[0]?.custom
    if (selected === '跟随中枢模型' && hub) return { ...hub }
    const fromSelected = selected.includes('/') ? selected.split('/', 2) : undefined
    if (fromSelected) return { provider: fromSelected[0], model: fromSelected[1] }
    return parseFreeInput(custom) ?? (hub ? { ...hub } : undefined)
  } catch (error) {
    logger.warn(`supermemory: default-model question unavailable: ${String(error).slice(0, 160)}`)
    return hub ? { ...hub } : undefined
  }
}

function parseFreeInput(raw: string | undefined): ModelSelection | undefined {
  if (!raw) return undefined
  const parts = raw.trim().split(/[\s,，/]+/).filter(Boolean)
  if (parts.length >= 2) return { provider: parts[0], model: parts[1] }
  return undefined
}

/** The topic set that lists one session as a branch (undefined when none). */
function findMemberTopicSet(store: Store, sessionId: string): string | undefined {
  for (const [topicSetId, record] of store.topicsets.entries()) {
    if (record.members.some((member) => member.sessionId === sessionId)) return topicSetId
  }
  return undefined
}

/** Apply a model selection to a live agent and/or persist it as an override. */
export async function applyModelSelection(
  deps: ModelDeps,
  target: { topicSetId?: string; branchSessionId?: string },
  selection: ModelSelection,
): Promise<{ applied: string; live: boolean; error?: string }> {
  const { ctx, store, logger } = deps
  // R61: never persist/apply an effort this exact route does not expose. The
  // UI also validates, but the tool path must not depend on the UI.
  const validated = await validateReasoningEffort(ctx, selection)
  if (!validated.ok) return { applied: '', live: false, error: validated.message }
  let live = false
  if (target.branchSessionId) {
    const agent = ctx.agents.get(target.branchSessionId as never)
    const owner = (target.topicSetId && store.topicsets.get(target.topicSetId) ? target.topicSetId : undefined)
      ?? findMemberTopicSet(store, target.branchSessionId)
    // A branch that exists neither live nor as a persisted member cannot record
    // anything: reporting "applied" made /memory model and memory_set_model lie.
    if (!agent && !owner) return { applied: '', live: false }
    if (agent) {
      agent.model.select(selection as never)
      live = true
    }
    if (owner) {
      await updateMember(store, owner, target.branchSessionId, { model: `${selection.provider}/${selection.model}`, modelOverridden: true })
      // R61: keep the effort beside the route; '' clears a previous override.
      await updateMember(store, owner, target.branchSessionId, { reasoningEffort: selection.reasoningEffort ?? '' })
    }
    return { applied: target.branchSessionId, live }
  }
  if (target.topicSetId) {
    if (!store.topicsets.get(target.topicSetId)) return { applied: '', live: false }
    await setTopicSetModel(store, target.topicSetId, { ...selection })
    const topicSet = store.topicsets.get(target.topicSetId)
    for (const member of topicSet?.members ?? []) {
      if (member.modelOverridden) continue
      const agent = ctx.agents.get(member.sessionId as never)
      if (agent) { agent.model.select(selection as never); live = true }
      await updateMember(store, target.topicSetId, member.sessionId, { model: `${selection.provider}/${selection.model}` })
      // R61: the set-default members carry the effort too (a resumed branch
      // follows the member row, not the set).
      await updateMember(store, target.topicSetId, member.sessionId, { reasoningEffort: selection.reasoningEffort ?? '' })
    }
    return { applied: target.topicSetId, live }
  }
  logger.warn('supermemory: applyModelSelection without target')
  return { applied: '', live }
}
