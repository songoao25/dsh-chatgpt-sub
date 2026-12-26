// DSH Go surface, metadata, safe-area and login fallback guards.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LOCALES } from '../src/locales.js'

const root = join(fileURLToPath(new URL('..', import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const client = readFileSync(join(root, 'src', 'client-bundle.js'), 'utf8')
const host = readFileSync(join(root, 'src', 'host.js'), 'utf8')

assert.equal(pkg.dshGo.v, 1, 'dshGo manifest protocol v1')
assert.equal(typeof pkg.dshGo.minApp, 'string'); assert.ok(pkg.dshGo.minApp.length > 0)
assert.equal(pkg.dshGo.title.zh.length > 0, true); assert.equal(pkg.dshGo.title.en.length > 0, true)
assert.equal(typeof pkg.dshGo.contributes, 'object')

// Pull the pure surface detector out of the client bundle and exercise its signals.
const signature = '    function dshGoSurfaceEnabled() {'
const start = client.indexOf(signature)
assert.ok(start >= 0, 'DSH Go surface detector must exist')
const open = client.indexOf('{', start); let depth = 0, end = -1
for (let i = open; i < client.length; i++) { if (client[i] === '{') depth++; else if (client[i] === '}') { depth--; if (depth === 0) { end = i + 1; break } } }
assert.ok(end > open, 'surface detector must be closed')
const detector = new Function('document', 'window', client.slice(start, end) + '; return dshGoSurfaceEnabled;')
const doc = (attrs, writes = []) => ({ documentElement: { getAttribute: name => Object.hasOwn(attrs, name) ? attrs[name] : null, setAttribute: (name, value) => { attrs[name] = value; writes.push([name, value]) } } })
assert.equal(detector(doc({}), {})(), false, 'ordinary desktop has no Go signal')
assert.equal(detector(doc({ 'data-dsh-app-layout': 'drawer' }), {})(), true, 'Go web layout attribute enables Go')
assert.equal(detector(doc({ 'data-dsh-go-island': '' }), {})(), true, 'Go island attribute enables Go')
const attrs = {}; const writes = []
assert.equal(detector(doc(attrs, writes), { location: { hash: '#dsh-go-island=1' } })(), true, 'hash signal enables Go')
assert.equal(attrs['data-dsh-go-island'], '1', 'hash signal is normalized onto html for CSS')
assert.equal(writes.length, 1)

for (const pattern of [
  /:root\[data-dsh-app-layout\], :root\[data-dsh-go-island\]/,
  /--dshgo-safe-bottom: var\(--dsh-app-inset-bottom, env\(safe-area-inset-bottom, 0px\)\)/,
  /:root\[data-dsh-app-layout\] \.cgpt-page/,
  /--dshgo-config-page-x/,
  /--dshgo-accent-soft/,
  /overflow-x: clip/,
  /cgpt-alert--go/,
  /var goSurface = dshGoSurfaceEnabled\(\)/,
  /disabled: oauthBusy \|\| !!pending\.__add \|\| goSurface/,
  /if \(goSurface\) return Promise\.resolve\(null\)/,
  /if \(goSurface\) addArgs\.surface = 'go'/,
]) assert.match(client, pattern, 'client Go adaptation: ' + pattern)
for (const pattern of [
  /ctx\.inject\(\['appAuth'\]/,
  /function goLoginUnsupported\(args\)/,
  /goLoginUnsupported\(args\)/,
  /oauth\.go-app-login/,
]) assert.match(host, pattern, 'host Go login guard: ' + pattern)

for (const language of Object.keys(LOCALES)) {
  for (const key of ['ui.goLoginNotice', 'ui.goLoginDisabled', 'error.oauth.go-app-login', 'ui.updateSourcePinned', 'ui.updateSourceLocal']) {
    assert.equal(typeof LOCALES[language][key], 'string', language + ' missing ' + key)
    assert.ok(LOCALES[language][key].length > 0, language + ' empty ' + key)
  }
}
assert.match(LOCALES.zh['ui.goLoginNotice'], /账号页/)
assert.match(LOCALES.en['ui.goLoginNotice'], /account page/i)
assert.equal(LOCALES.zh['ui.goLoginDisabled'].includes('账号页'), true)
console.log('DSH Go surface detection, safe-area styles, dshGo metadata and login guard: PASS')
