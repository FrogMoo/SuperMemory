/**
 * R62: lazy, idempotent model repair for PLUGIN-OWNED hub sessions.
 *
 * The bug left sessions whose first turn can never start:
 *   `agent "<id>" has no provider/model: set AgentOptions.provider and
 *     AgentOptions.model or record a model selection`
 * A hub created before this round has no recorded `model/selection` event, and
 * its creation-time options (when it had any) are gone after a restart. The
 * durable fix is the send/resume guard in `model-resolve.ts`; this pass is the
 * one extra chance for the hubs that are LIVE right now, so an already-open
 * session is repaired without the user restarting anything.
 *
 * Safety rules (deliberately narrow):
 *  - only rows of the plugin's OWN hub table (`store.hubs`) — never a session the
 *    plugin did not create or dispatch from;
 *  - only agents that are live in this process (`ctx.agents.get`) — a cold
 *    session is never resumed just to be repaired;
 *  - a session that already reports a selection is untouched (pending/lastUsed
 *    and any explicit user choice are never overwritten);
 *  - `agent.model.select()` is a no-op for a recorded selection, so a second run
 *    changes nothing (idempotent by construction);
 *  - nothing resolvable (no workspace/host default) → no write, no error: the
 *    user gets the actionable refusal from the send path instead;
 *  - bounded: at most `limit` rows per pass, every line logged for audit.
 *
 * The pass NEVER runs offline/bulk: it only touches the live sessions of this
 * process at the moment it runs.
 * @module supermemory/hub-model-repair
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Store } from './store.ts'
import {
  agentCwdOf, describeSelection, ensureAgentModel, readAgentSelection, sourceLabel,
} from './model-resolve.ts'

/** Default cap on hub rows inspected in one pass. */
export const HUB_MODEL_REPAIR_LIMIT = 64

/** What one pass did (the caller logs it; tests assert it). */
export interface HubModelRepairOutcome {
  /** Hub rows inspected this pass. */
  scanned: number
  /** Rows that were LIVE (the only ones that can be repaired). */
  live: number
  /** Sessions that received a durable route in this pass. */
  repaired: number
  /** Live sessions kept/skipped (already had a model or nothing resolvable). */
  skipped: number
  /** Unexpected failures (never fatal: the caller logs them). */
  failed: Array<{ sessionId: string; reason: string }>
  /** Audit lines, one per repaired session. */
  details: string[]
}

/** The agents service's read-only surface used here. */
interface AgentsLike {
  get?(sessionId: string): unknown
}

/**
 * Repair the live, plugin-owned hubs that have no model (idempotent).
 *
 * Returns the audit outcome; never throws. Callers log `details`/"failed".
 */
export function repairPluginHubModels(
  deps: { ctx: Context; store: Store; logger: { info: (msg: string) => void; warn: (msg: string) => void } },
  options: { limit?: number } = {},
): HubModelRepairOutcome {
  const { ctx, store, logger } = deps
  const outcome: HubModelRepairOutcome = { scanned: 0, live: 0, repaired: 0, skipped: 0, failed: [], details: [] }
  const limit = Math.max(1, Math.min(500, Math.floor(Number(options.limit) || HUB_MODEL_REPAIR_LIMIT)))
  let agents: AgentsLike | undefined
  try {
    agents = (ctx as unknown as { get?: (name: string) => unknown }).get?.('agents') as AgentsLike | undefined
  } catch {
    agents = undefined
  }
  if (!agents || typeof agents.get !== 'function') return outcome
  let rows: Array<[string, { workspaceKey?: string }]> = []
  try {
    rows = [...(store.hubs?.entries?.() ?? [])]
  } catch {
    outcome.failed.push({ sessionId: '(table)', reason: 'hub table unreadable' })
    return outcome
  }
  for (const [sessionId, record] of rows) {
    if (outcome.scanned >= limit) break
    outcome.scanned += 1
    let agent: unknown
    try { agent = agents.get(sessionId) } catch { agent = undefined }
    // A cold session is never resumed here: repairing visibility must not start
    // a process just to write one event.
    if (!agent) { outcome.skipped += 1; continue }
    outcome.live += 1
    // Never overwrite a recorded/pending selection (the user's choice).
    if (readAgentSelection(agent)) { outcome.skipped += 1; continue }
    try {
      const ensured = ensureAgentModel(
        { ctx, store },
        {
          agent,
          kind: 'hub',
          ...(record?.workspaceKey ? { workspaceKey: record.workspaceKey } : {}),
          ...(agentCwdOf(agent) ? { cwd: agentCwdOf(agent) } : {}),
        },
      )
      if (!ensured.ok || ensured.action !== 'applied') { outcome.skipped += 1; continue }
      outcome.repaired += 1
      const line = sessionId + ' ← ' + describeSelection(ensured.selection) + '（来源：' + sourceLabel(ensured.source ?? 'none') + '）'
      outcome.details.push(line)
      logger.info('supermemory: model repair ' + line)
    } catch (error) {
      outcome.failed.push({ sessionId, reason: String(error).slice(0, 160) })
      logger.warn('supermemory: model repair failed for ' + sessionId + ': ' + String(error).slice(0, 160))
    }
  }
  return outcome
}
