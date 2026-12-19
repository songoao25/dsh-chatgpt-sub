// dsh-chatgpt-sub — per-plugin outbound proxy option (direct / system / custom port)
//
// Locks the contract the plugin page exposes:
//   1) validation & persistence of direct/system/custom proxy preferences;
//   2) system proxy parsing (Windows WinINET + macOS scutil) and env fallback;
//   3) real HTTP requests actually go through the selected proxy, and a live switch applies
//      to the next request;
//   4) host RPC getProxyState/setProxyConfig, and every plugin outbound call gets the
//      per-request dispatcher (no bare fetch left in host.js).
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createOutboundProxy, validateProxyConfigInput, formatCustomProxyUrl,
  buildPolicy, routeForUrl, parseRegQuery, parseProxyServer, parseMacProxy,
  bypassesProxy, sanitizeProxyUrl, normalizeProxyUrl, readProxyConfig,
} from '../src/outbound-proxy.js'
import { startResponsesProxy } from '../src/proxy.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const nativeFetch = globalThis.fetch

function listen(server) {
  return new Promise(function (resolve, reject) {
    server.on('error', reject)
    server.listen(0, '127.0.0.1', function () { resolve(server.address().port) })
  })
}

function close(server) {
  return new Promise(function (resolve) {
    server.closeAllConnections && server.closeAllConnections()
    server.close(function () { resolve() })
  })
}

// ---------- 1. pure validation / URL / bypass ----------
{
  assert.deepEqual(validateProxyConfigInput({ mode: 'custom', host: '127.0.0.1', port: '7890' }), {
    ok: true, config: { mode: 'custom', host: '127.0.0.1', port: 7890 },
  })
  assert.equal(validateProxyConfigInput({ mode: 'custom', host: '127.0.0.1', port: 7890 }).config.port, 7890)
  assert.equal(validateProxyConfigInput({ mode: 'custom', host: '[::1]', port: 7890 }).config.host, '::1')
  assert.equal(formatCustomProxyUrl('::1', 7890), 'http://[::1]:7890')
  for (const bad of ['0', '65536', '-1', 'abc', '7890x', '', null]) {
    const result = validateProxyConfigInput({ mode: 'custom', host: '127.0.0.1', port: bad })
    assert.equal(result.ok, false, 'invalid port rejected: ' + String(bad))
    assert.equal(result.error.code, 'proxy.invalid-port')
  }
  for (const badHost of ['http://127.0.0.1', 'a b', 'a/b', 'user@host', '']) {
    const result = validateProxyConfigInput({ mode: 'custom', host: badHost, port: 7890 })
    assert.equal(result.ok, false, 'invalid host rejected: ' + badHost)
    assert.equal(result.error.code, 'proxy.invalid-host')
  }
  assert.equal(validateProxyConfigInput({ mode: 'nope' }).error.code, 'proxy.invalid-mode')
  assert.equal(validateProxyConfigInput({ mode: 'direct' }).config.port, null)
  assert.equal(sanitizeProxyUrl('http://user:secret@127.0.0.1:7890/'), 'http://127.0.0.1:7890')
  assert.equal(normalizeProxyUrl('127.0.0.1:7890'), 'http://127.0.0.1:7890')
  assert.equal(normalizeProxyUrl('socks5://127.0.0.1:1080'), null)
  assert.equal(bypassesProxy('localhost;127.*;*.local;10.0.0.0/8;.example.com', new URL('http://127.0.0.1:9/')), true)
  assert.equal(bypassesProxy('localhost;127.*;*.local;10.0.0.0/8;.example.com', new URL('http://api.example.com/')), true)
  assert.equal(bypassesProxy('localhost;127.*;*.local;10.0.0.0/8;.example.com', new URL('http://api.openai.com/')), false)
  assert.equal(bypassesProxy('<local>', new URL('http://intranet/')), true)
  assert.equal(bypassesProxy('<local>', new URL('http://api.openai.com/')), false)
  console.log('proxy validation, URL normalization and bypass matching: PASS')
}

