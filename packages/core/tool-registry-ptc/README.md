---
description: "Program-based tool execution, generated SDKs, and nested-call limits."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-registry-ptc

English | [中文](README.zh.md)

## Summary

Use this root registry when models should call tools through `run_code` programs, or include a named program tool whose programs call only the tools you bind. Mount a compatible PTC runtime and tool registry first. Scoped restrictions determine the generated SDK; only the program entry is directly callable. Configure the total tool-call limit per program and concurrency for parallel-safe subcalls.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Add this row to a composition with `dsh-tools` mounted. The plugin installs a PTC root in the mounting scope: its only entry, `run_code`, runs programs that call every tool the scope's Agents see, and the system prompt declares those tools as a generated SDK. Agents use the nearest root, and each scope allows one; the [tools package](../tools/README.md#compose-registries) owns root selection and unavailable roots.

```yaml
- name: '@deepseek-ai/dsh-tool-registry-ptc'
  config:
    maxSubCallsPerMinute: 1024
    maxParallelSubCalls: 10
```

Root `run_code` calls are exclusive and execute serially. `maxParallelSubCalls` limits parallel-safe nested calls within each program and defaults to `10`; it must be a positive integer, with `1` selecting serial execution. Exclusive calls form barriers.

`maxSubCallsPerMinute` defaults to `1024` and must be a positive integer. Each `run_code` gets `floor(resolved timeoutMs / 60000 × maxSubCallsPerMinute)` tool-call attempts: the default Node timeout of two minutes allows 2048. Runtime defaults and timeout caps apply before this calculation; no deadline means no finite call allowance. This is a total allowance, not a rolling window, so calls may happen in a burst. All tool bindings share the count, including queued calls, invalid arguments, and failed tools. The next attempt terminates the entire program through the runtime abort path, cancels active subcalls, and abandons queued calls before returning `CODE_RUN_FAILED`. As with a timeout, catching a binding error cannot keep the program running; retained runtime state is discarded. Completed tool effects remain, and the next program starts a fresh count.

`PtcRuntime` providers must report `language: 'typescript'`. A PTC registry rejects other languages during prompt assembly and execution, without falling back to native tools; a registry constructed with a fixed `runtime` rejects it at construction. Schema reads and execution also validate the current provider. The registry generates a TypeScript SDK and the entry's schema; the provider supplies execution.

Tool calls retain their declared JSON return values. Passing an unchanged object or array result directly to `inspect` displays the tool's final text-only output. Fields, copies, modified results, and results nested inside another value use ordinary Node formatting. Use `inspect({ ...result })` for an object's raw structure or `inspect(result.lines)` for selected fields. Scalar results use ordinary formatting; Images and mixed text/image outputs follow the image rules below.

