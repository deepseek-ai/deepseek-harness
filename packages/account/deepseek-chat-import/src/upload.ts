/**
 * Import routes. The upload route takes one authenticated POST carrying the
 * complete export archive; the account route takes one POST naming a
 * Workspace and obtains the archive from the signed-in DeepSeek account.
 * Either archive is staged in an unnamed file of the staging directory,
 * imported from there, and freed when the import ends. The answer streams
 * `application/x-ndjson` lines and one outcome line.
 */

import { z } from 'zod'
import { downloadAccountExport } from './account-export.ts'
import type { AccountExportSource } from './export-requests.ts'
import { ExportSourceError } from './archive.ts'
import type { DeepseekChatImportWorkspace } from './importer.ts'
import { stageBody } from './staged-archive.ts'
import type { StagedArchive } from './staged-archive.ts'
import type {
  DeepseekChatImportFailureReason, DeepseekChatImportLine, DeepseekChatImportResponse, DeepseekChatImportResult,
} from './types.ts'

/** The single import slot of the owning service. */
export interface ImportClaim {
  /** Aborted when the owning service unloads. */
  readonly signal: AbortSignal
  /** Free the slot; called exactly once when the request settles. */
  release(): void
}

/** What the routes need from the owning service. */
export interface UploadRouteHandler {
  /** Largest accepted archive, in bytes. */
  readonly maxUploadBytes: number
  /** Directory an archive is staged in while it is imported. */
  readonly stagingDirectory: string
  /**
   * Take the service's single import slot.
   * @returns the claim, or undefined while another import holds it.
   */
  claim(): ImportClaim | undefined
  /**
   * Resolve the target Workspace.
   * @param workspaceId - id from the request.
   * @returns the Workspace, or undefined when unknown.
   */
  workspace(workspaceId: string): DeepseekChatImportWorkspace | undefined
  /**
   * Import one staged archive.
   * @param archiveFd - descriptor of the staged archive file, which the route closes after the import settles.
   * @param workspace - resolved target.
   * @param onProgress - Sessions imported so far and the Sessions the import tries to write.
   * @param signal - request lifetime joined with the claim.
   * @returns the import summary.
   */
  import(
    archiveFd: number, workspace: DeepseekChatImportWorkspace, onProgress: (done: number, total: number) => void, signal: AbortSignal,
  ): Promise<DeepseekChatImportResult>
  /**
   * Report an import failure that is neither an archive failure nor a cancellation.
   * @param error - the thrown value; the response then ends without an outcome line.
   */
  failed(error: unknown): void
}

/** What the account route needs beyond the upload route. */
export interface AccountRouteHandler extends UploadRouteHandler {
  /**
   * Read where the export requests go now.
   * @returns the export requests, or undefined when the composition has no DeepSeek authentication service.
   */
  account(): AccountExportSource | undefined
  /** Wait between two reads of the export task, in milliseconds. */
  readonly pollIntervalMs: number
  /** Longest wait for the server to finish the export, in milliseconds. */
  readonly waitTimeoutMs: number
}

/** A successful outcome, as its line carries it. */
type ImportSuccess = Extract<DeepseekChatImportResponse, { ok: true }>

const NDJSON_HEADERS = {
  'content-type': 'application/x-ndjson; charset=utf-8',
  // Compression middleware honors no-transform, so progress lines are not held back.
  'cache-control': 'no-store, no-transform',
  'x-content-type-options': 'nosniff',
}

/** Bytes between two download lines, so a large export does not send one line per network chunk. */
const DOWNLOAD_LINE_BYTES = 1024 * 1024

/** Header-safe printable ASCII; the account source sends these values as request headers. */
const headerText = z.string().max(64).regex(/^[\x20-\x7e]*$/u)

/** Body of one account-route request. */
const accountRequest = z.object({
  workspaceId: z.string().min(1),
  client: z.object({ version: headerText, locale: headerText, timezoneOffsetSeconds: z.number().int() }),
})

/**
 * Serve uploads one at a time through the owning service's import slot.
 * @param handler - service operations behind the route.
 * @returns the Fetch handler registered on the Connection route.
 */
export function createUploadRoute(handler: UploadRouteHandler): (request: Request) => Promise<Response> {
  return async (request) => {
    if (mediaTypeOf(request) !== 'application/octet-stream') {
      return new Response('content type must be application/octet-stream', { status: 415 })
    }
    const workspaceId = new URL(request.url).searchParams.get('workspaceId')
    if (workspaceId === null || workspaceId === '') return new Response('workspaceId is required', { status: 400 })
    const claim = handler.claim()
    if (claim === undefined) {
      await request.body?.cancel()
      return failure('busy', 'another import is running')
    }
    let streaming = false
    try {
      const workspace = handler.workspace(workspaceId)
      if (workspace === undefined) {
        await request.body?.cancel()
        return failure('workspace-not-found', `workspace ${workspaceId} does not exist`)
      }
      const cancel = new AbortController()
      const signal = AbortSignal.any([claim.signal, request.signal, cancel.signal])
      let archive: StagedArchive | undefined
      try {
        archive = await stageBody(handler.stagingDirectory, request, handler.maxUploadBytes, signal)
      } catch (error) {
        if (error instanceof ExportSourceError) return failure(error.reason, error.message)
        throw error
      }
      if (archive === undefined) return failure('too-large', `the archive exceeds ${handler.maxUploadBytes} bytes`)
      streaming = true
      return answer(handler, claim, cancel, signal, send => importStaged(handler, archive, workspace, send, signal))
    } finally {
      if (!streaming) claim.release()
    }
  }
}

