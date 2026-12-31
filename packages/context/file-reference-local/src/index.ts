/**
 * Implementation of `ctx.fileReferences` over the checkout a Session's tool calls target: the Harness host's own
 * filesystem, or the selected execution host through the optional `ctx.execHosts` service.
 *
 * @module @deepseek-ai/dsh-file-reference-local
 */

import type {} from '@deepseek-ai/dsh-working-directory'
import { Context, type FiberState } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ExecHostRegistry, ExecHostRunner } from '@deepseek-ai/dsh-exec-host'
import FileReferenceService, {
  FILE_REFERENCE_PROMPT,
  type FileReferenceCandidate,
} from '@deepseek-ai/dsh-file-reference'
import {
  DEFAULT_FILE_SEARCH_EXCLUDED_DIRECTORIES,
  DEFAULT_FILE_SEARCH_MAX_ENTRIES,
  DEFAULT_FILE_SEARCH_MAX_RESULTS,
  WorkspaceFileSearch,
  readLocalWorkspace,
  type FileSearchConfig,
  type WorkspaceReader,
} from './search.ts'
import { listWorkspaceEntries, workspaceEntriesSchema, type WorkspaceReadRequest } from './list-workspace-entries.ts'

/** Value mirror of the `FiberState.FAILED` const enum member, which has no runtime object to import. */
const FIBER_FAILED = 3 as FiberState.FAILED

export type { FileSearchConfig } from './search.ts'

/** File-reference discovery configuration. */
export interface Config {
  /** Maximum ranked candidates returned for one query. */
  maxResults?: number
  /** Maximum indexed files and directories per agent workspace. */
  maxEntries?: number
  /** Directory basenames never traversed or offered. */
  excludedDirectories?: string[]
}

/**
 * Owner of the file-reference discovery service. Candidates come from the checkout the Session's tool calls target:
 * its working directory on the Harness host, or the directory of the execution host its last `workspace-root/change`
 * selected.
 */
export class LocalFileReferenceService extends FileReferenceService {
  static inject = ['agents', 'workingDirectory']
  static Config: z<Config> = z.object({
    maxResults: z.number().step(1).min(1).default(DEFAULT_FILE_SEARCH_MAX_RESULTS),
    maxEntries: z.number().step(1).min(1).default(DEFAULT_FILE_SEARCH_MAX_ENTRIES),
    excludedDirectories: z.array(z.string()).default([...DEFAULT_FILE_SEARCH_EXCLUDED_DIRECTORIES]),
  })

  private readonly config: FileSearchConfig
  /** Each agent's index, with the execution host and directory it is rooted at; `host` is undefined for the Harness host. */
  private readonly searches = new Map<Agent, { host: string | undefined; cwd: string; search: WorkspaceFileSearch }>()
  private execHostRead: {
    readonly execHosts: ExecHostRegistry
    readonly run: ExecHostRunner<WorkspaceReadRequest, FileReferenceCandidate[]>
  } | undefined
  /** Reads in flight on either machine; the plugin's disposal waits for them. */
  private readonly reads = new Set<Promise<FileReferenceCandidate[]>>()
  private readonly promptFibers = new Map<Agent, ReturnType<Context['inject']>>()
  private readonly promptDisposals = new Set<Promise<void>>()
  /** Set when the plugin unloads; a lookup that resumes afterwards starts no read. */
  private unloaded = false

