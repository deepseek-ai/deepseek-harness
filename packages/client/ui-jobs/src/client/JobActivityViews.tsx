/**
 * Background-job activity item projection and lazy streaming terminal output
 * drawer (`conversation.session.panel.activity.item.content`).
 */
import { useEffect, useMemo, type ReactNode } from 'react'
import type { JobsSnapshot, JobView } from '@deepseek-ai/dsh-api-job-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { TerminalBlock, type TerminalBlockLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionPanelActivityItem, SessionPanelActivityItemStatus } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import css from './JobActivityViews.module.css'

/**
 * The base activity item status of each job status. `stopping` stays `running`
 * until the process settles; `completed` with a nonzero `exitCode` maps to
 * `failed` (see {@link activityStatusOf}); `killed` is `canceled`.
 */
const ACTIVITY_STATUS: Record<JobView['status'], SessionPanelActivityItemStatus> = {
  running: 'running',
  stopping: 'running',
  completed: 'done',
  killed: 'canceled',
  failed: 'failed',
}

function activityStatusOf(job: JobView): SessionPanelActivityItemStatus {
  if (job.status === 'completed' && job.exitCode !== undefined && job.exitCode !== 0) return 'failed'
  return ACTIVITY_STATUS[job.status]
}

function stateLabelOf(job: JobView, t: TranslateNS<typeof NS>): string {
  if (job.progress !== undefined) return job.progress
  if (job.detail !== undefined) return job.detail
  if (job.status === 'completed' && job.exitCode !== undefined && job.exitCode !== 0) {
    return t('terminal.exitCode', { code: job.exitCode })
  }
  return statusLabel(job.status, t)
}

/** Closed-union exhaustiveness fence for the wire status set. */
/* v8 ignore next 5 -- closed-union backstop; only reached if a status is forged */
function assertNever(value: never): never {
  throw /* plain-error: unreachable exhaustiveness guard for closed wire status union */ new Error(
    `unhandled job status: ${JSON.stringify(value)}`,
  )
}

/** Maximum characters shown for a command inside a background job hover card. */
const JOB_HOVER_COMMAND_MAX_CHARS = 200

function jobTitleOf(kind: string, t: TranslateNS<typeof NS>): string {
  if (kind === 'bash') return t('hover.title.bash')
  if (kind === 'pwsh') return t('hover.title.pwsh')
  return t('hover.title.other', { kind })
}

function truncateJobCommand(command: string): string {
  if (command.length <= JOB_HOVER_COMMAND_MAX_CHARS) return command
  return `${command.slice(0, JOB_HOVER_COMMAND_MAX_CHARS)}…`
}

function isLive(job: JobView): boolean {
  return job.status === 'running' || job.status === 'stopping'
}

/** Whether a job row offers an expandable output panel: every live job or a settled one with retained output. */
function isObservable(job: JobView): boolean {
  return isLive(job) || job.output.total > 0
}

function statusLabel(status: JobView['status'], t: TranslateNS<typeof NS>): string {
  switch (status) {
    case 'running': return t('status.running')
    case 'stopping': return t('status.stopping')
    case 'completed': return t('status.completed')
    case 'killed': return t('status.killed')
    case 'failed': return t('status.failed')
    /* v8 ignore next -- closed wire status union */
    default: return assertNever(status)
  }
}

/** Localized display copy for the embedded terminal panel. */
function terminalLabels(t: TranslateNS<typeof NS>): TerminalBlockLabels {
  return {
    commandLine: line => t('terminal.commandLine', { n: line }),
    // The labels contract requires exit-fact formatters, but this panel never
    // passes exit facts, so TerminalBlock never invokes them.
    /* v8 ignore next */
    signal: signal => t('terminal.signal', { signal }),
    /* v8 ignore next */
    exitCode: code => t('terminal.exitCode', { code }),
    noExitCode: t('terminal.noExitCode'),
    running: t('terminal.running'),
    failed: t('terminal.failed'),
    done: t('terminal.done'),
    copy: t('terminal.copy'),
    copied: t('terminal.copied'),
    noOutput: t('terminal.noOutput'),
    collapseAria: t('terminal.collapseAria'),
    collapse: t('terminal.collapse'),
    // The panel never caps lines (it scrolls), so the fold controls that
    // would invoke these stay unrendered.
    /* v8 ignore next */
    expandAria: hidden => t('terminal.expandAria', { n: hidden }),
    /* v8 ignore next */
    expand: hidden => t('terminal.expand', { n: hidden }),
  }
}

/**
 * Project one Session's background jobs into `SessionPanelActivityItem` rows.
 * @param rows - current job views for the Session.
 * @param options - access flag, memoized stop callback resolver, and translator.
 * @returns activity items carrying state-change timestamps, hover details, stop callbacks, and expand actions.
 */
