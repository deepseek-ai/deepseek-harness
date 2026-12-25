/** The two chat-history export requests over the real Host HTTP path, authenticated through `ctx.deepseekAuth`. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import DeepSeekAuth, { type DeepSeekAuthorization } from '@deepseek-ai/dsh-deepseek-auth'
import { ExportSourceError } from '../src/archive.ts'
import { accountExportServed, harnessExportSource } from '../src/export-requests.ts'
import { CLIENT } from './helpers/account-source.ts'
import { finishedWire, harnessAccount, harnessApi, unfinishedWire } from './helpers/harness-api.ts'
import type { HarnessAccount } from './helpers/harness-api.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length > 0) await cleanups.pop()?.()
})

const never = new AbortController().signal

/** Mount the authentication service with `account` registered as the account source. */
async function authWith(account: HarnessAccount | undefined) {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(DeepSeekAuth)
  if (account !== undefined) ctx.effect(() => ctx.deepseekAuth.registerSource(account.source), 'test: account source')
  return ctx.deepseekAuth
}

/** A loopback Harness API, a signed-in account source serving it, and the export requests sent through both. */
async function fixture(requestTimeoutMs = 5_000) {
  const api = await harnessApi()
  cleanups.push(api.close)
  const auth = await authWith(api.account)
  return { ...api, auth, source: harnessExportSource(auth, requestTimeoutMs) }
}

it.each([
  [0, 'created'], [1, 'no-chat-user'], [2, 'exists'],
] as const)('requests an export with the sign-in and the requesting UI, and reports business code %d as %s', async (bizCode, outcome) => {
  const f = await fixture()
  f.account.signIn()
  f.answers.export = { bizCode }
  expect(await f.source.open(CLIENT).request(never)).toBe(outcome)
  expect(f.requests).toEqual([{ method: 'GET', url: '/api/v0/chat_history/export', token: 'test-account-token', locale: 'zh-CN' }])
  // The source was asked by deployment name, so only the Harness API can receive this sign-in.
  expect(f.account.released).toEqual([{ endpoint: `${f.origin}/api/v0/chat_history/export`, deployment: 'harness', client: CLIENT }])
})

it.each([
  ['no chat user', { bizCode: 1 }, { status: 'no-chat-user' }],
  ['no task', { bizCode: 2 }, { status: 'none' }],
  ['an expired result', { bizCode: 3 }, { status: 'expired' }],
  ['a queued task', { bizData: unfinishedWire('INIT') }, { status: 'queued' }],
  ['a running task', { bizData: unfinishedWire('PENDING') }, { status: 'running' }],
  ['a failed task', { bizData: { status: 'FAILED' } }, { status: 'failed' }],
  ['a finished task behind an HTTPS link', { bizData: finishedWire('https://files.example.test/export.zip?Signature=s') },
    { status: 'finished', downloadUrl: 'https://files.example.test/export.zip?Signature=s', exportedAt: 1_795_872_306_000 }],
  // The Harness API of the fixture is loopback HTTP, as the development Mock is.
  ['a finished task behind a loopback HTTP link', { bizData: finishedWire('http://127.0.0.1:9/export.zip') },
    { status: 'finished', downloadUrl: 'http://127.0.0.1:9/export.zip', exportedAt: 1_795_872_306_000 }],
] as const)('reads %s as the latest export task', async (_name, answer, expected) => {
  const f = await fixture()
  f.account.signIn()
  f.answers.download = answer
  expect(await f.source.open(CLIENT).read(never)).toEqual(expected)
  expect(f.requests).toEqual([{ method: 'GET', url: '/api/v0/chat_history/download', token: 'test-account-token', locale: 'zh-CN' }])
})

