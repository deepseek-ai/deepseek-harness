/**
 * Applies the saved environment a Session follows. When a workspace registry is mounted, it records the
 * environment in the Session's log through `ctx.workingDirectory.setEnvironment` when a live Session joins a
 * workspace, and at the start of each turn it copies the environment's current directories into that record.
 * Before each model request it grants `workspace-write` under the recorded other
 * directories that can be used and names the same directories in the model context. Neither is stored; the
 * [README](../README.md) states when each directory is read.
 * @module @deepseek-ai/dsh-session-environment
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-workspace'
import { physicalDirectory, usableDirectories } from './directories.ts'
import { followedEnvironment } from './follow.ts'
import type { EnvironmentSource } from './follow.ts'

/** Cordis plugin name. */
export const name = 'session-environment'
/** Services that find live Agents, read the directories, hold the grants, carry the model context, and record a Session's directories. */
export const inject = ['agents', 'fs', 'sandboxPolicy', 'systemPrompt', 'workingDirectory']

/** What one live Session has registered. */
interface Registered {
  /** The Agent whose lifetime bounds the registrations. */
  readonly agent: Agent
  /** The granted directories, in recorded order; the model context names exactly these. */
  directories: readonly string[]
  /** Release every grant of {@link directories} and clear the list. */
  dispose: () => void
}

/** The physical main folder a step already resolved for a Session, which the read of that step uses again. */
interface ResolvedMain {
  /** The folder, or undefined when the Session's header records no directory. */
  readonly folder: string | undefined
}

/** Whether two lists hold the same directories in the same order. */
function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((directory, index) => directory === right[index])
}

/**
 * Keep the other directories of each live Session in step with the saved environment it follows.
 * @param ctx - plugin context that owns every registration.
 */
