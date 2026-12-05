/**
 * memory-retrieval-smoke — R63 检索侧定向断言（host-free）。
 *
 * 覆盖：CJK 边界、流程/通用词、abstain/负例、显式较宽、集合 boost 不扩张、
 * 跨工作区 0 泄漏、工具证据降权、短事实不双计、rerank 白名单/否决/失败/shadow/
 * 隐私输入、token 预算、跨轮/近重复去重、诊断不落正文。
 * Usage: node scripts/memory-retrieval-smoke.mjs
 */
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

if (!process.execArgv.includes('--experimental-transform-types')) {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', process.argv[1], ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(child.status ?? 1)
}

const {
  normalizeRetrievalQuery, planRecall, buildCorpusStats, scoreEntryBm25,
  rankCollectionsForQuery, dedupePlanItems, isNearDuplicate, allocateSharedBudget,
  fitPlanItemsToBudget, rerankPlan, DEFAULT_RERANK_POLICY, createRerankCache,
  renderDiagnosticLine,
} = await import('../src/retrieval-plan.ts')
const { tokenize, rawScore, queryWeights } = await import('../src/recall.ts')
const {
  shapeScoreDetail, tierOfDebiasedScore, matchCollections, planCollectionTitleDryRun,
  collectionCategoryTitle, collectionWritePolicy, resolveCollectionForEntry, listCollections,
} = await import('../src/memory-collections.ts')
const { listTopicSets } = await import('../src/topicsets.ts')
const { isTitleRedundant } = await import('../src/metadata-quality.ts')
const { createModelRerankRunner, buildRerankUserPrompt, RERANK_SYSTEM_PROMPT } = await import('../src/rerank-model.ts')
const { readFileSync } = await import('node:fs')
const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

let passed = 0
const ok = (label) => { passed += 1; console.log('ok - ' + label) }
const NOW = Date.now()
const WS = 'F:\\ws-a'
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
function memory(id, input = {}) {
  return {
    workspaceKey: input.workspaceKey ?? WS,
    title: input.title ?? '',
    text: input.text ?? '',
    keywords: input.keywords ?? [],
    status: input.status ?? 'active',
    sourceSessionId: 's', sourceSeq: 1, version: 1,
    createdAt: input.createdAt ?? NOW, updatedAt: input.createdAt ?? NOW,
    ...(input.collectionId ? { collectionId: input.collectionId } : {}),
  }
}
function collection(id, workspaceKey, title, keywords, summary = '') {
  return [id, { workspaceKey, title, keywords, summary, status: 'active', createdAt: NOW, updatedAt: NOW }]
}
function storeOf(memories, collections = [], topicsets = []) {
  return {
    memories: table(memories), memoryCollections: table(collections), topicsets: table(topicsets),
    episodes: table(), requirements: table(), filemap: table(), toolMemory: table(),
  }
}
function item(id, input = {}) {
  return {
    memoryId: id,
    title: input.title ?? id,
    text: input.text ?? ('正文 ' + id),
    score: input.score ?? 1,
    createdAt: input.createdAt ?? NOW,
    keywords: input.keywords ?? ['git'],
    directScore: input.directScore ?? input.score ?? 1,
    collectionBoost: input.collectionBoost ?? 0,
    collectionId: input.collectionId ?? '',
    collectionTitle: '',
    collectionTags: [],
    reason: input.reason ?? 'index',
    fingerprint: input.fingerprint ?? id,
  }
}

// ---- 1 CJK 不跨标点/语义边界 ----
{
  assert.deepEqual(tokenize('甲，乙'), ['甲', '乙'], '标点两侧不生成跨边界 bigram')
  const tokens = tokenize('导出，markdown 文件')
  assert.ok(tokens.includes('导出') && tokens.includes('markdown'), '两侧各自的词保留')
  assert.ok(!tokens.some((token) => token.includes('出m') || token.includes('，')), '不产生跨标点碎片')
  const runs = tokenize('构建。发布')
  assert.deepEqual(runs, ['构建', '发布'], '句号两侧各自成词')
  ok('R63-R1 CJK 词法：bigram 不跨标点/换行/中英边界')
}

