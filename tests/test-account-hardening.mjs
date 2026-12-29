import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { backupFile, parseFileSddl } from '../src/account-storage.js'
import { isAccountId, normalizeDisplayName } from '../src/accounts.js'
import { keepCodexQuota } from '../src/codex-quota.js'

// 备份只保留最近一份（含完整凭据，不无限累积）
const dir = mkdtempSync(join(tmpdir(), 'acct-hardening-'))
const file = join(dir, 'siwc-session.json')
// Windows-only diagnostics run on a separate synthetic, non-credential file. Never
// print account identifiers, file paths, or raw ACLs to CI. Keep the production
// verifier's original failure and the Windows merge gate in force.
function diagnoseSyntheticWindowsAcl() {
  const probe = join(dir, 'acl-probe.txt')
  const audit = join(dir, 'acl-probe.audit')
  const system32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  let phase = 'create'
  try {
    writeFileSync(probe, 'synthetic non-credential data', { mode: 0o600, flag: 'wx' })
    phase = 'whoami'
    const owner = /S-1-5-[0-9-]+/.exec(execFileSync(join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }))?.[0]
    assert.ok(owner)
    phase = 'icacls grant'
    execFileSync(join(system32, 'icacls.exe'), [probe, '/inheritance:r', '/grant:r', '*' + owner + ':F', '/q'])
    phase = 'icacls save'
    execFileSync(join(system32, 'icacls.exe'), [probe, '/save', audit, '/q'])
    phase = 'file decode'
    const raw = readFileSync(audit)
    const encoding = (raw[0] === 255 && raw[1] === 254) || raw[1] === 0 ? 'utf16le' : 'utf8'
    const sddl = raw.toString(encoding).split(/\r?\n/).find(line => line.includes('D:') && line.includes('(')) || ''
    const match = /D:(.*?)(?=[OGS]:|$)/.exec(sddl)
    const control = match?.[1].split('(')[0]
    const aces = [...(match?.[1] || '').matchAll(/\(([^()]*)\)/g)].map(m => {
      const [type, flags, rights, , , trustee] = m[1].split(';')
      return { type, flags, rights, trustee: trustee === owner ? 'current-sid' : /^[A-Z]{2}$/.test(trustee || '') ? trustee : 'other' }
    })
    console.log('Synthetic ACL icacls audit:', JSON.stringify({ rawLength: raw.length, encoding, sddlFound: !!sddl, control, aces, strictParserAccepted: parseFileSddl(sddl, owner) }))
    phase = 'independent ACL inspection'
    const script = "$a=Get-Acl -LiteralPath $env:DSH_SYNTHETIC_ACL_PATH; $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; [pscustomobject]@{Protected=$a.AreAccessRulesProtected;OwnerMatches=($a.GetOwner([System.Security.Principal.SecurityIdentifier])-eq $sid);Rules=@($a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | ForEach-Object { [pscustomobject]@{CurrentUser=($_.IdentityReference -eq $sid);Inherited=$_.IsInherited;Type=[string]$_.AccessControlType;Rights=[int]$_.FileSystemRights} })} | ConvertTo-Json -Compress -Depth 4"
    const independent = execFileSync(join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', env: { ...process.env, DSH_SYNTHETIC_ACL_PATH: probe } })
    console.log('Synthetic ACL independent audit:', independent.trim())
  } catch (error) {
    console.log('Synthetic ACL diagnostic phase failed:', phase, 'exit:', error.status ?? 'n/a')
  } finally {
    for (const path of [probe, audit]) try { unlinkSync(path) } catch {}
  }
}

writeFileSync(file, '{"v":1}')
try { backupFile(file) } catch (error) {
  if (process.platform === 'win32') diagnoseSyntheticWindowsAcl()
  throw error
}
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
