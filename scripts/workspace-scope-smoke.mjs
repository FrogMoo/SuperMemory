/**
 * workspace-scope-smoke — R50 统一能力的工作区隔离（A3 语义 + sm_cap_ 执行面）。
 *
 * W1 纯判定：scope/行级归属/全局/子目录包含。
 * W2 列表：capabilityRecordsOf / 面板 listTools / capabilityHealthOf 都只看本工作区。
 * W3 注册：同名能力在两个工作区各自一行，互不覆盖。
 * W4 执行面：跨工作区调用拒绝（不执行、不计数）；本工作区正常执行。
 * W5 重建：rebuildCapabilities 带行级归属注册；内置能力播种落到 scope 工作区。
 * W6 迁移：旧 capability 行（kind=composite + spec.kind=capability）保留归属并改名
 *      sm_cap_*；旧工具序列行退役且不注册。
 *
 * Usage: node scripts/workspace-scope-smoke.mjs
 */
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { delimiter } from 'node:path'

if (!process.execArgv.includes('--experimental-transform-types')) {
  const stubRoot = new URL('./__fixtures__/stub-node-modules', import.meta.url).pathname.replace(/^\/([A-Za-z]):/, '$1:')
  process.env.NODE_PATH = [process.env.NODE_PATH, stubRoot].filter(Boolean).join(delimiter)
  const child = spawnSync(process.execPath, ['--experimental-transform-types', process.argv[1], ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(child.status ?? 1)
}

const DSH_HOME = mkdtempSync(join(tmpdir(), 'sm-ws-r50-home-'))
process.env.DSH_HOME = DSH_HOME

const capability = await import('../src/capability.ts')
const { SupermemoryPanelService } = await import('../src/panel.ts')
const { workspaceKeyOf } = await import('../src/store.ts')

let passed = 0
const ok = (name) => { passed += 1; console.log('ok - ' + name) }

function table(seed = []) {
  const map = new Map(seed)
  return {
    get: (k) => map.get(k),
    keys: () => map.keys(),
    entries: () => map.entries(),
    get size() { return map.size },
    put: async (k, v) => { map.set(k, v) },
    update: async (k, fn) => { map.set(k, fn(map.get(k))) },
    delete: async (k) => map.delete(k),
  }
}
const fakeStore = (seed = {}) => ({
  toolMemory: table(seed.toolMemory ?? []),
  signals: table(seed.signals ?? []),
  dispatches: table(seed.dispatches ?? []),
  memories: table(),
  topicsets: table(),
  episodes: table(),
  requirements: table(),
  filemap: table(),
  routing: table(),
  hotcache: table(),
  memoryCollections: table(),
  hubs: table(seed.hubs ?? []),
  hubPolicies: table(),
  modelDefaults: table(),
  questions: table(),
  outbox: table(),
  meta: table(),
})

const base = mkdtempSync(join(tmpdir(), 'sm-ws-r50-'))
const dirA = join(base, 'workspace-a')
const dirB = join(base, 'workspace-b')
mkdirSync(join(dirA, '.git'), { recursive: true })
mkdirSync(join(dirB, '.git'), { recursive: true })
const WS_A = workspaceKeyOf(dirA)
const WS_B = workspaceKeyOf(dirB)

const ctxOf = () => {
  const captured = []
  return {
    captured,
    ctx: { tools: { register: (def, opts) => { captured.push({ def, opts }); return () => {} }, get: () => undefined } },
  }
}
const legacyCap = (name, scope, extra = {}) => ({
  kind: 'composite', workspaceKey: scope, title: name, tags: [], trigger: 'capability/' + name,
  description: name + ' 描述', entry: JSON.stringify({ name, kind: 'capability', description: name + ' 描述', entry: 'echo ' + name, scope, runnable: true, steps: [], parameters: [], version: 1, ...extra }),
  useCount: 2, status: 'active', createdAt: 1,
})

// ---- W1 纯判定 ----
{
  assert.equal(capability.capabilityAppliesToWorkspace({ scope: WS_A }, WS_A), true)
  assert.equal(capability.capabilityAppliesToWorkspace({ scope: WS_A }, WS_B), false, 'scope 指向别的工作区=不适用')
  assert.equal(capability.capabilityAppliesToWorkspace({ scope: WS_A }, WS_B, WS_B), true, '行级归属优先于 scope')
  assert.equal(capability.capabilityAppliesToWorkspace({}, WS_B), true, '无归属无 scope=全局能力')
  assert.equal(capability.capabilityAppliesToWorkspace({ scope: WS_A }, undefined), true, '无调用方工作区=不判定')
  assert.equal(capability.scopeContains(WS_A, join(WS_A, 'src')), true, '子目录在 scope 内')
  assert.equal(capability.scopeContains(WS_A, WS_B), false, '别的工作区在 scope 外')
  assert.equal(capability.scopeContains(undefined, WS_B), true, '无 scope=不限制')
  ok('W1 纯判定：scope/行级归属/全局/子目录包含')
}

// ---- W2 列表隔离 ----
{
  const store = fakeStore({
    toolMemory: [
      ['tm-a', legacyCap('sm_composite_scope_a', WS_A)],
      ['tm-b', legacyCap('sm_composite_scope_b', WS_B)],
      ['tm-global', { ...legacyCap('sm_composite_global', ''), workspaceKey: undefined }],
      ['tm-seq', { kind: 'composite', workspaceKey: WS_A, title: '序列', tags: [], trigger: 'ws/x/seq/a>b', description: 'd', entry: JSON.stringify({ name: 'sm_composite_seq', steps: [{ tool: 'a', arguments: {} }], parameters: [] }), useCount: 0, status: 'active', createdAt: 1 }],
    ],
  })
  const names = (ws) => capability.capabilityRecordsOf(store, ws).map((row) => row.spec.name).sort()
  assert.deepEqual(names(WS_A), ['global', 'scope-a'], 'A sees its own + the global capability')
  assert.deepEqual(names(WS_B), ['global', 'scope-b'])
  assert.equal(capability.capabilityRecordsOf(store).length, 3, '无工作区参数=全量')
  const panel = new SupermemoryPanelService(store)
  const viewsA = panel.listTools(dirA)
  assert.deepEqual(viewsA.filter((view) => view.kind === 'capability').map((view) => view.name).sort(), ['sm_cap_global', 'sm_cap_scope_a'])
  const viewsB = panel.listTools(dirB)
  assert.deepEqual(viewsB.filter((view) => view.kind === 'capability').map((view) => view.name).sort(), ['sm_cap_global', 'sm_cap_scope_b'])
  assert.deepEqual(capability.capabilityHealthOf(store, WS_A).map((row) => row.name).sort(), ['global', 'scope-a'])
  ok('W2 列表隔离：capabilityRecordsOf / 面板 listTools / capabilityHealthOf 只看本工作区')
}

// ---- W3 同名能力两个工作区各自一行 ----
{
  const store = fakeStore()
  const { ctx } = ctxOf()
  const a = await capability.registerCapability(ctx, store, { name: 'shared-cap', description: 'A 侧', entry: 'echo a', scope: dirA }, WS_A)
  const b = await capability.registerCapability(ctx, store, { name: 'shared-cap', description: 'B 侧', entry: 'echo b', scope: dirB }, WS_B)
  assert.equal(a.status, 'ok', a.message)
  assert.equal(b.status, 'ok', b.message)
  assert.notEqual(a.id, b.id, 'same logical name in two workspaces = two rows')
  assert.equal(store.toolMemory.size, 2)
  assert.deepEqual(capability.capabilityRecordsOf(store, WS_A).map((row) => row.spec.description), ['A 侧'])
  assert.deepEqual(capability.capabilityRecordsOf(store, WS_B).map((row) => row.spec.description), ['B 侧'])
  ok('W3 注册隔离：同名能力在两个工作区各自一行，互不覆盖')
}

// ---- W4 执行面跨工作区拒绝 ----
{
  const store = fakeStore()
  const { ctx, captured } = ctxOf()
  const reg = await capability.registerCapability(ctx, store, {
    name: 'gate-cap', description: '执行面门禁', entry: 'echo gate-ok', scope: dirA,
  }, WS_A)
  assert.equal(reg.status, 'ok')
  const def = captured.find((item) => item.def.name === 'sm_cap_gate_cap')?.def
  assert.ok(def, 'the execution face is registered as sm_cap_*')
  const here = await def.execute({}, { signal: new AbortController().signal, agent: { session: { header: { cwd: dirA } } } })
  assert.equal(here.status, 'completed', here.summary)
  const other = await def.execute({}, { signal: new AbortController().signal, agent: { session: { header: { cwd: dirB } } } })
  assert.equal(other.status, 'failed', 'a cross-workspace call is refused')
  const rec = capability.findCapabilityRow(store, { id: reg.id })
  assert.equal(rec.record.runCount, 1, 'the refused call is not counted')
  ok('W4 执行面：跨工作区调用拒绝且不计数，本工作区正常执行')
}

// ---- W5 重建带归属 + 内置播种 ----
{
  const store = fakeStore({
    toolMemory: [
      ['tm-a', legacyCap('sm_composite_scope_a', WS_A)],
      ['tm-b', legacyCap('sm_composite_scope_b', WS_B)],
    ],
  })
  const seen = []
  const { ctx } = ctxOf()
  const count = await capability.rebuildCapabilities(ctx, store, {
    register: async (_c, _s, entry, workspaceKey) => { seen.push({ name: entry.record.name, workspaceKey }); return () => {} },
  })
  assert.ok(count >= 2, 'rebuild registers active executable rows: ' + count)
  const a = seen.find((item) => item.name === 'scope-a')
  assert.equal(a && a.workspaceKey, WS_A, 'row-level ownership is passed to registration')
  const b = seen.find((item) => item.name === 'scope-b')
  assert.equal(b && b.workspaceKey, WS_B)
  assert.ok(!seen.some((item) => item.name.includes('composite')), 'no legacy sequence row is registered')
  const builtin = capability.capabilityRows(store).find((entry) => entry.record.name === 'git-sync-supermemory')
  assert.ok(builtin, 'builtin capability seeded')
  assert.equal(builtin.row.workspaceKey, workspaceKeyOf(capability.capabilityRows(store).find((e) => e.record.name === 'git-sync-supermemory').record.scope), 'builtin seeded to its scope workspace')
  ok('W5 重建：行级归属传给注册；内置能力播种到 scope 工作区；序列行永不注册')
}

// ---- W6 迁移保留归属 + 改名 ----
{
  const store = fakeStore({
    toolMemory: [
      ['tm-legacy', { ...legacyCap('sm_composite_legacy_cap', WS_A), useCount: 5 }],
      ['tm-seq', { kind: 'composite', workspaceKey: WS_A, title: '序列', tags: [], trigger: 'ws/a/seq/read>bash', description: 'd', entry: JSON.stringify({ name: 'sm_composite_legacy_seq', steps: [{ tool: 'read', arguments: {} }], parameters: [] }), useCount: 3, status: 'active', createdAt: 1 }],
    ],
  })
  const report = await capability.migrateCapabilities(store, { root: join(DSH_HOME, 'skills'), now: 1000 })
  assert.ok(report.migratedCapabilities >= 1)
  assert.equal(store.toolMemory.get('tm-legacy').workspaceKey, WS_A, 'workspace ownership survives migration')
  const rec = JSON.parse(store.toolMemory.get('tm-legacy').entry)
  assert.equal(rec.name, 'legacy-cap')
  assert.equal(rec.entry, 'echo sm_composite_legacy_cap')
  assert.equal(capability.capabilityToolName(rec.name), 'sm_cap_legacy_cap')
  assert.equal(store.toolMemory.get('tm-seq').status, 'retired', 'legacy sequence row retired')
  assert.equal(capability.capabilityRows(store).some((entry) => entry.record.name.includes('legacy-seq')), false, 'retired sequence is not a capability')
  ok('W6 迁移：旧能力保留归属并改名 sm_cap_*；旧序列行退役且不可见')
}

// ---- W7 DSH 0.3.x scoped include() 隔离 + roleGuard 跨工作区拒绝 + sm_cap_doc 隔离 ----
{
  const { roleGuardDecision } = await import('../src/role-guard.ts')
  const store = fakeStore({
    hubs: [['hub-a', { workspaceKey: WS_A, sessionId: 'hub-a', title: 'Hub A', source: 'manual', createdAt: 1, updatedAt: 1 }]],
  })
  const includedSources = []
  const ctx03 = {
    tools: {
      include: (source) => {
        includedSources.push(source)
        return () => {
          const index = includedSources.indexOf(source)
          if (index >= 0) includedSources.splice(index, 1)
        }
      },
      register: () => { throw new Error('DSH 0.3.x host should use tools.include() instead of tools.register()') },
    },
  }
  const regA = await capability.registerCapability(ctx03, store, {
    name: 'deploy-app', description: 'Deploy A', entry: 'echo deploy-a', scope: dirA,
  }, WS_A)
  const regB = await capability.registerCapability(ctx03, store, {
    name: 'deploy-app', description: 'Deploy B', entry: 'echo deploy-b', scope: dirB,
  }, WS_B)
  const regOnlyA = await capability.registerCapability(ctx03, store, {
    name: 'only-a', description: 'Only in A', entry: 'echo only-a', scope: dirA,
  }, WS_A)
  assert.equal(regA.status, 'ok')
  assert.equal(regB.status, 'ok')
  assert.equal(regOnlyA.status, 'ok')
  assert.equal(includedSources.length, 1, 'all capabilities mount through one scoped ToolSource')

  const source = includedSources[0]
  const branchA = { id: 'branch-a', session: { header: { cwd: dirA } } }
  const branchB = { id: 'branch-b', session: { header: { cwd: dirB } } }
  const hubA = { id: 'hub-a', session: { header: { cwd: dirA } } }
  const unknownAgent = { id: 'branch-unknown', session: { header: {} } }

  const namesA = source.getAll(branchA).map((def) => def.name).sort()
  const namesB = source.getAll(branchB).map((def) => def.name).sort()
  const namesHubA = source.getAll(hubA).map((def) => def.name)
  const namesUnknown = source.getAll(unknownAgent).map((def) => def.name)
  const namesGlobal = source.getAll(undefined).map((def) => def.name).sort()

  assert.deepEqual(namesA, ['sm_cap_deploy_app', 'sm_cap_only_a'], 'agent A sees only workspace A capabilities')
  assert.deepEqual(namesB, ['sm_cap_deploy_app'], 'agent B never sees workspace A only-a capability')
  assert.deepEqual(namesHubA, [], 'hub never sees sm_cap_* execution tools')
  assert.deepEqual(namesUnknown, [], 'agent without cwd never sees workspace-bound capabilities')
  assert.deepEqual(namesGlobal, ['sm_cap_deploy_app', 'sm_cap_only_a'], 'global unscoped view deduplicates same-name capabilities')

  // Same logical name resolves to the caller's own workspace definition.
  const runDeployA = await source.get('sm_cap_deploy_app', branchA).execute({}, { signal: new AbortController().signal, agent: branchA })
  const runDeployB = await source.get('sm_cap_deploy_app', branchB).execute({}, { signal: new AbortController().signal, agent: branchB })
  assert.equal(runDeployA.status, 'completed')
  assert.match(runDeployA.stdout, /deploy-a/)
  assert.equal(runDeployB.status, 'completed')
  assert.match(runDeployB.stdout, /deploy-b/)
  assert.equal(source.get('sm_cap_only_a', branchB), undefined, 'source.get refuses cross-workspace lookup')

  // Defense-in-depth monotonic guard also denies cross-workspace sm_cap_* calls.
  const deniedGuard = roleGuardDecision(store, branchB, 'sm_cap_only_a', {})
  assert.equal(deniedGuard?.info.code, 'CAPABILITY_WORKSPACE_DENIED')
  assert.equal(roleGuardDecision(store, branchA, 'sm_cap_only_a', {}), undefined)

  // Knowledge face loader refuses cross-workspace doc reads with explicit message.
  const docDenied = await capability.loadCapabilityDoc(store, WS_B, 'only-a')
  assert.equal(docDenied.status, 'error')
  assert.match(docDenied.message, /工作区隔离/)
  ok('W7 DSH 0.3.x include() 作用域隔离 + 同名跨工作区隔离 + roleGuard 拒绝 + sm_cap_doc 隔离')
}

// ---- W8 面板接受/拒绝提案后列表与计数即时同步 ----
{
  const store = fakeStore()
  const { ctx } = ctxOf()
  const p1 = await capability.createProposal(store, {
    workspaceKey: WS_A,
    name: 'panel-prop-accept',
    title: '待接受提案',
    description: '用于验证面板接受后即时消失',
    body: '# body',
  })
  const p2 = await capability.createProposal(store, {
    workspaceKey: WS_A,
    name: 'panel-prop-decline',
    title: '待拒绝提案',
    description: '用于验证面板拒绝后即时消失',
    body: '# body',
  })
  assert.equal(p1.status, 'created')
  assert.equal(p2.status, 'created')

  const panel = new SupermemoryPanelService(store, ctx)
  assert.equal(panel.listTools(dirA).length, 2)
  assert.equal(panel.hubState(dirA, '').counts.tools, 2)

  const accepted = await panel.acceptProposal(dirA, p1.id)
  assert.equal(accepted.status, 'ok', accepted.message)
  const afterAccept = panel.listTools(dirA)
  assert.equal(afterAccept.length, 2, 'accepted proposal row is hidden; new capability + remaining pending proposal stay')
  assert.equal(afterAccept.filter((item) => item.kind === 'proposal').length, 1, 'only the untouched proposal stays pending')
  assert.equal(afterAccept.some((item) => item.kind === 'knowledge' && item.logicalName === 'panel-prop-accept'), true)
  assert.equal(panel.hubState(dirA, '').counts.tools, 2)

  const declined = await panel.declineProposal(dirA, p2.id)
  assert.equal(declined.status, 'ok', declined.message)
  const afterDecline = panel.listTools(dirA)
  assert.equal(afterDecline.length, 1, 'declined proposal disappears from listTools')
  assert.equal(afterDecline[0].kind, 'knowledge')
  assert.equal(panel.hubState(dirA, '').counts.tools, 1)
  ok('W8 面板提案处理：接受/拒绝后已处理提案不再滞留列表，hubState.counts.tools 口径一致')
}


// ---- W9 跨工作区分支详情/续跑/忽略失败：dispatch 无 topicSetId 也不能漏校验 ----
// 派发行本身不带 workspaceKey 时，归属按 话题集 → hub_sessions → 会话命名行 解析；
// 解析不出归属的老行保持可见（本区行为不变），解析出「他区」的行一律不泄露/不续跑/不结清。
{
  const now = Date.now()
  const topicSetRow = (workspaceKey, title, sessionId) => ({
    workspaceKey, title, summary: '', keywords: [], status: 'active',
    createdAt: now, updatedAt: now, lastActiveAt: now,
    members: [{ sessionId, kind: 'fork', title, status: 'live', modelOverridden: false, lastActiveAt: now }],
  })
  const hubRow = (workspaceKey, sessionId, title) => ({ workspaceKey, sessionId, title, source: 'panel', lastSource: '', createdAt: now, updatedAt: now })
  const dispatchRow = (branchSessionId, hubSessionId, extra = {}) => ({
    branchSessionId, hubSessionId, task: '任务 ' + branchSessionId, startSeq: 0, status: 'failed',
    createdAt: now - 10, updatedAt: now, ...extra,
  })
  const questionRow = (dispatchId, branchSessionId, hubSessionId, title) => ({
    dispatchId, branchSessionId, hubSessionId, title, question: title + '？', status: 'open',
    options: [], severity: 'medium', blocking: true, progress: '', defaultPlan: '', branchTask: '',
    createdAt: now, updatedAt: now,
  })
  const store = fakeStore({
    hubs: [
      ['hub-a', hubRow(WS_A, 'hub-a', 'Hub A')],
      ['hub-b', hubRow(WS_B, 'hub-b', 'Hub B')],
    ],
    dispatches: [
      ['d-a-set', dispatchRow('b-a-set', 'hub-a', { topicSetId: 'ts-a' })],
      ['d-a-noset', dispatchRow('b-a-noset', 'hub-a')],
      ['d-a-direct', dispatchRow('b-a-direct', 'hub-b', { workspaceKey: WS_A })],
      ['d-b-set', dispatchRow('b-b-set', 'hub-b', { topicSetId: 'ts-b' })],
      ['d-b-noset', dispatchRow('b-b-noset', 'hub-b')],
      ['d-b-gone', dispatchRow('b-b-gone', 'hub-b', { topicSetId: 'ts-deleted' })],
      ['d-b-direct', dispatchRow('b-b-direct', 'hub-a', { workspaceKey: WS_B })],
    ],
  })
  await store.topicsets.put('ts-a', topicSetRow(WS_A, 'A 集', 'b-a-set'))
  await store.topicsets.put('ts-b', topicSetRow(WS_B, 'B 集', 'b-b-set'))
  await store.questions.put('q-a', questionRow('d-a-noset', 'b-a-noset', 'hub-a', 'A 问题'))
  await store.questions.put('q-b', questionRow('d-b-noset', 'b-b-noset', 'hub-b', 'B 问题'))
  const panel = new SupermemoryPanelService(store, {})

  // 他区分支：带集 / 无集 / 集已删 / 显式归属他区 —— 详情一律不返回。
  assert.equal(panel.getBranchDetail(dirA, 'b-b-set'), undefined, 'a foreign branch with a topic set is invisible')
  assert.equal(panel.getBranchDetail(dirA, 'b-b-noset'), undefined, 'a foreign branch WITHOUT a topic set is invisible')
  assert.equal(panel.getBranchDetail(dirA, 'b-b-gone'), undefined, 'a foreign branch whose topic set is gone is invisible')
  assert.equal(panel.getBranchDetail(dirA, 'b-b-direct'), undefined, 'the dispatch row explicit workspaceKey wins over a local hub')
  assert.equal(panel.getBranchDetail(dirA, 'no-such-branch'), undefined, 'a nonexistent branch is undefined')

  // 本区行为不变：带集/无集/显式归属本区都仍可见，且只带本区派发与问题。
  assert.ok(panel.getBranchDetail(dirA, 'b-a-set'), 'an own branch with a topic set stays visible')
  const ownNoSet = panel.getBranchDetail(dirA, 'b-a-noset')
  assert.ok(ownNoSet, 'an own branch without a topic set stays visible')
  assert.ok(panel.getBranchDetail(dirA, 'b-a-direct'), 'an explicit own workspaceKey stays visible')
  assert.deepEqual(ownNoSet.openQuestions.map((row) => row.id), ['q-a'], 'only own questions are returned')
  assert.equal(ownNoSet.recentDispatches.some((row) => row.dispatchId.startsWith('d-b-')), false, 'foreign dispatches never appear')

  // R63 忽略范围：运作中/排队中的派发不是失败，绝不能被「忽略失败」结清；
  // 只结清与失败派发关联的 blocking 提问，其他派发的问题与非阻塞提问保持未决。
  await store.dispatches.put('d-a-run', { ...dispatchRow('b-a-noset', 'hub-a'), status: 'dispatched' })
  await store.questions.put('q-a-run', questionRow('d-a-run', 'b-a-noset', 'hub-a', 'A 运作中问题'))
  await store.questions.put('q-a-nonblock', { ...questionRow('d-a-noset', 'b-a-noset', 'hub-a', 'A 非阻塞问题'), blocking: false })

  // 续跑：他区分支不会被续跑（回执只说没有可续跑记录，不暴露详情）。
  const resumed = await panel.resumeBranch(dirA, 'b-b-noset')
  assert.equal(resumed.status, 'error')
  assert.match(resumed.message, /没有失败或中断的派发记录/)
  assert.equal(store.dispatches.get('d-b-noset').resumedBy, undefined, 'the foreign dispatch is untouched')

  // 忽略失败：他区分支的派发行不结清、问题不关闭。
  const foreignIgnored = await panel.ignoreBranchFailure(dirA, 'b-b-noset')
  assert.equal(foreignIgnored.status, 'ok')
  assert.match(foreignIgnored.message, /没有待处理的失败问题/)
  assert.equal(store.dispatches.get('d-b-noset').failureIgnoredAt, undefined, 'the foreign failure is not settled')
  assert.equal(store.questions.get('q-b').status, 'open', 'the foreign question stays open')

  // 本区照常：结清自己的失败并关闭自己的问题。
  const ownIgnored = await panel.ignoreBranchFailure(dirA, 'b-a-noset')
  assert.equal(ownIgnored.status, 'ok', ownIgnored.message)
  assert.ok(ownIgnored.message.includes('已忽略'), 'the own failure is settled')
  assert.ok(store.dispatches.get('d-a-noset').failureIgnoredAt, 'the own dispatch carries the ignored marker')
  assert.equal(store.questions.get('q-a').status, 'resolved', 'the own question is resolved')
  assert.equal(store.dispatches.get('d-a-run').failureIgnoredAt, undefined, 'a running dispatch is never marked ignored')
  assert.equal(store.questions.get('q-a-run').status, 'open', 'a blocking question of a non-ignored dispatch stays open')
  assert.equal(store.questions.get('q-a-nonblock').status, 'open', 'a non-blocking question is not auto-closed by ignore')
  ok('W9 跨工作区分支详情/续跑/忽略失败：无 topicSetId 也不泄漏；他区不续跑/不结清；本区行为不变')
}

rmSync(base, { recursive: true, force: true })
rmSync(DSH_HOME, { recursive: true, force: true })
console.log('\nworkspace-scope-smoke: ' + passed + ' groups passed')
process.exit(0)
