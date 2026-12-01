/**
 * `rewind.rewind`: the child continues from the completed prefix before the
 * retracted message's Turn with the inherited pending input canceled, names
 * its source through its `rewind` origin, and joins the source's Workspace,
 * then the source is archived with its running work stopped; a
 * subagent, a side conversation, an unknown Session, and a message without a
 * completed prefix before its Turn are refused before any child exists.
 */
import { Context, Service } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle, CreateAgentOptions } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { agentPresetProjectionDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionQueryEngine from '@deepseek-ai/dsh-session-query'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { Workspace, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import RewindController from '../src/index.ts'

const sid = (id: string): SessionId => brandString<SessionId>(id)
const wid = (id: string): WorkspaceId => brandString<WorkspaceId>(id)
const message = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

/** Concrete point-read query; the rewind never searches. */
class TestSessionQuery extends SessionQueryEngine {
  initialize(): Promise<void> {
    return this[Service.init]()
  }

  override searchSessions(): Promise<never> {
    return Promise.reject(new Error('session search is not configured in this test'))
  }

  override searchEvents(): Promise<never> {
    return Promise.reject(new Error('event search is not configured in this test'))
  }
}

/** The Workspace fields the fork reads and calls. */
type ForkWorkspace = Pick<Workspace, 'id' | 'sessionIds' | 'attachSession'>

/** One archive request, with the Sessions listed at that moment. */
interface ArchiveCall { sessionId: SessionId; stopActivity: boolean | undefined; listed: SessionId[] }

/**
 * The Session, query, model, and Workspace services the Host half injects, the projection registry the fork reads
 * presets from, and a factory that creates Sessions in place.
 */
async function composed(workspaces: readonly ForkWorkspace[] = []) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  // The Agent preset the fork composes is read from the source's projections.
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await new TestSessionQuery(ctx).initialize()
  /** The archives the rewind requested from the Workspace registry. */
  const archives: ArchiveCall[] = []
  const onArchive = vi.fn((_sessionId: SessionId) => Promise.resolve())
  ctx.provide('workspaceRegistry', {
    list: () => workspaces,
    archiveSession: async (sessionId: SessionId, options?: { stopActivity?: boolean }) => {
      archives.push({ sessionId, stopActivity: options?.stopActivity, listed: ctx.sessions.list().map(session => session.id) })
      await onArchive(sessionId)
    },
  } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'default-provider', model: 'default-model' }) } as never)
  /** Sessions whose Agent's inbox the fork cleared, in creation order. */
  const cleared: SessionId[] = []
  ctx.agents.setFactory({
    createAgent: async (ownerCtx: Context, options: CreateAgentOptions): Promise<AgentHandle> => {
      const session = ctx.sessions.create(options.sessionId, {
        ...options.seed === undefined ? {} : { seed: [...options.seed] },
        ...options.meta === undefined ? {} : { meta: options.meta },
        ...options.inheritedEventCount === undefined ? {} : { inheritedEventCount: options.inheritedEventCount },
      })
      const agent = {} as Agent
      Object.assign(agent, { id: session.id, session, status: 'idle', ctx: ownerCtx, inbox: { clear: () => { cleared.push(session.id) } } })
      await options.setup?.(ownerCtx, agent)
      await ctx.agents.register(agent)
      return { agent, dispose: () => Promise.resolve() }
    },
    resume: () => Promise.reject(new Error('rewind test sources are live')),
    createFromData: () => Promise.reject(new Error('rewind test sources are live')),
  })
  const plugin = await ctx.plugin(RewindController)
  const warnings: string[] = []
  vi.spyOn(ctx.logger, 'warn').mockImplementation((text: string) => { warnings.push(text) })
  return { ctx, plugin, archives, onArchive, cleared, warnings }
}

/**
 * A live main conversation whose log is one standalone title, then per Turn
 * the queued prompt, `turn/start`, the prompt's `user/message`, and `turn/end`;
 * the retracted message is addressed by its Turn number.
 */
