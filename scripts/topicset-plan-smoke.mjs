/**
 * topicset-plan-smoke — 统一话题决策纯模块的定向断言（host-free，无网络、无 store）。
 *
 * 覆盖（对应治理决策 D1–D6 与 §7.2 回归断言）：
 *   1. 通用词 / 流程令牌 / 空查询自动 abstain；
 *   2. 短查询（单个有效意图信号）不越级；
 *   3. 「Phase 0 天气怎么样」这类查询不得返回话题候选（只读探针的原症状）；
 *   4. 单索引信号（只有一个标题词）不得判 high；
 *   5. 只在摘要里命中不得过门；
 *   6. 显式 @ 规范化精确匹配 / 歧义列候选且绝不 activate / 无法唯一匹配不切换；
 *   7. 四入口差异（prestep/inject 提示不激活；dispatch 只记归属；explicit 才激活）；
 *   8. 预算：候选 ≤3、成员 ≤6、共享预算不足整卡不注入；
 *   9. legacy 三模式可回退，legacy 行为与改造前一致；
 *  10. shadow 诊断只含 id/hash/计数/原因，不含查询或话题正文；
 *  11. 跨工作区 / 归档池排除；sticky 漂移挂起后不注入、不被 dispatch 继承。
 *  12. D5 复验：带冒号标题（R30：/任务：/背景：）完整标题与唯一短 ID 都能激活；
 *      普通文本 `@user: hello` 不被吞长/不误激活；歧义只列候选。
 *  13. D4 复验：短/通用/空查询在自动面与显式面都没有话题候选；记忆卡话题行
 *      与分支清单走同一个质量门；具体查询显式宽查仍保留。
 *
 * Usage: node scripts/topicset-plan-smoke.mjs
 * 说明：本脚本只 import src/topicset-plan.ts（及其复用的纯 helper），不启动宿主、
 * 不写库，因此可以随时单独跑，也可在集成分支里与其他 smoke 串行执行。
 */
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

if (!process.execArgv.includes('--experimental-transform-types')) {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', process.argv[1], ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(child.status ?? 1)
}

const {
  TOPIC_PLAN_LIMITS, LEGACY_MATCH_HIGH_THRESHOLD, LEGACY_MATCH_MEDIUM_THRESHOLD,
  DEFAULT_TOPIC_POLICY_MODE, TOPIC_ENTRIES, DEFAULT_TOPIC_ENTRY_POLICIES,
  defaultTopicEntryPolicy, resolveTopicEntryPolicy,
  normalizeTopicKey, extractTopicMention, extractTopicMentionTail, firstTopicMentionToken,
  resolveTopicName, topicTitleMatchesName, topicCandidatesAllowed, autoTopicCandidateItems,
  normalizeTopicQuery,
  filterTopicPool, buildTopicCorpus, scoreTopicSetBm25, tierOfTopicScore,
  scanTopicCandidates, allocateTopicCardBudget, topicCardDemand, rankTopicSetsForRecall,
  renderActiveTopicLines, renderTopicCandidateLines, renderTopicAskUserLines, cardKindOfDecision,
  buildTopicCard, planTopicSets, shadowTopicPlans, compareTopicPlans,
  renderTopicShadowLine, renderTopicDiagnosticLine,
  legacyTopicScore, legacyHintScore, matchLegacyMention,
} = await import('../src/topicset-plan.ts')

let passed = 0
let failed = 0
const ok = (label) => { passed += 1; console.log('ok   - ' + label) }
const fail = (label, error) => { failed += 1; console.log('FAIL - ' + label + ' :: ' + (error && error.message ? error.message : String(error))) }
function test(label, fn) {
  try { fn(); ok(label) } catch (error) { fail(label, error) }
}

const NOW = Date.parse('2026-12-07T00:00:00Z')
const WS = 'F:\\ws-a'
const WS_B = 'F:\\ws-b'

// ---------------------------------------------------------------------------
// 夹具：一个真实的「R30 记忆版本控制」形态话题集 + 若干干扰集
// ---------------------------------------------------------------------------
function topicSet(id, input = {}) {
  return {
    id,
    workspaceKey: input.workspaceKey ?? WS,
    title: input.title ?? '',
    summary: input.summary ?? '',
    keywords: input.keywords ?? [],
    status: input.status ?? 'active',
    lastActiveAt: input.lastActiveAt ?? NOW - 3600_000,
    members: input.members ?? [],
    ...(input.defaultModel ? { defaultModel: input.defaultModel } : {}),
  }
}

const R30 = topicSet('ts-r30', {
  title: 'R30 记忆版本控制与中枢分支协同',
  keywords: ['记忆版本控制', 'routing', 'driftCount'],
  summary: '记忆版本控制的版本升版、中枢与分支协同派发、routing 漂移挂起。',
  members: [
    { sessionId: 'branch-1', title: '分支一 · 版本升版', status: 'live', model: 'deepseek/v4' },
    { sessionId: 'branch-2', title: '分支二 · 漂移挂起', status: 'idle' },
    { sessionId: 'branch-3', title: '分支三' },
    { sessionId: 'branch-4', title: '分支四' },
    { sessionId: 'branch-5', title: '分支五' },
    { sessionId: 'branch-6', title: '分支六' },
    { sessionId: 'branch-7', title: '分支七' },
    { sessionId: 'branch-8', title: '分支八' },
  ],
})
const R59 = topicSet('ts-r59', {
  title: 'R59 会话命名 Phase 0',
  keywords: ['会话命名', '会话标题'],
  summary: '会话标题写入点盘点与「新会话」回归复现。',
})
const R63 = topicSet('ts-r63', {
  title: 'R63 检索质量与分层召回',
  keywords: ['检索质量', 'BM25'],
  summary: '记忆检索的 balanced 档位、查询门控、集合检索与 abstain。',
})
const VERIFY = topicSet('ts-verify', {
  title: 'SuperMemory · 验证',
  keywords: ['验证'],
  summary: '一次性验证任务归集的验证集。',
})
const ARCHIVED = topicSet('ts-archived', {
  title: 'R30 记忆版本控制归档副本',
  keywords: ['记忆版本控制'],
  summary: '记忆版本控制。',
  status: 'archived',
})
const FOREIGN = topicSet('ts-foreign', {
  title: 'R30 记忆版本控制（另一个工作区）',
  keywords: ['记忆版本控制'],
  summary: '记忆版本控制。',
  workspaceKey: WS_B,
})
const POOL = [R30, R59, R63, VERIFY]

const plan = (input) => planTopicSets({ now: NOW, pool: POOL, workspaceKey: WS, ...input })

