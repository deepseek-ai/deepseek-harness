/** Chat-history export requests over the real Host HTTP path. */
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { AccountClientMetadata } from '@deepseek-ai/dsh-deepseek-account'
import { DeepSeekAccount } from '../src/index.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
})

const client: AccountClientMetadata = { version: '1.2.3', locale: 'en-US', timezoneOffsetSeconds: 28_800 }
const KEY = credentialKey('deepseek-account-platform', 'default')
const never = new AbortController().signal

/** One scripted answer of the fixture server; `code` other than zero answers without business data. */
interface Answer {
  status?: number
  code?: number
  bizCode?: number
  bizData?: unknown
  before?: () => Promise<void>
}

/** Mount the account service over a credentials file, with the given Platform configuration. */
async function mount(config: ConstructorParameters<typeof DeepSeekAccount>[1]) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-chat-history-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const ctx = new Context()
  const credentials = ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await credentials
  const authorization = ctx.plugin(AuthorizationService)
  await authorization
  const provider = ctx.plugin(DeepSeekAccount, { requestTimeoutMs: 5_000, desktopPlatform: null, ...config })
  await provider
  cleanups.push(async () => { await provider.dispose(); await authorization.dispose(); await credentials.dispose() })
  return {
    account: ctx.deepseekAccount, ctx,
    grant: async (token: string, issuer: string) => {
      await ctx.credentials.modifyRecord(KEY, () => Promise.resolve({ kind: 'grant', payload: { version: 1, token, issuer } }))
    },
  }
}

/** A loopback Harness server answering the two export routes, and the account service configured for it. */
async function fixture() {
  const requests: Array<Record<string, string | undefined>> = []
  const answers: { export: Answer; download: Answer } = { export: {}, download: {} }
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    requests.push({
      method: req.method, url: req.url, token: req.headers['x-dsh-auth-token'] as string | undefined,
      platform: req.headers['x-client-platform'] as string | undefined,
      version: req.headers['x-client-version'] as string | undefined,
      locale: req.headers['x-client-locale'] as string | undefined,
    })
    res.setHeader('content-type', 'application/json')
    // The exact path is the assertion: any other path falls through to the 404 below.
    let answer: Answer | undefined
    if (req.url === '/api/v0/chat_history/export') answer = answers.export
    else if (req.url === '/api/v0/chat_history/download') answer = answers.download
    if (answer === undefined) { res.writeHead(404).end('{}'); return }
    await answer.before?.()
    const code = answer.code ?? 0
    res.writeHead(answer.status ?? 200).end(JSON.stringify({
      code, msg: '', data: code === 0 ? { biz_code: answer.bizCode ?? 0, biz_msg: '', biz_data: answer.bizData ?? null } : null,
    }))
  }
  const server = createServer((req, res) => { void handle(req, res).catch(() => { res.writeHead(500).end('{}') }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing listener')
  const origin = `http://127.0.0.1:${address.port}`
  cleanups.push(async () => {
    await new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() })
  })
  const mounted = await mount({ platformOrigin: origin, harnessOrigin: origin, allowLoopbackHttp: true })
  return { ...mounted, requests, answers, origin, signIn: (token = 'test-account-token') => mounted.grant(token, origin) }
}

const finished = (url: string) => ({ status: 'FINISHED', history_download_url: url, exported_at: 1_795_872_306, expires_at: 1_796_477_106 })

it.each([
  [0, 'created'], [1, 'no-chat-user'], [2, 'exists'],
] as const)('requests an export with the grant and client headers, and reports business code %d as %s', async (bizCode, outcome) => {
  const f = await fixture()
  await f.signIn()
  f.answers.export = { bizCode }
  expect(await f.account.openChatHistoryExport(client).request(never)).toBe(outcome)
  expect(f.requests).toEqual([{
    method: 'GET', url: '/api/v0/chat_history/export', token: 'test-account-token', platform: 'web', version: '1.2.3', locale: 'en_US',
  }])
})

