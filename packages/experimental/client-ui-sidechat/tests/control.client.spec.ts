/** `/side` forks through the `sidechat` Remote, numbers the child's title, opens it beside the on-screen Session, and reports once. */
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SidechatControl } from '../src/client/control.ts'
import { sidechatAddress } from '../src/client/resource.ts'

const SOURCE = 'session-source' as SessionId
const MAIN = 'session-main' as SessionId
const CHILD = 'session-child' as SessionId
const TAKEN = 'session-taken' as SessionId
const SECOND = 'session-second' as SessionId

function ok<Value>(value: Value): RemoteResult<Value> { return { ok: true, value } }
function failed<Value>(error: RemoteFailure): RemoteResult<Value> { return { ok: false, error } }

function harness(mounted: SessionId | null = MAIN, origin?: 'subagent' | 'side', title?: string, listsChild = true) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const opened: { main: SessionId; address: string }[] = []
  const fork = vi.fn((_request: { sessionId: SessionId }) => Promise.resolve(ok({ sessionId: CHILD })))
  const rename = vi.fn((_request: { sessionId: SessionId; title: string }) => Promise.resolve(ok({ title: 'renamed', seq: 1 })))
  ctx.provide('remote', { sidechat: { fork }, session: { rename } })
  const rows = {
    [SOURCE]: { id: SOURCE, ...(origin === undefined ? {} : { origin }), ...(title === undefined ? {} : { title }) },
    [MAIN]: { id: MAIN, title: 'Release checklist (1)' },
    [TAKEN]: { id: TAKEN, title: '计划（4）' },
  }
  // The Host's announcement of the child, listed without a title yet, arrives before the fork response or on refresh.
  const withChild = { ids: [SOURCE, MAIN, TAKEN, CHILD], byId: { ...rows, [CHILD]: { id: CHILD } } }
  const list = createSnapshotStore(listsChild ? withChild : { ids: [SOURCE, MAIN, TAKEN], byId: rows })
  const refresh = vi.fn(() => { list.set(withChild); return Promise.resolve() })
  ctx.provide('sessions', { list, refresh })
  ctx.provide('sidebarRight', {
    mounted: createSnapshotStore<SessionId | undefined>(mounted ?? undefined),
    openResourceIn: (main: SessionId, address: string) => { opened.push({ main, address }) },
  })
  const error = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  return { control: new SidechatControl(ctx), fork, rename, refresh, opened, error, warn }
}

