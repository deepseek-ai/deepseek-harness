/** Private ticket ownership, approval decisions, expiry, and retryable Cookie delivery. */

import { randomBytes, randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { newBrowserIdentity } from '../src/remote-auth.ts'
import { PairingRequests } from '../src/pairing-requests.ts'
import type { PairingLimits } from '../src/pairing-requests.ts'
import type { PairingRequestId } from '../src/types.ts'

const AUTHORITY = 'https://example.test'
const SOURCE_IP = '192.0.2.24'
const applicant = () => newBrowserIdentity({ headers: { 'user-agent': 'Mozilla/5.0 (iPhone)' } }, true)
const limits: PairingLimits = { requestTtlMs: 10_000, maxRequests: 2, requestIntervalMs: 100, pollIntervalMs: 200 }

function credential() { return { id: randomUUID() as PairingRequestId, secret: randomBytes(32).toString('base64url') } }

function setup(overrides: Partial<PairingLimits> = {}) {
  vi.useFakeTimers()
  const requests = new PairingRequests({ ...limits, ...overrides })
  const ticket = requests.create(AUTHORITY, SOURCE_IP, credential(), applicant())!
  const issue = vi.fn(async (): Promise<string | undefined> => 'signed-cookie')
  const poll = (secret = ticket.secret, authority = AUTHORITY, cancel = false) => requests.poll(ticket.id, secret, authority, cancel, issue)
  return { requests, ticket, issue, poll }
}

afterEach(() => vi.useRealTimers())

it('retains each applicant connection IP independently of the shared application origin', () => {
  const { requests, ticket } = setup()
  vi.advanceTimersByTime(limits.requestIntervalMs)
  const second = requests.create(AUTHORITY, '2001:db8::24', credential(), applicant())!
  expect(ticket.sourceIp).toBe(SOURCE_IP)
  expect(second.sourceIp).toBe('2001:db8::24')
  expect(requests.list().map(({ id, authority, sourceIp }) => ({ id, authority, sourceIp }))).toEqual([
    { id: ticket.id, authority: AUTHORITY, sourceIp: SOURCE_IP },
    { id: second.id, authority: AUTHORITY, sourceIp: '2001:db8::24' },
  ])
})

it('requires the private ticket and owner approval, then retries the same Cookie', async () => {
  const { requests, ticket, issue, poll } = setup()
  expect(ticket.code).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/u)
  expect(ticket.secret).toHaveLength(43)
  expect(requests.list()).toEqual([{ id: ticket.id, code: ticket.code, authority: AUTHORITY, sourceIp: SOURCE_IP, expiresInMs: 10_000 }])
  vi.advanceTimersByTime(200)
  expect(await poll(ticket.code)).toEqual({ status: 'expired' })
  expect(await poll('A'.repeat(43))).toEqual({ status: 'expired' })
  expect(await poll(ticket.secret, 'https://other.test')).toEqual({ status: 'expired' })
  expect(await requests.poll('absent' as PairingRequestId, ticket.secret, AUTHORITY, false, issue)).toEqual({ status: 'expired' })
  expect(await poll()).toEqual({ status: 'pending' })
  expect(issue).not.toHaveBeenCalled()
  expect(requests.decide(ticket.id, 'allow')).toBe('approved')
  expect(requests.list()).toEqual([])
  vi.advanceTimersByTime(200)
  expect(await poll()).toEqual({ status: 'completed', cookie: 'signed-cookie' })
  expect(requests.decide(ticket.id, 'deny')).toBe('unavailable')
  vi.advanceTimersByTime(200)
  expect(await poll()).toEqual({ status: 'completed', cookie: 'signed-cookie' })
  expect(await poll(ticket.secret, AUTHORITY, true)).toEqual({ status: 'completed', cookie: 'signed-cookie' })
  expect(issue).toHaveBeenCalledTimes(1)
})