it.each([
  ['no chat user', { bizCode: 1 }, { status: 'no-chat-user' }],
  ['no task', { bizCode: 2 }, { status: 'none' }],
  ['an expired result', { bizCode: 3 }, { status: 'expired' }],
  ['a queued task', { bizData: { status: 'INIT', history_download_url: null, exported_at: null, expires_at: null } }, { status: 'queued' }],
  ['a running task', { bizData: { status: 'PENDING', history_download_url: null, exported_at: null, expires_at: null } }, { status: 'running' }],
  ['a failed task', { bizData: { status: 'FAILED' } }, { status: 'failed' }],
  ['a finished task behind an HTTPS link', { bizData: finished('https://files.example.test/export.zip?Signature=s') },
    { status: 'finished', downloadUrl: 'https://files.example.test/export.zip?Signature=s', exportedAt: 1_795_872_306_000 }],
  // The fixture enables loopback HTTP, as the development Mock does.
  ['a finished task behind a loopback HTTP link', { bizData: finished('http://127.0.0.1:9/export.zip') },
    { status: 'finished', downloadUrl: 'http://127.0.0.1:9/export.zip', exportedAt: 1_795_872_306_000 }],
] as const)('reads %s as the latest export task', async (_name, answer, expected) => {
  const f = await fixture()
  await f.signIn()
  f.answers.download = answer
  expect(await f.account.openChatHistoryExport(client).read(never)).toEqual(expected)
  expect(f.requests).toEqual([{
    method: 'GET', url: '/api/v0/chat_history/download', token: 'test-account-token', platform: 'web', version: '1.2.3', locale: 'en_US',
  }])
})

it.each([
  ['an undocumented business code', { bizCode: 9 }, { stage: 'download', bizCode: 9 }],
  ['an unknown task status', { bizData: { status: 'DONE' } }, { stage: 'task' }],
  ['a finished task without a link', { bizData: { status: 'FINISHED', history_download_url: null, exported_at: 1 } }, { stage: 'task' }],
  ['a finished task without its time', { bizData: { status: 'FINISHED', history_download_url: 'https://files.example.test/a.zip' } }, { stage: 'task' }],
  ['a link carrying a user name', { bizData: finished('https://user@files.example.test/a.zip') }, { stage: 'download-url' }],
  ['a link carrying a password', { bizData: finished('https://:secret@files.example.test/a.zip') }, { stage: 'download-url' }],
  ['an HTTP link to another host', { bizData: finished('http://files.example.test/a.zip') }, { stage: 'download-url' }],
  ['a loopback link that is not HTTP', { bizData: finished('ftp://127.0.0.1/a.zip') }, { stage: 'download-url' }],
] as const)('rejects %s as a protocol failure without printing the payload', async (_name, answer, diagnostic) => {
  const f = await fixture()
  await f.signIn()
  f.answers.download = answer
  const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  await expect(f.account.openChatHistoryExport(client).read(never)).rejects.toThrow('account: protocol')
  expect(report).toHaveBeenCalledWith('[deepseek-account] chat-history answer rejected', expect.objectContaining(diagnostic))
  expect(JSON.stringify(report.mock.calls)).not.toContain('files.example.test')
  // A malformed answer is not a rejected credential.
  expect(await f.account.getState()).toMatchObject({ status: 'credential-stored' })
})

it('rejects an undocumented business code of the export request', async () => {
  const f = await fixture()
  await f.signIn()
  f.answers.export = { bizCode: 7 }
  const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  await expect(f.account.openChatHistoryExport(client).request(never)).rejects.toThrow('account: protocol')
  expect(report).toHaveBeenCalledWith('[deepseek-account] chat-history answer rejected', { stage: 'export', bizCode: 7 })
})

it('returns null without a request while signed out', async () => {
  const f = await fixture()
  expect(await f.account.openChatHistoryExport(client).request(never)).toBeNull()
  expect(await f.account.openChatHistoryExport(client).read(never)).toBeNull()
  expect(f.requests).toEqual([])
})

it.each([
  ['HTTP 401', { status: 401 }],
  ['code 40003', { code: 40003 }],
] as const)('removes the grant the server rejects with %s and returns null', async (_name, answer) => {
  const f = await fixture()
  await f.signIn()
  f.answers.download = answer
  const expired = vi.fn()
  f.ctx.on('deepseek-account/session-expired', expired)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  expect(await f.account.openChatHistoryExport(client).read(never)).toBeNull()
  expect(await f.account.getState()).toMatchObject({ status: 'signed-out' })
  expect(expired).toHaveBeenCalledOnce()
})

