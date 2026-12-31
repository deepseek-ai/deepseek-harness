import { resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { FsTarget, FsTargetKey } from '@deepseek-ai/dsh-fs'
import { SESSION_FORMAT_VERSION, type SessionId, type SessionHeader, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SessionObservationReader } from '@deepseek-ai/dsh-session-query/src/observation.ts'
import SessionStore from '@deepseek-ai/dsh-session-store'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { describe, expect, it, vi } from 'vitest'
import { z as zod } from 'zod'
import WorkspaceFiles from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { authorizeLocation, resolveWorkspaceFileScope } from '../src/scope-auth.ts'
import { failureOf } from './harness.ts'

const CAPS = {
  maxBytes: 1024,
  maxFileBytes: 1024,
  maxLines: 100,
  maxEntries: 100,
  search: { maxResults: 100, maxEntries: 1000, graceMs: 3000, timeoutMs: 30000, stderrMaxBytes: 65536 },
}

function header(id: SessionId, cwd?: string): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt: 1,
    isSeeded: false,
    origin: 'subagent',
    ...cwd === undefined ? {} : { cwd },
  }
}

describe('Workspace Files scope lookup', () => {
  it('resolves live and cold local scopes using recorded workingDirectory over header cwd', async () => {
    const liveId = brandString<SessionId>('live-relocated')
    const coldId = brandString<SessionId>('cold-relocated')
    const plainId = brandString<SessionId>('cold-plain')
    const liveRoot = resolve('live-workspace')
    const liveWorktree = resolve('live-workspace', '.agents', 'worktrees', 'topic')
    const coldRoot = resolve('cold-workspace')
    const coldWorktree = resolve('elsewhere', 'cold-topic')
    const stat = vi.fn(async (id: SessionId) => {
      if (id === coldId) return { header: header(coldId, coldRoot), eventCount: 5 }
      if (id === plainId) return { header: header(plainId, coldRoot), eventCount: 2 }
      return undefined
    })
    const cachedSnapshot = vi.fn((meta: SessionHeader) => {
      if (meta.id === coldId) {
        return { asOfSeq: SessionSeq(4), values: { workingDirectory: coldWorktree, workingDirectoryHost: null }, meta: {} }
      }
      if (meta.id === plainId) {
        return { asOfSeq: SessionSeq(1), values: { workingDirectory: null, workingDirectoryHost: null }, meta: {} }
      }
      return undefined
    })
    const ctx = new Context()
    ctx.provide('fs', {} as never)
    const resolvePolicy = vi.fn(() => ({ mode: 'workspace-write', workspaceRoot: liveWorktree }))
    ctx.provide('sandboxPolicy', { workspaceRoot: resolve('fallback-workspace'), resolve: resolvePolicy } as never)
    ctx.provide('sessionPersistence', { stat } as never)
    const sessions = ctx.use(SessionStore)
    await sessions
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    vi.spyOn(ctx.sessionProjections, 'getProjectionsFromCache').mockImplementation(cachedSnapshot)
    const typert = ctx.use(TypertRegistry)
    await typert
    const workspaceFiles = ctx.use(WorkspaceFiles, CAPS)
    await workspaceFiles
    try {
      const live = await createLiveSession(ctx, { id: liveId, meta: { cwd: liveRoot, origin: 'subagent' } })
      await expect(ctx.workspaceFiles.scopeOf(liveId)).resolves.toEqual({
        sessionId: liveId,
        roots: [{ host: { kind: 'local' }, rootDir: liveWorktree }],
      })
      expect(resolvePolicy).toHaveBeenCalledWith({ session: live })

      await expect(ctx.workspaceFiles.scopeOf(coldId)).resolves.toEqual({
        sessionId: coldId,
        roots: [{ host: { kind: 'local' }, rootDir: coldWorktree }],
      })
      await expect(ctx.workspaceFiles.scopeOf(plainId)).resolves.toEqual({
        sessionId: plainId,
        roots: [{ host: { kind: 'local' }, rootDir: coldRoot }],
      })

      expect(cachedSnapshot).toHaveBeenCalledWith(expect.objectContaining({ id: coldId }), ['workingDirectory', 'workingDirectoryHost'])

      const lookup = ctx.typert.lookups.get('workspaceFileScope')
      if (lookup === undefined) throw new Error('workspace lookup did not register')
      await expect(lookup.resolve(liveId)).resolves.toEqual({
        sessionId: liveId,
        roots: [{ host: { kind: 'local' }, rootDir: liveWorktree }],
      })
    } finally {
      await workspaceFiles.dispose()
      await sessions.dispose()
      await typert.dispose()
    }
  })

  it('registers the single lookup with SessionId wire type, resolves live/cold sessions, and cleans up on dispose', async () => {
    const liveId = brandString<SessionId>('live-subagent')
    const coldId = brandString<SessionId>('cold-subagent')
    const fallbackId = brandString<SessionId>('cold-without-cwd')
    const liveFallbackId = brandString<SessionId>('live-without-cwd')
    const missingId = brandString<SessionId>('missing')
    const liveRoot = resolve('live-workspace')
    const coldRoot = resolve('cold-workspace')
    const fallbackRoot = resolve('fallback-workspace')
    const stat = vi.fn(async (id: SessionId) => {
      if (id === coldId) return { header: header(coldId, coldRoot), eventCount: 0 }
      if (id === fallbackId) return { header: header(fallbackId), eventCount: 0 }
      return undefined
    })
    const ctx = new Context()
    ctx.provide('fs', {} as never)
    const resolvePolicy = ({ session }: { session: { header: SessionHeader } }) => ({ mode: 'read-only', workspaceRoot: session.header.cwd ?? fallbackRoot })
    ctx.provide('sandboxPolicy', { workspaceRoot: fallbackRoot, resolve: resolvePolicy } as never)
    ctx.provide('sessionPersistence', { stat } as never)
    const sessions = ctx.use(SessionStore)
    await sessions
    await ctx.use(MemorySessionDataService)
    const typert = ctx.use(TypertRegistry)
    await typert
    const workspaceFiles = ctx.use(WorkspaceFiles, CAPS)
    await workspaceFiles

    try {
      await createLiveSession(ctx, { id: liveId, meta: { cwd: liveRoot, origin: 'subagent' } })
      await createLiveSession(ctx, { id: liveFallbackId, meta: { origin: 'subagent' } })
      expect(ctx.get('agents')).toBeUndefined()

      const lookup = ctx.typert.lookups.get('workspaceFileScope')
      expect(lookup).toMatchObject({
        parameter: 'workspaceFileScope',
        wire: 'workspaceFileScopeId',
        resource: 'session',
        hostTypeSymbol: '@deepseek-ai/dsh-api-workspace-files#WorkspaceFileScope',
        wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId',
      })
      if (lookup === undefined) throw new Error('workspace lookup did not register')

      await expect(lookup.resolve(liveId)).resolves.toEqual({
        sessionId: liveId,
        roots: [{ host: { kind: 'local' }, rootDir: liveRoot }],
      })
      await expect(lookup.resolve(liveFallbackId)).resolves.toEqual({
        sessionId: liveFallbackId,
        roots: [{ host: { kind: 'local' }, rootDir: fallbackRoot }],
      })
      expect(stat).not.toHaveBeenCalled()

      const signal = new AbortController().signal
      await expect(ctx.workspaceFiles.scopeOf(coldId, signal)).resolves.toEqual({
        sessionId: coldId,
        roots: [{ host: { kind: 'local' }, rootDir: coldRoot }],
      })
      expect(stat).toHaveBeenLastCalledWith(coldId, { signal })
      await expect(lookup.resolve(fallbackId)).resolves.toEqual({
        sessionId: fallbackId,
        roots: [{ host: { kind: 'local' }, rootDir: fallbackRoot }],
      })
      await expect(lookup.resolve(missingId)).resolves.toBeUndefined()

      await workspaceFiles.dispose()
      expect(ctx.typert.lookups.get('workspaceFileScope')).toBeUndefined()
    } finally {
      await workspaceFiles.dispose()
      await sessions.dispose()
      await typert.dispose()
    }
  })

  it('resolves remote exec-host sessions and rejects mismatched hostId or unverified cold sessions', async () => {
    const liveRemoteId = brandString<SessionId>('live-remote')
    const coldUnverifiedId = brandString<SessionId>('cold-unverified')
    const coldRemoteId = brandString<SessionId>('cold-remote')
    const ctx = new Context()
    ctx.provide('fs', {} as never)
    ctx.provide('sandboxPolicy', { workspaceRoot: resolve('fallback'), resolve: () => ({ mode: 'read-only', workspaceRoot: resolve('fallback') }) } as never)
    ctx.provide('workingDirectory', {
      host: (session: { id: SessionId }) => session.id === liveRemoteId ? { id: 'dev-01', cwd: '/srv/app' } : undefined,
      cwd: (session: { id: SessionId }) => session.id === liveRemoteId ? '/srv/app' : resolve('fallback'),
    } as never)
    ctx.provide('sessionPersistence', {
      stat: vi.fn(async (id: SessionId) => {
        if (id === coldUnverifiedId) return { header: header(coldUnverifiedId, '/srv/unknown') }
        if (id === coldRemoteId) return { header: header(coldRemoteId, '/srv/remote'), eventCount: 3 }
        return undefined
      }),
    } as never)
    const sessions = ctx.use(SessionStore)
    await sessions
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    vi.spyOn(ctx.sessionProjections, 'getProjectionsFromCache').mockImplementation((meta) => {
      if (meta.id === coldRemoteId) {
        return {
          asOfSeq: SessionSeq(2),
          values: { workingDirectory: '/srv/remote', workingDirectoryHost: { id: 'dev-02', cwd: '/srv/remote' } as never },
          meta: {},
        }
      }
      return undefined
    })
    const typert = ctx.use(TypertRegistry)
    await typert
    const workspaceFiles = ctx.use(WorkspaceFiles, CAPS)
    await workspaceFiles

    try {
      await createLiveSession(ctx, { id: liveRemoteId, meta: { cwd: '/srv/app', origin: 'subagent' } })
      const liveScope = await ctx.workspaceFiles.scopeOf(liveRemoteId)
      expect(liveScope).toEqual({
        sessionId: liveRemoteId,
        roots: [{ host: { kind: 'exec-host', id: 'dev-01' }, rootDir: '/srv/app' }],
      })

      // Authorizing matching host succeeds; requesting local or wrong host fails closed.
      expect(authorizeLocation(liveScope!, { hostId: 'dev-01', path: '/srv/app' })).toEqual({ kind: 'exec-host', id: 'dev-01' })
      expect(() => authorizeLocation(liveScope!, { path: '/srv/app' })).toThrow(/Local host is not authorized/)
      expect(() => authorizeLocation(liveScope!, { hostId: 'dev-99', path: '/srv/app' })).toThrow(/Execution host "dev-99" is not authorized/)

      // Cold session with verified remote projection resolves its remote binding.
      const coldScope = await ctx.workspaceFiles.scopeOf(coldRemoteId)
      expect(coldScope).toEqual({
        sessionId: coldRemoteId,
        roots: [{ host: { kind: 'exec-host', id: 'dev-02' }, rootDir: '/srv/remote' }],
      })
      expect(() => authorizeLocation(coldScope!, { path: '/srv/remote' })).toThrow(/Local host is not authorized/)

      // Cold session with no cached projection when sessionProjections is present fails closed.
      expect((await failureOf(ctx.workspaceFiles.scopeOf(coldUnverifiedId))).code)
        .toBe('workspace-file/host-unavailable')
    } finally {
      await workspaceFiles.dispose()
      await sessions.dispose()
      await typert.dispose()
    }
  })

  it('reuses a revision-checked JSONL observation and refuses unverified authority', async () => {
    const replayId = brandString<SessionId>('cold-jsonl-replay')
    const staleMissingServiceId = brandString<SessionId>('cold-no-projections')
    const liveNoWdId = brandString<SessionId>('live-no-wd')
    const localRoot = resolve('jsonl-local')
    const ctx = new Context()
    ctx.provide('fs', {} as never)
    ctx.provide('sandboxPolicy', { workspaceRoot: localRoot, resolve: () => ({ mode: 'read-only', workspaceRoot: localRoot }) } as never)
    let revision = 'one'
    ctx.provide('sessionPersistence', {
      identity: Symbol('store'),
      stat: vi.fn(async (id: SessionId) => {
        // JSONL persistence omits eventCount on stat.
        if (id === replayId) return { header: header(replayId, localRoot), revision }
        return undefined
      }),
    } as never)
    const sessions = ctx.use(SessionStore)
    await sessions
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    const reader = new SessionObservationReader(ctx)
    ctx.provide('sessionQuery', { observeSession: reader.read.bind(reader) } as never)
    // Register projections matching WorkingDirectoryService so replay computes both keys.
    const dirSchema = zod.string().nullable()
    const hostSchema = zod.object({ id: zod.string().min(1), cwd: zod.string() }).nullable()
    await ctx.sessionProjections.register({
      key: 'workingDirectory',
      stateVersion: 1,
      stateSchema: dirSchema,
      init: () => null,
      apply: (state, event) => event.type === 'workspace-root/change' ? event.data.cwd : state,
      wire: { viewSchema: dirSchema, view: state => state },
    })
    await ctx.sessionProjections.register({
      key: 'workingDirectoryHost',
      stateVersion: 1,
      stateSchema: hostSchema,
      init: () => null,
      apply: (state, event) => event.type === 'workspace-root/change' ? (event.data.host ?? null) : state,
      wire: { viewSchema: hostSchema, view: state => state },
    })
    // Stale cache claims local, while persisted sessionData moved to remote dev-03.
    vi.spyOn(ctx.sessionProjections, 'getProjectionsFromCache').mockReturnValue({
      asOfSeq: SessionSeq(0),
      values: { workingDirectory: localRoot, workingDirectoryHost: null },
      meta: {},
    })
    const created = await ctx.sessionData.create(header(replayId, localRoot))
    created.append([{
      seq: SessionSeq(0),
      type: 'workspace-root/change',
      time: 1,
      data: { cwd: localRoot, host: { id: 'dev-03', cwd: '/srv/replayed' } },
    }])
    expect(ctx.sessionProjections.getProjections(created, ['workingDirectory', 'workingDirectoryHost']).values).toEqual({
      workingDirectory: localRoot,
      workingDirectoryHost: { id: 'dev-03', cwd: '/srv/replayed' },
    })
    const openSpy = vi.spyOn(ctx.sessionData, 'open').mockResolvedValue(created)
    const typert = ctx.use(TypertRegistry)
    await typert
    const workspaceFiles = ctx.use(WorkspaceFiles, CAPS)
    await workspaceFiles

    try {
      const replayed = await ctx.workspaceFiles.scopeOf(replayId)
      expect(replayed).toEqual({
        sessionId: replayId,
        roots: [{ host: { kind: 'exec-host', id: 'dev-03' }, rootDir: '/srv/replayed' }],
      })
      expect(openSpy).toHaveBeenCalledWith(replayId, { mode: 'read' })

      // Cached observation is reused while revision is unchanged.
      await expect(ctx.workspaceFiles.scopeOf(replayId)).resolves.toEqual(replayed)
      expect(openSpy).toHaveBeenCalledTimes(1)
      revision = 'two'
      await expect(ctx.workspaceFiles.scopeOf(replayId)).resolves.toEqual(replayed)
      expect(openSpy).toHaveBeenCalledTimes(2)

      // Live session with events and no workingDirectory service fails closed instead of implying local.
      const liveWithEvents = await createLiveSession(ctx, { id: liveNoWdId, meta: { cwd: localRoot, origin: 'subagent' } })
      liveWithEvents.append('workspace-root/change', { cwd: localRoot, host: { id: 'dev-03', cwd: '/srv/replayed' } })
      expect((await failureOf(ctx.workspaceFiles.scopeOf(liveNoWdId))).code)
        .toBe('workspace-file/host-unavailable')
    } finally {
      await workspaceFiles.dispose()
      await sessions.dispose()
      await typert.dispose()
    }

    // Separate context without sessionProjections: cold session with omitted eventCount fails closed.
    const bareCtx = new Context()
    bareCtx.provide('fs', {} as never)
    bareCtx.provide('sessions', { get: () => undefined } as never)
    bareCtx.provide('sandboxPolicy', { workspaceRoot: localRoot, resolve: () => ({ mode: 'read-only', workspaceRoot: localRoot }) } as never)
    bareCtx.provide('sessionPersistence', {
      stat: vi.fn(async (id: SessionId) => id === staleMissingServiceId ? { header: header(id, localRoot) } : undefined),
    } as never)
    const bareTypert = bareCtx.use(TypertRegistry)
    await bareTypert
    const bareFiles = bareCtx.use(WorkspaceFiles, CAPS)
    await bareFiles
    try {
      expect((await failureOf(bareCtx.workspaceFiles.scopeOf(staleMissingServiceId))).code)
        .toBe('workspace-file/host-unavailable')
    } finally {
      await bareFiles.dispose()
      await bareTypert.dispose()
    }
  })
})

