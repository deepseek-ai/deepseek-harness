import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { createLiveSession, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore, { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { CREATED_RECORD } from '../src/projection.ts'
import type { CreatedWorktree } from '../src/index.ts'
import { REQUEST_RECORD, sessionWorktreeProjection, WorktreeCreations } from '../src/session-worktree.ts'
import type { CreationsHost } from '../src/session-worktree.ts'
import { prompt, sessionAgent } from './session-harness.ts'
import type { TestAgent } from './session-harness.ts'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const signal = new AbortController().signal

const CREATED: CreatedWorktree = {
  path: '/work/repo/.agents/worktrees/dsh-0a1b2c3d', branch: 'dsh-0a1b2c3d', baseCommit: 'c'.repeat(40), repositoryRoot: '/work/repo',
}

/** Worktree creations over a host that records the creation without Git, with a replaceable change listener. */
interface Bench {
  readonly session: Session
  readonly agent: TestAgent
  readonly creations: WorktreeCreations
  /** Requests the host created a checkout for, in order. */
  readonly requests: unknown[]
  /** Called at each change the creations report; replace it to observe or to fail an announcement. */
  onChanged: (session: Session) => void
}

async function bench(): Promise<Bench> {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const states = await ctx.sessionProjections.register(sessionWorktreeProjection)
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('worktree-session-creations') })
  const agent = sessionAgent(ctx, session)
  await registerTestAgent(ctx, agent)
  const requests: unknown[] = []
  const host: CreationsHost = {
    create: (creator, request) => {
      requests.push(request)
      appendPluginRecord(creator.session, CREATED_RECORD, CREATED)
      return Promise.resolve(CREATED)
    },
    restore: (_agent, request) => Promise.resolve({ path: request.path, branchRecreated: false }),
  }
  const opened: Bench = {
    session, agent, requests, onChanged: () => {},
    creations: new WorktreeCreations(ctx, host, states, 'dsh-', (changed) => { opened.onChanged(changed) }),
  }
  return opened
}

describe('WorktreeCreations', () => {
  it('shows the text of a failure the checkout creation did not raise, at the step the attempt started with', async () => {
    const opened = await bench()
    appendPluginRecord(opened.session, REQUEST_RECORD, { action: 'request', from: 'refs/remotes/origin/main' })
    // The worktree service's announcements never throw; this is what a waiting message shows if one does.
    const failStart = (): void => {
      opened.onChanged = () => {
        opened.onChanged = () => {}
        throw new Error('announcement failed')
      }
    }

    failStart()
    opened.agent.inbox.append('next-turn', prompt('first'))
    opened.creations.holdCreation(opened.agent, signal)
    await vi.waitFor(() => { expect(opened.creations.failureOf(opened.session)).not.toBeNull() })
    const fetching = opened.creations.failureOf(opened.session)
    failStart()
    opened.creations.retry(opened.session, false)
    await vi.waitFor(() => { expect(opened.creations.failureOf(opened.session)?.fetch).toBe(false) })
    const preparing = opened.creations.failureOf(opened.session)
    opened.creations.retry(opened.session, true)
    await opened.agent.whenIdle()

    const shown = { branch: null, from: 'refs/remotes/origin/main', message: 'announcement failed', exists: false }
    expect(fetching).toEqual({ ...shown, fetch: true, phase: 'fetch' })
    expect(preparing).toEqual({ ...shown, fetch: false, phase: 'prepare' })
    expect(opened.requests).toEqual([{ name: expect.stringMatching(/^dsh-[0-9a-f]{8}$/) as string, from: 'refs/remotes/origin/main', fetch: true }])
    expect(opened.creations.failureOf(opened.session)).toBeNull()
    expect(opened.creations.waitingOf(opened.session)).toBeNull()
  })

  it('admits no new message hold after its operations stop', async () => {
    const opened = await bench()
    appendPluginRecord(opened.session, REQUEST_RECORD, { action: 'request', from: null })
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')
    const changes: Session[] = []
    opened.onChanged = (session) => { changes.push(session) }

    await opened.creations.dispose()
    opened.creations.holdCreation(opened.agent, signal)
    opened.creations.holdRestoration(opened.agent, signal, () => Promise.resolve({ branchExists: true }))

    expect(maintenance).not.toHaveBeenCalled()
    expect(opened.creations.waitingOf(opened.session)).toBeNull()
    expect(changes).toEqual([])
    expect(opened.requests).toEqual([])
  })
})
