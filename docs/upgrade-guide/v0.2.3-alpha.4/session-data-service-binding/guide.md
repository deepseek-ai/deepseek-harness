---
kind: upgrade-guide
description: "`ArraySessionData` and `ReadonlyArraySessionData` take the `sessionData` service that creates them as a second constructor argument; a service instance expires with its plugin, after which `create`, `open`, and the `fork` of its data refuse before storage."
---

# Array Session data is constructed with the `sessionData` service it binds

English | [中文](guide.zh.md)

## Change

In `@deepseek-ai/dsh-session-data`, `new ArraySessionData(log)` and `new ReadonlyArraySessionData(log)` become `new ArraySessionData(log, service)` and `new ReadonlyArraySessionData(log, service)`. The data binds that `sessionData` service, the instance that creates it, for its whole lifetime and reaches it through the protected `service` getter; a service mounted later never adopts the data. The constructor itself cannot fail.

A `SessionDataService` instance expires when its plugin unloads or restarts in place with `fiber.restart()`. `SessionDataService.create` and the persisted provider's `open` call the protected `assertLive(id)` before any storage access and refuse with `HarnessError` code `SESSION_DATA_SERVICE_UNAVAILABLE`, which previously named only the rejected `fork` of array data, once the instance expired; `createData(header, options)` then constructs the data bound to the service itself. `fork` on service-backed data enters through the bound service's `create` and binds the child to that same instance, so after a provider reload or restart the fork of an old Session's data is refused and nothing is stored, as it would be if the Session's persistence had failed; open the Session again through the current service to fork it. A replacement service never adopts existing data, and no service hands its data over to another.

`ReadonlyPersistedSessionData` in `@deepseek-ai/dsh-session-data-persisted` likewise takes `(log, service, options?)` and no longer has a protected `ctx` field. Plugins and tests that construct array data directly, extend either class, or provide a `sessionData` service are affected; `MemorySessionDataService` from `@deepseek-ai/dsh-agent-loop-testkit` binds its data to itself, so a test that mocks its `create` calls the original on the mounted instance.

## Migration

1. Pass the `sessionData` service the data binds as the second argument of every direct `ArraySessionData` and `ReadonlyArraySessionData` construction, for example the Memory provider mounted on a test context:

   ```ts
   import { Context } from '@deepseek-ai/cordis'
   import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
   import { checkSessionLog } from '@deepseek-ai/dsh-session'
   import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
   import { ArraySessionData } from '@deepseek-ai/dsh-session-data'

   declare const header: SessionHeader
   declare const events: SessionEvent[]

   const testContext = new Context()
   new MemorySessionDataService(testContext)
   const data = new ArraySessionData(checkSessionLog(header.id, header, events, undefined, 'snapshot'), testContext.sessionData)
   ```

2. In subclasses of `ReadonlyArraySessionData` or `ReadonlyPersistedSessionData`, forward the service to `super(log, service)` and replace a `ctx` field with the inherited `service` getter; in a `sessionData` provider, construct data with `this` after storage succeeds, and call `assertLive(id)` first in an `open` override.
3. Where code forked data across a provider reload, open the stored Session through the current `ctx.sessionData` and fork the opened data instead.
4. Confirm with `pnpm run typecheck` and the tests of the changed packages: no constructor call passes a single argument, and a fork after a provider reload is refused with `SESSION_DATA_SERVICE_UNAVAILABLE` before storage.
