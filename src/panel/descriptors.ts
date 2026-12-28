/**
 * Host-side typert remote wire descriptors and self-healing registration
 * watchdog for the `supermemoryPanel` service.
 * @module supermemory/panel/descriptors
 */
import type { Context } from '@deepseek-ai/cordis'

const codec = (symbol: string) => ({
  mode: 'strict' as const,
  typeSymbol: `dsh-supermemory#${symbol}`,
  create: () => ({ parse: (v: unknown) => v }),
})

const param = (name: string, symbol: string, optional = false) => ({
  name,
  wire: name,
  source: 'json' as const,
  ...(optional ? { acceptsUndefined: true as const } : {}),
  codec: codec(symbol),
})

const descriptor = (method: string, resultSymbol: string, parameters: unknown[] = []) => ({
  id: `dsh-supermemory#supermemoryPanel/${method}`,
  service: 'supermemoryPanel',
  namespace: 'supermemoryPanel',
  method,
  invocation: { kind: 'direct' as const },
  result: codec(resultSymbol),
  parameters,
})

/** Remote descriptors for the panel service (wire contract). */
export const PANEL_DESCRIPTORS = Object.freeze([
  descriptor('listTopicSets', 'TopicSetViews', [param('cwd', 'Cwd')]),
  descriptor('hubState', 'HubState', [param('cwd', 'Cwd'), param('sessionId', 'SessionId')]),
  descriptor('listMemories', 'MemoryViews', [param('cwd', 'Cwd'), param('query', 'Query', true), param('limit', 'Limit', true)]),
  descriptor('createMemory', 'MutationResult', [
    param('cwd', 'Cwd'), param('text', 'Text'),
    param('key', 'Key', true), param('title', 'Title', true), param('tags', 'Tags', true),
  ]),
  descriptor('updateMemory', 'MutationResult', [
    param('cwd', 'Cwd'), param('id', 'Id'), param('text', 'Text'),
    param('key', 'Key', true), param('title', 'Title', true), param('tags', 'Tags', true),
  ]),
  descriptor('deleteMemory', 'MutationResult', [param('cwd', 'Cwd'), param('id', 'Id')]),
  descriptor('setMemoryStatus', 'MutationResult', [param('cwd', 'Cwd'), param('id', 'Id'), param('status', 'Status')]),
  descriptor('listMemoryCollections', 'MemoryCollectionViews', [param('cwd', 'Cwd')]),
  descriptor('listMemoriesByCollection', 'MemoryViews', [
    param('cwd', 'Cwd'), param('collectionId', 'CollectionId'),
    param('query', 'Query', true), param('limit', 'Limit', true),
  ]),
  descriptor('getMemoryDetail', 'MemoryDetail', [param('cwd', 'Cwd'), param('id', 'Id')]),
  descriptor('getHubPolicy', 'HubPolicyView', [param('cwd', 'Cwd')]),
  descriptor('setHubPolicy', 'MutationResult', [param('cwd', 'Cwd'), param('patch', 'HubPolicyPatch')]),
  descriptor('cleanupStaleHubPolicy', 'MutationResult', [param('cwd', 'Cwd')]),
  descriptor('getModelDefaults', 'ModelDefaultsView', [param('cwd', 'Cwd')]),
  descriptor('setModelDefaults', 'MutationResult', [param('cwd', 'Cwd'), param('patch', 'ModelDefaultsPatch')]),
  descriptor('getModelReasoning', 'ModelReasoningView', [param('provider', 'Provider'), param('model', 'ModelId')]),
  descriptor('listSkills', 'SkillViews', [param('cwd', 'Cwd')]),
  descriptor('updateSkill', 'MutationResult', [param('cwd', 'Cwd'), param('name', 'SkillName'), param('patch', 'SkillPatch')]),
  descriptor('createTopicSet', 'MutationResult', [
    param('cwd', 'Cwd'), param('title', 'Title'), param('tags', 'Tags', true), param('summary', 'Summary', true),
  ]),
  descriptor('updateTopicSetSummary', 'MutationResult', [
    param('id', 'Id'), param('summary', 'Summary'), param('tags', 'Tags', true),
  ]),
  descriptor('createTopicSetSession', 'MutationResult', [
    param('cwd', 'Cwd'), param('topicSetIds', 'TopicSetIds'),
    param('options', 'SessionOptions', true), param('firstMessage', 'FirstMessage', true),
  ]),
  descriptor('createHubSession', 'MutationResult', [
    param('cwd', 'Cwd'), param('options', 'SessionOptions', true), param('firstMessage', 'FirstMessage', true),
  ]),
  descriptor('listAgentPresets', 'AgentPresetViews', []),
  descriptor('listModelCatalog', 'ModelCatalogView', []),
  descriptor('listPermissions', 'PermissionCatalogView', []),
  descriptor('followupTopicSet', 'MutationResult', [param('cwd', 'Cwd'), param('topicSetId', 'TopicSetId'), param('text', 'Text')]),
  descriptor('listTools', 'ToolViews', [param('cwd', 'Cwd', true)]),
  descriptor('editTool', 'MutationResult', [param('id', 'Id'), param('patch', 'ToolPatch')]),
  descriptor('deleteTool', 'MutationResult', [param('id', 'Id')]),
  descriptor('acceptProposal', 'MutationResult', [param('cwd', 'Cwd'), param('id', 'Id')]),
  descriptor('declineProposal', 'MutationResult', [param('cwd', 'Cwd'), param('id', 'Id')]),
  descriptor('runTool', 'CapabilityRunResult', [param('id', 'Id'), param('options', 'RunOptions', true)]),
  descriptor('listHubSessions', 'HubSessionRows', [param('cwd', 'Cwd')]),
  descriptor('renameSessionTitle', 'MutationResult', [
    param('cwd', 'Cwd'), param('sessionId', 'HubSessionId'), param('title', 'TitleText'),
  ]),
  descriptor('resetSessionTitle', 'MutationResult', [param('cwd', 'Cwd'), param('sessionId', 'HubSessionId')]),
  descriptor('repairSessionTitle', 'MutationResult', [param('cwd', 'Cwd'), param('sessionId', 'HubSessionId')]),
  descriptor('listHubBranches', 'HubBranchViews', [
    param('cwd', 'Cwd'), param('hubSessionId', 'HubSessionId'), param('limit', 'Limit', true),
  ]),
  descriptor('listAllTopicSets', 'TopicSetViews', [param('cwd', 'Cwd')]),
  descriptor('listAllBranches', 'HubBranchViews', [
    param('cwd', 'Cwd'), param('topicSetId', 'TopicSetId', true), param('limit', 'Limit', true),
  ]),
  descriptor('listRunningBranches', 'RunningBranchesSnapshot', [
    param('cwd', 'Cwd'), param('hubSessionId', 'HubSessionId', true), param('recentWindowMs', 'RecentWindowMs', true),
  ]),
  descriptor('getBranchDetail', 'BranchDetailView', [param('cwd', 'Cwd'), param('branchSessionId', 'BranchSessionId')]),
  descriptor('resumeBranch', 'MutationResult', [
    param('cwd', 'Cwd'), param('branchSessionId', 'BranchSessionId'), param('options', 'ResumeBranchOptions', true),
  ]),
  descriptor('ignoreBranchFailure', 'MutationResult', [
    param('cwd', 'Cwd'), param('branchSessionId', 'BranchSessionId'),
  ]),
  descriptor('readSessionMessages', 'SessionChatView', [param('sessionId', 'SessionId'), param('limit', 'Limit', true)]),
  descriptor('sendSessionMessage', 'MutationResult', [param('sessionId', 'SessionId'), param('text', 'Text')]),
  descriptor('suggestMemoryShape', 'MemoryShape', [param('text', 'Text')]),
  descriptor('sessionBadge', 'SessionBadge', [param('sessionId', 'SessionId')]),
  descriptor('ping', 'PingResult', []),
])

