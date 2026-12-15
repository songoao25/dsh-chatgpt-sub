// dsh-chatgpt-sub — 插件出站代理策略
//
// 目标：让本插件自己的每一个外部请求（OAuth / 续期 / 模型目录 / 更新检查与下载 /
// Codex 额度续期 / 本地规范化代理的上游）都经过用户在这里选择的路径：
//   direct  直连（绕过宿主与环境变量里的代理）
//   system  走系统代理（Windows WinINET / macOS scutil，读不到时回退环境变量）
//   custom  指定 HTTP 代理主机与端口
//
// 实现上不修改进程全局 dispatcher，也不改 process.env：每次 fetch 只带自己的
// per-request `dispatcher`。这样不会影响 DSH 的其他插件，也不会和全局网络代理插件打架。
// 设置保存在插件数据目录的 proxy.json；保存后下一次请求立即生效。
import { execFile } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const PROXY_MODES = ['direct', 'system', 'custom']
export const DEFAULT_PROXY_CONFIG = Object.freeze({ mode: 'system', host: '127.0.0.1', port: null })

const LOOPBACK_NO_PROXY = ['localhost', '127.0.0.1', '::1', '[::1]']
const SYSTEM_PROXY_TTL_MS = 30 * 1000
const WININET_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

// ------------------------------------------------------------------ 基础校验

function asObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
}

function unique(values) {
  return [...new Set(values.filter(function (value) { return typeof value === 'string' && value.length > 0 }))]
}

function normalizeHost(raw) {
  let host = typeof raw === 'string' ? raw.trim() : ''
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (host.length === 0 || host.length > 255) return null
  if (/[\s/@?#\\]/.test(host)) return null
  if (host.includes(':')) {
    // IPv6 字面量（支持 ::ffff:1.2.3.4 这种嵌入 IPv4 的写法）
    if (!/^[0-9a-fA-F:.]+$/.test(host)) return null
    if (!/^[0-9a-fA-F:]+$/.test(host) && !/^[0-9a-fA-F:]+(?:\.\d{1,3}){4}$/.test(host)) return null
    return host
  }
  if (!/^[A-Za-z0-9._-]+$/.test(host)) return null
  if (host.startsWith('.') || host.includes('..')) return null
  return host
}

function normalizePort(raw) {
  let port = null
  if (typeof raw === 'number' && Number.isInteger(raw)) port = raw
  else if (typeof raw === 'string' && /^\d{1,5}$/.test(raw.trim())) port = Number(raw.trim())
  if (port === null || port < 1 || port > 65535) return null
  return port
}

export function formatCustomProxyUrl(host, port) {
  const safeHost = normalizeHost(host)
  const safePort = normalizePort(port)
  if (safeHost === null || safePort === null) return null
  const authority = safeHost.includes(':') ? '[' + safeHost + ']' : safeHost
  return 'http://' + authority + ':' + safePort
}

/**
 * Validate one proxy preference. Host and port are only required in custom mode;
 * existing valid values are kept for the other modes.
 */
export function validateProxyConfigInput(input, previous) {
  const current = normalizeStoredConfig(previous)
  const record = asObject(input)
  if (record === null) return { ok: false, error: { code: 'proxy.invalid-mode', message: 'Invalid proxy settings' } }
  const mode = record.mode
  if (typeof mode !== 'string' || !PROXY_MODES.includes(mode)) {
    return { ok: false, error: { code: 'proxy.invalid-mode', message: 'Unknown proxy mode' } }
  }
  let host = current.host
  let port = current.port
  const hasHost = record.host !== undefined
  const hasPort = record.port !== undefined
  if (hasHost) {
    host = normalizeHost(record.host)
    if (host === null) return { ok: false, error: { code: 'proxy.invalid-host', message: 'Invalid proxy host' } }
  }
  if (hasPort && record.port !== '' && record.port !== null) {
    port = normalizePort(record.port)
    if (port === null) return { ok: false, error: { code: 'proxy.invalid-port', message: 'Invalid proxy port' } }
  } else if (hasPort) {
    port = null
  }
  if (mode === 'custom') {
    if (!hasHost || host === null) return { ok: false, error: { code: 'proxy.invalid-host', message: 'Missing proxy host' } }
    if (port === null) return { ok: false, error: { code: 'proxy.invalid-port', message: 'Missing proxy port' } }
  }
  return { ok: true, config: { mode: mode, host: host || '127.0.0.1', port: port } }
}

function normalizeStoredConfig(raw) {
  const record = asObject(raw)
  if (record === null) return { ...DEFAULT_PROXY_CONFIG }
  const mode = typeof record.mode === 'string' && PROXY_MODES.includes(record.mode) ? record.mode : 'system'
  const host = normalizeHost(record.host) || '127.0.0.1'
  const port = normalizePort(record.port)
  if (mode === 'custom' && port === null) {
    return { mode: 'system', host: host, port: null }
  }
  return { mode: mode, host: host, port: port }
}

export function readProxyConfig(file) {
  if (typeof file !== 'string' || file.length === 0) return { ...DEFAULT_PROXY_CONFIG }
  try { return normalizeStoredConfig(JSON.parse(readFileSync(file, 'utf8'))) } catch (err) { return { ...DEFAULT_PROXY_CONFIG } }
}

function writeProxyConfig(file, config) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const payload = JSON.stringify({ version: 1, mode: config.mode, host: config.host, port: config.port, updatedAt: new Date().toISOString() }, null, 2) + '\n'
  const temp = file + '.tmp'
  writeFileSync(temp, payload, { mode: 0o600 })
  try { chmodSync(temp, 0o600) } catch (err) {}
  renameSync(temp, file)
  try { chmodSync(file, 0o600) } catch (err) {}
}

// ------------------------------------------------------------------ URL 工具

function maskCredentials(url) {
  const auth = url.username === ''
    ? ''
    : url.username + (url.password === '' ? '' : ':' + url.password) + '@'
  return url.protocol + '//' + auth + url.host
}

export function sanitizeProxyUrl(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.hostname === '') return null
    return url.protocol + '//' + url.host
  } catch (err) { return null }
}

