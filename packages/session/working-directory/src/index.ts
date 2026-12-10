/**
 * Session working directories, durable changes, and model context.
 * @module @deepseek-ai/dsh-working-directory
 */

import { isAbsolute } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-fs'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEventMap } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { WorkingDirectoryError } from './error.ts'
import type { WorkingDirectoryEnvironment, WorkingDirectoryHost } from './types.ts'

export type * from './types.ts'
export { WorkingDirectoryError, type WorkingDirectoryErrorCode } from './error.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Coordinate directory validation and publication with a resource operation
     * on the directory, such as a checkout being removed. A listener that must
     * wait awaits that operation, then calls `next()`; every other listener
     * calls `next()` at once. A rejection fails this access and leaves the
     * recorded directory unchanged; it is not a fallback.
     * @param request - owner, requested path (null validates the current directory), and the access's cancellation.
     * @param next - perform validation and commit.
     * @mode waterfall
     */
    'working-directory/access'(
      request: { agent: Agent; path: string | null; signal: AbortSignal },
      next: () => Promise<string>,
    ): Promise<string>
  }
  interface Context {
    workingDirectory: WorkingDirectoryService
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * Committed working-directory transition notices.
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
     * Where the Session works from this event on: a Host move of its directory, a selection of the
     * execution host its Agent's following calls target, or a change of the saved environment it follows.
     * Every event states all three, so the last one alone answers each question; the immutable Session
     * header retains the directory the Session started in. An event without `host` selects the local
     * host, so a Host move returns tool calls to it. An event without `environment` belongs to a Session
     * whose log records no saved environment yet; no writer removes a recorded one.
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
      /**
       * Saved environment the Session follows, and the other directories copied from it. A reader that
       * ignores it sees a Session with one directory, which never widens what the Session may write.
       *
       * Release 0.2.3-alpha.4 stored the selected execution host under this name, as `{ id, cwd }`, before
       * that selection moved to `host`. No writer produces that value. A reader recognizes it by the absent
       * `additionalRoots` and takes the event as recording neither a saved environment nor a host.
       */
      environment?: {
        /** Identity of the saved environment. */
        id: string
        /** Absolute local directories of the environment besides the Session's own; the complete list. */
        additionalRoots: string[]
      } | {
        /** Execution host handle that release 0.2.3-alpha.4 stored. */
        id: string
        /** Directory on that host. */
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

/** The complete state one `workspace-root/change` records. */
interface DirectoryState {
  readonly cwd: string
  readonly host: WorkingDirectoryHost | undefined
  readonly environment: WorkingDirectoryEnvironment | undefined
}

/** Whether two execution host selections name the same host and directory. */
function sameHost(left: WorkingDirectoryHost | undefined, right: WorkingDirectoryHost | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.id === right.id && left.cwd === right.cwd
}

/**
 * The saved environment one `workspace-root/change` records. A value without `additionalRoots` is the execution
 * host selection that release 0.2.3-alpha.4 stored under the same member, and records no saved environment.
 * @param data - payload of the event.
 * @returns the recorded environment, or undefined when the event records none.
 */
function recordedEnvironment(data: SessionEventMap['workspace-root/change']): WorkingDirectoryEnvironment | undefined {
  const { environment } = data
  return environment !== undefined && 'additionalRoots' in environment ? environment : undefined
}

/** Whether two recorded environments name the same one with the same directories in the same order. */
function sameEnvironment(left: WorkingDirectoryEnvironment | undefined, right: WorkingDirectoryEnvironment | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.id === right.id
    && left.additionalRoots.length === right.additionalRoots.length
    && left.additionalRoots.every((root, index) => root === right.additionalRoots[index])
}

/**
 * One owner for each Session's directory and its model-visible changes.
 *
 * A Session works in one directory. Relative paths resolve from it, and it is the workspace root that
 * the write boundary, file views, and discovery follow. Only Host operations move it, through {@link set}
 * or the recovery of {@link ensure}. The `working-directory/change` events of a log written while the
 * model could move the directory do not move it. The service is the only writer of `workspace-root/change`:
 * each of its writes changes one of the directory, the execution host, and the followed saved environment,
 * and repeats the other two as the Session's log last recorded them.
 */
export class WorkingDirectoryService extends Service {
  static inject = ['fs', 'sessionProjections', 'systemPrompt']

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
  private environmentProjectionHandle!: ProjectionHandle<{ readonly id: string; readonly additionalRoots: readonly string[] } | null>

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
    const environmentSchema = zod.object({ id: zod.string().min(1), additionalRoots: zod.array(zod.string()) }).nullable()
    this.environmentProjectionHandle = await ctx.sessionProjections.register({
      key: 'environment',
      stateVersion: 1,
      stateSchema: environmentSchema,
      init: () => null,
      apply: (state, event) => {
        if (event.type !== 'workspace-root/change') return state
        const environment = recordedEnvironment(event.data)
        if (environment === undefined) return null
        if (state !== null && sameEnvironment(state, environment)) return state
        return { id: environment.id, additionalRoots: [...environment.additionalRoots] }
      },
    })
    ctx.systemPrompt.context({
      name: 'working-directory:current',
      order: ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY'),
      required: true,
      interpolate: false,
      text: context => context.agent === undefined ? '' : this.contextText(context.agent.session),
    })
    ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      if (context.agent === undefined) return next()
      await this.ensure(context.agent, context.signal)
      const assembly = await next()
      this.lifecycle.signal.throwIfAborted()
      const text = this.contextText(context.agent.session)
      const contribution = assembly.contexts.find(entry => entry.name === 'working-directory:current')
      if (contribution === undefined) assembly.contexts.unshift({ name: 'working-directory:current', text, interpolate: false })
      else {
        contribution.text = text
        contribution.interpolate = false
      }
      return assembly
    }, { prepend: true })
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
   * Read the saved environment the Session's last `workspace-root/change` follows, without I/O. The
   * directories are the recorded ones; whether each exists is not checked here.
   * @param session - Session whose record is requested.
   * @returns the environment id and the other directories copied from it, or undefined while the Session's
   *   log records no saved environment. The value keeps its identity until a later event records another.
   */
  environment(session: Session): WorkingDirectoryEnvironment | undefined {
    return this.environmentProjectionHandle.stateOf(session) ?? undefined
  }

  /**
   * Validate the current directory and restore the original project when it disappeared.
   * @param agent - live or unpublished Agent owning the Session.
   * @param signal - cancellation for filesystem inspection.
   * @returns the existing directory; recovery is committed before fulfillment. A notice failure is
   * warned without reverting the committed state.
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
          const { session } = agent
          this.record(session, { cwd: current, host: this.host(session), environment: this.environment(session) })
        }
        return current
      }
      const original = agent.session.header.cwd ?? this.defaultDirectory
      const restored = await this.directory(original, original, control, () => new WorkingDirectoryError(
        `working-directory: directory does not exist: ${JSON.stringify(original)}; the current working directory ${JSON.stringify(current)} is also unavailable`,
        'WORKING_DIRECTORY_UNAVAILABLE',
      ))
      this.commit(agent, restored, true, control)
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
   * @returns the canonical absolute directory, committed before fulfillment.
   * A notice failure is warned; the next request still receives the committed directory.
   * @throws {@link WorkingDirectoryError} `WORKING_DIRECTORY_INVALID` for an empty path and
   *   `WORKING_DIRECTORY_NOT_FOUND` when the path is not an existing directory, or the rejection of a
   *   `working-directory/access` listener.
   */
  set(agent: Agent, path: string, signal?: AbortSignal): Promise<string> {
    return this.serialize(agent, signal, control => this.ctx.waterfall('working-directory/access', { agent, path, signal: control }, async () => {
      if (path.length === 0) throw new WorkingDirectoryError('working-directory: path must not be empty', 'WORKING_DIRECTORY_INVALID')
      const directory = await this.directory(path, this.get(agent.session), control)
      this.commit(agent, directory, false, control)
      return directory
    }))
  }

  /**
   * Record the execution host one Session's following tool calls target. The event keeps the Session's
   * directory and the saved environment it follows. A call that names the selection already recorded
   * records nothing. The service checks neither the handle nor the directory: the caller that owns the
   * execution hosts does.
   * @param session - Session whose selection changes.
   * @param host - execution host handle and absolute directory on it, or undefined for the local host.
   */
  setHost(session: Session, host: WorkingDirectoryHost | undefined): void {
    if (sameHost(this.host(session), host)) return
    this.record(session, { cwd: this.get(session), host, environment: this.environment(session) })
  }

  /**
   * Record the saved environment one Session follows and the complete list of other directories copied
   * from it. The event keeps the Session's directory and its selected execution host. A call that names
   * the environment and the list already recorded, in the same order, records nothing. The record grants
   * nothing by itself: a plugin that reads {@link environment} decides which directories become writable
   * and names them to the model. A recorded environment is replaced, never removed: the service has no
   * operation that makes a Session follow none again.
   * @param session - Session whose record changes.
   * @param environment - environment id and other directories.
   */
  setEnvironment(session: Session, environment: WorkingDirectoryEnvironment): void {
    if (sameEnvironment(this.environment(session), environment)) return
    this.record(session, { cwd: this.get(session), host: this.host(session), environment })
  }

  private contextText(session: Session): string {
    return `Current working directory: ${JSON.stringify(this.get(session))}.`
  }

  /** The single writer of `workspace-root/change`: one event that states the complete state. */
  private record(session: Session, state: DirectoryState): void {
    const { cwd, host, environment } = state
    session.append('workspace-root/change', {
      cwd,
      ...host === undefined ? {} : { host: { id: host.id, cwd: host.cwd } },
      ...environment === undefined ? {} : { environment: { id: environment.id, additionalRoots: [...environment.additionalRoots] } },
    })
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

  private commit(agent: Agent, directory: string, recovered: boolean, signal: AbortSignal): void {
    signal.throwIfAborted()
    agent.ctx.fiber.assertActive()
    const previous = this.get(agent.session)
    if (previous === directory) return
    // A move selects the local host; the followed saved environment stays.
    this.record(agent.session, { cwd: directory, host: undefined, environment: this.environment(agent.session) })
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

export default WorkingDirectoryService
