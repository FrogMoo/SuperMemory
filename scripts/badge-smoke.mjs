// 需求⑤「中枢徽标有时消失」独立回归：badge-cache 的纯决策面 + 宿主 sessionBadge
// 的三态读取。刻意不依赖 React / DOM / 构建产物（badge-cache.ts 无 react 导入），
// 也不并入 package.json 的 smoke 聚合入口，避免与并行分支的共享驱动冲突。
//
// 覆盖：
//  1. hub 正证据 > 8s 仍常显（旧 TTL 会闪空）
//  2. invalidate 只标脏、不清缓存（不闪空）
//  3. 读取失败保旧值；恢复后替换
//  4. none 到期主动重查 → none→hub 无需重挂载
//  5. 宿主 store 抛错/未就绪返回 unknown（绝不 none）
//  6. 普通会话仍是 none（不误标）
//  7. 行复用：两个 id 的缓存互不串
//  8. hub-set 同步覆盖
//  9. 冷会话 none 过期后升级
// 10. 标题操作不再触发徽标失效（源码级）
// 11. 有界重试：1s/2s/4s 后停止
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  BADGE_RETRY_MAX, NEGATIVE_BADGE_TTL_MS,
  applyBadgeRead, invalidateBadge, isDurableBadge, nextRetryDelay,
  peekBadgeEntry, resetBadgeCache, shouldRevalidate, subscribeBadge, takeBadgeDirty, writeBadgeEntry,
} from '../src/client/badge-cache.ts'

let passed = 0
const ok = (label) => { passed += 1; console.log('ok - ' + label) }
const hub = { kind: 'hub' }
const none = { kind: 'none' }
const branch = { kind: 'branch', topicSetId: 'ts-1', topicSetTitle: '话题集甲', status: 'live' }
const hubSet = { kind: 'hub-set', topicSetId: 'ts-1', topicSetTitle: '话题集甲' }

// ---- 1. 正证据不过期（hub>8s 常显） ----
{
  resetBadgeCache()
  const at = 1_000_000
  writeBadgeEntry('s-hub', { badge: hub, at })
  const later = at + NEGATIVE_BADGE_TTL_MS * 100 // 远超旧 8s TTL
  assert.equal(shouldRevalidate({ entry: peekBadgeEntry('s-hub'), dirty: false, now: later }), false,
    'hub 正证据在远超 8s 后仍然不需要重查（旧实现会闪空）')
  assert.equal(peekBadgeEntry('s-hub')?.badge.kind, 'hub', '缓存值仍然在')
  assert.equal(isDurableBadge(hub), true)
  assert.equal(isDurableBadge(branch), true)
  assert.equal(isDurableBadge(hubSet), true)
  assert.equal(isDurableBadge(none), false)
  assert.equal(isDurableBadge({ kind: 'unknown' }), false, 'unknown 不是正证据')
  ok('需求⑤-1 正证据（branch/hub/hub-set）持久：远超 8s 仍常显、不触发重查；none/unknown 不是正证据')
}

// ---- 2. invalidate 只标脏，不清缓存（不闪空） ----
{
  resetBadgeCache()
  writeBadgeEntry('s-hub', { badge: hub, at: Date.now() })
  let notified = 0
  const off = subscribeBadge(() => { notified += 1 })
  invalidateBadge('s-hub')
  // 关键：失效后缓存值仍在（旧实现 delete 会让行立刻 setBadge(undefined)）
  assert.deepEqual(peekBadgeEntry('s-hub')?.badge, hub, 'invalidate 之后旧徽标仍可渲染（SWR，不闪空）')
  assert.equal(takeBadgeDirty('s-hub'), true, 'invalidate 留下了脏标记，下一次会重查')
  assert.equal(takeBadgeDirty('s-hub'), false, '脏标记只消费一次')
  assert.equal(notified, 1, '挂载行被通知一次')
  // 定向失效不影响其它 id
  writeBadgeEntry('s-other', { badge: branch, at: Date.now() })
  invalidateBadge('s-hub')
  assert.equal(takeBadgeDirty('s-other'), false, '定向失效不波及别的会话')
  assert.equal(notified, 2)
  // 全局失效：所有已缓存 id 标脏
  invalidateBadge()
  assert.equal(takeBadgeDirty('s-hub'), true)
  assert.equal(takeBadgeDirty('s-other'), true)
  assert.equal(peekBadgeEntry('s-other')?.badge.kind, 'branch', '全局失效同样不清值')
  off()
  ok('需求⑤-2 失效=标脏+通知：缓存值保留（不闪空）、脏标记一次性、定向失效不波及其它 id')
}

