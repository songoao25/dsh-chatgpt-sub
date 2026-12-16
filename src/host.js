// dsh-chatgpt-sub — host half（静态 bundle 形态）
// 业务：Sign in with ChatGPT（官方 SIWC）授权 + 令牌看护 + chatgpt-siwc 路由注册。
// 独立插件：绑定/令牌/路由；dsh-bottom-info-bar 只读会话记录显示账号与额度状态。
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { isDeepStrictEqual } from 'node:util'
import { LOCALES } from './locales.js'
import { classifyRestart, createSelfUpdater } from './self-update.js'
import { describeInstallOwner } from './install-owner.js'
import { PACKAGE_DIR, PACKAGE_NAME, UPDATE_REGISTRY_URL, compareSemver, packageVersion } from './version.js'
import {
  API_ORIGIN, APP_NAME_HINT, CALLBACK_PATH, DYNAMIC_CLIENT_ID,
  accountFromIdToken, buildAuthorizeUrl, createPkcePair, exchangeAuthorizationCode,
  hasPlanUsage, maskEmail, newState, parseCallbackParams, parseModelList, sanitizeInputModalities,
  refreshTokens, revokeRefreshToken, verifyIdToken,
} from './siwc.js'
import { classifyHttpFailure, classifyNetworkError } from './network.js'
import { readRequestBody } from './http-body.js'
import { startResponsesProxy } from './proxy.js'
import { keepCodexQuota } from './codex-quota.js'
import { createOutboundProxy } from './outbound-proxy.js'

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

const PROVIDER_ID = 'chatgpt-siwc'
const PROVIDER_DISPLAY = 'ChatGPT'
const TOKEN_REF = 'CHATGPT_SIWC_TOKEN'
const SESSION_KEY = 'chatgpt-sub/session'
const OLD_TOKEN_REF = 'OPENAI_CODEX_API_KEY'
const OLD_PROVIDER_ID = 'openai-codex'

const OAUTH_CALLBACK_TIMEOUT_MS = Number(process.env.DSH_CHATGPT_OAUTH_TIMEOUT_MS) > 0
  ? Number(process.env.DSH_CHATGPT_OAUTH_TIMEOUT_MS)
  : 5 * 60 * 1000
// 旧绑定文件只缓存了模型 id 和名字，没有档位能力。版本号对不上时下轮
// 同步重新拉一次目录补齐，拉不到就沿用旧缓存、这一轮不升级。
// v3：目录开始记录 input_modalities，旧绑定要重拉一次补齐模态。
const MODEL_CATALOG_VERSION = 3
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

function readBindFlag() {
  let raw = null
  try { raw = readFileSync(BIND_FILE, 'utf8') } catch (err) { return { ok: false, bound: false } }
  try {
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, bound: false }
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
      email: typeof data.email === 'string' && data.email.length > 0 ? data.email : null,
      plan: typeof data.plan === 'string' && data.plan.length > 0 ? data.plan : null,
      modelCatalogVersion: data.modelCatalogVersion,
      models: Array.isArray(data.models) ? data.models.filter(function (m) { return m && typeof m.id === 'string' }) : [],
    }
  } catch (err) {
    return { ok: false, bound: false }
  }
}

function writeBindFlag(data) {
  const payload = Object.assign({ version: 2, bound: true, boundAt: new Date().toISOString() }, data || {})
  const tmp = BIND_FILE + '.tmp'
  mkdirSync(dirname(BIND_FILE), { recursive: true, mode: 0o700 })
  writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, BIND_FILE)
  chmodSync(BIND_FILE, 0o600)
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

function readSessionFile() {
  try { return parseSession({ kind: 'grant', payload: JSON.parse(readFileSync(SESSION_FILE, 'utf8')) }) } catch (err) { return null }
}

