/**
 * Panel settings RPC handlers: hub policy whitelist, model defaults/reasoning,
 * and host preset/model/permission catalogs.
 * @module supermemory/panel/settings
 */
import {
  DEFAULT_HUB_PREFIXES,
  DEFAULT_HUB_TOOLS,
  LOCKED_HUB_TOOLS,
  buildFallbackHubCatalog,
  buildHubCatalog,
  cleanStaleHubPolicy,
  declaredHubToolSource,
  readHubPolicy,
  resetHubPolicy,
  writeHubPolicy,
  type HubCatalogSnapshot,
  type HubToolDescriptor,
  type ResolvedHubPolicy,
} from '../hub-policy.ts'
import { enumerateModels, resolveModelReasoning, validateReasoningEffort, type ModelSelection, type ReasoningEffortInfo } from '../model.ts'
import { readModelDefaults, writeModelDefaults, type ModelDefaultsView } from '../model-defaults.ts'
import { workspaceKeyOf } from '../store.ts'
import type {
  AgentPresetView,
  HubPolicyPatch,
  HubPolicyView,
  ModelCatalogView,
  MutationResult,
  PanelServiceDeps,
  PermissionCatalogView,
} from './types.ts'

interface RuntimeToolsLike {
  // INTERNAL HOST CONTRACT (best-effort, NOT public API): on DSH 0.3.0-rc.2
  // `registrations` is a TypeScript-private field of ToolsService
  // (dsh-tools/src/index.ts:138) that happens to be an ordinary JS object at
  // runtime. It is probed first, and the public `getAll` / `definitions`
  // chain plus the built-in fallback catalog remain the supported path.
  registrations?: { getAll?: (scope?: unknown) => unknown }
  getAll?: (scope?: unknown) => unknown
  definitions?: (scope?: unknown) => unknown
}

function appendDescriptors(
  definitions: unknown,
  seen: Set<string>,
  out: HubToolDescriptor[],
  skipPtcOnlyCollapse = false,
): void {
  if (!Array.isArray(definitions)) return
  if (skipPtcOnlyCollapse && definitions.length === 1) {
    const sole = String((definitions[0] as { name?: unknown } | undefined)?.name ?? '').trim()
    if (sole === 'run_code') return
  }
  for (const definition of definitions) {
    const record = definition as { name?: unknown; description?: unknown } | undefined
    const name = String(record?.name ?? '').trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    const declared = declaredHubToolSource(definition)
    const description = typeof record?.description === 'string' ? record.description : undefined
    out.push({
      name,
      ...(description ? { description } : {}),
      ...(declared ? { source: declared } : {}),
    })
  }
}

function runtimeHubTools(deps: PanelServiceDeps, extraScopes: readonly unknown[] = []): HubToolDescriptor[] {
  const ctx = deps.ctx as (PanelServiceDeps['ctx'] & {
    get?: (name: string) => unknown
    agents?: { list?: () => readonly unknown[] }
  }) | undefined
  let tools: RuntimeToolsLike | undefined
  if (typeof ctx?.get === 'function') {
    try { tools = ctx.get('tools') as RuntimeToolsLike | undefined } catch { /* fall through */ }
  }
  if (!tools) {
    try { tools = ctx?.tools as unknown as RuntimeToolsLike | undefined } catch { /* absent */ }
  }
  const hasRegistrations = typeof tools?.registrations?.getAll === 'function'
  // `registrations.getAll` is the private 0.3 surface that still sees preset-
  // mounted tools under a PTC root; without it fall back to the public getters.
  const readList = hasRegistrations
    ? { fn: (scope?: unknown) => tools!.registrations!.getAll!(scope), label: 'ctx.tools.registrations.getAll()' }
    : typeof tools?.getAll === 'function'
      ? { fn: (scope?: unknown) => tools!.getAll!(scope), label: 'ctx.tools.getAll()' }
      : typeof tools?.definitions === 'function'
        ? { fn: (scope?: unknown) => tools!.definitions!(scope), label: 'ctx.tools.definitions()' }
        : undefined
  if (!readList) {
    throw new Error('宿主未暴露 ctx.tools.registrations.getAll() / ctx.tools.getAll() / ctx.tools.definitions()')
  }
  const baseDefinitions = readList.fn()
  if (!Array.isArray(baseDefinitions)) throw new Error(`${readList.label} 未返回数组`)
  const descriptors: HubToolDescriptor[] = []
  const seen = new Set<string>()
  appendDescriptors(baseDefinitions, seen, descriptors)

  // DSH 0.3 mounts per-agent tools (fs/search/shell/web/goal/skill/...) inside
  // preset scopes rather than the host global layer. Merge registrations visible
  // to live agents and any caller-leased preset scopes (via `registrations.getAll`
  // so PTC roots do not collapse the view to `[run_code]`).
  const scopes: unknown[] = [...extraScopes]
  try {
    const agents = (typeof ctx?.get === 'function' ? ctx.get('agents') : undefined) as { list?: () => readonly unknown[] } | undefined
      ?? ctx?.agents
    const live = typeof agents?.list === 'function' ? agents.list() : undefined
    if (Array.isArray(live)) {
      for (const agent of live) {
        if (agent) scopes.push(agent)
      }
    }
  } catch { /* best-effort live agent enumeration */ }
  for (const scope of scopes) {
    try {
      appendDescriptors(readList.fn(scope), seen, descriptors, !hasRegistrations)
    } catch { /* one unreadable scope must not fail the catalog */ }
  }

  if (descriptors.length === 0) throw new Error(`${readList.label} 返回空清单`)
  return descriptors
}

