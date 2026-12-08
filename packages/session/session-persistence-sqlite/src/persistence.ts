/** SQLite Session persistence and durable takeover of legacy JSONL identities. @module */
import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, open, readFile, readdir, rm } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Config } from './index.ts'
import pLimit, { type LimitFunction } from 'p-limit'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { SessionPersistence, SessionAlreadyExistsError, SessionPersistenceNotFoundError, materializeCreateHeader } from '@deepseek-ai/dsh-session-persistence'
import type { SessionAccess, SessionPersistenceCreateOptions, SessionPersistenceOpenOptions,
  SessionPersistenceStatOptions, SessionPersistenceListOptions, SessionPersistenceSnapshot,
  SessionDeletionReservation, SessionPersistenceCapabilities, SessionPersistenceWriteHeldOptions } from '@deepseek-ai/dsh-session-persistence'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import { publishNewFileWin32, ensureDurableDirectoryWin32 } from './win32.ts'
import { SqliteStore, isAbsent } from './sqlite.ts'
import type { SessionStorageCompaction } from './vacuum.ts'
import { builtinDerivations } from './derivations.ts'
import { SqlFiles } from './sql.ts'
import type { DerivationFailure } from './derive.ts'
import { SessionWriteLease } from './lease.ts'
import { sessionDir } from './paths.ts'
import { LegacySessionMigration } from './migration.ts'
import type { JsonlBackend } from './migration.ts'

const marker = z.object({ id: z.string().transform(SessionId), database: z.string() }).strict()

/** Word one derived-table failure for the log; each kind names what was skipped and what happens next. */
function describeDerivationFailure(failure: DerivationFailure): string {
  switch (failure.kind) {
    case 'row':
      return `Derived table ${failure.derivation} skipped the row of event ${failure.seq}${failure.segment === undefined ? '' : ` in Segment ${failure.segment}`}; `
        + `its later skipped rows are not logged until restart: ${String(failure.error)}`
    case 'event':
      return `Derived tables passed over stored event ${failure.eventNo}, which cannot be decoded; `
        + `later undecodable events are not logged until restart: ${String(failure.error)}`
    case 'rebuild':
      return `Derived tables stopped rebuilding and resume at the next start: ${String(failure.error)}`
    /* v8 ignore next 2 -- closed DerivationFailure union exhaustiveness guard */
    default:
      return assertNever(failure, 'derived-table failure')
  }
}

/** Routes the existing logical Session API; Segment identifiers never cross this service. */
export class SqliteSessionPersistence extends SessionPersistence {
  private readonly directory: string
  private readonly sqlite: SqliteStore
  private readonly migration: LegacySessionMigration
  private readonly rootPath: string
  private readonly jsonl: JsonlBackend
  private readonly listLimit: LimitFunction
  private readonly publishedRoutes = new Set<SessionId>()
  constructor(ctx: Context, owner: Context, config: Config,
    jsonl: JsonlBackend) {
    super(ctx)
    this.rootPath = resolve(config.root)
    this.listLimit = pLimit(config.listConcurrency ?? 3)
    this.directory = join(this.rootPath, '.segments')
    const sql = new SqlFiles()
    this.sqlite = new SqliteStore({
      path: join(this.directory, 'sessions.sqlite'),
      legacyRoot: this.rootPath,
      compression: config.compression ?? 'zstd',
      sql,
      derivations: builtinDerivations(sql),
      publish: id => this.publish(id),
      acquireCreationLease: header => this.acquireCreationLease(header),
      report: (id, error) => { owner.logger.error(`Segment persistence failed for ${id}; durability checkpoint will reject: ${String(error)}`) },
      reportDerivation: (failure) => { owner.logger.warn(describeDerivationFailure(failure)) },
      reportSetAside: (detail, error) => {
        owner.logger.warn(`The Session database upgrade set aside the ${detail}, which holds data that cannot be read; `
          + `reads that reach it are refused: ${String(error)}`)
      },
      reportRecovery: (detail) => { owner.logger.error(detail) },
      coldAfterDays: config.coldAfterDays ?? 30,
      reportArchive: (error) => { owner.logger.warn(`SQLite Session archive maintenance failed: ${String(error)}`) },
      ...config.recovery === undefined ? {} : { recovery: config.recovery },
      reportUpgrade: (from, to) => {
        owner.logger.info(`Upgrading the Session database from schema version ${from} to ${to}; Sessions open when it finishes`)
      },
    })
    this.jsonl = jsonl
    this.migration = new LegacySessionMigration(jsonl, this.sqlite,
      async id => await this.selected(id) !== undefined, id => this.publish(id))
    this.sqlite.install(owner, () => this.migration.close())
  }

