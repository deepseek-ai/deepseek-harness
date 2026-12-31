/** Header line shared by the started `cordis_run`, `cordis_stop`, and `cordis_undefine` cards. */

import type { ReactNode } from 'react'
import { DisclosureRow, IconInspectOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './CordisRunRow.module.css'

/* v8 ignore next -- Non-expandable rows never invoke DisclosureRow's required toggle callback. */
const noop = (): void => undefined

interface CordisCallHeaderProps {
  readonly icon: ReactNode
  readonly title: string
  readonly summary: string
  /** Show the summary in the error color. */
  readonly failed: boolean
  /** Localized state readout after the summary; omitted when the card has none. */
  readonly status?: string | undefined
  readonly inspect?: (() => void) | undefined
  readonly inspectLabel: string
}

/**
 * Render a card header that never expands: the card shows its content below the header at all times.
 * The state readout and the inspect button are the header's accessory at its trailing edge, so
 * accessory content of the call, such as an annotation, follows the summary and precedes them.
 * @param props - Localized header text, error tone, and the optional inspection action.
 * @returns the header line.
 */
export function CordisCallHeader({ icon, title, summary, failed, status, inspect, inspectLabel }: CordisCallHeaderProps) {
  const trailing = status === undefined && inspect === undefined
    ? undefined
    : (
      <span className={css.trailing}>
        {status !== undefined && <span className={css.status}>{status}</span>}
        {inspect !== undefined && (
          <button type="button" className={css.inspect} aria-label={inspectLabel} onClick={inspect}>
            <IconInspectOutlineRegular />
          </button>
        )}
      </span>
    )
  return (
    <DisclosureRow
      icon={icon}
      title={title}
      open={false}
      expandable={false}
      onToggle={noop}
      rowClassName={css.row}
      leadingClassName={css.icon}
      titleClassName={css.title}
      contentClassName={css.content}
      collapsedContent={(
        <>
          <span className={css.separator} aria-hidden />
          <span className={failed ? css.error : css.summary}>{summary}</span>
        </>
      )}
      headerAccessory={trailing}
    />
  )
}
