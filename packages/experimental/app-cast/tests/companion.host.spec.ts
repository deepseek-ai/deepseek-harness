/** The companion process over a real local socket and a scripted Computer Use launcher. */
import { once } from 'node:events'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CuaCompanionLauncher } from '@deepseek-ai/dsh-cua'
import { afterEach, expect, test, vi } from 'vitest'
import { companionSocketPath, startCompanion } from '../src/host/companion.ts'

const naming = vi.hoisted(() => ({ bytes: undefined as Buffer | undefined }))
vi.mock('node:crypto', async (original) => {
  const actual = await original<typeof import('node:crypto')>()
  return { ...actual, randomBytes: (size: number) => naming.bytes ?? actual.randomBytes(size) }
})

const sockets: Socket[] = []
const servers: Server[] = []
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy()
  for (const server of servers.splice(0)) server.close()
  naming.bytes = undefined
  vi.restoreAllMocks()
})

/** A launcher whose helper behaves as `behavior` says; the companion side of the socket is the test's. */
function launcher(behavior: (path: string) => Promise<void>) {
  const requests: { kind: 'app-cast'; socket: string }[] = []
  const holds: AbortSignal[] = []
  const startCompanion: CuaCompanionLauncher['startCompanion'] = async (kind, socket, signal) => {
    requests.push({ kind, socket })
    holds.push(signal)
    return behavior(socket)
  }
  return { requests, holds, startCompanion }
}

/** Connect to the Host's socket as the started companion would. */
async function companion(path: string): Promise<Socket> {
  const socket = connect(path)
  sockets.push(socket)
  await once(socket, 'connect')
  return socket
}

test('the socket carries the companion\'s standard streams, and its close is the companion\'s exit', async () => {
  let peer: Socket | undefined
  const l = launcher(async (path) => { peer = await companion(path); peer.write('ready\n') })
  const process = startCompanion(l)
  expect(await once(process.stdout!, 'data')).toEqual([Buffer.from('ready\n')])
  expect(l.requests.map(({ kind }) => kind)).toEqual(['app-cast'])
  expect(l.requests[0]?.socket).toMatch(/[/\\]dsh-app-cast-[0-9a-f]{12}(?:\.sock)?$/u)
  const received = once(peer!, 'data')
  process.stdin!.write('start\n')
  expect(await received).toEqual([Buffer.from('start\n')])
  expect(l.holds[0]?.aborted).toBe(false)
  // Ending the input ends the companion, which closes its side.
  process.stdin!.end()
  await once(peer!, 'end')
  peer!.end()
  await expect(process.done).resolves.toEqual({ exitCode: 0, signal: null })
  await expect(process.waitForExit()).resolves.toBe(true)
  expect(l.holds[0]?.aborted).toBe(true)
})

test('a refused start rejects the process, fails later input and releases the hold', async () => {
  const l = launcher(async () => { throw new Error('Companion executable is not signed by this application\'s team') })
  const process = startCompanion(l)
  await expect(process.done).rejects.toThrow('Companion executable is not signed by this application\'s team')
  expect(l.holds[0]?.aborted).toBe(true)
  const written = Promise.withResolvers<Error | null | undefined>()
  process.stdin!.on('error', () => {})
  process.stdin!.write('start\n', (error) => { written.resolve(error) })
  expect(await written.promise).toBeInstanceOf(Error)
  await expect(process.waitForExit()).resolves.toBe(true)
})

test('a connected socket cannot publish output before the helper confirms startup', async () => {
  const reply = Promise.withResolvers<undefined>()
  const l = launcher(async (path) => {
    const peer = await companion(path)
    peer.end('ready\n')
    await reply.promise
  })
  const process = startCompanion(l)
  await vi.waitFor(() => { expect(sockets[0]?.writableEnded).toBe(true) })
  expect(process.stdout!.readableLength).toBe(0)
  reply.reject(new Error('spawn failed'))
  await expect(process.done).rejects.toThrow('spawn failed')
  expect(process.stdout!.readableLength).toBe(0)
})

test('terminating before the companion connects abandons the start', async () => {
  const pending = Promise.withResolvers<undefined>()
  const l = launcher(() => pending.promise)
  const process = startCompanion(l)
  await vi.waitFor(() => { expect(l.requests).toHaveLength(1) })
  process.terminate()
  await expect(process.done).rejects.toThrow('The application capture companion was terminated.')
  expect(l.holds[0]?.aborted).toBe(true)
  // Ending the input of a companion that never connected completes without a peer.
  const finished = once(process.stdin!, 'finish')
  process.stdin!.end()
  await finished
  pending.resolve(undefined)
})

test('companion EOF settles the exit and releases the launcher without another command', async () => {
  const l = launcher(async (path) => { await companion(path) })
  const process = startCompanion(l)
  process.stdout!.resume()
  const ended = once(process.stdout!, 'end')
  await vi.waitFor(() => { expect(sockets[0]?.readyState).toBe('open') })
  sockets[0]!.destroy()
  await ended
  await expect(process.done).resolves.toEqual({ exitCode: 0, signal: null })
  expect(l.holds[0]?.aborted).toBe(true)
})

test('input after the companion closed its connection fails that input and reports the exit', async () => {
  let peer: Socket | undefined
  const l = launcher(async (path) => { peer = await companion(path) })
  const process = startCompanion(l)
  await vi.waitFor(() => { expect(peer?.readyState).toBe('open') })
  process.stdout!.resume()
  const ended = once(process.stdout!, 'end')
  peer!.destroy()
  await Promise.all([once(peer!, 'close'), ended])
  const written = Promise.withResolvers<Error | null | undefined>()
  process.stdin!.on('error', () => {})
  process.stdin!.write('start\n', (error) => { written.resolve(error) })
  expect(await written.promise).toBeInstanceOf(Error)
  await expect(process.done).resolves.toEqual({ exitCode: 0, signal: null })
})

test('terminating a running companion closes its connection and releases its owner', async () => {
  const l = launcher(async (path) => { await companion(path) })
  const process = startCompanion(l)
  await vi.waitFor(() => { expect(l.holds).toHaveLength(1) })
  await vi.waitFor(() => { expect(sockets[0]?.readyState).toBe('open') })
  const closed = once(sockets[0]!, 'close')
  process.terminate()
  await expect(process.done).rejects.toThrow('terminated')
  await closed
  expect(l.holds[0]?.aborted).toBe(true)
})

test('the listener is a named pipe on Windows and a socket file in the temporary directory elsewhere', () => {
  expect(companionSocketPath('win32', 'dsh-app-cast-0a')).toBe('\\\\.\\pipe\\dsh-app-cast-0a')
  expect(companionSocketPath('darwin', 'dsh-app-cast-0a')).toBe(join(tmpdir(), 'dsh-app-cast-0a.sock'))
})

test('a listener that cannot be created rejects the process', async () => {
  naming.bytes = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(6)))
  const taken = createServer()
  servers.push(taken)
  taken.listen(companionSocketPath(globalThis.process.platform, `dsh-app-cast-${naming.bytes.toString('hex')}`))
  await once(taken, 'listening')
  const l = launcher(async () => {})
  const process = startCompanion(l)
  await expect(process.done).rejects.toMatchObject({ syscall: 'listen' })
  expect(l.requests).toEqual([])
})
