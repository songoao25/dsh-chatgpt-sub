// Regression for 0.11.5 (a914db82de83779913847957117bfc6aabd9f371) -> multi-account.
// The legacy runtime below preserves that release's record-only refresh behavior:
// parseSession omits issuer, refresh updates only the record, and the shadow stays old.
// Characterized against the real baseline host before this test was added. Runtime
// tests need neither Git history nor an installed old package; all identities and I/O
// come from the synthetic fixture. The upgraded host/RPC/storage/proxy are production.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { accountFromIdToken, refreshTokens, verifyIdToken } from '../src/siwc.js'
import { createSessionStore } from '../src/account-storage.js'
import { createAccountFixture, sessionKey, signedIdToken } from './helpers/account-fixture.mjs'

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const payload = (f, id) => structuredClone(f.records.get(sessionKey(id))?.payload)

// Exact 0.11.5 grant projection: issuer was not a known field in that release.
function parseLegacySession(record) {
  const value = record && record.kind === 'grant' ? record.payload : undefined
  if (!value || typeof value !== 'object' || value.version !== 1) return null
  if (typeof value.clientId !== 'string' || typeof value.accessToken !== 'string') return null
  if (typeof value.expiresAt !== 'number' || !isFinite(value.expiresAt)) return null
  return {
    version: 1, clientId: value.clientId,
    hostId: typeof value.hostId === 'string' ? value.hostId : null,
    subject: typeof value.subject === 'string' ? value.subject : null,
    email: typeof value.email === 'string' ? value.email : null,
    plan: typeof value.plan === 'string' ? value.plan : null,
    idToken: typeof value.idToken === 'string' ? value.idToken : null,
    accessToken: value.accessToken,
    refreshToken: typeof value.refreshToken === 'string' && value.refreshToken.length > 0 ? value.refreshToken : null,
    expiresAt: value.expiresAt,
    planExpiresAt: typeof value.planExpiresAt === 'number' ? value.planExpiresAt : null,
    earliestRefreshAt: typeof value.earliestRefreshAt === 'number' ? value.earliestRefreshAt : null,
    scopes: Array.isArray(value.scopes) ? value.scopes.filter(item => typeof item === 'string') : [],
    savedAt: typeof value.savedAt === 'string' ? value.savedAt : null,
  }
}

async function legacyRecordRefresh(f) {
  await f.credentials.modifyRecord('chatgpt-sub/session', async record => {
    const current = parseLegacySession(record)
    assert.ok(current, 'baseline runtime reads the original acct-1 grant')
    assert.ok(current.expiresAt - 600000 <= Date.now(), 'real 0.11.5 refresh-ahead condition is reached')
    const now = Date.now()
    const result = await refreshTokens({ clientId: current.clientId, refreshToken: current.refreshToken }, AbortSignal.timeout(20000))
    assert.equal(result.ok, true, 'synthetic official token endpoint rotates the legacy grant')
    const next = Object.assign({}, current, {
      accessToken: result.tokens.accessToken,
      refreshToken: result.tokens.refreshToken || current.refreshToken,
      idToken: result.tokens.idToken || current.idToken,
      expiresAt: now + result.tokens.expiresIn * 1000,
      earliestRefreshAt: result.tokens.earliestRefreshAt,
      scopes: result.tokens.scopes.length > 0 ? result.tokens.scopes : current.scopes,
      savedAt: new Date(now).toISOString(),
    })
    if (result.tokens.idToken) {
      const account = accountFromIdToken(result.tokens.idToken)
      for (const field of ['subject', 'email', 'plan', 'planExpiresAt']) if (account[field]) next[field] = account[field]
    }
    return { kind: 'grant', payload: JSON.parse(JSON.stringify(next)) }
  })
}

async function prepareDowngrade(f, { historicalExpired = false } = {}) {
  // A is genuinely inside the official refresh-ahead window. Do not mutate
  // expiresAt in the shadow: that would invalidate the real committed anchor.
  const a = await f.bind('A', { tokenOptions: { expiresIn: 60 } })
  const b = await f.bind('B')
  const shadowFile = join(f.directory, 'siwc-session.json')
  if (historicalExpired) {
    const original = payload(f, a.accountId)
    const claims = JSON.parse(Buffer.from(original.idToken.split('.')[1], 'base64url').toString())
    const session = { ...original, idToken: signedIdToken({ ...claims, exp: Math.floor(Date.now() / 1000) - 60 }) }
    const store = createSessionStore({
      names: { id: 'acct-1', legacy: true, sessionKey: 'chatgpt-sub/session', sessionFile: shadowFile },
      credentials: f.credentials,
      parseSession: record => record?.kind === 'grant' && record.payload?.version === 1 ? structuredClone(record.payload) : null,
    })
    await store.save(session, original)
    await assert.rejects(verifyIdToken(session.idToken, { clientId: session.clientId }), /expired/, 'ordinary login verification still rejects expired identity tokens')
  }
  const shadowBytes = readFileSync(shadowFile)
  const shadow = JSON.parse(shadowBytes)
  const journalFile = shadowFile + '.journal.json'
  const journal = JSON.parse(readFileSync(journalFile, 'utf8'))
  assert.equal(journal.phase, 'committed')
  assert.equal(journal.after, hash(shadow), 'committed journal authenticates the original shadow generation')
  const bBefore = payload(f, b.accountId)
  const logins = f.tokenRequests.filter(request => request.grant_type === 'authorization_code').length
  await f.dispose()
  await legacyRecordRefresh(f)
  const record = payload(f, a.accountId)
  assert.equal(Object.hasOwn(record, 'issuer'), false, '0.11.5 drops issuer during its projection')
  assert.notEqual(record.accessToken, shadow.accessToken)
  assert.notEqual(record.refreshToken, shadow.refreshToken)
  assert.ok(Date.parse(record.savedAt) > Date.parse(shadow.savedAt))
  assert.deepEqual(readFileSync(shadowFile), shadowBytes, '0.11.5 record-capable host never updates the file shadow')
  assert.deepEqual(payload(f, b.accountId), bBefore, 'legacy single-account runtime has no access to account B')
  return { a, b, bBefore, shadowFile, shadowBytes, journalFile, logins }
}

