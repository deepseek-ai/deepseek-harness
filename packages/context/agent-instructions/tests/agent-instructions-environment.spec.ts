/**
 * While a Session's tool calls target a non-local environment, its project instruction chain comes from that
 * environment's checkout, read through a real in-process daemon; user-global instructions stay on the host.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as AgentInstructions from '@deepseek-ai/dsh-agent-instructions'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import EnvironmentRegistry, { type EnvironmentTransport } from '@deepseek-ai/dsh-environment'
import { serveConnection } from '@deepseek-ai/dsh-environment/src/daemon.ts'
import { createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import type { ToolEnvironmentId, ToolExecution, ToolExecutionToken } from '@deepseek-ai/dsh-tools'

/** Every temp dir created by this file, removed after each test. */
const tempDirs: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function write(path: string, content: string): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

/** A host home and two checkouts whose instruction chains differ. */
async function checkouts(): Promise<{ local: string; remote: string }> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-instructions-environment-')))
  tempDirs.push(dir)
  const home = join(dir, 'home')
  const local = join(dir, 'local')
  const remote = join(dir, 'remote')
  await write(join(home, 'AGENTS.md'), 'user-global rule')
  vi.stubEnv('DSH_HOME', home)
  vi.stubEnv('DSH_AGENTS_HOME', join(dir, 'agents-home'))
  await mkdir(join(local, '.git'), { recursive: true })
  await write(join(local, 'AGENTS.md'), 'local checkout rule')
  await mkdir(join(remote, '.git'), { recursive: true })
  await write(join(remote, 'AGENTS.md'), 'remote checkout rule')
  await write(join(remote, 'sub/AGENTS.md'), 'remote sub rule')
  await write(join(remote, 'sub/deep/AGENTS.md'), 'remote deep rule')
  return { local, remote }
}

/** A transport whose daemon serves this process's files. */
const inProcess: EnvironmentTransport = {
  async open() {
    const toDaemon = new PassThrough()
    const toHost = new PassThrough()
    const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
    return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
  },
}

async function setup(local: string, transport: EnvironmentTransport | undefined): Promise<{ ctx: Context; agent: Agent }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  if (transport !== undefined) {
    await ctx.plugin(EnvironmentRegistry, {
      maxFrameBytes: 64 * 1024, maxMessageBytes: 1024 * 1024, maxPending: 8,
      cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
    })
    const registry = ctx.get('environments')!
    ctx.effect(() => registry.register({ handle: registry.handle('build'), displayName: 'Build host' }, transport))
  }
  await ctx.plugin(AgentInstructions, { maxBytes: 65536 })
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(brandString<SessionId>('instructions-environment'), {}, { cwd: local })
  return { ctx, agent }
}

let nextTurn = 1

/** Run one model step with a user prompt and record what enters the request. */
async function step(ctx: Context, agent: Agent, signal = new AbortController().signal): Promise<UserMessage[]> {
  const turn = nextTurn++
  const prompt = createUserMessage({ content: [{ type: 'text', text: `turn ${turn}` }], source: { kind: 'user' } })
  const decision = await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { modelSelection: { provider: 'mock', model: 'mock' }, messages: [prompt], turn, step: 1, signal },
    () => Promise.resolve({ kind: 'enter' as const, messages: [prompt] }),
  )
  const entered = decision.kind === 'enter' ? decision.messages : []
  for (const message of entered) agent.session.append('user/message', message, { surfaceOp: 'append' })
  return entered.filter(message => message.source.kind === 'agent-instructions')
}

function text(messages: readonly UserMessage[]): string {
  return messages.flatMap(message => message.content.map(block => block.type === 'text' ? block.text : '')).join('\n')
}

