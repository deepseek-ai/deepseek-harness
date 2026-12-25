import { readdirSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8 } from 'fflate'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AccountExportSource } from '../src/export-requests.ts'
import { ExportSourceError } from '../src/archive.ts'
import type { DeepseekChatImportWorkspace } from '../src/importer.ts'
import { ACCOUNT_PATH, UPLOAD_PATH } from '../src/protocol.ts'
import { createAccountRoute, createUploadRoute } from '../src/upload.ts'
import type { UploadRouteHandler } from '../src/upload.ts'
import { CLIENT, fileHost, finishedTask, scriptedAccount } from './helpers/account-source.ts'
import { fileBytes, isOpen } from './helpers/staged.ts'
import type { DeepseekChatImportLine, DeepseekChatImportResult } from '../src/types.ts'

/** One staging directory for the file; every staged file in it is unnamed, so imports never meet. */
let STAGING = ''
beforeAll(async () => { STAGING = await mkdtemp(join(tmpdir(), 'dsh-chat-import-staging-')) })
afterAll(async () => { await rm(STAGING, { recursive: true, force: true }) })

const WORKSPACE: DeepseekChatImportWorkspace = { id: 'w1', path: '/work', attachSession: () => Promise.resolve() }
const RESULT: DeepseekChatImportResult = {
  workspaceId: 'w1', workspacePath: '/work', sessionIds: ['s1'], conversationCount: 1, omittedByLimit: 0, skipped: [],
}
const SUCCESS: DeepseekChatImportLine = { type: 'outcome', outcome: { ok: true, value: RESULT } }

/** A route over a stand-in for the service's single import slot. */
function route(overrides: Partial<UploadRouteHandler> = {}) {
  const imported: Uint8Array[] = []
  /** Descriptors the imports received, and the names the staging directory held while each import ran. */
  const staged: Array<{ readonly fd: number; readonly names: string[] }> = []
  const failures: unknown[] = []
  let held: AbortController | undefined
  const handler: UploadRouteHandler = {
    maxUploadBytes: 64,
    stagingDirectory: STAGING,
    claim: () => {
      if (held !== undefined) return undefined
      const controller = new AbortController()
      held = controller
      return { signal: controller.signal, release: () => { held = undefined } }
    },
    workspace: id => id === 'w1' ? WORKSPACE : undefined,
    import: (archiveFd, _workspace, onProgress) => {
      imported.push(fileBytes(archiveFd))
      staged.push({ fd: archiveFd, names: readdirSync(STAGING) })
      onProgress(0, 1)
      onProgress(1, 1)
      return Promise.resolve(RESULT)
    },
    failed: (error) => { failures.push(error) },
    ...overrides,
  }
  return {
    fetch: createUploadRoute(handler), handler, imported, staged, failures,
    unload: () => { held?.abort(new Error('unloaded')) },
    busy: () => held !== undefined,
  }
}

interface UploadOptions {
  workspaceId?: string
  type?: string
  headers?: Record<string, string>
  signal?: AbortSignal
}

function upload(body: BodyInit | null, options: UploadOptions = {}): Request {
  const query = options.workspaceId === undefined ? '' : `?workspaceId=${options.workspaceId}`
  return new Request(`http://127.0.0.1${UPLOAD_PATH}${query}`, {
    method: 'POST', body,
    headers: { 'content-type': options.type ?? 'application/octet-stream', ...options.headers },
    ...body instanceof ReadableStream ? { duplex: 'half' } : {},
    ...options.signal === undefined ? {} : { signal: options.signal },
  })
}

/** A body that streams `chunks`; it ends unless `open` is set. */
function stream(chunks: Uint8Array[], open = false): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      if (!open) controller.close()
    },
  })
}

const lines = async (response: Response): Promise<DeepseekChatImportLine[]> =>
  (await response.text()).split('\n').filter(line => line !== '').map(line => JSON.parse(line) as DeepseekChatImportLine)

const failure = (reason: string, message: string) => [{ type: 'outcome', outcome: { ok: false, error: { reason, message } } }]
const text = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes)

