/**
 * Persisted Session data: every event stays in memory; writable data stores
 * them through its persistence write handle when it owns one.
 * @module @deepseek-ai/dsh-session-data-persisted/data
 */

import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { CheckSessionLogResult, SessionId } from '@deepseek-ai/dsh-session'
import { buildForkCreation, ReadonlyArraySessionData } from '@deepseek-ai/dsh-session-data'
import type { SessionData, SessionDataService, SessionForkOptions } from '@deepseek-ai/dsh-session-data'
import type { SessionHandle } from '@deepseek-ai/dsh-session-persistence'

/**
 * Persisted data holding all persisted-data behavior: the bound creating
 * service, an optional persistence write handle with its stored count, and
 * `flush` and `close` serialized in call order (both do nothing without a
 * handle). The inherited `writable` flag alone separates read-only from
 * writable instances: this class is read-only and its `append` throws
 * `HarnessError` with code `SESSION_DATA_READONLY`; the writable
 * {@link PersistedSessionData} only overrides the flag. Capabilities that go
 * through the bound service (fork) attach here.
 * Opened for reading, it is a snapshot taken at open with `persistedEventCount`.
 */
export class ReadonlyPersistedSessionData extends ReadonlyArraySessionData {
  /** Events read from storage, excluding in-memory interrupted-turn closers; only data opened for reading has it. */
  readonly persistedEventCount?: SessionLogOffset
  private readonly handle: SessionHandle | undefined
  private storedCount: number
  private queue: Promise<void> = Promise.resolve()
  private closing: Promise<void> | undefined

  /**
   * @param log - validated log; the data takes ownership of `log.events`.
   * @param service - the `sessionData` service the data binds, resolved by the creating service before any storage access.
   * @param options.handle - owned write handle, released by {@link close}; omitted without a persistence backend or for reading.
   * @param options.storedCount - number of leading events the handle already stores.
   * @param options.persistedEventCount - events read from storage, excluding in-memory interrupted-turn closers; read opens always pass it.
   */
  constructor(
    log: CheckSessionLogResult,
    service: SessionDataService,
    options: {
      readonly handle?: SessionHandle
      readonly storedCount?: number
      readonly persistedEventCount?: SessionLogOffset
    } = {},
  ) {
    super(log, service)
    this.handle = options.handle
    this.storedCount = options.storedCount ?? 0
    if (options.persistedEventCount !== undefined) this.persistedEventCount = options.persistedEventCount
  }

  /**
   * Append to the owned handle only the events it has not stored: the seed,
   * inherited or resume markers, and recovery closers buffered before the
   * Session enters the store. Live events committed after entry are stored by
   * the persistence backend's `session/event` listener through the same
   * handle, so flushing after entry can append that batch a second time.
   * Does nothing without a handle.
   * @returns a promise that settles after the buffered prefix reaches the handle.
   */
  override flush(): Promise<void> {
    const handle = this.handle
    if (handle === undefined) return Promise.resolve()
    return this.serial(async () => {
      const suffix = this.snapshotEvents(SessionLogOffset(this.storedCount))
      if (suffix.length > 0) await handle.append(suffix)
      this.storedCount += suffix.length
    })
  }

  override close(): Promise<void> {
    const handle = this.handle
    if (handle === undefined) return Promise.resolve()
    return this.closing ??= this.serial(() => handle.close())
  }

  /**
   * Create the fork child through the bound `sessionData` service's `create`; the child binds the service
   * that `create` resolves from its context before storing, which is the bound one unless it was replaced meanwhile.
   * @throws `HarnessError` with code `SESSION_DATA_SERVICE_UNAVAILABLE` when that context resolves no `sessionData`
   *   service; nothing is stored then.
   */
  override async fork(childId: SessionId, options: SessionForkOptions): Promise<SessionData> {
    const { header, options: creation } = buildForkCreation(this, childId, options)
    return await this.service.create(header, creation)
  }

  /** Run `operation` after every earlier flush or close settles; a failure does not block later ones. */
  private serial(operation: () => Promise<void>): Promise<void> {
    const run = this.queue.then(operation)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }
}

/** Writable persisted data: {@link ReadonlyPersistedSessionData} with its `writable` flag set. */
export class PersistedSessionData extends ReadonlyPersistedSessionData implements SessionData {
  protected override get writable(): boolean {
    return true
  }
}
