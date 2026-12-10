---
kind: upgrade-guide
description: "The DeepSeek chat import optional bundle is removed; the Web composition mounts its row, and the import opens from Settings → General instead of the button beside New session."
---

# DeepSeek chat import bundle removed

English | [中文](guide.zh.md)

## Change

In 0.2.3-alpha.4, switching on DeepSeek chat import in the Plugins page appended `@deepseek-ai/dsh-deepseek-chat-import` to `dsh.profile.bundles` in `$DSH_HOME/profiles/<name>/package.json`. That bundle inserted the `deepseek-chat-import` row, which added an upload button beside New session; profiles without it offered no import.

The next release removes the bundle role of the package. `@deepseek-ai/dsh-web-app` mounts the row with the same id in every Web and Desktop profile, so the import is available by default. Its entry is the "Import DeepSeek chats" row under Data management in Settings → General; the button beside New session is gone. The package no longer exports `./cordis.patch.yml`, and the Plugins page no longer lists it.

Loading a profile removes `@deepseek-ai/dsh-deepseek-chat-import` from its `dsh.profile.bundles` and rewrites `package.json`; other manifest fields are kept. Imported Sessions, the package name, the row id, the upload route, and the row's existing `config` fields are unchanged, so an existing `config` override on `deepseek-chat-import` in `cordis.patch.yml` or a `--patch` overlay stays effective.

The import stages an archive in a file on the Host instead of holding it in memory, and accepts archives up to 5 GiB by default instead of 512 MiB. The row gains the `stagingDirectory` field, which `@deepseek-ai/dsh-web-app` sets to `$DSH_HOME/cache/deepseek-chat-import`; the directory needs free space for one archive. A patch or overlay that sets `config` on the row replaces the whole config, so an existing override stages archives in `dsh-deepseek-chat-import` under the system temporary directory until it restates `stagingDirectory`. In the package's exported types, `DeepseekChatImportRequest.archive` (bytes) is now `archiveFd` (a file descriptor), and `UploadRouteHandler.import` receives that descriptor.

## Migration

1. Start `dsh` once with each affected profile to remove the retired bundle selection automatically. A profile directory that another tool writes must drop the entry from `dsh.profile.bundles` itself.
2. To keep the import off, add `- {id: deepseek-chat-import, disabled: true}` to the profile's `cordis.patch.yml`.
3. A composition that does not include `@deepseek-ai/dsh-web-app` and relied on the bundle must insert the row itself: `- insert: [{id: deepseek-chat-import, name: '@deepseek-ai/dsh-deepseek-chat-import'}]`. A composition that reads `@deepseek-ai/dsh-deepseek-chat-import/cordis.patch.yml` must stop reading it.
4. To keep staged archives under `$DSH_HOME`, add `stagingDirectory: !!js dshHomePath('cache', 'deepseek-chat-import')` to an existing `config` override on `deepseek-chat-import`.
5. Confirm: `dsh.profile.bundles` no longer lists the package, the Plugins page shows no failed DeepSeek chat import entry, and Settings → General shows the "Import DeepSeek chats" row for the owner.
