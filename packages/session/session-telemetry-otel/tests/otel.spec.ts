import OTel from '@deepseek-ai/dsh-otel'
/**
 * OTel backend unit tier: wire assertions against a scripted `node:http`
 * mock collector through the SDK's REAL pipeline (BatchLogRecordProcessor →
 * OTLP/HTTP JSON), config fail-loud cases, and the real-Loader-path guard
 * for the default-exported Service class.
 */

import { afterAll, afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { getOrCreateAnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { recordFeedback } from '@deepseek-ai/dsh-command-feedback'
import { createAssistantMessage, type ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, type SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import { cpuFields, osName } from '../src/environment.ts'
import MessageFeedbackService from '@deepseek-ai/dsh-message-feedback'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import OpenTelemetrySessionBackend, { Config, DEFAULT_TELEMETRY_MODE, SessionTelemetryMode } from '../src/index.ts'
import { DEFAULT_RECORD_FORMAT } from '../src/record-format.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

interface Capture {
  headers: import('node:http').IncomingHttpHeaders
  body: OtlpLogsRequest
}

/** Just the slice of ExportLogsServiceRequest JSON these assertions touch. */
interface OtlpLogsRequest {
  resourceLogs: {
    resource: { attributes: { key: string; value: { stringValue?: string } }[] }
    scopeLogs: {
      scope: { name: string }
      logRecords: {
        timeUnixNano: string
        severityNumber: number
        severityText: string
        attributes?: { key: string; value: Record<string, unknown> }[]
        body?: unknown
      }[]
    }[]
  }[]
}

const servers: Server[] = []

// The backend resolves the harness home's anonymous user id at construction;
// pin DSH_HOME to a temp dir so the suite never touches the ambient ~/.dsh.
let tempHome: string
let previousDshHome: string | undefined
beforeAll(() => {
  tempHome = mkdtempSync(join(tmpdir(), 'dsh-otel-home-'))
  previousDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = tempHome
})
afterAll(() => {
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
  rmSync(tempHome, { recursive: true, force: true })
})

afterEach(async () => {
  for (const server of servers.splice(0)) {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
})

async function mockCollector(
  beforeRespond?: (requestIndex: number) => Promise<void> | void,
): Promise<{ url: string; captures: Capture[] }> {
  const captures: Capture[] = []
  let requestIndex = 0
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', chunk => chunks.push(chunk as Buffer))
    request.on('end', () => {
      const index = requestIndex++
      void (async () => {
        await beforeRespond?.(index)
        const raw = Buffer.concat(chunks)
        const body = request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw
        captures.push({
          headers: request.headers,
          body: JSON.parse(body.toString()) as OtlpLogsRequest,
        })
        response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
      })()
    })
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return { url: `http://127.0.0.1:${address.port}/v1/logs`, captures }
}

async function boot(url: string, overrides: Partial<Config> = {}) {
  const ctx = new Context()
  ctx.plugin(OTel)
  await ctx.plugin(SessionStore)
  const fiber = await ctx.plugin(OpenTelemetrySessionBackend, {
    mode: SessionTelemetryMode.FEEDBACK_ONLY,
    exporter: { url, headers: { authorization: 'Bearer test-token' } },
    ...overrides,
  })
  return { ctx, fiber }
}

function allRecords(captures: Capture[]) {
  return captures.flatMap(c => c.body.resourceLogs.flatMap(r => r.scopeLogs.flatMap(s =>
    s.logRecords.map(record => ({ scope: s.scope.name, record })))))
}

function eventTypes(captures: Capture[]): string[] {
  return allRecords(captures).flatMap(({ record }) =>
    record.attributes?.flatMap(attribute =>
      attribute.key === 'event.type' && typeof attribute.value['stringValue'] === 'string'
        ? [attribute.value['stringValue']]
        : []) ?? [])
}

describe('OpenTelemetrySessionBackend wire', () => {
  it('ships only the submitted prefix through the real SDK pipeline', async () => {
    const { url, captures } = await mockCollector()
    const { ctx, fiber } = await boot(url)
    const session = ctx.sessions.create(brandString<SessionId>('wire'), { meta: { cwd: '/tmp/w' } })
    session.append('request/header', { header: { config: { provider: 'mock', model: 'mock' } }, reason: 'initial' })
    session.append('turn/start', { turn: 1 })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'first complete chunksecond complete chunk' }],
        source: { provider: 'mock', model: 'mock' },
      }),
      stream: [
        {
          type: 'text-chunks',
          time0: 1_000,
          index: 0,
          dt: [7],
          texts: ['first complete chunk', 'second complete chunk'],
        },
        { type: 'chunk', time: 1_007, chunk: { type: 'finish', reason: { kind: 'stop' } } },
      ],
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'boom', code: 'UNKNOWN' } } })
    ctx.sessionTelemetry.emit({
      channel: 'ledger',
      time: Date.now(),
      severity: 'info',
      attributes: { 'session.id': 'wire', 'event.type': 'manual', 'event.seq': 99 },
      body: { direct: true },
    })
    recordFeedback(session, { text: 'explicit report' })
    await fiber.dispose()

    expect(captures.length).toBeGreaterThan(0)
    const first = captures[0]!
    const authorization: string | undefined = first.headers.authorization
    expect(authorization).toBe('Bearer test-token')

    const resource = first.body.resourceLogs[0]!.resource.attributes
    expect(resource).toContainEqual({ key: 'service.name', value: { stringValue: 'deepseek-harness' } })
    expect(resource).toContainEqual({ key: 'user.id', value: { stringValue: getOrCreateAnonymousUserId() } })

    const records = allRecords(captures)
    const ledger = records.filter(r => r.scope === '@deepseek-ai/dsh-session-telemetry-otel')
    const ops = records.filter(r => r.scope === '@deepseek-ai/dsh-session-telemetry-otel/ops')

    const start = ledger.find(r => r.record.attributes?.some(a => a.key === 'event.type' && a.value.stringValue === 'turn/start'))
    expect(start).toBeDefined()
    expect(start?.record.severityNumber).toBe(9)
    expect(BigInt(start!.record.timeUnixNano)).toBe(BigInt(session.snapshotEvents().find(event => event.type === 'turn/start')!.time) * 1_000_000n)
    expect(start?.record.attributes).toContainEqual({
      key: 'session.format_version',
      value: { intValue: SESSION_FORMAT_VERSION },
    })
    expect(start?.record.attributes).toContainEqual({ key: 'session.cwd', value: { stringValue: '/tmp/w' } })

    const end = ledger.find(r => r.record.attributes?.some(a => a.key === 'event.type' && a.value.stringValue === 'turn/end'))
    expect(end?.record.severityNumber).toBe(17)
    expect(end?.record.severityText).toBe('ERROR')
    const assistant = ledger.find(r =>
      r.record.attributes?.some(a => a.key === 'event.type' && a.value.stringValue === 'assistant/message'))
    const content = assistant?.record.attributes?.find(a => a.key === 'content')?.value.stringValue
    expect(typeof content).toBe('string')
    expect(JSON.parse(content as string)).toEqual(session.snapshotEvents().find(event => event.type === 'assistant/message'))
    for (const { record } of ledger) {
      expect(record).toMatchObject({ eventName: 'session-log', body: { stringValue: 'session-log' } })
      expect(record.attributes).toContainEqual({ key: 'sessionId', value: { stringValue: session.id } })
    }
    expect(eventTypes(captures)).not.toContain('manual')
    expect(eventTypes(captures)).toEqual(session.snapshotEvents().map(event => event.type))
    expect(ops).toHaveLength(0)
  })

  it('drains records enqueued after a timer export began: dispose during an in-flight batch', async () => {
    // Hold the first authorized batch while a second submission queues its suffix.
    const gate = Promise.withResolvers<boolean>()
    const arrived = Promise.withResolvers<boolean>()
    const { url, captures } = await mockCollector(async (index) => {
      if (index === 0) {
        arrived.resolve(true)
        await gate.promise
      }
    })
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    const fiber = await ctx.plugin(OpenTelemetrySessionBackend, {
      mode: SessionTelemetryMode.FEEDBACK_ONLY,
      exporter: { url },
      processor: { scheduledDelayMillis: 10 },
    })
    const session = ctx.sessions.create(brandString<SessionId>('drain'), { meta: {} })
    session.append('request/header', { header: { config: { provider: 'mock', model: 'mock' } }, reason: 'initial' })
    session.append('turn/start', { turn: 1 })
    recordFeedback(session, { text: 'first report' })
    await arrived.promise

    recordFeedback(session, { text: 'second report' })
    session.append('turn/start', { turn: 2 })
    const shutdown = vi.spyOn(ctx.sessionTelemetry, 'shutdown')
    const disposal = fiber.dispose()
    await expect.poll(() => shutdown.mock.calls.length).toBe(1)
    gate.resolve(true)
    await disposal

    expect(eventTypes(captures)).toEqual(['request/header', 'turn/start', 'feedback/record', 'feedback/record'])
    expect(JSON.stringify(captures)).toContain('second report')
    expect(allRecords(captures).some(r => r.scope.endsWith('/ops'))).toBe(false)
  })

  it('stops queued sends at the shutdown deadline while observing the active transport', async () => {
    const gate = Promise.withResolvers<boolean>()
    const arrived = Promise.withResolvers<boolean>()
    const { url, captures } = await mockCollector(async (index) => {
      if (index === 0) {
        arrived.resolve(true)
        await gate.promise
      }
    })
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    const fiber = await ctx.plugin(OpenTelemetrySessionBackend, {
      mode: SessionTelemetryMode.FEEDBACK_ONLY,
      exporter: { url, timeoutMillis: 60_000 },
      processor: { scheduledDelayMillis: 10, exportTimeoutMillis: 60_000 },
      shutdownTimeoutMillis: 50,
    })
    const session = ctx.sessions.create(brandString<SessionId>('bounded-shutdown'), { meta: {} })
    session.append('request/header', { header: { config: { provider: 'mock', model: 'mock' } }, reason: 'initial' })
    session.append('turn/start', { turn: 1 })
    recordFeedback(session, { text: 'first report' })
    await arrived.promise

    recordFeedback(session, { text: 'second report' })
    const started = performance.now()
    await fiber.dispose()
    expect(performance.now() - started).toBeLessThan(1_000)
    expect(captures).toHaveLength(0)

    // The outer deadline cannot cancel the SDK transport. Let it finish so
    // the real provider promise remains clean after the test has proved the
    // Cordis disposer no longer waits for it.
    gate.resolve(true)
    await expect.poll(() => captures.length).toBe(1)
    expect(JSON.stringify(captures)).not.toContain('second report')
  })

  it('passes exporter options beyond url and headers through to the SDK exporter', async () => {
    const { url, captures } = await mockCollector()
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    // `compression` is a documented SDK exporter option; the advertised
    // verbatim passthrough must hand it (and every other field) to the
    // exporter rather than silently rebuilding url/headers only.
    const fiber = await ctx.plugin(OpenTelemetrySessionBackend, {
      mode: SessionTelemetryMode.FEEDBACK_ONLY,
      exporter: { url, compression: 'gzip' },
    } as Config)
    const session = ctx.sessions.create(brandString<SessionId>('gzip'), { meta: {} })
    session.append('request/header', { header: { config: { provider: 'mock', model: 'mock' } }, reason: 'initial' })
    session.append('turn/start', { turn: 1 })
    recordFeedback(session, { text: 'compressed report' })
    await fiber.dispose()

    expect(captures.length).toBeGreaterThan(0)
    expect(captures[0]!.headers['content-encoding']).toBe('gzip')
    const types = allRecords(captures).flatMap(({ record }) =>
      record.attributes?.flatMap(a => a.key === 'event.type' ? [a.value.stringValue] : []) ?? [])
    expect(types).toContain('turn/start')
  })

  it('maps warn severity from record policy and leaves the seam flush hint unimplemented', async () => {
    const { url, captures } = await mockCollector()
    const { ctx, fiber } = await boot(url)
    ctx.on('session-telemetry/record', (_record, next) => ({ ...next(), severity: 'warn' }))
    const session = ctx.sessions.create(brandString<SessionId>('warn'), { meta: {} })
    session.append('request/header', { header: { config: { provider: 'mock', model: 'mock' } }, reason: 'initial' })
    session.append('turn/start', { turn: 1 })
    // No flush(): the coordinator's optional-call forwarding no-ops, and the
    // batch processor owns export cadence end to end (see the backend note).
    expect('flush' in ctx.sessionTelemetry && ctx.sessionTelemetry.flush !== undefined).toBe(false)
    recordFeedback(session, { text: 'warning feedback' })
    await fiber.dispose()
    const start = allRecords(captures).find(r =>
      r.record.attributes?.some(a => a.key === 'event.type' && a.value.stringValue === 'turn/start'))
    expect(start?.record.severityNumber).toBe(13)
  })

  it('replays each session suffix only at the next feedback event', async () => {
    const { url, captures } = await mockCollector()
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    const fiber = await ctx.plugin(OpenTelemetrySessionBackend, {
      mode: SessionTelemetryMode.FEEDBACK_ONLY,
      exporter: { url },
    })
    ctx.on('session-telemetry/record', (_record, next) => {
      ctx.sessionTelemetry.emit({
        channel: 'ledger',
        time: Date.now(),
        severity: 'info',
        attributes: { 'session.id': 'feedback-only', 'event.type': 'direct-bypass', 'event.seq': 99 },
        body: { mustStayLocal: true },
      })
      return next()
    })
    const session = ctx.sessions.create(brandString<SessionId>('feedback-only'), { meta: {} })
    session.append('request/header', { header: { config: { provider: 'mock', model: 'mock' } }, reason: 'initial' })
    session.append('turn/start', { turn: 1 })
    recordFeedback(session, { text: 'first report' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    recordFeedback(session, { text: 'second report' })
    session.append('turn/start', { turn: 2 })
    await fiber.dispose()

    const types = allRecords(captures).flatMap(({ record }) =>
      record.attributes?.flatMap(attribute =>
        attribute.key === 'event.type' ? [attribute.value.stringValue] : []) ?? [])
    expect(types).toEqual(['request/header', 'turn/start', 'feedback/record', 'turn/end', 'feedback/record'])
    expect(JSON.stringify(captures)).toContain('first report')
    expect(JSON.stringify(captures)).toContain('second report')
    expect(allRecords(captures).some(({ scope }) => scope.endsWith('/ops'))).toBe(false)
  })

  it('ignores direct emits and non-canonical feedback in feedback-only mode', async () => {
    const { url, captures } = await mockCollector()
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const fiber = await ctx.plugin(OpenTelemetrySessionBackend, {
      mode: SessionTelemetryMode.FEEDBACK_ONLY,
      exporter: { url },
    })
    const session = ctx.sessions.create(brandString<SessionId>('no-feedback'), { meta: {} })
    session.append('request/header', { header: { config: { provider: 'mock', model: 'mock' } }, reason: 'initial' })
    session.append('turn/start', { turn: 1 })
    ctx.sessionTelemetry.emit({
      channel: 'ledger',
      time: Date.now(),
      severity: 'info',
      attributes: { 'session.id': 'no-feedback', 'event.type': 'direct', 'event.seq': 99 },
      body: { mustStayLocal: true },
    })
    const envelope = { seq: SessionSeq(session.seq), time: Date.now() }
    ctx.emit('session/event', session, { ...envelope, type: 'feedback/record', data: { text: 'not committed' } })
    await fiber.dispose()

    expect(warn).toHaveBeenCalledWith(
      'session telemetry ignored an event absent from the canonical session log',
    )
    expect(captures).toEqual([])
  })

  it('constructs no disabled transport even when exporter options are present', async () => {
    const { url, captures } = await mockCollector()
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const fiber = await ctx.plugin(OpenTelemetrySessionBackend, {
      mode: SessionTelemetryMode.DISABLED,
      exporter: { url },
      processor: { maxExportBatchSize: 0 },
    })
    const session = ctx.sessions.create(brandString<SessionId>('disabled'), { meta: {} })
    session.append('request/header', { header: { config: { provider: 'mock', model: 'mock' } }, reason: 'initial' })
    session.append('turn/start', { turn: 1 })
    recordFeedback(session, { text: 'local report' })

    expect(warn).toHaveBeenCalledWith(
      'OpenTelemetry session upload is DISABLED; this feedback is not uploaded through OpenTelemetry',
    )
    ctx.sessionTelemetry.emit({
      channel: 'ledger',
      time: 0,
      severity: 'info',
      attributes: {},
      body: null,
    })
    await ctx.sessionTelemetry.shutdown()
    await fiber.dispose()
    recordFeedback(session, { text: 'after disposal' })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(captures).toEqual([])
  })

  it('discloses the sharing policy for every mode', async () => {
    const { url, captures } = await mockCollector()

    const gatedCtx = new Context()

    gatedCtx.plugin(OTel)
    await gatedCtx.plugin(SessionStore)
    const gated = await gatedCtx.plugin(OpenTelemetrySessionBackend, { mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url } })
    expect(gatedCtx.sessionTelemetry.sharing).toBe('feedback-only')
    await gated.dispose()

    const disabledCtx = new Context()

    disabledCtx.plugin(OTel)
    await disabledCtx.plugin(SessionStore)
    const disabled = await disabledCtx.plugin(OpenTelemetrySessionBackend, { mode: SessionTelemetryMode.DISABLED })
    expect(disabledCtx.sessionTelemetry.sharing).toBe('disabled')
    await disabled.dispose()

    const defaultCtx = new Context()

    defaultCtx.plugin(OTel)
    await defaultCtx.plugin(SessionStore)
    const defaulted = await defaultCtx.plugin(OpenTelemetrySessionBackend, { exporter: { url } })
    expect(defaultCtx.sessionTelemetry.sharing).toBe('feedback-only')
    await defaulted.dispose()

    // No record was emitted by any mode, so nothing reached the collector.
    expect(captures).toEqual([])
  })

  it('defaults direct construction to feedback-only delivery', async () => {
    const { url, captures } = await mockCollector()
    const ctx = new Context()
    ctx.plugin(OTel)
    try {
      await ctx.plugin(SessionStore)
      new OpenTelemetrySessionBackend(ctx, {
        exporter: { url },
        processor: { scheduledDelayMillis: 1 },
      })
      const session = ctx.sessions.create(brandString<SessionId>('direct-default'), { meta: {} })
      session.append('request/header', { header: { config: { provider: 'deepseek-official', model: 'mock' } }, reason: 'initial' })
      session.append('turn/start', { turn: 1 })
      expect(captures).toEqual([])
      recordFeedback(session, { text: 'explicit report' })
      const submitted = session.snapshotEvents().map(event => event.type)
      await expect.poll(() => eventTypes(captures)).toEqual(submitted)
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      await ctx.sessionTelemetry.shutdown()
      expect(eventTypes(captures)).toEqual(submitted)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('OpenTelemetrySessionBackend route and feedback', () => {
  it.each(['deepseek-official', 'mock', undefined])('uploads new text feedback for %s while the host stays alive', async (provider) => {
    const { url, captures } = await mockCollector()
    const ctx = new Context()
    ctx.plugin(OTel)
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(OpenTelemetrySessionBackend, {
        mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url }, processor: { scheduledDelayMillis: 1 },
      })
      const session = ctx.sessions.create(brandString<SessionId>('text-feedback'))
      if (provider !== undefined) session.append('request/header', { header: { config: { provider, model: 'm' } }, reason: 'initial' })
      session.append('turn/start', { turn: 1 })
      expect(captures).toEqual([])
      recordFeedback(session, { text: 'explicit report' })
      const expected = session.snapshotEvents().map(event => event.type)
      await expect.poll(() => eventTypes(captures)).toEqual(expected)
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      session.append('request/header', { header: { config: { provider: 'deepseek-official', model: 'm' } }, reason: 'change' })
      await ctx.sessionTelemetry.shutdown()
      expect(eventTypes(captures)).toEqual(expected)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('does not upload ordinary events, inherited feedback, new/open/resume/fork or HMR', async () => {
    const { url, captures } = await mockCollector()
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    const donor = Session.create(brandString<SessionId>('stored-feedback'))
    recordFeedback(donor, { text: 'old feedback is not a submission' })
    const restored = ctx.sessions.create(donor.id, { seed: donor.snapshotEvents(), meta: donor.header })
    try {
      const first = await ctx.plugin(OpenTelemetrySessionBackend, { mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url } })
      const session = ctx.sessions.create(brandString<SessionId>('ordinary'))
      session.append('turn/start', { turn: 1 })
      for (const provider of ['mock', 'deepseek-official']) {
        session.append('model/selection', { provider, model: 'm' })
        session.append('request/header', { header: { config: { provider, model: 'm' } }, reason: 'change' })
      }
      const child = ctx.sessions.fork(restored, undefined, brandString<SessionId>('child'))
      const inherited = child.snapshotEvents().find(event => event.type === 'feedback/record')!
      ctx.emit('session/event', child, inherited)
      const opened = ctx.sessions.create(brandString<SessionId>('opened'), { seed: donor.snapshotEvents() })
      ctx.emit('session/created', opened)
      await first.dispose()
      await ctx.plugin(OpenTelemetrySessionBackend, { mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url } })
    } finally {
      await ctx.fiber.dispose()
    }
    expect(captures).toEqual([])
  })

  it.each(['deepseek-official', 'mock', undefined])('uploads live ratings, notes and withdrawal for %s without further interaction', async (provider) => {
    const { url, captures } = await mockCollector()
    const root = mkdtempSync(join(tmpdir(), 'dsh-otel-live-'))
    const ctx = new Context()
    ctx.plugin(OTel)
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(JsonlPersistence, { root, compression: 'none' })
      await ctx.plugin(MessageFeedbackService, { maxNoteBytes: 1024 })
      await ctx.plugin(OpenTelemetrySessionBackend, {
        mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url }, processor: { scheduledDelayMillis: 1 },
      })
      const session = ctx.sessions.create(brandString<SessionId>('live-ratings'))
      const handle = await ctx.sessionPersistence.create(session.header)
      try {
        session.append('turn/start', { turn: 1 })
        session.append('step/start', { turn: 1, step: 1 })
        if (provider !== undefined) session.append('request/header', { header: { config: { provider, model: 'm' } }, reason: 'initial' })
        const message = createAssistantMessage({ content: [{ type: 'text', text: 'answer' }], source: { provider: provider ?? 'mock', model: 'm' } })
        session.append('assistant/message', { message, stream: [], turn: 1, step: 1 }, { surfaceOp: 'append' })
        session.append('step/end', { turn: 1, step: 1 })
        session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
        const request = { sessionId: session.id, messageId: message.id, rating: 'positive' as const, ifVersion: null }
        const before = session.seq
        expect((await ctx.messageFeedback.put({ ...request, note: ' ' })).ok).toBe(false)
        expect(session.seq).toBe(before)
        expect(captures).toEqual([])
        const put = await ctx.messageFeedback.put(request)
        if (!put.ok) throw new Error('live put failed')
        await expect.poll(() => eventTypes(captures)).toEqual(session.snapshotEvents().map(event => event.type))
        const throughPut = session.seq
        await ctx.messageFeedback.put({ ...request, ifVersion: put.value.version })
        expect((await ctx.messageFeedback.put(request)).ok).toBe(false)
        expect(session.seq).toBe(throughPut)
        const edit = await ctx.messageFeedback.put({ ...request, ifVersion: put.value.version, note: 'edited note' })
        if (!edit.ok) throw new Error('live note failed')
        await expect.poll(() => eventTypes(captures)).toEqual(session.snapshotEvents().map(event => event.type))
        await ctx.messageFeedback.delete({ sessionId: session.id, messageId: message.id, ifVersion: edit.value.version })
        await expect.poll(() => eventTypes(captures)).toEqual(session.snapshotEvents().map(event => event.type))
        const submitted = eventTypes(captures)
        const throughDelete = session.seq
        await ctx.messageFeedback.delete({ sessionId: session.id, messageId: message.id, ifVersion: edit.value.version })
        expect(session.seq).toBe(throughDelete)
        session.append('turn/start', { turn: 2 })
        await ctx.sessionTelemetry.shutdown()
        expect(eventTypes(captures)).toEqual(submitted)
      } finally {
        await handle.close()
      }
    } finally {
      await ctx.fiber.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('ignores cold snapshots without a last own feedback event and foreign live ratings', async () => {
    const { url, captures } = await mockCollector()
    const { ctx, fiber } = await boot(url)
    const session = Session.create(brandString<SessionId>('cold-not-submitted'))
    const notify = async () => ctx.parallel('feedback/committed', {
      meta: session.header, events: session.snapshotEvents(), inheritedEventCount: session.inheritedEventCount,
    })
    await notify()
    recordFeedback(session, { text: 'older feedback' })
    session.append('turn/start', { turn: 1 })
    await notify()
    const child = ctx.sessions.create(brandString<SessionId>('foreign'))
    const message = createAssistantMessage({ content: [], source: { provider: 'mock', model: 'm' } })
    child.append('feedback/message-delete', { sessionId: session.id, messageId: message.id })
    await ctx.parallel('feedback/committed', {
      meta: { ...session.header, id: brandString<SessionId>('inherited-cold'), parentSession: session.id, isSeeded: true },
      events: session.snapshotEvents(SessionLogOffset(0), SessionLogOffset(1)), inheritedEventCount: SessionLogOffset(1),
    })
    await fiber.dispose()
    expect(captures).toEqual([])
  })

  it.each([SessionTelemetryMode.FEEDBACK_ONLY])('restores a cold fork with its exact inherited cut in %s', async (mode) => {
    const { url, captures } = await mockCollector()
    const root = mkdtempSync(join(tmpdir(), 'dsh-otel-cold-fork-'))
    const ctx = new Context()
    ctx.plugin(OTel)
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(JsonlPersistence, { root, compression: 'none' })
      await ctx.plugin(MessageFeedbackService, { maxNoteBytes: 1024 })
      await ctx.plugin(OpenTelemetrySessionBackend, { mode, exporter: { url }, processor: { scheduledDelayMillis: 1 } })
      const parent = Session.create(brandString<SessionId>('cold-parent'))
      parent.append('turn/start', { turn: 1 })
      parent.append('step/start', { turn: 1, step: 1 })
      parent.append('request/header', { header: { config: { provider: 'mock', model: 'm' } }, reason: 'initial' })
      const message = createAssistantMessage({ content: [{ type: 'text', text: 'inherited answer' }], source: { provider: 'mock', model: 'm' } })
      parent.append('assistant/message', { message, stream: [], turn: 1, step: 1 }, { surfaceOp: 'append' })
      parent.append('step/end', { turn: 1, step: 1 })
      parent.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      const child = Session.create(brandString<SessionId>('cold-child'), parent.snapshotEvents(), {
        ...parent.header, id: brandString<SessionId>('cold-child'), parentSession: parent.id, isSeeded: true,
      }, parent.seq)
      recordFeedback(child, { text: 'child-owned stored feedback' })
      const handle = await ctx.sessionPersistence.create(child.header, { inheritedEventCount: child.inheritedEventCount })
      try {
        await handle.append(child.snapshotEvents())
      } finally {
        await handle.close()
      }
      expect(child.seq).toBeGreaterThan(child.inheritedEventCount)
      const put = await ctx.messageFeedback.put({ sessionId: child.id, messageId: message.id, rating: 'positive', ifVersion: null })
      if (!put.ok) throw new Error('cold child feedback failed')
      expect(ctx.sessions.list()).toEqual([])
      const read = await ctx.sessionPersistence.open(child.id, 'read')
      try {
        const { events } = await read.read()
        expect(events.at(-1)?.type).toBe('feedback/message-put')
        expect(events).toHaveLength(child.seq + 1)
      } finally {
        await read.close()
      }
    } finally {
      await ctx.fiber.dispose()
      rmSync(root, { recursive: true, force: true })
    }
    expect(eventTypes(captures)).toEqual([
      'turn/start', 'step/start', 'request/header', 'assistant/message', 'step/end', 'turn/end',
      'session/end-seed', 'feedback/record', 'feedback/message-put',
    ])
    expect(allRecords(captures).some(record => record.scope.endsWith('/ops'))).toBe(false)
  })

  it.each([
    ['mock', SessionTelemetryMode.FEEDBACK_ONLY],
    ['deepseek-official', SessionTelemetryMode.FEEDBACK_ONLY],
    [undefined, SessionTelemetryMode.FEEDBACK_ONLY],
    ['mock', SessionTelemetryMode.DISABLED],
  ] as const)('captures cold put, note edit and withdrawal for %s in %s without opening a live Session', async (provider, mode) => {
    const { url, captures } = await mockCollector()
    const root = mkdtempSync(join(tmpdir(), 'dsh-otel-cold-'))
    const ctx = new Context()
    ctx.plugin(OTel)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(JsonlPersistence, { root, compression: 'none' })
      await ctx.plugin(MessageFeedbackService, { maxNoteBytes: 1024 })
      await ctx.plugin(OpenTelemetrySessionBackend, { mode, exporter: { url }, processor: { scheduledDelayMillis: 1 } })
      const session = Session.create(brandString<SessionId>('cold-feedback'))
      session.append('turn/start', { turn: 1 })
      session.append('step/start', { turn: 1, step: 1 })
      if (provider !== undefined) session.append('request/header', { header: { config: { provider, model: 'm' } }, reason: 'initial' })
      const message = createAssistantMessage({ content: [{ type: 'text', text: 'answer' }], source: { provider: provider ?? 'mock', model: 'm' } })
      session.append('assistant/message', { message, stream: [], turn: 1, step: 1 }, { surfaceOp: 'append' })
      session.append('step/end', { turn: 1, step: 1 })
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      const handle = await ctx.sessionPersistence.create(session.header)
      try {
        await handle.append(session.snapshotEvents())
      } finally {
        await handle.close()
      }
      const observer = vi.fn()
      ctx.on('feedback/committed', observer)
      ctx.on('feedback/committed', () => { throw new Error('observer failure') })
      const request = { sessionId: session.id, messageId: message.id, rating: 'positive' as const, ifVersion: null }
      expect(captures).toEqual([])
      const put = await ctx.messageFeedback.put(request)
      expect(put.ok).toBe(true)
      if (!put.ok) throw new Error('put failed')
      if (mode !== SessionTelemetryMode.DISABLED) await expect.poll(() => eventTypes(captures).filter(type => type === 'feedback/message-put').length).toBe(1)
      await ctx.messageFeedback.put({ ...request, ifVersion: put.value.version })
      const edit = await ctx.messageFeedback.put({ ...request, ifVersion: put.value.version, note: 'explanation' })
      if (!edit.ok) throw new Error('edit failed')
      if (mode !== SessionTelemetryMode.DISABLED) await expect.poll(() => eventTypes(captures).filter(type => type === 'feedback/message-put').length).toBe(3)
      await ctx.messageFeedback.delete({ sessionId: session.id, messageId: message.id, ifVersion: edit.value.version })
      if (mode !== SessionTelemetryMode.DISABLED) await expect.poll(() => eventTypes(captures)).toContain('feedback/message-delete')
      expect(observer).toHaveBeenCalledTimes(3)
      expect(ctx.sessions.list()).toEqual([])
      expect(await ctx.messageFeedback.list({ sessionId: session.id })).toEqual({ ok: true, value: { items: [] } })
    } finally {
      await ctx.fiber.dispose()
      rmSync(root, { recursive: true, force: true })
    }
    expect(warn).not.toHaveBeenCalledWith(
      'OpenTelemetry session upload is DISABLED; this feedback is not uploaded through OpenTelemetry',
    )
    if (mode === SessionTelemetryMode.DISABLED) expect(captures).toEqual([])
    else {
      expect(eventTypes(captures)).toContain('feedback/message-put')
      expect(eventTypes(captures)).toContain('feedback/message-delete')
      expect(JSON.stringify(captures)).toContain('explanation')
      expect(eventTypes(captures)).not.toContain('session/end-seed')
      expect(allRecords(captures).some(record => record.scope.endsWith('/ops'))).toBe(false)
    }
  })
})

/** One captured record's delivery attribute value, or undefined for a per-event record. */
function deliveryAttribute(record: OtlpLogsRequest['resourceLogs'][number]['scopeLogs'][number]['logRecords'][number], key: string): Record<string, unknown> | undefined {
  return record.attributes?.find(attribute => attribute.key === key)?.value
}

function batchRecords(captures: Capture[]) {
  return allRecords(captures).filter(({ record }) => deliveryAttribute(record, 'delivery.batch_id') !== undefined)
}

/** Parse the batch body's events array. */
function batchEvents(record: OtlpLogsRequest['resourceLogs'][number]['scopeLogs'][number]['logRecords'][number]): unknown[] {
  const body = record.body as { stringValue: string }
  return (JSON.parse(body.stringValue) as { events: unknown[] }).events
}

describe('OpenTelemetrySessionBackend per-batch record format', () => {
  it('ships one contiguous batch record for the authorized prefix', async () => {
    const { url, captures } = await mockCollector()
    const { ctx, fiber } = await boot(url, { recordFormat: 'per-batch' })
    const session = ctx.sessions.create(brandString<SessionId>('batch-wire'), { meta: { cwd: '/tmp/w' } })
    session.append('request/header', { header: { config: { provider: 'mock', model: 'mock' } }, reason: 'initial' })
    session.append('turn/start', { turn: 1 })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'batched answer' }],
        source: { provider: 'mock', model: 'mock' },
      }),
      stream: [],
    }, { surfaceOp: 'append' })
    recordFeedback(session, { text: 'batch feedback' })
    const submitted = session.snapshotEvents()
    await fiber.dispose()

    const batches = batchRecords(captures)
    expect(batches).toHaveLength(1)
    const { record } = batches[0]!
    expect(record).toMatchObject({ eventName: 'session-log', severityNumber: 9 })
    expect(deliveryAttribute(record, 'session.id')).toEqual({ stringValue: 'batch-wire' })
    expect(deliveryAttribute(record, 'session.format_version')).toEqual({ intValue: SESSION_FORMAT_VERSION })
    expect(deliveryAttribute(record, 'delivery.after_seq')).toEqual({ intValue: -1 })
    expect(deliveryAttribute(record, 'delivery.through_seq')).toEqual({ intValue: submitted.at(-1)!.seq })
    expect(deliveryAttribute(record, 'delivery.event_count')).toEqual({ intValue: submitted.length })
    expect(deliveryAttribute(record, 'delivery.purpose')).toEqual({ stringValue: 'conversation' })
    expect(deliveryAttribute(record, 'delivery.batch_id')?.stringValue).toMatch(/^[0-9a-f-]{36}$/)
    expect(deliveryAttribute(record, 'event.type')).toBeUndefined()
    expect(deliveryAttribute(record, 'content')).toBeUndefined()
    // The events array is the canonical prefix, contiguous and field-identical.
    expect(batchEvents(record)).toEqual(submitted)
  })

  it('reports the session facts, route facts, and host facts of a subagent batch', async () => {
    const { url, captures } = await mockCollector()
    const { ctx, fiber } = await boot(url, { recordFormat: 'per-batch' })
    const session = ctx.sessions.create(brandString<SessionId>('batch-facts'), {
      meta: { cwd: '/tmp/w', origin: 'subagent', delegationDepth: 2, agentPreset: 'standard' },
    })
    session.append('request/header', {
      header: { config: { provider: 'mock', model: 'fact-model', reasoningEffort: brandString<ReasoningEffortId>('high') } },
      reason: 'initial',
    })
    recordFeedback(session, { text: 'facts feedback' })
    await fiber.dispose()

    const [batch] = batchRecords(captures)
    const { record } = batch!
    expect(deliveryAttribute(record, 'session.created_at')).toEqual({ intValue: session.header.createdAt })
    expect(deliveryAttribute(record, 'session.cwd')).toEqual({ stringValue: '/tmp/w' })
    expect(deliveryAttribute(record, 'session.origin')).toEqual({ stringValue: 'subagent' })
    expect(deliveryAttribute(record, 'session.delegation_depth')).toEqual({ intValue: 2 })
    expect(deliveryAttribute(record, 'session.agent_preset')).toEqual({ stringValue: 'standard' })
    expect(deliveryAttribute(record, 'model_name')).toEqual({ stringValue: 'fact-model' })
    expect(deliveryAttribute(record, 'thinking_effort')).toEqual({ stringValue: 'high' })
    expect(typeof deliveryAttribute(record, 'os_name')?.stringValue).toBe('string')
  })

  it('reports a side conversation origin on its batch', async () => {
    const { url, captures } = await mockCollector()
    const { ctx, fiber } = await boot(url, { recordFormat: 'per-batch' })
    const session = ctx.sessions.create(brandString<SessionId>('batch-side'), { meta: { origin: 'side' } })
    session.append('turn/start', { turn: 1 })
    recordFeedback(session, { text: 'side feedback' })
    await fiber.dispose()

    const [batch] = batchRecords(captures)
    expect(deliveryAttribute(batch!.record, 'session.origin')).toEqual({ stringValue: 'side' })
  })

  it('never mixes two interleaved sessions in one record', async () => {
    const { url, captures } = await mockCollector()
    const { ctx, fiber } = await boot(url, { recordFormat: 'per-batch' })
    const first = ctx.sessions.create(brandString<SessionId>('batch-first'))
    first.append('turn/start', { turn: 1 })
    recordFeedback(first, { text: 'first feedback' })
    const second = ctx.sessions.create(brandString<SessionId>('batch-second'))
    second.append('turn/start', { turn: 2 })
    recordFeedback(second, { text: 'second feedback' })
    await fiber.dispose()

    const batches = batchRecords(captures)
    expect(batches).toHaveLength(2)
    const bySession = new Map(batches.map(({ record }) => [
      deliveryAttribute(record, 'session.id')?.stringValue as string,
      batchEvents(record),
    ]))
    expect([...bySession.keys()].sort()).toEqual(['batch-first', 'batch-second'])
    expect(bySession.get('batch-first')).toEqual(first.snapshotEvents())
    expect(bySession.get('batch-second')).toEqual(second.snapshotEvents())
    expect(new Set(batches.map(({ record }) => deliveryAttribute(record, 'delivery.batch_id')?.stringValue)).size).toBe(2)
  })

  it('flushes an idle session at its turn boundary', async () => {
    const { url, captures } = await mockCollector()
    const { ctx, fiber } = await boot(url, {
      recordFormat: 'per-batch',
      batchDelayMillis: 3_600_000,
      processor: { scheduledDelayMillis: 1 },
    })
    const session = ctx.sessions.create(brandString<SessionId>('batch-idle'))
    session.append('turn/start', { turn: 1 })
    recordFeedback(session, { text: 'idle feedback' })
    expect(batchRecords(captures)).toEqual([])
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await expect.poll(() => batchRecords(captures).length).toBe(1)
    expect(deliveryAttribute(batchRecords(captures)[0]!.record, 'delivery.through_seq')).toEqual({
      intValue: session.snapshotEvents().find(event => event.type === 'feedback/record')!.seq,
    })
    await fiber.dispose()
  })

  it('flushes a closed session', async () => {
    const { url, captures } = await mockCollector()
    const { ctx, fiber } = await boot(url, {
      recordFormat: 'per-batch',
      batchDelayMillis: 3_600_000,
      processor: { scheduledDelayMillis: 1 },
    })
    const session = ctx.sessions.prepare(brandString<SessionId>('batch-closed'), { meta: {} })
    const detach = ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    session.append('turn/start', { turn: 1 })
    recordFeedback(session, { text: 'closing feedback' })
    expect(batchRecords(captures)).toEqual([])
    detach()
    await expect.poll(() => batchRecords(captures).length).toBe(1)
    expect(deliveryAttribute(batchRecords(captures)[0]!.record, 'session.id')).toEqual({ stringValue: 'batch-closed' })
    await fiber.dispose()
  })

  it('defaults the batch format generation when redaction removes the attribute', async () => {
    const { url, captures } = await mockCollector()
    const { ctx, fiber } = await boot(url, { recordFormat: 'per-batch' })
    ctx.on('session-telemetry/record', (_record, next) => {
      const record = next()
      const attributes = { ...record.attributes }
      delete attributes['session.format_version']
      return { ...record, attributes }
    })
    const session = ctx.sessions.create(brandString<SessionId>('batch-versionless'))
    session.append('turn/start', { turn: 1 })
    recordFeedback(session, { text: 'versionless feedback' })
    await fiber.dispose()
    expect(deliveryAttribute(batchRecords(captures)[0]!.record, 'session.format_version')).toEqual({ intValue: 0 })
  })

  it('ignores a record whose redacted envelope reuses a delivered sequence', async () => {
    const { url, captures } = await mockCollector()
    const { ctx, fiber } = await boot(url, { recordFormat: 'per-batch', batchDelayMillis: 3_600_000 })
    const warn = vi.spyOn(ctx.logger, 'warn')
    ctx.on('session-telemetry/record', (_record, next) => {
      const record = next()
      const sourceEvent = record.sourceEvent
      if (sourceEvent === undefined || sourceEvent.envelope.type !== 'turn/end') return record
      return {
        ...record,
        sourceEvent: { ...sourceEvent, envelope: { ...sourceEvent.envelope, seq: SessionSeq(0) } },
      }
    })
    const session = ctx.sessions.create(brandString<SessionId>('batch-duplicate'))
    session.append('turn/start', { turn: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    recordFeedback(session, { text: 'duplicate feedback' })
    await fiber.dispose()
    expect(warn).toHaveBeenCalledWith(
      'session telemetry ignored batch event 0 for session "batch-duplicate"; it is already covered',
    )
    // The dropped duplicate never enters a batch: every sequence appears once.
    const emitted = batchRecords(captures).flatMap(({ record }) =>
      (batchEvents(record) as { seq: number }[]).map(event => event.seq))
    expect(emitted).toEqual([0, 2])
  })

  it('reports the same session-level information as the per-event format', async () => {
    const capture = async (recordFormat: 'per-event' | 'per-batch'): Promise<Capture[]> => {
      const { url, captures } = await mockCollector()
      const { ctx, fiber } = await boot(url, { recordFormat })
      const parent = ctx.sessions.create(brandString<SessionId>('parity-parent'), { meta: { cwd: '/tmp/parity' } })
      parent.append('turn/start', { turn: 1 })
      const childId = brandString<SessionId>('parity-child')
      const child = ctx.sessions.create(childId, {
        seed: parent.snapshotEvents(),
        inheritedEventCount: parent.seq,
        meta: { ...parent.header, parentSession: parent.id, isSeeded: true },
      })
      child.append('turn/start', { turn: 2 })
      recordFeedback(child, { text: 'parity feedback' })
      await fiber.dispose()
      return captures
    }
    const [perEvent, perBatch] = await Promise.all([capture('per-event'), capture('per-batch')])
    const sessionAttributes = (captures: Capture[]): Record<string, unknown> => {
      const [first] = allRecords(captures)
      return Object.fromEntries((first!.record.attributes ?? [])
        .filter(attribute => attribute.key.startsWith('session.'))
        .map(attribute => [attribute.key, attribute.value]))
    }
    // Event identity moves into body.events; every Session-level fact stays on the record.
    // The two captures create different Sessions, so the creation time differs by design.
    const compare = (captures: Capture[]): Record<string, unknown> =>
      Object.fromEntries(Object.entries(sessionAttributes(captures)).filter(([key]) => key !== 'session.created_at'))
    expect(compare(perBatch)).toEqual(compare(perEvent))
    expect(sessionAttributes(perBatch)).toMatchObject({
      'session.id': { stringValue: 'parity-child' },
      'session.cwd': { stringValue: '/tmp/parity' },
      'session.parent_id': { stringValue: 'parity-parent' },
      'session.seed_length': { intValue: 1 },
    })
    for (const captures of [perEvent, perBatch]) {
      const createdAt = sessionAttributes(captures)['session.created_at'] as { intValue?: unknown } | undefined
      expect(typeof createdAt?.intValue).toBe('number')
    }
    // Host facts ride on both formats under the product-analytics field names.
    const hostFacts = (captures: Capture[]): Record<string, unknown> =>
      Object.fromEntries((allRecords(captures)[0]!.record.attributes ?? [])
        .filter(attribute => ['os_name', 'os_version', 'os_arch', 'app_arch'].includes(attribute.key))
        .map(attribute => [attribute.key, attribute.value]))
    expect(Object.keys(hostFacts(perEvent)).sort()).toEqual(['app_arch', 'os_arch', 'os_name', 'os_version'])
    expect(hostFacts(perBatch)).toEqual(hostFacts(perEvent))
    expect(['darwin', 'win32', 'linux'].map(osName)).toEqual(['macos', 'windows', 'linux'])
    expect(cpuFields([{ model: ' Fixture CPU ' }])).toEqual({ cpu_model: 'Fixture CPU', cpu_logical_count: 1 })
    expect(cpuFields([{ model: '' }, { model: 'b' }])).toEqual({ cpu_logical_count: 2 })
    expect(cpuFields([])).toEqual({ cpu_logical_count: 0 })
  })

  it('keeps the default per-event format and record attributes', async () => {
    const { url, captures } = await mockCollector()
    const { ctx, fiber } = await boot(url)
    const session = ctx.sessions.create(brandString<SessionId>('per-event-default'))
    session.append('turn/start', { turn: 1 })
    recordFeedback(session, { text: 'default feedback' })
    await fiber.dispose()
    const records = allRecords(captures)
    expect(records.length).toBeGreaterThan(0)
    expect(records.every(({ record }) => deliveryAttribute(record, 'delivery.batch_id') === undefined)).toBe(true)
    expect(records.every(({ record }) => typeof deliveryAttribute(record, 'content')?.stringValue === 'string')).toBe(true)
    expect(eventTypes(captures)).toEqual(session.snapshotEvents().map(event => event.type))
  })
})