export function normalizeProxyUrl(value) {
  let text = typeof value === 'string' ? value.trim() : ''
  if (text.length === 0) return null
  // 不带 scheme 的 host:port 按 HTTP 代理处理；带其它 scheme 的交给 URL 校验后拒绝。
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^:]+:\d+(?:[/?#]|$)/.test(text)) return null
    text = 'http://' + text
  }
  let url
  try { url = new URL(text) } catch (err) { return null }
  url.hash = ''
  url.search = ''
  url.pathname = '/'
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.hostname === '') return null
  if (url.username !== '' || url.password !== '') {
    try { decodeURIComponent(url.username); decodeURIComponent(url.password) } catch (err) { return null }
  }
  return maskCredentials(url)
}

// ------------------------------------------------------------------ 旁路匹配

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
const LOOPBACK_IPV4 = new RegExp('^127\\.' + OCTET + '\\.' + OCTET + '\\.' + OCTET + '$')

function ipv4Value(address) {
  const parts = String(address).split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const octet = Number(part)
    if (octet > 255) return null
    value = value * 256 + octet
  }
  return value >>> 0
}

function ipv6Value(address) {
  let text = String(address).trim().toLowerCase()
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1)
  const zone = text.indexOf('%')
  if (zone !== -1) text = text.slice(0, zone)
  if (text === '' || !text.includes(':')) return null
  const embedded = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text)
  if (embedded !== null) {
    const octets = embedded[2].split('.').map(Number)
    if (octets.some(function (octet) { return octet > 255 })) return null
    const high = ((octets[0] << 8) | octets[1]).toString(16)
    const low = ((octets[2] << 8) | octets[3]).toString(16)
    text = embedded[1] + high + ':' + low
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parse = function (part) { return part === '' ? [] : part.split(':') }
  const head = parse(halves[0])
  const tail = halves.length === 2 ? parse(halves[1]) : []
  let groups
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length
    if (missing < 1) return null
    groups = [...head, ...Array(missing).fill('0'), ...tail]
  } else {
    groups = head
  }
  if (groups.length !== 8) return null
  let value = 0n
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null
    value = (value << 16n) | BigInt(Number.parseInt(group, 16))
  }
  return value
}

