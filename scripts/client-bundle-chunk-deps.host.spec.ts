/**
 * Host build tests for package-local chunk dependencies and the `provides` option:
 * verifies the dynamic Client preset's emitted chunks, entry-merged chunks, registration
 * `deps`, prefetch hints, source-map line shifts, entry-import rejection, and `provides`
 * build validation.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'tsdown'
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { clientBundle } from '../packages/client/tsdown.client.ts'
import {
  buildChunkDepsFixture,
  buildProvidedFixture,
  fixturePackage,
  type Fixture,
} from './client-bundle-chunk-deps-fixtures.ts'
import {
  CONSUMER,
  LAZY,
  PACKAGE,
  PROVIDED,
  PROVIDED_CHUNKS,
  PROVIDER,
  registrationsOf,
  requireArtifact,
} from './client-bundle-chunk-deps-meta.ts'

/** Minimal bundle registration fields inspected from emitted scripts without importing the Client runtime. */
interface BundleRegistration {
  readonly id: string
  readonly chunk?: string
  readonly deps?: readonly string[]
  readonly provides?: Readonly<Record<string, (require: BundleRequire) => unknown>>
}

type BundleRequire = ((specifier: string) => unknown) & {
  async(specifier: string): Promise<unknown>
  asset(reference: string): string
}

let root: string
/** Written browser artifacts by file name. */
let artifacts = new Map<string, string>()
/** Mappings of the entry chunk's in-memory source map, which build API consumers read instead of the written file. */
let entryMappings: string | undefined

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'dsh-client-chunk-deps-'))
  const built = await buildChunkDepsFixture(root)
  artifacts = built.artifacts
  entryMappings = built.entryMappings
})

afterAll(() => { rmSync(root, { recursive: true, force: true }) })

const artifact = (file: string): string => requireArtifact(artifacts, '', file)
const bundleRegistrations = (code: string): BundleRegistration[] => registrationsOf<BundleRegistration>(code)

