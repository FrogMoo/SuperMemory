// D7 只读话题集体检（src/topicset-doctor.ts）回归：规则覆盖 / 只读幂等 /
// 跨区不泄漏 / 无自动修复 / 空数据 / 无正文诊断。
//
// 覆盖：
//  1. 每一类 Finding：标题（空/前缀/超长）、标签（泛化/重复）、摘要（超长/模板/
//     疑似原话/重复片段）、0 成员空集、重复候选簇、archived 仍被 routing 指向、
//     routing 目标缺失、跨区引用；
//  2. 只读：采集只用 entries()，两轮诊断 0 次写入、store 内容摘要不变；
//  3. 幂等：同一快照重复运行报告逐字节相同（含 digest），generatedAt 不进 digest；
//  4. 跨工作区不泄漏：快照只带外区 id，报告/渲染文本不含外区标题/摘要/工作区路径；
//  5. 无自动修复：导出面锁定、policy 全零、每个动作 manual + dryRunOnly；
//  6. 空数据：不抛错、0 发现、渲染可用；
//  7. 无正文诊断：摘要正文/用户原话不出现在报告与渲染文本里，标题按码点裁剪；
//  8. 规则覆盖闸门：14 条登记规则都必须有触发用例（新增规则但不加用例会失败）。
//
// 运行：node scripts/topicset-doctor-smoke.mjs
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

if (!process.execArgv.includes('--experimental-transform-types')) {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', process.argv[1], ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(child.status ?? 1)
}

const doctor = await import('../src/topicset-doctor.ts')
const {
  DOCTOR_DISPLAY_TITLE_MAX,
  DOCTOR_EMPTY_TITLE_PLACEHOLDER,
  DOCTOR_FINDING_COLUMNS,
  DOCTOR_FOREIGN_TITLE_PLACEHOLDER,
  DOCTOR_REPORT_VERSION,
  DOCTOR_RULES,
  collectTopicSetDoctorSnapshot,
  diagnoseTopicSets,
  doctorFindingCells,
  renderTopicSetDoctorText,
  runTopicSetDoctor,
} = doctor

let passed = 0
const ok = (label) => { passed += 1; console.log('ok - ' + label) }

const WORKSPACE = 'W:/current'
const SET = (id, extra = {}) => ({
  topicSetId: id,
  title: '发布流程复核',
  summary: '',
  keywords: [],
  status: 'active',
  memberCount: 1,
  createdAt: 1000,
  updatedAt: 1000,
  lastActiveAt: 1000,
  ...extra,
})
const ROUTE = (sessionId, target, scope = 'workspace') => ({
  sessionId,
  ...(target ? { activeTopicSetId: target } : {}),
  sessionScope: scope,
})
// snapshotExtra 进入快照（foreignTopicSetIds 等）；options 进入分析选项（阈值/开关）。
const run = (topicSets, routing = [], snapshotExtra = {}, options = {}) => runTopicSetDoctor({
  workspaceKey: WORKSPACE,
  topicSets,
  routing,
  ...snapshotExtra,
}, options)
const withRule = (report, rule) => report.findings.filter((finding) => finding.rule === rule)
const oneWithRule = (report, rule) => {
  const list = withRule(report, rule)
  assert.equal(list.length, 1, 'expect exactly one ' + rule + ', got ' + list.length)
  return list[0]
}
const rulesFor = (report, topicSetId) => report.findings
  .filter((finding) => finding.topicSetId === topicSetId)
  .map((finding) => finding.rule)
const noWriteTable = (writes, entries) => {
  const map = new Map(entries ?? [])
  return {
    entries: () => map.entries(),
    put: () => { writes.push('put'); throw new Error('doctor must not write (put)') },
    update: () => { writes.push('update'); throw new Error('doctor must not write (update)') },
    delete: () => { writes.push('delete'); throw new Error('doctor must not write (delete)') },
  }
}
const makeStore = (input) => {
  const writes = []
  const topicSets = new Map(input.topicSets ?? [])
  const routing = new Map(input.routing ?? [])
  const store = {
    topicsets: noWriteTable(writes, topicSets),
    routing: noWriteTable(writes, routing),
    hubs: noWriteTable(writes, input.hubs ?? []),
    sessionTitles: noWriteTable(writes, input.sessionTitles ?? []),
  }
  const contentDigest = () => JSON.stringify([...topicSets.entries()]) + '|' + JSON.stringify([...routing.entries()])
  return { store, writes, contentDigest }
}

