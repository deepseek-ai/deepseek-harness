/** Capability-driven transcript updates through the real pi-ai serializers and shared runtime. */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createAssistantMessage, createDeveloperMessage, createMessage, createUserMessage, type ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, ToolSchema, ToolUpdate } from '@deepseek-ai/dsh-llm'
import * as LlmPiAi from '@deepseek-ai/dsh-llm-pi-ai'
import type { Api, Model } from '@earendil-works/pi-ai'
import type { PiAiCompatProfile } from '../src/catalog.ts'
import { resolveProfiles } from '../src/config.ts'
import { memoryAuth } from './auth-double.ts'
import { conversationUpdates } from '../src/models.ts'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer } from './mock-server.ts'

const baseline: ToolSchema = { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } }
const added: ToolSchema = { name: 'search', description: 'Search files', parameters: { type: 'object', properties: {} } }
const system = (...texts: string[]) => createMessage({ role: 'system', source: { kind: 'system-prompt' }, content: texts.map(text => ({ type: 'text', text })) })
const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })

function model(api: Api, compat?: Model<Api>['compat']): Model<Api> {
  return {
    id: 'fixture', name: 'Fixture', provider: 'fixture', api, baseUrl: 'https://example.invalid',
    reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 10000, maxTokens: 1000, ...compat === undefined ? {} : { compat },
  }
}

describe('conversation capability mapping', () => {
  it.each<{ api: Api; compat: Model<Api>['compat']; toolUpdate?: ToolUpdate }>([
    { api: 'openai-completions', compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolAdditions: true }, toolUpdate: 'addition-only' },
    { api: 'anthropic-messages', compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true }, toolUpdate: 'in-history' },
    ...['openai-responses', 'azure-openai-responses', 'openai-codex-responses'].flatMap(api => [
      { api, compat: { supportsMidConvoSystemMessages: true, supportsAdditionalTools: true }, toolUpdate: 'addition-only' as const },
      { api, compat: { supportsMidConvoSystemMessages: true, supportsToolSearch: true }, toolUpdate: 'addition-only' as const },
    ]),
    { api: 'mistral-conversations', compat: { supportsMidConvoSystemMessages: true } },
    { api: 'openai-completions', compat: { supportsMidConvoSystemMessages: true } },
    { api: 'anthropic-messages', compat: { supportsMidConvoSystemMessages: true } },
    { api: 'openai-responses', compat: { supportsMidConvoSystemMessages: true } },
  ])('maps $api capabilities $compat', ({ api, compat, toolUpdate }) => {
    expect(conversationUpdates(model(api, compat))).toEqual({
      systemPromptUpdate: 'in-history', ...toolUpdate === undefined ? {} : { toolUpdate },
    })
  })

  it.each([
    undefined, {}, { supportsMidConvoSystemMessages: false, supportsMidConvoToolAdditions: true },
    { supportsMidConvoToolChanges: true }, { supportsAdditionalTools: true },
  ])('does not enable updates without system support: %j', (compat) => {
    expect(conversationUpdates(model('openai-completions', compat))).toEqual({})
  })
})

afterEach(closeMockServers)

async function send(
  provider: string, modelId: string, options: Omit<GenerateOptions, 'provider' | 'model'>, apiKey = 'fixture-key', compat?: PiAiCompatProfile,
) {
  const server = await mockServer([{ status: 401, body: JSON.stringify({ error: { message: 'fixture rejection' } }) }])
  const ctx = new Context()
  const runtime = ctx.plugin(LlmRuntime)
  try {
    await runtime
    // The serializer requires an API key even though the local server does not authenticate.
    const adapter = new LlmPiAi.PiAiAdapter({
      profiles: () => resolveProfiles({ [provider]: {
        baseURL: server.url, apiKeyEnv: 'PI_CONVERSATION_TEST_KEY', transport: 'sse', ...compat === undefined ? {} : { compat },
      } }),
      resolveApiKey: () => Promise.resolve(apiKey),
      auth: memoryAuth(),
    })
    // Use the runtime's own tool projection with this explicitly authenticated adapter.
    const dispose = ctx.llm.registerAdapter([provider], adapter)
    try {
      const result = await assemble(ctx, { provider, model: modelId, ...options })
      return { result, requests: server.requests, paths: server.paths }
    } finally { dispose() }
  } finally { await runtime.dispose() }
}

const addition = () => createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [
  { type: 'text', text: 'Instruction one.' }, { type: 'text', text: 'Instruction two.' },
  { type: 'tool-addition', toolName: added.name },
] })

