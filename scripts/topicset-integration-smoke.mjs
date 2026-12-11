/**
 * topicset-integration-smoke — R30 四入口集成与 D1–D7 端到端回归。
 *
 * 验证（host-free，不写真实 store）：
 *  1. 通用词：route 无候选、显式 recall 候选也为空；
 *  2. 同轮共享：route 与 prestep 用同一 session+turn+step 只算一次 plan，id 同序；
 *  3. 候选卡/记忆卡话题行/memory_recall 候选同源同序；
 *  4. 显式 @ 歧义：列候选、不切换；唯一精确命中才激活；
 *  5. 漂移 3 轮：停激活卡、不继承 sticky；显式恢复清零 drift 并恢复注入；
 *  6. 归档/跨区显式激活拒绝；
 *  7. 共享预算不足：整卡不注入（rerender 与计划卡一致）；
 *  8. legacy 回退：单信号仍提示（旧行为），candidate-gated abstain；
 *  9. doctor 只读幂等：两次报告 digest 一致、store 零写入；
 * 10. D5 复验：带冒号标题的完整 @ / 唯一短 ID / 歧义 / 普通冒号文本在 route 与
 *     命令、memory_topicsets 激活面（同一 resolveTopicSetByName）语义一致；
 * 11. D4 复验：短查询自动 abstain + memory_recall 候选同为 0；具体查询同源同序；
 *     legacy 只保留旧决策、不恢复低质量提示行；
 * 12. 真实 store 池只读回放（存在才跑）：短查询零候选、冒号标题完整 @ 可激活、
 *     回放前后文件字节不变。
 */
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

if (!process.execArgv.includes('--experimental-transform-types')) {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', process.argv[1], ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(child.status ?? 1)
}

const { routeBatch } = await import('../src/route.ts')
const { autoTopicCandidateItems, planTopicSets, rankTopicSetsForRecall, rerenderTopicCard } = await import('../src/topicset-plan.ts')
const { createTopicTurnResolver } = await import('../src/topicset-turn.ts')
const { resolveStickyTopicSet, stickySuspension } = await import('../src/topicsets.ts')
const { resolveTopicSetByName, switchTopicSet, topicSetDoctorForWorkspace } = await import('../src/topicset-actions.ts')
const { workspaceKeyOf } = await import('../src/store.ts')

const NOW = Date.now()
const cwd = process.cwd()
const WS = workspaceKeyOf(cwd)
const WS_OTHER = 'G:/other-workspace'
let passed = 0
const ok = (label) => { passed += 1; console.log('ok - ' + label) }

function table(seed = []) {
  const map = new Map(seed)
  let writes = 0
  return {
    get: (key) => map.get(key),
    keys: () => map.keys(),
    get size() { return map.size },
    entries: () => map.entries(),
    put: async (key, value) => { writes += 1; map.set(key, value) },
    update: async (key, fn) => { writes += 1; map.set(key, fn(map.get(key))) },
    delete: async (key) => { writes += 1; return map.delete(key) },
    get writes() { return writes },
  }
}

function fakeStore(seed = {}) {
  const store = {
    topicsets: table(seed.topicsets ?? []),
    dispatches: table(seed.dispatches ?? []),
    episodes: table(), outbox: table(), requirements: table(), questions: table(), meta: table(),
    hotcache: table(), signals: table(),
    routing: table(seed.routing ?? []),
    hubs: table(seed.hubs ?? []),
    sessionTitles: table(seed.sessionTitles ?? []),
  }
  return store
}

function tsRow(over = {}) {
  return {
    workspaceKey: WS, title: '集合', summary: '', keywords: [], status: 'active', members: [],
    createdAt: NOW, updatedAt: NOW, lastActiveAt: NOW, ...over,
  }
}

function poolOf(store) {
  return [...store.topicsets.entries()]
    .filter(([, row]) => row.workspaceKey === WS && row.status === 'active')
    .map(([id, row]) => ({
      id, title: row.title, summary: row.summary, keywords: row.keywords,
      status: row.status, workspaceKey: row.workspaceKey, lastActiveAt: row.lastActiveAt, members: row.members,
    }))
}

