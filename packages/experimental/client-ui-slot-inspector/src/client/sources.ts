/** Observable source for the live Slot declaration tree. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { HostObservable, LiveCompositionNode } from '@deepseek-ai/dsh-client-ui-slots/client'

/**
 * Build the live Slot declaration source.
 * @param ctx - Client context that owns the slot service and event lifetime.
 * @returns A stable observable over the live declaration tree.
 */
export function createSlotTreeSource(ctx: Context): HostObservable<readonly LiveCompositionNode[]> {
  let snapshot = ctx.slots.snapshot()
  let dirty = false
  let pendingNotification = false
  let scheduled = false
  let disposed = false
  const listeners = new Set<() => void>()
  const refresh = (): readonly LiveCompositionNode[] => {
    if (dirty) {
      snapshot = ctx.slots.snapshot()
      dirty = false
    }
    return snapshot
  }
  const schedule = (): void => {
    if (disposed) return
    dirty = true
    pendingNotification = true
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (disposed || !pendingNotification) return
      pendingNotification = false
      refresh()
      for (const listener of [...listeners]) listener()
    })
  }
  ctx.effect(() => {
    const unsubscribe = ctx.on('slots/changed', schedule)
    return () => {
      disposed = true
      unsubscribe()
      listeners.clear()
    }
  }, 'slot-inspector: tree source')
  return {
    getSnapshot: refresh,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
