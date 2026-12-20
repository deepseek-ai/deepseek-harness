/** Durable provider-independent translations through an existing Session writer. */
import type { Context } from '@deepseek-ai/cordis'
import { SessionSeq, type EpochHeader, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-data'
import { appendPluginRecord, pluginRecordOf, Session as StoredSession } from '@deepseek-ai/dsh-session-store'
import { SessionPersistenceNotFoundError, type SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import { deepEqualJson, deepFreeze } from '@deepseek-ai/dsh-util-values'
import type { TranslationIdentity, TranslationRequestRecord } from './types.ts'
import { TranslationError } from './error.ts'

/** One live Session's translation writes; failures preserve safe diagnostics or the caller's abort reason. */
export interface TranslationLog {
  /**
   * Retain one immutable request before dispatch.
   * @param data - common input and optional exact provider-owned request details.
   * @returns the request sequence used by its eventual result, after durability is verified.
   */
  request(data: TranslationRequestRecord): Promise<SessionSeq>
  /**
   * Retain a successful result before returning it to the caller.
   * @param requestSeq - this operation's durable request sequence.
   * @param text - complete validated translated text.
   */
  result(requestSeq: SessionSeq, text: string): Promise<void>
}

function required(options?: ErrorOptions): TranslationError {
  return new TranslationError('TRANSLATION_SESSION_REQUIRED', 'Translation requires an existing durable Session', options)
}

function invalid(options?: ErrorOptions): TranslationError {
  return new TranslationError('TRANSLATION_STORAGE_ERROR', 'Stored translation records are invalid or unavailable', options)
}

function failure(error: unknown, signal: AbortSignal, message?: string): never {
  signal.throwIfAborted()
  if (error instanceof SessionPersistenceNotFoundError) throw required({ cause: error })
  if (error instanceof TranslationError) throw error
  if (message !== undefined) throw new TranslationError('TRANSLATION_STORAGE_ERROR', message, { cause: error })
  throw invalid({ cause: error })
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requestData(value: unknown): TranslationRequestRecord {
  if (!object(value) || !['provider', 'text', 'sourceLanguage', 'targetLanguage', 'recipe'].every(key => typeof value[key] === 'string')
    || (value.metadata !== undefined && !object(value.metadata))) throw invalid()
  return { provider: String(value.provider), text: String(value.text), sourceLanguage: String(value.sourceLanguage),
    targetLanguage: String(value.targetLanguage), recipe: String(value.recipe),
    ...value.metadata === undefined ? {} : { metadata: value.metadata } }
}

function identityKey(identity: TranslationIdentity): string {
  return JSON.stringify([identity.provider, identity.text, identity.sourceLanguage, identity.targetLanguage, identity.recipe])
}

interface TranslationSession {
  readonly id: SessionId
  readonly persistence: SessionPersistence
  readonly session: Session | undefined
  readonly signal: AbortSignal
  readonly current: () => void
}

/** Saved results need no live Session; uncached translations use its existing writer. */
export class TranslationStorage {
  private readonly translations = new Map<string, Promise<void>>()

  /** @param ctx - translator context with optional live Sessions and durable persistence. */
  constructor(private readonly ctx: Context) {
    ctx.effect(() => async () => { await Promise.all(this.translations.values()) })
  }

  /**
   * Pin the persistence provider and any live Session before asynchronous work starts.
   * @param id - durable Session to translate.
   * @param signal - cancellation for discovery, cache lookup and writes.
   * @returns one operation's storage owners and a check for cancellation or replacement.
   */
  capture(id: SessionId, signal: AbortSignal): TranslationSession {
    signal.throwIfAborted()
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) throw required()
    const session = this.ctx.get('sessions')?.get(id)
    const current = (): void => {
      signal.throwIfAborted()
      if (this.ctx.get('sessionPersistence')?.identity !== persistence.identity) throw required()
      if (session !== undefined && this.ctx.get('sessions')?.get(id) !== session) throw required()
    }
    return { id, persistence, session, signal, current }
  }

  /**
   * Read the last recorded route, including in Sessions opened only for historical translation.
   * @param source - Session captured for this translation.
   * @returns the last request configuration, or undefined before the first request.
   */
  async conversationModel(source: TranslationSession): Promise<EpochHeader['config'] | undefined> {
    const { id, persistence, session, signal, current } = source
    try {
      current()
      if (session !== undefined) return session.requestHeader()?.config
      if (await persistence.stat(id, { signal }) === undefined) throw required()
      current()
      const data = this.ctx.get('sessionData')
      if (data === undefined) throw new TranslationError('TRANSLATION_STORAGE_ERROR', 'Reading the conversation model requires the Session data service')
      const stored = await data.open(id, { mode: 'read', signal })
      current()
      const header = StoredSession.readRequestHeader(stored)
      if (header === undefined) throw new TranslationError('TRANSLATION_STORAGE_ERROR', 'The stored conversation model state is unavailable')
      return header?.config
    } catch (error) {
      failure(error, signal, 'Could not read the conversation model from the Session')
    }
  }

  /**
   * Reuse a saved result, or retain a new translation through the live Session writer.
   * @param source - captured Session and cancellation. A cache miss without a live Session rejects with
   * `TRANSLATION_SESSION_INACTIVE` before invoking `operation`.
   * @param identity - provider, exact source, languages, and recipe; identical concurrent attempts share cache admission.
   * @param operation - uncached translation using the pinned live Session.
   * @returns saved or newly translated text, durably retained. Operation rejection returns without
   * waiting for accepted writes; identical retries and storage disposal wait for those writes to settle.
   */
  run(source: TranslationSession, identity: TranslationIdentity,
    operation: (log: TranslationLog) => Promise<string>): Promise<string> {
    const { id, persistence, session, signal, current } = source
    const key = JSON.stringify([id, identityKey(identity)])
    const writes: Promise<void>[] = []
    const task = (this.translations.get(key) ?? Promise.resolve()).then(async () => {
      try {
        current()
        if (await persistence.stat(id, { signal }) === undefined) throw required()
        current()
        const cached = await this.lookup(source, identity)
        current()
        if (cached !== undefined) return cached
        const sessions = this.ctx.get('sessions')
        if (sessions === undefined || session === undefined) {
          throw new TranslationError('TRANSLATION_SESSION_INACTIVE', 'Uncached translation requires an active Session')
        }
        const append = <K extends 'plugin:translator/request' | 'plugin:translator/result'>(type: K,
          data: import('@deepseek-ai/dsh-session/types').PluginRecordMap[K]): Promise<SessionSeq> => {
          const writing = (async () => {
            try {
              current()
              const snapshot = deepFreeze(structuredClone(data))
              const seq = appendPluginRecord(session, type, snapshot)
              await sessions.flush(session)
              current()
              const stored = (await this.read(source, seq, 1))[0]
              current()
              if (stored === undefined || pluginRecordOf(stored)?.type !== type || !deepEqualJson(stored.data, snapshot)) throw invalid()
              return seq
            } catch (error) {
              failure(error, signal)
            }
          })()
          writes.push(writing.then(() => {}, () => {}))
          return writing
        }
        return await operation({
          request: data => append('plugin:translator/request', data),
          async result(requestSeq, text) { await append('plugin:translator/result', { requestSeq, text }) },
        })
      } catch (error) {
        failure(error, signal)
      }
    })
    const settled = task.then(() => {}, () => {})
    const tail = settled.then(async () => {
      await Promise.all(writes)
      if (this.translations.get(key) === tail) this.translations.delete(key)
    })
    this.translations.set(key, tail)
    return task
  }

  private async read(source: TranslationSession, start = 0, count?: number) {
    const { id, persistence, signal, current } = source
    current()
    await using handle = await persistence.open(id, 'read', { signal })
    current()
    const stored = await handle.read(start, count, { signal })
    current()
    return stored.events
  }

  private async lookup(source: TranslationSession, identity: TranslationIdentity): Promise<string | undefined> {
    const requests = new Map<SessionSeq, TranslationRequestRecord>()
    const results = new Map<string, string>()
    for (const event of await this.read(source)) {
      const record = pluginRecordOf(event)
      if (record?.type === 'plugin:translator/request') requests.set(record.seq, requestData(record.data))
      if (record?.type !== 'plugin:translator/result') continue
      const data = record.data
      if (!object(data) || typeof data.requestSeq !== 'number' || !Number.isSafeInteger(data.requestSeq)
        || data.requestSeq < 0 || Object.is(data.requestSeq, -0) || typeof data.text !== 'string') throw invalid()
      const request = requests.get(SessionSeq(data.requestSeq))
      if (request === undefined) throw invalid()
      results.set(identityKey(request), data.text)
    }
    return results.get(identityKey(identity))
  }
}
