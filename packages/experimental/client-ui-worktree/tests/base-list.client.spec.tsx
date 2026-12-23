// @vitest-environment jsdom
/** The base branch listing of the worktree menu: when it reads, which read it keeps, and the status shown instead of rows. */
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { BaseListStatus, useBaseList } from '../src/client/base-list.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const t = makeTranslate(en)
const FAILED: RemoteResult<string[]> = { ok: false, error: new RemoteError('gateway/bad-request', 'failed', {}) }

type Read = (query: string, signal: AbortSignal) => Promise<RemoteResult<string[]>>

/** A listing hook over a read the test answers by hand; each call records its query and signal. */
function listing(open = true) {
  vi.useFakeTimers()
  const calls: { readonly query: string; readonly signal: AbortSignal; readonly answer: (result: RemoteResult<string[]>) => void }[] = []
  const read = vi.fn<Read>((query, signal) => new Promise((answer) => { calls.push({ query, signal, answer }) }))
  const hook = renderHook(({ shown }: { shown: boolean }) => useBaseList(shown, read), { initialProps: { shown: open } })
  /** Let `ms` pass, then let the answered reads settle. */
  const pass = async (ms: number): Promise<void> => {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  }
  return { hook, read, calls, pass, list: () => hook.result.current }
}

describe('useBaseList', () => {
  it('reads nothing while the menu is closed, and every branch at once when it opens', async () => {
    const b = listing(false)
    await b.pass(1000)
    expect(b.read).not.toHaveBeenCalled()
    expect(b.list()).toMatchObject({ query: '', listing: null })

    b.hook.rerender({ shown: true })
    await b.pass(0)
    expect(b.calls.map(call => call.query)).toEqual([''])
    await act(async () => { b.calls[0]?.answer({ ok: true, value: ['main'] }) })
    expect(b.list().listing).toEqual({ ok: true, value: ['main'] })
  })

  it('reads a changed search text after a pause, once for the text typed last, and keeps the last listing meanwhile', async () => {
    const b = listing()
    await b.pass(0)
    await act(async () => { b.calls[0]?.answer({ ok: true, value: ['main', 'release'] }) })

    act(() => { b.list().setQuery('r') })
    await b.pass(100)
    act(() => { b.list().setQuery('re') })
    await b.pass(149)
    expect(b.read).toHaveBeenCalledOnce()
    expect(b.list()).toMatchObject({ query: 're', listing: { ok: true, value: ['main', 'release'] } })
    await b.pass(1)
    expect(b.calls.map(call => call.query)).toEqual(['', 're'])
    await act(async () => { b.calls[1]?.answer({ ok: true, value: ['release'] }) })
    expect(b.list().listing).toEqual({ ok: true, value: ['release'] })
  })

  it('cancels the read under way when the next one starts and drops its late answer', async () => {
    const b = listing()
    await b.pass(0)
    act(() => { b.list().setQuery('rel') })
    expect(b.calls[0]?.signal.aborted).toBe(true)
    await act(async () => { b.calls[0]?.answer({ ok: true, value: ['stale'] }) })
    expect(b.list().listing).toBeNull()
    await b.pass(150)
    await act(async () => { b.calls[1]?.answer(FAILED) })
    expect(b.list().listing).toBe(FAILED)
  })

  it('reads again at once on a retry, and cancels the read under way when the menu closes', async () => {
    const b = listing()
    await b.pass(0)
    await act(async () => { b.calls[0]?.answer(FAILED) })
    act(() => { b.list().retry() })
    await b.pass(0)
    expect(b.calls.map(call => call.query)).toEqual(['', ''])

    b.hook.rerender({ shown: false })
    expect(b.calls[1]?.signal.aborted).toBe(true)
    await act(async () => { b.calls[1]?.answer({ ok: true, value: ['main'] }) })
    expect(b.list().listing).toBe(FAILED)
  })

  it('clears the search text on reset, as when the menu closes', () => {
    const b = listing(false)
    act(() => { b.list().setQuery('rel') })
    expect(b.list().query).toBe('rel')
    act(() => { b.list().reset() })
    expect(b.list().query).toBe('')
  })
})

describe('BaseListStatus', () => {
  it('says that the branches are being read before the first listing', () => {
    const view = render(<BaseListStatus listing={null} retry={() => {}} className="status" t={t} />)
    const status = view.getByRole('status')
    expect(status.textContent).toBe(en['bases.loading'])
    expect(status.className).toBe('status')
    expect(status.querySelector('[data-state="ongoing"]')).not.toBeNull()
  })

  it('says that no branch matches a listing without rows', () => {
    const view = render(<BaseListStatus listing={{ ok: true, value: [] }} retry={() => {}} className={undefined} t={t} />)
    expect(view.container.textContent).toBe(en['bases.empty'])
    expect(view.queryByRole('status')).toBeNull()
    expect(view.queryByRole('button')).toBeNull()
  })

  it('reports a failed read with a retry', () => {
    const retry = vi.fn()
    const view = render(<BaseListStatus listing={FAILED} retry={retry} className="status" t={t} />)
    expect(view.getByRole('status').textContent).toBe(`${en['bases.failed']}${en['bases.retry']}`)
    fireEvent.click(view.getByRole('button', { name: en['bases.retry'] }))
    expect(retry).toHaveBeenCalledOnce()
  })
})
