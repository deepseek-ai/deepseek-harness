import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8 } from 'fflate'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { downloadAccountExport } from '../src/account-export.ts'
import { ExportSourceError } from '../src/archive.ts'
import type { AccountExportArchive, AccountExportRequest } from '../src/account-export.ts'
import type { AccountExportSource } from '../src/export-requests.ts'
import { CLIENT, fileHost, finishedTask, scriptedAccount } from './helpers/account-source.ts'
import { fileBytes } from './helpers/staged.ts'

let STAGING = ''
beforeAll(async () => { STAGING = await mkdtemp(join(tmpdir(), 'dsh-chat-import-staging-')) })
afterAll(async () => { await rm(STAGING, { recursive: true, force: true }) })

const closers: Array<() => Promise<void>> = []
afterEach(async () => { while (closers.length > 0) await closers.pop()?.() })

/** A file host serving `body` with its length declared. */
async function serving(body: string) {
  const host = await fileHost((response) => { response.writeHead(200, { 'content-length': String(body.length) }).end(body) })
  closers.push(host.close)
  return host
}

/** Run one account export, recording the states and download reports it sends. */
function run(source: AccountExportSource, options: Partial<AccountExportRequest> = {}, signal = new AbortController().signal) {
  const states: string[] = []
  const downloads: Array<[number, number | null]> = []
  const exported = downloadAccountExport(source, {
    client: CLIENT, pollIntervalMs: 1, waitTimeoutMs: 5_000, maxBytes: 64, stagingDirectory: STAGING,
    onState: (state) => { states.push(state) },
    onDownload: (received, total) => { downloads.push([received, total]) },
    ...options,
  }, signal)
  return { exported, states, downloads }
}

/** Read a downloaded export as text and close its staged file. */
async function text(exported: AccountExportArchive): Promise<string> {
  try {
    return new TextDecoder().decode(fileBytes(exported.archive.fd))
  } finally {
    await exported.archive.close()
  }
}

