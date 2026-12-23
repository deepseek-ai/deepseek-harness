/**
 * SQLite FTS5 provider of `ctx.sessionSearch`. It keeps a disposable trigram
 * index in its own database file and fills it from one of two sources: Sessions
 * read through `ctx.sessionPersistence` (any persistence provider, including
 * JSONL), or a SQLite Session store attached read-only. Queries match folded
 * substrings, so CJK text, word fragments, numbers, and punctuation all match.
 * @module @deepseek-ai/dsh-session-search-sqlite
 */

import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import SessionSearchService, {
  SESSION_SEARCH_FIELDS,
  SessionSearchError,
  type SessionSearchCapabilities,
  type SessionSearchField,
  type SessionSearchOptions,
  type SessionSearchQuery,
  type SessionSearchStreamFrame,
  type SessionSearchWithinQuery,
  type SessionSearchWithinResult,
} from '@deepseek-ai/dsh-session-search'
import { openSearchDatabase, rebuildDerivedTables, reclaimFreePages, runStatement, transaction, type SearchJournalMode } from './database.ts'
import type { ExtractionConfig } from './extract.ts'
import { defaultIndexPath } from './index-path.ts'
import { compileQuery } from './match.ts'
import {
  compileSessionPredicate,
  resolveSessionSearchQuery,
  resolveWithinSearchQuery,
  type SearchQueryPlanConfig,
} from './query-plan.ts'
import { SessionSearcher, type SearchWeights } from './searcher.ts'
import { AttachedStoreSource } from './source-attached.ts'
import { PersistenceSource } from './source-persistence.ts'
import { readMeta, type IndexProgress, type IndexSource } from './source.ts'
import { SearchSqlFiles } from './sql.ts'
import { TEXT_FOLD_VERSION, TextFolder } from './text.ts'
import { IndexWriter } from './writer.ts'

export type { SearchJournalMode } from './database.ts'
export type { SearchWeights } from './searcher.ts'

/** Where the index reads Sessions from. */
export type SearchSource = 'persistence' | 'sqlite-store'

