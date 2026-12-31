import { defineProperty, isNullable } from '@deepseek-ai/cosmokit'
import type { Awaitable, Dict } from '@deepseek-ai/cosmokit'
import { Context } from './context.ts'
import { Inject, type Component } from './registry.ts'
import { buildOuterStack, composeError, DisposableList, formatError, getTraceable, isObject, symbols } from './utils.ts'
import type { Impl } from './reflect.ts'
import type { StandardSchemaV1 } from '@standard-schema/spec'

declare module './context.ts' {
  export interface Context extends Pick<Fiber, 'effect'> {
    /** The fiber (plugin runtime instance) that owns this context. */
    fiber: Fiber
  }
}

const kValidationError = Symbol.for('ValidationError')

/** Error raised when plugin configuration fails standard-schema validation. */
export class ValidationError extends TypeError {
  name = 'ValidationError'

  /**
   * Build the aggregated message from schema issues.
   *
   * @param issues — the standard-schema issues, one message line each.
   */
  constructor(public issues: readonly StandardSchemaV1.Issue[]) {
    super(`invalid config:\n` + issues.map(issue => {
      if (issue.path?.length) {
        return `  - ${issue.message} (at ${ValidationError.formatPath(issue.path)})`
      } else {
        return `  - ${issue.message}`
      }
    }).join('\n'))
  }

  /**
   * Test whether a value is a config `ValidationError`, including one from another copy of Cordis.
   *
   * @param error — the value to test.
   * @returns `true` if `error` carries the global validation-error brand.
   */
  static is(error: unknown): error is ValidationError {
    return !!error?.[kValidationError]
  }

  /**
   * Convert an issue path to plain property keys.
   *
   * @param path — the standard-schema issue path; segments may be `{ key }` objects.
   * @returns the property keys, or an empty array when the issue has no path.
   */
  static normalizePath(path: StandardSchemaV1.Issue['path'] = []) {
    return path.map(segment => typeof segment === 'object' ? segment.key : segment)
  }

  /**
   * Format an issue path as a dotted string.
   *
   * @param path — the standard-schema issue path.
   * @returns the keys joined with `.`.
   */
  static formatPath(path: StandardSchemaV1.Issue['path']) {
    return ValidationError.normalizePath(path).map(String).join('.')
  }
}

Object.defineProperty(ValidationError.prototype, kValidationError, {
  value: true,
})

/**
 * Validate and normalize config for a plugin runtime before it starts.
 *
 * @param runtime — the plugin runtime whose `Config` schema to apply.
 * @param config — the raw user config.
 * @returns the validated config, or `config` unchanged if the runtime has no schema.
 * @throws {ValidationError} when validation reports issues.
 */
export function resolveConfig(runtime: Component.Runtime, config: any) {
  if (!runtime.Config) return config
  // TODO: async validation
  const result = runtime.Config['~standard'].validate(config)
  if ('then' in result) {
    throw new TypeError('Async config validation is not supported')
  }
  if (result.issues) {
    throw new ValidationError(result.issues)
  } else {
    return result.value
  }
}

interface AsyncDisposable<T extends Awaitable<void> = Awaitable<void>> extends PromiseLike<() => T> {
  (): T
}

/**
 * Function returned by an effect to release resources during disposal.
 *
 * Disposers run in reverse registration order when the owning fiber unloads;
 * they may be async, in which case unloading awaits them.
 */
export type Disposable<T = any> = () => T

/**
 * Effect body result accepted by `ctx.effect()` and plugin startup.
 *
 * Either a single disposer, a promise of one, or a (possibly async) iterable
 * yielding several — generator effects register each yielded disposer as it
 * is produced.
 */
export type Effect<T = any> =
  | SyncEffect<T>
  | AsyncEffect<T>

type SyncEffect<T = any> =
  | Disposable<T>
  | Iterable<Disposable<T>, void, void>

type AsyncEffect<T = any> =
  | Promise<Disposable<T>>
  | AsyncIterable<Disposable<T>, void, void>

/** Tree node used to expose nested effect labels for diagnostics. */
export interface EffectMeta {
  /** Human-readable effect label, e.g. `ctx.on("event")` or `ctx.provide("name")`. */
  label: string
  /** Metadata of nested effects registered while this effect ran. */
  children: EffectMeta[]
}

interface EffectRunner<T> {
  epoch: T
  execute: () => any
  collect: (dispose: Disposable) => void
  getOuterStack: () => string[]
}

// Public effect disposers remain single-shot, but structural owners and outer
// effects must still be able to join a cleanup that another caller started.
const effectInertia = new WeakMap<Disposable, () => void | Promise<void>>()

