import { type MessageId, createMessage } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { appendFile, mkdtemp, mkdir, open, rm, readFile, writeFile, readdir, stat, symlink, utimes } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { scheduler } from 'node:timers/promises'
import { SESSION_FORMAT_VERSION, SessionLogOffset, SessionSeq, type SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import {
  assertNoRetiredHeaderFields, encodeSegment, eventLines, generationLogFilename, generationLogPath,
  logPath, parseGenerationLogFilename, projectDir, projectKey, scanLog, sessionDir, SessionLogScanner,
  toHeaderLine,
} from '../src/format.ts'
import {
  runPersistenceContract, meta, oneTurnLog, releasedV1OneTurnLog,
} from '../../session-persistence/tests/contract.ts'
import { runLiveWritePathContract } from '../../session-persistence/tests/live-write-contract.ts'
import { LIVE_WRITE_BATCH_MAX_DELAY_MS, type JsonlSessionHandle, type JsonlHandleStorage } from '../src/storage.ts'
import { JsonlGenerationSourceChangedError } from '../src/generation.ts'
import { DURABLE_MKDIR_STAGING_PREFIX } from '../src/win32.ts'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'

const statRace = vi.hoisted(() => ({
  path: undefined as string | undefined,
  reads: 0,
  /** 'settle': the revision changes once and then holds; 'churn': every stat differs. */
  mode: 'settle' as 'settle' | 'churn',
}))

const statFailure = vi.hoisted(() => ({
  path: undefined as string | undefined,
  error: undefined as Error | undefined,
}))

const readdirFailure = vi.hoisted(() => ({
  path: undefined as string | undefined,
  error: undefined as Error | undefined,
}))

/**
 * While active, every `readdir` and `stat` waits `delayMs`, records its path
 * and how many such calls overlap, and fails with the error registered for its path.
 */
const listingProbe = vi.hoisted(() => ({
  active: false,
  delayMs: 0,
  inFlight: 0,
  maxInFlight: 0,
  paths: [] as string[],
  failures: new Map<string, Error>(),
  beforeRead: undefined as ((path: string) => Promise<void> | void) | undefined,
}))

const readTally = vi.hoisted(() => ({
  /** Physical whole-file reads per path suffix; keyed by session id segment. */
  bySuffix: new Map<string, number>(),
  enabled: false,
}))

const readFailure = vi.hoisted(() => ({
  path: undefined as string | undefined,
  error: undefined as Error | undefined,
}))

const pausedRead = vi.hoisted(() => ({
  path: undefined as string | undefined,
  active: false,
  entered: undefined as (() => void) | undefined,
  resume: undefined as Promise<void> | undefined,
  release: undefined as (() => void) | undefined,
  done: undefined as Promise<void> | undefined,
  finished: undefined as (() => void) | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const probeListingRead = async <T>(path: string, read: () => Promise<T>): Promise<T> => {
    listingProbe.paths.push(path)
    listingProbe.inFlight += 1
    listingProbe.maxInFlight = Math.max(listingProbe.maxInFlight, listingProbe.inFlight)
    try {
      await new Promise(resolvePromise => setTimeout(resolvePromise, listingProbe.delayMs))
      await listingProbe.beforeRead?.(path)
      const failure = listingProbe.failures.get(path)
      if (failure !== undefined) throw failure
      return await read()
    } finally {
      listingProbe.inFlight -= 1
    }
  }
  return {
    ...actual,
    stat: (async (...args: Parameters<typeof actual.stat>) => {
      if (listingProbe.active) return probeListingRead(String(args[0]), () => actual.stat(...args))
      if (String(args[0]) === statFailure.path && statFailure.error !== undefined) throw statFailure.error
      const identity = await actual.stat(...args)
      if (String(args[0]) !== statRace.path || !('mtimeNs' in identity)) return identity
      statRace.reads += 1
      if (statRace.mode === 'churn') return { ...identity, mtimeNs: identity.mtimeNs + BigInt(statRace.reads) }
      if (statRace.reads < 3) return identity
      return { ...identity, mtimeNs: identity.mtimeNs + 1n }
    }) as typeof actual.stat,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      const path = typeof args[0] === 'string' ? args[0] : undefined
      if (path === readFailure.path && readFailure.error !== undefined) throw readFailure.error
      if (readTally.enabled && path !== undefined) {
        readTally.bySuffix.set(path, (readTally.bySuffix.get(path) ?? 0) + 1)
      }
      if (path !== pausedRead.path || pausedRead.resume === undefined) {
        return actual.readFile(...args)
      }
      const resume = pausedRead.resume
      const finished = pausedRead.finished
      pausedRead.active = true
      pausedRead.entered?.()
      await resume
      try {
        return await actual.readFile(...args)
      } finally {
        pausedRead.active = false
        finished?.()
      }
    }) as typeof actual.readFile,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      if (listingProbe.active) return probeListingRead(String(args[0]), () => actual.readdir(...args))
      if (String(args[0]) === readdirFailure.path && readdirFailure.error !== undefined) {
        throw readdirFailure.error
      }
      return actual.readdir(...args)
    }) as typeof actual.readdir,
  }
})

let root: string
const dirs: string[] = []
const liveContexts: Context[] = []

type MutableSessionHeader = { -readonly [K in keyof SessionHeader]: SessionHeader[K] }

/** Test-only mutable view used to verify that backends detach caller metadata. */
function mutableHeader(header: SessionHeader): MutableSessionHeader {
  return header
}

/** Rewrite only a stored header while preserving every event byte below it. */
async function rewriteHeader(path: string, update: (header: Record<string, unknown>) => void): Promise<void> {
  const lines = (await readFile(path, 'utf8')).split('\n')
  const header = JSON.parse(lines[0] as string) as Record<string, unknown>
  update(header)
  lines[0] = JSON.stringify(header)
  await writeFile(path, lines.join('\n'))
}

async function expectCode(promise: Promise<unknown>, codes: readonly string[]): Promise<void> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(Error)
    expect(codes).toContain((error as NodeJS.ErrnoException).code)
    return
  }
  throw new Error('expected the operation to reject')
}

async function freshRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-jsonl-'))
  dirs.push(dir)
  return dir
}

function pausePhysicalRead(path: string): {
  readonly entered: Promise<void>
  readonly finished: Promise<void>
  release(): void
} {
  const entered = Promise.withResolvers<undefined>()
  const resume = Promise.withResolvers<undefined>()
  const finished = Promise.withResolvers<undefined>()
  pausedRead.path = path
  pausedRead.entered = () => { entered.resolve(undefined) }
  pausedRead.resume = resume.promise
  pausedRead.release = () => { resume.resolve(undefined) }
  pausedRead.done = finished.promise
  pausedRead.finished = () => { finished.resolve(undefined) }
  return {
    entered: entered.promise,
    finished: finished.promise,
    release: () => { resume.resolve(undefined) },
  }
}

function rawLogPath(root: string, cwd: string | undefined, id: SessionId): string {
  return logPath(root, cwd, id, 'none')
}

function historicalLogPath(root: string, cwd: string | undefined, id: SessionId): string {
  return generationLogPath(root, cwd, id, 0, 'none')
}

function releasedV0Header(header: SessionHeader): Record<string, unknown> {
  return {
    type: 'session',
    version: 0,
    id: header.id,
    createdAt: header.createdAt,
    ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
    ...(header.parentSession === undefined ? {} : { parentSession: header.parentSession }),
    ...(header.isSeeded ? { seedLength: 0 } : {}),
    ...(header.origin === undefined ? {} : { origin: header.origin }),
    delegationDepth: header.delegationDepth ?? 0,
    ...(header.agentPreset === undefined ? {} : { agentPreset: header.agentPreset }),
  }
}

/** Construct a supported historical turn with its first surface inside the step. */
function migrationOneTurnLog(): SessionEvent[] {
  const [turn, user, step, ...tail] = releasedV1OneTurnLog()
  return [turn!, { ...step!, time: 2 }, { ...user!, time: 3 }, ...tail]
    .map((event, seq) => ({ ...event, seq: SessionSeq(seq) }))
}

/** Expected V3 insertion for an append-only log beginning with turn/start and step/start. */
function withMigratedEmptyHead(log: readonly SessionEvent[]): readonly unknown[] {
  return [
    ...log.slice(0, 2),
    {
      type: 'system/message', seq: 2, time: log[1]!.time, surfaceOp: 'append',
      data: { turn: 1, step: 1, message: {
        id: expect.stringMatching(/^v2-to-v3-system-[0-9a-f]{64}$/) as unknown,
        role: 'system', content: [], source: { kind: 'system-prompt' },
      } },
    },
    ...log.slice(2).map(event => ({ ...event, seq: SessionSeq(event.seq + 1) })),
  ]
}

function migratedOneTurnLog(): readonly unknown[] {
  const [turn, user, step, ...tail] = oneTurnLog()
  const log = [turn!, { ...step!, time: 2 }, { ...user!, time: 3 }, ...tail]
    .map((event, seq) => ({ ...event, seq: SessionSeq(seq) }))
  return withMigratedEmptyHead(log)
}

function releasedV1PackedPhysicalLog(header: SessionHeader): string {
  const source = migrationOneTurnLog()
  const extraChunks: SessionEvent[] = [
    {
      type: 'assistant/chunk', seq: SessionSeq(5), time: 3,
      data: { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: '' } },
    } as unknown as SessionEvent,
    {
      type: 'assistant/chunk', seq: SessionSeq(6), time: 3,
      data: { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: '' } },
    } as unknown as SessionEvent,
  ]
  const events = [
    ...source.slice(0, 5),
    ...extraChunks,
    ...source.slice(5).map((event): SessionEvent => ({
      ...event,
      seq: SessionSeq(event.seq + 2),
      ...(event.type === 'assistant/message'
        ? { sourceEventSeqs: [3, 4, 5, 6, 7, 8].map(SessionSeq) }
        : {}),
    } as SessionEvent)),
  ]
  const packed = {
    type: 'text-chunks',
    seq0: 4,
    time0: 3,
    data: { turn: 1, step: 1, index: 0, dt: [0, 0], texts: ['hello', '', ''] },
  }
  const rows = [...events.slice(0, 4), packed, ...events.slice(7)]
  return [{ ...releasedV0Header(header), version: 1 }, ...rows]
    .map(row => JSON.stringify(row)).join('\n') + '\n'
}

/** Create + append + close: persist one whole log through the write handle. */
async function writeLog(persistence: SessionPersistence, m: SessionHeader, events: readonly SessionEvent[]): Promise<void> {
  const handle = await persistence.create(m)
  try {
    await handle.append(events)
  } finally {
    await handle.close()
  }
}

/** Open a read handle, read the whole log, and close. */
async function readAll(persistence: SessionPersistence, id: SessionId): Promise<{ meta: SessionHeader; events: readonly SessionEvent[] }> {
  const handle = await persistence.open(id, 'read')
  try {
    return { meta: handle.header, events: (await handle.read()).events }
  } finally {
    await handle.close()
  }
}

/** Append one contiguous batch through a temporary write handle. */
async function appendBatch(persistence: SessionPersistence, id: SessionId, events: readonly SessionEvent[]): Promise<void> {
  const handle = await persistence.open(id, 'write')
  try {
    await handle.append(events)
  } finally {
    await handle.close()
  }
}

afterEach(async () => {
  const contexts = liveContexts.splice(0)
  const directories = dirs.splice(0)
  vi.useRealTimers()
  statRace.path = undefined
  statRace.reads = 0
  statRace.mode = 'settle'
  readTally.bySuffix.clear()
  readTally.enabled = false
  const pausedReadDone = pausedRead.active ? pausedRead.done : undefined
  readFailure.path = undefined
  readFailure.error = undefined
  pausedRead.release?.()
  await pausedReadDone
  pausedRead.path = undefined
  pausedRead.active = false
  pausedRead.entered = undefined
  pausedRead.resume = undefined
  pausedRead.release = undefined
  pausedRead.done = undefined
  pausedRead.finished = undefined
  statFailure.path = undefined
  statFailure.error = undefined
  readdirFailure.path = undefined
  readdirFailure.error = undefined
  vi.restoreAllMocks()
  const results = await Promise.allSettled(contexts.map(ctx => ctx.fiber.dispose()))
  for (const d of directories) await rm(d, { recursive: true, force: true })
  const failures: unknown[] = results.flatMap((result): unknown[] => result.status === 'rejected' ? [result.reason] : [])
  if (failures.length > 0) throw new AggregateError(failures, 'live-write fixture cleanup failed')
})

runPersistenceContract('jsonl-none', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-jsonl-'))
  const instance = async (): Promise<{ context: Context; persistence: SessionPersistence; dispose: () => Promise<void> }> => {
    const ctx = new Context()
    const fiber = await ctx.plugin(JsonlSessionPersistence, { root: dir, compression: 'none' })
    return {
      context: ctx,
      persistence: ctx.sessionPersistence,
      dispose: async () => { await fiber.dispose() },
    }
  }
  const primary = await instance()
  return {
    context: primary.context,
    persistence: primary.persistence,
    dispose: async () => {
      await primary.dispose()
      await rm(dir, { recursive: true, force: true })
    },
    reopen: instance,
    // A half-written record with no trailing newline: scanLog treats it as an
    // uncommitted crash fragment, so the write path sees a torn tail to truncate.
    corruptTail: async (id, cwd) => {
      await appendFile(rawLogPath(dir, cwd, id), '{"type":"assistant/chunk","seq":8,"ti')
    },
  }
})

runLiveWritePathContract('jsonl', LIVE_WRITE_BATCH_MAX_DELAY_MS, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-jsonl-live-'))
  dirs.push(dir)
  const mount = async (): Promise<Context> => {
    const ctx = new Context()
    liveContexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(JsonlSessionPersistence, { root: dir, compression: 'none' })
    return ctx
  }
  return { ctx: await mount(), remount: mount }
})

