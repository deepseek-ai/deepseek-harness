/** Fork an idle Session with the historical Session Controller before admitting SDK requests. */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** The adapter owns no Session storage. */
export const name = 'survey-branch'

/** Wait for the controller that reads the original process's published source. */
export const inject = ['sessionController', 'sessionQuery']

/**
 * Use the released fork API to choose the inherited prefix and branch identity.
 * @param ctx - private recording application.
 * @param config - one completed source Session and the requested branch operation.
 */
export async function apply(ctx, { branch, sessionId }) {
  let result
  if (branch === 'fork') {
    result = await ctx.sessionController.fork({ sessionId })
  } else if (branch === 'side') {
    result = await ctx.sidechat.fork({ sessionId })
  } else {
    assert.equal(branch, 'rewind')
    result = await ctx.sessionController.forkSession(sessionId, async source => {
      const events = await source.data.readEvents(0, source.persistedEventCount)
      const target = events.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
      assert(target?.data.id, 'Expected a user message to retract')
      return {
        cut: { kind: 'message-before', messageId: target.data.id },
        meta: { origin: 'rewind', parentSession: sessionId },
      }
    })
  }
  await writeFile(join(process.env.HOME, 'branch.id'), result.sessionId)
  ctx.provide('surveyBranch', {})
}
