/**
 * Resume the Sessions that were working when the previous Host process
 * stopped. A Host-wide storage domain marks every ordinary Session whose
 * latest Turn opened; a Turn cancelled by Agent disposal stays marked, so a
 * graceful shutdown and a crash both leave their Sessions marked. The domain
 * also records whether the previous process settled: it ran for `settleMs`
 * after its start and after its latest restoration start. At startup the
 * service applies `policy` to the marked Sessions after a settled run or
 * `unsettledPolicy` after one that stopped sooner, as a crash loop does,
 * without reading their logs. Restoration loads each Session and continues it
 * only when a host-only Session projection reports its latest Turn
 * interrupted. Browsers follow progress and submit decisions through the
 * `sessionAutoResume` Remote namespace.
 * @module @deepseek-ai/dsh-session-auto-resume
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-typert-registry'
import {
  autoResumeDomain, CONTINUATION_TEXT, turnProjection, UNFLUSHED_CODE, wasInterrupted,
  type RunningMarker, type RunReport, type TurnState,
} from './domain.ts'
import type {
  SessionAutoResumeDecision, SessionAutoResumeEarlierRun, SessionAutoResumeItem, SessionAutoResumePolicy,
  SessionAutoResumePreviousRun, SessionAutoResumeReportItem, SessionAutoResumeRunId, SessionAutoResumeView,
} from './types.ts'

export type {
  SessionAutoResumeDecision, SessionAutoResumeEarlierRun, SessionAutoResumeItem, SessionAutoResumePolicy,
  SessionAutoResumePreviousRun, SessionAutoResumeReportItem, SessionAutoResumeRunId, SessionAutoResumeStatus,
  SessionAutoResumeView,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Startup resumption of the Sessions the previous Host process interrupted. */
    sessionAutoResume: SessionAutoResume
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** The continuation request sent to a Session this plugin resumed after a Host restart. */
    'session-auto-resume': { readonly kind: 'session-auto-resume' }
  }
}

/** Startup policies and restoration limits. */
export interface Config {
  /** What to do with interrupted Sessions after a previous Host process that settled. */
  policy: SessionAutoResumePolicy
  /** What to do with interrupted Sessions after a previous Host process that stopped before settling. */
  unsettledPolicy: SessionAutoResumePolicy
  /** Milliseconds after startup and after the latest restoration start before the process counts as settled. */
  settleMs: number
  /** Most Sessions restored at the same time. */
  concurrency: number
  /** Most undecided Sessions the recovery card lists one by one; above it the user continues all or none. */
  selectionLimit: number
}

const policySchema = Schema.union(['resume', 'ask', 'off'] as const)

type AutoResumeDomain = Domain<typeof autoResumeDomain>

/** A marker carrying `title` when there is one. */
const titled = (title: string | undefined): RunningMarker => (title === undefined ? {} : { title })

