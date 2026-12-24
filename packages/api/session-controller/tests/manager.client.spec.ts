/**
 * SessionManager orchestration: lazy resident instances, list lifecycle, host
 * frame routing, and control baselines for uninstantiated sessions.
 */

import { describe, expect, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { ok, type RemoteMock } from '@deepseek-ai/dsh-remote-mock'
import {
  createClientTest, type ClientTestFixtures, webApp,
} from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type {} from '@deepseek-ai/dsh-session-title/client'
import { SessionManager } from '../src/client/sessions/manager.ts'
import { ClientSessions } from '../src/client/sessions/service.ts'
import type { SessionRemotes } from '../src/client/sessions/remotes.ts'
import type { SessionProjectionHints } from '../src/types.ts'
import { entries, plainTurn } from './event-script.client.ts'
import { FOLLOW, err, followScript, sessionWorld } from './remote/session.client.ts'

const S1 = 'fk-m1' as SessionId
const S2 = 'fk-m2' as SessionId
/** Gateway Client cone used by the subagent-catalog and connected-generation cases. */
const API_ROSTER = webApp.closure(['@deepseek-ai/dsh-api-gateway'])
const it = createClientTest({ roster: API_ROSTER })

type SummaryOver = Partial<{
  updatedAt: number
  running: boolean
  agentAvailable: boolean
  blank: boolean
  cwd: string
  parentSessionId: SessionId
  origin: 'subagent'
}>

function summary(sessionId: SessionId, over: SummaryOver = {}) {
  return { agentAvailable: true, sessionId, updatedAt: 100, running: false, blank: false, ...over }
}


/** The Host's release notification for a stored Session: its row re-listed cold. */
function released(manager: SessionManager, sessionId: SessionId): void {
  const row = manager.getListSnapshot().items.find(item => item.sessionId === sessionId)
  if (row === undefined) throw new Error(`no listed row for ${sessionId}`)
  manager.handleSessionAdded(summary(sessionId, {
    running: false, agentAvailable: false, updatedAt: row.updatedAt, blank: row.blank,
    ...(row.origin === 'subagent' ? { origin: row.origin } : {}),
    ...(row.parentSessionId === undefined ? {} : { parentSessionId: row.parentSessionId }),
  }))
}

function makeManager(
  mock: RemoteMock,
  remote: ClientTestFixtures['remote'],
): SessionManager {
  mock.load(sessionWorld)
  // Cases using this helper never open a Session, so they do not need the broader Client Remote's $stream member.
  return new SessionManager(remote as unknown as SessionRemotes)
}

describe('SessionManager instances', () => {
  it.for(['event', 'list'] as const)(
    'forgets running when an unretained identity disappears through a %s',
    async (source, { mock, remote }) => {
      const manager = makeManager(mock, remote)
      onTestFinished(() => manager.dispose())
      remote.session.list.mockResolvedValueOnce(ok({ items: [summary(S1, { blank: true })] }))
      await manager.refreshList()
      manager.handleSessionStatus(S1, true)
      manager.handleSessionStatus(S1, false)
      expect(manager.getListSnapshot().items[0]?.blank).toBe(false)

      if (source === 'event') manager.handleSessionDeleted(S1)
      else {
        remote.session.list.mockResolvedValueOnce(ok({ items: [] }))
        await manager.refreshList()
      }
      expect(manager.getListSnapshot().items).toEqual([])
      manager.handleSessionAdded(summary(S1, { blank: true }))

      expect(manager.getListSnapshot().items[0]?.blank).toBe(true)
    },
  )

  it('retains acceptance while an unlisted Session remains resident, then forgets it on drop', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S1, { blank: true }))
    const session = manager.get(S1)
    await session.prompt([{ type: 'text', text: 'first' }], 'queue')
    remote.session.list.mockResolvedValue(ok({ items: [] }))

    await manager.refreshList()
    expect(manager.getListSnapshot().items).toEqual([])
    expect(session.getSnapshot().blank).toBe(false)
    manager.handleSessionAdded(summary(S1, { blank: true }))
    expect(manager.getListSnapshot().items[0]?.blank).toBe(false)

    await manager.refreshList()
    await manager.drop(S1, session)
    manager.handleSessionAdded(summary(S1, { blank: true }))
    expect(manager.getListSnapshot().items[0]?.blank).toBe(true)
  })

  it('retains running for an unlisted child with only a retained address', async ({ mock, remote }) => {
    const address: SubagentAddress = { parentSessionId: S1, childSessionId: S2, mode: 'continuable' }
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.resolveTarget(address)
    manager.handleSessionAdded(summary(S2, { blank: true }))
    manager.handleSessionStatus(S2, true)
    manager.handleSessionStatus(S2, false)
    remote.session.list.mockResolvedValueOnce(ok({ items: [] }))

    await manager.refreshList()
    expect(manager.getListSnapshot().items).toEqual([])
    manager.handleSessionAdded(summary(S2, { blank: true }))

    expect(manager.getListSnapshot().items[0]?.blank).toBe(false)
  })

  it('retains running for a row added during a pull whose baseline omits it', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S1, { blank: true }))
    manager.handleSessionStatus(S1, true)
    manager.handleSessionStatus(S1, false)
    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
    remote.session.list.mockReturnValueOnce(response.promise)
    const refreshing = manager.refreshList()
    manager.handleSessionAdded(summary(S1, { blank: true }))
    response.resolve(ok({ items: [] }))

    await refreshing

    expect(manager.getListSnapshot().items[0]?.blank).toBe(false)
  })

  it.for(['result', 'transport'] as const)(
    'retains running observed before listing when the pull fails through %s',
    async (source, { mock, remote }) => {
      const manager = makeManager(mock, remote)
      onTestFinished(() => manager.dispose())
      manager.handleSessionStatus(S1, true)
      manager.handleSessionStatus(S1, false)
      const error = new RemoteError('gateway/internal', 'list unavailable', {})
      if (source === 'result') remote.session.list.mockResolvedValueOnce(err(error))
      else remote.session.list.mockRejectedValueOnce(error)

      await manager.refreshList()
      expect(manager.getListSnapshot().state).toBe('error')
      manager.handleSessionAdded(summary(S1, { blank: true }))

      expect(manager.getListSnapshot().items[0]?.blank).toBe(false)
    },
  )

  it('accepts a later blank baseline without an acceptance or running observation', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S1, { blank: false }))
    const session = manager.get(S1)
    expect(session.getSnapshot().blank).toBe(false)
    remote.session.list.mockResolvedValueOnce(ok({ items: [summary(S1, { blank: true })] }))

    await manager.refreshList()

    expect(manager.getListSnapshot().items[0]?.blank).toBe(true)
    expect(session.getSnapshot().blank).toBe(true)
  })

  it('retains acceptance received before the first list response', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
    remote.session.list.mockReturnValueOnce(response.promise)
    const refreshing = manager.refreshList()
    const session = manager.get(S1)
    await session.prompt([{ type: 'text', text: 'first' }], 'queue')
    expect(manager.getListSnapshot().items).toEqual([])
    response.resolve(ok({ items: [summary(S1, { blank: true })] }))

    await refreshing

    expect(manager.getListSnapshot().items[0]?.blank).toBe(false)
    expect(session.getSnapshot().blank).toBe(false)
  })

  it('keeps a rejected first prompt blank across refresh and object replacement', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S1, { blank: true }))
    remote.session.prompt.mockResolvedValueOnce(err(new RemoteError('session/agent-busy', 'busy', { reason: 'x' })))
    const session = manager.get(S1)
    expect((await session.prompt([{ type: 'text', text: 'first' }], 'queue')).ok).toBe(false)
    remote.session.list.mockResolvedValueOnce(ok({ items: [summary(S1, { blank: true })] }))
    await manager.refreshList()
    await manager.drop(S1, session)

    expect(manager.getListSnapshot().items[0]?.blank).toBe(true)
    expect(manager.get(S1).getSnapshot().blank).toBe(true)
  })

  it('ignores running from a list response that predates removal, including after re-addition', async ({ mock, remote }) => {
    for (const readdBeforeResponse of [false, true]) {
      const manager = makeManager(mock, remote)
      onTestFinished(() => manager.dispose())
      manager.handleSessionAdded(summary(S1, { blank: true }))
      const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
      remote.session.list.mockReturnValueOnce(response.promise)
      const refreshing = manager.refreshList()
      manager.handleSessionDeleted(S1)
      if (readdBeforeResponse) manager.handleSessionAdded(summary(S1, { blank: true }))

      response.resolve(ok({ items: [summary(S1, { blank: true, running: true })] }))
      await refreshing
      if (!readdBeforeResponse) {
        expect(manager.getListSnapshot().items).toEqual([])
        manager.handleSessionAdded(summary(S1, { blank: true }))
      }

      expect(manager.getListSnapshot().items[0]).toMatchObject({ blank: true, running: false })
    }
  })

  it('keeps a durable subagent row on release and drops it on permanent deletion', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S1, { origin: 'subagent', parentSessionId: S2 }))

    released(manager, S1)
    expect(manager.getListSnapshot().items).toEqual([expect.objectContaining({ sessionId: S1, running: false })])

    manager.handleSessionDeleted(S1)
    expect(manager.getListSnapshot().items).toEqual([])
  })

  it('retains running observations after re-addition while an older list response is pending', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S1, { blank: true }))
    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
    remote.session.list.mockReturnValue(response.promise)
    const refreshing = manager.refreshList()
    manager.handleSessionDeleted(S1)
    manager.handleSessionAdded(summary(S1, { blank: true }))
    manager.handleSessionStatus(S1, true)
    manager.handleSessionStatus(S1, false)

    response.resolve(ok({ items: [summary(S1, { blank: true })] }))
    await refreshing

    expect(manager.getListSnapshot().items[0]).toMatchObject({ blank: false, running: false })
  })

  it('applies late acceptance to a re-added list row without materializing its Session', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S1, { blank: true }))
    const acceptance = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.prompt>>>()
    remote.session.prompt.mockReturnValue(acceptance.promise)
    const session = manager.get(S1)
    const sending = session.prompt([{ type: 'text', text: 'first' }], 'queue')
    manager.handleSessionDeleted(S1)
    await manager.drop(S1, session)
    manager.handleSessionAdded(summary(S1, { blank: true }))
    const getSession = vi.spyOn(manager, 'get')
    onTestFinished(() => { getSession.mockRestore() })
    acceptance.resolve(ok({ accepted: true }))
    await sending
    expect(manager.getListSnapshot().items[0]?.blank).toBe(false)
    expect(getSession).not.toHaveBeenCalled()
  })

  it('publishes a late acceptance to the replacement Session with the same id', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S1, { blank: true }))
    const acceptance = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.prompt>>>()
    remote.session.prompt.mockReturnValue(acceptance.promise)
    const session = manager.get(S1)
    const sending = session.prompt([{ type: 'text', text: 'first' }], 'queue')
    await manager.drop(S1, session)
    const replacement = manager.get(S1)
    expect(manager.getListSnapshot().items[0]?.blank).toBe(true)
    expect(replacement.getSnapshot().blank).toBe(true)
    acceptance.resolve(ok({ accepted: true }))
    await sending

    expect(manager.getListSnapshot().items[0]?.blank).toBe(false)
    expect(replacement.getSnapshot().blank).toBe(false)
    await manager.drop(S1, session)
    expect(manager.get(S1)).toBe(replacement)
  })

  it('keeps accepted presentation when its Session is rebuilt', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S1, { blank: true }))
    const session = manager.get(S1)
    await session.prompt([{ type: 'text', text: 'first' }], 'queue')
    await manager.drop(S1, session)

    expect(manager.getListSnapshot().items[0]?.blank).toBe(false)
    expect(manager.get(S1).getSnapshot().blank).toBe(false)
  })

  it('publishes acceptance from a nonblank sender after its list row is replaced', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S1, { blank: true }))
    const sender = manager.get(S1)
    await sender.prompt([{ type: 'text', text: 'first' }], 'queue')
    const acceptance = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.prompt>>>()
    remote.session.prompt.mockReturnValueOnce(acceptance.promise)
    const sending = sender.prompt([{ type: 'text', text: 'next' }], 'queue')
    manager.handleSessionDeleted(S1)
    await manager.drop(S1, sender)
    manager.handleSessionAdded(summary(S1, { blank: true }))
    const replacement = manager.get(S1)
    expect(manager.getListSnapshot().items[0]?.blank).toBe(true)
    expect(replacement.getSnapshot().blank).toBe(true)

    acceptance.resolve(ok({ accepted: true }))
    await sending

    expect(manager.getListSnapshot().items[0]?.blank).toBe(false)
    expect(replacement.getSnapshot().blank).toBe(false)
  })

  it('keeps observed running presentation across idle empty-history summaries', async ({ mock, remote }) => {
    for (const source of ['addition', 'refresh'] as const) {
      const manager = makeManager(mock, remote)
      onTestFinished(() => manager.dispose())
      manager.handleSessionAdded(summary(S1, { blank: true }))
      const session = manager.get(S1)
      manager.handleSessionStatus(S1, true)
      manager.handleSessionStatus(S1, false)
      expect(session.getSnapshot().blank).toBe(false)

      if (source === 'addition') manager.handleSessionAdded(summary(S1, { blank: true }))
      else {
        remote.session.list.mockResolvedValueOnce(ok({ items: [summary(S1, { blank: true })] }))
        await manager.refreshList()
      }

      expect(manager.getListSnapshot().items[0]?.blank).toBe(false)
      expect(session.getSnapshot().blank).toBe(false)
    }
  })

  it('does not restore a removed row or publish after disposal when acceptance arrives late', async ({ mock, remote }) => {
    for (const dispose of [false, true]) {
      const manager = makeManager(mock, remote)
      onTestFinished(() => manager.dispose())
      manager.handleSessionAdded(summary(S1, { blank: true }))
      const acceptance = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.prompt>>>()
      remote.session.prompt.mockReturnValue(acceptance.promise)
      const session = manager.get(S1)
      const sending = session.prompt([{ type: 'text', text: 'first' }], 'queue')
      manager.handleSessionDeleted(S1)
      if (dispose) await manager.dispose()
      else await manager.drop(S1, session)
      const notify = vi.fn()
      const unsubscribe = manager.subscribe(notify)
      onTestFinished(unsubscribe)
      acceptance.resolve(ok({ accepted: true }))
      await sending
      expect(manager.getListSnapshot().items).toEqual([])
      expect(notify).not.toHaveBeenCalled()
    }
  })

  it('keeps accepted presentation across a later list refresh without a turn', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    remote.session.list.mockResolvedValue(ok({ items: [summary(S1, { blank: true })] as never[] }))
    await manager.refreshList()
    await manager.get(S1).prompt([{ type: 'text', text: 'first' }], 'queue')
    expect(manager.getListSnapshot().items[0]?.blank).toBe(false)

    await manager.refreshList()
    expect(manager.getListSnapshot().items[0]?.blank).toBe(false)
  })

  it('lazily builds one resident instance per id and syncs the running bit from the list', async ({ mock, remote }) => {
    remote.session.list.mockResolvedValue(ok({ items: [summary(S1, { running: true })] as never[] }))
    const manager = makeManager(mock, remote)
    await manager.refreshList()
    const session = manager.get(S1)
    expect(manager.get(S1)).toBe(session) // resident: same instance forever
    expect(session.getSnapshot().running).toBe(true) // list preceded instantiation
  })

  it('initializes blankness from metadata published before the Session and list exist', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    const published = Promise.withResolvers<undefined>()
    const stopObserving = manager.subscribe(() => { published.resolve(undefined) })
    try {
      manager.handleControlFrame({ type: 'projection', sessionId: S1,
        changes: [{ key: 'sessionListMetadata', val: { blank: false, lastPromptAt: 1200 } }], seq: 8 })
      manager.handleControlFrame({ type: 'projection', sessionId: S2,
        changes: [{ key: 'sessionListMetadata', val: { blank: true, lastPromptAt: null } }], seq: 2 })
      // The initial notification must finish while neither Session is resident.
      await published.promise

      expect(manager.getListSnapshot().items).toEqual([])
      expect(manager.get(S1).getSnapshot()).toMatchObject({ blank: false, running: false })
      expect(manager.get(S2).getSnapshot()).toMatchObject({ blank: true, running: false })
      expect(manager.get('fk-unobserved' as SessionId).getSnapshot().blank).toBe(true)
    } finally {
      stopObserving()
      await manager.dispose()
    }
  })

})

