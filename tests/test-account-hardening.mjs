import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backupFile } from '../src/account-storage.js'
import { isAccountId, normalizeDisplayName } from '../src/accounts.js'
import { keepCodexQuota } from '../src/codex-quota.js'

// 备份只保留最近一份（含完整凭据，不无限累积）
const dir = mkdtempSync(join(tmpdir(), 'acct-hardening-'))
const file = join(dir, 'siwc-session.json')
writeFileSync(file, '{"v":1}')
backupFile(file)
writeFileSync(file, '{"v":2}')
backupFile(file)
const backups = readdirSync(dir).filter((n) => n.includes('.backup-'))
assert.equal(backups.length, 1, 'only latest credential backup kept')
assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), '{"v":2}', 'latest backup has the latest saved contents')

// 前导零 id 不是合法账号 id（防别名账号）
assert.equal(isAccountId('acct-1'), true)
assert.equal(isAccountId('acct-01'), false)
assert.equal(isAccountId('acct-0'), false)

// 展示名去掉 bidi 控制符
assert.equal(normalizeDisplayName('a\u202eb'), 'a b')

// 额度文件身份与当前账号不一致时不代续期
function jwt(payload) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return enc({ alg: 'none' }) + '.' + enc(payload) + '.sig'
}
const authFile = join(dir, 'auth.json')
writeFileSync(authFile, JSON.stringify({
  tokens: {
    access_token: jwt({ exp: 1 }),
    refresh_token: 'r',
    id_token: jwt({ sub: 'subject-b' }),
    account_id: 'x',
  },
  last_refresh: '2020-01-01T00:00:00Z',
}))
const skipped = await keepCodexQuota(authFile, { expectedSubject: 'subject-a', minIdleMs: 0 })
assert.equal(skipped.skipped, 'identity-mismatch')

console.log('account hardening: PASS')
