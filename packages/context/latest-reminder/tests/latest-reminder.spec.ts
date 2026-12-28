import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk, UserMessage } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as latestReminder from '@deepseek-ai/dsh-latest-reminder'
import type { Config } from '@deepseek-ai/dsh-latest-reminder'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'latest-reminder-test': { kind: 'latest-reminder-test' }
  }
}

/** Tuesday in UTC and already Wednesday in Asia/Shanghai. */
const NOW = Date.parse('2026-07-14T23:30:00.000Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function harness(config: Config, script: ConstructorParameters<typeof MockAdapter>[0]) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const fiber = await ctx.plugin(latestReminder, config)
  const agent = await createTestAgent(ctx, brandString<SessionId>('reminder'), { provider: 'mock', model: 'mock' })
  return { ctx, adapter, agent, fiber }
}

function userInput(text: string, clientTimeZone?: string): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: clientTimeZone === undefined ? { kind: 'user' } : { kind: 'user', rpcId: text, clientTimeZone } as never,
  })
}

async function send(agent: Agent, message: UserMessage): Promise<void> {
  agent.followup(message)
  await agent.whenIdle()
}

/** Reminder lines the Session recorded, in order. */
function recorded(agent: Agent): string[] {
  return agent.session.snapshotEvents().flatMap((event) => {
    if (event.type !== 'user/message') return []
    const source = event.data.source
    return source.kind === 'latest-reminder' && source.form === 'snapshot' ? source.sections.map(section => section.text) : []
  })
}

/** Text blocks of the user-role messages one request carried, in order. */
function userTexts(request: GenerateOptions | undefined): string[] {
  return (request?.messages ?? []).flatMap(message => message.role === 'user'
    ? message.content.flatMap(block => block.type === 'text' ? [block.text] : [])
    : [])
}

describe('latest-reminder', () => {
  it('appends one framed line behind the user input and records it under its own source', async () => {
    const { adapter, agent } = await harness({ language: 'zh', timeZone: 'UTC' }, [textResponse('ok')])

    await send(agent, userInput('今天几号？'))

    expect(userTexts(adapter.requests[0])).toEqual([
      '今天几号？',
      '<system-reminder>\n2026-07-14,星期二,,Web,中文\n</system-reminder>',
    ])
    const events = agent.session.snapshotEvents().filter(event => event.type === 'user/message')
    expect(events.map(event => event.data.source)).toEqual([
      { kind: 'user' },
      { kind: 'latest-reminder', form: 'snapshot', sections: [{ name: 'latest-reminder', text: '2026-07-14,星期二,,Web,中文' }] },
    ])
  })

  it('reports the calendar date of the browser zone the input carries', async () => {
    const { agent } = await harness({ language: 'en', timeZone: 'UTC' }, [textResponse('ok')])

    await send(agent, userInput('what day is it?', 'Asia/Shanghai'))

    expect(recorded(agent)).toEqual(['2026-07-15,Wednesday,,Web,English'])
  })

  it('follows the zone of the latest input when one step admits several', async () => {
    const { ctx, agent } = await harness({ language: 'en', timeZone: 'UTC' }, [textResponse('ok')])
    ctx.on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      if (decision.kind === 'reject') return decision
      return { ...decision, messages: [userInput('first', 'Asia/Shanghai'), userInput('second', 'America/Los_Angeles')] }
    })

    await send(agent, userInput('queued'))

    expect(recorded(agent)).toEqual(['2026-07-14,Tuesday,,Web,English'])
  })

  it('adds a line for every turn and none for a tool-result step', async () => {
    const script: StreamChunk[][] = [toolCallResponse('call-1', 'echo', { text: 'hi' }), textResponse('done'), textResponse('again')]
    const { ctx, adapter, agent } = await harness({ language: 'de', timeZone: 'Europe/Berlin' }, script)
    ctx.tools.register(defineContentToolFixture({
      name: 'echo',
      description: 'echo',
      parameters: { text: { type: 'string', required: true } },
      execute: ({ text }) => Promise.resolve([{ type: 'text', text }]),
    }))

    await send(agent, userInput('first'))
    vi.setSystemTime(NOW + 24 * 60 * 60 * 1000)
    await send(agent, userInput('second'))

    expect(adapter.requests).toHaveLength(3)
    expect(recorded(agent)).toEqual(['2026-07-15,Mittwoch,,Web,Deutsch', '2026-07-16,Donnerstag,,Web,Deutsch'])
  })

  it('adds nothing when no entering message comes from a person', async () => {
    const { adapter, agent } = await harness({ language: 'en', timeZone: 'UTC' }, [textResponse('ok')])

    await send(agent, createUserMessage({ content: [{ type: 'text', text: 'wake' }], source: { kind: 'latest-reminder-test' } }))

    expect(adapter.requests).toHaveLength(1)
    expect(recorded(agent)).toEqual([])
  })

  it('leaves a rejected step and a cancelled step unchanged', async () => {
    const { ctx, adapter, agent } = await harness({ language: 'en', timeZone: 'UTC' }, [textResponse('ok')])
    const stop = ctx.on('agent/pre-step', () => Promise.resolve({ kind: 'reject' as const }))
    await send(agent, userInput('blocked'))
    stop()
    const cancel = ctx.on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      agent.cancel({ kind: 'user' })
      return decision
    })
    await send(agent, userInput('cancelled'))
    cancel()

    expect(adapter.requests).toHaveLength(0)
    expect(recorded(agent)).toEqual([])
  })

  it('uses the Host process language and zone when the row configures neither', async () => {
    const host = new Intl.DateTimeFormat().resolvedOptions()
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...host, locale: 'ja-JP', timeZone: 'Asia/Tokyo' })
    const { agent } = await harness({}, [textResponse('ok')])

    await send(agent, userInput('こんにちは'))

    expect(recorded(agent)).toEqual(['2026-07-15,水曜日,,Web,日本語'])
  })

  it('rejects a zone the platform does not know and a language without an entry at load', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx)

    await expect(Promise.resolve(ctx.plugin(latestReminder, { timeZone: 'Mars/Olympus' }))).rejects.toMatchObject({
      name: 'HarnessError',
      code: 'LATEST_REMINDER_INVALID_CONFIG',
      message: 'latest-reminder: invalid IANA timeZone "Mars/Olympus"',
      cause: expect.any(RangeError) as RangeError,
    })
    await expect(Promise.resolve(ctx.plugin(latestReminder, { language: 'ko' as never }))).rejects.toThrow()
  })

  it('stops adding lines once the plugin is disposed', async () => {
    const { adapter, agent, fiber } = await harness({ language: 'en', timeZone: 'UTC' }, [textResponse('one'), textResponse('two')])

    await send(agent, userInput('first'))
    await fiber.dispose()
    await send(agent, userInput('second'))

    expect(recorded(agent)).toEqual(['2026-07-14,Tuesday,,Web,English'])
    expect(userTexts(adapter.requests[1]).at(-1)).toBe('second')
  })
})
