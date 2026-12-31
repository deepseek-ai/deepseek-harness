import { memoryContext } from './context.ts'
import { Context } from '@deepseek-ai/cordis'
import { fixtureRestored, fixtureSession } from './fixtures.ts'
/** Capability-independent tool history folded from committed headers and developer messages. */
import { describe, expect, it, onTestFinished } from 'vitest'
import { createDeveloperMessage, projectToolUpdates } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, ToolHistory, ToolSchema } from '@deepseek-ai/dsh-llm'
import { type SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface, SessionEvent } from '@deepseek-ai/dsh-session'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import { snapshotToolHistory, toolHistoryStateDefinition, type ToolHistoryState } from '../src/tool-history.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const search: ToolSchema = { name: 'search', description: 'Search', parameters: {} }
const fetch: ToolSchema = { name: 'fetch', description: 'Fetch', parameters: {} }
const read: ToolSchema = { name: 'read', description: 'Read', parameters: {} }
const fetchV2: ToolSchema = { ...fetch, description: 'Fetch v2' }
const catalog = [search, fetch, read]
const config = { provider: 'test', model: 'test' }
const TURN_START: SessionEvent = { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }

/** The `toolHistory` state the Store registered on the Session's data. */
function toolHistoryState(session: SessionInterface): ToolHistoryState {
  const entry = session.readonlyView().getState(toolHistoryStateDefinition.key)
  if (entry === undefined) throw new Error('toolHistory state is not registered')
  return entry.value as ToolHistoryState
}

async function opened(ctx: Context, tools: ToolSchema[]) {
  const session = (await fixtureSession(ctx, brandString<SessionId>('tool-history')))
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('request/header', { reason: 'initial', header: { config, tools } })
  return session
}

function header(session: SessionInterface, tools: ToolSchema[], extra: { reason?: 'change' | 'series'; startsSeries?: true } = {}) {
  return session.append('request/header', {
    reason: extra.reason ?? 'change',
    header: { config, ...tools.length === 0 ? {} : { tools } },
    ...extra.startsSeries === undefined ? {} : { startsSeries: true },
  }).seq
}

function update(session: SessionInterface, content: ContentBlock[], headerSeq?: SessionSeq) {
  const message = createDeveloperMessage({ source: { kind: 'test' }, content })
  session.append('developer/message', {
    turn: 1, step: 1, message, ...headerSeq === undefined ? {} : { headerSeq },
  }, { surfaceOp: 'append' })
  return message
}

function headerEvent(session: SessionInterface, seq: SessionSeq): SessionEvent<'request/header'> {
  const event = session.snapshotEvents().find(event => event.seq === seq)
  if (event?.type !== 'request/header') throw new Error(`no request/header event at ${seq}`)
  return event
}

const add = (name: string): ContentBlock => ({ type: 'tool-addition', toolName: name })
const remove = (name: string): ContentBlock => ({ type: 'tool-removal', toolName: name })

