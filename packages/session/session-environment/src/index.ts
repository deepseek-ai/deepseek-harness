/**
 * Applies the saved environment a Session follows. A Session's log names the environment; the workspace
 * registry stores its directories. When a registry is mounted, the plugin records the environment through
 * `ctx.workingDirectory.setEnvironment` when a live Session joins a workspace, and lists the environment's
 * directories from the registry when a turn starts. Before each model request it grants `workspace-write`
 * under the listed other directories that can be used and names the same directories in the model context.
 * Neither is stored; the [README](../README.md) states when the directories are listed and inspected.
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
import { adoptedEnvironment, otherDirectories } from './follow.ts'
import type { EnvironmentSource } from './follow.ts'

/** Cordis plugin name. */
export const name = 'session-environment'
/** Services that find live Agents, read the directories, hold the grants, carry the model context, and record a Session's environment. */
export const inject = ['agents', 'fs', 'sandboxPolicy', 'systemPrompt', 'workingDirectory']

/** What one live Session has registered. */
interface Registered {
  /** The Agent whose lifetime bounds the registrations. */
  readonly agent: Agent
  /**
   * The other directories of the followed environment, in the environment's order, as the registry listed
   * them when the Agent was first read, when the current turn started, or after the log named another
   * environment, whichever came last. A running turn keeps them.
   */
  listed: readonly string[]
  /** Whether {@link listed} is read from the registry again before its next use. */
  stale: boolean
  /** The granted directories, in the environment's order; the model context names exactly these. */
  directories: readonly string[]
  /** Release every grant of {@link directories} and clear the list. */
  dispose: () => void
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
    const state: Registered = { agent, listed: [], stale: true, directories: [], dispose: () => {} }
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

  /**
   * Choose the usable other directories of the environment a Session follows and register them. The
   * directories are listed from the registry at the start of a turn and when the list is stale; later steps
   * of the turn inspect the same list. A Session that follows none, whose environment the registry no longer
   * stores, or that runs without a workspace registry has none, and no directory is inspected for it.
   */
  const read = async (agent: Agent, caller: AbortSignal | undefined, turnStart: boolean): Promise<void> => {
    const session = agent.session
    const state = stateOf(agent)
    if (state === undefined) return
    const signal = caller === undefined ? lifetime.signal : AbortSignal.any([lifetime.signal, caller])
    const recorded = ctx.workingDirectory.environment(session)
    if (turnStart || state.stale) {
      state.listed = recorded === undefined ? [] : otherDirectories(ctx.get('workspaceRegistry'), recorded.id, session.header.cwd)
      state.stale = false
    }
    const { listed } = state
    let directories: readonly string[] = []
    if (listed.length > 0) {
      const main = await mainFolder(session, signal)
      directories = await usableDirectories(path => inspect(session, path, signal), main, listed)
    }
    // A cancelled read decides nothing, and a record written during the read is read at the next step.
    if (signal.aborted || registered.get(session) !== state || ctx.workingDirectory.environment(session) !== recorded) return
    if (!sameOrder(state.directories, directories)) register(state, directories)
  }

  /**
   * Queue one read behind the Session's earlier ones; never rejects, and the plugin's unload waits for it. A
   * read that fails leaves the registrations as they are, and the next step reads again.
   */
  const refresh = (agent: Agent, caller: AbortSignal | undefined, turnStart = false): Promise<void> => {
    const queued = (pending.get(agent.session) ?? Promise.resolve()).then(() => read(agent, caller, turnStart)).catch((error: unknown) => {
      ctx.logger.warn(`session-environment: could not read the directories of Session ${JSON.stringify(agent.session.id)}; its registrations stay as they are: ${String(error)}`)
    })
    const tracked = track(queued)
    pending.set(agent.session, tracked)
    return tracked
  }

  /**
   * Record the environment a Session whose log names none starts to follow; never rejects. A live Session
   * records it when it joins its workspace, and the first step of a turn records it for a Session that was not
   * live then. A Session that belongs to no workspace is left without a filesystem read.
   * @param signal - cancels the read of the main folder: the plugin's unload, and the turn when a step asks.
   */
  const adopt = async (agent: Agent, signal: AbortSignal): Promise<void> => {
    const registry: EnvironmentSource | undefined = ctx.get('workspaceRegistry')
    const session = agent.session
    if (registry === undefined || ctx.workingDirectory.environment(session) !== undefined) return
    if (registry.resolveBySession(session.id) === undefined) return
    const main = await mainFolder(session, signal)
    // The Agent may have ended, the read may be cancelled, and a step or a join that overtook this one recorded the environment.
    if (signal.aborted || disposed.has(agent) || ctx.workingDirectory.environment(session) !== undefined) return
    try {
      const adopted = adoptedEnvironment(registry, session, main)
      if (adopted !== undefined) ctx.workingDirectory.setEnvironment(session, adopted)
    } catch (error) {
      ctx.logger.warn(`session-environment: could not record the environment of Session ${JSON.stringify(session.id)}; it follows none until a later turn records it: ${String(error)}`)
    }
  }

  /**
   * What one step does before its model request: the first step of a turn records an environment that is not
   * recorded yet and lists the environment's directories; every step then inspects the listed directories once.
   */
  const synchronize = async (agent: Agent, step: number, signal: AbortSignal): Promise<void> => {
    if (step === 1) await adopt(agent, AbortSignal.any([lifetime.signal, signal]))
    await refresh(agent, signal, step === 1)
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
    await track(adopt(agent, lifetime.signal))
  })
  // The first step of a turn lists the environment's directories; every step then inspects the listed ones
  // once, so one that disappeared stops being granted and one that returned is granted before the request.
  // The unload waits for the whole of it: the record of the first step, and the read that is queued only once
  // that has ended.
  ctx.on('agent/pre-step', async ({ agent, step, signal }, next) => {
    await track(synchronize(agent, step, signal))
    return await next()
  })
  // A record that names another environment ends the grants of the earlier one in the step that commits it.
  // The event starts no read: the read before the next model request lists and grants the directories of the
  // new one.
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'environment/change') return
    const state = registered.get(session)
    if (state === undefined) return
    state.dispose()
    state.stale = true
  }, { prepend: true })
  ctx.on('agent/disposed', ({ agent }) => {
    disposed.add(agent)
    const state = registered.get(agent.session)
    if (state?.agent !== agent) return
    state.dispose()
    registered.delete(agent.session)
  })
}
