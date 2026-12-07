/** Stand-ins for the account service and the file host of an account import. */
import { createServer } from 'node:http'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import type { AccountClientMetadata, ChatHistoryExport, ChatHistoryExportRequestOutcome } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountExportSource } from '../../src/account-export.ts'

/** Identity of the requesting UI used by the account import specs. */
export const CLIENT: AccountClientMetadata = { version: '1.2.3', locale: 'zh-CN', timezoneOffsetSeconds: 28_800 }

/** One scripted answer: a value, a thrown error, or a function deciding at call time. */
type Scripted<T> = T | null | Error | ((signal: AbortSignal) => Promise<T | null>)

/**
 * An account service that answers from two scripts, one per operation. Each
 * call takes the next entry; the last entry repeats.
 * @param script - answers to export requests and to task reads.
 * @returns the stand-in, the client identity of the access each call went through, in order, and how many accesses
 * were opened.
 */
export function scriptedAccount(script: {
  requests: Array<Scripted<ChatHistoryExportRequestOutcome>>
  tasks?: Array<Scripted<ChatHistoryExport>>
}): { source: AccountExportSource; calls: Array<['request' | 'task', AccountClientMetadata]>; opened: () => number } {
  const calls: Array<['request' | 'task', AccountClientMetadata]> = []
  const take = async <T>(entries: Array<Scripted<T>>, index: number, signal: AbortSignal): Promise<T | null> => {
    const entry = entries[Math.min(index, entries.length - 1)]
    if (entry === undefined) throw new Error('the script has no answer for this call')
    if (entry instanceof Error) throw entry
    if (typeof entry === 'function') return (entry as (signal: AbortSignal) => Promise<T | null>)(signal)
    return entry
  }
  let requests = 0
  let tasks = 0
  let opened = 0
  return {
    calls,
    opened: () => opened,
    source: {
      openChatHistoryExport: (client) => {
        opened += 1
        return {
          request: (signal) => {
            calls.push(['request', client])
            return take(script.requests, requests++, signal)
          },
          read: (signal) => {
            calls.push(['task', client])
            return take(script.tasks ?? [], tasks++, signal)
          },
        }
      },
    },
  }
}

/** A finished export task behind `url`. */
export function finishedTask(url: string, exportedAt = 1_795_872_306_000): ChatHistoryExport {
  return { status: 'finished', downloadUrl: url, exportedAt }
}

/**
 * A loopback HTTP server standing in for the object storage behind a signed
 * export link.
 * @param respond - writes one response.
 * @returns the link, the headers of each request, and the closer the spec must run on teardown.
 */
export async function fileHost(respond: (response: ServerResponse, request: IncomingMessage) => void): Promise<{
  url: string
  requests: IncomingHttpHeaders[]
  close: () => Promise<void>
}> {
  const requests: IncomingHttpHeaders[] = []
  const server = createServer((request, response) => {
    requests.push(request.headers)
    respond(response, request)
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('missing listener')
  return {
    url: `http://127.0.0.1:${address.port}/export.zip?Signature=signed`,
    requests,
    close: () => new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    }),
  }
}
