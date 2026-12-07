/** The saved environment a Session follows: how the service records it beside the directory and the tool environment. */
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
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-working-directory-env-profile-')))
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx, { systemPrompt: { includeRuntimeContext: false } })
    await ctx.plugin(LocalFileSystem, { cwd: root })
    await ctx.plugin(WorkingDirectory, {})
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(brandString<SessionId>('follower'), {}, { cwd: root })
    return {
      ctx, root, agent, harness,
      /** Every `workspace-root/change` the Session's log holds, in order. */
      changes: (session: Session = agent.session) =>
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

const SHOP = { id: 'env-shop', additionalRoots: ['/code/shop-api', '/docs/wiki'] }

describe('the saved environment a Session follows', () => {
  it('starts without one and records the complete list beside the unchanged directory', async () => {
    await using f = await fixture()
    const { session } = f.agent
    expect(f.ctx.workingDirectory.envProfile(session)).toBeUndefined()

    f.ctx.workingDirectory.setEnvProfile(session, SHOP)
    expect(f.ctx.workingDirectory.envProfile(session)).toEqual(SHOP)
    expect(f.ctx.workingDirectory.get(session)).toBe(f.root)
    expect(f.changes()).toEqual([{ cwd: f.root, envProfile: SHOP }])
    // The record is a fact about the Session; it is no client view and lists nothing by itself.
    expect(f.ctx.sessionProjections.getProjections(session).values).not.toHaveProperty('envProfile')
    expect(await f.context()).toBe(`Current working directory: ${JSON.stringify(f.root)}.`)
  })

  it('records nothing for the same environment and list, and a new event for another order, list, or none', async () => {
    await using f = await fixture()
    const { session } = f.agent
    f.ctx.workingDirectory.setEnvProfile(session, undefined)
    f.ctx.workingDirectory.setEnvProfile(session, SHOP)
    const recorded = f.ctx.workingDirectory.envProfile(session)
    f.ctx.workingDirectory.setEnvProfile(session, { id: SHOP.id, additionalRoots: [...SHOP.additionalRoots] })
    expect(f.ctx.workingDirectory.envProfile(session)).toBe(recorded)
    expect(f.changes()).toHaveLength(1)

    const reordered = { id: SHOP.id, additionalRoots: [...SHOP.additionalRoots].reverse() }
    f.ctx.workingDirectory.setEnvProfile(session, reordered)
    f.ctx.workingDirectory.setEnvProfile(session, { id: SHOP.id, additionalRoots: ['/docs/wiki'] })
    f.ctx.workingDirectory.setEnvProfile(session, { id: 'env-other', additionalRoots: ['/docs/wiki'] })
    f.ctx.workingDirectory.setEnvProfile(session, undefined)
    expect(f.ctx.workingDirectory.envProfile(session)).toBeUndefined()
    expect(f.changes()).toEqual([
      { cwd: f.root, envProfile: SHOP },
      { cwd: f.root, envProfile: reordered },
      { cwd: f.root, envProfile: { id: SHOP.id, additionalRoots: ['/docs/wiki'] } },
      { cwd: f.root, envProfile: { id: 'env-other', additionalRoots: ['/docs/wiki'] } },
      { cwd: f.root },
    ])
  })

  it('keeps the environment across a move and a recovery, which both select the local tool environment', async () => {
    await using f = await fixture()
    const { session } = f.agent
    const worktree = join(f.root, 'worktree')
    await mkdir(worktree)
    f.ctx.workingDirectory.setEnvProfile(session, SHOP)
    f.ctx.workingDirectory.setEnvironment(session, { id: 'build', cwd: '/srv/app' })

    await f.ctx.workingDirectory.set(f.agent, worktree)
    expect(f.ctx.workingDirectory.envProfile(session)).toEqual(SHOP)
    expect(f.ctx.workingDirectory.environment(session)).toBeUndefined()
    await rm(worktree, { recursive: true })
    await expect(f.ctx.workingDirectory.ensure(f.agent)).resolves.toBe(f.root)
    expect(f.changes()).toEqual([
      { cwd: f.root, envProfile: SHOP },
      { cwd: f.root, environment: { id: 'build', cwd: '/srv/app' }, envProfile: SHOP },
      { cwd: worktree, envProfile: SHOP },
      { cwd: f.root, envProfile: SHOP },
    ])
  })

  it('keeps the directory and the environment when a tool environment is selected, and the selection when the environment changes', async () => {
    await using f = await fixture()
    const { session } = f.agent
    const worktree = join(f.root, 'worktree')
    await mkdir(worktree)
    await f.ctx.workingDirectory.set(f.agent, worktree)
    f.ctx.workingDirectory.setEnvProfile(session, SHOP)
    const build = { id: 'build', cwd: '/srv/app' }

    f.ctx.workingDirectory.setEnvironment(session, build)
    f.ctx.workingDirectory.setEnvironment(session, { ...build })
    f.ctx.workingDirectory.setEnvProfile(session, { id: SHOP.id, additionalRoots: [] })
    expect(f.ctx.workingDirectory.environment(session)).toEqual(build)
    f.ctx.workingDirectory.setEnvironment(session, { id: 'build', cwd: '/srv/other' })
    f.ctx.workingDirectory.setEnvironment(session, undefined)
    f.ctx.workingDirectory.setEnvironment(session, undefined)
    expect(f.ctx.workingDirectory.get(session)).toBe(worktree)
    expect(f.changes().slice(2)).toEqual([
      { cwd: worktree, environment: build, envProfile: SHOP },
      { cwd: worktree, environment: build, envProfile: { id: SHOP.id, additionalRoots: [] } },
      { cwd: worktree, environment: { id: 'build', cwd: '/srv/other' }, envProfile: { id: SHOP.id, additionalRoots: [] } },
      { cwd: worktree, envProfile: { id: SHOP.id, additionalRoots: [] } },
    ])
  })

  it('reads a log whose event names no environment as following none', async () => {
    await using f = await fixture()
    const { session } = f.agent
    f.ctx.workingDirectory.setEnvProfile(session, SHOP)
    // A writer that does not know the field, such as an earlier release, states only what it knows.
    session.append('workspace-root/change', { cwd: f.root })
    expect(f.ctx.workingDirectory.envProfile(session)).toBeUndefined()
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
      ctx.workingDirectory.setEnvProfile(session, { id: SHOP.id, additionalRoots: ['/code/shop-api'] })
      const middle = checkpointRowsOf(ctx, session)
      ctx.workingDirectory.setEnvProfile(session, SHOP)
      const events = session.snapshotEvents()

      const replayed = await createLiveSession(ctx, { id: brandString<SessionId>('replayed'), meta: { cwd: '/local' }, seed: events })
      expect(ctx.workingDirectory.envProfile(replayed)).toEqual(SHOP)
      const source = { header: session.header, events, inheritedEventCount: SessionLogOffset(0), eventState: 'shared-frozen' as const }
      expect(restoreCheckpoint(ctx, middle, source).checkpoint.envProfile!.val).toEqual(SHOP)
      // Rows taken before any record fold the whole suffix from "follows none".
      expect(restoreCheckpoint(ctx, before, source).checkpoint.envProfile!.val).toEqual(SHOP)
      expect(checkpointRowsOf(ctx, session).envProfile!.val).toEqual(SHOP)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('other directories in the model context', () => {
  it('lists registered directories after the current one, once each, in registration order, for that Session only', async () => {
    await using f = await fixture()
    const { session } = f.agent
    const sibling = await f.harness.create(brandString<SessionId>('sibling'), {}, { cwd: f.root })
    const current = `Current working directory: ${JSON.stringify(f.root)}.`
    expect(await f.context()).toBe(current)

    const api = f.ctx.workingDirectory.registerOtherDirectory(session, '/code/shop-api')
    const wiki = f.ctx.workingDirectory.registerOtherDirectory(session, '/docs/wiki')
    const again = f.ctx.workingDirectory.registerOtherDirectory(session, '/code/shop-api')
    expect(await f.context()).toBe(`${current} Other directories of this session: ["/code/shop-api","/docs/wiki"].`)
    expect(await f.context(sibling)).toBe(current)

    // A directory stays listed while another registration names it.
    api()
    expect(await f.context()).toBe(`${current} Other directories of this session: ["/docs/wiki","/code/shop-api"].`)
    again()
    wiki()
    wiki()
    expect(await f.context()).toBe(current)
  })

  it('stops listing the directories a plugin registered when that plugin unloads', async () => {
    await using f = await fixture()
    const plugin = await f.ctx.plugin({
      inject: ['workingDirectory'],
      apply: (ctx: Context) => { ctx.workingDirectory.registerOtherDirectory(f.agent.session, '/code/shop-api') },
    })
    expect(await f.context()).toContain('Other directories of this session: ["/code/shop-api"].')
    await plugin.dispose()
    expect(await f.context()).not.toContain('Other directories of this session')
  })
})
