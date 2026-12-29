import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { atomicWriteJson, backupFile } from '../src/account-storage.js'
import { isAccountId, normalizeDisplayName } from '../src/accounts.js'
import { keepCodexQuota } from '../src/codex-quota.js'

// 备份只保留最近一份（含完整凭据，不无限累积）
const dir = mkdtempSync(join(tmpdir(), 'acct-hardening-'))
const file = join(dir, 'siwc-session.json')
// On Windows verify the final on-disk file independently, through native
// access-rule enumeration, including ownership and protection after rename.
function assertOwnerOnlyWindowsAcl(path) {
  if (process.platform !== 'win32') return
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const script = [
    "$ErrorActionPreference='Stop'",
    "$a=[System.IO.File]::GetAccessControl($env:DSH_SYNTHETIC_ACL_PATH)",
    "$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User",
    "$rules=@($a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]))",
    "if (!$a.AreAccessRulesProtected -or !$a.GetOwner([System.Security.Principal.SecurityIdentifier]).Equals($sid) -or $rules.Count -ne 1) { exit 1 }",
    "$r=$rules[0]",
    "if ($r.IsInherited -or !$r.IdentityReference.Equals($sid) -or $r.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow -or [int]$r.FileSystemRights -ne [int][System.Security.AccessControl.FileSystemRights]::FullControl) { exit 1 }",
    "[Console]::WriteLine('OWNER_ONLY')",
  ].join('\n')
  const result = execFileSync(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true,
      env: { SystemRoot: systemRoot, WINDIR: systemRoot, DSH_SYNTHETIC_ACL_PATH: path },
    }).trim()
  assert.equal(result, 'OWNER_ONLY')
}
writeFileSync(file, '{"v":1}')
const firstBackup = backupFile(file)
assertOwnerOnlyWindowsAcl(firstBackup)
writeFileSync(file, '{"v":2}')
const secondBackup = backupFile(file)
assertOwnerOnlyWindowsAcl(secondBackup)
const backups = readdirSync(dir).filter((n) => n.includes('.backup-'))
assert.equal(backups.length, 1, 'only latest credential backup kept')
assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), '{"v":2}', 'latest backup has the latest saved contents')
const atomic = join(dir, "private test '文件'.json")
atomicWriteJson(atomic, { synthetic: true })
assert.deepEqual(JSON.parse(readFileSync(atomic, 'utf8')), { synthetic: true })
assertOwnerOnlyWindowsAcl(atomic)
if (process.platform === 'win32') console.log('synthetic backups and atomic file have owner-only protected ACL: PASS')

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
