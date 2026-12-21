/** Lets each snapshot Session use this machine and the Build box, so its model is offered the host tools. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-exec-host-policy'

/** Cordis plugin name. */
export const name = 'snapshot-allow-hosts'

/** The service that records the hosts. */
export const inject = ['execHostPolicy']

/**
 * Record both machines on each Session when its Agent is created, as a Host plugin that acts for a person does.
 * No host is contacted.
 * @param ctx - fixture context owning the listener.
 */
export function apply(ctx: Context): void {
  ctx.on('agent/created', ({ agent, source }) => {
    if (source !== 'startup') return undefined
    ctx.execHostPolicy.setAllowedHosts(agent.session, [{ kind: 'local' }, { kind: 'exec-host', id: 'build', cwd: '/srv/build' }])
    return undefined
  })
}