function inCidr(host, cidr) {
  const parts = cidr.split('/')
  const network = parts[0]
  const width = Number(parts[1] ?? (network.includes(':') ? '128' : '32'))
  if (network.includes(':')) {
    const target = ipv6Value(host)
    const base = ipv6Value(network)
    if (target === null || base === null || !Number.isInteger(width) || width < 0 || width > 128) return false
    if (width === 0) return true
    const shift = BigInt(128 - width)
    return (target >> shift) === (base >> shift)
  }
  const target = ipv4Value(host)
  const base = ipv4Value(network)
  if (target === null || base === null || !Number.isInteger(width) || width < 0 || width > 32) return false
  if (width === 0) return true
  const mask = width === 32 ? 0xffffffff : (0xffffffff << (32 - width)) >>> 0
  return (target & mask) === (base & mask)
}

function splitHostPort(entry) {
  if (entry.startsWith('[')) {
    const close = entry.indexOf(']')
    if (close !== -1) {
      const rest = entry.slice(close + 1)
      const host = entry.slice(1, close)
      return rest.startsWith(':') ? { host: host, port: rest.slice(1) } : { host: host }
    }
  }
  const colon = entry.indexOf(':')
  if (colon !== -1 && entry.indexOf(':', colon + 1) === -1) return { host: entry.slice(0, colon), port: entry.slice(colon + 1) }
  const last = entry.lastIndexOf(':')
  if (last > colon) {
    const host = entry.slice(0, last)
    const port = entry.slice(last + 1)
    if (/^\d{1,5}$/.test(port) && ipv6Value(host) !== null) return { host: host, port: port }
  }
  return { host: entry }
}

function globMatch(host, pattern) {
  const source = '^' + pattern.split('*').map(function (part) { return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }).join('.*') + '$'
  try { return new RegExp(source, 'i').test(host) } catch (err) { return false }
}

export function bypassesProxy(noProxy, url) {
  const parsed = url instanceof URL ? url : new URL(String(url))
  const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  const secure = parsed.protocol === 'https:' || parsed.protocol === 'wss:'
  const port = parsed.port !== '' ? parsed.port : (secure ? '443' : '80')
  for (const raw of String(noProxy ?? '').split(/[,;\s]+/)) {
    const entry = raw.trim().toLowerCase()
    if (entry === '') continue
    if (entry === '*') return true
    if (entry === '<local>') {
      if (!host.includes('.') && !host.includes(':')) return true
      continue
    }
    const parts = splitHostPort(entry)
    if (parts.port !== undefined && parts.port !== port) continue
    if (parts.host.includes('/')) {
      if (inCidr(host, parts.host)) return true
      continue
    }
    if (parts.host.includes('*')) {
      if (globMatch(host, parts.host)) return true
      continue
    }
    const candidate = parts.host.replace(/^\*?\./, '').replace(/\.$/, '')
    if (candidate === '') continue
    if (host === candidate || host.endsWith('.' + candidate)) return true
    if (candidate.includes(':')) {
      const wanted = ipv6Value(candidate)
      if (wanted !== null && ipv6Value(host) === wanted) return true
    }
  }
  return false
}

