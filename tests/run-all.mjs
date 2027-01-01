// dsh-chatgpt-sub — 全量测试入口
// 用法：node tests/run-all.mjs（或 npm test）
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(fileURLToPath(new URL('../package.json', import.meta.url)))
const files = [
  'test-update-host.mjs',
  'test-update-host-managed.mjs',
  'test-update-client.mjs',
  'test-update-routing.mjs',
  'test-go-surface.mjs',
  'test-self-update.mjs',
  'test-oauth-localization.mjs',
  'test-npm-verification.mjs',
  'test-multilingual.mjs',
  'test-language-runtime.mjs',
  'test-alpha4-client-contract.mjs',
  'test-locale-copy.mjs',
  'test-install-docs.mjs',
  'test-release-chain.mjs',
  'test-source-guards.mjs',
  'test-siwc-host.mjs',
  'test-codex-quota.mjs',
  'test-siwc-flow.mjs',
  'test-network-diagnostics.mjs',
  'test-connection-compat.mjs',
  'test-timer-service-compat.mjs',
  'test-oauth-browser-compat.mjs',
  'test-proxy-classification.mjs',
  'test-failure-paths.mjs',
  'test-install-owner.mjs',
  'test-proxy-options.mjs',
  'test-session-affinity.mjs',
  'test-account-storage.mjs',
  'test-account-migration.mjs',
  'test-legacy-rollback-runtime.mjs',
  'test-account-security.mjs',
  'test-account-client.mjs',
  'test-multi-account.mjs',
  'test-account-hardening.mjs',
  'test-rc-runtime.mjs',
]

let passed = 0, failed = 0, skipped = 0
for (const f of files) {
  console.log(`\n=== ${f} ===`)
  if (f === 'test-rc-runtime.mjs' && !process.env.DSH_RC_RUNTIME_ROOT) {
    console.log('SKIP 独立 DSH 兼容验证：需设置 DSH_RC_RUNTIME_ROOT，本次不计入通过')
    skipped++
    continue
  }
  const res = spawnSync(process.execPath, [join(root, 'tests', f)], { stdio: 'inherit', cwd: root, env: { ...process.env, DSH_CHATGPT_SELF_UPDATE: 'off' } })
  if (res.status === 0) passed++
  else failed++
}

console.log(`\n测试入口：通过 ${passed}，失败 ${failed}，跳过 ${skipped}`)
process.exit(failed === 0 ? 0 : 1)