// ---- 1. 标题规则：描述前缀 / 空标题 / 超长，且不误伤「需求分析：…」 ----
{
  const report = run([
    SET('ts-label', { title: '任务：整理发布清单' }),
    SET('ts-round', { title: 'R31：复核链路' }),
    SET('ts-empty', { title: '   ' }),
    SET('ts-long', { title: '长'.repeat(61) }),
    SET('ts-ok', { title: '需求分析：发布流程' }),
  ])
  const label = report.findings.find((finding) => finding.topicSetId === 'ts-label' && finding.rule === 'TITLE_DESCRIPTION_PREFIX')
  assert.ok(label, '任务：前缀被识别')
  assert.equal(label.evidence.prefixKind, 'label')
  const round = report.findings.find((finding) => finding.topicSetId === 'ts-round' && finding.rule === 'TITLE_DESCRIPTION_PREFIX')
  assert.ok(round, 'R31：前缀被识别')
  assert.equal(round.evidence.prefixKind, 'round-token')
  const empty = oneWithRule(run([SET('ts-empty-only', { title: '   ' })]), 'TITLE_EMPTY')
  assert.equal(empty.title, DOCTOR_EMPTY_TITLE_PLACEHOLDER)
  assert.equal(empty.severity, 'high')
  const long = report.findings.find((finding) => finding.topicSetId === 'ts-long' && finding.rule === 'TITLE_TOO_LONG')
  assert.ok(long, '超长标题被识别')
  assert.equal(long.evidence.titleChars, 61)
  assert.equal(long.evidence.limitChars, 60)
  assert.deepEqual(rulesFor(report, 'ts-ok'), [], '「需求分析：…」不是描述前缀')
  assert.ok(Array.from(long.title).length <= DOCTOR_DISPLAY_TITLE_MAX, '报告标题按码点裁剪')
  ok('D7-1 标题规则：任务：/R31：前缀、空标题、超长标题；「需求分析：」不误伤；标题裁剪 ≤ ' + DOCTOR_DISPLAY_TITLE_MAX)
}

// ---- 2. 标签规则：泛化/流程令牌/重复（大小写只算一次） ----
{
  const report = run([SET('ts-kw', { title: '发布流程复核', keywords: ['Git', 'git', '记忆', 'R31', ''] })])
  const generic = withRule(report, 'KEYWORD_GENERIC')
  const genericTags = generic.map((finding) => String(finding.evidence.tag))
  assert.ok(genericTags.includes('记忆'), '通用词标签被识别')
  assert.ok(genericTags.includes('R31'), '轮次/流程令牌标签被识别')
  assert.ok(!genericTags.includes('Git'), '正常标签不报')
  assert.ok(generic.some((finding) => finding.evidence.reason === 'empty'), '空标签被识别')
  const duplicate = oneWithRule(report, 'KEYWORD_DUPLICATE')
  assert.equal(duplicate.evidence.tag, 'git')
  assert.equal(duplicate.evidence.firstIndex, 0, '重复指向首个出现位置')
  assert.equal(duplicate.location.index, 1)
  assert.equal(duplicate.location.field, 'keywords')
  ok('D7-2 标签规则：通用词/轮次令牌/空标签 + 归一化重复（首个位置、下标定位）')
}

