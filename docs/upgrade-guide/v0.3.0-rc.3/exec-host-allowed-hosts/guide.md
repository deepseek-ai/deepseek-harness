---
kind: upgrade-guide
description: "A Session reaches only the execution hosts added for it, and the `allowHostSwitch` setting of the exec-host-policy plugin is removed."
---

# A Session uses only the execution hosts added for it

English | [中文](guide.zh.md)

## Change

Before, every registered execution host was available to every Session; the `allowHostSwitch` setting gated `list_host` and `change_host` in the `switch` style.

Each Session now has a list of allowed machines, the local machine alone until a plugin changes it; the model can name only those. A machine outside the list is reported per style: the `switch` style refuses a selected machine with `HOST_NOT_ALLOWED`; the `parameter` style rejects such a host name as invalid arguments and refuses an omitted argument with `HOST_NOT_ALLOWED` when the list lacks the local machine; the `prefix` style offers only listed hosts' copies, so another host's prefixed name is an unknown tool. The model can change hosts only when the list holds more than one machine: the `switch` style then offers `list_host` and `change_host`, and model context names path hosts. For a Session whose list lacks the local machine, `ctx.workingDirectory.set()` to another directory fails with `HOST_NOT_ALLOWED` unless it names a listed host. While a Session's calls run on an execution host, creating or entering a worktree fails with `WORKTREE_HOST_UNSUPPORTED`. Programs run for a Session without the local machine; the list limits their tool calls.

`setCurrentHost` now requires a listed machine (`ExecHostSelectionError` otherwise). `SkillLookupOptions.hostIsOnlyMachine` defaults to `false`: pass `true` with `host` to `ctx.skills.list`, `snapshot`, or `get` for the old single-machine reading; omitting it reads this machine's skill roots too.

The `allowHostSwitch` setting and the service's `allowHostSwitch` field are removed; a profile that still sets the key loads, with no effect.

Affected: profiles that register execution hosts and rely on the model reaching them, plugins that read `allowHostSwitch` or pass `host` to a skill lookup, and Sessions that selected an execution host before the upgrade, whose calls there fail with `HOST_NOT_ALLOWED` in the `switch` style.

## Migration

1. Remove `allowHostSwitch` from the `exec-host-policy` row of `cordis.yml`, `cordis.patch.yml`, and overlays.
2. Add the hosts each Session may use. The [Execution Host bundle](../../../../packages/experimental/client-ui-exec-host/README.md) adds a person's chosen host; otherwise a Host plugin calls the [exec-host-policy service](../../../../packages/experimental/exec-host-policy/README.md) at Session start:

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

   Resumed Sessions, forks, and child Sessions keep the list their logs record.
3. In plugins, replace a read of `allowHostSwitch` with `ctx.execHostPolicy.canSwitchHosts(session)`.
4. Continue a Session that selected an execution host before the upgrade in a new Session.
5. Confirm that `change_host` of a Session with two listed machines reaches both and refuses an unlisted host.
