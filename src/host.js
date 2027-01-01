// dsh-chatgpt-sub — host half（静态 bundle 形态）
// 业务：Sign in with ChatGPT（官方 SIWC）授权 + 令牌看护 + chatgpt-siwc 路由注册。
// 独立插件：绑定/令牌/路由；dsh-bottom-info-bar 只读会话记录显示账号与额度状态。
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { isDeepStrictEqual } from 'node:util'
import { LOCALES } from './locales.js'
import {
  SELF_UPDATE_DEFAULT_RETRY_MS,
  autoUpdateThroughDshHost,
  classifyRestart,
  createSelfUpdater,
  resolveDshUpdateRoute,
  selfUpdateDelayMs,
  selfUpdateIntervalMs,
} from './self-update.js'
import { describeInstallOwner, readDependencySpec } from './install-owner.js'
import { PACKAGE_DIR, PACKAGE_NAME, UPDATE_REGISTRY_URL, compareSemver, packageVersion } from './version.js'
import {
  API_ORIGIN, APP_NAME_HINT, CALLBACK_PATH, DYNAMIC_CLIENT_ID,
  accountFromIdToken, buildAuthorizeUrl, createPkcePair, exchangeAuthorizationCode,
  hasPlanUsage, maskEmail, newState, parseCallbackParams, parseModelList, sanitizeInputModalities,
  refreshTokens, revokeRefreshToken, verifyIdToken, verifyHistoricalIdToken,
} from './siwc.js'
import { classifyHttpFailure, classifyNetworkError } from './network.js'
import { readRequestBody } from './http-body.js'
import { startResponsesProxy } from './proxy.js'
import { keepCodexQuota } from './codex-quota.js'
import { createOutboundProxy } from './outbound-proxy.js'
import { atomicWriteJson, backupFile, createSessionStore, readJsonState, storageError } from './account-storage.js'
import {
  FIRST_ACCOUNT_ID, LEGACY_BIND_FILE_NAME,
  accountNames, createAccountIndex, dropAccountEntry, findAccountEntry, isAccountId,
  newAccountId, normalizeAccountIndex, normalizeDisplayName, planSingleAccountMigration,
  removeFileQuietly, routeDisplayName, setDefaultAccountEntry, upsertAccountEntry,
} from './accounts.js'

// ---------- 出站失败 → 用户可见的错误码 ----------
//
// 错误码是宿主与 13 种语言文案之间的契约：字典里按 'error.' + code 取句子，
// 取不到才退回宿主自己写的兜底句子。因此错误码必须写在宿主里，
// src/network.js 只负责把一次失败归成 reason（region-blocked / timeout / dns / refused / unreachable / proxy-reset / tls / http）。
// 同一个失败原因，绑定路径与模型路径分开命名，用户才知道卡在哪一步。

function exchangeFailure(failure) {
  const reason = failure && typeof failure.reason === 'string' ? failure.reason : 'unknown'
  if (reason === 'region-blocked') return { code: 'oauth.exchange-region-blocked', params: null }
  if (reason === 'timeout') return { code: 'oauth.exchange-timeout', params: null }
  if (reason === 'dns') return { code: 'oauth.exchange-dns', params: null }
  if (reason === 'refused') return { code: 'oauth.exchange-refused', params: null }
  if (reason === 'unreachable') return { code: 'oauth.exchange-unreachable', params: null }
  if (reason === 'proxy-reset') return { code: 'oauth.exchange-proxy-reset', params: null }
  if (reason === 'tls') return { code: 'oauth.exchange-tls', params: null }
  if (reason === 'http') return { code: 'oauth.exchange-http', params: { status: failure.status } }
  return { code: 'oauth.exchange-network', params: null }
}

function modelsFailure(failure) {
  const reason = failure && typeof failure.reason === 'string' ? failure.reason : 'unknown'
  if (reason === 'region-blocked') return { code: 'models.region-blocked', params: null }
  if (reason === 'timeout') return { code: 'models.timeout', params: null }
  if (reason === 'dns') return { code: 'models.dns', params: null }
  if (reason === 'refused') return { code: 'models.refused', params: null }
  if (reason === 'unreachable') return { code: 'models.unreachable', params: null }
  if (reason === 'proxy-reset') return { code: 'models.proxy-reset', params: null }
  if (reason === 'tls') return { code: 'models.tls', params: null }
  if (reason === 'http') return { code: 'models.http', params: { status: failure.status } }
  // 「读到了但列表是空的」与「根本没读到」是两件事：前者是账号没有可用模型，
  // 后者是这次请求没成功（原因还认不出来）。合成一句会让用户去查错的方向。
  if (reason === 'empty') return { code: 'models.empty', params: null }
  return { code: 'models.network', params: null }
}

// 校验 ID token 失败：连不上 OpenAI 是网络问题，签名/时效不对才是令牌本身的问题。
// 网络这一类按原因分开（DNS / 拒绝 / 不可达 / HTTP）：这几件事的处置完全不同
// （换 DNS、起本地代理、修网络、等服务端），合成一句「连不上」等于让用户自己猜。
function idTokenFailure(failure) {
  const reason = failure && typeof failure.reason === 'string' ? failure.reason : null
  if (reason === 'timeout') return { code: 'oauth.id-token-timeout', params: null }
  if (reason === 'dns') return { code: 'oauth.id-token-dns', params: null }
  if (reason === 'refused') return { code: 'oauth.id-token-refused', params: null }
  if (reason === 'unreachable') return { code: 'oauth.id-token-unreachable', params: null }
  if (reason === 'proxy-reset') return { code: 'oauth.id-token-proxy-reset', params: null }
  if (reason === 'tls') return { code: 'oauth.id-token-tls', params: null }
  if (reason === 'http' && typeof failure.status === 'number') return { code: 'oauth.id-token-http', params: { status: failure.status } }
  if (reason !== null) return { code: 'oauth.id-token-network', params: null }
  return { code: 'oauth.id-token-invalid', params: null }
}

// 自动续期失败：服务端说「登录已失效」是一类（terminal，要重新绑定），
// 网络没通是另一类（稍后自动重试）。网络这一类按原因分开，界面上才说得出
// 是代理没起、是 DNS 不通，还是服务端返回了错误状态码。
function refreshFailure(failure) {
  const reason = failure && typeof failure.reason === 'string' ? failure.reason : null
  if (reason === 'timeout') return { code: 'token.refresh-timeout', params: null }
  if (reason === 'dns') return { code: 'token.refresh-dns', params: null }
  if (reason === 'refused') return { code: 'token.refresh-refused', params: null }
  if (reason === 'unreachable') return { code: 'token.refresh-unreachable', params: null }
  if (reason === 'proxy-reset') return { code: 'token.refresh-proxy-reset', params: null }
  if (reason === 'tls') return { code: 'token.refresh-tls', params: null }
  if (reason === 'http' && typeof failure.status === 'number') return { code: 'token.refresh-http', params: { status: failure.status } }
  return null
}

const UPDATE_CHECK_TIMEOUT_MS = 5000
const UPDATE_LATEST_TTL_MS = 15 * 60 * 1000
const UPDATE_LATEST_RETRY_MS = 60 * 1000

function updateLatestTtlMs() {
  const raw = Number(process.env.DSH_CHATGPT_UPDATE_TTL_MS)
  return Number.isFinite(raw) && raw >= 0 ? raw : UPDATE_LATEST_TTL_MS
}

const updateLatestCache = { value: null, expiresAt: 0, pending: null }

function fetchLatestVersion(fetchImpl) {
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : fetch
  const controller = new AbortController()
  const timer = setTimeout(function () { controller.abort() }, UPDATE_CHECK_TIMEOUT_MS)
  return doFetch(UPDATE_REGISTRY_URL, {
    headers: { accept: 'application/json' },
    signal: controller.signal,
  }).then(function (response) { return response.ok ? response.json() : null })
    .then(function (body) { return body && typeof body.version === 'string' ? body.version : null })
    .catch(function () { return null })
    .finally(function () { clearTimeout(timer) })
}

function latestVersion(fetchImpl) {
  const now = Date.now()
  if (now < updateLatestCache.expiresAt) return Promise.resolve(updateLatestCache.value)
  if (updateLatestCache.pending) return updateLatestCache.pending
  const pending = fetchLatestVersion(fetchImpl).then(function (value) {
    if (value !== null) updateLatestCache.value = value
    updateLatestCache.expiresAt = Date.now() + (value !== null ? updateLatestTtlMs() : UPDATE_LATEST_RETRY_MS)
    return updateLatestCache.value
  }).finally(function () { updateLatestCache.pending = null })
  updateLatestCache.pending = pending
  return pending
}

function dshHomeDir() { return process.env.DSH_HOME || join(homedir(), '.dsh') }

function isLoadedAsProfilePlugin() {
  try {
    const real = realpathSync(PACKAGE_DIR)
    const profilesRoot = realpathSync(join(dshHomeDir(), 'profiles')) + sep
    if (process.platform === 'win32' || process.platform === 'darwin') {
      return real.toLowerCase().startsWith(profilesRoot.toLowerCase())
    }
    return real.startsWith(profilesRoot)
  } catch { return false }
}

const DATA_DIR = process.env.DSH_CHATGPT_DATA_DIR || join(homedir(), '.dsh', 'dsh-chatgpt-sub')
const UPDATE_DATA_DIR = process.env.DSH_CHATGPT_DATA_DIR || join(dshHomeDir(), 'dsh-chatgpt-sub')
const LEGACY_DATA_DIR = join(homedir(), '.dsh', 'dsh-chatgpt-subscription')
if (!process.env.DSH_CHATGPT_DATA_DIR && existsSync(LEGACY_DATA_DIR) && !existsSync(DATA_DIR)) {
  try { renameSync(LEGACY_DATA_DIR, DATA_DIR) } catch (err) {}
}

const BIND_FILE = process.env.DSH_CHATGPT_BIND_FILE || join(DATA_DIR, 'siwc-bind.json')
const OLD_BIND_FILE = process.env.DSH_CHATGPT_OLD_BIND_FILE || join(DATA_DIR, 'codex-bind.json')
const HOST_ID_FILE = join(DATA_DIR, 'host-id')
const CODEX_AUTH_FILE = process.env.DSH_CHATGPT_AUTH || join(homedir(), '.codex', 'auth.json')
const SESSION_FILE = join(DATA_DIR, 'siwc-session.json')
const ACCOUNT_INDEX_FILE = join(DATA_DIR, 'accounts.json')

// 多账号命名：第一个账号沿用旧名字（provider / token ref / record key / 两个文件），
// 因此单账号时代的登录、路由、用户改过的模型设置全部原地有效，不需要重新授权。
const ACCOUNT_PATHS = { dataDir: DATA_DIR, legacyBindFile: BIND_FILE, legacySessionFile: SESSION_FILE }
const FIRST_NAMES = accountNames(FIRST_ACCOUNT_ID, ACCOUNT_PATHS)

const OLD_TOKEN_REF = 'OPENAI_CODEX_API_KEY'
const PROVIDER_DISPLAY = 'ChatGPT'
const OLD_PROVIDER_ID = 'openai-codex'

const OAUTH_CALLBACK_TIMEOUT_MS = Number(process.env.DSH_CHATGPT_OAUTH_TIMEOUT_MS) > 0
  ? Number(process.env.DSH_CHATGPT_OAUTH_TIMEOUT_MS)
  : 5 * 60 * 1000
// 旧绑定文件只缓存了模型 id 和名字，没有档位能力。版本号对不上时下轮
// 同步重新拉一次目录补齐，拉不到就沿用旧缓存、这一轮不升级。
// v3：目录开始记录 input_modalities，旧绑定要重拉一次补齐模态。
// v5：扩展缓存同时保留普通声明，关闭扩展模式时离线也能降级。
const MODEL_CATALOG_VERSION = 5
const EXTENDED_CONTEXT = process.env.DSH_CHATGPT_EXTENDED_CONTEXT === 'on'
const SYNC_INTERVAL_MS = 10 * 60 * 1000
const REFRESH_AHEAD_MS = 10 * 60 * 1000
const DEFAULT_CONTEXT_WINDOW = 128000
const DEFAULT_MAX_TOKENS = 128000

const MSG_ROUTE_CONFLICT = 'DSH 里已经有一条同名的 ChatGPT 通道，那是你自己配置的，本插件不会改动它。\n如果想交给本插件管理，请先删除那一条，再点「重新绑定」。'

function readSettingsSection(settings, ns) {
  if (!settings || typeof settings !== 'object') return undefined
  if (typeof settings.describe === 'function') {
    try {
      const described = settings.describe()
      if (Array.isArray(described)) {
        for (const entry of described) {
          if (entry && entry.ns === ns) return entry.value
        }
      }
    } catch (err) {}
  }
  if (typeof settings.get === 'function') {
    try { return settings.get(ns) } catch (err) { return undefined }
  }
  return undefined
}

function settingsServiceReady(settings) {
  if (!settings || typeof settings.mutate !== 'function') return false
  return typeof settings.describe === 'function' || typeof settings.get === 'function'
}

function readBindFlagAt(names) {
  const target = names && names.bindFile ? names.bindFile : BIND_FILE
  const result = readJsonState(target, [1, 2])
  if (result.status === 'missing') return { ok: false, bound: false, missing: true }
  if (result.status !== 'ok') {
    backupFile(target)
    return { ok: false, bound: true, corrupt: true, storageCode: result.status === 'unsupported' ? 'storage.version' : 'storage.corrupt' }
  }
  try {
    const data = result.value
    return {
      ok: true,
      bound: data.bound === true,
      boundAt: typeof data.boundAt === 'string' ? data.boundAt : null,
      routeOwned: data.routeOwned === true,
      defaultModelManaged: data.defaultModelManaged === true,
      previousDefaultModel: data.previousDefaultModel && typeof data.previousDefaultModel === 'object' ? data.previousDefaultModel : null,
      credentialManaged: data.credentialManaged === true,
      clientId: typeof data.clientId === 'string' && data.clientId.length > 0 ? data.clientId : null,
      hostId: typeof data.hostId === 'string' && data.hostId.length > 0 ? data.hostId : null,
      issuer: typeof data.issuer === 'string' && data.issuer.length > 0 ? data.issuer : null,
      subject: typeof data.subject === 'string' && data.subject.length > 0 ? data.subject : null,
      displayName: normalizeDisplayName(data.displayName),
      defaultModel: typeof data.defaultModel === 'string' ? data.defaultModel : null,
      removed: data.removed === true,
      authStatus: typeof data.authStatus === 'string' ? data.authStatus : null,
      email: typeof data.email === 'string' && data.email.length > 0 ? data.email : null,
      plan: typeof data.plan === 'string' && data.plan.length > 0 ? data.plan : null,
      modelCatalogVersion: data.modelCatalogVersion,
      extendedContext: typeof data.extendedContext === 'boolean' ? data.extendedContext : undefined,
      appliedContextWindows: Array.isArray(data.appliedContextWindows)
        ? data.appliedContextWindows.filter(item => item && typeof item.id === 'string' && validContextWindow(item.contextWindow))
        : undefined,
      pendingContextWindows: Array.isArray(data.pendingContextWindows)
        ? data.pendingContextWindows.filter(item => item && typeof item.id === 'string' && validContextWindow(item.contextWindow))
        : undefined,
      models: Array.isArray(data.models) ? data.models.filter(function (m) { return m && typeof m.id === 'string' }) : [],
    }
  } catch (err) {
    return { ok: false, bound: true, corrupt: true, storageCode: 'storage.corrupt' }
  }
}

