/** Native delivery actions resolve the viewed Session's current workspace files. */
import { mkdtemp, rm, readFile, writeFile, mkdir, realpath, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { WorkspaceFiles } from '@deepseek-ai/dsh-api-workspace-files'
import { Context } from '@deepseek-ai/cordis'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { SessionQueryError } from '@deepseek-ai/dsh-session-query'
import type { SessionEventReadRequest } from '@deepseek-ai/dsh-session-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerPresentOpen } from '../src/present-open.ts'
import { presentedFileUrl, PRESENT_OPEN_PATH } from '../src/presented.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
  vi.restoreAllMocks()
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-present-open-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'workspace')
  await mkdir(cwd)
  const file = { path: '日记模板.docx' }
  await writeFile(join(cwd, file.path), Uint8Array.of(80, 75, 0, 255))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  const session: { cwd?: string } = { cwd }
  await ctx.plugin(LocalFileSystem, { cwd })
  // The workspace scope asks the policy for a live Session's root; this one applies the header directory, then the deployment root.
  const resolvePolicy = ({ session: live }: { session: { header: { cwd?: string } } }) => ({ mode: 'read-only', workspaceRoot: live.header.cwd ?? cwd })
  ctx.provide('sandboxPolicy', { workspaceRoot: cwd, resolve: resolvePolicy } as never)
  await ctx.plugin({
    inject: ['fs', 'sandboxPolicy'],
    apply: (scope) => {
      new WorkspaceFiles(scope, {
        maxBytes: 1024,
        maxFileBytes: 1024,
        maxLines: 100,
        maxEntries: 100,
        search: { maxResults: 100, maxEntries: 1000, graceMs: 3000, timeoutMs: 30000, stderrMaxBytes: 65536 },
      })
    },
  })
  const readEvent = vi.fn(async (request: SessionEventReadRequest) => {
    if (request.sessionId !== 'owner') throw new SessionQueryError('missing', 'SESSION_QUERY_SESSION_NOT_FOUND')
    if (request.seq !== 7) throw new SessionQueryError('missing', 'SESSION_QUERY_EVENT_NOT_FOUND')
    return { session, target: { type: 'deliverables/presented', data: { turn: 1, callId: 'present-call', files: [file] } } as SessionEvent }
  })
  const dispose = vi.fn()
  const observeSession = vi.fn(async (_id: SessionId, _options: { signal: AbortSignal }) => ({
    header: session, cursor: 7, [Symbol.dispose]: dispose,
    projections: { asOfSeq: 7, values: { workingDirectory: null, workingDirectoryHost: null }, meta: {} },
  }))
  ctx.provide('sessionQuery', { readEvent, observeSession } as never)
  // Every viewed Session is live with that header, so the workspace scope reads its original project without an Agent.
  const live = vi.fn((id: SessionId): { id: SessionId; header: typeof session } | undefined => ({ id, header: session }))
  ctx.provide('sessions', { get: live } as never)
  ctx.provide('workingDirectory', { host: () => undefined } as never)
  const opener = vi.spyOn(ctx.desktopFiles, 'open').mockResolvedValue({ opened: true })
  const applications = vi.spyOn(ctx.desktopFiles, 'applications')
    .mockResolvedValue([{ id: 'player', name: 'Player', default: true, icon: null }])
  vi.spyOn(ctx.desktopFiles, 'hostDesktop').mockReturnValue({ name: 'desktop', available: true, fileManager: 'finder' })
  new ConnectionAuthentication(ctx)
  const connection = new HostConnectionService(ctx, [])
  const fiber = ctx.plugin({ inject: ['connection', 'sessionQuery', 'desktopFiles', 'workspaceFiles', 'fs', 'sandboxPolicy'], apply: registerPresentOpen })
  await fiber
  const handler = connection.createSharedFetchHandler('/api')
  const open = (query = '?sessionId=owner&seq=7&index=0', signal?: AbortSignal) => handler.fetch(new Request(
    `http://localhost${PRESENT_OPEN_PATH}${query}`, { method: 'POST', signal: signal ?? null },
  ), connection.browserPeer)
  return {
    browserPeer: connection.browserPeer, applications, root, cwd, ctx, fiber, file, session, readEvent, open, opener, handler,
    live, observeSession, dispose,
  }
}

