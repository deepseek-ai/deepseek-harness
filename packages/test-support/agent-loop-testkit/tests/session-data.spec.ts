/** Non-durable SessionData for AgentLoop tests, and the persisted service the prerequisites mount. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { buildSessionHeader, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { Session } from '@deepseek-ai/dsh-session-store'
import { describe, expect, it } from 'vitest'
import { MemorySessionDataService, mountAgentLoopTestDependencies } from '../src/index.ts'

const id = (raw: string): SessionId => brandString<SessionId>(raw)
const prefix: SessionEvent[] = [
  { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } },
  { type: 'turn/end', seq: SessionSeq(1), time: 1, data: { turn: 1, reason: { kind: 'completed' } } },
]

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

function mountedMemory(ctx: Context): MemorySessionDataService {
  const provider = ctx.get('sessionData')
  if (!(provider instanceof MemorySessionDataService)) throw new Error('MemorySessionDataService is not mounted')
  return provider
}

describe('MemorySessionDataService', () => {
  it('creates data in memory, marking a fork child at its inherited cut', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    const fresh = await ctx.sessionData.create(buildSessionHeader(id('memory-fresh')))
    expect(fresh.seq).toBe(0)
    const child = await ctx.sessionData.create(buildSessionHeader(id('memory-fork'), { isSeeded: true }), {
      seed: prefix, inheritedEventCount: SessionLogOffset(2), parentSource: { sessionId: id('parent'), endSeq: SessionLogOffset(2) },
    })
    expect(child.snapshotEvents().map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    const replay = await ctx.sessionData.create(buildSessionHeader(id('memory-replay')), { seed: prefix })
    expect(replay.seq).toBe(2)
    await ctx.fiber.dispose()
  })

  it('restores decoded logs with the requested aliasing and independent writable data', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    const memory = mountedMemory(ctx)
    const header = buildSessionHeader(id('memory-restore'))
    const adopted = [...prefix]
    const detached = memory.replayDecodedLog({
      header, events: adopted, inheritedEventCount: SessionLogOffset(0), eventState: 'detached',
    })
    const frozen = deepFreeze(prefix.map(event => structuredClone(event)))
    const shared = memory.replayDecodedLog({
      header: buildSessionHeader(id('memory-restore-shared')),
      events: frozen, inheritedEventCount: SessionLogOffset(0), eventState: 'shared-frozen',
    })

    expect(detached.eventAt(SessionSeq(0))).toBe(adopted[0])
    expect(shared.eventAt(SessionSeq(0))).toBe(frozen[0])
    const first = Session.fromData(detached, { mode: 'restore' })
    const second = Session.fromData(shared, { mode: 'restore' })
    expect(first.snapshotEvents().map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    expect(second.snapshotEvents().map(event => event.type)).toEqual(['turn/start', 'turn/end', 'session/end-seed'])
    expect(first.snapshotEvents()[0]).toBe(adopted[0])
    expect(second.snapshotEvents()[0]).toBe(frozen[0])
    first.append('turn/start', { turn: 2 })
    expect(first.seq).toBe(4)
    expect(second.seq).toBe(3)
    await ctx.fiber.dispose()
  })

  it('rejects a decoded log that fails validation', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    expect(() => mountedMemory(ctx).replayDecodedLog({
      header: buildSessionHeader(id('memory-bad-seq')),
      events: [{ type: 'turn/start', seq: SessionSeq(5), time: 0, data: { turn: 1 } }],
      inheritedEventCount: SessionLogOffset(0),
      eventState: 'detached',
    })).toThrow('event at index 0 has seq 5 (expected 0)')
    await ctx.fiber.dispose()
  })

  it('reports every write and read open as not found', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    const absent = new SessionPersistenceNotFoundError(id('absent'))
    await expect(ctx.sessionData.open(id('absent'), { mode: 'write' })).rejects.toThrow(absent)
    await expect(ctx.sessionData.open(id('absent'), { mode: 'read' })).rejects.toThrow(absent)
    await ctx.fiber.dispose()
  })
})

describe('mountAgentLoopTestDependencies', () => {
  it('mounts the persisted SessionData service', async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    expect(ctx.get('sessionData')).toBeInstanceOf(PersistedSessionDataService)
    await ctx.fiber.dispose()
  })
})