/** Index location and source, field selection, ranking weights, and result bounds of the search provider. */
export interface Config {
  /**
   * Read Sessions through `ctx.sessionPersistence` (`persistence`) or attach a SQLite
   * Session store (`sqlite-store`). Defaults to `persistence`.
   */
  source?: SearchSource
  /** Path of the SQLite Session store (`<root>/.segments/sessions.sqlite`); required for, and only allowed with, `sqlite-store`. */
  persistencePath?: string
  /**
   * Disposable index file (distinct from `persistencePath`) or `:memory:`.
   * Omission shares a cache by store and extraction settings, or uses memory for an unidentified store.
   */
  indexPath?: string
  /** Journal mode of the index. Defaults to `wal`. */
  journalMode?: SearchJournalMode
  /** Index assistant reasoning so `thinking` can be searched. Defaults to `true`. */
  indexThinking?: boolean
  /** Index tool result text so `tool-result` can be searched. Defaults to `false`. */
  indexToolResults?: boolean
  /** UTF-8 bytes of tool-call arguments kept per call; `0` keeps all. Defaults to 1048576. */
  maxToolCallBytes?: number
  /** UTF-8 bytes of tool-result text kept per result; `0` keeps all. Defaults to 4096. */
  maxToolResultBytes?: number
  /** UTF-8 bytes of each prompt, response, or reasoning text kept; `0` keeps all. Defaults to 1048576. */
  maxMessageBytes?: number
  /**
   * Fields searched when a query omits `fields`; unindexed entries are dropped.
   * Defaults to title, prompt, response, thinking, and tool calls.
   */
  defaultFields?: SessionSearchField[]
  /** Relative ranking weight of each field. */
  weights?: Partial<SearchWeights>
  /** Hits returned when a query omits `limit`. Defaults to 20. */
  defaultLimit?: number
  /** Largest accepted `limit`. Defaults to 100. */
  maxLimit?: number
  /** Excerpt length in Unicode code points. Defaults to 160. */
  snippetChars?: number
  /** Texts one window of a scan for short non-CJK terms verifies. Defaults to 1024. */
  candidateWindow?: number
  /** Newest candidate texts one cross-Session search ranks together. Defaults to 4096. */
  candidateLimit?: number
  /**
   * Candidate texts one cross-Session search verifies at most while no more Sessions than its limit matched;
   * at least `candidateLimit`. Defaults to 65536.
   */
  candidateDepth?: number
  /** Stored events indexed per transaction while catching up with a SQLite store. Defaults to 250. */
  indexBatchEvents?: number
  /** Session headers registered per transaction when catching up with an attached SQLite store. Defaults to 500. */
  sessionHeaderBatch?: number
  /** Minimum milliseconds between fallback full-store reconciliations triggered by queries after startup. Defaults to 86400000. */
  refreshIntervalMs?: number
  /**
   * Shorter minimum milliseconds between stoppable background reconciliations triggered while search is actively used
   * (`0` disables opportunistic active-search scans and keeps `refreshIntervalMs` only). Defaults to 5000.
   */
  activeSearchRefreshMs?: number
  /** Sessions one build slice reads before yielding to queries and the background cooldown. Defaults to 2. */
  buildSessions?: number
  /**
   * Milliseconds a query waits for outstanding indexing before it answers from the
   * part already indexed and reports `complete: false`. Defaults to 250.
   */
  queryWaitMs?: number
  /** Minimum pause in milliseconds between background indexing slices. Defaults to 5. */
  backgroundPauseMs?: number
  /**
   * Rest-to-work multiplier applied to warmup slice duration to reduce average background CPU use
   * (`0` uses `backgroundPauseMs` only). Defaults to 3.
   */
  warmupCooldownMultiplier?: number
  /** Maximum adaptive pause in milliseconds between two warmup slices. Defaults to 2000. */
  maxWarmupPauseMs?: number
  /** Milliseconds after startup before warmup indexing begins. Defaults to 5000. */
  warmupDelayMs?: number
  /** Start indexing in the background after startup instead of waiting for the first query. Defaults to `true`. */
  warmup?: boolean
  /** Searchable live events one Session buffers in memory before falling back to persistence reads. Defaults to 10000. */
  maxLiveBufferEvents?: number
  /** Minimum UTF-8 byte length of stored doc text compressed as Zstandard (`0` stores plain text). Defaults to 2048. */
  compressDocBytes?: number
  /** Milliseconds SQLite waits on a concurrent index lock before failing. Defaults to 5000. */
  busyTimeoutMs?: number
}

interface ResolvedConfig extends SearchQueryPlanConfig {
  readonly source: SearchSource
  readonly persistencePath: string | undefined
  readonly indexPath: string | undefined
  readonly journalMode: SearchJournalMode
  readonly extraction: ExtractionConfig
  readonly weights: SearchWeights
  readonly snippetChars: number
  readonly candidateWindow: number
  readonly candidateLimit: number
  readonly candidateDepth: number
  readonly indexBatchEvents: number
  readonly sessionHeaderBatch: number
  readonly refreshIntervalMs: number
  readonly activeSearchRefreshMs: number
  readonly buildSessions: number
  readonly queryWaitMs: number
  readonly backgroundPauseMs: number
  readonly warmupCooldownMultiplier: number
  readonly maxWarmupPauseMs: number
  readonly warmupDelayMs: number
  readonly warmup: boolean
  readonly maxLiveBufferEvents: number
  readonly compressDocBytes: number
  readonly busyTimeoutMs: number
}

const FieldSchema = z.union(['title', 'prompt', 'response', 'thinking', 'tool-call', 'tool-result'] as const)
const weight = (value: number) => z.number().min(0).default(value)

