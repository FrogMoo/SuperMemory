/**
 * Host-side panel data channel (§1.5): thin `SupermemoryPanelService` facade
 * delegating each subdomain to `src/panel/*`.
 *
 * Subdomain layout under `src/panel/`:
 * - `types.ts`        — RPC view interfaces & shared service deps
 * - `descriptors.ts`  — typert remote wire descriptors & watchdog registration
 * - `memories.ts`     — memories, collections, versions, shape suggestions
 * - `settings.ts`     — hub policy whitelist, model defaults/reasoning, catalogs
 * - `capabilities.ts` — unified capabilities, proposals, skills, execution
 * - `sessions.ts`     — topic sets, hubs/branches, chat send/read, titles, badges
 *
 * @module supermemory/panel
 */
import type { Context } from '@deepseek-ai/cordis'
import type { CapabilityRunResult } from './capability.ts'
import { clipMarked } from './clip.ts'
import type { HubBranchView } from './hub-branches.ts'
import { collectionWritePolicy, type CollectionWritePolicy } from './memory-collections.ts'
import type { ModelSelection, ReasoningEffortInfo } from './model.ts'
import type { ModelDefaultsView } from './model-defaults.ts'
import type { SkillView } from './skill-forge.ts'
import type { Store } from './store.ts'
import * as capabilityPanel from './panel/capabilities.ts'
import { attachPanelRegistration } from './panel/descriptors.ts'
import * as memoryPanel from './panel/memories.ts'
import * as sessionPanel from './panel/sessions.ts'
import * as settingsPanel from './panel/settings.ts'
import type {
  AgentPresetView,
  BranchDetailView,
  HubPolicyPatch,
  HubPolicyView,
  HubSessionRow,
  HubState,
  MemoryCollectionView,
  MemoryDetailView,
  MemoryShapeView,
  MemoryView,
  ModelCatalogView,
  MutationResult,
  PanelOptions,
  PanelServiceDeps,
  PermissionCatalogView,
  RunningBranchesSnapshot,
  SessionBadge,
  SessionChatView,
  SessionMessageView,
  SessionOptions,
  ToolView,
  TopicSetView,
} from './panel/types.ts'

export {
  type TopicSetView,
  type BranchDetailView,
  type BranchFailureDetail,
  type BranchDispatchSummary,
  type BranchQuestionSummary,
  type MemoryView,
  type MemoryCollectionView,
  type HubPolicyView,
  type HubPolicyPatch,
  type MemoryVersionView,
  type MemoryDetailView,
  type ToolView,
  type AgentPresetView,
  type ModelCatalogView,
  type PermissionPresetView,
  type PermissionCatalogView,
  type SessionOptions,
  type RunningBranchItem,
  type RunningBranchesSnapshot,
  type SessionBadge,
  type HubSessionRow,
  type MemoryShapeView,
  type PanelCounts,
  type HubState,
  type MutationResult,
  type SessionMessageView,
  type SessionChatView,
  type PanelOptions,
} from './panel/types.ts'

export { buildTopicSetOpening, setPanelMessageFactory } from './panel/sessions.ts'

/** Plain text of one model content block; tool calls stay visible as a marker. */
export function chatBlockText(block: unknown): string {
  if (!block || typeof block !== 'object') return ''
  const record = block as { type?: unknown; text?: unknown; name?: unknown }
  switch (record.type) {
    case 'text':
      return String(record.text ?? '')
    case 'tool-call':
      return `（调用 ${String(record.name ?? '工具')}）`
    case 'image':
      return '（图片）'
    case 'file':
      return '（文件）'
    default:
      return ''
  }
}

/** Join one message's content blocks into chat text. */
export function chatMessageText(content: unknown, maxChars = 1200): string {
  if (!Array.isArray(content)) return ''
  const text = content.map(chatBlockText).filter(Boolean).join('\n').trim()
  return clipMarked(text, maxChars)
}

/**
 * R19 需求⑤: project a `sessionQuery.readSurface()` event list onto chat rows.
 */
export function projectChatEvents(
  events: ReadonlyArray<{ seq?: number; type?: string; time?: number; data?: unknown }>,
  limit = 80,
): { messages: SessionMessageView[]; truncated: boolean } {
  const rows: SessionMessageView[] = []
  for (const event of events) {
    const type = String(event?.type ?? '')
    const data = event?.data as { message?: { content?: unknown }; isError?: boolean } | undefined
    if (!data || !data.message) continue
    if (type === 'user/message') {
      const text = chatMessageText(data.message.content)
      if (text) rows.push({ seq: Number(event.seq ?? 0), role: 'user', text, at: Number(event.time ?? 0) })
    } else if (type === 'assistant/message') {
      const text = chatMessageText(data.message.content)
      if (text) rows.push({ seq: Number(event.seq ?? 0), role: 'assistant', text, at: Number(event.time ?? 0) })
    } else if (type === 'tool/result') {
      const body = chatMessageText(data.message.content, 600)
      if (body) rows.push({ seq: Number(event.seq ?? 0), role: 'tool', text: data.isError ? `（工具失败）${body}` : body, at: Number(event.time ?? 0) })
    }
  }
  const cap = Math.max(1, Math.min(400, Math.floor(limit) || 80))
  const truncated = rows.length > cap
  return { messages: truncated ? rows.slice(-cap) : rows, truncated }
}

