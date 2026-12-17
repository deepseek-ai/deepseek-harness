/** Session panel row: the execution host the Session's tool calls run on now. */

import type { ReactNode } from 'react'
import { IconHubOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-working-directory/types'
import type { ExecHostListFace } from './hosts.ts'
import type { NS } from './locales.ts'
import css from './ExecHostRow.module.css'

/** Full props of the row. */
export type ExecHostRowProps =
  PropsRuntime<'conversation.session.panel.environment.row'>
  & InjectFace<ExecHostListFace>
  & PropsLocale<typeof NS>

/**
 * Render where the Session's tool calls run now: the selected execution host's name and its directory, or this
 * machine. Hovering, focusing, or tapping the row explains it. The selection follows the Session's log, so a change
 * shows here as it commits; the host's name comes from the hosts the Host lists for the page, so the row asks the
 * Host nothing. A host the list does not hold keeps its handle, and so does every host once the list's stream
 * failed. The row shows nothing until the Session's projection and the Host's list have arrived, and while the
 * Host lists no execution host and none is selected.
 * @param props - the Session's execution-host projection, the listed execution hosts, and copy.
 * @returns the row, or null when there is nothing to choose between.
 */
export function ExecHostRow({ useProjection, useExecHosts, useExecHostsStatus, t }: ExecHostRowProps): ReactNode {
  const selection = useProjection('workingDirectoryHost')
  const hosts = useExecHosts(value => value)
  const status = useExecHostsStatus(value => value)
  if (selection === undefined || status === 'pending') return null
  if (selection === null && hosts.length === 0) return null
  let name = t('label')
  let tip = t('tipLocal')
  let directory: string | undefined
  if (selection !== null) {
    const listed = hosts.find(host => host.handle === selection.id)
    name = listed?.displayName ?? selection.id
    // Only a list the Host sent can say that it no longer holds the host.
    tip = status === 'listed' && listed === undefined
      ? t('tipStale', { handle: selection.id, cwd: selection.cwd })
      : t('tipHost', { host: name, cwd: selection.cwd })
    directory = selection.cwd
  }
  return (
    <div data-session-panel-row="" data-session-panel-exec-host="">
      <span data-row-part="body">
        <span data-row-part="icon" aria-hidden="true"><IconHubOutlineRegular size={16} /></span>
        <span data-row-part="content">
          <Tooltip label={tip} side="left" delayMs={500} openOnClick>
            <span className={css.place} tabIndex={0}>
              <span className={css.name}>{name}</span>
              {directory !== undefined && <span className={css.directory}>{directory}</span>}
            </span>
          </Tooltip>
        </span>
      </span>
    </div>
  )
}
