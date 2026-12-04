/** Session panel row: the execution environment the Session's tool calls run in now. */

import type { ReactNode } from 'react'
import { IconHubOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-working-directory/types'
import type { EnvironmentFace } from './controller.ts'
import type { NS } from './locales.ts'
import css from './EnvironmentRow.module.css'

/** Business face of the row: the option's state, which names the environments the Host lists. */
export type EnvironmentRowInjected = Pick<EnvironmentFace, 'hooks' | 'ensure'>

/** Full props of the row. */
export type EnvironmentRowProps =
  PropsRuntime<'conversation.session.panel.environment.row'>
  & InjectFace<EnvironmentRowInjected>
  & PropsLocale<typeof NS>

/**
 * Render where the Session's tool calls run now: the selected environment's name and its directory, or the local
 * machine. The selection follows the Session's log, so a change made by the model or by the New Session option shows
 * here as it commits; the environment's name comes from the Host's list, and one the Host no longer lists keeps its
 * handle. Like the option, the row shows nothing while the Host lists no environment and none is selected.
 * @param props - the Session's environment projection, the option's state, and copy.
 * @returns the row, or null when there is nothing to choose between.
 */
export function EnvironmentRow({ useProjection, useEnvironment, ensure, t }: EnvironmentRowProps): ReactNode {
  const selection = useProjection('workingDirectoryEnvironment')
  const snapshot = useEnvironment(value => value)
  ensure()
  if (snapshot.status !== 'ready') return null
  const { hosts } = snapshot.state
  if (selection == null && hosts.length === 0) return null
  let name = t('label')
  let tip = t('tipLocal')
  let directory: string | undefined
  if (selection != null) {
    const listed = hosts.find(host => host.handle === selection.id)
    name = listed === undefined ? selection.id : listed.displayName
    tip = listed === undefined
      ? t('tipStale', { handle: selection.id, cwd: selection.cwd })
      : t('tipHost', { host: listed.displayName, cwd: selection.cwd })
    directory = selection.cwd
  }
  return (
    <div data-session-panel-row="" data-session-panel-environment="">
      <span data-row-part="body">
        <span data-row-part="icon" aria-hidden="true"><IconHubOutlineRegular size={16} /></span>
        <span data-row-part="content">
          <Tooltip label={tip} side="left" delayMs={500}>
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
