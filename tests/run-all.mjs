// dsh-chatgpt-sub — 全量测试入口
// 用法：node tests/run-all.mjs（或 npm test）
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(fileURLToPath(new URL('../package.json', import.meta.url)))
const files = [
  'test-update-host.mjs',
  'test-update-client.mjs',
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
  'test-proxy-classification.mjs',
  'test-failure-paths.mjs',
  'test-install-owner.mjs',
  'test-proxy-options.mjs',
]

let allPass = true
for (const f of files) {
  console.log(`\n=== ${f} ===`)
  const res = spawnSync(process.execPath, [join(root, 'tests', f)], { stdio: 'inherit', cwd: root, env: { ...process.env, DSH_CHATGPT_SELF_UPDATE: 'off' } })
  if (res.status !== 0) allPass = false
}

console.log('\n' + (allPass ? '全量测试全部通过' : '存在失败用例'))
process.exit(allPass ? 0 : 1)
