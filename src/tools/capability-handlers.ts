/**
 * Execution and rendering handlers for workspace & capability tools:
 * `memory_scan`, `memory_export`, `memory_ui`, and `memory_toolize`.
 * @module supermemory/tools/capability-handlers
 */
import type { Context } from '@deepseek-ai/cordis'
import { workspaceKeyOf } from '../store.ts'
import type { ToolExec, ToolsDeps } from '../tools.ts'

export async function executeScan(deps: ToolsDeps, exec: ToolExec) {
  const cwd = exec.agent?.session?.header?.cwd
  if (!cwd) return { status: 'error' as const, message: '无法确定当前工作区。' }
  try {
    const { scanWorkspace, filemapEntries } = await import('../filemap.ts')
    const result = await scanWorkspace(deps.store, cwd)
    const total = filemapEntries(deps.store, workspaceKeyOf(cwd)).length
    return { status: 'scanned' as const, scanned: result.scanned, added: result.added, stale: result.stale, total }
  } catch (error) {
    return { status: 'error' as const, message: `扫描失败：${String(error).slice(0, 200)}` }
  }
}

export async function executeExport(deps: ToolsDeps, exec: ToolExec) {
  const cwd = exec.agent?.session?.header?.cwd
  if (!cwd) return { status: 'error' as const, message: '无法确定当前工作区。' }
  try {
    const { writeFileSync } = await import('node:fs')
    const { buildExport } = await import('../export.ts')
    const workspaceKey = workspaceKeyOf(cwd)
    const activeTopicSetId = deps.store.routing.get(String(exec.agent?.id ?? ''))?.activeTopicSetId
    const result = buildExport(deps.store, workspaceKey, activeTopicSetId)
    const target = `${cwd.replace(/[\\/]+$/, '')}/.supermemory-export.md`
    writeFileSync(target, result.text, 'utf8')
    return { status: 'exported' as const, path: target, memories: result.memories, requirements: result.requirements, files: result.files }
  } catch (error) {
    return { status: 'error' as const, message: `导出失败：${String(error).slice(0, 200)}` }
  }
}

export async function executeUi(exec: ToolExec) {
  const { getWebui } = await import('../webui.ts')
  const webui = getWebui()
  if (!webui?.enabled) {
    return {
      status: 'unavailable' as const,
      message: '管理台未启用（ui.enabled=false）。可用 /memory 命令族替代。',
    }
  }
  const cwd = exec.agent?.session?.header?.cwd
  const sessionId = String(exec.agent?.id ?? '') || undefined
  return {
    status: 'ready' as const,
    url: webui.url(sessionId, cwd ? workspaceKeyOf(cwd) : undefined),
    port: webui.port,
  }
}