// ---- 2 流程令牌 / 通用词 / 信封 ----
{
  const normalized = normalizeRetrievalQuery('[supermemory-dispatch dsp-x] 任务集：R30\ndsp-abc123 修复 导出 markdown')
  assert.ok(!normalized.intentTerms.includes('dsp-abc123'), '流程令牌不进入查询词')
  assert.ok(!normalized.intentTerms.includes('修复'), '通用动作词不进入查询词')
  assert.ok(normalized.intentTerms.includes('导出') && normalized.intentTerms.includes('markdown'), '真实对象保留')
  const flowOnly = normalizeRetrievalQuery('dsp-abc123 branch-xyz R48')
  assert.equal(flowOnly.quality, 'empty', '只有流程令牌 = 空查询')
  const genericOnly = normalizeRetrievalQuery('这个问题怎么改')
  assert.equal(genericOnly.quality, 'generic-only', '全通用词 = 无意图')
  ok('R63-R2 L0：剥注入信封/流程令牌/通用词；纯流程或纯通用判为坏查询')
}

// ---- 3 无关负例 / 泛化请求 abstain ----
{
  const store = storeOf([
    ['m-git', memory('m-git', { title: 'git 同步与凭据', text: '用 pnpm git:sync；GCM 凭据走 store', keywords: ['git', '凭据'] })],
  ])
  const irrelevant = await planRecall(store, WS, 'Python 虚拟环境 依赖', { profile: 'balanced', scenario: 'prestep', now: NOW })
  assert.equal(irrelevant.decision.abstained, true, '无关查询必须 abstain')
  assert.equal(irrelevant.items.length, 0)
  const generic = await planRecall(store, WS, '这个问题怎么改', { profile: 'balanced', scenario: 'prestep', now: NOW })
  assert.equal(generic.decision.abstained, true, '泛化请求不自动注入')
  assert.equal(generic.decision.reason, 'query-generic-only')
  const positive = await planRecall(store, WS, 'git 推送 凭据', { profile: 'balanced', scenario: 'prestep', now: NOW })
  assert.equal(positive.decision.abstained, false, '相关查询正常注入')
  assert.equal(positive.items[0]?.memoryId, 'm-git')
  ok('R63-R3 无关注入率：无关/泛化请求 abstain，相关查询正常命中')
}

// ---- 4 显式召回更宽 + 诊断/解释不落正文 ----
{
  const store = storeOf([
    ['m-body', memory('m-body', { title: '杂项记录', text: 'git 推送到 Gitee 的凭据约定', keywords: ['杂项'] })],
  ])
  const prestep = await planRecall(store, WS, 'git 凭据', { profile: 'strict', scenario: 'prestep', now: NOW })
  assert.equal(prestep.decision.abstained, true, 'strict 自动链路：纯 body 命中被索引门拒绝')
  const tool = await planRecall(store, WS, 'git 凭据', { profile: 'strict', scenario: 'tool', now: NOW })
  assert.equal(tool.items.length, 1, '显式工具召回可以较宽（body 弱命中保留）')
  assert.ok(tool.items[0].reason.includes('body-weak'))
  const diagnostic = renderDiagnosticLine(tool.diagnostics)
  assert.ok(!diagnostic.includes('Gitee'), '诊断不落正文')
  assert.ok(diagnostic.includes(tool.diagnostics.queryHash), '诊断落 query hash')
  assert.ok(!JSON.stringify(tool.diagnostics).includes('凭据约定'), '结构化诊断不含正文')
  ok('R63-R4 显式较宽：strict 自动 abstain、工具召回保留 body 弱命中；诊断只 id/hash')
}

