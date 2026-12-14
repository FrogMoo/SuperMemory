/**
 * branch-reuse-smoke — R63 (Q12-Q17) relevance-driven branch lifecycle.
 *
 * Host-free: the PURE decision layer (branch-purpose / branch-handoff) plus the
 * REAL runDispatch acquisition path are driven with a stubbed agent registry, so
 * every rule below is a regression gate independent of a DSH deployment.
 *
 * Covers (task contract):
 *  R63-1  purpose derivation: stable duty, CJK bigram tokenisation, scope/deliverable
 *  R63-2  high continuity -> auto reuse (same duty, direct follow-up)
 *  R63-3  same topic, different duty -> NEW + bounded handoff summary
 *  R63-4  grey zone -> NEW + summary + structured observation (no model re-judge)
 *  R63-5  weak topic -> NEW without a summary
 *  R63-6  unclear purpose (task / branch) -> NEW
 *  R63-7  busy branch: auto never merges; explicit continue queues
 *  R63-8  failed / interrupted latest terminal -> never auto
 *  R63-9  capability mismatch -> NEW; live reuse re-applies the capability profile
 *  R63-10 explicit seal blocks auto; unseal restores eligibility; reuse count never seals
 *  R63-11 cross-hub reuse passes the SAME gates (no hub filter)
 *  R63-12 parallel group: one reuse + distinct fresh branches (no merge)
 *  R63-13 fork failure -> NEW (never silently reuse an idle branch)
 *  R63-14 relay/resume invariants: dispatch row keeps hubSessionId/startSeq/open status
 *  R63-15 many reuses + continuous high continuity -> still reusable (Q15: no cap)
 *
 * Usage: node scripts/branch-reuse-smoke.mjs
 */
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

if (!process.execArgv.includes('--experimental-transform-types')) {
  const child = spawnSync(
    process.execPath,
    ['--experimental-transform-types', process.argv[1], ...process.argv.slice(2)],
    { stdio: 'inherit' },
  )
  process.exit(child.status ?? 1)
}

const { runDispatch } = await import('../src/dispatch.ts')
const { sealBranch, unsealBranch, branchMemberOf } = await import('../src/topicsets.ts')
const {
  tokenize, derivePurpose, evaluateReuse, candidateFactsFor, purposeClarity,
  TOPIC_HIGH_THRESHOLD,
} = await import('../src/branch-purpose.ts')
const { buildHandoffSummary, HANDOFF_MAX } = await import('../src/branch-handoff.ts')
const { listHubBranches, isOpenDispatch } = await import('../src/hub-branches.ts')

const NOW = 1796500000000
const WS = 'F:/r63-ws'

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

function makeStore(seed = {}) {
  return {
    topicsets: table(seed.topicsets ?? []),
    dispatches: table(seed.dispatches ?? []),
    episodes: table(seed.episodes ?? []),
    outbox: table(seed.outbox ?? []),
    routing: table(seed.routing ?? []),
    hubs: table(seed.hubs ?? []),
    questions: table(seed.questions ?? []),
    meta: table(seed.meta ?? []),
  }
}

function member(sessionId, extra = {}) {
  return {
    sessionId, kind: 'fork', title: '', summary: '', status: 'idle',
    modelOverridden: false, lastActiveAt: NOW - 1000, ...extra,
  }
}

function dispatchRow(branchSessionId, task, extra = {}) {
  return {
    topicSetId: 'ts-1', branchSessionId, task, hubSessionId: 'hub-other',
    startSeq: 0, status: 'delivered', capability: 'read-write',
    createdAt: NOW - 2000, updatedAt: NOW - 500, ...extra,
  }
}

function topicSet(over = {}) {
  return {
    workspaceKey: WS, title: '构建', summary: '', keywords: ['构建'], status: 'active',
    members: [], createdAt: NOW, updatedAt: NOW, lastActiveAt: NOW, ...over,
  }
}

function episode(branchSessionId, summaryText, extra = {}) {
  return {
    topicSetId: 'ts-1', branchSessionId, timeStart: NOW - 3000, timeEnd: NOW - 1000,
    summary: summaryText, result: summaryText, decisions: [], files: [], nextSteps: [],
    reqIds: [], sourceSessionId: branchSessionId, sourceSeqStart: 0, sourceSeqEnd: 1, ...extra,
  }
}