interface OpenIndex {
  readonly db: DatabaseSync
  readonly searcher: SessionSearcher
  readonly source: IndexSource
  readonly instance: string
  /** Whether this connection still describes the configured source. */
  readonly current: () => boolean
  /** Writes in flight, which a reopen settles before it rebuilds the index file. */
  readonly writes: Set<Promise<unknown>>
  /** Set before a source is replaced: writes stop at a transaction boundary, and readers fail. */
  stopped: boolean
}

/** The index generation a settled build slice describes. */
type Update = IndexProgress & { readonly index?: OpenIndex }

/** Report partial coverage when a query stops waiting for its slice. */
const UNSETTLED: Update = { idle: false, complete: false }

/** SQLite FTS5 trigram provider of `ctx.sessionSearch`. */
export class SqliteSessionSearch extends SessionSearchService {
  static Config: z<Config> = z.object({
    source: z.union(['persistence', 'sqlite-store'] as const).default('persistence'),
    persistencePath: z.string(),
    indexPath: z.string(),
    journalMode: z.union(['wal', 'delete', 'truncate', 'persist'] as const).default('wal'),
    indexThinking: z.boolean().default(true),
    indexToolResults: z.boolean().default(false),
    maxToolCallBytes: z.natural().default(1_048_576),
    maxToolResultBytes: z.natural().default(4096),
    maxMessageBytes: z.natural().default(1_048_576),
    defaultFields: z.array(FieldSchema).default(['title', 'prompt', 'response', 'thinking', 'tool-call']),
    weights: z.object({
      title: weight(4),
      prompt: weight(3),
      response: weight(2),
      thinking: weight(1),
      toolCall: weight(1.5),
      toolResult: weight(0.5),
    }),
    defaultLimit: z.natural().min(1).default(20),
    maxLimit: z.natural().min(1).max(1000).default(100),
    snippetChars: z.natural().min(16).max(4096).default(160),
    candidateWindow: z.natural().min(1).max(1_000_000).default(1024),
    candidateLimit: z.natural().min(1).max(10_000_000).default(4096),
    candidateDepth: z.natural().min(1).max(10_000_000).default(65_536),
    indexBatchEvents: z.natural().min(1).max(1_000_000).default(250),
    sessionHeaderBatch: z.natural().min(1).max(1_000_000).default(500),
    refreshIntervalMs: z.natural().max(604_800_000).default(86_400_000),
    activeSearchRefreshMs: z.natural().max(604_800_000).default(5_000),
    buildSessions: z.natural().min(1).max(10_000).default(2),
    queryWaitMs: z.natural().max(60_000).default(250),
    backgroundPauseMs: z.natural().max(60_000).default(5),
    warmupCooldownMultiplier: z.number().min(0).max(20).default(3),
    maxWarmupPauseMs: z.natural().min(1).max(60_000).default(2_000),
    warmupDelayMs: z.natural().max(300_000).default(5_000),
    warmup: z.boolean().default(true),
    maxLiveBufferEvents: z.natural().min(1).max(1_000_000).default(10_000),
    compressDocBytes: z.natural().max(1_048_576).default(2048),
    busyTimeoutMs: z.natural().max(60_000).default(5_000),
  })

  private readonly resolved: ResolvedConfig
  private readonly sql = new SearchSqlFiles()
  private readonly folder = new TextFolder()
  private binding: { persistence: SessionPersistence; source: PersistenceSource } | undefined
  private index: OpenIndex | undefined
  private opening: Promise<void> | undefined
  private closing: Promise<void> | undefined
  private updating: Promise<Update> | undefined
  private scheduled: ReturnType<typeof setTimeout> | undefined
  /** Indexing and single-Session queries in flight, which closing waits for before it releases the index. */
  private readonly work = new Set<Promise<unknown>>()
  private closed = false