function writeBindFlagAt(names, data) {
  const target = names && names.bindFile ? names.bindFile : BIND_FILE
  const payload = Object.assign({ version: 2, bound: true, boundAt: new Date().toISOString() }, data || {})
  atomicWriteJson(target, payload)
  return payload
}


function ensureHostId() {
  try {
    const existing = readFileSync(HOST_ID_FILE, 'utf8').trim()
    if (/^urn:uuid:[0-9a-f-]{36}$/i.test(existing)) return existing
  } catch (err) {}
  const hostId = 'urn:uuid:' + randomUUID()
  try {
    mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
    const tmp = HOST_ID_FILE + '.tmp'
    writeFileSync(tmp, hostId + '\n', { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, HOST_ID_FILE)
    chmodSync(HOST_ID_FILE, 0o600)
  } catch (err) {}
  return hostId
}

function parseSession(record) {
  const payload = record && record.kind === 'grant' ? record.payload : undefined
  if (!payload || typeof payload !== 'object' || payload.version !== 1) return null
  if (typeof payload.clientId !== 'string' || typeof payload.accessToken !== 'string') return null
  if (typeof payload.expiresAt !== 'number' || !isFinite(payload.expiresAt)) return null
  return {
    version: 1,
    clientId: payload.clientId,
    hostId: typeof payload.hostId === 'string' ? payload.hostId : null,
    issuer: typeof payload.issuer === 'string' ? payload.issuer : null,
    subject: typeof payload.subject === 'string' ? payload.subject : null,
    email: typeof payload.email === 'string' ? payload.email : null,
    plan: typeof payload.plan === 'string' ? payload.plan : null,
    idToken: typeof payload.idToken === 'string' ? payload.idToken : null,
    accessToken: payload.accessToken,
    refreshToken: typeof payload.refreshToken === 'string' && payload.refreshToken.length > 0 ? payload.refreshToken : null,
    expiresAt: payload.expiresAt,
    planExpiresAt: typeof payload.planExpiresAt === 'number' ? payload.planExpiresAt : null,
    earliestRefreshAt: typeof payload.earliestRefreshAt === 'number' ? payload.earliestRefreshAt : null,
    scopes: Array.isArray(payload.scopes) ? payload.scopes.filter(function (s) { return typeof s === 'string' }) : [],
    savedAt: typeof payload.savedAt === 'string' ? payload.savedAt : null,
  }
}

function sessionToRecord(session) {
  return { kind: 'grant', payload: JSON.parse(JSON.stringify(session)) }
}

function readSessionFileAt(names) {
  const target = names && names.sessionFile ? names.sessionFile : SESSION_FILE
  try { return parseSession({ kind: 'grant', payload: JSON.parse(readFileSync(target, 'utf8')) }) } catch (err) { return null }
}

function planDisplayName(plan) {
  if (typeof plan !== 'string' || plan.length === 0) return null
  const map = { free: 'Free', plus: 'Plus', pro: 'Pro', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu' }
  return map[plan.toLowerCase()] || plan
}

function needsRefresh(session, now) {
  const at = typeof now === 'number' ? now : Date.now()
  if (session.expiresAt - REFRESH_AHEAD_MS > at) return false
  if (session.expiresAt <= at) return true
  return session.earliestRefreshAt == null || session.earliestRefreshAt <= at
}

function terminalRefreshError(error) {
  return typeof error === 'string' && [
    'invalid_grant', 'invalid_refresh_token', 'token_expired',
    'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused',
  ].includes(error)
}

function pickDefaultModel(models, previous) {
  const ids = (Array.isArray(models) ? models : []).map(function (m) { return m.id })
  if (previous && ids.includes(previous)) return previous
  const preferred = ['gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.5', 'gpt-5.4']
  for (const id of preferred) if (ids.includes(id)) return id
  return ids.length > 0 ? ids[0] : null
}

// DSH 0.3 的 shell 只有 run()；DSH 0.4 改成 resolve()/execute()。
// 两种宿主都要能拉起授权页。返回 shell 是否报告成功。
async function openWithHostShell(shell, request) {
  if (!shell) return false
  try {
    if (typeof shell.run === 'function') {
      const result = await shell.run(typeof shell.resolve === 'function' ? shell.resolve(request) : request)
      return !result || result.exitCode === 0 || result.exitCode === undefined
    }
    if (typeof shell.execute === 'function') {
      const running = await shell.execute(typeof shell.resolve === 'function' ? shell.resolve(request) : request)
      const result = running && typeof running.result === 'function' ? await running.result() : running
      return !result || result.exitCode === 0 || result.exitCode === undefined
    }
  } catch (err) {}
  return false
}

/**
 * 打开 ChatGPT 授权页。
 *
 * DSH 0.4 的 ShellExecutor 不再提供 run()；沿用旧调用会静默失败，授权页不会
 * 打开，界面只能停在“授权中”。先按当前宿主支持的 shell 合约启动；如果宿主
 * shell 受沙箱限制仍没能拉起浏览器，再直接交给系统 URL opener。
 *
 * @param ctx 宿主上下文。
 * @param authorizeUrl 授权地址。
 * @param options 测试缝：platform、openExternal 与 spawn。
 * @returns 是否已触发浏览器打开。
 */
export async function openOAuthBrowser(ctx, authorizeUrl, options = {}) {
  const platform = options.platform || (typeof process !== 'undefined' && process.platform ? process.platform : '')
  const openCmd = platform === 'darwin' ? 'open' : platform === 'win32' ? 'cmd /c start ""' : 'xdg-open'
  const safeUrl = String(authorizeUrl).replace(/["$\\`]/g, '\\$&')
  const request = { command: openCmd + ' "' + safeUrl + '"' }
  let shell = null
  try {
    shell = (ctx && ctx.shell) || (ctx && typeof ctx.get === 'function' ? ctx.get('shell') : null)
  } catch (err) {}
  if (await openWithHostShell(shell, request)) return true
  try {
    if (typeof options.openExternal === 'function') return (await options.openExternal(String(authorizeUrl), platform)) === true
    const spawn = typeof options.spawn === 'function' ? options.spawn : (await import('node:child_process')).spawn
    const command = platform === 'win32' ? 'rundll32.exe' : platform === 'darwin' ? 'open' : 'xdg-open'
    const args = platform === 'win32' ? ['url.dll,FileProtocolHandler', String(authorizeUrl)] : [String(authorizeUrl)]
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: platform === 'win32' })
    return await waitForOpener(child)
  } catch (err) {
    return false
  }
}

// 系统 opener 是异步的：命令不存在时 spawn 抛 error 事件（没人接会变成未处理
// 异常），opener 也可能以非零码退出。等它先有个结果再报成功/失败；迟迟不退
// 出就当已拉起（浏览器可能被它带着），unref 后不再拖住宿主退出。
function waitForOpener(child) {
  return new Promise(function (resolve) {
    let settled = false
    const finish = function (ok) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (child && typeof child.unref === 'function') child.unref()
      resolve(ok)
    }
    const timer = setTimeout(function () { finish(true) }, 2000)
    if (timer && typeof timer.unref === 'function') timer.unref()
    child.once('error', function () { finish(false) })
    child.once('exit', function (code) { finish(code === 0) })
  })
}

// 目录里的一个模型 → 写进路由配置的模型条目。
// input 与 reasoningEfforts 一样：用户手工改过的值保留，只有「没写过」或
// 「还是上一轮目录同步生成的值」才跟目录更新。
const validContextWindow = value => Number.isSafeInteger(value) && value > 0

// Never continue an automatically extended budget after explicit opt-out.
// v4 extended caches have no separate standard declaration; retain the
// model and its other metadata, but return to the provider default.
function requiresSafeDowngrade(previousFlag) {
  return !EXTENDED_CONTEXT && (previousFlag?.extendedContext !== false || previousFlag.pendingContextWindows !== undefined)
}

function cachedModelsForWindowMode(models, previousFlag) {
  const version = previousFlag?.modelCatalogVersion
  const knownWindowSchema = version === 4 || version === 5
  if (knownWindowSchema && (previousFlag?.extendedContext === false || (previousFlag?.extendedContext === true && EXTENDED_CONTEXT))) return models
  return models.map(model => {
    const { contextWindow, standardContextWindow, ...rest } = model
    if (version === 5 && validContextWindow(standardContextWindow)) {
      return { ...rest, contextWindow: standardContextWindow }
    }
    return rest
  })
}

// Undefined means a legacy record without provenance; null means a known
// manual/default-managed model. Only exact last *applied* automatic values
// may be replaced. A raw standard declaration is not evidence of a write.
function managesContextWindow(configured, previous, previousApplied) {
  const value = configured?.contextWindow
  if (!validContextWindow(value)) return true
  return previousApplied === undefined ? value === previous?.contextWindow
    : Array.isArray(previousApplied) ? previousApplied.includes(value) : value === previousApplied
}

export function routeModel(model, configured, previous, providerWindow = DEFAULT_CONTEXT_WINDOW, previousApplied) {
  const entry = { ...configured, id: model.id }
  if (entry.name === undefined || entry.name === previous?.name) entry.name = model.name
  // 不用逐模型值遮住用户改过的 Provider 默认值。只更新或撤回上轮自动写入的窗口。
  if (managesContextWindow(configured, previous, previousApplied)) {
    const effectiveProviderWindow = validContextWindow(providerWindow) ? providerWindow : DEFAULT_CONTEXT_WINDOW
    if (effectiveProviderWindow === DEFAULT_CONTEXT_WINDOW && validContextWindow(model.contextWindow)) {
      entry.contextWindow = model.contextWindow
    } else {
      delete entry.contextWindow
    }
  }
  // 三处来源都先收敛：目录缓存可能被旧版/手改污染，用户配置也可能写了
  // DSH 不认的值。非法值当「没声明」，不原样写进路由让宿主去猜。
  const configuredInput = sanitizeInputModalities(configured?.input)
  const catalogInput = sanitizeInputModalities(model.input)
  const previousInput = sanitizeInputModalities(previous?.input)
  // DSH 把空的 input 列表当「没声明」处理（回退路由的 defaultInput），
  // 而设置层落盘时会给没写的模型补一个 input: []。这种空表不能当成
  // 用户的选择，否则老绑定升级后永远拿不到目录里的 image。
  if (catalogInput) {
    if (!configuredInput || isDeepStrictEqual(configuredInput, previousInput)) {
      entry.input = catalogInput
    } else {
      entry.input = configuredInput
    }
  } else if (configuredInput) {
    entry.input = configuredInput
  } else {
    delete entry.input
  }
  // 目录这次没给模态（旧缓存、拉取失败）：不写 input，沿用现有配置或
  // 路由的 defaultInput。绝不在这里把用户已声明的图片输入清掉。
  if (!Array.isArray(model.supportedWireEfforts)) return entry

  const configuredEfforts = configured?.reasoningEfforts
  if (configuredEfforts === undefined || isDeepStrictEqual(configuredEfforts, previous?.reasoningEfforts)) {
    entry.reasoningEfforts = model.reasoningEfforts
  } else if (configuredEfforts && Object.hasOwn(configuredEfforts, 'off') && model.supportedWireEfforts.length) {
    // openai-responses 里 DSH 的 off:null 会发成 "none"。目录没列出这
    // 个值时，把 off 换成目录支持的关档、或者直接去掉，让模型自己选
    // 默认强度，而不是让客户端对着不支持的档位报 400。
    const wire = configuredEfforts.off ?? 'none'
    if (!model.supportedWireEfforts.includes(wire)) {
      const efforts = { ...configuredEfforts }
      if (model.reasoningEfforts?.off !== undefined) efforts.off = model.reasoningEfforts.off
      else delete efforts.off
      entry.reasoningEfforts = Object.keys(efforts).length ? efforts : model.reasoningEfforts
    }
  }
  return entry
}

export function routeValue(baseUrl, models, existingModels, previousModels) {
  return {
    displayName: PROVIDER_DISPLAY,
    api: 'openai-responses',
    baseURL: baseUrl,
    apiKeyEnv: FIRST_NAMES.tokenRef,
    models: models.map(function (model) {
      const configured = existingModels.find(entry => entry.id === model.id)
      const previous = previousModels.find(entry => entry.id === model.id)
      return routeModel(model, configured, previous)
    }),
    defaultContextWindow: DEFAULT_CONTEXT_WINDOW,
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    // 目录没给模态时的保守回退；模型自己声明了 input 的以模型为准。
    defaultInput: ['text'],
    transport: 'sse',
  }
}

export { readSettingsSection, settingsServiceReady, parseSession, pickDefaultModel, planDisplayName, needsRefresh, terminalRefreshError }
export { exchangeFailure, modelsFailure, idTokenFailure, refreshFailure }
// ============================================================================
// apply：SIWC 授权 + 令牌看护 + chatgpt-siwc 路由 + 本地规范化代理
// ============================================================================
export default {
  // timer 不写进顶层 inject：DSH 0.4.0-alpha.2 起服务名从 'timer' 改为
  // 'std:timer'，顶层写死任一名字都会让另一代宿主等不到服务、插件不激活
  // （Issue #122）。定时同步改走可选注入，两个名字谁先就绪用谁。
  inject: ['credentials', 'settings', 'shell'],
  apply(ctx) {
    const SELF_UPDATE_ENABLED = process.env.DSH_CHATGPT_SELF_UPDATE !== 'off' && isLoadedAsProfilePlugin()
    // Codex 额度代续期默认开；DSH_CHATGPT_CODEX_QUOTA_KEEP=off 可完全关掉。
    const CODEX_QUOTA_KEEP_ENABLED = process.env.DSH_CHATGPT_CODEX_QUOTA_KEEP !== 'off'
    let profileContext = null
    try { profileContext = typeof ctx.get === 'function' ? ctx.get('profileContext') : null } catch (err) { profileContext = null }
    const proxyRuntime = createOutboundProxy({
      dataDir: DATA_DIR,
      profileContext: profileContext,
      log: function (message) { try { console.warn('[dsh-chatgpt-sub] ' + message) } catch (err) {} },
    })
    const proxyFetch = proxyRuntime.fetch
    // DSH Go 的 appAuth 服务只在该宿主存在。它签入的是宿主内置的 openai-siwc /
    // llm-pi-ai 路由并藏在宿主的安全存储里，不会把 grant 交给本插件的多账号库；
    // 若本页直接调 appAuth.begin，用户会“登录成功”但本插件账号仍为空。所以按约定
    // 在 Go 上关闭本插件的本机回调 + 外部浏览器登录，引导用户去 App 的账号页；
    // 已有账号的查看、默认账号切换、模型选择等操作不受影响。
    let goAppAuthService = null
    try {
      if (typeof ctx.inject === 'function') {
        ctx.inject(['appAuth'], function (authCtx) {
          let service = null
          try { service = authCtx && (authCtx.appAuth || (typeof authCtx.get === 'function' ? authCtx.get('appAuth') : null)) } catch (err) {}
          goAppAuthService = service && typeof service.begin === 'function' ? service : null
          return function () { goAppAuthService = null }
        })
      }
    } catch (err) { goAppAuthService = null }
    function goLoginUnsupported(args) {
      if (args && args.surface === 'go') return true
      if (goAppAuthService) return true
      try {
        const service = typeof ctx.get === 'function' ? ctx.get('appAuth') : null
        return !!(service && typeof service.begin === 'function')
      } catch (err) { return false }
    }
    const SELF_UPDATE_DELAY_MS = selfUpdateDelayMs(process.env)
    let updatePageVisited = false
    let selfUpdater = null
    let hostUpdateProbe = null
    let hostAutoState = null
    let wakeUpdateScheduler = null

    function appendHostUpdateLog(entry) {
      try {
        mkdirSync(UPDATE_DATA_DIR, { recursive: true, mode: 0o700 })
        writeFileSync(join(UPDATE_DATA_DIR, 'update-log.jsonl'), JSON.stringify(Object.assign({ ts: Date.now(), backend: 'host' }, entry)) + '\n', { flag: 'a' })
      } catch (err) { /* 诊断日志失败不影响更新 */ }
    }
    function profileSpecIsPackageManagedRegistry() {
      let dep = null
      try { dep = readDependencySpec(PACKAGE_DIR, PACKAGE_NAME) } catch (err) { dep = null }
      if (!dep || typeof dep.spec !== 'string') return false
      // Git / 文件 / 链接来源不归 npm registry 管；其余（范围、精确版本、tag）都由包管理器解析。
      return !/^(?:github:|git\+|git:|gitlab:|bitbucket:|file:|link:|portal:|workspace:|https?:|npm:)/i.test(dep.spec)
    }
    function detectHostUpdateRoute() {
      if (hostUpdateProbe) return hostUpdateProbe
      const probe = Promise.resolve().then(function () {
        return resolveDshUpdateRoute(ctx, PACKAGE_NAME)
      }).then(function (route) {
        const transient = route && route.backend === 'self'
          && (route.reason === 'host-update-api-unavailable' || route.reason === 'host-inventory-failed' || route.reason === 'bundle-not-listed')
        if (transient) hostUpdateProbe = null
        return route || null
      }).catch(function () { hostUpdateProbe = null; return null })
      hostUpdateProbe = probe
      return probe
    }
    function detectHostManagedUpdate() {
      return detectHostUpdateRoute().then(function (route) { return !!(route && route.backend === 'host') })
    }
    // 宿主能管的 registry 安装：由本插件定时器调用官方 listVersions → updateBundle。
    // 安装和 profile/lock 同步全在宿主里完成；插件只写自己的日志/内存状态。
    function runHostAutoUpdateCycle(route, options) {
      const autoInstall = !(options && options.autoInstall === false)
      const checkedAt = Date.now()
      const before = selfUpdater ? selfUpdater.getState() : null
      const running = before ? before.runningVersion : packageVersion()
      if (packageVersion() !== running) {
        hostAutoState = { latest: packageVersion(), available: false, lastCheckAt: checkedAt, lastError: null }
        return Promise.resolve({ handled: true, installed: false, available: false, skipped: 'restart-required' })
      }
      return autoUpdateThroughDshHost(ctx, PACKAGE_NAME, {
        route: route,
        runningVersion: running,
        autoInstall: autoInstall,
        requestId: randomUUID(),
      }).then(function (result) {
        if (!result || result.handled !== true) return result
        if (result.listed && result.listed.status !== 'listed') {
          appendHostUpdateLog({ event: 'host-check-failed', problem: result.listed.problem || 'unknown', reason: result.listed.reason || '' })
          hostAutoState = { latest: null, available: false, lastCheckAt: checkedAt, lastError: 'check-failed' }
          return result
        }
        if (result.installed === true) {
          appendHostUpdateLog({ event: 'host-updated', version: result.latest, application: result.result && result.result.application })
          hostAutoState = { latest: result.latest, available: false, lastCheckAt: checkedAt, lastError: null }
        } else if (result.result && result.result.ok !== true) {
          appendHostUpdateLog({ event: 'host-update-failed', version: result.latest, error: result.result.error || result.result.application || 'failed' })
          hostAutoState = { latest: result.latest || null, available: true, lastCheckAt: checkedAt, lastError: 'unknown' }
        } else if (result.available === true && autoInstall === false) {
          appendHostUpdateLog({ event: 'host-update-available', version: result.latest, mode: 'check-only' })
          hostAutoState = { latest: result.latest, available: true, lastCheckAt: checkedAt, lastError: null }
        } else {
          hostAutoState = { latest: result.latest || running, available: false, lastCheckAt: checkedAt, lastError: null }
        }
        return result
      }).catch(function (error) {
        appendHostUpdateLog({ event: 'host-update-failed', version: null, error: error && error.message ? error.message : String(error) })
        hostAutoState = { latest: null, available: false, lastCheckAt: checkedAt, lastError: 'unknown' }
        return { handled: true, installed: false, available: false, failed: true }
      })
    }
    if (SELF_UPDATE_ENABLED) {
      // 版本归属：profile 的 spec 钉死了来源、精确版本或非 latest tag 时，自更新只报告不落地。
      // DSH_CHATGPT_SELF_UPDATE=force 是「我知道会被还原，但就要现在更新」的显式逃生门。
      const installOwner = describeInstallOwner(PACKAGE_DIR, PACKAGE_NAME)
      if (process.env.DSH_CHATGPT_SELF_UPDATE === 'force') {
        installOwner.selfUpdateAllowed = true
        installOwner.reason = 'forced'
      }
      selfUpdater = createSelfUpdater({
        packageDir: PACKAGE_DIR,
        dataDir: UPDATE_DATA_DIR,
        runningVersion: packageVersion(),
        installOwner: installOwner,
        fetch: proxyFetch,
        autoInstallAllowed: function () {
          // 异步写盘前再检查一次：用户已切到官方、页面已打开、或 registry spec 归包管理器时，绝不抢写。
          const current = selfUpdater ? selfUpdater.getState() : null
          if (current && current.updateSource === 'official') return false
          if (updatePageVisited) return false
          if (profileSpecIsPackageManagedRegistry()) return false
          return true
        },
        log: function (message) { try { console.warn('[dsh-chatgpt-sub] ' + message) } catch (err) {} },
      })
      selfUpdater.loadState()
      // 首次检查避开宿主启动窗口；长期运行按 6 小时（可配）复查，失败 15 分钟后重试。
      const SELF_UPDATE_INTERVAL_MS = selfUpdateIntervalMs(process.env)
      const scheduleSelfUpdate = function () {
        let disposed = false
        let timer = null
        const arm = function (delay) {
          if (disposed) return
          timer = setTimeout(tick, delay)
          if (timer && typeof timer.unref === 'function') timer.unref()
        }
        const tick = function () {
          if (disposed) return
          let failedCheck = false
          const before = selfUpdater.getState()
          const requestedSource = before.updateSource === 'official' ? 'official' : 'self'
          // 显式选择「DSH 官方更新」时本插件不再自动检查/写盘；定时器保持存活，
          // 切回默认来源时由 setUpdateSource 唤醒，无需重启。
          if (requestedSource === 'official') {
            if (SELF_UPDATE_INTERVAL_MS > 0) arm(SELF_UPDATE_INTERVAL_MS)
            return
          }
          const selfCycle = function () {
            return selfUpdater.run().then(function (state) {
              if (state && state.latest === null) failedCheck = true
            })
          }
          detectHostUpdateRoute().then(function (route) {
            if (disposed) return null
            if (route && route.backend === 'host') {
              // registry：由本插件调度 DSH 的安装引擎，profile/lock 由 pnpm 对齐。
              // 固定 commit 的 Git：宿主没有版本列表，本插件不抢写，交给官方/插件索引。
              if (route.strategy !== 'registry') return null
              return runHostAutoUpdateCycle(route, { autoInstall: !updatePageVisited }).then(function (result) {
                if (!result || result.failed === true) failedCheck = true
                else if (result.listed && result.listed.status !== 'listed') failedCheck = true
                else if (result.result && result.result.ok !== true) failedCheck = true
              })
            }
            // registry 依赖即使宿主 API 暂时不可用也不能直接改文件：短重试等宿主恢复。
            if (profileSpecIsPackageManagedRegistry()) { failedCheck = true; return null }
            // GitHub 分支 / 旧宿主 / 无 profile 声明：本插件的自更新引擎兜底。
            return selfCycle()
          }).catch(function () { failedCheck = true }).then(function () {
            if (disposed) return
            if (SELF_UPDATE_INTERVAL_MS <= 0) return
            arm(failedCheck ? Math.min(SELF_UPDATE_DEFAULT_RETRY_MS, SELF_UPDATE_INTERVAL_MS) : SELF_UPDATE_INTERVAL_MS)
          })
        }
        const wake = function (delay) {
          if (disposed) return
          if (timer) clearTimeout(timer)
          timer = null
          arm(delay === undefined ? 1000 : delay)
        }
        wakeUpdateScheduler = wake
        arm(SELF_UPDATE_DELAY_MS)
        return function () {
          disposed = true
          if (timer) clearTimeout(timer)
          if (wakeUpdateScheduler === wake) wakeUpdateScheduler = null
        }
      }
      try {
        if (typeof ctx.effect === 'function') ctx.effect(scheduleSelfUpdate, 'dsh-chatgpt-sub: self update')
        else scheduleSelfUpdate()
      } catch (err) {
        try { scheduleSelfUpdate() } catch (err2) {}
      }
    }

    function selfUpdateState() {
      if (selfUpdater) return selfUpdater.getState()
      const current = packageVersion()
      return {
        autoUpdate: false, updateSource: 'self', pendingVersion: null, updatedAt: null, lastError: null, lastCheckAt: null,
        runningVersion: current, diskVersion: current, updated: false, disabled: true, lastErrorKind: null,
        installOwner: null,
      }
    }

    async function updateStatePayload() {
      const route = await detectHostUpdateRoute()
      const managedByHost = !!(route && route.backend === 'host')
      const hostRegistry = managedByHost && route.strategy === 'registry'
      const hostManagedGit = managedByHost && route.strategy === 'git'
      const current = packageVersion()
      const update = selfUpdateState()
      // 更新来源双通道：self = 本插件自动更新（默认）；official = DSH 官方手动更新页。
      // registry / 固定 commit Git 由 DSH 的 profile/pnpm 管理；本插件不直接覆盖文件。
      // 因此 self 来源在宿主可管的 registry 安装上由本插件调度器调用宿主 updateBundle 落盘。
      const requestedSource = update.updateSource === 'official' ? 'official' : 'self'
      const updateSource = requestedSource === 'official' && managedByHost ? 'official' : 'self'
      const officialActive = updateSource === 'official'
      const hostAuto = hostRegistry && !officialActive
      const hostState = hostAuto ? hostAutoState : null
      const latest = hostState && typeof hostState.latest === 'string' && hostState.latest
        ? hostState.latest
        : await latestVersion(proxyFetch)
      const lastCheckAt = hostAuto ? (hostState && hostState.lastCheckAt || null) : update.lastCheckAt
      const lastError = hostAuto ? (hostState && hostState.lastError || null) : update.lastError
      const lastErrorKind = hostAuto ? (hostState && hostState.lastError || null) : update.lastErrorKind
      const delta = compareSemver(current, update.runningVersion)
      const restartKind = classifyRestart({
        diskVersion: current,
        runningVersion: update.runningVersion,
        holdVersion: update.holdVersion,
      })
      return Object.assign({}, update, {
        latest: latest,
        managedByHost: managedByHost,
        officialAvailable: managedByHost,
        hostAuto: hostAuto,
        hostManagedGit: hostManagedGit,
        updateSource: updateSource,
        updateSourceRequested: requestedSource,
        // 本地备份只属于本插件的自更新引擎；官方/宿主托管的更新由宿主负责失败恢复与回滚。
        rollbackSupported: !officialActive && !hostAuto && !hostManagedGit,
        // 宿主能托管更新时，自更新 install-owner 闸门不参与：registry 安装在 profile 里的
        // 精确版本（如 1.1.4）是 DSH 的正常写法，updateBundle 自己会把它换到新版；把旧闸门
        // 带出去只会让页面误报「被 profile 钉死、自动更新只提示不覆盖」。
        installOwner: managedByHost ? null : update.installOwner,
        disabled: update.disabled === true,
        lastCheckAt: lastCheckAt,
        lastError: lastError,
        lastErrorKind: lastErrorKind,
        diskVersion: current,
        available: !!latest && compareSemver(latest, current) > 0,
        pendingRestart: delta !== 0,
        restartDirection: delta > 0 ? 'update' : (delta < 0 ? 'rollback' : null),
        restartKind: restartKind,
      })
    }
    mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
    chmodSync(DATA_DIR, 0o700)

    // ========================================================================
    // 账号层
    // ========================================================================
    // 单账号时代的全部名字（provider / token ref / session record / 两个后备
    // 文件）都归 acct-1，映射规则集中在 src/accounts.js。因此升级之后老账号的
    // 路由、凭据、会话记录原地有效：既不用重新登录，也不用改 DSH 设置。
    //
    // 每个账号一个控制器，控制器自带 state / 令牌引用 / 模型缓存 / 本地代理 /
    // 续期锁 / 授权锁。这里没有「当前账号」这种可变全局量 —— 任何需要账号身份
    // 的地方都必须显式拿控制器，串号在结构上就做不到。
    const credentials = function () { return ctx.credentials || ctx.get('credentials') }
    const settings = function () { return ctx.settings || ctx.get('settings') }

    function hasRecordApi() {
      const service = credentials()
      return !!service && typeof service.readRecord === 'function' && typeof service.modifyRecord === 'function'
    }

    let accountIndex = createAccountIndex()
    const controllers = new Map()
    let migrationNotice = null
    let indexReadOnly = false
    let quotaKeepInFlight = null

    function readAccountIndex() {
      const result = readJsonState(ACCOUNT_INDEX_FILE, [1])
      if (result.status === 'corrupt' || result.status === 'unsupported') backupFile(ACCOUNT_INDEX_FILE)
      indexReadOnly = result.status === 'unsupported'
      if (indexReadOnly) migrationNotice = { kind: 'storage', code: 'storage.version', message: '账号索引版本较新，已隔离保留，请使用匹配版本' }
      const normalized = normalizeAccountIndex(result.status === 'ok' ? result.value : undefined)
      if (normalized.repaired && result.status === 'ok') backupFile(ACCOUNT_INDEX_FILE)
      accountIndex = normalized.index
      return accountIndex
    }

    // 索引是原子写的：写坏了下次启动还能从各账号的 bind 文件重建。
    // 反过来不成立 —— bind 文件丢了就真的没有这个账号了，所以索引永远只是
    // 「用户改过的展示名 + 默认账号」的副本，不是账号存在性的唯一凭据。
    function writeAccountIndex(next) {
      if (indexReadOnly) throw storageError('storage.version')
      atomicWriteJson(ACCOUNT_INDEX_FILE, next)
      accountIndex = next
    }

    // 账号存在性以 bind 文件为准：索引条目 + 磁盘上的 bind 文件取并集。
    // 索引被截断/写坏时，bind 文件仍能把账号一个不少地找回来。
    // 注意 acct-1 的 bind 文件路径可能被 DSH_CHATGPT_BIND_FILE 改过，
    // 所以它单独按名字查，而不是只靠目录里扫文件名。
    function scanAccountIds() {
      const ids = new Set()
      for (const entry of accountIndex.accounts) ids.add(entry.id)
      if (existsSync(FIRST_NAMES.bindFile) || existsSync(FIRST_NAMES.sessionFile)) ids.add(FIRST_ACCOUNT_ID)
      let files = []
      try { files = readdirSync(DATA_DIR) } catch (err) { files = [] }
      for (const name of files) {
        if (name === LEGACY_BIND_FILE_NAME) { ids.add(FIRST_ACCOUNT_ID); continue }
        const matched = /^siwc-(?:bind|session)-([0-9]{1,6})\.json$/.exec(name)
        if (matched) ids.add('acct-' + matched[1])
      }
      return Array.from(ids)
    }

    function ensureController(accountId, options) {
      const existing = controllers.get(accountId)
      if (existing) return existing
      const names = accountNames(accountId, ACCOUNT_PATHS)
      const controller = createController(accountId, names, options || {})
      controllers.set(accountId, controller)
      return controller
    }

    function anyOAuthInFlight() {
      for (const controller of controllers.values()) if (controller.oauthInFlight()) return true
      return false
    }

    function listAccountEntries() {
      return Array.from(controllers.values()).map(function (controller) { return controller.statusEntry() })
    }

    function statusPayload() {
      const entries = listAccountEntries()
      const primary = controllers.get(accountIndex.defaultAccountId) || controllers.get(FIRST_ACCOUNT_ID) || controllers.values().next().value || null
      const base = primary ? primary.statusEntry() : {
        ok: false,
        bound: false,
        oauthInFlight: false,
        expiresAt: null,
        lastSyncAt: null,
        error: migrationNotice || { kind: 'unbound', code: 'state.unbound', message: '还没有绑定 ChatGPT 账号' },
        routeConfigured: false,
        account: null,
      }
      let healthy = 0
      let attention = 0
      for (const entry of entries) {
        if (!entry.bound) continue
        if (entry.ok) healthy += 1
        else attention += 1
      }
      return Object.assign({}, base, {
        oauthInFlight: anyOAuthInFlight(),
        accounts: entries,
        defaultAccountId: accountIndex.defaultAccountId,
        counts: { total: entries.length, connected: entries.filter(function (e) { return e.bound }).length, healthy: healthy, attention: attention },
      })
    }

    async function syncAll() {
      const jobs = []
      for (const controller of controllers.values()) jobs.push(controller.sync())
      await Promise.all(jobs)
    }

    // 启动对账：先把索引读进来，再把磁盘上能找到的账号逐个挂上控制器，
    // 最后清掉索引里已经没有绑定依据的条目。
    async function reconcileAccounts() {
      readAccountIndex()
      if (indexReadOnly) return
      let next = accountIndex
      let changed = false
      const ids = new Set(scanAccountIds())
      // listRecords has exactly two-part keys: chatgpt-sub/session[-N].
      const service = credentials()
      if (service && typeof service.listRecords === 'function') {
        try {
          const records = await service.listRecords('chatgpt-sub')
          for (const item of Array.isArray(records) ? records : []) {
            const key = typeof item === 'string' ? item : item?.key || item?.id
            const match = /^chatgpt-sub\/session(?:-([0-9]{1,6}))?$/.exec(key || '')
            if (match) ids.add(match[1] ? 'acct-' + match[1] : FIRST_ACCOUNT_ID)
          }
        } catch { /* Existing files remain authoritative recovery evidence. */ }
      }
      if (hasRecordApi()) { try { if (await service.readRecord(FIRST_NAMES.sessionKey) != null) ids.add(FIRST_ACCOUNT_ID) } catch { } }
      for (const accountId of ids) {
        if (!isAccountId(accountId)) continue
        const names = accountNames(accountId, ACCOUNT_PATHS)
        let value = readBindFlagAt(names)
        next.nextAccountNumber = Math.max(next.nextAccountNumber, Number(names.suffix) + 1)
        if (value.removed) {
          if (!next.retiredAccountIds.includes(accountId)) { next.retiredAccountIds.push(accountId); changed = true }
          if (findAccountEntry(next, accountId)) { next = dropAccountEntry(next, accountId); changed = true }
          continue
        }
        if (value.missing) {
          try {
            const session = await createSessionStore({ names, credentials, parseSession }).read()
            if (session) value = writeBindFlagAt(names, { ...session, accessToken: undefined, refreshToken: undefined, idToken: undefined, scopes: undefined, version: 2, bound: true, models: [] })
          } catch { value = { bound: true, corrupt: true } }
        }
        if (value.bound || value.corrupt || findAccountEntry(next, accountId)) {
          if (!findAccountEntry(next, accountId)) { next = upsertAccountEntry(next, accountId, { displayName: value.displayName }); changed = true }
          ensureController(accountId, {})
        }
      }
      if (changed) writeAccountIndex(next)
    }

    // 旧单账号 → 多账号：acct-1 的一切名字都没变，所以「迁移」只是把它
    // 登记进索引并认成默认账号。没有数据搬移，也就没有搬移失败的风险。
    function planLegacyMigration() {
      const legacyFlag = readBindFlagAt(FIRST_NAMES)
      const plan = planSingleAccountMigration({ flag: legacyFlag, session: null })
      if (!plan.needed) return null
      if (!findAccountEntry(accountIndex, FIRST_ACCOUNT_ID)) {
        writeAccountIndex(upsertAccountEntry(accountIndex, FIRST_ACCOUNT_ID, {}))
      }
      return plan
    }

    // ========================================================================
    // 单账号控制器
    // ========================================================================
    function createController(accountId, names, options) {
      const fresh = !!(options && options.fresh)
      const state = { ok: false, lastSyncAt: null, expiresAt: null, error: null, routeConfigured: false }
      let oauthInFlight = false
      let oauthLastError = null
      let defaultModelWarning = null
      let syncInFlight = null
      let tokenInjected = null
      let modelsCache = []
      const tokenRef = { value: null, expiresAt: 0, previous: null, previousAt: 0, previousExpiresAt: 0 }
      let proxy = null
      let proxyStarting = null
      let closed = false
      let removed = false
      let removing = false
      let refreshInFlight = null
      let nextAttemptAt = null
      let upstreamPaused = null
      const store = createSessionStore({ names, credentials, parseSession, isActive: () => !closed && !removed && !readBindFlagAt(names).removed,
        verifyLegacyRotation: async function ({ candidate, historical }) {
          const options = { clientId: historical.clientId, subject: historical.subject, issuer: historical.issuer }
          await verifyHistoricalIdToken(historical.idToken, options, { fetch: proxyFetch })
          await verifyIdToken(candidate.idToken, options, { fetch: proxyFetch })
          return true
        },
      })

      function logSuffix() { return '[dsh-chatgpt-sub:' + accountId + '] ' }
      function flag() { return readBindFlagAt(names) }
      function writeFlag(data) { return writeBindFlagAt(names, data) }

      // Persist the actual auto-written value separately from raw catalog data.
      // Never upgrade the catalog version just because a cached route worked.
      function rememberRouteContext(current, route, fetchedModels) {
        if (!route.ok) return false
        const latest = flag()
        if (!latest.bound || latest.boundAt !== current.boundAt) return false
        if (fetchedModels || latest.pendingContextWindows !== undefined || !isDeepStrictEqual(latest.appliedContextWindows, route.appliedContextWindows)) {
          try {
            writeFlag({ ...latest, appliedContextWindows: route.appliedContextWindows, pendingContextWindows: undefined,
              ...(fetchedModels ? { models: fetchedModels, modelCatalogVersion: MODEL_CATALOG_VERSION, extendedContext: EXTENDED_CONTEXT } : {}) })
          } catch (err) { return false }
        }
        if (fetchedModels) modelsCache = fetchedModels
        return true
      }

      function entry() { return findAccountEntry(accountIndex, accountId) }

      function routeName() {
        const at = accountIndex.accounts.findIndex(function (item) { return item.id === accountId })
        const record = entry()
        return routeDisplayName(accountId, record ? record.displayName : null, at >= 0 ? at + 1 : 1)
      }

      async function readSession() { return store.read() }
      async function saveSession(session) { return store.save(session) }
      async function deleteSession() { return store.delete() }

      function ensureProxy() {
        if (proxy) return Promise.resolve(proxy)
        if (proxyStarting) return proxyStarting
        proxyStarting = startResponsesProxy({
          fetch: proxyFetch,
          // 刷新瞬间旧令牌的在途请求仍然放行：只给 2 分钟宽限，之后必须用新令牌。
          // 代理只认这个账号自己的令牌，别的账号的令牌在这里一定 401。
          getAccessToken: function () {
            if (closed || removed || flag().removed) return []
            const now = Date.now()
            const accepted = tokenRef.value && tokenRef.expiresAt > now ? [tokenRef.value] : []
            if (tokenRef.previous && tokenRef.previousExpiresAt > now && now - tokenRef.previousAt < 2 * 60 * 1000) accepted.push(tokenRef.previous)
            return accepted
          },
          getBlockedStatus: function () {
            if (upstreamPaused?.status === 503 && Date.now() >= upstreamPaused.until) upstreamPaused = null
            return upstreamPaused?.status || null
          },
          onUpstreamStatus: function (status) {
            if (status === 429 || status === 503) {
              upstreamPaused = { status, until: status === 429 ? null : Date.now() + 30000 }
              state.ok = false
              state.error = { kind: 'upstream', code: status === 429 ? 'models.http' : 'token.refresh-http', params: { status }, message: status === 429 ? '这个账号暂时受到额度限制' : '这个账号的上游暂时繁忙' }
            }
          },
          log: function (message) { try { console.log(logSuffix() + message) } catch (err) {} },
        }).then(function (handle) {
          if (closed) { try { handle.close() } catch (err) {} return null }
          proxy = handle
          return handle
        }).catch(function (err) {
          state.error = { kind: 'proxy', code: 'proxy.start-failed', message: '本地 ChatGPT 通道没起来，请重启 DSH 再试' }
          return null
        }).finally(function () { proxyStarting = null })
        return proxyStarting
      }

      function routeValue(baseUrl, models, existingModels, previousModels, providerWindow, previousApplied, previousPending, applied, priorActual) {
        const incomingIds = new Set(models.map(model => model.id))
        function previousAutoFor(id) {
          return previousApplied === undefined && previousPending === undefined ? undefined
            : [previousApplied?.find(item => item.id === id)?.contextWindow,
               previousPending?.find(item => item.id === id)?.contextWindow].filter(validContextWindow)
        }
        // Until settings actually commit, old models removed by a new
        // catalog still exist in the host. Preserve their known auto marker
        // in the before-image of the journal.
        for (const configured of existingModels) {
          if (incomingIds.has(configured.id)) continue
          const previous = previousModels.find(item => item.id === configured.id)
          if (validContextWindow(configured.contextWindow) && managesContextWindow(configured, previous, previousAutoFor(configured.id))) {
            priorActual.push({ id: configured.id, contextWindow: configured.contextWindow })
          }
        }
        return {
          displayName: routeName(),
          api: 'openai-responses',
          baseURL: baseUrl,
          apiKeyEnv: names.tokenRef,
          models: models.map(function (model) {
            const configured = existingModels.find(function (item) { return item.id === model.id })
            const previous = previousModels.find(function (item) { return item.id === model.id })
            const priorAuto = previousAutoFor(model.id)
            const routed = routeModel(model, configured, previous, providerWindow, priorAuto)
            if (managesContextWindow(configured, previous, priorAuto)) {
              if (validContextWindow(configured?.contextWindow)) priorActual.push({ id: model.id, contextWindow: configured.contextWindow })
              if (validContextWindow(routed.contextWindow)) applied.push({ id: model.id, contextWindow: routed.contextWindow })
            }
            return routed
          }),
          defaultContextWindow: DEFAULT_CONTEXT_WINDOW,
          defaultMaxTokens: DEFAULT_MAX_TOKENS,
          defaultInput: ['text'],
          transport: 'sse',
        }
      }

      async function ensureRoute(flagValue, models) {
        const service = settings()
        if (!settingsServiceReady(service)) {
          return { ok: false, owned: false, code: 'route.dsh-not-ready', message: 'DSH 还没准备好，稍后会自动再试一次' }
        }
        if (!proxy) return { ok: false, owned: false, code: 'route.proxy', message: '本地 ChatGPT 通道没起来，请重启 DSH 再试' }
        try {
          const current = readSettingsSection(service, 'llm-pi-ai')
          const providers = current && typeof current === 'object' && current.providers && typeof current.providers === 'object' ? current.providers : {}
          const existing = providers[names.providerId]
          if (existing && existing.apiKeyEnv !== names.tokenRef) {
            return { ok: false, owned: false, code: 'route.occupied', message: MSG_ROUTE_CONFLICT }
          }
          const appliedContextWindows = []
          const priorActualContextWindows = []
          const value = { ...existing, ...routeValue(proxy.baseUrl, models, existing?.models || [], flagValue.models || [], existing?.defaultContextWindow, flagValue.appliedContextWindows, flagValue.pendingContextWindows, appliedContextWindows, priorActualContextWindows) }
          for (const key of ['defaultContextWindow', 'defaultMaxTokens', 'defaultInput', 'transport']) {
            if (existing?.[key] !== undefined && (key !== 'defaultContextWindow' || validContextWindow(existing[key]))) value[key] = existing[key]
          }
          // pi-ai 只在 provider 声明 supportsStrictMode 时，才会把 strict
          // 标志写进发往订阅线路的工具定义。没声明时标志被省略，可选参数的
          // 工具会被上游塞进多余的空字符串参数。默认声明支持；用户自己在
          // 设置里写过的值优先。compat 不是对象时当作没写过，不许让一次损坏
          // 的设置把整个路由写坏。
          const existingCompat = existing && existing.compat && typeof existing.compat === 'object' && !Array.isArray(existing.compat)
            ? existing.compat
            : {}
          value.compat = { supportsStrictMode: true, ...existingCompat }
          if (!existing || JSON.stringify(existing) !== JSON.stringify(value)) {
            // Write intent BEFORE mutating settings. A crash after mutation
            // but before committing catalog metadata must not turn a former
            // auto budget into a manual override. No intent is needed for a
            // genuinely new unbound route, which recovery already removes.
            if (flagValue.bound && !isDeepStrictEqual(priorActualContextWindows, appliedContextWindows)) {
              const latest = flag()
              if (!latest.bound || latest.boundAt !== flagValue.boundAt) {
                return { ok: false, owned: false, code: 'route.create-failed', message: '账号状态已变化，请重试' }
              }
              writeFlag({ ...latest, appliedContextWindows: priorActualContextWindows,
                pendingContextWindows: appliedContextWindows })
            }
            await service.mutate('llm-pi-ai', [{ op: 'set', path: ['providers', names.providerId], value: value }])
          }
          return { ok: true, owned: true, appliedContextWindows }
        } catch (err) {
          return { ok: false, owned: false, code: 'route.create-failed', message: 'ChatGPT 通道没建起来，稍后会自动再试一次' }
        }
      }

      async function removeOwnedRoute(flagValue) {
        // 未绑定时也要清掉残留路由：上次绑定可能在写 bind flag 前就崩了。
        if (flagValue && flagValue.bound === true && flagValue.routeOwned !== true) return
        const service = settings()
        if (!settingsServiceReady(service)) return
        const current = readSettingsSection(service, 'llm-pi-ai')
        const route = current && current.providers && current.providers[names.providerId]
        if (route && route.apiKeyEnv === names.tokenRef) {
          await service.mutate('llm-pi-ai', [{ op: 'unset', path: ['providers', names.providerId] }])
        }
      }

      async function injectToken(token, expiresAt) {
        if (!token || closed || removed) return false
        try {
          await credentials().set(names.tokenRef, token)
          tokenInjected = token
          if (tokenRef.value && tokenRef.value !== token) {
            tokenRef.previous = tokenRef.value
            tokenRef.previousAt = Date.now()
            tokenRef.previousExpiresAt = tokenRef.expiresAt
          }
          tokenRef.value = token
          tokenRef.expiresAt = expiresAt || 0
          return true
        } catch (err) {
          return false
        }
      }

      async function clearToken() {
        tokenRef.value = null
        tokenRef.previous = null
        tokenRef.previousAt = 0
        try {
          await credentials().unset(names.tokenRef)
          tokenInjected = null
          return true
        } catch (err) {
          tokenInjected = null
          return false
        }
      }

      async function configureDefaultModel(model) {
        const service = ctx.get('agentDefaultModel')
        if (!service || typeof service.currentSelection !== 'function' || typeof service.saveSelection !== 'function') {
          return { ok: false, previous: null, code: 'default-model.dsh-not-ready', message: 'DSH 还没准备好，暂时没法把默认模型切成 ChatGPT' }
        }
        const current = service.currentSelection()
        if (current && current.provider === names.providerId && current.model === model) return { ok: true, previous: null }
        await service.saveSelection({ provider: names.providerId, model: model, reasoningEffort: current?.reasoningEffort })
        return { ok: true, previous: current || null }
      }

      async function restoreDefaultModel(flagValue) {
        if (!flagValue || !flagValue.defaultModelManaged || !flagValue.previousDefaultModel) return
        const service = ctx.get('agentDefaultModel')
        if (!service || typeof service.currentSelection !== 'function' || typeof service.saveSelection !== 'function') return
        const current = service.currentSelection()
        if (current && current.provider === names.providerId) await service.saveSelection(flagValue.previousDefaultModel)
      }

      // 返回形状固定为 { models, failure }。
      // 以前这里把任何失败都吞成 null，插件页只能显示「没读到模型」，
      // 用户分不清是地区限制、超时、DNS 还是代理端口没起。
      async function fetchModels(accessToken) {
        let response
        try {
          response = await proxyFetch(API_ORIGIN + '/models', {
            headers: { authorization: 'Bearer ' + accessToken, accept: 'application/json' },
            redirect: 'error',
            signal: AbortSignal.timeout(20000),
          })
        } catch (err) {
          return { models: null, failure: classifyNetworkError(err) }
        }
        let body = null
        try { body = await response.json() } catch (err) { body = null }
        if (!response.ok) return { models: null, failure: classifyHttpFailure(response.status, body) }
        const models = parseModelList(body, { extendedContext: EXTENDED_CONTEXT })
        return { models: models.length > 0 ? models : null, failure: models.length > 0 ? null : { reason: 'empty', status: response.status } }
      }

      async function refreshSession() {
        if (refreshInFlight) return refreshInFlight
        refreshInFlight = performRefresh().finally(() => { refreshInFlight = null })
        return refreshInFlight
      }

      async function performRefresh() {
        let outcome = null
        try {
          await store.transact(async function (current) {
            const now = Date.now()
            if (!current) { outcome = { ok: false, code: 'no-session' }; return undefined }
            if (!needsRefresh(current, now)) { outcome = { ok: true, session: current, unchanged: true }; return undefined }
            if (!current.refreshToken) { outcome = { ok: false, code: 'no-refresh', terminal: true }; return undefined }
            const result = await refreshTokens({ clientId: current.clientId, refreshToken: current.refreshToken }, AbortSignal.timeout(20000), proxyFetch)
            if (!result.ok) {
              outcome = { ok: false, code: result.error || ('http-' + result.status), terminal: terminalRefreshError(result.error), failure: result.failure || null }
              return undefined
            }
            let account = null
            if (result.tokens.idToken) {
              try {
                await verifyIdToken(result.tokens.idToken, { clientId: current.clientId, subject: current.subject, issuer: current.issuer || 'https://auth.openai.com' }, { fetch: proxyFetch })
                account = accountFromIdToken(result.tokens.idToken)
              } catch (error) {
                outcome = { ok: false, code: 'identity-mismatch', failure: error.failure || null }
                return undefined
              }
            }
            const next = { ...current,
              accessToken: result.tokens.accessToken,
              refreshToken: result.tokens.refreshToken || current.refreshToken,
              idToken: result.tokens.idToken || current.idToken,
              expiresAt: now + result.tokens.expiresIn * 1000,
              earliestRefreshAt: result.tokens.earliestRefreshAt ?? current.earliestRefreshAt,
              scopes: result.tokens.scopes.length ? result.tokens.scopes : current.scopes,
              savedAt: new Date(now).toISOString(),
            }
            if (account) Object.assign(next, account)
            outcome = { ok: true, session: next }
            return next
          })
        } catch (error) {
          outcome = { ok: false, code: error.code || 'exception', terminal: false }
        }
        return outcome
      }

      async function syncOnce() {
        if (closed || removed) return
        const now = Date.now()
        const current = flag()
        if (current.corrupt) {
          state.ok = false
          state.error = { kind: 'storage', code: current.storageCode, message: '账号存储需要恢复，原数据已保留' }
          return
        }
        if (!current.bound) {
          await clearToken()
          try { await removeOwnedRoute(current) } catch (err) {}
          state.ok = false
          state.lastSyncAt = now
          state.expiresAt = null
          state.routeConfigured = false
          const unbound = { kind: 'unbound', code: 'state.unbound', message: '还没有绑定 ChatGPT 账号' }
          state.error = accountId === FIRST_ACCOUNT_ID && migrationNotice ? migrationNotice : unbound
          return
        }

        const safeDowngrade = requiresSafeDowngrade(current)
        if (safeDowngrade) await clearToken()
        let session
        try { session = await readSession() } catch (error) {
          state.ok = false
          state.lastSyncAt = now
          state.error = { kind: 'storage', code: error.code || 'storage.read', message: '登录存储需要恢复，原登录与通道已保留' }
          return
        }
        if (closed || removed) return
        if (!session) {
          await clearToken()
          try { await removeOwnedRoute(current) } catch (err) {}
          state.ok = false
          state.lastSyncAt = now
          state.expiresAt = null
          state.routeConfigured = false
          state.error = { kind: 'no-login', code: 'state.no-login', message: '找不到登录信息了，请重新绑定' }
          return
        }

        const refreshed = await refreshSession()
        if (closed || removed) return
        if (!refreshed.ok) {
          nextAttemptAt = now + 60000
          if (refreshed.terminal) {
            await clearToken()
            try { await removeOwnedRoute(current) } catch (err) {}
            writeFlag(Object.assign({}, current, { authStatus: 'needs_reauth', routeOwned: false }))
            state.ok = false
            state.lastSyncAt = now
            state.expiresAt = null
            state.routeConfigured = false
            state.error = { kind: 'auth', code: 'token.refresh-terminal', message: '登录已失效（可能已在 ChatGPT 里断开），请重新绑定' }
            return
          }
          // 非终止失败（多半是网络抖动）：旧 access token 只要还没过期就仍然可用。
          // 以前这里直接 return，宿主重启后的首轮同步一旦撞上抖动，凭据与代理里
          // 就一把令牌都没有，本可用的登录全线 401 到 10 分钟后的下一轮同步。
          // 注回旧令牌不改变失败状态的报告（界面仍显示续期失败、会重试），
          // 只是不让「续期没成」顺带把「还能用的登录」也掐掉。
          if (session.expiresAt > now) {
            try {
              if (!safeDowngrade) await injectToken(session.accessToken, session.expiresAt)
              await ensureProxy()
              const cached = cachedModelsForWindowMode(modelsCache.length ? modelsCache : current.models || [], current)
              if (cached.length) {
                const route = await ensureRoute(current, cached)
                state.routeConfigured = route.ok
                if (route.ok) {
                  const saved = rememberRouteContext(current, route)
                  if (safeDowngrade && saved) await injectToken(session.accessToken, session.expiresAt)
                }
              }
            } catch (err) {}
          } else {
            await clearToken()
            try { await removeOwnedRoute(current) } catch (err) {}
            state.routeConfigured = false
          }
          state.ok = false
          state.lastSyncAt = now
          state.expiresAt = session.planExpiresAt
          // 续期失败的网络原因（DNS / 拒绝 / 不可达 / 超时 / HTTP）带上具体错误码，
          // 界面才说得出到底是代理没起还是域名解析不了；认不出来才退回笼统的那一句。
          const refreshDetail = refreshFailure(refreshed.failure)
          state.error = {
            kind: 'auth',
            code: refreshed.code === 'identity-mismatch' ? 'oauth.identity-mismatch' : refreshDetail ? refreshDetail.code : 'token.refresh-failed',
            params: refreshDetail ? refreshDetail.params : null,
            message: '自动续期失败，稍后会自动再试一次',
          }
          return
        }

        const active = refreshed.session
        nextAttemptAt = null
        if (active.expiresAt <= Date.now()) { await clearToken(); return }
        if (!hasPlanUsage(active.scopes)) {
          state.ok = false
          state.lastSyncAt = now
          state.expiresAt = active.planExpiresAt
          state.error = { kind: 'plan', code: 'token.plan-usage-missing', message: '这次登录没有允许使用 ChatGPT 套餐额度，请在插件页重新绑定并允许' }
          return
        }

        if (!safeDowngrade && !(await injectToken(active.accessToken, active.expiresAt))) {
          state.ok = false
          state.lastSyncAt = now
          state.expiresAt = active.planExpiresAt
          state.error = { kind: 'credentials', code: 'credentials.sync-failed', message: '登录信息同步到 DSH 失败，请重试或重新绑定' }
          return
        }

        if (modelsCache.length === 0) modelsCache = Array.isArray(current.models) ? current.models : []
        let modelsFetchFailure = null
        let fetchedModels = null
        if (modelsCache.length === 0 || current.modelCatalogVersion !== MODEL_CATALOG_VERSION || current.extendedContext !== EXTENDED_CONTEXT) {
          const fetched = await fetchModels(active.accessToken)
          if (fetched.models) {
            const latest = flag()
            if (!latest.bound || latest.boundAt !== current.boundAt) return
            fetchedModels = fetched.models
          } else {
            modelsFetchFailure = fetched.failure
          }
        }
        const models = fetchedModels || cachedModelsForWindowMode(modelsCache, current)
        if (models.length === 0) {
          // 没读到模型就不能算同步成功：以前这里拿空数组照样写路由并置 ok，
          // 界面显示「已连接」，实际没有任何模型可用，用户无从知道卡在哪。
          // 按失败原因报对应的 models.* 错误码，这一轮不写路由，等下轮重试。
          const mapped = modelsFailure(modelsFetchFailure)
          state.ok = false
          state.lastSyncAt = now
          state.expiresAt = active.planExpiresAt
          state.routeConfigured = false
          state.error = {
            kind: 'models',
            code: mapped.code,
            params: mapped.params,
            message: '没读到这个账号可用的模型，请检查网络或代理设置后重试',
          }
          return
        }

        // 代理是路由的前置条件：首次同步可能早于 apply 末尾的 ensureProxy 落定，
        // 不在这里等一手就会把「代理还在起」误报成「通道没起来」。
        await ensureProxy()
        const route = await ensureRoute(current, models)
        if (!route.ok) {
          // A failed opt-out must not leave the old expanded route usable.
          // Only clear the injected token; the stored authorized session
          // remains intact and the next sync can recover.
          if (requiresSafeDowngrade(current)) await clearToken()
          state.ok = false
          state.lastSyncAt = now
          state.expiresAt = active.planExpiresAt
          state.routeConfigured = false
          state.error = { kind: 'route', code: route.code || 'route.unknown', message: route.message }
          return
        }

        if (!rememberRouteContext(current, route, fetchedModels)) {
          // The route may be usable but provenance was not saved; don't report
          // a successful catalog refresh or let the next sync assume ownership.
          state.ok = false
          state.lastSyncAt = now
          state.expiresAt = active.planExpiresAt
          state.routeConfigured = true
          state.error = { kind: 'storage', code: 'storage.write', message: '模型配置元数据保存失败，稍后重试' }
          return
        }

        if (safeDowngrade && !(await injectToken(active.accessToken, active.expiresAt))) {
          state.ok = false
          state.lastSyncAt = now
          state.expiresAt = active.planExpiresAt
          state.error = { kind: 'credentials', code: 'credentials.sync-failed', message: '登录信息同步到 DSH 失败，请重试或重新绑定' }
          return
        }
        state.ok = true
        state.lastSyncAt = now
        state.expiresAt = active.planExpiresAt
        state.routeConfigured = true
        state.error = upstreamPaused ? { kind: 'upstream', code: 'models.http', params: { status: upstreamPaused.status }, message: '这个账号的请求暂时暂停，请稍后重试' } : null
        if (upstreamPaused) state.ok = false

        // 可选的额度通道：只续期本机已有的 Codex 登录文件，不创建、不参与推理。
        // 信息栏用它查 /backend-api/wham/usage；文件不存在时模块直接返回。
        if (!quotaKeepInFlight) {
          quotaKeepInFlight = keepCodexQuota(CODEX_AUTH_FILE, {
            enabled: CODEX_QUOTA_KEEP_ENABLED,
            expectedSubject: active.subject || null,
            fetchImpl: proxyFetch,
            log: function (message) { try { console.warn('[dsh-chatgpt-sub] ' + message) } catch (err) {} },
          }).catch(function () { return null }).finally(function () { quotaKeepInFlight = null })
        }
      }

      function sync() {
        // 授权进行中时跳过这一轮：授权会保存新 session，文件模式下同步的
        // 续期写回若插进来，可能把刚保存的新 session 覆盖回旧的。
        // 跳过不丢状态——授权结束后 10 分钟内的下一轮同步会接上。
        if (oauthInFlight || removed || removing || closed) return Promise.resolve()
        if (syncInFlight) return syncInFlight
        syncInFlight = syncOnce().catch(function () {
          state.ok = false
          state.lastSyncAt = Date.now()
          state.error = { kind: 'exception', code: 'sync.exception', message: '同步时出了点问题，稍后会自动再试一次' }
        }).finally(function () { syncInFlight = null })
        return syncInFlight
      }

      function deferred() {
        let resolve = null
        const promise = new Promise(function (res) { resolve = res })
        return { promise: promise, resolve: resolve }
      }

      function startCallbackServer(expectedState, language) {
        return new Promise(function (resolve, reject) {
          const gate = deferred()
          let accepted = false
          const server = createServer(function (req, res) {
            let url = null
            try { url = new URL(req.url || '/', 'http://127.0.0.1') } catch (err) {
              respondOAuthPage(res, 400, 'oauth.invalidAddress', language)
              return
            }
            if (url.pathname !== CALLBACK_PATH) {
              respondOAuthPage(res, 404, 'oauth.notFound', language)
              return
            }
            if (url.searchParams.get('state') !== expectedState) {
              respondOAuthPage(res, 400, 'oauth.invalidState', language)
              return
            }
            if (accepted) {
              respondOAuthPage(res, 409, 'oauth.invalidState', language)
              return
            }
            accepted = true
            const parsed = parseCallbackParams({
              error: url.searchParams.get('error'),
              code: url.searchParams.get('code'),
              state: url.searchParams.get('state'),
              client_id: url.searchParams.get('client_id'),
              scope: url.searchParams.get('scope'),
            })
            if (parsed.error) {
              respondOAuthPage(res, 400, 'error.oauth.declined', language)
              gate.resolve({ error: parsed.error })
              return
            }
            if (!parsed.code) {
              respondOAuthPage(res, 400, 'oauth.missingCode', language)
              gate.resolve({ error: 'missing_code' })
              return
            }
            respondOAuthPage(res, 200, 'oauth.complete', language)
            gate.resolve({ code: parsed.code, clientId: parsed.clientId })
          })
          server.on('error', reject)
          server.listen(0, '127.0.0.1', function () {
            const address = server.address()
            const port = address && typeof address === 'object' ? address.port : 0
            resolve({
              server: server,
              redirectUri: 'http://127.0.0.1:' + port + CALLBACK_PATH,
              result: gate.promise,
              close: function () {
                try { server.close() } catch (err) {}
                try { server.closeAllConnections && server.closeAllConnections() } catch (err) {}
              },
            })
          })
        })
      }

      // 这个账号从没绑定成功过：撤掉索引条目与空文件，别在界面留一张空卡片。
      async function pruneFresh() {
        writeAccountIndex(dropAccountEntry(accountIndex, accountId))
        removeFileQuietly(names.bindFile)
        removeFileQuietly(names.sessionFile)
        try { await deleteSession() } catch (err) {}
        try { await clearToken() } catch (err) {}
        if (proxy) { try { proxy.close() } catch (err) {} proxy = null }
        controllers.delete(accountId)
      }

      async function runOAuthFlow(input) {
        let callbackTimer = null
        let bound = false
        let rollbackOAuth = null
        try {
          const callback = await Promise.race([
            input.listener.result,
            new Promise(function (resolve) {
              callbackTimer = setTimeout(function () { resolve({ timeout: true }) }, OAUTH_CALLBACK_TIMEOUT_MS)
            }),
          ])
          if (callbackTimer) { clearTimeout(callbackTimer); callbackTimer = null }
          if (!callback || callback.timeout) {
            oauthLastError = { kind: 'timeout', code: 'oauth.timeout', message: '等了 5 分钟没等到授权结果，已取消。请再点一次「绑定 ChatGPT 账号」' }
            return
          }
          if (callback.error) {
            oauthLastError = { kind: 'declined', code: 'oauth.declined', message: '授权在浏览器里被取消了。想继续用就再点一次绑定，并在页面上允许使用套餐额度' }
            return
          }

          const issuedClientId = callback.clientId || input.clientId
          if (!issuedClientId || issuedClientId === DYNAMIC_CLIENT_ID) {
            oauthLastError = { kind: 'registration', code: 'oauth.registration-incomplete', message: '授权回调里没有拿到本应用的注册信息，请重新绑定' }
            return
          }
          if (input.clientId !== DYNAMIC_CLIENT_ID && callback.clientId && callback.clientId !== input.clientId) {
            oauthLastError = { kind: 'registration', code: 'oauth.registration-mismatch', message: '这次授权返回的账号与之前保存的不一致，请重新绑定' }
            return
          }

          const exchanged = await exchangeAuthorizationCode({
            clientId: issuedClientId,
            code: callback.code,
            verifier: input.verifier,
            redirectUri: input.listener.redirectUri,
          }, undefined, proxyFetch)
          if (!exchanged.ok) {
            const mapped = exchangeFailure(exchanged.failure)
            oauthLastError = {
              kind: 'exchange',
              code: mapped.code,
              params: mapped.params,
              message: '授权完成了，但没取到登录信息。请检查网络或代理设置后重试',
            }
            return
          }
          if (!exchanged.tokens.idToken) {
            oauthLastError = { kind: 'id-token', code: 'oauth.id-token-invalid', message: '登录信息不完整（缺少身份令牌），请重新绑定' }
            return
          }

          let claims = null
          try {
            claims = await verifyIdToken(exchanged.tokens.idToken, { clientId: issuedClientId, nonce: input.nonce }, { fetch: proxyFetch })
          } catch (err) {
            const mapped = idTokenFailure(err && err.failure ? err.failure : null)
            oauthLastError = {
              kind: 'id-token',
              code: mapped.code,
              params: mapped.params,
              message: mapped.code === 'oauth.id-token-invalid'
                ? '登录信息校验失败，请检查系统时间后重试'
                : '校验登录信息时连不上 OpenAI，请检查网络或代理设置后重试',
            }
            return
          }

          if (!hasPlanUsage(exchanged.tokens.scopes)) {
            oauthLastError = { kind: 'plan', code: 'oauth.plan-usage-missing', message: '登录成功了，但没有允许本应用使用 ChatGPT 套餐额度。请重新绑定，并在授权页允许「使用套餐额度」' }
            return
          }

          const now = Date.now()
          const account = accountFromIdToken(exchanged.tokens.idToken)
          const subject = account.subject || claims.sub || null
          // 重新授权必须回到同一个注册记录：issuer 已由 verifyIdToken 校验，
          // 这里再确认 subject 与 issued client_id 都没变。任一不符就整体放弃，
          // 绝不把「另一个账号的令牌」写进这条记录。
          if (input.reauth) {
            const expectedClient = input.expectedClientId
            const expectedSubject = input.expectedSubject
            if (input.expectedIssuer && claims.iss !== input.expectedIssuer) {
              oauthLastError = { kind: 'identity', code: 'oauth.identity-mismatch', message: '这次授权身份不匹配，已保留原账号' }
              return
            }
            if (expectedClient && issuedClientId !== expectedClient) {
              oauthLastError = { kind: 'identity', code: 'oauth.identity-mismatch', message: '这次授权的账号和要重新授权的账号不是同一个，已放弃这次改动' }
              return
            }
            if (expectedSubject && subject && subject !== expectedSubject) {
              oauthLastError = { kind: 'identity', code: 'oauth.identity-mismatch', message: '这次授权的账号和要重新授权的账号不是同一个，已放弃这次改动' }
              return
            }
          }

          const session = {
            version: 1,
            clientId: issuedClientId,
            hostId: input.hostId,
            issuer: claims.iss,
            subject: subject,
            email: account.email,
            plan: account.plan,
            planExpiresAt: account.planExpiresAt,
            idToken: exchanged.tokens.idToken,
            accessToken: exchanged.tokens.accessToken,
            refreshToken: exchanged.tokens.refreshToken,
            expiresAt: now + exchanged.tokens.expiresIn * 1000,
            earliestRefreshAt: exchanged.tokens.earliestRefreshAt,
            scopes: exchanged.tokens.scopes,
            savedAt: new Date(now).toISOString(),
          }
          // 覆盖保存之前先留住旧 session：保存之后任何一步失败，都不能把用户
          // 原本可用的登录陪葬。重新绑定中途失败（网络抖动、宿主没就绪）时
          // 恢复旧 session，用户顶多是「这次没绑上」，而不是「旧的也没了」。
          const previousSession = input.recoverStorage ? input.existingSession : await readSession()
          const previousFlag = flag()
          const previousModelsCache = modelsCache
          const priorRoute = readSettingsSection(settings(), 'llm-pi-ai')?.providers?.[names.providerId]
          const priorSelection = ctx.get('agentDefaultModel')?.currentSelection?.()
          const previousIndex = accountIndex
          const restorePreviousToken = !requiresSafeDowngrade(previousFlag) && Boolean(tokenRef.value && tokenRef.expiresAt > Date.now())
          if (requiresSafeDowngrade(previousFlag)) await clearToken()
          rollbackOAuth = async function () {
            modelsCache = previousModelsCache
            if (previousSession) await store.replace(previousSession)
            else await deleteSession()
            await clearToken()
            const settingService = settings()
            if (settingsServiceReady(settingService)) await settingService.mutate('llm-pi-ai', [{ op: priorRoute ? 'set' : 'unset', path: ['providers', names.providerId], ...(priorRoute ? { value: priorRoute } : {}) }])
            if (priorSelection) await ctx.get('agentDefaultModel')?.saveSelection?.(priorSelection)
            if (previousFlag.ok) writeFlag(previousFlag)
            writeAccountIndex(previousIndex)
            if (restorePreviousToken && previousSession?.expiresAt > Date.now()) await injectToken(previousSession.accessToken, previousSession.expiresAt)
          }
          if (input.recoverStorage) await store.replace(session)
          else await saveSession(session)
          const abandonNewSession = async function () {
            if (previousSession) {
              try { await saveSession(previousSession) } catch (err) {}
            } else {
              await deleteSession()
            }
          }

          const fetched = await fetchModels(session.accessToken)
          const rawModels = fetched.models || modelsCache
          const models = fetched.models || cachedModelsForWindowMode(rawModels, previousFlag)
          if (!models || models.length === 0) {
            await abandonNewSession()
            const mapped = modelsFailure(fetched.failure)
            oauthLastError = {
              kind: 'models',
              code: mapped.code,
              params: mapped.params,
              message: '登录成功了，但没读到这个账号可用的模型。请检查网络或代理设置后重试',
            }
            return
          }
          const routeResult = await ensureRoute(previousFlag, models)
          if (!routeResult.ok) {
            await abandonNewSession()
            oauthLastError = { kind: 'route', code: routeResult.code || 'route.unknown', message: routeResult.message }
            return
          }

          // 默认模型只在「这是第一个账号」时改：再加一个账号不该悄悄改掉
          // 用户新建会话时的默认选择，那属于默认账号设置该干的事。
          let defaultModel = { ok: false, previous: null }
          if (input.manageDefaultModel) {
            const chosen = pickDefaultModel(models, input.previousModel)
            try {
              defaultModel = await configureDefaultModel(chosen)
              // 新路由刚写进设置，宿主的模型目录可能还没刷新；给一次短重试。
              if (!defaultModel.ok) {
                await new Promise(function (resolve) { setTimeout(resolve, 800) })
                defaultModel = await configureDefaultModel(chosen)
              }
            } catch (err) {
              defaultModel = { ok: false, previous: null }
            }
            defaultModelWarning = defaultModel.ok ? null : { kind: 'default-model', code: 'oauth.default-model-manual', message: '绑定成功，但没设为默认模型。请到「模型」设置里选一次 ChatGPT' }
          } else {
            defaultModelWarning = null
          }

          if (!(await injectToken(session.accessToken, session.expiresAt))) {
            await removeOwnedRoute({ routeOwned: true })
            await abandonNewSession()
            oauthLastError = { kind: 'credentials', code: 'oauth.credentials-failed', message: '绑定失败：登录信息没能交给 DSH。请重试' }
            return
          }

          writeFlag({
            bound: true,
            clientId: issuedClientId,
            hostId: input.hostId,
            issuer: claims.iss,
            subject: subject,
            email: session.email,
            plan: session.plan,
            models: rawModels,
            appliedContextWindows: routeResult.appliedContextWindows,
            modelCatalogVersion: fetched.models ? MODEL_CATALOG_VERSION : previousFlag.modelCatalogVersion,
            extendedContext: fetched.models ? EXTENDED_CONTEXT : previousFlag.extendedContext,
            defaultModel: pickDefaultModel(models, input.previousModel),
            displayName: previousFlag.displayName || entry()?.displayName || null,
            routeOwned: true,
            defaultModelManaged: defaultModel.previous ? true : previousFlag.defaultModelManaged === true,
            previousDefaultModel: defaultModel.previous || previousFlag.previousDefaultModel || null,
            credentialManaged: true,
          })
          writeAccountIndex(upsertAccountEntry(accountIndex, accountId, {}))
          modelsCache = rawModels
          rollbackOAuth = null
          bound = true
          state.ok = true
          state.lastSyncAt = Date.now()
          state.expiresAt = session.planExpiresAt
          state.routeConfigured = true
          state.error = defaultModelWarning
          oauthLastError = null
          if (accountId === FIRST_ACCOUNT_ID) migrationNotice = null
        } catch (err) {
          if (rollbackOAuth) { try { await rollbackOAuth(); rollbackOAuth = null } catch (rollbackError) { state.error = { kind: 'storage', code: 'storage.write', message: '登录保存失败，原记录备份已保留' } } }
          oauthLastError = { kind: 'exception', code: 'oauth.exception', message: '绑定时出了点问题，请重试' }
        } finally {
          if (!bound && rollbackOAuth) { try { await rollbackOAuth() } catch { state.error = { kind: 'storage', code: 'storage.write', message: '登录保存失败，原记录备份已保留' } } }
          oauthInFlight = false
          if (!bound && fresh && !flag().bound) {
            try { await pruneFresh() } catch (err) {}
          }
        }
      }

      async function startOAuthRpc(args) {
        if (goLoginUnsupported(args)) return { ok: false, error: { kind: 'unsupported', code: 'oauth.go-app-login', message: 'DSH Go 请到 App 的账号页登录 ChatGPT；本插件不会启动本机回调登录。已有账号仍可查看和切换。' } }
        if (closed || removed || removing) return { ok: false, error: { kind: 'account', code: 'account.unknown', message: '账号已移除' } }
        if (oauthInFlight) return { ok: false, oauthInFlight: true, error: { kind: 'in-flight', code: 'oauth.in-flight', message: '正在等你在浏览器里完成授权，请稍候' } }
        oauthInFlight = true
        upstreamPaused = null
        oauthLastError = null
        // 等在途的那轮同步先落定，免得它的续期写回与接下来保存新 session 交错。
        if (syncInFlight) { try { await syncInFlight } catch (err) {} }
        await ensureProxy()
        if (!proxy) {
          oauthInFlight = false
          return { ok: false, error: { kind: 'proxy', code: 'proxy.start-failed', message: '本地 ChatGPT 通道没起来，请重启 DSH 再试' } }
        }
        const currentFlag = flag()
        let existingSession = null
        let recoverStorage = false
        if (currentFlag.bound) {
          try { existingSession = await readSession() } catch (error) {
            if (['storage.corrupt', 'storage.conflict'].includes(error.code) && hasRecordApi()) {
              try { existingSession = parseSession(await credentials().readRecord(names.sessionKey)) } catch { }
              recoverStorage = !!existingSession
            }
            if (!recoverStorage) {
              oauthInFlight = false
              return { ok: false, error: { kind: 'storage', code: error.code || 'storage.read', message: '账号存储需要恢复，原数据已保留' } }
            }
          }
        }
        const registeredClientId = currentFlag.clientId || existingSession?.clientId
        const reauth = currentFlag.bound === true && !!registeredClientId
        const hostId = currentFlag.hostId || existingSession?.hostId || ensureHostId()
        const pkce = createPkcePair(randomBytes, createHash)
        const stateValue = newState(randomBytes)
        const nonce = randomBytes(24).toString('base64url')
        let listener = null
        try {
          listener = await startCallbackServer(stateValue, args && args.language)
        } catch (err) {
          oauthInFlight = false
          return { ok: false, error: { kind: 'port-busy', code: 'oauth.port-busy', params: { port: 0 }, message: '本机回调端口没起来，请重试' } }
        }
        const clientId = reauth ? registeredClientId : DYNAMIC_CLIENT_ID
        const authorizeUrl = buildAuthorizeUrl({
          clientId: clientId,
          hostId: hostId,
          redirectUri: listener.redirectUri,
          state: stateValue,
          nonce: nonce,
          codeChallenge: pkce.challenge,
          // agent_name_hint 只在首次动态注册时出现；用已颁发的 client_id
          // 重新授权时必须省略，否则等于又申请了一次新注册。
          agentNameHint: reauth ? null : APP_NAME_HINT,
          // 重新授权带上这条账号自己的身份线索，浏览器才会回到同一个账号；
          // 新账号则什么都不带，让用户自己挑。
          idTokenHint: reauth ? (existingSession && existingSession.idToken) || null : null,
          loginHint: reauth ? (existingSession && existingSession.email) || currentFlag.email || null : null,
        })
        openOAuthBrowser(ctx, authorizeUrl).catch(function () {})
        runOAuthFlow({
          listener: listener,
          verifier: pkce.verifier,
          nonce: nonce,
          clientId: clientId,
          hostId: hostId,
          reauth: reauth,
          existingSession,
          recoverStorage,
          expectedIssuer: reauth ? (currentFlag.issuer || existingSession?.issuer || 'https://auth.openai.com') : null,
          expectedClientId: reauth ? registeredClientId : null,
          expectedSubject: reauth ? (currentFlag.subject || (existingSession && existingSession.subject) || null) : null,
          manageDefaultModel: !reauth && accountIndex.accounts.length <= 1,
          previousModel: currentFlag.defaultModel || (currentFlag.models && currentFlag.models.length > 0 ? pickDefaultModel(currentFlag.models, null) : null),
        }).catch(function () {
          oauthLastError = { kind: 'exception', code: 'oauth.exception', message: '绑定时出了点问题，请重试' }
          oauthInFlight = false
        }).finally(function () {
          try { listener.close() } catch (err) {}
        })
        return { ok: true, authorizeUrl: authorizeUrl, oauthInFlight: true, accountId: accountId }
      }

      async function unbindRpc() {
        if (oauthInFlight) return { ok: false, error: { kind: 'in-flight', code: 'unbind.in-flight', message: '授权还在进行中，请先完成或等它超时' } }
        try {
          removing = true
          if (syncInFlight) { try { await syncInFlight } catch (error) {} }
          if (refreshInFlight) { try { await refreshInFlight } catch (error) {} }
          removed = true
          const currentFlag = flag()
          writeFlag({ ...currentFlag, bound: false, removed: true, displayName: entry()?.displayName || currentFlag.displayName })
          let session = null
          let revokeFailed = false
          try {
            if (hasRecordApi()) session = parseSession(await credentials().readRecord(names.sessionKey))
            if (!session) session = readSessionFileAt(names)
            if (!session) revokeFailed = true
          } catch (error) { revokeFailed = true }
          if (session && session.refreshToken && session.clientId) {
            const revoked = await revokeRefreshToken({ clientId: session.clientId, refreshToken: session.refreshToken }, AbortSignal.timeout(10000), proxyFetch)
            revokeFailed = !(revoked && revoked.ok === true)
          }
          await removeOwnedRoute(currentFlag)
          await restoreDefaultModel(currentFlag)
          await clearToken()
          await deleteSession()
          writeFlag({
            bound: false,
            removed: true,
            displayName: currentFlag.displayName || entry()?.displayName || null,
            issuer: currentFlag.issuer,
            clientId: currentFlag.clientId,
            hostId: currentFlag.hostId,
            subject: currentFlag.subject,
            email: currentFlag.email,
            plan: currentFlag.plan,
            routeOwned: false,
            credentialManaged: false,
          })
          state.ok = false
          state.lastSyncAt = Date.now()
          state.expiresAt = null
          state.routeConfigured = false
          // 远程撤销失败必须说清楚，不能让用户以为 OpenAI 侧已经断开。
          state.error = {
            kind: 'unbound',
            code: 'unbind.done',
            message: '已经解除绑定',
            warning: revokeFailed ? 'ui.revokeFailed' : null,
          }
          tokenInjected = null
          // 模型缓存属于刚解掉的这段绑定：不清掉的话，下一段绑定在拉模型
          // 失败时会拿上一个账号的模型列表兜底，张冠李戴。
          modelsCache = []
          writeAccountIndex(dropAccountEntry(accountIndex, accountId))
          if (accountId === FIRST_ACCOUNT_ID) migrationNotice = null
          if (proxy) { proxy.close(); proxy = null }
          controllers.delete(accountId)
          return { ok: true, bound: false, accountId: accountId, revokeFailed: revokeFailed, remoteStatus: revokeFailed ? 'unconfirmed' : 'revoked' }
        } catch (err) {
          return { ok: false, error: { kind: 'exception', code: 'unbind.exception', message: '解绑失败，请重试' } }
        }
      }

      async function setDefaultModelRpc(requestedModel, applyGlobal = true) {
        const models = modelsCache.length > 0 ? modelsCache : (flag().models || [])
        if (requestedModel && !models.some(model => model.id === requestedModel)) return { ok: false, error: { kind: 'models', code: 'models.empty', message: '这个模型不在账号目录中' } }
        const chosen = requestedModel || pickDefaultModel(models, flag().defaultModel)
        if (!chosen) return { ok: false, previous: null, error: { kind: 'default-model', code: 'oauth.default-model-manual', message: '绑定成功，但没设为默认模型。请到「模型」设置里选一次 ChatGPT' } }
        let applied = { ok: false, previous: null }
        try {
          applied = applyGlobal ? await configureDefaultModel(chosen) : { ok: true, previous: null }
        } catch (err) {
          applied = { ok: false, previous: null }
        }
        if (!applied.ok) return { ok: false, previous: null, error: applied }
        // 记下恢复点：解绑或切回别的默认账号时把它还原。
        try {
          const currentFlag = flag()
          if (currentFlag.bound) {
            writeFlag(Object.assign({}, currentFlag, {
              defaultModel: chosen,
              defaultModelManaged: Boolean(applied.previous) || currentFlag.defaultModelManaged,
              previousDefaultModel: currentFlag.previousDefaultModel || applied.previous || null,
            }))
          }
        } catch (err) {}
        return { ok: true, previous: applied.previous, model: chosen }
      }

      function renewState() {
        const error = oauthLastError || state.error
        if (!error) return 'ok'
        if (error.code === 'token.refresh-terminal') return 'terminal'
        if (error.kind === 'auth') return 'failed'
        if (error.kind === 'unbound' || error.kind === 'no-login') return 'pending'
        return 'pending'
      }

      function statusEntry() {
        const currentFlag = flag()
        const bound = currentFlag.bound === true
        const account = bound && (currentFlag.email || currentFlag.plan)
          ? { email: maskEmail(currentFlag.email), plan: planDisplayName(currentFlag.plan) }
          : null
        const persisted = Array.isArray(currentFlag.models) ? currentFlag.models.length : 0
        return {
          id: accountId,
          providerId: names.providerId,
          tokenRef: names.tokenRef,
          displayName: (entry() || {}).displayName || null,
          routeLabel: routeName(),
          primary: accountId === FIRST_ACCOUNT_ID,
          bound: bound,
          ok: state.ok,
          oauthInFlight: oauthInFlight,
          expiresAt: state.expiresAt,
          lastSyncAt: state.lastSyncAt,
          error: oauthLastError || state.error,
          routeConfigured: state.routeConfigured,
          account: account,
          models: (modelsCache.length > 0 ? modelsCache : currentFlag.models || []).map(model => ({ id: model.id, name: model.name || model.id })),
          defaultModel: currentFlag.defaultModel || pickDefaultModel(modelsCache.length ? modelsCache : currentFlag.models, null),
          selectedModel: currentFlag.defaultModel || pickDefaultModel(modelsCache.length ? modelsCache : currentFlag.models, null),
          modelCount: modelsCache.length > 0 ? modelsCache.length : persisted,
          paused: upstreamPaused ? { status: upstreamPaused.status, retryAt: upstreamPaused.until, reason: upstreamPaused.status === 429 ? 'quota' : 'unavailable' } : null,
          renew: { state: renewState(), inFlight: !!refreshInFlight, error: state.error, nextAttemptAt },
          isDefault: accountIndex.defaultAccountId === accountId,
          duplicateSubject: bound && currentFlag.subject ? Array.from(controllers.values()).some(function (other) {
            if (other.id === accountId) return false
            const f = other.flag()
            return f.bound && f.subject && f.subject === currentFlag.subject
          }) : false,
        }
      }

      function close() {
        closed = true
        if (proxy) { try { proxy.close() } catch (err) {} proxy = null }
      }

      return {
        id: accountId,
        names: names,
        sync: sync,
        statusEntry: statusEntry,
        startOAuth: startOAuthRpc,
        unbind: unbindRpc,
        setDefaultModel: setDefaultModelRpc,
        ensureProxy: ensureProxy,
        oauthInFlight: function () { return oauthInFlight },
        retry: async function () { upstreamPaused = null; nextAttemptAt = null; await sync(); return { ok: true, accountId } },
        models: function () { return modelsCache.length > 0 ? modelsCache : (flag().models || []) },
        flag: flag,
        close: close,
        renameEntry: function (displayName) {
          const current = flag()
          if (current.corrupt) throw storageError(current.storageCode)
          writeFlag({ ...current, displayName })
          writeAccountIndex(upsertAccountEntry(accountIndex, accountId, { displayName: displayName }))
        },
      }
    }

    // ========================================================================
    // 账号级 RPC
    // ========================================================================
    function resolveTarget(args) {
      const wanted = args && typeof args.accountId === 'string' && args.accountId.length > 0 ? args.accountId : null
      if (wanted) return controllers.get(wanted) || null
      const defaultId = accountIndex.defaultAccountId
      if (defaultId && controllers.has(defaultId)) return controllers.get(defaultId)
      return controllers.get(FIRST_ACCOUNT_ID) || controllers.values().next().value || null
    }

    async function startAccountOAuthRpc(args) {
      if (goLoginUnsupported(args)) return { ok: false, error: { kind: 'unsupported', code: 'oauth.go-app-login', message: 'DSH Go 请到 App 的账号页登录 ChatGPT；本插件不会启动本机回调登录。已有账号仍可查看和切换。' } }
      if (anyOAuthInFlight()) return { ok: false, oauthInFlight: true, error: { kind: 'in-flight', code: 'oauth.in-flight' } }
      // 明确要求「再加一个账号」：先分配一个空账号再走动态注册。
      if (args && args.newAccount === true) {
        if (anyOAuthInFlight()) {
          return { ok: false, oauthInFlight: true, error: { kind: 'in-flight', code: 'oauth.in-flight', message: '正在等你在浏览器里完成授权，请稍候' } }
        }
        if (indexReadOnly) return { ok: false, error: { kind: 'storage', code: 'storage.version' } }
        const accountId = newAccountId(accountIndex)
        const controller = ensureController(accountId, { fresh: true })
        // 添加账号时用户在弹窗里填的名字要一起落地：这一步只占位 id，
        // 展示名写进索引条目，授权成功后卡片与 provider.displayName 都用它。
        writeAccountIndex(upsertAccountEntry(accountIndex, accountId, { displayName: normalizeDisplayName(args && args.displayName) }))
        const started = await controller.startOAuth(args)
        if (!started || started.ok !== true) {
          // 授权没起来（代理没起、端口被占）：刚分配的空账号要撤掉。
          writeAccountIndex(dropAccountEntry(accountIndex, accountId))
          controllers.delete(accountId)
          controller.close()
        }
        return started
      }
      const target = resolveTarget(args)
      if (!target) {
        if (indexReadOnly || (args && args.accountId)) return { ok: false, error: { kind: 'account', code: 'account.unknown' } }
        // Reserve the identifier durably before any browser or callback can fail.
        const id = newAccountId(accountIndex)
        writeAccountIndex(upsertAccountEntry(accountIndex, id, {}))
        const controller = ensureController(id, { fresh: true })
        return controller.startOAuth(args)
      }
      return target.startOAuth(args)
    }

    async function unbindAccountRpc(args) {
      if (controllers.size > 1 && !(args && typeof args.accountId === 'string' && args.accountId.length > 0)) {
        return { ok: false, error: { kind: 'account', code: 'account.unknown', message: '请指定要解绑的账号' } }
      }
      const target = resolveTarget(args)
      if (!target) return { ok: false, error: { kind: 'account', code: 'account.unknown', message: '这个账号已经不在列表里了，刷新页面再试' } }
      return target.unbind()
    }

    async function setDefaultAccountRpc(args) {
      const wanted = args && typeof args.accountId === 'string' ? args.accountId : null
      if (!wanted) return { ok: false, error: { kind: 'account', code: 'account.unknown', message: '这个账号已经不在列表里了，刷新页面再试' } }
      const target = controllers.get(wanted)
      if (!target) return { ok: false, error: { kind: 'account', code: 'account.unknown', message: '这个账号已经不在列表里了，刷新页面再试' } }
      const next = setDefaultAccountEntry(accountIndex, wanted)
      if (!next) return { ok: false, error: { kind: 'account', code: 'account.unknown', message: '这个账号已经不在列表里了，刷新页面再试' } }
      const previousIndex = accountIndex
      writeAccountIndex(next)
      // 默认账号只决定新建会话的起点：把 DSH 的默认模型切到这条账号的 provider。
      // 已经选了别的 provider 的会话引用的是 provider id，不会被这里改写。
      const applied = await target.setDefaultModel()
      if (!applied.ok) {
        try { writeAccountIndex(previousIndex) } catch (err) {}
        return { ok: false, defaultAccountId: accountIndex.defaultAccountId, error: { kind: 'account', code: 'account.default-failed', message: '默认账号没切换成功，请重试' }, detail: applied.error || null }
      }
      return { ok: true, defaultAccountId: wanted }
    }

    async function renameAccountRpc(args) {
      const wanted = args && typeof args.accountId === 'string' ? args.accountId : null
      if (!wanted) return { ok: false, error: { kind: 'account', code: 'account.unknown', message: '这个账号已经不在列表里了，刷新页面再试' } }
      const target = controllers.get(wanted)
      if (!target) return { ok: false, error: { kind: 'account', code: 'account.unknown', message: '这个账号已经不在列表里了，刷新页面再试' } }
      const name = normalizeDisplayName(args && args.displayName)
      try {
        target.renameEntry(name)
      } catch (err) {
        return { ok: false, error: { kind: 'account', code: 'account.rename-failed', message: '新名称没保存成功，请重试' } }
      }
      // 展示名会写进 provider displayName，路由要按新名字重刷一遍。
      try { await target.sync() } catch (err) {}
      return { ok: true, accountId: wanted, displayName: name }
    }

    async function removeLegacyRoute() {
      const service = settings()
      if (!settingsServiceReady(service)) return
      try {
        const current = readSettingsSection(service, 'llm-pi-ai')
        const route = current && current.providers && current.providers[OLD_PROVIDER_ID]
        if (route && route.apiKeyEnv === OLD_TOKEN_REF) {
          await service.mutate('llm-pi-ai', [{ op: 'unset', path: ['providers', OLD_PROVIDER_ID] }])
        }
      } catch (err) {}
    }

    function migrateLegacy() {
      if (existsSync(BIND_FILE)) return
      if (!existsSync(OLD_BIND_FILE)) return
      let old = null
      try { old = JSON.parse(readFileSync(OLD_BIND_FILE, 'utf8')) } catch (err) { old = null }
      if (old && old.bound === true) {
        migrationNotice = { kind: 'migrated', code: 'state.migrated', message: '旧版 Codex 登录已停用。请点「绑定 ChatGPT 账号」，用官方 Sign in with ChatGPT 重新绑定一次' }
        try { writeBindFlagAt(FIRST_NAMES, { bound: false }) } catch (err) {}
      }
      try { unlinkSync(OLD_BIND_FILE) } catch (err) {}
      removeLegacyRoute().catch(function () {})
      const service = credentials()
      if (old && old.credentialManaged === true && service && typeof service.unset === 'function') {
        service.unset(OLD_TOKEN_REF).catch(function () {})
      }
    }

    const ROUTE_PREFIX = '/_dsh/dsh-chatgpt-sub'
    const ROUTES = {
      getUpdateState: async function () { return updateStatePayload() },
      // 检查更新只读：宿主托管时向宿主问兼容版本；自更新时只查版本、不下载。绝不在检查里替换文件。
      checkUpdate: async function () {
        const before = await updateStatePayload()
        if (before.updateSource === 'self' && selfUpdater) {
          if (before.hostAuto === true) {
            const route = await detectHostUpdateRoute()
            if (route && route.backend === 'host' && route.strategy === 'registry') {
              await runHostAutoUpdateCycle(route, { autoInstall: false })
            }
          } else if (before.hostManagedGit !== true) {
            const update = await selfUpdater.run({ mode: 'check', manual: true })
            if (update && typeof update.latest === 'string') {
              updateLatestCache.value = update.latest
              updateLatestCache.expiresAt = Date.now() + updateLatestTtlMs()
            }
          }
        }
        return updateStatePayload()
      },
      enterUpdatePage: async function () { updatePageVisited = true; return { deferredUntilRestart: true } },
      installUpdate: async function (args) {
        const before = await updateStatePayload()
        if (before.updateSource === 'self' && selfUpdater) {
          if (before.hostAuto === true) {
            // registry 安装的手动安装也只走宿主 updateBundle，保证 profile/lock 同步。
            const route = await detectHostUpdateRoute()
            if (route && route.backend === 'host' && route.strategy === 'registry') {
              await runHostAutoUpdateCycle(route, { autoInstall: true })
            }
          } else if (before.hostManagedGit !== true) {
            const force = !!(args && typeof args === 'object' && args.force === true)
            const update = await selfUpdater.run({ mode: 'install', manual: true, force: force })
            if (update && typeof update.latest === 'string') {
              updateLatestCache.value = update.latest
              updateLatestCache.expiresAt = Date.now() + updateLatestTtlMs()
            }
          }
        }
        return updateStatePayload()
      },
      runUpdateCheck: async function (args) { return ROUTES.checkUpdate(args) },
      // 更新方式（全自动 / 手动）：手动时自动流程只查不装；用户确认后才手动安装。
      setUpdateAuto: async function (args) {
        if (selfUpdater) selfUpdater.setAutoUpdate(!(args && args.enabled === false))
        return updateStatePayload()
      },
      // 更新来源（双通道）：self = 本插件自动更新（默认）；official = DSH 官方插件页手动更新。
      // 只有宿主确实能管当前安装时才接受 official；否则保持 self。
      setUpdateSource: async function (args) {
        if (selfUpdater) {
          const requested = args && args.source === 'official' ? 'official' : 'self'
          const allowed = requested === 'official' ? await detectHostManagedUpdate() : true
          const stored = selfUpdater.setUpdateSource(allowed ? requested : 'self')
          if (stored && stored.updateSource === 'self') {
            // 用户显式切回本插件自动：解除本次启动的页面暂停并立刻唤醒调度器。
            updatePageVisited = false
            if (wakeUpdateScheduler) wakeUpdateScheduler(1200)
          }
        }
        return updateStatePayload()
      },
      rollbackUpdate: async function () {
        const before = await updateStatePayload()
        const hostOwned = before.updateSource === 'official' || before.hostAuto === true || before.hostManagedGit === true
        const result = hostOwned
          ? { restored: false, reason: before.updateSource === 'official' ? 'official-managed' : 'host-managed' }
          : (selfUpdater ? selfUpdater.rollback() : { restored: false, reason: 'disabled' })
        return Object.assign({}, await updateStatePayload(), { rollback: result })
      },
      getCodexBridgeStatus: function () { return statusPayload() },
      startCodexOAuth: function (args) { return startAccountOAuthRpc(args) },
      unbindCodex: function (args) { return unbindAccountRpc(args) },
      addCodexAccount: function (args) { return startAccountOAuthRpc(Object.assign({}, args || {}, { newAccount: true })) },
      setAccountDefaultModel: async function (args) {
        const target = resolveTarget(args)
        if (!target || !args?.model) return { ok: false, error: { kind: 'account', code: 'account.unknown', message: '请指定账号与模型' } }
        const result = await target.setDefaultModel(args.model, accountIndex.defaultAccountId === target.id)
        return { ...result, accountId: target.id }
      },
      setDefaultAccount: function (args) { return setDefaultAccountRpc(args) },
      renameAccount: function (args) { return renameAccountRpc(args) },
      retryAccount: function (args) { const target = resolveTarget(args); return target ? target.retry() : { ok: false, error: { code: 'account.unknown' } } },
      getProxyState: function () { return proxyRuntime.getState({ refresh: true }) },
      setProxyConfig: function (args) { return proxyRuntime.setConfig(args) },
    }
    const MUTATING = {
      startCodexOAuth: true, unbindCodex: true, addCodexAccount: true, setDefaultAccount: true, setAccountDefaultModel: true, renameAccount: true, retryAccount: true,
      checkUpdate: true, enterUpdatePage: true, installUpdate: true, runUpdateCheck: true, setUpdateAuto: true, setUpdateSource: true, rollbackUpdate: true, setProxyConfig: true,
    }

    // 读取契约见 src/http-body.js：超限只 reject 不毁连接，413 才送得出去。
    const readBody = readRequestBody

    function respond(res, status, payload) {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(payload))
    }

    ctx.inject(['connection', 'webServer'], function (webCtx) {
      webCtx.effect(function () {
        try {
          const dispose = webCtx.webServer.register({
            kind: 'prefix',
            path: ROUTE_PREFIX,
            handler: async function (req, res) {
              try {
                // DSH 0.2.3 起 Connection 重构移除了 requestRejection：路由改由注册时的 auth 声明
                // 负责准入（默认 required，未认证请求在框架层被拦），插件这段手工检查在新宿主上
                // 已冗余。无守卫直调不存在的方法会抛 TypeError、被下方 catch 统一转成 500，
                // 设置页全部路由随之失效（与 dsh-bottom-info-bar Issue #313 同根因，它已在
                // v1.27.3 用同款守卫修复）。因此：宿主仍提供 requestRejection 时照旧调用；
                // 不存在时跳过手工检查，准入交给框架默认策略。
                const rejection = typeof webCtx.connection.requestRejection === 'function'
                  ? webCtx.connection.requestRejection(req)
                  : undefined
                if (rejection !== undefined) {
                  respond(res, rejection, { error: rejection === 401 ? 'authentication required' : 'request rejected' })
                  return
                }
                const url = new URL(req.url || '/', 'http://localhost')
                const path = url.pathname
                if (!path.startsWith(ROUTE_PREFIX + '/')) { respond(res, 404, { error: 'not found' }); return }
                const method = decodeURIComponent(path.slice(ROUTE_PREFIX.length + 1))
                if (!Object.hasOwn(ROUTES, method)) { respond(res, 404, { error: 'unknown method: ' + method }); return }
                if (Object.hasOwn(MUTATING, method) && req.method !== 'POST') { respond(res, 405, { error: 'mutating methods require POST' }); return }
                let args = null
                if (req.method === 'POST') {
                  const raw = await readBody(req, 64 * 1024)
                  if (raw.length > 0) { try { args = JSON.parse(raw) } catch (e) { respond(res, 400, { error: 'invalid JSON body' }); return } }
                }
                const result = await ROUTES[method](args)
                respond(res, 200, result)
              } catch (err) {
                const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 500
                // 413 时请求体还没读完：声明关连接，响应送达后由服务端收尾。
                if (status === 413) { try { res.setHeader('connection', 'close') } catch (headerErr) {} }
                respond(res, status, { error: status === 500 ? 'internal error' : String((err && err.message) || err) })
              }
            },
          })
          return function () { dispose() }
        } catch (err) {
          console.warn('[dsh-chatgpt-sub] webServer 路由注册失败', String((err && err.message) || err))
        }
      }, 'dsh-chatgpt-sub: Web routes')
    }, 'dsh-chatgpt-sub: Web routes')

    try {
      if (typeof ctx.effect === 'function') {
        ctx.effect(function () {
          return function () {
            for (const controller of controllers.values()) controller.close()
          }
        }, 'dsh-chatgpt-sub: local proxies')
      }
    } catch (err) {}

    migrateLegacy()
    reconcileAccounts().then(async function () {
      if (indexReadOnly) return
      // Each account starts independently; one proxy failure never redirects traffic.
      for (const controller of controllers.values()) controller.ensureProxy().catch(function () {})
      await syncAll()
    }).catch(function () {})
    // ---------- 定时同步（timer 服务双名兼容，Issue #122）----------
    // 与 dsh-bottom-info-bar #427 同一口径：可选注入同时等 'std:timer' 与
    // 'timer'，谁先就绪谁排程，syncScheduled 保证两代服务同时存在时也只排
    // 一份；都不存在时插件照常激活，只是没有定时同步（启动即同步不受影响）。
    let syncScheduled = false
    let syncDispose = null
    function scheduleSync(intervalFn) {
      if (syncScheduled || typeof intervalFn !== 'function') return false
      syncScheduled = true
      try {
        const dispose = intervalFn(syncAll, SYNC_INTERVAL_MS)
        if (typeof dispose === 'function') syncDispose = dispose
      } catch (err) { syncScheduled = false; return false }
      return true
    }
    let timerCallbackSeen = false
    function onTimerReady(timerCtx) {
      timerCallbackSeen = true
      const scheduledHere = scheduleSync(timerCtx && timerCtx.interval)
      if (!scheduledHere) return undefined
      return function () {
        if (syncDispose) { try { syncDispose() } catch (err) {} }
        syncDispose = null
        syncScheduled = false
      }
    }
    if (ctx && typeof ctx.inject === 'function') {
      for (const serviceName of ['std:timer', 'timer']) {
        try { ctx.inject([serviceName], onTimerReady) } catch (err) { /* 该名字在此宿主不可注入时等另一个 */ }
      }
      // 回调已触发但没带 interval 的宿主/测试替身：退回主 ctx 的 interval。
      // 回调还没触发时不碰 ctx.interval——未声明注入时读它可能抛 without inject。
      if (!syncScheduled && timerCallbackSeen) {
        try { scheduleSync(ctx.interval) } catch (err) { /* 无定时同步，插件照常运行 */ }
      }
    } else {
      try { scheduleSync(ctx && ctx.interval) } catch (err) { /* 同上 */ }
    }
  },
}

function respondOAuthPage(res, status, key, language) {
  const tag = typeof language === 'string' ? language.toLowerCase().replace(/_/g, '-') : 'en'
  const selected = /^zh-(hant|tw|hk|mo)(-|$)/.test(tag) ? 'zh-hant' : tag
  const id = Object.hasOwn(LOCALES, selected) ? selected : Object.hasOwn(LOCALES, selected.split('-')[0]) ? selected.split('-')[0] : 'en'
  const dictionary = LOCALES[id]
  const message = dictionary[key] || LOCALES.en[key] || dictionary['error.oauth.exception']
  const escapeHtml = function (value) {
    return String(value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }
  const html = '<!DOCTYPE html><html lang="' + escapeHtml(id) + '"><head><meta charset="utf-8"><title>ChatGPT</title></head>' +
    '<body style="font-family:system-ui,sans-serif;padding:3rem 2rem;text-align:center;background:#f7f7f8">' +
    '<h2 style="color:#0d0d0d">' + escapeHtml(message) + '</h2>' +
    '<p style="color:#555">' + escapeHtml(dictionary['oauth.hint']) + '</p></body></html>'
  res.statusCode = status
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(html)
}

export { respondOAuthPage }
