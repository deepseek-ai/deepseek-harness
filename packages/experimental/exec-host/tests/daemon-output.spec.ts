import { once } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import { serveConnection } from '../src/daemon.ts'
import { RpcPeer } from '../src/protocol.ts'
import { authRequest } from './fixtures/auth.ts'
import { shipped } from './fixtures/definitions.ts'

const spawn = vi.hoisted(() => vi.fn<typeof import('node:child_process').spawn>())
vi.mock('node:child_process', async original => ({
  ...await original<typeof import('node:child_process')>(), spawn,
}))
let input: PassThrough | undefined
let closed: Promise<Error> | undefined
let child: ChildProcess | undefined
afterEach(async () => {
  input?.end()
  if (child !== undefined && child.exitCode === null && child.signalCode === null) {
    const stopped = once(child, 'close')
    child.kill('SIGKILL')
    await stopped
  }
  await closed
  input = undefined
  closed = undefined
  child = undefined
  spawn.mockReset()
})

const bytes = (chunk: string | Buffer): Buffer => typeof chunk === 'string' ? Buffer.from(chunk) : chunk
const empty = Buffer.alloc(0)

// Each stream keeps `kept` bytes, 8 unless a case names another: the connection's message limit leaves that much beside
// its 4096-byte margin. The command's chunks are exactly the ones a case lists.
it.each([
  {
    name: 'ignores empty chunks',
    stdout: [empty, 'ab', empty, 'c'], stderr: [empty],
    expected: { stdout: 'abc', stdoutTruncated: false, stderr: '', stderrTruncated: false },
  },
  {
    name: 'keeps small chunks while the stream grows to its capacity, returning only the bytes held, then discards the oldest byte',
    stdout: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], stderr: ['a', 'b', 'c'],
    expected: { stdout: 'bcdefghi', stdoutTruncated: true, stderr: 'abc', stderrTruncated: false },
  },
  {
    name: 'keeps a stream that fills its capacity exactly, decoding a character split across chunks',
    stdout: ['abcde', Buffer.from([0xc3]), Buffer.from([0xa9]), 'f'], stderr: [],
    expected: { stdout: 'abcdeéf', stdoutTruncated: false, stderr: '', stderrTruncated: false },
  },
  {
    name: 'keeps a chunk exactly as long as its capacity, reporting truncation only when it replaced held bytes',
    stdout: ['abcdefgh'], stderr: ['abc', 'defgh', 'ijklmnop'],
    expected: { stdout: 'abcdefgh', stdoutTruncated: false, stderr: 'ijklmnop', stderrTruncated: true },
  },
  {
    name: 'keeps the end of one chunk longer than the capacity',
    stdout: ['0123456789abcdefghij'], stderr: ['ab'],
    expected: { stdout: 'cdefghij', stdoutTruncated: true, stderr: 'ab', stderrTruncated: false },
  },
  {
    name: 'overwrites the oldest bytes of a full stream, splitting a chunk across its end, and returns them in order',
    stdout: ['abcdefgh', 'ijklmn', 'opq'], stderr: ['abc', 'defgh', 'ij'],
    expected: { stdout: 'jklmnopq', stdoutTruncated: true, stderr: 'cdefghij', stderrTruncated: true },
  },
  {
    name: 'splits a chunk that first fills the stream across its end',
    stdout: ['abcd', 'efghij'], stderr: [],
    expected: { stdout: 'cdefghij', stdoutTruncated: true, stderr: '', stderrTruncated: false },
  },
  {
    name: 'starts the retained text at a character boundary when the cut splits a character',
    stdout: ['😀😀a'], stderr: ['ééé', 'éa'],
    expected: { stdout: '😀a', stdoutTruncated: true, stderr: 'éééa', stderrTruncated: true },
  },
  {
    // No character has more than three continuation bytes, so a fourth one is not part of a cut character.
    name: 'skips at most three leading continuation bytes, and none of a stream that kept every byte',
    stdout: [Buffer.from([0x5a, 0x80, 0x80, 0x80, 0x80, 0x41, 0x42, 0x43, 0x44])], stderr: [Buffer.from([0x80, 0x41])],
    expected: { stdout: '\uFFFDABCD', stdoutTruncated: true, stderr: '\uFFFDA', stderrTruncated: false },
  },
  {
    name: 'returns no text when every retained byte continues a discarded character',
    kept: 2, stdout: [Buffer.from([0x41, 0x80, 0x80])], stderr: ['é'],
    expected: { stdout: '', stdoutTruncated: true, stderr: 'é', stderrTruncated: false },
  },
])('$name, and runs the command to its own exit', async ({ kept = 8, stdout, stderr, expected }) => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process')
  // The command writes nothing itself and exits with 7 once told to, so the test alone decides its chunks.
  const processHandle = child = actual.spawn(process.execPath, ['-e', "process.once('message', () => { process.exit(7) })"], {
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  })
  await once(processHandle, 'spawn')
  const started = Promise.withResolvers<undefined>()
  spawn.mockImplementation(() => { started.resolve(undefined); return processHandle })
  const toDaemon = input = new PassThrough()
  const toHost = new PassThrough()
  closed = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 1000 })
  const limits = { maxFrameBytes: 4096, maxMessageBytes: 4096 + 4 * kept, maxPending: 4, cancelGraceMs: 1000 }
  const peer = new RpcPeer(toHost, toDaemon, limits)
  await peer.request('auth', authRequest({ ...limits, killGraceMs: 100 }))
  const run = peer.request('run', { run: 1, ...shipped('(_args, env) => env.exec(["controlled-process"])'), args: null })
  await started.promise
  for (const chunk of stdout) processHandle.stdout!.emit('data', bytes(chunk))
  for (const chunk of stderr) processHandle.stderr!.emit('data', bytes(chunk))
  processHandle.send('exit')
  await expect(run).resolves.toEqual({ exitCode: 7, signal: null, ...expected, sandbox: { mode: 'danger-full-access', denied: false } })
})
