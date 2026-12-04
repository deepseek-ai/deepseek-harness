import { Context } from '@deepseek-ai/cordis'
import { type SessionId } from '@deepseek-ai/dsh-session'
import Sessions from '@deepseek-ai/dsh-session-store'
import SandboxPolicy, { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { expect, it, onTestFinished, vi } from 'vitest'
import { PtcCalls } from '../src/ptc-calls.ts'
import { CodeRunFailedError } from '../src/errors.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'

async function setup() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Sessions)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjections)
  const calls = new PtcCalls(ctx)
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write' })
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('ptc-calls') })
  const policy = () => ctx.sandboxPolicy.resolve({ session })
  const signal = new AbortController().signal
  return { ctx, session, calls, policy, signal }
}

it('commits policy immediately, cancels existing calls, and waits for their complete cleanup before reading the latest mode', async () => {
  const { ctx, session, calls, policy, signal } = await setup()
  const cleanup = Promise.withResolvers<undefined>()
  let oldSignal: AbortSignal | undefined
  const first = calls.run(session.id, signal, policy, async (current) => { oldSignal = current; await cleanup.promise })
  const next = vi.fn(async () => policy().mode)
  try {
    session.append('turn/start', { turn: 1 })
    session.append('workspace-root/change', { cwd: policy().workspaceRoot })
    setSandboxMode(await createLiveSession(ctx, { id: brandString<SessionId>('another') }), 'read-only')
    setSandboxMode(session, 'workspace-write')
    expect(oldSignal?.aborted).toBe(false)
    setSandboxMode(session, 'read-only')
    expect(policy().mode).toBe('read-only')
    expect(oldSignal?.aborted).toBe(true)
    const second = calls.run(session.id, signal, policy, next)
    expect(next).not.toHaveBeenCalled()
    setSandboxMode(session, 'danger-full-access')
    cleanup.resolve(undefined)
    await first
    expect(await second).toBe('danger-full-access')
  } finally { cleanup.resolve(undefined); await first }
})

it('keeps a program without a file policy running across Session policy changes', async () => {
  const { session, calls, signal } = await setup()
  await calls.run(session.id, signal, () => undefined, async (current) => {
    session.append('workspace-root/change', { cwd: '/checkout' })
    setSandboxMode(session, 'read-only')
    expect(current.aborted).toBe(false)
  })
})

it('releases failed calls and allows same-policy calls to overlap', async () => {
  const { session, calls, policy, signal } = await setup()
  const cleanup = Promise.withResolvers<undefined>()
  const first = calls.run(session.id, signal, policy, () => cleanup.promise)
  try {
    await expect(calls.run(session.id, signal, policy, async () => { throw new Error('failed call') })).rejects.toThrow('failed call')
    expect(await calls.run(session.id, signal, policy, async () => 'next')).toBe('next')
  } finally { cleanup.resolve(undefined); await first }
})

it('honors cancellation while waiting for a canceled predecessor', async () => {
  const { session, calls, policy, signal } = await setup()
  const cleanup = Promise.withResolvers<undefined>()
  const first = calls.run(session.id, signal, policy, () => cleanup.promise)
  setSandboxMode(session, 'read-only')
  const controller = new AbortController()
  const next = vi.fn(async () => 'unexpected')
  const second = calls.run(session.id, controller.signal, policy, next)
  const rejected = expect(second).rejects.toThrow('caller canceled')
  controller.abort(new Error('caller canceled'))
  cleanup.resolve(undefined)
  await first
  await rejected
  expect(next).not.toHaveBeenCalled()
})

it('unloads the executor only after calls stop and refuses late admission', async () => {
  const { ctx, session, calls, policy, signal } = await setup()
  const cleanup = Promise.withResolvers<undefined>()
  const stopped = Promise.withResolvers<undefined>()
  const first = calls.run(session.id, signal, policy, async (current) => {
    current.addEventListener('abort', () => { stopped.resolve(undefined) }, { once: true })
    await cleanup.promise
  })
  const disposed = ctx.fiber.dispose()
  try {
    await stopped.promise
    const next = calls.run(session.id, signal, policy, async () => 'unexpected')
    const rejected = expect(next).rejects.toThrow('PTC tool registry disposed')
    cleanup.resolve(undefined)
    await first
    await rejected
    await disposed
    await expect(calls.run(session.id, signal, policy, async () => 'unexpected')).rejects.toThrow('PTC tool registry disposed')
    await expect(calls.run(session.id, signal, policy, async () => 'unexpected')).rejects.toMatchObject({
      name: 'CodeRunFailedError', code: 'CODE_RUN_UNAVAILABLE',
    })
  } finally { cleanup.resolve(undefined); await first; await disposed }
})