describe('Session.toolHistory', () => {
  it('returns frozen active declarations with no updates for an initial header', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search]))
    const history = session.toolHistory()
    expect(history).toEqual({ tools: [search], updates: [] })
    expect(Object.isFrozen(history)).toBe(true)
    expect(Object.isFrozen(history.tools)).toBe(true)
    expect(session.toolHistory()).toBe(history)
  })

  it('resolves additions from their referenced header and keeps earlier snapshots unchanged', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search]))
    const initial = session.toolHistory()
    const headerSeq = header(session, [search, fetch])
    const added = update(session, [add('fetch')], headerSeq)
    const afterAddition = session.toolHistory()
    expect(afterAddition).toEqual({ tools: [search], updates: [{ messageId: added.id, additions: [fetch] }] })
    header(session, [search])
    const removed = update(session, [remove('fetch'), { type: 'text', text: 'fetch is disabled' }])
    expect(session.toolHistory()).toEqual({ tools: [search], updates: [
      { messageId: added.id, additions: [fetch] },
      { messageId: removed.id, additions: [] },
    ] })
    expect(initial).toEqual({ tools: [search], updates: [] })
    expect(afterAddition.updates).toHaveLength(1)
  })

  it.each([
    { reason: 'series' as const },
    { startsSeries: true as const },
  ])('restarts declarations at an explicit series start %#', async (extra) => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search]))
    const headerSeq = header(session, [search, fetch])
    update(session, [add('fetch')], headerSeq)
    const restart = header(session, [search, fetch], extra)
    expect(session.toolHistory()).toEqual({ tools: [search, fetch], updates: [] })
    const added = update(session, [add('fetch')], restart)
    expect(session.toolHistory()).toEqual({ tools: [search, fetch], updates: [
      { messageId: added.id, additions: [fetch] },
    ] })
    expect(projectToolUpdates([added], [search, fetch], 'in-history', session.toolHistory()).messages).toEqual([])
  })

  it('restarts declarations when a retained name returns with a changed definition', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search, fetch]))
    header(session, [search])
    update(session, [remove('fetch')])
    const changed = { ...fetch, description: 'Fetch v2' }
    const headerSeq = header(session, [search, changed])
    const added = update(session, [add('fetch')], headerSeq)
    expect(session.toolHistory()).toEqual({ tools: [search, changed], updates: [
      { messageId: added.id, additions: [changed] },
    ] })
  })

  it.each(['addition-only', 'in-history'] as const)('activates deferred baseline tools through folded history on %s routes', async (mode) => {
    const ctx = await memoryContext()
    const deferred: ToolSchema = { ...fetch, deferLoading: true }
    const tools = [search, deferred]
    const session = (await opened(ctx, tools))
    const baseline = session.snapshotEvents().find(event => event.type === 'request/header')!
    const added = update(session, [add('search'), add('fetch')], baseline.seq)
    const duplicate = update(session, [add('fetch')], baseline.seq)
    const history = session.toolHistory()

    expect(history.updates).toEqual([
      { messageId: added.id, additions: [search, deferred] },
      { messageId: duplicate.id, additions: [deferred] },
    ])
    const projected = projectToolUpdates([added, duplicate], tools, mode, history)
    expect(projected.tools).toEqual(tools)
    expect(projected.messages).toEqual([{ ...added, content: [add('fetch')] }])
  })

  it('continues the series when a retained name is restored unchanged', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search, fetch]))
    header(session, [search])
    const removed = update(session, [remove('fetch')])
    const headerSeq = header(session, [search, fetch])
    const restored = update(session, [add('fetch')], headerSeq)
    expect(session.toolHistory()).toEqual({ tools: [search, fetch], updates: [
      { messageId: removed.id, additions: [] },
      { messageId: restored.id, additions: [fetch] },
    ] })
  })

  it('falls back to complete active declarations while a header lacks its update record', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search]))
    const headerSeq = header(session, [search, fetch])
    expect(session.toolHistory()).toEqual({ tools: [search, fetch], updates: [] })
    const added = update(session, [add('fetch')], headerSeq)
    expect(session.toolHistory()).toEqual({ tools: [search], updates: [{ messageId: added.id, additions: [fetch] }] })
    header(session, [search])
    expect(session.toolHistory()).toEqual({ tools: [search], updates: [] })
  })

  it('reconstructs inherited history on restore and continues from live events', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search]))
    const headerSeq = header(session, [search, fetch])
    update(session, [add('fetch')], headerSeq)
    const events = session.snapshotEvents()
    const restored = fixtureRestored(ctx, session.id, events, session.header, SessionLogOffset(0), 'shared-frozen')
    expect(restored.toolHistory()).toEqual(session.toolHistory())
    header(restored, [search])
    const removed = update(restored, [remove('fetch')])
    expect(restored.toolHistory().updates.at(-1)).toEqual({ messageId: removed.id, additions: [] })
    expect(session.toolHistory().updates).toHaveLength(1)
  })

  it('returns a frozen empty history before the first header', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('tool-history-empty')))
    const history = session.toolHistory()
    expect(history).toEqual({ tools: [], updates: [] })
    expect(Object.isFrozen(history)).toBe(true)
    expect(Object.isFrozen(history.tools)).toBe(true)
    expect(Object.isFrozen(history.updates)).toBe(true)
    expect(session.toolHistory()).toBe(history)
  })

  it('is unavailable once the Store that registered the state has unloaded', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await ctx.use(MemorySessionDataService)
    const store = ctx.use(SessionStore)
    await store
    const session = (await opened(ctx, [search]))
    expect(session.toolHistory()).toEqual({ tools: [search], updates: [] })
    await store.dispose()
    // A Session already folded keeps serving the released generation's frozen state.
    expect(session.toolHistory()).toEqual({ tools: [search], updates: [] })
    // A Session created afterwards has no cell of the released generation: the header reads report
    // nothing and the history read fails loud.
    const later = await fixtureSession(ctx, brandString<SessionId>('tool-history-later'))
    expect(later.requestHeader()).toBeUndefined()
    expect(later.requestContext()).toBeUndefined()
    expect(() => later.toolHistory()).toThrow('session "tool-history-later" has no registered "toolHistory" state')
  })

  it('keeps the same snapshot when later events do not touch tool history', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search]))
    const state = toolHistoryState(session)
    const history = session.toolHistory()
    expect(snapshotToolHistory(state)).toBe(history)
    expect(toolHistoryStateDefinition.apply(state, TURN_START)).toBe(state)
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(session.toolHistory()).toBe(history)
    expect(toolHistoryState(session)).toBe(state)
  })

  it('records an update for every developer message, including ones that add nothing', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search, fetch]))
    const notice = update(session, [{ type: 'text', text: 'fetch is documented below' }])
    expect(session.toolHistory()).toEqual({ tools: [search, fetch], updates: [{ messageId: notice.id, additions: [] }] })
    const removed = update(session, [remove('fetch')])
    // The header still declares fetch but no update record accounts for it missing: complete active declarations alone.
    expect(session.toolHistory()).toEqual({ tools: [search, fetch], updates: [] })
    header(session, [search])
    expect(session.toolHistory()).toEqual({ tools: [search, fetch], updates: [
      { messageId: notice.id, additions: [] },
      { messageId: removed.id, additions: [] },
    ] })
  })

  it('keeps every addition block of one message, including duplicates, resolved from its referenced header', async () => {
    const ctx = await memoryContext()
    const deferred: ToolSchema = { ...fetch, deferLoading: true }
    const session = (await opened(ctx, [search, deferred]))
    const baseline = session.snapshotEvents().find(event => event.type === 'request/header')!
    const declared = baseline.data.header.tools![1]!
    const added = update(session, [add('fetch'), remove('ghost'), add('fetch')], baseline.seq)
    const history = session.toolHistory()
    expect(history).toEqual({ tools: [search, deferred], updates: [{ messageId: added.id, additions: [deferred, deferred] }] })
    expect(history.updates[0]!.additions[0]).toBe(declared)
  })

  it('resolves an addition against an older header whose definition was later superseded', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search, fetch]))
    // Events 0 and 1 are turn/start and step/start; the opened header is seq 2.
    const original = headerEvent(session, SessionSeq(2))
    const superseding = header(session, [search, fetchV2])
    expect(session.toolHistory()).toEqual({ tools: [search, fetchV2], updates: [] })
    const added = update(session, [add('fetch')], original.seq)
    const originalDefinition = original.data.header.tools!.find(tool => tool.name === 'fetch')
    const supersedingDefinition = headerEvent(session, superseding).data.header.tools!.find(tool => tool.name === 'fetch')
    expect(supersedingDefinition).not.toBe(originalDefinition)
    const history = session.toolHistory()
    expect(history).toEqual({ tools: [search, fetchV2], updates: [{ messageId: added.id, additions: [fetch] }] })
    expect(history.updates[0]!.additions[0]).toBe(originalDefinition)
    expect(Object.isFrozen(history.updates[0]!.additions[0])).toBe(true)
  })

  it('keeps one frozen fallback view while the active declarations stay unchanged', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search]))
    const headerSeq = header(session, [search, fetch])
    const fallback = session.toolHistory()
    expect(fallback).toEqual({ tools: [search, fetch], updates: [] })
    expect(Object.isFrozen(fallback)).toBe(true)
    expect(Object.isFrozen(fallback.tools)).toBe(true)
    expect(Object.isFrozen(fallback.updates)).toBe(true)
    // The series history keeps recording updates while the fallback view hides them.
    const notice = update(session, [{ type: 'text', text: 'waiting for the update record' }])
    expect(session.toolHistory()).toBe(fallback)
    const added = update(session, [add('fetch')], headerSeq)
    const complete = session.toolHistory()
    expect(complete).not.toBe(fallback)
    expect(complete).toEqual({ tools: [search], updates: [
      { messageId: notice.id, additions: [] },
      { messageId: added.id, additions: [fetch] },
    ] })
    expect(Object.isFrozen(complete)).toBe(true)
    expect(Object.isFrozen(complete.updates[0])).toBe(true)
    expect(Object.isFrozen(complete.updates[0]!.additions)).toBe(true)
    expect(session.toolHistory()).toBe(complete)
    expect(fallback).toEqual({ tools: [search, fetch], updates: [] })
  })

  it('treats a header without tools as empty declarations that the series history catches up with', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search]))
    header(session, [])
    const empty = session.toolHistory()
    expect(empty).toEqual({ tools: [], updates: [] })
    expect(Object.isFrozen(empty)).toBe(true)
    expect(session.toolHistory()).toBe(empty)
    const notice = update(session, [{ type: 'text', text: 'no tools for this step' }])
    expect(session.toolHistory()).toBe(empty)
    header(session, [])
    expect(session.toolHistory()).not.toBe(empty)
    header(session, [search])
    expect(session.toolHistory()).toEqual({ tools: [search], updates: [{ messageId: notice.id, additions: [] }] })
  })

  it('freezes each returned snapshot and never extends an array already returned', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search]))
    const headerSeq = header(session, [search, fetch])
    const first = update(session, [add('fetch')], headerSeq)
    const history = session.toolHistory()
    expect(Object.isFrozen(history)).toBe(true)
    expect(Object.isFrozen(history.tools)).toBe(true)
    expect(Object.isFrozen(history.updates)).toBe(true)
    expect(Object.isFrozen(history.updates[0])).toBe(true)
    header(session, [search])
    const removed = update(session, [remove('fetch')])
    const next = session.toolHistory()
    expect(next.updates).toHaveLength(2)
    expect(history.updates).toEqual([{ messageId: first.id, additions: [fetch] }])
    expect(Object.isFrozen(next.updates[1])).toBe(true)
    expect(Object.isFrozen(next.updates[1]!.additions)).toBe(true)
    expect(next.updates.at(-1)).toEqual({ messageId: removed.id, additions: [] })
  })
})