// ---------- 2. policy resolution ----------
{
  const custom = buildPolicy({ mode: 'custom', host: '127.0.0.1', port: 7890 }, null, {})
  assert.deepEqual({ kind: custom.kind, source: custom.source, httpProxy: custom.httpProxy, httpsProxy: custom.httpsProxy }, {
    kind: 'proxy', source: 'custom', httpProxy: 'http://127.0.0.1:7890', httpsProxy: 'http://127.0.0.1:7890',
  })
  assert.equal(routeForUrl(custom, 'http://127.0.0.1:6000/x').kind, 'direct', 'loopback always bypasses the proxy')
  assert.equal(routeForUrl(custom, 'https://api.openai.com/v1/models').kind, 'proxy')

  const direct = buildPolicy({ mode: 'direct' }, null, { HTTPS_PROXY: 'http://127.0.0.1:7890', HTTP_PROXY: 'http://127.0.0.1:7890' })
  assert.equal(direct.kind, 'direct', 'direct ignores environment proxies')
  assert.equal(direct.source, 'direct')

  const system = buildPolicy({ mode: 'system' }, {
    enabled: true, http: 'http://10.0.0.1:8080', https: null, bypass: 'localhost;*.corp', warnings: [],
  }, { HTTPS_PROXY: 'http://127.0.0.1:7890' })
  assert.equal(system.source, 'system')
  assert.equal(system.httpProxy, 'http://10.0.0.1:8080')
  assert.equal(system.httpsProxy, null, 'http-only system proxy must not be borrowed for HTTPS')
  assert.equal(routeForUrl(system, 'http://example.com/').url, 'http://10.0.0.1:8080')
  assert.equal(routeForUrl(system, 'https://api.openai.com/').kind, 'direct')

  const envPolicy = buildPolicy({ mode: 'system' }, { enabled: false, warnings: [] }, {
    HTTPS_PROXY: 'http://127.0.0.1:7891', NO_PROXY: 'internal.example',
  })
  assert.equal(envPolicy.source, 'environment')
  assert.equal(envPolicy.httpsProxy, 'http://127.0.0.1:7891')
  assert.equal(envPolicy.httpProxy, null, 'HTTPS_PROXY alone must not proxy plain HTTP')
  assert.equal(routeForUrl(envPolicy, 'http://example.com/').kind, 'direct')
  assert.equal(routeForUrl(envPolicy, 'https://api.openai.com/').url, 'http://127.0.0.1:7891')

  const socksEnv = buildPolicy({ mode: 'system' }, { enabled: false, warnings: [] }, { HTTPS_PROXY: 'socks5://127.0.0.1:1080' })
  assert.equal(socksEnv.kind, 'direct')
  assert.ok(socksEnv.warnings.includes('socks-unsupported'))
  const invalidEnv = buildPolicy({ mode: 'system' }, { enabled: false, warnings: [] }, { HTTP_PROXY: 'not a url' })
  assert.ok(invalidEnv.warnings.includes('env-invalid'))
  const pacOnly = buildPolicy({ mode: 'system' }, { enabled: true, http: null, https: null, pacUrl: 'http://wpad/proxy.pac', warnings: ['pac-unsupported'] }, {})
  assert.equal(pacOnly.kind, 'direct')
  assert.ok(pacOnly.warnings.includes('pac-unsupported'))
  console.log('direct/system/custom policy resolution: PASS')
}

// ---------- 3. system proxy parsers ----------
{
  const values = parseRegQuery([
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
    '    ProxyEnable    REG_DWORD    0x1',
    '    ProxyServer    REG_SZ    127.0.0.1:7897',
    '    ProxyOverride    REG_SZ    localhost;127.*;192.168.*;<local>',
    '    AutoConfigURL    REG_SZ    ',
    '    AutoDetect    REG_DWORD    0x0',
  ].join('\r\n'))
  assert.equal(values.get('ProxyEnable'), '0x1')
  assert.equal(values.get('ProxyServer'), '127.0.0.1:7897')
  assert.equal(values.get('ProxyOverride'), 'localhost;127.*;192.168.*;<local>')
  const parsed = parseProxyServer('http=10.0.0.1:8080;https=10.0.0.2:8443;socks=127.0.0.1:1080')
  assert.equal(parsed.http, 'http://10.0.0.1:8080')
  assert.equal(parsed.https, 'http://10.0.0.2:8443')
  assert.equal(parsed.socks, true)
  const plain = parseProxyServer('127.0.0.1:7897')
  assert.equal(plain.http, 'http://127.0.0.1:7897')
  assert.equal(plain.https, 'http://127.0.0.1:7897')

  const mac = parseMacProxy([
    'HTTPEnable : 1',
    'HTTPProxy : 127.0.0.1',
    'HTTPPort : 7890',
    'HTTPSEnable : 1',
    'HTTPSProxy : 127.0.0.1',
    'HTTPSPort : 7890',
    'ProxyAutoConfigEnable : 0',
    'ExceptionsList : <array> {',
    '    0 : localhost',
    '    1 : *.local',
    '}',
  ].join('\n'))
  assert.equal(mac.enabled, true)
  assert.equal(mac.http, 'http://127.0.0.1:7890')
  assert.equal(mac.https, 'http://127.0.0.1:7890')
  assert.match(mac.bypass, /localhost/)
  assert.match(mac.bypass, /\*\.local/)
  const macPac = parseMacProxy('ProxyAutoConfigEnable : 1\nProxyAutoConfigURLString : http://wpad/proxy.pac\n')
  assert.equal(macPac.enabled, true)
  assert.ok(macPac.warnings.includes('pac-unsupported'))
  console.log('Windows/macOS system proxy parsers: PASS')
}

// ---------- 4. real routing through a local proxy + live switching ----------
function startFakeProxy() {
  const seen = []
  const server = createServer(function (req, res) {
    seen.push({ type: 'http', method: req.method, url: req.url, host: req.headers.host })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, via: 'proxy', url: req.url }))
  })
  server.on('connect', function (req, socket) {
    seen.push({ type: 'connect', url: req.url })
    socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n')
    socket.destroy()
  })
  return listen(server).then(function (port) {
    return {
      port: port,
      url: 'http://127.0.0.1:' + port,
      seen: seen,
      close: function () { return close(server) },
    }
  })
}

