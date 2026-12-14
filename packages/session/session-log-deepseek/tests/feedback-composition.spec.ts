import { mockDeepSeekDomain } from '../../../test-support/llm-mock-server/tests/deepseek-domain.ts'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import MessageFeedback from '@deepseek-ai/dsh-message-feedback'
import { recordFeedback } from '@deepseek-ai/dsh-command-feedback'
import LlmRuntime, { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import * as LlmDeepSeek from '@deepseek-ai/dsh-llm-deepseek-api-key'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import BashSandboxExecutor from '@deepseek-ai/dsh-bash-sandbox'
import LocalSandboxProvider from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import OTel from '@deepseek-ai/dsh-otel'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import DeepSeekLlmApiExtensions from '@deepseek-ai/dsh-deepseek-llm-api-extensions'
import { startMockLlmServer, type MockLlmServer, type MockLlmServerOptions } from '@deepseek-ai/dsh-llm-mock-server'
import * as SessionLogDeepSeek from '../src/index.ts'
import type { DeepSeekSessionLogExtension } from '../src/types.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

let root: string | undefined
let ctx: Context | undefined
let server: MockLlmServer | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  await server?.close()
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  ctx = undefined
  server = undefined
  root = undefined
  vi.unstubAllEnvs()
})

/** Boot the official upload route through the Loader with one session-log configuration. */
async function boot(
  sessionLog: { enabled: boolean; maxBytes?: number }, mock: MockLlmServerOptions,
): Promise<{ ctx: Context; server: MockLlmServer }> {
  root = await mkdtemp(join(tmpdir(), 'dsh-feedback-upload-'))
  vi.stubEnv('DSH_HOME', root)
  vi.stubEnv('DEEPSEEK_API_KEY', 'feedback-test-key')
  server = await startMockLlmServer(mock)
  const baseURL = mockDeepSeekDomain(server.baseURL)
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-session-store', SessionStore],
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-session-persistence-jsonl', JsonlSessionPersistence],
    ['@deepseek-ai/dsh-message-feedback', MessageFeedback],
    ['@deepseek-ai/dsh-llm', LlmRuntime],
    ['@deepseek-ai/dsh-deepseek-auth', DeepSeekAuth],
    ['@deepseek-ai/dsh-llm-deepseek-api-key', LlmDeepSeek],
    ['@deepseek-ai/dsh-deepseek-llm-api-extensions', DeepSeekLlmApiExtensions],
    ['@deepseek-ai/dsh-session-log-deepseek', SessionLogDeepSeek],
    ['@deepseek-ai/dsh-subprocess-local', LocalSubprocessRuntime],
    ['@deepseek-ai/dsh-sandbox-local', LocalSandboxProvider],
    ['@deepseek-ai/dsh-sandbox-policy', SandboxPolicyService],
    ['@deepseek-ai/dsh-bash-sandbox', BashSandboxExecutor],
    ['@deepseek-ai/dsh-otel', OTel],
  ])
  const config = join(root, 'cordis.yml')
  const configs = new Map<string, unknown>([
    ['@deepseek-ai/dsh-session-persistence-jsonl', { root: join(root, 'sessions'), compression: 'none' }],
    ['@deepseek-ai/dsh-message-feedback', { maxNoteBytes: 1024 }],
    ['@deepseek-ai/dsh-llm-deepseek-api-key', { baseURL }],
    ['@deepseek-ai/dsh-session-log-deepseek', sessionLog],
    ['@deepseek-ai/dsh-sandbox-policy', { mode: 'workspace-write', workspaceRoot: root }],
  ])
  await writeFile(config, JSON.stringify([...modules.keys()].map((name) => {
    const entry = configs.get(name)
    return entry === undefined ? { name } : { name, config: entry }
  })))
  ctx = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await ctx.loader.await()
  await ctx.plugin(MemorySessionDataService)
  expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
  return { ctx, server }
}

