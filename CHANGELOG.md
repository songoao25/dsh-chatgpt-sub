# Changelog

本项目的版本记录遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.1.5](https://github.com/songoao25/dsh-chatgpt-sub/compare/v1.1.4...v1.1.5) (2027-01-01)


### Bug Fixes

* **update:** show DSH-managed installs as fully automatic ([#136](https://github.com/songoao25/dsh-chatgpt-sub/issues/136)) ([68e9ec3](https://github.com/songoao25/dsh-chatgpt-sub/commit/68e9ec370b4fab0e3fa5f58e8168c0aa4e26ca9d))

## [1.1.4](https://github.com/songoao25/dsh-chatgpt-sub/compare/v1.1.3...v1.1.4) (2026-12-30)


### Bug Fixes

* **proxy:** preserve session affinity headers for prompt cache ([#133](https://github.com/songoao25/dsh-chatgpt-sub/issues/133)) ([8d08be8](https://github.com/songoao25/dsh-chatgpt-sub/commit/8d08be824b93fd8f074b2173c92733bdbdafb0db))

## [1.1.3](https://github.com/songoao25/dsh-chatgpt-sub/compare/v1.1.2...v1.1.3) (2026-12-29)


### Bug Fixes

* **host:** honor SIWC model context windows and opt into advertised maxima ([#128](https://github.com/songoao25/dsh-chatgpt-sub/issues/128)) ([c9a5a31](https://github.com/songoao25/dsh-chatgpt-sub/commit/c9a5a31bf4e559e69f5007dd4e0946720facc587))
* **host:** preserve applied model configuration and safe fallback ([#132](https://github.com/songoao25/dsh-chatgpt-sub/issues/132)) ([11cfd0e](https://github.com/songoao25/dsh-chatgpt-sub/commit/11cfd0eba0cdd0297163f6e43993aaa76d46f5ac))
* **storage:** retain latest credential backup and verify Windows ACL ([#130](https://github.com/songoao25/dsh-chatgpt-sub/issues/130)) ([5c1c3ee](https://github.com/songoao25/dsh-chatgpt-sub/commit/5c1c3ee36a15a2c717c4061899682e8f974a56b4))

## [1.1.2](https://github.com/songoao25/dsh-chatgpt-sub/compare/v1.1.1...v1.1.2) (2026-12-28)


### Bug Fixes

* **host:** open OAuth browser through DSH 0.4 shell.execute ([#126](https://github.com/songoao25/dsh-chatgpt-sub/issues/126)) ([f57e33e](https://github.com/songoao25/dsh-chatgpt-sub/commit/f57e33eba14a0fa16de372ea05c449843c8b8aa4))

## [1.1.1](https://github.com/songoao25/dsh-chatgpt-sub/compare/v1.1.0...v1.1.1) (2026-12-27)


### Bug Fixes

* **host:** support renamed std:timer service on DSH 0.4 (closes [#122](https://github.com/songoao25/dsh-chatgpt-sub/issues/122)) ([#123](https://github.com/songoao25/dsh-chatgpt-sub/issues/123)) ([9478f4d](https://github.com/songoao25/dsh-chatgpt-sub/commit/9478f4ddad32371030cee7ad06fb255dffaf1f7e))

## [1.1.0](https://github.com/songoao25/dsh-chatgpt-sub/compare/v1.0.1...v1.1.0) (2026-12-26)


### Features

* unify update routing and adapt ChatGPT login for DSH Go ([#120](https://github.com/songoao25/dsh-chatgpt-sub/issues/120)) ([3ba73d7](https://github.com/songoao25/dsh-chatgpt-sub/commit/3ba73d716fddf1067fd4605449a24c3214ca8a4c))

## [1.0.1](https://github.com/songoao25/dsh-chatgpt-sub/compare/v1.0.0...v1.0.1) (2026-12-24)


### Bug Fixes

* publish MITNC-1.0 license in the 1.0.1 release ([#118](https://github.com/songoao25/dsh-chatgpt-sub/issues/118)) ([605ad1b](https://github.com/songoao25/dsh-chatgpt-sub/commit/605ad1bf12741d75d7e412d4eaa54794a6093f2d))

## [1.0.0](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.12.1...v1.0.0) (2026-12-18)


### ⚠ BREAKING CHANGES

* multi-account ChatGPT subscriptions ([#109](https://github.com/songoao25/dsh-chatgpt-sub/issues/109))

### Features

* multi-account ChatGPT subscriptions ([#109](https://github.com/songoao25/dsh-chatgpt-sub/issues/109)) ([0e80d02](https://github.com/songoao25/dsh-chatgpt-sub/commit/0e80d020cd4b3964ce9a48e5d0639b9f57c46b14))

## [0.12.1](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.12.0...v0.12.1) (2026-12-16)


### Bug Fixes

* support image input for subscription models that declare image modality ([#105](https://github.com/songoao25/dsh-chatgpt-sub/issues/105)) ([9fbaa9a](https://github.com/songoao25/dsh-chatgpt-sub/commit/9fbaa9a91d582736153594e4da4b2d98d152f0e7))

## [0.12.0](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.11.5...v0.12.0) (2026-12-15)


### Features

* per-plugin network proxy options ([#101](https://github.com/songoao25/dsh-chatgpt-sub/issues/101)) ([0a718e8](https://github.com/songoao25/dsh-chatgpt-sub/commit/0a718e8b356d1ef627b80cae2503f5e1d18a9ce9))

## [0.11.5](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.11.4...v0.11.5) (2026-12-02)


### Bug Fixes

* stop self-update from fighting the package manager over the installed version ([#97](https://github.com/songoao25/dsh-chatgpt-sub/issues/97)) ([eeea0f6](https://github.com/songoao25/dsh-chatgpt-sub/commit/eeea0f66ac293bf9ca6a99b093c7e6b571dfbf38))

## [0.11.4](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.11.3...v0.11.4) (2026-11-30)


### Bug Fixes

* declare strict-mode support on the subscription route ([#94](https://github.com/songoao25/dsh-chatgpt-sub/issues/94)) ([b54a49f](https://github.com/songoao25/dsh-chatgpt-sub/commit/b54a49f565810ee9f28976c67ffecaf0484f80a8))

## [0.11.3](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.11.2...v0.11.3) (2026-11-30)


### Bug Fixes

* sync supported reasoning efforts from the subscription model catalog ([#92](https://github.com/songoao25/dsh-chatgpt-sub/issues/92)) ([560bcfe](https://github.com/songoao25/dsh-chatgpt-sub/commit/560bcfeb097691f03712b4cf15863dcf22da28d4))

## [0.11.2](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.11.1...v0.11.2) (2026-11-30)


### Bug Fixes

* preserve encrypted reasoning items during stateless replay ([#90](https://github.com/songoao25/dsh-chatgpt-sub/issues/90)) ([4bf6df5](https://github.com/songoao25/dsh-chatgpt-sub/commit/4bf6df5c79af499d9f10b43132303045ba88d3b5))

## [0.11.1](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.11.0...v0.11.1) (2026-11-24)


### Bug Fixes

* harden failure paths across sync, oauth, proxy and self-update ([#85](https://github.com/songoao25/dsh-chatgpt-sub/issues/85)) ([2625c2a](https://github.com/songoao25/dsh-chatgpt-sub/commit/2625c2a26c8f0bd4219f9977b6b7f25b4736e42b))

## [0.11.0](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.10.2...v0.11.0) (2026-11-24)


### Features

* split remaining network failures into actionable causes (rebased [#79](https://github.com/songoao25/dsh-chatgpt-sub/issues/79) + TLS/timeout classification) ([#82](https://github.com/songoao25/dsh-chatgpt-sub/issues/82)) ([d12bf85](https://github.com/songoao25/dsh-chatgpt-sub/commit/d12bf85da520b17b5880c3bb529ac7df9ae1b278))

## [0.10.2](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.10.1...v0.10.2) (2026-11-24)


### Bug Fixes

* guard connection.requestRejection for DSH 0.2.3 hosts ([#80](https://github.com/songoao25/dsh-chatgpt-sub/issues/80)) ([16d8ada](https://github.com/songoao25/dsh-chatgpt-sub/commit/16d8adaf248f50762e5002d23c574a83ff0f1c21))

## [0.10.1](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.10.0...v0.10.1) (2026-11-24)


### Bug Fixes

* unwrap undici cause chain when classifying network errors ([#77](https://github.com/songoao25/dsh-chatgpt-sub/issues/77)) ([67d7ebc](https://github.com/songoao25/dsh-chatgpt-sub/commit/67d7ebcf4b97b8d9935f7241bd20c081a3c3ea8d))

## [0.10.0](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.9.2...v0.10.0) (2026-11-24)


### Features

* classify outbound network failures by cause ([#75](https://github.com/songoao25/dsh-chatgpt-sub/issues/75)) ([3170b9a](https://github.com/songoao25/dsh-chatgpt-sub/commit/3170b9a5fa7efd6d71caf46c4633833a3cf8de73))

## [0.9.2](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.9.1...v0.9.2) (2026-11-22)


### Bug Fixes

* make Codex quota keep-alive conservative and optional ([#73](https://github.com/songoao25/dsh-chatgpt-sub/issues/73)) ([214e3d3](https://github.com/songoao25/dsh-chatgpt-sub/commit/214e3d37f08efa4ed626dd407dd556043f652cfc))

## [0.9.1](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.9.0...v0.9.1) (2026-11-22)


### Bug Fixes

* keep Codex quota windows available after the SIWC migration ([#71](https://github.com/songoao25/dsh-chatgpt-sub/issues/71)) ([8a2a9d3](https://github.com/songoao25/dsh-chatgpt-sub/commit/8a2a9d372692a04b378a78a8f28f5e7dc22ac137))

## [0.9.0](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.8.0...v0.9.0) (2026-11-22)


### Features

* adopt official Sign in with ChatGPT (SIWC) ([#69](https://github.com/songoao25/dsh-chatgpt-sub/issues/69)) ([7c5e18e](https://github.com/songoao25/dsh-chatgpt-sub/commit/7c5e18e82a70ab9b4a74294add43acb125678e8f))

## [0.8.0](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.7.0...v0.8.0) (2026-11-13)


### Features

* **settings:** migrate settings page to DSH 0.2.2 card design system ([#67](https://github.com/songoao25/dsh-chatgpt-sub/issues/67)) ([03cf856](https://github.com/songoao25/dsh-chatgpt-sub/commit/03cf8568a7192ca5c7205f46d02238a9696dec66))

## [0.7.0](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.6.5...v0.7.0) (2026-11-12)


### Features

* **plugin-page:** show a short detail document instead of the whole README ([#65](https://github.com/songoao25/dsh-chatgpt-sub/issues/65)) ([06fd3cc](https://github.com/songoao25/dsh-chatgpt-sub/commit/06fd3cc0b81db23a179407108ae49c2d2e317732))

## [0.6.5](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.6.4...v0.6.5) (2026-11-08)


### Bug Fixes

* **readme:** use badgen for npm download badges ([#63](https://github.com/songoao25/dsh-chatgpt-sub/issues/63)) ([0599053](https://github.com/songoao25/dsh-chatgpt-sub/commit/0599053dc04f3809db0071d7dcc9bc45fd4abf3a))

## [0.6.4](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.6.3...v0.6.4) (2026-11-08)


### Documentation

* **readme:** add live GitHub and npm stats badges ([#61](https://github.com/songoao25/dsh-chatgpt-sub/issues/61)) ([a3d4915](https://github.com/songoao25/dsh-chatgpt-sub/commit/a3d491529f1281faeca2fe234f203d8054080b84))

## [0.6.3](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.6.2...v0.6.3) (2026-10-17)


### Bug Fixes

* complete sign-in independently of browser launch ([#59](https://github.com/songoao25/dsh-chatgpt-sub/issues/59)) ([4576075](https://github.com/songoao25/dsh-chatgpt-sub/commit/45760759a48f2b2c09d43c43eedd5c97c97701d1))

## [0.6.2](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.6.1...v0.6.2) (2026-10-16)


### Bug Fixes

* create the auth directory before saving first sign-in ([#56](https://github.com/songoao25/dsh-chatgpt-sub/issues/56)) ([4bf7e3b](https://github.com/songoao25/dsh-chatgpt-sub/commit/4bf7e3b154666d4ceb69e2f0603a47af11c8826b))

## [0.6.1](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.6.0...v0.6.1) (2026-10-14)


### Bug Fixes

* match the host plugin-detail contract in the settings page ([#52](https://github.com/songoao25/dsh-chatgpt-sub/issues/52)) ([9679234](https://github.com/songoao25/dsh-chatgpt-sub/commit/96792342d462b47d02209182c4352474990eb398))

## [0.6.0](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.5.3...v0.6.0) (2026-10-14)


### Features

* 设置页改用 DSH 原生控件与原生确认弹窗 ([#48](https://github.com/songoao25/dsh-chatgpt-sub/issues/48)) ([6c6cedf](https://github.com/songoao25/dsh-chatgpt-sub/commit/6c6cedf50c380f4a01569905726d8372afa36757))

## [0.5.3](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.5.2...v0.5.3) (2026-10-13)


### Bug Fixes

* 修正仓库地址大小写，让可信发布的 provenance 校验通过 ([#44](https://github.com/songoao25/dsh-chatgpt-sub/issues/44)) ([f745572](https://github.com/songoao25/dsh-chatgpt-sub/commit/f7455727553639730d8494d5ba12502b78383934))

## [0.5.2](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.5.1...v0.5.2) (2026-10-13)


### Bug Fixes

* **ci:** 补上 npm 漏发哨兵，安装说明改为按包名 ([#42](https://github.com/songoao25/dsh-chatgpt-sub/issues/42)) ([9de628e](https://github.com/songoao25/dsh-chatgpt-sub/commit/9de628e3083d34b02854c4a3605234915bc9ba57))

## [0.5.1](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.5.0...v0.5.1) (2026-10-13)


### Bug Fixes

* 重启方向分三种说法，磁盘被外部换成旧版时不再显示「已回滚」 ([#37](https://github.com/songoao25/dsh-chatgpt-sub/issues/37)) ([84fc6c7](https://github.com/songoao25/dsh-chatgpt-sub/commit/84fc6c7b063165a8fc03f20d140cbea8fa2a9a36))

## [0.5.0](https://github.com/songoao25/dsh-chatgpt-sub/compare/v0.4.0...v0.5.0) (2026-10-10)


### Features

* multilingual subscription settings and package updates ([#34](https://github.com/songoao25/dsh-chatgpt-sub/issues/34)) ([a818dd8](https://github.com/songoao25/dsh-chatgpt-sub/commit/a818dd8378976f7d9a46a208c9492d01d0657702))

## [0.4.0](https://github.com/songoao25/dsh-chatgpt-subscription/compare/v0.3.3...v0.4.0) (2026-09-26)


### Features

* 插件统一更名 dsh-chatgpt-sub 并上架 npm ([#32](https://github.com/songoao25/dsh-chatgpt-subscription/issues/32)) ([ef2e821](https://github.com/songoao25/dsh-chatgpt-subscription/commit/ef2e82131a5e9ad62b8cf98cf952e9e5fe44c525))

## [0.3.3](https://github.com/songoao25/dsh-chatgpt-subscription/compare/v0.3.2...v0.3.3) (2026-09-24)


### Bug Fixes

* authenticate desktop OAuth RPCs ([#30](https://github.com/songoao25/dsh-chatgpt-subscription/issues/30)) ([981d12c](https://github.com/songoao25/dsh-chatgpt-subscription/commit/981d12c7f7d9948d3bbf86689ec1bee6407cce35))

## [0.3.2](https://github.com/songoao25/dsh-chatgpt-subscription/compare/v0.3.1...v0.3.2) (2026-09-24)


### Bug Fixes

* allow desktop OAuth origin ([#28](https://github.com/songoao25/dsh-chatgpt-subscription/issues/28)) ([247978d](https://github.com/songoao25/dsh-chatgpt-subscription/commit/247978debc58869a35fc4efbed5dc2849f082f5a))

## [0.3.1](https://github.com/songoao25/dsh-chatgpt-subscription/compare/v0.3.0...v0.3.1) (2026-09-24)


### Bug Fixes

* use POST for desktop OAuth actions ([#26](https://github.com/songoao25/dsh-chatgpt-subscription/issues/26)) ([c92a38c](https://github.com/songoao25/dsh-chatgpt-subscription/commit/c92a38ca4f2291bef6cc28bac28fb13fa896a12d))

## [0.3.0](https://github.com/songoao25/dsh-chatgpt-subscription/compare/v0.2.2...v0.3.0) (2026-09-24)


### Features

* **i18n:** 插件描述适配中英双语 ([#15](https://github.com/songoao25/dsh-chatgpt-subscription/issues/15)) ([c814ca4](https://github.com/songoao25/dsh-chatgpt-subscription/commit/c814ca41b5122cd7714061ccbc22cf6b144d3b86))


### Bug Fixes

* **install:** 不发布 npm 包，安装只走仓库地址 ([#21](https://github.com/songoao25/dsh-chatgpt-subscription/issues/21)) ([21d1cc5](https://github.com/songoao25/dsh-chatgpt-subscription/commit/21d1cc53ddb6665efe4a567b0b17f3132005ec8f))
* **install:** 安装方式适配 DSH 插件页与桌面端客户端 ([#20](https://github.com/songoao25/dsh-chatgpt-subscription/issues/20)) ([96bea26](https://github.com/songoao25/dsh-chatgpt-subscription/commit/96bea2663eb8a8e773147e393ad7233667ffa026))
* **patch:** 挂载行 id 与包名分开，Components 里不再重复同一串字 ([#17](https://github.com/songoao25/dsh-chatgpt-subscription/issues/17)) ([999599a](https://github.com/songoao25/dsh-chatgpt-subscription/commit/999599a472e9c82f45eaac060ba7f879fbed8f17))
* **ui:** 修复配置页消失，全站文案中英双语并统一间距 ([#16](https://github.com/songoao25/dsh-chatgpt-subscription/issues/16)) ([70a26c0](https://github.com/songoao25/dsh-chatgpt-subscription/commit/70a26c0ef670cb7e3f43162adf291f5006fbbea7))

## [0.2.2](https://github.com/songoao25/dsh-chatgpt-subscription/compare/v0.2.1...v0.2.2) (2026-09-22)


### Bug Fixes

* move subscription controls to plugin details ([#12](https://github.com/songoao25/dsh-chatgpt-subscription/issues/12)) ([48ae6c0](https://github.com/songoao25/dsh-chatgpt-subscription/commit/48ae6c023f4a3f8bd666ac3eaafa5c95ff2dce7f))
* 适配 DSH 0.1.7 移除的 settings.get(ns)（并补回缺失的 try） ([#13](https://github.com/songoao25/dsh-chatgpt-subscription/issues/13)) ([c6c4d21](https://github.com/songoao25/dsh-chatgpt-subscription/commit/c6c4d21540b7c8f5afee9bccfd816d93845aecb1))

## [Unreleased]

### Fixed

- **红字死锁根治（2026-08-20 起「检测到用户已有 OPENAI_CODEX_API_KEY，插件不会覆盖」常驻）**：v0.1.0 的绑定标记没有「凭据归本插件所有」一栏，旧判定「槽位非空即他人所有」把插件自己早期注入的令牌当成了别人的，永久拒绝更新。归属判定改为建立在可自证的证据上（逐字节同值 / 同一 ChatGPT 账号 / 已绑定且槽内过期），命中即接管；真正属于其他账号的凭据仍然绝不覆盖
- **账本迁移**：首次接管成功后自动把 `credentialManaged: true` 补记进绑定标记，此后每次同步一步自证，同类旧标记不可能再触发死锁
- **状态页账号展示**：已绑定时显示脱敏邮箱（如 `so•••@gmail.com`）与套餐档位，脱敏在 host 侧完成，完整邮箱不进前端

### Changed

- **设置页三态化**：未绑定（中性引导，不再误报红字）/ 已连接（绿）/ 需要注意（红 + 内嵌「重新绑定」按钮，红字不再只能看不能动）
- **全量文案去术语化**：26 条面向用户的提示改写为「发生了什么 + 你现在该做什么」，不再出现令牌/凭据/注入/路由等术语；技术细节下沉到说明区的三行大白话
- **测试加固**：新增源码可解析检查（防止括号错位只炸运行时 import）、归属判定 11 条用例、账本迁移与脱敏用例，共 116 项
- **插件描述中英双语**：新增 `locale/en.json` 与 `locale/zh.json` 提供 `meta.title` / `meta.description`，`package.json` exports 放行 `./locale/*.json`（不放行 DSH 就解析不到）；插件列表卡片读 locale 文件，详情页顶部读 client bundle 的描述槽位，两处同一句话，随 DSH 界面语言切换
- **描述文案去 AI 味**：中英两侧改成陈述句（去掉「登录一次，就能…」式营销腔、破折号与感叹号）；新增 `tests/test-locale-copy.mjs` 锁死两侧字段对应、英文兜底一致、营销词黑名单，并真实渲染两种语言下的描述

### Fixed

- **配置页整块消失（回归，已修复）**：client half 没在 `inject` 里声明 `locale` 就访问 `ctx.locale`，cordis 直接抛 `cannot get property "locale" without inject`，配置区块渲染失败——插件名与描述来自 locale 文件，所以看起来「只剩标题」；现已声明 `inject: ['slots', 'locale']` 并把取值整段包进 try/catch
- **Components 里同一串字占了两行（已修）**：挂载行的 `id` 与 `name` 都写成了包名，而 DSH 的插件卡片把「行 id」与「模块名」分别渲染成一行（只有与标题相同才省略），两个相同字符串就成了重复的两行。行 id 改为 `chatgpt-subscription`（用户覆盖用的短键），`name` 保持包名——官方 bundle（`agent-team` + 完整包名）与 `dsh-opencode-session` 都是这个写法

### Changed

- **全站文案中英双语**：页面文案、按钮、确认弹窗、状态行全部收进 zh / en 字典（60 条，键完全对称），宿主 37 个用户可见错误各带稳定 `code`，前端按语言取文案、字典缺失时退回宿主原文；OAuth 回调页也随浏览器语言切换
- **间距统一**：本页只是详情页里的一个 section，内部间距改用宿主 detailSection 的 12px（原来套 detailSections 的 32px，凭空多出大段空白），首行去上内边距、末行去下内边距与边线
- **文案去重与去 AI 味**：删掉页内重复的插件标题、错误块里重复的按钮，状态行不再复述药丸上的「已连接」，错误文案去掉与旁边按钮重复的「请重新绑定」尾巴；清掉死样式（未使用的主按钮 / 警示条 / 状态行 / 预格式规则）
- **文档同步**：README 中英两侧与 `docs/INSTALL.md` 的按钮名、入口路径、状态名对齐实际界面，去掉「一键」「无需命令行」这类营销腔
- **测试加固**：client half 改为在「按 cordis 语义授权服务访问」的 ctx 上真实运行（未在 inject 里声明的服务属性一律抛错），并锁死字典键对称、宿主每个错误 code 都有中英两条、英文页不得出现中文
- **命名对齐官方惯例**：展示名与包名分开——README 中英两侧的标题都改用展示名（`ChatGPT Subscription` / 「ChatGPT 订阅」），包名 `dsh-chatgpt-subscription` 继续作为技术身份（安装命令、client 模块 id、配置 key、挂载行 name）。DSH 官方包的展示元信息本来就是 locale `meta` → `package.json` → 完整模块名的回退链，官方 5 个带 locale 的包也都用独立展示名
- **文档与界面同步**：使用方法改回插件页路径（旧的「设置 → 订阅」入口已不存在）、英文 README 里的中文状态名（已绑定）改为 **Connected**；CONTRIBUTING 的文件说明同步

## [0.2.1] - 2026-09-16

### Fixed

- **DSH alpha.1 Web 路由生命周期**：将 RPC 路由注册纳入 `webCtx.effect`，让 DSH 在 Web 服务恢复或插件重载时能够正确释放并重新注册路由，避免重复前缀和旧路由失效。

## [0.2.0] - 2026-08-20

> 用户拍板：移除插件的「搜索模式管理」，回归纯订阅绑定定位。插件不再自动切换搜索线路，搜索商完全由用户在 DSH 配置层自行指定（如 DeepSeek 搜索或第三方搜索服务）。

### Removed

- **搜索模式管理**：删除 `setSearchMode` / `syncRoutingMode` 及配套常量、状态与绑定标记字段（`searchModeManaged` / `previousSearchKeyRef`）；绑定、解绑、插件停用均不再读取、改写或切换任何搜索配置（不再改动 `web-search-deepseek` 设置的凭据引用）
- **3 秒搜索线路轮询**：`ROUTING_SYNC_INTERVAL_MS` 周期同步任务随搜索管理一并移除

### Changed

- **搜索商由用户自管**：`searchProvider`（如 `deepseek-official` / `exa`）由用户在 DSH profile 配置层单独配置；插件只负责 ChatGPT 订阅 OAuth 绑定、令牌看护与 `openai-codex` 模型路由，不干预联网搜索
- **客户端说明文案**：设置页「订阅」说明更新为「本插件不管理联网搜索配置」
- **文档同步**：INSTALL / 技术设计 / 产品定义 / 审计文档改写为搜索自管模型；`cordis.patch.yml` 注释同步
- **测试更新**：删除 5 条搜索管理断言，新增「host 不管理搜索配置」断言，共 70 项全部通过

### Security

- ChatGPT 订阅令牌仍绝不会被当作搜索凭据使用（不变量保持不变）；插件不读取、不删除、不记录任何搜索密钥值

## [0.1.0] - 2026-08-17

> 首个可分发版本：ChatGPT 订阅官方 OAuth 绑定插件。本版本完成从「读本机 codex CLI 登录态」旧桥接方式到「官方 OAuth 授权」的完整迁移（用户拍板废弃旧方式），并修复复制底稿残留的插件 id 与缺失 scope 参数问题。

### Added

- **官方 OAuth 绑定（设置页入口）**：DSH 设置侧边栏新增「订阅」页（紧邻「模型」）；点击「授权登录」→ 浏览器打开 `auth.openai.com` 官方授权页 → 完成授权即绑定
- **PKCE + state 完整安全流**：S256 code challenge、随机 state 校验、本地回调服务仅监听 127.0.0.1、5 分钟超时自动清理；授权码交换令牌（`oauth/token`，authorization_code + code_verifier）
- **严格官方模式（绑定标记唯一事实）**：只有设置页官方授权成功才写入绑定标记（`~/.dsh/dsh-chatgpt-subscription/codex-bind.json`，0600）；codex CLI 既有登录态绝不被自动使用（彻底废弃旧桥接来源）
- **openai-codex 模型路由注册**：provider `openai-codex`（displayName **ChatGPT**，`transport: sse` 绕开不稳定的 WebSocket 通道）写入 DSH 模型目录；绑定后模型切换器出现 ChatGPT 模型（如 `gpt-5.6-terra`）
- **令牌看护（30 分钟周期）**：启动即刷 + 每 30 分钟检查；JWT exp 判定（10 天寿命、45 分钟续期提前量），临近过期用 refresh_token 调官方刷新端点自动续期；续期后原子写回 `~/.codex/auth.json`（0600，保留结构）并注入 DSH 凭据 `OPENAI_CODEX_API_KEY`
- **绑定状态 RPC**：`getCodexBridgeStatus`（绑定态/过期时间/最近同步/错误/路由状态）、`startCodexOAuth`（防并发，端口占用明确报错）、`unbindCodex`（清标记 + 清凭据，保留 auth.json）
- **同源防护**：解绑等修改类 RPC 校验 Origin / Sec-Fetch-Site，跨站请求拒绝
- **测试**：`tests/test-codex-host.js` 36 项断言（JWT 解码/过期判定/绑定标记/auth.json 读写/PKCE/授权 URL/回调解析/安全静态检查），`tests/run-all.mjs` 一键入口，零真实网络、零真实 auth.json
- **安装/卸载脚本**：`install.sh`（一键装到 profile）、`uninstall.sh`（移除插件 + 清理注入的路由与凭据，保留 auth.json）

### Fixed

- **缺失 `OAUTH_SCOPE` 常量**：`buildAuthorizeUrl` 引用了从未定义的 `OAUTH_SCOPE`，会导致点击授权时 `ReferenceError` 卡死；补上 `openid profile email offline_access`（与 pi-ai/Codex CLI 一致，offline_access 用于换 refresh_token）
- **插件 id 残留**：`cordis.patch.yml` 与构建脚本的 client 模块 id 复制自底稿仍为 `dsh-bottom-info-bar`，导致插件挂载/加载错误；统一改为 `dsh-chatgpt-subscription`
- **测试提取器**：纯函数提取时兄弟函数引用（如 `decodeJwtExp` 调 `decodeBase64Url`）无法解析导致测试崩溃；改为「常量 + 纯函数」共享作用域整体求值
- **client 获取 React 方式（安全审计发现）**：原用 `window.React`，DSH 客户端环境无该全局，设置页会崩溃；改为与官方 client 包一致的 `require('react')`（seed 模块提供）

### Security

- 令牌仅存于 `~/.codex/auth.json`（0600）与 DSH 凭据库（0600）；不打印、不进日志、不进错误信息、不进 git 历史
- 解绑不清除 `~/.codex/auth.json`（codex CLI 自己的登录态保留）
- 回调页纯静态 HTML，message 全部 HTML 转义；回调服务仅 127.0.0.1 + state 校验防 CSRF

### Changed

- **废弃旧桥接方式**：不再读取 `~/.codex/auth.json` 作为自动绑定来源；绑定以官方 OAuth 授权为准（用户 2026-08-17 拍板「废弃这个方式，走官方的绑定方案」）
- 提供商显示名统一为 **ChatGPT**（Codex 与 ChatGPT 已合并）
- 本插件与 dsh-bottom-info-bar 职责分离：本插件 = 绑定 + 令牌维护；信息栏 = 只读令牌显示额度

## 版本计划

- `v1.0.0`：稳定运行验证后定版（真实端到端授权 + 对话实测通过后）