/** One fixture: store + stubbed ctx. Live agents are given by id. */
function fixture({ set, dispatches = [], episodes = [], live = [], resumeFails = true } = {}) {
  const store = makeStore({
    topicsets: [['ts-1', set]],
    dispatches: dispatches.map((row, index) => ['d-old-' + index, row]),
    episodes: episodes.map((row, index) => ['epi-' + index, row]),
  })
  const created = []
  const followups = []
  const restrictCalls = []
  const agents = {}
  for (const id of live) {
    agents[id] = {
      id,
      session: { header: { cwd: WS } },
      followup: (message) => { followups.push({ id, message }) },
    }
  }
  const ctx = {
    agents: {
      get: (id) => agents[id],
      create: async (options) => {
        created.push(options)
        const agent = {
          id: options.sessionId,
          session: { header: { cwd: WS } },
          followup: (message) => { followups.push({ id: options.sessionId, message }) },
        }
        agents[options.sessionId] = agent
        return { agent, dispose: async () => {} }
      },
      resume: async () => { throw new Error('resume not available in this smoke' + (resumeFails ? '' : ' (unexpected)')) },
      turnBoundaryOf: () => ({ openTurnStartSeq: null, lastTurn: 0 }),
    },
    sessions: { get: () => ({ seq: 0, append: () => {} }) },
    tools: { restrict: (filter) => { restrictCalls.push(filter); return () => {} } },
    get: (name) => (name === 'agentDefaultModel'
      ? { currentSelection: () => ({ provider: 'host', model: 'host-model' }) }
      : undefined),
  }
  return { store, ctx, created, followups, restrictCalls, cwd: WS }
}

function deps(f) {
  return {
    ctx: f.ctx,
    store: f.store,
    logger: { info: () => {}, warn: () => {} },
    createMessage: (input) => input,
  }
}

let passed = 0
const ok = (label) => { passed += 1; console.log('ok - ' + label) }
const lastRow = (f) => {
  const rows = [...f.store.dispatches.entries()].filter(([id]) => !id.startsWith('d-old-'))
  assert.ok(rows.length >= 1, 'at least one new dispatch row')
  rows.sort((left, right) => (left[1].updatedAt - right[1].updatedAt) || (left[1].createdAt - right[1].createdAt))
  return rows[rows.length - 1][1]
}

async function dispatch(f, args, hub = 'hub-1') {
  return runDispatch(deps(f), { topicSetId: 'ts-1', ...args }, {
    agent: { id: hub, session: { header: { cwd: f.cwd } } },
  })
}

// ---- R63-1: purpose derivation / CJK tokenisation ----
{
  const tokensA = tokenize('修构建')
  const tokensB = tokenize('修构建 甲')
  assert.deepEqual(tokensB, tokensA, 'the ordinal suffix does not change CJK duty tokens')
  assert.ok(tokensA.includes('构建'), 'CJK bigram tokenisation keeps 构建')
  const a = derivePurpose({ task: '修复分页组件', topicTags: ['分页'] })
  const b = derivePurpose({ task: '修复分页组件', topicTags: ['分页'] })
  assert.equal(a.key, b.key, 'the same duty derives the same purpose key (deterministic)')
  assert.ok(purposeClarity(a), 'a fix task has a clear purpose')
  const scope = derivePurpose({ task: '修复 src/ui/pagination.ts 的边界' }).scope
  assert.deepEqual(scope, ['src/ui'], 'file scope normalises to the top-two directories')
  const vague = derivePurpose({ task: '继续弄一下' })
  assert.equal(purposeClarity(vague), false, 'a vague task has no clear purpose')
  const setWith = topicSet({ members: [member('branch-b1', { title: '无关标题' })] })
  const summaryStore = makeStore({
    topicsets: [['ts-1', setWith]],
    dispatches: [['d1', dispatchRow('branch-b1', '无关标题')]],
    episodes: [['e1', episode('branch-b1', '交付摘要：分页边界已确认')]],
  })
  const facts = candidateFactsFor(summaryStore, setWith, setWith.members[0], NOW)
  assert.ok(facts.outcomeTokens.includes('分页'), 'the delivery summary contributes duty evidence (成果摘要)')
  ok('R63-1 用途指纹：CJK bigram 分词、序号后缀不影响、文件范围归一、用途清晰度、成果摘要参与判定')
}

// ---- R63-2: high continuity -> auto reuse ----
{
  const f = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建')],
    live: ['branch-b1'],
  })
  const result = await dispatch(f, { task: '修构建 甲' })
  const row = lastRow(f)
  assert.equal(result.status, 'dispatched')
  assert.equal(row.branchSessionId, 'branch-b1', 'the same-duty direct follow-up reuses the branch')
  assert.equal(row.acquireAction, 'reused')
  assert.equal(row.acquireReason, 'same-purpose-continuation')
  assert.equal(f.created.length, 0, 'no fresh branch is created')
  assert.ok(String(result.message).includes('复用'), 'the receipt says the branch was reused')
  assert.ok(String(result.reason).includes('reused:'), 'the receipt reason is action:reason')
  // R63 integration: the same decision is also exposed in structured form.
  assert.equal(result.action, 'reused', 'the receipt names the acquisition action')
  assert.equal(result.reused.branchSessionId, 'branch-b1')
  assert.equal(result.reused.reuseCount, 0, 'the receipt reports the count BEFORE this reuse')
  assert.equal(result.reused.purposeMatch, true, 'same-purpose continuation reports purposeMatch')
  assert.deepEqual(result.dimensions, { topicSimilarity: 'high', continuity: 'high' }, 'the two dimensions are reported separately')
  assert.equal(result.candidatesConsidered, 1)
  assert.deepEqual(result.rejected, [], 'an eligible candidate is not listed as rejected')
  const note = branchMemberOf(f.store, 'ts-1', 'branch-b1')
  assert.equal(note.reuseCount, 1, 'the reuse counter is recorded (observation only)')
  assert.ok(note.purposeKey, 'the member purpose is backfilled for legacy rows')
  ok('R63-2 高连续性直接后续：auto 复用同一分支，回执写明复用原因，计数仅观测')
}