  constructor(ctx: Context, config: Config) {
    // Validate before the base constructor registers `ctx.sessionSearch`.
    super(validated(ctx, config))
    this.resolved = resolveConfig(config)
    if (this.resolved.source === 'persistence') {
      const fiber = ctx.inject(['sessionPersistence'], (child: Context) => {
        const persistence = child.sessionPersistence
        const source = new PersistenceSource(this.resolved.extraction, {
          persistence,
          sql: this.sql,
          refreshIntervalMs: this.resolved.refreshIntervalMs,
          activeSearchRefreshMs: this.resolved.activeSearchRefreshMs,
          buildSessions: this.resolved.buildSessions,
          maxLiveBufferEvents: this.resolved.maxLiveBufferEvents,
          onPending: () => { this.background() },
          logger: ctx.logger,
          now: () => Date.now(),
        })
        this.binding = { persistence, source }
        child.on('session/created', (session) => { if (!this.closed) source.created(session) })
        child.on('session/event', (session, event) => { if (!this.closed) source.observe(session, event) })
        child.on('session/disposed', (session) => { source.disposed(session) })
        child.on('session-persistence/flush', (sessionIds) => { if (!this.closed) source.flushed(sessionIds) })
        // Warmup waits for this binding: the service may start before persistence is mounted.
        if (this.resolved.warmup && !this.closed) this.scheduleBackground('warmup', this.resolved.warmupDelayMs)
        child.effect(() => () => {
          /* v8 ignore next -- a replaced binding's disposer runs after its successor bound */
          if (this.binding?.source === source) this.binding = undefined
        }, 'sessionSearchSqlite.persistence')
      })
      ctx.effect(() => () => fiber.dispose(), 'sessionSearchSqlite.persistenceFiber')
    }
    ctx.effect(() => () => this.close(), 'sessionSearchSqlite.close')
  }

  /** Begin indexing in the background when warmup is configured; failures are logged and retried by the next query. */
  protected [Service.init](): void {
    if (!this.resolved.warmup || !this.sourceReady()) return
    this.scheduleBackground('warmup', this.resolved.warmupDelayMs)
  }

  /**
   * Schedule the next paced background slice when none is already pending.
   */
  private scheduleBackground(origin: 'warmup' | 'query', delayMs: number): void {
    if (this.scheduled !== undefined) return
    const timer = setTimeout(() => {
      this.scheduled = undefined
      this.background(origin)
    }, delayMs)
    timer.unref()
    this.scheduled = timer
  }

  private clearScheduled(): void {
    if (this.scheduled === undefined) return
    clearTimeout(this.scheduled)
    this.scheduled = undefined
  }

  /**
   * Keep indexing one paced slice at a time until the store is covered, resting in proportion
   * to slice duration during warmup. Capture the service once: a caller's Cordis shadow
   * must not be wrapped again on every timer callback.
   */
  private readonly background = (origin: 'warmup' | 'query' = 'query'): void => {
    this.clearScheduled()
    const started = Date.now()
    this.update(false).then((progress) => {
      // An idle source waits for a later query; archived history it cannot read yet does not keep it busy.
      if (progress.idle || this.closed) return
      const elapsed = Math.max(0, Date.now() - started)
      const scaled = origin === 'warmup' ? Math.ceil(elapsed * this.resolved.warmupCooldownMultiplier) : 0
      const pause = Math.min(this.resolved.maxWarmupPauseMs, Math.max(this.resolved.backgroundPauseMs, scaled))
      this.scheduleBackground(origin, pause)
    }, (error: unknown) => {
      // Closing interrupted the work; nothing is wrong with the index.
      if (this.closed) return
      this.ctx.logger.warn(`session search ${origin} indexing failed: ${errorMessage(error)}`)
    })
  }

  override capabilities(): SessionSearchCapabilities {
    return {
      enabled: !this.closed && this.sourceReady(),
      indexedFields: this.resolved.indexedFields,
      maxLimit: this.resolved.maxLimit,
    }
  }

