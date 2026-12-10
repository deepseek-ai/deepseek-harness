# Agent Note: A Session's allowed execution hosts

Status: implemented

English | [中文](2026-12-10-session-allowed-execution-hosts.zh.md)

## Problem

Every registered execution host is reachable from every Session. The SSH configuration provider registers one host for each alias in the user's SSH configuration, so a Session whose user chose one machine can still be moved to any other alias. A person has no way to state which machines a Session may use, and a child Agent starts on the local machine even when its parent runs on another host.

## Decision

A Session carries the list of machines its tool calls may run on, and [tool-exec-host](../../../../packages/experimental/tool-exec-host/README.md) owns it.

- **An entry is a machine.** `{ kind: 'local' }` is the machine dsh runs on; `{ kind: 'exec-host', id, cwd }` is a registered execution host with the directory relative paths resolve against. The local machine is an entry like any other, so a Session placed on another host does not keep it. A log without a list means the local machine alone.
- **The list is a plugin record.** `plugin:tool-exec-host/allowed-hosts` carries the complete list, and the last record of a log decides. The `toolExecHost` projection folds it, so resume and fork read it back without runtime state.
- **A Host plugin writes it for a person.** `ctx.toolExecHosts.setAllowedHosts(session, hosts)` replaces the list after each execution host confirmed its directory, and runs the Session's following calls on the first entry. No model tool writes the list.
- **The current host stays where it was.** `workspace-root/change` records which machine calls run on now. The list records what a person allowed; the model's `change_host` changes only the former.
- **A local child copies its parent.** The subagent runtime captures the parent's list and current host when a delegation starts and records both on the child after the child's local directory is set, because a local directory move selects the local host.
- **The registry and its providers are unchanged.** Registering a host states how to reach a machine, not who may use it.

## Deferred

The list does not limit where calls run. `change_host`, the `parameter` style, and the `prefix` style accept every registered execution host, and a local directory move selects the local machine whether or not the list holds it.

## Alternatives considered

**Admission by scope in the execution-host registry.** Providers would admit their hosts to the Agents of their mounting scope, as an MCP client row does for its tools. The SSH configuration provider is mounted for the whole Host, so every alias would be admitted to every Agent. Once providers admit nothing, tool-exec-host is the only reader and writer of the admission, so the state belongs there.

**A caller on every registry operation.** The registry would check each run, copy, and capability read. It catches a consumer that forgets a check, at the cost of changing every consumer and the skill provider contract. Host plugins are trusted code, and the model reaches a host only through tool calls whose target tool-exec-host resolves.

**The hosts a Session has selected, read from its log.** It needs no record. A person who replaces one host with another would keep the first, and `change_host` also changes the selection, so the selection cannot stand for what a person allowed.

**A configured list on the plugin.** No shipped composition would set it, and a Host plugin can call `setAllowedHosts` for a composition without a person.

**Copying to a child from an Agent creation listener in tool-exec-host.** The subagent runtime already captures delegated policy synchronously when a delegation starts and orders its setup steps, so it calls the service at the one point after the child's directory move.

## Consequences

One durable statement per Session answers which machines it may use, and a writer of longer lists needs no change on the read side. Recording a list contacts every execution host it names. `dsh-subagent`, a release package, reads the types of an experimental package; the execution-host packages are exempt from the experimental dependency rule. Only children that the subagent runtime starts in this process copy the list: an external subagent backend, and a Session that a schedule or a Session tool creates, start with the local machine alone.
