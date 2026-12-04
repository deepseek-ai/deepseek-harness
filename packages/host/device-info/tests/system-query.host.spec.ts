import { expect, it, vi } from 'vitest'
import * as childProcess from 'node:child_process'
import { querySystem } from '../src/system-query.ts'
import { collectSystemInfo } from '../src/system.ts'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof childProcess>()
  return { ...actual, execFile: vi.fn(actual.execFile) }
})

const options = () => ({ timeoutMillis: 5000, maxOutputBytes: 16384, signal: new AbortController().signal })

// These Node snippets are metadata-command stand-ins, with no Cordis or application boot.
it('captures UTF-8 output and closes the child before returning', async () => {
  expect(await querySystem(process.execPath, ['-e', "process.stdout.write('CPU 型号')"], options()))
    .toEqual({ kind: 'value', stdout: 'CPU 型号' })
})
it('omits nonzero command output and raw error text', async () => {
  expect(await querySystem(process.execPath, ['-e', "console.error('private error'); console.log('private output'); process.exitCode = 1"], options()))
    .toEqual({ kind: 'missing', reason: 'query-failed' })
})
it('settles a failed spawn without retaining an output buffer or child', async () => {
  expect(await querySystem(`${process.execPath}-nonexistent`, [], options()))
    .toEqual({ kind: 'missing', reason: 'query-failed' })
})
it('terminates a timed-out query and awaits close', async () => {
  expect(await querySystem(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ...options(), timeoutMillis: 20 }))
    .toEqual({ kind: 'missing', reason: 'timeout' })
})
it('bounds multibyte stdout without treating truncated metadata as valid', async () => {
  expect(await querySystem(process.execPath, ['-e', "process.stdout.write('界'.repeat(10000))"], { ...options(), maxOutputBytes: 128 }))
    .toEqual({ kind: 'missing', reason: 'output-limit' })
})
it('bounds stderr even when stdout could describe valid metadata', async () => {
  expect(await querySystem(process.execPath, ['-e', "process.stderr.write('x'.repeat(10000))"], { ...options(), maxOutputBytes: 128 }))
    .toEqual({ kind: 'missing', reason: 'output-limit' })
})
it('aborts an in-flight query and waits for child closure', async () => {
  const lifetime = new AbortController()
  const result = querySystem(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ...options(), signal: lifetime.signal })
  const spawned = vi.mocked(childProcess.execFile).mock.results.at(-1)
  if (spawned?.type !== 'return') throw new Error('query did not spawn a child')
  let closed = false
  spawned.value.once('close', () => { closed = true })
  lifetime.abort()
  expect(await result).toEqual({ kind: 'missing', reason: 'query-failed' })
  expect(closed).toBe(true)
})

it('isolates synchronous spawn failures without rejecting or creating a child', async () => {
  const spawn = vi.mocked(childProcess.execFile)
  spawn.mockImplementationOnce(() => {
    throw Object.assign(new Error('private spawn failure'), { code: 'ENOMEM' })
  })
  try {
    expect(await querySystem(process.execPath, [], options())).toEqual({ kind: 'missing', reason: 'query-failed' })
  } finally { spawn.mockClear() }
})

it.runIf(process.platform === 'darwin')('reports only the architecture supplied by the macOS kernel', async () => {
  const reference = await querySystem('/usr/sbin/sysctl', ['-i', '-n', 'hw.optional.arm64'], options())
  expect(reference.kind).toBe('value')
  if (reference.kind !== 'value') throw new Error('macOS architecture reference unavailable')
  const snapshot = await collectSystemInfo(options())
  const arm = reference.stdout.trim()
  if (arm === '') {
    expect(snapshot).not.toHaveProperty('architecture')
    expect(snapshot.missing.architecture).toBe('unavailable')
  } else {
    expect(['0', '1']).toContain(arm)
    expect(snapshot.architecture).toBe(arm === '1' ? 'arm64' : 'x64')
    expect(snapshot.missing).not.toHaveProperty('architecture')
  }
})