describe('JsonlSessionPersistence: format helpers', () => {
  it('names and parses only canonical immutable generations', () => {
    expect(generationLogFilename(0, 'none')).toBe('session.jsonl')
    expect(generationLogFilename(1, 'none')).toBe('session.v1.jsonl')
    expect(generationLogFilename(27, 'zstd')).toBe('session.v27.jsonl.zstd')
    for (const invalid of [-1, -0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => generationLogFilename(invalid, 'none')).toThrow(/non-negative safe integer/)
    }
    expect(parseGenerationLogFilename('session.jsonl', 'none')).toBe(0)
    expect(parseGenerationLogFilename('session.v1.jsonl', 'none')).toBe(1)
    expect(parseGenerationLogFilename('session.v9007199254740992.jsonl', 'none')).toBeUndefined()
    for (const name of [
      'session.v0.jsonl',
      'session.v01.jsonl',
      'session.V1.jsonl',
      'session.v1.backup.jsonl',
      'session.migration.deadbeef.tmp.jsonl',
      'session.v1.jsonl.zstd',
    ]) {
      expect(parseGenerationLogFilename(name, 'none')).toBeUndefined()
    }
  })

  it('ignores retired-header checks for non-object values', () => {
    expect(() => { assertNoRetiredHeaderFields(null) }).not.toThrow()
    expect(() => { assertNoRetiredHeaderFields('header') }).not.toThrow()
    expect(() => scanLog(Buffer.from('42\n'))).toThrow(/first line is not a JSON object/)
    expect(() => scanLog(Buffer.from('null\n'))).toThrow(/first line is not a JSON object/)
    expect(() => scanLog(Buffer.from(
      `${JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: 123 })}\n`,
    ))).toThrow(/first line is not a session header/)
    expect(() => scanLog(Buffer.from(
      `${JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION + 1, id: 123 })}\n`,
    ))).toThrow(`session "123" uses log format v${SESSION_FORMAT_VERSION + 1}`)
  })

  it('encodeSegment neutralizes traversal, separators, and absolute paths', () => {
    expect(encodeSegment('..')).toBe('~002E~002E')
    expect(encodeSegment('.')).toBe('~002E')
    expect(encodeSegment('a/b')).toBe('a~002Fb')
    expect(encodeSegment('/etc/passwd')).toBe('~002Fetc~002Fpasswd')
    expect(encodeSegment('a\u0000b')).toBe('a~0000b')
    expect(encodeSegment('plain-ID_1.2')).toBe('plain-ID_1.2') // safe chars pass through
    expect(encodeSegment('a~b')).toBe('a~007Eb') // ~ itself is escaped
  })

  it('encodeSegment is injective over UTF-16, incl. lone surrogates', () => {
    // Distinct lone surrogates must NOT collide (Buffer.from would normalize
    // both to U+FFFD; code-unit escaping keeps them distinct).
    const hi = encodeSegment(String.fromCharCode(0xD800))
    const lo = encodeSegment(String.fromCharCode(0xDC00))
    expect(hi).toBe('~D800')
    expect(lo).toBe('~DC00')
    expect(hi).not.toBe(lo)
    // A literal "~002F" input cannot collide with the encoding of "/".
    expect(encodeSegment('~002F')).not.toBe(encodeSegment('/'))
  })

  it('encodeSegment rejects an empty id', () => {
    expect(() => encodeSegment('')).toThrow(/empty/)
  })

  it('round-trips every optional header field through the header line', () => {
    const full: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id: brandString<SessionId>('full-header'),
      createdAt: 5,
      cwd: '/w',
      parentSession: brandString<SessionId>('parent'),
      isSeeded: true,
      origin: 'subagent',
      delegationDepth: 2,
      agentPreset: 'minimal',
    }
    const events = [
      ...Array.from({ length: 3 }, (_, seq) => ({
        type: 'feedback/record', seq, time: seq + 1, data: { text: `prefix-${String(seq)}` },
      })),
      { type: 'session/end-seed', seq: 3, time: 4, data: { inherited: true } },
    ]
    const scan = scanLog(Buffer.from(
      `${[toHeaderLine(full, SessionLogOffset(3)), ...events].map(value => JSON.stringify(value)).join('\n')}\n`,
    ))
    expect(scan.meta).toEqual(full)
    expect(scan.inheritedEventCount).toBe(3)
    for (const origin of ['side', 'rewind'] as const) {
      const child: SessionHeader = { ...full, origin }
      expect(scanLog(Buffer.from(
        `${[toHeaderLine(child, SessionLogOffset(3)), ...events].map(value => JSON.stringify(value)).join('\n')}\n`,
      )).meta).toEqual(child)
    }
  })

  it.each([
    ['unseeded', false, 0],
    ['empty-seed', true, 0],
    ['nonempty-seed', true, 3],
  ] as const)('round-trips current lineage markers for %s', (_case, isSeeded, inheritedEventCount) => {
    const events = isSeeded
      ? [
        ...Array.from({ length: inheritedEventCount }, (_, seq) => ({
          type: 'feedback/record', seq, time: seq + 1, data: { text: `prefix-${String(seq)}` },
        })),
        {
          type: 'session/end-seed',
          seq: inheritedEventCount,
          time: inheritedEventCount + 1,
          data: { inherited: true },
        },
      ]
      : []
    const line = {
      type: 'session',
      version: SESSION_FORMAT_VERSION,
      id: brandString<SessionId>(`physical-seed-${_case}`),
      createdAt: 1000,
      isSeeded,
      delegationDepth: 0,
    }
    const bytes = `${[line, ...events].map(value => JSON.stringify(value)).join('\n')}\n`

    const scanned = scanLog(Buffer.from(bytes))

    expect(scanned.meta.isSeeded).toBe(isSeeded)
    expect(scanned.inheritedEventCount).toBe(SessionLogOffset(inheritedEventCount))
    expect(toHeaderLine(scanned.meta, scanned.inheritedEventCount)).toStrictEqual(line)
  })

  it('rejects a current physical header without explicit isSeeded', () => {
    const { isSeeded: _isSeeded, ...line } = toHeaderLine(meta('missing-is-seeded'))
    expect(() => scanLog(Buffer.from(`${JSON.stringify(line)}\n`))).toThrow(/session header/)
  })

  it('requires logical lineage and the physical inherited cut to agree', () => {
    const unseeded = meta('lineage-cut')
    expect(() => toHeaderLine({ ...unseeded, isSeeded: true }))
      .toThrow('seeded session header requires an inherited event count')
    expect(() => toHeaderLine(unseeded, SessionLogOffset(1)))
      .toThrow('unseeded session header inherited event count must be 0')
  })

  it('projectKey normalizes project paths into bounded readable names', () => {
    expect(projectKey('/Users/qyj/work/deepseek-harness')).toBe('--Users-qyj-work-deepseek-harness--')
    expect(projectKey('/a/b-c')).toBe(projectKey('/a-b/c'))
    expect(projectKey('C:\\work\\agent')).toBe('--C-work-agent--')
    expect(projectKey('/开发/~agent')).toBe('--~5F00~53D1-~007Eagent--')
    expect(projectKey('/')).toBe('--root--')
    expect(projectKey('/' + 'x'.repeat(1_000))).toHaveLength(255)
    expect(() => projectKey('')).toThrow(/empty project path/)
  })

  it('resolves a relative custom root before storing a session', async () => {
    const absoluteRoot = await freshRoot()
    const ctx = new Context()
    const fiber = await ctx.plugin(JsonlSessionPersistence, {
      root: relative(process.cwd(), absoluteRoot),
      compression: 'none',
    })
    const m = meta('relative-location', '/work')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    expect((await stat(rawLogPath(resolve(absoluteRoot), '/work', m.id))).isFile()).toBe(true)
    await fiber.dispose()
  })
})

describe('JsonlSessionPersistence: stored-format refusals', () => {
  let ctx: Context
  beforeEach(async () => {
    root = await freshRoot()
    ctx = new Context()
    await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  })
  afterEach(async () => { await ctx.fiber.dispose() })

  it('propagates a non-format header failure from stat and list unchanged', async () => {
    // Only foreign-version refusals are enriched (stat) or skipped (list);
    // any other header failure stays fail-loud on both paths.
    const id = brandString<SessionId>('retired-policy-header')
    const path = rawLogPath(root, '/work', id)
    await mkdir(dirname(path), { recursive: true })
    const line = {
      type: 'session',
      version: SESSION_FORMAT_VERSION,
      id,
      createdAt: 1,
      delegationDepth: 0,
      sandboxMode: 'strict',
    }
    await writeFile(path, `${JSON.stringify(line)}\n`)
    await expect(ctx.sessionPersistence.stat(id)).rejects.toThrow('retired policy baseline fields')
    await expect(ctx.sessionPersistence.list()).rejects.toThrow('retired policy baseline fields')
  })

  it('refuses a structurally foreign future header as unsupported, not corrupt or absent', async () => {
    // A future format need not satisfy this build's header shape at all (no
    // createdAt, unknown fields): the version must be refused before shape
    // validation, so the user sees the upgrade direction — never "not found".
    const id = brandString<SessionId>('future-shape')
    const path = generationLogPath(root, '/work', id, 42, 'none')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${JSON.stringify({ type: 'session', version: 42, id, futureOnly: true })}\n{"future":"row"}\n`)
    for (const access of ['read', 'write'] as const) {
      const failure = await ctx.sessionPersistence.open(id, access).then(() => undefined, (error: unknown) => error as Error)
      expect(failure?.name).toBe('SessionFormatUnsupportedError')
      expect(failure?.message).toMatch(/written by a newer harness.*upgrade the harness/)
      expect(failure?.message).toContain(`(raw log: ${path})`)
    }
    // Listing skips the unreadable header instead of failing the whole root.
    expect(await ctx.sessionPersistence.list()).toEqual([])
  })

  it('classifies an unparsable future generation header as corruption', async () => {
    const id = brandString<SessionId>('future-malformed')
    const path = generationLogPath(root, '/work', id, 42, 'none')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '{not-json}\n')

    await expect(ctx.sessionPersistence.open(id, 'read')).rejects.toMatchObject({
      name: 'SessionPersistenceCorruptionError',
    })
  })

  it('refuses a well-shaped newer-version header at read open with the upgrade direction', async () => {
    // A header that satisfies the current shape but carries a future version:
    // stat can parse it, and the open still refuses before handing out a
    // handle whose every read would fail.
    const id = brandString<SessionId>('future-version')
    const path = generationLogPath(root, '/work', id, 42, 'none')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${JSON.stringify({ type: 'session', version: 42, id, createdAt: 1, cwd: '/work', delegationDepth: 0 })}\n`)
    const failure = await ctx.sessionPersistence.open(id, 'read').then(() => undefined, (error: unknown) => error as Error)
    expect(failure?.name).toBe('SessionFormatUnsupportedError')
    expect(failure?.message).toMatch(/upgrade the harness/)
    expect(failure?.message).toContain(`(raw log: ${path})`)
  })

  it('keeps a non-object header line a corruption, not a format refusal', async () => {
    // Valid JSON that is no object carries no version to compare, so the
    // version guard must pass it through to the corruption diagnostics.
    const id = brandString<SessionId>('scalar-header')
    const path = rawLogPath(root, '/work', id)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '42\n')
    const failure = await ctx.sessionPersistence.open(id, 'read').then(() => undefined, (error: unknown) => error as Error)
    expect(failure?.name).toBe('SessionPersistenceCorruptionError')
    expect(failure?.message).toContain('first line is not a JSON object')
    expect(failure?.message).toContain(`(raw log: ${path})`)
  })

  it.each([
    ['invalid JSON', 'not json\n', /not valid JSON/],
    ['missing header newline', '{"type":"session"}', /header-less session log/],
  ])('classifies a %s current log as corruption with its raw path', async (name, content, reason) => {
    const id = brandString<SessionId>(`corrupt-${name.replaceAll(' ', '-')}`)
    const path = rawLogPath(root, '/work', id)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)

    const failure = await ctx.sessionPersistence.open(id, 'read').then(() => undefined, (error: unknown) => error as Error)
    expect(failure?.name).toBe('SessionPersistenceCorruptionError')
    expect(failure?.message).toMatch(reason)
    expect(failure?.message).toContain(`(raw log: ${path})`)
  })

  it('names a foreign-version header by its stringified non-string id', async () => {
    // A future header's id field is as untrusted as the rest of its shape:
    // the refusal must still name the session it read, not crash on the type.
    const id = brandString<SessionId>('numeric-id')
    const path = generationLogPath(root, '/work', id, 42, 'none')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${JSON.stringify({ type: 'session', version: 42, id: 123 })}\n`)
    const failure = await ctx.sessionPersistence.open(id, 'read').then(() => undefined, (error: unknown) => error as Error)
    expect(failure?.name).toBe('SessionFormatUnsupportedError')
    expect(failure?.message).toContain('session "123" uses log format v42')
  })

  it('points a future-generation refusal at the selected raw log path', async () => {
    const m = meta('newer-format', '/work')
    const path = generationLogPath(root, m.cwd, m.id, 7, 'none')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${JSON.stringify({ ...toHeaderLine(m), version: 7 })}\n`)
    const failure = await ctx.sessionPersistence.open(m.id, 'read').then(() => undefined, (error: unknown) => error as Error)
    expect(failure?.name).toBe('SessionFormatUnsupportedError')
    expect(failure?.message).toContain(`(raw log: ${path})`)
  })

  it('serves a read open through the full log read when the header-only read races a writer', async () => {
    const m = meta('stat-race-open', '/work')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    // Simulate the race: the header-only stat sees nothing although the full
    // log is present and readable.
    vi.spyOn(ctx.sessionPersistence, 'stat').mockResolvedValue(undefined)
    const handle = await ctx.sessionPersistence.open(m.id, 'read', { signal: new AbortController().signal })
    try {
      expect(handle.header).toMatchObject({ id: m.id, cwd: '/work' })
      const read = await handle.read()
      expect(read.eventState).toBe('shared-frozen')
      expect(read.events).toEqual(oneTurnLog())
      expect(read.events.every(event => Object.isFrozen(event) && Object.isFrozen(event.data))).toBe(true)
      const reread = await handle.read()
      expect(reread.events).not.toBe(read.events)
      expect(reread.events[0]).toBe(read.events[0])
      expect((await handle.read(read.events.length)).eventState).toBe('shared-frozen')
    } finally {
      await handle.close()
    }
  })

  it('rejects a stored v0 log containing a legacy request/header-delta event', async () => {
    const m = meta('legacy-header-delta', '/legacy')
    const path = rawLogPath(root, m.cwd, m.id)
    await mkdir(sessionDir(root, m.cwd, m.id), { recursive: true })
    await writeFile(path, [
      JSON.stringify(toHeaderLine(m)),
      JSON.stringify({ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }),
      JSON.stringify({ type: 'request/header-delta', seq: SessionSeq(1), time: 2, data: { config: { model: 'legacy' } } }),
      JSON.stringify({ type: 'turn/end', seq: SessionSeq(2), time: 3, data: { turn: 1, reason: { kind: 'completed' } } }),
      '',
    ].join('\n'))

    await expect(readAll(ctx.sessionPersistence, m.id))
      .rejects.toThrow(/contains event type "request\/header-delta" \(seq 1\) unknown to this harness/)
  })

  it('rejects a stored full header carrying the legacy fallback reason', async () => {
    const m = meta('legacy-header-fallback', '/legacy')
    const path = rawLogPath(root, m.cwd, m.id)
    await mkdir(sessionDir(root, m.cwd, m.id), { recursive: true })
    await writeFile(path, [
      JSON.stringify(toHeaderLine(m)),
      JSON.stringify({ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }),
      JSON.stringify({
        type: 'request/header',
        seq: SessionSeq(1),
        time: 2,
        data: { header: { config: { provider: 'mock', model: 'legacy' } }, reason: 'fallback' },
      }),
      '',
    ].join('\n'))

    await expect(readAll(ctx.sessionPersistence, m.id))
      .rejects.toThrow(/unsupported legacy reason "fallback"/)
  })
})

