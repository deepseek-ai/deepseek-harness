/** Validated chat-history export requests through the Harness API. */
import { z } from 'zod'
import type { ChatHistoryExport, ChatHistoryExportRequestOutcome } from './types.ts'
import { PlatformAuthError, requestChatHistoryDownload, requestChatHistoryExport } from './protocol.ts'

/** Business codes of `GET /api/v0/chat_history/export`. */
const EXPORT_OUTCOMES: ReadonlyMap<number, ChatHistoryExportRequestOutcome> = new Map([
  [0, 'created'], [1, 'no-chat-user'], [2, 'exists'],
])

/** Non-zero business codes of `GET /api/v0/chat_history/download`; zero carries the task. */
const DOWNLOAD_OUTCOMES: ReadonlyMap<number, ChatHistoryExport> = new Map([
  [1, { status: 'no-chat-user' }], [2, { status: 'none' }], [3, { status: 'expired' }],
])

/** Unfinished task statuses; every field but `status` is null until the task finishes. */
const UNFINISHED = { INIT: 'queued', PENDING: 'running', FAILED: 'failed' } as const

const task = z.discriminatedUnion('status', [
  z.object({ status: z.enum(['INIT', 'PENDING', 'FAILED']) }),
  // exported_at is in Unix seconds.
  z.object({ status: z.literal('FINISHED'), history_download_url: z.url(), exported_at: z.number().int().nonnegative() }),
])

/** Report a rejected answer without its payload, then fail as a protocol error. */
function reject(stage: string, detail: Record<string, unknown>): never {
  console.error('[deepseek-account] chat-history answer rejected', { stage, ...detail })
  throw new PlatformAuthError('protocol')
}

/**
 * Accept a signed download link over HTTPS, or over loopback HTTP for the development Mock.
 * @param value - link the server returned.
 * @param allowLoopbackHttp - development-only opt-in.
 * @returns whether the Host may fetch the link.
 */
function fetchable(value: string, allowLoopbackHttp: boolean): boolean {
  const url = new URL(value)
  if (url.username !== '' || url.password !== '') return false
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  return url.protocol === 'https:' || (allowLoopbackHttp && loopback && url.protocol === 'http:')
}

/**
 * Ask the server to start a chat-history export for one captured account credential.
 * @param origin - Harness API origin serving the export.
 * @param token - captured account grant.
 * @param signal - credential lifetime, caller cancellation, and request timeout.
 * @param headers - deployment and client identity headers.
 * @returns what the server answered; HTTP failures and undocumented business codes reject.
 */
export async function requestExport(origin: string, token: string,
  signal: AbortSignal, headers: Record<string, string>): Promise<ChatHistoryExportRequestOutcome> {
  const { bizCode } = await requestChatHistoryExport(origin, token, signal, headers)
  return EXPORT_OUTCOMES.get(bizCode) ?? reject('export', { bizCode })
}

/**
 * Read the latest chat-history export task of one captured account credential.
 * @param origin - Harness API origin serving the export.
 * @param token - captured account grant.
 * @param signal - credential lifetime, caller cancellation, and request timeout.
 * @param headers - deployment and client identity headers.
 * @param allowLoopbackHttp - accept a loopback HTTP download link, for the development Mock.
 * @returns the task; HTTP failures, undocumented business codes, and malformed tasks reject.
 */
export async function readExport(origin: string, token: string, signal: AbortSignal,
  headers: Record<string, string>, allowLoopbackHttp: boolean): Promise<ChatHistoryExport> {
  const { bizCode, bizData } = await requestChatHistoryDownload(origin, token, signal, headers)
  if (bizCode !== 0) return DOWNLOAD_OUTCOMES.get(bizCode) ?? reject('download', { bizCode })
  const parsed = task.safeParse(bizData)
  if (!parsed.success) {
    return reject('task', { issues: parsed.error.issues.map(issue => ({ path: issue.path, code: issue.code })) })
  }
  if (parsed.data.status !== 'FINISHED') return { status: UNFINISHED[parsed.data.status] }
  if (!fetchable(parsed.data.history_download_url, allowLoopbackHttp)) return reject('download-url', {})
  return { status: 'finished', downloadUrl: parsed.data.history_download_url, exportedAt: parsed.data.exported_at * 1000 }
}