describe('Presented workspace file native open route', () => {
  it('opens the source itself with current bytes and leaves it intact at disposal', async () => {
    const { browserPeer, cwd, open, file, fiber, opener, handler, ctx } = await fixture()
    const source = await realpath(join(cwd, file.path))
    expect(presentedFileUrl(brandString<SessionId>('owner'), 7, 0)).toBe('api/present.open?sessionId=owner&seq=7&index=0')
    expect((await handler.fetch(new Request(`http://localhost${PRESENT_OPEN_PATH}`), browserPeer)).status).toBe(400)
    expect((await handler.fetch(new Request('http://localhost/api/present.download?sessionId=owner&seq=7&index=0'), browserPeer)).status).toBe(404)
    for (const contents of ['current source', 'edited source']) {
      await writeFile(source, contents)
      const response = await open()
      expect(response.status).toBe(204)
      expect(response.headers.get('content-disposition')).toBeNull()
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(opener.mock.lastCall?.[0].path).toBe(source)
      expect(await readFile(opener.mock.lastCall![0].path, 'utf8')).toBe(contents)
    }
    expect(ctx.get('attachments')).toBeUndefined()
    await fiber.dispose()
    expect(await readFile(source, 'utf8')).toBe('edited source')
    expect((await open()).status).toBe(404)
  })

  it('resolves inherited declarations in the viewed fork workspace', async () => {
    const { root, file, readEvent, session, open, opener } = await fixture()
    const fork = join(root, 'fork')
    await mkdir(fork)
    await writeFile(join(fork, file.path), 'child source')
    session.cwd = fork
    readEvent.mockResolvedValueOnce({ session, target: { type: 'deliverables/presented', data: { turn: 1, callId: 'inherited', files: [file] } } as SessionEvent })
    expect((await open('?sessionId=fork&seq=7&index=0')).status).toBe(204)
    expect(opener.mock.lastCall?.[0].path).toBe(await realpath(join(fork, file.path)))
  })

  it.each(['', '?seq=7&index=0', '?sessionId=owner&index=0', '?sessionId=owner&seq=7',
    '?sessionId=owner&seq=-1&index=0', '?sessionId=owner&seq=7&index=0.1',
    '?sessionId=owner&seq=9007199254740992&index=0', '?sessionId=owner&seq=7&index=9007199254740992',
  ])('rejects invalid coordinates before reading: %s', async (query) => {
    const { open, readEvent } = await fixture()
    expect((await open(query)).status).toBe(400)
    expect(readEvent).not.toHaveBeenCalled()
  })

  it('refuses unrelated Sessions, absent events, and undeclared file indices', async () => {
    const { open, readEvent, session, opener } = await fixture()
    expect((await open('?sessionId=other&seq=7&index=0')).status).toBe(404)
    expect((await open('?sessionId=owner&seq=8&index=0')).status).toBe(404)
    expect((await open('?sessionId=owner&seq=7&index=1')).status).toBe(404)
    readEvent.mockResolvedValueOnce({ session, target: { type: 'turn/start' } as SessionEvent })
    expect((await open()).status).toBe(404)
    expect(opener).not.toHaveBeenCalled()
  })

  it.each([null, [], 'invalid', {}, { turn: 1, callId: 'call', files: null },
    { turn: 1, callId: 'call', files: [null] }, { turn: 1, callId: 'call', files: [{ path: '' }] },
    { turn: 1, callId: 'call', files: [{ path: 'a', description: 1 }] },
  ])('refuses malformed recorded delivery data: %j', async (data) => {
    const { open, readEvent, session, opener } = await fixture()
    readEvent.mockResolvedValueOnce({ session, target: { type: 'deliverables/presented', data } as unknown as SessionEvent })
    expect((await open()).status).toBe(404)
    expect(opener).not.toHaveBeenCalled()
  })

  it('reports removed files and directories without launching', async () => {
    const { cwd, file, open, opener } = await fixture()
    await unlink(join(cwd, file.path))
    expect((await open()).status).toBe(404)
    file.path = '.'
    expect((await open()).status).toBe(404)
    expect(opener).not.toHaveBeenCalled()
  })

  it('opens external regular files through absolute and relative paths but refuses final symlinks', async () => {
    const { root, cwd, file, open, opener } = await fixture()
    const outside = join(root, 'outside.txt')
    await writeFile(outside, 'outside')
    const source = join(cwd, file.path)
    await unlink(source)
    await symlink(outside, source)
    expect((await open()).status).toBe(404)
    expect(opener).not.toHaveBeenCalled()
    for (const path of ['../outside.txt', outside]) {
      file.path = path
      expect((await open()).status).toBe(204)
      expect(opener.mock.lastCall?.[0].path).toBe(await realpath(outside))
    }
  })

  it('reports query and launcher failures without leaking Host paths and allows retry', async () => {
    const { open, readEvent, opener } = await fixture()
    readEvent.mockRejectedValueOnce(new SessionQueryError('corrupt', 'SESSION_QUERY_CORRUPT_SESSION'))
    expect((await open()).status).toBe(500)
    opener.mockRejectedValueOnce(new Error('/private/host/path'))
    const response = await open()
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('/private/host/path')
    expect((await open()).status).toBe(204)
  })

  it('honors cancellation before lookup', async () => {
    const { open, readEvent } = await fixture()
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(open(undefined, controller.signal)).rejects.toThrow('cancelled')
    expect(readEvent).not.toHaveBeenCalled()
  })

  it('disposal aborts and awaits a pending native launch', async () => {
    const entered = Promise.withResolvers<undefined>()
    const aborted = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const { open, fiber, opener } = await fixture()
    opener.mockImplementation(async (_request, signal) => {
      signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
      entered.resolve(undefined)
      await release.promise
      signal.throwIfAborted()
      return { opened: true }
    })
    const request = open().catch((error: unknown) => error)
    await entered.promise
    let disposed = false
    const disposal = fiber.dispose().then(() => { disposed = true })
    await aborted.promise
    expect(disposed).toBe(false)
    release.resolve(undefined)
    await Promise.all([request, disposal])
  })
})


