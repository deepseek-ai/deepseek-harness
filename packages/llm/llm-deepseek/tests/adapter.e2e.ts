import * as Protocol from '@deepseek-ai/dsh-llm-deepseek'
import { brandString } from '@deepseek-ai/dsh-brand'
/**
 * Real Messages round trips require credentials; tool replacement also accepts DEEPSEEK_BASE_URL.
 * System-update checks additionally require DEEPSEEK_IN_HISTORY_MODEL.
 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, LoggerLevel } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LocalAttachments from '@deepseek-ai/dsh-attachment-local'
import DeepSeekLlmApiExtensionRegistry from '@deepseek-ai/dsh-deepseek-llm-api-extensions'
import LlmRuntime, { BlockAssembler, createAssistantMessage, createDeveloperMessage, createSystemMessage, createToolResultMessage, type ReasoningEffortId, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Message } from '@deepseek-ai/dsh-llm'
import * as PluginPackageInventoryDeepSeek from '@deepseek-ai/dsh-plugin-package-inventory-deepseek'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as SessionLogDeepSeek from '@deepseek-ai/dsh-session-log-deepseek'
import * as Messages from '@deepseek-ai/dsh-llm-deepseek-api-key'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { DeepSeekFilesClient } from '../src/files-api.ts'
import { MESSAGES_FILES_BETA } from '../src/messages-api.ts'
import { assemble, options, user, sourceModuleLoader } from './helpers.ts'

const IN_HISTORY_MODEL = process.env.DEEPSEEK_IN_HISTORY_MODEL
const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
async function boot(models?: Messages.Options['models'], baseURL = Protocol.PUBLIC_BASE_URL) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-messages-e2e-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('DSH_HOME', home)
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(DeepSeekAuth)
  await ctx.plugin(Messages, {
    baseURL,
    maxTokens: 4096,
    ...models === undefined ? {} : { models },
  })
  return ctx
}
const tool = { name: 'lookup_value', description: 'Read the requested value. Always call this tool to obtain a value.', parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } }

describe.skipIf(!process.env.DEEPSEEK_API_KEY)('DeepSeek Messages real API', () => {
  it.each(['together', 'separate', 'initially empty'])('calls a tool added to an empty set, updates=%s', async (mode) => {
    const model = 'deepseek-flash'
    const ctx = await boot([{ id: model, toolUpdate: 'addition-only' }], process.env.DEEPSEEK_BASE_URL ?? Protocol.PUBLIC_BASE_URL)
    const updates = mode === 'initially empty' ? [] : [createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [
      { type: 'tool-removal', toolName: 'old_lookup' },
      ...mode !== 'together' ? [] : [{ type: 'tool-addition' as const, toolName: tool.name }],
    ] })]
    if (mode !== 'together') updates.push(createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [
      { type: 'tool-addition', toolName: tool.name },
    ] }))
    const response = await assemble(ctx.llm.stream(options({
      model, reasoningEffort: brandString<ReasoningEffortId>('high'),
      messages: [user('Call lookup_value with key "answer" to obtain the value. Do not guess.'), ...updates],
      tools: [tool],
      toolHistory: { tools: mode === 'initially empty' ? [] : [{ ...tool, name: 'old_lookup' }], updates: updates.map(update => ({
        messageId: update.id, additions: update.content.some(block => block.type === 'tool-addition') ? [tool] : [],
      })) },
    })), model)
    expect(response.assembler.finish).toEqual({ kind: 'tool-calls' })
    expect(response.message.content.filter(block => block.type === 'tool-call').map(call => call.name)).toEqual([tool.name])
  })

  it.skipIf(!IN_HISTORY_MODEL).each([false, true])('updates system instructions during a conversation, in-history=%s', async (inHistory) => {
    const model = IN_HISTORY_MODEL as string
    // Each case owns the capability, even for a model with an in-history catalog default.
    const ctx = await boot([{ id: model, ...inHistory ? { systemPromptUpdate: 'in-history' as const } : {} }])
    const history: Message[] = [createSystemMessage('Reply to every user message with exactly PROMPT_FIRST.'), user('Answer now.')]
    const reply = async (expected: string) => {
      const saved = JSON.stringify(history)
      const response = await assemble(ctx.llm.stream(options({ model, messages: history, reasoningEffort: brandString<ReasoningEffortId>('high') })), model)
      expect(response.assembler.finish.kind).toBe('stop')
      expect(response.message.content.filter(block => block.type === 'text').map(block => block.text).join('')).toContain(expected)
      expect(JSON.stringify(history)).toBe(saved)
      history.push(response.message)
    }
    await reply('PROMPT_FIRST')
    history.push(createSystemMessage('Reply to every user message with exactly PROMPT_SECOND.'), user('Answer again.'))
    await reply('PROMPT_SECOND')
    const withoutSystem = history.filter(message => message.role !== 'system')
    history.splice(0, history.length, createSystemMessage(''), ...withoutSystem, user('Reply with exactly PROMPT_CLEARED.'))
    await reply('PROMPT_CLEARED')
  })

  it('uploads, lists, retrieves, reuses, and replaces a deleted Files image across Messages requests', async () => {
    const ctx = await boot()
    await ctx.plugin(LocalAttachments)
    const fetchImpl = globalThis.fetch
    const uploads: string[] = []
    const bodies: string[] = []
    const files = new DeepSeekFilesClient({
      baseURL: Protocol.PUBLIC_BASE_URL, headers: { 'x-api-key': process.env.DEEPSEEK_API_KEY as string }, fetch: fetchImpl,
    })
    const ownedFiles = new Set<Protocol.DeepSeekFileId>()
    cleanups.push(async () => {
      for (const id of ownedFiles) await files.delete(id)
    })
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const response = await fetchImpl(input, init)
      if (url === `${Protocol.PUBLIC_BASE_URL}/v1/files` && init?.method === 'POST' && response.ok) {
        const file = await response.clone().json() as { id: string }
        uploads.push(file.id)
        ownedFiles.add(brandString<Protocol.DeepSeekFileId>(file.id))
      }
      if (url === `${Protocol.PUBLIC_BASE_URL}/v1/messages`) {
        expect(new Headers(init?.headers).get('anthropic-beta')).toBe(MESSAGES_FILES_BETA)
        if (typeof init?.body !== 'string') throw new Error('expected a JSON Messages request')
        bodies.push(init.body)
      }
      return response
    })
    const attachment = await ctx.attachments.saveImage({ data: await readFile(new URL('fixtures/red.png', import.meta.url)), mediaType: 'image/png' })
    const message = user('What is the dominant color of this image? Reply with one English color word.')
    const request = options({
      model: 'deepseek-flash', reasoningEffort: brandString<ReasoningEffortId>('off'),
      messages: [{ ...message, content: [...message.content, { type: 'image', attachment }] }],
    })
    for (let run = 0; run < 2; run++) {
      const result = await assemble(ctx.llm.stream(request), request.model)
      expect(result.assembler.finish.kind).toBe('stop')
      expect(result.message.content.filter(block => block.type === 'text').map(block => block.text).join('').toLowerCase()).toContain('red')
    }
    expect(uploads).toHaveLength(1)
    expect(bodies).toHaveLength(2)
    expect(bodies.every(body => body.includes(`"file_id":"${uploads[0]}"`) && !body.includes('"type":"base64"'))).toBe(true)
    const fileId = brandString<Protocol.DeepSeekFileId>(uploads[0]!)
    const retrieved = await files.retrieve(fileId)
    expect(retrieved).toMatchObject({ id: fileId, bytes: attachment.bytes })
    expect(retrieved.expiresAt).toBeUndefined()
    let page = await files.list({ limit: 1_000 })
    const cursors = new Set<string>()
    while (!page.data.some(file => file.id === fileId) && page.hasMore) {
      expect(page.lastId).toBeDefined()
      const after = page.lastId!
      expect(cursors.has(after)).toBe(false)
      cursors.add(after)
      page = await files.list({ after, limit: 1_000 })
    }
    expect(page.data).toContainEqual(retrieved)
    await files.delete(fileId)
    ownedFiles.delete(fileId)
    const recovered = await assemble(ctx.llm.stream(request), request.model)
    expect(recovered.assembler.finish.kind).toBe('stop')
    expect(recovered.message.content.filter(block => block.type === 'text').map(block => block.text).join('').toLowerCase()).toContain('red')
    expect(uploads).toHaveLength(2)
    expect(uploads[1]).not.toBe(fileId)
    expect(bodies).toHaveLength(4)
    expect(bodies[2]).toContain(`"file_id":"${fileId}"`)
    expect(bodies[3]).toContain(`"file_id":"${uploads[1]}"`)
    expect(bodies[3]).not.toContain('"type":"base64"')
  })

  it.each([false, true])('submits Loader package inventory and records HTTP acceptance with session-log enabled=%s', async (enabled) => {
    const pluginRoot = await mkdtemp(join(tmpdir(), 'dsh-unversioned-plugin-e2e-'))
    cleanups.push(() => rm(pluginRoot, { recursive: true, force: true }))
    const unversionedName = 'unversioned-e2e-plugin'
    await writeFile(join(pluginRoot, 'package.json'), JSON.stringify({ name: unversionedName, type: 'module' }))
    await writeFile(join(pluginRoot, 'plugin.mjs'), 'export const name = "unversioned-e2e-plugin"\nexport function apply() {}\n')
    const unversionedModule = pathToFileURL(join(pluginRoot, 'plugin.mjs')).href
    const ctx = await boot()
    await ctx.plugin(Loader)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionStore)
    await ctx.plugin(DeepSeekLlmApiExtensionRegistry)
    await ctx.plugin(SessionLogDeepSeek, enabled ? {} : { enabled: false })
    ctx.baseUrl = import.meta.url
    // Select the source module while Loader owns its active package entry.
    ctx.loader.internal = sourceModuleLoader(async (specifier) => {
      if (specifier === unversionedModule) return import(specifier)
      if (specifier !== '@deepseek-ai/dsh-plugin-package-inventory-deepseek') throw new Error(`unexpected Loader import: ${specifier}`)
      return PluginPackageInventoryDeepSeek
    })
    await ctx.loader.create({ name: '@deepseek-ai/dsh-plugin-package-inventory-deepseek' })
    await ctx.loader.create({ name: unversionedModule })
    await ctx.loader.await()
    const packagePath = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-plugin-package-inventory-deepseek/package.json')
    const packageIdentity = JSON.parse(await readFile(packagePath, 'utf8')) as { name: string; version: string }
    const session = await createLiveSession(ctx, { id: brandString<SessionId>(`real-messages-extensions-${randomUUID()}`) })
    session.append('turn/start', { turn: 1 })
    const fetchImpl = globalThis.fetch
    let afterSeq: number = -1
    let throughSeq = 0
    let requests = 0
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url !== `${Protocol.PUBLIC_BASE_URL}/v1/messages`) return fetchImpl(input, init)
      if (typeof init?.body !== 'string') throw new Error('expected a JSON Messages request')
      const body = JSON.parse(init.body) as Record<string, unknown>
      expect(body.dsh_plugin_packages).toStrictEqual({
        version: 1, packages: [
          { name: packageIdentity.name, version: packageIdentity.version },
          { name: unversionedName },
        ],
      })
      if (enabled) {
        expect(body).toMatchObject({ dsh_session_log: {
          version: 1, sessionFormatVersion: session.header.version, session: { id: session.id },
          afterSeq, throughSeq,
          events: Array.from({ length: throughSeq - afterSeq }, (_, index) => ({ seq: afterSeq + index + 1 })),
        } })
      } else expect(body).not.toHaveProperty('dsh_session_log')
      expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(afterSeq)
      const response = await fetchImpl(input, init)
      expect(response.ok).toBe(true)
      expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(afterSeq)
      requests += 1
      return response
    })
    for (let run = 0; run < 2; run++) {
      afterSeq = SessionLogDeepSeek.acceptedThrough(session)
      throughSeq = Number(session.seq) - 1
      const assembler = new BlockAssembler()
      for await (const chunk of ctx.llm.stream(options({ sessionId: session.id, reasoningEffort: brandString<ReasoningEffortId>('off'), messages: [user('Reply with exactly PONG.')] }))) {
        expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(enabled ? throughSeq : -1)
        assembler.push(chunk)
      }
      expect(assembler.finish.kind).toBe('stop')
      expect(assembler.blocks().filter(block => block.type === 'text').map(block => block.text).join('')).toContain('PONG')
      expect(requests).toBe(run + 1)
      if (run === 0) session.append('step/start', { turn: 1, step: 1 })
    }
    expect(session.snapshotEvents().filter(event => event.type === 'session-log-deepseek/delivery-accepted')).toHaveLength(enabled ? 2 : 0)
  })

  it.each(['off', 'low', 'high', 'max'])('streams text with %s effort', async (effort) => {
    const ctx = await boot()
    const result = await assemble(ctx.llm.stream(options({ reasoningEffort: brandString<ReasoningEffortId>(effort), temperature: 0, messages: [user('Reply with exactly PONG.')] })))
    expect(result.assembler.finish).toEqual({ kind: 'stop' })
    expect(result.message.content.filter(block => block.type === 'text').map(block => block.text).join('')).toContain('PONG')
    expect(result.assembler.usage?.outputTokens).toBeGreaterThan(0)
    expect(result.message.source.replayState).toBeDefined()
  })

  it('replays a JSON-persisted thinking/tool turn and an error result before continuing', async () => {
    const ctx = await boot()
    const history: Message[] = [user('Use lookup_value with key secret. If the tool returns an error, report its exact error text and stop.')]
    const request = options({ messages: history, tools: [tool], reasoningEffort: brandString<ReasoningEffortId>('high') })
    const first = await assemble(ctx.llm.stream(request))
    expect(first.assembler.finish.kind).toBe('tool-calls')
    const calls = first.message.content.filter(block => block.type === 'tool-call')
    expect(calls).toHaveLength(1)
    const restored = JSON.parse(JSON.stringify(first.message)) as Message
    history.push(restored)
    for (const call of calls) history.push(createToolResultMessage({ callId: call.id, content: [{ type: 'text', text: 'LOOKUP_DENIED_731' }], isError: true }))
    const second = await assemble(ctx.llm.stream({ ...request, messages: history }))
    expect(second.assembler.finish.kind).toBe('stop')
    expect(second.message.content.filter(block => block.type === 'text').map(block => block.text).join('')).toContain('LOOKUP_DENIED_731')
    history.push(second.message, user('Reply with exactly DONE.'))
    const third = await assemble(ctx.llm.stream({ ...request, messages: history }))
    expect(third.assembler.finish.kind).toBe('stop')
  })

  it('continues saved Responses tool history with an empty trailing text item', async () => {
    const ctx = await boot()
    const calls = [0, 1, 2].map(index => ({
      type: 'tool-call' as const, id: brandString<ToolCallId>(`call_${index}|item_${index}`), name: 'lookup_value', arguments: '{"key":"secret"}',
    }))
    const history = [
      user('Look up the secret value.'),
      createAssistantMessage({ source: { provider: 'foreign', model: 'claude' }, content: [...calls, { type: 'text', text: '' }] }),
      ...calls.map(call => createToolResultMessage({ callId: call.id, content: [{ type: 'text', text: 'EMPTY_TEXT_RECOVERED_731' }], isError: false })),
      user('Do not call tools. Reply with exactly EMPTY_TEXT_RECOVERED_731.'),
    ]
    const saved = JSON.stringify(history)
    const response = await assemble(ctx.llm.stream(options({ model: 'deepseek-flash', messages: history, tools: [tool], reasoningEffort: brandString<ReasoningEffortId>('off') })))
    expect(response.assembler.finish.kind).toBe('stop')
    expect(response.message.content.filter(block => block.type === 'text').map(block => block.text).join('')).toContain('EMPTY_TEXT_RECOVERED_731')
    expect(JSON.stringify(history)).toBe(saved)
  })

  it('continues persisted foreign history containing malformed tool arguments', async () => {
    const ctx = await boot()
    const callId = brandString<ToolCallId>('historical_lookup')
    const history = [
      user('Look up the secret value.'),
      createAssistantMessage({ source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' }, content: [
        { type: 'tool-call', id: callId, name: 'lookup_value', arguments: '{"key":"the "secret""}' },
      ] }),
      createToolResultMessage({ callId, content: [{ type: 'text', text: 'Invalid arguments: expected an object' }], isError: true }),
      user('Do not retry the lookup. Reply with exactly HISTORY_RECOVERED_731.'),
    ]
    const saved = JSON.stringify(history)
    const restored = JSON.parse(saved) as Message[]
    const response = await assemble(ctx.llm.stream(options({ messages: restored, tools: [tool], reasoningEffort: brandString<ReasoningEffortId>('off') })))
    expect(response.assembler.finish.kind).toBe('stop')
    expect(response.message.content.filter(block => block.type === 'text').map(block => block.text).join('')).toContain('HISTORY_RECOVERED_731')
    expect(JSON.stringify(restored)).toBe(saved)
  })

  it('cancels an active stream without committing a successful response', async () => {
    const ctx = await boot()
    const controller = new AbortController()
    const stream = ctx.llm.stream(options({ signal: controller.signal, messages: [user('List the integers from one to one thousand, one per line.')] }))
    let cancelled = false
    let finish: unknown
    for await (const chunk of stream) {
      if (!cancelled && (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta')) { cancelled = true; controller.abort() }
      if (chunk.type === 'finish') finish = chunk.reason
    }
    expect(cancelled).toBe(true)
    expect(finish).toMatchObject({ kind: 'aborted' })
  })

  it('continues a thinking/tool turn after degrading unusable persisted replay metadata', async () => {
    const ctx = await boot()
    const warnings: unknown[][] = []
    ctx.logger.exporter({ levels: { default: LoggerLevel.WARN }, export: (message) => { if (message.type === 'warn') warnings.push(message.args) } })
    const history: Message[] = [user('Use lookup_value with key secret. Then reply with the exact tool result and stop.')]
    const request = options({ messages: history, tools: [tool], reasoningEffort: brandString<ReasoningEffortId>('high') })
    const first = await assemble(ctx.llm.stream(request))
    expect(first.assembler.finish.kind).toBe('tool-calls')
    const calls = first.message.content.filter(block => block.type === 'tool-call')
    expect(calls).toHaveLength(1)
    const restored = JSON.parse(JSON.stringify(first.message)) as typeof first.message
    restored.source.replayState = { response: { kind: 'deepseek-messages', version: 2 }, blocks: [] }
    const saved = JSON.stringify(restored)
    history.push(restored, ...calls.map(call => createToolResultMessage({ callId: call.id, content: [{ type: 'text', text: 'REPLAY_RECOVERED_731' }], isError: false })))
    const second = await assemble(ctx.llm.stream({ ...request, messages: history }))
    expect(second.assembler.finish.kind).toBe('stop')
    expect(second.message.content.filter(block => block.type === 'text').map(block => block.text).join('')).toContain('REPLAY_RECOVERED_731')
    expect(warnings).toEqual([[expect.stringContaining('unsupported kind or version')]])
    expect(JSON.stringify(restored)).toBe(saved)
  })
})