// ---- 3. 摘要规则：超长 / 模板 / 信封 / 重复片段 / 疑似原话，且不输出正文 ----
{
  const RAW_SECRET = 'SECRET_RAW_MARKER_不该出现在报告里'
  const templateSecret = '摘要占位：{{summary_placeholder}}，待补充。'
  const envelopeSecret = '本任务是并行组 grp-demo 的一员，请按约定执行。'
  const repeatSecret = '同一段结论正文在这里。 / 同一段结论正文在这里。'
  const longSecret = '结'.repeat(900)
  const rawSummary = '发布流程已稳定。 / 我想先确认一下这个任务的范围，你能帮我看看吗？' + RAW_SECRET
  const report = run([
    SET('ts-raw', { title: '发布流程复核', summary: rawSummary }),
    SET('ts-tpl', { title: '标签规范复核', summary: templateSecret }),
    SET('ts-env', { title: '信封污染复核', summary: envelopeSecret }),
    SET('ts-long-sum', { title: '长摘要复核', summary: longSecret }),
    SET('ts-repeat', { title: '重复片段复核', summary: repeatSecret }),
  ])
  const raw = oneWithRule(report, 'SUMMARY_SUSPECTED_RAW_UTTERANCE')
  assert.equal(raw.severity, 'medium')
  assert.ok(String(raw.evidence.signals).includes('request'), '请求信号')
  assert.ok(String(raw.evidence.signals).includes('interrogative'), '问句信号')
  assert.ok(raw.location.charOffset > 0 && raw.location.charLength > 0, '给位置/长度而不是正文')
  assert.equal(raw.location.field, 'summary')

  const tpl = report.findings.find((finding) => finding.topicSetId === 'ts-tpl' && finding.rule === 'SUMMARY_TEMPLATED')
  assert.ok(tpl, '模板占位被识别')
  assert.ok(String(tpl.evidence.kinds).includes('placeholder-braces'))
  assert.ok(String(tpl.evidence.kinds).includes('placeholder-cn'))

  const env = report.findings.find((finding) => finding.topicSetId === 'ts-env' && finding.rule === 'SUMMARY_TEMPLATED')
  assert.ok(env, '注入信封被识别')
  assert.equal(String(env.evidence.kinds), 'dispatch-envelope')
  assert.equal(env.severity, 'medium', '信封污染升级为 medium')

  const repeat = report.findings.find((finding) => finding.topicSetId === 'ts-repeat' && finding.rule === 'SUMMARY_TEMPLATED')
  assert.ok(repeat, '重复片段被识别')
  assert.ok(String(repeat.evidence.kinds).includes('repeated-segment'))

  const longFinding = oneWithRule(report, 'SUMMARY_TOO_LONG')
  assert.equal(longFinding.evidence.chars, 900)
  assert.equal(longFinding.evidence.limitChars, 800)

  const serialized = JSON.stringify(report) + '\n' + renderTopicSetDoctorText(report)
  assert.ok(!serialized.includes(RAW_SECRET), '用户原话不出现在报告')
  assert.ok(!serialized.includes('我想先确认一下'), '原话片段不出现')
  assert.ok(!serialized.includes('摘要占位'), '模板正文不出现')
  assert.ok(!serialized.includes('本任务是并行组'), '信封正文不出现')
  assert.ok(!serialized.includes('同一段结论正文'), '重复片段正文不出现')
  assert.ok(!serialized.includes('结结结结'), '超长摘要正文不出现')
  ok('D7-3 摘要规则：超长/模板/信封/重复片段/疑似原话；只给位置长度信号，正文零泄漏')
}

// ---- 4. 结构规则：0 成员空集 + 重复/碎片化候选簇 ----
{
  const report = run([
    SET('ts-empty', { title: '空集复核', memberCount: 0 }),
    SET('ts-dup-a', { title: '发布流程复核', memberCount: 2 }),
    SET('ts-dup-b', { title: '发布流程复核', memberCount: 1 }),
  ])
  const empty = oneWithRule(report, 'TOPICSET_EMPTY')
  assert.equal(empty.topicSetId, 'ts-empty')
  assert.equal(empty.location.field, 'members')
  assert.equal(report.clusters.length, 1)
  const cluster = report.clusters[0]
  assert.deepEqual([...cluster.topicSetIds], ['ts-dup-a', 'ts-dup-b'])
  assert.ok([...cluster.reasons].includes('title-equal'))
  const clusterFinding = oneWithRule(report, 'TOPICSET_DUPLICATE_CLUSTER')
  assert.equal(clusterFinding.topicSetId, 'ts-dup-a', '簇主集 = 成员最多（再按 id）')
  assert.deepEqual([...clusterFinding.relatedTopicSetIds], ['ts-dup-b'])
  assert.equal(clusterFinding.evidence.sets, 2)
  assert.deepEqual([...clusterFinding.actions].map((action) => action.kind), ['manual-merge', 'manual-review'])

  const prefixCluster = run([
    SET('ts-p-a', { title: '发布流程复核与回滚' }),
    SET('ts-p-b', { title: '发布流程复核与回滚链路终验' }),
  ])
  assert.equal(prefixCluster.clusters.length, 1)
  assert.ok([...prefixCluster.clusters[0].reasons].includes('title-prefix'))

  const noClusters = run([
    SET('ts-dup-a', { title: '发布流程复核' }),
    SET('ts-dup-b', { title: '发布流程复核' }),
  ], [], {}, { includeDuplicateClusters: false })
  assert.equal(noClusters.clusters.length, 0, '可关闭簇检测')
  assert.equal(withRule(noClusters, 'TOPICSET_DUPLICATE_CLUSTER').length, 0)
  ok('D7-4 结构规则：0 成员空集 + 标题相同/前缀包含的重复候选簇（含关闭开关）')
}

