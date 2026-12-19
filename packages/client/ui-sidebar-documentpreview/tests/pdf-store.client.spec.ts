/** PDF view preferences survive body remounts without sharing state between tabs. */
import { describe, expect, it } from 'vitest'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { createPdfStore } from '../src/client/pdf/store.ts'

describe('PDF view store', () => {
  it('keeps the reading anchor for each tab, ignores identical updates, and forgets only the closed tab', () => {
    const instance = createPdfStore().create()
    const one = 'one' as TabId
    const two = 'two' as TabId
    instance.actions.position(one, { page: 3, top: 420, left: 64 })
    const before = instance.getSnapshot()
    instance.actions.position(one, { page: 3, top: 420, left: 64 })
    expect(instance.getSnapshot()).toBe(before)
    instance.actions.position(two, { page: 2 })
    expect(instance.getSnapshot().byTab).toEqual({
      one: { position: { page: 3, top: 420, left: 64 } },
      two: { position: { page: 2 } },
    })
    instance.actions.forget(one)
    expect(instance.getSnapshot().byTab).toEqual({ two: { position: { page: 2 } } })
  })

  it('tracks sorted unique failed pages across zoom updates and clears them without dropping view preferences', () => {
    const instance = createPdfStore().create()
    const tab = 'corrupt' as TabId
    const zoomOnly = 'zoom-only' as TabId
    instance.actions.clearFailedPages(tab)
    expect(instance.getSnapshot().byTab).toEqual({})
    instance.actions.zoom(zoomOnly, { kind: 'fixed', scale: 1.25 })
    expect(instance.getSnapshot().byTab[zoomOnly]).toEqual({ position: { page: 1 }, zoom: { kind: 'fixed', scale: 1.25 } })
    instance.actions.failPage(tab, 5)
    instance.actions.failPage(tab, 2)
    instance.actions.failPage(tab, 5)
    expect(instance.getSnapshot().byTab[tab]).toEqual({ position: { page: 1 }, failedPages: [2, 5] })
    instance.actions.zoom(tab, { kind: 'fixed', scale: 1.5 })
    instance.actions.position(tab, { page: 3, top: 510 })
    expect(instance.getSnapshot().byTab[tab]).toEqual({
      position: { page: 3, top: 510 }, zoom: { kind: 'fixed', scale: 1.5 }, failedPages: [2, 5],
    })
    instance.actions.clearFailedPages(tab)
    expect(instance.getSnapshot().byTab[tab]).toEqual({ position: { page: 3, top: 510 }, zoom: { kind: 'fixed', scale: 1.5 } })
    instance.actions.clearFailedPages(tab)
    expect(instance.getSnapshot().byTab[tab]).toEqual({ position: { page: 3, top: 510 }, zoom: { kind: 'fixed', scale: 1.5 } })
  })

  it('creates independent Session store instances', () => {
    const store = createPdfStore()
    const first = store.create()
    const second = store.create()
    first.actions.position('same-tab' as TabId, { page: 2, top: 300 })
    expect(second.getSnapshot().byTab).toEqual({})
  })
})
