# Agent Note: A Session's allowed execution hosts

Status: implemented

English | [中文](2026-12-10-session-allowed-execution-hosts.zh.md)

## Problem

Every registered execution host is reachable from every Session. The SSH configuration provider registers one host for each alias in the user's SSH configuration, so a Session whose user chose one machine can still be moved to any other alias. A person has no way to state which machines a Session may use, and a child Agent starts on the local machine even when its parent runs on another host.

## Decision

A Session carries the list of machines its tool calls may run on, and [exec-host-policy](../../../../packages/experimental/exec-host-policy/README.md) owns it.

- **An entry is a machine.** `{ kind: 'local' }` is the machine dsh runs on; `{ kind: 'exec-host', id, cwd }` is an execution host, named by its registry handle, with the directory relative paths resolve against. The local machine is an entry like any other, so a Session placed on another host does not keep it. A log without a list means the local machine alone.
- **The list is a plugin record.** `plugin:exec-host-policy/allowed-hosts` carries the complete list, and the last record of a log decides. The `execHostPolicy` projection folds it, so resume and fork read it back without runtime state.
- **A Host plugin writes it for a person.** `ctx.execHostPolicy.setAllowedHosts(session, hosts)` records the list and nothing else. It contacts no host and checks neither that a host is registered nor that a directory exists; it refuses only an empty list and a machine listed twice. No model tool writes the list.
- **A caller that accepts a path from outside the process checks it first.** The Remote of the New Session option receives a host and a directory from a browser, so it reads that directory on the host before it records the list.
- **The current host stays where it was.** `workspace-root/change` records which machine calls run on now, and recording a list does not change it. `ctx.execHostPolicy.setCurrentHost(session, host)` selects a machine for a Host plugin, also without contacting a host. The list records what a person allowed; the model's `change_host` changes only the current host.
- **A local child copies its parent.** The subagent runtime captures the parent's list and current host when a delegation starts and records both on the child through the two setters after the child's local directory is set, because a local directory move selects the local host.
- **The registry and its providers are unchanged.** Registering a host states how to reach a machine, not who may use it.

## Deferred

The list does not limit where calls run. `setCurrentHost`, `change_host`, the `parameter` style, and the `prefix` style accept every execution host, and a local directory move selects the local machine whether or not the list holds it.

## Alternatives considered

**Admission by scope in the execution-host registry.** Providers would admit their hosts to the Agents of their mounting scope, as an MCP client row does for its tools. The SSH configuration provider is mounted for the whole Host, so every alias would be admitted to every Agent. Once providers admit nothing, exec-host-policy is the only reader and writer of the admission, so the state belongs there.

**A caller on every registry operation.** The registry would check each run, copy, and capability read. It catches a consumer that forgets a check, at the cost of changing every consumer and the skill provider contract. Host plugins are trusted code, and the model reaches a host only through tool calls whose target exec-host-policy resolves.

**The hosts a Session has selected, read from its log.** It needs no record. A person who replaces one host with another would keep the first, and `change_host` also changes the selection, so the selection cannot stand for what a person allowed.

**A configured list on the plugin.** No shipped composition would set it, and a Host plugin can call `setAllowedHosts` for a composition without a person.

**Validating each directory inside `setAllowedHosts`.** The call would run one directory check on every execution host a list names, so recording a list would contact each of them and fail while one is unreachable. A child Session copies its parent's list at a point where no host may be contacted, which would need a second writer that skips the checks. Only a caller that receives a path from outside the process has something to check, and it knows which host to ask.

**Copying to a child from an Agent creation listener in exec-host-policy.** The subagent runtime already captures delegated policy synchronously when a delegation starts and orders its setup steps, so it calls the service at the one point after the child's directory move.

## Consequences

One durable statement per Session answers which machines it may use, and a writer of longer lists needs no change on the read side. Recording a list contacts no host, so a list can name a host that is not registered or a directory that does not exist; a call there fails when it runs. `dsh-subagent`, a release package, names no experimental package in its published declarations: it lists the execution-host packages in `devDependencies`, imports them only for types and for `ctx.get('execHostPolicy')`, and carries the delegated values under its own structural `DelegatedHost` type. Only children that the subagent runtime starts in this process copy the list: an external subagent backend, and a Session that a schedule or a Session tool creates, start with the local machine alone.
