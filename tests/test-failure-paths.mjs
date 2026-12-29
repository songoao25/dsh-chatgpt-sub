// dsh-chatgpt-sub — 失败路径回归（2026-11-24 全量自查 A1–A7）
//
// 这一类问题反复出现过几轮，共同形态是「失败不报告，或者一失败就毁状态」：
//   A1  请求体超限时把 socket 毁了，413 响应永远发不出去；
//   A2  模型目录读不到时吞掉失败、写空路由、假报「已连接」；
//   A3  续期遇网络抖动失败时，没人把仍有效的旧令牌注回去，全线 401；
//   A4  重新绑定中途失败时，把用户原本可用的旧登录一起删掉；
//   A5  定时同步与授权流程并发交错，写回可能覆盖刚保存的新会话；
//   A6  模型列表里一条带 visibility 字段，其余没带的被整批丢弃；
//   A7  若干网络错误码认不出来，只能显示「认不出来的失败」。
// 全部用例走真实路径：真 HTTP 服务器、真代理、真授权回调；网络上游用受控替身。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseModelList } from '../src/siwc.js'
import { classifyNetworkError } from '../src/network.js'
import { startResponsesProxy } from '../src/proxy.js'

process.env.NO_PROXY = '127.0.0.1,localhost'
process.env.no_proxy = '127.0.0.1,localhost'
delete process.env.DSH_CHATGPT_EXTENDED_CONTEXT
const originalFetch = globalThis.fetch

function networkError(code, message) {
  const err = new TypeError('fetch failed')
  err.cause = Object.assign(new Error(message || ('connect ' + code)), { code })
  return err
}

async function pollUntil(fn, timeoutMs) {
  const start = Date.now()
  const limit = timeoutMs || 8000
  while (Date.now() - start < limit) {
    const value = await fn()
    if (value) return value
    await new Promise(function (resolve) { setTimeout(resolve, 50) })
  }
  throw new Error('poll timeout')
}

// =====================================================================================
// A6 / A7：纯函数
// =====================================================================================
{
  const mixed = parseModelList({ models: [
    { slug: 'a', display_name: 'A', visibility: 'list' },
    { slug: 'b', display_name: 'B' },
    { slug: 'c', display_name: 'C', visibility: 'hide' },
    { slug: 'd', display_name: 'D', visibility: 'list' },
  ] })
  assert.deepEqual(mixed.map(function (m) { return m.id }), ['a', 'b', 'd'], '没带 visibility 的条目不许被连坐丢弃')
  const plain = parseModelList({ models: [{ slug: 'x' }, { slug: 'y' }] })
  assert.deepEqual(plain.map(function (m) { return m.id }), ['x', 'y'])
  console.log('A6 parseModelList visibility: PASS')
}
{
  const catalog = { models: [
    { slug: 'standard', context_window: 272000, max_context_window: 872000 },
    { slug: 'max-only', max_context_window: 400000 },
    { slug: 'smaller', context_window: 64000, max_context_window: 32000 },
    ...[0, -1, 1.5, '123', null, Number.MAX_SAFE_INTEGER + 1].map((value, i) =>
      ({ slug: 'invalid-' + i, context_window: value, max_context_window: value })),
  ] }
  const normal = parseModelList(catalog)
  const extended = parseModelList(catalog, { extendedContext: true })
  assert.deepEqual(normal.slice(0, 3).map(m => m.contextWindow), [272000, undefined, 64000])
  assert.deepEqual(extended.slice(0, 3).map(m => m.contextWindow), [872000, 400000, 64000])
  assert.ok([...normal.slice(3), ...extended.slice(3)].every(m => !Object.hasOwn(m, 'contextWindow')))
}
{
  assert.deepEqual(classifyNetworkError({ code: 'ECONNABORTED', message: 'socket hang up' }), { reason: 'unreachable' })
  assert.deepEqual(classifyNetworkError({ code: 'UND_ERR_CLOSED', message: 'closed' }), { reason: 'unreachable' })
  assert.deepEqual(classifyNetworkError({ code: 'ERR_SSL_WRONG_VERSION_NUMBER', message: 'write EPROTO ssl wrong version' }), { reason: 'tls' })
  assert.deepEqual(
    classifyNetworkError({ code: 'EPROTO', message: 'write EPROTO 1234:error:0A00010B:SSL routines:ssl3_get_record:wrong version number' }),
    { reason: 'tls' },
  )
  assert.deepEqual(
    classifyNetworkError({ code: 'EPROTO', message: 'write EPROTO unknown protocol' }),
    { reason: 'unknown' },
    'EPROTO 不带 SSL 标记时不许无脑归 tls',
  )
  console.log('A7 network classification additions: PASS')
}

