/** Unit tests for the discardable runtime event cache and transcript/tool-history resolvers. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  createDeveloperMessage,
  createSystemMessage,
  createUserMessage,
  MessageId,
  type ImageBlock,
  type ToolSchema,
} from '@deepseek-ai/dsh-llm'
import { SessionId, SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import {
  MISSING_TRANSCRIPT_EVENT,
  neededSeqsOf,
  resolveCompactionSpan,
  resolveToolHistory,
  resolveTranscriptNodes,
  SessionEventCache,
} from '../src/context.ts'
import type { ActiveNodeRef, AutoReviewFacts, CompactionBlock } from '../src/facts.ts'

const TOOL_A: ToolSchema = { name: 'alpha', description: 'Alpha v1', parameters: { type: 'object' } }
const TOOL_A_V2: ToolSchema = { name: 'alpha', description: 'Alpha v2', parameters: { type: 'object' } }
const TOOL_B: ToolSchema = { name: 'beta', description: 'Beta', parameters: { type: 'object' } }

function imageBlock(id: string): ImageBlock {
  return {
    type: 'image',
    attachment: {
      attachmentId: id as ImageBlock['attachment']['attachmentId'],
      mediaType: 'image/png',
      bytes: 4,
      width: 1,
      height: 1,
    },
  }
}

function emptyFacts(overrides: Partial<AutoReviewFacts> = {}): AutoReviewFacts {
  return {
    inheritedEventCount: SessionLogOffset(0),
    child: false,
    parentSession: null,
    awaitingCreationPrompt: false,
    ownCreationSeen: false,
    gestures: {},
    speakers: {},
    codes: {},
    headerSeqs: [],
    activeNodes: [],
    pendingCompaction: null,
    coveredCompaction: null,
    compactions: [],
    reviewCompactions: {},
    imageOffloads: {},
    ...overrides,
  }
}

async function createSession(id: string) {
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  return { ctx, session: await createLiveSession(ctx, { id: SessionId(id), meta: { cwd: '/workspace' } }) }
}

describe('neededSeqsOf & SessionEventCache', () => {
  it('collects header, system, active, and developer headerSeq', () => {
    const seqs = neededSeqsOf(
      [
        { kind: 'system', seq: SessionSeq(1) },
        { kind: 'developer', seq: SessionSeq(3), headerSeq: SessionSeq(2) },
        { kind: 'developer', seq: SessionSeq(4) },
        { kind: 'user', seq: SessionSeq(6), id: MessageId('u6'), speaker: 'user' },
      ],
      [SessionSeq(0)],
      SessionSeq(9),
    )
    expect([...seqs].toSorted((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 6, 9])
  })

  it('caches live events, backfills missing seqs on cold resolve, prunes, deletes, and clears', async () => {
    const { ctx, session } = await createSession('cache-ops')
    try {
      const cache = new SessionEventCache()
      const sys = session.append('system/message', { turn: 0, step: 0, message: createSystemMessage('Sys') }, { surfaceOp: 'append' })
      const u1 = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Hi' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
      const u2 = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Next' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
      // Uncached event type is ignored by observe().
      const turnStart = session.append('turn/start', { turn: 1 })

      // Prune on unknown session is a no-op.
      cache.prune(session.id, emptyFacts())

      // Cold resolve allocates bucket and fetches via readEvents().
      const spy = vi.spyOn(session, 'readEvents')
      const cold = await cache.resolve(session, new Set([sys.seq, u1.seq]))
      expect(spy).toHaveBeenCalledTimes(1)
      expect(cold.get(sys.seq)?.type).toBe('system/message')
      expect(cold.get(u1.seq)?.type).toBe('user/message')

      // Warm resolve hits cache without calling readEvents().
      cache.observe(session.id, turnStart)
      cache.observe(session.id, u2)
      const warm = await cache.resolve(session, new Set([sys.seq, u1.seq, u2.seq]))
      expect(spy).toHaveBeenCalledTimes(1)
      expect(warm.get(u2.seq)?.type).toBe('user/message')

      // Prune keeps active + uncovered compaction seqs and drops unreferenced u1.
      const block: CompactionBlock = {
        compactionId: 'c1',
        prevCompactionId: null,
        summarySeq: SessionSeq(99),
        headerSeqs: [],
        systemSeq: sys.seq,
        nodes: [],
        hasTrusted: false,
      }
      cache.prune(session.id, emptyFacts({
        activeNodes: [{ kind: 'user', seq: u2.seq, id: u2.data.id, speaker: 'user' }],
        compactions: [block],
      }))
      // Resolving u1 now requires readEvents again, while sys and u2 stay cached.
      await cache.resolve(session, new Set([sys.seq, u2.seq]))
      expect(spy).toHaveBeenCalledTimes(1)
      await cache.resolve(session, new Set([u1.seq]))
      expect(spy).toHaveBeenCalledTimes(2)

      // Delete drops one session; clear drops all sessions.
      cache.delete(session.id)
      await cache.resolve(session, new Set([u2.seq]))
      expect(spy).toHaveBeenCalledTimes(3)
      cache.clear()
      await cache.resolve(session, new Set([u2.seq]))
      expect(spy).toHaveBeenCalledTimes(4)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('resolveToolHistory', () => {
  it('reconstructs baseline, developer additions/removals, series/redeclaration resets, and mismatch fallback', async () => {
    const { ctx, session } = await createSession('tools')
    try {
      const h1 = session.append('request/header', {
        reason: 'initial',
        header: { config: { provider: 'test', model: 'm' }, tools: [TOOL_A] },
      })
      const h2 = session.append('request/header', {
        reason: 'change',
        header: { config: { provider: 'test', model: 'm' }, tools: [TOOL_A, TOOL_B] },
      })
      const devAdd = session.append('developer/message', {
        turn: 1,
        step: 1,
        message: createDeveloperMessage({
          content: [
            { type: 'text', text: 'Added beta' },
            { type: 'tool-addition', toolName: 'beta' },
          ],
          source: { kind: 'tool-registry' },
        }),
        headerSeq: h2.seq,
      }, { surfaceOp: 'append' })
      // Synthetic developer/message with an unresolved tool-addition name (missing from definitions).
      const devUnknown: SessionEvent<'developer/message'> = {
        seq: SessionSeq(90),
        time: 0,
        type: 'developer/message',
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createDeveloperMessage({
            content: [{ type: 'tool-addition', toolName: 'unknown' }],
            source: { kind: 'tool-registry' },
          }),
          headerSeq: h2.seq,
        },
      }
      const devRemove = session.append('developer/message', {
        turn: 1,
        step: 2,
        message: createDeveloperMessage({
          content: [
            { type: 'text', text: 'Removed alpha' },
            { type: 'tool-removal', toolName: 'alpha' },
          ],
          source: { kind: 'tool-registry' },
        }),
      }, { surfaceOp: 'append' })
      const h3 = session.append('request/header', {
        reason: 'change',
        header: { config: { provider: 'test', model: 'm' }, tools: [TOOL_B] },
      })

      const turnStart = session.append('turn/start', { turn: 1 })
      const events = new Map<SessionSeq, SessionEvent>([
        [h1.seq, h1],
        [h2.seq, h2],
        [devAdd.seq, devAdd],
        [devUnknown.seq, devUnknown],
        [devRemove.seq, devRemove],
        [h3.seq, h3],
        [turnStart.seq, turnStart],
      ])
      const nodes: ActiveNodeRef[] = [
        { kind: 'developer', seq: devAdd.seq, headerSeq: h2.seq },
        { kind: 'developer', seq: devRemove.seq },
      ]

      // Balanced additions + removals keep baseline [TOOL_A] with updates; unrelated event types are ignored.
      const balanced = resolveToolHistory([h1.seq, h2.seq, h3.seq, turnStart.seq], nodes, events)
      expect(balanced.tools).toEqual([TOOL_A])
      expect(balanced.updates).toEqual([
        { messageId: devAdd.data.message.id, additions: [TOOL_B] },
        { messageId: devRemove.data.message.id, additions: [] },
      ])
      // Missing referenced seq fails loud with MISSING_TRANSCRIPT_EVENT.
      expect(() => resolveToolHistory([h1.seq, SessionSeq(999)], nodes, events)).toThrow(HarnessError)
      try {
        resolveToolHistory([h1.seq, SessionSeq(999)], nodes, events)
      } catch (error) {
        expect(error).toBeInstanceOf(HarnessError)
        expect((error as HarnessError).code).toBe(MISSING_TRANSCRIPT_EVENT)
      }
      // Developer message referencing an unknown tool falls back when active/available diverge.
      const withUnknown = resolveToolHistory(
        [h1.seq, h2.seq],
        [{ kind: 'developer', seq: devUnknown.seq, headerSeq: h2.seq }],
        events,
      )
      expect(withUnknown).toEqual({ tools: [TOOL_A, TOOL_B], updates: [] })

      // Mismatch between active tools and tracked available set falls back to active tools with empty updates.
      const hEmpty = session.append('request/header', {
        reason: 'change',
        header: { config: { provider: 'test', model: 'm2' } },
      })
      events.set(hEmpty.seq, hEmpty)
      const mismatched = resolveToolHistory([h1.seq, hEmpty.seq], [], events)
      expect(mismatched).toEqual({ tools: [], updates: [] })

      // Redeclaring an existing tool schema resets baseline.
      const hRedeclare = session.append('request/header', {
        reason: 'change',
        header: { config: { provider: 'test', model: 'm' }, tools: [TOOL_A_V2] },
      })
      events.set(hRedeclare.seq, hRedeclare)
      const redeclared = resolveToolHistory([h1.seq, hRedeclare.seq], [], events)
      expect(redeclared).toEqual({ tools: [TOOL_A_V2], updates: [] })

      // startsSeries: true or reason: 'series' resets baseline.
      const hSeries = session.append('request/header', {
        reason: 'series',
        startsSeries: true,
        header: { config: { provider: 'test', model: 'm' }, tools: [TOOL_B] },
      })
      events.set(hSeries.seq, hSeries)
      const series = resolveToolHistory([h1.seq, hSeries.seq], [], events)
      expect(series).toEqual({ tools: [TOOL_B], updates: [] })
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('resolveTranscriptNodes & resolveCompactionSpan', () => {
  it('applies image offloads, resolves valid spans, and fails loud on missing or non-message events', async () => {
    const { ctx, session } = await createSession('transcript')
    try {
      const sys = session.append('system/message', { turn: 0, step: 0, message: createSystemMessage('Sys') }, { surfaceOp: 'append' })
      const turnStart = session.append('turn/start', { turn: 1 })
      const imgMsg = createUserMessage({
        content: [
          { type: 'text', text: 'Look' },
          imageBlock('img-a'),
          imageBlock('img-b'),
        ],
        source: { kind: 'user' },
      })
      const u1 = session.append('user/message', imgMsg, { surfaceOp: 'append' })
      const events = new Map<SessionSeq, SessionEvent>([
        [sys.seq, sys],
        [turnStart.seq, turnStart],
        [u1.seq, u1],
      ])

      const nodes = resolveTranscriptNodes(
        [{ kind: 'user', seq: u1.seq, id: imgMsg.id, speaker: 'user' }],
        events,
        { [String(u1.seq)]: [1] },
      )
      expect(nodes).toHaveLength(1)
      expect(nodes[0]!.speaker).toBe('user')
      expect(nodes[0]!.message.content[1]).toMatchObject({ type: 'image' })
      expect((nodes[0]!.message.content[1] as { offloaded?: boolean }).offloaded).toBeUndefined()
      expect(nodes[0]!.message.content[2]).toMatchObject({ type: 'image', offloaded: true })

      // Missing event and non-message event fail loud with MISSING_TRANSCRIPT_EVENT.
      const missingRef: ActiveNodeRef[] = [{ kind: 'system', seq: SessionSeq(999) }]
      expect(() => resolveTranscriptNodes(missingRef, events, {})).toThrow(
        expect.objectContaining({ code: MISSING_TRANSCRIPT_EVENT }),
      )
      const nonMessageRef: ActiveNodeRef[] = [{ kind: 'system', seq: turnStart.seq }]
      expect(() => resolveTranscriptNodes(nonMessageRef, events, {})).toThrow(
        expect.objectContaining({ code: MISSING_TRANSCRIPT_EVENT }),
      )

      // resolveCompactionSpan with systemSeq: null and valid systemSeq.
      const spanNoSys = resolveCompactionSpan({
        compactionId: 'c1',
        prevCompactionId: null,
        summarySeq: SessionSeq(10),
        headerSeqs: [],
        systemSeq: null,
        nodes: [{ kind: 'user', seq: u1.seq, id: imgMsg.id, speaker: 'user' }],
        hasTrusted: true,
      }, events, {})
      expect(spanNoSys.system).toBeUndefined()
      expect(spanNoSys.nodes).toHaveLength(1)

      const spanWithSys = resolveCompactionSpan({
        compactionId: 'c1b',
        prevCompactionId: null,
        summarySeq: SessionSeq(10),
        headerSeqs: [],
        systemSeq: sys.seq,
        nodes: [],
        hasTrusted: false,
      }, events, {})
      expect(spanWithSys.system?.role).toBe('system')

      // Missing or non-message systemSeq fails loud with MISSING_TRANSCRIPT_EVENT.
      expect(() => resolveCompactionSpan({
        compactionId: 'c2',
        prevCompactionId: 'c1',
        summarySeq: SessionSeq(11),
        headerSeqs: [],
        systemSeq: SessionSeq(999),
        nodes: [],
        hasTrusted: false,
      }, events, {})).toThrow(expect.objectContaining({ code: MISSING_TRANSCRIPT_EVENT }))

      expect(() => resolveCompactionSpan({
        compactionId: 'c3',
        prevCompactionId: 'c1',
        summarySeq: SessionSeq(12),
        headerSeqs: [],
        systemSeq: turnStart.seq,
        nodes: [],
        hasTrusted: false,
      }, events, {})).toThrow(expect.objectContaining({ code: MISSING_TRANSCRIPT_EVENT }))
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
