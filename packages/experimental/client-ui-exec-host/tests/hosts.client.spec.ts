// @vitest-environment jsdom
/** The browser half's execution-host list, followed through the Remote's stream. */
import { Context } from '@deepseek-ai/cordis'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ExecHostList } from '../src/client/hosts.ts'
import { hostStream } from './fixtures/host-stream.client.ts'

const BUILD = { handle: 'build', displayName: 'Build host' }
const CI = { handle: 'ci', displayName: 'CI host' }

function bench(first = [BUILD]) {
  const ctx = new Context()
  const stream = hostStream(first)
  new TestRemote(ctx, { execHostOption: { watchHosts: stream.watchHosts } })
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const hosts = new ExecHostList(ctx)
  onTestFinished(async () => {
    await hosts.dispose()
    await ctx.fiber.dispose()
  })
  return { hosts, stream, warn }
}

it('lists no host until the Host answers, then each list the Host sends', async () => {
  const { hosts, stream, warn } = bench()
  expect(hosts.store.getSnapshot()).toEqual([])
  // An empty list that is no answer yet is told apart from the Host's answer that it lists no host.
  expect(hosts.status.getSnapshot()).toBe('pending')
  await vi.waitFor(() => { expect(hosts.store.getSnapshot()).toEqual([BUILD]) })
  expect(hosts.status.getSnapshot()).toBe('listed')
  stream.publish([BUILD, CI])
  await vi.waitFor(() => { expect(hosts.store.getSnapshot()).toEqual([BUILD, CI]) })
  stream.publish([])
  await vi.waitFor(() => { expect(hosts.store.getSnapshot()).toEqual([]) })
  expect(hosts.status.getSnapshot()).toBe('listed')
  expect(warn).not.toHaveBeenCalled()
})

it('never shows a reader the answered status before the hosts of that answer', async () => {
  const { hosts } = bench()
  const seen: [string, number][] = []
  hosts.status.subscribe(() => { seen.push([hosts.status.getSnapshot(), hosts.store.getSnapshot().length]) })
  await vi.waitFor(() => { expect(hosts.status.getSnapshot()).toBe('listed') })
  // A reader that names a host by the list would otherwise show the handle for one render.
  expect(seen).toEqual([['listed', 1]])
})

it.each([
  ['fails', new Error('the Host refused the stream'), 'the Host refused the stream'],
  ['ends', 'ended' as const, 'the execution hosts stream ended'],
])('lists no host once the stream %s, and reports the failure', async (_case, outcome, message) => {
  const { hosts, stream, warn } = bench()
  await vi.waitFor(() => { expect(hosts.store.getSnapshot()).toEqual([BUILD]) })
  stream.script(outcome)
  await vi.waitFor(() => { expect(hosts.store.getSnapshot()).toEqual([]) })
  expect(hosts.status.getSnapshot()).toBe('failed')
  expect(warn).toHaveBeenCalledWith('execution hosts stream failed: %s', expect.objectContaining({ message }))
  // The stream stays closed: a later change of the Host's list reaches nothing.
  stream.script('open')
  stream.publish([CI])
  await new Promise((resolve) => { setImmediate(resolve) })
  expect(hosts.store.getSnapshot()).toEqual([])
  expect(hosts.status.getSnapshot()).toBe('failed')
  expect(stream.opened).toHaveLength(1)
})

it('closes the stream when disposed, and reports nothing', async () => {
  const { hosts, stream, warn } = bench()
  await vi.waitFor(() => { expect(hosts.store.getSnapshot()).toEqual([BUILD]) })
  await hosts.dispose()
  expect(stream.opened[0]?.aborted).toBe(true)
  expect(hosts.store.getSnapshot()).toEqual([BUILD])
  expect(hosts.status.getSnapshot()).toBe('listed')
  expect(warn).not.toHaveBeenCalled()
})
