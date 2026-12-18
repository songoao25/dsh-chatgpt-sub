// dsh-chatgpt-sub — 多账号命名、索引与迁移规划
//
// 这个模块只做纯计算：账号 id 怎么映射成 provider / token ref / session key / 文件名，
// 索引结构长什么样，旧单账号数据怎么映射成第一条账号记录。真正的读写留在 host.js，
// 这样索引逻辑可以被测试直接喂对象验证，不需要碰磁盘。
//
// 关键约束：第一个账号（acct-1）沿用单账号时代的全部名字 —— provider 仍是
// 'chatgpt-siwc'、token ref 仍是 'CHATGPT_SIWC_TOKEN'、session record 仍是
// 'chatgpt-sub/session'、两个后备文件仍是 siwc-bind.json / siwc-session.json。
// 因此老用户升级后不需要重新授权，已有会话里的 provider 引用也原地有效。
import { join } from 'node:path'
import { unlinkSync } from 'node:fs'

export const FIRST_ACCOUNT_ID = 'acct-1'
export const LEGACY_PROVIDER_ID = 'chatgpt-siwc'
export const LEGACY_TOKEN_REF = 'CHATGPT_SIWC_TOKEN'
export const LEGACY_SESSION_KEY = 'chatgpt-sub/session'
export const LEGACY_BIND_FILE_NAME = 'siwc-bind.json'
export const LEGACY_SESSION_FILE_NAME = 'siwc-session.json'
export const ACCOUNT_INDEX_VERSION = 1
export const MAX_DISPLAY_NAME = 40
export const DEFAULT_PROVIDER_LABEL = 'ChatGPT'

// 账号 id 只允许 [a-z0-9-]，这样它进文件名、进设置键、进 URL 都不会变成注入点。
const ACCOUNT_ID_PATTERN = /^acct-([1-9][0-9]{0,5})$/

export function isAccountId(value) {
  return typeof value === 'string' && ACCOUNT_ID_PATTERN.test(value)
}

export function accountSuffix(accountId) {
  const matched = typeof accountId === 'string' ? ACCOUNT_ID_PATTERN.exec(accountId) : null
  if (!matched) return null
  return matched[1]
}

// 第一个账号沿用旧名字；其余账号用序号派生，序号来自 id 本身，
// 所以同一个 id 永远算出同一组名字，重启、重装都不会漂移。
export function accountNames(accountId, paths) {
  const suffix = accountSuffix(accountId)
  if (!suffix) throw new Error('invalid account id: ' + String(accountId))
  const dataDir = paths && typeof paths.dataDir === 'string' ? paths.dataDir : ''
  const legacyBindFile = paths && typeof paths.legacyBindFile === 'string' ? paths.legacyBindFile : join(dataDir, LEGACY_BIND_FILE_NAME)
  const legacySessionFile = paths && typeof paths.legacySessionFile === 'string' ? paths.legacySessionFile : join(dataDir, LEGACY_SESSION_FILE_NAME)
  if (accountId === FIRST_ACCOUNT_ID) {
    return {
      id: FIRST_ACCOUNT_ID,
      suffix: suffix,
      legacy: true,
      providerId: LEGACY_PROVIDER_ID,
      tokenRef: LEGACY_TOKEN_REF,
      sessionKey: LEGACY_SESSION_KEY,
      bindFile: legacyBindFile,
      sessionFile: legacySessionFile,
    }
  }
  return {
    id: accountId,
    suffix: suffix,
    legacy: false,
    providerId: LEGACY_PROVIDER_ID + '-' + suffix,
    tokenRef: LEGACY_TOKEN_REF + '_' + suffix,
    sessionKey: LEGACY_SESSION_KEY + '-' + suffix,
    bindFile: join(dataDir, 'siwc-bind-' + suffix + '.json'),
    sessionFile: join(dataDir, 'siwc-session-' + suffix + '.json'),
  }
}

// 从 provider id / token ref 反推账号 id：解绑与清理残留路由时要用它确认
// 「这个 provider 到底是不是我拥有的」，不能只认死一个名字。
export function accountIdFromProviderId(providerId) {
  if (typeof providerId !== 'string') return null
  if (providerId === LEGACY_PROVIDER_ID) return FIRST_ACCOUNT_ID
  const prefix = LEGACY_PROVIDER_ID + '-'
  if (!providerId.startsWith(prefix)) return null
  const candidate = 'acct-' + providerId.slice(prefix.length)
  return isAccountId(candidate) ? candidate : null
}

