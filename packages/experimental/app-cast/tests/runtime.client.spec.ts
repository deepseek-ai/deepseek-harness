// @vitest-environment jsdom
/** Client capture subscription and dismissal without native pixels. */
import type {} from '@deepseek-ai/dsh-app-cast/remote'
import { afterEach, expect, test, vi } from 'vitest'
import { RemoteMock, ok, openStream } from '@deepseek-ai/dsh-remote-mock'
import { brandString } from '@deepseek-ai/dsh-brand'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { AppCastClient } from '../src/client/runtime.ts'
import type { AppCastId, AppCastState } from '../src/types.ts'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
const session = brandString<SessionId>('session')
const id = brandString<AppCastId>('capture')
const initial: AppCastState = { id, active: true, status: 'starting' }

function fixture() {
  const remote = RemoteMock.create().stream('appCast/events', openStream([]))
  remote.remote.appCast.dismiss.mockResolvedValue(ok(undefined))
  const report = vi.fn()
  const client = new AppCastClient(remote.remote.appCast, report, () => 5)
  cleanup.push(async () => { await client.dispose(); remote.assertNoUnmatched() })
  return { client, remote, report }
}

test('automatically opens on access and keeps a dismissed capture hidden across late updates until the Host removes it', async () => {
  const { client, remote } = fixture()
  client.watch(session)
  remote.streams.push('appCast/events', [initial])
  await vi.waitFor(() => { expect(client.windows.getSnapshot()).toEqual([initial]) })
  client.dismiss(initial)
  expect(remote.remote.appCast.dismiss).toHaveBeenCalledWith(id)
  expect(client.windows.getSnapshot()).toEqual([])
  remote.streams.push('appCast/events', [{ ...initial, active: false }])
  await remote.streams.drained('appCast/events')
  expect(client.windows.getSnapshot()).toEqual([])
  remote.streams.push('appCast/events', [{ ...initial, status: 'streaming' }])
  await remote.streams.drained('appCast/events')
  expect(client.windows.getSnapshot()).toEqual([])
  remote.streams.push('appCast/events', [])
  await remote.streams.drained('appCast/events')
  expect(client.windows.getSnapshot()).toEqual([])
})

test('closing one of two previews preserves the other while the Host acknowledges dismissal', async () => {
  const { client, remote } = fixture()
  const second = { ...initial, id: brandString<AppCastId>('second') }
  client.watch(session)
  remote.streams.push('appCast/events', [initial, second])
  await vi.waitFor(() => { expect(client.windows.getSnapshot()).toEqual([initial, second]) })
  client.dismiss(initial)
  expect(client.windows.getSnapshot()).toEqual([second])
  remote.streams.push('appCast/events', [initial, second])
  await remote.streams.drained('appCast/events')
  expect(client.windows.getSnapshot()).toEqual([second])
  expect(remote.remote.appCast.dismiss.mock.calls).toEqual([[id]])
})

test('disabling auto cast releases the viewer and removes its previews', async () => {
  const { client, remote } = fixture()
  client.watch(session)
  client.watch(session)
  remote.streams.push('appCast/events', [initial])
  await vi.waitFor(() => { expect(client.windows.getSnapshot()).toHaveLength(1) })
  remote.streams.push('appCast/events', [{ ...initial, active: false }])
  client.watch(undefined)
  expect(client.windows.getSnapshot()).toEqual([])
  await vi.waitFor(() => { expect(remote.log.streams('appCast/events')[0]?.state).toBe('cancelled') })
  expect(client.windows.getSnapshot()).toEqual([])
})

test('reopens an ended subscription in the same Session and reports a refused dismissal', async () => {
  const { client, remote, report } = fixture()
  client.watch(session)
  remote.streams.push('appCast/events', [initial])
  await vi.waitFor(() => { expect(client.windows.getSnapshot()).toHaveLength(1) })
  remote.remote.appCast.dismiss.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'refused', {}) })
  client.dismiss(initial)
  await vi.waitFor(() => { expect(report).toHaveBeenCalledWith(expect.objectContaining({ code: 'gateway/internal', message: 'refused' })) })
  remote.streams.end('appCast/events')
  await vi.waitFor(() => { expect(remote.log.streams('appCast/events')).toHaveLength(2) })
  expect(client.windows.getSnapshot()).toEqual([])
  remote.streams.push('appCast/events', [{ ...initial, status: 'streaming' }])
  await vi.waitFor(() => { expect(client.windows.getSnapshot()[0]?.status).toBe('streaming') })
})

test('retries a failed capture and reports a refused retry', async () => {
  const { client, remote, report } = fixture()
  const failed: AppCastState = { ...initial, status: 'failed', failure: { code: 'capture-failed' } }
  client.watch(session)
  remote.streams.push('appCast/events', [failed])
  await vi.waitFor(() => { expect(client.windows.getSnapshot()).toEqual([failed]) })
  remote.remote.appCast.retry.mockResolvedValueOnce(ok(undefined))
  client.retry(failed)
  await vi.waitFor(() => { expect(remote.remote.appCast.retry).toHaveBeenCalledWith(id) })
  remote.remote.appCast.retry.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'refused', {}) })
  client.retry(failed)
  await vi.waitFor(() => { expect(report).toHaveBeenCalledWith(expect.objectContaining({ code: 'gateway/internal', message: 'refused' })) })
})

test('retries an unavailable endpoint during a Host reload and stops on a terminal error', async () => {
  const { client, remote, report } = fixture()
  client.watch(session)
  for (const code of ['gateway/service-unavailable', 'gateway/invocation-unavailable', 'gateway/carrier-lost']) {
    await vi.waitFor(() => { expect(remote.log.streams('appCast/events').at(-1)?.state).toBe('open') })
    const before = remote.log.streams('appCast/events').length
    remote.streams.fail('appCast/events', Object.assign(new Error('reloading'), { code }))
    await vi.waitFor(() => { expect(remote.log.streams('appCast/events')).toHaveLength(before + 1) })
  }
  const terminal = new Error('Capture unavailable')
  remote.streams.fail('appCast/events', terminal)
  await vi.waitFor(() => { expect(report).toHaveBeenCalledWith(terminal) })
})

test('a stream failure racing Session closure does not report an error for the old Session', async () => {
  const { client, remote, report } = fixture()
  client.watch(session)
  remote.streams.fail('appCast/events', new Error('closing'))
  client.watch(undefined)
  await client.dispose()
  expect(report).not.toHaveBeenCalled()
})
