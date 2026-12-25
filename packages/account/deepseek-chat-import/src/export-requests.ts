/**
 * The two chat-history export requests of the Harness API. Each is authenticated through `ctx.deepseekAuth` with
 * the account sign-in, and the requests of one import all belong to the sign-in that authenticated the first.
 */
import { parseAccountApiResponse } from '@deepseek-ai/dsh-deepseek-account/api-response'
import type { DeepSeekAuth, DeepSeekAuthClient, DeepSeekAuthRequest } from '@deepseek-ai/dsh-deepseek-auth'
import { z } from 'zod'
import { ExportSourceError } from './archive.ts'

/** Requests a new export task; its answer is a business code without data. */
const EXPORT_PATH = '/api/v0/chat_history/export'
/** Reads the latest export task. */
const DOWNLOAD_PATH = '/api/v0/chat_history/download'

/**
 * What the server answered to a chat-history export request: `created` started a new export task, `exists` refused
 * because an earlier task is still running or its result is recent, and `no-chat-user` means the account has never
 * used DeepSeek chat.
 */
export type ChatHistoryExportRequestOutcome = 'created' | 'exists' | 'no-chat-user'

/** The account's latest chat-history export task on the server. */
export type ChatHistoryExport =
  /** The account has never used DeepSeek chat. */
  | { readonly status: 'no-chat-user' }
  /** No export was ever requested. */
  | { readonly status: 'none' }
  /** The latest export's result is past its retention. */
  | { readonly status: 'expired' }
  /** The latest export waits for a worker, is being written, or failed. */
  | { readonly status: 'queued' | 'running' | 'failed' }
  | {
    readonly status: 'finished'
    /** Signed link to the export ZIP; fetching it needs no credential. HTTPS, or loopback HTTP beside a loopback HTTP Harness API. */
    readonly downloadUrl: string
    /** When the server finished the export, in Unix milliseconds. */
    readonly exportedAt: number
  }

/**
 * The export requests of one sign-in. Both answer null once that sign-in is removed or replaced, and send no
 * request afterwards.
 */
export interface AccountExportAccess {
  /**
   * Ask the server to start a chat-history export.
   * @param signal - caller cancellation.
   * @returns what the server answered, or null if signed out or the sign-in changed.
   */
  request(signal: AbortSignal): Promise<ChatHistoryExportRequestOutcome | null>
  /**
   * Read the account's latest chat-history export task.
   * @param signal - caller cancellation.
   * @returns the task, or null if signed out or the sign-in changed.
   */
  read(signal: AbortSignal): Promise<ChatHistoryExport | null>
}

/** Where an account import obtains the export requests of the account signed in now. */
export interface AccountExportSource {
  /**
   * Open the export requests of the account signed in now.
   * @param client - identity of the requesting UI, sent with each request.
   * @returns the requests.
   */
  open(client: DeepSeekAuthClient): AccountExportAccess
}

/** Business codes of `GET /api/v0/chat_history/export`. */
const EXPORT_OUTCOMES: ReadonlyMap<number, ChatHistoryExportRequestOutcome> = new Map([
  [0, 'created'], [1, 'no-chat-user'], [2, 'exists'],
])

/** Non-zero business codes of `GET /api/v0/chat_history/download`; zero carries the task. */
const DOWNLOAD_OUTCOMES: ReadonlyMap<number, ChatHistoryExport> = new Map([
  [1, { status: 'no-chat-user' }], [2, { status: 'none' }], [3, { status: 'expired' }],
])

/** The business code and data of one answer. */
interface Answer {
  readonly bizCode: number
  readonly bizData: unknown
}

/** Unfinished task statuses; every field but `status` is null until the task finishes. */
const UNFINISHED = { INIT: 'queued', PENDING: 'running', FAILED: 'failed' } as const

const task = z.discriminatedUnion('status', [
  z.object({ status: z.enum(['INIT', 'PENDING', 'FAILED']) }),
  // exported_at is in Unix seconds.
  z.object({ status: z.literal('FINISHED'), history_download_url: z.url(), exported_at: z.number().int().nonnegative() }),
])

/** Fail one request for an answer outside the API's documented answers; the diagnostic carries no payload. */
function undocumented(detail: string): never {
  throw new ExportSourceError('account-request-failed', `the DeepSeek chat-history API answered ${detail}`)
}

