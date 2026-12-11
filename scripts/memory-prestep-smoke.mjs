/**
 * memory-prestep-smoke — R63 pre-step 注入侧定向断言（host-free）。
 *
 * 覆盖：话题集按 workspaceKey 过滤、共享预算、能力卡相关性排序、跨轮去重、
 * 意图/工具证据分离、prestep 泛化 abstain、legacy 回滚源码守卫、rerank 默认关闭。
 * Usage: node scripts/memory-prestep-smoke.mjs
 */
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

if (!process.execArgv.includes('--experimental-transform-types')) {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', process.argv[1], ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(child.status ?? 1)
}

const {
  createTracker, buildRetrievalQuery, commitCard, freshItems,
} = await import('../src/inrequest.ts')
const { allocateSharedBudget, planRecall, DEFAULT_RERANK_POLICY, renderDiagnosticLine } = await import('../src/retrieval-plan.ts')
const {
  capabilityIndexRelevance, sortCapabilityIndexRows, renderCapabilityIndex,
} = await import('../src/capability.ts')
const { listTopicSets } = await import('../src/topicsets.ts')
const { charCount } = await import('../src/clip.ts')

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
let passed = 0
const ok = (label) => { passed += 1; console.log('ok - ' + label) }
const NOW = Date.now()
const WS_A = 'F:\\ws-a'
const WS_B = 'F:\\ws-b'

function table(seed = []) {
  const map = new Map(seed)
  return {
    get: (key) => map.get(key), keys: () => map.keys(),
    get size() { return map.size }, entries: () => map.entries(),
    put: async (key, value) => { map.set(key, value) },
    update: async (key, fn) => { map.set(key, fn(map.get(key))) },
    delete: async (key) => map.delete(key),
  }
}
function collection(id, workspaceKey, title, keywords) {
  return [id, { workspaceKey, title, keywords, summary: '', status: 'active', createdAt: NOW, updatedAt: NOW }]
}
function topicSet(id, workspaceKey, title, keywords = []) {
  return [id, { workspaceKey, title, keywords, summary: '', status: 'active', members: [], shapeFingerprint: '', shapeGeneratedAt: 0, createdAt: NOW, updatedAt: NOW, lastActiveAt: NOW }]
}
function memory(id, workspaceKey, title, text, keywords) {
  return [id, { workspaceKey, title, text, keywords, status: 'active', sourceSessionId: 's', sourceSeq: 1, version: 1, createdAt: NOW, updatedAt: NOW }]
}

// ---- 1 话题集按 workspaceKey 严格过滤 ----
{
  const store = {
    topicsets: table([
      topicSet('ts-a', WS_A, 'A 区构建', ['构建']),
      topicSet('ts-b', WS_B, 'B 区绝密话题', ['凭据']),
      ['ts-archived', { workspaceKey: WS_A, title: '旧集合', keywords: [], summary: '', status: 'archived', members: [], shapeFingerprint: '', shapeGeneratedAt: 0, createdAt: NOW, updatedAt: NOW, lastActiveAt: NOW }],
    ]),
    memories: table(), memoryCollections: table(),
  }
  const setsA = listTopicSets(store, WS_A)
  assert.deepEqual(setsA.map(([id]) => id), ['ts-a'], 'A 区只看到自己的 active 话题集')
  const setsB = listTopicSets(store, WS_B)
  assert.deepEqual(setsB.map(([id]) => id), ['ts-b'], 'B 区只看到自己的话题集')
  const prestep = read('src/prestep.ts')
  assert.ok(prestep.includes('listTopicSets(activeStore, workspaceKey)'), 'prestep 的候选池用 listTopicSets(workspaceKey) 过滤')
  assert.ok(prestep.includes('topicset-plan.ts'), 'prestep 候选来自统一决策层（topicset-plan）')
  assert.ok(!prestep.includes('[...activeStore.topicsets.entries()]'), '不再把全表话题集交给 matcher')
  // D4 复验（问题 2）：记忆卡的「相关话题集」行与分支清单必须走统一质量门，
  // 不允许 prestep 自带「decision.kind === hint-candidates 就展示」的旧条件。
  assert.ok(prestep.includes('autoTopicCandidateItems('), '记忆卡话题行/分支清单使用 topicset-plan 的统一质量门')
  assert.ok(!prestep.includes("topicPlan.decision.kind === 'hint-candidates'"), '不再自带绕过质量门的旧条件')
  ok('R63-P1 prestep 话题集：listTopicSets(workspaceKey) 严格过滤，跨区 0 泄漏；记忆卡话题行走统一质量门')
}

