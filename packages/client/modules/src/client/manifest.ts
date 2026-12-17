/**
 * Client module system: the browser peer of Node's internal ESM loader, built
 * as a lazy CJS table. The vendored cordis Loader consumes this object
 * through its `internal` contract (the only call site is `EntryTree.import` →
 * `internal.import`), which keeps entry governance (fiber lifecycle, inject
 * waiting, update/refresh) entirely on the vendored side while this package
 * owns code arrival.
 *
 * Lazy CJS model: executing a plugin bundle only REGISTERS its
 * factory and deferred metadata producer. JavaScript module body side effects
 * run at materialization, not registration; metadata remains opaque to the loader. Materialization
 * (factory(require) → exports) happens on first import/require and is
 * memoized in {@link ClientModuleLoader.loadCache}; a factory that requires
 * another registered-but-unmaterialized module materializes it recursively,
 * so load order needs no external sequencing.
 *
 * Resolution branch order (import): memoized
 * record → exports; graph row → register its dependency factories and own
 * factory; registered factory → materialize; module id that an entry
 * registration provides → materialize it with the providing package's
 * `require`, as a record of that package; anything else → throw (loud — the
 * runtime mirror of the build-time bundle purity gate).
 * The synchronous `require` handed to factories walks the same order minus
 * the load branch. Loading is async, so a requested dynamic package must have
 * registered its factory before a consumer materializes; likewise a
 * `./client.<name>.js` request answers only a registered chunk of the same
 * package, which the registration `deps` of its requester bring in first. A
 * provided id has no supplier that a consumer could name, so only an
 * `immediately` row, whose script runs before any bundle is imported, may
 * provide one.
 *
 * This file declares the Client-only types around {@link ClientModuleSystem}
 * and `ctx.modules`. The `__DSH_BOOT__` wire types, the boot-manifest parser,
 * and the declaration validators live in `../protocol.ts`, which the Host half
 * compiles too; this file re-exports them for the Client modules.
 */

import type {} from '@deepseek-ai/cordis'
import type { ClientModuleMetaFactory, DshClientModuleManifest } from '@deepseek-ai/dsh-package-manifest'
import type { ScriptRealm, ScriptRealmRegistryHost } from '@deepseek-ai/dsh-client-script-realm/client'
export type { ClientAsyncRequireOptions, ClientBundleRequire } from '@deepseek-ai/dsh-package-manifest'
import type { ClientEntries } from './entries.ts'
import type { ClientModuleSystem } from './system.ts'
import type { BootManifest, ClientIsolationFlags } from '../protocol.ts'

export {
  NO_ISOLATION, exactPackageSpecifier, isClientIsolation, optionalStringArray, parseBootManifest, parseClientIsolation,
  parseDshClient, readRelease, stripClientSuffix,
} from '../protocol.ts'
export type {
  BootManifest, BootModuleRow, BootPluginRow, ClientIsolation, ClientIsolationFlags, WebBootBatch, WebBootBatchPhase,
  WebBootEntry, WebBootGraph, WebBootRelease,
} from '../protocol.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The client module system the web shell builds at boot (provided by the `./client` wrapper plugin). */
    modules: ClientModuleLoader
  }
}

/** Registration face of one shared browser artifact manifest. */
export type ClientBundleRegistration = DshClientModuleManifest

/** Inputs passed by the web entry when it creates the client module system. */
export interface ClientModuleCreateOptions {
  /** Raw Host-injected boot graph; the modules bundle owns validation and projection. */
  boot: unknown
  /** Initially delivered manifests; registration does not evaluate their JavaScript or metadata. */
  staticModules: readonly DshClientModuleManifest[]
  /** Execution hook for the module system’s Main Realm; defaults to the page script transport. */
  loadBundle?: (url: string) => Promise<void>
  /** Package-asset reference hook behind {@link ClientBundleRequire.asset}. Defaults to returning the reference. */
  resolveAsset?: (reference: string) => string
}

/** The modules bundle after its factory has been materialized by the HTML bootstrap facade. */
export interface ClientBootstrapModule {
  /** Graph/module id carried by the modules bundle registration. */
  id: string
  /** Materialized exports reused when Cordis later activates the modules entry. */
  exports: Record<string, unknown>
}

/** Stable page-global facade: queues early bundle registrations, then registers them live. */
export interface ClientModuleLoaderTarget {
  /** Queue before {@link create}; live registration after it returns. */
  mode: 'queue' | 'live'
  /** Registrations submitted by parser-preloaded scripts before the module system exists. */
  pendingQueue: ClientBundleRegistration[]
  /** Queue or immediately register one bundle factory according to {@link mode}. */
  load(registration: ClientBundleRegistration): void
  /** Create the module system exactly once from the parser-preloaded modules bundle. */
  create(options: ClientModuleCreateOptions): ClientModuleSystem
}

/** Window API of the web boot protocol: the host-injected graph and registration facade. */
export interface DshWindow {
  /** Host-composed entry graph, injected before the shell bundle runs; wire-boundary raw until {@link parseBootManifest}. */
  __DSH_BOOT__?: unknown
  /** HTML-installed facade: a pending registration queue, then the live module-system target. */
  __ModuleLoader__?: ClientModuleLoaderTarget
}