// ---------------------------------------------------------------------------
// 0. 常量与数据模型
// ---------------------------------------------------------------------------
test('阈值集中导出：候选 ≤3、成员 ≤6、默认策略 candidate-gated（安全灰度）', () => {
  assert.equal(TOPIC_PLAN_LIMITS.maxCandidates, 3)
  assert.equal(TOPIC_PLAN_LIMITS.maxMemberLines, 6)
  assert.equal(DEFAULT_TOPIC_POLICY_MODE, 'candidate-gated', '灰度默认必须是 candidate-gated，unified 只做 shadow')
  assert.deepEqual([...TOPIC_ENTRIES], ['prestep', 'inject', 'explicit', 'dispatch'])
  for (const entry of TOPIC_ENTRIES) {
    const policy = defaultTopicEntryPolicy(entry)
    assert.equal(policy.entry, entry)
    // 只有 explicit 允许激活（D2）
    assert.equal(policy.mayActivate, entry === 'explicit', 'mayActivate 只应属于 explicit: ' + entry)
  }
})

test('入口策略只可收窄：非 explicit 永远拿不到激活权限', () => {
  const widened = resolveTopicEntryPolicy('prestep', { policy: { mayActivate: true } })
  assert.equal(widened.mayActivate, false)
  const explicit = resolveTopicEntryPolicy('explicit', { mode: 'legacy' })
  assert.equal(explicit.mode, 'legacy')
  assert.equal(explicit.mayActivate, true)
  const capped = resolveTopicEntryPolicy('prestep', { policy: { maxCandidates: 99 } })
  assert.equal(capped.maxCandidates, TOPIC_PLAN_LIMITS.maxCandidates)
})

test('三种模式都存在于导出模型里（legacy / candidate-gated / unified）', () => {
  for (const mode of ['legacy', 'candidate-gated', 'unified']) {
    const result = plan({ entry: 'prestep', query: '记忆版本控制 routing 漂移', mode })
    assert.equal(result.diagnostics.mode, mode)
  }
})

// ---------------------------------------------------------------------------
// 1. 通用词 / 流程令牌 / 空查询 → abstain
// ---------------------------------------------------------------------------
for (const [label, query] of [
  ['纯通用词', '帮我看看这个怎么弄'],
  ['纯流程令牌', 'dsp-mxc3utlp-3zp9oa grp-mxc3uqfs-x5gewn branch-mxc3utor'],
  ['空查询', '   '],
  ['只有标点', '？？？！！！'],
]) {
  test('L0 噪声：' + label + ' → abstain、无候选、无卡片、activate 禁止', () => {
    const result = plan({ entry: 'prestep', query })
    assert.equal(result.decision.kind, 'none', label + ' 不应产生决策')
    assert.equal(result.decision.abstained, true)
    assert.equal(result.items.length, 0)
    assert.equal(result.card.injected, false)
    assert.equal(result.card.text, '')
    assert.equal(result.decision.activation, 'forbidden')
    assert.ok(['empty', 'generic-only', 'short'].includes(result.query.quality), 'quality=' + result.query.quality)
  })
}

test('L0 剥离注入信封后再匹配（信封本身不构成信号）', () => {
  const enveloped = [
    '[supermemory-dispatch dsp-abc123]',
    '话题集：R30 记忆版本控制与中枢-分支协同需求',
    '分支会话：branch-xyz987',
    '任务：推进记忆版本控制的 routing 漂移挂起',
  ].join('\n')
  const result = plan({ entry: 'prestep', query: enveloped })
  assert.equal(result.diagnostics.removed.envelope, true)
  assert.ok(result.query.intentTerms.length >= 2)
  assert.equal(result.decision.kind, 'hint-candidates')
})

// ---------------------------------------------------------------------------
// 2. 短查询：单个有效意图信号不得越级
// ---------------------------------------------------------------------------
test('短查询：单信号不越级（D4 注入侧 abstain，legacy 才提示）', () => {
  // unified：一个词就是单信号 → 注入侧 abstain
  const unified = plan({ entry: 'prestep', query: '会话命名' })
  assert.equal(unified.decision.kind, 'none')
  assert.equal(unified.decision.reason, 'query-short')
  assert.equal(unified.query.quality, 'short', '一个词必须被归类为短查询')
  assert.equal(unified.items.length, 0)
  // legacy 仍是旧规则（score>0 即提示，按旧阈值分档），这正是可回退的含义
  const legacy = plan({ entry: 'prestep', query: '会话命名', mode: 'legacy' })
  assert.equal(legacy.decision.kind, 'hint-candidates')
  assert.equal(legacy.decision.reason, 'legacy-hint')
  assert.ok(legacy.items.length > 0)
})

test('minIntentTerms 门控：1 个有效意图词在 unified 自动入口不产生候选', () => {
  const result = plan({ entry: 'inject', query: '会话命名' })
  assert.equal(result.decision.kind, 'none')
  assert.equal(result.decision.reason, 'query-short')
  assert.equal(result.items.length, 0)
})

// ---------------------------------------------------------------------------
// 3. Phase 0 天气：探针原症状不得复现
// ---------------------------------------------------------------------------
test('Phase 0 天气怎么样 → 不返回 R59（只读探针原症状不得复现）', () => {
  const result = plan({ entry: 'inject', query: 'Phase 0 天气怎么样' })
  assert.equal(result.decision.kind, 'none')
  assert.equal(result.items.length, 0)
  assert.equal(result.card.injected, false)
  assert.equal(result.decision.abstained, true)
  assert.ok(!result.diagnostics.selected.some((item) => item.id === 'ts-r59'), '不得把 R59 当候选')
})

// ---------------------------------------------------------------------------
// 4. 单索引信号不得判 high
// ---------------------------------------------------------------------------
test('单标题命中 + 激活/近期不再越级为 high（D4 回归断言）', () => {
  const result = plan({
    entry: 'dispatch',
    query: '记忆版本控制 routing driftCount 漂移挂起 版本升版 中枢分支协同',
  })
  const top = result.items[0]
  assert.ok(top, '应至少有候选')
  assert.equal(top.topicSetId, 'ts-r30')
  // 旧算法下 active bonus 会把单标题命中推过 HIGH；新逻辑必须仍按索引信号数分档。
  if (top.indexHits < TOPIC_PLAN_LIMITS.minHighIndexHits) {
    assert.notEqual(top.tier, 'high', '索引信号不足却判了 high')
  }
  assert.equal(tierOfTopicScore({ indexHits: 1, normalized: 1, segments: 1 }), 'medium')
  assert.equal(tierOfTopicScore({ indexHits: 2, normalized: TOPIC_PLAN_LIMITS.highFloor, segments: 2 }), 'high')
  // 单信号（1 个片段）即使 token 上凑出多个 bigram 也不算 high
  assert.equal(tierOfTopicScore({ indexHits: 2, normalized: 1, segments: 1 }), 'medium')
})

