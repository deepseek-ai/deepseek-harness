---
kind: upgrade-guide
description: "Computer Use providers load prebuilt helpers and accept but ignore sourceSigning and buildTimeoutMs."
---

# Build the Computer Use helper before starting DSH from source

English | [中文](guide.zh.md)

## Change

The macOS and Windows providers previously compiled the native helper when activated in a source checkout. They now load the helper selected at build time. Installed packages still use their bundled helper. The providers no longer use `buildTimeoutMs` or the macOS `sourceSigning` setting. `@deepseek-ai/dsh-cua/native-build` no longer exports `buildNativeExecutable`.

## Migration

1. You can keep `buildTimeoutMs` and `sourceSigning` in existing profiles. Neither setting affects the prebuilt helper. Apply any custom build deadline to the build command instead. Installed packages and explicit `helperPath` overrides need no signing changes.
2. For macOS development, move `sourceSigning.identity` and `sourceSigning.keychain` to the build environment as `DSH_CUA_SIGNING_IDENTITY` and `DSH_CUA_SIGNING_KEYCHAIN` (absolute path). Reuse the same certificate across worktrees. For ad-hoc signing, leave both unset. An `official` macOS build requires both variables and a Developer ID Application certificate; see the [macOS provider](../../../../packages/computer-use/cua-macos/README.md#use-this-package).
3. In a source checkout, run `pnpm run build:artifacts` at the repository root. To rebuild only the helper, run `pnpm run build:native-cua`. Replace calls to `buildNativeExecutable` in plugins with a build step before startup. Linux does not build a Windows helper; if you explicitly mount the Windows provider in WSL, set `helperPath` to an existing executable's absolute path.
4. Restart DSH with Computer Use enabled and check that its permission page reports the platform's permission state. If you built with `DSH_SKIP_CUA_HELPER_BUILD=1`, unset it and rebuild the helper first, or provide `helperPath`.
