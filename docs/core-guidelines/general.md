# G: General

English | [中文](general.zh.md)

Rules for all code in this repository, and for these guidelines.

<a id="g1"></a>
## G.1: Write every rule in the standard format

### Reason

A fixed format puts the requirement, its justification, and its limits in the same place in every rule. A stable ID lets reviews cite a rule without quoting it.

### Example, bad

```md
## Callbacks

Callbacks caused bugs before, so prefer other designs where possible.
```

No ID. No imperative title. The requirement is buried in the rationale, and nothing says how to detect a violation.

### Example

```md
<a id="g9"></a>
## G.9: <One imperative sentence>

### Reason
### Example, bad
### Example
### Enforcement
```

### Note

A rule section is a bilingual pair in this directory other than `README.md`, named for the section, such as `general.md` and `general.zh.md`. Its level-1 heading is `<Letter>: <Name>`, followed by one paragraph that states its scope. `<Letter>` is one or more capital letters, unique among sections. [README.md](README.md) lists every section and rule; add each new rule there in the same change.

A rule is a level-2 heading `<Letter>.<n>: <Title>` in its section file. An `<a id>` anchor, the lowercased ID without the dot, precedes the heading. `<n>` counts from 1 in order of addition. A removed rule's number is never reused.

The title is one imperative sentence that states the requirement.

The body is a sequence of level-3 headings in this order. `Reason` and `Enforcement` are required. Give at least one of `Example, bad` and `Example`. Omit any other heading that has no content.

- `Reason`: the defect or cost the rule prevents.
- `Example, bad`: a violation.
- `Example`: compliant code for the same case.
- `Alternative`: what to use instead of a forbidden construct.
- `Exception`: cases the rule does not cover.
- `Note`: definitions and details.
- `Enforcement`: the check that rejects a violation, or what a reviewer flags.

Write short, direct sentences.

### Enforcement

Review: flag a rule that deviates from this format. `verify-translation-pairing` rejects a section whose two language versions differ in structure.

<a id="g2"></a>
## G.2: Avoid callbacks in public interface parameters

### Reason

- Hard to read and reason about. The type of a callback parameter does not say when the callee calls it, how often, or what happens when it throws.
- Not serializable. A function cannot cross a process boundary, so the interface cannot be a `@Remote` or SDK method.

### Example, bad

```ts
export interface UploadProgress { readonly loaded: number; readonly total?: number }

/** Upload `data`; `onProgress` runs for each chunk. */
export declare function upload(
  data: Uint8Array,
  onProgress?: (progress: UploadProgress) => void,
): Promise<string>
```

Can `onProgress` run after the promise settles? What happens when it throws? The signature does not say.

### Example

```ts
export type UploadEvent =
  | { readonly type: 'progress'; readonly loaded: number; readonly total?: number }
  | { readonly type: 'done'; readonly fileId: string }

/**
 * Upload `data`. Yields one `progress` per chunk, then one `done`.
 * A failure rejects the next read; leaving the loop cancels the upload.
 */
export declare function upload(data: Uint8Array): AsyncIterable<UploadEvent>
```

Order, failure, and cancellation follow the iteration protocol. The caller's exceptions stay in the caller's loop.

### Alternative

- One result: return a `Promise`.
- An intermediate result, such as the id of a created child before a later step: split the operation into calls that the caller sequences.
- A sequence of values: return an `AsyncIterable`.
- A notification for any number of listeners: emit a typed Cordis event that consumers subscribe to with `ctx.on()`.
- A replaceable strategy or factory: declare a Cordis service that providers implement.

### Exception

- An event handler: a function or object that a caller registers to receive events, such as a `ctx.on()` listener (the registration returns its disposer), or a client component's event prop such as `onClick`. A waterfall `next()` passed to a handler is part of the handler's signature.
- A function that the callee finishes calling before the call returns or its promise settles, whose exceptions reach the caller, and that the callee does not keep, such as a comparator or a task run under a lock.

### Note

A public interface is a package entry-point export, a Cordis service method, a `@Remote` method, or an SDK method.

### Enforcement

Review: flag a function-typed parameter, or a function-typed field of an options parameter, in a new or changed public interface that no exception covers.

