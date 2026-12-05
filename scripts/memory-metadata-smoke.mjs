// M1 元数据质量回归（标题 / 标签 / 版本判定 / 原子拆分）：纯函数级，不需要构建产物。
//
// 覆盖（对应方案 Q01–Q05 的生成/标签/版本部分）：
//  1. deriveTitle：Markdown 标题/引用/有序列表剥离、先取首行、句界、v1.2.3 不被切坏、
//     Unicode 码点截断（不切开代理对）、空输入 fallback 一致；
//  2. normalizeTags：Git/git 大小写去重保留首个写法、码点截断、逗号串输入、上限；
//  3. mergeTags：显式优先 + 有界补位（≤3）、不硬凑数量、过滤轮次/dispatch/group 标识、
//     显式标签永不被过滤、互为子串不重复收录；
//  4. keywordsOf：中文长短语不被「4 字一刀切」、功能字切段、跨句碎片消失、拉丁词保留；
//  5. contentChanged/版本：标题纯大小写/尾空格不正式升版（两个判定口径一致）；
//  6. split 原子条目标签：缺 tags 时优先该原子正文关键词，而不是整组调用方标签；
//  7. 短事实 title===text 的冗余判定辅助。
//
// 运行：node scripts/memory-metadata-smoke.mjs
//      （memory-split 链路会加载 TS 参数属性，故脚本自行以 transform 模式重启）
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

if (!process.execArgv.includes('--experimental-transform-types')) {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', process.argv[1], ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(child.status ?? 1)
}
// Dynamic imports: the transform-only URLs below must NOT be resolved before the
// respawn above has installed --experimental-transform-types (static imports are
// hoisted, so they would run first and fail under plain node).
const {
  clipCodepoints, collapseWhitespace, firstClause, firstTitleLine,
  isNoiseTag, isQualityAutoTag, isTitleRedundant, stripLineMarkers,
  titleFormatKey, titleSignalWeight, truncateCodepoints,
} = await import('../src/metadata-quality.ts')
const {
  TITLE_MAX, deriveTitle, mergeTags, normalizeTags, tagsOfBody, titleSignalWeight: retrievalWeight,
} = await import('../src/retrieval.ts')
const { keywordsOf } = await import('../src/extract.ts')
const { memoryContentUnchanged, updateMemoryVersioned } = await import('../src/memory-versions.ts')
const { normalizeSplitResult } = await import('../src/memory-split.ts')

let passed = 0
const ok = (label) => { passed += 1; console.log('ok - ' + label) }

// ---- 1. deriveTitle：Markdown / 编号 / 换行 / 句界 ----
{
  // 先取首行：旧实现先压空白，换行句界消失，首行会被后续内容稀释。
  assert.equal(deriveTitle('# 结论：发布前先跑 pnpm build\n第二行不该出现'), '结论：发布前先跑 pnpm build')
  assert.equal(deriveTitle('> 引用里的结论'), '引用里的结论', 'blockquote 标记被剥离')
  assert.equal(deriveTitle('- 列表项结论'), '列表项结论', '无序列表标记被剥离')
  assert.equal(deriveTitle('1. 编号结论'), '编号结论', '有序列表编号被剥离')
  assert.equal(deriveTitle('2) 另一种编号'), '另一种编号')
  assert.equal(deriveTitle('### 三级标题'), '三级标题', '1..6 级标题都能剥')
  // 首行是空的 Markdown 标题行时继续找下一行
  assert.equal(deriveTitle('\n\n## \n真正的首行'), '真正的首行')
  // 句界：中文标点直接切
  assert.equal(deriveTitle('先装依赖。再打包'), '先装依赖')
  assert.equal(deriveTitle('先装依赖；再打包'), '先装依赖')
  assert.equal(deriveTitle('先装依赖！再打包'), '先装依赖')
  // ASCII 句点后面没有空白时不当句界（版本号/文件名/域名不被切坏）
  assert.equal(deriveTitle('v1.2.3 发布说明'), 'v1.2.3 发布说明')
  assert.equal(deriveTitle('package.json 的 scripts 段'), 'package.json 的 scripts 段')
  assert.equal(deriveTitle('先装依赖. 再打包'), '先装依赖', 'ASCII 句点 + 空格 = 句界')
  // 空输入 → fallback（与正文同一套裁剪）
  assert.equal(deriveTitle('', '兜底标题'), '兜底标题')
  assert.equal(deriveTitle('   ', '兜底标题'), '兜底标题')
  assert.equal(deriveTitle('', ''), '')
  ok('M1-1 deriveTitle：先取首行 → 剥 Markdown/编号 → 句界（中文直切、ASCII 需空白）→ fallback 一致')
}

