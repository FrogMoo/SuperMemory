/**
 * 显式话题集动作（R30 / D2–D5）：/memory switch、memory_topicsets 工具与只读
 * doctor 的共享实现。
 *
 * 为什么单独一层：命令与工具必须给出**同一套**解析/拒绝/恢复语义——
 *  - 规范化精确匹配（允许「@名称 + 空格」的唯一前缀 ID 形式）；
 *  - 多命中只列候选，绝不切换；
 *  - 零命中不切换；
 *  - 归档/跨区目标明确拒绝；
 *  - 取消（deactivate）只清 activeTopicSetId 并保留历史行；
 *  - 恢复（restore）校验后清零 driftCount。
 *
 * 这里只处理显式用户动作；自动路径（route/prestep/dispatch）不调用本模块的
 * 写入口，dispatch 永不激活。
 * @module supermemory/topicset-actions
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Store } from './store.ts'
import {
  clearRoutingActivation, restoreRoutingActivation, sameWorkspaceKey, touchTopicSet,
} from './topicsets.ts'
import { normalizeTopicKey, resolveTopicName } from './topicset-plan.ts'
import { diagnoseTopicSets, renderTopicSetDoctorText, type DoctorStoreLike, type TopicSetDoctorReport } from './topicset-doctor.ts'
import { noteTopicSetActivated } from './topic-shape.ts'

/** 解析结果：唯一命中的 id、歧义候选、归档命中、或零命中。 */
export type TopicSetNameResolution =
  | { kind: 'one'; id: string; title: string }
  | { kind: 'many'; candidates: Array<{ id: string; title: string }>; exact: boolean }
  | { kind: 'archived'; id: string; title: string }
  | { kind: 'none'; available: Array<{ id: string; title: string }> }

/**
 * 规范化名字 → 唯一话题集（D5）。
 *
 * 匹配规则**不在本文件实现**：与显式 @ 共用 `topicset-plan.resolveTopicName`
 * 这一套两级语义（完整标题逐字相等 → 受边界约束的首词/短 ID）。`/memory
 * switch`、memory_topicsets 的 activate 与 route 的 @ 因此不可能各说各话。
 * 归档集只用于给出「已归档，不能激活」的明确拒绝，绝不参与唯一命中。
 */
export function resolveTopicSetByName(store: Store, workspaceKey: string, name: string): TopicSetNameResolution {
  const active: Array<{ id: string; title: string }> = []
  const archived: Array<{ id: string; title: string }> = []
  for (const [id, record] of store.topicsets.entries()) {
    if (!sameWorkspaceKey(record.workspaceKey, workspaceKey)) continue
    const entry = { id, title: String(record.title ?? '') }
    if (record.status === 'active') active.push(entry)
    else archived.push(entry)
  }
  const available = active.slice(0, 8)
  if (!normalizeTopicKey(name)) return { kind: 'none', available }
  const resolved = resolveTopicName(active, name)
  if (resolved.kind === 'one') {
    return { kind: 'one', id: resolved.records[0].id, title: resolved.records[0].title }
  }
  if (resolved.kind === 'many') {
    return {
      kind: 'many',
      exact: resolved.matchedBy === 'full-exact',
      candidates: resolved.records.map(({ id, title }) => ({ id, title })),
    }
  }
  const archivedResolved = resolveTopicName(archived, name)
  if (archivedResolved.records.length > 0) {
    return { kind: 'archived', id: archivedResolved.records[0].id, title: archivedResolved.records[0].title }
  }
  return { kind: 'none', available }
}

/** 「取消激活」的名字/短语（/memory switch off|none|取消 与工具 deactivate 共用）。 */
export function isDeactivateName(name: string): boolean {
  return /^(?:off|none|cancel|deactivate|关闭|取消|取消激活|停用)$/i.test(String(name ?? '').trim())
}

/** 显式激活/恢复（/memory switch / 工具 activate）。返回可直接展示的文本。 */
export async function switchTopicSet(
  store: Store,
  input: { sessionId: string; workspaceKey: string; name: string },
  options: { ctx?: Context; logger?: { warn: (msg: string) => void } } = {},
): Promise<{ ok: boolean; message: string; topicSetId?: string; activeTopicSetId?: string }> {
  if (isDeactivateName(input.name)) {
    await clearRoutingActivation(store, input.sessionId)
    return {
      ok: true,
      message: '已取消当前会话的激活话题集（历史归属、成员、episode、requirement 全部保留；需要时可用 /memory switch <名称> 恢复）。',
    }
  }
  const resolution = resolveTopicSetByName(store, input.workspaceKey, input.name)
  if (resolution.kind === 'none') {
    const hint = resolution.available.length > 0
      ? '\n当前工作区可用话题集：' + resolution.available.map((row) => `『${row.title}』`).join('、')
      : ''
    return { ok: false, message: `未找到话题集『${input.name}』；未切换激活集。${hint}` }
  }
  if (resolution.kind === 'many') {
    return {
      ok: false,
      message: '显式名字命中多个话题集，尚未切换。请改用更精确的名称：\n'
        + resolution.candidates.map((row) => `- 『${row.title}』（${row.id}）`).join('\n')
        + '\n（候选不等于激活；确认后再执行一次 /memory switch <完整名称>。）',
    }
  }
  if (resolution.kind === 'archived') {
    return { ok: false, message: `话题集『${resolution.title}』已归档，不能激活。归档不等于删除，但不再参与匹配；请先恢复为 active。` }
  }
  const restored = await restoreRoutingActivation(store, input.sessionId, resolution.id, input.workspaceKey)
  if (!restored.ok) return { ok: false, message: restored.message }
  await touchTopicSet(store, resolution.id)
  if (options.ctx) {
    noteTopicSetActivated(
      { ctx: options.ctx, store, logger: options.logger ?? { warn: () => {} } },
      resolution.id,
    )
  }
  return {
    ok: true,
    message: `已激活话题集『${resolution.title}』（driftCount 清零，恢复注入与继承）。`,
    topicSetId: resolution.id,
    activeTopicSetId: resolution.id,
  }
}

/** 显式取消激活（工具/命令）。 */
export async function deactivateTopicSet(
  store: Store,
  sessionId: string,
): Promise<{ ok: boolean; message: string }> {
  await clearRoutingActivation(store, sessionId)
  return {
    ok: true,
    message: '已取消当前会话的激活话题集（历史归属保留；需要时再显式激活即可恢复）。',
  }
}

/** 只读 doctor（/memory doctor）：不写库、不合并、不改名、不归档、不清 routing。 */
export function topicSetDoctorForWorkspace(
  store: Store,
  workspaceKey: string,
  now = Date.now(),
): { report: TopicSetDoctorReport; text: string } {
  const report = diagnoseTopicSets(store as unknown as DoctorStoreLike, { workspaceKey, now })
  return { report, text: renderTopicSetDoctorText(report) }
}

/** 归档/跨区目标是否能作为显式激活目标（给面板/管理台复用）。 */
export function canActivateTopicSet(
  store: Store,
  topicSetId: string,
  workspaceKey: string | undefined,
): { ok: boolean; message: string } {
  const record = store.topicsets.get(String(topicSetId ?? '').trim())
  if (!record) return { ok: false, message: '话题集不存在，不能激活。' }
  if (workspaceKey && !sameWorkspaceKey(record.workspaceKey, workspaceKey)) {
    return { ok: false, message: '该话题集属于其他工作区，不能激活。' }
  }
  if (record.status !== 'active') return { ok: false, message: '该话题集已归档，不能激活。' }
  return { ok: true, message: '' }
}
