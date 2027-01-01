// Execute the real update component with deterministic hooks and RPC/timer stubs.
// This checks callbacks and state transitions; it does not claim browser rendering.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/client-bundle.js', import.meta.url), 'utf8')
const start = source.indexOf('    function SubscriptionUpdates() {')
const end = source.indexOf('    // ---------- 插件配置页组件 ----------', start)
assert.ok(start >= 0 && end > start, 'update component must be extractable')
const componentSource = source.slice(start, end)
// 控件助手（原生组件不可用时的兜底路径）随组件一起执行：本用例没有宿主 primitives，
// 走的正是 cgptPill / cgptChevron / cgptMode 的降级分支。
const helperStart = source.indexOf('    function cgptPill(props) {')
const helperEnd = source.indexOf('    function SubscriptionUpdates() {')
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'control helpers must be extractable')
const helperSource = source.slice(helperStart, helperEnd)
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
const initial = {
  runningVersion: '0.4.0', diskVersion: '0.4.0', latest: '0.4.0',
  autoUpdate: true, available: false, pendingRestart: false,
}

function harness(options = {}) {
  const hooks = [], pendingEffects = [], cleanups = [], timers = new Map(), calls = [], prompts = []
  let cursor = 0, tree, mutations = 0, intervalId = 0
  const handlers = { getUpdateState: () => ({ ...initial }), enterUpdatePage: () => ({}), ...options.handlers }
  const React = {
    useState(value) {
      const index = cursor++
      if (!hooks[index]) hooks[index] = { value }
      return [hooks[index].value, next => {
        hooks[index].value = typeof next === 'function' ? next(hooks[index].value) : next
        mutations++
      }]
    },
    useRef(value) {
      const index = cursor++
      if (!hooks[index]) hooks[index] = { current: value }
      return hooks[index]
    },
    useEffect(effect) {
      const index = cursor++
      if (!hooks[index]) { hooks[index] = true; pendingEffects.push(effect) }
    },
  }
  const h = (tag, props, ...children) => ({ tag, props: props || {}, children })
  const hList = (tag, props, children) => h(tag, props, ...children)
  const rpc = (method, args) => {
    calls.push({ method, args })
    try {
      assert.ok(handlers[method], `unexpected RPC: ${method}`)
      return Promise.resolve(handlers[method](args))
    } catch (error) { return Promise.reject(error) }
  }
  const confirm = message => { prompts.push(message); return options.confirm === true }
  const t = (key, values) => values ? `${key} ${JSON.stringify(values)}` : key
  const setInterval = (callback, ms) => { const id = ++intervalId; timers.set(id, { callback, ms }); return id }
  const clearInterval = id => { assert.ok(timers.delete(id), 'cleanup must remove its interval') }
  const Component = new Function('React', 'h', 'hList', 'cgptButton', 'rpc', 'confirm', 't', 'setInterval', 'clearInterval', 'NativeChevron', 'NativeSegmentedControl', 'NativeRiskConfirmation',
    `${helperSource}\n${componentSource}\nreturn SubscriptionUpdates;`)(React, h, hList, props => h('button', props, props.children), rpc, confirm, t, setInterval, clearInterval, null, null, null)
  function render() {
    cursor = 0
    tree = Component()
    while (pendingEffects.length) cleanups.push(pendingEffects.shift()())
    return tree
  }
  function nodes(node = tree) {
    if (node == null) return []
    if (Array.isArray(node)) return node.flatMap(nodes)
    if (typeof node !== 'object') return [node]
    return [node, ...node.children.flatMap(nodes)]
  }
  function button(key) {
    const result = nodes().find(node => node.tag === 'button' && node.props.key === key)
    assert.ok(result, `missing button ${key}`)
    return result.props
  }
  return {
    calls, prompts, timers, handlers, render, button,
    hasButton: key => nodes().some(node => node.tag === 'button' && node.props.key === key),
    text: () => nodes().filter(node => typeof node === 'string').join('\n'),
    mutations: () => mutations,
    count: method => calls.filter(call => call.method === method).length,
    poll: () => { for (const timer of timers.values()) timer.callback() },
    unmount: () => { for (const cleanup of cleanups.splice(0)) cleanup() },
  }
}

