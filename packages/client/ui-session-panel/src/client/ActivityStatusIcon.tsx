/**
 * Standard 7-state activity status glyph. `running` reuses `StateDot`'s
 * compositor-driven ongoing loader so every running indicator stays in phase
 * with minimal CPU; the other six states draw 14px circle-framed glyphs with
 * the exact same outer ring diameter (12.25px) and stroke weight (1.17px).
 */
import type { ReactNode } from 'react'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionPanelActivityItemStatus } from './activities.ts'
import css from './ActivityStatusIcon.module.css'

/** Ring radius and stroke in a 16x16 viewBox matching OngoingLoader's 12.25px diameter and 1.17px stroke at 14px. */
const RING_RADIUS = 6.333
const STROKE_WIDTH = 1.333

/**
 * Even-odd path for the solid `attention` badge: a full 7-unit circle with a
 * transparent knockout exclamation bar and dot punched cleanly through it so
 * it adapts to light, dark, hover, and hover-card surfaces.
 */
const ATTENTION_PATH = [
  'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Z',
  'M8 4.05a.75.75 0 0 1 .75.75v3.6a.75.75 0 0 1-1.5 0V4.8a.75.75 0 0 1 .75-.75Z',
  'M8 10.32a.88.88 0 1 1 0 1.76.88.88 0 0 1 0-1.76Z',
].join('')

/* v8 ignore next 5 -- closed-union backstop; only reached if a status is forged */
function assertNever(value: never): never {
  throw /* plain-error: unreachable exhaustiveness guard for closed activity status union */ new Error(
    `unhandled activity status: ${JSON.stringify(value)}`,
  )
}

/** Props of {@link ActivityStatusIcon}. */
export interface ActivityStatusIconProps {
  /** Activity item lifecycle status to render. */
  readonly status: SessionPanelActivityItemStatus
  /** Outer icon size in px; defaults to 14 to match `StateDot`'s ongoing loader. */
  readonly size?: number | undefined
}

/**
 * Render the default status indicator for one `SessionPanelActivityItemStatus`.
 * @param props - status and optional pixel size.
 * @returns the aria-hidden status indicator.
 */
export function ActivityStatusIcon({ status, size = 14 }: ActivityStatusIconProps): ReactNode {
  if (status === 'running') return <StateDot state="ongoing" size={size} />
  if (status === 'attention') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        className={css.icon}
        data-activity-icon="attention"
        aria-hidden="true"
      >
        <path fillRule="evenodd" clipRule="evenodd" fill="currentColor" d={ATTENTION_PATH} />
      </svg>
    )
  }

  let inner: ReactNode
  switch (status) {
    case 'waiting':
      inner = <path d="M8 4.75V8.15L10.35 9.55" stroke="currentColor" strokeWidth={STROKE_WIDTH} strokeLinecap="round" strokeLinejoin="round" />
      break
    case 'done':
      inner = <path d="M5.25 8.15L7.1 10L10.95 6.15" stroke="currentColor" strokeWidth={STROKE_WIDTH} strokeLinecap="round" strokeLinejoin="round" />
      break
    case 'failed':
      inner = <path d="M5.75 5.75L10.25 10.25M10.25 5.75L5.75 10.25" stroke="currentColor" strokeWidth={STROKE_WIDTH} strokeLinecap="round" />
      break
    case 'canceled':
      inner = <path d="M5.4 5.4L10.6 10.6" stroke="currentColor" strokeWidth={STROKE_WIDTH} strokeLinecap="round" />
      break
    case 'inactive':
      inner = <path d="M5.35 8H10.65" stroke="currentColor" strokeWidth={STROKE_WIDTH} strokeLinecap="round" />
      break
    /* v8 ignore next -- closed status union */
    default: return assertNever(status)
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={css.icon}
      data-activity-icon={status}
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r={RING_RADIUS} stroke="currentColor" strokeWidth={STROKE_WIDTH} />
      {inner}
    </svg>
  )
}