/** Per-module bookkeeping in {@link ClientModuleLoader.loadCache} (flat module-graph boundary). */
export interface ClientModuleRecord {
  /** Module id: an entry name (the package name), a package-local chunk id, or a provided module id. */
  id: string
  /** Package identity shared by its entry, its package-local chunks, and the modules it provides. */
  readonly ownerId: string
  /** Isolation of the owning package when its factory was loaded. */
  readonly isolation: ClientIsolationFlags
  /** Materialized exports (`module.exports` from a factory or bootstrap registration). */
  exports: unknown
  /** Deferred metadata producer; JavaScript materialization does not evaluate it. */
  meta?: ClientModuleMetaFactory
  /** Observed `require()` edges (module-graph boundary; only table words can appear). */
  edges: Set<string>
}

/**
 * The internal-contract subset the vendored Loader and the client HMR plugin
 * consume. Mounted on `ctx.loader.internal` by the shell boot and provided
 * as `ctx.modules`.
 */
export interface ClientModuleLoader extends ScriptRealmRegistryHost {
  /**
   * Observe changes to {@link activeRecords} and to their cross-package dependency edges.
   * @param listener - Called after a record materializes, records are released, or a record requests another package.
   * @returns The subscription disposer.
   */
  subscribeModules(listener: () => void): () => void
  /**
   * Records whose code can still be running: every {@link loadCache} record, plus the previous records of a
   * package under live replacement until its old runtime has been torn down.
   * @returns Previous records of replaced packages, then materialized records in registry order.
   */
  activeRecords(): Iterable<ClientModuleRecord>
  /**
   * Resolve an asset reference through the startup carrier.
   * @param reference - Compiled package-asset reference.
   * @returns The carrier's resolved URL.
   */
  resolveAsset(this: void, reference: string): string

  /** Discriminant against Node's internal loader shapes ('v1'/'v2'). */
  version: 'client'
  /** Latest parsed Host graph, updated by live entry reconciliation. */
  manifest: BootManifest
  /** Page-owned entry reconciliation, shared by boot, graph updates and HMR. */
  entries: ClientEntries
  /** Materialized-module registry: entry, package-local chunk, or provided module id → record. */
  loadCache: Map<string, ClientModuleRecord>
  /** Initial execution environment, fixed when the module system is constructed. */
  readonly mainRealm: Pick<ScriptRealm, 'id' | 'execute' | 'dispose'>
  /** Stop accepting scripts, dispose isolated Realms, and await pending carrier operations. */
  dispose(): Promise<void>
  /**
   * Internal contract consumed by the vendored Loader's `tree.import`. Resolves
   * `specifier` through the branch order documented on the module, fetching
   * and executing a bundle when needed.
   * @param specifier - module specifier (entry name or table word).
   * @param parentURL - importer URL (unused — the client module graph is flat).
   * @param attrs - Import attributes (unused; interface parity with Node's loader contract).
   * @returns the module's exports.
   */
  import(specifier: string, parentURL: string, attrs: Record<string, unknown>): Promise<unknown>
  /**
   * Stage-one arrival: load the entry's declared dynamic requests, then its
   * own script, to register their factories (no materialization — module side
   * effects wait for import).
   * No-op for materialized bootstrap ids. A registered graph row still
   * registers any unresolved declared requests before skipping its own script;
   * concurrent arrivals share one in-flight task. To force a fresh load (HMR),
   * {@link invalidate} first.
   * @param id - graph entry name.
   */
  prefetch(id: string): Promise<void>
  /**
   * The last failure of {@link import} or {@link prefetch} for one graph row:
   * transport, registration, dependency cascade, or factory execution. Cleared
   * by a later success and by {@link invalidate}. The boot audit reads it to
   * report why a Loader entry has no fiber.
   * @param id - graph entry name.
   * @returns the recorded failure, or `undefined` when the row never failed or succeeded since.
   */
  importError(id: string): Error | undefined
  /**
   * Full reset of one non-bootstrap package: drop its entry and chunk factories,
   * the module ids it provides, and their materialized records so the next
   * prefetch/import loads its one-resource combo script rather than the initial
   * multi-resource request. The bootstrap module remains materialized.
   * @param id - entry name to invalidate.
   * @param rev - New content revision from the HMR frame; omitted to reuse
   * the graph revision or for page-local modules that register directly.
   */
  invalidate(id: string, rev?: string): void
}

/** Internal construction inputs assembled by the modules bundle's bootstrap export. */
export interface ClientModuleSystemOptions {
  /** Boot graph validated by {@link parseBootManifest}, owned by the resulting module system. */
  manifest: BootManifest
  /** Initially delivered manifests; registration does not evaluate their JavaScript or metadata. */
  staticModules: readonly DshClientModuleManifest[]
  /** Stable HTML-installed registration facade to switch from queue to live mode. */
  registrationTarget: ClientModuleLoaderTarget
  /** Already-materialized modules bundle consumed while creating the system. */
  bootstrapModule: ClientBootstrapModule
  /** Execution hook for the module system’s Main Realm; defaults to the page script transport. */
  loadBundle?: (url: string) => Promise<void>
  /** Package-asset reference hook behind {@link ClientBundleRequire.asset}. Defaults to returning the reference. */
  resolveAsset?: (reference: string) => string
}