function routeDeps(store, over = {}) {
  return {
    store,
    config: {
      enabled: true, driftTurns: 3, driftThreshold: 0.2, hint: true,
      planProfile: 'candidate-gated', topicShadow: false, ...over,
    },
    logger: { warn: () => {}, info: () => {} },
  }
}
const agent = { id: 'session-it-1', session: { header: { cwd } } }

// 1. 通用词：route 无候选；显式 recall 候选也为空
{
  const store = fakeStore({
    topicsets: [['ts-r30', tsRow({ title: 'R30 记忆版本控制与中枢分支协同', keywords: ['记忆版本控制', 'routing'] })]],
  })
  const generic = '帮我看看这个怎么弄'
  const routed = await routeBatch(undefined, routeDeps(store), agent, 'session-it-1', generic)
  assert.deepEqual(routed, {}, '通用词不得生成候选卡')
  assert.equal(store.routing.size, 0, '提示不写 routing')
  const ranking = rankTopicSetsForRecall(poolOf(store), generic, { workspaceKey: WS })
  assert.equal(ranking.items.length, 0, '通用词在显式查询里也没有候选')
  ok('IT-1 通用词：route abstain + 显式 recall 候选为空；候选提示不写 routing')
}

// 2/3. 同轮共享 + 三面同源同序
{
  const store = fakeStore({
    topicsets: [
      ['ts-a', tsRow({ title: 'R30 记忆版本控制与中枢分支协同', keywords: ['记忆版本控制', 'routing'] })],
      ['ts-b', tsRow({ title: 'R63 检索质量与分层召回', keywords: ['检索质量', 'BM25'] })],
    ],
  })
  const resolver = createTopicTurnResolver({
    store, mode: 'candidate-gated', driftTurns: 3, shadow: false,
  })
  const query = '记忆版本控制 routing 漂移挂起 版本升版'
  const common = {
    sessionId: 'session-it-1', turn: 7, step: 1, query,
    pool: poolOf(store), workspaceKey: WS, mode: 'candidate-gated', driftTurns: 3,
  }
  const first = await resolver.resolve({ ...common, entry: 'inject' })
  const second = await resolver.resolve({ ...common, entry: 'prestep' })
  assert.equal(resolver.size(), 1, '同一 session+turn+step 只缓存一份 plan')
  assert.equal(first.plan, second.plan, 'route 与 prestep 拿到同一份决策对象')
  const ids = first.plan.items.map((item) => item.topicSetId)
  const recall = rankTopicSetsForRecall(poolOf(store), query, { workspaceKey: WS })
  assert.deepEqual(recall.items.map((item) => item.topicSetId), ids.slice(0, recall.items.length),
    'memory_recall 候选与 route/prestep 同源同序（显式查询可更宽，但顺序一致）')
  assert.ok(ids.length > 0)
  const routed = await routeBatch(undefined, routeDeps(store, {}), agent, 'session-it-1', query)
  assert.ok(routed.card?.includes('[supermemory-相关话题候选]'))
  ok('IT-2/3 同轮共享 plan（只算一次）且 route/prestep/memory_recall 候选同源同序')
}

// 4. 显式 @：歧义只列候选不切换；唯一精确命中才激活
{
  const store = fakeStore({
    topicsets: [
      ['ts-1', tsRow({ title: 'R30 记忆版本控制 甲' })],
      ['ts-2', tsRow({ title: 'R30 记忆版本控制 乙' })],
    ],
  })
  const ambiguous = await routeBatch(undefined, routeDeps(store), agent, 'session-it-1', '@R30 记忆版本控制')
  assert.ok(ambiguous.card?.includes('尚未切换'), ambiguous.card)
  assert.equal(store.routing.size, 0, '歧义 @ 不得切换')

  const uniqueStore = fakeStore({ topicsets: [['ts-1', tsRow({ title: 'R30 记忆版本控制' })]] })
  const unique = await routeBatch(undefined, routeDeps(uniqueStore), agent, 'session-it-1', '@R30')
  assert.equal(unique.topicSetId, 'ts-1', '唯一精确/前缀命中才激活')
  assert.equal(uniqueStore.routing.get('session-it-1').activeTopicSetId, 'ts-1')
  assert.equal(uniqueStore.routing.get('session-it-1').driftCount, 0)
  ok('IT-4 显式 @：歧义列候选且不切换；唯一规范化命中才激活并清零 drift')
}

