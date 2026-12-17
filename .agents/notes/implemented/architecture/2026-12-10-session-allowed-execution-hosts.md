# Agent Note: A Session's allowed execution hosts

Status: implemented

English | [中文](2026-12-10-session-allowed-execution-hosts.zh.md)

## Problem

Every registered execution host is reachable from every Session. The SSH configuration provider registers one host for each alias in the user's SSH configuration, so a Session whose user chose one machine can still be moved to any other alias. A person has no way to state which machines a Session may use, and a child Agent starts on the local machine even when its parent runs on another host.

## Decision

A Session carries the list of machines its tool calls may run on, and [exec-host-policy](../../../../packages/experimental/exec-host-policy/README.md) owns it.

- **An entry is a machine.** `{ kind: 'local' }` is the machine dsh runs on; `{ kind: 'exec-host', id, cwd }` is an execution host, named by its registry handle, with the directory relative paths resolve against. The local machine is an entry like any other, so a Session placed on another host does not keep it. A log without a list means the local machine alone.
- **The list is a plugin record.** `plugin:exec-host-policy/allowed-hosts` carries the complete list, and the last record of a log that the reader accepts decides: a record whose payload fails validation is skipped, as in the other plugin-record folds, so the list before it remains the Session's list. The `execHostPolicy` projection folds it, so resume and fork read it back without runtime state.
- **A Host plugin writes it for a person.** `ctx.execHostPolicy.setAllowedHosts(session, hosts)` records the list and nothing else. It contacts no host and checks neither that a host is registered nor that a directory exists; it refuses only an empty list, a machine listed twice, and an execution host with an empty `id`. No model tool writes the list.
- **A caller that accepts a path from outside the process checks it first.** The Remote that creates the workspace of a folder on a host receives the host and the directory from a browser, so it checks that directory on the host before it stores them. A new Session of that workspace gets its list from the stored values without contacting the host.
- **The current host stays where it was.** `workspace-root/change` records which machine calls run on now, and recording a list does not change it. `ctx.execHostPolicy.setCurrentHost(agent, host)` selects one of the listed machines for a Host plugin, also without contacting a host; it records the selection through `ctx.workingDirectory.setHost()` and returns a promise. The list records what a person allowed; the model's `change_host` changes only the current host.
- **Calls run only on listed machines.** The check sits where a call resolves its host, before approval and policy: the switch style refuses a selected machine the list lacks, the parameter style resolves host names among the list and refuses an omitted argument when the list lacks the local machine, and the prefix style offers copies for the listed hosts and refuses the unprefixed names in the same case. `change_host` and `list_host` name only listed machines. A call on a machine the list lacks fails with `HOST_NOT_ALLOWED`, and a host name outside the list is an unknown host. A program entry is resolved like any other bound entry, so `run_code` starts a program for any Session whose list holds the machine it targets, and the runtime that runs the program's code remains on this machine; the list limits the tool calls a program makes, not its own code.
- **The length of the list decides whether the model can switch.** No configuration flag does. The switch style offers `list_host`, `change_host`, and the selected-host context to an Agent whose Session may use more than one machine, and `canSwitchHosts(session)` answers whether the Session's list holds more than one machine. It reads the length of the list alone, not the machine the calls run on: with one listed machine and a selection outside the list, the model has neither tool, and only a Host operation, such as `setCurrentHost`, or a new Session changes the selection. The plugins that build model context read the same answer, so a list of several machines that lacks the local one still lets them name this machine's directory and files.
- **A Session that may not use the local machine keeps its local directory.** A local directory move that names no host selects the local machine, so the plugin refuses it. The worktree plugin refuses to create or enter a worktree, before it allocates anything, while the Session's calls run on an execution host. The access request carries the execution host the access would select, `null` for the local machine, so a move that names a listed execution host passes and keeps the Session's calls there. Both the request and the recorded directory are resolved through `ctx.fs`, so a spelling that names the current directory moves nothing. The working-directory service restores a directory that disappeared in one `workspace-root/change` that keeps the selected execution host, and queues no notice while the Session's calls run on a host.
- **A local child copies its parent.** The subagent runtime captures the parent's list and current host when a delegation starts; `setAllowedHosts` records the list on the child, and the child's starting directory change names the current host. A child that starts on its parent's execution host starts in its parent's directory: a `cwd` that names another local directory fails the start.
- **The registry does not admit.** Registering a host states how to reach a machine, not who may use it, so the execution-host registry carries no admission state. Its error for an unregistered handle does not list the registered hosts.

