/** The shared bot state: reads, coalesced refreshes, the Host's refresh interval, mutations, checks and provisioning. */
import { afterEach, expect, it, vi } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { ImBotsModel } from '../src/client/model.ts'
import type { ImBotView, ImConnectorSnapshot, ImProvisionFrame } from '../src/types.ts'
import { bot, fakeRemote, snapshot, streamOf } from './fixtures.client.ts'

afterEach(() => { vi.useRealTimers() })

it('reads on watch, refreshes on the Host interval while watched, and keeps the last snapshot after a failed read', async () => {
  vi.useFakeTimers()
  const remote = fakeRemote()
  const model = new ImBotsModel(remote.face, remote.choices)
  expect(model.store.getSnapshot()).toEqual({ phase: 'loading', snapshot: undefined })
  const stop = model.watch()
  const second = model.watch()
  await vi.waitFor(() => { expect(model.store.getSnapshot().phase).toBe('ready') })
  expect(remote.snapshot).toHaveBeenCalledOnce()
  remote.snapshot.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'down', {}) })
  await vi.advanceTimersByTimeAsync(1000)
  expect(remote.snapshot).toHaveBeenCalledTimes(2)
  expect(model.store.getSnapshot()).toEqual({ phase: 'failed', snapshot })
  await vi.advanceTimersByTimeAsync(1000)
  expect(remote.snapshot).toHaveBeenCalledTimes(3)
  stop()
  stop()
  second()
  await vi.advanceTimersByTimeAsync(5000)
  expect(remote.snapshot).toHaveBeenCalledTimes(3)
  model.dispose()
})

it('coalesces refreshes requested during a read into one more read, and drops reads after disposal', async () => {
  const remote = fakeRemote()
  const model = new ImBotsModel(remote.face, remote.choices)
  const first = Promise.withResolvers<{ ok: true; value: ImConnectorSnapshot }>()
  remote.snapshot.mockReturnValueOnce(first.promise)
  const reading = model.refresh()
  void model.refresh()
  void model.refresh()
  first.resolve({ ok: true, value: { ...snapshot, bots: [] } })
  await reading
  expect(remote.snapshot).toHaveBeenCalledTimes(2)
  expect(model.store.getSnapshot().snapshot).toEqual(snapshot)

  const late = Promise.withResolvers<{ ok: true; value: ImConnectorSnapshot }>()
  remote.snapshot.mockReturnValueOnce(late.promise)
  const pending = model.refresh()
  model.dispose()
  late.resolve({ ok: true, value: { ...snapshot, bots: [] } })
  await pending
  expect(model.store.getSnapshot().snapshot).toEqual(snapshot)
})

it('refreshes after each successful mutation and throws the Remote failure of a refused one', async () => {
  const remote = fakeRemote()
  const model = new ImBotsModel(remote.face, remote.choices)
  const id = bot.id
  await model.create({ platform: 'lark', label: 'A', appId: 'a', secret: 's', access: bot.access })
  await model.update(id, { enabled: false })
  await model.setSecret(id, 'n')
  await model.remove(id)
  expect(remote.snapshot).toHaveBeenCalledTimes(4)
  const refused = new RemoteError('imConnector/not-found', 'gone', {})
  remote.remove.mockResolvedValueOnce({ ok: false, error: refused })
  await expect(model.remove(id)).rejects.toBe(refused)
  expect(remote.snapshot).toHaveBeenCalledTimes(4)
})

it('checks readiness through the caller signal and reads dispatcher choices', async () => {
  const remote = fakeRemote()
  const model = new ImBotsModel(remote.face, remote.choices)
  expect(await model.check(bot.id, new AbortController().signal)).toEqual({ kind: 'ready' })
  remote.check.mockResolvedValueOnce({ ok: false, error: new RemoteError('imConnector/unavailable', 'off', {}) })
  await expect(model.check(bot.id, new AbortController().signal)).rejects.toMatchObject({ code: 'imConnector/unavailable' })
  expect(await model.dispatchChoices()).toEqual({
    presets: [{ id: 'im', name: 'IM' }], providers: [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'v4', name: 'V4' }] }],
  })
})

it('delivers notices, resolves with the created bot after a refresh, and cancels the stream', async () => {
  const remote = fakeRemote()
  const model = new ImBotsModel(remote.face, remote.choices)
  const notices: ImProvisionFrame[] = []
  const created: ImBotView = { ...bot, label: 'Scanned' }
  remote.provision.mockReturnValueOnce(streamOf([
    { kind: 'notice', message: 'Scan', url: 'https://example.test' }, { kind: 'created', bot: created },
  ]))
  const run = model.provision({ platform: 'lark', label: 'Scanned', access: bot.access, admitOwner: true }, (notice) => { notices.push(notice) })
  expect(await run.done).toBe(created)
  expect(notices).toEqual([{ kind: 'notice', message: 'Scan', url: 'https://example.test' }])
  expect(remote.snapshot).toHaveBeenCalledOnce()

  const empty = streamOf([])
  remote.provision.mockReturnValueOnce(empty)
  const ended = model.provision({ platform: 'lark', label: 'X', access: bot.access, admitOwner: false }, () => {})
  await expect(ended.done).rejects.toThrow('without a bot')
  ended.cancel()
  expect(empty.dispose).toHaveBeenCalledOnce()
  expect(remote.provision.mock.calls[1]?.[1]?.aborted).toBe(true)
})
