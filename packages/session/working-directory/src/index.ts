/**
 * Session working directories, durable changes, and change notices.
 * @module @deepseek-ai/dsh-working-directory
 */

import { isAbsolute } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-fs'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { WorkingDirectoryError } from './error.ts'
import type { WorkingDirectoryHost } from './types.ts'

export type * from './types.ts'
export { WorkingDirectoryError, type WorkingDirectoryErrorCode } from './error.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Coordinate directory validation and publication with a resource operation
     * on the directory, such as a checkout being removed, and let a listener
     * refuse the execution host an access would select. A listener that must
     * wait awaits that operation, then calls `next()`; every other listener
     * calls `next()` at once. A rejection fails this access and leaves the
     * recorded directory and the selected execution host unchanged; it is not
     * a fallback.
     * @param request - owner, requested path (null validates the current directory), the access's cancellation, and
     *   the execution host the access would select.
     * @param next - perform validation and commit.
     * @mode waterfall
     */
    'working-directory/access'(
      request: {
        agent: Agent
        path: string | null
        signal: AbortSignal
        /**
         * Execution host the access would select for the Session's following tool calls: `null` for the local
         * machine, and absent when the access names none.
         */
        host?: WorkingDirectoryHost | null
      },
      next: () => Promise<string>,
    ): Promise<string>
  }
  interface Context {
    workingDirectory: WorkingDirectoryService
  }
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    /**
     * A committed change of the directory the Session's tool calls use, which on an execution host is the host's own
     * directory; a change that leaves them there queues none.
     * @persistenceAttribution
     */
    'working-directory': { kind: 'working-directory' }
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Directory change recorded by releases whose model could move the directory. Readers ignore it: a
     * Session that holds one resumes in its original project, or in the directory of its last
     * `workspace-root/change`.
     * @deprecated No writer records this event. `WorkingDirectoryService.set` records
     * `workspace-root/change`.
     */
    'working-directory/change': {
      /** Absolute directory the Session worked in after the change. */
      cwd: string
    }
    /**
     * Host move of the Session's directory, a selection of the execution host its Agent's following
     * calls target, or both; the immutable Session header retains the original project. An event
     * without `host` selects the local host, so a Host move that names no host returns tool calls to it.
     */
    'workspace-root/change': {
      /** Absolute local directory the Session works in from this event on. */
      cwd: string
      /**
       * Non-local execution host that the Agent's following tool calls target, and the absolute directory
       * on it that their relative paths resolve against. Directory readers ignore it.
       */
      host?: {
        /** Execution host handle. */
        id: string
        /** Absolute directory on the host. */
        cwd: string
      }
    }
  }
}

/** Deployment default for Sessions without an original project directory. */
export interface Config {
  /** Absolute execution-world fallback directory; omitted values use the launch directory. */
  defaultDirectory?: string
}

/**
 * One owner for each Session's directory and its model-visible changes.
 *
 * A Session works in one directory. Relative paths resolve from it, and it is the workspace root that
 * the write boundary, file views, and discovery follow. Only Host operations move it, through {@link set}
 * or the recovery of {@link ensure}. The `working-directory/change` events of a log written while the
 * model could move the directory do not move it. The service also records the execution host a Session's
 * tool calls run on, which {@link set} and {@link setHost} select.
 */
export class WorkingDirectoryService extends Service {
  static inject = ['fs', 'sessionProjections']

  static Config: z<Config> = z.object({
    defaultDirectory: z.string(),
  })

  /** Absolute deployment fallback for Sessions with no recorded original directory. */
  readonly defaultDirectory: string
  private readonly pending = new WeakMap<Session, Promise<void>>()
  private readonly operations = new Set<Promise<unknown>>()
  private readonly lifecycle = new AbortController()

  private workingDirectoryProjectionHandle!: ProjectionHandle<string | null>
  private hostProjectionHandle!: ProjectionHandle<{ readonly id: string; readonly cwd: string } | null>

