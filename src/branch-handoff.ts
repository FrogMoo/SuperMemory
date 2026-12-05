/**
 * Bounded handoff summaries for "same topic, different duty" (R63 / Q14).
 *
 * When a NEW branch is created because the topic is related but the duty is not
 * a continuation, the new branch gets a SHORT handoff summary of the previous
 * branch's CONCLUSIONS — never its full log. The plan's rule: transfer
 * conclusions, not process (Q14 A).
 *
 * Sources (in order):
 *  1. the latest episode of the previous branch (its checkpoints/final summary);
 *  2. the durable relay/delivery payload of its latest delivered dispatch;
 *  3. nothing -> an EXPLICIT unknown marker (never fabricated).
 *
 * Everything is bounded (HANDOFF_MAX). A source that produced no text yields
 * the unknown marker. No host call, no model call.
 * @module supermemory/branch-handoff
 */
import type { Episode } from './schema.ts'
import type { Store } from './store.ts'
import { clipMarked } from './clip.ts'

/** Maximum characters of one handoff summary. */
export const HANDOFF_MAX = 600

export type HandoffSource = 'episode' | 'relay' | 'unknown'

/** One bounded handoff summary (also persisted on the dispatch row). */
export interface HandoffSummary {
  text: string
  source: HandoffSource
  branchSessionId: string
  /** The previous branch's latest task (context for the reader). */
  task: string
  episodeId?: string
  truncated: boolean
}

function clipText(text: string, limit: number): { text: string; truncated: boolean } {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (value.length <= limit) return { text: value, truncated: false }
  return { text: clipMarked(value, limit), truncated: true }
}

function latestEpisodeOf(store: Store, branchSessionId: string): { id: string; episode: Episode } | undefined {
  let best: { id: string; episode: Episode } | undefined
  for (const [id, episode] of store.episodes.entries()) {
    if (String(episode.branchSessionId ?? '') !== branchSessionId) continue
    if (!best || Number(episode.timeEnd) >= Number(best.episode.timeEnd)) best = { id, episode }
  }
  return best
}

function latestDeliveredPayloadOf(store: Store, branchSessionId: string): string {
  const dispatchIds = new Set<string>()
  let latestAt = -1
  let latestId = ''
  for (const [id, row] of store.dispatches.entries()) {
    if (String(row.branchSessionId ?? '') !== branchSessionId) continue
    if (row.status !== 'delivered') continue
    const at = Math.max(Number(row.updatedAt) || 0, Number(row.createdAt) || 0)
    if (at > latestAt) {
      latestAt = at
      latestId = id
    }
    dispatchIds.add(id)
  }
  void dispatchIds
  if (!latestId) return ''
  let payload = ''
  for (const [, item] of store.outbox.entries()) {
    if (String(item.dispatchId ?? '') !== latestId) continue
    if (item.status !== 'relayed' && item.status !== 'confirmed' && item.status !== 'pending') continue
    if (String(item.payload ?? '').length > payload.length) payload = String(item.payload)
  }
  return payload
}

/**
 * Bounded context observation of one branch: chars of its latest delivered
 * episode (summary + full result), else its delivered relay payload. 0 means
 * "unknown" — the observation is NEVER a hard gate (Q17).
 */
export function latestDeliveredContextChars(store: Store | undefined, branchSessionId: string): number {
  if (!store || !branchSessionId) return 0
  const episode = latestEpisodeOf(store, branchSessionId)
  if (episode) {
    const chars = String(episode.episode.summary ?? '').length + String(episode.episode.result ?? '').length
    if (chars > 0) return chars
  }
  return latestDeliveredPayloadOf(store, branchSessionId).length
}

/** Latest task text of one branch (newest dispatch row wins). */
export function latestTaskOfBranch(store: Store | undefined, branchSessionId: string): string {
  let best = ''
  let bestAt = -1
  if (!store) return ''
  for (const [, row] of store.dispatches.entries()) {
    if (String(row.branchSessionId ?? '') !== branchSessionId) continue
    const at = Math.max(Number(row.updatedAt) || 0, Number(row.createdAt) || 0)
    if (at >= bestAt) {
      bestAt = at
      best = String(row.task ?? '')
    }
  }
  return best
}

/**
 * Build the bounded handoff summary for a new branch.
 *
 * Missing data is reported as an explicit UNKNOWN marker with the reason; the
 * summary never invents conclusions it did not read.
 */
export function buildHandoffSummary(
  store: Store | undefined,
  branchSessionId: string,
  options: { max?: number; now?: number } = {},
): HandoffSummary {
  const max = Math.max(120, Math.min(HANDOFF_MAX, Number(options.max) || HANDOFF_MAX))
  const task = latestTaskOfBranch(store, branchSessionId)
  const unknownText = '（前序结论：未知——没有可用的交付摘要，不要臆测未记录的内容。）'
  if (!store || !branchSessionId) {
    return { text: unknownText, source: 'unknown', branchSessionId, task, truncated: false }
  }
  const episode = latestEpisodeOf(store, branchSessionId)
  if (episode) {
    const parts: string[] = []
    const summary = String(episode.episode.summary ?? '').trim()
    if (summary) parts.push(summary)
    const decisions = (episode.episode.decisions ?? []).map((value) => String(value ?? '').trim()).filter(Boolean)
    if (decisions.length > 0) parts.push('关键决策：' + decisions.slice(0, 4).join('；'))
    const nextSteps = (episode.episode.nextSteps ?? []).map((value) => String(value ?? '').trim()).filter(Boolean)
    if (nextSteps.length > 0) parts.push('下一步：' + nextSteps.slice(0, 3).join('；'))
    const files = (episode.episode.files ?? []).map((value) => String(value ?? '').trim()).filter(Boolean)
    if (files.length > 0) parts.push('涉及文件：' + files.slice(0, 5).join('、'))
    const assembled = parts.join('。').replace(/。+/g, '。').trim()
    if (assembled) {
      const clipped = clipText(assembled, max)
      return { text: clipped.text, source: 'episode', branchSessionId, task, episodeId: episode.id, truncated: clipped.truncated }
    }
  }
  const payload = latestDeliveredPayloadOf(store, branchSessionId)
  if (payload.trim()) {
    const clipped = clipText(payload, max)
    return { text: clipped.text, source: 'relay', branchSessionId, task, truncated: clipped.truncated }
  }
  return { text: unknownText, source: 'unknown', branchSessionId, task, truncated: false }
}

/** Render the handoff block appended to a NEW branch's first message. */
export function renderHandoffBlock(handoff: HandoffSummary, options: { max?: number } = {}): string {
  if (!handoff || !handoff.text) return ''
  const max = Math.max(120, Math.min(HANDOFF_MAX, Number(options.max) || HANDOFF_MAX))
  const clipped = clipText(handoff.text, max)
  const source = handoff.source === 'episode'
    ? '来自前序分支的交付摘要'
    : handoff.source === 'relay'
      ? '来自前序分支的交付回执（有界摘录）'
      : '没有可用的前序交付摘要'
  const head = '[前序结论摘要｜交接自 ' + handoff.branchSessionId.slice(0, 18) + '｜' + source + ']'
  return head + '\n' + clipped.text + '\n（以上为有界摘要，不含完整日志；需要细节请查记忆或重新确认。）'
}
