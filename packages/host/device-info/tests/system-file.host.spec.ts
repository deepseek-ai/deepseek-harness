import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { readSystemFile } from '../src/system-file.ts'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) }
})

const directories: string[] = []
const options = () => ({ timeoutMillis: 5000, maxOutputBytes: 16384, signal: new AbortController().signal })

function fileStream(): PassThrough & fs.ReadStream {
  const stream = new PassThrough({ emitClose: false })
  return Object.assign(stream, {
    bytesRead: 0, path: '/sys/fixture', pending: false,
    close(callback?: (error?: NodeJS.ErrnoException | null) => void): void {
      stream.destroy()
      callback?.()
    },
  })
}

beforeEach(() => { vi.resetAllMocks() })
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function fixture(contents: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-device-info-'))
  directories.push(directory)
  const path = join(directory, 'model')
  await writeFile(path, contents)
  return path
}

it('reads a metadata file exactly at the byte limit', async () => {
  const path = await fixture('model')
  expect(await readSystemFile(path, { ...options(), maxOutputBytes: 5 })).toEqual({ kind: 'value', stdout: 'model' })
})

it.each(['123456', 'x'.repeat(200000)])('discards all file contents when the byte limit is exceeded', async (contents) => {
  const path = await fixture(contents)
  expect(await readSystemFile(path, { ...options(), maxOutputBytes: 5 })).toEqual({ kind: 'missing', reason: 'output-limit' })
})

it('reports an absent metadata file without exposing its path', async () => {
  const path = await fixture('model')
  expect(await readSystemFile(join(path, 'absent'), options())).toEqual({ kind: 'missing', reason: 'unavailable' })
})

it('finishes a cancelled file read only after the descriptor closes', async () => {
  const stream = fileStream()
  vi.mocked(fs.createReadStream).mockReturnValueOnce(stream)
  const owner = new AbortController()
  const result = readSystemFile('/sys/fixture', { ...options(), signal: owner.signal })
  let settled = false
  void result.then(() => { settled = true })
  owner.abort()
  stream.emit('error', Object.assign(new Error('cancelled'), { code: 'ABORT_ERR' }))
  await Promise.resolve()
  expect(settled).toBe(false)
  stream.emit('close')
  expect(await result).toEqual({ kind: 'missing', reason: 'query-failed' })
  stream.destroy()
})

it.each(['EACCES', 'EPERM'])('maps file access failure %s to permission-denied', async (code) => {
  const stream = fileStream()
  vi.mocked(fs.createReadStream).mockReturnValueOnce(stream)
  const result = readSystemFile('/sys/fixture', options())
  stream.emit('error', Object.assign(new Error('private error'), { code }))
  stream.emit('close')
  expect(await result).toEqual({ kind: 'missing', reason: 'permission-denied' })
  stream.destroy()
})

it('maps unexpected operating-system read errors to a fixed failure', async () => {
  const stream = fileStream()
  vi.mocked(fs.createReadStream).mockReturnValueOnce(stream)
  const result = readSystemFile('/sys/fixture', options())
  stream.emit('error', Object.assign(new Error('private error'), { code: 'EIO' }))
  stream.emit('close')
  expect(await result).toEqual({ kind: 'missing', reason: 'query-failed' })
  stream.destroy()
})

it('aborts a timed-out read and waits for close before reporting the timeout', async () => {
  vi.useFakeTimers()
  const stream = fileStream()
  vi.mocked(fs.createReadStream).mockImplementationOnce((_path, configuration) => {
    if (typeof configuration === 'object') configuration?.signal?.addEventListener('abort', () => {
      stream.emit('error', Object.assign(new Error('cancelled'), { code: 'ABORT_ERR' }))
    }, { once: true })
    return stream
  })
  const result = readSystemFile('/sys/fixture', options())
  let settled = false
  void result.then(() => { settled = true })
  await vi.advanceTimersByTimeAsync(5000)
  expect(settled).toBe(false)
  stream.emit('close')
  expect(await result).toEqual({ kind: 'missing', reason: 'timeout' })
  stream.destroy()
  expect(vi.getTimerCount()).toBe(0)
})

it('contains synchronous stream construction failure', async () => {
  vi.mocked(fs.createReadStream).mockImplementationOnce(() => { throw new Error('source refused') })
  expect(await readSystemFile('/sys/fixture', options())).toEqual({ kind: 'missing', reason: 'query-failed' })
})

it('keeps the output-limit reason when destroying the file stream also reports an error', async () => {
  const stream = fileStream()
  vi.mocked(fs.createReadStream).mockReturnValueOnce(stream)
  const result = readSystemFile('/sys/fixture', { ...options(), maxOutputBytes: 2 })
  stream.write(Buffer.from('oversized'))
  stream.emit('error', new Error('stream destroyed'))
  stream.emit('close')
  expect(await result).toEqual({ kind: 'missing', reason: 'output-limit' })
})
