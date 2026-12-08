/** Scripted human answers and persistent denial revocation in the recorded CUA scenario. */
import { join } from 'node:path'
import { startFixtureHost } from './fixture-host.mjs'
import { installCuaBridge } from './bridge-fixture.mjs'
export const name = 'cua-permission-fixture'
export const inject = ['userQuestions', 'cuaAccess', 'tools', 'agents', 'sessionData']

/** Supply external human decisions while retaining the real permission policy and tool pipeline. */
export async function apply(ctx) {
  const entry = process.env.DSH_EXAMPLE_MODE === 'lib' ? 'lib/index.js' : 'src/index.ts'
  const [{ buildSessionHeader }, { ArraySessionData }] = await Promise.all([
    import(new URL(`../../../packages/core/session/${entry}`, import.meta.url).href),
    import(new URL(`../../../packages/core/session-data/${entry}`, import.meta.url).href),
  ])
  await installCuaBridge(ctx)
  const close = await startFixtureHost(join(process.cwd(), 'native-helper.mjs'))
  ctx.effect(() => close)
  let denyRevocable = false
  const choiceFor = (question) => {
    if (question.question.includes('Denied Fixture')) return 'Deny'
    if (denyRevocable && question.question.includes('Revocable Fixture')) return 'Always deny'
    return 'Allow for this session'
  }
  ctx.on('user-questions/request', async (request) => ({ answers: request.questions.map(question => ({
    id: question.id,
    selected: [choiceFor(question)],
  })) }))
  ctx.on('tools/post-execute', async (execution, _result, next) => {
    const decision = await next()
    if (!denyRevocable && execution.name === 'cua' && execution.arguments.method === 'getApp'
      && execution.arguments.params.selector === 'Revocable Fixture') {
      denyRevocable = true
      const data = new ArraySessionData({
        header: buildSessionHeader('cua-native-always-deny'),
        events: [],
        inheritedEventCount: 0,
        repaired: false,
        repairs: [],
      }, ctx.sessionData)
      const other = await ctx.agents.createFromData(data, { mode: 'create' })
      try {
        await ctx.tools.execute({
          agent: other.agent,
          signal: new AbortController().signal,
          calls: [{ type: 'tool-call', id: 'cua-revoke-other', name: 'cua',
            arguments: JSON.stringify({ method: 'getApp', params: { selector: 'Revocable Fixture' } }) }],
        })
      } finally {
        await other.dispose()
      }
    }
    return decision
  })
}
