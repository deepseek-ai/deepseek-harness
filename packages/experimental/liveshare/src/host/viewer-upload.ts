/**
 * Owner-side assembly of one viewer page's upload.
 *
 * A viewer page reaches the owner only through JSON requests on the Relay read channel, and the raw
 * upload route is owner-only. The page opens an upload for a Session the share serves, appends
 * ordered base64 chunks at the upload's consecutive byte offsets, completes it, and receives the
 * same upload value the raw route returns. The queue acknowledges a chunk only after its consumer
 * takes it, so a slow sink bounds buffered bytes without a fixed threshold.
 *
 * An upload is released on abort, idle timeout, viewer refusal, or when its share closes. A
 * completed upload keeps its result for the same idle window so repeating the completion request
 * is idempotent, unless the global completed-result limit evicts the oldest result first.
 *
 * @module @deepseek-ai/dsh-experimental-liveshare/src/host/viewer-upload
 */

import { randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Context } from '@deepseek-ai/cordis'
import { identityKeyOf, type ShareRpcActor } from '@deepseek-ai/dsh-experimental-liveshare-protocol'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { ViewerUploadChunk, ViewerUploadId, ViewerUploadOpenRequest } from '../viewer-channel.ts'
import { isRecord } from './wire-json.ts'

/** Longest an upload may stay idle before its buffered bytes are released, in milliseconds. */
export const VIEWER_UPLOAD_IDLE_MS = 5 * 60_000

/** Most incomplete uploads one reader may hold in one share at once. */
export const VIEWER_UPLOAD_LIMIT = 8

/** Most settled upload results retained for idempotent completion across all readers. */
export const VIEWER_UPLOAD_COMPLETED_LIMIT = 32

/** How often unfinished uploads are checked against {@link VIEWER_UPLOAD_IDLE_MS}. */
export const VIEWER_UPLOAD_SWEEP_INTERVAL_MS = 30_000

/** Connection result fields the viewer page reads for one upload call. */
export type ViewerUploadResult =
  | { readonly ok: true; readonly value?: unknown }
  | {
    readonly ok: false
    readonly error: { readonly code: string; readonly message: string; readonly details: object }
  }

/** Host upload service members this reader uses, structurally typed to keep the Host face free of the client package. */
export interface ViewerUploadService {
  uploadStream(request: {
    readonly sessionId: SessionId
    readonly data: AsyncIterable<Uint8Array>
    readonly signal?: AbortSignal
    readonly name?: string
  }): Promise<unknown>
  uploadImageStream(request: {
    readonly sessionId: SessionId
    readonly data: AsyncIterable<Uint8Array>
    readonly mediaType: string
    readonly signal?: AbortSignal
    readonly name?: string
  }): Promise<unknown>
}

/** Store one assembled upload for one Session, as the HTTP upload route does. */
export type ViewerUploadSink = (request: {
  readonly sessionId: string
  readonly mediaType?: string
  readonly name?: string
  readonly data: AsyncIterable<Uint8Array>
  readonly signal: AbortSignal
}) => Promise<ViewerUploadResult>

/** Parameters that open one upload for a visible Session. */
export interface ViewerUploadOpenInput {
  readonly shareId: string
  readonly actor: ShareRpcActor
  readonly visibleSessionIds: readonly string[]
  readonly sessionId: string
  readonly mediaType?: string
  readonly name?: string
  readonly signal: AbortSignal | undefined
}

/** Parameters of one upload chunk append. */
export interface ViewerUploadChunkInput {
  readonly shareId: string
  readonly actor: ShareRpcActor
  readonly visibleSessionIds: readonly string[]
  readonly chunk: ViewerUploadChunk
  readonly signal: AbortSignal | undefined
}

/** Parameters that finish one upload and wait for its stored value. */
export interface ViewerUploadCompleteInput {
  readonly shareId: string
  readonly actor: ShareRpcActor
  readonly visibleSessionIds: readonly string[]
  readonly uploadId: string
  readonly signal: AbortSignal | undefined
}