  constructor(ctx: Context, config: Config = {}) {
    super(ctx)
    this.config = {
      maxResults: config.maxResults ?? DEFAULT_FILE_SEARCH_MAX_RESULTS,
      maxEntries: config.maxEntries ?? DEFAULT_FILE_SEARCH_MAX_ENTRIES,
      excludedDirectories: config.excludedDirectories ?? DEFAULT_FILE_SEARCH_EXCLUDED_DIRECTORIES,
    }
    validateConfig(this.config)

    const installPrompt = (agent: Agent): ReturnType<Context['inject']> => {
      const existing = this.promptFibers.get(agent)
      if (existing !== undefined) return existing
      const fiber = agent.ctx.inject(['systemPrompt'], (scope) => {
        scope.systemPrompt.section({
          name: 'context:file-reference',
          order: scope.systemPrompt.getSectionOrder('FILE_REFERENCE'),
          text: FILE_REFERENCE_PROMPT,
          retirement: 'The instructions for context:file-reference no longer apply.',
        })
      })
      this.promptFibers.set(agent, fiber)
      return fiber
    }
    const disposePrompt = (agent: Agent): void => {
      const fiber = this.promptFibers.get(agent)
      if (fiber === undefined) return
      this.promptFibers.delete(agent)
      const task = fiber.dispose().catch((error: unknown) => {
        ctx.logger.warn(`file-reference-local: prompt cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
      })
      this.promptDisposals.add(task)
      void task.finally(() => {
        this.promptDisposals.delete(task)
      })
    }
    ctx.inject(['execHosts'], (scope) => {
      this.execHostRead = {
        execHosts: scope.execHosts,
        run: scope.execHosts.define(listWorkspaceEntries, { result: workspaceEntriesSchema }),
      }
      // One registry provides `execHosts` at a time, so its unload clears its own definition.
      scope.effect(() => () => { this.execHostRead = undefined }, 'file-reference-local: execution-host read')
    })
    for (const agent of ctx.agents.list()) installPrompt(agent)
    // An Agent without `systemPrompt` leaves its prompt pending; only a failed installation is reported.
    ctx.on('agent/created', async ({ agent }) => {
      const settled = await installPrompt(agent).settle()
      if (settled.state === FIBER_FAILED) throw settled.reason
    })
    ctx.on('agent/disposed', ({ agent }) => {
      this.searches.get(agent)?.search.dispose()
      this.searches.delete(agent)
      disposePrompt(agent)
    })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'tool/result') return
      const agent = ctx.agents.get(session.id)
      if (agent !== undefined) this.searches.get(agent)?.search.invalidate()
    })
    ctx.effect(() => async () => {
      this.unloaded = true
      for (const { search } of this.searches.values()) search.dispose()
      this.searches.clear()
      const promptFibers = [...this.promptFibers.values()]
      this.promptFibers.clear()
      // The disposed searches aborted their reads; each has stopped on its machine once it settles.
      const reads = Promise.allSettled(this.reads)
      try {
        await Promise.all([...promptFibers.map(fiber => fiber.dispose()), ...this.promptDisposals])
      } finally {
        await reads
      }
    }, 'file-reference-local: search cache')
  }

  /**
   * List candidates of the checkout the agent's tool calls target.
   * @param agent - target agent, whose Session names the checkout.
   * @param query - path text following `@` or `@"`.
   * @param signal - caller cancellation.
   * @returns deterministic path-only candidates, relative to the checkout's directory unless the query is absolute;
   *   none once the plugin has unloaded.
   * @throws the failure of `ctx.workingDirectory.ensure` when no execution host is selected, such as
   *   `WorkingDirectoryError` `WORKING_DIRECTORY_UNAVAILABLE`.
   * @throws HarnessError `FILE_REFERENCE_HOST_UNAVAILABLE` when no execution-host registry is loaded, or the
   *   registry's own `HarnessError` when the host cannot run the read. Both arise only from a read of the selected
   *   execution host, which a directory query and the first bare query of a checkout need; a bare query of an indexed
   *   checkout answers from its index.
   * @throws the caller's abort reason; a bare query that waits for the first index wraps a reason that is not an
   *   `Error`.
   * @throws `Error` `file search index disposed` when a read the lookup waits for is cancelled: a later lookup found
   *   the agent's directory or execution host changed, the agent was disposed, or the plugin unloaded.
   */
  override async list(
    agent: Agent,
    query: string,
    signal: AbortSignal,
  ): Promise<FileReferenceCandidate[]> {
    let host = this.ctx.workingDirectory.host(agent.session)
    if (host === undefined) {
      await this.ctx.workingDirectory.ensure(agent, signal)
      // The plugin can unload while the directory resolves; check before touching ctx or starting a read.
      if (this.unloaded) return []
      // Re-read the selected execution host and directory after awaiting: a concurrent workspace-root/change
      // may have moved the Session while local directory verification was pending.
      host = this.ctx.workingDirectory.host(agent.session)
    }
    signal.throwIfAborted()
    const cwd = host === undefined ? this.ctx.workingDirectory.get(agent.session) : host.cwd
    let cached = this.searches.get(agent)
    if (cached?.cwd !== cwd || cached.host !== host?.id) {
      cached?.search.dispose()
      let read: WorkspaceReader = readLocalWorkspace
      if (host !== undefined) {
        const hostId = host.id
        // Reads a tree of one execution host through the registry loaded when each read starts. A cancelled read
        // settles once the execution host reports its run stopped or its connection ends: with the entries of a run
        // that finished first, otherwise with the abort reason.
        read = async (request, readSignal) => {
          const defined = this.execHostRead
          if (defined === undefined) {
            throw new HarnessError(
              `file references of execution host ${JSON.stringify(hostId)} are unavailable: no execution host registry is loaded`,
              'FILE_REFERENCE_HOST_UNAVAILABLE',
            )
          }
          try {
            return await defined.run(defined.execHosts.handle(hostId), request, { signal: readSignal, awaitStop: true })
          } catch (error) {
            readSignal.throwIfAborted()
            throw error
          }
        }
      }
      cached = { host: host?.id, cwd, search: new WorkspaceFileSearch(cwd, this.config, this.tracked(read)) }
      this.searches.set(agent, cached)
    }
    return cached.search.list(query, signal)
  }

  /** Record each read of a reader in {@link reads} until it settles. */
  private tracked(read: WorkspaceReader): WorkspaceReader {
    return (request, signal) => {
      const reading = read(request, signal)
      this.reads.add(reading)
      const settled = (): void => { this.reads.delete(reading) }
      reading.then(settled, settled)
      return reading
    }
  }
}

function validateConfig(config: FileSearchConfig): void {
  if (!Number.isSafeInteger(config.maxResults) || config.maxResults <= 0) {
    throw new Error('file-reference-local: maxResults must be a positive safe integer')
  }
  if (!Number.isSafeInteger(config.maxEntries) || config.maxEntries <= 0) {
    throw new Error('file-reference-local: maxEntries must be a positive safe integer')
  }
  if (config.excludedDirectories.some(name => name.length === 0 || name.includes('/') || name.includes('\\'))) {
    throw new Error('file-reference-local: excludedDirectories entries must be non-empty directory basenames')
  }
}

export default LocalFileReferenceService