async function mounted(options) {
  const app = harness(options)
  app.render()
  await settle()
  app.render()
  assert.equal(app.count('enterUpdatePage'), 1, 'mount records page entry only once')
  assert.equal(app.timers.size, 1, 'mount starts exactly one polling interval')
  assert.equal([...app.timers.values()][0].ms, 15000)
  return app
}

let passed = 0
async function check(name, test) {
  await test()
  passed++
  console.log(`PASS ${name}`)
}
const available = { ...initial, latest: '0.5.0', available: true }

await check('canceling the check confirmation never installs', async () => {
  const app = await mounted({ handlers: { checkUpdate: () => available }, confirm: false })
  app.button('check').onClick()
  await settle(); app.render()
  assert.equal(app.count('checkUpdate'), 1)
  assert.equal(app.prompts.length, 1)
  assert.match(app.prompts[0], /0\.5\.0/)
  assert.equal(app.count('installUpdate'), 0)
  assert.ok(app.button('install'), 'available update remains reviewable after cancel')
  app.unmount()
})

await check('explicit confirmation installs once and shows restart state returned by host', async () => {
  const installed = { ...available, diskVersion: '0.5.0', pendingRestart: true, restartDirection: 'update' }
  const app = await mounted({ handlers: { checkUpdate: () => available, installUpdate: () => installed }, confirm: true })
  app.button('check').onClick()
  await settle(); app.render()
  assert.equal(app.prompts.length, 1)
  assert.equal(app.count('installUpdate'), 1)
  assert.match(app.text(), /ui.updatePendingRestart/)
  assert.match(app.text(), /0\.5\.0/)
  app.unmount()
})

await check('late check result after leaving the page cannot prompt, install, or update state', async () => {
  const pending = deferred()
  const app = await mounted({ handlers: { checkUpdate: () => pending.promise }, confirm: true })
  app.button('check').onClick()
  app.unmount()
  const before = app.mutations()
  assert.equal(app.timers.size, 0, 'unmount clears polling')
  pending.resolve(available)
  await settle()
  assert.equal(app.prompts.length, 0)
  assert.equal(app.count('installUpdate'), 0)
  assert.equal(app.mutations(), before, 'unmounted component must not set state')
})

await check('mode selection displays host response rather than an optimistic choice', async () => {
  const app = await mounted({ handlers: { setUpdateAuto: () => ({ ...initial, autoUpdate: true }) } })
  app.button('manual').onClick()
  await settle(); app.render()
  assert.deepEqual(app.calls.find(call => call.method === 'setUpdateAuto').args, { enabled: false })
  assert.equal(app.button('manual').checked, false, 'host still reports automatic mode')
  assert.equal(app.button('auto').checked, true)
  app.handlers.setUpdateAuto = () => ({ ...initial, autoUpdate: false })
  app.button('manual').onClick()
  await settle(); app.render()
  assert.equal(app.button('manual').checked, true, 'confirmed host manual mode is shown')
  assert.match(app.text(), /ui.updateModeManualDesc/)
  app.unmount()
})

await check('busy action rejects duplicate clicks and skips concurrent polling', async () => {
  const pending = deferred()
  const app = await mounted({ handlers: { checkUpdate: () => pending.promise } })
  const click = app.button('check').onClick
  click(); click()
  app.render()
  assert.equal(app.button('check').disabled, true)
  assert.equal(app.button('manual').disabled, true)
  const reads = app.count('getUpdateState')
  app.poll()
  assert.equal(app.count('checkUpdate'), 1)
  assert.equal(app.count('getUpdateState'), reads, 'polling must not race a busy action')
  pending.resolve(initial)
  await settle(); app.render()
  assert.equal(app.button('check').disabled, false)
  app.poll(); await settle()
  assert.equal(app.count('getUpdateState'), reads + 1, 'polling resumes after the action')
  app.unmount()
})