function runDisposable(dispose: Disposable) {
  const result = dispose()
  return effectInertia.get(dispose)?.() ?? result
}

/** Notify plugin teardown without allowing one observer to break ownership cleanup. */
function emitPluginDisposed(context: Context, fiber: Fiber) {
  const args: any[] = ['internal/plugin', fiber]
  let callbacks: Function[]
  try {
    callbacks = context.events.dispatch('emit', args)
  } catch (error) {
    context.logger.error(error)
    return
  }
  for (const callback of callbacks) {
    try {
      const returned = callback(...args)
      void Promise.resolve(returned).catch(error => context.logger.error(error))
    } catch (error) {
      context.logger.error(error)
    }
  }
}

/**
 * Lifecycle state for one plugin fiber.
 *
 * `PENDING` — waiting for required services; `LOADING` — the plugin callback
 * is running; `ACTIVE` — loaded and providing; `FAILED` — the callback or its
 * config threw; `UNLOADING` — disposers are running; `DISPOSED` — the fiber
 * was removed and cannot restart.
 */
export const enum FiberState {
  PENDING,
  LOADING,
  ACTIVE,
  FAILED,
  DISPOSED,
  UNLOADING,
}

function defineError<T extends Error>(prototype: T, name: string) {
  const key = Symbol.for(name)
  Object.defineProperties(prototype, {
    name: { value: name, writable: true, configurable: true },
    [key]: { value: true },
  })
  return (error: unknown): error is T => !!error?.[key]
}

/** An operation cannot complete in the fiber's current lifecycle state. */
export class FiberError extends Error {
  /** Test whether `error` is a `FiberError`, including across separate copies of Cordis. */
  static readonly is = defineError(this.prototype, 'FiberError')

  /**
   * @param code — the stable error code.
   * @param message — optional human-readable override.
   * @param inject — missing injections when the fiber settled in {@link FiberState.PENDING}.
   */
  constructor(
    public code: FiberError.Code,
    message = FiberError.messages[code],
    readonly inject?: readonly string[],
  ) {
    super(inject?.length ? `${message}: missing ${inject.join(', ')}` : message)
  }
}

/** Fiber error code definitions. */
export namespace FiberError {
  export type Code = keyof typeof messages

  export const messages = {
    NOT_LIVE: 'fiber is not live',
    DISPOSED: 'fiber has been disposed',
    PENDING: 'fiber is pending',
  }
}

/** Types describing the lifecycle snapshots of a fiber. */
export namespace Fiber {
  /** Snapshot of a fiber with no lifecycle phase in flight. */
  export type Settled<T = unknown> =
    | { state: FiberState.PENDING; inject: string[] }
    | { state: FiberState.ACTIVE; value: T }
    | { state: FiberState.FAILED; reason: unknown }
    | { state: FiberState.DISPOSED }

  /** Snapshot of a fiber with a lifecycle phase in flight. */
  export type Inertial =
    | { state: FiberState.LOADING; inertia: Promise<void> }
    | { state: FiberState.UNLOADING; inertia: Promise<void> }

  /** Lifecycle state of a fiber together with the data associated with that state. */
  export type Snapshot<T = unknown> = Settled<T> | Inertial
}

/**
 * Runtime instance of one plugin application.
 *
 * A fiber tracks dependency state, raw and effective config, lifecycle effects, and
 * cleanup for the plugin context returned by `ctx.use()`.
 *
 * A fiber is thenable: awaiting it waits until it settles, see {@link Fiber.then}.
 *
 * @typeParam T — the instance a class plugin constructs; `void` for other plugin shapes.
 */
export class Fiber<T = unknown> implements PromiseLike<T> {
  // Identity and registration
  /** Unique registry id preserved across restarts and disposal; 0 for the root fiber. */
  public readonly id: number
  /** The context this fiber's plugin runs in (extends the parent context). */
  public readonly ctx: Context
  /** Dispose this fiber: unload the plugin, then settle once cleanup finished. */
  public readonly dispose: () => Promise<void>
  public readonly _hooks: Dict<DisposableList<Function>> = Object.create(null)
  // Same as `this.ctx`, but with a more specific type.
  protected context: Context

  // Lifecycle
  private _publishing = false
  private _disposed = false
  private _state = FiberState.PENDING
  private _inertia: Promise<void> | undefined
  private _failure: { reason: unknown } | undefined
  private _runner: EffectRunner<number>
  private _instance: T | undefined

  // Configuration
  /** Raw plugin input retained for the next activation. */
  public config: any
  private _configRevision = 0
  private _effectiveConfig: unknown

