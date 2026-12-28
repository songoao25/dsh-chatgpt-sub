// DSH 0.4 removed ShellExecutor.run() in favor of resolve()/execute().
// The OAuth page must still open through the host shell, and a confined host
// shell must fall back to the system URL opener instead of silently doing nothing.
import assert from 'node:assert/strict'
import { openOAuthBrowser } from '../src/host.js'

const authorizeUrl = 'https://auth.openai.com/api/accounts/authorize?client_id=dynamic_agent_client&state=s%26x'

// Old host (DSH 0.3): shell.run() still receives the resolved command.
{
  let calls = 0
  let fallback = 0
  let seen = null
  const shell = {
    resolve(request) { return { ...request, resolved: true } },
    async run(spec) { calls += 1; seen = spec; return { exitCode: 0 } },
  }
  const opened = await openOAuthBrowser({ shell }, authorizeUrl, {
    platform: 'win32',
    openExternal: async function () { fallback += 1; return true },
  })
  assert.equal(opened, true)
  assert.equal(calls, 1, 'DSH 0.3 shell.run() is still used')
  assert.equal(fallback, 0, 'successful shell launch does not open a second browser')
  assert.equal(seen.resolved, true)
  assert.equal(seen.command, 'cmd /c start "" "' + authorizeUrl + '"')
  console.log('PASS  DSH 0.3 shell.run()')
}

// New host (DSH 0.4): resolve()/execute() are used and the settled result is awaited.
{
  let calls = 0
  let fallback = 0
  let seen = null
  const shell = {
    resolve(request) { return { ...request, resolved: true } },
    async execute(spec) {
      calls += 1
      seen = spec
      return { async result() { return { exitCode: 0 } } }
    },
  }
  const opened = await openOAuthBrowser({ shell }, authorizeUrl, {
    platform: 'win32',
    openExternal: async function () { fallback += 1; return true },
  })
  assert.equal(opened, true)
  assert.equal(calls, 1, 'DSH 0.4 shell.execute() is used')
  assert.equal(fallback, 0, 'successful execute() does not open a second browser')
  assert.equal(seen.resolved, true)
  assert.ok(seen.command.includes('cmd /c start ""'), 'platform opener is selected')
  assert.ok(seen.command.includes(authorizeUrl), 'authorization URL reaches the opener')
  console.log('PASS  DSH 0.4 shell.resolve()/execute()')
}

// A confined host shell (non-zero exit) must not leave the user without a browser.
{
  const shell = {
    async execute() { return { async result() { return { exitCode: 1 } } } },
  }
  let opened = null
  const ok = await openOAuthBrowser({ shell }, authorizeUrl, {
    platform: 'linux',
    openExternal: async function (url, platform) { opened = [url, platform]; return true },
  })
  assert.equal(ok, true)
  assert.deepEqual(opened, [authorizeUrl, 'linux'])
  console.log('PASS  failed shell.execute() falls back to the system opener')
}

// A host without a shell service (or a throwing one) must also fall back.
{
  let opened = null
  const ok = await openOAuthBrowser({ get() { return undefined } }, authorizeUrl, {
    platform: 'darwin',
    openExternal: async function (url, platform) { opened = [url, platform]; return true },
  })
  assert.equal(ok, true)
  assert.deepEqual(opened, [authorizeUrl, 'darwin'])

  let retried = 0
  const throwing = {
    async run() { throw new Error('sandbox denied') },
  }
  const second = await openOAuthBrowser({ shell: throwing }, authorizeUrl, {
    platform: 'win32',
    openExternal: async function () { retried += 1; return true },
  })
  assert.equal(second, true)
  assert.equal(retried, 1)
  console.log('PASS  missing/throwing shell falls back to the system opener')
}

// If even the system opener fails, report failure instead of pretending success.
{
  const ok = await openOAuthBrowser(null, authorizeUrl, {
    platform: 'linux',
    openExternal: async function () { throw new Error('no URL handler') },
  })
  assert.equal(ok, false)
  console.log('PASS  failed system opener reports false')
}

console.log('test-oauth-browser-compat: all passed')