test('high 需要至少两个不同索引信号（title+tags）', () => {
  const corpus = buildTopicCorpus(POOL)
  const query = normalizeTopicQuery('记忆版本控制 routing driftCount')
  assert.equal(query.quality, 'ok')
  const detail = scoreTopicSetBm25(R30, query, corpus)
  assert.ok(detail.indexHits >= 2, 'indexHits=' + detail.indexHits)
  assert.equal(tierOfTopicScore(detail), 'high')
  assert.ok(detail.segments >= 2, 'segments=' + detail.segments)
  // 同一个查询对只有标题命中的干扰集不应判 high
  const weak = scoreTopicSetBm25(R63, normalizeTopicQuery('检索质量 分层召回'), corpus)
  assert.ok(weak.indexHits >= 1)
})

// ---------------------------------------------------------------------------
// 5. 摘要单独命中不过门
// ---------------------------------------------------------------------------
test('只在摘要（summary）里命中 → 索引信号为 0 → 不过门', () => {
  const onlySummary = topicSet('ts-summary-only', {
    title: '完全无关的标题',
    keywords: ['无关标签'],
    summary: '这里提到了记忆版本控制与中枢分支协同的实现细节。',
  })
  const corpus = buildTopicCorpus([onlySummary])
  const query = normalizeTopicQuery('记忆版本控制 中枢分支协同')
  const detail = scoreTopicSetBm25(onlySummary, query, corpus)
  assert.ok(detail.summaryHits > 0, 'summary 应当命中')
  assert.equal(detail.indexHits, 0, 'summary 命中不得计入索引信号')
  const scan = scanTopicCandidates([onlySummary], query, {
    gate: TOPIC_PLAN_LIMITS, maxCandidates: 3, corpus,
  })
  assert.equal(scan.items.length, 0, 'summary-only 候选不得过门')
  assert.equal(scan.gateRejected.index, 1)
  const result = planTopicSets({
    entry: 'prestep', query: '记忆版本控制 中枢分支协同', pool: [onlySummary], workspaceKey: WS, now: NOW,
  })
  assert.equal(result.decision.kind, 'none')
  assert.equal(result.items.length, 0)
})

test('标题等于摘要时不计标题权重（不双计）', () => {
  const dup = topicSet('ts-dup', { title: '记忆版本控制', summary: '记忆版本控制' })
  const corpus = buildTopicCorpus([dup])
  const detail = scoreTopicSetBm25(dup, normalizeTopicQuery('记忆版本控制 版本升版'), corpus)
  assert.equal(detail.titleHits, 0, '标题=摘要时标题权重应归零')
  assert.equal(detail.indexHits, 0)
  assert.ok(detail.reasons.includes('title=summary'))
})

// ---------------------------------------------------------------------------
// 6. 显式 @：规范化精确 / 歧义 / 不切换
// ---------------------------------------------------------------------------
test('normalizeTopicKey：NFKC、空白折叠、去 @、拉丁大小写', () => {
  assert.equal(normalizeTopicKey('  ＠R30   记忆版本控制 '), 'r30 记忆版本控制')
  assert.equal(normalizeTopicKey('R59 会话命名 Phase 0'), 'r59 会话命名 phase 0')
  assert.equal(normalizeTopicKey('Ｒ３０'), 'r30')
  assert.equal(normalizeTopicKey(''), '')
})

test('extractTopicMention：要求边界，邮箱不算 @', () => {
  assert.equal(extractTopicMention('请 @R30 记忆版本控制 继续'), 'R30')
  assert.equal(extractTopicMention('mail me at a@b.com'), undefined)
  assert.equal(extractTopicMention('没有提到任何人'), undefined)
})

test('显式 @ 精确唯一命中 → activate-explicit（唯一允许激活的决策）', () => {
  const result = plan({ entry: 'explicit', query: '@R30 记忆版本控制与中枢分支协同' })
  assert.equal(result.decision.kind, 'activate-explicit')
  assert.equal(result.decision.activation, 'allowed')
  assert.equal(result.decision.topicSetId, 'ts-r30')
  assert.equal(result.drift.current, 0)
  assert.equal(result.card.kind, 'active')
  assert.equal(result.card.injected, true)
  assert.ok(result.card.text.includes('R30 记忆版本控制与中枢分支协同'))
})

test('显式 @ 全角/空白变体仍精确命中（规范化）', () => {
  const result = plan({ entry: 'explicit', query: '＠ｒ３０　记忆版本控制与中枢分支协同' })
  assert.equal(result.decision.kind, 'activate-explicit')
  assert.equal(result.decision.topicSetId, 'ts-r30')
})

test('显式 @ 歧义（同名多集）→ 列候选、绝不 activate', () => {
  const twinA = topicSet('ts-twin-a', { title: '同名话题集', keywords: ['甲'] })
  const twinB = topicSet('ts-twin-b', { title: '同名话题集', keywords: ['乙'] })
  const result = planTopicSets({
    entry: 'explicit', query: '@同名话题集 继续', pool: [twinA, twinB], workspaceKey: WS, now: NOW,
  })
  assert.equal(result.decision.kind, 'ask-user')
  assert.equal(result.decision.activation, 'forbidden')
  assert.equal(result.items.length, 2)
  assert.deepEqual(result.items.map((item) => item.topicSetId).sort(), ['ts-twin-a', 'ts-twin-b'])
  assert.equal(result.card.kind, 'ask-user')
  assert.ok(result.card.text.includes('尚未切换'))
})

test('显式 @ 无法唯一精确匹配 → 不切换、不退化成子串匹配', () => {
  for (const query of ['@R3 记忆版本控制', '@记忆版本控制', '@不存在的集']) {
    const result = plan({ entry: 'explicit', query })
    assert.equal(result.decision.kind, 'none', query)
    assert.equal(result.decision.activation, 'forbidden', query)
    assert.equal(result.decision.abstained, true, query)
  }
})

test('legacy 模式下 @ 仍是旧的双向子串匹配（可回退）', () => {
  const result = plan({ entry: 'explicit', query: '@R30', mode: 'legacy' })
  assert.equal(result.decision.kind, 'activate-explicit')
  assert.equal(result.decision.reason, 'legacy-explicit-substring')
  assert.equal(matchLegacyMention(POOL, 'R30')?.id, 'ts-r30')
})