describe('createUploadRoute', () => {
  it('imports the staged body and streams progress lines before the outcome', async () => {
    const { fetch, imported, staged } = route()
    const response = await fetch(upload(stream([strToU8('abc'), strToU8('def')]), { workspaceId: 'w1' }))
    expect([response.headers.get('content-type'), response.headers.get('cache-control')])
      .toEqual(['application/x-ndjson; charset=utf-8', 'no-store, no-transform'])
    expect(await lines(response)).toEqual([{ type: 'progress', done: 0, total: 1 }, { type: 'progress', done: 1, total: 1 }, SUCCESS])
    expect(text(imported[0])).toBe('abcdef')
    await (await fetch(upload(null, { workspaceId: 'w1' }))).text()
    expect(imported[1]).toEqual(new Uint8Array())
    // The staged file has no name while it is imported, and is closed once the import settled.
    expect(staged.map(item => item.names)).toEqual([[], []])
    expect(staged.map(item => isOpen(item.fd))).toEqual([false, false])
  })

  it('answers a staging directory it cannot write as a staging failure and frees the slot', async () => {
    const blocked = join(STAGING, 'a-file')
    await writeFile(blocked, 'not a directory')
    const { fetch, busy, imported } = route({ stagingDirectory: join(blocked, 'staging') })
    for (const body of ['abc', null]) {
      expect(await lines(await fetch(upload(body, { workspaceId: 'w1' })))).toEqual([{
        type: 'outcome',
        outcome: { ok: false, error: { reason: 'staging-failed', message: expect.stringContaining('the archive could not be stored in the staging directory: ') as string } },
      }])
    }
    expect([busy(), imported]).toEqual([false, []])
    await rm(blocked)
  })

  it('closes the staged file when the import fails', async () => {
    const fds: number[] = []
    const { fetch } = route({ import: (archiveFd) => { fds.push(archiveFd); return Promise.reject(new ExportSourceError('missing-manifest', 'no manifest')) } })
    await (await fetch(upload('x', { workspaceId: 'w1' }))).text()
    expect(fds.map(isOpen)).toEqual([false])
  })

  it('validates the request before reading the body', async () => {
    const { fetch, busy } = route()
    expect((await fetch(upload('x', { workspaceId: 'w1', type: 'text/plain' }))).status).toBe(415)
    expect((await fetch(upload('x'))).status).toBe(400)
    expect((await fetch(upload('x', { workspaceId: '' }))).status).toBe(400)
    expect(await lines(await fetch(upload('x', { workspaceId: 'missing' })))).toEqual(failure('workspace-not-found', 'workspace missing does not exist'))
    expect(busy()).toBe(false)
  })

  it('rejects archives above the limit by declared length or by streamed bytes', async () => {
    const { fetch, imported } = route({ maxUploadBytes: 4 })
    const tooLarge = failure('too-large', 'the archive exceeds 4 bytes')
    expect(await lines(await fetch(upload('12345', { workspaceId: 'w1', headers: { 'content-length': '5' } })))).toEqual(tooLarge)
    expect(await lines(await fetch(upload('12345', { workspaceId: 'w1' })))).toEqual(tooLarge)
    expect(await lines(await fetch(upload(stream([strToU8('123'), strToU8('45')]), { workspaceId: 'w1' })))).toEqual(tooLarge)
    expect((await lines(await fetch(upload(stream([strToU8('1234')]), { workspaceId: 'w1' })))).at(-1)).toEqual(SUCCESS)
    expect(imported).toHaveLength(1)
  })

  it('stages the whole body whether its declared length is short, long, exact, or unreadable', async () => {
    const { fetch, imported } = route()
    for (const [declared, chunks] of [['2', ['abc', 'defgh']], ['20', ['abc']], ['6', ['abc', 'def']], ['bogus', ['xy']]] as const) {
      await (await fetch(upload(stream(chunks.map(chunk => strToU8(chunk))), { workspaceId: 'w1', headers: { 'content-length': declared } }))).text()
    }
    expect(imported.map(text)).toEqual(['abcdefgh', 'abc', 'abcdef', 'xy'])
  })

  it('runs one import at a time', async () => {
    const pending = Promise.withResolvers<DeepseekChatImportResult>()
    const { fetch, busy } = route({ import: () => pending.promise })
    const first = await fetch(upload('a', { workspaceId: 'w1' }))
    expect(await lines(await fetch(upload('b', { workspaceId: 'w1' })))).toEqual(failure('busy', 'another import is running'))
    pending.resolve(RESULT)
    expect(await lines(first)).toEqual([SUCCESS])
    await vi.waitFor(() => { expect(busy()).toBe(false) })
    expect(await lines(await fetch(upload('c', { workspaceId: 'w1' })))).toEqual([SUCCESS])
  })

  it('answers archive failures with their reason and ends the body with any other error', async () => {
    const failing = route({ import: () => Promise.reject(new ExportSourceError('missing-manifest', 'the archive has no manifest.json')) })
    expect(await lines(await failing.fetch(upload('x', { workspaceId: 'w1' })))).toEqual(failure('missing-manifest', 'the archive has no manifest.json'))
    const broken = route({ import: () => Promise.reject(new Error('disk gone')) })
    await expect((await broken.fetch(upload('x', { workspaceId: 'w1' }))).text()).rejects.toThrow('disk gone')
    expect(broken.failures).toEqual([new Error('disk gone')])
    await vi.waitFor(() => { expect(broken.busy()).toBe(false) })
  })

  it('aborts the import when the answer is cancelled, the request ends, or the service unloads', async () => {
    const seen: AbortSignal[] = []
    const stopped = Promise.withResolvers<undefined>()
    let late: (() => void) | undefined
    const { fetch, unload, busy } = route({
      import: (_archive, _workspace, onProgress, signal) => {
        seen.push(signal)
        late = () => { onProgress(1, 1) }
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            stopped.resolve(undefined)
            // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the import rejects with the caller's cancellation reason
            reject(seen.length === 2 ? new ExportSourceError('busy', 'late reason') : signal.reason)
          }, { once: true })
        })
      },
    })
    const cancelled = await fetch(upload('a', { workspaceId: 'w1' }))
    await cancelled.body?.cancel()
    await stopped.promise
    // Progress reported after cancellation is dropped.
    late?.()
    await vi.waitFor(() => { expect(busy()).toBe(false) })
    const unloaded = await fetch(upload('b', { workspaceId: 'w1' }))
    unload()
    expect(await lines(unloaded)).toEqual([])
    await vi.waitFor(() => { expect(busy()).toBe(false) })
    const controller = new AbortController()
    const ended = await fetch(upload('c', { workspaceId: 'w1', signal: controller.signal }))
    controller.abort()
    await expect(ended.text()).resolves.toBe('')
    expect(seen.map(signal => signal.aborted)).toEqual([true, true, true])
  })

  it('stops reading the body when the service unloads', async () => {
    const refusing = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(strToU8('ab')) },
      cancel() { throw new Error('the source cannot cancel') },
    })
    for (const body of [stream([strToU8('ab')], true), refusing]) {
      const { fetch, unload, busy, imported } = route()
      const pending = fetch(upload(body, { workspaceId: 'w1' }))
      await vi.waitFor(() => { expect(busy()).toBe(true) })
      unload()
      await expect(pending).rejects.toThrow('unloaded')
      expect([busy(), imported]).toEqual([false, []])
    }
  })
})