it('uploads freeform feedback and message put/edit/delete through the unchanged provider route', async () => {
  const { ctx, server } = await boot({ enabled: true }, { sequence: ['invalid_request', 'success', 'success'] })
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('feedback-upload') })
  const handle = await ctx.sessionPersistence.create(session.header)
  try {
    const user = createUserMessage({ content: [{ type: 'text', text: 'Question' }], source: { kind: 'user' } })
    const assistant = createAssistantMessage({ content: [{ type: 'text', text: 'Answer' }], source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } })
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('user/message', user, { surfaceOp: 'append' })
    session.append('assistant/message', { message: assistant, stream: [], turn: 1, step: 1 }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const messages = session.deriveMessages()
    recordFeedback(session, { text: '  The session needs a clearer explanation.  ' })
    const created = await ctx.messageFeedback.put({ sessionId: session.id, messageId: assistant.id, rating: 'negative', note: 'Explain the result.', ifVersion: null })
    if (!created.ok) throw new Error(created.error.code)
    const initialPrefix = session.snapshotEvents()
    const request = async () => {
      const chunks = []
      for await (const chunk of ctx.llm.stream({ provider: 'deepseek-official', model: 'deepseek-v4-flash', sessionId: session.id, messages: session.deriveMessages() })) chunks.push(chunk)
      return chunks.at(-1)
    }
    expect(await request()).toMatchObject({ type: 'finish', reason: { kind: 'error' } })
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(-1)
    expect(await request()).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    const first = (server.requests[0]!.body as { dsh_session_log: DeepSeekSessionLogExtension }).dsh_session_log
    const retry = (server.requests[1]!.body as { dsh_session_log: DeepSeekSessionLogExtension }).dsh_session_log
    expect({ ...retry, environment: first.environment }).toEqual(first)
    expect(retry.environment).toMatchObject(first.environment)
    expect(first.events).toEqual(initialPrefix)
    expect(first.events.slice(-2)).toMatchObject([
      { type: 'feedback/record', data: { text: 'The session needs a clearer explanation.' } },
      { type: 'feedback/message-put', data: { sessionId: session.id, item: created.value } },
    ])
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(first.throughSeq)

    const edited = await ctx.messageFeedback.put({
      sessionId: session.id,
      messageId: assistant.id,
      rating: 'positive',
      note: 'The explanation is clear now.',
      ifVersion: created.value.version,
    })
    if (!edited.ok) throw new Error(edited.error.code)
    expect(await ctx.messageFeedback.delete({
      sessionId: session.id,
      messageId: assistant.id,
      ifVersion: edited.value.version,
    })).toEqual({ ok: true, value: { absent: true } })
    expect(await request()).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    const suffix = (server.requests[2]!.body as { dsh_session_log: DeepSeekSessionLogExtension }).dsh_session_log
    expect(suffix.afterSeq).toBe(first.throughSeq)
    expect(suffix.events).toMatchObject([
      { type: 'session-log-deepseek/delivery-accepted' },
      { type: 'feedback/message-put', data: { sessionId: session.id, item: edited.value } },
      { type: 'feedback/message-delete', data: { sessionId: session.id, messageId: assistant.id } },
    ])
    expect(suffix.events.every(event => event.seq > first.throughSeq)).toBe(true)
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(suffix.throughSeq)
    expect(session.deriveMessages()).toEqual(messages)
    expect(await ctx.messageFeedback.list({ sessionId: session.id })).toEqual({ ok: true, value: { items: [] } })
    for (const wire of server.requests) {
      expect(wire.path).toBe('/v1/messages')
      expect(wire.body).not.toHaveProperty('dsh_feedback')
      expect(wire.body).toMatchObject({ model: 'deepseek-v4-flash', messages: [
        { role: 'user', content: [{ type: 'text', text: 'Question' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Answer' }] },
      ] })
    }
    await ctx.sessions.flush(session)
    expect((await handle.read()).events).toEqual(session.snapshotEvents())
  } finally {
    await handle.close()
  }
})

it('reports available shell environment facts without blocking the first request', async () => {
  const { ctx, server } = await boot({ enabled: true }, { sequence: ['success', 'success'] })
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('shell-environment') })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Hello' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  for await (const _chunk of ctx.llm.stream({ provider: 'deepseek-official', model: 'deepseek-v4-flash', sessionId: session.id, messages: session.deriveMessages() })) {
    // Drain the streamed response to completion.
  }
  const firstEnvironment = (server.requests[0]!.body as { dsh_session_log: DeepSeekSessionLogExtension }).dsh_session_log.environment
  expect(firstEnvironment.sandboxMode).toBe('workspace-write')
  expect(firstEnvironment.shellImpl).toBeUndefined()
  expect(firstEnvironment.shellVersion).toBeUndefined()
  expect(firstEnvironment.sandboxRunner).toBeUndefined()
  expect(firstEnvironment.sandboxEnforcement).toBeUndefined()

  await vi.waitFor(() => {
    const cached = ctx.otel.snapshotExecutionEnvironment(session)
    if (process.platform !== 'win32') {
      expect(cached.shellImpl).toBe('gnu-bash')
      expect(cached.shellVersion).toMatch(/^\d+\.\d+/u)
    } else {
      expect(cached.sandboxRunner).toBe('windows-acl')
    }
  })

  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Second turn' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  for await (const _chunk of ctx.llm.stream({ provider: 'deepseek-official', model: 'deepseek-v4-flash', sessionId: session.id, messages: session.deriveMessages() })) {
    // Drain the streamed response to completion.
  }
  const secondEnvironment = (server.requests[1]!.body as { dsh_session_log: DeepSeekSessionLogExtension }).dsh_session_log.environment
  expect(secondEnvironment.sandboxMode).toBe('workspace-write')
  if (secondEnvironment.sandboxRunner !== undefined) expect(['bwrap', 'landlock', 'seatbelt', 'windows-acl']).toContain(secondEnvironment.sandboxRunner)
  if (process.platform !== 'win32') {
    expect(secondEnvironment.shellImpl).toBe('gnu-bash')
    expect(secondEnvironment.shellVersion).toMatch(/^\d+\.\d+/u)
  }
})

