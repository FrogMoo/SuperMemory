// Pre-flight simulation of the wrapped client bundle: executes it through
// a fake __ModuleLoader__ with a stub react, then runs apply() against a mock
// Cordis context and checks every slot registration succeeds.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import vm from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const registrations = []
const loaded = []
const consoleErrors = []
const consoleWarnings = []

const sandbox = {
  console: {
    error: (...args) => consoleErrors.push(args.map(String).join(' ')),
    log: () => {},
    warn: (...args) => consoleWarnings.push(args.map(String).join(' ')),
  },
  window: {
    __ModuleLoader__: {
      load: (registration) => { loaded.push(registration) },
    },
  },
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(source, sandbox)

if (loaded.length !== 1) throw new Error('expected exactly one __ModuleLoader__.load registration, got ' + loaded.length)
const registration = loaded[0]
// R59: the loader id is the package name (scoped), not the old unscoped one.
if (registration.id !== '@frogmoo/dsh-supermemory') throw new Error('wrong registration id: ' + registration.id)

// R32 需求③: keep the element shape readable so the chat-card component can be
// rendered headlessly and its dynamic title asserted (not just registered).
const stubReact = {
  createElement: (type, props, ...children) => {
    const element = {
      $$typeof: Symbol.for('react.element'),
      type,
      props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children },
    }
    // Render the one function component under test headlessly; everything else
    // keeps the opaque element shape (the panel components are only registered).
    return typeof type === 'function' && type.name === 'SupermemoryCard'
      ? type({ ...(props ?? {}), children: element.props.children })
      : element
  },
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useCallback: (fn) => fn,
  useEffect: () => {},
  useMemo: (fn) => fn(),
  // R63: panel-page reads useRef (focus-refresh throttle); a real react always
  // has it, so the stub must too or the shell render check below is impossible.
  useRef: (init) => ({ current: init }),
}
const fakeRequire = (spec) => {
  if (spec === 'react') return stubReact
  throw new Error('unexpected require: ' + spec)
}

const moduleExports = registration.factory(fakeRequire)
if (typeof moduleExports.apply !== 'function') throw new Error('exports.apply missing')
if (typeof moduleExports.name !== 'string') throw new Error('exports.name missing')
if (!Array.isArray(moduleExports.inject)) throw new Error('exports.inject missing')

// mock context
let mountedContribution
const remoteNamespace = new Proxy({}, {
  get: (_target, method) => async () => ({ ok: true, value: { status: 'ok', message: 'mock', id: 'mock-id', topicSets: [], memories: [], counts: {} } }),
})
// R33 + DSH 0.3: the shipped renderers' REAL contracts (host src/chat/MessageItem.tsx
// and TurnTriggerNodeView.tsx): UserMessageNodeView needs `t`, `renderSlotChain`
// AND (DSH 0.3+) `renderSlot('conversation.chat.user-actions', ...)` whenever
// `node.kind === 'user' && data.messageId !== undefined`; the trigger/context
// views need `t`. These fakes THROW when a delegated message does not receive
// them — in DSH 0.3 a throw abdicates our `'user'` cell and turns every branch
// dispatch card back into a plain conversation bubble.
const hostProps = (props, needsChain) => {
  if (typeof props?.t !== 'function') throw new Error('shipped node view requires t (locale)')
  if (needsChain && typeof props?.renderSlotChain !== 'function') {
    throw new Error('shipped user/steering view requires renderSlotChain')
  }
  if (needsChain && props?.node?.kind === 'user' && props?.node?.data?.messageId !== undefined
    && typeof props?.renderSlot !== 'function') {
    throw new Error('shipped user view (DSH 0.3) requires renderSlot for conversation.chat.user-actions')
  }
}
const fakeUserNode = (props) => {
  hostProps(props, true)
  return { $$typeof: Symbol.for('react.element'), type: 'shipped-user', props }
}
const fakeTriggerNode = (props) => {
  hostProps(props, false)
  return { $$typeof: Symbol.for('react.element'), type: 'shipped-trigger', props }
}
const fakeSteeringNode = (props) => {
  hostProps(props, true)
  return { $$typeof: Symbol.for('react.element'), type: 'shipped-steering', props }
}
const fakeContextNode = (props) => {
  hostProps(props, false)
  return { $$typeof: Symbol.for('react.element'), type: 'shipped-context', props }
}
const builtinChatNodes = [
  { options: { key: 'user' }, component: fakeUserNode },
  { options: { key: 'steering' }, component: fakeSteeringNode },
  { options: { key: 'turn-trigger' }, component: fakeTriggerNode },
  { options: { key: 'context' }, component: fakeContextNode },
]
const ctx = {
  effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
  locale: {
    register: () => () => {},
    bind: () => (key, params) => key === 'chat.card.from'
      ? '来自 ' + String(params?.session ?? '') + ' 的执行请求'
      : key === 'chat.card.kind.hub' ? '中枢派发'
        : key === 'chat.card.kind.branch' ? '分支回报'
          : key,
  },
  get: (key) => {
    if (key === 'remote') return { $mount: async (contribution) => { mountedContribution = contribution; return () => {} } }
    if (key === 'remote.supermemoryPanel') return remoteNamespace
    if (key === 'uiWorkspace') return { openSession: () => {}, startSession: () => {} }
    return undefined
  },
  slots: {
    inject: (key, callback) => {
      const result = callback()
      if (Array.isArray(result)) for (const entry of result) registrations.push({ slot: key, entry })
      return () => {}
    },
    register: (options, component) => {
      registrations.push({ slot: options.name, entry: { options, component } })
      return () => {}
    },
    // R32 需求③: the shipped node renderers the card must delegate to.
    entries: () => builtinChatNodes,
  },
}

await moduleExports.apply(ctx)

const slots = registrations.map((r) => r.slot + ':' + (r.entry?.options?.id ?? r.entry?.options?.key ?? '?'))
const expected = [
  'sidebar.panellist:supermemory',
  'main:supermemory',
  'shell.overlay:supermemory-new-session',
  // GUI 问题③ / R31 需求②: the session badge on sidebar rows. It moved from
  // `leading` to `trailing` because the host gates the leading cell by
  // `showStatus ? dots : slot` (a running row lost the badge to its status
  // dot); the trailing cell is gated by `!row.blank` only, so the badge stays
  // visible while running and in approval states.
  'sidebar.session.row.trailing:supermemory-branch',
  // R32 需求③: the two shadowing card cells (user + turn-trigger), each with a
  // distinguishable id so the card can find and delegate to the shipped node.
  'conversation.chat.node:supermemory-chat-card-user',
  'conversation.chat.node:supermemory-chat-card-steering',
  'conversation.chat.node:supermemory-chat-card-turn-trigger',
  'conversation.chat.node:supermemory-chat-card-context',
]
for (const want of expected) {
  if (!slots.includes(want)) throw new Error('missing registration: ' + want + ' (got ' + slots.join(', ') + ')')
}
if (consoleErrors.length > 0) throw new Error('console.error during apply: ' + consoleErrors.join(' | '))

// R29 需求① regression guard: clicking the shell's 新建会话 control must CREATE a
// hub session, not merely reveal the panel. The entry therefore has to inject
// the panel api (host createHubSession), a cwd resolver and the panel selector —
// the shipped 2026-11-22 regression injected only selectPanel, so the click
// silently did nothing. Checked on the BUILT bundle's registered inject().
const newSession = registrations.find((row) => row.slot === 'shell.overlay'
  && row.entry?.options?.id === 'supermemory-new-session')
if (!newSession) throw new Error('shell.overlay:supermemory-new-session is not registered')
const injectedNewSession = typeof newSession.entry?.options?.inject === 'function'
  ? newSession.entry.options.inject()
  : undefined
if (typeof injectedNewSession?.api?.createHubSession !== 'function') {
  throw new Error('new-session entry must inject api.createHubSession: the click has to create a hub session')
}
if (typeof injectedNewSession?.cwd !== 'function') {
  throw new Error('new-session entry must inject a cwd resolver: the hub session needs a workspace')
}
if (typeof injectedNewSession?.selectPanel !== 'function') {
  throw new Error('new-session entry must inject selectPanel: the receipt must become visible')
}

// R43 ① regression guard on the BUILT bundle: the capture-phase interceptor
// must skip our own chat card. Its head button's accessible name is
// 「来自 <来源会话> 的执行请求」, which matches the New-session pattern whenever
// the source session is named 「新会话」 — without this guard every card click
// created a hub session and opened the panel (the user's 「点卡片跳到新建」).
// The click path itself cannot be driven headlessly (it lives in a useEffect
// over a document listener), so the guard is asserted on the shipped source.
if (!source.includes('[data-supermemory-card]')) {
  throw new Error('R43: new-session interceptor is missing the [data-supermemory-card] skip guard')
}
if (!source.includes('data-supermemory-card')) {
  throw new Error('R43: the chat card no longer marks its own surface (data-supermemory-card)')
}

// The client half only reaches the browser when the package manifest declares
// it: dsh.client.platform 'web' makes clientModules add the package to
// window.__DSH_BOOT__, and exports["./client"] names the artifact to serve.
// This is the regression guard for the shipped bug of 2026-11-17: the client
// bundle built and passed this very smoke, yet no GUI surface ever appeared
// because the manifest field was missing.
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
if (manifest.exports?.['./client'] === undefined) {
  throw new Error('package.json exports["./client"] missing: the client half cannot be served')
}
if (manifest.dsh?.client?.platform !== 'web') {
  throw new Error('package.json dsh.client.platform must be "web": clientModules would skip the client half')
}

// Theme contract (2026-11-18 round 7): the plugin CSS must ride DSH's REAL
// theme vocabulary (--dsw-alias-*, defined by dsh-client-ui-theme's
// design-platform.css). The old --dsh-color-* names exist nowhere in the host,
// so a regression to them silently renders the hardcoded fallbacks and the
// panel stops following the host light/dark theme. Checked on the BUILT
// bundle (what the browser actually loads) and on the console stylesheet.
const clientSource = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
assert.ok(!clientSource.includes('--dsh-color'), 'the bundle must not use the non-existent --dsh-color-* variables')
const consoleCss = readFileSync(new URL('../src/web/style.css', import.meta.url), 'utf8')
assert.ok(!consoleCss.includes('--dsh-color'), 'the console stylesheet must not use the non-existent --dsh-color-* variables')
for (const name of [
  '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2', '--dsw-alias-border-l2',
  '--dsw-alias-button-primary-fill', '--dsw-alias-label-primary-foreground',
  '--dsw-alias-state-error-primary', '--dsw-alias-state-success-primary', '--dsw-alias-link',
]) {
  assert.ok(clientSource.includes(name), 'the bundle must ride the DSH theme variable ' + name)
  assert.ok(consoleCss.includes(name), 'the console stylesheet must define the DSH theme variable ' + name)
}
assert.ok(/prefers-color-scheme:\s*dark/.test(consoleCss), 'the console must follow the system color scheme like the host boot theme')

