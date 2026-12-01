/** Anthropic message threads across the requests of one Session. */

import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Message } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as PiAi from '../src/index.ts'
import { assemble } from './assemble.ts'
import { anthropicTextEvents, closeMockServers, mockServer } from './mock-server.ts'

afterEach(async () => {
  await closeMockServers()
  vi.unstubAllEnvs()
})

const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })

/** The scripted replies carry the message id `msg_1` and the model id `m`, which a thread records only for the requested model. */
async function route(url: string, compat?: Record<string, unknown>): Promise<Context> {
  vi.stubEnv('THREAD_GATEWAY_KEY', 'thread-key')
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(PiAi, { providers: { 'thread-gateway': {
    apiKeyEnv: 'THREAD_GATEWAY_KEY',
    api: 'anthropic-messages',
    baseURL: url,
    models: [{ id: 'm' }],
    ...compat === undefined ? {} : { compat },
  } } })
  return ctx
}

/** pi-ai keeps thread state per Session id for the whole process, so each case uses its own id. */
function turn(ctx: Context, session: string, messages: Message[]) {
  return assemble(ctx, {
    provider: 'thread-gateway', model: 'm', sessionId: brandString<SessionId>(session), system: 'rules', messages,
  })
}

it('sends only the new messages once a declared route has answered the Session', async () => {
  const server = await mockServer([{ events: anthropicTextEvents }, { events: anthropicTextEvents }])
  const ctx = await route(server.url, { supportsMessageThreads: true })

  const first = await turn(ctx, 'thread-continue', [user('one')])
  await turn(ctx, 'thread-continue', [user('one'), first.message, user('two')])

  expect(server.requests[0]).toMatchObject({
    thread: { type: 'create' },
    system: [{ type: 'text', text: 'rules' }],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'one' }] }],
  })
  expect(server.requests[1]).toMatchObject({
    thread: { type: 'continue', previous_message_id: 'msg_1' },
    messages: [{ role: 'user', content: [{ type: 'text', text: 'two' }] }],
  })
  expect(server.requests[1]).not.toHaveProperty('system')
  expect(server.headers.map(headers => headers['anthropic-beta'])).toEqual([
    'message-threads-2026-08-12', 'message-threads-2026-08-12',
  ])
})

it('sends the whole conversation again when earlier history differs from the answered request', async () => {
  const server = await mockServer([{ events: anthropicTextEvents }, { events: anthropicTextEvents }])
  const ctx = await route(server.url, { supportsMessageThreads: true })

  const first = await turn(ctx, 'thread-rewritten', [user('one')])
  await turn(ctx, 'thread-rewritten', [user('summary of one'), first.message, user('two')])

  expect(server.requests[1]).toMatchObject({
    thread: { type: 'create' },
    system: [{ type: 'text', text: 'rules' }],
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'summary of one' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
      { role: 'user', content: [{ type: 'text', text: 'two' }] },
    ],
  })
})

it('sends whole requests without a thread on a route outside api.anthropic.com that declares none', async () => {
  const server = await mockServer([{ events: anthropicTextEvents }, { events: anthropicTextEvents }])
  const ctx = await route(server.url)

  const first = await turn(ctx, 'thread-undeclared', [user('one')])
  await turn(ctx, 'thread-undeclared', [user('one'), first.message, user('two')])

  expect(server.requests[1]).not.toHaveProperty('thread')
  expect(server.requests[1]).toMatchObject({ messages: [{ role: 'user' }, { role: 'assistant' }, { role: 'user' }] })
  expect(server.headers.map(headers => headers['anthropic-beta'])).toEqual([undefined, undefined])
})