function writeSessionFile(session) {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
  const tmp = SESSION_FILE + '.tmp'
  writeFileSync(tmp, JSON.stringify(session, null, 2) + '\n', { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, SESSION_FILE)
  chmodSync(SESSION_FILE, 0o600)
}

function deleteSessionFile() {
  try { unlinkSync(SESSION_FILE) } catch (err) { if (!err || err.code !== 'ENOENT') throw err }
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

// 目录里的一个模型 → 写进路由配置的模型条目。
// input 与 reasoningEfforts 一样：用户手工改过的值保留，只有「没写过」或
// 「还是上一轮目录同步生成的值」才跟目录更新。
export function routeModel(model, configured, previous) {
  const entry = { ...configured, id: model.id }
  if (entry.name === undefined || entry.name === previous?.name) entry.name = model.name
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
    apiKeyEnv: TOKEN_REF,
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
  inject: ['credentials', 'settings', 'timer', 'shell'],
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
    const SELF_UPDATE_DELAY_MS = 8000
    let updatePageVisited = false
    let selfUpdater = null
    if (SELF_UPDATE_ENABLED) {
      // 版本归属：profile 的 spec 钉死了来源或精确版本时，自更新只报告不落地（见 install-owner.js）。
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
        autoInstallAllowed: function () { return !updatePageVisited },
        log: function (message) { try { console.warn('[dsh-chatgpt-sub] ' + message) } catch (err) {} },
      })
      selfUpdater.loadState()
      const scheduleSelfUpdate = function () {
        const timer = setTimeout(function () {
          if (updatePageVisited) return
          selfUpdater.run().catch(function () {})
        }, SELF_UPDATE_DELAY_MS)
        if (timer && typeof timer.unref === 'function') timer.unref()
        return function () { clearTimeout(timer) }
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
        autoUpdate: false, pendingVersion: null, updatedAt: null, lastError: null, lastCheckAt: null,
        runningVersion: current, diskVersion: current, updated: false, disabled: true, lastErrorKind: null,
        installOwner: null,
      }
    }

    async function updateStatePayload() {
      const latest = await latestVersion(proxyFetch)
      const current = packageVersion()
      const update = selfUpdateState()
      const delta = compareSemver(current, update.runningVersion)
      const restartKind = classifyRestart({
        diskVersion: current,
        runningVersion: update.runningVersion,
        holdVersion: update.holdVersion,
      })
      return Object.assign({}, update, {
        latest: latest,
        diskVersion: current,
        available: !!latest && compareSemver(latest, current) > 0,
        pendingRestart: delta !== 0,
        restartDirection: delta > 0 ? 'update' : (delta < 0 ? 'rollback' : null),
        restartKind: restartKind,
      })
    }

    mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
    chmodSync(DATA_DIR, 0o700)

    const state = { ok: false, lastSyncAt: null, expiresAt: null, error: null, routeConfigured: false }
    let oauthInFlight = false
    let oauthLastError = null
    let migrationNotice = null
    let defaultModelWarning = null
    let syncInFlight = null
    let tokenInjected = null
    let modelsCache = []
    const tokenRef = { value: null, previous: null, previousAt: 0 }
    let proxy = null
    let proxyStarting = null
    let quotaKeepInFlight = null

    const credentials = function () { return ctx.credentials || ctx.get('credentials') }
    const settings = function () { return ctx.settings || ctx.get('settings') }

    function hasRecordApi() {
      const service = credentials()
      return !!service && typeof service.readRecord === 'function' && typeof service.modifyRecord === 'function'
    }

    async function readSession() {
      const service = credentials()
      if (hasRecordApi()) {
        try { return parseSession(await service.readRecord(SESSION_KEY)) } catch (err) { return null }
      }
      return readSessionFile()
    }

    async function saveSession(session) {
      if (hasRecordApi()) {
        await credentials().modifyRecord(SESSION_KEY, function () { return sessionToRecord(session) })
      } else {
        writeSessionFile(session)
      }
    }

    async function deleteSession() {
      if (hasRecordApi()) {
        try { await credentials().deleteRecord(SESSION_KEY) } catch (err) {}
      }
      deleteSessionFile()
    }

    function ensureProxy() {
      if (proxy) return Promise.resolve(proxy)
      if (proxyStarting) return proxyStarting
      proxyStarting = startResponsesProxy({
        // 刷新瞬间旧令牌的在途请求仍然放行：只给 2 分钟宽限，之后必须用新令牌。
        getAccessToken: function () {
          const accepted = tokenRef.value ? [tokenRef.value] : []
          if (tokenRef.previous && Date.now() - tokenRef.previousAt < 2 * 60 * 1000) accepted.push(tokenRef.previous)
          return accepted
        },
        fetch: proxyFetch,
        log: function (message) { try { console.log('[dsh-chatgpt-sub] ' + message) } catch (err) {} },
      }).then(function (handle) {
        proxy = handle
        return handle
      }).catch(function (err) {
        state.error = { kind: 'proxy', code: 'proxy.start-failed', message: '本地 ChatGPT 通道没起来，请重启 DSH 再试' }
        return null
      }).finally(function () { proxyStarting = null })
      return proxyStarting
    }

    try {
      if (typeof ctx.effect === 'function') {
        ctx.effect(function () {
          return function () { if (proxy) { try { proxy.close() } catch (err) {} } }
        }, 'dsh-chatgpt-sub: local proxy')
        ctx.effect(function () {
          return function () { try { proxyRuntime.dispose() } catch (err) {} }
        }, 'dsh-chatgpt-sub: outbound proxy')
      }
    } catch (err) {}

    async function ensureRoute(flag, models) {
      const service = settings()
      if (!settingsServiceReady(service)) {
        return { ok: false, owned: false, code: 'route.dsh-not-ready', message: 'DSH 还没准备好，稍后会自动再试一次' }
      }
      if (!proxy) return { ok: false, owned: false, code: 'route.proxy', message: '本地 ChatGPT 通道没起来，请重启 DSH 再试' }
      try {
        const current = readSettingsSection(service, 'llm-pi-ai')
        const providers = current && typeof current === 'object' && current.providers && typeof current.providers === 'object' ? current.providers : {}
        const existing = providers[PROVIDER_ID]
        if (existing && existing.apiKeyEnv !== TOKEN_REF) {
          return { ok: false, owned: false, code: 'route.occupied', message: MSG_ROUTE_CONFLICT }
        }
        const value = routeValue(proxy.baseUrl, models, existing?.models || [], flag.models || [])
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
          await service.mutate('llm-pi-ai', [{ op: 'set', path: ['providers', PROVIDER_ID], value: value }])
        }
        return { ok: true, owned: true }
      } catch (err) {
        return { ok: false, owned: false, code: 'route.create-failed', message: 'ChatGPT 通道没建起来，稍后会自动再试一次' }
      }
    }

    async function removeOwnedRoute(flag) {
      // 未绑定时也要清掉残留路由：上次绑定可能在写 bind flag 前就崩了。
      if (flag && flag.bound === true && flag.routeOwned !== true) return
      const service = settings()
      if (!settingsServiceReady(service)) return
      const current = readSettingsSection(service, 'llm-pi-ai')
      const route = current && current.providers && current.providers[PROVIDER_ID]
      if (route && route.apiKeyEnv === TOKEN_REF) {
        await service.mutate('llm-pi-ai', [{ op: 'unset', path: ['providers', PROVIDER_ID] }])
      }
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

    async function injectToken(token) {
      if (!token) return false
      try {
        await credentials().set(TOKEN_REF, token)
        tokenInjected = token
        if (tokenRef.value && tokenRef.value !== token) {
          tokenRef.previous = tokenRef.value
          tokenRef.previousAt = Date.now()
        }
        tokenRef.value = token
        return true
      } catch (err) {
        return false
      }
    }

    async function clearToken() {
      tokenRef.value = null
      tokenRef.previous = null
      tokenRef.previousAt = 0
      if (!tokenInjected && readBindFlag().credentialManaged !== true) return true
      try {
        await credentials().unset(TOKEN_REF)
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
      if (!current || current.provider === PROVIDER_ID) return { ok: true, previous: null }
      await service.saveSelection({ provider: PROVIDER_ID, model: model, reasoningEffort: current.reasoningEffort })
      return { ok: true, previous: current }
    }

    async function restoreDefaultModel(flag) {
      if (!flag || !flag.defaultModelManaged || !flag.previousDefaultModel) return
      const service = ctx.get('agentDefaultModel')
      if (!service || typeof service.currentSelection !== 'function' || typeof service.saveSelection !== 'function') return
      const current = service.currentSelection()
      if (current && current.provider === PROVIDER_ID) await service.saveSelection(flag.previousDefaultModel)
    }

    // 返回形状固定为 { models, failure }。
    // 以前这里把任何失败都吞成 null，插件页只能显示「没读到模型」，
    // 用户分不清是地区限制、超时、DNS 还是代理端口没起。
    async function fetchModels(accessToken) {
      let response
      try {
        response = await proxyFetch(API_ORIGIN + '/models', {
          headers: { authorization: 'Bearer ' + accessToken, accept: 'application/json' },
          signal: AbortSignal.timeout(20000),
        })
      } catch (err) {
        return { models: null, failure: classifyNetworkError(err) }
      }
      let body = null
      try { body = await response.json() } catch (err) { body = null }
      if (!response.ok) return { models: null, failure: classifyHttpFailure(response.status, body) }
      const models = parseModelList(body)
      return { models: models.length > 0 ? models : null, failure: models.length > 0 ? null : { reason: 'empty', status: response.status } }
    }

    async function refreshSession() {
      const service = credentials()
      const now = Date.now()
      let outcome = null
      if (hasRecordApi()) {
        try {
          await service.modifyRecord(SESSION_KEY, async function (record) {
            const current = parseSession(record)
            if (!current) { outcome = { ok: false, code: 'no-session' }; return undefined }
            if (!needsRefresh(current, now)) { outcome = { ok: true, session: current, unchanged: true }; return undefined }
            if (!current.refreshToken) { outcome = { ok: false, code: 'no-refresh', terminal: true }; return undefined }
            const result = await refreshTokens({ clientId: current.clientId, refreshToken: current.refreshToken }, AbortSignal.timeout(20000), proxyFetch)
            if (!result.ok) {
              outcome = { ok: false, code: result.error || ('http-' + result.status), terminal: terminalRefreshError(result.error), failure: result.failure || null }
              return undefined
            }
            const next = Object.assign({}, current, {
              accessToken: result.tokens.accessToken,
              refreshToken: result.tokens.refreshToken || current.refreshToken,
              idToken: result.tokens.idToken || current.idToken,
              expiresAt: now + result.tokens.expiresIn * 1000,
              earliestRefreshAt: result.tokens.earliestRefreshAt,
              scopes: result.tokens.scopes.length > 0 ? result.tokens.scopes : current.scopes,
              savedAt: new Date(now).toISOString(),
            })
            if (result.tokens.idToken) {
              const account = accountFromIdToken(result.tokens.idToken)
              if (account.subject) next.subject = account.subject
              if (account.email) next.email = account.email
              if (account.plan) next.plan = account.plan
              if (account.planExpiresAt) next.planExpiresAt = account.planExpiresAt
            }
            outcome = { ok: true, session: next }
            return sessionToRecord(next)
          })
        } catch (err) {
          outcome = { ok: false, code: 'exception', terminal: false }
        }
        return outcome
      }

      const current = readSessionFile()
      if (!current) return { ok: false, code: 'no-session' }
      if (!needsRefresh(current, now)) return { ok: true, session: current, unchanged: true }
      if (!current.refreshToken) return { ok: false, code: 'no-refresh', terminal: true }
      const result = await refreshTokens({ clientId: current.clientId, refreshToken: current.refreshToken }, AbortSignal.timeout(20000), proxyFetch)
      if (!result.ok) return { ok: false, code: result.error || ('http-' + result.status), terminal: terminalRefreshError(result.error), failure: result.failure || null }
      const next = Object.assign({}, current, {
        accessToken: result.tokens.accessToken,
        refreshToken: result.tokens.refreshToken || current.refreshToken,
        idToken: result.tokens.idToken || current.idToken,
        expiresAt: now + result.tokens.expiresIn * 1000,
        earliestRefreshAt: result.tokens.earliestRefreshAt,
        scopes: result.tokens.scopes.length > 0 ? result.tokens.scopes : current.scopes,
        savedAt: new Date(now).toISOString(),
      })
      writeSessionFile(next)
      return { ok: true, session: next }
    }

    async function syncOnce() {
      const now = Date.now()
      const flag = readBindFlag()
      if (!flag.bound) {
        await clearToken()
        try { await removeOwnedRoute(flag) } catch (err) {}
        state.ok = false
        state.lastSyncAt = now
        state.expiresAt = null
        state.routeConfigured = false
        state.error = migrationNotice || { kind: 'unbound', code: 'state.unbound', message: '还没有绑定 ChatGPT 账号' }
        return
      }

      const session = await readSession()
      if (!session) {
        await clearToken()
        try { await removeOwnedRoute(flag) } catch (err) {}
        writeBindFlag(Object.assign({}, flag, { bound: false, routeOwned: false }))
        state.ok = false
        state.lastSyncAt = now
        state.expiresAt = null
        state.routeConfigured = false
        state.error = { kind: 'no-login', code: 'state.no-login', message: '找不到登录信息了，请重新绑定' }
        return
      }

      const refreshed = await refreshSession()
      if (!refreshed.ok) {
        if (refreshed.terminal) {
          await deleteSession()
          await clearToken()
          try { await removeOwnedRoute(flag) } catch (err) {}
          writeBindFlag(Object.assign({}, flag, { bound: false, routeOwned: false }))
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
          try { await injectToken(session.accessToken) } catch (err) {}
        }
        state.ok = false
        state.lastSyncAt = now
        state.expiresAt = session.planExpiresAt
        // 续期失败的网络原因（DNS / 拒绝 / 不可达 / 超时 / HTTP）带上具体错误码，
        // 界面才说得出到底是代理没起还是域名解析不了；认不出来才退回笼统的那一句。
        const refreshDetail = refreshFailure(refreshed.failure)
        state.error = {
          kind: 'auth',
          code: refreshDetail ? refreshDetail.code : 'token.refresh-failed',
          params: refreshDetail ? refreshDetail.params : null,
          message: '自动续期失败，稍后会自动再试一次',
        }
        return
      }

      const active = refreshed.session
      if (!hasPlanUsage(active.scopes)) {
        state.ok = false
        state.lastSyncAt = now
        state.expiresAt = active.planExpiresAt
        state.error = { kind: 'plan', code: 'token.plan-usage-missing', message: '这次登录没有允许使用 ChatGPT 套餐额度，请在插件页重新绑定并允许' }
        return
      }

      if (!(await injectToken(active.accessToken))) {
        state.ok = false
        state.lastSyncAt = now
        state.expiresAt = active.planExpiresAt
        state.error = { kind: 'credentials', code: 'credentials.sync-failed', message: '登录信息同步到 DSH 失败，请重试或重新绑定' }
        return
      }

      if (modelsCache.length === 0) modelsCache = Array.isArray(flag.models) ? flag.models : []
      let modelsFetchFailure = null
      let fetchedModels = null
      if (modelsCache.length === 0 || flag.modelCatalogVersion !== MODEL_CATALOG_VERSION) {
        const fetched = await fetchModels(active.accessToken)
        if (fetched.models) {
          const current = readBindFlag()
          if (!current.bound || current.boundAt !== flag.boundAt) return
          fetchedModels = fetched.models
        } else {
          modelsFetchFailure = fetched.failure
        }
      }
      const models = fetchedModels || modelsCache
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

      const route = await ensureRoute(flag, models)
      if (!route.ok) {
        state.ok = false
        state.lastSyncAt = now
        state.expiresAt = active.planExpiresAt
        state.routeConfigured = false
        state.error = { kind: 'route', code: route.code || 'route.unknown', message: route.message }
        return
      }

      if (fetchedModels) {
        const current = readBindFlag()
        if (!current.bound || current.boundAt !== flag.boundAt) return
        modelsCache = fetchedModels
        try { writeBindFlag({ ...current, models: fetchedModels, modelCatalogVersion: MODEL_CATALOG_VERSION }) } catch (err) {}
      }

      state.ok = true
      state.lastSyncAt = now
      state.expiresAt = active.planExpiresAt
      state.routeConfigured = true
      state.error = null

      // 可选的额度通道：只续期本机已有的 Codex 登录文件，不创建、不参与推理。
      // 信息栏用它查 /backend-api/wham/usage；文件不存在时模块直接返回。
      if (!quotaKeepInFlight) {
        quotaKeepInFlight = keepCodexQuota(CODEX_AUTH_FILE, {
          enabled: CODEX_QUOTA_KEEP_ENABLED,
          fetchImpl: proxyFetch,
          log: function (message) { try { console.warn('[dsh-chatgpt-sub] ' + message) } catch (err) {} },
        }).catch(function () { return null }).finally(function () { quotaKeepInFlight = null })
      }
    }

    function sync() {
      // 授权进行中时跳过这一轮：授权会保存新 session，文件模式下同步的
      // 续期写回若插进来，可能把刚保存的新 session 覆盖回旧的。
      // 跳过不丢状态——授权结束后 10 分钟内的下一轮同步会接上。
      if (oauthInFlight) return Promise.resolve()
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

    async function openOAuthBrowser(authorizeUrl) {
      const shell = (ctx && ctx.shell) || ctx.get('shell')
      if (!shell || typeof shell.run !== 'function') return false
      const platform = typeof process !== 'undefined' && process.platform ? process.platform : ''
      const openCmd = platform === 'darwin' ? 'open' : platform === 'win32' ? 'cmd /c start ""' : 'xdg-open'
      const safeUrl = String(authorizeUrl).replace(/["$\\]/g, '\\$&')
      const request = { command: openCmd + ' "' + safeUrl + '"' }
      try {
        const result = await shell.run(typeof shell.resolve === 'function' ? shell.resolve(request) : request)
        return !result || result.exitCode === 0 || result.exitCode === undefined
      } catch (err) {
        return false
      }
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

    async function runOAuthFlow(input) {
      let callbackTimer = null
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
        const session = {
          version: 1,
          clientId: issuedClientId,
          hostId: input.hostId,
          subject: account.subject || claims.sub,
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
        const previousSession = await readSession()
        await saveSession(session)
        const abandonNewSession = async function () {
          if (previousSession) {
            try { await saveSession(previousSession) } catch (err) {}
          } else {
            await deleteSession()
          }
        }

        const fetched = await fetchModels(session.accessToken)
        const models = fetched.models || modelsCache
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
        modelsCache = models

        const previousFlag = readBindFlag()
        const routeResult = await ensureRoute(previousFlag, models)
        if (!routeResult.ok) {
          await abandonNewSession()
          oauthLastError = { kind: 'route', code: routeResult.code || 'route.unknown', message: routeResult.message }
          return
        }

        const chosen = pickDefaultModel(models, input.previousModel)
        let defaultModel = { ok: false, previous: null }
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

        if (!(await injectToken(session.accessToken))) {
          await removeOwnedRoute({ routeOwned: true })
          await abandonNewSession()
          oauthLastError = { kind: 'credentials', code: 'oauth.credentials-failed', message: '绑定失败：登录信息没能交给 DSH。请重试' }
          return
        }

        writeBindFlag({
          bound: true,
          clientId: issuedClientId,
          hostId: input.hostId,
          email: session.email,
          plan: session.plan,
          models: models,
          modelCatalogVersion: fetched.models ? MODEL_CATALOG_VERSION : previousFlag.modelCatalogVersion,
          routeOwned: true,
          defaultModelManaged: Boolean(defaultModel.previous),
          previousDefaultModel: defaultModel.previous,
          credentialManaged: true,
        })
        state.ok = true
        state.lastSyncAt = Date.now()
        state.expiresAt = session.planExpiresAt
        state.routeConfigured = true
        state.error = defaultModelWarning
        oauthLastError = null
        migrationNotice = null
      } catch (err) {
        oauthLastError = { kind: 'exception', code: 'oauth.exception', message: '绑定时出了点问题，请重试' }
      } finally {
        oauthInFlight = false
      }
    }

    async function startOAuthRpc(args) {
      if (oauthInFlight) return { ok: false, oauthInFlight: true, error: { kind: 'in-flight', code: 'oauth.in-flight', message: '正在等你在浏览器里完成授权，请稍候' } }
      oauthInFlight = true
      oauthLastError = null
      // 等在途的那轮同步先落定，免得它的续期写回与接下来保存新 session 交错。
      if (syncInFlight) { try { await syncInFlight } catch (err) {} }
      await ensureProxy()
      if (!proxy) {
        oauthInFlight = false
        return { ok: false, error: { kind: 'proxy', code: 'proxy.start-failed', message: '本地 ChatGPT 通道没起来，请重启 DSH 再试' } }
      }
      const flag = readBindFlag()
      const hostId = flag.hostId || ensureHostId()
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
      const clientId = flag.clientId || DYNAMIC_CLIENT_ID
      const authorizeUrl = buildAuthorizeUrl({
        clientId: clientId,
        hostId: hostId,
        redirectUri: listener.redirectUri,
        state: stateValue,
        nonce: nonce,
        codeChallenge: pkce.challenge,
        agentNameHint: APP_NAME_HINT,
      })
      openOAuthBrowser(authorizeUrl).catch(function () {})
      runOAuthFlow({
        listener: listener,
        verifier: pkce.verifier,
        nonce: nonce,
        clientId: clientId,
        hostId: hostId,
        previousModel: flag.models && flag.models.length > 0 ? pickDefaultModel(flag.models, null) : null,
      }).catch(function () {
        oauthLastError = { kind: 'exception', code: 'oauth.exception', message: '绑定时出了点问题，请重试' }
        oauthInFlight = false
      }).finally(function () {
        try { listener.close() } catch (err) {}
      })
      return { ok: true, authorizeUrl: authorizeUrl, oauthInFlight: true }
    }

    async function unbindRpc() {
      if (oauthInFlight) return { ok: false, error: { kind: 'in-flight', code: 'unbind.in-flight', message: '授权还在进行中，请先完成或等它超时' } }
      try {
        const flag = readBindFlag()
        const session = await readSession()
        if (session && session.refreshToken && session.clientId) {
          await revokeRefreshToken({ clientId: session.clientId, refreshToken: session.refreshToken }, AbortSignal.timeout(10000), proxyFetch)
        }
        await removeOwnedRoute(flag)
        await restoreDefaultModel(flag)
        await clearToken()
        await deleteSession()
        writeBindFlag({
          bound: false,
          clientId: flag.clientId,
          hostId: flag.hostId,
          email: flag.email,
          plan: flag.plan,
          routeOwned: false,
          credentialManaged: false,
        })
        state.ok = false
        state.lastSyncAt = Date.now()
        state.expiresAt = null
        state.routeConfigured = false
        migrationNotice = null
        defaultModelWarning = null
        state.error = { kind: 'unbound', code: 'unbind.done', message: '已经解除绑定' }
        tokenInjected = null
        // 模型缓存属于刚解掉的这段绑定：不清掉的话，下一段绑定在拉模型
        // 失败时会拿上一个账号的模型列表兜底，张冠李戴。
        modelsCache = []
        return { ok: true, bound: false }
      } catch (err) {
        return { ok: false, error: { kind: 'exception', code: 'unbind.exception', message: '解绑失败，请重试' } }
      }
    }

    function getStatusRpc() {
      const flag = readBindFlag()
      const account = flag.bound && (flag.email || flag.plan)
        ? { email: maskEmail(flag.email), plan: planDisplayName(flag.plan) }
        : null
      return {
        ok: state.ok,
        bound: flag.bound,
        oauthInFlight: oauthInFlight,
        expiresAt: state.expiresAt,
        lastSyncAt: state.lastSyncAt,
        error: oauthLastError || state.error,
        routeConfigured: state.routeConfigured,
        account: account,
      }
    }

    function migrateLegacy() {
      if (existsSync(BIND_FILE)) return
      if (!existsSync(OLD_BIND_FILE)) return
      let old = null
      try { old = JSON.parse(readFileSync(OLD_BIND_FILE, 'utf8')) } catch (err) { old = null }
      if (old && old.bound === true) {
        migrationNotice = { kind: 'migrated', code: 'state.migrated', message: '旧版 Codex 登录已停用。请点「绑定 ChatGPT 账号」，用官方 Sign in with ChatGPT 重新绑定一次' }
        try { writeBindFlag({ bound: false }) } catch (err) {}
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
      checkUpdate: async function () {
        if (selfUpdater) {
          const update = await selfUpdater.run({ mode: 'check', manual: true })
          if (update && typeof update.latest === 'string') {
            updateLatestCache.value = update.latest
            updateLatestCache.expiresAt = Date.now() + updateLatestTtlMs()
          }
        }
        return updateStatePayload()
      },
      enterUpdatePage: async function () { updatePageVisited = true; return { deferredUntilRestart: true } },
      installUpdate: async function (args) {
        if (selfUpdater) {
          const force = !!(args && typeof args === 'object' && args.force === true)
          const update = await selfUpdater.run({ mode: 'install', manual: true, force: force })
          if (update && typeof update.latest === 'string') {
            updateLatestCache.value = update.latest
            updateLatestCache.expiresAt = Date.now() + updateLatestTtlMs()
          }
        }
        return updateStatePayload()
      },
      runUpdateCheck: async function (args) { return ROUTES.checkUpdate(args) },
      setUpdateAuto: async function (args) {
        if (selfUpdater) selfUpdater.setAutoUpdate(!(args && args.enabled === false))
        return updateStatePayload()
      },
      rollbackUpdate: async function () {
        const result = selfUpdater ? selfUpdater.rollback() : { restored: false, reason: 'disabled' }
        return Object.assign({}, await updateStatePayload(), { rollback: result })
      },
      getCodexBridgeStatus: function () { return getStatusRpc() },
      startCodexOAuth: function (args) { return startOAuthRpc(args) },
      unbindCodex: function () { return unbindRpc() },
      getProxyState: function () { return proxyRuntime.getState({ refresh: true }) },
      setProxyConfig: function (args) { return proxyRuntime.setConfig(args) },
    }
    const MUTATING = { startCodexOAuth: true, unbindCodex: true, checkUpdate: true, enterUpdatePage: true, installUpdate: true, runUpdateCheck: true, setUpdateAuto: true, rollbackUpdate: true, setProxyConfig: true }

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
                const status = (err && err.status) || 500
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

    migrateLegacy()
    ensureProxy().then(function () { return sync() })
    ctx.interval(sync, SYNC_INTERVAL_MS)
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