export function jobActivities(
  rows: readonly JobView[],
  options: {
    readonly mayKill: boolean
    readonly stopHandler: (jobId: JobView['id']) => () => Promise<boolean>
    readonly t: TranslateNS<typeof NS>
  },
): SessionPanelActivityItem[] {
  const { mayKill, stopHandler, t } = options
  return rows.map((job): SessionPanelActivityItem => {
    const live = isLive(job)
    const stateLabel = stateLabelOf(job, t)
    const durationMs = live ? undefined : Math.max(0, (job.finishedAt ?? job.startedAt) - job.startedAt)
    return {
      id: String(job.id),
      status: activityStatusOf(job),
      text: job.description ?? job.label,
      time: live ? job.startedAt : (job.finishedAt ?? job.startedAt),
      weight: live ? undefined : 0,
      action: isObservable(job) ? { kind: 'expand' } : undefined,
      onStop: job.status === 'running' && mayKill ? stopHandler(job.id) : undefined,
      details: {
        title: job.description ?? jobTitleOf(job.kind, t),
        statusText: stateLabel,
        usage: durationMs === undefined ? undefined : { durationMs },
      },
    }
  })
}

/** Injected jobs state for the hover-card command preview slot. */
export interface JobHoverCommandInjected {
  readonly hooks: {
    readonly jobs: {
      getSnapshot(): JobsSnapshot
      subscribe(listener: () => void): () => void
    }
  }
}

/** Full props of the background-job hover-card command preview. */
export type JobHoverCommandProps =
  PropsRuntime<'conversation.session.panel.activity.item.details'>
  & InjectFace<JobHoverCommandInjected>

/**
 * Render one background job's command in monospace inside its hover card,
 * capped at four lines and 200 characters.
 * @param props - Session identity, activity item identity, and jobs hook.
 * @returns the monospace command snippet, or null while absent.
 */
export function JobHoverCommand({ sessionId, itemId, useJobs }: JobHoverCommandProps): ReactNode {
  const job = useJobs(state => state.rows[sessionId]?.find(candidate => String(candidate.id) === itemId))
  if (job === undefined) return null
  return (
    <code className={css.hoverCommand} data-job-hover-command="">
      {truncateJobCommand(job.label)}
    </code>
  )
}

/** Injected jobs state and observation control for the expanded output drawer. */
export interface JobOutputPanelInjected {
  readonly hooks: {
    readonly jobs: {
      getSnapshot(): JobsSnapshot
      subscribe(listener: () => void): () => void
    }
  }
  /** Start observing one job's live output while the drawer stays mounted; returns the stop function. */
  readonly observe: (sessionId: SessionId | undefined, id: JobView['id']) => () => void
}

/** Full props of the expanded background-job output panel. */
export type JobOutputPanelProps =
  PropsRuntime<'conversation.session.panel.activity.item.content'>
  & PropsLocale<typeof NS>
  & InjectFace<JobOutputPanelInjected>

/**
 * Render one expanded background job's live terminal output. Mounting opens
 * its observation stream and unmounting releases it, so output flows only
 * while the item stays expanded.
 * @param props - Session identity, activity item identity, jobs hook, observation control, and copy.
 * @returns the terminal block and any stream notices, or null while no snapshot is ready.
 */
export function JobOutputPanel({ sessionId, itemId, useJobs, observe, t }: JobOutputPanelProps): ReactNode {
  const job = useJobs(state => state.rows[sessionId]?.find(candidate => String(candidate.id) === itemId))
  const view = useJobs(state => state.observed[itemId])
  const labels = useMemo(() => terminalLabels(t), [t])
  const observableJobId = job !== undefined && isObservable(job) ? job.id : undefined

  useEffect(() => {
    if (observableJobId === undefined) return
    return observe(sessionId, observableJobId)
  }, [sessionId, observableJobId, observe])

  if (job === undefined || view === undefined) return null
  return (
    <div className={css.panel} data-job-output-panel={itemId}>
      {view.gapBefore && <div className={css.notice}>{t('output.gap')}</div>}
      {view.error !== undefined && (
        <div className={`${css.notice} ${css.noticeError}`}>{t('output.error', { error: view.error })}</div>
      )}
      <TerminalBlock
        command={job.label}
        output={view.text}
        running={isLive(job)}
        copyText={job.label}
        // The row above the panel already carries the status icon.
        runStateDot={false}
        // The panel scrolls its output (a stylesheet height cap) instead of collapsing the middle.
        maxLines={Number.POSITIVE_INFINITY}
        labels={labels}
      />
    </div>
  )
}