// ---- 2 共享预算：记忆优先、总量不超、无固定 70% ----
{
  const allocations = allocateSharedBudget(2400, [
    { key: 'memory', demand: 3000, relevance: 0.9 },
    { key: 'branch', demand: 900, relevance: 0.2 },
    { key: 'capability', demand: 1600, relevance: 0.3 },
  ])
  const sum = [...allocations.values()].reduce((left, right) => left + right, 0)
  assert.ok(sum <= 2400, '三类卡共享预算，总量不超: ' + sum)
  assert.ok(allocations.get('memory') > allocations.get('branch'), '高相关记忆优先于分支卡')
  assert.notEqual(allocations.get('memory'), 1680, '不是把记忆卡硬编码成 70%')
  const prestep = read('src/prestep.ts')
  assert.ok(prestep.includes('allocateSharedBudget('), 'prestep 使用共享预算分配器')
  assert.ok(prestep.includes('memoryDemand') && prestep.includes('capabilityDemand'), '预算按需求分配')
  assert.ok(prestep.includes('budget: config.maxChars'), 'legacy 回滚路径仍保留旧预算调用')
  assert.ok(prestep.includes('budget: Math.min(config.maxChars, remainingChars(state, config.repeat))'), 'repeat 卡仍按剩余预算渲染')
  // token 估算存在且用于诊断/预算日志。
  assert.ok(prestep.includes('estimateTokens('), 'prestep 输出 token 估算')
  ok('R63-P2 共享预算：记忆/分支/能力同一池、记忆优先、无 70% 硬编码、token 估算')
}

// ---- 3 能力卡按查询相关性排序（不是字母序） ----
{
  const rows = [
    { name: 'alpha-tool', title: '导出面板', description: '把记忆导出为 Markdown', entry: '', enabled: true, kind: 'knowledge', status: 'active' },
    { name: 'git-sync-supermemory', title: 'git 同步与推送', description: '在仓库内同步/提交/推送', entry: 'pnpm git:sync', runnable: true, enabled: true, kind: 'capability', status: 'active', runCount: 3, loadCount: 2 },
    { name: 'zz-python', title: 'Python 虚拟环境', description: 'venv 依赖', entry: '', enabled: true, kind: 'knowledge', status: 'active' },
  ]
  assert.ok(capabilityIndexRelevance(rows[1], 'git 同步 推送') > capabilityIndexRelevance(rows[0], 'git 同步 推送'), '相关能力分更高')
  const sorted = sortCapabilityIndexRows(rows, 'git 同步 推送')
  assert.equal(sorted[0].name, 'git-sync-supermemory', '按查询相关性排第一而不是字母序')
  const card = renderCapabilityIndex(rows, { maxItems: 3, budget: 1600, query: 'git 同步 推送' })
  assert.ok(card.text.indexOf('git-sync-supermemory') < card.text.indexOf('alpha-tool'), '渲染顺序跟随相关性')
  const noQuery = sortCapabilityIndexRows(rows)
  assert.equal(noQuery[0].name, 'git-sync-supermemory', '无查询时也可执行/高使用优先，不是纯字母序')
  const tight = renderCapabilityIndex(rows, { maxItems: 3, budget: 160, query: 'git 同步 推送' })
  assert.ok(charCount(tight.text) <= 160 && tight.text.includes('省略'), '共享预算下能力卡仍显式省略')
  ok('R63-P3 能力卡：按查询相关性+可执行/使用排序，共享预算与省略标记保留')
}

// ---- 4 跨轮去重 + 内容指纹 ----
{
  const tracker = createTracker()
  const state1 = tracker.begin('s1', 1, 1, 'git 凭据')
  commitCard(state1, 1, [{ memoryId: 'm1', title: 'git 凭据', text: '旧内容', score: 1, createdAt: NOW, keywords: ['git'] }], 20)
  const state2 = tracker.begin('s1', 2, 1, 'git 凭据')
  assert.ok(tracker.recentInjected('s1').has('m1'), '跨轮历史随 tracker 保留')
  const same = freshItems([{ memoryId: 'm1', title: 'git 凭据', text: '旧内容', score: 1, createdAt: NOW, keywords: ['git'] }], state2, { enabled: true, dedupe: true })
  assert.equal(same.length, 0, '同一 id 同内容跨轮去重')
  const changed = freshItems([{ memoryId: 'm1', title: 'git 凭据', text: '更新后的内容', score: 1, createdAt: NOW, keywords: ['git'] }], state2, { enabled: true, dedupe: true })
  assert.equal(changed.length, 1, '内容变化后允许再次提示')
  ok('R63-P4 跨轮/近重复：同内容跨轮去重，内容变化可重新注入')
}