// ---- R63-3: same topic, different duty -> NEW + handoff summary ----
{
  const f = fixture({
    set: topicSet({ keywords: ['发布', '流水线'], title: '发布流水线', members: [member('branch-b1', { title: '修复发布流水线脚本' })] }),
    dispatches: [dispatchRow('branch-b1', '修复发布流水线脚本')],
    episodes: [episode('branch-b1', '已修复发布流水线的打包脚本，关键决策：保留旧入口；下一步：补一条冒烟')],
    live: ['branch-b1'],
  })
  const result = await dispatch(f, { task: '编写发布流水线文档' })
  const row = lastRow(f)
  assert.equal(f.created.length, 1, 'a different duty creates a fresh branch')
  assert.equal(row.branchSessionId, f.created[0].sessionId)
  assert.equal(row.acquireAction, 'new')
  assert.equal(row.acquireReason, 'same-topic-different-duty')
  assert.ok(String(row.handoff).includes('已修复发布流水线'), 'the handoff summary comes from the previous episode')
  assert.ok(String(row.handoff).length <= HANDOFF_MAX, 'the handoff summary is bounded')
  const followup = f.followups.find((entry) => entry.id === f.created[0].sessionId)
  assert.ok(followup && String(followup.message.content[0].text).includes('[前序结论摘要'), 'the new branch receives the handoff block')
  assert.equal(f.created.length, 1)
  ok('R63-3 同主题不同职责：新建分支 + 有界前序结论摘要（来自交付摘要，不复制日志）')
}

// ---- R63-4: grey zone -> NEW + summary + observation ----
{
  const f = fixture({
    set: topicSet({ keywords: ['订单', 'erp'], title: '订单系统', members: [member('branch-b1', { title: '修复订单导出模块' })] }),
    dispatches: [dispatchRow('branch-b1', '修复订单导出模块')],
    episodes: [episode('branch-b1', '已完成订单导出模块的修复')],
    live: ['branch-b1'],
  })
  const result = await dispatch(f, { task: '实现订单归档模块' })
  const row = lastRow(f)
  assert.equal(row.acquireAction, 'new')
  assert.equal(row.acquireReason, 'grey-zone', 'the grey zone is decided conservatively as NEW')
  assert.ok(String(row.handoff).includes('订单导出'), 'the grey zone carries a handoff summary')
  const diagnostics = JSON.parse(String(row.acquireDiagnostics))
  assert.equal(diagnostics.observation, 'grey-zone', 'the grey zone is recorded as a structured observation')
  assert.ok(String(result.message).includes('灰色区间'), 'the receipt explains the grey-zone decision')
  ok('R63-4 灰色区间：一律新建 + 摘要 + 结构化观测，不让模型当前二次判断')
}

// ---- R63-5: weak topic -> NEW without summary ----
{
  const f = fixture({
    set: topicSet({ keywords: ['发布'], title: '发布流程', members: [member('branch-b1', { title: '修复发布脚本' })] }),
    dispatches: [dispatchRow('branch-b1', '修复发布脚本')],
    live: ['branch-b1'],
  })
  const result = await dispatch(f, { task: '重构数据库连接池' })
  const row = lastRow(f)
  assert.equal(row.acquireAction, 'new')
  assert.equal(row.acquireReason, 'weak-topic')
  assert.equal(String(row.handoff ?? ''), '', 'a weak topic gets no handoff summary')
  assert.ok(String(result.message).includes('弱相关'), 'the receipt names the weak relevance')
  ok('R63-5 弱相关：全新分支且不带摘要')
}

// ---- R63-6: unclear purpose -> NEW ----
{
  const f = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建')],
    live: ['branch-b1'],
  })
  await dispatch(f, { task: '继续弄一下' })
  assert.equal(lastRow(f).acquireReason, 'task-purpose-unclear', 'an unclear NEW task is never auto-reused')

  const g = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '继续' })] }),
    dispatches: [],
    live: ['branch-b1'],
  })
  await dispatch(g, { task: '修复构建流水线' })
  assert.equal(lastRow(g).acquireReason, 'branch-purpose-unclear', 'an unclear EXISTING branch is gated out')
  ok('R63-6 用途不明确（新任务或旧分支）：一律新建，不自动复用')
}

