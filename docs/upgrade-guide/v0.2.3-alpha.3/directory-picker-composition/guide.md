---
kind: upgrade-guide
description: "The adaptive directory picker mounts only a Host backend; both browser surfaces are always-registered Component Factories, and GUI compositions no longer pin an interaction by composing package rows."
---

# Directory-picker surfaces are always-registered Factories

English | [中文](guide.zh.md)

## Change

Before, the `directory-picker` row (`@deepseek-ai/dsh-host-directory-picker-auto`) resolved an interaction at boot and mounted its Host backend and browser surface as Loader entries. Fixing an interaction meant replacing that row with a concrete backend row plus a `ui-directory-picker-*` client row.

Now both `@deepseek-ai/dsh-client-ui-directory-picker-browse` and `@deepseek-ai/dsh-client-ui-directory-picker-native` are always-on rows of the web-app bundle and only register the Component Factories `directory.browser.web` and `directory.browser.native`; they no longer occupy any slot. The `directory-picker` row is adaptive only. Its Host face samples host facts on activation, mounts the resolved backend, and publishes the choice to each rendered page as the `__DSH_DIRECTORY_PICKER_BACKEND__` global; its browser half occupies the directory flows with the matching Factory. There is no `Config` field, runtime override, or new picker request.

Affected: custom `cordis.yml` files, bundle patches, and `--patch` overlays that pinned a GUI interaction or relied on a stock client surface row. Compositions using the shipped `@deepseek-ai/dsh-web-app` bundle without overriding the picker need no change; Host-only compositions that compose a backend row directly for `ctx.directoryPicker` keep working.

The install closure also changes: the package no longer declares `@deepseek-ai/dsh-host-directory-picker-browse`, `@deepseek-ai/dsh-host-directory-picker-native`, `@deepseek-ai/cordis-plugin-loader`, or `@deepseek-ai/dsh-client-connection` as `peerDependencies`. A consumer of the published package that relied on peer auto-installation for its backend must now declare the browse or native backend itself; the shipped `@deepseek-ai/dsh-web-app` bundle already declares both.

## Migration

1. In each overlay or profile patch that pinned the GUI interaction, delete the whole mechanism: the `disabled: true` entry for `directory-picker`, the inserted concrete backend row, and the inserted `ui-directory-picker-*` row. Leaving a concrete backend row beside the active adaptive row fails loud with a duplicate `directoryPicker` service.

   ```yaml
   # remove
   - id: directory-picker
     disabled: true
   - insert:
       - id: directory-picker-browse
         name: '@deepseek-ai/dsh-host-directory-picker-browse'
       - id: ui-directory-picker-browse
         name: '@deepseek-ai/dsh-client-ui-directory-picker-browse'
   ```

   The row again selects from host facts. To resolve `browse`, trust a non-loopback authority in `connection.trustedHosts`, bind non-loopback, launch over SSH, or run on Linux without a servable display or chooser binary. An attended loopback launch on a desktop host resolves `native`. If those facts cannot hold, disabling the adaptive row and composing one concrete backend row now serves only Host-only `ctx.directoryPicker`, with no browser surface.

2. Remove `ui-directory-picker-browse` / `ui-directory-picker-native` rows from custom browser rosters; the web-app bundle already carries them. Host-only compositions that insert only a concrete backend row to expose `ctx.directoryPicker` drop any client surface row beside it.

3. Third-party slots that contributed their own occupant into a `directory-flow` hole are unaffected. Code that imported `SURFACE_PACKAGES` from `@deepseek-ai/dsh-host-directory-picker-auto` should use `BACKEND_PACKAGES` only; the surfaces are ordinary static rows.

4. Confirm: boot the web GUI. A host resolving `browse` opens the in-app Select Workspace Directory dialog from every add-workspace entry; a host resolving `native` opens the OS chooser. `pnpm run verify-cordis-config` passes for edited configuration files.
