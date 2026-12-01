// @vitest-environment jsdom
/**
 * The built `lib/client.js` and its sibling chunk files, executed through the real module system as the Host serves
 * them: the entry registration names the five files that provide module ids, each file registers itself when it
 * arrives, and the first request for a provided id materializes that module. The cases skip when the bundle is not
 * built (`pnpm --filter @deepseek-ai/dsh-client-ui-react bundle`).
 */
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import {
  apply, createClientModuleSystem,
  type ClientBundleRegistration, type ClientModuleLoader, type ClientModuleLoaderTarget, type DshWindow,
} from '@deepseek-ai/dsh-client-modules/client'
import { afterEach, describe, expect, it } from 'vitest'

const ID = '@deepseek-ai/dsh-client-ui-react'
const MODULES_ID = '@deepseek-ai/dsh-client-modules'
const BUNDLE_URL = `plugins/??${ID}/client.js&rev=1`
/** Module ids the row provides, each with the chunk file of the source file that re-exports it. */
const PROVIDED = {
  'react': 'client.react.js',
  'react/jsx-runtime': 'client.react-jsx-runtime.js',
  'react-dom': 'client.react-dom.js',
  'react-dom/client': 'client.react-dom-client.js',
  '@tanstack/react-virtual': 'client.react-virtual.js',
} as const
/** The bundler chunk every emitted chunk requires; the runtime registers it on its own. */
const RUNTIME_CHUNK = 'client.rolldown-runtime.js'
// Vitest runs from the repository root; `import.meta.url` is an http URL in the jsdom pool.
const PACKAGE_DIR = resolve('packages/client/ui-react')
const win = globalThis as DshWindow

function readBundle(): string | undefined {
  try {
    return readFileSync(resolve(PACKAGE_DIR, 'lib/client.js'), 'utf8')
  } catch {
    return undefined
  }
}

/** File the Host serves for one bundle URL: the entry of the combo URL, or the chunk the URL names. */
function servedFile(url: string): string {
  return url.includes('/??') ? 'client.js' : /\/([^/?]+)\?rev=/u.exec(url)![1]!
}

/** Source of the file the Host serves at one bundle URL. */
function servedBundle(url: string): string {
  return readFileSync(resolve(PACKAGE_DIR, 'lib', servedFile(url)), 'utf8')
}

/** Registrations one emitted script performs, in order. */
function registrationsOf(code: string): ClientBundleRegistration[] {
  const registrations: ClientBundleRegistration[] = []
  const load = (registration: ClientBundleRegistration): void => { registrations.push(registration) }
  runInNewContext(code, { window: { __ModuleLoader__: { load } } })
  return registrations
}

/** Execute the bundle as the page does: one classic script in the window scope. */
function execute(code: string): void {
  // The implied-eval ban targets accidental string execution, not this deliberate built-bundle fixture.
  // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call
  new Function(code)()
}

/**
 * A module system whose one graph row is this package, serving its entry and chunk files, with the registrations
 * every script makes recorded in order.
 */
function page(immediately = true): { modules: ClientModuleLoader; registered: ClientBundleRegistration[] } {
  const target: ClientModuleLoaderTarget = {
    mode: 'queue',
    pendingQueue: [],
    load: (registration) => { target.pendingQueue.push(registration) },
    create: options => createClientModuleSystem(target, { id: MODULES_ID, exports: { apply, createClientModuleSystem } }, options),
  }
  win.__ModuleLoader__ = target
  const modules = target.create({
    boot: {
      rev: 'graph',
      entries: [{ id: ID, url: BUNDLE_URL, rev: '1', immediately }],
      batches: [{ phase: 'application', url: BUNDLE_URL, rev: '1', entries: [ID] }],
    },
    staticModules: [],
    loadBundle: async (url) => { execute(servedBundle(url)) },
  })
  const registered: ClientBundleRegistration[] = []
  const register = target.load.bind(target)
  target.load = (registration) => {
    registered.push(registration)
    register(registration)
  }
  return { modules, registered }
}

