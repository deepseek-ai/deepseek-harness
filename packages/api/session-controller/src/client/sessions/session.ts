// Sessions remain resident after creation so their open Remote sources keep running off-screen.

import type { Context } from '@deepseek-ai/cordis'
import type { AdmittingState, InboxState } from '@deepseek-ai/dsh-agent/types'
import { base64ToBytes, randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { SessionLogOffset, SessionSeq, type SessionId } from '@deepseek-ai/dsh-session/types'
import { isDurableEntry, tailPageStart } from './buffered-pages.ts'
import { SessionEventStream } from '../transport.ts'
import type { SessionJournalChange } from '../transport.ts'
import type {
  PromptContentPart,
  QueueAction,
  SessionAddress,
  SessionAssistantStreamBaseline,
  SessionProjectionBaseline,
  SessionPromptValue,
  SessionRequestId,
} from '../../types.ts'
import type {
  BeginSubmissionInput, PendingSubmissionRetirement, SessionFace, SubmissionHandle,
} from '../contract/session.ts'
import {
  EMPTY_INBOX_DISPLAY,
  type InboxDisplay,
  type OpenState,
  type PendingSubmission,
  type PromptError,
  type SessionSnapshot,
} from '../contract/snapshot.ts'
import { MutableSessionEventSource } from '../contract/events.ts'
import type { SessionEventLikeEntry, SessionLiveEventEntry } from '../contract/events.ts'
import {
  EMPTY_DURABLE_USER_INDEX,
  indexDurableUsers,
  reconcileInboxDisplay,
  type DurableUserIndex,
  type LocalSubmissionRecord,
} from './inbox-display.ts'
import { executionDirectory, sessionDirectory } from './directories.ts'
import { Notifier } from './notifier.ts'
import { isRemoteFailure } from '@deepseek-ai/dsh-api-gateway/client'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionRemotes } from './remotes.ts'
import { ProjectionValueStore } from './projection-store.ts'
import type { ProjectionsBaseline } from './projection-store.ts'
import { resolvedClientTimeZone } from '../time-zone.ts'
import {
  ClientAssistantStream,
  type ClientAssistantStreamResult,
} from './assistant-stream.ts'

function projectionsBaseline(value: SessionProjectionBaseline): ProjectionsBaseline {
  return {
    ...value,
    asOfSeq: value.asOfSeq === -1 ? -1 : SessionSeq(value.asOfSeq),
  }
}

/** Minimum message count for ordinary history windows. */
export const PAGE_MESSAGES = 50

const HISTORY_PAGE_OPTIONS = { maxMessages: 500, turnWindow: { minMessages: PAGE_MESSAGES, minTurns: 2 } }

/** Minimum messages per page while a turn jump loops backwards. */
export const JUMP_PAGE_MESSAGES = 200

const JUMP_PAGE_OPTIONS = {
  ...HISTORY_PAGE_OPTIONS,
  turnWindow: { ...HISTORY_PAGE_OPTIONS.turnWindow, minMessages: JUMP_PAGE_MESSAGES },
}

interface PendingHistory {
  beforeSeq: SessionLogOffset
  hasMore: boolean
  readonly pages: (readonly SessionEventLikeEntry[])[]
}

interface OlderHistoryRequest {
  readonly generation: number
  readonly beforeSeq: SessionLogOffset
  page: { readonly entries: readonly SessionEventLikeEntry[]; readonly hasMore: boolean } | null
  invalidated: boolean
  recovering: boolean
  consuming: boolean
  promise?: Promise<void>
}

/** Manager-owned observers of a Session object's local state edges. */
export interface SessionOptions {
  /** Catalog-discovered address selecting non-activating subagent transport. */
  address?: SubagentAddress
  /**
   * Publish each accepted prompt to the Manager, including after this Session
   * object is replaced. Acceptance converts display state, but does not
   * establish that a turn started or reached durable history.
   */
  onEngaged?(session: Session): void
  /** Supply the manager's store to retain values across Session replacement. Omit for a private store. */
  projections?: ProjectionValueStore
}

/**
 * Owns a session's event window, lifecycle state, and observable
 * snapshot. React bindings remain outside this data layer. Features see only
 * the {@link SessionFace} slice (ISession verbs + the snapshot source); the
 * remaining public members are Session Controller internals.
 */
