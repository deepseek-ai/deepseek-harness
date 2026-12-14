/** File I/O of both ends of a copy. The RPC peer carries the copy's frames and bounds its stream. */
import { constants } from 'node:fs'
import { open, rm } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout } from 'node:timers/promises'
import { createZstdCompress, createZstdDecompress } from 'node:zlib'
import { z } from 'zod'
import { STREAM_CHUNK_BYTES, streamFault, type StreamInbox, type StreamSender } from './byte-stream.ts'
import type { RpcFileStream, RpcPeer } from './protocol.ts'
import type { ExecHostCopyOptions, ExecHostCopyRequest } from './types.ts'

/** The options of a `copy` frame. */
const copySettings = z.object({
  maxBytesPerSecond: z.number().int().positive().optional(),
  compression: z.boolean().optional(),
}).strict()
const copyPath = z.string().refine(path => isAbsolute(path) && !path.includes('\0'), 'A file-copy path is absolute and has no NUL byte')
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

/** Run one end of a copy: send the file at `path` over the stream, or write the stream's bytes to a new file at `path`. */
async function transferFile(
  path: string, stream: RpcFileStream, settings: CopySettings, signal: AbortSignal, onProgress?: Progress,
): Promise<void> {
  if (stream.sender === undefined) await receiveFile(path, stream.inbox, settings, signal, onProgress)
  else await sendFile(path, stream.sender, settings, onProgress)
}

/**
 * Request a copy from the daemon and run the dsh host's end of it.
 * @param peer - the authenticated RPC peer of the execution host's copy connection.
 * @param request - copy direction and absolute paths.
 * @param options - cancellation and transfer settings.
 */
export async function copyOnPeer(peer: RpcPeer, request: ExecHostCopyRequest, options: ExecHostCopyOptions): Promise<void> {
  const { direction, localPath, remotePath } = request
  const { signal, maxBytesPerSecond, compression, onProgress } = options
  const settings = { maxBytesPerSecond, compression }
  await peer.copy(direction, remotePath, settings, stream => transferFile(localPath, stream, settings, signal, onProgress), signal)
}

/**
 * Serve a copy on the daemon without invoking a worker or `define`.
 * @param path - the untrusted path of the daemon's file.
 * @param options - the untrusted transfer options.
 * @param stream - the daemon's end of the copy's stream.
 * @param signal - aborts file I/O on cancellation or disconnect.
 */
export async function serveCopy(path: string, options: unknown, stream: RpcFileStream, signal: AbortSignal): Promise<void> {
  await transferFile(copyPath.parse(path), stream, copySettings.parse(options), signal)
}
