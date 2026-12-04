// @vitest-environment jsdom
/** The browser half mounts the Remote namespace, follows the view with retries, forwards decisions, and leaves with the plugin. */
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { StaticRemoteAccess } from '@deepseek-ai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { inject, mountAutoResume } from '../src/client/mount.ts'
import type { SessionAutoResumeInjected } from '../src/client/RecoveryCard.tsx'
import type { SessionAutoResumeView } from '../src/types.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-session-auto-resume', descriptors: [] }
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.useRealTimers()
  vi.doUnmock('@deepseek-ai/dsh-session-auto-resume/remote')
})

/** Single-consumer stream the spec drives frame by frame. */
function scriptedStream() {
  const pending: Array<{ value: SessionAutoResumeView } | { error: Error } | { end: true }> = []
  let wake: (() => void) | undefined
  const accept = vi.fn()
  const stream = {
    dispose: vi.fn(() => Promise.resolve()),
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const next = pending.shift()
        if (next === undefined) {
          await new Promise<void>((resolve) => { wake = resolve })
          continue
        }
        if ('error' in next) throw next.error
        if ('end' in next) return
        yield { generation: 1, value: next.value, signal: new AbortController().signal, accept }
      }
    },
  }
  return {
    stream, accept,
    push(value: SessionAutoResumeView) { pending.push({ value }); wake?.() },
    fail(error: Error) { pending.push({ error }); wake?.() },
    end() { pending.push({ end: true }); wake?.() },
  }
}

const VIEW: SessionAutoResumeView = { previousRun: 'settled', selectionLimit: 10, items: [], earlierRuns: [] }

async function fixture(allowed = true) {
  const ctx = new Context()
  contexts.push(ctx)
  const streams: Array<ReturnType<typeof scriptedStream>> = []
  const options: Array<RemoteStreamOptions<SessionAutoResumeView>> = []
  const unmount = vi.fn(() => Promise.resolve())
  class TestRemote extends Service {
    constructor() { super(ctx, 'remote') }
    $mount(value: TypertRemoteContribution) { expect(value).toBe(contribution); return Promise.resolve(unmount) }
    $stream(value: RemoteStreamOptions<SessionAutoResumeView>) {
      options.push(value)
      const script = scriptedStream()
      streams.push(script)
      return script.stream
    }
  }
  new TestRemote()
  const watch = vi.fn()
  const decide = vi.fn((): Promise<RemoteResult<void>> => Promise.resolve({ ok: true, value: undefined }))
  ctx.provide('remote.sessionAutoResume', { watch, decide } as never)
  const openSession = vi.fn()
  ctx.provide('uiWorkspace', { openSession } as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  new StaticRemoteAccess(ctx, () => allowed)
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: { 'shell.overlay': { kind: 'list', scope: 'root' } } } as never, () => null)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const info = vi.spyOn(ctx.logger, 'info').mockImplementation(() => {})
  return { ctx, streams, options, unmount, watch, decide, openSession, warn, info }
}

function face(ctx: Context): SessionAutoResumeInjected {
  const entry = ctx.slots.entries('shell.overlay')[0]
  if (entry === undefined || typeof entry.inject !== 'function') throw new Error('the recovery card is not registered')
  const value = entry.inject()
  injectedFace(value)
  return value
}

function injectedFace(value: Record<string, unknown>): asserts value is Record<string, unknown> & SessionAutoResumeInjected {
  if (typeof value.decide !== 'function' || typeof value.openSession !== 'function') throw new Error('unexpected card face')
}

