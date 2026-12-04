---
kind: upgrade-guide
description: "Creating a Session with an explicitly empty seed and no fork lineage no longer appends `session/end-seed`; it creates the same fresh Session as omitting the seed."
---

# An empty seed creates a fresh Session

English | [中文](guide.zh.md)

## Change

Previously, creating a Session with an explicitly empty `seed` (`[]`) and no fork lineage (`meta.isSeeded` false or omitted) appended an ordinary `session/end-seed {}` marker at seq 0, while a creation without a seed appended nothing. Both now leave the log empty. The calls are `ctx.sessionData.create(buildSessionHeader(id), { seed: [] })` with `Session.fromData(data, { mode: 'create' })` or `ctx.sessions.prepareFromData(data, { mode: 'create' })`, and `ctx.agents.create({ sessionId, seed: [] })`.

Affected: plugins and applications embedding DSH that pass an empty seed to these calls in process. They observe two differences:

- The log has no `session/end-seed` at seq 0, so each later event's `seq` is one lower.
- `@deepseek-ai/dsh-permission-presets` treats the Session as new: Agent creation records the configured `defaultPreset` with its sandbox mode and approval policy, instead of keeping the composition defaults.

A creation with a non-empty seed and a restore (`ctx.agents.resume()`, `Session.fromData(data, { mode: 'restore' })`, `ctx.sessions.prepareFromData(data, { mode: 'restore' })`, or `mode: 'restore'` over opened Session data) still append the marker unless the log already ends in one; a restore also appends it to an empty stored log. A fork child (`meta.isSeeded: true`) still requires a seed, which may be empty, and still receives its `{ inherited: true }` marker. Stored Session logs and the Session format are unchanged.

## Migration

1. To create a fresh Session, omit `seed`; an empty array now has the same result.
2. When the Session must count as existing history, restore the stored Session with `ctx.agents.resume({ resumeSessionId })`, or open its data with `ctx.sessionData.open(id, { mode: 'write' })` and construct the Session with `ctx.sessions.prepareFromData(data, { mode: 'restore' })` ([Session data service](../session-data-package/guide.md)). Otherwise pass its non-empty history as `seed`.
3. Update code and tests that expect `session/end-seed` at seq 0, or sequence numbers counted after it, in a Session created from an empty seed.
4. Confirm that Session data created with `ctx.sessionData.create(buildSessionHeader(id), { seed: [] })` and the Session from `Session.fromData(data, { mode: 'create' })` contain no event, and, where `@deepseek-ai/dsh-permission-presets` is mounted, that an Agent created with `seed: []` records the configured `defaultPreset`.
