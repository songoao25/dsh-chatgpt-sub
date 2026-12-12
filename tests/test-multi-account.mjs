// Integration tests execute production OAuth, account controllers, RPC and loopback proxies.
// External identity/token/model/Responses endpoints and DSH persistence are synthetic doubles.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createAccountFixture, sessionKey, deferred, eventually } from './helpers/account-fixture.mjs'
import { applyPayload, rollbackPayload } from '../src/self-update.js'

let passed = 0, failed = 0
async function scenario(name, action, options) {
  const fixture = await createAccountFixture(options)
  try { await action(fixture); console.log('PASS ' + name); passed++ }
  catch (error) { failed++; console.error('FAIL ' + name + '\n' + error.message + '\n' + error.stack?.split('\n').find(line => line.includes('test-multi-account.mjs:'))) }
  finally { await fixture.close() }
}
const account = async (f, id) => (await f.status()).accounts.find(a => a.id === id)
const record = (f, id) => f.records.get(sessionKey(id))?.payload
const snapshot = (f, id) => structuredClone(record(f, id))
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

await scenario('A/B/C bind independently; parallel inference and model catalog isolation; restart', async f => {
  const a = await f.bind('A'), oldA = snapshot(f, a.accountId)
  const b = await f.bind('B'), oldB = snapshot(f, b.accountId)
  const c = await f.bind('C')
  assert.deepEqual(record(f, a.accountId), oldA)
  assert.deepEqual(record(f, b.accountId), oldB)
  const entries = (await f.status()).accounts
  assert.equal(entries.length, 3)
  assert.equal(new Set(entries.map(e => e.providerId)).size, 3)
  assert.equal(new Set(entries.map(e => e.tokenRef)).size, 3)
  const providers = entries.map(e => f.sections['llm-pi-ai'].providers[e.providerId])
  assert.equal(new Set(providers.map(p => p.baseURL)).size, 3)
  assert.ok(providers.every(p => new URL(p.baseURL).hostname === '127.0.0.1'))
  assert.equal(entries[0].providerId, 'chatgpt-siwc')
  assert.equal(entries[0].tokenRef, 'CHATGPT_SIWC_TOKEN')
  assert.ok(providers[0].models.some(m => m.id === 'a-only'))
  assert.ok(providers[1].models.some(m => m.id === 'b-only'))
  assert.ok(!providers[1].models.some(m => m.id === 'a-only'))
  const replies = await Promise.all([f.proxy(a.accountId), f.proxy(b.accountId), f.proxy(c.accountId)])
  assert.ok(replies.every(r => r.status === 200))
  assert.deepEqual(f.upstream.map(r => r.label).sort(), ['A', 'B', 'C'])
  assert.ok(f.upstream.every(r => r.redirect === 'error' && r.body.store === false))
  const beforeRestart = entries.map(e => [e.id, e.providerId, e.tokenRef])
  await f.restart()
  assert.deepEqual((await f.status()).accounts.map(e => [e.id, e.providerId, e.tokenRef]), beforeRestart)
  assert.equal((await f.proxy(b.accountId)).status, 200)
})

await scenario('foreign Bearer fails on another account proxy; no-token fails; routes preserve custom fields', async f => {
  const a = await f.bind('A'), b = await f.bind('B')
  const ae = await account(f, a.accountId), be = await account(f, b.accountId)
  const priorCalls = f.upstream.length
  assert.equal((await f.proxy(a.accountId, { token: f.values.get(be.tokenRef) })).status, 401)
  assert.equal(f.upstream.length, priorCalls)
  const provider = f.sections['llm-pi-ai'].providers[ae.providerId]
  assert.equal((await fetch(provider.baseURL + '/models')).status, 401)
  provider.fixtureProviderSetting = 'preserve-user-option'
  provider.defaultContextWindow = 123456
  provider.compat = { ...provider.compat, fixtureCustom: true }
  provider.models[0].reasoningEfforts = ['minimal', 'high']
  provider.models[0].fixtureCustom = 'keep'
  await f.sync()
  const next = f.sections['llm-pi-ai'].providers[ae.providerId]
  assert.equal(next.compat.fixtureCustom, true)
  assert.equal(next.fixtureProviderSetting, 'preserve-user-option')
  assert.equal(next.defaultContextWindow, 123456)
  assert.deepEqual(next.models[0].reasoningEfforts, ['minimal', 'high'])
  assert.equal(next.models[0].fixtureCustom, 'keep')
})