/** Uploads one viewer reader owns. */
export interface ViewerUploads {
  /**
   * Open one upload for a visible Session and start its upload service sink.
   * @param input - Share, reader, visibility, target Session, declared media type and name.
   * @returns The Connection result carrying the server-minted `uploadId`.
   */
  open(input: ViewerUploadOpenInput): ViewerUploadResult
  /**
   * Append one chunk and return the offset after that chunk.
   * @param input - Share, reader, visibility, chunk and cancellation signal.
   * @returns The Connection result fields the page reads.
   */
  accept(input: ViewerUploadChunkInput): Promise<ViewerUploadResult>
  /**
   * Finish the upload and wait for its stored value. Repeating it returns the same value while
   * the result remains retained; retaining more than the global completed-result limit evicts the
   * oldest result first.
   * @param input - Share, reader, visibility, upload identity and cancellation signal.
   * @returns The Connection result fields the page reads.
   */
  complete(input: ViewerUploadCompleteInput): Promise<ViewerUploadResult>
  /**
   * Discard one unfinished upload when its page cancels or drops it.
   * @param shareId - Share the upload arrived through.
   * @param actor - Reader that opened the upload.
   * @param uploadId - Server-minted upload identity.
   */
  abort(shareId: string, actor: ShareRpcActor, uploadId: string): void
  /**
   * Discard every unfinished upload of one share.
   * @param shareId - Share whose uploads end.
   */
  closeShare(shareId: string): void
  /**
   * Discard unfinished uploads one reader owns in one share.
   * @param shareId - Share whose uploads to check.
   * @param viewer - Reader whose uploads end.
   */
  closeViewer(shareId: string, viewer: ShareRpcActor): void
  /**
   * Discard unfinished uploads whose reader the predicate refuses.
   * @param shareId - Share whose uploads to check.
   * @param isRefused - Refusal for one reader identity.
   */
  closeRefused(shareId: string, isRefused: (actor: ShareRpcActor) => boolean): void
  /**
   * Cancel every unfinished upload and wait for each upload sink to settle.
   * @returns Resolves after every upload sink settles.
   */
  close(): Promise<void>
}

interface PendingUpload {
  readonly shareId: string
  readonly actor: ShareRpcActor
  readonly actorKey: string
  readonly sessionId: string
  readonly mediaType?: string
  readonly name?: string
  readonly queue: UploadQueue
  readonly controller: AbortController
  readonly result: Promise<ViewerUploadResult>
  received: number
  lastActivity: number
  finalRequested: boolean
  settled: boolean
  busy: boolean
}

class UploadQueue implements AsyncIterable<Uint8Array> {
  private readonly chunks: Uint8Array[] = []
  private wake: (() => void) | undefined
  private closed = false
  private failure: { readonly value: unknown } | undefined
  private readonly drainWaiters = new Set<() => void>()

  push(chunk: Uint8Array): void {
    this.chunks.push(chunk)
    this.wakeUp()
  }

  end(): void {
    this.closed = true
    this.wakeUp()
    this.wakeDrain()
  }

  fail(value: unknown): void {
    if (this.closed) return
    this.failure = { value }
    this.closed = true
    this.chunks.length = 0
    this.wakeUp()
    this.wakeDrain()
  }

  private wakeUp(): void {
    const wake = this.wake
    this.wake = undefined
    wake?.()
  }

  private wakeDrain(): void {
    for (const wake of [...this.drainWaiters]) wake()
    this.drainWaiters.clear()
  }