// ---- 5 集合 boost 只重排，不扩张（direct=0 不入选） ----
{
  const store = storeOf([
    ['m-hit', memory('m-hit', { title: 'git 推送 凭据', text: '用 GCM store', keywords: ['git', '凭据'], collectionId: 'mc-git' })],
    ['m-zero', memory('m-zero', { title: '天气记录', text: '今天适合散步', keywords: ['天气'], collectionId: 'mc-git' })],
  ], [collection('mc-git', WS, 'git 凭据 约定', ['git', '凭据', '推送'], 'git 同步与凭据')])
  const plan = await planRecall(store, WS, 'git 推送 凭据', { profile: 'balanced', scenario: 'prestep', now: NOW })
  assert.ok(plan.items.some((entry) => entry.memoryId === 'm-hit'), '直接命中在结果中')
  assert.ok(!plan.items.some((entry) => entry.memoryId === 'm-zero'), 'direct=0 的条目不得因集合分入选')
  assert.ok(plan.diagnostics.collectionsMatched >= 1, '集合一级匹配存在')
  // 集合上下文只改变排序分，不改变候选集合：删掉集合后直接命中仍在。
  const noCollection = storeOf([['m-hit', memory('m-hit', { title: 'git 推送 凭据', text: '用 GCM store', keywords: ['git', '凭据'] })]])
  const without = await planRecall(noCollection, WS, 'git 推送 凭据', { profile: 'balanced', scenario: 'prestep', now: NOW })
  assert.ok(without.items.some((entry) => entry.memoryId === 'm-hit'), '集合只影响排序，不决定是否入选')
  ok('R63-R5 集合 boost：只重排不扩张；direct=0 不入选')
}

// ---- 6 跨工作区 0 泄漏 ----
{
  const store = storeOf([
    ['a-own', memory('a-own', { title: 'A 区 git 凭据', text: 'A 区用 store helper', keywords: ['git', '凭据'] })],
    ['b-foreign', memory('b-foreign', { title: 'B 区 git 凭据', text: 'B 区绝密内容', keywords: ['git', '凭据'], workspaceKey: WS_B })],
  ], [
    collection('mc-a', WS, 'A 区 git 约定', ['git', '凭据']),
    collection('mc-b', WS_B, 'B 区 git 约定', ['git', '凭据']),
  ], [
    ['ts-a', { workspaceKey: WS, title: 'A 区话题', keywords: ['git'], summary: '', status: 'active' }],
    ['ts-b', { workspaceKey: WS_B, title: 'B 区绝密话题', keywords: ['凭据'], summary: '', status: 'active' }],
  ])
  const plan = await planRecall(store, WS, 'git 凭据', { profile: 'balanced', scenario: 'prestep', now: NOW })
  assert.ok(!plan.items.some((entry) => entry.memoryId === 'b-foreign'), 'B 区记忆不得进入 A 区召回')
  assert.ok(!plan.collections.some((match) => match.collectionId === 'mc-b'), 'B 区集合不得进入 A 区匹配')
  const sets = listTopicSets(store, WS)
  assert.deepEqual(sets.map(([id]) => id), ['ts-a'], 'listTopicSets 只返回本工作区')
  ok('R63-R6 跨工作区：记忆/集合/话题集 0 泄漏')
}

// ---- 7 工具输出降权 + 意图分离 ----
{
  const store = storeOf([
    ['m-skill', memory('m-skill', { title: 'skill-forge 检索修复', text: 'skill-forge 的检索与集合编排', keywords: ['skill-forge', '检索'] })],
  ])
  const evidence = 'Error ENOENT\nsrc/skill-forge.ts:42 failed\n' + '无关 stdout '.repeat(200)
  const normalized = normalizeRetrievalQuery('修复这个问题', { evidence, scenario: 'prestep' })
  assert.equal(normalized.quality, 'generic-only', '通用意图仍判为无意图（工具输出不能升级意图）')
  assert.ok(normalized.evidenceTerms.some((term) => term.includes('skill-forge')), '证据保留路径/符号')
  assert.ok(normalized.evidenceTerms.length <= 40, '证据词有上限，不整段 stdout 入查询')
  const auto = await planRecall(store, WS, '修复这个问题', { profile: 'balanced', scenario: 'prestep', evidence, now: NOW })
  assert.equal(auto.decision.abstained, true, '自动注入不因工具输出而被触发')
  const explicit = await planRecall(store, WS, 'skill-forge 检索', { profile: 'balanced', scenario: 'tool', now: NOW })
  assert.ok(explicit.items.some((entry) => entry.memoryId === 'm-skill'), '显式意图仍能命中')
  ok('R63-R7 工具输出只作次级证据：不改写意图、不触发自动注入')
}