export function accountIdFromTokenRef(tokenRef) {
  if (typeof tokenRef !== 'string') return null
  if (tokenRef === LEGACY_TOKEN_REF) return FIRST_ACCOUNT_ID
  const prefix = LEGACY_TOKEN_REF + '_'
  if (!tokenRef.startsWith(prefix)) return null
  const candidate = 'acct-' + tokenRef.slice(prefix.length)
  return isAccountId(candidate) ? candidate : null
}

// Persistent high-water mark and retired registrations prevent an old conversation
// provider reference from ever resolving to a newly added account.
export function newAccountId(existingIds) {
  const index = existingIds && !Array.isArray(existingIds) ? existingIds : null
  const ids = index ? (index.accounts || []).map(entry => entry.id).concat(index.retiredAccountIds || []) : (existingIds || [])
  let next = index && Number.isSafeInteger(index.nextAccountNumber) ? index.nextAccountNumber : 1
  for (const id of ids) if (isAccountId(id)) next = Math.max(next, Number(accountSuffix(id)) + 1)
  if (next > 999999) throw new Error('account id space exhausted')
  return 'acct-' + next
}

// 展示名称是用户输入，只用于界面与 provider displayName：
// 去掉控制字符与零宽字符、折叠空白、截断到 40 字符，空串一律当「没取名」。
export function normalizeDisplayName(value) {
  if (typeof value !== 'string') return null
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length === 0) return null
  return cleaned.slice(0, MAX_DISPLAY_NAME)
}

// provider 在模型选择器里的名字：第一个账号保持 'ChatGPT'（老用户的肌肉记忆），
// 其余账号必须能一眼分辨，所以带上展示名或序号。
export function routeDisplayName(accountId, displayName, ordinal) {
  const name = normalizeDisplayName(displayName)
  if (accountId === FIRST_ACCOUNT_ID && !name) return DEFAULT_PROVIDER_LABEL
  if (name) return DEFAULT_PROVIDER_LABEL + ' · ' + name
  const index = Number.isFinite(ordinal) && ordinal > 0 ? ordinal : 2
  return DEFAULT_PROVIDER_LABEL + ' · ' + String(index).padStart(2, '0')
}

export function createAccountIndex() {
  return { version: ACCOUNT_INDEX_VERSION, defaultAccountId: null, nextAccountNumber: 1, retiredAccountIds: [], accounts: [] }
}

function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (!isAccountId(raw.id)) return null
  return {
    id: raw.id,
    displayName: normalizeDisplayName(raw.displayName),
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt.length > 0 ? raw.createdAt : null,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0 ? raw.updatedAt : null,
  }
}

// 索引是「用户控制的那部分元数据」：id、展示名、默认账号。
// 邮箱、套餐、模型数量、续期状态全部从每个账号自己的 bind 文件与运行时状态现算，
// 不落进索引 —— 否则索引一坏就等于账号信息全坏。
export function normalizeAccountIndex(raw) {
  const out = createAccountIndex()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { index: out, repaired: raw !== undefined && raw !== null }
  if (raw.version !== undefined && raw.version !== ACCOUNT_INDEX_VERSION) return { index: out, repaired: false, unsupported: true }
  out.retiredAccountIds = Array.isArray(raw.retiredAccountIds) ? [...new Set(raw.retiredAccountIds.filter(isAccountId))] : []
  out.nextAccountNumber = Number.isSafeInteger(raw.nextAccountNumber) && raw.nextAccountNumber > 0 ? raw.nextAccountNumber : 1
  const seen = new Set()
  const list = Array.isArray(raw.accounts) ? raw.accounts : []
  let repaired = !Array.isArray(raw.accounts)
  for (const item of list) {
    const entry = normalizeEntry(item)
    if (!entry) { repaired = true; continue }
    if (seen.has(entry.id)) { repaired = true; continue }
    seen.add(entry.id)
    out.accounts.push(entry)
    out.nextAccountNumber = Math.max(out.nextAccountNumber, Number(accountSuffix(entry.id)) + 1)
  }
  if (typeof raw.defaultAccountId === 'string' && seen.has(raw.defaultAccountId)) out.defaultAccountId = raw.defaultAccountId
  else if (raw.defaultAccountId !== undefined && raw.defaultAccountId !== null) repaired = true
  if (out.defaultAccountId === null && out.accounts.length > 0) out.defaultAccountId = out.accounts[0].id
  return { index: out, repaired: repaired }
}

export function findAccountEntry(index, accountId) {
  if (!index || !Array.isArray(index.accounts)) return null
  return index.accounts.find(function (entry) { return entry.id === accountId }) || null
}

