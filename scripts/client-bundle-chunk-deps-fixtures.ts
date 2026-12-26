/**
 * Fixture builders for package-local chunk dependency and `provides` bundle tests.
 * Runs under Node (Host face) either directly from Host build specs or as a CLI
 * subprocess invoked by the Client runtime spec so Client tests never import
 * `packages/client/tsdown.client.ts`.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'tsdown'
import { clientBundle } from '../packages/client/tsdown.client.ts'
import { CONSUMER, PACKAGE, PROVIDED, PROVIDER, readLibFiles } from './client-bundle-chunk-deps-meta.ts'

/**
 * Fixture source graph: the entry shares `shared.js` with `a.js` and also imports it dynamically; `a.js` and `b.js` share
 * `common.js`, which imports `deep.js`; `c.js` imports `deep.js` alone. The entry and `b.js` each import their own
 * CommonJS package, so Rolldown's helper becomes a runtime chunk that both require.
 */
export const SOURCES: Readonly<Record<string, string>> = {
  'index.js': [
    'import { shared } from "./shared.js"',
    'import { marker } from "cjs-entry"',
    'export const value = [shared, marker]',
    'export const loadA = () => import("./a.js")',
    'export const loadB = () => import("./b.js")',
    'export const loadC = () => import("./c.js")',
    'export const loadShared = () => import("./shared.js")',
  ].join('\n'),
  'shared.js': 'export const shared = "shared"',
  'common.js': 'import { deep } from "./deep.js"\nexport const common = ["common", deep]',
  'deep.js': 'export const deep = "deep"',
  'a.js': 'import { shared } from "./shared.js"\nimport { common } from "./common.js"\nexport const a = ["a", shared, common]',
  'b.js': 'import { common } from "./common.js"\nimport { marker } from "cjs-b"\nexport const b = ["b", common, marker]',
  'c.js': 'import { deep } from "./deep.js"\nexport const c = ["c", deep]',
}

/**
 * Third-party packages of the provider fixture, by file under `node_modules`: a CommonJS library with a subpath, a
 * CommonJS package that requires the library, and an ES module that imports both, as `react`, `react/jsx-runtime`,
 * `react-dom`, and `@tanstack/react-virtual` relate.
 */
export const PROVIDED_PACKAGES: Readonly<Record<string, string>> = {
  'cjs-lib/package.json': JSON.stringify({ name: 'cjs-lib', main: 'index.js' }),
  'cjs-lib/index.js': 'exports.marker = "cjs-lib"\nexports.state = { evaluations: (globalThis.cjsLibEvaluations = (globalThis.cjsLibEvaluations ?? 0) + 1) }\n',
  'cjs-lib/extra.js': 'exports.extra = "cjs-lib/extra"\n',
  'cjs-dom/package.json': JSON.stringify({ name: 'cjs-dom', main: 'index.js' }),
  'cjs-dom/index.js': 'const lib = require("cjs-lib")\nexports.state = lib.state\n',
  '@fixture/esm-lib/package.json': JSON.stringify({ name: '@fixture/esm-lib', type: 'module', exports: './index.js' }),
  '@fixture/esm-lib/index.js': 'import lib, { marker } from "cjs-lib"\nimport { state } from "cjs-dom"\nexport const read = () => [marker, lib.state === state]\n',
}

/** Consumer source: every import form a bundle uses for a module-table request. */
export const CONSUMER_SOURCE = [
  'import lib, { marker } from "cjs-lib"',
  'import * as namespace from "cjs-lib"',
  'import { extra } from "cjs-lib/extra"',
  'import { state } from "cjs-dom"',
  'import { read } from "@fixture/esm-lib"',
  'export const seen = { default: lib, marker, namespaceMarker: namespace.marker, extra, sameState: lib.state === state, read: read() }',
].join('\n')

/** Written fixture package: its directory, and its browser config as the package's own tsdown.config.ts would have. */
export interface Fixture {
  readonly directory: string
  readonly config: ReturnType<ReturnType<typeof clientBundle>>[number]
}

/**
 * Write one fixture package and construct its browser tsdown configuration.
 * @param directory - Target package directory.
 * @param manifest - Package manifest fields merged with `{ type: 'module' }`.
 * @param entry - Entry module JavaScript source.
 * @param options - Optional `clientBundle` preset options.
 * @returns The fixture directory and browser build config.
 */