// =====================================================================================
// 推理档位：parseModelList 从 supported_reasoning_levels 建档位表
// =====================================================================================
{
  const withLevels = parseModelList({ models: [
    { slug: 'a', display_name: 'A', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }, { effort: 'high' }, { effort: 'none' }] },
    { slug: 'b', display_name: 'B', supported_reasoning_levels: [{ effort: 'off' }, { effort: 'low' }] },
    { slug: 'c', display_name: 'C', supported_reasoning_levels: [{ effort: 'ultra' }] },
    { slug: 'd', display_name: 'D', supported_reasoning_levels: [{ effort: 'none' }] },
    { slug: 'e', display_name: 'E' },
    { slug: 'f', display_name: 'F', supported_reasoning_levels: ['low', { effort: '' }, null] },
  ] })
  assert.deepEqual(withLevels[0].supportedWireEfforts, ['low', 'high', 'none'])
  assert.deepEqual(withLevels[0].reasoningEfforts, { low: 'low', high: 'high', off: 'none' })
  assert.deepEqual(withLevels[1].reasoningEfforts, { off: 'off', low: 'low' })
  assert.deepEqual(withLevels[2].supportedWireEfforts, ['ultra'], '目录里更新的档位先存下来，不丢')
  assert.equal(withLevels[2].reasoningEfforts, false, 'DSH 还不认的档位不许硬写进档位表')
  assert.equal(withLevels[3].reasoningEfforts, false, '只有关档的模型不提供档位选择')
  assert.equal(withLevels[4].supportedWireEfforts, undefined, '没给能力字段的模型沿用旧配置')
  assert.equal(withLevels[4].reasoningEfforts, undefined)
  assert.deepEqual(withLevels[5].supportedWireEfforts, [], '非法条目过滤后剩空表，不许崩')
  assert.equal(withLevels[5].reasoningEfforts, false)
  console.log('parseModelList reasoning levels: PASS')
}
{
  // 输入模态：目录的 input_modalities 映射成 DSH 的 input；DSH 不认的值丢掉。
  const withModalities = parseModelList({ models: [
    { slug: 'vision', input_modalities: ['text', 'image'] },
    { slug: 'shout', input_modalities: ['TEXT', 'Image', 'image', 'audio'] },
    { slug: 'textonly', input_modalities: ['text'] },
    { slug: 'weird', input_modalities: ['audio', 'video'] },
    { slug: 'not-array', input_modalities: 'text,image' },
    { slug: 'empty', input_modalities: [] },
    { slug: 'plain' },
    { slug: 'alt', inputModalities: ['text', 'image'] },
    { slug: 'spaced', input_modalities: [' text ', ' image'] },
    { slug: 'imgonly', input_modalities: ['image'] },
    { slug: 'reversed', input_modalities: ['image', 'text'] },
    { slug: 'shadowed', input_modalities: [], inputModalities: ['text', 'image'] },
    { slug: 'shadowed2', input_modalities: ['audio'], inputModalities: ['text', 'image'] },
  ] })
  const byId = id => withModalities.find(m => m.id === id)
  assert.deepEqual(byId('vision').input, ['text', 'image'])
  assert.deepEqual(byId('shout').input, ['text', 'image'], '大小写归一、去重、丢掉 DSH 不认的模态')
  assert.deepEqual(byId('textonly').input, ['text'])
  assert.equal(byId('weird').input, undefined, '只含不认识的模态时不写 input')
  assert.equal(byId('not-array').input, undefined)
  assert.equal(byId('empty').input, undefined)
  assert.equal(byId('plain').input, undefined, '目录没给模态不猜')
  assert.deepEqual(byId('alt').input, ['text', 'image'])
  assert.deepEqual(byId('spaced').input, ['text', 'image'], '带空白的模态值不能被丢掉')
  assert.deepEqual(byId('imgonly').input, ['text', 'image'], '声明 image 时必带 text，纯文本不被挡')
  assert.deepEqual(byId('reversed').input, ['text', 'image'], '顺序固定 text 在前')
  assert.deepEqual(byId('shadowed').input, ['text', 'image'], '主字段为空不能遮住备用拼写')
  assert.deepEqual(byId('shadowed2').input, ['text', 'image'], '主字段全是陌生模态不能遮住备用拼写')
  // 属性：任意模态组合收敛后只可能是 undefined / [text] / [text, image]
  const pool = ['text', 'image', 'audio', 'TEXT', ' image ', '', 42, null]
  for (let mask = 0; mask < (1 << pool.length); mask++) {
    const raw = pool.filter((_, i) => mask & (1 << i))
    const [m] = parseModelList({ models: [{ slug: 'p', input_modalities: raw }] })
    assert.ok(m.input === undefined
      || (m.input.length === 1 && m.input[0] === 'text')
      || (m.input.length === 2 && m.input[0] === 'text' && m.input[1] === 'image'),
    `模态组合 ${JSON.stringify(raw)} 收敛结果非法: ${JSON.stringify(m.input)}`)
  }
  console.log('parseModelList input modalities: PASS')
}

// =====================================================================================
// A1（代理侧）：超限请求必须真收到 413，而不是连接被重置
// =====================================================================================
{
  const proxy = await startResponsesProxy({
    getAccessToken: function () { return 'tok' },
    log: function () {},
  })
  try {
    const big = Buffer.alloc(48 * 1024 * 1024 + 4096, 0x61)
    const res = await originalFetch(proxy.baseUrl + '/responses', {
      method: 'POST',
      headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
      body: big,
    })
    assert.equal(res.status, 413, '超限必须回 413，连接被重置会让这里直接抛错')
    const body = await res.json()
    assert.equal(body.error.message, 'Request body is too large')
    const after = await originalFetch(proxy.baseUrl + '/responses', {
      method: 'POST',
      headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
      body: 'not json',
    })
    assert.equal(after.status, 400, '413 之后代理必须还活着')
    console.log('A1 proxy 413 delivery: PASS')
  } finally {
    proxy.close()
  }
}

// =====================================================================================
// host 级装置：与 test-siwc-flow 同形态（内存凭据/设置 + 真实 RPC 服务器）
// =====================================================================================
const HOST_ID = 'urn:uuid:11111111-1111-4111-8111-111111111111'
let importCounter = 0

