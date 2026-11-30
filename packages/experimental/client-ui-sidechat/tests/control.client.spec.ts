/** `/side` forks through the `sidechat` Remote, numbers the child's title, opens it beside the on-screen Session, and reports once. */
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { increasedForkTitle, SidechatControl } from '../src/client/control.ts'
import { sidechatAddress } from '../src/client/resource.ts'

const SOURCE = 'session-source' as SessionId
const MAIN = 'session-main' as SessionId
const CHILD = 'session-child' as SessionId

function ok<Value>(value: Value): RemoteResult<Value> { return { ok: true, value } }
function failed<Value>(error: RemoteFailure): RemoteResult<Value> { return { ok: false, error } }

function harness(mounted: SessionId | null = MAIN, origin?: 'subagent' | 'side', title?: string) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const opened: { main: SessionId; address: string }[] = []
  const fork = vi.fn((_request: { sessionId: SessionId }) => Promise.resolve(ok({ sessionId: CHILD })))
  const rename = vi.fn((_request: { sessionId: SessionId; title: string }) => Promise.resolve(ok({ title: 'renamed', seq: 1 })))
  ctx.provide('remote', { sidechat: { fork }, session: { rename } })
  ctx.provide('sessions', {
    list: createSnapshotStore({
      ids: [SOURCE, MAIN, CHILD],
      byId: {
        [SOURCE]: { id: SOURCE, ...(origin === undefined ? {} : { origin }), ...(title === undefined ? {} : { title }) },
        [MAIN]: { id: MAIN, title: 'Release checklist (1)' },
        // Listed without a title yet, as a fresh child is.
        [CHILD]: { id: CHILD },
      },
    }),
  })
  ctx.provide('sidebarRight', {
    mounted: createSnapshotStore<SessionId | undefined>(mounted ?? undefined),
    openResourceIn: (main: SessionId, address: string) => { opened.push({ main, address }) },
  })
  const error = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  return { control: new SidechatControl(ctx), fork, rename, opened, error, warn }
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

describe('increasedForkTitle', () => {
  it('numbers an unnumbered title, increments half-width and full-width numbers, and skips taken ones', () => {
    expect(increasedForkTitle('Plan', new Set())).toBe('Plan (1)')
    expect(increasedForkTitle('Plan (3)', new Set())).toBe('Plan (4)')
    expect(increasedForkTitle('计划（3）', new Set(['计划（4）']))).toBe('计划（5）')
  })
})