await check('old-host polling failure retains last known mode and version', async () => {
  const app = await mounted({ handlers: { getUpdateState: () => ({ ...initial, autoUpdate: false }) } })
  app.handlers.getUpdateState = () => Promise.reject(new Error('old host RPC unavailable'))
  app.poll(); await settle(); app.render()
  assert.match(app.text(), /ui.updateHostOutdated/)
  assert.match(app.text(), /0\.4\.0/)
  assert.equal(app.button('manual').checked, true, 'last host state survives failed polling')
  app.unmount()
  assert.equal(app.timers.size, 0)
})

await check('old host failing initial state lookup shows version-unavailable guidance', async () => {
  const app = await mounted({ handlers: { getUpdateState: () => Promise.reject(new Error('unknown RPC')) } })
  assert.match(app.text(), /ui.versionUnavailable/)
  assert.match(app.text(), /ui.updateHostOutdated/)
  assert.equal(app.prompts.length, 0)
  assert.equal(app.count('installUpdate'), 0)
  app.unmount()
})

await check('late polling result cannot overwrite a newer mode action', async () => {
  const pending = deferred()
  const app = await mounted({ handlers: { setUpdateAuto: () => ({ ...initial, autoUpdate: false }) } })
  app.handlers.getUpdateState = () => pending.promise
  app.poll()
  app.button('manual').onClick()
  await settle(); app.render()
  assert.equal(app.button('manual').checked, true)
  pending.resolve({ ...initial, autoUpdate: true, latest: '0.3.0' })
  await settle(); app.render()
  assert.equal(app.button('manual').checked, true, 'old poll must not undo the confirmed mode')
  assert.doesNotMatch(app.text(), /0\.3\.0/, 'old version data must not replace action response')
  app.unmount()
})

await check('late polling failure cannot replace a successful action with an old-host alert', async () => {
  const pending = deferred()
  const app = await mounted({ handlers: { setUpdateAuto: () => ({ ...initial, autoUpdate: false }) } })
  app.handlers.getUpdateState = () => pending.promise
  app.poll()
  app.button('manual').onClick()
  await settle(); app.render()
  pending.reject(new Error('obsolete polling failure'))
  await settle(); app.render()
  assert.equal(app.button('manual').checked, true)
  assert.doesNotMatch(app.text(), /ui.updateHostOutdated/)
  app.unmount()
})

await check('unknown latest version never claims the plugin is up to date', async () => {
  const app = await mounted({ handlers: { getUpdateState: () => ({ ...initial, latest: null }) } })
  assert.match(app.text(), /ui.updateErrorCheckFailed/)
  assert.match(app.text(), /ui.versionUnknown/)
  assert.doesNotMatch(app.text(), /ui.updateUpToDate/)
  app.unmount()
})

// 2026-10-13：宿主报「磁盘比运行中旧」时，界面不能替用户说「已回滚」——用户根本没点过回滚。
// 三分类：update（磁盘已是新版待重启）/ rollback（用户真回滚过）/ downgrade（磁盘被外部装成旧版）。
await check('磁盘被外部换成旧版时，结论行说「磁盘版本比运行中旧」，绝不说「已回滚」', async () => {
  const downgraded = { ...initial, runningVersion: '0.6.0', diskVersion: '0.5.0', latest: '0.6.0', pendingRestart: true, restartKind: 'downgrade' }
  const app = await mounted({ handlers: { getUpdateState: () => downgraded } })
  assert.match(app.text(), /ui\.updateDowngradePending/)
  assert.match(app.text(), /0\.5\.0/)
  assert.match(app.text(), /0\.6\.0/)
  assert.doesNotMatch(app.text(), /ui\.updateRolledBack/)
  assert.doesNotMatch(app.text(), /ui\.updatePendingRestart/)
  app.unmount()
})