export class SupermemoryPanelService {
  private readonly deps: PanelServiceDeps
  private readonly collectionPolicy: CollectionWritePolicy

  constructor(store: Store, ctx?: Context, options: PanelOptions = {}) {
    this.collectionPolicy = collectionWritePolicy(options.collectionProfile)
    this.deps = { store, ...(ctx ? { ctx } : {}), collectionPolicy: this.collectionPolicy }
  }

  // ---- Topic sets & sessions ----
  listTopicSets(cwd: string): TopicSetView[] {
    return sessionPanel.listTopicSets(this.deps, cwd)
  }

  hubState(cwd: string, sessionId: string): HubState {
    return sessionPanel.hubState(this.deps, cwd, sessionId)
  }

  listHubSessions(cwd: string): Promise<HubSessionRow[]> {
    return sessionPanel.listHubSessions(this.deps, cwd)
  }

  listHubBranches(cwd: string, hubSessionId: string, limit = 20): HubBranchView[] {
    return sessionPanel.listHubBranches(this.deps, cwd, hubSessionId, limit)
  }

  renameSessionTitle(cwd: string, sessionId: string, title: string): Promise<MutationResult> {
    return sessionPanel.renameSessionTitle(this.deps, cwd, sessionId, title)
  }

  resetSessionTitle(cwd: string, sessionId: string): Promise<MutationResult> {
    return sessionPanel.resetSessionTitle(this.deps, cwd, sessionId)
  }

  repairSessionTitle(cwd: string, sessionId: string): Promise<MutationResult> {
    return sessionPanel.repairSessionTitle(this.deps, cwd, sessionId)
  }

  listAllTopicSets(cwd: string): TopicSetView[] {
    return sessionPanel.listAllTopicSets(this.deps, cwd)
  }

  listAllBranches(cwd: string, topicSetId?: string, limit = 100): HubBranchView[] {
    return sessionPanel.listAllBranches(this.deps, cwd, topicSetId, limit)
  }

  listRunningBranches(cwd: string, hubSessionId?: string, recentWindowMs?: number): RunningBranchesSnapshot {
    return sessionPanel.listRunningBranches(this.deps, cwd, hubSessionId, recentWindowMs)
  }

  getBranchDetail(cwd: string, branchSessionId: string): BranchDetailView | undefined {
    return sessionPanel.getBranchDetail(this.deps, cwd, branchSessionId)
  }

  resumeBranch(
    cwd: string,
    branchSessionId: string,
    options: { retrySameModel?: boolean; provider?: string; model?: string; reasoningEffort?: string } = {},
  ): Promise<MutationResult> {
    return sessionPanel.resumeBranch(this.deps, cwd, branchSessionId, options)
  }

  ignoreBranchFailure(cwd: string, branchSessionId: string): Promise<MutationResult> {
    return sessionPanel.ignoreBranchFailure(this.deps, cwd, branchSessionId)
  }

  readSessionMessages(sessionId: string, limit = 80): Promise<SessionChatView> {
    return sessionPanel.readSessionMessages(this.deps, sessionId, projectChatEvents, limit)
  }

  sendSessionMessage(sessionId: string, text: string): Promise<MutationResult> {
    return sessionPanel.sendSessionMessage(this.deps, sessionId, text)
  }

  createTopicSet(cwd: string, title: string, tags?: string[] | string, summary?: string): Promise<MutationResult> {
    return sessionPanel.createTopicSet(this.deps, cwd, title, tags, summary)
  }

  updateTopicSetSummary(id: string, summary: string, tags?: string[] | string): Promise<MutationResult> {
    return sessionPanel.updateTopicSetSummary(this.deps, id, summary, tags)
  }

  createTopicSetSession(cwd: string, topicSetIds: string[], options: SessionOptions = {}, firstMessage = ''): Promise<MutationResult> {
    return sessionPanel.createTopicSetSession(this.deps, cwd, topicSetIds, options, firstMessage)
  }

  createHubSession(cwd: string, options: SessionOptions = {}, firstMessage = ''): Promise<MutationResult> {
    return sessionPanel.createHubSession(this.deps, cwd, options, firstMessage)
  }

  followupTopicSet(cwd: string, topicSetId: string, text: string): Promise<MutationResult> {
    return sessionPanel.followupTopicSet(this.deps, cwd, topicSetId, text)
  }

  sessionBadge(sessionId: string): SessionBadge {
    return sessionPanel.sessionBadge(this.deps, sessionId)
  }

  /** Lightweight host-liveness probe for the browser client half. */
  ping(): { enabled: true } {
    return { enabled: true }
  }

  // ---- Memories & collections ----
  listMemories(cwd: string, query?: string, limit?: number): MemoryView[] {
    return memoryPanel.listMemories(this.deps, cwd, query, limit)
  }