// ---- 8 短事实 title===text 不双计分 ----
{
  const duplicate = memory('m-dup', { title: '构建命令', text: '构建命令', keywords: [] })
  const titleOnly = memory('m-title', { title: '构建命令', text: '完全无关的正文', keywords: [] })
  const weights = queryWeights('构建命令')
  const dupScore = rawScore(duplicate, weights)
  const titleScore = rawScore(titleOnly, weights)
  assert.ok(dupScore < titleScore, 'title===text 时不得把同一内容按 title×4 + body 双计')
  const corpus = buildCorpusStats([['m-dup', duplicate], ['m-title', titleOnly]])
  const query = normalizeRetrievalQuery('构建命令')
  const detail = scoreEntryBm25(duplicate, query, corpus)
  assert.equal(detail.titleIsBody, true)
  assert.ok(detail.reasons.includes('title=body-no-double-count'))

  // 统一判定（集成收口）：短事实 = 标题被正文复述（完全相等 或 正文仅多 ≤8 码点的
  // 复述），且在 legacy rawScore 与 BM25 中走同一个 metadata-quality 谓词。
  const near = memory('m-near', { title: '端口', text: '端口 62590', keywords: [] })
  const nearDetail = scoreEntryBm25(near, normalizeRetrievalQuery('端口 62590'), buildCorpusStats([['m-near', near]]))
  assert.equal(nearDetail.titleIsBody, true, '前缀短复述也算短事实（两个打分器一致）')
  assert.ok(rawScore(near, queryWeights('端口 62590')) < rawScore(
    memory('m-near-2', { title: '端口', text: '完全无关正文内容', keywords: [] }),
    queryWeights('端口 62590'),
  ), 'rawScore 与 BM25 使用同一短事实谓词')
  assert.equal(isTitleRedundant('端口', '端口 62590'), true, '唯一谓词来自 metadata-quality')
  const recallSource = read('src/recall.ts')
  assert.ok(!recallSource.includes('function titleDuplicatesBody'), '不再保留第二套短事实实现')
  assert.ok(recallSource.includes('titleSignalWeight('), 'legacy 打分直接复用统一谓词')
  ok('R63-R8 短事实：title===text 不双重计分（legacy rawScore 与 BM25 共用同一谓词）')
}

