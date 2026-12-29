/**
 * Session Controller projection paths: the history tail page's
 * projections block reads the registry's watermark snapshot (asOfSeq = last
 * event seq, one consistent cut); loadOlder pages never carry the block; a
 * composition without the registry serves histories without it; a disposed
 * registration's key leaves subsequent responses; and every unit change is
 * pushed through the control stream.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import { agentPresetProjectionDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildForkSeed, SESSION_FORMAT_VERSION, type SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { Session, SessionEvent, SessionHeader, UserMessage } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import SessionProjectionCache, { projectionCacheDomainSpec } from '@deepseek-ai/dsh-session-projection-cache'
import { titleProjectionDefinition } from '@deepseek-ai/dsh-session-title'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import type { SessionControlFrame, SessionFollowFrame } from '@deepseek-ai/dsh-api-session-controller/types'
import {
  createLiveSession,
  MemorySessionDataService,
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { createSessionTestRemote, testSessionPersistence, type TestSessionRemote } from './test-remote.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const ownedContexts = new Set<Context>()
afterEach(async () => {
  await Promise.all([...ownedContexts].map(ctx => ctx.fiber.dispose()))
  ownedContexts.clear()
})
let nextHarnessSession = 1

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    'test/last-user': { text: string } | null
    'test/summary-excluded': SessionProjectionSummaryExcluded<number>
  }
}

function request<P>(payload: P): P {
  return payload
}

function page(
  remote: TestSessionRemote,
  request: { sessionId: SessionId; throughSeq: number; beforeSeq?: number; maxMessages?: number },
) {
  return remote.events({
    address: { kind: 'session', sessionId: request.sessionId },
    throughSeq: request.throughSeq,
    ...(request.beforeSeq === undefined ? {} : { beforeSeq: request.beforeSeq }),
    ...(request.maxMessages === undefined ? {} : { maxMessages: request.maxMessages }),
  })
}

/** Read and close one snapshot-first follow generation. */
async function opening(
  remote: TestSessionRemote,
  sessionId: SessionId,
  maxMessages?: number,
): Promise<Extract<SessionFollowFrame, { type: 'snapshot' }>> {
  const abort = new AbortController()
  const iterator = remote.follow({
    address: { kind: 'session', sessionId },
    ...(maxMessages === undefined ? {} : { maxMessages }),
  }, abort.signal)[Symbol.asyncIterator]()
  const first = await iterator.next()
  abort.abort()
  await iterator.return?.()
  if (first.done || first.value.type !== 'snapshot') throw new Error('follow did not open with a snapshot')
  return first.value
}

/** Whole-value unit folding the latest user/message text; null before the first. */
type LastUserState = { text: string } | null
const lastUserUnit = () => ({
  key: 'test/last-user',
  stateSchema: z.union([z.object({ text: z.string() }), z.null()]),
  init: () => null,
  apply: (state, event) => (event.type === 'user/message'
    ? { text: (event.data.content[0] as { text?: string }).text ?? '' }
    : state),
  wire: {
    viewSchema: z.union([z.object({ text: z.string() }), z.null()]),
    view: state => state,
  },
  stateVersion: 1,
}) satisfies ProjectionDefinition<'test/last-user', LastUserState>

const internalCountUnit = () => ({
  key: 'test/internal-count',
  stateSchema: z.number().int().nonnegative(),
  init: () => 0,
  apply: (state: number) => state + 1,
  stateVersion: 1,
}) satisfies ProjectionDefinition<'test/internal-count', number>

const privatePromptUnit = () => ({
  key: 'test/private-prompt',
  stateSchema: z.string().nullable(),
  init: () => null,
  apply: (state, event) => (event.type === 'user/message'
    ? (event.data.content[0] as { text?: string }).text ?? ''
    : state),
  stateVersion: 1,
}) satisfies ProjectionDefinition<'test/private-prompt', string | null>

async function harness(withRegistry: boolean): Promise<{
  ctx: Context
  session: Session
  readonly claim: (target: 'next-turn' | 'next-step') => UserMessage[]
}> {
  const ctx = new Context()
  ownedContexts.add(ctx)
  if (!withRegistry) {
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    // Without a projection registry the Agent registry stays pending until the test builds its remote.
    await ctx.use(AgentRegistry).settle()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('projections-store-only-harness'), meta: { cwd: '/workspace' } })
    return {
      ctx,
      session,
      claim: () => { throw new Error('inbox is unavailable without the projection registry') },
    }
  }
  await mountAgentLoopTestDependencies(ctx)
  const loop = await mountAgentLoopTestHarness(ctx)
  const agent = await loop.create(
    brandString<SessionId>(`session-projections-${String(nextHarnessSession++)}`),
    {},
    { cwd: '/workspace' },
  )
  return {
    ctx,
    session: agent.session,
    claim: target => loop.claim(agent, target, 1),
  }
}

