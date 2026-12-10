import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { fixtureLive } from './fixtures.ts'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type ToolCallId, createMessage } from '@deepseek-ai/dsh-llm'
import type { MessageSource } from '@deepseek-ai/dsh-llm'
import { buildForkSeed, type SessionId, SessionLogOffset, SessionSeq, TOOL_NOT_STARTED, TOOL_OUTCOME_UNKNOWN } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SurfaceEvent, TurnEndReason } from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'test/log-only': { value: string }
    /** Stands in for a plugin's open/close bracket (`compaction/start`). */
    'test/bracket-open': { id: string }
  }
}

async function setup(): Promise<Context> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  return ctx
}

/** Build a seeded child through the retained public seed and Session construction primitives. */
async function forkLive(
  ctx: Context,
  source: SessionInterface,
  boundary: SessionSeq | undefined,
  childId: SessionId,
): Promise<SessionInterface> {
  const events = source.snapshotEvents()
  const at = boundary ?? events.at(-1)?.seq
  const seed = at === undefined ? [] : buildForkSeed(events, at)
  return (await fixtureLive(ctx, childId, {
    seed,
    inheritedEventCount: SessionLogOffset(at === undefined ? 0 : at + 1),
    meta: {
      ...source.header.cwd === undefined ? {} : { cwd: source.header.cwd },
      isSeeded: true,
    },
  }))
}

function appendClosedTurn(
  session: SessionInterface,
  turn: number,
  text = `hello ${turn}`,
  reason: TurnEndReason = { kind: 'completed' },
): void {
  session.append('turn/start', { turn })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('turn/end', { turn, reason })
}

function firstUserMessage(events: readonly SessionEvent[]): SessionEvent<'user/message'> {
  const event = events.find((e): e is SessionEvent<'user/message'> => e.type === 'user/message')
  if (event === undefined) throw new Error('missing user/message')
  return event
}

function lastSeq(session: SessionInterface): SessionSeq {
  const event = session.snapshotEvents().at(-1)
  if (event === undefined) throw new Error('missing last event')
  return event.seq
}

/** A seeded child's fork-inherited prefix. */
function inherited(session: SessionInterface): readonly SessionEvent[] {
  return session.snapshotEvents(SessionLogOffset(0), session.inheritedEventCount)
}

