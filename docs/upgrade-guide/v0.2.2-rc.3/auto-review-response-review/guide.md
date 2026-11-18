---
kind: upgrade-guide
description: "Auto mode judges each response together, makes denials final, asks the user only after review failures, and moves Sessions to Workspace write on removal."
---

# Auto mode reviews each response

English | [中文](guide.zh.md)

## Change

In v0.2.2-rc.1, the experimental `@deepseek-ai/dsh-experimental-auto-review` layer reviewed every native call and every `run_code` inner call separately, asked the user after a denial when the approval policy was `ask`, failed a call with `AUTO_REVIEW_FAILED` when the review itself failed, and moved live Auto Sessions to Full access when the plugin was removed while the application ran.

Now auto authorization judges all tool calls of one model response together, and reviews `run_code` as one call with its program, inner `tools.*` calls included. A response whose calls only read, or only write inside the workspace, runs without a review. By default, the reviewer denies only calls that would cause unrequested harm. If it denies any call, no call of the response runs, under either approval policy: denied calls fail with `AUTO_REVIEW_DENIED` and allowed siblings with the new code `AUTO_REVIEW_STOPPED`. Result texts name the call's position in the response instead of the tool name, and name the reviewer `the auto-permission reviewer`. When the review fails, an attended Session asks the user once for the response; a rejection fails the calls with the new code `AUTO_REVIEW_USER_REJECTED`. `AUTO_REVIEW_FAILED` now occurs only when nobody can be asked. A call of a Session that still selects Auto while the plugin is not loaded, as during application shutdown, is refused with `AUTO_PRESET_UNAVAILABLE`. Removing the plugin while the application runs moves live Auto Sessions to Workspace write, or to Full access when open persistent terminals prevent narrowing the sandbox, and the plugin fails to load unless the `permission` row configures `workspace-write` and `danger-full-access`. The `auto-review` row accepts `model`, `maxOutputTokens`, `safeCalls`, and four [`deny*` rules](../../../../packages/experimental/auto-review/README.md#use-this-package) that deny more calls. The permission pickers show the mode as `Auto`, and the Plugins page shows the plugin as `Auto permission mode`; the package, row, preset and error codes keep their names.

Users of Auto in Web and headless profiles, and scripts that read Auto mode error codes or result text, are affected.

## Migration

1. Make sure the profile's `permission` row still configures the `workspace-write` and `danger-full-access` presets; the default Web and headless profiles do.
2. Update scripts that read `tool_result.error.code` from `dsh headless --json` output to accept `AUTO_REVIEW_STOPPED`, `AUTO_REVIEW_USER_REJECTED` and `AUTO_PRESET_UNAVAILABLE`, and stop matching the old `Auto review rejected tool "<name>"` text and other result texts that start with `Auto review`. Records of every review now also appear as `plugin_record` lines named `plugin:auto-review/review`.
3. To review with a model other than the Session's, set `model` on the `auto-review` row, for example `{ provider: deepseek-official, model: deepseek-test }`.
4. To review every response, including reads and workspace writes, set `safeCalls: false` on the `auto-review` row.
5. Select Auto in a Session, let it run a command, and confirm that the Plugins page lists the Auto mode settings and the tool row shows a shield.
