/**
 * mechanism-smoke — unit checks for requirement A (in-request recall) and
 * requirement B (auto tool-ization + structured composite catalog).
 *
 * Host-free: the pure helpers and the injectable auto-toolize seam are driven
 * directly, so these invariants hold without a DSH host. Section E drives the
 * real attachPanel() with a fake typert registry, which is the regression gate
 * for the 2026-11-18 GUI 404 (descriptors never registered, silently).
 * Usage: node scripts/mechanism-smoke.mjs
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

// src/panel.ts (section E below) uses TypeScript parameter properties, which
// Node strip-only mode rejects. Re-exec once with the full transform; every
// other .ts import in this script behaves the same either way.
if (!process.execArgv.includes('--experimental-transform-types')) {
  const child = spawnSync(
    process.execPath,
    ['--experimental-transform-types', process.argv[1], ...process.argv.slice(2)],
    { stdio: 'inherit' },
  )
  process.exit(child.status ?? 1)
}

const {
  createTracker, observe, triggerOf, canInjectCard, freshItems, commitCard,
  renderRepeatCard, remainingChars, buildQuery, extractPaths, memoryOverlap,
} = await import('../src/inrequest.ts')
const {
  proposalVerdict, isBroadSequence, cleanupToolize,
} = await import('../src/toolize.ts')
// R22/R50 能力（capability）：统一记录 / 执行安全闸 / 注册-持久化-重建 / 面板一键执行。
const {
  buildCapabilityRecord, capabilityToolName, capabilityToolDef, capabilityRecordsOf,
  capabilityRows, deleteCapability, editCapability, isValidCapabilityName, liveCapabilityToolNames,
  registerCapability, registerCapabilityTool, rebuildCapabilities, runCapability,
  highConfidenceEntryDraft,
} = await import('../src/capability.ts')

const repeat = { enabled: true, everySteps: 3, maxCardsPerRequest: 4, maxCharsPerRequest: 6000, dedupe: true, hotSignal: true }
const toolize = { enabled: true, threshold: 3, cooldownMs: 60000, maxActive: 8, minSteps: 2, minDistinctTools: 2, nearMissHint: true, recycleIdleDays: 0 }
const logger = { info: () => {}, warn: () => {} }
const now = Date.now()

function table(seed = []) {
  const map = new Map(seed)
  return {
    get: (k) => map.get(k),
    keys: () => map.keys(),
    get size() { return map.size },
    entries: () => map.entries(),
    put: async (k, v) => { map.set(k, v) },
    update: async (k, fn) => { map.set(k, fn(map.get(k))) },
    delete: async (k) => map.delete(k),
  }
}

const memories = new Map([
  ['mem-1', { workspaceKey: 'ws', text: '构建命令是 pnpm build', keywords: ['pnpm', 'build', '构建命令'], status: 'active', sourceSessionId: 's', sourceSeq: 1, createdAt: now, updatedAt: now }],
])
const fakeStore = (seed = {}) => ({
  memories: table(seed.memories ?? []),
  toolMemory: table(seed.toolMemory ?? []),
  signals: table(seed.signals ?? []),
  topicsets: table(seed.topicsets ?? []),
  // Every read model (R19 hub-branches / panel view / topic shape) may touch
  // these tables; a fixture missing one must fail a test, not throw a TypeError.
  dispatches: table(seed.dispatches ?? []),
  episodes: table(seed.episodes ?? []),
  requirements: table(seed.requirements ?? []),
  filemap: table(seed.filemap ?? []),
  routing: table(seed.routing ?? []),
  hotcache: table(seed.hotcache ?? []),
  outbox: table(seed.outbox ?? []),
  questions: table(seed.questions ?? []),
  // R33/R35: positive hub records (role authority + panel badge truth). A
  // fixture without this table still works (guarded reads), but badge tests
  // must seed it explicitly.
  hubs: table(seed.hubs ?? []),
  meta: table(seed.meta ?? []),
  // R39: the hub-policy whitelist table (seeded by the dynamic-catalog tests).
  hubPolicies: table(seed.hubPolicies ?? []),
  // R41: per-workspace default models (settings tab).
  modelDefaults: table(seed.modelDefaults ?? []),
  // R59: the durable session-naming state machine.
  sessionTitles: table(seed.sessionTitles ?? []),
})
const obs = (name, text, isError = false) => ({ name, args: {}, text, isError })
const quiet = { ...repeat, hotSignal: false }

let passed = 0
const ok = (label) => { passed += 1; console.log('ok - ' + label) }

// ---- requirement A: in-request recall ----
{
  const state = createTracker().begin('s1', 1, 0, '构建命令 pnpm build')
  observe(state, obs('read', 'pnpm build ok'), quiet, memories.entries(), 100)
  assert.equal(triggerOf(state, 1, quiet), undefined, 'one call must not trigger')
  observe(state, obs('read', 'pnpm build ok'), quiet, memories.entries(), 100)
  assert.equal(triggerOf(state, 2, quiet), undefined, 'two calls must not trigger')
  observe(state, obs('read', 'pnpm build ok'), quiet, memories.entries(), 100)
  assert.equal(triggerOf(state, 3, quiet), 'tools', 'three calls must trigger the repeat recall')
  ok('A1 每 N 次工具调用触发一次过程内召回（默认 3）')
}

{
  const state = createTracker().begin('s2', 1, 0, 'q')
  observe(state, obs('bash', 'ENOENT: no such file or directory', true), repeat, memories.entries(), 100)
  assert.equal(triggerOf(state, 1, repeat), 'hot', 'a failed tool call is a high-signal change')
  ok('A2 工具报错立即触发高信号召回')
}

{
  const state = createTracker().begin('s3', 1, 0, 'q')
  observe(state, obs('read', 'see src/unrelated-thing.ts at G:/repo/unrelated.ts', false), repeat, memories.entries(), 100)
  assert.equal(triggerOf(state, 1, repeat), undefined, 'a bare new path alone is routine, not hot')
  const state2 = createTracker().begin('s4', 1, 0, 'q')
  observe(state2, obs('read', 'G:/repo/build.md 记录 构建命令 pnpm build 的产物'), repeat, memories.entries(), 100)
  assert.equal(triggerOf(state2, 1, repeat), 'hot', 'new path plus real keyword overlap is hot')
  ok('A3 高信号判定保守：新路径需与记忆关键词重合')
}

{
  const item = (id) => ({ memoryId: id, text: id, score: 1, createdAt: now, keywords: [] })
  const state = createTracker().begin('s5', 1, 0, 'q')
  commitCard(state, 1, [item('m1'), item('m2')], 40)
  assert.deepEqual(freshItems([item('m1'), item('m3')], state, repeat).map((i) => i.memoryId), ['m3'])
  assert.equal(freshItems([item('m1')], state, { ...repeat, dedupe: false }).length, 1)
  ok('A4 去重：已注入的 memory id 不再注入（可配置关闭）')
}

{
  const item = (id) => ({ memoryId: id, text: id, score: 1, createdAt: now, keywords: [] })
  const state = createTracker().begin('s6', 1, 0, 'q')
  for (let index = 0; index < 4; index += 1) commitCard(state, index, [item('m' + index)], 10)
  assert.equal(canInjectCard(state, repeat), false, 'card count cap must stop further cards')
  assert.equal(remainingChars(state, repeat), 6000 - 40)
  const tiny = { ...repeat, maxCharsPerRequest: 200 }
  const state2 = createTracker().begin('s6b', 1, 0, 'q')
  commitCard(state2, 1, [], 210)
  assert.equal(canInjectCard(state2, tiny), false, 'character cap must stop further cards')
  ok('A5 上限：卡片数与字符数两条预算都会封顶')
}

{
  const items = [{ memoryId: 'm1', text: '构建命令是 pnpm build', score: 2, createdAt: now, keywords: [] }]
  const hintBlock = '[supermemory-相关能力]\n- 可用能力 sm_cap_read_edit：先预演再实跑'
  const text = renderRepeatCard(items, 'gentle', hintBlock)
  assert.ok(text.startsWith('[supermemory-相关记忆补充]'),
    'R56: the repeat card carries its own registered title')
  assert.ok(!text.startsWith('[supermemory-相关记忆]'), 'the repeat card must be distinguishable from the opening card')
  assert.ok(text.includes('可用能力'), 'hint block must be present')
  assert.ok(text.includes('sm_cap_read_edit'), 'hint block names the capability')
  assert.ok(buildQuery({ baseQuery: 'a', toolText: 'b' }, 10) === 'a' + String.fromCharCode(10) + 'b')
  assert.equal(extractPaths('open G:/repo/src/a.ts and ./b/c.ts').length >= 1, true)
  assert.equal(memoryOverlap('构建命令 pnpm build', memories.entries(), 10) >= 3, true)
  ok('A6 卡片标题/结构化目录/查询拼接/路径与重合度工具函数')
}

// R47: the repeat card is budget-aware — the assembled card (catalog included)
// never exceeds its budget, and when records must be clipped the catalog is
// shed FIRST and the card says what it left out. The legacy no-budget call
// above (A6) keeps rendering everything.
{
  const { charCount } = await import('../src/clip.ts')
  const catalog = '[supermemory-相关能力]\n- 可用能力 sm_cap_read_edit：先预演再实跑'
  const longText = '这条结论说明构建与发布流程的关键约束。'.repeat(30)
  const items = [
    { memoryId: 'r1', title: '结论甲', text: longText, score: 9, createdAt: now, keywords: ['构建', '闸门'] },
    { memoryId: 'r2', title: '结论乙', text: longText, score: 8, createdAt: now, keywords: ['发布'] },
  ]
  const hint = '复取：memory_recall 「构建命令」'
  const tight = renderRepeatCard(items, 'gentle', catalog, { budget: 420, hint })
  assert.ok(charCount(tight) <= 420, 'R47: the repeat card must stay inside its budget (' + charCount(tight) + ')')
  assert.ok(!tight.includes('sm_cap_read_edit'), 'R47: the hint block is shed before a memory body is cut')
  assert.ok(tight.includes('【结论甲】') && tight.includes('｜标签: 构建、闸门'), 'R47: title and tags stay whole')
  assert.ok(/…（原文 \d+ 字，已省略 \d+ 字，复取：memory_recall 「结论甲」）/.test(tight),
    'R47: a clipped body names its size and how to re-fetch it')
  assert.ok(/…（已省略 \d+ 项/.test(tight), 'R47: the shed records are counted')
  const roomy = renderRepeatCard([{ memoryId: 'r3', title: '结论丙', text: '短结论：构建走 pnpm。', score: 9, createdAt: now, keywords: [] }], 'gentle', catalog, { budget: 900, hint })
  assert.ok(roomy.includes('sm_cap_read_edit') && charCount(roomy) <= 900,
    'R47: the catalog still rides along when the budget has room')
  ok('R47-8 过程内补充卡预算化：整卡 ≤ 预算、目录先于正文牺牲、正文句界省略带复取线索、丢卡计数')
}

// ---- requirement B: tool-ization (R49: observe-only + explicit accept) ----

{
  assert.equal(isBroadSequence(['run_code', 'run_code']), true, 'a run_code chain is broad by construction')
  assert.equal(isBroadSequence(['bash', 'edit']), true)
  assert.equal(isBroadSequence(['read', 'edit', 'write']), true)
  assert.equal(isBroadSequence(['memory_recall', 'memory_dispatch']), true, 'memory_* is generic')
  assert.equal(isBroadSequence(['sm_cap_git_sync_supermemory', 'bash']), true, 'a capability tool itself is generic')
  assert.equal(isBroadSequence(['erp_sync_orders', 'erp_push_invoice']), false, 'a business-object sequence stays a candidate')
  assert.equal(proposalVerdict(['erp_sync_orders', 'erp_sync_orders']).valuable, false, 'one repeated tool is not a flow')
  assert.equal(proposalVerdict(['erp_sync_orders']).valuable, false)
  ok('B1 R50 宽泛序列表述（仅清理分类）：run_code/bash/read/edit/write/memory_*/sm_cap_* 不构成业务对象，业务序列保留')
}

{
  // R49: no automatic entrance may register; the boot cleanup only clears/prunes.
  const broadSignal = { workspaceKey: 'ws-s', pattern: 'run_code>run_code', count: 2706, lastSeen: now, examples: [], sequence: ['run_code', 'run_code'], samples: [], proposedAt: now, proposalStatus: 'pending' }
  const broadStore = fakeStore({ signals: [['ws/ws-s/seq/run_code>run_code', broadSignal]] })
  const swept = await cleanupToolize({ store: broadStore, dropPending: true })
  assert.equal(swept.clearedProposals, 1, 'a broad pending proposal is cleared at boot')
  assert.equal(broadStore.signals.size, 0, 'never fixated into a signal row')
  assert.equal(broadStore.toolMemory.size, 0, 'the boot cleanup must not register/persist anything')
  const valuable = { workspaceKey: 'ws-s', pattern: 'erp_sync_orders>erp_push_invoice', count: 3, lastSeen: now, examples: [], sequence: ['erp_sync_orders', 'erp_push_invoice'], samples: [], proposedAt: now, proposalStatus: 'pending' }
  const keptStore = fakeStore({ signals: [['ws/ws-s/seq/erp_sync_orders>erp_push_invoice', valuable]] })
  const kept = await cleanupToolize({ store: keptStore, dropPending: false })
  assert.equal(kept.clearedProposals, 0, 'a valuable proposal survives while the legacy switch is on')
  assert.equal(keptStore.signals.get('ws/ws-s/seq/erp_sync_orders>erp_push_invoice').proposalStatus, 'pending')
  assert.equal(keptStore.toolMemory.size, 0, 'surviving the boot cleanup still registers nothing')
  const offStore = fakeStore({ signals: [['ws/ws-s/seq/erp_sync_orders>erp_push_invoice', valuable]] })
  const off = await cleanupToolize({ store: offStore, dropPending: true })
  assert.equal(off.clearedProposals, 1, 'with the legacy switch off every pending is cleared')
  ok('B2 R49 启动清理只清理/保留提议、永不注册；开关关闭时清空 pending')
}

{
  assert.equal(capabilityToolName('read-edit'), 'sm_cap_read_edit')
  assert.equal(capabilityToolName('git-sync-supermemory'), 'sm_cap_git_sync_supermemory')
  assert.equal(isValidCapabilityName('read-edit'), true)
  assert.equal(isValidCapabilityName('bad name'), false)
  assert.equal(liveCapabilityToolNames.has('sm_composite_read_edit'), false, 'no legacy composite name is live')
  ok('B4 命名：执行面统一 sm_cap_<name>；旧 sm_composite_* 不再注册')
}


// ---- requirement C: session naming ----
const { sessionTitleFor, cleanTitleText, truncateChars } = await import('../src/title.ts')
const { ensureMemberTitle } = await import('../src/session-title/member.ts')

{
  const title = sessionTitleFor('导出功能', '## 修复 **CSV** 导出' + String.fromCharCode(10) + '第二行说明', [])
  assert.equal(title.startsWith('导出功能 · '), true, 'title must join topic and task')
  assert.equal(title.includes('##'), false, 'heading markup must be stripped')
  assert.equal(title.includes('**'), false, 'emphasis markup must be stripped')
  assert.equal(Array.from(title).length <= 80, true, 'title must stay within 80 chars')
  const longSnippet = sessionTitleFor('', '一'.repeat(60))
  assert.equal(Array.from(longSnippet).length, 48, 'a 60-char task is clipped to the 48-char snippet budget')
  assert.equal(longSnippet.endsWith('…'), true, 'the clipped snippet is marked with an ellipsis')
  assert.equal(sessionTitleFor('', '修'.repeat(40)), '修'.repeat(40), 'a 40-char task is shown whole')
  assert.equal(sessionTitleFor('', ''), '新会话', 'empty input falls back to a readable default')
  assert.equal(cleanTitleText('- [ ] 待办事项'), '待办事项', 'task box and bullet stripped')
  ok('C1 命名规则：去标记 / 任务≤48 字完整展示、超长省略号 / 总长 80 / 空任务兜底')
}

{
  const first = sessionTitleFor('导出功能', '修复导出', [])
  const second = sessionTitleFor('导出功能', '修复导出', [first])
  const third = sessionTitleFor('导出功能', '修复导出', [first, second])
  assert.equal(second.endsWith('（2）'), true, 'a duplicate appends an ordinal')
  assert.equal(third.endsWith('（3）'), true, 'the ordinal keeps counting')
  assert.equal(Array.from(second).length <= 80, true, 'the ordinal never overflows the cap')
  ok('C2 去重：同话题集重名追加序号且不超长')
}

{
  const store = fakeStore({ topicsets: [['ts-1', { workspaceKey: 'ws', title: '导出功能', summary: '', keywords: [], status: 'active', members: [], createdAt: now, updatedAt: now, lastActiveAt: now }]] })
  const title = await ensureMemberTitle(store, 'ts-1', { sessionId: 'branch-1', kind: 'root' }, '导出功能', '# 修复 CSV 导出')
  assert.equal(title, '导出功能 · 修复 CSV 导出')
  const member = store.topicsets.get('ts-1').members[0]
  assert.equal(member.sessionId, 'branch-1')
  assert.equal(member.title, title, 'the dispatch member title must be persisted')
  const again = await ensureMemberTitle(store, 'ts-1', { sessionId: 'branch-1', kind: 'root' }, '导出功能', '完全不同的任务')
  assert.equal(again, title, 'reuse keeps the first stable name')
  ok('C3 dispatch 后 member title 被设置（复用保持首次命名）')
}

// ---- title migration: repair rows damaged by the legacy truncation ----
const { planTitlesMigration, applyPlanToStore, migrateTruncatedTitles, renderTitlesMigrationReport, TITLES_MIGRATION_VERSION } = await import('../src/title-migration.ts')
const { clipEllipsis, firstLine } = await import('../src/title.ts')

const tsRow = (over = {}) => ({ workspaceKey: 'ws', title: '', summary: '', keywords: [], status: 'active', members: [], shapeFingerprint: '', shapeGeneratedAt: 0, createdAt: now, updatedAt: now, lastActiveAt: now, ...over })
const dspRow = (over = {}) => ({ topicSetId: 'ts-1', branchSessionId: 'b-1', task: '任务', hubSessionId: 'hub', startSeq: 0, status: 'delivered', createdAt: now, updatedAt: now, ...over })
const memberRow = (sessionId, title, over = {}) => ({ sessionId, kind: 'root', title, summary: '', status: 'idle', modelOverridden: false, lastActiveAt: now, ...over })

{
  // T1: a topic-set title still cut at 12 chars by the dispatch auto-create,
  // and a member title still carrying the 16-char task snippet: both are
  // rebuilt from the dispatch's full task text.
  const task = '修复 SuperMemory 插件（工作区 G:/09 - dsh/SuperMemory）中「话题集标题」和「分支会话标题」被过度截断的问题。用户反馈：这两类标题都有被截断的情况，需要修复。'
  const store = {
    topicsets: table([['ts-1', tsRow({ title: task.slice(0, 12), members: [memberRow('b-1', task.slice(0, 12) + ' · ' + task.slice(0, 16))] })]]),
    dispatches: table([['dsp-1', dspRow({ task })]]),
    meta: table(),
  }
  const plan = planTitlesMigration(store)
  assert.equal(plan.topicSetsTotal, 1)
  assert.equal(plan.membersTotal, 1)
  assert.equal(plan.topicSets.length, 1, 'the 12-cut topic title is recoverable from its dispatch')
  assert.equal(plan.topicSets[0].from, task.slice(0, 12))
  assert.equal(plan.topicSets[0].to, clipEllipsis(firstLine(cleanTitleText(task)), 60))
  assert.equal(plan.members.length, 1, 'the 16-char snippet member title is refreshed')
  assert.equal(plan.members[0].to, sessionTitleFor(plan.topicSets[0].to, task, []))
  assert.ok(plan.members[0].to.includes(' · '), 'the member title keeps the topic · task shape')
  assert.ok(Array.from(plan.members[0].to).length <= 80, 'the refreshed title respects the 80-char cap')
  await applyPlanToStore(store, plan)
  assert.equal(store.topicsets.get('ts-1').title, plan.topicSets[0].to)
  assert.equal(store.topicsets.get('ts-1').members[0].title, plan.members[0].to)
  assert.equal(planTitlesMigration(store).members.length, 0, 'a second plan over the same store is empty')
  ok('T1 旧 12 字话题集标题 + 16 字成员标题 → 按派发任务全文重算（60/48/80），二次规划为空')
}

{
  // T2: without a dispatch row there is no source text: the damaged title is
  // reported and left untouched; model-regenerated and natural titles stay.
  const store = {
    topicsets: table([
      ['ts-cut', tsRow({ title: '我在dsh的插件中看不到' })],
      ['ts-model', tsRow({ title: '【任务】把 SuperM 相关事项推进（目标与范围待补全）', shapeGeneratedAt: now })],
      ['ts-natural', tsRow({ title: '命名验证' })],
    ]),
    dispatches: table(),
    meta: table(),
  }
  const plan = planTitlesMigration(store)
  assert.equal(plan.topicSets.length, 0, 'nothing is recoverable without a dispatch source')
  assert.equal(plan.topicSetsTotal, 3)
  assert.equal(plan.unrecoverable.length, 1, 'the 12-cut title without a source is reported, not touched')
  assert.equal(plan.unrecoverable[0].topicSetId, 'ts-cut')
  assert.equal(plan.unrecoverable[0].title, '我在dsh的插件中看不到')
  ok('T2 无派发源的 12 字标题：保持不动并计入不可恢复；模型/自然标题不动')
}

{
  // T3: a member with no dispatch row is refreshed only when its title IS the
  // old topic-set title (a panel-created root session); a hand-edited title
  // and a bare legacy snippet without a source are never guessed.
  const store = {
    topicsets: table([['ts-1', tsRow({ title: '同步并提交 SuperM', members: [
      memberRow('session-1', '同步并提交 SuperM', { status: 'live' }),
      memberRow('session-2', '手改的标题', { status: 'live' }),
    ] })]]),
    dispatches: table([['dsp-1', dspRow({ task: '同步并提交 SuperMemory 仓库的 Git。' })]]),
    meta: table(),
  }
  const plan = planTitlesMigration(store)
  assert.equal(plan.topicSets.length, 1, 'the topic title is recovered from the dispatch')
  assert.equal(plan.members.length, 1, 'only the member echoing the old topic title is refreshed')
  assert.equal(plan.members[0].sessionId, 'session-1')
  assert.equal(plan.members[0].to, '同步并提交 SuperMemory 仓库的 Git。')
  assert.equal(plan.unrecoverable.length, 0, 'a short hand-edited title is not misreported')
  ok('T3 无派发记录的成员：仅「等于旧话题集标题」的根会话被刷新，手改标题不动')
}

{
  // T4: two members of one set sharing a task keep the ordinal suffix, and a
  // legacy bare snippet without a dispatch row is reported unrecoverable.
  const task = '终验任务：请直接回复一行文字：终验分支确认。不要调用任何工具。'
  const oldTitle = task.slice(0, 12) + ' · ' + task.slice(0, 16)
  const store = {
    topicsets: table([['ts-1', tsRow({ title: task.slice(0, 12), members: [
      memberRow('b-1', oldTitle),
      memberRow('b-2', oldTitle),
      memberRow('b-3', '这是一个派发链路验证任务。请直接'),
    ] })]]),
    dispatches: table([
      ['dsp-1', dspRow({ branchSessionId: 'b-1', task })],
      ['dsp-2', dspRow({ branchSessionId: 'b-2', task, createdAt: now + 1 })],
    ]),
    meta: table(),
  }
  const plan = planTitlesMigration(store)
  assert.equal(plan.members.length, 2, 'both dispatched members are refreshed')
  assert.equal(plan.members[0].to.endsWith('（2）'), false)
  assert.equal(plan.members[1].to.endsWith('（2）'), true, 'the duplicate title gets the ordinal suffix')
  assert.equal(plan.unrecoverable.length, 1, 'the bare 16-char snippet without a dispatch is reported')
  assert.equal(plan.unrecoverable[0].sessionId, 'b-3')
  await applyPlanToStore(store, plan)
  assert.equal(planTitlesMigration(store).members.length, 0, 'a second plan is empty (idempotent)')
  ok('T4 同任务重名追加（2）；无源 16 字片段计入不可恢复；二次规划为空')
}

{
  // T5: the startup pass is marker-guarded; the manual pass re-plans but finds
  // nothing left; dry-run writes nothing; the report renders every bucket.
  const task = '命名验证：直接回复一行文字「命名分支确认」，不要调用任何工具。'
  const store = {
    topicsets: table([['ts-1', tsRow({ title: task.slice(0, 12), members: [memberRow('b-1', task.slice(0, 12) + ' · ' + task.slice(0, 16))] })]]),
    dispatches: table([['dsp-1', dspRow({ task })]]),
    meta: table(),
  }
  const deps = { ctx: { sessions: { get: () => undefined } }, store, logger }
  const preview = await migrateTruncatedTitles(deps, { dryRun: true, ignoreMarker: true })
  assert.equal(preview.status, 'planned')
  assert.equal(preview.members.length, 1)
  assert.equal(store.topicsets.get('ts-1').title, task.slice(0, 12), 'dry-run must not write the store')
  assert.equal(store.meta.size, 0, 'dry-run must not write the marker')
  const applied = await migrateTruncatedTitles(deps)
  assert.equal(applied.status, 'applied')
  assert.equal(applied.applied.topicSets, 1)
  assert.equal(applied.applied.members, 1)
  assert.equal(applied.applied.hostRenamed, 0, 'a dead session is store-only (no host rename faked)')
  assert.equal(store.meta.get('titles').titlesMigrationVersion, TITLES_MIGRATION_VERSION)
  const again = await migrateTruncatedTitles(deps)
  assert.equal(again.status, 'already-done', 'the marker stops a restart from rescanning')
  assert.equal(again.members.length, 0)
  const manual = await migrateTruncatedTitles(deps, { ignoreMarker: true })
  assert.equal(manual.status, 'applied', 'a manual re-scan applies (an empty plan is still a valid apply)')
  assert.equal(manual.members.length + manual.topicSets.length, 0, 'a manual re-scan after the repair finds nothing')
  const report = renderTitlesMigrationReport(applied)
  assert.ok(report.includes('标题补正刷新') && report.includes('分支成员标题') && report.includes('宿主会话改名'), 'the report renders the applied buckets')
  ok('T5 启动迁移有标记幂等；dry-run 不写库；手动重扫空跑；报告渲染各Bucket')
}

// ---- requirement D: interrupted settlement (abort / timeout / reload) ----
const { settleInterruptedDispatches } = await import('../src/observe.ts')
const dDeps = (dispatches, options = {}) => {
  const store = { dispatches: table(dispatches), outbox: table(), episodes: table(), ...options }
  return { deps: { ctx: { agents: { get: () => undefined } }, store, config: { enabled: true, maxTokensPolicy: 'deliver-partial' }, logger }, store }
}

{
  const stale = now - 3600000
  const { deps, store } = dDeps([['dsp-1', { branchSessionId: 'b1', task: '任务甲', hubSessionId: 'hub', startSeq: 0, status: 'dispatched', createdAt: stale, updatedAt: stale }]])
  const first = await settleInterruptedDispatches(deps, { timeoutMs: 60000, now, reason: '超时未结算' })
  assert.equal(first.length, 1)
  assert.equal(store.dispatches.get('dsp-1').status, 'interrupted')
  const row = store.outbox.get('dlv-dsp-1')
  assert.equal(!!row, true, 'the interrupt must enqueue a relay')
  assert.equal(row.payload.includes('分支中断'), true)
  assert.equal(row.payload.includes('超时未结算'), true)
  // R33 需求⑦: the relay card fields are durable with the outbox row.
  assert.equal(row.fromSessionId, 'b1', 'the relay source is the real branch session')
  assert.equal(row.fromKind, 'branch')
  assert.equal(row.task, '任务甲', 'the card keeps the task')
  assert.equal(row.capability, '', 'an old dispatch row without a capability keeps an empty card row')
  const second = await settleInterruptedDispatches(deps, { timeoutMs: 60000, now })
  assert.equal(second.length, 0, 'a second sweep must not duplicate')
  assert.equal(store.outbox.size, 1)
  ok('D1 超时无终态 → 标记 interrupted 并补发一次回执（幂等）')
}

{
  const stale = now - 3600000
  const { deps, store } = dDeps([['dsp-2', { branchSessionId: 'b2', task: '任务乙', hubSessionId: 'hub', startSeq: 0, status: 'failed', turnEndReason: 'aborted', createdAt: stale, updatedAt: stale }]])
  const settled = await settleInterruptedDispatches(deps, { timeoutMs: 60000, now })
  assert.equal(settled.length, 1, 'a failed dispatch that never reached the hub is backfilled')
  assert.equal(store.outbox.get('dlv-dsp-2').payload.includes('aborted'), true)
  assert.equal(store.outbox.get('dlv-dsp-2').fromSessionId, 'b2', 'the failure relay also names its branch')
  assert.equal(store.outbox.get('dlv-dsp-2').task, '任务乙')
  ok('D2 已 failed 但从未送达 → 启动对账补发回执')
}

// ---- R42: relay 重复投递修复（中断回执只送达一次）----
// 真实病例（store + hub 会话日志双向实证）：同一批巡检里同分支同任务的两条派发
// （中枢在 host 工具报错后重试派发）各自投了一份逐字相同的「⏹ 中断终态」relay；
// 插件重载后中断清单 notice 又整批重投（内存签名去重不跨重载）。
const { deliverRelay } = await import('../src/observe.ts')
const { notifyInterruptedDispatches } = await import('../src/resume.ts')
// A LIVE hub that counts every followup, plus the R33 message-factory seam so no
// host module is needed. A fresh deps object over the SAME store simulates a
// plugin reload (module state gone, ledger kept).
const liveDeps = (dispatches, extra = {}) => {
  const sent = []
  const store = { dispatches: table(dispatches), outbox: table(), episodes: table(), topicsets: table(), ...extra }
  const ctx = { agents: { get: (id) => (id === 'hub' ? { followup: (message) => sent.push(message) } : undefined) } }
  const deps = {
    ctx, store,
    config: { enabled: true, maxTokensPolicy: 'deliver-partial' },
    logger,
    createMessage: (input) => ({ content: input.content, source: input.source }),
  }
  return { deps, store, sent }
}

{
  // 同一派发：连续多次巡检 + 重载（新 deps、同一 store）都只投一次。
  const stale = now - 3600000
  const seed = [['dsp-r1', { branchSessionId: 'b-r1', task: '任务甲', hubSessionId: 'hub', startSeq: 0, status: 'dispatched', createdAt: stale, updatedAt: stale }]]
  const first = liveDeps(seed)
  const one = await settleInterruptedDispatches(first.deps, { timeoutMs: 60000, now, reason: '超时未结算' })
  assert.equal(one.length, 1, 'the first sweep interrupts the stale dispatch')
  assert.equal(first.sent.length, 1, 'exactly one relay reaches the hub')
  assert.equal(first.store.outbox.get('dlv-dsp-r1').status, 'relayed')
  const two = await settleInterruptedDispatches(first.deps, { timeoutMs: 60000, now })
  assert.equal(two.length, 0, 'a second sweep in the SAME process sends nothing')
  assert.equal(first.sent.length, 1)
  // reload: fresh deps (fresh module state), same ledger.
  const reloaded = liveDeps([...first.store.dispatches.entries()], { outbox: first.store.outbox })
  const three = await settleInterruptedDispatches(reloaded.deps, { timeoutMs: 60000, now })
  assert.equal(three.length, 0, 'after a reload the ledger alone suppresses the re-send')
  assert.equal(reloaded.sent.length, 0, 'no duplicate relay after reload')
  assert.equal(first.store.outbox.size, 1, 'still exactly one outbox row')
  ok('R42-1 中断派发多次巡检/重载只投一次（持久幂等）')
}

{
  // deliver 自身的持久守卫：已 relayed/confirmed 的行任何路径都不再发送。
  const stale = now - 3600000
  const { deps, store, sent } = liveDeps([['dsp-r2', { branchSessionId: 'b-r2', task: '任务乙', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', createdAt: stale, updatedAt: stale }]])
  await deliverRelay(deps, { deliveryId: 'dlv-dsp-r2', dispatchId: 'dsp-r2', hubSessionId: 'hub', text: '回执一' })
  assert.equal(sent.length, 1)
  await deliverRelay(deps, { deliveryId: 'dlv-dsp-r2', dispatchId: 'dsp-r2', hubSessionId: 'hub', text: '回执一（重试）' })
  assert.equal(sent.length, 1, 'an already-relayed delivery is never re-sent')
  assert.equal(store.outbox.get('dlv-dsp-r2').status, 'relayed', 'and the confirmation is not destroyed')
  await store.outbox.update('dlv-dsp-r2', (r) => ({ ...r, status: 'confirmed' }))
  await deliverRelay(deps, { deliveryId: 'dlv-dsp-r2', dispatchId: 'dsp-r2', hubSessionId: 'hub', text: '回执一（再次）' })
  assert.equal(sent.length, 1, 'a confirmed delivery is final')
  ok('R42-2 deliver 持久守卫：relayed/confirmed 不重投、不覆盖确认')
}

{
  // 同分支 + 同任务的两条派发（中枢重试派发）在同一批巡检里只投一份回执。
  const stale = now - 3600000
  const seed = [
    ['dsp-r3a', { branchSessionId: 'b-r3', task: '同一个任务', hubSessionId: 'hub', startSeq: 0, status: 'dispatched', createdAt: stale, updatedAt: stale }],
    ['dsp-r3b', { branchSessionId: 'b-r3', task: '同一个任务', hubSessionId: 'hub', startSeq: 0, status: 'dispatched', createdAt: stale + 14000, updatedAt: stale + 14000 }],
  ]
  const { deps, store, sent } = liveDeps(seed)
  const settled = await settleInterruptedDispatches(deps, { timeoutMs: 60000, now })
  assert.equal(settled.length, 2, 'both dispatch rows are still marked interrupted')
  assert.equal(store.dispatches.get('dsp-r3a').status, 'interrupted')
  assert.equal(store.dispatches.get('dsp-r3b').status, 'interrupted')
  assert.equal(sent.length, 1, 'the twin is NOT re-sent: one relay for one logical interruption')
  assert.equal(store.outbox.get('dlv-dsp-r3b').suppressedOf, 'dsp-r3a', 'the twin ledger row names the dispatch that carried it')
  assert.equal(store.outbox.get('dlv-dsp-r3b').status, 'relayed', 'and is marked handled so flush never retries it')
  assert.equal(store.outbox.size, 2, 'both rows exist in the ledger')
  // 换一批（不同任务）不受影响：照样投递。
  const other = liveDeps([['dsp-r3c', { branchSessionId: 'b-r3', task: '另一个任务', hubSessionId: 'hub', startSeq: 0, status: 'dispatched', createdAt: stale, updatedAt: stale }]])
  const sent2 = await settleInterruptedDispatches(other.deps, { timeoutMs: 60000, now })
  assert.equal(sent2.length, 1)
  assert.equal(other.sent.length, 1, 'a different task on the same branch is still announced')
  ok('R42-3 同分支同任务的双重派发只投一份（ledger 代投标记）')
}

{
  // 中断清单 notice 的持久增量：重载（全新签名表）后不重复公告。
  const stale = now - 3600000
  const seed = [
    ['dsp-r4a', { topicSetId: 'ts-1', branchSessionId: 'b-r4', task: '任务甲', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', turnEndReason: 'silent', createdAt: stale, updatedAt: stale }],
    ['dsp-r4b', { topicSetId: 'ts-1', branchSessionId: 'b-r4', task: '任务乙', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', turnEndReason: 'silent', createdAt: stale, updatedAt: stale }],
  ]
  const first = liveDeps(seed, { topicsets: table([['ts-1', { workspaceKey: 'ws', title: '集一', summary: '', keywords: [], status: 'active', members: [], createdAt: now, updatedAt: now, lastActiveAt: now }]]) })
  // ResumeDeps 未声明 createMessage（生产走 host 锚）；先赋给变量再传，绕过字面量
  // 的多余属性检查——deliver 在运行时仍会优先用它（R33 测试缝）。
  const rdeps = { ctx: first.deps.ctx, store: first.store, logger, createMessage: first.deps.createMessage }
  const n1 = await notifyInterruptedDispatches(rdeps, { now, state: { signatures: new Map() } })
  assert.equal(n1, 1, 'the first pass announces the batch once')
  assert.equal(first.sent.length, 1, 'one notice message reaches the hub')
  assert.ok(String(first.sent[0].content[0].text).includes('2 个被中断的任务'), 'the notice lists both dispatches')
  assert.equal(!!first.store.dispatches.get('dsp-r4a').interruptNoticedAt, true, 'the delta marker is persisted')
  assert.equal(!!first.store.dispatches.get('dsp-r4b').interruptNoticedAt, true)
  // reload: fresh signature map (the old in-memory dedup is gone), same ledger.
  const reloaded = liveDeps([...first.store.dispatches.entries()], { outbox: first.store.outbox, topicsets: first.store.topicsets })
  const rdeps2 = { ctx: reloaded.deps.ctx, store: reloaded.store, logger, createMessage: reloaded.deps.createMessage }
  const n2 = await notifyInterruptedDispatches(rdeps2, { now, state: { signatures: new Map() } })
  assert.equal(n2, 0, 'after a reload the SAME batch is not re-announced')
  assert.equal(reloaded.sent.length, 0, 'no duplicate notice after reload')
  // 清单刷新：新中断加入时只公告新增的那条。
  await reloaded.store.dispatches.put('dsp-r4c', { topicSetId: 'ts-1', branchSessionId: 'b-r4', task: '任务丙', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', turnEndReason: 'silent', createdAt: stale, updatedAt: stale })
  const n3 = await notifyInterruptedDispatches(rdeps2, { now, state: { signatures: new Map() } })
  assert.equal(n3, 1, 'a new interruption is announced')
  assert.equal(reloaded.sent.length, 1, 'exactly one new notice')
  assert.ok(String(reloaded.sent[0].content[0].text).includes('dsp-r4c'), 'the delta notice carries only the new dispatch')
  assert.ok(!String(reloaded.sent[0].content[0].text).includes('dsp-r4a'), 'and never re-lists the announced ones')
  ok('R42-4 中断公告持久增量：重载/清单刷新不重复（只报新增）')
}

{
  const fresh = now - 1000
  const { deps: freshDeps, store: freshStore } = dDeps([['dsp-3', { branchSessionId: 'b3', task: '任务丙', hubSessionId: 'hub', startSeq: 0, status: 'dispatched', lastActivityAt: fresh, createdAt: fresh, updatedAt: fresh }]])
  const quietRun = await settleInterruptedDispatches(freshDeps, { timeoutMs: 60000, now })
  assert.equal(quietRun.length, 0, 'a live branch with recent activity is untouched')
  assert.equal(freshStore.dispatches.get('dsp-3').status, 'dispatched')
  // dispose path: timeout 0 interrupts anything still open
  const drained = await settleInterruptedDispatches(freshDeps, { timeoutMs: 0, now, reason: '插件重载/卸载导致分支中断' })
  assert.equal(drained.length, 1)
  assert.equal(freshStore.outbox.get('dlv-dsp-3').payload.includes('插件重载/卸载'), true)
  ok('D3 活跃分支不误伤；插件卸载时 timeout=0 立即结算在途派发')
}

// ---- panel wire contract: registration, binding, client parity ----
// Regression gate for the 2026-11-18 GUI 404: attachPanel used to read
// `ctx.typert.register(...)` (a proxy property that throws without inject)
// inside a silent catch, so no descriptor ever reached the typert registry and
// the API Gateway answered 404 for every /api/supermemoryPanel/* call.
const { attachPanel } = await import('../src/panel.ts')
const { PANEL_REMOTE } = await import('../src/client/remote.ts')

const member = (sessionId, status, lastActiveAt, kind = 'fork') => ({ sessionId, kind, title: sessionId, summary: '', status, lastActiveAt })
const topicSet = (id, status, members, lastActiveAt = now) => ({ workspaceKey: 'ws', title: id, summary: '', keywords: [], status, members, createdAt: now, updatedAt: now, lastActiveAt })
const panelStore = () => fakeStore({
  topicsets: [
    ['ts-live', topicSet('ts-live', 'active', [member('branch-1', 'live', now - 1000), member('branch-2', 'idle', now), member('hub-root', 'live', now - 2000, 'root'), member('branch-fresh', 'live', now - 1500, 'root')])],
    ['ts-other', topicSet('ts-other', 'active', [member('branch-1', 'live', now - 5000)], now - 6000)],
    ['ts-archived', topicSet('ts-archived', 'archived', [member('branch-3', 'live', now)])],
  ],
  // R35: the non-member `session-*` badge is driven by POSITIVE hub records, not
  // by the id shape.
  hubs: [
    ['session-plain', { workspaceKey: 'ws', sessionId: 'session-plain', title: '中枢', source: 'panel', createdAt: now, updatedAt: now }],
  ],
})
const fakeCtx = (services) => ({
  provide: (key, value) => { services[key] = value },
  get: (name) => (name === 'typert' ? services.typert : services[name]),
  effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
})

{
  const warnings = []
  const originalWarn = console.warn
  console.warn = (...args) => { warnings.push(args.map(String).join(' ')) }
  const registered = []
  const services = { typert: { register: (contribution) => { registered.push(contribution); return () => {} } } }
  attachPanel(fakeCtx(services), panelStore())
  console.warn = originalWarn
  assert.equal(registered.length, 1, 'attachPanel must register exactly one contribution')
  assert.equal(warnings.length, 0, 'a healthy host must not warn')
  const contribution = registered[0]
  assert.equal(contribution.package, 'dsh-supermemory')
  assert.equal(contribution.face, 'host')
  const hostIds = contribution.invocations.map((d) => d.id)
  assert.ok(hostIds.includes('dsh-supermemory#supermemoryPanel/listTopicSets'))
  assert.ok(hostIds.includes('dsh-supermemory#supermemoryPanel/sessionBadge'))
  const service = services.supermemoryPanel
  assert.ok(service, 'the panel service must be provided as supermemoryPanel')
  assert.equal(service.typertRemote.serviceKey, 'supermemoryPanel')
  assert.equal(service.typertRemote.service, service, 'the binding must point at the instance')
  assert.equal(service.typertRemote.namespace, 'supermemoryPanel')
  assert.equal(Object.keys(service).includes('typertRemote'), false, 'the binding must stay non-enumerable')
  // every descriptor must satisfy the host validateInvocation rules
  for (const d of contribution.invocations) {
    assert.ok(d.id.length > 0, 'invocation id must be nonempty')
    assert.ok(d.service.length > 0 && !d.service.includes('#'), 'service key must be a segment')
    assert.match(d.namespace, /^[A-Za-z0-9_$.-]+$/)
    assert.match(d.method, /^[A-Za-z0-9_$.-]+$/)
    assert.ok(d.result.typeSymbol.length > 0)
    assert.equal(typeof d.result.create, 'function')
    for (const parameter of d.parameters) {
      assert.match(parameter.name, /^[A-Za-z0-9_$.-]+$/)
      assert.match(parameter.wire, /^[A-Za-z0-9_$.-]+$/)
      assert.ok(parameter.codec.typeSymbol.length > 0)
      assert.equal(typeof parameter.codec.create, 'function')
    }
  }
  const clientIds = PANEL_REMOTE.descriptors.map((d) => d.id)
  assert.deepEqual([...hostIds].sort(), [...clientIds].sort(), 'host and client descriptor id sets must match')
  // Arity parity, not just id parity. The mounted client api validates the
  // ARGUMENT COUNT against the CLIENT declaration, so a method the host declares
  // with parameters but the client declares 0-arity throws at call time
  // ("client api: supermemoryPanel/listTools expected 0 argument(s), got 1") and
  // takes the whole panel down with it. Id-set parity alone cannot see that, so
  // the parameter contract is compared name by name, optionality included.
  const contractOf = (descriptor) => descriptor.parameters.map((p) => `${p.name}${p.acceptsUndefined ? '?' : ''}`)
  for (const hostDescriptor of contribution.invocations) {
    const clientDescriptor = PANEL_REMOTE.descriptors.find((d) => d.id === hostDescriptor.id)
    assert.ok(clientDescriptor, `the client half must declare ${hostDescriptor.id}`)
    assert.deepEqual(
      contractOf(clientDescriptor),
      contractOf(hostDescriptor),
      `parameter contract drift on ${hostDescriptor.id}: host [${contractOf(hostDescriptor)}] vs client [${contractOf(clientDescriptor)}]`,
    )
  }
  ok('E1 面板 typert 注册：ctx.get(typert) 注册一次 + typertRemote 绑定 + 描述符合法 + 合同 parity（id 集合 + 逐方法参数契约）')
}

{
  const services = { typert: { register: () => () => {} } }
  attachPanel(fakeCtx(services), panelStore())
  const service = services.supermemoryPanel
  assert.deepEqual(service.sessionBadge('branch-1'), { kind: 'branch', topicSetId: 'ts-live', topicSetTitle: 'ts-live', status: 'live' }, 'two hits resolve to the newest lastActiveAt')
  assert.deepEqual(service.sessionBadge('branch-2'), { kind: 'branch', topicSetId: 'ts-live', topicSetTitle: 'ts-live', status: 'idle' })
  // R31 需求②: an archived set never marks a branch — and the id shape decides
  // the non-member case, so a plugin branch is `none` (no badge), never a hub.
  assert.deepEqual(service.sessionBadge('branch-3'), { kind: 'none' }, 'an archived topic set never marks a branch (and a branch-* id is not a hub)')
  // R19 需求③④：root member = the set's own hub conversation. It must NOT be
  // labelled a branch (the R18 bug) and must carry its topic-set name instead.
  assert.deepEqual(service.sessionBadge('hub-root'), { kind: 'hub-set', topicSetId: 'ts-live', topicSetTitle: 'ts-live' })
  // A fresh dispatch records kind 'root' (its own session root) but its id is
  // `branch-*`: it must stay a branch, never become a hub-set.
  assert.deepEqual(service.sessionBadge('branch-fresh'), { kind: 'branch', topicSetId: 'ts-live', topicSetTitle: 'ts-live', status: 'live' })
  // R35: the non-member rule is POSITIVE evidence (hub_sessions record), never
  // the `session-*` id shape — a stale/foreign session-* id must not claim the
  // 中枢 badge just because of how it was minted.
  assert.deepEqual(service.sessionBadge('session-plain'), { kind: 'hub' }, 'a session-* id WITH a hub record is a hub')
  assert.deepEqual(service.sessionBadge('session-unrecorded'), { kind: 'none' },
    'a session-* id WITHOUT a hub record gets no badge (id shape is not a role)')
  assert.deepEqual(service.sessionBadge('hub-session'), { kind: 'none' }, 'an id this plugin cannot classify is not a hub')
  assert.deepEqual(service.sessionBadge('branch-lonely'), { kind: 'none' }, 'a plugin branch with no set yet gets no badge')
  ok('E2 sessionBadge：fork→分支（最新 lastActiveAt），root→hub-set，非成员按正证据（hub 记录→hub，无记录→none）')
}

// ---- R35: routing must use the ONE branch authority (resolveRole) ----
{
  // Regression: route.ts used to own a local prefix+fork branch rule that missed
  // `dispatches.branchSessionId`. A dispatch branch reached through mode:continue
  // on a non-branch-* id was therefore routed as a hub (topic hint injected).
  const { routeBatch } = await import('../src/route.ts')
  const { workspaceKeyOf } = await import('../src/store.ts')
  const cwd = process.cwd()
  const ws = workspaceKeyOf(cwd)
  const routeNow = Date.now()
  const routeStore = fakeStore({
    topicsets: [['ts-route', {
      workspaceKey: ws, title: '构建命令发布', summary: '', keywords: ['构建'], status: 'active',
      members: [], createdAt: routeNow, updatedAt: routeNow, lastActiveAt: routeNow,
    }]],
    dispatches: [['dsp-route', {
      branchSessionId: 'session-route-branch', task: '路由分支', hubSessionId: 'session-route-hub',
      startSeq: 0, status: 'dispatched', capability: '', title: '', tags: [],
      createdAt: routeNow, updatedAt: routeNow,
    }]],
  })
  const routeDeps = {
    store: routeStore,
    config: { enabled: true, driftTurns: 3, driftThreshold: 0.2, hint: true, planProfile: 'candidate-gated', topicShadow: false, llmFallback: false },
    logger: { warn: () => {}, info: () => {} },
  }
  const routeAgent = (id) => ({ id, session: { header: { cwd } } })
  const control = await routeBatch(undefined, routeDeps, routeAgent('session-route-plain'), 'session-route-plain', '构建命令发布 发布流程')
  assert.ok(control.card?.includes('[supermemory-相关话题候选]'),
    'an ordinary session still gets the silent topic hint')
  const branch = await routeBatch(undefined, routeDeps, routeAgent('session-route-branch'), 'session-route-branch', '构建命令发布 发布流程')
  assert.deepEqual(branch, {},
    'a dispatch branch (only dispatches.branchSessionId) is not routed like a hub')
  ok('R35-3 路由跳过分支统一走 resolveRole：dispatches.branchSessionId 命中的会话不再注入话题提示，普通会话行为不变')
}

// ---- R41 需求③: direct session names + one-time cleanup of prefixed titles ----
{
  const { migrateHubSessionTitles, HUB_TITLES_MIGRATION_VERSION } = await import('../src/hub-title-migration.ts')
  const { hubSessionTitle, workspaceLabel } = await import('../src/hub-sessions.ts')
  const { branchTitleFor } = await import('../src/branch-meta.ts')
  const { describeSessionTitle, stripLeadingDescription } = await import('../src/title.ts')
  const cwd = process.cwd()
  // R43 需求②③: a hub name is 「<工作区名> · <主题>」, so every expectation
  // below derives the label instead of hardcoding the repo directory name.
  const ws = workspaceLabel(cwd)

  // 1) generation: the work itself, no brand prefix / id token / lead-in.
  assert.equal(describeSessionTitle('R31：整理发布流程'), '整理发布流程')
  assert.equal(describeSessionTitle('任务：修构建'), '修构建')
  assert.equal(describeSessionTitle('分支 · 补测试'), '补测试')
  assert.equal(describeSessionTitle('R41-B · 任务：设置页签'), '设置页签')
  assert.equal(describeSessionTitle(''), '新会话')
  assert.equal(hubSessionTitle('session-abcd1234'), '新会话', 'no content and no workspace = neutral name, never an id token')
  assert.equal(hubSessionTitle('session-abcd1234', 'R41：检查设置页签'), '检查设置页签', 'without a workspace the topic stands alone')
  assert.equal(branchTitleFor('R31：修构建'), '修构建', 'branch title is the task, not the round label')

  // R42: the strip now also covers 「Rnn + 单个空格」 (dispatch titles are
  // «R32 只读复核：…»); the anchor is what keeps mid-sentence mentions safe.
  assert.equal(stripLeadingDescription('R31 的需求'), '的需求', 'R42: a round token at the START strips after one space')
  assert.equal(stripLeadingDescription('参考 R31 的实现'), '参考 R31 的实现', 'a round MENTIONED inside a sentence is never mutilated')

  // R42: the strip now also covers the label forms 「项目：」「背景：」「仓库：」
  // (a label keeps requiring a separator).
  assert.equal(stripLeadingDescription('R32 只读复核：代码落地质量'), '只读复核：代码落地质量', 'Rnn + single space strips at the start')
  assert.equal(stripLeadingDescription('第 3 轮 收尾'), '收尾', '第 N 轮 + space strips')
  assert.equal(stripLeadingDescription('Round 3 总结'), '总结', 'Round N + space strips')
  assert.equal(stripLeadingDescription('项目：整理发布'), '整理发布', 'a 项目： label strips')
  assert.equal(stripLeadingDescription('背景：仓库 F:\\repo'), '仓库 F:\\repo', 'a 背景： label strips')
  assert.equal(stripLeadingDescription('仓库：F:\\repo'), 'F:\\repo', 'a 仓库： label strips')
  assert.equal(stripLeadingDescription('需求分析：保持完整'), '需求分析：保持完整', 'a label WORD without a separator stays whole')
  assert.equal(describeSessionTitle('R38 只读核验：重载后运行时数据是否落库'), '只读核验：重载后运行时数据是否落库')

  // 2) one-time migration: only old branded/legacy hubs and plugin branches are
  //    touched; content comes from the first user message when readable.
  const titles = new Map([
    ['session-brand1', 'SuperMemory 中枢 · rand'],   // branded hub, readable content
    ['session-legacy2', '新会话 · lega'],             // pre-R31 hub, readable content
    ['session-useredit', '我自己起的名字'],             // user rename → never touched
    ['branch-work1', '话题集甲 · R31：修构建'],          // branch: strip set prefix + lead-in
    ['session-child4', 'SuperMemory 中枢 · hild'],    // parented → not a hub
    ['session-agent5', 'SuperMemory 中枢 · gent'],    // subagent → not a hub
  ])
  const contents = new Map([
    ['session-brand1', 'R41：检查设置页签'],
    ['session-legacy2', '整理发布流程'],
  ])
  const records = [
    { header: { id: 'session-brand1', cwd } },
    { header: { id: 'session-legacy2', cwd } },
    { header: { id: 'session-useredit', cwd } },
    { header: { id: 'branch-work1', cwd } },
    { header: { id: 'session-child4', cwd, parentSession: 'session-parent' } },
    { header: { id: 'session-agent5', cwd, origin: 'subagent' } },
  ]
  const writes = []
  const titleService = {
    get: (session) => ({ title: titles.get(session.id) ?? '' }),
    rename: (session, text) => { writes.push([session.id, text]); titles.set(session.id, text) },
  }
  const ctx = {
    sessions: { get: (id) => (titles.has(id) ? { id, append: () => {} } : undefined) },
    get: (name) => (name === 'sessionTitle' ? titleService : undefined),
  }
  const seam = {
    listSessions: async () => records,
    readTitleSnapshots: async (ids) => ids.map((id) => ({ sessionId: id, status: 'fulfilled', value: { title: { title: titles.get(id) ?? '' } } })),
    readSurface: async (id) => ({
      events: contents.has(id)
        ? [{ type: 'user/message', data: { message: { content: [{ type: 'text', text: contents.get(id) }] } } }]
        : [],
    }),
  }
  const ctxWithSeam = { ...ctx, get: (name) => (name === 'sessionQuery' ? seam : name === 'sessionTitle' ? titleService : undefined) }
  const quiet = { warn: () => {}, info: () => {} }
  const member = { sessionId: 'branch-work1', kind: 'fork', title: '话题集甲 · R31：修构建', summary: '', status: 'idle', modelOverridden: false, lastActiveAt: 1 }
  const store = {
    meta: table(),
    hubs: table(),
    topicsets: table([['ts-a', { workspaceKey: cwd, title: '话题集甲', summary: '', keywords: [], status: 'active', members: [member], createdAt: 1, updatedAt: 1, lastActiveAt: 1 }]]),
    dispatches: table([['d1', {
      topicSetId: 'ts-a', branchSessionId: 'branch-work1', task: 'R31：修构建', hubSessionId: 'session-brand1',
      startSeq: 0, status: 'queued', title: 'R31：修构建', tags: [], capability: '', createdAt: 1, updatedAt: 1,
    }]]),
  }

  const dry = await migrateHubSessionTitles({ ctx: ctxWithSeam, store, logger: quiet }, { dryRun: true, ignoreMarker: true })
  assert.equal(dry.status, 'planned')
  assert.equal(dry.plan.length, 3, 'branded hub + legacy hub + work branch (user title, child, subagent excluded)')
  assert.deepEqual(
    dry.plan.map((row) => row.sessionId + ' => ' + row.to).sort(),
    ['branch-work1 => 修构建', `session-brand1 => ${ws} · 检查设置页签`, `session-legacy2 => ${ws} · 整理发布流程`],
  )
  assert.equal(writes.length, 0, 'dry-run writes nothing')
  assert.equal(store.dispatches.get('d1').title, 'R31：修构建', 'dry-run does not clean durable titles')

  const applied = await migrateHubSessionTitles({ ctx: ctxWithSeam, store, logger: quiet }, { ignoreMarker: true })
  assert.equal(applied.status, 'applied')
  assert.equal(applied.renamed, 3)
  assert.equal(titles.get('session-useredit'), '我自己起的名字', 'a user-renamed title is never overwritten')
  assert.equal(store.hubs.get('session-brand1')?.title, `${ws} · 检查设置页签`, 'a branded hub gets a positive record BEFORE the prefix disappears (R35 evidence)')
  assert.equal(store.hubs.get('session-brand1')?.source, 'title-migration')
  assert.equal(store.dispatches.get('d1').title, '修构建', 'durable dispatch title is cleaned')
  assert.equal(store.topicsets.get('ts-a').members[0].title, '修构建', 'durable branch member title is cleaned')
  assert.equal(store.meta.get('hub-titles')?.hubTitlesMigrationVersion, HUB_TITLES_MIGRATION_VERSION, 'a clean pass writes the version-2 marker')

  // 3) marker guard + no-host degradation.
  const again = await migrateHubSessionTitles({ ctx: ctxWithSeam, store, logger: quiet })
  assert.equal(again.status, 'already-done')
  assert.equal(again.renamed, 0)
  const noHost = await migrateHubSessionTitles({ ctx: undefined, store: { meta: table() }, logger: quiet }, { ignoreMarker: true })
  assert.equal(noHost.status, 'no-host')
  ok('R41-1 会话名称直接描述工作内容：生成去品牌前缀/令牌前缀（48 字）；迁移只改旧前缀中枢+插件分支（用户改名/子代理/子会话不碰），先写 hub 记录再改名，标记 v2 幂等 + durable 标题同步清理')

// ---- R42 需求③ 收尾：前缀规则补强 + 冷会话兜底 + 迁移 marker 收敛 ----
{
  const { migrateHubSessionTitles, finishPendingHubTitle, attachPendingHubTitleRename, HUB_TITLES_MIGRATION_VERSION } = await import('../src/hub-title-migration.ts')
  const { isLegacyHubTitle, isNeutralHubTitle, durableHubTitle, listHubSessions, workspaceLabel } = await import('../src/hub-sessions.ts')
  const cwd = process.cwd()
  assert.equal(HUB_TITLES_MIGRATION_VERSION, 3, 'R42 bumps the marker to v3')
  // R43 需求②: hub names are workspace-qualified, so the cold-session
  // expectations below derive the label rather than hardcode the repo name.
  const ws = workspaceLabel(cwd)

  // 1) legacy detection: brand prefix and 新会话 · <id> are legacy; a bare
  //    neutral name must not be treated as legacy.
  assert.equal(isLegacyHubTitle('SuperMemory 中枢 · ry6q'), true)
  assert.equal(isLegacyHubTitle('新会话 · s5vx5v'), true)
  assert.equal(isLegacyHubTitle('新会话'), false, 'the neutral name is not a legacy shape')
  assert.equal(isLegacyHubTitle('重载后只读核验'), false)

  // 2) the rail fallback: a COLD session keeps its legacy host title; the row
  //    shows the DURABLE record title instead (pure store read, no live session).
  const hubRow = (over = {}) => ({ workspaceKey: cwd, sessionId: 'session-cold', title: '', source: 'title-migration', createdAt: now, updatedAt: now, ...over })
  const fallbackStore = {
    hubs: table([
      ['session-cold', hubRow({ title: '重载后只读核验' })],
      ['session-warm', hubRow({ sessionId: 'session-warm', title: '直接描述的名字' })],
    ]),
    topicsets: table(),
    dispatches: table(),
  }
  const seam = {
    listSessions: async () => [
      { header: { id: 'session-cold', cwd } },
      { header: { id: 'session-warm', cwd } },
      { header: { id: 'session-norecord', cwd } },
    ],
    readTitleSnapshots: async (ids) => ids.map((id) => ({
      sessionId: id, status: 'fulfilled',
      value: { title: { title: id === 'session-cold' ? '新会话 · cold' : id === 'session-warm' ? 'SuperMemory 中枢 · warm' : 'SuperMemory 中枢 · nore' } },
    })),
  }
  const railCtx = { get: (name) => (name === 'sessionQuery' ? seam : undefined), sessions: { get: () => undefined } }
  const railRows = await listHubSessions(railCtx, fallbackStore, cwd)
  const byId = new Map(railRows.map((row) => [row.sessionId, row.title]))
  assert.equal(byId.get('session-cold'), '重载后只读核验', 'a legacy host title yields to the durable record title')
  assert.equal(byId.get('session-warm'), '直接描述的名字', 'a legacy host title yields to the durable record title (brand prefix case)')
  assert.equal(byId.get('session-norecord'), 'SuperMemory 中枢 · nore', 'without a durable record the host title stays')
  assert.equal(durableHubTitle(fallbackStore, 'session-cold'), '重载后只读核验')
  assert.equal(durableHubTitle(fallbackStore, 'session-norecord'), '', 'no record = no durable title')

  // 3) v3 convergence: an unattachable candidate is recorded as PENDING and the
  //    marker is still written, so the next startup does not rescan.
  const titles = new Map([['session-cold2', '新会话 · cold2']])
  const contents = new Map([['session-cold2', '重载后只读核验']])
  const live = new Set() // session-cold2 is NOT live during the startup pass
  const writes = []
  const titleService = {
    get: (session) => ({ title: titles.get(session.id) ?? '' }),
    rename: (session, text) => { titles.set(session.id, text); writes.push([session.id, text]) },
  }
  const coldSeam = {
    listSessions: async () => [{ header: { id: 'session-cold2', cwd } }],
    readTitleSnapshots: async (ids) => ids.map((id) => ({ sessionId: id, status: 'fulfilled', value: { title: { title: titles.get(id) ?? '' } } })),
    readSurface: async (id) => ({ events: [{ type: 'user/message', data: { message: { content: [{ type: 'text', text: contents.get(id) ?? '' }] } } }] }),
  }
  const coldCtx = {
    // R43: the live session carries its header cwd, which is the workspace
    // fallback when a pending id has no durable hub record.
    sessions: { get: (id) => (live.has(id) ? { id, header: { cwd }, append: () => {} } : undefined) },
    get: (name) => (name === 'sessionQuery' ? coldSeam : name === 'sessionTitle' ? titleService : undefined),
  }
  const coldStore = {
    meta: table(),
    hubs: table(),
    topicsets: table(),
    dispatches: table([['d-cold', {
      topicSetId: 'ts-a', branchSessionId: 'branch-cold', task: 'R32 只读复核：x', hubSessionId: 'session-cold2',
      startSeq: 0, status: 'delivered', title: 'R32 只读复核：x', tags: [], capability: '', createdAt: 1, updatedAt: 1,
    }]]),
  }
  const pass = await migrateHubSessionTitles({ ctx: coldCtx, store: coldStore, logger: quiet }, { ignoreMarker: true })
  assert.equal(pass.status, 'applied')
  assert.equal(pass.pending, 1, 'the unattachable candidate is pending')
  const marker = coldStore.meta.get('hub-titles')
  assert.equal(marker?.hubTitlesMigrationVersion, 3)
  assert.deepEqual(marker?.hubTitlesPendingIds, ['session-cold2'], 'the pending id is recorded')
  assert.equal(coldStore.dispatches.get('d-cold').title, '只读复核：x', 'durable dispatch titles are still cleaned this pass')
  const converged = await migrateHubSessionTitles({ ctx: coldCtx, store: coldStore, logger: quiet })
  assert.equal(converged.status, 'already-done', 'the marker converged: no rescan on the next startup')

  // 4) the first live event finishes the pending rename and settles the id.
  assert.equal(await finishPendingHubTitle({ ctx: coldCtx, store: coldStore, logger: quiet }, 'session-cold2'), 'no-host', 'still not live = stays pending')
  live.add('session-cold2')
  assert.equal(await finishPendingHubTitle({ ctx: coldCtx, store: coldStore, logger: quiet }, 'session-cold2'), 'renamed')
  assert.equal(titles.get('session-cold2'), `${ws} · 重载后只读核验`, 'the cold session is renamed from its first user message')
  assert.deepEqual(coldStore.meta.get('hub-titles')?.hubTitlesPendingIds ?? [], [], 'the pending set drained')
  assert.ok((coldStore.meta.get('hub-titles')?.hubTitlesProcessedIds ?? []).includes('session-cold2'))
  assert.equal(await finishPendingHubTitle({ ctx: coldCtx, store: coldStore, logger: quiet }, 'session-cold2'), 'not-pending')

  // 5) the hook: one session/event listener renames pending ids on first activity.
  let listener
  const hookCtx = { ...coldCtx, on: (_type, cb) => { listener = cb; return () => {} } }
  const off = attachPendingHubTitleRename(hookCtx, coldStore, quiet)
  assert.equal(typeof listener, 'function', 'the hook registers one session/event listener')
  assert.equal(typeof off, 'function')
  await coldStore.meta.put('hub-titles', { hubTitlesMigrationVersion: 3, hubTitlesPendingIds: ['session-cold3'], hubTitlesProcessedIds: ['session-cold2'] })
  titles.set('session-cold3', '新会话 · cold3')
  // cold3 is pending but has no session object yet -> stays pending.
  await new Promise((resolve) => { listener({ id: 'session-cold3' }); setTimeout(resolve, 10) })
  assert.deepEqual(coldStore.meta.get('hub-titles')?.hubTitlesPendingIds ?? [], ['session-cold3'], 'an unreachable id stays pending')
  // now it goes live with readable content -> renamed and settled.
  live.add('session-cold3')
  contents.set('session-cold3', '冷会话补改名')
  await new Promise((resolve) => { listener({ id: 'session-cold3' }); setTimeout(resolve, 10) })
  assert.equal(titles.get('session-cold3'), `${ws} · 冷会话补改名`)
  assert.deepEqual(coldStore.meta.get('hub-titles')?.hubTitlesPendingIds ?? [], [], 'the hook drains the pending set')
  assert.equal(writes.filter(([id]) => id === 'session-cold2').length, 1, 'a settled id is not renamed twice')
  off()

  // 6) durable hub records are cleaned by the same rule.
  const hubCleanStore = {
    meta: table(),
    hubs: table([['session-legacy-hub', hubRow({ sessionId: 'session-legacy-hub', title: '背景：仓库 F:\\repo（DSH 插件）。面板页…' })]]),
    topicsets: table(),
    dispatches: table(),
  }
  await migrateHubSessionTitles({ ctx: coldCtx, store: hubCleanStore, logger: quiet }, { ignoreMarker: true })
  assert.equal(hubCleanStore.hubs.get('session-legacy-hub')?.title, '仓库 F:\\repo（DSH 插件）。面板页…', 'hub record titles are cleaned too')
  ok('R42-5 会话名称收尾：前缀规则补强（Rnn+空格/标签形式，句中轮次不误伤）+ 冷会话面板兜底（旧前缀让位记录标题）+ 迁移 marker v3 收敛（pending 集合 + 首事件补改名 + hub 记录标题同步清理）')
}

// ---- R43: card click must not become 新建 + hub/branch names say the topic ----
{
  const { hubSessionTitle, isNeutralHubTitle, workspaceLabel, listHubSessions } = await import('../src/hub-sessions.ts')
  const { describeSessionTitle } = await import('../src/title.ts')
  const { composeBranchTitle, TITLE_MAX_BYTES } = await import('../src/session-title/policy.ts')
  const cwd = 'F:\\10-SuperMemory'
  const ws = workspaceLabel(cwd)
  assert.equal(ws, '10-SuperMemory', 'the workspace label is the last path segment')

  // 1) hub naming: 「<工作区名> · <主题>」, never a bare 新会话.
  assert.equal(hubSessionTitle('session-x', '', cwd), '10-SuperMemory · 新会话',
    'no topic yet still says WHICH workspace (never the bare 新会话)')
  assert.equal(hubSessionTitle('session-x', 'R43：修卡片跳转', cwd), '10-SuperMemory · 修卡片跳转')
  assert.equal(hubSessionTitle('session-x', 'R43：修卡片跳转'), '修卡片跳转',
    'without a workspace path the topic stands alone (R41 shape)')
  const long = 'R43 需求：把分支卡片点击从跳新建改成打开对应会话，并让中枢与分支名称说清楚主题且允许更长'
  assert.equal(Buffer.byteLength(hubSessionTitle('session-x', long, cwd), 'utf8') <= TITLE_MAX_BYTES, true,
    'the workspace-qualified title respects the 80-byte budget')
  assert.ok(hubSessionTitle('session-x', long, cwd).startsWith('10-SuperMemory · '), 'the workspace prefix survives clipping')

  // 2) neutral detection: what may be upgraded, what must be kept.
  assert.equal(isNeutralHubTitle('新会话'), true)
  assert.equal(isNeutralHubTitle(''), true)
  assert.equal(isNeutralHubTitle('SuperMemory 中枢 · ry6q'), true, 'the old brand prefix is neutral (upgradeable)')
  assert.equal(isNeutralHubTitle('新会话 · s5vx5v'), true, 'the pre-R31 shape is neutral (upgradeable)')
  assert.equal(isNeutralHubTitle('10-SuperMemory · 新会话', cwd), true, 'the R43 default carries no topic')
  assert.equal(isNeutralHubTitle('10-SuperMemory · 修卡片跳转', cwd), false, 'a topic-bearing title is NOT neutral')
  assert.equal(isNeutralHubTitle('我自己起的名字', cwd), false, 'a human rename is kept')
  assert.equal(isNeutralHubTitle('重载后只读核验', cwd), false, 'a host/LLM title is kept')

  // 3) branch budget: ONE byte rule (80 UTF-8 bytes), no 60-character cut.
  const taskLong = 'R43 需求：把分支卡片点击从跳新建改成打开对应会话，并让中枢与分支会话名称都说清楚主题且允许更长一些，避免过度截断'
  const branch = composeBranchTitle(taskLong)
  assert.ok(Buffer.byteLength(branch, 'utf8') <= TITLE_MAX_BYTES, 'the branch title respects the host byte budget')
  assert.ok(branch.startsWith('把分支卡片点击'), 'descriptive lead-in stripped')
  assert.equal(branch.includes('\uFFFD'), false, 'no half character')
  assert.equal(composeBranchTitle('R43：修卡片跳转'), '修卡片跳转', 'a short task stays whole')
  assert.equal(describeSessionTitle('R43：修卡片跳转'), '修卡片跳转', 'the text helper still strips')

  // 5) the rail: a COLD hub whose host title is the new neutral default still
  //    shows the DURABLE topic (the R42 fallback, widened to the R43 shape).
  const railHubStore = {
    hubs: table([['session-cold4', { workspaceKey: cwd, sessionId: 'session-cold4', title: '重载后只读核验', source: 'panel', createdAt: 1, updatedAt: 1 }]]),
    topicsets: table(),
    dispatches: table(),
  }
  const railSeam = {
    listSessions: async () => [{ header: { id: 'session-cold4', cwd } }],
    readTitleSnapshots: async (ids) => ids.map((id) => ({
      sessionId: id, status: 'fulfilled', value: { title: { title: '10-SuperMemory · 新会话' } },
    })),
  }
  const railCtx2 = { get: (name) => (name === 'sessionQuery' ? railSeam : undefined), sessions: { get: () => undefined } }
  const railRows2 = await listHubSessions(railCtx2, railHubStore, cwd)
  assert.equal(railRows2[0]?.title, '重载后只读核验',
    'a neutral host title yields to the durable record title (R42 fallback widened to the R43 shape)')

  ok('R43-1 命名规则：中枢「<工作区名> · <主题>」（无主题=工作区+新会话）+ 中性名判定（可升级/须保留）+ 分支 80 字节预算（R59 起宿主写入口由 gate 接管，见 R59 段）')
}
}

// ---- R59: session-naming service — one write entry, deferred host writes ----
{
  const {
    applySessionTitle, attachSessionTitles, deferTitleTask, renameSession, resetAutoTitle,
    migrateSessionTitles, reconcileSessionTitle, resolveSessionTitle, sessionTitleOf, ensureMemberTitle,
    finalizeHubTitleFromMessage, startupSessionTitles, syncDispatchTitle,
  } = await import('../src/session-title/index.ts')
  const {
    clipTitleBytes, composeHubTitle, composeBranchTitle, validateManualTitle, TITLE_MAX_BYTES,
  } = await import('../src/session-title/policy.ts')
  const { branchTitleFor } = await import('../src/branch-meta.ts')
  const { finishPendingHubTitle } = await import('../src/hub-title-migration.ts')

  const WORKSPACE = 'F:\\10-SuperMemory'
  const WS_LABEL = '10-SuperMemory'
  const quiet = { warn: () => {}, info: () => {} }
  const flush = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))
  const titleWrites = []

  // A fake host with the REAL contract: any append/rename while it publishes an
  // event throws the exact re-entrant error (this is what the R43 hook ignored).
  const makeHost = () => {
    const titles = new Map()
    const sessions = new Map()
    const listeners = []
    const state = { publishing: false, failReentrantOnce: false }
    const emitTitle = (id, title) => {
      const s = sessions.get(id)
      s.seq = (s.seq ?? 0) + 1
      for (const cb of listeners) {
        cb({ id }, { type: 'session/title', seq: s.seq, time: Date.now(), data: { title, messageSeqs: [], source: { kind: 'user' } } })
      }
    }
    const service = {
      get: (s) => ({ title: titles.get(s.id) ?? '', eventSeq: s.seq ?? 0 }),
      rename: (s, value) => {
        if (state.publishing || state.failReentrantOnce) {
          state.failReentrantOnce = false
          throw new Error('session append cannot reenter while another append is being published')
        }
        titleWrites.push([s.id, value])
        titles.set(s.id, value)
        emitTitle(s.id, value)
      },
    }
    const live = (id) => {
      if (!sessions.has(id)) {
        sessions.set(id, {
          id,
          seq: 0,
          append(type, data) {
            if (state.publishing) throw new Error('session append cannot reenter while another append is being published')
            titleWrites.push([id, type])
            return data
          },
        })
      }
      return sessions.get(id)
    }
    const services = {}
    const ctx = {
      sessions: { get: (id) => sessions.get(id) },
      get: (name) => (name === 'sessionTitle' ? service : services[name]),
      on: (_type, cb) => { listeners.push(cb); return () => {} },
    }
    const emit = (id, event) => {
      for (const cb of listeners) cb({ id }, event)
    }
    return { ctx, titles, sessions, live, state, services, service, emit }
  }
  const seedHub = (store, id, title = '') => {
    store.hubs.put(id, {
      workspaceKey: WORKSPACE, sessionId: id, title, source: 'panel', lastSource: 'panel',
      createdAt: now, updatedAt: now,
    })
  }

  // R59-1: provisional -> final, exactly once, host and mirror in agreement.
  {
    const A = makeHost()
    const store = fakeStore()
    A.live('session-r59')
    seedHub(store, 'session-r59')
    const deps = { ctx: A.ctx, store, logger: quiet }
    const provisional = await applySessionTitle(deps, { sessionId: 'session-r59', workspaceKey: WORKSPACE, kind: 'hub', source: 'panel' })
    assert.equal(provisional.title, WS_LABEL + ' · 新会话', 'an empty hub is provisional, never nameless')
    assert.equal(provisional.state, 'provisional')
    assert.equal(A.titles.get('session-r59'), provisional.title, 'the host holds the exact composed string')
    assert.equal(store.hubs.get('session-r59')?.title, provisional.title, 'hub_sessions mirrors the same final string')
    const final = await applySessionTitle(deps, { sessionId: 'session-r59', workspaceKey: WORKSPACE, kind: 'hub', topicText: 'R59：命名核心重构', source: 'first-message' })
    assert.equal(final.title, WS_LABEL + ' · 命名核心重构')
    assert.equal(final.state, 'named')
    assert.equal(store.hubs.get('session-r59')?.title, final.title, 'the mirror follows the final name')
    const writesAfterFinal = titleWrites.length
    const second = await applySessionTitle(deps, { sessionId: 'session-r59', workspaceKey: WORKSPACE, kind: 'hub', topicText: '第二条完全不同的消息', source: 'first-message' })
    assert.equal(second.outcome, 'already', 'a named hub is finalized ONCE')
    assert.equal(titleWrites.length, writesAfterFinal, 'no host write on the second message')
    assert.equal(A.titles.get('session-r59'), final.title)
    ok('R59-1 provisional→final 只一次：空中枢「<工作区> · 新会话」，首条消息升级，宿主与 hub_sessions 同串')
  }

  // R59-2: a session/event listener never writes inside the publication stack.
  {
    const B = makeHost()
    const store = fakeStore()
    B.live('session-stack')
    seedHub(store, 'session-stack')
    const deps = { ctx: B.ctx, store, logger: quiet }
    await applySessionTitle(deps, { sessionId: 'session-stack', workspaceKey: WORKSPACE, kind: 'hub', source: 'panel' })
    attachSessionTitles(deps)
    const neutral = B.titles.get('session-stack')
    const message = (seq, text, kind = 'user') => ({
      type: 'user/message', seq, time: 1,
      data: { id: 'm' + seq, role: 'user', content: [{ type: 'text', text }], source: { kind } },
    })
    B.state.publishing = true
    B.emit('session-stack', message(1, 'R59：事件栈内命名'))
    assert.equal(B.titles.get('session-stack'), neutral, 'no host write inside the publication stack')
    B.state.publishing = false
    await flush()
    assert.equal(B.titles.get('session-stack'), WS_LABEL + ' · 事件栈内命名', 'the deferred write lands after the stack unwinds')
    const afterFirst = titleWrites.length
    B.state.publishing = true
    B.emit('session-stack', message(2, '第二条消息'))
    B.state.publishing = false
    await flush()
    assert.equal(titleWrites.length, afterFirst, 'a second message never renames')
    ok('R59-2 延迟写：发布栈内的 user/message 不在栈内写宿主，出栈后 final 一次')
  }

  // R59-3: a re-entrant refusal retries on a macrotask (bounded).
  {
    const C = makeHost()
    const store = fakeStore()
    C.live('session-retry')
    seedHub(store, 'session-retry')
    const deps = { ctx: C.ctx, store, logger: quiet }
    await applySessionTitle(deps, { sessionId: 'session-retry', workspaceKey: WORKSPACE, kind: 'hub', source: 'panel' })
    C.state.failReentrantOnce = true
    const retried = await applySessionTitle(deps, { sessionId: 'session-retry', workspaceKey: WORKSPACE, kind: 'hub', topicText: '重入重试成功', source: 'first-message' })
    assert.equal(retried.outcome, 'host', 'the re-entrant refusal is retried, not swallowed')
    assert.equal(C.titles.get('session-retry'), WS_LABEL + ' · 重入重试成功')
    assert.equal(store.sessionTitles.get('session-retry')?.state, 'named')
    ok('R59-3 重入重试：宿主拒绝发布中 append 时换 macrotask 重试并成功')
  }

  // R59-4: the 80 UTF-8 byte budget — no host re-clip, no split character.
  {
    const D = makeHost()
    const store = fakeStore()
    D.live('session-long')
    seedHub(store, 'session-long')
    const longTopic = '一二三四五六七八九十'.repeat(12)
    const composed = composeHubTitle(WORKSPACE, longTopic)
    assert.ok(Buffer.byteLength(composed, 'utf8') <= 80, 'the composition respects the host byte budget')
    assert.ok(composed.startsWith(WS_LABEL + ' · '), 'the workspace prefix survives')
    assert.ok(composed.endsWith('…'), 'an over-long topic is marked with an ellipsis')
    const noSplit = clipTitleBytes('中'.repeat(40), 10)
    assert.ok(Buffer.byteLength(noSplit, 'utf8') <= 10, 'the marker counts toward the budget')
    assert.equal(noSplit.includes('\uFFFD'), false, 'no half character ever appears')
    for (const character of noSplit) assert.ok('中…'.includes(character), 'only whole code points survive')
    const result = await applySessionTitle({ ctx: D.ctx, store, logger: quiet }, {
      sessionId: 'session-long', workspaceKey: WORKSPACE, kind: 'hub', topicText: longTopic, source: 'first-message',
    })
    assert.ok(Buffer.byteLength(result.title, 'utf8') <= 80)
    assert.equal(D.titles.get('session-long'), result.title, 'the host and the mirror hold the same clipped string')
    assert.equal(store.sessionTitles.get('session-long')?.lastWrittenTitle, result.title)
    ok('R59-4 80 UTF-8 bytes：保留工作区前缀、优先截主题、加省略号、不劈多字节字符，宿主=镜像')
  }

  // R59-5: an outside rename locks; a manual input is validated, never silently cut.
  {
    const E = makeHost()
    const store = fakeStore()
    E.live('session-lock')
    seedHub(store, 'session-lock')
    const deps = { ctx: E.ctx, store, logger: quiet }
    await applySessionTitle(deps, { sessionId: 'session-lock', workspaceKey: WORKSPACE, kind: 'hub', source: 'panel' })
    await applySessionTitle(deps, { sessionId: 'session-lock', workspaceKey: WORKSPACE, kind: 'hub', topicText: '插件起的名字', source: 'first-message' })
    E.titles.set('session-lock', '我自己起的名字')
    const locked = await applySessionTitle(deps, { sessionId: 'session-lock', workspaceKey: WORKSPACE, kind: 'hub', topicText: '自动改名', source: 'first-message' })
    assert.equal(locked.outcome, 'locked', 'an outside rename wins')
    assert.equal(E.titles.get('session-lock'), '我自己起的名字')
    assert.equal(store.sessionTitles.get('session-lock')?.state, 'user-locked')
    const again = await applySessionTitle(deps, { sessionId: 'session-lock', workspaceKey: WORKSPACE, kind: 'hub', topicText: '再来一次', source: 'first-message' })
    assert.equal(again.outcome, 'locked', 'user-locked is a no-op until reset')
    assert.equal(validateManualTitle('一'.repeat(26)).ok, true, '78 bytes is accepted')
    assert.equal(validateManualTitle('一'.repeat(27)).ok, false, '81 bytes is rejected with an explanation')
    const tooLong = await renameSession(deps, { sessionId: 'session-lock', title: '长'.repeat(30) })
    assert.equal(tooLong.outcome, 'skipped', 'an over-long manual title is an explicit error, never cut')
    assert.equal(store.sessionTitles.get('session-lock')?.state, 'user-locked')
    const restored = await resetAutoTitle(deps, { sessionId: 'session-lock' })
    assert.equal(restored.outcome, 'host', 'reset drops the lock and recomputes')
    assert.equal(E.titles.get('session-lock'), WS_LABEL + ' · 插件起的名字')
    assert.equal(store.sessionTitles.get('session-lock')?.state, 'named')
    const manual = await renameSession(deps, { sessionId: 'session-lock', title: '新的人工名字' })
    assert.equal(manual.outcome, 'host')
    assert.equal(E.titles.get('session-lock'), '新的人工名字')
    assert.equal(store.sessionTitles.get('session-lock')?.state, 'user-locked')
    ok('R59-5 外部改名 lock / 人工改名校验（空、超 80 字节报错不静默截断）/ reset 恢复自动命名')
  }

  // R59-6: the host falling back to a neutral name may be repaired with the same intent.
  {
    const F = makeHost()
    const store = fakeStore()
    F.live('session-neutral')
    seedHub(store, 'session-neutral')
    const deps = { ctx: F.ctx, store, logger: quiet }
    await applySessionTitle(deps, { sessionId: 'session-neutral', workspaceKey: WORKSPACE, kind: 'hub', topicText: '中性重置', source: 'first-message' })
    F.titles.set('session-neutral', WS_LABEL + ' · 新会话')
    const repaired = await applySessionTitle(deps, { sessionId: 'session-neutral', workspaceKey: WORKSPACE, kind: 'hub', topicText: '中性重置', source: 'first-message' })
    assert.equal(repaired.outcome, 'host', 'a neutral host title is re-asserted')
    assert.equal(F.titles.get('session-neutral'), WS_LABEL + ' · 中性重置')
    const different = await applySessionTitle(deps, { sessionId: 'session-neutral', workspaceKey: WORKSPACE, kind: 'hub', topicText: '换一个主题', source: 'first-message' })
    assert.equal(different.outcome, 'already', 'a different topic never re-finalizes a named row')
    ok('R59-6 宿主中性重置可重写同一 desiredTitle；非中性不改名')
  }

  // R59-7: the observer only acts on the user's own first message.
  {
    const G = makeHost()
    const store = fakeStore()
    G.live('session-observe')
    seedHub(store, 'session-observe')
    const deps = { ctx: G.ctx, store, logger: quiet }
    await applySessionTitle(deps, { sessionId: 'session-observe', workspaceKey: WORKSPACE, kind: 'hub', source: 'panel' })
    attachSessionTitles(deps)
    const writesBefore = titleWrites.length
    G.emit('session-observe', { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: '分支回报正文' }], source: { kind: 'supermemory' } } })
    await flush()
    assert.equal(titleWrites.length, writesBefore, 'a supermemory relay never names a session')
    G.emit('session-observe', { type: 'user/message', seq: 2, data: { content: [{ type: 'text', text: 'R59：观察者命名' }], source: { kind: 'user' } } })
    await flush()
    assert.equal(G.titles.get('session-observe'), WS_LABEL + ' · 观察者命名')
    assert.equal(store.sessionTitles.get('session-observe')?.state, 'named')
    const writesAfter = titleWrites.length
    G.emit('session-observe', { type: 'user/message', seq: 3, data: { content: [{ type: 'text', text: '再来一条' }], source: { kind: 'user' } } })
    await flush()
    assert.equal(titleWrites.length, writesAfter, 'only the first message finalizes')
    ok('R59-7 observe：跳过 supermemory relay、只认 user/message、只 final 一次')
  }

  // R59-8: the legacy pending-title finish stays async and outside the stack.
  {
    const H = makeHost()
    const store = fakeStore()
    H.live('session-pending')
    seedHub(store, 'session-pending')
    H.services.sessionQuery = {
      readSurface: async () => ({ events: [{ type: 'user/message', seq: 1, data: { message: { content: [{ type: 'text', text: '冷会话补名' }] } } }] }),
    }
    await store.meta.put('hub-titles', { hubTitlesMigrationVersion: 3, hubTitlesPendingIds: ['session-pending'] })
    H.titles.set('session-pending', '新会话 · old')
    const writesBefore = titleWrites.length
    H.state.publishing = true
    const pending = finishPendingHubTitle({ ctx: H.ctx, store, logger: quiet }, 'session-pending')
    setTimeout(() => { H.state.publishing = false }, 0)
    assert.equal(titleWrites.length, writesBefore, 'finishPendingHubTitle never writes synchronously')
    assert.equal(await pending, 'renamed', 'the deferred write survives a publication that outlives the call')
    assert.equal(H.titles.get('session-pending'), WS_LABEL + ' · 冷会话补名')
    ok('R59-8 finishPendingHubTitle 保持异步：发布栈内调用不写宿主，出栈后改名成功')
  }

  // R59-9: architecture — host.ts is the ONLY module that writes a host title.
  {
    const { readdirSync } = await import('node:fs')
    const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (
      entry.isDirectory()
        ? walk(dir + '/' + entry.name)
        : (entry.name.endsWith('.ts') ? [dir + '/' + entry.name] : [])
    ))
    const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const offenders = []
    for (const file of walk('src')) {
      if (file.endsWith('session-title/host.ts')) continue
      const code = stripComments(readFileSync(file, 'utf8'))
      if (/sessionTitle\??\.rename\s*\(/.test(code) || /append\s*\(\s*['"]session\/title['"]/.test(code) || /['"]session\/title['"]\s*,/.test(code)) {
        offenders.push(file)
      }
    }
    assert.deepEqual(offenders, [], 'no module outside session-title/host.ts writes a host title')
    let inline = true
    const deferred = deferTitleTask(() => { inline = false })
    assert.equal(inline, true, 'deferTitleTask never runs the task inline')
    await deferred
    assert.equal(inline, false)
    ok('R59-9 架构：host.ts 之外无 sessionTitle.rename / session-titles append；deferTitleTask 永不内联执行')
  }

  // R59-11: migration — adopt / neutral+mirror repair / cold pending / marker.
  {
    const M = makeHost()
    const store = fakeStore()
    const putHub = (id, mirror) => store.hubs.put(id, {
      workspaceKey: WORKSPACE, sessionId: id, title: mirror, source: 'panel', lastSource: 'panel',
      createdAt: now, updatedAt: now,
    })
    putHub('session-m-adopt', '')
    putHub('session-m-repair', WS_LABEL + ' · ' + '修复中枢会话命名'.repeat(6))
    putHub('session-m-cold', WS_LABEL + ' · 冷会话主题')
    putHub('session-m-plain', '')
    putHub('session-m-locked', WS_LABEL + ' · 锁定主题')
    putHub('session-m-unknown', WS_LABEL + ' · 未知主题')
    const snapshots = new Map([
      ['session-m-adopt', '中枢会话页签布局优化'],
      ['session-m-repair', '新会话'],
      ['session-m-cold', '新会话'],
      ['session-m-plain', '新会话'],
      ['session-m-locked', '新会话'],
    ])
    M.services.sessionQuery = {
      readTitleSnapshots: async (ids) => ids.map((id) => {
        const title = M.titles.has(id) ? M.titles.get(id) : snapshots.get(id)
        return title === undefined
          ? { sessionId: id, status: 'rejected' }
          : { sessionId: id, status: 'fulfilled', value: { title: { title } } }
      }),
    }
    M.live('session-m-repair')
    M.live('session-m-plain')
    await store.sessionTitles.put('session-m-locked', {
      workspaceKey: WORKSPACE, sessionId: 'session-m-locked', kind: 'hub', state: 'user-locked',
      desiredTitle: '人工名字', desiredFull: '人工名字', topic: '', lastWrittenTitle: '人工名字',
      attempts: 0, lastError: '', lockedReason: 'manual', createdAt: now, updatedAt: now,
    })
    const deps = { ctx: M.ctx, store, logger: quiet }
    const run = await migrateSessionTitles(deps, { ignoreMarker: true })
    assert.equal(run.status, 'applied')
    assert.equal(run.plan.length, 6, 'every hub record is mapped')
    const adopt = run.plan.find((row) => row.sessionId === 'session-m-adopt')
    assert.equal(adopt.action, 'adopt', 'a topic-bearing host title is adopted')
    assert.equal(store.sessionTitles.get('session-m-adopt').state, 'named')
    assert.equal(store.sessionTitles.get('session-m-adopt').desiredTitle, '中枢会话页签布局优化')
    assert.equal(titleWrites.filter((w) => w[0] === 'session-m-adopt').length, 0, 'adoption never writes the host')
    const repair = store.sessionTitles.get('session-m-repair')
    assert.equal(repair.state, 'named')
    assert.ok(repair.desiredTitle.startsWith(WS_LABEL + ' · 修复中枢会话命名'), 'the workspace prefix is preserved once')
    assert.equal(repair.desiredTitle.startsWith(WS_LABEL + ' · ' + WS_LABEL), false, 'the prefix is never doubled')
    assert.ok(Buffer.byteLength(repair.desiredTitle, 'utf8') <= TITLE_MAX_BYTES, 'the normalized mirror is ≤80 bytes')
    assert.equal(M.titles.get('session-m-repair'), repair.desiredTitle, 'the live host gets the normalized title')
    assert.equal(store.hubs.get('session-m-repair').title, repair.desiredTitle, 'the mirror follows the host')
    const cold = store.sessionTitles.get('session-m-cold')
    assert.equal(cold.state, 'deferred', 'a cold hub stores its intent as deferred')
    assert.equal(store.hubs.get('session-m-cold').title, cold.desiredTitle, 'the cold mirror keeps the topic visible')
    assert.equal(M.titles.get('session-m-cold'), undefined, 'a cold session is never renamed')
    const plain = store.sessionTitles.get('session-m-plain')
    assert.equal(plain.state, 'provisional')
    assert.equal(plain.desiredTitle, WS_LABEL + ' · 新会话')
    assert.equal(M.titles.get('session-m-plain'), WS_LABEL + ' · 新会话')
    assert.equal(store.sessionTitles.get('session-m-locked').state, 'user-locked', 'user-locked is untouched')
    assert.equal(store.hubs.get('session-m-locked').title, WS_LABEL + ' · 锁定主题')
    assert.equal(store.sessionTitles.get('session-m-unknown'), undefined, 'an unreadable host title is never renamed')
    const marker = store.meta.get('session-titles')
    assert.equal(marker.sessionTitlesMigrationVersion, 1)
    assert.ok(marker.sessionTitlesProcessedIds.includes('session-m-adopt'))
    assert.ok(marker.sessionTitlesPendingIds.includes('session-m-cold'))
    assert.equal(marker.sessionTitlesPendingIds.includes('session-m-repair'), false)
    const writesAfterFirst = titleWrites.length
    const again = await migrateSessionTitles(deps)
    assert.equal(again.status, 'applied')
    assert.equal(titleWrites.length, writesAfterFirst, 'a cold pending id is not written while cold')
    assert.ok(store.meta.get('session-titles').sessionTitlesPendingIds.includes('session-m-cold'))
    assert.equal(store.meta.get('session-titles').sessionTitlesMigrationVersion, 1)
    M.live('session-m-cold')
    const drained = await migrateSessionTitles(deps)
    assert.equal(drained.pending, 0, 'the cold id leaves pending once it is live')
    assert.equal(M.titles.get('session-m-cold'), cold.desiredTitle, 'the cold hub is renamed on its first live retry')
    assert.deepEqual(store.meta.get('session-titles').sessionTitlesPendingIds, [])
    const converged = await migrateSessionTitles(deps)
    assert.equal(converged.status, 'already-done', 'a converged marker is a no-op')
    ok('R59-11 迁移：收养不重写 / 中性宿主+镜像规范化（前缀一次、≤80B、live 延迟写、cold 进 pending）/ user-locked 不动 / 不可读跳过 / marker 幂等收敛')
  }

  // R59-12: reconcile — host==desired, neutral re-assert, external lock, locked no-op.
  {
    const R = makeHost()
    const store = fakeStore()
    const putRow = (id, over) => store.sessionTitles.put(id, {
      workspaceKey: WORKSPACE, sessionId: id, kind: 'hub', state: 'named',
      desiredTitle: '', desiredFull: '', topic: '', lastWrittenTitle: '', attempts: 0, lastError: '',
      lockedReason: '', createdAt: now, updatedAt: now, ...over,
    })
    const deps = { ctx: R.ctx, store, logger: quiet }
    await putRow('session-r-repair', { desiredTitle: WS_LABEL + ' · 对账主题' })
    R.live('session-r-repair')
    R.titles.set('session-r-repair', '新会话')
    await store.meta.put('session-titles', {
      sessionTitlesMigrationVersion: 1,
      sessionTitlesProcessedIds: [],
      sessionTitlesPendingIds: ['session-r-repair'],
    })
    const repaired = await reconcileSessionTitle(deps, 'session-r-repair')
    assert.equal(repaired.outcome, 'host')
    assert.equal(R.titles.get('session-r-repair'), WS_LABEL + ' · 对账主题')
    assert.deepEqual(store.meta.get('session-titles').sessionTitlesPendingIds, [], 'successful repair settles pending')
    await putRow('session-r-same', { desiredTitle: WS_LABEL + ' · 已有主题', lastWrittenTitle: WS_LABEL + ' · 已有主题' })
    R.live('session-r-same')
    R.titles.set('session-r-same', WS_LABEL + ' · 已有主题')
    const writesBefore = titleWrites.length
    const same = await reconcileSessionTitle(deps, 'session-r-same')
    assert.equal(same.outcome, 'already')
    assert.equal(titleWrites.length, writesBefore, 'an aligned row is a no-op')
    await putRow('session-r-ext', { desiredTitle: WS_LABEL + ' · 旧主题', lastWrittenTitle: WS_LABEL + ' · 旧主题' })
    R.live('session-r-ext')
    R.titles.set('session-r-ext', '我自己起的名字')
    const external = await reconcileSessionTitle(deps, 'session-r-ext')
    assert.equal(external.outcome, 'locked')
    assert.equal(R.titles.get('session-r-ext'), '我自己起的名字', 'an outside rename is never overwritten')
    assert.equal(store.sessionTitles.get('session-r-ext').state, 'user-locked')
    await putRow('session-r-locked', { state: 'user-locked', desiredTitle: '人工名字', lastWrittenTitle: '人工名字', lockedReason: 'manual' })
    R.live('session-r-locked')
    R.titles.set('session-r-locked', '人工名字')
    assert.equal(await reconcileSessionTitle(deps, 'session-r-locked'), undefined)
    await putRow('session-r-cold', { state: 'deferred', desiredTitle: WS_LABEL + ' · 冷' })
    assert.equal(await reconcileSessionTitle(deps, 'session-r-cold'), undefined)
    assert.equal(R.titles.has('session-r-cold'), false)
    ok('R59-12 对账：宿主中性重写同一意图 / 相等不动 / 外部非中性 lock / user-locked no-op / 冷会话保持 deferred')
  }

  // R59-13: the display resolver — neutral host falls back to the mirror.
  {
    const store = fakeStore()
    await store.hubs.put('session-resolve', {
      workspaceKey: WORKSPACE, sessionId: 'session-resolve', title: WS_LABEL + ' · 镜像主题',
      source: 'panel', lastSource: 'panel', createdAt: now, updatedAt: now,
    })
    await store.sessionTitles.put('session-resolve', {
      workspaceKey: WORKSPACE, sessionId: 'session-resolve', kind: 'hub', state: 'deferred',
      desiredTitle: WS_LABEL + ' · 意图主题', desiredFull: WS_LABEL + ' · 意图主题', topic: '',
      lastWrittenTitle: '', attempts: 0, lastError: '', lockedReason: '', createdAt: now, updatedAt: now,
    })
    const R = makeHost()
    R.live('session-resolve')
    R.titles.set('session-resolve', '新会话')
    assert.equal(resolveSessionTitle(R.ctx, store, 'session-resolve'), WS_LABEL + ' · 镜像主题',
      'a neutral host falls back to the durable mirror')
    assert.equal(sessionTitleOf(R.ctx, store, 'session-resolve'), WS_LABEL + ' · 镜像主题')
    const { listHubSessions } = await import('../src/hub-sessions.ts')
    const railCtx = {
      get: (name) => (name === 'sessionQuery'
        ? {
            listSessions: async () => [{ header: { id: 'session-resolve', cwd: WORKSPACE } }],
            readTitleSnapshots: async () => [{ sessionId: 'session-resolve', status: 'fulfilled', value: { title: { title: '新会话' } } }],
          }
        : undefined),
      sessions: { get: (id) => R.sessions.get(id) },
    }
    const railRows = await listHubSessions(railCtx, store, WORKSPACE)
    assert.equal(railRows[0]?.title, WS_LABEL + ' · 镜像主题', 'the rail uses the same resolver as the cards/header')
    assert.equal(railRows[0]?.titleState, 'deferred', 'the rail carries the naming state for the title actions')
    assert.equal(railRows[0]?.autoTitleAvailable, true, 'the rail knows a reset can restore an auto title')
    assert.equal(railRows[0]?.titleRepairable, true, 'a neutral host is repairable')
    R.titles.set('session-resolve', '宿主主题')
    assert.equal(resolveSessionTitle(R.ctx, store, 'session-resolve'), '宿主主题', 'a topic-bearing host wins')
    ok('R59-13 展示回落：中性宿主→hub 镜像；面板/左栏/卡片同一解析顺序；非中性宿主优先')
  }

  // R59-14: branch durable title = host title = 80 UTF-8 bytes, no 60-char cut.
  {
    const store = fakeStore()
    await store.topicsets.put('ts-r59', {
      workspaceKey: WORKSPACE, title: '导出功能', summary: '', keywords: [], status: 'active',
      members: [], createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    const task = 'R59 需求：把分支会话的 durable 标题与宿主标题统一到同一个 80 字节预算，避免一个显示完整另一个被宿主截断'
    const durable = await ensureMemberTitle(store, 'ts-r59', { sessionId: 'branch-r59', kind: 'fork' }, '导出功能', task, { taskOnly: true })
    assert.ok(Buffer.byteLength(durable, 'utf8') <= TITLE_MAX_BYTES, 'the branch durable title respects the byte budget')
    assert.equal(durable.includes('\uFFFD'), false, 'no half character')
    assert.ok(durable.endsWith('…'), 'the clip is marked')
    assert.equal(branchTitleFor(task), durable, 'the dispatch title is the same string')
    const B = makeHost()
    B.live('branch-r59')
    const applied = await applySessionTitle({ ctx: B.ctx, store, logger: quiet }, {
      sessionId: 'branch-r59', kind: 'branch', explicitTitle: durable, source: 'dispatch',
    })
    assert.equal(applied.title, durable)
    assert.equal(B.titles.get('branch-r59'), durable, 'host and durable copies are identical')
    assert.equal(store.topicsets.get('ts-r59').members[0].title, durable)
    ok('R59-14 分支标题：宿主=dispatch=member（同一 80 字节串、多字节安全、无 60 字截断）')
  }

  // R59-15: the first activity of a deferred row retries out of the stack.
  {
    const D = makeHost()
    const store = fakeStore()
    D.live('session-deferred')
    seedHub(store, 'session-deferred')
    await store.sessionTitles.put('session-deferred', {
      workspaceKey: WORKSPACE, sessionId: 'session-deferred', kind: 'hub', state: 'deferred',
      desiredTitle: WS_LABEL + ' · 冷会话补名', desiredFull: WS_LABEL + ' · 冷会话补名', topic: '冷会话补名',
      lastWrittenTitle: '', attempts: 0, lastError: 'session-not-live', lockedReason: '', createdAt: now, updatedAt: now,
    })
    await store.meta.put('session-titles', {
      sessionTitlesMigrationVersion: 1, sessionTitlesProcessedIds: [], sessionTitlesPendingIds: ['session-deferred'],
    })
    attachSessionTitles({ ctx: D.ctx, store, logger: quiet })
    const writesBefore = titleWrites.length
    D.state.publishing = true
    D.emit('session-deferred', { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } } })
    assert.equal(titleWrites.length, writesBefore, 'the retry never writes inside the publication stack')
    D.state.publishing = false
    await flush()
    assert.equal(D.titles.get('session-deferred'), WS_LABEL + ' · 冷会话补名')
    assert.deepEqual(store.meta.get('session-titles').sessionTitlesPendingIds, [], 'the first live activity drains pending')
    ok('R59-15 冷会话首次活动：deferred 行出栈重试成功并移出 pending')
  }

  // R59-16: a manual rename preserves the automatic title; reset restores it.
  {
    const H = makeHost()
    const store = fakeStore()
    H.live('session-auto')
    seedHub(store, 'session-auto')
    const deps = { ctx: H.ctx, store, logger: quiet }
    await applySessionTitle(deps, {
      sessionId: 'session-auto', workspaceKey: WORKSPACE, kind: 'hub', topicText: '自动主题', source: 'first-message',
    })
    const auto = H.titles.get('session-auto')
    assert.ok(auto && auto.endsWith('自动主题'))
    const manual = await renameSession(deps, { sessionId: 'session-auto', title: '人工名字' })
    assert.equal(manual.outcome, 'host')
    let row = store.sessionTitles.get('session-auto')
    assert.equal(row.state, 'user-locked')
    assert.equal(row.autoTitle, auto, 'the automatic title is preserved')
    assert.equal(row.desiredTitle, auto, 'desiredTitle keeps the automatic intent')
    assert.equal(row.lastWrittenTitle, '人工名字')
    assert.equal(H.titles.get('session-auto'), '人工名字')
    assert.equal(store.hubs.get('session-auto').title, '人工名字', 'the hub mirror follows the human name')
    // Automatic events must not overwrite the lock.
    const writesBefore = titleWrites.length
    await applySessionTitle(deps, {
      sessionId: 'session-auto', workspaceKey: WORKSPACE, kind: 'hub', topicText: '另一个主题', source: 'first-message',
    })
    assert.equal(titleWrites.length, writesBefore, 'a locked row is never auto-renamed')
    assert.equal(H.titles.get('session-auto'), '人工名字')
    // Restore: back to the automatic title, still the same mirror.
    const reset = await resetAutoTitle(deps, { sessionId: 'session-auto' })
    assert.equal(reset.outcome, 'host')
    assert.equal(H.titles.get('session-auto'), auto)
    row = store.sessionTitles.get('session-auto')
    assert.equal(row.state, 'named')
    assert.equal(row.autoTitle, auto)
    assert.equal(store.hubs.get('session-auto').title, auto)
    ok('R59-16 手动改名保留 autoTitle：state=user-locked、自动事件不覆盖、reset 写回自动标题与镜像')
  }

  // R59-17: a host-GUI rename locks but also keeps the automatic title.
  {
    const H = makeHost()
    const store = fakeStore()
    H.live('session-gui')
    seedHub(store, 'session-gui')
    const deps = { ctx: H.ctx, store, logger: quiet }
    await applySessionTitle(deps, {
      sessionId: 'session-gui', workspaceKey: WORKSPACE, kind: 'hub', topicText: '自动命名', source: 'first-message',
    })
    const auto = H.titles.get('session-gui')
    attachSessionTitles(deps)
    // Simulate a rename in the host GUI: set the title and publish the event.
    const session = H.sessions.get('session-gui')
    H.titles.set('session-gui', 'GUI 起的名字')
    H.emit('session-gui', {
      type: 'session/title', seq: (session.seq ?? 0) + 1, time: Date.now(),
      data: { title: 'GUI 起的名字', messageSeqs: [], source: { kind: 'user' } },
    })
    await flush()
    let row = store.sessionTitles.get('session-gui')
    assert.equal(row.state, 'user-locked')
    assert.equal(row.lockedReason, 'external-rename')
    assert.equal(row.autoTitle, auto, 'the outside rename also preserves the auto title')
    assert.equal(row.lastWrittenTitle, 'GUI 起的名字')
    const reset = await resetAutoTitle(deps, { sessionId: 'session-gui' })
    assert.equal(reset.outcome, 'host')
    assert.equal(H.titles.get('session-gui'), auto)
    assert.equal(store.hubs.get('session-gui').title, auto)
    ok('R59-17 宿主 GUI 改名：lock + 保留 autoTitle，之后 reset 可恢复')
  }

  // R59-18: panel rename/reset/repair — branch durable copies stay in step.
  {
    const H = makeHost()
    const store = fakeStore()
    const autoHub = WS_LABEL + ' · 面板自动中枢'
    const autoBranch = WS_LABEL + ' · 面板自动分支'
    H.live('session-panel-hub')
    seedHub(store, 'session-panel-hub')
    await store.sessionTitles.put('session-panel-hub', {
      workspaceKey: WORKSPACE, sessionId: 'session-panel-hub', kind: 'hub', state: 'named',
      desiredTitle: autoHub, autoTitle: autoHub, desiredFull: autoHub, topic: '',
      lastWrittenTitle: autoHub, source: 'panel', attempts: 0, lastError: '', lockedReason: '',
      createdAt: now, updatedAt: now,
    })
    H.titles.set('session-panel-hub', autoHub)
    H.live('branch-panel')
    await store.topicsets.put('ts-panel', {
      workspaceKey: WORKSPACE, title: '面板话题集', summary: '', keywords: [], status: 'active',
      members: [{ sessionId: 'branch-panel', kind: 'fork', title: autoBranch, summary: '', status: 'idle', modelOverridden: false, lastActiveAt: now }],
      createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    await store.dispatches.put('d-panel', {
      topicSetId: 'ts-panel', branchSessionId: 'branch-panel', task: '面板任务', hubSessionId: 'session-panel-hub',
      startSeq: 0, status: 'delivered', title: autoBranch, tags: [], capability: 'full', createdAt: now, updatedAt: now,
    })
    await store.sessionTitles.put('branch-panel', {
      workspaceKey: WORKSPACE, sessionId: 'branch-panel', kind: 'branch', state: 'named',
      desiredTitle: autoBranch, autoTitle: autoBranch, desiredFull: autoBranch, topic: '',
      lastWrittenTitle: autoBranch, source: 'dispatch', attempts: 0, lastError: '', lockedReason: '',
      createdAt: now, updatedAt: now,
    })
    H.titles.set('branch-panel', autoBranch)
    const services = { typert: { register: () => () => {} } }
    const panelCtx = {
      ...H.ctx,
      provide: (key, value) => { services[key] = value },
      effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
      get: (name) => (name === 'sessionTitle' ? H.service : name === 'typert' ? services.typert : H.services[name]),
    }
    attachPanel(panelCtx, store)
    const panel = services.supermemoryPanel
    // Hub rename: host + mirror (and the member/auto title is preserved).
    const hubRename = await panel.renameSessionTitle(WORKSPACE, 'session-panel-hub', '人工中枢')
    assert.equal(hubRename.status, 'ok')
    assert.equal(H.titles.get('session-panel-hub'), '人工中枢')
    assert.equal(store.hubs.get('session-panel-hub').title, '人工中枢')
    let hubRow = store.sessionTitles.get('session-panel-hub')
    assert.equal(hubRow.state, 'user-locked')
    assert.equal(hubRow.autoTitle, autoHub)
    // Branch rename: host + dispatch.title + member.title = ONE final string.
    const branchRename = await panel.renameSessionTitle(WORKSPACE, 'branch-panel', '人工分支')
    assert.equal(branchRename.status, 'ok')
    assert.equal(H.titles.get('branch-panel'), '人工分支')
    assert.equal(store.dispatches.get('d-panel').title, '人工分支', 'dispatch.title follows the rename')
    assert.equal(store.topicsets.get('ts-panel').members[0].title, '人工分支', 'member.title follows the rename')
    assert.equal(store.sessionTitles.get('branch-panel').autoTitle, autoBranch)
    // Over 80 bytes is an explicit error, never a silent cut.
    const tooLong = await panel.renameSessionTitle(WORKSPACE, 'session-panel-hub', '长'.repeat(30))
    assert.equal(tooLong.status, 'error')
    assert.ok(tooLong.message.includes('80'))
    // Restore both: host + mirror + durables go back to the auto titles.
    const hubReset = await panel.resetSessionTitle(WORKSPACE, 'session-panel-hub')
    assert.equal(hubReset.status, 'ok')
    assert.equal(H.titles.get('session-panel-hub'), autoHub)
    assert.equal(store.hubs.get('session-panel-hub').title, autoHub)
    assert.equal(store.sessionTitles.get('session-panel-hub').state, 'named')
    const branchReset = await panel.resetSessionTitle(WORKSPACE, 'branch-panel')
    assert.equal(branchReset.status, 'ok')
    assert.equal(H.titles.get('branch-panel'), autoBranch)
    assert.equal(store.dispatches.get('d-panel').title, autoBranch)
    assert.equal(store.topicsets.get('ts-panel').members[0].title, autoBranch)
    // A cold repair never resumes; it returns needsOpen.
    seedHub(store, 'session-cold-panel')
    const coldRepair = await panel.repairSessionTitle(WORKSPACE, 'session-cold-panel')
    assert.equal(coldRepair.status, 'ok')
    assert.equal(coldRepair.needsOpen, true)
    assert.equal(H.titles.has('session-cold-panel'), false, 'a cold session is never written by repair')
    // No auto title: reset is an explicit error and nothing is written.
    H.live('session-noauto')
    await store.sessionTitles.put('session-noauto', {
      workspaceKey: WORKSPACE, sessionId: 'session-noauto', kind: 'hub', state: 'user-locked',
      desiredTitle: '人工标题', autoTitle: '', desiredFull: '', topic: '',
      lastWrittenTitle: '人工标题', source: 'manual', attempts: 0, lastError: '', lockedReason: 'manual',
      createdAt: now, updatedAt: now,
    })
    H.titles.set('session-noauto', '人工标题')
    const noAuto = await panel.resetSessionTitle(WORKSPACE, 'session-noauto')
    assert.equal(noAuto.status, 'error')
    assert.ok(noAuto.message.includes('没有可恢复'), 'a missing auto title is reported, not invented')
    assert.equal(H.titles.get('session-noauto'), '人工标题', 'nothing is written without an auto title')
    ok('R59-18 面板远程：中枢/分支重命名宿主+镜像+dispatch+member 同串；reset 三处恢复；80 字节报错；冷修复 needsOpen；无 autoTitle 明确报错')
  }

  // R59-19: live repair + legacy auto-title recovery + cold ops need open.
  {
    const H = makeHost()
    const store = fakeStore()
    const services = { typert: { register: () => () => {} } }
    const panelCtx = {
      ...H.ctx,
      provide: (key, value) => { services[key] = value },
      effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
      get: (name) => (name === 'sessionTitle' ? H.service : name === 'typert' ? services.typert : H.services[name]),
    }
    attachPanel(panelCtx, store)
    const panel = services.supermemoryPanel
    // A live DEFERRED hub with a neutral host is repaired directly.
    H.live('session-repair')
    seedHub(store, 'session-repair', WS_LABEL + ' · 镜像主题')
    H.titles.set('session-repair', '新会话')
    await store.sessionTitles.put('session-repair', {
      workspaceKey: WORKSPACE, sessionId: 'session-repair', kind: 'hub', state: 'deferred',
      desiredTitle: WS_LABEL + ' · 镜像主题', autoTitle: WS_LABEL + ' · 镜像主题', desiredFull: '', topic: '',
      lastWrittenTitle: '', source: 'migration', attempts: 0, lastError: 'session-not-live', lockedReason: '',
      createdAt: now, updatedAt: now,
    })
    const repaired = await panel.repairSessionTitle(WORKSPACE, 'session-repair')
    assert.equal(repaired.status, 'ok')
    assert.equal(H.titles.get('session-repair'), WS_LABEL + ' · 镜像主题')
    assert.equal(store.sessionTitles.get('session-repair').state, 'named')
    // A LEGACY locked row (no autoTitle) recovers from the hub mirror.
    H.live('session-legacy-lock')
    seedHub(store, 'session-legacy-lock', WS_LABEL + ' · 旧自动名')
    H.titles.set('session-legacy-lock', '人工旧名')
    await store.sessionTitles.put('session-legacy-lock', {
      workspaceKey: WORKSPACE, sessionId: 'session-legacy-lock', kind: 'hub', state: 'user-locked',
      desiredTitle: '人工旧名', autoTitle: '', desiredFull: '', topic: '',
      lastWrittenTitle: '人工旧名', source: 'manual', attempts: 0, lastError: '', lockedReason: 'external-rename',
      createdAt: now, updatedAt: now,
    })
    const legacy = await panel.resetSessionTitle(WORKSPACE, 'session-legacy-lock')
    assert.equal(legacy.status, 'ok')
    assert.equal(H.titles.get('session-legacy-lock'), WS_LABEL + ' · 旧自动名', 'the mirror supplies the missing auto title')
    // A branch legacy row recovers from its stored topic.
    H.live('branch-legacy-lock')
    await store.sessionTitles.put('branch-legacy-lock', {
      workspaceKey: WORKSPACE, sessionId: 'branch-legacy-lock', kind: 'branch', state: 'user-locked',
      desiredTitle: '人工分支', autoTitle: '', desiredFull: '', topic: '真实任务主题',
      lastWrittenTitle: '人工分支', source: 'manual', attempts: 0, lastError: '', lockedReason: 'manual',
      createdAt: now, updatedAt: now,
    })
    H.titles.set('branch-legacy-lock', '人工分支')
    const branchLegacy = await panel.resetSessionTitle(WORKSPACE, 'branch-legacy-lock')
    assert.equal(branchLegacy.status, 'ok')
    assert.equal(H.titles.get('branch-legacy-lock'), composeBranchTitle('真实任务主题'), 'the stored topic recomposes')
    // Cold manual rename / reset: explicit needsOpen, never a host write.
    seedHub(store, 'session-cold-ops')
    await store.sessionTitles.put('session-cold-ops', {
      workspaceKey: WORKSPACE, sessionId: 'session-cold-ops', kind: 'hub', state: 'deferred',
      desiredTitle: WS_LABEL + ' · 冷自动', autoTitle: WS_LABEL + ' · 冷自动', desiredFull: '', topic: '',
      lastWrittenTitle: '', source: 'migration', attempts: 0, lastError: 'session-not-live', lockedReason: '',
      createdAt: now, updatedAt: now,
    })
    const coldRename = await panel.renameSessionTitle(WORKSPACE, 'session-cold-ops', '冷改名')
    assert.equal(coldRename.status, 'error')
    assert.equal(coldRename.needsOpen, true)
    const coldReset = await panel.resetSessionTitle(WORKSPACE, 'session-cold-ops')
    assert.equal(coldReset.status, 'error')
    assert.equal(coldReset.needsOpen, true)
    assert.equal(H.titles.has('session-cold-ops'), false, 'cold ops never write the host')
    ok('R59-19 live 修复/deferred 对齐；legacy locked 无 autoTitle 时从镜像/主题恢复；冷重命名与 reset 均 needsOpen 不写宿主')
  }

  // R59-20: C — the panel's first-message path (same gate call as the panel).
  {
    const H = makeHost()
    const store = fakeStore()
    H.live('session-panel-msg')
    seedHub(store, 'session-panel-msg')
    const deps = { ctx: H.ctx, store, logger: quiet }
    await applySessionTitle(deps, { sessionId: 'session-panel-msg', workspaceKey: WORKSPACE, kind: 'hub', source: 'panel' })
    const first = await finalizeHubTitleFromMessage(deps, 'session-panel-msg', '面板首条消息主题')
    assert.equal(first.outcome, 'host')
    assert.equal(H.titles.get('session-panel-msg'), WS_LABEL + ' · 面板首条消息主题')
    assert.equal(store.sessionTitles.get('session-panel-msg').state, 'named')
    const writesBefore = titleWrites.length
    const second = await finalizeHubTitleFromMessage(deps, 'session-panel-msg', '另一个主题')
    assert.equal(second.outcome, 'already', 'a named hub is finalized once')
    assert.equal(titleWrites.length, writesBefore)
    assert.equal(H.titles.get('session-panel-msg'), WS_LABEL + ' · 面板首条消息主题')
    ok('R59-20 面板首条消息：finalizeHubTitleFromMessage 延迟写、首个主题生效、第二次 no-op')
  }

  // R59-21: E — a RELOAD (startup pass twice) never rewrites names or a lock.
  {
    const H = makeHost()
    const store = fakeStore()
    H.live('session-reload')
    seedHub(store, 'session-reload')
    const deps = { ctx: H.ctx, store, logger: quiet }
    await applySessionTitle(deps, {
      sessionId: 'session-reload', workspaceKey: WORKSPACE, kind: 'hub', topicText: '重载后保持不变', source: 'first-message',
    })
    const named = H.titles.get('session-reload')
    await store.meta.put('session-titles', {
      sessionTitlesMigrationVersion: 1,
      sessionTitlesProcessedIds: ['session-reload'],
      sessionTitlesPendingIds: [],
    })
    H.live('session-reload-locked')
    seedHub(store, 'session-reload-locked')
    H.titles.set('session-reload-locked', '人工名字')
    await store.sessionTitles.put('session-reload-locked', {
      workspaceKey: WORKSPACE, sessionId: 'session-reload-locked', kind: 'hub', state: 'user-locked',
      desiredTitle: WS_LABEL + ' · 锁定前自动', autoTitle: WS_LABEL + ' · 锁定前自动', desiredFull: '', topic: '',
      lastWrittenTitle: '人工名字', source: 'manual', attempts: 0, lastError: '', lockedReason: 'manual',
      createdAt: now, updatedAt: now,
    })
    const writesBefore = titleWrites.length
    const first = await startupSessionTitles(deps)
    const second = await startupSessionTitles(deps)
    assert.equal(titleWrites.length, writesBefore, 'a reload writes no host title')
    assert.equal(H.titles.get('session-reload'), named, 'the named title is stable')
    assert.equal(H.titles.get('session-reload-locked'), '人工名字', 'a lock survives reload')
    assert.equal(store.sessionTitles.get('session-reload-locked').state, 'user-locked')
    assert.ok(first.migration && second.migration, 'the startup pass reports its migration half')
    ok('R59-21 重载：startupSessionTitles 两次不改名、不覆盖 user-locked（迁移 marker + reconcile 幂等）')
  }

  // R59-22: G — a CONTINUE keeps the branch's stable title in every copy.
  {
    const H = makeHost()
    const store = fakeStore()
    const stable = '稳定的分支标题'
    await store.topicsets.put('ts-cont', {
      workspaceKey: WORKSPACE, title: '协作', summary: '', keywords: [], status: 'active',
      members: [{ sessionId: 'branch-cont', kind: 'fork', title: stable, summary: '', status: 'live', modelOverridden: false, lastActiveAt: now }],
      createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    const dispatchRow = (task, title) => ({
      topicSetId: 'ts-cont', branchSessionId: 'branch-cont', task, hubSessionId: 'session-hub-cont',
      startSeq: 0, status: 'delivered', title, tags: [], capability: 'full', createdAt: now, updatedAt: now,
    })
    await store.dispatches.put('dsp-old', dispatchRow('旧任务', stable))
    // The continue dispatch is recorded with the NEW task's title first (as
    // dispatchOne does), then aligned to the branch's stable title.
    await store.dispatches.put('dsp-cont', dispatchRow('全新任务', '全新任务标题'))
    await store.sessionTitles.put('branch-cont', {
      workspaceKey: WORKSPACE, sessionId: 'branch-cont', kind: 'branch', state: 'named',
      desiredTitle: stable, autoTitle: stable, desiredFull: stable, topic: '旧任务',
      lastWrittenTitle: stable, source: 'dispatch', attempts: 0, lastError: '', lockedReason: '',
      createdAt: now, updatedAt: now,
    })
    H.live('branch-cont')
    H.titles.set('branch-cont', stable)
    const memberTitle = await ensureMemberTitle(store, 'ts-cont', { sessionId: 'branch-cont', kind: 'fork' }, '协作', '全新任务', { taskOnly: true })
    assert.equal(memberTitle, stable, 'a reused branch keeps its member title')
    assert.equal(await syncDispatchTitle(store, 'dsp-cont', memberTitle), true)
    assert.equal(store.dispatches.get('dsp-cont').title, stable, 'the continue dispatch carries the stable title')
    const writesBefore = titleWrites.length
    const applied = await applySessionTitle({ ctx: H.ctx, store, logger: quiet }, {
      sessionId: 'branch-cont', kind: 'branch', topicText: '全新任务', source: 'dispatch',
    })
    assert.equal(applied.outcome, 'already', 'continue never renames the host')
    assert.equal(titleWrites.length, writesBefore)
    assert.equal(H.titles.get('branch-cont'), stable)
    assert.equal(store.topicsets.get('ts-cont').members[0].title, stable)
    ok('R59-22 分支 continue：member/dispatch 保持稳定标题、宿主不自动改名')
  }
}

// ---- R59-10: the panel create path writes through the same gate ----
{
  // R62: the deployment default now carries a new hub (no bare agent).
  const services = { typert: { register: () => () => {} }, agentDefaultModel: { currentSelection: () => ({ provider: 'host', model: 'host-default' }) } }
  const titles = new Map()
  const sessions = new Map()
  const titleService = {
    get: (session) => ({ title: titles.get(session.id) ?? '', eventSeq: session.seq ?? 0 }),
    rename: (session, value) => { titles.set(session.id, value) },
  }
  const store = fakeStore()
  const ctx = {
    provide: (key, value) => { services[key] = value },
    effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    get: (name) => (name === 'typert' ? services.typert : name === 'sessionTitle' ? titleService : services[name]),
    sessions: { get: (id) => sessions.get(id) },
    agents: {
      create: async ({ sessionId }) => {
        sessions.set(sessionId, { id: sessionId, seq: 0, append() {} })
        return { agent: { followup() {} } }
      },
      get: () => undefined,
    },
  }
  attachPanel(ctx, store)
  const panel = services.supermemoryPanel
  const created = await panel.createHubSession('F:\\10-SuperMemory', {}, '')
  assert.equal(created.status, 'ok')
  assert.equal(titles.get(created.id), '10-SuperMemory · 新会话', 'the panel create writes the provisional name through the gate')
  assert.equal(store.hubs.get(created.id)?.title, '10-SuperMemory · 新会话', 'the hub mirror holds the same string')
  assert.equal(store.sessionTitles.get(created.id)?.state, 'provisional', 'the durable row is provisional until the first message')
  // D: the same path WITH a composer message writes the FINAL title immediately.
  const createdWithMessage = await panel.createHubSession('F:/10-SuperMemory', {}, 'R59 面板首条消息主题')
  assert.equal(createdWithMessage.status, 'ok')
  assert.equal(titles.get(createdWithMessage.id), '10-SuperMemory · 面板首条消息主题', 'the R59 round token is stripped by the policy')
  assert.equal(store.sessionTitles.get(createdWithMessage.id)?.state, 'named')
  ok('R59-10 面板 createHubSession 走 gate：空中枢 provisional；带 firstMessage 直接 final；宿主与 hub_sessions 同串')
}


{
  const { readModelDefaults, writeModelDefaults, defaultModelFor } = await import('../src/model-defaults.ts')
  const store = { modelDefaults: table() }
  assert.equal(readModelDefaults(store, 'ws-a').source, 'default', 'no row = follow the existing chain')
  await writeModelDefaults(store, 'ws-a', {
    hub: { provider: 'step', model: 'step-5' },
    branch: { provider: 'step', model: 'step-4', reasoningEffort: 'high' },
  })
  assert.deepEqual(readModelDefaults(store, 'ws-a').hub, { provider: 'step', model: 'step-5' })
  assert.equal(defaultModelFor(store, 'ws-a', 'branch').model, 'step-4')
  assert.equal(defaultModelFor(store, 'ws-a', 'branch').reasoningEffort, 'high')
  assert.equal(readModelDefaults(store, 'ws-b').source, 'default', 'defaults are workspace-scoped')
  await writeModelDefaults(store, 'ws-a', { hub: null })
  assert.equal(readModelDefaults(store, 'ws-a').hub, undefined, 'null clears one kind')
  assert.equal(readModelDefaults(store, 'ws-a').branch.model, 'step-4', 'the sibling survives')
  await writeModelDefaults(store, 'ws-a', { reset: true })
  assert.equal(readModelDefaults(store, 'ws-a').source, 'default', 'reset drops the row')
  ok('R41-2 默认模型设置：按工作区持久化 + 单项清空 + reset + 无行回退既有链路')
}

{
  const warnings = []
  const originalWarn = console.warn
  console.warn = (...args) => { warnings.push(args.map(String).join(' ')) }
  const missing = {}
  const dispose = attachPanel(fakeCtx(missing), panelStore())
  console.warn = originalWarn
  assert.equal(typeof dispose, 'function')
  assert.ok(missing.supermemoryPanel, 'the service is still provided without a registry')
  assert.ok(warnings.some((w) => w.includes('typert registry unavailable')), 'a missing registry must warn')
  const thrown = { typert: { register: () => { throw new Error('typert: package face is already registered') } } }
  const warnings2 = []
  console.warn = (...args) => { warnings2.push(args.map(String).join(' ')) }
  attachPanel(fakeCtx(thrown), panelStore())
  console.warn = originalWarn
  assert.ok(warnings2.some((w) => w.includes('typert register failed')), 'a failed registration must warn')
  assert.equal(attachPanel(fakeCtx({}), undefined)(), undefined, 'no store means a no-op')
  ok('E3 降级路径：typert 缺失/注册抛错只 warn 不静默，无 store 时空挂载')
}

{
  // 2026-11-18 GUI "its strict definition was withdrawn and SRC fallback is
  // forbidden": a plugin reload raced the old fiber's teardown, the new
  // instance's register collided with the still-live package face, the old
  // fiber then withdrew, and nothing re-registered. The registration must retry
  // and heal inside the same process (no restart, no manual reload).
  const endpointOf = (descriptor) => `${descriptor.namespace}/${descriptor.method}`
  const live = new Map()
  let calls = 0
  let first = true
  const typert = {
    local: { get: (key) => live.get(key) },
    register: (contribution) => {
      calls += 1
      if (first) {
        first = false
        throw new Error('typert: package face "dsh-supermemory#host" is already registered')
      }
      for (const descriptor of contribution.invocations) live.set(endpointOf(descriptor), descriptor)
      return () => { for (const descriptor of contribution.invocations) live.delete(endpointOf(descriptor)) }
    },
  }
  const services = { typert }
  const warnings = []
  const originalWarn = console.warn
  console.warn = (...args) => { warnings.push(args.map(String).join(' ')) }
  const dispose = attachPanel(fakeCtx(services), panelStore())
  await new Promise((resolve) => setTimeout(resolve, 900))
  console.warn = originalWarn
  assert.ok(calls >= 2, 'a duplicate-face failure must be retried')
  assert.equal(live.size, PANEL_REMOTE.descriptors.length, 'the retry must restore the full panel contract')
  assert.equal(warnings.filter((w) => w.includes('typert register failed')).length, 1, 'a failing attempt warns once, not on every retry')
  dispose()
  assert.equal(live.size, 0, 'the disposer must withdraw the registration it owns')
  ok('E4 注册自愈：重载竞态 duplicate face 退避重试后恢复，dispose 撤销注册')
}

{
  // The same reload race can hit the storage domain: the new fiber opens while
  // the old fiber's domain disposer has not released the name yet. Only
  // `already-open` is a handover (retry); every other failure degrades at once.
  const { retryDomainOpen } = await import('../src/store.ts')
  let calls = 0
  const warned = []
  const value = await retryDomainOpen(async () => {
    calls += 1
    if (calls === 1) throw Object.assign(new Error("domain 'supermemory' is already open"), { code: 'already-open' })
    return 'store'
  }, { warn: (message) => warned.push(message) }, [1])
  assert.equal(value, 'store', 'the retry must return the store opened on the next attempt')
  assert.equal(calls, 2)
  assert.equal(warned.length, 1, 'the handover must be logged once')
  let fatalCalls = 0
  const fatal = Object.assign(new Error('unit version mismatch'), { code: 'version-mismatch' })
  await assert.rejects(
    () => retryDomainOpen(async () => { fatalCalls += 1; throw fatal }, { warn: () => {} }, [1]),
    (error) => error === fatal,
  )
  assert.equal(fatalCalls, 1, 'a non-handover failure must not be retried')
  ok('E5 存储域交接：already-open 退避重试，其它失败立即上抛')
}

// ---- requirement R7: hub quick launcher (catalogs + session options) ----
// Drives the real SupermemoryPanelService with a fake context: the catalog
// readers, the option-carrying session creation and the composite-tool delete
// must behave (and degrade) without a DSH host.
const { SupermemoryPanelService } = await import('../src/panel.ts')

const serviceCtx = (services = {}) => ({
  get: (name) => services[name],
  // R39: the dynamic hub-policy catalog reads ctx.tools.definitions().
  tools: services.tools,
  agents: services.agents ?? { create: async () => ({}), get: () => undefined },
  sessions: services.sessions ?? { get: () => undefined },
  workspaceRegistry: services.workspaceRegistry,
  sessionTitle: services.sessionTitle,
})

/**
 * R62: a host-agent stub carrying the real model knob surface
 * (`model.current()` / `model.select()`, see @deepseek-ai/dsh-agent).
 * `selects` records every call so a test can prove when the plugin wrote a
 * route — and, more importantly, when it did NOT (a user's model is never
 * overwritten).
 */
const modelAgent = (sessionId, initial) => {
  const state = { current: initial, selects: [] }
  return {
    session: { id: sessionId },
    state,
    model: {
      current: () => state.current,
      select: (selection) => { state.selects.push({ ...selection }); state.current = { ...selection } },
    },
  }
}

{
  const created = []
  const applied = []
  const services = {
    agents: {
      create: async (options) => { created.push(options); return { agent: { session: { id: options.sessionId } } } },
      get: (id) => ({ id, session: { id } }),
    },
    agentPresets: {
      defaultId: 'default-preset',
      list: async () => [
        { id: 'default-preset', name: '默认模式', description: 'd' },
        { id: 'plan', name: '计划模式' },
        { id: 'broken', broken: 'mount failed' },
      ],
    },
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async (provider) => [{ provider, id: 'step-5', name: 'Step 5' }],
    },
    permissionPresets: {
      catalog: () => ({ options: [{ value: 'workspace-write', name: 'workspace-write', description: 'w' }, { value: 'danger-full-access', name: 'danger-full-access' }], defaultPreset: 'workspace-write' }),
      set: (session, name) => { applied.push([session.id, name]) },
    },
    sessions: { get: (id) => ({ id, append: () => {} }) },
    workspaceRegistry: { resolveByPath: async () => ({ attachSession: async () => {} }) },
  }
  const service = new SupermemoryPanelService(fakeStore(), serviceCtx(services))
  const presets = await service.listAgentPresets()
  assert.deepEqual(presets.map((p) => [p.id, p.isDefault]), [['default-preset', true], ['plan', false], ['broken', false]], 'the roster keeps declaration order and marks the default')
  const catalog = await service.listModelCatalog()
  assert.deepEqual(catalog.models, [{ provider: 'deepseek', id: 'step-5', name: 'Step 5' }], 'the model catalog comes from the runtime llm service')
  const permissions = await service.listPermissions()
  assert.equal(permissions.defaultPreset, 'workspace-write')
  assert.deepEqual(permissions.options.map((o) => o.value), ['workspace-write', 'danger-full-access'])
  const hub = await service.createHubSession('F:\\ws', { agentPreset: 'plan', model: { provider: 'deepseek', model: 'step-5' }, permission: 'danger-full-access' })
  assert.equal(hub.status, 'ok', 'a hub session is created')
  assert.ok(hub.id.startsWith('session-'), 'the hub session id uses the session prefix')
  assert.equal(created.length, 1, 'exactly one agent is created')
  assert.equal(created[0].meta.cwd, 'F:\\ws')
  assert.equal(created[0].meta.agentPreset, 'plan', 'the preset rides the creation metadata')
  assert.deepEqual(created[0].agentOptions, { provider: 'deepseek', model: 'step-5' }, 'the model rides the agent options')
  assert.deepEqual(applied, [[created[0].sessionId, 'danger-full-access']], 'the permission preset is applied to the created session')
  const bare = await service.createHubSession('', {})
  assert.equal(bare.status, 'error', 'a missing workspace is refused')
  const noCtx = new SupermemoryPanelService(fakeStore(), undefined)
  assert.equal((await noCtx.createHubSession('F:\\ws')).status, 'error', 'no host context is reported, not thrown')
  ok('F1 快速启动目录与选项：预设/模型/权限目录映射 + 中枢会话携带 agentPreset/model/permission')
}

{
  // R41 需求①b/③a through the REAL panel service: persisted defaults are used
  // by a new hub (explicit composer choice wins), and the title is the work.
  const created = []
  const createdAgents = []
  const titles = new Map()
  const services = {
    agents: {
      create: async (options) => {
        created.push(options)
        const agent = modelAgent(options.sessionId)
        createdAgents.push(agent)
        return { agent }
      },
      get: (id) => ({ id, session: { id } }),
    },
    // R62: the DEPLOYMENT default. Its absence used to be the bug (the plugin
    // passed no options and created a bare agent); now it is the final fallback
    // that rides the creation options AND is persisted on the session.
    agentDefaultModel: { currentSelection: () => ({ provider: 'host', model: 'host-default' }) },
    sessionTitle: {
      get: (session) => ({ title: titles.get(session.id) ?? '' }),
      rename: (session, text) => { titles.set(session.id, text) },
    },
    sessions: { get: (id) => ({ id, append: () => {} }) },
    workspaceRegistry: { resolveByPath: async () => ({ attachSession: async () => {} }) },
  }
  const service = new SupermemoryPanelService(fakeStore(), serviceCtx(services))
  const cwd = 'F:\\ws-r41-defaults'
  assert.equal(service.getModelDefaults(cwd).source, 'default', 'no row reads as default')
  const saved = await service.setModelDefaults(cwd, {
    hub: { provider: 'deepseek', model: 'step-5' },
    branch: { provider: 'deepseek', model: 'step-4' },
  })
  assert.equal(saved.status, 'ok')
  assert.equal(service.getModelDefaults(cwd).hub.model, 'step-5', 'hub default is persisted')
  assert.equal(service.getModelDefaults(cwd).branch.model, 'step-4', 'branch default is persisted')
  const hub = await service.createHubSession(cwd, {}, 'R41：检查设置页签')
  assert.equal(hub.status, 'ok')
  assert.deepEqual(created.at(-1).agentOptions, { provider: 'deepseek', model: 'step-5' }, 'a new hub uses the hub default')
  assert.equal(titles.get(hub.id), 'ws-r41-defaults · 检查设置页签', 'R43: the hub title is 「<工作区名> · <首条消息>」')
  await service.createHubSession(cwd, { model: { provider: 'deepseek', model: 'manual' } }, '')
  assert.deepEqual(created.at(-1).agentOptions, { provider: 'deepseek', model: 'manual' }, 'an explicit model wins over the default')
  const cleared = await service.setModelDefaults(cwd, { hub: null })
  assert.equal(cleared.status, 'ok')
  assert.equal(service.getModelDefaults(cwd).hub, undefined, 'null clears the hub default')
  assert.equal(service.getModelDefaults(cwd).branch.model, 'step-4', 'the branch default survives')
  await service.setModelDefaults(cwd, { reset: true })
  assert.equal(service.getModelDefaults(cwd).source, 'default', 'reset drops the row')
  await service.createHubSession(cwd, {}, '')
  // R62: the OLD assertion here pinned the defect itself ("after reset the host
  // default applies (no forced model)" = expect NO agentOptions = a bare agent).
  // The host default must now ride the creation options AND be persisted.
  assert.deepEqual(created.at(-1).agentOptions, { provider: 'host', model: 'host-default' },
    'R62: after reset the HOST default rides the creation options (never a bare agent)')
  assert.deepEqual(createdAgents.at(-1).state.selects, [{ provider: 'host', model: 'host-default' }],
    'R62: the host default is persisted as a durable model/selection')
  assert.deepEqual(createdAgents.at(-1).state.current, { provider: 'host', model: 'host-default' },
    'R62: the session now records the route (survives a restart)')
  assert.equal(titles.get(created.at(-1).sessionId), 'ws-r41-defaults · 新会话', 'R43: no content = 「<工作区名> · 新会话」, never a bare name')
  ok('R41-3 设置页签（真实服务）：默认模型按工作区保存/单项清空/reset；新建中枢用中枢默认且显式选择优先；R62 宿主默认同时落 options 与 model/selection；标题取「<工作区名> · 首条消息」')
}

// ---- R62 需求①-⑦: 模型解析 / 持久化 / 全入口守卫（永不再创建"裸会话"）----
// 根因：旧链路把"没有 model_defaults 行"当成"创建裸 agent"（无 AgentOptions、
// 无 model/selection），宿主的 preStep 在第一轮抛
// 「has no provider/model …」→ 用户看到 UNKNOWN。这里把优先级、持久化、守卫与
// 旧会话懒修复全部钉住（fake agents 带真实的 current/select 语义）。
{
  const { resolveModelForSession, ensureAgentModel } = await import('../src/model-resolve.ts')
  const { repairPluginHubModels } = await import('../src/hub-model-repair.ts')
  const { runDispatch } = await import('../src/dispatch.ts')
  const { workspaceKeyOf } = await import('../src/store.ts')

  const hostDefault = { currentSelection: () => ({ provider: 'host', model: 'host-model', reasoningEffort: 'high' }) }
  const ctxWithHost = { get: (name) => (name === 'agentDefaultModel' ? hostDefault : undefined) }
  const emptyCtx = { get: () => undefined }
  const blankHostCtx = { get: (name) => (name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: '', model: '' }) } : undefined) }

  // 1. 优先级：显式 > 分支覆盖 > 话题集 > 工作区 kind > 中枢当前 > 宿主
  const wsStore = fakeStore({ modelDefaults: [['model-defaults-ws', {
    workspaceKey: 'ws', hub: { provider: 'dw', model: 'hub-default' }, branch: { provider: 'dw', model: 'branch-default' }, updatedAt: 1,
  }]] })
  const hubAgent = modelAgent('hub-r62', { provider: 'hub', model: 'hub-route' })
  const precedence = [
    ['explicit', { explicit: { provider: 'e', model: 'm' } }, 'e/m'],
    ['member', { memberOverride: { provider: 'mb', model: 'branch' } }, 'mb/branch'],
    ['topic-set', { topicSetDefault: { provider: 'ts', model: 'def' } }, 'ts/def'],
    ['workspace', {}, 'dw/branch-default'],
  ]
  for (const [source, extra, route] of precedence) {
    const resolved = resolveModelForSession({ ctx: ctxWithHost, store: wsStore }, { kind: 'branch', workspaceKey: 'ws', hubAgent, ...extra })
    assert.equal(resolved.source, source, 'R62 precedence picks ' + source)
    assert.equal(resolved.selection.provider + '/' + resolved.selection.model, route, 'R62 precedence route for ' + source)
  }
  // The hub's current route is the 5th fallback: only when the workspace has no
  // default (otherwise the workspace kind default deliberately wins).
  const hubStep = resolveModelForSession({ ctx: ctxWithHost, store: fakeStore() }, { kind: 'branch', workspaceKey: 'ws', hubAgent })
  assert.equal(hubStep.source, 'hub', 'R62 precedence picks the hub current route before the host')
  assert.equal(hubStep.selection.provider + '/' + hubStep.selection.model, 'hub/hub-route')
  // workspace kind matters: the hub default names hubs, the branch default branches
  const hubKind = resolveModelForSession({ ctx: emptyCtx, store: wsStore }, { kind: 'hub', workspaceKey: 'ws' })
  assert.equal(hubKind.selection.model, 'hub-default', 'R62: kind=hub reads the hub default')
  // host fallback only when nothing else exists (and a blank host default is NONE)
  assert.equal(resolveModelForSession({ ctx: ctxWithHost, store: fakeStore() }, { kind: 'branch', workspaceKey: 'none' }).source, 'host')
  assert.deepEqual(
    resolveModelForSession({ ctx: ctxWithHost, store: fakeStore() }, { kind: 'branch', workspaceKey: 'none' }).selection,
    { provider: 'host', model: 'host-model', reasoningEffort: 'high' },
    'R62: the complete selection (incl. reasoningEffort) is preserved')
  assert.equal(resolveModelForSession({ ctx: emptyCtx, store: fakeStore() }, { kind: 'branch', workspaceKey: 'none' }).source, 'none')
  assert.equal(resolveModelForSession({ ctx: blankHostCtx, store: fakeStore() }, { kind: 'branch', workspaceKey: 'none' }).source, 'none',
    'R62: an empty host provider/model is NOT a route')
  ok('R62-1 模型优先级：显式 > 分支覆盖 > 话题集 > 工作区 kind > 中枢当前 > 宿主；空宿主默认=无；reasoningEffort 完整保留')

  // 2. ensureAgentModel：无模型→解析并持久化；已有→绝不覆盖；不可解析→清晰拒绝
  const fresh = modelAgent('b1')
  const applied = ensureAgentModel({ ctx: ctxWithHost, store: fakeStore() }, { agent: fresh, kind: 'branch', workspaceKey: 'none' })
  assert.equal(applied.ok, true)
  assert.equal(applied.action, 'applied')
  assert.equal(applied.source, 'host')
  assert.deepEqual(fresh.state.selects, [{ provider: 'host', model: 'host-model', reasoningEffort: 'high' }],
    'R62: select() persisted the complete selection')
  const again = ensureAgentModel({ ctx: ctxWithHost, store: fakeStore() }, { agent: fresh, kind: 'branch', workspaceKey: 'none' })
  assert.equal(again.action, 'kept', 'R62: a second attach keeps the recorded route (idempotent)')

  const chosen = modelAgent('b2', { provider: 'user', model: 'picked', reasoningEffort: 'low' })
  const kept = ensureAgentModel({ ctx: ctxWithHost, store: fakeStore() }, { agent: chosen, kind: 'branch', workspaceKey: 'none' })
  assert.equal(kept.action, 'kept')
  assert.deepEqual(chosen.state.selects, [], 'R62: an existing user model is NEVER overwritten')

  // same route (a creation-only fallback) → persisted, and the route is unchanged
  const fallback = modelAgent('b3', { provider: 'host', model: 'host-model', reasoningEffort: 'high' })
  const persisted = ensureAgentModel({ ctx: ctxWithHost, store: fakeStore() }, { agent: fallback, kind: 'branch', workspaceKey: 'none' })
  assert.equal(persisted.action, 'kept', 'R62: an unchanged route is a keep, not a rewrite')
  assert.equal(fallback.state.selects.length, 1, 'R62: the in-memory fallback becomes a durable selection')

  const orphan = modelAgent('b4')
  const refused = ensureAgentModel({ ctx: emptyCtx, store: fakeStore() }, { agent: orphan, kind: 'hub', workspaceKey: 'none' })
  assert.equal(refused.ok, false)
  assert.equal(refused.action, 'none')
  assert.ok(refused.message.includes('没有可用模型'), 'R62: the refusal is explicit')
  assert.ok(refused.message.includes('设置 → 默认模型'), 'R62: the refusal says where to fix it')
  assert.equal(orphan.state.selects.length, 0, 'R62: no write when nothing resolves')

  const readOnly = { session: { id: 'b5' }, model: { current: () => undefined, select: () => { throw new Error('read-only session') } } }
  const writeFailed = ensureAgentModel({ ctx: ctxWithHost, store: fakeStore() }, { agent: readOnly, kind: 'hub', workspaceKey: 'none' })
  assert.equal(writeFailed.ok, false)
  assert.ok(writeFailed.message.includes('写入会话失败'), 'R62: a select() failure is diagnosable, not swallowed')

  const noKnob = ensureAgentModel({ ctx: ctxWithHost, store: fakeStore() }, { agent: { session: { id: 'b6' } }, kind: 'hub' })
  assert.equal(noKnob.ok, true)
  assert.equal(noKnob.action, 'unsupported', 'R62: an older host without the model knob degrades, never throws')
  ok('R62-2 守卫语义：无模型则解析并 select 持久化；已有/用户选择绝不覆盖；同路由补齐持久化；不可解析/写入失败都给出可操作错误；无 model 接口降级')

  // 3. 创建入口：宿主默认 → options + model/selection；全空 → 拒绝且不创建
  const created = []
  const madeAgents = []
  const services = {
    agents: {
      create: async (options) => {
        created.push(options)
        const agent = modelAgent(options.sessionId)
        madeAgents.push(agent)
        return { agent }
      },
      get: () => undefined,
    },
    sessions: { get: (id) => ({ id, append: () => {} }) },
    workspaceRegistry: { resolveByPath: async () => ({ attachSession: async () => {} }) },
    agentDefaultModel: hostDefault,
  }
  const svc = new SupermemoryPanelService(fakeStore(), serviceCtx(services))
  const hub = await svc.createHubSession('F:\\ws-r62-panel', {}, '')
  assert.equal(hub.status, 'ok', hub.message)
  assert.deepEqual(created.at(-1).agentOptions, { provider: 'host', model: 'host-model', reasoningEffort: 'high' },
    'R62: a new hub carries the host default in its agent options')
  assert.deepEqual(madeAgents.at(-1).state.selects, [{ provider: 'host', model: 'host-model', reasoningEffort: 'high' }],
    'R62: and records it as a durable selection')
  assert.deepEqual(madeAgents.at(-1).state.current, { provider: 'host', model: 'host-model', reasoningEffort: 'high' })

  let mustNotCreate = 0
  const bareCtx = serviceCtx({
    agents: { create: async () => { mustNotCreate += 1; throw new Error('must not create a bare session') }, get: () => undefined },
    sessions: { get: () => undefined },
    workspaceRegistry: services.workspaceRegistry,
  })
  const noDefaults = await new SupermemoryPanelService(fakeStore(), bareCtx).createHubSession('F:\\ws-r62-bare', {}, '')
  assert.equal(noDefaults.status, 'error', 'R62: no route = no session')
  assert.ok(noDefaults.message.includes('没有可用模型'))
  assert.equal(mustNotCreate, 0, 'R62: a bare agent is never created')
  ok('R62-3 创建入口：无工作区默认时用宿主默认并持久化；三者全空时拒绝且不创建裸会话')

  // 4. 发送入口：无模型即时自愈；无法解析则不 followup；用户模型不被覆盖
  //    The host message factory cannot resolve in this host-free process, so the
  //    suite installs the panel's documented test seam for this section only.
  const { setPanelMessageFactory } = await import('../src/panel.ts')
  setPanelMessageFactory((input) => input)
  const liveAgent = modelAgent('session-live')
  let followed = 0
  liveAgent.followup = () => { followed += 1 }
  const liveSvc = new SupermemoryPanelService(fakeStore(), serviceCtx({
    agents: { get: (id) => (id === 'session-live' ? liveAgent : undefined), create: async () => ({}) },
    sessions: { get: (id) => ({ id, append: () => {} }) },
    agentDefaultModel: hostDefault,
  }))
  const sent = await liveSvc.sendSessionMessage('session-live', '继续')
  assert.equal(sent.status, 'ok', sent.message)
  assert.equal(followed, 1, 'R62: the guard runs before the followup')
  assert.deepEqual(liveAgent.state.selects, [{ provider: 'host', model: 'host-model', reasoningEffort: 'high' }],
    'R62: the send path self-heals a live session without a model')

  const orphanAgent = modelAgent('session-orphan')
  let orphanFollowed = 0
  orphanAgent.followup = () => { orphanFollowed += 1 }
  const orphanSvc = new SupermemoryPanelService(fakeStore(), serviceCtx({
    agents: { get: () => orphanAgent, create: async () => ({}) },
    sessions: { get: (id) => ({ id, append: () => {} }) },
  }))
  const refusedSend = await orphanSvc.sendSessionMessage('session-orphan', '继续')
  assert.equal(refusedSend.status, 'error')
  assert.ok(refusedSend.message.includes('没有可用模型'))
  assert.equal(orphanFollowed, 0, 'R62: no followup without a route (never an UNKNOWN turn)')

  const userAgent = modelAgent('session-user', { provider: 'user', model: 'picked' })
  let userFollowed = 0
  userAgent.followup = () => { userFollowed += 1 }
  const userSvc = new SupermemoryPanelService(fakeStore(), serviceCtx({
    agents: { get: () => userAgent, create: async () => ({}) },
    sessions: { get: (id) => ({ id, append: () => {} }) },
  }))
  assert.equal((await userSvc.sendSessionMessage('session-user', '继续')).status, 'ok')
  assert.equal(userFollowed, 1)
  assert.deepEqual(userAgent.state.selects, [], 'R62: sending never overwrites the user model')
  setPanelMessageFactory(undefined)
  ok('R62-4 发送入口：live 会话无模型即时补全并持久化；解析不到则拒绝且不 followup；用户选择原样保留')

  // 5. 分支链路：话题集/工作区/中枢全空 → 宿主默认；连宿主也没有 → 清晰失败且不建分支
  const cwd = process.cwd()
  const wsKey = workspaceKeyOf(cwd)
  const branchStore = () => fakeStore({
    topicsets: [['ts-r62', {
      workspaceKey: wsKey, title: 'R62 分支链', summary: '', keywords: [], status: 'active', members: [],
      createdAt: Date.now(), updatedAt: Date.now(), lastActiveAt: Date.now(),
    }]],
  })
  const branchCtx = (agents, hostCtx) => ({
    agents,
    sessions: { get: () => ({ seq: 0, append: () => {} }) },
    get: (name) => (name === 'agentDefaultModel' ? hostCtx : undefined),
  })
  const createdBranches = []
  const branchingAgents = {
    get: () => undefined,
    resume: async () => { throw new Error('no persisted branch in this fixture') },
    create: async (options) => {
      createdBranches.push(options)
      const agent = modelAgent(options.sessionId)
      return { agent, dispose: async () => {} }
    },
    turnBoundaryOf: () => ({ openTurnStartSeq: 0, lastTurn: 1 }),
  }
  const fromHost = await runDispatch(
    { ctx: branchCtx(branchingAgents, hostDefault), store: branchStore(), logger },
    { topicSetId: 'ts-r62', task: 'R62 分支任务（宿主默认）' },
    { agent: { id: 'hub-r62-dispatch', session: { header: { cwd } } } },
  )
  assert.equal(createdBranches.length, 1, 'R62: the branch is created')
  assert.deepEqual(createdBranches[0].agentOptions, { provider: 'host', model: 'host-model', reasoningEffort: 'high' },
    'R62: three empty branch chains fall back to the HOST default')
  assert.ok(!String(fromHost.message || '').includes('没有可用模型'), 'R62: the host default prevents the model failure')

  const blockedBranches = []
  const blockedAgents = {
    get: () => undefined,
    resume: async () => { throw new Error('no persisted branch') },
    create: async (options) => { blockedBranches.push(options); return { agent: modelAgent(options.sessionId), dispose: async () => {} } },
    turnBoundaryOf: () => ({ openTurnStartSeq: 0, lastTurn: 1 }),
  }
  const blockedStore = branchStore()
  const blocked = await runDispatch(
    { ctx: branchCtx(blockedAgents, undefined), store: blockedStore, logger },
    { topicSetId: 'ts-r62', task: 'R62 分支任务（无任何默认）' },
    { agent: { id: 'hub-r62-blocked', session: { header: { cwd } } } },
  )
  assert.equal(blocked.status, 'error')
  assert.ok(blocked.message.includes('没有可用模型'), 'R62: the failure is the actionable model message: ' + blocked.message)
  assert.equal(blockedBranches.length, 0, 'R62: a branch without any route is never created')
  const blockedRow = [...blockedStore.dispatches.entries()].find(([, row]) => row.task.includes('无任何默认'))
  assert.equal(blockedRow?.[1].errorCategory, 'model-route', 'R62: classified as a deterministic model-route failure (not UNKNOWN)')
  ok('R62-5 分支链路：话题集/工作区/中枢全空回退宿主默认；连宿主也没有时给出可操作错误、不建分支、分类为 model-route')

  // 6. 旧会话懒修复：只碰插件拥有、当前 live、且没有记录的会话；幂等
  const repairStore = fakeStore({ hubs: [
    ['session-old-bare', { sessionId: 'session-old-bare', workspaceKey: 'ws-old', title: '旧裸中枢', source: 'panel', createdAt: 1, updatedAt: 1 }],
    ['session-old-set', { sessionId: 'session-old-set', workspaceKey: 'ws-old', title: '用户已选', source: 'panel', createdAt: 1, updatedAt: 1 }],
    ['session-cold', { sessionId: 'session-cold', workspaceKey: 'ws-old', title: '冷会话', source: 'panel', createdAt: 1, updatedAt: 1 }],
  ] })
  const bareHub = modelAgent('session-old-bare')
  const userHub = modelAgent('session-old-set', { provider: 'user', model: 'pinned' })
  const repairCtx = {
    get: (name) => {
      if (name === 'agents') return { get: (id) => (id === 'session-old-bare' ? bareHub : id === 'session-old-set' ? userHub : undefined) }
      if (name === 'agentDefaultModel') return hostDefault
      return undefined
    },
  }
  const repairDeps = { ctx: repairCtx, store: repairStore, logger }
  const first = repairPluginHubModels(repairDeps)
  assert.equal(first.repaired, 1, 'R62: exactly the live, plugin-owned, model-less hub is repaired')
  assert.equal(bareHub.state.current.provider + '/' + bareHub.state.current.model, 'host/host-model')
  assert.deepEqual(userHub.state.selects, [], 'R62: an existing hub selection is untouched')
  assert.equal(first.details.length, 1)
  const second = repairPluginHubModels(repairDeps)
  assert.equal(second.repaired, 0, 'R62: the repair pass is idempotent')
  ok('R62-6 旧会话懒修复：只修插件拥有且 live 且无记录的 hub，用户选择与冷会话不动，重复执行幂等')

  // 7. relay 回送中枢：无路由不 followup（投递保持 pending，可重试）；有宿主默认可自愈
  const relaySent = []
  const relayHub = modelAgent('hub-relay-r62')
  relayHub.followup = (message) => relaySent.push(message)
  const relayStore = fakeStore({
    dispatches: [['dsp-relay-r62', {
      branchSessionId: 'branch-relay-r62', task: '回送守卫', hubSessionId: 'hub-relay-r62',
      startSeq: 0, status: 'interrupted', createdAt: now, updatedAt: now,
    }]],
  })
  const relayCtx = (host) => ({
    agents: { get: (id) => (id === 'hub-relay-r62' ? relayHub : undefined) },
    get: (name) => (name === 'agentDefaultModel' ? host : undefined),
  })
  const relayDeps = (host) => ({
    ctx: relayCtx(host),
    store: relayStore,
    config: { enabled: true, maxTokensPolicy: 'deliver-partial' },
    logger,
    createMessage: (input) => ({ content: input.content, source: input.source }),
  })
  await deliverRelay(relayDeps(undefined), { deliveryId: 'dlv-r62-relay', dispatchId: 'dsp-relay-r62', hubSessionId: 'hub-relay-r62', text: '回执一' })
  assert.equal(relaySent.length, 0, 'R62: the relay never wakes a hub that has no model')
  assert.equal(relayStore.outbox.get('dlv-r62-relay').status, 'pending', 'R62: the delivery stays pending and retryable')
  assert.equal(relayHub.state.selects.length, 0)
  await deliverRelay(relayDeps(hostDefault), { deliveryId: 'dlv-r62-relay2', dispatchId: 'dsp-relay-r62', hubSessionId: 'hub-relay-r62', text: '回执二' })
  assert.equal(relaySent.length, 1, 'R62: with a host default the hub is self-healed and the relay lands')
  assert.equal(relayHub.state.current.provider + '/' + relayHub.state.current.model, 'host/host-model')
  ok('R62-7 relay 回送：中枢无模型不 followup 且保持 pending；有宿主默认可自愈后再投递')
}

{
  // R41 需求②: exactly ONE rail highlight in any state (root cause of the
  // double-highlight bug: sessionId OR open-chat id matched two rows).
  const { isRailCurrent } = await import('../src/rail-selection.ts')
  assert.equal(isRailCurrent({ kind: 'hub' }, 'hub-a', 'hub-a'), true, 'the shell session is selected on the hub tab')
  assert.equal(isRailCurrent({ kind: 'hub' }, 'hub-b', 'hub-a'), false)
  assert.equal(isRailCurrent({ kind: 'chat', id: 'hub-b' }, 'hub-b', 'hub-a'), true, 'the opened chat wins')
  assert.equal(isRailCurrent({ kind: 'chat', id: 'hub-b' }, 'hub-a', 'hub-a'), false,
    'the shell session is NOT highlighted while another chat is open (the old OR highlighted both)')
  const rows = ['hub-a', 'hub-b'].filter((id) => isRailCurrent({ kind: 'chat', id: 'hub-b' }, id, 'hub-a'))
  assert.deepEqual(rows, ['hub-b'], 'exactly one row is current')
  assert.equal(isRailCurrent({ kind: 'chat', id: 'branch-x' }, 'hub-a', 'hub-a'), false,
    'a branch chat highlights no hub row')
  assert.equal(isRailCurrent({ kind: 'settings' }, 'hub-a', 'hub-a'), true, 'settings keeps the shell selection')
  ok('R41-4 侧栏单选唯一高亮：聊天视图按 chat id 判定、其它视图按 shell 会话判定；任何状态只命中一行')
}

{
  const services = {}
  const service = new SupermemoryPanelService(fakeStore(), serviceCtx(services))
  assert.deepEqual(await service.listAgentPresets(), [], 'a missing preset service degrades to an empty roster')
  assert.deepEqual(await service.listModelCatalog(), { providers: [], models: [] }, 'a missing llm service degrades to an empty catalog')
  assert.deepEqual(await service.listPermissions(), { options: [], defaultPreset: '' }, 'a missing permission service degrades to an empty catalog')
  ok('F2 降级：宿主目录服务缺失时快速启动仍可用（各自为空，不抛错）')
}

// ---- requirement R39: 「中枢权限」dynamic catalog (runtime sources + stale + fallback) ----
// Drives the REAL panel service with fake ctx.tools.definitions(): the default
// path is the dynamic runtime catalog grouped by source; unknown tools are
// listed and default-denied; disappeared whitelist entries are listed and
// cleanable; enumeration failure falls back to the built-in list with a warning.
{
  const { workspaceKeyOf } = await import('../src/store.ts')
  const cwd = 'F:\\ws-policy'
  const WS = workspaceKeyOf(cwd)
  let definitions = [
    { name: 'memory_recall', description: '召回结论\n第二行不该出现' },
    { name: 'read', description: '读取文件' },
    { name: 'mcp__rea__analyze_function', description: '分析函数' },
    { name: 'brand_new_tool', description: '未来工具' },
    // R60: the session-history family is globally registered by the host.
    { name: 'session_search', description: '检索历史会话' },
    { name: 'session_event_read', description: '读取单条事件' },
  ]
  const store = fakeStore({
    hubPolicies: [['hub-policy-dyn', {
      workspaceKey: WS,
      tools: ['memory_recall', 'read', 'retired_tool'],
      prefixes: ['schedule_'],
      updatedAt: now,
    }]],
  })
  const service = new SupermemoryPanelService(store, serviceCtx({ tools: { definitions: () => definitions } }))
  const first = service.getHubPolicy(cwd)
  assert.equal(first.catalogMeta.mode, 'dynamic', 'the default path is the dynamic runtime catalog')
  assert.ok(first.catalogMeta.generatedAt > 0)
  assert.equal(first.catalogMeta.groupCount, first.catalog.length)
  const ids = first.catalog.map((group) => group.id)
  assert.ok(ids.includes('source:supermemory'))
  assert.ok(ids.includes('source:mcp:rea'))
  assert.ok(ids.includes('source:host-session'))
  assert.ok(ids.includes('source:host'))
  assert.equal(ids[ids.length - 1], 'stale', 'the stale bucket is listed last')
  assert.deepEqual(first.stale.map((entry) => entry.name).sort(), ['retired_tool'],
    'whitelisted names that vanished from the runtime are listed, not dropped; the schedule_ prefix matches the synthetic schedule tools')
  const hostSession = first.catalog.find((group) => group.id === 'source:host-session')
  assert.equal(hostSession?.synthetic, true, 'the host-session group is marked synthetic')
  for (const name of ['plugin_manager', 'run_code', 'ask_user_question', 'job_output']) {
    const entry = hostSession?.items.find((item) => item.name === name)
    assert.equal(entry?.synthetic, true, 'the host/session tool is synthesized: ' + name)
    assert.equal(entry?.available, true, 'the synthesized entry is available: ' + name)
    assert.equal(entry?.stale, undefined, 'the synthesized entry is not stale: ' + name)
  }
  const unknown = first.catalog.flatMap((group) => group.items).find((entry) => entry.name === 'brand_new_tool')
  assert.equal(unknown.enabled, false, 'an unknown runtime tool is listed and default-denied')
  assert.equal(first.catalog.find((group) => group.id === 'source:supermemory').items[0].description, '召回结论',
    'only the first description line is projected')
  assert.equal(first.catalog.find((group) => group.id === 'source:supermemory').inferred, true,
    'the memory_* attribution is labelled as inference')
  // R60: session_* gets its own inferred read-only group (no longer 未归属),
  // carries the read-only badge, and follows the STORED whitelist.
  const sessionGroup = first.catalog.find((group) => group.id === 'source:session')
  assert.ok(sessionGroup, 'the session-history family forms its own group through the panel service')
  assert.equal(sessionGroup.label, '会话历史（只读）', 'the session group label is read-only')
  assert.equal(sessionGroup.inferred, true, 'the session attribution is an inference')
  const sessionEntry = sessionGroup.items.find((item) => item.name === 'session_search')
  assert.equal(sessionEntry?.noteKey, 'sessionReadonly', 'the session entry carries the read-only badge')
  assert.equal(sessionEntry?.available, true, 'a registered session tool is available')
  assert.equal(sessionEntry?.stale, undefined, 'a registered session tool is never stale')
  assert.equal(sessionEntry?.enabled, false,
    'the stored row decides: this workspace row has not ticked the session family')

  // Refresh: a tool registered after the first call appears on the next one,
  // and the schedule_ prefix stops being stale because it now matches.
  definitions = [...definitions, { name: 'schedule_create', description: '建计划' }]
  const refreshed = service.getHubPolicy(cwd)
  assert.ok(refreshed.catalog.some((group) => group.id === 'source:schedule'
    && group.items.some((entry) => entry.name === 'schedule_create')), 'a refresh reflects a newly registered tool')
  assert.equal(refreshed.stale.some((entry) => entry.name === 'schedule_'), false,
    'the prefix is no longer stale once it matches a runtime tool')
  assert.ok(refreshed.catalogMeta.generatedAt >= first.catalogMeta.generatedAt)

  // One-click cleanup: the vanished name is removed, locked entries are kept,
  // and a prefix that now matches is kept.
  const cleaned = await service.cleanupStaleHubPolicy(cwd)
  assert.equal(cleaned.status, 'ok', 'cleanup succeeds with a runtime list')
  assert.match(cleaned.message, /已清理 1 个失效条目/)
  const row = [...store.hubPolicies.entries()][0][1]
  assert.equal(row.tools.includes('retired_tool'), false, 'the stale name is gone from the stored whitelist')
  assert.equal(row.tools.includes('memory_dispatch'), true, 'locked entries are never cleaned')
  assert.deepEqual(row.prefixes, ['schedule_'], 'a prefix that now matches a runtime tool is kept')
  assert.equal(row.tools.includes('read'), true)

  // Save → the refreshed snapshot keeps the checked state.
  const saved = await service.setHubPolicy(cwd, { tools: ['read'], prefixes: [] })
  assert.equal(saved.status, 'ok')
  const afterSave = service.getHubPolicy(cwd)
  assert.equal(afterSave.tools.includes('memory_dispatch'), true, 'the writer keeps locked entries')
  assert.equal(afterSave.catalog.flatMap((group) => group.items).find((entry) => entry.name === 'read').enabled, true)
  assert.equal(afterSave.catalog.flatMap((group) => group.items).find((entry) => entry.name === 'brand_new_tool').enabled, false,
    'an unlisted tool is unticked after the refresh (memory_recall stays locked)')

  // Fallback: enumeration failure keeps the page renderable and warns loudly;
  // cleanup refuses to guess without a runtime list.
  const warnings = []
  const originalWarn = console.warn
  console.warn = (...args) => { warnings.push(args.map(String).join(' ')) }
  const broken = new SupermemoryPanelService(fakeStore(), serviceCtx({
    tools: { definitions: () => { throw new Error('simulated enumeration failure') } },
  }))
  const fallback = broken.getHubPolicy(cwd)
  console.warn = originalWarn
  assert.equal(fallback.catalogMeta.mode, 'fallback', 'a failure degrades to the built-in catalog')
  assert.match(fallback.catalogMeta.warning, /内置清单/, 'the panel receives an explicit warning')
  assert.ok(warnings.some((message) => message.includes('已回退内置清单')), 'the fallback is also logged')
  assert.ok(fallback.catalog.flatMap((group) => group.items).some((entry) => entry.name === 'memory_recall'),
    'the fallback still lists known tools (no blank page)')
  const fallbackPm = fallback.catalog.flatMap((group) => group.items).find((entry) => entry.name === 'plugin_manager')
  assert.equal(fallbackPm?.synthetic, true, 'the fallback labels host/session tools synthetic')
  assert.equal(fallbackPm?.available, true, 'the fallback may claim availability for the explicit synthetic list')
  assert.equal((await broken.cleanupStaleHubPolicy(cwd)).status, 'error',
    'cleanup refuses to guess when the runtime list is unavailable')
  const noTools = new SupermemoryPanelService(fakeStore(), serviceCtx({}))
  assert.equal(noTools.getHubPolicy(cwd).catalogMeta.mode, 'fallback',
    'a host without ctx.tools also degrades to the fallback instead of throwing')

  // DSH 0.3.x compatibility: `ctx.tools.getAll()` replaces `ctx.tools.definitions()`.
  const host03 = new SupermemoryPanelService(store, serviceCtx({ tools: { getAll: () => definitions } }))
  const view03 = host03.getHubPolicy(cwd)
  assert.equal(view03.catalogMeta.mode, 'dynamic', 'DSH 0.3.x ctx.tools.getAll() builds the dynamic catalog')
  assert.equal(view03.catalogMeta.warning, undefined, 'no fallback warning when ctx.tools.getAll() is present')
  assert.ok(view03.catalog.some((group) => group.id === 'source:supermemory'))
  assert.ok(view03.catalog.some((group) => group.id === 'source:mcp:rea'))
  ok('R39-1 中枢权限动态目录：运行时工具按来源分组（推断标注）+ 未知工具默认拒绝且可勾选 + 失效条目单列/可清理 + 刷新反映新增工具 + 枚举失败回退内置清单并告警')
}

// ---- requirement R60: the read-only session-history family is default-allowed ----
// The user decision puts session_* on DEFAULT_HUB_TOOLS (same tier as read/glob/
// grep). With NO stored row the policy read degrades to the built-in default, so
// the panel shows the whole family ticked; core-smoke R36-1 asserts the guard then
// lets a hub call them (no HUB_TOOL_NOT_IN_ALLOWLIST). The family is NOT locked:
// a stored row can switch it off, and restoring the default brings it back.
{
  const { workspaceKeyOf } = await import('../src/store.ts')
  const cwd = 'F:\\ws-r60-session'
  const sessionDefs = [
    { name: 'session_search', description: 'Search prior sessions in the caller workspace.' },
    { name: 'session_event_search', description: 'Search prior events in one session.' },
    { name: 'session_trace', description: 'Read the session lineage around one session.' },
    { name: 'session_event_trace', description: 'Read replacements and relationships of one event.' },
    { name: 'session_event_read', description: 'Read one full unabridged event.' },
  ]
  const freshStore = fakeStore()
  const fresh = new SupermemoryPanelService(freshStore, serviceCtx({ tools: { definitions: () => sessionDefs } }))
  const defaultView = fresh.getHubPolicy(cwd)
  assert.equal(defaultView.source, 'default', 'a workspace without a row reads the built-in default')
  const defaultSession = defaultView.catalog.find((group) => group.id === 'source:session')
  assert.ok(defaultSession, 'the default view renders the session-history group')
  assert.equal(defaultSession.items.length, 5, 'the whole family is listed')
  for (const entry of defaultSession.items) {
    assert.equal(entry.enabled, true, 'the session tool is ticked by DEFAULT: ' + entry.name)
    assert.equal(entry.noteKey, 'sessionReadonly', 'the read-only badge: ' + entry.name)
    assert.equal(entry.locked, undefined, 'the family is default-allowed but NOT locked: ' + entry.name)
    assert.equal(entry.synthetic, undefined, 'a registered session tool is not synthetic: ' + entry.name)
  }
  assert.equal(defaultView.tools.includes('session_search'), true,
    'the resolved default policy carries the session family (the guard reads the same list)')
  // Switching the family off is an ordinary save; restoring the default brings it back.
  assert.equal((await fresh.setHubPolicy(cwd, { tools: ['read'], prefixes: [] })).status, 'ok')
  const offEntry = fresh.getHubPolicy(cwd).catalog.flatMap((group) => group.items)
    .find((entry) => entry.name === 'session_search')
  assert.equal(offEntry?.enabled, false, 'a stored row can switch the session family off')
  assert.equal((await fresh.setHubPolicy(cwd, { reset: true })).status, 'ok')
  const resetEntry = fresh.getHubPolicy(cwd).catalog.flatMap((group) => group.items)
    .find((entry) => entry.name === 'session_search')
  assert.equal(resetEntry?.enabled, true, 'restoring the default re-enables the session family')
  // Cleanup: registered session entries are ordinary runtime tools — present ones
  // are kept, only genuinely vanished names go.
  const cleanStore = fakeStore({
    hubPolicies: [['hub-policy-r60', {
      workspaceKey: workspaceKeyOf(cwd),
      tools: ['session_search', 'session_trace', 'retired_session_tool'],
      prefixes: [],
      updatedAt: now,
    }]],
  })
  const cleanService = new SupermemoryPanelService(cleanStore, serviceCtx({ tools: { definitions: () => sessionDefs } }))
  const cleaned = await cleanService.cleanupStaleHubPolicy(cwd)
  assert.equal(cleaned.status, 'ok')
  assert.match(cleaned.message, /已清理 1 个失效条目/)
  const cleanRow = [...cleanStore.hubPolicies.entries()][0][1]
  assert.equal(cleanRow.tools.includes('retired_session_tool'), false, 'the vanished name is cleaned')
  assert.equal(cleanRow.tools.includes('session_search') && cleanRow.tools.includes('session_trace'), true,
    'registered session entries are never misjudged stale')
  ok('R60 会话历史只读族默认放行：无存盘行时五项默认勾选（与 read/glob/grep 同列）+ 只读徽标 + 可关闭/恢复默认 + 清理不误判失效')
}

// ---- requirement R40: host/session synthetic entries through the REAL panel service ----
// The user-facing failure was plugin_manager showing up under 「已失效条目」. This
// drives getHubPolicy / setHubPolicy / cleanupStaleHubPolicy with a fake global
// definitions() that omits plugin_manager (the real Web composition does), and
// asserts the synthetic host-session surface: available, never stale, never
// cleaned, still switchable, and replaced by a real definition when one exists.
{
  const { workspaceKeyOf } = await import('../src/store.ts')
  const cwd = 'F:\\ws-host-session'
  const WS = workspaceKeyOf(cwd)
  const globalDefs = [
    { name: 'memory_recall', description: '召回结论' },
    { name: 'read', description: '读取文件' },
  ]
  const store = fakeStore({
    hubPolicies: [['hub-policy-host-session', {
      workspaceKey: WS,
      tools: ['plugin_manager', 'run_code', 'read'],
      prefixes: ['schedule_'],
      updatedAt: now,
    }]],
  })
  const service = new SupermemoryPanelService(store, serviceCtx({ tools: { definitions: () => globalDefs } }))
  const view = service.getHubPolicy(cwd)
  const hostGroup = view.catalog.find((group) => group.id === 'source:host-session')
  assert.equal(hostGroup?.synthetic, true, 'the panel receives a synthetic host-session group')
  for (const name of ['plugin_manager', 'run_code', 'ask_user_question', 'send_message', 'job_output', 'schedule_create']) {
    const entry = hostGroup?.items.find((item) => item.name === name)
    assert.ok(entry, 'the host/session tool is listed: ' + name)
    assert.equal(entry.synthetic, true, 'it is synthetic: ' + name)
    assert.equal(entry.available, true, 'it is available: ' + name)
    assert.equal(entry.stale, undefined, 'it is not stale: ' + name)
  }
  assert.equal(view.stale.length, 0, 'the stale group is empty for a whitelist of host/session tools')
  assert.ok(view.catalogMeta.syntheticCount >= 18, 'the snapshot reports how many entries are synthetic')

  // Cleanup must not remove any synthetic entry.
  const cleaned = await service.cleanupStaleHubPolicy(cwd)
  assert.equal(cleaned.status, 'ok')
  assert.match(cleaned.message, /没有失效条目需要清理/)
  const row = [...store.hubPolicies.entries()][0][1]
  assert.equal(row.tools.includes('plugin_manager'), true, 'cleanup keeps plugin_manager')
  assert.equal(row.tools.includes('run_code'), true, 'cleanup keeps run_code')
  assert.deepEqual(row.prefixes, ['schedule_'], 'cleanup keeps the schedule_ prefix (synthetic schedule tools match)')

  // Switching plugin_manager off removes it from the whitelist, and the panel
  // still shows it as a re-checkable (unlocked) synthetic row.
  assert.equal((await service.setHubPolicy(cwd, { tools: ['read'], prefixes: [] })).status, 'ok')
  const afterOff = service.getHubPolicy(cwd)
  const pmOff = afterOff.catalog.flatMap((group) => group.items).find((item) => item.name === 'plugin_manager')
  assert.equal(pmOff?.enabled, false, 'plugin_manager is off after saving without it')
  assert.equal(pmOff?.available, true, 'it stays available while off')
  assert.equal(pmOff?.synthetic, true, 'it stays synthetic while off')
  assert.equal(pmOff?.locked, undefined, 'it is not locked: the user may switch it back on')
  assert.equal(afterOff.stale.some((item) => item.name === 'plugin_manager'), false,
    'switching it off never puts it in the stale group')

  assert.equal((await service.setHubPolicy(cwd, { tools: ['read', 'plugin_manager'], prefixes: [] })).status, 'ok')
  assert.equal(service.getHubPolicy(cwd).catalog.flatMap((group) => group.items)
    .find((item) => item.name === 'plugin_manager')?.enabled, true, 'switching it back on works')
  assert.equal((await service.setHubPolicy(cwd, { reset: true })).status, 'ok')
  assert.equal(service.getHubPolicy(cwd).catalog.flatMap((group) => group.items)
    .find((item) => item.name === 'plugin_manager')?.enabled, true,
  'restoring the default brings plugin_manager back (it is in the built-in default list)')

  // A host that DOES register plugin_manager globally wins: one row, real text.
  const realService = new SupermemoryPanelService(fakeStore(), serviceCtx({
    tools: { definitions: () => [...globalDefs, { name: 'plugin_manager', description: '真实注册的第一行' }] },
  }))
  const realView = realService.getHubPolicy(cwd)
  const pmItems = realView.catalog.flatMap((group) => group.items).filter((item) => item.name === 'plugin_manager')
  assert.equal(pmItems.length, 1, 'the real definition is not duplicated by the synthetic list')
  assert.equal(pmItems[0].synthetic, undefined, 'the real definition is not labelled synthetic')
  assert.equal(pmItems[0].description, '真实注册的第一行', 'the real description is shown')
  assert.equal(realView.catalog.find((group) => group.id === 'source:host-session')?.items
    .some((item) => item.name === 'plugin_manager'), false,
  'the real plugin_manager is not also listed in the synthetic group')
  ok('R40-2 面板服务：plugin_manager/run_code 在全局 definitions 缺失时仍在 host-session 组（available/不失效）'
    + ' + 清理不移除 + 关闭后仍可重新勾选 + 恢复默认回来 + 真实定义优先不重复')
}

// ---- requirement R55: locked sm_cap_doc + one-time merge + panel badges ----
// A pre-R55 stored row omits the locked entries; the guard already allows them
// (isHubAllowedTool), and this one-time merge makes the durable row truthful so
// the panel reads it back as checked. The second boot is a no-op (marker), and
// the panel surfaces the R55 boundary badges.
{
  const { workspaceKeyOf } = await import('../src/store.ts')
  const hubPolicy = await import('../src/hub-policy.ts')
  const cwd = 'F:\\ws-r55'
  const WS = workspaceKeyOf(cwd)
  const store = fakeStore({
    hubPolicies: [['hub-policy-r55', {
      workspaceKey: WS, tools: ['read', 'memory_recall'], prefixes: ['schedule_'], updatedAt: now,
    }]],
  })
  const merged = await hubPolicy.mergeLockedHubPolicies(store)
  assert.equal(merged.status, 'merged', 'the first pass merges locked entries')
  assert.equal(merged.updated, 1)
  assert.ok(merged.added.includes('sm_cap_doc'), 'sm_cap_doc is the R55 addition: ' + merged.added.join(','))
  const row = [...store.hubPolicies.entries()][0][1]
  for (const name of hubPolicy.LOCKED_HUB_TOOLS) {
    assert.ok(row.tools.includes(name), 'the stored row now carries the locked entry: ' + name)
  }
  assert.ok(row.tools.includes('read') && row.tools.includes('memory_recall'), 'user entries are preserved')
  assert.deepEqual(row.prefixes, ['schedule_'], 'prefixes are untouched')
  const marker = store.meta.get('hub-policy-locked')
  assert.equal(marker?.hubPolicyLockedVersion, 1, 'the merge marker records the schema version')
  assert.equal(marker?.hubPolicyLockedUpdated, 1)
  const again = await hubPolicy.mergeLockedHubPolicies(store)
  assert.equal(again.status, 'already-done', 'a second boot is a no-op (marker)')
  assert.equal(again.updated, 0)
  const forced = await hubPolicy.mergeLockedHubPolicies(store, { ignoreMarker: true })
  assert.equal(forced.updated, 0, 're-scanning finds nothing missing (idempotent)')
  assert.deepEqual(forced.added, [])
  // The guard/policy read reflects the merged row; locked cannot be removed by a save.
  const resolved = hubPolicy.readHubPolicy(store, WS)
  assert.ok(resolved.tools.includes('sm_cap_doc'), 'the resolved policy carries the locked read-only tool')

  const cwd2 = 'F:\\ws-r55-panel'
  const WS2 = workspaceKeyOf(cwd2)
  const definitions = [
    { name: 'sm_cap_doc', description: '按需读取能力知识面' },
    { name: 'sm_cap_git_sync_supermemory', description: '执行 git 同步能力' },
    { name: 'memory_recall', description: '召回结论' },
    { name: 'read', description: '读取文件' },
  ]
  const panelStore = fakeStore({
    hubPolicies: [['hub-policy-r55-panel', { workspaceKey: WS2, tools: ['read'], prefixes: [], updatedAt: now }]],
  })
  const service = new SupermemoryPanelService(panelStore, serviceCtx({ tools: { definitions: () => definitions } }))
  await hubPolicy.mergeLockedHubPolicies(panelStore)
  const view = service.getHubPolicy(cwd2)
  assert.ok(view.locked.includes('sm_cap_doc'), 'the panel receives sm_cap_doc as a locked entry')
  const items = view.catalog.flatMap((group) => group.items)
  const docItem = items.find((item) => item.name === 'sm_cap_doc')
  assert.equal(docItem?.locked, true, 'the knowledge face renders as locked')
  assert.equal(docItem?.noteKey, 'capabilityDoc', 'the knowledge face carries the read-only-routing badge')
  assert.equal(docItem?.enabled, true, 'locked means always enabled')
  const execItem = items.find((item) => item.name === 'sm_cap_git_sync_supermemory')
  assert.equal(execItem?.noteKey, 'capabilityExecDenied', 'the execution face carries the hub-cannot-execute badge')
  assert.equal(execItem?.enabled, false, 'the execution face is outside the hub whitelist by default')
  assert.equal(execItem?.locked, undefined, 'the execution face is not locked (ticking it still never grants hub execution)')
  // A save that omits sm_cap_doc cannot remove it (writeHubPolicy merges locks).
  assert.equal((await service.setHubPolicy(cwd2, { tools: ['read'], prefixes: [] })).status, 'ok')
  const savedRow = [...panelStore.hubPolicies.entries()][0][1]
  assert.ok(savedRow.tools.includes('sm_cap_doc'), 'the writer keeps the locked read-only tool')
  // Cleanup keeps locked entries even when the fake runtime omits them.
  assert.equal((await service.cleanupStaleHubPolicy(cwd2)).status, 'ok')
  assert.ok([...panelStore.hubPolicies.entries()][0][1].tools.includes('sm_cap_doc'),
    'cleanup never removes a locked entry')
  // The fallback catalog (no runtime enumeration) still renders the locked row.
  const fallback = new SupermemoryPanelService(fakeStore(), serviceCtx({})).getHubPolicy(cwd2)
  const fallbackDoc = fallback.catalog.flatMap((group) => group.items).find((item) => item.name === 'sm_cap_doc')
  assert.equal(fallbackDoc?.locked, true, 'the fallback catalog locks sm_cap_doc too')
  assert.equal(fallbackDoc?.noteKey, 'capabilityDoc')
  ok('R55-4 锁定与合并：sm_cap_doc 默认允许且锁定（存盘/清理不可移除）；旧存储行一次性合并+标记+二次幂等；面板锁定/中枢不可执行徽标（动态与回退目录）')
}

{
  const store = fakeStore({ topicsets: [['ts-1', { workspaceKey: 'ws', title: '话题一', summary: '', keywords: [], status: 'active', members: [], createdAt: now, updatedAt: now, lastActiveAt: now }]] })
  const created = []
  const services = {
    agents: { create: async (options) => { created.push(options); return {} }, get: () => undefined },
    sessions: { get: (id) => ({ id, append: () => {} }) },
    workspaceRegistry: { resolveByPath: async () => ({ attachSession: async () => {} }) },
    // R62: a topic-set session also resolves a route (no bare agent).
    agentDefaultModel: { currentSelection: () => ({ provider: 'host', model: 'host-default' }) },
  }
  const service = new SupermemoryPanelService(store, serviceCtx(services))
  const result = await service.createTopicSetSession('F:\\ws', ['ts-1', 'ts-missing'], { agentPreset: 'plan', permission: 'workspace-write' })
  assert.equal(result.status, 'ok', 'a topic-set session is created')
  assert.equal(created[0].meta.agentPreset, 'plan', 'the topic-set path forwards the preset too')
  assert.deepEqual(created[0].agentOptions, { provider: 'host', model: 'host-default' },
    'R62: the topic-set path also carries the host default (never a bare agent)')
  const member = store.topicsets.get('ts-1').members[0]
  assert.equal(member.sessionId, result.id, 'the session joins the topic set')
  assert.equal(member.title, '话题一', 'the member row is named')
  const none = await service.createTopicSetSession('F:\\ws', [], {})
  assert.equal(none.status, 'error', 'no valid topic set is refused')
  ok('F3 话题集会话：选项透传 + 成员登记 + 空选择拒绝')
}

{
  // R50 deleteCapability: durable row removed, knowledge face archived (if any),
  // unknown id refused, a broken capability row is refused rather than guessed.
  const spec = { schema: 'sm.capability/1', name: 'a-b', kind: 'capability', title: 'AB', description: 'd', entry: 'echo ab', runnable: true, steps: [], parameters: [] }
  const store = fakeStore({
    toolMemory: [['tm-1', { kind: 'capability', trigger: 'capability/a-b', description: 'd', entry: JSON.stringify(spec), useCount: 0, status: 'active' }]],
  })
  const missing = await deleteCapability(serviceCtx(), store, 'tm-nope')
  assert.equal(missing.status, 'error', 'an unknown capability is refused')
  const done = await deleteCapability(serviceCtx(), store, 'tm-1')
  assert.equal(done.status, 'ok')
  assert.equal(store.toolMemory.size, 0, 'the durable row is gone')
  const broken = fakeStore({ toolMemory: [['tm-3', { kind: 'capability', trigger: '', description: 'd', entry: '{oops', useCount: 0, status: 'active' }]] })
  const brokenResult = await deleteCapability(serviceCtx(), broken, 'tm-3')
  assert.equal(brokenResult.status, 'error', 'a broken definition is not deleted blindly')
  assert.equal(broken.toolMemory.size, 1, 'the broken row is kept for inspection')
  ok('F4 能力删除：行删除 + 未知 id 拒绝；损坏定义不盲删')
}


// ---- requirement R9: dispatched branches inherit the hub's capabilities ----
// A branch created bare by ctx.agents.create() composes only the Host plugins,
// which is why a dispatched branch had no file/shell tools. These checks drive
// the exported composition seam: the hub preset is mounted and the hub's
// permission facts are appended as the branch's durable session events.
const { hubComposition, compositionSetup } = await import('../src/dispatch.ts')

const presetCtx = (overrides = {}) => ({
  get: (name) => ({
    agentPresets: {
      presetForSession: overrides.recorded === undefined ? () => 'standard' : () => overrides.recorded,
      mount: async (_agentCtx, id) => { (overrides.mounted ??= []).push(id) },
    },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    approval: { overrideOf: () => 'never', config: { policy: 'ask' } },
    permissionPresets: { current: () => 'full' },
    ...overrides.services,
  })[name],
})

{
  const hubSession = { id: 'hub', header: { agentPreset: 'standard' } }
  const ctx = presetCtx()
  const composition = hubComposition(ctx, { session: hubSession })
  assert.deepEqual(composition, { presetId: 'standard', sandboxMode: 'danger-full-access', approvalPolicy: 'never' },
    'the hub preset and both permission facts are read')

  const appended = []
  const mounted = []
  const setupCtx = presetCtx({ mounted, recorded: null })
  // recorded:null → the fresh branch has no log yet, so the hub preset is used
  const branchSession = { id: 'branch-1', header: { cwd: 'F:\ws' }, append: (type, data) => appended.push([type, data]) }
  await compositionSetup(setupCtx, composition, logger)({ id: 'agentCtx' }, { session: branchSession })
  assert.deepEqual(mounted, ['standard'], 'the preset is mounted onto the branch agent scope')
  assert.deepEqual(appended, [
    ['sandbox/mode', { mode: 'danger-full-access', source: 'delegation' }],
    ['approval/policy', { policy: 'never', source: 'delegation' }],
  ], 'the branch records the hub sandbox mode and approval policy')
  ok('F5 分支能力继承：中枢 preset 挂载 + 沙箱/审批模式随派发复制')
}

{
  // A resumed branch logs the preset it actually ran under; that record must
  // win over the hub's so one session keeps one composition.
  const mounted = []
  const ctx = presetCtx({ mounted, recorded: 'recorded-preset' })
  await compositionSetup(ctx, { presetId: 'standard' }, logger)({ id: 'c' }, { session: { id: 'b', append: () => {} } })
  assert.deepEqual(mounted, ['recorded-preset'], 'the session-log preset wins on resume')

  // A failed mount must not fail the dispatch, but it must be reported.
  const warnings = []
  const failing = { get: (name) => (name === 'agentPresets'
    ? { presetForSession: () => null, mount: async () => { throw new Error('roster lost') } }
    : undefined) }
  const appended = []
  await compositionSetup(failing, { presetId: 'gone' }, { info: () => {}, warn: (m) => warnings.push(m) })(
    { id: 'c' }, { session: { id: 'b', append: (t, d) => appended.push([t, d]) } },
  )
  assert.equal(warnings.length, 1, 'the degradation is logged')
  assert.deepEqual(appended, [], 'no permission facts are copied without a composition')
  ok('F6 分支继承降级：日志内 preset 优先，mount 失败只告警不失败')
}

// ---- requirement R10/R11: title + tags + body, and the 话题集 session count ----
// The panel contract is the same record shape everywhere: topic sets expose
// tags + session counts, memories expose title/tags, tools expose title/tags,
// and a title/tag match outranks a body-only match in the panel search.
{
  const now2 = Date.now()
  // The panel normalises its cwd argument with path.resolve (src/store.ts
  // workspaceKeyOf), so the fixture must use the same normalised key.
  const WS = (await import('node:path')).resolve('ws')
  const store = fakeStore({ topicsets: [[
    'ts-shape',
    {
      workspaceKey: WS, title: '导出', summary: '把记忆导出为 Markdown', keywords: ['markdown', 'export'],
      status: 'active',
      members: [
        { sessionId: 'b1', kind: 'root', title: '', summary: '', status: 'live', modelOverridden: false, lastActiveAt: 1 },
        { sessionId: 'b2', kind: 'root', title: '', summary: '', status: 'idle', modelOverridden: false, lastActiveAt: 2 },
      ],
      createdAt: now2, updatedAt: now2, lastActiveAt: now2,
    },
  ]] })
  store.memories = table([
    ['mem-t', { workspaceKey: WS, title: '构建命令', tags: [], keywords: ['构建命令'], text: '构建命令是 pnpm build', status: 'active', sourceSessionId: 's', sourceSeq: 1, createdAt: now2, updatedAt: now2 }],
    ['mem-b', { workspaceKey: WS, title: '杂项', keywords: [], text: '构建命令写在文档里', status: 'active', sourceSessionId: 's', sourceSeq: 2, createdAt: now2 - 1000, updatedAt: now2 - 1000 }],
  ])
  store.toolMemory = table([['tm-1', {
    kind: 'capability', title: '发布流程', tags: ['bash', 'test'], trigger: 'capability/release-flow', description: '能力：bash → test',
    entry: JSON.stringify({ schema: 'sm.capability/1', name: 'release-flow', kind: 'capability', title: '发布流程', description: '能力：bash → test', tags: ['bash', 'test'], entry: 'echo release', runnable: true, steps: [], parameters: [] }), useCount: 3, status: 'active',
  }]])

  const service = new SupermemoryPanelService(store, serviceCtx({
    agents: { get: (id) => (id === 'b1' ? { status: 'running' } : undefined), create: async () => ({}) },
  }))
  const sets = service.listTopicSets('ws')
  assert.deepEqual(sets[0].tags, ['markdown', 'export'], 'topic sets expose their tags')
  assert.equal(sets[0].sessions, 2, 'the 话题集 view carries the session count')
  assert.equal(sets[0].live, 1, 'and how many of them are live')

  const searched = service.listMemories('ws', '构建命令')
  assert.deepEqual(searched.map((m) => m.id), ['mem-t', 'mem-b'], 'a title hit outranks a body-only hit')
  const tools = service.listTools()
  assert.equal(tools[0].title, '发布流程')
  assert.deepEqual(tools[0].tags, ['bash', 'test'])

  // Editing keeps the three layers independent: tags alone, body alone.
  await service.updateMemory('ws', 'mem-t', '构建命令是 pnpm build', undefined, '构建命令（改）', ['pnpm'])
  const edited = service.listMemories('ws').find((m) => m.id === 'mem-t')
  assert.equal(edited.title, '构建命令（改）')
  // R63 (Q02=A) changed the tag contract: explicit tags still win and are never
  // filtered, but a BOUNDED amount (≤3) of high-quality body keywords may fill
  // the remaining index slots. The old assertion froze the all-or-nothing rule
  // (explicit tags suppressed the body vocabulary entirely, which left a
  // one-tag record nearly unsearchable), so it is updated to the new contract:
  // explicit first, bounded fill, no noise identifiers, no hard-coded count.
  assert.equal(edited.tags[0], 'pnpm', 'explicit tags stay first (never displaced by auto keywords)')
  assert.ok(edited.tags.length > 1 && edited.tags.length <= 4, 'body keywords fill at most 3 extra slots: ' + JSON.stringify(edited.tags))
  assert.ok(edited.tags.includes('build'), 'a high-quality body keyword fills the index')
  assert.ok(edited.tags.every((tag) => !/^(?:r\d{1,3}|dsp[-_]|branch[-_]|grp[-_]|v?\d+(?:\.\d+)+)$/i.test(tag)),
    'round/dispatch/branch identifiers are never auto-filled as tags')
  assert.equal(edited.text, '构建命令是 pnpm build', 'the body is untouched by a title/tag edit')
  await service.updateTopicSetSummary('ts-shape', '新梗概', ['new-tag'])
  assert.deepEqual(store.topicsets.get('ts-shape').keywords, ['new-tag'])
  assert.equal(store.topicsets.get('ts-shape').summary, '新梗概')
  ok('G1 记录形态：话题集(标签+会话数)/记忆(标题+标签)/工具(标题+标签) 分离可检索')
}

// ---- requirement R18: hub rail / capability profiles / delegation script ----
// The four capability profiles are the durable contract: static deny lists,
// intersected with the live registry (tools.restrict() rejects unknown names),
// and copied verbatim into the branch's first message.
const { resolveCapabilities, applyCapabilities, DEFAULT_CAPABILITY } = await import('../src/capabilities.ts')
const { buildDispatchScript } = await import('../src/script-delegation.ts')
const { listHubSessions } = await import('../src/hub-sessions.ts')
const { buildTopicSetOpening } = await import('../src/panel.ts')
const nodePath = await import('node:path')

{
  assert.equal(DEFAULT_CAPABILITY, 'read-write')
  assert.deepEqual(resolveCapabilities('full').deny, [], 'full grants everything')
  const read = resolveCapabilities('read')
  for (const name of ['write', 'edit', 'apply_patch', 'bash', 'terminal_open', 'memory_dispatch']) {
    assert.ok(read.deny.includes(name), 'read must deny ' + name)
  }
  assert.ok(!read.deny.includes('read'), 'read must keep the file reader')
  const rw = resolveCapabilities('read-write')
  assert.ok(rw.deny.includes('bash') && rw.deny.includes('terminal_open'), 'read-write has no shell')
  assert.ok(!rw.deny.includes('write') && !rw.deny.includes('edit'), 'read-write keeps write/edit')
  assert.ok(!rw.deny.includes('memory_dispatch'), 'read-write may still dispatch further')
  assert.ok(resolveCapabilities('minimal').deny.includes('web_fetch'), 'minimal denies non-work tools')
  assert.equal(resolveCapabilities('bogus').profile, 'read-write', 'an unknown value falls back to the default')
  assert.equal(resolveCapabilities(undefined).profile, 'read-write')
  ok('H1 能力档位：minimal/read/read-write/full 四档 deny 词表 + 未知回退 read-write')
}

{
  const script = buildDispatchScript({
    task: '修掉构建报错', capabilities: 'full', topicTitle: '发布流程', branchSessionId: 'branch-9', dispatchId: 'dsp-9',
  })
  assert.match(script, /^\[supermemory-dispatch dsp-9\]/, 'the header carries the dispatch id')
  assert.ok(script.includes('话题集：发布流程'))
  assert.ok(script.includes('任务：修掉构建报错'))
  assert.ok(script.includes('本轮能力边界：完全能力'))
  assert.ok(script.includes('越界请汇报而不是硬做'), 'the boundary is explicit in the script, not left to the model')
  assert.ok(script.includes('不要在本分支对话里直接向用户提问'), 'the branch is told not to ask the user directly')
  const read = buildDispatchScript({ task: '审阅', capabilities: 'read', topicTitle: 'x' })
  assert.ok(read.includes('本轮能力边界：只读审阅'))
  assert.ok(read.includes('不能执行 shell/终端命令'))
  // no dispatch id/branch id: the dry-run form still builds a complete script
  assert.ok(!read.includes('分支会话：'))
  ok('H2 派发脚本：能力边界固化成首条消息文本（含四档标签与越界指令）')
}

{
  // read-write: only the names the registry really reports reach restrict().
  const calls = []
  const tools = {
    restrict: (filter) => { calls.push(filter); return () => {} },
    definitions: () => [{ name: 'read' }, { name: 'write' }, { name: 'bash' }, { name: 'memory_dispatch' }],
  }
  const applied = applyCapabilities(tools, { id: 'agent' }, resolveCapabilities('read-write'), logger)
  assert.equal(applied.status, 'applied')
  assert.deepEqual(applied.denied, ['bash'], 'only the present member of the static list is denied')
  assert.deepEqual(calls[0].deny, ['bash'])

  // minimal: deny everything except read / send_message / wait_agent / memory_*.
  const minimalTools = {
    restrict: (filter) => { calls.push(filter); return () => {} },
    definitions: () => [
      { name: 'read' }, { name: 'write' }, { name: 'bash' },
      { name: 'memory_remember' }, { name: 'send_message' }, { name: 'wait_agent' }, { name: 'web_fetch' },
    ],
  }
  applyCapabilities(minimalTools, { id: 'agent' }, resolveCapabilities('minimal'), logger)
  assert.deepEqual([...calls[1].deny].sort(), ['bash', 'web_fetch', 'write'],
    'minimal denies every visible tool outside its allow list')

  // full: nothing to restrict, and restrict() is not even called.
  const before = calls.length
  const full = applyCapabilities(tools, { id: 'agent' }, resolveCapabilities('full'), logger)
  assert.equal(full.status, 'applied')
  assert.equal(calls.length, before, 'full never touches the registry')

  // The registry rejects unknown names; the failure must be reported, not thrown.
  const warns = []
  const throwing = {
    restrict: () => { throw new Error('tools.restrict() names unknown global tool "bash"') },
    definitions: () => [{ name: 'bash' }],
  }
  const failed = applyCapabilities(throwing, { id: 'agent' }, resolveCapabilities('read'), { warn: (m) => warns.push(m) })
  assert.equal(failed.status, 'failed')
  assert.equal(warns.length, 1)
  assert.ok(warns[0].includes('未生效'))

  // One bounded retry: a name the registry refuses (a scope-local registration
  // is not restrictable) is dropped while the rest of the profile still applies.
  let attempts = 0
  const partial = {
    restrict: () => {
      attempts += 1
      if (attempts === 1) throw new Error('tools.restrict() names unknown global tool "bash"; known global tools: read, write')
    },
    definitions: () => [{ name: 'read' }, { name: 'write' }, { name: 'bash' }],
  }
  const retried = applyCapabilities(partial, { id: 'agent' }, resolveCapabilities('read'), logger)
  assert.equal(retried.status, 'applied', 'the retry keeps the profile minus the refused name')
  assert.deepEqual(retried.denied, ['write'])
  assert.equal(attempts, 2)

  // No tool service (older host / fake scope): quiet degradation, not a failure.
  const missing = applyCapabilities(undefined, { id: 'agent' }, resolveCapabilities('read'), { warn: () => { throw new Error('must not warn') } })
  assert.equal(missing.status, 'unsupported')
  ok('H3 能力落实：静态 deny 与真实工具集求交，full 不动注册表，restrict 抛错只告警，无 tools 静默降级')
}

{
  // The restriction is applied on the BRANCH agent scope, after the preset was
  // mounted (so definitions() sees the preset's tools too).
  const restricted = []
  const agentCtx = {
    id: 'branch-ctx',
    tools: {
      restrict: (filter) => { restricted.push(filter); return () => {} },
      definitions: () => [{ name: 'read' }, { name: 'write' }, { name: 'bash' }],
    },
  }
  await compositionSetup(presetCtx({ recorded: null }), { presetId: 'standard' }, logger, resolveCapabilities('read-write'))(
    agentCtx,
    { session: { id: 'branch-1', append: () => {} } },
  )
  assert.equal(restricted.length, 1, 'compositionSetup applies the capability profile to the branch scope')
  assert.deepEqual(restricted[0].deny, ['bash'], 'the read-write profile removes exactly the shell tools present')
  // Without a profile (an older caller) nothing is restricted.
  const untouched = []
  await compositionSetup(presetCtx({ recorded: null }), { presetId: 'standard' }, logger)(
    { id: 'branch-ctx', tools: { restrict: (f) => { untouched.push(f); return () => {} } } },
    { session: { id: 'b', append: () => {} } },
  )
  assert.equal(untouched.length, 0)
  ok('H4 分支 setup：能力限制挂在 agent scope（preset 挂载之后），无档位时不限制')
}

{
  const WS = nodePath.resolve('ws-hubs')
  const OTHER = nodePath.resolve('ws-other')
  const member = (sessionId, kind = 'fork') => ({ sessionId, kind, title: sessionId, summary: '', status: 'idle', lastActiveAt: 1 })
  const setOf = (status, members) => ({
    workspaceKey: WS, title: status, summary: '', keywords: [], status, members,
    createdAt: 1, updatedAt: 1, lastActiveAt: 1,
  })
  const store = fakeStore({ topicsets: [
    ['ts-active', setOf('active', [member('branch-active'), member('hub-member', 'root'), member('branch-fresh', 'root')])],
    ['ts-archived', setOf('archived', [member('branch-archived')])],
  ] })
  const records = [
    { header: { id: 'hub-new', cwd: WS, createdAt: 2000 }, live: true, persisted: true },
    { header: { id: 'hub-member', cwd: WS, createdAt: 1500 }, live: false, persisted: true },
    // R22 需求⑧: attached but finished — ONLINE, never a green "running" dot.
    { header: { id: 'hub-idle', cwd: WS, createdAt: 1200 }, live: true, persisted: true },
    { header: { id: 'hub-old', cwd: WS, createdAt: 1000 }, live: false, persisted: true },
    { header: { id: 'child', cwd: WS, createdAt: 3000, origin: 'subagent' } },
    { header: { id: 'fork', cwd: WS, createdAt: 3000, parentSession: 'hub-new' } },
    { header: { id: 'branch-active', cwd: WS, createdAt: 3000 } },
    { header: { id: 'branch-archived', cwd: WS, createdAt: 3000 } },
    // A dispatch that never joined any topic set: only the id prefix catches it.
    { header: { id: 'branch-orphan', cwd: WS, createdAt: 3000 } },
    // A fresh dispatch joined to a set: kind 'root', id `branch-*`.
    { header: { id: 'branch-fresh', cwd: WS, createdAt: 3000 } },
    // A host-native session the plugin minted, still outside every topic set.
    { header: { id: 'session-fresh', cwd: WS, createdAt: 500 } },
    { header: { id: 'other-ws', cwd: OTHER, createdAt: 4000 } },
  ]
  let requestedIds
  const ctx = {
    get: (name) => {
      if (name === 'sessionQuery') {
        return {
          listSessions: async () => records,
          readTitleSnapshots: async (ids) => {
            requestedIds = ids
            return [
              { sessionId: 'hub-new', status: 'fulfilled', value: { title: { title: '新中枢', updatedAt: 9000 } } },
              { sessionId: 'hub-old', status: 'rejected' },
            ]
          },
        }
      }
      // R22 需求⑧: only hub-new is RUNNING; hub-idle exists but finished.
      if (name === 'agents') return { get: (id) => ({ id, status: id === 'hub-new' ? 'running' : 'idle' }) }
      return undefined
    },
  }
  const hubs = await listHubSessions(ctx, store, WS)
  assert.deepEqual(hubs.map((h) => h.sessionId), ['hub-new', 'hub-member', 'hub-idle', 'hub-old', 'session-fresh'],
    'subagents, forks, fork members (archived included) and other workspaces are excluded; a ROOT member stays a hub')
  assert.ok(!hubs.some((h) => h.sessionId.startsWith('branch-')), 'every branch- id is excluded, even a root-kind fresh dispatch')
  assert.ok(hubs.some((h) => h.sessionId === 'session-fresh'), 'a session- id outside every topic set stays a hub')
  assert.deepEqual([...requestedIds].sort(), ['hub-idle', 'hub-member', 'hub-new', 'hub-old', 'session-fresh'], 'titles are read in ONE batch request')
  assert.equal(hubs[0].title, '新中枢', 'the batch title is used')
  assert.equal(hubs[1].title, '未命名会话 ' + 'hub-member'.slice(-4), 'a rejected/absent title falls back to the id suffix')
  assert.equal(hubs[2].title, '未命名会话 ' + 'hub-idle'.slice(-4), 'a rejected/absent title falls back to the id suffix')
  assert.equal(hubs[3].title, '未命名会话 ' + 'hub-old'.slice(-4), 'a rejected title falls back to the id suffix')
  assert.equal(hubs[4].title, '未命名会话 ' + 'session-fresh'.slice(-4), 'the surviving session- hub gets a fallback title too')
  assert.equal(hubs[0].live, true, 'a RUNNING session lights the dot')
  assert.equal(hubs[0].online, true, 'a running session is also attached/online')
  assert.equal(hubs[1].live, false, 'a cold/persisted-only session is not running')
  assert.equal(hubs[1].online, false, 'a cold/persisted-only session is offline')
  assert.equal(hubs[2].live, false, 'an attached-but-idle session is NOT running (the permanent-green-dot bug)')
  assert.equal(hubs[2].online, true, '…but it is still online, exposed as a separate field')
  assert.equal(hubs[0].updatedAt, 9000, 'the latest title event orders the rail')
  assert.equal(hubs[0].origin, 'hub')
  assert.equal(hubs[0].cwd, WS, 'rows carry the session cwd (workspace filter is explicit)')
  assert.equal(hubs[0].workspaceKey, nodePath.resolve(WS), 'rows carry the canonical workspace key')
  const rootHub = hubs.find((h) => h.sessionId === 'hub-member')
  assert.equal(rootHub.topicSetId, 'ts-active', 'a root member row names its topic set (for the 「话题集」 badge)')
  assert.equal(rootHub.topicSetTitle, 'active')
  assert.equal((await listHubSessions(ctx, store, WS, 1)).length, 1, 'the row cap is honoured')
  assert.deepEqual(await listHubSessions(undefined, store, WS), [], 'no host context -> empty rail, no throw')

  // Degradation: no sessionQuery but a live session store.
  const liveCtx = {
    get: (name) => (name === 'sessions'
      ? { list: () => [{ id: 'live-hub', header: { id: 'live-hub', cwd: WS, createdAt: 5 } }] }
      : undefined),
  }
  const fallback = await listHubSessions(liveCtx, store, WS)
  assert.deepEqual(fallback.map((h) => h.sessionId), ['live-hub'])
  assert.equal(fallback[0].title, '未命名会话 ' + 'live-hub'.slice(-4))
  assert.equal(fallback[0].online, true, 'the fallback corpus rows are attached')
  assert.equal(fallback[0].live, false, 'no agent registry -> activity is UNKNOWN -> the dot stays dark')
  ok('H5 中枢会话列表：过滤规则（父/子代理/fork 成员含归档/他工作区/branch- 前缀）、root 成员保留并带话题集、标题批量读取、排序与上限、降级、活跃判定（只有 running 亮绿点，未知不亮）')
}

{
  // R22 需求⑧: the activity probe's own degradation matrix — one `agents.list()`
  // enumeration is preferred, a throwing list falls back to per-id `get()`, and
  // every unknown/throwing path must answer false ("unknown stays dark").
  const WS = nodePath.resolve('ws-live')
  const store = fakeStore()
  const record = { header: { id: 'hub-list', cwd: WS, createdAt: 1 }, live: true, persisted: true }
  const ctxWith = (agents) => ({
    get: (name) => {
      if (name === 'sessionQuery') {
        return { listSessions: async () => [record], readTitleSnapshots: async () => [] }
      }
      return name === 'agents' ? agents : undefined
    },
  })
  const run = async (agents) => (await listHubSessions(ctxWith(agents), store, WS))[0]
  assert.equal((await run({ list: () => [{ id: 'hub-list', status: 'running' }] })).live, true,
    'agents.list(): a running id lights the dot')
  assert.equal((await run({ list: () => [{ id: 'hub-list', status: 'idle' }] })).live, false,
    'agents.list(): an idle agent stays dark')
  assert.equal((await run({
    list: () => { throw new Error('registry unavailable') },
    get: () => ({ status: 'running' }),
  })).live, true, 'a throwing list falls back to agents.get()')
  assert.equal((await run({ get: () => { throw new Error('registry unavailable') } })).live, false,
    'a throwing get() is unknown -> dark')
  assert.equal((await run(undefined)).live, false, 'no agents service is unknown -> dark')
  ok('H5b 活跃判定降级：agents.list 枚举优先，list 抛错回退 get；list/get 缺失或抛错都保持不亮')
}

{
  const WS = nodePath.resolve('ws-sets')
  const store = fakeStore()
  const service = new SupermemoryPanelService(store, serviceCtx({}))
  const created = await service.createTopicSet(WS, '  发布流程  ', undefined, '把发布拆成可执行步骤')
  assert.equal(created.status, 'ok')
  const row = store.topicsets.get(created.id)
  assert.equal(row.title, '发布流程', 'the title is trimmed')
  assert.equal(row.summary, '把发布拆成可执行步骤', 'the body is stored on creation')
  assert.ok(row.keywords.length > 0, 'omitted tags are derived from title/body — a new set is never index-less')
  assert.ok(created.message.includes('标签：'), 'the receipt shows the auto tags')
  const tagged = await service.createTopicSet(WS, '导出', ['markdown', 'export'])
  assert.deepEqual(store.topicsets.get(tagged.id).keywords, ['markdown', 'export'], 'explicit tags win')
  assert.equal((await service.createTopicSet(WS, '  ')).status, 'error', 'an empty title is refused')

  const shape = service.suggestMemoryShape('构建命令是 pnpm build，先装依赖再打包。')
  assert.ok(shape.title.startsWith('构建命令'), 'the derived title is the first clause')
  assert.ok(shape.tags.length > 0, 'the derived tags index the body')
  assert.deepEqual(service.suggestMemoryShape(''), { title: '', tags: [] })

  const opening = buildTopicSetOpening(store, [created.id, tagged.id], '开始吧')
  assert.ok(opening.startsWith('[supermemory-topic-set] 话题集：发布流程、导出'))
  assert.ok(opening.includes('标签:'))
  assert.ok(opening.includes('话题集梗概：把发布拆成可执行步骤'))
  assert.ok(opening.includes('用户开场：开始吧'))
  assert.equal(buildTopicSetOpening(store, [created.id], ''), '', 'an empty opening sends nothing')
  ok('H6 话题集三层写入 + 记忆形态建议 + 话题集会话首条消息携带标题/标签/正文')
}

{
  // R18: "read args.tags/summary in execute" is useless unless the tool
  // contract declares them — a model only sees `parameters`. Assert on the
  // declaration slice (name .. output), because output.schema also carries
  // `tags` and would otherwise mask a missing input parameter.
  const source = readFileSync(new URL('../src/tools.ts', import.meta.url), 'utf8')
  const start = source.indexOf("name: 'memory_new_topicset'")
  assert.ok(start > 0, 'the memory_new_topicset definition exists')
  const outputAt = source.indexOf('output:', start)
  assert.ok(outputAt > start, 'the declaration has an output block')
  const declaration = source.slice(start, outputAt)
  assert.match(declaration, /必须同时给出 title \+ tags \+ summary/, 'the description demands all three layers')
  assert.match(declaration, /不要只给标题/, 'the description says a bare title is not enough')
  assert.match(declaration, /tags:\s*\{[^}]*type:\s*'array'/, 'parameters declare tags as an array, so a model can pass them')
  assert.match(declaration, /tags:\s*\{[^}]*items:\s*\{\s*type:\s*'string'\s*\}/, 'tags items are strings')
  assert.match(declaration, /summary:\s*\{\s*type:\s*'string'/, 'parameters declare summary as a string')
  ok('H7 memory_new_topicset 工具契约：parameters 声明 tags/summary 且描述要求三层齐给（R18 需求②）')
}

{
  // R19 需求⑤：面板内对话 = 读 sessionQuery.readSurface + 发送 followup。
  const { projectChatEvents, chatBlockText, SupermemoryPanelService } = await import('../src/panel.ts')
  assert.equal(chatBlockText({ type: 'text', text: '你好' }), '你好')
  assert.equal(chatBlockText({ type: 'tool-call', name: 'read' }), '（调用 read）')
  assert.equal(chatBlockText({ type: 'reasoning', text: '内部思考' }), '', 'reasoning never becomes chat text')

  const NL = String.fromCharCode(10)
  const events = [
    { seq: 1, type: 'system/message', data: { message: { content: [{ type: 'text', text: 'SYS' }] } } },
    { seq: 2, type: 'user/message', time: 10, data: { message: { content: [{ type: 'text', text: '开始' }] } } },
    { seq: 3, type: 'assistant/message', time: 20, data: { message: { content: [{ type: 'text', text: '好的' }, { type: 'tool-call', name: 'bash' }] } } },
    { seq: 4, type: 'tool/result', time: 30, data: { message: { content: [{ type: 'text', text: 'done' }] } } },
    { seq: 5, type: 'turn/end', data: { turn: 1, reason: 'stop' } },
  ]
  const projected = projectChatEvents(events, 80)
  assert.deepEqual(projected.messages.map((m) => m.role), ['user', 'assistant', 'tool'])
  assert.ok(projected.messages[1].text.includes('（调用 bash）'))
  assert.equal(projected.truncated, false)
  const capped = projectChatEvents(events, 2)
  assert.equal(capped.messages.length, 2, 'the window keeps the most recent rows')
  assert.equal(capped.truncated, true)

  const WS_CHAT = nodePath.resolve('ws-chat')
  const chatStore = fakeStore({ topicsets: [['ts-chat', {
    workspaceKey: WS_CHAT, title: '对话', summary: '', keywords: [], status: 'active', members: [],
    createdAt: 1, updatedAt: 1, lastActiveAt: 1,
  }]] })
  const chatCtx = serviceCtx({
    sessionQuery: {
      readSurface: async (id) => ({ session: { id }, events }),
      readTitleSnapshots: async () => [{ sessionId: 'session-chat', status: 'fulfilled', value: { title: { title: '我的中枢' } } }],
    },
    // `get` above answers sessionQuery; agents is the dedicated property.
    agents: { get: (id) => ({ id }), create: async () => ({}) },
  })
  const chatService = new SupermemoryPanelService(chatStore, chatCtx)
  const chat = await chatService.readSessionMessages('session-chat', 80)
  assert.equal(chat.title, '我的中枢')
  assert.equal(chat.live, true)
  assert.deepEqual(chat.messages.map((m) => m.role), ['user', 'assistant', 'tool'])

  // A host without sessionQuery degrades with an explicit note, never throws.
  const coldService = new SupermemoryPanelService(chatStore, { get: () => undefined })
  const cold = await coldService.readSessionMessages('session-cold')
  assert.equal(cold.messages.length, 0)
  assert.ok(cold.note && cold.note.includes('sessionQuery'), 'the missing capability is named')
  ok('H8 面板内对话：surface→user/assistant/tool 投影（跳系统/推理/生命周期）、窗口截断、标题、无 sessionQuery 降级')
}

{
  // R19 需求⑥：模型填写话题集三层；内容指纹 + 节流只在确有新增时重生成；
  // 失败保留旧值（不烧 token、不破坏索引）。
  const { fillTopicShapeOnCreate, maybeRefreshTopicShape, resetTopicShapeState, topicSetFingerprint } = await import('../src/topic-shape.ts')
  const WS_SHAPE = nodePath.resolve('ws-shape')
  const shapeStore = fakeStore({ topicsets: [['ts-shape', {
    workspaceKey: WS_SHAPE, title: '发布流程', summary: '', keywords: [], status: 'active', members: [],
    shapeFingerprint: '', shapeGeneratedAt: 0, createdAt: 1, updatedAt: 1, lastActiveAt: 1,
  }]] })
  let calls = 0
  let answer = '{"title":"发布流程与回滚","tags":["发布","回滚","pnpm"],"summary":"发布与回滚的结论性流程"}'
  const llm = {
    listProviders: () => [{ id: 'p', name: 'P' }],
    listModels: async () => [{ provider: 'p', id: 'm', name: 'M' }],
    stream: async function* () {
      calls += 1
      yield { type: 'text-delta', text: answer }
    },
  }
  const shapeCtx = { get: (name) => (name === 'llm' ? llm : undefined) }
  const created = await fillTopicShapeOnCreate({ ctx: shapeCtx, store: shapeStore, logger: { warn: () => {} } }, 'ts-shape', '')
  assert.equal(created?.summary, '发布与回滚的结论性流程')
  const stored = shapeStore.topicsets.get('ts-shape')
  assert.equal(stored.title, '发布流程', 'the creator-supplied title is authoritative on creation')
  assert.deepEqual(stored.keywords, ['发布', '回滚', 'pnpm'])
  assert.equal(stored.summary, '发布与回滚的结论性流程')
  assert.ok(stored.shapeFingerprint, 'the content snapshot is persisted')
  const callsAfterCreate = calls
  // Both layers present -> no second call.
  await fillTopicShapeOnCreate({ ctx: shapeCtx, store: shapeStore, logger: { warn: () => {} } }, 'ts-shape', '')
  assert.equal(calls, callsAfterCreate, 'a fully shaped set costs no tokens')

  resetTopicShapeState()
  // Unchanged content -> activation does not call the model.
  await maybeRefreshTopicShape({ ctx: shapeCtx, store: shapeStore, logger: { warn: () => {} } }, 'ts-shape')
  assert.equal(calls, callsAfterCreate, 'an unchanged fingerprint skips regeneration')

  // New content changes the fingerprint -> one regeneration updates the index.
  await shapeStore.topicsets.update('ts-shape', (row) => ({
    ...row,
    members: [{ sessionId: 'branch-x', kind: 'fork', title: '回滚演练', summary: '', status: 'idle', modelOverridden: false, lastActiveAt: 2 }],
  }))
  assert.notEqual(topicSetFingerprint(shapeStore, 'ts-shape'), stored.shapeFingerprint)
  answer = '{"title":"发布与回滚","tags":["发布","回滚","演练"],"summary":"发布、回滚与演练结论"}'
  await maybeRefreshTopicShape({ ctx: shapeCtx, store: shapeStore, logger: { warn: () => {} } }, 'ts-shape')
  assert.equal(calls, callsAfterCreate + 1, 'changed content triggers exactly one call')
  assert.equal(shapeStore.topicsets.get('ts-shape').summary, '发布、回滚与演练结论')

  // A malformed answer keeps every old value.
  resetTopicShapeState()
  answer = 'the model refused'
  await shapeStore.topicsets.update('ts-shape', (row) => ({ ...row, summary: '旧正文' }))
  const beforeFailure = shapeStore.topicsets.get('ts-shape')
  const failedShape = await maybeRefreshTopicShape({ ctx: shapeCtx, store: shapeStore, logger: { warn: () => {} } }, 'ts-shape')
  void failedShape
  const afterFailure = shapeStore.topicsets.get('ts-shape')
  assert.equal(afterFailure.summary, beforeFailure.summary, 'a failed generation keeps the old body')
  assert.deepEqual(afterFailure.keywords, beforeFailure.keywords, 'a failed generation keeps the old tags')
  ok('H9 话题集自动三层：创建补全、内容指纹去重、激活节流、失败保留旧值')
}


// ---- requirement R20: branch questions go to the hub, never the user ----
// A branch records a STRUCTURED question against its dispatch; the hub
// aggregates every open question and asks the user ONCE. Non-blocking questions
// never stop the branch, and the one group relay carries the merged block.
const {
  dispatchOfBranch, raiseQuestion, openQuestionsOfDispatch, openQuestionsOfGroup,
  openQuestionsForHub, renderQuestionsBlock, renderQuestionList, resolveQuestions, questionsSupported,
} = await import('../src/questions.ts')
const { groupRelayText } = await import('../src/group.ts')

{
  const script = buildDispatchScript({ task: '调研', topicTitle: 'x' })
  assert.ok(script.includes('memory_raise_question'), 'the branch contract names the question tool')
  assert.ok(script.includes('最合理解释'), 'disagreement never stalls the branch')
  assert.ok(script.includes('blocking=true'), 'the blocking exception is stated')
  assert.ok(script.includes('不要在本分支对话里直接向用户提问'), 'the branch never asks the user itself')
  ok('R20-1 派发脚本：分支提问只走上交工具，非阻塞继续按最合理解释推进')
}

{
  const WS = nodePath.resolve('ws-questions')
  const store = {
    topicsets: table([['ts-q', {
      workspaceKey: WS, title: '问题集', summary: '', keywords: [], status: 'active',
      members: [], createdAt: now, updatedAt: now, lastActiveAt: now,
    }]]),
    dispatches: table([
      ['dsp-q1', { topicSetId: 'ts-q', groupId: 'grp-q', branchSessionId: 'branch-q1', task: '改构建', hubSessionId: 'hub-q', startSeq: 0, status: 'dispatched', createdAt: now, updatedAt: now }],
      ['dsp-q2', { topicSetId: 'ts-q', groupId: 'grp-q', branchSessionId: 'branch-q2', task: '补文档', hubSessionId: 'hub-q', startSeq: 0, status: 'dispatched', createdAt: now + 1, updatedAt: now + 1 }],
    ]),
    questions: table(),
  }
  assert.equal(questionsSupported(store), true)
  assert.equal(dispatchOfBranch(store, 'branch-q1')[0], 'dsp-q1', 'a question is attributed to the owning dispatch')

  const blocking = await raiseQuestion(store, 'branch-q1', {
    title: '构建目标不明确', question: '要保留旧产物的兼容层吗？', options: ['保留', '删除'],
    blocking: true, progress: '已定位到 esbuild 配置', defaultPlan: '先保留兼容层',
  })
  assert.equal(blocking.status, 'recorded')
  assert.equal(blocking.blocking, true)
  assert.ok(blocking.message.includes('阻塞'))

  const nonBlocking = await raiseQuestion(store, 'branch-q2', {
    title: '文档放哪', question: 'README 还是 docs/？', severity: 'low',
  })
  assert.equal(nonBlocking.status, 'recorded')
  assert.equal(nonBlocking.blocking, false, 'blocking defaults to false: the branch keeps working')
  assert.ok(nonBlocking.message.includes('继续'))

  // Not a branch -> refuse, instead of storing a question the hub would never see.
  assert.equal((await raiseQuestion(store, 'hub-q', { title: 'x', question: 'y' })).status, 'error')

  assert.equal(openQuestionsOfDispatch(store, 'dsp-q1').length, 1)
  assert.equal(openQuestionsOfGroup(store, 'grp-q').length, 2)
  const hubRows = openQuestionsForHub(store, WS, 'hub-q')
  assert.equal(hubRows.length, 2, 'the hub sees every branch question of its workspace')

  const block = renderQuestionsBlock(openQuestionsOfGroup(store, 'grp-q'))
  assert.ok(block.includes('[阻塞]') && block.includes('[非阻塞]'))
  assert.ok(block.includes('memory_questions'), 'the relay tells the hub how to aggregate')
  const listing = renderQuestionList(hubRows)
  assert.ok(listing.includes('改构建') && listing.includes('默认备选'), 'the hub listing names source, progress and fallback')

  // The ONE group relay carries the merged block, not one relay per branch.
  const relay = groupRelayText(store, 'grp-q', new Map())
  assert.ok(relay.includes('[supermemory-questions]'), 'the group relay carries the question block')
  assert.ok(relay.includes('构建目标不明确') && relay.includes('文档放哪'))

  // Resolve closes only the ids it is given and keeps the user's answer.
  const resolved = await resolveQuestions(store, [blocking.questionId, 'q-foreign'], '保留，先别删')
  assert.equal(resolved, 1)
  assert.equal(openQuestionsOfDispatch(store, 'dsp-q1').length, 0)
  assert.equal(store.questions.get(blocking.questionId).answer, '保留，先别删')
  ok('R20-2 分支问题：结构化上交 / 派发归属 / 中枢汇总可见 / 组 relay 合并 / resolve 记录答复')
}

// ---- R19 协同②③: panel projection of hub → branches ----
// The panel service must expose the association (name/state/set/share count)
// and filter foreign workspaces; a branch card in the topic view carries how
// many hubs dispatched into it.
{
  const nodePath2 = await import('node:path')
  const WS = nodePath2.resolve('ws-comm')
  const now2 = Date.now()
  const member = (sessionId, title, kind = 'fork') => ({
    sessionId, kind, title, summary: '', status: 'idle', modelOverridden: false, lastActiveAt: now2,
  })
  const fork = (sessionId, title) => member(sessionId, title, 'fork')
  const store = {
    topicsets: table([
      ['ts-comm', {
        workspaceKey: WS, title: '协作', summary: '', keywords: ['协作'], status: 'active',
        // R19 fix: a FRESH dispatch records kind 'root' (dispatch.ts), so the
        // shared count must not depend on the raw member kind.
        members: [fork('branch-a', '修构建'), fork('branch-b', '写文档'), member('branch-fresh', '新派发分支', 'root')],
        createdAt: now2, updatedAt: now2, lastActiveAt: now2,
      }],
      ['ts-foreign', {
        workspaceKey: nodePath2.resolve('ws-foreign'), title: '别处', summary: '', keywords: [], status: 'active',
        members: [fork('branch-z', '外部')], createdAt: now2, updatedAt: now2, lastActiveAt: now2,
      }],
    ]),
    memories: table(), episodes: table(), requirements: table(), filemap: table(),
    toolMemory: table(), signals: table(), outbox: table(), routing: table(), hotcache: table(), questions: table(),
    dispatches: table([
      ['d1', { topicSetId: 'ts-comm', branchSessionId: 'branch-a', task: '修构建', hubSessionId: 'hub-1', startSeq: 0, status: 'delivered', createdAt: now2 - 4000, updatedAt: now2 - 3000 }],
      ['d2', { topicSetId: 'ts-comm', branchSessionId: 'branch-a', task: '继续修', hubSessionId: 'hub-2', startSeq: 0, status: 'dispatched', createdAt: now2 - 2000, updatedAt: now2 - 1000 }],
      ['d3', { topicSetId: 'ts-foreign', branchSessionId: 'branch-z', task: '外部', hubSessionId: 'hub-9', startSeq: 0, status: 'delivered', createdAt: now2 - 5000, updatedAt: now2 - 5000 }],
      ['d4', { topicSetId: 'ts-comm', branchSessionId: 'branch-fresh', task: '新任务', hubSessionId: 'hub-3', startSeq: 0, status: 'delivered', createdAt: now2 - 3000, updatedAt: now2 - 2500 }],
      ['d5', { topicSetId: 'ts-comm', branchSessionId: 'branch-fresh', task: '接力', hubSessionId: 'hub-4', startSeq: 0, status: 'delivered', createdAt: now2 - 2400, updatedAt: now2 - 2000 }],
    ]),
  }
  const service = new SupermemoryPanelService(store, undefined)
  const rows = service.listHubBranches(WS, 'hub-2')
  assert.equal(rows.length, 1, 'the panel returns exactly the hub\'s branches')
  assert.equal(rows[0].branchSessionId, 'branch-a')
  assert.equal(rows[0].shared, true, 'a branch shared by two hubs is marked shared')
  assert.equal(rows[0].hubs.length, 2)
  assert.equal(rows[0].status, 'working', 'the open dispatch keeps the branch working')
  assert.equal(rows[0].topicSetTitle, '协作')
  assert.equal(service.listHubBranches(WS, '').length, 0, 'no hub id -> no rows')
  // workspace guard: a hub id from a foreign workspace's dispatch is filtered.
  assert.equal(service.listHubBranches(WS, 'hub-9').length, 0, 'foreign workspace rows are filtered out')

  const view = service.listTopicSets(WS)[0]
  const sharedBranch = view.branches.find((b) => b.sessionId === 'branch-a')
  assert.equal(sharedBranch.hubs, 2, 'the topic-set card says how many hubs share the branch')
  const ownBranch = view.branches.find((b) => b.sessionId === 'branch-b')
  assert.equal(ownBranch.hubs, undefined, 'a branch with no dispatch has no share count')
  assert.equal(ownBranch.topicSetId, 'ts-comm', 'a branch row carries its owning set id')
  assert.equal(ownBranch.topicSetTitle, '协作', 'a branch row carries its owning set title')
  // R19 fix: a fresh dispatch is a kind-root member but still a branch, and its
  // shared count must render exactly like a fork member's.
  const freshBranch = view.branches.find((b) => b.sessionId === 'branch-fresh')
  assert.equal(freshBranch.kind, 'fork', 'a plugin-minted branch is labelled as a branch')
  assert.equal(freshBranch.hubs, 2, 'a kind-root dispatched branch reports its two hubs')
  assert.equal(freshBranch.topicSetTitle, '协作', 'the fresh branch still names its owning set')
  ok('R19-协同2/3 面板投影：中枢分支列表 + 共享计数 + 所属话题集 + 工作区过滤')
}

// ---- R30 需求③④⑥: 中枢管理视图 / 分支标题+标签 / 派发脚本带中枢会话 id ----
// DSH sessions carry a native TITLE but no tags (verified in dsh-session-title),
// so the branch's 标题/标签 live on the dispatch record and are projected by
// hub-branches.ts into the hub card, the panel rows and the web console.
{
  const nodePath3 = await import('node:path')
  const WS3 = nodePath3.resolve('ws-r30b')
  const now3 = Date.now()
  const { branchTitleFor, branchTagsFor, roundTokensOf, latestBranchMeta } = await import('../src/branch-meta.ts')
  assert.equal(branchTitleFor('## 【R30-B：中枢-分支协同】\n第二行'), '中枢-分支协同', '标题取任务首行（去标记/去轮次前缀）')
  // R59 Phase 1b: ONE budget for every copy — 80 UTF-8 bytes, not 60 chars.
  const longBranch = branchTitleFor('任'.repeat(80))
  assert.ok(Buffer.byteLength(longBranch, 'utf8') <= 80, '标题 80 UTF-8 字节预算')
  assert.ok(longBranch.endsWith('…'), '截断以 … 标记')
  assert.equal(longBranch.includes('\uFFFD'), false, '不劈多字节字符')
  assert.deepEqual(roundTokensOf('【R30-B：…】与 R30 相关'), ['R30-B', 'R30'], '轮次令牌含裸轮次')
  assert.deepEqual(
    branchTagsFor({ topicTags: ['supermemory'], task: '【R30-B：…】', kind: 'verify', capability: 'full' }),
    ['supermemory', 'R30-B', 'R30', '验证', 'full'],
    '标签 = 话题集标签 + 轮次 + 任务性质 + 能力档位',
  )
  const metaStore = fakeStore({ dispatches: [
    ['d-old', { topicSetId: 'ts', branchSessionId: 'b-1', task: '老', hubSessionId: 'hub', startSeq: 0, status: 'delivered', title: '老标题', tags: ['旧'], createdAt: now3 - 5000, updatedAt: now3 - 4000 }],
    ['d-new', { topicSetId: 'ts', branchSessionId: 'b-1', task: '【R30-B：新】', hubSessionId: 'hub', startSeq: 0, status: 'dispatched', title: '【R30-B：新】', tags: ['R30-B'], createdAt: now3 - 1000, updatedAt: now3 }],
  ] })
  assert.deepEqual(latestBranchMeta(metaStore).get('b-1'), { title: '【R30-B：新】', tags: ['R30-B'] }, '最新派发行持有该映射')
  ok('R30-B1 分支标题/标签：推导规则 + latestBranchMeta 投影')
}

{
  // 需求③: the hub's management view — every topic set (archived included) and
  // every branch across sets, plus the branch row's explicit title/tags.
  const nodePath4 = await import('node:path')
  const WS4 = nodePath4.resolve('ws-r30b-panel')
  const now4 = Date.now()
  const m = (sessionId, kind = 'fork') => ({ sessionId, kind, title: sessionId, summary: '', status: 'idle', modelOverridden: false, lastActiveAt: now4 })
  const store = {
    topicsets: table([
      ['ts-live', { workspaceKey: WS4, title: '活跃集', summary: '', keywords: ['a'], status: 'active', members: [m('branch-1'), m('hub-root', 'root')], createdAt: now4, updatedAt: now4, lastActiveAt: now4 - 500 }],
      ['ts-old', { workspaceKey: WS4, title: '归档集', summary: '', keywords: ['b'], status: 'archived', members: [m('branch-2')], createdAt: now4, updatedAt: now4, lastActiveAt: now4 - 9000 }],
    ]),
    memories: table(), episodes: table(), requirements: table(), filemap: table(),
    toolMemory: table(), signals: table(), outbox: table(), routing: table(), hotcache: table(), questions: table(),
    dispatches: table([
      ['d-1', { topicSetId: 'ts-live', branchSessionId: 'branch-1', task: '【R30-B：任务一】', hubSessionId: 'hub-1', startSeq: 0, status: 'dispatched', title: '【R30-B：任务一】', tags: ['R30-B', 'full'], createdAt: now4 - 3000, updatedAt: now4 - 2000 }],
      ['d-2', { topicSetId: 'ts-old', branchSessionId: 'branch-2', task: '旧任务', hubSessionId: 'hub-1', startSeq: 0, status: 'delivered', title: '旧任务', tags: [], createdAt: now4 - 8000, updatedAt: now4 - 7000 }],
    ]),
  }
  const service = new SupermemoryPanelService(store, undefined)
  const allSets = service.listAllTopicSets(WS4)
  assert.equal(allSets.length, 2, '全部话题集含归档')
  assert.equal(allSets[0].id, 'ts-live', '活跃集在前')
  assert.equal(allSets[1].status, 'archived', '归档集带状态')
  const row = allSets[0].branches.find((b) => b.sessionId === 'branch-1')
  assert.equal(row.title, '【R30-B：任务一】', '面板分支行显示显式标题')
  assert.deepEqual(row.tags, ['R30-B', 'full'], '面板分支行带标签')
  assert.equal(service.listTopicSets(WS4).length, 1, '话题集页签保持只看活跃')
  assert.equal(service.listAllBranches(WS4).length, 2, '全部分支跨话题集')
  assert.equal(service.listAllBranches(WS4, 'ts-live').length, 1, '按话题集筛选')
  ok('R30-B2 面板：listAllTopicSets/listAllBranches + 分支行标题/标签')
}

{
  // 需求⑤.2 + ⑥.1: the hub card carries the matched set's branches; the
  // dispatch script names the hub session the relay returns to.
  const { renderHubBranchesCard, listHubBranches } = await import('../src/hub-branches.ts')
  const now5 = Date.now()
  const store = fakeStore({
    topicsets: [['ts-1', { workspaceKey: 'ws', title: '话题集甲', summary: '', keywords: ['supermemory'], status: 'active', members: [{ sessionId: 'b-1', kind: 'fork', title: '成员名', summary: '', status: 'idle', lastActiveAt: now5 - 1000 }], createdAt: now5, updatedAt: now5, lastActiveAt: now5 }]],
    dispatches: [['d-1', { topicSetId: 'ts-1', branchSessionId: 'b-1', task: '【R30-A：记忆版本控制】全文……', hubSessionId: 'hub-1', startSeq: 0, status: 'dispatched', title: '【R30-A：记忆版本控制】', tags: ['supermemory', 'R30-A', 'full'], createdAt: now5 - 9000, updatedAt: now5 - 8000 }]],
  })
  const rows = listHubBranches(store, 'hub-1')
  assert.equal(rows[0].title, '【R30-A：记忆版本控制】', '显式标题优先于成员标题')
  assert.deepEqual(rows[0].tags, ['supermemory', 'R30-A', 'full'])
  const card = renderHubBranchesCard(rows, { now: now5, topicSets: [{ title: '话题集甲', rows }] })
  assert.match(card, /标签 supermemory \/ R30-A \/ full/, '中枢卡显示标签')
  assert.match(card, /话题集「话题集甲」的分支（按话题集检索，可继续\/复用）：/, '命中话题集的分支随卡带出')
  assert.equal(renderHubBranchesCard([], { now: now5 }), '', '无分支无话题集段 → 空卡（行为不回退）')
  // Pre-R30 rows keep the legacy card shape (no tag segment).
  const legacy = renderHubBranchesCard([{ ...rows[0], tags: [] }], { now: now5 })
  assert.ok(!legacy.includes('标签'), '无标签时不出现标签段（向后兼容）')

  const script = buildDispatchScript({ task: '修构建', capabilities: 'full', topicTitle: '发布', branchSessionId: 'branch-9', dispatchId: 'dsp-9', hubSessionId: 'session-abc' })
  assert.ok(script.includes('中枢会话：session-abc'), '派发首条消息点名中枢会话（⑥）')
  assert.ok(script.includes('relay 回送目标'), '并说明 relay 回送目标就是它')
  const dry = buildDispatchScript({ task: '审阅', capabilities: 'read', topicTitle: 'x' })
  assert.ok(!dry.includes('中枢会话：'), 'dry-run 不带任何 id（R18 契约保持）')
  ok('R30-B3 注入卡带出命中话题集分支 + 派发脚本带中枢会话 id')
}

{
  // 需求③.1 防回归：新建中枢会话不绑定任何话题集（R29 的行为，R30 复核锁定）。
  const nodePath5 = await import('node:path')
  const WS5 = nodePath5.resolve('ws-r30b-hub')
  const now6 = Date.now()
  const store = fakeStore({
    topicsets: [['ts-1', { workspaceKey: WS5, title: '甲', summary: '', keywords: [], status: 'active', members: [], createdAt: now6, updatedAt: now6, lastActiveAt: now6 }]],
  })
  const created = []
  const agentsService = {
    create: async (options) => {
      created.push(options)
      return { agent: { followup: () => {} }, dispose: async () => {} }
    },
  }
  // R62: no bare hub — the deployment default fills the route.
  const services = { typert: { register: () => () => {} }, agentDefaultModel: { currentSelection: () => ({ provider: 'host', model: 'host-default' }) } }
  const fakeCtx = {
    agents: agentsService,
    provide: (k, v) => { services[k] = v },
    get: (n) => (n === 'typert' ? services.typert : services[n]),
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  }
  attachPanel(fakeCtx, store)
  const service = services.supermemoryPanel
  const result = await service.createHubSession(WS5, {}, '')
  assert.equal(result.status, 'ok', result.message)
  assert.equal(created.length, 1, 'exactly one host session is created')
  assert.equal(created[0].meta.cwd, WS5, 'the session carries the workspace')
  assert.equal(store.topicsets.get('ts-1').members.length, 0, 'createHubSession adds NO topic-set member（③.1）')
  assert.deepEqual(service.sessionBadge(result.id), { kind: 'hub' }, 'the new hub is badged as a plain hub')
  ok('R30-B4 新中枢会话不绑定话题集（③.1 防回归）')
}

// ---- R19 协同①: a parallel group claims distinct branches and never aborts ----
// This drives the REAL runDispatch group loop with a stubbed agent registry. The
// branch wake itself fails in a host-free process (no @deepseek-ai/dsh-llm), so
// every member ends failed — precisely the case that used to abort the loop and
// lose the remaining tasks. The assertions are about allocation and accounting,
// not about a successful turn.
{
  const { runDispatch } = await import('../src/dispatch.ts')
  const cwd = process.cwd()
  const member = (sessionId, title) => ({
    sessionId, kind: 'fork', title, summary: '', status: 'idle', modelOverridden: false, lastActiveAt: Date.now(),
  })
  const store = {
    topicsets: table([['ts-parallel', {
      workspaceKey: cwd, title: '并行协作', summary: '', keywords: ['构建'], status: 'active',
      members: [member('branch-existing', '修构建')],
      createdAt: Date.now(), updatedAt: Date.now(), lastActiveAt: Date.now(),
    }]]),
    dispatches: table(), episodes: table(), outbox: table(), routing: table(),
  }
  const created = []
  const existingAgent = { id: 'branch-existing', followup: () => {}, session: { header: { cwd } } }
  const ctx = {
    agents: {
      get: (id) => (id === 'branch-existing' ? existingAgent : undefined),
      create: async (options) => {
        created.push(options.sessionId)
        return { agent: { id: options.sessionId, followup: () => {}, session: { header: { cwd } } }, dispose: async () => {} }
      },
      resume: async () => { throw new Error('resume not available in the host-free gate') },
      turnBoundaryOf: () => ({ openTurnStartSeq: 0, lastTurn: 1 }),
    },
    // R62: the deployment default names every fresh branch in this fixture.
    agentDefaultModel: { currentSelection: () => ({ provider: 'host', model: 'host-default' }) },
    get: (name) => (name === 'agentDefaultModel' ? ctx.agentDefaultModel : undefined),
    sessions: { get: () => ({ seq: 0, append: () => {} }) },
  }
  const result = await runDispatch(
    { ctx, store, logger },
    { topicSetId: 'ts-parallel', tasks: ['修构建 甲', '修构建 乙', '修构建 丙'] },
    { agent: { id: 'hub-parallel', session: { header: { cwd } } } },
  )
  const branches = (result.branches ?? []).map((row) => row.branchSessionId)
  assert.equal(result.groupId?.startsWith('grp-'), true, 'the group id is minted')
  assert.equal(branches.length, 3, 'every task gets a receipt row (no task is dropped)')
  assert.equal(new Set(branches).size, 3, 'each task owns a DISTINCT branch (no task merge)')
  assert.equal(branches[0], 'branch-existing', 'the first task reuses the matching idle branch')
  assert.equal(created.length, 2, 'the remaining tasks create fresh branches instead of queueing into one')
  assert.equal(store.dispatches.size, 3, 'one dispatch row per task')
  const grouped = [...store.dispatches.entries()].filter(([, row]) => row.groupId === result.groupId)
  assert.equal(grouped.length, 3, 'all three rows share the group id')
  assert.ok(grouped.every(([, row]) => row.groupId === result.groupId))
  assert.equal(grouped.every(([, row]) => row.status === 'failed'), true,
    'a wake failure is recorded per member (the group can still complete and annotate it)')
  assert.equal(result.status, 'error', 'no task was dispatched, so the receipt is an error')
  ok('R19-协同1 并行组：独占分支 + 复用空闲分支 + 失败仍逐任务落账（不中止、不丢任务）')
}

// ---- R19 协同① fix: an INTERRUPTED member is terminal, so the group closes ----
// Before the fix, groupComplete() only accepted delivered/failed: one branch that
// was stopped/timed out stayed "open" forever, and because group members never
// relay individually the hub received NOTHING for the whole group.
{
  const { groupComplete, groupRelayText } = await import('../src/group.ts')
  const { settleInterruptedDispatches } = await import('../src/observe.ts')
  const now3 = Date.now()
  const row = (id, groupId, status, extra = {}) => [id, {
    topicSetId: 'ts-int', groupId, branchSessionId: id, task: '任务-' + id, hubSessionId: 'hub-int',
    startSeq: 0, status, createdAt: now3 - 5000, updatedAt: now3 - 5000, ...extra,
  }]
  const store = {
    dispatches: table([row('d1', 'grp-i', 'delivered', { turnEndReason: 'completed' }), row('d2', 'grp-i', 'dispatched')]),
    outbox: table(), episodes: table(),
  }
  assert.equal(groupComplete(store, 'grp-i'), false, 'an open member keeps the group open')
  store.dispatches.update('d2', (r) => ({ ...r, status: 'interrupted', turnEndReason: 'silent' }))
  assert.equal(groupComplete(store, 'grp-i'), true, 'interrupted is a terminal member state (R19 fix)')
  const relayText = groupRelayText(store, 'grp-i', new Map())
  assert.match(relayText, /中断终态/, 'the relay labels an interruption as such')
  assert.match(relayText, /1 成功 \/ 0 失败 \/ 1 中断/, 'the summary counts interruptions separately')

  // End-to-end: the interrupt sweep must both mark the member and enqueue the
  // ONE group relay immediately (the message send itself may fail host-free; the
  // outbox payload is the durable proof the relay was assembled and queued).
  const store2 = {
    dispatches: table([row('d1', 'grp-i', 'delivered', { turnEndReason: 'completed' }), row('d2', 'grp-i', 'dispatched')]),
    outbox: table(), episodes: table(),
  }
  const deps = {
    ctx: { agents: { get: () => ({ followup: () => {} }) } },
    store: store2,
    config: { enabled: true, maxTokensPolicy: 'deliver-partial', interruptAfterMs: 1000 },
    logger,
  }
  const settled = await settleInterruptedDispatches(deps, { timeoutMs: 1000, now: now3 })
  assert.deepEqual(settled, ['d2'], 'only the open member is interrupted')
  assert.equal(store2.dispatches.get('d2').status, 'interrupted')
  const groupRow = [...store2.outbox.entries()].find(([, item]) => item.groupId === 'grp-i')
  assert.ok(groupRow, 'the group relay is enqueued right after the interrupt sweep')
  assert.match(groupRow[1].payload, /\[supermemory-group-relay grp-i\]/)
  assert.match(groupRow[1].payload, /中断终态/, 'the queued group relay carries the interruption annotation')
  // R33 需求⑦: the group card's SOURCE is the first member BRANCH; the group id
  // is its own field — the pre-R33 code put the groupId into fromSessionId.
  assert.equal(groupRow[1].fromSessionId, 'd1', 'a group relay names the first member branch as its source')
  assert.equal(groupRow[1].groupId, 'grp-i', 'the group id stays in the group field')
  assert.equal(groupRow[1].fromKind, 'group')
  assert.equal(groupRow[1].fromTitle, '并行组', 'a group without a set/title keeps the explicit group label')
  assert.equal(groupRow[1].task, '任务-d1', 'the group card carries the first member task')
  ok('R19-协同1c 组回送卡：来源=首个成员分支、groupId 单列、任务/能力随行')
  ok('R19-协同1b 中断成员：interrupted 纳入组终态，整组汇总立即收敛且中断单独标注')
}

// ---- R33 需求⑦: flushObserve reconstructs a pre-R33 pending outbox row ----
// A row written by an older round carries only dispatchId/payload; the flush
// pass must resolve the source branch, its live/durable title, the task, the
// topic set and the capability, SEND them on the source marker, and persist
// them so the next restart needs no reconstruction.
{
  const { flushObserve } = await import('../src/observe.ts')
  const stamp = Date.now()
  const store = fakeStore({
    topicsets: [['ts-f', {
      workspaceKey: 'ws', title: '字段话题', summary: '', keywords: [], status: 'active',
      members: [{ sessionId: 'branch-f', kind: 'root', title: '分支F', summary: '', status: 'idle', lastActiveAt: stamp }],
      createdAt: stamp, updatedAt: stamp, lastActiveAt: stamp,
    }]],
    dispatches: [['dsp-f', {
      topicSetId: 'ts-f', branchSessionId: 'branch-f', task: '补字段', hubSessionId: 'hub-f',
      startSeq: 0, status: 'delivered', capability: 'full', title: '', tags: [], createdAt: stamp, updatedAt: stamp,
    }]],
    outbox: [['dlv-dsp-f', { kind: 'single', dispatchId: 'dsp-f', status: 'pending', enqueuedAt: stamp, payload: '回送正文' }]],
  })
  const seen = []
  const ctx = { agents: { get: () => ({ followup: (message) => { seen.push(message) } }) } }
  await flushObserve({
    ctx, store,
    config: { enabled: true, maxTokensPolicy: 'deliver-partial' },
    logger,
    createMessage: (input) => input,
  })
  assert.equal(seen.length, 1, 'the pending row is delivered when the hub is live again')
  const source = seen[0].source
  assert.equal(source.fromSessionId, 'branch-f', 'the source session is the branch, not a group id')
  assert.equal(source.fromTitle, '分支F', 'flushObserve resolves the missing source title')
  assert.equal(source.task, '补字段', 'the flush card carries the task')
  assert.equal(source.topicSetTitle, '字段话题', 'the flush card carries the topic set')
  assert.equal(source.capability, 'full', 'the flush card carries the capability')
  assert.equal(source.fromKind, 'branch')
  const row = store.outbox.get('dlv-dsp-f')
  assert.equal(row.status, 'relayed')
  assert.equal(row.fromSessionId, 'branch-f')
  assert.equal(row.fromTitle, '分支F')
  assert.equal(row.task, '补字段')
  assert.equal(row.topicSetTitle, '字段话题')
  assert.equal(row.capability, 'full', 'the resolved fields are persisted with the relayed status')
  ok('R33-7 flushObserve：来源=真实分支、fromTitle/任务/话题集/能力补齐并固化')
}


// ---- R21: the relay must deliver the branch's WHOLE answer ----
// Regression (2026-11-18): the relay body used to be built from the episode's
// 400-char `summary`, so the hub silently lost most of every branch result.
{
  const { episodeResult, clipRelayResult, RELAY_RESULT_MAX_CHARS } = await import('../src/relay-text.ts')
  const { groupEpisodeSummaries, groupRelayText } = await import('../src/group.ts')

  // the full answer wins; the short summary is a fallback, never the source
  assert.equal(episodeResult({ result: '完整答案', summary: '短梗概' }), '完整答案')
  assert.equal(episodeResult({ result: '', summary: '旧记录的短梗概' }), '旧记录的短梗概', 'episodes written before result fall back to summary')
  assert.equal(episodeResult(undefined), '')
  ok('R21-1 episodeResult：relay 取完整 result，旧记录回退 summary')

  // a normal-length answer passes through untouched: the 400-char clip is gone
  const long = '重'.repeat(5000)
  assert.equal(clipRelayResult(long, 'br-1'), long, 'a 5000-char answer is delivered whole')
  assert.equal(clipRelayResult('短', 'br-1'), '短')
  // only a runaway turn is clipped, and the marker says so instead of cutting silently
  const clipped = clipRelayResult('x'.repeat(RELAY_RESULT_MAX_CHARS + 10), 'br-9')
  assert.ok(clipped.includes('已截断') && clipped.includes('br-9'), 'an oversized answer is clipped with an explicit marker')
  ok('R21-2 clipRelayResult：正常长度原样送达，超长才截断且明确标注')

  // the group relay carries the full result of every delivered member
  const stamp = Date.now()
  const store = fakeStore({
    dispatches: [
      ['d-r', { topicSetId: 'ts-r', branchSessionId: 'br-r', task: '修复 relay 截断', hubSessionId: 'hub-1', startSeq: 0, status: 'delivered', groupId: 'grp-r', createdAt: stamp, updatedAt: stamp }],
    ],
    episodes: [
      ['epi-r', { topicSetId: 'ts-r', branchSessionId: 'br-r', timeStart: stamp, timeEnd: stamp, summary: '只有前 400 字的梗概', result: '分支的完整最终答案：' + '细节'.repeat(300), decisions: [], files: [], nextSteps: [], reqIds: [], sourceSessionId: 'br-r', sourceSeqStart: 0, sourceSeqEnd: 1 }],
    ],
  })
  const results = groupEpisodeSummaries(store, 'grp-r')
  assert.equal(results.get('br-r'), store.episodes.get('epi-r').result, 'the group relay reads the full result, not the 400-char summary')
  assert.ok(results.get('br-r').length > 400, 'a long answer survives the group path')
  const relay = groupRelayText(store, 'grp-r', results)
  assert.ok(relay.includes('分支的完整最终答案'), 'the group relay text carries the full answer')
  assert.ok(!relay.includes('只有前 400 字的梗概'), 'the short summary is not what the hub receives')
  ok('R21-3 组 relay：送达完整 result 而非 400 字梗概')
}

// ---- R22/R50 能力（capability）：统一记录（知识面 + 执行面） ----
// 一个记录两个投影：SKILL.md（知识面）+ sm_cap_<name>（执行面，固定入口，
// 默认预演、写操作 confirm=true）。
{
  assert.equal(isValidCapabilityName('git-sync-supermemory'), true)
  assert.equal(isValidCapabilityName('bad name'), false)
  assert.equal(isValidCapabilityName(''), false)
  assert.equal(isValidCapabilityName('-lead'), false)
  assert.equal(capabilityToolName('git-sync-supermemory'), 'sm_cap_git_sync_supermemory')
  const built = buildCapabilityRecord({
    name: 'git-sync-supermemory',
    title: 'git 同步/提交/推送（SuperMemory 仓库）',
    description: '本仓库 git 同步/提交/推送的固化流程：先判断工作区，再走入口命令。',
    entry: 'pnpm git:sync',
    doc: 'docs/git-sync.md',
    scope: 'G:\\09 - dsh\\SuperMemory',
    runnable: true,
    dryRunArg: '--dry-run',
    writeConfirm: true,
    tags: ['git', '同步', '推送', '流程固化'],
  })
  assert.equal(built.status, 'ok')
  assert.equal(built.record.kind, 'capability')
  assert.equal(built.record.name, 'git-sync-supermemory', 'logical name, not the tool name')
  assert.equal(capabilityToolName(built.record.name), 'sm_cap_git_sync_supermemory')
  assert.equal(built.record.entry, 'pnpm git:sync')
  assert.equal(built.record.doc, 'docs/git-sync.md')
  assert.equal(built.record.scope, 'G:\\09 - dsh\\SuperMemory')
  assert.equal(built.record.runnable, true)
  assert.equal(built.record.dryRunArg, '--dry-run')
  assert.equal(built.record.writeConfirm, true)
  assert.deepEqual(built.record.tags, ['git', '同步', '推送', '流程固化'])
  assert.equal(built.record.entryVerified, true)
  // R50: no entry = knowledge-only capability (valid, not an error).
  const knowledge = buildCapabilityRecord({ name: 'notes', description: '仅知识' })
  assert.equal(knowledge.status, 'ok')
  assert.equal(knowledge.record.kind, 'knowledge')
  assert.equal(knowledge.record.entry, '')
  assert.equal(knowledge.record.runnable, false)
  assert.equal(buildCapabilityRecord({ name: 'x', description: '' }).status, 'error', 'description is required')
  assert.equal(buildCapabilityRecord({ name: 'bad name', description: 'd' }).status, 'error', 'the name must be a legal slug')
  ok('K1 能力数据模型：逻辑名/sm_cap_ 工具名/仅知识（无 entry）/非法名缺描述拒绝')
}

{
  const rec = buildCapabilityRecord({
    name: 'cap-echo', description: 'd', entry: 'echo capability-dry-run-marker', dryRunArg: '--dry-run',
  }).record
  const r = runCapability(rec, {})
  assert.equal(r.status, 'completed', 'echo must succeed: ' + r.summary)
  assert.equal(r.exitCode, 0)
  assert.equal(r.dryRun, true, 'a defined dryRunArg makes dry-run the default')
  assert.ok(r.stdout.includes('capability-dry-run-marker'), 'stdout is captured')
  assert.equal(r.command, 'echo capability-dry-run-marker --dry-run')
  assert.ok(r.durationMs >= 0)
  ok('K2 能力执行（dry-run 默认）：捕获 stdout/退出码/耗时，命令自动附加预演参数')
}

{
  const write = buildCapabilityRecord({
    name: 'gate-test', description: 'd', entry: 'echo gate-should-not-run', writeConfirm: true,
  }).record
  const blocked = runCapability(write, {})
  assert.equal(blocked.status, 'needs-confirm', 'a write capability without confirm must be refused')
  assert.equal(blocked.stdout, '', 'nothing may be executed')
  assert.equal(blocked.dryRun, false)
  const allowed = runCapability(write, { confirm: true })
  assert.equal(allowed.status, 'completed')
  assert.ok(allowed.stdout.includes('gate-should-not-run'), 'confirm=true really runs it')
  assert.equal(allowed.dryRun, false)
  const dry = runCapability({ ...write, dryRunArg: '--dry-run' }, {})
  assert.equal(dry.status, 'completed')
  assert.equal(dry.dryRun, true)
  assert.ok(dry.command.includes('--dry-run'), 'the dry-run arg is appended')
  const noDry = runCapability(write, { dryRun: true })
  assert.equal(noDry.status, 'failed')
  assert.ok(noDry.summary.includes('无法预演'))
  assert.equal(noDry.stdout, '', 'still nothing executed')
  const off = runCapability({ ...write, runnable: false }, { confirm: true })
  assert.equal(off.status, 'failed')
  assert.ok(off.summary.includes('未开放执行'))
  const knowledge = buildCapabilityRecord({ name: 'k', description: 'd' }).record
  assert.equal(runCapability(knowledge, { confirm: true }).status, 'failed')
  ok('K3 执行安全闸：写操作需 confirm、默认预演、无预演参数拒绝预演、未开放执行/仅知识拒绝')
}

{
  // 注册 → 持久化 → 重启重建拾取 → 同名更新（不重复建行）。
  const registered = []
  const store = fakeStore()
  const ctx = { tools: { register: () => () => {}, get: () => undefined } }
  const deps = {
    register: async (c, s, entry) => { registered.push(entry.record.name); return () => {} },
  }
  const seed = {
    name: 'git-sync-supermemory',
    title: 'git 同步/提交/推送（SuperMemory 仓库）',
    description: '本仓库 git 同步/提交/推送的固化流程。',
    entry: 'pnpm git:sync',
    doc: 'docs/git-sync.md',
    runnable: true,
    dryRunArg: '--dry-run',
    writeConfirm: true,
    tags: ['git', '同步'],
  }
  const first = await registerCapability(ctx, store, seed, undefined, deps)
  assert.equal(first.status, 'ok', 'register must succeed: ' + first.message)
  assert.equal(first.name, 'git-sync-supermemory')
  assert.equal(store.toolMemory.size, 1, 'the capability must be persisted')
  const [, row] = [...store.toolMemory.entries()][0]
  assert.equal(row.kind, 'capability', 'R50 row kind is capability')
  const rec = JSON.parse(row.entry)
  assert.equal(rec.schema, 'sm.capability/1')
  assert.equal(rec.entry, 'pnpm git:sync')
  assert.equal(rec.writeConfirm, true)
  assert.deepEqual(registered, ['git-sync-supermemory'], 'the live tool is registered once')
  const rebuilt = []
  const count = await rebuildCapabilities(ctx, store, { register: async (c, s, entry) => { rebuilt.push(entry.record.name); return () => {} } })
  assert.ok(count >= 1)
  assert.ok(rebuilt.includes('git-sync-supermemory'), 'rebuild picks up the capability')
  const sizeBefore = store.toolMemory.size
  const again = await registerCapability(ctx, store, { ...seed, description: '更新后的路由描述' }, undefined, deps)
  assert.equal(again.status, 'ok')
  assert.equal(store.toolMemory.size, sizeBefore, 're-registering the same name updates in place')
  const caps = capabilityRecordsOf(store)
  const own = caps.find((cap) => cap.spec.name === 'git-sync-supermemory')
  assert.ok(own, 'capabilityRecordsOf lists the capability')
  assert.equal(own.spec.entry, 'pnpm git:sync')
  assert.equal(own.spec.description, '更新后的路由描述')
  ok('K4 能力注册→持久化→重启重建拾取→同名原地更新→列表')
}

{
  // 面板 runTool：能力可跑且计数、needs-confirm 不计数、仅知识/历史序列不可一键执行。
  const capabilityEntry = (spec) => JSON.stringify({
    schema: 'sm.capability/1', kind: 'capability', title: '面板能力', runnable: true,
    steps: [], parameters: [], ...spec,
  })
  const store = fakeStore({ toolMemory: [['tm-cap', {
    kind: 'capability', workspaceKey: 'ws', title: '面板能力', tags: ['git'], trigger: 'capability/panel-cap',
    description: '面板执行冒烟', entry: capabilityEntry({ name: 'panel-cap', description: '面板执行冒烟', entry: 'echo panel-capability-ok', dryRunArg: '--dry-run' }), useCount: 0, status: 'active',
  }]] })
  const service = new SupermemoryPanelService(store, serviceCtx())
  const views = service.listTools()
  assert.equal(views[0].kind, 'capability', 'listTools exposes the capability kind')
  assert.equal(views[0].entry, 'echo panel-capability-ok')
  assert.equal(views[0].dryRunArg, '--dry-run')
  const r = await service.runTool('tm-cap')
  assert.equal(r.status, 'completed')
  assert.ok(r.stdout.includes('panel-capability-ok'))
  assert.equal(r.dryRun, true)
  assert.equal(JSON.parse(store.toolMemory.get('tm-cap').entry).runCount, 1, 'a real run bumps runCount')
  const wstore = fakeStore({ toolMemory: [['tm-w', {
    kind: 'capability', title: '写能力', tags: [], trigger: 'capability/panel-w', description: 'd',
    entry: capabilityEntry({ name: 'panel-w', description: 'd', entry: 'echo panel-w-ok', writeConfirm: true }), useCount: 0, status: 'active',
  }]] })
  const wservice = new SupermemoryPanelService(wstore, serviceCtx())
  const dryFirst = await wservice.runTool('tm-w')
  assert.equal(dryFirst.status, 'needs-confirm', 'writeConfirm without dryRunArg cannot be previewed; it asks for confirm')
  const blocked = await wservice.runTool('tm-w', { dryRun: false })
  assert.equal(blocked.status, 'needs-confirm')
  assert.equal(JSON.parse(wstore.toolMemory.get('tm-w').entry).runCount ?? 0, 0, 'needs-confirm does not count as use')
  const ran = await wservice.runTool('tm-w', { confirm: true })
  assert.equal(ran.status, 'completed')
  assert.equal(ran.dryRun, false, 'confirm=true really runs')
  assert.equal(JSON.parse(wstore.toolMemory.get('tm-w').entry).runCount, 1)
  const sstore = fakeStore({ toolMemory: [['tm-s', {
    kind: 'composite', title: '历史序列', tags: [], trigger: 'ws/ws/seq/a>b', description: 'd',
    entry: JSON.stringify({ name: 'sm_composite_s', steps: [{ tool: 'read', arguments: {} }], parameters: [] }), useCount: 0, status: 'active',
  }]] })
  const seqResult = await new SupermemoryPanelService(sstore, serviceCtx()).runTool('tm-s')
  assert.equal(seqResult.status, 'failed', 'a legacy sequence row is not one-click runnable')
  ok('K5 面板执行：能力可跑且计数、needs-confirm 不计数、历史序列/仅知识不可执行')
}


// ---- requirement E: interrupted dispatch preservation + resume ----
// 插件被中断/关闭时分支会话保留（不 kill/abort/delete），恢复后扫描台账列出
// 被中断任务，由用户决定续跑：优先续接被保留的分支会话，失败才带上下文重派发。
const { listInterruptedDispatches, renderInterruptedList, resumeDispatch, isCutOffDispatch } = await import('../src/resume.ts')
const { detachIdleBranches, releasableBranches, branchHandles } = await import('../src/dispatch.ts')

{
  // R1: dispose/清理路径不删除分支会话——空闲释放只摘除插件侧 handle，
  // 不调用宿主 dispose（停 loop/关闭写句柄/注销 agent），会话与台账原样保留。
  const store = fakeStore({
    topicsets: [['ts-r1', {
      workspaceKey: 'ws', title: 'TS-R1', summary: '', keywords: [], status: 'active',
      members: [{ sessionId: 'branch-r1', kind: 'root', title: '分支一', summary: '', status: 'idle', lastActiveAt: now - 7200000 }],
      createdAt: now, updatedAt: now, lastActiveAt: now,
    }]],
    dispatches: [['dsp-r1', { topicSetId: 'ts-r1', branchSessionId: 'branch-r1', task: '任务一', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', createdAt: now, updatedAt: now }]],
  })
  let disposeCalls = 0
  branchHandles.set('branch-r1', { agent: { id: 'branch-r1' }, dispose: async () => { disposeCalls += 1 } })
  const detached = detachIdleBranches(store, now, 1800000, logger)
  assert.deepEqual(detached, ['branch-r1'], 'an idle branch handle is released')
  assert.equal(disposeCalls, 0, 'idle release must NOT call the host dispose (branch session preserved)')
  assert.equal(branchHandles.has('branch-r1'), false, 'the plugin-side handle is gone')
  assert.equal(store.dispatches.get('dsp-r1').status, 'interrupted', 'the ledger row is untouched')
  assert.deepEqual(releasableBranches(store, now, 1800000), [], 'a detached handle is not releasable twice')
  ok('R1 保留分支会话：空闲释放只摘除 handle，绝不调用宿主 dispose')
}

{
  // R2: 重启扫描列出被中断且未终态完成的派发（含已完成部分），
  // 排除已交付 / 自主失败 / 在途 / 已被续跑接续的行；工作区过滤生效。
  const stale = now - 3600000
  const store = fakeStore({
    topicsets: [['ts-r2', {
      workspaceKey: 'ws', title: '话题甲', summary: '', keywords: [], status: 'active',
      members: [{ sessionId: 'b-a', kind: 'root', title: '分支甲', summary: '', status: 'idle', lastActiveAt: stale }],
      createdAt: stale, updatedAt: stale, lastActiveAt: stale,
    }]],
    dispatches: [
      ['dsp-r2a', { topicSetId: 'ts-r2', branchSessionId: 'b-a', task: '任务甲', hubSessionId: 'hub-1', startSeq: 0, status: 'interrupted', createdAt: stale, updatedAt: stale }],
      ['dsp-r2b', { topicSetId: 'ts-r2', branchSessionId: 'b-b', task: '任务乙', hubSessionId: 'hub-1', startSeq: 0, status: 'failed', turnEndReason: 'aborted', createdAt: stale, updatedAt: stale }],
      ['dsp-r2c', { topicSetId: 'ts-r2', branchSessionId: 'b-c', task: '任务丙', hubSessionId: 'hub-1', startSeq: 0, status: 'delivered', createdAt: stale, updatedAt: stale }],
      ['dsp-r2d', { topicSetId: 'ts-r2', branchSessionId: 'b-d', task: '任务丁', hubSessionId: 'hub-1', startSeq: 0, status: 'dispatched', lastActivityAt: now - 1000, createdAt: stale, updatedAt: stale }],
      ['dsp-r2e', { topicSetId: 'ts-r2', branchSessionId: 'b-e', task: '任务戊', hubSessionId: 'hub-1', startSeq: 0, status: 'interrupted', createdAt: stale, updatedAt: stale, resumedBy: 'dsp-r2f' }],
      ['dsp-r2f', { topicSetId: 'ts-r2', branchSessionId: 'b-e', task: '任务戊', hubSessionId: 'hub-1', startSeq: 0, status: 'dispatched', resumeOf: 'dsp-r2e', createdAt: stale, updatedAt: now - 1000 }],
      ['dsp-r2g', { topicSetId: 'ts-r2', branchSessionId: 'b-g', task: '任务己', hubSessionId: 'hub-1', startSeq: 0, status: 'failed', turnEndReason: 'max-tokens', createdAt: stale, updatedAt: stale }],
    ],
    outbox: [['dlv-dsp-r2a', {
      kind: 'single', dispatchId: 'dsp-r2a', status: 'relayed', enqueuedAt: stale,
      payload: '[supermemory-relay b-a]\n任务：任务甲\n结果：分支中断（插件重载/卸载导致分支中断）。\n已完成部分：做完了前半段\n以上为失败事实，未伪装成答案。',
    }]],
  })
  const views = listInterruptedDispatches(store, { now })
  assert.deepEqual(views.map((v) => v.dispatchId), ['dsp-r2a', 'dsp-r2b'],
    'interrupted + cut-off failed are listed; delivered / live / resumed-chain / honest-failure are not')
  assert.equal(views[0].partial, '做完了前半段', 'the partial summary is surfaced from the interrupt relay')
  assert.equal(views[0].topicSetTitle, '话题甲')
  assert.equal(views[0].branchTitle, '分支甲')
  assert.equal(isCutOffDispatch({ status: 'failed', turnEndReason: 'branch-died' }), true)
  assert.equal(isCutOffDispatch({ status: 'failed', turnEndReason: 'max-tokens' }), false)
  assert.deepEqual(listInterruptedDispatches(store, { now, workspaceKey: 'other-ws' }), [], 'workspace scope filters foreign sets')
  const text = renderInterruptedList(views, now)
  assert.ok(text.includes('dsp-r2a') && text.includes('memory_resume') && text.includes('1 小时前'), 'the rendered list names the id, the resume entry and the age')
  ok('R2 重启扫描：列出被中断且未终态完成的派发（含已完成部分，排除已续跑/已交付/在途/自主失败）')
}

{
  // R2b: 续跑完成（delivered）后原派发必须永久退出清单——旧逻辑只在续跑仍
  // 「在途」时排除，续跑一交付原派发就重新冒出来，导致 memory_resume 清单与
  // 每轮中断提醒反复列出已完成任务。另覆盖：只有后继写了 resumeOf 的历史单边
  // 关联、续跑链、以及续跑自身唤醒失败（resume-wake-failed）时保留原派发可重试。
  const store = fakeStore({
    dispatches: [
      ['dsp-x1', { branchSessionId: 'b-x1', task: '甲', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', createdAt: now, updatedAt: now, resumedBy: 'dsp-x2' }],
      ['dsp-x2', { branchSessionId: 'b-x1', task: '甲', hubSessionId: 'hub', startSeq: 0, status: 'delivered', resumeOf: 'dsp-x1', createdAt: now, updatedAt: now }],
      // Legacy one-sided link: only the successor carries resumeOf.
      ['dsp-x3', { branchSessionId: 'b-x3', task: '乙', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', createdAt: now, updatedAt: now }],
      ['dsp-x4', { branchSessionId: 'b-x3', task: '乙', hubSessionId: 'hub', startSeq: 0, status: 'delivered', resumeOf: 'dsp-x3', createdAt: now, updatedAt: now }],
      // Resume wake failed: the original is still the actionable row.
      ['dsp-x5', { branchSessionId: 'b-x5', task: '丙', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', createdAt: now, updatedAt: now, resumedBy: 'dsp-x6' }],
      ['dsp-x6', { branchSessionId: 'b-x5', task: '丙', hubSessionId: 'hub', startSeq: 0, status: 'failed', turnEndReason: 'resume-wake-failed', resumeOf: 'dsp-x5', createdAt: now, updatedAt: now }],
      // Chain: interrupted -> interrupted -> delivered: nothing should surface.
      ['dsp-x7', { branchSessionId: 'b-x7', task: '丁', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', createdAt: now, updatedAt: now, resumedBy: 'dsp-x8' }],
      ['dsp-x8', { branchSessionId: 'b-x7', task: '丁', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', resumeOf: 'dsp-x7', resumedBy: 'dsp-x9', createdAt: now, updatedAt: now }],
      ['dsp-x9', { branchSessionId: 'b-x7', task: '丁', hubSessionId: 'hub', startSeq: 0, status: 'delivered', resumeOf: 'dsp-x8', createdAt: now, updatedAt: now }],
    ],
  })
  const views = listInterruptedDispatches(store, { now })
  assert.deepEqual(views.map((view) => view.dispatchId), ['dsp-x5'],
    'a delivered successor permanently hides the original (forward/one-sided/chain links); a failed resume keeps it retryable')
  const deps = { ctx: {}, store, logger }
  const blocked = await resumeDispatch(deps, 'dsp-x1')
  assert.equal(blocked.status, 'error')
  assert.ok(blocked.message.includes('接替'), 'an already-completed successor rejects re-resuming the original')
  ok('R2b 续跑完成后原派发永久退出中断清单（含历史单边关联与续跑链）；续跑唤醒失败仍保留可重试，已接替的拒绝重复续跑')
}

{
  // R3: 续跑优先续接被保留的分支会话（live agent 直投，不 resume），
  // 台账双向关联 resumeOf/resumedBy，relay 目标为调用方 hub。
  const store = fakeStore({
    topicsets: [['ts-r3', {
      workspaceKey: 'ws', title: '话题甲', summary: '', keywords: [], status: 'active',
      members: [{ sessionId: 'branch-r3', kind: 'root', title: '分支甲', summary: '', status: 'idle', lastActiveAt: now }],
      createdAt: now, updatedAt: now, lastActiveAt: now,
    }]],
    dispatches: [['dsp-r3', { topicSetId: 'ts-r3', branchSessionId: 'branch-r3', task: '任务甲', hubSessionId: 'hub-1', startSeq: 5, status: 'interrupted', createdAt: now, updatedAt: now }]],
  })
  const follows = []
  const agent = { id: 'branch-r3', followup: (message) => { follows.push(message) } }
  const ctx = {
    agents: {
      get: (id) => (id === 'branch-r3' ? agent : undefined),
      resume: async () => { throw new Error('a live agent must not be resumed again') },
    },
    sessions: { get: () => ({ seq: 42 }) },
  }
  const r = await resumeDispatch({ ctx, store, logger }, 'dsp-r3', {
    exec: { agent: { id: 'hub-1', session: { header: { cwd: 'G:/ws' } } } },
    createMessage: (input) => input,
  })
  assert.equal(r.status, 'resumed')
  assert.equal(r.mode, 'continued', 'a live preserved branch is continued, not resumed')
  assert.equal(r.branchSessionId, 'branch-r3')
  assert.ok(r.newDispatchId)
  assert.equal(follows.length, 1)
  const row = store.dispatches.get(r.newDispatchId)
  assert.equal(row.resumeOf, 'dsp-r3', 'the continuation links back to the interrupted dispatch')
  assert.equal(row.status, 'dispatched')
  assert.equal(row.hubSessionId, 'hub-1', 'the relay goes to the calling hub')
  assert.equal(row.startSeq, 42)
  assert.equal(store.dispatches.get('dsp-r3').resumedBy, r.newDispatchId, 'the original links forward')
  const message = follows[0].content[0].text
  assert.ok(message.includes('[supermemory-resume dsp-r3]'))
  assert.ok(message.includes('原始任务：任务甲') && message.includes('已完成部分'), 'the wake message carries task + partial')
  // R25: the continuation input lands as a human-form user message (kind
  // 'user', no form) so the branch's session-list recency advances.
  assert.equal(follows[0].source.kind, 'user', 'the resume input lands as kind user')
  // R32 需求③: kind stays 'user' (recency) but the plugin's form marker turns
  // the branch-side message into the same collapsible card as a relay.
  assert.equal(follows[0].source.form, 'supermemory-dispatch', 'R32 card marker on the resume input')
  ok('R3 续跑：优先续接被保留的分支会话（live 直投），台账双向关联')
}

{
  // R4: 分支 agent 已不在注册表（重启/重载杀死）时，经 agents.resume 重连持久
  // 会话后续投；句柄重新登记到 branchHandles。
  const store = fakeStore({
    topicsets: [['ts-r4', {
      workspaceKey: 'ws', title: '话题甲', summary: '', keywords: [], status: 'active',
      members: [{ sessionId: 'branch-r4', kind: 'root', title: '分支甲', summary: '', status: 'idle', lastActiveAt: now }],
      createdAt: now, updatedAt: now, lastActiveAt: now,
    }]],
    dispatches: [['dsp-r4', { topicSetId: 'ts-r4', branchSessionId: 'branch-r4', task: '任务甲', hubSessionId: 'hub-1', startSeq: 5, status: 'interrupted', createdAt: now, updatedAt: now }]],
  })
  const follows = []
  const agent = { id: 'branch-r4', followup: (message) => { follows.push(message) } }
  let resumeCalls = 0
  const ctx = {
    agents: {
      get: () => undefined,
      resume: async (options) => {
        resumeCalls += 1
        assert.equal(options.resumeSessionId, 'branch-r4', 'the preserved session id is resumed')
        return { agent, dispose: async () => {} }
      },
    },
    sessions: { get: () => ({ seq: 7 }) },
  }
  const r = await resumeDispatch({ ctx, store, logger }, 'dsp-r4', {
    exec: { agent: { id: 'hub-1', session: { header: { cwd: 'G:/ws' } } } },
    createMessage: (input) => input,
  })
  assert.equal(r.status, 'resumed')
  assert.equal(r.mode, 'continued')
  assert.equal(resumeCalls, 1, 'a dead-but-persisted branch is reconnected through agents.resume')
  assert.equal(follows.length, 1)
  assert.equal(branchHandles.has('branch-r4'), true, 'the reconnected handle is registered again')
  branchHandles.delete('branch-r4')
  ok('R4 续跑：分支已死但会话保留 → agents.resume 重连后续投')
}

{
  // R5: 会话彻底无法恢复时，带「原始任务 + 已完成部分」上下文重派发到新分支，
  // 台账关联原 dispatchId；重派发失败如实报错。
  const store = fakeStore({
    dispatches: [['dsp-r5', { topicSetId: 'ts-r5', branchSessionId: 'b-r5', task: '任务戊', hubSessionId: 'hub-1', startSeq: 5, status: 'interrupted', createdAt: now, updatedAt: now }]],
  })
  const ctx = {
    agents: { get: () => undefined, resume: async () => { throw new Error('session log gone') } },
    sessions: { get: () => ({ seq: 0 }) },
  }
  let seen = null
  const r = await resumeDispatch({ ctx, store, logger }, 'dsp-r5', {
    exec: { agent: { id: 'hub-1', session: { header: { cwd: 'G:/ws' } } } },
    redispatch: async (task) => { seen = task; return { status: 'dispatched', dispatchId: 'dsp-r5-new', branchSessionId: 'branch-r5-new' } },
  })
  assert.equal(r.status, 'resumed')
  assert.equal(r.mode, 'redispatched')
  assert.equal(r.newDispatchId, 'dsp-r5-new')
  assert.equal(r.branchSessionId, 'branch-r5-new')
  assert.ok(seen.includes('任务戊') && seen.includes('【续跑上下文】') && seen.includes('dsp-r5'),
    'the re-dispatch carries the original task + continuation context')
  assert.equal(store.dispatches.get('dsp-r5').resumedBy, 'dsp-r5-new', 'the original links to the re-dispatch')
  const failed = await resumeDispatch({ ctx, store, logger }, 'dsp-r5', {
    redispatch: async () => ({ status: 'error', message: '分支获取失败' }),
  })
  assert.equal(failed.status, 'error', 'a failed re-dispatch is reported, never disguised')
  ok('R5 续跑：会话无法恢复 → 带上下文重派发新分支并关联原 dispatchId；失败如实报错')
}

{
  // R6: 守卫——已交付 / 仍在进行中 / 不存在 / 已有续跑在进行 都不续跑。
  const store = fakeStore({
    dispatches: [
      ['dsp-r6a', { topicSetId: 'ts', branchSessionId: 'b1', task: '甲', hubSessionId: 'hub', startSeq: 0, status: 'delivered', createdAt: now, updatedAt: now }],
      ['dsp-r6b', { topicSetId: 'ts', branchSessionId: 'b2', task: '乙', hubSessionId: 'hub', startSeq: 0, status: 'dispatched', createdAt: now, updatedAt: now }],
      ['dsp-r6c', { topicSetId: 'ts', branchSessionId: 'b3', task: '丙', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', createdAt: now, updatedAt: now, resumedBy: 'dsp-r6d' }],
      ['dsp-r6d', { topicSetId: 'ts', branchSessionId: 'b3', task: '丙', hubSessionId: 'hub', startSeq: 0, status: 'dispatched', resumeOf: 'dsp-r6c', createdAt: now, updatedAt: now }],
    ],
  })
  const ctx = { agents: { get: () => undefined, resume: async () => { throw new Error('must not resume') } }, sessions: { get: () => ({ seq: 0 }) } }
  const deps = { ctx, store, logger }
  assert.ok((await resumeDispatch(deps, 'dsp-r6a')).message.includes('已交付'))
  assert.ok((await resumeDispatch(deps, 'dsp-r6b')).message.includes('仍在进行中'))
  assert.ok((await resumeDispatch(deps, 'nope')).message.includes('不存在'))
  assert.ok((await resumeDispatch(deps, 'dsp-r6c')).message.includes('已有续跑在进行'))
  ok('R6 守卫：已交付/在途/不存在/已有续跑 均拒绝续跑')
}


// ---- R24: a receipt ends the hub's turn (dispatch / resume never block) ----
{
  const { DISPATCH_NEXT_ACTION, RESUME_NEXT_ACTION } = await import('../src/round-end.ts')
  assert.ok(DISPATCH_NEXT_ACTION.startsWith('已派发，结束本轮，等待 relay'), 'the dispatch receipt opens with the mandated wording')
  assert.ok(DISPATCH_NEXT_ACTION.includes('立即结束本轮回复'), 'the dispatch receipt tells the hub to end its turn')
  assert.ok(DISPATCH_NEXT_ACTION.includes('wait_agent') && DISPATCH_NEXT_ACTION.includes('轮询'), 'the receipt forbids waiting/polling explicitly')
  assert.ok(DISPATCH_NEXT_ACTION.includes('relay'), 'the receipt names the relay that opens the next turn')
  assert.ok(RESUME_NEXT_ACTION.startsWith('已续跑，结束本轮，等待 relay'), 'the resume receipt opens with the mandated wording')
  assert.ok(RESUME_NEXT_ACTION.includes('立即结束本轮回复'), 'the resume receipt repeats the rule')
  assert.notEqual(DISPATCH_NEXT_ACTION, RESUME_NEXT_ACTION, 'dispatch and resume keep their own wording (已派发 / 已续跑)')
  ok('R24-1 收口文案：派发/续跑回执都要求立即结束本轮，并说明 relay 会在新一轮送达')
}

{
  // Drive the REAL single-dispatch receipt with a stubbed host message factory
  // (a host-free gate has no @deepseek-ai/dsh-llm) and assert the field travels.
  const { runDispatch } = await import('../src/dispatch.ts')
  const { DISPATCH_NEXT_ACTION } = await import('../src/round-end.ts')
  const cwd = process.cwd()
  const store = {
    topicsets: table([['ts-r23', {
      workspaceKey: cwd, title: '收口验证', summary: '', keywords: [], status: 'active', members: [],
      createdAt: now, updatedAt: now, lastActiveAt: now,
    }]]),
    dispatches: table(), episodes: table(), outbox: table(), routing: table(),
  }
  const ctx = {
    agents: {
      get: () => undefined,
      create: async (options) => ({
        agent: { id: options.sessionId, followup: () => {}, session: { header: { cwd } } },
        dispose: async () => {},
      }),
      resume: async () => { throw new Error('resume not available in the host-free gate') },
      turnBoundaryOf: () => ({ openTurnStartSeq: null, lastTurn: 0 }),
    },
    sessions: { get: () => ({ seq: 0 }) },
    // R62: the fresh branch needs a route (otherwise the dispatch is refused).
    get: (name) => (name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'host', model: 'host-default' }) } : undefined),
  }
  const result = await runDispatch(
    { ctx, store, logger, createMessage: () => ({ content: [], source: {} }) },
    { topicSetId: 'ts-r23', task: '派发收口回执验证任务' },
    { agent: { id: 'hub-r23', session: { header: { cwd } } } },
  )
  assert.equal(result.status, 'dispatched', 'a stubbed factory completes the wake')
  assert.equal(result.nextAction, DISPATCH_NEXT_ACTION, 'the success receipt carries nextAction (single dispatch)')
  assert.equal(store.dispatches.size, 1, 'the dispatch is still recorded exactly once')
  ok('R24-2 单条派发回执带 nextAction（与 round-end.ts 同源，唤醒成功路径实测）')
}

{
  // The hub prompt / tool / routing copy must carry the same rule. index.ts is
  // not importable in a host-free process (parameter properties in its import
  // graph), so the prompt contract is asserted at the source level.
  const { readFileSync } = await import('node:fs')
  const index = readFileSync('src/index.ts', 'utf8')
  // R55: the hub role prompt moved to its own module (index.ts is not
  // importable host-free); read it from there.
  const hubRole = readFileSync('src/hub-role-text.ts', 'utf8')
  const route = readFileSync('src/route.ts', 'utf8')
  const tools = readFileSync('src/tools.ts', 'utf8')
  const dispatchSource = readFileSync('src/dispatch.ts', 'utf8')
  assert.ok(hubRole.includes('立即结束本轮回复'), 'hub role text: end the turn right after the receipt')
  assert.ok(hubRole.includes('subagent 树') && hubRole.includes('wait_agent'), 'hub role text: branches are not subagent-tree members')
  assert.ok(index.includes('派发后即结束本轮回复'), 'the memory prompt block repeats the rule')
  assert.ok(route.includes('立即结束本轮回复'), 'the routing card repeats the rule')
  assert.ok(tools.includes('R24 收口') && tools.includes('wait_agent'), 'both tool descriptions repeat the rule')
  assert.ok(tools.includes('RESUME_NEXT_ACTION'), 'memory_resume receipt is wired to the shared constant')
  // R22 需求①: the receipt path must never sleep/probe the branch while the hub's
  // tool call (and therefore its turn) is open. The old 300ms setTimeout lived
  // here; observation/reconciliation own everything after `followup()`.
  assert.ok(!/setTimeout\s*\(/.test(dispatchSource), 'the dispatch receipt path contains no wait/sleep')
  ok('R24-3 中枢/记忆提示/路由卡/两个工具描述与回执同源（文案不再只靠软提示）；回执路径无 sleep/轮询')
}


// ---- R23: dispatch-side topic-set matching (three tiers + verify set) ----
{
  const { runDispatch } = await import('../src/dispatch.ts')
  const { matchTopicSetForTask, renderTopicSetConfirm, verifyTopicSetTitle } = await import('../src/topicset-match.ts')
  const { workspaceKeyOf } = await import('../src/store.ts')
  const { clipEllipsis, firstLine, cleanTitleText } = await import('../src/title.ts')
  const cwd = process.cwd()
  const ws = workspaceKeyOf(cwd)
  const tsRow = (over = {}) => ({
    workspaceKey: ws, title: '集合', summary: '', keywords: [], status: 'active', members: [],
    createdAt: now, updatedAt: now, lastActiveAt: now, ...over,
  })
  const stubCtx = () => {
    const created = []
    return {
      created,
      ctx: {
        agents: {
          get: () => undefined,
          create: async (options) => {
            created.push(options.sessionId)
            return { agent: { id: options.sessionId, followup: () => {}, session: { header: { cwd } } }, dispose: async () => {} }
          },
          resume: async () => { throw new Error('resume not available in the host-free gate') },
          turnBoundaryOf: () => ({ openTurnStartSeq: null, lastTurn: 0 }),
        },
        sessions: { get: () => ({ seq: 0, append: () => {} }) },
        // R62: a fresh branch needs a route; the deployment default supplies it.
        get: (name) => (name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'host', model: 'host-default' }) } : undefined),
      },
    }
  }
  const deps = (ctx, store) => ({ ctx, store, logger, createMessage: () => ({ content: [], source: {} }) })
  const hubExec = (id) => ({ agent: { id, session: { header: { cwd } } } })

  // M0: the pure matcher — tier band, candidate list, and the active bonus
  // never reaching the high tier on its own.
  {
    const store = fakeStore({ topicsets: [['ts-export', tsRow({ title: '导出功能', keywords: ['export'] })]] })
    const medium = matchTopicSetForTask(store, { task: '导出 markdown 文档', workspaceKey: ws, now })
    assert.equal(medium.tier, 'medium')
    assert.equal(medium.candidates[0].id, 'ts-export')
    assert.ok(renderTopicSetConfirm(medium).includes('ts-export'))
    const zero = matchTopicSetForTask(store, { task: '完全无关的重构任务', workspaceKey: ws, activeTopicSetId: 'ts-export', now })
    assert.notEqual(zero.tier, 'high', 'bonuses alone must never reach the high tier')
    ok('M0 匹配器纯函数：中等分档 + 候选列表 + 活跃加分不越级')
  }

  // M1: high similarity reuses the set — no new set, and (R30/D2) the dispatch
  // RECORDS ownership without writing routing.activeTopicSetId.
  {
    const store = fakeStore({ topicsets: [['ts-git', tsRow({ title: '同步并提交 SuperMemory 仓库的 Git', keywords: ['supermemory', 'git'] })]] })
    const { ctx } = stubCtx()
    const r = await runDispatch(deps(ctx, store), { task: '同步并提交 SuperMemory 仓库的 git 改动并推送' }, hubExec('hub-m1'))
    assert.equal(store.topicsets.size, 1, 'high similarity must not create a new set')
    assert.equal(r.status, 'dispatched')
    assert.equal(r.topicSetId, 'ts-git', 'the receipt names the reused set')
    assert.equal(store.routing.size, 0, 'D2: high-similarity reuse must NOT activate the set')
    assert.equal([...store.dispatches.entries()][0][1].topicSetId, 'ts-git', 'ownership is still recorded on the dispatch row')
    assert.ok(r.message.includes('复用') && r.message.includes('同步并提交'), 'the receipt says which set was reused')
    assert.ok(r.message.includes('未改变激活集'), 'the receipt says activation was left unchanged')
    ok('M1 高相似：复用已有话题集（不新建，归属落派发行；routing 不被自动路径改写）')
  }

  // M2: medium similarity → need-confirm; nothing created, nothing dispatched.
  {
    const store = fakeStore({ topicsets: [['ts-export', tsRow({ title: '导出功能', keywords: ['export'] })]] })
    const { ctx } = stubCtx()
    const r = await runDispatch(deps(ctx, store), { task: '导出 markdown 文档' }, hubExec('hub-m2'))
    assert.equal(r.status, 'need-confirm')
    assert.equal(store.topicsets.size, 1, 'medium similarity must not create a set')
    assert.equal(store.dispatches.size, 0, 'medium similarity must not dispatch')
    assert.equal(store.routing.size, 0, 'medium similarity must not bind routing')
    assert.equal(r.candidates[0].id, 'ts-export')
    assert.ok(r.message.includes('候选话题集') && r.reason.includes('中等相似'))
    ok('M2 中等相似：need-confirm + 候选列表，不创建不派发')
  }

  // M3: low similarity keeps the legacy auto-create (title = task first line).
  {
    const store = fakeStore({ topicsets: [['ts-release', tsRow({ title: '发布流程与回滚演练', keywords: ['发布', '回滚'] })]] })
    const { ctx } = stubCtx()
    const task = '给 CLI 增加一个 --json 输出参数'
    const r = await runDispatch(deps(ctx, store), { task }, hubExec('hub-m3'))
    assert.equal(store.topicsets.size, 2, 'low similarity keeps the legacy auto-create')
    const created = [...store.topicsets.entries()].find(([id]) => id !== 'ts-release')
    assert.equal(created[1].title, clipEllipsis(firstLine(cleanTitleText(task)), 60))
    assert.equal(r.topicSetId, created[0])
    ok('M3 低相似：保持现状自动新建（标题=任务首行 60 字）')
  }

  // M4: a cross-workspace set is never a candidate.
  {
    const store = fakeStore({ topicsets: [['ts-foreign', tsRow({ workspaceKey: 'G:/other-ws', title: '同步并提交 SuperMemory 仓库的 Git', keywords: ['supermemory', 'git'] })]] })
    const { ctx } = stubCtx()
    await runDispatch(deps(ctx, store), { task: '同步并提交 SuperMemory 仓库的 git 改动并推送' }, hubExec('hub-m4'))
    assert.equal(store.topicsets.size, 2, 'a cross-workspace set is never a candidate')
    const created = [...store.topicsets.entries()].find(([id]) => id !== 'ts-foreign')
    assert.equal(created[1].workspaceKey, ws)
    ok('M4 跨工作区不匹配：候选池仅限同工作区，直接新建')
  }

  // M5: forceNewTopicSet bypasses matching even at high similarity.
  {
    const store = fakeStore({ topicsets: [['ts-git', tsRow({ title: '同步并提交 SuperMemory 仓库的 Git', keywords: ['supermemory', 'git'] })]] })
    const { ctx } = stubCtx()
    const r = await runDispatch(deps(ctx, store), { task: '同步并提交 SuperMemory 仓库的 git 改动并推送', forceNewTopicSet: true }, hubExec('hub-m5'))
    assert.equal(store.topicsets.size, 2, 'forceNewTopicSet bypasses matching')
    assert.notEqual(r.topicSetId, 'ts-git')
    ok('M5 forceNewTopicSet：绕过匹配直接新建')
  }

  // M6: kind='verify' funnels into 「<项目> · 验证」 — create once, reuse after.
  {
    const store = fakeStore({ topicsets: [] })
    const first = stubCtx()
    await runDispatch(deps(first.ctx, store), { task: '验证：只回复 OK', kind: 'verify' }, hubExec('hub-m6a'))
    assert.equal(store.topicsets.size, 1)
    const verifyId = [...store.topicsets.keys()][0]
    assert.equal(store.topicsets.get(verifyId).title, verifyTopicSetTitle(ws))
    const second = stubCtx()
    await runDispatch(deps(second.ctx, store), { task: '再验证：只回复 OK', kind: 'verify' }, hubExec('hub-m6b'))
    assert.equal(store.topicsets.size, 1, 'the second verify dispatch reuses the set (no new set)')
    assert.equal(store.routing.size, 0, 'D2: verify dispatches never activate the set')
    assert.ok([...store.dispatches.entries()].every(([, row]) => row.topicSetId === verifyId), 'both dispatches land in the verify set')
    ok("M6 kind='verify'：首次建「<项目> · 验证」，二次复用不新建，routing 不被改写")
  }

  // M7: an empty task errors BEFORE any set is created.
  {
    const store = fakeStore({ topicsets: [] })
    const { ctx } = stubCtx()
    const r1 = await runDispatch(deps(ctx, store), {}, hubExec('hub-m7'))
    assert.equal(r1.status, 'error')
    assert.ok(r1.message.includes('task'))
    const r2 = await runDispatch(deps(ctx, store), { tasks: ['', '  '] }, hubExec('hub-m7'))
    assert.equal(r2.status, 'error')
    assert.equal(store.topicsets.size, 0, 'an empty task must not leave an empty-titled set behind')
    assert.equal(store.dispatches.size, 0)
    ok('M7 空任务护栏：先报错，不再先建空标题话题集')
  }
}


// ---- R23: topic-set merge (plan / apply / marker idempotency) ----
{
  const { planTopicSetMerges, applyPlanToStore, mergeTopicSets, renderMergeReport, TOPIC_MERGE_THRESHOLD } = await import('../src/topicset-merge.ts')
  const { topicSetIdsOf } = await import('../src/topicsets.ts')
  const { workspaceKeyOf } = await import('../src/store.ts')
  const { verifyTopicSetTitle } = await import('../src/topicset-match.ts')
  const cwd = process.cwd()
  const ws = workspaceKeyOf(cwd)
  const row = (over = {}) => ({
    workspaceKey: ws, title: '集合', summary: '', keywords: [], status: 'active', members: [],
    createdAt: now, updatedAt: now, lastActiveAt: now, ...over,
  })
  const member = (sessionId, title, kind = 'fork') => ({ sessionId, kind, title, summary: '', status: 'idle', modelOverridden: false, lastActiveAt: now })
  const dsp = (topicSetId, branchSessionId, task, createdAt = now) => ({
    topicSetId, branchSessionId, task, hubSessionId: 'hub-1', startSeq: 0, status: 'delivered', createdAt, updatedAt: now,
  })
  const fixture = () => fakeStore({
    topicsets: [
      // A 簇：git 同步三集（主集=成员最多）
      ['ts-git-a', row({ title: '同步并提交 SuperMemory 仓库的 Git', members: [member('b-git', '旧标题甲')], keywords: ['git'], createdAt: now - 3000 })],
      ['ts-git-b', row({ title: '同步并提交 SuperMemory 仓库的 Git 改动', members: [member('b-git', '旧标题甲', 'root')], createdAt: now - 2000 })],
      ['ts-git-c', row({ title: '同步并提交 SuperMemory 仓库', createdAt: now - 1000 })],
      // B 簇：插件修复两集（主集=成员最多）
      ['ts-dev-x', row({ title: '修复 SuperMemory 插件三个 GUI 问题', members: [member('b-dev-1', '修复甲'), member('b-dev-2', '修复乙')], createdAt: now - 500 })],
      ['ts-dev-y', row({ title: '修复 SuperMemory 插件 GUI 问题', createdAt: now - 400 })],
      // C 簇：一次性验证两集 → 目标即「<项目> · 验证」（不存在则新建）
      ['ts-c1', row({ title: '派发复测任务：请直接回复', summary: '这是 P1 派发链路的复测', members: [member('b-c1', '验证旧标题')], createdAt: now - 350 })],
      ['ts-c2', row({ title: '最终链路验证：请直接回复', summary: 'P1 最终链路验证', createdAt: now - 340 })],
      // 只共享「验证」二字的集合：不得误并（设计里的反例）
      ['ts-lonely', row({ title: '命名验证', createdAt: now - 300 })],
      // 边界对：共享两个标题词（6 分 < 阈值），只报告不合并
      ['ts-border-a', row({ title: '导出功能确认一下', createdAt: now - 290 })],
      ['ts-border-b', row({ title: '导出报表确认二次', createdAt: now - 280 })],
      // 0 成员 0 记录：空集归档
      ['ts-empty', row({ title: '空集一', createdAt: now - 270 })],
      // 0 成员但有记录：待人工处理
      ['ts-orphan', row({ title: '孤儿集', createdAt: now - 260 })],
    ],
    dispatches: [
      ['d-git-a', dsp('ts-git-a', 'b-git', '同步并提交 SuperMemory 仓库的 Git 改动并推送')],
      ['d-git-b', dsp('ts-git-b', 'b-git', '同步并提交 SuperMemory 仓库的 Git 改动并推送')],
      ['d-git-c', dsp('ts-git-c', 'b-other', '同步并提交 SuperMemory 仓库')],
      ['d-dev-x', dsp('ts-dev-x', 'b-dev-1', '修复 SuperMemory 插件三个 GUI 问题')],
      ['d-dev-y', dsp('ts-dev-y', 'b-dev-2', '修复 SuperMemory 插件 GUI 问题')],
      ['d-c1', dsp('ts-c1', 'b-c1', '派发复测任务：请直接回复一行')],
      ['d-orphan', dsp('ts-orphan', 'b-orphan', '无人认领的任务')],
    ],
    episodes: [
      ['e-git-c', { topicSetId: 'ts-git-c', branchSessionId: 'b-other', timeStart: now, timeEnd: now, summary: 'C 的归档', result: '', decisions: [], files: [], nextSteps: [], reqIds: [], sourceSessionId: 'b-other', sourceSeqStart: 0, sourceSeqEnd: 1 }],
      ['e-dev-y', { topicSetId: 'ts-dev-y', branchSessionId: 'b-dev-2', timeStart: now, timeEnd: now, summary: 'Y 的归档', result: '', decisions: [], files: [], nextSteps: [], reqIds: [], sourceSessionId: 'b-dev-2', sourceSeqStart: 0, sourceSeqEnd: 1 }],
    ],
    requirements: [
      ['r-dev-y', { topicSetId: 'ts-dev-y', workspaceKey: ws, text: '需求一', constraints: [], status: 'open', sourceSessionId: 'b-dev-2', sourceSeq: 0, createdAt: now }],
    ],
    questions: [
      ['q-dev-y', { topicSetId: 'ts-dev-y', dispatchId: 'd-dev-y', branchSessionId: 'b-dev-2', title: '问题一', question: '怎么做？', options: [], severity: 'medium', blocking: false, progress: '', defaultPlan: '', status: 'open', branchTask: '', createdAt: now, updatedAt: now }],
    ],
    routing: [
      ['hub-1', { activeTopicSetId: 'ts-dev-y', driftCount: 0, updatedAt: now }],
      ['hub-2', { activeTopicSetId: 'ts-git-c', driftCount: 0, updatedAt: now }],
    ],
    meta: [],
  })

  // M8: plan — 聚类、主集、验证集目标、边界/空集/孤儿
  {
    const store = fixture()
    const plan = planTopicSetMerges(store)
    assert.equal(plan.clusters.length, 3, 'three clusters: git / dev / verify')
    const git = plan.clusters.find((c) => c.target.topicSetId === 'ts-git-a')
    assert.ok(git, 'the git cluster targets the set with the most members')
    assert.ok(git.target.reason.includes('成员最多'), 'the primary reason is stated')
    assert.equal(git.sources.length, 2)
    assert.equal(git.membersAfter, 1, 'a session in two sets is kept ONCE')
    assert.equal(git.memberChanges.length, 1, 'the merged member title is recomputed')
    assert.ok(git.memberChanges[0].to.startsWith('同步并提交 SuperMemory 仓库的 Git'), 'the new title carries the target topic title')
    const dev = plan.clusters.find((c) => c.target.topicSetId === 'ts-dev-x')
    assert.ok(dev, 'the dev cluster targets the 2-member set')
    assert.equal(dev.records.dispatches, 1)
    assert.equal(dev.records.episodes, 1)
    assert.equal(dev.records.requirements, 1)
    assert.equal(dev.records.questions, 1)
    assert.equal(dev.records.routing, 1)
    const verify = plan.clusters.find((c) => c.verifyNature)
    assert.ok(verify, 'the one-shot verification family is detected')
    assert.equal(verify.target.toCreate, true, 'its target is the workspace verify set, minted on apply')
    assert.equal(verify.target.title, verifyTopicSetTitle(ws))
    assert.equal(verify.sources.length, 2, 'every set of the cluster is archived into it')
    assert.equal(plan.emptySets.map((s) => s.topicSetId).includes('ts-empty'), true, 'a 0-member 0-record set is an empty-archive candidate')
    assert.equal(plan.orphans.map((s) => s.topicSetId).includes('ts-orphan'), true, 'a 0-member set with records is flagged, untouched')
    const border = plan.borderline.find((b) => b.topicSetId === 'ts-border-a')
    assert.ok(border && border.partnerId === 'ts-border-b' && border.score < TOPIC_MERGE_THRESHOLD, 'a sub-threshold pair is reported as borderline only')
    assert.equal(plan.clusters.some((c) => c.sources.some((s) => s.topicSetId === 'ts-lonely')), false,
      'a set sharing only the word 验证 is never merged')
    ok('M8 合并计划：连通簇 + 主集规则 + 验证集目标 + 边界/空集/孤儿分类')
  }

  // M9: apply — 6 处 FK 全搬迁、成员去重、源集 archived 可查、标题重算
  {
    const store = fixture()
    const plan = planTopicSetMerges(store)
    await applyPlanToStore(store, plan)
    // dispatches / episodes / requirements / questions / routing moved
    assert.equal(store.dispatches.get('d-git-c').topicSetId, 'ts-git-a', 'dispatches.topicSetId moved')
    assert.equal(store.episodes.get('e-git-c').topicSetId, 'ts-git-a', 'episodes.topicSetId moved')
    assert.equal(store.episodes.get('e-dev-y').topicSetId, 'ts-dev-x', 'episodes of the dev source moved')
    assert.equal(store.requirements.get('r-dev-y').topicSetId, 'ts-dev-x', 'requirements.topicSetId moved')
    assert.equal(store.questions.get('q-dev-y').topicSetId, 'ts-dev-x', 'questions.topicSetId moved')
    assert.equal(store.routing.get('hub-1').activeTopicSetId, 'ts-dev-x', 'routing.activeTopicSetId moved (hub-1)')
    assert.equal(store.routing.get('hub-2').activeTopicSetId, 'ts-git-a', 'routing.activeTopicSetId moved (hub-2)')
    // sources archived but still readable (never deleted)
    assert.equal(store.topicsets.get('ts-git-c').status, 'archived', 'the source is archived, not deleted')
    assert.ok(store.topicsets.get('ts-git-c').title.length > 0, 'the archived row is still queryable')
    assert.equal(store.topicsets.get('ts-dev-y').status, 'archived')
    // members: one row per sessionId, kind conflict resolves to root
    const target = store.topicsets.get('ts-git-a')
    assert.equal(target.members.length, 1, 'the duplicated session collapses to one row')
    assert.equal(target.members[0].kind, 'root', 'a kind conflict resolves to root')
    assert.ok(target.members[0].title.includes('同步并提交 SuperMemory 仓库的 Git'), 'the member title was recomputed')
    // the verify set was minted and owns the C members
    const minted = [...store.topicsets.entries()].filter(([id]) => id.startsWith('ts-')).map(([id, r]) => r).find((r) => r.title === verifyTopicSetTitle(ws))
    assert.ok(minted, 'the verify set was created')
    assert.equal(store.topicsets.get('ts-c1').status, 'archived')
    assert.equal(store.topicsets.get('ts-c2').status, 'archived')
    assert.equal(minted.members.length, 1, 'the C member moved into the verify set')
    // empty set archived; orphan untouched
    assert.equal(store.topicsets.get('ts-empty').status, 'archived', 'the empty set is archived')
    assert.equal(store.topicsets.get('ts-orphan').status, 'active', 'the orphan set is left alone')
    assert.equal(store.dispatches.get('d-orphan').topicSetId, 'ts-orphan', 'the orphan keeps its records')
    // questions never dangle: the workspace filter still sees them
    const own = topicSetIdsOf(store, ws)
    assert.equal(own.has(store.questions.get('q-dev-y').topicSetId), true, 'a moved question stays inside the workspace scope')
    // marker written
    const marker = store.meta.get('merges')
    assert.equal(marker.mergesVersion, 1)
    assert.ok(marker.mergeSignatures.length >= 3, 'executed cluster signatures are recorded')
    ok('M9 合并执行：6 处 FK 搬迁 + 成员去重(root 优先) + 源集 archived 可查 + 验证集新建 + 空集归档 + 孤儿不动')
  }

  // M10: marker idempotency — 已执行簇签名不再出现；手工重新激活的源集被重新收敛
  {
    const store = fixture()
    const plan = planTopicSetMerges(store)
    await store.meta.put('merges', { mergesVersion: 1, mergeSignatures: plan.clusters.map((c) => c.signature), lastMergeAt: now })
    const skipped = planTopicSetMerges(store)
    assert.equal(skipped.clusters.length, 0, 'an executed cluster signature is never re-proposed')
    assert.equal(skipped.executedSignatures.length, 3, 'the executed signatures are reported')
    assert.equal(skipped.emptySets.map((s) => s.topicSetId).includes('ts-empty'), true, 'non-cluster proposals are unaffected by the marker')
    // a hand-reactivated source is re-proposed into the SAME target (recovery)
    const store2 = fixture()
    await applyPlanToStore(store2, planTopicSetMerges(store2))
    assert.equal(planTopicSetMerges(store2).clusters.length, 0, 'after apply a re-plan finds no cluster (sources archived)')
    await store2.topicsets.update('ts-git-c', (r) => ({ ...r, status: 'active' }))
    const revived = planTopicSetMerges(store2)
    const git = revived.clusters.find((c) => c.target.topicSetId === 'ts-git-a')
    assert.ok(git && git.sources.length === 1 && git.sources[0].topicSetId === 'ts-git-c',
      'a reactivated source is re-proposed into its former target (recovery, not duplication)')
    await applyPlanToStore(store2, revived)
    assert.equal(store2.topicsets.get('ts-git-c').status, 'archived', 're-apply re-archives it — the end state is idempotent')
    assert.equal(planTopicSetMerges(store2).clusters.length, 0)
    ok('M10 幂等：marker 记录已执行簇签名；源集被手工激活时按恢复语义重新收敛，终态仍幂等')
  }

  // M11: mergeTopicSets — dry-run 不写库；apply 才写库并回报
  {
    const store = fixture()
    const ctx = { agents: { get: () => undefined }, sessions: { get: () => ({ seq: 0, append: () => {} }) }, get: () => undefined }
    const deps = { ctx, store, logger }
    const dry = await mergeTopicSets(deps, { dryRun: true })
    assert.equal(dry.status, 'planned')
    assert.equal(store.topicsets.get('ts-git-c').status, 'active', 'dry-run must not write the store')
    assert.equal(store.meta.size, 0, 'dry-run writes no marker')
    assert.ok(renderMergeReport(dry).includes('预演') && renderMergeReport(dry).includes('主集'))
    const applied = await mergeTopicSets(deps, { dryRun: false })
    assert.equal(applied.status, 'applied')
    assert.equal(applied.applied.archived > 0, true)
    assert.equal(store.topicsets.get('ts-git-c').status, 'archived', 'apply writes the store')
    const again = await mergeTopicSets(deps, { dryRun: false })
    assert.equal(again.status, 'nothing-to-do', 'a second apply has nothing left to do')
    ok('M11 /memory merge 契约：默认 dry-run 不写库；apply 显式写库；二次 apply 无事可做')
  }

  // 单「已有主集」簇 + 验证类簇的夹具（对应当前存量：簇 2 已批准改名、簇 1 新建验证集）
  const renameFixture = () => fakeStore({
    topicsets: [
      ['ts-git-a', row({ title: '同步并提交 SuperMemory 仓库的 Git', members: [member('b-git', '旧标题甲')], keywords: ['git'], createdAt: now - 3000 })],
      ['ts-git-b', row({ title: '同步并提交 SuperMemory 仓库的 Git 改动', members: [member('b-git', '旧标题甲', 'root')], createdAt: now - 2000 })],
      ['ts-git-c', row({ title: '同步并提交 SuperMemory 仓库', createdAt: now - 1000 })],
      ['ts-c1', row({ title: '派发复测任务：请直接回复', summary: '这是 P1 派发链路的复测', members: [member('b-c1', '验证旧标题')], createdAt: now - 350 })],
      ['ts-c2', row({ title: '最终链路验证：请直接回复', summary: 'P1 最终链路验证', createdAt: now - 340 })],
    ],
    dispatches: [
      ['d-git-a', dsp('ts-git-a', 'b-git', '同步并提交 SuperMemory 仓库的 Git 改动并推送')],
      ['d-git-b', dsp('ts-git-b', 'b-git', '同步并提交 SuperMemory 仓库的 Git 改动并推送')],
      ['d-git-c', dsp('ts-git-c', 'b-other', '同步并提交 SuperMemory 仓库')],
      ['d-c1', dsp('ts-c1', 'b-c1', '派发复测任务：请直接回复一行')],
    ],
    episodes: [
      ['e-git-c', { topicSetId: 'ts-git-c', branchSessionId: 'b-other', timeStart: now, timeEnd: now, summary: 'C 的归档', result: '', decisions: [], files: [], nextSteps: [], reqIds: [], sourceSessionId: 'b-other', sourceSeqStart: 0, sourceSeqEnd: 1 }],
    ],
    routing: [['hub-2', { activeTopicSetId: 'ts-git-c', driftCount: 0, updatedAt: now }]],
    meta: [],
  })

  // M12: --rename 干跑——目标标题与成员标题全部按新标题计算，聚类不受影响
  {
    const NEW = 'SuperMemory 仓库与插件维护'
    const plan = planTopicSetMerges(renameFixture(), { rename: NEW })
    const git = plan.clusters.find((c) => c.target.topicSetId === 'ts-git-a')
    assert.ok(git, 'fixture still clusters')
    assert.equal(git.target.title, NEW, 'the existing target is relabeled')
    assert.equal(git.target.renameFrom, '同步并提交 SuperMemory 仓库的 Git')
    assert.ok(git.memberChanges.length > 0 && git.memberChanges.every((c) => c.to.startsWith(NEW)), 'every member title carries the NEW prefix')
    const report = renderMergeReport({ ...plan, status: 'planned', applied: { clusters: 0, archived: 0, created: 0, moved: { dispatches: 0, episodes: 0, requirements: 0, questions: 0, routing: 0 }, hostRenamed: 0, hostSkipped: 0 } })
    assert.ok(report.includes('目标集改名') && report.includes(NEW), 'the report shows the rename')
    const plain = planTopicSetMerges(renameFixture())
    assert.equal(plain.clusters.find((c) => c.target.topicSetId === 'ts-git-a').target.title, '同步并提交 SuperMemory 仓库的 Git', 'clustering still uses the current titles')
    ok('M12 --rename 干跑：目标标题 + 成员标题按新标题计算；聚类按原标题进行')
  }

  // M13: --rename apply——合并→改名→成员重算同一 plan，无旧前缀残留，marker 仍幂等
  {
    const NEW = 'SuperMemory 仓库与插件维护'
    const store = renameFixture()
    const planned = planTopicSetMerges(store, { rename: NEW })
    const gitPlanned = planned.clusters.find((c) => c.target.topicSetId === 'ts-git-a')
    await applyPlanToStore(store, planned)
    const target = store.topicsets.get('ts-git-a')
    assert.equal(target.title, NEW, 'the target is renamed')
    assert.equal(target.members.length, gitPlanned.membersAfter)
    for (const change of gitPlanned.memberChanges) {
      const row = target.members.find((m) => m.sessionId === change.sessionId)
      assert.ok(row, 'member ' + change.sessionId + ' exists')
      assert.equal(row.title, change.to, 'the stored title equals the planned one')
    }
    assert.ok(target.members.every((m) => m.title.startsWith(NEW)), 'no member keeps the old target prefix')
    assert.ok(target.members.some((m) => m.sessionId === 'b-git'), 'the target own member is kept')
    assert.equal(store.topicsets.get('ts-git-c').status, 'archived')
    assert.equal(store.dispatches.get('d-git-c').topicSetId, 'ts-git-a', 'FK 搬迁不受改名影响')
    assert.equal(store.meta.get('merges').mergeSignatures.includes(gitPlanned.signature), true, 'marker 幂等（签名用 id 不用标题）')
    assert.equal(planTopicSetMerges(store).clusters.length, 0, 'a re-plan finds nothing (sources archived)')
    ok('M13 --rename apply：同一 plan 完成合并+改名+成员重算；无旧前缀；marker 幂等')
  }

  // M14: 多个「已有主集」簇 + --rename → 明确报错；不带 rename 不受影响
  {
    const store = fakeStore({
      topicsets: [
        ['ts-x1', row({ title: '同步并提交 SuperMemory 仓库的 Git', members: [member('bx1', '甲')], createdAt: now - 3000 })],
        ['ts-x2', row({ title: '同步并提交 SuperMemory 仓库的 Git 改动', createdAt: now - 2000 })],
        ['ts-y1', row({ title: '修复 SuperMemory 插件三个 GUI 问题', members: [member('by1', '乙')], createdAt: now - 1000 })],
        ['ts-y2', row({ title: '修复 SuperMemory 插件 GUI 问题', createdAt: now - 900 })],
      ],
    })
    assert.throws(() => planTopicSetMerges(store, { rename: '合并集' }), /不明确/, 'two existing-target clusters make --rename ambiguous')
    assert.equal(planTopicSetMerges(store).clusters.length, 2, 'without --rename both clusters are planned')
    ok('M14 多已有主集簇 + --rename：明确报错并提示分批/管理台；不带 rename 不受影响')
  }

  // M15: 命令层契约——mergeTopicSets 带 rename 的 dry-run/apply
  {
    const NEW = 'SuperMemory 仓库与插件维护'
    const store = renameFixture()
    const ctx = { agents: { get: () => undefined }, sessions: { get: () => ({ seq: 0, append: () => {} }) }, get: () => undefined }
    const deps2 = { ctx, store, logger }
    const dry = await mergeTopicSets(deps2, { dryRun: true, rename: NEW })
    assert.equal(dry.status, 'planned')
    assert.equal(store.topicsets.get('ts-git-a').title, '同步并提交 SuperMemory 仓库的 Git', 'dry-run 不写库')
    const applied = await mergeTopicSets(deps2, { dryRun: false, rename: NEW })
    assert.equal(applied.status, 'applied')
    assert.equal(store.topicsets.get('ts-git-a').title, NEW, 'apply 落新标题')
    assert.equal(applied.applied.hostRenamed > 0, true, '宿主侧改名同样走新标题')
    ok('M15 命令层契约：--rename 干跑不写库、apply 写库且宿主改名用新标题')
  }
}


// ---- R25: dispatch/resume inputs are human-form (kind 'user') so a reused branch sorts up ----
{
  const { isDispatchInput } = await import('../src/observe.ts')
  const msg = (source) => ({ id: 'u', role: 'user', content: [{ type: 'text', text: 'x' }], source })
  assert.equal(isDispatchInput(msg({ kind: 'user' })), true,
    'a plain user prompt inside a dispatch window is the dispatch input')
  assert.equal(isDispatchInput(msg({ kind: 'supermemory', form: 'recall' })), false, 'recall cards are context')
  assert.equal(isDispatchInput(msg({ kind: 'supermemory', form: 'notice' })), false, 'notice cards are context')
  assert.equal(isDispatchInput(msg({ kind: 'supermemory', form: 'relay' })), false, 'relay cards are context')
  assert.equal(isDispatchInput(msg({ kind: 'agent' })), false, 'a non-user kind is never our input')
  const { readFileSync } = await import('node:fs')
  const observeSrc = readFileSync('src/observe.ts', 'utf8')
  assert.ok(observeSrc.includes('relaySource({'),
    'relay cards stay supermemory-kind through the shared card source builder')
  const dispatchSrc = readFileSync('src/dispatch.ts', 'utf8')
  assert.ok(dispatchSrc.includes('dispatchSource({'),
    'the dispatch wake message lands as a human-form user message carrying the R32 card marker')
  const panelSrc = readFileSync('src/panel.ts', 'utf8')
  assert.equal((panelSrc.match(/source: \{ kind: 'supermemory' \}/g) || []).length, 0,
    'no human-initiated panel delivery is left on the private kind')
  ok('R25-1 归属形态：派发/续跑/面板输入 kind=user；历史 recall/notice/relay 卡仍是 supermemory 上下文（R57 起新卡用注册 label 作 kind）')
}

{
  // Drive the REAL dispatch wake and read the message source it hands the branch.
  const { runDispatch } = await import('../src/dispatch.ts')
  const cwd = process.cwd()
  const store = {
    topicsets: table([['ts-r25', {
      workspaceKey: cwd, title: '置顶形态验证', summary: '', keywords: [], status: 'active', members: [],
      createdAt: now, updatedAt: now, lastActiveAt: now,
    }]]),
    dispatches: table(), episodes: table(), outbox: table(), routing: table(),
  }
  const ctx = {
    agents: {
      get: () => undefined,
      create: async (options) => ({
        agent: { id: options.sessionId, followup: () => {}, session: { header: { cwd } } },
        dispose: async () => {},
      }),
      resume: async () => { throw new Error('resume not available in the host-free gate') },
      turnBoundaryOf: () => ({ openTurnStartSeq: null, lastTurn: 0 }),
    },
    sessions: { get: () => ({ seq: 0 }) },
    // R62: the fresh branch needs a route.
    get: (name) => (name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'host', model: 'host-default' }) } : undefined),
  }
  const seen = []
  const result = await runDispatch(
    { ctx, store, logger, createMessage: (input) => { seen.push(input); return input } },
    { topicSetId: 'ts-r25', task: 'R25 置顶形态验证任务' },
    { agent: { id: 'hub-r25', session: { header: { cwd } } } },
  )
  assert.equal(result.status, 'dispatched')
  assert.equal(seen.length, 1, 'the branch is woken once')
  assert.equal(seen[0].source.kind, 'user',
    'the dispatch input records as user → lastPromptAt advances → the branch sorts to the top')
  // R32 需求③: the form marker is additive — recency still keys off kind 'user'.
  assert.equal(seen[0].source.form, 'supermemory-dispatch', 'R32 card marker on the dispatch input')
  assert.equal(seen[0].source.fromSessionId, 'hub-r25', 'card source id is the dispatching hub session')
  ok('R25-2 派发输入实测：runDispatch 交给分支的消息 source.kind=user（R32 卡片标记，recency 不变）')
}

// ---- R7: 重启后分支会话恢复（branch-restore：从持久台账重建分支注册表）----
// 插件重启后 branchHandles 从空开始，而启动路径里只有 reconcile 会 resume 分支
// （且只针对 queued/dispatched 且无执行痕迹的行）。R7 锁定新的启动恢复路径：
// 收集器只汇总真正的分支会话；恢复只 attach 绝不 dispose/投递；失败不丢台账。
const { collectBranchRestoreTargets, restoreBranchSessions, renderBranchRestoreSummary } = await import('../src/branch-restore.ts')

{
  // R7-1: 收集器汇总成员 + 派发台账里的分支会话；话题集 root 成员（session-*
  // 中枢会话）与非插件 id 的派发行都不是分支；成员事实优先；按活动倒序。
  const stale = now - 3600000
  const store = fakeStore({
    topicsets: [
      ['ts-r7a', {
        workspaceKey: 'ws', title: '话题甲', summary: '', keywords: [], status: 'active',
        members: [
          { sessionId: 'branch-r7a', kind: 'root', title: '分支甲', summary: '', status: 'live', lastActiveAt: now - 1000 },
          { sessionId: 'session-r7hub', kind: 'root', title: '中枢', summary: '', status: 'live', lastActiveAt: now },
        ],
        createdAt: stale, updatedAt: stale, lastActiveAt: stale,
      }],
      ['ts-r7b', {
        workspaceKey: 'ws', title: '话题乙', summary: '', keywords: [], status: 'active',
        members: [
          { sessionId: 'fork-r7b', kind: 'fork', title: '', summary: '', status: 'live', lastActiveAt: now - 5000 },
        ],
        createdAt: stale, updatedAt: stale, lastActiveAt: stale,
      }],
    ],
    dispatches: [
      ['dsp-r7a', { topicSetId: 'ts-r7a', branchSessionId: 'branch-r7a', task: '任务甲', hubSessionId: 'hub-1', startSeq: 0, status: 'delivered', createdAt: stale, updatedAt: now - 1000 }],
      ['dsp-r7b', { topicSetId: 'ts-r7b', branchSessionId: 'fork-r7b', task: '任务乙（续）', hubSessionId: 'hub-2', startSeq: 0, status: 'interrupted', createdAt: stale, updatedAt: now - 5000 }],
      ['dsp-r7c', { topicSetId: 'ts-r7b', branchSessionId: 'session-r7hub', task: '派到中枢', hubSessionId: 'hub-2', startSeq: 0, status: 'delivered', createdAt: stale, updatedAt: now - 50 }],
    ],
  })
  const targets = collectBranchRestoreTargets(store)
  assert.deepEqual(targets.map((t) => t.sessionId), ['branch-r7a', 'fork-r7b'],
    'branch members + plugin-minted dispatch rows are collected; a hub root member is not a branch')
  assert.equal(targets[0].memberTitle, '分支甲', 'member facts win over dispatch-only facts')
  assert.equal(targets[0].task, '任务甲', 'the dispatch task rides along')
  assert.equal(targets[0].topicSetId, 'ts-r7a')
  assert.equal(targets[1].task, '任务乙（续）', 'a fork member inherits its dispatch task')
  assert.equal(targets[1].topicTitle, '话题乙')
  assert.deepEqual(collectBranchRestoreTargets(undefined), [], 'no store yields no targets')
  ok('R7-1 收集器：成员 + 派发台账汇总分支会话（root 成员/非插件 id 排除，成员事实优先）')
}

{
  // R7-2: 恢复路径——已 live 的直接采用；死掉的经 agents.resume 重连并登记
  // branchHandles；绝不 dispose、绝不投递；成员状态刷新为 live。
  const stale = now - 3600000
  const store = fakeStore({
    topicsets: [['ts-r7c', {
      workspaceKey: 'ws', title: '话题丙', summary: '', keywords: [], status: 'active',
      members: [
        { sessionId: 'branch-r7live', kind: 'root', title: '在线分支', summary: '', status: 'idle', lastActiveAt: now - 60000 },
        { sessionId: 'branch-r7dead', kind: 'root', title: '', summary: '', status: 'idle', lastActiveAt: now - 60000 },
      ],
      createdAt: stale, updatedAt: stale, lastActiveAt: stale,
    }]],
    dispatches: [
      ['dsp-r7live', { topicSetId: 'ts-r7c', branchSessionId: 'branch-r7live', task: '任务丙', hubSessionId: 'hub', startSeq: 0, status: 'delivered', createdAt: stale, updatedAt: stale }],
      ['dsp-r7dead', { topicSetId: 'ts-r7c', branchSessionId: 'branch-r7dead', task: '任务丁', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', createdAt: stale, updatedAt: stale }],
    ],
  })
  const liveAgent = { id: 'branch-r7live', followup: () => { throw new Error('restore must not wake a branch') } }
  const resumed = []
  const disposed = []
  const ctx = {
    get: (key) => (key === 'agents' ? {
      get: (id) => (id === 'branch-r7live' ? liveAgent : undefined),
      resume: async (options) => {
        resumed.push(options.resumeSessionId)
        return { agent: { id: options.resumeSessionId }, dispose: async () => { disposed.push(options.resumeSessionId) } }
      },
    } : undefined),
    sessions: { get: () => undefined },
  }
  const outcome = await restoreBranchSessions({ ctx, store, logger })
  assert.deepEqual(resumed, ['branch-r7dead'], 'only the dead branch is resumed')
  assert.deepEqual(outcome.live, ['branch-r7live'], 'a live branch is adopted as-is')
  assert.deepEqual(outcome.resumed, ['branch-r7dead'])
  assert.equal(branchHandles.has('branch-r7dead'), true, 'the reconnected handle is registered again')
  assert.deepEqual(disposed, [], 'restore never disposes a session (只 attach)')
  assert.equal(store.topicsets.get('ts-r7c').members.find((m) => m.sessionId === 'branch-r7dead').status, 'live',
    'the restored member is marked live')
  assert.equal(store.topicsets.get('ts-r7c').members.find((m) => m.sessionId === 'branch-r7live').status, 'live',
    'the adopted live member stays live')
  assert.ok(store.topicsets.get('ts-r7c').members.find((m) => m.sessionId === 'branch-r7dead').title.length > 0,
    'an unnamed member is titled from the ledger on restore')
  assert.ok(renderBranchRestoreSummary(outcome).includes('resumed 1'), 'the summary names the resumed count')
  branchHandles.delete('branch-r7dead')
  ok('R7-2 恢复路径：live 采用 / 死分支 agents.resume 重连并登记 handle（不 dispose 不投递）')
}

{
  // R7-3: 恢复失败不丢会话——resume 抛错记 failed、成员标记 idle（live 计数
  // 如实），台账原样保留（memory_resume/面板后续仍可续接）。
  const stale = now - 3600000
  const store = fakeStore({
    topicsets: [['ts-r7d', {
      workspaceKey: 'ws', title: '话题丁', summary: '', keywords: [], status: 'active',
      members: [
        { sessionId: 'branch-r7gone', kind: 'root', title: '丢失分支', summary: '', status: 'live', lastActiveAt: now - 60000 },
      ],
      createdAt: stale, updatedAt: stale, lastActiveAt: stale,
    }]],
    dispatches: [
      ['dsp-r7gone', { topicSetId: 'ts-r7d', branchSessionId: 'branch-r7gone', task: '任务戊', hubSessionId: 'hub', startSeq: 0, status: 'interrupted', createdAt: stale, updatedAt: stale }],
    ],
  })
  const ctx = {
    get: (key) => (key === 'agents' ? {
      get: () => undefined,
      resume: async () => { throw new Error('session log gone') },
    } : undefined),
  }
  const outcome = await restoreBranchSessions({ ctx, store, logger })
  assert.deepEqual(outcome.resumed, [], 'an unrecoverable branch is not resumed')
  assert.equal(outcome.failed.length, 1)
  assert.equal(outcome.failed[0].sessionId, 'branch-r7gone')
  assert.equal(store.topicsets.get('ts-r7d').members[0].status, 'idle',
    'an unrecoverable branch is marked idle so the live count stays truthful')
  assert.equal(store.dispatches.get('dsp-r7gone').status, 'interrupted',
    'the ledger row is untouched — memory_resume can still continue it later')
  ok('R7-3 恢复失败不丢会话：failed 记录 + 成员 idle + 台账原样（后续可续跑）')
}

{
  // R7-4: 宿主没有 agents 缝隙（minimal profile）时全部跳过，不炸不抛。
  const stale = now - 3600000
  const store = fakeStore({
    topicsets: [['ts-r7e', {
      workspaceKey: 'ws', title: '话题戊', summary: '', keywords: [], status: 'active',
      members: [
        { sessionId: 'branch-r7e', kind: 'root', title: '分支戊', summary: '', status: 'live', lastActiveAt: now - 60000 },
      ],
      createdAt: stale, updatedAt: stale, lastActiveAt: stale,
    }]],
    dispatches: [
      ['dsp-r7e', { topicSetId: 'ts-r7e', branchSessionId: 'branch-r7e', task: '任务己', hubSessionId: 'hub', startSeq: 0, status: 'delivered', createdAt: stale, updatedAt: stale }],
    ],
  })
  const outcome = await restoreBranchSessions({ ctx: { get: () => undefined }, store, logger })
  assert.deepEqual(outcome.resumed, [])
  assert.deepEqual(outcome.failed, [])
  assert.deepEqual(outcome.skipped, ['branch-r7e'], 'without the agents seam every target is skipped, not failed')
  ok('R7-4 无 agents 缝隙：全部跳过（台账仍可在面板/管理台枚举）')
}

{
  // R7-5: a branch restored after a restart keeps its recorded capability profile
  // (a read-only branch must not come back unrestricted).
  const stale = now - 3600000
  const store = fakeStore({
    topicsets: [['ts-r7f', {
      workspaceKey: 'ws', title: '话题己', summary: '', keywords: [], status: 'active',
      members: [
        { sessionId: 'branch-r7f-read', kind: 'root', title: '只读分支', summary: '', status: 'idle', lastActiveAt: now - 60000, capability: 'read' },
        { sessionId: 'branch-r7f-plain', kind: 'root', title: '无档位分支', summary: '', status: 'idle', lastActiveAt: now - 60000 },
      ],
      createdAt: stale, updatedAt: stale, lastActiveAt: stale,
    }]],
    dispatches: [
      ['dsp-r7f-read', { topicSetId: 'ts-r7f', branchSessionId: 'branch-r7f-read', task: '只读任务', hubSessionId: 'hub', startSeq: 0, status: 'delivered', capability: 'read', createdAt: stale, updatedAt: stale }],
      ['dsp-r7f-plain', { topicSetId: 'ts-r7f', branchSessionId: 'branch-r7f-plain', task: '普通任务', hubSessionId: 'hub', startSeq: 0, status: 'delivered', createdAt: stale, updatedAt: stale }],
    ],
  })
  const restrictCalls = []
  const resumeSeen = []
  const ctx = {
    get: (key) => (key === 'agents' ? {
      get: () => undefined,
      resume: async (options) => {
        resumeSeen.push(options.resumeSessionId)
        const agent = { id: options.resumeSessionId, session: { id: options.resumeSessionId, header: { cwd: 'ws' }, append: () => {} } }
        if (typeof options.setup === 'function') {
          await options.setup({
            get: (n) => (n === 'tools' ? { restrict: (f) => { restrictCalls.push({ id: options.resumeSessionId, deny: [...(f.deny ?? [])] }); return () => {} }, registrations: { getAll: () => [{ name: 'read' }, { name: 'write' }, { name: 'pwsh' }, { name: 'edit' }] } } : undefined),
            tools: { restrict: (f) => { restrictCalls.push({ id: options.resumeSessionId, deny: [...(f.deny ?? [])] }); return () => {} }, registrations: { getAll: () => [{ name: 'read' }, { name: 'write' }, { name: 'pwsh' }, { name: 'edit' }] } },
          }, agent)
        }
        return { agent, dispose: async () => {} }
      },
    } : undefined),
    sessions: { get: () => undefined },
  }
  const outcome = await restoreBranchSessions({ ctx, store, logger })
  assert.deepEqual(resumeSeen.sort(), ['branch-r7f-plain', 'branch-r7f-read'], 'both dead branches are resumed')
  assert.equal(outcome.resumed.length, 2)
  const readRestrict = restrictCalls.filter((c) => c.id === 'branch-r7f-read')
  assert.equal(readRestrict.length, 1, 'the read branch gets its recorded capability restriction on restore')
  assert.ok(readRestrict[0].deny.includes('write') && readRestrict[0].deny.includes('pwsh'), 'read profile denies write/pwsh on restore')
  assert.ok(!readRestrict[0].deny.includes('read'), 'read profile keeps read')
  const plainRestrict = restrictCalls.filter((c) => c.id === 'branch-r7f-plain')
  assert.equal(plainRestrict.length, 0, 'a branch with no recorded capability stays unrestricted on restore')
  branchHandles.delete('branch-r7f-read')
  branchHandles.delete('branch-r7f-plain')
  ok('R7-5 恢复携带能力：有记录档位的分支 restore 时重新施加 read 限制；无档位分支保持不限制')
}

{
  // R22 需求④⑤: 记忆集合 + 条目。这里守两件事：
  //  (a) 工具契约——模型只看得到 parameters/description，模型写 collection、
  //      读 collectionTitle 的前提是声明存在；
  //  (b) 数据模型——集合表声明在 store/domain 里、条目的 collectionId 是**可选**字段
  //      （旧扁平记忆与 panel/webui/maintenance 的写路径不能被破坏）。
  const toolsSource = readFileSync(new URL('../src/tools.ts', import.meta.url), 'utf8')
  const rememberStart = toolsSource.indexOf("name: 'memory_remember'")
  assert.ok(rememberStart > 0, 'memory_remember 定义存在')
  const rememberOutput = toolsSource.indexOf('output:', rememberStart)
  const rememberDecl = toolsSource.slice(rememberStart, rememberOutput)
  assert.match(rememberDecl, /记忆集合/, 'remember 描述说明集合层')
  assert.match(rememberDecl, /collection:\s*\{\s*type: 'string'/, 'parameters 声明 collection（集合标题）')
  assert.match(rememberDecl, /collectionId:\s*\{\s*type: 'string'/, 'parameters 声明 collectionId')
  const rememberOutDecl = toolsSource.slice(rememberOutput, toolsSource.indexOf("name: 'memory_recall'", rememberOutput))
  assert.match(rememberOutDecl, /collectionTitle:\s*\{\s*type: 'string'/, 'output 回执带 collectionTitle')
  assert.match(rememberOutDecl, /collectionTier:/, 'output 回执带复用档位')
  // R27 需求④.2/④.3: 一条写入可拆成多条原子记忆；集合归属可由模型判定。
  assert.match(rememberDecl, /大模型在候选集合中判定/, 'remember 描述说明模型判定集合归属')
  assert.match(rememberDecl, /整形为多条原子记忆/, 'remember 描述说明原子拆分')
  assert.match(rememberOutDecl, /split:\s*\{\s*type: 'integer'/, 'output 回执带拆分数')
  assert.match(rememberOutDecl, /entries:\s*\{\s*type: 'array'/, 'output 回执带逐条 entries')
  assert.match(rememberOutDecl, /'llm'/, 'collectionTier 枚举含 llm（模型判定档位）')
  const recallStart = toolsSource.indexOf("name: 'memory_recall'")
  const recallOutput = toolsSource.indexOf('output:', recallStart)
  const recallDecl = toolsSource.slice(recallStart, recallOutput)
  assert.match(recallDecl, /两级检索/, 'recall 描述说明两级检索')
  const recallOutDecl = toolsSource.slice(recallOutput, recallOutput + 4000)
  assert.match(recallOutDecl, /collections:\s*\{\s*type: 'array'/, 'recall output 声明 collections')
  assert.match(recallOutDecl, /collectionTitle:/, 'recall item 带集合标题')

  const schemaSource = readFileSync(new URL('../src/schema.ts', import.meta.url), 'utf8')
  assert.match(schemaSource, /memory_collections: sd\.domainTable|memory_collections: memoryCollections/, 'schema 返回 memory_collections 表')
  assert.match(schemaSource, /collectionId: z\.string\(\)\.optional\(\)/, '条目的 collectionId 是可选字段（旧记录/其他写路径兼容）')
  const storeSource = readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8')
  assert.match(storeSource, /memoryCollections: Table<MemoryCollection>/, 'store 暴露 memoryCollections 访问器')
  assert.match(storeSource, /memory_collections: sd\.domainTable/, 'domain 注册记忆集合表')
  ok('R22-7 记忆集合契约：remember/recall 参数与输出声明 + 集合表注册 + collectionId 可选兼容')
}

{
  // R22 需求⑤（写入侧回归）：连续两条同主题结论只应有一个集合——第二条复用第一条
  // 建出来的集合，而不是每写一条就新开一个。
  const { resolveCollectionForEntry, listCollections, migrateFlatMemories } = await import('../src/memory-collections.ts')
  const WS = 'ws'
  const collectionsTable = table()
  const memoriesTable = table()
  const store = { memories: memoriesTable, memoryCollections: collectionsTable }
  const first = await resolveCollectionForEntry(store, WS,
    { title: 'git 同步 约定', keywords: ['git', '同步', '推送'], text: '用 pnpm git:sync' }, { now })
  assert.ok(!('error' in first) && first.created, '第一条结论新建集合')
  const second = await resolveCollectionForEntry(store, WS,
    { title: 'git 同步 的凭据', keywords: ['git', '同步', '凭据'], text: '先清 helper 再用 store' }, { now })
  assert.ok(!('error' in second))
  assert.equal(second.created, false, '第二条复用已有集合（需求⑤）')
  assert.equal(second.collectionId, first.collectionId, '两条结论落在同一集合')
  assert.equal(listCollections(store, WS).length, 1, '同主题连续写入不新开集合')

  // 迁移后写入：旧条目被迁移进集合，新条目命中该集合而不是另开。
  await memoriesTable.put('legacy', {
    workspaceKey: WS, title: 'git 推送 要清 helper', text: '旧结论：推送前清 helper', keywords: ['git', '推送'],
    sourceSessionId: 's', sourceSeq: 1, status: 'active', createdAt: now, updatedAt: now,
  })
  const migrated = await migrateFlatMemories(store, WS, now)
  assert.equal(migrated.entries, 1, '旧条目被迁入集合')
  const third = await resolveCollectionForEntry(store, WS,
    { title: 'git 推送 的凭据顺序', keywords: ['git', '推送', 'helper'], text: '先清 helper' }, { now })
  assert.ok(!('error' in third))
  assert.equal(third.created, false, '迁移后的旧集合也能被新结论复用')
  assert.equal(third.collectionId, memoriesTable.get('legacy').collectionId, '新结论进旧条目所在集合')
  ok('R22-8 集合复用回归：同主题连续写入 + 迁移后的旧集合都可复用（不新开集合）')
}

{
  // R29 需求①: 「新会话」 must not be a dead click. The client entry creates the
  // hub session and hands the receipt to the panel through this signal module.
  // The panel is often NOT mounted when the host call resolves (selectPanel
  // mounts it a beat later), so the pending slot is the contract that makes the
  // receipt survive that race — and it must be drained exactly once.
  const { publishHubReceipt, subscribeHubReceipt, takePendingHubReceipt } =
    await import('../src/client/open-dispatch.ts')
  assert.equal(takePendingHubReceipt(), undefined, 'nothing pending before the first receipt')
  publishHubReceipt({ id: 'session-a', message: '已创建中枢会话。', kind: 'hub' })
  assert.deepEqual(takePendingHubReceipt(), { id: 'session-a', message: '已创建中枢会话。', kind: 'hub' },
    'a receipt published with no listener is kept for the next panel mount')
  assert.equal(takePendingHubReceipt(), undefined, 'the pending receipt is drained exactly once')

  const seen = []
  const unsubscribe = subscribeHubReceipt((receipt) => seen.push(receipt))
  publishHubReceipt({ id: 'session-b', message: '已创建中枢会话。', kind: 'hub' })
  unsubscribe()
  publishHubReceipt({ id: 'session-c', message: '已创建中枢会话。', kind: 'hub' })
  assert.deepEqual(seen.map((row) => row.id), ['session-b'], 'a live listener sees publishes, an unsubscribed one does not')
  assert.deepEqual(takePendingHubReceipt(), { id: 'session-c', message: '已创建中枢会话。', kind: 'hub' },
    'after the last listener unsubscribes a receipt is kept pending again')
  ok('R29-1 新会话回执信号：无监听时留待下次挂载、只消费一次、退订后回到 pending')
}

// ---- R56: 上下文注入卡标题统一（注册表 + 命名约定 + 旧标题归零） ----
{
  const { injectionTitle, injectionLabel, injectionTitles, INJECTION_TITLES, INJECTION_TITLE_PATTERN } = await import('../src/injection-titles.ts')
  const { renderCard } = await import('../src/route.ts')
  const { renderRecallCard } = await import('../src/recall.ts')
  const { renderRepeatCard } = await import('../src/inrequest.ts')
  const { renderHubBranchesCard } = await import('../src/hub-branches.ts')
  const { renderCapabilityIndex } = await import('../src/capability.ts')
  const { HUB_ROLE_TEXT } = await import('../src/hub-role-text.ts')
  const { charCount } = await import('../src/clip.ts')
  const { readFileSync: readR56, readdirSync: readdirR56 } = await import('node:fs')
  const { join: joinR56 } = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const NL = String.fromCharCode(10)
  const firstLine = (text) => String(text).split(NL)[0]

  // R56-1 四张注入卡标题精确匹配（含方括号）；话题候选归入「相关话题」族
  const EXPECTED = {
    topic: '[supermemory-相关话题]',
    memory: '[supermemory-相关记忆]',
    branch: '[supermemory-相关分支会话]',
    capability: '[supermemory-相关能力]',
    topicCandidate: '[supermemory-相关话题候选]',
  }
  for (const kind of Object.keys(EXPECTED)) {
    assert.equal(injectionTitle(kind), EXPECTED[kind], 'R56: ' + kind + ' renders the registered title')
  }
  assert.equal(injectionTitle('topicCandidate').startsWith(EXPECTED.topic.slice(0, -1)), true,
    'R56: 相关话题候选 belongs to the 相关话题 family')
  ok('R56-1 四张注入卡标题精确匹配：[supermemory-相关话题]/相关记忆/相关分支会话/相关能力（+ 相关话题候选子卡）')

  // R56-2 注册表约定：全部标题匹配 ^[supermemory-(相关.+|[a-z][a-z-]*)]$、唯一、裸名无方括号
  const registry = injectionTitles()
  assert.ok(registry.length >= 9, 'R56: the registry covers every injection card (>= 9 kinds)')
  assert.equal(new Set(registry.map((row) => row.title)).size, registry.length, 'R56: registered titles are unique')
  for (const row of registry) {
    assert.match(row.title, INJECTION_TITLE_PATTERN, 'R56: ' + row.title + ' follows the convention')
    assert.equal(row.title.startsWith('[supermemory-') && row.title.endsWith(']'), true, 'R56: bracketed + prefixed')
  }
  for (const kind of Object.keys(INJECTION_TITLES)) {
    const raw = INJECTION_TITLES[kind]
    assert.equal(raw.includes('[') || raw.includes(']'), false, 'R56: the raw name carries no brackets: ' + kind)
    assert.equal(injectionTitle(kind), '[' + raw + ']', 'R56: injectionTitle wraps the raw name: ' + kind)
  }
  ok('R56-2 注册表约定：所有标题匹配 ^[supermemory-(相关.+|[a-z][a-z-]*)]$、唯一、裸名无方括号')

  // R56-3 渲染路径都通过 injectionTitle：产物首行就是注册标题（含极小预算降级态）
  const item = { memoryId: 'm-r56', title: 'R56 结论', text: '构建走 pnpm build', score: 3, createdAt: 1, keywords: ['构建'] }
  assert.equal(firstLine(renderCard({ title: '话题甲', summary: '梗概', members: [] })), injectionTitle('topic') + ' 话题甲')
  assert.equal(firstLine(renderRecallCard([item], 'plain', [])), injectionTitle('memory'))
  assert.equal(firstLine(renderRecallCard([item], 'gentle', [])), injectionTitle('memory'))
  assert.equal(firstLine(renderRecallCard([item], 'gentle', [], { budget: 80 })), injectionTitle('memory'))
  const repeatTiny = renderRepeatCard([item], 'gentle', '', { budget: 80 })
  assert.equal(firstLine(renderRepeatCard([item], 'plain', '')), injectionTitle('memoryRepeat'))
  assert.equal(firstLine(repeatTiny), injectionTitle('memoryRepeat'))
  assert.ok(charCount(repeatTiny) <= 80, 'R56 x R47: the tiny repeat card stays inside its budget')
  const branchRows = [{ branchSessionId: 'b-r56', title: '分支甲', status: 'working', topicSetTitle: '话题甲', lastActivityAt: 1, tags: [], hubs: ['h'], shared: false, dispatches: 1 }]
  assert.equal(renderHubBranchesCard(branchRows, { now: 2 }).startsWith(injectionTitle('branch') + ' '), true)
  const capCard = renderCapabilityIndex([{ name: 'r56-cap', title: 'R56 能力', description: '当需要 R56 时加载', entry: 'echo x', runnable: true, enabled: true, kind: 'capability', status: 'active' }], {})
  assert.equal(capCard.text.startsWith(injectionTitle('capability')), true, 'R56: the capability index uses the registered title')
  assert.equal(firstLine(HUB_ROLE_TEXT), injectionTitle('hubRole'), 'R56: the hub role prompt uses the registered title')
  const resumeSrc = readR56(new URL('../src/resume.ts', import.meta.url), 'utf8')
  assert.ok(resumeSrc.includes("injectionTitle('notice')"), 'R56: the interrupt notice uses the registered title')
  ok('R56-3 渲染路径：六类卡 + 中枢角色提示 + 中断公告都从注册表取标题（含极小预算降级态）')

  // R56-4 旧标题归零 + 禁止渲染处手写标题：扫描 src/ 与构建产物 lib/
  const OLD_TITLES = [
    '[SuperMemory 话题集]', '[SuperMemory 话题提示]', '[SuperMemory 相关记忆]',
    '[SuperMemory 相关记忆 · 过程内补充]', '[SuperMemory 可用能力]',
    '[supermemory 关联分支]', '[SuperMemory 中枢会话]', '[SuperMemory 记忆]', '[SuperMemory]',
  ]
  const TRANSPORT_PREFIXES = [
    'supermemory-relay', 'supermemory-group-relay', 'supermemory-dispatch', 'supermemory-resume',
    'supermemory-questions', 'supermemory-panel-reply', 'supermemory-topic-set',
  ]
  const walk = (dir) => readdirR56(dir, { withFileTypes: true })
    .flatMap((entry) => entry.isDirectory() ? walk(joinR56(dir, entry.name)) : [joinR56(dir, entry.name)])
  const srcRoot = fileURLToPath(new URL('../src/', import.meta.url))
  const srcFiles = walk(srcRoot).filter((path) => path.endsWith('.ts') || path.endsWith('.tsx'))
  for (const path of srcFiles) {
    const text = readR56(path, 'utf8')
    for (const old of OLD_TITLES) {
      assert.equal(text.includes(old), false, 'R56: old title ' + old + ' was left in ' + path)
    }
    if (path.endsWith('injection-titles.ts')) continue // the registry names every title by definition
    let at = text.indexOf('[supermemory-')
    while (at >= 0) {
      const close = text.indexOf(']', at)
      const token = text.slice(at, close < 0 ? at + 48 : close + 1)
      const allowed = TRANSPORT_PREFIXES.some((prefix) => token.startsWith('[' + prefix))
      assert.equal(allowed, true, 'R56: hand-written card title is banned in ' + path + ': ' + token)
      at = text.indexOf('[supermemory-', at + 1)
    }
  }
  // R30/D1: route no longer renders a card itself — the shared decision layer
  // (topicset-plan.ts) renders the registered title; route/attachRoute keeps the
  // registered source kinds (checked by R57 below).
  for (const name of ['topicset-plan.ts', 'recall.ts', 'inrequest.ts', 'hub-branches.ts', 'capability/index-doc.ts', 'hub-role-text.ts', 'index.ts', 'resume.ts']) {
    const text = readR56(joinR56(srcRoot, name), 'utf8')
    assert.ok(/from '\.\.?\/injection-titles\.ts'/.test(text), 'R56: ' + name + ' imports the title registry')
    assert.ok(text.includes('injectionTitle('), 'R56: ' + name + ' renders through injectionTitle')
  }
  const libRoot = fileURLToPath(new URL('../lib/', import.meta.url))
  const libFiles = walk(libRoot).filter((path) => path.endsWith('.js'))
  assert.ok(libFiles.length > 0, 'R56: lib/ is built (run pnpm build before smoke)')
  const libText = libFiles.map((path) => readR56(path, 'utf8')).join(NL)
  for (const old of OLD_TITLES) {
    assert.equal(libText.includes(old), false, 'R56: the built product still carries ' + old + ' — run pnpm build first')
  }
  // R57: the bracketed title is composed at runtime ('[' + label + ']'), so the
  // durable literal in the bundle is the registered LABEL — assert that.
  for (const label of [injectionLabel('topic'), injectionLabel('memory'), injectionLabel('branch'), injectionLabel('capability')]) {
    assert.equal(libText.includes(label), true, 'R56/R57: the built product carries the registered label ' + label + ' — run pnpm build first')
  }
  ok('R56-4 旧标题归零：src/ 无旧标题、渲染处无手写 [supermemory- 标题（传输前缀白名单）、构建产物同步新标题')
}


// ---- R57: 卡片标题（宿主「上下文注入 <label>」）按内容区分，label 与首行同源 ----
{
  const {
    injectionLabel, injectionTitle, injectionTitles, INJECTION_TITLES,
    INJECTION_LABEL_PATTERN,
  } = await import('../src/injection-titles.ts')
  const { injectionSource } = await import('../src/source.ts')
  const { isDispatchInput } = await import('../src/observe.ts')
  const { readFileSync: readR57 } = await import('node:fs')
  const { join: joinR57 } = await import('node:path')
  const { fileURLToPath: urlR57 } = await import('node:url')

  // R57-1 每类注入的卡片 label（= source.kind）精确匹配注册表裸名
  const EXPECTED_LABELS = {
    memory: 'supermemory-相关记忆',
    memoryRepeat: 'supermemory-相关记忆补充',
    topic: 'supermemory-相关话题',
    topicCandidate: 'supermemory-相关话题候选',
    branch: 'supermemory-相关分支会话',
    capability: 'supermemory-相关能力',
    hubRole: 'supermemory-hub-role',
    pluginPrompt: 'supermemory-plugin-prompt',
    notice: 'supermemory-notice',
  }
  assert.deepEqual(Object.keys(INJECTION_TITLES).sort(), Object.keys(EXPECTED_LABELS).sort(),
    'R57: every registered kind is covered by the label contract')
  for (const [kind, label] of Object.entries(EXPECTED_LABELS)) {
    assert.equal(injectionLabel(kind), label, 'R57: the card label of ' + kind)
    assert.match(injectionLabel(kind), INJECTION_LABEL_PATTERN, 'R57: ' + kind + ' label follows the convention')
    assert.equal(injectionLabel(kind).includes('[') || injectionLabel(kind).includes(']'), false,
      'R57: the label carries no brackets (the host adds the 上下文注入 prefix)')
    assert.equal(injectionTitle(kind), '[' + label + ']', 'R57: the content header wraps the SAME label')
  }
  assert.equal(new Set(Object.values(EXPECTED_LABELS)).size, Object.keys(EXPECTED_LABELS).length,
    'R57: every injection has a distinct card label')
  ok('R57-1 九类注入的卡片 label 精确匹配注册表裸名（label 与内容首行同源、彼此唯一、无方括号）')

  // R57-2 注入 source 的 kind 就是 label：宿主按 source.kind 渲染卡片标题
  for (const kind of Object.keys(INJECTION_TITLES)) {
    const source = injectionSource(kind)
    assert.equal(source.kind, injectionLabel(kind), 'R57: source.kind is the card label for ' + kind)
  }
  const recallSource = injectionSource('memory', { form: 'recall' })
  assert.equal(recallSource.kind, 'supermemory-相关记忆')
  assert.equal(recallSource.form, 'recall')
  const noticeLike = injectionSource('branch')
  assert.equal(noticeLike.form, undefined, 'R57: no notice form → the host appends no summary segment')
  assert.equal(Object.keys(noticeLike).length, 1, 'R57: a branch card source carries only its label')
  const item57 = { memoryId: 'm-r57', title: 'R57 结论', text: '注入卡标题按内容区分', score: 3, createdAt: 1, keywords: ['注入'] }
  const { renderRecallCard } = await import('../src/recall.ts')
  assert.equal(String(renderRecallCard([item57], 'plain', [])).split(String.fromCharCode(10))[0], injectionTitle('memory'),
    'R57: the recall card first line is the same label the host shows')
  const { renderHubBranchesCard } = await import('../src/hub-branches.ts')
  const branchCard57 = renderHubBranchesCard([{ branchSessionId: 'b-r57', title: '分支甲', status: 'working', topicSetTitle: '话题甲', lastActivityAt: 1, tags: [], hubs: ['h'], shared: false, dispatches: 1 }], { now: 2 })
  assert.equal(branchCard57.split(String.fromCharCode(10))[0].startsWith(injectionTitle('branch')), true,
    'R57: the branch card first line is the branch label')
  assert.equal(branchCard57.startsWith(injectionTitle('branch') + ' '), true)
  const msg = (source) => ({ id: 'u', role: 'user', content: [{ type: 'text', text: 'x' }], source })
  for (const kind of ['memory', 'memoryRepeat', 'topic', 'topicCandidate']) {
    assert.equal(isDispatchInput(msg(injectionSource(kind, { form: 'recall' }))), false,
      'R57: a label-kind card is never a dispatch input (' + kind + ')')
  }
  assert.equal(isDispatchInput(msg(injectionSource('branch'))), false,
    'R57: a label-kind notice card is never a dispatch input')
  ok('R57-2 注入 source.kind = 卡片 label：与内容首行同一注册项；label 卡不会被当成派发输入')

  // R57-3 注入调用参数（不是只看内容首行）：渲染处必须按卡传 kind，且不得手写 kind
  const srcRoot57 = urlR57(new URL('../src/', import.meta.url))
  const read57 = (name) => readR57(joinR57(srcRoot57, name), 'utf8')
  const prestepSrc = read57('prestep.ts')
  const routeSrc = read57('route.ts')
  // The injection CALL PARAMETERS (not just the content): each card site names
  // its registered kind, and one shared builder turns it into source.kind.
  for (const [call, what] of [
    ["build(card, 'memory')", 'opening recall card'],
    ["build(text, 'memoryRepeat')", 'in-process repeat card'],
    ["buildNotice(branchesCard, 'branch')", 'hub branch card'],
    ["buildNotice(capabilityCard, 'capability')", 'capability index card'],
  ]) {
    assert.ok(prestepSrc.includes(call), 'R57: prestep passes the ' + what + ' kind (' + call + ')')
  }
  assert.ok(prestepSrc.includes('injectionSource(kind'), 'R57: prestep builds every card source through the registry helper')
  for (const kind of ['topic', 'topicCandidate']) {
    assert.ok(routeSrc.includes("injectionSource('" + kind + "'"),
      'R57: route passes the ' + kind + ' kind into the card source')
  }
  for (const [name, text] of [['prestep.ts', prestepSrc], ['route.ts', routeSrc]]) {
    assert.equal(text.includes("kind: 'supermemory'"), false,
      'R57: ' + name + ' must not hand-write kind: supermemory as a card label')
    assert.ok(text.includes("from './source.ts'"), 'R57: ' + name + ' builds sources through the registry helper')
  }
  assert.equal(prestepSrc.includes("form: 'notice'"), false,
    'R57: the notice cards no longer carry the summary-bearing form (title shows the label alone)')
  ok('R57-3 渲染接线：prestep 传 memory/memoryRepeat/branch/capability、route 传 topic/topicCandidate，且不再手写 supermemory kind')

  // R57-4 旧卡片标题归零：旧公告 summary 不再出现在产品面（测试期望串与历史文档除外）
  const { readdirSync: readdir57 } = await import('node:fs')
  const walk57 = (dir) => readdir57(dir, { withFileTypes: true })
    .flatMap((entry) => entry.isDirectory() ? walk57(joinR57(dir, entry.name)) : [joinR57(dir, entry.name)])
  const productFiles = [
    ...walk57(srcRoot57).filter((path) => path.endsWith('.ts') || path.endsWith('.tsx')),
    ...walk57(urlR57(new URL('../lib/', import.meta.url))).filter((path) => path.endsWith('.js')),
  ]
  const OLD_LABELS = ['SuperMemory 中枢分支概览']
  for (const path of productFiles) {
    const text = readR57(path, 'utf8')
    for (const old of OLD_LABELS) {
      assert.equal(text.includes(old), false, 'R57: old card title segment ' + old + ' was left in ' + path)
    }
  }
  const libText57 = productFiles.filter((path) => path.endsWith('.js'))
    .map((path) => readR57(path, 'utf8')).join(String.fromCharCode(10))
  for (const label of ['supermemory-相关记忆', 'supermemory-相关分支会话', 'supermemory-相关能力']) {
    assert.equal(libText57.includes(label), true, 'R57: the built product labels a card ' + label + ' — run pnpm build first')
  }
  ok('R57-4 旧卡片标题归零：src/ 与 lib/ 无「SuperMemory 中枢分支概览」，构建产物带新标签')
}

// ---- Panel UX optimizations: honest topic-set statuses, branch detail & failure diagnosis, rail hub selection ----
{
  const { isRailCurrent } = await import('../src/rail-selection.ts')
  const { topicSetViewOf, getBranchDetail, ignoreBranchFailure, explainFailureReason } = await import('../src/panel/sessions.ts')
  const { branchHealth, branchLedgerFacts } = await import('../src/branch-purpose.ts')
  const { openModelBlockingQuestion } = await import('../src/questions.ts')
  const { workspaceKeyOf } = await import('../src/store.ts')

  // 1) Rail selection highlights the explicitly selected hub in { kind: 'hub', id }
  assert.equal(isRailCurrent({ kind: 'hub', id: 'hub-b' }, 'hub-b', 'hub-a'), true, 'selected sidebar hub is current')
  assert.equal(isRailCurrent({ kind: 'hub', id: 'hub-b' }, 'hub-a', 'hub-a'), false, 'shell hub is not current when another hub is selected')

  // 2) Topic-set member statuses reflect real runtime + dispatch states (not all "live")
  const nowP = Date.now()
  const cwdP = 'f:\\10-SuperMemory'
  const wsP = workspaceKeyOf(cwdP)
  const storeP = fakeStore({
    topicsets: [[
      'ts-ux-1',
      {
        title: '面板状态校准',
        workspaceKey: wsP,
        summary: '验证运行中/空闲/失败/离线状态',
        keywords: ['panel', 'status'],
        status: 'active',
        createdAt: nowP - 10_000,
        updatedAt: nowP,
        members: [
          { sessionId: 'hub-live', title: '运行中中枢', kind: 'root', status: 'live', addedAt: nowP - 9000 },
          { sessionId: 'hub-off', title: '离线中枢', kind: 'root', status: 'live', addedAt: nowP - 8000 },
          { sessionId: 'b-work', title: '工作中分支', kind: 'fork', status: 'live', addedAt: nowP - 7000 },
          { sessionId: 'b-idle', title: '空闲分支', kind: 'fork', status: 'live', addedAt: nowP - 6000 },
          { sessionId: 'b-fail', title: '失败分支', kind: 'fork', status: 'live', addedAt: nowP - 5000, tags: ['bug', 'model'], purpose: '验证模型失败诊断' },
        ],
      },
    ]],
    dispatches: [
      ['d-work', { id: 'd-work', hubSessionId: 'hub-live', branchSessionId: 'b-work', topicSetId: 'ts-ux-1', workspaceKey: wsP, task: '执行构建', status: 'dispatched', createdAt: nowP - 3000, updatedAt: nowP - 1000 }],
      ['d-idle', { id: 'd-idle', hubSessionId: 'hub-live', branchSessionId: 'b-idle', topicSetId: 'ts-ux-1', workspaceKey: wsP, task: '完成排查', status: 'delivered', createdAt: nowP - 4000, updatedAt: nowP - 2000 }],
      ['d-fail', {
        id: 'd-fail', hubSessionId: 'hub-live', branchSessionId: 'b-fail', topicSetId: 'ts-ux-1', workspaceKey: wsP,
        task: '分析日志并生成报告', status: 'failed',
        errorStage: 'branch-turn', errorCategory: 'quota', errorCode: '429',
        errorMessage: 'insufficient balance for current api key',
        errorProvider: 'openai', errorModel: 'gpt-5',
        errorRetryable: false, errorDeterministic: true,
        turnEndReason: 'error',
        createdAt: nowP - 3500, updatedAt: nowP - 500,
      }],
    ],
    episodes: [
      ['ep-fail', {
        topicSetId: 'ts-ux-1', branchSessionId: 'b-fail', sourceSessionId: 'b-fail',
        timeStart: nowP - 1000, timeEnd: nowP - 400,
        summary: '已完成前两步日志扫描，在第三步汇总时因额度不足中断。',
        decisions: ['先保留原始日志快照'],
        files: ['src/panel/sessions.ts'],
        nextSteps: ['切换可用模型后续跑汇总'],
        sourceSeqStart: 1, sourceSeqEnd: 4,
      }],
    ],
    questions: [
      ['q-fail-block', {
        dispatchId: 'd-fail', topicSetId: 'ts-ux-1', branchSessionId: 'b-fail', hubSessionId: 'hub-live',
        branchTask: '分析日志并生成报告',
        title: '模型错误需裁决：额度/配额用尽',
        question: '当前模型额度不足，请选择新模型或停止。',
        options: ['切换模型续跑', '停止'],
        severity: 'high', blocking: true, progress: '', defaultPlan: '',
        status: 'open', createdAt: nowP - 450, updatedAt: nowP - 450,
      }],
    ],
  })
  const fakeCtxP = {
    agents: {
      // Deliberately omit 'b-work' from live agents so the test proves the
      // dispatch status path (`dispatched` -> `working`) works without runtime fallback.
      get: (id) => (id === 'hub-live' ? { status: 'running' } : undefined),
    },
    sessions: { get: () => undefined },
    get: () => undefined,
  }
  const tsView = topicSetViewOf(storeP, 'ts-ux-1', storeP.topicsets.get('ts-ux-1'), fakeCtxP)
  assert.equal(tsView.sessions, 5)
  assert.equal(tsView.live, 2, 'only running hub + working branch (via dispatched ledger state) count as live')
  assert.equal(tsView.idle, 1, 'delivered fork counts as idle')
  assert.equal(tsView.failed, 1, 'failed fork counts as failed')
  assert.equal(tsView.offline, 1, 'unattached root counts as offline')
  // Low #1: when host runtime state is unknown (no ctx), root/branch without
  // dispatch evidence reports 'unknown' instead of falsely claiming 'idle'.
  const tsViewUnknown = topicSetViewOf(storeP, 'ts-ux-1', storeP.topicsets.get('ts-ux-1'))
  const unknownById = new Map(tsViewUnknown.branches.map((m) => [m.sessionId, m.status]))
  assert.equal(unknownById.get('hub-live'), 'unknown', 'root member reports unknown when host runtime is unavailable')
  assert.equal(unknownById.get('b-work'), 'working', 'dispatched branch still resolves to working without host runtime')
  assert.equal(unknownById.get('b-idle'), 'idle', 'delivered branch still resolves to idle without host runtime')
  const byId = new Map(tsView.branches.map((m) => [m.sessionId, m.status]))
  assert.equal(byId.get('hub-live'), 'live')
  assert.equal(byId.get('hub-off'), 'offline')
  assert.equal(byId.get('b-work'), 'working')
  assert.equal(byId.get('b-idle'), 'idle')
  assert.equal(byId.get('b-fail'), 'failed')

  // 3) Branch detail returns tags, failure diagnosis, and lazy episode fallback ONLY when failed without outbox partial.
  let episodesScans = 0
  const trackedEpisodes = {
    ...storeP.episodes,
    entries: () => {
      episodesScans += 1
      return storeP.episodes.entries()
    },
  }
  const trackedStoreP = { ...storeP, episodes: trackedEpisodes }
  const workDetail = getBranchDetail({ store: trackedStoreP, ctx: fakeCtxP }, cwdP, 'b-work')
  assert.ok(workDetail, 'getBranchDetail returns detail for working branch')
  assert.equal(episodesScans, 0, 'working branch detail never scans episodes table during polling')

  const detail = getBranchDetail({ store: trackedStoreP, ctx: fakeCtxP }, cwdP, 'b-fail')
  assert.ok(detail, 'getBranchDetail returns detail for known branch')
  assert.equal(detail.status, 'failed')
  assert.equal(detail.title, '失败分支')
  assert.deepEqual(detail.tags, ['bug', 'model'])
  assert.ok(detail.failure, 'failed branch exposes failure detail')
  assert.ok(detail.failure.partial?.includes('额度不足'), 'failed branch lazily falls back to episode summary for partial progress')
  assert.equal(detail.failure.needsModelChange, true, 'quota-exceeded requires model change')
  assert.equal(detail.failure.canResume, true)
  assert.ok(detail.failure.reason.includes('insufficient balance'), 'failure reason surfaces error message')
  assert.ok(detail.failure.suggestions.length >= 2, 'failure provides actionable suggestions')
  // 3b) Host-synthesized reasons carry stable keys; provider evidence stays raw.
  const providerReason = explainFailureReason({ status: 'failed', errorMessage: 'insufficient balance' })
  assert.equal(providerReason.reasonKey, undefined, 'a real provider message never gets a synthesized reasonKey')
  assert.equal(providerReason.reason, 'insufficient balance', 'the provider message is returned verbatim')
  assert.equal(explainFailureReason({ status: 'failed', turnEndReason: 'resume-wake-failed' }).reasonKey, 'resumeWakeFailed')
  assert.equal(explainFailureReason({ status: 'failed', turnEndReason: 'silent' }).reasonKey, 'silent')
  assert.equal(explainFailureReason({ status: 'failed', turnEndReason: 'branch-died' }).reasonKey, 'branchDied')
  assert.equal(explainFailureReason({ status: 'failed', turnEndReason: 'max-tokens' }).reasonKey, 'maxTokens')
  const interruptedReason = explainFailureReason({ status: 'interrupted', turnEndReason: 'no-output' })
  assert.equal(interruptedReason.reasonKey, 'interrupted')
  assert.deepEqual(interruptedReason.reasonParams, { reason: 'no-output' })
  const failedReason = explainFailureReason({ status: 'failed', turnEndReason: 'turn-1' })
  assert.equal(failedReason.reasonKey, 'failed')
  assert.deepEqual(failedReason.reasonParams, { reason: 'turn-1' })

  // 4) Ignoring the failure clears failed status, resolves blocking questions,
  //    and restores branch health so future hub dispatches can reuse the branch.
  assert.ok(openModelBlockingQuestion(storeP, wsP), 'blocking model question is open before ignore')
  assert.equal(branchHealth(branchLedgerFacts(storeP, 'b-fail')), 'failed', 'branch health is failed before ignore')
  const ignored = await ignoreBranchFailure({ store: storeP, ctx: fakeCtxP }, cwdP, 'b-fail')
  assert.equal(ignored.status, 'ok', 'ignoreBranchFailure succeeds')
  assert.equal(openModelBlockingQuestion(storeP, wsP), undefined, 'blocking model question is resolved after ignore')
  assert.equal(branchHealth(branchLedgerFacts(storeP, 'b-fail')), 'healthy', 'branch health becomes healthy so hubs can reuse it')
  assert.equal(isCutOffDispatch(storeP.dispatches.get('d-fail')), false, 'ignored failure is no longer cut-off/interrupted')
  const detailAfter = getBranchDetail({ store: storeP, ctx: fakeCtxP }, cwdP, 'b-fail')
  assert.equal(detailAfter.status, 'idle', 'branch detail returns to idle')
  assert.equal(detailAfter.failure, undefined, 'failure card is cleared after ignore')
  assert.equal(detailAfter.recentDispatches[0].ignored, true, 'dispatch history preserves failure with ignored flag')
  const tsViewAfter = topicSetViewOf(storeP, 'ts-ux-1', storeP.topicsets.get('ts-ux-1'), fakeCtxP)
  assert.equal(tsViewAfter.failed, 0, 'topic set failed count drops to 0')
  assert.equal(tsViewAfter.idle, 2, 'ignored branch now counts as idle in topic set')
  ok('面板优化回归：侧边栏选定中枢 / 话题集真实状态统计 / 分支详情梗概与失败诊断 / 忽略失败并恢复可调起')
}

// ---- Option 1 + Review #2/#3/#Low-3: one-time workspace-scoped unarchive, narrow origin fallback, unified failure suggestions ----
{
  const { unarchiveLegacyBranches, LEGACY_BRANCH_UNARCHIVE_MARKER } = await import('../src/workspace.ts')
  const { workspaceKeyOf } = await import('../src/store.ts')
  const wsA = workspaceKeyOf('/ws/unarchive-a')
  const wsB = workspaceKeyOf('/ws/unarchive-b')
  const archivedSet = new Set([
    'session-user-archived',
    'branch-legacy-1',
    'fork-legacy-2',
    'branch-other-ws',
  ])
  const unarchiveCalls = []
  const fakeRegistry = {
    get archivedSessionIds() { return [...archivedSet] },
    unarchiveSession: async (id) => { unarchiveCalls.push(id); archivedSet.delete(id) },
    resolveByPath: async () => undefined,
    create: async () => ({ attachSession: async () => {} }),
  }
  const fakeCtxH = {
    workspaceRegistry: fakeRegistry,
    get: (name) => (name === 'workspaceRegistry' ? fakeRegistry : undefined),
  }
  const migrationStore = {
    meta: table(),
    topicsets: table([
      ['ts-a', {
        workspaceKey: wsA, title: 'A', summary: '', keywords: [], status: 'active',
        members: [
          { sessionId: 'branch-legacy-1', kind: 'fork', title: 'B1', summary: '', status: 'idle', lastActiveAt: now },
          { sessionId: 'fork-legacy-2', kind: 'fork', title: 'F2', summary: '', status: 'idle', lastActiveAt: now },
        ],
        createdAt: now, updatedAt: now, lastActiveAt: now,
      }],
      ['ts-b', {
        workspaceKey: wsB, title: 'B', summary: '', keywords: [], status: 'active',
        members: [{ sessionId: 'branch-other-ws', kind: 'fork', title: 'BO', summary: '', status: 'idle', lastActiveAt: now }],
        createdAt: now, updatedAt: now, lastActiveAt: now,
      }],
    ]),
    dispatches: table(),
    hubs: table(),
    sessionTitles: table(),
  }

  // First run for workspace A: restores ONLY wsA's legacy branches, never touches wsB or session-*.
  const pass1 = await unarchiveLegacyBranches(fakeCtxH, { store: migrationStore, workspaceKey: wsA, logger })
  assert.deepEqual([...pass1.unarchived].sort(), ['branch-legacy-1', 'fork-legacy-2'],
    'unarchives only current workspace legacy branches/forks')
  assert.equal(pass1.skipped, false)
  assert.equal(archivedSet.has('session-user-archived'), true, 'never unarchives user-archived session-*')
  assert.equal(archivedSet.has('branch-other-ws'), true, 'never unarchives branches belonging to another workspace')
  assert.ok(migrationStore.meta.get(LEGACY_BRANCH_UNARCHIVE_MARKER)?.legacyBranchUnarchiveWorkspaces?.includes(wsA),
    'persists workspace completion marker in store.meta')

  // User later manually archives branch-legacy-1: second startup for wsA MUST NOT undo manual archive.
  archivedSet.add('branch-legacy-1')
  const pass2 = await unarchiveLegacyBranches(fakeCtxH, { store: migrationStore, workspaceKey: wsA, logger })
  assert.equal(pass2.skipped, true, 'second startup skips already-migrated workspace')
  assert.equal(pass2.unarchived.length, 0)
  assert.equal(archivedSet.has('branch-legacy-1'), true, 'manually archived branch stays archived after restart')
  assert.equal(archivedSet.has('branch-other-ws'), true, 'other workspace branch still untouched')

  // Unrelated install dir (e.g. process.cwd() when launched from shortcut) with 0 owned branches
  // must NOT stamp a bogus completion marker into store.meta.
  const installDirWs = workspaceKeyOf('/Program Files/DeepSeekHarness')
  const bogusPass = await unarchiveLegacyBranches(fakeCtxH, { store: migrationStore, workspaceKey: installDirWs, logger })
  assert.equal(bogusPass.skipped, true, 'unrelated install directory is skipped')
  assert.equal(
    migrationStore.meta.get(LEGACY_BRANCH_UNARCHIVE_MARKER)?.legacyBranchUnarchiveWorkspaces?.includes(installDirWs),
    false,
    'unrelated install dir never gets stamped into completion marker',
  )

  // Production startup wiring: unarchiveAllKnownLegacyBranches discovers real workspaces from
  // topicsets / sessionTitles / hubs regardless of process.cwd(), restores wsB once, and skips wsA.
  const { unarchiveAllKnownLegacyBranches } = await import('../src/workspace.ts')
  const prodRun1 = await unarchiveAllKnownLegacyBranches(fakeCtxH, migrationStore, logger)
  assert.deepEqual(prodRun1.unarchived, ['branch-other-ws'], 'production wiring restores wsB even when process.cwd() differs')
  assert.equal(archivedSet.has('branch-legacy-1'), true, 'wsA manually archived branch remains untouched')
  assert.equal(archivedSet.has('session-user-archived'), true, 'user-archived session-* remains untouched')
  const prodRun2 = await unarchiveAllKnownLegacyBranches(fakeCtxH, migrationStore, logger)
  assert.equal(prodRun2.unarchived.length, 0, 'second production startup is a complete no-op')
  assert.equal(prodRun2.workspaces.length, 0)

  // Verify index.ts uses unarchiveAllKnownLegacyBranches (not process.cwd()), dispatch.ts keeps origin: 'side', and client invalidates badges.
  const { readFileSync: readHide } = await import('node:fs')
  const indexSrcH = readHide('src/index.ts', 'utf8')
  assert.ok(indexSrcH.includes('unarchiveAllKnownLegacyBranches(ctx, releaseStore, logger)'),
    'index.ts wires production startup to unarchiveAllKnownLegacyBranches (not process.cwd())')
  const dispatchSrcH = readHide('src/dispatch.ts', 'utf8')
  assert.ok(dispatchSrcH.includes("origin: 'side'"), 'dispatch.ts stamps origin: side on new/forked branches')
  const clientIdxSrc = readHide('src/client/index.ts', 'utf8')
  assert.ok(clientIdxSrc.includes('invalidateBadge()'), 'client re-validates sidebar badges when re-enabled')
  ok('选项 1 + 迁移收窄回归：旧分支解档按真实工作区发现与隔离、不依赖 process.cwd()、无效目录不落标记、用户手动归档不恢复')
}

// ---- Review #3: narrow origin fallback (no false retry on similar errors, no duplicate on half-created, fork degradation logged) ----
{
  const { isUnsupportedOriginError, createAgentWithSideOrigin, forkFromParent } = await import('../src/dispatch.ts')

  // Positive: structured & exact schema-rejection errors
  assert.equal(isUnsupportedOriginError({ code: 'UNSUPPORTED_ORIGIN' }), true)
  assert.equal(isUnsupportedOriginError({ issues: [{ code: 'unrecognized_keys', keys: ['origin'] }] }), true)
  assert.equal(isUnsupportedOriginError(new Error("Unrecognized key(s) in object: 'origin'")), true)
  assert.equal(isUnsupportedOriginError(new Error("unknown field: origin")), true)
  assert.equal(isUnsupportedOriginError(new Error("'meta.origin' is not supported")), true)

  // Negative: similar errors mentioning "origin" must NOT trigger fallback retry
  for (const msg of [
    'CORS origin mismatch',
    'origin server timed out',
    'git push origin rejected',
    'original session handle was disposed',
    'blocked by same-origin policy',
  ]) {
    assert.equal(isUnsupportedOriginError(new Error(msg)), false, 'must not match unrelated origin error: ' + msg)
  }

  // 1) Similar error does NOT retry ctx.agents.create
  let similarCalls = 0
  const warnLogs1 = []
  await assert.rejects(
    () => createAgentWithSideOrigin(
      { agents: { create: async () => { similarCalls++; throw new Error('CORS origin mismatch') }, get: () => undefined } },
      { sessionId: 'branch-sim-1', meta: { cwd: '/tmp', origin: 'side' } },
      { warn: (m) => warnLogs1.push(m) },
      'branch',
    ),
    /CORS origin mismatch/,
  )
  assert.equal(similarCalls, 1, 'similar origin error never retries create')

  // 2) Half-created session (already exists after create threw) does NOT retry duplicate creation
  let halfCalls = 0
  const halfCreated = new Set()
  const warnLogs2 = []
  await assert.rejects(
    () => createAgentWithSideOrigin(
      {
        agents: {
          create: async (opts) => {
            halfCalls++
            halfCreated.add(opts.sessionId)
            throw new Error("Unrecognized key(s) in object: 'origin'")
          },
          get: (id) => (halfCreated.has(id) ? { session: {} } : undefined),
        },
      },
      { sessionId: 'branch-half-1', meta: { cwd: '/tmp', origin: 'side' } },
      { warn: (m) => warnLogs2.push(m) },
      'branch',
    ),
    /Unrecognized key/,
  )
  assert.equal(halfCalls, 1, 'half-created session is never created a second time')
  assert.ok(warnLogs2.some((m) => m.includes('already exists')), 'half-created skip logs explicit warning')

  // 3) Genuine DSH 0.2 unsupported-origin error retries ONCE without origin and logs warning
  const seenMetas = []
  const warnLogs3 = []
  const okHandle = await createAgentWithSideOrigin(
    {
      agents: {
        create: async (opts) => {
          seenMetas.push(opts.meta)
          if (opts.meta && 'origin' in opts.meta) throw new Error("Unrecognized key(s) in object: 'origin'")
          return { agent: {}, dispose: async () => {} }
        },
        get: () => undefined,
      },
    },
    { sessionId: 'branch-compat-1', meta: { cwd: '/tmp', origin: 'side' } },
    { warn: (m) => warnLogs3.push(m) },
    'branch',
  )
  assert.ok(okHandle, 'compat retry succeeds without origin')
  assert.equal(seenMetas.length, 2)
  assert.equal('origin' in seenMetas[0], true)
  assert.equal('origin' in seenMetas[1], false)
  assert.ok(warnLogs3.some((m) => m.includes('retrying without origin')), 'compat fallback logs warning')

  // 4) forkFromParent non-compatibility failure logs explicit degradation warning (no silent degrade, no origin retry)
  let forkCreateCalls = 0
  const forkWarns = []
  const fakeForkCtx = {
    agents: {
      get: (id) => (id === 'parent-1' ? { session: {} } : undefined),
      turnBoundaryOf: () => ({ openTurnStartSeq: 2, lastTurn: 1 }),
      create: async () => { forkCreateCalls++; throw new Error('disk full while writing seed') },
    },
    sessionPersistence: {
      open: async () => ({ read: async () => ({ events: [] }), close: async () => {} }),
    },
  }
  const forked = await forkFromParent(
    fakeForkCtx,
    { dispatches: table(), topicsets: table(), modelDefaults: table() },
    'parent-1',
    '/tmp',
    { provider: 'openai', model: 'gpt-5' },
    { presetId: undefined, tools: undefined, instructions: undefined },
    { profile: 'read', allow: [] },
    { warn: (m) => forkWarns.push(m) },
  )
  assert.equal(forked, undefined)
  assert.equal(forkCreateCalls, 1, 'non-compatibility fork failure never retries origin fallback')
  assert.ok(forkWarns.some((m) => m.includes('non-compatibility error') && m.includes('degrading to fresh branch')),
    'fork degradation logs explicit warning')
  ok('Review #3 回归：origin 回退收窄（相似错误不重试 / 半创建不重复 / 兼容降级与 fork 非兼容降级均记录明确告警）')
}

// ---- Review Low #3: single source of truth for failure suggestions (host === client) ----
{
  const { failureSuggestionKeys } = await import('../src/failure-suggestions.ts')
  const { getBranchDetail } = await import('../src/panel/sessions.ts')
  const { workspaceKeyOf } = await import('../src/store.ts')
  const cwdS = '/ws/suggestions-parity'
  const wsS = workspaceKeyOf(cwdS)
  const cases = [
    { id: 'b-sug-quota', row: { status: 'failed', errorCategory: 'quota', errorRetryable: false, turnEndReason: 'error' }, blocking: true },
    { id: 'b-sug-int', row: { status: 'interrupted', turnEndReason: 'aborted' }, blocking: false },
    { id: 'b-sug-retry', row: { status: 'failed', errorCategory: 'timeout', errorRetryable: true, turnEndReason: 'error' }, blocking: false },
    { id: 'b-sug-sup', row: { status: 'failed', errorCategory: 'timeout', errorRetryable: true, resumedBy: 'dsp-done', turnEndReason: 'error' }, blocking: false },
  ]
  const dispatchesArr = [['dsp-done', { topicSetId: 'ts-s', branchSessionId: 'b-other', hubSessionId: 'hub-s', task: 'ok', startSeq: 0, status: 'delivered', createdAt: now, updatedAt: now }]]
  const questionsArr = []
  for (const c of cases) {
    dispatchesArr.push(['dsp-' + c.id, { topicSetId: 'ts-s', branchSessionId: c.id, hubSessionId: 'hub-s', task: 't', startSeq: 0, createdAt: now - 1000, updatedAt: now - 500, ...c.row }])
    if (c.blocking) {
      questionsArr.push(['q-' + c.id, { dispatchId: 'dsp-' + c.id, topicSetId: 'ts-s', branchSessionId: c.id, hubSessionId: 'hub-s', branchTask: 't', title: 'q', question: 'q', options: [], severity: 'high', blocking: true, progress: '', defaultPlan: '', status: 'open', createdAt: now, updatedAt: now }])
    }
  }
  const storeS = {
    topicsets: table([['ts-s', { workspaceKey: wsS, title: 'S', summary: '', keywords: [], status: 'active', members: [], createdAt: now, updatedAt: now, lastActiveAt: now }]]),
    dispatches: table(dispatchesArr),
    episodes: table(),
    questions: table(questionsArr),
    outbox: table(),
    hubs: table(),
    sessionTitles: table(),
  }
  for (const c of cases) {
    const detail = getBranchDetail({ store: storeS, ctx: undefined }, cwdS, c.id)
    assert.ok(detail?.failure, `detail.failure exists for ${c.id}`)
    assert.deepEqual(
      detail.failure.suggestions,
      failureSuggestionKeys(detail.failure, c.blocking),
      `host and client suggestion keys match identically for ${c.id}`,
    )
  }
  ok('Review Low #3 回归：失败建议由单一模块计算，宿主 getBranchDetail 与客户端 failureSuggestionKeys 完全一致')
}

// ---- Regression: completed branch must not flip back to "failed" after interrupt sweep ----
// Root cause: group members never write individual `dlv-<dispatchId>` outbox rows
// (their relay is `dlv-grp-<groupId>`), so settleInterruptedDispatches rewrote every
// historical failed/interrupted group member on every startup & 5-minute sweep,
// bumping its updatedAt to Date.now() and making it overtake newer delivered dispatches.
{
  const { settleInterruptedDispatches } = await import('../src/observe.ts')
  const { listWorkspaceBranches } = await import('../src/hub-branches.ts')
  const { topicSetViewOf, getBranchDetail } = await import('../src/panel/sessions.ts')
  const { branchHealth, branchLedgerFacts } = await import('../src/branch-purpose.ts')
  const { workspaceKeyOf } = await import('../src/store.ts')

  const t1 = now - 600_000
  const t2 = now - 300_000
  const tDone = now - 120_000
  const cwdG = '/ws/group-sweep-bug'
  const wsG = workspaceKeyOf(cwdG)
  const storeG = {
    topicsets: table([
      ['ts-g1', {
        workspaceKey: wsG, title: '并行组回归', summary: '', keywords: [], status: 'active',
        members: [{ sessionId: 'branch-g1', kind: 'fork', title: '并行分支一', summary: '', status: 'idle', lastActiveAt: tDone }],
        createdAt: t1, updatedAt: tDone, lastActiveAt: tDone,
      }],
    ]),
    dispatches: table([
      ['dsp-g1-old', {
        topicSetId: 'ts-g1', groupId: 'grp-g1', branchSessionId: 'branch-g1', hubSessionId: 'hub-g1',
        task: '旧并行任务', startSeq: 0, status: 'failed', turnEndReason: 'aborted',
        resumedBy: 'dsp-g1-new', createdAt: t1, updatedAt: t1 + 10_000,
      }],
      ['dsp-g1-new', {
        topicSetId: 'ts-g1', branchSessionId: 'branch-g1', hubSessionId: 'hub-g1',
        task: '续跑已完成任务', startSeq: 5, status: 'delivered', turnEndReason: 'completed',
        resumeOf: 'dsp-g1-old', createdAt: t2, updatedAt: tDone,
      }],
    ]),
    outbox: table([
      ['dlv-grp-grp-g1', { dispatchId: 'grp-g1', groupId: 'grp-g1', kind: 'group', payload: '组回执', status: 'relayed', enqueuedAt: t1 + 10_000 }],
      ['dlv-dsp-g1-new', { dispatchId: 'dsp-g1-new', kind: 'single', payload: '完成回执', status: 'relayed', enqueuedAt: tDone }],
    ]),
    episodes: table(),
    questions: table(),
    hubs: table([['hub-g1', { workspaceKey: wsG, title: '中枢', source: 'panel', createdAt: t1, updatedAt: tDone }]]),
    sessionTitles: table(),
  }
  const depsG = {
    ctx: { agents: { get: () => undefined } },
    store: storeG,
    config: { enabled: true, maxTokensPolicy: 'deliver-partial' },
    logger,
  }

  // 1) Startup terminalOnly pass & periodic sweep must NOT rewrite already-terminal group member.
  const s1 = await settleInterruptedDispatches(depsG, { timeoutMs: 0, terminalOnly: true, now })
  const s2 = await settleInterruptedDispatches(depsG, { timeoutMs: 60_000, now })
  assert.deepEqual(s1, [], 'terminalOnly sweep ignores already-relayed terminal group member')
  assert.deepEqual(s2, [], 'periodic sweep ignores already-relayed terminal group member')
  assert.equal(storeG.dispatches.get('dsp-g1-old').status, 'failed', 'status is preserved as failed (not clobbered to interrupted)')
  assert.equal(storeG.dispatches.get('dsp-g1-old').updatedAt, t1 + 10_000, 'updatedAt is never bumped on already-terminal group member')

  // 2) Even if a legacy store already had updatedAt corrupted to a future timestamp on the older row,
  //    every branch projection still treats the newer delivered dispatch as the branch's current state.
  await storeG.dispatches.update('dsp-g1-old', (r) => ({ ...r, status: 'interrupted', updatedAt: now + 50_000 }))
  const projected = listWorkspaceBranches(storeG, wsG, 20).find((row) => row.branchSessionId === 'branch-g1')
  assert.equal(projected?.status, 'idle', 'listWorkspaceBranches projects completed branch as idle despite corrupted older updatedAt')
  assert.equal(projected?.task, '续跑已完成任务', 'latest task comes from the newer createdAt dispatch')
  const tsView = topicSetViewOf(storeG, 'ts-g1', storeG.topicsets.get('ts-g1'))
  assert.equal(tsView.failed, 0, 'topicSetViewOf does not count completed branch as failed')
  assert.equal(tsView.idle, 1, 'topicSetViewOf counts completed branch as idle')
  const detail = getBranchDetail({ store: storeG, ctx: undefined }, cwdG, 'branch-g1')
  assert.equal(detail?.status, 'idle', 'getBranchDetail returns idle')
  assert.equal(detail?.failure, undefined, 'getBranchDetail has no failure card')
  assert.equal(detail?.recentDispatches[0]?.dispatchId, 'dsp-g1-new', 'recentDispatches orders newer createdAt dispatch first')
  assert.equal(branchHealth(branchLedgerFacts(storeG, 'branch-g1')), 'healthy', 'branchHealth remains healthy for reuse')

  // 3) Missing group relay backfill closes the group without overwriting member status/updatedAt.
  const storeG2 = {
    dispatches: table([
      ['dsp-g2-a', {
        topicSetId: 'ts-g1', groupId: 'grp-g2', branchSessionId: 'branch-g2a', hubSessionId: 'hub-g1',
        task: '任务A', startSeq: 0, status: 'failed', turnEndReason: 'error', createdAt: t1, updatedAt: t1 + 5_000,
      }],
      ['dsp-g2-b', {
        topicSetId: 'ts-g1', groupId: 'grp-g2', branchSessionId: 'branch-g2b', hubSessionId: 'hub-g1',
        task: '任务B', startSeq: 0, status: 'delivered', turnEndReason: 'completed', createdAt: t1, updatedAt: t1 + 6_000,
      }],
    ]),
    outbox: table(),
    episodes: table(),
  }
  await settleInterruptedDispatches({
    ctx: { agents: { get: () => undefined } },
    store: storeG2,
    config: { enabled: true, maxTokensPolicy: 'deliver-partial' },
    logger,
  }, { timeoutMs: 0, terminalOnly: true, now })
  assert.ok(storeG2.outbox.get('dlv-grp-grp-g2'), 'missing group relay is still backfilled when all members are terminal')
  assert.equal(storeG2.dispatches.get('dsp-g2-a').status, 'failed', 'backfill preserves original failed status')
  assert.equal(storeG2.dispatches.get('dsp-g2-a').updatedAt, t1 + 5_000, 'backfill does not bump member updatedAt')

  ok('已完成分支不再因并行组巡检反转为「失败待处理」回归（observe 幂等守卫 + createdAt 优先排序自愈）')
}

// ---- Right-sidebar running branches monitor (listRunningBranches) ----
{
  const { listRunningBranches } = await import('../src/panel/sessions.ts')
  const { workspaceKeyOf } = await import('../src/store.ts')
  const nowR = Date.now()
  const cwdA = '/ws/right-sidebar-a'
  const cwdB = '/ws/right-sidebar-b'
  const wsA = workspaceKeyOf(cwdA)
  const wsB = workspaceKeyOf(cwdB)
  const storeR = {
    topicsets: table([
      ['ts-a', {
        workspaceKey: wsA, title: '主工作区话题', summary: '', keywords: [], status: 'active',
        members: [
          { sessionId: 'branch-run-hub1', kind: 'fork', title: '中枢一运行中分支', summary: '', status: 'live', lastActiveAt: nowR - 15_000 },
          { sessionId: 'branch-run-hub2', kind: 'fork', title: '中枢二运行中分支', summary: '', status: 'live', lastActiveAt: nowR - 20_000 },
          { sessionId: 'branch-recent-done', kind: 'fork', title: '刚完成分支', summary: '', status: 'idle', lastActiveAt: nowR - 60_000 },
          { sessionId: 'branch-recent-fail', kind: 'fork', title: '刚失败分支', summary: '', status: 'idle', lastActiveAt: nowR - 90_000 },
          { sessionId: 'branch-old-done', kind: 'fork', title: '很久前完成分支', summary: '', status: 'idle', lastActiveAt: nowR - 3_600_000 },
        ],
        createdAt: nowR - 3_600_000, updatedAt: nowR, lastActiveAt: nowR,
      }],
      ['ts-b', {
        workspaceKey: wsB, title: '另一工作区话题', summary: '', keywords: [], status: 'active',
        members: [{ sessionId: 'branch-other-ws', kind: 'fork', title: '异工作区分支', summary: '', status: 'live', lastActiveAt: nowR - 10_000 }],
        createdAt: nowR - 60_000, updatedAt: nowR, lastActiveAt: nowR,
      }],
    ]),
    dispatches: table([
      ['dsp-r-1', { topicSetId: 'ts-a', branchSessionId: 'branch-run-hub1', hubSessionId: 'hub-1', task: '执行构建', startSeq: 0, status: 'dispatched', createdAt: nowR - 45_000, updatedAt: nowR - 15_000 }],
      ['dsp-r-2', { topicSetId: 'ts-a', branchSessionId: 'branch-run-hub2', hubSessionId: 'hub-2', task: '运行测试', startSeq: 0, status: 'delivered', turnEndReason: 'completed', createdAt: nowR - 50_000, updatedAt: nowR - 20_000 }],
      ['dsp-r-3', { topicSetId: 'ts-a', branchSessionId: 'branch-recent-done', hubSessionId: 'hub-1', task: '刚做完的任务', startSeq: 0, status: 'delivered', turnEndReason: 'completed', createdAt: nowR - 120_000, updatedAt: nowR - 60_000 }],
      ['dsp-r-4', { topicSetId: 'ts-a', branchSessionId: 'branch-recent-fail', hubSessionId: 'hub-1', task: '刚失败的任务', startSeq: 0, status: 'failed', turnEndReason: 'aborted', createdAt: nowR - 130_000, updatedAt: nowR - 90_000 }],
      ['dsp-r-5', { topicSetId: 'ts-a', branchSessionId: 'branch-old-done', hubSessionId: 'hub-1', task: '旧任务', startSeq: 0, status: 'delivered', turnEndReason: 'completed', createdAt: nowR - 3_700_000, updatedAt: nowR - 3_600_000 }],
      ['dsp-r-b', { topicSetId: 'ts-b', branchSessionId: 'branch-other-ws', hubSessionId: 'hub-b', task: '异区任务', startSeq: 0, status: 'dispatched', createdAt: nowR - 10_000, updatedAt: nowR - 10_000 }],
    ]),
    outbox: table(),
    episodes: table(),
    questions: table(),
    hubs: table(),
    sessionTitles: table(),
  }
  // Host reports branch-run-hub2 as actively running even though its last dispatch was delivered (e.g. direct followup).
  const fakeCtxR = {
    agents: {
      get: (id) => (id === 'branch-run-hub1' || id === 'branch-run-hub2' ? { status: 'running' } : undefined),
    },
  }
  const snap = listRunningBranches({ store: storeR, ctx: fakeCtxR }, cwdA, 'hub-1', 10 * 60_000)
  assert.deepEqual(snap.hubRunning.map((r) => r.branchSessionId), ['branch-run-hub1'], 'hub scope lists only current hub running branches')
  assert.deepEqual(snap.workspaceRunning.map((r) => r.branchSessionId).sort(), ['branch-run-hub1', 'branch-run-hub2'], 'workspace scope includes live-running branches across hubs and excludes foreign workspaces')
  assert.equal(snap.hubRunning[0].startedAt, nowR - 45_000, 'startedAt comes from the open dispatch createdAt')
  assert.deepEqual(snap.hubRecent.map((r) => r.branchSessionId), ['branch-recent-done', 'branch-recent-fail'], 'recent list captures recently completed & failed branches within window and excludes old ones')
  assert.deepEqual(snap.hubCompleted.map((r) => r.branchSessionId), ['branch-recent-done', 'branch-old-done'], 'hubCompleted returns ALL completed branches ever dispatched by this hub (not limited to 10-min window)')
  assert.deepEqual(snap.hubFailed.map((r) => r.branchSessionId), ['branch-recent-fail'], 'hubFailed returns unresolved failed branches for this hub')
  assert.equal(snap.hubFailed[0].canQuickResume, true, 'aborted cut-off failure supports quick resume')
  assert.equal(snap.hubRecent[1].status, 'failed')
  assert.ok(snap.hubRecent[1].failureReason, 'recent failed branch carries failure reason')
  ok('右侧侧栏 RPC：listRunningBranches 中枢/工作区全量运行中+失败+已完成分栏 + 宿主运行态融合 + 跨工作区隔离')
}

// ---- Large-ledger boundary: per-branch indexes avoid O(N) full-table scans on repeated getBranchDetail polling ----
{
  const { getBranchDetail, listRunningBranches } = await import('../src/panel/sessions.ts')
  const { workspaceKeyOf } = await import('../src/store.ts')
  const cwdL = '/ws/large-ledger'
  const wsL = workspaceKeyOf(cwdL)
  const nowL = Date.now()

  // Seed 1,500 dispatches across 300 branches (40 dispatches on the target branch),
  // plus 50 topic sets and 80 questions to exercise all three secondary indexes.
  const initialDispatches = []
  for (let i = 0; i < 1500; i += 1) {
    const branchIdx = i < 40 ? 0 : (1 + (i % 299))
    const branchId = `branch-big-${branchIdx}`
    const createdAt = nowL - (1500 - i) * 1000
    initialDispatches.push([`dsp-big-${i}`, {
      topicSetId: 'ts-big-0',
      workspaceKey: wsL,
      branchSessionId: branchId,
      hubSessionId: 'hub-big',
      task: `批量任务 #${i}`,
      startSeq: 0,
      status: i === 39 ? 'dispatched' : 'delivered',
      turnEndReason: i === 39 ? undefined : 'completed',
      createdAt,
      updatedAt: createdAt + 500,
    }])
  }
  const initialTopicSets = []
  for (let i = 0; i < 50; i += 1) {
    initialTopicSets.push([`ts-big-${i}`, {
      workspaceKey: wsL,
      title: `大账本话题集 #${i}`,
      summary: '',
      keywords: [],
      status: 'active',
      members: i === 0
        ? [{ sessionId: 'branch-big-0', kind: 'fork', title: '目标高频分支', summary: '', status: 'live', lastActiveAt: nowL }]
        : [{ sessionId: `branch-big-${i}`, kind: 'fork', title: `其他分支 #${i}`, summary: '', status: 'idle', lastActiveAt: nowL - 1000 }],
      createdAt: nowL - 3_600_000,
      updatedAt: nowL,
      lastActiveAt: nowL,
    }])
  }
  const initialQuestions = []
  for (let i = 0; i < 80; i += 1) {
    initialQuestions.push([`q-big-${i}`, {
      topicSetId: 'ts-big-0',
      workspaceKey: wsL,
      branchSessionId: i === 0 ? 'branch-big-0' : `branch-big-${1 + (i % 49)}`,
      hubSessionId: 'hub-big',
      title: `问题 #${i}`,
      question: `需要确认的问题 #${i}`,
      options: ['A', 'B'],
      severity: 'high',
      blocking: true,
      status: 'open',
      createdAt: nowL - (80 - i) * 1000,
    }])
  }

  function makeCountedTable(seed) {
    const raw = table(seed)
    const counter = { entriesCalls: 0 }
    const wrapped = {
      get: (k) => raw.get(k),
      put: (k, v) => raw.put(k, v),
      update: (k, fn) => raw.update(k, fn),
      delete: (k) => raw.delete(k),
      deleteMany: (ks) => raw.deleteMany(ks),
      entries: () => { counter.entriesCalls += 1; return raw.entries() },
      get size() { return raw.size },
    }
    return { wrapped, counter }
  }

  const { wrapped: countedDispatches, counter: dispatchCounter } = makeCountedTable(initialDispatches)
  const { wrapped: countedTopicSets, counter: topicSetCounter } = makeCountedTable(initialTopicSets)
  const { wrapped: countedQuestions, counter: questionCounter } = makeCountedTable(initialQuestions)
  const storeL = {
    topicsets: countedTopicSets,
    dispatches: countedDispatches,
    outbox: table(),
    episodes: table(),
    questions: countedQuestions,
    hubs: table(),
    sessionTitles: table(),
  }

  // First call builds all three per-branch indexes once (entriesCalls === 1 each).
  const d1 = getBranchDetail({ store: storeL, ctx: undefined }, cwdL, 'branch-big-0')
  assert.ok(d1, 'getBranchDetail resolves target branch in large ledger')
  assert.equal(dispatchCounter.entriesCalls, 1, 'initial getBranchDetail builds per-branch dispatch index in a single pass')
  assert.equal(topicSetCounter.entriesCalls, 1, 'initial getBranchDetail builds per-branch topicset index in a single pass')
  assert.equal(questionCounter.entriesCalls, 1, 'initial getBranchDetail builds per-branch question index in a single pass')
  assert.equal(d1.dispatches, 40, 'dispatch count reflects all 40 dispatches of target branch')
  assert.equal(d1.recentDispatches.length, 30, 'recentDispatches is bounded at 30 even when branch has 40 dispatches')
  assert.equal(d1.status, 'working', 'open dispatch projects target branch as working')
  assert.equal(d1.topicSetTitle, '大账本话题集 #0')
  assert.deepEqual(d1.openQuestions.map((q) => q.id), ['q-big-0'], 'only target branch open question is returned')
  // Pruned unused detail fields are absent from the returned contract.
  for (const pruned of ['task', 'summary', 'decisions', 'files', 'nextSteps']) {
    assert.equal(Object.prototype.hasOwnProperty.call(d1, pruned), false, 'pruned unused field is omitted from BranchDetailView: ' + pruned)
  }

  // Repeated polling (including after in-place status update, topic-set rename, and question resolve) performs ZERO full-table scans.
  await countedDispatches.update('dsp-big-39', (r) => ({ ...r, status: 'delivered', turnEndReason: 'completed', updatedAt: nowL + 1000 }))
  await countedTopicSets.update('ts-big-0', (r) => ({ ...r, title: '已改名的大账本话题集', updatedAt: nowL + 1500 }))
  await countedQuestions.update('q-big-0', (r) => ({ ...r, status: 'resolved' }))
  for (let p = 0; p < 5; p += 1) {
    const polled = getBranchDetail({ store: storeL, ctx: undefined }, cwdL, 'branch-big-0')
    assert.equal(polled?.status, 'idle', 'in-place dispatch update is picked up immediately via O(k) get()')
    assert.equal(polled?.topicSetTitle, '已改名的大账本话题集', 'in-place topicset rename is picked up immediately with 0 rescans')
    assert.equal(polled?.openQuestions.length, 0, 'in-place question resolve is picked up immediately with 0 rescans')
  }
  assert.equal(dispatchCounter.entriesCalls, 1, 'repeated getBranchDetail polls trigger zero additional dispatches.entries() scans')
  assert.equal(topicSetCounter.entriesCalls, 1, 'repeated getBranchDetail polls & title rename trigger zero additional topicsets.entries() scans')
  assert.equal(questionCounter.entriesCalls, 1, 'repeated getBranchDetail polls & question resolve trigger zero additional questions.entries() scans')

  // Inserting a new dispatch and a new blocking question invalidates their indexes and shows up in both detail & running snapshot.
  await countedDispatches.put('dsp-big-new', {
    topicSetId: 'ts-big-0',
    workspaceKey: wsL,
    branchSessionId: 'branch-big-0',
    hubSessionId: 'hub-big',
    task: '新增派发任务',
    startSeq: 0,
    status: 'dispatched',
    createdAt: nowL + 5000,
    updatedAt: nowL + 5000,
  })
  await countedQuestions.put('q-big-new', {
    topicSetId: 'ts-big-0',
    workspaceKey: wsL,
    branchSessionId: 'branch-big-0',
    hubSessionId: 'hub-big',
    title: '新阻塞提问',
    question: '请选择方案',
    options: ['方案一', '方案二'],
    severity: 'high',
    blocking: true,
    status: 'open',
    createdAt: nowL + 6000,
  })
  const dAfterPut = getBranchDetail({ store: storeL, ctx: undefined }, cwdL, 'branch-big-0')
  assert.equal(dAfterPut?.dispatches, 41, 'new put() invalidates per-branch dispatch index so count increments to 41')
  assert.equal(dAfterPut?.status, 'working', 'new open dispatch transitions status back to working')
  assert.equal(dAfterPut?.recentDispatches[0]?.dispatchId, 'dsp-big-new', 'new dispatch appears at head of recentDispatches')
  assert.deepEqual(dAfterPut?.openQuestions.map((q) => q.id), ['q-big-new'], 'new put() invalidates per-branch question index')
  assert.equal(dispatchCounter.entriesCalls, 2, 'dispatch index rebuilds once after put()')
  assert.equal(questionCounter.entriesCalls, 2, 'question index rebuilds once after put()')

  // Snapshot carries updated topicSetTitle + openQuestions / latestQuestionAt so right-sidebar signature reacts to both.
  const snapL = listRunningBranches({ store: storeL, ctx: undefined }, cwdL, 'hub-big')
  const snapHit = snapL.hubRunning.find((r) => r.branchSessionId === 'branch-big-0')
  assert.equal(snapHit?.topicSetTitle, '已改名的大账本话题集', 'snapshot carries renamed topicSetTitle')
  assert.equal(snapHit?.openQuestions, 1, 'snapshot carries openQuestions count')
  assert.equal(snapHit?.latestQuestionAt, nowL + 6000, 'snapshot carries latestQuestionAt timestamp')

  // Defensive update() hook: reassigning branchSessionId via update() invalidates the dispatch index.
  await countedDispatches.update('dsp-big-new', (r) => ({ ...r, branchSessionId: 'branch-big-1' }))
  const dMovedFrom = getBranchDetail({ store: storeL, ctx: undefined }, cwdL, 'branch-big-0')
  const dMovedTo = getBranchDetail({ store: storeL, ctx: undefined }, cwdL, 'branch-big-1')
  assert.equal(dMovedFrom?.dispatches, 40, 'reassigning branchSessionId via update() removes row from old branch')
  assert.ok(dMovedTo?.recentDispatches.some((r) => r.dispatchId === 'dsp-big-new'), 'reassigned dispatch appears immediately on new branch')

  ok('大账本分支详情轮询边界：dispatches/topicsets/questions 三表 O(k) 索引 + update() 归属变更失效 + 改名/新提问快照签名联动')
}

// ---- DSH 0.3.0-rc.2 compatibility: preset mounting, PTC/Windows capabilities, preset-aware hub catalog ----
{
  // 1) createHubSession / createTopicSetSession / followupTopicSet mount default or explicit preset via setup()
  const mounted = []
  const createdCalls = []
  const resumedCalls = []
  const defaultPresetService = {
    defaultId: 'ptc',
    presetForSession: () => null,
    composedPreset: (c) => (c?.presetId ?? undefined),
    mount: async (_agentCtx, id) => { mounted.push(id) },
  }
  const panelAgents = new Map()
  const panelCtx = {
    get: (name) => ({
      agentPresets: defaultPresetService,
      agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }) },
      permissionPresets: { set: () => {} },
      sessions: { get: () => undefined },
      workspaceRegistry: { resolveByPath: async () => ({ attachSession: async () => {} }) },
    })[name],
    agents: {
      get: (id) => panelAgents.get(id),
      create: async (opts) => {
        createdCalls.push(opts)
        const session = { id: opts.sessionId, header: { cwd: opts.meta?.cwd }, append: () => {} }
        const agent = { id: opts.sessionId, session, ctx: { presetId: opts.meta?.agentPreset }, model: { current: () => opts.agentOptions, select: () => {} }, followup: () => {} }
        if (typeof opts.setup === 'function') await opts.setup({ tools: { restrict: () => () => {} } }, agent)
        panelAgents.set(opts.sessionId, agent)
        return { agent, dispose: async () => {} }
      },
      resume: async (opts) => {
        resumedCalls.push(opts)
        const session = { id: opts.resumeSessionId, header: { cwd: 'F:\\ws-dsh03' }, append: () => {} }
        const agent = { id: opts.resumeSessionId, session, model: { current: () => opts.agentOptions, select: () => {} }, followup: () => {} }
        if (typeof opts.setup === 'function') await opts.setup({ tools: { restrict: () => () => {} } }, agent)
        panelAgents.set(opts.resumeSessionId, agent)
        return { agent, dispose: async () => {} }
      },
    },
    sessions: { get: () => undefined },
    workspaceRegistry: { resolveByPath: async () => ({ attachSession: async () => {} }) },
  }
  const store03 = fakeStore({
    topicsets: [['ts-03', {
      workspaceKey: nodePath.resolve('F:\\ws-dsh03'), title: '0.3兼容测试', summary: 's', keywords: ['dsh'],
      status: 'active', members: [{ sessionId: 'branch-cold-03', kind: 'root', title: '冷分支', summary: '', status: 'idle', lastActiveAt: 1 }],
      createdAt: 1, updatedAt: 1,
    }]],
  })
  const svc03 = new SupermemoryPanelService(store03, panelCtx)
  const hubRes = await svc03.createHubSession('F:\\ws-dsh03', {}, '')
  assert.equal(hubRes.status, 'ok', 'createHubSession succeeds with defaultId preset')
  assert.equal(createdCalls[0]?.meta?.agentPreset, 'ptc', 'createHubSession writes host defaultId into meta.agentPreset')
  assert.equal(typeof createdCalls[0]?.setup, 'function', 'createHubSession passes setup to mount preset')
  assert.deepEqual(mounted, ['ptc'], 'createHubSession mounts host defaultId preset')

  // hubComposition picks up composedPreset(agent.ctx) before first turn logs agent-preset/selected
  const hubAgent = panelAgents.get(hubRes.id)
  assert.equal(hubComposition(panelCtx, hubAgent).presetId, 'ptc', 'hubComposition reads composedPreset before first turn')

  // followupTopicSet resumes cold branch WITH setup() and mounts defaultId when no recorded preset exists
  const { setPanelMessageFactory } = await import('../src/panel.ts')
  setPanelMessageFactory((input) => ({ role: 'user', ...input }))
  let followRes
  try {
    followRes = await svc03.followupTopicSet('F:\\ws-dsh03', 'ts-03', '继续任务')
  } finally {
    setPanelMessageFactory(undefined)
  }
  assert.equal(followRes.status, 'ok')
  assert.equal(resumedCalls.length, 1)
  assert.equal(typeof resumedCalls[0]?.setup, 'function', 'followupTopicSet resume passes setup()')
  assert.deepEqual(mounted, ['ptc', 'ptc'], 'followupTopicSet resume mounts fallback defaultId preset')

  // compositionSetup falls back to defaultId when wanted.presetId & recorded are both absent
  const mountedFallback = []
  await compositionSetup(
    { get: (n) => n === 'agentPresets' ? { defaultId: 'standard', presetForSession: () => null, mount: async (_c, id) => { mountedFallback.push(id) } } : undefined },
    {},
    logger,
  )({ id: 'c' }, { session: { id: 'b', append: () => {} } })
  assert.deepEqual(mountedFallback, ['standard'], 'compositionSetup falls back to host defaultId when preset is unspecified')

  // 2) PTC root + Windows pwsh / DSH 0.3 document_* / str_replace_editor capability restrictions
  const ptcUnderlying = [
    { name: 'memory_recall' }, { name: 'memory_dispatch' },
    { name: 'read' }, { name: 'write' }, { name: 'edit' }, { name: 'str_replace_editor' },
    { name: 'pwsh' }, { name: 'bash' }, { name: 'document_convert' }, { name: 'web_search' },
  ]
  const ptcRestrictCalls = []
  const ptcTools = {
    getAll: () => [{ name: 'run_code' }], // PTC root collapses getAll() to run_code!
    registrations: { getAll: () => ptcUnderlying },
    restrict: (filter) => {
      if (filter.deny?.includes('run_code')) throw new Error('tools.restrict() cannot name reserved PTC program entry "run_code"')
      ptcRestrictCalls.push(filter)
      return () => {}
    },
  }
  const ptcRead = applyCapabilities(ptcTools, { id: 'ptc-branch' }, resolveCapabilities('read'), logger)
  assert.equal(ptcRead.status, 'applied', 'PTC read profile applies via registrations.getAll')
  assert.ok(ptcRead.denied.includes('pwsh') && ptcRead.denied.includes('write') && ptcRead.denied.includes('str_replace_editor') && ptcRead.denied.includes('document_convert'),
    'PTC read profile denies pwsh, write, str_replace_editor, document_convert')
  assert.ok(!ptcRead.denied.includes('run_code'), 'PTC read profile never names run_code')

  const ptcRw = applyCapabilities(ptcTools, { id: 'ptc-branch' }, resolveCapabilities('read-write'), logger)
  assert.equal(ptcRw.status, 'applied')
  assert.ok(ptcRw.denied.includes('pwsh') && ptcRw.denied.includes('bash'), 'PTC read-write denies both pwsh and bash')
  assert.ok(!ptcRw.denied.includes('write') && !ptcRw.denied.includes('edit'), 'PTC read-write keeps write/edit')

  const ptcMin = applyCapabilities(ptcTools, { id: 'ptc-branch' }, resolveCapabilities('minimal'), logger)
  assert.equal(ptcMin.status, 'applied', 'PTC minimal profile succeeds without naming run_code')
  assert.ok(!ptcMin.denied.includes('run_code'), 'PTC minimal never tries to restrict run_code')
  assert.ok(ptcMin.denied.includes('pwsh') && ptcMin.denied.includes('web_search') && ptcMin.denied.includes('write'),
    'PTC minimal denies underlying non-allowed tools')
  assert.ok(!ptcMin.denied.includes('read') && !ptcMin.denied.includes('memory_recall'), 'PTC minimal keeps read & memory_*')

  // Fallback when only getAll() exists and returns [run_code]: falls back to static deny list without run_code
  const collapsedCalls = []
  const collapsedPtcTools = {
    getAll: () => [{ name: 'run_code' }],
    restrict: (filter) => {
      if (filter.deny?.includes('run_code')) throw new Error('cannot name run_code')
      collapsedCalls.push(filter)
      return () => {}
    },
  }
  const collapsedRead = applyCapabilities(collapsedPtcTools, { id: 'ptc-branch' }, resolveCapabilities('read'), logger)
  assert.equal(collapsedRead.status, 'applied')
  assert.ok(collapsedRead.denied.includes('pwsh') && collapsedRead.denied.includes('write'),
    'collapsed getAll([run_code]) falls back to static deny list instead of dropping restrictions')

  // 3) DSH 0.3 hub policy dynamic catalog & cleanup sees preset-scoped tools via registrations + acquireScope
  let leaseDisposed = false
  const presetKey = { scope: 'ptc-preset' }
  const liveAgent = { id: 'live-hub-03' }
  const hubCatalogCtx = {
    get: (name) => ({
      tools: {
        getAll: (scope) => (scope ? [{ name: 'run_code' }] : [{ name: 'memory_recall' }, { name: 'memory_dispatch' }]),
        registrations: {
          getAll: (scope) => {
            const globalDefs = [
              { name: 'memory_recall' }, { name: 'memory_dispatch' },
              { name: 'memory_questions' }, { name: 'sm_cap_doc' },
            ]
            if (scope === liveAgent || scope === presetKey) {
              return [
                ...globalDefs,
                { name: 'read' }, { name: 'pwsh' }, { name: 'web_search' }, { name: 'document_render' },
              ]
            }
            return globalDefs
          },
        },
      },
      agents: { list: () => [liveAgent] },
      agentPresets: {
        defaultId: 'ptc',
        acquireScope: async () => ({
          key: presetKey,
          [Symbol.asyncDispose]: async () => { leaseDisposed = true },
        }),
      },
    })[name],
  }
  const ws03 = nodePath.resolve('F:\\ws-dsh03-policy')
  const policyStore03 = fakeStore({
    hubPolicies: [[ws03, {
      workspaceKey: ws03,
      tools: ['memory_dispatch', 'memory_questions', 'memory_recall', 'ask_user_question', 'send_message', 'run_code', 'sm_cap_doc', 'web_search', 'pwsh', 'document_render', 'ghost_dead_tool'],
      prefixes: ['schedule_'],
      updatedAt: 1,
    }]],
  })
  const policySvc03 = new SupermemoryPanelService(policyStore03, hubCatalogCtx)
  const policyView03 = policySvc03.getHubPolicy(ws03)
  assert.equal(policyView03.catalogMeta.mode, 'dynamic')
  const allCatalogItems = policyView03.catalog.flatMap((g) => g.items)
  assert.ok(allCatalogItems.some((i) => i.name === 'pwsh' && i.risk === true), 'pwsh discovered via live agent registrations and marked risk')
  assert.ok(allCatalogItems.some((i) => i.name === 'document_render' && i.risk === true), 'document_render discovered and marked risk')
  assert.ok(allCatalogItems.some((i) => i.name === 'web_search'), 'web_search discovered as live tool')
  assert.deepEqual(policyView03.stale.map((s) => s.name), ['ghost_dead_tool'], 'only truly dead tool is flagged stale')

  // Even with ZERO live agents, cleanupStaleHubPolicy leases default preset scope and keeps pwsh/web_search/document_render
  const noLiveAgentsCtx = {
    get: (name) => (name === 'agents' ? { list: () => [] } : hubCatalogCtx.get(name)),
  }
  const cleanupRes = await new SupermemoryPanelService(policyStore03, noLiveAgentsCtx).cleanupStaleHubPolicy(ws03)
  assert.equal(cleanupRes.status, 'ok')
  assert.equal(leaseDisposed, true, 'cleanupStaleHubPolicy disposes the leased preset scope')
  const savedAfterClean = policyStore03.hubPolicies.get(ws03)
  assert.ok(savedAfterClean.tools.includes('pwsh') && savedAfterClean.tools.includes('web_search') && savedAfterClean.tools.includes('document_render'),
    'cleanup preserves preset-scoped tools even when zero agents are live')
  assert.ok(!savedAfterClean.tools.includes('ghost_dead_tool'), 'cleanup still removes genuinely stale tools')

  ok('DSH 0.3.0-rc.2 兼容回归：会话创建/恢复预设挂载与 defaultId 回退 + PTC/Windows(pwsh) 能力限制 + 预设感知中枢工具目录与清理')
}



// ---- DSH 0.3.0-rc.2 round 2: model-selection install, preset validation, capability-aware resume ----
{
  // A) compositionSetup installs the host model-selection listener via the
  //    injected host loader, after the preset mount, on the AGENT scope.
  const calls = []
  const presetService = { defaultId: 'ptc', presetForSession: () => null, mount: async () => { calls.push('mount') }, resolve: async (id) => ({ id }) }
  const loader = async (spec) => {
    calls.push('load:' + spec)
    return { installModelSelection: (ctx) => { calls.push('install'); return () => {} }, otherExport: true }
  }
  const agentCtx = { id: 'agent-scope' }
  const warnings = []
  await compositionSetup(
    { get: (n) => (n === 'agentPresets' ? presetService : undefined) },
    { presetId: 'standard' },
    { info: () => {}, warn: (m) => warnings.push(m) },
    undefined,
    { hostLoader: loader },
  )(agentCtx, { session: { id: 'b1', append: () => {} } })
  assert.deepEqual(calls, ['load:@deepseek-ai/dsh-agent', 'install', 'mount'],
    'dsh-agent is loaded and installModelSelection is called on the agent scope BEFORE the preset mount (same order as the DSH 0.3 session controller)')
  assert.equal(warnings.length, 0, 'a successful install logs nothing')

  // loader that resolves but lacks the export → reported, never throws
  const warnings2 = []
  const noExportLoader = async () => ({ somethingElse: true })
  await compositionSetup(
    { get: () => undefined },
    {},
    { info: () => {}, warn: (m) => warnings2.push(m) },
    undefined,
    { hostLoader: noExportLoader },
  )({ id: 'agent-scope' }, { session: { id: 'b2' } })
  assert.equal(warnings2.length, 1, 'missing host export degrades with one warning')
  assert.ok(warnings2[0].includes('installModelSelection'), 'the warning names the missing export')

  // a host that fails to load with a non-MODULE_NOT_FOUND error → reported
  const warnings3 = []
  const brokenLoader = async () => { const e = new Error('boom'); e.code = 'EACCES'; throw e }
  await compositionSetup(
    { get: () => undefined },
    {},
    { info: () => {}, warn: (m) => warnings3.push(m) },
    undefined,
    { hostLoader: brokenLoader },
  )({ id: 'agent-scope' }, { session: { id: 'b3' } })
  assert.equal(warnings3.length, 1, 'a non-resolution load failure is surfaced')

  // installModelSelection itself throwing → reported, not propagated to create/resume
  const warnings4 = []
  const throwingLoader = async () => ({ installModelSelection: () => { throw new Error('listener failed') } })
  await compositionSetup(
    { get: () => undefined },
    {},
    { info: () => {}, warn: (m) => warnings4.push(m) },
    undefined,
    { hostLoader: throwingLoader },
  )({ id: 'agent-scope' }, { session: { id: 'b4' } })
  assert.equal(warnings4.length, 1, 'an install failure is logged and swallowed')
  ok('DSH0.3-2a compositionSetup：在 preset mount 之前安装 installModelSelection（可注入 loader，顺序同宿主 controller）；缺导出/加载失败/安装抛错均只告警不失败')
}


// ---- DSH 0.3.0-rc.2 round 2 (2): preset validation, capability-aware resume, reconcile default ----
{
  // 1) createHubSession validates an explicit preset; unknown explicit falls back to defaultId.
  const created = []
  const resolved = []
  const presets = {
    defaultId: 'ptc',
    presetForSession: () => null,
    composedPreset: () => undefined,
    mount: async () => {},
    resolve: async (id) => {
      resolved.push(id)
      if (id === 'ghost-preset') throw new Error('Unknown agent preset: ghost-preset')
      return { id }
    },
  }
  const agentMap = new Map()
  const services = {
    agentPresets: presets,
    agentDefaultModel: { currentSelection: () => ({ provider: 'host', model: 'm' }) },
    permissionPresets: { set: () => {} },
    sessions: { get: (id) => agentMap.get(id) },
    workspaceRegistry: { resolveByPath: async () => ({ attachSession: async () => {} }) },
    agents: {
      get: (id) => agentMap.get(id),
      create: async (opts) => {
        created.push(opts)
        const session = { id: opts.sessionId, header: { cwd: opts.meta?.cwd }, append: () => {} }
        const agent = { id: opts.sessionId, session, ctx: {}, model: { current: () => opts.agentOptions, select: () => {} }, followup: () => {} }
        if (typeof opts.setup === 'function') await opts.setup({ tools: { restrict: () => () => {} } }, agent)
        agentMap.set(opts.sessionId, agent)
        return { agent, dispose: async () => {} }
      },
      resume: async () => { throw new Error('not used') },
    },
  }
  const svc = new SupermemoryPanelService(fakeStore(), serviceCtx(services))
  const hub = await svc.createHubSession('F:\\ws-validate', { agentPreset: 'ghost-preset' }, '')
  assert.equal(hub.status, 'ok', 'unknown explicit preset still creates the session: ' + hub.message)
  assert.equal(created.at(-1).meta.agentPreset, 'ptc', 'unknown explicit preset falls back to the validated host defaultId')
  assert.ok(resolved.includes('ghost-preset') && resolved.includes('ptc'), 'both the explicit request and the fallback were resolved before use')
  // explicit preset that DOES resolve is written unchanged
  const hub2 = await svc.createHubSession('F:\\ws-validate', { agentPreset: 'plan' }, '')
  assert.equal(hub2.status, 'ok')
  assert.equal(created.at(-1).meta.agentPreset, 'plan', 'a resolving explicit preset is kept')
  // defaultId invalid → no agentPreset recorded
  const brokenPresets = { ...presets, resolve: async (id) => { if (id === 'ptc') throw new Error('Unknown agent preset: ptc'); return { id } } }
  const createdBroken = []
  const brokenSvc = new SupermemoryPanelService(fakeStore(), serviceCtx({
    ...services,
    agentPresets: brokenPresets,
    agents: {
      ...services.agents,
      create: async (opts) => {
        createdBroken.push(opts)
        const session = { id: opts.sessionId, header: { cwd: opts.meta?.cwd }, append: () => {} }
        const agent = { id: opts.sessionId, session, ctx: {}, model: { current: () => opts.agentOptions, select: () => {} }, followup: () => {} }
        if (typeof opts.setup === 'function') await opts.setup({ tools: { restrict: () => () => {} } }, agent)
        return { agent, dispose: async () => {} }
      },
    },
  }))
  const hub3 = await brokenSvc.createHubSession('F:\\ws-validate-broken', {}, '')
  assert.equal(hub3.status, 'ok', 'create still succeeds when even the defaultId does not resolve')
  assert.equal(createdBroken.at(-1).meta.agentPreset, undefined, 'an unresolvable defaultId is never written into meta.agentPreset')
  ok('DSH0.3-2b preset 校验：显式坏 preset 回退 defaultId；显式好 preset 保留；default 也坏时不写 meta.agentPreset')
}

{
  // 2) capability-aware cold resume: sendSessionMessage on a branch re-applies its
  //    dispatched capability profile; a hub session resume restricts nothing.
  const { setPanelMessageFactory } = await import('../src/panel.ts')
  setPanelMessageFactory((input) => input)
  try {
    const ws = 'F:\\ws-cap-resume'
    const capStore = fakeStore({
      dispatches: [['dsp-cap-1', { branchSessionId: 'branch-cap-1', task: '任务', hubSessionId: 'hub-x', topicSetId: 'ts-cap', status: 'completed', capability: 'read', createdAt: 1, updatedAt: 2 }]],
      topicsets: [['ts-cap', {
        workspaceKey: ws, title: '能力恢复', summary: '', keywords: [], status: 'active',
        members: [{ sessionId: 'branch-cap-1', kind: 'root', title: '分支', summary: '', status: 'idle', lastActiveAt: 1, capability: 'read' }],
        createdAt: 1, updatedAt: 1,
      }]],
    })
    const restrictedBatches = []
    const resumeOpts = []
    const agents = {
      get: () => undefined,
      resume: async (opts) => {
        resumeOpts.push(opts)
        await opts.setup(
          { tools: { restrict: (f) => { restrictedBatches.push(f); return () => {} }, definitions: () => [{ name: 'read' }, { name: 'write' }, { name: 'pwsh' }] } },
          { id: opts.resumeSessionId, session: { id: opts.resumeSessionId, header: { cwd: ws }, append: () => {} }, ctx: {} },
        )
        return { agent: { id: opts.resumeSessionId, session: { id: opts.resumeSessionId, header: { cwd: ws }, append: () => {} }, model: { current: () => ({ provider: 'p', model: 'm' }), select: () => {} }, followup: () => {} }, dispose: async () => {} }
      },
    }
    const svc = new SupermemoryPanelService(capStore, serviceCtx({
      agents,
      sessions: { get: () => undefined },
      agentPresets: { defaultId: 'ptc', presetForSession: () => null, mount: async () => {}, resolve: async (id) => ({ id }) },
      permissionPresets: { set: () => {} },
      workspaceRegistry: { resolveByPath: async () => ({ attachSession: async () => {} }) },
    }))
    const sent = await svc.sendSessionMessage('branch-cap-1', '继续')
    assert.equal(sent.status, 'ok', 'cold branch resume succeeds: ' + sent.message)
    assert.equal(resumeOpts.length, 1)
    assert.equal(restrictedBatches.length, 1, 'the resumed branch scope was restricted once')
    const denied = restrictedBatches[0].deny ?? []
    assert.ok(denied.includes('write') && denied.includes('pwsh'), 'read profile denies write and pwsh on resume')
    assert.ok(!denied.includes('read'), 'read profile keeps read')

    // a hub session resume applies NO restriction
    const hubStore = fakeStore({ hubs: [['hub-only', { workspaceKey: ws, sessionId: 'hub-only', title: 'Hub', source: 'manual', createdAt: 1, updatedAt: 1 }]] })
    let hubRestricted = 0
    const hubAgents = {
      get: () => undefined,
      resume: async (opts) => {
        await opts.setup({ tools: { restrict: () => { hubRestricted += 1; return () => {} } } }, { id: opts.resumeSessionId, session: { id: opts.resumeSessionId, header: { cwd: ws }, append: () => {} }, ctx: {} })
        return { agent: { id: opts.resumeSessionId, session: { id: opts.resumeSessionId, header: { cwd: ws }, append: () => {} }, model: { current: () => ({ provider: 'p', model: 'm' }), select: () => {} }, followup: () => {} }, dispose: async () => {} }
      },
    }
    const hubSvc = new SupermemoryPanelService(hubStore, serviceCtx({
      agents: hubAgents,
      sessions: { get: () => undefined },
      agentPresets: { defaultId: 'ptc', presetForSession: () => null, mount: async () => {}, resolve: async (id) => ({ id }) },
      permissionPresets: { set: () => {} },
      workspaceRegistry: { resolveByPath: async () => ({ attachSession: async () => {} }) },
    }))
    const hubSent = await hubSvc.sendSessionMessage('hub-only', '你好')
    assert.equal(hubSent.status, 'ok', 'hub resume succeeds: ' + hubSent.message)
    assert.equal(hubRestricted, 0, 'a hub session resume is never capability-restricted')
  } finally {
    setPanelMessageFactory(undefined)
  }
  ok('DSH0.3-2c resume 能力保留：分支冷恢复重新施加已记录的 read 档位；中枢恢复不限制')
}

{
  // 3) reconcile dead-branch resume grants the dispatch default to legacy rows
  //    (empty capability) and keeps explicit profiles unchanged.
  const { runReconciliation } = await import('../src/reconcile.ts')
  const seen = []
  const ws = 'F:\\ws-reconcile-cap'
  const store = fakeStore({
    dispatches: [
      ['dsp-legacy', { branchSessionId: 'branch-legacy', task: '旧派发', hubSessionId: 'hub-x', topicSetId: 'ts-rc', status: 'dispatched', startSeq: 0, capability: '', createdAt: 1, updatedAt: 1 }],
      ['dsp-explicit', { branchSessionId: 'branch-explicit', task: '显式', hubSessionId: 'hub-x', topicSetId: 'ts-rc', status: 'dispatched', startSeq: 0, capability: 'minimal', createdAt: 1, updatedAt: 1 }],
    ],
    topicsets: [['ts-rc', { workspaceKey: ws, title: '恢复', summary: '', keywords: [], status: 'active', members: [], createdAt: 1, updatedAt: 1 }]],
  })
  const resumeSeen = []
  const ctx = {
    get: (name) => undefined,
    agents: {
      get: () => undefined,
      resume: async (opts) => {
        resumeSeen.push(opts)
        return { agent: { id: opts.resumeSessionId, session: { id: opts.resumeSessionId, header: { cwd: ws }, append: () => {} }, model: { current: () => ({ provider: 'p', model: 'm' }) }, followup: () => {} }, dispose: async () => {} }
      },
    },
    sessionPersistence: {
      open: async () => ({
        read: async () => ({ events: [] }),
        close: async () => {},
      }),
    },
    sessions: { get: () => undefined },
  }
  runReconciliation({
    ctx,
    store,
    logger: { warn: () => {}, info: () => {} },
    observe: { enabled: false, maxTokensPolicy: 'deliver-partial' },
    capabilityFor: (record) => {
      const resolved = { profile: record.capability || 'read-write', deny: [], label: '', description: '' }
      seen.push(resolved.profile)
      return resolved
    },
  })
  // reconcile runs detached; wait for the resume loop to settle
  for (let i = 0; i < 200 && resumeSeen.length < 2; i += 1) await new Promise((r) => setTimeout(r, 10))
  assert.equal(resumeSeen.length, 2, 'both dead branches were resumed')
  assert.ok(seen.includes('read-write'), 'a legacy empty capability resolves to the dispatch default read-write')
  assert.ok(seen.includes('minimal'), 'an explicit capability profile is preserved')
  ok('DSH0.3-2g reconcile 默认档位：旧派发空 capability → read-write；显式档位保持不变')
}

// ---- DSH 0.3.0-rc.2 round 2 (3): legacy office_* names, engines upper bound, host-session evidence ----
{
  // a) old office_* names removed from the capability deny lists and hub execution list
  const ahs = await import('../src/capabilities.ts')
  const hp = await import('../src/hub-policy.ts')
  const denyNames = Object.values(ahs.CAPABILITY_PROFILES).flatMap((p) => [...p.deny])
  for (const name of ['office_render', 'office_convert', 'office_recalculate']) {
    assert.ok(!denyNames.includes(name), 'capability profiles no longer list ' + name)
    assert.ok(!hp.HUB_EXECUTION_TOOLS.includes(name), 'hub execution list no longer lists ' + name)
  }
  for (const name of ['document_render', 'document_convert', 'document_recalculate']) {
    assert.ok(hp.HUB_EXECUTION_TOOLS.includes(name), 'hub execution list keeps ' + name)
  }
  assert.ok(ahs.CAPABILITY_PROFILES.minimal.deny.includes('document_render'), 'minimal still denies document_render')
  assert.ok(ahs.CAPABILITY_PROFILES.read.deny.includes('document_convert') && ahs.CAPABILITY_PROFILES.read.deny.includes('document_recalculate'), 'read still denies document convert/recalculate')
  // b) engines.dsh covers 0.2/0.3/0.4 (incl. 0.4.0-alpha.1) and closes the 0.5 prerelease leak
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.engines.dsh, '>=0.2.0 <0.5.0-0', 'engines.dsh upper bound is <0.5.0-0 (covers 0.4.x, excludes 0.5.0 alpha/rc)')
  for (const f of ['README.md', 'INSTALL.md', 'docs/architecture.md', 'docs/release.md']) {
    const doc = readFileSync(new URL('../' + f, import.meta.url), 'utf8')
    assert.ok(doc.includes('>=0.2.0 <0.5.0-0'), f + ' quotes the <0.5.0-0 upper bound')
    assert.ok(!doc.includes('>=0.2.0 <0.5.0`') && !doc.includes('>=0.2.0 <0.5.0（'), f + ' has no stale open upper bound')
  }
  ok('DSH0.4 engines 与旧名：office_* 已清除（document_* 保留）；engines.dsh=>=0.2.0 <0.5.0-0 且文档一致')
}

{
  // c) hub-policy host-session catalog correctness: team_task_* must say dsh-base global line, not preset
  const hp = await import('../src/hub-policy.ts')
  const names = [...hp.HOST_SESSION_TOOLS]
  for (const n of ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update']) {
    assert.ok(names.includes(n), n + ' stays in HOST_SESSION_TOOLS')
  }
  // The catalog description comes from HOST_SESSION_TOOL_EVIDENCE through the panel view;
  // read the description via the exported fallback catalog builder.
  assert.equal(typeof hp.buildFallbackHubCatalog, 'function', 'buildFallbackHubCatalog exported')
  // the host-session synthetic source is where the evidence descriptions live
  const synthetic = hp.buildHubCatalog({
    tools: [],
    allowTools: [],
    prefixes: [],
    now: 1,
  })
  const synthItems = synthetic.groups.flatMap((g) => g.items)
  const team = synthItems.find((i) => i.name === 'team_task_create')
  assert.ok(team && typeof team.description === 'string', 'team_task_create carries a description via the synthetic host-session source')
  assert.ok(team.description.includes('dsh-base 全局行'), 'team_task_* evidence names the dsh-base global line: ' + team.description)
  assert.ok(!team.description.includes('由 preset 挂载'), 'team_task_* evidence no longer claims preset mount')
  ok('DSH0.3-2i 证据文案：team_task_* 说明为 dsh-base 全局行挂载，不再声称 preset 挂载')
}

// ---- DSH 0.4.0-alpha.1 compatibility regressions ----
{
  const { forkFromParent } = await import('../src/dispatch.ts')
  const { attachWebui } = await import('../src/webui.ts')
  const { attachBranchToWorkspace, unarchiveLegacyBranches } = await import('../src/workspace.ts')
  const { resolveWorkspaceCwdFromSnapshot } = await import('../src/client/panel/row-helpers.ts')
  const ahs = await import('../src/capabilities.ts')
  const hp = await import('../src/hub-policy.ts')

  // 1) forkFromParent uses readonlyView().fork(childId, { at: cut - 1, meta }) + agents.createFromData() on DSH 0.4+
  const forkCalls = []
  const createFromDataCalls = []
  let legacyCreateCalled = 0
  const forkedModelState = { selected: undefined }
  const fakeDsh04ForkCtx = {
    agents: {
      get: (id) => (id === 'parent-04'
        ? {
            session: {
              readonlyView: () => ({
                fork: async (childId, opts) => {
                  forkCalls.push({ childId, opts })
                  return { header: { id: childId }, close: async () => {} }
                },
              }),
            },
          }
        : undefined),
      turnBoundaryOf: () => ({ openTurnStartSeq: 4, lastTurn: 1 }),
      create: async () => {
        legacyCreateCalled++
        throw new Error('AGENT_INVALID_OPTIONS: ctx.agents.create() starts an empty Session')
      },
      createFromData: async (data, opts) => {
        createFromDataCalls.push({ data, opts })
        return {
          agent: {
            id: data.header.id,
            ctx: {},
            session: { header: { cwd: '/tmp' } },
            model: {
              current: () => forkedModelState.selected,
              select: (s) => { forkedModelState.selected = s },
            },
          },
          dispose: async () => {},
        }
      },
    },
  }
  const forkWarns04 = []
  const forkResult04 = await forkFromParent(
    fakeDsh04ForkCtx,
    { dispatches: table(), topicsets: table(), modelDefaults: table() },
    'parent-04',
    '/tmp',
    { provider: 'deepseek-official', model: 'deepseek-flash' },
    { presetId: 'standard' },
    ahs.resolveCapabilities('read'),
    { warn: (m) => forkWarns04.push(m) },
  )
  assert.ok(forkResult04 && forkResult04.sessionId.startsWith('fork-'), 'DSH 0.4 fork succeeds via readonlyView().fork + createFromData')
  assert.equal(legacyCreateCalled, 0, 'DSH 0.4 fork never calls ctx.agents.create with seed/isSeeded')
  assert.equal(forkCalls.length, 1, 'readonlyView().fork called once')
  assert.equal(forkCalls[0].opts.at, 3, 'inclusive fork seq is openTurnStartSeq - 1')
  assert.equal(forkCalls[0].opts.meta.origin, 'side', 'fork meta carries origin=side')
  assert.equal('isSeeded' in forkCalls[0].opts.meta, false, 'fork meta does not pass isSeeded')
  assert.equal(forkCalls[0].opts.meta.agentPreset, 'standard', 'fork meta carries agentPreset')
  assert.equal(createFromDataCalls.length, 1, 'agents.createFromData called once')
  assert.equal(createFromDataCalls[0].opts.mode, 'create', 'createFromData passes mode=create (0.3 compat, 0.4 ignores)')
  assert.equal(forkWarns04.length, 0, 'DSH 0.4 fork produces zero warnings')

  // 1b) openTurnStartSeq === 0 skips fork cleanly without calling fork(-1)
  const zeroForkWarns = []
  let zeroForkCalls = 0
  const zeroForkRes = await forkFromParent(
    {
      agents: {
        get: () => ({ session: { readonlyView: () => ({ fork: async () => { zeroForkCalls++; return {} } }) } }),
        turnBoundaryOf: () => ({ openTurnStartSeq: 0, lastTurn: 0 }),
        createFromData: async () => { throw new Error('must not be called') },
      },
    },
    { dispatches: table(), topicsets: table(), modelDefaults: table() },
    'parent-zero',
    '/tmp',
    { provider: 'deepseek-official', model: 'deepseek-flash' },
    { presetId: undefined },
    ahs.resolveCapabilities('read'),
    { warn: (m) => zeroForkWarns.push(m) },
  )
  assert.equal(zeroForkRes, undefined, 'cut === 0 skips fork cleanly')
  assert.equal(zeroForkCalls, 0, 'fork() is never invoked with negative seq')
  assert.ok(zeroForkWarns.some((m) => m.includes('no completed events')), 'cut === 0 logs explicit skip warning')

  // 2) webui carrier=auto registers route with auth='anonymous' for DSH 0.4+ WebServer
  const registeredRoutes = []
  const fakeWebServer = {
    port: 3999,
    protocol: 'http:',
    register: (route) => { registeredRoutes.push(route); return () => {} },
  }
  const disposeWeb = attachWebui(
    {
      get: (name) => (name === 'webServer' ? fakeWebServer : undefined),
      effect: (fn) => { const cleanup = fn(); return () => { if (typeof cleanup === 'function') cleanup() } },
    },
    { memories: table(), topicsets: table(), dispatches: table(), hubs: table(), meta: table() },
    { enabled: true, token: 'test-key', carrier: 'auto' },
    { warn: () => {}, info: () => {} },
  )
  assert.equal(registeredRoutes.length, 1, 'carrier=auto registers one prefix route on host webServer')
  assert.equal(registeredRoutes[0].auth, 'anonymous', 'host webServer route declares auth=anonymous for ?k= token gate')
  disposeWeb()

  // 3) workspace.ts prefers resolveBySession(parentSessionId) and scans findByMainDirectory() in DSH 0.4+
  const attachedTo = []
  const wsA = { id: 'ws-a', sessionIds: ['branch-a1'], attachSession: async (sid) => { attachedTo.push({ ws: 'ws-a', sid }) } }
  const wsB = { id: 'ws-b', sessionIds: ['hub-b1', 'branch-b1'], attachSession: async (sid) => { attachedTo.push({ ws: 'ws-b', sid }) } }
  const multiWsRegistry = {
    resolveByPath: async () => wsA,
    resolveBySession: (sid) => (sid === 'hub-b1' ? wsB : undefined),
    findByMainDirectory: async () => [wsA, wsB],
    create: async () => wsA,
    archivedSessionIds: ['branch-a1', 'branch-b1'],
    unarchiveSession: async (sid) => { unarchivedIds.push(sid) },
  }
  const unarchivedIds = []
  await attachBranchToWorkspace(
    { get: (name) => (name === 'workspaceRegistry' ? multiWsRegistry : undefined) },
    'branch-new',
    '/shared/dir',
    { warn: () => {}, info: () => {} },
    'hub-b1',
  )
  assert.deepEqual(attachedTo, [{ ws: 'ws-b', sid: 'branch-new' }], 'attachBranchToWorkspace attaches to parent session workspace when multiple workspaces share main directory')

  // 3b) explicit workspaceId wins over path lookup (panel-created sessions); an
  // invalid explicit target must fail rather than silently attach to another
  // shared-directory workspace, and a parent attach failure must not fall back.
  const explicitAttached = []
  const exactWsA = { id: 'ws-a', attachSession: async (sid) => { explicitAttached.push({ ws: 'ws-a', sid }) } }
  const exactWsB = { id: 'ws-b', attachSession: async (sid) => { explicitAttached.push({ ws: 'ws-b', sid }) } }
  const exactRegistry = {
    resolveByPath: async () => exactWsA,
    get: (id) => (id === 'ws-a' ? exactWsA : id === 'ws-b' ? exactWsB : undefined),
    resolveBySession: () => exactWsA,
    create: async () => exactWsA,
  }
  const exactCtx = { get: (name) => (name === 'workspaceRegistry' ? exactRegistry : undefined) }
  await attachBranchToWorkspace(exactCtx, 'branch-exact', '/shared/dir', { warn: () => {}, info: () => {} }, undefined, 'ws-b')
  assert.deepEqual(explicitAttached, [{ ws: 'ws-b', sid: 'branch-exact' }], 'explicit workspaceId attaches to the exact workspace, not resolveByPath first')
  let invalidPathLookups = 0
  const invalidRegistry = {
    resolveByPath: async () => { invalidPathLookups += 1; return exactWsA },
    get: () => undefined,
    create: async () => exactWsA,
  }
  await assert.rejects(
    () => attachBranchToWorkspace({ get: (name) => (name === 'workspaceRegistry' ? invalidRegistry : undefined) }, 'branch-missing', '/shared/dir', { warn: () => {}, info: () => {} }, undefined, 'ws-missing'),
    /workspace ws-missing not found/,
    'unknown explicit workspaceId is reported',
  )
  assert.equal(invalidPathLookups, 0, 'unknown explicit workspaceId never falls back to a path guess')
  let parentFailurePathLookups = 0
  const parentFailureRegistry = {
    resolveByPath: async () => { parentFailurePathLookups += 1; return exactWsA },
    resolveBySession: () => ({ id: 'ws-b', attachSession: async () => { throw new Error('owned elsewhere') } }),
    create: async () => exactWsA,
  }
  await assert.rejects(
    () => attachBranchToWorkspace({ get: (name) => (name === 'workspaceRegistry' ? parentFailureRegistry : undefined) }, 'branch-owned', '/shared/dir', { warn: () => {}, info: () => {} }, 'hub-b'),
    /owned elsewhere/,
    'parent-workspace attach failure is surfaced',
  )
  assert.equal(parentFailurePathLookups, 0, 'parent-workspace attach failure never falls back to a shared-directory path guess')

  // 3c) panel-created hub/topic-set sessions forward options.workspaceId to the
  // exact workspace attachment (DSH 0.4 shared main directories).
  const panelAttached = []
  const panelWsA = { id: 'ws-a', attachSession: async (sid) => { panelAttached.push({ ws: 'ws-a', sid }) } }
  const panelWsB = { id: 'ws-b', attachSession: async (sid) => { panelAttached.push({ ws: 'ws-b', sid }) } }
  const panelRegistry = {
    resolveByPath: async () => panelWsA,
    get: (id) => (id === 'ws-a' ? panelWsA : id === 'ws-b' ? panelWsB : undefined),
    resolveBySession: () => panelWsA,
    create: async () => panelWsA,
  }
  const panelServices = {
    agents: {
      create: async (opts) => ({ agent: modelAgent(opts.sessionId, opts.agentOptions) }),
      get: () => undefined,
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'qa', model: 'qa-model' }) },
    sessions: { get: () => undefined },
    workspaceRegistry: panelRegistry,
  }
  const sharedCwd = 'F:\\shared-dir'
  const hubSvc = new SupermemoryPanelService(fakeStore(), serviceCtx(panelServices))
  const exactHub = await hubSvc.createHubSession(sharedCwd, { workspaceId: 'ws-b' }, '')
  assert.equal(exactHub.status, 'ok', 'panel createHubSession accepts options.workspaceId')
  assert.deepEqual(panelAttached.at(-1), { ws: 'ws-b', sid: exactHub.id }, 'panel-created hub attaches to the selected workspaceId')
  const tsStore = fakeStore({
    topicsets: [['ts-exact', {
      workspaceKey: sharedCwd, title: '精确工作区', summary: '', keywords: [], status: 'active', members: [], createdAt: 1, updatedAt: 1,
    }]],
  })
  const tsSvc = new SupermemoryPanelService(tsStore, serviceCtx(panelServices))
  const exactTs = await tsSvc.createTopicSetSession(sharedCwd, ['ts-exact'], { workspaceId: 'ws-b' }, '')
  assert.equal(exactTs.status, 'ok', 'panel createTopicSetSession accepts options.workspaceId')
  assert.deepEqual(panelAttached.at(-1), { ws: 'ws-b', sid: exactTs.id }, 'panel-created topic-set session attaches to the selected workspaceId')

  const unarchRes = await unarchiveLegacyBranches(
    { get: (name) => (name === 'workspaceRegistry' ? multiWsRegistry : undefined) },
    { cwd: '/shared/dir', store: { meta: table(), topicsets: table(), dispatches: table(), hubs: table(), sessionTitles: table() } },
  )
  assert.deepEqual(unarchRes.unarchived.sort(), ['branch-a1', 'branch-b1'], 'unarchiveLegacyBranches scans all workspaces via findByMainDirectory')

  // 4) row-helpers resolves workspace by exact session ownership / recentWorkspace (real DSH 0.4 WorkspaceSnapshot has no activeId)
  const { recentWorkspaceOf } = await import('../src/client/panel/row-helpers.ts')
  assert.equal(
    resolveWorkspaceCwdFromSnapshot('s-04', {
      items: [
        { workspaceId: 'ws-01', path: '/other', sessionIds: ['s-01'] },
        { workspaceId: 'ws-04', path: '/target-04', sessionIds: ['s-04'] },
      ],
    }),
    '/target-04',
    'resolveWorkspaceCwdFromSnapshot matches exact session ownership in DSH 0.4 WorkspaceView',
  )
  assert.equal(
    resolveWorkspaceCwdFromSnapshot('missing-session', {
      items: [
        { workspaceId: 'ws-01', path: '/other', sessionIds: ['s-01'] },
        { workspaceId: 'ws-04', path: '/target-04', sessionIds: ['s-04'] },
      ],
    }),
    '',
    'resolveWorkspaceCwdFromSnapshot refuses to guess when multiple workspaces exist and session is unknown',
  )
  assert.deepEqual(
    recentWorkspaceOf(
      [
        { workspaceId: 'ws-01', path: '/other', sessionIds: ['s-01'] },
        { workspaceId: 'ws-04', path: '/target-04', sessionIds: ['s-04'] },
      ],
      { 's-01': { updatedAt: 100 }, 's-04': { updatedAt: 500 } },
    ),
    { workspaceId: 'ws-04', path: '/target-04' },
    'recentWorkspaceOf resolves most recently active workspace without activeId',
  )

  // 5) capabilities + hub-policy DSH 0.4 tool catalog updates
  assert.ok(ahs.CAPABILITY_PROFILES.minimal.deny.includes('cordis_inspect'), 'minimal denies cordis_inspect')
  assert.ok(ahs.CAPABILITY_PROFILES.minimal.deny.includes('session_send_message'), 'minimal denies session_send_message')
  assert.ok(ahs.CAPABILITY_PROFILES.read.deny.includes('session_send_message'), 'read denies session_send_message')
  assert.ok(ahs.CAPABILITY_PROFILES.read.deny.includes('load_workspace_dependencies'), 'read denies load_workspace_dependencies')
  assert.ok(ahs.CAPABILITY_PROFILES.read.deny.includes('plugin_manager'), 'read denies plugin_manager')
  assert.ok(ahs.CAPABILITY_PROFILES['read-write'].deny.includes('plugin_manager'), 'read-write denies plugin_manager')
  assert.ok(!ahs.CAPABILITY_PROFILES.minimal.deny.includes('workflow'), 'retired workflow removed from minimal deny')
  assert.ok(hp.HOST_SESSION_TOOLS.includes('cordis_inspect'), 'cordis_inspect in HOST_SESSION_TOOLS')
  const builtinNames = hp.BUILTIN_HUB_CATALOG.flatMap((g) => g.items.map((i) => i.name))
  assert.ok(builtinNames.includes('cordis_inspect'), 'cordis_inspect in BUILTIN_HUB_CATALOG')
  assert.ok(!builtinNames.includes('cordis_inspect_list') && !builtinNames.includes('cordis_inspect_query'), 'old split cordis_inspect_* names replaced')
  assert.ok(!builtinNames.includes('ralph') && !hp.HUB_EXECUTION_TOOLS.includes('workflow'), 'retired ralph/workflow removed from hub catalog')

  ok('DSH 0.4.0-alpha.1 兼容回归：readonlyView().fork+createFromData / webui auth=anonymous / 多工作区 resolveBySession+findByMainDirectory / workspaceId / cordis_inspect 等工具目录')
}

// ---- DSH 0.4.0-rc.1 compatibility regression tests ----
{
  const { sessionPersistenceOf } = await import('../src/services.ts')
  const {
    attachSessionDeletion, extractSessionIds, purgeDeletedSessions, releaseStoppedBranches,
  } = await import('../src/session-cleanup.ts')
  const { branchHandles } = await import('../src/dispatch.ts')
  const { trackOwnedHandle, ownedHandleOf, untrackOwnedHandle } = await import('../src/owned-handles.ts')

  // 1) sessionPersistenceOf structural reader
  const fakePersistence = { open: async () => ({ read: async () => ({ events: [] }), close: async () => {} }) }
  assert.equal(sessionPersistenceOf({ get: (k) => (k === 'sessionPersistence' ? fakePersistence : undefined) }), fakePersistence)
  assert.equal(sessionPersistenceOf({ sessionPersistence: fakePersistence }), fakePersistence)
  assert.equal(sessionPersistenceOf({}), undefined)

  // 2) extractSessionIds handles both 0.4.0-rc.1 `{ sessionIds }` and 0.4.0-alpha.1 `{ sessionId }`
  assert.deepEqual(extractSessionIds({ sessionIds: ['s-1', ' s-2 ', 's-1', ''] }), ['s-1', 's-2'])
  assert.deepEqual(extractSessionIds({ sessionId: 's-legacy' }), ['s-legacy'])
  assert.deepEqual(extractSessionIds(undefined), [])

  // 3) workspace/session-stop releases plugin-held branchHandles (cancels running + disposes handle)
  let cancelled = false
  let disposed = false
  let keptDisposed = false
  branchHandles.set('branch-del', {
    agent: { status: 'running', cancel: () => { cancelled = true } },
    dispose: async () => { disposed = true },
  })
  branchHandles.set('branch-keep', {
    agent: { status: 'idle', cancel: () => {} },
    dispose: async () => { keptDisposed = true },
  })
  let hubCancelled = false
  let hubDisposed = false
  let hubKeptDisposed = false
  trackOwnedHandle('hub-del', {
    agent: { status: 'running', cancel: () => { hubCancelled = true } },
    dispose: async () => { hubDisposed = true },
  })
  trackOwnedHandle('hub-keep', {
    agent: { status: 'idle', cancel: () => {} },
    dispose: async () => { hubKeptDisposed = true },
  })

  // 4) attachSessionDeletion + purgeDeletedSessions cleans runtime state and preserves durable knowledge
  const listeners = new Map()
  const mockCtx = {
    on(event, fn) {
      listeners.set(event, fn)
      return () => { listeners.delete(event) }
    },
  }
  const delStore = {
    hubs: table([
      ['hub-del', { workspaceKey: 'ws', sessionId: 'hub-del', title: '被删中枢', source: 'panel', lastSource: 'panel', createdAt: 1, updatedAt: 1 }],
      ['hub-keep', { workspaceKey: 'ws', sessionId: 'hub-keep', title: '保留中枢', source: 'panel', lastSource: 'panel', createdAt: 1, updatedAt: 1 }],
    ]),
    sessionTitles: table([
      ['hub-del', { workspaceKey: 'ws', sessionId: 'hub-del', kind: 'hub', state: 'named', desiredTitle: '中枢', autoTitle: '', desiredFull: '', topic: '', lastWrittenTitle: '', source: '', attempts: 0, lastError: '', lockedReason: '', createdAt: 1, updatedAt: 1 }],
      ['branch-del', { workspaceKey: 'ws', sessionId: 'branch-del', kind: 'branch', state: 'named', desiredTitle: '分支', autoTitle: '', desiredFull: '', topic: '', lastWrittenTitle: '', source: '', attempts: 0, lastError: '', lockedReason: '', createdAt: 1, updatedAt: 1 }],
      ['branch-keep', { workspaceKey: 'ws', sessionId: 'branch-keep', kind: 'branch', state: 'named', desiredTitle: '保留分支', autoTitle: '', desiredFull: '', topic: '', lastWrittenTitle: '', source: '', attempts: 0, lastError: '', lockedReason: '', createdAt: 1, updatedAt: 1 }],
    ]),
    routing: table([
      ['hub-del', { activeTopicSetId: 'ts-1', driftCount: 0, updatedAt: 1 }],
      ['hub-keep', { activeTopicSetId: 'ts-1', driftCount: 0, updatedAt: 1 }],
    ]),
    hotcache: table([
      ['branch-del', { recentRelevant: { episodes: [], reqIds: [], memoryIds: [], toolNames: [] }, updatedAt: 1 }],
      ['hub-keep', { recentRelevant: { episodes: [], reqIds: [], memoryIds: [], toolNames: [] }, updatedAt: 1 }],
    ]),
    topicsets: table([
      ['ts-1', {
        workspaceKey: 'ws', title: '话题集', summary: '保留', keywords: ['k'], status: 'active',
        members: [
          { sessionId: 'hub-del', kind: 'root', title: '', summary: '', status: 'live', modelOverridden: false, lastActiveAt: 1 },
          { sessionId: 'branch-del', kind: 'fork', title: '被删分支', summary: '', status: 'live', modelOverridden: false, lastActiveAt: 1 },
          { sessionId: 'branch-keep', kind: 'fork', title: '保留分支', summary: '', status: 'idle', modelOverridden: false, lastActiveAt: 1 },
        ],
        shapeFingerprint: '', shapeGeneratedAt: 0, createdAt: 1, updatedAt: 1, lastActiveAt: 1,
      }],
    ]),
    dispatches: table([
      ['dsp-del', { topicSetId: 'ts-1', groupId: 'grp-del', branchSessionId: 'branch-del', hubSessionId: 'hub-del', task: 't', startSeq: 0, status: 'dispatched', title: '', tags: [], capability: '', createdAt: 1, updatedAt: 1 }],
      ['dsp-keep', { topicSetId: 'ts-1', branchSessionId: 'branch-keep', hubSessionId: 'hub-keep', task: 'k', startSeq: 0, status: 'delivered', title: '', tags: [], capability: '', createdAt: 1, updatedAt: 1 }],
    ]),
    outbox: table([
      ['ob-del-dsp', { dispatchId: 'dsp-del', kind: 'single', payload: 'p', status: 'pending', enqueuedAt: 1, task: '', topicSetTitle: '', capability: '' }],
      ['ob-del-grp', { groupId: 'grp-del', kind: 'group', payload: 'g', status: 'pending', enqueuedAt: 1, task: '', topicSetTitle: '', capability: '' }],
      ['ob-keep', { dispatchId: 'dsp-keep', kind: 'single', payload: 'ok', status: 'confirmed', enqueuedAt: 1, task: '', topicSetTitle: '', capability: '' }],
    ]),
    questions: table([
      ['q-del', { dispatchId: 'dsp-del', branchSessionId: 'branch-del', hubSessionId: 'hub-del', branchTask: '', title: 'q', question: '?', options: [], severity: 'medium', blocking: false, progress: '', defaultPlan: '', status: 'open', createdAt: 1, updatedAt: 1 }],
      ['q-keep', { dispatchId: 'dsp-keep', branchSessionId: 'branch-keep', hubSessionId: 'hub-keep', branchTask: '', title: 'k', question: '?', options: [], severity: 'low', blocking: false, progress: '', defaultPlan: '', status: 'open', createdAt: 1, updatedAt: 1 }],
    ]),
    memories: table([
      ['mem-1', { workspaceKey: 'ws', title: '用户记忆', text: '永久保留', keywords: [], sourceSessionId: 'branch-del', sourceSeq: 1, status: 'active', version: 1, createdAt: 1, updatedAt: 1 }],
    ]),
    meta: table([
      ['session-titles', { sessionTitlesPendingIds: ['hub-del', 'branch-keep'], sessionTitlesProcessedIds: ['hub-del'] }],
      ['hub-titles', { hubTitlesPendingIds: ['branch-del', 'hub-keep'] }],
    ]),
    signals: table([
      ['task:del', { workspaceKey: 'ws', pattern: 'task:del', count: 3, lastSeen: 1, examples: [], sequence: [], samples: [JSON.stringify({ sessionId: 'branch-del', dispatchId: 'dsp-del' }), JSON.stringify({ sessionId: 'branch-keep', dispatchId: 'dsp-keep' })], sessions: ['branch-del', 'branch-keep'], dispatches: ['dsp-del', 'dsp-keep'] }],
      ['task:only-del', { workspaceKey: 'ws', pattern: 'task:only-del', count: 2, lastSeen: 1, examples: [], sequence: [], samples: [JSON.stringify({ sessionId: 'hub-del' })], sessions: ['hub-del'], dispatches: [] }],
    ]),
  }

  const detach = attachSessionDeletion(mockCtx, delStore, { info() {}, warn() {} })
  await listeners.get('workspace/session-stop')({ sessionIds: ['hub-del', 'branch-del'] })
  assert.equal(cancelled, true, 'running branch must be cancelled on workspace/session-stop')
  assert.equal(disposed, true, 'branch handle must be disposed to release persistence lock')
  assert.equal(branchHandles.has('branch-del'), false, 'stopped branch removed from branchHandles')
  assert.equal(keptDisposed, false, 'unrelated branch handle untouched')
  assert.equal(branchHandles.has('branch-keep'), true, 'unrelated branch stays in branchHandles')
  assert.equal(hubCancelled, true, 'running plugin-owned hub must be cancelled on workspace/session-stop')
  assert.equal(hubDisposed, true, 'plugin-owned hub handle must be disposed to release its persistence write lock')
  assert.equal(ownedHandleOf('hub-del'), undefined, 'stopped hub removed from owned handles')
  assert.equal(hubKeptDisposed, false, 'unrelated owned hub handle untouched')
  assert.ok(ownedHandleOf('hub-keep'), 'unrelated owned hub stays tracked')

  await listeners.get('workspace/session-deleted')({ sessionIds: ['hub-del', 'branch-del'] })
  assert.equal(delStore.hubs.get('hub-del'), undefined, 'deleted hub removed')
  assert.ok(delStore.hubs.get('hub-keep'), 'other hub kept')
  assert.equal(delStore.sessionTitles.get('hub-del'), undefined, 'deleted hub title removed')
  assert.equal(delStore.sessionTitles.get('branch-del'), undefined, 'deleted branch title removed')
  assert.ok(delStore.sessionTitles.get('branch-keep'), 'other title kept')
  assert.equal(delStore.routing.get('hub-del'), undefined, 'deleted routing removed')
  assert.ok(delStore.routing.get('hub-keep'), 'other routing kept')
  assert.equal(delStore.hotcache.get('branch-del'), undefined, 'deleted hotcache removed')
  assert.ok(delStore.hotcache.get('hub-keep'), 'other hotcache kept')
  assert.deepEqual(delStore.topicsets.get('ts-1').members.map((m) => m.sessionId), ['branch-keep'], 'deleted members stripped while preserving topic set')
  assert.equal(delStore.dispatches.get('dsp-del'), undefined, 'deleted dispatch removed')
  assert.ok(delStore.dispatches.get('dsp-keep'), 'other dispatch kept')
  assert.equal(delStore.outbox.get('ob-del-dsp'), undefined, 'deleted dispatch outbox removed')
  assert.equal(delStore.outbox.get('ob-del-grp'), undefined, 'deleted hub group outbox removed')
  assert.ok(delStore.outbox.get('ob-keep'), 'other outbox kept')
  assert.equal(delStore.questions.get('q-del'), undefined, 'deleted question removed')
  assert.ok(delStore.questions.get('q-keep'), 'other question kept')
  assert.ok(delStore.memories.get('mem-1'), 'durable user memories MUST be preserved on session deletion')
  assert.deepEqual(delStore.signals.get('task:del').sessions, ['branch-keep'], 'deleted session removed from task signal sessions')
  assert.deepEqual(delStore.signals.get('task:del').dispatches, ['dsp-keep'], 'deleted dispatch removed from task signal dispatches')
  assert.deepEqual(delStore.signals.get('task:del').samples, [JSON.stringify({ sessionId: 'branch-keep', dispatchId: 'dsp-keep' })], 'deleted session/dispatch samples pruned from task signal')
  assert.equal(delStore.signals.get('task:only-del'), undefined, 'task signal with no surviving session/sample is removed')
  assert.deepEqual(delStore.meta.get('session-titles').sessionTitlesPendingIds, ['branch-keep'], 'deleted session removed from session-title pending marker')
  assert.deepEqual(delStore.meta.get('session-titles').sessionTitlesProcessedIds, ['hub-del'], 'historical processed marker stays untouched')
  assert.deepEqual(delStore.meta.get('hub-titles').hubTitlesPendingIds, ['hub-keep'], 'deleted session removed from hub-title pending marker')

  // Cleanup test fixture from global branchHandles and detach listeners
  branchHandles.delete('branch-keep')
  untrackOwnedHandle('hub-keep')
  detach()
  assert.equal(listeners.size, 0, 'detach removes both workspace/session-* listeners')
  // Verify direct helpers remain idempotent on empty input
  assert.deepEqual(await releaseStoppedBranches([], { info() {}, warn() {} }), [])
  const emptyPurge = await purgeDeletedSessions(delStore, [], { info() {}, warn() {} })
  assert.equal(emptyPurge.sessions, 0)
  assert.equal(emptyPurge.signals, 0)
  assert.equal(emptyPurge.metaMarkers, 0)


  // 5) panel-created hub handles and chat-resumed handles are tracked and released on stop
  const panelHubDisposed = []
  const hubAgents = {
    create: async (opts) => ({
      agent: modelAgent(opts.sessionId, opts.agentOptions),
      dispose: async () => { panelHubDisposed.push(opts.sessionId) },
    }),
    get: () => undefined,
  }
  const hubSvc = new SupermemoryPanelService(fakeStore(), serviceCtx({
    agents: hubAgents,
    agentDefaultModel: { currentSelection: () => ({ provider: 'qa', model: 'qa-model' }) },
    sessions: { get: () => undefined },
  }))
  const createdHub = await hubSvc.createHubSession('F:\\rc1-hub', {}, '')
  assert.equal(createdHub.status, 'ok', 'rc.1 panel hub creation succeeds')
  assert.ok(ownedHandleOf(createdHub.id), 'panel-created hub handle is tracked for stop release')
  await releaseStoppedBranches([createdHub.id], { info() {}, warn() {} })
  assert.deepEqual(panelHubDisposed, [createdHub.id], 'workspace/session-stop disposes the panel-created hub handle')
  assert.equal(ownedHandleOf(createdHub.id), undefined, 'released hub handle is untracked')

  const { setPanelMessageFactory } = await import('../src/panel.ts')
  setPanelMessageFactory((input) => input)
  try {
    let chatDisposed = false
    const chatAgents = {
      get: () => undefined,
      resume: async (opts) => {
        await opts.setup?.({ tools: { restrict: () => () => {} } }, { id: opts.resumeSessionId, session: { id: opts.resumeSessionId, header: { cwd: 'F:\\rc1-chat' }, append: () => {} }, ctx: {} })
        return {
          agent: {
            id: opts.resumeSessionId,
            session: { id: opts.resumeSessionId, header: { cwd: 'F:\\rc1-chat' }, append: () => {} },
            model: { current: () => ({ provider: 'qa', model: 'qa-model' }), select: () => {} },
            followup: () => {},
          },
          dispose: async () => { chatDisposed = true },
        }
      },
    }
    const chatSvc = new SupermemoryPanelService(fakeStore(), serviceCtx({
      agents: chatAgents,
      sessions: { get: () => undefined },
      agentPresets: { defaultId: 'ptc', presetForSession: () => null, mount: async () => {}, resolve: async (id) => ({ id }) },
      permissionPresets: { set: () => {} },
      workspaceRegistry: { resolveByPath: async () => ({ attachSession: async () => {} }) },
    }))
    const sent = await chatSvc.sendSessionMessage('session-cold-chat', '继续')
    assert.equal(sent.status, 'ok', 'cold chat resume succeeds: ' + sent.message)
    assert.ok(ownedHandleOf('session-cold-chat'), 'chat-resumed handle is tracked for stop release')
    await releaseStoppedBranches(['session-cold-chat'], { info() {}, warn() {} })
    assert.equal(chatDisposed, true, 'workspace/session-stop disposes the chat-resumed handle')
    assert.equal(ownedHandleOf('session-cold-chat'), undefined, 'released chat handle is untracked')
  } finally {
    setPanelMessageFactory(undefined)
  }

  ok('DSH 0.4.0-rc.1 兼容回归：sessionPersistenceOf / workspace/session-stop 释放分支句柄 / workspace/session-deleted 级联清理运行态并保留持久记忆')
}

// ---- Fix 1 & Fix 3: panel ping() + workspace hub default model on new tabs ----
{
  const { attachDefaultModelOnCreate } = await import('../src/model-resolve.ts')
  const { writeModelDefaults } = await import('../src/model-defaults.ts')
  const { workspaceKeyOf } = await import('../src/store.ts')

  const wsCwd = 'F:\\ws-new-tab-defaults'
  const wsKey = workspaceKeyOf(wsCwd)
  const store = fakeStore()
  await writeModelDefaults(store, wsKey, {
    hub: { provider: 'step', model: 'step-5-pro', reasoningEffort: 'high' },
    branch: { provider: 'step', model: 'step-4' },
  })

  // 1) SupermemoryPanelService.ping() returns { enabled: true } when host is active.
  const listeners = new Map()
  const hostDefault = { provider: 'deepseek', model: 'deepseek-flash' }
  const hostCtx = {
    ...serviceCtx({
      agentDefaultModel: { currentSelection: () => hostDefault },
    }),
    on: (event, fn) => {
      const arr = listeners.get(event) ?? []
      arr.push(fn)
      listeners.set(event, arr)
      return () => {
        const cur = listeners.get(event) ?? []
        const idx = cur.indexOf(fn)
        if (idx >= 0) cur.splice(idx, 1)
      }
    },
  }
  const pingSvc = new SupermemoryPanelService(store, hostCtx)
  assert.deepEqual(pingSvc.ping(), { enabled: true }, 'host panel service exposes ping() for client liveness check')

  // 2) Native new tab (`agent/created` with source='startup') inherits SuperMemory hub default model
  //    even when the host factory pre-populated agent.model.current() with the host default.
  const disposeHook = attachDefaultModelOnCreate(hostCtx, store, { info() {}, warn() {} })
  const emitCreated = (payload) => {
    for (const fn of [...(listeners.get('agent/created') ?? [])]) fn(payload)
  }

  const makeTabAgent = ({ id, cwd, initial, recordedEvents = [], headerExtra = {} }) => {
    let selected = undefined
    const recorded = [...recordedEvents]
    return {
      get selected() { return selected },
      agent: {
        id,
        session: {
          id,
          header: { cwd, delegationDepth: 0, ...headerExtra },
          snapshotEvents: () => recorded,
        },
        model: {
          current: () => selected ?? initial,
          select: (sel) => { selected = { ...sel }; recorded.push({ type: 'model/selection', data: sel }) },
        },
      },
    }
  }

  // Case A: native new tab inheriting host default -> upgraded to SuperMemory workspace hub default!
  const nativeTab = makeTabAgent({ id: 'session-native-1', cwd: wsCwd, initial: hostDefault })
  emitCreated({ agent: nativeTab.agent, source: 'startup' })
  assert.deepEqual(nativeTab.selected, { provider: 'step', model: 'step-5-pro', reasoningEffort: 'high' },
    'native new tab gets workspace hub default model (with reasoningEffort)')

  // Case B: resumed session -> untouched!
  const resumedTab = makeTabAgent({ id: 'session-resumed-1', cwd: wsCwd, initial: hostDefault })
  emitCreated({ agent: resumedTab.agent, source: 'resume' })
  assert.equal(resumedTab.selected, undefined, 'resumed session is never overwritten by default model hook')

  // Case C: subagent / side / branch-* -> untouched!
  const subTab = makeTabAgent({ id: 'session-sub-1', cwd: wsCwd, initial: hostDefault, headerExtra: { origin: 'subagent', delegationDepth: 1 } })
  emitCreated({ agent: subTab.agent, source: 'startup' })
  assert.equal(subTab.selected, undefined, 'subagent is untouched')

  const branchTab = makeTabAgent({ id: 'branch-abc123', cwd: wsCwd, initial: hostDefault, headerExtra: { origin: 'side' } })
  emitCreated({ agent: branchTab.agent, source: 'startup' })
  assert.equal(branchTab.selected, undefined, 'branch/side session is untouched')

  // Case D: tab with explicit non-host-default model -> preserved!
  const explicitTab = makeTabAgent({ id: 'session-explicit-1', cwd: wsCwd, initial: { provider: 'openai', model: 'gpt-5' } })
  emitCreated({ agent: explicitTab.agent, source: 'startup' })
  assert.equal(explicitTab.selected, undefined, 'explicit per-tab model selection is preserved')

  // Case D2: explicit per-tab model is ALSO preserved when hostDefault is undefined!
  const noHostListeners = new Map()
  const noHostCtx = {
    ...serviceCtx({}),
    on: (event, fn) => {
      const arr = noHostListeners.get(event) ?? []
      arr.push(fn)
      noHostListeners.set(event, arr)
      return () => { noHostListeners.set(event, (noHostListeners.get(event) ?? []).filter((x) => x !== fn)) }
    },
  }
  const offNoHost = attachDefaultModelOnCreate(noHostCtx, store, { info() {}, warn() {} })
  const explicitNoHost = makeTabAgent({ id: 'session-explicit-nohost', cwd: wsCwd, initial: { provider: 'openai', model: 'gpt-5' } })
  for (const fn of [...(noHostListeners.get('agent/created') ?? [])]) fn({ agent: explicitNoHost.agent, source: 'startup' })
  assert.equal(explicitNoHost.selected, undefined, 'explicit model is preserved even when host default is absent')
  const blankNoHost = makeTabAgent({ id: 'session-blank-nohost', cwd: wsCwd, initial: undefined })
  for (const fn of [...(noHostListeners.get('agent/created') ?? [])]) fn({ agent: blankNoHost.agent, source: 'startup' })
  assert.deepEqual(blankNoHost.selected, { provider: 'step', model: 'step-5-pro', reasoningEffort: 'high' },
    'blank new tab still receives workspace hub default when host default is absent')
  offNoHost()

  // Case G: agent/disposed evicts disposed handles and plugin teardown clears branchHandles + ownedHandles
  const { attachSessionDeletion } = await import('../src/session-cleanup.ts')
  const { trackOwnedHandle, ownedHandleOf } = await import('../src/owned-handles.ts')
  const { branchHandles } = await import('../src/dispatch.ts')
  const lifecycleListeners = new Map()
  const lifecycleCtx = {
    on: (event, fn) => {
      const arr = lifecycleListeners.get(event) ?? []
      arr.push(fn)
      lifecycleListeners.set(event, arr)
      return () => { lifecycleListeners.set(event, (lifecycleListeners.get(event) ?? []).filter((x) => x !== fn)) }
    },
  }
  const offLifecycle = attachSessionDeletion(lifecycleCtx, store, { info() {}, warn() {} })
  const fakeBranchAgent = { id: 'branch-disposed-1' }
  const fakeOwnedAgent = { id: 'session-disposed-1' }
  branchHandles.set('branch-disposed-1', { agent: fakeBranchAgent, dispose: async () => {} })
  trackOwnedHandle('session-disposed-1', { agent: fakeOwnedAgent, dispose: async () => {} })
  for (const fn of [...(lifecycleListeners.get('agent/disposed') ?? [])]) {
    fn({ agent: fakeBranchAgent })
    fn({ agent: fakeOwnedAgent })
  }
  assert.equal(branchHandles.has('branch-disposed-1'), false, 'agent/disposed evicts disposed branch handle')
  assert.equal(ownedHandleOf('session-disposed-1'), undefined, 'agent/disposed evicts disposed owned handle')
  branchHandles.set('branch-teardown-1', { agent: { id: 'branch-teardown-1' }, dispose: async () => {} })
  trackOwnedHandle('session-teardown-1', { agent: { id: 'session-teardown-1' }, dispose: async () => {} })
  offLifecycle()
  assert.equal(branchHandles.size, 0, 'plugin teardown clears branchHandles so re-enable never reuses disposed handles')
  assert.equal(ownedHandleOf('session-teardown-1'), undefined, 'plugin teardown clears ownedHandles')

  // Case E: tab with already-recorded model/selection -> preserved!
  const recordedTab = makeTabAgent({
    id: 'session-recorded-1',
    cwd: wsCwd,
    initial: hostDefault,
    recordedEvents: [{ type: 'model/selection', data: hostDefault }],
  })
  emitCreated({ agent: recordedTab.agent, source: 'startup' })
  assert.equal(recordedTab.selected, undefined, 'already-recorded model/selection is preserved')

  // Case F: createHubSession with a host factory that ignores agentOptions and defaults to hostDefault ->
  //         guardCreatedModel(force:true) STILL records SuperMemory's configured hub default!
  const forcedCalls = []
  const hubSvcForce = new SupermemoryPanelService(store, serviceCtx({
    agentDefaultModel: { currentSelection: () => hostDefault },
    sessions: { get: () => undefined },
    agents: {
      get: () => undefined,
      create: async (opts) => {
        const fake = makeTabAgent({ id: opts.sessionId, cwd: wsCwd, initial: hostDefault })
        forcedCalls.push(fake)
        return { agent: fake.agent, dispose: async () => {} }
      },
    },
  }))
  const forcedHub = await hubSvcForce.createHubSession(wsCwd, {}, '')
  assert.equal(forcedHub.status, 'ok')
  assert.deepEqual(forcedCalls[0]?.selected, { provider: 'step', model: 'step-5-pro', reasoningEffort: 'high' },
    'createHubSession forces configured hub default even if host factory pre-populated host default')

  disposeHook()
  ok('新页签默认模型 + 宿主活性 ping：原生新建页签/createHubSession 均自动应用工作区中枢默认模型，不覆盖续跑/分支/显式选择')
}

// ---- Regressions #1, #2, #3 & Pre-existing #1 (DSH 0.4.0-rc.1 audit fixes) ----
{
  const { followupTopicSet } = await import('../src/panel/sessions.ts')
  const { setPanelMessageFactory } = await import('../src/panel.ts')
  const { purgeDeletedSessions } = await import('../src/session-cleanup.ts')
  const { branchHandles, forkFromParent } = await import('../src/dispatch.ts')
  const { resolveCapabilities } = await import('../src/capabilities.ts')
  const { workspaceKeyOf } = await import('../src/store.ts')

  // 1) Regression #1: followupTopicSet fresh branch keeps origin:'side' (hidden from sidebar)
  //    but NEVER sets parentSession (prevents DSH 0.4 collectDeletionSet cascade delete).
  const createdMetas = []
  const attachedPairs = []
  const wsA = { id: 'ws-a', attachSession: async (sid) => { attachedPairs.push({ ws: 'ws-a', sid }) } }
  const wsB = { id: 'ws-b', attachSession: async (sid) => { attachedPairs.push({ ws: 'ws-b', sid }) } }
  const fCwd = 'F:\\ws-followup-no-cascade'
  const fStore = fakeStore({
    topicsets: [['ts-fu', {
      workspaceKey: workspaceKeyOf(fCwd),
      title: '跟进不级联',
      summary: '',
      keywords: [],
      status: 'active',
      members: [{ sessionId: 'old-root-1', kind: 'root', title: '旧根会话', summary: '', status: 'offline', lastActiveAt: 1 }],
      createdAt: 1,
      updatedAt: 1,
    }]],
  })
  const fCtx = serviceCtx({
    agentDefaultModel: { currentSelection: () => ({ provider: 'qa', model: 'qa-model' }) },
    agentPresets: { defaultId: 'ptc', presetForSession: () => null, mount: async () => {}, resolve: async (id) => ({ id }) },
    workspaceRegistry: {
      resolveByPath: async () => wsA,
      resolveBySession: (sid) => (sid === 'old-root-1' ? wsB : undefined),
      create: async () => wsA,
    },
    agents: {
      get: () => undefined,
      resume: async () => { throw new Error('old root unavailable') },
      create: async (opts) => {
        createdMetas.push(opts.meta)
        return {
          agent: {
            id: opts.sessionId,
            session: { id: opts.sessionId, header: { cwd: fCwd, ...opts.meta }, append: () => {} },
            model: { current: () => opts.agentOptions, select: () => {} },
            followup: () => {},
          },
          dispose: async () => {},
        }
      },
    },
  })
  setPanelMessageFactory((input) => input)
  let fuRes
  try {
    fuRes = await followupTopicSet({ store: fStore, ctx: fCtx }, fCwd, 'ts-fu', '继续推进')
  } finally {
    setPanelMessageFactory(undefined)
  }
  assert.equal(fuRes.status, 'ok', 'followupTopicSet creates fresh branch cleanly')
  assert.equal(createdMetas.length, 1)
  assert.equal(createdMetas[0].origin, 'side', 'fresh followup branch keeps origin:side to stay hidden from left sidebar')
  assert.equal(createdMetas[0].parentSession, undefined, 'fresh followup branch MUST NOT set parentSession (avoids DSH 0.4 cascade delete)')
  assert.equal(attachedPairs[0]?.ws, 'ws-b', 'fresh followup branch still attaches to ownerSessionId workspace')
  branchHandles.delete(fuRes.id)

  // 2) Regression #2: hub-only deletion preserves live branch dispatch ledger & questions
  //    (with hubSessionId detached) while dropping undeliverable outbox rows targeting the deleted hub.
  const hubOnlyStore = {
    hubs: table([
      ['hub-gone', { workspaceKey: 'ws', sessionId: 'hub-gone', title: '已删中枢', source: 'panel', lastSource: 'panel', createdAt: 1, updatedAt: 1 }],
      ['hub-alive', { workspaceKey: 'ws', sessionId: 'hub-alive', title: '存活中枢', source: 'panel', lastSource: 'panel', createdAt: 1, updatedAt: 1 }],
    ]),
    sessionTitles: table([
      ['hub-gone', { workspaceKey: 'ws', sessionId: 'hub-gone', kind: 'hub', state: 'named', desiredTitle: '已删中枢', autoTitle: '', desiredFull: '', topic: '', lastWrittenTitle: '', source: '', attempts: 0, lastError: '', lockedReason: '', createdAt: 1, updatedAt: 1 }],
      ['branch-alive', { workspaceKey: 'ws', sessionId: 'branch-alive', kind: 'branch', state: 'named', desiredTitle: '活分支', autoTitle: '', desiredFull: '', topic: '', lastWrittenTitle: '', source: '', attempts: 0, lastError: '', lockedReason: '', createdAt: 1, updatedAt: 1 }],
    ]),
    routing: table([['hub-gone', { activeTopicSetId: 'ts-h', driftCount: 0, updatedAt: 1 }]]),
    hotcache: table(),
    topicsets: table([['ts-h', {
      workspaceKey: 'ws', title: '话题集', summary: '', keywords: [], status: 'active',
      members: [
        { sessionId: 'hub-gone', kind: 'root', title: '', summary: '', status: 'idle', modelOverridden: false, lastActiveAt: 1 },
        { sessionId: 'branch-alive', kind: 'fork', title: '活分支', summary: '', status: 'idle', modelOverridden: false, lastActiveAt: 2 },
      ],
      shapeFingerprint: '', shapeGeneratedAt: 0, createdAt: 1, updatedAt: 1, lastActiveAt: 2,
    }]]),
    dispatches: table([
      ['dsp-hub-gone', { topicSetId: 'ts-h', groupId: 'grp-gone', branchSessionId: 'branch-alive', hubSessionId: 'hub-gone', task: '保留任务台账', startSeq: 0, status: 'delivered', title: '任务标题', tags: ['tag1'], capability: 'read-write', createdAt: 1, updatedAt: 1 }],
      ['dsp-hub-alive', { topicSetId: 'ts-h', branchSessionId: 'branch-alive', hubSessionId: 'hub-alive', task: '另一中枢任务', startSeq: 5, status: 'dispatched', title: '任务二', tags: [], capability: 'read', createdAt: 2, updatedAt: 2 }],
    ]),
    outbox: table([
      ['ob-dead-hub', { dispatchId: 'dsp-hub-gone', kind: 'single', payload: 'p1', status: 'pending', enqueuedAt: 1, fromSessionId: 'branch-alive', task: '', topicSetTitle: '', capability: '' }],
      ['ob-dead-grp', { groupId: 'grp-gone', kind: 'group', payload: 'g1', status: 'pending', enqueuedAt: 1, task: '', topicSetTitle: '', capability: '' }],
      ['ob-live-hub', { dispatchId: 'dsp-hub-alive', kind: 'single', payload: 'p2', status: 'pending', enqueuedAt: 2, fromSessionId: 'branch-alive', task: '', topicSetTitle: '', capability: '' }],
    ]),
    questions: table([
      ['q-hub-gone', { dispatchId: 'dsp-hub-gone', branchSessionId: 'branch-alive', hubSessionId: 'hub-gone', branchTask: '保留任务台账', title: '待回答', question: '选A还是B？', options: ['A', 'B'], severity: 'medium', blocking: true, progress: '', defaultPlan: '', status: 'open', createdAt: 1, updatedAt: 1 }],
    ]),
    signals: table([
      // Bad sample + deleted session -> entire row MUST be deleted (not retained by 'not-json')
      ['task:bad-sample', { workspaceKey: 'ws', pattern: 'task:bad-sample', count: 2, lastSeen: 9000, examples: [], sequence: [], samples: ['not-json', '{"tools":["read"]}', JSON.stringify({ sessionId: 'hub-gone', at: 9000 })], sessions: ['hub-gone'], dispatches: [] }],
      // Samples-only reference (sessions: []) -> deleted cleanly
      ['task:samples-only', { workspaceKey: 'ws', pattern: 'task:samples-only', count: 1, lastSeen: 8000, examples: [], sequence: [], samples: [JSON.stringify({ sessionId: 'hub-gone', at: 8000 })], sessions: [], dispatches: [] }],
      // Small count recomputation + lastSeen recomputation: 3 occurrences (1 live at=1000, 2 deleted at=9000) -> count=1, lastSeen=1000
      ['task:small-recalc', { workspaceKey: 'ws', pattern: 'task:small-recalc', count: 3, lastSeen: 9000, examples: [], sequence: [], samples: [JSON.stringify({ sessionId: 'branch-alive', at: 1000 }), JSON.stringify({ sessionId: 'hub-gone', at: 8000 }), JSON.stringify({ sessionId: 'hub-gone', at: 9000 })], sessions: ['branch-alive', 'hub-gone'], dispatches: [] }],
      // High-frequency conservative deduction: count=12 across 5 live + 1 deleted -> count=11 (not truncated to 5!), lastSeen=4000
      ['task:high-freq', { workspaceKey: 'ws', pattern: 'task:high-freq', count: 12, lastSeen: 9500, examples: [], sequence: [], samples: [JSON.stringify({ sessionId: 's1', at: 1000 }), JSON.stringify({ sessionId: 's2', at: 2000 }), JSON.stringify({ sessionId: 's3', at: 3000 }), JSON.stringify({ sessionId: 's4', at: 4000 }), JSON.stringify({ sessionId: 'hub-gone', at: 9500 })], sessions: ['s1', 's2', 's3', 's4', 's5', 'hub-gone'], dispatches: [] }],
    ]),
    meta: table(),
  }
  const hubOnlySummary = await purgeDeletedSessions(hubOnlyStore, ['hub-gone'], { info() {}, warn() {} }, 12345)
  assert.ok(hubOnlyStore.dispatches.get('dsp-hub-gone'), 'live branch dispatch ledger is KEPT when only hub is deleted')
  assert.equal(hubOnlyStore.dispatches.get('dsp-hub-gone').hubSessionId, '', 'deleted hub is detached from live branch dispatch row')
  assert.equal(hubOnlyStore.dispatches.get('dsp-hub-gone').title, '任务标题', 'live branch dispatch metadata stays intact')
  assert.ok(hubOnlyStore.dispatches.get('dsp-hub-alive'), 'unrelated live hub dispatch stays intact')
  assert.equal(hubOnlyStore.outbox.get('ob-dead-hub'), undefined, 'undeliverable outbox row targeting deleted hub is removed')
  assert.equal(hubOnlyStore.outbox.get('ob-dead-grp'), undefined, 'undeliverable group outbox row targeting deleted hub is removed')
  assert.ok(hubOnlyStore.outbox.get('ob-live-hub'), 'outbox row for live branch targeting another live hub is KEPT')
  assert.ok(hubOnlyStore.questions.get('q-hub-gone'), 'live branch question is KEPT when only hub is deleted')
  assert.equal(hubOnlyStore.questions.get('q-hub-gone').hubSessionId, undefined, 'deleted hubSessionId is detached from live branch question')
  // 3) Regression #3 assertions:
  assert.equal(hubOnlyStore.signals.get('task:bad-sample'), undefined, 'malformed non-JSON & unattributed samples do not keep a dead signal alive')
  assert.equal(hubOnlyStore.signals.get('task:samples-only'), undefined, 'signal referenced only via samples is removed when that session is deleted')
  assert.equal(hubOnlyStore.signals.get('task:small-recalc')?.count, 1, 'small signal count deducts deleted samples (3 -> 1)')
  assert.equal(hubOnlyStore.signals.get('task:small-recalc')?.lastSeen, 1000, 'signal lastSeen recomputes from surviving samples max at')
  assert.equal(hubOnlyStore.signals.get('task:high-freq')?.count, 11, 'high-frequency signal uses conservative deduction (12 -> 11) without truncating to 5')
  assert.equal(hubOnlyStore.signals.get('task:high-freq')?.lastSeen, 4000, 'high-frequency signal lastSeen recomputes to max surviving sample at')
  assert.equal(hubOnlySummary.signals, 4)

  // 4) Pre-existing #1: forkFromParent works when parent is IDLE (openTurnStartSeq === null, lastTurn >= 1)
  //    AND when parent is MID-TURN (openTurnStartSeq > 0), and skips when lastTurn === 0.
  const forkAts = []
  const makeForkCtx = (parentSession, boundary) => ({
    get: () => undefined,
    agents: {
      get: (id) => (id === 'parent-branch' ? { id, session: parentSession } : undefined),
      turnBoundaryOf: () => boundary,
      createFromData: async (data) => ({
        agent: {
          id: data.childId,
          session: { id: data.childId, header: { cwd: 'F:\\ws-fork' }, append: () => {} },
          model: { current: () => ({ provider: 'qa', model: 'qa-model' }), select: () => {} },
        },
        dispose: async () => {},
      }),
    },
  })
  const makeParentSession = (seq, persistedEventCount) => ({
    id: 'parent-branch',
    ...(seq !== undefined ? { seq } : {}),
    readonlyView: () => ({
      ...(persistedEventCount !== undefined ? { persistedEventCount } : {}),
      fork: async (childId, opts) => {
        forkAts.push({ childId, at: opts.at })
        return { childId, opts }
      },
    }),
  })
  // Case A: Idle parent (DSH 0.4 sets openTurnStartSeq=null after turn/end!) with session.seq=6 -> forks at 5!
  const idleFork = await forkFromParent(
    makeForkCtx(makeParentSession(6, 6), { openTurnStartSeq: null, lastTurn: 1 }),
    fakeStore(),
    'parent-branch',
    'F:\\ws-fork',
    { provider: 'qa', model: 'qa-model' },
    {},
    resolveCapabilities('read-write'),
    { warn: () => {} },
  )
  assert.ok(idleFork?.sessionId, 'idle parent with openTurnStartSeq=null and lastTurn=1 MUST fork cleanly')
  assert.equal(forkAts.at(-1)?.at, 5, 'idle parent forks inclusively at session.seq - 1')
  branchHandles.delete(idleFork.sessionId)

  // Case B: Idle parent without session.seq falls back to readonlyView().persistedEventCount
  const persistedFork = await forkFromParent(
    makeForkCtx(makeParentSession(undefined, 8), { openTurnStartSeq: null, lastTurn: 2 }),
    fakeStore(),
    'parent-branch',
    'F:\\ws-fork',
    { provider: 'qa', model: 'qa-model' },
    {},
    resolveCapabilities('read-write'),
    { warn: () => {} },
  )
  assert.ok(persistedFork?.sessionId, 'idle parent falls back to persistedEventCount when session.seq is absent')
  assert.equal(forkAts.at(-1)?.at, 7, 'persistedEventCount fallback forks at persistedEventCount - 1')
  branchHandles.delete(persistedFork.sessionId)

  // Case C: Mid-turn parent (openTurnStartSeq=4, session.seq=7) -> forks strictly before open turn (at: 3)
  const midTurnFork = await forkFromParent(
    makeForkCtx(makeParentSession(7, 7), { openTurnStartSeq: 4, lastTurn: 2 }),
    fakeStore(),
    'parent-branch',
    'F:\\ws-fork',
    { provider: 'qa', model: 'qa-model' },
    {},
    resolveCapabilities('read-write'),
    { warn: () => {} },
  )
  assert.ok(midTurnFork?.sessionId, 'mid-turn parent forks cleanly before open turn')
  assert.equal(forkAts.at(-1)?.at, 3, 'mid-turn parent forks inclusively at openTurnStartSeq - 1')
  branchHandles.delete(midTurnFork.sessionId)

  // Case D: Brand-new parent with zero completed turns (openTurnStartSeq=null, lastTurn=0) -> skips fork
  const emptyFork = await forkFromParent(
    makeForkCtx(makeParentSession(0, 0), { openTurnStartSeq: null, lastTurn: 0 }),
    fakeStore(),
    'parent-branch',
    'F:\\ws-fork',
    { provider: 'qa', model: 'qa-model' },
    {},
    resolveCapabilities('read-write'),
    { warn: () => {} },
  )
  assert.equal(emptyFork, undefined, 'parent with zero completed turns skips fork cleanly')

  // 5) DSH 0.4 host-rule mirror (collectDeletionSet + sessionVisible) & Issue A end-to-end:
  //    hub deleted while branch is in-flight -> branch finishes single + group turns ->
  //    episodes & terminal dispatches saved, ZERO permanent pending outbox, branch releasable.
  const collectDeletionSet04 = (rootId, headers) => {
    const children = new Map()
    for (const h of headers) {
      if (h.parentSession === undefined) continue
      if (h.origin !== 'subagent' && h.origin !== 'side') continue
      const list = children.get(h.parentSession) ?? []
      if (!list.includes(h.id)) list.push(h.id)
      children.set(h.parentSession, list)
    }
    const out = [rootId]
    const seen = new Set(out)
    for (let i = 0; i < out.length; i += 1) {
      for (const child of children.get(out[i]) ?? []) {
        if (!seen.has(child)) { seen.add(child); out.push(child) }
      }
    }
    return out
  }
  const followupHeaders = [
    { id: 'old-root-1', origin: undefined, parentSession: undefined },
    { id: fuRes.id, origin: createdMetas[0].origin, parentSession: createdMetas[0].parentSession },
  ]
  assert.deepEqual(
    collectDeletionSet04('old-root-1', followupHeaders),
    ['old-root-1'],
    'DSH 0.4 collectDeletionSet does NOT cascade-delete followupTopicSet branch when old root is deleted',
  )
  const isNativeSidebarVisible04 = (header) => header.origin !== 'subagent' && header.origin !== 'side'
  assert.equal(isNativeSidebarVisible04(followupHeaders[1]), false, 'origin:side keeps branch hidden from native left sidebar (§1.5)')

  const { settleOpenDispatches, flushObserve } = await import('../src/observe.ts')
  const { releasableBranches } = await import('../src/dispatch.ts')
  const inflightStore = {
    hubs: table([['hub-inflight-gone', { workspaceKey: 'ws', sessionId: 'hub-inflight-gone', title: '运行中被删中枢', source: 'panel', lastSource: 'panel', createdAt: 1, updatedAt: 1 }]]),
    sessionTitles: table(),
    routing: table(),
    hotcache: table(),
    topicsets: table([['ts-inflight', {
      workspaceKey: 'ws', title: '中枢被删后分支完成', summary: '', keywords: [], status: 'active',
      members: [{ sessionId: 'branch-inflight', kind: 'fork', title: '运行中分支', summary: '', status: 'live', modelOverridden: false, lastActiveAt: 1000 }],
      shapeFingerprint: '', shapeGeneratedAt: 0, createdAt: 1, updatedAt: 1, lastActiveAt: 1000,
    }]]),
    dispatches: table([
      ['dsp-inflight-single', { topicSetId: 'ts-inflight', branchSessionId: 'branch-inflight', hubSessionId: 'hub-inflight-gone', task: '单发任务', startSeq: 0, status: 'dispatched', title: '单发任务', tags: [], capability: 'read-write', createdAt: 10, updatedAt: 10 }],
      ['dsp-inflight-group', { topicSetId: 'ts-inflight', groupId: 'grp-inflight', branchSessionId: 'branch-inflight', hubSessionId: 'hub-inflight-gone', task: '组内任务', startSeq: 4, status: 'dispatched', title: '组内任务', tags: [], capability: 'read-write', createdAt: 20, updatedAt: 20 }],
    ]),
    outbox: table(),
    episodes: table(),
    questions: table(),
    signals: table(),
    meta: table(),
  }
  // Step A: permanently delete the hub while branch-inflight is still running.
  await purgeDeletedSessions(inflightStore, ['hub-inflight-gone'], { info() {}, warn() {} }, 2000)
  assert.equal(inflightStore.dispatches.get('dsp-inflight-single')?.hubSessionId, '')
  assert.equal(inflightStore.dispatches.get('dsp-inflight-group')?.hubSessionId, '')

  // Step B: branch finishes both turns and settleOpenDispatches runs.
  const inflightEvents = [
    { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '[supermemory-dispatch]\n单发任务' }], source: { kind: 'user' } } },
    { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '单发任务已完成。' }] } } },
    { seq: 3, type: 'turn/end', data: { reason: { kind: 'completed' } } },
    { seq: 5, type: 'user/message', data: { content: [{ type: 'text', text: '[supermemory-dispatch]\n组内任务' }], source: { kind: 'user' } } },
    { seq: 6, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '组内任务已完成。' }] } } },
    { seq: 7, type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ]
  const inflightCtx = {
    get: (k) => (k === 'sessionPersistence'
      ? { open: async () => ({ read: async () => ({ events: inflightEvents }), close: async () => {} }) }
      : undefined),
    agents: { get: () => undefined },
  }
  await settleOpenDispatches(
    { ctx: inflightCtx, store: inflightStore, config: { enabled: true, maxTokensPolicy: 'deliver-partial' }, logger: { info() {}, warn() {} } },
    'branch-inflight',
  )
  await flushObserve({ ctx: inflightCtx, store: inflightStore, config: { enabled: true, maxTokensPolicy: 'deliver-partial' }, logger: { info() {}, warn() {} } })
  assert.equal(inflightStore.dispatches.get('dsp-inflight-single')?.status, 'delivered', 'detached single dispatch still settles to delivered')
  assert.equal(inflightStore.dispatches.get('dsp-inflight-group')?.status, 'delivered', 'detached group dispatch still settles to delivered')
  assert.equal(inflightStore.episodes.size, 2, 'episodes are still archived for both completed dispatches')
  assert.equal(inflightStore.outbox.size, 0, 'no permanent pending outbox row is created when destination hub was deleted')

  // Step C: releasableBranches can release the idle branch (and is not blocked even by a pre-existing orphan outbox row).
  branchHandles.set('branch-inflight', { agent: { id: 'branch-inflight' }, dispose: async () => {} })
  try {
    const memberNow = inflightStore.topicsets.get('ts-inflight').members[0].lastActiveAt
    assert.deepEqual(
      releasableBranches(inflightStore, memberNow + 60_000, 10_000),
      ['branch-inflight'],
      'idle branch with detached hub is cleanly releasable',
    )
    await inflightStore.outbox.put('dlv-legacy-orphan', {
      dispatchId: 'dsp-inflight-single', kind: 'single', payload: 'orphan', status: 'pending', enqueuedAt: 1, task: '', topicSetTitle: '', capability: '',
    })
    assert.deepEqual(
      releasableBranches(inflightStore, memberNow + 60_000, 10_000),
      ['branch-inflight'],
      'even a legacy orphan pending outbox row for a detached hub does not block branch release',
    )
  } finally {
    branchHandles.delete('branch-inflight')
  }

  // Step D (N2): detached branch failing with `aborted` (no outbox & no episode)
  // still persists `partialSummary` on the dispatch row so getBranchDetail surfaces 「已完成部分」.
  const { getBranchDetail: getDetailN2 } = await import('../src/panel/sessions.ts')
  const cwdN2 = 'F:\\ws-detached-abort'
  const wsN2 = workspaceKeyOf(cwdN2)
  const abortStore = {
    hubs: table(),
    sessionTitles: table(),
    routing: table(),
    hotcache: table(),
    topicsets: table([['ts-n2', {
      workspaceKey: wsN2, title: '解绑中止保留部分成果', summary: '', keywords: [], status: 'active',
      members: [{ sessionId: 'branch-abort-n2', kind: 'fork', title: '中止分支', summary: '', status: 'live', modelOverridden: false, lastActiveAt: 1000 }],
      shapeFingerprint: '', shapeGeneratedAt: 0, createdAt: 1, updatedAt: 1, lastActiveAt: 1000,
    }]]),
    dispatches: table([
      ['dsp-abort-n2', { topicSetId: 'ts-n2', branchSessionId: 'branch-abort-n2', hubSessionId: '', task: '重构配置解析', startSeq: 0, status: 'dispatched', title: '重构配置解析', tags: [], capability: 'read-write', createdAt: 10, updatedAt: 10 }],
    ]),
    outbox: table(),
    episodes: table(),
    questions: table(),
    signals: table(),
    meta: table(),
  }
  const abortEvents = [
    { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '[supermemory-dispatch]\n重构配置解析' }], source: { kind: 'user' } } },
    { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已完成前两步配置迁移，第三步中途被中止。' }] } } },
    { seq: 3, type: 'turn/end', data: { reason: { kind: 'aborted' } } },
  ]
  const abortCtx = {
    get: (k) => (k === 'sessionPersistence'
      ? { open: async () => ({ read: async () => ({ events: abortEvents }), close: async () => {} }) }
      : undefined),
    agents: { get: () => undefined },
  }
  await settleOpenDispatches(
    { ctx: abortCtx, store: abortStore, config: { enabled: true, maxTokensPolicy: 'deliver-partial' }, logger: { info() {}, warn() {} } },
    'branch-abort-n2',
  )
  assert.equal(abortStore.dispatches.get('dsp-abort-n2')?.status, 'failed')
  assert.equal(abortStore.outbox.size, 0, 'detached aborted dispatch writes zero pending outbox rows')
  assert.equal(abortStore.episodes.size, 0, 'aborted turn does not pollute completed episodes archive')
  assert.ok(
    abortStore.dispatches.get('dsp-abort-n2')?.partialSummary?.includes('已完成前两步配置迁移'),
    'aborted turn persists bounded partialSummary directly on the dispatch row',
  )
  const abortDetail = getDetailN2({ store: abortStore, ctx: undefined }, cwdN2, 'branch-abort-n2')
  assert.ok(
    abortDetail?.failure?.partial?.includes('已完成前两步配置迁移'),
    'getBranchDetail surfaces partial work even when no outbox or episode row exists (N2)',
  )

  ok('DSH 0.4.0-rc.1 审计修复回归：followupTopicSet 无 parentSession（镜像 collectDeletionSet）/ 删中枢保活分支台账+完成后无永久 pending outbox+可释放+中止保留 partialSummary / signal 坏样本剔除+重算 / forkFromParent 空闲与运行中父分支')
}

console.log(String.fromCharCode(10) + passed + ' checks passed')

process.exit(0)