  /**
   * Initialize SQLite before a Session is created or opened.
   * @returns resolves once SQLite is ready.
   */
  async start(): Promise<void> {
    await this.sqlite.start()
  }

  /**
   * Claim the existing artifact lock before a new Session first commits.
   * @param header - pending Session metadata.
   * @returns the held artifact lock.
   */
  protected async acquireCreationLease(header: SessionHeader): Promise<SessionWriteLease> {
    const lease = await SessionWriteLease.acquire(sessionDir(this.rootPath, header.cwd, header.id), header.id)
    try {
      if (await this.jsonl.hasStoredJsonl(header.id)) {
        throw new SessionAlreadyExistsError(header.id)
      }
      return lease
    } catch (error: unknown) {
      try { await lease.release() }
      catch (releaseError: unknown) { throw new AggregateError([error, releaseError], 'Session creation and lock release failed') }
      throw error
    }
  }

  private markerPath(id: SessionId): string {
    return join(this.directory, `${createHash('sha256').update(id).digest('hex')}.json`)
  }

  /** Decode one routing record and require it to name `id` in the configured database. */
  private readMarker(text: string, path: string, id: SessionId): void {
    let stored: z.infer<typeof marker>
    try { stored = marker.parse(JSON.parse(text)) }
    catch (error: unknown) {
      throw new HarnessError(`Stored Segment routing record is invalid: ${path}`, 'SESSION_STORAGE_CORRUPT', { cause: error })
    }
    if (stored.id !== id || stored.database !== this.sqlite.path) {
      throw new HarnessError('Recorded Segment storage differs from the configured database; restore the original configuration', 'SESSION_STORAGE_IDENTITY')
    }
  }

  private async selected(id: SessionId, signal?: AbortSignal): Promise<SessionPersistenceSnapshot | undefined> {
    let text: string
    try { text = await readFile(this.markerPath(id), 'utf8') }
    catch (error: unknown) {
      if (!isAbsent(error)) throw error
      await this.sqlite.assertRoutingDatabase()
      return this.sqlite.stat(id, signal)
    }
    this.readMarker(text, this.markerPath(id), id)
    await this.sqlite.assertRoutingDatabase()
    const snapshot = await this.sqlite.stat(id, signal)
    if (snapshot === undefined) {
      if (!await this.sqlite.hasDatabase()) {
        throw new HarnessError('Recorded Segment database is missing; restore it before opening the Session', 'SESSION_STORAGE_MISSING')
      }
      throw new SessionPersistenceNotFoundError(id)
    }
    return snapshot
  }

