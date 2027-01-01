import { defineProperty, isNullable } from '@deepseek-ai/cosmokit'
import type { Dict } from '@deepseek-ai/cosmokit'
import { Context } from './context.ts'
import { getTraceable, normalizeServiceName, symbols, withProps } from './utils.ts'
import { Fiber } from './fiber.ts'

declare module './context.ts' {
  interface Context {
    /**
     * Get a service value without requiring `inject`.
     *
     * Returns `undefined` when no fiber provides the service in the current isolation realm. An implementation from a provider that is not ready (`fiber.isReady` is false) is still returned when the calling fiber or one of its ancestors provides it, or when the calling code has the service injected.
     *
     * @param name — the service name.
     * @returns the service value, or `undefined` when not available.
     */
    get<K extends string & keyof this>(name: K): undefined | this[K]
    /** Same as above for service names outside the typed `Context` surface. */
    get(name: string): any
    /**
     * Overwrite a provided service's value.
     *
     * Only the fiber that provided the service may set it; setting an
     * unprovided name throws.
     *
     * @param name — the service name.
     * @param value — the new service value.
     */
    set<K extends string & keyof this>(name: K, value: undefined | this[K]): void
    /** Same as above for service names outside the typed `Context` surface. */
    set(name: string, value: any): void
    /**
     * Register a service implementation owned by the current fiber.
     *
     * The service becomes visible to dependents in the same isolation scope
     * once the fiber is active; it is unregistered (waking dependents) when
     * the returned disposer runs or the fiber unloads. Throws if the name is
     * already provided in this scope or declared as an accessor.
     *
     * @param name — the service name.
     * @param value — the service value.
     * @returns a disposer that unregisters the service.
     */
    provide<K extends string & keyof this>(name: K, value: undefined | this[K]): () => void
    /** Same as above for service names outside the typed `Context` surface. */
    provide(name: string, value?: any): () => void
  }
}

// Construct the native error thrown by a failed access from its placeholder.
// This function must be called directly in a proxy trap,
// so that the second and third lines of the stack are this function and the trap.
function enhanceAccessError(placeholder: Error) {
  const error = new Error(placeholder.message)
  const lines = error.stack!.split('\n')
  lines.splice(0, 3, `Error: ${error.message}`)
  error.stack = lines.join('\n')
  return error
}

// An access creates this placeholder before its outcome is known, since capturing a stack is costly.
function createAccessError(message: string): Error {
  const error = Object.create(Error.prototype)
  error.message = message
  return error
}

const RESERVED_WORDS = ['prototype', 'then']

// symbol-keyed properties whose values are traced like string-keyed ones
const INTERNAL_SERVICES: (string | symbol)[] = [symbols.services, symbols.components]

// - is a symbol
// - is a reserved word (prototype, then)
// - is a number string (0, 1, 2, ...)
// - starts with `_`
function isSpecialProperty(prop: string | symbol): prop is symbol {
  return typeof prop === 'symbol'
    || RESERVED_WORDS.includes(prop)
    || parseInt(prop).toString() === prop
    || prop.startsWith('_')
}

/** Proxy handler for a `namespace` accessor: maps each property to a prefixed service key. */
class NamespaceHandler implements ProxyHandler<object> {
  constructor(private ctx: Context, private prefix: string) {}

  get(target: object, prop: string | symbol) {
    if (prop === symbols.original) return target
    if (isSpecialProperty(prop)) return Reflect.get(target, prop)
    return Reflect.get(this.ctx, this.prefix + prop)
  }

  set(target: object, prop: string | symbol, value: any) {
    if (isSpecialProperty(prop)) return false
    return Reflect.set(this.ctx, this.prefix + prop, value)
  }

  has(target: object, prop: string | symbol) {
    if (isSpecialProperty(prop)) return Reflect.has(target, prop)
    return Reflect.has(this.ctx, this.prefix + prop)
  }
}

/** Context property definition known by the service registry. */
export type Property = Property.Service | Property.Accessor

/** Property definition variants understood by `ServiceRegistry`. */
export namespace Property {
  /** Service property backed by a provided implementation. */
  export interface Service {
    /** Discriminator. */
    type: 'service'
  }

  /** Computed context property backed by custom get/set hooks. */
  export interface Accessor {
    /** Discriminator. */
    type: 'accessor'
    /** Compute the property value; throwing `error`, a stack-less placeholder, makes the access throw a native `Error` with its message and the caller stack. */
    get: (this: Context, receiver: any, error: Error) => any
    /** Optional setter; return `false` to reject the write. Throwing `error`, the same placeholder as `get` receives, throws a native `Error` at the caller. */
    set?: (this: Context, value: any, receiver: any, error: Error) => boolean
  }
}