// 5. 漂移 3 轮 → 停卡/不继承；显式恢复
{
  const store = fakeStore({
    topicsets: [['ts-live', tsRow({ title: '构建修复脚本', keywords: ['构建', '修复'] })]],
    routing: [['session-it-1', { activeTopicSetId: 'ts-live', driftCount: 0, updatedAt: NOW }]],
  })
  const deps = routeDeps(store)
  for (let round = 0; round < 3; round += 1) {
    const out = await routeBatch(undefined, deps, agent, 'session-it-1', '导出 markdown 文档并补充说明')
    if (round < 2) assert.equal(out.topicSetId, undefined, '低相关轮不注入激活卡（D4 abstain）')
  }
  assert.equal(store.routing.get('session-it-1').driftCount, 3, '连续 3 轮低相关后挂起')
  assert.equal(stickySuspension(store, 'session-it-1').suspended, true)
  assert.deepEqual(resolveStickyTopicSet(store, 'session-it-1', { workspaceKey: WS }), {
    available: false, reason: 'suspended', topicSetId: 'ts-live', title: '构建修复脚本',
  }, '挂起后 dispatch 不再继承 sticky')
  // 挂起后即使「看起来相关」也不自动解除（D3：显式恢复才清零）
  await routeBatch(undefined, deps, agent, 'session-it-1', '构建修复脚本 回滚演练')
  assert.equal(store.routing.get('session-it-1').driftCount, 3, '挂起不得被一轮相关自动清零')
  const restored = await switchTopicSet(store, { sessionId: 'session-it-1', workspaceKey: WS, name: '构建修复脚本' })
  assert.equal(restored.ok, true, restored.message)
  assert.equal(store.routing.get('session-it-1').driftCount, 0, '显式恢复清零 drift')
  const resumed = await routeBatch(undefined, deps, agent, 'session-it-1', '构建修复脚本 回滚演练')
  assert.ok(resumed.card?.includes('[supermemory-相关话题]'), '恢复后重新注入激活卡')
  ok('IT-5 漂移 3 轮停卡且 dispatch 不继承；一轮相关不自动解除；显式恢复清零并恢复注入')
}

// 6. 归档 / 跨区显式激活拒绝
{
  const store = fakeStore({
    topicsets: [
      ['ts-arch', tsRow({ title: '归档集', status: 'archived' })],
      ['ts-far', tsRow({ title: '外区集', workspaceKey: WS_OTHER })],
    ],
  })
  const archived = await switchTopicSet(store, { sessionId: 'session-it-1', workspaceKey: WS, name: '归档集' })
  assert.equal(archived.ok, false)
  assert.ok(archived.message.includes('归档'))
  const foreign = await switchTopicSet(store, { sessionId: 'session-it-1', workspaceKey: WS, name: '外区集' })
  assert.equal(foreign.ok, false)
  assert.ok(foreign.message.includes('未找到'), foreign.message)
  assert.equal(store.routing.size, 0)
  ok('IT-6 归档/跨区目标显式激活都拒绝，且不写 routing')
}

// 7. 共享预算不足：整卡不注入
{
  const store = fakeStore({
    topicsets: [['ts-a', tsRow({ title: 'R30 记忆版本控制与中枢分支协同', keywords: ['记忆版本控制', 'routing'] })]],
  })
  const plan = planTopicSets({
    entry: 'inject', query: '记忆版本控制 routing 漂移挂起', pool: poolOf(store),
    workspaceKey: WS, now: NOW,
  })
  assert.equal(plan.card.injected, true, '满卡可渲染')
  const starved = rerenderTopicCard(plan, 5, 2400)
  assert.equal(starved.injected, false, '预算低于最小可读值时整卡不注入')
  assert.equal(starved.text, '')
  const granted = rerenderTopicCard(plan, 2000, 2400)
  assert.equal(granted.injected, true, '额度足够时按同一决策重渲染')
  assert.ok(granted.tokens <= 2000)
  ok('IT-7 共享预算不足整卡不注入；额度足够时同一决策重渲染且不超额度')
}