function hubPolicyCatalogSnapshot(
  deps: PanelServiceDeps,
  allowTools: readonly string[],
  prefixes: readonly string[],
): HubCatalogSnapshot {
  const now = Date.now()
  try {
    return buildHubCatalog({ tools: runtimeHubTools(deps), allowTools, prefixes, now })
  } catch (error) {
    const detail = String(error instanceof Error ? error.message : error).slice(0, 200)
    const warning = `动态工具目录生成失败，已回退内置清单：${detail}`
    console.warn('supermemory: ' + warning)
    return buildFallbackHubCatalog({ allowTools, prefixes, now, warning })
  }
}

export function getHubPolicy(deps: PanelServiceDeps, cwd: string): HubPolicyView {
  const workspaceKey = workspaceKeyOf(cwd)
  const resolved: ResolvedHubPolicy = readHubPolicy(deps.store, workspaceKey, (message) => console.warn(message))
  const snapshot = hubPolicyCatalogSnapshot(deps, resolved.tools, resolved.prefixes)
  return {
    workspaceKey,
    tools: [...resolved.tools],
    prefixes: [...resolved.prefixes],
    source: resolved.source,
    locked: [...LOCKED_HUB_TOOLS],
    defaults: { tools: [...DEFAULT_HUB_TOOLS], prefixes: [...DEFAULT_HUB_PREFIXES] },
    catalog: snapshot.groups,
    catalogMeta: snapshot.meta,
    stale: snapshot.stale,
  }
}

export async function cleanupStaleHubPolicy(deps: PanelServiceDeps, cwd: string): Promise<MutationResult> {
  const workspaceKey = workspaceKeyOf(cwd)
  const resolved: ResolvedHubPolicy = readHubPolicy(deps.store, workspaceKey, (message) => console.warn(message))
  // On DSH 0.3, lease the host's default preset scope when available so cleanup
  // sees preset-mounted tools (`web_search`, `pwsh`, `document_*`, etc.) even
  // when no agent session is currently live.
  let presetLease: { key?: unknown; [Symbol.asyncDispose]?: () => Promise<void> } | undefined
  try {
    const presets = (deps.ctx as unknown as { get?: (name: string) => unknown } | undefined)?.get?.('agentPresets') as {
      defaultId?: string
      acquireScope?: (id?: string) => Promise<{ key?: unknown; [Symbol.asyncDispose]?: () => Promise<void> }>
    } | undefined
    if (presets && typeof presets.acquireScope === 'function') {
      presetLease = await presets.acquireScope(presets.defaultId)
    }
  } catch { /* best-effort: fall back to global + live agents */ }
  let runtimeNames: string[]
  try {
    runtimeNames = runtimeHubTools(deps, presetLease?.key ? [presetLease.key] : []).map((tool) => tool.name)
  } catch (error) {
    return {
      status: 'error',
      message: `动态目录不可用，无法判断失效条目：${String(error instanceof Error ? error.message : error).slice(0, 160)}`,
    }
  } finally {
    const disposeLease = presetLease?.[Symbol.asyncDispose]
    if (typeof disposeLease === 'function') {
      try { await disposeLease.call(presetLease) } catch { /* ignore release failure */ }
    }
  }
  const cleaned = cleanStaleHubPolicy({ allowTools: resolved.tools, prefixes: resolved.prefixes, runtimeNames })
  if (cleaned.removed === 0) return { status: 'ok', message: '没有失效条目需要清理。' }
  try {
    await writeHubPolicy(deps.store, workspaceKey, cleaned.tools, cleaned.prefixes)
  } catch (error) {
    return { status: 'error', message: `清理失效条目失败：${String(error).slice(0, 160)}` }
  }
  const preview = cleaned.removedNames.slice(0, 5).join('、') + (cleaned.removedNames.length > 5 ? '…' : '')
  return {
    status: 'ok',
    message: `已清理 ${cleaned.removed} 个失效条目（${preview}）并保存。`
      + (resolved.source === 'default' ? '原为内置默认，本次已写入工作区自定义白名单。' : ''),
  }
}