function withLoopback(noProxy) {
  const entries = String(noProxy ?? '').split(/[,;\s]+/).map(function (entry) { return entry.trim() }).filter(function (entry) { return entry !== '' })
  if (entries.includes('*')) return '*'
  const present = new Set(entries.map(function (entry) { return entry.toLowerCase() }))
  return [...entries, ...LOOPBACK_NO_PROXY.filter(function (entry) { return !present.has(entry) })].join(',')
}

function isLoopbackHost(hostname) {
  const host = String(hostname).replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '::1' || host === '::' || host === '0.0.0.0') return true
  const mapped = host.startsWith('::ffff:') ? host.slice(7) : host
  return LOOPBACK_IPV4.test(mapped)
}

// ------------------------------------------------------------------ 系统代理检测

export function parseRegQuery(stdout) {
  const values = new Map()
  for (const line of String(stdout).split(/\r?\n/)) {
    const match = /^\s{2,}(\S.*?)\s{4}(REG_[A-Z_]+)(?:\s{4}(.*))?$/.exec(line)
    if (match === null) continue
    values.set(match[1].trim(), (match[3] ?? '').trim())
  }
  return values
}

export function parseProxyServer(raw) {
  const result = { http: null, https: null, socks: false }
  const text = String(raw ?? '').trim()
  if (text === '') return result
  for (const part of text.split(';').map(function (item) { return item.trim() }).filter(Boolean)) {
    const equals = part.indexOf('=')
    if (equals === -1) {
      const url = normalizeProxyUrl(part)
      if (url !== null) {
        if (result.http === null) result.http = url
        if (result.https === null) result.https = url
      }
      continue
    }
    const scheme = part.slice(0, equals).trim().toLowerCase()
    const value = part.slice(equals + 1).trim()
    if (scheme === 'socks' || scheme === 'socks4' || scheme === 'socks5' || scheme === 'socks5h') {
      result.socks = true
      continue
    }
    const url = normalizeProxyUrl(value)
    if (url === null) continue
    if (scheme === 'http') result.http = url
    else if (scheme === 'https') result.https = url
  }
  return result
}

function regDword(values, name) {
  const raw = values.get(name)
  if (typeof raw !== 'string') return false
  return raw === '0x1' || raw === '1'
}

function detectWindowsProxy(execFileImpl) {
  return new Promise(function (resolve, reject) {
    execFileImpl('reg.exe', ['query', WININET_KEY], { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 }, function (error, stdout) {
      if (error !== null) { reject(error); return }
      const values = parseRegQuery(String(stdout))
      const enabled = regDword(values, 'ProxyEnable')
      const parsed = parseProxyServer(values.get('ProxyServer') || '')
      const pacUrl = normalizeProxyUrl(values.get('AutoConfigURL') || '')
      const autoDetect = regDword(values, 'AutoDetect')
      const warnings = []
      if (enabled && parsed.socks && parsed.http === null && parsed.https === null) warnings.push('socks-unsupported')
      if (pacUrl !== null && parsed.http === null && parsed.https === null) warnings.push('pac-unsupported')
      if (autoDetect && !enabled && pacUrl === null) warnings.push('wpad-unsupported')
      const http = enabled ? parsed.http : null
      const https = enabled ? parsed.https : null
      resolve({
        platform: 'win32',
        supported: true,
        enabled: !!(enabled && (http !== null || https !== null || parsed.socks)),
        http: http,
        https: https,
        bypass: enabled ? String(values.get('ProxyOverride') || '') : '',
        pacUrl: pacUrl,
        autoDetect: autoDetect,
        warnings: unique(warnings),
      })
    })
  })
}