it('validates hostId and path coordinates in file mode', () => {
  const sessionId = brandString<SessionId>('multi-host')
  const scope = {
    sessionId,
    roots: [
      { host: { kind: 'local' as const }, rootDir: '/local/a' },
      { host: { kind: 'local' as const }, rootDir: '/local/b' },
      { host: { kind: 'exec-host' as const, id: 'dev-01' }, rootDir: '/srv/orders' },
    ],
  }
  expect(authorizeLocation(scope, { path: '/local/a/sub' })).toEqual({ kind: 'local' })
  expect(authorizeLocation(scope, { hostId: 'dev-01', path: '/srv/orders/api' })).toEqual({ kind: 'exec-host', id: 'dev-01' })
  expect(authorizeLocation(scope, { path: 'C:\\work' })).toEqual({ kind: 'local' })
  expect(authorizeLocation(scope, { path: '\\\\server\\share' })).toEqual({ kind: 'local' })
  for (const hostId of ['', 'a\0b']) {
    expect(() => authorizeLocation(scope, { hostId, path: '/srv/orders' })).toThrow(/hostId must be a non-empty string/)
  }
  for (const path of ['', 'relative', '/bad\0path']) {
    expect(() => authorizeLocation(scope, { path })).toThrow(/path must be an absolute path/)
  }
  expect(() => authorizeLocation(scope, { path: 'relative' }, 'baseFile')).toThrow(/baseFile must be an absolute path/)
  expect(() => authorizeLocation(scope, { hostId: 'dev-99', path: '/srv/orders' }))
    .toThrow(/Execution host "dev-99" is not authorized/)
})