describe('SessionManager query lifetime', () => {
  it.for(['list', 'projection'] as const)('forwards an unexpected %s failure and still completes teardown', async (target, { mock, remote }) => {
    const manager = makeManager(mock, remote)
    const failure = new Error('query implementation failed')
    if (target === 'list') remote.session.list.mockRejectedValueOnce(failure)
    else remote.session.projections.mockRejectedValueOnce(failure)
    try {
      await expect(target === 'list' ? manager.refreshList() : manager.refreshProjections(S1)).rejects.toBe(failure)
    } finally {
      await manager.dispose()
    }
  })

  it('keeps a rejected Remote list failure in the observable state', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    const failure = new RemoteError('gateway/internal', 'list unavailable', {})
    remote.session.list.mockRejectedValueOnce(failure)
    try {
      await manager.refreshList()
      expect(manager.getListSnapshot()).toMatchObject({ state: 'error', error: failure })
    } finally {
      await manager.dispose()
    }
  })

  it.for([false, true])('preserves a rejected Remote projection failure with prior values %s', async (warm, { mock, remote }) => {
    const manager = makeManager(mock, remote)
    const failure = new RemoteError('gateway/internal', 'projection unavailable', {})
    const entries = [{ id: S2, createdAt: 1, mode: 'one-shot' as const }]
    try {
      if (warm) {
        manager.handleControlFrame({ type: 'projection', sessionId: S1, changes: [{ key: 'subagentCatalog', val: entries }], seq: 0 })
      }
      remote.session.projections.mockRejectedValueOnce(failure)
      await manager.refreshProjections(S1)
      expect(manager.getListSnapshot().projectionsBySession[S1]).toMatchObject({
        state: 'error', error: failure, values: warm ? { subagentCatalog: entries } : {},
      })
    } finally {
      await manager.dispose()
    }
  })

})

