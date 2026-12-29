# ChatGPT Subscription

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/songoao25/dsh-chatgpt-sub)](https://github.com/songoao25/dsh-chatgpt-sub/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/songoao25/dsh-chatgpt-sub)](https://github.com/songoao25/dsh-chatgpt-sub/forks)
[![Last commit](https://img.shields.io/github/last-commit/songoao25/dsh-chatgpt-sub)](https://github.com/songoao25/dsh-chatgpt-sub/commits)
[![Issues](https://img.shields.io/github/issues/songoao25/dsh-chatgpt-sub)](https://github.com/songoao25/dsh-chatgpt-sub/issues)

**English** | [简体中文](README.zh-CN.md)

[![Release](https://img.shields.io/github/v/release/SONGOAO25/dsh-chatgpt-sub)](https://github.com/SONGOAO25/dsh-chatgpt-sub/releases)
[![npm version](https://img.shields.io/npm/v/dsh-chatgpt-sub)](https://www.npmjs.com/package/dsh-chatgpt-sub)
[![npm downloads](https://badgen.net/npm/dt/dsh-chatgpt-sub?label=downloads)](https://www.npmjs.com/package/dsh-chatgpt-sub)
[![npm monthly downloads](https://badgen.net/npm/dm/dsh-chatgpt-sub?label=downloads%2Fmonth)](https://www.npmjs.com/package/dsh-chatgpt-sub)

A DeepSeek Harness plugin that connects your ChatGPT account through OpenAI's official **Sign in with ChatGPT** flow (ChatGPT plan usage for open-source clients) and lets you use the models available to that account inside DSH.

You need an eligible **ChatGPT Plus or Pro** account and must allow this app to use your plan during sign-in. Free, Team, Enterprise and Edu plans are not part of OpenAI's current preview. If you distribute this plugin in a paid or remotely hosted product, apply through OpenAI's [interest form](https://openai.com/form/sign-in-with-chatgpt-interest/); open-source and locally hosted use follows the automatic path described in [OpenAI's SIWC documentation](https://developers.openai.com/siwc/token-sharing-open-source).

## What it does

Manage multiple accounts from the plugin page. Each account has a display name, masked email, plan, renewal status, model count and default model, with independent add, rename, details, sign-in-again and unbind controls. Providers appear as **ChatGPT · Account name**; the migrated original account retains its existing **ChatGPT** provider ID.

Each account has its own credential record, refresh lock, model catalog, Provider and loopback proxy, so accounts can run requests concurrently. Changing the default affects new conversations; existing conversations keep their Provider references. Limits are reported for the selected account without automatic account rotation.

Models come from the signed-in account's own catalog, so the picker reflects what that plan can actually use. The first sign-in registers this installation as an agent named **DSH ChatGPT 订阅**; you can review or revoke it in ChatGPT **Settings → Connections** (or **Settings → Usage** for per-app limits).

The companion [Bottom Info Bar](https://github.com/songoao25/dsh-bottom-info-bar) reads this plugin's account registration and, when a Codex login file exists on the machine, queries the Codex usage endpoint for 5-hour / weekly / monthly windows. If no Codex login exists, it shows the connected account, plan and expiry and links to ChatGPT's usage page. Per-app weekly limits are managed by the user in ChatGPT settings, not by this plugin.

## Install

**Recommended: install from npm through DSH.** Open **Plugins → Add plugin** in DSH and enter the package name:

```
dsh-chatgpt-sub
```

DSH looks the name up on npm and installs it with pnpm — no repository checkout, no build step. The package has been public on npm since 2026-10-13.

For a CLI web profile:

```bash
dsh plugin --profile web add dsh-chatgpt-sub
```

If npm cannot be reached, use the repository address instead — `lib/` is committed, so that path needs no build either:

```
https://github.com/SONGOAO25/dsh-chatgpt-sub
```

Then **restart DSH**. Refreshing the page is not enough. In the desktop app, use **Plugins → Add plugin**; its profile is managed by the app and cannot be installed into through the CLI.

Local installs, Windows guidance, updating and troubleshooting: [docs/INSTALL.md](docs/INSTALL.md).

## Settings

**Context window:** DSH uses each model's `context_window` from the account catalog, falling back to the provider default (128,000 unless customized). To opt into a larger advertised `max_context_window`, start DSH with `DSH_CHATGPT_EXTENDED_CONTEXT=on`. Unset it and restart to switch back. Changing modes refreshes the catalog. If it is unavailable, cached model metadata remains usable; opting out discards the automatically extended budget immediately, using the cached normal window or provider default until a successful refresh. Custom provider defaults and per-model overrides take precedence. This changes local compaction budgets, not output limits or account entitlements. Longer requests may consume more plan usage.

Open **Plugins → ChatGPT Subscription** and choose **Add ChatGPT account**. Complete official authorization in the browser and allow **use ChatGPT plan**. Adding another account keeps connected accounts running. When the page shows **Connected**, select the intended account Provider in the model picker. Allow DSH pop-ups if the authorization page does not open.

The browser confirms success only after the plugin has validated the sign-in and connected it to DSH. If plan usage is declined, the binding is not saved; run it again and allow it. If that fails, return to the plugin page for the error; do not share sign-in files or authorization URLs.

**Sign in again** uses the target registration's issued client ID and identity hints and replaces credentials only after verifying the same identity. **Unbind** attempts to revoke only that renewable session and removes only its active credentials and owned Provider; a remote revocation failure is reported explicitly. Registrations with the same email remain separate. Browser cookies and Codex CLI sign-ins are not imported.

**Network proxy** on the plugin page offers three modes: **Direct**, **Use system proxy**, and **Custom proxy port**. Every outbound request this plugin makes — sign-in, token renewal, model lists, update checks and downloads, and Codex quota renewal — follows this choice. Changes apply to the next request without restarting DSH. On Windows the system proxy is read from the OS proxy settings, on macOS from `scutil --proxy`; when the system has no usable HTTP proxy, the plugin falls back to proxy environment variables such as `HTTPS_PROXY`. Automatic proxy scripts (PAC) and SOCKS proxies are not supported for this option; use **Custom proxy port** with a local HTTP proxy instead. The choice is stored in `proxy.json` in the plugin data directory.

If the sign-in fails with a network error, the plugin names the cause instead of reporting one generic connection failure: the region was refused, the request timed out, the domain did not resolve, the connection was refused, the network is unreachable, or the response carried an unexpected HTTP status. A region refusal means OpenAI declined the request from the current location. Choose **Use system proxy** or **Custom proxy port** under **Network proxy** on the plugin page, or set `HTTPS_PROXY` in `~/.dsh/.env` and restart DSH completely (environment proxy variables are read at startup; the in-plugin option takes effect immediately). The other cases point at the local network or proxy. The same breakdown applies when the sign-in succeeds but the model list cannot be read. [docs/INSTALL.md](docs/INSTALL.md) lists every case with its fix.

## Sign-in data and updates

Authorization and model requests communicate with official OpenAI endpoints. Tokens use DSH credential records: the original account retains `chatgpt-sub/session`, and other accounts use `chatgpt-sub/session-N`. Hosts without record APIs use protected file storage; the original account also retains a compatibility file for version rollback. File writes use atomic replacement, transaction journals and recovery backups. The host identifier lives in `~/.dsh/dsh-chatgpt-sub/host-id`. Official inference never uses `~/.codex/auth.json`. For numeric quota windows, the plugin reuses and refreshes an **existing** Codex login file when present, preserving its structure; it never creates that file and never routes inference through it. If the file is absent, the info bar shows account/plan/expiry only, and running `codex login` once enables the windows. Tokens are sent to OpenAI only for authorized requests and are not written to plugin logs.

One caveat about those numeric windows: they are read through an internal usage endpoint used by OpenAI's own Codex client. That endpoint is not publicly documented, and OpenAI may change or close it at any time. If you would rather not rely on it, do not sign in to Codex CLI (or delete `~/.codex/auth.json`) — the info bar will then show plan and expiry only. The plugin refreshes the Codex login conservatively, only when the file has been untouched for a while, and you can turn that keep-alive off entirely with `DSH_CHATGPT_CODEX_QUOTA_KEEP=off`.

Explicit unbinding removes only the selected account's active credentials and route, retaining its registration metadata and the installation identifier. Stopping, restarting or uninstalling closes local proxies and retains account storage for reinstall recovery. Unbind accounts individually before uninstalling if you want to sign them out. The plugin refreshes each account independently.

**Version and updates** defaults to **Plugin auto**: for an npm-registry install, this plugin's scheduler calls DSH's update engine (`listVersions` → `updateBundle`), so DSH keeps the profile and lockfile in sync without rewriting package files locally. A pinned-commit Git install and the explicitly selected **DSH official** source are read-only and point to the DSH Plugins page. GitHub branches and older hosts that DSH cannot manage fall back to the bundled self-updater, subject to the install-owner gate: pinned Git/exact/tag specs and `link:`/source installs are never rewritten. Self-update mode keeps check, confirmed install, auto/manual, backup and rollback; host/official updates use DSH's own failure recovery. Source or linked installs must be updated through their original install method; see [docs/INSTALL.md](docs/INSTALL.md).

## Uninstall and roll back

Remove the plugin from the desktop app's **Plugins** page, or use `dsh plugin --profile web remove dsh-chatgpt-sub` for the CLI web profile, then restart DSH. Uninstalling retains account storage; restarting stops the old proxy listeners. Reinstalling restores the accounts. To remove active login credentials, unbind each account first. A downgrade to the original single-account version exposes only the legacy account; additional accounts remain stored for a later multi-account reinstall. To go back a version instead of removing the plugin, **Version and updates** offers rollback after a failed update or while a newer build waits for a restart. Do not include sign-in files, credentials, or account details in bug reports.

## Languages

The plugin includes English, Simplified and Traditional Chinese, Japanese, Korean, Spanish, Portuguese, French, German, Italian, Russian, Hindi and Indonesian. It follows DSH’s language by default. Choose **Language** on this plugin’s settings page to use a different language independently; the choice is saved in this browser. Regional variants such as Spanish (Mexico) and Portuguese (Brazil) use the corresponding built-in language. Unsupported languages fall back to English.

## DSH Go

The plugin ships `dshGo` metadata and enables its Go skin from the `data-dsh-app-layout` / `data-dsh-go-island` signals: page padding, bottom safe area, larger touch targets, a single-column account grid and narrow-screen wrapping. Ordinary desktop DSH has none of these signals, so its layout and sign-in flow are unchanged.

ChatGPT authorization on DSH Go belongs to the App's account page. This plugin does not start a local callback server or open an external browser login there (that path is broken on Go). **Add account** and **Re-authorize** are disabled with an explanation; viewing existing accounts, switching the default account, choosing models and viewing details still work. To sign in a new account, use the DSH Go account page.

## Development

- Build: `npm run build`
- Test: `node tests/run-all.mjs`
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md)
- Security reports: [SECURITY.md](SECURITY.md)

## Thanks

<!-- COMMUNITY-CREDITS:START -->

Thank you to everyone who has helped through code, reports, testing, ideas and thoughtful questions. Useful work can be recognized even when the original PR was not merged; these are not Git commit-author statistics.

<a href="https://github.com/zurdonman"><img src="https://avatars.githubusercontent.com/u/118310292?s=80" width="40" height="40" alt="zurdonman" title="zurdonman"></a> <a href="https://github.com/Myblueroom"><img src="https://avatars.githubusercontent.com/u/200017037?s=80" width="40" height="40" alt="Myblueroom" title="Myblueroom"></a> <a href="https://github.com/UID163844189"><img src="https://avatars.githubusercontent.com/u/53218742?s=80" width="40" height="40" alt="UID163844189" title="UID163844189"></a> <a href="https://github.com/ObnubiladO"><img src="https://avatars.githubusercontent.com/u/93034368?s=80" width="40" height="40" alt="ObnubiladO" title="ObnubiladO"></a> <a href="https://github.com/zeki520"><img src="https://avatars.githubusercontent.com/u/331502583?s=80" width="40" height="40" alt="zeki520" title="zeki520"></a> <a href="https://github.com/tosljy"><img src="https://avatars.githubusercontent.com/u/152587835?s=80" width="40" height="40" alt="tosljy" title="tosljy"></a> <a href="https://github.com/lll114514lll1919810lll"><img src="https://avatars.githubusercontent.com/u/233107340?s=80" width="40" height="40" alt="lll114514lll1919810lll" title="lll114514lll1919810lll"></a> <a href="https://github.com/ZSj925"><img src="https://avatars.githubusercontent.com/u/186182404?s=80" width="40" height="40" alt="ZSj925" title="ZSj925"></a> <a href="https://github.com/Seng-Jik"><img src="https://avatars.githubusercontent.com/u/11296891?s=80" width="40" height="40" alt="Seng-Jik" title="Seng-Jik"></a>

**Implementation & code** [zeki520](https://github.com/zeki520) · [lll114514lll1919810lll](https://github.com/lll114514lll1919810lll) · [ZSj925](https://github.com/ZSj925) · [Seng-Jik](https://github.com/Seng-Jik)

**Technical proposals & analysis** [ObnubiladO](https://github.com/ObnubiladO) · [tosljy](https://github.com/tosljy)

**Feedback, ideas & testing** [zurdonman](https://github.com/zurdonman) · [Myblueroom](https://github.com/Myblueroom) · [UID163844189](https://github.com/UID163844189)

[Contribution records & evidence](CONTRIBUTORS.md) · [Contributing guide](CONTRIBUTING.md)

<!-- COMMUNITY-CREDITS:END -->

## License

Licensed under [MITNC-1.0](LICENSE) (MIT + No Claude): MIT-style terms for everyone except Anthropic, PBC and its affiliates.