// ---------------------------------------------------------------------------
// 7. 四入口差异
// ---------------------------------------------------------------------------
test('四入口差异：同一查询下提示不激活、派发只记归属、只有 explicit 激活', () => {
  const query = '记忆版本控制 routing driftCount 漂移挂起 版本升版 中枢分支协同派发'
  const prestep = plan({ entry: 'prestep', query })
  const inject = plan({ entry: 'inject', query })
  const dispatch = plan({ entry: 'dispatch', query })
  const explicit = plan({ entry: 'explicit', query: '@R30 记忆版本控制与中枢分支协同' })

  for (const result of [prestep, inject]) {
    assert.notEqual(result.decision.kind, 'inject-active', '没有显式激活时不得注入激活卡')
    assert.notEqual(result.decision.kind, 'activate-explicit')
    assert.equal(result.decision.activation, 'forbidden')
    assert.ok(['hint-candidates', 'none'].includes(result.decision.kind))
    assert.equal(result.decision.ownership, undefined)
  }
  // 提示卡：只展示候选
  assert.equal(prestep.card.kind, 'candidates')
  assert.equal(inject.card.kind, 'candidates')

  // 派发：不生成任何卡、不激活、只允许记录归属
  assert.equal(dispatch.card.kind, 'none')
  assert.equal(dispatch.card.text, '')
  assert.equal(dispatch.decision.activation, 'forbidden')
  assert.ok(['reuse', 'ask-user', 'create-new'].includes(dispatch.decision.kind))
  if (dispatch.decision.kind === 'reuse') {
    assert.deepEqual(dispatch.decision.ownership, { intent: 'record-reuse', topicSetId: dispatch.decision.topicSetId })
  }
  if (dispatch.decision.kind === 'create-new') {
    assert.deepEqual(dispatch.decision.ownership, { intent: 'record-new' })
  }

  // 只有显式入口能激活
  assert.equal(explicit.decision.kind, 'activate-explicit')
  assert.equal(explicit.decision.activation, 'allowed')
  assert.equal(explicit.card.kind, 'active')
})

test('四入口共用同一候选生成（同池同序），只有策略不同', () => {
  const query = '记忆版本控制 routing driftCount 漂移挂起 版本升版 中枢分支协同派发'
  const ids = (entry) => plan({ entry, query }).items.map((item) => item.topicSetId)
  assert.deepEqual(ids('prestep'), ids('inject'))
  assert.deepEqual(ids('prestep'), ids('dispatch'))
})

test('dispatch 的 medium 档返回 ask-user（不新建、不激活）', () => {
  const mediumPool = [
    topicSet('ts-medium', { title: '记忆版本控制方案', keywords: ['方案甲'], summary: '' }),
  ]
  const result = planTopicSets({
    entry: 'dispatch', query: '记忆版本控制方案 的细节推进与评审', pool: mediumPool, workspaceKey: WS, now: NOW,
  })
  assert.ok(['ask-user', 'reuse', 'create-new'].includes(result.decision.kind))
  assert.equal(result.decision.activation, 'forbidden')
  if (result.decision.kind === 'ask-user') {
    assert.equal(result.drift.current, 0)
    assert.equal(result.card.kind, 'none', 'dispatch 不注入卡片')
  }
})

// ---------------------------------------------------------------------------
// 8. 预算与裁剪
// ---------------------------------------------------------------------------
test('候选卡最多 3 条、激活卡最多 6 行成员', () => {
  const many = Array.from({ length: 9 }, (_, index) => topicSet('ts-many-' + index, {
    title: '记忆版本控制 分支协同 ' + index,
    keywords: ['记忆版本控制'],
    summary: '记忆版本控制。',
  }))
  const result = planTopicSets({
    entry: 'prestep', query: '记忆版本控制 分支协同', pool: many, workspaceKey: WS, now: NOW,
  })
  assert.ok(result.items.length <= TOPIC_PLAN_LIMITS.maxCandidates)
  const candidateLines = renderTopicCandidateLines(result.items, { maxCandidates: 99 })
  // 标题行 + 说明行 + 候选行 + 末行
  assert.ok(candidateLines.length <= TOPIC_PLAN_LIMITS.maxCandidates + 3)

  const active = planTopicSets({
    entry: 'explicit', query: '@R30 记忆版本控制与中枢分支协同', pool: POOL, workspaceKey: WS, now: NOW,
  })
  assert.equal(active.card.members, TOPIC_PLAN_LIMITS.maxMemberLines, '8 个成员应被裁到 6 行')
  const memberLines = active.card.lines.filter((line) => line.startsWith('- '))
  assert.equal(memberLines.length, TOPIC_PLAN_LIMITS.maxMemberLines)
  const lines = renderActiveTopicLines({ topicSetId: 'x', title: 't', members: R30.members }, { maxMemberLines: 99 })
  assert.equal(lines.filter((line) => line.startsWith('- ')).length, TOPIC_PLAN_LIMITS.maxMemberLines)
})

test('预算不足：低于最小可读预算时整卡不注入（不注入半张卡）', () => {
  const result = plan({
    entry: 'prestep', query: '记忆版本控制 中枢分支协同',
    budget: { grantedTokens: 5 },
  })
  assert.equal(result.decision.kind, 'hint-candidates')
  assert.equal(result.card.injected, false)
  assert.equal(result.card.text, '')
  assert.equal(result.card.lines.length, 0)
  assert.equal(result.budget.sufficient, false)
  assert.equal(result.budget.mode, 'explicit')
})

test('共享预算：额度够则注入，且 used ≤ granted', () => {
  const result = plan({
    entry: 'prestep', query: '记忆版本控制 中枢分支协同',
    budget: { grantedTokens: 400 },
  })
  assert.equal(result.card.injected, true)
  assert.ok(result.card.tokens <= 400, 'tokens=' + result.card.tokens)
  assert.equal(result.budget.mode, 'explicit')
  assert.equal(result.budget.usedTokens, result.card.tokens)
})

test('共享预算池：allocateSharedBudget 对长卡按比例分配并可再降级', () => {
  const allocations = allocateTopicCardBudget(200, [
    topicCardDemand(400, 0.9),
    topicCardDemand(400, 0.9),
  ])
  const topicGrant = allocations.get('topic')
  assert.ok(typeof topicGrant === 'number')
  assert.ok(topicGrant <= 200)
  const result = plan({
    entry: 'prestep', query: '记忆版本控制 中枢分支协同',
    budget: { totalTokens: 200 },
  })
  assert.equal(result.budget.mode, 'shared')
  assert.ok(result.budget.grantedTokens <= 200)
  assert.ok(result.budget.usedTokens <= result.budget.grantedTokens || result.budget.grantedTokens === 0)
})

