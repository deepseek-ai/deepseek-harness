import type { Dict } from '@deepseek-ai/cosmokit'
import { EventsService } from './events.ts'
import { LoggerService } from './logger.ts'
import { ServiceRegistry, type Property } from './reflect.ts'
import { ComponentRegistry, type InjectKey } from './registry.ts'
import { getTraceable, normalizeServiceName, symbols } from './utils.ts'
import { Fiber } from './fiber.ts'

/**
 * The properties `N:foo` of `C`, exposed as the properties `foo` of an object.
 * Properties whose remaining names contain a colon are excluded.
 */
export type Namespace<C, N extends string> = {
  [K in keyof C as K extends `${N}:${infer R}` ? R extends `${string}:${string}` ? never : R : never]: C[K]
}

/**
 * Public shape of a Cordis context.
 *
 * The concrete `Context` class is proxied at runtime, so this interface is
 * augmented by core services and plugins to describe the properties that may
 * be read from `ctx`.
 */
export interface Context {
  /** The root context of the application; every child context shares it. */
  [symbols.root]: this
  /** Isolation map: service name → scope label. Lookups for a name resolve within its label. */
  [symbols.isolate]: Dict<symbol>
  /** Intercept map: service name → intercept metadata merged into that service's resolved metadata. */
  [symbols.intercept]: Dict
  /** Service registry backing the context proxy. */
  [symbols.services]: ServiceRegistry
  /** Component registry. */
  [symbols.components]: ComponentRegistry
  /** Base URL used to resolve relative plugin/module specifiers, if the runtime sets one. */
  baseUrl?: string | undefined
  /** The event bus. Its methods are also mixed onto `ctx` (`ctx.on`, `ctx.emit`, ...). */
  events: EventsService
  /** The logging service. Call `ctx.logger(name)` for a named logger. */
  logger: LoggerService
  /** Namespace accessor exposing `std:*` services as `ctx.std.*`. */
  std: Namespace<this, 'std'>
}

/**
 * Root and child dependency containers for Cordis plugins.
 *
 * A context is a proxy: normal property reads go through the service resolver,
 * while `extend()`, `isolate()`, and `intercept()` create scoped child
 * contexts without mutating their parent.
 */
export class Context {
  /** Symbol key of the root context: `ctx[Context.root]` is the application's root context, shared by every child context. */
  static readonly root: unique symbol = symbols.root
  /** Symbol key under which a disposer exposes its {@link EffectMeta} diagnostics tree. */
  static readonly effect: unique symbol = symbols.effect
  /** Symbol key for a context's listener filter, consulted on every event dispatch. */
  static readonly filter: unique symbol = symbols.filter
  /** Symbol key of the isolation map: `ctx[Context.isolate]` maps each service name to its scope label. */
  static readonly isolate: unique symbol = symbols.isolate
  /** Symbol key of the intercept map: `ctx[Context.intercept]` maps each service name to its intercept metadata. */
  static readonly intercept: unique symbol = symbols.intercept
  /** Symbol key for the service registry (`ctx[Context.services]`). */
  static readonly services: unique symbol = symbols.services
  /** Symbol key for the component registry (`ctx[Context.components]`). */
  static readonly components: unique symbol = symbols.components

  /**
   * Returns true for Cordis context proxies and context prototypes.
   *
   * Works across realms and across multiple copies of cordis, because the
   * brand is keyed by a global symbol rather than by `instanceof`.
   *
   * @param value — the value to test.
   * @returns `true` if `value` is a Cordis context, narrowing its type.
   */
  static is(value: any): value is Context {
    return !!value?.[Context.is as any]
  }

  static {
    Context.is[Symbol.toPrimitive] = () => Symbol.for('cordis.is')
    Context.prototype[Context.is as any] = true
  }

  /** Create the root context and install the built-in services. */
  constructor() {
    this[symbols.isolate] = Object.create(null)
    this[symbols.intercept] = Object.create(null)
    const self = new Proxy<this>(this, ServiceRegistry.handler)
    this[symbols.root] = self
    this.baseUrl = undefined
    this.fiber = new Fiber(self, {}, Object.create(null), null, () => [])
    this[symbols.services] = new ServiceRegistry(self)
    this[symbols.components] = new ComponentRegistry(self)
    this.events = new EventsService(self)
    this.logger = new LoggerService(self)
    this[symbols.services].namespace('std')
    this.fiber._disposables.clear()
    return self
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `Context <${this.fiber.name}>`
  }