/** Package-local `require.async` calls of one script; the minifier chooses the quotes. */
function asyncRequests(code: string): { target: string; deps?: string[] }[] {
  return [...code.matchAll(/require\.async\((["'`])([^"'`]+)\1(?:,\{deps:\[([^\]]*)\]\})?\)/gu)].map(match => ({
    target: match[2]!,
    ...(match[3] === undefined ? {} : { deps: [...match[3].matchAll(/["'`]([^"'`]+)["'`]/gu)].map(item => item[1]!) }),
  }))
}

describe('package-local chunk dependency build', () => {
  it('moves the chunks the entry requires into the entry file and deletes their own files', () => {
    expect([...artifacts.keys()].sort()).toEqual([
      'client.a.js', 'client.a.js.map', 'client.b.js', 'client.b.js.map', 'client.c.js', 'client.c.js.map',
      'client.common.js', 'client.common.js.map', 'client.deep.js', 'client.deep.js.map', 'client.js', 'client.js.map',
    ])
    expect(existsSync(join(root, 'lib/client.shared.js'))).toBe(false)
    expect(existsSync(join(root, 'lib/client.rolldown-runtime.js.map'))).toBe(false)
    expect(bundleRegistrations(artifact('client.js')).map(({ chunk, deps }) => ({ chunk, deps }))).toEqual([
      { chunk: 'client.rolldown-runtime.js', deps: undefined },
      // Rolldown's namespace helper for the dynamic import makes the shared chunk require the runtime chunk.
      { chunk: 'client.shared.js', deps: ['./client.rolldown-runtime.js'] },
      { chunk: undefined, deps: ['./client.rolldown-runtime.js', './client.shared.js'] },
    ])
  })

  it('writes each chunk registration with its direct synchronous chunk requires', () => {
    const depsOf = (file: string): readonly string[] | undefined => bundleRegistrations(artifact(file))[0]?.deps
    expect(depsOf('client.a.js')).toEqual(['./client.shared.js', './client.common.js'])
    expect(depsOf('client.b.js')).toEqual(['./client.rolldown-runtime.js', './client.common.js'])
    expect(depsOf('client.common.js')).toEqual(['./client.deep.js'])
    expect(depsOf('client.c.js')).toEqual(['./client.deep.js'])
    expect(Object.hasOwn(bundleRegistrations(artifact('client.deep.js'))[0]!, 'deps')).toBe(false)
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
    expect(bundleRegistrations(lines[firstMapped]!).map(registration => registration.chunk)).toEqual([undefined])
    expect(bundleRegistrations(lines.slice(0, firstMapped).join('\n')).map(registration => registration.chunk))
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

describe('provided module build', () => {
  let fixtures: string
  /** Written `lib` files of each fixture package, by package name. */
  let written = new Map<string, Map<string, string>>()

  beforeAll(async () => {
    fixtures = mkdtempSync(join(tmpdir(), 'dsh-client-provides-'))
    // A directory link reproduces the macOS /var alias on every platform.
    const directory = join(fixtures, 'real')
    const linked = join(fixtures, 'linked')
    mkdirSync(directory)
    symlinkSync(directory, linked, process.platform === 'win32' ? 'junction' : 'dir')
    written = await buildProvidedFixture(linked)
  })

  afterAll(() => { rmSync(fixtures, { recursive: true, force: true }) })

  const file = (name: string, artifactName: string): string => requireArtifact(written.get(name)!, `${name}/`, artifactName)
  const script = (name: string): string => file(name, 'client.js')

  it('writes one chunk file per provided file and an entry file that only holds the registration', () => {
    expect([...written.get(PROVIDER)!.keys()].filter(name => name.endsWith('.js')).sort()).toEqual([
      'client.cjs-dom.js', 'client.cjs-lib-extra.js', 'client.cjs-lib.js', 'client.fixture-esm-lib.js',
      'client.js', 'client.rolldown-runtime.js',
    ])
    expect(bundleRegistrations(script(PROVIDER)).map(({ chunk, deps }) => ({ chunk, deps }))).toEqual([
      { chunk: undefined, deps: Object.values(PROVIDED_CHUNKS).map(name => `./${name}`) },
    ])
  })

  it('keeps the implementation in the chunk of the file that re-exports it and requires that chunk elsewhere', () => {
    const registrations = (chunk: string): BundleRegistration[] => bundleRegistrations(file(PROVIDER, chunk))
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
    const provides = bundleRegistrations(script(PROVIDER)).at(-1)?.provides ?? {}
    expect(Object.keys(provides)).toEqual(Object.keys(PROVIDED))
    const requested: string[] = []
    const require: BundleRequire = Object.assign((specifier: string) => { requested.push(specifier); return {} }, {
      async: async () => ({}), asset: (reference: string) => reference,
    })
    for (const produce of Object.values(provides)) produce(require)
    expect(requested).toEqual(Object.values(PROVIDED_CHUNKS).map(name => `./${name}`))
  })

  it('leaves the same ids to the module table in a bundle that does not provide them', () => {
    expect(bundleRegistrations(script(CONSUMER)).map(({ chunk, provides }) => ({ chunk, provides })))
      .toEqual([{ chunk: undefined, provides: undefined }])
    for (const id of Object.keys(PROVIDED)) expect(script(CONSUMER)).toContain(`require("${id}")`)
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

  it.each(['src/client/cjs-lib.ts', './src/client/cjs-lib.ts', 'src/linked/cjs-lib.ts'])(
    'rejects a second provided id for the same file via %s', (alias) => {
      const file = 'src/client/cjs-lib.ts'
      const { directory } = configure({ platform: 'web', immediately: true }, { 'a/b': file })()
      symlinkSync(join(directory, 'src/client'), join(directory, 'src/linked'), process.platform === 'win32' ? 'junction' : 'dir')
      const provides = { 'a/b': file, 'a-b': alias }
      expect(() => clientBundle(directory, ['lib/types/index.js'], { provides })({ env: { DSH_BUILD_FACE: 'client' } }))
        .toThrow(`tsdown: ${PROVIDER}: provided id "a-b" reuses the file of an earlier id (${alias})`)
    },
  )

  it('rejects two provided sources that share one compiled input', () => {
    const provides = { 'a/b': 'src/client/cjs-lib.ts', 'a-b': 'src/client/cjs-lib.tsx' }
    expect(configure({ platform: 'web', immediately: true }, provides))
      .toThrow(`tsdown: ${PROVIDER}: provided id "a-b" reuses the file of an earlier id (src/client/cjs-lib.tsx)`)
  })
})
