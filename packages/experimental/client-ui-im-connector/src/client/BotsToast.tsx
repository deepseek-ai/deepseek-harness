/**
 * Transient outcome notices of the IM bots page. Every save, secret replacement, removal and switch reports its
 * settled outcome into one store, and one `shell.overlay` entry renders it, so a notice outlives the dialog or page
 * that asked for it.
 */
import type { ReactNode } from 'react'
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { FailureKey } from './copy.ts'
import type { NS } from './locales.ts'

/** One reported outcome; `seq` keys the banner so a repeated outcome restarts it. */
export type BotToast =
  | { readonly kind: 'saved' | 'secretReplaced' | 'removed'; readonly seq: number }
  | { readonly kind: 'saveFailed' | 'secretFailed' | 'removeFailed' | 'switchFailed'; readonly reason: FailureKey; readonly seq: number }

/** An outcome as a reporter states it, before it receives its sequence number. */
export type BotToastReport =
  | { readonly kind: 'saved' | 'secretReplaced' | 'removed' }
  | { readonly kind: 'saveFailed' | 'secretFailed' | 'removeFailed' | 'switchFailed'; readonly reason: FailureKey }

/** Store the page actions report into and the overlay entry reads. */
export interface BotToastSource {
  /** The shown notice, or null. */
  readonly store: SnapshotStore<BotToast | null>
  /**
   * Show one outcome, replacing the shown one.
   * @param report - the outcome.
   */
  readonly report: (report: BotToastReport) => void
  /** Clear the shown notice. */
  readonly dismiss: () => void
}

/**
 * Create the one outcome store the overlay entry shows.
 * @returns the store with its report and dismiss actions.
 */
export function createBotToastSource(): BotToastSource {
  const store = createSnapshotStore<BotToast | null>(null)
  let seq = 0
  return {
    store,
    report: (report) => { seq += 1; store.set({ ...report, seq }) },
    dismiss: () => { store.set(null) },
  }
}

/** What the overlay entry's registration supplies. */
export interface BotsToastInjected {
  readonly hooks: { readonly toast: HostObservable<BotToast | null> }
  readonly dismiss: () => void
}

/** The sentence of each failure notice; `{reason}` takes the failure's summary. */
const FAILURE_TEXT = {
  saveFailed: 'toastSaveFailed', secretFailed: 'toastSecretFailed', removeFailed: 'toastRemoveFailed', switchFailed: 'toastSwitchFailed',
} as const

/** Props of the `shell.overlay` entry. */
export type BotsToastProps = PropsRuntime<'shell.overlay'> & PropsLocale<typeof NS> & InjectFace<BotsToastInjected>

/**
 * Render the shown outcome: a success banner, a warning banner naming why the action failed, or nothing.
 * @param props - the notice hook, its dismissal and the translator.
 * @returns the banner, or null.
 */
export function BotsToast({ useToast, dismiss, t }: BotsToastProps): ReactNode {
  const toast = useToast(current => current)
  if (toast === null) return null
  const key = `im-bots-toast-${String(toast.seq)}`
  switch (toast.kind) {
    case 'saved': return <Toast key={key} text={t('toastSaved')} tone="success" onDone={dismiss} />
    case 'secretReplaced': return <Toast key={key} text={t('toastSecretReplaced')} tone="success" onDone={dismiss} />
    case 'removed': return <Toast key={key} text={t('toastRemoved')} tone="success" onDone={dismiss} />
    case 'saveFailed':
    case 'secretFailed':
    case 'removeFailed':
    case 'switchFailed': {
      const text = FAILURE_TEXT[toast.kind]
      return (
        <Toast key={key} text={t(text, { reason: t(toast.reason) })} icon={<IconWarningOutlineRegular />} holdMs={5000} onDone={dismiss} />
      )
    }
  }
}