async function startPlugin(scenario) {
  const temporary = mkdtempSync(join(tmpdir(), 'dsh-failure-paths-'))
  process.env.DSH_CHATGPT_DATA_DIR = temporary
  process.env.DSH_CHATGPT_SELF_UPDATE = 'off'
  process.env.DSH_CHATGPT_BIND_FILE = join(temporary, 'bind.json')
  process.env.DSH_CHATGPT_OAUTH_TIMEOUT_MS = '5000'
  if (scenario.bindFlag) writeFileSync(process.env.DSH_CHATGPT_BIND_FILE, JSON.stringify(scenario.bindFlag, null, 2) + '\n')

  const records = new Map()
  const values = new Map(scenario.initialValues || [])
  const sections = { 'llm-pi-ai': { providers: scenario.providers || {} } }
  let selection = { provider: 'deepseek-official', model: 'synthetic' }
  if (scenario.session) records.set('chatgpt-sub/session', { kind: 'grant', payload: scenario.session })

  const credentials = {
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next !== undefined) records.set(key, next)
      return records.get(key)
    },
    async deleteRecord(key) { records.delete(key) },
    async set(name, value) { if (scenario.beforeCredentialSet) await scenario.beforeCredentialSet(name, value, sections); values.set(name, value) },
    async unset(name) { values.delete(name); if (scenario.afterCredentialUnset) await scenario.afterCredentialUnset(name) },
    async resolve(name) { return values.has(name) ? { value: values.get(name), source: 'test' } : undefined },
  }
  const settings = {
    describe() { return Object.entries(sections).map(function ([ns, value]) { return { ns, value } }) },
    async mutate(ns, operations) {
      if (scenario.beforeSettingsMutate) await scenario.beforeSettingsMutate(operations)
      for (const operation of operations) {
        if (operation.op === 'set') sections[ns].providers[operation.path[1]] = operation.value
        else delete sections[ns].providers[operation.path[1]]
      }
      if (scenario.afterSettingsMutate) await scenario.afterSettingsMutate(operations)
    },
  }
  globalThis.fetch = scenario.fetch

  const intervalCallbacks = []
  let route = null
  const plugin = (await import('../lib/index.js?failurepaths=' + (++importCounter))).default
  plugin.apply({
    shell: { run: async function () { return { exitCode: 0 } } },
    credentials,
    settings,
    get(name) {
      if (name === 'agentDefaultModel') return {
        currentSelection: function () { return selection },
        saveSelection: async function (value) { selection = value },
      }
      return undefined
    },
    interval(fn) { intervalCallbacks.push(fn) },
    effect(fn) { return fn() },
    inject(_names, fn) {
      fn({
        connection: {},
        effect: function (inner) { return inner() },
        webServer: { register(value) { route = value; return function () {} } },
      })
    },
  })
  const rpcServer = createServer(route.handler)
  await new Promise(function (resolve) { rpcServer.listen(0, '127.0.0.1', resolve) })
  const base = 'http://127.0.0.1:' + rpcServer.address().port + route.path + '/'
  return {
    records,
    values,
    sections,
    intervalCallbacks,
    async rpc(method, body) {
      const res = await originalFetch(base + method, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? '{}' : (typeof body === 'string' ? body : JSON.stringify(body)),
      })
      const text = await res.text()
      return { status: res.status, data: text ? JSON.parse(text) : null }
    },
    async status() {
      const res = await originalFetch(base + 'getCodexBridgeStatus')
      return res.json()
    },
    async cleanup() {
      rpcServer.closeAllConnections()
      await new Promise(function (resolve) { rpcServer.close(resolve) })
      globalThis.fetch = originalFetch
      rmSync(temporary, { recursive: true, force: true })
    },
  }
}

function seedSession(overrides) {
  return Object.assign({
    version: 1,
    clientId: 'oaiapp_a',
    hostId: HOST_ID,
    subject: 'user-a',
    email: 'a@example.com',
    plan: 'plus',
    planExpiresAt: null,
    idToken: 'id-a',
    accessToken: 'access-a1',
    refreshToken: 'refresh-a1',
    expiresAt: Date.now() + 3600_000,
    earliestRefreshAt: null,
    scopes: ['openid', 'chatgpt.tokens.use.direct'],
    savedAt: new Date().toISOString(),
  }, overrides || {})
}

function seedFlag(overrides) {
  return Object.assign({
    version: 2,
    bound: true,
    boundAt: new Date().toISOString(),
    clientId: 'oaiapp_a',
    hostId: HOST_ID,
    email: 'a@example.com',
    plan: 'plus',
    models: [],
    routeOwned: true,
    credentialManaged: true,
  }, overrides || {})
}

// =====================================================================================
// A1（host 侧）：RPC 请求体超限同样必须真收到 413
// =====================================================================================
{
  const plugin = await startPlugin({
    fetch: async function (url) { throw new Error('unexpected fetch: ' + String(url)) },
  })
  try {
    const res = await plugin.rpc('startCodexOAuth', 'a'.repeat(100 * 1024))
    assert.equal(res.status, 413, 'RPC 超限必须回 413，连接被重置会让 rpc() 直接抛错')
    assert.equal(res.data.error, 'payload too large')
    console.log('A1 host RPC 413 delivery: PASS')
  } finally {
    await plugin.cleanup()
  }
}

// =====================================================================================
// A2：模型目录读不到 → 报 models.* 错误、不写路由、不假报已连接
// =====================================================================================
{
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ models: [] }),
    fetch: async function (url) {
      if (String(url) === 'https://api.openai.com/v1/models') throw networkError('ENOTFOUND', 'getaddrinfo ENOTFOUND api.openai.com')
      throw new Error('unexpected fetch: ' + String(url))
    },
  })
  try {
    const status = await pollUntil(async function () {
      const s = await plugin.status()
      return s.lastSyncAt ? s : null
    })
    assert.equal(status.bound, true)
    assert.equal(status.ok, false, '模型没读到不许报已连接')
    assert.equal(status.error && status.error.code, 'models.dns')
    assert.equal(plugin.sections['llm-pi-ai'].providers['chatgpt-siwc'], undefined, '不许拿空模型列表写路由')
    console.log('A2 models failure surfaces: PASS')
  } finally {
    await plugin.cleanup()
  }
}

