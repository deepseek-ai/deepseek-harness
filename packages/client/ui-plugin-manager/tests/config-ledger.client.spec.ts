/** The projection of the plugins carrying configuration: what it reads from the ledgers and when it moves. */

import { describe, expect, it, vi } from 'vitest'
import { configLedgerSource, rowConfigKey } from '../src/client/config-ledger.ts'
import { tabLedgerSource } from '../src/client/tab-ledger.ts'

interface Registration {
  options: { id?: string; key?: string; label?: string | (() => string) }
  module?: string
}

/** A slot registry and locale stand-in: ledgers by slot, versions that move on registration, and a locale revision. */
function bench() {
  const entries: Record<string, Registration[]> = { 'plugins.item': [], 'plugins.item.control': [], 'plugins.bundle.config': [], 'plugins.row.config': [], 'plugins.tab': [], 'settings.section': [] }
  const versions: Record<string, number> = { 'plugins.item': 0, 'plugins.item.control': 0, 'plugins.bundle.config': 0, 'plugins.row.config': 0, 'plugins.tab': 0, 'settings.section': 0 }
  const listeners = new Map<string, Set<() => void>>()
  const localeListeners = new Set<() => void>()
  let revision = 0
  const ctx = {
    slots: {
      entries: (name: string) => entries[name] ?? [],
      getVersion: (name: string) => versions[name] ?? 0,
      subscribe: (name: string, listener: () => void) => {
        const set = listeners.get(name) ?? new Set<() => void>()
        set.add(listener)
        listeners.set(name, set)
        return () => { set.delete(listener) }
      },
    },
    locale: {
      getSnapshot: () => ({ revision }),
      subscribe: (listener: () => void) => {
        localeListeners.add(listener)
        return () => { localeListeners.delete(listener) }
      },
    },
  }
  return {
    ctx: ctx as never,
    register: (name: string, options: Registration['options'], module?: string): void => {
      entries[name]?.push(module === undefined ? { options } : { options, module })
      versions[name] = (versions[name] ?? 0) + 1
      for (const listener of listeners.get(name) ?? []) listener()
    },
    setLocale: (): void => {
      revision += 1
      for (const listener of localeListeners) listener()
    },
    listenerCount: (): number => [...listeners.values()].reduce((count, set) => count + set.size, 0) + localeListeners.size,
  }
}

describe('configLedgerSource', () => {
  it('projects the official items in ledger order with locale-following labels, and the bundle and row keys', () => {
    const b = bench()
    const source = configLedgerSource(b.ctx)
    expect(source.getSnapshot()).toEqual({ items: [], itemControls: new Set(), bundles: new Set(), rows: new Set(), sections: [] })

    let title = 'Shell'
    b.register('plugins.item', { id: 'bash', label: () => title })
    b.register('plugins.item', { id: 'loop', label: 'Agent loop' })
    b.register('plugins.item.control', { key: 'ui-cua' })
    b.register('plugins.bundle.config', { key: 'dsh-x' })
    b.register('plugins.row.config', { key: rowConfigKey('dsh-x', 'row') })
    b.register('settings.section', { id: 'timeline', label: () => title }, '@scope/dsh-timeline')
    b.register('settings.section', { id: 'loose', label: 'Loose' })

    expect(source.getSnapshot()).toEqual({
      items: [{ id: 'bash', label: 'Shell' }, { id: 'loop', label: 'Agent loop' }],
      itemControls: new Set(['ui-cua']),
      bundles: new Set(['dsh-x']),
      rows: new Set(['dsh-x#row']),
      sections: [{ id: 'timeline', label: 'Shell', module: '@scope/dsh-timeline' }, { id: 'loose', label: 'Loose' }],
    })
    // A label thunk is re-read when the locale moves, not before.
    title = '终端'
    expect(source.getSnapshot().items[0]?.label).toBe('Shell')
    b.setLocale()
    expect(source.getSnapshot().items[0]?.label).toBe('终端')
  })

  it('lists an entry without a label under an empty title and skips a keyed entry without a key', () => {
    const b = bench()
    const source = configLedgerSource(b.ctx)
    b.register('plugins.item', { id: 'bare' })
    b.register('plugins.bundle.config', {})
    b.register('settings.section', { id: 'unlabelled' })

    expect(source.getSnapshot()).toEqual({
      items: [{ id: 'bare', label: '' }], itemControls: new Set(), bundles: new Set(), rows: new Set(), sections: [{ id: 'unlabelled', label: 'unlabelled' }],
    })
  })

  it('keeps its snapshot until a ledger or the locale moves, and follows every source while subscribed', () => {
    const b = bench()
    const source = configLedgerSource(b.ctx)
    const first = source.getSnapshot()
    expect(source.getSnapshot()).toBe(first)
    const listener = vi.fn()
    const off = source.subscribe(listener)

    b.register('plugins.item', { id: 'bash', label: 'Shell' })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(source.getSnapshot()).not.toBe(first)
    b.setLocale()
    expect(listener).toHaveBeenCalledTimes(2)

    off()
    expect(b.listenerCount()).toBe(0)
    b.register('plugins.item', { id: 'loop', label: 'Loop' })
    expect(listener).toHaveBeenCalledTimes(2)
  })
})

describe('tabLedgerSource', () => {
  it('projects contributed tabs with locale-following labels, keeps its snapshot between changes, and unsubscribes', () => {
    const b = bench()
    const source = tabLedgerSource(b.ctx)
    expect(source.getSnapshot()).toEqual([])
    let label = 'Discover'
    const listener = vi.fn()
    const off = source.subscribe(listener)
    b.register('plugins.tab', { id: 'discover', label: () => label })
    b.register('plugins.tab', { id: 'unlabelled' })
    expect(listener).toHaveBeenCalledTimes(2)
    const first = source.getSnapshot()
    expect(first).toEqual([{ id: 'discover', label: 'Discover' }, { id: 'unlabelled', label: '' }])
    expect(source.getSnapshot()).toBe(first)
    label = '发现'
    b.setLocale()
    expect(source.getSnapshot()[0]).toEqual({ id: 'discover', label: '发现' })
    off()
    expect(b.listenerCount()).toBe(0)
  })
})