describe('list lifecycle', () => {
  it('uses metadata received before the list without reblanking started rows', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    try {
      manager.handleControlFrame({ type: 'projection', sessionId: S1,
        changes: [{ key: 'sessionListMetadata', val: { blank: false, lastPromptAt: 1200 } }], seq: 8 })
      manager.handleControlFrame({ type: 'projection', sessionId: S2,
        changes: [{ key: 'sessionListMetadata', val: { blank: true, lastPromptAt: null } }], seq: 2 })
      remote.session.list.mockResolvedValue(ok({ items: [
        summary(S1, { blank: true }), summary(S2),
      ] as never[] }))
      await manager.refreshList()
      expect(manager.getListSnapshot().items.map(item => item.blank)).toEqual([false, false])
      expect(manager.get(S1).getSnapshot().blank).toBe(false)
      expect(manager.get(S2).getSnapshot().blank).toBe(false)
      manager.handleControlFrame({ type: 'projection', sessionId: S1,
        changes: [{ key: 'sessionListMetadata', val: { blank: true, lastPromptAt: null } }], seq: 7 })
      expect(manager.getListSnapshot().items[0]).toMatchObject({ blank: false, updatedAt: 1200 })
    } finally {
      await manager.dispose()
    }
  })

  it('fills missing durable links without overwriting established rows and projects first-send engagement', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    remote.session.list.mockResolvedValueOnce(ok({ items: [
      summary(S1, { blank: true }), summary(S2, { cwd: '/existing', blank: true }),
    ] }))
    try {
      await manager.refreshList()
      manager.handleSessionAdded(summary(S1, { cwd: '/filled', parentSessionId: S2, origin: 'subagent', blank: false }))
      manager.handleSessionAdded(summary(S2, { cwd: '/ignored', blank: true }))
      manager.handleSessionActivity(S1, 50)
      manager.handleSessionActivity(S2, 200)
      await manager.get(S2).prompt([{ type: 'text', text: 'first message' }], 'queue')
      expect(manager.getListSnapshot().items).toEqual(expect.arrayContaining([
        expect.objectContaining({ sessionId: S1, cwd: '/filled', parentSessionId: S2, origin: 'subagent', blank: false }),
        expect.objectContaining({ sessionId: S2, cwd: '/existing', updatedAt: 200, blank: false }),
      ]))
    } finally {
      await manager.dispose()
    }
  })

  it('keeps an opened conversation out of blank-session reuse after a stale list refresh', async ({ mock, remote }) => {
    const stale = {
      ...summary(S1, { blank: true, cwd: '/workspace' }),
      projections: { kind: 'cached' as const, asOfSeq: 2, values: {
        sessionListMetadata: { blank: true, lastPromptAt: null },
      } },
    }
    remote.session.list.mockResolvedValue(ok({ items: [stale] as never[] }))
    const manager = makeManager(mock, remote)
    try {
      await manager.refreshList()
      const session = manager.get(S1)
      expect(session.getSnapshot().blank).toBe(true)

      // History opening can be newer than the metadata-only list cache.
      session.projections.seed({ asOfSeq: SessionSeq(61), values: {
        sessionListMetadata: { blank: false, lastPromptAt: 1200 },
      } })
      await vi.waitFor(() => {
        expect(manager.getListSnapshot().items[0]).toMatchObject({ blank: false, updatedAt: 1200 })
        expect(session.getSnapshot().blank).toBe(false)
      })

      await manager.refreshList()
      expect(manager.getListSnapshot().items[0]).toMatchObject({ blank: false, updatedAt: 1200 })
      expect(session.getSnapshot().blank).toBe(false)
      manager.handleSessionAdded(stale)
      expect(session.getSnapshot().blank).toBe(false)
    } finally {
      await manager.dispose()
    }
  })

  it('projects a cold Session addition as cached until an empty-cut control baseline replaces it', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    try {
      manager.handleSessionAdded({
        ...summary(S1), projections: { kind: 'cached', asOfSeq: -1, values: { title: 'before history' } },
      })
      expect(manager.getListSnapshot().items[0]?.title).toBe('before history')
      // The control baseline is the connected Session's own value: it replaces
      // the list-surface title even at the same cursor.
      manager.handleControlFrame({
        type: 'baseline', value: { projections: { [S1]: { asOfSeq: -1, values: { title: 'cold baseline' } } } },
      })
      expect(manager.getListSnapshot().items[0]?.title).toBe('cold baseline')
    } finally {
      await manager.dispose()
    }
  })

  it('single-flights refreshList and preserves the Host baseline order', async ({ mock, remote }) => {
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
    remote.session.list.mockReturnValue(gate.promise)
    const manager = makeManager(mock, remote)
    const first = manager.refreshList()
    const second = manager.refreshList()
    expect(manager.getListSnapshot().state).toBe('loading')
    gate.resolve(ok({ items: [summary(S2, { updatedAt: 200 }), summary(S1)] as never[] }))
    await Promise.all([first, second])
    expect(remote.session.list).toHaveBeenCalledOnce()
    const snapshot = manager.getListSnapshot()
    expect(snapshot.state).toBe('idle')
    expect(snapshot.items.map(i => i.sessionId)).toEqual([S2, S1])
  })

  it('replays incremental frames over hydration and never batch-reorders established ids', async ({ mock, remote }) => {
    const first = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
    remote.session.list.mockReturnValue(first.promise)
    const manager = makeManager(mock, remote)
    const hydration = manager.refreshList()
    manager.handleSessionAdded(summary(S2, { blank: true }))
    first.resolve(ok({ items: [summary(S1)] as never[] }))
    await hydration
    expect(manager.getListSnapshot().items.map(item => item.sessionId)).toEqual([S2, S1])

    remote.session.list.mockResolvedValue(ok({
      items: [summary(S1, { updatedAt: 900 }), summary(S2, { updatedAt: 800 })] as never[],
    }))
    await manager.refreshList()
    expect(manager.getListSnapshot().items.map(item => item.sessionId)).toEqual([S2, S1])
  })

  it('advances list activity from the filtered Host notification', async ({ mock, remote }) => {
    remote.session.list.mockResolvedValue(ok({ items: [summary(S1)] as never[] }))
    const manager = makeManager(mock, remote)
    await manager.refreshList()

    manager.handleSessionActivity(S1, 500)
    expect(manager.getListSnapshot().items[0]?.updatedAt).toBe(500)
  })

  it('keeps the error in the list snapshot on failure', async ({ mock, remote }) => {
    remote.session.list.mockResolvedValue(err(new RemoteError('gateway/internal', 'boom', {})))
    const manager = makeManager(mock, remote)
    await manager.refreshList()
    expect(manager.getListSnapshot()).toMatchObject({ state: 'error', error: { code: 'gateway/internal' } })
    // A failed pull does not step the arrival phase: still pending.
    expect(manager.getListSnapshot().phase).toBe('pending')
  })

  it('phase steps pending → ready on the first successful pull and never returns', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    expect(manager.getListSnapshot().phase).toBe('pending')
    await manager.refreshList()
    expect(manager.getListSnapshot().phase).toBe('ready')
    // Sticky across later failures: the pull-activity axis reports the error,
    // the arrival phase holds.
    remote.session.list.mockResolvedValue(err(new RemoteError('gateway/internal', 'down', {})))
    await manager.refreshList()
    expect(manager.getListSnapshot()).toMatchObject({ state: 'error', phase: 'ready' })
    // And across an empty re-pull (empty-with-ready = truly no sessions).
    remote.session.list.mockResolvedValue(ok({ items: [] as never[] }))
    await manager.refreshList()
    expect(manager.getListSnapshot()).toMatchObject({ state: 'idle', phase: 'ready' })
    expect(manager.getListSnapshot().items).toEqual([])
  })

  it('merges create into the list immediately without waiting for a refresh', async ({ mock, remote }) => {
    remote.session.create.mockResolvedValue(ok({ sessionId: S2 }))
    const manager = makeManager(mock, remote)
    const result = await manager.create()
    expect(result).toMatchObject({ ok: true, value: { sessionId: S2 } })
    expect(manager.getListSnapshot().items.map(i => i.sessionId)).toEqual([S2])
  })

  it('retains title projections before list arrival, keeps last-wins by seq, and clears them on removal', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    const titleFrame = (title: string, seq: number) => {
      manager.handleControlFrame({ type: 'projection', sessionId: S1, changes: [{ key: 'title', val: title }], seq })
    }
    titleFrame('Newest', 4)
    titleFrame('Stale', 3)
    titleFrame('Equal', 4)
    remote.session.list.mockResolvedValue(ok({
      items: [summary(S1), summary(S2, { updatedAt: 200 })] as never[],
    }))
    await manager.refreshList()

    const titled = manager.getListSnapshot()
    expect(titled.items.map(item => item.sessionId)).toEqual([S1, S2])
    expect(titled.items[0]?.title).toBe('Newest')
    expect(titled.items[1]?.title).toBeUndefined()

    manager.handleSessionDeleted(S1)
    manager.handleSessionAdded(summary(S1, { blank: true }))
    expect(manager.getListSnapshot().items.find(item => item.sessionId === S1)?.title).toBeUndefined()
  })

  it('applies every key of one per-event frame with one list invalidation and per-key seq gating', async ({ mock, remote }) => {
    remote.session.list.mockResolvedValue(ok({ items: [summary(S1, { blank: true })] as never[] }))
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    await manager.refreshList()
    manager.handleControlFrame({ type: 'projection', sessionId: S1, changes: [{ key: 'title', val: 'Newest' }], seq: 4 })
    await new Promise(resolve => setTimeout(resolve, 0))
    // Bracket access reaches the private list notifier; projection-store notifiers stay out of the count.
    const markDirty = vi.spyOn(manager['notifier'], 'markDirty')

    manager.handleControlFrame({
      type: 'projection', sessionId: S1, seq: 3, changes: [
        { key: 'title', val: 'Stale' },
        { key: 'sessionListMetadata', val: { blank: false, lastPromptAt: 1200 } },
      ],
    })
    expect(markDirty).toHaveBeenCalledOnce()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(manager.getListSnapshot().items[0]).toMatchObject({ sessionId: S1, title: 'Newest', blank: false })
    expect(manager.projectionValues(S1)).toMatchObject({ sessionListMetadata: { blank: false, lastPromptAt: 1200 } })
  })

  it('fills cold titles from the list rows\' projections block as cached values', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    // A push frame landed before the list: S2's title is a sequenced value.
    manager.handleControlFrame({
      type: 'projection', sessionId: S2, changes: [{ key: 'title', val: 'Pushed' }], seq: 9,
    })
    remote.session.list.mockResolvedValue(ok({
      items: [
        { ...summary(S1), projections: { kind: 'cached', asOfSeq: 4, values: { title: 'Cold cached' } } },
        { ...summary(S2, { updatedAt: 200 }), projections: { kind: 'cached', asOfSeq: 50, values: { title: 'List stale' } } },
      ] as never[],
    }))
    await manager.refreshList()
    const items = manager.getListSnapshot().items
    // Cold row: title surfaces straight from the list block — no open, no history.
    expect(items.find(item => item.sessionId === S1)?.title).toBe('Cold cached')
    expect(manager.getListSnapshot().projectionsBySession[S1]?.state).toBe('idle')
    // A cached list block never displaces a sequenced value, whatever watermark its record holds.
    expect(items.find(item => item.sessionId === S2)?.title).toBe('Pushed')
  })

  it('discards the previous generation title before accepting its lower-seq replay', async ({ mock, remote }) => {
    remote.session.list.mockResolvedValue(ok({ items: [summary(S1)] as never[] }))
    const manager = makeManager(mock, remote)
    try {
      await manager.refreshList()
      manager.handleControlFrame({ type: 'projection', sessionId: S1, changes: [{ key: 'title', val: 'Unflushed' }], seq: 4 })

      manager.handleConnected()
      await manager.refreshList()
      expect(manager.getListSnapshot().items[0]?.title).toBeUndefined()
      manager.handleControlFrame({
        type: 'baseline',
        value: {
          projections: { [S1]: { asOfSeq: 2, values: { title: 'Durable' } } },
        },
      })
      expect(manager.getListSnapshot().items[0]?.title).toBe('Durable')
    } finally {
      await manager.dispose()
    }
  })
})