/** Append `count` user messages so the log has paginable message boundaries. */
function seedMessages(session: Session, count: number): void {
  for (let i = 0; i < count; i++) {
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `m${i}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
  }
}

const remote = async (ctx: Context) => await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })

describe('session.history projections block', () => {
  it('keeps the v0 numeric seed cut on the wire while logical headers expose only lineage', async () => {
    const ctx = new Context()
    await ctx.use(SessionStore)
    await ctx.use(PersistedSessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(AgentRegistry)
    const parent = await createLiveSession(ctx, { id: brandString<SessionId>('wire-seed-parent'), meta: { cwd: '/workspace' } })
    parent.append('turn/start', { turn: 1 })
    parent.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const inheritedEventCount = parent.seq
    const child = await createLiveSession(ctx, {
      id: brandString<SessionId>('wire-seed-child'),
      seed: parent.snapshotEvents(),
      inheritedEventCount,
      meta: {
        cwd: '/workspace',
        parentSession: parent.id,
        isSeeded: true,
      },
    })

    const snapshot = await opening(await remote(ctx), child.id)

    expect(snapshot.header).toEqual({
      version: SESSION_FORMAT_VERSION,
      id: child.id,
      createdAt: child.header.createdAt,
      cwd: '/workspace',
      parentSession: parent.id,
      isSeeded: true,
    })
    expect(snapshot.header).not.toHaveProperty('seedLength')
  })

  it('tracks pending and used model selections across repeated request headers', async () => {
    const { ctx, session } = await harness(true)
    await remote(ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
    const selected = { provider: 'p', model: 'next' }
    session.append('model/selection', selected)
    session.append('model/selection', selected)
    session.append('request/header', {
      header: { config: { provider: 'p', model: 'used' } }, reason: 'initial',
    })
    session.append('request/header', {
      header: { config: { provider: 'p', model: 'used' } }, reason: 'initial',
    })

    expect(ctx.sessionProjections.getProjections(session).values.modelSelection).toEqual({
      lastUsed: { provider: 'p', model: 'used' },
      next: selected,
    })

    session.append('request/header', {
      header: { config: selected }, reason: 'initial',
    })
    expect(ctx.sessionProjections.getProjections(session).values.modelSelection).toEqual({
      lastUsed: selected,
      next: selected,
    })
  })

  it('serves the unit value on the tail page with asOfSeq = last event seq', async () => {
    const { ctx, session } = await harness(true)
    await ctx.sessionProjections.register(lastUserUnit())
    seedMessages(session, 3)
    const snapshot = await opening(await remote(ctx), session.id)
    const { records, projections } = snapshot
    expect(projections.asOfSeq).toBe(session.seq - 1)
    expect(projections.values['test/last-user']).toEqual({ text: 'm2' })
    // asOfSeq IS the window tail: the last served event carries it.
    const last = records.at(-1)
    expect(last?.event.seq).toBe(projections.asOfSeq)
  })

  it('reconstructs a cold persisted queue without publishing or resuming an Agent', async () => {
    const ctx = new Context()
    ownedContexts.add(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await mountAgentLoopTestHarness(ctx)
    const coldId = brandString<SessionId>('cold-persisted-queue')
    const meta: SessionHeader = { version: SESSION_FORMAT_VERSION, id: coldId, createdAt: 1, cwd: '/tmp', isSeeded: false }
    const message = createUserMessage({
      content: [{ type: 'text', text: 'survive process restart' }],
      source: { kind: 'user' },
    })
    const events: SessionEvent[] = [{
      type: 'agent/inbox/spliced',
      seq: SessionSeq(0),
      time: 2,
      data: { target: 'next-turn', start: 0, inserted: [message] },
    }]
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
      list: () => Promise.resolve([meta]),
      inspect: () => Promise.resolve({ meta, events, inheritedEventCount: SessionLogOffset(0) }),
    }) as never)
    const snapshot = await opening(await remote(ctx), coldId)

    expect(snapshot.projections.values.inbox).toEqual({
      'next-turn': [message],
      'next-step': [],
    })
    expect(ctx.agents.get(coldId)).toBeUndefined()
    expect(ctx.sessions.get(coldId)).toBeUndefined()
  })

  it('removes claimed steering from the pending Inbox projection immediately', async () => {
    const { ctx, session, claim } = await harness(true)
    const proxy = await remote(ctx)
    const message = createUserMessage({
      content: [{ type: 'text', text: 'apply this now' }],
      source: { kind: 'user' },
    })
    const agent = ctx.agents.get(session.id)
    if (agent === undefined) throw new Error('missing Agent')
    agent.inbox.append('next-step', message)
    claim('next-step')

    const during = await opening(proxy, session.id)
    expect(during.projections.values.inbox).toEqual({
      'next-turn': [],
      'next-step': [],
    })

    session.append('user/message', message, { surfaceOp: 'append' })
    const settled = await opening(proxy, session.id)
    expect(settled.projections.values.inbox).toEqual({
      'next-turn': [],
      'next-step': [],
    })

    const rejected = createUserMessage({
      content: [{ type: 'text', text: 'reject this pre-step' }],
      source: { kind: 'user' },
    })
    session.append('turn/start', { turn: 1 })
    agent.inbox.append('next-step', rejected)
    claim('next-step')
    session.append('turn/end', { turn: 1, reason: { kind: 'blocked' } })
    const closed = await opening(proxy, session.id)
    expect(closed.projections.values.inbox).toEqual({
      'next-turn': [],
      'next-step': [],
    })
  })

  it('returns a complete current replacement cut on each follow generation', async () => {
    const { ctx, session } = await harness(true)
    await ctx.sessionProjections.register(lastUserUnit())
    seedMessages(session, 2)

    const snapshot = await opening(await remote(ctx), session.id)

    expect(snapshot.records.map(record => record.event.seq)).toEqual([0, 1])
    expect(snapshot.projections.asOfSeq).toBe(1)
    expect(snapshot.projections.values).toEqual(
      expect.objectContaining({ 'test/last-user': { text: 'm1' } }),
    )
  })

  it('projects an empty log at cursor -1', async () => {
    const { ctx, session } = await harness(true)
    await ctx.sessionProjections.register(lastUserUnit())

    const snapshot = await opening(await remote(ctx), session.id)

    expect(snapshot.records).toEqual([])
    expect(snapshot.projections.asOfSeq).toBe(-1)
    expect(snapshot.projections.values).toEqual(
      expect.objectContaining({ 'test/last-user': null }),
    )
  })

  it('publishes the attachments imageLimits as a constant unit while both seams are composed', async () => {
    const { ctx, session } = await harness(true)
    const limits = {
      maxImageBytes: 5 * 1024 * 1024,
      maxImagesPerMessage: 20,
      maxMessageImageBytes: 100 * 1024 * 1024,
      maxImagePixels: 40_000_000,
      maxImageDimension: 2000,
      mediaTypes: ['image/png'] as const,
    }
    await ctx.use(class extends AttachmentStore {
      readonly imageLimits = limits
      validateImage(): Promise<void> { return Promise.resolve() }
      saveImage(): Promise<never> { return Promise.reject(new Error('unused')) }
      readImage(): Promise<never> { return Promise.reject(new Error('unused')) }
    })
    const gateway = await remote(ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
    seedMessages(session, 2)
    const snapshot = await opening(gateway, session.id)
    expect(snapshot.projections.values['imageLimits']).toEqual(limits)
    // Constant unit: appending events must never broadcast an imageLimits projection.
    await new Promise(resolve => setTimeout(resolve, 0))
    const abort = new AbortController()
    const iterator = gateway.control(abort.signal)[Symbol.asyncIterator]()
    await iterator.next()
    const next = iterator.next()
    seedMessages(session, 1)
    await new Promise(resolve => setTimeout(resolve, 0))
    await expect(next).resolves.toMatchObject({
      done: false,
      value: { type: 'projection', changes: [{ key: 'sessionListMetadata' }] },
    })
    const extra = iterator.next()
    const quiet = Symbol('quiet')
    expect(await Promise.race([
      extra,
      new Promise<typeof quiet>(resolve => setTimeout(() => { resolve(quiet) }, 0)),
    ])).toBe(quiet)
    abort.abort()
    await expect(extra).resolves.toEqual({ done: true, value: undefined })
  })

  it("publishes image limits from the Controller's attachment dependency", async () => {
    const { ctx, session } = await harness(true)
    seedMessages(session, 1)
    const snapshot = await opening(await remote(ctx), session.id)
    expect(snapshot.projections.values.imageLimits).toEqual(ctx.attachments.imageLimits)
  })

  it('never carries the block on loadOlder pages (beforeSeq present)', async () => {
    const { ctx, session } = await harness(true)
    await ctx.sessionProjections.register(lastUserUnit())
    seedMessages(session, 5)
    const older = await page(await remote(ctx), request({
      sessionId: session.id, throughSeq: session.seq - 1, beforeSeq: 3, maxMessages: 2,
    }))
    expect(older.ok).toBe(true)
    if (!older.ok) throw new Error('unreachable')
    expect('projections' in older.value).toBe(false)
  })

  it('serves no block when the composition has no projection registry', async () => {
    const { ctx, session } = await harness(false)
    seedMessages(session, 2)
    const response = await page(await remote(ctx), request({ sessionId: session.id, throughSeq: session.seq - 1 }))
    expect(response.ok).toBe(true)
    if (!response.ok) throw new Error('unreachable')
    expect('projections' in response.value).toBe(false)
  })

  it('never exposes a host-only unit through history, listing, or push frames', async () => {
    const { ctx, session } = await harness(true)
    await ctx.sessionProjections.register(internalCountUnit())
    const proxy = await remote(ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
    const abort = new AbortController()
    const iterator = proxy.control(abort.signal)[Symbol.asyncIterator]()
    const baseline = await iterator.next()
    if (baseline.done || baseline.value.type !== 'baseline') {
      throw new Error('control stream ended before its baseline')
    }
    expect('test/internal-count' in (baseline.value.value.projections[session.id]?.values ?? {}))
      .toBe(false)

    seedMessages(session, 1)
    let changed = await iterator.next()
    while (!changed.done && changed.value.type === 'projection'
      && !changed.value.changes.some(change => change.key === 'sessionListMetadata')) {
      expect(changed.value.changes.map(change => change.key)).not.toContain('test/internal-count')
      changed = await iterator.next()
    }
    if (changed.done || changed.value.type !== 'projection') throw new Error('control stream ended before its projection')
    const keys = changed.value.changes.map(change => change.key)
    expect(keys).toContain('sessionListMetadata')
    expect(keys).not.toContain('test/internal-count')
    abort.abort()
    await iterator.return?.()

    const history = await opening(proxy, session.id)
    expect('test/internal-count' in history.projections.values).toBe(false)
    const listing = await proxy.list(request({}))
    if (!listing.ok) throw new Error('listing failed')
    const row = listing.value.items.find(item => item.sessionId === session.id)
    expect('test/internal-count' in (row?.projections?.values ?? {})).toBe(false)
  })

  it('drops a disposed registration from subsequent tail pages (empty block, key absent)', async () => {
    const { ctx, session } = await harness(true)
    const dispose = await ctx.sessionProjections.register(lastUserUnit())
    seedMessages(session, 1)
    const proxy = await remote(ctx)
    const before = await opening(proxy, session.id)
    expect(before.projections.values['test/last-user']).toEqual({ text: 'm0' })

    await dispose.dispose()
    const after = await opening(proxy, session.id)
    // The registry stays mounted; only the disposed key leaves while the
    // gateway-owned Session-list unit remains.
    expect(after.projections.asOfSeq).toBe(session.seq - 1)
    expect('test/last-user' in after.projections.values).toBe(false)
    expect(after.projections.values.sessionListMetadata).toEqual({
      blank: true,
      lastPromptAt: session.eventAt(SessionSeq(session.seq - 1))?.time,
    })
  })

  it('removes the gateway-owned Session-list unit when the gateway fiber unloads', async () => {
    const { ctx, session } = await harness(true)
    expect('sessionListMetadata' in ctx.sessionProjections.getProjections(session).values).toBe(false)
    const fiber = ctx.use(Object.assign(async (gatewayCtx: Context) => {
      await createSessionTestRemote(gatewayCtx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    }, { inject: ['sessions', 'agents', 'sessionProjections'] }))
    await fiber
    await vi.waitFor(() => {
      expect(ctx.sessionProjections.getProjections(session).values.sessionListMetadata)
        .toEqual({ blank: true, lastPromptAt: null })
    })
    await fiber.dispose()
    expect('sessionListMetadata' in ctx.sessionProjections.getProjections(session).values).toBe(false)
  })
})

describe('session.list projections column', () => {
  it('serves every summary wire value from the live registry', async () => {
    const { ctx, session } = await harness(true)
    await ctx.sessionProjections.register(lastUserUnit())
    const gateway = await remote(ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
    session.append('turn/start', { turn: 1 })
    seedMessages(session, 1)
    const response = await gateway.list(request({}))
    if (!response.ok) throw new Error('unreachable')
    const row = response.value.items.find(item => item.sessionId === session.id)
    expect(row?.projections?.values['test/last-user']).toEqual({ text: 'm0' })
    expect(row?.projections?.values.sessionListMetadata).toEqual({
      blank: false,
      lastPromptAt: session.eventAt(SessionSeq(session.seq - 1))?.time,
    })
    expect(row?.projections?.asOfSeq).toBe(session.seq - 1)
  })

  it('lists the latest preset selected by a blank Session instead of its creation preset', async () => {
    const { ctx } = await harness(true)
    const session = await createLiveSession(ctx, {
      id: brandString<SessionId>('preset-list'),
      meta: { cwd: '/workspace', agentPreset: 'standard' },
    })
    await ctx.sessionProjections.register(agentPresetProjectionDefinition)
    const gateway = await remote(ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
    session.append('agent-preset/selected', { agentPreset: 'minimal' })

    const response = await gateway.list(request({}))
    if (!response.ok) throw new Error('unreachable')
    const row = response.value.items.find(item => item.sessionId === session.id)
    expect(row?.projections?.values.agentPreset).toBe('minimal')
  })

  it('computes every summary key for a live row without computing summary-excluded units', async () => {
    const { ctx, session } = await harness(true)
    seedMessages(session, 1)
    await ctx.sessionProjections.register(lastUserUnit())
    const excludedApply = vi.fn((state: number) => state + 1)
    await ctx.sessionProjections.register({
      key: 'test/summary-excluded',
      stateSchema: z.number().int().nonnegative(),
      init: () => 0,
      apply: excludedApply,
      wire: { viewSchema: z.number().int().nonnegative(), view: state => state, summary: false },
      stateVersion: 1,
    })

    const response = await (await remote(ctx)).list(request({}))
    if (!response.ok) throw new Error('unreachable')
    const row = response.value.items.find(item => item.sessionId === session.id)
    expect(row?.projections?.values['test/last-user']).toEqual({ text: 'm0' })
    expect(row?.projections?.asOfSeq).toBe(session.seq - 1)
    expect('test/summary-excluded' in (row?.projections?.values ?? {})).toBe(false)
    expect(excludedApply).not.toHaveBeenCalled()
  })

  it('carries list metadata and unavailable retry eligibility through registered summary keys', async () => {
    const { ctx, session } = await harness(false)
    seedMessages(session, 1)
    const response = await (await remote(ctx)).list(request({}))
    if (!response.ok) throw new Error('unreachable')
    const row = response.value.items.find(item => item.sessionId === session.id)
    expect(row?.projections?.kind).toBe('sequenced')
    expect(Object.keys(row?.projections?.values ?? {})).toEqual([...ctx.sessionProjections.summaryKeys()])
    expect(Object.keys(row?.projections?.values ?? {})).toEqual(['sessionListMetadata', 'conversationContinuation'])
    expect(row?.projections?.values.conversationContinuation).toBeNull()
  })

  it('serves the summary projection hints from the cache with zero log loads', async () => {
    const { ctx } = await harness(true)
    const coldId = brandString<SessionId>('session-cold-listing')
    const load = () => { throw new Error('list must not load event logs') }
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
      list: async () => [{ version: SESSION_FORMAT_VERSION, id: coldId, createdAt: 5, isSeeded: false, cwd: '/tmp' }],
      inspect: load,
      open: load,
    }) as never)
    let seenKeys: unknown
    // The carrier hands the listed header through as the identity witness.
    vi.spyOn(ctx.sessionProjections, 'getProjectionsFromCache').mockImplementation((meta, keys) => {
      seenKeys = keys
      return meta.id === coldId && meta.createdAt === 5
        ? {
          asOfSeq: SessionSeq(7),
          values: {
            'test/last-user': { text: 'cached' },
            sessionListMetadata: { blank: false, lastPromptAt: 6 },
            title: 'Cached title',
          },
          meta: {},
        }
        : undefined
    })
    const response = await (await remote(ctx)).list(request({}))
    if (!response.ok) throw new Error('unreachable')
    const row = response.value.items.find(item => item.sessionId === coldId)
    expect(row?.running).toBe(false)
    expect(row?.projections).toEqual({
      kind: 'cached',
      asOfSeq: 7,
      values: {
        'test/last-user': { text: 'cached' },
        sessionListMetadata: { blank: false, lastPromptAt: 6 },
        title: 'Cached title',
      },
    })
    // The cold branch passes the registry's own summary set, not a fresh list.
    expect(seenKeys).toBe(ctx.sessionProjections.summaryKeys())
  })

  it('keeps persisted host-only state out of a cold session.list response', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-api-projcache-'))
    const ctx = new Context()
    try {
      await ctx.use(Storage)
      await ctx.use(StorageJson, { root })
      await ctx.use(StorageDomain, { backend: 'json' })
      await ctx.use(SessionStore)
      await ctx.use(PersistedSessionDataService)
      await ctx.use(SessionProjectionRegistry)
      await ctx.use(AgentRegistry)
      await ctx.sessionProjections.register(privatePromptUnit())
      await ctx.use(SessionProjectionCache, { writeEveryEvents: 100, writeIntervalMs: 60_000 })
      const gateway = await remote(ctx)
      await new Promise(resolve => setTimeout(resolve, 0))

      const id = brandString<SessionId>('session-cold-host-state')
      const secret = 'private prompt text from the cache'
      let session: Session | undefined
      const owner = ctx.use(Object.assign(async (sessionCtx: Context) => {
        session = await createLiveSession(sessionCtx, { id, meta: { createdAt: 5, cwd: '/workspace' } })
      }, { inject: ['sessions'] }))
      await owner
      if (session === undefined) throw new Error('session was not created')
      session.append('turn/start', { turn: 1 })
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: secret }],
        source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      await ctx.sessionProjectionCache.write(session)
      const stored = await readFile(
        join(root, projectionCacheDomainSpec.name, 'sessions', `${id}.json`),
        'utf8',
      )
      expect(stored).toContain(secret)

      const header = session.header
      await owner.dispose()
      expect(ctx.sessions.get(id)).toBeUndefined()
      ctx.provide('sessionPersistence', {
        list: async () => [{ header, revision: 'test:cold-host-state:1' }],
      } as never)

      const response = await gateway.list(request({}))
      if (!response.ok) throw new Error('unreachable')
      const row = response.value.items.find(item => item.sessionId === id)
      expect(row?.projections?.values.sessionListMetadata).toMatchObject({ blank: false })
      expect('test/private-prompt' in (row?.projections?.values ?? {})).toBe(false)
      expect(JSON.stringify(row)).not.toContain(secret)
    } finally {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('lists a forked Session\'s cached title after a Host restart without opening its body', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-api-projcache-'))
    const id = brandString<SessionId>('session-cold-fork')
    /** One Host process over `root`: storage stack, registry with the title unit, and the cache. */
    const boot = async (): Promise<Context> => {
      const ctx = new Context()
      await ctx.use(Storage)
      await ctx.use(StorageJson, { root })
      await ctx.use(StorageDomain, { backend: 'json' })
      await ctx.use(SessionStore)
      await ctx.use(PersistedSessionDataService)
      await ctx.use(SessionProjectionRegistry)
      await ctx.use(AgentRegistry)
      await ctx.sessionProjections.register(titleProjectionDefinition)
      await ctx.use(SessionProjectionCache, { writeEveryEvents: 100, writeIntervalMs: 60_000 })
      return ctx
    }

    // First process: a fork inherits its ancestor's prompt and title, the
    // cache checkpoints the fold, and the process ends without ever listing.
    const first = await boot()
    let header: SessionHeader | undefined
    let lastSeq: number | undefined
    let promptTime: number | undefined
    try {
      await remote(first)
      await new Promise(resolve => setTimeout(resolve, 0))
      let child: Session | undefined
      const owner = first.use(Object.assign(async (sessionCtx: Context) => {
        const parent = await createLiveSession(sessionCtx, {
          id: brandString<SessionId>('session-cold-fork-parent'),
          meta: { createdAt: 5, cwd: '/workspace' },
        })
        parent.append('turn/start', { turn: 1 })
        promptTime = parent.append('user/message', createUserMessage({
          content: [{ type: 'text', text: 'ancestor prompt' }],
          source: { kind: 'user' },
        }), { surfaceOp: 'append' }).time
        parent.append('session/title', { title: 'Forked title', messageSeqs: [], source: { kind: 'user' } })
        parent.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
        const events = parent.snapshotEvents()
        const cut = events.at(-1)!.seq
        child = await createLiveSession(sessionCtx, {
          id,
          seed: buildForkSeed(events, cut),
          inheritedEventCount: SessionLogOffset(cut + 1),
          meta: { cwd: '/workspace', isSeeded: true },
        })
      }, { inject: ['sessions'] }))
      await owner
      if (child === undefined) throw new Error('child was not forked')
      expect(child.header.isSeeded).toBe(true)
      expect(child.inheritedEventCount).toBe(4)
      await first.sessionProjectionCache.write(child)
      header = child.header
      lastSeq = child.seq - 1
      await owner.dispose()
    } finally {
      await first.fiber.dispose()
    }
    if (header === undefined || lastSeq === undefined || promptTime === undefined) throw new Error('unreachable')

    // Second process: persistence knows the header, the cache holds the
    // record, and nothing opens the log.
    const second = await boot()
    try {
      const gateway = await remote(second)
      await new Promise(resolve => setTimeout(resolve, 0))
      const load = () => { throw new Error('a cold fork listing must not load the event log') }
      second.provide('sessionPersistence', testSessionPersistence(second, {
        list: async () => [header],
        inspect: load,
        open: load,
      }) as never)

      const response = await gateway.list(request({}))
      if (!response.ok) throw new Error('unreachable')
      const row = response.value.items.find(item => item.sessionId === id)
      // Cold recency is the later of the header's creation time and the cached
      // last prompt; the fork's creation time is wall-clock and may trail the
      // inherited prompt by a tick.
      expect(row).toMatchObject({ blank: false, updatedAt: Math.max(header.createdAt, promptTime) })
      expect(row?.projections).toMatchObject({
        kind: 'cached',
        asOfSeq: lastSeq,
        values: { title: 'Forked title', sessionListMetadata: { blank: false, lastPromptAt: promptTime } },
      })
    } finally {
      await second.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('cold rows without a cache plugin (or without a stored row) just lack the column', async () => {
    const { ctx } = await harness(true)
    const coldId = brandString<SessionId>('session-cold-uncached')
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
      list: async () => [{ version: SESSION_FORMAT_VERSION, id: coldId, createdAt: 5, isSeeded: false, cwd: '/tmp' }],
    }) as never)
    const response = await (await remote(ctx)).list(request({}))
    if (!response.ok) throw new Error('unreachable')
    const row = response.value.items.find(item => item.sessionId === coldId)
    expect(row).toBeDefined()
    expect(row !== undefined && 'projections' in row).toBe(false)
  })

  it('a throwing column read degrades that row, never the listing', async () => {
    const { ctx, session } = await harness(true)
    await ctx.sessionProjections.register({
      ...lastUserUnit(),
      wire: {
        viewSchema: z.union([z.object({ text: z.string() }), z.null()]),
        view: () => { throw new Error('unit exploded') },
      },
    })
    seedMessages(session, 1)
    const response = await (await remote(ctx)).list(request({}))
    if (!response.ok) throw new Error('unreachable')
    const row = response.value.items.find(item => item.sessionId === session.id)
    expect(row).toBeDefined()
    expect(row !== undefined && 'projections' in row).toBe(false)
  })

  it('a stopped host-only unit leaves the control baseline, history read, and listing intact', async () => {
    const { ctx, session } = await harness(true)
    vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await ctx.sessionProjections.register({
      ...internalCountUnit(),
      apply: (_state, event) => { if (event.type === 'user/message') throw new Error('host-only unit stopped'); return 0 },
    })
    const proxy = await remote(ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
    seedMessages(session, 1)
    const abort = new AbortController()
    const iterator = proxy.control(abort.signal)[Symbol.asyncIterator]()
    const baseline = await iterator.next()
    if (baseline.done || baseline.value.type !== 'baseline') throw new Error('control stream ended before its baseline')
    expect(baseline.value.value.projections[session.id]?.values['test/last-user']).toBeUndefined()
    abort.abort()
    await iterator.return?.()
    expect(await proxy.projections({ sessionId: session.id })).toMatchObject({ ok: true, value: { kind: 'sequenced' } })
    const listing = await proxy.list(request({}))
    if (!listing.ok) throw new Error('listing failed')
    expect(listing.value.items.find(item => item.sessionId === session.id)?.projections).toBeDefined()
  })

  it('a unit stopped by a failed transition fails every live read as its own fold did', async () => {
    const { ctx, session } = await harness(true)
    vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const failure = new Error('unit stopped')
    await ctx.sessionProjections.register({
      ...lastUserUnit(),
      apply: (state, event) => { if (event.type === 'user/message') throw failure; return state },
    })
    const proxy = await remote(ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
    seedMessages(session, 1)
    // Listing: the row loses its projection column, the listing survives.
    const listing = await proxy.list(request({}))
    if (!listing.ok) throw new Error('listing failed')
    const row = listing.value.items.find(item => item.sessionId === session.id)
    expect(row).toBeDefined()
    expect(row !== undefined && 'projections' in row).toBe(false)
    // History read: the stopped unit's value fails the read.
    expect(await proxy.projections({ sessionId: session.id })).toMatchObject({
      ok: false, error: { code: 'gateway/internal', cause: failure },
    })
    // Control baseline: the stream fails before its baseline.
    const abort = new AbortController()
    const iterator = proxy.control(abort.signal)[Symbol.asyncIterator]()
    await expect(iterator.next()).rejects.toThrow('unit stopped')
    abort.abort()
  })
})

describe('Session control projection frames', () => {
  /** Drain frames until `count` projection replacements arrive. */
  async function collect(
    iterable: AsyncIterable<SessionControlFrame>,
    count: number,
    abort: AbortController,
    keys: readonly string[],
  ): Promise<SessionControlFrame[]> {
    const frames: SessionControlFrame[] = []
    for await (const frame of iterable) {
      frames.push(frame)
      if (frames.filter(candidate => candidate.type === 'projection' && candidate.changes.some(change => keys.includes(change.key))).length >= count) abort.abort()
    }
    return frames
  }

  it('broadcasts one frame per event listing changed views in registration order and skips same-reference applies', async () => {
    const { ctx, session } = await harness(true)
    await ctx.sessionProjections.register(lastUserUnit())
    const proxy = await remote(ctx)
    // The controller's onEventChanged subscription lives in an inject child whose
    // fiber activates asynchronously; yield until it lands before appending.
    await new Promise(resolve => setTimeout(resolve, 0))
    const abort = new AbortController()
    const stream = proxy.control(abort.signal)
    const collected = collect(stream, 3, abort, ['test/last-user', 'sessionListMetadata'])

    const now = vi.spyOn(Date, 'now').mockReturnValue(100)
    seedMessages(session, 1)
    now.mockReturnValue(200)
    session.append('turn/start', { turn: 1 })
    now.mockReturnValue(300)
    // The equal payload is a new object, so Object.is still treats its view as changed.
    seedMessages(session, 1)
    now.mockRestore()

    const frames = await collected
    const pushes = frames.filter((f): f is Extract<SessionControlFrame, { type: 'projection' }> => f.type === 'projection')
    expect(pushes).toEqual([
      {
        // The first drive publishes every unit it sees for the first time, the constant imageLimits included.
        type: 'projection', sessionId: session.id, seq: 0, changes: [
          { key: 'modelSelection', val: { lastUsed: null, next: null } },
          { key: 'inbox', val: { 'next-turn': [], 'next-step': [] } },
          { key: 'admitting', val: { admitting: [], settled: [] } },
          { key: 'test/last-user', val: { text: 'm0' } },
          { key: 'sessionListMetadata', val: { blank: true, lastPromptAt: 100 } },
          { key: 'conversationContinuation', val: null },
          { key: 'imageLimits', val: ctx.attachments.imageLimits },
        ],
      },
      {
        type: 'projection', sessionId: session.id, seq: 1, changes: [
          { key: 'sessionListMetadata', val: { blank: false, lastPromptAt: 100 } },
        ],
      },
      {
        type: 'projection', sessionId: session.id, seq: 2, changes: [
          { key: 'test/last-user', val: { text: 'm0' } },
          { key: 'sessionListMetadata', val: { blank: false, lastPromptAt: 300 } },
        ],
      },
    ])
    // Frame seq aligns with the tail block's asOfSeq vocabulary (higher-seq-wins compatible).
    const tail = await opening(proxy, session.id)
    expect(tail.projections.asOfSeq).toBe(pushes.at(-1)?.seq)
  })

  it('streams one observeProjections change per event for the observed Session only', async () => {
    const { ctx, session } = await harness(true)
    await ctx.sessionProjections.register(lastUserUnit())
    const proxy = await remote(ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
    const other = await createLiveSession(ctx, { id: brandString<SessionId>('projections-observer-other'), meta: { cwd: '/workspace' } })
    const abort = new AbortController()
    const changes = proxy.observeProjections({ sessionId: session.id }, abort.signal)[Symbol.asyncIterator]()
    expect(await changes.next()).toEqual({ done: false, value: { type: 'ready' } })

    const now = vi.spyOn(Date, 'now').mockReturnValue(100)
    seedMessages(other, 1)
    seedMessages(session, 1)
    now.mockRestore()

    expect(await changes.next()).toEqual({
      done: false,
      value: {
        type: 'projection', seq: 0, changes: [
          { key: 'modelSelection', val: { lastUsed: null, next: null } },
          { key: 'inbox', val: { 'next-turn': [], 'next-step': [] } },
          { key: 'admitting', val: { admitting: [], settled: [] } },
          { key: 'test/last-user', val: { text: 'm0' } },
          { key: 'sessionListMetadata', val: { blank: true, lastPromptAt: 100 } },
          { key: 'conversationContinuation', val: null },
          { key: 'imageLimits', val: ctx.attachments.imageLimits },
        ],
      },
    })
    abort.abort()
    expect(await changes.next()).toEqual({ done: true, value: undefined })
  })
})
