// Credential/file persistence. Missing, corrupt, incompatible and conflicting data are distinct states.
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

export function storageError(code, message) { return Object.assign(new Error(message || code), { code }) }
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
export function parseFileSddl(text, owner) {
  const line = String(text || '').split(/\r?\n/).find(value => value.includes('D:') && value.includes('(')) || ''
  const daclMatch = /D:(.*?)(?=[OGS]:|$)/.exec(line)
  if (!daclMatch || !daclMatch[1].startsWith('P')) return false
  const aces = [...daclMatch[1].matchAll(/\(([^()]*)\)/g)].map(match => match[1].split(';'))
  if (aces.length !== 1) return false
  const ace = aces[0]
  return ace[0] === 'A' && !ace[1].includes('ID') && ace[5] === owner && ['FA', '0x1f01ff'].includes(ace[2])
}
const windowsAclScript = [
  "$ErrorActionPreference='Stop'",
  "try {",
  "  $path=$env:DSH_PRIVATE_FILE_ACL_TARGET",
  "  $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User",
  "  if ($null -eq $sid -or [string]::IsNullOrWhiteSpace($path)) { exit 1 }",
  "  $acl=[System.Security.AccessControl.FileSecurity]::new()",
  "  $acl.SetOwner($sid)",
  "  $acl.SetAccessRuleProtection($true,$false)",
  "  $rule=[System.Security.AccessControl.FileSystemAccessRule]::new($sid,[System.Security.AccessControl.FileSystemRights]::FullControl,[System.Security.AccessControl.AccessControlType]::Allow)",
  "  $acl.AddAccessRule($rule)",
  "  [System.IO.File]::SetAccessControl($path,$acl)",
  // Inspect the binary descriptor after the write. A localized SID alias, extra
  // explicit rule, inherited rule, non-owner or non-protected DACL cannot pass.
  "  $check=[System.IO.File]::GetAccessControl($path)",
  "  $raw=[System.Security.AccessControl.RawSecurityDescriptor]::new($check.GetSecurityDescriptorBinaryForm(),0)",
  "  $protected=($raw.ControlFlags -band [System.Security.AccessControl.ControlFlags]::DiscretionaryAclProtected) -ne 0",
  "  if (!$protected -or !$raw.Owner.Equals($sid) -or $null -eq $raw.DiscretionaryAcl -or $raw.DiscretionaryAcl.Count -ne 1) { exit 1 }",
  "  $ace=$raw.DiscretionaryAcl[0]",
  "  if ($ace.AceType -ne [System.Security.AccessControl.AceType]::AccessAllowed -or $ace.AceFlags -ne [System.Security.AccessControl.AceFlags]::None -or $ace.AccessMask -ne [int][System.Security.AccessControl.FileSystemRights]::FullControl -or !$ace.SecurityIdentifier.Equals($sid)) { exit 1 }",
  "} catch { exit 1 }",
  "exit 0",
].join('\n')
export function restrictNewFile(file) {
  chmodSync(file, 0o600)
  if (process.platform !== 'win32') return
  // icacls /grant:r alone does not remove existing explicit grants. Construct
  // the complete protected DACL instead, with precisely the current user.
  // Only the synthetic/new file's path is passed via the environment; the
  // trusted script is fixed and never evaluates the path as PowerShell source.
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  try {
    execFileSync(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsAclScript], {
        windowsHide: true, stdio: 'ignore',
        env: { SystemRoot: systemRoot, WINDIR: systemRoot, DSH_PRIVATE_FILE_ACL_TARGET: resolve(file) },
      })
  } catch { throw storageError('storage.write', 'Owner-only Windows ACL verification failed') }
}
export function backupFile(file) {
  let bytes
  try { bytes = readFileSync(file) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  const target = file + '.backup-' + digest(bytes).slice(0, 20)
  if (!existsSync(target)) {
    const fd = openSync(target, 'wx', 0o600)
    try { restrictNewFile(target); writeFileSync(fd, bytes); fsyncSync(fd) } catch (error) { try { unlinkSync(target) } catch { }; throw error } finally { closeSync(fd) }
  }
  // 备份含完整凭据：只保留最近一份，历史备份立即清理，缩小泄露面。
  try {
    const prefix = basename(file) + '.backup-'
    for (const name of readdirSync(dirname(file))) {
      if (name.startsWith(prefix) && join(dirname(file), name) !== target) {
        try { unlinkSync(join(dirname(file), name)) } catch { }
      }
    }
  } catch { }
  return target
}
export function atomicWriteJson(file, value) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = file + '.tmp-' + randomUUID()
  let fd
  try {
    fd = openSync(tmp, 'wx', 0o600)
    restrictNewFile(tmp)
    writeFileSync(fd, JSON.stringify(value, null, 2) + '\n')
    fsyncSync(fd)
    closeSync(fd); fd = undefined
    renameSync(tmp, file)
    chmodSync(file, 0o600)
  } finally {
    if (fd !== undefined) closeSync(fd)
    try { unlinkSync(tmp) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}
export function readJsonState(file, supportedVersions) {
  let bytes
  try { bytes = readFileSync(file) } catch (error) {
    if (error.code === 'ENOENT') return { status: 'missing', value: null }
    throw storageError('storage.read', 'Stored data could not be read')
  }
  let value
  try { value = JSON.parse(bytes.toString('utf8')) } catch { return { status: 'corrupt', value: null, bytes } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { status: 'corrupt', value: null, bytes }
  if (supportedVersions && value.version !== undefined && !supportedVersions.includes(value.version)) return { status: 'unsupported', value, bytes }
  return { status: 'ok', value, bytes }
}

export function createSessionStore({ names, credentials, parseSession, isActive = () => true, verifyLegacyRotation }) {
  const file = names.sessionFile
  const journalFile = file + '.journal.json'
  const mirrorFile = names.legacy === true || names.id === undefined
  const sessionDigest = session => session ? digest(JSON.stringify(session)) : null
  async function recoverJournal() {
    const journal = readJsonState(journalFile, [1])
    if (journal.status !== 'ok' || journal.value.phase !== 'prepared') return
    const info = journal.value
    const api = recordApi()
    const fileState = readJsonState(file, [1])
    const fileSession = fileState.status === 'ok' ? parseSession({ kind: 'grant', payload: fileState.value }) : null
    const record = api ? await api.readRecord(names.sessionKey) : undefined
    const recordSession = parseSession(record)
    if (sessionDigest(recordSession) === info.after) {
      if (mirrorFile) atomicWriteJson(file, recordSession)
      else if (fileState.status !== 'missing') { backupFile(file); unlinkSync(file) }
      atomicWriteJson(journalFile, { ...info, phase: 'committed', recovered: true })
      return
    }
    if (sessionDigest(fileSession) === info.after && (!api || sessionDigest(recordSession) === info.recordBefore)) {
      if (api) await api.modifyRecord(names.sessionKey, current => {
        if (sessionDigest(parseSession(current)) !== info.recordBefore) throw storageError('storage.conflict', 'Credential changed during recovery')
        return { kind: 'grant', payload: fileSession }
      })
      if (!mirrorFile && api) { backupFile(file); unlinkSync(file) }
      atomicWriteJson(journalFile, { ...info, phase: 'committed', recovered: true })
      return
    }
    if (sessionDigest(recordSession) === info.recordBefore && sessionDigest(fileSession) === info.fileBefore) {
      atomicWriteJson(journalFile, { ...info, phase: 'rolled-back', recovered: true })
      return
    }
    throw storageError('storage.conflict', 'Interrupted credential transaction needs recovery')
  }
  function active() { if (!isActive()) throw storageError('storage.removed', 'Account was removed') }
  function service() { return typeof credentials === 'function' ? credentials() : credentials }
  function recordApi() { const value = service(); return value && typeof value.readRecord === 'function' && typeof value.modifyRecord === 'function' ? value : null }
  async function recoverLegacyRotation(previous) {
    // Only the first account had a record-only writer in 0.11.5. A committed
    // checkpoint must identify the untouched old shadow exactly; timestamps or
    // matching email/subject alone never choose between conflicting grants.
    if (names.id !== 'acct-1' || names.legacy !== true || typeof verifyLegacyRotation !== 'function') return false
    const { api, record, recordSession, fileSession } = previous
    const anchor = readJsonState(journalFile, [1])
    if (!api || anchor.status !== 'ok' || anchor.value.phase !== 'committed' || anchor.value.after !== sessionDigest(fileSession)) return false
    if (Object.hasOwn(record.payload, 'issuer') || fileSession.issuer !== 'https://auth.openai.com') return false
    if (!recordSession.clientId || recordSession.clientId !== fileSession.clientId || !recordSession.subject || recordSession.subject !== fileSession.subject || !recordSession.hostId || recordSession.hostId !== fileSession.hostId) return false
    const saved = Date.parse(recordSession.savedAt), oldSaved = Date.parse(fileSession.savedAt)
    if (!Number.isFinite(saved) || !Number.isFinite(oldSaved) || saved <= oldSaved || recordSession.expiresAt <= Date.now() || recordSession.expiresAt <= fileSession.expiresAt) return false
    if (!recordSession.refreshToken || !fileSession.refreshToken || recordSession.accessToken === fileSession.accessToken || recordSession.refreshToken === fileSession.refreshToken || !recordSession.idToken || recordSession.idToken === fileSession.idToken) return false
    try { if (await verifyLegacyRotation({ candidate: recordSession, historical: fileSession }) !== true) return false } catch { return false }
    active()
    // Retain both original byte sources, then commit the proven record generation
    // through the same recoverable file -> record journal protocol as a rotation.
    const restored = { ...recordSession, issuer: fileSession.issuer }
    const backup = backupFile(file)
    const journal = { version: 1, phase: 'prepared', account: names.sessionKey, backup,
      fileBefore: sessionDigest(fileSession), recordBefore: sessionDigest(recordSession),
      after: sessionDigest(restored), legacyRecordRotation: true, at: new Date().toISOString() }
    atomicWriteJson(journalFile, journal)
    atomicWriteJson(file, restored)
    await api.modifyRecord(names.sessionKey, current => {
      active()
      if (!isDeepStrictEqual(current, record)) throw storageError('storage.conflict', 'Legacy record changed during recovery')
      return { kind: 'grant', payload: restored }
    })
    if (!isDeepStrictEqual(parseSession(await api.readRecord(names.sessionKey)), restored)) throw storageError('storage.verify', 'Legacy recovery verification failed')
    active()
    atomicWriteJson(journalFile, { ...journal, phase: 'committed' })
    return true
  }
  async function snapshot() {
    const fileState = readJsonState(file, [1])
    if (fileState.status === 'corrupt' || fileState.status === 'unsupported') {
      backupFile(file)
      throw storageError(fileState.status === 'unsupported' ? 'storage.version' : 'storage.corrupt', 'Session file needs recovery')
    }
    const fileSession = fileState.status === 'ok' ? parseSession({ kind: 'grant', payload: fileState.value }) : null
    if (fileState.status === 'ok' && !fileSession) { backupFile(file); throw storageError('storage.corrupt', 'Session file is invalid') }
    const api = recordApi()
    let record
    if (api) {
      try { record = await api.readRecord(names.sessionKey) } catch { throw storageError('storage.read', 'Credential record could not be read') }
      if (record !== undefined && record !== null && !parseSession(record)) {
        // Keep the complete original record in a restricted quarantine file as well.
        atomicWriteJson(file + '.record-quarantine-' + digest(JSON.stringify(record)).slice(0, 20) + '.json', record)
        throw storageError(record?.payload?.version !== 1 ? 'storage.version' : 'storage.corrupt', 'Credential record needs recovery')
      }
    }
    const recordSession = parseSession(record)
    if (recordSession && fileSession && !isDeepStrictEqual(recordSession, fileSession)) {
      backupFile(file)
      atomicWriteJson(file + '.record-conflict-' + digest(JSON.stringify(record)).slice(0, 20) + '.json', record)
      const restored = await recoverLegacyRotation({ api, record, recordSession, fileSession, fileState })
      if (restored) return snapshot()
      throw storageError('storage.conflict', 'Credential record and file disagree')
    }
    return { api, record, recordSession, fileSession, fileState }
  }
  async function save(session, expected) {
    active()
    const parsed = parseSession({ kind: 'grant', payload: session })
    if (!parsed) throw storageError('storage.corrupt', 'Refusing to persist an invalid session')
    const previous = await snapshot()
    active()
    if (expected && !isDeepStrictEqual(previous.recordSession || previous.fileSession, expected)) throw storageError('storage.conflict', 'Session changed while refreshing')
    const backup = previous.fileState.status === 'ok' ? backupFile(file) : null
    const journal = { version: 1, phase: 'prepared', account: names.sessionKey, backup,
      fileBefore: sessionDigest(previous.fileSession), recordBefore: sessionDigest(previous.recordSession),
      after: sessionDigest(parsed), at: new Date().toISOString() }
    atomicWriteJson(journalFile, journal)
    try {
      active()
      if (!previous.api || mirrorFile) atomicWriteJson(file, parsed)
      if (previous.api) {
        await previous.api.modifyRecord(names.sessionKey, function (record) {
          active()
          if (!isDeepStrictEqual(parseSession(record), previous.recordSession)) throw storageError('storage.conflict', 'Credential record changed during save')
          return { kind: 'grant', payload: structuredClone(parsed) }
        })
        if (!isDeepStrictEqual(parseSession(await previous.api.readRecord(names.sessionKey)), parsed)) throw storageError('storage.verify', 'Credential save verification failed')
      }
      active()
      if ((!previous.api || mirrorFile) && !isDeepStrictEqual(parseSession({ kind: 'grant', payload: readJsonState(file, [1]).value }), parsed)) throw storageError('storage.verify', 'File save verification failed')
      if (previous.api && !mirrorFile && existsSync(file)) { backupFile(file); unlinkSync(file) }
      atomicWriteJson(journalFile, { ...journal, phase: 'committed' })
    } catch (error) {
      // A handled failure rolls back both stores; the journal and byte backup survive for inspection.
      try {
        if (previous.api) {
          const currentRecord = await previous.api.readRecord(names.sessionKey)
          if (!isDeepStrictEqual(parseSession(currentRecord), previous.recordSession) && !isDeepStrictEqual(parseSession(currentRecord), parsed)) throw storageError('storage.conflict', 'Concurrent record update prevents rollback')
          if (previous.record == null) {
            if (currentRecord != null) {
              if (typeof previous.api.deleteRecord !== 'function') throw storageError('storage.delete', 'Credential service has no deleteRecord')
              await previous.api.deleteRecord(names.sessionKey)
            }
          } else await previous.api.modifyRecord(names.sessionKey, current => {
            if (!isDeepStrictEqual(parseSession(current), parsed) && !isDeepStrictEqual(parseSession(current), previous.recordSession)) throw storageError('storage.conflict', 'Concurrent record update prevents rollback')
            return previous.record
          })
        }
        if (previous.fileState.status === 'ok') {
          const tmp = file + '.rollback-' + randomUUID()
          writeFileSync(tmp, previous.fileState.bytes, { mode: 0o600 }); restrictNewFile(tmp); renameSync(tmp, file)
        } else { try { unlinkSync(file) } catch (unlinkError) { if (unlinkError.code !== 'ENOENT') throw unlinkError } }
        atomicWriteJson(journalFile, { ...journal, phase: 'rolled-back' })
      } catch { /* Preserve every artifact when rollback itself fails. */ }
      throw error
    }
    return parsed
  }
  async function read() {
    const current = await snapshot()
    const result = current.recordSession || current.fileSession
    if (!result) return null
    // Adoption is transactional and keeps the legacy source byte-for-byte in a backup.
    if ((current.api && !current.recordSession) || (!current.fileSession && (!current.api || mirrorFile))) await save(result)
    else if (current.api && !mirrorFile && current.fileSession) { backupFile(file); unlinkSync(file) }
    return result
  }
  async function remove() {
    const api = recordApi()
    if (api) {
      if (typeof api.deleteRecord !== 'function') throw storageError('storage.delete', 'Credential service has no deleteRecord')
      await api.deleteRecord(names.sessionKey)
      if (await api.readRecord(names.sessionKey) != null) throw storageError('storage.verify', 'Credential removal verification failed')
    }
    const prefix = basename(file)
    // Explicit sign-out removes secret backups/quarantines for this account too.
    for (const name of readdirSync(dirname(file))) {
      if (name === prefix || name.startsWith(prefix + '.backup-') || name.startsWith(prefix + '.record-') || name.startsWith(prefix + '.rollback-') || name.startsWith(prefix + '.tmp-') || name === prefix + '.journal.json') {
        unlinkSync(join(dirname(file), name))
      }
    }
  }
  async function locked(operation, recover = true) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const lockFile = file + '.lock'
    const owner = randomUUID()
    const until = Date.now() + 45000
    let held = false
    while (!held) {
      try {
        const fd = openSync(lockFile, 'wx', 0o600)
        try { writeFileSync(fd, JSON.stringify({ pid: process.pid, owner })); fsyncSync(fd) } finally { closeSync(fd) }
        held = true
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        let stale = false
        try {
          const existing = JSON.parse(readFileSync(lockFile, 'utf8'))
          if (Number.isSafeInteger(existing.pid) && existing.pid > 0) {
            try { process.kill(existing.pid, 0) } catch (probe) { stale = probe.code === 'ESRCH' }
          }
        } catch { /* Unknown lock owners require recovery, never break a live refresh. */ }
        if (stale) { try { unlinkSync(lockFile) } catch { } continue }
        if (Date.now() >= until) throw storageError('storage.busy', 'Session is locked by another refresh')
        await new Promise(resolve => setTimeout(resolve, 25))
      }
    }
    try { if (recover) await recoverJournal(); return await operation() } finally {
      try { if (JSON.parse(readFileSync(lockFile, 'utf8')).owner === owner) unlinkSync(lockFile) } catch { }
    }
  }
  async function transact(change) {
    return locked(async () => {
      active()
      const current = await read()
      const next = await change(current)
      active()
      if (next !== undefined && next !== null) return save(next, current)
      return current
    })
  }
  async function replace(session) {
    return locked(async () => {
      active()
      const api = recordApi()
      const previous = api ? await api.readRecord(names.sessionKey) : undefined
      const parsed = parseSession({ kind: 'grant', payload: session })
      if (!parsed) throw storageError('storage.corrupt', 'Replacement grant is invalid')
      const original = readJsonState(file)
      backupFile(file)
      if (previous != null) atomicWriteJson(file + '.record-recovery-' + digest(JSON.stringify(previous)).slice(0, 20) + '.json', previous)
      try {
        if (api) await api.modifyRecord(names.sessionKey, current => {
          active()
          if (!isDeepStrictEqual(current, previous)) throw storageError('storage.conflict', 'Credential changed during explicit recovery')
          return { kind: 'grant', payload: parsed }
        })
        if (!api || mirrorFile) atomicWriteJson(file, parsed)
        else if (existsSync(file)) unlinkSync(file)
        atomicWriteJson(journalFile, { version: 1, phase: 'committed', explicitRecovery: true, after: sessionDigest(parsed), at: new Date().toISOString() })
      } catch (error) {
        if (api && previous != null) await api.modifyRecord(names.sessionKey, current => isDeepStrictEqual(parseSession(current), parsed) ? previous : undefined)
        if (original.bytes) {
          const tmp = file + '.rollback-' + randomUUID()
          writeFileSync(tmp, original.bytes, { mode: 0o600 }); restrictNewFile(tmp); renameSync(tmp, file)
        }
        throw error
      }
      return parsed
    }, false)
  }
  return { read: () => locked(read), save: (session, expected) => locked(() => save(session, expected)), replace, delete: () => locked(remove, false), transact }
}