// ---- 2. Unicode 码点裁剪（不切开代理对） ----
{
  const emoji = '😀'.repeat(30) // 30 个代理对
  const clipped = clipCodepoints(emoji, 10)
  assert.equal(Array.from(clipped).length, 10, '按码点裁剪：10 个码点')
  assert.ok(clipped.endsWith('…'), '超长以省略号收尾')
  assert.equal(Array.from(clipped).filter((c) => c === '😀').length, 9, '保留 9 个完整 emoji，不留孤立半区')
  // 旧实现用 String.slice(0, max-1)：会把最后一个 emoji 切成孤立代理项
  const naive = emoji.slice(0, 9) + '…'
  assert.notEqual(Array.from(naive).length, 10, '对照：slice 版本确实会被切成半个代理对')
  assert.equal(clipCodepoints('短标题', 10), '短标题', '不超长原样返回')
  assert.equal(clipCodepoints('abcdef', 1), '…', 'max=1 只留省略号（无法同时容纳内容与省略号）')
  assert.equal(truncateCodepoints('😀😀😀', 2), '😀😀', 'truncate 不追加省略号')
  const long = deriveTitle('标'.repeat(TITLE_MAX + 20))
  assert.equal(Array.from(long).length, TITLE_MAX, 'deriveTitle 按 TITLE_MAX 码点裁剪')
  assert.ok(long.endsWith('…'))
  // 辅助函数本身
  assert.equal(collapseWhitespace('  a\n\tb　c  '), 'a b c', '全角空格也压缩')
  assert.equal(stripLineMarkers('> 1. 引用+编号'), '引用+编号')
  assert.equal(firstTitleLine('\n  \n第一行\n第二行'), '第一行')
  assert.equal(firstClause('v1.2.3 发布'), 'v1.2.3 发布')
  assert.equal(titleFormatKey('  Build  '), 'build')
  ok('M1-2 Unicode 码点安全：标题/标签裁剪不切开代理对，省略号路径与 fallback 共用同一规则')
}

// ---- 3. normalizeTags：大小写去重保留首个写法、码点截断、输入形态 ----
{
  assert.deepEqual(normalizeTags(['Git', 'git', 'GIT']), ['Git'], '大小写去重，保留首个写法')
  assert.deepEqual(normalizeTags(['build', 'Build', 'test']), ['build', 'test'])
  assert.deepEqual(normalizeTags('#tag, 另一个，third'), ['tag', '另一个', 'third'], '逗号/中文逗号/顿号串输入')
  assert.deepEqual(normalizeTags(undefined), [])
  assert.deepEqual(normalizeTags(['', '  ', '#']), [], '空标签被丢弃')
  assert.deepEqual(normalizeTags(['  spaced  tag ']), ['spaced tag'], '空白压缩后成一条')
  const longTag = '标'.repeat(40)
  const normalized = normalizeTags([longTag])[0]
  assert.equal(Array.from(normalized).length, 24, '按码点截到 TAG_LENGTH_MAX=24')
  assert.ok(!normalized.endsWith('…'), '标签截断不追加省略号')
  const many = normalizeTags(Array.from({ length: 30 }, (_, i) => 'tag' + i))
  assert.equal(many.length, 12, '上限 TAG_MAX=12')
  ok('M1-3 normalizeTags：大小写不敏感去重（保留首个写法）+ 码点截断 + 多形态输入 + 上限')
}

// ---- 4. mergeTags：显式优先 + 有界补位 + 噪声过滤 ----
{
  // 显式标签永不被过滤（即使是 1 个字符）
  assert.deepEqual(mergeTags(['a', 'b'], []), ['a', 'b'], '显式标签原样保留（不做质量过滤）')
  // 显式 + 有界补位：最多补 3 条
  const filled = mergeTags(['部署'], ['构建命令', 'pnpm', 'build', '端口', '打包', '脚本'])
  assert.equal(filled[0], '部署', '显式标签排在第一位')
  assert.ok(filled.length <= 4, '显式 1 条最多补 3 条，不硬凑到 3–8 个')
  assert.ok(filled.length >= 2, '正文有高质量关键词时确实补位')
  // 无论文关键词时不硬凑
  assert.deepEqual(mergeTags(['部署'], []), ['部署'], '没有可补位关键词就保持 1 条')
  // 噪声标识被过滤
  const noisy = mergeTags([], ['R30', 'dsp-mx1234', 'branch-abcd', 'grp-mx1', 'v1.2.3', '第3轮'])
  assert.deepEqual(noisy, [], '轮次/dispatch/branch/group/版本/轮次标识都进不了标签')
  assert.equal(isNoiseTag('R30'), true)
  assert.equal(isNoiseTag('R30-B'), true)
  assert.equal(isNoiseTag('dsp-mxalx6in'), true)
  assert.equal(isNoiseTag('branch-mws1xm3l'), true)
  assert.equal(isNoiseTag('grp-mxalx67x'), true)
  assert.equal(isNoiseTag('v1.2.3'), true)
  assert.equal(isNoiseTag('R3000 端口'), false, '整条匹配，不做子串误伤')
  assert.equal(isNoiseTag('git'), false)
  // 质量门槛：单字符/纯数字/纯符号不进自动补位
  assert.equal(isQualityAutoTag('x'), false)
  assert.equal(isQualityAutoTag('404'), false)
  assert.equal(isQualityAutoTag('---'), false)
  assert.equal(isQualityAutoTag('构建命令'), true)
  // 互为子串不重复收录
  const nested = mergeTags(['构建命令'], ['构建', 'pnpm'])
  assert.ok(!nested.includes('构建'), '「构建」被「构建命令」吸收')
  assert.ok(nested.includes('pnpm'))
  // 无显式标签时正文关键词即索引（上限 8）
  const autoOnly = mergeTags([], ['部署', '回滚', '灰度', '监控', '备份', '扩容', '限流', '熔断', '审计', '追踪'])
  assert.deepEqual(autoOnly.length, 8, '无显式标签时正文关键词最多 8 条')
  ok('M1-4 mergeTags：显式优先、有界补位（≤3）、不硬凑、过滤轮次/dispatch/group 标识、子串去重')
}