export function parseMacProxy(text) {
  const fields = new Map()
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^\s*([A-Za-z]+)\s*:\s*(.*)$/.exec(line)
    if (match !== null) fields.set(match[1], match[2].trim())
  }
  const address = function (scheme) {
    const host = fields.get(scheme + 'Proxy') ?? ''
    const port = fields.get(scheme + 'Port') ?? ''
    if (host === '' || port === '') return null
    const authority = host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host
    return normalizeProxyUrl('http://' + authority + ':' + port)
  }
  const enabledAddress = function (scheme) {
    return fields.get(scheme + 'Enable') === '1' ? address(scheme) : null
  }
  const arrayBody = /ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/.exec(String(text))?.[1] ?? ''
  const bypassEntries = arrayBody.split(/\r?\n/)
    .map(function (line) { return /^\s*\d+\s*:\s*(.+?)\s*$/.exec(line)?.[1] })
    .filter(function (entry) { return typeof entry === 'string' && entry !== '' })
  if (fields.get('ExcludeSimpleHostnames') === '1') bypassEntries.push('<local>')
  const http = enabledAddress('HTTP')
  const https = enabledAddress('HTTPS')
  const pacUrl = fields.get('ProxyAutoConfigEnable') === '1' ? normalizeProxyUrl(fields.get('ProxyAutoConfigURLString') ?? '') : null
  const autoDetect = fields.get('ProxyAutoDiscoveryEnable') === '1'
  const warnings = []
  if (pacUrl !== null && http === null && https === null) warnings.push('pac-unsupported')
  if (autoDetect && http === null && https === null && pacUrl === null) warnings.push('wpad-unsupported')
  return {
    platform: 'darwin',
    supported: true,
    enabled: http !== null || https !== null || pacUrl !== null,
    http: http,
    https: https,
    bypass: bypassEntries.join(';'),
    pacUrl: pacUrl,
    autoDetect: autoDetect,
    warnings: unique(warnings),
  }
}

function detectMacProxy(execFileImpl) {
  return new Promise(function (resolve, reject) {
    execFileImpl('scutil', ['--proxy'], { timeout: 5000 }, function (error, stdout) {
      if (error !== null) { reject(error); return }
      resolve(parseMacProxy(String(stdout)))
    })
  })
}

export async function detectSystemProxy(options) {
  const opts = asObject(options) || {}
  const platform = opts.platform || process.platform
  const execFileImpl = typeof opts.execFile === 'function' ? opts.execFile : execFile
  const empty = {
    platform: platform,
    supported: platform === 'win32' || platform === 'darwin',
    enabled: false,
    failed: false,
    http: null,
    https: null,
    bypass: '',
    pacUrl: null,
    autoDetect: false,
    warnings: [],
  }
  try {
    if (platform === 'win32') return await detectWindowsProxy(execFileImpl)
    if (platform === 'darwin') return await detectMacProxy(execFileImpl)
    return empty
  } catch (err) {
    return { ...empty, enabled: false, failed: true, warnings: ['detect-failed'] }
  }
}

function readProxyEnv(env) {
  const source = asObject(env) || {}
  const warnings = []
  const pick = function (lower) {
    for (const name of [lower, lower.toUpperCase()]) {
      const value = source[name]
      if (typeof value === 'string' && value.trim() !== '') return { value: value.trim(), name: name }
    }
    return null
  }
  const accept = function (candidate) {
    if (candidate === null) return null
    const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(candidate.value)
    const scheme = schemeMatch === null ? null : schemeMatch[1].toLowerCase()
    if (scheme !== null && scheme !== 'http' && scheme !== 'https') {
      if (scheme.startsWith('socks')) warnings.push('socks-unsupported')
      else warnings.push('env-invalid')
      return null
    }
    const normalized = normalizeProxyUrl(candidate.value)
    if (normalized === null) { warnings.push('env-invalid'); return null }
    return normalized
  }
  const httpRaw = accept(pick('http_proxy'))
  const httpsRaw = accept(pick('https_proxy'))
  const allRaw = accept(pick('all_proxy'))
  const noProxy = typeof source.no_proxy === 'string' && source.no_proxy.trim() !== ''
    ? source.no_proxy
    : (typeof source.NO_PROXY === 'string' ? source.NO_PROXY : '')
  return {
    http: httpRaw ?? allRaw,
    https: httpsRaw ?? allRaw,
    noProxy: noProxy,
    warnings: unique(warnings),
  }
}

