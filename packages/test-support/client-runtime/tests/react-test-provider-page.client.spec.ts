// @vitest-environment jsdom
/**
 * The page-level path of the test React provider: the real Web shell boot (`AppWebEntry` over the production module
 * system) takes the provider's queued registration, and registers the product row's ids again only when a page
 * preloads them itself. Behavior of the provided ids lives in
 * [assembly-react-test-provider.client.spec.ts](assembly-react-test-provider.client.spec.ts).
 */
import type {
  ClientBundleRegistration, ClientModuleLoaderTarget, DshWindow, WebBootGraph,
} from '@deepseek-ai/dsh-client-modules/client'
import { createClientModuleSystem } from '@deepseek-ai/dsh-client-modules/client'
import { AppWebEntry } from '@deepseek-ai/dsh-client-web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountReactTestProvider, REACT_TEST_PROVIDER_ID } from '../src/assembly/react-test-provider.ts'

const BOOTSTRAP_ID = '@deepseek-ai/dsh-client-modules'
const PRODUCT_ROW = '@deepseek-ai/dsh-client-ui-react'
const CONSUMER = 'test/react-page-consumer'
const OTHER_PROVIDER = 'test/other-react-provider'

// The product seed reads compiled manifests this source-only page has none of; the page supplies its registrations.
vi.mock('@deepseek-ai/dsh-client-web/src/seed.ts', () => ({ getStaticModules: () => [] }))

const win = globalThis as DshWindow

afterEach(() => {
  delete win.__DSH_BOOT__
  delete win.__ModuleLoader__
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** The page's graph: the bootstrap, the product React row, and one consumer that the test page preloads a factory for. */
function graph(): WebBootGraph {
  return {
    rev: 'page',
    entries: [
      { id: BOOTSTRAP_ID, url: `plugins/${BOOTSTRAP_ID}/client.js`, rev: 'page' },
      { id: PRODUCT_ROW, url: `plugins/${PRODUCT_ROW}/client.js`, rev: 'page', immediately: true },
      { id: CONSUMER, url: `plugins/${CONSUMER}/client.js`, rev: 'page' },
    ],
    batches: [{
      phase: 'application',
      url: 'plugins/page.js',
      rev: 'page',
      entries: [BOOTSTRAP_ID, PRODUCT_ROW, CONSUMER],
    }],
  }
}

/**
 * Install the loader facade the HTML bootstrap owns, in queue mode, with the bootstrap module answered by an empty
 * face: the full shell plugin composition is beside this subject.
 * @returns The facade.
 */
function installFacade(): ClientModuleLoaderTarget {
  const pendingQueue: ClientBundleRegistration[] = []
  const target: ClientModuleLoaderTarget = {
    mode: 'queue',
    pendingQueue,
    load: (registration) => { pendingQueue.push(registration) },
    create: (options) => {
      const system = createClientModuleSystem(target, { id: BOOTSTRAP_ID, exports: {} }, options)
      target.mode = 'live'
      return system
    },
  }
  win.__ModuleLoader__ = target
  return target
}

describe('test React provider on a page', () => {
  it('boots the shell with the provider row in the product row’s place and no product bundle', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const container = document.createElement('div')
    document.body.append(container)
    const boot = graph()
    const target = installFacade()
    // The parser-preloaded batch registers every row's factory; the provider row needs none.
    target.load({ id: CONSUMER, factory: () => ({ apply() {} }) })
    const mounted = mountReactTestProvider(boot, target)
    win.__DSH_BOOT__ = mounted
    const entry = new AppWebEntry(container, {
      loadBundle: async (url) => { throw new Error(`the page loads no script: ${url}`) },
    })
    await entry.run()
    // The shell reached the module system, whose drain took the provider registration before any row imported.
    expect(target.mode).toBe('live')
    expect(mounted.entries.map(row => row.id)).toEqual([BOOTSTRAP_ID, REACT_TEST_PROVIDER_ID, CONSUMER])
    expect(mounted.batches[0]?.entries).toEqual([BOOTSTRAP_ID, REACT_TEST_PROVIDER_ID, CONSUMER])
    await entry.dispose()
  })

  it('refuses a page whose preloaded scripts already answer a provided id', () => {
    const target = installFacade()
    const boot = graph()
    // A stage-one row that answers `react` itself, as a page still seeding React into the module table would.
    target.load({
      id: OTHER_PROVIDER,
      factory: () => ({ apply() {} }),
      provides: { 'react': () => ({}) },
    })
    const mounted = mountReactTestProvider({
      ...boot,
      entries: [...boot.entries, { id: OTHER_PROVIDER, url: `plugins/${OTHER_PROVIDER}/client.js`, rev: 'page', immediately: true }],
      batches: boot.batches.map(batch => ({ ...batch, entries: [...batch.entries, OTHER_PROVIDER] })),
    }, target)
    expect(() => target.create({ boot: mounted, staticModules: [] }))
      .toThrow(`"${REACT_TEST_PROVIDER_ID}" cannot provide "react": "${OTHER_PROVIDER}" already provides it`)
  })
})
