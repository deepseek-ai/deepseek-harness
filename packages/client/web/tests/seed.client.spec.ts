import * as Cordis from '@deepseek-ai/cordis'
import { createClientModuleSystem, type ClientModuleLoaderTarget } from '@deepseek-ai/dsh-client-modules/client'
import type { ClientBundleRequire, DshClientModuleManifest } from '@deepseek-ai/dsh-package-manifest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Zod from 'zod'
import { PLATFORM_MODULES, STATIC_MODULE_MANIFEST_EXPORT } from '../src/platform.ts'

const STORE = '@deepseek-ai/dsh-client-store'
/** What the mocked client-store exports as its `staticLinked` manifest; a source import carries none. */
const store = vi.hoisted((): { manifest: unknown } => ({ manifest: undefined }))

vi.mock('@deepseek-ai/dsh-client-store', () => ({ get [STATIC_MODULE_MANIFEST_EXPORT]() { return store.manifest } }))

afterEach(() => { vi.resetModules() })

async function seed(manifest: unknown): Promise<readonly DshClientModuleManifest[]> {
  store.manifest = manifest
  const { getStaticModules } = await import('../src/seed.ts')
  return getStaticModules()
}

describe('Web shell seed', () => {
  it('registers Cordis under both names, Zod, and the client-store manifest, and no id of the React row', async () => {
    const manifest: DshClientModuleManifest = { id: STORE, factory: () => ({}) }
    const seeded = await seed(manifest)
    expect(seeded.map(module => module.id)).toEqual(['@deepseek-ai/cordis', 'cordis', 'zod', STORE])
    const require: ClientBundleRequire = Object.assign(
      (specifier: string): unknown => { throw new Error(`a shell seed requires no module, got ${specifier}`) },
      {
        async: (specifier: string): Promise<unknown> => Promise.reject(new Error(`a shell seed requires no module, got ${specifier}`)),
        asset: (reference: string): string => reference,
      },
    )
    expect(seeded[0]?.factory(require)).toBe(Cordis)
    expect(seeded[1]?.factory(require)).toBe(Cordis)
    expect(seeded[2]?.factory(require)).toBe(Zod)
    expect(seeded[3]).toBe(manifest)
    // The other platform modules arrive from Client rows; a seeded `provides` would be rejected at registration.
    const rows = PLATFORM_MODULES.filter(id => !seeded.some(module => module.id === id))
    expect(rows).toEqual(expect.arrayContaining(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@tanstack/react-virtual']))
    expect(seeded.every(module => module.provides === undefined)).toBe(true)
  })

  it('gives a bundle importing Cordis under either name one module instance', async () => {
    const seeded = await seed({ id: STORE, factory: () => ({}) })
    const url = 'plugins/??consumer/client.js&rev=app'
    const target: ClientModuleLoaderTarget = {
      mode: 'queue',
      pendingQueue: [],
      load(registration) { target.pendingQueue.push(registration) },
      create() { throw new Error('the test creates its module system directly') },
    }
    const system = createClientModuleSystem(target, { id: '@deepseek-ai/dsh-client-modules', exports: {} }, {
      boot: {
        rev: 'graph',
        entries: [{ id: 'consumer', url: 'plugins/??consumer/client.js&rev=0', rev: '0' }],
        batches: [{ phase: 'application', url, rev: 'app', entries: ['consumer'] }],
      },
      staticModules: seeded,
      loadBundle: (loaded) => {
        if (loaded !== url) throw new Error(`unexpected bundle ${loaded}`)
        target.load({ id: 'consumer', factory: require => ({ upstream: require('cordis'), published: require('@deepseek-ai/cordis') }) })
        return Promise.resolve()
      },
    })
    const exports = await system.import('consumer') as { upstream: unknown; published: unknown }
    expect(exports.upstream).toBe(exports.published)
    expect(exports.upstream).toHaveProperty('Context')
  })

  it('rejects a client-store that was not built with staticLinked', async () => {
    await expect(seed(undefined)).rejects.toThrow(`web boot: ${STORE} must be built with staticLinked before shell assembly`)
    await expect(seed({ id: 'another', factory: () => ({}) })).rejects.toThrow('must be built with staticLinked')
  })
})