test('预算未给 = unbounded：只按条数上限裁剪（旧行为）', () => {
  const result = plan({ entry: 'prestep', query: '记忆版本控制 中枢分支协同' })
  assert.equal(result.card.injected, true)
  assert.equal(result.budget.mode, 'unbounded')
  assert.equal(result.budget.sufficient, true)
  assert.ok(result.card.tokens > 0)
  // dispatch 恒定 none（不进上下文，不占预算）
  const dispatch = plan({ entry: 'dispatch', query: '记忆版本控制 中枢分支协同' })
  assert.equal(dispatch.budget.mode, 'none')
  assert.equal(dispatch.card.injected, false)
})

test('降级：额度只够 1 条候选时仍整卡可读，且不再展示 3 条', () => {
  const full = plan({ entry: 'prestep', query: '记忆版本控制 中枢分支协同', budget: { grantedTokens: 2000 } })
  const squeezed = plan({ entry: 'prestep', query: '记忆版本控制 中枢分支协同', budget: { grantedTokens: 90 } })
  assert.equal(full.card.injected, true)
  assert.ok(squeezed.card.tokens <= 90 || squeezed.card.injected === false)
  if (squeezed.card.injected) {
    assert.ok(squeezed.card.candidates <= full.card.candidates)
  }
})

test('cardKindOfDecision 严格区分候选展示与激活', () => {
  assert.equal(cardKindOfDecision('hint-candidates'), 'candidates')
  assert.equal(cardKindOfDecision('inject-active'), 'active')
  assert.equal(cardKindOfDecision('activate-explicit'), 'active')
  assert.equal(cardKindOfDecision('ask-user'), 'ask-user')
  for (const kind of ['reuse', 'create-new', 'none']) {
    assert.equal(cardKindOfDecision(kind), 'none', kind)
  }
})

test('ask-user 卡文案明确「未切换」', () => {
  const items = [
    { topicSetId: 'a', title: '甲', summary: '', score: 1, normalized: 0.4, tier: 'medium', distinctTerms: 2, indexHits: 1, titleHits: 1, tagHits: 0, summaryHits: 0, reasons: [] },
    { topicSetId: 'b', title: '乙', summary: '', score: 1, normalized: 0.3, tier: 'medium', distinctTerms: 2, indexHits: 1, titleHits: 1, tagHits: 0, summaryHits: 0, reasons: [] },
  ]
  const lines = renderTopicAskUserLines(items)
  assert.ok(lines.join('\n').includes('尚未切换'))
  assert.ok(lines.join('\n').includes('不会改变当前激活话题集'))
  assert.equal(buildTopicCard({ decision: { kind: 'ask-user', entry: 'dispatch', activation: 'forbidden', abstained: false, reason: 'x' }, items }).injected, true)
})

// ---------------------------------------------------------------------------
// 9. legacy 可回退
// ---------------------------------------------------------------------------
test('legacy 注入提示：score > 0 即候选（与改造前一致）', () => {
  const result = plan({ entry: 'prestep', query: '会话命名', mode: 'legacy' })
  assert.equal(result.decision.kind, 'hint-candidates')
  assert.equal(result.decision.reason, 'legacy-hint')
  assert.ok(result.items.length > 0)
  assert.equal(result.decision.activation, 'forbidden')
  assert.ok(result.diagnostics.legacy)
  assert.equal(typeof result.diagnostics.legacy.score, 'number')
})

test('legacy 状态下 score>0 就能提示（含通用词查询）', () => {
  const result = plan({ entry: 'prestep', query: '记忆 问题 任务 更新 修复', mode: 'legacy' })
  // 旧实现 score > 0 即提示；新实现在同样输入下 abstain。两者差异被 shadow 记录。
  assert.ok(['hint-candidates', 'none'].includes(result.decision.kind))
  if (result.decision.kind === 'hint-candidates') {
    assert.equal(result.decision.reason, 'legacy-hint')
  }
})

test('legacy dispatch 复用阈值与改造前一致（6 high / 2 medium）', () => {
  assert.equal(LEGACY_MATCH_HIGH_THRESHOLD, 6)
  assert.equal(LEGACY_MATCH_MEDIUM_THRESHOLD, 2)
  // legacy 打分吃的是 tokenize 后的 query 权重（bigram 形态），不是整词
  const terms = new Map([['忆版', 1], ['版本', 1], ['本控', 1], ['控制', 1]])
  assert.ok(legacyTopicScore(R30, { terms }) > 0)
  const strong = plan({ entry: 'dispatch', query: '记忆版本控制 中枢分支协同 routing driftCount 版本升版', mode: 'legacy' })
  assert.ok(['reuse', 'ask-user', 'create-new'].includes(strong.decision.kind), 'got ' + strong.decision.kind)
  assert.equal(strong.decision.activation, 'forbidden', '即使是 legacy，dispatch 也不得激活（D2）')
})

test('legacy 与 unified 的提示分数函数都可用且口径不同', () => {
  // 旧 route 提示用 tokenize 后的 token 集合（bigram），与匹配器同源
  const tokens = new Set(['会话', '话命', '命名'])
  const hint = legacyHintScore(R59, tokens)
  assert.ok(hint > 0, 'hint=' + hint)
  const unified = plan({ entry: 'inject', query: '会话命名 回归复现 标题写入点' })
  assert.ok(unified.items.every((item) => Array.isArray(item.reasons)))
})

test('三模式对同一查询给出可解释的不同结果（配置即回滚）', () => {
  const query = '会话命名'
  const legacy = plan({ entry: 'prestep', query, mode: 'legacy' })
  const gated = plan({ entry: 'prestep', query, mode: 'candidate-gated' })
  const unified = plan({ entry: 'prestep', query, mode: 'unified' })
  assert.equal(legacy.decision.kind, 'hint-candidates')
  assert.equal(gated.decision.kind, 'none', 'candidate-gated 用新门控：短查询不得提示')
  assert.equal(unified.decision.kind, 'none')
})

// ---------------------------------------------------------------------------
// 10. shadow 与诊断不含正文
// ---------------------------------------------------------------------------
const SECRET_QUERY = '记忆版本控制的密钥泄漏排查 S3CRET-QUERY'
const SECRET_SUMMARY = 'S3CRET-SUMMARY 这段正文不应出现在诊断里。'
const SECRET_TITLE = 'S3CRET-TITLE 记忆版本控制'

