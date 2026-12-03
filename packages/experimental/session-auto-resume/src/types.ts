/** Browser-safe wire types of the `sessionAutoResume` Remote namespace. */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Identity of one Host run's stored report. */
export type SessionAutoResumeRunId = Branded<'SessionAutoResumeRunId'>

/** What startup does with an interrupted Session: restore and continue it, list it for a decision, or forget it. */
export type SessionAutoResumePolicy = 'resume' | 'ask' | 'off'

/**
 * Whether the previous Host process ran for the configured settle interval
 * after its start and after its latest restoration start.
 */
export type SessionAutoResumePreviousRun = 'settled' | 'unsettled'

/**
 * Progress of one startup candidate: it waits for a user decision, it waits
 * for a restoration slot, it is being restored, or its restoration ended.
 */
export type SessionAutoResumeStatus = 'awaiting-decision' | 'queued' | 'resuming' | 'resumed' | 'failed'

/** One startup candidate of this Host run. */
export interface SessionAutoResumeItem {
  /** The interrupted Session. */
  sessionId: SessionId
  /** The Session's title when its running marker was last written, absent when it had none. */
  title?: string
  /** Progress of the candidate. */
  status: SessionAutoResumeStatus
  /**
   * English diagnostic of a failure with status `failed`, or of a continuation message that Session persistence did
   * not acknowledge with status `resumed`.
   */
  error?: string
  /**
   * Code the browser localizes: the `RemoteError` code of a failure, absent for an uncoded exception, or
   * `SESSION_AUTO_RESUME_UNFLUSHED` for an unacknowledged continuation message.
   */
  errorCode?: string
}

/** One settled candidate kept in a run report. */
export interface SessionAutoResumeReportItem {
  /** The restored Session. */
  sessionId: SessionId
  /** The Session's title when its running marker was last written, absent when it had none. */
  title?: string
  /** How its restoration ended. */
  status: 'resumed' | 'failed'
  /**
   * English diagnostic of a failure with status `failed`, or of a continuation message that Session persistence did
   * not acknowledge with status `resumed`.
   */
  error?: string
  /**
   * Code the browser localizes: the `RemoteError` code of a failure, absent for an uncoded exception, or
   * `SESSION_AUTO_RESUME_UNFLUSHED` for an unacknowledged continuation message.
   */
  errorCode?: string
}

/** The report of an earlier Host run that the user has not closed. */
export interface SessionAutoResumeEarlierRun {
  /** Report identity, named by {@link SessionAutoResumeDecision.acknowledge}. */
  runId: SessionAutoResumeRunId
  /** Epoch milliseconds when that Host run started. */
  startedAt: number
  /** The run's resumed and failed Sessions. */
  items: SessionAutoResumeReportItem[]
}

/** One whole frame of the `watch` stream. */
export interface SessionAutoResumeView {
  /** How the previous Host process ended, which selected the startup policy. */
  previousRun: SessionAutoResumePreviousRun
  /** Most undecided Sessions the recovery card lists one by one. */
  selectionLimit: number
  /** This run's candidates in discovery order. */
  items: SessionAutoResumeItem[]
  /** Unclosed reports of earlier runs, oldest first. */
  earlierRuns: SessionAutoResumeEarlierRun[]
}

/** One user decision; ids in any other state than the one each list names are ignored. */
export interface SessionAutoResumeDecision {
  /** Undecided Sessions to restore. */
  resume: SessionId[]
  /** Undecided Sessions to forget, and settled Sessions to remove from this run's report. */
  dismiss: SessionId[]
  /** Earlier runs whose reports to delete. */
  acknowledge?: SessionAutoResumeRunId[]
}