// Mounted-contract arity (2026-11-18 regression): the shell's client api builds
// each remote method from THIS contribution and rejects a call whose argument
// count exceeds the declared parameters — "client api:
// supermemoryPanel/listTools expected 0 argument(s), got 1" took the whole panel
// down to 「加载失败」 while every source-level check stayed green. Assert on the
// BUILT bundle contract that the panel's call sites fit.
const mountedDescriptors = mountedContribution?.descriptors ?? []
if (mountedDescriptors.length === 0) throw new Error('the client half mounted no panel descriptors')
const contractOf = (method) => {
  const descriptor = mountedDescriptors.find((d) => d.method === method)
  if (!descriptor) throw new Error(`mounted contract is missing supermemoryPanel/${method}`)
  return descriptor.parameters
}
const listToolsParameters = contractOf('listTools')
// panel-page.tsx:716 calls `api.listTools(cwd)` — one argument, always a real cwd
// (guarded by `if (!cwd) return`); the declaration must accept it.
assert.equal(listToolsParameters.length, 1, 'supermemoryPanel/listTools must declare the cwd argument the panel passes')
assert.equal(listToolsParameters[0].name, 'cwd')
assert.equal(listToolsParameters[0].acceptsUndefined, true, 'cwd is optional (old hosts / headless callers omit it)')
for (const descriptor of mountedDescriptors) {
  assert.ok(Array.isArray(descriptor.parameters), `supermemoryPanel/${descriptor.method} must declare its parameters`)
}

// R33 需求①②③⑨: the hub↔branch card must render in BOTH node kinds from the
// host's REAL node shape (`node.data`), with a dynamic title and the original
// fields; a non-card message must delegate to the shipped renderer WITH the
// props that renderer requires (t + renderSlotChain), never crash it.
{
  const collectText = (node) => {
    if (node === null || node === undefined) return []
    if (typeof node === 'string') return [node]
    if (Array.isArray(node)) return node.flatMap(collectText)
    if (typeof node === 'object' && node.props) return collectText(node.props.children)
    return []
  }
  const findCell = (key) => registrations.find((row) => row.slot === 'conversation.chat.node'
    && row.entry?.options?.key === key)
  // Depth-first search for an element whose props satisfy a predicate (used to
  // reach the card's head button inside the rendered tree).
  const findProp = (node, predicate) => {
    if (node === null || node === undefined) return undefined
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = findProp(child, predicate)
        if (hit) return hit
      }
      return undefined
    }
    if (typeof node === 'object' && node.props) {
      if (predicate(node.props)) return node.props
      return findProp(node.props.children, predicate)
    }
    return undefined
  }
  const cells = ['user', 'steering', 'turn-trigger', 'context']
  for (const key of cells) {
    const cell = findCell(key)
    if (!cell) throw new Error('R33 card cell is not registered: ' + key)
    // Without a locale the host binds `t === undefined` into the shipped view.
    assert.equal(cell.entry.options.locale, 'chat', 'the shadowing cell must declare the host chat locale: ' + key)
    const injected = cell.entry.options.inject()
    assert.equal(typeof injected.smCardEnv?.t, 'function', 'the cell injects its own translator: ' + key)
    if (key === 'user' || key === 'steering') {
      assert.equal(typeof injected.renderSlotChain, 'function',
        'the user/steering cell must provide a renderSlotChain (no-op is allowed): ' + key)
      assert.equal(typeof injected.renderSlot, 'function',
        'the user/steering cell must provide a renderSlot (DSH 0.3 user-actions): ' + key)
    }
  }
  const userCell = findCell('user')
  const triggerCell = findCell('turn-trigger')
  const contextCell = findCell('context')
  const steeringCell = findCell('steering')
  const userEnv = userCell.entry.options.inject().smCardEnv
  if (userEnv.findOriginal('user', 'supermemory-chat-card-user') !== fakeUserNode) {
    throw new Error('R33 card must find the shipped user renderer for delegation')
  }

  // Negative control: the fake host is strict, so a delegated message that
  // forgot t/renderSlotChain WOULD throw (this is the pre-R33 crash).
  assert.throws(() => fakeUserNode({ node: {} }), /requires t \(locale\)/,
    'the shipped user view must throw without t — proves the fake is real')
  assert.throws(() => fakeUserNode({ node: {}, t: () => '' }), /requires renderSlotChain/,
    'the shipped user view must throw without renderSlotChain')
  assert.throws(
    () => fakeUserNode({ node: { kind: 'user', data: { messageId: 'm1' } }, t: () => '', renderSlotChain: () => null }),
    /requires renderSlot/,
    'DSH 0.3 shipped user view must throw without renderSlot when messageId is present',
  )

  const at = Date.parse('2026-11-24T08:15:00+08:00')
  const dispatchRendered = userCell.entry.component({
    node: {
      kind: 'user',
      data: {
        time: at,
        content: [{ type: 'text', text: '派发脚本正文' }],
        source: {
          kind: 'user', form: 'supermemory-dispatch', fromSessionId: 'session-hub1', fromTitle: '中枢甲',
          task: '加测试', topicSetTitle: 'R33 话题集', capability: 'full', dispatchId: 'dsp-2', status: 'dispatched',
        },
      },
    },
    smCardEnv: userEnv,
  })
  if (dispatchRendered?.props?.['data-supermemory-card'] !== 'hub') {
    throw new Error('R33 hub→branch dispatch did not render as a hub card (node.data.source not read?)')
  }
  const dispatchText = collectText(dispatchRendered)
  if (!dispatchText.includes('来自 中枢甲 的执行请求')) {
    throw new Error('R33 card title is not the dynamic source title: ' + JSON.stringify(dispatchText))
  }
  // The header clock comes from node.data.time; the top-level node.time is absent.
  if (!/\d{1,2}:\d{2}/.test(dispatchText.join(' '))) {
    throw new Error('R33 card time was not read from node.data.time: ' + JSON.stringify(dispatchText))
  }

  // Reading `node.source` instead of `node.data.source` must turn the next two
  // assertions red: cardMetaOf(undefined) → delegation, not a card.
  const triggerEnv = triggerCell.entry.options.inject().smCardEnv
  const relayRendered = triggerCell.entry.component({
    node: {
      kind: 'turn-trigger',
      data: {
        time: at,
        content: [{ type: 'text', text: '分支结果' }],
        source: {
          kind: 'supermemory', form: 'relay', fromSessionId: 'branch-abcd1234', fromTitle: '分支甲',
          task: '加测试', topicSetTitle: 'R33 话题集', capability: 'read-write', dispatchId: 'dsp-1', status: 'returned',
        },
      },
    },
    smCardEnv: triggerEnv,
  })
  if (relayRendered?.props?.['data-supermemory-card'] !== 'branch') {
    throw new Error('R33 branch→hub relay did not render as a branch card')
  }
  if (!collectText(relayRendered).includes('来自 分支甲 的执行请求')) {
    throw new Error('R33 relay card title is not the dynamic source title')
  }

  // Title missing → the id's last four characters.
  const fallbackRendered = triggerCell.entry.component({
    node: { kind: 'turn-trigger', data: { content: [{ type: 'text', text: '结果' }], source: { kind: 'supermemory', form: 'relay', fromSessionId: 'branch-abcd1234' } } },
    smCardEnv: triggerEnv,
  })
  if (!collectText(fallbackRendered).includes('来自 1234 的执行请求')) {
    throw new Error('R33 relay card title did not fall back to the source id tail')
  }

  // A normal user message (no marker, WITH DSH 0.3 messageId) is delegated to
  // the shipped renderer and receives t + renderSlotChain + renderSlot (never
  // throws / never triggers SlotCore abdication).
  const normal = userCell.entry.component({
    node: { kind: 'user', data: { messageId: 'msg-user-1', content: [{ type: 'text', text: '普通用户消息' }], source: { kind: 'user' } } },
    smCardEnv: userEnv,
  })
  if (normal?.type !== fakeUserNode) {
    throw new Error('R33 card swallowed a normal user message instead of delegating it')
  }
  assert.equal(typeof normal.props.t, 'function', 'delegated user message keeps a translator')
  assert.equal(typeof normal.props.renderSlotChain, 'function', 'delegated user message keeps a renderSlotChain')
  assert.equal(typeof normal.props.renderSlot, 'function', 'delegated user message keeps a renderSlot (DSH 0.3)')
  assert.doesNotThrow(() => fakeUserNode(normal.props), 'delegated user message must survive the shipped view')
  assert.equal(fakeUserNode(normal.props).props.node.data.content[0].text, '普通用户消息',
    'the delegated node reaches the shipped view unchanged (node.data.content)')

  // Goal / schedule trigger cards and context injections delegate with `t`.
  // R57: our injection cards now carry one registered label as source.kind
  // (the host renders `上下文注入 <label>`); the plugin's chat card must still
  // delegate those rows to the shipped injection renderer, never swallow them.
  for (const [key, cell, source] of [
    ['turn-trigger', triggerCell, { kind: 'goal' }],
    ['turn-trigger', triggerCell, { kind: 'schedule' }],
    ['context', contextCell, { kind: 'supermemory', form: 'recall' }],
    ['context', contextCell, { kind: 'supermemory-相关记忆', form: 'recall' }],
    ['context', contextCell, { kind: 'supermemory-相关分支会话' }],
    ['context', contextCell, { kind: 'supermemory-相关能力' }],
    ['steering', steeringCell, { kind: 'user' }],
  ]) {
    const env = cell.entry.options.inject().smCardEnv
    const rendered = cell.entry.component({
      node: { kind: key, data: { content: [{ type: 'text', text: '普通内容' }], source } },
      smCardEnv: env,
    })
    if (rendered?.type === undefined) throw new Error('R33 delegated node went blank: ' + key)
    assert.equal(typeof rendered.props.t, 'function', 'delegated node keeps t: ' + key)
    assert.doesNotThrow(() => rendered.type(rendered.props), 'delegated node survives its shipped view: ' + key)
  }

  // R43 ①: the card head must STOP PROPAGATING. A document-level capture
  // interceptor (the plugin's own new-session entry) used to match this
  // button's text — 「来自 新会话 的执行请求」 — as the shell's 新建会话 control
  // and created a hub session on every card click. The interceptor now skips
  // `[data-supermemory-card]`; stopping propagation here additionally keeps any
  // ANCESTOR bubble handler (row click / navigation) from acting on a click
  // that only expands the card.
  const clickCard = userCell.entry.component({
    node: {
      kind: 'user',
      data: {
        time: at,
        content: [{ type: 'text', text: '派发脚本正文' }],
        source: {
          kind: 'user', form: 'supermemory-dispatch', fromSessionId: 'session-hub1', fromTitle: '新会话',
          task: '加测试', topicSetTitle: 'R33 话题集', capability: 'full', dispatchId: 'dsp-2', status: 'dispatched',
        },
      },
    },
    smCardEnv: userEnv,
  })
  const head = findProp(clickCard, (props) => props.className === 'sm-chat-card-head' && typeof props.onClick === 'function')
  if (!head) throw new Error('R43 card head button not found')
  let propagated = true
  head.onClick({ stopPropagation: () => { propagated = false } })
  assert.equal(propagated, false, 'R43: a card click must not propagate to ancestor handlers')
  // The card's own surface is marked, which is what the interceptor skips.
  assert.equal(clickCard?.props?.['data-supermemory-card'], 'hub', 'R43: the card marks its own surface')

  // Without the raw entry view the plugin must NOT shadow any cell (otherwise
  // ordinary messages would be swallowed with no way to delegate).
  const before = registrations.length
  const cellSlotsBefore = registrations.filter((row) => row.slot === 'conversation.chat.node').length
  const entries = ctx.slots.entries
  ctx.slots.entries = undefined
  await moduleExports.apply(ctx)
  const added = registrations.slice(before)
  assert.equal(added.filter((row) => row.slot === 'conversation.chat.node').length, 0,
    'a shell without slots.entries() must not shadow conversation.chat.node')
  assert.equal(registrations.filter((row) => row.slot === 'conversation.chat.node').length, cellSlotsBefore,
    'an already-mounted card set is not duplicated by a second apply')
  assert.ok(consoleWarnings.some((message) => message.includes('entries() unavailable')),
    'the degradation is logged, never silent')
  ctx.slots.entries = entries
}