await scenario('per-account refresh single-flight rotates only A; B serves while A refresh waits', async f => {
  const a = await f.bind('A'), b = await f.bind('B')
  const oldA = snapshot(f, a.accountId), oldB = snapshot(f, b.accountId)
  const started = deferred(), release = deferred()
  f.queueRefresh('A', async ({ issue }) => { started.resolve(); await release.promise; return json(issue()) })
  await f.expire(a.accountId)
  const pending = Promise.all([f.sync(), f.sync(), f.sync()])
  await started.promise
  assert.equal((await f.proxy(b.accountId)).status, 200)
  release.resolve()
  await pending
  assert.equal(f.tokenRequests.filter(r => r.grant_type === 'refresh_token' && r.client_id === oldA.clientId).length, 1)
  assert.notEqual(record(f, a.accountId).accessToken, oldA.accessToken)
  assert.notEqual(record(f, a.accountId).refreshToken, oldA.refreshToken)
  assert.deepEqual(record(f, b.accountId), oldB)
  assert.equal((await f.proxy(a.accountId)).status, 200)
})

await scenario('temporary refresh network error retains grant; terminal failure isolates A from B', async f => {
  const a = await f.bind('A'), b = await f.bind('B')
  const oldA = snapshot(f, a.accountId), oldB = snapshot(f, b.accountId)
  f.queueRefresh('A', () => { throw Object.assign(new Error('synthetic network interruption'), { cause: { code: 'ENETUNREACH' } }) })
  await f.expire(a.accountId, 60000)
  await f.sync()
  assert.equal(record(f, a.accountId).refreshToken, oldA.refreshToken)
  assert.equal((await f.proxy(b.accountId)).status, 200)
  f.queueRefresh('A', () => json({ error: 'invalid_grant' }, 400))
  await f.expire(a.accountId)
  await f.sync()
  assert.equal((await account(f, a.accountId)).ok, false)
  assert.deepEqual(record(f, b.accountId), oldB)
  assert.equal((await f.proxy(b.accountId)).status, 200)
})

await scenario('refresh signed with wrong subject never changes target identity or another account', async f => {
  const a = await f.bind('A'), b = await f.bind('B')
  const original = snapshot(f, a.accountId), oldB = snapshot(f, b.accountId)
  f.queueRefresh('A', ({ issue }) => json(issue({ claims: { sub: 'foreign-subject' } })))
  await f.expire(a.accountId)
  await f.sync()
  assert.equal(record(f, a.accountId).subject, original.subject)
  assert.equal(record(f, a.accountId).accessToken, original.accessToken)
  assert.deepEqual(record(f, b.accountId), oldB)
  assert.equal((await f.proxy(b.accountId)).status, 200)
})

await scenario('Provider name conflict leaves a user-owned route untouched and commits no new credential', async f => {
  const userRoute = structuredClone(f.sections['llm-pi-ai'].providers['chatgpt-siwc'])
  const attempt = await f.begin('A')
  await f.callback(attempt)
  await f.settled()
  assert.deepEqual(f.sections['llm-pi-ai'].providers['chatgpt-siwc'], userRoute)
  assert.equal(f.records.get('chatgpt-sub/session'), undefined)
  assert.equal(f.values.get('CHATGPT_SIWC_TOKEN'), undefined)
}, { providers: { 'chatgpt-siwc': { displayName: 'User owned', apiKeyEnv: 'USER_OWN_TOKEN', models: [{ id: 'user-model' }] } } })