it.each([
  ['an undocumented business code', { bizCode: 9 }, 'the undocumented business code 9 to a task read'],
  ['an unknown task status', { bizData: { status: 'DONE' } }, 'a malformed export task: status invalid_union'],
  ['a finished task without a link', { bizData: { status: 'FINISHED', history_download_url: null, exported_at: 1 } },
    'a malformed export task: history_download_url invalid_type'],
  ['a finished task without its time', { bizData: { status: 'FINISHED', history_download_url: 'https://files.example.test/a.zip' } },
    'a malformed export task: exported_at invalid_type'],
  ['a link carrying a user name', { bizData: finishedWire('https://user@files.example.test/a.zip') }, 'a download link the Host does not fetch'],
  ['a link carrying a password', { bizData: finishedWire('https://:secret@files.example.test/a.zip') }, 'a download link the Host does not fetch'],
  ['an HTTP link to another host', { bizData: finishedWire('http://files.example.test/a.zip') }, 'a download link the Host does not fetch'],
  ['a loopback link that is not HTTP', { bizData: finishedWire('ftp://127.0.0.1/a.zip') }, 'a download link the Host does not fetch'],
] as const)('fails a task read that answers %s, naming the defect and never the payload', async (_name, answer, defect) => {
  const f = await fixture()
  f.account.signIn()
  f.answers.download = answer
  const failure = await f.source.open(CLIENT).read(never).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(ExportSourceError)
  expect(failure).toMatchObject({ reason: 'account-request-failed', message: `the DeepSeek chat-history API answered ${defect}` })
  // A malformed answer is not a rejected sign-in.
  expect(f.account.rejected).toEqual([])
})

it('fails an export request that answers an undocumented business code', async () => {
  const f = await fixture()
  f.account.signIn()
  f.answers.export = { bizCode: 7 }
  await expect(f.source.open(CLIENT).request(never)).rejects.toMatchObject({
    reason: 'account-request-failed', message: 'the DeepSeek chat-history API answered the undocumented business code 7 to an export request',
  })
})

it('answers null without a request while signed out', async () => {
  const f = await fixture()
  expect(await f.source.open(CLIENT).request(never)).toBeNull()
  expect(await f.source.open(CLIENT).read(never)).toBeNull()
  expect(f.requests).toEqual([])
})

it.each([
  ['HTTP 401', { status: 401 }],
  ['code 40003', { code: 40003 }],
] as const)('rejects the sign-in the server refuses with %s and answers null', async (_name, answer) => {
  const f = await fixture()
  f.account.signIn()
  f.answers.download = answer
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  expect(await f.source.open(CLIENT).read(never)).toBeNull()
  expect(f.account.rejected).toEqual(['test-account-token'])
})

it('discards a failure that arrives after the sign-in changed', async () => {
  const f = await fixture()
  f.account.signIn()
  f.answers.export = { status: 500, before: async () => { f.account.signIn('rotated-token') } }
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  expect(await f.source.open(CLIENT).request(never)).toBeNull()
  expect(f.requests.map(request => request.token)).toEqual(['test-account-token'])
  expect(f.account.rejected).toEqual([])
})

it('discards an answer that arrives after the sign-in changed', async () => {
  const f = await fixture()
  f.account.signIn()
  // The answer completes although the sign-in change aborted the request's signal.
  vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
    f.account.signIn('rotated-token')
    return Response.json({ code: 0, msg: '', data: { biz_code: 0, biz_msg: '', biz_data: null } })
  })
  expect(await f.source.open(CLIENT).request(never)).toBeNull()
})

it('keeps an access on the sign-in of its first request: a sign-in that replaces it ends the access without a request', async () => {
  const f = await fixture()
  f.account.signIn('token-a')
  f.answers.download = { bizData: unfinishedWire('PENDING') }
  const access = f.source.open(CLIENT)
  expect(await access.request(never)).toBe('created')
  expect(await access.read(never)).toEqual({ status: 'running' })
  // Another account signs in while the import waits between two reads; its export is already finished.
  f.account.signIn('token-b')
  f.answers.download = { bizData: finishedWire('https://files.example.test/other-account.zip?Signature=s') }
  expect(await access.read(never)).toBeNull()
  expect(await access.request(never)).toBeNull()
  expect(f.requests.map(request => request.token)).toEqual(['token-a', 'token-a'])
  // An access opened afterwards belongs to the account signed in now.
  expect(await f.source.open(CLIENT).read(never)).toMatchObject({ status: 'finished' })
  expect(f.requests.at(-1)?.token).toBe('token-b')
})