## Deferred

The list limits tool calls, not Host plugins. A Host plugin reaches every registered host through `ctx.execHosts`, and the plugins that read project instructions and skills follow the host a Session's log selects without consulting the list. Its length does decide model context: the plugins that build it read `canSwitchHosts` to choose whether a selected execution host is the Agent's only machine. No shipped surface records more than one machine for a Session.

A Session whose tool calls run on an execution host does not support [creation recommendations](../../../../packages/extensions/creation-recommendations/README.md). Their Creator works in a source directory on this machine, and a child that starts on its parent's execution host starts only in its parent's directory, so the Creator's start fails there.

## Alternatives considered

**Admission by scope in the execution-host registry.** Providers would admit their hosts to the Agents of their mounting scope, as an MCP client row does for its tools. The SSH configuration provider is mounted for the whole Host, so every alias would be admitted to every Agent. Once providers admit nothing, exec-host-policy is the only reader and writer of the admission, so the state belongs there.

**A caller on every registry operation.** The registry would check each run, copy, and capability read. It catches a consumer that forgets a check, at the cost of changing every consumer and the skill provider contract. Host plugins are trusted code, and the model reaches a host only through tool calls whose target exec-host-policy resolves.

**The hosts a Session has selected, read from its log.** It needs no record. A person who replaces one host with another would keep the first, and `change_host` also changes the selection, so the selection cannot stand for what a person allowed.

**A configuration flag that lets the model switch hosts.** `allowHostSwitch` applied to every Session of a composition. A Session with one machine has nothing to switch to, and a Session with several needs the tools, so the list already states what the flag did.

**A configured list on the plugin.** No shipped composition would set it, and a Host plugin can call `setAllowedHosts` for a composition without a person.

**Validating each directory inside `setAllowedHosts`.** The call would run one directory check on every execution host a list names, so recording a list would contact each of them and fail while one is unreachable. A child Session copies its parent's list at a point where no host may be contacted, which would need a second writer that skips the checks. Only a caller that receives a path from outside the process has something to check, and it knows which host to ask.

**Falling back to the local machine when the last record cannot be read.** A Session placed on one execution host does not hold the local machine, so the fallback would allow a machine its person did not choose and refuse the one they chose. Allowing no machine instead adds a third state of the list that every reader handles, for a record that only this package writes.

**A child on its parent's host in another local directory.** `cwd` names a directory on this machine, and the calls of such a child run on the host, so none of them would use the directory its caller asked for. Failing the start reports that to the caller.

**A child on the local machine when its `cwd` names another local directory.** The Creator of creation recommendations needs such a child. A workspace of a folder on a host makes that host the only machine its Sessions may use, so a child that runs its calls on the local machine would use a machine the person did not allow.

**Copying to a child from an Agent creation listener in exec-host-policy.** The subagent runtime already captures delegated policy synchronously when a delegation starts and orders its setup steps, so it records the list and names the current host in the child's directory change.

## Consequences

One durable statement per Session answers which machines it may use, and a writer of longer lists needs no change on the read side. Recording a list contacts no host, so a list can name a host that is not registered or a directory that does not exist; a call there fails when it runs. A list that drops the machine a Session's calls run on leaves the selection there, and the calls are refused until a listed machine is selected. `dsh-subagent`, a release package, names no experimental package in its published declarations: it lists the execution-host packages in `devDependencies`, imports them only for types and for `ctx.get('execHostPolicy')`, and carries the delegated values under its own structural `DelegatedHost` type. Only children that the subagent runtime starts in this process copy the list: an external subagent backend, and a Session that a schedule or a Session tool creates, start with the local machine alone.

The list is a plugin record of an experimental package, which a format migration retains on a best-effort basis, while `workspace-root/change` is a released event ([retained ignorable events](2026-08-30-retain-ignorable-external-session-events.md)). A log without its list record reads the local machine alone, can still name an execution host as the current one, and passes that list to its children.

`ctx.workingDirectory.set()` and `ctx.workingDirectory.setHost()` record a host as given; the allowed-hosts rule reads the host their access request carries. The refusal of an execution host for a Session whose directory is in a worktree belongs to the worktree plugin, as [The worktree plugin refuses an execution host for a Session in a checkout](2026-12-16-worktree-owns-execution-host-refusal.md) records.