// ---- 5. routing：归档目标、缺失目标、未归属计数、归档质量默认关闭 ----
{
  const archived = SET('ts-arch', { title: '旧发布流程', status: 'archived' })
  const live = SET('ts-live', { title: '现行发布流程', memberCount: 2 })
  const report = run([archived, live], [
    ROUTE('s-arch', 'ts-arch'),
    ROUTE('s-missing', 'ts-gone'),
    ROUTE('s-unknown-missing', 'ts-other-missing', 'unknown'),
    ROUTE('s-live', 'ts-live'),
    ROUTE('s-none', undefined),
  ])
  const archivedRow = oneWithRule(report, 'ROUTING_ARCHIVED_TARGET')
  assert.equal(archivedRow.sessionId, 's-arch')
  assert.equal(archivedRow.topicSetId, 'ts-arch')
  assert.equal(archivedRow.severity, 'medium')
  const archivedSet = oneWithRule(report, 'TOPICSET_ARCHIVED_STILL_ROUTED')
  assert.equal(archivedSet.topicSetId, 'ts-arch')
  assert.equal(archivedSet.severity, 'high')
  assert.equal(archivedSet.evidence.referencingSessions, 1)
  const missing = oneWithRule(report, 'ROUTING_TARGET_MISSING')
  assert.equal(missing.sessionId, 's-missing')
  assert.equal(missing.evidence.targetTopicSetId, 'ts-gone')
  assert.equal(report.scope.routingUnknownSession, 1)
  assert.equal(report.scope.unattributedRoutingRows, 1, '归属未知 + 目标不在本区 → 只计数')
  assert.equal(report.scope.routingRows, 5)

  // 归档集默认不跑质量规则；显式打开才跑。
  const archivedPrefixed = SET('ts-arch-prefix', { title: '任务：旧发布流程', status: 'archived' })
  assert.deepEqual(rulesFor(run([archivedPrefixed]), 'ts-arch-prefix'), [])
  const withArchived = run([archivedPrefixed], [], {}, { includeArchivedQuality: true })
  assert.ok(rulesFor(withArchived, 'ts-arch-prefix').includes('TITLE_DESCRIPTION_PREFIX'))
  ok('D7-5 routing：归档仍被指向（行 + 集两侧）、目标缺失、未归属计数；归档质量默认关闭')
}

// ---- 6. 跨区引用：只报本区会话的风险，不展示外区内容 ----
{
  const report = run(
    [SET('ts-ours', { title: '本区话题集' })],
    [ROUTE('s-cross', 'ts-foreign')],
    { foreignTopicSetIds: ['ts-foreign'] },
  )
  const cross = oneWithRule(report, 'ROUTING_CROSS_WORKSPACE')
  assert.equal(cross.sessionId, 's-cross')
  assert.equal(cross.title, DOCTOR_FOREIGN_TITLE_PLACEHOLDER)
  assert.equal(cross.evidence.targetTopicSetId, 'ts-foreign')
  assert.equal(cross.evidence.titleShown, false)
  assert.equal(cross.severity, 'high')
  assert.equal(report.scope.foreignSetsReferenced, 1)
  assert.ok(!JSON.stringify(report).includes('FOREIGN'), '报告只有 id，没有外区标题')
  ok('D7-6 跨区引用：占位标题 + 目标 id（清理需要），外区内容零泄漏')
}

