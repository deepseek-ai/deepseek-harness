/** Registry and aggregated observable for workspace sections contributed to the Installed Plugins sidebar. */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PluginSectionRegistration, PluginSectionSnapshot } from './slot-contract.ts'

/** One contributed workspace section with its current snapshot. */
export interface ContributedSection {
  readonly id: string
  readonly snapshot: PluginSectionSnapshot
}

/** Injected face carrying the aggregated workspace sections observable. */
export interface PluginSectionsFace {
  readonly hooks: {
    readonly sections: HostObservable<readonly ContributedSection[]>
  }
}

/** Service interface provided as `ctx.pluginSections`. */
export interface PluginSectionRegistry {
  /**
   * Register a workspace section shown before Experimental plugins in the Installed sidebar.
   * @param registration - section id, optional display order, and reactive snapshot source.
   * @returns disposer that removes the section and releases its source subscription.
   */
  register(registration: PluginSectionRegistration): () => void
}

interface Entry {
  readonly id: string
  readonly order: number
  readonly seq: number
  readonly source: HostObservable<PluginSectionSnapshot>
  unsubscribe?: (() => void) | undefined
}

/**
 * Create the section registry and its aggregated observable.
 * Individual section sources are subscribed only while at least one page listener is attached.
 * @returns the service registry and its observable snapshot source.
 */
export function createSectionLedger(): {
  readonly registry: PluginSectionRegistry
  readonly source: HostObservable<readonly ContributedSection[]>
} {
  const entries = new Map<string, Entry>()
  const listeners = new Set<() => void>()
  let nextSeq = 0
  let dirty = true
  let cached: readonly ContributedSection[] = []

  const notify = (): void => {
    dirty = true
    for (const listener of [...listeners]) listener()
  }

  const attach = (entry: Entry): void => {
    entry.unsubscribe = entry.source.subscribe(notify)
  }

  const detach = (entry: Entry): void => {
    const off = entry.unsubscribe
    if (off === undefined) return
    entry.unsubscribe = undefined
    off()
  }

  const rebuild = (): readonly ContributedSection[] => {
    const ordered = [...entries.values()].sort((a, b) => a.order - b.order || a.seq - b.seq)
    return ordered.map(entry => ({ id: entry.id, snapshot: entry.source.getSnapshot() }))
  }

  const registry: PluginSectionRegistry = {
    register: (registration) => {
      const existing = entries.get(registration.id)
      if (existing !== undefined) detach(existing)
      const entry: Entry = {
        id: registration.id,
        order: registration.order ?? 0,
        seq: nextSeq++,
        source: registration.source,
      }
      entries.set(registration.id, entry)
      if (listeners.size > 0) attach(entry)
      notify()
      return () => {
        if (entries.get(registration.id) !== entry) return
        detach(entry)
        entries.delete(registration.id)
        notify()
      }
    },
  }

  const source: HostObservable<readonly ContributedSection[]> = {
    getSnapshot: () => {
      if (dirty) {
        cached = rebuild()
        dirty = false
      }
      return cached
    },
    subscribe: (listener) => {
      const wasEmpty = listeners.size === 0
      listeners.add(listener)
      if (wasEmpty) {
        dirty = true
        for (const entry of entries.values()) attach(entry)
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          for (const entry of entries.values()) detach(entry)
          dirty = true
        }
      }
    },
  }

  return { registry, source }
}