  // Injected services
  private _inject: Dict
  /** Available bindings, shared with the current execution until the first change. */
  private _staged: Dict<Impl> = Object.create(null)
  /** Required implementations retained through dependent teardown. */
  public committed: Readonly<Dict<Impl>> | undefined

  // Provided services
  /** Service implementations owned by this fiber, including isolated provisions. */
  public readonly provisions: Set<Impl> = new Set()
  private _release: (() => void) | undefined

  // Effects and tasks
  public readonly _disposables = new DisposableList<Disposable>()
  private _controller: AbortController | undefined
  private _tasks: Set<Promise<unknown>> | undefined

  /**
   * Create a fiber. Component authors normally obtain fibers from `ctx.use()`
   * rather than constructing them directly.
   *
   * @param parent — the context the plugin was loaded from.
   * @param config — raw config, validated against the runtime's schema.
   * @param inject — resolved dependency map (service name → intercept config).
   * @param runtime — the shared plugin runtime, or `null` for the root fiber.
   * @param getOuterStack — captures the caller stack for effect diagnostics.
   */
  constructor(
    public parent: Context,
    config: any,
    inject: Dict,
    public runtime: Component.Runtime | null,
    getOuterStack: () => string[],
  ) {
    this.config = config
    this._inject = inject
    const collect = (dispose: Disposable) => {
      this._disposables.push(dispose)
    }

    if (runtime) {
      this.id = parent[symbols.components].counter
      this.ctx = this.context = parent.extend({ fiber: this })

      this._runner = {
        epoch: 0,
        getOuterStack,
        execute: function (this: Fiber) {
          const config = this.resolveConfig(this.config)
          this._effectiveConfig = config
          this._instance = undefined
          if (Object.getOwnPropertyDescriptor(runtime.callback, 'prototype')?.writable === false) {
            const instance = this._instance = Reflect.construct(runtime.callback, [this.ctx, config])
            for (const hook of instance?.[symbols.initHooks] ?? []) {
              hook()
            }
            return instance?.[symbols.init]?.()
          } else {
            return runtime.callback(this.ctx, config)
          }
        },
        collect,
      }

      this.dispose = parent.fiber.effect(() => {
        runtime.fibers.add(this)
        return async () => {
          this._disposed = true
          for (const name in this._inject) {
            this.ctx[symbols.services]._untrack(this, name)
          }
          emitPluginDisposed(this.context, this)
          runtime.fibers.delete(this)
          if (!runtime.fibers.size && this.ctx[Context.components].get(runtime.callback) === runtime) {
            this.ctx[Context.components].delete(runtime.callback)
          }
          this._bump()
          // `inertia` never rejects: `_reload` and `_unload` log their own work
          // errors, and `_updateState` logs `internal/status` listener errors.
          // A rejection here would mean the logger itself failed, so let it propagate.
          while (this.inertia) {
            await this.inertia
          }
          // Clear the failure only with the transition out of FAILED, so a snapshot read before it still has a reason.
          this._failure = undefined
        }
      }, 'ctx.use()')

      this._publishing = true
      try {
        // Publish only after the parent owns a fully assigned disposer. A
        // synchronous observer may dispose either this fiber or its parent.
        this.context.emit('internal/plugin', this)
      } catch (error) {
        // Publication failed synchronously. The disposer removes the child
        // from both the parent and runtime before control escapes.
        void Promise.resolve(this.dispose()).catch(reason => this.ctx.logger.error(reason))
        throw error
      }
      this._publishing = false

      // Keep the initial notification's historical PENDING view. The loader
      // may also extend `inject` in that notification, so resolve dependencies
      // only after publication and only if the parent is still live.
      if (!this.isDisposed && parent.fiber.isLive) {
        this._setInject(this._inject, Object.create(null))
        this._advance()
      }
    } else {
      this.id = 0
      this.ctx = this.context = parent
      this._state = FiberState.ACTIVE
      this.committed = this._staged
      this._runner = {
        epoch: 0,
        getOuterStack,
        execute: () => {},
        collect,
      }
      this.dispose = () => this.restart()
    }
  }

  /** The plugin's display name, inherited from the nearest named ancestor, else `'root'`. */
  get name() {
    let fiber: Fiber = this
    do {
      if (fiber.runtime?.name) return fiber.runtime.name
      fiber = fiber.parent.fiber
    } while (fiber !== fiber.parent.fiber)
    return 'root'
  }

  /**
   * `null` once permanent disposal starts, otherwise {@link Fiber.id}.
   * @deprecated Use `id` for identity and `isDisposed` for disposal.
   */
  get uid(): number | null {
    return this._disposed ? null : this.id
  }

  /** Normalized service declarations. After `internal/plugin`, use {@link Fiber.setInject} to replace them. */
  get inject() {
    return this._inject
  }

