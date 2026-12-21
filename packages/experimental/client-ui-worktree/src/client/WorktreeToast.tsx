/** App-wide notice for worktree actions, rendered outside the surfaces so it outlives them. */

import type { ReactNode } from 'react'
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import type { WorktreeNotices } from './notices.ts'

/** Full props of the `shell.overlay` entry. */
export type WorktreeToastProps = PropsLocale<typeof NS> & InjectFace<Pick<WorktreeNotices, 'hooks' | 'dismiss'>>

/**
 * Render the current notice: a success notice, or a failure warning.
 * @param props - notice hook, dismissal, and copy.
 * @returns the toast, or nothing while no notice shows.
 */
export function WorktreeToast({ useNotice, dismiss, t }: WorktreeToastProps): ReactNode {
  const shown = useNotice(notice => notice)
  if (shown === null) return null
  const text = t(shown.key, shown.params)
  const key = `worktree-ui-${String(shown.seq)}`
  return shown.tone === 'success'
    ? <Toast key={key} text={text} tone="success" onDone={dismiss} />
    : <Toast key={key} text={text} icon={<IconWarningOutlineRegular />} onDone={dismiss} />
}