await scenario('same email and subject with different issued client registrations remain independent', async f => {
  const common = { email: 'same@fixture.invalid', subject: 'same-subject' }
  const a = await f.bind('A', { ...common, clientId: 'oaiapp_distinct_a' })
  const b = await f.bind('B', { ...common, clientId: 'oaiapp_distinct_b' })
  assert.notEqual(a.accountId, b.accountId)
  assert.equal((await f.status()).accounts.length, 2)
  assert.equal(record(f, a.accountId).clientId, 'oaiapp_distinct_a')
  assert.equal(record(f, b.accountId).clientId, 'oaiapp_distinct_b')
  assert.equal(record(f, a.accountId).subject, record(f, b.accountId).subject)
})

await scenario('reauthorization uses own client and hints, stable host; identity mismatch preserves both grants', async f => {
  const a = await f.bind('A'), b = await f.bind('B')
  const oldA = snapshot(f, a.accountId), oldB = snapshot(f, b.accountId)
  const attempt = await f.begin('A', { add: false, accountId: a.accountId })
  const q = attempt.authorize.searchParams
  assert.equal(q.get('client_id'), oldA.clientId)
  assert.equal(q.get('ext_agent_host_id'), a.authorize.searchParams.get('ext_agent_host_id'))
  assert.equal(q.has('agent_name_hint'), false)
  assert.equal(q.get('id_token_hint'), oldA.idToken)
  assert.equal(q.get('login_hint'), oldA.email)
  assert.notEqual(q.get('state'), a.authorize.searchParams.get('state'))
  assert.notEqual(q.get('nonce'), a.authorize.searchParams.get('nonce'))
  assert.notEqual(q.get('code_challenge'), a.authorize.searchParams.get('code_challenge'))
  await f.callback(attempt, { clientId: oldA.clientId, subject: 'foreign-subject' })
  await f.settled()
  assert.deepEqual(record(f, a.accountId), oldA)
  assert.deepEqual(record(f, b.accountId), oldB)
  const correct = await f.begin('A', { add: false, accountId: a.accountId })
  await f.callback(correct, { clientId: oldA.clientId, subject: oldA.subject })
  await f.settled()
  assert.notEqual(record(f, a.accountId).accessToken, oldA.accessToken)
  assert.deepEqual(record(f, b.accountId), oldB)
})

await scenario('OAuth bad state, nonce and PKCE never replace a healthy account', async f => {
  const a = await f.bind('A'), oldA = snapshot(f, a.accountId)
  let attempt = await f.begin('BAD-STATE')
  assert.equal((await f.callback(attempt, { state: 'wrong-state' })).status, 400)
  await f.callback(attempt)
  await f.settled()
  for (const options of [{ tokenOptions: { claims: { nonce: 'wrong-nonce' } } }, { pkceFailure: true }]) {
    attempt = await f.begin('REJECTED-' + Math.random())
    await f.callback(attempt, options)
    await f.settled()
    assert.equal(record(f, attempt.accountId), undefined)
    assert.deepEqual(record(f, a.accountId), oldA)
  }
})

await scenario('default and per-account model selections do not rewrite existing session provider references', async f => {
  const a = await f.bind('A'), initialSelection = f.selection()
  const existingConversation = { provider: (await account(f, a.accountId)).providerId, model: 'shared-model' }
  const b = await f.bind('B')
  assert.deepEqual(f.selection(), initialSelection, 'adding B must not seize default from A')
  const result = await f.rpc('setDefaultAccount', { accountId: b.accountId })
  assert.equal(result.body.ok, true)
  assert.equal(f.selection().provider, (await account(f, b.accountId)).providerId)
  assert.equal(existingConversation.provider, 'chatgpt-siwc')
  const modelResult = await f.rpc('setAccountDefaultModel', { accountId: a.accountId, model: 'a-only' })
  assert.equal(modelResult.body.ok, true)
  assert.equal((await account(f, a.accountId)).defaultModel?.id || (await account(f, a.accountId)).defaultModel, 'a-only')
  assert.equal(f.selection().provider, (await account(f, b.accountId)).providerId)
})

