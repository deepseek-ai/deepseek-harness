/** Recovery of the per-Session selection from the `host` of `workspace-root/change` events. */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { buildForkSeed, SessionLogOffset, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore, { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { checkpointRowsOf, createLiveSession, MemorySessionDataService, restoreCheckpoint } from '@deepseek-ai/dsh-agent-loop-testkit'
import type {} from '@deepseek-ai/dsh-experimental-worktree'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** A record of another plugin, which the selection ignores. */
    'plugin:tool-exec-host-test/other': { readonly note: string }
  }
}
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { ExecHostSelection } from '../src/selection.ts'

async function setup(): Promise<{ ctx: Context; session: Session }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(LocalFileSystem, { cwd: '/local' })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: '/local' })
  return { ctx, session: await createLiveSession(ctx, { id: brandString<SessionId>('tool-exec-host-selection') }) }
}

/** The data of every `workspace-root/change` in a Session's log, in order. */
const rootChanges = (session: Session) => session.snapshotEvents().flatMap(event => event.type === 'workspace-root/change' ? [event.data] : [])

describe('exec host selection', () => {
  it('starts local and follows selections, keeping the last directory of each execution host and the local directory', async () => {
    const { ctx, session } = await setup()
    const selection = await ExecHostSelection.register(ctx)
    expect(selection.current(session)).toBeUndefined()
    expect(selection.selected(session)).toBeUndefined()
    expect(selection.cwd(session, 'build')).toBeUndefined()
    // A local directory move while the local host is selected changes nothing.
    const before = checkpointRowsOf(ctx, session).toolExecHost!.val
    session.append('workspace-root/change', { cwd: '/local' })
    expect(checkpointRowsOf(ctx, session).toolExecHost!.val).toEqual(before)
    selection.select(session, { host: 'build', cwd: '/srv/a' })
    selection.select(session, { host: 'test', cwd: '/srv/t' })
    expect(selection.selected(session)).toEqual({ id: 'test', cwd: '/srv/t' })
    selection.select(session, undefined)
    expect(selection.current(session)).toBeUndefined()
    expect(selection.cwd(session, 'build')).toBe('/srv/a')
    expect(selection.cwd(session, 'test')).toBe('/srv/t')
    expect(selection.cwd(session, 'toString')).toBeUndefined()
    selection.select(session, { host: 'build', cwd: '/srv/b' })
    expect(selection.current(session)).toBe('build')
    expect(selection.cwd(session, 'build')).toBe('/srv/b')
    // A move of the local directory, which carries no host, selects the local host.
    session.append('workspace-root/change', { cwd: '/elsewhere' })
    expect(selection.current(session)).toBeUndefined()
    expect(selection.cwd(session, 'build')).toBe('/srv/b')
    expect(session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data)).toEqual([
      { cwd: '/local' },
      { cwd: '/local', host: { id: 'build', cwd: '/srv/a' } },
      { cwd: '/local', host: { id: 'test', cwd: '/srv/t' } },
      { cwd: '/local' },
      { cwd: '/local', host: { id: 'build', cwd: '/srv/b' } },
      { cwd: '/elsewhere' },
    ])
    await ctx.fiber.dispose()
  })

  it('recovers the same state, including worktree use, from the log, from a checkpoint plus the following events, and in a fork', async () => {
    const { ctx, session } = await setup()
    session.append('workspace-root/change', { cwd: '/local', host: { id: 'build', cwd: '/srv/a' } })
    session.append('turn/start', { turn: 1 })
    // Registration after the events folds the existing log.
    const selection = await ExecHostSelection.register(ctx)
    expect(selection.current(session)).toBe('build')
    const middle = checkpointRowsOf(ctx, session)
    session.append('workspace-root/change', { cwd: '/local' })
    session.append('workspace-root/change', { cwd: '/local', host: { id: 'test', cwd: '/srv/t' } })
    expect(selection.worktreeUsed(session)).toBe(false)
    appendPluginRecord(session, 'plugin:tool-exec-host-test/other', { note: 'unrelated' })
    expect(selection.worktreeUsed(session)).toBe(false)
    appendPluginRecord(session, 'plugin:worktree/entered', { path: '/checkouts/a', repositoryRoot: '/local' })
    appendPluginRecord(session, 'plugin:worktree/created', { path: '/checkouts/b', branch: 'b', baseCommit: 'c', repositoryRoot: '/local' })
    const events = session.snapshotEvents()
    // The middle rows seed the replay, so only the events after them fold on top.
    const restored = restoreCheckpoint(ctx, middle, {
      header: session.header, events, inheritedEventCount: SessionLogOffset(0), eventState: 'shared-frozen',
    })
    const expected = { cwds: { build: '/srv/a', test: '/srv/t' }, worktreeUsed: true }
    expect(restored.checkpoint.toolExecHost!.val).toEqual(checkpointRowsOf(ctx, session).toolExecHost!.val)
    expect(restored.checkpoint.toolExecHost!.val).toEqual(expected)
    const cut = events.at(-1)!.seq
    const fork = await createLiveSession(ctx, {
      id: brandString<SessionId>('selection-fork'),
      seed: buildForkSeed(events, cut),
      inheritedEventCount: SessionLogOffset(cut + 1),
      meta: { ...session.header.cwd === undefined ? {} : { cwd: session.header.cwd }, isSeeded: true },
    })
    expect(selection.selected(fork)).toEqual({ id: 'test', cwd: '/srv/t' })
    expect(selection.cwd(fork, 'build')).toBe('/srv/a')
    expect(selection.worktreeUsed(fork)).toBe(true)
    await ctx.fiber.dispose()
  })

  it('agrees with the working-directory selection for the selected host across a mixed sequence', async () => {
    const { ctx, session } = await setup()
    const selection = await ExecHostSelection.register(ctx)
    selection.select(session, { host: 'a', cwd: '/a/1' })
    expect(selection.cwd(session, 'a')).toBe(ctx.workingDirectory.host(session)?.cwd)
    selection.select(session, { host: 'b', cwd: '/b/1' })
    // The map also answers for a host that is no longer selected, and the selected host answers for both.
    expect(selection.cwd(session, 'a')).toBe('/a/1')
    expect(selection.cwd(session, 'b')).toBe('/b/1')
    expect(selection.cwd(session, 'b')).toBe(ctx.workingDirectory.host(session)?.cwd)
    selection.select(session, { host: 'a', cwd: '/a/2' })
    expect(selection.cwd(session, 'a')).toBe('/a/2')
    expect(selection.cwd(session, 'a')).toBe(ctx.workingDirectory.host(session)?.cwd)
    expect(selection.cwd(session, 'b')).toBe('/b/1')
    session.append('workspace-root/change', { cwd: '/elsewhere' })
    expect(ctx.workingDirectory.host(session)).toBeUndefined()
    expect(selection.cwd(session, 'a')).toBe('/a/2')
    expect(selection.cwd(session, 'b')).toBe('/b/1')
    await ctx.fiber.dispose()
  })

  it('keeps the saved environment the Session follows when it selects a host and when it returns to the local one', async () => {
    const { ctx, session } = await setup()
    const selection = await ExecHostSelection.register(ctx)
    const environment = { id: 'env-a', additionalRoots: ['/x', '/y'] }
    ctx.workingDirectory.setEnvironment(session, environment)
    selection.select(session, { host: 'build', cwd: '/srv/a' })
    expect(selection.selected(session)).toEqual({ id: 'build', cwd: '/srv/a' })
    expect(ctx.workingDirectory.environment(session)).toEqual(environment)
    selection.select(session, undefined)
    expect(selection.selected(session)).toBeUndefined()
    expect(ctx.workingDirectory.environment(session)).toEqual(environment)
    expect(rootChanges(session)).toEqual([
      { cwd: '/local', environment },
      { cwd: '/local', host: { id: 'build', cwd: '/srv/a' }, environment },
      { cwd: '/local', environment },
    ])
    await ctx.fiber.dispose()
  })

  it('records one event when the same host and directory, or the local host, is selected twice', async () => {
    const { ctx, session } = await setup()
    const selection = await ExecHostSelection.register(ctx)
    selection.select(session, undefined)
    expect(rootChanges(session)).toEqual([])
    selection.select(session, { host: 'build', cwd: '/srv/a' })
    selection.select(session, { host: 'build', cwd: '/srv/a' })
    expect(rootChanges(session)).toEqual([{ cwd: '/local', host: { id: 'build', cwd: '/srv/a' } }])
    // Another directory of the same host is another selection.
    selection.select(session, { host: 'build', cwd: '/srv/b' })
    selection.select(session, undefined)
    selection.select(session, undefined)
    expect(rootChanges(session)).toEqual([
      { cwd: '/local', host: { id: 'build', cwd: '/srv/a' } },
      { cwd: '/local', host: { id: 'build', cwd: '/srv/b' } },
      { cwd: '/local' },
    ])
    await ctx.fiber.dispose()
  })

  it('refuses to record a selection for a Session that used the worktree plugin', async () => {
    const { ctx, session } = await setup()
    const selection = await ExecHostSelection.register(ctx)
    appendPluginRecord(session, 'plugin:worktree/entered', { path: '/checkouts/a', repositoryRoot: '/local' })
    expect(() => { selection.select(session, { host: 'a', cwd: '/a' }) })
      .toThrow('This Session has used the worktree plugin and cannot switch hosts')
    expect(() => { selection.select(session, undefined) }).toThrow('cannot switch hosts')
    expect(selection.selected(session)).toBeUndefined()
    expect(session.snapshotEvents().filter(event => event.type === 'workspace-root/change')).toEqual([])
    await ctx.fiber.dispose()
  })
})