<a id="g3"></a>
## G.3: Add a gate with every new rule that a script can check

### Reason

Reviewers forget rules, so the same violation comes back. A gate rejects new violations automatically. It records existing violations in a list, so the rule takes effect now and the existing code can be fixed later.

### Example, bad

```md
### Enforcement

Review: flag a direct assertion to `unknown`.
```

A script can find every direct assertion to `unknown`, yet this rule relies on each reviewer remembering it.

### Example

```md
### Enforcement

`verify-no-unknown-casts` rejects a direct assertion to `unknown` that `scripts/no-unknown-casts.baseline.json` does not record.
```

### Note

A script can check a rule when it finds violations without human judgment, such as a syntax form, an import, or a text pattern. A rule that needs judgment stays review-only, such as whether a callback falls under a [G.2](#g2) exception.

In the same change as the rule:

- Add the gate. It fails on any violation that its list does not record.
- Write the list of existing violations. No command generates it.
- Register the gate in `scripts/run-gates.ts`.
- Name the gate in the rule's `Enforcement` section.

Ordinary checks tolerate stale list entries and report them with the `--prune` command; run `--prune` on demand to remove them. Reviewers reject changes that add entries to the list, so the list only shrinks.

For a TypeScript or JavaScript syntax form, build the gate on `scripts/baseline-inventory.ts`. It records each violation by file and syntax fingerprint, and `--prune` removes entries that no longer match code.

### Enforcement

Review: flag a new rule that a script can check but that has no gate. Flag a change that adds an entry to a gate's list.

<a id="g4"></a>
## G.4: Store only state, and compute derived values with a function or method

### Reason

- Stale values. A stored derived value is correct only while every write to its sources also updates it. A new write path, an early return, or an exception between the two writes leaves it wrong, and nothing reports the difference.
- Scattered invariants. The relation between the stored value and its sources must hold after every operation on every source, so each writer must maintain it. A function states the relation in one place.
- Two answers. When the stored value and its sources disagree, a reader cannot tell which one is correct.

### Example, bad

```ts
/** Tool calls of one turn. */
export class ToolCalls {
  private readonly finished = new Map<string, boolean>()
  private pendingCount = 0

  start(id: string): void {
    this.finished.set(id, false)
    this.pendingCount++
  }

  finish(id: string): void {
    this.finished.set(id, true)
    this.pendingCount--
  }

  /** Number of started calls that have not finished. */
  pending(): number {
    return this.pendingCount
  }
}
```

`pendingCount` means the number of unfinished calls in `finished`. A second `start` or `finish` for the same id, or a `finish` for an unknown id, changes it although that number does not change. Every later operation on `finished`, such as cancel or restore, must also update it.

### Example

```ts
/** Tool calls of one turn. */
export class ToolCalls {
  private readonly finished = new Map<string, boolean>()

  start(id: string): void {
    this.finished.set(id, false)
  }

  finish(id: string): void {
    this.finished.set(id, true)
  }

  /** Number of started calls that have not finished. */
  pending(): number {
    return [...this.finished.values()].filter(done => !done).length
  }
}
```

`finished` is the only stored value. `pending()` is correct after any sequence of calls.

### Alternative

- A value computed from the fields of one object: a method or getter of that object.
- A value computed from several objects or from plain data: a free function that takes them as parameters ([C++ Core Guidelines C.4](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rc-member)).
- A value that a React component renders: compute it during render, not in state or an effect. `useMemo` with complete dependencies is a cache under Exception. For a value that a parent renders, see [client components](../defensive-patterns/client-components.md#effects-never-push-render-derived-data-to-a-parent).
- A computation that is too slow to repeat on every read: a cache that meets the conditions in Exception.

### Exception

- A value computed once from sources that never change afterwards: a module constant built from another constant, or a `readonly` field computed in the constructor from `readonly` values. No later write can make it stale.
- A value computed during one render and read by that render's output: a `const` that the returned elements and the handlers they carry use. The next render computes it again. A callback that a later render keeps alive instead of creating a new one reads the values of the render that created it, and keeping it is the defect.
- A cache: a stored derived value kept only for performance, to avoid repeating a computation, a read of persisted data, or a render. A cache:
  - Has one owner that writes it. When its inputs change, that owner recomputes or clears it, or applies one update function to it. Alternatively, the cache records the input versions it was computed from, and the owner recomputes it when they differ.
  - Returns what a fresh computation returns, or a result labelled with the input version it reflects, such as the checkpoint a projection reached. A reader that does not handle the label reads the cache only through the owner's function.
  - Can be dropped at a cost of time only.

### Note

A stored value is a variable or property that a later call, render, or event handler reads: a class field, an object property, a module or closure variable, React state or a ref, a store entry, or a persisted record. A local variable that only the call that writes it reads is not a stored value.

A stored value is derived when the code means it to equal, at every read, the result of a pure function of other state of the same program, whether that state is in memory or in the program's persisted records. What it is meant to equal shows in its name, its documentation, and its readers. A read that returns a different value is stale, and that is the defect this rule prevents.

A stored value that is not derived is state. Examples are an input from a user or another program, such as a network response; the accumulated result of events that are not retained; the current time; a generated id; and a copy kept so that later changes to its source do not change it, such as an initial value or the content before an edit.

Related work:

- E. F. Codd, [A Relational Model of Data for Large Shared Data Banks](https://doi.org/10.1145/362384.362685) (1970), section 2.2: a relation is derivable when operations on other relations yield it "for all time". Keeping such a relation stored costs "extra storage space and update time" for "a potential drop in query time".
- Bertrand Meyer, Object-Oriented Software Construction (second edition, 1997), the [uniform access principle](https://en.wikipedia.org/wiki/Uniform_access_principle): a module does not reveal whether a value comes from storage or from computation, so an owner can add or drop a cache without its readers noticing.
- Andrew Hunt and David Thomas, The Pragmatic Programmer (1999), [DRY](https://en.wikipedia.org/wiki/Don%27t_repeat_yourself) in "The Evils of Duplication": a line's length is computed from its end points, and a cache kept for performance stays inside the class. "Every piece of knowledge must have a single, unambiguous, authoritative representation within a system."
- Martin Fowler, Refactoring, second edition (2018), [Replace Derived Variable with Query](https://refactoring.com/catalog/replaceDerivedVariableWithQuery.html).
- Ben Moseley and Peter Marks, [Out of the Tar Pit](https://curtclifton.net/papers/MoseleyMarks06a.pdf) (2006), sections 7.1.1 and 7.3.1: derived data is accidental state. Where performance requires it, the logic declares it and separate infrastructure maintains it.
- React, [avoid redundant state](https://react.dev/learn/choosing-the-state-structure#avoid-redundant-state) and [caching expensive calculations](https://react.dev/learn/you-might-not-need-an-effect#caching-expensive-calculations). Redux, [keep state minimal and derive additional values](https://redux.js.org/style-guide/#keep-state-minimal-and-derive-additional-values). MobX, [computed values](https://mobx.js.org/computeds.html).

### Enforcement

Review: flag a new or changed stored value that is derived and that no Exception covers. Flag a cache with no single owner, with no way to tell the inputs it reflects, or whose stale result reaches a reader that does not handle it. Whether a value is derived needs judgment, so no gate checks this rule ([G.3](#g3)).

<a id="g5"></a>
## G.5: Never nest a conditional expression, and keep its operands literal-level

### Reason

A conditional expression reads at a glance because it pairs one test with two values. Another conditional inside its test or a branch hides a second decision inside a value: the reader must work out which test owns which value, and a chain such as `a ? x : b ? y : z` reads as a case list whose last case silently covers every remaining value. An operand that computes, calls or builds a value hides a step the same way.

### Example, bad

```ts
export type Status = 'ok' | 'warn' | 'error'

export function statusLabel(status: Status): string {
  return status === 'ok' ? 'ok' : status === 'warn' ? 'warn' : 'error'
}
```

The second test is the first expression's false branch, so the reader meets it only after settling the first test.

### Example

```ts
export type Status = 'ok' | 'warn' | 'error'

export function statusLabel(status: Status): string {
  if (status === 'ok') return 'ok'
  if (status === 'warn') return 'warn'
  return 'error'
}
```

Each test stands alone, and the last line is visibly the remaining case.

### Alternative

- A sequence of tests: `if` statements that return or assign, or a `switch` on the discriminant.
- One value per case: a lookup table typed over the discriminant, such as `Record<Status, string>`.
- A branch past the forms the Note allows: an `if` statement that computes the value inside the branch it takes, so only the taken branch runs.

### Exception

- Code that an operand contains runs when it is called or constructed rather than when the operand evaluates: a function body, a class property initializer, a static block. A conditional expression there is not another nesting level.
- A branch that holds a call, a `new`, an `await` or an operator, such as `host === undefined ? await resolveCwd(agent) : host.cwd`: a conditional expression evaluates only the branch its test selects (short-circuit evaluation), so the operation runs only when its branch is selected. Keep such a branch as simple as possible. This exception does not allow nesting.

### Note

An allowed conditional expression reads `condition ? A : B`, such as `enabled ? 'on' : 'off'`.

- `A` and `B` are literal-level: a literal, a reference such as `undefined`, `this` or `count`, or a chain of property or element accesses over one, such as `entry.label` or `host.limits.maxBytes`.
- `condition` is one of those expressions, or one operator over two of them, such as `a === b` or `x || y`, optionally behind one `!`.
- A branch under the short-circuit exception is as simple as possible when it is one call or one `new`, each with a literal-level callee and arguments, or one operator over literal-level expressions, optionally behind `await` or one `!`, such as `await resolveCwd(agent)`, `!entry.isFile()` or `host.limits.maxBytes - reserved`.

An operand past these forms is a judgment about reading: review decides whether it still counts as literal-level or as simple ([G.3](#g3)).

### Enforcement

`verify-no-nested-ternary` rejects a nested conditional expression that `scripts/no-nested-ternary.baseline.json` does not record. Review: flag an operand past the forms the Note allows.

<a id="g6"></a>
## G.6: Do not implement a specific business need inside infrastructure

### Reason

Infrastructure is shared by every business, so a branch, call or parameter added for one business enters the behaviour and contracts of every consumer, and after the business retires leaves code nobody can judge safe to delete. A reverse dependency also makes infrastructure depend on the business, so infrastructure cannot start, be tested or be replaced on its own, and the dependency graph may cycle.

### Example, bad

```ts
export declare function prepareForBusinessA(source: string): void
export declare function renderNode(node: unknown, options: { businessACompact?: boolean }): void
export declare const businessAPublisher: { onSessionArchived(id: string): Promise<void> }

export async function handle(source: string, id: string, node: unknown): Promise<void> {
  if (source === 'business-a') prepareForBusinessA(source)
  await businessAPublisher.onSessionArchived(id)
  renderNode(node, { businessACompact: true })
}
```

The three lines branch on a business source, call a business member directly and carry a switch for a single business; each makes infrastructure know one concrete business. Removing it means changing all three, and the next business grows the branches again.

### Example

```ts
export interface Publisher { onSessionArchived(id: string): Promise<void> }
export declare const ctx: {
  effect(setup: () => () => void): () => void
  session: { registerPublisher(publisher: Publisher): () => void }
}
export declare const publisherA: Publisher

ctx.effect(() => ctx.session.registerPublisher(publisherA))
```

Infrastructure provides a registration surface or an event; the business attaches at load time through ctx.effect and leaves with its disposer. A client Slot, an event and a service registry are all forms of this dependency inversion.

### Alternative

- Reverse calls: a registry whose register(entry) returns a disposer; infrastructure holds only the interface and the list.
- Broadcasting results or chaining a decision: typed events, subscribed with ctx.on() and chained with ctx.waterfall().
- if/else and dedicated control parameters: no replacement; delete them, and let the capability live in the business package, reattached through a registration surface or an event.

### Exception

- Generic mechanisms that apply to every business alike, such as ordering, virtualization and accessibility, are not specific business needs.
- A configuration-driven switch is not a branch on a business name; a switch named after one business is still a dedicated parameter.

### Note

Infrastructure means modules shared by several businesses whose behaviour every consumer inherits, including core Host services and shared client packages. A specific business need appears as: branching on a business source, business or product name; calling a module or member of one business directly; or adding a control parameter or switch for a single business. A business, product, external system or experiment codename in the code is the signal. Known defect lists live in the [defensive patterns](../defensive-patterns/general.md#a-business-capability-owns-itself); where a more specific defensive pattern conflicts, it wins.

### Enforcement

Review: flag decisions in infrastructure that branch on a business source or name, new dependencies that call a business module or member directly, and control parameters or switches added for a single business. Implementations of registration surfaces and events do not count.

<a id="g7"></a>
## G.7: Translate external data into domain types at the integration point

### Reason

An external system can change its fields, status values, or defaults without changing what DeepSeek Harness does. Translate these differences where the systems interact so domain code applies the same rules to every source.

### Example, bad

```ts
export type Server = { url: string; disabled?: 'Y' | 'N' }

export function isEnabled(server: Server): boolean {
  return server.disabled !== 'Y'
}
```

The shared `Server` type exposes the vendor’s flag even to callers that use `isEnabled`.

### Example

```ts
type VendorServer = { url: string; disabled?: 'Y' | 'N' }
export type Server = { url: string; enabled: boolean }

export function fromVendor(server: VendorServer): Server {
  return { url: server.url, enabled: server.disabled !== 'Y' }
}
```

The adapter takes a validated vendor value. The importer sees only the domain field `enabled`.

### Note

Convert back to the external format at the same integration point when writing to it. For a single source, a conversion function can be enough; add an interface or registry only when needed. See the [LLM adapter cookbook](../cookbook/adding-an-llm-adapter.md) for a repository example.

### Enforcement

Review: flag domain types that expose source-specific fields, and domain code that interprets source-specific codes or defaults. Passing a source identifier as data, for example for diagnostics, does not violate this rule.

<a id="g8"></a>
## G.8: Make invalid states unrepresentable

### Reason

When a type admits invalid combinations, every consumer has to know which ones to reject. Encode the invariant in the type so consumers can rely on it.

### Example, bad

```ts
export type Upload = { phase: 'idle' | 'running'; abort?: AbortController }
```

An upload can be `running` without an `abort` controller.

### Example

```ts
export type Upload =
  | { readonly phase: 'idle' }
  | { readonly phase: 'running'; readonly abort: AbortController }
```

The `running` variant requires a controller. A transition replaces the variant instead of changing its tag in place.

### Note

When input needs runtime validation, parse it into a type that expresses the checked constraints, or reject it. For a lifecycle transition, check the current phase unless the input type already guarantees it, then construct a valid next variant. Keep independent facts in separate fields.

### Enforcement

Review: flag types that admit invalid combinations, parsers that return a type too broad to express what they checked, and transitions that accept an invalid source phase.

<a id="g9"></a>
## G.9: After changing an input, classify each old value by its effect

### Reason

- The writer is out of reach. A released version accepted the value, so copies exist where the change cannot update them: a user's profile, a file that an earlier release of the product wrote, a request from an older client, or a script.
- Failing is a behavior change for that writer, and usually the largest one. For example, one rejected field stops the plugin that reads it, and a required plugin stops startup. When the value had no effect, the failure is the only thing the upgrade changes for that writer.
- A check for the field's presence gives one answer for values with different consequences. Rejecting every value fails the writers who lose nothing. Ignoring every value silently drops an effect that other writers rely on.

### Example, bad

```ts
import z from '@deepseek-ai/schemastery'

export interface Config {
  target: string
  /** @deprecated Removed. */
  notify?: never
  /** @deprecated Removed. */
  dryRun?: never
}

export const Config = z.object({
  target: z.string().required(),
  notify: z.never(),
  dryRun: z.never(),
})
```

An earlier release of this plugin sent a message to each `notify` address after a sync, and wrote nothing when `dryRun` was `true`. A profile that an earlier release saved holds `notify: []` and `dryRun: false`. Neither value asked for anything, yet the plugin fails to load. When the plugin is required, the application does not start.

### Example

```ts
import z from '@deepseek-ai/schemastery'

export interface Config {
  target: string
  /** @deprecated Removed. A nonempty list has lost its effect. */
  notify?: string[]
  /** @deprecated Removed. `true` is rejected because a sync would write to `target`. */
  dryRun?: false
}

export const Config = z.object({
  target: z.string().required(),
  notify: z.array(z.string()),
  dryRun: z.const(false),
})

/** Names of the removed fields whose effect this configuration has lost. */
export function lostEffects(config: Config): string[] {
  const lost: string[] = []
  if (config.notify !== undefined && config.notify.length > 0) lost.push('notify')
  return lost
}
```

`notify: []` and `dryRun: false` have no effect, so the plugin loads as it did in the earlier release. A nonempty `notify` has a lost effect: the plugin loads, and `lostEffects` names the field so the plugin can tell the profile's author. `dryRun: true` must not be ignored, because every sync would write to `target`; the schema rejects that one value, and the plugin fails to load. The author stops the whole plugin because the sync is all of its work. A request parameter, a CLI flag, or a persisted field is classified the same way.

### Alternative

- A check for the field's presence, such as a `z.never()` schema entry or `'notify' in input`: a check for only the values that had an effect, each handled by its tier.
- An old value that a replacement field or API can express: convert it where it is read. Its effect is kept, so nothing needs reporting.

### Exception

- A value that no released version accepted is not an old value, for example a missing referent, a wrong type, or a number out of range. It fails as misconfiguration ([AGENTS.md](../../AGENTS.md)).
- Session logs and other released Session data follow the [version and status rules](../session-format-status.md).
- Output is outside this rule. A change that stops producing a value that released readers still use is a breaking change. Record it in an [upgrade guide](../../.agents/skills/dsh-create-upgrade-guide/SKILL.md).

### Note

An input is a value that the code reads from a writer that is upgraded separately: a plugin `Config` field, a parameter of a `@Remote`, SDK, or public service method, a CLI flag, an environment variable, a tool-call argument, a persisted record, a manifest field, or a response or event payload that the code receives.

An old value is a value that a released version accepted, that the change stops honoring, and whose writer the change cannot update. Consumers in this repository are not such writers: the same change updates them.

Compare what the released version did with the value against what happens when the new version ignores it. Each old value falls into one tier, and each tier fixes an outcome:

- No effect: ignoring the value changes nothing, because the released version behaved the same with the value as without the field. Examples are an empty list and an explicitly written default. The new version behaves as the released version did. It does not fail and reports nothing.
- Lost effect: ignoring the value changes what the released version did, but the program runs correctly and no operation that the value prevented happens. Examples are a value that asked for additional work and a value that selected a language. The new version does not fail, and the writer can learn that the value has lost its effect.
- Must not be ignored: the value prevented an operation, for example it switched something off, forbade an action, or set a limit, so ignoring it lets that operation happen; or the program cannot run correctly without the value. The new version does not run as if the value were absent, and the writer can learn the cause and the replacement.

Classify by effect, not by form. `false`, `0`, and an empty string have an effect when the released version treated them differently from an absent field.

A tier fixes the outcome, not the mechanism. The author chooses how the writer learns of a lost-effect value or a value that must not be ignored, and, for a value that must not be ignored, what the response stops: one call, one entry, one plugin, or startup. The change description states the tier of each kind of old value and the mechanism chosen. When a response stops more than the affected call or entry, the description also states why a narrower response is not enough.

A lost-effect value, or a value that must not be ignored, is an externally perceptible breaking change. Record it in an [upgrade guide](../../.agents/skills/dsh-create-upgrade-guide/SKILL.md).

### Enforcement

Review: in a change that removes a field, parameter, CLI flag, or variant, narrows the accepted values, makes an optional input required, or starts rejecting unknown fields, flag an old value without a stated tier. Flag a no-effect value that fails or is reported; a removed `Config` field declared as `z.never()` rejects every value. Flag a lost-effect value that fails, or whose change does not state how the writer learns of it. For a value that must not be ignored, flag a response without a stated mechanism, or one that stops more than the affected call or entry without a stated reason. Whether a value had an effect takes judgment, so no gate checks this rule ([G.3](#g3)).