// 8. legacy 回退：单信号仍提示；candidate-gated abstain
{
  const store = fakeStore({ topicsets: [['ts-r59', tsRow({ title: 'R59 会话命名 Phase 0', keywords: ['会话命名'] })]] })
  const legacy = await routeBatch(undefined, routeDeps(store, { planProfile: 'legacy' }), agent, 'session-it-1', '会话命名')
  assert.ok(legacy.card?.includes('[supermemory-相关话题候选]'), 'legacy 保持「score>0 即提示」')
  const gated = await routeBatch(undefined, routeDeps(store, { planProfile: 'candidate-gated' }), agent, 'session-it-1', '会话命名')
  assert.deepEqual(gated, {}, 'candidate-gated 对单信号自动入口 abstain')
  ok('IT-8 legacy 回退：单信号仍提示；candidate-gated 自动入口 abstain')
}

// 9. doctor 只读幂等
{
  const store = fakeStore({
    topicsets: [
      ['ts-arch', tsRow({ title: '任务：旧标题任务集', status: 'archived' })],
      ['ts-live', tsRow({ title: '活跃集', keywords: ['构建'] })],
    ],
    routing: [['session-it-9', { activeTopicSetId: 'ts-arch', driftCount: 0, updatedAt: NOW }]],
    hubs: [['session-it-9', { sessionId: 'session-it-9', workspaceKey: WS, title: '', source: 'panel', createdAt: NOW, updatedAt: NOW }]],
  })
  const snapshot = () => JSON.stringify([...store.topicsets.entries()]) + JSON.stringify([...store.routing.entries()])
  const before = snapshot()
  const writesBefore = store.topicsets.writes + store.routing.writes
  const first = topicSetDoctorForWorkspace(store, WS, NOW)
  const second = topicSetDoctorForWorkspace(store, WS, NOW)
  assert.equal(first.report.digest, second.report.digest, '同一快照两次报告 digest 一致')
  assert.equal(snapshot(), before, 'doctor 不修改话题集或 routing')
  assert.equal(store.topicsets.writes + store.routing.writes, writesBefore, 'doctor 零写入')
  assert.ok(first.text.includes('只读'))
  assert.ok(first.report.findings.length > 0, '归档仍被 routing 指向应产生 finding')
  assert.ok(!first.text.includes('外区集'), '不把外区标题带进报告')
  ok('IT-9 doctor 只读幂等：digest 稳定、store 零写入、findings/限制/建议动作可读')
}