// ---- 9 集合去偏：通用标签不够、两维才 high、标题类目化 dry-run ----
{
  const genericOnly = shapeScoreDetail(
    { title: '任意', keywords: ['记忆'], summary: '' },
    { title: '任意集合', keywords: ['记忆'], summary: '' },
  )
  assert.ok(genericOnly.dimensions <= 1, '通用单标签不得构成两个有效维度')
  assert.notEqual(tierOfDebiasedScore(genericOnly.score, genericOnly.dimensions, 'balanced'), 'high', '单维不得 high')
  const twoDims = shapeScoreDetail(
    { title: 'git 同步 方案', keywords: ['git', '同步'], summary: '用 pnpm git:sync' },
    { title: 'git 同步 记忆', keywords: ['git', '同步'], summary: 'git 同步与推送' },
  )
  assert.ok(twoDims.dimensions >= 2, '两维匹配')
  assert.equal(tierOfDebiasedScore(twoDims.score, twoDims.dimensions, 'balanced'), 'high')
  const genericQuery = matchCollections(
    [collection('mc-generic', WS, '记忆', ['记忆'], '记忆')],
    '记忆 问题',
    3, 0, { profile: 'balanced' },
  )
  assert.equal(genericQuery.length, 0, '只有通用标签的集合不得被通用查询命中')
  const dryStore = { memories: table(), memoryCollections: table([['mc-old', { workspaceKey: WS, title: 'git 同步 记忆', keywords: ['git', '同步'], summary: '', status: 'active', createdAt: NOW, updatedAt: NOW }]]) }
  const dry = planCollectionTitleDryRun(dryStore, WS)
  assert.equal(dry.length, 1)
  assert.ok(dry[0].proposedTitle.endsWith('（记忆集合）'), '标题类目化 dry-run')
  assert.equal(dryStore.memoryCollections.get('mc-old').title, 'git 同步 记忆', 'dry-run 不写库')
  assert.equal(collectionCategoryTitle(['git', '同步'], '任意'), 'git（记忆集合）')
  // 单通用标签不得触发集合复用（balanced），legacy 保持旧行为。
  const reuseStore = {
    memories: table(),
    memoryCollections: table([['mc-generic', { workspaceKey: WS, title: '记忆', keywords: ['记忆'], summary: '', status: 'active', createdAt: NOW, updatedAt: NOW }]]),
  }
  const balanced = await resolveCollectionForEntry(reuseStore, WS, { title: '新的结论', keywords: ['记忆'], text: '内容' }, { now: NOW, profile: 'balanced', titleStyle: 'category' })
  assert.equal(balanced.created, true, 'balanced：通用单标签不复用')
  // R63 集成：所有写入入口共用同一 collection 写策略，legacy 只作显式回滚。
  assert.deepEqual(collectionWritePolicy('legacy'), { profile: 'legacy', titleStyle: 'legacy' }, 'legacy = 唯一回滚')
  assert.deepEqual(collectionWritePolicy('balanced'), { profile: 'balanced', titleStyle: 'category' })
  assert.deepEqual(collectionWritePolicy('strict'), { profile: 'strict', titleStyle: 'category' })
  assert.deepEqual(collectionWritePolicy(undefined), { profile: 'balanced', titleStyle: 'category' }, '未配置时按新默认')
  for (const file of ['src/tools.ts', 'src/panel.ts', 'src/webui.ts', 'src/maintenance.ts']) {
    const source = read(file)
    assert.ok(source.includes('collectionWritePolicy('), file + ' 使用统一集合写策略')
    assert.ok(!source.includes("titleStyle: config.recall.profile === 'legacy'"), file + ' 不再各自重复推导 titleStyle')
  }
  assert.ok(read('src/index.ts').includes('collectionProfile: config.recall.profile'), '配置档位接线到写入入口')
  ok('R63-R9 集合去偏：通用词零权重、high 需两维、标题类目化 dry-run、单标签不复用、写入策略统一')
}

// ---- 10 rerank：白名单 / 否决 / 失败 / shadow / 隐私窗口 / 缓存 ----
{
  const base = [item('a', { score: 4, directScore: 4 }), item('b', { score: 3, text: '无关内容乙', directScore: 3 }), item('c', { score: 2, text: '内容丙', directScore: 2 }), item('d', { score: 1, text: '内容丁', directScore: 1 })]
  const query = normalizeRetrievalQuery('git 凭据 推送 同步 约定 命令')
  assert.ok(query.intentTerms.length >= 4)
  const policy = { ...DEFAULT_RERANK_POLICY, enabled: true, shadow: false, minQueryTokens: 2, timeoutMs: 50 }
  let captured = null
  const runner = async (request) => { captured = request; return { scores: [{ id: 'a', relevance: 3 }, { id: 'b', relevance: 0 }, { id: 'c', relevance: 2 }, { id: 'zz', relevance: 3 }] } }
  const applied = await rerankPlan(base, query, policy, { runner })
  assert.equal(applied.status, 'applied')
  assert.deepEqual(applied.items.map((entry) => entry.memoryId), ['a', 'c', 'd'], '只重排/否决已有候选，不新增未知 id')
  const lowKept = await rerankPlan(base, query, policy, { runner: async () => ({ scores: [{ id: 'b', relevance: 1 }] }) })
  assert.ok(lowKept.items.some((entry) => entry.memoryId === 'b'), '默认门槛只否决 0，relevance=1 保留')
  assert.ok(!captured.items[0].body && !captured.items[0].text, '默认只发 id/title/tags/collection，不发正文')
  assert.ok(captured.items.every((entry) => entry.id && entry.title !== undefined && Array.isArray(entry.tags)))
  const withBody = await rerankPlan(base, query, { ...policy, sendBody: true }, { runner: async () => ({ scores: [{ id: 'a', relevance: 2 }] }) })
  assert.ok(withBody.items.length === 4)
  const capturedBody = []
  await rerankPlan(base, query, { ...policy, sendBody: true }, { runner: async (request) => { capturedBody.push(request); return { scores: [{ id: 'a', relevance: 2 }] } } })
  assert.ok(capturedBody[0].items[0].body && capturedBody[0].items[0].body.length <= 200, '显式开启才发正文前 200 字')
  const invalid = await rerankPlan(base, query, policy, { runner: async () => ({ scores: [{ id: 'a', relevance: 9 }] }) })
  assert.equal(invalid.status, 'invalid')
  assert.deepEqual(invalid.items.map((entry) => entry.memoryId), base.map((entry) => entry.memoryId), '格式错误保持 L1 顺序')
  const timeout = await rerankPlan(base, query, { ...policy, timeoutMs: 10 }, { runner: () => new Promise(() => {}) })
  assert.equal(timeout.status, 'timeout')
  assert.deepEqual(timeout.items.map((entry) => entry.memoryId), base.map((entry) => entry.memoryId), '超时保持 L1 顺序')
  const failed = await rerankPlan(base, query, policy, { runner: async () => { throw new Error('boom') } })
  assert.equal(failed.status, 'failed')
  const shadow = await rerankPlan(base, query, { ...policy, shadow: true }, { runner })
  assert.equal(shadow.status, 'shadow')
  assert.deepEqual(shadow.items.map((entry) => entry.memoryId), base.map((entry) => entry.memoryId), 'shadow 不改变注入顺序')
  assert.deepEqual(shadow.shadowOrder, ['a', 'c', 'd'], 'shadow 只记录会怎么改')
  const cache = createRerankCache({ ttlMs: 60000 })
  let calls = 0
  await rerankPlan(base, query, policy, { runner, cache })
  await rerankPlan(base, query, policy, { runner: async (request) => { calls += 1; return runner(request) }, cache })
  assert.equal(calls, 0, '第二次命中缓存，不重复调用模型')
  ok('R63-R10 rerank：topK 白名单、0 可否决、未知 id 不新增、失败/超时保序、shadow、隐私输入、缓存')
}