/** Stable failure code of a thrown value, when it carries one. */
function codeOf(error: unknown): string | undefined {
  if (!(error instanceof Error) || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

/** Host service behind the `sessionAutoResume` Remote namespace. */
export default class SessionAutoResume extends TypertRemoteService {
  static inject = ['agents', 'sessions', 'storageDomain', 'sessionController', 'sessionProjections', 'typert']
  static Config: Schema<Config> = Schema.object({
    policy: policySchema.default('resume')
      .description('Interrupted Sessions after a previous Host process that settled: resume, ask, or off.'),
    unsettledPolicy: policySchema.default('ask')
      .description('Interrupted Sessions after a previous Host process that stopped before settling: resume, ask, or off.'),
    settleMs: Schema.natural().default(60_000)
      .description('Milliseconds after startup and after the latest restoration start before the process counts as settled.'),
    concurrency: Schema.natural().min(1).default(2)
      .description('Most Sessions restored at the same time.'),
    selectionLimit: Schema.natural().default(10)
      .description('Most undecided Sessions the recovery card lists one by one; above it the user continues all or none.'),
  })

  private readonly items = new Map<SessionId, SessionAutoResumeItem>()
  private readonly queue: SessionId[] = []
  private readonly workers = new Set<Promise<void>>()
  private readonly listeners = new Set<() => void>()
  /** Resuming Sessions in which a Turn this service did not start has opened. */
  private readonly continued = new Set<SessionId>()
  private readonly runId = brandString<SessionAutoResumeRunId>(`${String(Date.now())}-${Math.random().toString(36).slice(2, 8)}`)
  private readonly startedAt = Date.now()
  /** Unclosed reports of earlier Host runs. */
  private readonly earlier = new Map<SessionAutoResumeRunId, RunReport>()
  private view: SessionAutoResumeView
  private writes: Promise<void> = Promise.resolve()
  private settleTimer: ReturnType<typeof setTimeout> | undefined
  private stopping = false
  /** The open storage domain; unset until init opens it. */
  private domain: AutoResumeDomain | undefined
  private turns!: ProjectionHandle<TurnState>

  /**
   * @param ctx - Host services owning storage, Session projections, and restoration.
   * @param config - validated configuration.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'sessionAutoResume')
    this.view = { previousRun: 'settled', selectionLimit: config.selectionLimit, items: [], earlierRuns: [] }
    ctx.on('session/event', (session, event) => { this.observe(session, event) })
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    // Registered before the first await, so a stop or failure during startup still runs it once startup settles.
    ctx.effect(() => async () => {
      this.stopping = true
      clearTimeout(this.settleTimer)
      // Open streams end, so a browser reopens them on the next instance.
      for (const listener of [...this.listeners]) listener()
      await Promise.allSettled(this.workers)
      await this.writes
      await this.domain?.close()
    }, 'session-auto-resume: storage')
    const setup = (async () => {
      this.turns = await ctx.sessionProjections.register(turnProjection)
      this.domain = await ctx.storageDomain.open(autoResumeDomain)
      return this.domain
    })()
    // Writes of Session events observed while startup awaits wait for the domain; a failed registration or open drops them.
    this.writes = setup.then(() => undefined, () => undefined)
    const domain = await setup
    const previousRun: SessionAutoResumePreviousRun = domain.global.get().settled ? 'settled' : 'unsettled'
    // Written before any restoration, so a process that stops before the
    // settle timer fires leaves the next startup an unsettled run. A failure
    // fails the start; the teardown then closes the domain.
    await domain.global.set({ settled: false })
    // A disposal during startup restores nothing; a later disposal's teardown stops workers before they deliver.
    if (ctx.fiber.uid === null) return
    for (const [runId, report] of domain.table('runs').entries()) this.earlier.set(runId, report)
    this.view = { ...this.view, previousRun }
    // The first arming writes nothing: startup already stored the unsettled state.
    void this.armSettle()
    try {
      this.scan(domain, previousRun)
    } catch (error) {
      ctx.logger.warn('session-auto-resume: startup scan stopped; interrupted Sessions stay marked for the next start', error)
    }
    this.publish()
    this.pump()
  }

  /**
   * Stream the current startup candidates: one view on open, then one after
   * each coalesced change, until the carrier closes the stream or the service stops.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns whole-view frames.
   */
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<SessionAutoResumeView> {
    // Every publication replaces `view`, so identity coalesces bursts.
    let sent: SessionAutoResumeView | undefined
    while (!signal.aborted && !this.stopping) {
      if (this.view !== sent) {
        sent = this.view
        yield sent
        continue
      }
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          this.listeners.delete(wake)
          signal.removeEventListener('abort', wake)
          resolve()
        }
        this.listeners.add(wake)
        signal.addEventListener('abort', wake, { once: true })
      })
    }
  }

  /**
   * Apply one user decision. Resumed Sessions join the restoration queue;
   * dismissed undecided Sessions are forgotten durably; dismissed settled
   * items leave this run's report; acknowledged earlier runs' reports are
   * deleted. Ids in any other state are ignored.
   * @param decision - Sessions to resume and to clear, and earlier runs to close.
   */
  @Remote
  decide(decision: SessionAutoResumeDecision): void {
    for (const runId of decision.acknowledge ?? []) {
      if (!this.earlier.delete(runId)) continue
      this.write(async (domain) => { await domain.table('runs').delete(runId) })
    }
    for (const sessionId of decision.resume) {
      const item = this.items.get(sessionId)
      if (item?.status !== 'awaiting-decision') continue
      this.items.set(sessionId, { ...item, status: 'queued' })
      this.mark(sessionId, current => titled(current?.title))
      this.queue.push(sessionId)
    }
    for (const sessionId of decision.dismiss) {
      const status = this.items.get(sessionId)?.status
      if (status === 'awaiting-decision') this.forget(sessionId)
      else if (status === 'resumed' || status === 'failed') this.items.delete(sessionId)
    }
    this.saveReport()
    this.publish()
    this.pump()
  }

  private observe(session: Session, event: SessionEvent): void {
    if (session.header.origin === 'subagent') return
    if (event.type === 'turn/start') {
      // A Session continued by someone else no longer needs this service.
      const status = this.items.get(session.id)?.status
      if (status === 'awaiting-decision' || status === 'queued') {
        this.items.delete(session.id)
        this.publish()
      } else if (status === 'resuming') {
        this.continued.add(session.id)
      }
      // Read when the write runs, which is after startup registered the projection.
      this.mark(session.id, () => titled(this.turns.stateOf(session).title ?? undefined))
    } else if (event.type === 'turn/end') {
      const reason = event.data.reason
      if (reason.kind !== 'aborted' || reason.reason.kind !== 'disposed') this.mark(session.id, () => undefined)
    } else if (event.type === 'session/title') {
      const title = event.data.title
      this.mark(session.id, current => current && { ...current, title })
    }
  }

  /**
   * Apply the startup policy to every marked Session from its marker alone; an
   * undecided Session is asked again unless the policy is `off`. Whether its
   * latest Turn was interrupted is checked when it is restored.
   */
  private scan(domain: AutoResumeDomain, previousRun: SessionAutoResumePreviousRun): void {
    const markers = domain.table('running')
    // A Session still running in this process, as after a plugin reload, keeps its marker.
    const candidates = [...markers.entries()].filter(([sessionId]) => this.ctx.agents.get(sessionId)?.status !== 'running')
    const selected = previousRun === 'settled' ? this.config.policy : this.config.unsettledPolicy
    for (const [sessionId, marker] of candidates) {
      const policy = marker.awaitingDecision === true && selected === 'resume' ? 'ask' : selected
      if (policy === 'off') {
        this.mark(sessionId, () => undefined)
        continue
      }
      this.items.set(sessionId, {
        sessionId,
        ...(marker.title === undefined ? {} : { title: marker.title }),
        status: policy === 'ask' ? 'awaiting-decision' : 'queued',
      })
      if (policy === 'resume') this.queue.push(sessionId)
      else this.mark(sessionId, current => current && { ...current, awaitingDecision: true })
    }
  }

  private pump(): void {
    while (!this.stopping && this.workers.size < this.config.concurrency) {
      const sessionId = this.queue.shift()
      if (sessionId === undefined) return
      const worker = this.resume(sessionId).finally(() => {
        this.workers.delete(worker)
        this.pump()
      })
      this.workers.add(worker)
    }
  }

  private async resume(sessionId: SessionId): Promise<void> {
    // A Turn that started while the Session waited in the queue removed its item.
    if (this.items.get(sessionId)?.status !== 'queued') return
    this.update(sessionId, { status: 'resuming' })
    try {
      const outcome = await this.ctx.agents.withoutInitiator(async (): Promise<'skipped' | 'finished' | 'unarmed' | 'delivered' | 'unsaved'> => {
        const resolved = await this.ctx.sessionController.resolveAgent(sessionId)
        if ('error' in resolved) throw resolved.error
        // Stopping keeps the marker for the next start; a Turn someone else
        // started already continues the Session.
        const superseded = (): boolean => this.stopping || this.continued.has(sessionId) || resolved.agent.status === 'running'
        if (superseded()) return 'skipped'
        // A stale marker, whose deletion at the end of a completed, failed, blocked, or user-cancelled Turn never happened.
        if (!wasInterrupted(this.turns.stateOf(resolved.agent.session))) return 'finished'
        // A continuation that crashes the Host must leave the next start
        // unsettled, so it is sent only once that state is stored.
        const armed = await this.armSettle()
        if (superseded()) return 'skipped'
        if (!armed) return 'unarmed'
        resolved.agent.followup(createUserMessage({
          content: [{ type: 'text', text: CONTINUATION_TEXT }],
          source: { kind: 'session-auto-resume' },
        }))
        try {
          return await this.ctx.sessions.flush(resolved.agent.session) ? 'delivered' : 'unsaved'
        } catch (error) {
          // The queued message already started its Turn, so a failed flush is not a failed restoration.
          this.ctx.logger.warn(`session-auto-resume: flushing session "${sessionId}" failed`, error)
          return 'unsaved'
        }
      })
      if (outcome === 'skipped') {
        this.items.delete(sessionId)
        this.publish()
      } else if (outcome === 'finished') {
        this.forget(sessionId)
        this.publish()
      } else if (outcome === 'unarmed') {
        // The marker stays for the next start.
        this.update(sessionId, { status: 'failed', error: 'the restoration start could not be stored' })
      } else if (outcome === 'delivered') {
        this.update(sessionId, { status: 'resumed' })
      } else {
        // The queued message still starts its Turn, whose own events keep the marker current.
        const error = `session persistence did not acknowledge the continuation message of session "${sessionId}"`
        this.ctx.logger.warn(`session-auto-resume: ${error}; the message may be missing from the stored log`)
        this.update(sessionId, { status: 'resumed', error, errorCode: UNFLUSHED_CODE })
      }
    } catch (error) {
      const errorCode = codeOf(error)
      if (errorCode === 'session/not-found') {
        // A marker can outlive its Session; there is nothing to continue or report.
        this.ctx.logger.debug(`session-auto-resume: session "${sessionId}" no longer exists; its marker is forgotten`)
        this.forget(sessionId)
        this.publish()
        return
      }
      // The failure stays visible in the recovery card and its report; it is not retried.
      this.ctx.logger.warn(`session-auto-resume: resuming session "${sessionId}" failed`, error)
      // Another process owns the Session's writer; its marker stays for that process.
      if (errorCode !== 'session/writer-held') this.mark(sessionId, () => undefined)
      this.update(sessionId, {
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
        ...(errorCode === undefined ? {} : { errorCode }),
      })
    } finally {
      this.continued.delete(sessionId)
    }
  }

  /**
   * Restart the settle interval; a process that stops before it fires leaves an unsettled run.
   * @returns whether the unsettled state is stored.
   */
  private armSettle(): Promise<boolean> {
    let unsettled = Promise.resolve(true)
    if (this.settleTimer !== undefined) {
      clearTimeout(this.settleTimer)
      unsettled = this.store(async (domain) => { if (domain.global.get().settled) await domain.global.set({ settled: false }) })
    }
    this.settleTimer = setTimeout(() => {
      this.write(domain => domain.global.set({ settled: true }))
    }, this.config.settleMs)
    return unsettled
  }

  /** Change the status of an item `resume` owns; nothing removes an item while it is `resuming`. */
  private update(sessionId: SessionId, change: Pick<SessionAutoResumeItem, 'status' | 'error' | 'errorCode'>): void {
    const item = this.items.get(sessionId)
    this.items.set(sessionId, { sessionId, ...(item?.title === undefined ? {} : { title: item.title }), ...change })
    if (change.status === 'resumed' || change.status === 'failed') this.saveReport()
    this.publish()
  }

  /** Store this run's settled items, or delete the report once none remain. */
  private saveReport(): void {
    const items: SessionAutoResumeReportItem[] = []
    for (const item of this.items.values()) {
      if (item.status === 'resumed' || item.status === 'failed') items.push({ ...item, status: item.status })
    }
    const report: RunReport = { startedAt: this.startedAt, items }
    this.write(async (domain) => {
      const table = domain.table('runs')
      if (items.length > 0) await table.put(this.runId, report)
      else if (table.get(this.runId) !== undefined) await table.delete(this.runId)
    })
  }

  /** Drop a candidate from the view and its marker from storage. */
  private forget(sessionId: SessionId): void {
    this.items.delete(sessionId)
    this.mark(sessionId, () => undefined)
  }

  /**
   * Store a Session's next marker, or delete it when `next` returns undefined;
   * an unchanged marker is not written.
   * @param next - the next marker, computed from the stored one when the write runs.
   */
  private mark(sessionId: SessionId, next: (current: RunningMarker | undefined) => RunningMarker | undefined): void {
    this.write(async (domain) => {
      const table = domain.table('running')
      const current = table.get(sessionId)
      const marker = next(current)
      if (marker === undefined) {
        if (current !== undefined) await table.delete(sessionId)
      } else if (current === undefined || current.title !== marker.title || current.awaitingDecision !== marker.awaitingDecision) {
        await table.put(sessionId, marker)
      }
    })
  }

  /**
   * Queue one storage write. Writes stop with the service: Host teardown can
   * close storage concurrently, and the Session's projected latest Turn, not
   * a marker, decides at restoration whether a marked Session continues.
   */
  private write(operation: (domain: AutoResumeDomain) => Promise<void>): void {
    void this.store(operation)
  }

  /**
   * Queue one storage write like {@link write}.
   * @returns whether the write was stored; false when it failed or the service is stopping.
   */
  private store(operation: (domain: AutoResumeDomain) => Promise<void>): Promise<boolean> {
    if (this.stopping) return Promise.resolve(false)
    const stored = this.writes.then(async () => {
      const domain = this.domain
      if (domain === undefined) return false
      await operation(domain)
      return true
    }).catch((error: unknown) => {
      // A lost marker write can only cost one resumption or repeat one question; the service keeps running.
      this.ctx.logger.warn('session-auto-resume: storage write failed', error)
      return false
    })
    this.writes = stored.then(() => undefined)
    return stored
  }

  private publish(): void {
    const earlierRuns: SessionAutoResumeEarlierRun[] = [...this.earlier]
      .map(([runId, report]) => ({ runId, startedAt: report.startedAt, items: [...report.items] }))
      .sort((a, b) => a.startedAt - b.startedAt)
    this.view = { ...this.view, items: [...this.items.values()], earlierRuns }
    for (const listener of this.listeners) listener()
  }
}
