// Update routing and install-owner coverage for dsh-chatgpt-sub.
// Executes the real vendored update-kit route helpers and asserts the host wiring.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { autoUpdateThroughDshHost, resolveDshUpdateRoute } from '../src/self-update.js'
import { describeInstallOwner } from '../src/install-owner.js'

const root = join(fileURLToPath(new URL('..', import.meta.url)))
const PACKAGE = 'dsh-chatgpt-sub'
const ctxFor = manager => ({ get: name => name === 'pluginManager' ? manager : undefined })

assert.equal((await resolveDshUpdateRoute({ get: () => undefined }, PACKAGE)).backend, 'self', 'old host falls back to self')

const calls = []
const registryManager = {
  async listBundles() { return [{ name: PACKAGE, update: 'registry', version: '1.0.0', source: '1.0.0' }] },
  async listVersions(name) {
    assert.equal(name, PACKAGE)
    return { status: 'listed', installed: '1.0.0', registry: 'https://registry.npmjs.org', versions: [{ version: '1.1.0', bundle: true }] }
  },
  async updateBundle(name, version, payload) { calls.push({ name, version, payload }); return { result: { application: 'restart-required' } } },
}
const regRoute = await resolveDshUpdateRoute(ctxFor(registryManager), PACKAGE)
assert.deepEqual({ backend: regRoute.backend, strategy: regRoute.strategy }, { backend: 'host', strategy: 'registry' })
const checked = await autoUpdateThroughDshHost(ctxFor(registryManager), PACKAGE, { route: regRoute, runningVersion: '1.0.0', autoInstall: false, requestId: 'check-1' })
assert.equal(checked.handled, true); assert.equal(checked.available, true); assert.equal(checked.installed, false)
assert.equal(calls.length, 0, 'check-only must not call updateBundle')
const applied = await autoUpdateThroughDshHost(ctxFor(registryManager), PACKAGE, { route: regRoute, runningVersion: '1.0.0', autoInstall: true, requestId: 'auto-1' })
assert.equal(applied.installed, true); assert.equal(applied.result.application, 'restart-required')
assert.deepEqual(calls.map(c => [c.name, c.version]), [[PACKAGE, '1.1.0']])
assert.equal(calls[0].payload.requestId, 'auto-1')

const gitManager = {
  async listBundles() { return [{ name: PACKAGE, update: 'git', version: '1.0.0', source: 'github:songoao25/dsh-chatgpt-sub#0123456789abcdef' }] },
  async updateBundle() { throw new Error('must not update Git automatically') },
}
const gitRoute = await resolveDshUpdateRoute(ctxFor(gitManager), PACKAGE)
assert.equal(gitRoute.backend, 'host'); assert.equal(gitRoute.strategy, 'git')
const gitAuto = await autoUpdateThroughDshHost(ctxFor(gitManager), PACKAGE, { route: gitRoute, runningVersion: '1.0.0', autoInstall: true })
assert.equal(gitAuto.handled, true); assert.equal(gitAuto.installed, false); assert.equal(gitAuto.reason, 'git-version-listing-unsupported')

const branchManager = { async listBundles() { return [{ name: PACKAGE, source: 'github:songoao25/dsh-chatgpt-sub', version: '1.0.0' }] } }
const branchRoute = await resolveDshUpdateRoute(ctxFor(branchManager), PACKAGE)
assert.equal(branchRoute.backend, 'self'); assert.equal(branchRoute.reason, 'host-cannot-update')
assert.equal((await autoUpdateThroughDshHost(ctxFor(branchManager), PACKAGE, { route: branchRoute })).handled, false)
const linkManager = { async listBundles() { return [{ name: PACKAGE, source: 'link:/tmp/dsh-chatgpt-sub', version: '1.0.0' }] } }
assert.deepEqual(await resolveDshUpdateRoute(ctxFor(linkManager), PACKAGE), { backend: 'none', reason: 'local-install' })

const temp = mkdtempSync(join(tmpdir(), 'chatgpt-route-owner-'))
try {
  const profileDir = join(temp, 'profiles', 'desktop')
  const packageDir = join(profileDir, 'node_modules', PACKAGE)
  mkdirSync(packageDir, { recursive: true })
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: PACKAGE, version: '1.0.1' }))
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'profile', dependencies: { [PACKAGE]: 'github:songoao25/dsh-chatgpt-sub' } }))
  const pinned = describeInstallOwner(packageDir, PACKAGE)
  assert.equal(pinned.selfUpdateAllowed, false); assert.equal(pinned.reason, 'pinned-source')
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'profile', dependencies: { [PACKAGE]: '^1.0.0' } }))
  assert.equal(describeInstallOwner(packageDir, PACKAGE).selfUpdateAllowed, true)
} finally { rmSync(temp, { recursive: true, force: true }) }

const host = readFileSync(join(root, 'src', 'host.js'), 'utf8')
const client = readFileSync(join(root, 'src', 'client-bundle.js'), 'utf8')
for (const pattern of [
  /resolveDshUpdateRoute\(ctx, PACKAGE_NAME\)/,
  /autoUpdateThroughDshHost\(ctx, PACKAGE_NAME/,
  /function detectHostUpdateRoute\(\)/,
  /function runHostAutoUpdateCycle\(route, options\)/,
  /function profileSpecIsPackageManagedRegistry\(\)/,
  /const hostAuto = hostRegistry && !officialActive/,
  /const hostManagedGit = managedByHost && route\.strategy === 'git'/,
  /rollbackSupported: !officialActive && !hostAuto && !hostManagedGit/,
  /installOwner: managedByHost \? null : update\.installOwner/,
  /setUpdateSource: async function \(args\)/,
  /describeInstallOwner\(PACKAGE_DIR, PACKAGE_NAME\)/,
  /autoInstallAllowed: function \(\)/,
]) assert.match(host, pattern)
for (const pattern of [
  /ui\.updateAutoManaged/,
  /ui\.updateHostGitNotice/,
  /ui\.updateSourcePinned/,
  /state\.managedByHost === true/,
  /state\.hostAuto === true/,
  /state\.hostManagedGit === true/,
]) assert.match(client, pattern)
console.log('update routing, host auto bridge, read-only UI and install-owner: PASS')
