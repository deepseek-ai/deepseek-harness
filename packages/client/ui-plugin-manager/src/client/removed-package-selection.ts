/** Reconcile selection only after an idle, successful Host inventory confirms removal. */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PluginManagerState } from './manager-store.ts'

type Inventory = Pick<PluginManagerState, 'status' | 'busy' | 'update'> & {
  readonly packages: readonly { readonly name: string; readonly installed: boolean }[]
}

/**
 * Observe installed-package removals without treating refresh failures or upgrade intermediates as removal.
 * @param source - Host inventory snapshots.
 * @param forget - discard selections referring to removed packages.
 * @returns the subscription disposer.
 */
export function followRemovedPackages(source: HostObservable<Inventory>, forget: (names: readonly string[]) => void): () => void {
  let installed = new Set(source.getSnapshot().packages.filter(pkg => pkg.installed).map(pkg => pkg.name))
  return source.subscribe(() => {
    const state = source.getSnapshot()
    if (state.status !== 'ready' || state.busy.length > 0 || state.update?.phase === 'running') return
    const next = new Set(state.packages.filter(pkg => pkg.installed).map(pkg => pkg.name))
    const removed = [...installed].filter(name => !next.has(name))
    installed = next
    if (removed.length > 0) forget(removed)
  })
}
