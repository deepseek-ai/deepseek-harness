import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable, Transform, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import ExecHostRegistry, {
  type Config, type ExecHostAuthMechanism, type ExecHostChannel, type ExecHostTransport,
} from '../src/index.ts'
import { serveConnection } from '../src/daemon.ts'
import { asError, HANDSHAKE_LIMITS, RpcPeer, type RpcHandler } from '../src/protocol.ts'
import { authReply, authRequest } from './fixtures/auth.ts'
import { frame } from './fixtures/frames.ts'

type NativeCopy = NonNullable<ExecHostTransport['copy']>

async function fixture(config: Partial<Config> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-exec-host-copy-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  const registry = new ExecHostRegistry(ctx, {
    maxFrameBytes: 1024, maxMessageBytes: 8192, maxPending: 4, cancelGraceMs: 10_000, killGraceMs: 2000, connectTimeoutMs: 30_000,
    ...config,
  })
  const handle = registry.handle('copy-target')
  const register = (transport: ExecHostTransport): void => {
    ctx.effect(() => registry.register({ handle, displayName: 'Copy target' }, transport))
  }
  const request = { direction: 'download', localPath: join(directory, 'destination'), remotePath: join(directory, 'source') } as const
  return { registry, handle, register, request, dispose: () => ctx.fiber.dispose() }
}

function daemonChannel(observeReply?: (bytes: Buffer) => void, mechanisms: readonly ExecHostAuthMechanism[] = ['transport']): ExecHostChannel {
  const toDaemon = new PassThrough()
  const stop = new AbortController()
  const toHost = new Transform({
    transform(bytes: Buffer, _encoding, done) {
      observeReply?.(bytes)
      done(null, bytes)
    },
  })
  const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms, authTimeoutMs: 30_000, signal: stop.signal })
  return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { stop.abort() } }
}

/** A channel that sends a prescribed daemon reply, including EOF. */
function replyChannel(chunks: Iterable<Buffer | string> | AsyncIterable<never>, writeError?: Error): ExecHostChannel {
  const input = Readable.from(chunks)
  const output = new Writable({ write(_chunk, _encoding, done) { done(writeError) } })
  const ended = finished(output).then(() => new Error('test channel closed'), asError)
  return { input, output, security: { kind: 'authenticated-transport' }, ended, close: () => { input.destroy(); output.end() } }
}

/** An authenticated mock peer with a controllable copy handler. */
function scriptedChannel(copy: RpcHandler, reply = authReply()): ExecHostChannel {
  const input = new PassThrough()
  const output = new PassThrough()
  const peer = new RpcPeer(output, input, HANDSHAKE_LIMITS, async (method, params, signal, lane) => {
    if (method === 'auth') {
      peer.enableFileStreams()
      return reply
    }
    return await copy(method, params, signal, lane)
  })
  return { input, output, security: { kind: 'authenticated-transport' }, ended: peer.closed, close: () => { output.end() } }
}

function lengthPrefix(size: number): Buffer {
  const prefix = Buffer.alloc(4)
  prefix.writeUInt32BE(size)
  return prefix
}

function failedInput(cause: string): AsyncIterable<never> {
  return {
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- a transport iterator may reject with text.
    [Symbol.asyncIterator]() { return { next: () => Promise.reject(cause) } },
  }
}

