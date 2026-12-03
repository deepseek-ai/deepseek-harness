/**
 * Account source of an import: ask the DeepSeek account service to export the
 * signed-in account's chat history, follow the export task until the server
 * finishes it, and download the ZIP into an unnamed file of the staging
 * directory.
 */

import { setTimeout as delay } from 'node:timers/promises'
import type { AccountClientMetadata, ChatHistoryExport, ChatHistoryExportRequestOutcome } from '@deepseek-ai/dsh-deepseek-account/types'
import { ExportSourceError } from './archive.ts'
import { stageBody } from './staged-archive.ts'
import type { StagedArchive } from './staged-archive.ts'

/** The account-service operations an account import calls; the `deepseekAccount` service satisfies it. */
export interface AccountExportSource {
  /**
   * Ask the server to start an export.
   * @param client - identity of the requesting UI.
   * @param signal - cancellation of the import.
   * @returns what the server answered, or null without a sign-in.
   */
  requestChatHistoryExport(client: AccountClientMetadata, signal: AbortSignal): Promise<ChatHistoryExportRequestOutcome | null>
  /**
   * Read the latest export task.
   * @param client - identity of the requesting UI.
   * @param signal - cancellation of the import.
   * @returns the task, or null without a sign-in.
   */
  getChatHistoryExport(client: AccountClientMetadata, signal: AbortSignal): Promise<ChatHistoryExport | null>
}

/** One account export to obtain. */
export interface AccountExportRequest {
  /** Identity of the requesting UI, which the account service sends with each request. */
  readonly client: AccountClientMetadata
  /** Wait between two reads of the export task, in milliseconds. */
  readonly pollIntervalMs: number
  /** Longest wait for the server to finish the export, in milliseconds. */
  readonly waitTimeoutMs: number
  /** Largest accepted export, in bytes. */
  readonly maxBytes: number
  /** Directory the download is staged in. */
  readonly stagingDirectory: string
  /** Reports that the export was requested, then each wait for the server. */
  readonly onState: (state: 'requesting' | 'waiting') => void
  /** Reports the bytes downloaded so far and the declared size, or null when the download declared none. */
  readonly onDownload: (received: number, total: number | null) => void
}

/** A downloaded account export. */
export interface AccountExportArchive {
  /** The staged ZIP file, which the caller closes. */
  readonly archive: StagedArchive
  /** When the server finished the export, in Unix milliseconds. */
  readonly exportedAt: number
  /** Whether the server refused a new export, so this is the one it already had. */
  readonly reused: boolean
}

/** What one read of an unfinished export task means for the wait. */
function next(task: Exclude<ChatHistoryExport, { status: 'finished' }>): 'wait' | 'request-again' | 'no-chat-user' {
  switch (task.status) {
    case 'queued':
    case 'running': return 'wait'
    // The server accepts a new request after a failure; a result it no longer has is requested again as well.
    case 'failed':
    case 'none':
    case 'expired': return 'request-again'
    case 'no-chat-user': return 'no-chat-user'
  }
}

/**
 * Obtain the signed-in account's chat-history export. Each call first asks
 * the server for a new export; a server that refuses because it has a recent
 * one answers with that one, which is downloaded instead. A failed export is
 * requested once more.
 * @param account - account-service operations.
 * @param request - limits and progress callbacks.
 * @param signal - cancels the wait and the download; the server-side export continues.
 * @returns the staged ZIP file and when the server finished the export.
 * @throws {ExportSourceError} `signed-out`, `no-chat-account`, `account-request-failed`, `export-failed`,
 *   `export-timeout`, `download-failed`, `staging-failed`, or `too-large`.
 */
export async function downloadAccountExport(
  account: AccountExportSource, request: AccountExportRequest, signal: AbortSignal,
): Promise<AccountExportArchive> {
  const ask = async <T>(call: () => Promise<T | null>): Promise<T> => {
    let answer: T | null
    try {
      answer = await call()
    } catch (error) {
      signal.throwIfAborted()
      throw new ExportSourceError('account-request-failed', 'a request to the DeepSeek account API failed', { cause: error })
    }
    if (answer === null) throw new ExportSourceError('signed-out', 'no DeepSeek account is signed in')
    return answer
  }
  const deadline = performance.now() + request.waitTimeoutMs
  request.onState('requesting')
  let requested = await ask(() => account.requestChatHistoryExport(request.client, signal))
  let requestedAgain = false
  for (;;) {
    if (requested === 'no-chat-user') throw new ExportSourceError('no-chat-account', 'the account has no DeepSeek chat history')
    const task = await ask(() => account.getChatHistoryExport(request.client, signal))
    if (task.status === 'finished') {
      return { archive: await download(task.downloadUrl, request, signal), exportedAt: task.exportedAt, reused: requested === 'exists' }
    }
    const step = next(task)
    if (step === 'no-chat-user') throw new ExportSourceError('no-chat-account', 'the account has no DeepSeek chat history')
    if (step === 'request-again') {
      if (requestedAgain) throw new ExportSourceError('export-failed', `the server did not write the export: its task is ${task.status}`)
      requestedAgain = true
      requested = await ask(() => account.requestChatHistoryExport(request.client, signal))
      continue
    }
    request.onState('waiting')
    if (performance.now() + request.pollIntervalMs > deadline) {
      throw new ExportSourceError('export-timeout', `the server did not finish the export within ${request.waitTimeoutMs} ms`)
    }
    await delay(request.pollIntervalMs, undefined, { signal })
  }
}

/** Fetch the signed link into the staging directory, bounded by the request's byte limit. */
async function download(url: string, request: AccountExportRequest, signal: AbortSignal): Promise<StagedArchive> {
  let archive: StagedArchive | undefined
  try {
    // The link is signed, so the request carries neither the account token nor any account header.
    const response = await fetch(url, { signal })
    if (!response.ok) {
      await response.body?.cancel()
      throw new ExportSourceError('download-failed', `the export download answered HTTP ${response.status}`)
    }
    archive = await stageBody(request.stagingDirectory, response, request.maxBytes, signal, request.onDownload)
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ExportSourceError) throw error
    throw new ExportSourceError('download-failed', 'the export download was interrupted', { cause: error })
  }
  if (archive === undefined) throw new ExportSourceError('too-large', `the export exceeds ${request.maxBytes} bytes`)
  return archive
}