describe('toolHistoryStateDefinition', () => {
  const headerAt = (seq: number, tools: ToolSchema[]): SessionEvent<'request/header'> => ({
    seq: SessionSeq(seq), time: 0, type: 'request/header', data: { reason: 'change', header: { config, tools } },
  })
  const developerAt = (seq: number, content: ContentBlock[], headerSeq?: SessionSeq): SessionEvent<'developer/message'> => {
    const message = createDeveloperMessage({ source: { kind: 'test' }, content })
    return {
      seq: SessionSeq(seq), time: 0, type: 'developer/message', surfaceOp: 'append',
      data: { turn: 1, step: 1, message, ...headerSeq === undefined ? {} : { headerSeq } },
    }
  }

  it('is keyed toolHistory and starts with an empty history that an event of another type keeps', () => {
    expect(toolHistoryStateDefinition.key).toBe('toolHistory')
    const initial = toolHistoryStateDefinition.init()
    expect(snapshotToolHistory(initial)).toEqual({ tools: [], updates: [] })
    expect(toolHistoryStateDefinition.apply(initial, TURN_START)).toBe(initial)
  })

  it('refuses an addition whose referenced header lacks the definition', () => {
    const state = [headerAt(0, [search]), headerAt(1, [search])].reduce(toolHistoryStateDefinition.apply, toolHistoryStateDefinition.init())
    const developerEvent = developerAt(2, [add('fetch')], SessionSeq(1))
    expect(() => toolHistoryStateDefinition.apply(state, developerEvent)).toThrow('tool history: missing definition for fetch')
    // The failed transition leaves the state it started from readable, and repeating it fails the same way.
    expect(() => toolHistoryStateDefinition.apply(state, developerEvent)).toThrow('tool history: missing definition for fetch')
    expect(snapshotToolHistory(state)).toEqual({ tools: [search], updates: [] })
  })

  it('refuses additions that reference no committed header', () => {
    const initial = toolHistoryStateDefinition.init()
    const state = [headerAt(4, [search]), headerAt(8, [search, fetch])].reduce(toolHistoryStateDefinition.apply, initial)
    // Between two headers: the walk stops at the older header.
    expect(() => toolHistoryStateDefinition.apply(state, developerAt(9, [add('search')], SessionSeq(6)))).toThrow('tool history: missing definition for search')
    // Older than every header: the walk exhausts the chain.
    expect(() => toolHistoryStateDefinition.apply(state, developerAt(9, [add('search')], SessionSeq(2)))).toThrow('tool history: missing definition for search')
    // No reference at all: no header declares the addition.
    expect(() => toolHistoryStateDefinition.apply(state, developerAt(9, [add('fetch')]))).toThrow('tool history: missing definition for fetch')
    expect(snapshotToolHistory(state)).toEqual({ tools: [search, fetch], updates: [] })
  })
})

