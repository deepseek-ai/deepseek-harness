/** Registers a host with no execution daemon for the list_host snapshot. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-environment'

/** Cordis plugin name. */
export const name = 'snapshot-build-environment'

/** Environment registry that receives the fixture registration. */
export const inject = ['environments']

/**
 * Register the Build box without a connection endpoint.
 * @param ctx - fixture context owning the registration.
 */
export function apply(ctx: Context): void {
  const handle = ctx.environments.handle('build')
  ctx.effect(() => ctx.environments.register({ handle, displayName: 'Build box' }, {
    open: () => Promise.reject(new Error('list_host must not open a host connection')),
  }))
}