describe('search', () => {
  it('returns bounded Host results and forwards the caller signal', async ({ mock, remote }) => {
    remote.session.search.mockResolvedValue(ok({
      items: [{ sessionId: S1, snippet: 'matching excerpt' }],
      hasMore: true,
    }))
    const manager = makeManager(mock, remote)
    const signal = new AbortController().signal

    await expect(manager.search('exact phrase', signal)).resolves.toEqual({
      ok: true,
      value: {
        items: [{ sessionId: S1, snippet: 'matching excerpt' }],
        hasMore: true,
      },
    })
    expect(remote.session.search).toHaveBeenCalledExactlyOnceWith({ query: 'exact phrase' }, signal)
  })

  it('preserves business errors and propagates a non-Remote throw', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    remote.session.search.mockResolvedValue(err(new RemoteError('gateway/internal', 'index unavailable', {})))
    const signal = new AbortController().signal
    await expect(manager.search('first', signal)).resolves.toMatchObject({
      ok: false,
      error: { code: 'gateway/internal', message: 'index unavailable' },
    })

    remote.session.search.mockRejectedValue(new Error('wire down'))
    await expect(manager.search('second', signal)).rejects.toThrow('wire down')
  })
})

describe('Host Remote event routing', () => {
  it('adds/removes/flips sessions and keeps removed instances resident', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    manager.handleSessionAdded(summary(S1, { blank: true }))
    manager.handleSessionAdded(summary(S1, { blank: true })) // dup: ignored
    expect(manager.getListSnapshot().items).toHaveLength(1)

    const session = manager.get(S1)
    manager.handleSessionStatus(S1, true)
    expect(session.getSnapshot().running).toBe(true)
    expect(manager.getListSnapshot().items[0]?.running).toBe(true)

    manager.handleSessionError(S1, '炸了')
    expect(session.getSnapshot().lastAgentError).toBe('炸了')

    manager.handleSessionDeleted(S1)
    expect(manager.getListSnapshot().items).toHaveLength(0)
    expect(session.getSnapshot().removed).toBe(true)
    expect(manager.get(S1)).toBe(session) // resident-instance rule survives removal
  })

  it('clears removal when the Host lists the Session again', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S1))
    const session = manager.get(S1)

    manager.handleSessionDeleted(S1)
    manager.handleSessionAdded(summary(S1))
    expect(session.getSnapshot().removed).toBe(false)

    manager.handleSessionDeleted(S1)
    remote.session.list.mockResolvedValueOnce(ok({ items: [summary(S1)] }))
    await manager.refreshList()
    expect(session.getSnapshot().removed).toBe(false)

    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
    remote.session.list.mockReturnValueOnce(response.promise)
    const refresh = manager.refreshList()
    manager.handleSessionDeleted(S1)
    response.resolve(ok({ items: [summary(S1)] }))
    await refresh
    expect(session.getSnapshot().removed).toBe(true)
  })
})

