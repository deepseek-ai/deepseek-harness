---
description: "Provide React, React DOM, and TanStack Virtual to the Web client's browser module table from one composition row, or replace that row to change the React runtime."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-react

English | [中文](README.zh.md)

## Summary

Mount this row and every browser plugin of a Web composition receives one shared React, React DOM, and TanStack Virtual when it requires them. The Web shell bundles none of these libraries, so a custom `cordis.yml` that replaces the built-in Web composition must list this row: without it, every plugin that requires one of the ids fails to import with `require("react/jsx-runtime") missed the module table`, and the boot page lists them. Replace the row with another package that provides the same module ids to run the composition on a different React build. Reload an open page after rebuilding the row.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The Web application bundle mounts the row; it accepts no configuration.

### When to choose it

Every Web composition that renders the client needs exactly one row that provides the ids below. Keep this row unless the composition must run on a different React build. A replacement package must provide all five ids and declare `dsh.client.immediately: true`, because the module system accepts provided ids only from an `immediately` row. Mount one provider only: the module system rejects the registration of a second provider and names the first.

### Minimal configuration

```yaml
- id: ui-react
  name: '@deepseek-ai/dsh-client-ui-react'
```

The row declares `immediately: true`, so its script runs in the first boot stage, before any plugin is imported. Row order in the composition does not matter.

### Provided modules

| Module id | Contents |
|---|---|
| `react`, `react/jsx-runtime` | React and its JSX runtime |
| `react-dom`, `react-dom/client` | React DOM and its root API |
| `@tanstack/react-virtual` | List virtualization hooks |

Plugin code imports these modules by the ids above, and its bundle leaves them to the module table, as the [shared module table](../web/README.md#the-shared-module-table) describes. Each id answers with that module's own exports, so a bundle built by any bundler reads them through its usual CommonJS interop. All plugins of a page receive the same instances, at the versions this package's `package.json` declares; the module table does not negotiate versions per plugin.

Product code never imports `@deepseek-ai/dsh-client-ui-react` or its `/client` entry, which exports only an empty `apply`. An in-process test page that needs the test process's React mounts the client test runtime's provider row ([`react-test-provider.ts`](../../test-support/client-runtime/src/assembly/react-test-provider.ts)) in place of this row.

### Dependencies of a plugin package

A plugin package that imports one of these modules lists the official npm package (`react`, `react-dom`, or `@tanstack/react-virtual`) in its own `devDependencies` and imports it by name; it does not list `@deepseek-ai/dsh-client-ui-react`. The dependency is development-only: it serves type checking and unit tests, and the package's bundle leaves the import to the module table, so in the page the plugin receives the instance this row provides. The installed copy does not run in the page, so keep its version range compatible with the version in this package's `package.json`. The [dependency rules](../AGENTS.md#dependency-declaration) state the manifest requirements for Client packages, including where the React type packages are declared.

### Providing is restricted to this row's tier

[Provided module ids](../modules/README.md#provided-module-ids) are a restricted mechanism of the Client module system, and this package is its only user. A consumer requires a provided id synchronously and names no supplier, so only a package of the `immediately` tier, whose script runs before any other bundle is imported, may provide. The Client build preset rejects the `provides` option for any other package, and the module system rejects the registration of any other row. The mechanism is not an alias or replacement facility for feature plugins: a provided id cannot take over a module that is already registered.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`tsdown.config.ts`](tsdown.config.ts) maps each id to the source file that re-exports the module, so the dependency is an ordinary import that TypeScript and the dependency tools see. The shared Client preset builds each file as its own chunk, named after the file, and `lib/client.js` holds only the package entry:

```js
window.__ModuleLoader__.load({ id: '@deepseek-ai/dsh-client-ui-react', chunk: 'client.react.js', deps: ['./client.rolldown-runtime.js'], factory })
window.__ModuleLoader__.load({ id: '@deepseek-ai/dsh-client-ui-react', chunk: 'client.react-dom.js', deps: ['./client.rolldown-runtime.js', './client.react.js'], factory })
// client.react-jsx-runtime.js, client.react-dom-client.js, client.react-virtual.js
window.__ModuleLoader__.load({
  id: '@deepseek-ai/dsh-client-ui-react', deps, factory,
  provides: { 'react': require => require('./client.react.js'), /* … */ },
})
```

The entry registration names the five chunk files as its `deps`, so the `immediately` tier downloads and registers them before the boot kernel creates any Loader entry, and every id is answerable before a consumer can require it. A module materializes on the first request for its id. Inside this package each id is bundled only in the chunk of the file that re-exports it; the chunks of `react-dom`, `react-dom/client`, and TanStack Virtual require React's chunk instead of a second copy, so the page holds one React.

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: an empty `apply` |
| [`src/client/react.ts`](src/client/react.ts) and its four siblings | One file per provided module: imports the module, exports it as the default export |
| [`src/index.ts`](src/index.ts) | Empty Host Loader entry |
| [`tsdown.config.ts`](tsdown.config.ts) | Maps each provided module id to its source file |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Web boot kernel](../web/README.md#the-shared-module-table) — the shared module table and what the shell itself seeds.
- [Client module system](../modules/README.md#provided-module-ids) — provided module ids, lazy materialization, and the `immediately` tier.
- [Client authoring rules](../AGENTS.md#shared-modules-and-the-module-graph) — how a plugin bundle requests shared modules.
- [Decision record](../../../.agents/notes/implemented/architecture/2026-11-28-react-runtime-as-a-client-row.md) — why the shell holds no React and why the declaration is a registration field.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package supplies browser libraries to Client plugins and registers nothing model-facing.

#### KV Cache effect

None; the package neither assembles nor sends a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits are current package constraints, not a task backlog.

- **Rebuilding the row needs a page reload** — an open page loads the rebuilt bundle and provides the ids again without reporting an error, but every bundle that already required React keeps the instance it received. A plugin that is loaded or replaced afterwards receives the rebuilt React, which the page's renderer does not drive: its slot entry fails with `Cannot read properties of null (reading 'useState')`. Reload the page after rebuilding this package; the reload driver does not do it.
- **Unminified React** — React publishes its production files unminified, and the shared Client preset does not shorten local names, so the React chunk is larger than a minified React build.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