// ---- 3. 读取失败保旧值；恢复后替换 ----
{
  resetBadgeCache()
  writeBadgeEntry('s-fail', { badge: hub, at: 1 })
  const before = peekBadgeEntry('s-fail')
  const rejected = applyBadgeRead(before, undefined, Date.now())
  assert.equal(rejected.failed, true, 'rejection 记为失败')
  assert.equal(rejected.entry, undefined, '失败不产生新条目（旧值保留在原缓存里）')
  const unknown = applyBadgeRead(before, { kind: 'unknown' }, Date.now())
  assert.equal(unknown.failed, true, '宿主 unknown 同样记为失败')
  assert.equal(unknown.entry, undefined, 'unknown 绝不当成 none 写进缓存')
  const recovered = applyBadgeRead(before, hub, Date.now())
  assert.equal(recovered.failed, false, '恢复后的真实答案被接受')
  assert.equal(recovered.entry?.badge.kind, 'hub')
  // 同值答案不刷新时间戳（避免把一个正证据的 at 反复往后推）
  const same = applyBadgeRead(before, hub, 9_999)
  assert.equal(same.entry?.at, before.at, '同值答案保留原观测时间')
  ok('需求⑤-3 读取失败（rejection/unknown）保旧值且不写缓存；恢复后替换；同值答案不刷新时间戳')
}

// ---- 4/9. none 到期主动重查；冷会话 none→hub ----
{
  resetBadgeCache()
  const at = 5_000
  writeBadgeEntry('s-cold', { badge: none, at })
  assert.equal(shouldRevalidate({ entry: peekBadgeEntry('s-cold'), dirty: false, now: at + 100 }), false,
    'TTL 内不重查')
  assert.equal(shouldRevalidate({ entry: peekBadgeEntry('s-cold'), dirty: false, now: at + NEGATIVE_BADGE_TTL_MS }), true,
    'TTL 到期必须重查（旧实现只在读取时判定，没有定时重查）')
  const upgraded = applyBadgeRead(peekBadgeEntry('s-cold'), hub, at + NEGATIVE_BADGE_TTL_MS + 1)
  assert.equal(upgraded.entry?.badge.kind, 'hub', 'none→hub 直接替换（backfill 后无需重挂载）')
  writeBadgeEntry('s-cold', upgraded.entry)
  assert.equal(shouldRevalidate({ entry: peekBadgeEntry('s-cold'), dirty: false, now: at + 1e9 }), false,
    '升级为 hub 后不再周期性重查')
  ok('需求⑤-4 none 为负证据带 TTL、到期主动重查；冷会话 none→hub 无需重挂载，升级后转为持久')
}

