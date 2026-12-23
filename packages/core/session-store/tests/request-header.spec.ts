/** Request-header canonicalization and equality, the request-header and request-context state definitions, and their Session reads. */

import { memoryContext } from './context.ts'
import { fixtureSession } from './fixtures.ts'
import { Session } from '../src/index.ts'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { type SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { EpochHeader, RequestContext, SessionEvent } from '@deepseek-ai/dsh-session'
import {
  canonicalHeader, headerEquals, requestContextStateDefinition, requestHeaderStateDefinition,
} from '../src/request-header.ts'
import { toolHistoryStateDefinition } from '../src/tool-history.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'

const CONFIG = { provider: 'mock', model: 'm' }

function tool(name: string, description = 'd'): ToolSchema {
  return { name, description, parameters: { type: 'object' } }
}

describe('canonicalHeader', () => {
  it('normalizes empty optional fields to absence and preserves populated fields', () => {
    expect(canonicalHeader({
      config: CONFIG,
      adapterDefaults: {},
      tools: [],
    })).toEqual({ config: CONFIG })
    const full = canonicalHeader({
      config: { ...CONFIG, maxTokens: 256_000 },
      adapterDefaults: { maxTokens: true },
      tools: [tool('a')],
    })
    expect(full).toEqual({
      config: { ...CONFIG, maxTokens: 256_000 },
      adapterDefaults: { maxTokens: true },
      tools: [tool('a')],
    })
  })
})

describe('headerEquals', () => {
  const base = canonicalHeader({ config: CONFIG, tools: [tool('a')] })

  it('compares every canonical field and preserves tool order', () => {
    expect(headerEquals(base, structuredClone(base))).toBe(true)
    expect(headerEquals(base, { ...base, config: { provider: 'mock', model: 'other' } })).toBe(false)
    expect(headerEquals(base, {
      ...base,
      config: { ...base.config, reasoningEffort: brandString<ReasoningEffortId>('high') },
    })).toBe(false)
    expect(headerEquals(
      { ...base, config: { ...base.config, maxTokens: 256_000 } },
      {
        ...base,
        config: { ...base.config, maxTokens: 256_000 },
        adapterDefaults: { maxTokens: true },
      },
    )).toBe(false)
    expect(headerEquals(base, { ...base, tools: [] })).toBe(false)
    expect(headerEquals(base, { ...base, tools: [tool('a', 'changed')] })).toBe(false)
    expect(headerEquals({ config: CONFIG, tools: [tool('a'), tool('b')] }, { config: CONFIG, tools: [tool('b'), tool('a')] })).toBe(false)
  })

  it('treats absent and empty tool arrays as equivalent canonical absence', () => {
    expect(headerEquals({ config: CONFIG }, { config: CONFIG, tools: [] })).toBe(true)
    expect(headerEquals({ config: CONFIG, tools: [] }, { config: CONFIG })).toBe(true)
    expect(headerEquals({ config: CONFIG }, { config: CONFIG })).toBe(true)
  })
})

const TURN_START: SessionEvent = { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }

describe('requestHeaderStateDefinition', () => {
  const header: EpochHeader = { config: CONFIG, tools: [tool('baseline')] }

  it('is keyed requestHeader and starts at null, which an event of another type keeps', () => {
    expect(requestHeaderStateDefinition.key).toBe('requestHeader')
    const initial = requestHeaderStateDefinition.init()
    expect(initial).toBeNull()
    expect(requestHeaderStateDefinition.apply(initial, TURN_START)).toBeNull()
  })

  it('keeps the same state object across an event of another type', () => {
    expect(requestHeaderStateDefinition.apply(header, TURN_START)).toBe(header)
  })

  it.each([null, header])('replaces the state %j with the canonical header of a request/header event', (state) => {
    const logged: EpochHeader = { config: { provider: 'mock', model: 'other' }, adapterDefaults: {}, tools: [] }
    const event: SessionEvent = { type: 'request/header', seq: SessionSeq(1), time: 1, data: { header: logged, reason: 'change' } }
    const next = requestHeaderStateDefinition.apply(state, event)
    expect(next).toEqual({ config: { provider: 'mock', model: 'other' } })
    expect(next).not.toBe(logged)
    expect(logged).toEqual({ config: { provider: 'mock', model: 'other' }, adapterDefaults: {}, tools: [] })
  })

  it('folds a log from its init to the latest full snapshot and skips unrelated events', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('fold')))
    session.append('turn/start', { turn: 1 })
    session.append('request/header', { header: { config: CONFIG, tools: [tool('first')] }, reason: 'initial' })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('request/header', { header: { config: { provider: 'mock', model: 'other' } }, reason: 'change' })
    expect(session.snapshotEvents().reduce<EpochHeader | null>(requestHeaderStateDefinition.apply, requestHeaderStateDefinition.init()))
      .toEqual({ config: { provider: 'mock', model: 'other' } })
    expect(session.readonlyView().getState(requestHeaderStateDefinition.key)?.value).toEqual({ config: { provider: 'mock', model: 'other' } })
  })
})