  /** Current lifecycle state; transitions emit `internal/status`. */
  get state() {
    return this._state
  }

  /**
   * Snapshot of the current lifecycle state of this fiber and its associated data.
   * A `PENDING` snapshot lists the unavailable required services in `inject`; `LOADING` and `UNLOADING`
   * carry the in-flight phase as `inertia` ({@link Fiber.inertia}); `ACTIVE` carries the instance of the
   * current execution of a class plugin as `value`; `FAILED` carries the failure as `reason`; `DISPOSED`
   * carries no data.
   */
  get snapshot(): Fiber.Snapshot<T> {
    const state = this.state
    switch (state) {
      case FiberState.PENDING: return { state, inject: Object.keys(this.inject).filter(name => !this._staged[name]) }
      case FiberState.LOADING: return { state, inertia: this.inertia! }
      case FiberState.ACTIVE: return { state, value: this._instance as T }
      case FiberState.FAILED: return { state, reason: this._failure!.reason }
      case FiberState.UNLOADING: return { state, inertia: this.inertia! }
      case FiberState.DISPOSED: return { state }
    }
  }

  /** The in-flight load/unload transition, if one is currently running. */
  get inertia() {
    return this._inertia
  }

  /** Whether this fiber accepts new effects and tasks (LOADING or ACTIVE). */
  get isLive() {
    return this.state === FiberState.LOADING || this.state === FiberState.ACTIVE
  }

  /** Whether this fiber provides its services (ACTIVE). */
  get isReady() {
    return this.state === FiberState.ACTIVE
  }

  /** Set as soon as permanent disposal starts, even while the fiber is still live. */
  get isDisposed() {
    return this._disposed
  }

  /** Throw `FiberError('NOT_LIVE')` if this fiber is not live. */
  assertLive(): void {
    if (!this.isLive) throw new FiberError('NOT_LIVE')
  }

  /**
   * Same as {@link Fiber.assertLive}.
   * @deprecated Use `assertLive()`.
   */
  assertActive(): void {
    this.assertLive()
  }

  /**
   * Wait for all in-flight lifecycle phases to finish and return the settled snapshot.
   * A pending fiber settles without waiting for missing services. Unlike {@link Fiber.then},
   * the returned promise resolves to the snapshot in every settled state without rejecting.
   *
   * @returns the snapshot of this fiber once no lifecycle phase is in flight.
   */
  async settle(): Promise<Fiber.Settled<T>> {
    while (this.inertia) {
      await this.inertia
    }
    return this.snapshot as Fiber.Settled<T>
  }

  /**
   * Wait until the fiber settles. An `ACTIVE` fiber calls `onFulfilled` with the class instance, or
   * `undefined` for other plugin shapes. A `FAILED` fiber calls `onRejected` with the original reason,
   * a `PENDING` fiber with a {@link FiberError} with code `PENDING`, and a `DISPOSED` fiber with a
   * {@link FiberError} with code `DISPOSED`.
   *
   * Unlike a `Promise`, `onFulfilled` receives a thenable instance as is without unwrapping it;
   * `await fiber` and {@link Fiber.then} without `onFulfilled` still unwrap it through `Promise` resolution.
   *
   * @param onFulfilled — called with the instance of an active fiber.
   * @param onRejected — called with the failure or the {@link FiberError} of an inactive fiber.
   * @returns a promise for the callback result.
   */
  then<R1 = T, R2 = never>(
    onFulfilled?: ((value: T) => R1) | null,
    onRejected?: ((reason: unknown) => R2) | null,
  ): Promise<Awaited<R1 | R2>> {
    return this.settle().then((settled) => {
      if (settled.state === FiberState.ACTIVE) {
        return onFulfilled ? onFulfilled(settled.value) : settled.value
      }
      const reason = settled.state === FiberState.FAILED
        ? settled.reason
        : settled.state === FiberState.PENDING
          ? new FiberError('PENDING', undefined, settled.inject)
          : new FiberError('DISPOSED')
      if (!onRejected) throw reason
      return onRejected(reason)
    }) as Promise<Awaited<R1 | R2>>
  }

  /**
   * Wait for all in-flight lifecycle phases to finish and rethrow the failure of a failed fiber.
   * Resolves without a value for pending, active and disposed fibers.
   *
   * @returns a promise resolving once the fiber settled.
   * @throws the config-validation or plugin-startup value that failed this fiber, unchanged.
   * @deprecated Use {@link Fiber.settle} or `await fiber` instead.
   */
  async await(): Promise<void> {
    const settled = await this.settle()
    if (settled.state === FiberState.FAILED) throw settled.reason
  }