await check('只有用户真回滚过（restartKind = rollback）才显示「已回滚到上一版」', async () => {
  const rolled = { ...initial, runningVersion: '0.6.0', diskVersion: '0.5.0', latest: '0.6.0', pendingRestart: true, restartKind: 'rollback' }
  const app = await mounted({ handlers: { getUpdateState: () => rolled } })
  assert.match(app.text(), /ui\.updateRolledBack/)
  assert.match(app.text(), /0\.5\.0/)
  assert.doesNotMatch(app.text(), /ui\.updateDowngradePending/)
  app.unmount()
})

await check('磁盘已比运行中旧时不摆「回滚到上一版」按钮（没有可回滚的对象，点了也没意义）', async () => {
  const downgraded = { ...initial, runningVersion: '0.6.0', diskVersion: '0.5.0', latest: '0.6.0', pendingRestart: true, restartKind: 'downgrade' }
  const app = await mounted({ handlers: { getUpdateState: () => downgraded } })
  assert.doesNotMatch(app.text(), /ui\.updateFallbackWhy/)
  assert.doesNotMatch(app.text(), /ui\.updateRollback$/)
  assert.doesNotMatch(app.text(), /ui\.updateRollback /)
  app.unmount()
})

await check('宿主还是旧版（只有 restartDirection）：按回滚记录现场判，判不出就说降级而不是回滚', async () => {
  const legacyProven = { ...initial, runningVersion: '0.6.0', diskVersion: '0.5.0', pendingRestart: true, restartDirection: 'rollback', holdVersion: '0.6.0' }
  const proven = await mounted({ handlers: { getUpdateState: () => legacyProven } })
  assert.match(proven.text(), /ui\.updateRolledBack/)
  proven.unmount()

  const legacyExternal = { ...initial, runningVersion: '0.6.0', diskVersion: '0.5.0', pendingRestart: true, restartDirection: 'rollback', holdVersion: null }
  const external = await mounted({ handlers: { getUpdateState: () => legacyExternal } })
  assert.match(external.text(), /ui\.updateDowngradePending/)
  assert.doesNotMatch(external.text(), /ui\.updateRolledBack/)
  external.unmount()
})

const hosted = { ...initial, latest: '0.5.0', available: true, managedByHost: true, officialAvailable: true, hostAuto: true, hostManagedGit: false, updateSource: 'self', updateSourceRequested: 'self', rollbackSupported: false, lastCheckAt: Date.now(), lastError: null, lastErrorKind: null, installOwner: { owner: 'self', reason: null, spec: '^1.0.0', selfUpdateAllowed: true } }

await check('宿主托管的 registry 默认自动更新：只读、无本地安装回滚按钮，可切换官方来源', async () => {
  const app = await mounted({ handlers: {
    getUpdateState: () => hosted,
    setUpdateSource: ({ source }) => ({ ...hosted, updateSource: source, updateSourceRequested: source, hostAuto: source === 'self' }),
  } })
  assert.match(app.text(), /ui\.updateAutoPending/)
  assert.match(app.text(), /ui\.updateAutoManaged/)
  assert.equal(app.hasButton('check'), false)
  assert.equal(app.hasButton('install'), false)
  assert.equal(app.hasButton('rollback'), false)
  assert.ok(app.button('official'), 'source switch must stay available')
  app.button('official').onClick(); await settle(); app.render()
  assert.deepEqual(app.calls.find(call => call.method === 'setUpdateSource').args, { source: 'official' })
  assert.match(app.text(), /ui\.updateSourceOfficialActive/)
  assert.equal(app.hasButton('check'), false)
  assert.equal(app.hasButton('install'), false)
  assert.equal(app.hasButton('rollback'), false)
  assert.ok(app.button('self'), 'switch back to plugin auto remains available')
  app.button('self').onClick(); await settle(); app.render()
  assert.equal(app.count('setUpdateSource'), 2)
  assert.equal(app.count('installUpdate'), 0)
  app.unmount()
})