it('confines directory targets to the most specific matching root regardless of root order', async () => {
  const sessionId = brandString<SessionId>('nested-roots')
  const signal = new AbortController().signal
  const makeTarget = (key: string, displayPath = key): FsTarget => ({ targetKey: brandString<FsTargetKey>(key), displayPath })
  const targets = new Map<string, FsTarget>([
    ['/work', makeTarget('/work')],
    ['/work/packages/api', makeTarget('/work/packages/api')],
    ['/work/packages/api/src', makeTarget('/work/packages/api/src')],
    ['/work/escape/nested', makeTarget('/outside/nested', '/work/escape/nested')],
    ['/outside/nested', makeTarget('/outside/nested')],
    ['/srv/orders', makeTarget('/srv/orders')],
  ])
  const fs = {
    resolve: vi.fn(async (path: string) => targets.get(path) ?? makeTarget(path)),
    processPath: (target: FsTarget) => target.targetKey,
  }
  const outerFirst = {
    sessionId,
    roots: [
      { host: { kind: 'local' as const }, rootDir: '/work' },
      { host: { kind: 'local' as const }, rootDir: '/work/packages/api' },
      { host: { kind: 'exec-host' as const, id: 'dev-01' }, rootDir: '/srv/orders' },
    ],
  }
  const innerFirst = {
    sessionId,
    roots: [
      { host: { kind: 'local' as const }, rootDir: '/work/packages/api' },
      { host: { kind: 'local' as const }, rootDir: '/work' },
    ],
  }
  await expect(authorizeLocation(outerFirst, { path: '/work/packages/api/src' }, { fs, signal })).resolves.toEqual({
    host: { kind: 'local' },
    target: targets.get('/work/packages/api/src'),
    workspacePath: 'src',
  })
  await expect(authorizeLocation(innerFirst, { path: '/work/packages/api/src' }, { fs, signal })).resolves.toEqual({
    host: { kind: 'local' },
    target: targets.get('/work/packages/api/src'),
    workspacePath: 'src',
  })
  const linked = targets.get('/work/escape/nested')!
  fs.resolve.mockClear()
  await expect(authorizeLocation(outerFirst, { path: '/work/escape/nested' }, { fs, signal, target: linked })).resolves.toEqual({
    host: { kind: 'local' },
    target: linked,
    workspacePath: 'escape/nested',
  })
  expect(fs.resolve).toHaveBeenCalledTimes(2)
  expect(fs.resolve).not.toHaveBeenCalledWith('/work/escape/nested', expect.anything())
  await expect(authorizeLocation(outerFirst, { path: '/outside/nested' }, { fs, signal }))
    .rejects.toThrow(/outside the workspace/)
  await expect(authorizeLocation(outerFirst, { hostId: 'dev-01', path: '/work/packages/api/src' }, { fs, signal }))
    .rejects.toThrow(/outside the workspace/)
})

