/** The store behind the notices of worktree actions. */

import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorktreeUiKey } from './locales.ts'

/** One notice; `seq` keys the toast so a repeated notice restarts it. */
export interface WorktreeNotice {
  /** Dictionary key of the notice text. */
  readonly key: WorktreeUiKey
  /** Values interpolated into the text. */
  readonly params: Readonly<Record<string, string>>
  /** `success` reports a completed action; `failure` a refused or failed one. */
  readonly tone: 'success' | 'failure'
  /** Increasing report number. */
  readonly seq: number
}

/** Store that action wiring reports into and one `shell.overlay` entry reads. */
export interface WorktreeNotices {
  /** Current notice, or null while none shows; the renderer binds it as `useNotice`. */
  readonly hooks: { readonly notice: HostObservable<WorktreeNotice | null> }
  /**
   * Show a failure notice, replacing the shown one.
   * @param key - dictionary key of the text.
   * @param params - values interpolated into the text.
   */
  readonly fail: (key: WorktreeUiKey, params?: Readonly<Record<string, string>>) => void
  /**
   * Show a success notice, replacing the shown one.
   * @param key - dictionary key of the text.
   */
  readonly succeed: (key: WorktreeUiKey) => void
  /** Clear the shown notice. */
  readonly dismiss: () => void
}

/**
 * Create the notice store.
 * @returns the store.
 */
export function createWorktreeNotices(): WorktreeNotices {
  let shown: WorktreeNotice | null = null
  let reports = 0
  const readers = new Set<() => void>()
  const show = (next: WorktreeNotice | null): void => {
    shown = next
    for (const reader of [...readers]) reader()
  }
  return {
    hooks: {
      notice: {
        getSnapshot: () => shown,
        subscribe(reader) {
          readers.add(reader)
          return () => { readers.delete(reader) }
        },
      },
    },
    fail: (key, params = {}) => { show({ key, params, tone: 'failure', seq: ++reports }) },
    succeed: (key) => { show({ key, params: {}, tone: 'success', seq: ++reports }) },
    dismiss: () => { show(null) },
  }
}