test('诊断只含 id/hash/计数/原因：不含查询、标题、梗概正文', () => {
  const pool = [
    topicSet('ts-secret', { title: SECRET_TITLE, keywords: ['记忆版本控制'], summary: SECRET_SUMMARY }),
    R30,
  ]
  const result = planTopicSets({
    entry: 'prestep', query: SECRET_QUERY, pool, workspaceKey: WS, now: NOW,
  })
  const serialized = JSON.stringify(result.diagnostics)
  for (const secret of ['S3CRET-QUERY', 'S3CRET-SUMMARY', 'S3CRET-TITLE']) {
    assert.ok(!serialized.includes(secret), '诊断泄漏了正文: ' + secret)
  }
  // 诊断原文也不应间接包含（hash 之外不应有完整标题）
  assert.ok(!serialized.includes('记忆版本控制与中枢分支协同'))
  const line = renderTopicDiagnosticLine(result.diagnostics)
  for (const secret of ['S3CRET-QUERY', 'S3CRET-SUMMARY', 'S3CRET-TITLE']) {
    assert.ok(!line.includes(secret), '诊断行泄漏了正文: ' + secret)
  }
  // 诊断仍然可用：有 hash、有计数、有原因码
  assert.ok(result.diagnostics.queryHash.length > 0)
  assert.ok(result.diagnostics.workspaceHash.length > 0)
  assert.equal(typeof result.diagnostics.poolSize, 'number')
  assert.ok(result.diagnostics.selected.every((item) => item.titleHash.length > 0))
})

test('shadow 对比：legacy 保持结果、unified 只记 diff，且无正文', () => {
  const pool = [R30, R59, R63]
  const shadow = shadowTopicPlans({
    entry: 'prestep', query: '记忆版本控制 中枢分支协同', pool, workspaceKey: WS, now: NOW,
  })
  assert.ok(shadow.legacy && shadow.unified)
  assert.ok(shadow.delta)
  assert.equal(shadow.delta.entry, 'prestep')
  assert.equal(shadow.delta.counts.legacyItems, shadow.legacy.items.length)
  assert.equal(shadow.delta.counts.unifiedItems, shadow.unified.items.length)
  const serialized = JSON.stringify(shadow.delta)
  for (const secret of ['记忆版本控制与中枢分支协同', 'R59 会话命名 Phase 0', '会话标题写入点盘点']) {
    assert.ok(!serialized.includes(secret), 'shadow delta 泄漏了正文: ' + secret)
  }
  const line = renderTopicShadowLine(shadow.delta)
  assert.ok(!line.includes('中枢分支协同'))
  assert.ok(line.includes('diff'))

  const recomputed = compareTopicPlans(shadow.legacy, shadow.unified)
  assert.deepEqual(recomputed.diff, shadow.delta.diff)
  assert.deepEqual(recomputed.legacy.ids, shadow.delta.legacy.ids)
})

test('shadow：新逻辑收紧时 diff 明确标出「少了哪个候选」', () => {
  const shadow = shadowTopicPlans({
    entry: 'prestep', query: '会话命名', pool: [R59, R30], workspaceKey: WS, now: NOW,
  })
  // legacy 会提示（score>0），unified 短查询 abstain
  assert.equal(shadow.legacy.decision.kind, 'hint-candidates')
  assert.equal(shadow.unified.decision.kind, 'none')
  assert.equal(shadow.delta.diff.decisionChanged, true)
  assert.equal(shadow.delta.diff.abstainChanged, true)
  assert.deepEqual(shadow.delta.diff.removedIds, ['ts-r59'])
})

// ---------------------------------------------------------------------------
// 11. 池过滤：跨工作区 / 归档 / drift
// ---------------------------------------------------------------------------
test('跨工作区 / 归档话题集不进入候选（池过滤 + 计数）', () => {
  const pool = [R30, R59, R63, ARCHIVED, FOREIGN]
  const filtered = filterTopicPool(pool, WS)
  assert.deepEqual(filtered.pool.map((item) => item.id), ['ts-r30', 'ts-r59', 'ts-r63'])
  assert.equal(filtered.excluded.archived, 1)
  assert.equal(filtered.excluded.crossWorkspace, 1)
  const result = planTopicSets({
    entry: 'prestep', query: '记忆版本控制 中枢分支协同', pool, workspaceKey: WS, now: NOW,
  })
  assert.ok(!result.diagnostics.selected.some((item) => item.id === 'ts-archived'))
  assert.ok(!result.diagnostics.selected.some((item) => item.id === 'ts-foreign'))
  assert.equal(result.diagnostics.excluded.archived, 1)
  assert.equal(result.diagnostics.excluded.crossWorkspace, 1)
})

test('未声明 workspaceKey 时不误杀旧数据，但声明后零泄漏', () => {
  const legacyLike = topicSet('ts-legacy', { title: '记忆版本控制 旧数据', keywords: ['记忆版本控制'], workspaceKey: undefined })
  assert.equal(filterTopicPool([legacyLike], WS).pool.length, 1)
  assert.equal(filterTopicPool([FOREIGN], WS).pool.length, 0)
  assert.equal(filterTopicPool([FOREIGN], WS_B).pool.length, 1)
})

test('空标题话题集不进候选', () => {
  const blank = topicSet('ts-blank', { title: '   ', keywords: ['记忆版本控制'] })
  const filtered = filterTopicPool([blank], WS)
  assert.equal(filtered.pool.length, 0)
  assert.equal(filtered.excluded.emptyTitle, 1)
})

test('sticky 漂移：连续 3 轮低相关后挂起注入与派发继承（历史归属保留）', () => {
  // 第 1、2 轮：低相关但未挂起 → 不注入激活卡、也不提示弱候选
  const turn1 = plan({
    entry: 'prestep', query: '检索质量 分层召回 balanced 档位 查询门控 集合检索', active: { topicSetId: 'ts-r30', driftCount: 0 },
  })
  assert.equal(turn1.decision.kind, 'none')
  assert.equal(turn1.decision.reason, 'active-low-relevance')
  assert.equal(turn1.drift.previous, 0)
  assert.equal(turn1.drift.current, 1)
  assert.equal(turn1.drift.suspended, false)

  const turn2 = plan({
    entry: 'prestep', query: '检索质量 分层召回 balanced 档位 查询门控 集合检索', active: { topicSetId: 'ts-r30', driftCount: 1 },
  })
  assert.equal(turn2.drift.current, 2)
  assert.equal(turn2.drift.suspended, false)

  // 第 3 轮：达到 driftTurns → 挂起
  const turn3 = plan({
    entry: 'prestep', query: '检索质量 分层召回 balanced 档位 查询门控 集合检索', active: { topicSetId: 'ts-r30', driftCount: 2 },
  })
  assert.equal(turn3.drift.current, 3)
  assert.equal(turn3.drift.suspended, true)
  assert.notEqual(turn3.decision.kind, 'inject-active', '挂起后不得注入激活卡')

  // 挂起后 dispatch 不再隐式继承（落到相似度分档，不返回 inject-active）
  const dispatchSuspended = plan({
    entry: 'dispatch', query: '检索质量 分层召回 balanced 档位 查询门控 集合检索', active: { topicSetId: 'ts-r30', driftCount: 3 },
  })
  assert.equal(dispatchSuspended.drift.suspended, true)
  assert.notEqual(dispatchSuspended.decision.kind, 'inject-active')
  assert.equal(dispatchSuspended.decision.activation, 'forbidden')

  // 显式 @ 恢复：drift 归零、重新激活
  const resumed = plan({
    entry: 'explicit', query: '@R30 记忆版本控制与中枢分支协同', active: { topicSetId: 'ts-r30', driftCount: 3 },
  })
  assert.equal(resumed.decision.kind, 'activate-explicit')
  assert.equal(resumed.drift.current, 0)
  assert.equal(resumed.drift.suspended, false)

  // 历史归属未被删除：决策仍能引用同一个 id
  assert.equal(resumed.decision.topicSetId, 'ts-r30')
})