await check('官方更新来源只保留来源切换与说明，不摆任何安装动作', async () => {
  const app = await mounted({ handlers: { getUpdateState: () => ({ ...hosted, updateSource: 'official', updateSourceRequested: 'official', hostAuto: false }) } })
  assert.match(app.text(), /ui\.updateSourceOfficialActive/)
  assert.match(app.text(), /ui\.updateSourceOfficialShort/)
  assert.equal(app.hasButton('check'), false)
  assert.equal(app.hasButton('install'), false)
  assert.equal(app.hasButton('rollback'), false)
  assert.ok(app.button('self'))
  app.unmount()
})

await check('固定 commit 的 Git 安装只读提示走 DSH 插件页，绝不抢写或回滚', async () => {
  const app = await mounted({ handlers: { getUpdateState: () => ({ ...hosted, hostAuto: false, hostManagedGit: true, available: false, latest: '0.5.0' }) } })
  assert.match(app.text(), /ui\.updateHostGitTitle/)
  assert.match(app.text(), /ui\.updateHostGitNotice/)
  assert.equal(app.hasButton('check'), false)
  assert.equal(app.hasButton('install'), false)
  assert.equal(app.hasButton('rollback'), false)
  assert.ok(app.button('official'))
  app.unmount()
})

await check('GitHub 钉死/包管理器归属：官方不可用并明确解释，顺带拦下本地安装按钮', async () => {
  const app = await mounted({ handlers: { getUpdateState: () => ({ ...initial, latest: '0.5.0', available: true, managedByHost: false, officialAvailable: false, hostAuto: false, hostManagedGit: false, updateSource: 'self', installOwner: { owner: 'package-manager', reason: 'pinned-source', selfUpdateAllowed: false, spec: 'github:songoao25/dsh-chatgpt-sub' } }) } })
  assert.match(app.text(), /ui\.updateSourcePinned/)
  assert.match(app.text(), /ui\.updateManagedByPackageManager/)
  assert.equal(app.hasButton('self'), false)
  assert.equal(app.hasButton('official'), false)
  assert.equal(app.hasButton('install'), false)
  assert.equal(app.hasButton('check'), true)
  app.unmount()
})

await check('DSH 托管的精确版本安装：全自动更新，绝不说成被 profile 钉死、只提示不覆盖', async () => {
  // 真实 profile 里 DSH 把依赖存成精确版本（如 "1.1.4"），自更新闸门会给出 selfUpdateAllowed=false。
  // 但 hostAuto 路由由 DSH updateBundle 负责更新，页面不能同时显示「不能覆盖」和「自动更新」。
  const pinned = { ...hosted, runningVersion: '1.1.4', diskVersion: '1.1.4', latest: '1.1.4', available: false, installOwner: { owner: 'package-manager', reason: 'pinned-version', spec: '1.1.4', selfUpdateAllowed: false } }
  const upToDate = await mounted({ handlers: { getUpdateState: () => pinned } })
  assert.match(upToDate.text(), /ui\.updateUpToDate/)
  assert.match(upToDate.text(), /ui\.updateAutoManaged/)
  assert.doesNotMatch(upToDate.text(), /ui\.updateManagedByPackageManager/)
  assert.doesNotMatch(upToDate.text(), /ui\.updateSourcePinned/)
  assert.equal(upToDate.hasButton('check'), false)
  assert.equal(upToDate.hasButton('install'), false)
  upToDate.unmount()

  const newer = await mounted({ handlers: { getUpdateState: () => ({ ...pinned, latest: '1.1.5', available: true }) } })
  assert.match(newer.text(), /ui\.updateAutoPending/)
  assert.match(newer.text(), /ui\.updateAutoManaged/)
  assert.doesNotMatch(newer.text(), /ui\.updateManagedByPackageManager/)
  assert.doesNotMatch(newer.text(), /ui\.updateSourcePinned/)
  newer.unmount()
})

console.log(`${passed} update component behavior checks passed`)
