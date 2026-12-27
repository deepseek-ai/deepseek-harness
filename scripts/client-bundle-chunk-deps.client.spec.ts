/**
 * Client runtime tests for package-local chunk dependencies and provided modules:
 * boots the real Client module system over fixture artifacts built by the Host-side
 * preset (`client-bundle-chunk-deps-fixtures.ts` in a Node subprocess) so the Client
 * aggregate never imports Host build modules.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createClientModuleSystem,
  type ClientBundleRegistration, type ClientModuleLoader, type ClientModuleLoaderTarget,
} from '../packages/client/modules/src/client/index.ts'
import {
  CONSUMER,
  LAZY,
  PACKAGE,
  PROVIDED_CHUNKS,
  PROVIDER,
  readLibFiles,
  registrationsOf,
  requireArtifact,
} from './client-bundle-chunk-deps-meta.ts'

const FIXTURE_BUILDER = resolve(import.meta.dirname, 'client-bundle-chunk-deps-fixtures.ts')
const TSX_HOOK = import.meta.resolve('tsx/esm')

const BATCH_URL = `plugins/??${PACKAGE}/client.js&rev=app`
const entryUrl = (rev = '0'): string => `plugins/??${PACKAGE}/client.js&rev=${rev}`
const chunkUrl = (fileName: string, rev = '0'): string => `plugins/${PACKAGE}/${fileName}?rev=${rev}`

/** Exports of the fixture entry. */
interface FixtureEntry {
  value: unknown
  loadA(): Promise<unknown>
  loadB(): Promise<unknown>
  loadC(): Promise<unknown>
  loadShared(): Promise<unknown>
}

function buildFixture(mode: 'chunk-deps' | 'provides', targetDir: string): void {
  execFileSync(process.execPath, ['--import', TSX_HOOK, FIXTURE_BUILDER, mode, targetDir], { stdio: 'pipe' })
}

/** Remove every prefetch hint, as a builder that writes only registration `deps` would. */
const withoutHints = (code: string): string => code.replace(/,\{deps:\[[^\]]*\]\}\)/gu, ')')

interface Harness {
  system: ClientModuleLoader
  target: ClientModuleLoaderTarget
  fetched: string[]
}

let root: string
/** Written browser artifacts by file name. */
let artifacts = new Map<string, string>()

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'dsh-client-chunk-deps-runtime-'))
  buildFixture('chunk-deps', root)
  artifacts = readLibFiles(root)
}, 30_000)

afterAll(() => { rmSync(root, { recursive: true, force: true }) })

const artifact = (file: string): string => requireArtifact(artifacts, '', file)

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
      const chunk = registrationsOf<ClientBundleRegistration>(part)[0]?.chunk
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

describe('provided module runtime', () => {
  let fixtures: string
  /** Written `lib` files of each fixture package, by package name. */
  const written = new Map<string, Map<string, string>>()

  beforeAll(() => {
    fixtures = mkdtempSync(join(tmpdir(), 'dsh-client-provides-runtime-'))
    buildFixture('provides', fixtures)
    written.set(PROVIDER, readLibFiles(join(fixtures, 'provider')))
    written.set(CONSUMER, readLibFiles(join(fixtures, 'consumer')))
  }, 30_000)

  afterAll(() => {
    written.clear()
    rmSync(fixtures, { recursive: true, force: true })
  })
  const packageUrl = (name: string): string => `plugins/??${name}/client.js&rev=0`
  const owner = (url: string): string => url.includes(`/??${PROVIDER}/`) || url.includes(`/${PROVIDER}/`) ? PROVIDER : CONSUMER
  const servedArtifact = (url: string): string => {
    const pkg = owner(url)
    const name = url.includes('/??') ? 'client.js' : /\/([^/?]+)\?rev=/u.exec(url)![1]!
    return requireArtifact(written.get(pkg)!, `${pkg}/`, name)
  }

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
        runInNewContext(servedArtifact(url), context)
      },
    })
    return { system, fetched }
  }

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