interface PanelContribution {
  package: string
  face: 'host'
  schemas: unknown[]
  model: { services: unknown[]; events: unknown[]; objects: unknown[] }
  invocations: typeof PANEL_DESCRIPTORS
}

interface PanelTypertRegistry {
  register(contribution: PanelContribution): unknown
  local?: { get(endpoint: string): unknown }
}

function panelEndpoint(item: { namespace: string; method: string }): string {
  return `${item.namespace}/${item.method}`
}

const PANEL_REGISTRATION_RETRY_MS = Object.freeze([250, 750, 2000, 5000, 15000])
const PANEL_REGISTRATION_VERIFY_MS = Object.freeze([1000, 4000])
const PANEL_REGISTRATION_WATCHDOG_MS = 30000

/**
 * Keep the panel descriptors registered for this fiber's lifetime.
 */
export function attachPanelRegistration(ctx: Context): () => void {
  let closed = false
  let failed = 0
  let verified = 0
  let healthUnverifiable = false
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const disposers: unknown[] = []

  const schedule = (delay: number) => {
    if (closed) return
    const timer = setTimeout(() => {
      timers.delete(timer)
      check()
    }, delay)
    timers.add(timer)
    const unrefable = timer as unknown as { unref?: () => void }
    if (typeof unrefable.unref === 'function') unrefable.unref()
  }

  const registered = (typert: PanelTypertRegistry): boolean | undefined => {
    const local = typert.local
    if (!local || typeof local.get !== 'function') return undefined
    return PANEL_DESCRIPTORS.every((item) => local.get(panelEndpoint(item)) !== undefined)
  }

  const check = () => {
    if (closed) return
    const typert = ctx.get('typert') as PanelTypertRegistry | undefined
    if (!typert || typeof typert.register !== 'function') {
      if (failed === 0) console.warn('supermemory: typert registry unavailable; panel remote descriptors not registered yet')
      failed += 1
      schedule(PANEL_REGISTRATION_RETRY_MS[Math.min(failed - 1, PANEL_REGISTRATION_RETRY_MS.length - 1)])
      return
    }
    const state = registered(typert)
    if (state === true || (state === undefined && healthUnverifiable)) {
      failed = 0
      verified += 1
      schedule(verified <= PANEL_REGISTRATION_VERIFY_MS.length
        ? PANEL_REGISTRATION_VERIFY_MS[verified - 1]
        : PANEL_REGISTRATION_WATCHDOG_MS)
      return
    }
    try {
      const disposer = typert.register({
        package: 'dsh-supermemory',
        face: 'host',
        schemas: [],
        model: { services: [], events: [], objects: [] },
        invocations: PANEL_DESCRIPTORS,
      })
      if (typeof disposer === 'function') disposers.push(disposer)
      const after = registered(typert)
      if (after === false) throw new Error('the registry did not keep the panel descriptors')
      if (after === undefined) healthUnverifiable = true
      failed = 0
      verified = 0
    } catch (error) {
      if (failed === 0) console.warn('supermemory: typert register failed for the panel descriptors; retrying', error)
      failed += 1
    }
    schedule(failed === 0
      ? PANEL_REGISTRATION_VERIFY_MS[0]
      : PANEL_REGISTRATION_RETRY_MS[Math.min(failed - 1, PANEL_REGISTRATION_RETRY_MS.length - 1)])
  }

  check()

  return () => {
    if (closed) return
    closed = true
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    for (const disposer of disposers) {
      try { void Promise.resolve((disposer as () => unknown)()).catch(() => {}) } catch { /* the owning fiber disposes the same effect */ }
    }
    disposers.length = 0
  }
}
