/**
 * Lets a root Session use the local machine and the Build box, as a Host plugin acting for a person does before the
 * model picks one. The record is written without contacting a host.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-exec-host-policy'

/** Cordis plugin name. */
export const name = 'snapshot-allow-hosts'

/** The service that records the hosts. */
export const inject = ['execHostPolicy']

/**
 * Record both machines on one root Session when its Agent is created; a child inherits them from its parent.
 * @param ctx - fixture context owning the listener.
 */
export function apply(ctx: Context): void {
  const cwd = `${process.cwd()}/build`
  ctx.on('agent/created', ({ agent, source }) => {
    if (source !== 'startup' || agent.session.header.parentSession !== undefined) return undefined
    ctx.execHostPolicy.setAllowedHosts(agent.session, [{ kind: 'local' }, { kind: 'exec-host', id: 'build', cwd }])
    return undefined
  })
}