let passed = 0, failed = 0
async function scenario(name, check) {
  const f = await createAccountFixture()
  try { await check(f); passed++; console.log('PASS ' + name) }
  catch (error) { failed++; console.error('FAIL ' + name + ': ' + error.message) }
  finally { await f.close() }
}

for (const historicalExpired of [false, true]) {
await scenario('0.11.5 record-only rotation upgrades without signing in again; historical expiry=' + historicalExpired, async f => {
  const old = await prepareDowngrade(f, { historicalExpired })
  const rotated = payload(f, old.a.accountId)
  await f.restart()
  const entry = (await f.status()).accounts.find(item => item.id === old.a.accountId)
  assert.equal(entry?.ok, true, 'upgraded A must reconnect automatically; got ' + (entry?.error?.code || 'unknown state'))
  assert.equal(f.tokenRequests.filter(request => request.grant_type === 'authorization_code').length, old.logins, 'automatic recovery never opens another authorization flow')
  assert.equal(payload(f, old.a.accountId).refreshToken, rotated.refreshToken, 'recovery retains the already-rotated refresh token')
  assert.equal(payload(f, old.a.accountId).issuer, 'https://auth.openai.com')
  assert.equal(JSON.parse(readFileSync(old.shadowFile, 'utf8')).refreshToken, rotated.refreshToken, 'legacy shadow catches up to the accepted record')
  assert.deepEqual(payload(f, old.b.accountId), old.bBefore)
  assert.equal((await f.proxy(old.a.accountId)).status, 200)
  assert.equal((await f.proxy(old.b.accountId)).status, 200)
  assert.ok(readdirSync(f.directory).some(name => name.startsWith('siwc-session.json.backup-') && readFileSync(join(f.directory, name)).equals(old.shadowBytes)), 'original shadow remains byte-for-byte recoverable')
})
}

for (const mode of ['missing-anchor', 'different-client', 'bad-signature', 'expired-candidate']) {
  await scenario('unproven legacy candidate remains isolated: ' + mode, async f => {
    const old = await prepareDowngrade(f)
    if (mode === 'missing-anchor') unlinkSync(old.journalFile)
    else await f.credentials.modifyRecord(sessionKey(old.a.accountId), record => {
      if (mode === 'different-client') {
        const claims = JSON.parse(Buffer.from(record.payload.idToken.split('.')[1], 'base64url').toString())
        record.payload.clientId = 'oaiapp_other_registration'
        record.payload.idToken = signedIdToken({ ...claims, aud: 'oaiapp_other_registration' })
      } else if (mode === 'expired-candidate') {
        const claims = JSON.parse(Buffer.from(record.payload.idToken.split('.')[1], 'base64url').toString())
        record.payload.idToken = signedIdToken({ ...claims, exp: Math.floor(Date.now() / 1000) - 60 })
      } else {
        const parts = record.payload.idToken.split('.')
        parts[2] = (parts[2][0] === 'A' ? 'B' : 'A') + parts[2].slice(1)
        record.payload.idToken = parts.join('.')
      }
      return record
    })
    const before = payload(f, old.a.accountId)
    await f.restart()
    const entry = (await f.status()).accounts.find(item => item.id === old.a.accountId)
    assert.equal(entry?.ok, false)
    assert.equal(entry?.error?.code, 'storage.conflict')
    assert.deepEqual(payload(f, old.a.accountId), before, 'ambiguous record is preserved without credential overwrite')
    assert.deepEqual(readFileSync(old.shadowFile), old.shadowBytes, 'ambiguous shadow is preserved without credential overwrite')
    assert.deepEqual(payload(f, old.b.accountId), old.bBefore)
    assert.equal((await f.proxy(old.b.accountId)).status, 200)
    assert.equal(f.tokenRequests.filter(request => request.grant_type === 'authorization_code').length, old.logins)
    assert.equal(existsSync(old.shadowFile), true)
  })
}

console.log('legacy rollback runtime: ' + passed + ' PASS; ' + failed + ' FAIL')
if (failed) process.exitCode = 1