// ---- R63-21: Q13 boundary — a legacy branch whose duty IS derivable may reuse ----
{
  // No purpose fields, and no dispatch ledger at all: the duty has to be derived
  // from the member title. "修构建" is clear (fix + scope token), so the branch is
  // eligible — Q13 only forbids auto when the purpose CANNOT be derived.
  const legacy = member('branch-legacy', { title: '修构建' })
  const f = fixture({ set: topicSet({ members: [legacy] }), dispatches: [], live: ['branch-legacy'] })
  const result = await dispatch(f, { task: '修构建 甲' })
  const row = lastRow(f)
  assert.equal(row.branchSessionId, 'branch-legacy', 'a clearly derivable legacy duty may be reused')
  assert.equal(result.action, 'reused')
  const diagnostics = JSON.parse(String(row.acquireDiagnostics))
  assert.ok(diagnostics.warnings.includes('health-unknown-legacy'),
    'legacy health stays an explicit observation, not a silent pass')
  assert.ok(String(branchMemberOf(f.store, 'ts-1', 'branch-legacy').purposeKey).length > 0,
    'the derived duty is backfilled on the reused member')
  ok('R63-21 旧分支：用途可明确派生→可复用并回填；派生不出才 new（Q13 边界）')
}

// ---- R63-7: busy branch: auto excludes, explicit continue queues ----
{
  const openRow = dispatchRow('branch-b1', '修构建', { status: 'dispatched', capability: 'read-write' })
  const f = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [openRow],
    live: ['branch-b1'],
  })
  await dispatch(f, { task: '修构建 甲' })
  const autoRow = lastRow(f)
  assert.equal(autoRow.acquireAction, 'new', 'auto never merges into a busy branch')
  assert.equal(autoRow.acquireReason, 'busy', 'the busy gate is explicit and visible in the reason')

  const g = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建', { status: 'dispatched' })],
    live: ['branch-b1'],
  })
  const cont = await dispatch(g, { task: '继续修构建', mode: 'continue' })
  const contRow = lastRow(g)
  assert.equal(contRow.branchSessionId, 'branch-b1', 'explicit continue may queue behind the busy branch')
  assert.equal(contRow.acquireAction, 'continued')
  assert.equal(contRow.acquireReason, 'explicit-continue')
  assert.ok(String(cont.message).includes('显式继续'), 'the receipt says it queued on explicit intent')

  // Explicit continue also bypasses the health/capability gates of a NEW task:
  // the user (or resume) already decided to continue THIS branch.
  const failedCont = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建', { status: 'failed', capability: 'read' })],
    live: ['branch-b1'],
  })
  await dispatch(failedCont, { task: '换一个完全不同的任务', mode: 'continue', capabilities: 'full' })
  assert.equal(lastRow(failedCont).acquireAction, 'continued',
    'explicit continue bypasses the new-task purpose/health/capability gates (same dispatch semantics)')
  assert.equal(lastRow(failedCont).branchSessionId, 'branch-b1')
  ok('R63-7 busy：auto 绝不合入；continue 显式排队且不受新任务复用门控（含失败分支）')
}

// ---- R63-8: failed / interrupted latest terminal -> never auto ----
{
  const failed = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建', { status: 'failed' })],
    live: ['branch-b1'],
  })
  const failedResult = await dispatch(failed, { task: '修构建 甲' })
  assert.equal(lastRow(failed).acquireReason, 'last-failed')
  assert.equal(failedResult.action, 'new', 'a gated-out decision is reported as new')
  assert.ok(failedResult.rejected.some((row) => row.why === 'last-failed'),
    'the structured receipt names WHY the candidate was rejected')

  const interrupted = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建', { status: 'interrupted' })],
    live: ['branch-b1'],
  })
  await dispatch(interrupted, { task: '修构建 甲' })
  assert.equal(lastRow(interrupted).acquireReason, 'last-interrupted')
  ok('R63-8 最近一次失败/中断：auto 永不复用（健康门禁）')
}

// ---- R63-9: capability mismatch -> NEW; live reuse re-applies capabilities ----
{
  const mismatch = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建', { capability: 'read' })],
    live: ['branch-b1'],
  })
  await dispatch(mismatch, { task: '修构建 甲', capabilities: 'full' })
  assert.equal(lastRow(mismatch).acquireReason, 'capability-mismatch', 'a different capability defaults to NEW')
  assert.equal(mismatch.created.length, 1)

  const reapply = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建', { capability: 'read-write' })],
    live: ['branch-b1'],
  })
  await dispatch(reapply, { task: '修构建 甲', capabilities: 'read-write' })
  assert.equal(lastRow(reapply).acquireAction, 'reused')
  assert.ok(reapply.restrictCalls.length > 0, 'reusing a LIVE branch re-applies the capability restriction')
  ok('R63-9 能力档位：不一致默认新建；live 复用重新 applyCapabilities')
}

