---
kind: upgrade-guide
description: "A Session reaches only the execution hosts added for it, and the `allowHostSwitch` setting of the exec-host-policy plugin is removed."
---

# A Session uses only the execution hosts added for it

English | [中文](guide.zh.md)

## Change

Before, every registered execution host was available to every Session: the `parameter` and `prefix` styles accepted any registered host, and the `switch` style offered `list_host` and `change_host` when the plugin's `allowHostSwitch` setting was true.

Each Session now has a list of allowed machines, which holds the local machine alone until a plugin changes it. In every style the model can name only the listed machines, and a tool call whose machine is outside the list fails with `HOST_NOT_ALLOWED`. The model can change hosts when the list holds more than one machine, and only then: the `switch` style offers `list_host` and `change_host` to that Session, and model context names the host of paths. A Session whose list lacks the local machine cannot move its local directory: `ctx.workingDirectory.set()` and entering a worktree fail with `HOST_NOT_ALLOWED`. The `allowHostSwitch` setting and the service's `allowHostSwitch` field are removed. A profile that still sets the key loads, and the key has no effect.

Affected: profiles that register execution hosts and rely on the model reaching them, plugins that read `allowHostSwitch`, and Sessions that selected an execution host before the upgrade. Such a Session has no list, so its tool calls on that host fail with `HOST_NOT_ALLOWED`.

## Migration

1. Remove `allowHostSwitch` from the `exec-host-policy` row of `cordis.yml`, `cordis.patch.yml`, and overlays.
2. Add the hosts each Session may use. The [Execution Host bundle](../../../../packages/experimental/client-ui-exec-host/README.md) adds the host a person chooses. A profile without it needs a Host plugin that calls the [exec-host-policy service](../../../../packages/experimental/exec-host-policy/README.md) when a Session starts:

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type {} from '@deepseek-ai/dsh-agent'
   import type {} from '@deepseek-ai/dsh-exec-host-policy'

   export const inject = ['execHostPolicy']

   export function apply(ctx: Context): void {
     ctx.on('agent/created', ({ agent, source }) => {
       const { parentSession, isSeeded } = agent.session.header
       if (source === 'resume' || parentSession !== undefined || isSeeded) return undefined
       ctx.execHostPolicy.setAllowedHosts(agent.session, [
         { kind: 'local' },
         { kind: 'exec-host', id: 'build', cwd: '/srv/build' },
       ])
       return undefined
     })
   }
   ```

   A resumed Session, a fork, and a child Session keep the list their logs record.
3. In plugins, replace a read of `allowHostSwitch` with `ctx.execHostPolicy.canSwitchHosts(session)`.
4. Continue work from a Session that selected an execution host before the upgrade in a new Session.
5. Start a Session whose list holds two machines and confirm that the model's tools include `change_host` in the `switch` style, that it reaches both machines, and that it rejects the name of an unlisted host.
