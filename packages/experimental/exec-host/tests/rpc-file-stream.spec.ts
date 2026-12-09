import { PassThrough, Writable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { RpcPeer, type RpcFileStream, type RpcHandler, type RpcLimits } from '../src/protocol.ts'
import { STREAM_WINDOW } from '../src/byte-stream.ts'
import { decodeFrames, frame } from './fixtures/frames.ts'

const limits: RpcLimits = { maxFrameBytes: 1024, maxMessageBytes: 1024, maxPending: 2, cancelGraceMs: 500 }

function peers(handler: RpcHandler) {
  const input = new PassThrough()
  const output = new PassThrough()
  const client = new RpcPeer(input, output, limits)
  const server = new RpcPeer(output, input, limits, handler)
  client.enableFileStreams()
  server.enableFileStreams()
  onTestFinished(() => { client.close(new Error('test finished')); server.close(new Error('test finished')) })
  return { client, server }
}

function raw(limitsForPeer = limits, fileStreams = true, handler?: RpcHandler) {
  const input = new PassThrough()
  const output = new PassThrough()
  output.resume()
  const peer = new RpcPeer(input, output, limitsForPeer, handler)
  if (fileStreams) peer.enableFileStreams()
  onTestFinished(() => { peer.close(new Error('test finished')) })
  return { peer, input, output }
}

async function collect(source: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  for await (const chunk of source) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function dataFrame(id: number, reply: number, bytes = Buffer.of(1)): Buffer {
  return frame({ type: 'stream', id, reply: reply === 1, data: bytes })
}

describe('RPC file data frames', () => {
  it('returns credits and carries a file larger than the RPC message limit', async () => {
    const data = Buffer.alloc(180 * 1024, 0x41)
    const { client } = peers(async (_method, _params, _signal, lane) => {
      expect(await collect(lane!.inbox!.bytes())).toEqual(data)
      return 'written'
    })
    await expect(client.copy('', undefined, { direction: 'upload', transfer: sender => sender.send(data) })).resolves.toBe('written')
  })

  it('does not expose success until the receiver has finished its file I/O', async () => {
    const read = Promise.withResolvers<undefined>()
    const stored = Promise.withResolvers<undefined>()
    const { client } = peers(async (_method, _params, _signal, lane) => {
      await lane!.sender!.send(Buffer.from('bytes'))
      return 'sent'
    })
    let settled = false
    const copying = client.copy('', undefined, { direction: 'download', transfer: async (inbox) => {
      expect((await collect(inbox.bytes())).toString()).toBe('bytes')
      read.resolve(undefined)
      await stored.promise
    } }).then((result) => { settled = true; return result })
    onTestFinished(() => { stored.resolve(undefined) })
    await read.promise
    await setImmediate()
    expect(settled).toBe(false)
    stored.resolve(undefined)
    await expect(copying).resolves.toBe('sent')
  })

  it('rejects a download cancelled after a successful RPC reply but before local I/O completes', async () => {
    const drained = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const { client } = peers(async (_method, _params, _signal, lane) => { await lane!.sender!.send(Buffer.of(1)) })
    const stop = new AbortController()
    const reason = new Error('local file write cancelled')
    const copying = client.copy('', undefined, { direction: 'download', transfer: async (inbox) => {
      await collect(inbox.bytes())
      drained.resolve(undefined)
      await release.promise
      stop.signal.throwIfAborted()
    } }, stop.signal, true)
    onTestFinished(() => { release.resolve(undefined) })
    const failed = expect(copying).rejects.toBe(reason)
    await drained.promise
    await setImmediate()
    stop.abort(reason)
    release.resolve(undefined)
    await failed
  })

  it('does not accept a copy result when the queued end frame could not be written', async () => {
    const input = new PassThrough()
    const held = Promise.withResolvers<(error?: Error | null) => void>()
    const output = new Writable({ writev(_chunks, callback) { held.resolve(callback) } })
    const peer = new RpcPeer(input, output, limits)
    peer.enableFileStreams()
    onTestFinished(() => { peer.close(new Error('test finished')) })
    const started = Promise.withResolvers<() => boolean>()
    const copying = peer.copy('', undefined, { direction: 'upload', transfer: async (sender) => {
      started.resolve(() => sender.ended)
    } })
    const reason = new Error('queued data could not be written')
    const failed = expect(copying).rejects.toBe(reason)
    const finishControlWrite = await held.promise
    const endQueued = await started.promise
    await vi.waitFor(() => { expect(endQueued()).toBe(true) })
    input.write(frame({ type: 'result', id: 1, value: 'premature' }))
    await setImmediate()
    finishControlWrite(reason)
    await failed
  })

  it.each([true, false])('unblocks a pending write when a channel closes (emitClose %s)', async (emitClose) => {
    const input = new PassThrough()
    const held = Promise.withResolvers<undefined>()
    let release: (() => void) | undefined
    const output = new Writable({
      emitClose,
      writev(chunks, callback) {
        const [written] = decodeFrames(Buffer.concat(chunks.map(({ chunk }) => chunk as Buffer)))
        if (written?.type !== 'stream') {
          callback()
          return
        }
        release = callback
        held.resolve(undefined)
      },
    })
    const peer = new RpcPeer(input, output, limits)
    onTestFinished(() => { peer.close(new Error('test finished')); release?.() })
    peer.enableFileStreams()
    const copying = peer.copy('', undefined, { direction: 'upload', transfer: sender => sender.send(Buffer.of(1)) })
    await held.promise
    if (emitClose) output.destroy()
    else peer.close(new Error('peer stopped'))
    await expect(copying).rejects.toThrow(emitClose ? 'output closed during a write' : 'peer stopped')
    expect(output.listenerCount('close')).toBe(0)
  })

  it.each(['upload', 'download'] as const)('rejects premature success for a %s', async (direction) => {
    const { peer, input } = raw()
    const held = Promise.withResolvers<undefined>()
    const started = Promise.withResolvers<AbortSignal>()
    onTestFinished(() => { held.resolve(undefined) })
    const stream: RpcFileStream = direction === 'upload'
      ? { direction, transfer: (sender) => { started.resolve(sender.signal); return held.promise } }
      : { direction, transfer: async (inbox) => { await collect(inbox.bytes()) } }
    const copying = peer.copy('', undefined, stream)
    const rejected = expect(copying).rejects.toThrow('answered before ending a file stream')
    const sending = direction === 'upload' ? await started.promise : undefined
    input.write(frame({ type: 'result', id: 1, value: 'premature' }))
    if (sending !== undefined) await vi.waitFor(() => { expect(sending.aborted).toBe(true) })
    held.resolve(undefined)
    await rejected
  })

  it('sizes each stream frame to fit maxFrameBytes with its metadata', async () => {
    const data = Buffer.alloc(8 * limits.maxFrameBytes, 0x42)
    const input = new PassThrough()
    const output = new PassThrough()
    const written: Buffer[] = []
    output.on('data', (chunk: Buffer) => { written.push(chunk) })
    const client = new RpcPeer(input, output, limits)
    const server = new RpcPeer(output, input, limits, async (_method, _params, _signal, lane) => {
      expect(await collect(lane!.inbox!.bytes())).toEqual(data)
    })
    client.enableFileStreams()
    server.enableFileStreams()
    onTestFinished(() => { client.close(new Error('test finished')); server.close(new Error('test finished')) })
    await client.copy('', undefined, { direction: 'upload', transfer: sender => sender.send(data) })
    const bytes = Buffer.concat(written)
    const sizes: number[] = []
    for (let offset = 0; offset < bytes.length; offset += 4 + bytes.readUInt32BE(offset)) sizes.push(bytes.readUInt32BE(offset))
    expect(Math.max(...sizes)).toBeLessThanOrEqual(limits.maxFrameBytes)
    expect(decodeFrames(bytes).filter(written => written.type === 'stream').length).toBeLessThan(11)
  })

  it('serves an upload whose copy frame and first stream frame arrive in the same read', async () => {
    const served = Promise.withResolvers<{ method: string; params: unknown; data: Buffer }>()
    const { input } = raw(limits, true, async (method, params, _signal, lane) => {
      served.resolve({ method, params, data: await collect(lane!.inbox!.bytes()) })
    })
    input.write(Buffer.concat([
      frame({ type: 'copy', id: 1, direction: 'upload', path: '/remote/file', options: { compression: true } }),
      dataFrame(1, 0, Buffer.from('first')), dataFrame(1, 0, Buffer.alloc(0)),
    ]))
    await expect(served.promise).resolves.toEqual({
      method: 'copy', params: { path: '/remote/file', options: { compression: true } }, data: Buffer.from('first'),
    })
  })

  it('refuses a copy frame on a connection without file streams enabled', async () => {
    const { peer, input } = raw(limits, false, async () => undefined)
    input.write(frame({ type: 'copy', id: 1, direction: 'download', path: '/remote/file', options: {} }))
    expect((await peer.closed).message).toContain('Unexpected file stream')
  })

  it('closes on a request frame that carries fileStream', async () => {
    const handler = vi.fn<RpcHandler>(async () => undefined)
    const { peer, input } = raw(limits, true, handler)
    input.write(frame({ type: 'request', id: 1, method: 'copy', params: {}, fileStream: 'upload' }))
    expect((await peer.closed).message).toMatch(/unrecognized key/i)
    expect(handler).not.toHaveBeenCalled()
  })

  it('carries a copy frame larger than maxFrameBytes as parts', async () => {
    const path = `/${'a'.repeat(3000)}`
    const data = Buffer.from('file bytes')
    const input = new PassThrough()
    const output = new PassThrough()
    const written: Buffer[] = []
    output.on('data', (chunk: Buffer) => { written.push(chunk) })
    const wide = { ...limits, maxMessageBytes: 64 * 1024 }
    const client = new RpcPeer(input, output, wide)
    const server = new RpcPeer(output, input, wide, async (method, params, _signal, lane) => {
      expect([method, params]).toEqual(['copy', { path, options: {} }])
      return await collect(lane!.inbox!.bytes())
    })
    client.enableFileStreams()
    server.enableFileStreams()
    onTestFinished(() => { client.close(new Error('test finished')); server.close(new Error('test finished')) })
    await expect(client.copy(path, {}, { direction: 'upload', transfer: sender => sender.send(data) })).resolves.toEqual(data)
    const parts = decodeFrames(Buffer.concat(written)).filter(sent => sent.type === 'part')
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.every(part => part.reply === false)).toBe(true)
  })

  it('refuses stream data larger than a chunk', async () => {
    const { peer, input } = raw({ ...limits, maxFrameBytes: 1024 * 1024, maxMessageBytes: 1024 * 1024 })
    input.write(dataFrame(1, 0, Buffer.alloc(64 * 1024 + 1)))
    await peer.closed
    expect(peer.failed).toBe(true)
  })

  it('refuses a peer that tries to increase the fixed stream window', async () => {
    const { peer, input } = raw()
    const held = Promise.withResolvers<undefined>()
    const copying = peer.copy('', undefined, { direction: 'upload', transfer: () => held.promise })
    input.write(frame({ type: 'credit', id: 1, reply: false, slots: STREAM_WINDOW }))
    held.resolve(undefined)
    await expect(copying).rejects.toThrow('excess stream credit')
  })

  it('refuses file requests and credits on a connection without file streams enabled', async () => {
    const { peer, input } = raw(limits, false)
    await expect(peer.copy('', undefined, { direction: 'upload', transfer: async () => {} }))
      .rejects.toThrow('Unexpected file stream')
    input.write(frame({ type: 'credit', id: 1, reply: false, slots: 1 }))
    expect((await peer.closed).message).toContain('Unexpected file stream')
  })

  it('refuses file bytes on a connection without file streams enabled', async () => {
    const { peer, input } = raw(limits, false)
    input.write(dataFrame(1, 0))
    expect((await peer.closed).message).toContain('Unexpected file stream')
  })

  it('refuses file bytes sent in the wrong direction', async () => {
    const { peer, input } = raw()
    const produce = Promise.withResolvers<undefined>()
    const copying = peer.copy('', undefined, { direction: 'upload', transfer: () => produce.promise })
    input.write(dataFrame(1, 1))
    await peer.closed
    produce.resolve(undefined)
    await expect(copying).rejects.toThrow('file bytes in the wrong direction')
  })

  it.each([
    { fault: 'past the advertised window', frames: Array.from({ length: STREAM_WINDOW + 1 }, () => dataFrame(1, 1)) },
    { fault: 'after a terminal frame', frames: [dataFrame(1, 1, Buffer.alloc(0)), dataFrame(1, 1)] },
  ])('refuses a frame $fault before a slow consumer takes it', async ({ frames }) => {
    const { peer, input } = raw()
    const read = Promise.withResolvers<undefined>()
    const copying = peer.copy('', undefined, { direction: 'download', transfer: async (inbox) => {
      await read.promise
      await collect(inbox.bytes())
    } })
    input.write(Buffer.concat(frames))
    await peer.closed
    read.resolve(undefined)
    await expect(copying).rejects.toThrow('after its end or beyond its credit')
  })

  it('ignores in-flight file data after cancellation while waiting for the remote answer', async () => {
    const { peer, input } = raw()
    const stop = new AbortController()
    const started = Promise.withResolvers<undefined>()
    const copying = peer.copy('', undefined, { direction: 'download', transfer: async (inbox) => {
      started.resolve(undefined)
      await collect(inbox.bytes())
    } }, stop.signal, true)
    await started.promise
    stop.abort(new Error('cancelled locally'))
    input.write(Buffer.concat([dataFrame(1, 1), frame({ type: 'error', id: 1, error: { name: 'Error', message: 'cancelled remotely' } })]))
    await expect(copying).rejects.toThrow('cancelled remotely')
    expect(peer.failed).toBe(false)
  })

  it('does not open the local file when the request is cancelled during its initial write', async () => {
    const { peer, output } = raw()
    const stop = new AbortController()
    const reason = new Error('cancelled during write')
    output.once('data', () => { stop.abort(reason) })
    const transfer = vi.fn(async () => {})
    await expect(peer.copy('', undefined, { direction: 'upload', transfer }, stop.signal)).rejects.toBe(reason)
    expect(transfer).not.toHaveBeenCalled()
  })
})
