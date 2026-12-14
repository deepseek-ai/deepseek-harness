/** Append each plugin fiber's status changes to a file, so a test can tell which plugins a configuration reload restarted. */
import { appendFileSync } from 'node:fs'

export const name = 'fiber-status-observer'
export const inject = ['loader']

export function apply(ctx, config) {
  ctx.on('internal/status', (fiber) => {
    appendFileSync(config.output, `${JSON.stringify({ name: fiber.name, state: fiber.state })}\n`)
  })
}