// =====================================================================================
// 旧绑定只存了 id 和名字：下轮同步拉目录补档位，手工改过的配置不许被覆盖。
// =====================================================================================
{
  const ids = ['discovered', 'disabled', 'override', 'off-supported', 'custom-off', 'missing', 'previous', 'unknown-only']
  const cached = ids.map(id => ({ id, name: id }))
  cached.find(m => m.id === 'previous').reasoningEfforts = { high: 'high' }
  cached.find(m => m.id === 'previous').input = ['text']
  const catalog = ids.map(slug => ({
    slug,
    supported_reasoning_levels: ['low', 'high', 'xhigh', 'max', 'ultra'].map(effort => ({ effort })),
  }))
  catalog.find(m => m.slug === 'off-supported').supported_reasoning_levels.push({ effort: 'none' })
  catalog.find(m => m.slug === 'previous').supported_reasoning_levels = [{ effort: 'low' }]
  catalog.find(m => m.slug === 'unknown-only').supported_reasoning_levels = [{ effort: 'ultra' }]
  delete catalog.find(m => m.slug === 'missing').supported_reasoning_levels
  catalog.find(m => m.slug === 'discovered').input_modalities = ['text', 'image']
  Object.assign(catalog.find(m => m.slug === 'discovered'), { context_window: 272000, max_context_window: 872000 })
  catalog.find(m => m.slug === 'previous').input_modalities = ['text', 'image']
  catalog.find(m => m.slug === 'override').input_modalities = ['text']
  catalog.find(m => m.slug === 'disabled').input_modalities = ['text', 'image']
  catalog.find(m => m.slug === 'unknown-only').input_modalities = ['text', 'audio']

  let attempts = 0
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ models: cached, modelCatalogVersion: 3 }),
    fetch: async function (url) {
      assert.equal(String(url), 'https://api.openai.com/v1/models')
      attempts++
      if (attempts === 1) throw networkError('ENOTFOUND')
      return Response.json({ models: catalog })
    },
  })
  try {
    await pollUntil(async () => (await plugin.status()).ok)
    const provider = () => plugin.sections['llm-pi-ai'].providers['chatgpt-siwc']
    const model = id => provider().models.find(m => m.id === id)
    assert.deepEqual(provider().models.map(m => m.id), ids, '首轮拉不到目录时沿用旧缓存，模型列表不许变空')
    assert.equal(JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE)).modelCatalogVersion, 3, '没拉到新目录不许冒充已升级')
    model('disabled').reasoningEfforts = false
    Object.assign(model('override'), { name: 'My model', input: ['text', 'image'], reasoningEfforts: { off: null, high: 'high' } })
    model('off-supported').reasoningEfforts = { off: null, high: 'high' }
    model('custom-off').reasoningEfforts = { off: 'ultra', high: 'high' }
    model('missing').reasoningEfforts = { off: null, medium: 'medium' }
    model('previous').reasoningEfforts = { high: 'high' }

    await plugin.intervalCallbacks[0]()
    assert.deepEqual(model('discovered').reasoningEfforts, { low: 'low', high: 'high', xhigh: 'xhigh', max: 'max' })
    assert.deepEqual(model('discovered').input, ['text', 'image'], '目录声明了 image 的模型要带上图片输入')
    assert.deepEqual(model('disabled').input, ['text', 'image'])
    assert.deepEqual(model('unknown-only').input, ['text'])
    assert.equal(model('missing').input, undefined, '目录没给模态的模型不写 input')
    assert.deepEqual(model('previous').input, ['text', 'image'], '上轮从目录同步的 input 要被新目录替换')
    assert.equal(model('disabled').reasoningEfforts, false, '用户关掉的档位选择不许被目录重新打开')
    assert.deepEqual(model('override'), { id: 'override', name: 'My model', input: ['text', 'image'], reasoningEfforts: { high: 'high' } }, '手工改的名字和输入方式保留，只修掉不支持的 off')
    assert.deepEqual(model('off-supported').reasoningEfforts, { off: null, high: 'high' }, '目录支持 none 时，off:null 原样保留')
    assert.deepEqual(model('custom-off').reasoningEfforts, { off: 'ultra', high: 'high' }, '用户自己把 off 映到目录支持的档位时不许动')
    assert.deepEqual(model('missing').reasoningEfforts, { off: null, medium: 'medium' }, '目录没给能力字段的模型沿用现有配置')
    assert.deepEqual(model('previous').reasoningEfforts, { low: 'low' }, '上轮同步生成的档位表要被新目录替换')
    assert.equal(model('unknown-only').reasoningEfforts, false, '只有 DSH 不认的档位时不提供档位选择')
    const saved = JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE))
    assert.equal(saved.modelCatalogVersion, 5)
    assert.equal(model('discovered').contextWindow, 272000)
    assert.equal(saved.models.find(m => m.id === 'discovered').contextWindow, 272000)
    assert.equal(provider().defaultMaxTokens, 128000)
    assert.ok(saved.models.find(m => m.id === 'discovered').supportedWireEfforts.includes('ultra'), '原始 wire 档位要存下来，供以后 DSH 支持时用')
    assert.deepEqual(saved.models.find(m => m.id === 'discovered').input, ['text', 'image'], '模态能力随目录缓存，断网时沿用')
    assert.ok(saved.models.find(m => m.id === 'unknown-only').supportedWireEfforts.includes('ultra'))
    await plugin.intervalCallbacks[0]()
    assert.equal(attempts, 2, '升级完的缓存下轮不再重复拉目录')
    console.log('per-model reasoning catalog and legacy binding upgrade: PASS')
  } finally { await plugin.cleanup() }
}

// 已是 v5 的缓存：切换扩展模式也要刷新，但不能每次同步都请求目录。
for (const enabled of [true, false]) {
  if (enabled) process.env.DSH_CHATGPT_EXTENDED_CONTEXT = 'on'
  else delete process.env.DSH_CHATGPT_EXTENDED_CONTEXT
  let attempts = 0
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ modelCatalogVersion: 5, extendedContext: !enabled,
      models: [{ id: 'example', name: 'example', contextWindow: enabled ? 272000 : 872000 }] }),
    fetch: async function () {
      attempts++
      return Response.json({ models: [{ slug: 'example', context_window: 272000, max_context_window: 872000 }] })
    },
  })
  try {
    await pollUntil(async () => (await plugin.status()).ok)
    await plugin.intervalCallbacks[0]()
    assert.equal(attempts, 1)
    const provider = plugin.sections['llm-pi-ai'].providers['chatgpt-siwc']
    assert.equal(provider.models[0].contextWindow, enabled ? 872000 : 272000)
    assert.equal(JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE)).extendedContext, enabled)
  } finally { await plugin.cleanup() }
}