  constructor(ctx: Context, config: Config) {
    super(ctx, 'workingDirectory')
    const directory = config.defaultDirectory ?? process.cwd()
    if (!isAbsolute(directory)) throw new Error('working-directory: defaultDirectory must be absolute')
    this.defaultDirectory = directory
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    const directorySchema = zod.string().min(1).refine(isAbsolute).nullable()
    this.workingDirectoryProjectionHandle = await ctx.sessionProjections.register({
      key: 'workingDirectory',
      stateVersion: 3,
      stateSchema: directorySchema,
      init: header => header.cwd ?? null,
      apply: (state, event) => event.type === 'workspace-root/change' ? event.data.cwd : state,
      wire: { viewSchema: directorySchema, view: state => state },
    })
    const hostSchema = zod.object({ id: zod.string().min(1), cwd: zod.string() }).nullable()
    this.hostProjectionHandle = await ctx.sessionProjections.register({
      key: 'workingDirectoryHost',
      stateVersion: 1,
      stateSchema: hostSchema,
      init: () => null,
      apply: (state, event) => {
        if (event.type !== 'workspace-root/change') return state
        const { host } = event.data
        if (host === undefined) return null
        return state?.id === host.id && state.cwd === host.cwd ? state : { id: host.id, cwd: host.cwd }
      },
      // `apply` keeps the state's reference while the selection is unchanged, so the view publishes only real changes.
      wire: { viewSchema: hostSchema, view: state => state, summary: false },
    })
    ctx.effect(() => async () => {
      this.lifecycle.abort(new WorkingDirectoryError('working-directory service disposed', 'WORKING_DIRECTORY_UNAVAILABLE'))
      await Promise.allSettled(this.operations)
    })
  }

  /**
   * Read the committed directory without filesystem I/O: where relative paths resolve, and the workspace
   * root of everything that follows the Session's checkout.
   * @param session - Session whose directory is requested.
   * @returns the directory of the last Host move, the original project before any, or the deployment
   * default when none is recorded.
   */
  get(session: Session): string {
    return this.workingDirectoryProjectionHandle.stateOf(session) ?? this.defaultDirectory
  }

  /**
   * Read the execution host the Session's last `workspace-root/change` selected, without I/O. Project
   * discovery that follows the Agent's tool calls reads its files there instead of in {@link get}.
   * @param session - Session whose selection is requested.
   * @returns the execution host handle and its absolute directory, or undefined while the local host is
   *   selected.
   */
  host(session: Session): { readonly id: string; readonly cwd: string } | undefined {
    return this.hostProjectionHandle.stateOf(session) ?? undefined
  }

  /**
   * Validate the current directory and restore the original project when it disappeared.
   * @param agent - live or unpublished Agent owning the Session.
   * @param signal - cancellation for filesystem inspection.
   * @returns the existing directory; a recovery is committed before fulfillment in one event, which keeps the
   *   execution host the Session selected. A recovery on an execution host queues no notice, because the notice
   *   would report local directories the Session's tool calls do not use. A notice failure is warned without
   *   reverting the committed state.
   * @throws {@link WorkingDirectoryError} `WORKING_DIRECTORY_UNAVAILABLE` when the original project is also
   *   unavailable or the service is disposed, or the rejection of a `working-directory/access` listener.
   */
  ensure(agent: Agent, signal?: AbortSignal): Promise<string> {
    return this.serialize(agent, signal, control => this.ctx.waterfall('working-directory/access', { agent, path: null, signal: control }, async () => {
      const current = this.get(agent.session)
      const target = await this.ctx.fs.resolve(current, { signal: control })
      const info = await this.ctx.fs.stat(target, control)
      control.throwIfAborted()
      agent.ctx.fiber.assertActive()
      if (info?.type === 'directory') {
        if (this.workingDirectoryProjectionHandle.stateOf(agent.session) === null) {
          agent.session.append('workspace-root/change', { cwd: current })
        }
        return current
      }
      const original = agent.session.header.cwd ?? this.defaultDirectory
      const restored = await this.directory(original, original, control, () => new WorkingDirectoryError(
        `working-directory: directory does not exist: ${JSON.stringify(original)}; the current working directory ${JSON.stringify(current)} is also unavailable`,
        'WORKING_DIRECTORY_UNAVAILABLE',
      ))
      // The recovery keeps the selected execution host, so a Session whose calls run on a host is not returned to
      // this machine by a directory that disappeared.
      this.commit(agent, restored, true, control, this.host(agent.session) ?? null)
      return restored
    }))
  }