/**
 * The mutable incremental projection that `Session.toolHistory()` applies as a
 * state definition, restated as an executable oracle for the differential test.
 */
class IncrementalProjection {
  private readonly headers = new Map<SessionSeq, readonly ToolSchema[]>()
  private declared = new Map<string, ToolSchema>()
  private active: readonly ToolSchema[] = []
  private available = new Set<string>()
  private baselineSeq: SessionSeq | undefined
  private history: ToolHistory = { tools: [], updates: [] }

  apply(event: SessionEvent): void {
    if (event.type === 'request/header') {
      const tools = event.data.header.tools ?? []
      this.headers.set(event.seq, tools)
      const redeclared = tools.some((tool) => {
        const before = this.declared.get(tool.name)
        return before !== undefined && JSON.stringify(before) !== JSON.stringify(tool)
      })
      if (this.baselineSeq === undefined || event.data.reason === 'series' || event.data.startsSeries || redeclared) {
        this.baselineSeq = event.seq
        this.declared = new Map(tools.map(tool => [tool.name, tool]))
        this.history = { tools, updates: [] }
        this.available = new Set(tools.map(tool => tool.name))
      }
      this.active = tools
    } else if (event.type === 'developer/message') {
      const { message, headerSeq } = event.data
      const definitions = headerSeq === undefined ? [] : this.headers.get(headerSeq)
      const additions = message.content.flatMap((block) => {
        if (block.type !== 'tool-addition') return []
        const tool = definitions?.find(tool => tool.name === block.toolName)
        if (tool === undefined) throw new Error(`tool history: missing definition for ${block.toolName}`)
        return [tool]
      })
      for (const tool of additions) this.declared.set(tool.name, tool)
      for (const block of message.content) {
        if (block.type === 'tool-addition') this.available.add(block.toolName)
        else if (block.type === 'tool-removal') this.available.delete(block.toolName)
      }
      this.history = { tools: this.history.tools, updates: [...this.history.updates, { messageId: message.id, additions }] }
    }
  }

