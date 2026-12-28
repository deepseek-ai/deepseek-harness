/** Choose a historical permission bundle through the public service that wrote selection origins. */
export const name = 'survey-permissions'

/** The legacy service pins the initial bundle before the client picks one. */
export const inject = ['permissionPresets']

/**
 * Switch a newly created Session to read-only through the release's setter.
 * @param ctx - published Host.
 */
export function apply(ctx) {
  ctx.on('session/created', session => { ctx.permissionPresets.set(session, 'read-only') })
}
