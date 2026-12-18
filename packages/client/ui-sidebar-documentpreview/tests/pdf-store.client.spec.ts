/** PDF view preferences survive body remounts without sharing state between tabs. */
import { describe, expect, it } from 'vitest'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { createPdfStore } from '../src/client/pdf/store.ts'

describe('PDF view store', () => {
  it('keeps the last visible page for each tab and forgets only the closed tab', () => {
    const instance = createPdfStore().create()
    const one = 'one' as TabId
    const two = 'two' as TabId
    instance.actions.page(one, 3)
    instance.actions.page(two, 2)
    expect(instance.getSnapshot().byTab).toEqual({ one: { page: 3 }, two: { page: 2 } })
    instance.actions.forget(one)
    expect(instance.getSnapshot().byTab).toEqual({ two: { page: 2 } })
  })

  it('tracks sorted unique failed pages across zoom updates and clears them without dropping view preferences', () => {
    const instance = createPdfStore().create()
    const tab = 'corrupt' as TabId
    instance.actions.clearFailedPages(tab)
    expect(instance.getSnapshot().byTab).toEqual({})
    instance.actions.failPage(tab, 5)
    instance.actions.failPage(tab, 2)
    instance.actions.failPage(tab, 5)
    expect(instance.getSnapshot().byTab[tab]).toEqual({ page: 1, failedPages: [2, 5] })
    instance.actions.zoom(tab, { kind: 'fixed', scale: 1.5 })
    instance.actions.page(tab, 3)
    expect(instance.getSnapshot().byTab[tab]).toEqual({ page: 3, zoom: { kind: 'fixed', scale: 1.5 }, failedPages: [2, 5] })
    instance.actions.clearFailedPages(tab)
    expect(instance.getSnapshot().byTab[tab]).toEqual({ page: 3, zoom: { kind: 'fixed', scale: 1.5 } })
    instance.actions.clearFailedPages(tab)
    expect(instance.getSnapshot().byTab[tab]).toEqual({ page: 3, zoom: { kind: 'fixed', scale: 1.5 } })
  })

  it('creates independent Session store instances', () => {
    const store = createPdfStore()
    const first = store.create()
    const second = store.create()
    first.actions.page('same-tab' as TabId, 2)
    expect(second.getSnapshot().byTab).toEqual({})
  })
})
