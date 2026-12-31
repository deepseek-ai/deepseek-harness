import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import ExecHostRegistry, { type ExecHostTransport } from '@deepseek-ai/dsh-exec-host'
import { serveConnection } from '@deepseek-ai/dsh-exec-host/src/daemon.ts'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { Context, FiberState, type Fiber } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import ToolRegistry from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { FILE_REFERENCE_PROMPT } from '@deepseek-ai/dsh-file-reference'
import LocalFileReferenceService from '../src/index.ts'
import { WorkspaceFileSearch, readLocalWorkspace } from '../src/search.ts'
import type { WorkspaceReadRequest } from '../src/list-workspace-entries.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'

const roots: string[] = []

/** `settle()` of a faked prompt fiber: the installation succeeded. */
const settledActive = (): Promise<Fiber.Settled> => Promise.resolve({ state: FiberState.ACTIVE, value: undefined })

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function harness(): Promise<Context> {
  const ctx = new Context()
  await ctx.use(SessionStore)
  await ctx.use(PersistedSessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt, { personaPrefix: '' })
  await ctx.use(ToolRegistry)
  await ctx.use(NativeToolRegistry)
  await ctx.use(AgentRegistry)
  await ctx.use(LocalFileSystem)
  await ctx.use(WorkingDirectory)
  return ctx
}

async function stubAgent(
  ctx: Context,
  id = 'file-reference-agent',
  includeCwd = true,
): Promise<{ agent: Agent; dispose: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-file-reference-service-'))
  roots.push(root)
  await writeFile(join(root, 'README.md'), 'readme')
  const session = await createLiveSession(ctx, { id: brandString<SessionId>(id), meta: includeCwd ? { cwd: root } : {} })
  const agent = {
    id: session.id,
    options: {},
    session,
    status: 'idle',
    acceptsNextStep: false,
    ctx,
    followup() {},
    steer() {},
    inject() {},
    send() {},
    updateInbox() { return 'not-found' as const },
    cancel() {},
    whenIdle: () => Promise.resolve(),
  } as unknown as Agent
  return { agent, dispose: await registerTestAgent(ctx, agent) }
}

