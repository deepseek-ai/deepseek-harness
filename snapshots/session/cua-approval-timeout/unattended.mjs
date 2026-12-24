/** Leave both requests unanswered until the Host cancels them. */
import { once } from 'node:events'
import { prepareFixture } from '../cua-ptc-scoped/consent-fixture.mjs'

export const name = 'cua-unattended'
export const inject = ['userQuestions']

/** Use the real question timeout while simulating an absent user. */
export async function apply(ctx) {
  await prepareFixture(ctx)
  ctx.on('user-questions/request', async ({ signal }) => {
    await once(signal, 'abort')
    throw signal.reason
  })
}
