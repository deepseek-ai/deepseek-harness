import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { Context, LoggerLevel } from '@deepseek-ai/cordis'
import {
  SESSION_FORMAT_VERSION,
  type SessionId,
  SessionLogOffset,
  SessionSeq,
  type SessionEvent,
  type SessionHeader,
} from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService, replaySessionFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { LiveSessionOptions } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionStore, { type Session } from '@deepseek-ai/dsh-session-store'
import { createSessionFormatCatalogWithChildren } from '@deepseek-ai/dsh-session-format-catalog'
import DeepSeekLlmApiExtensionRegistry from '@deepseek-ai/dsh-deepseek-llm-api-extensions'
import { APP_IDENTITY, createDeveloperMessage, createAssistantMessage, createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { EnvironmentAttributes } from '@deepseek-ai/dsh-host-environment'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import * as SessionLogDeepSeek from '../src/index.ts'
import OTel, { type ExecutionEnvironmentSnapshot } from '@deepseek-ai/dsh-otel'
import type { HostFactsOptions } from '../src/environment.ts'
import type { DeepSeekSessionLogExtension, DeepSeekSessionLogWireEvent, DeepSeekSessionLogWireSurfaceOp } from '../src/types.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const hostQueries = vi.hoisted(() => ({ collectEnvironment: vi.fn() }))
vi.mock('@deepseek-ai/dsh-host-environment', async importOriginal => ({
  ...await importOriginal<typeof import('@deepseek-ai/dsh-host-environment')>(),
  collectEnvironment: hostQueries.collectEnvironment,
}))

/** A snapshot from an Apple Silicon host running the x64 binary under translation. */
const translatedHost: EnvironmentAttributes = {
  os_name: 'macos', os_version: 'darwin 25.0.0', os_version_full: '26.1 (25B78)', os_build: '25B78',
  os_arch: 'arm64', app_arch: 'x64', cpu_model: 'Fixture CPU', cpu_logical_count: 8,
  cpu_physical_core_count: 8, memory_total_bytes: 17179869184, missing_fields: {},
}

const contexts: Context[] = []
const endpoint = { hostname: 'api.deepseek.com', signal: new AbortController().signal }

beforeEach(() => {
  hostQueries.collectEnvironment.mockReset()
  hostQueries.collectEnvironment.mockResolvedValue(translatedHost)
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function harness(
  id: string,
  seed?: readonly SessionEvent[],
  creation?: Omit<LiveSessionOptions, 'id' | 'seed'>,
): Promise<{
  ctx: Context
  session: SessionInterface
  disposeUpload: () => Promise<void>
}> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(DeepSeekLlmApiExtensionRegistry)
  const upload = ctx.plugin(SessionLogDeepSeek, { enabled: true })
  await upload
  const options = seed === undefined
    ? undefined
    : { seed, ...creation }
  const session = await createLiveSession(ctx, { id: brandString<SessionId>(id), ...options })
  return { ctx, session, disposeUpload: () => upload.dispose() }
}

function body(text = 'x'.repeat(300)) {
  return { messages: [{ role: 'user', content: text }] }
}

describe('incremental DeepSeek session-log upload', () => {
  it.each([
    ['deepseek.com', true], ['api.deepseek.com', true], ['a.b.deepseek.com.', true],
    ['notdeepseek.com', false], ['deepseek.com.example.org', false], ['127.0.0.1', false],
  ])('applies the domain restriction to %s', async (hostname, eligible) => {
    vi.stubEnv('DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS', undefined)
    const { ctx, session } = await harness('domain')
    session.append('turn/start', { turn: 1 })
    const read = vi.spyOn(session, 'snapshotEvents')
    const prepared = await ctx.deepseekLlmApiExtensions.prepare({ ...endpoint, hostname, body: body(), sessionId: session.id })
    expect(Object.hasOwn(prepared.fields, 'dsh_session_log')).toBe(eligible)
    expect(read).toHaveBeenCalledTimes(eligible ? 1 : 0)
    await prepared.accept()
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(eligible ? 0 : -1)
  })

  it.each([
    { value: undefined, configured: false },
    { value: ' ; ', configured: false },
    { value: 'Gateway.test.; other.test;gateway.test', configured: true },
  ])('reports additional model hosts once on startup for $value', async ({ value, configured }) => {
    vi.stubEnv('DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS', value)
    const { ctx, session } = await harness('custom-endpoint-warning')
    const warnings = () => ctx.logger.buffer.filter(message => message.type === 'warn')
    const expected = configured ? [expect.objectContaining({ args: [
      '%s permits session-log uploads to %s. The upload switch and request exclusions still apply.',
      'DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS', 'gateway.test, other.test',
    ] })] : []
    expect(warnings()).toEqual(expected)

    session.append('turn/start', { turn: 1 })
    for (const [hostname, listed] of [
      ['gateway.test', true], ['other.test.', true], ['unlisted.test', false],
      ['sub.gateway.test', false], ['gateway.test.other', false], ['notgateway.test', false],
    ] as const) {
      const request = await ctx.deepseekLlmApiExtensions.prepare({ ...endpoint, hostname, body: body(), sessionId: session.id })
      expect(Object.hasOwn(request.fields, 'dsh_session_log')).toBe(configured && listed)
      await request.accept()
    }
    expect(warnings()).toEqual(expected)
  })

  it('publishes raw numeric sequence fields on its external wire DTO', () => {
    expectTypeOf<DeepSeekSessionLogExtension['sessionFormatVersion']>().toEqualTypeOf<number>()
    expectTypeOf<DeepSeekSessionLogExtension['afterSeq']>().toEqualTypeOf<number>()
    expectTypeOf<DeepSeekSessionLogExtension['throughSeq']>().toEqualTypeOf<number>()
    expectTypeOf<DeepSeekSessionLogExtension['events'][number]['seq']>().toEqualTypeOf<number>()
    expectTypeOf<DeepSeekSessionLogExtension['events'][number]['data']>().toEqualTypeOf<JsonValue>()
    expectTypeOf<DeepSeekSessionLogExtension['session']['seedLength']>()
      .toEqualTypeOf<number | undefined>()
  })

  it('requires surface placement and restricts sources to non-assistant surface wire events', () => {
    type System = Extract<DeepSeekSessionLogWireEvent, { type: 'system/message' }>
    type Assistant = Extract<DeepSeekSessionLogWireEvent, { type: 'assistant/message' }>
    type User = Extract<DeepSeekSessionLogWireEvent, { type: 'user/message' }>
    type Tool = Extract<DeepSeekSessionLogWireEvent, { type: 'tool/result' }>
    type LogOnly = Extract<DeepSeekSessionLogWireEvent, { type: 'turn/start' }>
    type Replace = Exclude<DeepSeekSessionLogWireSurfaceOp, 'append'>
    expectTypeOf<System['surfaceOp']>().toEqualTypeOf<DeepSeekSessionLogWireSurfaceOp>()
    expectTypeOf<System['sourceEventSeqs']>().toEqualTypeOf<readonly number[] | undefined>()
    expectTypeOf<Assistant['surfaceOp']>().toEqualTypeOf<DeepSeekSessionLogWireSurfaceOp>()
    expectTypeOf<User['surfaceOp']>().toEqualTypeOf<DeepSeekSessionLogWireSurfaceOp>()
    expectTypeOf<Tool['surfaceOp']>().toEqualTypeOf<DeepSeekSessionLogWireSurfaceOp>()
    expectTypeOf<Assistant['sourceEventSeqs']>().toEqualTypeOf<undefined>()
    expectTypeOf<LogOnly['sourceEventSeqs']>().toEqualTypeOf<undefined>()
    expectTypeOf<LogOnly['surfaceOp']>().toEqualTypeOf<undefined>()
    expectTypeOf<User['sourceEventSeqs']>().toEqualTypeOf<readonly number[] | undefined>()
    expectTypeOf<Tool['sourceEventSeqs']>().toEqualTypeOf<readonly number[] | undefined>()
    expectTypeOf<Replace>().toEqualTypeOf<{
      readonly op: 'replace'
      readonly startSeq: number
      readonly endSeq: number
    }>()
  })

  it('uploads developer changes with their placement and source-event references', async () => {
    const { ctx, session } = await harness('wire-developer')
    const message = createDeveloperMessage({ content: [{ type: 'tool-addition', toolName: 'search' }], source: { kind: 'tool-registry' } })
    const headerSeq = session.append('request/header', { reason: 'initial', header: { config: { provider: 'test', model: 'test' }, tools: [{ name: 'search', description: 'Search', parameters: {} }] } }).seq
    const first = session.append('developer/message', { turn: 1, step: 1, headerSeq, message }, { surfaceOp: 'append' })
    session.append('developer/message', {
      turn: 1, step: 1,
      message: createDeveloperMessage({ content: [{ type: 'tool-removal', toolName: 'search' }], source: { kind: 'tool-registry' } }),
    }, { surfaceOp: { op: 'replace', startSeq: first.seq, endSeq: first.seq }, sourceEventSeqs: [first.seq] })
    const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    expect(prepared.fields.dsh_session_log?.events).toEqual(session.snapshotEvents())
  })

  it('uploads Assistant provider metadata only through its embedded stream', async () => {
    const { ctx, session } = await harness('wire-assistant')
    const assistant = session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'Answer' }],
        source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      }),
      stream: [{ type: 'text-chunks', time0: 1, index: 0, dt: [], texts: ['Answer'] }],
    }, { surfaceOp: 'append' })
    const prepared = await ctx.deepseekLlmApiExtensions.prepare({
      body: body(), ...endpoint, sessionId: session.id,
    })
    expect(prepared.fields.dsh_session_log?.events).toEqual([{
      type: assistant.type,
      seq: Number(assistant.seq),
      time: assistant.time,
      data: assistant.data,
      surfaceOp: 'append',
    }])
  })

  it('uploads system append and replacement placement with unchanged data and source-event references', async () => {
    const { ctx, session } = await harness('wire-system')
    const headData = { turn: 1, step: 1, message: createSystemMessage('head'), extra: { retained: true } }
    const head = session.append('system/message', headData, { surfaceOp: 'append' })
    session.append('system/message', {
      turn: 1, step: 2, message: createSystemMessage('later'),
    }, { surfaceOp: 'append' })
    session.append('system/message', {
      turn: 1, step: 3, message: createSystemMessage('new head'),
    }, { surfaceOp: { op: 'replace', startSeq: head.seq, endSeq: head.seq }, sourceEventSeqs: [head.seq] })
    const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    expect(prepared.fields.dsh_session_log?.events).toEqual(session.snapshotEvents())
  })

  it.each(['extension/event', 'tool/code-dispatch', 'tool/code-dispatch-start'])('uploads opaque ignorable %s without interpreting its metadata', async (type) => {
    for (const metadata of [
      {},
      { surfaceOp: null },
      { sourceEventSeqs: null },
      { surfaceOp: { opaque: ['retained'] }, sourceEventSeqs: { opaque: [null] } },
    ]) {
      const event = {
        type, seq: SessionSeq(0), time: 1, data: { nested: [null, true] }, ignorable: true, ...metadata,
      } as unknown as SessionEvent
      const { ctx, session } = await harness('wire-opaque', [event])
      const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
      expect(prepared.fields.dsh_session_log?.events[0]).toStrictEqual(event)
      expect(session.deriveMessages()).toEqual([])
    }
  })

  it.each(['turn/start', 'assistant/attempt', 'request/context', 'tool/ptc-dispatch'])('rejects known log-only %s metadata before uploading', async (type) => {
    for (const metadata of [{ surfaceOp: 'append' }, { sourceEventSeqs: [0] }]) {
      const event = {
        type, seq: SessionSeq(0), time: 1, data: { turn: 1, step: 1, stream: [] }, ignorable: true, ...metadata,
      } as unknown as SessionEvent
      await expect(harness('wire-invalid', [event])).rejects.toThrow(/not surface-eligible/)
    }
  })

  it('collects host facts once per service instance under the configured bounds', async () => {
    const { ctx, session } = await harness('host-once')
    session.append('turn/start', { turn: 1 })
    await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    session.append('step/start', { turn: 1, step: 1 })
    await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })

    expect(hostQueries.collectEnvironment).toHaveBeenCalledTimes(1)
    const options = hostQueries.collectEnvironment.mock.calls[0]?.[0] as HostFactsOptions
    expect(options.timeoutMillis).toBe(5000)
    expect(options.maxOutputBytes).toBe(16384)
    expect(options.signal.aborted).toBe(false)
  })

  it('reports Windows four-segment osVersion, osVersionFull, and osBuild, and omits unavailable fields on fallback', async () => {
    hostQueries.collectEnvironment.mockResolvedValueOnce({
      os_name: 'windows', os_version: '10.0.26100.3476', os_version_full: '10.0.26100.3476', os_build: '26100',
      os_arch: 'x64', app_arch: 'x64', missing_fields: {},
    })
    const full = await harness('host-win-full')
    full.session.append('turn/start', { turn: 1 })
    const fullPrepared = await full.ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: full.session.id })
    expect(fullPrepared.fields.dsh_session_log?.environment).toEqual({
      appVersion: APP_IDENTITY.version,
      osName: 'windows',
      osVersion: '10.0.26100.3476',
      osVersionFull: '10.0.26100.3476',
      osBuild: '26100',
      osArch: 'x64',
      appArch: 'x64',
    })

    hostQueries.collectEnvironment.mockResolvedValueOnce({
      os_name: 'windows', os_version: 'win32 10.0.26100', os_build: '26100',
      os_arch: 'x64', app_arch: 'x64', missing_fields: { os_version_full: 'unavailable' },
    })
    const fallback = await harness('host-win-fallback')
    fallback.session.append('turn/start', { turn: 1 })
    const fallbackPrepared = await fallback.ctx.deepseekLlmApiExtensions.prepare({
      body: body(), ...endpoint, sessionId: fallback.session.id,
    })
    expect(fallbackPrepared.fields.dsh_session_log?.environment).toEqual({
      appVersion: APP_IDENTITY.version,
      osName: 'windows',
      osVersion: 'win32 10.0.26100',
      osBuild: '26100',
      osArch: 'x64',
      appArch: 'x64',
    })
  })

  it('omits host facts the platform does not report', async () => {
    hostQueries.collectEnvironment.mockResolvedValue({
      os_name: 'linux', app_arch: 'x64',
      missing_fields: { os_version_full: 'unsupported', os_build: 'unsupported', os_arch: 'unsupported', cpu_physical_core_count: 'unsupported' },
    })
    const { ctx, session } = await harness('host-partial')
    session.append('turn/start', { turn: 1 })
    const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })

    expect(prepared.fields.dsh_session_log?.environment).toEqual({
      appVersion: APP_IDENTITY.version, osName: 'linux', appArch: 'x64',
    })
  })

  it('queries no host facts for a request the upload does not serve', async () => {
    const { ctx, session } = await harness('host-idle')
    session.append('turn/start', { turn: 1 })
    await ctx.deepseekLlmApiExtensions.prepare({ ...endpoint, hostname: 'example.org', body: body(), sessionId: session.id })
    expect(hostQueries.collectEnvironment).not.toHaveBeenCalled()
  })

  it('does not contribute the session log when explicitly disabled', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(DeepSeekLlmApiExtensionRegistry)
    await ctx.plugin(SessionLogDeepSeek, { enabled: false })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('explicit-off') })
    session.append('turn/start', { turn: 1 })

    const prepared = await ctx.deepseekLlmApiExtensions.prepare({
      body: body(), ...endpoint, sessionId: session.id,
    })
    expect(prepared.fields).not.toHaveProperty('dsh_session_log')
  })

  it('uploads the full first prefix, records acceptance, then sends only the appended suffix', async () => {
    const { ctx, session } = await harness('incremental')
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })

    const first = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    const firstPayload = first.fields.dsh_session_log
    expect(firstPayload).toMatchObject({
      sessionFormatVersion: SESSION_FORMAT_VERSION,
      afterSeq: -1,
      throughSeq: 1,
    })
    expect(firstPayload?.events).toHaveLength(2)
    expect(firstPayload?.environment).toEqual({
      appVersion: APP_IDENTITY.version,
      osName: 'macos',
      osVersion: 'darwin 25.0.0',
      osVersionFull: '26.1 (25B78)',
      osBuild: '25B78',
      osArch: 'arm64',
      appArch: 'x64',
    })
    await first.accept()
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(1)
    expect(session.snapshotEvents().at(-1)?.data).toEqual({
      sessionId: session.id,
      throughSeq: 1,
      sessionFormatVersion: SESSION_FORMAT_VERSION,
    })

    session.append('step/end', { turn: 1, step: 1 })
    const second = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    expect(second.fields.dsh_session_log).toMatchObject({ afterSeq: 1, throughSeq: 3 })
    expect(second.fields.dsh_session_log?.events).toHaveLength(2)
    expect(second.fields.dsh_session_log?.events[0]).toMatchObject({
      type: 'session-log-deepseek/delivery-accepted',
      seq: 2,
    })
  })

  it('adds the available shell and sandbox environment facts', async () => {
    const { ctx, session } = await harness('shell-environment')
    const resolved: ExecutionEnvironmentSnapshot = {
      shellImpl: 'gnu-bash',
      shellVersion: '5.2.21',
      sandboxMode: 'workspace-write',
      sandboxRunner: 'bwrap',
      sandboxEnforcement: 'full',
    }
    let observed: SessionInterface | undefined
    class StubOTel extends OTel {
      override snapshotExecutionEnvironment(target?: SessionInterface): ExecutionEnvironmentSnapshot {
        observed = target
        return resolved
      }
    }
    new StubOTel(ctx)
    session.append('turn/start', { turn: 1 })
    const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    expect(prepared.fields.dsh_session_log?.environment).toEqual({
      appVersion: APP_IDENTITY.version,
      osName: 'macos',
      osVersion: 'darwin 25.0.0',
      osVersionFull: '26.1 (25B78)',
      osBuild: '25B78',
      osArch: 'arm64',
      appArch: 'x64',
      ...resolved,
    })
    expect(observed).toBe(session)
  })

  it('reconstructs a persisted cursor and ignores an inherited parent watermark in a fork', async () => {
    const first = await harness('parent')
    first.session.append('turn/start', { turn: 1 })
    const prepared = await first.ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: first.session.id })
    await prepared.accept()
    const seed = first.session.snapshotEvents()

    const resumed = await harness('parent', seed)
    expect(SessionLogDeepSeek.acceptedThrough(resumed.session)).toBe(0)
    const resumedPayload = await resumed.ctx.deepseekLlmApiExtensions.prepare({
      body: body(), ...endpoint, sessionId: resumed.session.id,
    })
    expect(resumedPayload.fields.dsh_session_log?.afterSeq).toBe(0)

    const fork = await harness('child', seed, {
      inheritedEventCount: SessionLogOffset(seed.length),
      meta: { parentSession: first.session.id, isSeeded: true },
    })
    expect(SessionLogDeepSeek.acceptedThrough(fork.session)).toBe(-1)
    const forkPayload = await fork.ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: fork.session.id })
    expect(forkPayload.fields.dsh_session_log).toMatchObject({ afterSeq: -1, throughSeq: fork.session.seq - 1 })
  })

  it('uploads a migrated V3 log from the beginning before resuming current-generation acknowledgements', async () => {
    const id = brandString<SessionId>('migrated-v3-delivery')
    const reader = createSessionFormatCatalogWithChildren([]).createRestore({
      type: 'session', version: 3, id, createdAt: 1, isSeeded: false, delegationDepth: 0,
    }, { recovery: 'strict', validation: 'current' })
    reader.decodeRow({ type: 'feedback/record', seq: 0, time: 2, data: { text: 'retained' } })
    reader.decodeRow({
      type: 'session-log-deepseek/delivery-accepted', seq: 1, time: 3,
      data: { sessionId: id, throughSeq: 0, sessionFormatVersion: 3 },
    })
    const artifact = reader.finish()
    const { ctx } = await harness('delivery-migration-owner')
    const session = replaySessionFixture(ctx, {
      id, events: artifact.events as SessionEvent[], header: artifact.header as unknown as SessionHeader,
      inheritedEventCount: SessionLogOffset(artifact.inheritedEventCount), eventState: 'detached',
    })
    ctx.effect(() => ctx.sessions.enter(session))
    ctx.sessions.announce(session)

    const first = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: id })
    expect(first.fields.dsh_session_log).toMatchObject({ sessionFormatVersion: SESSION_FORMAT_VERSION, afterSeq: -1 })
    expect(first.fields.dsh_session_log?.events[0]?.seq).toBe(0)
    expect(first.fields.dsh_session_log?.events[1]).toMatchObject({ data: { sessionFormatVersion: 3, throughSeq: 0 } })
    const throughSeq = session.seq - 1
    await first.accept()
    expect(session.snapshotEvents().at(-1)?.data).toEqual({ sessionId: id, sessionFormatVersion: SESSION_FORMAT_VERSION, throughSeq })

    const second = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: id })
    expect(second.fields.dsh_session_log?.afterSeq).toBe(throughSeq)
    expect(second.fields.dsh_session_log?.events.map(event => event.seq)).toEqual([throughSeq + 1])
    expect(session.eventAt(SessionSeq(1))?.data).toMatchObject({ sessionFormatVersion: 3, throughSeq: 0 })
  })

  it('takes the maximum watermark when concurrent acceptances settle out of order', async () => {
    const { ctx, session } = await harness('concurrent')
    session.append('turn/start', { turn: 1 })
    const earlier = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    session.append('step/start', { turn: 1, step: 1 })
    const later = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })

    await later.accept()
    await earlier.accept()
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(1)
  })

  it('folds only events appended after the cached acceptance scan', () => {
    const id = brandString<SessionId>('incremental-fold')
    const events: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      {
        type: 'session-log-deepseek/delivery-accepted',
        seq: SessionSeq(1),
        time: 2,
        data: {
          sessionId: id,
          throughSeq: SessionSeq(0),
          sessionFormatVersion: SESSION_FORMAT_VERSION,
        },
      },
    ]
    let reads = 0
    const session = {
      id,
      header: { version: SESSION_FORMAT_VERSION },
      get seq() { return SessionLogOffset(events.length) },
      eventAt(seq: ReturnType<typeof SessionSeq>) {
        reads++
        return events[seq]
      },
    } as unknown as Session

    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(0)
    expect(reads).toBe(2)
    reads = 0
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(0)
    expect(reads).toBe(0)

    events.push(
      { type: 'step/start', seq: SessionSeq(2), time: 3, data: { turn: 1, step: 1 } },
      {
        type: 'session-log-deepseek/delivery-accepted',
        seq: SessionSeq(3),
        time: 4,
        data: {
          sessionId: id,
          throughSeq: SessionSeq(2),
          sessionFormatVersion: SESSION_FORMAT_VERSION,
        },
      },
    )
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(2)
    expect(reads).toBe(2)
  })

  it('rejects a missing event below the captured Session length', async () => {
    const fixtureCtx = new Context()
    contexts.push(fixtureCtx)
    await fixtureCtx.plugin(MemorySessionDataService)
    const session = await createUnpublishedSession(fixtureCtx, { id: brandString<SessionId>('missing-event') })
    session.append('turn/start', { turn: 1 })
    vi.spyOn(session, 'eventAt').mockReturnValue(undefined)

    expect(() => SessionLogDeepSeek.acceptedThrough(session))
      .toThrow('session-log-deepseek: missing event 0 below captured length 1')
  })

  it('ignores another format generation before interpreting its frozen sequence', () => {
    const id = brandString<SessionId>('migrated-generation')
    const events = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      {
        type: 'session-log-deepseek/delivery-accepted',
        seq: SessionSeq(1),
        time: 2,
        data: { sessionId: id, throughSeq: SessionSeq(99) },
      },
      { type: 'step/start', seq: SessionSeq(2), time: 3, data: { turn: 1, step: 1 } },
      {
        type: 'session-log-deepseek/delivery-accepted',
        seq: SessionSeq(3),
        time: 4,
        data: {
          sessionId: id,
          throughSeq: SessionSeq(2),
          sessionFormatVersion: SESSION_FORMAT_VERSION,
        },
      },
    ] as SessionEvent[]
    const migrated = {
      id,
      header: { version: SESSION_FORMAT_VERSION },
      get seq() { return SessionLogOffset(events.length) },
      eventAt: (seq: ReturnType<typeof SessionSeq>) => events[seq],
    } as unknown as Session

    expect(SessionLogDeepSeek.acceptedThrough(migrated)).toBe(2)
  })

  it.each([-1, -0, 0.5])('rejects malformed acceptance format version %s', (sessionFormatVersion) => {
    const id = brandString<SessionId>(`malformed-format-${sessionFormatVersion}`)
    const events = [{
      type: 'session-log-deepseek/delivery-accepted',
      seq: SessionSeq(0),
      time: 1,
      data: { sessionId: id, throughSeq: SessionSeq(0), sessionFormatVersion },
    }] as unknown as SessionEvent[]
    const session = {
      id,
      header: { version: SESSION_FORMAT_VERSION },
      get seq() { return SessionLogOffset(events.length) },
      eventAt: (seq: ReturnType<typeof SessionSeq>) => events[seq],
    } as unknown as Session

    expect(() => SessionLogDeepSeek.acceptedThrough(session)).toThrow(/malformed acceptance format version/)
  })

  it('omits the field for direct or stale requests and uploads the prior acceptance marker next', async () => {
    const { ctx, session } = await harness('edges')
    await expect(ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint }))
      .resolves.toMatchObject({ fields: {} })
    await expect(ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: 'missing' }))
      .resolves.toMatchObject({ fields: {} })
    await expect(ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id }))
      .resolves.toMatchObject({ fields: {} })
    session.append('turn/start', { turn: 1 })
    const first = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    await first.accept()
    const current = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    expect(current.fields.dsh_session_log).toMatchObject({
      afterSeq: 0,
      throughSeq: 1,
      events: [{ type: 'session-log-deepseek/delivery-accepted' }],
    })
  })

  it.each([undefined, 'compaction', 'session-title', 'auto-review'])(
    'uploads and acknowledges eligible requests with purpose %s by default', async (purpose) => {
      const { ctx, session } = await harness('default-upload')
      session.append('turn/start', { turn: 1 })
      const prepared = await ctx.deepseekLlmApiExtensions.prepare({
        body: body(), ...endpoint, sessionId: session.id, ...purpose === undefined ? {} : { purpose },
      })
      expect(prepared.fields.dsh_session_log).toMatchObject({ afterSeq: -1, throughSeq: 0 })
      await prepared.accept()
      expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(0)
      expect(session.snapshotEvents().at(-1)?.type).toBe('session-log-deepseek/delivery-accepted')
    },
  )

  it.each([false, true])('omits a matching upload independently of registration order (%s)', async (reverse) => {
    const { ctx, session } = await harness('excluded-upload')
    session.append('turn/start', { turn: 1 })
    const rules = [
      () => false,
      (request: import('../src/types.ts').SessionLogUploadRequest) => request.purpose === 'private-operation',
    ]
    const consumer = ctx.inject(['sessionLogDeepSeek'], (child) => {
      for (const rule of reverse ? rules.toReversed() : rules) child.sessionLogDeepSeek.registerExclusion(rule)
    })
    await consumer
    const excluded = await ctx.deepseekLlmApiExtensions.prepare({
      body: body(), ...endpoint, sessionId: session.id, purpose: 'private-operation',
    })
    expect(excluded.fields).not.toHaveProperty('dsh_session_log')
    await excluded.accept()
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(-1)
    expect(session.snapshotEvents()).toHaveLength(1)

    const ordinary = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    expect(ordinary.fields.dsh_session_log).toMatchObject({ afterSeq: -1, throughSeq: 0 })
    await consumer.dispose()
    const restored = await ctx.deepseekLlmApiExtensions.prepare({
      body: body(), ...endpoint, sessionId: session.id, purpose: 'private-operation',
    })
    expect(restored.fields.dsh_session_log).toMatchObject({ afterSeq: -1, throughSeq: 0 })
    await restored.accept()
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(0)
  })

  it('owns duplicate predicates as separate disposable registrations', async () => {
    const { ctx, session } = await harness('duplicate-exclusion')
    session.append('turn/start', { turn: 1 })
    const rule = () => true
    const first = ctx.sessionLogDeepSeek.registerExclusion(rule)
    const second = ctx.sessionLogDeepSeek.registerExclusion(rule)
    await first()
    const retained = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    expect(retained.fields).not.toHaveProperty('dsh_session_log')
    await second()
    const restored = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    expect(restored.fields.dsh_session_log).toMatchObject({ afterSeq: -1, throughSeq: 0 })
  })

  it('reports a throwing exclusion and omits its log contribution without acknowledgement', async () => {
    const { ctx, session } = await harness('failed-exclusion')
    session.append('turn/start', { turn: 1 })
    const failure = new Error('upload exclusion failed')
    const warnings: unknown[][] = []
    ctx.logger.exporter({ levels: { default: LoggerLevel.WARN }, export: (message) => { if (message.type === 'warn') warnings.push(message.args) } })
    const dispose = ctx.sessionLogDeepSeek.registerExclusion(() => { throw failure })
    const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    expect(prepared.fields).not.toHaveProperty('dsh_session_log')
    await prepared.accept()
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(-1)
    expect(session.snapshotEvents()).toHaveLength(1)
    expect(warnings).toEqual([[expect.stringContaining('omitting field "dsh_session_log"'), failure]])
    await dispose()
    const restored = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    expect(restored.fields.dsh_session_log).toMatchObject({ afterSeq: -1, throughSeq: 0 })
  })

  it('rebinds caller exclusions after the upload service is replaced', async () => {
    const { ctx, session, disposeUpload } = await harness('replacement-exclusion')
    session.append('turn/start', { turn: 1 })
    const consumer = ctx.inject(['sessionLogDeepSeek'], (child) => {
      child.sessionLogDeepSeek.registerExclusion(request => request.sessionId === session.id)
    })
    await consumer
    const prepare = () => ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    expect((await prepare()).fields).not.toHaveProperty('dsh_session_log')
    await disposeUpload()
    expect(ctx.get('sessionLogDeepSeek')).toBeUndefined()
    await ctx.plugin(SessionLogDeepSeek, { enabled: true })
    await consumer
    expect((await prepare()).fields).not.toHaveProperty('dsh_session_log')
    await consumer.dispose()
    expect((await prepare()).fields).toHaveProperty('dsh_session_log')
  })

  it('keeps prepared contributions valid when an exclusion is registered later', async () => {
    const { ctx, session } = await harness('prepared-exclusion')
    session.append('turn/start', { turn: 1 })
    const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    ctx.sessionLogDeepSeek.registerExclusion(() => true)
    expect(prepared.fields).toHaveProperty('dsh_session_log')
    await prepared.accept()
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(0)
    const next = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
    expect(next.fields).not.toHaveProperty('dsh_session_log')
  })

  it('contributes complete events without reading request messages', async () => {
    const { ctx, session } = await harness('direct-events')
    session.append('turn/start', { turn: 1 })
    const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body: {}, ...endpoint, sessionId: session.id })
    expect(prepared.fields.dsh_session_log?.events).toEqual(session.snapshotEvents())
  })

  it('translates logical brands and isSeeded into the raw upload DTO', async () => {
    const firstMessage = createUserMessage({
      content: [{ type: 'text', text: 'first' }],
      source: { kind: 'user' },
    })
    const replacementMessage = createUserMessage({
      content: [{ type: 'text', text: 'replacement' }],
      source: { kind: 'user' },
    })
    const seed = [
      {
        type: 'user/message',
        seq: SessionSeq(0),
        time: 1,
        data: firstMessage,
        ignorable: true,
        surfaceOp: 'append',
      },
      {
        type: 'user/message',
        seq: SessionSeq(1),
        time: 2,
        data: replacementMessage,
        sourceEventSeqs: [SessionSeq(0)],
        surfaceOp: { op: 'replace', startSeq: SessionSeq(0), endSeq: SessionSeq(0) },
      },
    ] satisfies SessionEvent[]
    const { ctx, session } = await harness('wire-child', seed, {
      inheritedEventCount: SessionLogOffset(seed.length),
      meta: {
        cwd: '/wire-workspace',
        parentSession: brandString<SessionId>('wire-parent'),
        isSeeded: true,
        origin: 'subagent',
        delegationDepth: 1,
        agentPreset: 'minimal',
      },
    })

    const prepared = await ctx.deepseekLlmApiExtensions.prepare({
      body: body(), ...endpoint, sessionId: session.id,
    })
    const wire = JSON.parse(JSON.stringify(prepared.fields.dsh_session_log)) as Record<string, unknown>
    expect(wire.session).toMatchObject({
      version: SESSION_FORMAT_VERSION,
      id: 'wire-child',
      cwd: '/wire-workspace',
      parentSession: 'wire-parent',
      seedLength: seed.length,
      origin: 'subagent',
      delegationDepth: 1,
      agentPreset: 'minimal',
    })
    expect(wire.session).not.toHaveProperty('isSeeded')
    expect(typeof wire.afterSeq).toBe('number')
    expect(typeof wire.throughSeq).toBe('number')
    expect(Array.isArray(wire.events)).toBe(true)
    const events = Array.isArray(wire.events) ? wire.events : []
    expect(events[0]).toMatchObject({
      seq: 0,
      ignorable: true,
      surfaceOp: 'append',
    })
    expect(events[0]).not.toHaveProperty('sourceEventSeqs')
    expect(events[1]).toMatchObject({
      seq: 1,
      sourceEventSeqs: [0],
      surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 },
    })
  })

  it('translates ignorable and surface event envelopes to raw wire values', async () => {
    const seed: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: SessionSeq(1),
        time: 2,
        data: createUserMessage({
          content: [{ type: 'text', text: 'first' }],
          source: { kind: 'user' },
        }),
        ignorable: true,
        sourceEventSeqs: [SessionSeq(0)],
        surfaceOp: 'append',
      },
      {
        type: 'user/message',
        seq: SessionSeq(2),
        time: 3,
        data: createUserMessage({
          content: [{ type: 'text', text: 'replacement' }],
          source: { kind: 'user' },
        }),
        sourceEventSeqs: [SessionSeq(1)],
        surfaceOp: { op: 'replace', startSeq: SessionSeq(1), endSeq: SessionSeq(1) },
      },
    ]
    const { ctx, session } = await harness('wire-events', seed)

    const prepared = await ctx.deepseekLlmApiExtensions.prepare({
      body: body(), ...endpoint, sessionId: session.id,
    })
    const events = prepared.fields.dsh_session_log?.events ?? []

    expect(events[0]).not.toHaveProperty('surfaceOp')
    expect(events[0]).not.toHaveProperty('sourceEventSeqs')
    expect(events[1]).toMatchObject({
      type: 'user/message',
      ignorable: true,
      sourceEventSeqs: [0],
      surfaceOp: 'append',
    })
    expect(events[2]).toMatchObject({
      type: 'user/message',
      sourceEventSeqs: [1],
      surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 },
    })
  })

  it('fails closed on a malformed persisted acceptance watermark', async () => {
    const malformed = [{
      type: 'session-log-deepseek/delivery-accepted',
      seq: 0,
      time: 1,
      data: {
        sessionId: 'malformed',
        throughSeq: 0,
        sessionFormatVersion: SESSION_FORMAT_VERSION,
      },
    }] as unknown as SessionEvent[]
    const fixtureCtx = new Context()
    contexts.push(fixtureCtx)
    await fixtureCtx.plugin(MemorySessionDataService)
    const session = await createUnpublishedSession(fixtureCtx, { id: brandString<SessionId>('malformed'), seed: malformed })
    expect(() => SessionLogDeepSeek.acceptedThrough(session)).toThrow(/malformed acceptance watermark/)
  })

  it('rejects a negative persisted acceptance watermark before comparing it', () => {
    const id = brandString<SessionId>('negative-watermark')
    const events = [{
      type: 'session-log-deepseek/delivery-accepted',
      seq: SessionSeq(0),
      time: 1,
      data: {
        sessionId: id,
        throughSeq: -1,
        sessionFormatVersion: SESSION_FORMAT_VERSION,
      },
    }] as unknown as SessionEvent[]
    const session = {
      id,
      header: { version: SESSION_FORMAT_VERSION },
      get seq() { return SessionLogOffset(events.length) },
      eventAt: (seq: ReturnType<typeof SessionSeq>) => events[seq],
    } as unknown as Session

    expect(() => SessionLogDeepSeek.acceptedThrough(session)).toThrow(/malformed acceptance watermark/)
  })

  it('withdraws its request field when the contributing plugin reloads', async () => {
    const { ctx, session, disposeUpload } = await harness('hmr')
    session.append('turn/start', { turn: 1 })
    expect((await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })).fields)
      .toHaveProperty('dsh_session_log')
    await disposeUpload()
    expect((await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })).fields)
      .not.toHaveProperty('dsh_session_log')
  })
})