it('checks the observation cursor, falls back to the deployment root and refuses stale or failed observations', async () => {
  const ctx = new Context()
  const sessionId = brandString<SessionId>('stored')
  const meta = header(sessionId)
  ctx.provide('sessionPersistence', { stat: async () => ({ header: meta, eventCount: 2 }) } as never)
  ctx.provide('sandboxPolicy', { workspaceRoot: '/fallback' } as never)
  const dispose = vi.fn()
  const projections = { asOfSeq: 0, values: { workingDirectory: null, workingDirectoryHost: null }, meta: {} }
  const observeSession = vi.fn(async () => ({ header: meta, projections, cursor: 1, [Symbol.dispose]: dispose }))
  ctx.provide('sessionQuery', { observeSession } as never)
  await expect(resolveWorkspaceFileScope(ctx, sessionId)).rejects.toMatchObject({ code: 'workspace-file/host-unavailable' })
  projections.asOfSeq = 1
  await expect(resolveWorkspaceFileScope(ctx, sessionId)).resolves.toEqual({
    sessionId,
    roots: [{ host: { kind: 'local' }, rootDir: '/fallback' }],
  })
  expect(dispose).toHaveBeenCalledTimes(2)
  const error = new Error('unreadable')
  observeSession.mockRejectedValue(error)
  await expect(resolveWorkspaceFileScope(ctx, sessionId)).rejects.toMatchObject({ code: 'workspace-file/host-unavailable' })
  await expect(resolveWorkspaceFileScope(ctx, sessionId, AbortSignal.abort(error))).rejects.toBe(error)
})
