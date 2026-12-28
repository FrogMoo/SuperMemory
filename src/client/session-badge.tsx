/**
 * Sidebar session-row badge (GUI 问题③, R31 需求②): marks the sessions this
 * plugin knows about, so a hub session, the branches it dispatched to and a
 * topic-set hub stay distinguishable in the left sidebar.
 *
 * Seated in `sidebar.session.row.trailing`. The host gates that cell by
 * `!row.blank` only (upstream in dsh-client-ui-workspace's Rows component:
 * the trailing `rowResting` span wraps the time label, the slot render and the
 * pin mark, all inside `{!row.blank && …}`), so the badge stays visible while
 * the session runs and in approval states. It USED to sit in
 * `sidebar.session.row.leading`, whose gate is
 * `!row.archived && !row.blank && (showStatus ? <SessionStatusDots/> : renderSlot(...))`
 * with `showStatus = primary status is not idle` — a busy row kept its status
 * dot in that cell and the badge disappeared (the 「运行中隐藏」 report). The
 * trailing slot has no other registrant in the host bundle (verified in
 * app.asar). Known limitation, unchanged by the move: a blank row (no first
 * message) renders neither cell, so a brand-new empty hub session shows no
 * badge until it has a message.
 *
 * R19 需求③④ + R31 需求②: four kinds are projected by the host
 * `sessionBadge()` and rendered here —
 * - `branch` (a plugin-minted `branch-*`/`fork-*` session, or a fork member):
 *   the work branch badge. A fresh dispatch is recorded as `kind:'root'`, so
 *   the id prefix — not the member kind — decides this case;
 * - `hub-set` (a HOST session that is the set's root member, e.g. the session
 *   `createTopicSetSession` created): a 「话题集」 badge carrying the set name,
 *   so a topic-set hub is no longer mislabelled as a branch (the R18
 *   conflation) and is not left unmarked;
 * - `hub` (R31 需求②; R35 tightened): a session with a POSITIVE `hub_sessions`
 *   record — the same mark resolveRole trusts. The old `session-*` id-shape
 *   guess is gone (a stale/foreign session-* id must not claim 「中枢」);
 * - `none` (R31 需求②: a plugin branch that has not joined a set yet, an
 *   ordinary session, or an id the plugin cannot classify): renders nothing.
 * The badge is a projection of host membership and positive hub records; it
 * never fabricates one when the read fails.
 * @module supermemory/client/session-badge
 */
