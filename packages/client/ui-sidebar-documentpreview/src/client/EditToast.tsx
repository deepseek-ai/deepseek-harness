/** Failed loads and saves for editing, announced outside the preview so that the notice survives its tab. */
import type { ReactNode } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { editFailureLine } from './failure-line.ts'
import type { EditFailure } from './store.ts'

/** One announced failure; `seq` keys the banner, so the same failure announced again restarts it. */
export interface EditToastState {
  readonly failure: EditFailure
  readonly seq: number
}

/** The store that every edited tab reports into and the overlay entry reads. */
export interface EditToastSource {
  /** Current notice for the overlay entry, or null while none shows. */
  readonly hooks: { readonly toast: HostObservable<EditToastState | null> }
  /**
   * Announce a failure in place of the notice shown now.
   * @param failure - the failed load or save.
   */
  readonly report: (failure: EditFailure) => void
  /** Clear the shown notice. */
  readonly dismiss: () => void
}

/**
 * Create the one failure store that the overlay entry shows.
 * @returns the observable notice with its report and dismiss actions.
 */
export function createEditToastSource(): EditToastSource {
  const store = createSnapshotStore<EditToastState | null>(null)
  let seq = 0
  return {
    hooks: { toast: store },
    report: (failure) => {
      seq += 1
      store.set({ failure, seq })
    },
    dismiss: () => { store.set(null) },
  }
}

/** Props of the `shell.overlay` entry: the notice store, its dismissal, and localized copy. */
export type EditToastProps = PropsRuntime<'shell.overlay'>
  & PropsLocale<'sidebarDocumentPreview'>
  & InjectFace<Omit<EditToastSource, 'report'>>

/**
 * Render why a file could not be loaded for editing, or not be saved.
 * @param props - the notice hook, its dismissal, and the locale seat.
 * @returns the banner on display, or null.
 */
export function EditToast({ useToast, dismiss, t }: EditToastProps): ReactNode {
  const toast = useToast(current => current)
  if (toast === null) return null
  return (
    <Toast
      key={`document-edit-${String(toast.seq)}`}
      text={editFailureLine(t, toast.failure)}
      icon={<IconWarningOutlineRegular />}
      // The other failures name a cause, which takes longer to read.
      holdMs={toast.failure.kind === 'not-utf8' ? 3000 : 5000}
      onDone={dismiss}
    />
  )
}
