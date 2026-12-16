/** Connection-opening progress the registry delivers to the calls waiting for an open. */

import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'
import ExecHostRegistry, {
  type ExecHostChannel, type ExecHostOpenContext, type ExecHostOpenProgressReporter,
} from '../src/index.ts'
import { HANDSHAKE_LIMITS, RpcPeer } from '../src/protocol.ts'
import { authReply } from './fixtures/auth.ts'

/** A channel whose in-process daemon answers the handshake. */
function daemonChannel(): ExecHostChannel {
  const input = new PassThrough()
  const output = new PassThrough()
  const peer = new RpcPeer(output, input, HANDSHAKE_LIMITS, async () => authReply())
  return {
    input, output, security: { kind: 'authenticated-transport' }, ended: peer.closed,
    close: () => { input.destroy(); output.end() },
  }
}

/** A Context-owned registry with one handle. */
function fixture() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const registry = new ExecHostRegistry(ctx, {
    maxFrameBytes: 1024, maxMessageBytes: 8192, maxPending: 4, cancelGraceMs: 1000, killGraceMs: 100, connectTimeoutMs: 5_000,
  })
  return { registry, handle: registry.handle('progress') }
}

/** A reporter that records each report as one line. */
function recorder(): { readonly lines: string[]; readonly progress: ExecHostOpenProgressReporter } {
  const lines: string[] = []
  return {
    lines,
    progress: {
      stage: (stage) => { lines.push(`stage ${stage}`) },
      log: (level, message) => { lines.push(`${level} ${message}`) },
    },
  }
}

describe('execution-host connection progress', () => {
  it('delivers the transport stages and lines, then the handshake stage and the started daemon', async () => {
    const { registry, handle } = fixture()
    registry.register({ handle, displayName: 'Progress host' }, {
      async open(context) {
        context.progress.stage('connect')
        context.progress.log('info', 'x'.repeat(3000))
        return daemonChannel()
      },
    })
    const { lines, progress } = recorder()
    await expect(registry.capabilities(handle, { signal: AbortSignal.timeout(5_000), progress })).resolves.toMatchObject({ home: '/' })
    expect(lines).toEqual([
      'stage connect',
      `info ${'x'.repeat(2000)}`,
      'stage start',
      `info Execution daemon 1.0.0-test started on ${process.platform}`,
    ])
    // The connection is open, so a later call reuses it and has nothing to report.
    const later = recorder()
    await registry.capabilities(handle, { signal: AbortSignal.timeout(5_000), progress: later.progress })
    expect(later.lines).toEqual([])
  })

  it('reports why an open failed as its last line', async () => {
    const { registry, handle } = fixture()
    registry.register({ handle, displayName: 'Broken host' }, {
      async open(context) {
        context.progress.stage('node')
        throw new Error('bootstrap failed')
      },
    })
    const { lines, progress } = recorder()
    await expect(registry.capabilities(handle, { signal: AbortSignal.timeout(5_000), progress })).rejects.toThrow('bootstrap failed')
    expect(lines).toEqual(['stage node', 'error bootstrap failed'])
  })

  it('reports to every call waiting for one open, from the moment each joined, and to none that left', async () => {
    const { registry, handle } = fixture()
    const opening = Promise.withResolvers<ExecHostOpenContext>()
    const channel = Promise.withResolvers<ExecHostChannel>()
    registry.register({ handle, displayName: 'Shared host' }, {
      open(context) {
        context.progress.stage('connect')
        opening.resolve(context)
        return channel.promise
      },
    })
    const first = recorder()
    const second = recorder()
    const leaving = new AbortController()
    const left = registry.capabilities(handle, { signal: leaving.signal, progress: first.progress })
    const { progress } = await opening.promise
    const joined = registry.capabilities(handle, { signal: AbortSignal.timeout(5_000), progress: second.progress })
    // A call without a reporter waits for the same open.
    const silent = registry.capabilities(handle, { signal: AbortSignal.timeout(5_000) })
    progress.stage('node')
    leaving.abort(new Error('stopped waiting'))
    await expect(left).rejects.toThrow('stopped waiting')
    progress.log('warn', 'slow mirror')
    channel.resolve(daemonChannel())
    await Promise.all([joined, silent])
    expect(first.lines).toEqual(['stage connect', 'stage node'])
    // The call that joined starts with the stage the open was in.
    expect(second.lines).toEqual([
      'stage connect', 'stage node', 'warn slow mirror', 'stage start', `info Execution daemon 1.0.0-test started on ${process.platform}`,
    ])
  })

  it('logs a reporter that throws and keeps reporting to the other calls', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const warnings: string[] = []
    ctx.logger.exporter({ export: (message) => { if (message.type === 'warn') warnings.push(String(message.args[0])) } })
    const registry = new ExecHostRegistry(ctx, {
      maxFrameBytes: 1024, maxMessageBytes: 8192, maxPending: 4, cancelGraceMs: 1000, killGraceMs: 100, connectTimeoutMs: 5_000,
    })
    const handle = registry.handle('progress')
    const opening = Promise.withResolvers<ExecHostOpenContext>()
    const channel = Promise.withResolvers<ExecHostChannel>()
    registry.register({ handle, displayName: 'Shared host' }, {
      open(context) {
        opening.resolve(context)
        return channel.promise
      },
    })
    const signal = AbortSignal.timeout(5_000)
    const broken = registry.capabilities(handle, {
      signal, progress: { stage: () => { throw new Error('reporter broke') }, log: () => {} },
    })
    const healthy = recorder()
    const { progress } = await opening.promise
    const joined = registry.capabilities(handle, { signal, progress: healthy.progress })
    progress.stage('connect')
    channel.resolve(daemonChannel())
    await expect(Promise.all([broken, joined])).resolves.toHaveLength(2)
    expect(healthy.lines.slice(0, 2)).toEqual(['stage connect', 'stage start'])
    expect(warnings).toEqual(Array.from({ length: 2 }, () => 'An execution-host progress reporter failed: reporter broke'))
  })

  it('clips a line without splitting a surrogate pair', async () => {
    const { registry, handle } = fixture()
    const long = `${'x'.repeat(1999)}😀tail`
    registry.register({ handle, displayName: 'Multibyte host' }, { open: async () => { throw new Error(long) } })
    const { lines, progress } = recorder()
    await expect(registry.capabilities(handle, { signal: AbortSignal.timeout(5_000), progress })).rejects.toThrow(long)
    expect(lines).toEqual([`error ${'x'.repeat(1999)}`])
  })
})