  override async *stream(query: SessionSearchQuery, options?: SessionSearchOptions): AsyncIterable<SessionSearchStreamFrame> {
    const spec = resolveSessionSearchQuery(query, this.resolved)
    const compiled = compileQuery(spec.query, this.folder)
    const predicate = compileSessionPredicate(spec)
    if (compiled === undefined || predicate.impossible) {
      yield { type: 'done', hasMore: false, complete: true }
      return
    }
    const signal = options?.signal
    let progress: Update
    let index: OpenIndex
    // A reopen between indexing and reading invalidates that slice's completeness.
    do {
      progress = await this.ready(signal, !options?.continuation)
      index = await this.acquire()
    } while (progress.index !== undefined && progress.index !== index)
    const batches = index.searcher.sessions(spec, compiled, predicate, options?.preferContentExcerpt)
    for (;;) {
      assertNotAborted(signal)
      // The stream reads the index lazily between frames; closing may have released it since the last one.
      this.assertOpen()
      assertCurrent(index)
      const next = batches.next()
      if (next.done === true) {
        const status = progress.progress ?? { state: progress.idle ? 'settled' : 'indexing' } as const
        yield { type: 'done', hasMore: next.value, complete: progress.complete, ...progress.complete ? {} : { progress: status } }
        return
      }
      yield { type: 'matches', items: next.value }
    }
  }

  override searchSession(query: SessionSearchWithinQuery, options?: SessionSearchOptions): Promise<SessionSearchWithinResult> {
    return this.track(this.within(query, options))
  }

  private async within(query: SessionSearchWithinQuery, options: SessionSearchOptions | undefined): Promise<SessionSearchWithinResult> {
    const spec = resolveWithinSearchQuery(query, this.resolved)
    const signal = options?.signal
    await this.ready(signal)
    return this.using(async (index) => {
      assertCurrent(index)
      // The build indexes newest first, so this Session may not be reached yet; index it now. Cancelling ends the
      // wait, not the indexing, which other queries share and which closing and a reopen wait for.
      const ensuring = this.track(this.writing(index, () => index.source.ensure(spec.sessionId)).catch(indexFailure))
      const complete = await untilAborted(ensuring, signal)
      assertNotAborted(signal)
      this.assertOpen()
      assertCurrent(index)
      const { searcher } = index
      const session = searcher.session(spec.sessionId)
      if (session === undefined) {
        throw new SessionSearchError(`session "${spec.sessionId}" is not stored`, 'SESSION_SEARCH_SESSION_NOT_FOUND')
      }
      const header = {
        sessionId: spec.sessionId,
        ...(session.cwd === null ? {} : { cwd: session.cwd }),
      }
      const compiled = compileQuery(spec.query, this.folder)
      if (compiled === undefined || (!spec.searchTitle && spec.eventFields.length === 0)) {
        return { ...header, items: [], hasMore: false, complete }
      }
      const hits = searcher.withinSession(spec, compiled, session.session_key)
      return { ...header, items: hits.slice(0, spec.limit), hasMore: hits.length > spec.limit, complete }
    })
  }

  /**
   * Stop accepting queries and close the index after in-flight indexing and single-Session queries settle;
   * those that were waiting fail with `SESSION_SEARCH_CLOSED`, as does a stream at its next frame.
   * @returns resolves once every database handle is closed.
   */
  close(): Promise<void> {
    this.closed = true
    this.clearScheduled()
    this.binding?.source.cancelListing()
    this.closing ??= this.shutdown().finally(() => { this.closing = undefined })
    return this.closing
  }

  private async shutdown(): Promise<void> {
    while (this.work.size > 0) await Promise.allSettled([...this.work])
    if (this.opening !== undefined) await Promise.allSettled([this.opening])
    await this.retire()
  }

  private sourceReady(): boolean {
    return this.resolved.source === 'persistence'
      ? this.binding !== undefined
      : existsSync(this.resolved.persistencePath as string)
  }