it.each(['allow', 'deny'] as const)('retains the first decision when owner devices disagree: %s', async (first) => {
  const { requests, ticket, poll, issue } = setup()
  const result = first === 'allow' ? 'approved' : 'denied'
  expect(requests.decide(ticket.id, first)).toBe(result)
  expect(requests.decide(ticket.id, first === 'allow' ? 'deny' : 'allow')).toBe(result)
  vi.advanceTimersByTime(200)
  expect((await poll()).status).toBe(first === 'allow' ? 'completed' : 'denied')
  expect(issue).toHaveBeenCalledTimes(first === 'allow' ? 1 : 0)
})

it('withdraws an uncollected approval and preserves denial on cancellation', async () => {
  const { requests, ticket, poll, issue } = setup()
  requests.decide(ticket.id, 'allow')
  expect(await poll(ticket.secret, AUTHORITY, true)).toEqual({ status: 'cancelled' })
  expect(requests.decide(ticket.id, 'allow')).toBe('unavailable')
  vi.advanceTimersByTime(200)
  expect(await poll()).toEqual({ status: 'cancelled' })
  const denied = requests.create(AUTHORITY, SOURCE_IP, credential(), applicant())!
  requests.decide(denied.id, 'deny')
  expect(await requests.poll(denied.id, denied.secret, AUTHORITY, true, issue)).toEqual({ status: 'denied' })
  expect(issue).not.toHaveBeenCalled()
})

it.each(['allow', 'deny'] as const)('does not revive a cancelled request when an owner later chooses %s', async (decision) => {
  const { requests, ticket, poll, issue } = setup()
  expect(await poll(ticket.secret, AUTHORITY, true)).toEqual({ status: 'cancelled' })
  expect(requests.decide(ticket.id, decision)).toBe('unavailable')
  expect(requests.list()).toEqual([])
  vi.advanceTimersByTime(limits.pollIntervalMs)
  expect(await poll()).toEqual({ status: 'cancelled' })
  expect(issue).not.toHaveBeenCalled()
})

it.each(['allow', 'deny'] as const)('rejects a first %s decision at the exact request deadline', async (decision) => {
  const { requests, ticket, poll, issue } = setup()
  vi.advanceTimersByTime(limits.requestTtlMs - 1)
  expect(requests.list()).toEqual([{ id: ticket.id, code: ticket.code, authority: AUTHORITY, sourceIp: SOURCE_IP, expiresInMs: 1 }])
  vi.advanceTimersByTime(1)
  expect(requests.decide(ticket.id, decision)).toBe('unavailable')
  expect(await poll()).toEqual({ status: 'expired' })
  expect(requests.list()).toEqual([])
  expect(issue).not.toHaveBeenCalled()
})

it('expires an approval exactly at its deadline and reclaims capacity', async () => {
  const { requests, ticket, poll, issue } = setup({ maxRequests: 1 })
  requests.decide(ticket.id, 'allow')
  vi.advanceTimersByTime(10_000)
  expect(await poll()).toEqual({ status: 'expired' })
  expect(requests.decide(ticket.id, 'allow')).toBe('unavailable')
  expect(requests.list()).toEqual([])
  expect(requests.create(AUTHORITY, SOURCE_IP, credential(), applicant())).toBeDefined()
  expect(issue).not.toHaveBeenCalled()
})

it('bounds global creation, per-ticket polling, and retention of terminal requests', async () => {
  const { requests, ticket, poll } = setup()
  expect(requests.create(AUTHORITY, SOURCE_IP, credential(), applicant())).toBeUndefined()
  expect(await poll()).toEqual({ status: 'slow-down' })
  vi.advanceTimersByTime(100)
  const second = requests.create(AUTHORITY, SOURCE_IP, credential(), applicant())!
  expect(second.code).not.toBe(ticket.code)
  expect(second.secret).not.toBe(ticket.secret)
  requests.decide(ticket.id, 'deny')
  vi.advanceTimersByTime(100)
  expect(requests.create(AUTHORITY, SOURCE_IP, credential(), applicant())).toBeUndefined()
})