// 索引只增删「展示条目」，绝不因为缺条目就认为账号不存在：
// 调用方必须先用 bind 文件扫描结果补回来（见 host.js 的 reconcileAccounts）。
export function upsertAccountEntry(index, accountId, patch) {
  const next = {
    version: ACCOUNT_INDEX_VERSION,
    nextAccountNumber: index && Number.isSafeInteger(index.nextAccountNumber) ? index.nextAccountNumber : 1,
    retiredAccountIds: index && Array.isArray(index.retiredAccountIds) ? index.retiredAccountIds.slice() : [],
    defaultAccountId: index && index.defaultAccountId ? index.defaultAccountId : null,
    accounts: index && Array.isArray(index.accounts) ? index.accounts.map(function (entry) { return Object.assign({}, entry) }) : [],
  }
  const now = new Date().toISOString()
  let entry = next.accounts.find(function (item) { return item.id === accountId })
  if (!entry) {
    entry = { id: accountId, displayName: null, createdAt: now, updatedAt: now }
    next.accounts.push(entry)
  }
  if (patch && Object.hasOwn(patch, 'displayName')) entry.displayName = normalizeDisplayName(patch.displayName)
  entry.updatedAt = now
  next.nextAccountNumber = Math.max(next.nextAccountNumber, Number(accountSuffix(accountId)) + 1)
  if (!next.defaultAccountId) next.defaultAccountId = accountId
  return next
}

export function dropAccountEntry(index, accountId) {
  const accounts = index && Array.isArray(index.accounts)
    ? index.accounts.filter(function (entry) { return entry.id !== accountId })
    : []
  let defaultAccountId = index && typeof index.defaultAccountId === 'string' ? index.defaultAccountId : null
  if (defaultAccountId === accountId) defaultAccountId = accounts.length > 0 ? accounts[0].id : null
  return { version: ACCOUNT_INDEX_VERSION, defaultAccountId: defaultAccountId,
    nextAccountNumber: Math.max(index?.nextAccountNumber || 1, Number(accountSuffix(accountId)) + 1),
    retiredAccountIds: [...new Set((index?.retiredAccountIds || []).concat(accountId))], accounts: accounts }
}

export function setDefaultAccountEntry(index, accountId) {
  const next = {
    version: ACCOUNT_INDEX_VERSION,
    nextAccountNumber: index && Number.isSafeInteger(index.nextAccountNumber) ? index.nextAccountNumber : 1,
    retiredAccountIds: index && Array.isArray(index.retiredAccountIds) ? index.retiredAccountIds.slice() : [],
    defaultAccountId: index && index.defaultAccountId ? index.defaultAccountId : null,
    accounts: index && Array.isArray(index.accounts) ? index.accounts.map(function (entry) { return Object.assign({}, entry) }) : [],
  }
  if (!next.accounts.some(function (entry) { return entry.id === accountId })) return null
  next.defaultAccountId = accountId
  return next
}

// 旧单账号 → 第一条账号记录的映射计划。
// 这里刻意不返回任何 secret：调用方拿 flag/session 原文去写新记录，
// 计划本身只说明「要不要建这条记录、它的展示元数据是什么」。
export function planSingleAccountMigration(input) {
  const flag = input && input.flag ? input.flag : null
  const session = input && input.session ? input.session : null
  if (!flag || flag.bound !== true) return { needed: false, reason: 'no-legacy-binding' }
  return {
    needed: true,
    reason: 'legacy-single-account',
    account: {
      id: FIRST_ACCOUNT_ID,
      displayName: null,
      subject: flag.subject || (session && session.subject) || null,
      email: flag.email || (session && session.email) || null,
      plan: flag.plan || (session && session.plan) || null,
      clientId: flag.clientId || (session && session.clientId) || null,
      hostId: flag.hostId || (session && session.hostId) || null,
      boundAt: flag.boundAt || null,
      modelCount: Array.isArray(flag.models) ? flag.models.length : 0,
      // 老账号的 provider 与 token ref 与 acct-1 完全相同，所以路由与凭据都是原地有效，
      // 迁移不需要重写 DSH 设置，也不需要重新登录。
      providerId: LEGACY_PROVIDER_ID,
      tokenRef: LEGACY_TOKEN_REF,
      sessionKey: LEGACY_SESSION_KEY,
    },
  }
}

export function removeFileQuietly(target) {
  if (typeof target !== 'string' || target.length === 0) return false
  try { unlinkSync(target); return true } catch (err) { return false }
}
