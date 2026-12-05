/**
 * model-recovery-smoke — R61「思考强度 + 真实错误回中枢 + 额度错误停派/裁决后续跑」的源级单测。
 *
 *   R61-1 真实错误提取：真实 turn/end.reason 形状（400 + JSON 信封）解包出
 *         provider 的原始 message/type，凭证脱敏；routeFromEvents 取实际请求路由。
 *   R61-2 分类：额度/订阅、鉴权、模型路由、上下文 → 确定性 ask-user；
 *         限流/超时/网络/5xx → 可重试 report；确定性错误不提供“原模型重试”。
 *   R61-3 阻塞问题：来源分支/任务/阶段/模型/错误码/消息/可重试性/已完成进度/
 *         defaultPlan/可选动作齐全；同一派发重复上报幂等（不重复建问题）。
 *   R61-4 relay 文案：真实错误块进入回执；并行组失败成员带真实错误。
 *   R61-5 思考强度：model_defaults 往返（含 effort）、成员覆盖持久化、
 *         parseMemberModel 保留 effort；validateReasoningEffort 只接受精确模型
 *         暴露的档位，空值=模型默认，元数据不可读时不伪造拒绝。
 *   R61-6 续跑策略：确定性的额度错误必须带 model 才能继续（不能原模型重试）；
 *         自主失败需要显式 acceptFailure；被中断任务不受影响。
 *
 * 纯 store 假件 + 纯函数；不启动宿主、不投递消息。
 * Usage: node scripts/model-recovery-smoke.mjs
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

const {
  branchErrorQuestion, classifyBranchError, describeBranchError, extractBranchError,
  failureSummary, groupStopBlock, isDeterministicCategory, redactSensitive, routeFromEvents,
} = await import('../src/model-errors.ts')
const { reportBranchFailure, settleOpenDispatches } = await import('../src/observe.ts')
const { openModelBlockingQuestion, openQuestionsOfDispatch } = await import('../src/questions.ts')
const { groupRelayText } = await import('../src/group.ts')
const { writeModelDefaults, readModelDefaults, defaultModelFor } = await import('../src/model-defaults.ts')
const { updateMember } = await import('../src/topicsets.ts')
const { parseMemberModel } = await import('../src/dispatch.ts')
const { resolveModelReasoning, validateReasoningEffort } = await import('../src/model.ts')
const { resumeDispatch } = await import('../src/resume.ts')
const { SupermemoryPanelService } = await import('../src/panel.ts')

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
const fakeStore = (seed = {}) => ({
  dispatches: table(seed.dispatches ?? []),
  questions: table(seed.questions ?? []),
  outbox: table(seed.outbox ?? []),
  topicsets: table(seed.topicsets ?? []),
  modelDefaults: table(seed.modelDefaults ?? []),
  episodes: table(seed.episodes ?? []),
})
const quiet = { info: () => {}, warn: () => {} }
const deps = (store) => ({ ctx: {}, store, config: { enabled: false, maxTokensPolicy: 'fail' }, logger: quiet })

let passed = 0
const ok = (label) => { passed += 1; console.log('ok - ' + label) }

// The exact reason recorded in this workspace's failed branch log
// (branch-mws1xm3l-dpulpu, turn 18).
const REAL_REASON = {
  kind: 'error',
  error: {
    message: '400: {"message":"you have no active step plan subscription","type":"request_params_invalid"}',
    code: 'INVALID_REQUEST',
  },
}
const REAL_ROUTE = { provider: 'step', model: 'step-5-preview', reasoningEffort: 'high' }

// ---- R61-1 真实错误提取 ----
{
  const extracted = extractBranchError(REAL_REASON)
  assert.equal(extracted.kind, 'error')
  assert.equal(extracted.code, 'INVALID_REQUEST')
  assert.equal(extracted.message, 'you have no active step plan subscription', '解包 JSON 信封里的 provider 原文')
  assert.equal(extracted.httpStatus, 400)
  assert.match(extracted.raw, /you have no active step plan subscription/)

  const route = routeFromEvents([
    { type: 'model/selection', data: { provider: 'p0', model: 'm0' } },
    { type: 'request/header', data: { header: { config: REAL_ROUTE } } },
  ])
  assert.deepEqual(route, REAL_ROUTE, '取最后一次真实请求路由')

  const secret = extractBranchError(new Error('401 invalid api key sk-abcdef123456 Authorization: Bearer abcdef.123'))
  assert.equal(secret.message.includes('sk-abcdef123456'), false, 'API key 已脱敏')
  assert.equal(secret.message.includes('Bearer abcdef.123'), false, 'Bearer token 已脱敏')
  assert.equal(redactSensitive('api_key=my-secret-token').includes('my-secret-token'), false)
  ok('R61-1 提取：真实 400 信封解包 + 实际请求路由 + 凭证脱敏')
}

// ---- R61-2 分类 ----
{
  const quota = classifyBranchError({ stage: 'branch-turn', extracted: extractBranchError(REAL_REASON), route: REAL_ROUTE })
  assert.equal(quota.category, 'quota')
  assert.equal(quota.deterministic, true)
  assert.equal(quota.retryable, false)
  assert.equal(quota.action, 'ask-user')
  assert.equal(isDeterministicCategory(quota.category), true)

  const cases = [
    ['401 invalid api key', 'auth', true],
    ['model gpt-x not found', 'model-route', true],
    ['maximum context length exceeded', 'context', true],
    ['429 rate limit exceeded', 'rate-limit', false],
    ['request timed out', 'timeout', false],
    ['ECONNRESET socket hang up', 'network', false],
    ['503 service unavailable', 'server', false],
    ['quota exceeded for this account', 'quota', true],
  ]
  for (const [message, category, deterministic] of cases) {
    const info = classifyBranchError({ stage: 'branch-turn', extracted: extractBranchError(message) })
    assert.equal(info.category, category, message + ' → ' + info.category)
    assert.equal(info.deterministic, deterministic, message + ' deterministic')
    assert.equal(info.action, deterministic ? 'ask-user' : 'report', message + ' action')
  }
  const retryable = classifyBranchError({ stage: 'branch-turn', extracted: extractBranchError('ECONNRESET') })
  assert.equal(retryable.retryable, true)
  ok('R61-2 分类：额度/鉴权/路由/上下文确定性；限流/超时/网络/5xx 可重试')
}

// ---- R61-3 阻塞问题 ----
{
  const dispatchId = 'dsp-r61'
  const record = {
    topicSetId: 'ts-1', branchSessionId: 'branch-r61', task: '实现需求 A 与 B', hubSessionId: 'hub-1',
    startSeq: 0, status: 'failed', title: '实现需求', tags: [], capability: 'full',
    errorStage: 'branch-turn', errorCategory: 'quota', errorCode: 'INVALID_REQUEST',
    errorMessage: 'you have no active step plan subscription', errorRetryable: false,
    errorProvider: 'step', errorModel: 'step-5-preview', errorAt: 1,
    createdAt: 1, updatedAt: 1,
  }
  const store = fakeStore({ dispatches: [[dispatchId, record]] })
  const info = classifyBranchError({ stage: 'branch-turn', extracted: extractBranchError(REAL_REASON), route: REAL_ROUTE })
  const first = await reportBranchFailure(deps(store), dispatchId, record, info, { partialText: '已完成：改了 schema，未跑 build' })
  assert.ok(first.questionId, '确定性错误必须登记阻塞问题')
  const rows = openQuestionsOfDispatch(store, dispatchId)
  assert.equal(rows.length, 1)
  const q = rows[0]
  assert.equal(q.blocking, true)
  assert.equal(q.severity, 'high')
  assert.equal(q.dispatchId, dispatchId)
  assert.equal(q.branchSessionId, 'branch-r61')
  assert.match(q.title, /额度|配额/, '标题点明错误类别: ' + q.title)
  assert.match(q.question, /step\/step-5-preview/, '问题含模型')
  assert.match(q.question, /INVALID_REQUEST/, '问题含错误码')
  assert.match(q.question, /no active step plan subscription/, '问题含真实错误消息')
  assert.match(q.question, /可重试：否/, '问题写明可重试性')
  assert.match(q.progress, /已完成/, '问题含已完成进度')
  assert.match(q.defaultPlan, /memory_resume/, '默认方案给出可执行续跑方式')
  assert.equal(q.options.some((option) => option.includes('原模型重试')), false, '确定性错误不提供原模型重试')
  assert.equal(q.options.some((option) => option.includes('修改模型后继续')), true)
  assert.equal(q.options.some((option) => option.includes('停止')), true)

  const again = await reportBranchFailure(deps(store), dispatchId, record, info)
  assert.equal(openQuestionsOfDispatch(store, dispatchId).length, 1, '重复上报幂等')
  assert.equal(again.questionId, first.questionId)

  const described = describeBranchError(info)
  assert.match(described, /分支执行中/, '错误块含阶段')
  assert.match(described, /step\/step-5-preview/, '错误块含模型')
  assert.match(described, /额度\/配额用尽/, '错误块含类别')
  assert.match(described, /未自动重试/, '错误块写明未自动重试/换模型')
  assert.match(failureSummary(info), /额度\/配额用尽/)

  const retryableInfo = classifyBranchError({ stage: 'branch-turn', extracted: extractBranchError('429 rate limit') })
  const retryQ = branchErrorQuestion({
    info: retryableInfo, dispatchId: 'dsp-r61b', branchSessionId: 'b', task: 't', canContinue: true,
  })
  assert.equal(retryQ.options.some((option) => option.includes('原模型重试')), true, '可重试错误提供原模型重试')
  ok('R61-3 问题：完整事实 + 幂等 + 确定性错误无“原模型重试”')
}

// ---- R61-4 relay 文案 ----
{
  const store = fakeStore()
  const record = {
    topicSetId: 'ts-1', branchSessionId: 'b-r61c', task: '任务', hubSessionId: 'hub-1', startSeq: 0,
    status: 'failed', title: '任务', tags: [], capability: 'full', createdAt: 1, updatedAt: 1,
  }
  store.dispatches.put('dsp-r61c', { ...record, groupId: 'grp-1' })
  const info = classifyBranchError({ stage: 'group-member', extracted: extractBranchError(REAL_REASON), route: REAL_ROUTE })
  // Deliver for real into a fake live hub so the outbox/card path is covered.
  const sent = []
  const deliverDeps = {
    ctx: { agents: { get: (id) => id === 'hub-1' ? { followup: (message) => sent.push(message) } : undefined } },
    store,
    config: { enabled: true, maxTokensPolicy: 'fail' },
    logger: quiet,
    createMessage: (input) => input,
  }
  const reported = await reportBranchFailure(deliverDeps, 'dsp-r61c', { ...record, groupId: 'grp-1' }, info, { deliver: true })
  assert.match(reported.text, /真实错误/, '独立错误卡含真实错误块')
  assert.match(reported.text, /step\/step-5-preview/)
  assert.match(reported.text, /阻塞|memory_questions/, '错误卡带问题块')
  assert.equal(sent.length, 1, '错误卡已投递到中枢')
  const outbox = store.outbox.get('dlv-err-dsp-r61c')
  assert.ok(outbox, '错误卡先落 outbox（at-least-once）')
  assert.equal(outbox.status, 'relayed')
  assert.match(outbox.payload, /you have no active step plan subscription/)

  store.dispatches.put('dsp-r61c', {
    ...record, groupId: 'grp-1',
    errorStage: 'branch-turn', errorCategory: 'quota', errorCode: 'INVALID_REQUEST',
    errorMessage: 'you have no active step plan subscription', errorRetryable: false,
  })
  const groupText = groupRelayText(store, 'grp-1', new Map())
  assert.match(groupText, /真实错误：额度\/配额用尽/, '组汇总失败成员带真实错误类别')
  assert.match(groupText, /INVALID_REQUEST/, '组汇总带错误码')
  assert.match(groupText, /no active step plan subscription/, '组汇总带真实消息')
  ok('R61-4 relay：错误卡 + 组汇总都携带真实错误（不再只有 failed）')
}

// ---- R61-5 思考强度 ----
{
  const store = fakeStore()
  const selection = { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' }
  await writeModelDefaults(store, 'ws-r61', { hub: selection, branch: selection })
  const view = readModelDefaults(store, 'ws-r61')
  assert.deepEqual(view.hub, selection, 'model_defaults 保留 effort')
  assert.deepEqual(view.branch, selection)
  assert.deepEqual(defaultModelFor(store, 'ws-r61', 'branch'), selection)

  const topicSetId = 'ts-r61'
  await store.topicsets.put(topicSetId, {
    workspaceKey: 'ws-r61', title: 't', summary: '', keywords: [], status: 'active', members: [{
      sessionId: 'branch-r61', kind: 'root', title: 'b', summary: '', status: 'live',
      model: 'step/step-5-preview', reasoningEffort: 'medium', modelOverridden: true, lastActiveAt: 1,
    }], shapeFingerprint: '', shapeGeneratedAt: 0, createdAt: 1, updatedAt: 1, lastActiveAt: 1,
  })
  const member = store.topicsets.get(topicSetId).members[0]
  assert.equal(member.reasoningEffort, 'medium', '成员覆盖保留 effort')
  assert.deepEqual(parseMemberModel(member.model, member.reasoningEffort), {
    provider: 'step', model: 'step-5-preview', reasoningEffort: 'medium',
  })
  await updateMember(store, topicSetId, 'branch-r61', { model: 'p/m', reasoningEffort: 'low' })
  assert.equal(store.topicsets.get(topicSetId).members[0].reasoningEffort, 'low')

  const fakeCtx = {
    get: (name) => name === 'llm' ? {
      resolveModelInfo: async () => ({
        provider: 'p', model: 'm',
        reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' },
      }),
    } : undefined,
  }
  const resolved = await resolveModelReasoning(fakeCtx, 'p', 'm')
  assert.deepEqual(resolved.efforts.map((row) => row.id), ['low', 'high'])
  assert.equal(resolved.defaultEffort, 'low')

  assert.deepEqual(await validateReasoningEffort(fakeCtx, { provider: 'p', model: 'm', reasoningEffort: 'high' }), { ok: true, info: resolved })
  assert.equal((await validateReasoningEffort(fakeCtx, { provider: 'p', model: 'm', reasoningEffort: '' })).ok, true, '空值=模型默认')
  const rejected = await validateReasoningEffort(fakeCtx, { provider: 'p', model: 'm', reasoningEffort: 'extreme' })
  assert.equal(rejected.ok, false)
  assert.deepEqual(rejected.allowed, ['low', 'high'])
  assert.match(rejected.message, /不支持思考强度/)

  const unknownCtx = { get: () => undefined }
  assert.equal((await validateReasoningEffort(unknownCtx, { provider: 'p', model: 'm', reasoningEffort: 'high' })).ok, true, '元数据不可读时不伪造拒绝')
  const noEffortsCtx = { get: () => ({ resolveModelInfo: async () => ({ reasoning: { efforts: [] } }) }) }
  assert.equal((await validateReasoningEffort(noEffortsCtx, { provider: 'p', model: 'm', reasoningEffort: 'high' })).ok, false, '模型未暴露档位时拒绝非空 effort')
  ok('R61-5 思考强度：持久化/成员覆盖/精确模型校验/空值与未知元数据语义')
}

// ---- R61-6 续跑策略 ----
{
  const base = {
    topicSetId: 'ts-1', branchSessionId: 'branch-r61', task: '任务', hubSessionId: 'hub-1', startSeq: 0,
    status: 'failed', title: '任务', tags: [], capability: 'full',
    errorStage: 'branch-turn', errorCategory: 'quota', errorCode: 'INVALID_REQUEST',
    errorMessage: 'you have no active step plan subscription', errorRetryable: false,
    errorProvider: 'step', errorModel: 'step-5-preview', createdAt: 1, updatedAt: 1,
  }
  const mk = () => fakeStore({ dispatches: [['dsp-r61r', base]] })
  const resumeDeps = (store) => ({ ctx: { agents: { get: () => undefined }, get: () => undefined }, store, logger: quiet })

  const refused = await resumeDispatch(resumeDeps(mk()), 'dsp-r61r', {})
  assert.equal(refused.status, 'error', '自主失败默认不续跑')
  assert.match(refused.message, /不是被中断的任务/)

  const noModel = await resumeDispatch(resumeDeps(mk()), 'dsp-r61r', { acceptFailure: true })
  assert.equal(noModel.status, 'error')
  assert.match(noModel.message, /确定性模型\/额度错误/, '确定性错误必须改模型')
  assert.match(noModel.message, /model 参数/)

  const sameModel = await resumeDispatch(resumeDeps(mk()), 'dsp-r61r', { acceptFailure: true, retrySameModel: true })
  assert.equal(sameModel.status, 'error')
  assert.match(sameModel.message, /确定性模型\/额度错误/, '确定性错误禁止原模型重试')

  const crossModel = await resumeDispatch(resumeDeps(mk()), 'dsp-r61r', {
    acceptFailure: true, model: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
  })
  assert.notEqual(crossModel.status, 'resumed', '假 ctx 无宿主时不会真的续跑')
  assert.doesNotMatch(crossModel.message, /确定性模型\/额度错误/, '带新模型后已通过策略闸门（失败发生在宿主 seam）')

  const retryableBase = { ...base, errorCategory: 'rate-limit', errorRetryable: true, errorMessage: '429 rate limit' }
  const retryStore = fakeStore({ dispatches: [['dsp-r61t', retryableBase]] })
  const retrySame = await resumeDispatch(resumeDeps(retryStore), 'dsp-r61t', { acceptFailure: true, retrySameModel: true })
  assert.doesNotMatch(retrySame.message, /不可重试|确定性模型/, '可重试错误允许原模型重试策略')
  ok('R61-6 续跑策略：自主失败需显式续跑；确定性错误必须换模型；可重试才允许原模型重试')
}

// ---- R61-7 运行中失败端到端（真实 turn/end → 问题 + relay） ----
{
  const dispatchId = 'dsp-r61e2e'
  const branch = 'branch-r61e2e'
  const store = fakeStore({
    dispatches: [[dispatchId, {
      topicSetId: undefined, branchSessionId: branch, task: '实现需求 A/B', hubSessionId: 'hub-1',
      startSeq: 0, status: 'dispatched', title: '实现需求', tags: [], capability: 'full', createdAt: 1, updatedAt: 1,
    }]],
  })
  const sent = []
  const events = [
    { type: 'user/message', seq: 1, time: 1, data: { id: 'm1', role: 'user', content: [{ type: 'text', text: '任务' }], source: { kind: 'user' } } },
    { type: 'request/header', seq: 2, time: 2, data: { header: { config: REAL_ROUTE } } },
    { type: 'turn/end', seq: 3, time: 3, data: { turn: 18, reason: REAL_REASON } },
  ]
  const ctx = {
    sessionPersistence: {
      open: async () => ({ read: async () => ({ events }), close: async () => {} }),
    },
    agents: { get: (id) => id === 'hub-1' ? { followup: (message) => sent.push(message) } : undefined },
  }
  await settleOpenDispatches({
    ctx, store, config: { enabled: true, maxTokensPolicy: 'fail' },
    logger: quiet, createMessage: (input) => input,
  }, branch, 3)
  const row = store.dispatches.get(dispatchId)
  assert.equal(row.status, 'failed', '结算为 failed（不是伪装成答案）')
  assert.equal(row.errorStage, 'branch-turn')
  assert.equal(row.errorCategory, 'quota')
  assert.equal(row.errorCode, 'INVALID_REQUEST')
  assert.match(row.errorMessage, /no active step plan subscription/)
  assert.equal(row.errorProvider, 'step')
  assert.equal(row.errorModel, 'step-5-preview')
  assert.equal(row.errorRetryable, false, '确定性额度错误不标可重试')
  const questions = openQuestionsOfDispatch(store, dispatchId)
  assert.equal(questions.length, 1, '运行中确定性错误生成 1 个阻塞问题')
  assert.equal(questions[0].blocking, true)
  const outbox = store.outbox.get('dlv-' + dispatchId)
  assert.ok(outbox, '失败 relay 落 outbox')
  assert.match(outbox.payload, /no active step plan subscription/, 'relay 携带真实错误消息')
  assert.match(outbox.payload, /step\/step-5-preview/, 'relay 携带失败模型')
  assert.match(outbox.payload, /真实错误/, 'relay 携带结构化错误块')
  assert.match(outbox.payload, /\[supermemory-questions\]/, 'relay 携带阻塞问题块')
  assert.equal(sent.length, 1, '失败 relay 已投递到中枢')
  assert.equal(store.outbox.get('dlv-err-' + dispatchId), undefined, '单派发不重复发独立错误卡')
  ok('R61-7 端到端：真实 turn/end → failed + error 字段 + 阻塞问题 + 一次 relay')
}

// ---- R61-8 分支创建前失败（无分支可续跑） ----
{
  const dispatchId = 'dsp-r61pre'
  const record = {
    topicSetId: 'ts-1', branchSessionId: '', task: '实现需求', hubSessionId: 'hub-1', startSeq: 0,
    status: 'failed', title: '实现需求', tags: [], capability: 'full',
    errorStage: 'branch-acquire', errorCategory: 'quota', errorCode: 'INVALID_REQUEST',
    errorMessage: 'you have no active step plan subscription', errorRetryable: false, createdAt: 1, updatedAt: 1,
  }
  const store = fakeStore({ dispatches: [[dispatchId, record]] })
  const info = classifyBranchError({ stage: 'branch-acquire', extracted: extractBranchError(REAL_REASON) })
  const reported = await reportBranchFailure(deps(store), dispatchId, record, info)
  const questions = openQuestionsOfDispatch(store, dispatchId)
  assert.equal(questions.length, 1)
  assert.match(questions[0].question, /分支\s*（未创建）/, '创建前失败明确没有可续跑分支')
  assert.equal(questions[0].options.some((option) => option.includes('重新派发')), true, '创建前给重新派发选项')
  assert.equal(questions[0].options.some((option) => option.includes('修改模型后继续')), false)
  assert.match(reported.text, /分支创建前/)
  ok('R61-8 启动前失败：真实错误 + 阻塞问题（无法续跑→重新派发）')
}

// ---- R61-9 并行组停止策略 ----
{
  assert.deepEqual(groupStopBlock({ status: 'failed', errorCategory: 'quota', errorMessage: '额度用尽' }), {
    category: 'quota', message: '额度用尽',
  }, '确定性额度错误停止后续成员')
  assert.equal(groupStopBlock({ status: 'failed', errorCategory: 'model-route' })?.category, 'model-route')
  assert.equal(groupStopBlock({ status: 'failed', errorCategory: 'rate-limit' }), undefined, '可重试错误不停止整组')
  assert.equal(groupStopBlock({ status: 'delivered', errorCategory: 'quota' }), undefined, '成功成员不触发停止')
  assert.equal(groupStopBlock({ status: 'failed' }), undefined, '无分类的失败不阻塞整组')
  ok('R61-9 组停止：仅确定性模型错误停止后续派发；限流等可重试错误不连坐')
}

// ---- R61-10 裁决后带模型/思考强度 continue 原分支 ----
{
  const dispatchId = 'dsp-r61cont'
  const branch = 'branch-r61cont'
  const base = {
    topicSetId: 'ts-r61c', branchSessionId: branch, task: '实现需求 A/B', hubSessionId: 'hub-1', startSeq: 0,
    status: 'failed', title: '实现需求', tags: [], capability: 'full',
    errorStage: 'branch-turn', errorCategory: 'quota', errorCode: 'INVALID_REQUEST',
    errorMessage: 'you have no active step plan subscription', errorRetryable: false,
    errorProvider: 'step', errorModel: 'step-5-preview', errorAt: 1, createdAt: 1, updatedAt: 1,
  }
  const topicSet = {
    workspaceKey: 'ws-r61', title: 't', summary: '', keywords: [], status: 'active',
    members: [{
      sessionId: branch, kind: 'root', title: 'b', summary: '', status: 'live',
      model: 'step/step-5-preview', reasoningEffort: 'high', modelOverridden: true, lastActiveAt: 1,
    }],
    shapeFingerprint: '', shapeGeneratedAt: 0, createdAt: 1, updatedAt: 1, lastActiveAt: 1,
  }
  const store = fakeStore({
    dispatches: [[dispatchId, base]],
    topicsets: [['ts-r61c', topicSet]],
    questions: [['q-r61c', {
      dispatchId, topicSetId: 'ts-r61c', branchSessionId: branch, hubSessionId: 'hub-1',
      branchTask: '实现需求 A/B', title: '模型错误需裁决：额度/配额用尽（' + dispatchId + '）',
      question: '额度错误', options: [], severity: 'high', blocking: true, progress: '', defaultPlan: '',
      status: 'open', createdAt: 1, updatedAt: 1,
    }]],
  })
  assert.ok(openModelBlockingQuestion(store, 'ws-r61'), '未裁决时派发门禁有证据')
  const selected = []
  const sent = []
  const agent = {
    model: { select: (selection) => selected.push(selection) },
    followup: (message) => sent.push(message),
  }
  const ctx = {
    agents: { get: (id) => id === branch ? agent : undefined, resume: async () => ({ agent, dispose: async () => {} }) },
    sessions: { get: () => ({ seq: 10 }) },
    get: () => undefined,
  }
  const result = await resumeDispatch({ ctx, store, logger: quiet }, dispatchId, {
    exec: { agent: { id: 'hub-1' } },
    acceptFailure: true,
    model: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
    createMessage: (input) => input,
  })
  assert.equal(result.status, 'resumed', '裁决后应续接原分支: ' + result.message)
  assert.equal(result.mode, 'continued')
  assert.equal(result.branchSessionId, branch)
  assert.deepEqual(selected[0], { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' }, '新模型与思考强度已应用到分支')
  const member = store.topicsets.get('ts-r61c').members[0]
  assert.equal(member.model, 'deepseek-official/deepseek-flash', '成员覆盖记录了新模型')
  assert.equal(member.reasoningEffort, 'high', '成员覆盖记录了思考强度')
  const text = sent[0].content[0].text
  assert.match(text, /本次已切换到 deepseek-official\/deepseek-flash（思考强度 high）/, '续跑消息说明模型切换')
  assert.match(text, /上次失败上下文/, '续跑消息带错误上下文')
  assert.match(text, /no active step plan subscription/, '续跑消息带真实错误')
  assert.match(text, /不要从头重复/, '续跑消息要求避免重复已完成副作用')
  assert.match(text, /原始任务：实现需求 A\/B/, '续跑消息带原始任务')
  assert.equal(openModelBlockingQuestion(store, 'ws-r61'), undefined, '裁决执行后阻塞问题自动结清，派发门禁解除')
  const next = store.dispatches.get(result.newDispatchId)
  assert.equal(next.resumeOf, dispatchId, '新派发与原派发双向关联')
  assert.equal(next.model, 'deepseek-official/deepseek-flash', '新派发记录模型')
  assert.equal(next.reasoningEffort, 'high', '新派发记录思考强度')
  ok('R61-10 裁决后续跑：模型/思考强度覆盖 + 原任务/进度/错误上下文 + 同一分支')
}

// ---- R61-11 设置页持久化 + 精确校验 ----
{
  const store = fakeStore()
  const llm = {
    resolveModelInfo: async () => ({
      provider: 'deepseek-official', model: 'deepseek-flash',
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' },
    }),
  }
  const panel = new SupermemoryPanelService(store, { get: (name) => name === 'llm' ? llm : undefined })
  const cwd = 'F:\\10-SuperMemory'
  const view = await panel.getModelReasoning('deepseek-official', 'deepseek-flash')
  assert.equal(view.known, true)
  assert.deepEqual(view.efforts.map((row) => row.id), ['low', 'high'])

  const invalid = await panel.setModelDefaults(cwd, {
    hub: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'extreme' },
  })
  assert.equal(invalid.status, 'error', '面板保存前按精确模型校验')
  assert.match(invalid.message, /不支持思考强度/)

  const saved = await panel.setModelDefaults(cwd, {
    hub: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
    branch: { provider: 'deepseek-official', model: 'deepseek-flash' },
  })
  assert.equal(saved.status, 'ok')
  const defaults = panel.getModelDefaults(cwd)
  assert.equal(defaults.hub.reasoningEffort, 'high', '中枢默认模型保存思考强度')
  assert.equal(defaults.branch.reasoningEffort, undefined, '分支留空=模型默认')
  ok('R61-11 面板：精确档位目录 + 保存校验 + 默认模型思考强度持久化')
}

console.log('\nmodel-recovery-smoke: ' + passed + ' 组断言通过')
