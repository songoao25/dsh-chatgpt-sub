// 版本归属探测 + 「自更新不得与包管理器抢同一个包」的单测
// 用法：node tests/test-install-owner.mjs
//
// 复现的故障（2026-12-02）：profile/package.json 把本插件钉在 git+…#<commit>（0.11.1），
// 包管理器每次 install 都还原成 0.11.1，自更新又覆盖成 0.11.4 —— 同一份包被反复改写，
// 替换窗口里 DSH 重新 import 就失败（`dsh-chatgpt-sub: import failed`），web boot 整体失败。
// 因此这里的断言分两层：spec 解析正确；归属不在自己手上时，runOnce 绝不下载/写盘。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSelfUpdater } from '../src/self-update.js'
import { describeInstallOwner, readDependencySpec } from '../src/install-owner.js'

let passed = 0
let failed = 0
const failures = []

async function ok(label, fn) {
  try {
    await fn()
    passed += 1
    console.log('PASS  ' + label)
  } catch (error) {
    failed += 1
    failures.push(label + ' → ' + error.message)
    console.log('FAIL  ' + label + ' → ' + error.message)
  }
}

function makeProfile(spec, options) {
  const config = options || {}
  const profile = mkdtempSync(join(tmpdir(), 'dsh-owner-profile-'))
  const packageDir = join(profile, 'node_modules', 'dsh-chatgpt-sub')
  mkdirSync(packageDir, { recursive: true })
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: 'dsh-chatgpt-sub', version: config.version || '0.11.4' }) + '\n')
  if (spec !== undefined) {
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'dsh-profile',
      dependencies: config.into ? { [config.into]: spec } : { 'dsh-chatgpt-sub': spec },
    }) + '\n')
  }
  return { profile, packageDir }
}

function cleanup(...dirs) {
  for (const dir of dirs) { try { rmSync(dir, { recursive: true, force: true }) } catch (err) {} }
}

const registryLatest = (version) => ({
  ok: true,
  json: async () => ({ version, dist: { integrity: 'sha512-' + 'A'.repeat(88) } }),
})
function countingFetch(release) {
  const calls = []
  const impl = async (url) => { calls.push(url); return release ? release() : { ok: false, json: async () => null } }
  impl.calls = calls
  return impl
}

