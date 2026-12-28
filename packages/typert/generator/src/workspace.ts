/**
 * Workspace-level discovery and model-driven Typert generation.
 * @module @deepseek-ai/dsh-typert-generator/workspace
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { TypertAnalysisError, WorkspaceAnalyzer, WorkspaceCaches } from './compiler/analyzer.ts'
import type { DiscoveredTypertPackage } from './compiler/analyzer.ts'
import type { SourceProjection, SourceSnapshot } from './source/analysis.ts'
import type { SourceItem } from './source/model.ts'
import { FaceModelEmitter } from './emit/emitter.ts'
import type { ModelEmitResult } from './emit/emitter.ts'
import type { FaceModel, InvocationModel, TypertFace } from './model/model.ts'

/** One Host invocation and the declarations that implement or expose it in this workspace. */
export interface SourceRemote {
  readonly invocation: InvocationModel
  readonly handler?: SourceItem
  readonly proxies: readonly SourceItem[]
}

/** A workspace's Remote queries, independent of what a source projection returns. */
export interface SourceRemotes extends Iterable<SourceRemote> {
  /** Look up an invocation by its canonical Typert id. */
  get(invocation: string): SourceRemote | undefined
  /** Resolve a generated Client member, not a similarly named implementation. */
  forProxy(proxy: string): SourceRemote | undefined
  /** Find the invocations of a particular Host implementation. */
  forHandler(handler: string): readonly SourceRemote[]
  /** Project each bound Client declaration once in source order. */
  mapProxies<U>(read: (proxy: SourceItem, remote: SourceRemote) => U): U[]
}

/** Per-face results can be summaries: Remote identities always come from the underlying analysis. */
export interface WorkspaceSources<T = SourceSnapshot> {
  readonly host: T | undefined
  readonly client: T | undefined
  readonly remotes: SourceRemotes
}

/**
 * One generator pass owns the virtual files until both faces have been read. The public result
 * retains just the invocations and their resolved declarations, not the compiler or generated text.
 */
class GeneratedSources<T> implements WorkspaceSources<T> {
  readonly host: T | undefined
  readonly client: T | undefined
  readonly remotes: SourceRemotes

  constructor(analyzer: WorkspaceAnalyzer, host: FaceModel | undefined, project: SourceProjection<T>) {
    const remotes = new Map<InvocationModel, Remote>()
    const proxies = new Map<string, ProxyMember>()
    const files = host ? [...new FaceModelEmitter(host).remoteDeclarations()] : []
    const remoteOf = (invocation: InvocationModel): Remote => {
      const existing = remotes.get(invocation)
      if (existing) return existing
      const remote: Remote = { invocation, proxies: [] }
      remotes.set(invocation, remote)
      return remote
    }
    const results = analyzer.analyzeSources((context) => {
      const plan = project(context)
      return {
        roots: plan.roots,
        read(face) {
          if (face.face === 'host') {
            for (const pkg of host?.packages ?? []) for (const invocation of pkg.invocations) {
              const remote = remoteOf(invocation)
              const handler = face.memberAt(invocation.location)
              if (handler) remote.handler = handler
            }
          } else {
            for (const { file, links } of files) for (const { invocation, line, column } of links) {
              const proxy = face.memberAt({ file, line, column })
              if (!proxy || proxies.has(proxy.id)) continue
              const remote = remoteOf(invocation)
              remote.proxies.push(proxy)
              proxies.set(proxy.id, { proxy, remote, order: face.snapshot.indexOf(proxy.id) })
            }
          }
          return [face.face, plan.read(face)] as const
        },
      }
    }, new Map(files.map(file => [file.file, file.text])))
    const faces = new Map(results)
    this.host = faces.get('host')
    this.client = faces.get('client')
    this.remotes = new RemoteIndex([...remotes.values()], proxies)
  }
}

type Remote = { invocation: InvocationModel; handler?: SourceItem; proxies: SourceItem[] }
type ProxyMember = { proxy: SourceItem; remote: SourceRemote; order: number }

class RemoteIndex implements SourceRemotes {
  readonly #invocations: ReadonlyMap<string, SourceRemote>
  readonly #handlers: ReadonlyMap<string | undefined, SourceRemote[]>
  readonly #proxies: ReadonlyMap<string, ProxyMember>

  constructor(remotes: readonly SourceRemote[], proxies: ReadonlyMap<string, ProxyMember>) {
    this.#invocations = new Map(remotes.map(remote => [remote.invocation.id, remote]))
    this.#handlers = Map.groupBy(remotes, remote => remote.handler?.id)
    this.#proxies = proxies
  }