export class Session implements SessionFace {
  // ---- Window and derived state (all private; the snapshot is the only read API) ----
  private baseSeq = SessionLogOffset(0)
  private hasMore = false
  private historyWasPartial = false
  private openState: OpenState = 'cold'
  private openError: RemoteFailure | null = null
  private openPromise: Promise<void> | null = null
  /** Bumped by stream replacement to invalidate an in-flight doOpen. Stale
   *  passes drop all writes once the generation moves on. */
  private openGeneration = 0
  private get loadingOlder(): boolean { return this.historyLoadStatus === 'loading' }
  private historyLoadStatus: SessionSnapshot['historyLoadStatus'] = 'idle'
  private olderRequest: OlderHistoryRequest | null = null
  /** Shared low-water target of the running jump loop; null when no jump is paging. */
  private jumpTargetSeq: SessionSeq | null = null
  /** The running jump loop's completion, shared by retargeting callers. */
  private jumpPromise: Promise<void> | null = null
  private pendingHistory: PendingHistory | null = null
  private readonly stopObservingInbox: () => void
  private readonly assistantStream = new ClientAssistantStream()
  private running = false
  private address: SubagentAddress | undefined
  /**
   * Sticky send marker, private input of the composerPhase derivation: set
   * when the Host accepts a prompt, never reset — the blank → engaging edge of
   * the phase machine (see ComposerPhase).
   */
  private promptAttempted = false
  /** A first accepted prompt stays in the engaging phase until its turn is observable. */
  private firstPromptPendingTurn = false
  /** New Session display state; unknown bare sessions begin conservatively blank. */
  private blankBit = true
  private removed = false
  private promptError: PromptError | null = null
  private lastAgentError: string | null = null
  /** Unsettled local submission echoes reconciled by {@link reconcileInboxDisplay}. */
  private localSubmissions = new Map<SessionRequestId, LocalSubmissionRecord>()
  /** Durable `user/message` identities currently in the `session/follow` event window. */
  private durableUsers: DurableUserIndex = EMPTY_DURABLE_USER_INDEX
  /** Current reconciled Inbox display published on {@link SessionSnapshot.inbox}. */
  private inboxDisplay: InboxDisplay = EMPTY_INBOX_DISPLAY
  /** Per-submission lifecycle callbacks owned by the Session shell. */
  private readonly submissionCallbacks = new Map<SessionRequestId, {
    readonly onAccept?: (() => void) | undefined
    readonly onRetire?: ((retirement: PendingSubmissionRetirement) => void) | undefined
  }>()
  /** Owns the addressed page/follow lifecycle while this Session is open. */
  private events: SessionEventStream | undefined

  /**
   * Host projections for this Session ID. Managed values survive replacement of the Session object.
   * @see [Session projections](../../../../../../docs/subsystems/session-projection.md)
   */
  readonly projections: ProjectionValueStore

  /** Contiguous history and live tail consumed by Conversation assembly. */
  readonly eventSource = new MutableSessionEventSource()
  private cwd: string | undefined
  private snapshotCache: SessionSnapshot
  private readonly notifier: Notifier
  /**
   * Agent-scoped cordis context, bound once by ClientSessions when it
   * mints the scope (the client mirror of the host Agent's loopCtx). The
   * Session dispatches its own scoped events through it; undefined means
   * unbound (bare object-layer construction) or already pruned — both skip
   * dispatch-dependent behavior rather than fail.
   */
  private actx: Context | undefined

  /**
   * @param sessionId - Host session identity (client sessions are always Host-born).
   * @param remote - generated Remote namespaces this session calls.
   * @param options - optional manager-owned state observers.
   */
  constructor(
    readonly sessionId: SessionId,
    private readonly remote: SessionRemotes,
    private readonly options: SessionOptions = {},
  ) {
    this.projections = options.projections ?? new ProjectionValueStore()
    this.address = options.address
    this.notifier = new Notifier(() => {
      this.snapshotCache = this.buildSnapshot()
    })
    if (this.projections.get('inbox') !== undefined || this.projections.get('admitting') !== undefined) {
      this.reconcileInbox(undefined, false)
    }
    this.snapshotCache = this.buildSnapshot()
    const stopInbox = this.projections.faceOf('inbox').subscribe(() => {
      this.reconcileInbox()
    })
    const stopAdmitting = this.projections.faceOf('admitting').subscribe(() => {
      this.reconcileInbox()
    })
    this.stopObservingInbox = () => {
      stopInbox()
      stopAdmitting()
    }
  }

  /**
   * Bind the Agent-scoped context minted by ClientSessions (single write;
   * a second bind is a wiring error and throws). Direction stays one-way at
   * this binding boundary: consumers still reach the Session via `sessions.sessionOf`,
   * while the Session holds its own dispatch point (host Agent.loopCtx
   * mirror).
   * @param actx - the agent's scoped context.
   */
  bindScope(actx: Context): void {
    if (this.actx !== undefined) throw new Error(`session ${this.sessionId} already has a bound scope`)
    this.actx = actx
  }

  /** Release the bound scope at prune time (a later rebind accompanies a freshly minted scope). */
  unbindScope(): void {
    this.actx = undefined
  }

  // ---- Operations ----

