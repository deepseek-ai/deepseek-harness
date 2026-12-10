/** Import failures rendered outside the settings dialog so closing it does not hide the report. */
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'

/** A localized failure and its identity, which restarts the toast for repeated failures. */
export interface ImportFailureNotice {
  readonly text: string
  readonly sequence: number
}

/** Presentation inputs supplied by the import plugin's overlay registration. */
export interface ImportToastInjected {
  readonly hooks: { readonly importFailure: HostObservable<ImportFailureNotice | null> }
  readonly dismiss: () => void
}

/**
 * Show the latest import failure in the shared toast primitive.
 * @param props - failure snapshot and dismissal callback.
 * @returns the toast, or null when no failure is pending.
 */
export function ImportToast({ useImportFailure, dismiss }: PropsRuntime<'shell.overlay'> & InjectFace<ImportToastInjected>) {
  const failure = useImportFailure(value => value)
  if (failure === null) return null
  return <Toast key={failure.sequence} text={failure.text} icon={<IconWarningOutlineRegular />} holdMs={5000} onDone={dismiss} />
}
