---
kind: upgrade-guide
description: "Plugins that write fiber.inject must use fiber.setInject() to replace service dependencies."
---

# Use `fiber.setInject()` to replace dependencies

English | [中文](guide.zh.md)

## Change

In `@deepseek-ai/cordis`, `fiber.inject` is now a getter. Assigning to it throws a `TypeError` in strict mode. After the initial `internal/plugin` notification, editing the returned map in place no longer updates service subscriptions. A plugin can remain pending even after its new dependency becomes available. Reading `fiber.inject` and declaring static dependencies need no changes.

## Migration

1. Replace `fiber.inject = next` with `fiber.setInject(next)`. Pass the complete declaration. For example, replace `fiber.inject.foo = null` with `fiber.setInject({ ...fiber.inject, foo: null })`. To remove a service, omit its key from the replacement map.
2. Call `await fiber.settle()` outside the component's own startup or teardown to inspect the result. Check that a missing service appears in the pending snapshot's `inject` list, then provide it and verify that the fiber becomes active.