{
  const temporary = mkdtempSync(join(tmpdir(), 'dsh-proxy-options-'))
  const fake = await startFakeProxy()
  const runtime = createOutboundProxy({ dataDir: temporary, log: function () {} })
  try {
    assert.equal(runtime.getConfig().mode, 'system', 'unconfigured default follows the system proxy')
    const invalid = await runtime.setConfig({ mode: 'custom', host: '127.0.0.1', port: '70000' })
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error.code, 'proxy.invalid-port')
    assert.equal(readProxyConfig(join(temporary, 'proxy.json')).mode, 'system')

    const configured = await runtime.setConfig({ mode: 'custom', host: '127.0.0.1', port: String(fake.port) })
    assert.equal(configured.ok, true)
    assert.equal(configured.status.kind, 'proxy')
    assert.equal(configured.status.source, 'custom')
    assert.equal(configured.status.url, fake.url)
    const saved = JSON.parse(readFileSync(join(temporary, 'proxy.json'), 'utf8'))
    assert.equal(saved.mode, 'custom')
    assert.equal(saved.port, fake.port)

    const proxied = await runtime.fetch('http://upstream.test/v1/models')
    assert.equal(proxied.status, 200)
    assert.deepEqual(await proxied.json(), { ok: true, via: 'proxy', url: 'http://upstream.test/v1/models' })
    assert.equal(fake.seen.length, 1)
    assert.equal(fake.seen[0].url, 'http://upstream.test/v1/models')

    // HTTPS goes through CONNECT to the same proxy; the fake proxy refuses the tunnel.
    await assert.rejects(runtime.fetch('https://api.openai.com/v1/models', { signal: AbortSignal.timeout(5000) }))
    assert.ok(fake.seen.some(function (entry) { return entry.type === 'connect' && entry.url === 'api.openai.com:443' }), 'HTTPS must use CONNECT through the configured proxy')

    // Local normalization proxy upstream also follows the runtime fetch passed to it.
    const localProxy = await startResponsesProxy({
      getAccessToken: function () { return 'test-token' },
      upstreamOrigin: 'http://upstream.test',
      fetch: runtime.fetch,
      log: function () {},
    })
    try {
      const before = fake.seen.length
      const response = await nativeFetch(localProxy.baseUrl + '/models', { headers: { authorization: 'Bearer test-token' } })
      assert.equal(response.status, 200)
      assert.equal((await response.json()).via, 'proxy')
      assert.ok(fake.seen.length > before, 'responses proxy upstream must go through the plugin proxy')
    } finally { localProxy.close() }

    // Live switch to direct: the next external request no longer touches the proxy.
    const directState = await runtime.setConfig({ mode: 'direct' })
    assert.equal(directState.ok, true)
    assert.equal(directState.status.kind, 'direct')
    assert.equal(directState.status.source, 'direct')
    const countBeforeDirect = fake.seen.length
    await assert.rejects(runtime.fetch('http://upstream.invalid/', { signal: AbortSignal.timeout(5000) }))
    assert.equal(fake.seen.length, countBeforeDirect, 'direct mode must not use the custom proxy')

    // Persisted config is read back by a fresh runtime (survives restart).
    const reloaded = createOutboundProxy({ dataDir: temporary })
    assert.equal(reloaded.getConfig().mode, 'direct')

    // Switch back: immediate effect without recreating the runtime.
    const back = await runtime.setConfig({ mode: 'custom', host: '127.0.0.1', port: fake.port })
    assert.equal(back.ok, true)
    const again = await runtime.fetch('http://upstream.test/again')
    assert.equal((await again.json()).via, 'proxy')
    assert.equal(fake.seen.at(-1).url, 'http://upstream.test/again')
  } finally {
    runtime.dispose()
    await fake.close()
    rmSync(temporary, { recursive: true, force: true })
  }

  // System mode with a detected static proxy routes through it.
  const tempSystem = mkdtempSync(join(tmpdir(), 'dsh-proxy-system-'))
  const fakeSystem = await startFakeProxy()
  const systemRuntime = createOutboundProxy({
    dataDir: tempSystem,
    configFile: join(tempSystem, 'proxy.json'),
    detectSystemProxy: async function () {
      return { enabled: true, http: fakeSystem.url, https: fakeSystem.url, bypass: 'localhost', warnings: [] }
    },
  })
  try {
    const state = await systemRuntime.getState({ refresh: true })
    assert.equal(state.config.mode, 'system')
    assert.equal(state.status.kind, 'proxy')
    assert.equal(state.status.source, 'system')
    assert.equal(state.status.url, fakeSystem.url)
    const response = await systemRuntime.fetch('http://upstream.test/system')
    assert.equal((await response.json()).via, 'proxy')
  } finally {
    systemRuntime.dispose()
    await fakeSystem.close()
    rmSync(tempSystem, { recursive: true, force: true })
  }

  // System mode falls back to proxy environment variables when the OS has none.
  const tempEnv = mkdtempSync(join(tmpdir(), 'dsh-proxy-env-'))
  const fakeEnv = await startFakeProxy()
  const envRuntime = createOutboundProxy({
    dataDir: tempEnv,
    env: { HTTP_PROXY: fakeEnv.url, HTTPS_PROXY: fakeEnv.url, NO_PROXY: '' },
    detectSystemProxy: async function () { return { enabled: false, http: null, https: null, bypass: '', warnings: [] } },
  })
  try {
    const state = await envRuntime.getState({ refresh: true })
    assert.equal(state.status.kind, 'proxy')
    assert.equal(state.status.source, 'environment')
    assert.equal(state.status.url, fakeEnv.url)
    const response = await envRuntime.fetch('http://upstream.test/env')
    assert.equal((await response.json()).via, 'proxy')
  } finally {
    envRuntime.dispose()
    await fakeEnv.close()
    rmSync(tempEnv, { recursive: true, force: true })
  }
  console.log('real proxy routing, CONNECT, persistence and live switching: PASS')
}

