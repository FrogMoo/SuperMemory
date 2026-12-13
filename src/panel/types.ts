/**
 * Shared panel RPC view types and internal service dependency context.
 * @module supermemory/panel/types
 */
import type { Context } from '@deepseek-ai/cordis'
import type { HubCatalogGroup, HubCatalogItem, HubCatalogMeta } from '../hub-policy.ts'
import type { HubSessionView } from '../hub-sessions.ts'
import type { CollectionProfile, CollectionWritePolicy } from '../memory-collections.ts'
import type { Store } from '../store.ts'

export interface TopicSetView {
  id: string
  title: string
  tags: string[]
  summary: string
  sessions: number
  live: number
  status?: 'active' | 'archived'
  branches: Array<{
    sessionId: string
    kind: 'root' | 'fork'
    title: string
    status: string
    model?: string
    topicSetId?: string
    topicSetTitle?: string
    hubs?: number
    task?: string
    tags?: string[]
  }>
  model?: string
}

export interface MemoryView {
  id: string
  title: string
  tags: string[]
  text: string
  key?: string
  status: string
  sourceSessionId: string
  createdAt: number
  updatedAt: number
  collectionId?: string
  collectionTitle?: string
  collectionTags?: string[]
  version?: number
}

export interface MemoryCollectionView {
  id: string
  title: string
  tags: string[]
  summary: string
  count: number
  latestUpdatedAt: number
  status: string
  createdAt: number
  updatedAt: number
}

export interface HubPolicyView {
  workspaceKey: string
  tools: string[]
  prefixes: string[]
  source: 'stored' | 'default'
  locked: string[]
  defaults: { tools: string[]; prefixes: string[] }
  catalog: HubCatalogGroup[]
  catalogMeta: HubCatalogMeta
  stale: HubCatalogItem[]
}

export interface HubPolicyPatch {
  tools?: string[]
  prefixes?: string[]
  reset?: boolean
}

export interface MemoryVersionView {
  version: number
  updatedAt: number
  title: string
  tags: string[]
  text: string
  changeType: 'create' | 'update' | 'migrate'
  collectionId?: string
}

export interface MemoryDetailView {
  view: MemoryView
  versions: MemoryVersionView[]
}

export interface ToolView {
  id: string
  name: string
  title: string
  tags: string[]
  description: string
  steps: string[]
  parameters: string[]
  useCount: number
  status: string
  live: boolean
  createdAt?: number
  kind?: 'sequence' | 'capability' | 'knowledge' | 'proposal'
  logicalName?: string
  entry?: string
  doc?: string
  scope?: string
  runnable?: boolean
  dryRunArg?: string
  writeConfirm?: boolean
  entryDraft?: string
  entryVerified?: boolean
  enabled?: boolean
  loadCount?: number
  runCount?: number
  loadsToRuns?: number
  successRate?: number
  successCount?: number
  failCount?: number
  consecutiveFailures?: number
  lastStatus?: 'completed' | 'failed'
  lastUsedAt?: number
  lastDryRun?: boolean
  lastSummary?: string
  skillPath?: string
  body?: string
  source?: string
  taskKey?: string
  proposalStatus?: 'pending' | 'accepted' | 'declined'
  expiresAt?: number
  routeNote?: string
  builtin?: boolean
  builtinVersion?: number
  scopeMissing?: boolean
  docMissing?: boolean
  notes?: string[]
  version?: number
  usage?: {
    useCount: number
    successCount: number
    failCount: number
    consecutiveFailures: number
    lastUsedAt?: number
    lastStatus?: 'completed' | 'failed'
    lastDryRun?: boolean
    lastExitCode?: number
    lastSummary?: string
  }
}

export interface AgentPresetView {
  id: string
  name?: string
  description?: string
  isDefault: boolean
}

export interface ModelCatalogView {
  providers: Array<{ id: string; name: string }>
  models: Array<{ provider: string; id: string; name: string }>
}

export interface PermissionPresetView {
  value: string
  name: string
  description?: string
}

export interface PermissionCatalogView {
  options: PermissionPresetView[]
  defaultPreset: string
}

export interface SessionOptions {
  agentPreset?: string
  model?: { provider: string; model: string; reasoningEffort?: string }
  permission?: string
}

export type SessionBadge =
  | { kind: 'hub' }
  | { kind: 'hub-set'; topicSetId: string; topicSetTitle: string }
  | { kind: 'branch'; topicSetId: string; topicSetTitle: string; status: string }
  | { kind: 'none' }
  | { kind: 'unknown' }

export type HubSessionRow = HubSessionView

export interface MemoryShapeView {
  title: string
  tags: string[]
}

export interface PanelCounts {
  memories: number
  requirements: number
  episodes: number
  dispatches: number
  tools: number
}

export interface HubState {
  sessionId: string
  workspaceKey: string
  activeTopicSetId?: string
  topicSets: TopicSetView[]
  memories: MemoryView[]
  counts: PanelCounts
}

export interface MutationResult {
  status: 'ok' | 'error'
  message: string
  id?: string
  needsOpen?: boolean
}

export interface SessionMessageView {
  seq: number
  role: 'user' | 'assistant' | 'tool'
  text: string
  at: number
}

export interface SessionChatView {
  sessionId: string
  title: string
  live: boolean
  messages: SessionMessageView[]
  truncated: boolean
  note?: string
}

export interface PanelOptions {
  collectionProfile?: CollectionProfile
}

export interface PanelServiceDeps {
  store: Store
  ctx?: Context
  collectionPolicy: CollectionWritePolicy
}

export const panelTitleLogger = {
  warn: (msg: string) => console.warn(msg),
  info: (msg: string) => console.info(msg),
}