  /**
   * Register one local submission echo (see the ISession declaration). The
   * echo reconciles against Host events from now on, but it enters the
   * snapshot only once the prompt receipt or an Inbox row carrying its
   * request id shows that the Host accepted it.
   * @param input - echo content and the optional settlement callback.
   * @returns the minted identity for {@link prompt} plus the pre-prompt abandon path.
   */
  beginSubmission(input: BeginSubmissionInput): SubmissionHandle {
    const requestId = randomUUID() as SessionRequestId
    const placement: PendingSubmission['placement'] = input.mode === 'steer' ? 'steering' : 'queued'
    const idleAtStart = !this.running && !this.inboxDisplay.hasUnsettled
    if (input.onAccept !== undefined || input.onRetire !== undefined) {
      this.submissionCallbacks.set(requestId, { onAccept: input.onAccept, onRetire: input.onRetire })
    }
    this.localSubmissions.set(requestId, {
      echo: {
        requestId,
        placement,
        time: Date.now(),
        text: input.text,
        attachments: input.attachments,
      },
      accepted: false,
      ...(idleAtStart ? { idleAtStart: true } : {}),
    })
    return { requestId, abandon: () => { this.failSubmission(requestId) } }
  }

  /**
   * Send (queue/steer passed through 1:1); failures land in the snapshot's
   * promptError. The Host can hold the prompt at its admission stage, so the
   * call can stay open; the echo appears and the blank → engaging edge flips
   * only once the Host accepts the prompt.
   * @param content - text, browser-owned temporary image uploads, and staged-file receipts.
   * @param mode - queue appends after the current turn; steer interrupts it.
   * @param signal - optional caller cancellation for the complete admission round-trip.
   * @param requestId - identity from {@link beginSubmission}; a failed identified prompt retires its echo.
   * @returns the prompt result (also mirrored into promptError on failure).
   */
  async prompt(
    content: PromptContentPart[],
    mode: 'queue' | 'steer',
    signal?: AbortSignal,
    requestId?: SessionRequestId,
  ): Promise<RemoteResult<SessionPromptValue>> {
    this.promptError = null
    this.lastAgentError = null
    // Before the first await, so a turn observed ahead of the receipt clears it.
    const firstPrompt = this.blankBit && !this.firstPromptPendingTurn
    if (firstPrompt) this.firstPromptPendingTurn = true
    let result: RemoteResult<SessionPromptValue>
    if (this.address === undefined) {
      const clientTimeZone = resolvedClientTimeZone()
      result = await this.remote.session.prompt({
        requestId: requestId ?? randomUUID() as SessionRequestId,
        sessionId: this.sessionId,
        mode,
        content,
        clientTimeZone,
      }, signal)
    } else if (content.some(part => part.type === 'file')) {
      result = {
        ok: false,
        error: new RemoteError(
          'subagent/attachment-invalid',
          'subagent continuation does not accept files',
          { reason: 'SUBAGENT_FILE_UNSUPPORTED' },
        ),
      }
    } else {
      // The preceding branch rejects file parts before the narrower subagent
      // wire type is used; this array is not filtered or reordered.
      const routedContent = content as Exclude<PromptContentPart, { readonly type: 'file' }>[]
      const routed = await this.remote.subagents.prompt({
        requestId: requestId ?? randomUUID() as SessionRequestId,
        childSessionId: this.address.childSessionId,
        delivery: mode,
        content: routedContent,
        clientTimeZone: resolvedClientTimeZone(),
      }, signal)
      result = routed.ok ? { ok: true, value: { accepted: true } } : routed
    }
    if (!result.ok) {
      // Rejection must leave a first prompt blank and eligible for workspace reuse.
      if (firstPrompt) this.firstPromptPendingTurn = false
      this.promptError = { op: 'send', error: result.error }
      this.notifier.markDirty()
      if (requestId !== undefined) this.failSubmission(requestId)
      return result
    }
    if (requestId === undefined) {
      this.markPromptAccepted()
    } else {
      const record = this.localSubmissions.get(requestId)
      if (record !== undefined && (!record.accepted || (result.value.admitted === true && !record.admitted))) {
        const wasAccepted = record.accepted
        this.localSubmissions.set(requestId, {
          ...record,
          accepted: true,
          ...(result.value.admitted === true ? { admitted: true } : {}),
        })
        this.reconcileInbox(undefined, true, wasAccepted ? undefined : requestId)
        if (wasAccepted && !this.promptAttempted) this.markPromptAccepted()
      } else if (!this.promptAttempted) {
        this.markPromptAccepted()
      }
    }
    return result
  }

  /**
   * Apply the Host's acceptance of one prompt: move a blank Session to engaging
   * and notify the submitter.
   * @param requestId - identity from {@link beginSubmission}; absent for a prompt sent without an echo.
   */
  private markPromptAccepted(requestId?: SessionRequestId): void {
    const callbacks = requestId === undefined ? undefined : this.submissionCallbacks.get(requestId)
    this.promptAttempted = true
    this.blankBit = false
    this.notifier.markDirty()
    this.options.onEngaged?.(this)
    callbacks?.onAccept?.()
  }

  /**
   * Resolve one stored image into browser-consumable bytes using this Session's gateway permission scope.
   * @param attachment - complete image reference from the folded session log.
   * @returns the supplied reference after storage verification, and decoded bytes.
   */
  async readAttachment(
    attachment: ImageAttachmentRef,
  ): Promise<RemoteResult<{ attachment: ImageAttachmentRef; data: Uint8Array<ArrayBuffer> }>> {
    const result = await this.remote.session.attachment({
      sessionId: this.sessionId,
      attachment,
    })
    if (!result.ok) return result
    return { ok: true, value: { attachment: result.value.attachment, data: base64ToBytes(result.value.data) } }
  }