export function apply(ctx: Context): void {
  const registered = new WeakMap<Session, Registered>()
  const disposed = new WeakSet<Agent>()
  const pending = new WeakMap<Session, Promise<void>>()
  const reads = new Set<Promise<void>>()
  const lifetime = new AbortController()
  ctx.effect(() => async () => {
    lifetime.abort(/* plain-error: abort reason of this plugin's own reads, which no caller receives */ new Error('session-environment disposed'))
    await Promise.allSettled(reads)
  })

  /** Make the plugin's unload wait for work the plugin started; the work itself never rejects. */
  const track = (work: Promise<void>): Promise<void> => {
    const tracked = work.finally(() => reads.delete(tracked))
    reads.add(tracked)
    return tracked
  }

  /**
   * What a live Agent's Session has registered. An Agent this plugin first meets, at its creation or at a step
   * after the plugin was mounted, starts with nothing and takes over from an earlier Agent of the Session.
   */
  const stateOf = (agent: Agent): Registered | undefined => {
    if (disposed.has(agent)) return undefined
    const known = registered.get(agent.session)
    if (known?.agent === agent) return known
    known?.dispose()
    const state: Registered = { agent, directories: [], dispose: () => {} }
    registered.set(agent.session, state)
    return state
  }

  /** Replace what a Session has registered with `directories`. */
  const register = (state: Registered, directories: readonly string[]): void => {
    state.dispose()
    const session = state.agent.session
    const disposers: Array<() => void> = []
    state.directories = directories
    state.dispose = () => {
      for (const dispose of disposers.splice(0)) dispose()
      state.directories = []
    }
    try {
      for (const directory of directories) disposers.push(ctx.sandboxPolicy.registerWritableRoot(session, directory))
    } catch (error) {
      // The plugin's fiber refuses new effects from the start of its unload, before `lifetime` aborts.
      state.dispose()
      ctx.logger.debug(`session-environment: could not register the directories of Session ${JSON.stringify(session.id)}: ${String(error)}`)
    }
  }

  /** Report once per Session and directory that a directory could not be inspected. */
  const unreadable = new WeakMap<Session, Set<string>>()
  const reportUnreadable = (session: Session, path: string, error: unknown): void => {
    const reported = unreadable.get(session) ?? new Set()
    unreadable.set(session, reported)
    if (reported.has(path)) return
    reported.add(path)
    ctx.logger.warn(`session-environment: could not inspect ${JSON.stringify(path)} for Session ${JSON.stringify(session.id)}; it is treated as missing: ${String(error)}`)
  }

  /**
   * Resolve a path to the existing physical directory it names; never rejects. A directory that cannot be
   * inspected counts as missing, because the sandbox refuses a write root it cannot read.
   */
  const inspect = async (session: Session, path: string, signal: AbortSignal): Promise<string | undefined> => {
    try {
      return await physicalDirectory(ctx.fs, path, signal)
    } catch (error) {
      if (!signal.aborted) reportUnreadable(session, path, error)
      return undefined
    }
  }

  /** The physical directory a Session started in, or its recorded spelling while that directory is missing. */
  const mainFolder = async (session: Session, signal: AbortSignal): Promise<string | undefined> => {
    const { cwd } = session.header
    if (cwd === undefined) return undefined
    return await inspect(session, cwd, signal) ?? cwd
  }

  /** Choose the usable recorded directories of a Session and register them. */
  const read = async (agent: Agent, caller: AbortSignal | undefined, resolved?: ResolvedMain): Promise<void> => {
    const session = agent.session
    const state = stateOf(agent)
    if (state === undefined) return
    const signal = caller === undefined ? lifetime.signal : AbortSignal.any([lifetime.signal, caller])
    const recorded = ctx.workingDirectory.environment(session)
    let directories: readonly string[] = []
    if (recorded !== undefined && recorded.additionalRoots.length > 0) {
      const main = resolved === undefined ? await mainFolder(session, signal) : resolved.folder
      directories = await usableDirectories(path => inspect(session, path, signal), main, recorded.additionalRoots)
    }
    // A cancelled read decides nothing, and a record written during the read is read at the next step.
    if (signal.aborted || registered.get(session) !== state || ctx.workingDirectory.environment(session) !== recorded) return
    if (!sameOrder(state.directories, directories)) register(state, directories)
  }

  /**
   * Queue one read behind the Session's earlier ones; never rejects, and the plugin's unload waits for it. A
   * read that fails leaves the registrations as they are, and the next step reads again.
   */
  const refresh = (agent: Agent, caller: AbortSignal | undefined, resolved?: ResolvedMain): Promise<void> => {
    const queued = (pending.get(agent.session) ?? Promise.resolve()).then(() => read(agent, caller, resolved)).catch((error: unknown) => {
      ctx.logger.warn(`session-environment: could not read the directories of Session ${JSON.stringify(agent.session.id)}; its registrations stay as they are: ${String(error)}`)
    })
    const tracked = track(queued)
    pending.set(agent.session, tracked)
    return tracked
  }

  /**
   * Write what a Session's log should record about its environment when that differs from the log; a failure
   * is reported and leaves the log as it is.
   */
  const record = (registry: EnvironmentSource, session: Session, main: string | undefined): void => {
    try {
      const recorded = ctx.workingDirectory.environment(session)
      const followed = followedEnvironment(registry, session, recorded, main)
      if (followed !== undefined && followed !== recorded) ctx.workingDirectory.setEnvironment(session, followed)
    } catch (error) {
      ctx.logger.warn(`session-environment: could not record the environment of Session ${JSON.stringify(session.id)}; its recorded directories stay as they are: ${String(error)}`)
    }
  }

  /**
   * Copy the directories of the followed environment into the Session's log when they changed; never rejects.
   * A Session whose log names no environment adopts one here when it was not live while it joined its
   * workspace. A Session that follows no environment and belongs to no workspace is left without a filesystem
   * read. The result is the main folder it resolved, or undefined when it resolved none or was cancelled by
   * the turn or by the plugin's unload.
   */
  const follow = async (agent: Agent, caller: AbortSignal): Promise<ResolvedMain | undefined> => {
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined) return undefined
    const session = agent.session
    if (ctx.workingDirectory.environment(session) === undefined && registry.resolveBySession(session.id) === undefined) return undefined
    const signal = AbortSignal.any([lifetime.signal, caller])
    const main = await mainFolder(session, signal)
    if (signal.aborted) return undefined
    record(registry, session, main)
    return { folder: main }
  }

  /** What one step does before its model request: copy the environment at the first step of a turn, then read the directories once. */
  const synchronize = async (agent: Agent, step: number, signal: AbortSignal): Promise<void> => {
    const resolved = step === 1 ? await follow(agent, signal) : undefined
    await refresh(agent, signal, resolved)
  }

  /**
   * Record the environment of a live Session that joined a workspace and whose log names none, so that a later
   * change of the workspace's environment reaches a Session that has not started a turn yet.
   */
  const join = async (agent: Agent): Promise<void> => {
    const registry = ctx.get('workspaceRegistry')
    const session = agent.session
    if (registry === undefined || ctx.workingDirectory.environment(session) !== undefined) return
    const main = await mainFolder(session, lifetime.signal)
    // The Agent may have ended, the plugin may be unloading, and a turn that started meanwhile recorded the environment.
    if (lifetime.signal.aborted || disposed.has(agent) || ctx.workingDirectory.environment(session) !== undefined) return
    record(registry, session, main)
  }

  // Rendered at each request from what the Session has registered by then; empty text contributes nothing,
  // so a Session without other directories receives the context it had before.
  ctx.systemPrompt.context({
    name: 'session-environment:other-directories',
    order: ctx.systemPrompt.getContextOrder('OTHER_DIRECTORIES'),
    required: true,
    interpolate: false,
    text: ({ agent }) => {
      const directories = agent === undefined ? undefined : registered.get(agent.session)?.directories
      if (directories === undefined || directories.length === 0) return ''
      return `Other directories of this session: ${JSON.stringify(directories)}.`
    },
  })

  ctx.on('agent/created', async ({ agent, signal }) => {
    await refresh(agent, signal)
    return undefined
  })
  // The registry awaits this listener before the attach resolves, so the record precedes whatever the caller
  // that created the Session does next. The plugin's unload waits for a write in flight.
  ctx.on('workspace/session-attached', async ({ sessionId }) => {
    const agent = ctx.agents.get(sessionId)
    if (agent === undefined) return
    await track(join(agent))
  })
  // The first step of a turn copies the environment; every step then reads the recorded directories once,
  // so one that disappeared stops being granted and one that returned is granted before the request.
  // The unload waits for the whole of it: the copy, and the read that is queued only once the copy has ended.
  ctx.on('agent/pre-step', async ({ agent, step, signal }, next) => {
    await track(synchronize(agent, step, signal))
    return await next()
  })
  // A directory that left the record loses its grant in the step that commits the record. The event starts
  // no read: the read before the next model request grants a directory that joined the record.
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'workspace-root/change') return
    const state = registered.get(session)
    if (state === undefined) return
    // An execution host selection that release 0.2.3-alpha.4 stored under this member lists no directory.
    const { environment } = event.data
    const recorded = new Set(environment !== undefined && 'additionalRoots' in environment ? environment.additionalRoots : [])
    const kept = state.directories.filter(directory => recorded.has(directory))
    if (kept.length !== state.directories.length) register(state, kept)
  }, { prepend: true })
  ctx.on('agent/disposed', ({ agent }) => {
    disposed.add(agent)
    const state = registered.get(agent.session)
    if (state?.agent !== agent) return
    state.dispose()
    registered.delete(agent.session)
  })
}