// =====================================================================================
// Opting out must stop automatically using a stale extended budget even offline.
{
  delete process.env.DSH_CHATGPT_EXTENDED_CONTEXT
  let unavailable = true
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ modelCatalogVersion: 4, extendedContext: true,
      models: [{ id: 'example', name: 'example', contextWindow: 872000 }] }),
    fetch: async function () {
      if (unavailable) throw networkError('ENOTFOUND', 'synthetic offline')
      return Response.json({ models: [{ slug: 'example', context_window: 272000, max_context_window: 872000 }] })
    },
  })
  try {
    await pollUntil(async () => (await plugin.status()).ok)
    const provider = () => plugin.sections['llm-pi-ai'].providers['chatgpt-siwc']
    assert.equal(provider().models[0].contextWindow, undefined, 'opt-out must not retain stale extended budget')
    assert.equal(provider().defaultContextWindow, 128000)
    assert.equal(JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE)).extendedContext, true, 'catalog still needs successful refresh')
    unavailable = false
    await plugin.intervalCallbacks[0]()
    assert.equal(provider().models[0].contextWindow, 272000)
    assert.equal(JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE)).extendedContext, false)
    assert.equal(JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE)).modelCatalogVersion, 5)
  } finally { await plugin.cleanup() }
}

// When a new catalog omits a prior model, a settings-write failure
// must retain the omitted model's prior auto provenance for recovery.
{
  delete process.env.DSH_CHATGPT_EXTENDED_CONTEXT
  let failBeforeWrite = true
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ modelCatalogVersion: 5, extendedContext: true,
      models: [{ id: 'old', name: 'old', contextWindow: 872000, standardContextWindow: 272000 }],
      appliedContextWindows: [{ id: 'old', contextWindow: 872000 }] }),
    providers: { 'chatgpt-siwc': { apiKeyEnv: 'CHATGPT_SIWC_TOKEN', models: [{ id: 'old', contextWindow: 872000 }], defaultContextWindow: 128000 } },
    fetch: async () => {
      if (!failBeforeWrite) throw networkError('ENOTFOUND', 'synthetic offline')
      return Response.json({ models: [{ slug: 'new', context_window: 300000 }] })
    },
    beforeSettingsMutate(ops) {
      if (failBeforeWrite && ops.some(op => op.value?.models?.[0]?.id === 'new')) {
        const flag = JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE))
        assert.deepEqual(flag.appliedContextWindows, [{ id: 'old', contextWindow: 872000 }])
        assert.deepEqual(flag.pendingContextWindows, [{ id: 'new', contextWindow: 300000 }])
        throw new Error('synthetic interruption before settings write')
      }
    },
  })
  try {
    await pollUntil(async () => { const status = await plugin.status(); return status.lastSyncAt ? status : null })
    assert.equal(plugin.sections['llm-pi-ai'].providers['chatgpt-siwc'].models[0].id, 'old')
    assert.equal(plugin.values.has('CHATGPT_SIWC_TOKEN'), false, 'failed opt-out must disable the injected credential')
    assert.ok(plugin.records.has('chatgpt-sub/session'), 'stored authorized session must not be deleted')
    failBeforeWrite = false
    await plugin.intervalCallbacks[0]()
    assert.equal(plugin.sections['llm-pi-ai'].providers['chatgpt-siwc'].models[0].contextWindow, 272000)
    assert.equal(plugin.values.has('CHATGPT_SIWC_TOKEN'), true)
  } finally { await plugin.cleanup() }
}

// A legacy v3 cache never declared a context-window schema. Keep its
// model names while ignoring an unexpected numeric window until refresh.
{
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ modelCatalogVersion: 3,
      models: [{ id: 'legacy', name: 'legacy', contextWindow: 876543 }] }),
    fetch: async () => { throw networkError('ENOTFOUND', 'synthetic offline') },
  })
  try {
    await pollUntil(async () => (await plugin.status()).ok)
    const provider = plugin.sections['llm-pi-ai'].providers['chatgpt-siwc']
    assert.equal(provider.models[0].id, 'legacy')
    assert.equal(provider.models[0].contextWindow, undefined)
    assert.equal(provider.defaultContextWindow, 128000)
  } finally { await plugin.cleanup() }
}

// v5 retains the normal budget so opt-out works without a network or
// incorrectly pinning the normal budget as a user-managed override.
{
  delete process.env.DSH_CHATGPT_EXTENDED_CONTEXT
  let unavailable = true
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ modelCatalogVersion: 5, extendedContext: true,
      models: [{ id: 'example', name: 'example', contextWindow: 872000, standardContextWindow: 272000 },
        { id: 'manual', name: 'manual', contextWindow: 872000, standardContextWindow: 272000 }] }),
    fetch: async () => {
      if (unavailable) throw networkError('ENOTFOUND', 'synthetic offline')
      return Response.json({ models: [
        { slug: 'example', context_window: 300000, max_context_window: 872000 },
        { slug: 'manual', context_window: 300000, max_context_window: 872000 },
      ] })
    },
  })
  try {
    await pollUntil(async () => (await plugin.status()).ok)
    const provider = () => plugin.sections['llm-pi-ai'].providers['chatgpt-siwc']
    assert.equal(provider().models[0].contextWindow, 272000)
    provider().models[1].contextWindow = 200000
    provider().defaultContextWindow = -1
    await plugin.intervalCallbacks[0]()
    assert.equal(provider().models[0].contextWindow, 272000)
    assert.equal(provider().models[1].contextWindow, 200000)
    assert.equal(provider().defaultContextWindow, 128000)
    unavailable = false
    await plugin.intervalCallbacks[0]()
    assert.equal(provider().models[0].contextWindow, 300000)
    assert.equal(provider().models[1].contextWindow, 200000)
    assert.equal(JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE)).extendedContext, false)
  } finally { await plugin.cleanup() }
}