async function liveAgent(
  ctx: Context,
  id: string,
  turns: number,
  lineage: { parentSession?: SessionId; origin?: 'subagent' | 'side' } = {},
): Promise<{ session: Session; prompts: UserMessage[] }> {
  const session = ctx.sessions.create(sid(id), { meta: { cwd: '/proj', ...lineage } })
  session.append('session/title', { title: 'Named before any turn', messageSeqs: [], source: { kind: 'user' } })
  const prompts: UserMessage[] = []
  for (let turn = 1; turn <= turns; turn++) {
    const prompt = message(`prompt ${String(turn)}`)
    prompts.push(prompt)
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [prompt] })
    session.append('turn/start', { turn })
    session.append('user/message', prompt, { surfaceOp: 'append' })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  await ctx.agents.register({ id: session.id, session, status: 'idle', ctx } as Agent)
  return { session, prompts }
}

const failure = (promise: Promise<unknown>) => promise.then(() => undefined, (error: unknown) => remoteErrorOf(error))

describe('rewind.rewind', () => {
  it.each([
    { retracted: 2, inherited: 5, own: ['session/end-seed'] },
    { retracted: 1, inherited: 1, own: ['session/end-seed'] },
  ])('retracting prompt $retracted of two Turns continues from the $inherited events before its Turn, names the source, and archives it after the child is published', async ({ retracted, inherited, own }) => {
    const b = await composed()
    const { session: source, prompts } = await liveAgent(b.ctx, 'session-main', 2)
    const log = source.snapshotEvents()

    const { sessionId } = await b.ctx.rewind.rewind({ sessionId: source.id, messageId: prompts[retracted - 1]!.id })

    const child = b.ctx.sessions.get(sessionId)!
    expect(child.header).toMatchObject({ isSeeded: true, cwd: '/proj', origin: 'rewind', parentSession: source.id })
    expect(child.inheritedEventCount).toBe(inherited)
    expect(child.snapshotEvents().slice(0, inherited)).toEqual(log.slice(0, inherited))
    expect(child.snapshotEvents().slice(inherited).map(event => event.type)).toEqual(own)
    expect(child.snapshotEvents()[inherited]?.data).toEqual({ inherited: true })
    // The cut stops before the retracted prompt was queued, so no inherited event carries it.
    expect(JSON.stringify(child.snapshotEvents())).not.toContain(`prompt ${String(retracted)}`)
    expect(b.cleared).toEqual([sessionId])
    expect(b.archives).toEqual([{ sessionId: source.id, stopActivity: true, listed: [source.id, sessionId] }])
    expect(source.snapshotEvents()).toEqual(log)
    expect(b.warnings).toEqual([])
  })

  it('rewinds a rewound child again, naming it as the parent, whether the cut keeps the earlier marker or not', async () => {
    const b = await composed()
    const { session: first, prompts } = await liveAgent(b.ctx, 'session-first', 3)
    const { sessionId: secondId } = await b.ctx.rewind.rewind({ sessionId: first.id, messageId: prompts[2]!.id })
    const second = b.ctx.sessions.get(secondId)!
    const again = message('prompt again')
    second.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [again] })
    second.append('turn/start', { turn: 3 })
    second.append('user/message', again, { surfaceOp: 'append' })
    second.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    // Retracting the message the second child sent itself keeps its marker in the third child's prefix.
    const { sessionId: thirdId } = await b.ctx.rewind.rewind({ sessionId: secondId, messageId: again.id })
    const third = b.ctx.sessions.get(thirdId)!
    expect(third.header).toMatchObject({ origin: 'rewind', parentSession: secondId })
    expect(third.snapshotEvents().filter(event => event.type === 'session/end-seed')).toHaveLength(2)
    // Rewound again, retracting a message the second child inherited: the cut lies before the second child's marker.
    const { sessionId: earlierId } = await b.ctx.rewind.rewind({ sessionId: secondId, messageId: prompts[1]!.id })
    const earlier = b.ctx.sessions.get(earlierId)!
    expect(earlier.inheritedEventCount).toBe(5)
    expect(earlier.header).toMatchObject({ origin: 'rewind', parentSession: secondId })
    expect(earlier.snapshotEvents().filter(event => event.type === 'session/end-seed')).toHaveLength(1)
    // An ordinary fork of a rewind child is an ordinary Session.
    const branch = b.ctx.sessions.fork(earlier)
    expect(branch.header.origin).toBeUndefined()
  })

  it('keeps the standalone events after the previous Turn, a compaction included, and cuts before input queued inside it', async () => {
    const b = await composed()
    const { session: source } = await liveAgent(b.ctx, 'session-standalone', 1)
    const queued = message('queued while idle')
    source.append('session/title', { title: 'Renamed after the first turn', messageSeqs: [], source: { kind: 'user' } })
    // A compaction replaces the first prompt's surface node between the Turns; it stays in the prefix like the title.
    source.append('user/message', message('compacted'), { surfaceOp: { op: 'replace', startSeq: SessionSeq(3), endSeq: SessionSeq(3) }, sourceEventSeqs: [SessionSeq(3)] })
    source.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [queued] })
    source.append('turn/start', { turn: 2 })
    source.append('user/message', queued, { surfaceOp: 'append' })
    source.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const steering = message('steering inside the third turn')
    source.append('turn/start', { turn: 3 })
    source.append('user/message', message('prompt 3'), { surfaceOp: 'append' })
    source.append('user/message', steering, { surfaceOp: 'append' })

    const { sessionId } = await b.ctx.rewind.rewind({ sessionId: source.id, messageId: queued.id })
    const child = b.ctx.sessions.get(sessionId)!
    // Through turn 1, the rename, and the compaction after it; the queue splice begins turn 2.
    expect(child.inheritedEventCount).toBe(7)
    expect(child.snapshotEvents().slice(5, 7).map(event => event.type)).toEqual(['session/title', 'user/message'])
    expect(child.snapshotEvents().slice(7).map(event => event.type)).toEqual(['session/end-seed'])
    // A message inside a Turn retracts the whole Turn that carries it.
    const { sessionId: beforeThird } = await b.ctx.rewind.rewind({ sessionId: source.id, messageId: steering.id })
    expect(b.ctx.sessions.get(beforeThird)!.inheritedEventCount).toBe(11)
  })

  it('rejects a message whose Turn nothing precedes, one outside every Turn, one the log lacks, a subagent, a side conversation, and an unknown Session', async () => {
    const b = await composed()
    const opening = message('opens the log')
    const bare = b.ctx.sessions.create(sid('session-bare'), { meta: { cwd: '/proj' } })
    bare.append('turn/start', { turn: 1 })
    bare.append('user/message', opening, { surfaceOp: 'append' })
    bare.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await b.ctx.agents.register({ id: bare.id, session: bare, status: 'idle', ctx: b.ctx } as Agent)
    const first = await failure(b.ctx.rewind.rewind({ sessionId: bare.id, messageId: opening.id }))
    expect(first).toMatchObject({ code: 'session/fork-unavailable', details: { sessionId: bare.id } })
    expect(first?.message).toContain('no completed prefix')
    // A compaction summary after the last Turn ended is outside every Turn, although a Turn precedes it.
    const { session: compacted, prompts: compactedPrompts } = await liveAgent(b.ctx, 'session-compacted', 2)
    const summary = message('summary of both turns')
    compacted.append('user/message', summary, { surfaceOp: { op: 'replace', startSeq: SessionSeq(3), endSeq: SessionSeq(7) }, sourceEventSeqs: [SessionSeq(3), SessionSeq(7)] })
    expect(await failure(b.ctx.rewind.rewind({ sessionId: compacted.id, messageId: summary.id }))).toMatchObject({
      code: 'session/fork-unavailable', details: { sessionId: compacted.id },
    })
    // The prompt of the compacted second Turn can still be retracted.
    const { sessionId: afterCompaction } = await b.ctx.rewind.rewind({ sessionId: compacted.id, messageId: compactedPrompts[1]!.id })
    expect(b.ctx.sessions.get(afterCompaction)?.inheritedEventCount).toBe(5)
    const injected = message('injected before any turn')
    const loose = b.ctx.sessions.create(sid('session-loose'), { meta: { cwd: '/proj' } })
    loose.append('user/message', injected, { surfaceOp: 'append' })
    loose.append('turn/start', { turn: 1 })
    loose.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await b.ctx.agents.register({ id: loose.id, session: loose, status: 'idle', ctx: b.ctx } as Agent)
    expect(await failure(b.ctx.rewind.rewind({ sessionId: loose.id, messageId: injected.id }))).toMatchObject({
      code: 'session/fork-unavailable', details: { sessionId: loose.id },
    })
    expect(await failure(b.ctx.rewind.rewind({ sessionId: bare.id, messageId: message('never sent').id }))).toMatchObject({
      code: 'session/fork-unavailable', details: { sessionId: bare.id },
    })
    const { session: subagent, prompts: subagentPrompts } = await liveAgent(b.ctx, 'session-subagent', 1, { origin: 'subagent', parentSession: bare.id })
    const fromSubagent = await failure(b.ctx.rewind.rewind({ sessionId: subagent.id, messageId: subagentPrompts[0]!.id }))
    expect(fromSubagent?.code).toBe('gateway/bad-request')
    expect(fromSubagent?.message).toContain('subagent')
    const { session: side, prompts: sidePrompts } = await liveAgent(b.ctx, 'session-side', 1, { origin: 'side', parentSession: bare.id })
    const fromSide = await failure(b.ctx.rewind.rewind({ sessionId: side.id, messageId: sidePrompts[0]!.id }))
    expect(fromSide?.code).toBe('gateway/bad-request')
    expect(fromSide?.message).toContain('side conversation')
    expect(await failure(b.ctx.rewind.rewind({ sessionId: sid('missing'), messageId: opening.id }))).toMatchObject({
      code: 'session/not-found', details: { sessionId: sid('missing') },
    })
    // No refusal created a child: the only other Session is the compacted source's child.
    const sources = new Set([bare.id, compacted.id, loose.id, subagent.id, side.id])
    expect(b.ctx.sessions.list().filter(session => !sources.has(session.id)).map(session => session.header.isSeeded)).toEqual([true])
    expect(b.archives.map(archive => archive.sessionId)).toEqual([compacted.id])
  })

  it('attaches the child to the source\'s Workspace and reports a published child whose attachment failed, without archiving the source', async () => {
    const attached: SessionId[] = []
    const workspace = {
      id: wid('ws-1'), sessionIds: [sid('session-in-workspace')],
      attachSession: (id: SessionId) => { attached.push(id); return id === attached[0] ? Promise.resolve() : Promise.reject(new Error('full')) },
    } satisfies ForkWorkspace
    const b = await composed([workspace])
    const { session: source, prompts } = await liveAgent(b.ctx, 'session-in-workspace', 2)
    const { sessionId } = await b.ctx.rewind.rewind({ sessionId: source.id, messageId: prompts[1]!.id })
    expect(attached).toEqual([sessionId])
    const refused = await failure(b.ctx.rewind.rewind({ sessionId: source.id, messageId: prompts[1]!.id }))
    expect(refused).toMatchObject({ code: 'session/workspace-attach-failed', details: { sessionId: attached[1], workspaceId: 'ws-1' } })
    expect(b.ctx.sessions.get(attached[1]!)).toBeDefined()
    expect(b.archives.map(archive => archive.sessionId)).toEqual([source.id])
  })

  it('refuses a second request for a source while its rewind is in flight, and admits one once it settled', async () => {
    const b = await composed()
    const { session: source, prompts } = await liveAgent(b.ctx, 'session-contended', 3)
    const archiving = Promise.withResolvers<undefined>()
    b.onArchive.mockImplementationOnce(() => archiving.promise)
    const first = b.ctx.rewind.rewind({ sessionId: source.id, messageId: prompts[2]!.id })
    // The second control, or a second page, asks for another message while the first rewind still runs.
    const second = await failure(b.ctx.rewind.rewind({ sessionId: source.id, messageId: prompts[1]!.id }))
    expect(second).toMatchObject({ code: 'session/fork-unavailable', details: { sessionId: source.id } })
    expect(second?.message).toContain('already being rewound')
    archiving.resolve(undefined)
    const { sessionId: childId } = await first
    expect(b.ctx.sessions.list().filter(session => session.header.isSeeded).map(session => session.id)).toEqual([childId])
    // Settled, the source may be rewound again: a second child names it as well.
    const { sessionId: laterId } = await b.ctx.rewind.rewind({ sessionId: source.id, messageId: prompts[1]!.id })
    expect(laterId).not.toBe(childId)
    expect(b.ctx.sessions.get(laterId)?.header).toMatchObject({ origin: 'rewind', parentSession: source.id })
    expect(b.archives.map(archive => archive.sessionId)).toEqual([source.id, source.id])
    // A refused rewind releases its source: the next request for it is admitted.
    const unknown = await failure(b.ctx.rewind.rewind({ sessionId: source.id, messageId: message('never sent').id }))
    expect(unknown?.code).toBe('session/fork-unavailable')
    const { sessionId: thirdId } = await b.ctx.rewind.rewind({ sessionId: source.id, messageId: prompts[1]!.id })
    expect(thirdId).not.toBe(laterId)
  })

  it('returns the child and logs an archive the registry refused, which leaves the source listed', async () => {
    const b = await composed()
    b.onArchive.mockRejectedValueOnce(new Error('registry offline'))
    const { session: source, prompts } = await liveAgent(b.ctx, 'session-unarchivable', 2)
    const { sessionId } = await b.ctx.rewind.rewind({ sessionId: source.id, messageId: prompts[1]!.id })
    expect(b.ctx.sessions.get(sessionId)).toBeDefined()
    expect(b.warnings).toEqual([expect.stringContaining(`archiving session "${source.id}" after its rewind failed: Error: registry offline`)])
  })

  it('composes the child from the source\'s Agent preset and cancels the inherited input before mounting it', async () => {
    const b = await composed()
    const order: string[] = []
    const presets = {
      resolve: vi.fn((id?: string) => Promise.resolve({ id: id ?? 'default-preset' })),
      mount: vi.fn((_agentCtx: Context, id: string) => { order.push(`mount ${id}`); return Promise.resolve({ id }) }),
    }
    b.ctx.provide('agentPresets', presets as never)
    await b.ctx.sessionProjections.register(agentPresetProjectionDefinition)
    const { session: source, prompts } = await liveAgent(b.ctx, 'session-preset', 2)
    source.append('agent-preset/selected', { agentPreset: 'reviewer' })
    const create = vi.spyOn(b.ctx.agents, 'create').mockImplementation(async (options) => {
      const agent = { inbox: { clear: () => { order.push('clear') } } } as Agent
      await options.setup?.(b.ctx, agent)
      return { agent, dispose: () => Promise.resolve() }
    })
    await b.ctx.rewind.rewind({ sessionId: source.id, messageId: prompts[1]!.id })
    expect(create.mock.calls[0]?.[0].meta).toMatchObject({ agentPreset: 'reviewer' })
    expect(order).toEqual(['clear', 'mount reviewer'])
    // A source that selected no preset resolves the configured default preset.
    const { session: unselected, prompts: unselectedPrompts } = await liveAgent(b.ctx, 'session-default-preset', 2)
    await b.ctx.rewind.rewind({ sessionId: unselected.id, messageId: unselectedPrompts[1]!.id })
    expect(presets.resolve).toHaveBeenLastCalledWith(undefined)
    expect(create.mock.calls[1]?.[0].meta).toMatchObject({ agentPreset: 'default-preset' })
  })

  it('reports a source the query cannot read and a creation the Agent factory refused, stopping neither', async () => {
    const b = await composed()
    vi.spyOn(b.ctx.sessionQuery, 'observeSession').mockRejectedValueOnce(new Error('storage offline'))
    const offline = await failure(b.ctx.rewind.rewind({ sessionId: sid('unreadable'), messageId: message('x').id }))
    expect(offline?.code).toBe('gateway/internal')
    expect(offline?.message).toContain('storage offline')
    const { session: source, prompts } = await liveAgent(b.ctx, 'session-refused', 2)
    vi.spyOn(b.ctx.agents, 'create').mockRejectedValueOnce(new Error('factory closed'))
    const refused = await failure(b.ctx.rewind.rewind({ sessionId: source.id, messageId: prompts[1]!.id }))
    expect(refused?.code).toBe('gateway/internal')
    expect(refused?.message).toContain('factory closed')
    expect(b.archives).toEqual([])
  })

  it('never runs the retracted message again, through the real agent loop', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx)
    const harness = await mountAgentLoopTestHarness(ctx)
    const adapter = new MockAdapter([...Array.from({ length: 3 }, () => textResponse('reply')), 'hang'])
    ctx.llm.registerAdapter(['mock'], adapter)
    await new TestSessionQuery(ctx).initialize()
    // The registry's archive stops the Session's activity through the archive-admission listeners.
    const archived: SessionId[] = []
    const archiveSession = vi.fn(async (sessionId: SessionId, _options: { stopActivity: true }) => {
      archived.push(sessionId)
      await ctx.parallel('workspace/session-stop', { sessionId })
    })
    ctx.provide('workspaceRegistry', { list: () => [], archiveSession } as never)
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) } as never)
    await ctx.plugin(RewindController)
    const source = await harness.create(sid('source-queued'), { provider: 'mock', model: 'mock' })
    const retracted = message('B')
    // B is queued while A's Turn runs, so its queue splice lands inside the inherited Turn.
    source.followup(message('A'))
    source.followup(retracted)
    await source.whenIdle()
    const original = source.session.snapshotEvents()
    const turnEnds = original.filter(event => event.type === 'turn/end')
    expect(turnEnds).toHaveLength(2)

    const { sessionId } = await ctx.rewind.rewind({ sessionId: source.id, messageId: retracted.id })

    const child = ctx.agents.get(sessionId)!
    const inherited = turnEnds[0]!.seq + 1
    expect(child.session.inheritedEventCount).toBe(inherited)
    expect(child.session.snapshotEvents().slice(0, inherited)).toEqual(original.slice(0, inherited))
    expect(child.session.snapshotEvents().slice(inherited)).toMatchObject([
      { type: 'session/end-seed', data: { inherited: true } },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' } },
    ])
    expect(child.inbox.nextTurn).toEqual([])
    expect(child.session.header).toMatchObject({ origin: 'rewind', parentSession: source.id })
    const requestCount = adapter.requests.length
    child.followup(message('C'))
    await child.whenIdle()
    const userTexts = child.session.deriveMessages().flatMap(item => item.role === 'user'
      ? item.content.flatMap(part => part.type === 'text' ? [part.text] : []) : [])
    expect(userTexts).toEqual(['A', 'C'])
    expect(adapter.requests.slice(requestCount)).toHaveLength(1)
    // The idle source's log is untouched; the archive was requested with its activity stopped.
    expect(source.session.snapshotEvents()).toEqual(original)
    expect(archiveSession).toHaveBeenCalledExactlyOnceWith(source.id, { stopActivity: true })

    // A source whose Turn is running when it is rewound has that Turn stopped by the archive.
    const running = message('D')
    source.followup(running)
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(requestCount + 2) })
    expect(source.status).toBe('running')
    const { sessionId: secondChild } = await ctx.rewind.rewind({ sessionId: source.id, messageId: running.id })
    await source.whenIdle()
    expect(source.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)?.data.reason)
      .toEqual({ kind: 'aborted', reason: { kind: 'user' } })
    expect(ctx.agents.get(secondChild)?.session.header).toMatchObject({ origin: 'rewind', parentSession: source.id })
    expect(archived).toEqual([source.id, source.id])
  })
})