describe('subagent catalogs', () => {
  it('retains external membership without creating a local browsing address', ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    const entries = [{ id: S2, createdAt: 1, mode: 'external' as const, label: 'external task' }]
    manager.handleControlFrame({ type: 'projection', sessionId: S1, changes: [{ key: 'subagentCatalog', val: entries }], seq: 0 })

    expect(manager.getListSnapshot().projectionsBySession[S1]?.values.subagentCatalog).toEqual(entries)
    expect(manager.subagentAddress(S2)).toBeUndefined()
    expect(manager.getListSnapshot().items).toEqual([])
  })

  it('prefers retained and catalog addresses to header-derived unknown modes', ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S2, { parentSessionId: S1, origin: 'subagent' }))
    manager.handleControlFrame({
      type: 'projection', sessionId: S1, seq: 0, changes: [
        { key: 'subagentCatalog', val: [{ id: S2, createdAt: 1, mode: 'continuable', label: 'worker' }] },
      ],
    })

    expect(manager.subagentAddress(S2)).toEqual({
      parentSessionId: S1, childSessionId: S2, mode: 'continuable',
    })
    const retained: SubagentAddress = { parentSessionId: S1, childSessionId: S2, mode: 'one-shot' }
    manager.resolveTarget(retained)
    expect(manager.subagentAddress(S2)).toBe(retained)
    expect(remote.session.list).not.toHaveBeenCalled()
    expect(remote.session.projections).not.toHaveBeenCalled()
  })

  it.for([
    ['ordinary session', {}],
    ['ordinary fork', { parentSessionId: S1 }],
    ['parentless subagent', { origin: 'subagent' }],
  ] as const)('does not derive a subagent address for an %s', ([, fields], { mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    manager.handleSessionAdded(summary(S2, fields))

    expect(manager.subagentAddress(S2)).toBeUndefined()
    expect(manager.subagentAddress(S1)).toBeUndefined()
    expect(manager.resolveTarget(S2)).toBe(S2)
    expect(manager.get(S2).getSnapshot().subagent).toBeNull()
    expect(remote.session.list).not.toHaveBeenCalled()
    expect(remote.session.projections).not.toHaveBeenCalled()
  })

  it('retains a header-discovered ancestor through subagent follow without discovery reads', async ({ mock, remote, start }) => {
    const grandchild = 'header-grandchild' as SessionId
    const descendantAddress: SubagentAddress = {
      parentSessionId: S2, childSessionId: grandchild, mode: 'continuable',
    }
    const ancestorAddress: SubagentAddress = { parentSessionId: S1, childSessionId: S2, mode: 'unknown' }
    mock.load(sessionWorld)
    remote.session.list.mockResolvedValueOnce(ok({ items: [
      summary(S1),
      summary(S2, { parentSessionId: S1, origin: 'subagent' }),
      summary(grandchild, { parentSessionId: S2, origin: 'subagent' }),
    ] }))
    const client = await start()
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const sessions = new ClientSessions(ctx, client.ctx.remote)
    await sessions.refresh()
    using descendant = sessions.retain(descendantAddress, { source: 'mainView' })
    await descendant.ready

    using ancestor = sessions.retain(S2, { source: 'mainView' })
    await ancestor.ready

    expect(mock.log.requests(FOLLOW)).toMatchObject([
      { address: { kind: 'subagent', ...descendantAddress } },
      { address: { kind: 'subagent', ...ancestorAddress } },
    ])
    expect(ancestor.binding.session.getSnapshot()).toMatchObject({
      openState: 'open', subagent: { address: ancestorAddress },
    })
    expect(remote.session.list).toHaveBeenCalledOnce()
    expect(remote.session.projections).not.toHaveBeenCalled()
    expect(mock.log.requests('session/events')).toEqual([])
  })

  it('keeps a catalog-discovered child address across identity resolution and status frames', async ({ mock, remote, start }) => {
    remote.session.list.mockImplementation(() => Promise.resolve(ok({ items: [
      summary(S1),
      summary(S2, { parentSessionId: S1, origin: 'subagent' }),
    ] as never[] })))
    remote.session.projections.mockImplementation(() => Promise.resolve(ok({ kind: 'sequenced', asOfSeq: 0, values: { subagentCatalog: [{ createdAt: 1,
      id: S2, mode: 'continuable', label: 'worker',
    }] } })))
    mock.load(sessionWorld)
    const client = await start()
    const manager = new SessionManager(client.ctx.remote)
    await manager.refreshList()
    await manager.refreshProjections(S1)
    manager.resolveTarget({ parentSessionId: S1, childSessionId: S2, mode: 'continuable' })

    expect(manager.subagentAddress(S2)).toEqual({
      parentSessionId: S1, childSessionId: S2, mode: 'continuable',
    })
    expect(manager.get(S2).getSnapshot().subagent).toEqual({
      address: {
        parentSessionId: S1, childSessionId: S2, mode: 'continuable',
      },
    })
    // Clicking the same child through an ordinary list-selection path must not
    // erase the catalog-derived address and fall back to session.* transport.
    manager.resolveTarget(S2)
    expect(manager.subagentAddress(S2)).toEqual({
      parentSessionId: S1, childSessionId: S2, mode: 'continuable',
    })
    expect(manager.get(S2).getSnapshot().subagent).toEqual({
      address: {
        parentSessionId: S1, childSessionId: S2, mode: 'continuable',
      },
    })
    await manager.get(S2).open()
    await manager.get(S2).prompt([{ type: 'text', text: 'continue' }], 'queue')
    expect(mock.log.requests(FOLLOW)).toEqual([
      {
        address: {
          kind: 'subagent',
          parentSessionId: S1,
          childSessionId: S2,
          mode: 'continuable',
        },
        activate: true, assistantStream: true,
        maxMessages: 500,
        turnWindow: { minMessages: 50, minTurns: 2 },
      },
    ])
    expect(mock.log.requests('session/events')).toEqual([])
    expect(remote.subagents.prompt.mock.calls.map(([request]) => request)).toEqual([
      {
        requestId: expect.any(String) as unknown as string,
        childSessionId: S2,
        delivery: 'queue',
        content: [{ type: 'text', text: 'continue' }],
        clientTimeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    ])
    expect(mock.log.requests('session/events')).toEqual([])
    expect(remote.session.prompt.mock.calls.map(([request]) => request)).toEqual([])
    const listCalls = remote.session.projections.mock.calls.map(([request]) => request).length
    manager.handleSessionStatus(S2, false)
    expect(manager.getListSnapshot().projectionsBySession[S1]?.values.subagentCatalog?.[0]).toMatchObject({
      id: S2,
    })
    expect(remote.session.projections.mock.calls.map(([request]) => request)).toHaveLength(listCalls)

    released(manager, S2)
    expect(manager.getListSnapshot().items.find(item => item.sessionId === S2)).toMatchObject({
      origin: 'subagent', parentSessionId: S1, running: false,
    })
    expect(manager.get(S2).getSnapshot()).toMatchObject({
      removed: false,
      subagent: {
        address: {
          parentSessionId: S1, childSessionId: S2, mode: 'continuable',
        },
      },
    })
  })

  it('resolves an unknown browsing mode from the child projection without changing parent membership', async ({ mock, start }) => {
    mock.load(sessionWorld)
    const client = await start()
    const manager = new SessionManager(client.ctx.remote)
    const entries = [{ id: S2, createdAt: 1, mode: 'unknown' as const }]
    manager.handleControlFrame({ type: 'projection', sessionId: S1, changes: [{ key: 'subagentCatalog', val: entries }], seq: 0 })
    const address = manager.subagentAddress(S2)!
    expect(address).toEqual({ parentSessionId: S1, childSessionId: S2, mode: 'unknown' })
    manager.resolveTarget(address)
    const child = manager.get(S2)
    expect(child.getSnapshot().subagent?.address.mode).toBe('unknown')
    manager.handleControlFrame({
      type: 'projection', sessionId: S2, seq: 0, changes: [
        { key: 'subagent', val: { seq: SessionSeq(0), mode: 'continuable', label: 'repaired child' } },
      ],
    })
    await child.open()
    expect(child.getSnapshot().subagent?.address).toEqual({ ...address, mode: 'continuable' })
    expect(manager.getListSnapshot().projectionsBySession[S1]?.values.subagentCatalog).toEqual(entries)
    await manager.dispose()
  })

  it('publishes pushed membership without a catalog request or an instantiated parent', ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    manager.handleSessionAdded(summary(S2, { origin: 'subagent', parentSessionId: S1, running: true }))
    manager.handleControlFrame({
      type: 'projection', sessionId: S1, seq: 4, changes: [
        { key: 'subagentCatalog', val: [{ id: S2, createdAt: 1, mode: 'continuable', label: 'worker' }] },
      ],
    })
    expect(manager.getListSnapshot().projectionsBySession[S1]?.values.subagentCatalog).toEqual([
      { id: S2, createdAt: 1, mode: 'continuable', label: 'worker' },
    ])
    expect(manager.subagentAddress(S2)).toEqual({ parentSessionId: S1, childSessionId: S2, mode: 'continuable' })
    expect(remote.session.projections.mock.calls.map(([request]) => request)).toEqual([])
  })

  it.for(['control', 'follow'] as const)('replaces cached projection hints with the %s baseline', async (source, { mock, remote, start }) => {
    mock.load(sessionWorld)
    remote.session.projections.mockResolvedValueOnce(ok({ kind: 'migration-required', values: {
      title: 'Cached title',
      subagentCatalog: [{ id: S2, createdAt: 1, mode: 'unknown' }],
    } }))
    const client = await start()
    const manager = new SessionManager(client.ctx.remote)
    onTestFinished(() => manager.dispose())

    await manager.refreshProjections(S1)
    expect(manager.getListSnapshot().projectionsBySession[S1]).toMatchObject({
      state: 'migration-required', error: null,
      values: { title: 'Cached title', subagentCatalog: [{ id: S2, mode: 'unknown' }] },
    })
    expect(remote.session.follow).not.toHaveBeenCalled()
    const session = manager.get(S1)
    expect(session.projections.seqOf('subagentCatalog')).toBeUndefined()
    const baseline = { asOfSeq: 0, values: {
      subagentCatalog: [{ id: S2, createdAt: 1, mode: 'one-shot' as const, label: 'Loaded child' }],
    } }
    if (source === 'control') {
      manager.handleControlFrame({ type: 'baseline', value: { projections: { [S1]: baseline } } })
    } else {
      mock.stream(FOLLOW, followScript(ok({ cursor: baseline.asOfSeq, records: [], hasMore: false, projections: baseline })))
      await session.open()
    }

    expect(manager.getListSnapshot().projectionsBySession[S1]?.values).toEqual(baseline.values)
    expect(session.projections.seqOf('subagentCatalog')).toBe(0)
    expect(session.projections.get('title')).toBeUndefined()
  })

  it.for(['control', 'follow'] as const)('keeps %s projections when a cached read arrives late', async (source, { mock, remote, start }) => {
    mock.load(sessionWorld)
    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.projections>>>()
    remote.session.projections.mockReturnValueOnce(response.promise)
    const client = await start()
    const manager = new SessionManager(client.ctx.remote)
    const read = manager.refreshProjections(S1)
    const baseline = { asOfSeq: 4, values: {
      title: 'Loaded title',
      subagentCatalog: [{ id: S2, createdAt: 1, mode: 'continuable' as const, label: 'Loaded child' }],
    } }
    try {
      expect(remote.session.projections).toHaveBeenCalledOnce()
      if (source === 'control') {
        manager.handleControlFrame({ type: 'baseline', value: { projections: { [S1]: baseline } } })
      } else {
        mock.stream(FOLLOW, followScript(ok({ cursor: baseline.asOfSeq, records: [], hasMore: false, projections: baseline })))
        await manager.get(S1).open()
      }
      response.resolve(ok({ kind: 'migration-required', values: {
        title: 'Cached title', subagentCatalog: [{ id: S2, createdAt: 1, mode: 'unknown' }],
      } }))
      await read

      expect(manager.getListSnapshot().projectionsBySession[S1]).toMatchObject({
        state: 'migration-required', error: null, values: baseline.values,
      })
      expect(manager.get(S1).projections.seqOf('subagentCatalog')).toBe(4)
    } finally {
      response.resolve(ok(null))
      await read
      await manager.dispose()
    }
  })

  it('keeps newer pushed membership when the initial read returns an older baseline', async ({ mock, remote }) => {
    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.projections>>>()
    remote.session.projections.mockImplementation(() => response.promise)
    const manager = makeManager(mock, remote)
    const read = manager.refreshProjections(S1)
    manager.handleControlFrame({
      type: 'projection', sessionId: S1, seq: 5, changes: [
        { key: 'subagentCatalog', val: [{ id: S2, createdAt: 1, mode: 'continuable', label: 'pushed' }] },
      ],
    })
    response.resolve(ok({ kind: 'sequenced', asOfSeq: 3, values: { subagentCatalog: [] } }))
    await read
    expect(manager.getListSnapshot().projectionsBySession[S1]?.values.subagentCatalog?.[0]?.label).toBe('pushed')
    expect(remote.session.projections.mock.calls.map(([request]) => request)).toHaveLength(1)
  })

  it('retries a migration-deferred projection read and accepts the completed catalog', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    remote.session.projections.mockResolvedValueOnce(ok({ kind: 'migration-required', values: {} }))
    await manager.refreshProjections(S1)
    expect(manager.getListSnapshot().projectionsBySession[S1]).toMatchObject({
      state: 'migration-required', values: {},
    })
    remote.session.projections.mockResolvedValueOnce(ok({ kind: 'sequenced', asOfSeq: 0, values: { subagentCatalog: [] } }))
    await manager.refreshProjections(S1)
    expect(manager.getListSnapshot().projectionsBySession[S1]).toMatchObject({
      state: 'ready', values: { subagentCatalog: [] },
    })
    expect(remote.session.projections).toHaveBeenCalledTimes(2)
  })

  it('keeps a pushed catalog when an earlier initial read reports the parent missing', async ({ mock, remote }) => {
    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.projections>>>()
    remote.session.projections.mockImplementation(() => response.promise)
    const manager = makeManager(mock, remote)
    const read = manager.refreshProjections(S1)
    manager.handleControlFrame({
      type: 'projection', sessionId: S1, seq: 1, changes: [
        { key: 'subagentCatalog', val: [{ id: S2, createdAt: 1, mode: 'one-shot' }] },
      ],
    })
    response.resolve(ok(null))
    await read
    expect(manager.getListSnapshot().projectionsBySession[S1]?.values.subagentCatalog).toEqual([
      { id: S2, createdAt: 1, mode: 'one-shot' },
    ])
  })

  it('shares cold initial loading and reuses the loaded catalog when reopened', async ({ mock, remote }) => {
    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.projections>>>()
    remote.session.projections.mockImplementation(() => response.promise)
    const manager = makeManager(mock, remote)
    const read = manager.refreshProjections(S1)
    expect(manager.refreshProjections(S1)).toBe(read)
    expect(manager.getListSnapshot().projectionsBySession[S1]?.state).toBe('loading')
    response.resolve(ok({ kind: 'sequenced', asOfSeq: 0, values: {
      subagentCatalog: [{ id: S2, createdAt: 1, mode: 'one-shot' }],
      title: 'cold parent',
    } }))
    await read
    await manager.refreshProjections(S1)
    manager.handleSessionAdded(summary(S1))
    expect(manager.getListSnapshot().items[0]?.title).toBe('cold parent')
    expect(manager.getListSnapshot().projectionsBySession[S1]).toMatchObject({
      values: { subagentCatalog: [{ id: S2, createdAt: 1, mode: 'one-shot' }] }, state: 'ready',
    })
    expect(remote.session.projections.mock.calls.map(([request]) => request)).toHaveLength(1)
  })

  it('uses current Session status rather than the time an initial catalog read started', async ({ mock, remote }) => {
    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.projections>>>()
    remote.session.projections.mockImplementation(() => response.promise)
    const manager = makeManager(mock, remote)
    const read = manager.refreshProjections(S1)
    manager.handleSessionAdded(summary(S2, { origin: 'subagent', parentSessionId: S1 }))
    manager.handleSessionStatus(S2, true)
    response.resolve(ok({ kind: 'sequenced', asOfSeq: 0, values: {
      subagentCatalog: [{ id: S2, createdAt: 1, mode: 'continuable', label: 'worker' }],
    } }))
    await read
    expect(manager.getListSnapshot().items.find(item => item.sessionId === S2)?.running).toBe(true)
    manager.handleSessionStatus(S2, false)
    expect(manager.getListSnapshot().items.find(item => item.sessionId === S2)?.running).toBe(false)
    expect(remote.session.projections.mock.calls.map(([request]) => request)).toHaveLength(1)
  })

  it('keeps completed unselected child metadata with its durable catalog row', ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    manager.handleSessionAdded(summary(S2, { origin: 'subagent', parentSessionId: S1, running: true }))
    manager.handleControlFrame({ type: 'projection', sessionId: S2, changes: [{ key: 'title', val: 'finished child' }], seq: 2 })
    manager.handleControlFrame({
      type: 'projection', sessionId: S1, seq: 1, changes: [
        { key: 'subagentCatalog', val: [{ id: S2, createdAt: 1, mode: 'one-shot' }] },
      ],
    })
    released(manager, S2)
    expect(manager.getListSnapshot().items[0]).toMatchObject({ title: 'finished child', running: false })
    expect(manager.getListSnapshot().items.find(item => item.sessionId === S2)?.running).toBe(false)
  })

  it('does not invent membership from Session summaries', ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    manager.handleSessionAdded(summary(S2, { origin: 'subagent', parentSessionId: S1 }))
    expect(manager.getListSnapshot().projectionsBySession[S1]).toBeUndefined()
  })

  it('retries a failed initial read without discarding pushed entries', async ({ mock, remote }) => {
    remote.session.projections.mockImplementation(() => Promise.resolve(err(new RemoteError('gateway/internal', 'offline', {}))))
    const manager = makeManager(mock, remote)
    manager.handleControlFrame({
      type: 'projection', sessionId: S1, seq: 2, changes: [
        { key: 'subagentCatalog', val: [{ id: S2, createdAt: 1, mode: 'one-shot' }] },
      ],
    })
    await manager.refreshProjections(S1)
    expect(manager.getListSnapshot().projectionsBySession[S1]).toMatchObject({ state: 'error', values: { subagentCatalog: [{ id: S2 }] } })
    remote.session.projections.mockImplementation(() => Promise.resolve(ok({ kind: 'sequenced', asOfSeq: 2, values: { subagentCatalog: [] } })))
    await manager.refreshProjections(S1)
    expect(manager.getListSnapshot().projectionsBySession[S1]).toMatchObject({ state: 'ready', values: { subagentCatalog: [{ id: S2 }] } })
  })

  it('ignores a late response after parent removal without a trailing request', async ({ mock, remote }) => {
    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.projections>>>()
    remote.session.projections.mockImplementation(() => response.promise)
    const manager = makeManager(mock, remote)
    const read = manager.refreshProjections(S1)
    manager.handleSessionDeleted(S1)
    response.resolve(ok({ kind: 'sequenced', asOfSeq: 0, values: { subagentCatalog: [] } }))
    await read
    expect(manager.getListSnapshot().items.some(item => item.sessionId === S1)).toBe(false)
    expect(remote.session.projections.mock.calls.map(([request]) => request)).toHaveLength(1)
  })

  it('aborts the projection read of a released durable subagent and keeps its row', async ({ mock, remote }) => {
    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.projections>>>()
    remote.session.projections.mockImplementation(() => response.promise)
    const manager = makeManager(mock, remote)
    manager.handleSessionAdded(summary(S2, { origin: 'subagent', parentSessionId: S1 }))
    const read = manager.refreshProjections(S2)
    const signal = remote.session.projections.mock.calls[0]?.[1]
    released(manager, S2)
    expect(signal?.aborted).toBe(true)
    response.resolve(ok({ kind: 'sequenced', asOfSeq: 0, values: {} }))
    await read
    expect(manager.getListSnapshot().items.find(item => item.sessionId === S2)).toMatchObject({ origin: 'subagent', running: false })
  })

  it('represents a missing parent as an empty unavailable catalog', async ({ mock, remote }) => {
    remote.session.projections.mockImplementation(() => Promise.resolve(ok(null)))
    const manager = makeManager(mock, remote)
    await manager.refreshProjections(S1)
    expect(manager.getListSnapshot().projectionsBySession[S1]).toEqual({
      values: {}, state: 'ready', error: null,
    })
  })
})

