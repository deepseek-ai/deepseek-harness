/** The companion process over a real local socket and a scripted Computer Use launcher. */
import { once } from 'node:events'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CuaCompanionLauncher, CuaCompanionRequest } from '@deepseek-ai/dsh-cua'
import { afterEach, expect, test, vi } from 'vitest'
import { companionSocketPath, startCompanion } from '../src/companion.ts'

const executable = '/Applications/DSH Desktop.app/Contents/Resources/dsh-app-cast-helper'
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
function launcher(behavior: (request: CuaCompanionRequest) => Promise<{ pid: number }>) {
  const requests: CuaCompanionRequest[] = []
  const holds: AbortSignal[] = []
  const launch: CuaCompanionLauncher['launch'] = async (request, signal) => {
    requests.push(request)
    holds.push(signal)
    return behavior(request)
  }
  return { requests, holds, launch }
}

/** Connect to the Host's socket as the started companion would. */
async function companion(request: CuaCompanionRequest): Promise<Socket> {
  const socket = connect(request.socket)
  sockets.push(socket)
  await once(socket, 'connect')
  return socket
}

test('the socket carries the companion\'s standard streams, and its close is the companion\'s exit', async () => {
  let peer: Socket | undefined
  const l = launcher(async (request) => { peer = await companion(request); peer.write('ready\n'); return { pid: 1 } })
  const process = startCompanion(l, executable)
  expect(await once(process.stdout!, 'data')).toEqual([Buffer.from('ready\n')])
  expect(l.requests).toMatchObject([{ executable, arguments: [] }])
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
  const process = startCompanion(l, executable)
  await expect(process.done).rejects.toThrow('Companion executable is not signed by this application\'s team')
  expect(l.holds[0]?.aborted).toBe(true)
  const written = Promise.withResolvers<Error | null | undefined>()
  process.stdin!.on('error', () => {})
  process.stdin!.write('start\n', (error) => { written.resolve(error) })
  expect(await written.promise).toBeInstanceOf(Error)
  await expect(process.waitForExit()).resolves.toBe(true)
})

test('terminating before the companion connects abandons the start', async () => {
  const pending = Promise.withResolvers<{ pid: number }>()
  const l = launcher(() => pending.promise)
  const process = startCompanion(l, executable)
  await vi.waitFor(() => { expect(l.requests).toHaveLength(1) })
  const kill = vi.spyOn(globalThis.process, 'kill').mockImplementation(() => true)
  process.terminate()
  await expect(process.done).rejects.toThrow('The application capture companion was terminated.')
  expect(l.holds[0]?.aborted).toBe(true)
  expect(kill).not.toHaveBeenCalled()
  // Ending the input of a companion that never connected completes without a peer.
  const finished = once(process.stdin!, 'finish')
  process.stdin!.end()
  await finished
  pending.resolve({ pid: 7 })
})

test('input after the companion closed its connection fails that input and reports the exit', async () => {
  let peer: Socket | undefined
  const l = launcher(async (request) => { peer = await companion(request); return { pid: 9 } })
  const process = startCompanion(l, executable)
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

test('terminating a running companion closes its connection and kills the process', async () => {
  const l = launcher(async (request) => { await companion(request); return { pid: 4242 } })
  const process = startCompanion(l, executable)
  await vi.waitFor(() => { expect(l.holds).toHaveLength(1) })
  const kill = vi.spyOn(globalThis.process, 'kill').mockImplementation(() => { throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' }) })
  await vi.waitFor(() => { expect(sockets[0]?.readyState).toBe('open') })
  await vi.waitFor(() => { process.terminate(); expect(kill).toHaveBeenCalledWith(4242, 'SIGKILL') })
  await expect(process.done).rejects.toThrow('terminated')
  await once(sockets[0]!, 'close')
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
  const l = launcher(async () => ({ pid: 1 }))
  const process = startCompanion(l, executable)
  await expect(process.done).rejects.toMatchObject({ syscall: 'listen' })
  expect(l.requests).toEqual([])
})
