---
description: "How client plugins supply slash commands and references to the composer and handle a selection."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-input-trigger

English | [中文](README.zh.md)

## Summary

Client plugins can suggest commands after `/` and references after `@`. The source that supplied a candidate handles its selection. To display the suggestions in the composer, mount [ui-input-trigger](../ui-input-trigger/README.md) as well.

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

Inject `inputTriggers` and register an [input source](src/types.ts) with `ctx.effect(() => ctx.inputTriggers.registerSource(source))`. Each trigger and source name pair must be unique. Disposing the registration removes its candidates from open menus.

For live results, call `request.refreshAfter(delayMs)` during a candidate lookup. The controller schedules the next lookup for that source after the current request finishes. Removing a source cancels its lookup and scheduled refresh independently. Changing the query or closing the menu, including when all groups return no items, cancels them for every source. A stable candidate `value` keeps the same item highlighted across reordering. If the highlighted item stays in place, refreshing the list preserves the user's scroll position.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The [service](src/client/service.ts) resolves one [controller](src/client/controller.ts) per Session binding. The controller tracks the caret, cancels superseded candidate requests and routes picks to the source. The composer applies edits only if the draft still matches the selected span.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These plugins supply candidates or consume the result:

- [ui-commands](../ui-commands/README.md) — slash commands.
- [ui-reference](../ui-reference/README.md) — file and Session references.
- [ui-conversation](../ui-conversation/README.md) — composer and draft editing.

-----

<a id="model-experience"></a>
## Model Experience

None, as the registered sources own command behavior and reference serialization.

#### KV Cache effect

None. This package does not assemble model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

Registration and menu state have different lifetimes:

- Sources register globally, not per Session. Each Session has its own menu state.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