it('keeps approval retryable when Cookie signing is refused or fails', async () => {
  const { requests, ticket, issue, poll } = setup()
  requests.decide(ticket.id, 'allow')
  vi.advanceTimersByTime(200)
  issue.mockResolvedValueOnce(undefined)
  expect(await poll()).toEqual({ status: 'unavailable' })
  vi.advanceTimersByTime(200)
  issue.mockRejectedValueOnce(new Error('signer unavailable'))
  await expect(poll()).rejects.toThrow('signer unavailable')
  vi.advanceTimersByTime(200)
  expect(await poll()).toEqual({ status: 'completed', cookie: 'signed-cookie' })
})

it('delivers the same Cookie to approved polls while a renewal is pending', async () => {
  const { requests, ticket, issue, poll } = setup()
  const signing = Promise.withResolvers<string>()
  issue.mockReturnValueOnce(signing.promise)
  requests.decide(ticket.id, 'allow')
  vi.advanceTimersByTime(limits.pollIntervalMs)
  const first = poll()
  vi.advanceTimersByTime(limits.pollIntervalMs)
  const second = poll()
  signing.resolve('renewed-cookie')
  expect(await first).toEqual({ status: 'completed', cookie: 'renewed-cookie' })
  expect(await second).toEqual({ status: 'completed', cookie: 'renewed-cookie' })
  expect(issue).toHaveBeenCalledOnce()
})

it.each(['cancel', 'expiry', 'unload'] as const)('withholds an in-flight renewal after %s', async (end) => {
  const { requests, ticket, issue, poll } = setup()
  const signing = Promise.withResolvers<string>()
  issue.mockReturnValueOnce(signing.promise)
  requests.decide(ticket.id, 'allow')
  vi.advanceTimersByTime(limits.pollIntervalMs)
  const delivery = poll()
  if (end === 'cancel') await poll(ticket.secret, AUTHORITY, true)
  else if (end === 'expiry') vi.advanceTimersByTime(limits.requestTtlMs)
  else requests.clear()
  signing.resolve('renewed-cookie')
  expect(await delivery).toEqual({ status: end === 'cancel' ? 'cancelled' : 'expired' })
})

it.each(['cancel', 'deny'] as const)('handles %s after Cookie signing fails without changing the first owner decision', async (next) => {
  const { requests, ticket, issue, poll } = setup()
  expect(requests.decide(ticket.id, 'allow')).toBe('approved')
  vi.advanceTimersByTime(limits.pollIntervalMs)
  issue.mockResolvedValueOnce(undefined)
  expect(await poll()).toEqual({ status: 'unavailable' })
  expect(requests.list()).toEqual([])
  if (next === 'cancel') {
    expect(await poll(ticket.secret, AUTHORITY, true)).toEqual({ status: 'cancelled' })
    expect(requests.decide(ticket.id, 'allow')).toBe('unavailable')
    vi.advanceTimersByTime(limits.pollIntervalMs)
    expect(await poll()).toEqual({ status: 'cancelled' })
    expect(issue).toHaveBeenCalledOnce()
  } else {
    expect(requests.decide(ticket.id, 'deny')).toBe('approved')
    vi.advanceTimersByTime(limits.pollIntervalMs)
    expect(await poll()).toEqual({ status: 'completed', cookie: 'signed-cookie' })
    expect(issue).toHaveBeenCalledTimes(2)
  }
})

it('forgets tickets and retained Cookies on unload', async () => {
  const { requests, ticket, poll } = setup()
  requests.decide(ticket.id, 'allow')
  requests.clear()
  expect(requests.list()).toEqual([])
  expect(await poll()).toEqual({ status: 'expired' })
})