it('discards a failure that arrives after the credential changed', async () => {
  const f = await fixture()
  await f.signIn()
  f.answers.export = { status: 500, before: () => f.signIn('rotated-token') }
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  expect(await f.account.openChatHistoryExport(client).request(never)).toBeNull()
  expect(f.requests.map(request => request.token)).toEqual(['test-account-token'])
  expect(await f.ctx.credentials.readRecord(KEY)).toMatchObject({ payload: { token: 'rotated-token' } })
})

it('discards an answer that arrives after the credential changed', async () => {
  const f = await fixture()
  await f.signIn()
  // The answer completes although the credential change aborted the request's signal.
  vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
    await f.signIn('rotated-token')
    return Response.json({ code: 0, msg: '', data: { biz_code: 0, biz_msg: '', biz_data: null } })
  })
  expect(await f.account.openChatHistoryExport(client).request(never)).toBeNull()
  expect(await f.ctx.credentials.readRecord(KEY)).toMatchObject({ payload: { token: 'rotated-token' } })
})

it('keeps an access on the grant it was opened with: a sign-in that replaces it ends the access without a request', async () => {
  const f = await fixture()
  await f.signIn('token-a')
  f.answers.download = { bizData: { status: 'PENDING', history_download_url: null, exported_at: null, expires_at: null } }
  const access = f.account.openChatHistoryExport(client)
  expect(await access.request(never)).toBe('created')
  expect(await access.read(never)).toEqual({ status: 'running' })
  // Another account signs in while the consumer waits between two reads; its export is already finished.
  await f.signIn('token-b')
  f.answers.download = { bizData: finished('https://files.example.test/other-account.zip?Signature=s') }
  expect(await access.read(never)).toBeNull()
  expect(await access.request(never)).toBeNull()
  expect(f.requests.map(request => request.token)).toEqual(['token-a', 'token-a'])
  // An access opened afterwards belongs to the account signed in now.
  expect(await f.account.openChatHistoryExport(client).read(never)).toMatchObject({ status: 'finished' })
  expect(f.requests.at(-1)?.token).toBe('token-b')
})

it('ends an access when its sign-in is removed, also after the same token is stored again', async () => {
  const f = await fixture()
  await f.signIn()
  const access = f.account.openChatHistoryExport(client)
  await f.ctx.credentials.deleteRecord(KEY)
  await f.signIn()
  expect(await access.read(never)).toBeNull()
  expect(f.requests).toEqual([])
})

it('reports a server failure and keeps the grant', async () => {
  const f = await fixture()
  await f.signIn()
  f.answers.export = { status: 500 }
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  await expect(f.account.openChatHistoryExport(client).request(never)).rejects.toThrow('account: network')
  expect(await f.account.getState()).toMatchObject({ status: 'credential-stored' })
})

it('ends the request when its caller cancels', async () => {
  const f = await fixture()
  await f.signIn()
  const caller = new AbortController()
  const arrived = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  f.answers.download = { before: async () => { arrived.resolve(undefined); await release.promise } }
  const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const reading = f.account.openChatHistoryExport(client).read(caller.signal)
  await arrived.promise
  caller.abort()
  await expect(reading).rejects.toThrow('account: no-response')
  release.resolve(undefined)
  // Caller cancellation is not a failure to diagnose.
  expect(report).not.toHaveBeenCalled()
  expect(await f.account.getState()).toMatchObject({ status: 'credential-stored' })
})

it('rejects a loopback HTTP link unless loopback HTTP is enabled', async () => {
  const origin = 'https://account.example.test'
  const f = await mount({ platformOrigin: origin, harnessOrigin: 'https://harness.example.test' })
  await f.grant('test-account-token', origin)
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
    code: 0, msg: '', data: { biz_code: 0, biz_msg: '', biz_data: finished('http://127.0.0.1:9/export.zip') },
  }))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  await expect(f.account.openChatHistoryExport(client).read(never)).rejects.toThrow('account: protocol')
  expect(request.mock.calls.map(([url]) => url)).toEqual(['https://harness.example.test/api/v0/chat_history/download'])
})
