/**
 * Package-local chunk dependencies end to end: the dynamic Client preset builds a fixture package whose entry and
 * lazy chunks share modules and a CommonJS dependency, and the real module system loads the written artifacts. A
 * second fixture pair covers the `provides` option: one package bundles the module ids it provides as chunks of its
 * entry file, and a consumer built by the same preset requires those ids from the module table.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { build } from 'tsdown'
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { clientBundle } from '../packages/client/tsdown.client.ts'
import {
  createClientModuleSystem,
  type ClientBundleRegistration, type ClientModuleLoader, type ClientModuleLoaderTarget,
} from '../packages/client/modules/src/client/index.ts'

const PACKAGE = '@deepseek-ai/dsh-client-chunk-fixture'
const BATCH_URL = `plugins/??${PACKAGE}/client.js&rev=app`
const entryUrl = (rev = '0'): string => `plugins/??${PACKAGE}/client.js&rev=${rev}`
const chunkUrl = (fileName: string, rev = '0'): string => `plugins/${PACKAGE}/${fileName}?rev=${rev}`

/**
 * Module graph: the entry shares `shared.js` with `a.js` and also imports it dynamically; `a.js` and `b.js` share
 * `common.js`, which imports `deep.js`; `c.js` imports `deep.js` alone. The entry and `b.js` each import their own
 * CommonJS package, so Rolldown's helper becomes a runtime chunk that both require.
 */
const SOURCES: Readonly<Record<string, string>> = {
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

/** Chunk group behind each lazy import, without the chunks the entry file carries. */
const LAZY = {
  a: { file: 'client.a.js', hint: ['./client.deep.js', './client.common.js'], exports: { a: ['a', 'shared', ['common', 'deep']] } },
  b: { file: 'client.b.js', hint: ['./client.deep.js', './client.common.js'], exports: { b: ['b', ['common', 'deep'], 'cjs-b'] } },
  c: { file: 'client.c.js', hint: ['./client.deep.js'], exports: { c: ['c', 'deep'] } },
} as const

/** Exports of the fixture entry. */
interface FixtureEntry {
  value: unknown
  loadA(): Promise<unknown>
  loadB(): Promise<unknown>
  loadC(): Promise<unknown>
  loadShared(): Promise<unknown>
}

let root: string
/** Written browser artifacts by file name. */
const artifacts = new Map<string, string>()
/** Mappings of the entry chunk's in-memory source map, which build API consumers read instead of the written file. */
let entryMappings: string | undefined

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'dsh-client-chunk-deps-'))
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
  if (config === undefined) throw new Error('client config missing')
  const builds = await build({ ...config, cwd: root, config: false, tsconfig: false, clean: false, exports: false, report: false, logLevel: 'silent' })
  for (const bundle of builds) {
    for (const output of bundle.chunks) if (output.type === 'chunk' && output.isEntry) entryMappings = output.map?.mappings
    await bundle[Symbol.asyncDispose]()
  }
  for (const file of readdirSync(join(root, 'lib'))) {
    if (file !== 'types') artifacts.set(file, readFileSync(join(root, 'lib', file), 'utf8'))
  }
})

afterAll(() => { rmSync(root, { recursive: true, force: true }) })

function artifact(file: string): string {
  const text = artifacts.get(file)
  if (text === undefined) throw new Error(`fixture artifact missing: ${file}`)
  return text
}

/** Registrations one script performs, in order. */
function registrationsOf(code: string): ClientBundleRegistration[] {
  const registrations: ClientBundleRegistration[] = []
  const load = (registration: ClientBundleRegistration): void => { registrations.push(registration) }
  runInNewContext(code, { window: { __ModuleLoader__: { load } } })
  return registrations
}