// ---------- 5. host RPC + every plugin request carries its own dispatcher ----------
{
  const temporary = mkdtempSync(join(tmpdir(), 'dsh-proxy-host-'))
  const names = ['DSH_CHATGPT_DATA_DIR', 'DSH_CHATGPT_SELF_UPDATE', 'DSH_CHATGPT_BIND_FILE', 'DSH_CHATGPT_AUTH', 'DSH_CHATGPT_OAUTH_TIMEOUT_MS']
  const oldEnvironment = Object.fromEntries(names.map(function (name) { return [name, process.env[name]] }))
  process.env.DSH_CHATGPT_DATA_DIR = temporary
  process.env.DSH_CHATGPT_SELF_UPDATE = 'off'
  process.env.DSH_CHATGPT_BIND_FILE = join(temporary, 'bind.json')
  process.env.DSH_CHATGPT_AUTH = join(temporary, 'missing-auth.json')
  writeFileSync(join(temporary, 'proxy.json'), JSON.stringify({ mode: 'custom', host: '127.0.0.1', port: 7890 }))
  writeFileSync(process.env.DSH_CHATGPT_BIND_FILE, JSON.stringify({
    version: 2, bound: true, boundAt: new Date().toISOString(), clientId: 'oaiapp_a',
    hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111', email: 'a@example.com', plan: 'plus',
    models: [], routeOwned: true, credentialManaged: true,
  }))
  const records = new Map([['chatgpt-sub/session', {
    kind: 'grant',
    payload: {
      version: 1, clientId: 'oaiapp_a', hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111',
      subject: 'user-a', email: 'a@example.com', plan: 'plus', planExpiresAt: null, idToken: 'id-a',
      accessToken: 'access-a1', refreshToken: 'refresh-a1',
      expiresAt: Date.now() + 60_000, earliestRefreshAt: null,
      scopes: ['openid', 'chatgpt.tokens.use.direct'], savedAt: new Date().toISOString(),
    },
  }]])
  const values = new Map()
  const sections = { 'llm-pi-ai': { providers: {} } }
  let selection = { provider: 'deepseek-official', model: 'synthetic' }
  const credentials = {
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next !== undefined) records.set(key, next)
      return records.get(key)
    },
    async deleteRecord(key) { records.delete(key) },
    async set(name, value) { values.set(name, value) },
    async unset(name) { values.delete(name) },
    async resolve(name) { return values.has(name) ? { value: values.get(name), source: 'test' } : undefined },
  }
  const settings = {
    describe() { return Object.entries(sections).map(function ([ns, value]) { return { ns, value } }) },
    async mutate(ns, operations) {
      for (const operation of operations) {
        if (operation.op === 'set') sections[ns].providers[operation.path[1]] = operation.value
        else delete sections[ns].providers[operation.path[1]]
      }
    },
  }
  const seen = []
  globalThis.fetch = async function (input, init) {
    const target = String(input)
    seen.push({ target: target, init: init || {} })
    if (target === 'https://auth.openai.com/api/accounts/oauth/token') {
      return Response.json({
        access_token: 'access-a2', refresh_token: 'refresh-a2', token_type: 'Bearer', expires_in: 3600,
        scope: 'openid chatgpt.tokens.use.direct',
      })
    }
    if (target === 'https://api.openai.com/v1/models') {
      return Response.json({ models: [{ slug: 'model-a', display_name: 'Model A', visibility: 'list' }] })
    }
    if (target === 'https://registry.npmjs.org/dsh-chatgpt-sub/latest') {
      return Response.json({ version: '0.11.5' })
    }
    throw new Error('unexpected fetch: ' + target)
  }
  let route = null
  const disposers = []
  const plugin = (await import('../lib/index.js?proxyoptions=1')).default
  plugin.apply({
    shell: { run: async function () { return { exitCode: 0 } } },
    credentials, settings,
    get(name) {
      if (name === 'agentDefaultModel') return {
        currentSelection: function () { return selection },
        saveSelection: async function (value) { selection = value },
      }
      return undefined
    },
    interval() {},
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
    inject(_names, fn) {
      fn({
        connection: {},
        effect: function (inner) { const dispose = inner(); if (typeof dispose === 'function') disposers.push(dispose) },
        webServer: { register(value) { route = value; return function () {} } },
      })
    },
  })
  const rpcServer = createServer(route.handler)
  await new Promise(function (resolve) { rpcServer.listen(0, '127.0.0.1', resolve) })
  const base = 'http://127.0.0.1:' + rpcServer.address().port + route.path + '/'
  const rpc = async function (method, body, forcePost) {
    const response = await nativeFetch(base + method, {
      method: forcePost || body !== undefined ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json' },
      body: forcePost || body !== undefined ? JSON.stringify(body || {}) : undefined,
    })
    return { status: response.status, data: await response.json() }
  }
  try {
    // wait for initial sync (refresh + models)
    let status = null
    for (let i = 0; i < 100; i++) {
      status = (await rpc('getCodexBridgeStatus')).data
      if (status.lastSyncAt) break
      await new Promise(function (resolve) { setTimeout(resolve, 40) })
    }
    assert.equal(status.ok, true, 'plugin sync should succeed in stub: ' + JSON.stringify(status))
    // update check also uses the plugin proxy fetch
    await rpc('getUpdateState')
    const targets = new Set(seen.map(function (entry) { return entry.target }))
    assert.ok(targets.has('https://auth.openai.com/api/accounts/oauth/token'), 'refresh uses plugin fetch')
    assert.ok(targets.has('https://api.openai.com/v1/models'), 'model catalog uses plugin fetch')
    assert.ok(targets.has('https://registry.npmjs.org/dsh-chatgpt-sub/latest'), 'update check uses plugin fetch')
    for (const entry of seen) {
      assert.ok(entry.init && entry.init.dispatcher, 'every outbound request must carry the per-request proxy dispatcher: ' + entry.target)
    }

    const state = await rpc('getProxyState')
    assert.equal(state.status, 200)
    assert.equal(state.data.ok, true)
    assert.equal(state.data.config.mode, 'custom')
    assert.equal(state.data.config.port, 7890)
    assert.equal(state.data.status.kind, 'proxy')
    assert.equal(state.data.status.url, 'http://127.0.0.1:7890')
    assert.equal((await rpc('setProxyConfig')).status, 405, 'setProxyConfig requires POST')
    const bad = await rpc('setProxyConfig', { mode: 'custom', host: '127.0.0.1', port: '99999' })
    assert.equal(bad.data.ok, false)
    assert.equal(bad.data.error.code, 'proxy.invalid-port')
    const direct = await rpc('setProxyConfig', { mode: 'direct' })
    assert.equal(direct.data.ok, true)
    assert.equal(direct.data.status.kind, 'direct')
    assert.equal(JSON.parse(readFileSync(join(temporary, 'proxy.json'), 'utf8')).mode, 'direct')
  } finally {
    for (const dispose of disposers.reverse()) { try { await dispose() } catch (err) {} }
    await close(rpcServer)
    globalThis.fetch = nativeFetch
    for (const name of names) {
      if (oldEnvironment[name] === undefined) delete process.env[name]
      else process.env[name] = oldEnvironment[name]
    }
    rmSync(temporary, { recursive: true, force: true })
  }
  console.log('host proxy RPCs and dispatcher on every outbound request: PASS')
}