describe('plugin body', () => {
  it('mounts the namespace, publishes frames, forwards decisions, and withdraws everything on disposal', async () => {
    const run = await fixture()
    const dispose = await mountAutoResume(run.ctx, contribution)
    await vi.waitFor(() => { expect(run.streams).toHaveLength(1) })
    expect(run.ctx.slots.entries('shell.overlay').map(entry => [entry.options.id, entry.locale])).toEqual([['session-auto-resume.card', 'sessionAutoResume']])
    expect(run.ctx.locale.bind('sessionAutoResume')('panel.label')).toBe('Session recovery')
    const injected = face(run.ctx)
    expect(injected.hooks.autoResume.getSnapshot()).toBeNull()
    const signal = new AbortController().signal
    run.options[0]!.open(signal)
    expect(run.watch).toHaveBeenCalledWith(signal)
    expect(run.options[0]!.ended(true).message).toBe('session auto-resume view stream ended')
    run.streams[0]!.push(VIEW)
    await vi.waitFor(() => { expect(injected.hooks.autoResume.getSnapshot()).toBe(VIEW) })
    expect(run.streams[0]!.accept).toHaveBeenCalledOnce()

    const sessionId = brandString<SessionId>('a')
    expect(await injected.decide({ resume: [sessionId], dismiss: [] })).toBe(true)
    expect(run.decide).toHaveBeenCalledWith({ resume: ['a'], dismiss: [] })
    const refused = new RemoteError('gateway/internal', 'refused', {})
    run.decide.mockResolvedValueOnce({ ok: false, error: refused })
    expect(await injected.decide({ resume: [], dismiss: [sessionId] })).toBe(false)
    expect(run.warn).toHaveBeenCalledWith('session-auto-resume: decision failed; the card enables its controls again', refused)
    injected.openSession(sessionId)
    expect(run.openSession).toHaveBeenCalledWith('a')

    await dispose()
    expect(run.ctx.slots.entries('shell.overlay')).toEqual([])
    expect(run.streams[0]!.stream.dispose).toHaveBeenCalled()
    expect(run.unmount).toHaveBeenCalledOnce()
  })

  it('hides the card on a terminal stream failure and reopens the stream with backoff', async () => {
    const run = await fixture()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const dispose = await mountAutoResume(run.ctx, contribution)
    await vi.waitFor(() => { expect(run.streams).toHaveLength(1) })
    const injected = face(run.ctx)
    run.streams[0]!.push(VIEW)
    await vi.waitFor(() => { expect(injected.hooks.autoResume.getSnapshot()).toBe(VIEW) })
    run.streams[0]!.fail(new Error('service unavailable'))
    await vi.waitFor(() => { expect(injected.hooks.autoResume.getSnapshot()).toBeNull() })
    expect(run.info).toHaveBeenCalledWith('session-auto-resume: view stream stopped; reopening it', new Error('service unavailable'))
    expect(run.streams).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.streams).toHaveLength(2)
    // A stream that ends without a failure is reopened too, after a doubled delay.
    run.streams[1]!.end()
    await vi.waitFor(() => { expect(run.streams[1]!.stream.dispose).toHaveBeenCalled() })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.streams).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.streams).toHaveLength(3)
    run.streams[2]!.push(VIEW)
    await vi.waitFor(() => { expect(injected.hooks.autoResume.getSnapshot()).toBe(VIEW) })
    run.streams[2]!.fail(new Error('again'))
    await vi.waitFor(() => { expect(injected.hooks.autoResume.getSnapshot()).toBeNull() })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.streams).toHaveLength(4)
    await dispose()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(run.streams).toHaveLength(4)
  })

  it('stops quietly when the plugin leaves while a stream fails', async () => {
    const run = await fixture()
    const dispose = await mountAutoResume(run.ctx, contribution)
    await vi.waitFor(() => { expect(run.streams).toHaveLength(1) })
    await dispose()
    run.streams[0]!.fail(new Error('closed'))
    await vi.waitFor(() => { expect(run.streams[0]!.stream.dispose).toHaveBeenCalledTimes(2) })
    expect(run.info).not.toHaveBeenCalled()
    expect(run.streams).toHaveLength(1)
  })

  it('shows nothing and opens no stream for a Peer that may not watch', async () => {
    const run = await fixture(false)
    await mountAutoResume(run.ctx, contribution)
    expect(run.ctx.slots.entries('shell.overlay')).toEqual([])
    expect(run.streams).toEqual([])
  })

  it('loads the browser entry through its generated Remote contribution', async () => {
    const run = await fixture()
    vi.doMock('@deepseek-ai/dsh-session-auto-resume/remote', () => ({ default: contribution }))
    const browser = await import('../src/client/index.ts')
    expect(browser.inject).toEqual(inject)
    const fiber = run.ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
    await fiber
    expect(run.ctx.slots.entries('shell.overlay')).toHaveLength(1)
    await fiber.dispose()
    expect(run.ctx.slots.entries('shell.overlay')).toEqual([])
    expect(run.unmount).toHaveBeenCalledOnce()
  })
})