describe('host file copy', () => {
  it('uses a successful native copy without opening a daemon', async () => {
    const { registry, handle, register, request } = await fixture()
    const question = { hostname: 'test-host', port: 22, keys: [], detail: 'Trust test host?' }
    const open = vi.fn<ExecHostTransport['open']>().mockRejectedValue(new Error('daemon must not open'))
    const copy = vi.fn<NativeCopy>(async ({ localPath, remotePath }, options) => {
      expect(options.signal.aborted).toBe(false)
      expect(options).toMatchObject({ maxBytesPerSecond: 4096, compression: true })
      await expect(options.confirm?.(question)).resolves.toBe(true)
      await copyFile(remotePath, localPath)
      return 'copied'
    })
    register({ open, copy })
    await writeFile(request.remotePath, 'native bytes')
    const confirm = vi.fn().mockResolvedValue(true)
    await registry.copy(handle, request, { signal: new AbortController().signal, confirm, maxBytesPerSecond: 4096, compression: true })
    expect(copy).toHaveBeenCalledTimes(1)
    expect(copy.mock.calls[0]?.[0]).toEqual(request)
    expect(confirm).toHaveBeenCalledExactlyOnceWith(question)
    expect(open).not.toHaveBeenCalled()
    expect(await readFile(request.localPath, 'utf8')).toBe('native bytes')
  })

  it('opens exactly one daemon channel after the native provider declines the copy', async () => {
    const { registry, handle, register, request } = await fixture()
    const copy = vi.fn<NativeCopy>().mockResolvedValue('unsupported')
    const question = { hostname: 'test-host', port: 22, keys: [], detail: 'Trust test host?' }
    const open = vi.fn<ExecHostTransport['open']>(async ({ confirm }) => {
      expect(copy).toHaveBeenCalledTimes(1)
      await expect(confirm?.(question)).resolves.toBe(true)
      return daemonChannel()
    })
    register({ open, copy })
    await writeFile(request.localPath, 'fallback bytes')
    const confirm = vi.fn().mockResolvedValue(true)
    await registry.copy(handle, { ...request, direction: 'upload' }, { signal: new AbortController().signal, confirm })
    expect(copy).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledExactlyOnceWith(question)
    expect(await readFile(request.remotePath, 'utf8')).toBe('fallback bytes')
  })

  it.each([
    { direction: 'upload', compression: true }, { direction: 'download', compression: true },
    { direction: 'upload', compression: false }, { direction: 'download', compression: false },
  ] as const)('reports cumulative file bytes of a daemon $direction (compressed: $compression)', async ({ direction, compression }) => {
    const { registry, handle, register, request } = await fixture()
    register({ open: async () => daemonChannel() })
    const bytes = Buffer.alloc(3 * 64 * 1024, 0x5a)
    await writeFile(direction === 'upload' ? request.localPath : request.remotePath, bytes)
    const reported: number[] = []
    await registry.copy(handle, { ...request, direction }, {
      signal: new AbortController().signal, compression, onProgress: (count) => { reported.push(count) },
    })
    expect(reported.at(-1)).toBe(bytes.length)
    expect(reported).toEqual(reported.toSorted((a, b) => a - b))
  })

  it('uses compressed payload bytes on the daemon channel and restores the original bytes', async () => {
    const { registry, handle, register, request } = await fixture()
    const downloaded = `${request.localPath}.download`
    const replies: Buffer[] = []
    register({ open: async () => daemonChannel(bytes => replies.push(bytes)) })
    const bytes = Buffer.alloc(320 * 1024 + 37).map((_, i) => (i ^ (i >>> 8) ^ (i >>> 16)) & 0xff)
    await writeFile(request.localPath, bytes)
    const options = { signal: new AbortController().signal, compression: true }
    await registry.copy(handle, { ...request, direction: 'upload' }, options)
    expect((await readFile(request.remotePath)).equals(bytes)).toBe(true)

    replies.length = 0
    await registry.copy(handle, { ...request, localPath: downloaded }, options)
    expect((await readFile(downloaded)).equals(bytes)).toBe(true)
    expect(Buffer.concat(replies).length).toBeLessThan(bytes.length)
  })

  it('reports a native provider failure without retrying or opening a daemon', async () => {
    const { registry, handle, register, request } = await fixture()
    const reported = new HarnessError('native copy failed', 'TEST_COPY_FAILED')
    const unexpected = new Error('unexpected native failure')
    const copy = vi.fn<NativeCopy>().mockRejectedValueOnce(reported).mockRejectedValueOnce(unexpected)
    const open = vi.fn<ExecHostTransport['open']>().mockRejectedValue(new Error('daemon must not open'))
    register({ open, copy })
    const options = { signal: new AbortController().signal }
    await expect(registry.copy(handle, request, options)).rejects.toBe(reported)
    expect(copy).toHaveBeenCalledTimes(1)
    await expect(registry.copy(handle, request, options)).rejects.toMatchObject({ code: 'EXEC_HOST_COPY_FAILED', cause: unexpected })
    expect(copy).toHaveBeenCalledTimes(2)
    expect(open).not.toHaveBeenCalled()
    await expect(stat(request.localPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects invalid transfer settings and oversized control frames', async () => {
    const { registry, handle, register, request } = await fixture()
    const open = vi.fn<ExecHostTransport['open']>(async () => daemonChannel())
    register({ open })
    const options = { signal: new AbortController().signal }
    const rate = registry.copy(handle, request, { ...options, maxBytesPerSecond: 0 })
    await expect(rate).rejects.toMatchObject({ code: 'EXEC_HOST_COPY_FAILED' })
    await expect(rate).rejects.toThrow('maxBytesPerSecond must be a positive integer')
    expect(open).not.toHaveBeenCalled()
    const oversized = registry.copy(handle, { ...request, remotePath: request.remotePath + 'x'.repeat(64 * 1024) }, options)
    await expect(oversized).rejects.toMatchObject({ code: 'EXEC_HOST_COPY_FAILED' })
    await expect(oversized).rejects.toThrow('exceeds maxMessageBytes')
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('admits only the configured number of concurrent copies', async () => {
    const { registry, handle, register, request } = await fixture({ maxPending: 1 })
    const result = Promise.withResolvers<'copied'>()
    const copy = vi.fn<NativeCopy>(() => result.promise)
    register({ copy, open: async () => { throw new Error('daemon must not open') } })
    const options = { signal: new AbortController().signal }
    const started = registry.copy(handle, request, options)
    try {
      const excess = registry.copy(handle, request, options)
      await expect(excess).rejects.toMatchObject({ code: 'EXEC_HOST_COPY_FAILED' })
      await expect(excess).rejects.toThrow('file-copy limit reached')
      expect(copy).toHaveBeenCalledTimes(1)
    } finally {
      result.resolve('copied')
      await started
    }
    await registry.copy(handle, request, options)
    expect(copy).toHaveBeenCalledTimes(2)
  })

  it('times out opening the copy connection without retrying', async () => {
    const { registry, handle, register, request } = await fixture({ connectTimeoutMs: 20 })
    const open = vi.fn<ExecHostTransport['open']>(({ signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => { reject(asError(signal.reason)) }, { once: true })
    }))
    register({ open })
    const pending = registry.copy(handle, request, { signal: new AbortController().signal })
    await expect(pending).rejects.toMatchObject({ code: 'EXEC_HOST_UNREACHABLE' })
    await expect(pending).rejects.toThrow('Execution host "copy-target" did not connect within 20 ms')
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.calls[0]?.[0].signal.aborted).toBe(true)
  })

  it('reports the daemon error that interrupts a paced upload', async () => {
    const { registry, handle, register, request } = await fixture()
    const detail = 'EFBIG: file too large'
    register({ open: async () => scriptedChannel(async (method, _params, _signal, lane) => {
      expect(method).toBe('copy')
      expect((await lane?.inbox?.bytes().next())?.done).toBe(false)
      throw new Error(detail)
    }) })
    await writeFile(request.localPath, Buffer.alloc(160 * 1024, 0xa5))
    const pending = registry.copy(handle, { ...request, direction: 'upload' }, {
      signal: AbortSignal.timeout(10_000), maxBytesPerSecond: 1,
    })
    await expect(pending).rejects.toMatchObject({ code: 'EXEC_HOST_COPY_FAILED' })
    await expect(pending).rejects.toThrow(detail)
  })

  it('rolls back an upload when the caller aborts at the daemon acknowledgement', async () => {
    const { registry, handle, register, request } = await fixture()
    const state = new AbortController()
    const reason = new Error('stop before sending file bytes')
    register({ open: async () => daemonChannel(() => { state.abort(reason) }) })
    await writeFile(request.localPath, 'upload bytes')
    await expect(registry.copy(handle, { ...request, direction: 'upload' }, { signal: state.signal })).rejects.toBe(reason)
    await expect(stat(request.remotePath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each([
    { direction: 'upload', interruption: 'daemon disconnects', interrupt: (channel: ExecHostChannel) => { channel.close() } },
    { direction: 'download', interruption: 'receiver disconnects', interrupt: (channel: ExecHostChannel) => { channel.output.end() } },
    {
      direction: 'download', interruption: 'receiver sends an invalid frame',
      interrupt: (channel: ExecHostChannel) => { channel.output.write(lengthPrefix(0)) },
    },
  ] as const)('cleans up a paced $direction when the $interruption', async ({ direction, interrupt }) => {
    const { registry, handle, register, request } = await fixture()
    const channel = daemonChannel()
    onTestFinished(async () => { channel.close(); await channel.ended })
    register({ open: async () => channel })
    const source = direction === 'upload' ? request.localPath : request.remotePath
    const destination = direction === 'upload' ? request.remotePath : request.localPath
    const bytes = Buffer.alloc(160 * 1024, 0xa5)
    await writeFile(source, bytes)
    const stop = new AbortController()
    const pending = registry.copy(handle, { ...request, direction }, { signal: stop.signal, maxBytesPerSecond: 1 })
    let outcome: { error?: unknown } | undefined
    const settled = pending.then(() => { outcome = {} }, (error: unknown) => { outcome = { error } })
    try {
      await expect.poll(async () => (await stat(destination)).size).toBeGreaterThan(0)
      expect((await stat(destination)).size).toBeLessThan(bytes.length)
      interrupt(channel)
      await expect.poll(() => outcome).toMatchObject({ error: { code: 'EXEC_HOST_COPY_FAILED' } })
      await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      stop.abort()
      await settled
    }
  })

  it('reports disposal without opening a new copy channel', async () => {
    const { registry, handle, register, request, dispose } = await fixture()
    const open = vi.fn<ExecHostTransport['open']>().mockRejectedValue(new Error('daemon must not open'))
    register({ open })
    await dispose()
    await expect(registry.copy(handle, request, { signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: 'EXEC_HOST_DISPOSED' })
    expect(open).not.toHaveBeenCalled()
  })

  it('refuses a daemon of another protocol major before opening the destination', async () => {
    const { registry, handle, register, request } = await fixture()
    const used = vi.fn<RpcHandler>()
    register({ open: async () => scriptedChannel(used, authReply({}, { protocol: { major: 2, minor: 0 } })) })
    await expect(registry.copy(handle, request, { signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: 'EXEC_HOST_PROTOCOL_UNSUPPORTED' })
    expect(used).not.toHaveBeenCalled()
    await expect(stat(request.localPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses a copy request before authentication and without its file stream', async () => {
    const { request } = await fixture()
    const channel = daemonChannel()
    const client = new RpcPeer(channel.input, channel.output, HANDSHAKE_LIMITS)
    onTestFinished(async () => { channel.close(); await channel.ended })
    const params = { direction: 'upload', path: request.remotePath }
    await expect(client.request('copy', params)).rejects.toThrow('not authenticated')
    await client.request('auth', authRequest({ ...HANDSHAKE_LIMITS, killGraceMs: 2000 }))
    await expect(client.request('copy', params)).rejects.toThrow('did not open the required file stream')
    await expect(stat(request.remotePath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reuses one copy connection for later copies and after an interrupted copy, beside a usable execution connection', async () => {
    const { registry, handle, register, request } = await fixture()
    const open = vi.fn<ExecHostTransport['open']>(async () => daemonChannel())
    register({ open })
    const run = registry.define(async (value: number) => value + 1, { result: z.number() })
    const signal = new AbortController().signal
    await expect(run(handle, 1, { signal })).resolves.toBe(2)
    await writeFile(request.remotePath, 'first')
    await registry.copy(handle, request, { signal })
    expect(await readFile(request.localPath, 'utf8')).toBe('first')
    expect(open).toHaveBeenCalledTimes(2)

    const paced = `${request.remotePath}-paced`
    await writeFile(paced, Buffer.alloc(160 * 1024, 0xa5))
    const stop = new AbortController()
    const reason = new Error('caller stopped the copy')
    const interrupted = registry.copy(handle, { ...request, localPath: `${request.localPath}-paced`, remotePath: paced }, {
      signal: stop.signal, maxBytesPerSecond: 1,
    })
    await expect.poll(async () => (await stat(`${request.localPath}-paced`)).size).toBeGreaterThan(0)
    stop.abort(reason)
    await expect(interrupted).rejects.toBe(reason)
    await expect(run(handle, 2, { signal })).resolves.toBe(3)

    await registry.copy(handle, { ...request, direction: 'upload', remotePath: `${request.remotePath}-second` }, { signal })
    expect(await readFile(`${request.remotePath}-second`, 'utf8')).toBe('first')
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('serves concurrent copies on one authenticated connection', async () => {
    const { request } = await fixture()
    const channel = daemonChannel()
    const limits = { ...HANDSHAKE_LIMITS, maxPending: 2 }
    const client = new RpcPeer(channel.input, channel.output, limits)
    onTestFinished(async () => { channel.close(); await channel.ended })
    await client.request('auth', authRequest({ ...limits, killGraceMs: 2000 }))
    client.enableFileStreams()
    const paths = [request.remotePath, `${request.remotePath}-second`]
    await Promise.all(paths.map(path => client.request('copy', { direction: 'upload', path }, undefined, {
      fileStream: { direction: 'upload', transfer: sender => sender.send(Buffer.from(path)) },
    })))
    for (const path of paths) expect(await readFile(path, 'utf8')).toBe(path)
  })

  it('settles daemon shutdown even if the transport drops a pending reply write', async () => {
    const input = new PassThrough()
    const controller = new AbortController()
    const writeStarted = Promise.withResolvers<undefined>()
    let releaseWrite: (() => void) | undefined
    const output = new Writable({
      write(_bytes, _encoding, callback) {
        releaseWrite = callback
        writeStarted.resolve(undefined)
      },
    })
    const reason = new Error('copy channel stopped')
    const ended = serveConnection({ input, output, mechanisms: ['transport'], authTimeoutMs: 30_000, signal: controller.signal })
    onTestFinished(async () => { controller.abort(reason); releaseWrite?.(); await ended })
    input.write(frame({ type: 'request', id: 1, method: 'copy', params: {} }))
    await writeStarted.promise
    let closed: Error | undefined
    void ended.then((result) => { closed = result })
    controller.abort(reason)
    await expect.poll(() => closed).toBe(reason)
    expect(output.listenerCount('close')).toBe(0)
  })

  it('refuses file bytes before authentication', async () => {
    const channel = daemonChannel()
    channel.output.write(frame({ type: 'stream', id: 1, reply: false, data: Buffer.of(1) }))
    expect((await channel.ended).message).toContain('Unexpected file stream')
  })

  it('rejects malformed authenticated copy parameters', async () => {
    const { registry, handle, register, request } = await fixture()
    register({ open: async () => daemonChannel() })
    await expect(registry.copy(handle, { ...request, remotePath: 'relative-path' }, { signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: 'EXEC_HOST_COPY_FAILED' })
    await expect(stat(request.localPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports a daemon read failure while the receiver is still connected', async () => {
    const { registry, handle, register, request } = await fixture()
    register({ open: async () => daemonChannel() })
    const pending = registry.copy(handle, request, { signal: new AbortController().signal })
    await expect(pending).rejects.toMatchObject({ code: 'EXEC_HOST_COPY_FAILED' })
    await expect(pending).rejects.toThrow(/ENOENT.*source/)
    await expect(stat(request.localPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('cancels a download when decoding fails before the sender ends its stream', async () => {
    const { registry, handle, register, request } = await fixture()
    const cancelled = Promise.withResolvers<undefined>()
    register({ open: async () => scriptedChannel(async (_method, _params, signal, lane) => {
      signal.addEventListener('abort', () => { cancelled.resolve(undefined) }, { once: true })
      await lane!.sender!.send(Buffer.from('not a Zstandard frame'))
      await cancelled.promise
      signal.throwIfAborted()
    }) })
    const copying = registry.copy(handle, request, { signal: AbortSignal.timeout(10_000), compression: true })
    await expect(copying).rejects.toMatchObject({ code: 'EXEC_HOST_COPY_FAILED' })
    await expect(stat(request.localPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each([
    { chunks: ['text'], message: 'channel delivered text' },
    { chunks: failedInput('input failed'), message: 'input failed' },
    { chunks: [lengthPrefix(64 * 1024 + 1)], message: 'frames hold 1 to 1024 bytes' },
    { chunks: [lengthPrefix(1), Buffer.from([1])], message: 'undecodable frame' },
    { chunks: [Buffer.alloc(2), Buffer.alloc(2)], message: 'sent a frame of 0 bytes' },
  ])('reports a copy connection that fails its handshake as unreachable: $message', async ({ chunks, message }) => {
    const { registry, handle, register, request } = await fixture()
    register({ open: async () => replyChannel(chunks) })
    const pending = registry.copy(handle, request, { signal: new AbortController().signal })
    await expect(pending).rejects.toMatchObject({ code: 'EXEC_HOST_UNREACHABLE' })
    await expect(pending).rejects.toThrow(message)
    await expect(stat(request.localPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