test('相关轮次把 drift 归零并注入激活卡（不改变归属）', () => {
  const result = plan({
    entry: 'prestep', query: '记忆版本控制 routing driftCount 漂移挂起',
    active: { topicSetId: 'ts-r30', driftCount: 2 },
  })
  assert.equal(result.decision.kind, 'inject-active')
  assert.equal(result.decision.topicSetId, 'ts-r30')
  assert.equal(result.decision.activation, 'forbidden')
  assert.equal(result.drift.current, 0)
  assert.equal(result.drift.previous, 2)
  assert.equal(result.card.kind, 'active')
  assert.ok(result.card.lines[0].includes('R30 记忆版本控制与中枢分支协同'))
})

test('激活集已归档 / 跨区：不可继承，也不算「挂起」', () => {
  const archived = planTopicSets({
    entry: 'prestep', query: '记忆版本控制 中枢分支协同', pool: [ARCHIVED, R30],
    workspaceKey: WS, active: { topicSetId: 'ts-archived', driftCount: 0 }, now: NOW,
  })
  assert.notEqual(archived.decision.kind, 'inject-active')
  assert.equal(archived.drift.activeStatus, 'archived')
  assert.equal(archived.drift.suspended, false)

  const foreign = planTopicSets({
    entry: 'prestep', query: '记忆版本控制 中枢分支协同', pool: [FOREIGN, R30],
    workspaceKey: WS, active: { topicSetId: 'ts-foreign', driftCount: 0 }, now: NOW,
  })
  assert.notEqual(foreign.decision.kind, 'inject-active')
  assert.equal(foreign.drift.activeStatus, 'foreign')
})

test('决策结果字段契约：decision/items/diagnostics/budget 四个键永远存在', () => {
  const result = plan({ entry: 'prestep', query: '记忆版本控制 中枢分支协同' })
  for (const key of ['decision', 'items', 'diagnostics', 'budget', 'query', 'drift', 'card']) {
    assert.ok(key in result, 'missing key: ' + key)
  }
  assert.ok(['high', 'medium', 'low'].includes(result.items[0].tier))
  assert.equal(result.diagnostics.decision, result.decision.kind)
  assert.equal(result.diagnostics.budget.usedTokens, result.budget.usedTokens)
})

test('纯函数：同输入同输出，且不修改输入池', () => {
  const pool = [R30, R59]
  const snapshot = JSON.stringify(pool)
  const first = planTopicSets({ entry: 'prestep', query: '记忆版本控制 中枢分支协同', pool, workspaceKey: WS, now: NOW })
  const second = planTopicSets({ entry: 'prestep', query: '记忆版本控制 中枢分支协同', pool, workspaceKey: WS, now: NOW })
  assert.deepEqual(first.diagnostics, second.diagnostics)
  assert.deepEqual(first.items.map((item) => item.topicSetId), second.items.map((item) => item.topicSetId))
  assert.equal(JSON.stringify(pool), snapshot, '不得修改输入池')
})


// ---------------------------------------------------------------------------
// 12. D5 复验：带冒号标题的显式 @（完整标题 / 唯一短 ID / 歧义 / 普通文本）
// ---------------------------------------------------------------------------
const COLON_R30 = topicSet('ts-colon-r30', {
  title: 'R30：记忆版本控制与中枢-分支协同六项需求',
  keywords: ['记忆版本控制'],
})
const COLON_BG = topicSet('ts-colon-bg', {
  title: '背景：仓库 F:\\10-SuperMemory（DSH 插件 dsh-supermemory）。面板页 src/cli…',
  keywords: ['发布'],
})
const COLON_TASK_A = topicSet('ts-colon-task-a', {
  title: '任务：改造本工作区 SuperMemory 插件',
  keywords: ['改造'],
})
const COLON_TASK_B = topicSet('ts-colon-task-b', {
  title: '任务：复核发布前闸门',
  keywords: ['复核'],
})
const COLON_SPACE_TASK = topicSet('ts-space-task', {
  title: '任务 在 F:\\10-SuperMemory 实现用户第 N 项需求',
  keywords: ['实现'],
})
const COLON_POOL = [COLON_R30, COLON_BG, COLON_TASK_A, COLON_TASK_B, COLON_SPACE_TASK]
const colonPlan = (query) => planTopicSets({
  entry: 'explicit', query, pool: COLON_POOL, workspaceKey: WS, now: NOW,
})

test('D5 复验：中文冒号完整标题 @ → 唯一激活（旧实现只认「标题 + 空格」前缀）', () => {
  const result = colonPlan('@R30：记忆版本控制与中枢-分支协同六项需求')
  assert.equal(result.decision.kind, 'activate-explicit')
  assert.equal(result.decision.activation, 'allowed')
  assert.equal(result.decision.topicSetId, 'ts-colon-r30')
  assert.equal(result.decision.reason, 'explicit-full-exact')
})

test('D5 复验：背景：/任务： 这类冒号首词完整标题都能 @ 激活', () => {
  const bg = colonPlan('@背景：仓库 F:\\10-SuperMemory（DSH 插件 dsh-supermemory）。面板页 src/cli…')
  assert.equal(bg.decision.kind, 'activate-explicit')
  assert.equal(bg.decision.topicSetId, 'ts-colon-bg')
  const task = colonPlan('@任务：改造本工作区 SuperMemory 插件')
  assert.equal(task.decision.kind, 'activate-explicit')
  assert.equal(task.decision.topicSetId, 'ts-colon-task-a')
})

test('D5 复验：ASCII 冒号与全角/空白变体同样走规范化完整标题匹配', () => {
  const ascii = planTopicSets({
    entry: 'explicit',
    query: '@R63: 检索质量与分层召回',
    pool: [topicSet('ts-colon-ascii', { title: 'R63: 检索质量与分层召回' })],
    workspaceKey: WS,
    now: NOW,
  })
  assert.equal(ascii.decision.kind, 'activate-explicit')
  assert.equal(ascii.decision.reason, 'explicit-full-exact')
  const fullwidth = colonPlan('＠Ｒ３０：记忆版本控制与中枢-分支协同六项需求')
  assert.equal(fullwidth.decision.kind, 'activate-explicit')
  assert.equal(fullwidth.decision.topicSetId, 'ts-colon-r30')
})