  /**
   * The service registry.
   *
   * @deprecated Use `ctx[Context.services]` instead.
   * @returns the service registry.
   */
  get reflect(): ServiceRegistry {
    return this[symbols.services]
  }

  /**
   * The component registry.
   *
   * @deprecated Use `ctx[Context.components]` instead.
   * @returns the component registry.
   */
  get registry(): ComponentRegistry {
    return this[symbols.components]
  }

  /**
   * Define a computed context property backed by get/set hooks.
   *
   * The accessor is removed when the current fiber unloads. Throws if the name is already declared.
   *
   * @deprecated Use `ctx[Context.services].accessor(name, options)` instead.
   * @param name — the context property name.
   * @param options — the `get` hook and optional `set` hook.
   * @returns a disposer that removes the accessor.
   */
  accessor(name: string, options: Omit<Property.Accessor, 'type'>): void
  accessor(name: string, options: Omit<Property.Accessor, 'type'>) {
    return this[symbols.services].accessor(name, options)
  }

  /**
   * Expose selected members of a service directly on `ctx`.
   *
   * Each mixed-in key becomes an accessor that forwards to the service
   * (binding methods to it), so e.g. `ctx.on` forwards to `ctx.events.on`.
   * Mixins are removed when the current fiber unloads.
   *
   * @deprecated Use `ctx[Context.services].mixin(name, mixins)` instead.
   * @param name — the context property holding the source service.
   * @param mixins — keys to forward, or a source-key → ctx-key map.
   * @returns a disposer that removes all created accessors.
   */
  mixin<K extends string & keyof this>(name: K, mixins: (keyof this & keyof this[K])[] | Dict<string>): void
  /** Same as above with a source object instead of a context property name. */
  mixin<T extends {}>(source: T, mixins: (keyof this & keyof T)[] | Dict<string>): void
  mixin(source: any, mixins: any) {
    return this[symbols.services].mixin(source, mixins)
  }

  /**
   * Create a child context with extra metadata on top of the current scope.
   *
   * The child prototypally inherits every property of this context; own
   * properties of `meta` shadow the inherited ones. The parent is not mutated.
   *
   * @param meta — own properties (including symbol keys) to define on the child.
   * @returns a child context inheriting from this one.
   */
  extend(meta = {}): this {
    const shadow = Reflect.getOwnPropertyDescriptor(this, symbols.shadow)?.value
    const self = Object.create(getTraceable(this, this))
    for (const prop of Reflect.ownKeys(meta)) {
      Object.defineProperty(self, prop, Reflect.getOwnPropertyDescriptor(meta, prop)!)
    }
    if (!shadow) return self
    return Object.assign(Object.create(self), { [symbols.shadow]: shadow })
  }

  /**
   * Create a child context with an independent service scope for `name`.
   *
   * Below the returned context, reads and writes of the service `name`
   * resolve against the new label instead of the parent's, so a different
   * implementation can be provided without affecting the parent scope.
   * Passing the same `label` to two `isolate()` calls joins their scopes.
   * The returned context and plugins started below it never fall back to the
   * enclosing plugin's injected `name`, even when `label` equals the parent's
   * label; until a provider in the new scope supplies `name`, reading it throws.
   *
   * @param name — the service name to isolate.
   * @param label — scope label to join; defaults to a fresh unique symbol.
   * @returns a child context whose `name` service resolves in the new scope.
   */
  isolate(name: string, label?: symbol) {
    name = normalizeServiceName(name)
    const shadow = Object.create(this[symbols.isolate])
    shadow[name] = label ?? Symbol(name)
    return this.extend({ [symbols.isolate]: shadow })
  }

  /**
   * Add service-specific intercept metadata for plugins started below this
   * context.
   *
   * Plugins loaded under the returned context see `config` merged into the
   * service's resolved intercept metadata (injected metadata first, then
   * ancestor intercepts; see `Service[symbols.resolveIntercept]`). The parent
   * context is not affected.
   *
   * @param name — the service name whose metadata to intercept.
   * @param config — the intercept metadata to merge for that service.
   * @returns a child context carrying the additional intercept entry.
   */
  intercept<K extends InjectKey>(name: K, config: Context[K] extends { [symbols.metadata]: infer T } ? T : never): this
  intercept(name: string, config: any): this
  intercept(name: string, config: any) {
    name = normalizeServiceName(name)
    const intercept = Object.create(this[symbols.intercept])
    intercept[name] = config
    return this.extend({ [symbols.intercept]: intercept })
  }
}
