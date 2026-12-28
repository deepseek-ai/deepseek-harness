---
kind: upgrade-guide
description: "The Agent teamwork switch also sets the default for new root Sessions."
---

# Team mode for new Sessions

English | [中文](guide.zh.md)

## Change

The model and reasoning menu used to change only the current Session tree. It now also saves the choice as `agent-team.defaultEnabled` for new root Sessions, including after restart.

The configuration returned by `TeamService.Config(raw)` now holds a live `defaultEnabled` reference. Both `ctx.plugin(TeamService, config)` and `new TeamService(ctx, config)` still accept raw configuration with `defaultEnabled?: boolean`.

## Migration

1. To use Team mode in just one Session, enable it there, then open **Agent teamwork** in a new root Session and turn the switch off.
2. Open another root Session and check that Team mode is off there and still on in the original Session.
3. For raw input, replace `ConstructorParameters<typeof TeamService>[1]` with `Config` from `@deepseek-ai/dsh-agent-team`.
4. For `const resolved = TeamService.Config(raw)`, let TypeScript infer the type or use `ReturnType<typeof TeamService.Config>`. Read the current boolean with `resolved.defaultEnabled.get()`.
