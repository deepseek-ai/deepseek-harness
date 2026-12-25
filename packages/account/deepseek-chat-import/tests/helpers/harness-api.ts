/** A loopback Harness API answering the two chat-history export routes, and the account service that authorizes its requests. */
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import type { AccountBizApiDomain, AccountClientMetadata } from '@deepseek-ai/dsh-deepseek-account/types'

/** One scripted answer; `code` other than zero answers without business data. */
export interface HarnessAnswer {
  status?: number
  code?: number
  bizCode?: number
  bizData?: unknown
  /** Runs after the request arrived and before the answer is written. */
  before?: () => Promise<void>
}

/** One request the Harness API received. */
export interface HarnessRequest {
  method: string | undefined
  url: string | undefined
  token: string | undefined
  locale: string | undefined
}

/** The stand-in account sign-in: one token at a time, withdrawn when it is removed or replaced. */
export interface HarnessAccount {
  /** The account service stand-in; it authorizes requests to `origin`. */
  readonly service: Pick<DeepSeekAccount, 'authorize'>
  /** Every authorization the stand-in was asked for, in order. */
  readonly asked: Array<{ domain: AccountBizApiDomain; path: string; client: AccountClientMetadata }>
  /** Tokens whose rejection the stand-in was told of, in order. */
  readonly rejected: string[]
  /** Store a sign-in, replacing the current one. */
  signIn(token?: string): void
  /** Remove the sign-in. */
  signOut(): void
}

/**
 * An account service authorizing Harness API requests as the real one does: the token header, the language of the
 * requesting UI, a signal that aborts when the sign-in is removed or replaced, and a rejection that removes the
 * sign-in while it still is the rejected one.
 * @param origin - origin of the Harness API.
 * @returns the stand-in and the controls of its sign-in.
 */
export function harnessAccount(origin: string): HarnessAccount {
  let token: string | undefined
  let lifetime = new AbortController()
  const asked: HarnessAccount['asked'] = []
  const rejected: string[] = []
  const replace = (next: string | undefined): void => {
    lifetime.abort()
    lifetime = new AbortController()
    token = next
  }
  return {
    asked, rejected,
    signIn: (next = 'test-account-token') => { replace(next) },
    signOut: () => { replace(undefined) },
    service: {
      authorize: async (domain, path, client) => {
        asked.push({ domain, path, client })
        const current = token
        if (current === undefined) return undefined
        return {
          endpoint: `${origin}${path}`,
          headers: { 'x-dsh-auth-token': current, 'x-client-locale': client.locale },
          revoked: lifetime.signal,
          reject: async () => {
            rejected.push(current)
            if (token === current) replace(undefined)
          },
        }
      },
    },
  }
}

/** The answers of the two export routes: one answer, or a list consumed one per request whose last entry repeats. */
export interface HarnessAnswers {
  export: HarnessAnswer | HarnessAnswer[]
  download: HarnessAnswer | HarnessAnswer[]
}

/**
 * Listen on a loopback port as the Harness API. A path other than the two export routes answers HTTP 404.
 * @returns the origin, the requests received, the answers the spec sets, the account stand-in, and the closer the
 *   spec must run on teardown.
 */
export async function harnessApi(): Promise<{
  origin: string
  requests: HarnessRequest[]
  answers: HarnessAnswers
  account: HarnessAccount
  close: () => Promise<void>
}> {
  const requests: HarnessRequest[] = []
  const answers: HarnessAnswers = { export: {}, download: {} }
  const served = { export: 0, download: 0 }
  const next = (route: 'export' | 'download'): HarnessAnswer => {
    const scripted = answers[route]
    const index = served[route]++
    if (!Array.isArray(scripted)) return scripted
    const answer = scripted[Math.min(index, scripted.length - 1)]
    if (answer === undefined) throw new Error(`the ${route} script is empty`)
    return answer
  }
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const header = (name: string): string | undefined => {
      const value = request.headers[name]
      return typeof value === 'string' ? value : undefined
    }
    requests.push({ method: request.method, url: request.url, token: header('x-dsh-auth-token'), locale: header('x-client-locale') })
    response.setHeader('content-type', 'application/json')
    // The exact path is the assertion: any other path answers 404.
    let answer: HarnessAnswer | undefined
    if (request.url === '/api/v0/chat_history/export') answer = next('export')
    else if (request.url === '/api/v0/chat_history/download') answer = next('download')
    if (answer === undefined) { response.writeHead(404).end('{}'); return }
    await answer.before?.()
    const code = answer.code ?? 0
    response.writeHead(answer.status ?? 200).end(JSON.stringify({
      code, msg: '', data: code === 0 ? { biz_code: answer.bizCode ?? 0, biz_msg: '', biz_data: answer.bizData ?? null } : null,
    }))
  }
  const server = createServer((request, response) => { void handle(request, response).catch(() => { response.writeHead(500).end('{}') }) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('missing listener')
  const origin = `http://127.0.0.1:${address.port}`
  return {
    origin, requests, answers, account: harnessAccount(origin),
    close: () => new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    }),
  }
}

/**
 * The wire form of a finished export task.
 * @param url - signed download link.
 * @param exportedAtSeconds - when the server finished the export, in Unix seconds.
 * @returns the `biz_data` of a task read.
 */
export function finishedWire(url: string, exportedAtSeconds = 1_795_872_306): Record<string, unknown> {
  return { status: 'FINISHED', history_download_url: url, exported_at: exportedAtSeconds, expires_at: exportedAtSeconds + 604_800 }
}

/** The wire form of an unfinished export task. */
export function unfinishedWire(status: 'INIT' | 'PENDING'): Record<string, unknown> {
  return { status, history_download_url: null, exported_at: null, expires_at: null }
}
