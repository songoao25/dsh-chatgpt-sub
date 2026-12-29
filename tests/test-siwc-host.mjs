// 纯 host 逻辑：会话形状、刷新判定、默认模型、设置读写。
import assert from 'node:assert/strict'
import {
  parseSession, pickDefaultModel, planDisplayName, needsRefresh, terminalRefreshError,
  readSettingsSection, settingsServiceReady, routeModel, routeValue,
} from '../src/host.js'

const session = parseSession({
  kind: 'grant',
  payload: {
    version: 1, clientId: 'oaiapp_test', hostId: 'urn:uuid:x', subject: 's', email: 'e@x.com',
    idToken: 'id', accessToken: 'access', refreshToken: 'refresh', expiresAt: Date.now() + 3600_000,
    scopes: ['openid', 'chatgpt.tokens.use.direct'], savedAt: new Date().toISOString(),
  },
})
assert.equal(session.clientId, 'oaiapp_test')
assert.equal(session.refreshToken, 'refresh')
assert.equal(parseSession({ kind: 'grant', payload: { version: 2 } }), null)
assert.equal(parseSession({ kind: 'api-key' }), null)
assert.equal(parseSession(undefined), null)

const fresh = { expiresAt: Date.now() + 3600_000, earliestRefreshAt: null }
const soon = { expiresAt: Date.now() + 5 * 60_000, earliestRefreshAt: null }
const expired = { expiresAt: Date.now() - 1, earliestRefreshAt: null }
const hinted = { expiresAt: Date.now() + 5 * 60_000, earliestRefreshAt: Date.now() + 3600_000 }
assert.equal(needsRefresh(fresh), false)
assert.equal(needsRefresh(soon), true)
assert.equal(needsRefresh(expired), true)
assert.equal(needsRefresh(hinted), false)

for (const code of ['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']) {
  assert.equal(terminalRefreshError(code), true, code)
}
assert.equal(terminalRefreshError('network'), false)
assert.equal(terminalRefreshError(undefined), false)

assert.equal(pickDefaultModel([{ id: 'gpt-5.5' }, { id: 'gpt-6.1-sol' }], null), 'gpt-6.1-sol')
assert.equal(pickDefaultModel([{ id: 'gpt-5.5' }, { id: 'gpt-6.1-sol' }], 'gpt-5.5'), 'gpt-5.5')
assert.equal(pickDefaultModel([{ id: 'custom-model' }], null), 'custom-model')
assert.equal(pickDefaultModel([], null), null)
assert.equal(planDisplayName('plus'), 'Plus')
assert.equal(planDisplayName('weird'), 'weird')
assert.equal(planDisplayName(null), null)

const described = {
  describe() { return [{ ns: 'llm-pi-ai', value: { providers: { x: 1 } } }] },
  mutate() {},
}
assert.deepEqual(readSettingsSection(described, 'llm-pi-ai'), { providers: { x: 1 } })
assert.equal(settingsServiceReady(described), true)
assert.equal(settingsServiceReady({ mutate() {} }), false)
assert.equal(settingsServiceReady(null), false)

{
  const normal = { id: 'x', name: 'X', contextWindow: 272000 }
  const extended = { ...normal, contextWindow: 872000 }
  const custom = { ...normal, contextWindow: 200000 }
  assert.deepEqual(routeModel(extended, normal, normal), extended)
  assert.deepEqual(routeModel(normal, extended, extended), normal)
  assert.deepEqual(routeModel(extended, custom, normal), custom)
  assert.deepEqual(routeModel(extended, custom, normal, 256000), custom)
  assert.equal(routeModel(extended, normal, normal, 256000).contextWindow, undefined)
  assert.equal(routeModel({ id: 'x', name: 'X' }, normal, normal).contextWindow, undefined)
  assert.equal(routeModel({ ...normal, contextWindow: -1 }).contextWindow, undefined)
  for (const invalid of [0, -1, '123', null, NaN, 1.5]) {
    assert.equal(routeModel(normal, { ...normal, contextWindow: invalid }, normal).contextWindow, 272000)
  }
}

