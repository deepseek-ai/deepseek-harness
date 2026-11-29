// @vitest-environment jsdom
/**
 * The plugin's side conversation groups: filled from the first ready list,
 * kept by `/side` creations and Host Session events, published per source
 * with identity that changes only with the group's members.
 */
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SideGroups } from '../src/client/side-groups.ts'

const MAIN = 'main' as SessionId
const OTHER = 'other' as SessionId
const A = 'side-a' as SessionId
const B = 'side-b' as SessionId

interface Row { id: SessionId; origin?: 'side' | 'subagent'; parentId?: SessionId }
type Listener = (...args: never[]) => void

function harness(rows: Row[], phase: 'pending' | 'ready' = 'ready') {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const list = createSnapshotStore({ ids: rows.map(row => row.id), byId: Object.fromEntries(rows.map(row => [row.id, row])), phase })
  const events = new Map<string, Listener>()
  const refreshed = Promise.withResolvers<undefined>()
  const refresh = vi.fn(() => refreshed.promise)
  ctx.provide('sessions', { list, refresh } as never)
  ctx.provide('remote', { $on: (name: string, listener: Listener) => { events.set(name, listener); return () => {} } } as never)
  const groups = new SideGroups(ctx)
  const added = (summary: { sessionId: SessionId; origin?: 'side' | 'subagent'; parentSessionId?: SessionId }): void => {
    (events.get('api-session/added') as (summary: unknown) => void)(summary)
  }
  const removed = (id: SessionId): void => { (events.get('api-session/removed') as (id: SessionId) => void)(id) }
  return { ctx, list, groups, added, removed, refresh, refreshed }
}

