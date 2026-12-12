import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

// Optional real-package integration: no replacement Cordis/credential/settings/React implementation.
// Run explicitly: DSH_RC_RUNTIME_ROOT=artifacts/multi-account/compat-rc1/node_modules node tests/test-rc-runtime.mjs
if (!process.env.DSH_RC_RUNTIME_ROOT) {
  console.log('SKIP optional compatibility: set DSH_RC_RUNTIME_ROOT to isolated real DSH node_modules')
} else {
  await main()
}

async function main() {
  const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const modules = resolve(process.env.DSH_RC_RUNTIME_ROOT)
  const entryRoot = resolve(project, process.env.DSH_RC_ENTRY_ROOT || 'src')
  const builtEntry = !existsSync(join(entryRoot, 'host.js'))
  const hostEntry = join(entryRoot, builtEntry ? 'index.js' : 'host.js')
  const clientEntry = join(entryRoot, builtEntry ? 'client.js' : 'client-bundle.js')
  const output = dirname(modules)
  assert.ok(existsSync(join(modules, '@deepseek-ai/cordis/package.json')), 'runtime root must contain real packages')
  const version = JSON.parse(readFileSync(join(modules, '@deepseek-ai/dsh-credentials-local/package.json'))).version
  assert.match(version, /^0\.2\.2-rc\.[1-5]$/)
  const names = ['cordis', 'dsh-credentials', 'dsh-credentials-local', 'dsh-config-editor', 'dsh-settings', 'dsh-app-boot', 'dsh-agent-default-model', 'dsh-llm', 'dsh-llm-pi-ai', 'dsh-client-ui-slots', 'dsh-client-ui-renderer', 'dsh-client-ui-cordis', 'dsh-client-ui-session', 'dsh-client-store', 'dsh-launch-environment']
  const versions = {}
  for (const name of names) {
    const pkg = JSON.parse(readFileSync(join(modules, '@deepseek-ai', name, 'package.json')))
    versions[pkg.name] = pkg.version
    assert.equal(pkg.version, name === 'cordis' ? '4.1.0' : version, 'real package version mismatch: ' + name)
  }
  for (const name of ['react', 'react-dom', 'react-test-renderer']) {
    versions[name] = JSON.parse(readFileSync(join(modules, name, 'package.json'))).version
    assert.equal(versions[name], '18.3.1')
  }
  for (const [name, expected] of [['@deepseek-ai/cordis-plugin-timer', '1.2.0'], ['zustand', '4.5.7'], ['immer', '10.1.1']]) {
    versions[name] = JSON.parse(readFileSync(join(modules, name, 'package.json'))).version
    assert.equal(versions[name], expected)
  }
  const run = mkdtempSync(join(output, 'run-'))
  const home = join(run, 'home'), data = join(run, 'plugin-data')
  mkdirSync(data, { recursive: true })
  const report = { status: 'running', runtime: version, node: process.version, command: 'DSH_RC_ENTRY_ROOT=' + entryRoot + ' DSH_RC_RUNTIME_ROOT=' + modules + ' node tests/test-rc-runtime.mjs', versions, run, startedAt: new Date().toISOString(), checks: [], boundary: { real: ['Cordis Context/Loader/Include', 'LocalCredentialProvider', 'ConfigEditor/SettingsForms', 'llm-pi-ai adapter registry', 'AgentDefaultModelConfig', 'rc Client SlotRegistry/renderer', 'React18 hooks/render'], fixtures: ['webServer registration transport', 'shell (throws if OAuth invoked)', 'locale/browser document', 'OpenAI fetch (synthetic only)'], notVerified: ['complete desktop/Electron host', 'full Web browser interactive account page (rc1 CLI/HTML/RPC has a separate probe)', 'real OpenAI authorization or network', 'existing-session model state'] } }
  report.entryPaths = { host: hostEntry, client: clientEntry }
  report.sources = Object.fromEntries([hostEntry, clientEntry, join(entryRoot, 'account-storage.js'), join(entryRoot, 'accounts.js')].map(path => [path, createHash('sha256').update(readFileSync(path)).digest('hex')]))
  const load = name => import(pathToFileURL(join(modules, name, 'lib/index.js')).href)
  const runtimeRequire = createRequire(join(modules, '__compat_entry__.cjs'))
  const originalFetch = globalThis.fetch
  const savedEnv = { ...process.env }
  const originalWindow = globalThis.window, originalDocument = globalThis.document, originalAlert = globalThis.alert
  Object.assign(process.env, { DSH_HOME: home, DSH_CHATGPT_DATA_DIR: data, DSH_CHATGPT_BIND_FILE: join(data, 'siwc-bind.json'), DSH_CHATGPT_OLD_BIND_FILE: join(data, 'codex-bind.json'), DSH_CHATGPT_AUTH: join(run, 'absent-codex-auth.json'), DSH_CHATGPT_SELF_UPDATE: 'off', DSH_CHATGPT_CODEX_QUOTA_KEEP: 'off' })
  const calls = [], blocked = []
  let currentHandler, ctx, clientCtx, tree
  const synthetic = n => 'rc-compat-synthetic-' + n
  const modelList = [{ id: 'gpt-5.4', name: 'GPT 5.4' }, { id: 'gpt-5.5', name: 'GPT 5.5' }]
  const rpc = async (method, args, verb) => {
    assert.equal(typeof currentHandler, 'function', 'plugin must register its real HTTP handler')
    const req = Readable.from(args === undefined ? [] : [Buffer.from(JSON.stringify(args))])
    req.url = '/_dsh/dsh-chatgpt-sub/' + method
    req.method = verb || (args === undefined ? 'GET' : 'POST')
    req.headers = {}
    let status, body
    await currentHandler(req, { writeHead(code) { status = code }, end(value) { body = value }, setHeader() {} })
    return { status, body: JSON.parse(body) }
  }
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input?.url || input)
    if (url.startsWith('/_dsh/dsh-chatgpt-sub/')) {
      const response = await rpc(url.split('/').at(-1), options.body ? JSON.parse(options.body) : undefined, options.method)
      return Response.json(response.body, { status: response.status })
    }
    if (url === 'https://auth.openai.com/api/accounts/oauth/token') {
      const form = new URLSearchParams(options.body)
      assert.equal(form.get('grant_type'), 'refresh_token')
      assert.equal(form.get('refresh_token'), synthetic('refresh-1'))
      calls.push({ kind: 'refresh', clientId: form.get('client_id') })
      return Response.json({ access_token: synthetic('rotated-1'), refresh_token: synthetic('next-refresh-1'), expires_in: 7200, scope: 'openid chatgpt.tokens.use.direct' })
    }
    if (url === 'https://api.openai.com/v1/models') {
      const auth = new Headers(options.headers).get('authorization')
      assert.ok([synthetic('rotated-1'), synthetic('access-2')].some(token => auth === 'Bearer ' + token))
      calls.push({ kind: 'models', account: auth.endsWith('rotated-1') ? 'acct-1' : 'acct-2' })
      return Response.json({ object: 'list', data: modelList })
    }
    if (url.startsWith('https://registry.npmjs.org/dsh-chatgpt-sub')) return Response.json({ version: '0.0.0-compat' })
    blocked.push(url)
    throw new Error('unexpected external request blocked by compatibility fixture: ' + url)
  }
  const check = (name, detail) => { report.checks.push({ name, status: 'passed', detail }); console.log('PASS ' + version + ' ' + name) }
  const waitFor = async (fn, description) => {
    const until = Date.now() + 30000
    let last
    while (Date.now() < until) {
      last = await fn()
      if (last) return last
      await new Promise(done => setTimeout(done, 50))
    }
    throw new Error('timed out: ' + description)
  }
  try {
    const { boot, initProfile, readProfilePatches } = await load('@deepseek-ai/dsh-app-boot')
    const { createLaunchEnvironmentSnapshot } = await load('@deepseek-ai/dsh-launch-environment')
    const profileDir = join(home, 'profiles', 'compat')
    initProfile(profileDir, [])
    const profile = { name: 'compat', dir: profileDir, home, patchPath: join(profileDir, 'cordis.patch.yml'), installAnchor: join(output, 'package.json'), cwd: run, startedBundles: [], overlays: [] }
    const entries = [
      ['credentials-local', '@deepseek-ai/dsh-credentials-local', { dshHome: home, watch: false }],
      ['timer', '@deepseek-ai/cordis-plugin-timer', {}],
      ['config-editor', '@deepseek-ai/dsh-config-editor', {}],
      ['settings', '@deepseek-ai/dsh-settings', {}],
      ['llm', '@deepseek-ai/dsh-llm', {}],
      ['llm-pi-ai', '@deepseek-ai/dsh-llm-pi-ai', { providers: {} }],
      ['agent-default-model', '@deepseek-ai/dsh-agent-default-model', { provider: 'baseline', model: 'baseline' }],
    ].map(([id, name, config]) => ({ id, name: pathToFileURL(join(modules, name, 'lib/index.js')).href, config }))
    writeFileSync(profile.patchPath, JSON.stringify([{ insert: entries }]))
    const base = join(run, 'cordis.json'); writeFileSync(base, '[]')
    const bootServices = async () => {
      const root = await boot('rc-runtime-compat', base, readProfilePatches('rc-runtime-compat', profile), root => {
        root.provide('profileContext', profile)
        root.provide('launchEnvironment', createLaunchEnvironmentSnapshot([{ source: 'process', values: { DSH_HOME: home } }]))
        root.provide('shell', { open() { throw new Error('OAuth shell is outside this synthetic fixture') } })
        root.provide('connection', {})
        root.provide('webServer', { register(route) { currentHandler = route.handler; return () => { if (currentHandler === route.handler) currentHandler = null } } })
      })
      for (const entry of root.loader.entries()) assert.equal(entry.fiber?.state, 2, 'real service inactive: ' + entry.id)
      return root
    }
    ctx = await bootServices()
    check('real Cordis boot', { entries: [...ctx.loader.entries()].map(entry => entry.id) })
    const { accountNames, createAccountIndex, upsertAccountEntry } = await import(pathToFileURL(join(entryRoot, 'accounts.js')).href)
    let index = createAccountIndex()
    for (const n of [1, 2]) {
      const id = 'acct-' + n, names = accountNames(id, { dataDir: data })
      index = upsertAccountEntry(index, id, { displayName: 'Synthetic ' + n })
      const session = { version: 1, clientId: 'oaiapp_synthetic_' + n, hostId: 'synthetic-install-host', issuer: 'https://auth.openai.com', subject: 'synthetic-user-' + n, email: 'synthetic' + n + '@example.invalid', plan: 'plus', accessToken: synthetic('access-' + n), refreshToken: synthetic('refresh-' + n), expiresAt: Date.now() + (n === 1 ? -1000 : 7200000), scopes: ['openid', 'chatgpt.tokens.use.direct'], savedAt: new Date().toISOString() }
      await ctx.credentials.modifyRecord(names.sessionKey, () => ({ kind: 'grant', payload: session }))
      assert.deepEqual((await ctx.credentials.readRecord(names.sessionKey)).payload, session)
      writeFileSync(names.bindFile, JSON.stringify({ version: 2, bound: true, boundAt: new Date().toISOString(), routeOwned: true, credentialManaged: true, email: session.email, subject: session.subject, plan: 'plus', clientId: session.clientId, hostId: session.hostId, models: modelList, modelCatalogVersion: 2, defaultModel: 'gpt-5.4' }))
    }
    writeFileSync(join(data, 'accounts.json'), JSON.stringify(index))
    check('real credential grant record write/read', { records: await ctx.credentials.listRecords() })
    const host = await import(pathToFileURL(hostEntry).href + '?rc-runtime=' + Date.now())
    const installHost = async () => {
      const fiber = await ctx.plugin(host.default, {})
      assert.equal(fiber.state, 2)
      return waitFor(async () => {
        const result = await rpc('getCodexBridgeStatus')
        report.lastStatus = result.body
        return result.body.accounts?.length === 2 && result.body.accounts.every(account => account.ok && account.routeConfigured) ? result.body : false
      }, 'both real account routes become healthy')
    }
    let status = await installHost()
    assert.equal(calls.filter(call => call.kind === 'refresh').length, 1)
    assert.equal((await ctx.credentials.readRecord('chatgpt-sub/session')).payload.refreshToken, synthetic('next-refresh-1'))
    assert.equal((await ctx.credentials.resolve('CHATGPT_SIWC_TOKEN')).value, synthetic('rotated-1'))
    assert.equal((await ctx.credentials.resolve('CHATGPT_SIWC_TOKEN_2')).value, synthetic('access-2'))
    assert.equal(JSON.parse(readFileSync(join(data, 'siwc-session.json'))).accessToken, synthetic('rotated-1'))
    check('plugin real refresh + durable session + credential refs', { refreshCount: 1, accounts: status.accounts.map(account => ({ id: account.id, providerId: account.providerId, tokenRef: account.tokenRef, ok: account.ok })) })
    const providers = () => ctx.settings.describe().find(section => section.ns === 'llm-pi-ai').value.providers
    const verifyRoutes = async () => {
      const routes = providers()
      assert.deepEqual(Object.keys(routes).sort(), ['chatgpt-siwc', 'chatgpt-siwc-2'])
      assert.notEqual(routes['chatgpt-siwc'].baseURL, routes['chatgpt-siwc-2'].baseURL)
      for (const [id, ref] of [['chatgpt-siwc', 'CHATGPT_SIWC_TOKEN'], ['chatgpt-siwc-2', 'CHATGPT_SIWC_TOKEN_2']]) {
        const route = routes[id]
        assert.equal(route.api, 'openai-responses'); assert.equal(route.apiKeyEnv, ref)
        assert.match(route.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/v1$/)
        assert.equal(route.transport, 'sse'); assert.equal(route.compat.supportsStrictMode, true)
        assert.ok(ctx.llm.listProviders().some(provider => provider.id === id))
        assert.deepEqual((await ctx.llm.listModels(id)).map(model => model.id), modelList.map(model => model.id))
      }
      return routes
    }
    let routes = await verifyRoutes()
    check('real SettingsForms profile + llm-pi-ai adapter shape', { providers: Object.keys(routes), credentialReferences: Object.values(routes).map(route => route.apiKeyEnv) })
    for (const [provider, own, other] of [['chatgpt-siwc', 'rotated-1', 'access-2'], ['chatgpt-siwc-2', 'access-2', 'rotated-1']]) {
      const good = await originalFetch(routes[provider].baseURL + '/models', { headers: { authorization: 'Bearer ' + synthetic(own) } })
      assert.equal(good.status, 200); await good.arrayBuffer()
      const wrong = await originalFetch(routes[provider].baseURL + '/models', { headers: { authorization: 'Bearer ' + synthetic(other) } })
      assert.equal(wrong.status, 401); await wrong.arrayBuffer()
    }
    check('real localhost per-account proxies reject crossed credentials', { correctStatus: 200, crossedStatus: 401 })
    assert.equal((await rpc('setAccountDefaultModel', { accountId: 'acct-2', model: 'gpt-5.5' })).body.ok, true)
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'baseline', model: 'baseline' })
    assert.equal((await rpc('setDefaultAccount', { accountId: 'acct-2' })).body.ok, true)
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'chatgpt-siwc-2', model: 'gpt-5.5' })
    assert.equal((await rpc('renameAccount', { accountId: 'acct-2', displayName: 'RC real renamed' })).body.ok, true)
    assert.equal(providers()['chatgpt-siwc-2'].displayName, 'ChatGPT · RC real renamed')
    check('real RPC default model and rename persisted through ConfigEditor', ctx.agentDefaultModel.currentSelection())
    status = (await rpc('getCodexBridgeStatus')).body
    for (const secret of ['access-1', 'rotated-1', 'access-2', 'refresh-1', 'next-refresh-1', 'refresh-2'].map(synthetic)) assert.ok(!JSON.stringify(status).includes(secret))
    check('status contains no synthetic access/refresh secrets')

    // Execute the shipped rc browser module factory with real React, Cordis and SlotCore.
    // Only browser DOM/locale seams are fixtures; primitives intentionally absent.
    const { Context } = await load('@deepseek-ai/cordis')
    const slotsModule = await load('@deepseek-ai/dsh-client-ui-slots')
    const React = runtimeRequire('react'), TestRenderer = runtimeRequire('react-test-renderer')
    const intervals = new Set(), storage = new Map()
    const browser = { navigator: { languages: ['en'] }, localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) }, setTimeout, clearTimeout, setInterval: (fn, ms) => { const handle = setInterval(fn, ms); intervals.add(handle); return handle }, clearInterval: handle => { clearInterval(handle); intervals.delete(handle) }, addEventListener() {}, removeEventListener() {} }
    const documentFixture = { querySelector: () => null, createElement: () => ({ setAttribute() {}, dataset: {} }), head: { appendChild() {} } }
    globalThis.window = browser; globalThis.document = documentFixture; globalThis.alert = text => { throw new Error('unexpected UI alert: ' + text) }
    let rendererPlugin
    browser.__ModuleLoader__ = { load({ factory }) { rendererPlugin = factory(name => name === '@deepseek-ai/cordis' ? { Context, ...(runtimeCordis) } : name === '@deepseek-ai/dsh-client-ui-slots' ? slotsModule : runtimeRequire(name)) } }
    const runtimeCordis = await load('@deepseek-ai/cordis')
    vm.runInNewContext(readFileSync(join(modules, '@deepseek-ai/dsh-client-ui-renderer/lib/client.js'), 'utf8'), { window: browser, console, queueMicrotask, setTimeout, clearTimeout }, { filename: 'real-rc-ui-renderer.js' })
    clientCtx = new Context()
    clientCtx.provide('locale', {})
    const rendererFiber = await clientCtx.plugin(rendererPlugin)
    assert.equal(rendererFiber.state, 2)
    const emptySessions = Object.freeze({ phase: 'ready', byId: {}, ids: [] })
    clientCtx.provide('sessions', { list: { getSnapshot: () => emptySessions, subscribe: () => () => {} } })
    clientCtx.provide('remote', { $on: () => () => {} })
    clientCtx.provide('remoteAccess', { source: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }) })
    const storeModule = await load('@deepseek-ai/dsh-client-store')
    let sessionPlugin
    browser.__ModuleLoader__ = { load({ factory }) { sessionPlugin = factory(name => name === '@deepseek-ai/cordis' ? runtimeCordis : name === '@deepseek-ai/dsh-client-store' ? storeModule : name === '@deepseek-ai/dsh-client-ui-slots' ? slotsModule : runtimeRequire(name)) } }
    vm.runInNewContext(readFileSync(join(modules, '@deepseek-ai/dsh-client-ui-session/lib/client.js'), 'utf8'), { window: browser, console, queueMicrotask }, { filename: 'real-rc-ui-session.js' })
    const sessionFiber = await clientCtx.plugin(sessionPlugin)
    assert.equal(sessionFiber.state, 2)
    report.boundary.real.push('official ui-session apply installs session/session-maybe scope adapter')
    report.boundary.fixtures.push('empty sessions controller and remote event/access transport')
    let view = 'detail'
    await clientCtx.plugin({ name: 'compat-slot-owner', inject: ['slots'], apply(owner) { owner.slots.register({ name: 'root', children: { 'plugins.bundle.config': { kind: 'keyed', scope: 'root' } } }, props => props.renderSlot('plugins.bundle.config', { view }, { entryKey: 'dsh-chatgpt-sub' })) } })
    const { LOCALES } = await import(pathToFileURL(join(project, 'src/locales.js')).href)
    const { createLanguageRuntime } = await import(pathToFileURL(join(project, 'src/language-runtime.js')).href)
    const clientSource = readFileSync(clientEntry, 'utf8').replace('/*__LOCALES__*/{}', JSON.stringify(LOCALES)).replace('/*__LANGUAGE_RUNTIME__*/', createLanguageRuntime.toString())
    const clientModule = { exports: {} }
    const requireClient = name => { if (name === 'react') return React; throw new Error('optional primitives intentionally unavailable') }
    browser.__ModuleLoader__ = { load({ factory }) { clientModule.exports = factory(requireClient) } }
    vm.runInNewContext(clientSource, { module: clientModule, require: requireClient, window: browser, document: documentFixture, fetch: globalThis.fetch, AbortController, console, setTimeout: browser.setTimeout, clearTimeout: browser.clearTimeout, setInterval: browser.setInterval, clearInterval: browser.clearInterval, alert: globalThis.alert }, { filename: clientEntry })
    const clientFiber = await clientCtx.plugin(clientModule.exports)
    assert.equal(clientFiber.state, 2)
    await TestRenderer.act(async () => { tree = TestRenderer.create(clientCtx.slots.renderSlot('root', {})); await new Promise(done => setTimeout(done, 30)) })
    const cards = tree.root.findAll(node => node.type === 'article' && node.props['data-account-id'])
    assert.equal(cards.length, 2)
    assert.deepEqual(cards.map(card => card.props['data-account-id']).sort(), ['acct-1', 'acct-2'])
    assert.ok(tree.root.findAllByType('select').length >= 3)
    assert.ok(JSON.stringify(tree.toJSON()).includes('RC real renamed'))
    writeFileSync(join(run, 'client-render.json'), JSON.stringify(tree.toJSON(), null, 2))
    check('real React18 hooks rendered account page through official rc SlotRegistry and UiSession', { accountCards: cards.length, fallbackSelects: tree.root.findAllByType('select').length, primitives: 'absent by fixture' })
    await TestRenderer.act(async () => { tree.unmount() }); tree = null
    await clientCtx.fiber.dispose(); clientCtx = null
    assert.equal(intervals.size, 0)
    await ctx.fiber.dispose(); ctx = null
    check('dispose releases real Cordis services and client polling')
    ctx = await bootServices()
    assert.equal((await ctx.credentials.readRecord('chatgpt-sub/session')).payload.accessToken, synthetic('rotated-1'))
    assert.equal((await ctx.credentials.resolve('CHATGPT_SIWC_TOKEN_2')).value, synthetic('access-2'))
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'chatgpt-siwc-2', model: 'gpt-5.5' })
    status = await installHost()
    await verifyRoutes()
    assert.equal(status.defaultAccountId, 'acct-2')
    assert.equal(status.accounts.find(account => account.id === 'acct-2').displayName, 'RC real renamed')
    assert.equal(status.accounts.find(account => account.id === 'acct-2').defaultModel, 'gpt-5.5')
    assert.equal(calls.filter(call => call.kind === 'refresh').length, 1)
    check('dispose/reboot restores records refs two routes default model and name', { defaultAccount: status.defaultAccountId, refreshCountAfterRestart: 1 })
    assert.deepEqual(blocked, [])
    report.status = 'passed'
  } catch (error) {
    report.status = 'failed'; report.error = { message: error.message, stack: error.stack }
    throw error
  } finally {
    if (tree) tree.unmount()
    if (clientCtx) await clientCtx.fiber.dispose()
    if (ctx) await ctx.fiber.dispose()
    globalThis.fetch = originalFetch; globalThis.window = originalWindow; globalThis.document = originalDocument; globalThis.alert = originalAlert
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]
    Object.assign(process.env, savedEnv)
    report.finishedAt = new Date().toISOString(); report.network = { mockedCalls: calls, blockedUnexpected: blocked, realOpenAIRequests: 0 }
    writeFileSync(join(run, 'result.json'), JSON.stringify(report, null, 2))
    writeFileSync(join(output, 'latest-result.json'), JSON.stringify(report, null, 2))
    console.log(report.status.toUpperCase() + ' real-service compatibility ' + version + ': ' + join(run, 'result.json'))
  }
}