  /**
   * Atomically publish durable backend selection once per Session in this provider after the database commit.
   * @param id - committed Session identity.
   */
  protected async publish(id: SessionId): Promise<void> {
    if (this.publishedRoutes.has(id)) return
    if (process.platform === 'win32') await ensureDurableDirectoryWin32(this.directory)
    else await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const path = this.markerPath(id)
    try {
      this.readMarker(await readFile(path, 'utf8'), path, id)
      await this.syncDirectory()
      this.publishedRoutes.add(id)
      return
    } catch (error: unknown) { if (!isAbsent(error)) throw error }
    const temporary = join(this.directory, `.route-${randomUUID()}.tmp`)
    const file = await open(temporary, 'wx', 0o600)
    try {
      try { await file.writeFile(JSON.stringify({ id, database: this.sqlite.path }) + '\n'); await file.sync() }
      finally { await file.close() }
      try {
        if (process.platform === 'win32') await publishNewFileWin32(temporary, path)
        else await link(temporary, path)
      } catch (error: unknown) {
        if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') {
          this.readMarker(await readFile(path, 'utf8'), path, id)
        } else throw error
      }
      await this.syncDirectory()
    } finally { await rm(temporary, { force: true }) }
    this.publishedRoutes.add(id)
  }

  private async syncDirectory(): Promise<void> {
    if (process.platform === 'win32') return
    const directory = await open(this.directory, 'r')
    try { await directory.sync() } finally { await directory.close() }
  }

  async create(header: SessionHeader, options?: SessionPersistenceCreateOptions) {
    options?.signal?.throwIfAborted()
    const snapshot = materializeCreateHeader(header)
    await this.start()
    await this.sqlite.assertRoutingDatabase()
    // SQLite rejects an existing row itself; only the retained JSONL identity needs this check.
    if (await this.jsonl.hasStoredJsonl(snapshot.id)) throw new SessionAlreadyExistsError(snapshot.id)
    return this.sqlite.create(snapshot, options)
  }

  async open(id: SessionId, access: SessionAccess, options?: SessionPersistenceOpenOptions) {
    options?.signal?.throwIfAborted()
    await this.start()
    return await this.selected(id) ? this.sqlite.open(id, access, options?.signal) : this.migration.open(id, access, options)
  }

  async stat(id: SessionId, options?: SessionPersistenceStatOptions) {
    options?.signal?.throwIfAborted()
    const snapshot = await this.selected(id, options?.signal)
    options?.signal?.throwIfAborted()
    return snapshot === undefined ? this.jsonl.stat(id, options) : snapshot
  }

  async list(options?: SessionPersistenceListOptions) {
    options?.signal?.throwIfAborted()
    await this.sqlite.assertRoutingDatabase()
    // Routing records publish after their commit, so reading them first guarantees each one's row is in the later scan.
    let names: string[] = []
    try { names = await this.listLimit(async () => {
      options?.signal?.throwIfAborted()
      return readdir(this.directory)
    }) } catch (error: unknown) { if (!isAbsent(error)) throw error }
    const [{ entries: segmented, omitted }, entries] = await Promise.all([
      this.sqlite.scan(options?.signal),
      this.jsonl.list(options),
    ])
    // A row omitted for its header is still stored; only a routing record without a row is lost state.
    const known = new Set([...segmented.map(entry => entry.header.id), ...omitted])
    // Routing records are named by their Session hash, so membership needs no record reads.
    const routed = new Set([...known].map(id => basename(this.markerPath(id))))
    // The scan above may have recovered an unreadable database and moved the records aside with its bytes, so the
    // directory is read again: a record no longer under its own name is not lost state, and a recovered store lists.
    // The directory was readable a moment ago, so a vanished one means no record is left to report. The abort check
    // repeats because recovery may have run since the first read.
    options?.signal?.throwIfAborted()
    try { names = await readdir(this.directory) } catch { names = [] }
    for (const name of names) {
      if (name.endsWith('.json') && !routed.has(name)) {
        throw new HarnessError('Recorded Segment Session is missing; restore its database before listing Sessions', 'SESSION_STORAGE_MISSING')
      }
    }
    options?.signal?.throwIfAborted()
    return [...entries.filter(entry => !known.has(entry.header.id)), ...segmented]
  }

  async flush(): Promise<void> { await this.sqlite.flush() }

  /**
   * Report that this backend cannot delete a Session.
   * @returns `delete: false`.
   */
  capabilities(): SessionPersistenceCapabilities {
    return { delete: false }
  }

  /**
   * Check whether another process holds the Session's write ownership.
   * @param id - the Session to check.
   * @param options - optional cancellation.
   * @returns whether another process holds the ownership; `false` for an absent Session.
   */
  async isWriteHeldElsewhere(id: SessionId, options?: SessionPersistenceWriteHeldOptions): Promise<boolean> {
    options?.signal?.throwIfAborted()
    await this.start()
    const snapshot = await this.stat(id, options)
    options?.signal?.throwIfAborted()
    return snapshot !== undefined && await this.sqlite.isWriteHeldElsewhere(snapshot.header)
  }

  /**
   * Refuse deletion: shared fork Segments make a single Session's rows undeletable here.
   * @param id - the Session the caller asked to reserve.
   * @returns never; always rejects.
   * @throws {HarnessError} with `SESSION_DELETE_UNSUPPORTED`.
   */
  reserveDeletion(id: SessionId): Promise<SessionDeletionReservation> {
    return Promise.reject(new HarnessError(`Session "${id}" cannot be deleted: SQLite Session persistence does not support deletion`, 'SESSION_DELETE_UNSUPPORTED'))
  }

  /**
   * Reclaim unused SQLite pages and truncate the WAL on an isolated worker connection.
   *
   * Explicit temporary design decision: kept internal to the SQLite provider rather than on `SessionPersistence`
   * because no other persistence backend requires `VACUUM`-style compaction.
   * @returns byte measurements before and after the rewrite.
   * @internal
   */
  compactStorage(): Promise<SessionStorageCompaction> { return this.sqlite.compactStorage() }
}
