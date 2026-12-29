/**
 * Host plugin importing a DeepSeek chat export (chat.deepseek.com
 * `deepseek_data-*.zip`) as stored DSH Sessions in a chosen Workspace. The
 * browser uploads the archive, or the Host obtains it from the signed-in
 * DeepSeek account. The archive is staged in an unnamed file of the staging
 * directory while it is imported.
 * @module @deepseek-ai/dsh-deepseek-chat-import
 */

import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type {} from '@deepseek-ai/dsh-session-data'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-workspace'
import type { EnvironmentStore, Workspace, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { harnessExportSource } from './export-requests.ts'
import { importDeepseekChatExport } from './importer.ts'
import type { DeepseekChatImportWorkspace } from './importer.ts'
import { ACCOUNT_PATH, UPLOAD_PATH } from './protocol.ts'
import { createAccountRoute, createUploadRoute } from './upload.ts'
import type { ImportClaim, UploadRouteHandler } from './upload.ts'
import type { DeepseekChatImportLimits } from './types.ts'

export { ExportEntryError, ExportSourceError } from './archive.ts'
export { ExportConversationError } from './conversation.ts'
export type { AccountExportArchive, AccountExportRequest } from './account-export.ts'
export type { AccountExportAccess, AccountExportSource, ChatHistoryExport, ChatHistoryExportRequestOutcome } from './export-requests.ts'
export type { ExportArchive, ExportEntryErrorCode } from './archive.ts'
export type { ConvertConversationOptions, ConvertedConversation, ExportConversationErrorCode } from './conversation.ts'
export type { DeepseekChatImportDependencies, DeepseekChatImportRequest, DeepseekChatImportWorkspace } from './importer.ts'
export type { StagedArchive } from './staged-archive.ts'
export type { AccountRouteHandler, ImportClaim, UploadRouteHandler } from './upload.ts'
export type {
  DeepseekChatImportFailureReason, DeepseekChatImportLimits, DeepseekChatImportLine, DeepseekChatImportResponse, DeepseekChatImportResult,
  DeepseekChatImportSkip,
} from './types.ts'

/** Deployment limits of the importer. */
export interface Config {
  /** Most Sessions one import writes, choosing the conversations the export index lists as most recently updated. */
  maxSessions: number
  /** Largest export archive, in bytes, one upload or account download may carry. */
  maxUploadBytes: number
  /**
   * Directory an archive is staged in while it is imported; it needs free space for one archive of `maxUploadBytes`.
   * The staged file has no name, and its bytes are freed when the import ends or the Host process exits.
   */
  stagingDirectory: string
  /** Largest declared uncompressed size, in bytes, of one archive entry; larger entries are not decompressed. */
  maxEntryBytes: number
  /** Largest UTF-8 size, in bytes, of an imported title, matching the session-title service's limit of the composition. */
  maxTitleBytes: number
  /** Account import: wait, in milliseconds, between two reads of the server's export task. */
  exportPollIntervalMs: number
  /** Account import: longest wait, in milliseconds, for the server to finish the export; the server-side export continues after it. */
  exportWaitTimeoutMs: number
  /** Account import: deadline, in milliseconds, of each request that asks for an export or reads its task. */
  exportRequestTimeoutMs: number
}

/**
 * Describe a registry Workspace as the importer reads it.
 * @param environments - the registry's environments.
 * @param workspace - the registered Workspace, or undefined for an unknown id.
 * @returns the id, the main directory of the default environment, and the attach operation; undefined for an unknown id.
 */
function importTarget(environments: EnvironmentStore, workspace: Workspace | undefined): DeepseekChatImportWorkspace | undefined {
  if (workspace === undefined) return undefined
  return {
    id: workspace.id,
    path: environments.mainDirectory(workspace.defaultEnvironmentId),
    attachSession: sessionId => workspace.attachSession(sessionId),
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Import routes and Remote limits of the DeepSeek chat export importer. */
    deepseekChatImport: DeepseekChatImportService
  }
  interface Events {
    /**
     * The first imported Session joined its Workspace. Fires once per import even if later work stops.
     * @mode emit
     */
    'deepseek-chat-import/first-session'(): void
  }
}

/** Serves the owner-only upload and account import routes and the limits the browser reads first. */
export default class DeepseekChatImportService extends TypertRemoteService {
  static inject = ['typert', 'connection', 'agents', 'sessionData', 'sessionPersistence', 'workspaceRegistry']
  static Config: Schema<Config> = Schema.object({
    maxSessions: Schema.natural().min(1).default(1000)
      .description('Most Sessions one import writes, choosing the conversations the export index lists as most recently updated.'),
    // The DeepSeek export API writes archives of at most 5 GB, so the default accepts every export it can produce.
    maxUploadBytes: Schema.natural().min(1).default(5 * 1024 * 1024 * 1024)
      .description('Largest export archive, in bytes, one upload or account download may carry.'),
    // The system temporary directory can be memory-backed, so the shipped composition names a directory on disk.
    stagingDirectory: Schema.string().default(join(tmpdir(), 'dsh-deepseek-chat-import'))
      .description('Directory an archive is staged in while it is imported; it needs free space for one archive of maxUploadBytes. '
        + 'The staged file has no name, and its bytes are freed when the import ends or the Host process exits.'),
    maxEntryBytes: Schema.natural().min(1).default(256 * 1024 * 1024)
      .description('Largest declared uncompressed size, in bytes, of one archive entry; larger entries are not decompressed.'),
    maxTitleBytes: Schema.natural().min(1).default(80)
      .description('Largest UTF-8 size, in bytes, of an imported title; keep it equal to the session-title maxTitleBytes.'),
    exportPollIntervalMs: Schema.natural().min(1).default(3000)
      .description('Account import: wait, in milliseconds, between two reads of the server\'s export task.'),
    exportWaitTimeoutMs: Schema.natural().min(1).default(30 * 60 * 1000)
      .description('Account import: longest wait, in milliseconds, for the server to finish the export; '
        + 'the server-side export continues after it.'),
    exportRequestTimeoutMs: Schema.natural().min(1).max(120_000).default(30_000)
      .description('Account import: deadline, in milliseconds, of each request that asks for an export or reads its task.'),
  })

  /** The running import, which owns the single import slot. */
  private active: { readonly controller: AbortController; readonly settled: Promise<void> } | undefined

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'deepseekChatImport', { namespace: 'deepseekChatImport' })
    const handler: UploadRouteHandler = {
      maxUploadBytes: config.maxUploadBytes,
      stagingDirectory: config.stagingDirectory,
      claim: () => this.claim(),
      // The registry lookup validates the wire id; an unknown id answers undefined.
      workspace: id => importTarget(ctx.workspaceRegistry.environments, ctx.workspaceRegistry.get(id as WorkspaceId)),
      import: (archiveFd, workspace, onProgress, signal) => importDeepseekChatExport({
        sessionData: ctx.sessionData,
        agents: ctx.agents,
        attachments: ctx.get('attachments'),
        workspaceRegistered: id => ctx.workspaceRegistry.get(id as WorkspaceId) !== undefined,
        createId: () => randomUUID(),
        warn: (message) => { ctx.logger.warn(message) },
      }, {
        archiveFd,
        workspace,
        limits: { maxSessions: config.maxSessions, maxEntryBytes: config.maxEntryBytes, maxTitleBytes: config.maxTitleBytes },
        onProgress: (done, total) => {
          if (done === 1) {
            try { ctx.emit('deepseek-chat-import/first-session') }
            catch (error) { ctx.logger.warn('deepseek-chat-import: first Session observer failed. Import continues.', error) }
          }
          onProgress(done, total)
        },
      }, signal),
      failed: (error) => { ctx.logger.error('deepseek-chat-import: import failed', error) },
    }
    ctx.effect(
      () => ctx.connection.fetch.register({
        path: UPLOAD_PATH, methods: ['POST'], requestBody: 'streaming', fetch: createUploadRoute(handler),
      }),
      'deepseek-chat-import: upload route',
    )
    ctx.effect(
      () => ctx.connection.fetch.register({
        path: ACCOUNT_PATH, methods: ['POST'], requestBody: 'buffered',
        fetch: createAccountRoute({
          ...handler,
          // The account service is optional and may be replaced, so each request reads the one mounted now.
          account: () => {
            const account = ctx.get('deepseekAccount')
            return account === undefined ? undefined : harnessExportSource(account, config.exportRequestTimeoutMs)
          },
          pollIntervalMs: config.exportPollIntervalMs,
          waitTimeoutMs: config.exportWaitTimeoutMs,
        }),
      }),
      'deepseek-chat-import: account route',
    )
    ctx.effect(() => async () => {
      // Unloading cancels the running import and completes only after it stops writing.
      this.active?.controller.abort()
      await this.active?.settled
    }, 'deepseek-chat-import: running import')
  }

  /**
   * Report what the browser reads before it offers an import. Only the owner
   * may import, so every other principal is refused.
   * @param signal - Client cancellation or Remote withdrawal.
   * @returns the largest accepted archive size, the most Sessions one import writes, and whether the Host can import
   * from the DeepSeek account.
   * @throws {RemoteError} `deepseekChatImport/owner-only` for a caller that is not the owner.
   */
  @Remote
  limits(signal: AbortSignal): DeepseekChatImportLimits {
    signal.throwIfAborted()
    if (principalOf(this.ctx.invocation) !== undefined) {
      throw new RemoteError('deepseekChatImport/owner-only', 'only the owner may import DeepSeek chat exports', {})
    }
    return {
      maxUploadBytes: this.config.maxUploadBytes,
      maxSessions: this.config.maxSessions,
      account: this.ctx.get('deepseekAccount') !== undefined,
    }
  }

  private claim(): ImportClaim | undefined {
    if (this.active !== undefined) return undefined
    const controller = new AbortController()
    const { promise: settled, resolve: settle } = Promise.withResolvers<void>()
    this.active = { controller, settled }
    return {
      signal: controller.signal,
      release: () => {
        this.active = undefined
        settle()
      },
    }
  }
}
