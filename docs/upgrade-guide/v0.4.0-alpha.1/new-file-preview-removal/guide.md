---
kind: upgrade-guide
description: "The `newFilePreview` field of `ui-sidebar-documentpreview` no longer has an effect: code previews always open in the read-only CodeMirror viewer, and its settings switch is removed."
---

# `newFilePreview` no longer selects the code preview

English | [中文](guide.zh.md)

## Change

In the previous release, the `newFilePreview` field of the `ui-sidebar-documentpreview` entry chose the body of the right sidebar's Code preview. `false`, the default, kept the code block view; `true` showed a read-only CodeMirror editor with Find in file. The **Enable new file preview** switch under **Settings → General → Chat experience** wrote the field.

Code previews now always open in the read-only CodeMirror viewer, and the switch is removed. The entry still accepts `newFilePreview` with either value, so a profile that contains it keeps loading, but the value has no effect. A profile that sets `false` or omits the field now shows the CodeMirror viewer as well, with line numbers, Find in file, and the keys the [code viewer](../../../../packages/client/ui-code-viewer/README.md#syntax-highlighting-diff-lines-search-and-copy) lists. The code block view is no longer available for code files.

## Migration

1. Remove the field from the `ui-sidebar-documentpreview` entry wherever it appears: the profile's `cordis.patch.yml`, `$DSH_HOME/cordis.patch.yml`, where the switch recorded it, and any overlay or `cordis.yml` you maintain. For example, delete the `newFilePreview` line from:

   ```yaml
   - id: ui-sidebar-documentpreview
     config:
       newFilePreview: true
   ```

   Delete `config` when it holds nothing else, and the entry when it holds only its `id`.
2. If you maintain a custom client plugin roster instead of composing `@deepseek-ai/dsh-bundle-web-app`, install and include `@deepseek-ai/dsh-client-ui-code-viewer` alongside `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`; without it, sidebar code previews fall back to plain text without viewer controls.
3. **Find in file** now reserves `Mod+F` (`Command+F` on macOS, `Ctrl+F` elsewhere) by default unless an active command already carries a saved custom binding overlapping `Mod+F` (including two-key chords that hold `Mod` and `F`). Pre-existing saved `Mod+F` bindings stay active and take precedence; reset or rebind that custom shortcut under **Settings → Keyboard Shortcuts** if you want `Mod+F` to trigger **Find in file** instead.
4. Search your configuration files for `newFilePreview` and confirm that no match remains. Restart DSH, open a source file from the right sidebar, and confirm that the Code preview shows line numbers and the **Find in file** button.
