/**
 * topicset-dispatch-smoke — R30 P0 (D2/D3/D4) regression gate for the
 * dispatch-side topic-set landing rules.
 *
 * Host-free: the real `runDispatch` acquisition path is driven with a stubbed
 * agent registry, and the pure matching / routing / summary helpers are called
 * directly. Everything here is independent of the existing suites
 * (scripts/mechanism-smoke.mjs etc.), which still encode the pre-R30 behaviour
 * and are updated by the integration branch.
 *
 * Covered invariants (R30 需求①–⑨):
 *  1. sticky + forceNewTopicSet  → creates a fresh set, activation unchanged;
 *  2. sticky + kind:'verify'     → the workspace verification set, activation unchanged;
 *  3. explicit topicSetId         → archived / cross-workspace is refused, nothing written;
 *  4. archived / cross-workspace / drift-suspended sticky is NOT inherited;
 *  5. one qualified hit (+ active bonus) never reaches HIGH;
 *  6. no dispatch path writes routing.activeTopicSetId;
 *  7. the receipt names the landing set (id + title) and why;
 *  8. auto-created titles drop 「任务：」「背景：」「仓库根：」「R31：」 lead-ins;
 *  9. the rolling topic-set summary never absorbs the user's own words.
 * 10. cancel / restore / suspension helpers are reusable wiring points.
 *
 * Usage: node scripts/topicset-dispatch-smoke.mjs
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

// Node strip-only mode rejects the parameter properties reachable from the
// dispatch import graph; re-exec once with the full transform (same as
// scripts/mechanism-smoke.mjs).
if (!process.execArgv.includes('--experimental-transform-types')) {
  const child = spawnSync(
    process.execPath,
    ['--experimental-transform-types', process.argv[1], ...process.argv.slice(2)],
    { stdio: 'inherit' },
  )
  process.exit(child.status ?? 1)
}

const { runDispatch } = await import('../src/dispatch.ts')
const {
  clearRoutingActivation, noteRoutingDrift, resolveStickyTopicSet, restoreRoutingActivation,
  setRouting, stickySuspension, STICKY_DRIFT_SUSPEND_TURNS,
} = await import('../src/topicsets.ts')
const {
  autoTopicSetTitle, matchTopicSetForTask, verifyTopicSetTitle,
} = await import('../src/topicset-match.ts')
const { planTopicSetSummaryRoll } = await import('../src/maintenance.ts')
const { workspaceKeyOf } = await import('../src/store.ts')

const logger = { info: () => {}, warn: () => {} }
const NOW = Date.now()
const cwd = process.cwd()
const ws = workspaceKeyOf(cwd)

let passed = 0
const ok = (label) => { passed += 1; console.log('ok - ' + label) }

function table(seed = []) {
  const map = new Map(seed)
  return {
    get: (key) => map.get(key),
    keys: () => map.keys(),
    get size() { return map.size },
    entries: () => map.entries(),
    put: async (key, value) => { map.set(key, value) },
    update: async (key, fn) => { map.set(key, fn(map.get(key))) },
    delete: async (key) => map.delete(key),
  }
}

/** Every table the dispatch/routing surfaces may read. */
function fakeStore(seed = {}) {
  return {
    topicsets: table(seed.topicsets ?? []),
    dispatches: table(seed.dispatches ?? []),
    episodes: table(seed.episodes ?? []),
    requirements: table(seed.requirements ?? []),
    outbox: table(seed.outbox ?? []),
    routing: table(seed.routing ?? []),
    hubs: table(seed.hubs ?? []),
    questions: table(seed.questions ?? []),
    meta: table(seed.meta ?? []),
    hotcache: table(seed.hotcache ?? []),
    signals: table(seed.signals ?? []),
  }
}

function tsRow(over = {}) {
  return {
    workspaceKey: ws, title: '集合', summary: '', keywords: [], status: 'active', members: [],
    createdAt: NOW, updatedAt: NOW, lastActiveAt: NOW, ...over,
  }
}

function routingRow(activeTopicSetId, driftCount = 0) {
  return { activeTopicSetId, driftCount, updatedAt: NOW }
}