  /**
   * Wait until the consumer has taken the chunk just pushed, keeping at most one queued chunk.
   * @param signal - Aborts the wait; the caller checks cancellation after waking.
   * @returns Resolves when the consumer drained the chunk, the queue closed, or the wait was cancelled.
   */
  async waitForDrain(signal: AbortSignal | undefined): Promise<void> {
    await new Promise<void>((resolve) => {
      const done = (): void => {
        this.drainWaiters.delete(done)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      this.drainWaiters.add(done)
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
    for (;;) {
      while (this.chunks.length > 0) {
        const chunk = this.chunks.shift() as Uint8Array
        this.wakeDrain()
        yield chunk
      }
      if (this.failure !== undefined) throw this.failure.value
      if (this.closed) return
      await new Promise<void>((resolve) => { this.wake = resolve })
    }
  }
}

function isSettled(state: PendingUpload): boolean {
  return state.settled
}

function invalid(code: string, message: string): ViewerUploadResult {
  return { ok: false, error: { code, message, details: {} } }
}

function failureResult(error: unknown): ViewerUploadResult {
  const failure = remoteErrorOf(error)
  if (failure !== undefined) {
    return { ok: false, error: { code: failure.code, message: failure.message, details: failure.details } }
  }
  return {
    ok: false,
    error: { code: 'gateway/internal', message: error instanceof Error ? error.message : String(error), details: {} },
  }
}

/**
 * Read one upload open payload from a viewer request.
 * @param value - Decoded `payload` of the viewer call envelope.
 * @returns The validated open request, or undefined for any other value.
 */
export function readViewerUploadOpen(value: unknown): ViewerUploadOpenRequest | undefined {
  if (!isRecord(value)) return undefined
  const { sessionId, mediaType, name } = value
  if (typeof sessionId !== 'string' || sessionId === '') return undefined
  if (mediaType !== undefined && typeof mediaType !== 'string') return undefined
  if (name !== undefined && typeof name !== 'string') return undefined
  return {
    sessionId,
    ...(mediaType === undefined ? {} : { mediaType }),
    ...(name === undefined ? {} : { name }),
  }
}

function uploadIdString(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  const { uploadId } = value
  return typeof uploadId === 'string' && uploadId !== '' && uploadId.length <= 128 ? uploadId : undefined
}

/**
 * Read one upload completion or abort payload from a viewer request.
 * @param value - Decoded `payload` of the viewer call envelope.
 * @returns The validated upload identity, or undefined for any other value.
 */
export function readViewerUploadId(value: unknown): ViewerUploadId | undefined {
  const uploadId = uploadIdString(value)
  return uploadId === undefined ? undefined : { uploadId }
}

/**
 * Read one upload chunk payload from a viewer request.
 * @param value - Decoded `payload` of the viewer call envelope.
 * @returns The validated chunk, or undefined for any other value.
 */
export function readViewerUploadChunk(value: unknown): ViewerUploadChunk | undefined {
  if (!isRecord(value)) return undefined
  const uploadId = uploadIdString(value)
  if (uploadId === undefined) return undefined
  const { offset, data } = value
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return undefined
  if (typeof data !== 'string') return undefined
  return { uploadId, offset, data }
}

/**
 * Build the sink that stores viewer uploads through the owner's own upload service.
 * The service is read per call so a composition that mounts it later serves the next upload; an
 * owner without one refuses with `liveshare/upload-unavailable`.
 * @param ctx - Owner Host context.
 * @returns The viewer upload sink.
 */
export function createViewerUploadSink(ctx: Context): ViewerUploadSink {
  return async (request) => {
    const uploads = ctx.get('fileUploads') as ViewerUploadService | undefined
    if (uploads === undefined) {
      return invalid('liveshare/upload-unavailable', 'this owner serves no viewer uploads')
    }
    try {
      const sessionId = brandString<SessionId>(request.sessionId)
      const name = request.name === undefined ? {} : { name: request.name }
      let value: unknown
      if (request.mediaType === undefined) {
        value = await uploads.uploadStream({
          sessionId,
          data: request.data,
          signal: request.signal,
          ...name,
        })
      } else {
        value = await uploads.uploadImageStream({
          sessionId,
          data: request.data,
          mediaType: request.mediaType,
          signal: request.signal,
          ...name,
        })
      }
      return { ok: true, value }
    } catch (error: unknown) {
      return failureResult(error)
    }
  }
}

/**
 * Build the upload lifecycle for one viewer reader.
 * @param sink - Stores one assembled upload; absent refuses every upload as unavailable.
 * @returns The viewer uploads owned by the reader.
 */
export function createViewerUploads(sink: ViewerUploadSink | undefined): ViewerUploads {
  const pending = new Map<string, PendingUpload>()
  const inFlight = new Map<Promise<ViewerUploadResult>, { readonly key: string; readonly state: PendingUpload }>()
  let sweepTimer: ReturnType<typeof setInterval> | undefined

  const keyOf = (shareId: string, actor: ShareRpcActor, uploadId: string): string =>
    `${shareId}\u0000${identityKeyOf(actor)}\u0000${uploadId}`

  const stopSweep = (): void => {
    if (sweepTimer === undefined) return
    clearInterval(sweepTimer)
    sweepTimer = undefined
  }

  const discard = (key: string, state: PendingUpload): void => {
    pending.delete(key)
    state.controller.abort()
    if (pending.size === 0) stopSweep()
  }

  const sweep = (now: number): void => {
    for (const [key, state] of pending) {
      if (!state.busy && now - state.lastActivity > VIEWER_UPLOAD_IDLE_MS) discard(key, state)
    }
    if (pending.size === 0) stopSweep()
  }

  const armSweep = (): void => {
    if (sweepTimer !== undefined) return
    const timer = setInterval(() => { sweep(Date.now()) }, VIEWER_UPLOAD_SWEEP_INTERVAL_MS)
    // Idle cleanup must never keep a process alive by itself.
    timer.unref()
    sweepTimer = timer
  }

  const isCompletedResult = (state: PendingUpload): boolean => state.finalRequested && state.settled

  const trimCompleted = (): void => {
    const completed: [string, PendingUpload][] = []
    for (const entry of pending) {
      if (isCompletedResult(entry[1])) completed.push(entry)
    }
    if (completed.length <= VIEWER_UPLOAD_COMPLETED_LIMIT) return
    completed.sort(([, left], [, right]) => left.lastActivity - right.lastActivity)
    for (let index = 0; index < completed.length - VIEWER_UPLOAD_COMPLETED_LIMIT; index++) {
      const entry = completed[index] as [string, PendingUpload]
      discard(entry[0], entry[1])
    }
  }

  const start = (input: ViewerUploadOpenInput, key: string): ViewerUploadResult | PendingUpload => {
    if (sink === undefined) return invalid('liveshare/upload-unavailable', 'this owner serves no viewer uploads')
    const controller = new AbortController()
    const queue = new UploadQueue()
    controller.signal.addEventListener('abort', () => { queue.fail(controller.signal.reason) }, { once: true })
    let started: Promise<ViewerUploadResult>
    try {
      started = sink({
        sessionId: input.sessionId,
        data: queue,
        signal: controller.signal,
        ...(input.mediaType === undefined ? {} : { mediaType: input.mediaType }),
        ...(input.name === undefined ? {} : { name: input.name }),
      })
    } catch (error) {
      return failureResult(error)
    }
    const result = started.catch(failureResult)
    const state: PendingUpload = {
      shareId: input.shareId,
      actor: input.actor,
      actorKey: identityKeyOf(input.actor),
      sessionId: input.sessionId,
      ...(input.mediaType === undefined ? {} : { mediaType: input.mediaType }),
      ...(input.name === undefined ? {} : { name: input.name }),
      queue,
      controller,
      result,
      received: 0,
      lastActivity: Date.now(),
      finalRequested: false,
      settled: false,
      busy: false,
    }
    inFlight.set(result, { key, state })
    // A result that settles before completion must unblock a chunk waiting for its consumer.
    void result.then(() => {
      state.settled = true
      inFlight.delete(result)
      if (!state.finalRequested) queue.fail(/* plain-error: Queue wake sentinel. */ new Error('liveshare: upload ended early'))
      else trimCompleted()
    })
    pending.set(key, state)
    armSweep()
    return state
  }

  return {
    open(input) {
      const now = Date.now()
      sweep(now)
      input.signal?.throwIfAborted()
      if (!input.visibleSessionIds.includes(input.sessionId)) {
        return invalid('liveshare/read-only', 'the viewer cannot upload to this Session')
      }
      const actorKey = identityKeyOf(input.actor)
      let active = 0
      for (const candidate of pending.values()) {
        if (candidate.shareId === input.shareId && candidate.actorKey === actorKey
          && !isCompletedResult(candidate)) active += 1
      }
      for (const entry of inFlight.values()) {
        if (entry.state.shareId === input.shareId && entry.state.actorKey === actorKey
          && pending.get(entry.key) !== entry.state) active += 1
      }
      if (active >= VIEWER_UPLOAD_LIMIT) return invalid('liveshare/upload-busy', 'too many uploads are in progress')
      const uploadId = randomUUID()
      const key = keyOf(input.shareId, input.actor, uploadId)
      const started = start(input, key)
      if ('ok' in started) return started
      return { ok: true, value: { uploadId } }
    },
    async accept(input) {
      const now = Date.now()
      sweep(now)
      const { chunk, shareId, actor, signal } = input
      signal?.throwIfAborted()
      const key = keyOf(shareId, actor, chunk.uploadId)
      const state = pending.get(key)
      if (state === undefined) return invalid('liveshare/upload-invalid', 'unknown upload')
      if (!input.visibleSessionIds.includes(state.sessionId)) {
        discard(key, state)
        return invalid('liveshare/read-only', 'the viewer cannot upload to this Session')
      }
      if (state.finalRequested) return invalid('liveshare/upload-invalid', 'the upload already completed')
      if (state.busy) return invalid('liveshare/upload-busy', 'another chunk of this upload is in progress')
      if (chunk.offset !== state.received) {
        return invalid('liveshare/upload-offset', 'the chunk does not start at the uploaded byte offset')
      }
      if (state.settled) {
        discard(key, state)
        return state.result
      }
      const bytes = Buffer.from(chunk.data, 'base64')
      if (bytes.toString('base64') !== chunk.data) return invalid('liveshare/upload-invalid', 'the chunk is not base64')
      signal?.throwIfAborted()
      state.busy = true
      const cancel = (): void => { discard(key, state) }
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        state.lastActivity = now
        state.received += bytes.byteLength
        if (bytes.byteLength > 0) {
          state.queue.push(bytes)
          await state.queue.waitForDrain(signal)
        }
        signal?.throwIfAborted()
        if (isSettled(state) || pending.get(key) !== state) {
          if (pending.get(key) === state) discard(key, state)
          return await state.result
        }
        state.lastActivity = Date.now()
        return { ok: true, value: { offset: state.received } }
      } finally {
        signal?.removeEventListener('abort', cancel)
        state.busy = false
      }
    },
    async complete(input) {
      const now = Date.now()
      sweep(now)
      const { shareId, actor, uploadId, signal } = input
      signal?.throwIfAborted()
      const key = keyOf(shareId, actor, uploadId)
      const state = pending.get(key)
      if (state === undefined) return invalid('liveshare/upload-invalid', 'unknown upload')
      if (!input.visibleSessionIds.includes(state.sessionId)) {
        discard(key, state)
        return invalid('liveshare/read-only', 'the viewer cannot upload to this Session')
      }
      if (state.busy) return invalid('liveshare/upload-busy', 'another request for this upload is in progress')
      if (!state.finalRequested) {
        state.finalRequested = true
        state.queue.end()
      }
      state.busy = true
      const cancel = (): void => { discard(key, state) }
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        state.lastActivity = now
        const result = await state.result
        state.lastActivity = Date.now()
        if (pending.get(key) === state) trimCompleted()
        return result
      } finally {
        signal?.removeEventListener('abort', cancel)
        state.busy = false
      }
    },
    abort(shareId, actor, uploadId) {
      const key = keyOf(shareId, actor, uploadId)
      const state = pending.get(key)
      if (state !== undefined) discard(key, state)
    },
    closeShare(shareId) {
      for (const [key, state] of pending) {
        if (state.shareId === shareId) discard(key, state)
      }
    },
    closeViewer(shareId, viewer) {
      const actorKey = identityKeyOf(viewer)
      for (const [key, state] of pending) {
        if (state.shareId === shareId && state.actorKey === actorKey) discard(key, state)
      }
    },
    closeRefused(shareId, isRefused) {
      for (const [key, state] of pending) {
        if (state.shareId === shareId && isRefused(state.actor)) discard(key, state)
      }
    },
    async close() {
      const states = [...pending.entries()]
      for (const [key, state] of states) {
        pending.delete(key)
        state.controller.abort()
      }
      stopSweep()
      await Promise.all([...inFlight.keys()])
    },
  }
}