it('resets from the host while a call is stuck and blocks admission until release and call cleanup finish', async () => {
  const { session, calls, signal } = await setup()
  const cleanup = Promise.withResolvers<undefined>()
  const releaseStarted = Promise.withResolvers<undefined>()
  const released = Promise.withResolvers<undefined>()
  let activeSignal: AbortSignal | undefined
  const first = calls.run(session.id, signal, () => undefined, async (current) => { activeSignal = current; await cleanup.promise })
  const release = vi.fn(async () => { releaseStarted.resolve(undefined); await released.promise })
  const reset = calls.reset(session.id, release)
  const nextBody = vi.fn(async () => 'fresh')
  const next = calls.run(session.id, signal, () => undefined, nextBody)
  try {
    expect(activeSignal?.aborted).toBe(true)
    expect(calls.reset(session.id, release)).toBe(reset)
    await releaseStarted.promise
    expect(nextBody).not.toHaveBeenCalled()
    expect(await calls.run(brandString<SessionId>('unrelated'), signal, () => undefined, async () => 'independent')).toBe('independent')
    released.resolve(undefined)
    await released.promise
    expect(nextBody).not.toHaveBeenCalled()
    cleanup.resolve(undefined)
    await reset
    expect(await next).toBe('fresh')
    expect(release).toHaveBeenCalledTimes(1)
  } finally { cleanup.resolve(undefined); released.resolve(undefined); await Promise.all([first, reset, next]) }
})

it('waits for call cleanup after release fails and refuses code until an explicit reset retry succeeds', async () => {
  const { session, calls, policy, signal } = await setup()
  const cleanup = Promise.withResolvers<undefined>()
  const first = calls.run(session.id, signal, policy, () => cleanup.promise)
  const releaseFailed = Promise.withResolvers<undefined>()
  const reset = calls.reset(session.id, async () => { releaseFailed.resolve(undefined); throw new Error('release failed') })
  const rejection = expect(reset).rejects.toThrow('release failed')
  const nextBody = vi.fn(async () => 'unexpected')
  const next = calls.run(session.id, signal, policy, nextBody)
  const nextRejection = expect(next).rejects.toThrow('release failed')
  try {
    await releaseFailed.promise
    expect(nextBody).not.toHaveBeenCalled()
    cleanup.resolve(undefined)
    await Promise.all([first, rejection, nextRejection])
    await expect(calls.run(session.id, signal, policy, nextBody)).rejects.toThrow(CodeRunFailedError)
    await expect(calls.run(session.id, signal, policy, nextBody)).rejects.toThrow('Ask the host to reset it before running more code')
    expect(nextBody).not.toHaveBeenCalled()
    await calls.reset(session.id, async () => {})
    expect(await calls.run(session.id, signal, policy, async () => 'fresh')).toBe('fresh')
  } finally { cleanup.resolve(undefined); await Promise.allSettled([first, reset, next]) }
})

it('waits for an idle reset during executor disposal and refuses further resets', async () => {
  const { ctx, session, calls } = await setup()
  const disposedSignal = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const started = Promise.withResolvers<undefined>()
  const reset = calls.reset(session.id, async () => { started.resolve(undefined); await release.promise })
  await started.promise
  const active = calls.run(brandString<SessionId>('disposal-observer'), new AbortController().signal, () => undefined, async (signal) => {
    signal.addEventListener('abort', () => { disposedSignal.resolve(undefined) }, { once: true })
    await disposedSignal.promise
  })
  const disposed = ctx.fiber.dispose()
  try {
    await disposedSignal.promise
    await expect(calls.reset(session.id, async () => {})).rejects.toThrow('PTC tool registry disposed')
  } finally { release.resolve(undefined); await reset; await active; await disposed }
})


it('waits for externally canceled calls to finish cleanup before admitting their successor', async () => {
  const { session, calls, policy, signal } = await setup()
  const controller = new AbortController()
  const cleanup: PromiseWithResolvers<void> = Promise.withResolvers()
  const first = calls.run(session.id, controller.signal, policy, () => cleanup.promise)
  controller.abort(new Error('caller canceled'))
  const next = vi.fn(async () => 'next')
  const second = calls.run(session.id, signal, policy, next)
  try {
    expect(next).not.toHaveBeenCalled()
    cleanup.resolve()
    await first
    expect(await second).toBe('next')
  } finally { cleanup.resolve(); await Promise.all([first, second]) }
})
