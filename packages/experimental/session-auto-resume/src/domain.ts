/**
 * Durable state of the startup resumption and the host-only Session
 * projection that tells whether a Session's latest Turn was interrupted.
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import { defineDomain, type DomainTableSpec } from '@deepseek-ai/dsh-storage-domain'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-title'
import { z } from 'zod'
import type { SessionAutoResumeReportItem, SessionAutoResumeRunId } from './types.ts'

/** Model-visible continuation request delivered to every resumed Session. */
export const CONTINUATION_TEXT = 'The Harness was restarted while you were working in this session. The user wants you to continue the previous work. Review the conversation, check the outcome of any interrupted tool calls before repeating them, and continue from where you stopped. Subagents that were running were interrupted too and will not reply on their own; continue them or delegate again if you still need their results.'

/**
 * Code a resumed item carries when Session persistence did not acknowledge its continuation message. The
 * message was queued and its Turn runs, but the stored log may lack it after a crash.
 */
export const UNFLUSHED_CODE = 'SESSION_AUTO_RESUME_UNFLUSHED'

/**
 * A marked Session. `title` is the Session's latest title when the marker was
 * written or the title last changed; `awaitingDecision` keeps a Session an
 * `ask` policy listed undecided across restarts.
 */
export interface RunningMarker {
  readonly title?: string
  readonly awaitingDecision?: true
}

/** One Host run's settled outcomes, kept until the user closes the report. */
export interface RunReport {
  readonly startedAt: number
  readonly items: readonly SessionAutoResumeReportItem[]
}

const running: DomainTableSpec<SessionId, RunningMarker> = {
  valueSchema: z.object({ title: z.string().exactOptional(), awaitingDecision: z.literal(true).exactOptional() }).strict(),
}

const runs: DomainTableSpec<SessionAutoResumeRunId, RunReport> = {
  valueSchema: z.object({
    startedAt: z.number(),
    items: z.array(z.object({
      sessionId: z.string().transform(brandString<SessionId>),
      title: z.string().exactOptional(),
      status: z.enum(['resumed', 'failed']),
      error: z.string().exactOptional(),
      errorCode: z.string().exactOptional(),
    }).strict()),
  }).strict(),
}

/**
 * Markers, run reports, and the settle flag. A marker exists while a Session's
 * latest Turn is open or was cancelled by Agent disposal. `settled` is false
 * from startup and from each restoration start until `settleMs` passes.
 */
export const autoResumeDomain = defineDomain({
  name: 'session_auto_resume',
  version: 1,
  global: { schema: z.object({ settled: z.boolean() }).strict(), initial: { settled: true } },
  tables: { running, runs },
})

/**
 * Host-only projected state of one Session: where its latest Turn stands and
 * its latest logged title. The title is projected here because the title
 * service reads it only by folding the whole in-memory log, which a marker
 * write at every Turn start must not do. `interrupted` covers a `turn/end` with reason
 * `interrupted`, which a reader appends to a Turn the previous process never
 * ended, and one with reason `aborted` by Agent disposal; `ended` covers every
 * other reason.
 */
export interface TurnState {
  readonly latestTurn: 'none' | 'open' | 'interrupted' | 'ended'
  readonly title: string | null
}

const turnStateSchema: z.ZodType<TurnState> = z.object({
  latestTurn: z.enum(['none', 'open', 'interrupted', 'ended']),
  title: z.string().nullable(),
}).strict()

const NO_TURN: TurnState = { latestTurn: 'none', title: null }

function latestTurnOf(event: SessionEvent): TurnState['latestTurn'] | undefined {
  if (event.type === 'turn/start') return 'open'
  if (event.type !== 'turn/end') return undefined
  const reason = event.data.reason
  return reason.kind === 'interrupted' || (reason.kind === 'aborted' && reason.reason.kind === 'disposed') ? 'interrupted' : 'ended'
}

/** Projection of {@link TurnState}; fixed size per Session. */
export const turnProjection = {
  key: 'sessionAutoResumeTurn',
  stateVersion: 1,
  stateSchema: turnStateSchema,
  init: (): TurnState => NO_TURN,
  apply: (state: TurnState, event: SessionEvent): TurnState => {
    if (event.type === 'session/title') return state.title === event.data.title ? state : { ...state, title: event.data.title }
    const latestTurn = latestTurnOf(event)
    return latestTurn === undefined || latestTurn === state.latestTurn ? state : { ...state, latestTurn }
  },
} satisfies ProjectionDefinition<'sessionAutoResumeTurn', TurnState>

/**
 * Decide whether the previous Host process stopped a Session's latest Turn.
 * @param state - the Session's projected {@link TurnState}.
 * @returns true when the latest Turn never ended, ended `interrupted`, or was cancelled by Agent disposal.
 */
export function wasInterrupted(state: TurnState): boolean {
  return state.latestTurn === 'open' || state.latestTurn === 'interrupted'
}