describe('requestContextStateDefinition', () => {
  const context: RequestContext = { provider: 'mock', model: 'm', contextWindow: 128_000 }

  it('is keyed requestContext and starts at null, which an event of another type keeps', () => {
    expect(requestContextStateDefinition.key).toBe('requestContext')
    const initial = requestContextStateDefinition.init()
    expect(initial).toBeNull()
    expect(requestContextStateDefinition.apply(initial, TURN_START)).toBeNull()
  })

  it('keeps the same state object across an event of another type', () => {
    expect(requestContextStateDefinition.apply(context, TURN_START)).toBe(context)
  })

  it.each([null, context])('replaces the state %j with a copy of a request/context event\'s data', (state) => {
    const data: RequestContext = { provider: 'mock', model: 'later', contextWindow: 256_000 }
    const next = requestContextStateDefinition.apply(state, { type: 'request/context', seq: SessionSeq(1), time: 1, data })
    expect(next).toEqual(data)
    expect(next).not.toBe(data)
  })
})

describe('Session.requestHeader', () => {
  it('distinguishes a missing header state from a registered state before the first model request', async () => {
    const ctx = await memoryContext()
    const session = await fixtureSession(ctx, brandString<SessionId>('header-state'))
    const data = session.readonlyView()
    expect(Session.readRequestHeader(data)).toBeNull()
    session.append('request/header', { header: { config: CONFIG }, reason: 'initial' })
    expect(Session.readRequestHeader(data)).toEqual({ config: CONFIG })
    vi.spyOn(data, 'getState').mockReturnValueOnce(undefined)
    expect(Session.readRequestHeader(data)).toBeUndefined()
  })

  it('reads undefined from an empty log', async () => {
    const ctx = await memoryContext()
    expect((await fixtureSession(ctx, brandString<SessionId>('no-header'))).requestHeader()).toBeUndefined()
  })

  it('reads undefined from a log that holds only request/context events', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('context-only')))
    session.append('turn/start', { turn: 1 })
    session.append('request/context', { provider: 'mock', model: 'm' })
    expect(session.requestHeader()).toBeUndefined()
    expect(session.requestContext()).toEqual({ provider: 'mock', model: 'm' })
  })

  it('returns one deeply frozen header per state and a new one after the next header event', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('frozen-header')))
    session.append('turn/start', { turn: 1 })
    session.append('request/header', { header: { config: CONFIG, tools: [tool('first')] }, reason: 'initial' })
    const held = session.requestHeader()
    if (held === undefined) throw new Error('expected a folded header')
    expect(held).toEqual({ config: CONFIG, tools: [tool('first')] })
    expect(Object.isFrozen(held)).toBe(true)
    expect(Object.isFrozen(held.tools)).toBe(true)
    expect(() => { (held as { tools?: ToolSchema[] }).tools = [] }).toThrow()
    session.append('request/context', { provider: 'mock', model: 'm' })
    expect(session.requestHeader()).toBe(held)
    session.append('request/header', { header: { config: { provider: 'mock', model: 'other' } }, reason: 'change' })
    const replaced = session.requestHeader()
    expect(replaced).toEqual({ config: { provider: 'mock', model: 'other' } })
    expect(Object.isFrozen(replaced)).toBe(true)
    expect(session.requestHeader()).toBe(replaced)
  })
})