describe('remaining branches', () => {
  it('refreshList propagates a non-Remote throw', async ({ mock, remote }) => {
    remote.session.list.mockRejectedValue(new Error('list wire down'))
    const manager = makeManager(mock, remote)
    await expect(manager.refreshList()).rejects.toThrow('list wire down')
  })

  it('refreshList pushes running bits down to already-instantiated sessions', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    const session = manager.get(S1)
    remote.session.list.mockResolvedValue(ok({ items: [summary(S1, { running: true })] as never[] }))
    await manager.refreshList()
    expect(session.getSnapshot().running).toBe(true)
  })

  it('create passes cwd and a preallocated id, folds transport throws, and deduplicates the echo', async ({ mock, remote }) => {
    remote.session.create.mockResolvedValue(ok({ sessionId: S1 }))
    const manager = makeManager(mock, remote)
    await manager.create({ cwd: '/tmp/w', sessionId: S1 })
    expect(remote.session.create).toHaveBeenCalledExactlyOnceWith({ cwd: '/tmp/w', sessionId: S1 })
    expect(manager.getListSnapshot().items[0]).toMatchObject({ sessionId: S1, cwd: '/tmp/w' })
    await manager.create({ cwd: '/tmp/w' }) // same id returned: no duplicate row
    expect(manager.getListSnapshot().items).toHaveLength(1)
    remote.session.create.mockRejectedValue(new Error('create wire down'))
    await expect(manager.create()).rejects.toThrow('create wire down')
    // Business error passes through untouched.
    remote.session.create.mockResolvedValue(err(new RemoteError('gateway/internal', 'no', {})))
    expect(await manager.create()).toMatchObject({ ok: false })
  })

  it('create forwards the requested Agent preset and catalogs the identity the Host returns', async ({ mock, remote }) => {
    remote.session.create.mockResolvedValue(ok({ sessionId: S2, agentPreset: 'minimal' }))
    const manager = makeManager(mock, remote)

    const result = await manager.create({ workspaceId: 'w1' as never, sessionId: S1, agentPreset: 'minimal' })

    expect(remote.session.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'w1', sessionId: S1, agentPreset: 'minimal' })
    expect(result).toMatchObject({ ok: true, value: { sessionId: S2 } })
    expect(manager.getListSnapshot().items.map(item => item.sessionId)).toEqual([S2])
  })

  it.for(['create', 'fork'] as const)('preserves pushed running state when a %s response arrives later', async (operation, { mock, remote }) => {
    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.create>>>()
    remote.session[operation].mockImplementation(() => response.promise)
    const manager = makeManager(mock, remote)
    const request = operation === 'create' ? manager.create() : manager.fork({ sessionId: S1 })
    manager.handleSessionAdded(summary(S2, { running: true }))
    response.resolve(ok({ sessionId: S2 }))
    await request
    expect(manager.getListSnapshot().items.find(item => item.sessionId === S2))
      .toMatchObject({ running: true })
    manager.handleSessionAdded(summary(S2, { running: false, agentAvailable: false }))
    expect(manager.getListSnapshot().items.find(item => item.sessionId === S2))
      .toMatchObject({ running: false })
    await manager.dispose()
  })

  it('publishes a real Ungrouped summary from workspace-attach-failed', async ({ mock, remote }) => {
    remote.session.create.mockResolvedValue(err(new RemoteError('session/workspace-attach-failed', 'published but unattached', {
      sessionId: S1, workspaceId: 'w1',
    })))
    const manager = makeManager(mock, remote)
    const result = await manager.create({ workspaceId: 'w1' as never, sessionId: S1 })
    expect(result).toMatchObject({ ok: false, error: { code: 'session/workspace-attach-failed' } })
    expect(manager.getListSnapshot().items).toEqual([expect.objectContaining({ sessionId: S1 })])
    expect(manager.getListSnapshot().items[0]).not.toHaveProperty('cwd')
  })

  it.for([undefined, false, true])('forwards fork migration permission %s to the Remote request', async (allowMigration, { mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    remote.session.fork.mockResolvedValueOnce(ok({ sessionId: S2 }))
    const permission = allowMigration === undefined ? {} : { allowMigration }

    await expect(manager.fork({ sessionId: S1, atSeq: SessionSeq(7), ...permission }))
      .resolves.toEqual(ok({ sessionId: S2 }))

    expect(remote.session.fork).toHaveBeenCalledExactlyOnceWith({ sessionId: S1, atSeq: 7, ...permission })
    expect(remote.session.follow).not.toHaveBeenCalled()
    expect(manager.getListSnapshot().items[0]).toMatchObject({ sessionId: S2 })
    expect(manager.getListSnapshot().items[0]).not.toHaveProperty('parentSessionId')
  })

  it('reconciles a fork child published before workspace attachment fails', async ({ mock, remote }) => {
    remote.session.fork.mockResolvedValue(err(new RemoteError('session/workspace-attach-failed', 'forked but unattached', {
      sessionId: S2, workspaceId: 'w1',
    })))
    const manager = makeManager(mock, remote)
    const result = await manager.fork({ sessionId: S1 })
    expect(result).toMatchObject({ ok: false, error: { code: 'session/workspace-attach-failed' } })
    expect(manager.getListSnapshot().items).toEqual([expect.objectContaining({
      sessionId: S2,
      blank: true,
    })])

    manager.handleSessionAdded(summary(S2, { blank: true }))
    expect(manager.getListSnapshot().items[0]?.blank).toBe(true)
    manager.handleSessionAdded(summary(S2, { blank: false }))
    expect(manager.getListSnapshot().items[0]?.blank).toBe(false)
  })

  it('reconciles a preallocated id after an ordinary transport failure', async ({ mock, remote }) => {
    remote.session.create.mockRejectedValue(new Error('response lost'))
    const manager = makeManager(mock, remote)
    await expect(manager.create({ workspaceId: 'w1' as never, sessionId: S1 }))
      .rejects.toThrow('response lost')
    expect(manager.getListSnapshot().items).toEqual([])

    manager.handleSessionAdded(summary(S1, { blank: true, cwd: '/w/one' }))
    expect(manager.getListSnapshot().items).toEqual([
      expect.objectContaining({ sessionId: S1, cwd: '/w/one' }),
    ])
    manager.handleSessionAdded(summary(S1, { blank: true, cwd: '/w/one' }))
    expect(manager.getListSnapshot().items).toHaveLength(1)
  })

  it('subscribe notifies on list changes and stops after unsubscribe', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    let notified = 0
    const unsubscribe = manager.subscribe(() => { notified++ })
    await manager.refreshList()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(notified).toBeGreaterThan(0)
    const seen = notified
    unsubscribe()
    manager.handleSessionAdded(summary(S1, { blank: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(notified).toBe(seen)
  })

  it('ignores Host status and error events for sessions without an instance', ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    manager.handleSessionStatus(S2, true)
    manager.handleSessionError(S2, '无实例')
  })

  it('keeps list-entry identity for unchanged rows across an unrelated list change', async ({ mock, remote }) => {
    remote.session.list.mockResolvedValue(ok({ items: [summary(S1), summary(S2, { updatedAt: 200 })] as never[] }))
    const manager = makeManager(mock, remote)
    await manager.refreshList()
    const before = manager.getListSnapshot()
    manager.handleSessionStatus(S2, true)
    const after = manager.getListSnapshot()
    expect(after.items).not.toBe(before.items)
    const beforeS1 = before.items.find(e => e.sessionId === S1)
    const afterS1 = after.items.find(e => e.sessionId === S1)
    expect(afterS1).toBe(beforeS1) // untouched entry keeps identity (entryCache)
    // Same-order same-entries snapshot reuses the items array.
    manager.handleSessionError(S1, 'x')
    expect(manager.getListSnapshot().items).toBe(after.items)
  })

  it('reuses refreshed rows and evicts missing rows independently of Client instances', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    remote.session.list.mockResolvedValue(ok({ items: [summary(S1), summary(S2)] as never[] }))
    await manager.refreshList()
    const first = manager.getListSnapshot()

    remote.session.list.mockResolvedValue(ok({ items: [summary(S1), summary(S2)] as never[] }))
    await manager.refreshList()
    expect(manager.getListSnapshot().items).toBe(first.items)

    remote.session.list.mockResolvedValue(ok({ items: [summary(S1)] as never[] }))
    await manager.refreshList()
    expect(manager.getListSnapshot().items).toEqual([first.items[0]])
    expect(manager.getListSnapshot().items[0]).toBe(first.items[0])

    remote.session.list.mockResolvedValue(ok({ items: [summary(S1), summary(S2)] as never[] }))
    await manager.refreshList()
    expect(manager.getListSnapshot().items[0]).toBe(first.items[0])
    expect(manager.getListSnapshot().items[1]).not.toBe(first.items[1])

    remote.session.list.mockResolvedValue(ok({ items: [] as never[] }))
    await manager.refreshList()
    expect(manager.getListSnapshot().items).toEqual([])

    remote.session.list.mockResolvedValue(ok({ items: [summary(S1)] as never[] }))
    await manager.refreshList()
    expect(manager.getListSnapshot().items[0]).not.toBe(first.items[0])
  })

  it('bounds cached-row ID reads linearly during repeated list refreshes', async ({ mock, remote }) => {
    const count = 1_000
    const summaries = Array.from({ length: count }, (_, i) => summary(`list-${i}` as SessionId))
    const manager = makeManager(mock, remote)
    remote.session.list.mockResolvedValue(ok({ items: summaries as never[] }))
    await manager.refreshList()
    const first = manager.getListSnapshot()
    let reads = 0
    // Instance-local accessors count membership work without a machine-dependent timing budget.
    for (const entry of first.items) {
      const id = entry.sessionId
      Object.defineProperty(entry, 'sessionId', { get: () => { reads++; return id }, configurable: true })
    }
    for (let refresh = 0; refresh < 2; refresh++) {
      reads = 0
      remote.session.list.mockResolvedValue(ok({ items: summaries.map(item => ({ ...item })) as never[] }))
      await manager.refreshList()
      const snapshot = manager.getListSnapshot()
      expect(snapshot.items).toBe(first.items)
      expect(reads).toBeLessThanOrEqual(count * 3)
    }
  })

  it('carries parentSessionId from the added event into the lineage row', ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    manager.handleSessionAdded(summary(S1, { blank: true }))
    manager.handleSessionAdded(summary(S2, {
      blank: true, parentSessionId: S1, origin: 'subagent',
    }))
    const items = manager.getListSnapshot().items
    expect(items.find(e => e.sessionId === S2)).toMatchObject({
      parentSessionId: S1, origin: 'subagent', depth: 1,
    })
  })
})