  /** Apply one operation to a still-pending queue occurrence. */
  async updateQueue(itemId: MessageId, action: QueueAction): Promise<RemoteResult<{ accepted: true }>> {
    return this.remote.session.updateQueue({ sessionId: this.sessionId, itemId, action })
  }

  /** Wake an idle Agent to consume already-pending queued messages in original order. */
  async resumeQueue(): Promise<RemoteResult<{ accepted: true }>> {
    return this.remote.session.resumeQueue({ sessionId: this.sessionId })
  }

  /**
   * Stop the active turn while the Host preserves pending inbox work; failures
   * land in promptError (same error-strip display slot). A subagent address
   * routes through `subagents.interruptByUser`, authorized on the target Session
   * without requiring a live parent Agent.
   * @returns the cancel result.
   */
  async cancel(): Promise<RemoteResult<{ accepted: true }>> {
    const address = this.address
    const result = address !== undefined
      ? await this.remote.subagents.interruptByUser(address.childSessionId)
      : await this.remote.session.cancel({ sessionId: this.sessionId })
    if (!result.ok) {
      this.promptError = { op: 'stop', error: result.error }
      this.notifier.markDirty()
    }
    return result
  }

  /**
   * Rename: contract session.rename 1:1. On success settle the 'title'
   * projection cell from the response's `{title, seq}` under the store's
   * higher-seq-wins rule (the push frame arriving later is a no-op replay),
   * so the list row and any useProjection('title') reader update without
   * waiting for the control-stream projection update.
   * @param title - raw title text (the host normalizes acceptance).
   * @returns the rename result (normalized accepted title + title event seq).
   */
  async rename(title: string): Promise<RemoteResult<{ title: string; seq: SessionSeq }>> {
    const result = await this.remote.session.rename({ sessionId: this.sessionId, title })
    if (!result.ok) return result
    const seq = SessionSeq(result.value.seq)
    this.projections.apply('title', result.value.title, seq)
    return { ok: true, value: { title: result.value.title, seq } }
  }

  /**
   * Execute one slash-command line against this session's agent — pure
   * admission semantics (the host executor durably logs the lifecycle;
   * outcomes render as flow nodes, never as a response echo).
   * @param line - the full command line, leading slash included.
   * @returns the admission result.
   */
  async command(line: string): Promise<RemoteResult<{ matched: boolean }>> {
    const result = await this.remote.commands.execute(this.sessionId, line, [])
    if (!result.ok) return result
    return { ok: true, value: { matched: result.value !== undefined } }
  }

  /** First open: pull the tail page (idempotent — in-flight/already-open returns the existing promise). */
  open(): Promise<void> {
    if (this.openState === 'open') return Promise.resolve()
    if (this.openPromise !== null) return this.openPromise
    const promise = this.doOpen(this.openGeneration).finally(() => {
      // Identity-guarded: a superseded open must not null out the promise resync just started.
      if (this.openPromise === promise) this.openPromise = null
    })
    this.openPromise = promise
    return promise
  }

  /** @inheritdoc */
  async loadOlder(options?: { deferConsumption?: boolean }): Promise<void> {
    const request = this.prepareOlder()
    await request?.promise
    if (request !== null && this.olderRequest === request
      && (!options?.deferConsumption || request.page?.entries.length === 0)) this.consumeOlder()
  }

  private prepareOlder(): OlderHistoryRequest | null {
    if (this.olderRequest !== null) return this.olderRequest
    const events = this.events
    if (this.openState !== 'open' || !this.hasMore || this.loadingOlder || events === undefined) return null
    const request: OlderHistoryRequest = {
      generation: this.openGeneration,
      beforeSeq: this.baseSeq,
      page: null,
      invalidated: false,
      recovering: false,
      consuming: false,
    }
    this.olderRequest = request
    this.historyLoadStatus = 'loading'
    this.notifier.markDirty()
    request.promise = (async () => {
      try {
        await events.prepend({ beforeSeq: request.beforeSeq, ...HISTORY_PAGE_OPTIONS })
        if (this.olderRequest !== request) return
        if (request.invalidated || request.generation !== this.openGeneration || request.beforeSeq !== this.baseSeq) return
        const page = request.page
        const first = page?.entries[0]
        this.historyLoadStatus = page === null || (first === undefined ? page.hasMore : first.event.seq >= request.beforeSeq)
          ? 'error' : 'pendingConsumption'
      } catch (error) {
        if (this.olderRequest !== request) return
        request.page = null
        this.historyLoadStatus = 'error'
        if (!isRemoteFailure(error)) console.error('[session-controller] loadOlder failed:', error)
      } finally {
        if (this.olderRequest === request) {
          if (request.invalidated && this.events === events) {
            // A replacement restores the transport cursor before another page uses the visible window.
            request.recovering = true
            this.historyLoadStatus = 'loading'
            events.restart()
          } else if (this.historyLoadStatus === 'error') this.olderRequest = null
          this.notifier.markDirty()
        }
      }
    })()
    return request
  }

