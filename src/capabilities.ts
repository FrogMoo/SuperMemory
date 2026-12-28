/**
 * Branch capability profiles (R18, 需求④): the hub declares — BEFORE dispatching —
 * how much the branch may do, and the plugin enforces it through DSH's
 * per-agent tool restriction (`ctx.tools.restrict({ deny })` on the branch's
 * agent scope, from @deepseek-ai/dsh-tools).
 *
 * The deny lists are the durable, script-visible contract: the same profile is
 * written into the branch's first message by `src/script-delegation.ts`, so the
 * model sees the boundary even when a deployment's tool registry cannot be
 * restricted (older host, fake context, unsupported service).
 * @module supermemory/capabilities
 */

/** The four capability profiles `memory_dispatch` accepts. */
export type CapabilityProfile = 'read' | 'read-write' | 'full' | 'minimal'

/** Anything that is not one of the profiles falls back to the default. */
export const DEFAULT_CAPABILITY: CapabilityProfile = 'read-write'

/** Tools a minimal branch keeps (plus every `memory_*` tool). */
export const MINIMAL_ALLOWED: readonly string[] = Object.freeze(['read', 'send_message', 'wait_agent'])

/** A profile resolved to wire/description/deny facts. */
export interface ResolvedCapability {
  profile: CapabilityProfile
  /** Global tool names removed for the branch scope (empty = unrestricted). */
  deny: readonly string[]
  /** Short label used in the dispatch script and receipts. */
  label: string
  /** One-sentence explanation of what the branch may and may not do. */
  description: string
}

/** Reserved PTC program entry; `tools.restrict()` forbids naming it directly. */
const PTC_PROGRAM_ENTRY = 'run_code'

/**
 * The static vocabulary. `minimal` denies everything the other profiles deny
 * (an exhaustive deny list is impossible without the live registry, so the
 * restriction step below additionally removes every visible tool that is not
 * on {@link MINIMAL_ALLOWED} or `memory_*`).
 */
export const CAPABILITY_PROFILES: Readonly<Record<CapabilityProfile, ResolvedCapability>> = Object.freeze({
  minimal: Object.freeze({
    profile: 'minimal',
    deny: Object.freeze([
      'write', 'edit', 'str_replace_editor', 'apply_patch', 'bash', 'pwsh',
      'terminal_open', 'terminal_send', 'terminal_read', 'terminal_close', 'terminal_signal', 'terminal_list',
      'job_kill', 'job_output', 'job_list', 'memory_dispatch',
      'web_search', 'web_fetch', 'subagent', 'subagent_fork', 'interrupt_agent', 'list_subagent_models',
      'present', 'todo_write',
      'glob', 'grep', 'read_image',
      'document_render', 'document_convert', 'document_recalculate',
      'create_goal', 'update_goal', 'get_goal',
      'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update',
      'schedule_create', 'schedule_edit',
      'inspect', 'cordis_inspect', 'plugin_manager',
      'session_search', 'session_trace', 'session_event_search', 'session_event_trace', 'session_event_read',
      'session_send_message', 'load_workspace_dependencies',
    ]),
    label: '最小（只读文件 + 记忆/汇总）',
    description: '只能 read 文件与调用 memory_* / send_message / wait_agent，不能写文件、不能执行命令、不能继续派发',
  }),
  read: Object.freeze({
    profile: 'read',
    deny: Object.freeze([
      'write', 'edit', 'str_replace_editor', 'apply_patch', 'bash', 'pwsh',
      'terminal_open', 'terminal_send', 'terminal_read', 'terminal_close', 'terminal_signal',
      'job_kill', 'job_output', 'job_list', 'memory_dispatch',
      'document_convert', 'document_recalculate',
      'plugin_manager',
      'session_send_message', 'load_workspace_dependencies',
    ]),
    label: '只读审阅',
    description: '可读文件、检索记忆、汇报结果；不能写文件、不能执行 shell/终端命令、不能继续派发',
  }),
  'read-write': Object.freeze({
    profile: 'read-write',
    deny: Object.freeze([
      'bash', 'pwsh', 'apply_patch',
      'terminal_open', 'terminal_send', 'terminal_read', 'terminal_close', 'terminal_signal',
      'plugin_manager',
    ]),
    label: '读写代码（无命令）',
    description: '可读改文件（write/edit），不能执行 shell/终端命令；需要跑命令时请让中枢用 full 派发',
  }),
  full: Object.freeze({
    profile: 'full',
    deny: Object.freeze([]),
    label: '完全能力',
    description: '与中枢一致：可读改文件、执行命令（含 shell/终端）',
  }),
})