// ---- 5. keywordsOf：中文语义边界 + 长短语不再一刀切 4 字 ----
{
  // 旧实现会切成「记忆版本」（前 4 字）；现在 6 字段整段保留
  const phrase = keywordsOf('记忆版本控制是本次改造的核心')
  assert.ok(phrase.includes('记忆版本控制'), '长短语整段保留，不再 4 字一刀切: ' + phrase.join(','))
  assert.ok(!phrase.includes('记忆版本'), '不再产出「前 4 字」碎片')
  // 功能字仍切段
  const segmented = keywordsOf('本任务是并行组的一员')
  assert.ok(segmented.includes('本任务'))
  for (const fragment of ['本任', '务是', '是并', '的一', '行组']) {
    assert.ok(!segmented.includes(fragment), '不产出跨功能字碎片: ' + fragment)
  }
  // 跨句碎片：标点必须断开，不能把两句粘成一段
  const crossSentence = keywordsOf('构建命令是 pnpm build，先装依赖再打包。端口是 62590')
  assert.ok(crossSentence.includes('构建命令'))
  assert.ok(crossSentence.includes('先装依赖') || crossSentence.includes('先装依赖再打包'),
    '标点后的段不被前句吞掉: ' + crossSentence.join(','))
  assert.ok(!crossSentence.some((word) => word.length > 8), '没有超长整句标签')
  // 拉丁词保留且小写
  assert.ok(crossSentence.includes('pnpm') && crossSentence.includes('build'))
  // 轮次/派发标识不进入关键词
  const withNoise = keywordsOf('R30 派发到 dsp-abc123，branch-xyz 已就绪')
  assert.ok(!withNoise.some((word) => /^(?:r30|dsp-|branch-)/i.test(word)), '噪声标识被过滤: ' + withNoise.join(','))
  // 总数上限
  assert.ok(keywordsOf('标'.repeat(400)).length <= 24)
  // tagsOfBody：短事实不补位（正文自身即索引）
  assert.deepEqual(tagsOfBody('新记忆'), [], '短正文（<16 码点）不产生复述型标签')
  assert.deepEqual(tagsOfBody('改过的记忆'), [])
  const longBody = tagsOfBody('构建命令是 pnpm build，先装依赖再打包，发布前必须通过全部检查')
  assert.ok(longBody.length > 0, '足够长的正文仍然产出索引标签')
  // 集成：话题集标题+梗概不是「短事实正文」，必须保留索引（否则新建话题集无标签）。
  assert.deepEqual(tagsOfBody('发布流程 把发布拆成可执行步骤'), [], '记忆正文仍走短事实守卫')
  assert.ok(tagsOfBody('发布流程 把发布拆成可执行步骤', { shortFactGuard: false }).length > 0,
    '话题集文本跳过短事实守卫（新建话题集不空索引）')
  ok('M1-5 keywordsOf：语义边界切段、长短语整段保留、跨句碎片消失、噪声标识过滤、短事实不补位')
}