  /** @inheritdoc */
  consumeOlder(): boolean {
    const request = this.olderRequest
    if (request === null || request.consuming || this.historyLoadStatus !== 'pendingConsumption' || request.page === null) return false
    if (this.openState !== 'open' || request.invalidated || request.generation !== this.openGeneration
      || request.beforeSeq !== this.baseSeq) {
      this.clearOlderHistory()
      return false
    }
    const page = request.page
    // Retain the request through synchronous feed notification so subscribers cannot reenter consumption.
    request.consuming = true
    try {
      this.prependWindow(page.entries, page.hasMore)
      return true
    } catch (error) {
      if (this.olderRequest === request) this.historyLoadStatus = 'error'
      throw error
    } finally {
      if (this.olderRequest === request) {
        this.olderRequest = null
        if (this.historyLoadStatus !== 'error') this.historyLoadStatus = 'idle'
      }
      this.notifier.markDirty()
    }
  }

  private clearOlderHistory(): void {
    this.olderRequest = null
    this.historyLoadStatus = this.pendingHistory === null ? 'idle' : 'loading'
    this.notifier.markDirty()
  }

  /** Jump loader: page backwards until the window covers seq (see ISession.loadThrough). */
  loadThrough(seq: SessionSeq): Promise<void> {
    this.consumeOlder()
    if (this.olderRequest !== null) return Promise.resolve()
    if (this.openState !== 'open' || !this.hasMore || this.baseSeq <= seq) return Promise.resolve()
    if (this.jumpPromise !== null) {
      // Retarget the running loop to the lowest requested seq.
      this.jumpTargetSeq = SessionSeq(Math.min(this.jumpTargetSeq ?? seq, seq))
      return this.jumpPromise
    }
    // A plain single-page pull owns the busy flag; the jump does not queue
    // behind it (the caller retries once it settles) and must leave no
    // target behind — only the loop's finally clears that field, and no
    // loop starts here.
    if (this.loadingOlder) return Promise.resolve()
    const events = this.events
    if (events === undefined) return Promise.resolve()
    const pending: PendingHistory = {
      beforeSeq: this.baseSeq,
      hasMore: this.hasMore,
      pages: [],
    }
    this.pendingHistory = pending
    this.jumpTargetSeq = seq
    this.historyLoadStatus = 'loading'
    this.notifier.markDirty()
    // Stale-pass guard (the doOpen pattern): a resync mid-loop replaces the
    // stream generation; this pass then stops instead of paging the new
    // generation toward its old target.
    const generation = this.openGeneration
    this.jumpPromise = (async () => {
      try {
        while (this.jumpTargetSeq !== null && pending.beforeSeq > this.jumpTargetSeq) {
          if (generation !== this.openGeneration) return
          const before = pending.beforeSeq
          await events.prepend({ beforeSeq: before, ...JUMP_PAGE_OPTIONS })
          if (generation !== this.openGeneration || this.pendingHistory !== pending) return
          // No-progress guard: an empty or dropped page that still claims more
          // history must end the loop, not spin it.
          if (pending.beforeSeq >= before) {
            if (pending.hasMore) this.historyLoadStatus = 'error'
            return
          }
          if (!pending.hasMore) return
        }
      } catch (error) {
        if (generation === this.openGeneration && this.pendingHistory === pending) this.historyLoadStatus = 'error'
        if (!isRemoteFailure(error)) {
          console.error('[session-controller] loadThrough failed:', error)
        }
      } finally {
        if (this.pendingHistory === pending) {
          this.jumpTargetSeq = null
          this.jumpPromise = null
          this.pendingHistory = null
          if (this.historyLoadStatus === 'loading') this.historyLoadStatus = 'idle'
          if (generation === this.openGeneration && pending.pages.length > 0) {
            this.prependWindow(pending.pages.reverse().flat(), pending.hasMore)
          }
          this.notifier.markDirty()
        }
      }
    })()
    return this.jumpPromise
  }

  /** Rebuild an opened history source after address replacement.
   *  Invalidates any in-flight open first; projection state belongs to the independently
   *  reconnecting control stream and remains untouched. */
  async resync(): Promise<void> {
    if (this.openState === 'cold') return // never opened: no window to rebuild (doOpen flips to 'loading' synchronously, so cold implies no in-flight open)
    const generation = ++this.openGeneration
    this.clearOlderHistory()
    const events = this.events
    this.events = undefined
    await events?.dispose()
    // A disconnect during teardown ends this rebuild; the Session stays cold.
    if (generation !== this.openGeneration) return
    this.openPromise = null
    this.openState = 'cold'
    this.openError = null
    this.baseSeq = SessionLogOffset(0)
    this.notifier.markDirty()
    await this.open()
  }

  workingDirectory(): string | undefined {
    return sessionDirectory(this)
  }

  executionWorkingDirectory(): string | undefined {
    return executionDirectory(this)
  }

  // ---- Subscription API (useSyncExternalStore direct wiring) ----