  /**
   * Index one slice and report what it left outstanding; the background build resumes after it while work remains.
   * Waits at most `queryWaitMs` for the slice so a large first build cannot hold a query.
   * @param signal - optional cancellation.
   * @param discover - allow an opportunistic listing for a new search, not each page or retry.
   * @returns what the update left outstanding, or {@link UNSETTLED} when the wait ended first.
   */
  private async ready(signal: AbortSignal | undefined, discover = true): Promise<Update> {
    this.assertOpen()
    assertNotAborted(signal)
    // The query's slice replaces a pending background slice, so the build resumes from here, also when the query
    // stops waiting or is cancelled; a failure is the query's to report.
    this.clearScheduled()
    const work = this.update(discover).catch(indexFailure)
    work.then((progress) => { if (!progress.idle) this.background() }, () => undefined)
    const timer = new Promise<Update>((resolve) => {
      const handle = setTimeout(() => { resolve(UNSETTLED) }, this.resolved.queryWaitMs)
      handle.unref()
    })
    return untilAborted(Promise.race([work, timer]), signal)
  }

  private update(activeSearch: boolean): Promise<Update> {
    const index = this.index
    if (this.updating !== undefined && index !== undefined && !index.current()) index.stopped = true
    this.updating ??= this.track(this.using(async index => ({
      ...await this.writing(index, async () => {
        const progress = await index.source.update(() => this.closed || index.stopped, activeSearch)
        // Space freed by forgotten Sessions returns to the file system once the update has nothing left to write,
        // one short pass per paced background slice.
        if (progress.idle && !this.closed && !index.stopped && reclaimFreePages(index.db)) {
          this.scheduleBackground('query', this.resolved.backgroundPauseMs)
        }
        return progress
      }), index,
    })).finally(() => { this.updating = undefined }))
    return this.updating
  }

  /** Record work that closing waits for until it settles. */
  private track<T>(operation: Promise<T>): Promise<T> {
    return remember(this.work, operation)
  }

  /**
   * Record writes so a reopen settles them before it rebuilds the file.
   * @param index - the index written.
   * @param work - starts the writes.
   * @returns the writes' result.
   */
  private writing<T>(index: OpenIndex, work: () => Promise<T>): Promise<T> {
    return remember(index.writes, new Promise<T>((resolve) => { resolve(work()) }))
  }

  private async using<T>(work: (index: OpenIndex) => Promise<T>): Promise<T> {
    return work(await this.acquire())
  }

  /** Open the current index once, settling writes against a replaced source before reopening. */
  private async acquire(): Promise<OpenIndex> {
    for (;;) {
      this.assertOpen()
      const index = this.index
      if (index !== undefined && !index.stopped && index.current()) return index
      this.opening ??= this.replace().finally(() => { this.opening = undefined })
      await this.opening
    }
  }

  private async replace(): Promise<void> {
    await this.retire()
    this.index = await this.open()
  }

  /** Retain the stopped connection for retry if another writer prevents releasing its registration. */
  private async retire(): Promise<void> {
    const index = this.index
    if (index === undefined) return
    index.stopped = true
    if (index.source instanceof PersistenceSource) index.source.cancelListing()
    while (index.writes.size > 0) await Promise.allSettled([...index.writes])
    if (index.source instanceof PersistenceSource) await index.source.settled()
    index.source.close()
    runStatement(this.sql.prepare(index.db, 'db/remove-writer'), index.instance)
    index.db.close()
    this.index = undefined
  }

