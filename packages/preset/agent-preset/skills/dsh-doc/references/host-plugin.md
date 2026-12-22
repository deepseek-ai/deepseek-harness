# Bundles and Host plugins

A bundle is a package whose `package.json` declares `dsh.bundle.patch`; the YAML patch inserts plugin entries. Give the package and rows unique names; use the Loader's existing YAML syntax, including `!!js` where expressions are needed. Read an existing patch before editing it: a matching override replaces the complete `config`.

## Manifest

A Host-only bundle needs no dependencies, install scripts, or build tool:

```json
{
  "name": "@local/my-plugin",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./index.js" },
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

`cordis.patch.yml`:

```yaml
- insert:
    - id: my-plugin
      name: '@local/my-plugin'
      config: {}
```

To declare the DSH versions the bundle supports in `engines.dsh`, read `references/dsh-version.md` first.

## Display metadata, detail document, and icon

Plugin Manager and Settings read `meta.title` and `meta.description` from exported locale JSON and an icon from exported resources without activating plugins. The plugin detail page shows the document named by `meta.detail`, or the package README if no locale in the fallback chain specifies one.

Before listing a third-party plugin on the plugin market, consider these recommendations.

- **Package names and identifiers.** Avoid using or imitating `@deepseek`, `@deepseek-ai`, `@deepseek-harness`, or other identifiers that suggest an official release.
- **Title and description.** Use plain text for the `name` and `description` fields in `package.json` and the `meta.title` and `meta.description` fields in locale JSON files. Avoid external links, images, audio, video, or embedded markup in these fields.
- **Detail content.** Use `meta.detail` to provide a packaged Markdown guide that explains how to use the plugin in DSH. Leave installation steps in the README. Avoid contact or promotional details such as WeChat IDs, QQ groups, phone numbers, and Telegram handles. Limit external links and avoid remote images, audio, and video.
- **Dependency delivery.** Minimize extra downloads from `dependencies`, `optionalDependencies`, and automatically installed `peerDependencies`. You can bundle third-party code into one file or use `bundleDependencies` (also spelled `bundledDependencies`). In the latter case, keep the corresponding `dependencies` entries. Keep Host-provided peers external.

Complete this checklist before installation:

- In `locale/en.json` and other supported locales, including the user's language, replace template text with a recognizable `meta.title` and summarize verified features, usage, and essential limitations in `meta.description`. Write English titles and other UI labels in sentence case, as in `Git worktrees`.
- For bundles delivered by this skill, follow `references/plugin-details.md` for the optional single-image preview, locale paths, packaging, and verification. The page omits raw HTML and renders relative links as plain text. A malformed `meta.detail`, a missing detail file, or a document exceeding `pluginManager.detailMaxBytes` (default 1 MiB) shows an error with **Retry** without falling back to the README.
- **Icon.** Create an original icon or use artwork whose license permits redistribution, retaining any required attribution. Read `references/artwork.md` before drawing or revising an icon. Verify that the icon renders in the declared format (SVG, PNG, JPEG, or WebP) and is at most 256 KiB. Absolute paths, URLs, and paths or symlinks outside the package are rejected.
- Export `./locale/*.json` and `./icon`. Retain existing runtime exports. Include the patch, locales, detail directory, icon, and runtime files in `files`. Verify the packed contents. For linked local directories, check the files directly. `files` does not filter them.

For example, the locale file contains:

```json
{ "meta": { "title": "My decoration", "description": "Draws a badge under the composer.", "detail": "docs/DETAIL.md" } }
```

```json
{
  "exports": { "./locale/*.json": "./locale/*.json", "./icon": "./icon.svg" },
  "files": ["index.js", "cordis.patch.yml", "locale/*.json", "docs", "icon.svg"]
}
```

A package-root plugin's `icon` in `package.json` takes priority over `./icon` and is relative to the manifest directory. Missing titles and descriptions fall back to `name` and `description` when the manifest is accessible. If you use `exports`, expose `./package.json` for this fallback. A subpath such as `my-plugins/search` exports `./search/locale/*.json` and `./search/icon` and never reads the manifest. Missing icons use default artwork. Icon errors produce a diagnostic and preserve valid text.

After installation, check the title, description, details, and icons in English and the user's locale. Check bundle details and plugin rows for diagnostics and unintended fallbacks. Each row shows its own icon or generic artwork. Without browser control, inspect installed resources and report the display as unverified.

Keep existing metadata if it still fits. Disposable fixtures and explicitly requested metadata-free packages may omit resources. Explain omissions in the delivery report. Host-only and configuration-only bundles still appear in the inventory and do not qualify on that basis alone.

## Host plugin export forms

`index.js` exports one of these forms; do not mix them:

- `export function apply(ctx, config) {}` with optional `export const inject = ['tools']` and `export const Config`.
- A service class as the default export.

Register every resource inside `apply` with `ctx.effect` or `ctx.on` and return its cleanup. A plugin that declares `Config` validates the row's `config` at activation; before writing an installed plugin's `config`, read its schema from `Config.listConfigs` through `cordis_inspect`, following `$defs` references, or from the owning package's README and source when inspection is unavailable.

## Persist your own configuration

Read `references/configuration.md` before saving plugin configuration or credentials.

## Install, enable, and observe

`plugin_manager` `install_bundle` performs package installation and bundle selection; do not reproduce those steps with shell commands. Only pass `approvedBuilds` after the user explicitly approves the reported pending build scripts. Preserve returned failures and pending states; report success only after observing the requested capability.

`list_plugins` and `list_bundles` return exact identifiers for existing installations. `set_plugin` and `set_bundle` toggle them; `remove_bundle` removes a bundle. Inspect saved-state and activation outcomes separately: `failed` requires diagnosis, `overridden` means a higher-priority layer wins, and `restart-required` means the change is not live. With HMR, installing a new bundle activates it, and an installed package whose files changed on disk, including the directory a local installation links, reloads at the next profile recomposition without a restart: call `set_plugin` on its row with `enabled: true`, which recomposes even when the row is already enabled. `install_bundle` with an already-installed spec returns `already-installed` and reloads nothing. After the call, exercise the changed capability; a Client bundle whose `client.js` changed reaches open pages through Client HMR. Do not report that a restart is required before recomposing and probing the change, and do not infer updated browser code from an unchanged slot id.
