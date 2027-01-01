// DSH 托管 registry 安装：profile 精确版本（如 1.1.4）不是「不能自动更新」的理由。
// 回归：宿主路由 hostAuto=true 时，自更新 install-owner 闸门不得出现在状态 payload 里，
// 否则设置页会把全自动更新显示成「被 profile 钉死、只提示不覆盖」。
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const temporary = mkdtempSync(join(tmpdir(), 'subscription-host-managed-test-'));
const profileDir = join(temporary, 'profiles', 'web');
const packageDir = join(profileDir, 'node_modules', 'dsh-chatgpt-sub');
const dataDir = join(temporary, 'update-data');
const originalFetch = globalThis.fetch;
const names = ['DSH_HOME', 'DSH_CHATGPT_DATA_DIR', 'DSH_CHATGPT_AUTH', 'DSH_CHATGPT_SELF_UPDATE'];
const oldEnvironment = Object.fromEntries(names.map(name => [name, process.env[name]]));
const disposers = [];
let route;
let server;
try {
  mkdirSync(packageDir, { recursive: true });
  cpSync(new URL('../lib/', import.meta.url), join(packageDir, 'lib'), { recursive: true });
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: 'dsh-chatgpt-sub', type: 'module', version: '1.1.4' }));
  // DSH 插件管理器把依赖存成精确版本；旧逻辑会把它当成 selfUpdateAllowed=false。
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'dsh-profile-web', private: true, dependencies: { 'dsh-chatgpt-sub': '1.1.4' } }));
  process.env.DSH_HOME = temporary;
  process.env.DSH_CHATGPT_DATA_DIR = dataDir;
  process.env.DSH_CHATGPT_AUTH = join(temporary, 'synthetic-auth.json');
  delete process.env.DSH_CHATGPT_SELF_UPDATE;
  const pluginManager = {
    async listBundles() { return [{ name: 'dsh-chatgpt-sub', update: 'registry', version: '1.1.4', source: 'dsh-chatgpt-sub@1.1.4' }] },
    async listVersions() { throw new Error('getUpdateState on an up-to-date install must not query version list') },
    async updateBundle() { throw new Error('getUpdateState must not install') },
  };
  globalThis.fetch = async url => {
    const target = new URL(url);
    assert.equal(target.origin + target.pathname, 'https://registry.npmjs.org/dsh-chatgpt-sub/latest');
    return new Response(JSON.stringify({ version: '1.1.4', name: 'dsh-chatgpt-sub' }));
  };
  const effect = fn => { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); };
  const plugin = (await import(pathToFileURL(join(packageDir, 'lib/index.js')))).default;
  plugin.apply({
    effect, credentials: {}, settings: {}, interval() {},
    get(name) { return name === 'pluginManager' ? pluginManager : undefined },
    inject(_names, fn) { fn({ effect, connection: { requestRejection: () => undefined }, webServer: { register(value) { route = value; return () => {}; } } }); },
  });
  assert.ok(route, 'plugin must register its HTTP handler');
  server = createServer(route.handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + route.path + '/';
  const response = await originalFetch(base + 'getUpdateState');
  assert.equal(response.status, 200);
  const state = (await response.json());
  assert.equal(state.runningVersion, '1.1.4');
  assert.equal(state.latest, '1.1.4');
  assert.equal(state.managedByHost, true);
  assert.equal(state.hostAuto, true);
  assert.equal(state.officialAvailable, true);
  assert.equal(state.installOwner, null, 'host-managed installs must not expose the self-update install-owner gate');
  assert.equal(state.available, false);
  assert.equal(state.disabled, false);
  console.log('host-managed exact-pin state exposes auto update without self-update install-owner gate: PASS');
} finally {
  for (const dispose of disposers.reverse()) dispose();
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  globalThis.fetch = originalFetch;
  for (const name of names) if (oldEnvironment[name] === undefined) delete process.env[name]; else process.env[name] = oldEnvironment[name];
  rmSync(temporary, { recursive: true, force: true });
}