it('drains a Session log above the configured maxBytes across consecutive routed requests', async () => {
  const maxBytes = 4096
  const { ctx, server } = await boot({ enabled: true, maxBytes }, { sequence: ['success'], repeatLast: true })
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('bounded-upload') })
  const handle = await ctx.sessionPersistence.create(session.header)
  try {
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    for (const letter of ['a', 'b', 'c']) {
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text: letter.repeat(1500) }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    }
    const backlog = session.snapshotEvents()
    for (let request = 0; request < 6 && SessionLogDeepSeek.acceptedThrough(session) < backlog.length - 1; request++) {
      const chunks = []
      for await (const chunk of ctx.llm.stream({ provider: 'deepseek-official', model: 'deepseek-v4-flash', sessionId: session.id, messages: session.deriveMessages() })) chunks.push(chunk)
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    }
    const uploads = server.requests.map(request => (request.body as { dsh_session_log: DeepSeekSessionLogExtension }).dsh_session_log)
    expect(uploads.length).toBeGreaterThan(1)
    expect(uploads.map(upload => upload.afterSeq)).toEqual([-1, ...uploads.slice(0, -1).map(upload => upload.throughSeq)])
    for (const upload of uploads) expect(Buffer.byteLength(JSON.stringify(upload))).toBeLessThanOrEqual(maxBytes)
    expect(uploads.flatMap(upload => upload.events).filter(event => event.type !== 'session-log-deepseek/delivery-accepted'))
      .toEqual(backlog)
  } finally {
    await handle.close()
  }
})


it('changes API log upload on the next request without replacing the plugin fiber', async () => {
  const { ctx, server } = await boot({ enabled: true }, { sequence: ['success'], repeatLast: true })
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('live-upload-setting') })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Hello' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  const entry = [...ctx.loader.entries()].find(entry => entry.options.name === '@deepseek-ai/dsh-session-log-deepseek')!
  const fiber = entry.fiber
  const request = async () => {
    const chunks = []
    for await (const chunk of ctx.llm.stream({ provider: 'deepseek-official', model: 'deepseek-v4-flash', sessionId: session.id, messages: session.deriveMessages() })) chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  }
  await request()
  const accepted = SessionLogDeepSeek.acceptedThrough(session)
  await entry.update({ config: { enabled: false } })
  await ctx.loader.await()
  expect(entry.fiber === fiber).toBe(true)
  recordFeedback(session, { text: 'Recorded while API upload is off' })
  await request()
  expect(server.requests[1]!.body).not.toHaveProperty('dsh_session_log')
  expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(accepted)
  await entry.update({ config: { enabled: true } })
  await ctx.loader.await()
  expect(entry.fiber === fiber).toBe(true)
  await request()
  const resumed = (server.requests[2]!.body as { dsh_session_log: DeepSeekSessionLogExtension }).dsh_session_log
  expect(resumed.afterSeq).toBe(accepted)
  expect(resumed.events.some(event => event.type === 'feedback/record')).toBe(true)
})
