// Execute the actual client bundle and its rendered controls with deterministic React hooks.
// Only host IO (fetch, timers, slots and optional primitives) is replaced; no real OAuth runs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { LOCALES } from '../src/locales.js';
import { createLanguageRuntime } from '../src/language-runtime.js';

const source = readFileSync(new URL('../src/client-bundle.js', import.meta.url), 'utf8')
  .replace('/*__LOCALES__*/{}', JSON.stringify(LOCALES))
  .replace('/*__LANGUAGE_RUNTIME__*/', createLanguageRuntime.toString());
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { resolve, reject, promise }; };
const entry = (id, extra = {}) => ({ id, providerId: 'chatgpt-' + id, tokenRef: 'private-' + id,
  displayName: id === 'a' ? 'Personal' : 'Work', routeLabel: 'ChatGPT ' + id,
  bound: true, ok: true, oauthInFlight: false, expiresAt: Date.now() + 3600000,
  lastSyncAt: Date.now(), error: null, routeConfigured: true,
  account: { email: id + '***@example.com', plan: 'Plus' }, modelCount: 2,
  renew: { state: 'scheduled', nextAttemptAt: Date.now() + 600000 },
  isDefault: id === 'a', models: ['gpt-5', { id: 'gpt-5-mini', displayName: 'GPT 5 Mini' }], defaultModel: 'gpt-5', ...extra });
const initial = { accounts: [entry('a'), entry('b', { ok: false, error: { code: 'token.refresh-failed' } })],
  counts: { total: 2, connected: 2, healthy: 1, attention: 1 }, defaultAccountId: 'a' };
const settle = async app => { for (let i = 0; i < 30; i++) { await Promise.resolve(); if (app.dirty()) app.render(); } };

async function harness(options = {}) {
  let current, cursor, tree, dirty = false, registry, id = 0, mutations = 0;
  const instances = new Map(), effects = [], calls = [], intervals = new Map(), opened = [], alerts = [], storage = new Map();
  const handlers = { getCodexBridgeStatus: () => initial, getUpdateState: () => ({ runningVersion: '0.11.5', latest: '0.11.5', autoUpdate: true }), enterUpdatePage: () => ({}), ...options.handlers };
  const React = {
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(Infinity) }),
    useState(value) { const index = cursor++; const hooks = current.hooks; if (!(index in hooks)) hooks[index] = typeof value === 'function' ? value() : value;
      return [hooks[index], next => { hooks[index] = typeof next === 'function' ? next(hooks[index]) : next; dirty = true; mutations++; }]; },
    useRef(value) { const index = cursor++; if (!(index in current.hooks)) current.hooks[index] = { current: value }; return current.hooks[index]; },
    useCallback(callback) { cursor++; return callback; },
    useEffect(callback, deps) { const index = cursor++; const owner = current; const before = owner.deps[index];
      if (!before || !deps || deps.some((value, i) => value !== before[i])) { owner.deps[index] = deps; effects.push(() => { owner.cleanups[index]?.(); owner.cleanups[index] = callback(); }); } },
  };
  function expand(node, path = 'root') {
    if (node == null || typeof node === 'boolean') return null;
    if (Array.isArray(node)) return node.map((child, i) => expand(child, path + '/' + i));
    if (typeof node !== 'object') return node;
    assert.ok(node.tag, 'optional primitive must never become an undefined element');
    if (typeof node.tag === 'function') {
      const identity = path + ':' + node.tag.name;
      if (!instances.has(identity)) instances.set(identity, { hooks: [], deps: [], cleanups: [] });
      const saved = [current, cursor]; current = instances.get(identity); cursor = 0;
      const result = node.tag({ ...node.props, children: node.children }); [current, cursor] = saved;
      return expand(result, identity);
    }
    return { ...node, children: node.children.map((child, i) => expand(child, path + '/' + (child?.props?.key ?? i))) };
  }
  const window = { navigator: { languages: ['en'] }, setTimeout: () => ++id, clearTimeout: () => {},
    setInterval: (fn, ms) => { const key = ++id; intervals.set(key, { fn, ms }); return key; }, clearInterval: key => intervals.delete(key),
    open: (...args) => opened.push(args), localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) } };
  const sandbox = { module: { exports: {} }, require: name => {
    if (name === 'react') return React;
    if (name === '@deepseek-ai/dsh-client-ui-primitives' && options.primitives) return options.primitives;
    throw Error('optional package absent: ' + name);
  }, window, navigator: window.navigator, document: { querySelector: () => null, createElement: () => ({ dataset: {} }), head: { appendChild: () => {} }, documentElement: options.goSurface ? { getAttribute: name => name === 'data-dsh-app-layout' ? 'drawer' : null, setAttribute: () => {} } : undefined },
  console, AbortController, setInterval: window.setInterval, clearInterval: window.clearInterval, confirm: () => false, alert: message => alerts.push(message),
  fetch: async (url, request) => {
    const method = url.split('/').pop(), args = request.body ? JSON.parse(request.body) : undefined;
    calls.push({ method, args, httpMethod: request.method });
    try { assert.ok(handlers[method], 'unexpected RPC ' + method); const body = await handlers[method](args); return { ok: true, json: async () => body }; }
    catch (error) { throw error; }
  } };
  vm.runInNewContext(source, sandbox);
  const locale = { register: () => () => {}, getSnapshot: () => ({ active: options.language || 'en' }) };
  await sandbox.module.exports.apply({ slots: { inject: (_name, fn) => fn(), register: (_meta, component) => { registry = component; return () => {}; } }, locale });
  function render() { dirty = false; tree = expand(React.createElement(registry, {})); while (effects.length) effects.shift()(); return tree; }
  function nodes(node = tree) { if (node == null) return []; if (Array.isArray(node)) return node.flatMap(nodes); if (typeof node !== 'object') return [node]; return [node, ...node.children.flatMap(nodes)]; }
  function find(predicate, message = 'missing rendered control') { const result = nodes().find(node => typeof node === 'object' && predicate(node)); assert.ok(result, message); return result; }
  const app = { calls, handlers, intervals, opened, alerts, render, nodes, find, storage, dirty: () => dirty,
    text: () => nodes().filter(node => typeof node === 'string' || typeof node === 'number').join('\n'),
    button: (key) => find(node => node.tag === 'button' && node.props.key === key, 'missing button ' + key),
    input: (label) => find(node => ['input', 'select'].includes(node.tag) && node.props['aria-label'] === label, 'missing field ' + label),
    count: method => calls.filter(call => call.method === method).length,
    poll: () => { for (const timer of [...intervals.values()]) timer.fn(); },
    unmount: () => { for (const instance of instances.values()) for (const cleanup of instance.cleanups) cleanup?.(); }, mutations: () => mutations };
  render(); return app;
}
let passed = 0;
async function check(name, test) { await test(); console.log('PASS ' + name); passed++; }