afterEach(() => {
  delete win.__ModuleLoader__
})

describe('ui-react client artifact', () => {
  const built = readBundle()

  it.skipIf(built === undefined)('names five chunk files in its entry registration and runs no provided module to arrive', async () => {
    const { modules, registered } = page()
    await modules.prefetch(ID)
    // The entry registration names the chunks it provides; its deps download and register them ahead of any import,
    // each chunk after the runtime helper it requires.
    expect(registered.map(registration => registration.chunk))
      .toEqual([undefined, ...Object.values(PROVIDED), RUNTIME_CHUNK])
    const entry = registered[0]!
    expect(entry.provides).toBeDefined()
    expect(Object.keys(entry.provides ?? {})).toEqual(Object.keys(PROVIDED))
    expect(entry.deps).toEqual(Object.values(PROVIDED).map(file => `./${file}`))
    expect([...modules.loadCache.keys()]).toEqual([MODULES_ID])
  })

  it.skipIf(built === undefined)('writes one chunk file per provided module, the bundler runtime, and its entry', () => {
    const files = readdirSync(resolve(PACKAGE_DIR, 'lib')).filter(file => /^client(?:\..+)?\.js$/u.test(file)).sort()
    expect(files).toEqual([...new Set(['client.js', RUNTIME_CHUNK, ...Object.values(PROVIDED)])].sort())
  })

  it.skipIf(built === undefined)('declares the sibling chunks each chunk requires', () => {
    const depsOf = (file: string): readonly string[] => {
      const registration = registrationsOf(readFileSync(resolve(PACKAGE_DIR, 'lib', file), 'utf8'))[0]!
      return registration.deps ?? []
    }
    expect(depsOf(PROVIDED['react'])).toEqual([`./${RUNTIME_CHUNK}`])
    expect(depsOf(PROVIDED['react/jsx-runtime'])).toEqual([`./${RUNTIME_CHUNK}`])
    expect(depsOf(PROVIDED['react-dom'])).toEqual([`./${RUNTIME_CHUNK}`, `./${PROVIDED['react']}`])
    expect(depsOf(PROVIDED['react-dom/client'])).toEqual([`./${RUNTIME_CHUNK}`, `./${PROVIDED['react']}`, `./${PROVIDED['react-dom']}`])
    expect(depsOf(PROVIDED['@tanstack/react-virtual'])).toEqual([`./${RUNTIME_CHUNK}`, `./${PROVIDED['react']}`, `./${PROVIDED['react-dom']}`])
    expect(depsOf(RUNTIME_CHUNK)).toEqual([])
  })

  it.skipIf(built === undefined)('exports only the plugin body from its entry', async () => {
    const { modules } = page()
    const row = await modules.import(`${ID}/client`, '', {}) as Record<string, unknown>
    expect(Object.keys(row)).toEqual(['apply'])
    expect(await modules.import(ID, '', {})).toBe(row)
    // Materializing the entry runs no provided module.
    expect([...modules.loadCache.keys()]).toEqual([MODULES_ID, ID])
  })

  it.skipIf(built === undefined)('answers each provided id with that module\'s exports, owned by the row', async () => {
    const { modules } = page()
    await modules.prefetch(ID)
    const React = await modules.import('react', '', {}) as typeof import('react')
    const runtime = await modules.import('react/jsx-runtime', '', {}) as typeof import('react/jsx-runtime')
    const ReactDom = await modules.import('react-dom', '', {}) as typeof import('react-dom')
    const client = await modules.import('react-dom/client', '', {}) as typeof import('react-dom/client')
    const virtual = await modules.import('@tanstack/react-virtual', '', {}) as typeof import('@tanstack/react-virtual')
    expect([React.useState, runtime.jsx, runtime.jsxs, ReactDom.createPortal, client.createRoot, virtual.useVirtualizer]
      .map(member => typeof member)).toEqual(Array.from({ length: 6 }, () => 'function'))
    // `react-dom/client` is its own module, not the entry of a package named `react-dom`.
    expect(client).not.toBe(ReactDom)
    expect(Object.hasOwn(client, 'createPortal')).toBe(false)
    // Each id answers with the namespace its providing file exports: the CommonJS packages arrive interop-wrapped
    // beside their own `default`, an ES module as its namespace.
    for (const exports of [React, runtime, ReactDom, client]) {
      expect(Object.hasOwn(exports, 'default')).toBe(true)
      expect(Object.hasOwn(exports, '__esModule')).toBe(false)
    }
    for (const id of Object.keys(PROVIDED)) expect(modules.loadCache.get(id), id).toMatchObject({ id, ownerId: ID })
  })

  it.skipIf(built === undefined)('carries one React that its React DOM and TanStack Virtual render with, at the installed version', async () => {
    const { modules } = page()
    await modules.prefetch(ID)
    const React = await modules.import('react', '', {}) as typeof import('react')
    const ReactDom = await modules.import('react-dom', '', {}) as typeof import('react-dom')
    const { createRoot } = await modules.import('react-dom/client', '', {}) as typeof import('react-dom/client')
    const { jsx } = await modules.import('react/jsx-runtime', '', {}) as typeof import('react/jsx-runtime')
    const { useVirtualizer } = await modules.import('@tanstack/react-virtual', '', {}) as typeof import('@tanstack/react-virtual')
    const installed = createRequire(resolve(PACKAGE_DIR, 'package.json'))('react/package.json') as { version: string }
    expect(React.version).toBe(installed.version)
    expect(ReactDom.version).toBe(installed.version)
    // A hook resolves only when the renderer, the component, and the library that calls it share one React instance.
    function Rows(): React.ReactNode {
      const [count] = React.useState(3)
      const parent = React.useRef<HTMLOutputElement>(null)
      const rows = useVirtualizer({ count, getScrollElement: () => parent.current, estimateSize: () => 10 })
      return jsx('output', { ref: parent, children: `${count}:${rows.getTotalSize()}` })
    }
    const container = document.createElement('div')
    const root = createRoot(container)
    ReactDom.flushSync(() => { root.render(jsx(Rows, {})) })
    expect(container.textContent).toBe('3:30')
    root.unmount()
    // The modules that require React required the row's one chunk of it.
    const chunks = [...modules.loadCache.keys()].filter(key => key.startsWith(`${ID}/`))
    expect(chunks.filter(key => key.endsWith('/client.react.js'))).toEqual([`${ID}/client.react.js`])
  })

  it.skipIf(built === undefined)('rejects a second execution of the same chunk file', async () => {
    const { modules } = page()
    await modules.prefetch(ID)
    expect(() => { execute(servedBundle(BUNDLE_URL)) }).toThrow(`client-modules: duplicate factory registration for "${ID}"`)
  })

  it.skipIf(built === undefined)('is rejected by a page whose row for it is not immediately', async () => {
    const { modules } = page(false)
    await expect(modules.prefetch(ID)).rejects.toThrow(
      `"${ID}" cannot provide module ids: only the entry registration of a package whose boot graph row is immediately may`,
    )
    await expect(modules.import('react', '', {})).rejects.toThrow('cannot resolve "react"')
  })

  it.skipIf(built === undefined)('provides a second React instance when its script runs again after invalidation', async () => {
    const { modules } = page()
    await modules.prefetch(ID)
    const first = await modules.import('react', '', {})
    modules.invalidate(ID)
    await expect(modules.import('react', '', {})).rejects.toThrow('cannot resolve "react"')
    await modules.prefetch(ID)
    const second = await modules.import('react', '', {}) as typeof import('react')
    // A bundle that required React before the invalidation keeps `first`; the two instances share no hook state.
    expect(second).not.toBe(first)
    expect(second.version).toBe((first as typeof import('react')).version)
  })
})