import { createElement as h, useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { PanelApi } from './panel-page.tsx'
import {
  NEGATIVE_BADGE_TTL_MS, applyBadgeRead, isDurableBadge, nextRetryDelay,
  peekBadgeEntry, shouldRevalidate, subscribeBadge, takeBadgeDirty, writeBadgeEntry,
} from './badge-cache.ts'
import { isPluginActive, subscribePluginActive } from './plugin-state.ts'
export { invalidateBadge } from './badge-cache.ts'

/** Props of the sidebar branch badge (shell-provided sessionId + locale t). */
export interface SupermemorySessionBadgeProps {
  /** The session this sidebar row shows (provided by the slot renderer). */
  sessionId: string
  /** Host panel API (remote namespace wrapper) built in apply(). */
  api: PanelApi
  /** Locale-bound translator injected by the shell slot owner. */
  t?: (key: string, params?: Record<string, string | number>) => string
}

const BADGE_CSS = [
  '.sm-sb-badge{display:inline-flex;align-items:center;gap:3px;flex:none;box-sizing:border-box;height:16px;padding:0 6px 0 4px;border-radius:99px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-secondary,#cfd3d6);font-size:10px;line-height:14px;opacity:.8;cursor:default;user-select:none;vertical-align:middle}',
  '.sm-sb-badge:hover{opacity:1}',
  '.sm-sb-badge[data-kind="hub-set"]{color:var(--dsw-alias-link,#7aaaff);border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 45%,transparent)}',
  // R31 需求②: 「中枢」用主题的 done/violet 色（亮 violet-600 / 暗 violet-400），
  // 与 hub-set 的 link 蓝明显区分，两种主题下都看得清。
  '.sm-sb-badge[data-kind="hub"]{color:var(--dsw-alias-state-done-primary,#8b5cf6);border-color:color-mix(in srgb,var(--dsw-alias-state-done-primary,#8b5cf6) 45%,transparent)}',
  '.sm-sb-badge svg{display:block;flex:none}',
].join('\n')

let cssInstalled = false
function installCss(): void {
  if (cssInstalled || typeof document === 'undefined') return
  cssInstalled = true
  const style = document.createElement('style')
  style.setAttribute('data-plugin', 'dsh-supermemory')
  style.textContent = BADGE_CSS
  document.head.append(style)
}



/**
 * Render the badge for one session row.
 *
 * 需求⑤ state machine (stale-while-revalidate):
 *   1. the module cache is the single source of truth: every render derives the
 *      badge from `peekBadgeEntry(sessionId)`, so a row REUSED for a different
 *      session can never show the previous id's badge;
 *   2. an effect re-reads only when `shouldRevalidate` says so (dirty / absent /
 *      stale `none`); a positive cached badge keeps rendering during the read;
 *   3. a failed (or `unknown`) read keeps the cache entry and arms ONE bounded
 *      retry timer; every timer is cleared on unmount, on a new re-read and on
 *      a sessionId change, so no timer or promise can leak or cross rows;
 *   4. a stale `none` arms a timer for its TTL expiry and then re-reads, so a
 *      backfilled `none→hub` upgrades WITHOUT remounting the row.
 * @returns the badge for a topic-set branch / topic-set hub / plugin hub,
 * null for an explicit `none`, an `unknown` with no earlier value, or a row
 * whose first read is still in flight (never a fabricated badge).
 */
export function SupermemorySessionBadge(props: SupermemorySessionBadgeProps): ReactElement | null {
  installCss()
  // Defensive: a slot owner that does not bind the dictionary still renders
  // (keys shown raw) instead of throwing, like new-session.tsx.
  const t = typeof props.t === 'function' ? props.t : (key: string): string => key
  const { api, sessionId } = props
  // The committed badge lives in the module cache; `tick` only asks React to
  // re-read it. This is what makes an invalidation unable to blank the row.
  const [, setTick] = useState(0)
  const bump = useCallback((): void => { setTick((value) => value + 1) }, [])
  // Consecutive failures of the CURRENT session's re-read chain (reset when the
  // row switches session ids, so a reused row never inherits a retry budget).
  const retryRef = useRef<{ sessionId: string; failures: number }>({ sessionId, failures: 0 })

  // Re-render when this row is invalidated (targeted or global) OR when the host
  // plugin toggles active/disabled. No badge state is cleared on invalidation.
  useEffect(() => {
    const offBadge = subscribeBadge((target?: string): void => {
      if (!target || target === sessionId) bump()
    })
    const offActive = subscribePluginActive((): void => { bump() })
    return () => { offBadge(); offActive() }
  }, [sessionId, bump])

  const active = isPluginActive()

  // Re-read / re-arm: runs on mount, on sessionId change, and on every bump.
  useEffect(() => {
    if (!active) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = (delay: number): void => {
      if (cancelled) return
      timer = setTimeout(() => { if (!cancelled) bump() }, Math.max(1, delay))
    }
    const state = retryRef.current.sessionId === sessionId
      ? retryRef.current
      : (retryRef.current = { sessionId, failures: 0 })

    const entry = peekBadgeEntry(sessionId)
    const dirty = takeBadgeDirty(sessionId)
    if (!shouldRevalidate({ entry, dirty, now: Date.now() })) {
      // Fresh positive evidence, or a fresh `none`: render from cache and arm
      // the negative-TTL re-check so none→hub upgrades without a remount.
      if (entry && !isDurableBadge(entry.badge)) {
        arm(entry.at + NEGATIVE_BADGE_TTL_MS - Date.now())
      }
      return () => { cancelled = true; if (timer !== undefined) clearTimeout(timer) }
    }

    const fail = (): void => {
      // No bump here: a bump would immediately re-read and, once the retry
      // budget is exhausted, loop forever. The armed timer is the only retry
      // path; with no timer the row simply keeps its last value until the next
      // invalidation (a panel refresh is the natural escape hatch).
      state.failures += 1
      const delay = nextRetryDelay(state.failures)
      if (delay !== undefined) arm(delay)
    }
    try {
      void api.sessionBadge(sessionId).then(
        (result) => {
          if (cancelled) return
          const outcome = applyBadgeRead(peekBadgeEntry(sessionId), result, Date.now())
          if (outcome.entry) {
            writeBadgeEntry(sessionId, outcome.entry)
            state.failures = 0
          } else {
            // `unknown` / rejection: keep the previous entry, retry bounded.
            fail()
            return
          }
          bump()
        },
        () => { if (!cancelled) fail() },
      )
    } catch {
      // A broken API surface must never take a sidebar row down.
      fail()
    }
    return () => { cancelled = true; if (timer !== undefined) clearTimeout(timer) }
  }, [active, api, sessionId, bump])

  // When the host plugin is disabled, hide the badge immediately even if the
  // shell has not yet unmounted the slot row.
  if (!active) return null

  // Derived during render: switching sessionId reads the NEW id's cache entry,
  // so a reused row cannot inherit the previous session's badge.
  const badge = peekBadgeEntry(sessionId)?.badge
  // 需求⑤: `unknown` == "could not read, keep the last value"; with no earlier
  // value there is nothing honest to show. `none` stays an explicit no-badge.
  if (!badge || badge.kind === 'none' || badge.kind === 'unknown') return null
  const isBranch = badge.kind === 'branch'
  const isHub = badge.kind === 'hub'
  // A press on the badge must not activate the session through the row own
  // click target; the host clock mark does the same.
  const stop = (event: { stopPropagation: () => void }): void => { event.stopPropagation() }
  const glyph = isBranch
    ? h('svg', {
        key: 'glyph', width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      },
        h('path', { key: 'a', d: 'M6 3v12' }),
        h('circle', { key: 'b', cx: 18, cy: 6, r: 3 }),
        h('circle', { key: 'c', cx: 6, cy: 18, r: 3 }),
        h('path', { key: 'd', d: 'M18 9a9 9 0 0 1-9 9' }),
      )
    : isHub
      // R31 需求②: 「中枢」——辐射状小图标（中心点 + 向外射线），与分支的
      // 「一线两圆」和话题集的「储物袋」形状明确区分。
      ? h('svg', {
          key: 'glyph', width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': true, focusable: false,
        },
          h('circle', { key: 'a', cx: 12, cy: 12, r: 2.4 }),
          h('path', { key: 'b', d: 'M12 3.2v2.6' }),
          h('path', { key: 'c', d: 'M12 18.2v2.6' }),
          h('path', { key: 'd', d: 'M3.2 12h2.6' }),
          h('path', { key: 'e', d: 'M18.2 12h2.6' }),
          h('path', { key: 'f', d: 'M5.8 5.8l1.9 1.9' }),
          h('path', { key: 'g', d: 'M16.3 16.3l1.9 1.9' }),
          h('path', { key: 'h', d: 'M18.2 5.8l-1.9 1.9' }),
          h('path', { key: 'i', d: 'M7.7 16.3l-1.9 1.9' }),
        )
      : h('svg', {
          key: 'glyph', width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': true, focusable: false,
        },
          h('path', { key: 'a', d: 'M4 7a8 5 0 1 0 16 0 8 5 0 1 0-16 0' }),
          h('path', { key: 'b', d: 'M4 7v6a8 5 0 0 0 16 0V7' }),
        )
  return h('span', {
    key: 'badge',
    className: 'sm-sb-badge',
    'data-kind': badge.kind,
    title: isBranch
      ? t('badge.tip', { title: badge.topicSetTitle })
      : isHub
        ? t('badge.hub.tip')
        : t('badge.hubSet.tip', { title: badge.topicSetTitle }),
    onClick: stop,
  },
    glyph,
    h('span', { key: 'text' }, isBranch ? t('badge.branch') : isHub ? t('badge.hub') : t('badge.hubSet')),
  )
}