await check('account overview renders every account, default, models and renewal without token references', async () => {
  const app = await harness(); await settle(app);
  for (const text of ['Personal', 'Work', 'a***@example.com', 'b***@example.com', 'Plus', 'Default account', 'Needs attention', 'Renewal', '2 models']) assert.ok(app.text().includes(text), text);
  assert.doesNotMatch(app.text(), /private-a|private-b/);
  assert.equal(app.nodes().filter(n => n?.props?.['data-account-id']).length, 2);
  app.unmount(); assert.equal(app.intervals.size, 0);
});
await check('default and independent model controls target a specific account using POST', async () => {
  const app = await harness({ handlers: { setDefaultAccount: () => ({ ok: true }), setAccountDefaultModel: () => ({ ok: true }) } }); await settle(app);
  app.button('default:b').props.onClick(); await settle(app);
  app.input('Default model · Work').props.onChange({ target: { value: 'gpt-5-mini' } }); await settle(app);
  for (const [method, args] of [['setDefaultAccount', { accountId: 'b' }], ['setAccountDefaultModel', { accountId: 'b', model: 'gpt-5-mini' }]]) {
    const call = app.calls.find(c => c.method === method); assert.deepEqual(call.args, args); assert.equal(call.httpMethod, 'POST');
  }
  assert.equal(app.calls.some(c => /session/i.test(c.method)), false); app.unmount();
});
await check('rename saves the trimmed display name and details show only selected account metadata', async () => {
  const app = await harness({ handlers: { renameAccount: () => ({ ok: true }) } }); await settle(app);
  app.button('rename:b').props.onClick(); app.render();
  app.input('Account name').props.onChange({ target: { value: '  Studio  ' } }); app.render();
  app.button('save-name').props.onClick(); await settle(app);
  assert.deepEqual(app.calls.find(c => c.method === 'renameAccount').args, { accountId: 'b', displayName: 'Studio' });
  app.button('details:b').props.onClick(); app.render(); assert.match(app.text(), /chatgpt-b/); assert.doesNotMatch(app.text(), /private-b/);
  app.unmount();
});
await check('unbind confirmation names the selected account and requires its checkbox even without primitives', async () => {
  const app = await harness({ handlers: { unbindCodex: () => ({ ok: true, revokeFailed: true }) } }); await settle(app);
  app.button('unbind:b').props.onClick(); app.render();
  const dialog = app.find(n => n.props.role === 'dialog'); assert.match(app.nodes(dialog).filter(n => typeof n === 'string').join(' '), /Work/);
  assert.equal(app.button('confirm-unbind').props.disabled, true); app.button('confirm-unbind').props.onClick(); await settle(app); assert.equal(app.count('unbindCodex'), 0);
  app.input('I understand the note above').props.onChange({ target: { checked: true } }); app.render();
  app.button('confirm-unbind').props.onClick(); app.button('confirm-unbind').props.onClick(); await settle(app);
  assert.equal(app.count('unbindCodex'), 1); assert.deepEqual(app.calls.find(c => c.method === 'unbindCodex').args, { accountId: 'b' });
  assert.match(app.text(), /revocation|revoke/i); app.unmount();
});
await check('adding an account uses its returned id for OAuth and serializes browser authorization', async () => {
  const pending = deferred();
  const app = await harness({ handlers: { addCodexAccount: () => ({ ok: true, accountId: 'c' }), startCodexOAuth: () => pending.promise } }); await settle(app);
  app.button('add-account').props.onClick(); app.render();
  app.input('Account name').props.onChange({ target: { value: 'Travel' } }); app.render();
  app.button('save-name').props.onClick(); await settle(app);
  assert.deepEqual(app.calls.find(c => c.method === 'addCodexAccount').args, { displayName: 'Travel', language: 'en' });
  assert.deepEqual(app.calls.find(c => c.method === 'startCodexOAuth').args, { accountId: 'c', language: 'en' });
  assert.equal(app.button('reauth:a').props.disabled, true); assert.equal(app.button('default:b').props.disabled, false);
  pending.resolve({ ok: true, authorizeUrl: 'https://example.invalid/oauth' }); await settle(app);
  assert.equal(app.opened.length, 1); app.unmount();
});
await check('initial loading, empty and retryable failure keep language and update controls', async () => {
  const pending = deferred(); const app = await harness({ handlers: { getCodexBridgeStatus: () => pending.promise } });
  assert.match(app.text(), /Loading/); assert.equal(app.count('addCodexAccount'), 0);
  pending.reject(Error('status offline')); await settle(app); assert.match(app.text(), /status|load/i); assert.ok(app.button('retry-accounts'));
  app.handlers.getCodexBridgeStatus = () => ({ accounts: [], counts: { total: 0, connected: 0, healthy: 0, attention: 0 }, defaultAccountId: null });
  app.button('retry-accounts').props.onClick(); await settle(app); assert.match(app.text(), /No ChatGPT accounts/); assert.ok(app.button('add-account'));
  assert.ok(app.input('Language')); assert.match(app.text(), /Version/); app.unmount();
});
await check('late poll cannot replace a newer mutation and disposed pages ignore late requests', async () => {
  const stale = deferred(); const app = await harness({ handlers: { setDefaultAccount: () => ({ ok: true }) } }); await settle(app);
  app.handlers.getCodexBridgeStatus = () => stale.promise; app.poll();
  app.handlers.getCodexBridgeStatus = () => ({ ...initial, accounts: [entry('a', { displayName: 'Fresh' }), entry('b')], defaultAccountId: 'b' });
  app.button('default:b').props.onClick(); await settle(app);
  stale.resolve(initial); await settle(app); assert.match(app.text(), /Fresh/);
  const late = deferred(); app.handlers.getCodexBridgeStatus = () => late.promise; app.poll(); app.unmount(); const before = app.mutations();
  late.resolve(initial); await settle(app); assert.equal(app.mutations(), before); assert.equal(app.intervals.size, 0);
});
await check('long account lists render safely with malformed dates and partial optional primitives', async () => {
  const accounts = Array.from({ length: 45 }, (_, i) => entry('item-' + i, { expiresAt: 'bad date', lastSyncAt: 'bad date', renew: null }));
  const app = await harness({ primitives: { Button: undefined, Menu: null, IconChevronDownOutlineRegular: 'invalid' }, handlers: { getCodexBridgeStatus: () => ({ accounts }) } }); await settle(app);
  assert.equal(app.nodes().filter(n => n?.props?.['data-account-id']).length, 45); assert.match(app.text(), /item-44/); app.unmount();
});
await check('legacy flat status remains usable and each new account key is translated in all thirteen languages', async () => {
  const app = await harness({ handlers: { getCodexBridgeStatus: () => ({ ...entry('legacy'), accounts: undefined }) } }); await settle(app);
  assert.match(app.text(), /legacy/); app.unmount();
  const keys = Object.keys(LOCALES.en).filter(key => key.startsWith('accounts.')); assert.ok(keys.length >= 25);
  for (const [language, dictionary] of Object.entries(LOCALES)) for (const key of keys) {
    assert.ok(dictionary[key]?.trim(), language + ':' + key);
    if (language !== 'en') assert.notEqual(dictionary[key], LOCALES.en[key], language + ':' + key);
    assert.deepEqual([...dictionary[key].matchAll(/\{\w+\}/g)].map(m => m[0]).sort(), [...LOCALES.en[key].matchAll(/\{\w+\}/g)].map(m => m[0]).sort());
  }
});
await check('failed account actions keep every account visible and display the server error', async () => {
  const app = await harness({ handlers: { setDefaultAccount: () => ({ ok: false, error: { message: 'route busy' } }) } }); await settle(app);
  app.button('default:b').props.onClick(); await settle(app);
  assert.match(app.text(), /route busy/); assert.match(app.text(), /Personal/); assert.match(app.text(), /Work/);
  assert.equal(app.button('default:b').props.disabled, false); app.unmount();
});
await check('raw email is masked and duplicate names retain separate account actions', async () => {
  const app = await harness({ handlers: { getCodexBridgeStatus: () => ({ accounts: [entry('a', { displayName: 'Same', account: { email: 'alice@example.com', plan: 'Pro' } }), entry('b', { displayName: 'Same' })] }), renameAccount: () => ({ ok: true }) } }); await settle(app);
  assert.doesNotMatch(app.text(), /alice@example.com/); assert.match(app.text(), /a\*\*\*@example.com/);
  app.button('rename:b').props.onClick(); app.render(); app.input('Account name').props.onChange({ target: { value: 'Second' } }); app.render(); app.button('save-name').props.onClick(); await settle(app);
  assert.deepEqual(app.calls.find(c => c.method === 'renameAccount').args, { accountId: 'b', displayName: 'Second' }); app.unmount();
});
await check('native confirmation still enforces the checked acknowledgment at the RPC boundary', async () => {
  function RiskConfirmation(props) { return { tag: 'native-risk', props, children: [] }; }
  const app = await harness({ primitives: { RiskConfirmation }, handlers: { unbindCodex: () => ({ ok: true }) } }); await settle(app);
  app.button('unbind:b').props.onClick(); app.render(); let risk = app.find(n => n.tag === 'native-risk');
  risk.props.onConfirm(); await settle(app); assert.equal(app.count('unbindCodex'), 0);
  risk.props.onAcknowledgedChange(true); app.render(); risk = app.find(n => n.tag === 'native-risk'); risk.props.onConfirm(); await settle(app);
  assert.equal(app.count('unbindCodex'), 1); assert.deepEqual(app.calls.find(c => c.method === 'unbindCodex').args, { accountId: 'b' }); app.unmount();
});
await check('page remount during OAuth preserves the authorization lock and exposes its active state', async () => {
  const app = await harness({ handlers: { getCodexBridgeStatus: () => ({ ...initial, accounts: [entry('a', { oauthInFlight: true }), entry('b')] }) } }); await settle(app);
  assert.equal(app.button('reauth:b').props.disabled, true); assert.equal(app.button('add-account').props.disabled, true);
  assert.match(app.text(), /Authorizing/); app.unmount();
});
await check('renewal understands legacy strings and structured state or status values', async () => {
  const variants = [['failed', 'Renewal needs attention'], ['terminal', 'Renewal needs attention'], ['pending', 'Renewing'], ['ok', 'Automatic renewal'],
    [{ state: 'terminal' }, 'Renewal needs attention'], [{ status: 'pending' }, 'Renewing'], [{ state: 'scheduled', nextAttemptAt: Date.now() + 600000 }, 'Next attempt:']];
  for (const [renew, expected] of variants) {
    const app = await harness({ handlers: { getCodexBridgeStatus: () => ({ accounts: [entry('a', { renew })] }) } }); await settle(app);
    assert.ok(app.text().includes(expected), JSON.stringify(renew) + ' renders ' + expected); app.unmount();
  }
});
await check('OAuth serializes only authorization and releases after the host observes completion', async () => {
  let inFlight = false;
  const app = await harness({ handlers: { getCodexBridgeStatus: () => ({ accounts: [entry('a', { oauthInFlight: inFlight }), entry('b')] }),
    startCodexOAuth: () => { inFlight = true; return { ok: true, authorizeUrl: 'https://example.invalid/oauth' }; },
    setAccountDefaultModel: () => ({ ok: true }) } }); await settle(app);
  app.button('reauth:a').props.onClick(); await settle(app);
  assert.equal(app.button('reauth:b').props.disabled, true); assert.equal(app.input('Default model · Work').props.disabled, false);
  app.input('Default model · Work').props.onChange({ target: { value: 'gpt-5-mini' } }); await settle(app); assert.equal(app.count('setAccountDefaultModel'), 1);
  inFlight = false; app.poll(); await settle(app); assert.equal(app.button('reauth:b').props.disabled, false); assert.equal(app.button('add-account').props.disabled, false); app.unmount();
});
await check('account management heading and add action remain above the first card in long lists', async () => {
  const accounts = Array.from({ length: 48 }, (_, i) => entry('long-' + i));
  const app = await harness({ handlers: { getCodexBridgeStatus: () => ({ accounts }) } }); await settle(app);
  const nodes = app.nodes(); const add = app.button('add-account'); const firstCard = app.find(n => n.props['data-account-id'] === 'long-0');
  assert.ok(nodes.indexOf(add) < nodes.indexOf(firstCard), 'add account must be visible before the long list');
  assert.equal(nodes.filter(n => n?.tag === 'button' && n.props.key === 'add-account').length, 1, 'one add entry avoids duplicate tab stops');
  const heading = app.find(n => n.props.id === 'cgpt-binding-title'); assert.ok(app.nodes(heading).includes('Account management')); app.unmount();
});
await check('paused account retry is explicit, targeted, deduplicated and independent of other accounts', async () => {
  const pending = deferred(); let paused = true;
  const app = await harness({ handlers: { getCodexBridgeStatus: () => ({ accounts: [entry('a'), entry('b', { ok: !paused, paused: paused ? { status: 429, retryAt: null, reason: 'quota' } : null, error: paused ? { kind: 'upstream', code: 'models.http', params: { status: 429 } } : null })] }),
    retryAccount: () => pending.promise } }); await settle(app);
  assert.equal(app.count('retryAccount'), 0); assert.match(app.text(), /Paused/); const retry = app.button('retry:b'); assert.match(app.nodes(retry).join(' '), /Retry account/);
  retry.props.onClick(); retry.props.onClick(); await settle(app);
  assert.equal(app.count('retryAccount'), 1); assert.deepEqual(app.calls.find(c => c.method === 'retryAccount').args, { accountId: 'b' });
  assert.equal(app.calls.find(c => c.method === 'retryAccount').httpMethod, 'POST'); assert.equal(app.button('retry:b').props.disabled, true);
  assert.equal(app.button('rename:a').props.disabled, false); assert.equal(app.count('startCodexOAuth'), 0); assert.equal(app.count('setDefaultAccount'), 0);
  paused = false; pending.resolve({ ok: true, accountId: 'b' }); await settle(app);
  assert.equal(app.nodes().some(n => n?.props?.key === 'retry:b'), false); assert.match(app.text(), /Personal/); app.unmount();
});
await check('upstream errors expose retry without a paused record while sign-in errors keep reauthorization', async () => {
  const app = await harness({ handlers: { getCodexBridgeStatus: () => ({ accounts: [entry('a', { error: { kind: 'upstream', message: 'Temporary service error' } }), entry('b', { error: { kind: 'oauth', code: 'token.refresh-terminal' } })] }) } }); await settle(app);
  assert.ok(app.button('retry:a')); assert.equal(app.nodes().some(n => n?.props?.key === 'retry:b'), false); assert.ok(app.button('reauth:b')); app.unmount();
});
await check('DSH Go disables local OAuth buttons and explains the App account page while account switching stays usable', async () => {
  const app = await harness({ goSurface: true, handlers: { setDefaultAccount: () => ({ ok: true }) } }); await settle(app);
  assert.match(app.text(), /account page/i);
  assert.equal(app.button('add-account').props.disabled, true);
  assert.equal(app.button('reauth:a').props.disabled, true);
  assert.equal(app.button('rename:a').props.disabled, false);
  assert.equal(!!app.button('details:a').props.disabled, false);
  assert.equal(app.button('unbind:a').props.disabled, false);
  app.button('default:b').props.onClick(); await settle(app);
  assert.deepEqual(app.calls.find(c => c.method === 'setDefaultAccount').args, { accountId: 'b' });
  assert.equal(app.count('addCodexAccount'), 0); assert.equal(app.count('startCodexOAuth'), 0);
  app.unmount();
});
console.log(`${passed} account client rendering and interaction checks passed`);