it('sends no request when the sign-in changes while a later request is being authorized', async () => {
  const f = await fixture()
  f.account.signIn('token-a')
  const access = f.source.open(CLIENT)
  expect(await access.request(never)).toBe('created')
  const resolve = f.account.source.resolve.bind(f.account.source)
  vi.spyOn(f.account.source, 'resolve').mockImplementationOnce((release) => {
    f.account.signIn('token-b')
    return resolve(release)
  })
  expect(await access.read(never)).toBeNull()
  expect(f.requests.map(request => request.token)).toEqual(['token-a'])
})

it('sends a request whose authorization carries no withdrawal signal', async () => {
  const authorization: DeepSeekAuthorization = {
    kind: 'account', endpoint: 'https://harness.example.test/api/v0/chat_history/export', headers: { 'x-dsh-auth-token': 'unwithdrawn-token' },
  }
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ code: 0, msg: '', data: { biz_code: 2, biz_data: null } }))
  const source = harnessExportSource({ authorize: () => Promise.resolve(authorization) }, 5_000)
  expect(await source.open(CLIENT).request(never)).toBe('exists')
  expect(request.mock.calls[0]?.[1]?.headers).toEqual({ 'x-dsh-auth-token': 'unwithdrawn-token' })
})

it('ends an access when its sign-in is removed, also after the same token is stored again', async () => {
  const f = await fixture()
  f.account.signIn()
  const access = f.source.open(CLIENT)
  expect(await access.request(never)).toBe('created')
  f.account.signOut()
  f.account.signIn()
  expect(await access.read(never)).toBeNull()
  expect(f.requests).toHaveLength(1)
})

it('reports a server failure and does not reject the sign-in', async () => {
  const f = await fixture()
  f.account.signIn()
  f.answers.export = { status: 500 }
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  await expect(f.source.open(CLIENT).request(never)).rejects.toThrow('account: network')
  expect(f.account.rejected).toEqual([])
})

it('ends a request at its deadline', async () => {
  const f = await fixture(20)
  f.account.signIn()
  const release = Promise.withResolvers<undefined>()
  cleanups.push(async () => { release.resolve(undefined) })
  f.answers.download = { before: () => release.promise }
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  await expect(f.source.open(CLIENT).read(never)).rejects.toMatchObject({ name: 'TimeoutError' })
})

it('ends the request when its caller cancels, without a diagnostic', async () => {
  const f = await fixture()
  f.account.signIn()
  const caller = new AbortController()
  const arrived = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  f.answers.download = { before: async () => { arrived.resolve(undefined); await release.promise } }
  const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const reading = f.source.open(CLIENT).read(caller.signal)
  await arrived.promise
  caller.abort()
  await expect(reading).rejects.toMatchObject({ name: 'AbortError' })
  release.resolve(undefined)
  expect(report).not.toHaveBeenCalled()
  expect(f.account.rejected).toEqual([])
})

it('does not fetch a loopback HTTP link beside an HTTPS Harness API', async () => {
  const account = harnessAccount('https://harness.example.test')
  account.signIn()
  const source = harnessExportSource(await authWith(account), 5_000)
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
    code: 0, msg: '', data: { biz_code: 0, biz_msg: '', biz_data: finishedWire('http://127.0.0.1:9/export.zip') },
  }))
  await expect(source.open(CLIENT).read(never)).rejects.toMatchObject({
    reason: 'account-request-failed', message: 'the DeepSeek chat-history API answered a download link the Host does not fetch',
  })
  expect(request.mock.calls[0]?.[0]).toBe('https://harness.example.test/api/v0/chat_history/download')
})

it('is served only while a registered source serves the account sign-in on the Harness API', async () => {
  expect(accountExportServed(await authWith(undefined))).toBe(false)
  const account = harnessAccount('https://harness.example.test')
  // Served without a stored sign-in: the answer names the composition, not the account state.
  expect(accountExportServed(await authWith(account))).toBe(true)
  expect(account.released).toEqual([])
})