await scenario('reauthorization preserves a user-selected per-account default model', async f => {
  const a = await f.bind('A')
  const chosen = await f.rpc('setAccountDefaultModel', { accountId: a.accountId, model: 'a-only' })
  assert.equal(chosen.body.ok, true)
  const prior = f.selection()
  assert.equal(prior.model, 'a-only')
  const attempt = await f.begin('A', { add: false, accountId: a.accountId })
  await f.callback(attempt, { clientId: a.identity.clientId, subject: a.identity.subject })
  await f.settled()
  assert.equal(f.selection().model, prior.model)
  assert.equal((await account(f, a.accountId)).defaultModel, 'a-only')
})

await scenario('reauthorization keeps the pre-bind restore point so unbind leaves no dangling default selection', async f => {
  const initial = f.selection()
  const a = await f.bind('A')
  const providerId = (await account(f, a.accountId)).providerId
  assert.equal(f.selection().provider, providerId)
  const attempt = await f.begin('A', { add: false, accountId: a.accountId })
  await f.callback(attempt, { clientId: a.identity.clientId, subject: a.identity.subject })
  await f.settled()
  // 重新授权不得抢走全局默认，也不得抹掉 bind 记下的原 Provider 恢复点。
  assert.equal(f.selection().provider, providerId, 'reauth must not seize a different default provider')
  const deleted = await f.rpc('unbindCodex', { accountId: a.accountId })
  assert.equal(deleted.body.ok, true)
  assert.equal(f.sections['llm-pi-ai'].providers[providerId], undefined)
  assert.notEqual(f.selection().provider, providerId, 'default selection must not point at the deleted provider')
  assert.deepEqual(f.selection(), initial, 'unbind must restore the selection captured before the first bind')
})

await scenario('the name typed in the add-account dialog reaches the account card and its provider label', async f => {
  const work = await f.bind('Work Laptop')
  const entry = await account(f, work.accountId)
  // 弹窗里填的名字必须落进索引条目，而不是被授权流程丢掉后退回自动编号。
  assert.equal(entry.displayName, 'Work Laptop')
  assert.equal(f.sections['llm-pi-ai'].providers[entry.providerId].displayName, 'ChatGPT · Work Laptop')
})

await scenario('delete only A with remote revocation failure reported; retired provider identity never reused', async f => {
  const a = await f.bind('A'), b = await f.bind('B'), c = await f.bind('C')
  const oldB = snapshot(f, b.accountId), oldC = snapshot(f, c.accountId)
  f.setRevokeStatus(503)
  const deleted = await f.rpc('unbindCodex', { accountId: a.accountId })
  assert.equal(deleted.body.ok, true)
  assert.equal(deleted.body.revokeFailed, true)
  assert.equal(record(f, a.accountId), undefined)
  assert.deepEqual(record(f, b.accountId), oldB)
  assert.deepEqual(record(f, c.accountId), oldC)
  assert.equal(f.sections['llm-pi-ai'].providers['chatgpt-siwc'], undefined)
  assert.ok(f.revocations.every(r => r.client_id === a.identity.clientId))
  assert.equal((await f.proxy(b.accountId)).status, 200)
  const d = await f.bind('D')
  assert.ok(![a.accountId, b.accountId, c.accountId].includes(d.accountId))
})

await scenario('explicit unbind tolerates a missing or corrupt legacy shadow and removes every target secret backup', async f => {
  const { readdirSync, unlinkSync } = await import('node:fs')
  const a = await f.bind('A'), b = await f.bind('B')
  const own = snapshot(f, a.accountId), other = snapshot(f, b.accountId)
  const sessionFile = join(f.directory, 'siwc-session.json')
  if (existsSync(sessionFile)) unlinkSync(sessionFile)
  writeFileSync(sessionFile + '.backup-fixture', JSON.stringify(own))
  writeFileSync(sessionFile + '.record-quarantine-fixture.json', JSON.stringify({ kind: 'grant', payload: own }))
  writeFileSync(sessionFile, '{broken')
  const result = await f.rpc('unbindCodex', { accountId: a.accountId })
  assert.equal(result.body.ok, true)
  assert.equal(record(f, a.accountId), undefined)
  assert.deepEqual(record(f, b.accountId), other)
  for (const filename of readdirSync(f.directory).filter(name => name.startsWith('siwc-session.json'))) {
    const text = readFileSync(join(f.directory, filename), 'utf8')
    assert.ok(!text.includes(own.refreshToken) && !text.includes(own.accessToken), 'target secret survived explicit removal in ' + filename)
  }
  assert.equal((await f.proxy(b.accountId)).status, 200)
})