/**
 * Resolve the effective policy from the user's mode, the detected system proxy and env.
 */
export function buildPolicy(config, detection, env) {
  const normalized = normalizeStoredConfig(config)
  if (normalized.mode === 'direct') {
    return { kind: 'direct', httpProxy: null, httpsProxy: null, noProxy: '', source: 'direct', warnings: [] }
  }
  if (normalized.mode === 'custom') {
    const url = formatCustomProxyUrl(normalized.host, normalized.port)
    if (url !== null) {
      return { kind: 'proxy', httpProxy: url, httpsProxy: url, noProxy: withLoopback(''), source: 'custom', warnings: [] }
    }
    return { kind: 'direct', httpProxy: null, httpsProxy: null, noProxy: '', source: 'direct', warnings: [] }
  }
  const detected = asObject(detection) || {}
  const detHttp = typeof detected.http === 'string' ? detected.http : null
  const detHttps = typeof detected.https === 'string' ? detected.https : null
  const detWarnings = Array.isArray(detected.warnings) ? detected.warnings : []
  if (detected.enabled === true && (detHttp !== null || detHttps !== null)) {
    const httpProxy = detHttp ?? detHttps
    const httpsProxy = detHttps ?? detHttp
    return {
      kind: 'proxy',
      httpProxy: httpProxy,
      httpsProxy: httpsProxy,
      noProxy: withLoopback(detected.bypass || ''),
      source: 'system',
      warnings: unique(detWarnings),
    }
  }
  const envPolicy = readProxyEnv(env)
  if (envPolicy.http !== null || envPolicy.https !== null) {
    return {
      kind: 'proxy',
      httpProxy: envPolicy.http ?? envPolicy.https,
      httpsProxy: envPolicy.https ?? envPolicy.http,
      noProxy: withLoopback(envPolicy.noProxy),
      source: 'environment',
      warnings: unique([...detWarnings, ...envPolicy.warnings]),
    }
  }
  return {
    kind: 'direct',
    httpProxy: null,
    httpsProxy: null,
    noProxy: '',
    source: 'direct',
    warnings: unique([...detWarnings, ...envPolicy.warnings]),
  }
}

export function routeForUrl(policy, target) {
  let url
  try { url = target instanceof URL ? target : new URL(String(target)) } catch (err) { return null }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (!policy || policy.kind !== 'proxy') return { kind: 'direct' }
  if (isLoopbackHost(url.hostname) || bypassesProxy(policy.noProxy, url)) return { kind: 'direct' }
  const proxy = url.protocol === 'https:'
    ? (policy.httpsProxy || policy.httpProxy)
    : (policy.httpProxy || policy.httpsProxy)
  if (!proxy) return { kind: 'direct' }
  return { kind: 'proxy', url: proxy }
}

function requestUrl(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  if (input && typeof input === 'object' && typeof input.url === 'string') return input.url
  return null
}

function errorMessage(error) {
  return error && typeof error.message === 'string' ? error.message : String(error)
}

// ------------------------------------------------------------------ 运行时

/**
 * Build one proxy runtime for a plugin activation. The returned fetch routes only
 * requests made through it; it never changes the process-global dispatcher.
 */