describe('fork boundaries inside an open turn', () => {
  /** Open turn 2 after a closed turn 1 and return the source. */
  async function openTurnSource(id: string): Promise<{ ctx: Context; source: SessionInterface }> {
    const ctx = await setup()
    const source = (await fixtureLive(ctx, brandString<SessionId>(id)))
    appendClosedTurn(source, 1, 'first')
    source.append('turn/start', { turn: 2 })
    return { ctx, source }
  }

  /** Append the open step + assistant tool request of turn 2. */
  function appendToolRequest(session: SessionInterface, callId: ToolCallId): void {
    session.append('step/start', { turn: 2, step: 1 })
    session.append('assistant/message', {
      stream: [],
      turn: 2, step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'tool-call', id: callId, name: 'bash', arguments: '{}' }],
        source: {
          kind: 'model',
          ...{ provider: 'mock', model: 'mock' },
        },
      }),
    }, { surfaceOp: 'append' })
  }

  it('closes an empty open turn with a synthetic turn/end {forked} outside seedLength', async () => {
    const { ctx, source } = await openTurnSource('open-empty')

    const child = (await forkLive(ctx, source, lastSeq(source), brandString<SessionId>('open-empty-child')))

    const seed = child.snapshotEvents()
    expect(seed.slice(0, source.snapshotEvents().length)).toEqual(source.snapshotEvents())
    expect(seed.at(-1)).toMatchObject({
      type: 'turn/end',
      data: { turn: 2, reason: { kind: 'forked' } },
    })
    // The closer is child work: `seedLength` names only events that exist in
    // the parent's log, so telemetry receivers stitching a fork's prefix from
    // the parent's stream on `(parent_id, seed_length)` read exactly the
    // copied prefix.
    expect(child.inheritedEventCount).toBe(source.snapshotEvents().length)
  })

  it('closes only the turn when the cut lands on a closed step boundary', async () => {
    const { ctx, source } = await openTurnSource('open-step-closed')
    source.append('step/start', { turn: 2, step: 1 })
    source.append('assistant/message', {
      stream: [],
      turn: 2, step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'step done' }],
        source: {
          kind: 'model',
          ...{ provider: 'mock', model: 'mock' },
        },
      }),
    }, { surfaceOp: 'append' })
    source.append('step/end', { turn: 2, step: 1 })

    const child = (await forkLive(ctx, source, lastSeq(source), brandString<SessionId>('open-step-closed-child')))

    expect(child.snapshotEvents().slice(source.snapshotEvents().length + 1).map(e => e.type)).toEqual(['turn/end'])
  })

  it('answers an assistant call cut before its tool/call with a forked not-started error result', async () => {
    const { ctx, source } = await openTurnSource('open-not-started')
    appendToolRequest(source, brandString<ToolCallId>('call-ns'))

    const child = (await forkLive(ctx, source, lastSeq(source), brandString<SessionId>('open-not-started-child')))

    const closers = child.snapshotEvents().slice(source.snapshotEvents().length + 1)
    expect(closers.map(e => e.type)).toEqual(['tool/result', 'step/end', 'turn/end'])
    const result = closers[0]!
    expect(result.type === 'tool/result' && result.data).toMatchObject({
      message: {
        id: expect.stringMatching(/^forked-tool-result-call-ns-/) as unknown,
        source: { callId: brandString<ToolCallId>('call-ns') },
      },
      error: { name: 'ToolNotStartedError', code: TOOL_NOT_STARTED },
    })
    // The synthetic result is part of the child's model-visible history, not a
    // request-time patch: the derived messages end with the error tool result.
    const derived = child.deriveMessages()
    expect(derived.at(-1)).toMatchObject({
      role: 'tool',
      source: { kind: 'tool', callId: brandString<ToolCallId>('call-ns') },
      toolCallId: brandString<ToolCallId>('call-ns'),
      isError: true,
      content: [{ type: 'text' }],
    })
  })

  it('answers a dispatched call cut before its result with an unknown-outcome error citing the tool/call', async () => {
    const { ctx, source } = await openTurnSource('open-unknown')
    appendToolRequest(source, brandString<ToolCallId>('call-uo'))
    const call = source.append('tool/call', { turn: 2, step: 1, callId: brandString<ToolCallId>('call-uo'), name: 'bash', arguments: '{}' })

    const child = (await forkLive(ctx, source, lastSeq(source), brandString<SessionId>('open-unknown-child')))

    const closers = child.snapshotEvents().slice(source.snapshotEvents().length + 1)
    expect(closers.map(e => e.type)).toEqual(['tool/result', 'step/end', 'turn/end'])
    const result = closers[0]!
    expect(result.type === 'tool/result' && result.data.error).toEqual({
      name: 'ToolOutcomeUnknownError', code: TOOL_OUTCOME_UNKNOWN,
    })
    expect((result as SurfaceEvent).sourceEventSeqs).toEqual([call.seq])
  })

  it('omits a failed assistant attempt from derived history', async () => {
    const { ctx, source } = await openTurnSource('open-mid-stream')
    source.append('step/start', { turn: 2, step: 1 })
    source.append('assistant/attempt', {
      turn: 2, step: 1, stream: [],
    })

    const child = (await forkLive(ctx, source, lastSeq(source), brandString<SessionId>('open-mid-stream-child')))

    expect(child.snapshotEvents().slice(source.snapshotEvents().length + 1).map(e => e.type)).toEqual(['step/end', 'turn/end'])
    expect(child.deriveMessages().some(message => message.role === 'assistant')).toBe(false)
  })

  it.each([false, true])('preserves a closed step with an unanswered call (turn ended: %s)', async (turnEnded) => {
    const { ctx, source } = await openTurnSource('dangling-closed-step')
    appendToolRequest(source, brandString<ToolCallId>('call-dangling'))
    source.append('tool/call', {
      turn: 2, step: 1, callId: brandString<ToolCallId>('call-dangling'), name: 'bash', arguments: '{}',
    })
    source.append('step/end', { turn: 2, step: 1 })
    if (turnEnded) {
      source.append('turn/end', {
        turn: 2, reason: { kind: 'error', error: { message: 'scheduler failed', code: 'UNKNOWN' } },
      })
    }
    const copiedPrefix = source.snapshotEvents()

    const child = (await forkLive(ctx, source, undefined, brandString<SessionId>(`${source.id}-fork`)))

    expect(inherited(child).slice(0, copiedPrefix.length)).toEqual(copiedPrefix)
    expect(child.snapshotEvents().slice(copiedPrefix.length + 1)).toEqual(turnEnded ? [] : [{
      type: 'turn/end', seq: SessionSeq(copiedPrefix.length + 1), time: copiedPrefix.at(-1)!.time,
      data: { turn: 2, reason: { kind: 'forked' } },
    }])
    expect(child.inheritedEventCount).toBe(copiedPrefix.length)
    expect(child.deriveMessages()).toEqual(source.deriveMessages())
  })

  it('leaves a plugin bracket left open at the cut untouched (log-only locks belong to their owner)', async () => {
    const { ctx, source } = await openTurnSource('open-bracket')
    source.append('test/bracket-open', { id: 'op-live' })

    const child = (await forkLive(ctx, source, lastSeq(source), brandString<SessionId>('open-bracket-child')))

    const closers = child.snapshotEvents().slice(source.snapshotEvents().length + 1)
    expect(closers.map(e => e.type)).toEqual(['turn/end'])
    // The unmatched bracket sits before the child's end-seed marker, so its
    // owning plugin decides its staleness from that boundary.
    expect(child.snapshotEvents()[child.inheritedEventCount]).toMatchObject({ type: 'session/end-seed', data: { inherited: true } })
  })
})