function stubCtx() {
  const created = []
  const ctx = {
    agents: {
      get: () => undefined,
      create: async (options) => {
        created.push(options.sessionId)
        return {
          agent: { id: options.sessionId, followup: () => {}, session: { header: { cwd } } },
          dispose: async () => {},
        }
      },
      resume: async () => { throw new Error('resume is not available in this host-free gate') },
      turnBoundaryOf: () => ({ openTurnStartSeq: null, lastTurn: 0 }),
    },
    sessions: { get: () => ({ seq: 0, append: () => {} }) },
    // R62: a fresh branch needs a route; the deployment default supplies it.
    get: (name) => (name === 'agentDefaultModel'
      ? { currentSelection: () => ({ provider: 'host', model: 'host-default' }) }
      : undefined),
  }
  return { ctx, created }
}

const deps = (ctx, store) => ({
  ctx, store, logger,
  createMessage: (input) => input,
})
const hubExec = (id) => ({ agent: { id, session: { header: { cwd } } } })
const dispatchRows = (store) => [...store.dispatches.entries()]
const routingSnapshot = (store) => [...store.routing.entries()]
  .map(([id, row]) => [id, { ...row }])
  .sort((a, b) => (a[0] < b[0] ? -1 : 1))
  .map(([id, row]) => id + ':' + String(row.activeTopicSetId ?? '') + ':' + String(row.driftCount))

// ---------------------------------------------------------------------------
// 1. sticky + forceNewTopicSet: the explicit CREATE intent wins (F5), and the
//    activation is untouched (D2 A).
// ---------------------------------------------------------------------------
{
  const store = fakeStore({
    topicsets: [['ts-old', tsRow({ title: '旧激活集' })]],
    routing: [['hub-force', routingRow('ts-old')]],
  })
  const before = routingSnapshot(store)
  const r = await runDispatch(deps(stubCtx().ctx, store), {
    task: '给 CLI 增加 --json 输出参数', forceNewTopicSet: true,
  }, hubExec('hub-force'))
  assert.equal(r.status, 'dispatched')
  assert.equal(store.topicsets.size, 2, 'forceNewTopicSet creates a fresh set despite sticky')
  assert.notEqual(r.topicSetId, 'ts-old', 'the old activation does not swallow forceNewTopicSet')
  assert.equal(store.topicsets.get(r.topicSetId).title, '给 CLI 增加 --json 输出参数',
    'the fresh set is titled after the task (cleaned)')
  assert.equal(dispatchRows(store).length, 1)
  assert.equal(dispatchRows(store)[0][1].topicSetId, r.topicSetId, 'ownership is recorded on the dispatch row')
  assert.deepEqual(routingSnapshot(store), before, 'dispatch must not rewrite routing')
  assert.ok(r.message.includes('强制新建') && r.message.includes('未改变激活集'),
    'the receipt names the forced landing and says the activation did not move: ' + r.message)
  assert.ok(r.message.includes(r.topicSetId) && r.message.includes('给 CLI 增加 --json 输出参数'),
    'the receipt carries the landing id AND title')
  ok('R30-1 sticky 下 forceNewTopicSet 仍新建；routing 未改写；回执给 id/title/落点原因')
}

// ---------------------------------------------------------------------------
// 2. sticky + kind:'verify': the verification set wins, is reused next time,
//    and the activation still does not move.
// ---------------------------------------------------------------------------
{
  const store = fakeStore({
    topicsets: [['ts-old', tsRow({ title: '旧激活集' })]],
    routing: [['hub-verify', routingRow('ts-old')]],
  })
  const before = routingSnapshot(store)
  const first = await runDispatch(deps(stubCtx().ctx, store), {
    task: '验证：只回复 OK', kind: 'verify',
  }, hubExec('hub-verify'))
  assert.equal(first.status, 'dispatched')
  assert.equal(store.topicsets.get(first.topicSetId).title, verifyTopicSetTitle(ws),
    'verify lands in 「<工作区> · 验证」, not in the sticky set')
  assert.notEqual(first.topicSetId, 'ts-old', 'sticky does not swallow kind:verify')
  assert.ok(first.message.includes('验证集') && first.message.includes('首次新建'), first.message)
  const second = await runDispatch(deps(stubCtx().ctx, store), {
    task: '再验证：只回复 OK', kind: 'verify',
  }, hubExec('hub-verify-2'))
  assert.equal(store.topicsets.size, 2, 'the second verify dispatch reuses the set (no new set)')
  assert.equal(second.topicSetId, first.topicSetId)
  assert.ok(second.message.includes('复用已有'), second.message)
  assert.deepEqual(routingSnapshot(store), before, 'neither verify dispatch rewrote routing')
  ok("R30-2 sticky 下 kind:'verify' 仍进验证集；二次复用；routing 未改写")
}