The root plugin requires `ctx.tools`, `ctx.systemPrompt` and `ctx.ptcRuntime`. Programs that run for an Agent also need `ctx.workingDirectory`. Without the runtime, the enabled `tool-registry-ptc` entry in the base bundle [stops startup](../../boot/app-boot/README.md#startup-and-reload-failures). In a [preset](../../preset/agent-preset-registry/README.md), the row stays pending and activation fails. Retry activation after the host provides the runtime. If the runtime unloads after activation, new batches and prompt assemblies fail with `TOOL_REGISTRY_UNAVAILABLE` until it returns. The Agent cannot fall back to native calls.

Shared dispatch events and the `ptc-mode` message-source declaration live in `@deepseek-ai/dsh-tool-registry-ptc/types`; Client code imports the same declarations through `@deepseek-ai/dsh-tool-registry-ptc/client`. Both entries exclude Host service declarations. Host policy extensions use `import type` from the package entry for `PtcDispatchLog` and `tools/ptc-dispatch-log` without mounting the plugin.

To offer a named program tool beside the tools an Agent calls directly, construct `new PtcToolRegistry(ctx, { name, description?, runtime?, host?, config? })`, register the tools its programs call, and include the registry with `ctx.tools.include()`. Its only entry is the program tool named `name`. Its registrations and inclusions are the bindings its programs call: programs can call only those bindings, even when the Agent can call other tools, and the bindings never enter the including scope's tools. Nested calls retain normal approvals, guards, dispatch logs, screenshots, deferred context, and turn completion. `config` accepts the same call-allowance and concurrency settings as the plugin, validated by `PtcToolRegistry.Config`. `host` is the entry's `ToolDefinition.host`; the plugin's `run_code` declares `'bound'`, and an entry whose bindings act only on this host omits it.

When you construct `PtcToolRegistry` without a fixed `runtime`, the host must provide `ctx.ptcRuntime`. If the service is missing, schema reads throw `ToolContextUnavailableError` and direct execution returns `TOOL_CONTEXT_UNAVAILABLE`. Mount a TypeScript provider before retrying.

The caller owns a fixed `runtime` and must keep it available until the registry's context finishes disposal. For runtimes that retain state or enforce a sandbox, disposal of that context cancels active Agent programs and waits for nested calls; Agent disposal releases its retained environment. Environment initialization belongs to the supplied [runtime's registration API](../../ptc-runtime/ptc-runtime/README.md#choose-a-backend); register it before including the program tool. `description` replaces the runtime's default entry description, and the registry appends runtime syntax and execution guidance to it; the caller supplies instructions for its bindings.

[Configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-registry-ptc)

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin's `apply` calls `new PtcToolRegistry(ctx, { name: RUN_CODE_NAME, config, host: 'bound' }).mountRoot()`. `mountRoot()` selects the registry with `ctx.tools.setRoot()`, which gives it the registrations of the scope's Agents as bindings, and registers the `tools:ptc-only` and `tools:sdk` prompt sections for steps that declare the registry's entry. The prompt sections also apply to a step that declares an entry derived from the registry's entry through `origin`, such as a copy a host style offers on an execution host. `run_code` declares `host: 'bound'`, so a program runs on the host its call targets and its tool calls inherit it. `ctx.tools.execute()` runs the raw call batch, including parsing, scheduling, cancellation, and optional model-step logging, and resolves each call to the registry's entry. Each program's nested calls run through the registry's own instance of the shared invocation pipeline for policy, tool bodies, and result notifications. Disposing the registry's context, such as unloading the plugin, aborts active Agent-owned programs whose runtime supports sandboxing or retains state, and waits for their nested calls to settle. Accepted batches still settle through that registry, potentially with cancellation errors.

### PTC mode

A PTC root exposes the reserved `run_code` entry and a deterministic TypeScript SDK. Each SDK binding captures a frozen ToolSchema and passes it through the scheduler to its execution context. With a model step, the first binding query pins the bindings the step declares, so the SDK, the step's programs, and their nested calls use the same definitions; a binding replaced or added while the model responds fails as `UNKNOWN_TOOL` until the next step. Before policy, a started call records only pairing ids, name, and normalized arguments; its settle event preserves the rendered result, optional presentation metadata, and structured error. Metadata is projected from that call’s canonical value and frozen; it changes neither the program value nor model content. Description and parameters remain transient and never enter Session events or SDK output. Calls are scheduled through a per-run pool that reuses the native concurrency contract. A model-direct call naming a binding fails as `UNKNOWN_TOOL` before `tools/pre-execute`, approval, guards, and execution wrappers, and its message names the entries the Agent can call directly, such as `run_code`; the announced tools and the callable tools stay the same. Intermediate binding values are execution-local; only the outer `run_code` result has a hard size cap.

When a visible output contains a `oneOf` whose `title` is an ASCII identifier, the SDK prefixes the title with `Sdk` and declares the type in its preamble. Unions with the same title and TypeScript text share one declaration. Different definitions with the same name get numeric suffixes. The renderer factors identical fields into an intersection if each variant retains at least one field. Parameters and standalone `jsonSchemaToTs()` results stay inline.

Text inspection reuses the completed pipeline's `output.render` result after content policies. It neither executes the tool nor renders it again. Replacements made only for the dispatch log do not change the program's inspection text.

New sub-calls use `<parent>:ptc:<n>` ids. Consumers treat these ids as opaque and correlate events by exact equality; restored historical ids retain their original bytes.

TypeScript bindings for `read_image` and CUA screenshot operations return an `Image` with a readable `path`, `width`, and `height`. Other tool values are substituted all or nothing: when `{ type: 'image', attachment }` entries reference every image of the finalized result and the program can read each one, those entries become `Image`s, as admitted MCP image blocks do, and the result's text and images reach the model only through `inspect`; otherwise the value stays raw and the complete result content reaches the model as additional context. Passing it to `inspect` places its durable attachment among the captured text in the `run_code` result. Images nested in arrays and objects are displayed with their containing value. On program failure, inspected output accompanies the original diagnostic; outer result replacements remain authoritative. If an output policy removes a screenshot or read_image image, the binding rejects with ToolCallError and includes the retained text notice. Additional contexts retain their producing tool’s attribution.

The program entry of every PTC registry, `run_code` included, reports `outputTruncated: true` when captured output or diagnostic text was truncated. With the Node runtime, display-output overflow discards subsequent output while execution continues under the original timeout and cancellation rules. A normally completed program remains a successful tool result, with a truncation notice directing the model to read current state without repeating completed actions. A later failure keeps its actual error kind and truncation notice. Retained images and settled subcall records remain available.

When a nested tool changes the Session workspace root, the program stops and queued tools are abandoned. The switching tool can finish and deliver its result directly to the model. Caller cancellation, a subsequent sandbox mode change, environment reset, or registry unload can still cancel that tool. The next program starts in the new workspace after cleanup. If directory recovery changes the workspace during program preparation, the call returns `CODE_RUN_FAILED` before execution. Retrying uses the restored directory.

When the caller cancels and the runtime reports `abort`, `run_code` waits for cleanup and returns the native tool cancellation result: `AbortError` / `ABORTED`, with `Error: tool call aborted` as its content. Retained runtimes append their cancellation diagnostic, including whether variables were preserved or cleared. The Agent records the specific cancellation cause in `turn/end`, including a hook's reason. Runtime failures retain `CODE_RUN_FAILED` and their diagnostics, even if the caller also cancels. A runtime rejection keeps a `PtcRuntimeError` code and otherwise becomes `CODE_RUN_FAILED` with the rejection as `cause`. A blank `description`, an invalid `timeoutMs`, or `timeoutMs` or `sandbox_permissions` on a runtime that does not support it fails as `ToolArgsError` with `INVALID_ARGS`; a call after the registry's context is disposed fails with `CODE_RUN_UNAVAILABLE`; a widening call bound to an execution host (`exec.host`) when `ctx.approval` and `exec.agent` are present but no `execHosts` service is loaded fails with `HostUnavailableError` / `HOST_UNAVAILABLE` without asking approval (missing approval or Agent fails first with `SANDBOX_ESCALATION_UNAVAILABLE`); and a missing runtime, `workingDirectory`, or `sandboxPolicy` fails as `ToolContextUnavailableError`. Cancellation can discard retained runtime state and does not undo completed tool effects.

`run_code` accepts `timeoutMs` when the mounted runtime supports an override; its schema reports the configured default and maximum, and the runtime's usage instructions. The Node default is 120,000 ms with a 600,000 ms cap, including nested tool and approval waits. A wider `sandbox_permissions` mode requires a non-empty `justification` and approval before the program starts. The schema asks the model to write that reason in the current user's language. The grant applies to that complete execution and propagates through `exec.parent` to nested tool calls that inherit parent sandbox escalation (`bash`, `pwsh`, file tools in `tool-fs` and `tool-str-replace-editor`, and nested `createRunCodeTransport` entries), without re-prompting; standing Session policy, unconfined nested runtimes (`runtime.sandboxMode === undefined`), and non-inheriting tools retain their own authority. When the call targets a remote execution host (`exec.host`), the approval names that host and its directory, the local PTC runtime stays at the Session's standing policy without discarding retained state (while nested entries that share an active persistent runtime with an enclosing call fall back to a temporary process with an explicit notice in the tool result and without retaining the enclosing variables), local sandbox denials explain that the remote grant covers only bound remote tools rather than local process access, and only bound remote tools receive the escalated mode. Background shell jobs launched by nested `bash` or `pwsh` retain the policy resolved at launch until they exit or are stopped. Programs are never replayed automatically: inspect earlier effects before explicitly retrying a denied program. Retained PTC environments follow the standing file policy. PTC observes committed Session mode changes and immediately cancels affected calls in all Node modes. Later PTC calls wait for their nested-tool cleanup before resolving the latest policy. Local one-time escalations omit the state owner and complete in a temporary environment; standing variables remain available to ordinary calls.

Custom host integrations that mount their own root through `mountRoot()` retain the `PtcToolRegistry` instance and call `reset(agent)` to clear that Agent's environment; reset is not a model tool or SDK binding. It requires a state-retaining runtime, cancels active calls, invokes `release(agent)`, and waits for process and started nested-tool cleanup without requiring the program to respond. When the runtime reports losing an environment, `agent/pre-step` checks whether the Agent can currently call the program directly or through an SDK binding. If so, the step records a reminder to recreate variables and object handles and check completed external actions before repeating them. The Agent keeps the reminder pending across provider reloads and cancelled steps until it enters Session history. An Agent starting with history receives the same reminder on the first model step that offers the program because its new state owner starts empty. Concurrent resets share cleanup. Missing or unsupported runtimes reject without blocking admission. Cleanup failure throws `CodeResetFailedError`; later programs report `CodeRunFailedError` with host-reset guidance until an explicit retry succeeds. Reset does not undo completed tool effects.

- [`src/index.ts`](src/index.ts) — `PtcToolRegistry` and its `mountRoot()`, the root plugin, step-pinned bindings, and host environment reset.
- [`src/ptc.ts`](src/ptc.ts) — The program entry: schema text, runtime checks, nested bindings, and result projection.
- [`src/ptc-calls.ts`](src/ptc-calls.ts) — Call admission and cancellation; reset waits for runtime release and nested-tool cleanup before admitting new calls.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Tool registry](../tools/README.md)
- [Agent loop](../agent-loop/README.md)
- [Native tool registry](../tool-registry-native/README.md)