  createMemory(cwd: string, text: string, key?: string, title?: string, tags?: string[] | string): Promise<MutationResult> {
    return memoryPanel.createMemory(this.deps, cwd, text, key, title, tags)
  }

  updateMemory(cwd: string, id: string, text: string, key?: string, title?: string, tags?: string[] | string): Promise<MutationResult> {
    return memoryPanel.updateMemory(this.deps, cwd, id, text, key, title, tags)
  }

  deleteMemory(cwd: string, id: string): Promise<MutationResult> {
    return memoryPanel.deleteMemory(this.deps, cwd, id)
  }

  setMemoryStatus(cwd: string, id: string, status: string): Promise<MutationResult> {
    return memoryPanel.setMemoryStatus(this.deps, cwd, id, status)
  }

  listMemoryCollections(cwd: string): MemoryCollectionView[] {
    return memoryPanel.listMemoryCollections(this.deps, cwd)
  }

  listMemoriesByCollection(cwd: string, collectionId: string, query?: string, limit?: number): MemoryView[] {
    return memoryPanel.listMemoriesByCollection(this.deps, cwd, collectionId, query, limit)
  }

  getMemoryDetail(cwd: string, id: string): MemoryDetailView | undefined {
    return memoryPanel.getMemoryDetail(this.deps, cwd, id)
  }

  suggestMemoryShape(text: string): MemoryShapeView {
    return memoryPanel.suggestMemoryShape(text)
  }

  // ---- Settings & catalogs ----
  getHubPolicy(cwd: string): HubPolicyView {
    return settingsPanel.getHubPolicy(this.deps, cwd)
  }

  cleanupStaleHubPolicy(cwd: string): Promise<MutationResult> {
    return settingsPanel.cleanupStaleHubPolicy(this.deps, cwd)
  }

  setHubPolicy(cwd: string, patch: HubPolicyPatch): Promise<MutationResult> {
    return settingsPanel.setHubPolicy(this.deps, cwd, patch)
  }

  getModelDefaults(cwd: string): ModelDefaultsView {
    return settingsPanel.getModelDefaults(this.deps, cwd)
  }

  setModelDefaults(cwd: string, patch: { hub?: ModelSelection | null; branch?: ModelSelection | null; reset?: boolean }): Promise<MutationResult> {
    return settingsPanel.setModelDefaults(this.deps, cwd, patch)
  }

  getModelReasoning(provider: string, model: string): Promise<{
    provider: string
    model: string
    known: boolean
    efforts: ReasoningEffortInfo[]
    defaultEffort?: string
  }> {
    return settingsPanel.getModelReasoning(this.deps, provider, model)
  }

  listAgentPresets(): Promise<AgentPresetView[]> {
    return settingsPanel.listAgentPresets(this.deps)
  }

  listModelCatalog(): Promise<ModelCatalogView> {
    return settingsPanel.listModelCatalog(this.deps)
  }

  listPermissions(): Promise<PermissionCatalogView> {
    return settingsPanel.listPermissions(this.deps)
  }

  // ---- Capabilities, proposals & skills ----
  listTools(cwd?: string): ToolView[] {
    return capabilityPanel.listTools(this.deps, cwd)
  }

  acceptProposal(cwd: string, id: string): Promise<MutationResult> {
    return capabilityPanel.acceptProposal(this.deps, cwd, id)
  }

  declineProposal(cwd: string, id: string): Promise<MutationResult> {
    return capabilityPanel.declineProposal(this.deps, cwd, id)
  }

  editTool(id: string, patch: Parameters<typeof capabilityPanel.editTool>[2]): Promise<MutationResult> {
    return capabilityPanel.editTool(this.deps, id, patch)
  }

  deleteTool(id: string): Promise<MutationResult> {
    return capabilityPanel.deleteTool(this.deps, id)
  }

  listSkills(cwd: string): SkillView[] {
    return capabilityPanel.listSkills(this.deps, cwd)
  }

  updateSkill(cwd: string, name: string, patch: { enabled?: boolean; description?: string }): Promise<MutationResult> {
    return capabilityPanel.updateSkill(this.deps, cwd, name, patch)
  }

  runTool(id: string, options: { dryRun?: boolean; confirm?: boolean } = {}): Promise<CapabilityRunResult> {
    return capabilityPanel.runTool(this.deps, id, options)
  }
}

/** Mount the panel service and register its remote descriptors. */
export function attachPanel(
  ctx: Context,
  store: Store | undefined,
  options: { collectionProfile?: 'legacy' | 'balanced' | 'strict' } = {},
): () => void {
  if (!store) return () => {}
  const service = new SupermemoryPanelService(store, ctx, options)
  Object.defineProperty(service, 'typertRemote', {
    value: Object.freeze({ service, serviceKey: 'supermemoryPanel', namespace: 'supermemoryPanel' }),
    enumerable: false,
  })
  ctx.provide('supermemoryPanel', service)
  return attachPanelRegistration(ctx)
}
