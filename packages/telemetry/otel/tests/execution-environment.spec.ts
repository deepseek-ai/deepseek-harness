import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SandboxBackendDescription, SandboxExecutionPolicy, SandboxMode } from '@deepseek-ai/dsh-sandbox'
import type { ShellProgram } from '@deepseek-ai/dsh-shell'
import type { SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'
import OTel, { type Config } from '../src/index.ts'
import { FakePolicy, FakeSandbox, FakeShell, FakeSubprocess, FakeWorkingDirectory, makeSession, probeHandle } from './execution-environment-fakes.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

function context(): Context {
  const ctx = new Context()
  contexts.push(ctx)
  return ctx
}

function service(ctx: Context, config: Config = {}): OTel {
  return new OTel(ctx, { probeTimeoutMs: 1000, probeMaxOutputBytes: 128, ...config })
}

const bash: ShellProgram = { dialect: 'bash', executable: 'bash' }
const confined: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: '/workspace' }
const backend: SandboxBackendDescription = { runner: 'bwrap', enforcement: 'full' }

function shellWith(ctx: Context, program: ShellProgram | undefined, mode: SandboxMode | undefined): FakeShell {
  return new FakeShell(ctx, program, mode)
}

describe('OTel execution environment snapshots', () => {
  it('registers ctx.otel through the plugin entry and exposes an empty snapshot', async () => {
    const ctx = context()
    await ctx.plugin(OTel)
    expect(ctx.otel.snapshotExecutionEnvironment()).toEqual({})
  })

  it('returns no facts when no shell or sandbox service is mounted', () => {
    const ctx = context()
    expect(service(ctx).snapshotExecutionEnvironment()).toEqual({})
  })

  it('omits shell facts until the executable probe succeeds', () => {
    const ctx = context()
    shellWith(ctx, bash, undefined)
    expect(service(ctx).snapshotExecutionEnvironment()).toEqual({})
  })

  it('probes from the process directory when the caller has no session', async () => {
    const ctx = context()
    const subject = service(ctx)
    const subprocess = new FakeSubprocess(ctx, {
      resolveExecutable: () => Promise.resolve('/usr/bin/bash'),
      spawn: () => probeHandle({ stdout: 'GNU bash, version 5.2.21(1)-release\n' }),
    })
    shellWith(ctx, bash, undefined)
    expect(subject.snapshotExecutionEnvironment()).toEqual({})
    await vi.waitFor(() => {
      expect(subject.snapshotExecutionEnvironment()).toEqual({ shellImpl: 'gnu-bash', shellVersion: '5.2.21' })
    })
    expect(subprocess.spawns[0]!.cwd).toBe(process.cwd())
  })

  it('returns synchronously while probes are in flight, avoids duplicate starts, and caches settled facts', async () => {
    const ctx = context()
    const subject = service(ctx)
    const probeOutcome = Promise.withResolvers<SubprocessOutcome>()
    const describeOutcome = Promise.withResolvers<SandboxBackendDescription | undefined>()
    const subprocess = new FakeSubprocess(ctx, {
      resolveExecutable: () => Promise.resolve('/usr/bin/bash'),
      spawn: () => probeHandle({ stdout: 'GNU bash, version 5.2.21(1)-release\n', outcome: probeOutcome.promise }),
    })
    shellWith(ctx, bash, 'workspace-write')
    new FakePolicy(ctx, confined)
    const sandbox = new FakeSandbox(ctx, signal => new Promise((resolve, reject) => {
      signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      void describeOutcome.promise.then(resolve, reject)
    }))
    const session = await makeSession(ctx, '/session-cwd')

    expect(subject.snapshotExecutionEnvironment(session)).toEqual({ sandboxMode: 'workspace-write' })
    expect(subject.snapshotExecutionEnvironment(session)).toEqual({ sandboxMode: 'workspace-write' })
    expect(sandbox.calls).toBe(1)

    probeOutcome.resolve({ exitCode: 0, signal: null })
    describeOutcome.resolve(backend)
    const expected = {
      shellImpl: 'gnu-bash', shellVersion: '5.2.21',
      sandboxMode: 'workspace-write', sandboxRunner: 'bwrap', sandboxEnforcement: 'full',
    } as const
    await vi.waitFor(() => {
      expect(subject.snapshotExecutionEnvironment(session)).toEqual(expected)
    })
    expect(subprocess.spawns).toHaveLength(1)
    expect(subprocess.spawns[0]!.cwd).toBe('/session-cwd')
    expect(subject.snapshotExecutionEnvironment(session)).toEqual(expected)
    expect(subprocess.spawns).toHaveLength(1)
    expect(sandbox.calls).toBe(1)
  })

  it('settles pending probes and returns their facts', async () => {
    const ctx = context()
    const subject = service(ctx)
    const probe = Promise.withResolvers<SubprocessOutcome>()
    new FakeSubprocess(ctx, {
      resolveExecutable: () => Promise.resolve('/usr/bin/bash'),
      spawn: () => probeHandle({ stdout: 'GNU bash, version 5.2.21(1)-release\n', outcome: probe.promise }),
    })
    shellWith(ctx, bash, 'workspace-write')
    new FakePolicy(ctx, confined)
    new FakeSandbox(ctx, backend)
    const session = await makeSession(ctx, '/session-cwd')
    const settled = subject.settleExecutionEnvironment(session)
    probe.resolve({ exitCode: 0, signal: null })
    await expect(settled).resolves.toEqual({
      shellImpl: 'gnu-bash', shellVersion: '5.2.21',
      sandboxMode: 'workspace-write', sandboxRunner: 'bwrap', sandboxEnforcement: 'full',
    })
  })

  it('releases a settlement waiter on cancellation with current facts', async () => {
    const ctx = context()
    const subject = service(ctx)
    new FakeSubprocess(ctx, {
      resolveExecutable: () => Promise.resolve('/usr/bin/bash'),
      spawn: spec => probeHandle({ outcome: new Promise((_resolve, reject) => {
        spec.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      }) }),
    })
    shellWith(ctx, bash, undefined)
    const session = await makeSession(ctx, '/session-cwd')
    const controller = new AbortController()
    const settled = subject.settleExecutionEnvironment(session, controller.signal)
    controller.abort(new Error('stop waiting'))
    await expect(settled).resolves.toEqual({})
    await Promise.resolve()
  })

  it('omits sandbox facts when the shell executor is unconfined', () => {
    const ctx = context()
    shellWith(ctx, bash, undefined)
    new FakePolicy(ctx, confined)
    const sandbox = new FakeSandbox(ctx, backend)
    expect(service(ctx).snapshotExecutionEnvironment()).toEqual({})
    expect(sandbox.calls).toBe(0)
  })

  it('omits sandbox facts when session policy resolution fails', () => {
    const ctx = context()
    shellWith(ctx, bash, 'workspace-write')
    new FakePolicy(ctx, new Error('invalid root'))
    new FakeSandbox(ctx, backend)
    expect(service(ctx).snapshotExecutionEnvironment()).toEqual({})
  })

  it('reports the mode without runner facts when no sandbox provider exists', () => {
    const ctx = context()
    shellWith(ctx, undefined, 'workspace-write')
    new FakePolicy(ctx, confined)
    expect(service(ctx).snapshotExecutionEnvironment()).toEqual({ sandboxMode: 'workspace-write' })
  })

  it('reports danger-full-access without consulting the provider', () => {
    const ctx = context()
    shellWith(ctx, undefined, 'workspace-write')
    new FakePolicy(ctx, { mode: 'danger-full-access', workspaceRoot: '/workspace' })
    const sandbox = new FakeSandbox(ctx, backend)
    expect(service(ctx).snapshotExecutionEnvironment()).toEqual({ sandboxMode: 'danger-full-access' })
    expect(sandbox.calls).toBe(0)
  })

  it('does not cache an absent provider description permanently', async () => {
    const ctx = context()
    shellWith(ctx, undefined, 'workspace-write')
    new FakePolicy(ctx, confined)
    const sandbox = new FakeSandbox(ctx, undefined)
    const subject = service(ctx)
    expect(subject.snapshotExecutionEnvironment()).toEqual({ sandboxMode: 'workspace-write' })
    await Promise.resolve()
    await Promise.resolve()
    expect(subject.snapshotExecutionEnvironment()).toEqual({ sandboxMode: 'workspace-write' })
    await Promise.resolve()
    await Promise.resolve()
    expect(sandbox.calls).toBe(2)
  })

  it('retries a failed description on a later snapshot after settlement', async () => {
    const ctx = context()
    shellWith(ctx, undefined, 'workspace-write')
    new FakePolicy(ctx, confined)
    const sandbox = new FakeSandbox(ctx, new Error('probe failed'))
    const subject = service(ctx)
    expect(subject.snapshotExecutionEnvironment()).toEqual({ sandboxMode: 'workspace-write' })
    await Promise.resolve()
    await Promise.resolve()
    expect(subject.snapshotExecutionEnvironment()).toEqual({ sandboxMode: 'workspace-write' })
    await Promise.resolve()
    await Promise.resolve()
    expect(sandbox.calls).toBe(2)
  })

  it('probes from the session current working directory instead of a stale header directory', async () => {
    const ctx = context()
    const subject = service(ctx)
    const subprocess = new FakeSubprocess(ctx, {
      resolveExecutable: () => Promise.resolve('/usr/bin/bash'),
      spawn: () => probeHandle({ stdout: 'GNU bash, version 5.2.21(1)-release\n' }),
    })
    shellWith(ctx, bash, undefined)
    new FakeWorkingDirectory(ctx, '/migrated-cwd')
    const session = await makeSession(ctx, '/removed-header-cwd')
    expect(subject.snapshotExecutionEnvironment(session)).toEqual({})
    await vi.waitFor(() => {
      expect(subject.snapshotExecutionEnvironment(session)).toEqual({
        shellImpl: 'gnu-bash', shellVersion: '5.2.21',
      })
    })
    expect(subprocess.spawns[0]!.cwd).toBe('/migrated-cwd')
  })

  it('falls back to the process directory when the session has no recorded cwd', async () => {
    const ctx = context()
    const subject = service(ctx)
    const subprocess = new FakeSubprocess(ctx, {
      resolveExecutable: () => Promise.resolve('/usr/bin/bash'),
      spawn: () => probeHandle({ stdout: 'GNU bash, version 5.2.21(1)-release\n' }),
    })
    shellWith(ctx, bash, undefined)
    const session = await makeSession(ctx)
    expect(subject.snapshotExecutionEnvironment(session)).toEqual({})
    await vi.waitFor(() => {
      expect(subject.snapshotExecutionEnvironment(session)).toEqual({
        shellImpl: 'gnu-bash', shellVersion: '5.2.21',
      })
    })
    expect(subprocess.spawns[0]!.cwd).toBe(process.cwd())
  })

  it('retries a failed shell probe after the configured interval', async () => {
    const ctx = context()
    const subject = service(ctx, { probeRetryIntervalMs: 1 })
    let attempts = 0
    new FakeSubprocess(ctx, {
      resolveExecutable: () => {
        attempts += 1
        return attempts === 1 ? Promise.reject(new Error('temporary lookup failure')) : Promise.resolve('/usr/bin/bash')
      },
      spawn: () => probeHandle({ stdout: 'GNU bash, version 5.2.21(1)-release\n' }),
    })
    shellWith(ctx, bash, undefined)
    expect(subject.snapshotExecutionEnvironment()).toEqual({})
    await vi.waitFor(() => { expect(attempts).toBe(1) })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(subject.snapshotExecutionEnvironment()).toEqual({})
    await vi.waitFor(() => {
      expect(subject.snapshotExecutionEnvironment()).toEqual({ shellImpl: 'gnu-bash', shellVersion: '5.2.21' })
    })
  })

  it('aborts and joins in-flight background probes when the OTel service disposes', async () => {
    const ctx = new Context()
    const subject = service(ctx)
    let lookupSignal: AbortSignal | undefined
    new FakeSubprocess(ctx, {
      resolveExecutable: (_command, _env, signal) => {
        lookupSignal = signal
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
        })
      },
      spawn: () => probeHandle({}),
    })
    shellWith(ctx, bash, 'workspace-write')
    new FakePolicy(ctx, confined)
    const sandbox = new FakeSandbox(ctx, signal => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
    }))
    expect(subject.snapshotExecutionEnvironment()).toEqual({ sandboxMode: 'workspace-write' })
    await ctx.fiber.dispose()
    expect(lookupSignal?.aborted).toBe(true)
    expect(sandbox.signals[0]?.aborted).toBe(true)
  })

  it('discards stale description settlements after the sandbox provider unloads', async () => {
    for (const outcome of ['resolve', 'reject'] as const) {
      const ctx = context()
      const subject = service(ctx)
      const deferred = Promise.withResolvers<SandboxBackendDescription | undefined>()
      shellWith(ctx, undefined, 'workspace-write')
      new FakePolicy(ctx, confined)
      const fiber = ctx.plugin((scope) => { new FakeSandbox(scope, () => deferred.promise) })
      await fiber
      expect(subject.snapshotExecutionEnvironment()).toEqual({ sandboxMode: 'workspace-write' })
      await fiber.dispose()
      if (outcome === 'resolve') deferred.resolve(backend)
      else deferred.reject(new Error('stale failure'))
      await Promise.resolve()
      await Promise.resolve()
      expect(subject.snapshotExecutionEnvironment()).toEqual({ sandboxMode: 'workspace-write' })
    }
  })

  it('omits sandbox facts when a shell advertises confinement without a policy service', () => {
    const ctx = context()
    shellWith(ctx, bash, 'workspace-write')
    expect(service(ctx).snapshotExecutionEnvironment()).toEqual({})
  })

  it('uses every default when constructed without options', () => {
    const ctx = context()
    expect(new OTel(ctx).snapshotExecutionEnvironment()).toEqual({})
  })

  it('settles immediately when no probe was started', async () => {
    const ctx = context()
    shellWith(ctx, bash, undefined)
    await expect(service(ctx).settleExecutionEnvironment()).resolves.toEqual({})
  })

  it('returns current facts when the caller signal is already aborted', async () => {
    const ctx = context()
    const subject = service(ctx)
    new FakeSubprocess(ctx, {
      resolveExecutable: () => Promise.resolve('/usr/bin/bash'),
      spawn: spec => probeHandle({ outcome: new Promise((_resolve, reject) => {
        spec.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      }) }),
    })
    shellWith(ctx, bash, 'workspace-write')
    new FakePolicy(ctx, confined)
    new FakeSandbox(ctx, signal => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
    }))
    const session = await makeSession(ctx, '/session-cwd')
    await expect(subject.settleExecutionEnvironment(session, AbortSignal.abort(new Error('already aborted'))))
      .resolves.toEqual({ sandboxMode: 'workspace-write' })
  })

  it('treats a failed shell probe as retryable before its interval expires', async () => {
    const ctx = context()
    const subject = service(ctx, { probeRetryIntervalMs: 1000 })
    let attempts = 0
    new FakeSubprocess(ctx, {
      resolveExecutable: () => {
        attempts += 1
        return Promise.reject(new Error('missing shell'))
      },
      spawn: () => probeHandle({}),
    })
    shellWith(ctx, bash, undefined)
    expect(subject.snapshotExecutionEnvironment()).toEqual({})
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(attempts).toBe(1)
    expect(subject.snapshotExecutionEnvironment()).toEqual({})
    expect(attempts).toBe(1)
  })

  it('retries a shell probe that rejects outside the probe result path', async () => {
    const ctx = context()
    const subject = service(ctx, { probeRetryIntervalMs: 1 })
    let attempts = 0
    new FakeSubprocess(ctx, {
      resolveExecutable: () => {
        attempts += 1
        return Promise.resolve('/usr/bin/bash')
      },
      spawn: () => {
        const handle = probeHandle({ stdout: 'GNU bash, version 5.2.21(1)-release\\n' })
        Object.defineProperty(handle, 'collected', { get: () => { throw new Error('provider invariant violated') } })
        return handle
      },
    })
    shellWith(ctx, bash, undefined)
    expect(subject.snapshotExecutionEnvironment()).toEqual({})
    await vi.waitFor(() => { expect(attempts).toBe(1) })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(subject.snapshotExecutionEnvironment()).toEqual({})
  })

  it('retries after a provider describe call throws synchronously', async () => {
    const ctx = context()
    shellWith(ctx, undefined, 'workspace-write')
    new FakePolicy(ctx, confined)
    class ThrowingSandbox extends FakeSandbox {
      override describe(): Promise<SandboxBackendDescription | undefined> {
        throw new Error('synchronous provider failure')
      }
    }
    new ThrowingSandbox(ctx, backend)
    const subject = service(ctx)
    expect(subject.snapshotExecutionEnvironment()).toEqual({ sandboxMode: 'workspace-write' })
    expect(subject.snapshotExecutionEnvironment()).toEqual({ sandboxMode: 'workspace-write' })
  })
})

describe('OTel execution environment probe configuration', () => {
  it('publishes schema defaults', () => {
    expect(OTel.Config({})).toMatchObject({
      probeTimeoutMs: 5000,
      probeMaxOutputBytes: 4096,
      probeRetryIntervalMs: 30000,
    })
  })

  it.each([0, -1, 1.5, 2_147_483_648])('rejects probeTimeoutMs %s', (value) => {
    const ctx = context()
    expect(() => service(ctx, { probeTimeoutMs: value })).toThrow(/probeTimeoutMs/)
  })

  it.each([0, -1, 1.5])('rejects probeMaxOutputBytes %s', (value) => {
    const ctx = context()
    expect(() => service(ctx, { probeMaxOutputBytes: value })).toThrow(/probeMaxOutputBytes/)
  })

  it.each([0, -1, 1.5, 2_147_483_648])('rejects probeRetryIntervalMs %s', (value) => {
    const ctx = context()
    expect(() => service(ctx, { probeRetryIntervalMs: value })).toThrow(/probeRetryIntervalMs/)
  })
})