// ---------------------------------------------------------------------------
// 10. D5 复验：带冒号标题的 @ 与显式入口三面一致（route / 命令 / 工具）
//     - route：pre-step 的 @（inject 入口）
//     - 命令：/memory switch → switchTopicSet → resolveTopicSetByName
//     - 工具：memory_topicsets activate → 同一个 switchTopicSet（同一实现）
// ---------------------------------------------------------------------------
{
  const store = fakeStore({
    topicsets: [
      ['ts-colon-r30', tsRow({ title: 'R30：记忆版本控制与中枢-分支协同六项需求', keywords: ['记忆版本控制'] })],
      ['ts-colon-task-a', tsRow({ title: '任务：改造本工作区 SuperMemory 插件', keywords: ['改造'] })],
      ['ts-colon-task-b', tsRow({ title: '任务：复核发布前闸门', keywords: ['复核'] })],
      ['ts-colon-bg', tsRow({ title: '背景：仓库 F:\\10-SuperMemory（DSH 插件）。面板页 src/cli…', keywords: ['发布'] })],
    ],
  })
  const deps = routeDeps(store)
  // 完整中文冒号标题：route 激活
  const full = await routeBatch(undefined, deps, agent, 'session-d5-a', '@R30：记忆版本控制与中枢-分支协同六项需求')
  assert.equal(full.topicSetId, 'ts-colon-r30', 'route 完整冒号标题必须激活')
  assert.ok(full.card?.includes('[supermemory-相关话题]'), '完整标题激活卡')
  // 同一名字在命令/工具面解析到同一个集合
  const byName = resolveTopicSetByName(store, WS, 'R30：记忆版本控制与中枢-分支协同六项需求')
  assert.equal(byName.kind, 'one')
  assert.equal(byName.id, full.topicSetId, 'route 与命令/工具面解析到同一个集合')
  const switched = await switchTopicSet(store, { sessionId: 'session-d5-b', workspaceKey: WS, name: 'R30：记忆版本控制与中枢-分支协同六项需求' })
  assert.equal(switched.ok, true, switched.message)
  assert.equal(switched.topicSetId, full.topicSetId)
  // 短 ID：route 与命令面都唯一命中
  const short = await routeBatch(undefined, deps, agent, 'session-d5-c', '@R30')
  assert.equal(short.topicSetId, 'ts-colon-r30', 'route 唯一短 ID 必须激活')
  assert.equal(resolveTopicSetByName(store, WS, 'R30').id, 'ts-colon-r30', '命令/工具面短 ID 与 route 一致')
  // 歧义：@任务 三面都只列候选、不切换
  const routingBefore = JSON.stringify([...store.routing.entries()])
  const ambiguous = await routeBatch(undefined, deps, agent, 'session-d5-d', '@任务')
  assert.equal(ambiguous.topicSetId, undefined, '歧义 @ 不得切换')
  assert.ok(ambiguous.card?.includes('尚未切换'), ambiguous.card)
  assert.equal(JSON.stringify([...store.routing.entries()]), routingBefore, '歧义 @ 不写 routing')
  const ambiguousName = resolveTopicSetByName(store, WS, '任务')
  assert.equal(ambiguousName.kind, 'many', '命令/工具面对 @任务 同样是歧义')
  assert.equal(new Set(ambiguousName.candidates.map((row) => row.id)).size, 2)
  // 完整标题解决歧义
  const exactTask = resolveTopicSetByName(store, WS, '任务：复核发布前闸门')
  assert.equal(exactTask.kind, 'one')
  assert.equal(exactTask.id, 'ts-colon-task-b')
  // 普通消息里的 @user: hello 不误激活
  const plain = await routeBatch(undefined, deps, agent, 'session-d5-e', '@user: hello 今天怎么样')
  assert.deepEqual(plain, {}, '普通冒号文本不得产生卡片或切换')
  assert.equal(resolveTopicSetByName(store, WS, 'user: hello').kind, 'none')
  ok('IT-10 D5 复验：完整冒号标题/唯一短 ID/歧义/普通文本在 route 与命令工具面语义一致')
}

