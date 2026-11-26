/** The shared bot state: one Host stream while watched, its failures and retries, mutations, checks and provisioning. */
import { expect, it } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { ImBotsModel } from '../src/client/model.ts'
import type { ImBotView, ImProvisionFrame } from '../src/types.ts'
import { bot, fakeHost, fakeRemote, snapshot, streamOf } from './fixtures.client.ts'

function model() {
  const remote = fakeRemote()
  const host = fakeHost()
  return { remote, host, model: new ImBotsModel(remote.face, remote.choices, host.opener) }
}

it('opens one stream for every watcher, follows its snapshots, and closes it after the last watcher leaves', async () => {
  const { remote, host, model: bots } = model()
  expect(bots.store.getSnapshot()).toEqual({ phase: 'loading', snapshot: undefined })
  const stop = bots.watch()
  const second = bots.watch()
  expect(host.opener).toHaveBeenCalledOnce()
  await expect.poll(() => bots.store.getSnapshot()).toEqual({ phase: 'ready', snapshot })
  // The stream opens the Host's `watch` with each generation's signal.
  const signal = new AbortController().signal
  void host.opener.mock.calls[0]![0](signal)
  expect(remote.watch).toHaveBeenCalledWith(signal)

  host.publish({ ...snapshot, bots: [] })
  await expect.poll(() => bots.store.getSnapshot().snapshot?.bots).toEqual([])
  stop()
  stop()
  expect(host.streams[0]!.closed).toBe(false)
  second()
  expect(host.streams[0]!.closed).toBe(true)
  bots.watch()
  expect(host.opener).toHaveBeenCalledTimes(2)
  bots.dispose()
  expect(host.streams[1]!.closed).toBe(true)
})

it('keeps the last snapshot while the connection is lost or the stream ended, and follows again on refresh', async () => {
  const { host, model: bots } = model()
  bots.watch()
  await expect.poll(() => bots.store.getSnapshot().phase).toBe('ready')
  host.lose()
  expect(bots.store.getSnapshot()).toEqual({ phase: 'failed', snapshot })
  // The stream reconnects by itself and delivers again.
  host.publish(snapshot)
  await expect.poll(() => bots.store.getSnapshot().phase).toBe('ready')

  host.end()
  await expect.poll(() => bots.store.getSnapshot()).toEqual({ phase: 'failed', snapshot })
  await bots.refresh()
  expect(host.opener).toHaveBeenCalledTimes(2)
  expect(host.streams[0]!.closed).toBe(true)
  await expect.poll(() => bots.store.getSnapshot().phase).toBe('ready')
  bots.dispose()
})

it('reports a stream refused before its first snapshot, follows nothing while unwatched, and drops items after disposal', async () => {
  const { host, model: bots } = model()
  await bots.refresh()
  expect(host.opener).not.toHaveBeenCalled()
  host.refuseNext()
  bots.watch()
  await expect.poll(() => bots.store.getSnapshot()).toEqual({ phase: 'failed', snapshot: undefined })
  await bots.refresh()
  await expect.poll(() => bots.store.getSnapshot().phase).toBe('ready')
  bots.dispose()
  host.streams.at(-1)!.push({ ...snapshot, bots: [] })
  await Promise.resolve()
  expect(bots.store.getSnapshot().snapshot).toEqual(snapshot)
  bots.watch()
  expect(host.opener).toHaveBeenCalledTimes(2)
})

it('opens no stream after disposal, and none when the last watcher leaves while a refresh closes the old one', async () => {
  const disposed = model()
  disposed.model.dispose()
  disposed.model.watch()
  expect(disposed.host.opener).not.toHaveBeenCalled()

  const { host, model: bots } = model()
  const stop = bots.watch()
  const refreshing = bots.refresh()
  stop()
  await refreshing
  expect(host.opener).toHaveBeenCalledOnce()
  expect(host.streams[0]!.closed).toBe(true)
  bots.dispose()
})

it('leaves the list to the stream after each mutation and throws the Remote failure of a refused one', async () => {
  const { remote, host, model: bots } = model()
  const id = bot.id
  expect(await bots.create({ platform: 'lark', label: 'A', appId: 'a', secret: 's', access: bot.access })).toBe(bot)
  await bots.update(id, { enabled: false })
  await bots.setSecret(id, 'n')
  await bots.remove(id)
  expect(remote.create).toHaveBeenCalledOnce()
  expect(host.opener).not.toHaveBeenCalled()
  const refused = new RemoteError('imConnector/not-found', 'gone', {})
  remote.remove.mockResolvedValueOnce({ ok: false, error: refused })
  await expect(bots.remove(id)).rejects.toBe(refused)
})

it('checks readiness through the caller signal and reads dispatcher choices', async () => {
  const { remote, model: bots } = model()
  expect(await bots.check(bot.id, new AbortController().signal)).toEqual({ kind: 'ready' })
  remote.check.mockResolvedValueOnce({ ok: false, error: new RemoteError('imConnector/unavailable', 'off', {}) })
  await expect(bots.check(bot.id, new AbortController().signal)).rejects.toMatchObject({ code: 'imConnector/unavailable' })
  expect(await bots.dispatchChoices()).toEqual({
    presets: [{ id: 'im', name: 'IM' }], providers: [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'v4', name: 'V4' }] }],
  })
})

it('delivers notices, resolves with the created bot, and cancels the stream', async () => {
  const { remote, model: bots } = model()
  const notices: ImProvisionFrame[] = []
  const created: ImBotView = { ...bot, label: 'Scanned' }
  remote.provision.mockReturnValueOnce(streamOf([
    { kind: 'notice', message: 'Scan', url: 'https://example.test' }, { kind: 'created', bot: created },
  ]))
  const run = bots.provision({ platform: 'lark', label: 'Scanned', access: bot.access, admitOwner: true }, (notice) => { notices.push(notice) })
  expect(await run.done).toBe(created)
  expect(notices).toEqual([{ kind: 'notice', message: 'Scan', url: 'https://example.test' }])

  const empty = streamOf([])
  remote.provision.mockReturnValueOnce(empty)
  const ended = bots.provision({ platform: 'lark', label: 'X', access: bot.access, admitOwner: false }, () => {})
  await expect(ended.done).rejects.toThrow('without a bot')
  ended.cancel()
  expect(empty.dispose).toHaveBeenCalledOnce()
  expect(remote.provision.mock.calls[1]?.[1]?.aborted).toBe(true)
})