it('reports the serving desktop and reveals only an authorized declared source', async () => {
  const { browserPeer, cwd, file, open, opener, handler } = await fixture()
  const info = await handler.fetch(new Request('http://localhost/api/present.host'), browserPeer)
  expect(await info.json()).toEqual({ name: 'desktop', available: true, fileManager: 'finder' })
  expect((await open('?sessionId=owner&seq=7&index=0&action=reveal')).status).toBe(204)
  expect(opener).toHaveBeenCalledWith({ path: await realpath(join(cwd, file.path)), action: 'reveal' }, expect.any(AbortSignal))
  expect((await open('?sessionId=owner&seq=7&index=0&action=delete')).status).toBe(400)
  file.path = '..'
  expect((await open('?sessionId=owner&seq=7&index=0&action=reveal')).status).toBe(404)
  expect(opener).toHaveBeenCalledOnce()
})

it('refuses native actions when the configured Host desktop is unavailable', async () => {
  const { browserPeer, ctx, open, opener, handler } = await fixture()
  vi.spyOn(ctx.desktopFiles, 'hostDesktop').mockReturnValue({ name: 'desktop', available: false, fileManager: 'finder' })
  expect(await (await handler.fetch(new Request('http://localhost/api/present.host'), browserPeer)).json()).toMatchObject({ available: false })
  for (const action of ['open', 'reveal']) {
    expect((await open(`?sessionId=owner&seq=7&index=0&action=${action}`)).status).toBe(409)
  }
  expect(opener).not.toHaveBeenCalled()
})


it('refuses native opening without a matching Host mapping even when a same-name Host file exists', async () => {
  const { ctx, open, opener } = await fixture()
  const mapping = vi.spyOn(ctx.fs, 'processPathFromHostPath').mockReturnValue(undefined)
  expect((await open()).status).toBe(422)
  mapping.mockReturnValue('/another-filesystem/file')
  expect((await open()).status).toBe(422)
  expect(opener).not.toHaveBeenCalled()
})

it('opens a viewed child Session without activating an Agent', async () => {
  const { session, readEvent, open, opener } = await fixture()
  readEvent.mockResolvedValueOnce({ session, target: { type: 'deliverables/presented', data: { turn: 1, callId: 'child', files: [{ path: '日记模板.docx' }] } } as SessionEvent })
  expect((await open('?sessionId=child&seq=7&index=0')).status).toBe(204)
  expect(opener).toHaveBeenCalledOnce()
})

it('refuses a presented file whose Session is neither live nor stored once its event was read', async () => {
  const { session, readEvent, live, open, opener } = await fixture()
  readEvent.mockResolvedValueOnce({ session, target: { type: 'deliverables/presented', data: { turn: 1, callId: 'gone', files: [{ path: '日记模板.docx' }] } } as SessionEvent })
  live.mockReturnValueOnce(undefined)
  expect((await open('?sessionId=gone&seq=7&index=0')).status).toBe(404)
  expect(opener).not.toHaveBeenCalled()
})

it('resolves a relative declaration from the deployment root when the Session recorded no directory', async () => {
  const { session, cwd, file, open, opener } = await fixture()
  delete session.cwd
  expect((await open()).status).toBe(204)
  expect(opener.mock.lastCall?.[0].path).toBe(await realpath(join(cwd, file.path)))
})