  /**
   * Move one Session's directory to `path`. Existing processes keep their directories. Callers are
   * Host operations that chose the directory; a model-supplied path would move the workspace-write
   * boundary with it.
   * @param agent - live or unpublished Agent owning the Session.
   * @param path - absolute path or a path relative to its current directory.
   * @param signal - cancellation before the durable change.
   * @param host - execution host the Session's following tool calls target, recorded as given in the
   *   same `workspace-root/change` as the directory; `null` selects the local host. When omitted, a move
   *   selects the local host and a request for the current directory keeps the selection. The service
   *   checks neither that the host is registered nor that the Session may use it; the caller decides
   *   both. The value applies when the call commits, in call order with the Session's other {@link set},
   *   {@link setHost}, and {@link ensure} calls.
   * @returns the canonical absolute directory, committed before fulfillment. A request that changes
   * neither the directory nor the selection records nothing. One that changes only the selection queues no
   * notice, and neither does a move whose commit leaves the Session's tool calls on an execution host.
   * A notice failure logs a warning and leaves the committed directory available to subsequent requests.
   * @throws {@link WorkingDirectoryError} `WORKING_DIRECTORY_INVALID` for an empty path and
   *   `WORKING_DIRECTORY_NOT_FOUND` when the path is not an existing directory, or the rejection of a
   *   `working-directory/access` listener.
   */
  set(agent: Agent, path: string, signal?: AbortSignal, host?: WorkingDirectoryHost | null): Promise<string> {
    return this.serialize(agent, signal, control => this.ctx.waterfall('working-directory/access', {
      agent, path, signal: control, ...host === undefined ? {} : { host },
    }, async () => {
      if (path.length === 0) throw new WorkingDirectoryError('working-directory: path must not be empty', 'WORKING_DIRECTORY_INVALID')
      const previous = this.get(agent.session)
      const directory = await this.directory(path, previous, control)
      // A path that names the directory the Session is in moves nothing, also when the recorded directory is
      // spelled differently. A recorded directory that cannot be resolved is another one: the request moves.
      const move = await this.namesAnother(previous, directory, control)
      this.commit(agent, directory, false, control, host, move)
      return directory
    }))
  }

  /**
   * Select the machine that one Session's following tool calls run on, and keep its directory. The call is ordered
   * with {@link set} and {@link ensure} of the same Session, reads no file, and queues no notice. It fulfills once
   * the selection is committed in a `workspace-root/change` that carries the Session's directory as recorded; a
   * selection equal to the recorded one records nothing. The call must not be made from a `working-directory/access`
   * listener of the same Session, where it would wait for the access it runs in.
   * @param agent - live or unpublished Agent owning the Session.
   * @param host - execution host the Session's following tool calls target, or `null` for the local host. It is
   *   recorded as given: the service checks neither that the host is registered nor that the Session may use it,
   *   so the caller decides both.
   * @param signal - cancellation before the durable change.
   * @throws the rejection of a `working-directory/access` listener; the reason of `signal` when it aborts before
   *   the change; {@link WorkingDirectoryError} `WORKING_DIRECTORY_UNAVAILABLE` when the service is disposed; or the
   *   inactive-context error of an Agent that was disposed.
   */
  async setHost(agent: Agent, host: WorkingDirectoryHost | null, signal?: AbortSignal): Promise<void> {
    // oxlint-disable-next-line typescript/require-await -- async keeps a refused commit a rejection of `next()`, not a synchronous throw
    await this.serialize(agent, signal, control => this.ctx.waterfall('working-directory/access', { agent, path: null, signal: control, host }, async () => {
      const directory = this.get(agent.session)
      this.commit(agent, directory, false, control, host, false)
      return directory
    }))
  }

