/** `session-persistence/flush` reports for JSONL appends, format migrations, and provider teardown. @module */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { meta, oneTurnLog } from '../../session-persistence/tests/contract.ts'
import { generationLogPath } from '../src/format.ts'

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

/** Mount the JSONL plugin with a recording `session-persistence/flush` listener. */
async function mount() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-jsonl-flush-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  const batches: (readonly SessionId[])[] = []
  ctx.on('session-persistence/flush', (ids) => { batches.push(ids) })
  await ctx.use(SessionStore)
  await ctx.use(MemorySessionDataService)
  const provider = ctx.use(JsonlSessionPersistence, { root, compression: 'none' })
  await provider
  return { root, ctx, provider, batches }
}

it('reports an append to an already-materialized Session', async () => {
  const { ctx, batches } = await mount()
  const header = meta('appended', '/work')
  const [first, ...rest] = oneTurnLog()
  const writer = await ctx.sessionPersistence.create(header)
  try {
    await writer.append(first === undefined ? [] : [first])
    ctx.sessionPersistence.drainFlushed()
    batches.length = 0
    await writer.append(rest)
    ctx.sessionPersistence.drainFlushed()
    expect(batches).toEqual([[header.id]])
  } finally {
    await writer.close()
  }
})

it('reports a format migration that a write open publishes', async () => {
  const { root, ctx, batches } = await mount()
  const id = brandString<SessionId>('migrated')
  const path = generationLogPath(root, undefined, id, 3, 'none')
  const rows = [
    { type: 'session', version: 3, id, createdAt: 1, isSeeded: false, delegationDepth: 0 },
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, rows.map(row => `${JSON.stringify(row)}\n`).join(''))
  const writer = await ctx.sessionPersistence.open(id, 'write')
  try {
    expect(writer.header.version).toBe(SESSION_FORMAT_VERSION)
    ctx.sessionPersistence.drainFlushed()
    expect(batches).toEqual([[id]])
  } finally {
    await writer.close()
  }
})

it('reports the final write of buffered live events when the provider is disposed', async () => {
  const { ctx, provider, batches } = await mount()
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('live') })
  await ctx.sessionPersistence.create(session.header)
  session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(batches).toEqual([])
  await provider.dispose()
  expect(batches).toEqual([[session.id]])
})
