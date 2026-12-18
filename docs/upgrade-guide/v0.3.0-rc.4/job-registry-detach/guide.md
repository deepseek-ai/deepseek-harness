---
kind: upgrade-guide
description: "External @deepseek-ai/dsh-jobs consumers must implement JobRegistry.detach() and handle the 'detached' JobEvent variant."
---

# Implement `JobRegistry.detach()` and handle `'detached'` events

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-jobs` adds the abstract method `detach(id: JobId, caller?: SessionId): void` to `JobRegistry` and adds the `'detached'` event variant to the `JobEvent` union. Foreground shell calls now register with `attached: true` and stay hidden from `job.list` and `job_list` until `detach()` moves them into the visible background roster. External plugins that subclass `JobRegistry` or perform exhaustive `switch` checks on `JobEvent['type']` fail TypeScript compilation until updated.

## Migration

1. In every custom subclass or test stub extending `JobRegistry`, implement `detach(id: JobId, caller?: SessionId): void`. Enforce the same owner-fencing rules as `get()`, clear `attached` idempotently when the job is attached, and emit `{ type: 'detached', job }` with the updated `JobView`.
2. In every exhaustive `switch` over `event.type` for `JobEvent`, add a `case 'detached':` branch (typically treating it as a lifecycle refresh, or leaving it a no-op when only reading output or settlement).
3. Run your package's TypeScript typecheck and confirm all `JobRegistry` subclasses and `JobEvent` consumers compile cleanly.
