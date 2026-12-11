---
kind: upgrade-guide
description: "The `sessionActivities` service is renamed to `sessionPanelActivities` with updated registration and item types, and client entry points drop internal panel and section component prop re-exports."
---

# Update Session panel activity registrations and client type imports

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-client-ui-session-panel/client` now drives live Session panel sections from `ctx.sessionPanelActivities`:

- `ctx.sessionActivities` (`SessionActivities.registerSource`) is replaced by `ctx.sessionPanelActivities` (`SessionPanelActivities.register`), `SessionActivitySource` by `SessionPanelActivity`, `SessionActivityStatus` by `SessionPanelActivityItemStatus`, and the old `{ id, status }` entry shape by `SessionPanelActivityItem`.
- `@deepseek-ai/dsh-client-ui-session-panel/client` removes re-exports of internal panel, toggle, island, project-row, and Environment component types (`SessionPanelProps`, `SessionPanelInjected`, `SessionPanelToggleProps`, `SessionPanelToggleInjected`, `SessionIsland`, `SessionIslandPart`, `SessionPanelDockable`, `SessionPanelVisibility`, `SessionPanelProbes`, `SessionPanelSectionEntry`, `ProjectRowProps`, `ProjectRowInjected`, `EnvironmentSectionProps`), keeping the types needed by plugins registering sections, activities, factories, or activity item slots.
- `@deepseek-ai/dsh-client-ui-jobs/client` removes `JobsSectionProps` and `JobsSectionInjected`, and `@deepseek-ai/dsh-client-ui-agent-team/client` removes `TeamBoardProps` and `TeamProgressProps`, because both plugins now render through `sessionPanelActivities` rather than custom section components.

Affected: external client plugins registering on `ctx.sessionActivities` or importing the removed types from these package entry points.

## Migration

1. Replace `ctx.inject(['sessionActivities'], ...)` and `ctx.sessionActivities.registerSource(...)` calls with `ctx.inject(['sessionPanelActivities'], ...)` and `ctx.sessionPanelActivities.register(...)`, switching type imports from `SessionActivities` / `SessionActivitySource` / `SessionActivityStatus` to `SessionPanelActivities`, `SessionPanelActivity`, `SessionPanelActivityItem`, and `SessionPanelActivityItemStatus` (see [Session activities and the Session island](../../../../packages/client/ui-session-panel/README.md#session-island)).
2. Remove imports of the dropped internal component prop and snapshot types from `@deepseek-ai/dsh-client-ui-session-panel/client`, `@deepseek-ai/dsh-client-ui-jobs/client`, and `@deepseek-ai/dsh-client-ui-agent-team/client`; plugins contributing sections or activity slots use `SessionPanelSectionOwnerProps`, `PanelFoldProps`, `PanelDetailsProps`, and the `SessionPanelActivityItem*OwnerProps` exports instead.
3. Run your TypeScript type check (`pnpm run typecheck`) to confirm no references to the renamed or removed exports remain.