// ---- R63-10: explicit seal + no count cap ----
{
  const seeded = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建', reuseCount: 50 })] }),
    dispatches: [dispatchRow('branch-b1', '修构建')],
    live: ['branch-b1'],
  })
  await dispatch(seeded, { task: '修构建 甲' })
  const row = lastRow(seeded)
  assert.equal(row.acquireAction, 'reused', 'a branch reused 50 times is STILL eligible (no count cap)')
  assert.equal(branchMemberOf(seeded.store, 'ts-1', 'branch-b1').reuseCount, 51)

  const sealed = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建')],
    live: ['branch-b1'],
  })
  assert.equal(await sealBranch(sealed.store, 'ts-1', 'branch-b1', '人工封存'), true)
  await dispatch(sealed, { task: '修构建 甲' })
  assert.equal(lastRow(sealed).acquireReason, 'sealed', 'an explicit seal blocks auto reuse')
  assert.equal(await unsealBranch(sealed.store, 'ts-1', 'branch-b1'), true)
  await dispatch(sealed, { task: '修构建 甲' })
  assert.equal(lastRow(sealed).acquireAction, 'reused', 'unseal restores eligibility (human decision is reversible)')
  ok('R63-10 显式封存：阻止 auto；可解除；复用次数永不触发封存（Q15 无上限）')
}

// ---- R63-11: cross-hub reuse passes the same gates ----
{
  const f = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建', { hubSessionId: 'hub-other' })],
    live: ['branch-b1'],
  })
  await dispatch(f, { task: '修构建 甲' }, 'hub-new')
  const row = lastRow(f)
  assert.equal(row.hubSessionId, 'hub-new')
  assert.equal(row.acquireAction, 'reused', 'another hub may reuse the branch (same topic set, same gates)')

  const failed = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建', { hubSessionId: 'hub-other', status: 'failed' })],
    live: ['branch-b1'],
  })
  await dispatch(failed, { task: '修构建 甲' }, 'hub-new')
  assert.equal(lastRow(failed).acquireReason, 'last-failed', 'cross-hub reuse passes the SAME health gate')
  ok('R63-11 跨中枢：可复用但同一套门禁（无 hub 过滤，失败/能力/封存同样拦截）')
}

// ---- R63-12: parallel group -> one reuse + distinct fresh branches ----
{
  const f = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建')],
    live: ['branch-b1'],
  })
  const result = await dispatch(f, { tasks: ['修构建 甲', '修构建 乙', '修构建 丙'] })
  assert.equal(result.branches.length, 3, 'every task owns a receipt row')
  const branches = result.branches.map((row) => row.branchSessionId)
  assert.equal(new Set(branches).size, 3, 'each group task claims a DISTINCT branch')
  assert.equal(branches[0], 'branch-b1', 'the first task reuses the matching idle branch')
  assert.equal(f.created.length, 2, 'the remaining tasks create fresh branches')
  const rows = [...f.store.dispatches.entries()].filter(([id]) => !id.startsWith('d-old-'))
  const actions = rows.map(([, row]) => row.acquireAction).sort()
  assert.deepEqual(actions, ['new', 'new', 'reused'], 'each acquisition is recorded per member')
  assert.ok(String(result.message).includes('分支获取'), 'the group receipt summarises how branches were acquired')
  ok('R63-12 并行组：独占分支（一次复用 + 两个新建），逐任务记录获取方式')
}

// ---- R63-13: fork failure -> NEW ----
{
  const f = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建')],
    live: ['branch-b1'],
  })
  await dispatch(f, { task: '换一种实现方式', mode: 'fork' })
  const row = lastRow(f)
  assert.equal(f.created.length, 1, 'a failed fork creates a fresh branch')
  assert.equal(row.branchSessionId, f.created[0].sessionId, 'the task is never merged into the idle branch after a fork failure')
  assert.equal(row.acquireAction, 'new')
  assert.equal(row.acquireReason, 'fork-failed-new')

  const noParent = fixture({ set: topicSet({ members: [] }), dispatches: [] })
  await dispatch(noParent, { task: '需要完整前缀的任务', mode: 'fork' })
  assert.equal(lastRow(noParent).acquireReason, 'fork-no-parent', 'fork without a parent also falls back to NEW')
  ok('R63-13 fork 失败/无父分支：只能新建（绝不静默复用空闲分支）；fork 只走显式前缀继承')
}