// ---- 6. 版本判定：纯格式标题变化不正式升版 ----
{
  const table = (seed = []) => {
    const map = new Map(seed)
    return {
      get: (key) => map.get(key),
      entries: () => map.entries(),
      put: async (key, value) => { map.set(key, value) },
      update: async (key, fn) => { const next = fn(map.get(key)); map.set(key, next) },
      size: () => map.size,
    }
  }
  const memory = {
    workspaceKey: 'ws', title: '构建命令', text: '构建命令是 pnpm build',
    keywords: ['构建', 'pnpm'], status: 'active', version: 1, createdAt: 1, updatedAt: 1,
  }
  const store = { memories: table([['mem-1', { ...memory }]]), memoryVersions: table() }
  // 两个判定口径一致
  assert.equal(memoryContentUnchanged(memory, { title: '构建命令  ' }), true, '标题尾空格 = 未变')
  assert.equal(memoryContentUnchanged(memory, { title: '构建命令 ' }), true)
  assert.equal(memoryContentUnchanged(memory, { title: 'BUILD 命令' }), false, '真实文字变化仍算变')
  const sameCase = await updateMemoryVersioned(store, 'ws', 'mem-1', { title: '构建命令 ' }, 2)
  assert.equal(sameCase.status, 'unchanged', '标题只多尾空格不升版')
  assert.equal(store.memories.get('mem-1').version, 1, '版本号未增加')
  const sameCase2 = await updateMemoryVersioned(store, 'ws', 'mem-1', { title: '构建命令' }, 3)
  assert.equal(sameCase2.status, 'unchanged', '标题大小写/空白归一后相同 → unchanged')
  const changed = await updateMemoryVersioned(store, 'ws', 'mem-1', { title: '发布命令' }, 4)
  assert.equal(changed.status, 'updated', '真实标题变化仍然升版')
  assert.equal(store.memories.get('mem-1').version, 2)
  // 正文纯空白变化也不升版（同一套空白折叠）
  const textWs = await updateMemoryVersioned(store, 'ws', 'mem-1', { text: '构建命令是 pnpm  build' }, 5)
  assert.equal(textWs.status, 'unchanged', '正文多一个空格不升版')
  ok('M1-6 版本判定：标题/正文的纯格式变化（大小写、尾空格、重复空白）不产生正式版本，两个判定口径一致')
}

// ---- 7. split 原子条目标签：优先该条正文关键词 ----
{
  const callerTags = ['话题集甲', '记忆版本', '协同']
  // 原子正文能给出 ≥2 条高质量关键词 → 用正文的，不继承整组调用方标签
  const split = normalizeSplitResult(
    [{ title: '构建', text: '构建命令是 pnpm build，先装依赖再打包' }],
    { title: 't', tags: callerTags },
  )
  assert.ok(split && split.length === 1)
  assert.ok(!split[0].tags.includes('话题集甲'),
    '缺 tags 的原子条目不再无条件继承整组调用方标签: ' + split[0].tags.join(','))
  assert.ok(split[0].tags.includes('pnpm') || split[0].tags.includes('构建命令'),
    '改用该原子正文的关键词: ' + split[0].tags.join(','))
  // 原子正文给不出足够关键词（短事实）→ 沿用调用方标签（保持既有语义）
  const tiny = normalizeSplitResult(
    [{ title: '端口', text: '端口是 62590' }],
    { title: 't', tags: ['部署'] },
  )
  assert.deepEqual(tiny[0].tags, ['部署'], '短原子条目仍可沿用调用方标签')
  // 模型自己给了标签 → 原样保留
  const explicit = normalizeSplitResult(
    [{ title: 'x', text: '构建命令是 pnpm build，先装依赖', tags: ['构建', 'pnpm'] }],
    { title: 't', tags: callerTags },
  )
  assert.deepEqual(explicit[0].tags, ['构建', 'pnpm'], '模型显式标签优先于一切兜底')
  ok('M1-7 split 原子标签：缺 tags 时优先该原子正文关键词（≥2 条），短事实才回退调用方标签，显式标签不变')
}

// ---- 8. 短事实 title===text 冗余判定（供 recall 侧接线） ----
{
  assert.equal(isTitleRedundant('端口 62590', '端口 62590'), true, '标题===正文 → 冗余')
  assert.equal(titleSignalWeight('端口 62590', '端口 62590'), 0, '冗余时标题权重为 0')
  assert.equal(isTitleRedundant('构建命令', '构建命令是 pnpm build'), false, '标题只是正文前缀且余下很长 → 不冗余')
  assert.equal(isTitleRedundant('端口', '端口 62590'), true, '正文几乎是标题的短复述 → 冗余')
  assert.equal(isTitleRedundant('', '端口 62590'), false, '空标题不参与')
  assert.equal(titleSignalWeight('构建命令', '构建命令是 pnpm build'), 1)
  // retrieval 侧再导出的同一入口
  assert.equal(retrievalWeight('端口 62590', '端口 62590'), 0, 'retrieval.ts 再导出同一判定')
  ok('M1-8 短事实标题加权辅助：title===text 时权重 0，纯函数可被 recall 侧直接接线')
}

console.log('\n' + passed + ' checks passed')
console.log('MEMORY METADATA SMOKE OK')
