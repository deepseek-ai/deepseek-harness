---
description: "Save active profile configuration and apply it through Loader."
kind: "package-reference"
---

# @deepseek-ai/dsh-config-editor

English | [中文](README.zh.md)

## Summary

Save plugin configuration in the active profile patch. If the Harness home patch overrides the config of an entry declared by a bundle or the profile patch, the editor saves it to the home patch instead. Callers can also add a row, remove a row that the profile patch added, and replace the config of a row that is switched off or failed.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount this service in a profile application with Loader and `profileContext`. It has no configuration fields.

```yaml
- id: config-editor
  name: '@deepseek-ai/dsh-config-editor'
```

Use [settings](../../settings/settings/README.md) for forms restricted to live fields. Callers that edit complete configuration can use `ctx.configEditor.edit()`; ordinary fields retain Loader’s normal lifecycle.

Callers that manage rows have three more operations. `insert()` appends a row to the profile patch and starts it. `remove()` deletes a row that the profile patch inserted, together with the patch’s overrides of that row; `configuration()` marks such a row as `inserted`, and `remove()` refuses every other row. `editRow()` replaces a row’s config as `edit()` does and also accepts a row that is switched off or failed: that row stores the config as given, and its plugin validates it at the next start.

A row that `insert()` or `editRow()` writes must be active afterwards unless it is switched off. When the row fails to start or waits for a service, the call rejects with the activation diagnostic, and the file gets its prior content back.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The [editor](src/index.ts) reconciles external changes before deriving a candidate and holds the profile manifest and home patch locks during edits. Before writing, it checks that the composed configuration uses the new value. It atomically replaces the patch, preserves a symlink on the home patch, and keeps YAML comments and `!!js` expressions outside replaced values. Insertions and removals target the profile patch. A failed reconciliation restores the prior document and reloads the prior patches.

Configuration reads share one composition for entries without profile or home config overrides. Overridden entries are composed through their write target with only their own override in that layer removed; inserts and other entries' overrides remain effective. Returned configs are detached, and compositions are not cached between reads.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Profile loading](../app-boot/README.md) — patch composition.
- [HMR](../hmr/README.md) — reload coordination.
- [Settings](../../settings/settings/README.md) — schema-derived forms.

<a id="model-experience"></a>
## Model Experience

Indirectly, through configuration values consumed by model-facing plugins.

#### KV Cache effect

Consumers that change request prefixes determine cache effects.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The editor does not save config edits to entries added by the home patch or a command-line overlay. A command-line overlay can also block an edit by overriding the value.
- Every profile shares the home patch. Resetting a home-owned entry to its inherited value removes the home override for all profiles, and the form cannot change the active profile's own override for that entry.
- A complete config override preserves ordinary fields but pins their current raw values at the written layer.
- Only uniquely addressed entries owned by the profile’s root Include are editable.
- `remove()` accepts only a row that an `insert` item of the profile patch lists directly. A row inside an inserted group, and a row that a bundle or a higher layer adds, cannot be removed. Removing an inserted group leaves the profile patch items that target its nested rows or insert rows into it; those items no longer apply.
- `insert()` and `editRow()` cannot store a config for a row that waits for a service, because a written row that is switched on must be active afterwards.
- After a rejected write, the editor reconciles the prior patches. When that reconciliation is rejected too, the editor logs its rejection as a warning, the rows it names stay inactive, and the caller receives only the rejection of its own write.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