// ---- 10b rerank 模型接线：真实 JSON 适配器（stub llm，不连真实模型） ----
{
  // 没有 ctx = 没有模型：工厂返回 undefined，计划层记录 unavailable，绝不编造。
  assert.equal(createModelRerankRunner({}), undefined, '无宿主上下文时不构造 runner（确定性规则兜底）')
  const answer = { scores: [{ id: 'a', relevance: 0 }, { id: 'b', relevance: 3 }] }
  const seen = []
  const fakeLlm = {
    listProviders: () => [{ id: 'p', name: 'P' }],
    listModels: async () => [{ provider: 'p', id: 'm', name: 'M' }],
    stream: (options) => {
      seen.push(options)
      return (async function* () { yield { type: 'text-delta', text: JSON.stringify(answer) } })()
    },
  }
  const fakeCtx = { get: (name) => (name === 'llm' ? fakeLlm : undefined) }
  const runner = createModelRerankRunner({ ctx: fakeCtx })
  assert.equal(typeof runner, 'function', '有 llm 服务时构造真实适配器 runner')
  const request = { query: 'git 凭据 推送', items: [{ id: 'a', title: '无关', tags: ['git'], collection: 'git 约定' }] }
  const verdict = await runner(request)
  assert.deepEqual(verdict, answer, 'runner 返回模型 JSON（由 parseRerankAnswer 再校验白名单/整数）')
  assert.equal(seen.length, 1, '一次 rerank 只调用一次模型')
  assert.ok(RERANK_SYSTEM_PROMPT.includes('0–3'), '提示词声明 0-3 整数相关性')
  assert.ok(!buildRerankUserPrompt({ ...request, items: [{ id: 'a', title: 't', tags: [] }] }).includes('正文摘要'),
    '默认不把正文发给模型')
  const withBody = buildRerankUserPrompt({ ...request, items: [{ id: 'a', title: 't', tags: [], body: 'x'.repeat(500) }] })
  assert.ok(withBody.includes('正文摘要') && withBody.length < 400, '显式 sendBody 时正文摘要被截到 200 字')
  // 端到端：同一个 runner 经过计划层，0 分可否决候选。
  const base = [item('a', { score: 4, directScore: 4 }), item('b', { score: 3, text: '无关内容乙', directScore: 3 }), item('c', { score: 2, text: '内容丙', directScore: 2 }), item('d', { score: 1, text: '内容丁', directScore: 1 })]
  const query = normalizeRetrievalQuery('git 凭据 推送 同步 约定 命令')
  const policy = { ...DEFAULT_RERANK_POLICY, enabled: true, shadow: false, minQueryTokens: 2 }
  const routed = await rerankPlan(base, query, policy, { runner })
  assert.equal(routed.status, 'applied', '适配器接线后计划层可应用模型结论')
  assert.deepEqual(routed.items.map((entry) => entry.memoryId), ['b', 'c', 'd'], '模型否决 relevance=0 的候选，不新增候选')
  const disabled = await rerankPlan(base, query, DEFAULT_RERANK_POLICY, { runner })
  assert.equal(disabled.status, 'disabled', '默认 policy 下即使有 runner 也不调用模型')
  const noAnswer = await rerankPlan(base, query, policy, { runner: async () => undefined })
  assert.equal(noAnswer.status, 'failed', '适配器无输出 = 调用失败，保持 L1 顺序')
  assert.deepEqual(noAnswer.items.map((entry) => entry.memoryId), base.map((entry) => entry.memoryId))
  ok('R63-R12 rerank 模型接线：llm-json 适配器、一次调用、默认不发正文、可否决、默认关闭')
}