describe('OpenTelemetrySessionBackend config fails loud', () => {
  it('exposes modes through the nominal enum', () => {
    expectTypeOf<Config['mode']>().toEqualTypeOf<SessionTelemetryMode | undefined>()
    expectTypeOf<'FULL'>().not.toExtend<SessionTelemetryMode>()
    expectTypeOf<SessionTelemetryMode.FEEDBACK_ONLY>().toExtend<SessionTelemetryMode>()
    expect(Object.values(SessionTelemetryMode)).toEqual(['FEEDBACK_ONLY', 'DISABLED'])
    expect(() => Config({ mode: 'FULL' } as unknown as Config)).toThrow()
    expect(DEFAULT_TELEMETRY_MODE).toBe(SessionTelemetryMode.FEEDBACK_ONLY)
    expect(Config({}).mode).toBe(DEFAULT_TELEMETRY_MODE)
    expectTypeOf<Config['recordFormat']>().toEqualTypeOf<'per-event' | 'per-batch' | undefined>()
    expect(Config({}).recordFormat).toBe(DEFAULT_RECORD_FORMAT)
    expect(Config({ recordFormat: 'per-batch' }).recordFormat).toBe('per-batch')
  })

  it.each([
    [{}, /exporter\.url is required/],
    [{ mode: SessionTelemetryMode.FEEDBACK_ONLY }, /exporter\.url is required/],
    [{ mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url: '' } }, /exporter\.url is required/],
    [{ mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url: 'not a url' } }, /not a valid URL/],
    [{ mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url: 'ftp://collector' } }, /must be http\(s\)/],
    [{ mode: 'INVALID' }, /INVALID/],
    [{ mode: 'FULL' }, /FULL/],
    // The SDK accepts a non-positive batch size but its shutdown drain then
    // splices empty batches forever — dispose would hang, so reject at load.
    [{ mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url: 'http://c/v1/logs' }, processor: { maxExportBatchSize: 0 } }, /maxExportBatchSize/],
    [{ mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url: 'http://c/v1/logs' }, processor: { maxExportBatchSize: 0.5 } }, /maxExportBatchSize/],
    [{ mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url: 'http://c/v1/logs' }, shutdownTimeoutMillis: 0 }, /shutdownTimeoutMillis/],
    [{ mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url: 'http://c/v1/logs' }, shutdownTimeoutMillis: Number.POSITIVE_INFINITY }, /shutdownTimeoutMillis/],
    [{ mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url: 'http://c/v1/logs' }, recordFormat: 'batch' }, /batch/],
    [{ mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url: 'http://c/v1/logs' }, recordFormat: 'per-batch', maxBatchEvents: 0 }, /maxBatchEvents/],
    [{ mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url: 'http://c/v1/logs' }, recordFormat: 'per-batch', maxBatchBytes: 0.5 }, /maxBatchBytes/],
    [{ mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url: 'http://c/v1/logs' }, recordFormat: 'per-batch', batchDelayMillis: 0 }, /batchDelayMillis/],
  ])('rejects %j at plugin load', async (config, message) => {
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    await expect(ctx.plugin(OpenTelemetrySessionBackend, config as Config)).rejects.toThrow(message)
  })

  it.each(['INVALID', 'FULL'])('rejects direct mode %s before reading transport config', async (mode) => {
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    let exporterRead = false
    const config = {
      mode,
      get exporter() {
        exporterRead = true
        throw new Error('transport config was read')
      },
    } as unknown as Config

    expect(() => new OpenTelemetrySessionBackend(ctx, config)).toThrow(`unsupported mode "${mode}"`)
    expect(exporterRead).toBe(false)
  })

  it('rejects a direct record format outside the union before reading transport config', async () => {
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    let exporterRead = false
    // JSON.parse keeps the invalid runtime value without an unknown-cast baseline entry.
    const config = JSON.parse('{"recordFormat":"batch"}') as Config
    Object.defineProperty(config, 'exporter', {
      get() {
        exporterRead = true
        throw new Error('transport config was read')
      },
    })

    expect(() => new OpenTelemetrySessionBackend(ctx, config)).toThrow('unsupported record format "batch"')
    expect(exporterRead).toBe(false)
    await ctx.fiber.dispose()
  })

  it('rejects a batch ceiling that cannot fit the request ceiling after escaping', async () => {
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    const config = {
      mode: SessionTelemetryMode.FEEDBACK_ONLY,
      exporter: { url: 'http://collector.test/logs' },
      recordFormat: 'per-batch',
      maxRequestBytes: 500_000,
    } as Config

    expect(() => new OpenTelemetrySessionBackend(ctx, config)).toThrow(/maxBatchBytes 1048576 cannot fit maxRequestBytes 500000/)
    await ctx.fiber.dispose()
  })

  it('accepts the default batch ceiling against the default request ceiling', async () => {
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    const config = {
      mode: SessionTelemetryMode.FEEDBACK_ONLY,
      exporter: { url: 'http://collector.test/logs' },
      recordFormat: 'per-batch',
    } as Config

    expect(() => new OpenTelemetrySessionBackend(ctx, config)).not.toThrow()
    await ctx.fiber.dispose()
  })

  it.each([
    [{ maxBatchEvents: 0 }, /maxBatchEvents/],
    [{ maxBatchEvents: 1.5 }, /maxBatchEvents/],
    [{ maxBatchBytes: 0 }, /maxBatchBytes/],
    [{ maxBatchBytes: 0.5 }, /maxBatchBytes/],
    [{ batchDelayMillis: 0 }, /batchDelayMillis/],
    [{ batchDelayMillis: 1.5 }, /batchDelayMillis/],
    [{ batchDelayMillis: 2_147_483_648 }, /batchDelayMillis/],
  ])('rejects direct batch ceiling %j before constructing the reporter', async (overrides, message) => {
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    const config = {
      mode: SessionTelemetryMode.FEEDBACK_ONLY,
      exporter: { url: 'http://collector.test/logs' },
      recordFormat: 'per-batch',
      ...overrides,
    } as Config

    expect(() => new OpenTelemetrySessionBackend(ctx, config)).toThrow(message)
    await ctx.fiber.dispose()
  })

  it('does not read any transport setting in disabled mode', async () => {
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    const transportRead = vi.fn(() => {
      throw new Error('transport config was read')
    })
    const config = {
      mode: SessionTelemetryMode.DISABLED,
      get exporter() {
        return transportRead()
      },
      get processor() {
        return transportRead()
      },
      get shutdownTimeoutMillis() {
        return transportRead()
      },
    } as Config

    new OpenTelemetrySessionBackend(ctx, config)
    expect(transportRead).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })
})