// ---- 5 意图与工具证据分离 ----
{
  const tracker = createTracker()
  const state = tracker.begin('s2', 1, 1, '修复这个问题')
  state.toolText = '无关 stdout '.repeat(120) + '\nError ENOENT src/skill-forge.ts\n'
  const query = buildRetrievalQuery(state)
  assert.equal(query.intent, '修复这个问题', '意图保持用户原文')
  assert.ok(query.evidence.includes('src/skill-forge.ts'), '工具证据保留路径/错误')
  assert.ok(query.evidence.length <= 600, '工具证据有上限')
  assert.ok(!query.evidence.includes('无关 stdout 无关 stdout 无关 stdout 无关 stdout 无关 stdout 无关 stdout 无关 stdout'.repeat(2)), '不把整段 stdout 当查询')
  const prestep = read('src/prestep.ts')
  assert.ok(prestep.includes('evidence: retrievalQuery.evidence') && prestep.includes('evidenceWeight: 0.35'), 'prestep 把工具证据作为低权重次级证据')
  ok('R63-P5 意图/证据分权：用户原文是 intent，工具输出只取路径/符号/错误且有上限')
}

// ---- 6 prestep 泛化 abstain + 明确命中 ----
{
  const store = {
    memories: table([
      memory('m-git', WS_A, 'git 同步与凭据', '用 pnpm git:sync 与 GCM store', ['git', '凭据']),
      memory('m-other', WS_B, 'B 区凭据', '绝密', ['git', '凭据']),
    ]),
    memoryCollections: table([collection('mc-a', WS_A, 'git 约定', ['git', '凭据'])]),
    topicsets: table(),
  }
  const generic = await planRecall(store, WS_A, '这个问题怎么改', { profile: 'balanced', scenario: 'prestep', now: NOW })
  assert.equal(generic.decision.abstained, true, '泛化请求自动链路不注入')
  assert.equal(generic.items.length, 0)
  const hit = await planRecall(store, WS_A, 'git 同步 凭据', { profile: 'balanced', scenario: 'prestep', now: NOW })
  assert.ok(hit.items.length >= 1, '明确任务自动链路可以命中')
  assert.ok(!hit.items.some((entry) => entry.memoryId === 'm-other'), '跨工作区记忆不进入注入')
  const line = renderDiagnosticLine(hit.diagnostics)
  assert.ok(!line.includes('绝密') && !line.includes('GCM'), '诊断行不落正文')
  ok('R63-P6 prestep：泛化请求 abstain、明确任务命中、跨区不注入、诊断无正文')
}

// ---- 7 legacy/balanced/strict + rerank 默认安全 ----
{
  assert.equal(DEFAULT_RERANK_POLICY.enabled, false, 'rerank 默认关闭（禁止默认每轮调用）')
  assert.equal(DEFAULT_RERANK_POLICY.shadow, true, 'rerank 默认 shadow')
  assert.equal(DEFAULT_RERANK_POLICY.sendBody, false, '默认不发送正文摘要')
  const prestep = read('src/prestep.ts')
  assert.ok(prestep.includes("config.profile === 'legacy'"), 'legacy 回滚分支存在')
  assert.ok(prestep.includes('profile: config.profile'), 'balanced/strict 传给共享 plan')
  assert.ok(prestep.includes('rerankPolicy: config.rerankPolicy'), 'rerank 策略由配置控制')
  assert.ok(prestep.includes('shadowCompare('), 'legacy 下可 shadow 计算 balanced')
  // R63 集成：条件 rerank 接了真实 JSON 适配器，但默认关闭；开启时才构造 runner。
  assert.ok(prestep.includes('createModelRerankRunner('), 'prestep 通过 llm-json 适配器构造 rerank runner')
  assert.ok(prestep.includes('rerankPolicy.enabled') && prestep.includes('? createModelRerankRunner'),
    '只有配置开启 rerank 时才构造模型 runner（默认不产生每轮调用）')
  assert.ok(prestep.includes('rerankRunnerFor(sessionId)') && prestep.includes('...(rerankRunner ? { rerankRunner } : {})'),
    'runner 传入共享 plan（未开启时为 undefined，计划层记录 unavailable）')
  assert.ok(prestep.includes("plan.decision.reason.startsWith('query-')") && prestep.includes("branchesCard = ''"), '泛化请求同时压掉分支/能力卡')
  const index = read('src/index.ts')
  assert.ok(index.includes("Schema.const('legacy'), Schema.const('balanced'), Schema.const('strict')"), '配置保留三档')
  assert.ok(index.includes('enabled: Schema.boolean().description(\'R63：条件 rerank（默认关'), 'rerank enabled 默认关')
  assert.ok(index.includes("sendBody: Schema.boolean().description('R63：是否把候选正文前 200 字发给模型（默认否"), 'sendBody 默认否')
  ok('R63-P7 档位/rerank：legacy 可回滚、balanced/strict 共享计划、rerank 默认关+shadow+不发正文')
}

console.log('\nmemory-prestep-smoke: ' + passed + ' 组断言通过')