  /**
   * Dispose and immediately reload this plugin with its current config.
   *
   * @returns a promise resolving once the reload settled.
   * @throws {FiberError} `DISPOSED` when the fiber is already disposed.
   */
  async restart() {
    const fiber = this.ctx.fiber
    if (fiber.isDisposed) throw new FiberError('DISPOSED')
    fiber._bump()
    const settled = await fiber.settle()
    if (settled.state === FiberState.FAILED) throw settled.reason
  }

  /** Raw input retained for the next activation, without evaluating expressions or validating it. */
  get rawConfig(): unknown {
    return this.ctx.fiber.config
  }

  /** Retain raw input without changing the running config or triggering an update. */
  set rawConfig(config: unknown) {
    this.ctx.fiber.config = config
    this.ctx.fiber._configRevision++
  }

  /**
   * The object passed to plugin activation or the latest successful update that retained the instance.
   * Candidate resolution does not publish it; volatile updates retain its references.
   * Undefined before activation and readable after unload; callers requiring a live instance check `state`.
   */
  get effectiveConfig(): unknown {
    return this.ctx.fiber._effectiveConfig
  }

  /**
   * Evaluate and validate a candidate using this fiber's `internal/config` hooks and runtime schema.
   * Does not publish the result, replace raw input, or commit running volatile references.
   * Required injections must be available when a hook uses them.
   * @param config Raw candidate input.
   * @returns The candidate's resolved config, retaining the schema's result identity.
   * @throws {ValidationError} when the runtime schema rejects the candidate; hook errors propagate.
   */
  resolveConfig(config: unknown): unknown {
    const fiber = this.ctx.fiber
    return fiber.context.waterfall('internal/config', fiber, () => config)
  }

  /**
   * Resolve a candidate, retain its raw config and apply it through the update waterfall.
   * @param config Raw config; pending fibers defer resolution until activation.
   * @param noSave Suppress the persistence notification when true.
   * @returns The awaited update/restart result, or undefined when a synchronous listener handles it.
   * @throws {ValidationError} when an active fiber's candidate is invalid.
   */
  update(config: any, noSave = false): Awaitable<void> {
    const fiber = this.ctx.fiber
    if (fiber.isDisposed) throw new FiberError('DISPOSED')
    const loaded = !!fiber.committed && !fiber._failure && fiber._hasAllServices()
    const resolved = loaded ? fiber.resolveConfig(config) : undefined
    if (!noSave) fiber.context.emit('internal/commit', fiber, config)
    fiber.config = config
    fiber._failure = undefined
    const configRevision = ++fiber._configRevision
    const epoch = fiber._runner.epoch
    let restarted = false
    const restart = () => {
      restarted = true
      return fiber.restart()
    }
    const publish = () => {
      if (!restarted && !fiber.isDisposed && fiber._configRevision === configRevision
        && fiber._runner.epoch === epoch && fiber.isLive) {
        fiber._effectiveConfig = resolved
      }
    }
    const result = loaded
      ? fiber.context.waterfall(fiber, 'internal/update', resolved, restart)
      : restart()
    // a listener may veto the restart, in which case there is nothing to await
    if (result === undefined) {
      publish()
      return
    }
    const task = Promise.resolve(result).then(publish)
    // the failure is already reported by the fiber, so mark it handled here:
    // a caller that drops the result cannot turn it into an unhandled
    // rejection, while `await update()` still observes it
    task.catch(() => {})
    return task
  }

  /**
   * Replace this fiber's required services. Removing dependencies keeps the execution
   * if the remaining bindings are unchanged. New or changed bindings require a reload.
   * A failed fiber stays failed. Use {@link Fiber.settle} to wait for the transition.
   *
   * @param inject — the complete replacement declaration, including interception metadata.
   * @throws {FiberError} `DISPOSED` once disposal starts.
   */
  setInject(inject: Inject): void {
    const fiber = this.ctx.fiber
    if (fiber.isDisposed) throw new FiberError('DISPOSED')
    const resolved = Inject.resolve(inject)
    if (fiber._publishing) {
      fiber._inject = resolved
      return
    }
    fiber._setInject(resolved)
    fiber._advance()
  }

  /** Invalidate the current execution and advance the lifecycle. */
  private _bump() {
    const oldEpoch = this._runner.epoch++
    this._advance(oldEpoch)
  }

  /** Advance the lifecycle unless a phase is already in progress. */
  private _advance(epoch = this._runner.epoch) {
    if (this._publishing && !this.isDisposed) return
    // A held service can recover before the load commits. Only an explicit
    // restart or disposal invalidates the execution while it is loading.
    if (this._inertia) return
    if (this.committed) {
      this._advanceActive(epoch)
    } else {
      this._advanceInactive()
    }
  }