/** Concrete service implementation record stored in the service registry. */
export interface Impl {
  /** Unique identity of this provision. */
  uid: number
  /** The service name. */
  name: string
  /** The providing context, including its service isolation. */
  ctx: Context
  /** Fibers retaining this implementation until their teardown finishes. */
  dependents: Set<Fiber>
  /** Wake a provision disposer after its final dependent unloads. */
  release?: () => void
  /** The current service value. */
  value?: any
  /** Optional availability predicate consulted before dependents may load. */
  check?: () => boolean
  // Actual isolation symbol; may differ from the provider context after a blocked move.
  isolate: symbol
}

/**
 * Resolve an access to service `name` from the def site `ctx` by walking up its fibers.
 * A fiber with an execution declares the names in its committed view; otherwise, the names in its `inject`.
 *
 * - `{ impl }`: a fiber provides the impl itself in the same isolation.
 * - `{ fiber, impl }`: the impl comes from the committed view of `fiber`.
 * - `{ fiber }`: `fiber` declares the service but has no execution.
 * - `undefined`: no fiber declares the service, or the walk reaches a context that isolates `name` again.
 *
 * @param ctx — the def-site context of the access.
 * @param name — the service name being accessed.
 * @returns the declaring fiber and the impl the access reaches, or `undefined`.
 */
export function locate(ctx: Context, name: string): { fiber?: Fiber; impl?: Impl } | undefined {
  name = normalizeServiceName(name)
  const key = ctx[symbols.isolate][name]
  let table = ctx[symbols.isolate]
  let fiber = ctx.fiber
  while (true) {
    let impl: Impl | undefined
    for (const provision of fiber.provisions) {
      if (provision.name === name && provision.ctx[symbols.isolate][name] === key) impl = provision
    }
    if (impl) return { impl }
    while (table !== fiber.ctx[symbols.isolate]) {
      if (!table || Object.hasOwn(table, name)) return
      table = Object.getPrototypeOf(table)
    }
    // The next execution's `inject` may already differ while this one unloads.
    const committed = fiber.committed
    if (name in (committed ?? fiber.inject)) return { fiber, impl: committed?.[name] }
    if (!fiber.runtime) return
    fiber = fiber.parent.fiber
  }
}

/**
 * Service registry installed as `ctx[Context.services]`.
 *
 * This service powers the context proxy, service registration, accessors, and
 * the mixins that expose core service methods directly on `ctx`.
 */
export class ServiceRegistry {
  /** Proxy traps implementing service resolution for every context object. */
  static handler: ProxyHandler<Context> = {
    get: (target, prop, ctx: Context) => {
      if (INTERNAL_SERVICES.includes(prop)) {
        return getTraceable(ctx, Reflect.get(target, prop, ctx))
      }
      if (isSpecialProperty(prop)) {
        return Reflect.get(target, prop, ctx)
      }
      if (Reflect.has(target, prop)) {
        return getTraceable(ctx, Reflect.get(target, prop, ctx))
      }

      const name = normalizeServiceName(prop)
      const error = createAccessError(`cannot get property "${name}" without inject`)

      try {
        const def = target[symbols.services].props[name]
        if (def?.type === 'accessor') {
          return def.get.call(ctx, ctx[symbols.receiver], error)
        }

        // a fiber-less def site cannot declare `inject` at all, so it keeps the unchecked root access.
        const defSite = (ctx[symbols.shadow] as Context | undefined) ?? ctx
        if (!defSite.fiber.runtime) return getTraceable(ctx, ctx[symbols.services]._getImpl(name, false)?.value)
        return ctx.events.waterfall('internal/get', ctx, name, error, () => {
          const result = locate(defSite, name)
          if (!result) throw error
          if (result.impl) return getTraceable(ctx, result.impl.value)
          error.message = `cannot get required service "${name}" in inactive context`
          throw error
        })
      } catch (e: any) {
        throw e === error ? enhanceAccessError(e) : e
      }
    },

    set: (target, prop, value, ctx: Context) => {
      if (isSpecialProperty(prop)) {
        return Reflect.set(target, prop, value, ctx)
      }

      const name = normalizeServiceName(prop)
      const error = createAccessError(`cannot set property "${name}" without provide`)
      const def = target[symbols.services].props[name]
      if (!def) {
        if (!ctx.fiber.runtime) return Reflect.set(target, prop, value, ctx)
        throw enhanceAccessError(error)
      }

      try {
        if (def.type === 'accessor') {
          if (!def.set) return false
          return def.set.call(ctx, value, ctx[symbols.receiver], error)
        }

        return ctx.events.waterfall('internal/set', ctx, name, value, error, () => {
          return ctx[symbols.services].set(name, value, error)
        })
      } catch (e: any) {
        throw e === error ? enhanceAccessError(e) : e
      }
    },

    has: (target, prop) => {
      if (isSpecialProperty(prop)) {
        return Reflect.has(target, prop)
      }
      if (Reflect.has(target, prop)) return true
      return !!target[symbols.services].props[normalizeServiceName(prop)]
    },
  }