  private async open(): Promise<OpenIndex> {
    const { persistencePath, journalMode, extraction, compressDocBytes, busyTimeoutMs } = this.resolved
    const attached = this.resolved.source === 'sqlite-store'
    const binding = this.binding
    if (!attached && binding === undefined) {
      throw new SessionSearchError('no Session persistence service is mounted', 'SESSION_SEARCH_SOURCE_UNAVAILABLE')
    }
    const file = attached ? fileIdentity(persistencePath as string) : undefined
    const locator = attached ? JSON.stringify([persistencePath, file]) : binding?.persistence.persistenceId
    const optionsKey = JSON.stringify([TEXT_FOLD_VERSION, extraction, compressDocBytes])
    const indexPath = this.resolved.indexPath ?? defaultIndexPath(this.resolved.source, locator, optionsKey)
    const current = attached ? () => fileIdentity(persistencePath as string) === file : () => this.binding === binding
    const db = await openSearchDatabase(indexPath, journalMode, this.sql, attached ? persistencePath : undefined, busyTimeoutMs)
    try {
      if ((attached && file === undefined) || !current()) {
        throw new SessionSearchError('the Session store changed while opening its index; search again', 'SESSION_SEARCH_INDEX_FAILED')
      }
      const writer = new IndexWriter(db, this.sql, this.folder, compressDocBytes)
      const source = binding?.source ?? new AttachedStoreSource(db, this.sql, writer, extraction, {
        batchEvents: this.resolved.indexBatchEvents,
        sessionHeaderBatch: this.resolved.sessionHeaderBatch,
        refreshIntervalMs: this.resolved.refreshIntervalMs,
        activeSearchRefreshMs: this.resolved.activeSearchRefreshMs,
      })
      const instance = binding?.source.instance ?? randomUUID()
      const searcher = new SessionSearcher(db, this.sql, this.resolved, this.folder)
      transaction(db, () => {
        const tag = JSON.stringify([source.tag(), file ?? locator ?? instance])
        const meta = readMeta(db, this.sql)
        if (meta === undefined || meta.sourceTag !== tag || meta.optionsKey !== optionsKey || source.outdated(meta.event)) {
          rebuildDerivedTables(db, this.sql)
          runStatement(this.sql.prepare(db, 'db/write-meta'), tag, optionsKey)
        }
        runStatement(this.sql.prepare(db, 'db/add-writer'), instance, process.pid)
        binding?.source.attach(db, writer)
      })
      return { db, searcher, source, instance, current, writes: new Set(), stopped: false }
    } catch (error: unknown) {
      db.close()
      throw error
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new SessionSearchError('session search is closed', 'SESSION_SEARCH_CLOSED')
  }
}

/**
 * Keep an operation in a set until it settles.
 * @returns the operation.
 */
function remember<T>(pending: Set<Promise<unknown>>, operation: Promise<T>): Promise<T> {
  pending.add(operation)
  const settle = (): void => { pending.delete(operation) }
  operation.then(settle, settle)
  return operation
}

/** Fail a reader of an index that a reopen replaced: the file it reads now holds the rebuilt index. */
function assertCurrent(index: OpenIndex): void {
  if (index.stopped || !index.current()) {
    throw new SessionSearchError('the Session store was replaced during the search; search again', 'SESSION_SEARCH_INDEX_FAILED')
  }
}

/**
 * Report an indexing failure to a query: typed failures pass through, and any other failure, such as a
 * SQLite write error, means the index could not be updated.
 * @param error - the failure.
 */
function indexFailure(error: unknown): never {
  if (error instanceof SessionSearchError) throw error
  throw new SessionSearchError(`session search could not update its index: ${errorMessage(error)}`, 'SESSION_SEARCH_INDEX_FAILED', { cause: error })
}

function abortError(signal: AbortSignal): SessionSearchError {
  return new SessionSearchError('session search was cancelled', 'SESSION_SEARCH_ABORTED', { cause: signal.reason })
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError(signal)
}

/**
 * Wait for work unless `signal` aborts first; aborting rejects the wait with `SESSION_SEARCH_ABORTED` and leaves the work running.
 * @returns the work's result.
 */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work
  assertNotAborted(signal)
  let onAbort: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => { reject(abortError(signal)) }
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([work, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort as () => void)
  }
}