  /** Advance the lifecycle with an existing execution. */
  private _advanceActive(epoch: number) {
    if (this._runner.epoch !== epoch || this._failure || !this._committable()) {
      this._updateState(() => {
        this._inertia = this._unload()
        return FiberState.UNLOADING
      })
    } else {
      this._commit(this._staged)
      this._updateState(() => { this._inertia = undefined })
    }
  }

  private _advanceInactive() {
    if (!this.isDisposed && !this._failure && this._committable()) {
      this._commit(this._staged)
      this._updateState(() => {
        this._inertia = this._reload()
        return FiberState.LOADING
      })
    } else {
      this._updateState(() => { this._inertia = undefined })
    }
  }

  private _updateState(callback: () => void | FiberState) {
    const oldState = this.state
    const wasReady = this.isReady
    this._state = callback() ?? this._getState()
    if (oldState === this.state) return
    // Abort listeners must not change the state, so the transition can abort before it is published.
    if (this.state === FiberState.UNLOADING) this._controller?.abort()
    // FIXME internal/fiber-info
    // a listener cannot interrupt the transition that published the state
    try {
      this.context.emit('internal/status', this, oldState)
    } catch (error) {
      this.ctx.logger.error(formatError(error, this._runner.getOuterStack))
    }

    if (wasReady === this.isReady) return
    for (const impl of this.provisions) {
      if (this.ctx[Context.services].store[impl.isolate] !== impl) continue
      // as with `internal/status`, an `internal/service` listener cannot interrupt the transition or later notifications
      try {
        this.ctx.isolate(impl.name, impl.isolate)[symbols.services].notify([impl.name])
      } catch (error) {
        this.ctx.logger.error(formatError(error, this._runner.getOuterStack))
      }
    }
  }

  private _getState() {
    if (this.isDisposed) return FiberState.DISPOSED
    if (this._failure) return FiberState.FAILED
    if (this.committed) return FiberState.ACTIVE
    return FiberState.PENDING
  }

  private async _reload() {
    // A dependency-driven reload also invalidates retained-instance config updates.
    const oldEpoch = ++this._runner.epoch
    try {
      await Promise.resolve()
      if (this._runner.epoch === oldEpoch) {
        await this._execute(this._runner)
      }
    } catch (reason) {
      this.ctx.logger.error(formatError(reason, this._runner.getOuterStack))
      // A superseded load still needs cleanup, but cannot fail the new target.
      if (this._runner.epoch === oldEpoch) {
        this._failure = { reason }
      }
    }
    this._advanceActive(oldEpoch)
  }

  private async _unload() {
    this._instance = undefined
    // A task callback can start unloading before its promise has been registered.
    if (this._tasks || this._controller) await Promise.resolve()
    const tasks = this._tasks
    this._tasks = undefined
    this._controller = undefined
    // Dependents are notified when this fiber leaves ACTIVE, but may still
    // access its services during their own teardown, so the effects of this
    // fiber are only disposed after every dependent has unloaded.
    while ([...this.provisions].some(impl => impl.dependents.size)) {
      await new Promise<void>((resolve) => this._release = resolve)
    }
    this._release = undefined
    // Tasks may still use the effects and required services of this fiber.
    // No task is registered once the fiber stops running, so the set only shrinks.
    if (tasks) await Promise.allSettled(tasks)
    await Promise.all(this._disposables.clear().map(async (dispose) => {
      try {
        await composeError(async (info) => {
          await Promise.resolve()
          info.error = new Error()
          await runDisposable(dispose)
        }, this._runner.getOuterStack)
      } catch (reason) {
        this.ctx.logger.error(formatError(reason, this._runner.getOuterStack))
      }
    }))
    this._commit(undefined)
    this._advanceInactive()
  }

  private _setInject(inject: Dict, prevInject = this._inject) {
    this._inject = inject
    const services = this.ctx[symbols.services]
    for (const name in prevInject) {
      if (!(name in inject)) services._untrack(this, name)
    }
    this._staged = Object.create(null)
    for (const name in inject) {
      if (!(name in prevInject)) services._track(this, name)
    }
    for (const name in inject) this._stage(name)
  }

  /** @internal */
  _notifyInject(names: readonly string[], filter: (ctx: Context, name: string) => boolean) {
    if (this.isDisposed) return
    let changed = false
    for (const name of names) {
      if (!(name in this._inject) || !filter(this.ctx, name)) continue
      if (this._stage(name)) changed = true
    }
    if (changed) this._advance()
  }

