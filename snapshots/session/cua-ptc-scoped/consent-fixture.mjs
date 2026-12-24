/** Own the bridge module and private native substitute; the replay owns its AX-failure markers through finally. */
import { chmod, copyFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { startFixtureHost } from '../cua-native-scoped/fixture-host.mjs'
import { installCuaBridge } from '../cua-native-scoped/bridge-fixture.mjs'
export const name = 'cua-ptc-fixture'
export const inject = ['userQuestions']

/** Prepare the helper and retire its service before removing the private executable. */
export async function prepareFixture(ctx) {
  await installCuaBridge(ctx)
  const helper = join(process.cwd(), 'native-helper.mjs')
  await copyFile(new URL('../cua-native-scoped/workspace/native-helper.mjs', import.meta.url), helper)
  await chmod(helper, 0o700)
  const close = await startFixtureHost(helper)
  ctx.effect(() => async () => {
    try { await close() } finally { await unlink(helper) }
  })
}

/** Accept the session prompts for the recorded programs. */
export async function apply(ctx) {
  await prepareFixture(ctx)
  ctx.on('user-questions/request', async request => ({ answers: request.questions.map(question => ({
    id: question.id, selected: ['Allow for this session'],
  })) }))
}