// ---- 7. 采集器：工作区隔离 + 只读（entries() 之外不调用任何写方法） ----
{
  const FOREIGN_TITLE = 'FOREIGN_SECRET_TITLE_外区标题'
  const FOREIGN_SUMMARY = 'FOREIGN_SECRET_SUMMARY_外区正文'
  const fixture = makeStore({
    topicSets: [
      ['ts-ours-2', { workspaceKey: WORKSPACE, title: '现行发布流程', summary: '', keywords: ['发布'], status: 'active', members: [{ sessionId: 's-ours' }], createdAt: 1, updatedAt: 1 }],
      ['ts-ours-1', { workspaceKey: WORKSPACE, title: '发布流程复核', summary: '', keywords: ['发布'], status: 'active', members: [{ sessionId: 's-ours' }, { sessionId: 's-ours-cross' }], createdAt: 1, updatedAt: 1 }],
      ['ts-foreign', { workspaceKey: 'W:/other', title: FOREIGN_TITLE, summary: FOREIGN_SUMMARY, keywords: ['外区'], status: 'active', members: [], createdAt: 1, updatedAt: 1 }],
    ],
    routing: [
      ['s-ours', { activeTopicSetId: 'ts-ours-1', driftCount: 0, updatedAt: 1 }],
      ['s-ours-cross', { activeTopicSetId: 'ts-foreign', updatedAt: 1 }],
      ['s-foreign', { activeTopicSetId: 'ts-foreign', updatedAt: 1 }],
    ],
    hubs: [
      ['h1', { workspaceKey: WORKSPACE, sessionId: 's-ours' }],
      ['h2', { workspaceKey: WORKSPACE, sessionId: 's-ours-cross' }],
      ['h3', { workspaceKey: 'W:/other', sessionId: 's-foreign' }],
    ],
  })
  const snapshot = collectTopicSetDoctorSnapshot(fixture.store, { workspaceKey: WORKSPACE })
  assert.deepEqual(snapshot.topicSets.map((row) => row.topicSetId), ['ts-ours-1', 'ts-ours-2'])
  assert.deepEqual([...snapshot.foreignTopicSetIds], ['ts-foreign'])
  assert.deepEqual(snapshot.routing.map((row) => row.sessionId), ['s-ours', 's-ours-cross'], '外区会话的 routing 行被排除')
  assert.equal(snapshot.excludedForeignRoutingRows, 1)
  assert.deepEqual({ ...snapshot.sessionWorkspaceKeys }, { 's-ours': WORKSPACE, 's-ours-cross': WORKSPACE })
  assert.equal(snapshot.topicSets[0].memberCount, 2, '只保留成员数量')

  const snapshotJson = JSON.stringify(snapshot)
  assert.ok(!snapshotJson.includes(FOREIGN_TITLE), '快照不含外区标题')
  assert.ok(!snapshotJson.includes(FOREIGN_SUMMARY), '快照不含外区摘要')
  assert.ok(!snapshotJson.includes('W:/other'), '快照不含外区工作区路径')

  const report = runTopicSetDoctor(snapshot)
  const reportJson = JSON.stringify(report) + '\n' + renderTopicSetDoctorText(report)
  assert.ok(!reportJson.includes(FOREIGN_TITLE))
  assert.ok(!reportJson.includes(FOREIGN_SUMMARY))
  assert.ok(!reportJson.includes('W:/other'))
  assert.equal(oneWithRule(report, 'ROUTING_CROSS_WORKSPACE').title, DOCTOR_FOREIGN_TITLE_PLACEHOLDER)

  const before = fixture.contentDigest()
  const first = diagnoseTopicSets(fixture.store, { workspaceKey: WORKSPACE })
  const second = diagnoseTopicSets(fixture.store, { workspaceKey: WORKSPACE })
  assert.equal(fixture.writes.length, 0, '采集/诊断 0 次写入')
  assert.equal(fixture.contentDigest(), before, 'store 内容摘要不变')
  assert.equal(JSON.stringify(first), JSON.stringify(second), '重复运行报告一致')
  assert.equal(first.digest, second.digest)
  ok('D7-7 采集器：只读 entries()、外区只留 id、排除外区 routing、两轮 0 写入且内容摘要不变')
}

