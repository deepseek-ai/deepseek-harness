import { AsyncLocalStorage } from 'node:async_hooks'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { realpathSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { Context } from '@deepseek-ai/cordis'
import { SandboxUnavailableError } from '@deepseek-ai/dsh-sandbox'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { mountRuntime } from './setup.ts'
import type { Config } from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'

/** Both retained REPL evaluators: Node's REPL and the scoped REPL. */
const repls = [
  { executionMode: 'persistent-in-memory', replScoped: false },
  { executionMode: 'persistent-in-memory', replScoped: true },
] as const satisfies Config[]
const retainedScript = { executionMode: 'vm-script', scriptPersistence: true } as const satisfies Config

async function setup(mode: 'read-only' | 'workspace-write', config: Config) {
  const root = realpathSync.native(await mkdtemp(join(homedir(), '.dsh-persistent-sandbox-')))
  const cwd = join(root, 'workspace')
  await mkdir(cwd)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  const { runtime } = await mountRuntime(ctx, config, { mode, workspaceRoot: cwd })
  const owner = {}
  const run = (program: string) => runtime.run(runtime.resolve({ program, bindings: [], stateOwner: owner }))
  return { root, cwd, ctx, runtime, owner, run }
}

describe.each(repls)('retained REPL with scoped REPL $replScoped', (repl) => {
  it('retains variables under read-only confinement and denies writes across calls', async () => {
    const { cwd, run } = await setup('read-only', repl)
    expect((await run('const fsp = await import("node:fs/promises"); var count = 1;')).error).toBeUndefined()
    expect((await run('++count')).value).toBe(2)
    const result = await run('await fsp.writeFile("denied.txt", String(count))')
    expect(result.sandbox).toMatchObject({ mode: 'read-only', denied: true })
    await expect(readFile(join(cwd, 'denied.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await run('count')).value).toBe(2)
  })

  it('retains workspace write access while refusing a sibling path', async () => {
    const { root, cwd, run } = await setup('workspace-write', repl)
    expect((await run('const fsp = await import("node:fs/promises"); await fsp.writeFile("inside.txt", "allowed")')).error).toBeUndefined()
    const result = await run(`await fsp.writeFile(${JSON.stringify(join(root, 'outside.txt'))}, "denied")`)
    expect(result.sandbox).toMatchObject({ mode: 'workspace-write', denied: true })
    expect(await readFile(join(cwd, 'inside.txt'), 'utf8')).toBe('allowed')
    await expect(readFile(join(root, 'outside.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses reuse under another Session until the owner has been released', async () => {
    const { cwd, runtime, owner, run } = await setup('read-only', repl)
    expect((await run('var retained = 42;')).error).toBeUndefined()
    const spec = runtime.resolve({
      program: 'typeof retained',
      bindings: [],
      stateOwner: owner,
      sandboxPolicy: { mode: 'workspace-write', workspaceRoot: cwd, sessionId: brandString<SessionId>('other-session') },
    })
    await expect(runtime.run(spec)).rejects.toThrow('release the retained environment')
    await runtime.release(owner)
    expect((await runtime.run(spec)).value).toBe('undefined')
  })

  it('fails closed when confinement is unavailable without spawning Node', async () => {
    const { ctx, run } = await setup('read-only', repl)
    const confine = vi.spyOn(ctx.sandbox, 'confine').mockRejectedValue(new SandboxUnavailableError('read-only'))
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    onTestFinished(() => { confine.mockRestore(); spawn.mockRestore() })
    expect((await run('42')).error?.kind).toBe('sandbox-unavailable')
    expect(spawn).not.toHaveBeenCalled()
  })

  it('cancels a pending confinement operation before spawning', async () => {
    const { ctx, runtime, owner } = await setup('read-only', repl)
    const entered = Promise.withResolvers<undefined>()
    const confinement = Promise.withResolvers<Awaited<ReturnType<typeof ctx.sandbox.confine>>>()
    const confine = vi.spyOn(ctx.sandbox, 'confine').mockImplementation(() => { entered.resolve(undefined); return confinement.promise })
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    const controller = new AbortController()
    const pending = runtime.run(runtime.resolve({ program: '42', bindings: [], stateOwner: owner, signal: controller.signal }))
    try {
      await entered.promise
      controller.abort()
      confinement.resolve({ argv: ['unused'], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] })
      expect((await pending).error?.kind).toBe('abort')
      expect(spawn).not.toHaveBeenCalled()
    } finally {
      confinement.resolve({ argv: ['unused'], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] })
      await pending
      confine.mockRestore()
      spawn.mockRestore()
    }
  })

  it('clears a registered live REPL through the file-policy setter before starting under the new mode', async () => {
    const { ctx, cwd, runtime, owner } = await setup('workspace-write', repl)
    const lost = vi.fn()
    ctx.on('ptc-runtime/state-lost', ({ owner: stateOwner }) => { lost(stateOwner) })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('retained-policy-change'), meta: { cwd } })
    const run = (program: string) => runtime.run(runtime.resolve({
      program, bindings: [], stateOwner: owner, sandboxPolicy: ctx.sandboxPolicy.resolve({ session }),
    }))
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    onTestFinished(() => { spawn.mockRestore() })
    expect((await run('const retained = 7; retained')).value).toBe(7)
    const started = spawn.mock.results[0]
    if (started?.type !== 'return') throw new Error('the retained process did not start')
    setSandboxMode(session, 'read-only')
    expect(lost).toHaveBeenCalledExactlyOnceWith(owner)
    await started.value.done
    expect((await run('typeof retained')).value).toBe('undefined')
    const denied = await run('await (await import("node:fs/promises")).writeFile("denied-after-switch.txt", "denied")')
    expect(denied.sandbox).toMatchObject({ mode: 'read-only', denied: true })
    await expect(readFile(join(cwd, 'denied-after-switch.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps a one-shot wider policy separate from standing variables and subsequent writes', async () => {
    const { ctx, cwd, runtime, owner } = await setup('read-only', repl)
    const lost = vi.fn()
    ctx.on('ptc-runtime/state-lost', ({ owner: stateOwner }) => { lost(stateOwner) })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('temporary-policy'), meta: { cwd } })
    const standing = ctx.sandboxPolicy.resolve({ session })
    const run = (program: string) => runtime.run(runtime.resolve({ program, bindings: [], stateOwner: owner, sandboxPolicy: standing }))
    expect((await run('const retained = 7; retained')).value).toBe(7)
    const result = await runtime.run(runtime.resolve({
      program: 'const temporary = 9; await (await import("node:fs/promises")).writeFile("elevated.txt", typeof retained); temporary',
      bindings: [], sandboxPolicy: { ...standing, mode: 'danger-full-access' },
    }))
    expect(result.value).toBe(9)
    expect(await readFile(join(cwd, 'elevated.txt'), 'utf8')).toBe('undefined')
    expect((await run('({ retained, temporary: typeof temporary })')).value).toEqual({ retained: 7, temporary: 'undefined' })
    expect((await run('await (await import("node:fs/promises")).writeFile("denied.txt", "denied")')).sandbox?.denied).toBe(true)
    await expect(readFile(join(cwd, 'denied.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(ctx.sandboxPolicy.resolve({ session }).mode).toBe('read-only')
    expect(lost).not.toHaveBeenCalled()
  })

  it('preserves the current execution context for bindings in a reused REPL', async () => {
    const { ctx, cwd, runtime, owner } = await setup('workspace-write', repl)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('binding-context'), meta: { cwd } })
    const context = new AsyncLocalStorage<string>()
    const run = (program: string) => runtime.run(runtime.resolve({ program, stateOwner: owner,
      sandboxPolicy: ctx.sandboxPolicy.resolve({ session }),
      bindings: [{ global: 'tools', functions: { current: async () => context.getStore() ?? null } }],
    }))
    expect((await context.run('first', () => run('var retained = await tools.current({}); retained'))).value).toBe('first')
    expect((await context.run('second', () => run('await tools.current({})'))).value).toBe('second')
  })
})

it('retires the retained worker and starts a fresh environment when mode or workspace root changes', async () => {
  const { ctx, cwd, runtime, owner } = await setup('workspace-write', retainedScript)
  const lost: object[] = []
  ctx.on('ptc-runtime/state-lost', ({ owner: stateOwner }) => { lost.push(stateOwner) })
  const checkout = join(cwd, 'checkout')
  await mkdir(checkout)
  const runAt = (mode: 'read-only' | 'workspace-write', workspaceRoot: string, program: string) => runtime.run(runtime.resolve({
    program, bindings: [], stateOwner: owner, sandboxPolicy: { mode, workspaceRoot },
  }))

  expect((await runAt('workspace-write', cwd, 'var counter = 7')).error).toBeUndefined()
  expect((await runAt('workspace-write', cwd, 'counter')).value).toBe(7)
  expect(lost).toHaveLength(0)

  const afterMode = await runAt('read-only', cwd, 'typeof counter')
  expect(afterMode.value).toBe('undefined')
  expect(lost).toHaveLength(1)
  expect(lost[0]).toBe(owner)

  expect((await runAt('read-only', cwd, 'var counter = 9')).error).toBeUndefined()
  const afterRoot = await runAt('workspace-write', checkout, 'typeof counter')
  expect(afterRoot.value).toBe('undefined')
  expect(lost).toHaveLength(2)
  expect(lost[1]).toBe(owner)

  const denied = await runAt('workspace-write', checkout, `await (await import("node:fs/promises")).writeFile(${JSON.stringify(join(cwd, 'old.txt'))}, "old")`)
  expect(denied.sandbox?.denied).toBe(true)
  await expect(readFile(join(cwd, 'old.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await runAt('workspace-write', checkout, 'process.cwd()')).value).toBe(checkout)
})

// Windows ACL rejects additional roots; its refusal is covered by sandbox-local's runner tests.
it.skipIf(process.platform === 'win32').each([...repls, retainedScript])('keeps $executionMode directory grants with scoped REPL $replScoped until the retained process is released', async (config) => {
  const { root, cwd, runtime, owner } = await setup('workspace-write', config)
  const extra = join(root, 'extra')
  await mkdir(extra)
  const target = join(extra, 'memory.txt')
  const roots = [extra]
  const policy = { mode: 'workspace-write' as const, workspaceRoot: cwd, additionalWritableRoots: roots }
  const write = (content: string, additionalWritableRoots: readonly string[] = []) => runtime.run(runtime.resolve({
    program: `await (await import("node:fs/promises")).writeFile(${JSON.stringify(target)}, ${JSON.stringify(content)})`,
    bindings: [],
    stateOwner: owner,
    sandboxPolicy: { ...policy, additionalWritableRoots },
  }))

  expect((await write('initial', roots)).error).toBeUndefined()
  roots[0] = cwd
  expect((await write('retained')).error).toBeUndefined()
  expect(await readFile(target, 'utf8')).toBe('retained')

  await runtime.release(owner)
  expect((await write('denied')).sandbox).toMatchObject({ mode: 'workspace-write', denied: true })
  expect((await write('still denied', [extra])).sandbox).toMatchObject({ mode: 'workspace-write', denied: true })
  expect(await readFile(target, 'utf8')).toBe('retained')

  await runtime.release(owner)
  expect((await write('renewed', [extra])).error).toBeUndefined()
  expect(await readFile(target, 'utf8')).toBe('renewed')
})

// Windows ACL rejects additional roots before launching a process.
it.skipIf(process.platform === 'win32').each([...repls, retainedScript].flatMap(config => (['add', 'remove'] as const).map(change => ({ ...config, change }))))('uses current grants for the first $executionMode process with scoped REPL $replScoped after a syntax error and grant $change', async ({ change, ...config }) => {
  const { root, cwd, ctx, runtime, owner } = await setup('workspace-write', config)
  const extra = join(root, 'extra')
  await mkdir(extra)
  const target = join(extra, 'memory.txt')
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('first-launch-grants'), meta: { cwd } })
  const request = { bindings: [], stateOwner: owner }
  const remove = change === 'remove' ? ctx.sandboxPolicy.registerWritableRoot(session, extra) : undefined
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  onTestFinished(() => { spawn.mockRestore() })
  expect((await runtime.run(runtime.resolve({
    ...request, program: 'const =', sandboxPolicy: ctx.sandboxPolicy.resolve({ session }),
  }))).error?.kind).toBe('exception')
  expect(spawn).not.toHaveBeenCalled()
  if (change === 'add') ctx.sandboxPolicy.registerWritableRoot(session, extra)
  else remove?.()

  const result = await runtime.run(runtime.resolve({
    ...request, sandboxPolicy: ctx.sandboxPolicy.resolve({ session }),
    program: `await (await import("node:fs/promises")).writeFile(${JSON.stringify(target)}, "memory")`,
  }))
  expect(spawn).toHaveBeenCalledTimes(1)
  if (change === 'add') {
    expect(result.error).toBeUndefined()
    expect(await readFile(target, 'utf8')).toBe('memory')
  } else {
    expect(result.sandbox).toMatchObject({ mode: 'workspace-write', denied: true })
    await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it.each([{ executionMode: 'per-call' } as const, ...repls])('cancels active $executionMode execution with scoped REPL $replScoped after a synchronous policy change', async (config) => {
  const { ctx, cwd, runtime, owner } = await setup('workspace-write', config)
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('active-execution'), meta: { cwd } })
  const entered = Promise.withResolvers<undefined>()
  const pending = runtime.run(runtime.resolve({ program: 'await tools.ready({}); await new Promise(() => {})',
    stateOwner: owner, sandboxPolicy: ctx.sandboxPolicy.resolve({ session }),
    bindings: [{ global: 'tools', functions: { ready: async () => { entered.resolve(undefined); return null } } }],
  }))
  await entered.promise
  setSandboxMode(session, 'read-only')
  expect(ctx.sandboxPolicy.resolve({ session }).mode).toBe('read-only')
  expect((await pending).error?.kind).toBe('abort')
})
