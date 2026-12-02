---
name: dsh-design-patterns
description: Map design conditions to the patterns DeepSeek Harness already uses, with each pattern's repository form, example, and owning rules; reject a pattern that no condition calls for. Use when designing or reviewing a change that adds a second external format, provider, or source; branches on a kind or source in shared code; takes entries or UI from other packages; adds policy around an operation, durable state, phases, or a persisted format; or adds a single-implementation interface or registry.
---

# DeepSeek Harness design patterns

This skill maps conditions in a change to the design patterns this repository already uses. Each row of the [condition table](#conditions-and-patterns) names a condition, the pattern and the form it takes here, a canonical example in the source, and the document that owns the detailed rules. Follow the repository form, not a textbook form; when this skill and an owning document disagree, the owning document wins. A pattern applies only when its condition holds in the current code; otherwise write direct code.

## Table of Contents

- [Use the table](#use-the-table)
- [Write direct code when no condition holds](#write-direct-code-when-no-condition-holds)
- [Conditions and patterns](#conditions-and-patterns)
- [Adapter: one converter per external format](#adapter-one-converter-per-external-format)
- [Capability seam or constant table](#capability-seam-or-constant-table)
- [Registry with disposers](#registry-with-disposers)
- [Typed event or waterfall](#typed-event-or-waterfall)
- [Explicit state machine](#explicit-state-machine)
- [Structures the repository rejects](#structures-the-repository-rejects)

## Use the table

1. Before you design a change, read the condition column and list every row whose condition the change meets in the current code. When no row matches, this skill adds nothing to the design.
2. For each listed row, open the example and the owning rules. When the row links a section of this skill, read that section too.
3. Check the design against [Write direct code when no condition holds](#write-direct-code-when-no-condition-holds).
4. When you review a change, flag both directions: code that meets a condition but builds a different structure, and a pattern that no condition calls for. Cite the row and its example. Accept a deviation that the change explains.

## Write direct code when no condition holds

A pattern adds an interface, a registration, an event, or a package. That cost is justified only by a condition that holds now; [packages/AGENTS.md](../../../packages/AGENTS.md) requires a current owner and need for each abstraction. Write direct code in these cases:

- The condition is expected but not present: one source, one implementation, or one Consumer. Introduce the pattern in the change that adds the second one.
- A conditional, a function, or a constant table inside one module covers the variation.
- The pattern would add an interface, a registry, or a package with exactly one implementation and one caller.
- A new public service method would have one internal caller. Pass a private capability closure to that caller instead ([packages/AGENTS.md](../../../packages/AGENTS.md)).

Do not rename existing code after a pattern, or restructure code that a change does not otherwise touch, only to match this skill.

## Conditions and patterns

| Condition in the change | Pattern and repository form | Example and owning rules |
|---|---|---|
| Two or more external formats, tools, providers, or protocols supply or receive data for one internal behavior | Adapter: one converter per source into one internal type ([section](#adapter-one-converter-per-external-format)) | `LlmAdapter` in [dsh-llm](../../../packages/llm/llm/src/index.ts); [LLM adapter cookbook](../../../docs/cookbook/adding-an-llm-adapter.md) |
| Implementations of one capability live in separate packages, and Consumers work with whichever one the configuration loads or a call selects | Capability seam: Service Definition, Service Provider, Consumer ([section](#capability-seam-or-constant-table)) | `ShellExecutor` in [dsh-shell](../../../packages/shell/shell/src/index.ts); [glossary](../../../docs/glossary.md#capability-seam) |
| Packages contribute independently identified entries, such as tools, commands, providers, or presets | Registry whose `register()` returns a disposer ([section](#registry-with-disposers)) | `ctx.tools.register()` in [dsh-tools](../../../packages/core/tools/src/index.ts); [B.2](../../../docs/core-guidelines/backend.md#b2) |
| A producer notifies consumers that it does not know | Typed event declared by declaration merging, with an `@mode` tag ([section](#typed-event-or-waterfall)) | [tools events](../../../packages/core/tools/src/events.ts); [dispatch modes](../../../docs/cordis-primer.md#dispatch-modes) |
| A policy allows, denies, wraps, or rewrites one operation | Waterfall event: a listener chain around the operation; a `bail` event when the first decision wins ([section](#typed-event-or-waterfall)) | [dsh-tool-call-timeout-policy](../../../packages/guard/timeout-policy/src/index.ts); [waterfall semantics](../../../docs/cordis-primer.md#cordis-waterfall-semantics) |
| A fact belongs to one Session's history, which fork, resume, and transcripts read, or reaches a model request | Event sourcing: append a Session event and derive state from the log | [Session log](../../../docs/architecture.md#session-log) |
| State is derived from Session events, on the Host or for a client view | Session projection: a registered fold over committed events | [dsh-session-projection](../dsh-session-projection/SKILL.md) |
| A Session format change that existing discriminators cannot make safe to read | Chain of adjacent migrations, one package per `vN -> vN+1` step | [chain.ts](../../../packages/session/session-format/src/chain.ts); [version and status](../../../docs/session-format-status.md); [cookbook](../../../docs/cookbook/adding-a-session-format-version.md) |
| Packages other than the owner add variants to a union | A `…Map` interface that packages extend by declaration merging, a union derived from it, and consumers that handle an unknown variant with a documented default | [`…Map → derived-union` pattern](../../../docs/subsystems/core.md#the-map--derived-union-pattern) |
| An object or operation passes through phases, and some operations are valid only in some phases | Explicit state machine ([section](#explicit-state-machine)) | `Phase` in [agent.ts](../../../packages/core/agent-loop/src/agent.ts) |
| One agent needs different tools, prompt sections, or variables | Scoped registration through `agent.ctx`; a scoped entry shadows the global entry with the same name | [agent scope](../../../docs/glossary.md#agent-scope); [scoped registration](../../../docs/subsystems/scope.md) |
| The browser calls a Host capability | `@Remote` or `@RemoteScope` methods on the owning business service, called through the generated client | [API Gateway](../../../docs/api-gateway.md#programming-model); [Remote rules](../../../docs/defensive-patterns/remote-and-api.md) |
| UI that one package renders takes entries from other packages | The owner declares a slot with a cardinality (`single`, `list`, `keyed`, `chain`, or `hoc`); each contributing package calls `ctx.slots.register()` inside `ctx.slots.inject(key, …)`, which runs it for each lifetime of the slot declaration | [slots](../../../docs/subsystems/slots.md#cardinality-and-scope); [client rules](../../../docs/defensive-patterns/client-components.md) |
| A Session event family needs a Chat row | `ConversationNodeDefinition` plus a keyed renderer | [conversation assembly](../../../docs/subsystems/conversation.md#definition-and-typed-chat-payload) |
| A tool result needs a UI | Pure Host presenter and a Web card derived from raw events and result metadata | [tool UI](../../../docs/cookbook/adding-a-tool.md#how-your-tool-renders-in-a-ui) |
| Client components share state | Store created with `defineStore` and delivered to components through injection | [dsh-client-store](../../../packages/client/store/src/client/index.ts); [store rules](../../../docs/defensive-patterns/client-components.md#store-usage-is-narrow-and-explicit) |

The [root conventions](../../../AGENTS.md#conventions) apply to every change and are not rows here: switch on discriminant tags and end a closed union in `assertNever`, resolve defaults with `resolve(request): Spec`, make deployment-varying values validated `Config` fields, brand opaque identifiers that cross a boundary, and give expected failures a `HarnessError` ([dsh-error-handling](../dsh-error-handling/SKILL.md)).

## Adapter: one converter per external format

Use an adapter when the same internal behavior reads or writes data in several external formats. Typical sources are model provider APIs, the configuration files of other tools, chat platforms, code forges, and hook dialects.

Condition: the current change has two or more external formats that supply or receive data for one internal behavior. Code that branches on a source outside the reader of that source, such as `if (kind === 'codex')` or a `switch` on a provider name, shows that the adapter is missing.

Repository form:

- The consuming code owns one internal type. It holds what the internal behavior needs and no field that only one source has. `StreamChunk` in [dsh-llm types](../../../packages/llm/llm/src/types.ts) is the stream type that every model adapter emits.
- Each source has one module or package that does all source-specific work: locate the input, parse and validate the untrusted data, map it to the internal type, and convert source failures to coded errors. When data flows in both directions, give each direction its own function: in dsh-llm-deepseek, [serialize.ts](../../../packages/llm/llm-deepseek/src/serialize.ts) writes the provider request and [translate.ts](../../../packages/llm/llm-deepseek/src/translate.ts) converts the provider stream to `StreamChunk`.
- Data that one source needs again on a later call travels as an opaque value that its adapter owns, such as `ReplayEnvelope` in [dsh-llm types](../../../packages/llm/llm/src/types.ts).
- One lookup selects the adapter. Use a registry service when adapters live in separate packages or other plugins can add them, such as `ctx.llm.registerAdapter(routes, adapter)`. Use a constant table keyed by the source union and checked with `satisfies Record<SourceKind, Adapter>` when the set is closed inside one package.
- Downstream code, including validation, deduplication, previews, writes, and UI, receives only the internal type and treats the source key as data.
- Tests give each adapter fixtures in its own format, and test the downstream behavior once against the internal type.

Example: in their parse step, [dsh-hooks-codex](../../../packages/experimental/hooks-codex/src/config.ts) and [dsh-hooks-claude-code](../../../packages/experimental/hooks-claude-code/src/config.ts) each convert one tool's hook configuration to the `MatcherGroup` type of dsh-hook-protocol. An importer of MCP servers from the configuration files of several tools would take the same form: the adapter of each tool locates its file, parses it, applies that tool's rules, and returns shared server entries, so a new tool adds one adapter module and one table entry.

Do not:

- Define an adapter interface for a single source. Convert that source in the module that reads it, as `convertConversation` in [dsh-deepseek-chat-import](../../../packages/experimental/deepseek-chat-import/src/conversation.ts) does, and extract the interface when a second source arrives.
- Write code per source when the sources differ only in data, such as file paths or labels. Put that data in a table.

## Capability seam or constant table

Both structures select one implementation among several. Use a capability seam when the implementations live in separate packages or the configuration chooses them; use a constant table when one package owns a closed set of kinds.

- **One provider per service:** the Service Definition is an abstract class that extends the Cordis `Service`, never a TypeScript `interface`. The configuration loads one provider for `ctx.<key>`, and every Consumer works with whichever one is loaded. In [dsh-shell](../../../packages/shell/shell/src/index.ts), `ShellExecutor` is the Service Definition, dsh-bash-local and dsh-bash-sandbox are Service Providers, and dsh-tool-bash is the Consumer.
- **Several providers at once:** the Service Definition is a concrete registry service. Providers register under a key, and each call selects one by its key. Model adapters register per provider route on `ctx.llm`, and subagent providers register by name through `registerProvider()` in [dsh-subagent](../../../packages/subagent/subagent/src/index.ts).
- **Constant table:** key the table by the kind union and check it with `satisfies Record<Kind, Value>`, so that a new kind without an entry fails to compile. `RUNNER_FAILURE_RULES` in [dsh-sandbox-local](../../../packages/sandbox/sandbox-local/src/index.ts) keys failure rules by sandbox runner.

Design a Service Definition for all of its current Consumers. Keep a capability with one provider and one Consumer in one package until a second one appears ([decision](../../../.agents/notes/implemented/architecture/2026-06-13-capability-seams.md)).

## Registry with disposers

Use a registry when packages contribute entries that have their own identity and lifetime.

Conditions:

- A plugin's config lists independent entries.
- A central `switch` or map gains one case for each entry that another package owns.

Repository form:

- The owning service exposes `register(entry)`, which runs `ctx.effect()` and returns the disposer, directly or through a documented registration handle ([Registrations are effects](../../../AGENTS.md#conventions)). The registering plugin's lifetime bounds the entry.
- A duplicate identity throws at registration, so misconfiguration fails at load, unless the registry documents shadowing, as scoped tools and slot priorities do.
- A registration that adds several entries adds them in one effect, so that disposal removes them in reverse order. `ctx.tools.register()` in [dsh-tools](../../../packages/core/tools/src/index.ts) adds a tool and, when the tool has guidance, its prompt section in one effect.
- Each contribution has a test that disposes the plugin and observes the removal ([packages/AGENTS.md](../../../packages/AGENTS.md)).

## Typed event or waterfall

Use an event when the producer must not import its consumers. Declare it in the Cordis `Events` map by declaration merging, with an `@mode` tag. The dispatch mode is part of the contract ([dispatch modes](../../../docs/cordis-primer.md#dispatch-modes)):

- `emit` calls listeners without awaiting them, and `parallel` awaits all of them. Use either to notify observers that do not change the outcome of the operation. Cordis `emit` and `parallel` do not contain listener failures: a synchronous throw stops `emit`, and `parallel` rejects. A service that must not let one listener veto its notification enumerates listeners with `ctx.events.dispatch('emit', …)` and contains each failure, as `LlmRuntime` in [dsh-llm](../../../packages/llm/llm/src/index.ts) does for `llm/adapters-updated` ([callback containment](../../../docs/defensive-patterns/general.md#contain-callback-exceptions-in-the-dispatcher)).
- `waterfall` builds a listener chain around one operation. A listener receives `next` as its last argument and calls `next()` to delegate. It returns without calling `next()` only when it owns the decision ([waterfall semantics](../../../docs/cordis-primer.md#cordis-waterfall-semantics)).
- `serial` awaits listeners in order, and `bail` calls them synchronously. Both stop at the first listener that returns a value other than `undefined`, `null`, or `false`, and that value is the result. `webserver/authorize` is a `bail` event: the first admission decision wins.

Waterfall examples on the [tool pipeline](../../../docs/tool-execution-pipeline.md):

- [dsh-tool-call-timeout-policy](../../../packages/guard/timeout-policy/src/index.ts) wraps `tools/execute`: it calls `next()` under a derived deadline signal and restores the caller's signal afterwards.
- [dsh-spill-policy](../../../packages/spill/spill-policy/src/index.ts) registers on `tools/post-execute` with `prepend: true` and rewrites the result that `next()` returns.
- [dsh-hooks-claude-code](../../../packages/experimental/hooks-claude-code/src/index.ts) returns a `deny` decision from `tools/pre-execute` without calling `next()`, and otherwise delegates.

Listener order does not enforce a decision. Enforce it in the operation that makes the decision ([packages/AGENTS.md](../../../packages/AGENTS.md)). A direct service method suits a call to one known capability better than an event ([Practical rules](../../../docs/cordis-primer.md#practical-rules)).

## Explicit state machine

Use an explicit state machine when one object or operation moves through phases.

Conditions:

- Two or more flags or optional fields together describe one lifecycle.
- An operation is valid only in some phases.
- A value, such as an `AbortController`, exists only in some phases.

Repository form:

- A tagged union holds the phases, and each variant holds the data that exists only in that phase. `Phase` in [agent.ts](../../../packages/core/agent-loop/src/agent.ts) is `idle`, `maintenance`, or `running`, and only the active phases hold an `AbortController`.
- One lifecycle controller owns the operation. Keep separate readiness, cancellation, or disposal state only when it has its own owner or settlement point; otherwise fold it into that controller ([packages/AGENTS.md](../../../packages/AGENTS.md)).
- One method performs each transition. It checks the allowed source phases and throws a coded error for any other phase, as the goal service in [dsh-goal](../../../packages/goal/goal/src/index.ts) does with `GOAL_INVALID_TRANSITION`.
- Notify observers of a transition only after it commits ([packages/AGENTS.md](../../../packages/AGENTS.md)).
- A phase that belongs to a Session's history is a Session event, and a projection derives the current phase from the log.

## Structures the repository rejects

| Instead of | Use | Rule |
|---|---|---|
| A function-typed parameter in a public interface, outside the exceptions of G.2 | A `Promise`, an `AsyncIterable`, a typed event, or a service | [G.2](../../../docs/core-guidelines/general.md#g2) |
| A loop that polls Agent state | Lifecycle events | [B.1](../../../docs/core-guidelines/backend.md#b1) |
| A stored value that other state determines | A function, a method, or a projection | [G.4](../../../docs/core-guidelines/general.md#g4) |
| A module-level singleton, a global map, or a new `current` or `active` value | State that a service instance or a scope owns | [Singletons](../../../docs/defensive-patterns/general.md#a-new-activecurrent-singleton-is-refused) |
| A business branch in a runtime, manager, gateway, or API dispatcher | The business package, attached through a registration or projected data | [Ownership](../../../docs/defensive-patterns/general.md#a-business-capability-owns-itself) |
| Reading the Cordis root context from a plugin | A declared injection | [Root context](../../../docs/defensive-patterns/general.md#plugins-do-not-read-the-cordis-root-context) |
