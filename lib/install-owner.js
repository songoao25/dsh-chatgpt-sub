// 谁在管这个包：自更新只有在「包管理器不会把它的改动撤销」的前提下才允许动手。
//
// 背景（2026-12-02 的真实故障）：插件装在 DSH 的 profile 里时，profile/package.json 用
// `git+https://…#<commit>` 钉死了某个提交。包管理器每次 install（装任何别的插件都会触发）
// 都按这个 spec 把 node_modules 里的包还原成那个旧版本；而本插件的自更新在 boot 后 8 秒
// 又把它覆盖成 npm 上的最新版。于是同一份文件被两个主人反复改写：日志里 0.11.1 被
// 「updated」10 次、0.11.4 被「updated」12 次，每次爆发都紧跟一次插件安装。
// 替换窗口里 DSH 重新 compose 并 import 各 entry，就会读到「不属于任何一个完整版本」
// 的包目录，表现为 `dsh-chatgpt-sub: import failed`，并让整个 web boot 失败。
//
// 结论：spec 已经声明了「这个版本由谁决定」时，自更新必须让位。只有 spec 是能容纳新版的
// 范围（^ ~ >= * latest 之类）时，它和插件自更新才不冲突。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// 这些 spec 把来源写死了，包管理器会按它还原，自更新的结果必然被撤销。
const PINNED_SOURCE_PREFIXES = [
  'git+', 'git:', 'github:', 'gitlab:', 'bitbucket:',
  'file:', 'link:', 'portal:', 'workspace:', 'catalog:',
  'http://', 'https://', 'npm:',
]
// 精确版本（可带 v 前缀、预发布后缀、build 元数据）：同样由包管理器决定，不接受被替换成别的版本。
const EXACT_VERSION = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const MANIFEST_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
// 范围 spec 的样子：以数字 / ^ ~ > < = * x / v+数字 开头，或含 || / 空格（复合范围）。
// 不长这样的单个词（beta、next、canary……）是 npm dist-tag：包管理器每次 install 都会按
// tag 重新解析，指向的版本未必是 npm latest，自更新盖上去同样会被还原 —— 也归包管理器。
// 只有 latest 这个 tag 例外：它本来就指向 npm latest，与自更新的目标一致，不冲突。
const RANGE_LIKE = /^(?:v?\d|[\^~><=*xX])|(?:\|\||\s)/
const DIST_TAG = /^[A-Za-z][A-Za-z0-9._-]*$/

// 从包目录往上找「声明了这个包的 manifest」。npm 布局在 node_modules/<name> 的任意深度都可能
// 出现，profile 的 package.json 就在 node_modules 的上一级，所以向上找比写死路径稳。
export function readDependencySpec(packageDir, packageName, maxDepth) {
  if (typeof packageDir !== 'string' || packageDir === '' || typeof packageName !== 'string') return null
  const limit = Number.isInteger(maxDepth) && maxDepth > 0 ? maxDepth : 8
  let dir = packageDir
  for (let depth = 0; depth < limit; depth += 1) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      let json = null
      try { json = JSON.parse(readFileSync(manifest, 'utf8')) } catch (err) { json = null }
      if (json && typeof json === 'object') {
        for (const field of MANIFEST_FIELDS) {
          const table = json[field]
          const spec = table && typeof table === 'object' ? table[packageName] : undefined
          if (typeof spec === 'string' && spec.trim() !== '') {
            return { spec: spec.trim(), manifest: manifest, field: field }
          }
        }
      }
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

// owner 的三种取值：
//   'package-manager' —— spec 钉死来源、精确版本或 dist-tag，自更新会让位（skip，不联网、不写盘）
//   'self'            —— spec 是范围，自更新与包管理器不冲突
//   'unknown'         —— 没有任何 manifest 声明它（直接放进 node_modules / 单包解压使用），
//                        没有别人会来还原它，按「自更新可用」处理，保持原有行为。
export function describeInstallOwner(packageDir, packageName, options) {
  const config = options || {}
  const dep = readDependencySpec(packageDir, packageName, config.maxDepth)
  if (!dep) {
    return { owner: 'unknown', selfUpdateAllowed: true, spec: null, manifest: null, field: null }
  }
  const spec = dep.spec
  let reason = null
  if (PINNED_SOURCE_PREFIXES.some(function (prefix) { return spec.startsWith(prefix) })) reason = 'pinned-source'
  else if (EXACT_VERSION.test(spec)) reason = 'pinned-version'
  else if (spec !== 'latest' && DIST_TAG.test(spec) && !RANGE_LIKE.test(spec)) reason = 'pinned-tag'
  return {
    owner: reason ? 'package-manager' : 'self',
    selfUpdateAllowed: !reason,
    reason: reason,
    spec: spec,
    manifest: dep.manifest,
    field: dep.field,
  }
}