describe('SideGroups', () => {
  it('fills each source its side conversations from the ready list and keeps a group\'s identity until its members change', () => {
    const { groups, added, removed } = harness([
      { id: MAIN }, { id: A, origin: 'side', parentId: MAIN }, { id: 'fork' as SessionId, parentId: MAIN },
      { id: 'agent' as SessionId, origin: 'subagent', parentId: MAIN }, { id: 'unrecorded' as SessionId, origin: 'side' },
      { id: 'other-side' as SessionId, origin: 'side', parentId: OTHER },
    ])
    const main = groups.of(MAIN)
    expect(groups.of(MAIN)).toBe(main)
    const first = main.getSnapshot()
    expect(first).toEqual([A])
    expect(groups.of(OTHER).getSnapshot()).toEqual(['other-side'])
    expect(groups.of('none' as SessionId).getSnapshot()).toBe(groups.of('nobody' as SessionId).getSnapshot())

    const seen: unknown[] = []
    const stop = main.subscribe(() => { seen.push(main.getSnapshot()) })
    // A Host announcement of another group's side conversation, a repeated member, and rows that are not side
    // conversations leave this group alone.
    added({ sessionId: 'other-b' as SessionId, origin: 'side', parentSessionId: OTHER })
    added({ sessionId: A, origin: 'side', parentSessionId: MAIN })
    added({ sessionId: 'plain' as SessionId, parentSessionId: MAIN })
    added({ sessionId: 'agent-2' as SessionId, origin: 'subagent', parentSessionId: MAIN })
    removed('plain' as SessionId)
    expect(main.getSnapshot()).toBe(first)

    added({ sessionId: B, origin: 'side', parentSessionId: MAIN })
    expect(main.getSnapshot()).toEqual([A, B])
    // Members replaced one for one still change the group.
    removed(A)
    added({ sessionId: 'side-c' as SessionId, origin: 'side', parentSessionId: MAIN })
    expect(main.getSnapshot()).toEqual([B, 'side-c'])
    removed(B)
    removed('side-c' as SessionId)
    expect(main.getSnapshot()).toBe(groups.of('none' as SessionId).getSnapshot())
    // One notification per membership change anywhere.
    expect(seen).toHaveLength(6)
    stop()

    // A member that joins and leaves before the group is read leaves the published array as it was.
    added({ sessionId: A, origin: 'side', parentSessionId: MAIN })
    const again = main.getSnapshot()
    expect(again).toEqual([A])
    added({ sessionId: B, origin: 'side', parentSessionId: MAIN })
    removed(B)
    expect(main.getSnapshot()).toBe(again)
  })

  it('waits for the first ready list, then stops reading it, and lets a /side creation join at once', () => {
    const { list, groups, added, refresh } = harness([{ id: MAIN }], 'pending')
    const main = groups.of(MAIN)
    expect(main.getSnapshot()).toEqual([])
    const subscribe = vi.spyOn(list, 'subscribe')

    // A list change before the first ready list is not read.
    list.set({ ids: [MAIN, A], byId: { [MAIN]: { id: MAIN }, [A]: { id: A, origin: 'side', parentId: MAIN } }, phase: 'pending' })
    expect(main.getSnapshot()).toEqual([])
    list.set({ ids: [MAIN, A], byId: { [MAIN]: { id: MAIN }, [A]: { id: A, origin: 'side', parentId: MAIN } }, phase: 'ready' })
    expect(main.getSnapshot()).toEqual([A])
    // The list is read once: a later list change does not reload the groups.
    list.set({ ids: [MAIN], byId: { [MAIN]: { id: MAIN } }, phase: 'ready' })
    expect(main.getSnapshot()).toEqual([A])
    expect(subscribe).not.toHaveBeenCalled()

    groups.add(B, MAIN)
    expect(main.getSnapshot()).toEqual([A, B])
    // The Host's announcement of the same child is already recorded.
    added({ sessionId: B, origin: 'side', parentSessionId: MAIN })
    expect(main.getSnapshot()).toEqual([A, B])
    expect(refresh).not.toHaveBeenCalled()
  })

  it('fills the groups again from the lists a new connection publishes, including one after the refresh settles', async () => {
    const { ctx, list, groups, removed, refresh, refreshed } = harness([{ id: MAIN }, { id: A, origin: 'side', parentId: MAIN }])
    const main = groups.of(MAIN)
    expect(main.getSnapshot()).toEqual([A])
    // The Host's shutdown removed the member; the reconnect list carries it and a side conversation created meanwhile.
    removed(A)
    expect(main.getSnapshot()).toEqual([])

    ctx.emit('connection/reset')
    expect(refresh).toHaveBeenCalledOnce()
    list.set({ ids: [MAIN, A], byId: { [MAIN]: { id: MAIN }, [A]: { id: A, origin: 'side', parentId: MAIN } }, phase: 'ready' })
    expect(main.getSnapshot()).toEqual([A])
    refreshed.resolve(undefined)
    await refreshed.promise
    await Promise.resolve()
    list.set({ ids: [MAIN, A, B], byId: { [MAIN]: { id: MAIN }, [A]: { id: A, origin: 'side', parentId: MAIN }, [B]: { id: B, origin: 'side', parentId: MAIN } }, phase: 'ready' })
    // The list is no longer read once the refresh settled.
    expect(main.getSnapshot()).toEqual([A])

    // Unloading the plugin while a refresh is pending ends the reading, and the refresh settling later reads nothing.
    const pending = Promise.withResolvers<undefined>()
    refresh.mockReturnValueOnce(pending.promise)
    ctx.emit('connection/reset')
    await ctx.fiber.dispose()
    list.set({ ids: [MAIN, A, B], byId: { [MAIN]: { id: MAIN }, [A]: { id: A, origin: 'side', parentId: MAIN }, [B]: { id: B, origin: 'side', parentId: MAIN } }, phase: 'ready' })
    pending.resolve(undefined)
    await pending.promise
    await Promise.resolve()
    expect(main.getSnapshot()).toEqual([A])
  })

  it('ends a failed reconnect refresh with whatever the list published meanwhile', async () => {
    const { ctx, list, groups, refresh } = harness([{ id: MAIN }, { id: A, origin: 'side', parentId: MAIN }])
    const main = groups.of(MAIN)
    // A refresh that fails still ends the reading, with whatever the list published meanwhile.
    const again = Promise.withResolvers<undefined>()
    refresh.mockReturnValueOnce(again.promise)
    ctx.emit('connection/reset')
    list.set({ ids: [MAIN, A, B], byId: { [MAIN]: { id: MAIN }, [A]: { id: A, origin: 'side', parentId: MAIN }, [B]: { id: B, origin: 'side', parentId: MAIN } }, phase: 'ready' })
    expect(main.getSnapshot()).toEqual([A, B])
    again.reject(new Error('response lost'))
    await again.promise.catch(() => undefined)
    await Promise.resolve()
    list.set({ ids: [MAIN], byId: { [MAIN]: { id: MAIN } }, phase: 'ready' })
    expect(main.getSnapshot()).toEqual([A, B])
  })
})
