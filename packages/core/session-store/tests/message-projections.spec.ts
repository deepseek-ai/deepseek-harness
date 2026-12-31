import { memoryContext } from './context.ts'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { fixtureLive, fixturePrepared, fixtureSession } from './fixtures.ts'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import SessionStore, { foldSurface } from '../src/index.ts'
import { type SessionId, SessionSeq, SessionLogOffset, deriveEventMessage } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionMessageProjection } from '@deepseek-ai/dsh-session'
import { MESSAGE_PROJECTION_EVENT_TYPES } from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import { SurfaceManager } from '../src/surface.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'test/project': { seq: SessionSeq; text: string }
  }
}

const projection: SessionMessageProjection<'test/project'> = {
  type: 'test/project',
  project(event, context) {
    const source = context.events[event.data.seq - context.baseSeq]!
    const original = deriveEventMessage(source, context.messages)!
    if (event.data.text === 'reject') throw new Error('rejected decision')
    return new Map([[source.seq, deepFreeze({ ...original, content: [{ type: 'text' as const, text: event.data.text }] })]])
  },
}

const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

function input(session: SessionInterface) {
  return session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'original' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
}

describe('plugin-owned message projections', () => {
  it('refuses required events when no interpreter is supplied', async () => {
    const ctx = await memoryContext()
    const type = [...MESSAGE_PROJECTION_EVENT_TYPES][0]!
    const event = { type, seq: SessionSeq(0), time: 0, data: {} } as SessionEvent
    const session = (await fixtureSession(ctx, brandString<SessionId>('missing')))
    expect(() => session.append(event.type as 'test/project', event.data as never)).toThrow(/requires a message projection/)
    expect(() => foldSurface([event])).toThrow(/requires a message projection/)
    await expect(fixtureSession(ctx, session.id, [event])).rejects.toThrow(/requires a message projection/)
    expect(session.seq).toBe(0)
  })

  it('applies generic decisions atomically and replays them through detached folds', async () => {
    const ctx = await memoryContext()
    const definitions = [projection]
    const session = (await fixtureSession(ctx, brandString<SessionId>('pure'), undefined, undefined, undefined, definitions))
    const source = input(session)
    const original = session.deriveMessages()
    expect(() => session.append('test/project', { seq: source.seq, text: 'reject' })).toThrow('rejected decision')
    expect(session.deriveMessages()).toEqual(original)
    session.append('test/project', { seq: source.seq, text: 'projected' })
    expect(session.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'projected' }])
    expect(session.surface.replaceGeneration).toBe(0)
    expect(session.surface.contentGeneration).toBe(1)
    const folded = foldSurface(session.snapshotEvents(), definitions)
    expect(deriveEventMessage(source, folded.projectedMessages)).toEqual(session.deriveMessages()[0])
    expect(source.data.content).toEqual([{ type: 'text', text: 'original' }])
  })

  it.each(['projected', 'reject'])('admits message projections through array append (%s)', async (text) => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('array-projection'), undefined, undefined, undefined, [projection]))
    const original = createUserMessage({ content: [{ type: 'text', text: 'original' }], source: { kind: 'user' } })
    const append = () => session.append([
      ['user/message', original, { surfaceOp: 'append' }],
      ['test/project', { seq: SessionSeq(0), text }],
    ])
    if (text === 'reject') {
      expect(append).toThrow('rejected decision')
      expect(session.seq).toBe(0)
      expect(session.deriveMessages()).toEqual([])
    } else {
      append()
      expect(session.deriveMessages()[0]?.content).toEqual([{ type: 'text', text }])
      expect(session.surface.contentGeneration).toBe(1)
    }
  })

  it('registers by fiber and refuses cached or pending decisions after disposal', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    const fiber = ctx.use({
      inject: ['sessions'],
      apply(owner: Context) { owner.sessions.registerMessageProjection(projection) },
    })
    await fiber
    expect(() => ctx.sessions.registerMessageProjection(projection)).toThrow(/already registered/)
    const live = (await fixtureLive(ctx, brandString<SessionId>('live')))
    const source = input(live)
    live.append('test/project', { seq: source.seq, text: 'changed' })
    const pending = (await fixtureLive(ctx, brandString<SessionId>('pending')))
    input(pending)
    pending.append('test/project', { seq: source.seq, text: 'changed' })
    const before = live.deriveMessages()
    const childId = brandString<SessionId>('fork-child')
    const child = (await fixtureLive(ctx, childId, {
      seed: [...live.snapshotEvents()],
      meta: { ...live.header, id: childId },
      inheritedEventCount: live.inheritedEventCount,
      eventState: 'shared-frozen',
    }))
    expect(child.deriveMessages()).toEqual(before)
    const restored = (await fixturePrepared(ctx, brandString<SessionId>('restore'), {
      seed: [...live.snapshotEvents()], meta: { ...live.header, id: brandString<SessionId>('restore') },
      inheritedEventCount: live.inheritedEventCount, eventState: 'shared-frozen',
    }))
    ctx.effect(() => ctx.sessions.enter(restored))
    ctx.sessions.announce(restored)
    expect(restored.deriveMessages()).toEqual(before)
    await fiber.dispose()
    expect(ctx.sessions.messageProjections).toEqual([])
    for (const session of [live, pending, child, restored]) {
      expect(() => session.deriveMessages()).toThrow(/was removed or replaced/)
      expect(() => session.deriveEventMessage(source)).toThrow(/was removed or replaced/)
      expect(() => session.surface.replaceGeneration).toThrow(/was removed or replaced/)
      expect(() => session.surface.contentGeneration).toThrow(/was removed or replaced/)
      expect(() => session.append('turn/start', { turn: 1 })).toThrow(/was removed or replaced/)
    }
    expect(before[0]?.content).toEqual([{ type: 'text', text: 'changed' }])
  })

  it('applies a supplied interpreter to a loaded window with absolute sequences', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('window'), undefined, undefined, undefined, [projection]))
    input(session)
    const source = input(session)
    session.append('test/project', { seq: source.seq, text: 'window' })
    const events = session.snapshotEvents().slice(1)
    const surface = new SurfaceManager(events, SessionLogOffset(1), [projection])
    expect(surface.nodes).toEqual([source.seq])
    expect(surface.deriveEventMessage(source)?.content).toEqual([{ type: 'text', text: 'window' }])
  })

  it('does not retain an interpreter for a candidate that never committed', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('candidate')))
    const source = input(session)
    const definitions: SessionMessageProjection[] = [projection]
    const surface = new SurfaceManager(session.snapshotEvents(), undefined, definitions)
    surface.validateNext({ type: 'test/project', seq: SessionSeq(1), time: 0, data: { seq: source.seq, text: 'unused' } })
    definitions.length = 0
    expect(surface.deriveEventMessage(source)).toBe(source.data)
  })
})