  /** @internal Stage a binding without advancing during a combined Loader context/config edit. */
  _stage(name: string) {
    const impl = this._resolveImpl(name)
    if (impl === this._staged[name]) return false
    if (this._staged === this.committed) {
      this._staged = Object.assign(Object.create(null), this._staged)
    }
    if (impl) this._staged[name] = impl
    else delete this._staged[name]
    return true
  }

  private _resolveImpl(name: string) {
    const impl = this.ctx[symbols.services]._getImpl(name, true)
    if (!impl) return
    try {
      if (impl.check && !impl.check.call(getTraceable(this.ctx, impl.value))) return
    } catch (error) {
      impl.ctx.logger.error(error)
      return
    }
    return impl
  }

  private _hasAllServices() {
    for (const name in this._inject) {
      if (!this._staged[name]) return false
    }
    return true
  }

  // An existing execution can only commit a subset of its current bindings.
  private _committable() {
    if (this._staged === this.committed) return true
    if (!this.committed) return this._hasAllServices()
    for (const name in this._inject) {
      if (!this._staged[name] || this.committed[name] !== this._staged[name]) return false
    }
    return true
  }

  private _commit(next: Readonly<Dict<Impl>> | undefined) {
    const prev = this.committed
    if (prev === next) return
    this.committed = next
    for (const name in prev) {
      const impl = prev[name]
      if (next?.[name] === impl) continue
      if (!impl.dependents.delete(this) || impl.dependents.size) continue
      impl.release?.()
      impl.ctx.fiber._release?.()
    }
    // Only a new execution can acquire implementations.
    if (prev) return
    for (const name in next) {
      const impl = next[name]
      if (impl.ctx.fiber !== this) impl.dependents.add(this)
    }
  }

  /**
   * Register a cleanup-aware effect on this fiber.
   *
   * `execute` runs immediately; the disposers it produces are collected and
   * run (in reverse order) either when the returned disposer is called or
   * when the fiber unloads, whichever comes first. Calling the disposer twice
   * is a no-op. Throws `FiberError('NOT_LIVE')` if the fiber is
   * not live, and `TypeError` if `execute` returns an invalid shape.
   *
   * @param execute — the effect body; see {@link Effect} for accepted shapes.
   * @param label — effect label shown in `getEffects()` diagnostics.
   * @returns a disposer that tears the effect down and settles once done.
   */
  effect(execute: () => SyncEffect, label?: string): Disposable<Promise<void>>
  /** Same as above for async effects; the disposer is also awaitable. */
  effect(execute: () => Effect, label?: string): AsyncDisposable<Promise<void>>
  effect(execute: () => Effect, label = 'anonymous'): any {
    this.assertLive()

    const disposables: Disposable[] = []
    let disposing = false
    let disposalTask: void | Promise<void>
    const dispose = () => {
      if (disposing) return disposalTask
      disposing = true
      let task!: void | Promise<void>
      for (const disposable of disposables.splice(0).reverse()) {
        if (task) {
          task = task.then(() => runDisposable(disposable))
        } else {
          const result = runDisposable(disposable)
          if (isObject(result) && 'then' in result) {
            task = result as any
          }
        }
      }
      return disposalTask = task
    }

    const meta: EffectMeta = { label, children: [] }
    const runner: EffectRunner<boolean> = {
      execute,
      epoch: true,
      collect: (dispose) => {
        disposables.push(dispose)
        this._disposables.delete(dispose)
        if (dispose[symbols.effect]) {
          meta.children.push(dispose[symbols.effect])
        }
      },
      getOuterStack: buildOuterStack(),
    }

    let task: void | Promise<void>
    let executing = true
    let resolveSetup: (() => void) | undefined
    let rejectSetup: ((reason: unknown) => void) | undefined
    let setupBarrier: Promise<void> | undefined
    let setupFailed = false
    let inFlight: void | Promise<void>
    let removeWrapper = () => false

    const waitForSetup = () => {
      setupBarrier ??= new Promise<void>((resolve, reject) => {
        resolveSetup = resolve
        rejectSetup = reject
      })
      return setupBarrier
    }

    const disposeAfter = (setup: PromiseLike<void>) => {
      return Promise.resolve(setup).then(
        () => dispose(),
        async (reason) => {
          await dispose()
          throw reason
        },
      )
    }

    const finalizeDisposal = (callback: () => void | Promise<void>) => {
      let result: void | Promise<void>
      try {
        result = callback()
      } catch (error) {
        removeWrapper()
        throw error
      }
      if (isObject(result) && 'then' in result) {
        const pending = Promise.resolve(result).finally(() => {
          removeWrapper()
          if (inFlight === pending) inFlight = undefined
        })
        return inFlight = pending
      }
      removeWrapper()
      return result
    }

    const wrapper = defineProperty(() => {
      // A synchronous setup failure can race an owner unload that already
      // captured this wrapper but has not invoked it yet. The failed effect is
      // never returned publicly, so let that internal caller await rollback.
      if (!runner.epoch) return setupFailed ? inFlight : undefined
      runner.epoch = false
      return finalizeDisposal(() => {
        if (executing) return disposeAfter(waitForSetup())
        return task ? disposeAfter(task) : dispose()
      })
    }, symbols.effect, meta) as AsyncDisposable
    effectInertia.set(wrapper, () => inFlight)

    // Make the effect visible to a reentrant owner unload before execute()
    // runs any plugin code. Async teardown stays owner-visible until it
    // settles, allowing an outer effect to join cleanup another caller began.
    removeWrapper = this._disposables.push(wrapper)
    try {
      task = this._execute(runner)
    } catch (reason) {
      executing = false
      setupFailed = true
      runner.epoch = false
      let cleanup: void | Promise<void>
      try {
        cleanup = finalizeDisposal(dispose)
      } finally {
        rejectSetup?.(reason)
      }
      if (isObject(cleanup) && 'then' in cleanup) {
        cleanup.catch(error => this.ctx.logger.error(error))
      }
      throw reason
    }
    executing = false
    if (setupBarrier) {
      Promise.resolve(task).then(resolveSetup, rejectSetup)
    }

    // prevent unhandled rejection — both from `task` itself and from the
    // disposer chain if it fails to settle cleanly.
    task?.catch(() => {
      if (!runner.epoch) return dispose()
      return finalizeDisposal(dispose)
    }).catch((error) => this.ctx.logger.error(error))

    const disposeAsync = () => {
      if (!runner.epoch) return
      runner.epoch = false
      return finalizeDisposal(dispose)
    }
    wrapper.then = async (onFulfilled, onRejected) => {
      return Promise.resolve(task)
        .then(() => disposeAsync)
        .then(onFulfilled, onRejected)
    }
    return wrapper
  }

