/** File I/O for a copy request. The RPC peer carries control and owns the bounded stream. */
import { constants } from 'node:fs'
import { open, rm } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout } from 'node:timers/promises'
import { createZstdCompress, createZstdDecompress } from 'node:zlib'
import { z } from 'zod'
import { STREAM_CHUNK_BYTES, streamFault, type StreamInbox, type StreamSender } from './byte-stream.ts'
import type { RpcFileLane, RpcFileStream, RpcPeer } from './protocol.ts'
import type { ExecHostCopyOptions, ExecHostCopyRequest } from './types.ts'

const copySettings = z.object({
  maxBytesPerSecond: z.number().int().positive().optional(),
  compression: z.boolean().optional(),
}).strict()
/** The path and options of a `copy` frame, as the RPC peer hands them to the serving peer. */
const copyRequest = z.object({
  path: z.string().refine(path => isAbsolute(path) && !path.includes('\0')),
  options: copySettings,
}).strict()
type CopySettings = z.infer<typeof copySettings>
type Progress = ExecHostCopyOptions['onProgress']

/** Pass file bytes through while reporting how many have passed. */
function counted(onProgress: Progress): Transform {
  let bytes = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length
      onProgress?.(bytes)
      done(null, chunk)
    },
  })
}

async function sendFile(path: string, sender: StreamSender, settings: CopySettings, onProgress?: Progress): Promise<void> {
  const { signal } = sender
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    if (!(await file.stat()).isFile()) throw streamFault(`File-copy source is not a regular file: ${path}`)
    signal.throwIfAborted()
    let next = 0
    const send = async (chunk: Buffer): Promise<void> => {
      const wait = next - performance.now()
      if (wait > 0) await setTimeout(Math.ceil(wait), undefined, { signal })
      if (settings.maxBytesPerSecond !== undefined) next = performance.now() + chunk.length * 1000 / settings.maxBytesPerSecond
      signal.throwIfAborted()
      await sender.send(chunk)
    }
    const sink = new Writable({ write(chunk: Buffer, _encoding, done) { void send(chunk).then(() => { done() }, done) } })
    const source = file.createReadStream({ highWaterMark: STREAM_CHUNK_BYTES })
    if (settings.compression === true) await pipeline(source, counted(onProgress), createZstdCompress(), sink, { signal })
    else await pipeline(source, counted(onProgress), sink, { signal })
  } finally {
    await file.close()
  }
}

async function receiveFile(
  path: string, inbox: StreamInbox, settings: CopySettings, signal: AbortSignal, onProgress?: Progress,
): Promise<void> {
  signal.throwIfAborted()
  const file = await open(path, 'wx', 0o600)
  const destination = file.createWriteStream()
  const decompressor = settings.compression === true ? createZstdDecompress() : undefined
  // A failed sink must release any pending read before the pipeline can finish cancelling its source.
  const failed = (error: Error): void => { inbox.fail(error) }
  destination.once('error', failed)
  decompressor?.once('error', failed)
  try {
    try {
      if (decompressor === undefined) await pipeline(inbox.bytes(), counted(onProgress), destination, { signal })
      else await pipeline(inbox.bytes(), decompressor, counted(onProgress), destination, { signal })
    } finally {
      destination.off('error', failed)
      decompressor?.off('error', failed)
      await file.close()
    }
  } catch (error) {
    await rm(path, { force: true })
    throw error
  }
}

/**
 * Run a copy without a worker on a connection with file streams enabled.
 * @param peer - the authenticated RPC peer of the execution host's copy connection.
 * @param request - copy direction and absolute paths.
 * @param options - cancellation and transfer settings.
 */
export async function copyOnPeer(peer: RpcPeer, request: ExecHostCopyRequest, options: ExecHostCopyOptions): Promise<void> {
  const { direction, localPath, remotePath } = request
  const { signal, maxBytesPerSecond, compression, onProgress } = options
  const settings = { maxBytesPerSecond, compression }
  const fileStream: RpcFileStream = direction === 'upload'
    ? { direction, transfer: sender => sendFile(localPath, sender, settings, onProgress) }
    : { direction, transfer: inbox => receiveFile(localPath, inbox, settings, signal, onProgress) }
  const result = await peer.copy(remotePath, settings, fileStream, signal, true)
  z.undefined().parse(result)
}

/**
 * Serve a file request on the daemon without invoking a worker or `define`.
 * @param params - the untrusted path and options of the peer's `copy` frame.
 * @param stream - the stream the RPC peer opened for that frame's direction; absent for any other request.
 * @param signal - aborts file I/O on cancellation or disconnect.
 */
export async function serveCopy(params: unknown, stream: RpcFileLane | undefined, signal: AbortSignal): Promise<void> {
  if (stream === undefined) throw streamFault('A file copy starts with a copy frame')
  const { path, options } = copyRequest.parse(params)
  if (stream.sender !== undefined) await sendFile(path, stream.sender, options)
  else await receiveFile(path, stream.inbox, options, signal)
}