export function createOutboundProxy(options) {
  const opts = asObject(options) || {}
  const configFile = typeof opts.configFile === 'string'
    ? opts.configFile
    : (typeof opts.dataDir === 'string' && opts.dataDir.length > 0 ? join(opts.dataDir, 'proxy.json') : null)
  const log = typeof opts.log === 'function' ? opts.log : function () {}
  const baseFetch = typeof opts.fetch === 'function' ? opts.fetch : function () { return fetch.apply(globalThis, arguments) }
  const env = opts.env !== undefined ? opts.env : process.env
  const platform = opts.platform || process.platform
  const ttlMs = Number.isFinite(opts.policyTtlMs) ? opts.policyTtlMs : SYSTEM_PROXY_TTL_MS
  const detect = typeof opts.detectSystemProxy === 'function'
    ? function () { return opts.detectSystemProxy({ platform: platform }) }
    : function () { return detectSystemProxy({ platform: platform, execFile: opts.execFile }) }
  const profileContext = opts.profileContext || (typeof opts.getProfileContext === 'function' ? safeCall(opts.getProfileContext) : null)

  let config = readProxyConfig(configFile)
  let policyCache = null
  let policyPromise = null
  let undiciPromise = null
  let disposed = false
  const dispatchers = new Map()
  const dispatcherPromises = new Map()

  function safeCall(fn) {
    try { return fn() } catch (err) { return null }
  }

  function closeDispatchers() {
    for (const entry of dispatchers.values()) {
      try {
        const result = entry.raw && typeof entry.raw.close === 'function' ? entry.raw.close() : null
        if (result && typeof result.catch === 'function') result.catch(function () {})
      } catch (err) {}
    }
    dispatchers.clear()
    dispatcherPromises.clear()
  }

  function loadUndici() {
    if (opts.undici) return Promise.resolve(opts.undici)
    if (undiciPromise) return undiciPromise
    undiciPromise = (async function () {
      try { return await import('undici') } catch (err) {}
      const anchors = []
      if (profileContext && typeof profileContext.installAnchor === 'string') anchors.push(profileContext.installAnchor)
      if (typeof process.argv[1] === 'string' && process.argv[1].length > 0) anchors.push(process.argv[1])
      if (typeof process.env.DSH_INSTALL_DIR === 'string' && process.env.DSH_INSTALL_DIR.length > 0) anchors.push(join(process.env.DSH_INSTALL_DIR, 'package.json'))
      for (const anchor of anchors) {
        try {
          const entry = createRequire(realpathSync(anchor))
          let launcher = entry
          try { launcher = createRequire(entry.resolve('@deepseek-ai/dsh/profile-boot')) } catch (err) {}
          let proxyPath = null
          try { proxyPath = launcher.resolve('@deepseek-ai/dsh-http-proxy') } catch (err) {}
          const loader = proxyPath !== null ? createRequire(proxyPath) : launcher
          const undiciPath = loader.resolve('undici')
          return await import(pathToFileURL(undiciPath).href)
        } catch (err) {}
      }
      return null
    })()
    return undiciPromise
  }

  function getDispatcher(route) {
    const key = route.kind === 'direct' ? 'direct' : 'proxy:' + route.url
    if (dispatchers.has(key)) return Promise.resolve(dispatchers.get(key).wrapped)
    if (dispatcherPromises.has(key)) return dispatcherPromises.get(key)
    const pending = (async function () {
      const undici = await loadUndici()
      if (!undici) return null
      let raw
      try {
        if (route.kind === 'direct') raw = new undici.Agent({ allowH2: false })
        else raw = new undici.ProxyAgent({ uri: route.url, allowH2: false, proxyTunnel: false })
      } catch (err) {
        log('cannot create proxy transport: ' + errorMessage(err))
        return null
      }
      const wrapped = typeof undici.Dispatcher1Wrapper === 'function' ? new undici.Dispatcher1Wrapper(raw) : raw
      if (disposed) {
        try { const closed = raw.close(); if (closed && closed.catch) closed.catch(function () {}) } catch (err) {}
        return null
      }
      dispatchers.set(key, { raw: raw, wrapped: wrapped })
      return wrapped
    })().finally(function () { dispatcherPromises.delete(key) })
    dispatcherPromises.set(key, pending)
    return pending
  }

  function getPolicy(options2) {
    const opts2 = asObject(options2) || {}
    if (config.mode !== 'system') {
      const policy = buildPolicy(config, null, null)
      policyCache = { policy: policy, detection: null, at: Date.now() }
      return Promise.resolve(policy)
    }
    const now = Date.now()
    if (opts2.refresh !== true && policyCache !== null && now - policyCache.at < ttlMs) return Promise.resolve(policyCache.policy)
    if (opts2.refresh !== true && policyPromise !== null) return policyPromise
    const activeConfig = config
    const pending = (async function () {
      let detection = null
      try { detection = await detect() } catch (err) { detection = { enabled: false, failed: true, warnings: ['detect-failed'] } }
      if (config !== activeConfig) return getPolicy({ refresh: false })
      const policy = buildPolicy(activeConfig, detection, env)
      policyCache = { policy: policy, detection: detection, at: Date.now() }
      return policy
    })().finally(function () { if (policyPromise === pending) policyPromise = null })
    policyPromise = pending
    return pending
  }

  async function getState(options2) {
    const opts2 = asObject(options2) || {}
    const policy = await getPolicy({ refresh: opts2.refresh === true })
    return {
      ok: true,
      config: { mode: config.mode, host: config.host, port: config.port },
      status: {
        mode: config.mode,
        kind: policy.kind,
        source: policy.source,
        url: policy.kind === 'proxy' ? sanitizeProxyUrl(policy.httpsProxy || policy.httpProxy) : null,
        http: policy.kind === 'proxy' ? sanitizeProxyUrl(policy.httpProxy) : null,
        https: policy.kind === 'proxy' ? sanitizeProxyUrl(policy.httpsProxy) : null,
        warnings: Array.isArray(policy.warnings) ? policy.warnings.slice() : [],
        checkedAt: policyCache && policyCache.at ? policyCache.at : Date.now(),
      },
    }
  }

  async function setConfig(input) {
    const validated = validateProxyConfigInput(input, config)
    if (!validated.ok) return validated
    if (configFile !== null) {
      try { writeProxyConfig(configFile, validated.config) } catch (err) {
        return { ok: false, error: { code: 'proxy.save-failed', message: 'Could not save proxy settings' } }
      }
    }
    config = validated.config
    policyCache = null
    policyPromise = null
    closeDispatchers()
    return getState({ refresh: true })
  }

  async function routedFetch(input, init) {
    const target = requestUrl(input)
    if (target === null) return baseFetch(input, init)
    let route = null
    try {
      const policy = await getPolicy({ refresh: false })
      route = routeForUrl(policy, target)
    } catch (err) {
      log('cannot resolve proxy policy: ' + errorMessage(err))
    }
    if (route === null) return baseFetch(input, init)
    const dispatcher = await getDispatcher(route)
    if (dispatcher === null || dispatcher === undefined) {
      if (route.kind === 'proxy') {
        const failure = new TypeError('fetch failed')
        failure.cause = Object.assign(new Error('Proxy transport is unavailable in this runtime'), { code: 'ERR_PROXY_TRANSPORT_UNAVAILABLE' })
        throw failure
      }
      return baseFetch(input, init)
    }
    const nextInit = init && typeof init === 'object' ? { ...init, dispatcher: dispatcher } : { dispatcher: dispatcher }
    return baseFetch(input, nextInit)
  }

  const runtime = {
    fetch: routedFetch,
    getConfig: function () { return { ...config } },
    getState: getState,
    setConfig: setConfig,
    dispose: function () {
      disposed = true
      policyCache = null
      policyPromise = null
      closeDispatchers()
    },
  }
  return runtime
}

// 供测试与诊断使用；不是插件契约的一部分。
export const __test = {
  normalizeHost,
  normalizePort,
  normalizeStoredConfig,
  readProxyEnv,
  withLoopback,
  isLoopbackHost,
  requestUrl,
}