  /**
   * Return metadata for currently registered effects.
   *
   * @returns one {@link EffectMeta} tree per labeled live effect.
   */
  getEffects() {
    return [...this._disposables]
      .map<EffectMeta>(dispose => dispose[symbols.effect])
      .filter(Boolean)
  }

  private _execute<T>(runner: EffectRunner<T>) {
    const oldEpoch = runner.epoch
    return composeError((info) => {
      const safeCollect = (dispose: void | Disposable) => {
        if (typeof dispose === 'function') {
          runner.collect(dispose)
        } else if (!isNullable(dispose)) {
          throw new TypeError('Invalid effect')
        }
      }
      const effect: Effect = runner.execute.call(this)
      if (typeof effect === 'function') {
        return runner.collect(effect)
      } else if (isNullable(effect)) {
        // return
      } else if (!isObject(effect)) {
        throw new TypeError('Invalid effect')
      } else if ('then' in effect) {
        return effect.then(safeCollect)
      } else if (Symbol.iterator in effect) {
        info.error = new Error()
        const iter = effect[Symbol.iterator]()
        while (true) {
          const result = iter.next()
          safeCollect(result.value)
          if (result.done) return
        }
      } else if (Symbol.asyncIterator in effect) {
        const iter = effect[Symbol.asyncIterator]()
        return (async () => {
          // force async stack trace
          await Promise.resolve()
          info.error = new Error()
          while (true) {
            if (runner.epoch !== oldEpoch) return
            const result = await iter.next()
            safeCollect(result.value)
            if (result.done) return
          }
        })()
      } else {
        throw new TypeError('Invalid effect')
      }
    }, runner.getOuterStack)
  }

  /**
   * Abort signal for the current execution of this fiber, or an already-aborted signal when not live.
   *
   * It aborts synchronously when the fiber starts unloading.
   * Abort listeners must not change the fiber's state.
   */
  get signal(): AbortSignal {
    const fiber = this.ctx.fiber
    if (!fiber.isLive) return AbortSignal.abort()
    return (fiber._controller ??= new AbortController()).signal
  }

  /**
   * Run `callback` as an active task on this fiber, delaying effect disposal during unloading until the task settles.
   *
   * @param callback — the task body, invoked immediately.
   * @returns a promise for the task's result.
   * @throws {FiberError} `NOT_LIVE` when the fiber is not live.
   */
  task<T>(callback: () => Awaitable<T>): Promise<T> {
    const fiber = this.ctx.fiber
    fiber.assertLive()
    const tasks = fiber._tasks ??= new Set()
    const promise = Promise.resolve(callback()).finally(() => tasks.delete(promise))
    tasks.add(promise)
    return promise
  }
}
