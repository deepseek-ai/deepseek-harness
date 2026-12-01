/** Desktop input and same-window Agent notices for an already scheduled model step. */
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { CuaBackend, CuaWindowRead } from '@deepseek-ai/dsh-cua'
import { NativeError } from '@deepseek-ai/dsh-cua/native-client'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Recent computer use activity or foreground actions dispatched after waiting. */
    'cua-activity': { kind: 'cua-activity'; form: 'notice'; summary: string }
  }
}

interface Watches {
  client: CuaWindowRead['client']
  pending: boolean
  parents: Map<string, string>
  apps: Map<CuaWindowRead['appHandle'], { access: CuaWindowRead['access']; windows: Map<string, string> }>
}

const Rows = z.array(z.object({
  windowId: z.string().regex(/^[1-9][0-9]{0,9}$/),
  source: z.literal('agent'),
  ageSeconds: z.number().int().nonnegative(),
}).strict())

const Desktop = z.object({
  ageSeconds: z.number().int().nonnegative().optional(),
  dispatchedAfterWait: z.array(z.object({ id: z.string(), method: z.enum(['activate', 'show']) })),
}).strict()

function elapsed(seconds: number): string {
  return seconds === 0 ? 'less than a second' : `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`
}

/** PTC ordinals count every submitted binding, including calls to tools other than CUA. */
function delayedLines(calls: z.infer<typeof Desktop>['dispatchedAfterWait'], parents: ReadonlyMap<string, string>): string[] {
  const programs = new Map<string, { ordinal: number; method: string }[]>()
  const lines: string[] = []
  for (const { id, method } of calls) {
    const parent = parents.get(id)
    const prefix = `${parent}:ptc:`
    const suffix = id.slice(prefix.length)
    if (parent === undefined || !id.startsWith(prefix) || !/^[1-9][0-9]*$/.test(suffix) || !Number.isSafeInteger(Number(suffix))) {
      lines.push(`Dispatched after waiting for user input to pause: ${method} (call ${JSON.stringify(id)}).`)
      continue
    }
    const group = programs.get(parent) ?? []
    group.push({ ordinal: Number(suffix), method })
    programs.set(parent, group)
  }
  for (const [parent, group] of programs) {
    let actions: string[]
    if (group.length <= 3) {
      actions = group.sort((a, b) => a.ordinal - b.ordinal).map(call => `#${call.ordinal} ${call.method}`)
    } else {
      const counts = new Map<string, number>()
      for (const { method } of group) counts.set(method, (counts.get(method) ?? 0) + 1)
      actions = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([method, count]) => `${method} (${count})`)
    }
    lines.push(`Program ${JSON.stringify(parent)} dispatched after waiting for user input to pause: ${actions.join(', ')}.`)
  }
  return lines
}

/**
 * Collect recent input on a naturally scheduled model step during the observing turn.
 * @param ctx - macOS provider owning the listeners.
 * @returns Observers for native operations and delivered window reads.
 */
export function watchActivity(ctx: Context): Required<Pick<CuaBackend, 'nativeCall' | 'windowRead'>> {
  const watches = new WeakMap<CuaWindowRead['agent']['session'], Watches>()
  ctx.on('session/event', (session, event) => {
    if (event.type === 'tool/ptc-dispatch' && event.data.name === 'cua' && !event.data.isError) {
      const args = event.data.arguments
      if (args && typeof args === 'object' && 'method' in args && (args.method === 'activate' || args.method === 'show')) {
        watches.get(session)?.parents.set(event.data.subCallId, event.data.parentCallId)
      }
    }
    if (event.type !== 'turn/end') return
    const watch = watches.get(session)
    watches.delete(session)
    if (watch && !watch.client.disposed) {
      void watch.client.requestCleanup('clearWindowActivity', {}).catch((error: unknown) => {
        ctx.logger.warn('Could not clear window activity at turn end: %s', error)
      })
    }
  })
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    const watch = watches.get(agent.session)
    if (decision.kind === 'reject' || !watch || watch.client.disposed) return decision
    const lines: string[] = []
    for (const [handle, { access, windows }] of watch.apps) {
      const observations = Object.fromEntries(windows)
      try {
        const result = await access.readCached(watch.client, handle, signal, authorized =>
          watch.client.request('takeWindowActivity', { appHandle: handle, observations }, authorized))
        const rows = Rows.parse(result)
        if (rows.some(row => !windows.has(row.windowId))) throw new NativeError('NATIVE_PROTOCOL', 'Unrequested window activity')
        for (const { windowId, ageSeconds } of rows) {
          lines.push(`Activity from another agent was last detected on window ${windowId}, ${elapsed(ageSeconds)} ago.`)
        }
      } catch (error) {
        if (signal.aborted) return decision
        ctx.logger.warn('Could not check recent window activity: %s', error)
      }
    }
    if (watch.pending) {
      try {
        const desktop = Desktop.parse(await watch.client.request('takeDesktopActivity', {}, signal))
        watch.pending = false
        if (desktop.ageSeconds !== undefined) lines.push(`User input was last detected on this Mac ${elapsed(desktop.ageSeconds)} ago.`)
        lines.push(...delayedLines(desktop.dispatchedAfterWait, watch.parents))
        watch.parents.clear()
      } catch (error) {
        if (signal.aborted) return decision
        ctx.logger.warn('Could not check desktop input activity: %s', error)
      }
    }
    if (!lines.length || signal.aborted || watches.get(agent.session) !== watch) return decision
    return { ...decision, messages: [...decision.messages, createUserMessage({
      source: { kind: 'cua-activity', form: 'notice', summary: 'Computer use activity update' },
      content: [{ type: 'text', text: ['<system-reminder>', ...lines, 'Your actions may have been influenced.', '</system-reminder>'].join('\n') }],
    })] }
  }, { prepend: true })

  function forConnection(agent: CuaWindowRead['agent'], client: CuaWindowRead['client']): Watches {
    let watch = watches.get(agent.session)
    if (!watch || watch.client !== client) {
      watch = { client, pending: false, parents: new Map(), apps: new Map() }
      watches.set(agent.session, watch)
    }
    return watch
  }
  return {
    nativeCall(agent, client) { forConnection(agent, client).pending = true },
    windowRead({ agent, client, access, appHandle, windowId }) {
      const watch = forConnection(agent, client)
      return (reply) => {
        const receipt = z.object({ activityObservedAt: z.string().regex(/^[0-9]{1,20}$/) }).safeParse(reply)
        if (!receipt.success) return
        const windows = watch.apps.get(appHandle)?.windows
        const since = receipt.data.activityObservedAt
        if (windows) {
          const previous = windows.get(windowId)
          if (!previous || BigInt(since) > BigInt(previous)) windows.set(windowId, since)
        } else watch.apps.set(appHandle, { access, windows: new Map([[windowId, since]]) })
      }
    },
  }
}
