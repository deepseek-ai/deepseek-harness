# Agent Note: Plugins depend on vendored Cordis packages under their upstream names

Status: implemented

English | [中文](2026-12-20-cordis-upstream-package-aliases.zh.md)

## Problem

DSH publishes its vendored Cordis copies under the `@deepseek-ai` scope ([rescope](../../../../docs/rescope.md)), and every plugin imports them under those names: `import { Context } from '@deepseek-ai/cordis'`, `declare module '@deepseek-ai/cordis'`, and `name: '@deepseek-ai/cordis-plugin-timer'` in `cordis.yml`. Those names spread into every third-party plugin's `package.json`, source, and published declarations. When the vendored copies later converge on upstream Cordis, each of those plugins would have to rename its dependencies, imports, and module augmentations again, which is a breaking change for every plugin author after 1.0. The vendored copies still diverge from upstream, so DSH cannot depend on upstream packages yet.

## Decision

Plugins and DSH itself name a vendored Cordis package by its upstream name and install the published package through an `npm:` alias, for example `"cordis": "npm:@deepseek-ai/cordis@^4.2.1"` and `"@cordisjs/timer": "npm:@deepseek-ai/cordis-plugin-timer@^1.3.1"`. Source imports `cordis` and augments `declare module 'cordis'`. Converging on upstream later changes only the dependency value.

- **One table.** `CORDIS_PACKAGE_ALIASES` in [`dsh-official-bundles`](../../../../packages/util/official-bundles/README.md#cordis-package-aliases) pairs each upstream name with its published name: `cordis`, `cosmokit`, `schemastery`, `@cordisjs/{include,group,timer,hmr,http,logger-console}` with `@deepseek-ai/cordis-plugin-<same>`, and `@cordisjs/element` and `@cordisjs/fetch-file` with `@deepseek-ai/cordis-element` and `@deepseek-ai/cordis-fetch-file`. The package already holds the installation-owned package lists, has no runtime identity, and is a dependency of app-boot and the plugin manager.
- **Both names are one package.** [App-boot profile resolution](../../../../packages/boot/app-boot/README.md) answers a request for either name with the runtime entry of the other when only the other is declared, for ESM and CommonJS, from profiles, installed packages, linked roots that declare either name as a peer, profile-local packages, and bundle plugin bindings; Node then looks up the declared name, so both names load one file and one module instance. The [Web shell](../../../../packages/client/web/README.md) seeds Cordis under both module ids with one namespace object. Compatibility admission, plugin manager protection, bundle plugin binding, and the Typert analyzer compare names through the table. Old plugins that still import `@deepseek-ai/cordis` keep working at run time against an installation that declares `cordis`.
- **Published names and versions stay.** The packages keep their `@deepseek-ai` names and their DSH release versions; only the dependency keys change. A version ahead of upstream, such as `@deepseek-ai/cordis` 4.2.1 against upstream 4.0.0-rc.15, is why a dependency must always use the `npm:` form: a plain `"cordis": "^4.2.1"` names the upstream registry package.
- **The Loader and the IM packages have no pair.** Upstream removed `@cordisjs/loader` after 4.0.0-rc.14 in favor of `spec`, `group`, and `include`, so an alias would bind plugins to a discontinued name; the Loader stays `@deepseek-ai/cordis-plugin-loader` until DSH drops it. The IM packages derive from Satori and are DSH-owned forks.

## pnpm and aliased peers

A peer dependency written as `"cordis": "npm:@deepseek-ai/cordis@^4.2.1"` installs without warning under pnpm 11.28.5, also with strict peer dependencies; pnpm 10.33 reports a false `unmet peer` that fails only a strict install. A peer written as a plain range installs quietly but makes npm auto-install the upstream package, so plugins use the alias form. `pnpm pack` rewrites `workspace:@deepseek-ai/cordis@~` to `npm:@deepseek-ai/cordis@~<version>` in `dependencies` and `devDependencies`, but to `npm:@deepseek-ai/cordis@*` in `peerDependencies` under pnpm 11.28.5; the repository's publish pipeline must restore the peer range or write it explicitly.

## Alternatives considered

**Keep the `@deepseek-ai` names until the forks are gone.** Every plugin written before that point would carry the scoped names, and the eventual switch would break all of them at once instead of now, before 1.0.

**Publish under the upstream names.** The harness would publish packages named `cordis` and `@cordisjs/*` that it does not own, which the [rescope](../../../../docs/rescope.md) avoided.

**Rename the published packages to shorter names such as `@deepseek-ai/include`.** The alias already decouples import names from published names, a rename would add another migration for installed profiles, and short generic names inside the scope collide with unrelated packages.

**Align the published versions with upstream.** Published versions cannot move backwards under one name, and equal version numbers would suggest equal contents while the sources still differ.

**Map names with a Loader builtin.** A builtin answers only `cordis:` rows; imports inside plugins, CommonJS requests, and the Web module table would still miss the other name.

## Consequences

Plugin authors change their `package.json` keys, imports, and module augmentations once; a plugin that does not change still loads, and only its type declarations stop merging when its consumer installs only the upstream name. The profile resolver and the Web module table carry one more lookup for a missed name. Worker images that the experimental webworker packer builds for the browser resolve only the declared name. Converging on upstream later replaces the alias values and the table entries without touching plugin sources.
