import { describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createSectionLedger } from '../src/client/section-ledger.ts'
import type { PluginSectionSnapshot } from '../src/client/slot-contract.ts'

describe('createSectionLedger', () => {
  it('orders sections, lazily subscribes to section sources, and removes disposed sections', () => {
    const { registry, source } = createSectionLedger()
    const subA = vi.fn()
    const unsubA = vi.fn()
    const storeA = createSnapshotStore<PluginSectionSnapshot>({ label: 'Second', entries: [] })
    const storeB = createSnapshotStore<PluginSectionSnapshot>({ label: 'First', entries: [] })

    const disposeA = registry.register({
      id: 'b',
      order: 10,
      source: {
        getSnapshot: () => storeA.getSnapshot(),
        subscribe: (listener) => {
          subA()
          const off = storeA.subscribe(listener)
          return () => { unsubA(); off() }
        },
      },
    })
    const disposeB = registry.register({ id: 'a', order: 0, source: storeB })

    // No subscribers yet, so section sources are not attached.
    expect(subA).not.toHaveBeenCalled()
    const snap1 = source.getSnapshot()
    expect(snap1.map(item => item.id)).toEqual(['a', 'b'])
    expect(source.getSnapshot()).toBe(snap1)

    const onUpdate = vi.fn()
    const offPage = source.subscribe(onUpdate)
    expect(subA).toHaveBeenCalledTimes(1)

    storeA.set({ label: 'Second Updated', entries: [] })
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(source.getSnapshot().find(item => item.id === 'b')?.snapshot.label).toBe('Second Updated')

    // Re-registering an existing id replaces it cleanly; stale disposer is a no-op.
    const storeA2 = createSnapshotStore<PluginSectionSnapshot>({ label: 'Replaced', entries: [] })
    const disposeA2 = registry.register({ id: 'b', source: storeA2 })
    expect(unsubA).toHaveBeenCalledTimes(1)
    disposeA()
    expect(source.getSnapshot().map(item => item.id)).toEqual(['a', 'b'])

    // Default order ties break by registration sequence.
    const storeC = createSnapshotStore<PluginSectionSnapshot>({ label: 'Third', entries: [] })
    const disposeC = registry.register({ id: 'c', source: storeC })
    expect(source.getSnapshot().map(item => item.id)).toEqual(['a', 'b', 'c'])

    disposeC()
    disposeA2()
    disposeB()
    expect(source.getSnapshot()).toEqual([])

    offPage()
  })

  it('detaches section sources when the last page subscriber leaves', () => {
    const { registry, source } = createSectionLedger()
    const unsub = vi.fn()
    const store = createSnapshotStore<PluginSectionSnapshot>({ label: 'Connectors', entries: [] })
    registry.register({
      id: 'connectors',
      source: {
        getSnapshot: () => store.getSnapshot(),
        subscribe: (listener) => {
          const off = store.subscribe(listener)
          return () => { unsub(); off() }
        },
      },
    })
    const off1 = source.subscribe(() => {})
    const off2 = source.subscribe(() => {})
    off1()
    expect(unsub).not.toHaveBeenCalled()
    off2()
    expect(unsub).toHaveBeenCalledTimes(1)

    // Disposing a section while no page listener is subscribed is a safe no-op for detach.
    const disposeIdle = registry.register({ id: 'idle', source: store })
    disposeIdle()
  })

  it('invalidates cached snapshots when the last subscriber leaves so remount reads fresh section state', () => {
    const { registry, source } = createSectionLedger()
    const store = createSnapshotStore<PluginSectionSnapshot>({ label: 'Before', entries: [] })
    registry.register({ id: 'connectors', source: store })

    const off = source.subscribe(() => {})
    expect(source.getSnapshot()[0]?.snapshot.label).toBe('Before')
    off()

    // Upstream changes while no page is mounted must be reflected on remount.
    store.set({ label: 'After', entries: [] })
    expect(source.getSnapshot()[0]?.snapshot.label).toBe('After')

    // Even if getSnapshot() was read before resubscribing, resubscribing marks dirty before re-attaching.
    store.set({ label: 'After Remount', entries: [] })
    const off2 = source.subscribe(() => {})
    expect(source.getSnapshot()[0]?.snapshot.label).toBe('After Remount')
    off2()
  })
})