// A manual value equal to the previous standard declaration must not
// be guessed to be automatic if it was never written by the plugin.
{
  delete process.env.DSH_CHATGPT_EXTENDED_CONTEXT
  const catalogModel = { id: 'example', name: 'example', contextWindow: 872000, standardContextWindow: 272000 }
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ modelCatalogVersion: 5, extendedContext: true, models: [catalogModel] }),
    providers: { 'chatgpt-siwc': { apiKeyEnv: 'CHATGPT_SIWC_TOKEN', models: [{ id: 'example', contextWindow: 272000 }], defaultContextWindow: 128000 } },
    fetch: async () => Response.json({ models: [{ slug: 'example', context_window: 300000, max_context_window: 872000 }] }),
  })
  try {
    await pollUntil(async () => (await plugin.status()).ok)
    assert.equal(plugin.sections['llm-pi-ai'].providers['chatgpt-siwc'].models[0].contextWindow, 272000)
    assert.deepEqual(JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE)).appliedContextWindows, [])
  } finally { await plugin.cleanup() }
}
// After an offline fallback has actually written the normal budget, a
// restart/opt-in may update that auto value while preserving other users' manual choices.
{
  process.env.DSH_CHATGPT_EXTENDED_CONTEXT = 'on'
  const models = ['automatic', 'manual'].map(id => ({ id, name: id, contextWindow: 872000, standardContextWindow: 272000 }))
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ modelCatalogVersion: 5, extendedContext: true, models,
      appliedContextWindows: [{ id: 'automatic', contextWindow: 272000 }] }),
    providers: { 'chatgpt-siwc': { apiKeyEnv: 'CHATGPT_SIWC_TOKEN', models: models.map(m => ({ id: m.id, contextWindow: 272000 })), defaultContextWindow: 128000 } },
    // Mode already matches the raw cache, so the valid cached maximum
    // is usable again without making a catalog request.
    fetch: async () => { throw new Error('unexpected synthetic request') },
  })
  try {
    await pollUntil(async () => (await plugin.status()).ok)
    const provider = plugin.sections['llm-pi-ai'].providers['chatgpt-siwc']
    assert.equal(provider.models[0].contextWindow, 872000)
    assert.equal(provider.models[1].contextWindow, 272000)
    assert.deepEqual(JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE)).appliedContextWindows, [{ id: 'automatic', contextWindow: 872000 }])
  } finally { delete process.env.DSH_CHATGPT_EXTENDED_CONTEXT; await plugin.cleanup() }
}

// Inject a failure after DSH accepted the new route but before the metadata
// commit. The persisted intent has to predate that mutation and survive it.
{
  process.env.DSH_CHATGPT_EXTENDED_CONTEXT = 'on'
  let interrupted = false
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ modelCatalogVersion: 5, extendedContext: false,
      models: [{ id: 'example', name: 'example', contextWindow: 272000 }],
      appliedContextWindows: [{ id: 'example', contextWindow: 272000 }] }),
    providers: { 'chatgpt-siwc': { apiKeyEnv: 'CHATGPT_SIWC_TOKEN', models: [{ id: 'example', contextWindow: 272000 }], defaultContextWindow: 128000 } },
    fetch: async () => Response.json({ models: [{ slug: 'example', context_window: 272000, max_context_window: 872000 }] }),
    beforeSettingsMutate(ops) {
      if (ops.some(op => op.value?.models?.[0]?.contextWindow === 872000)) {
        const metadata = JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE))
        assert.deepEqual(metadata.pendingContextWindows, [{ id: 'example', contextWindow: 872000 }], 'intent must be durable before the route write')
      }
    },
    afterSettingsMutate(ops) {
      if (!interrupted && ops.some(op => op.value?.models?.[0]?.contextWindow === 872000)) {
        interrupted = true
        throw new Error('synthetic interruption after settings write')
      }
    },
  })
  try {
    await pollUntil(async () => { const status = await plugin.status(); return status.lastSyncAt ? status : null })
    assert.equal(interrupted, true)
    assert.equal(plugin.sections['llm-pi-ai'].providers['chatgpt-siwc'].models[0].contextWindow, 872000)
    assert.deepEqual(JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE)).pendingContextWindows, [{ id: 'example', contextWindow: 872000 }])
    await plugin.intervalCallbacks[0]()
    const metadata = JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE))
    assert.deepEqual(metadata.appliedContextWindows, [{ id: 'example', contextWindow: 872000 }])
    assert.equal(metadata.pendingContextWindows, undefined)
  } finally { delete process.env.DSH_CHATGPT_EXTENDED_CONTEXT; await plugin.cleanup() }
}

// Recovery after an interruption between a settings write and provenance
// commit must recognize the applied extended budget as automatic.
{
  delete process.env.DSH_CHATGPT_EXTENDED_CONTEXT
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ modelCatalogVersion: 5, extendedContext: false,
      models: [{ id: 'example', name: 'example', contextWindow: 272000 }],
      appliedContextWindows: [{ id: 'example', contextWindow: 272000 }],
      pendingContextWindows: [{ id: 'example', contextWindow: 872000 }] }),
    providers: { 'chatgpt-siwc': { apiKeyEnv: 'CHATGPT_SIWC_TOKEN', models: [{ id: 'example', contextWindow: 872000 }], defaultContextWindow: 128000 } },
    fetch: async () => { throw new Error('unexpected synthetic request') },
  })
  try {
    await pollUntil(async () => (await plugin.status()).ok)
    assert.equal(plugin.sections['llm-pi-ai'].providers['chatgpt-siwc'].models[0].contextWindow, 272000)
    const flag = JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE))
    assert.deepEqual(flag.appliedContextWindows, [{ id: 'example', contextWindow: 272000 }])
    assert.equal(flag.pendingContextWindows, undefined)
  } finally { await plugin.cleanup() }
}
// An unknown mode marker cannot turn an extended cache into a normal cache.
for (const marker of [undefined, 'false', null]) {
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ modelCatalogVersion: 5, extendedContext: marker,
      models: [{ id: 'example', name: 'example', contextWindow: 872000, standardContextWindow: 272000 }] }),
    fetch: async () => { throw networkError('ENOTFOUND', 'synthetic offline') },
  })
  try {
    await pollUntil(async () => (await plugin.status()).ok)
    assert.equal(plugin.sections['llm-pi-ai'].providers['chatgpt-siwc'].models[0].contextWindow, 272000)
  } finally { await plugin.cleanup() }
}