export function renderToolizeOutput(_args: unknown, value: unknown): Array<{ type: 'text'; text: string }> {
  const v = value as {
    status: string
    proposals?: Array<{ name: string; description: string; entryDraft?: string }>
    units?: Array<{
      name: string; logicalName?: string; kind: string; badges?: string[]; version?: number
      loadCount?: number; runCount?: number; loadsToRuns?: number; successRate?: number
      lastStatus?: string; entry?: string; entryDraft?: string; notes?: string[]
    }>
    tool?: string
    message?: string
    entryDraft?: boolean
    archived?: Array<{ name: string; root: string; archivePath: string }>
    archivedCount?: number
    archivedSkills?: number
    retiredUnits?: number
    retiredUnitNames?: string[]
    retiredComposites?: number
    clearedProposals?: number
    prunedSignals?: number
    pendingBefore?: number
    pendingAfter?: number
    expiredProposals?: number
    retired?: string[]
    builtin?: {
      seeded: string[]; upgraded: string[]; current: string[]; localNewer: string[]
      health: Array<{
        name: string; builtin?: boolean; builtinVersion?: number; version?: number; entry?: string
        runCount?: number; loadCount?: number; loadsToRuns?: number; successRate?: number
        useCount?: number; successCount?: number; failCount?: number; consecutiveFailures?: number
        lastStatus?: string; docMissing?: boolean; scopeMissing?: boolean; live?: boolean; notes?: string[]
      }>
    }
  }
  if (v.status === 'refreshed') {
    const b = v.builtin
    const parts: string[] = [v.message ?? '已刷新内置能力。']
    if (b) {
      if (b.seeded.length) parts.push('播种：' + b.seeded.join('、'))
      if (b.upgraded.length) parts.push('升级：' + b.upgraded.join('、'))
      if (b.current.length) parts.push('已最新：' + b.current.join('、'))
      if (b.localNewer.length) parts.push('现场更新（保留）：' + b.localNewer.join('、'))
      for (const h of b.health) {
        const head = '- ' + h.name + (h.builtin ? '（内置）' : '') + ' v' + (h.version ?? 0)
          + '：执行 ' + (h.runCount ?? h.useCount ?? 0) + ' / 加载 ' + (h.loadCount ?? 0)
          + '（转化率 ' + (h.loadsToRuns ?? 0) + '，成功率 ' + (h.successRate ?? 0) + '，连续失败 ' + (h.consecutiveFailures ?? 0) + '）'
        parts.push(head + (h.notes && h.notes.length ? '\n  ' + h.notes.join('\n  ') : ''))
      }
    }
    return [{ type: 'text', text: parts.join('\n') }]
  }
  if (v.status === 'cleaned') {
    const archived = (v.archived ?? [])
    const counts: string[] = []
    const skillCount = v.archivedSkills ?? v.archivedCount ?? archived.length
    if (skillCount > 0) counts.push('归档壳子 skill ' + skillCount + ' 个')
    if ((v.retiredUnits ?? 0) > 0) counts.push('退役已收编壳子单元 ' + (v.retiredUnits ?? 0) + ' 个' + (v.retiredUnitNames?.length ? '（' + v.retiredUnitNames.join('、') + '）' : ''))
    if ((v.retiredComposites ?? 0) > 0) counts.push('退役历史工具序列行 ' + (v.retiredComposites ?? 0) + ' 个' + (v.retired?.length ? '（' + v.retired.join('、') + '）' : ''))
    if ((v.clearedProposals ?? 0) > 0) counts.push('清空待处理提案 ' + (v.clearedProposals ?? 0) + ' 条')
    if ((v.expiredProposals ?? 0) > 0) counts.push('过期提案 ' + (v.expiredProposals ?? 0) + ' 条')
    if ((v.prunedSignals ?? 0) > 0) counts.push('清理宽泛序列信号 ' + (v.prunedSignals ?? 0) + ' 条')
    const head = counts.length > 0 ? '已清理：' + counts.join('；') + '。' : '没有需要清理的自动生成物（人工/manual 能力与知识面未改动）。'
    const tail = 'pending ' + (v.pendingBefore ?? 0) + ' → ' + (v.pendingAfter ?? 0)
    const lines = archived.map((entry) => '- ' + entry.name + ' → ' + entry.archivePath + '（原根：' + entry.root + '）')
    return [{ type: 'text', text: [head + ' ' + tail, ...(lines.length > 0 ? ['归档明细（未删除，可在 <skills 根>-archive 回滚；manifest 已记录原名/时间/原因）：', ...lines] : [])].join('\n') }]
  }
  if (v.status === 'listed') {
    const proposals = (v.proposals ?? []).map((p) => '- ' + p.name + '：' + p.description + (p.entryDraft ? '（入口草稿 ' + p.entryDraft + '，未验证）' : '（仅知识）'))
    const units = (v.units ?? []).map((u) => '- ' + u.name + ' [' + (u.kind === 'knowledge' ? '仅知识' : u.kind === 'capability' ? '可执行' : '提案') + ']'
      + (u.badges ?? []).map((badge) => ' [' + badge + ']').join('')
      + ' v' + (u.version ?? 1) + '：执行 ' + (u.runCount ?? 0) + ' / 加载 ' + (u.loadCount ?? 0)
      + '（转化率 ' + (u.loadsToRuns ?? 0) + '，成功率 ' + (u.successRate ?? 0) + '）'
      + (u.lastStatus ? '，最后 ' + u.lastStatus : '') + (u.entry ? '，入口 ' + u.entry : '')
      + (u.entryDraft ? '，入口草稿 ' + u.entryDraft + '（未验证）' : ''))
    const parts: string[] = []
    if (proposals.length > 0) parts.push('待接受提案：\n' + proposals.join('\n'))
    if (units.length > 0) parts.push('能力（知识面 + 执行面）：\n' + units.join('\n'))
    return [{ type: 'text', text: parts.length > 0 ? parts.join('\n\n') : '（没有待接受提案，也没有已注册的能力或知识草稿）' }]
  }
  if (v.status === 'accepted') return [{ type: 'text', text: '已接受提案：' + (v.tool ?? '') + '。' + (v.entryDraft ? '入口草稿未验证：请在面板点「启用执行」后才会 runnable=true。' : '已创建仅知识能力。') }]
  if (v.status === 'registered') return [{ type: 'text', text: v.message ?? ('已注册能力 ' + (v.tool ?? '') + '。') }]
  if (v.status === 'declined') return [{ type: 'text', text: '已拒绝该提案。' }]
  if (v.status === 'none') return [{ type: 'text', text: '（没有待接受的提案）' }]
  return [{ type: 'text', text: v.message ?? '操作失败。' }]
}

