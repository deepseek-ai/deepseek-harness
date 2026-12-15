import { describe, expect, it, vi } from 'vitest'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import type { AutoReviewRoute } from '../src/types.ts'
import type { CatalogState } from '../src/client/catalog-source.ts'
import { createReviewModelSource } from '../src/client/review-model-source.ts'
import type { AutoReviewSettings } from '../src/client/ReviewSettings.tsx'

const CATALOG: ModelCatalog = {
  default: { provider: 'p', model: 'm' },
  routableProviders: ['p'],
  groups: [{ id: 'p', name: 'P', models: [{ id: 'flash', name: 'Flash' }] }],
  failures: [],
}

const SETTINGS: AutoReviewSettings = { safeCalls: true }

describe('review model source', () => {
  it('names the configured route and observes the catalog only while the route is fixed', () => {
    const form = stubConfigForm<AutoReviewSettings>()
    /** Publish ready settings; undefined leaves the field unset, as the Host reports a never-set route. */
    const publish = (model: AutoReviewRoute | null | undefined): void => {
      form.publish({ status: 'ready', value: model === undefined ? SETTINGS : { ...SETTINGS, model } })
    }
    const catalogStore = createSnapshotStore<CatalogState>({ status: 'idle', value: null, error: null })
    const catalogSubscribe = vi.fn((listener: () => void) => catalogStore.subscribe(listener))
    const source = createReviewModelSource(form.scope, { getSnapshot: () => catalogStore.getSnapshot(), subscribe: catalogSubscribe })
    const listener = vi.fn()
    const off = source.subscribe(listener)
    expect(source.getSnapshot()).toBeUndefined()

    publish(null)
    expect(source.getSnapshot()).toBeNull()
    expect(catalogSubscribe).not.toHaveBeenCalled()

    // A fixed route shows its id until the catalog lists it.
    publish({ provider: 'p', model: 'flash' })
    expect(source.getSnapshot()).toBe('flash')
    expect(catalogSubscribe).toHaveBeenCalledOnce()
    catalogStore.set({ status: 'ready', value: CATALOG, error: null })
    expect(source.getSnapshot()).toBe('Flash')
    publish({ provider: 'p', model: 'flash', reasoningEffort: 'high' })
    expect(catalogSubscribe).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledTimes(4)

    // Returning to the Session model stops observing the catalog.
    publish(undefined)
    expect(source.getSnapshot()).toBeNull()
    catalogStore.set({ status: 'loading', value: CATALOG, error: null })
    expect(listener).toHaveBeenCalledTimes(5)

    publish({ provider: 'p', model: 'flash' })
    off()
    expect(form.listenerCount()).toBe(0)
    catalogStore.set({ status: 'ready', value: CATALOG, error: null })
    publish(null)
    expect(listener).toHaveBeenCalledTimes(6)
  })
})