describe('SidechatControl.fork', () => {
  it('forks the source through the Remote, numbers the child after the source title, and opens the child in the mounted Session', async () => {
    const { control, fork, rename, opened } = harness(MAIN, undefined, 'Release checklist')
    control.fork(SOURCE)
    await vi.waitFor(() => { expect(opened).toHaveLength(1) })
    expect(fork).toHaveBeenCalledExactlyOnceWith({ sessionId: SOURCE })
    // `(1)` is taken by a listed Session, so the child receives the next number.
    expect(rename).toHaveBeenCalledExactlyOnceWith({ sessionId: CHILD, title: 'Release checklist (2)' })
    expect(opened).toEqual([{ main: MAIN, address: sidechatAddress(CHILD) }])
  })

  it.each([
    ['Plan', 'Plan (1)'],
    ['Plan (3)', 'Plan (4)'],
    ['计划（3）', '计划（5）'],
  ])('numbers the child after the source title %j as %j, skipping taken numbers', async (title, expected) => {
    const h = harness(MAIN, undefined, title)
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.opened).toHaveLength(1) })
    expect(h.rename).toHaveBeenCalledExactlyOnceWith({ sessionId: CHILD, title: expected })
  })

  it('reads the list from the Host before opening a child the Host has not announced yet', async () => {
    const h = harness(MAIN, undefined, undefined, false)
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.opened).toEqual([{ main: MAIN, address: sidechatAddress(CHILD) }]) })
    expect(h.refresh).toHaveBeenCalledOnce()
    // A child already listed opens without a read.
    const listed = harness()
    listed.control.fork(SOURCE)
    await vi.waitFor(() => { expect(listed.opened).toHaveLength(1) })
    expect(listed.refresh).not.toHaveBeenCalled()
  })

  it('reads again when the first read joined a list request older than the fork, and opens after two reads regardless', async () => {
    const h = harness(MAIN, undefined, 'Release checklist', false)
    // The first read returns the stale list; the second, sent after the fork, lists the child.
    h.refresh.mockImplementationOnce(() => Promise.resolve())
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.opened).toEqual([{ main: MAIN, address: sidechatAddress(CHILD) }]) })
    expect(h.refresh).toHaveBeenCalledTimes(2)
    // A second side conversation created before the Host's title frame arrives skips the number this control assigned.
    h.fork.mockResolvedValueOnce(ok({ sessionId: SECOND }))
    h.refresh.mockImplementation(() => Promise.resolve())
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.opened).toHaveLength(2) })
    expect(h.rename.mock.calls.map(([request]) => request.title)).toEqual(['Release checklist (2)', 'Release checklist (3)'])
    expect(h.refresh).toHaveBeenCalledTimes(4)
    expect(h.opened[1]).toEqual({ main: MAIN, address: sidechatAddress(SECOND) })
  })

  it('skips the rename for an untitled source, forks on every call, and never without a mounted Session', async () => {
    const h = harness()
    h.control.fork(SOURCE)
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.opened).toHaveLength(2) })
    expect(h.fork).toHaveBeenCalledTimes(2)
    expect(h.rename).not.toHaveBeenCalled()
    const none = harness(null)
    none.control.fork(SOURCE)
    expect(none.fork).not.toHaveBeenCalled()
    expect(none.warn).toHaveBeenCalledWith('Side conversation not created: no conversation is on screen')
  })

  it.each([['subagent', 'subagentSource'], ['side', 'sideSource']] as const)('declines a %s source with a notice', (origin, key) => {
    const { control, fork } = harness(MAIN, origin)
    control.fork(SOURCE)
    expect(fork).not.toHaveBeenCalled()
    expect(control.notice.getSnapshot()).toEqual({ serial: 1, key })
  })

  it('reports a source without a started Turn as having no started turn, without logging', async () => {
    const h = harness()
    h.fork.mockResolvedValueOnce(failed(new RemoteError('session/fork-unavailable', 'no started turn', { sessionId: SOURCE })))
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.control.notice.getSnapshot()).toEqual({ serial: 1, key: 'noTurn' }) })
    expect(h.error).not.toHaveBeenCalled()
    expect(h.opened).toEqual([])
  })

  it('reports a failed creation as a dismissable notice and logs it', async () => {
    const h = harness()
    h.fork.mockResolvedValueOnce(failed(new RemoteError('gateway/internal', 'Connection lost', {})))
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.control.notice.getSnapshot()).toEqual({ serial: 1, key: 'createFailed' }) })
    expect(h.error).toHaveBeenCalledWith('Side conversation creation failed', expect.any(RemoteError))
    expect(h.opened).toEqual([])
    h.control.dismiss()
    expect(h.control.notice.getSnapshot()).toBeNull()
    h.fork.mockResolvedValueOnce(failed(new RemoteError('session/not-found', 'gone', { sessionId: SOURCE })))
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.control.notice.getSnapshot()).toEqual({ serial: 2, key: 'createFailed' }) })
  })

  it('opens a created child whose Workspace attachment or title rename failed, without a notice', async () => {
    const h = harness(MAIN, undefined, 'Release checklist')
    h.fork.mockResolvedValueOnce(failed(new RemoteError('session/workspace-attach-failed', 'full', { sessionId: CHILD, workspaceId: 'ws' })))
    h.rename.mockResolvedValueOnce(failed(new RemoteError('session/title-invalid', 'empty', { sessionId: CHILD })))
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.opened).toEqual([{ main: MAIN, address: sidechatAddress(CHILD) }]) })
    expect(h.control.notice.getSnapshot()).toBeNull()
    expect(h.error).toHaveBeenCalledTimes(2)
    expect(h.error).toHaveBeenCalledWith('Side conversation setup failed after creation', expect.any(RemoteError))
  })

  it('neither opens nor reports after disposal', async () => {
    const h = harness()
    const slow = Promise.withResolvers<RemoteResult<{ sessionId: SessionId }>>()
    h.fork.mockReturnValueOnce(slow.promise)
    h.control.fork(SOURCE)
    h.control.dispose()
    slow.resolve(ok({ sessionId: CHILD }))
    await slow.promise
    await Promise.resolve()
    expect(h.opened).toEqual([])
    const failing = harness()
    failing.fork.mockImplementationOnce(() => { failing.control.dispose(); return Promise.resolve(failed(new RemoteError('gateway/internal', 'late', {}))) })
    failing.control.fork(SOURCE)
    await vi.waitFor(() => { expect(failing.error).toHaveBeenCalled() })
    expect(failing.control.notice.getSnapshot()).toBeNull()
  })
})