// 目录一直拉不到：沿用旧缓存、路由照常写、版本号不升级，下轮再试。
// =====================================================================================
{
  let attempts = 0
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ models: [{ id: 'cached-a', name: 'Cached A' }] }),
    fetch: async function (url) {
      assert.equal(String(url), 'https://api.openai.com/v1/models')
      attempts++
      throw networkError('ENOTFOUND')
    },
  })
  try {
    const status = await pollUntil(async () => (await plugin.status()).ok ? await plugin.status() : null)
    assert.equal(status.ok, true, '有旧缓存时目录拉不到不许报断线')
    assert.deepEqual(plugin.sections['llm-pi-ai'].providers['chatgpt-siwc'].models.map(m => m.id), ['cached-a'])
    assert.equal(JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE)).modelCatalogVersion, undefined)
    await plugin.intervalCallbacks[0]()
    assert.equal(attempts, 2, '版本号没升上去，下轮必须再试着拉目录')
    assert.equal(JSON.parse(readFileSync(process.env.DSH_CHATGPT_BIND_FILE)).modelCatalogVersion, undefined)
    console.log('model catalog fetch failure keeps cached route: PASS')
  } finally { await plugin.cleanup() }
}

// =====================================================================================
// 路由必须声明 supportsStrictMode，否则 pi-ai 不发 strict 标志、可选参数
// 的工具会被上游塞进多余的空字符串；用户自己写的 compat 优先。
// =====================================================================================
{
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: seedFlag({ models: [{ id: 'model-a', name: 'Model A' }] }),
    fetch: async function (url) {
      assert.equal(String(url), 'https://api.openai.com/v1/models')
      return Response.json({ models: [{ slug: 'model-a', display_name: 'Model A' }] })
    },
  })
  try {
    await pollUntil(async () => (await plugin.status()).ok)
    const provider = () => plugin.sections['llm-pi-ai'].providers['chatgpt-siwc']
    assert.deepEqual(provider().compat, { supportsStrictMode: true }, '没写过 compat 时默认声明支持 strict')
    provider().compat = { supportsStrictMode: false, supportsDeveloperRole: true }
    await plugin.intervalCallbacks[0]()
    assert.deepEqual(provider().compat, { supportsStrictMode: false, supportsDeveloperRole: true }, '用户显式关掉 strict 时不许被默认值盖掉，其他键也要留着')
    provider().compat = 'broken'
    await plugin.intervalCallbacks[0]()
    assert.deepEqual(provider().compat, { supportsStrictMode: true }, 'compat 损坏时修回默认值，不许崩')
    console.log('route declares strict-mode support by default: PASS')
  } finally { await plugin.cleanup() }
}