export function fixturePackage(
  directory: string,
  manifest: Record<string, unknown>,
  entry: string,
  options: Parameters<typeof clientBundle>[2] = {},
): Fixture {
  mkdirSync(join(directory, 'src/client'), { recursive: true })
  mkdirSync(join(directory, 'lib/types/client'), { recursive: true })
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ type: 'module', ...manifest }))
  writeFileSync(join(directory, 'lib/types/client/index.js'), `${entry}\n`)
  // Every provided file exists as a source file and as the tsc output the artifact pass bundles.
  for (const [id, file] of Object.entries(options.provides ?? {})) {
    const wrapper = `import * as value from ${JSON.stringify(id)}\nexport default value\n`
    writeFileSync(join(directory, file), wrapper)
    writeFileSync(join(directory, file.replace(/^src\//u, 'lib/types/').replace(/\.ts$/u, '.js')), wrapper)
  }
  const config = clientBundle(directory, ['lib/types/index.js'], options)({ env: { DSH_BUILD_FACE: 'client' } })
    .find(candidate => candidate.platform === 'browser')
  if (config === undefined) throw /* plain-error: fixture build invariant */ new Error('client config missing')
  return { directory, config }
}

/** Built chunk-dependency fixture outputs. */
export interface BuiltChunkDepsFixture {
  readonly artifacts: Map<string, string>
  readonly entryMappings: string | undefined
}

/**
 * Write and build the package-local chunk dependency fixture into `root`.
 * @param root - Temporary directory owned by the caller.
 * @returns Emitted `lib/` files (excluding `types`) and the in-memory entry source map mappings.
 */
export async function buildChunkDepsFixture(root: string): Promise<BuiltChunkDepsFixture> {
  const sourceDir = join(root, 'lib/types/client')
  mkdirSync(sourceDir, { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: PACKAGE, type: 'module' }))
  for (const [file, source] of Object.entries(SOURCES)) writeFileSync(join(sourceDir, file), `${source}\n`)
  for (const name of ['cjs-entry', 'cjs-b']) {
    const directory = join(root, 'node_modules', name)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, main: 'index.js' }))
    writeFileSync(join(directory, 'index.js'), `exports.marker = ${JSON.stringify(name)}\n`)
  }
  const config = clientBundle(root, ['lib/types/index.js'])({ env: { DSH_BUILD_FACE: 'client' } })
    .find(candidate => candidate.platform === 'browser')
  if (config === undefined) throw /* plain-error: fixture build invariant */ new Error('client config missing')
  let entryMappings: string | undefined
  const builds = await build({ ...config, cwd: root, config: false, tsconfig: false, clean: false, exports: false, report: false, logLevel: 'silent' })
  for (const bundle of builds) {
    for (const output of bundle.chunks) if (output.type === 'chunk' && output.isEntry) entryMappings = output.map?.mappings
    await bundle[Symbol.asyncDispose]()
  }
  return { artifacts: readLibFiles(root), entryMappings }
}

/**
 * Write and build the `provides` supplier + consumer fixture pair into `fixtures`.
 * @param fixtures - Temporary parent directory owned by the caller.
 * @returns Emitted `lib/` files by package name (`PROVIDER` and `CONSUMER`).
 */
export async function buildProvidedFixture(fixtures: string): Promise<Map<string, Map<string, string>>> {
  const provider = join(fixtures, 'provider')
  for (const [file, source] of Object.entries(PROVIDED_PACKAGES)) {
    mkdirSync(join(provider, 'node_modules', file, '..'), { recursive: true })
    writeFileSync(join(provider, 'node_modules', file), source)
  }
  const configs = {
    [PROVIDER]: fixturePackage(provider, { name: PROVIDER, dsh: { client: { platform: 'web', immediately: true } } },
      'export function apply() {}', { provides: PROVIDED }),
    [CONSUMER]: fixturePackage(join(fixtures, 'consumer'),
      { name: CONSUMER, dsh: { client: { platform: 'web', external: Object.keys(PROVIDED) } } }, CONSUMER_SOURCE),
  } as const
  const written = new Map<string, Map<string, string>>()
  for (const [name, { directory, config }] of Object.entries(configs)) {
    const builds = await build({ ...config, cwd: directory, config: false, tsconfig: false, clean: false, exports: false, report: false, logLevel: 'silent' })
    for (const bundle of builds) await bundle[Symbol.asyncDispose]()
    written.set(name, readLibFiles(directory))
  }
  return written
}

const isEntrypoint = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isEntrypoint) {
  const [mode, targetDir] = process.argv.slice(2)
  if (targetDir === undefined || (mode !== 'chunk-deps' && mode !== 'provides')) {
    throw /* plain-error: CLI usage error */ new Error('usage: client-bundle-chunk-deps-fixtures.ts <chunk-deps|provides> <dir>')
  }
  if (mode === 'chunk-deps') await buildChunkDepsFixture(targetDir)
  else await buildProvidedFixture(targetDir)
}
