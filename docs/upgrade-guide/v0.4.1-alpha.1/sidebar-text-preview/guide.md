---
kind: upgrade-guide
description: "Custom clients need the code viewer to preview ordinary text and source files in the sidebar."
---

# Sidebar text previews require the code viewer

English | [中文](guide.zh.md)

## Change

The sidebar previously displayed plain text when the code viewer was unavailable. Ordinary text and source files now share the Code viewer. If the viewer is missing or fails to load or mount, the preview shows an error. The built-in Plain text option is gone.

## Migration

1. If you maintain a custom client plugin list, install and enable `@deepseek-ai/dsh-client-ui-code-viewer` alongside `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`. The default `@deepseek-ai/dsh-bundle-web-app` already includes both.
2. If a plugin selects the built-in text renderer by ID, replace `@deepseek-ai/dsh-client-ui-sidebar-documentpreview/text` with `@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code`.
3. Open a nonempty `.txt` file in the sidebar. Check that the text and line numbers appear.