  [Symbol.iterator](): IterableIterator<SourceRemote> { return this.#invocations.values() }
  toJSON(): readonly SourceRemote[] { return [...this] }
  get(id: string): SourceRemote | undefined { return this.#invocations.get(id) }
  forProxy(id: string): SourceRemote | undefined { return this.#proxies.get(id)?.remote }
  forHandler(id: string): readonly SourceRemote[] { return this.#handlers.get(id) ?? [] }
  mapProxies<U>(read: (proxy: SourceItem, remote: SourceRemote) => U): U[] {
    return [...this.#proxies.values()].sort((a, b) => a.order - b.order).map(({ proxy, remote }) => read(proxy, remote))
  }
}

/** One emitted artifact paired with its source package root. */
export interface WorkspaceEmitResult extends ModelEmitResult {
  readonly packageRoot: string
}

/** Behavior switches for one {@link WorkspaceTypertGenerator}. */
export interface WorkspaceTypertGeneratorOptions {
  /**
   * Check syntax and types before extraction (default true). Model extraction checks each package project;
   * source analysis checks the selected files in each face with its current virtual declarations.
   * Pass false only when the caller already verified the workspace with tsc. Typert-specific checks still run.
   */
  readonly checkDiagnostics?: boolean
  /**
   * Fail when an analyzed face program loads a disk file from a workspace
   * package's `lib/` directory or cannot resolve an import of a workspace
   * package (default false); see
   * `WorkspaceAnalyzerOptions.rejectBuildOutputs`.
   */
  readonly rejectBuildOutputs?: boolean
}

/** Discover, analyze, and emit package reflection from independent faces. */
export class WorkspaceTypertGenerator {
  /** Parsed-config and program-host state shared by every analyzer this generator creates. */
  private readonly caches = new WorkspaceCaches()

  /**
   * Bind generation to one workspace root.
   * @param root - directory containing face aggregate tsconfigs.
   * @param options - behavior switches applied to every pass of this generator.
   */
  constructor(
    private readonly root: string,
    private readonly options: WorkspaceTypertGeneratorOptions = {},
  ) {}

  /**
   * Find public package faces that contribute Cordis services/events or
   * explicitly tagged Typert roots.
   * @param faces - optional independent program faces to inspect.
   * @param includeManifest - optional `package.json` predicate; a rejected package's sources and project config are not read.
   * @returns discovered packages in stable package-name order.
   */
  discover(
    faces?: readonly TypertFace[],
    includeManifest?: (manifest: Readonly<Record<string, unknown>>) => boolean,
  ): DiscoveredTypertPackage[] {
    return this.analyzer(undefined, faces).discoverPackages(includeManifest)
  }

  /**
   * Generate all discovered contributors, or an explicit package subset.
   * @param packages - optional exact package names to emit; every pass includes the same face-wide declaration merges.
   * @param faces - optional independent program faces to analyze.
   * @returns one artifact per package face.
   */
  generate(packages?: readonly string[], faces?: readonly TypertFace[]): WorkspaceEmitResult[] {
    const contributors = this.discover(faces).map(candidate => candidate.package)
    const selected = new Set(packages ?? contributors)
    const workspace = this.analyzer(contributors, faces).analyze()
    const artifacts: WorkspaceEmitResult[] = []
    for (const face of workspace.faces) {
      const emitter = new FaceModelEmitter(face)
      for (const packageModel of face.packages) {
        if (!selected.has(packageModel.name)) continue
        const artifact = {
          ...emitter.emit(packageModel.name),
          packageRoot: packageModel.root,
        }
        this.validateExport(artifact)
        artifacts.push(artifact)
      }
    }
    return artifacts
  }

  /**
   * Generate every explicit contributor: a package whose manifest declares a
   * Typert artifact export and whose public graph has a Typert surface.
   * @param faces - optional independent program faces to analyze.
   * @returns one artifact per contributor face.
   */
  generateContributors(faces?: readonly TypertFace[]): WorkspaceEmitResult[] {
    const packages = this.discover(faces, manifest => hasTypertExport(manifest.exports))
      .map(candidate => candidate.package)
    return packages.length === 0 ? [] : this.generate(packages, faces)
  }

  /**
   * Analyze both faces together with the virtual Remote declarations freshly emitted from the Host.
   * @returns compiler-independent snapshots and bindings without writing build artifacts.
   * @throws TypertAnalysisError for syntax or type errors when diagnostics are enabled (default).
   */
  analyzeSources(): WorkspaceSources
  /**
   * Project completed source faces without making Remote resolution depend on the reader's result.
   * @param project - select roots and read each face before its compiler host is released.
   * @returns Host and Client results and the Remote queries of this analysis.
   * @throws TypertAnalysisError before projecting a face with syntax or type errors when diagnostics are enabled (default).
   */
  analyzeSources<T>(project: SourceProjection<T>): WorkspaceSources<T>
  analyzeSources<T>(project?: SourceProjection<T>): WorkspaceSources<T | SourceSnapshot> {
    const names = this.discover(['host']).map(candidate => candidate.package)
    const [host] = this.analyzer(names, ['host']).analyze().faces
    const analyzer = this.analyzer()
    if (project) return new GeneratedSources(analyzer, host, project)
    return new GeneratedSources(analyzer, host, () => ({ roots: [], read: face => face.snapshot }))
  }

  private analyzer(packages?: readonly string[], faces?: readonly TypertFace[]): WorkspaceAnalyzer {
    return new WorkspaceAnalyzer({
      root: this.root,
      caches: this.caches,
      ...(packages === undefined ? {} : { packages }),
      ...(faces === undefined ? {} : { faces }),
      ...(this.options.checkDiagnostics === undefined ? {} : { checkDiagnostics: this.options.checkDiagnostics }),
      ...(this.options.rejectBuildOutputs === undefined ? {} : { rejectBuildOutputs: this.options.rejectBuildOutputs }),
    })
  }

  private validateExport(artifact: WorkspaceEmitResult): void {
    const manifestPath = resolve(this.root, artifact.packageRoot, 'package.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      exports?: unknown
      files?: unknown
    }
    const subpath = artifact.face === 'host' ? './typert' : './client/typert'
    const expected = {
      types: `./lib/typert.${artifact.face}.d.ts`,
      default: `./lib/typert.${artifact.face}.js`,
    }
    const actual = manifest.exports !== null && typeof manifest.exports === 'object'
      ? (manifest.exports as Record<string, unknown>)[subpath]
      : undefined
    if (!sameExport(actual, expected)) {
      throw new TypertAnalysisError(
        `typert(${artifact.face}): ${artifact.package} must export ${subpath} as ${JSON.stringify(expected)}`,
      )
    }
    const files = Array.isArray(manifest.files) ? manifest.files : []
    for (const file of [`lib/typert.${artifact.face}.js`, `lib/typert.${artifact.face}.d.ts`]) {
      if (!files.includes(file)) {
        throw new TypertAnalysisError(`typert(${artifact.face}): ${artifact.package} package files must include ${file}`)
      }
    }
    if (artifact.face !== 'host') return
    const remoteExpected = {
      types: './lib/typert.remote-client.d.ts',
      default: './lib/typert.remote-client.js',
    }
    const remoteActual = manifest.exports !== null && typeof manifest.exports === 'object'
      ? (manifest.exports as Record<string, unknown>)['./remote']
      : undefined
    // The generated declaration carries a `sourceMappingURL`, and the payload
    // publishes that map beside the `src` it resolves, so an installed consumer
    // navigates from the Remote method to the Host implementation.
    const remoteFiles = [
      'lib/typert.remote-client.js',
      'lib/typert.remote-client.d.ts',
      'lib/typert.remote-client.d.ts.map',
    ]
    if (artifact.remote === undefined) {
      if (remoteActual !== undefined || remoteFiles.some(file => files.includes(file))) {
        throw new TypertAnalysisError(
          `typert(host): ${artifact.package} publishes Remote artifacts but has no Remote methods`,
        )
      }
      return
    }
    if (!sameExport(remoteActual, remoteExpected)) {
      throw new TypertAnalysisError(
        `typert(host): ${artifact.package} must export ./remote as ${JSON.stringify(remoteExpected)}`,
      )
    }
    for (const file of remoteFiles) {
      if (!files.includes(file)) {
        throw new TypertAnalysisError(`typert(host): ${artifact.package} package files must include ${file}`)
      }
    }
  }
}

/**
 * Find the workspace root that Typert generation runs against: the nearest
 * directory at or above `start` that holds both `tsconfig.host.json` and
 * `packages/`. The analyzer registers projects under `<root>/packages`, so a
 * package's own `tsconfig.host.json` face leaf does not qualify.
 * @param start - directory to search from, such as a bundle output or a working directory.
 * @returns the absolute workspace root.
 * @throws If no ancestor of `start` qualifies.
 */
export function findWorkspaceRoot(start: string): string {
  let current = resolve(start)
  while (!existsSync(join(current, 'tsconfig.host.json')) || !existsSync(join(current, 'packages'))) {
    const parent = dirname(current)
    if (parent === current) throw new Error(`typert-generator: cannot find workspace root above ${start}`)
    current = parent
  }
  return current
}

/**
 * Whether a `package.json#exports` field declares a Typert artifact subpath
 * (`./typert`, `./client/typert`, or `./remote`).
 * @param exportsField - the manifest's `exports` value.
 * @returns true when the package opts in to Typert publication.
 */
export function hasTypertExport(exportsField: unknown): boolean {
  if (exportsField === null || typeof exportsField !== 'object' || Array.isArray(exportsField)) return false
  return Object.hasOwn(exportsField, './typert')
    || Object.hasOwn(exportsField, './client/typert')
    || Object.hasOwn(exportsField, './remote')
}

function sameExport(actual: unknown, expected: { types: string; default: string }): boolean {
  if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) return false
  const value = actual as Record<string, unknown>
  return value.types === expected.types && value.default === expected.default
}
