/** Window-specific input notices for an already scheduled model step. */
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { CuaWindowRead } from './index.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { NativeError } from './native-client.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Activity detected since the Agent last observed a window. */
    'cua-activity': { kind: 'cua-activity'; form: 'notice'; summary: string }
  }
}

interface Watches {
  client: CuaWindowRead['client']
  access?: CuaWindowRead['access']
  checkDesktop: boolean
  skipped: boolean
  apps: Map<CuaWindowRead['appHandle'], Map<string, string>>
}

const Rows = z.array(z.object({
  windowId: z.string().regex(/^[1-9][0-9]{0,9}$/),
  source: z.enum(['agent', 'external-input']),
  ageSeconds: z.number().int().nonnegative(),
}).strict())

const Desktop = z.object({ ageSeconds: z.number().int().nonnegative().optional() }).strict()

interface ActivityObserver {
  operationSettled(agent: Agent, client: Watches['client'], error?: unknown): void
  windowRead?: (read: CuaWindowRead) => (reply: JsonValue) => void
}

function elapsed(seconds: number): string {
  return seconds === 0 ? 'less than a second' : `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`
}

/**
 * Collect recent input on a naturally scheduled model step during the observing turn.
 * @param ctx - Provider owning the listeners.
 * @param desktop Windows desktop activity history, including the opt-out that retains skip notices.
 * @returns Provider callbacks for authorized reads and, on Windows, completed operations.
 */
export function watchCuaActivity(ctx: Context, desktop?: 'windows' | 'off'): ActivityObserver {
  const watches = new WeakMap<CuaWindowRead['agent']['session'], Watches>()
  function forClient(agent: Agent, client: Watches['client']): Watches {
    let watch = watches.get(agent.session)
    if (!watch || watch.client !== client) {
      watch = { client, apps: new Map(), checkDesktop: false, skipped: false }
      watches.set(agent.session, watch)
    }
    return watch
  }
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return
    const watch = watches.get(session)
    watches.delete(session)
    if (watch?.access && !watch.client.disposed) {
      void watch.client.requestCleanup('clearWindowActivity', {}).catch((error: unknown) => {
        ctx.logger.warn('Could not clear window activity at turn end: %s', error)
      })
    }
  })
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    const watch = watches.get(agent.session)
    if (decision.kind === 'reject' || !watch) return decision
    const lines: string[] = []
    const skipped = watch.skipped
    if (skipped) lines.push('The user is operating this PC. The requested action was not executed.')
    if (watch.checkDesktop && !watch.client.disposed) {
      try {
        const { ageSeconds } = Desktop.parse(await watch.client.request('takeDesktopActivity', {}, signal))
        if (ageSeconds !== undefined) lines.push(`Input was detected on this Windows PC ${elapsed(ageSeconds)} ago.`)
      } catch (error) {
        if (signal.aborted) return decision
        ctx.logger.warn('Could not check recent desktop input: %s', error)
      }
    }
    for (const [handle, windows] of watch.apps) {
      if (watch.client.disposed || !watch.access) break
      const observations = Object.fromEntries(windows)
      try {
        const result = await watch.access.readCached(watch.client, handle, signal, authorized =>
          watch.client.request('takeWindowActivity', { appHandle: handle, observations }, authorized))
        const rows = Rows.parse(result)
        if (rows.some(row => !windows.has(row.windowId) || desktop === 'windows' && row.source !== 'agent'))
          throw new NativeError('NATIVE_PROTOCOL', 'Unexpected window activity')
        for (const { windowId, ageSeconds, source } of rows) {
          const actor = source === 'agent' ? 'another agent' : 'a user or an automated program'
          lines.push(`Activity from ${actor} was last detected on window ${windowId}, ${elapsed(ageSeconds)} ago.`)
        }
      } catch (error) {
        if (signal.aborted) return decision
        ctx.logger.warn('Could not check recent window activity: %s', error)
      }
    }
    if (signal.aborted || watches.get(agent.session) !== watch) return decision
    watch.checkDesktop = false
    watch.skipped = false
    if (!lines.length) return decision
    const suffix = desktop === undefined && !skipped ? ['Your actions may have been influenced.'] : []
    return { ...decision, messages: [...decision.messages, createUserMessage({
      source: { kind: 'cua-activity', form: 'notice', summary: 'Computer use activity update' },
      content: [{ type: 'text', text: ['<system-reminder>', ...lines, ...suffix, '</system-reminder>'].join('\n') }],
    })] }
  }, { prepend: true })

  const windowRead: NonNullable<ActivityObserver['windowRead']> = ({ agent, client, access, appHandle, windowId }) => {
    const watch = forClient(agent, client)
    watch.access = access
    return (reply) => {
      const receipt = z.object({ activityObservedAt: z.string().regex(/^[0-9]{1,20}$/) }).safeParse(reply)
      if (!receipt.success) return
      const windows = watch.apps.get(appHandle)
      const since = receipt.data.activityObservedAt
      if (windows) {
        const previous = windows.get(windowId)
        if (!previous || BigInt(since) > BigInt(previous)) windows.set(windowId, since)
      } else watch.apps.set(appHandle, new Map([[windowId, since]]))
    }
  }
  return {
    ...(desktop === 'off' ? {} : { windowRead }),
    operationSettled(agent, client, error) {
      const skipped = error instanceof NativeError && error.code === 'USER_ACTIVE'
      if (desktop !== 'windows' && !skipped) return
      const watch = forClient(agent, client)
      watch.skipped ||= skipped
      watch.checkDesktop = desktop === 'windows'
    },
  }
}
