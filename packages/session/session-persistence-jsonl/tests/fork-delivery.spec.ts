/** Fork history retains delivery ownership without requiring a source relationship. */
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession, MemorySessionDataService, replaySessionFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { buildForkSeed, type SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { generationLogPath } from '../src/format.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

async function fixture(compression: 'none' | 'zstd') {
  const root = await mkdtemp(join(tmpdir(), 'dsh-fork-delivery-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(JsonlSessionPersistence, { root, compression })
  async function persist(session: SessionInterface) {
    const writer = await ctx.sessionPersistence.create(session.header, { inheritedEventCount: session.inheritedEventCount })
    try { await writer.append(session.snapshotEvents()) } finally { await writer.close() }
    return generationLogPath(root, undefined, session.id, 4, compression)
  }
  return { ctx, persist }
}

function delivered(session: SessionInterface): void {
  const start = session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  session.append('session-log-deepseek/delivery-accepted', {
    sessionId: session.id, sessionFormatVersion: 4, throughSeq: start.seq,
  })
}

describe.each(['none', 'zstd'] as const)('fork delivery persistence (%s)', (compression) => {
  it.each(['ordinary', 'nested', 'subagent', 'legacy'] as const)('restores %s fork history through read and write access', async (kind) => {
    const { ctx, persist } = await fixture(compression)
    const source = await createLiveSession(ctx, { id: brandString<SessionId>('source') })
    delivered(source)
    const sourceEvents = source.snapshotEvents()
    const sourceCut = sourceEvents.at(-1)!.seq
    const ordinary = await createLiveSession(ctx, {
      id: brandString<SessionId>('ordinary'),
      seed: buildForkSeed(sourceEvents, sourceCut),
      inheritedEventCount: SessionLogOffset(sourceCut + 1),
      meta: { isSeeded: true },
    })
    const ordinaryEvents = ordinary.snapshotEvents()
    const ordinaryCut = ordinaryEvents.at(-1)!.seq
    let child: SessionInterface
    if (kind === 'ordinary') child = ordinary
    else if (kind === 'nested') {
      child = await createLiveSession(ctx, {
        id: brandString<SessionId>('nested'),
        seed: buildForkSeed(ordinaryEvents, ordinaryCut),
        inheritedEventCount: SessionLogOffset(ordinaryCut + 1),
        meta: { isSeeded: true },
      })
    } else {
      child = await createLiveSession(ctx, {
        id: brandString<SessionId>(kind),
        seed: source.snapshotEvents(), inheritedEventCount: source.seq,
        meta: { parentSession: source.id, isSeeded: true, ...(kind === 'subagent' ? { origin: 'subagent' } : {}) },
      })
    }
    const path = await persist(child)
    const bytes = await readFile(path)
    for (const access of ['read', 'write'] as const) {
      try {
        const handle = await ctx.sessionPersistence.open(child.id, access)
        try {
          const stored = await handle.read()
          const restored = replaySessionFixture(ctx, {
            id: child.id, events: stored.events, header: handle.header,
            inheritedEventCount: handle.inheritedEventCount, eventState: stored.eventState,
          })
          expect(restored.snapshotEvents()).toEqual(child.snapshotEvents())
          expect(restored.inheritedEventCount).toBe(child.inheritedEventCount)
          expect(restored.header.parentSession).toBe(kind === 'subagent' || kind === 'legacy' ? source.id : undefined)
        } finally { await handle.close() }
      } finally {
        expect(await readFile(path)).toEqual(bytes)
      }
    }
  })

  it.each(['foreign-own', 'invalid-through', 'inherited-through'] as const)('refuses %s delivery without modifying the file', async (damage) => {
    const { ctx, persist } = await fixture(compression)
    const source = await createLiveSession(ctx, { id: brandString<SessionId>('source') })
    delivered(source)
    const events = source.snapshotEvents()
    const cut = events.at(-1)!.seq
    const invalidTarget = damage === 'inherited-through' ? source : await createLiveSession(ctx, {
      id: brandString<SessionId>('child'),
      seed: buildForkSeed(events, cut),
      inheritedEventCount: SessionLogOffset(cut + 1),
      meta: { isSeeded: true },
    })
    invalidTarget.append('session-log-deepseek/delivery-accepted', {
      sessionId: damage === 'foreign-own' ? source.id : invalidTarget.id,
      sessionFormatVersion: 4,
      throughSeq: damage === 'foreign-own' ? SessionSeq(0) : SessionSeq(invalidTarget.seq),
    })
    // When the source itself took the foreign receipt above, its fork inherits that receipt.
    const forkedEvents = source.snapshotEvents()
    const forkedCut = forkedEvents.at(-1)!.seq
    const child = damage === 'inherited-through' ? await createLiveSession(ctx, {
      id: brandString<SessionId>('inherited-through-fork-child'),
      seed: buildForkSeed(forkedEvents, forkedCut),
      inheritedEventCount: SessionLogOffset(forkedCut + 1),
      meta: { isSeeded: true },
    }) : invalidTarget
    const path = await persist(child)
    const bytes = await readFile(path)
    for (const access of ['read', 'write'] as const) {
      await expect(ctx.sessionPersistence.open(child.id, access)).rejects.toThrow(
        damage === 'foreign-own' ? 'wrong Session' : 'throughSeq must precede',
      )
      expect(await readFile(path)).toEqual(bytes)
    }
  })
})
