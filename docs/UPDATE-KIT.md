# Update kit and routing

This plugin vendors `dsh-plugin-update-kit` v0.4.0 in `src/update-kit.js` (built copy:
`lib/update-kit.js`). `src/self-update.js` is a thin adapter that keeps this plugin's
own payload allowlist, package name, npm registry and environment variable names.

Local hardening kept on top of the vendored 0.4.0 copy:

- `rollback()` refuses an in-flight install (`update-in-flight`) and refuses when the
  on-disk version changed since the update (`version-changed`), as the previous local
  engine did.
- Backup listing ignores leftover `*.update-tmp` files.
- `Content-Length` is honoured for both Fetch `Headers` and plain object test doubles.

Runtime routing:

1. **Plugin auto (default)** resolves the host route from `pluginManager.listBundles`.
   For a registry install the scheduler calls DSH's `listVersions` / `updateBundle`
   via `autoUpdateThroughDshHost`; DSH owns package files, profile and lockfile.
2. **Pinned-commit Git** is read-only in this plugin and points to the DSH Plugins page.
3. **Host cannot manage the install** (GitHub branch, old host): the self-updater runs
   as the fallback, but `describeInstallOwner` refuses pinned source / exact version /
   non-latest tag. `link:` and source installs never enable writes.
4. **DSH official** is an explicit source switch. It stops automatic checks/writes here
   and leaves only the source switch and explanation.

When upgrading the vendored kit, re-run `node tests/test-self-update.mjs`,
`node tests/test-install-owner.mjs` and `node tests/test-update-routing.mjs`.
