/** The two ends of a copy's byte stream. The receiving end grants the sending end a fixed window of frames. */

/** Largest payload of one frame before applying the connection's frame limit. */
export const STREAM_CHUNK_BYTES = 64 * 1024
/** Maximum number of data frames sent before the reader returns credit. */
export const STREAM_WINDOW = 32

/**
 * Construct an internal failure of a copy or of the frames that carry it.
 * @param message - the invalid frame or terminal state.
 * @returns an error the registry can normalize to its public failure code.
 */
export function streamFault(message: string): Error {
  return /* plain-error: Internal wire failures receive their public code at the host registry. */ new Error(message)
}

/** A sequential writer waits for both receiver credit and the underlying transport. */
export class StreamSender {
  private readonly write: (bytes: Uint8Array) => Promise<void>
  private readonly chunkBytes: number
  private readonly lifetime = new AbortController()
  private available = STREAM_WINDOW
  private terminal = false
  private waiting: PromiseWithResolvers<undefined> | undefined

  /**
   * @param write - writes a frame; an empty payload ends the stream.
   * @param chunkBytes - largest data payload allowed on this connection.
   */
  constructor(write: (bytes: Uint8Array) => Promise<void>, chunkBytes: number) {
    this.write = write
    this.chunkBytes = chunkBytes
  }

  /** The sender stops on a cancelled, answered or closed request. */
  get signal(): AbortSignal { return this.lifetime.signal }

  /** Whether this writer has begun transmitting its terminal frame. */
  get ended(): boolean { return this.terminal }

  /**
   * Return consumed slots and resume a waiting writer.
   * @param slots - number of frames taken by the receiver.
   */
  grant(slots: number): void {
    if (this.available + slots > STREAM_WINDOW) throw streamFault('Execution host peer returned excess stream credit')
    this.available += slots
    this.waiting?.resolve(undefined)
  }

  /**
   * Send a buffer in order; the caller holds it unchanged until the write settles.
   * @param bytes - the stream's next bytes.
   */
  async send(bytes: Uint8Array): Promise<void> {
    for (let offset = 0; offset < bytes.length; offset += this.chunkBytes) {
      await this.frame(bytes.subarray(offset, offset + this.chunkBytes))
    }
  }

  /** Write the terminal frame after all data has been written. */
  async end(): Promise<void> { await this.frame(new Uint8Array(0)) }

  /**
   * Abort the producer and wake a write waiting for credit.
   * @param reason - why no more frames can be sent.
   */
  stop(reason: Error): void {
    this.lifetime.abort(reason)
    this.waiting?.resolve(undefined)
  }

  private async frame(bytes: Uint8Array): Promise<void> {
    this.signal.throwIfAborted()
    if (this.available === 0) {
      this.waiting = Promise.withResolvers<undefined>()
      await this.waiting.promise
      this.waiting = undefined
    }
    this.signal.throwIfAborted()
    this.available--
    if (bytes.length === 0) this.terminal = true
    await this.write(bytes)
  }
}

/** A bounded queue of unread frames; a reader returns credit after it takes a frame. */
export class StreamInbox {
  private readonly grant: (slots: number) => void
  private readonly queue: Uint8Array[] = []
  private available = STREAM_WINDOW
  private returned = 0
  private stopped: Error | undefined
  private terminal = false
  private waiting: PromiseWithResolvers<undefined> | undefined

  /** @param grant - returns consumed credit to the sender. */
  constructor(grant: (slots: number) => void) { this.grant = grant }

  /** Whether an explicit terminal frame arrived. */
  get ended(): boolean { return this.terminal }

  /**
   * Admit a frame only within the granted window and before the terminal frame.
   * @param bytes - the next owned payload; empty marks end of stream.
   */
  push(bytes: Uint8Array): void {
    if (this.stopped !== undefined) return
    if (this.terminal || this.available === 0) throw streamFault('Execution host peer sent a stream frame after its end or beyond its credit')
    this.available--
    if (bytes.length === 0) this.terminal = true
    else this.queue.push(bytes)
    this.waiting?.resolve(undefined)
  }

  /**
   * Discard unread data and wake a pending reader with a failure.
   * @param reason - the failure a consumer receives instead of any remaining data.
   */
  fail(reason: Error): void {
    if (this.stopped !== undefined) return
    this.stopped = reason
    this.queue.length = 0
    this.waiting?.resolve(undefined)
  }

  /**
   * Read the stream once, in order. The reader may keep each chunk.
   * @returns bytes until an explicit end frame, or throws if the connection or request fails.
   */
  async *bytes(): AsyncGenerator<Uint8Array> {
    for (;;) {
      if (this.stopped !== undefined) throw this.stopped
      const bytes = this.queue.shift()
      if (bytes !== undefined) {
        yield bytes
        if (!this.terminal && ++this.returned === STREAM_WINDOW / 2) {
          this.available += this.returned
          this.grant(this.returned)
          this.returned = 0
        }
      } else {
        if (this.terminal) return
        this.waiting = Promise.withResolvers<undefined>()
        await this.waiting.promise
        this.waiting = undefined
      }
    }
  }
}