describe('workspace instructions of the selected checkout', () => {
  it('replaces the baseline with the selected checkout\'s chain at each switch and keeps user-global instructions from the host', async () => {
    const { local, remote } = await checkouts()
    const { ctx, agent } = await setup(local, inProcess)
    try {
      const first = text(await step(ctx, agent))
      expect(first).toContain('user-global rule')
      expect(first).toContain('local checkout rule')

      agent.session.append('workspace-root/change', { cwd: local, environment: { id: 'build', cwd: join(remote, 'sub') } })
      const switched = await step(ctx, agent)
      const source = switched[0]?.source
      expect(source).toMatchObject({ baseline: true })
      expect(source !== undefined && 'baselineIdentity' in source ? source.baselineIdentity : '').toContain('"environment":"build"')
      const remoteText = text(switched)
      expect(remoteText).toContain('This complete workspace instruction baseline replaces all earlier workspace instruction baselines.')
      expect(remoteText).toContain('user-global rule')
      expect(remoteText).toContain('Instructions from: AGENTS.md\n\nremote checkout rule')
      expect(remoteText).toContain(`Instructions from: ${join('sub', 'AGENTS.md')}\n\nremote sub rule`)
      expect(remoteText).not.toContain('local checkout rule')
      expect(await step(ctx, agent)).toEqual([])

      agent.session.append('workspace-root/change', { cwd: local })
      const back = text(await step(ctx, agent))
      expect(back).toContain('This complete workspace instruction baseline replaces all earlier workspace instruction baselines.')
      expect(back).toContain('user-global rule')
      expect(back).toContain('local checkout rule')
      expect(back).not.toContain('remote')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('projects nested instructions for a file touched in the selected checkout', async () => {
    const { local, remote } = await checkouts()
    const { ctx, agent } = await setup(local, inProcess)
    try {
      const cwd = join(remote, 'sub')
      agent.session.append('workspace-root/change', { cwd: local, environment: { id: 'build', cwd } })
      await step(ctx, agent)
      const execution: ToolExecution = {
        token: Symbol('remote-read') as ToolExecutionToken,
        callId: brandString<ToolCallId>('remote-read'),
        rootCallId: brandString<ToolCallId>('remote-read'),
        name: 'read',
        arguments: { file_path: join('deep', 'file.txt') },
        agent,
        signal: new AbortController().signal,
        environment: { id: brandString<ToolEnvironmentId>('build'), cwd },
      }
      ctx.emit('tools/result', execution, { content: [{ type: 'text', text: 'ok' }], isError: false, value: null })
      const nested = await vi.waitFor(() => {
        const found = agent.inbox.nextStep.find(message => message.source.kind === 'agent-instructions')
        expect(found).toBeDefined()
        return found!
      }, { timeout: 10_000 })
      expect(text([nested])).toContain(`Additional instructions from: ${join('sub', 'deep', 'AGENTS.md')}`)
      expect(text([nested])).toContain('remote deep rule')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('keeps the visible instructions while the selected checkout cannot be read', async () => {
    const { local, remote } = await checkouts()
    const unregistered = await setup(local, undefined)
    const unreachable = await setup(local, { open: () => Promise.reject(new Error('host is down')) })
    try {
      for (const { ctx, agent } of [unregistered, unreachable]) {
        const warn = vi.spyOn(ctx.logger, 'warn')
        expect(text(await step(ctx, agent))).toContain('local checkout rule')
        agent.session.append('workspace-root/change', { cwd: local, environment: { id: 'build', cwd: remote } })
        expect(await step(ctx, agent)).toEqual([])
        expect(warn).toHaveBeenCalledWith('workspace instructions of environment %s are unavailable: %o', 'build', expect.any(Error))
      }
    } finally {
      await unregistered.ctx.fiber.dispose()
      await unreachable.ctx.fiber.dispose()
    }
  }, 30_000)

  it('rejects with the step\'s abort reason when the step is cancelled while the checkout is read', async () => {
    const { local, remote } = await checkouts()
    const opening = Promise.withResolvers<undefined>()
    const { ctx, agent } = await setup(local, {
      open: ({ signal }) => {
        opening.resolve(undefined)
        return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(new Error('open aborted')) }, { once: true }) })
      },
    })
    try {
      agent.session.append('workspace-root/change', { cwd: local, environment: { id: 'build', cwd: remote } })
      const controller = new AbortController()
      const pending = step(ctx, agent, controller.signal)
      await opening.promise
      const reason = new Error('step cancelled')
      controller.abort(reason)
      await expect(pending).rejects.toBe(reason)
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)
})