  private async directory(
    path: string,
    cwd: string,
    signal: AbortSignal,
    missing = (): WorkingDirectoryError => new WorkingDirectoryError(
      `working-directory: directory does not exist: ${JSON.stringify(path)}`,
      'WORKING_DIRECTORY_NOT_FOUND',
    ),
  ): Promise<string> {
    const target = await this.ctx.fs.resolve(path, { cwd, signal })
    const info = await this.ctx.fs.stat(target, signal)
    signal.throwIfAborted()
    if (info?.type !== 'directory') throw missing()
    return this.ctx.fs.processPath(target)
  }

  private commit(
    agent: Agent,
    directory: string,
    recovered: boolean,
    signal: AbortSignal,
    host?: WorkingDirectoryHost | null,
    move = true,
  ): void {
    signal.throwIfAborted()
    agent.ctx.fiber.assertActive()
    const previous = this.get(agent.session)
    if (!move && (host === undefined || sameHost(this.host(agent.session), host))) return
    // A commit that moves no directory keeps the recorded spelling; a move records the canonical directory.
    const cwd = move ? directory : previous
    agent.session.append('workspace-root/change', host === undefined || host === null
      ? { cwd }
      : { cwd, host: { id: host.id, cwd: host.cwd } })
    if (!move) return
    // A notice reports a change of the directory the Session's tool calls use, which on an execution host is the
    // host's own directory.
    if (host !== undefined && host !== null) return
    const notice = createUserMessage({
      content: [{
        type: 'text',
        text: recovered
          ? `The working directory ${JSON.stringify(previous)} is unavailable. The working directory is now ${JSON.stringify(directory)}.`
          : `The working directory changed from ${JSON.stringify(previous)} to ${JSON.stringify(directory)}.`,
      }],
      source: { kind: 'working-directory' },
    })
    try {
      agent.inject(notice)
    } catch (error) {
      this.ctx.logger.warn(`working-directory: committed ${JSON.stringify(directory)}, but could not queue its notice: ${String(error)}`)
    }
  }

  /**
   * Whether a requested directory names another directory than the recorded one, comparing canonical forms.
   *
   * The recorded directory may be a spelling of the directory the request names, such as a symbolic link, a
   * trailing separator, or a `..` segment, which moves nothing.
   * @param previous - the recorded directory, as it was spelled when it was recorded.
   * @param directory - the canonical directory the request resolves to.
   * @param signal - cancellation of the comparison's filesystem inspection.
   * @returns whether the request moves the Session; a recorded directory that cannot be resolved counts as another.
   */
  private async namesAnother(previous: string, directory: string, signal: AbortSignal): Promise<boolean> {
    if (previous === directory) return false
    let canonical: string
    try {
      canonical = this.ctx.fs.processPath(await this.ctx.fs.resolve(previous, { signal }))
    } catch {
      // The recorded directory names no directory the request could match; the access moves it.
      return true
    }
    return canonical !== directory
  }

  private serialize<T>(agent: Agent, signal: AbortSignal | undefined, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const session = agent.session
    const control = signal === undefined
      ? this.lifecycle.signal
      : AbortSignal.any([this.lifecycle.signal, signal])
    const operation = (this.pending.get(session) ?? Promise.resolve()).then(() => {
      control.throwIfAborted()
      agent.ctx.fiber.assertActive()
      return action(control)
    })
    const settled = operation.finally(() => this.operations.delete(settled))
    this.operations.add(settled)
    this.pending.set(session, settled.then(() => {}, () => {}))
    return settled
  }
}

/** Whether a recorded host selection names the host and directory of one target; `null` selects the local host. */
function sameHost(recorded: WorkingDirectoryHost | undefined, target: WorkingDirectoryHost | null): boolean {
  if (target === null) return recorded === undefined
  return recorded !== undefined && recorded.id === target.id && recorded.cwd === target.cwd
}

export default WorkingDirectoryService