/**
 * Resolve an untrusted profile name (`memory_dispatch.capabilities`).
 * Unknown/omitted values resolve to the default (`read-write`).
 */
export function resolveCapabilities(name: unknown): ResolvedCapability {
  const raw = typeof name === 'string' ? name.trim().toLowerCase() : ''
  const profile = raw in CAPABILITY_PROFILES ? raw as CapabilityProfile : DEFAULT_CAPABILITY
  return CAPABILITY_PROFILES[profile]
}

/** The structural slice of `ctx.tools` the restriction needs. */
export interface CapabilityTools {
  restrict(filter: { allow?: readonly string[]; deny?: readonly string[] }): () => void
  // --- INTERNAL HOST CONTRACT (best-effort, NOT public API) -----------------
  // DSH 0.3.0-rc.2 `ToolsService` declares `registrations` and `names()` as
  // TypeScript-private members (dsh-tools/src/index.ts:138,329); they happen to
  // be ordinary JS fields at runtime, which is the only reason this inventory
  // sees through a PTC root. They are deliberately optional and every caller
  // keeps the public fallback chain (`getAll` -> `definitions` -> static deny);
  // a host that renames or `#private`s them degrades, it does not break.
  /** DSH 0.3+: underlying registrations before a PTC root collapses them to `run_code`. */
  registrations?: { getAll?(scope?: unknown): readonly { name: string }[] }
  /** DSH 0.3+: scope-visible known/restrictable names (works on both native and PTC roots). */
  names?(scope?: unknown): { restrictable?: Iterable<string>; known?: Iterable<string> }
  getAll?(scope?: unknown): readonly { name: string }[]
  definitions?(scope?: unknown): readonly { name: string }[]
}

/** Which host projection answered the tool inventory (diagnostics + tests). */
export type CapabilityInventoryPath = 'registrations' | 'names' | 'getAll' | 'definitions' | 'none'

/** Outcome of applying one profile to one agent scope (never throws). */
export interface CapabilityApplyResult {
  status: 'applied' | 'unsupported' | 'failed'
  profile: CapabilityProfile
  /** Names actually denied (the intersection with the live registry when known). */
  denied: readonly string[]
  /** Present for `failed`: the caught error text. */
  message?: string
  /** Which inventory source was used (absent when no registry answered). */
  inventory?: CapabilityInventoryPath
}

/**
 * Recover the names a failed `tools.restrict()` refused.
 *
 * The registry's message names every unknown/scope-local tool in the first
 * segment (`… names unknown global tool "a", "b"; known global tools: …`).
 * Parsing it is preferable to dropping the whole profile: one scope-local name
 * (a preset that registers `bash` itself) would otherwise lift every
 * restriction on the branch.
 */
function refusedNames(message: string): string[] {
  const head = message.split(/;\s*known\s+(?:global|inherited)\s+tools:/i)[0] ?? ''
  return [...head.matchAll(/"([^"]+)"/g)].map((match) => match[1]).filter(Boolean)
}

/** A tool the minimal profile keeps: `memory_*` plus the explicit allow list. */
function minimalAllowed(name: string): boolean {
  return name.startsWith('memory_') || MINIMAL_ALLOWED.includes(name)
}

/** Probe the inventory sources this `ctx.tools` surface exposes, in read order. */
export function capabilityInventoryPaths(service: unknown): CapabilityInventoryPath[] {
  const tools = service as CapabilityTools | undefined
  if (!tools || typeof tools !== 'object') return []
  const paths: CapabilityInventoryPath[] = []
  if (typeof tools.registrations?.getAll === 'function') paths.push('registrations')
  if (typeof tools.names === 'function') paths.push('names')
  if (typeof tools.getAll === 'function') paths.push('getAll')
  if (typeof tools.definitions === 'function') paths.push('definitions')
  return paths
}

/**
 * Enumerate the underlying tool names visible to `agent` without letting a
 * DSH 0.3 PTC root collapse the inventory to `[run_code]`.
 */