describe('serialized conversation updates', () => {
  it('retains catalog OpenAI effort in replay while changing the next effort', async () => {
    const item = { type: 'message', id: 'message_effort', role: 'assistant', content: [{ type: 'output_text', text: 'reply', annotations: [] }] }
    const events = [
      JSON.stringify({ type: 'response.created', response: { id: 'response_effort' } }),
      JSON.stringify({ type: 'response.output_item.added', output_index: 0, item }),
      JSON.stringify({ type: 'response.output_item.done', output_index: 0, item }),
      JSON.stringify({ type: 'response.completed', response: {
        id: 'response_effort', status: 'completed', output: [item], usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
      } }),
    ]
    const server = await mockServer([{ events }, { events }])
    const ctx = new Context()
    try {
      await ctx.plugin(LlmRuntime)
      const adapter = new LlmPiAi.PiAiAdapter({
        profiles: () => resolveProfiles({ openai: { baseURL: server.url, transport: 'sse' } }),
        resolveApiKey: () => Promise.resolve('sk-fixture-key'),
        auth: memoryAuth(),
      })
      ctx.effect(() => ctx.llm.registerAdapter(['openai'], adapter))
      const first = await assemble(ctx, {
        provider: 'openai', model: 'gpt-6-sol', reasoningEffort: brandString<ReasoningEffortId>('low'), messages: [user('first')],
      })
      expect(first.finish).toEqual({ kind: 'stop' })
      expect(first.message.source).toMatchObject({ replayState: { response: { providerThinkingLevel: 'low' } } })
      const second = await assemble(ctx, {
        provider: 'openai', model: 'gpt-6-sol', reasoningEffort: brandString<ReasoningEffortId>('high'),
        messages: [user('first'), first.message, user('next')],
      })
      expect(second.finish).toEqual({ kind: 'stop' })
      expect(second.message.source).toMatchObject({ replayState: { response: { providerThinkingLevel: 'high' } } })
      expect(server.requests).toHaveLength(2)
      expect(server.requests[0]).toMatchObject({ reasoning: { effort: 'medium' }, input: [
        expect.objectContaining({ role: 'user' }), { type: 'configuration_update', reasoning: { effort: 'low' } },
      ] })
      expect(server.requests[1]).toMatchObject({ reasoning: { effort: 'medium' }, input: [
        expect.objectContaining({ role: 'user' }), { type: 'configuration_update', reasoning: { effort: 'low' } },
        expect.objectContaining({ role: 'assistant' }), expect.objectContaining({ role: 'user' }),
        { type: 'configuration_update', reasoning: { effort: 'high' } },
      ] })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['anthropic', 'openai'] as const)('omits an empty initial prompt while retaining the later update through %s', async (provider) => {
    const modelId = provider === 'anthropic' ? 'claude-opus-4-8' : 'gpt-5.4'
    const { requests } = await send(provider, modelId, {
      messages: [system(''), user('first'), system('later prompt')],
    })
    expect(requests).toHaveLength(1)
    const request = requests[0]
    expect(request).not.toHaveProperty('system')
    if (provider === 'anthropic') {
      expect(request).toMatchObject({ messages: [
        { role: 'user', content: [{ type: 'text', text: 'first' }] },
        { role: 'system', content: [{ type: 'text', text: 'later prompt' }] },
      ] })
    } else {
      expect(request).toMatchObject({ input: [
        { role: 'user', content: [{ type: 'input_text', text: 'first' }] },
        { role: 'developer', content: 'later prompt' },
      ] })
    }
  })

  it('sends full prompt snapshots and grouped tool additions through Anthropic', async () => {
    const update = addition()
    const { requests } = await send('anthropic', 'claude-opus-4-8', {
      messages: [system('initial'), user('first'), system('full updated prompt'), user('next'), update],
      tools: [baseline, added], toolHistory: { tools: [baseline], updates: [{ messageId: update.id, additions: [added] }] },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      system: [{ type: 'text', text: 'initial' }],
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'first' }] }, { role: 'user', content: [{ type: 'text', text: 'next' }] },
        { role: 'system', content: [{ type: 'text', text: 'full updated prompt' }] },
        { role: 'system', content: [
          { type: 'text', text: 'Instruction one.\n\nInstruction two.' },
          { type: 'tool_addition', tool: { type: 'tool_definition', definition: { name: 'search', description: added.description, input_schema: added.parameters } } },
        ] },
      ],
      tools: [expect.objectContaining({ name: 'read' }), expect.objectContaining({ name: '__pi_deferred_placeholder__', defer_loading: true })],
    })
  })

  it('anchors Anthropic tool updates with a placeholder when every declaration is deferred', async () => {
    const update = addition()
    const { requests } = await send('anthropic', 'claude-opus-4-8', {
      messages: [user('first'), update], tools: [added],
      toolHistory: { tools: [], updates: [{ messageId: update.id, additions: [added] }] },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'first' }] },
        { role: 'system', content: [
          { type: 'text', text: 'Instruction one.\n\nInstruction two.' },
          { type: 'tool_addition', tool: { type: 'tool_definition', definition: { name: 'search', description: added.description, input_schema: added.parameters } } },
        ] },
      ],
    })
    const tools = (requests[0] as { tools: { name?: string; defer_loading?: boolean }[] }).tools
    expect(tools.map(tool => [tool.name, tool.defer_loading])).toEqual([
      ['DeferredToolPlaceholder', undefined], ['__pi_deferred_placeholder__', true],
    ])
  })

  it.each([
    { provider: 'deepseek', modelId: 'deepseek-flash', field: 'messages', role: 'system' },
    { provider: 'moonshotai', modelId: 'kimi-k3', field: 'messages', role: 'system' },
    { provider: 'openai', modelId: 'gpt-5.4', field: 'input', role: 'developer' },
  ])('preserves update placement through $provider', async ({ provider, modelId, field, role }) => {
    const { requests } = await send(provider, modelId, {
      messages: [system('initial', 'rule'), user('first'),
        createAssistantMessage({ source: { provider, model: modelId }, content: [{ type: 'text', text: 'answer' }] }),
        system('updated', 'rule'), user('next')],
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toHaveProperty(field, [
      expect.objectContaining({ content: 'initial\n\nrule' }),
      expect.objectContaining({ role: 'user' }),
      expect.objectContaining({ role: 'assistant' }),
      expect.objectContaining({ role, content: 'updated\n\nrule' }),
      expect.objectContaining({ role: 'user' }),
    ])
  })

  it('keeps optional Groq tool parameters optional on the wire', async () => {
    const parameters = { type: 'object', properties: { filter: { type: 'string' } } }
    const { requests } = await send('groq', 'openai/gpt-oss-120b', {
      messages: [user('search')], tools: [{ ...added, parameters }],
    })
    expect(requests[0]).toHaveProperty('tools.0.function.parameters', parameters)
    expect(requests[0]).not.toHaveProperty('tools.0.function.strict')
  })

  it('sends a late system message as a reminder on DeepSeek V4 Pro', async () => {
    const { requests } = await send('deepseek', 'deepseek-v4-pro', {
      messages: [system('initial'), user('first'), system('updated')],
    })
    expect(requests[0]).toMatchObject({ messages: [
      { role: 'system', content: 'initial' }, { role: 'user', content: [{ type: 'text', text: 'first' }] },
      { role: 'user', content: '<system-reminder>\nupdated\n</system-reminder>' },
    ] })
  })

  it('keeps system reminders in history and current tools on unsupported routes', async () => {
    const update = addition()
    const { requests } = await send('openai', 'gpt-4.1', {
      system: 'direct',
      messages: [system('initial'), user('first'), system('current', 'rule'), user('next'), update,
        createAssistantMessage({ source: { provider: 'openai', model: 'gpt-4.1' }, content: [{ type: 'text', text: 'answer' }] }),
        system('current', 'rule'), system('')], tools: [added],
      toolHistory: { tools: [baseline], updates: [{ messageId: update.id, additions: [added] }] },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toHaveProperty('input.0', { role: 'system', content: 'direct\n\ninitial' })
    expect(requests[0]).toHaveProperty('input', [
      { role: 'system', content: 'direct\n\ninitial' },
      expect.objectContaining({ role: 'user' }),
      { role: 'user', content: [{ type: 'input_text', text: '<system-reminder>\ncurrent\n\nrule\n</system-reminder>' }] },
      expect.objectContaining({ role: 'user' }),
      expect.objectContaining({ role: 'assistant' }),
      { role: 'user', content: [{ type: 'input_text', text: '<system-reminder>\ncurrent\n\nrule\n</system-reminder>' }] },
    ])
    expect(JSON.stringify(requests[0])).not.toContain('Instruction one.')
    expect(JSON.stringify(requests[0])).not.toContain('additional_tools')
  })
})

describe('historical tool availability on the wire', () => {
  it('anchors Kimi tool additions after user input in Chat Completions', async () => {
    const update = addition()
    const { requests } = await send('moonshotai', 'kimi-k3', {
      messages: [user('first'), update], tools: [baseline, added],
      toolHistory: { tools: [baseline], updates: [{ messageId: update.id, additions: [added] }] },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      tools: [{ type: 'function', function: { name: 'read' } }],
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'first' }] },
        { role: 'system', tools: [{ type: 'function', function: { name: 'search', description: added.description, parameters: added.parameters } }] },
        { role: 'system', content: 'Instruction one.\n\nInstruction two.' },
      ],
    })
  })

  it('declares Codex tools and their additions as additional-tools input items', async () => {
    // Codex extracts an account id from the token before contacting the mock server.
    const payload = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-account' } })).toString('base64url')
    const token = `e30.${payload}.fixture`
    const update = addition()
    const { requests } = await send('openai-codex', 'gpt-5.6-sol', {
      messages: [user('first'), update], tools: [baseline, added],
      toolHistory: { tools: [baseline], updates: [{ messageId: update.id, additions: [added] }] },
    }, token)
    expect(requests).toHaveLength(1)
    expect(requests[0]).not.toHaveProperty('tools')
    expect(requests[0]).toMatchObject({
      input: [
        { type: 'additional_tools', role: 'developer', tools: [{ type: 'function', name: 'read' }] },
        { role: 'user', content: [{ type: 'input_text', text: 'first' }] },
        {
          role: 'developer',
          content: 'This is an incremental tools update. Previously declared tools remain available unless explicitly marked unavailable.'
            + ' A tool declared again here is available again, and its latest definition replaces the earlier one.',
        },
        { type: 'additional_tools', role: 'developer', tools: [
          { type: 'function', name: 'search', description: added.description, parameters: added.parameters },
        ] },
        { role: 'developer', content: 'Instruction one.\n\nInstruction two.' },
      ],
    })
  })

  it('retains removed declarations and reactivates them through Anthropic history', async () => {
    const remove = createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [{ type: 'tool-removal', toolName: 'search' }] })
    const restore = createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [{ type: 'tool-addition', toolName: 'search' }] })
    const { requests } = await send('anthropic', 'claude-opus-4-8', {
      messages: [user('first'), remove, user('restore'), restore], tools: [baseline, added],
      toolHistory: { tools: [baseline, added], updates: [
        { messageId: remove.id, additions: [] }, { messageId: restore.id, additions: [added] },
      ] },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ messages: [
      { role: 'user', content: [{ type: 'text', text: 'first' }] }, { role: 'user', content: [{ type: 'text', text: 'restore' }] },
      { role: 'system', content: [{ type: 'tool_removal', tool: { type: 'tool_reference', name: 'search' } }] },
      { role: 'system', content: [{ type: 'tool_addition', tool: { type: 'tool_definition', definition: { name: 'search', description: added.description, input_schema: added.parameters } } }] },
    ] })
  })

  it('sends the current tools through a catalog Anthropic route that turns tool changes off', async () => {
    const remove = createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [{ type: 'tool-removal', toolName: 'search' }] })
    const { requests } = await send('anthropic', 'claude-opus-4-8', {
      messages: [user('first'), remove], tools: [baseline],
      toolHistory: { tools: [baseline, added], updates: [{ messageId: remove.id, additions: [] }] },
    }, 'fixture-key', { supportsMidConvoToolChanges: false })
    expect(requests).toHaveLength(1)
    expect((requests[0] as { tools: { name: string }[] }).tools.map(tool => tool.name)).toEqual(['read'])
    expect(JSON.stringify(requests[0])).not.toContain('tool_removal')
  })

  it('rebuilds the Responses baseline after its immediate tool is removed', async () => {
    const update = addition()
    const remove = createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [{ type: 'tool-removal', toolName: 'read' }] })
    const { requests } = await send('openai', 'gpt-5.6-sol', {
      messages: [user('first'), update, remove], tools: [added],
      toolHistory: { tools: [baseline], updates: [
        { messageId: update.id, additions: [added] }, { messageId: remove.id, additions: [] },
      ] },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]).not.toHaveProperty('tools')
    expect(requests[0]).toHaveProperty('input', [
      { type: 'additional_tools', role: 'developer', tools: [expect.objectContaining({ name: 'search' })] },
      { role: 'user', content: [{ type: 'input_text', text: 'first' }] },
      { role: 'developer', content: 'Instruction one.\n\nInstruction two.' },
    ])
    expect(JSON.stringify(requests[0])).not.toContain('tool_removal')
    expect(JSON.stringify(requests[0])).not.toContain('Read a file')
  })

  it('uses current declarations when a request prefix omits recorded updates', async () => {
    const update = addition()
    const { requests } = await send('anthropic', 'claude-opus-4-8', {
      messages: [user('prefix')], tools: [added],
      toolHistory: { tools: [baseline], updates: [{ messageId: update.id, additions: [added] }] },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toHaveProperty('tools', expect.arrayContaining([expect.objectContaining({ name: 'search' })]))
    expect(JSON.stringify(requests[0])).not.toContain('tool_addition')
    expect(JSON.stringify(requests[0])).not.toContain('Read a file')
  })
})