describe('LocalFileReferenceService', () => {
  it('defers guidance until optional prompt and tool services become available', async () => {
    const ctx = new Context()
    await ctx.use(SessionStore)
    await ctx.use(PersistedSessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(AgentRegistry)
    ctx.provide('workingDirectory', { ensure: vi.fn<WorkingDirectory['ensure']>() })
    await ctx.use(LocalFileReferenceService)
    try {
      expect(ctx.fileReferences).toBeInstanceOf(LocalFileReferenceService)
      const { agent } = await stubAgent(ctx, 'deferred-prompt')
      expect(ctx.agents.get(agent.id)).toBe(agent)
      await ctx.use(SystemPrompt, { personaPrefix: '' })
      await ctx.use(ToolRegistry)
      await ctx.use(NativeToolRegistry)
      ctx.tools.register(defineContentToolFixture({
        name: 'read', description: 'read a file', parameters: {}, execute: () => Promise.resolve([]),
      }))
      expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain(FILE_REFERENCE_PROMPT)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('serves the addressed workspace and installs file-reference guidance for existing agents', async () => {
    const ctx = await harness()
    const { agent } = await stubAgent(ctx)
    const fiber = ctx.use(LocalFileReferenceService, {
      maxResults: 5,
      maxEntries: 100,
      excludedDirectories: ['.git'],
    })
    await fiber
    await expect(ctx.fileReferences.list(agent, 'README', new AbortController().signal))
      .resolves.toEqual([{ path: 'README.md', kind: 'file' }])
    // The guidance mentions the read tool whether or not a read tool is registered.
    expect(ctx.tools.get('read')).toBeUndefined()
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain(FILE_REFERENCE_PROMPT)
    await fiber.dispose()
    expect(renderPrompt(await ctx.systemPrompt.assemble())).not.toContain(FILE_REFERENCE_PROMPT)
  })

  it('rebuilds completion from the current directory after a Session directory change', async () => {
    const ctx = await harness()
    try {
      const { agent } = await stubAgent(ctx)
      const nextRoot = await mkdtemp(join(tmpdir(), 'dsh-file-reference-next-'))
      roots.push(nextRoot)
      await writeFile(join(nextRoot, 'NEXT.md'), 'next')
      await ctx.use(LocalFileReferenceService)
      const signal = new AbortController().signal
      expect(await ctx.fileReferences.list(agent, '', signal)).toEqual([{ path: 'README.md', kind: 'file' }])
      const original = agent.session.header.cwd
      await ctx.workingDirectory.set(agent, nextRoot, signal)
      expect(await ctx.fileReferences.list(agent, '', signal)).toEqual([{ path: 'NEXT.md', kind: 'file' }])
      expect(agent.session.header.cwd).toBe(original)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('starts no read for a lookup whose directory resolves after the plugin unloaded', async () => {
    const ctx = await harness()
    try {
      const { agent } = await stubAgent(ctx)
      const plugin = ctx.use(LocalFileReferenceService)
      await plugin
      const directory = Promise.withResolvers<string>()
      vi.spyOn(WorkingDirectory.prototype, 'ensure').mockReturnValue(directory.promise)
      const search = vi.spyOn(WorkspaceFileSearch.prototype, 'list')
      const listing = ctx.fileReferences.list(agent, 'README', new AbortController().signal)
      await plugin.dispose()
      directory.resolve(agent.session.header.cwd!)
      await expect(listing).resolves.toEqual([])
      expect(search).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('invalidates cached searches after tool results and disposes them with the agent', async () => {
    const ctx = await harness()
    const { agent, dispose } = await stubAgent(ctx)
    const invalidate = vi.spyOn(WorkspaceFileSearch.prototype, 'invalidate')
    const close = vi.spyOn(WorkspaceFileSearch.prototype, 'dispose')
    await ctx.use(LocalFileReferenceService)
    await ctx.fileReferences.list(agent, 'README', new AbortController().signal)

    ctx.emit('session/event', agent.session, { type: 'tool/result', seq: 0, data: {} } as never)
    expect(invalidate).toHaveBeenCalledOnce()
    ctx.emit('session/event', agent.session, { type: 'assistant/message', seq: 0, data: {} } as never)
    expect(invalidate).toHaveBeenCalledOnce()
    const orphan = await createLiveSession(ctx, { id: brandString<SessionId>('file-reference-orphan') })
    ctx.emit('session/event', orphan, { type: 'tool/result', seq: 0, data: {} } as never)
    expect(invalidate).toHaveBeenCalledOnce()

    await dispose()
    expect(close).toHaveBeenCalledOnce()
    ctx.emit('agent/disposed', { agent })
  })

  it('installs guidance for agents announced after the service and validates deployment tunables', async () => {
    const ctx = await harness()
    await ctx.use(LocalFileReferenceService)
    const { agent } = await stubAgent(ctx)
    await expect(ctx.fileReferences.list(agent, '', new AbortController().signal))
      .resolves.toEqual([{ path: 'README.md', kind: 'file' }])

    const badResults = await harness()
    expect(() => new LocalFileReferenceService(badResults, { maxResults: 0 })).toThrow('maxResults')
    const badEntries = await harness()
    expect(() => new LocalFileReferenceService(badEntries, { maxEntries: 1.5 })).toThrow('maxEntries')
    const badExclusion = await harness()
    expect(() => new LocalFileReferenceService(badExclusion, { excludedDirectories: ['nested/name'] }))
      .toThrow('excludedDirectories')
    const fractionalResults = await harness()
    expect(() => new LocalFileReferenceService(fractionalResults, { maxResults: 1.5 })).toThrow('maxResults')
    const zeroEntries = await harness()
    expect(() => new LocalFileReferenceService(zeroEntries, { maxEntries: 0 })).toThrow('maxEntries')
    const emptyExclusion = await harness()
    expect(() => new LocalFileReferenceService(emptyExclusion, { excludedDirectories: [''] }))
      .toThrow('excludedDirectories')
    const backslashExclusion = await harness()
    expect(() => new LocalFileReferenceService(backslashExclusion, { excludedDirectories: ['nested\\name'] }))
      .toThrow('excludedDirectories')
  })

  it('deduplicates lifecycle announcements and falls back to the process cwd', async () => {
    const ctx = await harness()
    const fiber = ctx.use(LocalFileReferenceService)
    await fiber
    const { agent } = await stubAgent(ctx, 'cwd-fallback', false)
    await ctx.serial('agent/created', { agent, source: 'startup' })
    const list = vi.spyOn(WorkspaceFileSearch.prototype, 'list').mockResolvedValue([])
    await expect(ctx.fileReferences.list(agent, '', new AbortController().signal)).resolves.toEqual([])
    await expect(ctx.fileReferences.list(agent, 'src', new AbortController().signal)).resolves.toEqual([])
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('logs rejected prompt cleanup without failing service teardown', async () => {
    const ctx = await harness()
    const fiber = ctx.use(LocalFileReferenceService)
    await fiber
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const inject = vi.spyOn(ctx, 'inject')
      .mockReturnValueOnce({ settle: settledActive, dispose: () => Promise.reject(new Error('error cleanup')) } as never)
      // Deliberately proves cleanup tolerates JavaScript callers rejecting non-Error values.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      .mockReturnValueOnce({ settle: settledActive, dispose: () => Promise.reject('string cleanup') } as never)
    const first = await stubAgent(ctx, 'cleanup-one')
    const second = await stubAgent(ctx, 'cleanup-two')
    expect(inject).toHaveBeenCalledTimes(2)
    await first.dispose()
    await second.dispose()
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith('file-reference-local: prompt cleanup failed: error cleanup')
      expect(warn).toHaveBeenCalledWith('file-reference-local: prompt cleanup failed: string cleanup')
    })
    await expect(fiber.dispose()).resolves.toBeUndefined()
  })
})

/** A transport whose daemon serves this process's files. */
const inProcess: ExecHostTransport = {
  open() {
    const toDaemon = new PassThrough()
    const toHost = new PassThrough()
    const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
    return Promise.resolve({
      input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() },
    })
  },
}

/** Load the execution-host registry with one execution host for each named transport; `maxMessageBytes` bounds each message. */
async function mountExecHosts(
  ctx: Context, transports: Readonly<Record<string, ExecHostTransport>>, maxMessageBytes = 1024 * 1024,
): Promise<{ fiber: ReturnType<Context['use']> }> {
  const fiber = ctx.use(ExecHostRegistry, {
    maxFrameBytes: Math.min(64 * 1024, maxMessageBytes), maxMessageBytes, maxPending: 8,
    cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
  })
  await fiber
  const execHosts = ctx.get('execHosts')!
  for (const [handle, transport] of Object.entries(transports)) {
    ctx.effect(() => execHosts.register({ handle: execHosts.handle(handle), displayName: handle }, transport))
  }
  return { fiber }
}

/** A checkout an execution host serves, holding one top-level file, one nested file, and hidden and excluded entries. */
async function checkout(label: string): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-file-reference-exec-host-')))
  roots.push(root)
  await mkdir(join(root, 'src'))
  await mkdir(join(root, '.cache'))
  await mkdir(join(root, 'node_modules'))
  await writeFile(join(root, `${label}.md`), label)
  await writeFile(join(root, 'src', `${label}-view.ts`), label)
  await writeFile(join(root, '.cache', `${label}-cached.ts`), label)
  await writeFile(join(root, 'node_modules', `${label}-dependency.js`), label)
  return root
}

describe('LocalFileReferenceService on an execution host', () => {
  it('lists the checkout of the execution host without calling workingDirectory.ensure, and restores local once deselected', async () => {
    const ctx = await harness()
    try {
      await mountExecHosts(ctx, { build: inProcess })
      const { agent } = await stubAgent(ctx)
      const local = agent.session.header.cwd!
      const remote = await checkout('remote')
      await ctx.use(LocalFileReferenceService)
      const ensure = vi.spyOn(ctx.workingDirectory, 'ensure')
      const list = (query: string) => ctx.fileReferences.list(agent, query, new AbortController().signal)
      expect(await list('')).toEqual([{ path: 'README.md', kind: 'file' }])
      expect(ensure).toHaveBeenCalledOnce()
      ensure.mockClear()

      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      expect(await list('')).toEqual([{ path: 'src', kind: 'directory' }, { path: 'remote.md', kind: 'file' }])
      expect(await list('remote')).toEqual([
        { path: 'remote.md', kind: 'file' },
        { path: 'src/remote-view.ts', kind: 'file' },
      ])
      expect(await list('src/')).toEqual([{ path: 'src/remote-view.ts', kind: 'file' }])
      expect(await list('.cache/')).toEqual([{ path: '.cache/remote-cached.ts', kind: 'file' }])
      expect(await list('node_modules/')).toEqual([])
      const absolute = `${join(remote, 'src').replaceAll('\\', '/')}/`
      expect(await list(`${absolute}rem`)).toEqual([{ path: `${absolute}remote-view.ts`, kind: 'file' }])
      // Local workingDirectory.ensure is skipped and local files are not offered while an execution host is selected.
      expect(await list('README')).toEqual([])
      expect(ensure).not.toHaveBeenCalled()

      agent.session.append('workspace-root/change', { cwd: local })
      expect(await list('')).toEqual([{ path: 'README.md', kind: 'file' }])
      expect(await list('remote')).toEqual([])
      expect(ensure).toHaveBeenCalledTimes(2)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('searches another directory or execution host from its own index and cancels in-flight reads on switch', async () => {
    const ctx = await harness()
    try {
      const unreachable = new Error('host is down')
      await mountExecHosts(ctx, { build: inProcess, down: { open: () => Promise.reject(unreachable) } })
      const { agent } = await stubAgent(ctx)
      const local = agent.session.header.cwd!
      const first = await checkout('first')
      const second = await checkout('second')
      await ctx.use(LocalFileReferenceService)
      const list = (query: string) => ctx.fileReferences.list(agent, query, new AbortController().signal)

      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: first } })
      expect(await list('view')).toEqual([{ path: 'src/first-view.ts', kind: 'file' }])
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: second } })
      expect(await list('view')).toEqual([{ path: 'src/second-view.ts', kind: 'file' }])
      // The same directory on another execution host is read there, not answered from the index of the first.
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'down', cwd: second } })
      await expect(list('view')).rejects.toMatchObject({ code: 'EXEC_HOST_UNREACHABLE', cause: unreachable })
      await expect(list('src/')).rejects.toMatchObject({ code: 'EXEC_HOST_UNREACHABLE', cause: unreachable })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('cancels an in-flight remote read when switching host, directory, or returning to local', async () => {
    const ctx = await harness()
    try {
      const signals: AbortSignal[] = []
      const pendingRuns: Array<ReturnType<typeof Promise.withResolvers<never>>> = []
      ctx.provide('execHosts', {
        define: () => (_handle: string, _request: object, options: { signal: AbortSignal }) => {
          signals.push(options.signal)
          const pending = Promise.withResolvers<never>()
          pending.promise.catch(() => {})
          pendingRuns.push(pending)
          return pending.promise
        },
        handle: (value: string) => value,
      } as never)
      const { agent } = await stubAgent(ctx)
      const local = agent.session.header.cwd!
      await ctx.use(LocalFileReferenceService)
      const list = (query: string) => ctx.fileReferences.list(agent, query, new AbortController().signal)

      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'host-a', cwd: '/srv/a' } })
      const first = list('src/')
      const firstRejected = expect(first).rejects.toThrow('file search index disposed')
      expect(signals).toHaveLength(1)
      expect(signals[0]!.aborted).toBe(false)

      // Switching host/cwd disposes the previous search and aborts its in-flight read.
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'host-a', cwd: '/srv/b' } })
      const second = list('src/')
      const secondRejected = expect(second).rejects.toThrow('file search index disposed')
      expect(signals[0]!.aborted).toBe(true)
      pendingRuns[0]!.reject(new Error('stopped'))
      await firstRejected

      // Returning to local aborts the second remote read and lists local files cleanly.
      agent.session.append('workspace-root/change', { cwd: local })
      expect(await list('')).toEqual([{ path: 'README.md', kind: 'file' }])
      expect(signals[1]!.aborted).toBe(true)
      pendingRuns[1]!.reject(new Error('stopped'))
      await secondRejected
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('returns the entries one registry message holds when a directory or tree exceeds it', async () => {
    const ctx = await harness()
    try {
      await mountExecHosts(ctx, { build: inProcess }, 16 * 1024)
      const { agent } = await stubAgent(ctx)
      const remote = await checkout('remote')
      // Names of three-byte characters, so a bound counted in characters would overflow the message.
      const names = Array.from({ length: 300 }, (_, index) => `文件引用候选-${String(index).padStart(4, '0')}.md`)
      await mkdir(join(remote, 'many'))
      await Promise.all(names.map(name => writeFile(join(remote, 'many', name), '')))
      await ctx.use(LocalFileReferenceService, { maxResults: 1000 })
      agent.session.append('workspace-root/change', { cwd: agent.session.header.cwd!, host: { id: 'build', cwd: remote } })
      const list = (query: string) => ctx.fileReferences.list(agent, query, new AbortController().signal)

      const listed = await list('many/')
      expect(listed.length).toBeGreaterThan(0)
      expect(listed.length).toBeLessThan(names.length)
      expect(listed).toEqual(names.slice(0, listed.length).map(name => ({ path: `many/${name}`, kind: 'file' })))
      const indexed = await list('文件引用候选')
      expect(indexed.length).toBeGreaterThan(0)
      expect(indexed.length).toBeLessThan(names.length)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps answering bare queries from the index, and fails directory queries, once the registry unloads', async () => {
    const ctx = await harness()
    try {
      const { fiber: registry } = await mountExecHosts(ctx, { build: inProcess })
      const { agent } = await stubAgent(ctx)
      const remote = await checkout('remote')
      await ctx.use(LocalFileReferenceService)
      agent.session.append('workspace-root/change', { cwd: agent.session.header.cwd!, host: { id: 'build', cwd: remote } })
      const list = (query: string) => ctx.fileReferences.list(agent, query, new AbortController().signal)
      const indexed = [{ path: 'remote.md', kind: 'file' }, { path: 'src/remote-view.ts', kind: 'file' }]
      expect(await list('remote')).toEqual(indexed)

      await registry.dispose()
      ctx.emit('session/event', agent.session, { type: 'tool/result', seq: 0, data: {} } as never)
      expect(await list('remote')).toEqual(indexed)
      await expect(list('src/')).rejects.toMatchObject({ code: 'FILE_REFERENCE_HOST_UNAVAILABLE' })
      // The failed background rebuild leaves the index in place for the next query.
      expect(await list('remote')).toEqual(indexed)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('fails with FILE_REFERENCE_HOST_UNAVAILABLE while no execution-host registry is loaded', async () => {
    const ctx = await harness()
    try {
      const { agent } = await stubAgent(ctx)
      const remote = await checkout('remote')
      await ctx.use(LocalFileReferenceService)
      const list = (query: string) => ctx.fileReferences.list(agent, query, new AbortController().signal)
      const unavailable = {
        name: 'HarnessError',
        code: 'FILE_REFERENCE_HOST_UNAVAILABLE',
        message: 'file references of execution host "build" are unavailable: no execution host registry is loaded',
      }
      agent.session.append('workspace-root/change', { cwd: agent.session.header.cwd!, host: { id: 'build', cwd: remote } })
      await expect(list('')).rejects.toMatchObject(unavailable)
      await expect(list('remote')).rejects.toMatchObject(unavailable)

      // The registry may load after the provider and unload before it.
      const { fiber: registry } = await mountExecHosts(ctx, { build: inProcess })
      expect(await list('remote')).toEqual([
        { path: 'remote.md', kind: 'file' },
        { path: 'src/remote-view.ts', kind: 'file' },
      ])
      await registry.dispose()
      await expect(list('')).rejects.toMatchObject(unavailable)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each([
    ['succeeds', false],
    ['fails', true],
  ])('waits on unload until the execution host reports a read in flight stopped, when the prompt cleanup %s', async (_outcome, cleanupFails) => {
    const ctx = await harness()
    const run = Promise.withResolvers<never>()
    run.promise.catch(() => {
      // Each read observes this rejection itself; the handler covers a failure before any read started.
    })
    try {
      const calls: { readonly signal: AbortSignal; readonly awaitStop?: boolean }[] = []
      ctx.provide('execHosts', {
        define: () => (_handle: string, _request: object, options: typeof calls[number]) => {
          calls.push(options)
          return run.promise
        },
        handle: (value: string) => value,
      } as never)
      const plugin = ctx.use(LocalFileReferenceService)
      await plugin
      if (cleanupFails) {
        vi.spyOn(ctx, 'inject').mockReturnValueOnce({ settle: settledActive, dispose: () => Promise.reject(new Error('cleanup failed')) } as never)
      }
      const { agent } = await stubAgent(ctx)
      agent.session.append('workspace-root/change', { cwd: agent.session.header.cwd!, host: { id: 'build', cwd: '/srv/project' } })
      const listing = ctx.fileReferences.list(agent, 'src/', new AbortController().signal)
      const rejection = expect(listing).rejects.toThrow('file search index disposed')
      expect(calls).toHaveLength(1)
      expect(calls[0]!.awaitStop).toBe(true)

      let unloaded = false
      const settled = (): void => { unloaded = true }
      const unloading = plugin.dispose().then(settled, settled)
      await vi.waitFor(() => { expect(calls[0]!.signal.aborted).toBe(true) })
      // The run is cancelled and has not settled. An unload that did not wait for it would finish within this pause;
      // the pause cannot fail an unload that waits.
      await new Promise((resolve) => { setTimeout(resolve, 50) })
      expect(unloaded).toBe(false)
      run.reject(new Error('run stopped'))
      await unloading
      await rejection
    } finally {
      // A failed assertion leaves the run pending, and disposal waits for it.
      run.reject(new Error('run stopped'))
      await ctx.fiber.dispose()
    }
  })

  it('rejects with the caller\'s abort reason when a lookup is cancelled while the execution host connects', async () => {
    const ctx = await harness()
    try {
      const opening = Promise.withResolvers<undefined>()
      await mountExecHosts(ctx, {
        build: {
          open: ({ signal }) => {
            opening.resolve(undefined)
            return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(new Error('open aborted')) }, { once: true }) })
          },
        },
      })
      const { agent } = await stubAgent(ctx)
      await ctx.use(LocalFileReferenceService)
      agent.session.append('workspace-root/change', { cwd: agent.session.header.cwd!, host: { id: 'build', cwd: '/srv/project' } })
      const controller = new AbortController()
      const pending = ctx.fileReferences.list(agent, 'src/', controller.signal)
      await opening.promise
      const reason = new Error('superseded')
      controller.abort(reason)
      await expect(pending).rejects.toBe(reason)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('re-checks the selected execution host after workingDirectory.ensure so a concurrent remote lookup is not disposed', async () => {
    const ctx = await harness()
    const statStarted = Promise.withResolvers<undefined>()
    const statRelease = Promise.withResolvers<undefined>()
    const firstRemoteStarted = Promise.withResolvers<undefined>()
    const secondRemoteStarted = Promise.withResolvers<undefined>()
    const remoteRelease = Promise.withResolvers<undefined>()
    try {
      const remoteSignals: AbortSignal[] = []
      const remoteRoots: string[] = []
      ctx.provide('execHosts', {
        define: () => (_handle: string, request: WorkspaceReadRequest, options: { signal: AbortSignal }) => {
          remoteSignals.push(options.signal)
          remoteRoots.push(request.root)
          if (remoteSignals.length === 1) firstRemoteStarted.resolve(undefined)
          if (remoteSignals.length === 2) secondRemoteStarted.resolve(undefined)
          return remoteRelease.promise.then(() => {
            options.signal.throwIfAborted()
            return readLocalWorkspace(request, options.signal)
          })
        },
        handle: (value: string) => value,
      } as never)

      const { agent } = await stubAgent(ctx)
      const local = agent.session.header.cwd!
      const remote = await checkout('remote')
      await ctx.use(LocalFileReferenceService)

      // Pause the first local ensure() inside fs.stat so a host switch and remote lookup overtake it.
      const realStat = ctx.fs.stat.bind(ctx.fs)
      vi.spyOn(ctx.fs, 'stat').mockImplementationOnce(async (target, statSignal) => {
        statStarted.resolve(undefined)
        await statRelease.promise
        return realStat(target, statSignal)
      })

      const queryA = ctx.fileReferences.list(agent, '', new AbortController().signal)
      await statStarted.promise

      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      const queryB = ctx.fileReferences.list(agent, 'remote', new AbortController().signal)
      await firstRemoteStarted.promise

      // Resuming query A after ensure() must see the remote host and reuse query B's remote searcher.
      // Race against unexpected early settlement of query A so a regression fails immediately instead of timing out.
      statRelease.resolve(undefined)
      const outcome = await Promise.race([
        secondRemoteStarted.promise.then(() => 'second-remote' as const),
        queryA.then(
          entries => ({ kind: 'queryA-resolved' as const, entries }),
          (error: unknown) => ({ kind: 'queryA-rejected' as const, error }),
        ),
      ])
      expect(outcome).toBe('second-remote')
      expect(remoteSignals[0]!.aborted).toBe(false)
      expect(remoteRoots).toEqual([remote, remote])

      remoteRelease.resolve(undefined)
      await expect(queryB).resolves.toEqual([
        { path: 'remote.md', kind: 'file' },
        { path: 'src/remote-view.ts', kind: 'file' },
      ])
      await expect(queryA).resolves.toEqual([
        { path: 'src', kind: 'directory' },
        { path: 'remote.md', kind: 'file' },
      ])
      // The cached searcher remains bound to the remote host rather than reverting to local.
      await expect(ctx.fileReferences.list(agent, 'README', new AbortController().signal)).resolves.toEqual([])
    } finally {
      statRelease.resolve(undefined)
      remoteRelease.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('does not dispose a cached searcher when an already-aborted lookup resumes from workingDirectory.ensure', async () => {
    const ctx = await harness()
    const ensureGate = Promise.withResolvers<string>()
    try {
      await mountExecHosts(ctx, { build: inProcess })
      const { agent } = await stubAgent(ctx)
      const local = agent.session.header.cwd!
      const remote = await checkout('remote')
      await ctx.use(LocalFileReferenceService)

      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      await expect(ctx.fileReferences.list(agent, 'remote', new AbortController().signal)).resolves.toEqual([
        { path: 'remote.md', kind: 'file' },
        { path: 'src/remote-view.ts', kind: 'file' },
      ])
      const disposeSpy = vi.spyOn(WorkspaceFileSearch.prototype, 'dispose')

      agent.session.append('workspace-root/change', { cwd: local })
      vi.spyOn(WorkingDirectory.prototype, 'ensure').mockReturnValueOnce(ensureGate.promise)
      const controller = new AbortController()
      const abortedLookup = ctx.fileReferences.list(agent, '', controller.signal)
      const reason = new Error('cancelled during ensure')
      controller.abort(reason)
      ensureGate.resolve(local)
      await expect(abortedLookup).rejects.toBe(reason)
      expect(disposeSpy).not.toHaveBeenCalled()
    } finally {
      ensureGate.resolve('')
      await ctx.fiber.dispose()
    }
  })

  it('reads the current local directory when a direct workspace-root/change moves it during workingDirectory.ensure', async () => {
    const ctx = await harness()
    const statStarted = Promise.withResolvers<undefined>()
    const statRelease = Promise.withResolvers<undefined>()
    try {
      const { agent } = await stubAgent(ctx)
      const nextRoot = await mkdtemp(join(tmpdir(), 'dsh-file-reference-concurrent-local-'))
      roots.push(nextRoot)
      await writeFile(join(nextRoot, 'MOVED.md'), 'moved')
      await ctx.use(LocalFileReferenceService)

      const realStat = ctx.fs.stat.bind(ctx.fs)
      vi.spyOn(ctx.fs, 'stat').mockImplementationOnce(async (target, statSignal) => {
        statStarted.resolve(undefined)
        await statRelease.promise
        return realStat(target, statSignal)
      })

      const pending = ctx.fileReferences.list(agent, '', new AbortController().signal)
      await statStarted.promise
      agent.session.append('workspace-root/change', { cwd: nextRoot })
      statRelease.resolve(undefined)

      await expect(pending).resolves.toEqual([{ path: 'MOVED.md', kind: 'file' }])
    } finally {
      statRelease.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })
})
