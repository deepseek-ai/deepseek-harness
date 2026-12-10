/** Resource address validation and the independent child-reference lifetime. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { ISessions, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { apply as applyResources } from '@deepseek-ai/dsh-client-resources/client'
import { parseSidechatAddress, sidechatAddress, sidechatResourceProvider } from '../src/client/resource.ts'

/** Conversation bindings whose fold is irrelevant to the case. */
const conversations = () => ({ binding: () => ({ setInheritedHistoryFolded: () => {} }) }) as never

describe('sidechat resources', () => {
  it.each([
    new Error('sessions.retain: unknown session child'),
    new RemoteError('session/not-found', 'Session no longer exists', { sessionId: 'child' as SessionId }),
    'Session Controller is disposed',
  ])('reports acquisition failure through the resource consumer: %s', async (error) => {
    const ctx = new Context()
    ctx.provide('slots', { provideRoot: () => {} } as never)
    applyResources(ctx)
    const unregister = ctx.resources.register(sidechatResourceProvider({ retain: () => { throw error } }, conversations()))
    const source = ctx.resources.source(sidechatAddress('child' as SessionId))
    const unsubscribe = source.subscribe(() => {})
    try {
      await vi.waitFor(() => { expect(source.getSnapshot().status).toBe('failed') })
      expect(source.getSnapshot()).toMatchObject({
        value: undefined,
        failure: {
          code: remoteErrorOf(error)?.code ?? 'gateway/internal',
          message: error instanceof Error ? error.message : error,
        },
      })
    } finally {
      unsubscribe()
      unregister()
    }
  })

  it('round trips escaped Session identities and rejects malformed input', () => {
    const id = 'session/a b' as SessionId
    expect(parseSidechatAddress(sidechatAddress(id))).toBe(id)
    for (const value of ['sidebar://sidechat', 'dsh-resource://sidechat/session/',
      'dsh-resource://sidechat/session/a/b', 'dsh-resource://sidechat/session/%ZZ',
      'dsh-resource://sidechat/session/a?b']) expect(parseSidechatAddress(value)).toBeUndefined()
  })

  it('releases its independent reference when the tab resource closes', async () => {
    const abort = new AbortController()
    const release = vi.fn()
    const reference = { binding: { sessionId: 'child' }, release: () => { release() } } as SessionReference
    const retain = vi.fn<ISessions['retain']>().mockReturnValue(reference)
    const setInheritedHistoryFolded = vi.fn()
    const binding = vi.fn(() => ({ setInheritedHistoryFolded }))
    const provider = sidechatResourceProvider({ retain }, { binding } as never)
    const stream = provider.open(sidechatAddress('child' as SessionId), { signal: abort.signal })[Symbol.asyncIterator]()
    try {
      expect(await stream.next()).toMatchObject({ value: { ok: true, value: reference } })
      expect(retain).toHaveBeenCalledWith('child', { source: 'sidechat', facets: { conversation: true }, signal: abort.signal })
      // The child's inherited history stays folded for the retention; the shared binding unfolds on release.
      expect(binding).toHaveBeenCalledExactlyOnceWith(reference.binding)
      expect(setInheritedHistoryFolded).toHaveBeenCalledExactlyOnceWith(true)
      const waiting = stream.next()
      abort.abort()
      expect(await waiting).toMatchObject({ done: true })
      expect(setInheritedHistoryFolded).toHaveBeenLastCalledWith(false)
      expect(release).toHaveBeenCalledTimes(1)
    } finally {
      abort.abort()
      await stream.return?.()
    }
  })

  it('keeps the fold of a resource reopened in the same flow as the previous one was released', async () => {
    const release = vi.fn()
    const reference = { binding: { sessionId: 'child' }, release: () => { release() } } as SessionReference
    const retain = vi.fn<ISessions['retain']>().mockReturnValue(reference)
    const folds: boolean[] = []
    const binding = () => ({ setInheritedHistoryFolded: (folded: boolean) => { folds.push(folded) } })
    const provider = sidechatResourceProvider({ retain }, { binding } as never)
    const first = new AbortController()
    const old = provider.open(sidechatAddress('child' as SessionId), { signal: first.signal })[Symbol.asyncIterator]()
    expect(await old.next()).toMatchObject({ value: { ok: true } })
    const ended = old.next()
    // The registry aborts the old resource and starts the new one in one synchronous flow, as a remount does.
    first.abort()
    const fresh = provider.open(sidechatAddress('child' as SessionId), { signal: new AbortController().signal })[Symbol.asyncIterator]()
    const opened = fresh.next()
    expect(folds).toEqual([true, false, true])
    expect(await ended).toMatchObject({ done: true })
    expect(await opened).toMatchObject({ value: { ok: true } })
    // The old generator's cleanup released its reference without touching the shared fold again.
    expect(folds).toEqual([true, false, true])
    expect(release).toHaveBeenCalledTimes(1)
    await fresh.return?.()
  })

  it('does not retain an already cancelled resource and reports invalid addresses as failed frames', async () => {
    const retain = vi.fn<ISessions['retain']>()
    const provider = sidechatResourceProvider({ retain }, conversations())
    const signal = AbortSignal.abort()
    const cancelled = provider.open(sidechatAddress('child' as SessionId), { signal })[Symbol.asyncIterator]()
    expect(await cancelled.next()).toMatchObject({ done: true })
    expect(retain).not.toHaveBeenCalled()
    const invalid = provider.open('invalid', { signal: new AbortController().signal })[Symbol.asyncIterator]()
    expect(await invalid.next()).toMatchObject({ done: false, value: {
      ok: false, error: { code: 'gateway/bad-request', message: 'sidechat: invalid resource address "invalid"' },
    } })
    expect(await invalid.next()).toMatchObject({ done: true })
    expect(retain).not.toHaveBeenCalled()
  })

  it('releases when cancellation arrives while the initial frame is consumed', async () => {
    const abort = new AbortController()
    const release = vi.fn()
    const provider = sidechatResourceProvider({ retain: () => ({ release: () => { release() } } as SessionReference) }, conversations())
    const stream = provider.open(sidechatAddress('child' as SessionId), { signal: abort.signal })[Symbol.asyncIterator]()
    await stream.next()
    abort.abort()
    expect(await stream.next()).toMatchObject({ done: true })
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('skips retention for an already-archived child and closes its tab on a microtask unless aborted first', async () => {
    const retain = vi.fn<ISessions['retain']>()
    const onArchived = vi.fn()
    const provider = sidechatResourceProvider({ retain }, conversations(), {
      isArchived: id => id === ('archived' as SessionId),
      onArchived,
    })

    const active = new AbortController()
    const stream = provider.open(sidechatAddress('archived' as SessionId), { signal: active.signal })[Symbol.asyncIterator]()
    expect(await stream.next()).toMatchObject({ done: true })
    expect(retain).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(onArchived).toHaveBeenCalledExactlyOnceWith('archived')

    // Cancellation before the scheduled microtask runs suppresses the tab-close callback.
    onArchived.mockClear()
    const abortedBeforeFlush = new AbortController()
    const pending = provider.open(sidechatAddress('archived' as SessionId), { signal: abortedBeforeFlush.signal })[Symbol.asyncIterator]().next()
    abortedBeforeFlush.abort()
    expect(await pending).toMatchObject({ done: true })
    await Promise.resolve()
    expect(onArchived).not.toHaveBeenCalled()
  })
})
