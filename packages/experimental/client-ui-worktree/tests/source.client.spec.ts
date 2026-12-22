/** The worktree state source of one Session: one Host stream while a surface reads it, reopened after a transport reset. */
import { describe, expect, it, vi } from 'vitest'
import { createWorktreeSource } from '../src/client/source.ts'
import type { WorktreeStream } from '../src/client/source.ts'
import type { WorktreeUiState } from '../src/types.ts'
import { feed, ready, requested, settle } from './fixtures.client.ts'

function source() {
  const streams: ReturnType<typeof feed>[] = []
  const resets = new Set<() => void>()
  const created = createWorktreeSource({
    open: (signal): WorktreeStream => {
      const stream = feed(signal)
      streams.push(stream)
      return stream
    },
    subscribeReset: (listener) => {
      resets.add(listener)
      return () => { resets.delete(listener) }
    },
  })
  const reset = (): void => { for (const listener of [...resets]) listener() }
  return { source: created, worktree: created.hooks.worktree, streams, resets, reset }
}

describe('createWorktreeSource', () => {
  it('opens one stream for all subscribers, closes it with the last one, and keeps the state for the next', async () => {
    const { worktree, streams, resets } = source()
    expect(streams).toHaveLength(0)
    expect(worktree.getSnapshot()).toEqual({ state: null })
    const seen: unknown[] = []
    const first = worktree.subscribe(() => { seen.push(worktree.getSnapshot()) })
    const second = worktree.subscribe(() => {})
    expect(streams).toHaveLength(1)
    expect(resets.size).toBe(1)

    streams[0]?.push(ready())
    await vi.waitFor(() => { expect(seen).toEqual([{ state: ready() }]) })
    first()
    expect(streams[0]?.disposed).not.toHaveBeenCalled()
    second()
    expect(streams[0]?.disposed).toHaveBeenCalledOnce()
    expect(streams[0]?.signal?.aborted).toBe(true)
    expect(resets.size).toBe(0)
    expect(worktree.getSnapshot()).toEqual({ state: ready() })

    const again = worktree.subscribe(() => {})
    expect(streams).toHaveLength(2)
    expect(worktree.getSnapshot()).toEqual({ state: ready() })
    again()
  })

  it('publishes every state of the running stream in order', async () => {
    const { worktree, streams } = source()
    const seen: (WorktreeUiState | null)[] = []
    const unsubscribe = worktree.subscribe(() => { seen.push(worktree.getSnapshot().state) })

    streams[0]?.push(ready())
    streams[0]?.push(requested())
    await vi.waitFor(() => { expect(seen).toEqual([ready(), requested()]) })
    unsubscribe()
  })

  it('ignores frames from a stream it closed', async () => {
    const { worktree, streams } = source()
    const reader = vi.fn()
    const unsubscribe = worktree.subscribe(reader)
    unsubscribe()
    streams[0]?.push(ready({ directory: '/late' }))
    await settle()

    expect(worktree.getSnapshot()).toEqual({ state: null })
    expect(reader).not.toHaveBeenCalled()
  })

  it.each([
    ['ends', (stream: ReturnType<typeof feed>) => { stream.close() }],
    ['fails', (stream: ReturnType<typeof feed>) => { stream.fail(new Error('lost')) }],
  ])('clears the state when the stream %s, so the surfaces show nothing until a reset opens one again', async (_label, end) => {
    const { worktree, streams, reset } = source()
    const unsubscribe = worktree.subscribe(() => {})
    streams[0]?.push(ready())
    await vi.waitFor(() => { expect(worktree.getSnapshot().state).toEqual(ready()) })

    end(streams[0]!)
    await vi.waitFor(() => { expect(worktree.getSnapshot()).toEqual({ state: null }) })
    expect(streams).toHaveLength(1)
    expect(streams[0]?.disposed).not.toHaveBeenCalled()

    reset()
    expect(streams).toHaveLength(2)
    expect(streams[0]?.disposed).not.toHaveBeenCalled()
    streams[1]?.push(requested())
    await vi.waitFor(() => { expect(worktree.getSnapshot()).toEqual({ state: requested() }) })
    unsubscribe()
    expect(streams[1]?.disposed).toHaveBeenCalledOnce()
  })

  it('lets the next subscriber reopen a stream that ended after the last one left', async () => {
    const { worktree, streams, resets } = source()
    const unsubscribe = worktree.subscribe(() => {})
    streams[0]?.close()
    await settle()

    unsubscribe()
    expect(resets.size).toBe(0)
    expect(streams[0]?.disposed).not.toHaveBeenCalled()
    const again = worktree.subscribe(() => {})
    expect(streams).toHaveLength(2)
    again()
  })

  it('replaces the stream after a transport reset and ignores the replaced one', async () => {
    const { worktree, streams, reset } = source()
    const unsubscribe = worktree.subscribe(() => {})

    reset()

    expect(streams).toHaveLength(2)
    expect(streams[0]?.disposed).toHaveBeenCalledOnce()
    expect(streams[0]?.signal?.aborted).toBe(true)
    streams[0]?.push(ready({ directory: '/stale' }))
    await settle()
    expect(worktree.getSnapshot()).toEqual({ state: null })
    streams[1]?.push(ready())
    await vi.waitFor(() => { expect(worktree.getSnapshot()).toEqual({ state: ready() }) })
    unsubscribe()
  })

  it('closes the stream and drops every subscriber on close', async () => {
    const { source: created, worktree, streams, resets } = source()
    const first = vi.fn()
    const second = vi.fn()
    const unsubscribe = worktree.subscribe(first)
    worktree.subscribe(second)

    created.close()

    expect(streams[0]?.disposed).toHaveBeenCalledOnce()
    expect(streams[0]?.signal?.aborted).toBe(true)
    expect(resets.size).toBe(0)
    unsubscribe()
    created.close()
    streams[0]?.push(ready())
    await settle()
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()
    expect(streams).toHaveLength(1)
    expect(streams[0]?.disposed).toHaveBeenCalledOnce()
    expect(worktree.getSnapshot()).toEqual({ state: null })
  })

  it('closes a source nobody subscribed to', () => {
    const { source: created, worktree, streams } = source()
    created.close()
    expect(streams).toHaveLength(0)
    expect(worktree.getSnapshot()).toEqual({ state: null })
  })

  it('lets a reader leave while a state is being announced', async () => {
    const { worktree, streams } = source()
    const later = vi.fn()
    const leave = worktree.subscribe(() => { leave() })
    worktree.subscribe(later)
    streams[0]?.push(ready())
    await vi.waitFor(() => { expect(later).toHaveBeenCalledOnce() })
  })
})