// ---- 5/6/7/8. 宿主 sessionBadge 三态 + 行复用 + hub-set ----
{
  const { SupermemoryPanelService } = await import('../src/panel.ts')
  // 最小 fake store：只提供 sessionBadge 需要的表
  const table = (rows = []) => {
    const map = new Map(rows)
    return {
      get: (key) => map.get(key),
      entries: () => map.entries(),
      has: (key) => map.has(key),
      put: async (key, value) => { map.set(key, value) },
      update: async (key, fn) => { const next = fn(map.get(key)); map.set(key, next); return next },
      delete: async (key) => { map.delete(key) },
      values: () => map.values(),
      keys: () => map.keys(),
      size: map.size,
    }
  }
  const member = (sessionId, kind, lastActiveAt = 1) => ({
    sessionId, kind, title: 'x', summary: '', status: 'live', modelOverridden: false, lastActiveAt,
  })
  const baseStore = (over = {}) => ({
    meta: table(), hubs: table(), topicsets: table(), dispatches: table(), ...over,
  })

  // 5) store 抛错 → unknown（绝不 none）
  {
    const throwing = baseStore({
      hubs: { get: () => { throw new Error('domain not ready') }, entries: () => new Map().entries() },
      topicsets: { entries: () => { throw new Error('hand-over') } },
    })
    const service = new SupermemoryPanelService(throwing)
    assert.deepEqual(service.sessionBadge('session-x'), { kind: 'unknown' },
      '读取抛错必须返回 unknown，不能伪装成 none')
  }
  // 5b) store 未就绪（undefined）
  {
    const service = new SupermemoryPanelService(undefined)
    assert.deepEqual(service.sessionBadge('session-x'), { kind: 'unknown' }, 'store 尚未就绪 → unknown')
  }
  // 6) 普通会话：读取成功且无记录 → none（不误标）
  {
    const service = new SupermemoryPanelService(baseStore())
    assert.deepEqual(service.sessionBadge('session-plain'), { kind: 'none' }, '普通会话仍是 none')
  }
  // 8) hub-set：根成员
  {
    const set = {
      workspaceKey: 'F:\\ws', title: '话题集甲', summary: '', keywords: [], status: 'active',
      members: [member('session-root', 'root')], createdAt: 1, updatedAt: 1, lastActiveAt: 1,
    }
    const service = new SupermemoryPanelService(baseStore({ topicsets: table([['ts-1', set]]) }))
    assert.deepEqual(service.sessionBadge('session-root'),
      { kind: 'hub-set', topicSetId: 'ts-1', topicSetTitle: '话题集甲' }, '根成员 = 话题集徽标')
    // 归档集不徽标
    const archived = new SupermemoryPanelService(baseStore({
      topicsets: table([['ts-1', { ...set, status: 'archived' }]]),
    }))
    assert.deepEqual(archived.sessionBadge('session-root'), { kind: 'none' }, '归档话题集不参与徽标')
  }
  // branch 正证据优先 + 共享分支语义
  {
    const set = {
      workspaceKey: 'F:\\ws', title: '甲', summary: '', keywords: [], status: 'active',
      members: [member('branch-abc', 'root')], createdAt: 1, updatedAt: 1, lastActiveAt: 1,
    }
    const service = new SupermemoryPanelService(baseStore({
      topicsets: table([['ts-1', set]]),
      hubs: table([['branch-abc', { sessionId: 'branch-abc' }]]),
    }))
    assert.equal(service.sessionBadge('branch-abc').kind, 'branch', 'branch 优先于 hub 记录')
  }
  // 7) 行复用：A/B 两个 id 的缓存互不串（缓存按 id）
  {
    resetBadgeCache()
    writeBadgeEntry('session-A', { badge: hub, at: 1 })
    writeBadgeEntry('session-B', { badge: branch, at: 1 })
    assert.equal(peekBadgeEntry('session-A')?.badge.kind, 'hub')
    assert.equal(peekBadgeEntry('session-B')?.badge.kind, 'branch', '行复用后取的是新 id 的缓存（渲染按 id 派生）')
  }
  ok('需求⑤-5 宿主三态：store 抛错/未就绪=unknown（绝不 none）、普通会话=none、hub-set/归档/branch 优先语义不变；缓存按 id 隔离')
}

// ---- 10. 标题操作不再触发徽标失效（源码级） ----
{
  const src = readFileSync('src/client/panel-page.tsx', 'utf8')
  // 实际函数名：saveTitle（改名）/ resetTitle / repairTitle
  const titleFns = ['saveTitle', 'resetTitle', 'repairTitle']
  for (const fn of titleFns) {
    const start = src.indexOf('const ' + fn + ' = async')
    assert.ok(start >= 0, '找到 ' + fn)
    // 取到下一个顶层 const 声明为止
    const next = src.indexOf('\n  const ', start + 10)
    const body = src.slice(start, next > 0 ? next : undefined)
    assert.ok(!body.includes('invalidateBadges'), fn + ' 不再触发徽标失效（标题与徽标无关）')
  }
  // 刷新与真实成员变更仍保留失效（但已是非清空语义）
  assert.ok(src.includes('api.invalidateBadges()'), '刷新/突变仍会请求重查（SWR 不闪空）')
  ok('需求⑤-6 标题改名/重置/修复不再触发徽标失效；刷新与真实成员变更保留失效（已改为标脏+重查）')
}

// ---- 11. 有界重试 ----
{
  assert.equal(nextRetryDelay(1), 1000, '第 1 次失败 1s 后重试')
  assert.equal(nextRetryDelay(2), 2000, '第 2 次 2s')
  assert.equal(nextRetryDelay(3), 4000, '第 3 次 4s')
  assert.equal(nextRetryDelay(BADGE_RETRY_MAX + 1), undefined, '达到上限后停止（不无限后台重试）')
  assert.equal(nextRetryDelay(BADGE_RETRY_MAX + 5), undefined, '超限同样停止')
  ok('需求⑤-7 失败重试有界：1s/2s/4s 后停止，不会无限后台重试')
}

console.log('\n' + passed + ' checks passed')
console.log('BADGE SMOKE OK')
