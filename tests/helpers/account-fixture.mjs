// Full host fixture: only external OpenAI I/O and host services are doubles.
// OAuth callbacks, plugin RPC and every per-account HTTP proxy use real sockets.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'synthetic-multi-account', alg: 'RS256', use: 'sig' }
const scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
const clone = value => value === undefined ? undefined : structuredClone(value)
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export function signedIdToken(claims, unsigned = false) {
  const header = Buffer.from(JSON.stringify({ alg: unsigned ? 'none' : 'RS256', typ: 'JWT', kid: jwk.kid })).toString('base64url')
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return header + '.' + payload + '.' + (unsigned ? '' : sign('RSA-SHA256', Buffer.from(header + '.' + payload), privateKey).toString('base64url'))
}

export function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

export async function eventually(check, message, timeout = 4000) {
  const end = Date.now() + timeout
  let last
  do {
    last = await check()
    if (last) return last
    await new Promise(resolve => setTimeout(resolve, 10))
  } while (Date.now() < end)
  assert.fail(message + (last === undefined ? '' : ': ' + JSON.stringify(last)))
}

export function sessionKey(accountId) {
  return accountId === 'acct-1' ? 'chatgpt-sub/session' : 'chatgpt-sub/session-' + accountId.slice(5)
}

export async function createAccountFixture({ providers = {}, seedLegacy = null, fileOnly = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-multi-account-'))
  const originalFetch = globalThis.fetch
  const env = {
    DSH_HOME: join(directory, 'dsh-home'),
    DSH_CHATGPT_DATA_DIR: directory,
    DSH_CHATGPT_SELF_UPDATE: 'off',
    DSH_CHATGPT_BIND_FILE: join(directory, 'siwc-bind.json'),
    DSH_CHATGPT_OLD_BIND_FILE: join(directory, 'codex-bind.json'),
    DSH_CHATGPT_AUTH: join(directory, 'synthetic-no-codex-auth.json'),
    DSH_CHATGPT_OAUTH_TIMEOUT_MS: '1500',
  }
  const previousEnvironment = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]))
  Object.assign(process.env, env)
  const records = new Map(), values = new Map(), locks = new Map()
  const sections = { 'llm-pi-ai': { providers: clone(providers) } }
  const codes = new Map(), access = new Map(), refresh = new Map(), refreshPlans = new Map()
  const upstream = [], tokenRequests = [], revocations = [], mutations = [], selections = [], opened = []
  const modelFailures = new Set(), responseFailures = new Set(), responseStatuses = new Map()
  let selection = { provider: 'fixture-original-provider', model: 'fixture-original-model', reasoningEffort: 'high' }
  let revokeStatus = 200, server = null, base = null, disposers = [], syncCallbacks = []
  let generation = 0

  function serialize(key, task) {
    const pending = (locks.get(key) || Promise.resolve()).catch(() => {}).then(task)
    locks.set(key, pending)
    return pending.finally(() => { if (locks.get(key) === pending) locks.delete(key) })
  }
  const credentials = {
    async readRecord(key) { return clone(records.get(key)) },
    modifyRecord(key, mutate) { return serialize(key, async () => {
      const next = await mutate(clone(records.get(key)))
      if (next !== undefined) records.set(key, clone(next))
      return clone(records.get(key))
    }) },
    deleteRecord(key) { return serialize(key, () => { records.delete(key) }) },
    async set(key, value) { values.set(key, value) },
    async unset(key) { values.delete(key) },
    async resolve(key) { return values.has(key) ? { value: values.get(key), source: 'synthetic-test' } : undefined },
  }
  const settings = {
    describe() { return Object.entries(sections).map(([ns, value]) => ({ ns, value: clone(value) })) },
    async mutate(ns, operations) {
      mutations.push({ ns, operations: clone(operations) })
      sections[ns] ||= {}
      for (const operation of operations) {
        let parent = sections[ns]
        for (const key of operation.path.slice(0, -1)) parent = parent[key] ||= {}
        const key = operation.path.at(-1)
        if (operation.op === 'set') parent[key] = clone(operation.value)
        else if (operation.op === 'unset') delete parent[key]
        else assert.fail('unexpected settings operation: ' + operation.op)
      }
    },
  }

  function issue(identity, options = {}) {
    const now = Math.floor(Date.now() / 1000)
    const serial = options.serial || randomUUID()
    const accessToken = options.accessToken || 'fixture-access-' + identity.label + '-' + serial
    const refreshToken = options.refreshToken || 'fixture-refresh-' + identity.label + '-' + serial
    const claims = {
      iss: 'https://auth.openai.com', aud: identity.clientId, sub: identity.subject,
      email: identity.email, iat: now, exp: now + 3600,
      'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' },
      ...(options.nonce ? { nonce: options.nonce } : {}), ...options.claims,
    }
    const body = {
      access_token: accessToken, refresh_token: refreshToken,
      id_token: signedIdToken(claims, options.unsigned), token_type: 'Bearer',
      expires_in: options.expiresIn || 3600, scope,
    }
    access.set(accessToken, identity)
    refresh.set(refreshToken, identity)
    return body
  }

  globalThis.fetch = async function (input, options = {}) {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (url.protocol === 'http:' && url.hostname === '127.0.0.1') return originalFetch(input, options)
    if (url.href === 'https://auth.openai.com/.well-known/jwks.json') return json({ keys: [jwk] })
    if (url.href === 'https://auth.openai.com/.well-known/openid-configuration') return json({ revocation_endpoint: 'https://auth.openai.com/api/accounts/oauth/revoke' })
    if (url.href === 'https://auth.openai.com/api/accounts/oauth/revoke') {
      revocations.push(Object.fromEntries(new URLSearchParams(options.body)))
      return revokeStatus === 204 ? new Response(null, { status: 204 }) : json({}, revokeStatus)
    }
    if (url.href === 'https://auth.openai.com/api/accounts/oauth/token') {
      const form = new URLSearchParams(options.body)
      tokenRequests.push(Object.fromEntries(form))
      assert.equal(form.get('resource'), 'https://api.openai.com/v1')
      if (form.get('grant_type') === 'authorization_code') {
        const prepared = codes.get(form.get('code'))
        assert.ok(prepared, 'authorization code belongs to this fixture')
        codes.delete(form.get('code'))
        assert.equal(form.get('client_id'), prepared.identity.clientId)
        assert.equal(form.get('redirect_uri'), prepared.authorize.searchParams.get('redirect_uri'))
        const challenge = createHash('sha256').update(form.get('code_verifier') || '').digest('base64url')
        if (prepared.pkceFailure || challenge !== prepared.authorize.searchParams.get('code_challenge')) return json({ error: 'invalid_grant' }, 400)
        return json(issue(prepared.identity, { nonce: prepared.authorize.searchParams.get('nonce'), ...prepared.tokenOptions }))
      }
      assert.equal(form.get('grant_type'), 'refresh_token')
      const identity = refresh.get(form.get('refresh_token'))
      assert.ok(identity, 'refresh token belongs to one synthetic identity')
      assert.equal(form.get('client_id'), identity.clientId, 'refresh must use this account issued client')
      assert.equal(form.has('scope'), false, 'refresh must not widen the grant')
      const plans = refreshPlans.get(identity.label) || []
      const plan = plans.shift()
      if (plan) return await plan({ identity, form, issue: options => issue(identity, options) })
      return json(issue(identity))
    }
    if (url.origin === 'https://api.openai.com') {
      const bearer = new Headers(options.headers).get('authorization')
      const identity = bearer?.startsWith('Bearer ') ? access.get(bearer.slice(7)) : null
      assert.ok(identity, 'upstream must receive one registered account Bearer')
      if (url.pathname === '/v1/models') {
        if (modelFailures.has(identity.label)) throw Object.assign(new Error('synthetic models DNS failure'), { cause: { code: 'ENOTFOUND' } })
        return json({ models: clone(identity.models) })
      }
      if (url.pathname === '/v1/responses') {
        upstream.push({ label: identity.label, bearer, body: JSON.parse(options.body), redirect: options.redirect })
        if (responseFailures.has(identity.label)) throw Object.assign(new Error('synthetic response network failure'), { cause: { code: 'ENETUNREACH' } })
        if (responseStatuses.has(identity.label)) { const status = responseStatuses.get(identity.label); return json({ error: { code: status === 429 ? 'subscription_sharing_usage_limit_exceeded' : 'subscription_sharing_unavailable', message: 'Synthetic account limit' } }, status) }
        return new Response('data: ' + JSON.stringify({ type: 'response.completed', fixtureAccount: identity.label }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } })
      }
    }
    if (url.hostname === 'registry.npmjs.org' || url.hostname === 'registry.npmmirror.com') return json({ version: '0.0.0' })
    assert.fail('unexpected external fetch blocked by fixture: ' + url.href)
  }

  function effect(fn) {
    const cleanup = fn()
    if (typeof cleanup === 'function') disposers.push(cleanup)
    else if (cleanup && typeof cleanup.then === 'function') cleanup.then(value => { if (typeof value === 'function') disposers.push(value) })
    return cleanup
  }
  async function boot() {
    const plugin = (await import('../../src/host.js?account-fixture=' + randomUUID())).default
    assert.equal(typeof plugin.apply, 'function')
    let route
    syncCallbacks = []
    disposers = []
    plugin.apply({
      credentials, settings,
      shell: { async run(command) { opened.push(command); return { exitCode: 0 } } },
      get(name) {
        if (name === 'agentDefaultModel') return {
          currentSelection() { return clone(selection) },
          async saveSelection(next) { selection = clone(next); selections.push(clone(next)) },
        }
        return undefined
      },
      interval(fn) { syncCallbacks.push(fn) },
      effect,
      inject(_names, fn) { fn({ connection: { requestRejection() {} }, effect, webServer: { register(value) { route = value; return () => {} } } }) },
    })
    assert.ok(route, 'real plugin.apply registers its public RPC handler')
    server = createServer(route.handler)
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = 'http://127.0.0.1:' + server.address().port + route.path + '/'
    generation++
  }
  async function dispose() {
    for (const cleanup of disposers.reverse()) await cleanup()
    disposers = []
    if (server) {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      server = null
    }
  }
  async function rpc(method, args, requestMethod = args === undefined ? 'GET' : 'POST') {
    const response = await originalFetch(base + method, {
      method: requestMethod, headers: { 'content-type': 'application/json' },
      ...(requestMethod === 'POST' ? { body: JSON.stringify(args || {}) } : {}), signal: AbortSignal.timeout(5000),
    })
    const body = await response.json()
    return { status: response.status, body }
  }
  async function status() {
    const result = await rpc('getCodexBridgeStatus')
    assert.equal(result.status, 200)
    return result.body
  }
  async function begin(label, { accountId, displayName = label, language = 'en', add = true } = {}) {
    const result = await rpc(add ? 'addCodexAccount' : 'startCodexOAuth', { language, displayName, ...(accountId ? { accountId } : {}) })
    assert.equal(result.status, 200)
    assert.equal(result.body.ok, true, 'OAuth start ' + label + ': ' + JSON.stringify(result.body))
    return { ...result.body, label, authorize: new URL(result.body.authorizeUrl) }
  }
  async function callback(started, options = {}) {
    const identity = {
      label: started.label, clientId: options.clientId || 'oaiapp_fixture_' + started.label,
      subject: options.subject || 'subject-' + started.label,
      email: options.email || started.label.toLowerCase() + '@fixture.invalid',
      models: options.models || [
        { slug: 'shared-model', display_name: started.label + ' shared model', visibility: 'list', supported_reasoning_levels: [{ effort: started.label === 'B' ? 'low' : 'high' }] },
        { slug: started.label.toLowerCase() + '-only', display_name: started.label + ' only model', visibility: 'list' },
      ],
    }
    const code = 'fixture-code-' + randomUUID()
    codes.set(code, { identity, authorize: started.authorize, tokenOptions: options.tokenOptions || {}, pkceFailure: options.pkceFailure })
    const target = new URL(started.authorize.searchParams.get('redirect_uri'))
    target.searchParams.set('code', code)
    target.searchParams.set('state', options.state || started.authorize.searchParams.get('state'))
    target.searchParams.set('client_id', identity.clientId)
    const response = await originalFetch(target, { signal: AbortSignal.timeout(4000) })
    await response.text()
    return { status: response.status, identity }
  }
  async function settled() {
    return eventually(async () => { const result = await status(); return !result.oauthInFlight && result }, 'OAuth should settle')
  }
  async function bind(label, options = {}) {
    const started = await begin(label, options)
    const result = await callback(started, options)
    assert.equal(result.status, 200)
    const all = await settled()
    const entry = all.accounts.find(account => account.id === started.accountId)
    assert.ok(entry?.bound && entry.ok, 'OAuth binds ' + label + ': ' + JSON.stringify(all))
    return { ...started, identity: result.identity }
  }
  async function proxy(accountId, { token, model = 'shared-model', marker = accountId } = {}) {
    const entry = (await status()).accounts.find(account => account.id === accountId)
    assert.ok(entry, 'account exists for proxy request: ' + accountId)
    const provider = sections['llm-pi-ai'].providers[entry.providerId]
    assert.ok(provider, 'account has own registered provider')
    const response = await originalFetch(provider.baseURL + '/responses', {
      method: 'POST', headers: { authorization: 'Bearer ' + (token || values.get(entry.tokenRef)), 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: [{ role: 'user', content: marker }], store: true, stream: false }), signal: AbortSignal.timeout(4000),
    })
    return { status: response.status, text: await response.text() }
  }
  let legacySeed = null
  if (seedLegacy) {
    const identity = { label: 'LEGACY', clientId: 'oaiapp_legacy_registration', subject: 'legacy-subject', email: 'legacy@fixture.invalid', models: [{ slug: 'legacy-model', display_name: 'Legacy Model', visibility: 'list' }] }
    const tokens = issue(identity)
    const hostId = 'urn:uuid:11111111-1111-4111-8111-111111111111'
    legacySeed = { version: 1, clientId: identity.clientId, hostId, subject: identity.subject, email: identity.email, plan: 'plus', planExpiresAt: null,
      accessToken: tokens.access_token, refreshToken: tokens.refresh_token, idToken: tokens.id_token,
      expiresAt: Date.now() + 3600000, earliestRefreshAt: null, scopes: scope.split(' '), savedAt: '2026-12-01T00:00:00.000Z' }
    const bindFlag = { version: 2, bound: true, boundAt: '2026-12-01T00:00:00.000Z', clientId: identity.clientId, hostId, email: identity.email, plan: 'plus',
      models: [{ id: 'legacy-model', name: 'Legacy Model', reasoningEfforts: { high: 'high' } }], modelCatalogVersion: 2, routeOwned: true, credentialManaged: true }
    writeFileSync(join(directory, 'host-id'), hostId, { mode: 0o600 })
    writeFileSync(join(directory, 'siwc-bind.json'), JSON.stringify(bindFlag), { mode: 0o600 })
    if (seedLegacy === 'file') writeFileSync(join(directory, 'siwc-session.json'), JSON.stringify(legacySeed), { mode: 0o600 })
    else records.set('chatgpt-sub/session', { kind: 'grant', payload: clone(legacySeed) })
    values.set('CHATGPT_SIWC_TOKEN', legacySeed.accessToken)
    sections['llm-pi-ai'].providers['chatgpt-siwc'] = { displayName: 'ChatGPT', api: 'openai-responses', apiKeyEnv: 'CHATGPT_SIWC_TOKEN', baseURL: 'http://127.0.0.1:1/v1', models: clone(bindFlag.models), compat: { userPreserved: true }, defaultContextWindow: 654321 }
  }
  if (fileOnly) { delete credentials.readRecord; delete credentials.modifyRecord; delete credentials.deleteRecord }
  await boot()
  return {
    directory, records, values, credentials, sections, mutations, selections, opened, legacySeed,
    upstream, tokenRequests, revocations, modelFailures, responseFailures, responseStatuses,
    rpc, status, begin, callback, settled, bind, proxy, dispose,
    selection: () => clone(selection), generation: () => generation,
    queueRefresh(label, plan) { const list = refreshPlans.get(label) || []; list.push(plan); refreshPlans.set(label, list) },
    setRevokeStatus(value) { revokeStatus = value },
    async expire(accountId, offset = -1000) {
      const expiresAt = Date.now() + offset
      await credentials.modifyRecord(sessionKey(accountId), record => { assert.ok(record?.payload); record.payload.expiresAt = expiresAt; return record })
      const file = join(directory, accountId === 'acct-1' ? 'siwc-session.json' : 'siwc-session-' + accountId.slice(5) + '.json')
      if (existsSync(file)) { const stored = JSON.parse(readFileSync(file, 'utf8')); stored.expiresAt = expiresAt; writeFileSync(file, JSON.stringify(stored), { mode: 0o600 }) }
    },
    sync() { return Promise.all(syncCallbacks.map(fn => fn())) },
    async restart() { await dispose(); await boot(); await this.sync() },
    async close() {
      await dispose()
      globalThis.fetch = originalFetch
      for (const name of Object.keys(env)) {
        if (previousEnvironment[name] === undefined) delete process.env[name]
        else process.env[name] = previousEnvironment[name]
      }
      rmSync(directory, { recursive: true, force: true })
    },
  }
}
