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
import type { AgentPauseId } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-cua'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-subprocess'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { Animator, animatorExecutable, type AnimatorMessage } from './animator.ts'
import { DEFAULT_HINT_LOCALE, HINT_COPY, resolveHintLocale, type HintLocale } from './locales.ts'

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
  let locale: HintLocale = DEFAULT_HINT_LOCALE
  const pauses = new Map<SessionId, Set<AgentPauseId>>()
  // Owners whose last pause ended due to cancellation keep their paused look until `clear` or a new operation.
  const pendingUnpause = new Set<SessionId>()
  const configureMessage = (): AnimatorMessage => ({
    method: 'configure',
    reducedMotion,
    defaultHint: HINT_COPY[locale].automating,
    defaultShortHint: HINT_COPY[locale].automatingShort,
  })
  const pausedHintMessage = (owner: SessionId): AnimatorMessage => ({
    method: 'hint',
    owner,
    text: HINT_COPY[locale].paused,
    shortText: HINT_COPY[locale].pausedShort,
    paused: true,
  })
  const applyLocale = (tag: string | undefined): void => {
    const next = resolveHintLocale(tag)
    if (next === locale) return
    locale = next
    if (!animator.running) return
    animator.request(configureMessage()).catch(failed)
    for (const owner of pauses.keys()) {
      animator.request(pausedHintMessage(owner)).catch(failed)
    }
  }
  ctx.inject(['settings'], (scope) => {
    const readLocale = (): void => {
      const entry = scope.settings.describe({ redactSecrets: true }).find(item => item.ns === 'locale')
      const value = entry?.value
      const preference = typeof value === 'object' && value !== null && 'preference' in value
        ? value.preference
        : undefined
      const tag = typeof preference === 'string' ? preference : Intl.DateTimeFormat().resolvedOptions().locale
      applyLocale(tag)
    }
    scope.on('settings/document-updated', (ns) => {
      if (ns === 'locale') readLocale()
    })
    readLocale()
  })
  ctx.inject(['cuaAnimationPreference'], (scope) => {
    const preference = scope.cuaAnimationPreference
    const applyMode = (next: boolean): void => {
      if (next === reducedMotion) return
      reducedMotion = next
      if (animator.running) animator.request(configureMessage()).catch(failed)
    }
    const follow = (): void => { applyMode(preference.blocked.get()) }
    scope.effect(() => preference.register())
    scope.effect(() => preference.onChange(follow))
    scope.effect(() => () => { applyMode(false) })
    follow()
  })
  const flushUnpause = (owner: SessionId): void => {
    if (!pendingUnpause.delete(owner)) return
    if (animator.running) {
      animator.request({ method: 'hint', owner, text: null, shortText: null, paused: false }).catch(failed)
    }
  }
  const send = (message: AnimatorMessage): Promise<void> => {
    if (!animator.running) {
      pendingUnpause.clear()
      animator.request(configureMessage()).catch(failed)
      for (const owner of pauses.keys()) {
        animator.request(pausedHintMessage(owner)).catch(failed)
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
        flushUnpause(sessionId)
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
      if (window !== undefined) {
        flushUnpause(sessionId)
        return send({ method: 'settle', owner: sessionId, window })
      }
    }).catch(failed)
  })
  ctx.on('agent/paused', ({ agent, id }) => {
    const owner = agent.id
    let active = pauses.get(owner)
    const wasPaused = active !== undefined
    if (active === undefined) {
      active = new Set()
      pauses.set(owner, active)
    }
    active.add(id)
    const alreadyShownPaused = pendingUnpause.delete(owner)
    if (!wasPaused && !alreadyShownPaused && animator.running) {
      animator.request(pausedHintMessage(owner)).catch(failed)
    }
  }, { global: true })
  ctx.on('agent/resumed', ({ agent, id, cancelled }) => {
    const owner = agent.id
    const active = pauses.get(owner)
    if (active === undefined) return
    active.delete(id)
    if (active.size > 0) return
    pauses.delete(owner)
    if (!animator.running) return
    if (cancelled) {
      // Keep the paused palette until `turn/end` sends `clear` so cancelling does not flash cobalt during fade-out.
      pendingUnpause.add(owner)
      return
    }
    animator.request({ method: 'hint', owner, text: null, shortText: null, paused: false }).catch(failed)
  }, { global: true })
  const clear = (owner: SessionId): void => {
    pauses.delete(owner)
    pendingUnpause.delete(owner)
    if (animator.running) animator.request({ method: 'clear', owner }).catch(failed)
  }
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/end') clear(session.id)
  })
  ctx.on('agent/disposed', ({ agent }) => { clear(agent.id) })
}
