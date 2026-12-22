/** Desktop installation admission and task inspection for the shared Web Host. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-client-connection'

/**
 * Work interrupted by stopping the Host: a generating or tool-running
 * agent (including subagents and turns waiting for approval), queued inbox
 * messages, or a running or stopping background job.
 * @param liveAgents - Current agent roster.
 * @param jobs - Job registry queried for the global roster and each agent's own jobs.
 * @returns Session work takes precedence over background jobs. Null means idle.
 */
export function desktopActiveWork(liveAgents: ReturnType<Context['agents']['list']>, jobs: Context['jobs']): 'session' | 'background' | null {
  if (liveAgents.some(agent => agent.status === 'running'
    || agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0)) return 'session'
  const background = [undefined, ...liveAgents].some(agent => jobs.list(agent?.id)
    .some(job => job.status === 'running' || job.status === 'stopping'))
  return background ? 'background' : null
}

const REQUEST_DRAIN_MS = 2_000
const IDLE_GRACE_MS = 500

/**
 * Register update admission on the owning Host context.
 * @param ctx - Booted Desktop profile context; disposal removes the request listener.
 * @returns Task inspector whose lock refuses new API requests, allows bounded time for admitted requests, and rechecks work.
 */
export function installDesktopUpdateTaskControl(ctx: Context): (action: 'inspect' | 'lock' | 'unlock') => Promise<ReturnType<typeof desktopActiveWork>> {
  let locked = false
  let lockGeneration = 0
  let stopped = false
  ctx.effect(() => () => { stopped = true })
  const pendingRequests = new Set<Promise<void>>()
  ctx.on('connection/request', async (_request, response, next) => {
    if (locked) {
      response.writeHead(503)
      response.end()
      return
    }
    const finished = Promise.withResolvers<void>()
    pendingRequests.add(finished.promise)
    try { await next() }
    finally { pendingRequests.delete(finished.promise); finished.resolve() }
  })
  return async (action) => {
    if (stopped) throw new Error('desktop update: Host is stopping')
    if (action === 'unlock') { locked = false; lockGeneration++ }
    const agents = ctx.get('agents')
    const jobs = ctx.get('jobs')
    if (agents === undefined || jobs === undefined) throw new Error('desktop update: task services are unavailable')
    if (action === 'lock') {
      locked = true
      const generation = ++lockGeneration
      // A long-lived response must not consume the shell's entire IPC deadline.
      const idle = pendingRequests.size === 0
      const deadline = Promise.withResolvers<undefined>()
      const timer = setTimeout(() => { deadline.resolve(undefined) }, idle ? IDLE_GRACE_MS : REQUEST_DRAIN_MS)
      try {
        if (idle) await deadline.promise
        else await Promise.race([Promise.all(pendingRequests), deadline.promise])
      } finally {
        clearTimeout(timer)
      }
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Disposal can run while admitted requests drain.
      if (stopped) throw new Error('desktop update: Host is stopping')
      if (generation !== lockGeneration) throw new Error('desktop update: admission lock was superseded')
    }
    return desktopActiveWork(agents.list(), jobs)
  }
}
