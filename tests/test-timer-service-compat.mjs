// Issue #122: DSH 0.4.0-alpha.2 renamed the timer service 'timer' -> 'std:timer'.
// A hard-coded top-level inject of either name leaves the plugin pending forever
// on the other host generation. Periodic sync must be scheduled exactly once
// whichever name the host provides, and the plugin must still apply with neither.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const temporary = mkdtempSync(join(tmpdir(), 'chatgpt-sub-timer-compat-'))
process.env.DSH_HOME = temporary
process.env.DSH_CHATGPT_DATA_DIR = join(temporary, 'data')
process.env.DSH_CHATGPT_AUTH = join(temporary, 'synthetic-auth.json')
writeFileSync(process.env.DSH_CHATGPT_AUTH, '{"fixture":"preserve"}')
process.env.DSH_CHATGPT_SELF_UPDATE = 'off'
globalThis.fetch = async () => { throw new Error('network disabled in timer-compat test') }

const plugin = (await import('../lib/index.js')).default
assert.deepEqual(plugin.inject, ['credentials', 'settings', 'shell'], 'no hard-coded timer name in top-level inject')

const host = readFileSync(new URL('../src/host.js', import.meta.url), 'utf8')
assert.doesNotMatch(host, /ctx\.interval\(/)
assert.match(host, /\['std:timer', 'timer'\]/)

function makeCtx(available) {
  const captured = { intervals: [], injected: [], cleanups: [] }
  const ctx = {
    effect(fn) { return fn() },
    get: () => undefined,
    credentials: {},
    settings: {},
    shell: { run: async () => ({ exitCode: 0 }) },
    inject(services, cb) {
      captured.injected.push(services.join('+'))
      const timerService = services.find((name) => name === 'std:timer' || name === 'timer')
      if (timerService) {
        if (available.includes(timerService)) {
          const cleanup = cb({ interval(fn, ms) { captured.intervals.push(ms); return () => captured.cleanups.push(timerService) } })
          if (typeof cleanup === 'function') captured.cleanups.push('cb:' + timerService)
          captured['cleanup_' + timerService] = cleanup
        }
        return () => {}
      }
      cb({
        effect(fn) { const d = fn(); return () => { if (typeof d === 'function') d() } },
        connection: { requestRejection: () => undefined },
        webServer: { register: () => () => {} },
      })
      return () => {}
    },
  }
  return { captured, ctx }
}

for (const [label, available] of [
  ['new host (std:timer only)', ['std:timer']],
  ['old host (timer only)', ['timer']],
  ['transition host (both names)', ['std:timer', 'timer']],
  ['no timer service at all', []],
]) {
  const { captured, ctx } = makeCtx(available)
  plugin.apply(ctx)
  const expected = available.length ? 1 : 0
  assert.equal(captured.intervals.length, expected, label + ': periodic sync scheduled exactly once')
  if (expected) assert.deepEqual(captured.intervals, [10 * 60 * 1000], label + ': 10min sync interval')
  assert.ok(captured.injected.includes('std:timer') && captured.injected.includes('timer'), label + ': both names probed')
  console.log('PASS  ' + label)
}

rmSync(temporary, { recursive: true, force: true })
console.log('test-timer-service-compat: all passed')