// ---------- 6. source guard: host modules route through the injected proxy fetch ----------
{
  const hostSource = readFileSync(join(root, 'src', 'host.js'), 'utf8')
  assert.doesNotMatch(hostSource, /\bawait fetch\(/, 'host.js must not call bare await fetch()')
  assert.match(hostSource, /createSelfUpdater\(\{[\s\S]{0,600}?fetch: proxyFetch/, 'self-updater gets the plugin proxy fetch')
  assert.match(hostSource, /startResponsesProxy\(\{[\s\S]{0,600}?fetch: proxyFetch/, 'responses proxy upstream gets the plugin proxy fetch')
  assert.match(hostSource, /keepCodexQuota\(CODEX_AUTH_FILE, \{[\s\S]{0,400}?fetchImpl: proxyFetch/, 'Codex quota refresh gets the plugin proxy fetch')
  assert.match(hostSource, /proxyFetch\(API_ORIGIN \+ '\/models'/, 'model list uses the plugin proxy fetch')
  assert.match(hostSource, /refreshTokens\([^\n]+proxyFetch/, 'token refresh uses the plugin proxy fetch')
  assert.match(hostSource, /exchangeAuthorizationCode\(\{[\s\S]{0,400}?proxyFetch/, 'authorization code exchange uses the plugin proxy fetch')
  assert.match(hostSource, /verifyIdToken\([^\n]+fetch: proxyFetch/, 'ID token JWKS lookup uses the plugin proxy fetch')
  assert.match(hostSource, /revokeRefreshToken\([^\n]+proxyFetch/, 'token revoke uses the plugin proxy fetch')
  assert.match(hostSource, /latestVersion\(proxyFetch\)/, 'update version check uses the plugin proxy fetch')
  console.log('source guard: all plugin outbound paths use proxyFetch: PASS')
}

// ---------- 7. client wiring ----------
{
  const client = readFileSync(join(root, 'src', 'client-bundle.js'), 'utf8')
  assert.match(client, /setProxyConfig: true/, 'setProxyConfig must be a POST RPC on the client')
  assert.match(client, /function ProxyCard\(\)/)
  assert.match(client, /id: 'cgpt-proxy-mode'/)
  assert.match(client, /rpc\('getProxyState'\)/)
  assert.match(client, /rpc\('setProxyConfig'/, 'client must save proxy config through host RPC')
  assert.match(client, /proxy\.modeDirect/, 'client exposes direct mode')
  assert.match(client, /proxy\.modeSystem/, 'client exposes system proxy mode')
  assert.match(client, /proxy\.modeCustom/, 'client exposes custom proxy port mode')
  const artifact = readFileSync(join(root, 'lib', 'client.js'), 'utf8')
  assert.ok(artifact.includes('cgpt-proxy-mode'), 'built client must include the proxy card')
  const builtHost = readFileSync(join(root, 'lib', 'index.js'), 'utf8')
  assert.ok(builtHost.includes('createOutboundProxy'), 'built host must include outbound proxy')
  console.log('client proxy card wiring: PASS')
}

// ---------- 8. client proxy card behavior (mode switch + custom port save) ----------
{
  const source = readFileSync(join(root, 'src', 'client-bundle.js'), 'utf8')
  const start = source.indexOf('    function proxyWarningText(code) {')
  const end = source.indexOf('    function SubscriptionPage(props) {', start)
  assert.ok(start >= 0 && end > start, 'proxy card component must be extractable')
  const componentSource = source.slice(start, end)
  const hooks = []
  const pendingEffects = []
  const cleanups = []
  let cursor = 0
  let tree = null
  const calls = []
  let handlers = {}
  const ReactStub = {
    useState(initial) {
      const index = cursor++
      if (!hooks[index]) hooks[index] = { value: typeof initial === 'function' ? initial() : initial }
      return [hooks[index].value, function (next) {
        hooks[index].value = typeof next === 'function' ? next(hooks[index].value) : next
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
  const h = function (tag, props) {
    return { tag: tag, props: props || {}, children: Array.prototype.slice.call(arguments, 2).flat().filter(Boolean) }
  }
  const hList = function (tag, props, children) { return h.apply(null, [tag, props].concat(children || [])) }
  const rpc = function (method, args) {
    calls.push({ method: method, args: args })
    return Promise.resolve(handlers[method](args))
  }
  const t = function (key, vars) { return vars ? key + ':' + Object.values(vars).join(',') : key }
  const errorText = function (error) {
    if (!error) return ''
    if (error.code) return 'ERR:' + error.code
    return error.message || ''
  }
  const cgptButton = function (props) { return h('button', props, props.children) }
  const cgptMode = function (props) {
    return h('div', { role: 'radiogroup', 'aria-label': props.label },
      props.options.map(function (option) {
        return h('button', {
          key: option.value,
          role: 'radio',
          disabled: props.disabled,
          'aria-checked': option.value === props.value,
          onClick: function () { props.onChange(option.value) },
        }, option.label)
      }))
  }
  const ProxyCard = new Function(
    'React', 'h', 'hList', 'rpc', 't', 'errorText', 'cgptButton', 'cgptMode',
    componentSource + '\nreturn ProxyCard;',
  )(ReactStub, h, hList, rpc, t, errorText, cgptButton, cgptMode)
  function nodes(node, out) {
    out = out || []
    if (node == null) return out
    if (Array.isArray(node)) { for (const child of node) nodes(child, out); return out }
    if (typeof node !== 'object') { out.push(node); return out }
    out.push(node)
    if (node.children) for (const child of node.children) nodes(child, out)
    return out
  }
  function render() {
    cursor = 0
    tree = ProxyCard()
    while (pendingEffects.length) cleanups.push(pendingEffects.shift()())
    return tree
  }
  function text() {
    return nodes(tree).filter(function (node) { return typeof node === 'string' }).join(' ')
  }
  function find(predicate) {
    return nodes(tree).find(predicate)
  }
  function hasChild(node, value) {
    return !!(node && Array.isArray(node.children) && node.children.flat(Infinity).includes(value))
  }
  const settle = async function () { for (let i = 0; i < 8; i++) await Promise.resolve() }

  handlers = {
    getProxyState: function () {
      return {
        ok: true,
        config: { mode: 'system', host: '127.0.0.1', port: null },
        status: { mode: 'system', kind: 'proxy', source: 'system', url: 'http://127.0.0.1:7897', warnings: [] },
      }
    },
  }
  render()
  await settle()
  render()
  assert.ok(text().includes('proxy.title'))
  assert.ok(text().includes('proxy.statusSystem:http://127.0.0.1:7897'))
  assert.ok(hasChild(find(function (node) { return node.props && node.props.role === 'radio' && node.props['aria-checked'] === true }), 'proxy.modeSystem'))

  // Selecting the custom mode reveals the host/port form without saving yet.
  handlers.setProxyConfig = function (args) {
    return {
      ok: true,
      config: { mode: args.mode, host: args.host || '127.0.0.1', port: args.port ? Number(args.port) : 7890 },
      status: { mode: 'custom', kind: 'proxy', source: 'custom', url: 'http://127.0.0.1:' + (args.port || 7890), warnings: [] },
    }
  }
  find(function (node) { return hasChild(node, 'proxy.modeCustom') }).props.onClick()
  render()
  assert.equal(calls.filter(function (call) { return call.method === 'setProxyConfig' }).length, 0, 'selecting custom reveals fields before saving')
  const inputs = nodes(tree).filter(function (node) { return node.tag === 'input' })
  assert.equal(inputs.length, 2)
  const hostInput = inputs.find(function (node) { return node.props['aria-label'] === 'proxy.hostLabel' })
  const portInput = inputs.find(function (node) { return node.props['aria-label'] === 'proxy.portLabel' })
  assert.equal(hostInput.props.value, '127.0.0.1')
  portInput.props.onChange({ target: { value: '7890' } })
  render()
  const save = find(function (node) { return node.tag === 'button' && hasChild(node, 'proxy.save') })
  save.props.onClick()
  await settle()
  render()
  const saveCall = calls.find(function (call) { return call.method === 'setProxyConfig' })
  assert.deepEqual(saveCall.args, { mode: 'custom', host: '127.0.0.1', port: '7890' })
  assert.ok(text().includes('proxy.statusCustom:http://127.0.0.1:7890'))

  // Invalid port error from the host is localized through the shared error dictionary.
  handlers.setProxyConfig = function () { return { ok: false, error: { code: 'proxy.invalid-port', message: 'Invalid proxy port' } } }
  const portAgain = find(function (node) { return node.props && node.props['aria-label'] === 'proxy.portLabel' })
  portAgain.props.onChange({ target: { value: '99999' } })
  render()
  find(function (node) { return node.tag === 'button' && hasChild(node, 'proxy.save') }).props.onClick()
  await settle()
  render()
  assert.ok(text().includes('ERR:proxy.invalid-port'), 'host validation error code must be shown as a readable error')

  // Switching to direct saves immediately and reflects the host response.
  handlers.setProxyConfig = function (args) {
    return { ok: true, config: { mode: args.mode, host: '127.0.0.1', port: 7890 }, status: { mode: 'direct', kind: 'direct', source: 'direct', url: null, warnings: [] } }
  }
  find(function (node) { return hasChild(node, 'proxy.modeDirect') }).props.onClick()
  await settle()
  render()
  assert.equal(calls.filter(function (call) { return call.method === 'setProxyConfig' }).at(-1).args.mode, 'direct')
  assert.ok(text().includes('proxy.statusDirect'))
  for (const cleanup of cleanups.reverse()) { try { cleanup() } catch (err) {} }
  console.log('client proxy card interactions: PASS')
}

// ---------- 9. hardening regressions (maintainer audit of PR #100) ----------
{
  // Invalid IPv6 / IPv4 hosts must be rejected at save time, not stored and
  // then fail every request with a transport error.
  for (const badHost of [':::', '1:2:3', '12345::', '::ffff:999.1.1.1', '999.999.999.999', '256.1.1.1']) {
    const result = validateProxyConfigInput({ mode: 'custom', host: badHost, port: 7890 })
    assert.equal(result.ok, false, 'invalid host rejected: ' + badHost)
    assert.equal(result.error.code, 'proxy.invalid-host')
    assert.equal(formatCustomProxyUrl(badHost, 7890), null)
  }
  assert.equal(formatCustomProxyUrl('::ffff:127.0.0.1', 7890), 'http://[::ffff:127.0.0.1]:7890')
  // Custom mode may omit host when a previous valid host is kept.
  assert.deepEqual(
    validateProxyConfigInput({ mode: 'custom', port: 7890 }, { mode: 'direct', host: '10.0.0.2', port: null }).config,
    { mode: 'custom', host: '10.0.0.2', port: 7890 },
  )
  // NO_PROXY numeric entries match exactly; leading dot means subdomains only.
  assert.equal(bypassesProxy('0.0.1', new URL('http://127.0.0.1/')), false)
  assert.equal(bypassesProxy('0.1', new URL('http://10.0.0.1/')), false)
  assert.equal(bypassesProxy('127.0.0.1', new URL('http://127.0.0.1/')), true)
  const leadingDotEntry = '.' + new URL('https://example.com/').hostname // NO_PROXY leading-dot entry, not a regex
  assert.equal(bypassesProxy(leadingDotEntry, new URL('https://example.com/')), false)
  assert.equal(bypassesProxy(leadingDotEntry, new URL('https://api.example.com/')), true)
  // Property: a numeric NO_PROXY entry never bypasses a different address.
  for (let a = 0; a < 256; a += 17) {
    for (let b = 0; b < 256; b += 29) {
      const entry = '10.0.' + a + '.' + b
      assert.equal(bypassesProxy(entry, new URL('http://10.0.' + a + '.' + ((b + 1) % 256) + '/')), false, entry)
      assert.equal(bypassesProxy(entry, new URL('http://10.0.' + a + '.' + b + '/')), true, entry)
    }
  }
  // Loopback in IPv4-mapped IPv6 form stays direct.
  const custom = buildPolicy({ mode: 'custom', host: '127.0.0.1', port: 7890 }, null, {})
  assert.equal(routeForUrl(custom, 'http://[::ffff:127.0.0.1]/x').kind, 'direct')
  assert.equal(routeForUrl(custom, 'http://[::ffff:7f00:1]/x').kind, 'direct')
  assert.equal(routeForUrl(custom, 'http://[::ffff:8.8.8.8]/x').kind, 'proxy')
  // macOS SOCKS-only and PAC-without-URL must warn instead of silently direct.
  const macSocks = parseMacProxy('SOCKSEnable : 1\nSOCKSProxy : 127.0.0.1\nSOCKSPort : 1080\nHTTPEnable : 0\nHTTPSEnable : 0\n')
  assert.equal(macSocks.enabled, true)
  assert.ok(macSocks.warnings.includes('socks-unsupported'))
  const macPacEmpty = parseMacProxy('ProxyAutoConfigEnable : 1\nProxyAutoConfigURLString : \n')
  assert.ok(macPacEmpty.warnings.includes('pac-unsupported'))

  // Corrupt proxy.json is quarantined, defaults apply, next save is clean + 0600.
  const temporary = mkdtempSync(join(tmpdir(), 'dsh-proxy-corrupt-'))
  try {
    writeFileSync(join(temporary, 'proxy.json'), '{not json')
    const runtime = createOutboundProxy({ dataDir: temporary, log: function () {} })
    assert.equal(runtime.getConfig().mode, 'system')
    assert.ok(readdirSync(temporary).some(function (name) { return name.startsWith('proxy.json.corrupt-') }), 'corrupt config quarantined')
    const saved = await runtime.setConfig({ mode: 'direct' })
    assert.equal(saved.ok, true)
    assert.equal(JSON.parse(readFileSync(join(temporary, 'proxy.json'), 'utf8')).mode, 'direct')
    if (process.platform !== 'win32') {
      assert.equal(statSync(join(temporary, 'proxy.json')).mode & 0o777, 0o600)
    }
    runtime.dispose()
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }

  // Hot switch during dispatcher creation: the in-flight request completes on
  // its original route, and the stale dispatcher is not cached for reuse.
  const tempRace = mkdtempSync(join(tmpdir(), 'dsh-proxy-race-'))
  const fakeRace = await startFakeProxy()
  let releaseUndici
  const undiciGate = new Promise(function (resolve) { releaseUndici = resolve })
  const realUndici = await import('undici')
  let agentCreations = 0
  const gatedUndici = {
    Agent: realUndici.Agent,
    // Mirror the real module surface: undici 8 dispatchers need
    // Dispatcher1Wrapper before Node's built-in fetch can use them,
    // and outbound-proxy only wraps when the loader exposes it.
    Dispatcher1Wrapper: realUndici.Dispatcher1Wrapper,
    ProxyAgent: class extends realUndici.ProxyAgent {
      constructor(options) { super(options); agentCreations += 1 }
    },
  }
  const raceRuntime = createOutboundProxy({
    dataDir: tempRace,
    log: function () {},
    undici: gatedUndici,
    fetch: async function (input, init) {
      await undiciGate
      return nativeFetch(input, init)
    },
  })
  try {
    await raceRuntime.setConfig({ mode: 'custom', host: '127.0.0.1', port: fakeRace.port })
    const inFlight = raceRuntime.fetch('http://upstream.test/race')
    await raceRuntime.setConfig({ mode: 'direct' })
    releaseUndici()
    const response = await inFlight
    assert.equal(response.status, 200)
    assert.equal((await response.json()).via, 'proxy', 'in-flight request keeps its original route')
    const creationsAfterRace = agentCreations
    await raceRuntime.setConfig({ mode: 'custom', host: '127.0.0.1', port: fakeRace.port })
    const again = await raceRuntime.fetch('http://upstream.test/again')
    assert.equal((await again.json()).via, 'proxy')
    assert.ok(agentCreations > creationsAfterRace, 'stale dispatcher from before the switch must not be reused')
  } finally {
    raceRuntime.dispose()
    await fakeRace.close()
    rmSync(tempRace, { recursive: true, force: true })
  }
  console.log('proxy hardening regressions: PASS')
}

console.log('proxy options: ALL PASS')
process.exit(0)