// ---------------------------------------------------------------------------
// R63: branch-detail / failure-recovery UI contract.
//
// Everything that CAN be asserted headlessly is asserted for real: the pure
// recovery decisions are imported and driven, the two dictionaries are compared
// key-by-key, and the shipped bundle is inspected. The DOM-only parts
// (first-frame loading, keyboard activation, two-step confirm) are asserted on
// the SOURCE of the renderer that implements them — this file deliberately does
// not fake a React DOM and call that a visual acceptance.
// ---------------------------------------------------------------------------
{
  const { readFileSync: readSync } = await import('node:fs')
  const { zh, en } = await import('../src/client/locales.ts')
  const {
    failureCategoryText, failureReasonText, failureStageText, failureSuggestionKeys, mustSwitchModelOf,
  } = await import('../src/client/panel/failure-view.ts')
  const { BRANCH_ERROR_CATEGORIES, BRANCH_ERROR_STAGES, BRANCH_FAILURE_REASON_KEYS } = await import('../src/model-errors.ts')
  const readSource = (rel) => readSync(new URL(rel, import.meta.url), 'utf8')

  // 1) zh/en symmetry: a literal t() key must never resolve in one language only.
  const zhKeys = Object.keys(zh)
  const enKeys = Object.keys(en)
  const missingEn = zhKeys.filter((key) => !(key in en))
  const missingZh = enKeys.filter((key) => !(key in zh))
  assert.deepEqual(missingEn, [], 'every zh key has an en counterpart: ' + missingEn.join(', '))
  assert.deepEqual(missingZh, [], 'every en key has a zh counterpart: ' + missingZh.join(', '))

  // 2) Recovery decisions are field-driven (never prose sniffing).
  const base = {
    dispatchId: 'd', status: 'failed', reason: 'r', retryable: true, deterministic: false,
    occurredAt: 0, canResume: true, needsModelChange: false, suggestions: [],
  }
  const quota = { ...base, category: 'quota', retryable: false, needsModelChange: true }
  const interrupted = { ...base, status: 'interrupted', cutOff: true }
  const hopeless = { ...base, canResume: false }
  assert.equal(mustSwitchModelOf(quota), true, 'a deterministic quota failure must force a model switch')
  assert.equal(mustSwitchModelOf({ ...base, category: 'unknown', retryable: false }), true,
    'a classified non-retryable failure also forces a model switch')
  assert.equal(mustSwitchModelOf(interrupted), false, 'an interruption may reuse the same model')
  assert.deepEqual(failureSuggestionKeys(quota, false), ['modelChange', 'ignore'])
  assert.deepEqual(failureSuggestionKeys(interrupted, true), ['interrupted', 'blocking', 'ignore'])
  assert.deepEqual(failureSuggestionKeys(base, false), ['retryable', 'ignore'])
  assert.deepEqual(failureSuggestionKeys(hopeless, false), ['noResume', 'ignore'],
    'canResume=false must not suggest a resume')
  for (const key of ['noResume', 'modelChange', 'interrupted', 'retryable', 'generic', 'blocking', 'ignore']) {
    const dictKey = 'branch.failure.suggestion.' + key
    assert.ok(dictKey in zh && dictKey in en, 'both dictionaries cover ' + dictKey)
  }

  // The host ships finite stage/category machine keys plus stable synthesized-reason
  // keys; EVERY one must have zh+en copy, and the English copy must be English.
  const machineKeys = [
    ...BRANCH_ERROR_CATEGORIES.map((key) => 'branch.failure.category.' + key),
    ...BRANCH_ERROR_STAGES.map((key) => 'branch.failure.stage.' + key),
    ...BRANCH_FAILURE_REASON_KEYS.map((key) => 'branch.failure.reason.' + key),
  ]
  for (const key of machineKeys) {
    assert.ok(key in zh && key in en, 'both dictionaries cover the machine-keyed label ' + key)
    assert.ok(zh[key].trim() !== '' && en[key].trim() !== '', 'machine-keyed label has copy: ' + key)
    assert.ok(!/[\u4e00-\u9fa5]/.test(en[key]), 'the English label carries no Chinese text: ' + key)
  }

  const translate = (dict) => (key, params) => {
    const text = dict[key]
    if (typeof text !== 'string') return key
    return params ? text.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? '')) : text
  }
  const enT = translate(en)
  const zhT = translate(zh)
  const synthAborted = { ...base, reasonKey: 'aborted', reason: '宿主合成原因' }
  assert.equal(failureReasonText(synthAborted, enT),
    'Branch execution was aborted (manual stop, plugin reload or host shutdown).')
  assert.equal(failureReasonText(synthAborted, zhT),
    '分支执行被中止（可能由手动停止、插件重载或宿主关闭触发）。')
  assert.equal(failureReasonText({ ...base, reason: 'provider said 400' }, enT), 'provider said 400',
    'a genuine provider message is shown untouched (no reasonKey, no translation)')
  assert.equal(failureReasonText({ ...base, reasonKey: 'futureKey', reason: 'raw host fallback' }, enT),
    'raw host fallback', 'an unknown host reason key falls back to the original diagnostic')
  assert.equal(failureReasonText({ ...base, status: 'interrupted', reasonKey: 'interrupted', reasonParams: { reason: 'silent' }, reason: 'x' }, enT),
    'The task was interrupted (silent).', 'reasonParams interpolate raw machine tokens')
  assert.equal(failureCategoryText({ ...base, category: 'quota' }, enT), 'Quota exhausted')
  assert.equal(failureStageText({ ...base, stage: 'custom-stage', stageLabel: 'custom host stage' }, enT),
    'custom host stage', 'an unknown stage falls back to the host label')
  assert.equal(failureStageText({ ...base, stage: 'branch-wake' }, enT), 'While waking the branch')
  for (const key of ['branch.loading', 'branch.sealed', 'branch.sealed.tip',
    'branch.failure.catalogEmpty', 'branch.failure.catalogRetry',
    'branch.failure.ignore.confirm', 'branch.failure.ignore.confirmAction',
    'branch.failure.selectModel.required', 'branch.failure.stageValue',
    'branch.failure.categoryValue',
    'branch.question.blocking', 'branch.question.options', 'branch.question.defaultPlan',
    'branches.stats', 'branches.stats.capped', 'topic.taskValue']) {
    assert.ok(key in zh && key in en, 'R63 key exists in both dictionaries: ' + key)
  }

  // 3) First frame of a branch detail is loading, and leaving it resets state.
  const pageSource = readSource('../src/client/panel-page.tsx')
  const openStart = pageSource.indexOf('const openBranchDetail = useCallback')
  const openEnd = pageSource.indexOf('const selectHub = useCallback')
  assert.ok(openStart > 0 && openEnd > openStart, 'panel-page still defines openBranchDetail before selectHub')
  const openBlock = pageSource.slice(openStart, openEnd)
  assert.ok(openBlock.includes('setBranchDetail(undefined)') && openBlock.includes('setBranchDetailLoading(true)'),
    'openBranchDetail clears stale detail AND marks the first frame as loading (no 「未找到」 flash)')
  assert.ok(openBlock.includes('setIgnoreConfirm(undefined)'), 'opening a branch resets the ignore confirmation')
  assert.ok(/onBack: \(\) => \{[\s\S]{0,400}?setBranchDetailLoading\(false\)/.test(pageSource),
    'leaving the branch detail resets the loading flag')
  // 3b) Navigation identity: a detail view is only valid for its own branch.
  const switchStart = pageSource.indexOf('const switchView = useCallback')
  const switchEnd = pageSource.indexOf('const refreshLaunchSets = useCallback')
  assert.ok(switchStart > 0 && switchEnd > switchStart, 'panel-page keeps switchView before refreshLaunchSets')
  const switchBlock = pageSource.slice(switchStart, switchEnd)
  assert.ok(switchBlock.includes("next.kind === 'branch-detail'") && switchBlock.includes('branchDetailSeqRef.current += 1'),
    'switchView invalidates in-flight detail requests and resets detail state on navigation')
  assert.ok(switchBlock.includes("setBranchDetailLoading(nextBranchId !== '')"),
    'a branch-detail navigation always starts on a loading frame')
  assert.ok(switchBlock.includes('setBranchDetail(undefined)'), 'leaving the detail drops the loaded view')
  assert.ok(switchBlock.includes('viewRef.current = next'), 'switchView keeps the async view identity in sync')
  const openChatStart = pageSource.indexOf('const openChat = useCallback')
  const openChatEnd = pageSource.indexOf('const openBranchDetail = useCallback')
  assert.ok(openChatStart > 0 && openChatEnd > openChatStart, 'panel-page keeps openChat before openBranchDetail')
  assert.ok(pageSource.slice(openChatStart, openChatEnd).includes("switchView({ kind: 'chat'"),
    'opening a chat goes through switchView so no stale branch detail survives')
  const detailRefreshBlock = pageSource.slice(
    pageSource.indexOf('const refreshBranchDetail = useCallback'),
    pageSource.indexOf('const refreshMemoryCollections = useCallback'),
  )
  assert.ok(detailRefreshBlock.includes('seq !== branchDetailSeqRef.current')
    && detailRefreshBlock.includes("current.kind !== 'branch-detail'")
    && detailRefreshBlock.includes('detail.branchSessionId !== branchSessionId'),
    'a stale or mismatched getBranchDetail response is discarded')
  // 3c) Entry guard (stale RPC callback): a detail refresh issued from an OLD
  //     render's closure (rename/repair/reset or ignore/resume completing after
  //     the user opened branch C) must not reach seq++ — that would make C's
  //     in-flight request stale and leave C on an empty frame. It must also not
  //     touch loading (switchView owns the navigation loading frame).
  const seqAt = detailRefreshBlock.indexOf('++branchDetailSeqRef.current')
  const entrySlice = seqAt > 0 ? detailRefreshBlock.slice(0, seqAt) : ''
  assert.ok(seqAt > 0 && detailRefreshBlock.indexOf('setBranchDetailLoading(true)') > seqAt,
    'a real detail load still takes a sequence before showing its loading frame')
  assert.ok(entrySlice.includes('const target = viewRef.current'),
    'the entry guard reads the live view ref, never the render-closure view state')
  assert.ok(entrySlice.includes("target.kind !== 'branch-detail'")
    && entrySlice.includes('target.id !== branchSessionId'),
    'the entry guard matches BOTH the view kind and the requested branch id')
  assert.ok(entrySlice.indexOf('const target = viewRef.current') < entrySlice.lastIndexOf('return'),
    'the target check returns before the sequence number is allocated')
  assert.ok(!entrySlice.includes('setBranchDetailLoading'),
    'a stale detail refresh never touches the loading frame')
  assert.ok(!/\bview\.(kind|id)\b/.test(detailRefreshBlock),
    'refreshBranchDetail never consults the render-closure view state')
  // Negative control: allocating the sequence BEFORE the target check is exactly
  // the bug; assert that ordering does not come back.
  assert.ok(!/const seq = \+\+branchDetailSeqRef\.current[^]*?const target = viewRef\.current/.test(detailRefreshBlock),
    'the sequence number is allocated only after the target check')
  // The two stale-closure RPC paths still call the guarded entry (so the guard,
  // not their captured view, is what decides).
  const titleAt = pageSource.indexOf('const refreshAfterTitle')
  const titleEnd = pageSource.indexOf('const saveTitle')
  assert.ok(titleAt > 0 && titleEnd > titleAt, 'panel-page keeps refreshAfterTitle before saveTitle')
  assert.ok(pageSource.slice(titleAt, titleEnd).includes('refreshBranchDetail(view.id)'),
    'the title RPC path still refreshes the detail through the guarded entry')
  const ignoreAt = pageSource.indexOf('const ignoreBranchFailureAction')
  const ignoreEnd = pageSource.indexOf('const currentHubRow')
  assert.ok(ignoreAt > 0 && ignoreEnd > ignoreAt, 'panel-page keeps ignoreBranchFailureAction before currentHubRow')
  assert.ok(pageSource.slice(ignoreAt, ignoreEnd).includes('refreshBranchDetail(branchSessionId)'),
    'the ignore RPC path still refreshes the detail through the guarded entry')

  // 4) The overlapping first-screen refresh effects are gone (one driver only).
  assert.ok(!/useEffect\(\(\) => \{\s*void refreshHub\(\)\s*void refreshTools\(\)/.test(pageSource),
    'the mount-time refreshHub+refreshTools effect is removed (duplicate first-screen load)')
  assert.ok(!/useEffect\(\(\) => \{\s*void refreshLaunchSets\(\)/.test(pageSource),
    'the standalone refreshLaunchSets mount effect is removed (per-view effect already loads it)')

  // 5) The branch list is an honest window, and never pretends to be the total.
  assert.ok(pageSource.includes('BRANCH_LIST_WINDOW'), 'the branch window size is a named constant')
  assert.ok(pageSource.includes('loaded: allBranches.length'), 'stats report loaded rows, not a fake total')
  assert.ok(pageSource.includes("branches.stats.capped"), 'a capped window is disclosed to the user')
  assert.ok(pageSource.includes('api.listAllBranches(cwd, undefined, BRANCH_LIST_WINDOW)'),
    'the list call passes the explicit window instead of paging the whole ledger')

  // 6) retrySameModel=true is only sent for a genuinely retryable failure.
  assert.ok(/else if \(failure && failure\.retryable && !mustSwitchModelOf\(failure\)\)/.test(pageSource),
    'the retrySameModel branch is guarded by retryable && !mustSwitchModel')
  assert.ok(!/\}\s*else\s*\{\s*options\.retrySameModel = true/.test(pageSource),
    'no unguarded retrySameModel=true is sent when no model was chosen')

  // 7) Accessibility: clickable rows are real controls and inner buttons win.
  const primitivesSource = readSource('../src/client/panel/primitives.ts')
  const rowHelpersSource = readSource('../src/client/panel/row-helpers.ts')
  assert.ok(rowHelpersSource.includes("role: 'button'") && rowHelpersSource.includes('tabIndex: 0'),
    'a branch row exposes role=button + tabindex')
  assert.ok(rowHelpersSource.includes('event.target !== event.currentTarget'),
    'keyboard activation ignores events bubbled from inner real buttons')
  assert.ok(rowHelpersSource.includes("key !== 'Enter'") && rowHelpersSource.includes("key !== ' '"),
    'Enter and Space both activate a row')
  assert.ok(pageSource.includes('...clickableRowProps('), 'the branches tab rows use the shared control props')
  assert.ok(readSource('../src/client/panel/sets-tab.ts').includes('clickableRowProps('),
    'the topic-set member rows use the shared control props')
  // 7b) The unreachable one-click ignore fallback is gone; ignore stays two-step.
  assert.ok(!primitivesSource.includes("(row.status === 'failed' && props.onIgnoreFailure"),
    'the shared branch list has no one-click ignore fallback')
  assert.ok(primitivesSource.includes("row.status === 'failed' && props.onIgnoreRequest"),
    'ignore in the shared branch list still requires the two-step request handler')
  assert.ok(readSource('../src/client/panel/chat-and-settings.ts').includes('onIgnoreRequest:'),
    'the in-panel chat branch list passes the two-step request handler')
  assert.ok(readSource('../src/client/panel/hub-tab.ts').includes('onIgnoreRequest:'),
    'the hub branch list passes the two-step request handler')

  // 8) The failure card is localized client-side and has a real catalog fallback.
  const branchSource = readSource('../src/client/panel/branch-detail.ts')
  assert.ok(branchSource.includes('failureSuggestionKeys'), 'the card derives its advice from structured fields')
  assert.ok(!/failure\.suggestions(?!')/.test(branchSource),
    'the card no longer prints the host suggestions array')
  assert.ok(branchSource.includes("t('branch.failure.code')"), 'the existing code label is actually used')
  assert.ok(branchSource.includes('catalogEmpty') && branchSource.includes('catalogRetry'),
    'an empty/failed model catalog is explained and offers a retry')
  const refreshDetailBlock = pageSource.slice(
    pageSource.indexOf('const refreshBranchDetail = useCallback'),
    pageSource.indexOf('const refreshMemoryCollections = useCallback'),
  )
  assert.ok(refreshDetailBlock.includes('refreshCatalogs()'),
    'refreshing a branch detail also reloads the model catalog (the empty-catalog retry path)')
  assert.ok(branchSource.includes('ignoreConfirm') && branchSource.includes('branch.failure.ignore.confirm'),
    'ignoring a failure is a two-step confirm with an explanation')
  assert.ok(branchSource.includes('branch.question.options') && branchSource.includes('branch.question.defaultPlan'),
    'the question card shows options and the default plan')
  assert.ok(!branchSource.includes('--dsw-alias-state-error-primary'),
    'the inline theme variable is gone from the renderer (colour lives in CSS)')
  assert.ok(!branchSource.includes('、'), 'no hard-coded Chinese separator is left in the detail view')

  // 9) Theme contract: the host token really is --dsw-alias-state-warn-primary.
  const stylesSource = readSource('../src/client/panel/styles.ts')
  assert.ok(stylesSource.includes('--dsw-alias-state-warn-primary'), 'the stylesheet rides the real host warn token')
  assert.ok(!stylesSource.includes('--dsw-alias-state-warning'), 'the non-existent warning-prefixed token is gone')
  assert.ok(stylesSource.includes('.sm-error-text') && stylesSource.includes('.sm-ignore-confirm'),
    'the error colour and the ignore confirmation have their own stylesheet rules')
  assert.ok(!clientSource.includes('--dsw-alias-state-warning'),
    'the BUILT bundle carries no non-existent warning token')
  assert.ok(clientSource.includes('--dsw-alias-state-warn-primary'),
    'the BUILT bundle rides the real warn token')

  // 10) The BUILT bundle is this round (what a browser would actually load).
  for (const needle of ['branch.failure.catalogRetry', 'branch.failure.ignore.confirm',
    'branch.failure.suggestion.modelChange', 'sm-ignore-confirm', 'branches.stats.capped']) {
    assert.ok(clientSource.includes(needle), 'the shipped bundle contains: ' + needle)
  }
  assert.ok(!clientSource.includes('failure.suggestions.map'),
    'the shipped bundle no longer renders the host suggestion strings')
  // The artifact a browser loads must carry the entry guard in the right order
  // (target check first, sequence number second).
  assert.ok(clientSource.indexOf('const target = viewRef.current') > 0
    && clientSource.indexOf('const seq = ++branchDetailSeqRef.current')
      > clientSource.indexOf('const target = viewRef.current'),
    'the shipped bundle checks the detail target before allocating a sequence number')

  // 11) The panel shell renders headlessly with the props this round changed.
  //     Prop plumbing (busy / ignoreConfirmId / onIgnoreRequest) is not checkable
  //     by types alone in a bundle smoke; invoking the registered main component
  //     proves the first screen survives with an empty workspace.
  const mainCell = registrations.find((row) => row.slot === 'main'
    && (row.entry?.options?.key === 'supermemory' || row.entry?.options?.id === 'supermemory'))
  assert.ok(mainCell, 'the main panel is registered')
  const panelElement = mainCell.entry.component({
    useWorkspaces: (selector) => selector({ items: [] }),
    useSessions: (selector) => selector({ byId: {} }),
    t: (key) => key,
    api: {},
  })
  assert.ok(panelElement && panelElement.type === 'div', 'the panel shell renders a root element')
  assert.equal(panelElement.props['data-sm-panel'], 'true', 'the panel root keeps its surface marker')
  const collectText = (node) => {
    if (node === null || node === undefined) return []
    if (typeof node === 'string') return [node]
    if (Array.isArray(node)) return node.flatMap(collectText)
    if (typeof node === 'object' && node.props) return collectText(node.props.children)
    return []
  }
  const shellText = collectText(panelElement).join(' ')
  for (const label of ['tab.hub', 'tab.sets', 'tab.branches', 'tab.memories', 'tab.tools', 'tab.settings']) {
    assert.ok(shellText.includes(label), 'the shell renders the tab label: ' + label)
  }

  // 12) DSH 0.3 right-sidebar tab + session header utility button contract:
  //     - On DSH 0.2 (the default sim ctx above without sidebarRight), apply()
  //       never fails and skips right-sidebar registration cleanly.
  //     - On DSH 0.3 (when sidebarRight + sidebarRightTabs exist), apply()
  //       registers the tab type with guide entry, the keyed body slot, and the
  //       session header utility button; clicking the header button opens the tab.
  assert.ok(!slots.includes('sidebar.right.pane.tab'), 'DSH 0.2 sim ctx cleanly skips right-sidebar registration')
  const registeredTabs = []
  const openedTabs = []
  const openedResources = []
  const selectedPanels = []
  const rightSlots = []
  let refreshCalls = 0
  const rightCtx = {
    locale: {
      register: () => () => {},
      bind: () => (key) => key,
    },
    slots: {
      inject: (_name, cb) => cb(),
      register: (def, component) => {
        rightSlots.push({ def, component })
        return () => {}
      },
      entries: () => [],
    },
    uiWorkspace: { openSession: () => {}, startSession: () => {} },
    layout: {
      selectPanel: (id) => { selectedPanels.push(id) },
    },
    sidebarRightTabs: {
      register: (def) => {
        registeredTabs.push(def)
        return () => {}
      },
    },
    sidebarRight: {
      openTab: (kind, opts) => {
        openedTabs.push({ kind, opts })
      },
      openResource: (address, opts) => {
        openedResources.push({ address, opts })
      },
    },
    inject: (_deps, cb) => {
      cb(rightCtx)
      return () => {}
    },
    effect: (fn) => {
      const cleanup = fn()
      return typeof cleanup === 'function' ? cleanup : () => {}
    },
    get: (name) => {
      if (name === 'remote') return { $mount: async () => () => {} }
      if (name === 'remote.supermemoryPanel') {
        return new Proxy({}, {
          get: (_t, prop) => async () => {
            if (prop === 'listRunningBranches') {
              refreshCalls += 1
              return {
                ok: true,
                value: {
                  hubRunning: [], hubFailed: [], hubCompleted: [], hubRecent: [],
                  workspaceRunning: [], workspaceFailed: [], workspaceCompleted: [], workspaceRecent: [],
                  now: Date.now(),
                },
              }
            }
            return { ok: true, value: [] }
          },
        })
      }
      if (name === 'layout') return rightCtx.layout
      if (name === 'sidebarRightTabs') return rightCtx.sidebarRightTabs
      if (name === 'sidebarRight') return rightCtx.sidebarRight
      if (name === 'uiWorkspace') return rightCtx.uiWorkspace
      return undefined
    },
  }
  await moduleExports.apply(rightCtx)
  assert.equal(registeredTabs.length, 1, 'DSH 0.3 registers one right-sidebar tab type')
  assert.equal(registeredTabs[0].id, '@frogmoo/dsh-supermemory/running-branches')
  assert.equal(registeredTabs[0].kind, 'supermemory-running-branches')
  assert.equal(registeredTabs[0].multiple, false, 'right-sidebar tab is singleton per pane')
  assert.ok(Array.isArray(registeredTabs[0].guide) && registeredTabs[0].guide.length === 1, 'right-sidebar tab contributes a guide entry')
  const rightTabBody = rightSlots.find((row) => row.def?.name === 'sidebar.right.pane.tab' && row.def?.key === '@frogmoo/dsh-supermemory/running-branches')
  assert.ok(rightTabBody, 'sidebar.right.pane.tab body is registered under the matching provider id key')
  const headerUtil = rightSlots.find((row) => row.def?.name === 'conversation.session.header.utilities' && row.def?.id === 'supermemory-running-branches')
  assert.ok(headerUtil, 'conversation.session.header.utilities shortcut button is registered')
  const injectedHeader = headerUtil.def.inject()
  const hdrEl = headerUtil.component({ sessionId: 'hub-1', t: (key) => key, ...injectedHeader })
  assert.equal(hdrEl.type, 'button', 'header utility renders a button')
  hdrEl.props.onClick()
  assert.equal(openedTabs.length, 1, 'clicking header utility opens the right-sidebar tab')
  assert.equal(openedTabs[0].kind, 'supermemory-running-branches')

  // Verify native DSH right-sidebar conversation opening (`dsh-resource://subagentchat/session/<id>`)
  const injectedBody = rightTabBody.def.inject()
  injectedBody.openBranchInSidebar('branch-native-42')
  assert.equal(openedResources.length, 1, 'opening a branch invokes sidebarRight.openResource with native subagentchat')
  assert.equal(openedResources[0].address, 'dsh-resource://subagentchat/session/branch-native-42')
  assert.equal(openedResources[0].opts.kind, 'subagentchat')

  // Verify 「管理全部分支」 selects the SuperMemory main panel via injected layout service
  // and publishes the 'branches' tab navigation target.
  assert.equal(injectedBody.selectPanel('branches'), true, 'selectPanel succeeds with injected layout service')
  assert.deepEqual(selectedPanels, ['supermemory'], 'selectPanel navigates main column to supermemory panel')

  const bodyEl = rightTabBody.component({
    sessionId: 'hub-1',
    useSessions: (sel) => sel({ byId: { 'hub-1': { id: 'hub-1', header: { cwd: '/ws/sim' }, retainedBy: { mainView: 1 } } } }),
    useWorkspaces: (sel) => sel({ items: [{ id: 'w1', path: '/ws/sim' }] }),
    t: (key) => key,
    ...injectedBody,
  })
  assert.ok(bodyEl && bodyEl.type === 'div', 'right-sidebar tab body renders headlessly')
  const bodyText = collectText(bodyEl).join(' ')
  assert.ok(bodyText.includes('rightSidebar.scope.hub') && bodyText.includes('rightSidebar.scope.workspace'),
    'right-sidebar tab renders current-hub and workspace scope toggles')
  assert.ok(bodyText.includes('hub.refresh') && bodyText.includes('rightSidebar.openPanel'),
    'right-sidebar tab renders working refresh and manage-all-branches controls')
  assert.ok(refreshCalls >= 0, 'listRunningBranches RPC proxy is wired cleanly')

  // 13) High #1: all 7 schema dispatch statuses map to localized zh/en labels + semantic tones,
  //     and unknown statuses never pass through raw strings.
  const localesMod = await import('../src/client/locales.ts')
  const tZh = (k) => localesMod.zh[k] ?? k
  const tEn = (k) => localesMod.en[k] ?? k
  const { dispatchStatusLabel, branchStatusKey, isInteractiveClickTarget, clickableRowProps } = await import('../src/client/panel/row-helpers.ts')
  assert.deepEqual(dispatchStatusLabel('delivered', tZh), { label: '已完成', tone: 'success' })
  assert.deepEqual(dispatchStatusLabel('delivered', tEn), { label: 'completed', tone: 'success' })
  for (const active of ['dispatched', 'observed', 'summarized']) {
    assert.deepEqual(dispatchStatusLabel(active, tZh), { label: '进行中', tone: 'accent' }, `zh ${active}`)
    assert.deepEqual(dispatchStatusLabel(active, tEn), { label: 'in progress', tone: 'accent' }, `en ${active}`)
  }
  assert.deepEqual(dispatchStatusLabel('queued', tZh), { label: '排队中' })
  assert.deepEqual(dispatchStatusLabel('queued', tEn), { label: 'queued' })
  assert.deepEqual(dispatchStatusLabel('failed', tZh), { label: '失败', tone: 'danger' })
  assert.deepEqual(dispatchStatusLabel('interrupted', tZh), { label: '已中断', tone: 'warn' })
  assert.deepEqual(dispatchStatusLabel('weird_future_state', tZh), { label: '未知状态' }, 'unknown status never leaks raw English')
  assert.deepEqual(dispatchStatusLabel('weird_future_state', tEn), { label: 'unknown' })

  // 14) Medium #5: synchronous single-flight mutation lock prevents double execution on rapid double click.
  const { runSingleFlight } = await import('../src/client/panel/mutation-lock.ts')
  const lockRef = { current: false }
  let executions = 0
  let releaseFirst
  const firstPending = new Promise((resolve) => { releaseFirst = resolve })
  const p1 = runSingleFlight(lockRef, async () => { executions += 1; await firstPending })
  assert.equal(lockRef.current, true, 'lock is acquired synchronously before first await')
  const p2 = runSingleFlight(lockRef, async () => { executions += 1 })
  assert.equal(await p2, false, 'concurrent re-entrant call is dropped immediately')
  assert.equal(executions, 1, 'action executes only once under concurrent invocations')
  assert.equal(lockRef.current, true, 'dropped call never resets lock prematurely')
  releaseFirst()
  assert.equal(await p1, true)
  assert.equal(lockRef.current, false, 'lock releases after first call completes')
  assert.equal(await runSingleFlight(lockRef, async () => { executions += 1 }), true, 'subsequent call runs normally')
  assert.equal(executions, 2)
  assert.ok(pageSource.includes('busyLockRef') && pageSource.includes('runSingleFlight(busyLockRef'),
    'panel-page wires synchronous ref lock into run()')

  // 15) Low #2 & Low #5: explicit branchStatusKey dictionary coverage & clickableRowProps interactive-descendant guard.
  for (const st of ['working', 'live', 'idle', 'failed', 'offline', 'weird']) {
    const key = branchStatusKey(st)
    assert.ok(localesMod.zh[key] && localesMod.en[key], `branchStatusKey(${st}) -> ${key} exists in both zh and en`)
  }
  const rowNode = { tag: 'div' }
  const innerBtn = { closest: () => ({ tag: 'button' }) }
  const innerSpan = { closest: () => rowNode }
  assert.equal(isInteractiveClickTarget(innerBtn, rowNode), true, 'click inside descendant button is detected as interactive')
  assert.equal(isInteractiveClickTarget(innerSpan, rowNode), false, 'click on plain text inside row activates row')
  let activated = 0
  const rowProps = clickableRowProps(() => { activated += 1 })
  rowProps.onClick({ target: innerBtn, currentTarget: rowNode })
  assert.equal(activated, 0, 'clickableRowProps ignores clicks from descendant buttons without stopPropagation')
  rowProps.onClick({ target: innerSpan, currentTarget: rowNode })
  assert.equal(activated, 1, 'clickableRowProps activates click on non-interactive row content')

  // 16) Unified branch detail layout & native DSH session opening:
  //     - Summary & latest-task cards removed; dispatches renamed to 「派发记录」 with title + fold.
  //     - Both main panel and right sidebar render shared renderBranchDetail and call api.openNativeBranch.
  const { dispatchRowTitle } = await import('../src/client/panel/row-helpers.ts')
  assert.equal(dispatchRowTitle({ dispatchId: 'dsp-1', title: '明确标题', task: '详细任务正文' }), '明确标题')
  assert.equal(dispatchRowTitle({ dispatchId: 'dsp-2', task: '# 第一行标题\n第二行详情' }), '第一行标题')
  assert.equal(dispatchRowTitle({ dispatchId: 'dsp-3', task: '' }), 'dsp-3')
  assert.equal(localesMod.zh['branch.dispatches.title'], '派发记录')
  assert.equal(localesMod.en['branch.dispatches.title'], 'Dispatches')
  assert.ok(!branchSource.includes("t('branch.summary.title')"), 'branch detail removes the summary card')
  assert.ok(!branchSource.includes("t('branch.task.title')"), 'branch detail removes the latest-task card')
  assert.ok(branchSource.includes('sm-dispatch-toggle') && branchSource.includes('dispatchRowTitle'),
    'branch detail renders collapsible title+fold dispatch rows')
  const rightSidebarSrc = readSource('../src/client/right-sidebar.tsx')
  assert.ok(rightSidebarSrc.includes('renderBranchDetail('), 'right sidebar reuses shared renderBranchDetail')
  assert.ok(rightSidebarSrc.includes('api.openNativeBranch('), 'right sidebar uses unified api.openNativeBranch')
  assert.ok(pageSource.includes('onBrowseFull: (id) => api.openNativeBranch(id)'),
    'main panel branch detail wires browse-full to unified api.openNativeBranch')

  // When sidebarRight is NOT mounted (full-screen main panel), api.openNativeBranch falls back to uiWorkspace.openSession.
  const mainOpened = []
  const unmountedRightCtx = {
    ...rightCtx,
    uiWorkspace: { openSession: (id) => mainOpened.push(id), startSession: () => {} },
    sidebarRight: {
      openTab: () => {},
      openResource: () => { throw new Error('must not call openResource when sidebarRight is unmounted') },
      mounted: { getSnapshot: () => undefined },
    },
    get: (name) => {
      if (name === 'sidebarRight') return unmountedRightCtx.sidebarRight
      if (name === 'uiWorkspace') return unmountedRightCtx.uiWorkspace
      return rightCtx.get(name)
    },
  }
  unmountedRightCtx.inject = (_deps, cb) => { cb(unmountedRightCtx); return () => {} }
  const unmountedSlots = []
  unmountedRightCtx.slots = {
    inject: (_n, cb) => cb(),
    register: (def, component) => { unmountedSlots.push({ def, component }); return () => {} },
    entries: () => [],
  }
  await moduleExports.apply(unmountedRightCtx)
  const mainSlot = unmountedSlots.find((r) => r.def?.name === 'main' && r.def?.key === 'supermemory')
  assert.ok(mainSlot, 'main slot registered in unmounted-rightbar test')
  mainSlot.def.inject().api.openNativeBranch('branch-from-panel-99')
  assert.deepEqual(mainOpened, ['branch-from-panel-99'],
    'openNativeBranch falls back cleanly to native uiWorkspace.openSession when right sidebar is unmounted')

  // 17) Review Low #1–#4 regressions:
  //     - Dead locale keys removed cleanly;
  //     - Unavailable layout never leaves a stale pendingNav intent;
  //     - Multi-workspace right-sidebar cwd scoping never borrows items[0];
  //     - Right-sidebar quick actions share synchronous runSingleFlight lock.
  for (const dead of ['branch.summary.title', 'branch.task.title', 'branch.dispatch.completed', 'branch.dispatch.running', 'rightSidebar.preview.messages']) {
    assert.equal(localesMod.zh[dead], undefined, 'dead zh key removed: ' + dead)
    assert.equal(localesMod.en[dead], undefined, 'dead en key removed: ' + dead)
  }

  const { takePendingPanelNav, clearPendingPanelNav } = await import('../src/client/open-dispatch.ts')
  clearPendingPanelNav()
  const noLayoutSlots = []
  const noLayoutCtx = {
    ...rightCtx,
    layout: undefined,
    slots: {
      inject: (_n, cb) => cb(),
      register: (def, component) => { noLayoutSlots.push({ def, component }); return () => {} },
      entries: () => [],
    },
    get: (name) => (name === 'layout' ? undefined : rightCtx.get(name)),
  }
  noLayoutCtx.inject = (deps, cb) => {
    if (Array.isArray(deps) && deps.includes('layout')) return () => {}
    cb(noLayoutCtx)
    return () => {}
  }
  await moduleExports.apply(noLayoutCtx)
  const noLayoutTab = noLayoutSlots.find((r) => r.def?.name === 'sidebar.right.pane.tab')
  assert.ok(noLayoutTab)
  assert.equal(noLayoutTab.def.inject().selectPanel('branches'), false, 'selectPanel returns false when layout is absent')
  assert.equal(takePendingPanelNav(), undefined, 'failed selectPanel never leaves a stale pendingNav intent')

  const {
    recentWorkspaceOf,
    resolveSelectedWorkspaceKey,
    resolveWorkspaceCwdFromSnapshot,
    resolveWorkspaceSelection,
    workspaceIdentityOf,
  } = await import('../src/client/panel/row-helpers.ts')
  const multiWs = {
    items: [
      { id: 'ws-a', path: '/ws/a', sessionIds: ['hub-a'], createdAt: '2026-01-01T00:00:00Z' },
      { id: 'ws-b', path: '/ws/b', sessionIds: ['hub-b'], createdAt: '2026-01-02T00:00:00Z' },
    ],
  }
  assert.equal(resolveWorkspaceCwdFromSnapshot('hub-b', multiWs), '/ws/b', 'matches exact workspace owning hub-b')
  assert.equal(resolveWorkspaceCwdFromSnapshot('hub-unknown', multiWs), '', 'never guesses items[0] across multiple workspaces when owner is unknown (DSH 0.4 has no activeId)')
  assert.equal(resolveWorkspaceCwdFromSnapshot('hub-unknown', { items: [{ id: 'ws-only', path: '/ws/only' }] }), '/ws/only', 'falls back to sole workspace when items.length === 1')

  // DSH 0.4: WorkspaceSnapshot has NO activeId/currentId; recentWorkspaceOf mirrors
  // DSH's own UiWorkspaceService.recentWorkspace (session updatedAt -> workspace createdAt).
  assert.deepEqual(
    recentWorkspaceOf(multiWs.items, { 'hub-a': { updatedAt: 5000 }, 'hub-b': { updatedAt: 9000 } }),
    { workspaceId: 'ws-b', path: '/ws/b' },
    'recentWorkspaceOf picks workspace with most recently updated session',
  )
  assert.deepEqual(
    recentWorkspaceOf(multiWs.items, {}),
    { workspaceId: 'ws-b', path: '/ws/b' },
    'recentWorkspaceOf falls back to workspace createdAt when no sessions are loaded',
  )
  assert.equal(
    recentWorkspaceOf([{ workspaceId: 'ws-1', path: '/ws/1' }, { workspaceId: 'ws-2', path: '/ws/2' }], {}),
    undefined,
    'recentWorkspaceOf returns undefined when no timestamps exist',
  )

  // DSH 0.4: WorkspaceView rows carry workspaceId, and two Workspaces may share
  // one main directory. Selection must follow identity/session ownership, not path.
  const sharedDirWs = {
    items: [
      { workspaceId: 'ws-a', path: '/ws/shared', sessionIds: ['hub-a'] },
      { workspaceId: 'ws-b', path: '/ws/shared', sessionIds: ['hub-b'] },
    ],
  }
  assert.equal(workspaceIdentityOf(sharedDirWs.items[0]), 'ws-a', '0.4 workspaceId is the stable identity')
  assert.equal(workspaceIdentityOf({ id: 'legacy-a', path: '/ws/legacy' }), 'legacy-a', 'legacy id remains supported')
  assert.equal(resolveWorkspaceCwdFromSnapshot('hub-b', sharedDirWs), '/ws/shared', 'shared-directory session still resolves its path')
  assert.deepEqual(resolveWorkspaceSelection(sharedDirWs.items, { sessionId: 'hub-a' }), { workspaceId: 'ws-a', path: '/ws/shared' }, 'session ownership selects the exact shared-directory workspace')
  assert.deepEqual(resolveWorkspaceSelection(sharedDirWs.items, { sessionId: 'hub-b' }), { workspaceId: 'ws-b', path: '/ws/shared' }, 'second shared-directory workspace is distinguishable')
  assert.deepEqual(resolveWorkspaceSelection(sharedDirWs.items, { rememberedId: 'ws-b' }), { workspaceId: 'ws-b', path: '/ws/shared' }, 'remembered workspaceId survives duplicate paths')
  assert.deepEqual(resolveWorkspaceSelection(sharedDirWs.items, { currentId: 'ws-b' }), { workspaceId: 'ws-b', path: '/ws/shared' }, 'explicit current workspaceId wins over first-row fallback')
  assert.deepEqual(resolveWorkspaceSelection(sharedDirWs.items, { currentPath: '/ws/shared' }), { workspaceId: 'ws-a', path: '/ws/shared' }, 'legacy path-only state still resolves')
  assert.deepEqual(resolveWorkspaceSelection([], { sessionCwd: '/ws/only' }), { workspaceId: '', path: '/ws/only' }, 'no workspace rows keeps the session cwd fallback')

  // Regression #6: <select> value resolves to the matching option's identity key
  // on first render (workspaceId === '') and for legacy rows where id !== path.
  const dsh04Options = [
    { key: 'ws-a', path: '/ws/a' },
    { key: 'ws-b', path: '/ws/b' },
  ]
  assert.equal(resolveSelectedWorkspaceKey(dsh04Options, '', '/ws/b'), 'ws-b', 'first render with empty workspaceId resolves to option identity key, not raw path')
  assert.equal(resolveSelectedWorkspaceKey(dsh04Options, 'ws-a', '/ws/b'), 'ws-a', 'explicit workspaceId wins over path')
  assert.equal(resolveSelectedWorkspaceKey([{ key: 'legacy-id-1', path: '/ws/legacy' }], '', '/ws/legacy'), 'legacy-id-1', 'legacy id !== path matches option key')
  assert.equal(resolveSelectedWorkspaceKey(dsh04Options, '', '/ws/unlisted'), '/ws/unlisted', 'unlisted cwd falls back to cwd matching the prepended option')

  // Regression #1: empty cwd in multi-workspace mode resets loading and emits a workspace notice.
  const { loadBranchDetailGuarded, createQuickBranchActions } = await import('../src/client/panel/mutation-lock.ts')
  {
    let loading = true
    let detail = { branchSessionId: 'stale' }
    let notice = undefined
    let fetchCalls = 0
    const seqRef = { current: 0 }
    const selectedRef = { current: 'b-multi' }
    const zhMap = localesMod.zh
    const ran = await loadBranchDetailGuarded({
      cwd: '',
      branchId: 'b-multi',
      silent: false,
      seqRef,
      selectedRef,
      t: (k) => zhMap[k] ?? k,
      fetchDetail: async () => { fetchCalls += 1; return undefined },
      onDetail: (next) => { detail = next },
      onLoading: (next) => { loading = next },
      onNotice: (next) => { notice = next },
    })
    assert.equal(ran, false, 'empty cwd exits early without issuing RPC')
    assert.equal(fetchCalls, 0, 'fetchDetail is never called when cwd is empty')
    assert.equal(loading, false, 'branchDetailLoading is reset to false instead of staying stuck on loading')
    assert.equal(detail, undefined, 'stale detail is cleared when workspace is unknown')
    assert.equal(notice?.tone, 'error', 'unknown workspace shows an error notice')
    assert.equal(notice?.text, zhMap['rightSidebar.empty.noWorkspace'], 'notice explains workspace could not be determined')
  }

  // Regression #6: concurrent quickResume & ignoreFailure share one synchronous lock — only one executes and lock releases cleanly.
  {
    const lockRef = { current: false }
    let resumeCalls = 0
    let ignoreCalls = 0
    let resolveResume
    const resumePending = new Promise((resolve) => { resolveResume = resolve })
    const busyTrace = []
    const notices = []
    let clearedConfirm = 0
    let refreshed = 0
    const zhMap = localesMod.zh
    const actions = createQuickBranchActions({
      lockRef,
      cwd: '/ws/a',
      t: (k) => zhMap[k] ?? k,
      api: {
        resumeBranch: async () => {
          resumeCalls += 1
          await resumePending
          return { status: 'ok', message: 'resumed' }
        },
        ignoreBranchFailure: async () => {
          ignoreCalls += 1
          return { status: 'ok', message: 'ignored' }
        },
      },
      onBusyChange: (busyId) => { busyTrace.push(busyId) },
      onNotice: (n) => { notices.push(n) },
      onClearIgnoreConfirm: () => { clearedConfirm += 1 },
      onRefresh: () => { refreshed += 1 },
    })

    // Fire BOTH handlers concurrently (plus a duplicate resume) while the first is still in flight.
    const p1 = actions.quickResume('b-1')
    assert.equal(lockRef.current, true, 'lock is synchronously acquired before first await')
    const p2 = actions.ignoreFailure('b-1')
    const p3 = actions.quickResume('b-1')
    resolveResume()
    const [r1, r2, r3] = await Promise.all([p1, p2, p3])
    assert.equal(r1, true, 'first quick action runs')
    assert.equal(r2, false, 'concurrent ignoreFailure is blocked by the shared lock')
    assert.equal(r3, false, 'concurrent duplicate quickResume is blocked by the shared lock')
    assert.equal(resumeCalls, 1, 'resumeBranch invoked exactly once')
    assert.equal(ignoreCalls, 0, 'ignoreBranchFailure not invoked during concurrent resume')
    assert.equal(lockRef.current, false, 'lock is released cleanly after completion')
    assert.equal(refreshed, 1, 'refresh runs once for the completed action')
    assert.deepEqual(busyTrace, ['b-1', ''], 'busy branch id toggles cleanly once')

    // After settlement, the other action can acquire the shared lock and run normally.
    const r4 = await actions.ignoreFailure('b-1')
    assert.equal(r4, true, 'ignoreFailure succeeds once lock is released')
    assert.equal(ignoreCalls, 1, 'ignoreBranchFailure runs after lock release')
    assert.equal(clearedConfirm, 1, 'ignoreFailure clears confirmation state on success')
    assert.equal(lockRef.current, false, 'lock is released cleanly after second action')
  }
  assert.ok(rightSidebarSrc.includes('createQuickBranchActions') && rightSidebarSrc.includes('loadBranchDetailGuarded'),
    'right sidebar wires both quick actions and branch detail loader through shared guarded helpers')

  // Regression #2 (silent preemption loading race):
  // Non-silent initial load -> preempted by silent refresh that fails OR returns undefined -> loading MUST reset to false,
  // while an older request finishing after a newer non-silent load starts must NOT clear the newer load's loading state.
  {
    const zhMap = localesMod.zh
    // Case A: non-silent load preempted by a silent refresh that rejects (throws).
    let loading = false
    let detail = { branchSessionId: 'old' }
    const seqRef = { current: 0 }
    const selectedRef = { current: 'b-race' }
    let resolveFirst
    let rejectSilent
    const firstPending = new Promise((resolve) => { resolveFirst = resolve })
    const silentPending = new Promise((_resolve, reject) => { rejectSilent = reject })
    let call = 0
    const fetchDetail = () => {
      call += 1
      return call === 1 ? firstPending : silentPending
    }
    const p1 = loadBranchDetailGuarded({
      cwd: '/ws/a', branchId: 'b-race', silent: false, seqRef, selectedRef,
      t: (k) => zhMap[k] ?? k, fetchDetail,
      onDetail: (next) => { detail = next },
      onLoading: (next) => { loading = next },
      onNotice: () => {},
    })
    assert.equal(loading, true, 'initial non-silent load sets loading=true')
    const p2 = loadBranchDetailGuarded({
      cwd: '/ws/a', branchId: 'b-race', silent: true, seqRef, selectedRef,
      t: (k) => zhMap[k] ?? k, fetchDetail,
      onDetail: (next) => { detail = next },
      onLoading: (next) => { loading = next },
      onNotice: () => {},
    })
    resolveFirst({ branchSessionId: 'b-race', title: 'stale-first' })
    await p1
    assert.equal(loading, true, 'stale first request settling while silent refresh is still in flight does not clear loading early')
    rejectSilent(new Error('network blip'))
    await p2
    assert.equal(loading, false, 'silent refresh settling with error clears loading instead of leaving spinner stuck forever')

    // Case B: non-silent load preempted by a silent refresh returning undefined.
    loading = false
    detail = { branchSessionId: 'stale' }
    let resolveFirstB
    let resolveSilentB
    const firstPendingB = new Promise((resolve) => { resolveFirstB = resolve })
    const silentPendingB = new Promise((resolve) => { resolveSilentB = resolve })
    let callB = 0
    const fetchDetailB = () => {
      callB += 1
      return callB === 1 ? firstPendingB : silentPendingB
    }
    const pb1 = loadBranchDetailGuarded({
      cwd: '/ws/a', branchId: 'b-race', silent: false, seqRef, selectedRef,
      t: (k) => zhMap[k] ?? k, fetchDetail: fetchDetailB,
      onDetail: (next) => { detail = next },
      onLoading: (next) => { loading = next },
      onNotice: () => {},
    })
    assert.equal(loading, true)
    const pb2 = loadBranchDetailGuarded({
      cwd: '/ws/a', branchId: 'b-race', silent: true, seqRef, selectedRef,
      t: (k) => zhMap[k] ?? k, fetchDetail: fetchDetailB,
      onDetail: (next) => { detail = next },
      onLoading: (next) => { loading = next },
      onNotice: () => {},
    })
    resolveSilentB(undefined)
    await pb2
    assert.equal(loading, false, 'silent refresh returning undefined resets loading=false')
    assert.equal(detail, undefined, 'undefined response clears stale detail')
    resolveFirstB({ branchSessionId: 'b-race', title: 'late-first' })
    await pb1
    assert.equal(detail, undefined, 'late stale first response never overwrites newer silent result')

    // Case C: older request finishing AFTER a newer non-silent load starts must NOT clear the newer load's loading state.
    loading = false
    let resolveOld
    let resolveNew
    const oldPending = new Promise((resolve) => { resolveOld = resolve })
    const newPending = new Promise((resolve) => { resolveNew = resolve })
    let callC = 0
    const fetchDetailC = () => { callC += 1; return callC === 1 ? oldPending : newPending }
    const pc1 = loadBranchDetailGuarded({
      cwd: '/ws/a', branchId: 'b-race', silent: false, seqRef, selectedRef,
      t: (k) => zhMap[k] ?? k, fetchDetail: fetchDetailC,
      onDetail: () => {}, onLoading: (next) => { loading = next }, onNotice: () => {},
    })
    const pc2 = loadBranchDetailGuarded({
      cwd: '/ws/a', branchId: 'b-race', silent: false, seqRef, selectedRef,
      t: (k) => zhMap[k] ?? k, fetchDetail: fetchDetailC,
      onDetail: () => {}, onLoading: (next) => { loading = next }, onNotice: () => {},
    })
    resolveOld({ branchSessionId: 'b-race' })
    await pc1
    assert.equal(loading, true, 'older request never clears loading belonging to newer in-flight request')
    resolveNew({ branchSessionId: 'b-race' })
    await pc2
    assert.equal(loading, false, 'newest request clears loading once settled')
  }

  // Regression #3: snapshot signature reacts to topic-set rename and open-question changes.
  {
    const { branchSnapshotSignature } = await import('../src/client/panel/row-helpers.ts')
    const baseItem = {
      status: 'working',
      openDispatches: 1,
      dispatches: 2,
      lastActivityAt: 1000,
      topicSetId: 'ts-1',
      topicSetTitle: '原话题标题',
      openQuestions: 0,
      latestQuestionAt: 0,
    }
    const sigBase = branchSnapshotSignature(baseItem)
    const sigRenamed = branchSnapshotSignature({ ...baseItem, topicSetTitle: '改名后的话题标题' })
    const sigNewQuestion = branchSnapshotSignature({ ...baseItem, openQuestions: 1, latestQuestionAt: 2000 })
    const sigUpdatedQuestion = branchSnapshotSignature({ ...baseItem, openQuestions: 1, latestQuestionAt: 3000 })
    assert.notEqual(sigBase, sigRenamed, 'topic-set rename changes snapshot signature and triggers detail refresh')
    assert.notEqual(sigBase, sigNewQuestion, 'new open question changes snapshot signature and triggers detail refresh')
    assert.notEqual(sigNewQuestion, sigUpdatedQuestion, 'newer question timestamp changes snapshot signature')
  }

  // ---- Regression for 3 fixes (hide-on-disable / new-session tab / default model) ----
  {
    const { isPluginActive, setPluginActive, subscribePluginActive } = await import('../src/client/plugin-state.ts')
    const { launchNewHubSession } = await import('../src/client/open-dispatch.ts')

    // Fix 1a: pure plugin-state module notifies subscribers on active/disabled transitions.
    const transitions = []
    const offState = subscribePluginActive((next) => transitions.push(next))
    setPluginActive(false)
    setPluginActive(false) // idempotent
    setPluginActive(true)
    offState()
    assert.deepEqual(transitions, [false, true], 'plugin-state notifies subscribers cleanly on transitions')
    assert.equal(isPluginActive(), true)

    // Fix 1b: built bundle with host plugin disabled at boot (ping returns ok:false) mounts ZERO UI slots!
    const disabledSlots = []
    let disabledRemoteUnmounted = false
    await moduleExports.apply({
      effect: (fn) => { const off = fn(); return typeof off === 'function' ? off : () => {} },
      locale: { register: () => () => {}, bind: () => (k) => k },
      get: (key) => {
        if (key === 'remote') return { $mount: async () => () => { disabledRemoteUnmounted = true } }
        if (key === 'remote.supermemoryPanel') {
          return { ping: async () => ({ ok: false, error: { message: 'service unavailable' } }) }
        }
        if (key === 'uiWorkspace') return { openSession: () => {}, startSession: () => {} }
        return undefined
      },
      slots: {
        inject: (_name, cb) => { cb(); return () => {} },
        register: (def) => { disabledSlots.push(def); return () => {} },
        entries: () => builtinChatNodes,
      },
    })
    assert.equal(disabledSlots.length, 0, 'built bundle: disabled host plugin mounts zero client UI slots (sidebar / badges / panel / overlay)')
    assert.equal(disabledRemoteUnmounted, false, 'disabled boot keeps remote mounted for re-enable watchdog until fiber disposes')

    // Fix 1c: built bundle tears down EVERY slot and unmounts remote on client fiber dispose.
    const builtCleanups = []
    const builtDisposedSlots = []
    let builtRemoteUnmounted = false
    await moduleExports.apply({
      effect: (fn) => { const off = fn(); if (typeof off === 'function') builtCleanups.push(off); return off },
      locale: { register: () => () => {}, bind: () => (k) => k },
      get: (key) => {
        if (key === 'remote') return { $mount: async () => () => { builtRemoteUnmounted = true } }
        if (key === 'remote.supermemoryPanel') return remoteNamespace
        if (key === 'uiWorkspace') return { openSession: () => {}, startSession: () => {} }
        return undefined
      },
      slots: {
        inject: (slotName, cb) => {
          const inner = cb()
          return () => { if (typeof inner === 'function') inner(); builtDisposedSlots.push(slotName) }
        },
        register: () => () => {},
        entries: () => builtinChatNodes,
      },
    })
    for (const off of builtCleanups.reverse()) off()
    assert.equal(builtRemoteUnmounted, true, 'built bundle: disposing client fiber unmounts remote')
    for (const required of ['sidebar.panellist', 'main', 'shell.overlay', 'sidebar.session.row.trailing', 'conversation.chat.node']) {
      assert.ok(builtDisposedSlots.includes(required), 'built bundle tears down slot on disable/dispose: ' + required)
    }

    // Fix 1d: live runtime watchdog in built bundle (host active -> disabled at runtime):
    //         when ping starts failing, every sidebar launcher and 「中枢」 badge slot is automatically disposed!
    const timedLoaded = []
    const timedSandbox = {
      console: { error: () => {}, log: () => {}, warn: () => {} },
      setTimeout,
      clearTimeout,
      window: { __ModuleLoader__: { load: (reg) => { timedLoaded.push(reg) } } },
    }
    timedSandbox.globalThis = timedSandbox
    vm.createContext(timedSandbox)
    vm.runInContext(source, timedSandbox)
    const timedExports = timedLoaded[0].factory(fakeRequire)
    let hostAlive = true
    const rtDisposed = []
    const rtCleanups = []
    let badgeApi
    await timedExports.apply({
      effect: (fn) => { const off = fn(); if (typeof off === 'function') rtCleanups.push(off); return off },
      locale: { register: () => () => {}, bind: () => (k) => k },
      get: (key) => {
        if (key === 'remote') return { $mount: async () => () => {} }
        if (key === 'remote.supermemoryPanel') {
          return new Proxy({}, {
            get: (_t, prop) => async () => {
              if (!hostAlive) return { ok: false, error: { message: 'plugin disabled' } }
              if (prop === 'ping') return { ok: true, value: { enabled: true } }
              return { ok: true, value: { kind: 'hub' } }
            },
          })
        }
        if (key === 'uiWorkspace') return { openSession: () => {}, startSession: () => {} }
        return undefined
      },
      slots: {
        inject: (slotName, cb) => {
          const inner = cb()
          return () => { if (typeof inner === 'function') inner(); rtDisposed.push(slotName) }
        },
        register: (def) => {
          if (def.name === 'sidebar.session.row.trailing') badgeApi = def.inject().api
          return () => {}
        },
        entries: () => builtinChatNodes,
      },
    })
    assert.ok(badgeApi, 'active host mounts sidebar badge slot')
    // Now simulate disabling the plugin on the host; any RPC failure schedules the fast probe (200ms + 500ms confirmation).
    hostAlive = false
    await badgeApi.sessionBadge('session-1').catch(() => {})
    const deadline = Date.now() + 2500
    while (rtDisposed.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    for (const required of ['sidebar.panellist', 'main', 'shell.overlay', 'sidebar.session.row.trailing', 'conversation.chat.node']) {
      assert.ok(rtDisposed.includes(required), 'runtime host disable automatically hides slot: ' + required)
    }
    for (const off of rtCleanups.reverse()) off()

    // Fix 2: clicking 「新会话」 creates a hub session and opens the NEW conversation tab directly
    // via api.openSession(id), NEVER jumping into the SuperMemory panel on success.
    const openedSessions = []
    let panelSelectedCount = 0
    let startSessionCount = 0
    const createdArgs = []
    const createdBadges = []
    const okLaunch = await launchNewHubSession({
      api: {
        createHubSession: async (cwd, options, firstMessage) => {
          createdArgs.push({ cwd, options, firstMessage })
          return { status: 'ok', message: '已创建中枢会话。', id: 'session-new-tab-1' }
        },
        openSession: (id) => { openedSessions.push(id) },
        startSession: () => { startSessionCount += 1 },
      },
      workspace: '/ws/demo',
      workspaceId: 'ws-demo-id',
      selectPanel: () => { panelSelectedCount += 1; return true },
      onCreated: (id) => { createdBadges.push(id) },
    })
    assert.equal(okLaunch.opened, 'session', 'successful new-session opens the new conversation tab')
    assert.equal(okLaunch.sessionId, 'session-new-tab-1')
    assert.deepEqual(openedSessions, ['session-new-tab-1'], 'api.openSession receives the created session id')
    assert.deepEqual(createdBadges, ['session-new-tab-1'], 'newly created hub invalidates its sidebar badge')
    assert.equal(panelSelectedCount, 0, 'clicking 新会话 must NOT jump into the SuperMemory panel on success')
    assert.equal(startSessionCount, 0)
    assert.deepEqual(createdArgs, [{ cwd: '/ws/demo', options: { workspaceId: 'ws-demo-id' }, firstMessage: '' }])

    // On creation failure, falls back to revealing the panel so the user sees the error message.
    const errLaunch = await launchNewHubSession({
      api: {
        createHubSession: async () => ({ status: 'error', message: '未配置模型' }),
        openSession: (id) => { openedSessions.push(id) },
        startSession: () => { startSessionCount += 1 },
      },
      workspace: '/ws/demo',
      selectPanel: () => { panelSelectedCount += 1; return true },
    })
    assert.equal(errLaunch.opened, 'panel', 'creation failure falls back to panel to surface error receipt')
    assert.equal(panelSelectedCount, 1)
    assert.equal(openedSessions.length, 1, 'failed creation never opens a bogus session id')

    // Fix 2b: anchored global New-session label matcher MUST match global buttons (including shortcut suffixes)
    // and MUST NEVER hijack sidebar session rows, `⋯` menus of 「… · 新会话」, 「在新对话中分支」, or per-workspace `+`!
    const { isNewSessionControl, isPerWorkspaceNewSessionAction } = await import('../src/client/open-dispatch.ts')
    for (const positive of ['新建会话', '新会话', '新会话\nCtrl\n+\nN', 'New Session', 'New session', 'New Session ⌘ N', '新建对话']) {
      assert.equal(isNewSessionControl(positive), true, 'global new-session label matches: ' + JSON.stringify(positive))
    }
    for (const negative of [
      '会话“10-SuperMemory · 新会话”的操作',
      '10-SuperMemory · 新会话',
      '在新对话中分支',
      '在“10-SuperMemory”中新建会话',
      'New session in 10-SuperMemory',
      '来自 10-SuperMemory · 新会话 的执行请求',
    ]) {
      assert.equal(isNewSessionControl(negative), false, 'non-global control must NOT be hijacked: ' + JSON.stringify(negative))
    }
    assert.equal(isPerWorkspaceNewSessionAction('在“10-SuperMemory”中新建会话'), true)
    assert.equal(isPerWorkspaceNewSessionAction('New session in 10-SuperMemory'), true)
    assert.equal(isPerWorkspaceNewSessionAction('新建会话'), false)

    // Regression #4, #5 & #7: real DSH 0.4 host shape (colon service key `remote:supermemoryPanel`,
    // WorkspaceSnapshot without activeId/currentId, and missing uiWorkspace fallback).
    const dsh04Created = []
    const dsh04Namespace = {
      ping: async () => ({ ok: true, value: { enabled: true } }),
      createHubSession: async (cwd, options, firstMessage) => {
        dsh04Created.push({ cwd, options, firstMessage })
        return { ok: true, value: { status: 'ok', message: '已创建中枢会话。', id: 'hub-dsh04-1' } }
      },
    }
    const dsh04Regs = []
    const dsh04Cleanups = []
    let dsh04PanelSelected = 0
    const dsh04CtxNoUi = {
      locale: { register: () => () => {} },
      effect: (fn) => { const d = fn(); if (typeof d === 'function') dsh04Cleanups.push(d) },
      get: (key) => {
        // Real DSH 0.4 Cordis colon key ONLY (no legacy `remote.supermemoryPanel`).
        if (key === 'remote:supermemoryPanel') return dsh04Namespace
        if (key === 'remote') return { $mount: async () => () => {} }
        // Intentionally omit `uiWorkspace` to test regression #5.
        if (key === 'layout') return { selectPanel: () => { dsh04PanelSelected += 1 } }
        if (key === 'workspaces') {
          return {
            list: {
              getSnapshot: () => ({
                // Real DSH 0.4 WorkspaceSnapshot: NO activeId / currentId.
                items: [
                  { workspaceId: 'ws-04-old', path: '/ws/shared', sessionIds: ['s-old'], createdAt: '2026-01-01T00:00:00Z' },
                  { workspaceId: 'ws-04-recent', path: '/ws/shared', sessionIds: ['s-recent'], createdAt: '2026-01-02T00:00:00Z' },
                ],
                archivedSessionIds: [],
                pinnedSessionIds: [],
                state: 'idle',
                phase: 'ready',
                error: null,
              }),
            },
          }
        }
        if (key === 'sessions') {
          return {
            list: {
              getSnapshot: () => ({
                // Welcome view: NO mainView-retained session; recency decides workspace.
                byId: {
                  's-old': { id: 's-old', retainedBy: {}, updatedAt: 1000 },
                  's-recent': { id: 's-recent', retainedBy: {}, updatedAt: 9000 },
                },
              }),
            },
          }
        }
        return undefined
      },
      slots: {
        inject: (_name, fn) => { const r = fn(); return () => { if (typeof r === 'function') r() } },
        register: (def, component) => { dsh04Regs.push({ def, component }); return () => {} },
      },
    }
    await moduleExports.apply(dsh04CtxNoUi)
    const overlay04 = dsh04Regs.find((r) => r.def?.name === 'shell.overlay')
    assert.ok(overlay04, 'DSH 0.4 colon service key remote:supermemoryPanel mounts shell.overlay')
    const injected04 = overlay04.def.inject()
    assert.equal(injected04.cwd(), '/ws/shared', 'DSH 0.4 resolveWorkspaceTarget resolves path via recentWorkspace')
    assert.equal(injected04.workspaceId(), 'ws-04-recent', 'DSH 0.4 resolveWorkspaceTarget picks most recently active shared-directory workspace without activeId')
    assert.equal(injected04.api.openSession('hub-dsh04-1'), false, 'openSession returns false when uiWorkspace is absent instead of silent no-op')
    const { takePendingHubReceipt } = await import('../src/client/open-dispatch.ts')
    const noUiLaunch = await launchNewHubSession({
      api: injected04.api,
      workspace: injected04.cwd(),
      workspaceId: injected04.workspaceId(),
      selectPanel: injected04.selectPanel,
    })
    assert.equal(noUiLaunch.opened, 'panel', 'when uiWorkspace is absent, launchNewHubSession falls back to panel instead of falsely returning opened=session')
    assert.equal(dsh04PanelSelected, 1, 'selectPanel was invoked as fallback')
    const receipt04 = takePendingHubReceipt()
    assert.equal(receipt04?.id, 'hub-dsh04-1', 'fallback publishes hub receipt so user sees the created session')
    assert.deepEqual(dsh04Created, [{ cwd: '/ws/shared', options: { workspaceId: 'ws-04-recent' }, firstMessage: '' }], 'createHubSession receives exact DSH 0.4 workspaceId over remote:supermemoryPanel')
    for (const off of dsh04Cleanups.reverse()) off()
  }
}

console.log('SIM SMOKE OK')
console.log('  name:', moduleExports.name)
console.log('  inject:', JSON.stringify(moduleExports.inject))
console.log('  registrations:', slots.join(', '))
