---
kind: upgrade-guide
description: "`ArraySessionData` and `ReadonlyArraySessionData` take the `sessionData` service they bind as a second constructor argument; `create` and `open` resolve it before storage and refuse when the context resolves none."
---

# Array Session data is constructed with the `sessionData` service it binds

English | [中文](guide.zh.md)

## Change

In `@deepseek-ai/dsh-session-data`, `new ArraySessionData(log)` and `new ReadonlyArraySessionData(log)` become `new ArraySessionData(log, service)` and `new ReadonlyArraySessionData(log, service)`. The data binds that `sessionData` service for its whole lifetime and reaches it through the protected `service` getter; a service mounted later never adopts the data. The constructor itself cannot fail.

`SessionDataService.create` and the persisted provider's `open` resolve the service from the calling context with the protected `resolveService(id)` before any storage access and refuse with `HarnessError` code `SESSION_DATA_SERVICE_UNAVAILABLE`, which previously named only the rejected `fork` of array data, when the context resolves none; `createData` receives the resolved service as a third parameter and constructs the data with it. `fork` on service-backed data enters through the bound service's `create` and binds the child to the service `create` resolves at that moment, so after a provider reload or an in-place `fiber.restart()` an old Session still forks and its child belongs to the current provider.

`ReadonlyPersistedSessionData` in `@deepseek-ai/dsh-session-data-persisted` likewise takes `(log, service, options?)` and no longer has a protected `ctx` field. Plugins and tests that construct array data directly, extend either class, or provide a `sessionData` service are affected; `MemorySessionDataService` from `@deepseek-ai/dsh-agent-loop-testkit` resolves the service from its own context, so a test that mocks its `create` calls the original on the mounted instance.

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

2. In subclasses of `ReadonlyArraySessionData` or `ReadonlyPersistedSessionData`, forward the service to `super(log, service)` and replace a `ctx` field with the inherited `service` getter; in a `sessionData` provider, accept the third `createData` parameter and construct data with it after storage succeeds.
3. Confirm with `pnpm run typecheck` and the tests of the changed packages: no constructor call passes a single argument, and a fork after a provider reload still succeeds.
