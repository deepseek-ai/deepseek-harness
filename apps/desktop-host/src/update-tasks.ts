/** Desktop installation admission and task inspection for the shared Web Host. */

import type { IncomingMessage } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-client-connection'

/**
 * Whether stopping the Host now would interrupt work: a generating or tool-running
 * agent (including subagents and turns waiting for approval), queued inbox
 * messages, or a running or stopping background job.
 * @param liveAgents - Current agent roster.
 * @param jobs - Job registry queried for the global roster and each agent's own jobs.
 * @returns true when any of those conditions holds.
 */
export function hasDesktopActiveTasks(liveAgents: ReturnType<Context['agents']['list']>, jobs: Context['jobs']): boolean {
  return liveAgents.some(agent => agent.status === 'running'
    || agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0)
    || [undefined, ...liveAgents].some(agent => jobs.list(agent?.id)
      .some(job => job.status === 'running' || job.status === 'stopping'))
}

// Leave time for the Host to answer before the shell's 10 s control deadline.
const REQUEST_DRAIN_MS = 5_000

/**
 * Register update admission on the owning Host context.
 * @param ctx - Booted Desktop profile context; disposal removes the request listener.
 * @returns Task inspector that reports pending requests after five seconds unless interruption was approved.
 */
export function installDesktopUpdateTaskControl(ctx: Context): (action: 'inspect' | 'lock' | 'lock-approved' | 'unlock') => Promise<boolean | 'pending'> {
  let locked = false
  let lockGeneration = 0
  let stopped = false
  ctx.effect(() => () => { stopped = true })
  const pendingRequests = new Set<IncomingMessage>()
  let drained: (() => void) | undefined
  const release = (request: IncomingMessage): void => {
    pendingRequests.delete(request)
    if (pendingRequests.size === 0) drained?.()
  }
  ctx.on('connection/event-stream', release)
  ctx.on('connection/request', async (request, response, next) => {
    if (locked) {
      response.writeHead(503)
      response.end()
      return
    }
    pendingRequests.add(request)
    try { await next() }
    finally { release(request) }
  })
  return async (action) => {
    if (stopped) throw new Error('desktop update: Host is stopping')
    if (action === 'unlock') { locked = false; lockGeneration++; drained?.() }
    const agents = ctx.get('agents')
    const jobs = ctx.get('jobs')
    if (agents === undefined || jobs === undefined) throw new Error('desktop update: task services are unavailable')
    if (action === 'lock-approved') locked = true
    if (action === 'lock') {
      locked = true
      const generation = ++lockGeneration
      if (pendingRequests.size > 0) {
        const wait = Promise.withResolvers<void>()
        drained = wait.resolve
        const timer = setTimeout(wait.resolve, REQUEST_DRAIN_MS)
        try { await wait.promise }
        finally {
          clearTimeout(timer)
          if (drained === wait.resolve) drained = undefined
        }
      }
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Disposal can run while admitted requests drain.
      if (stopped) throw new Error('desktop update: Host is stopping')
      if (generation !== lockGeneration) throw new Error('desktop update: admission lock was superseded')
      if (pendingRequests.size > 0) return 'pending'
    }
    return hasDesktopActiveTasks(agents.list(), jobs)
  }
}