function knownToolNames(service: CapabilityTools, agent: unknown): { names: Set<string>; path: CapabilityInventoryPath } | undefined {
  try {
    if (typeof service.registrations?.getAll === 'function') {
      const rows = service.registrations.getAll(agent)
      if (Array.isArray(rows)) {
        const names = rows.map((row) => String(row?.name ?? '')).filter(Boolean)
        if (names.length > 0) return { names: new Set(names), path: 'registrations' }
      }
    }
  } catch { /* fall through */ }
  try {
    if (typeof service.names === 'function') {
      const info = service.names(agent)
      const source = info?.restrictable ?? info?.known
      if (source) {
        const names = [...source].map((name) => String(name ?? '')).filter(Boolean)
        if (names.length > 0) return { names: new Set(names), path: 'names' }
      }
    }
  } catch { /* fall through */ }
  try {
    const viaGetAll = typeof service.getAll === 'function'
    const rows = viaGetAll
      ? service.getAll!(agent)
      : (typeof service.definitions === 'function' ? service.definitions(agent) : undefined)
    if (Array.isArray(rows)) {
      const names = rows.map((row) => String(row?.name ?? '')).filter(Boolean)
      // Under a PTC root without `registrations`/`names`, `getAll(agent)` returns
      // only `run_code`. Intersecting with `Set(['run_code'])` would silently drop
      // every restriction, so fall back to the static deny list instead.
      if (names.length === 1 && names[0] === PTC_PROGRAM_ENTRY) return undefined
      return { names: new Set(names), path: viaGetAll ? 'getAll' : 'definitions' }
    }
  } catch { /* no projection: fall back to the static list */ }
  return undefined
}

/**
 * Restrict one branch agent scope to a profile.
 *
 * DSH's `tools.restrict()` rejects unknown names outright (it validates against
 * the scope's restrictable set), so the static deny list is intersected with the
 * names the live registry reports through `definitions(agent)`. Without that
 * projection the raw list is attempted and a rejection is reported, never
 * thrown: capability degradation must not lose a dispatch that is already
 * recorded.
 *
 * @param tools - `agentCtx.tools` of the branch's creation/resume scope.
 * @param agent - the branch Agent (definitions' viewing scope).
 * @param resolved - profile from {@link resolveCapabilities}.
 * @param logger - warning sink; `applied`/`unsupported` log nothing.
 */
export function applyCapabilities(
  tools: unknown,
  agent: unknown,
  resolved: ResolvedCapability,
  logger?: { warn: (msg: string) => void },
): CapabilityApplyResult {
  if (resolved.deny.length === 0 && resolved.profile === 'full') {
    return { status: 'applied', profile: resolved.profile, denied: [] }
  }
  const service = tools as CapabilityTools | undefined
  if (!service || typeof service.restrict !== 'function') {
    // No tool service on this scope (older host / fake context): the script
    // still states the boundary, so this is a documented degradation.
    return { status: 'unsupported', profile: resolved.profile, denied: [] }
  }
  const known = knownToolNames(service, agent)
  const inventory = known?.path
  let deny: string[]
  if (resolved.profile === 'minimal') {
    // "Deny everything except" needs the live inventory; without it the static
    // list still removes every capability the profiles know about. Never name
    // `run_code`: DSH's `tools.restrict()` forbids restricting the PTC entry
    // itself and instead filters the underlying tools bound inside `run_code`.
    deny = (known ? [...known.names].filter((name) => !minimalAllowed(name)) : [...resolved.deny])
      .filter((name) => name !== PTC_PROGRAM_ENTRY)
  } else {
    deny = (known ? resolved.deny.filter((name) => known.names.has(name)) : [...resolved.deny])
      .filter((name) => name !== PTC_PROGRAM_ENTRY)
  }
  if (deny.length === 0) {
    return { status: 'applied', profile: resolved.profile, denied: [], ...(inventory ? { inventory } : {}) }
  }
  try {
    service.restrict({ deny })
    return { status: 'applied', profile: resolved.profile, denied: deny, ...(inventory ? { inventory } : {}) }
  } catch (error) {
    // One bounded retry: remove the names the registry itself refused (a
    // scope-local registration is not restrictable) and keep the rest.
    const refused = new Set(refusedNames(String(error)))
    const retry = deny.filter((name) => !refused.has(name))
    if (refused.size > 0 && retry.length > 0 && retry.length < deny.length) {
      try {
        service.restrict({ deny: retry })
        return { status: 'applied', profile: resolved.profile, denied: retry, ...(inventory ? { inventory } : {}) }
      } catch { /* fall through to the reported failure */ }
    }
    const message = String(error).slice(0, 200)
    logger?.warn(`supermemory: 分支能力限制（${resolved.profile}）未生效：${message}`)
    return { status: 'failed', profile: resolved.profile, denied: [], message }
  }
}