/**
 * Serve account imports through the same import slot as uploads. The body is
 * JSON naming the Workspace and the requesting UI; the answer reports the
 * export, the download, and then the import.
 * @param handler - service operations behind the route.
 * @returns the Fetch handler registered on the Connection route.
 */
export function createAccountRoute(handler: AccountRouteHandler): (request: Request) => Promise<Response> {
  return async (request) => {
    if (mediaTypeOf(request) !== 'application/json') return new Response('content type must be application/json', { status: 415 })
    const body = accountRequest.safeParse(await request.json().catch(() => undefined))
    if (!body.success) return new Response('the body must name workspaceId and client', { status: 400 })
    const { workspaceId, client } = body.data
    const claim = handler.claim()
    if (claim === undefined) return failure('busy', 'another import is running')
    let streaming = false
    try {
      const workspace = handler.workspace(workspaceId)
      if (workspace === undefined) return failure('workspace-not-found', `workspace ${workspaceId} does not exist`)
      const account = handler.account()
      if (account === undefined) return failure('signed-out', 'the DeepSeek authentication service is not mounted')
      const cancel = new AbortController()
      const signal = AbortSignal.any([claim.signal, request.signal, cancel.signal])
      streaming = true
      return answer(handler, claim, cancel, signal, async (send) => {
        let reported = 0
        const exported = await downloadAccountExport(account, {
          client,
          pollIntervalMs: handler.pollIntervalMs,
          waitTimeoutMs: handler.waitTimeoutMs,
          maxBytes: handler.maxUploadBytes,
          stagingDirectory: handler.stagingDirectory,
          onState: (state) => { send({ type: 'export', state }) },
          onDownload: (received, total) => {
            if (received - reported < DOWNLOAD_LINE_BYTES && received !== total) return
            reported = received
            send({ type: 'download', received, total })
          },
        }, signal)
        const { value } = await importStaged(handler, exported.archive, workspace, send, signal)
        return exported.reused ? { ok: true, value, reusedExportAt: exported.exportedAt } : { ok: true, value }
      })
    } finally {
      if (!streaming) claim.release()
    }
  }
}

/** Import one staged archive, report its progress as lines, and close the staged file when the import settles. */
async function importStaged(
  handler: Pick<UploadRouteHandler, 'import'>,
  archive: StagedArchive,
  workspace: DeepseekChatImportWorkspace,
  send: (line: DeepseekChatImportLine) => void,
  signal: AbortSignal,
): Promise<{ ok: true; value: DeepseekChatImportResult }> {
  try {
    return { ok: true, value: await handler.import(archive.fd, workspace, (done, total) => { send({ type: 'progress', done, total }) }, signal) }
  } finally {
    await archive.close()
  }
}

function mediaTypeOf(request: Request): string | undefined {
  return request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
}

/**
 * Run one import behind the response body: the lines `run` sends, then one
 * outcome line. Cancelling the body aborts the import; the claim is released
 * when the import settles.
 */
function answer(
  handler: Pick<UploadRouteHandler, 'failed'>,
  claim: ImportClaim,
  cancel: AbortController,
  signal: AbortSignal,
  run: (send: (line: DeepseekChatImportLine) => void) => Promise<ImportSuccess>,
): Response {
  let open = true
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      const send = (line: DeepseekChatImportLine): void => { if (open) controller.enqueue(encodeLine(line)) }
      const end = (): void => {
        if (open) controller.close()
        open = false
      }
      run(send).then(
        (outcome) => {
          send({ type: 'outcome', outcome })
          end()
        },
        (error: unknown) => {
          if (signal.aborted) {
            end()
          } else if (error instanceof ExportSourceError) {
            send(outcomeLine(error.reason, error.message))
            end()
          } else {
            // Not cancelled, so the body is still open.
            handler.failed(error)
            controller.error(error)
            open = false
          }
        },
      ).finally(() => { claim.release() })
    },
    cancel: () => {
      open = false
      cancel.abort()
    },
  })
  return new Response(body, { status: 200, headers: NDJSON_HEADERS })
}

function encodeLine(line: DeepseekChatImportLine): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`${JSON.stringify(line)}\n`)
}

function outcomeLine(reason: DeepseekChatImportFailureReason, message: string): DeepseekChatImportLine {
  return { type: 'outcome', outcome: { ok: false, error: { reason, message } } }
}

function failure(reason: DeepseekChatImportFailureReason, message: string): Response {
  return new Response(encodeLine(outcomeLine(reason, message)), { status: 200, headers: NDJSON_HEADERS })
}
