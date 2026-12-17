/**
 * Shows where Computer Use operates: a border around each operated window and a pointer that plays each mouse,
 * scroll and element operation before its input is posted. The drawing runs in the animator, a process that this
 * plugin starts from the executable its own native build leaves in the package.
 *
 * @module @deepseek-ai/dsh-cua-animations
 */
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type { AgentPauseId, AgentPauseReason } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-cua'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subprocess'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { Animator, animatorExecutable, type AnimatorMessage } from './animator.ts'

/** Loader identity of the animation plugin. */
export const name = 'dsh-cua-animations'
/** The managed process owner that runs the animator. */
export const inject = ['subprocess']

/** Animation limits. */
export interface Config {
  /**
   * Longest time in milliseconds that one pointer animation holds back the input of its operation, and the time an
   * animator has to exit after the plugin stops it.
   */
  timeoutMs: number
}

/** Validate the animation limits. */
export const Config: Schema<Config> = Schema.object({
  timeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(10_000),
})

function pauseHint(reason: AgentPauseReason): string {
  switch (reason) {
    case 'approval':
      return 'DeepSeek Harness has paused for a permission request'
    case 'question':
      return 'DeepSeek Harness has paused for your input'
    case 'plan-review':
      return 'DeepSeek Harness has paused for plan review'
    default:
      // AgentPauseReasonMap is merge-extensible; unknown reasons fall back to a neutral paused notice.
      return 'DeepSeek Harness is paused'
  }
}

/**
 * Follow Computer Use operations with the animator when this package holds one for the Host's platform. When
 * `cuaAnimationPreference` blocks animations, the animator switches to its static reduced-motion mode so window
 * borders and pointer indicators remain visible without entrance, fade, or travel animations and `cua/operation-prepare`
 * yields without waiting on pointer motion.
 * @param ctx - Owning plugin context.
 * @param config - Validated animation limits.
 */
export function apply(ctx: Context, config: Config): void {
  const executable = animatorExecutable(fileURLToPath(new URL('..', import.meta.url)), process.platform, process.arch)
  if (!existsSync(executable)) return
  const failed = (error: unknown): void => { ctx.logger.warn(error) }
  const animator = new Animator(ctx.subprocess, executable, config.timeoutMs, failed)
  ctx.inject(['appCastOverlays'], (scope) => {
    scope.effect(() => scope.appCastOverlays.register({ key: 'cua-pointer', watch: animator.watch.bind(animator) }))
  })
  let reducedMotion = false
  ctx.inject(['cuaAnimationPreference'], (scope) => {
    const preference = scope.cuaAnimationPreference
    const applyMode = (next: boolean): void => {
      if (next === reducedMotion) return
      reducedMotion = next
      if (animator.running) animator.request({ method: 'configure', reducedMotion }).catch(failed)
    }
    const follow = (): void => { applyMode(preference.blocked.get()) }
    scope.effect(() => preference.register())
    scope.effect(() => preference.onChange(follow))
    scope.effect(() => () => { applyMode(false) })
    follow()
  })
  const pauses = new Map<SessionId, Map<AgentPauseId, AgentPauseReason>>()
  const activeHint = (owner: SessionId): string | null => {
    const first = pauses.get(owner)?.values().next()
    return first === undefined || first.done ? null : pauseHint(first.value)
  }
  const syncHint = (owner: SessionId, before: string | null): void => {
    const after = activeHint(owner)
    if (after !== before && animator.running) {
      animator.request({ method: 'hint', owner, text: after }).catch(failed)
    }
  }
  const send = (message: AnimatorMessage): Promise<void> => {
    if (!animator.running) {
      if (reducedMotion) animator.request({ method: 'configure', reducedMotion: true }).catch(failed)
      for (const [owner, active] of pauses) {
        for (const reason of active.values()) {
          animator.request({ method: 'hint', owner, text: pauseHint(reason) }).catch(failed)
          break
        }
      }
    }
    return animator.request(message)
  }
  ctx.effect(() => () => animator.dispose(), 'dsh-cua-animations.animator')
  ctx.on('cua/operation-prepare', ({ sessionId, windowId, input }) => {
    if (input === undefined) return
    switch (input.type) {
      case 'pointer': {
        // The pointer is drawn inside a window, so pointer input that names none is not drawn.
        if (windowId === undefined) return
        const pointer = { x: input.x, y: input.y, gesture: input.gesture }
        return send({ method: 'point', owner: sessionId, window: windowId, pointer, timeoutMs: config.timeoutMs })
      }
      case 'key':
      case 'text':
        // The animator draws no keyboard input.
        return
      /* v8 ignore next -- dsh-cua builds the input from its closed union. */
      default: return assertNever(input)
    }
  })
  ctx.on('cua/operation-submit', ({ sessionId, target, finished }) => {
    // The arguments of `activate` and of `show` on an application name no window; the settled request reports it.
    void finished.then(({ windowId }) => {
      const window = target?.windowId ?? windowId
      if (window !== undefined) return send({ method: 'settle', owner: sessionId, window })
    }).catch(failed)
  })
  ctx.on('agent/paused', ({ agent, id, reason }) => {
    const owner = agent.id
    const before = activeHint(owner)
    let active = pauses.get(owner)
    if (active === undefined) {
      active = new Map()
      pauses.set(owner, active)
    }
    active.set(id, reason)
    syncHint(owner, before)
  }, { global: true })
  ctx.on('agent/resumed', ({ agent, id }) => {
    const owner = agent.id
    const active = pauses.get(owner)
    if (active === undefined) return
    const before = activeHint(owner)
    active.delete(id)
    if (active.size === 0) pauses.delete(owner)
    syncHint(owner, before)
  }, { global: true })
  const clear = (owner: SessionId): void => {
    pauses.delete(owner)
    if (animator.running) animator.request({ method: 'clear', owner }).catch(failed)
  }
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/end') clear(session.id)
  })
  ctx.on('agent/disposed', ({ agent }) => { clear(agent.id) })
}