// =====================================================================================
// A3：续期遇网络失败 → 仍有效的旧令牌要注回去，错误照样报告
// =====================================================================================
{
  const plugin = await startPlugin({
    session: seedSession({ accessToken: 'access-old', expiresAt: Date.now() + 5 * 60_000 }),
    bindFlag: seedFlag({ models: [{ id: 'model-a', name: 'Model A' }] }),
    fetch: async function (url) {
      if (String(url) === 'https://auth.openai.com/api/accounts/oauth/token') {
        throw networkError('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:7890')
      }
      if (String(url) === 'https://api.openai.com/v1/models') {
        return new Response(JSON.stringify({ models: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error('unexpected fetch: ' + String(url))
    },
  })
  try {
    const status = await pollUntil(async function () {
      const s = await plugin.status()
      return s.lastSyncAt && s.error ? s : null
    })
    assert.equal(status.error && status.error.code, 'token.refresh-refused', '续期失败要按原因报告')
    assert.equal(plugin.values.get('CHATGPT_SIWC_TOKEN'), 'access-old', '旧令牌没过期就必须注回去顶着')
    const record = plugin.records.get('chatgpt-sub/session')
    assert.equal(record.payload.accessToken, 'access-old', '会话记录不许被失败续期动掉')
    console.log('A3 refresh failure keeps old token: PASS')
  } finally {
    await plugin.cleanup()
  }
}

// =====================================================================================
// A5：授权进行中，定时同步必须跳过（不许触发续期写回）
// =====================================================================================
{
  let refreshCalls = 0
  const plugin = await startPlugin({
    session: seedSession({ expiresAt: Date.now() + 3600_000 }),
    bindFlag: seedFlag({ models: [{ id: 'model-a', name: 'Model A' }] }),
    fetch: async function (url, options) {
      const target = String(url)
      if (target === 'https://auth.openai.com/api/accounts/oauth/token') {
        const form = new URLSearchParams(options.body)
        if (form.get('grant_type') === 'refresh_token') {
          refreshCalls++
          return new Response(JSON.stringify({
            access_token: 'access-refreshed', refresh_token: 'refresh-a2', token_type: 'Bearer', expires_in: 3600,
            scope: 'openid chatgpt.tokens.use.direct',
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        throw new Error('unexpected token grant: ' + form.get('grant_type'))
      }
      if (target === 'https://api.openai.com/v1/models') {
        return new Response(JSON.stringify({ models: [{ slug: 'model-a', display_name: 'Model A', visibility: 'list' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error('unexpected fetch: ' + target)
    },
  })
  try {
    await pollUntil(async function () {
      const s = await plugin.status()
      return s.ok ? s : null
    })
    // 初始同步已落定。把会话改成「需要续期」，再开一段授权流程挂住，
    // 然后手动触发定时同步的那一轮：授权没结束前，它不许碰续期。
    const record = plugin.records.get('chatgpt-sub/session')
    record.payload.expiresAt = Date.now() + 60_000
    refreshCalls = 0
    const started = await plugin.rpc('startCodexOAuth', { language: 'en' })
    assert.equal(started.data.ok, true)
    assert.equal(plugin.intervalCallbacks.length > 0, true)
    await plugin.intervalCallbacks[0]()
    assert.equal(refreshCalls, 0, '授权进行中，同步不许触发续期写回')
    console.log('A5 sync skips during OAuth: PASS')
  } finally {
    await plugin.cleanup()
  }
}

// =====================================================================================
// A4：重新绑定中途拉模型失败 → 恢复旧会话，而不是把登录删掉
// =====================================================================================
for (const downgrade of [false, true]) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = publicKey.export({ format: 'jwk' })
  const kid = 'test-key-fp'
  const rsaJwk = { ...jwk, kid, alg: 'RS256', use: 'sig' }
  function base64url(value) { return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url') }
  function makeIdToken(claims) {
    const header = base64url({ alg: 'RS256', typ: 'JWT', kid })
    const payload = base64url(claims)
    const signature = sign('RSA-SHA256', Buffer.from(header + '.' + payload), privateKey).toString('base64url')
    return header + '.' + payload + '.' + signature
  }
  let pendingNonce = null
  let credentialCleared = false
  let prematureInjection = false
  const plugin = await startPlugin({
    session: seedSession(),
    bindFlag: downgrade ? seedFlag({ modelCatalogVersion: 5, extendedContext: true,
      models: [{ id: 'old', name: 'old', contextWindow: 872000, standardContextWindow: 272000 }],
      appliedContextWindows: [{ id: 'old', contextWindow: 872000 }] }) : seedFlag({ models: [] }),
    providers: downgrade ? { 'chatgpt-siwc': { apiKeyEnv: 'CHATGPT_SIWC_TOKEN', models: [{ id: 'old', contextWindow: 872000 }], defaultContextWindow: 128000 } } : undefined,
    initialValues: downgrade ? [['CHATGPT_SIWC_TOKEN', 'access-a1']] : undefined,
    afterCredentialUnset(name) { if (name === 'CHATGPT_SIWC_TOKEN') credentialCleared = true },
    beforeCredentialSet(name, _value, sections) {
      if (downgrade && name === 'CHATGPT_SIWC_TOKEN' && sections['llm-pi-ai'].providers['chatgpt-siwc']?.models[0]?.contextWindow === 872000) prematureInjection = true
    },
    beforeSettingsMutate(operations) {
      if (downgrade && operations.some(op => op.value?.models?.[0]?.contextWindow === 272000)) {
        assert.equal(credentialCleared, true, 'clear old credential before attempting downgrade')
        throw new Error('synthetic settings unavailable')
      }
    },
    fetch: async function (url, options) {
      const target = String(url)
      if (target === 'https://auth.openai.com/api/accounts/oauth/token') {
        const idToken = makeIdToken({
          iss: 'https://auth.openai.com', aud: 'oaiapp_a', sub: 'user-a',
          email: 'a@example.com', nonce: pendingNonce, exp: Math.floor(Date.now() / 1000) + 3600,
          iat: Math.floor(Date.now() / 1000),
        })
        return new Response(JSON.stringify({
          access_token: 'access-a2', refresh_token: 'refresh-a2', id_token: idToken,
          token_type: 'Bearer', expires_in: 3600,
          scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (target === 'https://auth.openai.com/.well-known/jwks.json') {
        return new Response(JSON.stringify({ keys: [rsaJwk] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (target === 'https://api.openai.com/v1/models') throw networkError('ENOTFOUND', 'getaddrinfo ENOTFOUND api.openai.com')
      throw new Error('unexpected fetch: ' + target)
    },
  })
  try {
    if (downgrade) {
      await pollUntil(async () => { const s = await plugin.status(); return s.lastSyncAt && s.error ? s : null })
      assert.equal(plugin.values.has('CHATGPT_SIWC_TOKEN'), false)
      assert.equal(credentialCleared, true)
      assert.equal(prematureInjection, false, 'downgrade cannot inject before the safe route is committed')
    }
    const started = await plugin.rpc('startCodexOAuth', { language: 'en' })
    assert.equal(started.data.ok, true)
    const authorize = new URL(started.data.authorizeUrl)
    assert.equal(authorize.searchParams.get('client_id'), 'oaiapp_a')
    pendingNonce = authorize.searchParams.get('nonce')
    const callback = new URL(authorize.searchParams.get('redirect_uri'))
    callback.searchParams.set('state', authorize.searchParams.get('state'))
    callback.searchParams.set('code', 'synthetic-code')
    callback.searchParams.set('client_id', 'oaiapp_a')
    const page = await originalFetch(callback, { signal: AbortSignal.timeout(4000) })
    assert.equal(page.status, 200)
    const status = await pollUntil(async function () {
      const s = await plugin.status()
      return !s.oauthInFlight && s.error ? s : null
    })
    assert.equal(status.error && status.error.code, downgrade ? 'route.create-failed' : 'models.dns')
    const record = plugin.records.get('chatgpt-sub/session')
    assert.ok(record, '重绑失败不许把旧登录删掉')
    assert.equal(record.payload.accessToken, 'access-a1', '旧会话必须原样恢复')
    assert.equal(record.payload.refreshToken, 'refresh-a1')
    if (downgrade) {
      assert.equal(plugin.sections['llm-pi-ai'].providers['chatgpt-siwc'].models[0].contextWindow, 872000)
      assert.equal(plugin.values.has('CHATGPT_SIWC_TOKEN'), false, 'rollback must not re-enable the old expanded route')
      assert.equal(prematureInjection, false)
    }
    console.log(downgrade ? 'failed opt-out and OAuth rollback keep old route disabled: PASS' : 'A4 rebind failure restores previous session: PASS')
  } finally {
    await plugin.cleanup()
  }
}

process.exit(0)
