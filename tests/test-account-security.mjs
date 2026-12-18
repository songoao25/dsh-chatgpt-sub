import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { verifyIdToken, accountFromIdToken } from '../src/siwc.js'
import { startResponsesProxy } from '../src/proxy.js'
const { verifyHistoricalIdToken } = await import('../src/siwc.js')
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const originalFetch = globalThis.fetch
const jwt = claims => { const input = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture' })).toString('base64url') + '.' + Buffer.from(JSON.stringify(claims)).toString('base64url'); return input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url') }
const claims = { iss: 'https://auth.openai.com', sub: 'subject-one', aud: 'oaiapp_one', exp: Math.floor(Date.now() / 1000) + 3600 }
globalThis.fetch = async () => new Response(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture' }] }))
try {
  const historical = jwt({ ...claims, exp: Math.floor(Date.now() / 1000) - 3600 })
  assert.equal(typeof verifyHistoricalIdToken, 'function', 'historical identity verification is a separate API')
  await assert.rejects(verifyIdToken(historical, { clientId: 'oaiapp_one' }), /expired/i)
  assert.equal((await verifyHistoricalIdToken(historical, { clientId: 'oaiapp_one', subject: claims.sub, issuer: claims.iss })).sub, claims.sub)
  await assert.rejects(verifyHistoricalIdToken(historical, { clientId: 'oaiapp_two', subject: claims.sub, issuer: claims.iss }), /audience/i)
  await assert.rejects(verifyIdToken(jwt(claims), { clientId: 'oaiapp_one', subject: 'subject-two', issuer: claims.iss }), /subject/i)
  await assert.rejects(verifyIdToken(jwt(claims), { clientId: 'oaiapp_one', issuer: 'https://other.test' }), /issuer/i)
  await assert.rejects(verifyIdToken(jwt({ ...claims, aud: ['oaiapp_one', 'oaiapp_two'], azp: 'oaiapp_two' }), { clientId: 'oaiapp_one' }), /authorized party/i)
  assert.equal(accountFromIdToken(jwt(claims)).issuer, claims.iss)
  await assert.rejects(startResponsesProxy({ getAccessToken: () => 'one', upstreamOrigin: 'https://other.test' }), /upstream/i)
  let observed, attempts = 0
  let paused = false
  globalThis.fetch = async (_url, options) => { attempts++; observed = options; return new Response('{}', { status: 429 }) }
  let event
  const proxy = await startResponsesProxy({ getAccessToken: () => ['one', 'old-one'], getBlockedStatus: () => paused ? 429 : null, onUpstreamStatus: status => { event = status; if (status === 429) paused = true } })
  try {
    const foreign = await originalFetch(proxy.baseUrl + '/models', { headers: { authorization: 'Bearer two' } })
    assert.equal(foreign.status, 401)
    const own = await originalFetch(proxy.baseUrl + '/models', { headers: { authorization: 'Bearer one' } })
    assert.equal(own.status, 429)
    assert.equal(observed.redirect, 'error', 'bearer tokens never follow redirects')
    assert.equal(event, 429, 'account-level quota failure is observable')
    const blocked = await originalFetch(proxy.baseUrl + '/models', { headers: { authorization: 'Bearer one' } })
    assert.equal(blocked.status, 429)
    assert.equal(attempts, 1, 'a paused account never sends a second upstream request')
  } finally { proxy.close() }
  console.log('account security: signed identity tuple, azp, official upstream, isolated tokens, redirect PASS')
} finally { globalThis.fetch = originalFetch }