  /**
   * uSES subscription entry.
   * @param listener - change callback.
   * @returns the unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    return this.notifier.subscribe(listener)
  }

  /**
   * Cached Session snapshot (rebuilt lazily when dirty with no listeners).
   * @returns the cached reference (stable until the next flush).
   */
  getSnapshot(): SessionSnapshot {
    this.notifier.ensureFresh()
    return this.snapshotCache
  }

  // ---- Manager-only entry points (@internal; never called by the UI) ----

  /**
   * Record the header directory that a catalog row or the follow opening supplies.
   * Both carry the same header field, so the latest known value replaces the earlier one.
   * @param cwd - Original project directory; undefined keeps the recorded value.
   */
  handleDirectory(cwd: string | undefined): void {
    if (cwd === undefined || this.cwd === cwd) return
    this.cwd = cwd
    this.notifier.markDirty()
  }

  /**
   * Running-bit relay from the host stream (list entry and snapshot stay consistent).
   * @param running - the new running state.
   */
  handleRunning(running: boolean): void {
    // Running converts display state without establishing durable turn history.
    if (running && this.blankBit) {
      this.blankBit = false
      this.notifier.markDirty()
    }
    if (running) this.firstPromptPendingTurn = false
    if (this.running === running) return
    this.running = running
    this.notifier.markDirty()
  }

  /**
   * Install or clear the catalog-discovered transport address. A changed
   * address rebuilds an already-open window through its new history route.
   * @param address - direct parent/child address, or undefined for ordinary transport.
   */
  configureSubagent(address: SubagentAddress | undefined): void {
    const same = this.address?.parentSessionId === address?.parentSessionId
      && this.address?.childSessionId === address?.childSessionId
      && this.address?.mode === address?.mode
    this.address = address
    if (!same && this.openState !== 'cold') void this.resync()
    else this.notifier.markDirty()
  }

  /**
   * Apply the Manager's effective display blank, further reconciled with the
   * current `sessionListMetadata` projection. Local send attempts and current
   * running state prevent re-blanking; an earlier false summary alone does not.
   * The Manager retains acceptance and earlier running observations across
   * Session-object replacement.
   * @param blank - New Session display state after Manager reconciliation.
   */
  handleBlank(blank: boolean): void {
    blank = blank && this.projections.values().sessionListMetadata?.blank !== false
    if (blank === this.blankBit) return
    if (blank && (this.promptAttempted || this.running)) return
    this.blankBit = blank
    this.notifier.markDirty()
  }

  /**
   * Set `SessionSnapshot.removed`; the resident instance is retained.
   * @param removed - whether the Host Session list omits this Session.
   */
  handleRemoved(removed: boolean): void {
    if (this.removed === removed) return
    this.removed = removed
    this.notifier.markDirty()
  }

  /**
   * `api-session/error` relay: the outlet for live failures with no turn position.
   * @param message - the stringified error.
   */
  handleAgentError(message: string): void {
    this.lastAgentError = message
    this.notifier.markDirty()
  }

  /**
   * Keep only the last page visible and buffer the older entries in the event stream, so paging back returns them
   * without a request. Applies only to an open window longer than one page with no paging in progress.
   */
  bufferOlder(): void {
    // A page that arrived but was not consumed joins the window first, so no remounted view finds it waiting.
    this.consumeOlder()
    const events = this.events
    if (this.openState !== 'open' || events === undefined || this.olderRequest !== null || this.pendingHistory !== null) return
    const { entries } = this.eventSource.getSnapshot()
    const start = tailPageStart(entries, HISTORY_PAGE_OPTIONS.turnWindow)
    const first = entries[start]
    const older = entries.slice(0, start)
    if (first === undefined || older.length === 0 || !older.every(isDurableEntry)) return
    events.bufferOlder(older, first.event.seq, this.hasMore)
    this.baseSeq = SessionLogOffset(first.event.seq)
    this.hasMore = true
    this.historyWasPartial = true
    const tail = entries.slice(start)
    this.durableUsers = indexDurableUsers(tail)
    this.reconcileInbox()
    this.eventSource.replace(tail, true)
    this.notifier.markDirty()
  }

  /**
   * Close the event connection and drop the window while keeping the Session object, including pending
   * submission echoes; the next `open()` connects as the first open did.
   * @returns when the Remote iterator has completed teardown.
   */
  async disconnect(): Promise<void> {
    if (this.openState === 'cold') return
    this.openGeneration++
    this.clearOlderHistory()
    const events = this.events
    this.events = undefined
    this.openPromise = null
    this.openState = 'cold'
    this.openError = null
    this.baseSeq = SessionLogOffset(0)
    this.hasMore = false
    this.durableUsers = EMPTY_DURABLE_USER_INDEX
    this.reconcileInbox()
    this.eventSource.replace([], false)
    this.notifier.markDirty()
    await events?.dispose()
  }