// routeModel / routeValue：目录给的 input 落到路由的模型条目上，
// 用户手工改过的输入方式保留，目录没给能力时沿用现有配置。
{
  const catalogVision = { id: 'vision', name: 'Vision', input: ['text', 'image'] }
  const catalogText = { id: 'text', name: 'Text', input: ['text'] }
  const catalogNoInput = { id: 'old', name: 'Old' }
  const catalogNoInputWithEfforts = { id: 'old-efforts', name: 'Old Efforts', input: ['text', 'image'], reasoningEfforts: { low: 'low', high: 'high' }, supportedWireEfforts: ['low', 'high'] }

  assert.deepEqual(routeModel(catalogVision, undefined, undefined), { id: 'vision', name: 'Vision', input: ['text', 'image'] })
  assert.deepEqual(routeModel(catalogText, { id: 'text', name: 'Text', input: ['text', 'image'] }, { id: 'text', name: 'Text', input: ['text', 'image'] }), { id: 'text', name: 'Text', input: ['text'] }, '用户没动过的 input 跟随目录收缩')
  assert.deepEqual(routeModel(catalogVision, { id: 'vision', name: 'My Vision', input: ['text'] }, undefined), { id: 'vision', name: 'My Vision', input: ['text'] }, '用户手工声明纯文本时保留，不被目录重新打开')
  assert.deepEqual(routeModel(catalogVision, { id: 'vision', name: 'Vision', input: [] }, undefined), { id: 'vision', name: 'Vision', input: ['text', 'image'] }, '落盘的空 input 等于没声明，跟随目录补上图片')
  assert.deepEqual(routeModel(catalogVision, { id: 'vision', name: 'Vision', input: [] }, { id: 'vision', name: 'Vision' }), { id: 'vision', name: 'Vision', input: ['text', 'image'] }, '老绑定升级：空 input 不是用户选择')
  const oldConfigured = { id: 'old', name: 'Old', input: ['text', 'image'] }
  assert.deepEqual(routeModel(catalogNoInput, oldConfigured, undefined), oldConfigured, '目录没给模态时不清掉现有 input')
  assert.deepEqual(routeModel(catalogNoInput, undefined, undefined), { id: 'old', name: 'Old' }, '没有历史配置也没有能力字段时不凭空写 input')
  assert.deepEqual(routeModel(catalogNoInputWithEfforts, { id: 'old-efforts', name: 'Old Efforts' }, undefined), {
    id: 'old-efforts', name: 'Old Efforts', input: ['text', 'image'], reasoningEfforts: { low: 'low', high: 'high' },
  }, '只带 input 的目录也能继续同步档位')

  // 非法来源不能原样进路由：缓存/手改污染的 input 先收敛，非法当没声明。
  assert.deepEqual(routeModel({ id: 'x', name: 'X', input: ['audio'] }, undefined, undefined), { id: 'x', name: 'X' }, '目录缓存里的非法模态不写进路由')
  assert.deepEqual(routeModel(catalogVision, { id: 'vision', name: 'Vision', input: ['audio'] }, undefined).input, ['text', 'image'], '用户配置非法时跟随目录，不保留非法值')
  assert.deepEqual(routeModel(catalogText, { id: 'text', name: 'Text', input: ['image', 'image'] }, undefined).input, ['text', 'image'], '用户声明收敛去重并补 text')
  assert.deepEqual(routeModel(catalogNoInput, { id: 'old', name: 'Old', input: 'text,image' }, undefined), { id: 'old', name: 'Old' }, '字符串形态的旧配置不原样保留')

  const route = routeValue('http://127.0.0.1:1234/v1', [catalogVision, catalogText], [], [])
  assert.equal(route.defaultInput[0], 'text', '路由级回退仍是保守的纯文本')
  assert.deepEqual(route.models.find(m => m.id === 'vision').input, ['text', 'image'])
  assert.deepEqual(route.models.find(m => m.id === 'text').input, ['text'])
}

console.log('session, refresh decision and settings helpers: PASS')
