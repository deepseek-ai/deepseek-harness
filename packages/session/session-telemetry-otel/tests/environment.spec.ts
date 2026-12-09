import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import OTel from '@deepseek-ai/dsh-otel'
import { Context } from '@deepseek-ai/cordis'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { brandString } from '@deepseek-ai/dsh-brand'
import { recordFeedback } from '@deepseek-ai/dsh-command-feedback'
import { collectEnvironment, type EnvironmentAttributes } from '@deepseek-ai/dsh-host-environment'
import OpenTelemetrySessionBackend, { SessionTelemetryMode } from '../src/index.ts'
import { shellEnvironmentAttributes } from '../src/environment.ts'

/**
 * Host-snapshot scheduling: the first capture waits for the one bounded
 * environment collection, and disposal releases the records it holds.
 */

vi.mock('@deepseek-ai/dsh-host-environment', async importOriginal => ({
  ...await importOriginal<typeof import('@deepseek-ai/dsh-host-environment')>(),
  collectEnvironment: vi.fn(),
}))

// The backend resolves the harness home's anonymous user id at construction;
// pin DSH_HOME to a temp dir so the suite never touches the ambient ~/.dsh.
let tempHome: string
let previousDshHome: string | undefined
beforeAll(() => {
  tempHome = mkdtempSync(join(tmpdir(), 'dsh-otel-env-home-'))
  previousDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = tempHome
})
afterAll(() => {
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
  rmSync(tempHome, { recursive: true, force: true })
})

interface Capture {
  body: {
    resourceLogs: {
      scopeLogs: {
        logRecords: {
          attributes?: { key: string; value: Record<string, unknown> }[]
        }[]
      }[]
    }[]
  }
}

const servers: Server[] = []
beforeEach(() => { vi.mocked(collectEnvironment).mockReset() })
afterEach(async () => {
  for (const server of servers.splice(0)) {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
})

async function mockCollector(): Promise<{ url: string; captures: Capture[] }> {
  const captures: Capture[] = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      captures.push({ body: JSON.parse(Buffer.concat(chunks).toString()) as Capture['body'] })
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    })
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no collector port')
  return { url: `http://127.0.0.1:${String(address.port)}/v1/logs`, captures }
}

async function boot(url: string) {
  const ctx = new Context()
  ctx.plugin(OTel)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  const fiber = await ctx.plugin(OpenTelemetrySessionBackend, {
    mode: SessionTelemetryMode.FEEDBACK_ONLY,
    exporter: { url },
  })
  return { ctx, fiber }
}

/** Every delivered log record's attributes, keyed by attribute name. */
function recordAttributes(captures: Capture[]): Record<string, unknown>[] {
  return captures.flatMap(capture => capture.body.resourceLogs.flatMap(resource =>
    resource.scopeLogs.flatMap(scope => scope.logRecords.map(record =>
      Object.fromEntries((record.attributes ?? []).map(attribute => [attribute.key, attribute.value]))))))
}

/** One OTLP string attribute from a delivered record. */
function stringAttribute(fields: Record<string, unknown>, key: string): string | undefined {
  return (fields[key] as { stringValue?: string } | undefined)?.stringValue
}

it('holds the first captured records until the one snapshot settles', async () => {
  const pending = Promise.withResolvers<EnvironmentAttributes>()
  vi.mocked(collectEnvironment).mockReturnValueOnce(pending.promise)
  const { url, captures } = await mockCollector()
  const { ctx, fiber } = await boot(url)
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('environment-deferred') })
  session.append('turn/start', { turn: 1 })
  recordFeedback(session, { text: 'deferred feedback' })

  await new Promise(resolve => setTimeout(resolve, 50))
  expect(captures).toEqual([])
  pending.resolve({
    os_name: 'windows', os_version: '10.0.26300.9458', os_version_full: '10.0.26300.9458', os_build: '26300',
    os_arch: 'x64', app_arch: 'x64', cpu_model: 'Fixture CPU', cpu_logical_count: 16, cpu_physical_core_count: 8,
    memory_total_bytes: 34359738368, missing_fields: {},
  })
  await fiber.dispose()

  const records = recordAttributes(captures)
  expect(records.length).toBeGreaterThan(0)
  expect(records.every(fields => stringAttribute(fields, 'os_version') === '10.0.26300.9458')).toBe(true)
  expect(records.every(fields => stringAttribute(fields, 'os_version_full') === '10.0.26300.9458')).toBe(true)
  expect(records.every(fields => stringAttribute(fields, 'os_build') === '26300')).toBe(true)
  expect(records.every(fields => typeof fields.cpu_physical_core_count !== 'undefined')).toBe(true)
  expect(collectEnvironment).toHaveBeenCalledTimes(1)
})

it('aborts the pending snapshot on shutdown and releases the held records', async () => {
  vi.mocked(collectEnvironment).mockImplementationOnce(options => new Promise((resolve) => {
    options.signal.addEventListener('abort', () => {
      resolve({ os_name: 'linux', app_arch: 'x64', missing_fields: { os_version_full: 'query-failed' } })
    }, { once: true })
  }))
  const { url, captures } = await mockCollector()
  const { ctx, fiber } = await boot(url)
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('environment-aborted') })
  session.append('turn/start', { turn: 1 })
  recordFeedback(session, { text: 'aborted feedback' })
  await fiber.dispose()

  const records = recordAttributes(captures)
  expect(records.length).toBeGreaterThan(0)
  // The aborted query leaves its field absent; failures are not reported as attributes.
  expect(records.every(fields => stringAttribute(fields, 'os_version_full') === undefined)).toBe(true)
})

it('releases the held records when the collector rejects', async () => {
  vi.mocked(collectEnvironment).mockRejectedValueOnce(new Error('collector unavailable'))
  const { url, captures } = await mockCollector()
  const { ctx, fiber } = await boot(url)
  const warn = vi.spyOn(ctx.logger, 'warn')
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('environment-rejected') })
  session.append('turn/start', { turn: 1 })
  recordFeedback(session, { text: 'rejected feedback' })
  await fiber.dispose()

  expect(warn).toHaveBeenCalledWith('Session telemetry host environment collection failed', expect.any(Error))
  const records = recordAttributes(captures)
  expect(records.length).toBeGreaterThan(0)
  expect(records.every(fields => fields.os_name === undefined)).toBe(true)
})

describe('shellEnvironmentAttributes', () => {
  it('maps every available shell and sandbox fact to its attribute name', () => {
    expect(shellEnvironmentAttributes({
      shellImpl: 'gnu-bash', shellVersion: '5.2.21',
      sandboxMode: 'workspace-write', sandboxRunner: 'bwrap', sandboxEnforcement: 'full',
    })).toEqual({
      shell_impl: 'gnu-bash', shell_version: '5.2.21',
      sandbox_mode: 'workspace-write', sandbox_runner: 'bwrap', sandbox_enforcement: 'full',
    })
  })

  it('omits facts absent from the snapshot', () => {
    expect(shellEnvironmentAttributes({ shellImpl: 'zsh' })).toEqual({ shell_impl: 'zsh' })
    expect(shellEnvironmentAttributes({})).toEqual({})
  })
})