// ---- 8. 幂等 / digest / 空数据 / 稳定导出面 ----
{
  const snapshot = {
    workspaceKey: WORKSPACE,
    topicSets: [SET('ts-a', { title: 'R31：发布流程复核', summary: '发布流程已稳定。', keywords: ['Git', 'git'] })],
    routing: [ROUTE('s-1', 'ts-a')],
    capturedAt: 777,
  }
  const first = runTopicSetDoctor(snapshot)
  const second = runTopicSetDoctor(snapshot)
  assert.equal(JSON.stringify(first), JSON.stringify(second))
  assert.equal(first.generatedAt, 777, '默认取 capturedAt')
  assert.equal(first.reportVersion, DOCTOR_REPORT_VERSION)
  const timed = runTopicSetDoctor(snapshot, { now: 999 })
  assert.equal(timed.generatedAt, 999)
  assert.equal(timed.digest, first.digest, 'generatedAt 不进 digest')
  const changed = runTopicSetDoctor({ ...snapshot, topicSets: [SET('ts-a', { title: '发布流程复核' })] })
  assert.notEqual(changed.digest, first.digest, '内容变化会改变 digest')

  const empty = runTopicSetDoctor({ workspaceKey: WORKSPACE, topicSets: [], routing: [] })
  assert.equal(empty.findings.length, 0)
  assert.equal(empty.clusters.length, 0)
  assert.equal(empty.scope.activeSets, 0)
  assert.ok(renderTopicSetDoctorText(empty).includes('发现: 无'))
  assert.ok(renderTopicSetDoctorText(empty).includes('只读 dry-run'))

  const exported = Object.keys(doctor).sort()
  assert.deepEqual(exported, [
    'DOCTOR_DEFAULT_RAW_UTTERANCE_MIN_CHARS',
    'DOCTOR_DEFAULT_SUMMARY_MAX_CHARS',
    'DOCTOR_DISPLAY_TITLE_MAX',
    'DOCTOR_EMPTY_TITLE_PLACEHOLDER',
    'DOCTOR_FINDING_COLUMNS',
    'DOCTOR_FOREIGN_TITLE_PLACEHOLDER',
    'DOCTOR_REPORT_VERSION',
    'DOCTOR_RULES',
    'collectTopicSetDoctorSnapshot',
    'diagnoseTopicSets',
    'doctorFindingCells',
    'renderTopicSetDoctorText',
    'runTopicSetDoctor',
  ])
  assert.equal(exported.filter((name) => /apply|fix|repair|merge|archive|rename|clean|write|delete|put/i.test(name)).length, 0, '导出面没有写/修复入口')
  ok('D7-8 幂等与空数据：同快照逐字节一致、generatedAt 不进 digest、空快照可用、导出面锁定')
}

// ---- 9. 无自动修复 + 规则登记 + 排序/唯一性 + 面板单元格 ----
{
  const rich = run([
    SET('ts-a', { title: 'R31：发布流程复核', summary: '发布流程已稳定。 / 我想先确认一下这个任务的范围，你能帮我看看吗？', keywords: ['Git', 'git', '记忆', 'R31'], memberCount: 2 }),
    SET('ts-b', { title: '发布流程复核', memberCount: 1 }),
    SET('ts-c', { title: '', memberCount: 0 }),
    SET('ts-d', { title: '旧流程', status: 'archived' }),
    SET('ts-e', { title: '长'.repeat(61), summary: '结'.repeat(900) }),
  ], [
    ROUTE('s-1', 'ts-d'),
    ROUTE('s-2', 'ts-gone'),
    ROUTE('s-3', 'ts-foreign2'),
  ], { foreignTopicSetIds: ['ts-foreign2'] })

  assert.equal(rich.policy.readOnly, true)
  assert.equal(rich.policy.dryRunOnly, true)
  assert.equal(rich.policy.autoApply, false)
  assert.equal(rich.policy.storeWrites, 0)
  assert.equal(rich.policy.mergesExecuted, 0)
  assert.equal(rich.policy.renamesExecuted, 0)
  assert.equal(rich.policy.archivesExecuted, 0)
  assert.equal(rich.policy.routingCleared, 0)
  assert.equal(rich.policy.lazyMigrationsTriggered, false)

  const registered = new Set(DOCTOR_RULES.map((rule) => rule.code))
  const actionKinds = new Set([
    'manual-rename', 'manual-merge', 'manual-archive', 'manual-keyword-edit',
    'manual-summary-edit', 'manual-routing-cleanup', 'manual-review',
  ])
  for (const finding of rich.findings) {
    assert.ok(registered.has(finding.rule), '规则已登记: ' + finding.rule)
    assert.ok(finding.actions.length > 0, '每条发现都有建议动作')
    for (const action of finding.actions) {
      assert.equal(action.manual, true)
      assert.equal(action.dryRunOnly, true)
      assert.ok(actionKinds.has(action.kind), '动作种类受控: ' + action.kind)
    }
  }
  for (const rule of DOCTOR_RULES) {
    assert.ok(['title', 'keywords', 'summary', 'structure', 'routing'].includes(rule.category))
    assert.ok(['high', 'medium', 'low', 'info'].includes(rule.severity))
    assert.ok(rule.summary.length > 0)
  }

  const ids = rich.findings.map((finding) => finding.id)
  assert.equal(new Set(ids).size, ids.length, '发现 id 唯一')
  const rank = { high: 3, medium: 2, low: 1, info: 0 }
  for (let index = 1; index < rich.findings.length; index += 1) {
    assert.ok(rank[rich.findings[index - 1].severity] >= rank[rich.findings[index].severity], '按严重度降序')
  }
  assert.equal(rich.byRule.reduce((sum, entry) => sum + entry.count, 0), rich.findings.length)
  assert.equal(rich.bySeverity.high + rich.bySeverity.medium + rich.bySeverity.low + rich.bySeverity.info, rich.findings.length)
  assert.ok(rich.byRule.every((entry) => registered.has(entry.rule)))

  const sample = rich.findings[0]
  const cells = doctorFindingCells(sample)
  assert.equal(cells.length, DOCTOR_FINDING_COLUMNS.length)
  assert.equal(cells[0], sample.severity)
  assert.equal(cells[1], sample.rule)
  assert.ok(cells[2].length > 0)
  assert.ok(renderTopicSetDoctorText(rich).includes(sample.rule))
  ok('D7-9 无自动修复：policy 全零、动作 manual+dryRunOnly、规则已登记、排序/去重/单元格稳定')
}