// ---- R63-14: relay/resume invariants ----
{
  const f = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建' })] }),
    dispatches: [dispatchRow('branch-b1', '修构建')],
    live: ['branch-b1'],
  })
  await dispatch(f, { task: '修构建 甲' }, 'hub-relay')
  const row = lastRow(f)
  assert.equal(row.hubSessionId, 'hub-relay', 'relay target survives reuse')
  assert.equal(typeof row.startSeq, 'number', 'startSeq is still recorded')
  assert.equal(isOpenDispatch(row), true, 'the dispatch is open until observation settles')
  assert.equal(f.store.dispatches.get('d-old-0').status, 'delivered', 'the previous delivered row is untouched')
  const card = listHubBranches(f.store, 'hub-relay')
  assert.equal(card.length, 1)
  assert.equal(card[0].branchSessionId, 'branch-b1')
  assert.equal(card[0].status, 'working', 'the relay projection still sees the open dispatch')
  ok('R63-14 relay/resume 不变量：hubSessionId/startSeq/open 状态保持不变，旧行不被改写')
}

// ---- R63-15: continuity is the gate, not the reuse count ----
{
  const f = fixture({
    set: topicSet({ members: [member('branch-b1', { title: '修构建', reuseCount: 99 })] }),
    dispatches: [dispatchRow('branch-b1', '修构建')],
    live: ['branch-b1'],
  })
  await dispatch(f, { task: '继续修构建 甲' })
  assert.equal(lastRow(f).acquireAction, 'reused', '99 reuses + continuous high continuity is still reusable')
  ok('R63-15 很多次但持续高连续：仍可复用（次数只观测，不作门禁/封存依据）')
}

// ---- R63-17: multi-candidate ranking (continuity first, lastActive = tie-break) ----
{
  const buildStore = (members, dispatches) => makeStore({
    topicsets: [['ts-1', topicSet({ members })]],
    dispatches: dispatches.map((row, index) => ['d-old-' + index, row]),
  })
  const set = topicSet({ members: [] })
  const oldContinuation = member('branch-old', { title: '修构建', lastActiveAt: NOW - 10 * 86400000 })
  const newDifferent = member('branch-new', { title: '编写构建文档', lastActiveAt: NOW - 1000 })
  const store1 = buildStore([oldContinuation, newDifferent], [
    dispatchRow('branch-old', '修构建'),
    dispatchRow('branch-new', '编写构建文档'),
  ])
  const taskPurpose = derivePurpose({ task: '修构建 甲', topicTags: ['构建'] })
  const facts1 = [oldContinuation, newDifferent].map((row) => candidateFactsFor(store1, set, row, NOW))
  const decision1 = evaluateReuse({
    mode: 'auto', task: '修构建 甲', taskPurpose, requestedCapability: 'read-write', topicSet: set, now: NOW,
  }, facts1)
  assert.equal(decision1.action, 'reuse')
  assert.equal(decision1.chosen.facts.branchSessionId, 'branch-old',
    'a higher-continuity candidate wins even when it is the older one')

  const olderTwin = member('branch-twin-old', { title: '修构建', lastActiveAt: NOW - 5 * 86400000 })
  const newerTwin = member('branch-twin-new', { title: '修构建', lastActiveAt: NOW - 1000 })
  const store2 = buildStore([olderTwin, newerTwin], [
    dispatchRow('branch-twin-old', '修构建', { createdAt: NOW - 6 * 86400000, updatedAt: NOW - 5 * 86400000 }),
    dispatchRow('branch-twin-new', '修构建', { createdAt: NOW - 2000, updatedAt: NOW - 1000 }),
  ])
  const facts2 = [olderTwin, newerTwin].map((row) => candidateFactsFor(store2, set, row, NOW))
  const decision2 = evaluateReuse({
    mode: 'auto', task: '修构建 甲', taskPurpose, requestedCapability: 'read-write', topicSet: set, now: NOW,
  }, facts2)
  assert.equal(decision2.chosen.facts.branchSessionId, 'branch-twin-new',
    'lastActive is the tie-break only, never the primary ranking key')
  ok('R63-17 多候选排序：任务连续性/用途一致性优先，lastActive 仅同分次条件')
}

// ---- R63-18: explicit purpose parameter is recorded (integration-ready) ----
{
  const f = fixture({
    set: topicSet({ members: [] }),
    dispatches: [],
  })
  const result = await dispatch(f, { task: '整理构建脚本的输出', purpose: '发布流程审查' })
  const row = lastRow(f)
  assert.equal(result.status, 'dispatched')
  assert.equal(row.purpose, '发布流程审查', 'an explicit purpose becomes the dispatch-row duty label')
  assert.ok(String(row.acquireReason).length > 0, 'the acquisition reason is still recorded')
  // Integration: the TOOL now exposes purpose and passes the whole args object
  // through to runDispatch (no second, divergent parameter list).
  const { readFileSync } = await import('node:fs')
  const toolsSource = readFileSync('src/tools.ts', 'utf8')
  assert.ok(toolsSource.includes("purpose: {") && toolsSource.includes('显式声明本任务的用途'),
    'memory_dispatch declares the optional purpose parameter')
  assert.ok(toolsSource.includes('return await runDispatch(deps.dispatch, args, exec)'),
    'the tool passes purpose (and every other arg) straight to runDispatch')
  assert.ok(toolsSource.includes("action: { type: 'string', enum: ['reused', 'continued', 'new', 'forked'] }"),
    'the dispatch receipt schema exposes the structured action')
  assert.ok(toolsSource.includes('reused: {') && toolsSource.includes('topicSimilarity'),
    'the receipt schema exposes reused + the two dimensions')
  ok('R63-18 显式 purpose：工具参数已接线、runDispatch 落库、回执暴露结构化 action/reused/dimensions')
}