describe('JsonlSessionPersistence: immutable format generations', () => {
  let ctx: Context

  beforeEach(async () => {
    root = await freshRoot()
    ctx = new Context()
    await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  })

  afterEach(async () => { await ctx.fiber.dispose() })

  it.each([3, SESSION_FORMAT_VERSION])('shares deeply frozen opaque JSON from format v%s', async (version) => {
    type NestedValue = {
      values: [null, boolean, number, string, unknown[]]
      __proto__: { leaf: number }
      constructor: { leaf: number }
    }
    const data = JSON.parse('{"nested":[[{"values":[null,true,7,"text",[]],"__proto__":{"leaf":1},"constructor":{"leaf":2}}]]}') as { nested: [[NestedValue]] }
    const header = meta(`frozen-json-v${version}`, '/work')
    const path = generationLogPath(root, header.cwd, header.id, version, 'none')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, [
      { ...toHeaderLine(header), version },
      { type: 'external/frozen-json', seq: 0, time: 1, ignorable: true, data },
    ].map(row => JSON.stringify(row) + '\n').join(''))

    const handle = await ctx.sessionPersistence.open(header.id, 'read')
    try {
      const read = await handle.read()
      expect(read.eventState).toBe('shared-frozen')
      expect(read.events).toHaveLength(1)
      const event = read.events[0] as SessionEvent
      const actual = event.data as unknown as typeof data
      const nested = actual.nested[0][0]
      expect(actual).toEqual(data)
      expect(Object.getPrototypeOf(nested)).toBe(Object.prototype)
      expect(Object.hasOwn(nested, '__proto__')).toBe(true)
      expect(Object.hasOwn(nested, 'constructor')).toBe(true)
      expect([
        event, actual, actual.nested, actual.nested[0], nested, nested.values,
        nested.values[4], nested.__proto__, nested.constructor,
      ].every(Object.isFrozen)).toBe(true)
      expect(Reflect.set(nested.__proto__, 'leaf', 9)).toBe(false)
      expect(Reflect.set(nested.constructor, 'leaf', 9)).toBe(false)
      expect(() => nested.values[4].push('changed')).toThrow(TypeError)

      const reread = await handle.read()
      expect(reread.events).not.toBe(read.events)
      expect(reread.events[0]).toBe(event)
      expect(reread.events[0]?.data).toBe(actual)
      expect(actual).toEqual(data)
    } finally {
      await handle.close()
    }
  })

  it('projects a released v0 header through stat and list without reading or mutating its body', async () => {
    const header = meta('released-v0-metadata', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    const currentPath = rawLogPath(root, header.cwd, header.id)
    const source = Buffer.from(
      `${JSON.stringify(releasedV0Header(header))}\n${releasedV1OneTurnLog().map(event => JSON.stringify(event)).join('\n')}\n`,
    )
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, source)

    readTally.enabled = true
    const formatStatus = 'migration-required'
    expect(await ctx.sessionPersistence.stat(header.id)).toMatchObject({
      header: { id: header.id, version: SESSION_FORMAT_VERSION },
      formatStatus,
    })
    const [listed] = await ctx.sessionPersistence.list()
    expect(listed?.header).toMatchObject({ id: header.id, version: SESSION_FORMAT_VERSION })
    expect(listed?.formatStatus).toBe(formatStatus)
    expect(readTally.bySuffix.get(sourcePath) ?? 0).toBe(0)
    expect(await readFile(sourcePath)).toEqual(source)
    await expect(stat(currentPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('serves a migrated v0 read without publishing at the service durability barrier', async () => {
    const header = meta('released-v0-read', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    const currentPath = rawLogPath(root, header.cwd, header.id)
    const source = Buffer.from(
      `${JSON.stringify(releasedV0Header(header))}\n${migrationOneTurnLog().map(event => JSON.stringify(event)).join('\n')}\n`,
    )
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, source)

    const restored = await readAll(ctx.sessionPersistence, header.id)
    expect(restored).toEqual({
      meta: { ...header, delegationDepth: 0 },
      events: migratedOneTurnLog(),
    })
    const userMessage = restored.events.find(event => event.type === 'user/message')
    expect(userMessage).toBeDefined()
    expect(Object.isFrozen(userMessage?.data)).toBe(true)
    const formatStatus = 'migration-required'
    expect((await ctx.sessionPersistence.stat(header.id))?.formatStatus).toBe(formatStatus)
    expect((await ctx.sessionPersistence.list()).find(item => item.header.id === header.id)?.formatStatus).toBe(formatStatus)
    expect(await readFile(sourcePath)).toEqual(source)
    await expect(readFile(currentPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(dirname(sourcePath))).filter(name => name.startsWith('session')).sort())
      .toEqual(['session.jsonl'])
  })

  it('resolves absent, current, and historical current-generation paths', async () => {
    const persistence = ctx.sessionPersistence as SessionPersistence & JsonlHandleStorage
    expect(await persistence.resolveCurrentLog(brandString<SessionId>('missing-generation'))).toBeUndefined()

    const current = meta('resolved-current', '/work')
    const currentHandle = await ctx.sessionPersistence.create(current)
    await currentHandle.flush()
    await currentHandle.close()
    await expect(persistence.resolveCurrentLog(current.id)).resolves.toBe(rawLogPath(root, current.cwd, current.id))

    const historical = meta('resolved-historical', '/work')
    const sourcePath = historicalLogPath(root, historical.cwd, historical.id)
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `${JSON.stringify(releasedV0Header(historical))}\n`)
    await expect(persistence.resolveCurrentLog(historical.id)).resolves.toBeUndefined()

    const future = meta('resolved-future', '/work')
    const futurePath = generationLogPath(root, future.cwd, future.id, SESSION_FORMAT_VERSION + 1, 'none')
    await mkdir(dirname(futurePath), { recursive: true })
    await writeFile(futurePath, `${JSON.stringify({ ...toHeaderLine(future), version: SESSION_FORMAT_VERSION + 1 })}\n`)
    await expect(persistence.resolveCurrentLog(future.id)).rejects.toMatchObject({
      name: 'SessionFormatUnsupportedError',
    })
  })

  it('singleflights concurrent historical reads and keeps service flush read-only', async () => {
    const header = meta('released-v0-source-drift', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `${JSON.stringify(releasedV0Header(header))}\n`)
    readTally.enabled = true

    const [first, second] = await Promise.all([
      ctx.sessionPersistence.open(header.id, 'read'),
      ctx.sessionPersistence.open(header.id, 'read'),
    ])
    expect((await first.read()).events).toEqual([])
    expect((await second.read()).events).toEqual([])
    expect(readTally.bySuffix.get(sourcePath)).toBe(1)
    await appendFile(sourcePath, '\n')

    await expect(ctx.sessionPersistence.flush()).resolves.toBeUndefined()
    await expect(stat(rawLogPath(root, header.cwd, header.id))).rejects.toMatchObject({ code: 'ENOENT' })
    await Promise.all([first.close(), second.close()])
    await ctx.fiber.dispose()
    ctx = new Context()
  })

  it('does not join an in-flight historical preparation for an older source revision', async () => {
    const header = meta('released-v0-revision-singleflight', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `${JSON.stringify(releasedV0Header(header))}\n`)
    const pause = pausePhysicalRead(sourcePath)
    readTally.enabled = true

    const firstOpening = ctx.sessionPersistence.open(header.id, 'read')
    await pause.entered
    await appendFile(sourcePath, `${migrationOneTurnLog().map(event => JSON.stringify(event)).join('\n')}\n`)
    const secondOpening = ctx.sessionPersistence.open(header.id, 'read')
    let tallyFailure: unknown
    try {
      await vi.waitFor(() => { expect(readTally.bySuffix.get(sourcePath)).toBe(2) })
    } catch (error: unknown) {
      tallyFailure = error
    } finally {
      pause.release()
    }

    const [first, second] = await Promise.all([firstOpening, secondOpening])
    try {
      if (tallyFailure !== undefined) throw tallyFailure
      expect((await first.read()).events).toEqual(migratedOneTurnLog())
      expect((await second.read()).events).toEqual(migratedOneTurnLog())
    } finally {
      await Promise.all([first.close(), second.close()])
    }
  })

  it('lets one historical-open caller abort without cancelling another waiter', async () => {
    const header = meta('released-v0-shared-cancellation', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `${JSON.stringify(releasedV0Header(header))}\n`)
    const pause = pausePhysicalRead(sourcePath)
    readTally.enabled = true
    const controller = new AbortController()
    const reason = new Error('first historical waiter cancelled')

    const internals = ctx.sessionPersistence as unknown as {
      migrationPreparations: Map<SessionId, { waiters: number }>
    }
    const first = ctx.sessionPersistence.open(header.id, 'read', { signal: controller.signal })
    const second = ctx.sessionPersistence.open(header.id, 'read')
    const settled = Promise.allSettled([first, second])
    try {
      await pause.entered
      // Both callers must join the preparation before either caller leaves it.
      await expect.poll(() => internals.migrationPreparations.get(header.id)?.waiters).toBe(2)
      controller.abort(reason)
      await expect(first).rejects.toBe(reason)
      pause.release()
      const handle = await second
      expect((await handle.read()).events).toEqual([])
      expect(readTally.bySuffix.get(sourcePath)).toBe(1)
    } finally {
      controller.abort(reason)
      pause.release()
      for (const result of await settled) {
        if (result.status === 'fulfilled') await result.value.close()
      }
    }
  })

  it('cancels shared historical preparation after its last waiter leaves', async () => {
    const header = meta('released-v0-last-waiter-cancellation', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `${JSON.stringify(releasedV0Header(header))}\n`)
    const pause = pausePhysicalRead(sourcePath)
    readTally.enabled = true
    const controller = new AbortController()
    const reason = 'last historical waiter cancelled'

    const opening = ctx.sessionPersistence.open(header.id, 'read', { signal: controller.signal })
    await pause.entered
    controller.abort(reason)
    await expect(opening).rejects.toMatchObject({
      message: 'session migration preparation aborted',
      cause: reason,
    })
    pause.release()
    await pause.finished
    await scheduler.yield()

    const retried = await ctx.sessionPersistence.open(header.id, 'read')
    expect((await retried.read()).events).toEqual([])
    expect(readTally.bySuffix.get(sourcePath)).toBe(2)
    await retried.close()
  })

  it.each(['read', 'write'] as const)('refuses the frozen pre-step V0 fixture on %s open without publishing a successor', async (access) => {
    const id = brandString<SessionId>('released-v0-real-shapes')
    const sourcePath = historicalLogPath(root, '/work', id)
    const currentPath = rawLogPath(root, '/work', id)
    const source = await readFile(resolve(
      'packages/session/session-persistence-jsonl/tests/fixtures/released-v0-real-shapes.jsonl',
    ))
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, source)
    const before = await stat(sourcePath, { bigint: true })

    await expect(ctx.sessionPersistence.open(id, access)).rejects.toMatchObject({
      name: 'SessionFormatUnsupportedError',
      message: expect.stringContaining('surface before first step') as unknown,
    })
    await ctx.sessionPersistence.flush()

    const after = await stat(sourcePath, { bigint: true })
    expect({ dev: after.dev, ino: after.ino, size: after.size, mtimeNs: after.mtimeNs, ctimeNs: after.ctimeNs })
      .toEqual({ dev: before.dev, ino: before.ino, size: before.size, mtimeNs: before.mtimeNs, ctimeNs: before.ctimeNs })
    expect(await readFile(sourcePath)).toEqual(source)
    await expect(readFile(currentPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(dirname(sourcePath))).filter(name => name !== 'session.lock'))
      .toEqual(['session.jsonl'])
  })

  it.each(['read', 'write'] as const)('restores canonical replacement envelopes from valid V2 chronology on %s open', async (access) => {
    const header = meta('released-v2-replacement', '/work')
    const sourcePath = generationLogPath(root, header.cwd, header.id, 2, 'none')
    const currentPath = rawLogPath(root, header.cwd, header.id)
    const message = { id: 'original', role: 'user', content: [{ type: 'text', text: 'question' }], source: { kind: 'user' } }
    const source = Buffer.from([
      JSON.stringify({ ...toHeaderLine(header), version: 2 }),
      ...[
        { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
        { type: 'step/start', seq: 1, time: 2, data: { turn: 1, step: 1 } },
        { type: 'user/message', seq: 2, time: 3, data: message, surfaceOp: 'append' },
        { type: 'user/message', seq: 3, time: 4, data: { ...message, id: 'summary' }, surfaceOp: { op: 'replace', start: 2, end: 2 }, sourceEventSeqs: [2] },
        { type: 'step/end', seq: 4, time: 5, data: { turn: 1, step: 1 } },
        { type: 'turn/end', seq: 5, time: 6, data: { turn: 1, reason: { kind: 'completed' } } },
      ].map(event => JSON.stringify(event)),
      '',
    ].join('\n'))
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, source)
    const handle = await ctx.sessionPersistence.open(header.id, access)
    try {
      const restored = await handle.read()
      expect(restored.events[2]).toMatchObject({ type: 'system/message', surfaceOp: 'append' })
      expect(restored.events[4]).toMatchObject({
        type: 'user/message', seq: 4,
        surfaceOp: { op: 'replace', startSeq: 3, endSeq: 3 }, sourceEventSeqs: [3],
      })
      expect(restored.events[4]?.surfaceOp).not.toHaveProperty('start')
      expect(restored.events[4]?.surfaceOp).not.toHaveProperty('end')
      await ctx.sessionPersistence.flush()
      if (access === 'write') {
        const published = scanLog(await readFile(currentPath))
        expect(published.events).toEqual(restored.events)
      } else {
        await expect(readFile(currentPath)).rejects.toMatchObject({ code: 'ENOENT' })
      }
      const formatStatus = access === 'write' ? 'current' : 'migration-required'
      expect((await ctx.sessionPersistence.stat(header.id))?.formatStatus).toBe(formatStatus)
      expect((await ctx.sessionPersistence.list()).find(item => item.header.id === header.id)?.formatStatus).toBe(formatStatus)
      expect(await readFile(sourcePath)).toEqual(source)
    } finally {
      await handle.close()
    }
  })

  it('reads v1 packed chunk rows without publishing or changing the source', async () => {
    const header = meta('released-v1-read', '/work')
    const sourcePath = generationLogPath(root, header.cwd, header.id, 1, 'none')
    const currentPath = rawLogPath(root, header.cwd, header.id)
    const source = Buffer.from(releasedV1PackedPhysicalLog(header))
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, source)

    const restored = await readAll(ctx.sessionPersistence, header.id)
    expect(restored.meta).toEqual({ ...header, delegationDepth: 0 })
    expect(restored.events.map(event => event.type)).toEqual([
      'turn/start', 'step/start', 'system/message', 'user/message', 'assistant/message', 'step/end', 'turn/end',
    ])
    expect(restored.events.find(event => event.type === 'assistant/message'))
      .toMatchObject({ data: { message: { content: [{ type: 'text', text: 'hello' }] } } })

    expect(await readFile(sourcePath)).toEqual(source)
    await expect(readFile(currentPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(dirname(sourcePath))).filter(name => name.startsWith('session')).sort())
      .toEqual(['session.v1.jsonl'])
  })

  it('selects v1 from a v0/v1 directory, then the current generation from the retained three-generation set', async () => {
    const header = meta('mixed-generation-read', '/work')
    const directory = sessionDir(root, header.cwd, header.id)
    const v0Path = historicalLogPath(root, header.cwd, header.id)
    const v1Path = generationLogPath(root, header.cwd, header.id, 1, 'none')
    const currentPath = rawLogPath(root, header.cwd, header.id)
    await mkdir(directory, { recursive: true })
    await writeFile(v0Path, `${JSON.stringify(releasedV0Header(header))}\n`)
    await writeFile(v1Path, releasedV1PackedPhysicalLog(header))

    const migrated = await readAll(ctx.sessionPersistence, header.id)
    expect(migrated.events.map(event => event.type)).toContain('assistant/message')
    const writer = await ctx.sessionPersistence.open(header.id, 'write')
    await writer.close()
    expect((await readdir(directory)).filter(name => name.startsWith('session')).sort())
      .toEqual(process.platform === 'win32'
        ? ['session.jsonl', 'session.v1.jsonl', `session.v${SESSION_FORMAT_VERSION}.jsonl`]
        : ['session.jsonl', 'session.lock', 'session.v1.jsonl', `session.v${SESSION_FORMAT_VERSION}.jsonl`])

    await writeFile(v0Path, 'corrupt lower v0\n')
    await writeFile(v1Path, 'corrupt lower v1\n')
    await expect(readAll(ctx.sessionPersistence, header.id)).resolves.toEqual(migrated)
    expect(await readFile(currentPath, 'utf8')).toContain(`"version":${SESSION_FORMAT_VERSION}`)
  })

  it('does not publish a historical generation through handle storage resolution', async () => {
    const header = meta('released-v0-handle-read', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    const currentPath = rawLogPath(root, header.cwd, header.id)
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `${JSON.stringify(releasedV0Header(header))}\n`)
    const persistence = ctx.sessionPersistence as SessionPersistence & JsonlHandleStorage

    await expect(persistence.resolveCurrentLog(header.id, new AbortController().signal)).resolves.toBeUndefined()
    expect(await readFile(sourcePath, 'utf8')).toBe(`${JSON.stringify(releasedV0Header(header))}\n`)
    await expect(readFile(currentPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('opens the migrated successor for append while retaining the historical source', async () => {
    const header = meta('released-v0-write', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    const source = Buffer.from(
      `${JSON.stringify(releasedV0Header(header))}\n${migrationOneTurnLog().map(event => JSON.stringify(event)).join('\n')}\n`,
    )
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, source)
    const suffix: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(7), time: 9, data: { turn: 2 } },
      { type: 'turn/end', seq: SessionSeq(8), time: 10, data: { turn: 2, reason: { kind: 'completed' } } },
    ]

    await appendBatch(ctx.sessionPersistence, header.id, suffix)

    expect(await readFile(sourcePath)).toEqual(source)
    expect((await readAll(ctx.sessionPersistence, header.id)).events).toEqual([
      ...migratedOneTurnLog(),
      ...suffix,
    ])
  })

  it('switches an existing prepared read handle to the published append tail', async () => {
    const header = meta('released-v0-read-handoff', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(
      sourcePath,
      `${JSON.stringify(releasedV0Header(header))}\n${migrationOneTurnLog().map(event => JSON.stringify(event)).join('\n')}\n`,
    )
    const reader = await ctx.sessionPersistence.open(header.id, 'read')
    const suffix: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(7), time: 9, data: { turn: 2 } },
      { type: 'turn/end', seq: SessionSeq(8), time: 10, data: { turn: 2, reason: { kind: 'completed' } } },
    ]
    try {
      expect((await reader.read()).events).toEqual(migratedOneTurnLog())
      await appendBatch(ctx.sessionPersistence, header.id, suffix)
      expect((await reader.read()).events).toEqual([...migratedOneTurnLog(), ...suffix])
    } finally {
      await reader.close()
    }
  })

  it('fails a stale prepared publication once and re-prepares on the next write open', async () => {
    const header = meta('released-v0-write-source-drift', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    const currentPath = rawLogPath(root, header.cwd, header.id)
    const source = `${JSON.stringify(releasedV0Header(header))}\n`
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, source)
    await readAll(ctx.sessionPersistence, header.id)
    vi.spyOn(scheduler, 'yield').mockImplementationOnce(async () => {
      await appendFile(sourcePath, '\n')
    })

    await expect(ctx.sessionPersistence.open(header.id, 'write'))
      .rejects.toBeInstanceOf(JsonlGenerationSourceChangedError)
    await expect(readFile(currentPath)).rejects.toMatchObject({ code: 'ENOENT' })

    const writer = await ctx.sessionPersistence.open(header.id, 'write')
    await writer.close()
    expect(await readFile(sourcePath, 'utf8')).toBe(`${source}\n`)
    expect(await readFile(currentPath, 'utf8')).toContain(`"version":${SESSION_FORMAT_VERSION}`)
  })

  it('finishes publication before rejecting a write open cancelled during publication', async () => {
    const header = meta('released-v0-publication-cancellation', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    const currentPath = rawLogPath(root, header.cwd, header.id)
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `${JSON.stringify(releasedV0Header(header))}\n`)
    await readAll(ctx.sessionPersistence, header.id)
    const controller = new AbortController()
    const reason = new Error('write open cancelled during publication')
    vi.spyOn(scheduler, 'yield').mockImplementationOnce(async () => { controller.abort(reason) })

    await expect(ctx.sessionPersistence.open(header.id, 'write', { signal: controller.signal }))
      .rejects.toBe(reason)
    expect(await readFile(currentPath, 'utf8')).toContain(`"version":${SESSION_FORMAT_VERSION}`)
    const writer = await ctx.sessionPersistence.open(header.id, 'write')
    await writer.close()
  })

  it('treats a historical generation as an existing id at create', async () => {
    const header = meta('released-v0-collision', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `${JSON.stringify(releasedV0Header(header))}\n`)

    await expect(ctx.sessionPersistence.create(header)).rejects.toMatchObject({
      name: 'SessionAlreadyExistsError',
    })
  })

  it('materializes a seeded current header at its exact inherited cut', async () => {
    const header: SessionHeader = {
      ...meta('seeded-current', '/work'),
      parentSession: brandString<SessionId>('seed-parent'),
      isSeeded: true,
      origin: 'subagent',
    }
    const handle = await ctx.sessionPersistence.create(header, {
      inheritedEventCount: SessionLogOffset(0),
    })
    expect(handle.inheritedEventCount).toBe(SessionLogOffset(0))
    await handle.append([{
      type: 'session/end-seed', seq: SessionSeq(0), time: 1, data: { inherited: true },
    }])
    await handle.flush()
    await handle.close()

    const rows = (await readFile(rawLogPath(root, header.cwd, header.id), 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>)
    expect(rows[0]).toMatchObject({ version: SESSION_FORMAT_VERSION, isSeeded: true })
    expect(rows[1]).toMatchObject({ type: 'session/end-seed', seq: 0, data: { inherited: true } })
    expect(await ctx.sessionPersistence.stat(header.id)).toMatchObject({
      header: { parentSession: header.parentSession, origin: 'subagent' },
    })
  })

  it('reports format metadata from the highest physical generation without body reads', async () => {
    const header = meta('metadata-highest', '/work')
    readTally.enabled = true
    for (const version of [0, 3, SESSION_FORMAT_VERSION]) {
      const path = generationLogPath(root, header.cwd, header.id, version, 'none')
      await mkdir(dirname(path), { recursive: true })
      const physical = version === 0 ? releasedV0Header(header) : { ...toHeaderLine(header), version }
      await writeFile(path, `${JSON.stringify(physical)}\n`)
      const formatStatus = version === SESSION_FORMAT_VERSION ? 'current' : 'migration-required'
      expect(await ctx.sessionPersistence.stat(header.id)).toMatchObject({
        header: { version: SESSION_FORMAT_VERSION },
        formatStatus,
        location: { kind: 'jsonl', path },
      })
      const [listed] = await ctx.sessionPersistence.list()
      expect(listed?.formatStatus).toBe(formatStatus)
      expect(listed?.location).toEqual({ kind: 'jsonl', path })
      expect(readTally.bySuffix.size).toBe(0)
    }
  })


  it('reports the selected compressed artifact path in stat and list metadata', async () => {
    const compressedRoot = await freshRoot()
    const compressed = new Context()
    try {
      await compressed.plugin(JsonlSessionPersistence, { root: compressedRoot, compression: 'zstd' })
      const header = meta('zstd-location', '/work')
      const handle = await compressed.sessionPersistence.create(header)
      await handle.append(oneTurnLog())
      await handle.flush()
      await handle.close()
      const path = logPath(compressedRoot, header.cwd, header.id, 'zstd')
      expect((await compressed.sessionPersistence.stat(header.id))?.location)
        .toEqual({ kind: 'jsonl', path })
      const [listed] = await compressed.sessionPersistence.list()
      expect(listed?.location).toEqual({ kind: 'jsonl', path })
    } finally {
      await compressed.fiber.dispose()
    }
  })

  it('selects a retained future generation above readable historical bytes', async () => {
    const header = meta('future-wins', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    const futurePath = generationLogPath(root, header.cwd, header.id, SESSION_FORMAT_VERSION + 1, 'none')
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `${JSON.stringify(releasedV0Header(header))}\n`)
    await writeFile(futurePath, `${JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION + 1, id: header.id })}\n`)

    await expect(ctx.sessionPersistence.open(header.id, 'read')).rejects.toMatchObject({
      name: 'SessionFormatUnsupportedError',
    })
    await expect(ctx.sessionPersistence.stat(header.id)).rejects.toMatchObject({ name: 'SessionFormatUnsupportedError' })
    expect(await ctx.sessionPersistence.list()).toEqual([])
    expect(await readFile(sourcePath, 'utf8')).toBe(`${JSON.stringify(releasedV0Header(header))}\n`)
    await expect(stat(rawLogPath(root, header.cwd, header.id))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses a selected generation whose filename and header versions disagree', async () => {
    const header = meta('generation-header-mismatch', '/work')
    const sourcePath = generationLogPath(root, header.cwd, header.id, 3, 'none')
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `${JSON.stringify({ ...releasedV0Header(header), version: 2 })}\n`)

    await expect(ctx.sessionPersistence.stat(header.id))
      .rejects.toThrow(/filename identifies v3.*header identifies v2/)
  })

  it('refuses a malformed historical header before migration reads its rows', async () => {
    const header = meta('malformed-v0-header', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `${JSON.stringify({ version: 0, id: header.id })}\n`)

    await expect(ctx.sessionPersistence.open(header.id, 'read'))
      .rejects.toThrow(/released v0 physical header lacks required member "type"/)
  })

  it('tracks a disappearing corpus member and propagates its storage faults in historical revisions', async () => {
    const parent = meta('corpus-revision-parent', '/work')
    const child = meta('corpus-revision-child', '/work')
    for (const header of [parent, child]) {
      const path = historicalLogPath(root, header.cwd, header.id)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, `${JSON.stringify(releasedV0Header(header))}\n`)
    }
    const present = await ctx.sessionPersistence.stat(parent.id)
    statFailure.path = historicalLogPath(root, child.cwd, child.id)
    statFailure.error = Object.assign(new Error('member disappeared'), { code: 'ENOENT' })
    const missing = await ctx.sessionPersistence.stat(parent.id)
    expect(missing).toBeDefined()
    expect(missing?.revision).not.toBe(present?.revision)
    expect((await ctx.sessionPersistence.stat(parent.id))?.revision).toBe(missing?.revision)
    statFailure.error = Object.assign(new Error('member denied'), { code: 'EACCES' })
    await expect(ctx.sessionPersistence.stat(parent.id)).rejects.toBe(statFailure.error)
  })

  it('surfaces source-read storage faults and aborts unwrapped during migration', async () => {
    const header = meta('source-read-fault', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `${JSON.stringify(releasedV0Header(header))}\n`)
    statFailure.path = sourcePath
    statFailure.error = Object.assign(new Error('EACCES: denied'), { code: 'EACCES' })
    await expect(ctx.sessionPersistence.open(header.id, 'read')).rejects.toMatchObject({ code: 'EACCES' })
    statFailure.error = new DOMException('source read aborted', 'AbortError')
    await expect(ctx.sessionPersistence.open(header.id, 'read')).rejects.toMatchObject({ name: 'AbortError' })
    statFailure.error = undefined
    readFailure.path = sourcePath
    readFailure.error = new DOMException('source read failed', 'InvalidStateError')
    await expect(ctx.sessionPersistence.open(header.id, 'read')).rejects.toMatchObject({
      name: 'SessionPersistenceCorruptionError',
    })
  })

  it('selects the highest opposite-encoding generation for its refusal', async () => {
    const header = meta('opposite-generations', '/work')
    const dir = sessionDir(root, header.cwd, header.id)
    await mkdir(dir, { recursive: true })
    await writeFile(generationLogPath(root, header.cwd, header.id, 2, 'zstd'), 'older')
    const highest = generationLogPath(root, header.cwd, header.id, 4, 'zstd')
    await writeFile(highest, 'newer')

    await expect(ctx.sessionPersistence.list()).rejects.toThrow(JSON.stringify(highest))
  })

  it('propagates a non-ENOENT opposite-generation scan failure during materialization', async () => {
    const header = meta('opposite-generation-scan-failure', '/work')
    const handle = await ctx.sessionPersistence.create(header)
    const failure = Object.assign(new Error('opposite-generation scan denied'), { code: 'EACCES' })
    readdirFailure.path = sessionDir(root, header.cwd, header.id)
    readdirFailure.error = failure

    try {
      await expect(handle.flush()).rejects.toBe(failure)
    } finally {
      await handle.close()
    }
  })

  it('surfaces a file occupying the targeted Session-directory path', async () => {
    const header = meta('blocked-generation-directory', '/work')
    const dir = sessionDir(root, header.cwd, header.id)
    await mkdir(dirname(dir), { recursive: true })
    await writeFile(dir, 'not a directory')

    await expect(ctx.sessionPersistence.open(header.id, 'read')).rejects.toMatchObject({
      code: 'ENOTDIR',
    })
  })

  it('leaves v0 unchanged when migration policy refuses an unknown event', async () => {
    const header = meta('released-v0-refusal', '/work')
    const sourcePath = historicalLogPath(root, header.cwd, header.id)
    const source = Buffer.from([
      JSON.stringify(releasedV0Header(header)),
      JSON.stringify({ type: 'external/info', seq: 0, time: 1, data: {}, ignorable: true }),
      '',
    ].join('\n'))
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, source)

    const failure = await ctx.sessionPersistence.open(header.id, 'read')
      .then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).name).toBe('SessionFormatUnsupportedError')
    expect((failure as Error).message).toContain('unknown historical event type "external/info" at seq 0')
    expect(await readFile(sourcePath)).toEqual(source)
    await expect(stat(rawLogPath(root, header.cwd, header.id))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('attaches the current path when a direct handle read finds a foreign header', async () => {
    const header = meta('foreign-direct-read', '/work')
    const path = rawLogPath(root, header.cwd, header.id)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${JSON.stringify({
      ...toHeaderLine(header), version: SESSION_FORMAT_VERSION + 1,
    })}\n`)
    const storage = ctx.sessionPersistence as unknown as {
      readStoredLog(path: string, expectedId: SessionId, signal?: AbortSignal): Promise<unknown>
    }

    const failure = await storage.readStoredLog(path, header.id)
      .then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).name).toBe('SessionFormatUnsupportedError')
    expect((failure as Error).message).toContain(`(raw log: ${path})`)
  })

  it('refuses a current Zstandard path without a complete header frame', async () => {
    const compressedRoot = await freshRoot()
    const compressed = new Context()
    await compressed.plugin(JsonlSessionPersistence, { root: compressedRoot, compression: 'zstd' })
    const header = meta('empty-zstd-generation', '/work')
    const path = logPath(compressedRoot, header.cwd, header.id, 'zstd')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '')
    const storage = compressed.sessionPersistence as unknown as {
      readStoredLog(path: string, expectedId: SessionId, signal?: AbortSignal): Promise<unknown>
    }
    try {
      await expect(storage.readStoredLog(path, header.id))
        .rejects.toThrow(/empty or header-less Zstandard session log/)
    } finally {
      await compressed.fiber.dispose()
    }
  })
})

describe('JsonlSessionPersistence: durability and crash semantics', () => {
  let ctx: Context
  beforeEach(async () => {
    root = await freshRoot()
    ctx = new Context()
    await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  })
  afterEach(async () => { await ctx.fiber.dispose() })

  it('lazy materialization: create() writes no file until the first append', async () => {
    const m = meta('lazy', '/work')
    const handle = await ctx.sessionPersistence.create(m)
    expect((await handle.read()).eventState).toBe('detached')
    // create() materializes no file before the first append — while the
    // created session is already visible to this process.
    const dir = sessionDir(root, '/work', m.id)
    await expect(stat(rawLogPath(root, '/work', m.id))).rejects.toThrow()
    const pending = await ctx.sessionPersistence.stat(m.id)
    const pendingRows = await ctx.sessionPersistence.list()
    expect(pendingRows.map(s => s.header.id)).toContain(m.id)
    expect(pending?.sizeBytes).toBeUndefined()
    expect(pending?.formatStatus).toBeUndefined()
    expect(pending?.location).toBeUndefined()
    expect(pendingRows.find(s => s.header.id === m.id)?.formatStatus).toBeUndefined()
    expect(pendingRows.find(s => s.header.id === m.id)?.location).toBeUndefined()

    await handle.append(oneTurnLog())
    expect((await stat(dir)).isDirectory()).toBe(true)
    expect((await stat(rawLogPath(root, '/work', m.id))).isFile()).toBe(true)
    const materializedPath = rawLogPath(root, '/work', m.id)
    expect((await ctx.sessionPersistence.list()).map(s => s.header.id)).toContain(m.id)
    expect(await ctx.sessionPersistence.stat(m.id)).toMatchObject({
      formatStatus: 'current',
      location: { kind: 'jsonl', path: materializedPath },
    })
    expect((await ctx.sessionPersistence.list()).find(s => s.header.id === m.id)?.location)
      .toEqual({ kind: 'jsonl', path: materializedPath })
    await handle.close()
  })

  it('flush materializes an explicitly durable empty session without an event row', async () => {
    const m = meta('durable-empty', '/work')
    const handle = await ctx.sessionPersistence.create(m)
    await handle.flush()
    await handle.close()

    expect(await readFile(rawLogPath(root, '/work', m.id), 'utf8')).toBe(`${JSON.stringify(toHeaderLine(m))}\n`)
    const reader = await ctx.sessionPersistence.open(m.id, 'read')
    const read = await reader.read()
    expect(read).toEqual({ eventState: 'shared-frozen', events: [] })
    await reader.close()
  })

  it('close drains a routed event that arrives while it waits for an in-flight append', async () => {
    const m = meta('late-closer', '/work')
    const handle = await ctx.sessionPersistence.create(m) as JsonlSessionHandle
    const service = ctx.sessionPersistence as unknown as {
      persistBatch: (...args: [SessionHeader, readonly SessionEvent[], boolean]) => Promise<void>
    }
    const original = service.persistBatch.bind(service)
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    vi.spyOn(service, 'persistBatch').mockImplementationOnce(async (...args) => {
      entered.resolve(undefined)
      await gate.promise
      return original(...args)
    })

    const [start, ...rest] = oneTurnLog()
    const inflight = handle.append([start!])
    // The append is in flight (inside the gated storage write) before close
    // starts, so close waits on the chain rather than refusing the append.
    await entered.promise
    const closing = handle.close()
    // A concurrently unwinding producer routes more events while close waits
    // on the blocked chain; the close loop must still drain them.
    for (const event of rest) handle.enqueueLive(event, () => {})
    gate.resolve(undefined)
    await inflight
    await closing

    const reopened = new Context()
    await reopened.plugin(JsonlSessionPersistence, { root, compression: 'none' })
    await expect(readAll(reopened.sessionPersistence, m.id))
      .resolves.toMatchObject({ events: oneTurnLog() })
    await reopened.fiber.dispose()
  })

  it('service flush skips a write claim whose handle is still opening', async () => {
    const m = meta('opening-claim', '/work')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const service = ctx.sessionPersistence as unknown as {
      requireStoredLog: (
        id: SessionId,
        signal?: AbortSignal,
        resolved?: unknown,
      ) => Promise<unknown>
    }
    const original = service.requireStoredLog.bind(service)
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    vi.spyOn(service, 'requireStoredLog').mockImplementationOnce(async (...args) => {
      entered.resolve(undefined)
      await gate.promise
      return original(...args)
    })

    const opening = ctx.sessionPersistence.open(m.id, 'write')
    await entered.promise
    // The claim exists but its handle is still constructing: nothing routes
    // to it yet, so the barrier has nothing to flush there.
    await ctx.sessionPersistence.flush()
    gate.resolve(undefined)
    await (await opening).close()
  })

  it('stat and list carry the physical artifact size once materialized', async () => {
    const m = meta('sized', '/work')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const size = (await stat(rawLogPath(root, '/work', m.id))).size
    expect((await ctx.sessionPersistence.stat(m.id))?.sizeBytes).toBe(size)
    expect((await ctx.sessionPersistence.list()).find(s => s.header.id === m.id)?.sizeBytes).toBe(size)
  })

  it('binds revisions to the physical artifact identity', async () => {
    const m = meta('revision-source')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const revision = (await ctx.sessionPersistence.stat(m.id))?.revision

    // A fresh backend over the SAME root reports the same revision…
    const reopenedCtx = new Context()
    await reopenedCtx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
    expect((await reopenedCtx.sessionPersistence.stat(m.id))?.revision).toBe(revision)

    // …while an identical log in a DIFFERENT root is a different source.
    const otherRoot = await freshRoot()
    const otherCtx = new Context()
    await otherCtx.plugin(JsonlSessionPersistence, { root: otherRoot, compression: 'none' })
    await writeLog(otherCtx.sessionPersistence, m, oneTurnLog())
    expect((await otherCtx.sessionPersistence.stat(m.id))?.revision).not.toBe(revision)

    await reopenedCtx.fiber.dispose()
    await otherCtx.fiber.dispose()
  })





  it('an unchanged cold log parses once across an observe-then-resume handoff', async () => {
    const m = meta('memo-handoff', '/work')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const path = rawLogPath(root, '/work', m.id)
    readTally.enabled = true

    // The observation's read parses the artifact...
    expect((await readAll(ctx.sessionPersistence, m.id)).events).toEqual(oneTurnLog())
    expect(readTally.bySuffix.get(path)).toBe(1)
    // ...and the immediate write-open (resume) reuses the parsed log through
    // the revision guard instead of re-reading the file.
    const writer = await ctx.sessionPersistence.open(m.id, 'write')
    expect((await writer.read()).events.length).toBe(oneTurnLog().length)
    expect(readTally.bySuffix.get(path)).toBe(1)

    // A local append invalidates the memo: the next cold read re-parses and
    // observes the appended suffix.
    await writer.append([
      { type: 'turn/start', seq: SessionSeq(6), time: 9, data: { turn: 2 } },
      { type: 'turn/end', seq: SessionSeq(7), time: 10, data: { turn: 2, reason: { kind: 'completed' } } },
    ] as SessionEvent[])
    await writer.close()
    expect((await readAll(ctx.sessionPersistence, m.id)).events.map(e => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(readTally.bySuffix.get(path)).toBe(2)
  })

  it('a foreign write misses the memo through the revision guard', async () => {
    const m = meta('memo-foreign', '/work')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const path = rawLogPath(root, '/work', m.id)
    await readAll(ctx.sessionPersistence, m.id)

    // Another backend instance over the same root appends behind this one's memo.
    const foreign = new Context()
    await foreign.plugin(JsonlSessionPersistence, { root, compression: 'none' })
    const writer = await foreign.sessionPersistence.open(m.id, 'write')
    await writer.append([
      { type: 'turn/start', seq: SessionSeq(6), time: 9, data: { turn: 2 } },
      { type: 'turn/end', seq: SessionSeq(7), time: 10, data: { turn: 2, reason: { kind: 'completed' } } },
    ] as SessionEvent[])
    await writer.close()
    await foreign.fiber.dispose()

    readTally.enabled = true
    expect((await readAll(ctx.sessionPersistence, m.id)).events.map(e => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(readTally.bySuffix.get(path)).toBe(1)
  })

  it('the cold-log memo keeps only the handoff window and evicts the oldest id', async () => {
    const first = meta('memo-evict-a', '/work')
    const second = meta('memo-evict-b', '/work')
    const third = meta('memo-evict-c', '/work')
    for (const m of [first, second, third]) await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    readTally.enabled = true

    await readAll(ctx.sessionPersistence, first.id)
    await readAll(ctx.sessionPersistence, second.id)
    await readAll(ctx.sessionPersistence, third.id) // evicts the first id
    await readAll(ctx.sessionPersistence, third.id) // still memoized
    await readAll(ctx.sessionPersistence, first.id) // re-parses after eviction
    expect(readTally.bySuffix.get(rawLogPath(root, '/work', first.id))).toBe(2)
    expect(readTally.bySuffix.get(rawLogPath(root, '/work', third.id))).toBe(1)
  })

  it('a handle read retries once when the file revision changes during the read', async () => {
    const m = meta('read-revision-race', '/work')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const handle = await ctx.sessionPersistence.open(m.id, 'read')
    try {
      const internals = ctx.sessionPersistence as unknown as { coldLogMemo: Map<SessionId, unknown> }
      internals.coldLogMemo.clear()
      statRace.path = rawLogPath(root, '/work', m.id)
      expect((await handle.read()).events).toEqual(oneTurnLog())
      // The memo probe, the initial identity, the mismatching post-read stat
      // (reused as the retry's pre-read identity), and the retry's matching
      // post-read stat.
      expect(statRace.reads).toBe(4)
    } finally {
      statRace.path = undefined
      await handle.close()
    }
  })

  it('a continuously churning revision yields the committed prefix instead of looping', async () => {
    const m = meta('read-revision-churn', '/work')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const handle = await ctx.sessionPersistence.open(m.id, 'read')
    try {
      const internals = ctx.sessionPersistence as unknown as { coldLogMemo: Map<SessionId, unknown> }
      internals.coldLogMemo.clear()
      statRace.mode = 'churn'
      statRace.path = rawLogPath(root, '/work', m.id)
      // Every stat disagrees, so the bounded read stops after one retry and
      // serves the retry's pre-read committed prefix — here the whole log.
      // Four stats: the memo probe, the initial identity, and one mismatching
      // post-read stat per bounded attempt.
      expect((await handle.read()).events).toEqual(oneTurnLog())
      expect(statRace.reads).toBe(4)
    } finally {
      statRace.path = undefined
      await handle.close()
    }
  })

  it('appends on reopen extend the same artifact and a fork materializes its own', async () => {
    const parent = meta('location-parent', '/work')
    await writeLog(ctx.sessionPersistence, parent, oneTurnLog())
    const parentPath = rawLogPath(root, '/work', parent.id)
    const sizeBefore = (await stat(parentPath)).size

    const loaded = await readAll(ctx.sessionPersistence, parent.id)
    const writer = await ctx.sessionPersistence.open(parent.id, 'write')
    await writer.append([
      { type: 'turn/start', seq: SessionSeq(6), time: 9, data: { turn: 2 } },
      { type: 'turn/end', seq: SessionSeq(7), time: 10, data: { turn: 2, reason: { kind: 'completed' } } },
    ] as SessionEvent[])
    await writer.close()
    // The resume-side append extended the same physical artifact.
    expect((await stat(parentPath)).size).toBeGreaterThan(sizeBefore)

    const child: SessionHeader = {
      ...loaded.meta,
      id: brandString<SessionId>('location-child'),
      parentSession: parent.id,
      isSeeded: true,
    }
    const childHandle = await ctx.sessionPersistence.create(child, {
      inheritedEventCount: SessionLogOffset(loaded.events.length),
    })
    await childHandle.append([
      ...loaded.events,
      {
        type: 'session/end-seed',
        seq: SessionSeq(loaded.events.length),
        time: loaded.events.at(-1)?.time ?? 1,
        data: { inherited: true },
      },
    ])
    await childHandle.close()
    const childPath = rawLogPath(root, '/work', child.id)
    expect(childPath).not.toBe(parentPath)
    expect((await stat(childPath)).isFile()).toBe(true)
  })

  it('round-trip is byte-identical including nested Assistant stream records', async () => {
    const m = meta('chunks')
    const log: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      { type: 'step/start', seq: SessionSeq(1), time: 2, data: { turn: 1, step: 1 } },
      { type: 'assistant/message', seq: SessionSeq(2), time: 5, data: {
        turn: 1, step: 1,
        message: createMessage({
          role: 'assistant',
          content: [{ type: 'text', text: 'hello' }],
          source: {
            kind: 'model',
            ...{ provider: 'mock', model: 'mock' },
          },
        }),
        stream: [
          { type: 'text-chunks', time0: 3, index: 0, dt: [1], texts: ['he', 'llo'] },
          { type: 'chunk', time: 5, chunk: { type: 'finish', reason: { kind: 'stop' } } },
        ],
      }, surfaceOp: 'append' },
      { type: 'step/end', seq: SessionSeq(3), time: 6, data: { turn: 1, step: 1 } },
      { type: 'turn/end', seq: SessionSeq(4), time: 7, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    await writeLog(ctx.sessionPersistence, m, log)
    const loaded = await readAll(ctx.sessionPersistence, m.id)
    expect(loaded.events).toEqual(log)
  })

  it('a torn crash tail is served as the committed prefix and repaired only by the write path', async () => {
    const m = meta('crash', '/proj')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog()) // seqs 0..5
    const path = rawLogPath(root, '/proj', m.id)
    const committed = await readFile(path)
    // A crash mid-second-turn: two complete uncommitted lines plus a torn
    // fragment with no newline.
    const tail = [
      JSON.stringify({ type: 'turn/start', seq: SessionSeq(6), time: 8, data: { turn: 2 } }),
      JSON.stringify({ type: 'step/start', seq: SessionSeq(7), time: 9, data: { turn: 2, step: 1 } }),
      '{"type":"assistant/chunk","seq":8,"ti', // truncated partial line (no newline)
    ].join('\n')
    await writeFile(path, tail, { flag: 'a' })

    // A reader serves the valid contiguous prefix — the complete tail lines
    // ARE committed reads, the torn fragment never is — without repairing.
    const loaded = await readAll(ctx.sessionPersistence, m.id)
    expect(loaded.events.map(e => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(await readFile(path)).toEqual(Buffer.concat([committed, Buffer.from(tail)]))

    // The write path truncates the torn fragment durably before its first
    // append, preserving every committed byte before it.
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    await appendBatch(ctx.sessionPersistence, m.id, [
      { type: 'step/end', seq: SessionSeq(8), time: 10, data: { turn: 2, step: 1 } },
      { type: 'turn/end', seq: SessionSeq(9), time: 11, data: { turn: 2, reason: { kind: 'interrupted' } } },
    ])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('recovered from a torn tail'))
    const repaired = await readFile(path, 'utf8')
    expect(repaired.startsWith(committed.toString('utf8'))).toBe(true)
    expect(repaired).not.toContain('assistant/chunk')
    const reloaded = await readAll(ctx.sessionPersistence, m.id)
    expect(reloaded.events.map(e => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('a stored open turn is served as stored, with no synthetic closers', async () => {
    // Logical repair (closing an interrupted turn) is a resume concern; the
    // storage seam returns exactly the committed events.
    const m = meta('open-turn', '/h')
    await writeLog(ctx.sessionPersistence, m, [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
    ])
    const { events } = await readAll(ctx.sessionPersistence, m.id)
    expect(events.map(e => e.type)).toEqual(['turn/start'])
  })

  it('a failed appendLines truncates partial bytes so a retry has no seq gap', async () => {
    const m = meta('truncate-retry')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog()) // materialized, seqs 0..5
    const sizeBefore = (await stat(rawLogPath(root, undefined, m.id))).size

    const handle = await ctx.sessionPersistence.open(m.id, 'write')
    try {
      // Force the NEXT fsync (inside appendLines) to fail once, AFTER writeFile
      // has already put bytes on disk — simulating an ENOSPC/fsync error
      // mid-append. The recovery truncate() also fsyncs, so allow that one.
      const probe = await (await import('node:fs/promises')).open(rawLogPath(root, undefined, m.id), 'r')
      const proto = Object.getPrototypeOf(probe) as { sync: () => Promise<void> }
      await probe.close()
      const realSync = proto.sync
      let failed = false
      const spy = vi.spyOn(proto, 'sync').mockImplementation(async function (this: unknown) {
        if (!failed) { failed = true; throw new Error('simulated fsync ENOSPC') }
        return realSync.call(this)
      })

      const turn2: SessionEvent[] = [
        { type: 'turn/start', seq: SessionSeq(6), time: 9, data: { turn: 2 } },
        { type: 'turn/end', seq: SessionSeq(7), time: 10, data: { turn: 2, reason: { kind: 'completed' } } },
      ]
      // The append rejects, but the partial bytes are truncated back: the file
      // is its pre-append size and the handle cursor is unchanged.
      await expect(handle.append(turn2)).rejects.toThrow(/ENOSPC/)
      expect((await stat(rawLogPath(root, undefined, m.id))).size).toBe(sizeBefore)
      spy.mockRestore()

      // The retry now succeeds with NO seq gap — the log is contiguous 0..7.
      await handle.append(turn2)
      expect((await handle.read()).events.map(e => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    } finally {
      await handle.close()
    }
  })

  it('reports both the append failure and a failed rollback', async () => {
    const m = meta('rollback-failure')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())

    const path = rawLogPath(root, undefined, m.id)
    const probe = await (await import('node:fs/promises')).open(path, 'r')
    const proto = Object.getPrototypeOf(probe) as { sync: () => Promise<void> }
    await probe.close()
    const realSync = proto.sync
    let failed = false
    const syncSpy = vi.spyOn(proto, 'sync').mockImplementation(async function (this: unknown) {
      if (!failed) { failed = true; throw new Error('simulated append fsync failure') }
      return realSync.call(this)
    })
    const backend = ctx.sessionPersistence as unknown as {
      rollbackAppend: (path: string, size: number) => Promise<void>
    }
    const realRollback = backend.rollbackAppend.bind(backend)
    backend.rollbackAppend = () => Promise.reject(new Error('simulated rollback failure'))

    try {
      await appendBatch(ctx.sessionPersistence, m.id, [
        { type: 'turn/start', seq: SessionSeq(6), time: 9, data: { turn: 2 } },
      ])
      throw new Error('expected append to reject')
    } catch (error) {
      expect(error).toBeInstanceOf(AggregateError)
      const aggregate = error as AggregateError
      expect(aggregate.message).toContain(`failed to roll back append to "${path}"`)
      expect(aggregate.errors).toHaveLength(2)
      expect(aggregate.errors[0]).toMatchObject({ message: 'simulated append fsync failure' })
      expect(aggregate.errors[1]).toMatchObject({ message: 'simulated rollback failure' })
    } finally {
      backend.rollbackAppend = realRollback
      syncSpy.mockRestore()
    }
  })

  it('rejects a mismatched header id before serving either session log', async () => {
    const a = meta('identity-a', '/same')
    const b = meta('identity-b', '/same')
    await writeLog(ctx.sessionPersistence, a, [{
      type: 'turn/start',
      seq: SessionSeq(0),
      time: 1,
      data: { turn: 1 },
    }])
    await writeLog(ctx.sessionPersistence, b, oneTurnLog())

    const aPath = rawLogPath(root, a.cwd, a.id)
    const bPath = rawLogPath(root, b.cwd, b.id)
    await rewriteHeader(aPath, (header) => { header.id = b.id })
    const beforeA = await readFile(aPath)
    const beforeB = await readFile(bPath)

    await expect(readAll(ctx.sessionPersistence, a.id))
      .rejects.toThrow(/requested id "identity-a" does not match header id "identity-b"/)
    expect(await readFile(aPath)).toEqual(beforeA)
    expect(await readFile(bPath)).toEqual(beforeB)
  })

  it('path-traversal session ids are neutralized (no escape from root)', async () => {
    const evil = brandString<SessionId>('../../etc/pwn')
    const m: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id: evil,
      createdAt: 1,
      isSeeded: false,
    }
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    // The file lives UNDER root, not at ../../etc.
    const all: string[] = []
    async function walk(dir: string): Promise<void> {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const p = join(dir, e.name)
        if (e.isDirectory()) await walk(p)
        else all.push(p)
      }
    }
    await walk(root)
    expect(all.length).toBeGreaterThan(0)
    expect(all.every(p => p.startsWith(root))).toBe(true)
  })

  it('rejects pre-aborted operations with the exact cancellation reason', async () => {
    const m = meta('pre-aborted')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const reason = new Error('persistence operation cancelled')
    const controller = new AbortController()
    controller.abort(reason)
    const signal = controller.signal

    await expect(ctx.sessionPersistence.create(meta('aborted-create'), { signal })).rejects.toBe(reason)
    await expect(ctx.sessionPersistence.open(m.id, 'read', { signal })).rejects.toBe(reason)
    await expect(ctx.sessionPersistence.open(m.id, 'write', { signal })).rejects.toBe(reason)
    await expect(ctx.sessionPersistence.stat(m.id, { signal })).rejects.toBe(reason)
    await expect(ctx.sessionPersistence.list({ signal })).rejects.toBe(reason)

    const handle = await ctx.sessionPersistence.open(m.id, 'write')
    try {
      await expect(handle.read(0, undefined, { signal })).rejects.toBe(reason)
      await expect(handle.append([
        { type: 'turn/start', seq: SessionSeq(6), time: 9, data: { turn: 2 } },
      ], { signal })).rejects.toBe(reason)
      await expect(handle.flush({ signal })).rejects.toBe(reason)
      // The aborted mutations left the log untouched.
      expect((await handle.read()).events.map(e => e.seq)).toEqual([0, 1, 2, 3, 4, 5])
    } finally {
      await handle.close()
    }
  })

  it('stat handles artifact removal and non-ENOENT failures after log discovery', async () => {
    const m = meta('stored-revision-race')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const persistence = ctx.sessionPersistence
    const internals = persistence as unknown as {
      findLog(id: SessionId, signal?: AbortSignal): Promise<{
        sourcePath: string
        sourceVersion: number
        currentPath: string
      } | undefined>
    }
    const path = rawLogPath(root, m.cwd, m.id)
    const selected = {
      sourcePath: path,
      sourceVersion: SESSION_FORMAT_VERSION,
      currentPath: path,
    }
    const findLog = vi.spyOn(internals, 'findLog').mockResolvedValue(selected)

    await rm(path)
    expect(await persistence.stat(m.id)).toBeUndefined()

    const invalidPath = `${path}\0`
    findLog.mockResolvedValue({ ...selected, sourcePath: invalidPath, currentPath: invalidPath })
    await expect(persistence.stat(m.id)).rejects.toMatchObject({
      code: 'ERR_INVALID_ARG_VALUE',
    })

    const reason = new Error('stat cancelled after discovery')
    const controller = new AbortController()
    findLog.mockImplementation(async () => {
      controller.abort(reason)
      return { ...selected, sourcePath: invalidPath, currentPath: invalidPath }
    })
    await expect(persistence.stat(m.id, { signal: controller.signal })).rejects.toBe(reason)
  })

  it('stat reports absence for an artifact vanishing before its identity stat and surfaces other faults', async () => {
    const m = meta('stat-fault', '/work')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    // The header read succeeds; the identity stat then loses the file (a
    // concurrent removal) or hits a storage fault.
    statFailure.path = rawLogPath(root, '/work', m.id)
    statFailure.error = Object.assign(new Error('ENOENT: vanished'), { code: 'ENOENT' })
    expect(await ctx.sessionPersistence.stat(m.id)).toBeUndefined()
    statFailure.error = Object.assign(new Error('EACCES: denied'), { code: 'EACCES' })
    await expect(ctx.sessionPersistence.stat(m.id)).rejects.toThrow(/EACCES/)
  })

  it('an empty append batch is a no-op that does not materialize', async () => {
    const m = meta('empty-batch', '/work')
    const handle = await ctx.sessionPersistence.create(m)
    await handle.append([])
    await expect(stat(rawLogPath(root, '/work', m.id))).rejects.toThrow()
    await handle.append(oneTurnLog())
    expect((await handle.read()).events.map(e => e.seq)).toEqual([0, 1, 2, 3, 4, 5])
    await handle.close()
  })

  it('lists a pending id once when an artifact for the same id appears beneath it', async () => {
    const m = meta('shadowed', '/w')
    const creator = await ctx.sessionPersistence.create(m)
    // An artifact materialized outside this instance's create/append path.
    await mkdir(sessionDir(root, '/w', m.id), { recursive: true })
    await writeFile(rawLogPath(root, '/w', m.id), [
      JSON.stringify(toHeaderLine(m)),
      ...oneTurnLog().map(e => JSON.stringify(e)),
    ].join('\n') + '\n')

    const entries = (await ctx.sessionPersistence.list()).filter(s => s.header.id === m.id)
    expect(entries).toHaveLength(1)
    // The artifact entry wins over the pending one.
    expect(entries[0]!.sizeBytes).toBeDefined()
    await creator.close()
  })

  it('a read handle over an erased pending session fails loudly', async () => {
    const m = meta('erased-pending')
    const creator = await ctx.sessionPersistence.create(m)
    const reader = await ctx.sessionPersistence.open(m.id, 'read')
    expect((await reader.read()).events).toEqual([])
    // The creator closes without ever appending: the session never existed.
    await creator.close()
    await expect(reader.read()).rejects.toThrow(/not found/)
    await reader.close()
  })

  it('a read handle rejects a stored log that shrank below an observed prefix', async () => {
    const m = meta('shrunk', '/work')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const reader = await ctx.sessionPersistence.open(m.id, 'read')
    try {
      expect((await reader.read()).events).toHaveLength(6)
      // Committed events are never rewritten; a shorter file is damage, not a
      // legal state, and a handle must not silently backtrack.
      await writeFile(rawLogPath(root, '/work', m.id), [
        JSON.stringify(toHeaderLine(m)),
        JSON.stringify(oneTurnLog()[0]),
      ].join('\n') + '\n')
      await expect(reader.read()).rejects.toThrow(/shrank below a previously observed prefix/)
    } finally {
      await reader.close()
    }
  })

  it('backend dispose aggregates open-handle close failures into one reported error', async () => {
    const ctx2 = new Context()
    const fiber = await ctx2.plugin(JsonlSessionPersistence, { root, compression: 'none' })
    const reported = vi.spyOn(ctx2.logger, 'error').mockImplementation(() => undefined)
    const handle = await ctx2.sessionPersistence.create(meta('dispose-fail'))
    const failure = new Error('close exploded')
    vi.spyOn(handle, 'close').mockRejectedValue(failure)
    await fiber.dispose()
    // Cordis contains effect-disposal failures and reports them; the backend's
    // teardown aggregate names every handle that refused to close.
    const aggregate = reported.mock.calls
      .map((call): unknown => call[0])
      .find((value): value is AggregateError => value instanceof AggregateError)
    expect(aggregate?.message).toContain('session-persistence-jsonl dispose failed')
    expect(aggregate?.errors).toEqual([failure])
  })

  it('omits a listed artifact removed after discovery', async () => {
    const m = meta('vanishing-snapshot')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const persistence = ctx.sessionPersistence as unknown as {
      listGenerations(): Promise<Array<{ sourcePath: string }>>
    }
    const listGenerations = persistence.listGenerations.bind(persistence)
    const discovery = vi.spyOn(persistence, 'listGenerations').mockImplementation(async () => {
      const generations = await listGenerations()
      await rm(generations[0]!.sourcePath)
      return generations
    })

    await expect(ctx.sessionPersistence.list()).resolves.toEqual([])
    discovery.mockRestore()
  })

  it('surfaces non-ENOENT stat failures during listing', async () => {
    const persistence = ctx.sessionPersistence as unknown as {
      listGenerations(): Promise<Array<{ sourcePath: string; sourceVersion: number; currentPath: string }>>
    }
    const path = `${root}\0snapshot-stat-failure`
    const discovery = vi.spyOn(persistence, 'listGenerations').mockResolvedValue([{
      sourcePath: path,
      sourceVersion: SESSION_FORMAT_VERSION,
      currentPath: path,
    }])

    await expect(ctx.sessionPersistence.list()).rejects.toThrow(/null bytes/)
    discovery.mockRestore()
  })

  it('forwards list cancellation and awaits in-flight discovery cleanup', async () => {
    const persistence = ctx.sessionPersistence as unknown as {
      listArtifacts(signal?: AbortSignal): Promise<{ artifacts: never[]; revisions: never[] }>
    }
    const started = Promise.withResolvers<AbortSignal>()
    const cleanup = Promise.withResolvers<undefined>()
    vi.spyOn(persistence, 'listArtifacts').mockImplementation(async (signal) => {
      if (signal === undefined) throw new Error('expected list signal')
      started.resolve(signal)
      await cleanup.promise
      return { artifacts: [], revisions: [] }
    })
    const reason = new Error('JSONL list discovery cancelled')
    const controller = new AbortController()
    const pending = ctx.sessionPersistence.list({ signal: controller.signal })
    expect(await started.promise).toBe(controller.signal)
    let settled = false
    void pending.then(
      () => { settled = true },
      () => { settled = true },
    )

    controller.abort(reason)
    await Promise.resolve()
    expect(settled).toBe(false)

    cleanup.resolve(undefined)
    await expect(pending).rejects.toBe(reason)
  })

  it('checks cancellation after an uncancellable list stat settles', async () => {
    const m = meta('snapshot-stat-cancellation')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const persistence = ctx.sessionPersistence as unknown as {
      listGenerations(signal?: AbortSignal): Promise<Array<{ sourcePath: string; sourceVersion: number; currentPath: string }>>
    }
    const path = rawLogPath(root, m.cwd, m.id)
    const discovery = vi.spyOn(persistence, 'listGenerations').mockResolvedValue([{
      sourcePath: path,
      sourceVersion: SESSION_FORMAT_VERSION,
      currentPath: path,
    }])
    const reason = new Error('JSONL list stat cancelled')
    const controller = new AbortController()
    const pending = ctx.sessionPersistence.list({ signal: controller.signal })
    queueMicrotask(() => { controller.abort(reason) })

    await expect(pending).rejects.toBe(reason)
    expect(discovery).toHaveBeenCalledWith(controller.signal)
  })
})

describe('JsonlSessionPersistence: scanLog unit', () => {
  it('requires exactly one newline-terminated header record', () => {
    const header = JSON.stringify(toHeaderLine(meta('scanner-header')))
    expect(() => new SessionLogScanner(Buffer.alloc(0))).toThrow(/header-less/)
    expect(() => new SessionLogScanner(Buffer.from(header))).toThrow(/header-less/)
    expect(() => new SessionLogScanner(Buffer.from(`${header}\n${header}\n`))).toThrow(/header-less/)
  })

  it('fails immediately on an invalid row in strict scanner mode', () => {
    const header = Buffer.from(`${JSON.stringify(toHeaderLine(meta('scanner-strict')))}\n`)
    const scanner = new SessionLogScanner(header, 'strict')
    expect(() => { scanner.write(Buffer.from('null\n')) }).toThrow(/invalid committed event/)
  })

  it('expands valid stored source-event ranges', () => {
    const log = [
      JSON.stringify(toHeaderLine(meta('scanner-source-ranges'))),
      JSON.stringify({ type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } }),
      JSON.stringify(oneTurnLog()[1]),
      JSON.stringify({
        ...oneTurnLog()[1], seq: 2, time: 3, sourceEventSeqs: [[0, 1]],
      }),
      '',
    ].join('\n')
    const restored = scanLog(Buffer.from(log)).events[2]
    expect(restored).toMatchObject({ type: 'user/message', surfaceOp: 'append', sourceEventSeqs: [0, 1] })
  })

  it('requires the tagged inherited cut to agree with the current header lineage', () => {
    const seeded = { ...meta('scanner-seeded-cut'), isSeeded: true }
    const seededHeader = JSON.stringify(toHeaderLine(seeded, SessionLogOffset(0)))
    expect(() => scanLog(Buffer.from(`${seededHeader}\n`)))
      .toThrow(/seeded Session lacks an inherited end-seed marker/)

    const unseededHeader = JSON.stringify(toHeaderLine(meta('scanner-unseeded-cut')))
    const inheritedMarker = JSON.stringify({
      type: 'session/end-seed', seq: 0, time: 1, data: { inherited: true },
    })
    expect(() => scanLog(Buffer.from(`${unseededHeader}\n${inheritedMarker}\n`)))
      .toThrow(/unseeded Session contains an inherited end-seed marker/)
  })

  it('handles empty writes, boundary newlines, torn fragments, and scanner completion', () => {
    const header = Buffer.from(`${JSON.stringify(toHeaderLine(meta('scanner-lifecycle')))}\n`)
    const event = Buffer.from(JSON.stringify(oneTurnLog()[0]))
    const scanner = new SessionLogScanner(header)

    scanner.write(Buffer.alloc(0))
    scanner.write(event)
    scanner.write(Buffer.from('\nignored torn tail'))
    const result = scanner.finish()

    expect(result.events).toEqual([oneTurnLog()[0]])
    expect(result.committedBytes).toBe(header.length + event.length + 1)
    expect(() => { scanner.write(Buffer.from('\n')) }).toThrow(/finished/)
  })

  it('keeps scanning after a tolerable corrupt suffix until a committed turn end appears', () => {
    const header = Buffer.from(`${JSON.stringify(toHeaderLine(meta('scanner-corrupt-suffix')))}\n`)
    const scanner = new SessionLogScanner(header)
    scanner.write(Buffer.from([
      JSON.stringify(oneTurnLog()[0]),
      '{not json',
      JSON.stringify({ type: 'step/start', seq: SessionSeq(1), time: 2, data: { turn: 1, step: 1 } }),
      '',
    ].join('\n')))
    expect(scanner.finish().events).toEqual([oneTurnLog()[0]])

    const committed = new SessionLogScanner(header)
    expect(() => { committed.write(Buffer.from([
      JSON.stringify({ type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } }),
      '',
    ].join('\n'))) }).toThrow(/seq gap/)
  })

  it('incrementally scans records split across reusable decoder chunks', () => {
    const header = Buffer.from(`${JSON.stringify(toHeaderLine(meta('incremental')))}\n`)
    const body = Buffer.from(`${oneTurnLog().map(event => JSON.stringify(event)).join('\n').replace('"hi"', '"你好"')}\n`)
    const split = body.indexOf(Buffer.from('你')) + 1
    const firstChunk = Buffer.from(body.subarray(0, split))
    const scanner = new SessionLogScanner(header)

    scanner.write(firstChunk)
    const checkpoint = scanner.checkpoint()
    firstChunk.fill(0)
    scanner.write(body.subarray(split))

    expect(checkpoint).toMatchObject({
      inputBytes: header.length + split,
      eventCount: 1,
    })
    expect(scanner.finish()).toEqual(scanLog(Buffer.concat([header, body])))
  })

  it('rejects a header-less / empty log', () => {
    expect(() => scanLog(Buffer.from(''))).toThrow()
  })

  it('rejects a corrupt header line', () => {
    expect(() => scanLog(Buffer.from('not json\n'))).toThrow(/header/)
  })

  it('rejects a non-session first line', () => {
    expect(() => scanLog(Buffer.from('{"type":"event"}\n'))).toThrow(/session header/)
  })

  it.each([
    ['fractional', 1.5],
    ['negative', -1],
    ['unsafe', Number.MAX_SAFE_INTEGER + 1],
  ])('rejects a session header with a %s createdAt', (_label, createdAt) => {
    const log = JSON.stringify({
      type: 'session',
      version: SESSION_FORMAT_VERSION,
      id: 'invalid-created-at',
      createdAt,
      delegationDepth: 0,
    }) + '\n'
    expect(() => scanLog(Buffer.from(log))).toThrow(/session header/)
  })

  it('rejects a session header with negative-zero createdAt', () => {
    const log = `{"type":"session","version":${SESSION_FORMAT_VERSION},"id":"invalid-created-at","createdAt":-0,"delegationDepth":0}\n`
    expect(() => scanLog(Buffer.from(log))).toThrow(/session header/)
  })

  it.each([
    ['missing', undefined],
    ['a string', '1'],
    ['fractional', 1.5],
    ['negative', -1],
  ])('rejects a session header with %s delegationDepth', (_label, delegationDepth) => {
    const log = JSON.stringify({
      type: 'session',
      version: SESSION_FORMAT_VERSION,
      id: 'invalid-depth',
      createdAt: 1,
      ...delegationDepth === undefined ? {} : { delegationDepth },
    }) + '\n'
    expect(() => scanLog(Buffer.from(log))).toThrow(/session header/)
  })

  it('rejects a session header with negative-zero delegationDepth', () => {
    const log = `{"type":"session","version":${SESSION_FORMAT_VERSION},"id":"invalid-depth","createdAt":1,"delegationDepth":-0}\n`
    expect(() => scanLog(Buffer.from(log))).toThrow(/session header/)
  })

  it('round-trips the agent preset a session was composed from', () => {
    const line = toHeaderLine({
      version: SESSION_FORMAT_VERSION,
      id: brandString<SessionId>('composed'),
      isSeeded: false,
      createdAt: 1,
      delegationDepth: 0,
      agentPreset: 'minimal',
    })
    const log = `${JSON.stringify(line)}\n`

    // The preset decides the resumed session's tools and prompt; dropping it
    // on disk would restore a composition the logged history contradicts.
    expect(scanLog(Buffer.from(log)).meta.agentPreset).toBe('minimal')
  })

  it('rejects a session header whose agentPreset is not a string', () => {
    const log = JSON.stringify({
      type: 'session',
      version: SESSION_FORMAT_VERSION,
      id: 'bad-preset',
      createdAt: 1,
      delegationDepth: 0,
      agentPreset: 7,
    }) + '\n'

    expect(() => scanLog(Buffer.from(log))).toThrow(/session header/)
  })

  it('a seq gap after the last turn/end bounds the preserved tail (torn fragment tolerated)', () => {
    const log = [
      JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: 'g', createdAt: 1, isSeeded: false, delegationDepth: 0 }),
      JSON.stringify({ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }),
      JSON.stringify({ type: 'step/start', seq: SessionSeq(2), time: 2, data: { turn: 1, step: 1 } }), // gap: missing seq 1
    ].join('\n') + '\n'
    // No committed turn/end, so the gap is a tolerated crash boundary: scanLog
    // PRESERVES the contiguous prefix (turn/start seq 0) — real interrupted-turn
    // work, not discarded — and stops at the gap.
    expect(scanLog(Buffer.from(log)).events.map(e => e.seq)).toEqual([0])
  })

  it('rejects a seq gap BEFORE a later committed turn/end (committed data damaged)', () => {
    const log = [
      JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: 'g2', createdAt: 1, isSeeded: false, delegationDepth: 0 }),
      JSON.stringify({ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }),
      JSON.stringify({ type: 'step/start', seq: SessionSeq(2), time: 2, data: { turn: 1, step: 1 } }), // gap: missing seq 1
      JSON.stringify({ type: 'turn/end', seq: SessionSeq(3), time: 3, data: { turn: 1, reason: { kind: 'completed' } } }),
    ].join('\n') + '\n'
    // A turn/end exists, so the prefix up to it is committed — but it has a hole.
    // Truncating it would silently drop committed data → unloadable.
    expect(() => scanLog(Buffer.from(log))).toThrow(/seq gap/)
  })

  it.each([
    ['assistant/message', {}, /assistant\/message requires a message/],
    ['agent/inbox/spliced', { inserted: null }, /agent\/inbox\/spliced requires message array/],
    ['session/title-llm-request', { messages: [null] }, /session\/title-llm-request requires message objects/],
  ])('rejects malformed %s message slots before exposing a native scan', (type, data, error) => {
    const prefix = [
      { type: 'session', version: SESSION_FORMAT_VERSION, id: 'malformed-tail', createdAt: 1, isSeeded: false, delegationDepth: 0 },
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    ].map(row => JSON.stringify(row)).join('\n') + '\n'
    const malformed = JSON.stringify({ type, seq: 1, time: 2, data }) + '\n'
    expect(() => scanLog(Buffer.from(prefix + malformed))).toThrow(error)
    const committed = JSON.stringify({ type: 'turn/end', seq: 2, time: 3, data: { turn: 1, reason: { kind: 'completed' } } }) + '\n'
    expect(() => scanLog(Buffer.from(prefix + malformed + committed))).toThrow(error)
  })

  it.each([false, true])('rejects malformed native tool results before recovery (sealed=%s)', (sealed) => {
    const rows = [
      { type: 'session', version: SESSION_FORMAT_VERSION, id: 'malformed-tool', createdAt: 1, isSeeded: false, delegationDepth: 0 },
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
      { type: 'tool/result', seq: 1, time: 2, data: { message: [] } },
      ...(sealed ? [{ type: 'turn/end', seq: 2, time: 3, data: { turn: 1, reason: { kind: 'completed' } } }] : []),
    ]
    const log = rows.map(row => JSON.stringify(row)).join('\n') + '\n'
    expect(() => scanLog(Buffer.from(log))).toThrow(/tool\/result.*message must be an object/)
  })

  it('rejects malformed records before a later committed turn/end', () => {
    const corruptRecords = [
      ['{not json', /unparsable committed event/],
      ['null', /invalid committed event/],
      [JSON.stringify({ type: 'assistant/message', sourceEventSeqs: [0], data: {} }), /invalid committed event/],
    ] as const
    for (const [record, message] of corruptRecords) {
      const log = [
        JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: 'c', createdAt: 1, isSeeded: false, delegationDepth: 0 }),
        record,
        JSON.stringify({ type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } }),
      ].join('\n') + '\n'
      expect(() => scanLog(Buffer.from(log))).toThrow(message)
    }
  })

  it('a header-only log (no event lines at all) preserves nothing — committedBytes is the header', () => {
    const log = JSON.stringify({
      type: 'session', version: SESSION_FORMAT_VERSION, id: 'h0', createdAt: 1,
      isSeeded: false, delegationDepth: 0,
    }) + '\n'
    const scanned = scanLog(Buffer.from(log))
    expect(scanned.events).toEqual([])
    // committedBytes falls back to the header line's end (no preserved events).
    expect(scanned.committedBytes).toBe(Buffer.byteLength(log, 'utf8'))
  })

  it('a corrupt line after the last turn/end bounds the preserved tail', () => {
    const log = [
      JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: 'c2', createdAt: 1, isSeeded: false, delegationDepth: 0 }),
      JSON.stringify({ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }),
      '{not json', // corrupt crash fragment, no turn/end committed
    ].join('\n') + '\n'
    // The contiguous prefix (turn/start seq 0) is preserved; the corrupt
    // fragment after it is the tolerated crash boundary.
    expect(scanLog(Buffer.from(log)).events.map(e => e.seq)).toEqual([0])
  })

  it('tolerates a seq gap AFTER a turn/end (uncommitted tail)', () => {
    const log = [
      JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: 't', createdAt: 1, isSeeded: false, delegationDepth: 0 }),
      JSON.stringify({ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }),
      JSON.stringify({ type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } }),
      JSON.stringify({ type: 'step/start', seq: SessionSeq(9), time: 3, data: { turn: 2, step: 1 } }), // gap in uncommitted tail
    ].join('\n') + '\n'
    const { events } = scanLog(Buffer.from(log))
    expect(events.map(e => e.seq)).toEqual([0, 1]) // tail dropped
  })
})

describe('JsonlSessionPersistence: nested Assistant streams', () => {
  let ctx: Context
  beforeEach(async () => {
    root = await freshRoot()
    ctx = new Context()
    // compression: 'none' — these tests assert the textual current row layout.
    await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  })
  afterEach(async () => { await ctx.fiber.dispose() })

  /** A one-turn log whose message embeds a five-member text-delta run. */
  function chunkRunLog(): SessionEvent[] {
    return [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      { type: 'step/start', seq: SessionSeq(1), time: 2, data: { turn: 1, step: 1 } },
      { type: 'assistant/message', seq: SessionSeq(2), time: 8, data: {
        turn: 1, step: 1,
        message: createMessage({
          role: 'assistant',
          content: [{ type: 'text', text: 't0t1t2t3t4' }],
          source: {
            kind: 'model',
            ...{ provider: 'mock', model: 'mock' },
          },
        }),
        stream: [
          {
            type: 'text-chunks', time0: 3, index: 0,
            dt: [1, 1, 1, 1], texts: ['t0', 't1', 't2', 't3', 't4'],
          },
          { type: 'chunk', time: 8, chunk: { type: 'finish', reason: { kind: 'stop' } } },
        ],
      }, surfaceOp: 'append' },
      { type: 'step/end', seq: SessionSeq(3), time: 9, data: { turn: 1, step: 1 } },
      { type: 'turn/end', seq: SessionSeq(4), time: 10, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
  }

  it('writes one row per event with compact stream records nested in the message', async () => {
    const m = meta('packed', '/work')
    const log = chunkRunLog()
    await writeLog(ctx.sessionPersistence, m, log)

    const raw = (await readFile(rawLogPath(root, '/work', m.id), 'utf8')).split('\n').filter(Boolean)
    const tags = raw.slice(1).map(line => (JSON.parse(line) as { type: string }).type)
    expect(tags).toEqual(['turn/start', 'step/start', 'assistant/message', 'step/end', 'turn/end'])
    const message = JSON.parse(raw[3] as string) as { data: { stream: Array<{ type: string }> } }
    expect(message.data.stream.map(record => record.type)).toEqual(['text-chunks', 'chunk'])

    const loaded = await readAll(ctx.sessionPersistence, m.id)
    expect(loaded.events).toEqual(log)
  })

  it.each([2, 3])('reads v%s rows and appends a current turn without changing predecessor bytes', async (version) => {
    const m = meta('mixed', '/work')
    const log = chunkRunLog()
    const sourcePath = generationLogPath(root, '/work', m.id, version, 'none')
    const currentPath = rawLogPath(root, '/work', m.id)
    const source = Buffer.from([
      JSON.stringify({
        type: 'session', version, id: 'mixed', createdAt: 1000,
        cwd: '/work', isSeeded: false, delegationDepth: 0,
      }),
      ...log.map(e => JSON.stringify(e)),
    ].join('\n') + '\n')
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, source)

    const expected = version === 2 ? withMigratedEmptyHead(log) : log
    const restored = await readAll(ctx.sessionPersistence, m.id)
    expect(restored.meta.version).toBe(SESSION_FORMAT_VERSION)
    expect(restored.events).toEqual(expected)
    expect(await readFile(sourcePath)).toEqual(source)
    await expect(readFile(currentPath)).rejects.toMatchObject({ code: 'ENOENT' })
    const secondTurn: SessionEvent[] = JSON.parse(JSON.stringify(log)) as SessionEvent[]
    for (const [k, e] of secondTurn.entries()) {
      ;(e as { seq: number }).seq = expected.length + k
      ;(e.data as { turn: number }).turn = 2
    }
    await appendBatch(ctx.sessionPersistence, m.id, secondTurn)

    const loaded = await readAll(ctx.sessionPersistence, m.id)
    expect(loaded.events).toEqual([...expected, ...secondTurn])
    expect(currentPath).toBe(join(dirname(sourcePath), `session.v${SESSION_FORMAT_VERSION}.jsonl`))
    const successor = (await readFile(currentPath, 'utf8')).trimEnd().split('\n')
    expect(JSON.parse(successor[0] as string)).toMatchObject({ version: SESSION_FORMAT_VERSION })
    expect(successor.slice(1).map(row => JSON.parse(row) as unknown)).toEqual([...expected, ...secondTurn])
    expect(await readFile(sourcePath)).toEqual(source)
    // Compact tags stay nested; physical rows contain only current event tags.
    const tags = (await readFile(rawLogPath(root, '/work', m.id), 'utf8')).split('\n').filter(Boolean)
      .map(line => (JSON.parse(line) as { type: string }).type)
    expect(tags.filter(t => t === 'text-chunks')).toHaveLength(0)
    expect(tags.filter(t => t === 'assistant/chunk')).toHaveLength(0)
    expect(tags.filter(t => t === 'assistant/message')).toHaveLength(2)
  })

  it('scanLog rejects a removed top-level packed row before a committed boundary', () => {
    const logText = [
      JSON.stringify({
        type: 'session', version: SESSION_FORMAT_VERSION, id: 'rows', createdAt: 1,
        isSeeded: false, delegationDepth: 0,
      }),
      JSON.stringify({ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }),
      JSON.stringify({ type: 'text-chunks', seq0: 1, time0: 2, data: { turn: 1, step: 1, index: 0, dt: [1, 1], texts: ['a', 'b', 'c'] } }),
      JSON.stringify({ type: 'turn/end', seq: SessionSeq(4), time: 5, data: { turn: 1, reason: { kind: 'completed' } } }),
    ].join('\n') + '\n'
    expect(() => scanLog(Buffer.from(logText))).toThrow(/lacks .*seq/)
  })

  it('scanLog treats a malformed removed packed row as a committed seq hole', () => {
    const logText = [
      JSON.stringify({
        type: 'session', version: SESSION_FORMAT_VERSION, id: 'bad-row', createdAt: 1,
        isSeeded: false, delegationDepth: 0,
      }),
      // dt arity mismatch — row validation throws, so the line is a committed hole.
      JSON.stringify({ type: 'text-chunks', seq0: 0, time0: 1, data: { turn: 1, step: 1, index: 0, dt: [], texts: ['a', 'b'] } }),
      JSON.stringify({ type: 'turn/end', seq: SessionSeq(2), time: 3, data: { turn: 1, reason: { kind: 'completed' } } }),
    ].join('\n') + '\n'
    expect(() => scanLog(Buffer.from(logText))).toThrow(/lacks .*seq/)
  })

  it('scanLog: a packed row with a mid-run seq gap after the last turn/end drops the whole row', () => {
    const logText = [
      JSON.stringify({
        type: 'session', version: SESSION_FORMAT_VERSION, id: 'row-gap', createdAt: 1,
        isSeeded: false, delegationDepth: 0,
      }),
      JSON.stringify({ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }),
      // seq0 skips 1 — the run's first member is already a gap; no turn/end follows.
      JSON.stringify({ type: 'text-chunks', seq0: 2, time0: 2, data: { turn: 1, step: 1, index: 0, dt: [1, 1], texts: ['a', 'b', 'c'] } }),
    ].join('\n') + '\n'
    const scanned = scanLog(Buffer.from(logText))
    expect(scanned.events.map(e => e.seq)).toEqual([0])
    // committedBytes stays on the line boundary BEFORE the dropped row.
    const headerAndTurn = logText.split('\n').slice(0, 2).join('\n') + '\n'
    expect(scanned.committedBytes).toBe(Buffer.byteLength(headerAndTurn, 'utf8'))
  })

  it('eventLines keeps one event per line with nested compact stream records', () => {
    const log = chunkRunLog()
    const text = eventLines(log)
    const lines = text.split('\n')
    expect(lines).toHaveLength(log.length)
    for (const line of lines) {
      expect((JSON.parse(line) as { type: string }).type).not.toMatch(/-chunks$/)
    }
    const header = JSON.stringify(toHeaderLine(meta('packed', '/work'))) + '\n'
    expect(scanLog(Buffer.from(header + text + '\n')).events).toEqual(log)
  })
})

describe('JsonlSessionPersistence: edge cases', () => {
  let ctx: Context
  beforeEach(async () => {
    root = await freshRoot()
    ctx = new Context()
    await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  })
  afterEach(async () => { await ctx.fiber.dispose() })

  it('create snapshots its meta: mutating the caller object after the call is ignored', async () => {
    const m = meta('create-snap', '/orig')
    const p = ctx.sessionPersistence.create(m)
    // Mutate the caller's meta object immediately after calling create.
    mutableHeader(m).cwd = '/mutated'
    const handle = await p
    await handle.append(oneTurnLog())
    await handle.close()
    // The log materialized under the ORIGINAL cwd, not the mutated one.
    expect((await stat(rawLogPath(root, '/orig', brandString<SessionId>('create-snap')))).isFile()).toBe(true)
    await expect(stat(rawLogPath(root, '/mutated', brandString<SessionId>('create-snap')))).rejects.toThrow()
  })

  it('create rejects non-JSON metadata and a fractional creation timestamp without reserving the id', async () => {
    await expect(ctx.sessionPersistence.create({ ...meta('bad-meta'), extra: 1n } as unknown as SessionHeader))
      .rejects.toThrow('session metadata must be losslessly JSON-serializable')
    await expect(ctx.sessionPersistence.create({ ...meta('fractional-created-at'), createdAt: 1.5 }))
      .rejects.toThrow('session metadata createdAt must be a non-negative safe integer')

    // The rejected create reserved nothing: the id is free.
    const valid = meta('fractional-created-at')
    await writeLog(ctx.sessionPersistence, valid, oneTurnLog())
    expect((await readAll(ctx.sessionPersistence, valid.id)).meta.createdAt).toBe(valid.createdAt)
  })

  it('list discovers sessions across multiple project directories', async () => {
    await writeLog(ctx.sessionPersistence, meta('p1', '/projA'), oneTurnLog())
    await writeLog(ctx.sessionPersistence, meta('p2', '/projB'), oneTurnLog())
    await writeLog(ctx.sessionPersistence, meta('p3'), oneTurnLog()) // no cwd → _no-cwd project directory

    const ids = (await ctx.sessionPersistence.list()).map(s => s.header.id).sort()
    expect(ids).toEqual(['p1', 'p2', 'p3'])
  })

  it('groups sessions whose cwd paths normalize to the same project directory', async () => {
    const first = meta('normalized-first', '/a/b-c')
    const second = meta('normalized-second', '/a-b/c')
    await writeLog(ctx.sessionPersistence, first, oneTurnLog())
    await writeLog(ctx.sessionPersistence, second, oneTurnLog())

    expect(projectDir(root, first.cwd)).toBe(projectDir(root, second.cwd))
    expect(await readdir(projectDir(root, first.cwd))).toEqual(expect.arrayContaining([
      encodeSegment(first.id),
      encodeSegment(second.id),
    ]))
    expect((await ctx.sessionPersistence.list()).map(s => s.header.id).sort())
      .toEqual([first.id, second.id].sort())
  })

  it('list on an empty root returns nothing', async () => {
    expect(await ctx.sessionPersistence.list()).toEqual([])
  })

  it('list re-reads only the headers of logs whose file changed', async () => {
    const kept = meta('memo-kept', '/memo')
    const changed = meta('memo-changed', '/memo')
    const removed = meta('memo-removed', '/memo')
    const corrupt = meta('memo-corrupt', '/memo')
    for (const m of [kept, changed, removed]) await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const corruptPath = rawLogPath(root, corrupt.cwd, corrupt.id)
    await mkdir(dirname(corruptPath), { recursive: true })
    await writeFile(corruptPath, 'not json\n')
    const created = (ids: readonly { header: SessionHeader }[]) =>
      Object.fromEntries(ids.map(({ header }) => [header.id, header.createdAt]))
    const first = await ctx.sessionPersistence.list()
    expect(created(first))
      .toEqual({ [kept.id]: kept.createdAt, [changed.id]: changed.createdAt, [removed.id]: removed.createdAt })
    // A caller's copy is detached from the headers later listings reuse.
    mutableHeader(first.find(({ header }) => header.id === kept.id)!.header).createdAt = 0

    const path = rawLogPath(root, changed.cwd, changed.id)
    const probe = await open(path, 'r')
    const handles = Object.getPrototypeOf(probe) as Pick<FileHandle, 'read'>
    await probe.close()
    const reads = vi.spyOn(handles, 'read')
    expect(created(await ctx.sessionPersistence.list()))
      .toEqual({ [kept.id]: kept.createdAt, [changed.id]: changed.createdAt, [removed.id]: removed.createdAt })
    expect(reads).not.toHaveBeenCalled()

    // An explicit mtime keeps each revision distinct on coarse-timestamp filesystems.
    const later = new Date(Date.now() + 60_000)
    await writeFile(path, [
      JSON.stringify(toHeaderLine({ ...changed, createdAt: changed.createdAt + 1 })),
      ...oneTurnLog().map(event => JSON.stringify(event)),
      '',
    ].join('\n'))
    await utimes(path, later, later)
    await writeFile(corruptPath, [
      JSON.stringify(toHeaderLine(corrupt)),
      ...oneTurnLog().map(event => JSON.stringify(event)),
      '',
    ].join('\n'))
    await utimes(corruptPath, later, later)
    await rm(sessionDir(root, removed.cwd, removed.id), { recursive: true })
    expect(created(await ctx.sessionPersistence.list()))
      .toEqual({ [kept.id]: kept.createdAt, [changed.id]: changed.createdAt + 1, [corrupt.id]: corrupt.createdAt })
    expect(reads).toHaveBeenCalledTimes(2)
    reads.mockRestore()
  })

  it('keeps the transcript in an extensible session-owned directory', async () => {
    const m = meta('owned-directory', '/project')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const dir = sessionDir(root, m.cwd, m.id)
    await writeFile(join(dir, 'metadata.json'), '{}\n')
    await writeFile(join(projectDir(root, m.cwd), 'README'), 'project metadata\n')
    await mkdir(join(projectDir(root, m.cwd), 'reserved-session'), { recursive: true })

    expect(await readdir(dir)).toEqual(expect.arrayContaining([
      'metadata.json', generationLogFilename(SESSION_FORMAT_VERSION, 'none'),
    ]))
    expect((await ctx.sessionPersistence.list()).map(s => s.header.id)).toContain(m.id)
    expect((await readAll(ctx.sessionPersistence, m.id)).events).toEqual(oneTurnLog())
  })

  it('rejects the obsolete flat-file layout instead of ignoring stored sessions', async () => {
    const m = meta('legacy-flat', '/legacy')
    const project = projectDir(root, m.cwd)
    const path = join(project, `${encodeSegment(m.id)}.jsonl`)
    await mkdir(project, { recursive: true })
    await writeFile(path, [
      JSON.stringify(toHeaderLine(m)),
      ...oneTurnLog().map(event => JSON.stringify(event)),
      '',
    ].join('\n'))

    await expect(ctx.sessionPersistence.open(m.id, 'read')).rejects.toThrow(/unsupported flat-file layout/)
    await expect(ctx.sessionPersistence.list()).rejects.toThrow(/unsupported flat-file layout/)
  })

  it('rejects a compressed obsolete flat-file artifact during targeted lookup', async () => {
    const m = meta('legacy-compressed-flat', '/legacy')
    const project = projectDir(root, m.cwd)
    expect(await ctx.sessionPersistence.list()).toEqual([])
    await mkdir(project, { recursive: true })
    await writeFile(join(project, `${encodeSegment(m.id)}.jsonl.zstd`), 'legacy')

    await expect(ctx.sessionPersistence.open(m.id, 'read')).rejects.toThrow(/unsupported flat-file layout/)
  })

  it('list skips empty and non-header session logs (metadata-only read)', async () => {
    // A real session…
    await writeLog(ctx.sessionPersistence, meta('real', '/p'), oneTurnLog())
    // …alongside junk session directories whose fixed transcript is empty or
    // lacks a header. Both remain unlisted.
    for (const [id, content] of [
      ['empty', ''],
      ['notheader', '{"type":"turn/start"}\n'],
      ['badjson', 'not json at all\n'],
    ] as const) {
      const path = rawLogPath(root, undefined, brandString<SessionId>(id))
      await mkdir(sessionDir(root, undefined, brandString<SessionId>(id)), { recursive: true })
      await writeFile(path, content)
    }

    const ids = (await ctx.sessionPersistence.list()).map(s => s.header.id).sort()
    expect(ids).toEqual(['real'])
  })

  it('list reads a header line longer than the 8KB read chunk', async () => {
    // A tolerated extra field makes this valid header exceed the 8192-byte read buffer, proving
    // `readFirstLine` accumulates chunks before `list()` parses it.
    const id = brandString<SessionId>('big')
    await mkdir(sessionDir(root, undefined, id), { recursive: true })
    const bigHeader = JSON.stringify({
      type: 'session',
      version: SESSION_FORMAT_VERSION,
      id: 'big',
      createdAt: 1,
      isSeeded: false,
      delegationDepth: 0,
      agentPreset: 'x'.repeat(9000),
    })
    await writeFile(rawLogPath(root, undefined, id), bigHeader + '\n')
    const ids = (await ctx.sessionPersistence.list()).map(s => s.header.id)
    expect(ids).toContain('big')
  })

  it.each(['sandboxMode', 'approvalPolicy'] as const)('rejects the retired %s header field', (field) => {
    const line = { ...toHeaderLine(meta('retired-policy-header')), [field]: 'read-only' }
    expect(() => scanLog(Buffer.from(`${JSON.stringify(line)}\n`)))
      .toThrow(/retired policy baseline fields/)
  })

  it('list rejects a header whose cwd does not identify its physical log', async () => {
    const m = meta('misplaced', '/stored')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    await rewriteHeader(rawLogPath(root, m.cwd, m.id), (header) => { header.cwd = '/elsewhere' })

    await expect(ctx.sessionPersistence.list()).rejects.toThrow(/and cwd identify/)
  })

  it('accepts an alternate project path only when it identifies the same physical log', async () => {
    const m = meta('physical-alias', '/stored')
    await writeLog(ctx.sessionPersistence, m, oneTurnLog())
    const path = rawLogPath(root, m.cwd, m.id)
    const aliasCwd = '/alias'
    await symlink(
      projectDir(root, m.cwd),
      projectDir(root, aliasCwd),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await rewriteHeader(path, (header) => { header.cwd = aliasCwd })

    expect((await readAll(ctx.sessionPersistence, m.id)).meta.cwd).toBe(aliasCwd)
    expect((await ctx.sessionPersistence.list()).map(s => s.header.id)).toContain(m.id)
  })

  it('list rejects a session header whose id cannot name a storage path', async () => {
    const dir = join(projectDir(root, undefined), 'invalid-id')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, generationLogFilename(SESSION_FORMAT_VERSION, 'none')), JSON.stringify({
      type: 'session', version: SESSION_FORMAT_VERSION, id: '', createdAt: 1,
      isSeeded: false, delegationDepth: 0,
    }) + '\n')

    await expect(ctx.sessionPersistence.list()).rejects.toThrow(/header id cannot name a storage path/)
  })

  it('open and list reject one id materialized in multiple project directories', async () => {
    const id = brandString<SessionId>('duplicate')
    for (const cwd of ['/a', '/b']) {
      const m = meta(id, cwd)
      await mkdir(sessionDir(root, cwd, id), { recursive: true })
      const content = [JSON.stringify(toHeaderLine(m)), ...oneTurnLog().map(event => JSON.stringify(event))].join('\n') + '\n'
      await writeFile(rawLogPath(root, cwd, id), content)
    }

    await expect(ctx.sessionPersistence.open(id, 'read')).rejects.toThrow(/appears in multiple project directories/)
    await expect(ctx.sessionPersistence.list()).rejects.toThrow(/appears in multiple project directories/)
  })

  it('create rejects an id already on disk under a different project directory', async () => {
    // Persist the id under cwd A.
    const a = meta('dup-id', '/projA')
    await writeLog(ctx.sessionPersistence, a, oneTurnLog())
    // A fresh backend creating the SAME id under cwd B must still refuse:
    // opens identify by id across all projects, so a second log would make
    // resume nondeterministic. create scans every project, not just meta.cwd's.
    const ctx2 = new Context()
    await ctx2.plugin(JsonlSessionPersistence, { root, compression: 'none' })
    await expect(ctx2.sessionPersistence.create(meta('dup-id', '/projB')))
      .rejects.toThrow(/already exists/)
    await ctx2.fiber.dispose()
  })

  it('list returns nothing when the root directory does not exist', async () => {
    const ctx2 = new Context()
    await ctx2.plugin(JsonlSessionPersistence, {
      root: join(root, 'does-not-exist-yet'),
      compression: 'none',
    })
    expect(await ctx2.sessionPersistence.list()).toEqual([])
    await ctx2.fiber.dispose()
  })

  it('plugin load rejects an existing root that is not a directory', async () => {
    const filePath = join(root, 'not-a-dir')
    await writeFile(filePath, 'x')
    const ctx2 = new Context()
    await expect(ctx2.plugin(JsonlSessionPersistence, { root: filePath, compression: 'none' })).rejects.toThrow(/ENOTDIR/)
    await ctx2.fiber.dispose()
  })

  it('list surfaces a root that becomes unusable after plugin load', async () => {
    await rm(root, { recursive: true })
    await writeFile(root, 'not a directory')

    await expect(ctx.sessionPersistence.list()).rejects.toThrow(/ENOTDIR/)
  })

  it('per-id lookup surfaces non-ENOENT storage errors', async () => {
    const blocker = join(root, 'not-a-directory')
    await writeFile(blocker, 'x')
    const backend = ctx.sessionPersistence as unknown as { exists(path: string): Promise<boolean> }

    await expect(backend.exists(join(blocker, 'child.jsonl'))).rejects.toThrow(/ENOTDIR/)
  })

  it('a project-directory storage fault surfaces at the first materializing write', async () => {
    const cwd = '/x'
    await writeFile(projectDir(root, cwd), 'x') // project path is now a file
    // Create touches no storage; the lock acquisition ahead of the first
    // materializing append walks into the fault.
    const handle = await ctx.sessionPersistence.create(meta('exists-fault', cwd))
    await expectCode(handle.append([{ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }]), ['EEXIST', 'ENOTDIR'])
    await handle.close()
  })

  it('backend teardown closes handles left open and fails later operations loudly', async () => {
    const m = meta('teardown')
    const handle = await ctx.sessionPersistence.create(m)
    await handle.append(oneTurnLog())
    await ctx.fiber.dispose()
    await expect(handle.append([
      { type: 'turn/start', seq: SessionSeq(6), time: 9, data: { turn: 2 } },
    ])).rejects.toThrow(/on a closed handle/)
    // Reload the backend so the shared afterEach dispose stays valid.
    ctx = new Context()
    await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  })

  it('accepts well-formed JSON values (null, booleans, nested arrays/objects)', async () => {
    const m = meta('json-ok')
    const data = {
      id: brandString<MessageId>('json-ok'),
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'x' }],
      source: { kind: 'user' as const },
      extra: { a: null, b: true, c: [1, 2, { d: 'nested' }] },
    }
    const events: SessionEvent[] = [{ type: 'user/message', seq: SessionSeq(0), time: 1, data, surfaceOp: 'append' }]
    await writeLog(ctx.sessionPersistence, m, events)
    expect((await readAll(ctx.sessionPersistence, m.id)).events).toEqual(events)
  })
})

describe('JsonlSessionPersistence listing concurrency', () => {
  let listingRoot: string
  let listingCtx: Context

  beforeEach(async () => {
    listingRoot = await mkdtemp(join(tmpdir(), 'dsh-jsonl-listing-'))
    listingCtx = new Context()
    await listingCtx.plugin(JsonlSessionPersistence, { root: listingRoot, compression: 'none', listConcurrency: 2 })
  })

  afterEach(async () => {
    listingProbe.active = false
    listingProbe.delayMs = 0
    listingProbe.inFlight = 0
    listingProbe.maxInFlight = 0
    listingProbe.paths.length = 0
    listingProbe.failures.clear()
    listingProbe.beforeRead = undefined
    await listingCtx.fiber.dispose()
    await rm(listingRoot, { recursive: true, force: true })
  })

  /** Persist one-turn Sessions under one cwd. */
  async function seed(cwd: string, ids: readonly string[]): Promise<void> {
    for (const id of ids) await writeLog(listingCtx.sessionPersistence, meta(id, cwd), oneTurnLog())
  }

  /** Directory entries in the order the backend's listing reads them. */
  async function directoriesOf(dir: string): Promise<string[]> {
    return (await readdir(dir, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => join(dir, entry.name))
  }

  it('validates listConcurrency as a positive integer that defaults to 3', () => {
    expect(JsonlSessionPersistence.Config({ root: listingRoot }).listConcurrency).toBe(3)
    expect(JsonlSessionPersistence.Config({ root: listingRoot, listConcurrency: 1 }).listConcurrency).toBe(1)
    expect(() => JsonlSessionPersistence.Config({ root: listingRoot, listConcurrency: 0 })).toThrow()
    expect(() => JsonlSessionPersistence.Config({ root: listingRoot, listConcurrency: 1.5 })).toThrow()
  })

  it('bounds directory and stat reads across concurrent listings of one backend', async () => {
    await seed('/work-a', ['bound-a1', 'bound-a2', 'bound-a3'])
    await seed('/work-b', ['bound-b1', 'bound-b2', 'bound-b3'])
    const expected = ['bound-a1', 'bound-a2', 'bound-a3', 'bound-b1', 'bound-b2', 'bound-b3']
    expect((await listingCtx.sessionPersistence.list()).map(s => s.header.id).sort()).toEqual(expected)

    listingProbe.delayMs = 5
    listingProbe.active = true
    const listings = await Promise.all([
      listingCtx.sessionPersistence.list(),
      listingCtx.sessionPersistence.list(),
    ])
    listingProbe.active = false

    expect(listingProbe.maxInFlight).toBe(2)
    for (const listing of listings) expect(listing.map(s => s.header.id).sort()).toEqual(expected)
  })

  it('reads the root, each project, and each Session directory once in a cold listing', async () => {
    await seed('/work-a', ['once-a1', 'once-a2'])
    await seed('/work-b', ['once-b1'])
    const projects = await directoriesOf(listingRoot)
    const sessions = (await Promise.all(projects.map(directoriesOf))).flat()
    const directories = [listingRoot, ...projects, ...sessions]
    const cold = new Context()
    try {
      await cold.plugin(JsonlSessionPersistence, { root: listingRoot, compression: 'none', listConcurrency: 2 })
      listingProbe.active = true
      expect((await cold.sessionPersistence.list()).map(s => s.header.id).sort()).toEqual(['once-a1', 'once-a2', 'once-b1'])
      listingProbe.active = false
    } finally {
      await cold.fiber.dispose()
    }
    expect(listingProbe.paths.filter(path => directories.includes(path)).sort()).toEqual([...directories].sort())
  })

  it('reports the failure a sequential traversal would reach first', async () => {
    await seed('/work-a', ['order-a1', 'order-a2'])
    await seed('/work-b', ['order-b1', 'order-b2'])
    await listingCtx.sessionPersistence.list()
    const [earlierProject, laterProject] = await directoriesOf(listingRoot) as [string, string]
    const [earlierSession, laterSession] = await directoriesOf(earlierProject) as [string, string]
    const projectFailure = Object.assign(new Error('later project denied'), { code: 'EACCES' })
    const laterSessionFailure = Object.assign(new Error('later session denied'), { code: 'EACCES' })
    const earlierSessionFailure = Object.assign(new Error('earlier session denied'), { code: 'EACCES' })
    listingProbe.active = true

    listingProbe.failures.set(laterProject, projectFailure)
    await expect(listingCtx.sessionPersistence.list()).rejects.toBe(projectFailure)
    listingProbe.failures.set(laterSession, laterSessionFailure)
    await expect(listingCtx.sessionPersistence.list()).rejects.toBe(laterSessionFailure)
    listingProbe.failures.set(earlierSession, earlierSessionFailure)
    await expect(listingCtx.sessionPersistence.list()).rejects.toBe(earlierSessionFailure)
  })

  it('skips durable-mkdir staging directories under the root during listing and lookup', async () => {
    await seed('/work-a', ['staging-kept'])
    const staging = join(listingRoot, `${DURABLE_MKDIR_STAGING_PREFIX}cMduhM`)
    await mkdir(staging)
    const cold = new Context()
    try {
      await cold.plugin(JsonlSessionPersistence, { root: listingRoot, compression: 'none', listConcurrency: 2 })
      listingProbe.beforeRead = async (path) => {
        if (path === staging) await rm(staging, { recursive: true, force: true })
      }
      listingProbe.active = true
      expect((await cold.sessionPersistence.list()).map(s => s.header.id)).toEqual(['staging-kept'])
      expect(await cold.sessionPersistence.stat(brandString<SessionId>('absent'))).toBeUndefined()
      listingProbe.active = false
    } finally {
      await cold.fiber.dispose()
    }
    expect(listingProbe.paths).not.toContain(staging)
  })

  it('ignores a project directory that vanishes between root discovery and project scan', async () => {
    await seed('/work-a', ['vanish-kept'])
    await seed('/work-b', ['vanish-gone'])
    const vanishedProject = projectDir(listingRoot, '/work-b')
    const cold = new Context()
    try {
      await cold.plugin(JsonlSessionPersistence, { root: listingRoot, compression: 'none', listConcurrency: 2 })
      listingProbe.beforeRead = async (path) => {
        if (path === vanishedProject) await rm(vanishedProject, { recursive: true, force: true })
      }
      listingProbe.active = true
      expect((await cold.sessionPersistence.list()).map(s => s.header.id)).toEqual(['vanish-kept'])
      listingProbe.active = false
    } finally {
      await cold.fiber.dispose()
    }
    expect(listingProbe.paths).toContain(vanishedProject)
  })
})