async function run() {
  // ---- spec 解析 ----
  await ok('git+ 钉提交 → 归包管理器，自更新让位', () => {
    const { profile, packageDir } = makeProfile('git+https://github.com/songoao25/dsh-chatgpt-subscription.git#14b0f024fcecd1b81b9b920e493fde7739f37f25')
    try {
      const owner = describeInstallOwner(packageDir, 'dsh-chatgpt-sub')
      assert.equal(owner.owner, 'package-manager')
      assert.equal(owner.reason, 'pinned-source')
      assert.equal(owner.selfUpdateAllowed, false)
      assert.match(owner.spec, /^git\+https:/)
    } finally { cleanup(profile) }
  })

  await ok('精确版本 pin → 归包管理器', () => {
    for (const spec of ['0.11.4', 'v0.11.4', '0.11.4-beta.1']) {
      const { profile, packageDir } = makeProfile(spec)
      try {
        const owner = describeInstallOwner(packageDir, 'dsh-chatgpt-sub')
        assert.equal(owner.reason, 'pinned-version', spec)
        assert.equal(owner.selfUpdateAllowed, false, spec)
      } finally { cleanup(profile) }
    }
  })

  await ok('精确版本带 build 元数据同样是钉死的版本', () => {
    for (const spec of ['0.11.4+build.1', 'v0.11.4-beta.1+exp.sha.5114f85']) {
      const { profile, packageDir } = makeProfile(spec)
      try {
        assert.equal(describeInstallOwner(packageDir, 'dsh-chatgpt-sub').reason, 'pinned-version', spec)
        assert.equal(describeInstallOwner(packageDir, 'dsh-chatgpt-sub').selfUpdateAllowed, false, spec)
      } finally { cleanup(profile) }
    }
  })

  await ok('file:/github:/npm:/catalog: 等非 registry 来源 → 归包管理器', () => {
    for (const spec of ['file:F:/pkgs/dsh-chatgpt-sub', 'github:user/repo#abc', 'link:../x', 'https://example.test/p.tgz', 'npm:other@1.0.0', 'catalog:']) {
      const { profile, packageDir } = makeProfile(spec)
      try {
        assert.equal(describeInstallOwner(packageDir, 'dsh-chatgpt-sub').selfUpdateAllowed, false, spec)
      } finally { cleanup(profile) }
    }
  })

  await ok('裸 dist-tag（beta/next）→ 归包管理器，latest 例外', () => {
    for (const spec of ['beta', 'next', 'canary']) {
      const { profile, packageDir } = makeProfile(spec)
      try {
        const owner = describeInstallOwner(packageDir, 'dsh-chatgpt-sub')
        assert.equal(owner.reason, 'pinned-tag', spec)
        assert.equal(owner.selfUpdateAllowed, false, spec)
      } finally { cleanup(profile) }
    }
    const { profile, packageDir } = makeProfile('latest')
    try {
      // latest 本来就指向 npm 最新版，与自更新目标一致，不冲突。
      assert.equal(describeInstallOwner(packageDir, 'dsh-chatgpt-sub').owner, 'self')
    } finally { cleanup(profile) }
  })

  await ok('范围 spec（^ ~ >= * latest / x）→ 自更新可用', () => {
    for (const spec of ['^0.11.4', '~0.11.4', '>=0.10.0', '*', 'latest', '0.11.x', '^0.11.0 || ^0.12.0']) {
      const { profile, packageDir } = makeProfile(spec)
      try {
        const owner = describeInstallOwner(packageDir, 'dsh-chatgpt-sub')
        assert.equal(owner.owner, 'self', spec)
        assert.equal(owner.selfUpdateAllowed, true, spec)
        assert.equal(owner.reason, null, spec)
      } finally { cleanup(profile) }
    }
  })

  await ok('没有任何 manifest 声明它 → unknown，保持原有自更新行为', () => {
    const { profile, packageDir } = makeProfile(undefined)
    try {
      const owner = describeInstallOwner(packageDir, 'dsh-chatgpt-sub')
      assert.equal(owner.owner, 'unknown')
      assert.equal(owner.selfUpdateAllowed, true)
      assert.equal(readDependencySpec(packageDir, 'dsh-chatgpt-sub'), null)
    } finally { cleanup(profile) }
  })

  await ok('manifest 在更上层（node_modules 嵌套）也能找到', () => {
    const profile = mkdtempSync(join(tmpdir(), 'dsh-owner-nested-'))
    const packageDir = join(profile, 'node_modules', '.pnpm', 'dsh-chatgpt-sub@0.11.4', 'node_modules', 'dsh-chatgpt-sub')
    mkdirSync(packageDir, { recursive: true })
    writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: 'dsh-chatgpt-sub', version: '0.11.4' }) + '\n')
    writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { 'dsh-chatgpt-sub': '0.11.4' } }) + '\n')
    try {
      const owner = describeInstallOwner(packageDir, 'dsh-chatgpt-sub')
      assert.equal(owner.reason, 'pinned-version')
      assert.equal(owner.manifest, join(profile, 'package.json'))
    } finally { cleanup(profile) }
  })

  await ok('别的包被声明 / 清单损坏都不误判成本包', () => {
    const { profile, packageDir } = makeProfile('^1.0.0', { into: 'dsh-other' })
    try {
      assert.equal(describeInstallOwner(packageDir, 'dsh-chatgpt-sub').owner, 'unknown')
      writeFileSync(join(profile, 'package.json'), '{ not json')
      assert.equal(describeInstallOwner(packageDir, 'dsh-chatgpt-sub').owner, 'unknown')
    } finally { cleanup(profile) }
  })

  // ---- 行为：归属不在自己手上时绝不落地 ----
  await ok('归包管理器时 runOnce 不下载、不写盘，返回 skipped 原因', async () => {
    const { profile, packageDir } = makeProfile('git+https://github.com/songoao25/dsh-chatgpt-subscription.git#14b0f02')
    const dataDir = mkdtempSync(join(tmpdir(), 'dsh-owner-data-'))
    const fetchImpl = countingFetch(() => registryLatest('99.0.0'))
    try {
      const updater = createSelfUpdater({
        packageDir, dataDir, runningVersion: '0.11.4', fetch: fetchImpl,
        now: () => 1700000000000,
      })
      updater.loadState()
      const result = await updater.run()
      assert.equal(result.skipped, 'managed-by-package-manager')
      // 只发了一次「有没有新版」的查询，绝无 tarball 下载
      assert.equal(fetchImpl.calls.length, 1, JSON.stringify(fetchImpl.calls))
      assert.match(fetchImpl.calls[0], /\/dsh-chatgpt-sub\/latest$/)
      // 包文件一个字节都没动，也没有备份目录
      assert.equal(updater.getState().diskVersion, '0.11.4')
      // 只有本来就存在的 package.json，没有新增/改写任何分发内容
      assert.deepEqual(updater._internal.listPayloadFiles(packageDir).sort(), ['package.json'])
      assert.deepEqual(Object.keys(updater.getState().installOwner).sort(), ['owner', 'reason', 'selfUpdateAllowed', 'spec'])
      assert.equal(updater.getState().installOwner.reason, 'pinned-source')
    } finally { cleanup(profile, dataDir) }
  })

  await ok('手动安装同样被拦（manual 不能绕过归属）', async () => {
    const { profile, packageDir } = makeProfile('0.11.4')
    const dataDir = mkdtempSync(join(tmpdir(), 'dsh-owner-data-'))
    const fetchImpl = countingFetch(() => registryLatest('99.0.0'))
    try {
      const updater = createSelfUpdater({ packageDir, dataDir, runningVersion: '0.11.4', fetch: fetchImpl })
      updater.loadState()
      const result = await updater.run({ manual: true })
      assert.equal(result.skipped, 'managed-by-package-manager')
      assert.equal(fetchImpl.calls.length, 1)
    } finally { cleanup(profile, dataDir) }
  })

  await ok('检查更新（mode:check）仍能报告有新版', async () => {
    const { profile, packageDir } = makeProfile('git+https://example.test/repo.git')
    const dataDir = mkdtempSync(join(tmpdir(), 'dsh-owner-data-'))
    const fetchImpl = countingFetch(() => registryLatest('99.0.0'))
    try {
      const updater = createSelfUpdater({ packageDir, dataDir, runningVersion: '0.11.4', fetch: fetchImpl })
      updater.loadState()
      const result = await updater.run({ mode: 'check' })
      assert.equal(result.checkedOnly, true)
      assert.equal(result.latest, '99.0.0')
      assert.equal(fetchImpl.calls.length, 1)
    } finally { cleanup(profile, dataDir) }
  })

  await ok('归属为自己（范围 spec）时照常进入安装流程', async () => {
    const { profile, packageDir } = makeProfile('^0.11.4')
    const dataDir = mkdtempSync(join(tmpdir(), 'dsh-owner-data-'))
    const fetchImpl = countingFetch(() => registryLatest('0.12.0'))
    try {
      const updater = createSelfUpdater({ packageDir, dataDir, runningVersion: '0.11.4', fetch: fetchImpl })
      updater.loadState()
      const result = await updater.run()
      assert.notEqual(result.skipped, 'managed-by-package-manager')
      // 两条请求：latest 查询 + 下载 tarball（桩应答不是合法压缩包，因此这次安装必然失败，
      // 但「有没有动手」正是本用例要证明的东西）
      assert.equal(fetchImpl.calls.length, 2, JSON.stringify(fetchImpl.calls))
    } finally { cleanup(profile, dataDir) }
  })

  await ok('显式 force（宿主改写 installOwner）能恢复自更新', async () => {
    const { profile, packageDir } = makeProfile('git+https://example.test/repo.git')
    const dataDir = mkdtempSync(join(tmpdir(), 'dsh-owner-data-'))
    const fetchImpl = countingFetch(() => registryLatest('0.12.0'))
    try {
      const owner = describeInstallOwner(packageDir, 'dsh-chatgpt-sub')
      owner.selfUpdateAllowed = true
      owner.reason = 'forced'
      const updater = createSelfUpdater({ packageDir, dataDir, runningVersion: '0.11.4', fetch: fetchImpl, installOwner: owner })
      updater.loadState()
      const result = await updater.run()
      assert.notEqual(result.skipped, 'managed-by-package-manager')
      assert.equal(fetchImpl.calls.length, 2, JSON.stringify(fetchImpl.calls))
      assert.equal(updater.getState().installOwner.reason, 'forced')
    } finally { cleanup(profile, dataDir) }
  })

  console.log('\n' + passed + ' PASS / ' + failed + ' FAIL')
  if (failed > 0) {
    console.log('失败用例：\n- ' + failures.join('\n- '))
    process.exit(1)
  }
}

run().catch((error) => {
  console.error('测试脚本异常：' + (error && error.stack ? error.stack : error))
  process.exit(1)
})