/**
 * Accept a signed download link over HTTPS, or over loopback HTTP beside a loopback HTTP Harness API. The account
 * service accepts such an origin only with its development opt-in, so a production deployment never fetches HTTP.
 */
function fetchable(value: string, loopbackHttp: boolean): boolean {
  const url = new URL(value)
  if (url.username !== '' || url.password !== '') return false
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  return url.protocol === 'https:' || (loopbackHttp && loopback && url.protocol === 'http:')
}

function exportOutcome({ bizCode }: Answer): ChatHistoryExportRequestOutcome {
  return EXPORT_OUTCOMES.get(bizCode) ?? undocumented(`the undocumented business code ${bizCode} to an export request`)
}

function exportTask({ bizCode, bizData }: Answer, loopbackHttp: boolean): ChatHistoryExport {
  if (bizCode !== 0) return DOWNLOAD_OUTCOMES.get(bizCode) ?? undocumented(`the undocumented business code ${bizCode} to a task read`)
  const parsed = task.safeParse(bizData)
  if (!parsed.success) {
    return undocumented(`a malformed export task: ${parsed.error.issues.map(issue => `${issue.path.join('.')} ${issue.code}`).join(', ')}`)
  }
  if (parsed.data.status !== 'FINISHED') return { status: UNFINISHED[parsed.data.status] }
  if (!fetchable(parsed.data.history_download_url, loopbackHttp)) return undocumented('a download link the Host does not fetch')
  return { status: 'finished', downloadUrl: parsed.data.history_download_url, exportedAt: parsed.data.exported_at * 1000 }
}

/** The authorization request of one export endpoint. */
function exportRequest(path: string, client?: DeepSeekAuthClient): DeepSeekAuthRequest {
  return {
    consumer: 'deepseek-chat-import', accepts: ['account'], destination: { deployment: 'harness', path },
    ...client === undefined ? {} : { client },
  }
}

/**
 * Whether the composition can send the export requests: a registered source serves the account sign-in on the
 * Harness API. Reads no credential, so it does not tell whether an account is signed in.
 * @param auth - the authentication service.
 * @returns whether an account import can be offered.
 */
export function accountExportServed(auth: Pick<DeepSeekAuth, 'candidates'>): boolean {
  return auth.candidates(exportRequest(EXPORT_PATH)).length > 0
}

/**
 * The export requests sent to the Harness API with the account sign-in. A request that fails, or whose answer is
 * outside the API's documented answers, rejects; a sign-in the server refuses is invalidated and answers null.
 * @param auth - the authentication service.
 * @param requestTimeoutMs - deadline of each request, in milliseconds.
 * @returns the source an account import opens.
 */
export function harnessExportSource(auth: Pick<DeepSeekAuth, 'authorize'>, requestTimeoutMs: number): AccountExportSource {
  return {
    open: (client) => {
      /** The withdrawal signal of the sign-in that authenticated the first request of this access. */
      let pinned: AbortSignal | undefined
      // Read through a function: the signal aborts during the awaits below, which a narrowed property read would miss.
      const withdrawn = (): boolean => pinned?.aborted === true
      const ask = async <T>(path: string, signal: AbortSignal, read: (answer: Answer, loopbackHttp: boolean) => T): Promise<T | null> => {
        if (withdrawn()) return null
        const authorization = await auth.authorize(exportRequest(path, client), signal)
        if (authorization === undefined) return null
        // A later request authorized after the sign-in changed carries another account's token, so it is not sent.
        pinned ??= authorization.revoked
        if (withdrawn()) return null
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs), ...pinned === undefined ? [] : [pinned]])
        try {
          const response = await fetch(authorization.endpoint, {
            method: 'GET', redirect: 'error', headers: authorization.headers, signal: deadline,
          })
          const answer = await parseAccountApiResponse(response, deadline)
          // An answer that arrives after the sign-in changed belongs to the previous account.
          if (withdrawn()) return null
          if (answer.rejected) {
            await authorization.reject?.()
            return null
          }
          return read(answer, new URL(authorization.endpoint).protocol === 'http:')
        } catch (error) {
          if (withdrawn()) return null
          throw error
        }
      }
      return {
        request: signal => ask(EXPORT_PATH, signal, exportOutcome),
        read: signal => ask(DOWNLOAD_PATH, signal, exportTask),
      }
    },
  }
}