-----

<a id="model-experience"></a>
## Model Experience

### PTC mode schema and system prompt

#### What the model sees

PTC mode exposes the generated [`run_code` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-registry-ptc), the SDK instructions below, and the generated exact TypeScript SDK block. When the active runtime supports confinement (`runtime.sandboxMode !== undefined`), `renderSdk` and runtime bindings omit canonical `sandbox_permissions` and `justification` fields from inner tool declarations so escalation is requested once on the outer `run_code` call. The schema lists `code` before `description`; this is presentation order, not an enforced JSON member order. REPL and Script runtimes share the generic tool description and SDK instructions; their `executionInstructions` supply syntax and state rules. The TypeScript SDK declares `inspect(...values)` and uses it in the bash example for every execution mode. The instructions identify generated declarations as program-only bindings. When the current `bash` parameter schema accepts the example arguments, they also show a complete `run_code` call around `tools.bash(...)`. The `tools:sdk` section uses first-party order 5000 and disables prompt-variable interpolation, preserving literal `{{…}}` text in tool descriptions and schemas in TypeScript programs. When a step declares the PTC root's `run_code` entry, the prompt also carries the `tools:ptc-only` rule earlier in the first-party order, so the model reads which tools it may call before it reads what each one is for. Exhausting the tool-call allowance returns a failed `run_code` result with the limit, rejected call number, termination notice, and possible infinite-loop warning. Runtime cleanup diagnostics and captured output remain visible. TypeScript programs show selected values with `inspect(...values)`. Each argument is rendered independently. The registry omits function returns and final expression values. The Node provider retains the complete native console and captures its stdout and stderr writes; model instructions direct programs to use `inspect`.

