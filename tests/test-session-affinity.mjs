// dsh-chatgpt-sub — 本地 Responses 代理的会话亲和头
//
// pi-ai sends the session id in session-id, x-client-request-id and the body
// prompt_cache_key. The proxy must keep those signals and add the session_id
// alias expected by Sign in with ChatGPT, otherwise consecutive turns land on
// different cache shards and report almost no cached input.
import assert from 'node:assert/strict'
import { startResponsesProxy } from '../src/proxy.js'

process.env.NO_PROXY = '127.0.0.1,localhost'
process.env.no_proxy = '127.0.0.1,localhost'

async function captureUpstream({ headers = {}, body, pathname = '/responses' } = {}) {
  let seen = null
  const proxy = await startResponsesProxy({
    getAccessToken: function () { return 'test-token' },
    log: function () {},
    fetch: async function (url, init) {
      seen = {
        url,
        headers: new Headers(init.headers),
        body: init.body === undefined ? undefined : JSON.parse(init.body),
      }
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  try {
    const res = await fetch(proxy.baseUrl + pathname, {
      method: pathname === '/responses' ? 'POST' : 'GET',
      headers: {
        authorization: 'Bearer test-token',
        'content-type': 'application/json',
        ...headers,
      },
      body: pathname === '/responses' ? JSON.stringify(body ?? { model: 'gpt-test', input: 'hi' }) : undefined,
    })
    await res.text()
    assert.equal(res.status, 200)
    assert.ok(seen, 'the proxy must call the injected upstream')
    return seen
  } finally {
    proxy.close()
  }
}

// 1. DSH/pi-ai shape: forward the affinity headers, add session_id, and keep
//    unrelated client headers out of the upstream request.
{
  const seen = await captureUpstream({
    headers: {
      'session-id': 'session-abc',
      'x-client-request-id': 'session-abc',
      cookie: 'not-forwarded',
      'x-other': 'not-forwarded',
    },
    body: { model: 'gpt-6.3-astra', input: 'hi', prompt_cache_key: 'session-abc' },
  })
  assert.equal(seen.headers.get('session-id'), 'session-abc')
  assert.equal(seen.headers.get('x-client-request-id'), 'session-abc')
  assert.equal(seen.headers.get('session_id'), 'session-abc')
  assert.equal(seen.body.prompt_cache_key, 'session-abc')
  assert.equal(seen.headers.get('cookie'), null)
  assert.equal(seen.headers.get('x-other'), null)
}

// 2. A client that only sends the body prompt_cache_key still gets the alias.
{
  const seen = await captureUpstream({
    body: { model: 'gpt-test', input: 'hi', prompt_cache_key: 'cache-key-body' },
  })
  assert.equal(seen.headers.get('session_id'), 'cache-key-body')
  assert.equal(seen.headers.get('session-id'), null)
  assert.equal(seen.body.prompt_cache_key, 'cache-key-body')
}

// 3. A client that sends only the affinity headers gets the alias from them.
{
  const seen = await captureUpstream({
    headers: {
      'session-id': 'session-from-header',
      'x-client-request-id': 'session-from-header',
    },
    body: { model: 'gpt-test', input: 'hi' },
  })
  assert.equal(seen.headers.get('session-id'), 'session-from-header')
  assert.equal(seen.headers.get('x-client-request-id'), 'session-from-header')
  assert.equal(seen.headers.get('session_id'), 'session-from-header')
}

// 4. An explicit session_id header is preserved.
{
  const seen = await captureUpstream({
    headers: { session_id: 'explicit-session' },
    body: { model: 'gpt-test', input: 'hi' },
  })
  assert.equal(seen.headers.get('session_id'), 'explicit-session')
}

// 5. Invalid values from the JSON body must never reach a header.
{
  const seen = await captureUpstream({
    body: { model: 'gpt-test', input: 'hi', prompt_cache_key: 'bad\r\nx-injected: yes' },
  })
  assert.equal(seen.headers.get('session_id'), null)
  assert.equal(seen.headers.get('x-injected'), null)
}

// 6. Non-Responses endpoints never receive affinity headers.
{
  const seen = await captureUpstream({
    pathname: '/models',
    headers: { 'session-id': 'session-abc', 'x-client-request-id': 'session-abc' },
  })
  assert.equal(seen.headers.get('session_id'), null)
  assert.equal(seen.headers.get('session-id'), null)
  assert.equal(seen.headers.get('x-client-request-id'), null)
}

console.log('session affinity headers: PASS')