describe('connected generation', () => {
  it('does not prune running observations from a superseded empty list response', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    const oldList = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
    const newList = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
    remote.session.list.mockReturnValueOnce(oldList.promise).mockReturnValueOnce(newList.promise)
    const oldPull = manager.refreshList()
    manager.handleSessionStatus(S1, true)
    manager.handleSessionStatus(S1, false)
    manager.handleConnected()
    const newPull = manager.refreshList()
    try {
      oldList.resolve(ok({ items: [] }))
      await oldPull
      expect(manager.getListSnapshot().state).toBe('loading')
      newList.resolve(ok({ items: [summary(S1, { blank: true })] }))
      await newPull

      expect(manager.getListSnapshot().items[0]?.blank).toBe(false)
    } finally {
      oldList.resolve(ok({ items: [] }))
      newList.resolve(ok({ items: [] }))
      await Promise.all([oldPull, newPull])
    }
  })

  it.for(['old-first', 'new-first'] as const)(
    'ignores a previous generation list response (%s)',
    async (order, { mock, remote }) => {
      const oldList = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
      const newList = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
      let calls = 0
      remote.session.list.mockImplementation(() => calls++ === 0 ? oldList.promise : newList.promise)
      const manager = makeManager(mock, remote)
      const oldResult = ok({ items: [{ ...summary(S1), projections: {
        kind: 'cached', asOfSeq: 20, values: { title: 'Unpersisted title' },
      } }] as never[] })
      const newResult = ok({ items: [{ ...summary(S1), projections: {
        kind: 'cached', asOfSeq: 1, values: { title: 'Durable title' },
      } }] as never[] })
      const oldPull = manager.refreshList()
      let newPull: Promise<void> | undefined
      try {
        manager.handleConnected()
        newPull = manager.refreshList()
        expect(remote.session.list.mock.calls).toHaveLength(2)
        if (order === 'old-first') {
          oldList.resolve(oldResult)
          await oldPull
          expect(manager.getListSnapshot().state).toBe('loading')
          expect(manager.refreshList()).toBe(newPull)
        }
        newList.resolve(newResult)
        await newPull
        oldList.resolve(oldResult)
        await oldPull

        expect(manager.getListSnapshot()).toMatchObject({ state: 'idle', error: null })
        expect(manager.getListSnapshot().items[0]?.title).toBe('Durable title')
      } finally {
        oldList.resolve(oldResult)
        newList.resolve(newResult)
        await Promise.all([oldPull, newPull])
        await manager.dispose()
      }
    },
  )

  it('ignores a previous generation request failure while the new list is loading', async ({ mock, remote }) => {
    const oldList = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
    const newList = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
    let calls = 0
    remote.session.list.mockImplementation(() => calls++ === 0 ? oldList.promise : newList.promise)
    const manager = makeManager(mock, remote)
    const oldPull = manager.refreshList()
    let newPull: Promise<void> | undefined
    try {
      manager.handleConnected()
      newPull = manager.refreshList()
      oldList.reject(new RemoteError('gateway/internal', 'old Host disconnected', {}))
      await oldPull
      expect(manager.getListSnapshot()).toMatchObject({ state: 'loading', error: null })
      expect(manager.refreshList()).toBe(newPull)
      newList.resolve(ok({ items: [summary(S1)] as never[] }))
      await newPull
      expect(manager.getListSnapshot()).toMatchObject({ state: 'idle', error: null })
    } finally {
      oldList.resolve(ok({ items: [] }))
      newList.resolve(ok({ items: [] }))
      await Promise.all([oldPull, newPull])
      await manager.dispose()
    }
  })

  it.for([false, true])('refreshes an unselected cached catalog after offline activity changes: %s', async (running, { mock, remote }) => {
    let hostRunning = !running
    remote.session.list.mockImplementation(() => Promise.resolve(ok({ items: [
      summary(S1),
      summary(S2, { parentSessionId: S1, origin: 'subagent', running: hostRunning }),
    ] as never[] })))
    remote.session.projections.mockImplementation(() => Promise.resolve(ok({ kind: 'sequenced', asOfSeq: 0, values: { subagentCatalog: [{ createdAt: 1, id: S2, mode: 'continuable', label: 'worker' }] } })))
    const manager = makeManager(mock, remote)
    try {
      await manager.refreshList()
      await manager.refreshProjections(S1)
      const reads = remote.session.projections.mock.calls.map(([request]) => request).length
      hostRunning = running
      manager.handleConnected()
      await manager.refreshList()
      await vi.waitFor(() => {
        expect(manager.getListSnapshot().items.find(item => item.sessionId === S2)?.running)
          .toBe(running)
      })
      expect(manager.getListSnapshot()).not.toHaveProperty('current')
      expect(remote.session.projections.mock.calls.map(([request]) => request)).toHaveLength(reads + 1)
    } finally {
      await manager.dispose()
    }
  })

  it('starts a fresh catalog read on reconnect and ignores the previous response', async ({ mock, remote }) => {
    const previous = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.projections>>>()
    remote.session.projections
      .mockReturnValueOnce(previous.promise)
      .mockResolvedValue(ok({ kind: 'sequenced', asOfSeq: 0, values: { subagentCatalog: [] } }))
    const manager = makeManager(mock, remote)
    try {
      const read = manager.refreshProjections(S1)
      manager.handleConnected()
      expect(remote.session.projections.mock.calls.map(([request]) => request)).toHaveLength(2)
      previous.resolve(ok({ kind: 'sequenced', asOfSeq: 0, values: { subagentCatalog: [{ createdAt: 1, id: S2, mode: 'continuable', label: 'worker' }] } }))
      await read
      await vi.waitFor(() => {
        expect(manager.getListSnapshot().projectionsBySession[S1]).toMatchObject({
          values: {}, state: 'ready',
        })
      })
      expect(remote.session.projections.mock.calls.map(([request]) => request)).toHaveLength(2)
    } finally {
      await manager.dispose()
    }
  })

  it('refreshes query baselines without rebuilding independently resumed Session sources', async ({ mock, remote, start }) => {
    mock.stream(FOLLOW, followScript(ok({
      cursor: 5,
      records: entries(plainTurn(SessionSeq(0), 0, 'a', 'b')) as never[],
      hasMore: false,
      modelSelection: { provider: 'deepseek-official', model: 'deepseek-chat' },
    })))
    const client = await start()
    const manager = new SessionManager(client.ctx.remote)
    const openedSession = manager.get(S1)
    await openedSession.open()
    manager.get(S2) // instantiated but never opened
    const historyCallsBefore = remote.session.events.mock.calls.length
    manager.handleConnected()
    await vi.waitFor(() => {
      expect(remote.session.list).toHaveBeenCalledOnce()
    })
    expect(remote.session.follow).toHaveBeenCalledOnce()
    expect(remote.session.events).toHaveBeenCalledTimes(historyCallsBefore)
  })

  it('retains the durable parent address and refreshes that parent across reconnect', async ({ mock, remote }) => {
    const address = {
      parentSessionId: S1,
      childSessionId: S2,
      mode: 'continuable' as const,
    }
    remote.session.list.mockImplementation(() => Promise.resolve(ok({ items: [summary(S1)] as never[] })))
    const parent = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.projections>>>()
    remote.session.projections.mockImplementation(() => parent.promise)
    const manager = makeManager(mock, remote)
    manager.resolveTarget(address)
    manager.get(S2)

    manager.handleConnected()
    expect(manager.get(S2).getSnapshot().subagent).toEqual({ address })
    parent.resolve(ok({ kind: 'sequenced', asOfSeq: 0, values: { subagentCatalog: [{ createdAt: 1,
      id: S2, mode: 'continuable', label: 'worker',
    }] } }))

    await vi.waitFor(() => {
      expect(remote.session.list.mock.calls.map(([request]) => request)).toHaveLength(1)
    })
    await vi.waitFor(() => {
      expect(remote.session.projections.mock.calls.map(([request]) => request)).toEqual([
        { sessionId: S1 },
      ])
    })
    expect(manager.get(S2).getSnapshot().subagent).toEqual({
      address,
    })
    expect(manager.subagentAddress(S2)).toEqual(address)
  })
})

