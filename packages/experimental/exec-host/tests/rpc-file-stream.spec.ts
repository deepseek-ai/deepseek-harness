import { PassThrough, Writable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { RpcPeer, type RpcCopyHandler, type RpcFileStream, type RpcLimits } from '../src/protocol.ts'
import { STREAM_WINDOW } from '../src/byte-stream.ts'
import { decodeFrames, frame } from './fixtures/frames.ts'

const limits: RpcLimits = { maxFrameBytes: 1024, maxMessageBytes: 1024, maxPending: 2, cancelGraceMs: 500 }

/** Two connected peers, of which the server serves copies; `sent` decodes the frames the client has written. */
function peers(serve: RpcCopyHandler, peerLimits = limits) {
  const input = new PassThrough()
  const output = new PassThrough()
  const written: Buffer[] = []
  output.on('data', (chunk: Buffer) => { written.push(chunk) })
  const client = new RpcPeer(input, output, peerLimits)
  const server = new RpcPeer(output, input, peerLimits, undefined, { copyHandler: serve })
  onTestFinished(() => { client.close(new Error('test finished')); server.close(new Error('test finished')) })
  return { client, server, sent: () => Buffer.concat(written) }
}

/** One peer whose input the test writes. */
function raw(peerLimits = limits, serve?: RpcCopyHandler) {
  const input = new PassThrough()
  const output = new PassThrough()
  output.resume()
  const peer = new RpcPeer(input, output, peerLimits, undefined, serve === undefined ? {} : { copyHandler: serve })
  onTestFinished(() => { peer.close(new Error('test finished')) })
  return { peer, input, output }
}

async function collect(source: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  for await (const chunk of source) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function dataFrame(id: number, reply: boolean, bytes = Buffer.of(1)): Buffer {
  return frame({ type: 'stream', id, reply, data: bytes })
}

const send = (data: Uint8Array) => (stream: RpcFileStream): Promise<void> => stream.sender!.send(data)
const receive = async (stream: RpcFileStream): Promise<void> => { await collect(stream.inbox!.bytes()) }

describe('RPC file copies', () => {
  it('returns credits and carries a file larger than the RPC message limit', async () => {
    const data = Buffer.alloc(180 * 1024, 0x41)
    let received: Buffer | undefined
    const { client } = peers(async (_path, _options, stream) => { received = await collect(stream.inbox!.bytes()) })
    await client.copy('upload', '', undefined, send(data))
    expect(received).toEqual(data)
  })

  it('does not expose success until the receiver has finished its file I/O', async () => {
    const read = Promise.withResolvers<undefined>()
    const stored = Promise.withResolvers<undefined>()
    const { client } = peers((_path, _options, stream) => stream.sender!.send(Buffer.from('bytes')))
    let settled = false
    const copying = client.copy('download', '', undefined, async (stream) => {
      expect((await collect(stream.inbox!.bytes())).toString()).toBe('bytes')
      read.resolve(undefined)
      await stored.promise
    }).then(() => { settled = true })
    onTestFinished(() => { stored.resolve(undefined) })
    await read.promise
    await setImmediate()
    expect(settled).toBe(false)
    stored.resolve(undefined)
    await copying
  })

  it('rejects a download cancelled after a successful answer but before local I/O completes', async () => {
    const drained = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const { client } = peers((_path, _options, stream) => stream.sender!.send(Buffer.of(1)))
    const stop = new AbortController()
    const reason = new Error('local file write cancelled')
    const copying = client.copy('download', '', undefined, async (stream) => {
      await receive(stream)
      drained.resolve(undefined)
      await release.promise
      stop.signal.throwIfAborted()
    }, stop.signal)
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
    onTestFinished(() => { peer.close(new Error('test finished')) })
    const started = Promise.withResolvers<() => boolean>()
    const copying = peer.copy('upload', '', undefined, async (stream) => { started.resolve(() => stream.sender!.ended) })
    const reason = new Error('queued data could not be written')
    const failed = expect(copying).rejects.toBe(reason)
    const finishControlWrite = await held.promise
    const endQueued = await started.promise
    await vi.waitFor(() => { expect(endQueued()).toBe(true) })
    input.write(frame({ type: 'result', id: 1, value: undefined }))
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
    const copying = peer.copy('upload', '', undefined, send(Buffer.of(1)))
    await held.promise
    if (emitClose) output.destroy()
    else peer.close(new Error('peer stopped'))
    await expect(copying).rejects.toThrow(emitClose ? 'output closed during a write' : 'peer stopped')
    expect(output.listenerCount('close')).toBe(0)
  })

  it.each(['upload', 'download'] as const)('rejects an answer that precedes the end of the stream of a %s', async (direction) => {
    const { peer, input } = raw()
    const held = Promise.withResolvers<undefined>()
    const started = Promise.withResolvers<AbortSignal | undefined>()
    onTestFinished(() => { held.resolve(undefined) })
    const copying = peer.copy(direction, '', undefined, async (stream) => {
      started.resolve(stream.sender?.signal)
      if (stream.sender === undefined) await receive(stream)
      else await held.promise
    })
    const rejected = expect(copying).rejects.toThrow('answered a copy before its stream ended')
    const sending = await started.promise
    input.write(frame({ type: 'result', id: 1, value: undefined }))
    if (sending !== undefined) await vi.waitFor(() => { expect(sending.aborted).toBe(true) })
    held.resolve(undefined)
    await rejected
  })

  it('sizes each stream frame to fit maxFrameBytes with its metadata', async () => {
    const data = Buffer.alloc(8 * limits.maxFrameBytes, 0x42)
    const { client, sent } = peers((_path, _options, stream) => receive(stream))
    await client.copy('upload', '', undefined, send(data))
    const bytes = sent()
    const sizes: number[] = []
    for (let offset = 0; offset < bytes.length; offset += 4 + bytes.readUInt32BE(offset)) sizes.push(bytes.readUInt32BE(offset))
    expect(Math.max(...sizes)).toBeLessThanOrEqual(limits.maxFrameBytes)
    expect(decodeFrames(bytes).filter(written => written.type === 'stream').length).toBeLessThan(11)
  })

  it('serves an upload whose copy frame and first stream frame arrive in the same read', async () => {
    const served = Promise.withResolvers<{ path: string; options: unknown; data: Buffer }>()
    const { input } = raw(limits, async (path, options, stream) => {
      served.resolve({ path, options, data: await collect(stream.inbox!.bytes()) })
    })
    input.write(Buffer.concat([
      frame({ type: 'copy', id: 1, direction: 'upload', path: '/remote/file', options: { compression: true } }),
      dataFrame(1, false, Buffer.from('first')), dataFrame(1, false, Buffer.alloc(0)),
    ]))
    await expect(served.promise).resolves.toEqual({ path: '/remote/file', options: { compression: true }, data: Buffer.from('first') })
  })

  it('closes on a copy frame when it serves no copies', async () => {
    const { peer, input } = raw()
    input.write(frame({ type: 'copy', id: 1, direction: 'download', path: '/remote/file', options: {} }))
    expect((await peer.closed).message).toContain('unexpected or excessive request')
  })

  it('carries a copy frame larger than maxFrameBytes as parts', async () => {
    const path = `/${'a'.repeat(3000)}`
    const data = Buffer.from('file bytes')
    const served = Promise.withResolvers<{ path: string; data: Buffer }>()
    const { client, sent } = peers(async (requested, _options, stream) => {
      served.resolve({ path: requested, data: await collect(stream.inbox!.bytes()) })
    }, { ...limits, maxMessageBytes: 64 * 1024 })
    await client.copy('upload', path, {}, send(data))
    await expect(served.promise).resolves.toEqual({ path, data })
    const parts = decodeFrames(sent()).filter(written => written.type === 'part')
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.every(part => part.reply === false)).toBe(true)
  })

  it('refuses stream data larger than a chunk', async () => {
    const { peer, input } = raw({ ...limits, maxFrameBytes: 1024 * 1024, maxMessageBytes: 1024 * 1024 })
    input.write(dataFrame(1, false, Buffer.alloc(64 * 1024 + 1)))
    await peer.closed
    expect(peer.failed).toBe(true)
  })

  it('refuses a peer that tries to increase the fixed stream window', async () => {
    const { peer, input } = raw()
    const held = Promise.withResolvers<undefined>()
    const copying = peer.copy('upload', '', undefined, () => held.promise)
    input.write(frame({ type: 'credit', id: 1, reply: false, slots: STREAM_WINDOW }))
    held.resolve(undefined)
    await expect(copying).rejects.toThrow('excess stream credit')
  })

  it('ignores stream and credit frames of no active copy', async () => {
    const { peer, input } = raw()
    input.write(Buffer.concat([
      dataFrame(7, false), dataFrame(7, true),
      frame({ type: 'credit', id: 7, reply: false, slots: 1 }), frame({ type: 'credit', id: 7, reply: true, slots: 1 }),
      // This peer serves no requests, so it closes on the first frame it does not ignore.
      frame({ type: 'request', id: 1, method: 'echo', params: null }),
    ]))
    expect((await peer.closed).message).toContain('unexpected or excessive request')
  })

  it('refuses file bytes sent in the wrong direction', async () => {
    const { peer, input } = raw()
    const produce = Promise.withResolvers<undefined>()
    const copying = peer.copy('upload', '', undefined, () => produce.promise)
    input.write(dataFrame(1, true))
    await peer.closed
    produce.resolve(undefined)
    await expect(copying).rejects.toThrow('file bytes in the wrong direction')
  })

  it.each([
    { fault: 'past the advertised window', frames: Array.from({ length: STREAM_WINDOW + 1 }, () => dataFrame(1, true)) },
    { fault: 'after a terminal frame', frames: [dataFrame(1, true, Buffer.alloc(0)), dataFrame(1, true)] },
  ])('refuses a frame $fault before a slow consumer takes it', async ({ frames }) => {
    const { peer, input } = raw()
    const read = Promise.withResolvers<undefined>()
    const copying = peer.copy('download', '', undefined, async (stream) => {
      await read.promise
      await receive(stream)
    })
    input.write(Buffer.concat(frames))
    await peer.closed
    read.resolve(undefined)
    await expect(copying).rejects.toThrow('after its end or beyond its credit')
  })

  it('ignores file data in flight after a cancellation, while waiting for the answer', async () => {
    const { peer, input } = raw()
    const stop = new AbortController()
    const started = Promise.withResolvers<undefined>()
    const copying = peer.copy('download', '', undefined, async (stream) => {
      started.resolve(undefined)
      await receive(stream)
    }, stop.signal)
    await started.promise
    stop.abort(new Error('cancelled locally'))
    input.write(Buffer.concat([dataFrame(1, true), frame({ type: 'error', id: 1, error: { name: 'Error', message: 'cancelled remotely' } })]))
    await expect(copying).rejects.toThrow('cancelled remotely')
    expect(peer.failed).toBe(false)
  })

  it('does not start file I/O for a copy whose peer closes before its frame is written', async () => {
    const { peer } = raw()
    const transfer = vi.fn(async () => {})
    const copying = peer.copy('upload', '', undefined, transfer)
    peer.close(new Error('peer stopped'))
    await expect(copying).rejects.toThrow('peer stopped')
    expect(transfer).not.toHaveBeenCalled()
  })

  it('does not start file I/O for a copy cancelled while its frame is written', async () => {
    const { peer, input, output } = raw()
    const stop = new AbortController()
    output.once('data', () => {
      stop.abort(new Error('cancelled during write'))
      input.write(frame({ type: 'error', id: 1, error: { name: 'Error', message: 'cancelled remotely' } }))
    })
    const transfer = vi.fn(async () => {})
    await expect(peer.copy('upload', '', undefined, transfer, stop.signal)).rejects.toThrow('cancelled remotely')
    expect(transfer).not.toHaveBeenCalled()
  })
})