##### TypeScript PTC mode SDK instructions with bash

```markdown
## Writing code for run_code

`run_code` takes two required arguments: `code`, the body of an async TypeScript function (erasable syntax only — no `enum` or namespaces; type annotations are advisory, the code runs type-stripped), and `description`, a short summary of what the program does. The declarations below are SDK bindings for this program. A declaration does not make its name a directly callable tool; only names supplied as separate tool schemas may be called directly. When no separate `bash` schema is supplied, invoke a declared `bash` binding inside `run_code`:

`run_code({ code: "inspect(await tools.bash({ description: 'Show current directory', command: 'pwd' }))", description: "Show current directory" })`

Inside the program:

- Call tools as `await tools.name(args)` — quoted access for exotic names: `tools["my-tool"](args)`. Every call resolves to its declared value, which may be an Image. Tool arguments must be lossless JSON.
- A FAILED tool call rejects with `ToolCallError`, whose `toolName` identifies the failed tool and whose `message` is human-readable — `try/catch` it to handle and continue.
- Independent read-only calls MAY overlap under `Promise.all` (safe calls run concurrently; mutating calls run alone, in submission order). Sequence dependent work with `await`.
- Show selected values and images with `inspect(...values)`; every other intermediate result stays out of the conversation, so extract just what you need.
- Inspecting a tool result directly shows the text that tool call returns; for example, `inspect(await tools.read({ file_path: 'README.md' }))` prints its line-numbered content.

Program-only SDK bindings:
```

