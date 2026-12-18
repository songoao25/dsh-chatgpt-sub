import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const storage = await import('../src/account-storage.js').catch(() => null)
assert.ok(storage, 'account storage must expose a transactional record/file store')
const { createSessionStore, atomicWriteJson, parseFileSddl } = storage
assert.equal(typeof parseFileSddl, 'function', 'SDDL validation must distinguish DACL from SACL')
const sid = 'S-1-5-21-1-2-3-1001'
for (const [sddl, expected] of [
  ['D:PAI(A;;FA;;;' + sid + ')', true],
  ['D:PAI(A;;FA;;;' + sid + ')S:AI(ML;ID;NW;;;LW)', true],
  ['O:' + sid + 'G:SYD:PAI(A;;FA;;;' + sid + ')S:AI(ML;ID;NW;;;LW)', true],
  ['D:PAI(A;;FA;;;' + sid + ')(A;;FR;;;WD)', false],
  ['D:PAI(A;ID;FA;;;' + sid + ')', false],
  ['D:AI(A;;FA;;;' + sid + ')', false],
]) assert.equal(parseFileSddl('probe.json\r\n' + sddl + '\r\n', sid), expected, sddl)
const dir = mkdtempSync(join(tmpdir(), 'dsh-account-storage-'))
const names = { sessionKey: 'fixture/session', sessionFile: join(dir, 'session.json') }
const parse = record => record?.kind === 'grant' && record.payload?.version === 1 && typeof record.payload.accessToken === 'string' ? structuredClone(record.payload) : null
const old = { version: 1, clientId: 'oaiapp_fixture', issuer: 'https://auth.openai.com', subject: 'subject', accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: Date.now() + 3600000 }
let record
const credentials = { async readRecord() { return record }, async modifyRecord(_key, change) { const next = await change(record); if (next !== undefined) record = next }, async deleteRecord() { record = undefined } }
try {
  writeFileSync(names.sessionFile, JSON.stringify(old))
  const store = createSessionStore({ names, credentials: () => credentials, parseSession: parse })
  assert.deepEqual(await store.read(), old, 'a legacy file is adopted even when the record API exists')
  assert.deepEqual(record.payload, old)
  assert.ok(readdirSync(dir).some(name => name.includes('.backup-')), 'migration keeps an exact original backup')
  assert.equal(JSON.parse(readFileSync(names.sessionFile + '.journal.json', 'utf8')).phase, 'committed')
  const next = { ...old, accessToken: 'new-access', refreshToken: 'rotated-refresh' }
  await store.save(next)
  assert.deepEqual(await store.read(), next)
  assert.deepEqual(JSON.parse(readFileSync(names.sessionFile, 'utf8')), next)
  if (process.platform !== 'win32') assert.equal(statSync(names.sessionFile).mode & 0o777, 0o600)
  writeFileSync(names.sessionFile, '{broken')
  await assert.rejects(store.read(), error => error.code === 'storage.corrupt')
  assert.equal(readFileSync(names.sessionFile, 'utf8'), '{broken', 'corruption is preserved, never interpreted as absence')
  assert.deepEqual(record.payload, next)
  atomicWriteJson(names.sessionFile, { ...next, accessToken: 'different' })
  await assert.rejects(store.read(), error => error.code === 'storage.conflict')
  assert.deepEqual(record.payload, next, 'record/file disagreement never silently chooses a credential')
  await store.replace(next)
  assert.deepEqual(await store.read(), next, 'only an explicit verified replacement resolves a credential conflict')
  atomicWriteJson(names.sessionFile, next)
  let active = false
  const stopped = createSessionStore({ names, credentials: () => credentials, parseSession: parse, isActive: () => active })
  await assert.rejects(stopped.save(old), error => error.code === 'storage.removed')
  assert.deepEqual(record.payload, next, 'a tombstoned account cannot be revived by a late save')
  active = true
  const { createHash } = await import('node:crypto')
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const recovered = { ...next, accessToken: 'recovered-access' }
  atomicWriteJson(names.sessionFile + '.journal.json', { version: 1, phase: 'prepared', fileBefore: hash(next), recordBefore: hash(next), after: hash(recovered) })
  atomicWriteJson(names.sessionFile, recovered)
  assert.deepEqual(await store.read(), recovered, 'a crash between file and record commit is completed using prepared journal digests')
  assert.deepEqual(record.payload, recovered)
  const competing = createSessionStore({ names, credentials: () => credentials, parseSession: parse })
  let release
  let started
  const gate = new Promise(resolve => { release = resolve })
  const entered = new Promise(resolve => { started = resolve })
  const first = store.transact(async current => { started(); await gate; return { ...current, accessToken: 'once' } })
  await entered
  const second = competing.transact(async current => ({ ...current, accessToken: current.accessToken + '-twice' }))
  release()
  await Promise.all([first, second])
  assert.equal((await store.read()).accessToken, 'once-twice', 'independent stores serialize rotations using the latest committed session')
  await stopped.delete()
  assert.equal(record, undefined)
  {
    const { keepCodexQuota } = await import('../src/codex-quota.js')
    const codexFile = join(dir, 'codex-auth.json')
    const oldCodex = { tokens: { access_token: 'old-access', refresh_token: 'old-refresh' }, last_refresh: new Date(0).toISOString() }
    const cliUpdated = { ...oldCodex, tokens: { access_token: 'cli-access', refresh_token: 'cli-refresh' } }
    writeFileSync(codexFile, JSON.stringify(oldCodex))
    const refreshed = await keepCodexQuota(codexFile, { now: Date.now() + 1000, minIdleMs: 0, fetchImpl: async () => {
      writeFileSync(codexFile, JSON.stringify(cliUpdated))
      return new Response(JSON.stringify({ access_token: 'plugin-access', refresh_token: 'plugin-refresh' }))
    } })
    assert.equal(refreshed.skipped, 'concurrently-modified')
    assert.deepEqual(JSON.parse(readFileSync(codexFile, 'utf8')), cliUpdated, 'quota renewal preserves a concurrent CLI write')
  }
  if (process.platform === 'win32') {
    const { mkdirSync } = await import('node:fs')
    mkdirSync('artifacts', { recursive: true })
    const volumeDir = mkdtempSync(join('artifacts', 'storage-acl-'))
    try {
      const volumeFile = join(volumeDir, 'probe.json')
      atomicWriteJson(volumeFile, { fixture: true })
      assert.deepEqual(JSON.parse(readFileSync(volumeFile, 'utf8')), { fixture: true }, 'a workspace-volume integrity SACL does not invalidate an owner-only DACL')
    } finally { rmSync(volumeDir, { recursive: true, force: true }) }
    const { execFileSync } = await import('node:child_process')
    const protectedFile = join(dir, 'protected.json')
    atomicWriteJson(protectedFile, old)
    const checked = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$a=Get-Acl -LiteralPath $env:DSH_TEST_ACL_FILE; $s=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $r=$a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]); if(-not $a.AreAccessRulesProtected -or @($r | Where-Object {$_.IdentityReference.Value -ne $s}).Count -gt 0){exit 1}; Write-Output OWNER_ONLY'], { env: { ...process.env, DSH_TEST_ACL_FILE: protectedFile }, encoding: 'utf8' })
    assert.match(checked, /OWNER_ONLY/)
  }
  console.log('account storage: legacy adoption, corruption, conflict, permissions, tombstone PASS')
} finally { rmSync(dir, { recursive: true, force: true }) }