await scenario('unlink waits for in-flight refresh and never resurrects the removed session', async f => {
  const a = await f.bind('A'), b = await f.bind('B')
  const started = deferred(), release = deferred()
  f.queueRefresh('A', async ({ issue }) => { started.resolve(); await release.promise; return json(issue()) })
  await f.expire(a.accountId)
  const syncing = f.sync()
  await started.promise
  const deleting = f.rpc('unbindCodex', { accountId: a.accountId })
  assert.equal((await f.proxy(b.accountId)).status, 200)
  release.resolve()
  await syncing
  assert.equal((await deleting).body.ok, true)
  assert.equal(record(f, a.accountId), undefined)
  await f.restart()
  assert.equal(record(f, a.accountId), undefined)
  assert.equal((await f.proxy(b.accountId)).status, 200)
})

await scenario('429 and 503 report only the selected account, retain grants and never rotate accounts', async f => {
  const a = await f.bind('A'), b = await f.bind('B')
  const oldA = snapshot(f, a.accountId), oldB = snapshot(f, b.accountId)
  f.responseStatuses.set('A', 429)
  assert.equal((await f.proxy(a.accountId)).status, 429)
  const afterLimit = f.upstream.length
  assert.equal((await f.proxy(a.accountId)).status, 429)
  assert.equal(f.upstream.length, afterLimit, 'quota pause must stop another upstream inference on A')
  assert.equal((await f.proxy(b.accountId)).status, 200)
  assert.ok((await account(f, a.accountId)).error)
  assert.deepEqual(record(f, a.accountId), oldA)
  assert.deepEqual(record(f, b.accountId), oldB)
  f.responseStatuses.set('A', 503)
  assert.equal((await f.rpc('retryAccount', { accountId: a.accountId })).body.ok, true)
  const response = await f.proxy(a.accountId)
  assert.equal(response.status, 503)
  const afterUnavailable = f.upstream.length
  assert.equal((await f.proxy(a.accountId)).status, 503)
  assert.equal(f.upstream.length, afterUnavailable, '503 must back off before another upstream inference')
  assert.equal((await f.proxy(b.accountId)).status, 200)
  assert.ok(f.upstream.every(r => r.body.input[0].content !== a.accountId || r.label === 'A'))
})

await scenario('unload/reinstall preserves all accounts; updater and rollback touch only distribution payload', async f => {
  const a = await f.bind('A'), b = await f.bind('B')
  const beforeA = snapshot(f, a.accountId), beforeB = snapshot(f, b.accountId)
  const indexFile = join(f.directory, 'accounts.json')
  const index = existsSync(indexFile) ? readFileSync(indexFile) : null
  const packageDir = mkdtempSync(join(tmpdir(), 'dsh-update-multi-'))
  try {
    mkdirSync(join(packageDir, 'lib'))
    writeFileSync(join(packageDir, 'lib/index.js'), 'old distribution')
    const backupDir = join(packageDir, '.update-backup')
    const applied = applyPayload([{ path: 'lib/index.js', data: Buffer.from('new distribution') }], { packageDir, backupDir })
    assert.equal(readFileSync(join(packageDir, 'lib/index.js'), 'utf8'), 'new distribution')
    await f.restart()
    assert.deepEqual(record(f, a.accountId), beforeA)
    assert.deepEqual(record(f, b.accountId), beforeB)
    rollbackPayload({ packageDir, ...applied })
    assert.equal(readFileSync(join(packageDir, 'lib/index.js'), 'utf8'), 'old distribution')
    await f.restart()
    assert.deepEqual(record(f, a.accountId), beforeA)
    assert.deepEqual(record(f, b.accountId), beforeB)
    if (index) assert.deepEqual(readFileSync(indexFile), index)
    assert.equal((await f.proxy(b.accountId)).status, 200)
  } finally { rmSync(packageDir, { recursive: true, force: true }) }
})