const closers: Array<() => Promise<void>> = []
afterEach(async () => { while (closers.length > 0) await closers.pop()?.() })

/** The account route over the same stand-in slot, asking `account` for the export. */
function accountRoute(account: AccountExportSource | undefined, overrides: Partial<UploadRouteHandler> = {}) {
  const base = route(overrides)
  return { ...base, fetch: createAccountRoute({ ...base.handler, account: () => account, pollIntervalMs: 1, waitTimeoutMs: 5_000 }) }
}

function accountRequest(body: unknown, options: { type?: string; signal?: AbortSignal } = {}): Request {
  return new Request(`http://127.0.0.1${ACCOUNT_PATH}`, {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': options.type ?? 'application/json' },
    ...options.signal === undefined ? {} : { signal: options.signal },
  })
}

const VALID = { workspaceId: 'w1', client: CLIENT }

/** A file host answering `chunks` one write at a time, with the total length declared. */
async function serving(chunks: Uint8Array[]) {
  const host = await fileHost((response) => {
    response.writeHead(200, { 'content-length': String(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)) })
    const write = (index: number): void => {
      const chunk = chunks[index]
      if (chunk === undefined) response.end()
      // Each chunk is flushed before the next, so the reader sees them apart.
      else response.write(chunk, () => { setTimeout(() => { write(index + 1) }, 5) })
    }
    write(0)
  })
  closers.push(host.close)
  return host
}