// ---- 11 token 预算 / 去重 / 诊断 ----
{
  const allocations = allocateSharedBudget(1000, [
    { key: 'memory', demand: 900, relevance: 0.9 },
    { key: 'capability', demand: 900, relevance: 0.2 },
    { key: 'branch', demand: 400, relevance: 0.1 },
  ])
  const sum = [...allocations.values()].reduce((left, right) => left + right, 0)
  assert.ok(sum <= 1000, '共享预算不超上限: ' + sum)
  assert.ok(allocations.get('memory') > allocations.get('capability'), '高相关记忆优先于低相关能力卡')
  const trimmed = fitPlanItemsToBudget([item('a', { text: '甲'.repeat(400) }), item('b', { text: '乙'.repeat(400) })], 500)
  assert.equal(trimmed.length, 1, '超预算只丢尾部整条，不截半句')
  assert.ok(trimmed[0].text.endsWith('甲'), '保留整条正文')
  assert.equal(isNearDuplicate('导出 Markdown 文件，保留标题与标签', '导出 Markdown 文件，保留标题与标签。'), true)
  const deduped = dedupePlanItems([item('a', { text: '完全相同内容' }), item('b', { text: '完全相同内容' }), item('c', { text: '另一条不同内容' })])
  assert.equal(deduped.length, 2, '近重复只保留一条')
  const capped = dedupePlanItems([item('a', { collectionId: 'mc' }), item('b', { collectionId: 'mc', text: '乙内容' }), item('c', { collectionId: 'mc', text: '丙内容' }), item('d', { collectionId: 'mc', text: '丁内容' })], { collectionCap: 3 })
  assert.equal(capped.length, 3, '同集合限流 3 条')
  const store = storeOf([['m-git', memory('m-git', { title: 'git 同步 凭据', text: '秘密正文不应该出现在诊断', keywords: ['git', '凭据'] })]])
  const plan = await planRecall(store, WS, 'git 同步 凭据', { profile: 'balanced', scenario: 'prestep', now: NOW })
  assert.ok(plan.items.length === 1)
  const suppressed = await planRecall(store, WS, 'git 同步 凭据', { profile: 'balanced', scenario: 'prestep', now: NOW, recentIds: ['m-git'] })
  assert.equal(suppressed.items.length, 0, '跨轮已注入 id 不再自动注入')
  assert.ok(!JSON.stringify(plan.diagnostics).includes('秘密正文'), '诊断不落正文')
  assert.ok(plan.diagnostics.budgetUsedTokens >= 0)
  ok('R63-R11 预算/去重/诊断：共享预算不超限、整条裁剪、近重复去重、同集合限流、诊断无正文')
}

console.log('\nmemory-retrieval-smoke: ' + passed + ' 组断言通过')