describe('Session.requestContext', () => {
  const CAPACITY = { provider: 'mock', model: 'm', contextWindow: 128_000 }

  /** A turn-enclosed capacity record; the invariant rejects one outside a turn. */
  function seedWith(...records: { provider: string; model: string; contextWindow?: number }[]): SessionEvent[] {
    const events: SessionEvent[] = [{
      type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 },
    }]
    for (const data of records) {
      events.push({ type: 'request/context', seq: SessionSeq(events.length), time: 1, data })
    }
    return events
  }

  it('reads undefined before any record exists', async () => {
    const ctx = await memoryContext()
    expect((await fixtureSession(ctx, brandString<SessionId>('no-capacity'))).requestContext()).toBeUndefined()
  })

  it('reads undefined from a log that holds only request/header events', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('header-only')))
    session.append('turn/start', { turn: 1 })
    session.append('request/header', { header: { config: CONFIG }, reason: 'initial' })
    expect(session.requestContext()).toBeUndefined()
    expect(session.requestHeader()).toEqual({ config: CONFIG })
  })

  it('folds a seeded log on first read, taking the last record', async () => {
    const ctx = await memoryContext()
    // The fold watermark starts at 0 with the seed already in the log, so the
    // first read must consume the whole seed rather than skip it.
    const session = (await fixtureSession(ctx, brandString<SessionId>('seeded-capacity'), seedWith(
      CAPACITY,
      { ...CAPACITY, model: 'later', contextWindow: 256_000 },
    )))
    expect(session.requestContext()).toEqual({ provider: 'mock', model: 'later', contextWindow: 256_000 })
  })

  it('advances incrementally across appends and skips unrelated events', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('incremental-capacity'), seedWith(CAPACITY)))
    expect(session.requestContext()).toEqual(CAPACITY)
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'unrelated' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(session.requestContext()).toEqual(CAPACITY)
    session.append('request/context', { ...CAPACITY, model: 'next', contextWindow: 64_000 })
    expect(session.requestContext()).toEqual({ provider: 'mock', model: 'next', contextWindow: 64_000 })
    session.append('request/context', { provider: 'mock', model: 'unknown' })
    expect(session.requestContext()).toEqual({ provider: 'mock', model: 'unknown' })
  })

  it('folds a batch appended between two reads', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('batched-capacity'), seedWith(CAPACITY)))
    expect(session.requestContext()).toEqual(CAPACITY)
    session.append('request/context', { ...CAPACITY, contextWindow: 200_000 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'unrelated' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('request/context', { ...CAPACITY, contextWindow: 300_000 })
    expect(session.requestContext()?.contextWindow).toBe(300_000)
  })

  it('exposes a frozen record so a reader cannot desync later comparisons', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('frozen-capacity'), seedWith(CAPACITY)))
    const held = session.requestContext()
    if (held === undefined) throw new Error('expected a folded capacity record')
    expect(Object.isFrozen(held)).toBe(true)
    expect(() => { (held as { contextWindow?: number }).contextWindow = 1 }).toThrow()
  })

  it('returns the same record until the next request/context event', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('stable-capacity'), seedWith(CAPACITY)))
    const held = session.requestContext()
    session.append('request/header', { header: { config: CONFIG }, reason: 'initial' })
    expect(session.requestContext()).toBe(held)
    session.append('request/context', { ...CAPACITY, model: 'next' })
    const replaced = session.requestContext()
    expect(replaced).toEqual({ ...CAPACITY, model: 'next' })
    expect(replaced).not.toBe(held)
    expect(Object.isFrozen(replaced)).toBe(true)
    expect(session.requestContext()).toBe(replaced)
  })
})

describe('kernel state failures', () => {
  it('throws the recorded failure from the Session accessors when a kernel transition threw', async () => {
    const ctx = await memoryContext()
    const failure = new Error('kernel transition failed')
    const failing = (event: SessionEvent) => { if (event.type === 'turn/start') throw failure }
    const header = vi.spyOn(requestHeaderStateDefinition, 'apply').mockImplementation((state, event) => { failing(event); return state })
    const context = vi.spyOn(requestContextStateDefinition, 'apply').mockImplementation((state, event) => { failing(event); return state })
    const history = vi.spyOn(toolHistoryStateDefinition, 'apply').mockImplementation((state, event) => { failing(event); return state })
    onTestFinished(() => { header.mockRestore(); context.mockRestore(); history.mockRestore() })
    // An unpublished Session: the reads fold lazily and meet the failure themselves.
    const session = await fixtureSession(ctx, brandString<SessionId>('kernel-failure'))
    session.append('turn/start', { turn: 1 })
    expect(() => session.requestHeader()).toThrow(failure)
    expect(() => Session.readRequestHeader(session.readonlyView())).toThrow(failure)
    expect(() => session.requestContext()).toThrow(failure)
    expect(() => session.toolHistory()).toThrow(failure)
  })
})
