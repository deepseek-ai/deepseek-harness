/** Record the window operations that the application cast observes for each Agent. */
import { writeFile } from 'node:fs/promises'

/** @param ctx Scenario context. @param config Output under the isolated DSH home. */
export function apply(ctx, config) {
  ctx.on('agent/created', ({ agent }) => {
    const selections = []
    const finished = []
    agent.ctx.on('cua/operation-dispatched', (event) => {
      if (event.sessionId !== agent.id || event.target?.windowId === undefined) return
      selections.push({ appName: event.target.appName, windowId: event.target.windowId })
      finished.push(event.finished)
    })
    agent.ctx.on('agent/turn-stopping', async () => {
      await Promise.all(finished)
      await writeFile(config.path, JSON.stringify({ selections }))
    })
  })
}