// ---- R63-20: age / context are OBSERVED only, never a gate (Q17=A) ----
{
  const old = member('branch-old', {
    title: '修构建',
    lastActiveAt: NOW - 400 * 86400000,
    lastContextChars: 900000,
  })
  const f = fixture({
    set: topicSet({ members: [old] }),
    // The ledger's last activity also has to be old: lastActiveAt is the LATER of
    // the member row and its dispatch ledger, so a fresh dispatch would mask age.
    dispatches: [dispatchRow('branch-old', '修构建', {
      createdAt: NOW - 405 * 86400000,
      updatedAt: NOW - 400 * 86400000,
    })],
    live: ['branch-old'],
  })
  const result = await dispatch(f, { task: '修构建 甲' })
  assert.equal(lastRow(f).acquireAction, 'reused', 'an old + large-context branch is still reusable')
  assert.equal(result.action, 'reused')
  const diagnostics = JSON.parse(String(lastRow(f).acquireDiagnostics))
  assert.ok(diagnostics.warnings.includes('branch-older-than-30d'), 'age is recorded as an observation warning')
  assert.ok(diagnostics.warnings.includes('context-large-observed'), 'context size is recorded as an observation warning')
  assert.ok(typeof diagnostics.ageDays === 'number' && diagnostics.ageDays > 300, 'age days are exposed for calibration')
  ok('R63-20 年龄/上下文：只观测告警，不阻塞复用（Q17=A）')
}

// ---- R63-19: hub role prompt no longer teaches idle-first / count guidance ----
{
  const { readFileSync } = await import('node:fs')
  const role = readFileSync('src/hub-role-text.ts', 'utf8')
  assert.ok(!role.includes('复用空闲分支'), 'the old idle-first auto guidance is gone')
  assert.ok(!role.includes('已完成或空闲的分支优先续派'), 'the old idle-first continuation guidance is gone')
  assert.ok(role.includes('同一用途'), 'the new rule names the same-duty condition')
  assert.ok(role.includes('前序结论摘要'), 'the new rule explains the new+handoff behaviour')
  assert.ok(role.includes('不设复用次数上限'), 'the new rule states that reuse counts are not a cap')
  ok('R63-19 中枢角色文案：空闲优先/次数导向已替换为「同一用途 + 直接后续 + 无次数上限」')
}

// ---- handoff module: unknown is explicit, never fabricated ----
{
  const store = makeStore()
  const unknown = buildHandoffSummary(store, 'branch-missing')
  assert.equal(unknown.source, 'unknown')
  assert.ok(unknown.text.includes('未知'), 'a missing summary is explicitly unknown')
  const big = 'x'.repeat(4000)
  const store2 = makeStore({
    dispatches: [['d1', dispatchRow('branch-x', 'task')]],
    episodes: [['e1', episode('branch-x', big)]],
  })
  const bounded = buildHandoffSummary(store2, 'branch-x')
  assert.equal(bounded.source, 'episode')
  assert.ok(bounded.text.length <= HANDOFF_MAX, 'the summary is bounded')
  assert.equal(bounded.truncated, true)
  ok('R63-16 交接摘要：缺失显式 unknown、超长有界截断、不编造')
}