describe('fork boundaries around a surface replacement', () => {
  /**
   * A source whose open turn 2 replaces turn 1's user message with a summary
   * (the compaction surface pattern: a `user/message` with a range replace op).
   */
  async function replacementSource(id: string): Promise<{
    ctx: Context
    source: SessionInterface
    replacedSeq: SessionSeq
    replacementSeq: SessionSeq
  }> {
    const ctx = await setup()
    const source = (await fixtureLive(ctx, brandString<SessionId>(id)))
    appendClosedTurn(source, 1, 'original request')
    const replacedSeq = firstUserMessage(source.snapshotEvents()).seq
    source.append('turn/start', { turn: 2 })
    const replacement = source.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'summary of earlier work' }],
      source: {
        kind: 'compact-checkpoint',
        compactionId: 'open-bracket' as Extract<MessageSource, { readonly kind: 'compact-checkpoint' }>['compactionId'],
      },
    }), {
      surfaceOp: { op: 'replace', startSeq: replacedSeq, endSeq: replacedSeq },
      sourceEventSeqs: [replacedSeq],
    })
    return { ctx, source, replacedSeq, replacementSeq: replacement.seq }
  }

  it('derives the original message for a cut before the replacement', async () => {
    const { ctx, source, replacementSeq } = await replacementSource('replace-before')

    const child = (await forkLive(ctx, source, SessionSeq(replacementSeq - 1), brandString<SessionId>('replace-before-child')))

    expect(child.deriveMessages().map(message => message.content)).toEqual([
      [{ type: 'text', text: 'original request' }],
    ])
  })

  it('derives the compacted surface for a cut after the replacement', async () => {
    const { ctx, source, replacementSeq } = await replacementSource('replace-after')

    const child = (await forkLive(ctx, source, replacementSeq, brandString<SessionId>('replace-after-child')))

    expect(child.deriveMessages().map(message => message.content)).toEqual([
      [{ type: 'text', text: 'summary of earlier work' }],
    ])
    expect(child.snapshotEvents().at(-1)).toMatchObject({
      type: 'turn/end',
      data: { turn: 2, reason: { kind: 'forked' } },
    })
  })
})