  /** Service implementations, keyed by isolation label. */
  public store: Dict<Impl, symbol> = Object.create(null)
  /** Declared context properties (services and accessors), by name. */
  public props: Dict<Property> = Object.create(null)
  private _implCounter = 0
  /** Fibers indexed by declaration, including those still waiting for a provider. */
  private readonly _dependents: Dict<Set<Fiber>> = Object.create(null)

  constructor(public ctx: Context) {
    defineProperty(this, symbols.tracker, {
      property: 'ctx',
      noShadow: true,
    })

    this.mixin(symbols.services, ['get', 'set', 'provide'])
    this.mixin('fiber', ['runtime', 'effect'])
    this.mixin(symbols.components, ['inject', 'use', 'plugin'])
    this.mixin('events', ['on', 'once', 'parallel', 'emit', 'serial', 'bail', 'waterfall'])
  }

  /**
   * Get a service value without requiring `inject`.
   *
   * Returns `undefined` when no fiber provides the service in the current isolation realm. An implementation from a provider that is not ready (`fiber.isReady` is false) is still returned when the calling fiber or one of its ancestors provides it, or when the calling code has the service injected.
   *
   * @param name — the service name.
   * @returns the service value, or `undefined` when not available.
   */
  get(name: string) {
    const impl = this._getImpl(name, false)
    if (!impl) return
    const defSite: Context = this[symbols.caller] ?? this.ctx
    if (!impl.ctx.fiber.isReady) {
      if (locate(defSite, name)?.impl !== impl) return
    }
    // trace the value with the same def site as a property read, which a service method reaches through a shadow
    const ctx = defSite === this.ctx ? this.ctx : this.ctx.extend({ [symbols.shadow]: defSite })
    return getTraceable(ctx, impl.value)
  }

  _getImpl(name: string, strict = true) {
    name = normalizeServiceName(name)
    const key = this.ctx[symbols.isolate][name]
    const impl = key && this.store[key]
    if (!impl) return
    if (strict && !impl.ctx.fiber.isReady) return
    return impl
  }

  /**
   * Overwrite a provided service's value.
   *
   * @param name — the service name.
   * @param value — the new service value.
   * @param error — the context proxy's stack-less access-failure placeholder; unused.
   * @returns `true` on success.
   * @throws when `name` was never provided, or was provided by another fiber.
   */
  set(name: string, value: any, error?: Error) {
    name = normalizeServiceName(name)
    const key = this.ctx[symbols.isolate][name]
    const impl = this.store[key]
    if (!impl) {
      throw new Error(`cannot set property "${name}" without provide`)
    }
    if (impl.ctx.fiber !== this.ctx.fiber) {
      throw new Error(`cannot set property "${name}" in multiple fibers`)
    }
    impl.value = value
    return true
  }

  /**
   * Register a service implementation owned by the current fiber.
   *
   * See the `ctx.provide()` overload above for the full contract.
   *
   * @param name — the service name.
   * @param value — the service value.
   * @param check — optional availability predicate for dependents.
   * @returns a disposer that unregisters the service.
   */
  provide(name: string, value?: any, check?: () => boolean) {
    name = normalizeServiceName(name)
    return this.ctx.fiber.effect(() => {
      if (!this.props[name]) {
        this.props[name] ??= { type: 'service' }
      } else if (this.props[name].type !== 'service') {
        throw new Error(`property "${name}" is already declared as ${this.props[name].type}`)
      }
      this.props[name] = { type: 'service' }

      this.ctx[symbols.root][symbols.isolate][name] ??= Symbol(name)
      const key = this.ctx[symbols.isolate][name]
      const impl: Impl = { uid: ++this._implCounter, name, value, ctx: this.ctx, check, isolate: key, dependents: new Set() }
      if (this.store[key]) {
        throw new Error(`service "${name}" has been registered at <${this.store[key].ctx.fiber.name}>`)
      }
      this.store[key] = impl
      this.ctx.fiber.provisions.add(impl)
      if (this.ctx.fiber.isReady) {
        this.notify([name])
      }
      return async () => {
        if (this.store[impl.isolate] === impl) delete this.store[impl.isolate]
        this.ctx.isolate(name, impl.isolate)[symbols.services].notify([name])
        // Retired bindings cannot gain new dependents. Wait only for their
        // cleanup, even if a fiber has left the registry or starts a new load.
        // Yield even without direct dependents so child cleanup can still
        // access the inherited service before its provision is removed.
        await new Promise<void>((resolve) => {
          impl.release = resolve
          if (!impl.dependents.size) resolve()
        })
        impl.release = undefined
        // ensure self access before dependencies cleanup
        this.ctx.fiber.provisions.delete(impl)
      }
    }, `ctx.provide(${JSON.stringify(name)})`)
  }

