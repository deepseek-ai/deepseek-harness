---
description: "Session data layer for package authors: the read-only and writable views of one Session's header, inherited cut, and event log, and the abstract ctx.sessionData service that creates and opens them."
kind: "package-library"
---

# @deepseek-ai/dsh-session-data

English | [中文](README.zh.md)

## Summary

`dsh-session-data` defines `ReadonlySessionData` and `SessionData`: one Session's header, inherited cut, and event log, plus the write handle that stores appended events. `SessionDataService` is the abstract `ctx.sessionData` service whose implementation creates new data and opens stored data. The package also provides the array-backed implementation that validated in-memory logs use, and it augments the `Session` and `SessionStore` interfaces with `readonlyView` and `prepareFromData`. It is a library, not a plugin: a persistence provider such as `dsh-session-data-persisted` supplies the service.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Import types and pure helpers from the package root; mounting a provider is the composition's job.

```ts
import { SessionDataService } from '@deepseek-ai/dsh-session-data'
import type { ReadonlySessionData, SessionData } from '@deepseek-ai/dsh-session-data'
```

`ctx.sessionData.create(header, options)` returns writable `SessionData` that no Session has been built from yet; `ctx.sessionData.open(id, options)` returns writable data for a stored Session resumed for writing or a `ReadonlySessionData` snapshot for reading.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [`src/data.ts`](src/data.ts) | Data interfaces, service definition, `Context.sessionData` declaration, error codes |
| [`src/data-array.ts`](src/data-array.ts) | `ReadonlyArraySessionData`, `ArraySessionData`, and the forwarding read-only view |
| [`src/augment.ts`](src/augment.ts) | Module augmentation contributing `Session.readonlyView` and `SessionStore.prepareFromData` |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`dsh-session`](../session/README.md) — the event, header, and interface definitions the data carries.
- [`dsh-session-store`](../session-store/README.md) — `Session` and `ctx.sessions`, built on this data.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
