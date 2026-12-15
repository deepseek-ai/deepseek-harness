/** Model catalog source for the settings page, loaded on first observation and reloaded when Host models change. */
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'

/** Catalog load state; `value` keeps the last loaded catalog through reloads and failures. */
export interface CatalogState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly value: ModelCatalog | null
  readonly error: string | null
}

/** Result of one catalog read, as the session Remote answers it. */
export type CatalogResponse =
  | { readonly ok: true; readonly value: ModelCatalog }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

/** Observable catalog plus its reload controls. */
export interface CatalogSource extends HostObservable<CatalogState> {
  /** Load again, keeping the shown catalog until the answer arrives; without an observer, the next subscriber loads. */
  reload(): void
  /** Forget the catalog of a previous Host generation and reload while observed. */
  reset(): void
}

/**
 * Create the catalog source of one plugin lifetime.
 * @param read - one catalog read through the session Remote.
 * @returns the source; the first subscriber starts the first load.
 */
export function createCatalogSource(read: () => Promise<CatalogResponse>): CatalogSource {
  const store = createSnapshotStore<CatalogState>({ status: 'idle', value: null, error: null })
  let generation = 0
  let observers = 0
  /** A host change arrived while nothing observed the catalog; the next subscriber reloads. */
  let stale = false
  const reload = (): void => {
    const current = ++generation
    stale = false
    store.set({ status: 'loading', value: store.getSnapshot().value, error: null })
    read().then((response) => {
      if (current !== generation) return
      if (response.ok) store.set({ status: 'ready', value: response.value, error: null })
      else store.set({ status: 'error', value: store.getSnapshot().value, error: `${response.error.code}: ${response.error.message}` })
    }, (error: unknown) => {
      if (current !== generation) return
      store.set({ status: 'error', value: store.getSnapshot().value, error: error instanceof Error ? error.message : String(error) })
    })
  }
  return {
    getSnapshot: () => store.getSnapshot(),
    subscribe(listener) {
      observers += 1
      if (store.getSnapshot().status === 'idle' || stale) reload()
      const off = store.subscribe(listener)
      let active = true
      return () => {
        if (!active) return
        active = false
        observers -= 1
        off()
      }
    },
    // A host change only matters to a surface that shows the catalog; an unobserved one loads it when next shown.
    reload: () => {
      if (observers > 0) reload()
      else stale = true
    },
    reset: () => {
      generation += 1
      store.set({ status: 'idle', value: null, error: null })
      if (observers > 0) reload()
    },
  }
}