/** Package-local `require.async` calls of one script; the minifier chooses the quotes. */
function asyncRequests(code: string): { target: string; deps?: string[] }[] {
  return [...code.matchAll(/require\.async\((["'`])([^"'`]+)\1(?:,\{deps:\[([^\]]*)\]\})?\)/gu)].map(match => ({
    target: match[2]!,
    ...(match[3] === undefined ? {} : { deps: [...match[3].matchAll(/["'`]([^"'`]+)["'`]/gu)].map(item => item[1]!) }),
  }))
}

/** Remove every prefetch hint, as a builder that writes only registration `deps` would. */
const withoutHints = (code: string): string => code.replace(/,\{deps:\[[^\]]*\]\}\)/gu, ')')

interface Harness {
  system: ClientModuleLoader
  target: ClientModuleLoaderTarget
  fetched: string[]
}

/**
 * Real module system over the written artifacts. Combo URLs serve `client.js`; chunk URLs serve their file.
 * `scripts` overrides the text served at a URL; `pending` scripts run before the system exists, as
 * parser-preloaded scripts do.
 */
function boot(options: {
  scripts?: Readonly<Record<string, string>>
  pending?: readonly string[]
  failing?: readonly string[]
} = {}): Harness {
  const fetched: string[] = []
  const target: ClientModuleLoaderTarget = {
    mode: 'queue',
    pendingQueue: [],
    load(registration) { target.pendingQueue.push(registration) },
    create() { throw new Error('the harness creates its module system directly') },
  }
  const run = (code: string): void => { runInNewContext(code, { window: { __ModuleLoader__: target } }) }
  for (const code of options.pending ?? []) run(code)
  const system = createClientModuleSystem(target, { id: '@deepseek-ai/dsh-client-modules', exports: {} }, {
    boot: {
      rev: 'graph',
      entries: [{ id: PACKAGE, url: entryUrl(), rev: '0' }],
      batches: [{ phase: 'application', url: BATCH_URL, rev: 'app', entries: [PACKAGE] }],
    },
    staticModules: [],
    loadBundle: async (url) => {
      fetched.push(url)
      if (options.failing?.includes(url) === true) throw new Error(`bundle script ${url} failed to load`)
      const file = url.includes('/??') ? 'client.js' : /\/([^/?]+)\?rev=/u.exec(url)?.[1] ?? url
      run(options.scripts?.[url] ?? artifact(file))
    },
  })
  return { system, target, fetched }
}

describe('package-local chunk dependency build', () => {
  it('moves the chunks the entry requires into the entry file and deletes their own files', () => {
    expect([...artifacts.keys()].sort()).toEqual([
      'client.a.js', 'client.a.js.map', 'client.b.js', 'client.b.js.map', 'client.c.js', 'client.c.js.map',
      'client.common.js', 'client.common.js.map', 'client.deep.js', 'client.deep.js.map', 'client.js', 'client.js.map',
    ])
    expect(existsSync(join(root, 'lib/client.shared.js'))).toBe(false)
    expect(existsSync(join(root, 'lib/client.rolldown-runtime.js.map'))).toBe(false)
    expect(registrationsOf(artifact('client.js')).map(({ chunk, deps }) => ({ chunk, deps }))).toEqual([
      { chunk: 'client.rolldown-runtime.js', deps: undefined },
      // Rolldown's namespace helper for the dynamic import makes the shared chunk require the runtime chunk.
      { chunk: 'client.shared.js', deps: ['./client.rolldown-runtime.js'] },
      { chunk: undefined, deps: ['./client.rolldown-runtime.js', './client.shared.js'] },
    ])
  })

  it('writes each chunk registration with its direct synchronous chunk requires', () => {
    const depsOf = (file: string): readonly string[] | undefined => registrationsOf(artifact(file))[0]?.deps
    expect(depsOf('client.a.js')).toEqual(['./client.shared.js', './client.common.js'])
    expect(depsOf('client.b.js')).toEqual(['./client.rolldown-runtime.js', './client.common.js'])
    expect(depsOf('client.common.js')).toEqual(['./client.deep.js'])
    expect(depsOf('client.c.js')).toEqual(['./client.deep.js'])
    expect(Object.hasOwn(registrationsOf(artifact('client.deep.js'))[0]!, 'deps')).toBe(false)
  })

  it('hints every lazy chunk group except the chunks the entry file carries', () => {
    expect(asyncRequests(artifact('client.js'))).toEqual(Object.values(LAZY).map(({ file, hint }) => ({ target: `./${file}`, deps: hint })))
    expect(asyncRequests(artifact('client.c.js'))).toEqual([])
  })

  it('keeps a dynamic import of a chunk the entry file carries as a synchronous require', () => {
    expect(artifact('client.js')).toMatch(/Promise\.resolve\(\)\.then\(\(\)\s*=>\s*require\((["'`])\.\/client\.shared\.js\1\)\)/u)
  })

  it('shifts the entry source map past the moved chunks', () => {
    const lines = artifact('client.js').split('\n')
    const map = JSON.parse(artifact('client.js.map')) as { mappings: string }
    expect(entryMappings).toBe(map.mappings)
    const firstMapped = /^;*/u.exec(map.mappings)![0].length
    expect(registrationsOf(lines[firstMapped]!).map(registration => registration.chunk)).toEqual([undefined])
    expect(registrationsOf(lines.slice(0, firstMapped).join('\n')).map(registration => registration.chunk))
      .toEqual(['client.rolldown-runtime.js', 'client.shared.js'])
  })
})

describe('package entry requests', () => {
  it.each([
    ['statically', 'import { value } from "./index.js"\nexport const late = value\n'],
    ['dynamically', 'export const late = () => import("./index.js")\n'],
  ])('rejects a chunk that imports the package entry %s', async (_form, late) => {
    const entryRoot = mkdtempSync(join(tmpdir(), 'dsh-client-entry-import-'))
    try {
      const sourceDir = join(entryRoot, 'lib/types/client')
      mkdirSync(sourceDir, { recursive: true })
      writeFileSync(join(entryRoot, 'package.json'), JSON.stringify({ name: PACKAGE, type: 'module' }))
      writeFileSync(join(sourceDir, 'index.js'), 'export const value = "entry"\nexport const load = () => import("./late.js")\n')
      writeFileSync(join(sourceDir, 'late.js'), late)
      const config = clientBundle(entryRoot, ['lib/types/index.js'])({ env: { DSH_BUILD_FACE: 'client' } })
        .find(candidate => candidate.platform === 'browser')
      if (config === undefined) throw new Error('client config missing')
      await expect(build({
        ...config, cwd: entryRoot, config: false, tsconfig: false,
        write: false, clean: false, exports: false, report: false, logLevel: 'silent',
      })).rejects.toThrow('client.late.js imports the package entry client.js;')
    } finally {
      rmSync(entryRoot, { recursive: true, force: true })
    }
  })
})

describe('package-local chunk dependency runtime', () => {
  it('runs the entry from one script that also registers its chunks', async () => {
    const { system, fetched } = boot()
    const entry = await system.import(PACKAGE, '', {}) as FixtureEntry
    expect(entry.value).toEqual(['shared', 'cjs-entry'])
    await expect(entry.loadShared()).resolves.toMatchObject({ shared: 'shared' })
    expect(fetched).toEqual([BATCH_URL])
  })

  it('downloads a hinted chunk group in one round', async () => {
    const { system, fetched } = boot()
    const entry = await system.import(PACKAGE, '', {}) as FixtureEntry
    const loaded = entry.loadA()
    expect(fetched).toEqual([BATCH_URL, chunkUrl(LAZY.a.file), ...LAZY.a.hint.map(spec => chunkUrl(spec.slice(2)))])
    await expect(loaded).resolves.toEqual(LAZY.a.exports)
    await expect(entry.loadB()).resolves.toEqual(LAZY.b.exports)
    await expect(entry.loadC()).resolves.toEqual(LAZY.c.exports)
    expect(fetched.slice(4)).toEqual([chunkUrl(LAZY.b.file), chunkUrl(LAZY.c.file)])
  })

  it('loads a chunk group through registration deps alone, one level per round', async () => {
    const { system, fetched } = boot({ scripts: { [BATCH_URL]: withoutHints(artifact('client.js')) } })
    const entry = await system.import(PACKAGE, '', {}) as FixtureEntry
    const loaded = entry.loadA()
    expect(fetched).toEqual([BATCH_URL, chunkUrl('client.a.js')])
    await expect(loaded).resolves.toEqual(LAZY.a.exports)
    expect(fetched).toEqual([BATCH_URL, chunkUrl('client.a.js'), chunkUrl('client.common.js'), chunkUrl('client.deep.js')])
  })

  it('names the dependency chain when a required chunk fails to download', async () => {
    const { system } = boot({
      scripts: { [BATCH_URL]: withoutHints(artifact('client.js')) },
      failing: [chunkUrl('client.deep.js')],
    })
    const entry = await system.import(PACKAGE, '', {}) as FixtureEntry
    await expect(entry.loadA()).rejects.toThrow(
      `"${PACKAGE}/client.a.js" not loaded because dependency "${PACKAGE}/client.common.js" failed: `
      + `client-modules: "${PACKAGE}/client.common.js" not loaded because dependency "${PACKAGE}/client.deep.js" failed`,
    )
  })

  it('names the dependency chain when a hinted chunk fails to download', async () => {
    const { system } = boot({ failing: [chunkUrl('client.deep.js')] })
    const entry = await system.import(PACKAGE, '', {}) as FixtureEntry
    const failure = await entry.loadA().then(() => undefined, (error: unknown) => error)
    expect((failure as Error).message).toContain(
      `client-modules: "${PACKAGE}/client.a.js" not loaded because dependency "${PACKAGE}/client.common.js" failed: `
      + `client-modules: "${PACKAGE}/client.common.js" not loaded because dependency "${PACKAGE}/client.deep.js" failed`,
    )
    expect(((failure as Error).cause as Error).message).toContain(`"${PACKAGE}/client.common.js" not loaded`)
  })

  it('rejects a synchronous chunk request before the chunk is registered', async () => {
    const { system, target } = boot()
    runInNewContext(artifact('client.a.js'), { window: { __ModuleLoader__: target } })
    await expect(system.import(`${PACKAGE}/client.a.js`, '', {}))
      .rejects.toThrow(`"${PACKAGE}" required chunk client.shared.js before it was registered`)
  })

  it('completes the chunks of an entry that a preloaded script registered without them', async () => {
    const parts = artifact('client.js').split(/\n(?=window\.__ModuleLoader__\.load\()/u).filter(part => part.trim() !== '')
    const scripts: Record<string, string> = {}
    let entryScript: string | undefined
    for (const part of parts) {
      const chunk = registrationsOf(part)[0]?.chunk
      if (chunk === undefined) entryScript = part
      else scripts[chunkUrl(chunk)] = part
    }
    const { system, fetched } = boot({ scripts, pending: [entryScript!] })
    const entry = await system.import(PACKAGE, '', {}) as FixtureEntry
    expect(entry.value).toEqual(['shared', 'cjs-entry'])
    expect(fetched).toEqual([chunkUrl('client.rolldown-runtime.js'), chunkUrl('client.shared.js')])
  })

  it('re-executes the entry file after invalidation without a duplicate registration', async () => {
    const { system, fetched } = boot()
    await system.import(PACKAGE, '', {})
    system.invalidate(PACKAGE, 'next')
    const entry = await system.import(PACKAGE, '', {}) as FixtureEntry
    expect(entry.value).toEqual(['shared', 'cjs-entry'])
    await expect(entry.loadC()).resolves.toEqual(LAZY.c.exports)
    expect(fetched).toEqual([BATCH_URL, entryUrl('next'), chunkUrl('client.c.js', 'next'), chunkUrl('client.deep.js', 'next')])
  })
})

const PROVIDER = '@deepseek-ai/dsh-client-provider-fixture'
const CONSUMER = '@deepseek-ai/dsh-client-consumer-fixture'
/** Provided module ids of the provider fixture with the source file that re-exports each, as the option maps them. */
const PROVIDED = {
  'cjs-lib': 'src/client/cjs-lib.ts',
  'cjs-lib/extra': 'src/client/cjs-lib-extra.ts',
  'cjs-dom': 'src/client/cjs-dom.ts',
  '@fixture/esm-lib': 'src/client/fixture-esm-lib.ts',
} as const
/** Chunk file of each provided id: the source file's base name under the package's chunk prefix. */
const PROVIDED_CHUNKS = Object.fromEntries(
  Object.keys(PROVIDED).map((id, index) => [id, `client.${Object.values(PROVIDED)[index]!.split('/').pop()!.replace(/\.ts$/u, '')}.js`]),
) as Readonly<Record<keyof typeof PROVIDED, string>>

/**
 * Third-party packages of the provider fixture, by file under `node_modules`: a CommonJS library with a subpath, a
 * CommonJS package that requires the library, and an ES module that imports both, as `react`, `react/jsx-runtime`,
 * `react-dom`, and `@tanstack/react-virtual` relate.
 */
const PROVIDED_PACKAGES: Readonly<Record<string, string>> = {
  'cjs-lib/package.json': JSON.stringify({ name: 'cjs-lib', main: 'index.js' }),
  'cjs-lib/index.js': 'exports.marker = "cjs-lib"\nexports.state = { evaluations: (globalThis.cjsLibEvaluations = (globalThis.cjsLibEvaluations ?? 0) + 1) }\n',
  'cjs-lib/extra.js': 'exports.extra = "cjs-lib/extra"\n',
  'cjs-dom/package.json': JSON.stringify({ name: 'cjs-dom', main: 'index.js' }),
  'cjs-dom/index.js': 'const lib = require("cjs-lib")\nexports.state = lib.state\n',
  '@fixture/esm-lib/package.json': JSON.stringify({ name: '@fixture/esm-lib', type: 'module', exports: './index.js' }),
  '@fixture/esm-lib/index.js': 'import lib, { marker } from "cjs-lib"\nimport { state } from "cjs-dom"\nexport const read = () => [marker, lib.state === state]\n',
}

/** Consumer source: every import form a bundle uses for a module-table request. */
const CONSUMER_SOURCE = [
  'import lib, { marker } from "cjs-lib"',
  'import * as namespace from "cjs-lib"',
  'import { extra } from "cjs-lib/extra"',
  'import { state } from "cjs-dom"',
  'import { read } from "@fixture/esm-lib"',
  'export const seen = { default: lib, marker, namespaceMarker: namespace.marker, extra, sameState: lib.state === state, read: read() }',
].join('\n')

/** Written fixture package: its directory, and its browser config as the package's own tsdown.config.ts would have. */
interface Fixture {
  readonly directory: string
  readonly config: ReturnType<ReturnType<typeof clientBundle>>[number]
}

/** Write one fixture package. */
function fixturePackage(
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
  if (config === undefined) throw new Error('client config missing')
  return { directory, config }
}

describe('provided module build', () => {
  let fixtures: string
  /** Written `lib` files of each fixture package, by package name. */
  const written = new Map<string, Map<string, string>>()

  beforeAll(async () => {
    fixtures = mkdtempSync(join(tmpdir(), 'dsh-client-provides-'))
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
    for (const [name, { directory, config }] of Object.entries(configs)) {
      const builds = await build({ ...config, cwd: directory, config: false, tsconfig: false, clean: false, exports: false, report: false, logLevel: 'silent' })
      for (const bundle of builds) await bundle[Symbol.asyncDispose]()
      written.set(name, new Map(readdirSync(join(directory, 'lib')).filter(file => file !== 'types')
        .map(file => [file, readFileSync(join(directory, 'lib', file), 'utf8')])))
    }
  })

  afterAll(() => { rmSync(fixtures, { recursive: true, force: true }) })

  const script = (name: string): string => written.get(name)!.get('client.js')!
  /** One written artifact of a fixture package. */
  const file = (name: string, artifact: string): string => {
    const text = written.get(name)!.get(artifact)
    if (text === undefined) throw new Error(`fixture artifact missing: ${name}/${artifact}`)
    return text
  }
  const packageUrl = (name: string): string => `plugins/??${name}/client.js&rev=0`
  /** Package a bundle URL belongs to: its own entry, or one of its chunks. */
  const owner = (url: string): string => url.includes(`/??${PROVIDER}/`) || url.includes(`/${PROVIDER}/`) ? PROVIDER : CONSUMER

  /** Real module system over both written entry files; the provider row is `immediately`, as its build requires. */
  function page(): { system: ClientModuleLoader; fetched: string[] } {
    const fetched: string[] = []
    const target: ClientModuleLoaderTarget = {
      mode: 'queue',
      pendingQueue: [],
      load(registration) { target.pendingQueue.push(registration) },
      create() { throw new Error('the harness creates its module system directly') },
    }
    const context = { window: { __ModuleLoader__: target } }
    const system = createClientModuleSystem(target, { id: '@deepseek-ai/dsh-client-modules', exports: {} }, {
      boot: {
        rev: 'graph',
        entries: [PROVIDER, CONSUMER].map(id => ({ id, url: packageUrl(id), rev: '0', immediately: id === PROVIDER })),
        batches: [PROVIDER, CONSUMER].map(id => ({ phase: 'application' as const, url: packageUrl(id), rev: '0', entries: [id] })),
      },
      staticModules: [],
      loadBundle: async (url) => {
        fetched.push(url)
        runInNewContext(url.includes('/??') ? script(owner(url)) : file(owner(url), /\/([^/?]+)\?rev=/u.exec(url)![1]!), context)
      },
    })
    return { system, fetched }
  }

  it('writes one chunk file per provided file and an entry file that only holds the registration', () => {
    expect([...written.get(PROVIDER)!.keys()].filter(file => file.endsWith('.js')).sort()).toEqual([
      'client.cjs-dom.js', 'client.cjs-lib-extra.js', 'client.cjs-lib.js', 'client.fixture-esm-lib.js',
      'client.js', 'client.rolldown-runtime.js',
    ])
    expect(registrationsOf(script(PROVIDER)).map(({ chunk, deps }) => ({ chunk, deps }))).toEqual([
      { chunk: undefined, deps: Object.values(PROVIDED_CHUNKS).map(file => `./${file}`) },
    ])
  })

  it('keeps the implementation in the chunk of the file that re-exports it and requires that chunk elsewhere', () => {
    const registrations = (chunk: string): ClientBundleRegistration[] => registrationsOf(file(PROVIDER, chunk))
    expect(registrations(PROVIDED_CHUNKS['cjs-lib']).map(({ chunk, deps }) => ({ chunk, deps }))).toEqual([
      { chunk: PROVIDED_CHUNKS['cjs-lib'], deps: ['./client.rolldown-runtime.js'] },
    ])
    expect(registrations(PROVIDED_CHUNKS['cjs-lib/extra']).map(({ chunk, deps }) => ({ chunk, deps })))
      .toEqual([{ chunk: PROVIDED_CHUNKS['cjs-lib/extra'], deps: ['./client.rolldown-runtime.js'] }])
    // `cjs-dom` requires `cjs-lib` in its own code; the require names the chunk of the file that provides it.
    expect(registrations(PROVIDED_CHUNKS['cjs-dom']).map(({ chunk, deps }) => ({ chunk, deps })))
      .toEqual([{ chunk: PROVIDED_CHUNKS['cjs-dom'], deps: ['./client.rolldown-runtime.js', './client.cjs-lib.js'] }])
    expect(file(PROVIDER, PROVIDED_CHUNKS['cjs-dom'])).toContain('require("./client.cjs-lib.js")')
    expect(registrations(PROVIDED_CHUNKS['@fixture/esm-lib']).map(({ chunk, deps }) => ({ chunk, deps })))
      .toEqual([{
        chunk: PROVIDED_CHUNKS['@fixture/esm-lib'],
        deps: ['./client.rolldown-runtime.js', './client.cjs-lib.js', './client.cjs-dom.js'],
      }])
    expect(registrations('client.rolldown-runtime.js')).toHaveLength(1)
  })

  it('names each provided id on the entry registration with a function that requires its chunk', () => {
    const provides = registrationsOf(script(PROVIDER)).at(-1)?.provides ?? {}
    expect(Object.keys(provides)).toEqual(Object.keys(PROVIDED))
    const requested: string[] = []
    const require = Object.assign((specifier: string) => { requested.push(specifier); return {} }, {
      async: async () => ({}), asset: (reference: string) => reference,
    })
    for (const produce of Object.values(provides)) produce(require)
    expect(requested).toEqual(Object.values(PROVIDED_CHUNKS).map(file => `./${file}`))
  })

  it('leaves the same ids to the module table in a bundle that does not provide them', () => {
    expect(registrationsOf(script(CONSUMER)).map(({ chunk, provides }) => ({ chunk, provides })))
      .toEqual([{ chunk: undefined, provides: undefined }])
    for (const id of Object.keys(PROVIDED)) expect(script(CONSUMER)).toContain(`require("${id}")`)
  })

  it('answers a consumer bundle with each module\'s exports, from one library instance', async () => {
    const { system, fetched } = page()
    await system.prefetch(PROVIDER)
    expect([...system.loadCache.keys()]).toEqual(['@deepseek-ai/dsh-client-modules'])
    const { seen } = await system.import(CONSUMER, '', {}) as { seen: Record<string, unknown> }
    // A provided id answers with the namespace the providing file exports; every importer sees that one instance.
    const lib = await system.import('cjs-lib', '', {}) as { marker: string; state: { evaluations: number } }
    expect(Object.keys(lib).sort()).toEqual(['default', 'marker', 'state'])
    expect(seen).toMatchObject({
      marker: 'cjs-lib', namespaceMarker: 'cjs-lib', extra: 'cjs-lib/extra', sameState: true, read: ['cjs-lib', true],
    })
    expect(lib.state.evaluations).toBe(1)
    expect((await system.import('cjs-dom', '', {}) as { state: { evaluations: number } }).state).toBe(lib.state)
    // The entry's deps download every provided chunk, each with the bundler runtime chunk the chunks require.
    expect(fetched).toEqual([
      packageUrl(PROVIDER),
      ...Object.values(PROVIDED_CHUNKS).map(chunk => `plugins/${PROVIDER}/${chunk}?rev=0`),
      `plugins/${PROVIDER}/client.rolldown-runtime.js?rev=0`,
      packageUrl(CONSUMER),
    ])
    expect(system.loadCache.get('cjs-lib/extra')).toMatchObject({ ownerId: PROVIDER })
  })

  it('misses the module table for the consumer when the provider script has not run', async () => {
    const { system } = page()
    await expect(system.import(CONSUMER, '', {})).rejects.toThrow('missed the module table')
  })
})

describe('provides option', () => {
  /** Config of a fixture package with the option; nothing is built. */
  function configure(client: Record<string, unknown> | undefined, provides: Readonly<Record<string, string>>): () => Fixture {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-client-provides-option-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    return () => fixturePackage(directory, { name: PROVIDER, ...(client === undefined ? {} : { dsh: { client } }) }, 'export {}', { provides })
  }


  it.each([
    ['declares no Client row', undefined],
    ['declares a row that is not immediately', { platform: 'web' }],
    ['declares immediately: false', { platform: 'web', immediately: false }],
  ])('fails the build of a package that %s', (_case, client) => {
    expect(configure(client, { 'cjs-lib': 'src/client/cjs-lib.ts' })).toThrow(
      `tsdown: ${PROVIDER}: the provides option requires dsh.client.immediately: true — a consumer requires a provided id `
      + 'synchronously and names no supplier, so only a package of the stage-one tier may provide',
    )
    // The same package builds without the option.
    expect(configure(client, {})).not.toThrow()
  })

  it('accepts the option on an immediately package and adds one entry per provided file', () => {
    const { config, directory } = configure({ platform: 'web', immediately: true }, {
      'cjs-lib': 'src/client/cjs-lib.ts',
      '@fixture/esm-lib': 'src/client/fixture-esm-lib.ts',
    })() as Fixture & { config: { entry: Record<string, string> } }
    // The artifact pass bundles the file's tsc output; the chunk is named after the source file either way.
    expect(config.entry).toEqual({
      'client': 'lib/types/client/index.js',
      'cjs-lib': join(directory, 'lib/types/client/cjs-lib.js'),
      'fixture-esm-lib': join(directory, 'lib/types/client/fixture-esm-lib.js'),
    })
  })

  it('fails the build when a provided file is not emitted under the chunk name the entry registration uses', () => {
    const { config } = configure({ platform: 'web', immediately: true }, { 'cjs-lib': 'src/client/cjs-lib.ts' })() as Fixture & {
      config: { plugins: { name?: string; generateBundle?: { handler: (options: object, bundle: Record<string, object>) => void } }[] }
    }
    const generateBundle = config.plugins.find(plugin => plugin.name === 'dsh-client-async-chunk-require')?.generateBundle
    if (generateBundle === undefined) throw new Error('chunk plugin missing')
    const chunk = (fileName: string): object => ({ type: 'chunk', fileName, isEntry: true, code: '', imports: [], map: null })
    const emitted = (provided: string): Record<string, object> => ({ 'client.js': chunk('client.js'), [provided]: chunk(provided) })
    // The bundler renames a chunk whose name is taken; the registration would then require another module.
    expect(() => { generateBundle.handler({}, emitted('client2.cjs-lib.js')) }).toThrow(
      'client bundle compiler: client.js provides "cjs-lib" through client.cjs-lib.js, which the build did not emit as that file\'s chunk',
    )
    expect(() => { generateBundle.handler({}, emitted('client.cjs-lib.js')) }).not.toThrow()
  })

  it.each([PROVIDER, `${PROVIDER}/client`])('fails the build when the map names the package itself as %s', (id) => {
    expect(configure({ platform: 'web', immediately: true }, { [id]: 'src/client/cjs-lib.ts' }))
      .toThrow(`tsdown: ${PROVIDER}: provides lists the package itself ("${id}"), which its entry already answers`)
  })

  it('fails the build when the map names a source file the package does not have', () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-client-provides-missing-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    mkdirSync(join(directory, 'lib/types/client'), { recursive: true })
    writeFileSync(join(directory, 'package.json'), JSON.stringify({
      type: 'module',
      name: PROVIDER,
      dsh: { client: { platform: 'web', immediately: true } },
    }))
    writeFileSync(join(directory, 'lib/types/client/index.js'), 'export {}\n')
    expect(() => clientBundle(directory, ['lib/types/index.js'], { provides: { 'cjs-lib': 'src/client/missing.ts' } })({ env: { DSH_BUILD_FACE: 'client' } }))
      .toThrow(`tsdown: ${PROVIDER}: provided id "cjs-lib" names a source file the package does not have (src/client/missing.ts)`)
  })

  it.each([
    ['two ids name one file', { 'a/b': 'src/client/cjs-lib.ts', 'a-b': 'src/client/cjs-lib.ts' }, '"a-b" reuses the file of an earlier id (src/client/cjs-lib.ts)'],
  ])('fails the build when %s', (_case, provides, message) => {
    expect(configure({ platform: 'web', immediately: true }, provides)).toThrow(`tsdown: ${PROVIDER}: provided id ${message}`)
  })
})
