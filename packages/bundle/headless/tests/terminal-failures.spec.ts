/** Headless exit status after parent summaries fail outside a durable terminal. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentDefaultModelConfig from '@deepseek-ai/dsh-agent-default-model'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId, SessionEvent } from '@deepseek-ai/dsh-session'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { apply, inject } from '../src/index.ts'
import { internals } from '../src/runner-internals.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const originalInternals = { ...internals }
let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  Object.assign(internals, originalInternals)
  vi.restoreAllMocks()
})

/** Streams a partial answer, then waits for cancellation. */
class StalledAdapter extends LlmAdapter {
  readonly streamed = Promise.withResolvers<undefined>()

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'partial answer' }
    this.streamed.resolve(undefined)
    await new Promise<never>((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
    })
  }
}

async function harness(adapter: LlmAdapter = new MockAdapter([
  textResponse('waiting'), textResponse('summary'), textResponse('recovered'),
])) {
  const context = new Context()
  ctx = context
  await mountAgentLoopTestDependencies(context)
  await context.use(AgentLoop, {})
  await context.use(AgentDefaultModelConfig, { provider: 'mock', model: 'mock' })
  context.llm.registerAdapter(['mock'], adapter)
  let out = ''
  let err = ''
  internals.stdout = { write: (chunk: string) => { out += chunk; return true } }
  internals.stderr = { write: (chunk: string) => { err += chunk; return true } }
  const exited = Promise.withResolvers<number>()
  context.provide('appExit', exited.resolve)
  return {
    ctx: context,
    async run(json = false, owner = context) {
      apply(owner, { task: 'delegate', json })
      return { code: await exited.promise, out, err }
    },
  }
}

function followup(parent: Agent): void {
  parent.followup(createUserMessage({ content: [{ type: 'text', text: 'child result' }], source: { kind: 'user' } }))
}

describe('headless terminal failures', () => {
  it('reports the cancelled turn when its plugin is disposed during a run', async () => {
    const adapter = new StalledAdapter()
    const test = await harness(adapter)
    // Disposal removes the plugin's own listeners before the cancelled turn closes.
    let result!: ReturnType<typeof test.run>
    const runner = test.ctx.use({
      name: 'headless-runner', inject,
      apply: (runnerCtx: Context) => { result = test.run(true, runnerCtx) },
    })
    await adapter.streamed.promise
    await runner.dispose()

    const { code, out } = await result
    expect(code).toBe(1)
    const events = out.trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
    expect(events.at(-1)).toMatchObject({
      type: 'final', text: 'partial answer', reason: { kind: 'aborted', reason: { kind: 'disposed' } },
    })
  })

  it.each([
    { failedEvent: 'turn/start', json: false },
    { failedEvent: 'turn/end', json: false },
    { failedEvent: 'turn/start', json: true },
    { failedEvent: 'turn/end', json: true },
  ] as const)('fails after a later $failedEvent cannot commit (json=$json)', async ({ failedEvent, json }) => {
    const test = await harness()
    const failures: unknown[] = []
    test.ctx.on('agent/error', ({ error }) => { failures.push(error) })
    const waitForTreeWork = vi.fn().mockImplementationOnce((parent: Agent) => {
      const append = parent.session.append.bind(parent.session)
      vi.spyOn(parent.session, 'append').mockImplementation((type, data, ...intent) => {
        if (type === failedEvent) throw new Error(`summary ${failedEvent} unavailable`)
        return Reflect.apply(append, undefined, [type, data, ...intent]) as SessionEvent
      })
      followup(parent)
      return Promise.resolve(true)
    }).mockResolvedValue(false)
    test.ctx.provide('subagents', { waitForTreeWork } as never)

    const result = await test.run(json)
    expect(failures).toHaveLength(1)
    expect(result.code).toBe(1)
    expect(result.err).toBe(`dsh: summary ${failedEvent} unavailable\n`)
    if (json) {
      const events = result.out.trim().split('\n').map(line => JSON.parse(line) as { type: string; message?: string })
      expect(events.at(-1)).toEqual({ type: 'error', message: `summary ${failedEvent} unavailable` })
      expect(events.some(event => event.type === 'final')).toBe(false)
    } else {
      expect(result.out).toBe('')
    }
  })

  it.each([false, true])('uses the durable outcome after a summary hook fails (recover=%s)', async (recover) => {
    const test = await harness()
    const waitForTreeWork = vi.fn().mockImplementationOnce((parent: Agent) => {
      const stop = test.ctx.on('agent/pre-step', () => {
        stop()
        throw new Error('summary hook failed')
      })
      followup(parent)
      return Promise.resolve(true)
    }).mockImplementationOnce((parent: Agent) => {
      if (recover) followup(parent)
      return Promise.resolve(recover)
    }).mockResolvedValue(false)
    test.ctx.provide('subagents', { waitForTreeWork } as never)

    // The failed Turn returned the first child result to next-turn; the next
    // wake runs it, then the second delivery runs in its own Turn, so neither
    // result is lost to the hook failure and the last answer is the final one.
    await expect(test.run()).resolves.toEqual(recover
      ? { code: 0, out: 'recovered\n', err: '' }
      : { code: 1, out: 'waiting\n', err: 'dsh: UNKNOWN: summary hook failed\n' })
    const [agent] = test.ctx.agents.list()
    const admitted = (agent?.session.snapshotEvents() ?? [])
      .flatMap(event => event.type === 'user/message' && event.data.source.kind === 'user' ? [event.data.content] : [])
    expect(admitted.flatMap(content => content.flatMap(block => block.type === 'text' ? [block.text] : [])))
      .toEqual(recover ? ['delegate', 'child result', 'child result'] : ['delegate'])
  })

  it.each(['turn/start', 'turn/end'] as const)('accepts a recovered summary after a missing %s', async (failedEvent) => {
    const test = await harness()
    const waitForTreeWork = vi.fn().mockImplementationOnce((parent: Agent) => {
      const append = parent.session.append.bind(parent.session)
      let failed = false
      vi.spyOn(parent.session, 'append').mockImplementation((type, data, ...intent) => {
        if (!failed && type === failedEvent) {
          failed = true
          throw new Error(`summary ${failedEvent} unavailable`)
        }
        return Reflect.apply(append, undefined, [type, data, ...intent]) as SessionEvent
      })
      followup(parent)
      return Promise.resolve(true)
    }).mockImplementationOnce((parent: Agent) => {
      followup(parent)
      return Promise.resolve(true)
    }).mockResolvedValue(false)
    test.ctx.provide('subagents', { waitForTreeWork } as never)

    await expect(test.run()).resolves.toEqual({
      code: 0,
      out: 'recovered\n',
      err: '',
    })
  })

  it('ignores a different Agent failure during root completion', async () => {
    const test = await harness()
    const { agent: other } = await test.ctx.agents.create({
      sessionId: brandString<SessionId>('other'), agentOptions: { provider: 'mock', model: 'mock' },
    })
    test.ctx.on('agent/pre-step', ({ agent }, next) => {
      if (agent === other) throw new Error('another Agent failed')
      return next()
    })
    const waitForTreeWork = vi.fn().mockImplementationOnce(async () => {
      followup(other)
      await other.whenIdle()
      return false
    }).mockResolvedValue(false)
    test.ctx.provide('subagents', { waitForTreeWork } as never)

    await expect(test.run()).resolves.toEqual({ code: 0, out: 'waiting\n', err: '' })
  })
})
