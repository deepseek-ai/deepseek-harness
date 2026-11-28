---
kind: upgrade-guide
description: "The DeepSeek chat import optional bundle is removed; the Web composition mounts its row, and the import opens from Settings → General instead of the button beside New session."
---

# DeepSeek chat import bundle removed

English | [中文](guide.zh.md)

## Change

In 0.2.3-alpha.3, switching on DeepSeek chat import in the Plugins page appended `@deepseek-ai/dsh-deepseek-chat-import` to `dsh.profile.bundles` in `$DSH_HOME/profiles/<name>/package.json`. That bundle inserted the `deepseek-chat-import` row, which added an upload button beside New session; profiles without it offered no import.

The next release removes the bundle role of the package. `@deepseek-ai/dsh-web-app` mounts the row with the same id in every Web and Desktop profile, so the import is available by default. Its entry is the "Import DeepSeek chats" row under Data management in Settings → General; the button beside New session is gone. The package no longer exports `./cordis.patch.yml`, and the Plugins page no longer lists it.

Loading a profile removes `@deepseek-ai/dsh-deepseek-chat-import` from its `dsh.profile.bundles` and rewrites `package.json`; other manifest fields are kept. Imported Sessions, the package name, the row id, the upload route, and the row's `config` fields are unchanged, so an existing `config` override on `deepseek-chat-import` in `cordis.patch.yml` or a `--patch` overlay stays effective.

## Migration

1. Start `dsh` once with each affected profile to remove the retired bundle selection automatically. A profile directory that another tool writes must drop the entry from `dsh.profile.bundles` itself.
2. To keep the import off, add `- {id: deepseek-chat-import, disabled: true}` to the profile's `cordis.patch.yml`.
3. A composition that does not include `@deepseek-ai/dsh-web-app` and relied on the bundle must insert the row itself: `- insert: [{id: deepseek-chat-import, name: '@deepseek-ai/dsh-deepseek-chat-import'}]`. A composition that reads `@deepseek-ai/dsh-deepseek-chat-import/cordis.patch.yml` must stop reading it.
4. Confirm: `dsh.profile.bundles` no longer lists the package, the Plugins page shows no failed DeepSeek chat import entry, and Settings → General shows the "Import DeepSeek chats" row for the owner.
