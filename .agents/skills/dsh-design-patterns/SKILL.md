---
name: dsh-design-patterns
description: Name the design pattern that a concrete condition in a change calls for, state what the pattern requires, and reject a pattern that no condition calls for. Use when designing or reviewing a change that adds a second external format, provider, or source; branches on a kind or source in shared code; takes entries from other packages; adds policy around an operation, durable state, phases, or a persisted format; or adds a single-implementation interface or registry.
---

# Design patterns for DeepSeek Harness changes

This skill names the design pattern that a condition in a change calls for and states what the pattern requires. The requirements and the owning rules are the standard; when this skill and an owning document disagree, the owning document wins. Repository code appears only to show how the Cordis mechanisms of this repository can express a pattern. Existing code can deviate from a pattern or from a rule, so an example is not a template.

A condition is a property of the current code, such as a second external format or one lifecycle that two flags describe; an expected future case is not a condition. The table lists the conditions that this skill states requirements for. It is not the full set of structures a change may use: a condition that the table does not list can call for another established pattern.

## Table of Contents

- [Use this skill](#use-this-skill)
- [Existing code is not the standard](#existing-code-is-not-the-standard)
- [Write direct code when no condition holds](#write-direct-code-when-no-condition-holds)
- [A condition that the table does not list](#a-condition-that-the-table-does-not-list)
- [Conditions and patterns](#conditions-and-patterns)
- [Adapter](#adapter)
- [Strategy: capability seam or constant table](#strategy-capability-seam-or-constant-table)
- [Registry](#registry)
- [Observer and chain of responsibility](#observer-and-chain-of-responsibility)
- [State machine](#state-machine)
- [Structures the rules reject](#structures-the-rules-reject)

## Use this skill

1. Before you read the table, state the condition in the change: what varies, how many variants exist now, which places a new variant must edit, and what rejects an omitted edit: the compiler, a load-time error, a gate, or nothing.
2. List the rows of [the table](#conditions-and-patterns) whose condition the change meets in the current code. A row applies only when its condition holds as written; do not fit the change to the nearest row.
3. For each listed row, apply the requirements in its section and its owning rules. Read an example only to see how the repository mechanisms express those requirements.
4. For a condition that no row lists, follow [A condition that the table does not list](#a-condition-that-the-table-does-not-list).
5. Check the design against [Write direct code when no condition holds](#write-direct-code-when-no-condition-holds).
6. When you review a change, flag both directions: code that meets a condition but does not meet the requirements of its pattern, and a pattern that no condition calls for. A structure that the table does not list is not a finding by itself; ask which cost from step 1 it removes. Accept a deviation that the change explains.

## Existing code is not the standard

- Check existing code against the requirements and the owning rules before you copy its structure. Consistency with nearby code does not justify a structure that breaks them.
- When a change adds a case to a structure that breaks a requirement, either convert that structure in the same change, or extend it as it is and name the deviation in the PR description. Do not leave both forms side by side.
- Do not rename existing code after a pattern, or restructure code that the change does not otherwise touch, only to match this skill.

## Write direct code when no condition holds

A pattern adds an interface, a registration, an event, or a package. That cost is justified only by a condition that holds now; [packages/AGENTS.md](../../../packages/AGENTS.md) requires a current owner and need for each abstraction. Write direct code in these cases:

- The condition is expected but not present: one source, one implementation, or one Consumer. Introduce the pattern in the change that adds the second one.
- A conditional, a function, or a constant table inside one module covers the variation.
- The pattern would add an interface, a registry, or a package with exactly one implementation and one caller.
- A new public service method would have one internal caller. Pass a private capability closure to that caller instead ([packages/AGENTS.md](../../../packages/AGENTS.md)).

## A condition that the table does not list

A condition can hold in the current code without a row in the table. A change that meets one may use a structure that the table does not list.

- Choose a structure that lowers the cost stated in step 1 of [Use this skill](#use-this-skill): it reduces the places that a new variant must edit, or it makes the compiler, a load-time error, or a gate reject an omitted edit.
- Any established pattern qualifies. Examples are a template method for a flow that several variants repeat with a few differing steps, and query functions that the declaring package exports for a closed union that many packages read.
- Do not apply the nearest row in its place, and do not keep repeated code only because the table has no row for it.
- State in the PR description which cost the structure removes.
- Behavior that other packages attach to still goes on a documented extension point ([Where new behavior goes](../../../docs/architecture.md#where-new-behavior-goes)).

## Conditions and patterns

| Condition in the change | Pattern | What the pattern requires | Owning rules |
|---|---|---|---|
| Two or more external formats, tools, providers, or protocols supply or receive data for one internal behavior | [Adapter](#adapter) | One converter per source into one internal type; code after the converter does not branch on the source | This skill; the [LLM adapter cookbook](../../../docs/cookbook/adding-an-llm-adapter.md) for model providers |
| Implementations of one capability live in separate packages, and Consumers work with whichever one the configuration loads or a call selects | [Strategy](#strategy-capability-seam-or-constant-table) through a capability seam | A Service Definition, Service Providers, and Consumers; Consumers know only the Service Definition | [glossary](../../../docs/glossary.md#capability-seam); [decision](../../../.agents/notes/implemented/architecture/2026-06-13-capability-seams.md) |
| Packages contribute independently identified entries, such as tools, commands, providers, presets, or slot entries | [Registry](#registry) | Each registration is a reversible effect that its plugin's lifetime bounds; a slot entry registers inside `ctx.slots.inject` ([slots](../../../docs/subsystems/slots.md#declaration-and-lifecycle)) | [B.2](../../../docs/core-guidelines/backend.md#b2); [root AGENTS.md](../../../AGENTS.md#conventions) |
| A producer notifies consumers that it does not know | [Observer](#observer-and-chain-of-responsibility) through a typed event | Observers cannot change the outcome, and one failing observer cannot stop the others | [dispatch modes](../../../docs/cordis-primer.md#dispatch-modes); [callback containment](../../../docs/defensive-patterns/general.md#contain-callback-exceptions-in-the-dispatcher) |
| A policy allows, denies, wraps, or rewrites one operation | [Chain of responsibility](#observer-and-chain-of-responsibility) through a waterfall event, or a `bail` or `serial` event when the first decision wins | Each listener delegates unless it owns the decision | [waterfall semantics](../../../docs/cordis-primer.md#cordis-waterfall-semantics) |
| A fact belongs to one Session's history, which fork, resume, and transcripts read, or reaches a model request | Event sourcing | The Session log is the authoritative record of the fact; other state derives from it | [Session log](../../../docs/architecture.md#session-log) |
| State is derived from Session events, on the Host or for a client view | Fold over events | A pure, synchronous fold over committed events, registered as a Session projection | [dsh-session-projection](../dsh-session-projection/SKILL.md) |
| A Session format change that existing discriminators cannot make safe to read | Chain of adjacent migrations | One package per adjacent version step; a committed generation is never moved, overwritten, or deleted | [version and status](../../../docs/session-format-status.md); [cookbook](../../../docs/cookbook/adding-a-session-format-version.md) |
| Packages other than the owner add variants to a union | Open extension of a union | A `…Map` interface that packages extend by declaration merging, a union derived from it, and consumers that handle an unknown variant with a documented default | [`…Map → derived-union` pattern](../../../docs/subsystems/core.md#the-map--derived-union-pattern); [root AGENTS.md](../../../AGENTS.md#conventions) |
| An object or operation passes through phases, and some operations are valid only in some phases | [State machine](#state-machine) | One tagged union of phases and one checked transition per operation | This skill; [packages/AGENTS.md](../../../packages/AGENTS.md) for the lifecycle controller |

Extension points are mechanisms rather than patterns, and their own documents say when a capability uses them: [`@Remote` methods](../../../docs/api-gateway.md#programming-model), [slots](../../../docs/subsystems/slots.md), [Chat node definitions](../../../docs/subsystems/conversation.md#definition-and-typed-chat-payload), [tool presentation](../../../docs/cookbook/adding-a-tool.md#how-your-tool-renders-in-a-ui), [client stores](../../../docs/defensive-patterns/client-components.md#store-usage-is-narrow-and-explicit), and the other rows of [Where new behavior goes](../../../docs/architecture.md#where-new-behavior-goes).

The [root conventions](../../../AGENTS.md#conventions) apply to every change and are not rows here: switch on discriminant tags and end a closed union in `assertNever`, resolve defaults with `resolve(request): Spec`, make deployment-varying values validated `Config` fields, brand opaque identifiers that cross a boundary, and give expected failures a `HarnessError` ([dsh-error-handling](../dsh-error-handling/SKILL.md)).

## Adapter

Condition: the current change has two or more external formats that supply or receive data for one internal behavior. Typical sources are model provider APIs, the configuration files of other tools, chat platforms, code forges, and hook dialects. Code that branches on a source outside the reader of that source, such as `if (source === 'vendor-a')` or a `switch` on a provider name, shows that the adapter is missing.

Requirements:

- The consuming code owns one internal type. It holds what the internal behavior needs and no field that only one source has.
- Each source has one module or package that does all source-specific work: locate the input, parse and validate the untrusted data, map it to the internal type, and convert source failures to coded errors. When data flows in both directions, each direction has its own function.
- Data that one source needs again on a later call travels as an opaque value that its adapter owns.
- One lookup selects the adapter: a registry service when adapters live in separate packages or other plugins can add them, or a constant table keyed by the source union and checked with `satisfies Record<SourceKind, Adapter>` when one package owns the closed set.
- Downstream code, including validation, deduplication, previews, writes, and UI, receives only the internal type and treats the source key as data.
- Tests give each adapter fixtures in its own format, and test the downstream behavior once against the internal type.

Example: every model adapter extends `LlmAdapter` in [dsh-llm](../../../packages/llm/llm/src/index.ts), emits the `StreamChunk` type, and registers through `ctx.llm.registerAdapter(routes, adapter)`. In dsh-llm-deepseek, [serialize.ts](../../../packages/llm/llm-deepseek/src/serialize.ts) writes the provider request and [translate.ts](../../../packages/llm/llm-deepseek/src/translate.ts) converts the provider stream; `ReplayEnvelope` in [dsh-llm types](../../../packages/llm/llm/src/types.ts) carries adapter-owned replay data. An importer of MCP servers from the configuration files of several tools meets these requirements when the adapter of each tool locates its file, parses it, applies that tool's rules, and returns shared server entries, so that a new tool adds one adapter module and one table entry.

Do not:

- Define an adapter interface for a single source. Convert that source in the module that reads it, and extract the interface when a second source arrives.
- Write code per source when the sources differ only in data, such as file paths or labels. Put that data in a table.

## Strategy: capability seam or constant table

Both structures select one implementation among several. Use a capability seam when the implementations live in separate packages or the configuration chooses them; use a constant table when one package owns a closed set of kinds.

- **One provider per service:** the Service Definition is an abstract class that extends the Cordis `Service`, never a TypeScript `interface`. The configuration loads one provider for `ctx.<key>`, and every Consumer works with whichever one is loaded. Example: in [dsh-shell](../../../packages/shell/shell/src/index.ts), `ShellExecutor` is the Service Definition, dsh-bash-local and dsh-bash-sandbox are Service Providers, and dsh-tool-bash is the Consumer.
- **Several providers at once:** the Service Definition is a concrete registry service. Providers register under a key, and each call selects one by its key. Example: subagent providers register by name through `registerProvider()` in [dsh-subagent](../../../packages/subagent/subagent/src/index.ts).
- **Constant table:** key the table by the kind union and check it with `satisfies Record<Kind, Value>`, so that a new kind without an entry fails to compile. Example: `RUNNER_FAILURE_RULES` in [dsh-sandbox-local](../../../packages/sandbox/sandbox-local/src/index.ts).

Design a Service Definition for all of its current Consumers. Keep a capability with one provider and one Consumer in one package until a second one appears.

## Registry

Conditions:

- A plugin's config lists independent entries.
- A central `switch` or map gains one case for each entry that another package owns.

Requirements:

- The owning service exposes `register(entry)`, which runs `ctx.effect()` and returns the disposer, directly or through a documented registration handle. The registering plugin's lifetime bounds the entry.
- A duplicate identity throws at registration, so misconfiguration fails at load, unless the registry documents shadowing, as scoped tools and slot priorities do.
- A registration that adds several entries adds them in one effect, so that disposal removes them in reverse order.
- Each contribution has a test that disposes the plugin and observes the removal ([packages/AGENTS.md](../../../packages/AGENTS.md)).

Example: `ctx.tools.register()` in [dsh-tools](../../../packages/core/tools/src/index.ts) adds a tool and, when the tool has guidance, its prompt section in one effect.

## Observer and chain of responsibility

Use an event when the producer must not import its consumers. Declare it in the Cordis `Events` map by declaration merging, with an `@mode` tag; the dispatch mode is part of the contract.

- **Observer:** `emit` calls listeners without awaiting them, and `parallel` awaits all of them. Cordis `emit` and `parallel` do not contain listener failures: a synchronous throw stops `emit`, and `parallel` rejects. A producer of a notification therefore enumerates listeners with `ctx.events.dispatch('emit', …)` and contains each failure ([callback containment](../../../docs/defensive-patterns/general.md#contain-callback-exceptions-in-the-dispatcher)). Example: `LlmRuntime` in [dsh-llm](../../../packages/llm/llm/src/index.ts) for `llm/adapters-updated`.
- **Chain of responsibility:** `waterfall` builds a listener chain around one operation. A listener receives `next` as its last argument and calls `next()` to delegate; it returns without calling `next()` only when it owns the decision. `serial` awaits listeners in order and `bail` calls them synchronously; both stop at the first listener that returns a value other than `undefined`, `null`, or `false`, and that value is the result.

Waterfall examples on the [tool pipeline](../../../docs/tool-execution-pipeline.md):

- [dsh-tool-call-timeout-policy](../../../packages/guard/timeout-policy/src/index.ts) wraps `tools/execute`: it calls `next()` under a derived deadline signal and restores the caller's signal afterwards.
- [dsh-spill-policy](../../../packages/spill/spill-policy/src/index.ts) registers on `tools/post-execute` with `prepend: true` and rewrites the result that `next()` returns.
- [dsh-hooks-claude-code](../../../packages/experimental/hooks-claude-code/src/index.ts) returns a `deny` decision from `tools/pre-execute` without calling `next()`, and otherwise delegates.

Listener order does not enforce a decision. Enforce it in the operation that makes the decision ([packages/AGENTS.md](../../../packages/AGENTS.md)). A direct service method suits a call to one known capability better than an event ([Practical rules](../../../docs/cordis-primer.md#practical-rules)).

## State machine

Conditions:

- Two or more flags or optional fields together describe one lifecycle.
- An operation is valid only in some phases.
- A value, such as an `AbortController`, exists only in some phases.

Requirements:

- A tagged union holds the phases, and each variant holds the data that exists only in that phase.
- One lifecycle controller owns the operation. Keep separate readiness, cancellation, or disposal state only when it has its own owner or settlement point; otherwise fold it into that controller ([packages/AGENTS.md](../../../packages/AGENTS.md)).
- One method performs each transition. It checks the allowed source phases, and in any other phase it throws a coded error or, for an operation that is safe to repeat such as cancel or dispose, does nothing as documented.
- Observers are notified of a transition only after it commits ([packages/AGENTS.md](../../../packages/AGENTS.md)).
- A phase that belongs to a Session's history is a Session event, and a projection derives the current phase from the log.

Example: `Phase` in [agent.ts](../../../packages/core/agent-loop/src/agent.ts) is `idle`, `maintenance`, or `running`, and only the active phases hold an `AbortController`. The goal service in [dsh-goal](../../../packages/goal/goal/src/index.ts) checks allowed source phases and throws `GOAL_INVALID_TRANSITION`.

## Structures the rules reject

| Instead of | Use | Rule |
|---|---|---|
| A function-typed parameter in a public interface, outside the exceptions of G.2 | A `Promise`, an `AsyncIterable`, a typed event, or a service | [G.2](../../../docs/core-guidelines/general.md#g2) |
| A loop that polls Agent state | Lifecycle events | [B.1](../../../docs/core-guidelines/backend.md#b1) |
| A stored value that other state determines | A function, a method, or a projection | [G.4](../../../docs/core-guidelines/general.md#g4) |
| A module-level singleton, a global map, or a new `current` or `active` value | State that a service instance or a scope owns | [Singletons](../../../docs/defensive-patterns/general.md#a-new-activecurrent-singleton-is-refused) |
| A business branch in a runtime, manager, gateway, or API dispatcher | The business package, attached through a registration or projected data | [Ownership](../../../docs/defensive-patterns/general.md#a-business-capability-owns-itself) |
| Reading the Cordis root context from a plugin | A declared injection | [Root context](../../../docs/defensive-patterns/general.md#plugins-do-not-read-the-cordis-root-context) |