  /**
   * Stop the Session's live Remote source.
   * @returns when the Remote iterator has completed teardown.
   */
  async dispose(): Promise<void> {
    this.stopObservingInbox()
    // Unsettled echoes retire as failed so their owners can restore or release browser resources.
    const unsettled = [...this.localSubmissions.keys()]
    this.localSubmissions.clear()
    this.durableUsers = EMPTY_DURABLE_USER_INDEX
    if (this.inboxDisplay !== EMPTY_INBOX_DISPLAY) {
      this.inboxDisplay = EMPTY_INBOX_DISPLAY
      this.snapshotCache = this.buildSnapshot()
    }
    for (const requestId of unsettled) this.fireRetirement(requestId, { reason: 'failed' })
    this.openGeneration++
    this.clearOlderHistory()
    const events = this.events
    this.events = undefined
    await events?.dispose()
  }

  // ---- Private ----

  /** @param generation - openGeneration at launch; stale passes cannot publish after replacement. */
  private async doOpen(generation: number): Promise<void> {
    this.openState = 'loading'
    this.openError = null
    this.notifier.markDirty()
    const events = new SessionEventStream(this.remote, this.sessionAddress(), {
      publish: (change) => {
        if (generation !== this.openGeneration || this.events !== events) return
        this.acceptEventChange(change)
      },
      failed: (error) => {
        this.failEventStream(events, generation, error)
      },
    })
    this.events = events
    try {
      await events.open(HISTORY_PAGE_OPTIONS)
      if (generation !== this.openGeneration || this.events !== events) return
      this.openState = 'open'
    } catch (error) {
      if (generation !== this.openGeneration || this.events !== events) return
      if (!isRemoteFailure(error)) throw error
      this.events = undefined
      this.openState = 'error'
      this.openError = error
    } finally {
      if (generation === this.openGeneration) this.notifier.markDirty()
    }
  }

  /** Apply one contiguous journal update already reconciled by the Remote stream. */
  private acceptEventChange(change: SessionJournalChange): void {
    switch (change.type) {
      case 'replace':
        this.handleDirectory(change.page.header?.cwd)
        this.installWindow(
          change.entries,
          change.hasMore,
          change.page.projections === undefined ? undefined : projectionsBaseline(change.page.projections),
          change.page.assistantStream,
        )
        return
      case 'prepend':
        if (this.olderRequest !== null) {
          this.olderRequest.page = { entries: change.entries, hasMore: change.hasMore }
        } else this.prependWindow(change.entries, change.hasMore)
        return
      case 'append':
        this.publishAssistantEntry(this.assistantStream.acceptDurable(change.entry))
        return
      case 'assistant-stream':
        this.publishAssistantEntry(this.assistantStream.acceptFrame(change.frame))
    }
  }

  /** Replace the complete contiguous window and apply page-owned projection metadata. */
  private installWindow(
    entries: readonly SessionEventLikeEntry[],
    hasMore: boolean,
    projections?: ProjectionsBaseline,
    assistantStream?: SessionAssistantStreamBaseline,
  ): void {
    // A durable gap-repair page has no assistant baseline. Clearing transient
    // attempts makes a held notification reopen follow once for an atomic
    // page/baseline pair instead of applying it to an unrelated repair cut.
    const visible = this.assistantStream.replace(entries, assistantStream)
    if (this.olderRequest !== null && this.loadingOlder && !this.olderRequest.recovering) {
      this.olderRequest.invalidated = true
      this.olderRequest.page = null
    } else this.clearOlderHistory()
    this.baseSeq = SessionLogOffset(entries[0]?.event.seq ?? 0)
    this.hasMore = hasMore
    this.historyWasPartial ||= hasMore
    if (this.pendingHistory !== null) {
      this.pendingHistory.beforeSeq = this.baseSeq
      this.pendingHistory.hasMore = hasMore
      this.pendingHistory.pages.length = 0
    }
    if (visible.some(entry => entry.event.type === 'turn/start')) this.firstPromptPendingTurn = false
    if (projections !== undefined) this.projections.seed(projections)
    this.durableUsers = indexDurableUsers(visible)
    this.reconcileInbox(projections?.asOfSeq)
    this.eventSource.replace(visible, hasMore)
    this.notifier.markDirty()
  }

  private publishAssistantEntry(result: ClientAssistantStreamResult): void {
    if (result?.type === 'rebaseline') {
      const events = this.events
      queueMicrotask(() => {
        if (events !== undefined && this.events === events) events.restart()
      })
      return
    }
    if (result?.type === 'settlement') {
      this.eventSource.settleAssistant(result.attemptId, result.entry)
      this.notifier.markDirty()
      return
    }
    if (result?.type === 'abandonment') {
      this.eventSource.settleAssistant(result.attemptId)
      this.notifier.markDirty()
      return
    }
    if (result?.type === 'publish') {
      const changed = this.appendLive(result.entry)
      if (result.retireAttemptId !== undefined) this.eventSource.settleAssistant(result.retireAttemptId)
      if (changed || result.retireAttemptId !== undefined) this.notifier.markDirty()
    } else if (result?.type === 'transient') {
      // A live chunk changes no SessionSnapshot field; the event feed alone publishes it.
      this.eventSource.append(result.entry)
    }
  }