// ---------------------------------------------------------------------------
// 11. D4 复验：短查询下「自动 plan abstain」与「memory_recall 候选」同一门控
// ---------------------------------------------------------------------------
{
  const store = fakeStore({
    topicsets: [
      ['ts-r30', tsRow({ title: 'R30：记忆版本控制与中枢-分支协同六项需求', keywords: ['记忆版本控制', 'routing'] })],
      ['ts-rel', tsRow({ title: 'dsh-supermemory 插件发布新版本', keywords: ['发布', '插件'] })],
    ],
  })
  const short = '转入发布话题集'
  // 自动面：prestep 决策 abstain（query-short），记忆卡话题行/分支清单为空
  const plan = planTopicSets({ entry: 'prestep', query: short, pool: poolOf(store), workspaceKey: WS, now: NOW })
  assert.equal(plan.decision.kind, 'none')
  assert.equal(plan.decision.reason, 'query-short')
  assert.equal(autoTopicCandidateItems(plan).length, 0)
  // 显式面：同一短查询在 memory_recall 的 topicSets 里也为空
  const recallShort = rankTopicSetsForRecall(poolOf(store), short, { workspaceKey: WS })
  assert.equal(recallShort.items.length, 0, '短查询不得返回 topicSets')
  // 具体查询：自动面提示候选，显式面宽查返回候选（顺序同源）
  const concrete = '记忆版本控制 routing 插件发布'
  const planConcrete = planTopicSets({ entry: 'prestep', query: concrete, pool: poolOf(store), workspaceKey: WS, now: NOW })
  assert.equal(planConcrete.decision.kind, 'hint-candidates')
  const autoItems = autoTopicCandidateItems(planConcrete)
  assert.ok(autoItems.length > 0, '具体查询自动面有候选')
  const recallConcrete = rankTopicSetsForRecall(poolOf(store), concrete, { workspaceKey: WS })
  assert.deepEqual(
    recallConcrete.items.map((item) => item.topicSetId).slice(0, autoItems.length),
    autoItems.map((item) => item.topicSetId),
    '显式候选与自动候选同源同序（显式可更宽）',
  )
  // legacy 回滚：决策仍是旧 hint，但记忆卡话题行/分支清单同样被质量门挡掉
  const legacyPlan = planTopicSets({ entry: 'prestep', query: short, pool: poolOf(store), workspaceKey: WS, now: NOW, mode: 'legacy' })
  assert.equal(legacyPlan.decision.kind, 'hint-candidates')
  assert.equal(autoTopicCandidateItems(legacyPlan).length, 0, 'legacy 也不得把低质量候选塞进记忆卡提示行')
  ok('IT-11 D4 复验：短查询自动/显式两面零候选；具体查询三面同源同序；legacy 只保留旧决策不恢复提示行')
}

// ---------------------------------------------------------------------------
// 12. 真实 store 池只读回放（存在才跑；不写库、不调用任何写入口）
// ---------------------------------------------------------------------------
{
  const { existsSync, readFileSync } = await import('node:fs')
  const { homedir } = await import('node:os')
  const { join } = await import('node:path')
  const storePath = join(homedir(), '.dsh', 'storages', 'supermemory.json')
  if (!existsSync(storePath)) {
    console.log('skip - IT-12 真实 store 不存在，跳过只读回放')
  } else {
    const raw = readFileSync(storePath, 'utf8')
    const snapshot = JSON.parse(raw)
    const rows = snapshot?.tables?.topicsets ?? {}
    const realPool = Object.entries(rows)
      .filter(([, row]) => row.workspaceKey === WS && row.status === 'active' && String(row.title ?? '').trim())
      .map(([id, row]) => ({
        id, title: row.title, summary: row.summary ?? '', keywords: row.keywords ?? [],
        status: row.status, workspaceKey: row.workspaceKey, lastActiveAt: row.lastActiveAt,
      }))
    // 短查询：自动 abstain + 显式候选为空（真实池上复验问题 2 的原始查询）
    const auto = planTopicSets({ entry: 'prestep', query: '转入发布话题集', pool: realPool, workspaceKey: WS })
    assert.equal(auto.decision.kind, 'none', '真实池短查询自动面 abstain')
    assert.equal(autoTopicCandidateItems(auto).length, 0)
    const recall = rankTopicSetsForRecall(realPool, '转入发布话题集', { workspaceKey: WS })
    assert.equal(recall.items.length, 0, '真实池短查询显式候选为空')
    // 带冒号标题：完整标题 @ 必须在真实池里也能唯一激活
    const colonTitle = realPool.find((row) => /[:：]/.test(String(row.title)))
    if (colonTitle) {
      const explicit = planTopicSets({ entry: 'explicit', query: '@' + colonTitle.title, pool: realPool, workspaceKey: WS })
      assert.equal(explicit.decision.kind, 'activate-explicit', '真实池完整冒号标题必须激活：' + colonTitle.title)
      assert.equal(explicit.decision.topicSetId, colonTitle.id)
    }
    // 只读：回放前后真实库文件字节不变
    assert.equal(readFileSync(storePath, 'utf8'), raw, '只读回放不得改写真实 store')
    ok('IT-12 真实 store 池只读回放：短查询零候选、冒号标题完整 @ 可激活、文件字节未变' + (colonTitle ? '' : '（无冒号标题，仅校验门控）'))
  }
}

console.log('\ntopicset-integration-smoke: ' + passed + ' passed')