// ---- 10. 标题安全展示与报告结构 ----
{
  const report = run([SET('ts-long', { title: '标'.repeat(200) })])
  const finding = oneWithRule(report, 'TITLE_TOO_LONG')
  assert.equal(Array.from(finding.title).length, DOCTOR_DISPLAY_TITLE_MAX)
  assert.ok(finding.title.endsWith('…'))
  assert.equal(finding.location.label, '标题')
  assert.equal(finding.evidence.titleChars, 200)
  assert.ok(Array.isArray(report.limitations) && report.limitations.length >= 5)
  assert.ok(report.limitations.some((line) => line.includes('不写库')))
  assert.ok(report.limitations.some((line) => line.includes('不输出摘要正文')))
  ok('D7-10 安全展示：标题按码点裁剪并带省略号，限制说明覆盖只读与不输出正文')
}

// ---- 11. 规则覆盖闸门：14 条登记规则都必须有触发用例 ----
{
  const coverage = run([
    SET('ts-cover-prefix', { title: '任务：发布流程复核' }),
    SET('ts-cover-cluster-a', { title: '发布流程复核', memberCount: 2 }),
    SET('ts-cover-cluster-b', { title: '发布流程复核', memberCount: 1 }),
    SET('ts-cover-empty-title', { title: '' }),
    SET('ts-cover-empty', { title: '空集复核', memberCount: 0 }),
    SET('ts-cover-long', { title: '长'.repeat(61), summary: '结'.repeat(880) + ' {{placeholder}}' }),
    SET('ts-cover-raw', { title: '原话复核', summary: '结论已经稳定。 / 我想先确认范围，你能帮我看看吗？' }),
    SET('ts-cover-kw', { title: '标签复核', keywords: ['Git', 'git', '记忆', 'R31'] }),
    SET('ts-cover-arch', { title: '旧集', status: 'archived' }),
  ], [
    ROUTE('s-cover-arch', 'ts-cover-arch'),
    ROUTE('s-cover-missing', 'ts-cover-missing-target'),
    ROUTE('s-cover-cross', 'ts-cover-foreign'),
  ], { foreignTopicSetIds: ['ts-cover-foreign'] })

  const emitted = new Set(coverage.findings.map((finding) => finding.rule))
  const expected = new Set(DOCTOR_RULES.map((rule) => rule.code))
  for (const code of expected) assert.ok(emitted.has(code), '规则缺覆盖用例: ' + code)
  assert.equal(emitted.size, expected.size, '没有未登记的规则代码')
  ok('D7-11 规则覆盖闸门：14 条规则全部有触发用例，且没有未登记代码')
}

console.log('\n' + passed + ' checks passed')