// ---------------------------------------------------------------------------
// 3. explicit topicSetId: archived / cross-workspace is refused before any
//    write (需求②), and the error is explicit.
// ---------------------------------------------------------------------------
{
  const archivedStore = fakeStore({ topicsets: [['ts-arch', tsRow({ title: '已归档', status: 'archived' })]] })
  const archived = await runDispatch(deps(stubCtx().ctx, archivedStore), {
    topicSetId: 'ts-arch', task: '继续做点什么',
  }, hubExec('hub-explicit-a'))
  assert.equal(archived.status, 'error')
  assert.ok(archived.message.includes('归档'), archived.message)
  assert.equal(archivedStore.dispatches.size, 0, 'a refused explicit target writes no dispatch')
  assert.equal(archivedStore.routing.size, 0, 'a refused explicit target writes no routing')

  const foreignStore = fakeStore({
    topicsets: [['ts-far', tsRow({ title: '别的项目', workspaceKey: 'G:/other-ws' })]],
  })
  const foreign = await runDispatch(deps(stubCtx().ctx, foreignStore), {
    topicSetId: 'ts-far', task: '继续做点什么',
  }, hubExec('hub-explicit-b'))
  assert.equal(foreign.status, 'error')
  assert.ok(foreign.message.includes('其他工作区'), foreign.message)
  assert.equal(foreignStore.dispatches.size, 0)
  ok('R30-3 显式 topicSetId：归档/跨工作区都明确拒绝，且不写入任何行')
}

// ---------------------------------------------------------------------------
// 4. archived / cross-workspace / drift-suspended sticky is not inherited.
// ---------------------------------------------------------------------------
{
  // 4a archived sticky: falls through to matching, routing untouched.
  const archivedSticky = fakeStore({
    topicsets: [
      ['ts-arch', tsRow({ title: '已归档的激活集', status: 'archived' })],
      ['ts-idle', tsRow({ title: '构建与发布流程' })],
    ],
    routing: [['hub-s1', routingRow('ts-arch')]],
  })
  const beforeA = routingSnapshot(archivedSticky)
  const a = await runDispatch(deps(stubCtx().ctx, archivedSticky), {
    task: '整理一份无关的措辞清单',
  }, hubExec('hub-s1'))
  assert.equal(a.status, 'dispatched')
  assert.notEqual(a.topicSetId, 'ts-arch', 'an archived activation is never a dispatch target')
  assert.ok(a.message.includes('已归档') && a.message.includes('未继承'),
    'the receipt names the skipped archived activation: ' + a.message)
  assert.deepEqual(routingSnapshot(archivedSticky), beforeA)

  // 4b cross-workspace sticky: same rule.
  const foreignSticky = fakeStore({
    topicsets: [['ts-far', tsRow({ title: '别的项目的集', workspaceKey: 'G:/other-ws' })]],
    routing: [['hub-s2', routingRow('ts-far')]],
  })
  const beforeB = routingSnapshot(foreignSticky)
  const b = await runDispatch(deps(stubCtx().ctx, foreignSticky), {
    task: '整理一份无关的措辞清单',
  }, hubExec('hub-s2'))
  assert.equal(b.status, 'dispatched')
  assert.notEqual(b.topicSetId, 'ts-far', 'a cross-workspace activation is never inherited')
  assert.equal(foreignSticky.topicsets.get(b.topicSetId).workspaceKey, ws, 'the new set belongs to THIS workspace')
  assert.ok(b.message.includes('其他工作区'), b.message)
  assert.deepEqual(routingSnapshot(foreignSticky), beforeB)

  // 4c drift-suspended sticky: not inherited at the threshold...
  const suspended = fakeStore({
    topicsets: [['ts-live', tsRow({ title: '构建修复脚本', keywords: ['构建', '修复'] })]],
    routing: [['hub-s3', routingRow('ts-live', STICKY_DRIFT_SUSPEND_TURNS)]],
  })
  const beforeC = routingSnapshot(suspended)
  const c = await runDispatch(deps(stubCtx().ctx, suspended), {
    task: '整理一份无关的措辞清单',
  }, hubExec('hub-s3'))
  assert.equal(c.status, 'dispatched')
  assert.notEqual(c.topicSetId, 'ts-live', 'a suspended activation is not inherited')
  assert.ok(c.message.includes('挂起') && c.message.includes('未继承'), c.message)
  assert.deepEqual(routingSnapshot(suspended), beforeC)

  // ...but one turn below the threshold it IS inherited (granularity matters).
  const live = fakeStore({
    topicsets: [['ts-live', tsRow({ title: '构建修复脚本', keywords: ['构建', '修复'] })]],
    routing: [['hub-s4', routingRow('ts-live', STICKY_DRIFT_SUSPEND_TURNS - 1)]],
  })
  const d = await runDispatch(deps(stubCtx().ctx, live), {
    task: '整理一份无关的措辞清单',
  }, hubExec('hub-s4'))
  assert.equal(d.topicSetId, 'ts-live', 'below the threshold the activation is still inherited')
  assert.ok(d.message.includes('继承') && d.message.includes('未改变激活集'), d.message)
  assert.equal(live.routing.get('hub-s4').activeTopicSetId, 'ts-live', 'inheritance did not rewrite routing')
  ok('R30-4 归档/跨区/挂起 sticky 不继承（回执说明原因）；阈值以下仍继承且不改 routing')
}