function fileIdentity(path: string): string | undefined {
  try {
    const { dev, ino, birthtimeNs } = statSync(path, { bigint: true })
    return `${dev}:${ino}:${birthtimeNs}`
  } catch (_unreachable) {
    return undefined
  }
}

/** Validate the configuration and pass the context through to the base constructor. */
function validated(ctx: Context, config: Config): Context {
  resolveConfig(config)
  return ctx
}

function resolveConfig(config: Config): ResolvedConfig {
  const parsed = SqliteSessionSearch.Config(config) as Required<Omit<Config, 'persistencePath' | 'indexPath'>> & Config & { weights: SearchWeights }
  const extraction: ExtractionConfig = {
    indexThinking: parsed.indexThinking,
    indexToolResults: parsed.indexToolResults,
    maxToolCallBytes: parsed.maxToolCallBytes,
    maxToolResultBytes: parsed.maxToolResultBytes,
    maxMessageBytes: parsed.maxMessageBytes,
  }
  const indexedFields = SESSION_SEARCH_FIELDS.filter(field =>
    (field !== 'thinking' || extraction.indexThinking) && (field !== 'tool-result' || extraction.indexToolResults))
  const defaultFields = SESSION_SEARCH_FIELDS.filter(field => parsed.defaultFields.includes(field) && indexedFields.includes(field))
  const fail = (message: string): never => {
    throw new SessionSearchError(`session-search-sqlite ${message}`, 'SESSION_SEARCH_INVALID_CONFIG')
  }
  if (defaultFields.length === 0) fail('defaultFields selects no indexed field')
  if (parsed.defaultLimit > parsed.maxLimit) fail('defaultLimit exceeds maxLimit')
  if (parsed.candidateLimit > parsed.candidateDepth) fail('candidateLimit exceeds candidateDepth')
  if (parsed.source === 'sqlite-store' && parsed.persistencePath === undefined) fail('source sqlite-store requires persistencePath')
  if (parsed.source === 'persistence' && parsed.persistencePath !== undefined) fail('persistencePath applies only to source sqlite-store')
  const persistencePath = parsed.persistencePath === undefined ? undefined : resolve(parsed.persistencePath)
  const indexPath = parsed.indexPath === undefined || parsed.indexPath === ':memory:' ? parsed.indexPath : resolve(parsed.indexPath)
  if (persistencePath !== undefined && indexPath === persistencePath) fail('indexPath must differ from persistencePath')
  return {
    source: parsed.source,
    persistencePath,
    indexPath,
    journalMode: parsed.journalMode,
    extraction,
    indexedFields,
    defaultFields,
    weights: parsed.weights,
    defaultLimit: parsed.defaultLimit,
    maxLimit: parsed.maxLimit,
    snippetChars: parsed.snippetChars,
    candidateWindow: parsed.candidateWindow,
    candidateLimit: parsed.candidateLimit,
    candidateDepth: parsed.candidateDepth,
    indexBatchEvents: parsed.indexBatchEvents,
    sessionHeaderBatch: parsed.sessionHeaderBatch,
    refreshIntervalMs: parsed.refreshIntervalMs,
    activeSearchRefreshMs: parsed.activeSearchRefreshMs,
    buildSessions: parsed.buildSessions,
    queryWaitMs: parsed.queryWaitMs,
    backgroundPauseMs: parsed.backgroundPauseMs,
    warmupCooldownMultiplier: parsed.warmupCooldownMultiplier,
    maxWarmupPauseMs: parsed.maxWarmupPauseMs,
    warmupDelayMs: parsed.warmupDelayMs,
    warmup: parsed.warmup,
    maxLiveBufferEvents: parsed.maxLiveBufferEvents,
    compressDocBytes: parsed.compressDocBytes,
    busyTimeoutMs: parsed.busyTimeoutMs,
  }
}

export default SqliteSessionSearch