for (const mode of ['file', 'record']) {
  await scenario('old single-account ' + mode + ' migration is login-free, idempotent and preserves Provider settings', async f => {
    await f.sync()
    const migrated = await eventually(async () => { const entry = await account(f, 'acct-1'); return entry?.ok && entry }, 'legacy migration should connect original account')
    assert.equal(migrated.providerId, 'chatgpt-siwc')
    assert.equal(migrated.tokenRef, 'CHATGPT_SIWC_TOKEN')
    assert.equal(record(f, 'acct-1').refreshToken, f.legacySeed.refreshToken)
    assert.equal(record(f, 'acct-1').clientId, f.legacySeed.clientId)
    assert.equal(record(f, 'acct-1').hostId, f.legacySeed.hostId)
    assert.equal(f.tokenRequests.length, 0, 'unexpired legacy account never reauthorizes or refreshes during adoption')
    const provider = f.sections['llm-pi-ai'].providers['chatgpt-siwc']
    assert.equal(provider.compat.userPreserved, true)
    assert.equal(provider.defaultContextWindow, 654321)
    assert.deepEqual(provider.models[0].reasoningEfforts, { high: 'high' })
    const before = readFileSync(join(f.directory, 'accounts.json'))
    await f.restart()
    assert.deepEqual(readFileSync(join(f.directory, 'accounts.json')), before)
    assert.equal((await f.proxy('acct-1', { model: 'legacy-model' })).status, 200)
  }, { seedLegacy: mode })
}

await scenario('a file-only old host retains login and later adopts into a record-capable host', async f => {
  await f.sync()
  await eventually(async () => (await account(f, 'acct-1'))?.ok, 'file-only old host starts')
  assert.equal(f.records.size, 0)
  assert.equal((await f.proxy('acct-1', { model: 'legacy-model' })).status, 200)
  const locks = new Map()
  f.credentials.readRecord = async key => structuredClone(f.records.get(key))
  f.credentials.modifyRecord = async (key, change) => {
    const next = (locks.get(key) || Promise.resolve()).then(async () => { const value = await change(structuredClone(f.records.get(key))); if (value !== undefined) f.records.set(key, structuredClone(value)) })
    locks.set(key, next); await next
  }
  f.credentials.deleteRecord = async key => { await locks.get(key); f.records.delete(key) }
  await f.restart()
  assert.equal(record(f, 'acct-1').refreshToken, f.legacySeed.refreshToken)
  assert.equal(f.tokenRequests.length, 0)
}, { seedLegacy: 'file', fileOnly: true })

await scenario('corrupt index and binding metadata retain both independent credentials', async f => {
  const a = await f.bind('A'), b = await f.bind('B')
  const beforeA = snapshot(f, a.accountId), beforeB = snapshot(f, b.accountId)
  writeFileSync(join(f.directory, 'accounts.json'), '{broken')
  await f.restart()
  assert.equal((await f.status()).accounts.length, 2)
  assert.equal((await f.proxy(b.accountId)).status, 200)
  writeFileSync(join(f.directory, 'siwc-bind.json'), '{broken')
  await f.restart()
  assert.deepEqual(record(f, a.accountId), beforeA)
  assert.deepEqual(record(f, b.accountId), beforeB)
  assert.equal((await f.proxy(b.accountId)).status, 200)
})

console.log('multi-account integration: ' + passed + ' PASS; ' + failed + ' FAIL')
if (failed) process.exitCode = 1