// ---------------------------------------------------------------------------
// 5. One qualified hit never reaches HIGH — even when it scores 6 on its own —
//    and the active/recency bonus never promotes it (需求④).
// ---------------------------------------------------------------------------
{
  // One query term twice in the title scores 6 bare (`Math.min(hits,2)`), i.e.
  // exactly the HIGH threshold with a SINGLE signal.
  const single = fakeStore({
    topicsets: [['ts-one', tsRow({ title: '导出 导出', keywords: [], summary: '' })]],
  })
  const one = matchTopicSetForTask(single, {
    task: '导出', workspaceKey: ws, activeTopicSetId: 'ts-one', now: NOW,
  })
  assert.ok(one.baseScore <= 1 && one.baseScore > 0, 'normalized relevance stays in 0..1 (' + one.baseScore + ')')
  assert.equal(one.signals, 1, 'the fixture really carries a single qualified signal')
  assert.equal(one.tier, 'medium', 'one signal is medium (ask the user), never HIGH')
  assert.ok(one.reason.includes('中等相似'), 'the reason explains the demotion: ' + one.reason)

  const generic = matchTopicSetForTask(fakeStore({
    topicsets: [['ts-gen', tsRow({ title: '任务 更新 修复', keywords: ['更新'] })]],
  }), { task: '任务 更新 修复', workspaceKey: ws, now: NOW })
  assert.notEqual(generic.tier, 'high', 'generic words alone never qualify a HIGH match')

  // Two DISTINCT title terms reach HIGH: 3 + 3 >= 6 with two signals.
  const two = matchTopicSetForTask(fakeStore({
    topicsets: [['ts-two', tsRow({ title: '导出功能', keywords: [], summary: '' })]],
  }), { task: '导出 功能', workspaceKey: ws, now: NOW })
  assert.equal(two.tier, 'high', 'two independent index signals may reuse: ' + two.reason)
  assert.ok(two.signals >= 2, 'HIGH requires at least two independent index signals')
  ok('R30-5 单命中（含高分单命中/通用词）不升 HIGH；两个独立索引信号才 HIGH')
}

// ---------------------------------------------------------------------------
// 6. No dispatch path writes routing.activeTopicSetId (D2 A) — including the
//    high-reuse and auto-create paths, which used to write it on every run.
// ---------------------------------------------------------------------------
{
  const store = fakeStore({
    topicsets: [['ts-git', tsRow({ title: '同步并提交 SuperMemory 仓库的 Git', keywords: ['supermemory', 'git'] })]],
  })
  const high = await runDispatch(deps(stubCtx().ctx, store), {
    task: '同步并提交 SuperMemory 仓库的 git 改动并推送',
  }, hubExec('hub-p1'))
  assert.equal(high.status, 'dispatched')
  assert.equal(high.topicSetId, 'ts-git', 'a high match still reuses the set')
  assert.equal(store.routing.size, 0, 'higher-tier reuse must NOT activate the set')

  const created = await runDispatch(deps(stubCtx().ctx, store), {
    task: '整理一份无关的措辞清单',
  }, hubExec('hub-p2'))
  assert.equal(created.status, 'dispatched')
  assert.equal(store.routing.size, 0, 'auto-create must NOT activate the set either')

  // An EXISTING activation survives every path untouched.
  const store2 = fakeStore({
    topicsets: [['ts-git', tsRow({ title: '同步并提交 SuperMemory 仓库的 Git', keywords: ['supermemory', 'git'] })], ['ts-active', tsRow({ title: '当前激活' })]],
    routing: [['hub-p3', routingRow('ts-active', 1)]],
  })
  const before = routingSnapshot(store2)
  await runDispatch(deps(stubCtx().ctx, store2), { task: '同步并提交 SuperMemory 仓库的 git 改动并推送' }, hubExec('hub-p3'))
  await runDispatch(deps(stubCtx().ctx, store2), { task: '完全无关的任务文本，用于自动新建' }, hubExec('hub-p3'))
  assert.deepEqual(routingSnapshot(store2), before, 'no dispatch path touches the existing routing row')
  ok('R30-6 高相似复用 / 自动新建都不写 routing；已有激活行逐字段不变')
}