  /**
   * Re-evaluate every fiber that requires one of the given services.
   *
   * @param names — the service names that changed.
   * @param filter — restricts notification to matching isolation scopes.
   */
  notify(names: string[], filter = (ctx: Context, name: string) => ctx[symbols.isolate][name] === this.ctx[symbols.isolate][name]) {
    names = names.map(normalizeServiceName)
    // A refresh can synchronously add or remove declarations.
    const fibers = new Set<Fiber>()
    for (const name of names) {
      for (const fiber of this._dependents[name] ?? []) fibers.add(fiber)
    }
    for (const fiber of fibers) fiber._notifyInject(names, filter)
    for (const name of names) {
      const self: Context = Object.create(this.ctx)
      self[symbols.filter] = (target: Context) => filter(target, name)
      this.ctx.events.emit(self, 'internal/service', name, this._getImpl(name, false)?.value)
    }
  }

  /** @internal */
  _track(fiber: Fiber, name: string) {
    (this._dependents[name] ??= new Set()).add(fiber)
  }

  /** @internal */
  _untrack(fiber: Fiber, name: string) {
    const fibers = this._dependents[name]
    if (fibers?.delete(fiber) && !fibers.size) delete this._dependents[name]
  }

  /**
   * Define a computed context property backed by get/set hooks.
   *
   * @param name — the context property name.
   * @param options — the `get` hook and optional `set` hook.
   * @returns a disposer that removes the accessor.
   */
  accessor(name: string, options: Omit<Property.Accessor, 'type'>) {
    name = normalizeServiceName(name)
    return this.ctx.fiber.effect(() => {
      if (name in this.props) {
        throw new Error(`property "${name}" is already declared as ${this.props[name].type}`)
      }
      this.props[name] = { type: 'accessor', ...options }
      return () => delete this.props[name]
    }, `ctx.accessor(${JSON.stringify(name)})`)
  }

  /**
   * Expose `name:key` as `ctx[name][key]` in the accessing context.
   *
   * @param name — the namespace prefix.
   * @returns a disposer removing the namespace accessor.
   */
  namespace(name: string) {
    const target = Object.freeze(Object.create(null))
    const prefix = name + ':'
    return this.accessor(name, {
      get() { return new Proxy(target, new NamespaceHandler(this, prefix)) },
    })
  }

  /**
   * Expose selected members of a service directly on `ctx`.
   *
   * Each mixed-in key becomes an accessor that forwards to the service
   * (binding methods to it), so e.g. `ctx.on` forwards to `ctx.events.on`.
   * Mixins are removed when the current fiber unloads.
   *
   * @param source — a context property name or a source object.
   * @param mixins — keys to forward, or a source-key → ctx-key map.
   * @returns a disposer that removes all created accessors.
   */
  mixin(source: any, mixins: string[] | Dict<string>) {
    const self = this
    return this.ctx.fiber.effect(function* () {
      const entries = Array.isArray(mixins) ? mixins.map(key => [key, key]) : Object.entries(mixins)
      const getTarget = (ctx: Context, error: Error) => {
        // TODO enhance error message
        return ctx[source]
      }
      for (const [key, value] of entries) {
        yield self.accessor(value, {
          get(receiver, error) {
            const service = getTarget(this, error)
            if (isNullable(service)) return service
            const mixin = receiver ? withProps(receiver, service) : service
            const value = Reflect.get(service, key, mixin)
            if (typeof value !== 'function') return value
            return value.bind(mixin ?? service)
          },
          set(value, receiver, error) {
            const service = getTarget(this, error)
            const mixin = receiver ? withProps(receiver, service) : service
            return Reflect.set(service, key, value, mixin)
          },
        })
      }
    }, `ctx.mixin(${typeof source === 'symbol' ? source.toString() : JSON.stringify(source)})`)
  }

  /**
   * Attach this context's tracing wrapper to a value.
   *
   * @param value — the value to wrap.
   * @returns the traceable wrapper (or the value itself when not applicable).
   */
  trace<T>(value: T) {
    return getTraceable(this.ctx, value)
  }

  /**
   * Wrap a callback so calls trace `this` and arguments to this context.
   *
   * @param callback — the function to wrap.
   * @returns a proxy delegating to `callback` with traced values.
   */
  bind<T extends Function>(callback: T) {
    return new Proxy(callback, {
      apply: (target, thisArg, args) => {
        return Reflect.apply(target, this.trace(thisArg), args.map(arg => this.trace(arg)))
      },
      construct: (target, args, newTarget) => {
        return Reflect.construct(target, args.map(arg => this.trace(arg)), newTarget)
      },
    })
  }
}