describe('downloadAccountExport', () => {
  it('requests an export, waits for the server to finish it, and downloads the link without account headers', async () => {
    const host = await serving('zip-bytes')
    const account = scriptedAccount({
      requests: ['created'],
      tasks: [{ status: 'queued' }, { status: 'running' }, finishedTask(host.url, 1_700_000_000_000)],
    })
    const { exported, states, downloads } = run(account.source)
    const result = await exported
    expect([await text(result), result.exportedAt, result.reused]).toEqual(['zip-bytes', 1_700_000_000_000, false])
    expect(states).toEqual(['requesting', 'waiting', 'waiting'])
    expect(downloads.at(-1)).toEqual([9, 9])
    expect(account.calls).toEqual([['request', CLIENT], ['task', CLIENT], ['task', CLIENT], ['task', CLIENT]])
    // One access serves the whole wait, so every request belongs to the account signed in at the start.
    expect(account.opened()).toBe(1)
    // The link is signed: no account token, client identity, or cookie goes to the file host.
    expect(Object.keys(host.requests[0] ?? {}).filter(name => name.startsWith('x-') || name === 'cookie' || name === 'authorization')).toEqual([])
  })

  it('downloads the export the server already has when it refuses a new one', async () => {
    const host = await serving('earlier')
    const { exported, states } = run(scriptedAccount({ requests: ['exists'], tasks: [finishedTask(host.url)] }).source)
    const result = await exported
    expect([await text(result), result.reused, result.exportedAt]).toEqual(['earlier', true, 1_795_872_306_000])
    expect(states).toEqual(['requesting'])
  })

  it.each([
    ['at the export request', { requests: [null] }],
    ['at a task read', { requests: ['created' as const], tasks: [{ status: 'queued' as const }, null] }],
  ])('stops as signed out when the account service has no sign-in %s', async (_name, script) => {
    await expect(run(scriptedAccount(script).source).exported).rejects.toMatchObject({ reason: 'signed-out' })
  })

  it('ends the wait when the sign-in changes, without reading or downloading the export of the account signed in afterwards', async () => {
    const host = await serving('zip-bytes')
    // The access answers null once its sign-in is replaced, although the next account's export is finished.
    const account = scriptedAccount({ requests: ['created'], tasks: [{ status: 'running' }, null, finishedTask(host.url)] })
    await expect(run(account.source).exported).rejects.toMatchObject({ reason: 'signed-out' })
    expect(account.calls.map(([operation]) => operation)).toEqual(['request', 'task', 'task'])
    expect(account.opened()).toBe(1)
    expect(host.requests).toEqual([])
  })

  it.each([
    ['the export request', { requests: ['no-chat-user' as const] }],
    ['a task read', { requests: ['created' as const], tasks: [{ status: 'no-chat-user' as const }] }],
    ['the second export request', { requests: ['created' as const, 'no-chat-user' as const], tasks: [{ status: 'failed' as const }] }],
  ])('stops when %s reports an account without chat history', async (_name, script) => {
    await expect(run(scriptedAccount(script).source).exported).rejects.toMatchObject({ reason: 'no-chat-account' })
  })

  it('reports a failure the export requests already classified as it is', async () => {
    const failure = new ExportSourceError('account-request-failed', 'the DeepSeek chat-history API answered a malformed export task')
    await expect(run(scriptedAccount({ requests: [failure] }).source).exported).rejects.toBe(failure)
  })

  it('reports a failed account request with its cause, and a cancelled one as the cancellation', async () => {
    const cause = new Error('account: network')
    await expect(run(scriptedAccount({ requests: [cause] }).source).exported)
      .rejects.toMatchObject({ reason: 'account-request-failed', cause })
    const controller = new AbortController()
    const cancelled = run(scriptedAccount({
      requests: [() => { controller.abort(new Error('dialog closed')); return Promise.reject(new Error('account: no-response')) }],
    }).source, {}, controller.signal)
    await expect(cancelled.exported).rejects.toThrow('dialog closed')
  })

  it.each(['failed', 'none', 'expired'] as const)('requests the export once more after a %s task', async (status) => {
    const host = await serving('second')
    const account = scriptedAccount({ requests: ['exists', 'created'], tasks: [{ status }, { status: 'running' }, finishedTask(host.url)] })
    const result = await run(account.source).exported
    // The second request started a new export, so the result is not a reused one.
    expect([await text(result), result.reused]).toEqual(['second', false])
    expect(account.calls.map(([operation]) => operation)).toEqual(['request', 'task', 'request', 'task', 'task'])
  })

  it('stops when the export fails again after the second request', async () => {
    const account = scriptedAccount({ requests: ['created'], tasks: [{ status: 'failed' }] })
    await expect(run(account.source).exported).rejects.toMatchObject({
      reason: 'export-failed', message: 'the server did not write the export: its task is failed',
    })
    expect(account.calls.map(([operation]) => operation)).toEqual(['request', 'task', 'request', 'task'])
  })

  it('stops waiting at the configured limit', async () => {
    const account = scriptedAccount({ requests: ['created'], tasks: [{ status: 'queued' }] })
    await expect(run(account.source, { pollIntervalMs: 5, waitTimeoutMs: 20 }).exported).rejects.toMatchObject({
      reason: 'export-timeout', message: 'the server did not finish the export within 20 ms',
    })
    expect(account.calls.length).toBeGreaterThan(1)
  })

  it('ends the wait when the import is cancelled', async () => {
    const controller = new AbortController()
    const { exported, states } = run(scriptedAccount({ requests: ['created'], tasks: [{ status: 'running' }] }).source,
      { pollIntervalMs: 60_000, waitTimeoutMs: 600_000 }, controller.signal)
    await expect.poll(() => states).toContain('waiting')
    const reason = new Error('dialog closed')
    controller.abort(reason)
    // The timer rejects with its own AbortError, which carries the reason.
    await expect(exported).rejects.toMatchObject({ name: 'AbortError', cause: reason })
  })

  it('reports a link that answers an error status or cannot be reached', async () => {
    const refusing = await fileHost((response) => { response.writeHead(403).end('expired') })
    closers.push(refusing.close)
    await expect(run(scriptedAccount({ requests: ['exists'], tasks: [finishedTask(refusing.url)] }).source).exported)
      .rejects.toMatchObject({ reason: 'download-failed', message: 'the export download answered HTTP 403' })
    // A closed listener refuses the connection.
    const gone = await fileHost(() => undefined)
    await gone.close()
    await expect(run(scriptedAccount({ requests: ['exists'], tasks: [finishedTask(gone.url)] }).source).exported)
      .rejects.toMatchObject({ reason: 'download-failed', message: 'the export download was interrupted' })
  })

  it('reports a download that ends before its declared length', async () => {
    const cut = await fileHost((response) => {
      response.writeHead(200, { 'content-length': '50' })
      response.write('partial', () => { response.destroy() })
    })
    closers.push(cut.close)
    await expect(run(scriptedAccount({ requests: ['exists'], tasks: [finishedTask(cut.url)] }).source).exported)
      .rejects.toMatchObject({ reason: 'download-failed', message: 'the export download was interrupted' })
  })

  it('rejects an export above the byte limit by declared length or by received bytes', async () => {
    const declared = await serving('12345')
    const chunked = await fileHost((response) => { response.writeHead(200).end('12345') })
    closers.push(chunked.close)
    for (const host of [declared, chunked]) {
      await expect(run(scriptedAccount({ requests: ['exists'], tasks: [finishedTask(host.url)] }).source, { maxBytes: 4 }).exported)
        .rejects.toMatchObject({ reason: 'too-large', message: 'the export exceeds 4 bytes' })
    }
    // Without a declared length the reports carry no total.
    const { exported, downloads } = run(scriptedAccount({ requests: ['exists'], tasks: [finishedTask(chunked.url)] }).source)
    expect(await text(await exported)).toBe('12345')
    expect(downloads.at(-1)).toEqual([5, null])
  })

  it('reports a staging directory it cannot write as a staging failure, not as a failed download', async () => {
    const host = await serving('zip-bytes')
    const blocked = join(STAGING, 'a-file')
    await writeFile(blocked, 'not a directory')
    await expect(run(scriptedAccount({ requests: ['exists'], tasks: [finishedTask(host.url)] }).source, { stagingDirectory: join(blocked, 'staging') }).exported)
      .rejects.toMatchObject({ reason: 'staging-failed', message: expect.stringContaining('the archive could not be stored in the staging directory: ') as string })
    await rm(blocked)
  })

  it('ends the download when the import is cancelled', async () => {
    const controller = new AbortController()
    const stalled = await fileHost((response) => {
      response.writeHead(200, { 'content-length': '50' })
      response.write(strToU8('first'))
    })
    closers.push(stalled.close)
    const { exported, downloads } = run(scriptedAccount({ requests: ['exists'], tasks: [finishedTask(stalled.url)] }).source, {}, controller.signal)
    await expect.poll(() => downloads.length).toBeGreaterThan(0)
    controller.abort(new Error('dialog closed'))
    await expect(exported).rejects.toThrow('dialog closed')
  })
})