// ---------------------------------------------------------------------------
// 7. Auto-created titles drop descriptive lead-ins (F8) and reuse the title
//    cleaning chain — through the pure helper AND the real dispatch path.
// ---------------------------------------------------------------------------
{
  assert.equal(autoTopicSetTitle('任务：给 CLI 增加 --json 输出'), '给 CLI 增加 --json 输出')
  assert.equal(autoTopicSetTitle('背景：修复构建脚本'), '修复构建脚本')
  assert.equal(autoTopicSetTitle('仓库根：F:\\repo 修复构建脚本'), 'F:\\repo 修复构建脚本')
  assert.equal(autoTopicSetTitle('背景：仓库根：F:\\repo 修复构建脚本'), 'F:\\repo 修复构建脚本')
  assert.equal(autoTopicSetTitle('R31：只读复核：代码落地质量'), '只读复核：代码落地质量')
  assert.equal(autoTopicSetTitle('需求分析：保持完整'), '需求分析：保持完整', 'a label word without a separator stays whole')
  assert.ok(!/^(任务|背景|仓库根|R\d+)[：:]/.test(autoTopicSetTitle('任务：背景：仓库根：F:\\repo 修复构建脚本')),
    'stacked lead-ins are all stripped')

  const store = fakeStore({})
  const r = await runDispatch(deps(stubCtx().ctx, store), {
    task: '任务：给 CLI 增加 --json 输出参数',
  }, hubExec('hub-title'))
  assert.equal(store.topicsets.get(r.topicSetId).title, '给 CLI 增加 --json 输出参数',
    'the real auto-create path applies the same cleaning')
  ok('R30-7 自动建集标题剥离 任务：/背景：/仓库根：/R31： 前缀（纯函数 + 真实派发路径）')
}

// ---------------------------------------------------------------------------
// 8. The rolling summary never absorbs the user's own words (F7) and never
//    writes mid-drift / to a dead set / after the 300-char cap (需求⑧).
// ---------------------------------------------------------------------------
{
  const healthy = planTopicSetSummaryRoll({
    activeTopicSetId: 'ts-1', topicSet: { status: 'active', summary: '旧摘要保持' }, driftCount: 0,
  })
  assert.equal(healthy.write, false, 'the roll is write-free: user utterances never enter the shared summary')
  assert.equal(healthy.reason, 'user-text-append-disabled')
  assert.equal(healthy.keepSummary, '旧摘要保持', 'the stored summary stays authoritative')

  assert.equal(planTopicSetSummaryRoll({
    activeTopicSetId: 'ts-1', topicSet: { status: 'active', summary: 'x' }, driftCount: STICKY_DRIFT_SUSPEND_TURNS,
  }).reason, 'sticky-suspended', 'no write while the activation is drifted')
  assert.equal(planTopicSetSummaryRoll({
    activeTopicSetId: 'ts-1', topicSet: { status: 'archived', summary: 'x' }, driftCount: 0,
  }).reason, 'topic-set-archived', 'no write into an archived set')
  assert.equal(planTopicSetSummaryRoll({
    activeTopicSetId: 'ts-1', topicSet: undefined, driftCount: 0,
  }).reason, 'topic-set-missing', 'no write into a vanished set')
  assert.equal(planTopicSetSummaryRoll({ topicSet: { status: 'active' } }).reason, 'no-active-topic-set')

  const source = readFileSync('src/maintenance.ts', 'utf8')
  assert.ok(!source.includes('rolled summary for'), 'the fake success log is gone')
  assert.ok(!/const snippet = last\.replace/.test(source), 'the user-text snippet builder is gone')
  assert.ok(!/\.slice\(0, 300\)/.test(source), 'the silent 300-char truncation is gone')
  ok('R30-8 摘要不再拼用户原话；漂移/归档/缺失不写；旧摘要保留并如实报告跳过')
}