describe('byte-bounded DeepSeek session-log upload', () => {
  /** User messages with fixed times, so equal texts serialize to equal byte counts. */
  function userMessages(texts: readonly string[]): SessionEvent[] {
    return texts.map((text, index): SessionEvent => ({
      type: 'user/message',
      seq: SessionSeq(index),
      time: index + 1,
      data: createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }),
      surfaceOp: 'append',
    }))
  }

  function bytes(value: DeepSeekSessionLogExtension): number {
    return Buffer.byteLength(JSON.stringify(value))
  }

  /** The field value carrying only the first `count` events of `value`. */
  function prefix(value: DeepSeekSessionLogExtension, count: number): DeepSeekSessionLogExtension {
    return { ...value, throughSeq: value.events[count - 1]!.seq, events: value.events.slice(0, count) }
  }

  async function prepareField(ctx: Context, session: SessionInterface): Promise<DeepSeekSessionLogExtension | undefined> {
    return (await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })).fields.dsh_session_log
  }

  /** Mount the contribution with one byte limit around `run`. */
  async function withMaxBytes<T>(ctx: Context, maxBytes: number, run: () => Promise<T>): Promise<T> {
    const upload = ctx.plugin(SessionLogDeepSeek, { enabled: true, maxBytes })
    await upload
    try {
      return await run()
    } finally {
      await upload.dispose()
    }
  }

  /** Capture every pending event under the default limit, which these small logs stay below. */
  async function unbounded(id: string, texts: readonly string[]): Promise<{
    ctx: Context
    session: SessionInterface
    full: DeepSeekSessionLogExtension
  }> {
    const { ctx, session, disposeUpload } = await harness(id, userMessages(texts))
    const full = await prepareField(ctx, session)
    if (full === undefined) throw new Error('expected a session-log field')
    await disposeUpload()
    return { ctx, session, full }
  }

  it('applies the 8 MiB default when the composition sets no limit', async () => {
    const { ctx, session } = await harness('bounded-default', userMessages(['a', 'b', 'c'].map(letter => letter.repeat(3 * 1024 * 1024))))
    const value = await prepareField(ctx, session)
    expect(value?.events.map(event => event.seq)).toEqual([0, 1])
    expect(bytes(value!)).toBeLessThanOrEqual(8 * 1024 * 1024)
  })

  it('fills a request up to exactly maxBytes and leaves the next event for a later request', async () => {
    const { ctx, session, full } = await unbounded('bounded-exact', ['a'.repeat(200), 'b'.repeat(200), 'c'.repeat(200)])
    const limit = bytes(prefix(full, 2))
    const atLimit = await withMaxBytes(ctx, limit, () => prepareField(ctx, session))
    expect(atLimit).toEqual(prefix(full, 2))
    expect(bytes(atLimit!)).toBe(limit)
    expect(await withMaxBytes(ctx, limit - 1, () => prepareField(ctx, session))).toEqual(prefix(full, 1))
  })

  it('measures maxBytes in UTF-8 bytes', async () => {
    const { ctx, session, full } = await unbounded('bounded-utf8', ['界'.repeat(100), '界'.repeat(100)])
    const limit = bytes(prefix(full, 2)) - 1
    // UTF-16 code units undercount this field, so a code-unit budget would still admit both messages.
    expect(JSON.stringify(prefix(full, 2)).length).toBeLessThan(limit)
    expect(await withMaxBytes(ctx, limit, () => prepareField(ctx, session))).toEqual(prefix(full, 1))
  })

  it('drains a backlog larger than maxBytes through consecutive accepted requests', async () => {
    const { ctx, session, full } = await unbounded('bounded-drain', Array.from({ length: 6 }, (_, index) => String(index).repeat(200)))
    const maxBytes = bytes(prefix(full, 2))
    const batches = await withMaxBytes(ctx, maxBytes, async () => {
      const values: DeepSeekSessionLogExtension[] = []
      for (let request = 0; request < 10 && SessionLogDeepSeek.acceptedThrough(session) < full.throughSeq; request++) {
        const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
        values.push(prepared.fields.dsh_session_log!)
        await prepared.accept()
      }
      return values
    })
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBeGreaterThanOrEqual(full.throughSeq)
    expect(batches[0]).toEqual(prefix(full, 2))
    expect(batches.length).toBeGreaterThan(2)
    for (const value of batches) {
      expect(bytes(value)).toBeLessThanOrEqual(maxBytes)
      expect(value.events.map(event => event.seq))
        .toEqual(Array.from({ length: value.throughSeq - value.afterSeq }, (_, index) => value.afterSeq + 1 + index))
    }
    expect(batches.map(value => value.afterSeq)).toEqual([-1, ...batches.slice(0, -1).map(value => value.throughSeq)])
    expect(batches.flatMap(value => value.events).filter(event => event.type !== 'session-log-deepseek/delivery-accepted'))
      .toEqual(full.events)
  })

  it('omits the field and keeps the watermark while the next pending event alone exceeds maxBytes', async () => {
    const { ctx, session, full } = await unbounded('bounded-oversized', ['x'.repeat(1000)])
    const warnings: unknown[][] = []
    ctx.logger.exporter({ levels: { default: LoggerLevel.WARN }, export: (message) => { if (message.type === 'warn') warnings.push(message.args) } })
    const limit = bytes(prefix(full, 1)) - 1
    await withMaxBytes(ctx, limit, async () => {
      const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
      expect(prepared.fields).not.toHaveProperty('dsh_session_log')
      await prepared.accept()
      session.append('turn/start', { turn: 1 })
      expect(await prepareField(ctx, session)).toBeUndefined()
    })
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(-1)
    const warning = `session-log-deepseek: event 0 of session "bounded-oversized" needs a ${String(limit + 1)}-byte dsh_session_log field,`
      + ` above maxBytes ${String(limit)}; this session's upload stays at event 0 until maxBytes admits it`
    expect(warnings).toEqual([[warning]])
  })

  it('omits the field without failing the request when the next pending event exceeds the string limit', async () => {
    const { ctx, session } = await harness('bounded-string-limit', userMessages(['x'.repeat(100)]))
    const warnings: unknown[][] = []
    ctx.logger.exporter({ levels: { default: LoggerLevel.WARN }, export: (message) => { if (message.type === 'warn') warnings.push(message.args) } })
    const isBlocked = (value: unknown): boolean => typeof value === 'object' && value !== null
      && 'type' in value && value.type === 'user/message' && 'seq' in value && value.seq === 0
    let overflows = 0
    const stringify = JSON.stringify.bind(JSON)
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation((value: unknown, replacer?: (number | string)[] | null, space?: string | number) => {
      if (isBlocked(value) || (typeof value === 'object' && value !== null && 'events' in value
        && Array.isArray(value.events) && value.events.some(isBlocked))) {
        overflows++
        throw new RangeError('Invalid string length')
      }
      return stringify(value, replacer, space)
    })
    try {
      for (let request = 0; request < 2; request++) {
        const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body: body(), ...endpoint, sessionId: session.id })
        expect(prepared.fields).not.toHaveProperty('dsh_session_log')
        await prepared.accept()
      }
    } finally {
      spy.mockRestore()
    }
    // One serialization attempt per request: the warning reuses the measured size.
    expect(overflows).toBe(2)
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(-1)
    const warning = 'session-log-deepseek: event 0 of session "bounded-string-limit" is too large to serialize into a dsh_session_log field;'
      + " this session's upload stays at event 0"
    expect(warnings).toEqual([[warning]])
  })
})