export async function executeToolize(
  ctx: Context,
  deps: ToolsDeps,
  args: {
    accept?: boolean
    decline?: boolean
    register?: boolean
    skill?: boolean
    body?: string
    whenToUse?: string
    enabled?: boolean
    name?: string
    title?: string
    description?: string
    entry?: string
    doc?: string
    scope?: string
    runnable?: boolean
    dryRunArg?: string
    writeConfirm?: boolean
    tags?: string[]
    refreshBuiltin?: boolean
    cleanup?: boolean
    changelog?: string
  },
  exec: ToolExec,
) {
  const { store } = deps
  const cwd = exec.agent?.session?.header?.cwd
  const workspaceKey = cwd ? workspaceKeyOf(cwd) : undefined
  const {
    capabilityRows, capabilityHealthOf, capabilityLogicalName, capabilityToolName, isShellUnit,
    mergeBuiltinCapabilities, registerCapability, registerCapabilityTool, liveCapabilityNames,
    setCapabilityEnabled, acceptProposal, declineProposal, pendingProposalsOf,
  } = await import('../capability.ts')

  if (args.refreshBuiltin) {
    const report = await mergeBuiltinCapabilities(store, { logger: deps.logger })
    for (const changed of report.changed) {
      const current = capabilityRows(store).find((entry) => entry.record.name === changed.record.name)
      if (current && current.record.kind === 'capability' && current.record.entry && current.record.runnable !== false) {
        try { await registerCapabilityTool(ctx, store, current, current.row.workspaceKey) } catch { /* boot re-registers */ }
      }
    }
    const health = capabilityHealthOf(store, workspaceKey)
    const otherWorkspace = Math.max(0, capabilityRows(store).filter((entry) => entry.record.kind !== 'proposal').length - health.length)
    deps.logger.info('supermemory: refresh-builtin (seeded ' + report.seeded.length + ', upgraded ' + report.upgraded.length + ', current ' + report.current.length + ')')
    return {
      status: 'refreshed' as const,
      message: '内置能力已刷新：播种 ' + report.seeded.length + '、升级 ' + report.upgraded.length + '、已最新 ' + report.current.length + '、现场更新保留 ' + report.localNewer.length + '。'
        + (otherWorkspace > 0 ? '另有 ' + otherWorkspace + ' 个能力属于其他工作区，本工作区不暴露。' : ''),
      builtin: {
        seeded: report.seeded,
        upgraded: report.upgraded,
        current: report.current,
        localNewer: report.localNewer,
        health: health.map((h) => ({
          name: h.name,
          kind: h.kind,
          builtin: h.builtin,
          ...(h.builtinVersion !== undefined ? { builtinVersion: h.builtinVersion } : {}),
          version: h.version,
          entry: h.entry,
          ...(h.entryDraft ? { entryDraft: h.entryDraft } : {}),
          entryVerified: h.entryVerified,
          runCount: h.runCount,
          loadCount: h.loadCount,
          loadsToRuns: h.loadsToRuns,
          successRate: h.successRate,
          useCount: h.runCount,
          successCount: h.successCount,
          failCount: h.failCount,
          consecutiveFailures: h.consecutiveFailures,
          ...(h.lastStatus ? { lastStatus: h.lastStatus } : {}),
          docMissing: h.docMissing,
          scopeMissing: h.scopeMissing,
          live: h.live,
          notes: h.notes,
        })),
      },
    }
  }

  if (args.cleanup) {
    const { cleanupToolize } = await import('../toolize.ts')
    const { discoverSkillRoots } = await import('../skill-forge.ts')
    const result = await cleanupToolize({
      store,
      roots: discoverSkillRoots({ store, cwd, dshHome: process.env.DSH_HOME }),
      dropPending: true,
    })
    deps.logger.info('supermemory: cleanup retired ' + result.retiredCount + ' legacy sequence row(s), cleared '
      + result.clearedProposals + ' proposal(s), archived ' + result.archivedCount + ' shell skill(s)')
    return {
      status: 'cleaned' as const,
      message: '已清理：退役历史工具序列行 ' + result.retiredCount + '，清空待处理提案 ' + result.clearedProposals
        + '，归档壳子 skill ' + result.archivedCount + '（扫描 ' + result.scannedSkills + ' 个文件）。',
      archived: result.archived.map((entry) => ({ name: entry.name, root: entry.root, archivePath: entry.archivePath })),
      archivedCount: result.archivedCount,
      archivedSkills: result.archivedCount,
      retiredUnits: result.retiredShellUnits,
      retiredUnitNames: result.retiredShellNames,
      retiredComposites: result.retiredCount,
      clearedProposals: result.clearedProposals,
      prunedSignals: result.prunedSignals,
      pendingBefore: result.pendingBefore,
      pendingAfter: result.pendingAfter,
      expiredProposals: result.expiredProposals,
      retired: result.retired.map((item) => item.name),
      archiveRoots: result.archiveRoots.map((root) => ({ root: root.root, scanned: root.scanned, archived: root.archived })),
    }
  }

  if (args.enabled !== undefined && args.name && !args.register && !args.accept && !args.decline && !args.refreshBuiltin
    && !args.body && !args.description && !args.entry && !args.skill) {
    const logical = capabilityLogicalName(String(args.name))
    const target = capabilityRows(store, workspaceKey).find((entry) => entry.record.name === logical || entry.id === String(args.name))
    if (!target) return { status: 'error' as const, message: '找不到该能力：' + args.name }
    const result = await setCapabilityEnabled(ctx, store, target.id, Boolean(args.enabled))
    if (result.status === 'error') return { status: 'error' as const, message: result.message }
    deps.logger.info('supermemory: capability ' + target.record.name + (args.enabled ? ' enabled' : ' disabled'))
    return { status: 'registered' as const, tool: target.record.name, message: result.message }
  }

  if (args.register) {
    if (!args.name || !args.description) {
      return { status: 'error' as const, message: 'register 需要 name 与 description（description 是模型路由依据，写清「何时用」）。' }
    }
    const wantKnowledge = args.skill === true || !args.entry
    const ws = workspaceKey ?? (args.scope ? workspaceKeyOf(args.scope) : undefined)
    const result = await registerCapability(ctx, store, {
      name: String(args.name),
      ...(args.title ? { title: args.title } : {}),
      description: String(args.description),
      ...(wantKnowledge ? {} : { entry: String(args.entry) }),
      ...(args.doc ? { doc: args.doc } : {}),
      ...(args.scope ? { scope: args.scope } : {}),
      ...(args.runnable !== undefined ? { runnable: args.runnable } : {}),
      ...(args.dryRunArg ? { dryRunArg: args.dryRunArg } : {}),
      ...(args.writeConfirm !== undefined ? { writeConfirm: args.writeConfirm } : {}),
      ...(args.tags ? { tags: args.tags } : {}),
      ...(args.body ? { body: args.body } : {}),
      ...(args.changelog ? { changelog: args.changelog } : {}),
      source: 'manual',
    }, ws)
    if (result.status === 'error') return { status: 'error' as const, message: result.message }
    deps.logger.info('supermemory: capability ' + result.name + ' registered via memory_toolize')
    return { status: 'registered' as const, tool: result.name, message: result.message }
  }

  const pending = pendingProposalsOf(store, workspaceKey)
  if (!args.accept && !args.decline) {
    const rows = capabilityRows(store, workspaceKey).filter((entry) => entry.record.kind !== 'proposal' && !isShellUnit(entry.record))
    const health = new Map(capabilityHealthOf(store, workspaceKey).map((row) => [row.id, row]))
    const units = rows.map((entry) => {
      const record = entry.record
      const h = health.get(entry.id)
      const name = record.kind === 'capability' ? capabilityToolName(record.name) : ('sm-' + record.name)
      const badges = [record.kind === 'capability' ? '可执行' : '仅知识', ...(record.source === 'auto' ? ['自动'] : []), ...(entry.record.entryDraft && !entry.record.entryVerified ? ['入口待验证'] : [])]
      return {
        id: entry.id,
        name,
        logicalName: record.name,
        kind: record.kind,
        title: record.title,
        description: record.description,
        badges,
        entry: record.entry,
        entryDraft: entry.record.entryDraft,
        entryVerified: entry.record.entryVerified,
        doc: record.doc,
        scope: record.scope,
        runnable: record.runnable !== false,
        enabled: record.enabled !== false,
        status: entry.row.status,
        version: record.version,
        loadCount: record.loadCount,
        runCount: record.runCount,
        loadsToRuns: h?.loadsToRuns ?? 0,
        successRate: h?.successRate ?? 0,
        successCount: record.successCount,
        failCount: record.failCount,
        consecutiveFailures: record.consecutiveFailures,
        ...(record.lastStatus ? { lastStatus: record.lastStatus } : {}),
        skillPath: record.skillPath,
        source: record.source,
        ...(record.taskKey ? { taskKey: record.taskKey } : {}),
        builtin: record.builtin,
        notes: h?.notes ?? [],
      }
    })
    return {
      status: 'listed' as const,
      proposals: pending.map((entry) => ({
        name: entry.record.name,
        title: entry.record.title,
        description: entry.record.description,
        version: entry.record.version,
        ...(entry.record.taskKey ? { taskKey: entry.record.taskKey } : {}),
        source: entry.record.source,
        entryDraft: entry.record.entryDraft,
        entryVerified: entry.record.entryVerified,
        ...(entry.record.expiresAt !== undefined ? { expiresAt: entry.record.expiresAt } : {}),
      })),
      units,
      capabilities: units.filter((unit) => unit.kind === 'capability').map((unit) => ({
        name: unit.name,
        logicalName: unit.logicalName,
        title: unit.title,
        entry: unit.entry,
        doc: unit.doc,
        scope: unit.scope,
        runnable: unit.runnable,
        dryRunArg: rows.find((entry) => entry.id === unit.id)?.record.dryRunArg,
        writeConfirm: Boolean(rows.find((entry) => entry.id === unit.id)?.record.writeConfirm),
        status: unit.status,
        useCount: unit.runCount,
        runCount: unit.runCount,
        loadCount: unit.loadCount,
        loadsToRuns: unit.loadsToRuns,
        version: unit.version,
        ...(unit.lastStatus ? { lastStatus: unit.lastStatus } : {}),
        live: liveCapabilityNames().includes(unit.name),
        entryDraft: unit.entryDraft,
        entryVerified: unit.entryVerified,
      })),
      skills: units.map((unit) => ({
        name: 'sm-' + unit.logicalName,
        title: unit.title,
        description: unit.description,
        version: unit.version,
        useCount: unit.loadCount,
        loadCount: unit.loadCount,
        enabled: unit.enabled,
        status: unit.status,
        path: unit.skillPath,
        source: unit.source,
        occurrences: 1,
      })),
    }
  }

  if (pending.length === 0) return { status: 'none' as const }
  const logical = args.name ? capabilityLogicalName(String(args.name)) : undefined
  const target = (logical ? pending.find((entry) => entry.record.name === logical) : undefined) ?? pending[0]
  if (args.decline) {
    const result = await declineProposal(store, target.id)
    if (result.status === 'error') return { status: 'error' as const, message: result.message }
    return { status: 'declined' as const }
  }
  const result = await acceptProposal(ctx, store, target.id)
  if (result.status === 'error') return { status: 'error' as const, message: result.message }
  deps.logger.info('supermemory: accepted proposal ' + (result.name ?? target.record.name))
  return { status: 'accepted' as const, ...(result.name ? { tool: result.name } : {}), message: result.message, entryDraft: Boolean(result.entryDraft) }
}
