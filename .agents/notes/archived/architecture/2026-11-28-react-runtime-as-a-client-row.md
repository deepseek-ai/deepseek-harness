# Agent Note: the React runtime as a replaceable Client row

Status: implemented
Archived: 2026-12-13

English | [中文](2026-11-28-react-runtime-as-a-client-row.zh.md)

> The [Client shell layering note](2026-08-15-client-shells-and-dynamic-packages.md) owns build forms, shared module requests, and dependency declarations for every Client package. This note supersedes two decisions of that note: that the Web shell seeds React and the React-based third-party library, and that a module request has only two suppliers. `client-store` remains the `staticLinked` library that the shell seeds ([three Client packages note](2026-11-27-client-packages-as-immediately-dynamic-plugins.md)).

## Problem

The Web shell bundled React, React DOM, and TanStack Virtual and seeded their module-table ids. The React runtime of a deployment was therefore fixed when the shell was built: a composition could not run on another React build, such as another major version, without rebuilding `apps/web`, although every other part of the client is a row that a composition can replace. The startup kernel renders its boot page with plain DOM and calls no React, yet its bundle carried all of it.

A supplier outside the shell must satisfy two constraints. A plugin bundle's factory calls `require('react')` synchronously when it is imported, and the boot kernel creates every Loader entry concurrently, so the module ids must be answerable before any entry is imported. The page must also hold one React: `react-dom`, `react-dom/client`, and TanStack Virtual must run on the instance that plugins receive as `react`.

## Decision

### `ui-react` provides five module ids

[`@deepseek-ai/dsh-client-ui-react`](../../../../packages/client/ui-react/README.md) is a dynamic plugin package with `platform: 'web'` and `immediately: true`, an empty Host `apply`, and a `/client` entry that exports only an empty `apply`. Its row provides `react`, `react/jsx-runtime`, `react-dom`, `react-dom/client`, and `@tanstack/react-virtual` to the module table, and [`packages/bundle/web-app/cordis.patch.yml`](../../../../packages/bundle/web-app/cordis.patch.yml) lists it. A composition changes the React runtime by replacing this row with a package that provides the same ids.

[`PLATFORM_MODULES`](../../../../packages/client/web/src/platform.ts) is unchanged: it remains the list of specifiers every dynamic bundle leaves to the module table, and only the supplier of these five entries moved.

### The shell seeds Cordis, Zod, and `client-store`, and rejects React

[`seed.ts`](../../../../packages/client/web/src/seed.ts) registers `@deepseek-ai/cordis`, which the kernel itself runs on, `zod`, and the `staticLinked` `client-store`. `client-store` imports only Zustand's vanilla and middleware entries and Immer, so the shell contains no React. [`rejectShellReact`](../../../../apps/web/reject-react.ts) fails the `apps/web` build when the module graph of the page or of a Worker bundle imports `react` or `react-dom`, directly or through a dependency, and names the importer.

### The declaration is the `provides` field of the bundle's entry registration

The object a bundle passes to `window.__ModuleLoader__.load()` may carry `provides`: module ids, each mapped to a function with the signature of `factory` ([`DshClientModuleManifest`](../../../../packages/util/package-manifest/src/client-module.ts)). The module system records each id as provided by the registering package. When a `require` or an `import` finds no record and no factory for an id, it calls that id's function once with the providing package's `require` and caches the result as a record owned by that package. A provided id matches by its exact text: `react-dom/client` is never read as the entry of a package named `react-dom`, and `<provided id>/client` is not rewritten to the provided id. Invalidating, replacing, or evicting the providing package drops its provided ids and their records, and its next script execution provides them again; pruning keeps a providing package while a remaining entry has requested a module it provides.

The declaration sits on the registration because the registration is where the module system already learns a bundle's module ids, chunks, and metadata. The statement arrives with the script that makes it true, takes effect when that script runs, and leaves with the package that made it. No manifest field, Host service, or boot-graph field holds a second copy that could disagree with the bundle, and no ordering rule is needed: the boot kernel executes the scripts of the `immediately` tier before it creates any Loader entry.

### Only an `immediately` row may provide

A consumer requires a provided id synchronously and names no supplier: `react` is a baseline request, not a `dsh.client.external` edge, so nothing in the graph orders a provider before its consumers. The stage-one tier is the only place where a script has run before any bundle is imported. Two layers therefore enforce the restriction. The build preset rejects the `provides` option for a package that does not declare `dsh.client.immediately: true`. The module system rejects, when the script registers, a `provides` field on a chunk registration, on a registration whose package is not a boot graph row, and on a row that is not `immediately`; it also rejects a provided id that already names a registered module, a boot graph row, or another package's provided id. A rejected registration registers nothing.

`provides` is a restricted mechanism of `client-modules`, and `ui-react` is its only user. It is not an alias or replacement facility for feature plugins: a provided id cannot take over an existing module, and feature plugins still share behavior through Cordis services and UI through slots.