##### Tool-call allowance exhausted

```markdown
Error: code run failed (abort): run_code exceeded its limit of 2048 tool calls (1024 per minute of its timeout); call 2049 was not dispatched. The run_code program may contain an infinite loop. Check loop termination or split the work into smaller run_code calls.
```

#### Token effect

Fixed per-request cost proportional to the visible definitions. PTC mode trades end-tool schemas for generated SDK text plus one transport schema rather than promising a universal reduction. The allowance adds no SDK or schema text; its diagnostic contributes tokens through the failed run's result.

#### KV Cache effect

Prefix-stable while the root selection, generated SDK, transport schema, and visible tool set are unchanged. Root or filter changes may invalidate reuse from the first changed prompt or schema token. Changing `maxSubCallsPerMinute` does not change prompt or schema tokens.

### Included program tools

#### What the model sees

The entry of an included PTC registry presents its caller-supplied name and description with the same program parameters, runtime instructions, and result rendering as `run_code`. Its bindings do not produce direct tool schemas or an SDK prompt section. The consumer owns its binding guidance.

#### Token effect

Under a native root, one program tool schema joins the Agent's other tool schemas; under a PTC root, the entry is one more SDK binding. The caller's binding guidance adds its own prompt cost; intermediate values remain outside model history unless the program emits them or a nested tool defers context.

#### KV Cache effect

The schema remains stable while the caller's description and runtime settings remain unchanged. Initialization runs inside the runtime and does not add program source to model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These constraints apply to the host integration and accepted calls.

- **Program Images need a value reference** — read_image, CUA screenshots, and values whose `{ type: 'image', attachment }` entries reference every result image yield `Image`s; other image-producing tools keep their declared values and automatically attach their pictures as additional model context.
- **Program Images require attachment path mapping** — the filesystem must map stored host attachments to readable program paths. `fs-ssh` has no such mapping, so read_image and CUA image adaptation rejects in that composition, while value-referenced images stay raw JSON and reach the model as additional context.
- **No built-in reset control** — the shipped Loader plugin does not expose its registry instance through a service, GUI control or SDK endpoint. Hosts needing reset must construct a `PtcToolRegistry`, mount it with `mountRoot()`, and retain it in their own composition; that integration owns retries after a failed reset.
- **PTC mode uses TypeScript, and a root presents every tool one way** — PTC execution requires `ctx.ptcRuntime.language === 'typescript'`; a root offers every tool an Agent sees either directly or as SDK bindings, so a program-only tool beside directly called tools needs its own included PTC registry.
- **PTC mode intermediate values are execution-local and unbounded by bytes** — they cannot be reconstructed from session replay and may exhaust process or worker memory; only the outer `run_code` output has the worker's configurable hard cap.
- **State depends on the runtime**: the Node `scoped-repl` provider retains memory per live Agent with a `stateOwner`, while ownerless runs and stateless providers start fresh. Agent disposal awaits release. Restart and execution failures can clear memory; model-visible guidance explains how to recreate missing variables. Programs and results remain in the Session log, without serializing live objects.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