describe('createAccountRoute', () => {
  it('reports the export, the download, and the import, then the outcome', async () => {
    const host = await serving([strToU8('zip-')])
    const account = scriptedAccount({ requests: ['created'], tasks: [{ status: 'queued' }, finishedTask(host.url)] })
    const { fetch, imported, staged } = accountRoute(account.source)
    const response = await fetch(accountRequest(VALID))
    expect([response.status, response.headers.get('content-type')]).toEqual([200, 'application/x-ndjson; charset=utf-8'])
    expect(await lines(response)).toEqual([
      { type: 'export', state: 'requesting' },
      { type: 'export', state: 'waiting' },
      { type: 'download', received: 4, total: 4 },
      { type: 'progress', done: 0, total: 1 },
      { type: 'progress', done: 1, total: 1 },
      SUCCESS,
    ])
    expect(text(imported[0])).toBe('zip-')
    expect(staged.map(item => [item.names, isOpen(item.fd)])).toEqual([[[], false]])
    // The browser's identity reaches the account service unchanged.
    expect(account.calls[0]).toEqual(['request', CLIENT])
  })

  it('names the export time when the server refused a new export', async () => {
    const host = await serving([strToU8('earlier')])
    const { fetch } = accountRoute(scriptedAccount({ requests: ['exists'], tasks: [finishedTask(host.url, 1_700_000_000_000)] }).source)
    expect((await lines(await fetch(accountRequest(VALID)))).at(-1))
      .toEqual({ type: 'outcome', outcome: { ok: true, value: RESULT, reusedExportAt: 1_700_000_000_000 } })
  })

  it('sends one download line per mebibyte and one for the last byte', async () => {
    const mebibyte = 1024 * 1024
    const host = await serving([new Uint8Array(10), new Uint8Array(mebibyte), new Uint8Array(10)])
    const { fetch } = accountRoute(scriptedAccount({ requests: ['exists'], tasks: [finishedTask(host.url)] }).source,
      { maxUploadBytes: 4 * mebibyte })
    const downloads = (await lines(await fetch(accountRequest(VALID)))).filter(line => line.type === 'download')
    expect(downloads.at(-1)).toEqual({ type: 'download', received: mebibyte + 20, total: mebibyte + 20 })
    // The first ten bytes are below the step, so no line reports them alone.
    expect(downloads.every(line => line.received >= mebibyte)).toBe(true)
  })

  it('validates the request before taking the import slot', async () => {
    const { fetch, busy } = accountRoute(scriptedAccount({ requests: ['created'] }).source)
    expect((await fetch(accountRequest(VALID, { type: 'text/plain' }))).status).toBe(415)
    for (const body of [
      'not json', {}, { workspaceId: '', client: CLIENT }, { workspaceId: 'w1' },
      { workspaceId: 'w1', client: { ...CLIENT, version: 'a\r\nx-injected: 1' } },
      { workspaceId: 'w1', client: { ...CLIENT, locale: 'x'.repeat(65) } },
      { workspaceId: 'w1', client: { ...CLIENT, timezoneOffsetSeconds: 1.5 } },
    ]) expect((await fetch(accountRequest(body))).status).toBe(400)
    expect(busy()).toBe(false)
  })

  it('answers an unknown Workspace, a missing authentication service, and a second import without starting an export', async () => {
    const account = scriptedAccount({ requests: ['created'], tasks: [{ status: 'queued' }] })
    const { fetch, busy } = accountRoute(account.source)
    expect(await lines(await fetch(accountRequest({ ...VALID, workspaceId: 'missing' }))))
      .toEqual(failure('workspace-not-found', 'workspace missing does not exist'))
    const unmounted = accountRoute(undefined)
    expect(await lines(await unmounted.fetch(accountRequest(VALID))))
      .toEqual(failure('signed-out', 'the DeepSeek authentication service is not mounted'))
    expect([busy(), unmounted.busy(), account.calls]).toEqual([false, false, []])
    const running = await fetch(accountRequest(VALID))
    expect(await lines(await fetch(accountRequest(VALID)))).toEqual(failure('busy', 'another import is running'))
    await running.body?.cancel()
    await vi.waitFor(() => { expect(busy()).toBe(false) })
  })

  it('answers an export failure with its reason and frees the slot', async () => {
    const { fetch, busy, imported } = accountRoute(scriptedAccount({ requests: ['no-chat-user'] }).source)
    expect(await lines(await fetch(accountRequest(VALID)))).toEqual([
      { type: 'export', state: 'requesting' },
      ...failure('no-chat-account', 'the account has no DeepSeek chat history'),
    ])
    await vi.waitFor(() => { expect(busy()).toBe(false) })
    expect(imported).toEqual([])
  })

  it('stops waiting for the export when the answer is cancelled', async () => {
    const account = scriptedAccount({ requests: ['created'], tasks: [{ status: 'running' }] })
    const { fetch, busy } = accountRoute(account.source)
    const response = await fetch(accountRequest(VALID))
    await vi.waitFor(() => { expect(account.calls.length).toBeGreaterThan(2) })
    await response.body?.cancel()
    await vi.waitFor(() => { expect(busy()).toBe(false) })
    const settled = account.calls.length
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(account.calls.length).toBe(settled)
  })
})