  /** Whether the baseline and recorded updates fail to account for the active declarations. */
  incomplete(): boolean {
    return this.active.length !== this.available.size || this.active.some(tool => !this.available.has(tool.name))
  }

  snapshot(): ToolHistory {
    return this.incomplete() ? { tools: this.active, updates: [] } : this.history
  }
}

interface DifferentialTally {
  comparisons: number
  fallbackViews: number
  messagesWithoutAdditions: number
  olderHeaderReferences: number
  supersededDefinitionsResolved: number
  seriesRestarts: number
  redeclaredRestarts: number
}

function createRng(seed: number) {
  let state = seed >>> 0
  const next = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
  return {
    int: (n: number): number => Math.floor(next() * n),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T,
    chance: (p: number): boolean => next() < p,
  }
}

type Rng = ReturnType<typeof createRng>

/** Plausible next header tool lists: unchanged, reordered, extended, truncated, or carrying a changed retained definition. */
function nextTools(rng: Rng, previous: readonly ToolSchema[]): ToolSchema[] {
  switch (rng.int(8)) {
    case 0: return [...previous]
    case 1: return [...previous].reverse()
    case 2: {
      const extra = rng.pick(catalog)
      return previous.some(tool => tool.name === extra.name) ? [...previous] : [...previous, extra]
    }
    case 3: return previous.slice(0, rng.int(previous.length + 1))
    case 4: return previous.map(tool => (tool.name === 'fetch' && rng.chance(0.5) ? fetchV2 : tool))
    case 5: return rng.chance(0.5) ? [] : [...previous]
    case 6: return rng.chance(0.5)
      ? [fetchV2, ...previous.filter(tool => tool.name !== 'fetch')]
      : [fetch, ...previous.filter(tool => tool.name !== 'fetch')]
    default: return [...previous, ...catalog.filter(tool => rng.chance(0.4) && !previous.some(held => held.name === tool.name))]
  }
}

/**
 * Append a seeded random log through the Session append path (so admission
 * validates it like a live log) and compare every `toolHistory()` read with
 * the oracle advanced over the same committed events.
 */
