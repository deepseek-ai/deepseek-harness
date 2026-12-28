/** Perform local UI actions through the npm Host services between two survey turns. */
import assert from 'node:assert/strict'

/** Historical client adapter used by the recording profile only. */
export const name = 'survey-feedback'

/** Dependencies used to act on the first reply without writing to the Session directly. */
export const inject = ['agents', 'actionCards', 'messageFeedback', 'sessionFeedback', 'workspaceRegistry']

/**
 * Attach the Session to a workspace, rate the answer, undo the rating and dismiss its proposal.
 * @param ctx - historical Host.
 */
export function apply(ctx) {
  ctx.on('agent/pre-step', async ({ agent, turn, step }, next) => {
    const sessionId = agent.session.id
    if (turn === 1 && step === 1) {
      const workspace = await ctx.workspaceRegistry.create(process.cwd())
      await workspace.attachSession(sessionId)
    }
    if (turn === 2 && step === 1) {
      const cards = ctx.actionCards.view(agent.session)
      const [messageId] = Object.keys(cards.proposals)
      assert(messageId, 'No actionable survey page')
      assert((await ctx.sessionFeedback.record({ sessionId, text: 'Clear survey summary' })).ok)
      const added = await ctx.messageFeedback.put({ sessionId, messageId, ifVersion: null, rating: 'positive' })
      assert(added.ok, 'Cannot rate the survey answer')
      assert((await ctx.messageFeedback.delete({ sessionId, messageId, ifVersion: added.value.version })).ok)
      const result = await ctx.actionCards.act(agent, messageId, 'dismiss')
      assert.equal(result.status, 'settled')
    }
    return next()
  })
}
