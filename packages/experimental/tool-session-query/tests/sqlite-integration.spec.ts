import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createMessage, createToolResultMessage, createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import {
  SESSION_FORMAT_VERSION,
  type SessionEvent,
  type SessionId,
  SessionSeq,
  type Session,
} from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as SqliteSessionPersistence from '@deepseek-ai/dsh-session-persistence-sqlite'
import SqliteSessionQueryEngine from '@deepseek-ai/dsh-session-query-sqlite'
import SqliteSessionSearch from '@deepseek-ai/dsh-session-search-sqlite'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as ToolSessionQuery from '@deepseek-ai/dsh-tool-session-query'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'

const temporaryDirectories: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

function fakeAgent(session: Session): Agent {
  return { id: session.id, session } as unknown as Agent
}

function textOf(result: Awaited<ReturnType<typeof executeToolFixture>>): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('\n')
}

function assistantEvent(seq: number, time: number, text: string): SessionEvent<'assistant/message'> {
  return {
    type: 'assistant/message',
    seq: SessionSeq(seq),
    time,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: createMessage({ role: 'assistant', content: [{ type: 'text', text }], source: { kind: 'model', provider: 'p', model: 'm' } }),
      stream: [],
    },
  }
}

async function mountComposition() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tool-session-query-'))
  temporaryDirectories.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(SqliteSessionPersistence, { root, compression: 'none' })
  await ctx.plugin(SqliteSessionQueryEngine, { path: ':memory:', openAt: 'never' })
  await ctx.plugin(SqliteSessionSearch, {
    indexPath: join(root, 'search.sqlite'),
    warmup: false,
  })
  await ctx.plugin(ToolSessionQuery)
  return ctx
}

/** Store a Session whose first turn and step open at seq 0 and 1, so `events` start at seq 2. */
async function storeSession(ctx: Context, id: SessionId, createdAt: number, events: SessionEvent[]): Promise<void> {
  const writer = await ctx.sessionPersistence.create({ version: SESSION_FORMAT_VERSION, id, createdAt, cwd: '/work', isSeeded: false })
  const opening = [
    { type: 'turn/start', seq: SessionSeq(0), time: createdAt, data: { turn: 1 } },
    { type: 'step/start', seq: SessionSeq(1), time: createdAt, data: { turn: 1, step: 1 } },
  ] as SessionEvent[]
  try { await writer.append([...opening, ...events]) } finally { await writer.close() }
}

describe('tool-session-query with the SQLite search provider', () => {
  it('searches stored same-workspace history and the caller\'s prior steps', { timeout: 20_000 }, async () => {
    const ctx = await mountComposition()
    const persisted = brandString<SessionId>('persisted')
    await storeSession(ctx, persisted, 1, [assistantEvent(2, 2, 'persisted integration needle')])

    const caller = await createLiveSession(ctx, {
      id: brandString<SessionId>('caller'),
      meta: { createdAt: 10, cwd: '/work' },
    })
    caller.append('turn/start', { turn: 1 })
    caller.append(
      'user/message',
      createUserMessage({ content: [{ type: 'text', text: 'start' }], source: { kind: 'user' } }),
      { surfaceOp: 'append' },
    )
    caller.append('step/start', { turn: 1, step: 1 })
    const callId = brandString<ToolCallId>('c1')
    const args = '{"pattern":"live integration needle"}'
    caller.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createAssistantMessage({ content: [{ type: 'tool-call', id: callId, name: 'grep', arguments: args }], source: { provider: 'p', model: 'm' } }),
    }, { surfaceOp: 'append' })
    caller.append('tool/call', { turn: 1, step: 1, callId, name: 'grep', arguments: args } as never)
    caller.append('tool/result', {
      turn: 1, step: 1, message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'no matches' }], isError: false }),
    } as never, { surfaceOp: 'append' })
    caller.append('step/end', { turn: 1, step: 1 })
    caller.append('step/start', { turn: 1, step: 2 })
    await ctx.sessions.flush(caller)

    let call = 0
    const execute = (name: string, args: unknown) => executeToolFixture(ctx, {
      name,
      arguments: args,
      callId: brandString<ToolCallId>(`integration-${++call}`),
      signal: new AbortController().signal,
      agent: fakeAgent(caller),
    })

    // Let the index take in the stored Session and the caller's live events before counting reads.
    await vi.waitFor(async () => { expect((await ctx.sessionSearch.search({ query: 'persisted integration needle' })).complete).toBe(true) })
    const list = vi.spyOn(ctx.sessionPersistence, 'list')
    const open = vi.spyOn(ctx.sessionPersistence, 'open')
    const stat = vi.spyOn(ctx.sessionPersistence, 'stat')
    const sessions = await execute('session_search', { query: 'persisted integration needle' })
    expect(list).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    expect(stat.mock.calls.map(([id]) => id)).toEqual([persisted])
    expect(sessions.isError).toBe(false)
    expect(textOf(sessions)).toContain('Session persisted')
    expect(textOf(sessions)).not.toContain('Session caller')
    const persistedEvents = await execute('session_event_search', { session_id: persisted, query: 'persisted integration needle' })
    expect(textOf(persistedEvents)).toContain('1. seq 2 | response |')
    const liveEvents = await execute('session_event_search', { query: 'live integration needle' })
    expect(liveEvents.isError).toBe(false)
    expect(textOf(liveEvents)).toContain('| tool-call |')
  })

  it('applies whole-millisecond time bounds through SQLite comparisons', { timeout: 20_000 }, async () => {
    const ctx = await mountComposition()
    const base = Date.parse('2026-07-24T00:00:00.000Z')
    const persisted = brandString<SessionId>('fractional-persisted')
    await storeSession(ctx, persisted, base, [
      assistantEvent(2, base + 123, 'fractional integration needle'),
      assistantEvent(3, base + 124, 'fractional integration needle'),
    ])
    const caller = await createLiveSession(ctx, {
      id: brandString<SessionId>('fractional-caller'),
      meta: { createdAt: base + 1_000, cwd: '/work' },
    })
    let call = 0
    const execute = (args: unknown) => executeToolFixture(ctx, {
      name: 'session_event_search',
      arguments: { session_id: persisted, query: 'fractional integration needle', ...args as object },
      callId: brandString<ToolCallId>(`fractional-integration-${++call}`),
      signal: new AbortController().signal,
      agent: fakeAgent(caller),
    })

    const lower = textOf(await execute({ time_from: '2026-07-24T00:00:00.12300001Z' }))
    expect(lower).toContain('seq 3')
    expect(lower).not.toContain('seq 2')
    const upper = textOf(await execute({ time_to: '2026-07-24T08:00:00.1239999+08:00' }))
    expect(upper).toContain('seq 2')
    expect(upper).not.toContain('seq 3')
    const between = textOf(await execute({
      time_from: '2026-07-24T00:00:00.12300001Z',
      time_to: '2026-07-24T08:00:00.1239999+08:00',
    }))
    expect(between).toContain('No prior event matches found.')
  })
})
