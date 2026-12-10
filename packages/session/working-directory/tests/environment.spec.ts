/** The saved environment a Session follows: how the service records and recovers it. */
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import {
  checkpointRowsOf, createLiveSession, MemorySessionDataService, mountAgentLoopTestDependencies, mountAgentLoopTestHarness,
  restoreCheckpoint,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionLogOffset, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt'
import { brandString } from '@deepseek-ai/dsh-brand'

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-working-directory-environment-')))
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx, { systemPrompt: { includeRuntimeContext: false } })
    await ctx.plugin(LocalFileSystem, { cwd: root })
    await ctx.plugin(WorkingDirectory, {})
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(brandString<SessionId>('follower'), {}, { cwd: root })
    return {
      ctx, root, agent, harness,
      /** Every `environment/change` the Session's log holds, in order. */
      records: (session: Session = agent.session) =>
        session.snapshotEvents().flatMap(event => event.type === 'environment/change' ? [event.data] : []),
      /** Every `workspace-root/change` the Session's log holds, in order. */
      moves: (session: Session = agent.session) =>
        session.snapshotEvents().flatMap(event => event.type === 'workspace-root/change' ? [event.data] : []),
      /** The directory sentence of one Agent's model context, as its next request would carry it. */
      context: async (owner = agent) => renderContextSnapshot(await ctx.systemPrompt.assemble({ agent: owner, scope: owner }))
        .split('\n').find(line => line.startsWith('Current working directory')),
      async [Symbol.asyncDispose]() {
        await ctx.fiber.dispose()
        await rm(root, { recursive: true, force: true })
      },
    }
  } catch (error) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

const SHOP = { id: 'env-shop' }

describe('the saved environment a Session follows', () => {
  it('starts without one and records the environment in an event of its own, beside the unchanged directory', async () => {
    await using f = await fixture()
    const { session } = f.agent
    expect(f.ctx.workingDirectory.environment(session)).toBeUndefined()
    const moves = f.moves()

    f.ctx.workingDirectory.setEnvironment(session, SHOP)
    expect(f.ctx.workingDirectory.environment(session)).toEqual(SHOP)
    expect(f.ctx.workingDirectory.get(session)).toBe(f.root)
    expect(f.records()).toEqual([SHOP])
    expect(f.moves()).toEqual(moves)
    // The record is a fact about the Session; it is no client view, and this service names no other directory.
    expect(f.ctx.sessionProjections.getProjections(session).values).not.toHaveProperty('environment')
    expect(await f.context()).toBe(`Current working directory: ${JSON.stringify(f.root)}.`)
  })

  it('records nothing for the environment already recorded, and a new event for another one', async () => {
    await using f = await fixture()
    const { session } = f.agent
    f.ctx.workingDirectory.setEnvironment(session, SHOP)
    const recorded = f.ctx.workingDirectory.environment(session)
    f.ctx.workingDirectory.setEnvironment(session, { ...SHOP })
    expect(f.records()).toHaveLength(1)
    // An event that repeats the recorded environment, as another writer may append, keeps the value's identity.
    session.append('environment/change', { ...SHOP })
    expect(f.ctx.workingDirectory.environment(session)).toBe(recorded)

    f.ctx.workingDirectory.setEnvironment(session, { id: 'env-other' })
    expect(f.ctx.workingDirectory.environment(session)).toEqual({ id: 'env-other' })
    expect(f.records()).toEqual([SHOP, SHOP, { id: 'env-other' }])
  })

  it('keeps the environment across a move and a recovery of the directory', async () => {
    await using f = await fixture()
    const { session } = f.agent
    const worktree = join(f.root, 'worktree')
    await mkdir(worktree)
    f.ctx.workingDirectory.setEnvironment(session, SHOP)

    await f.ctx.workingDirectory.set(f.agent, worktree)
    expect(f.ctx.workingDirectory.environment(session)).toEqual(SHOP)
    await rm(worktree, { recursive: true })
    await expect(f.ctx.workingDirectory.ensure(f.agent)).resolves.toBe(f.root)
    expect(f.ctx.workingDirectory.environment(session)).toEqual(SHOP)
    expect(f.records()).toEqual([SHOP])
  })

  it('recovers the same record from the log and from a checkpoint plus the events after it', async () => {
    // Checkpoint rows are read through the in-memory Session data service, which the loop harness does not mount.
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, { personaPrefix: '' })
    await ctx.plugin(LocalFileSystem, { cwd: '/local' })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: '/local' })
    try {
      const session = await createLiveSession(ctx, { id: brandString<SessionId>('checkpointed'), meta: { cwd: '/local' } })
      const before = checkpointRowsOf(ctx, session)
      ctx.workingDirectory.setEnvironment(session, { id: 'env-first' })
      const middle = checkpointRowsOf(ctx, session)
      ctx.workingDirectory.setEnvironment(session, SHOP)
      const events = session.snapshotEvents()

      const replayed = await createLiveSession(ctx, { id: brandString<SessionId>('replayed'), meta: { cwd: '/local' }, seed: events })
      expect(ctx.workingDirectory.environment(replayed)).toEqual(SHOP)
      const source = { header: session.header, events, inheritedEventCount: SessionLogOffset(0), eventState: 'shared-frozen' as const }
      expect(restoreCheckpoint(ctx, middle, source).checkpoint.environment!.val).toEqual(SHOP)
      // Rows taken before any record fold the whole suffix from "follows none".
      expect(restoreCheckpoint(ctx, before, source).checkpoint.environment!.val).toEqual(SHOP)
      expect(checkpointRowsOf(ctx, session).environment!.val).toEqual(SHOP)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
