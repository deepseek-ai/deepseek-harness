/**
 * The details of one Session panel row, shown in the row's HoverCard. The
 * plugin offers it as the `conversation.session.panel.details` Component
 * Factory, so the rows of every section describe themselves alike.
 */
import type { ReactNode } from 'react'
import { IconClockOutlineRegular, IconDatabaseOutlineRegular, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PanelDetailsFact, PanelDetailsProps } from './slots.ts'
import css from './PanelDetails.module.css'

const factIcons = {
  tokens: IconDatabaseOutlineRegular,
  duration: IconClockOutlineRegular,
} satisfies Record<PanelDetailsFact['kind'], typeof IconClockOutlineRegular>

/**
 * Internal props allowing `ActivitySection` to pass its rendered status glyph
 * and optional custom body without widening the public Factory contract.
 */
export interface PanelDetailsRenderProps extends PanelDetailsProps {
  readonly statusIcon?: ReactNode | undefined
  readonly body?: ReactNode | undefined
}

/**
 * Render a row's details on the theme-following HoverCard surface:
 * title, state (icon, label, and optional time), description lines, optional
 * custom body, and optional usage measures. Absent or empty parts render nothing.
 * @param props - title, state, description lines, usage measures, and optional internal status glyph and body.
 * @returns the card body.
 */
export function PanelDetails({
  title, status, lines = [], facts = [], statusIcon, body,
}: PanelDetailsRenderProps): ReactNode {
  const leadingIcon = statusIcon ?? (status?.state === undefined ? undefined : <StateDot state={status.state} />)
  return (
    <div className={css.details} data-session-panel-details="">
      {title !== undefined && <div className={css.title}>{title}</div>}
      {status !== undefined && (
        <div className={css.status} data-panel-details-status="">
          {leadingIcon !== undefined && <span className={css.statusIcon} aria-hidden="true">{leadingIcon}</span>}
          <span>{status.label}</span>
          {status.time !== undefined && status.time !== '' && (
            <>
              <span className={css.statusSep} aria-hidden="true">·</span>
              <span className={css.statusTime}>{status.time}</span>
            </>
          )}
        </div>
      )}
      {lines.map((line, index) => <div key={index} className={css.line}>{line}</div>)}
      {body !== undefined && <div className={css.body}>{body}</div>}
      {facts.length > 0 && (
        <div className={css.facts}>
          {facts.map((fact) => {
            const Icon = factIcons[fact.kind]
            return (
              <span key={fact.kind} className={css.fact} data-fact={fact.kind}>
                <span className={css.factIcon} aria-hidden="true"><Icon /></span>
                {fact.label}
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}