it('queries handlers only after file authorization and forwards explicit application choices', async () => {
  const { browserPeer, handler, applications, opener, open, ctx } = await fixture()
  const url = 'http://localhost/api/present.open?sessionId=owner&seq=7&index=0'
  const response = await handler.fetch(new Request(url), browserPeer)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual([{ id: 'player', name: 'Player', default: true, icon: null }])
  expect(opener).not.toHaveBeenCalled()
  expect((await open('?sessionId=owner&seq=7&index=0&application=player')).status).toBe(204)
  expect(opener.mock.lastCall?.[0]).toMatchObject({ application: 'player' })
  expect((await handler.fetch(new Request(url.replace('index=0', 'index=999')), browserPeer)).status).toBe(404)
  vi.spyOn(ctx.fs, 'processPathFromHostPath').mockReturnValue(undefined)
  expect((await handler.fetch(new Request(url), browserPeer)).status).toBe(422)
  expect(applications).toHaveBeenCalledOnce()
})

it.each(['live', 'cold'])('uses the moved directory for a %s Session and releases each observation', async (source) => {
  const { root, ctx, readEvent, live, open, opener, file, dispose } = await fixture()
  const oldCheckout = join(root, 'old-checkout')
  const newCheckout = join(root, 'new-checkout')
  await mkdir(oldCheckout)
  await mkdir(newCheckout)
  await writeFile(join(oldCheckout, file.path), 'stale checkout file')
  await writeFile(join(newCheckout, file.path), 'current checkout file')

  const id = brandString<SessionId>('moved')
  const header = { id, cwd: oldCheckout }
  live.mockReturnValue(source === 'cold' ? undefined : { id, header })
  Object.assign(ctx.sandboxPolicy, { resolve: () => ({ mode: 'read-only', workspaceRoot: newCheckout }) })
  readEvent.mockResolvedValue({
    session: header,
    target: { type: 'deliverables/presented', data: { turn: 1, callId: 'moved', files: [file] } } as SessionEvent,
  })
  ctx.provide('sessionPersistence', { stat: async () => ({ header }) } as never)
  const observeSession = vi.fn(async (_id: SessionId, _options: { signal: AbortSignal }) => ({
    header, cursor: 7, [Symbol.dispose]: dispose,
    projections: { asOfSeq: 7, values: { workingDirectory: newCheckout, workingDirectoryHost: null }, meta: {} },
  }))
  Object.assign(ctx.sessionQuery, { observeSession })
  expect((await open(`?sessionId=${id}&seq=7&index=0`)).status).toBe(204)
  expect(opener.mock.lastCall?.[0].path).toBe(await realpath(join(newCheckout, file.path)))
  expect(observeSession).toHaveBeenCalledTimes(source === 'cold' ? 1 : 0)
  expect(dispose).toHaveBeenCalledTimes(source === 'cold' ? 1 : 0)
})

it('refuses a cold Session when the scope lookup cannot verify the host', async () => {
  const { ctx, live, open, opener, observeSession, session } = await fixture()
  live.mockReturnValue(undefined)
  ctx.provide('sessionPersistence', { stat: async () => ({ header: session }) } as never)
  observeSession.mockRejectedValueOnce(new Error('projection unavailable'))
  expect((await open()).status).toBe(409)
  expect(opener).not.toHaveBeenCalled()
})

it('refuses a remote lookup override before launching a local application', async () => {
  const { ctx, open, opener } = await fixture()
  const scope = vi.spyOn(ctx.workspaceFiles, 'scopeOf')
  scope.mockResolvedValueOnce({
    sessionId: 'owner' as SessionId,
    roots: [{ host: { kind: 'exec-host', id: 'build' }, rootDir: '/remote' }],
  })
  expect((await open()).status).toBe(409)
  scope.mockResolvedValueOnce(undefined)
  expect((await open()).status).toBe(404)
  expect(opener).not.toHaveBeenCalled()
})

it('resolves relative declarations only when the Session has a single local root', async () => {
  const { ctx, root, cwd, file, open, opener } = await fixture()
  const second = join(root, 'second')
  await mkdir(second)
  await writeFile(join(second, file.path), 'same name in another root')
  const local = (rootDir: string) => ({ host: { kind: 'local' as const }, rootDir })
  const remote = { host: { kind: 'exec-host' as const, id: 'build' }, rootDir: '/remote' }
  const scope = vi.spyOn(ctx.workspaceFiles, 'scopeOf')
  const source = await realpath(join(cwd, file.path))

  scope.mockResolvedValue({ sessionId: brandString<SessionId>('owner'), roots: [remote, local(cwd)] })
  expect((await open()).status).toBe(204)
  expect(opener.mock.lastCall?.[0].path).toBe(source)

  scope.mockResolvedValue({ sessionId: brandString<SessionId>('owner'), roots: [local(second), local(cwd)] })
  expect((await open()).status).toBe(409)
  expect(opener).toHaveBeenCalledOnce()
  file.path = join(cwd, file.path)
  expect((await open()).status).toBe(204)
  expect(opener.mock.lastCall?.[0].path).toBe(source)
})
