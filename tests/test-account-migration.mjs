import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newAccountId, createAccountIndex, upsertAccountEntry, dropAccountEntry, normalizeAccountIndex, normalizeDisplayName } from '../src/accounts.js'
assert.equal(newAccountId(['acct-1', 'acct-3']), 'acct-4', 'deleted provider ids must never be reassigned')
let index = upsertAccountEntry(createAccountIndex(), 'acct-8', { displayName: 'Work' })
index = dropAccountEntry(index, 'acct-8')
assert.equal(index.nextAccountNumber, 9, 'high-water mark survives deleting the last account')
assert.equal(newAccountId(index), 'acct-9')
assert.equal(normalizeAccountIndex({ version: 999, accounts: [] }).unsupported, true, 'future indexes are quarantined, never downgraded')
assert.equal(normalizeDisplayName('Work\u0000  account'), 'Work account')
const storage = await import('../src/account-storage.js')
const dir = mkdtempSync(join(tmpdir(), 'dsh-account-migrate-'))
try {
  const file = join(dir, 'accounts.json')
  writeFileSync(file, '{broken index')
  storage.backupFile(file)
  assert.equal(readFileSync(join(dir, readdirSync(dir).find(name => name.includes('.backup-'))), 'utf8'), '{broken index')
  const names = { sessionKey: 'session', sessionFile: join(dir, 'session.json') }
  const original = { version: 1, clientId: 'oaiapp_legacy', accessToken: 'legacy-access', refreshToken: 'legacy-refresh', expiresAt: 99 }
  writeFileSync(names.sessionFile, JSON.stringify(original))
  let value
  const credentials = { async readRecord() { return value }, async modifyRecord(_key, mutate) { const next = await mutate(value); if (next !== undefined) value = next } }
  const store = storage.createSessionStore({ names, credentials: () => credentials, parseSession: record => record?.kind === 'grant' && record.payload?.version === 1 ? record.payload : null })
  await store.read()
  const before = readdirSync(dir).filter(name => name.includes('.backup-')).length
  await store.read()
  assert.equal(readdirSync(dir).filter(name => name.includes('.backup-')).length, before, 'migration is idempotent')
  assert.equal(value.payload.clientId, 'oaiapp_legacy')
  assert.equal(value.payload.refreshToken, 'legacy-refresh')
  console.log('account migration: nonreused IDs, future quarantine, original bytes, idempotency PASS')
} finally { rmSync(dir, { recursive: true, force: true }) }