// ---- R63-22: realistic related tasks reuse (non-identical wording, empty keywords, explicit purpose, self-healing) ----
{
  // 1) Auto-created topic set (keywords: [], full-sentence title) + realistic follow-up without file paths.
  const f1 = fixture({
    set: topicSet({
      title: '修复超级记忆面板中固化能力接受提案后无法刷新的问题',
      keywords: [],
      members: [member('branch-panel', { title: '修复超级记忆面板中固化能力接受提案后无法刷新的问题' })],
    }),
    dispatches: [dispatchRow('branch-panel', '修复超级记忆面板中固化能力接受提案后无法刷新的问题', { capability: 'full' })],
    live: ['branch-panel'],
  })
  const r1 = await dispatch(f1, { task: '继续修复超级记忆面板分支详情刷新卡住的问题', capabilities: 'full' })
  assert.equal(r1.action, 'reused', 'empty-keyword auto topic set reuses related same-duty branch')
  assert.equal(r1.branchSessionId, 'branch-panel')

  // 2) Same file path + same duty without "继续" follow-up keyword.
  const f2 = fixture({
    set: topicSet({
      title: '修复右侧栏分支详情问题',
      keywords: ['右侧栏', '分支详情'],
      members: [member('branch-side', { title: '修复 src/client/right-sidebar.tsx 加载中卡死' })],
    }),
    dispatches: [dispatchRow('branch-side', '修复 src/client/right-sidebar.tsx 分支详情一直显示加载中的问题', { capability: 'full' })],
    live: ['branch-side'],
  })
  const r2 = await dispatch(f2, { task: '修复 src/client/right-sidebar.tsx 多工作区切换时 cwd 为空不刷新的问题', capabilities: 'full' })
  assert.equal(r2.action, 'reused', 'same file scope + same duty reuses even without follow-up word')
  assert.equal(r2.branchSessionId, 'branch-side')

  // 3) "验证码" must NOT be misclassified as kind='verify'; "优化/调整" must NOT be rejected as unclear.
  const f3 = fixture({
    set: topicSet({
      title: '登录页面样式修复',
      keywords: ['登录页面', '样式'],
      members: [member('branch-login', { title: '修复登录页面密码输入框样式错位' })],
    }),
    dispatches: [dispatchRow('branch-login', '修复登录页面密码输入框样式错位')],
    live: ['branch-login'],
  })
  const r3 = await dispatch(f3, { task: '修复登录页面验证码按钮样式对齐错位' })
  assert.equal(r3.action, 'reused', '验证码 is not misclassified as verify; same-duty style fix reuses branch')
  assert.equal(r3.branchSessionId, 'branch-login')

  // 4) Explicit identical `purpose` always matches even when task wording differs.
  const f4 = fixture({
    set: topicSet({
      title: '右侧栏分支详情优化',
      keywords: ['右侧栏'],
      members: [member('branch-exp', {
        title: '修复右侧栏分支详情加载中问题',
        purpose: '修复右侧栏分支详情',
        purposeKey: derivePurpose({ task: '修复 src/client/right-sidebar.tsx 分支详情加载中问题', explicit: '修复右侧栏分支详情' }).key,
        purposeKind: 'fix',
        purposeDeliverable: 'code',
        purposeScope: ['src/client'],
      })],
    }),
    dispatches: [dispatchRow('branch-exp', '修复 src/client/right-sidebar.tsx 分支详情加载中问题', { capability: 'full' })],
    live: ['branch-exp'],
  })
  const r4 = await dispatch(f4, {
    task: '补齐 src/client/right-sidebar.tsx 切换工作区时的空态提示',
    purpose: '修复右侧栏分支详情',
    capabilities: 'full',
  })
  assert.equal(r4.action, 'reused', 'explicit identical purpose always matches and reuses')
  assert.equal(r4.reused?.purposeMatch, true)
  assert.equal(r4.branchSessionId, 'branch-exp')

  // 5) Legacy stored branch previously stamped 'general'/'unknown' (e.g. "排查...") self-heals and reuses on fix.
  const f5 = fixture({
    set: topicSet({
      title: '分支会话失败待处理排查',
      keywords: ['分支会话', '失败待处理'],
      members: [member('branch-inv', {
        title: '排查分支会话完成后显示失败待处理的原因',
        purpose: '任务 · 分支',
        purposeKey: 'p1-legacy-general',
        purposeKind: 'general',
        purposeDeliverable: 'unknown',
        purposeScope: [],
      })],
    }),
    dispatches: [dispatchRow('branch-inv', '排查分支会话完成后显示失败待处理的原因', { capability: 'full' })],
    live: ['branch-inv'],
  })
  const r5 = await dispatch(f5, { task: '修复分支会话完成后显示失败待处理的bug', capabilities: 'full' })
  assert.equal(r5.action, 'reused', 'legacy general/unknown branch self-heals and reuses from investigation to fix')
  assert.equal(r5.branchSessionId, 'branch-inv')

  // 6) Anti-over-reuse boundary: same kind but different file directories stays NEW.
  const f6 = fixture({
    set: topicSet({
      title: '后端缺陷修复',
      keywords: ['后端'],
      members: [member('branch-auth', { title: '修复 src/auth/token.ts 令牌刷新竞态' })],
    }),
    dispatches: [dispatchRow('branch-auth', '修复 src/auth/token.ts 令牌刷新竞态')],
    live: ['branch-auth'],
  })
  const r6 = await dispatch(f6, { task: '修复 src/billing/invoice.ts 发票金额舍入误差' })
  assert.equal(r6.action, 'new', 'same kind across unrelated directories must NOT over-reuse')

  ok('R63-22 真实相关任务复用回归：空关键词话题集 / 同文件无续接词 / 验证码不误判 / 显式 purpose / 排查→修复自愈 / 异目录不误复用')
}

console.log('')
console.log('branch-reuse-smoke: ' + passed + ' 组断言通过')
process.exit(0)