describe('running facts without UI reminders', () => {
  it('replays running status during hydration without publishing a completion marker', async ({ mock, remote }) => {
    const response = Promise.withResolvers<Awaited<ReturnType<typeof remote.session.list>>>()
    remote.session.list.mockReturnValueOnce(response.promise)
    const manager = makeManager(mock, remote)
    const refreshing = manager.refreshList()
    manager.handleSessionStatus(S1, true)
    manager.handleSessionStatus(S1, false)
    response.resolve(ok({ items: [summary(S1)] }))
    await refreshing
    const entry = manager.getListSnapshot().items.find(item => item.sessionId === S1)
    expect(entry).toMatchObject({ running: false })
    expect(entry).not.toHaveProperty('completed')
    expect(manager.getListSnapshot()).not.toHaveProperty('current')
  })
})

describe('Session summary projection replacement', () => {
  it('drops a stale summary-excluded key when a reconnect refresh replaces the row block', async ({ mock, remote }) => {
    const manager = makeManager(mock, remote)
    onTestFinished(() => manager.dispose())
    // A row block from a verbose Host still carrying an excluded key; the wire
    // type no longer admits it, so the fixture is parsed as annotated JSON.
    const verboseBlock = JSON.parse(
      '{"kind":"cached","asOfSeq":1,"values":{"title":"stale","turnOutline":[]}}',
    ) as SessionProjectionHints
    remote.session.list.mockResolvedValueOnce(ok({ items: [{ ...summary(S1), projections: verboseBlock }] }))
    await manager.refreshList()
    expect(manager.getListSnapshot().items[0]?.projectionValues).toHaveProperty('turnOutline')

    // A reconnect clears every per-Session value store before pulling again, so
    // the refreshed summary block is the row's only source: the excluded key
    // cannot survive the replacement.
    remote.session.list.mockResolvedValueOnce(ok({
      items: [{ ...summary(S1), projections: { kind: 'cached', asOfSeq: 2, values: { title: 'fresh' } } }],
    }))
    manager.handleConnected()
    await manager.refreshList()
    const entry = manager.getListSnapshot().items[0]
    expect(entry?.projectionValues).toEqual({ title: 'fresh' })
    expect(entry?.title).toBe('fresh')
  })
})