async function replayRandomLog(ctx: Context, trial: number, tally: DifferentialTally): Promise<void> {
  const rng = createRng(0x9e3779b9 ^ (trial * 2654435761))
  const session = (await fixtureSession(ctx, brandString<SessionId>(`tool-history-differential-${trial}`)))
  const oracle = new IncrementalProjection()
  const published: { readonly snapshot: ToolHistory; readonly value: ToolHistory }[] = []
  let fed = 0
  const read = (): ToolHistory => {
    const events = session.snapshotEvents()
    for (; fed < events.length; fed += 1) oracle.apply(events[fed]!)
    if (oracle.incomplete()) tally.fallbackViews += 1
    const label = `trial ${trial}, seq ${session.seq - 1}`
    const actual = session.toolHistory()
    expect(actual, label).toEqual(oracle.snapshot())
    expect(Object.isFrozen(actual), label).toBe(true)
    expect(Object.isFrozen(actual.tools), label).toBe(true)
    expect(Object.isFrozen(actual.updates), label).toBe(true)
    for (const entry of actual.updates) {
      expect(Object.isFrozen(entry), label).toBe(true)
      expect(Object.isFrozen(entry.additions), label).toBe(true)
    }
    // Reading again with no new events returns the identical snapshot object.
    expect(session.toolHistory(), label).toBe(actual)
    published.push({ snapshot: actual, value: structuredClone(actual) })
    tally.comparisons += 1
    return actual
  }

  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  const histories: { seq: SessionSeq; tools: readonly ToolSchema[] }[] = []
  let latest: readonly ToolSchema[] = []
  const first = rng.chance(0.9) ? nextTools(rng, []) : []
  const firstEvent = session.append('request/header', { reason: 'initial', header: { config, ...first.length === 0 ? {} : { tools: first } } })
  histories.push({ seq: firstEvent.seq, tools: first })
  latest = first
  read()

  const steps = 4 + rng.int(20)
  for (let step = 0; step < steps; step += 1) {
    if (rng.chance(0.45)) {
      const tools = nextTools(rng, latest)
      const restart = rng.chance(0.2)
      const redeclared = tools.some((tool) => {
        const before = latest.find(held => held.name === tool.name)
        return before !== undefined && JSON.stringify(before) !== JSON.stringify(tool)
      })
      if (restart) tally.seriesRestarts += 1
      if (!restart && redeclared) tally.redeclaredRestarts += 1
      let reason: 'change' | 'resume' | 'series'
      if (restart) reason = rng.chance(0.5) ? 'series' : 'change'
      else reason = rng.pick(['change', 'resume', 'change'] as const)
      const event = session.append('request/header', {
        reason,
        header: { config, ...tools.length === 0 ? {} : { tools } },
        ...restart && rng.chance(0.5) ? { startsSeries: true as const } : {},
      })
      histories.push({ seq: event.seq, tools })
      latest = tools
    } else {
      // Only the in-repo producer always references the latest header; admission accepts any earlier one.
      const referenced = rng.chance(0.6) ? histories.at(-1)! : rng.pick(histories)
      if (referenced !== histories.at(-1)) tally.olderHeaderReferences += 1
      const content: ContentBlock[] = []
      let headerSeq: SessionSeq | undefined
      if (rng.chance(0.7) && referenced.tools.length > 0) {
        headerSeq = referenced.seq
        for (let count = rng.int(3) + 1; count > 0; count -= 1) {
          const declared = rng.pick(referenced.tools)
          const superseding = latest.find(tool => tool.name === declared.name)
          const superseded = superseding !== undefined && JSON.stringify(superseding) !== JSON.stringify(declared)
          if (superseded) tally.supersededDefinitionsResolved += 1
          content.push({ type: 'tool-addition', toolName: declared.name })
        }
      }
      if (rng.chance(0.5)) content.push({ type: 'tool-removal', toolName: rng.pick(['search', 'fetch', 'read', 'ghost']) })
      if (rng.chance(0.3)) content.splice(rng.int(content.length + 1), 0, { type: 'text', text: 'note' })
      if (!content.some(block => block.type === 'tool-addition')) tally.messagesWithoutAdditions += 1
      const message = createDeveloperMessage({ source: { kind: 'test' }, content })
      session.append('developer/message', { turn: 1, step: 1, message, ...headerSeq === undefined ? {} : { headerSeq } }, { surfaceOp: 'append' })
    }
    read()
  }

  // Snapshots handed out earlier keep their contents while later events are committed.
  for (const { snapshot, value } of published) expect(snapshot).toEqual(value)

  const restored = fixtureRestored(ctx, session.id, session.snapshotEvents(), session.header, SessionLogOffset(0), 'shared-frozen')
  const restoredHistory = restored.toolHistory()
  expect(restoredHistory).toEqual(oracle.snapshot())
  expect(restored.toolHistory()).toBe(restoredHistory)
}