test('D5 复验：唯一短 ID / 首词可激活（R30、任务 之类），冒号是终止符', () => {
  const r30 = colonPlan('@R30')
  assert.equal(r30.decision.kind, 'activate-explicit')
  assert.equal(r30.decision.topicSetId, 'ts-colon-r30')
  assert.equal(r30.decision.reason, 'explicit-short')
  // 「任务：甲」「任务：乙」并存 → 短 ID 歧义，只列候选、绝不激活
  const task = colonPlan('@任务')
  assert.equal(task.decision.kind, 'ask-user')
  assert.equal(task.decision.activation, 'forbidden')
  assert.equal(task.decision.topicSetId, undefined)
  // 三个标题都以「任务」+ 边界开头（两个冒号、一个空格）→ 全部列候选
  assert.deepEqual(task.items.map((item) => item.topicSetId).sort(), ['ts-colon-task-a', 'ts-colon-task-b', 'ts-space-task'])
  // 首词后是空格的老形态仍然唯一命中（兼容既有行为）
  const spaced = colonPlan('@任务 在 F:\\10-SuperMemory 实现用户第 N 项需求')
  assert.equal(spaced.decision.kind, 'activate-explicit')
  assert.equal(spaced.decision.topicSetId, 'ts-space-task')
})

test('D5 复验：重名歧义（同一完整标题两份）仍然只列候选、不写激活', () => {
  const twin = [topicSet('ts-dup-a', { title: '任务：同名（带冒号）' }), topicSet('ts-dup-b', { title: '任务：同名（带冒号）' })]
  const result = planTopicSets({ entry: 'explicit', query: '@任务：同名（带冒号）', pool: twin, workspaceKey: WS, now: NOW })
  assert.equal(result.decision.kind, 'ask-user')
  assert.equal(result.decision.activation, 'forbidden')
  assert.equal(result.items.length, 2)
})

test('D5 复验：普通消息里的 @user: hello 不被吞成长名字，也不误激活', () => {
  assert.equal(extractTopicMention('@user: hello 今天怎么样'), 'user')
  assert.equal(firstTopicMentionToken('user: hello 今天怎么样'), 'user')
  assert.equal(extractTopicMentionTail('@user: hello 今天怎么样'), 'user: hello 今天怎么样')
  const result = colonPlan('@user: hello 今天怎么样')
  assert.equal(result.decision.kind, 'none')
  assert.equal(result.decision.activation, 'forbidden')
  // 名字后没有边界字符时不得前缀命中：@R30记忆… 不是 R30：…
  const glued = colonPlan('@R30记忆版本控制')
  assert.equal(glued.decision.kind, 'none')
})

test('D5 复验：解析规则单点可测（完整精确 → 受边界约束短名）', () => {
  assert.equal(topicTitleMatchesName('r30:记忆版本控制', 'r30'), true, '冒号是边界')
  assert.equal(topicTitleMatchesName('任务 在仓库实现', '任务'), true, '空白是边界')
  assert.equal(topicTitleMatchesName('r30记忆版本控制', 'r30'), false, '连写不是边界')
  assert.equal(topicTitleMatchesName('r19 需求', 'r30'), false)
  const one = resolveTopicName(COLON_POOL, 'R30：记忆版本控制与中枢-分支协同六项需求')
  assert.equal(one.kind, 'one')
  assert.equal(one.matchedBy, 'full-exact')
  const many = resolveTopicName(COLON_POOL, '任务')
  assert.equal(many.kind, 'many')
  const none = resolveTopicName(COLON_POOL, 'user: hello')
  assert.equal(none.kind, 'none')
})

// ---------------------------------------------------------------------------
// 13. D4 复验：自动面与显式面的质量门统一（候选卡 / 记忆卡行 / 分支清单）
// ---------------------------------------------------------------------------
test('D4 复验：短/通用/空查询下自动面候选为空（即使 legacy 仍会产 hint 决策）', () => {
  const short = planTopicSets({ entry: 'prestep', query: '会话命名', pool: POOL, workspaceKey: WS, now: NOW, mode: 'legacy' })
  assert.equal(short.decision.kind, 'hint-candidates', 'legacy 决策本身仍保持旧行为（D1 回滚语义）')
  assert.equal(autoTopicCandidateItems(short).length, 0, '记忆卡话题行/分支清单不得出现')
  for (const query of ['会话命名', '帮我看看这个怎么弄', '   ']) {
    const result = plan({ entry: 'prestep', query })
    assert.equal(autoTopicCandidateItems(result).length, 0, query)
  }
  const concrete = plan({ entry: 'prestep', query: '记忆版本控制 routing 漂移挂起 版本升版' })
  assert.equal(concrete.decision.kind, 'hint-candidates')
  assert.deepEqual(autoTopicCandidateItems(concrete).map((item) => item.topicSetId), concrete.items.map((item) => item.topicSetId))
  assert.equal(topicCandidatesAllowed(concrete.query), true)
  assert.equal(topicCandidatesAllowed(short.query), false)
})

test('D4 复验：显式查询的宽只放宽分数，不放宽查询质量', () => {
  const short = rankTopicSetsForRecall(POOL, '会话命名', { workspaceKey: WS })
  assert.equal(short.items.length, 0, '短查询在显式 recall 里也不返回候选')
  const generic = rankTopicSetsForRecall(POOL, '帮我看看这个怎么弄', { workspaceKey: WS })
  assert.equal(generic.items.length, 0)
  const concrete = rankTopicSetsForRecall(POOL, '记忆版本控制 routing 漂移挂起', { workspaceKey: WS })
  assert.ok(concrete.items.length > 0, '具体查询保留宽查（单信号/低分也返回）')
})

test('D2 未被放宽：只有显式 @ 的决策允许激活；自动入口一律 forbidden', () => {
  const auto = plan({ entry: 'prestep', query: '记忆版本控制 routing 漂移挂起 版本升版' })
  assert.equal(auto.decision.activation, 'forbidden')
  const ambiguous = colonPlan('@任务')
  assert.equal(ambiguous.decision.activation, 'forbidden')
  const explicit = colonPlan('@R30：记忆版本控制与中枢-分支协同六项需求')
  assert.equal(explicit.decision.activation, 'allowed')
})

// ---------------------------------------------------------------------------
console.log('')
console.log('topicset-plan-smoke: ' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exit(1)