// ---------------------------------------------------------------------------
// 9. Cancel / restore / suspension helpers: the reusable wiring points for
//    route.ts (需求⑤, D3 A: history preserved, no schema change).
// ---------------------------------------------------------------------------
{
  const store = fakeStore({ topicsets: [['ts-a', tsRow({ title: '激活中的集' })]] })
  await setRouting(store, 'hub-x', { activeTopicSetId: 'ts-a', driftCount: 0 })
  assert.equal(resolveStickyTopicSet(store, 'hub-x', { workspaceKey: ws }).available, true)

  for (let turn = 0; turn < STICKY_DRIFT_SUSPEND_TURNS; turn += 1) {
    await noteRoutingDrift(store, 'hub-x')
  }
  const suspension = stickySuspension(store, 'hub-x')
  assert.equal(suspension.suspended, true, 'three low-relevance turns suspend the activation')
  assert.equal(suspension.driftCount, STICKY_DRIFT_SUSPEND_TURNS, 'the counter clamps at the threshold')
  await noteRoutingDrift(store, 'hub-x')
  assert.equal(stickySuspension(store, 'hub-x').driftCount, STICKY_DRIFT_SUSPEND_TURNS, 'it never grows past the threshold')
  assert.notEqual(store.topicsets.get('ts-a'), undefined,
    'suspension keeps the historical ownership (the set is still there)')
  const suspendedSticky = resolveStickyTopicSet(store, 'hub-x', { workspaceKey: ws })
  assert.equal(suspendedSticky.available, false)
  assert.equal(suspendedSticky.reason, 'suspended')

  // 恢复: an explicit activation validates the target and resets the counter.
  const restored = await restoreRoutingActivation(store, 'hub-x', 'ts-a', ws)
  assert.equal(restored.ok, true, restored.message)
  assert.equal(stickySuspension(store, 'hub-x').suspended, false, 're-activation resumes the activation')
  assert.equal(store.routing.get('hub-x').activeTopicSetId, 'ts-a')

  // 取消: the stored id is removed while the row survives (no new schema).
  await clearRoutingActivation(store, 'hub-x')
  const cleared = store.routing.get('hub-x')
  assert.ok(cleared, 'the routing row survives a cancel')
  assert.equal(Object.prototype.hasOwnProperty.call(cleared, 'activeTopicSetId'), false,
    'cancel removes the id instead of writing a new field')
  assert.equal(cleared.driftCount, 0)
  assert.equal(resolveStickyTopicSet(store, 'hub-x', { workspaceKey: ws }).reason, 'none')

  // Archived targets cannot be restored.
  await store.topicsets.put('ts-dead', tsRow({ title: '已归档', status: 'archived' }))
  const refused = await restoreRoutingActivation(store, 'hub-x', 'ts-dead', ws)
  assert.equal(refused.ok, false)
  assert.ok(refused.message.includes('归档'), refused.message)
  ok('R30-9 取消（null 表达、保历史行）/恢复（校验+清零）/挂起（driftCount 封顶，不新增字段）helper')
}

// ---------------------------------------------------------------------------
// 10. The group receipt carries the same landing information (one code path),
//     and a group dispatch does not activate the inherited set either.
// ---------------------------------------------------------------------------
{
  const store = fakeStore({
    topicsets: [['ts-old', tsRow({ title: '旧激活集' })]],
    routing: [['hub-group', routingRow('ts-old')]],
  })
  const before = routingSnapshot(store)
  const r = await runDispatch(deps(stubCtx().ctx, store), {
    tasks: ['整理甲份清单', '整理乙份清单'],
  }, hubExec('hub-group'))
  assert.equal(r.status, 'dispatched')
  assert.ok(r.groupId, 'a two-task group is formed')
  assert.equal(r.topicSetId, 'ts-old', 'both group tasks share the sticky landing set')
  assert.ok(dispatchRows(store).every(([, row]) => row.topicSetId === 'ts-old'))
  assert.ok(r.message.includes('继承本会话激活') && r.message.includes('未改变激活集'), r.message)
  assert.ok(r.message.includes('ts-old') && r.message.includes('旧激活集'), r.message)
  assert.deepEqual(routingSnapshot(store), before, 'a group dispatch does not activate anything')
  ok('R30-10 并行组回执同样给出落点（id/title/原因），且不改 routing')
}

console.log('\n' + passed + ' checks passed — topicset/dispatch P0 (R30 D2/D3/D4) regression ok')