describe('Session.toolHistory against the incremental projection algorithm', () => {
  it('matches on every read of 200 seeded random admitted logs and after restoring each one', async () => {
    const ctx = await memoryContext()
    const tally: DifferentialTally = {
      comparisons: 0, fallbackViews: 0, messagesWithoutAdditions: 0, olderHeaderReferences: 0,
      supersededDefinitionsResolved: 0, seriesRestarts: 0, redeclaredRestarts: 0,
    }
    for (let trial = 0; trial < 200; trial += 1) (await replayRandomLog(ctx, trial, tally))
    // The generated logs reach every derivation this test exists to compare.
    for (const [kind, count] of Object.entries(tally)) expect(count, kind).toBeGreaterThan(0)
  })
})

/** A seeded random log admitted through `Session.append`; returns the live Session so its events and history can both be read. */
async function admittedLog(ctx: Context, trial: number): Promise<Session> {
  const rng = createRng(0x51ed270b ^ (trial * 2654435761))
  const session = (await fixtureSession(ctx, brandString<SessionId>(`tool-history-persisted-${trial}`)))
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  const headers: { seq: SessionSeq; tools: readonly ToolSchema[] }[] = []
  let latest: readonly ToolSchema[] = []
  const steps = 4 + rng.int(14)
  for (let step = 0; step <= steps; step += 1) {
    if (step === 0 || rng.chance(0.4)) {
      const tools = step === 0 ? nextTools(rng, []) : nextTools(rng, latest)
      let reason: 'initial' | 'series' | 'change' = 'initial'
      if (step > 0) reason = rng.chance(0.2) ? 'series' : 'change'
      const event = session.append('request/header', {
        reason,
        header: { config, ...tools.length === 0 ? {} : { tools } },
      })
      headers.push({ seq: event.seq, tools })
      latest = tools
    } else {
      // Only the in-repo producer always references the latest header; admission accepts any earlier one.
      const referenced = rng.chance(0.6) ? headers.at(-1)! : rng.pick(headers)
      const content: ContentBlock[] = []
      let headerSeq: SessionSeq | undefined
      if (rng.chance(0.75) && referenced.tools.length > 0) {
        headerSeq = referenced.seq
        for (let count = rng.int(3) + 1; count > 0; count -= 1) content.push(add(rng.pick(referenced.tools).name))
      }
      if (rng.chance(0.5)) content.push(remove(rng.pick(['search', 'fetch', 'read', 'ghost'])))
      if (rng.chance(0.3)) content.splice(rng.int(content.length + 1), 0, { type: 'text', text: 'note' })
      const message = createDeveloperMessage({ source: { kind: 'test' }, content })
      session.append('developer/message', { turn: 1, step: 1, message, ...headerSeq === undefined ? {} : { headerSeq } }, { surfaceOp: 'append' })
    }
  }
  return session
}

function foldEvents(events: readonly SessionEvent[], state: ToolHistoryState = toolHistoryStateDefinition.init()): ToolHistoryState {
  for (const event of events) state = toolHistoryStateDefinition.apply(state, event)
  return state
}

/** Whether a value is built only from arrays, plain objects and JSON primitives. */
function expectPlainData(value: unknown, path: string): void {
  if (value === null || typeof value !== 'object') {
    expect(['string', 'number', 'boolean', 'undefined'], path).toContain(typeof value)
    return
  }
  expect([Object.prototype, Array.prototype, null], `${path} prototype`).toContain(Object.getPrototypeOf(value))
  for (const [key, item] of Object.entries(value)) expectPlainData(item, `${path}.${key}`)
}