export async function setHubPolicy(deps: PanelServiceDeps, cwd: string, patch: HubPolicyPatch): Promise<MutationResult> {
  const workspaceKey = workspaceKeyOf(cwd)
  if (patch.reset) {
    try {
      await resetHubPolicy(deps.store, workspaceKey)
    } catch (error) {
      return { status: 'error', message: `恢复默认失败：${String(error).slice(0, 160)}` }
    }
    return { status: 'ok', message: '已恢复内置默认白名单（下一个工具调用即生效）。' }
  }
  const tools = Array.isArray(patch.tools) ? patch.tools : undefined
  const prefixes = Array.isArray(patch.prefixes) ? patch.prefixes : undefined
  if (!tools || !prefixes) {
    return { status: 'error', message: '保存白名单需要同时提供 tools 与 prefixes 两个列表。' }
  }
  try {
    await writeHubPolicy(deps.store, workspaceKey, tools, prefixes)
  } catch (error) {
    return { status: 'error', message: `保存失败：${String(error).slice(0, 160)}` }
  }
  return { status: 'ok', message: '白名单已保存（下一个工具调用即生效）。' }
}

export function getModelDefaults(deps: PanelServiceDeps, cwd: string): ModelDefaultsView {
  return readModelDefaults(deps.store, workspaceKeyOf(cwd))
}

export async function setModelDefaults(
  deps: PanelServiceDeps,
  cwd: string,
  patch: { hub?: ModelSelection | null; branch?: ModelSelection | null; reset?: boolean },
): Promise<MutationResult> {
  const workspaceKey = workspaceKeyOf(cwd)
  const hub = patch?.hub === null ? null : (patch?.hub ?? undefined)
  const branch = patch?.branch === null ? null : (patch?.branch ?? undefined)
  if (!patch?.reset && hub === undefined && branch === undefined) {
    return { status: 'error', message: '没有要保存的默认模型。' }
  }
  if (deps.ctx) {
    if (hub) {
      const validated = await validateReasoningEffort(deps.ctx, hub)
      if (!validated.ok) return { status: 'error', message: '中枢默认模型：' + validated.message }
    }
    if (branch) {
      const validated = await validateReasoningEffort(deps.ctx, branch)
      if (!validated.ok) return { status: 'error', message: '分支默认模型：' + validated.message }
    }
  }
  try {
    const saved = await writeModelDefaults(deps.store, workspaceKey, {
      ...(patch?.reset ? { reset: true } : { hub, branch }),
    })
    const hubName = saved.hub ? `${saved.hub.provider}/${saved.hub.model}` : '跟随宿主默认'
    const branchName = saved.branch ? `${saved.branch.provider}/${saved.branch.model}` : '跟随话题集/中枢/宿主默认'
    return {
      status: 'ok',
      message: patch?.reset
        ? '已恢复默认设置（中枢/分支会话跟随既有链路）。'
        : `默认模型已保存：中枢会话 ${hubName}；分支会话 ${branchName}。`,
    }
  } catch (error) {
    return { status: 'error', message: `保存默认模型失败：${String(error).slice(0, 160)}` }
  }
}

export async function getModelReasoning(
  deps: PanelServiceDeps,
  provider: string,
  model: string,
): Promise<{
  provider: string
  model: string
  known: boolean
  efforts: ReasoningEffortInfo[]
  defaultEffort?: string
}> {
  const known = deps.ctx ? await resolveModelReasoning(deps.ctx, provider, model) : undefined
  return {
    provider,
    model,
    known: known !== undefined,
    efforts: known?.efforts ?? [],
    ...(known?.defaultEffort ? { defaultEffort: known.defaultEffort } : {}),
  }
}

export async function listAgentPresets(deps: PanelServiceDeps): Promise<AgentPresetView[]> {
  const ctx = deps.ctx
  if (!ctx) return []
  try {
    const service = ctx.get('agentPresets') as {
      list?(): Promise<Array<{ id: string; name?: string; description?: string; broken?: string }>>
      defaultId?: string
    } | undefined
    if (!service || typeof service.list !== 'function') return []
    const rows = await service.list()
    const defaultId = service.defaultId
    return rows.map((row) => ({
      id: row.id,
      ...(row.name ? { name: row.name } : {}),
      ...(row.description ? { description: row.description } : {}),
      isDefault: row.id === defaultId,
    }))
  } catch (error) {
    console.warn('supermemory: agent preset roster unavailable: ' + String(error).slice(0, 160))
    return []
  }
}

export async function listModelCatalog(deps: PanelServiceDeps): Promise<ModelCatalogView> {
  const ctx = deps.ctx
  if (!ctx) return { providers: [], models: [] }
  try {
    return await enumerateModels(ctx)
  } catch (error) {
    console.warn('supermemory: model catalog unavailable: ' + String(error).slice(0, 160))
    return { providers: [], models: [] }
  }
}

export async function listPermissions(deps: PanelServiceDeps): Promise<PermissionCatalogView> {
  const ctx = deps.ctx
  if (!ctx) return { options: [], defaultPreset: '' }
  try {
    const service = ctx.get('permissionPresets') as
      | { catalog?(): PermissionCatalogView }
      | undefined
    if (!service || typeof service.catalog !== 'function') return { options: [], defaultPreset: '' }
    return service.catalog()
  } catch (error) {
    console.warn('supermemory: permission catalog unavailable: ' + String(error).slice(0, 160))
    return { options: [], defaultPreset: '' }
  }
}
