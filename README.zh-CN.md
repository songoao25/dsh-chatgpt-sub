# ChatGPT 订阅

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/songoao25/dsh-chatgpt-sub)](https://github.com/songoao25/dsh-chatgpt-sub/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/songoao25/dsh-chatgpt-sub)](https://github.com/songoao25/dsh-chatgpt-sub/forks)
[![Last commit](https://img.shields.io/github/last-commit/songoao25/dsh-chatgpt-sub)](https://github.com/songoao25/dsh-chatgpt-sub/commits)
[![Issues](https://img.shields.io/github/issues/songoao25/dsh-chatgpt-sub)](https://github.com/songoao25/dsh-chatgpt-sub/issues)

[English](README.md) | **简体中文**

[![Release](https://img.shields.io/github/v/release/SONGOAO25/dsh-chatgpt-sub)](https://github.com/SONGOAO25/dsh-chatgpt-sub/releases)
[![npm 版本](https://img.shields.io/npm/v/dsh-chatgpt-sub)](https://www.npmjs.com/package/dsh-chatgpt-sub)
[![npm 下载量](https://badgen.net/npm/dt/dsh-chatgpt-sub?label=downloads)](https://www.npmjs.com/package/dsh-chatgpt-sub)
[![npm 月下载量](https://badgen.net/npm/dm/dsh-chatgpt-sub?label=downloads%2Fmonth)](https://www.npmjs.com/package/dsh-chatgpt-sub)

一个 DeepSeek Harness 插件：通过 OpenAI 官方的 **Sign in with ChatGPT**（面向开源客户端的 ChatGPT 套餐额度）连接 ChatGPT 账号，在 DSH 中使用该账号可用的模型。

需要 **ChatGPT Plus 或 Pro** 账号，并在登录时允许本应用使用套餐额度。Free、Team、Enterprise、Edu 不在 OpenAI 当前预览范围内。如果你把本插件放进收费产品或远程托管服务，需要走 OpenAI 的[申请表](https://openai.com/form/sign-in-with-chatgpt-interest/)；开源自建、本机运行走官方文档里的自动流程，见 [OpenAI SIWC 文档](https://developers.openai.com/siwc/token-sharing-open-source)。

## 功能

插件页提供多账号管理中心。每个账号分别展示名称、脱敏邮箱、套餐、续期状态、模型数量和默认模型；支持添加账号、改名、查看详情、单独重新授权和解绑。模型选择器通过 **ChatGPT · 账号名称** 区分各账号，迁移的旧账号保留原来的 **ChatGPT** Provider。

每个账号有自己的凭据记录、刷新锁、模型目录、Provider 和本地代理，多个账号可并行请求。设为默认账号只影响新会话的默认模型选择；已有会话继续引用原 Provider。遇到套餐限额时只提示对应账号，用户自行决定后续选择，插件不自动轮换账号。

模型列表来自登录账号自己的目录，选择器里就是该套餐实际可用的模型。首次登录会把本机注册成一个名为 **DSH ChatGPT 订阅** 的 agent；可以在 ChatGPT 的 **设置 → 连接** 里查看或断开，在 **设置 → 用量** 里给单个应用设每周上限。

配套的[底部信息栏](https://github.com/songoao25/dsh-bottom-info-bar)读取本插件的账号注册信息；如果本机存在 Codex 登录文件，还会查询 Codex 用量接口，显示 5 小时 / 每周 / 月度窗口。没有 Codex 登录时只显示账号、套餐与有效期，并提供 ChatGPT 用量页入口。按应用的每周限额由用户在 ChatGPT 设置里管理，不由本插件代管。

## 安装

**推荐：在 DSH 里按包名从 npm 安装。** 打开 DSH **插件 → 添加插件**，填 npm 包名：

```
dsh-chatgpt-sub
```

DSH 会去 npm 查这个名字、用 pnpm 装好 —— 不用克隆仓库，也不跑构建。包自 2026-10-13 起在 npm 公开。

使用命令行启动的网页端，也可以执行：

```bash
dsh plugin --profile web add dsh-chatgpt-sub
```

npm 连不上时，改填仓库地址兜底 —— 仓库已包含构建文件，填地址安装同样不需要构建：

```
https://github.com/SONGOAO25/dsh-chatgpt-sub
```

装完**重启 DSH**，只刷新页面不够。桌面客户端请使用 **插件 → 添加插件**；它的配置由客户端管理，不能通过命令行安装。

本地安装、Windows 说明、更新与故障排查见 [docs/INSTALL.md](docs/INSTALL.md)。

## 设置

**上下文窗口**：DSH 按账号目录中各模型的 `context_window` 计算，缺失时回退到提供方默认值（未自定义时为 128,000）。如需使用目录声明的更大窗口 `max_context_window`，请设置环境变量 `DSH_CHATGPT_EXTENDED_CONTEXT=on` 后启动 DSH。取消该变量并重启即可切回。切换模式会刷新目录；失败时保留缓存模型信息，但关闭扩展模式立即退出自动扩展预算，使用已缓存的普通窗口或提供方默认值，直至目录刷新成功。自定义的提供方默认值和逐模型覆盖值优先。该设置只调整本地压缩预算，不改变输出上限或账号权限。长请求可能消耗更多套餐额度。

进入 **插件 → ChatGPT 订阅**，点击「添加 ChatGPT 账号」，在浏览器中完成官方授权，并在授权页允许**使用 ChatGPT 套餐额度**。继续添加其他账号时，已经连接的账号保持运行。页面显示「已连接」后，在对话模型选择器中选择对应账号的 ChatGPT 模型。如果授权页面没有打开，请允许 DSH 的弹窗。

浏览器只会在插件校验登录信息并连接到 DSH 后显示成功。如果拒绝了套餐额度，这次绑定不会保存，请重新绑定并允许；其他失败请返回插件页查看原因，不要分享登录文件或授权网址。

「重新绑定」使用目标账号保存的 issued client_id 和身份提示，返回身份校验一致后才更新其凭据；「解绑」只尝试撤销目标账号的 renewable session、删除其活动凭据与自有 Provider，其他账号继续运行。远程撤销未确认时页面会明确提示。邮箱相同但 OAuth 注册不同的账号分别保存。插件不导入浏览器 Cookie 或 Codex CLI 登录。

插件页的**网络代理**提供三种模式：**直连**、**走系统代理**、**指定代理端口**。本插件的所有出站请求（登录、续期、模型列表、更新检查与下载、Codex 额度续期）都按这里的选择走，保存后下一次请求立即生效，不用重启 DSH。系统代理在 Windows 上读取系统代理设置，在 macOS 上读取 `scutil --proxy`；没有可用的系统 HTTP 代理时，会回退到 `HTTPS_PROXY` 等代理环境变量。这个选项不支持自动代理脚本（PAC）和 SOCKS 代理，请改用**指定代理端口**填写本地 HTTP 代理。选择保存在插件数据目录的 `proxy.json` 里。

如果绑定时报网络错误，插件会指出具体原因，而不是笼统地说连不上：地区被拒、请求超时、域名解析失败、连接被拒、网络不可达，或返回了异常的状态码。地区被拒表示 OpenAI 按当前所在地拒绝了这次请求；在插件页的**网络代理**里选择**走系统代理**或**指定代理端口**，或在 `~/.dsh/.env` 里设置 `HTTPS_PROXY` 并**完整重启 DSH**（环境变量在启动时读取，插件页的选项不用重启）。其余情况指向本机网络或代理。绑定成功但读不到模型列表时，原因同样会写明。[docs/INSTALL.md](docs/INSTALL.md) 列出了每种情况与对应处理。

## 登录信息与更新

授权和模型请求与 OpenAI 官方服务通信。登录信息优先保存在 DSH 凭据库：旧账号沿用 `chatgpt-sub/session`，其他账号使用 `chatgpt-sub/session-N`。缺少 record API 的宿主使用受保护的文件后备；旧账号另保留用于版本回退的兼容文件。文件写入采用原子替换、事务 journal 与恢复备份。本机标识保存在 `~/.dsh/dsh-chatgpt-sub/host-id`。官方推理**不会使用** `~/.codex/auth.json`。为了显示额度窗口，插件只在文件**已存在**时复用并续期它，保留原有结构；不会创建这个文件，也不会让推理走它。文件不存在时信息栏只显示账号/套餐/有效期，跑一次 `codex login` 即可启用额度窗口。登录信息只会随授权请求发给 OpenAI，不写入插件日志。

关于额度窗口要多说一句：数字窗口是通过 Codex 官方客户端使用的内部用量接口读取的，该接口没有公开文档，OpenAI 未来可能调整或关闭。介意的用户可以不登录 Codex CLI（或删除 `~/.codex/auth.json`），届时信息栏只显示套餐与有效期。插件代为续期 Codex 登录时很克制——只在文件已有一段时间没被改动时才续；也可以设置 `DSH_CHATGPT_CODEX_QUOTA_KEEP=off`，完全关掉代续期。

显式解绑仅删除所选账号的活动凭据与路由，注册信息与安装标识保留。插件停止、重启或卸载时关闭本地代理，保留账号存储，以便重新安装后恢复；卸载前希望退出账号时，请逐项解绑。插件分别自动续期各账号。

**版本与更新**默认是「本插件自动更新」：从 npm registry 安装时，由本插件定时调用 DSH 的插件更新引擎（`listVersions` → `updateBundle`），profile/lock 由宿主同步，不在本地直接改文件；固定 commit 的 Git 安装和切到「DSH 官方更新」时只读，交给 DSH 插件页手动更新；GitHub 分支、旧宿主等宿主不能管理的安装才由内置自更新引擎兜底，且被包管理器钉死的 spec（GitHub/精确版本/tag）与 `link:` 源码安装不会写文件。自更新模式仍提供检查、确认安装、自动/手动、备份与回滚；宿主/官方托管的更新由 DSH 负责失败恢复。源码或链接安装请按原方式更新，见 [docs/INSTALL.md](docs/INSTALL.md)。

## 卸载与回退

桌面客户端在 **插件** 页卸载；命令行网页端执行 `dsh plugin --profile web remove dsh-chatgpt-sub`，然后重启 DSH。卸载保留账号数据，停用的代理在重启后停止监听；重新安装插件后恢复账号连接。需要删除活动登录凭据时，请先在账号列表逐项解绑。回退至原单账号版本时仅旧账号可用，新增账号的数据保留，重新安装多账号版本后恢复。想退回上一版而不卸载：更新失败后、或新版正在等待重启时，可在**版本与更新**里回滚。报告问题时，不要附登录文件、凭据或真实账号信息。

## 语言

插件内置简体中文、繁体中文、英语、日语、韩语、西班牙语、葡萄牙语、法语、德语、意大利语、俄语、印地语和印度尼西亚语。默认跟随 DSH 的语言；也可以在本插件设置页的**语言**中单独选择，选择会保存在当前浏览器。墨西哥西班牙语、巴西葡萄牙语等地区变体使用对应的内置语言；不支持的语言显示英语。

## DSH Go

插件带有 `dshGo` 元数据，并按 `data-dsh-app-layout` / `data-dsh-go-island` 信号启用 Go 样式：页面内边距、底部安全区、大触控按钮、单列账号卡和窄屏换行。普通桌面 DSH 没有这些信号，布局和登录流程不变。

DSH Go 的 ChatGPT 授权由 App 的账号页统一处理；本插件在 Go 上不启动本地回调服务器，也不调用外部浏览器登录（那套链路在 Go 上不可用）。Go 上的「添加账号」和「重新绑定」会禁用并说明原因；已有账号的查看、默认账号切换、模型选择和详情仍可用。需要登录新账号时，请到 DSH Go 的账号页完成授权。

## 开发

- 构建：`npm run build`
- 测试：`node tests/run-all.mjs`
- 贡献指南：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全问题：[SECURITY.md](SECURITY.md)

## 致谢

<!-- COMMUNITY-CREDITS:START -->

感谢每一位通过代码、报告、测试、建议和有价值的问题帮助项目的人。未直接合并的 PR 也可以获得如实致谢；这不是 Git 提交作者统计。

<a href="https://github.com/zurdonman"><img src="https://avatars.githubusercontent.com/u/118310292?s=80" width="40" height="40" alt="zurdonman" title="zurdonman"></a> <a href="https://github.com/Myblueroom"><img src="https://avatars.githubusercontent.com/u/200017037?s=80" width="40" height="40" alt="Myblueroom" title="Myblueroom"></a> <a href="https://github.com/UID163844189"><img src="https://avatars.githubusercontent.com/u/53218742?s=80" width="40" height="40" alt="UID163844189" title="UID163844189"></a> <a href="https://github.com/ObnubiladO"><img src="https://avatars.githubusercontent.com/u/93034368?s=80" width="40" height="40" alt="ObnubiladO" title="ObnubiladO"></a> <a href="https://github.com/zeki520"><img src="https://avatars.githubusercontent.com/u/331502583?s=80" width="40" height="40" alt="zeki520" title="zeki520"></a> <a href="https://github.com/tosljy"><img src="https://avatars.githubusercontent.com/u/152587835?s=80" width="40" height="40" alt="tosljy" title="tosljy"></a> <a href="https://github.com/lll114514lll1919810lll"><img src="https://avatars.githubusercontent.com/u/233107340?s=80" width="40" height="40" alt="lll114514lll1919810lll" title="lll114514lll1919810lll"></a> <a href="https://github.com/ZSj925"><img src="https://avatars.githubusercontent.com/u/186182404?s=80" width="40" height="40" alt="ZSj925" title="ZSj925"></a> <a href="https://github.com/Seng-Jik"><img src="https://avatars.githubusercontent.com/u/11296891?s=80" width="40" height="40" alt="Seng-Jik" title="Seng-Jik"></a>

**实现与代码** [zeki520](https://github.com/zeki520) · [lll114514lll1919810lll](https://github.com/lll114514lll1919810lll) · [ZSj925](https://github.com/ZSj925) · [Seng-Jik](https://github.com/Seng-Jik)

**技术方案与分析** [ObnubiladO](https://github.com/ObnubiladO) · [tosljy](https://github.com/tosljy)

**反馈、建议与验证** [zurdonman](https://github.com/zurdonman) · [Myblueroom](https://github.com/Myblueroom) · [UID163844189](https://github.com/UID163844189)

[贡献依据与记录](CONTRIBUTORS.md) · [贡献指南](CONTRIBUTING.md)

<!-- COMMUNITY-CREDITS:END -->

## 许可证

采用 [MITNC-1.0](LICENSE)（MIT + No Claude）许可：除 Anthropic, PBC 及其关联方外，任何人均可按 MIT 式条款使用。