describe('toolHistoryStateDefinition as plain persisted data', () => {
  it('keeps one pool entry per distinct definition and refers to it by index', async () => {
    const ctx = await memoryContext()
    const session = (await opened(ctx, [search, fetch]))
    // A fresh object with the same JSON text is the same pooled definition.
    header(session, [{ ...search }, fetch])
    const state = toolHistoryState(session)
    expect(state.pool).toEqual([search, fetch])
    expect(state.declared['search']).toBe(0)
    expect(state.headers?.tools).toEqual([0, 1])
    expect(state.headers?.prev?.tools).toEqual([0, 1])
    expect(state.history.tools).toEqual([0, 1])
    expect(snapshotToolHistory(state)).toEqual({ tools: [search, fetch], updates: [] })
  })

  it.each(['constructor', 'toString', 'hasOwnProperty', 'valueOf', '__proto__'])(
    'keeps the declaration series when a tool named %s is declared after a JSON round trip',
    async (name) => {
      const ctx = await memoryContext()
      const shadowing: ToolSchema = { name, description: `Tool named ${name}`, parameters: {} }
      const session = (await opened(ctx, [search]))
      const baseline = session.snapshotEvents().find(event => event.type === 'request/header')!
      const earlier = update(session, [add('search')], baseline.seq)
      const committed = session.snapshotEvents()
      const readBack = JSON.parse(JSON.stringify(foldEvents(committed))) as ToolHistoryState

      const changed = header(session, [search, shadowing])
      const added = update(session, [add(name)], changed)
      const events = session.snapshotEvents()
      const uninterrupted = foldEvents(events)
      const continued = foldEvents(events.slice(committed.length), readBack)

      // The new name has no earlier declaration, so the series continues from the first header and keeps both updates.
      expect(snapshotToolHistory(uninterrupted)).toEqual({ tools: [search], updates: [
        { messageId: earlier.id, additions: [search] },
        { messageId: added.id, additions: [shadowing] },
      ] })
      expect(session.toolHistory()).toEqual(snapshotToolHistory(uninterrupted))
      expect(snapshotToolHistory(continued)).toEqual(snapshotToolHistory(uninterrupted))
      expect(JSON.stringify(continued)).toBe(JSON.stringify(uninterrupted))
    },
  )

  it('holds only JSON values across seeded admitted logs', async () => {
    const ctx = await memoryContext()
    let statesWithUpdates = 0
    for (let trial = 0; trial < 16; trial += 1) {
      const events = (await admittedLog(ctx, trial)).snapshotEvents()
      const state = foldEvents(events)
      expectPlainData(state, `trial ${trial}`)
      const declaredTexts = new Set<string>()
      for (const event of events) {
        if (event.type === 'request/header') for (const tool of event.data.header.tools ?? []) declaredTexts.add(JSON.stringify(tool))
      }
      expect(state.pool.length, `trial ${trial}`).toBe(declaredTexts.size)
      if (state.history.updates.length > 0) statesWithUpdates += 1
      // The state survives a JSON round trip without any revival step.
      const text = JSON.stringify(state)
      expect(JSON.stringify(JSON.parse(text))).toBe(text)
      expect(snapshotToolHistory(JSON.parse(text) as ToolHistoryState)).toEqual(snapshotToolHistory(state))
    }
    expect(statesWithUpdates).toBeGreaterThan(0)
  })

  it('continues identically after being written to JSON and read back at any cut', async () => {
    const ctx = await memoryContext()
    const tally = { cuts: 0, replayedSuffixEvents: 0, fallbackCuts: 0 }
    for (let trial = 0; trial < 48; trial += 1) {
      const session = (await admittedLog(ctx, trial))
      const events = session.snapshotEvents()
      const complete = foldEvents(events)
      const expected = snapshotToolHistory(complete)
      expect(expected, `trial ${trial}`).toEqual(session.toolHistory())
      for (let cut = 0; cut <= events.length; cut += 1) {
        const label = `trial ${trial}, cut ${cut}`
        const prefix = foldEvents(events.slice(0, cut))
        if (prefix.history.updates.length > 0 && snapshotToolHistory(prefix).updates.length === 0) tally.fallbackCuts += 1
        const text = JSON.stringify(prefix)
        const readBack = JSON.parse(text) as ToolHistoryState
        expect(JSON.stringify(readBack), label).toBe(text)
        expect(snapshotToolHistory(readBack), label).toEqual(snapshotToolHistory(prefix))
        const advanced = foldEvents(events.slice(cut), readBack)
        expect(snapshotToolHistory(advanced), label).toEqual(expected)
        expect(JSON.stringify(advanced), label).toBe(JSON.stringify(complete))
        tally.cuts += 1
        tally.replayedSuffixEvents += events.length - cut
      }
    }
    expect(tally.cuts).toBeGreaterThan(500)
    expect(tally.replayedSuffixEvents).toBeGreaterThan(2000)
    expect(tally.fallbackCuts).toBeGreaterThan(0)
  })
})
