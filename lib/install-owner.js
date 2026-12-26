// dsh-chatgpt-sub — install-owner is shared with dsh-plugin-update-kit v0.4.0.
// Kept as a module so existing host/test imports stay stable and there is only
// one implementation of which package-manager spec may be self-updated.
export { readDependencySpec, describeInstallOwner } from './update-kit.js'
