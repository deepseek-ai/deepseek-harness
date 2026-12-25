/** The notification service's Remote binding, request deadline, and unloading, over a stand-in account service. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import { HARNESS_BIZ_API_DOMAIN } from '@deepseek-ai/dsh-deepseek-account/api-response'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import DeepSeekAccountNotifications, { type AccountNotificationId } from '../src/index.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
})

const client = { version: '1.2.3', locale: 'en-US', timezoneOffsetSeconds: 0 }
const ID = 'notice' as AccountNotificationId

/** Mount the service beside an account service that authorizes every Harness request with one sign-in, or with none. */
async function fixture(options: { requestTimeoutMs?: number; signedIn?: boolean } = {}) {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  const rejected = vi.fn(async () => {})
  const authorize = vi.fn<DeepSeekAccount['authorize']>(async (_domain, path) => options.signedIn === false ? undefined : {
    endpoint: `https://harness.example.test${path}`, headers: { 'x-dsh-auth-token': 'test-account-token' },
    revoked: new AbortController().signal, reject: rejected,
  })
  ctx.provide('deepseekAccount', { authorize } as never)
  const service = ctx.plugin(DeepSeekAccountNotifications, { requestTimeoutMs: options.requestTimeoutMs ?? 5_000 })
  await service
  return { ctx, service, api: ctx.deepseekAccountNotifications, authorize, rejected }
}

/** Leave every request unanswered until its signal aborts, as a server that never responds does. */
function unanswered() {
  const started = Promise.withResolvers<undefined>()
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal
    if (signal == null) throw new Error('expected a request signal')
    signal.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true })
    started.resolve(undefined)
  }))
  return { started: started.promise, fetcher }
}

it('binds its three client-safe operations to the accountNotifications namespace', async () => {
  const { api } = await fixture()
  expect(api.typertRemote.serviceKey).toBe('deepseekAccountNotifications')
  expect(api.typertRemote.namespace).toBe('accountNotifications')
  expect(remoteMethods(api).map(method => method.exportName ?? method.method).sort())
    .toEqual(['getNotificationContent', 'getNotifications', 'reportNotificationEvent'])
})

it('sends each request to its Harness API path with the released headers and follows no redirect', async () => {
  const { api, authorize } = await fixture()
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const list = typeof input === 'string' && input.endsWith('/list')
    return Response.json({ code: 0, data: { biz_code: 0, biz_data: list ? { next_poll_after: 60, notifications: [] } : { acked: true } } })
  })
  expect(await api.getNotifications(client)).toEqual({ nextPollAfterSeconds: 60, notifications: [] })
  expect(await api.reportNotificationEvent(ID, 'displayed', client)).toBe(true)
  expect(fetcher.mock.calls.map(([input, init]) => [input, init?.method, init?.redirect, init?.headers, init?.body])).toEqual([
    ['https://harness.example.test/api/v0/users/notifications/list', 'GET', 'error', { 'x-dsh-auth-token': 'test-account-token' }, undefined],
    ['https://harness.example.test/api/v0/users/notifications/events', 'POST', 'error',
      { 'x-dsh-auth-token': 'test-account-token', 'content-type': 'application/json' }, JSON.stringify({ notification_id: ID, type: 'displayed' })],
  ])
  expect(authorize.mock.calls).toEqual([
    [HARNESS_BIZ_API_DOMAIN, '/api/v0/users/notifications/list', client],
    [HARNESS_BIZ_API_DOMAIN, '/api/v0/users/notifications/events', client],
  ])
})

it('fails a request that passes its deadline, and keeps the sign-in', async () => {
  const { api, rejected } = await fixture({ requestTimeoutMs: 20 })
  unanswered()
  const failure = await api.getNotifications(client).catch((error: unknown) => error)
  expect(failure).toMatchObject({ name: 'AccountNotificationError', code: 'ACCOUNT_NOTIFICATION_REQUEST_FAILED' })
  expect(failure).toHaveProperty('cause.name', 'TimeoutError')
  expect(rejected).not.toHaveBeenCalled()
})

it('ends the requests in flight when it unloads, with the signed-out outcome of each operation', async () => {
  const { api, service } = await fixture()
  const { started, fetcher } = unanswered()
  const pending = Promise.all([api.getNotifications(client), api.getNotificationContent(ID, client), api.reportNotificationEvent(ID, 'dismissed', client)])
  await started
  await vi.waitFor(() => { expect(fetcher).toHaveBeenCalledTimes(3) })
  await service.dispose()
  expect(await pending).toEqual([null, null, false])
})

it('answers the signed-out outcome of each operation without a request while the account service releases nothing', async () => {
  const { api } = await fixture({ signedIn: false })
  const fetcher = vi.spyOn(globalThis, 'fetch')
  expect(await api.getNotifications(client)).toBeNull()
  expect(await api.reportNotificationEvent(ID, 'displayed', client)).toBe(false)
  expect(fetcher).not.toHaveBeenCalled()
})
