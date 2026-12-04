---
kind: upgrade-guide
description: "The `conversation.session.panel.indicator` slot is removed, so marks on the Session panel toggle no longer render."
---

# Report on the Session panel toggle without indicators

English | [中文](guide.zh.md)

## Change

In 0.2.3-alpha.3, a plugin could draw a mark, such as a dot, at the Session panel toggle's icon by registering in `conversation.session.panel.indicator`. After upgrading, the toggle declares no such slot: a contribution through `ctx.slots.inject` waits for a declaration that never comes and renders nothing, a bare `ctx.slots.register` fails at load, and the `SessionPanelIndicatorOwnerProps` type is no longer exported from `@deepseek-ai/dsh-client-ui-session-panel/client`. The forge bundle's attention dot is removed with it.

## Migration

1. Remove registrations in `conversation.session.panel.indicator` and imports of `SessionPanelIndicatorOwnerProps`.
2. To show running work on the toggle, register an activity source with `ctx.sessionActivities.registerSource` and register its 16px glyph in the keyed `conversation.session.panel.activity.icon` slot under `key: id`, as [The Session island](../../../../packages/client/ui-session-panel/README.md#session-island) describes. Return an `ObservableSnapshot` of each Session's activities with their statuses from `observe(sessionId)`; the toggle counts the ones that are `running` or `stopping`. Give the source the `id` of your `conversation.session.panel.section` registration to place it in the reader's section order.
3. Run a type check: no reference to the removed slot or type remains. With your work running and the panel hidden, the toggle shows your source's icon and title.