### Each provided module is a package-local chunk

The shared Client preset accepts `clientBundle(dir, libEntry, { provides: { '<id>': 'src/client/<file>.ts' } })` ([`tsdown.client.ts`](../../../../packages/client/tsdown.client.ts)). Each listed file imports its module and exports it as the default export, so the dependency is an ordinary import that TypeScript and the dependency tools see, and the preset builds the file as one more entry of the browser build under a chunk named after it. `client.js` holds only the package entry: its registration names the chunk files in `deps` and writes each provided id as a function that requires its chunk.

```js
load({ id: '<package>', chunk: 'client.react.js', deps: ['./client.rolldown-runtime.js'], factory })
load({ id: '<package>', chunk: 'client.react-dom.js', deps: ['./client.rolldown-runtime.js', './client.react.js'], factory })
// client.react-jsx-runtime.js, client.react-dom-client.js, client.react-virtual.js
load({ id: '<package>', deps, factory, provides: { 'react': require => require('./client.react.js'), /* … */ } })
```

Inside the providing package an id is bundled only in the chunk of the file that re-exports it: the preset resolves every other import of it to that chunk file, so the bundler never splits the implementation into a shared chunk, and `react-dom`, `react-dom/client`, and TanStack Virtual require the one `client.react.js`. A provided id answers with the namespace that its file exports, which is the module itself for an ES module and the bundler's interop namespace for a CommonJS package. Each module materializes on its first request, and the existing chunk protocol already covers chunk names, ownership, and removal.

## Alternatives considered

**A `dsh.client.provide` field in `package.json`.** The Host would publish a second statement of what a bundle contains, which can disagree with the bundle; the [shell layering note](2026-08-15-client-shells-and-dynamic-packages.md) rejected a declared alias for the same reason.

**An API of the Host `clientModules` service.** Which modules a browser bundle carries is a property of that bundle, not of Host composition, and the boot graph would need a field to deliver it.

**An install interface called before `create()`.** It adds a second way to put a module into the table and an ordering between scripts ahead of boot.

**Alias registrations appended by a package-local build script.** `load({ id: 'react', factory })` after the package's own registration needs no module-system change, but no package owns the alias: replacing the row leaves it registered, the rebuilt script fails as a duplicate, and each provider would write its own build step.

**Namespace exports from `/client`.** Registrations would read `React`, `ReactDom`, and the others from the entry's exports; every module then evaluates when the entry materializes, consumers receive namespace copies instead of the modules' own exports, and the entry gains value exports that no bundle may import.

**Create provider rows before other rows.** An ordering rule in the boot kernel, or a row flag for it, would restate what the `immediately` tier already guarantees.

**Provide `client-store` from the same row.** The store imports no React and the shell seeds it; moving it would make every composition depend on the React row for a React-free library and would distribute Zustand and Immer through a second bundle.

**Keep React in the shell and deduplicate it.** The shell would still fix the React build of every composition.

## Consequences

- A Web composition must list a row that provides the five ids. Without one, every bundle that requires a provided id fails to import and the boot page lists them. With two, the module system rejects the second registration and names the first provider.
- The shell's `index-*.js` shrinks by about 251 kB, 78 kB gzipped. `ui-react`'s `client.js` is about 518 kB, 106 kB gzipped, because React publishes its production files unminified and the preset does not shorten local names, so a first load transfers about 28 kB more gzipped.
- Replacing `ui-react` in an open page leaves two React instances. The page loads the rebuilt script, which provides the ids again, but a bundle that already required React keeps the instance it received, and a bundle materialized afterwards receives the rebuilt one. That bundle's components then call hooks that the page's renderer does not drive, and its slot entry fails with `Cannot read properties of null (reading 'useState')` until the page reloads. The HMR driver does not reload the page for this row.
- An in-process test page that needs the test process's React mounts the client test runtime's provider row in place of this row ([`react-test-provider.ts`](../../../../packages/test-support/client-runtime/src/assembly/react-test-provider.ts)); its `provides` replaces this row's ids instead of competing with them, so the application and `@testing-library/react` share one React instance. Product compositions keep this row.
- No gate checks that a composition has a provider; a composition without one fails at boot on the missing id.
- Tests pin the module system ([`loader.client.spec.ts`](../../../../packages/client/modules/tests/loader.client.spec.ts), [`entries.client.spec.ts`](../../../../packages/client/modules/tests/entries.client.spec.ts)), the preset option with a consumer built by the same preset ([`client-bundle-chunk-deps.client.spec.ts`](../../../../scripts/client-bundle-chunk-deps.client.spec.ts)), the built row ([`client-bundle.client.spec.ts`](../../../../packages/client/ui-react/tests/client-bundle.client.spec.ts)), the shell seed ([`seed.client.spec.ts`](../../../../packages/client/web/tests/seed.client.spec.ts)), and the shell's React rule ([`reject-react.spec.ts`](../../../../apps/web/tests/reject-react.spec.ts)).