  /** Prepend one stream-validated history page. */
  private prependWindow(entries: readonly SessionEventLikeEntry[], hasMore: boolean): void {
    if (this.pendingHistory !== null) {
      const pending = this.pendingHistory
      pending.beforeSeq = entries[0] === undefined ? pending.beforeSeq : SessionLogOffset(entries[0].event.seq)
      pending.hasMore = hasMore
      pending.pages.push(entries)
      return
    }
    this.baseSeq = entries[0] === undefined ? this.baseSeq : SessionLogOffset(entries[0].event.seq)
    this.hasMore = hasMore
    this.historyWasPartial ||= hasMore
    this.durableUsers = indexDurableUsers(entries, this.durableUsers)
    this.reconcileInbox()
    this.eventSource.prepend(entries, hasMore)
  }

  /** Append one stream-validated live event. */
  private appendLive(entry: SessionLiveEventEntry): boolean {
    const event = entry.event
    const awaitingFirstTurn = this.firstPromptPendingTurn
    if (event.type === 'turn/start') this.firstPromptPendingTurn = false
    // Reconcile before the feed append so image preview seeding and inbox display
    // updates are ready before the synchronous Conversation flush runs.
    let inboxChanged = false
    if (event.type === 'user/message') {
      this.durableUsers = indexDurableUsers([entry], this.durableUsers)
      inboxChanged = this.reconcileInbox()
    }
    this.eventSource.append(entry)
    return inboxChanged || awaitingFirstTurn !== this.firstPromptPendingTurn
  }

  /** Recompute `inboxDisplay` from local submissions, Host `inbox`/`admitting` projections, and durable window. */
  private reconcileInbox(baselineSeq?: number, notify = true, newlyAccepted?: SessionRequestId): boolean {
    const result = reconcileInboxDisplay(this.inboxDisplay, {
      local: this.localSubmissions,
      inbox: this.projections.get('inbox') as InboxState | undefined,
      inboxSeq: this.projections.seqOf('inbox'),
      admitting: this.projections.get('admitting') as AdmittingState | undefined,
      admittingSeq: this.projections.seqOf('admitting'),
      durable: this.durableUsers,
      baselineSeq,
    })
    this.localSubmissions = result.local
    this.inboxDisplay = result.display
    if (result.changed && notify) this.notifier.markDirty()
    if (newlyAccepted !== undefined) this.markPromptAccepted(newlyAccepted)
    for (const requestId of result.accepted) this.markPromptAccepted(requestId)
    for (const { requestId, retirement } of result.retired) this.fireRetirement(requestId, retirement)
    return result.changed || newlyAccepted !== undefined || result.accepted.length > 0
  }

  /** Remove one unaccepted local submission on failure or caller abandonment and notify its owner. */
  private failSubmission(requestId: SessionRequestId): void {
    const record = this.localSubmissions.get(requestId)
    if (record === undefined || record.accepted) return
    this.localSubmissions.delete(requestId)
    this.reconcileInbox()
    this.fireRetirement(requestId, { reason: 'failed' })
  }

  private fireRetirement(requestId: SessionRequestId, retirement: PendingSubmissionRetirement): void {
    const callbacks = this.submissionCallbacks.get(requestId)
    this.submissionCallbacks.delete(requestId)
    callbacks?.onRetire?.(retirement)
  }

  /** Publish a terminal background failure only while this stream still owns the Session. */
  private failEventStream(events: SessionEventStream, generation: number, error: unknown): void {
    if (generation !== this.openGeneration || this.events !== events) return
    if (!isRemoteFailure(error)) throw error
    this.openGeneration++
    this.clearOlderHistory()
    this.events = undefined
    this.openPromise = null
    this.openState = 'error'
    this.openError = error
    void events.dispose()
    this.notifier.markDirty()
  }

  private buildSnapshot(): SessionSnapshot {
    const identity = this.projections.values().subagent
    return {
      sessionId: this.sessionId,
      ...(this.cwd === undefined ? {} : { cwd: this.cwd }),
      inbox: this.inboxDisplay,
      running: this.running,
      subagent: this.address === undefined
        ? null
        : {
          address: this.address.mode === 'unknown' && identity != null
            ? { ...this.address, mode: identity.mode }
            : this.address,
        },
      removed: this.removed,
      openState: this.openState,
      openError: this.openError,
      hasMore: this.hasMore,
      historyWasPartial: this.historyWasPartial,
      loadingOlder: this.loadingOlder,
      historyLoadStatus: this.historyLoadStatus,
      promptError: this.promptError,
      blank: this.blankBit,
      lastAgentError: this.lastAgentError,
      promptAttempted: this.promptAttempted,
      // The flag is set before the receipt; the Session leaves blank only once the Host accepted the prompt.
      awaitingFirstTurn: this.firstPromptPendingTurn && !this.blankBit,
    }
  }

  private sessionAddress(): SessionAddress {
    return this.address === undefined
      ? { kind: 'session', sessionId: this.sessionId }
      : { kind: 'subagent', ...this.address }
  }
}
