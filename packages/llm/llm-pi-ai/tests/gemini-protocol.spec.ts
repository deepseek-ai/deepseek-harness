/** A hand-declared route can speak the Gemini API protocol. */

import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createMessage } from '@deepseek-ai/dsh-llm'
import type { ReasoningEffortId, ToolCallId } from '@deepseek-ai/dsh-llm'
import * as PiAi from '../src/index.ts'
import type { PiAiModelProfile } from '../src/catalog.ts'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer } from './mock-server.ts'

afterEach(async () => {
  await closeMockServers()
  vi.unstubAllEnvs()
})

/** One complete Gemini stream reply carrying `parts`. */
function reply(parts: Record<string, unknown>[]): { events: string[] } {
  return { events: [JSON.stringify({
    candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 4 },
  })] }
}

async function gateway(url: string, models: PiAiModelProfile[] = [{ id: 'gemini-test' }]): Promise<Context> {
  vi.stubEnv('GEMINI_GATEWAY_KEY', 'gemini-key')
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(PiAi, { providers: { 'gemini-gateway': {
    apiKeyEnv: 'GEMINI_GATEWAY_KEY',
    api: 'google-generative-ai',
    baseURL: `${url}/v1beta`,
    models,
  } } })
  return ctx
}

it('streams a hand-declared Gemini route from its configured endpoint', async () => {
  const server = await mockServer([reply([{ text: 'hello' }])])
  const ctx = await gateway(server.url)

  const result = await assemble(ctx, {
    provider: 'gemini-gateway',
    model: 'gemini-test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  })

  expect(result.finish).toEqual({ kind: 'stop' })
  expect(result.message.content).toEqual([{ type: 'text', text: 'hello' }])
  expect(server.paths).toEqual(['/v1beta/models/gemini-test:streamGenerateContent?alt=sse'])
  expect(server.headers[0]?.['x-goog-api-key']).toBe('gemini-key')
})

it('returns a Gemini function call and replays it with its result', async () => {
  const server = await mockServer([
    reply([{ functionCall: { name: 'count', args: { value: 2 } }, thoughtSignature: 'c2ln' }]),
    reply([{ text: 'two' }]),
  ])
  const ctx = await gateway(server.url)
  const tools = [{ name: 'count', description: 'Count', parameters: { type: 'object', properties: { value: { type: 'number' } } } }]
  const user = { role: 'user' as const, content: [{ type: 'text' as const, text: 'count' }] }

  const call = await assemble(ctx, { provider: 'gemini-gateway', model: 'gemini-test', tools, messages: [user] })
  const [block] = call.message.content
  if (block?.type !== 'tool-call') throw new Error('expected a tool call')
  expect(call.finish).toEqual({ kind: 'tool-calls' })
  expect(block).toMatchObject({ name: 'count', arguments: '{"value":2}' })
  expect(server.requests[0]).toMatchObject({ tools: [{ functionDeclarations: [{ name: 'count' }] }] })

  const answer = await assemble(ctx, {
    provider: 'gemini-gateway',
    model: 'gemini-test',
    tools,
    messages: [user, call.message, createMessage({
      role: 'tool', source: { kind: 'tool', callId: block.id }, toolCallId: block.id, content: [{ type: 'text', text: '2' }],
    })],
  })
  expect(answer.message.content).toEqual([{ type: 'text', text: 'two' }])
  expect(server.requests[1]).toMatchObject({ contents: [
    { role: 'user' },
    { role: 'model', parts: [{ functionCall: { name: 'count', args: { value: 2 } }, thoughtSignature: 'c2ln' }] },
    { role: 'user', parts: [{ functionResponse: { name: 'count' } }] },
  ] })
})

it('sends the xhigh level to a Gemini model that takes thinking levels', async () => {
  const server = await mockServer([reply([{ text: 'done' }])])
  const ctx = await gateway(server.url, [{ id: 'gemini-4-hydrogen', reasoningEfforts: { high: 'high', xhigh: 'xhigh' } }])

  const result = await assemble(ctx, {
    provider: 'gemini-gateway',
    model: 'gemini-4-hydrogen',
    reasoningEffort: brandString<ReasoningEffortId>('xhigh'),
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  })

  expect(result.finish).toEqual({ kind: 'stop' })
  expect(server.requests[0]).toMatchObject({ generationConfig: { thinkingConfig: { thinkingLevel: 'XHIGH' } } })
})

it.each([
  {
    title: 'a budget and no tool call ids unless configured',
    compat: {},
    thinkingConfig: { includeThoughts: true, thinkingBudget: expect.any(Number) as number },
    ids: [undefined, undefined],
  },
  {
    title: 'the configured level and tool call ids',
    compat: { thinkingConfig: 'level', requiresToolCallId: true },
    thinkingConfig: { includeThoughts: true, thinkingLevel: 'HIGH' },
    ids: ['call_1', 'call_1'],
  },
] as const)('sends a Gemini id without a version $title', async ({ compat, thinkingConfig, ids }) => {
  const server = await mockServer([reply([{ text: 'two' }])])
  const ctx = await gateway(server.url, [{ id: 'gemini-helium', reasoningEfforts: { high: 'high' }, compat }])
  const callId = brandString<ToolCallId>('call_1')

  const result = await assemble(ctx, {
    provider: 'gemini-gateway',
    model: 'gemini-helium',
    reasoningEffort: brandString<ReasoningEffortId>('high'),
    tools: [{ name: 'count', description: 'Count', parameters: { type: 'object', properties: {} } }],
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'count' }] },
      createMessage({
        role: 'assistant', source: { kind: 'model', provider: 'gemini-gateway', model: 'gemini-helium' },
        content: [{ type: 'tool-call', id: callId, name: 'count', arguments: '{}' }],
      }),
      createMessage({
        role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, content: [{ type: 'text', text: '2' }],
      }),
    ],
  })

  expect(result.finish).toEqual({ kind: 'stop' })
  const request = server.requests[0] as {
    generationConfig: { thinkingConfig: unknown }
    contents: { parts: { functionCall?: { id?: string }; functionResponse?: { id?: string } }[] }[]
  }
  expect(request.generationConfig.thinkingConfig).toEqual(thinkingConfig)
  const parts = request.contents.flatMap(content => content.parts)
  expect([
    parts.find(part => part.functionCall !== undefined)?.functionCall?.id,
    parts.find(part => part.functionResponse !== undefined)?.functionResponse?.id,
  ]).toEqual(ids)
})