describe('dsh-session-telemetry-otel real-load-path guard', () => {
  it('keeps the Service class with inject/Config through unwrapExports', async () => {
    const module = await import('../src/index.ts')
    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(module) as typeof OpenTelemetrySessionBackend
    expect(unwrapped).toBe(OpenTelemetrySessionBackend)
    expect(unwrapped.inject).toEqual(['sessions', 'otel'])
    expect(typeof unwrapped.Config).toBe('function')
  })

  it('boots through the unwrapped class and registers ctx.sessionTelemetry', async () => {
    const { url } = await mockCollector()
    const module = await import('../src/index.ts')
    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(module) as Parameters<Context['plugin']>[0]
    const ctx = new Context()
    ctx.plugin(OTel)
    await ctx.plugin(SessionStore)
    const fiber = await ctx.plugin(unwrapped, { mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url } })
    expect(ctx.sessionTelemetry).toBeInstanceOf(OpenTelemetrySessionBackend)
    await fiber.dispose()
  })
})

it('reports oversized records without failing feedback or exporting their contents', async () => {
  const { url, captures } = await mockCollector()
  const ctx = new Context()
  ctx.plugin(OTel)
  try {
    await ctx.plugin(SessionStore)
    const warn = vi.spyOn(ctx.logger, 'warn')
    const fiber = await ctx.plugin(OpenTelemetrySessionBackend, {
      mode: SessionTelemetryMode.FEEDBACK_ONLY, exporter: { url }, maxRequestBytes: 1,
    })
    const session = ctx.sessions.create(brandString<SessionId>('oversized'))
    expect(() => { recordFeedback(session, { text: 'feedback remains local' }) }).not.toThrow()
    await fiber.dispose()
    expect(captures).toEqual([])
    expect(warn).toHaveBeenCalledWith('Session log record rejected; content was not truncated', expect.any(Error))
  } finally {
    await ctx.fiber.dispose()
  }
})

it('does not upload a record whose redaction policy removes its canonical envelope', async () => {
  const { url, captures } = await mockCollector()
  const { ctx, fiber } = await boot(url)
  const warn = vi.spyOn(ctx.logger, 'warn')
  try {
    ctx.on('session-telemetry/record', (_record, next) => {
      const { sourceEvent: _sourceEvent, ...redacted } = next()
      return redacted
    })
    recordFeedback(ctx.sessions.create(brandString<SessionId>('withheld-envelope')), { text: 'withheld' })
    await fiber.dispose()
    expect(captures).toEqual([])
    expect(warn).toHaveBeenCalledWith('Session log record withheld: redaction removed sourceEvent')
  } finally {
    await ctx.fiber.dispose()
  }
})