it.each(['cancel', 'deny', 'expiry', 'unload'] as const)('withdraws the pending directory row on %s without another poll', async (end) => {
  const { requests, ticket, poll } = setup()
  const withdraw = vi.fn()
  const pending = vi.fn(() => withdraw)
  const detach = requests.attach({ pending })
  if (end === 'cancel') await poll(ticket.secret, AUTHORITY, true)
  else if (end === 'deny') requests.decide(ticket.id, 'deny')
  else if (end === 'expiry') vi.advanceTimersByTime(limits.requestTtlMs)
  else requests.clear()
  expect(withdraw).toHaveBeenCalledOnce()
  detach()
  requests.attach({ pending })
  expect(pending).toHaveBeenCalledOnce()
})

it('withdraws a new applicant when a synchronous directory observer denies the request', () => {
  const { requests, ticket } = setup()
  requests.decide(ticket.id, 'deny')
  const next = credential()
  const withdraw = vi.fn()
  requests.attach({ pending: () => {
    expect(requests.decide(next.id, 'deny')).toBe('denied')
    return withdraw
  } })
  vi.advanceTimersByTime(limits.requestIntervalMs)
  expect(requests.create(AUTHORITY, SOURCE_IP, next, applicant())).toBeDefined()
  expect(withdraw).toHaveBeenCalledOnce()
  expect(requests.list()).toEqual([])
})

it('schedules pending expiry only while the directory is mounted and keeps the original deadline', () => {
  const { requests } = setup()
  expect(vi.getTimerCount()).toBe(0)
  const withdraw = vi.fn()
  const directory = { pending: () => withdraw }
  vi.advanceTimersByTime(1000)
  const detach = requests.attach(directory)
  expect(vi.getTimerCount()).toBe(1)
  detach()
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(1000)
  requests.attach(directory)
  vi.advanceTimersByTime(limits.requestTtlMs - 2001)
  expect(withdraw).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(1)
  expect(withdraw).toHaveBeenCalledTimes(2)
})

it('replays creation before rate and capacity checks without extending expiry or replacing the source IP', () => {
  const { requests, ticket } = setup({ maxRequests: 1 })
  expect(requests.create(AUTHORITY, '198.51.100.42', ticket, applicant())).toEqual(ticket)
  vi.advanceTimersByTime(100)
  expect(requests.create(AUTHORITY, SOURCE_IP, ticket, applicant())).toEqual({ ...ticket, expiresInMs: 9900 })
  expect(requests.create('https://other.test', SOURCE_IP, ticket, applicant())).toBeUndefined()
  expect(requests.create(AUTHORITY, SOURCE_IP, { ...ticket, secret: 'b'.repeat(43) }, applicant())).toBeUndefined()
  expect(requests.list()).toHaveLength(1)
})

it('does not revive a cancelled creation when its older HTTP request arrives after a replacement from the same IP', async () => {
  const { requests, ticket, poll, issue } = setup()
  expect((await poll(ticket.secret, AUTHORITY, true)).status).toBe('cancelled')
  vi.advanceTimersByTime(limits.requestIntervalMs)
  const replacement = requests.create(AUTHORITY, SOURCE_IP, credential(), applicant())!
  expect(replacement.id).not.toBe(ticket.id)
  expect(replacement.secret).not.toBe(ticket.secret)
  expect(requests.create(AUTHORITY, SOURCE_IP, ticket, applicant())).toMatchObject({ id: ticket.id, code: ticket.code })
  expect(requests.decide(ticket.id, 'allow')).toBe('unavailable')
  expect(requests.list().map(row => row.id)).toEqual([replacement.id])
  vi.advanceTimersByTime(limits.pollIntervalMs)
  expect((await poll()).status).toBe('cancelled')
  expect((await requests.poll(replacement.id, ticket.secret, AUTHORITY, false, issue)).status).toBe('expired')
  expect((await requests.poll(replacement.id, replacement.secret, AUTHORITY, false, issue)).status).toBe('pending')
  expect(issue).not.toHaveBeenCalled()
})
