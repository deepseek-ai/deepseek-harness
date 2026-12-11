/**
 * While a Session's tool calls target a non-local execution host, its project instruction chain comes from that
 * execution host's checkout in one snapshot RPC through a real in-process daemon; user-global instructions stay on the
 * local host. While the model can switch hosts, every instruction path names the host of its file. While it cannot,
 * the execution host is the agent's only machine, and the same RPC also reads the user-global files in that host's
 * home directory, which render by their absolute path.
 */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as nodePath from 'node:path'
import { join, sep } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as AgentInstructions from '@deepseek-ai/dsh-agent-instructions'
import { inspectProjectInstructions, snapshotFileSystem } from '@deepseek-ai/dsh-agent-instructions/src/snapshot.ts'
import {
  executionHostHomeFiles,
  scopeInstructionFile,
  type InstructionFileSystem,
} from '@deepseek-ai/dsh-agent-instructions/src/files.ts'
import {
  decodeScopeKey,
  escapeProjectDisplayPath,
  instructionCandidateGroup,
  instructionScopeKey,
  inUserGlobalChain,
  renderAgentInstructionSet,
  renderInstructionChanges,
  scopeForDisplayPath,
} from '@deepseek-ai/dsh-agent-instructions/src/render.ts'
import { resolveConfig } from '@deepseek-ai/dsh-agent-instructions/src/config.ts'
import { instructionContentSha1 } from '@deepseek-ai/dsh-agent-instructions/src/digest.ts'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry, { type ExecHostTransport } from '@deepseek-ai/dsh-exec-host'
import { serveConnection } from '@deepseek-ai/dsh-exec-host/src/daemon.ts'
import { FsError, FsVersion } from '@deepseek-ai/dsh-fs'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { createAssistantMessage, createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import type { ExecHostPolicyService } from '@deepseek-ai/dsh-exec-host-policy'
import type { ToolHostId, ToolExecution, ToolExecutionToken } from '@deepseek-ai/dsh-tools'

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

/**
 * A harness home, two checkouts whose instruction chains differ, and the empty home directory that the in-process
 * daemon reports for the execution host.
 */
async function checkouts(): Promise<{ local: string; remote: string; hostHome: string }> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-instructions-exec-host-')))
  tempDirs.push(dir)
  const home = join(dir, 'home')
  const local = join(dir, 'local')
  const remote = join(dir, 'remote')
  const hostHome = join(dir, 'host-home')
  await write(join(home, 'AGENTS.md'), 'user-global rule')
  vi.stubEnv('DSH_HOME', home)
  vi.stubEnv('DSH_AGENTS_HOME', join(dir, 'agents-home'))
  // The daemon serves this process, so its home directory is `os.homedir()` of this process.
  await mkdir(hostHome, { recursive: true })
  vi.stubEnv('HOME', hostHome)
  vi.stubEnv('USERPROFILE', hostHome)
  await mkdir(join(local, '.git'), { recursive: true })
  await write(join(local, 'AGENTS.md'), 'local checkout rule')
  await mkdir(join(remote, '.git'), { recursive: true })
  await write(join(remote, 'AGENTS.md'), 'remote checkout rule')
  await write(join(remote, 'sub/AGENTS.md'), 'remote sub rule')
  await write(join(remote, 'sub/deep/AGENTS.md'), 'remote deep rule')
  return { local, remote, hostHome }
}

/** The user-global instruction files in a home directory of the execution host, as headings show them. */
function homeFilesOf(hostHome: string): { dsh: string; agents: string } {
  return { dsh: join(hostHome, '.dsh', 'AGENTS.md'), agents: join(hostHome, '.agents', 'AGENTS.md') }
}

/**
 * Give this machine the default user-global roots of the execution host's home directory, as when both machines give
 * the user one home path; this machine's files then show as `~/.dsh/AGENTS.md` and `~/.agents/AGENTS.md`.
 */
function shareHomePath(hostHome: string): void {
  vi.stubEnv('DSH_HOME', join(hostHome, '.dsh'))
  vi.stubEnv('DSH_AGENTS_HOME', join(hostHome, '.agents'))
}

/**
 * Serve this machine's files under `hostHome` from `thisMachine`, so a path there names one file on this machine and
 * another on the execution host, whose in-process daemon reads the real directory.
 */
function separateMachines(ctx: Context, hostHome: string, thisMachine: string): void {
  const files = ctx.get('fs')!
  const resolve = files.resolve.bind(files)
  vi.spyOn(files, 'resolve').mockImplementation((path, options) => {
    const inHome = nodePath.relative(hostHome, path)
    return resolve(inHome.startsWith('..') || nodePath.isAbsolute(inHome) ? path : join(thisMachine, inHome), options)
  })
}

const ADDITIONAL_GUIDANCE = 'Use them as guidance when relevant; more specific instructions take precedence. '
  + 'They do not override system, developer, or direct user instructions.'

/** A transport whose daemon serves this process's files. */
const inProcess: ExecHostTransport = {
  async open() {
    const toDaemon = new PassThrough()
    const toHost = new PassThrough()
    const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
    return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
  },
}

/** What the instructions reads from `ctx.execHostPolicy`; a test changes `canSwitch` between requests. */
interface HostSwitch extends Pick<ExecHostPolicyService, 'canSwitchHosts' | 'localAlias'> {
  /** Whether the model of every Session can switch hosts. */
  canSwitch: boolean
}

/** A `ctx.execHostPolicy` double that names the local host `local`. */
function hostSwitching(canSwitch: boolean): HostSwitch {
  const double: HostSwitch = { canSwitch, localAlias: 'local', canSwitchHosts: () => double.canSwitch }
  return double
}

async function setup(
  local: string,
  transport: ExecHostTransport | undefined,
  options?: { maxBytes?: number; maxSourceBytes?: number; maxMessageBytes?: number; countRpcs?: boolean; hostSwitch?: HostSwitch },
): Promise<{ ctx: Context; agent: Agent; rpcCalls: unknown[]; disposeHost?: () => void }> {
  const ctx = new Context()
  const rpcCalls: unknown[] = []
  let disposeHost: (() => void) | undefined
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  // The service reports what the instructions read; the switch-style plugin around it is not needed here.
  if (options?.hostSwitch !== undefined) ctx.provide('execHostPolicy', options.hostSwitch)
  if (transport !== undefined) {
    await ctx.plugin(ExecHostRegistry, {
      maxFrameBytes: Math.min(64 * 1024, options?.maxMessageBytes ?? 1024 * 1024),
      maxMessageBytes: options?.maxMessageBytes ?? 1024 * 1024,
      maxPending: 8,
      cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
    })
    const registry = ctx.get('execHosts')!
    if (options?.countRpcs === true) {
      const originalDefine = registry.define.bind(registry)
      vi.spyOn(registry, 'define').mockImplementation((fn, defineOptions) => {
        const runner = originalDefine(fn, defineOptions)
        return (handle, args, runOptions) => {
          rpcCalls.push(args)
          return runner(handle, args, runOptions)
        }
      })
    }
    const unregister = registry.register({ handle: registry.handle('build'), displayName: 'Build host' }, transport)
    disposeHost = unregister
    ctx.effect(() => unregister)
  }
  await ctx.plugin(AgentInstructions, {
    maxBytes: options?.maxBytes ?? 65536,
    ...options?.maxSourceBytes === undefined ? {} : { maxSourceBytes: options.maxSourceBytes },
  })
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(brandString<SessionId>('instructions-exec-host'), {}, { cwd: local })
  return { ctx, agent, rpcCalls, ...disposeHost === undefined ? {} : { disposeHost } }
}

/** Host switching on, with the local host named `local`. */
const named = (): HostSwitch => hostSwitching(true)

/** Host switching off: a selected execution host is the agent's only machine. */
const single = (): HostSwitch => hostSwitching(false)

/** Create a real LocalFileSystem rooted at `cwd` and a disposer for direct snapshot unit tests. */
async function localFiles(cwd: string): Promise<{ files: LocalFileSystem; dispose: () => Promise<void> }> {
  const ctx = new Context()
  await ctx.plugin(LocalFileSystem, { cwd })
  return { files: ctx.fs as LocalFileSystem, dispose: () => ctx.fiber.dispose() }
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

/** Report a successful `read` of `path` on this machine and wait for the instruction message it queues. */
async function readOnThisMachine(ctx: Context, agent: Agent, path: string): Promise<void> {
  const execution: ToolExecution = {
    token: Symbol(path) as ToolExecutionToken,
    callId: brandString<ToolCallId>(`read-${path}`),
    rootCallId: brandString<ToolCallId>(`read-${path}`),
    name: 'read',
    arguments: { file_path: path },
    agent,
    signal: new AbortController().signal,
  }
  ctx.emit('tools/result', execution, { content: [{ type: 'text', text: 'ok' }], isError: false, value: null })
  await vi.waitFor(() => {
    expect(agent.inbox.nextStep.some(message => message.source.kind === 'agent-instructions')).toBe(true)
  }, { timeout: 10_000 })
}

describe('workspace instructions of the selected checkout', () => {
  it('replaces the baseline when the selected directory lies at another depth under its project root', async () => {
    const { local, remote } = await checkouts()
    const { ctx, agent } = await setup(local, inProcess)
    try {
      const first = text(await step(ctx, agent))
      expect(first).toContain('user-global rule')
      expect(first).toContain('local checkout rule')

      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: join(remote, 'sub') } })
      const switched = await step(ctx, agent)
      expect(switched[0]?.source).toMatchObject({ baseline: true })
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

  it('keeps the visible instructions across a switch between checkouts that hold the same instruction files', async () => {
    const { local, remote } = await checkouts()
    await write(join(remote, 'AGENTS.md'), 'local checkout rule')
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { countRpcs: true })
    try {
      expect(text(await step(ctx, agent))).toContain('local checkout rule')

      // The selected checkout is read in 1 RPC, without the file versions of the checkout left behind.
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      expect(await step(ctx, agent)).toEqual([])
      expect(rpcCalls).toHaveLength(1)
      expect(rpcCalls[0]).toHaveProperty('expectedVersions', {})
      // A later request skips the content of its unchanged files.
      expect(await step(ctx, agent)).toEqual([])
      expect(rpcCalls[1]).toHaveProperty(['expectedVersions', 'AGENTS.md'])

      agent.session.append('workspace-root/change', { cwd: local })
      expect(await step(ctx, agent)).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('sends only the added, removed, and edited instructions of the selected checkout', async () => {
    const { local, remote } = await checkouts()
    // `CLAUDE.md` is the same in both checkouts, `AGENTS.md` differs, and each checkout has one file the other lacks.
    await write(join(local, 'CLAUDE.md'), 'shared claude rule')
    await write(join(remote, 'CLAUDE.md'), 'shared claude rule')
    await write(join(local, 'AGENTS.local.md'), 'local overlay rule')
    await write(join(remote, 'CLAUDE.local.md'), 'remote overlay rule')
    const { ctx, agent } = await setup(local, inProcess)
    try {
      const first = text(await step(ctx, agent))
      expect(first).toContain('shared claude rule')
      expect(first).toContain('local overlay rule')

      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      const switched = await step(ctx, agent)
      expect(switched).toHaveLength(1)
      expect(switched[0]?.source).not.toHaveProperty('baseline')
      const changed = text(switched)
      expect(changed).toContain('Updated instructions from: AGENTS.md\n')
      expect(changed).toContain('remote checkout rule')
      expect(changed).toContain('Additional instructions from: CLAUDE.local.md\n')
      expect(changed).toContain('remote overlay rule')
      expect(changed).toContain('Instructions removed: AGENTS.local.md\n')
      expect(changed).not.toContain('shared claude rule')
      expect(changed).not.toContain('user-global rule')
      expect(await step(ctx, agent)).toEqual([])

      // The switch back reports the same three files against this machine's checkout.
      agent.session.append('workspace-root/change', { cwd: local })
      const back = text(await step(ctx, agent))
      expect(back).toContain('Updated instructions from: AGENTS.md\n')
      expect(back).toContain('local checkout rule')
      expect(back).toContain('Additional instructions from: AGENTS.local.md\n')
      expect(back).toContain('Instructions removed: CLAUDE.local.md\n')
      expect(back).not.toContain('shared claude rule')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('names the host of each instruction path while the model can switch hosts', async () => {
    const { local, remote } = await checkouts()
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { hostSwitch: named(), countRpcs: true })
    try {
      const first = text(await step(ctx, agent))
      expect(first).toContain('Instructions from: $DSH_HOME/AGENTS.md on host "local"\n\nuser-global rule')
      expect(first).toContain('Instructions from: AGENTS.md on host "local"\n\nlocal checkout rule')

      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: join(remote, 'sub') } })
      const switched = text(await step(ctx, agent))
      expect(switched).toContain('This complete workspace instruction baseline replaces all earlier workspace instruction baselines.')
      expect(switched).toContain('Instructions from: $DSH_HOME/AGENTS.md on host "local"\n\nuser-global rule')
      expect(switched).toContain('Instructions from: AGENTS.md on host "build"\n\nremote checkout rule')
      expect(switched).toContain(`Instructions from: ${join('sub', 'AGENTS.md')} on host "build"\n\nremote sub rule`)
      // An unchanged file is not read again.
      expect(await step(ctx, agent)).toEqual([])
      expect(rpcCalls.at(-1)).toHaveProperty(['expectedVersions', 'AGENTS.md'])

      // Later files name their host too, beside unchanged files in their directories; a removal names none, since
      // the file may have been on the host left behind.
      await write(join(process.env.DSH_AGENTS_HOME!, 'AGENTS.md'), 'shared rule')
      await write(join(remote, 'CLAUDE.md'), 'remote claude rule')
      await rm(join(remote, 'sub/AGENTS.md'))
      const changed = text(await step(ctx, agent))
      expect(changed).toContain('Additional instructions from: $DSH_AGENTS_HOME/AGENTS.md on host "local"')
      expect(changed).toContain('Additional instructions from: CLAUDE.md on host "build"')
      expect(changed).toContain(`Instructions removed: ${join('sub', 'AGENTS.md')}\n`)

      agent.session.append('workspace-root/change', { cwd: local })
      expect(text(await step(ctx, agent))).toContain('Instructions from: AGENTS.md on host "local"\n\nlocal checkout rule')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('names the selected host for an instruction that differs there and leaves an unchanged one as it was sent', async () => {
    const { local, remote } = await checkouts()
    await write(join(local, 'CLAUDE.md'), 'shared claude rule')
    await write(join(remote, 'CLAUDE.md'), 'shared claude rule')
    const { ctx, agent } = await setup(local, inProcess, { hostSwitch: named() })
    try {
      expect(text(await step(ctx, agent))).toContain('Instructions from: CLAUDE.md on host "local"\n\nshared claude rule')

      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      const switched = text(await step(ctx, agent))
      expect(switched).toContain('Updated instructions from: AGENTS.md on host "build"\n')
      expect(switched).toContain('remote checkout rule')
      // `CLAUDE.md` holds the same content on both hosts, so its heading keeps naming the host it was read on.
      expect(switched).not.toContain('CLAUDE.md')
      expect(await step(ctx, agent)).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('adds the execution host\'s home files when host switching is turned off and removes them when it is turned on', async () => {
    const { local, remote, hostHome } = await checkouts()
    const home = homeFilesOf(hostHome)
    await write(home.dsh, 'host home rule')
    const hostSwitch = named()
    const { ctx, agent } = await setup(local, inProcess, { hostSwitch })
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      expect(text(await step(ctx, agent))).not.toContain('host home rule')

      // The visible instructions stay as they were sent, and the home file joins them as a user-global instruction.
      hostSwitch.canSwitch = false
      const joined = await step(ctx, agent)
      expect(joined[0]?.source).not.toMatchObject({ baseline: true })
      expect(text(joined)).not.toContain('Updated instructions from:')
      expect(text(joined)).toContain(
        `Additional instructions from: ${home.dsh}\n\nThese user-global instructions apply to all work. ${ADDITIONAL_GUIDANCE}\n\nhost home rule`,
      )
      const source = joined[0]?.source
      expect(source?.kind === 'agent-instructions' ? source.changes : []).toContainEqual({
        action: 'set', scope: `${join(hostHome, '.dsh')}\u0000AGENTS.md`, path: home.dsh, digest: instructionContentSha1('host home rule'),
      })

      hostSwitch.canSwitch = true
      const switched = text(await step(ctx, agent))
      expect(switched).toContain(`Instructions removed: ${home.dsh}\n`)
      expect(switched).not.toContain('host home rule')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('keeps this machine\'s user-global instructions and adds the execution host\'s home files while it is the only machine', async () => {
    const { local, remote, hostHome } = await checkouts()
    const home = homeFilesOf(hostHome)
    // The two home files hold the same content after trimming, which renders once.
    await write(home.dsh, 'host home rule')
    await write(home.agents, '\nhost home rule\n')
    const { ctx, agent } = await setup(local, inProcess, { hostSwitch: single() })
    try {
      const first = text(await step(ctx, agent))
      expect(first).toContain('Instructions from: $DSH_HOME/AGENTS.md\n\nuser-global rule')
      expect(first).not.toContain('host home rule')

      // The baseline stays: the home file joins the user-global chain, and the checkout's file replaces this machine's.
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      const replaced = 'This file changed after it was loaded. Use the following content instead of the previously loaded instructions from this file.'
      expect(text(await step(ctx, agent))).toBe([
        '<system-reminder>',
        `Additional instructions from: ${home.dsh}`, '', `These user-global instructions apply to all work. ${ADDITIONAL_GUIDANCE}`, '', 'host home rule', '',
        'Updated instructions from: AGENTS.md', '', replaced, '', 'remote checkout rule',
        '</system-reminder>',
      ].join('\n'))
      expect(await step(ctx, agent)).toEqual([])

      agent.session.append('workspace-root/change', { cwd: local })
      const back = await step(ctx, agent)
      const source = back[0]?.source
      expect(source?.kind === 'agent-instructions' ? source.changes : []).toContainEqual({
        action: 'remove', scope: `${join(hostHome, '.dsh')}\u0000AGENTS.md`, path: home.dsh,
      })
      expect(text(back)).toContain(`Instructions removed: ${home.dsh}\n`)
      expect(text(back)).toContain('Updated instructions from: AGENTS.md\n')
      expect(text(back)).toContain('local checkout rule')
      expect(text(back)).not.toContain('host home rule')
      expect(text(back)).not.toContain('user-global rule')
      expect(await step(ctx, agent)).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('reconciles the execution host\'s home files in the 1 snapshot RPC of each request over one connection', async () => {
    const { local, remote, hostHome } = await checkouts()
    const home = homeFilesOf(hostHome)
    await write(home.dsh, 'host home rule')
    let opens = 0
    const counted: ExecHostTransport = { open: (options) => { opens += 1; return inProcess.open(options) } }
    const { ctx, agent, rpcCalls } = await setup(local, counted, { countRpcs: true, hostSwitch: single() })
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      expect(text(await step(ctx, agent))).toContain(`Instructions from: ${home.dsh}\n\nhost home rule`)
      expect(rpcCalls).toHaveLength(1)
      expect(rpcCalls[0]).toMatchObject({ homeFiles: [home.dsh, home.agents] })

      // An unchanged home file is neither streamed nor sent to the model again.
      expect(await step(ctx, agent)).toEqual([])
      expect(rpcCalls).toHaveLength(2)
      expect((rpcCalls[1] as { expectedVersions: Record<string, string> }).expectedVersions).toHaveProperty([home.dsh])

      await write(home.agents, 'shared host rule')
      expect(text(await step(ctx, agent))).toContain(
        `Additional instructions from: ${home.agents}\n\nThese user-global instructions apply to all work. ${ADDITIONAL_GUIDANCE}\n\nshared host rule`,
      )

      await write(home.dsh, 'edited host home rule')
      const updated = text(await step(ctx, agent))
      expect(updated).toContain(`Updated instructions from: ${home.dsh}\n\n`)
      expect(updated).toContain('edited host home rule')
      expect(updated).not.toContain('shared host rule')

      // An oversized file is unavailable, which keeps the visible files of its group.
      await write(home.dsh, 'x'.repeat(2_000_000))
      expect(await step(ctx, agent)).toEqual([])

      await write(home.dsh, 'edited host home rule')
      await rm(home.agents)
      const removed = text(await step(ctx, agent))
      expect(removed).toContain(`Instructions removed: ${home.agents}\n\nThe previously loaded instructions from this file no longer apply.`)
      expect(removed).not.toContain(home.dsh)
      expect(rpcCalls).toHaveLength(6)
      expect(opens).toBe(1)
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('reads this machine\'s user-global file and the execution host\'s home file at the same path as two files', async () => {
    const { local, remote, hostHome } = await checkouts()
    const home = homeFilesOf(hostHome)
    const thisMachine = join(hostHome, '..', 'this-machine')
    shareHomePath(hostHome)
    await write(join(thisMachine, '.dsh', 'AGENTS.md'), 'this machine home rule')
    await write(home.dsh, 'host home rule')
    const { ctx, agent } = await setup(local, inProcess, { hostSwitch: single() })
    separateMachines(ctx, hostHome, thisMachine)
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      expect(text(await step(ctx, agent))).toContain([
        'Instructions from: ~/.dsh/AGENTS.md', '', 'this machine home rule', '',
        `Instructions from: ${home.dsh}`, '', 'host home rule', '',
        'Instructions from: AGENTS.md', '', 'remote checkout rule',
      ].join('\n'))
      expect(await step(ctx, agent)).toEqual([])

      // One request updates both files.
      await write(join(thisMachine, '.dsh', 'AGENTS.md'), 'edited this machine home rule')
      await write(home.dsh, 'edited host home rule')
      const replaced = 'This file changed after it was loaded. Use the following content instead of the previously loaded instructions from this file.'
      expect(text(await step(ctx, agent))).toBe([
        '<system-reminder>',
        'Updated instructions from: ~/.dsh/AGENTS.md', '', replaced, '', 'edited this machine home rule', '',
        `Updated instructions from: ${home.dsh}`, '', replaced, '', 'edited host home rule',
        '</system-reminder>',
      ].join('\n'))

      await write(home.dsh, 'host home rule edited again')
      const again = text(await step(ctx, agent))
      expect(again).toContain(`Updated instructions from: ${home.dsh}\n\n`)
      expect(again).not.toContain('~/.dsh/AGENTS.md')
      expect(await step(ctx, agent)).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('renders a home file that is this machine\'s user-global file once, as for a daemon on this machine', async () => {
    const { local, remote, hostHome } = await checkouts()
    const home = homeFilesOf(hostHome)
    shareHomePath(hostHome)
    await write(home.dsh, 'shared home rule')
    const { ctx, agent } = await setup(local, inProcess, { hostSwitch: single() })
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      const first = text(await step(ctx, agent))
      expect(first).toContain('Instructions from: ~/.dsh/AGENTS.md\n\nshared home rule')
      expect(first.split('shared home rule')).toHaveLength(2)
      expect(await step(ctx, agent)).toEqual([])

      await write(home.dsh, 'edited shared home rule')
      expect(text(await step(ctx, agent))).toBe([
        '<system-reminder>',
        'Updated instructions from: ~/.dsh/AGENTS.md',
        '',
        'This file changed after it was loaded. Use the following content instead of the previously loaded instructions from this file.',
        '',
        'edited shared home rule',
        '</system-reminder>',
      ].join('\n'))
      expect(await step(ctx, agent)).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('keeps this machine\'s copy of identical home content and shows the execution host\'s file once it differs', async () => {
    const { local, remote, hostHome } = await checkouts()
    const home = homeFilesOf(hostHome)
    const thisMachine = join(hostHome, '..', 'this-machine')
    shareHomePath(hostHome)
    await write(join(thisMachine, '.dsh', 'AGENTS.md'), 'synced home rule')
    await write(home.dsh, '\nsynced home rule\n')
    const { ctx, agent } = await setup(local, inProcess, { hostSwitch: single() })
    separateMachines(ctx, hostHome, thisMachine)
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      const first = text(await step(ctx, agent))
      expect(first).toContain('Instructions from: ~/.dsh/AGENTS.md\n\nsynced home rule')
      expect(first).not.toContain(home.dsh)
      expect(await step(ctx, agent)).toEqual([])

      // The hidden copy stays reconciled, so it appears once its content differs.
      await write(home.dsh, 'diverged host home rule')
      expect(text(await step(ctx, agent))).toBe([
        '<system-reminder>',
        `Additional instructions from: ${home.dsh}`,
        '',
        `These user-global instructions apply to all work. ${ADDITIONAL_GUIDANCE}`,
        '',
        'diverged host home rule',
        '</system-reminder>',
      ].join('\n'))
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('reads no home file of the execution host without the exec-host-policy service', async () => {
    const { local, remote, hostHome } = await checkouts()
    await write(homeFilesOf(hostHome).dsh, 'host home rule')
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { countRpcs: true })
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      expect(text(await step(ctx, agent))).not.toContain('host home rule')
      expect(rpcCalls.at(-1)).toMatchObject({ homeFiles: [] })
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('removes a home file with its execution host, although this machine\'s checkout holds a file at that path', async () => {
    const { remote, hostHome } = await checkouts()
    // This machine works in the directory that is the `.dsh` home root of the execution host.
    const local = join(hostHome, '.dsh')
    await write(join(local, 'AGENTS.md'), 'host home rule')
    const { ctx, agent } = await setup(local, inProcess, { hostSwitch: single() })
    try {
      await step(ctx, agent)
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      expect(text(await step(ctx, agent))).toContain(`Additional instructions from: ${join(local, 'AGENTS.md')}\n`)

      // The home file leaves with its host, and this machine's file at that path is again only the project file.
      agent.session.append('workspace-root/change', { cwd: local })
      const back = text(await step(ctx, agent))
      expect(back).toContain(`Instructions removed: ${join(local, 'AGENTS.md')}\n`)
      expect(back).toContain('Updated instructions from: AGENTS.md\n')
      expect(back.split('host home rule')).toHaveLength(2)
      expect(await step(ctx, agent)).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('names hosts in the budget marker of a baseline', () => {
    const files = [
      { absolutePath: '/home/u/.dsh/AGENTS.md', displayPath: '~/.dsh/AGENTS.md', content: 'user rule' },
      { absolutePath: '/repo/AGENTS.md', displayPath: 'AGENTS.md', content: 'r'.repeat(400) },
      { absolutePath: '/repo/sub/AGENTS.md', displayPath: 'sub/AGENTS.md', content: 's'.repeat(900) },
    ]
    const { rendered } = renderAgentInstructionSet(files, { maxBytes: 700, hosts: { userGlobal: 'local', project: 'build' } })
    expect(rendered.text).toContain('budget 700 bytes: omitted AGENTS.md on host "build"; truncated sub/AGENTS.md on host "build" from 900 to ')
    expect(rendered.text).toContain('Instructions from: ~/.dsh/AGENTS.md on host "local"\n\nuser rule')
  })

  it('names hosts in the budget marker of a change batch', () => {
    const added = (scope: string, displayPath: string, content: string) => ({
      change: { action: 'set' as const, scope, path: displayPath },
      file: { absolutePath: `/repo/${displayPath}`, displayPath, content },
    })
    const items = [added('.\u0000AGENTS.md', 'AGENTS.md', 'r'.repeat(400)), added('sub\u0000AGENTS.md', 'sub/AGENTS.md', 's'.repeat(900))]
    const rendered = renderInstructionChanges(items, 700, { userGlobal: 'local', project: 'build' })
    expect(rendered.text).toContain('budget 700 bytes: omitted AGENTS.md on host "build"; truncated sub/AGENTS.md on host "build" from 900 to ')
  })

  it('projects nested instructions for a file touched in the selected checkout in 1 RPC', async () => {
    const { local, remote } = await checkouts()
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { countRpcs: true })
    try {
      const cwd = join(remote, 'sub')
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd } })
      await step(ctx, agent)
      expect(rpcCalls).toHaveLength(1)
      const execution: ToolExecution = {
        token: Symbol('exec-host-read') as ToolExecutionToken,
        callId: brandString<ToolCallId>('exec-host-read'),
        rootCallId: brandString<ToolCallId>('exec-host-read'),
        name: 'read',
        arguments: { file_path: join('deep', 'file.txt') },
        agent,
        signal: new AbortController().signal,
        host: { id: brandString<ToolHostId>('build'), cwd },
      }
      ctx.emit('tools/result', execution, { content: [{ type: 'text', text: 'ok' }], isError: false, value: null })
      const nested = await vi.waitFor(() => {
        const found = agent.inbox.nextStep.find(message => message.source.kind === 'agent-instructions')
        expect(found).toBeDefined()
        return found!
      }, { timeout: 10_000 })
      expect(rpcCalls).toHaveLength(2)
      expect(text([nested])).toContain(`Additional instructions from: ${join('sub', 'deep', 'AGENTS.md')}`)
      expect(text([nested])).toContain('remote deep rule')
      // Entering the next step delivers the pending nested instruction in 1 RPC.
      const delivered = await step(ctx, agent)
      expect(rpcCalls).toHaveLength(3)
      expect(text(delivered)).toContain('remote deep rule')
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
        agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
        expect(await step(ctx, agent)).toEqual([])
        expect(warn).toHaveBeenCalledWith('workspace instructions of execution host %s are unavailable: %o', 'build', expect.any(Error))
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
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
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

  it('snapshots baseline and subsequent turns in 1 RPC each and detects external edits, deletions, and oversized files', async () => {
    const { local, remote } = await checkouts()
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { countRpcs: true })
    try {
      const cwd = join(remote, 'sub', 'deep')
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd } })
      const first = await step(ctx, agent)
      expect(rpcCalls).toHaveLength(1)
      expect(text(first)).toContain('remote checkout rule')
      expect(text(first)).toContain('remote sub rule')
      expect(text(first)).toContain('remote deep rule')
      agent.session.append('assistant/message', {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'acknowledged' }],
          source: { provider: 'mock', model: 'mock' },
        }),
        stream: [],
      }, { surfaceOp: 'append' })

      // Turn 2: unchanged checkout snapshots in 1 RPC (unchanged files skip reading).
      expect(await step(ctx, agent)).toEqual([])
      expect(rpcCalls).toHaveLength(2)
      const turn2Args = rpcCalls[1] as { expectedRelativeRoot?: string; expectedVersions?: Record<string, string> }
      expect(turn2Args).toMatchObject({
        expectedRelativeRoot: JSON.stringify(join('..', '..')),
      })
      expect(Object.keys(turn2Args.expectedVersions ?? {}).sort()).toEqual(
        ['AGENTS.md', join('sub', 'AGENTS.md'), join('sub', 'deep', 'AGENTS.md')].sort(),
      )

      // External edit on disk (without a file-tool touch) is detected on the next turn in 1 RPC.
      await write(join(remote, 'sub', 'AGENTS.md'), 'remote sub rule edited externally')
      const edited = text(await step(ctx, agent))
      expect(edited).toContain(`Updated instructions from: ${join('sub', 'AGENTS.md')}`)
      expect(edited).toContain('remote sub rule edited externally')
      expect(rpcCalls).toHaveLength(3)

      // External deletion on disk is detected on the next turn in 1 RPC.
      await rm(join(remote, 'sub', 'deep', 'AGENTS.md'))
      const removed = text(await step(ctx, agent))
      expect(removed).toContain(`Instructions removed: ${join('sub', 'deep', 'AGENTS.md')}`)
      expect(rpcCalls).toHaveLength(4)

      // Oversized external edit triggers rollback in reconciliation and preserves prior state without false removal.
      await write(join(remote, 'sub', 'AGENTS.md'), 'x'.repeat(2_000_000))
      expect(await step(ctx, agent)).toEqual([])
      expect(rpcCalls).toHaveLength(5)
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('detects newly created and restored ancestor project instructions on subsequent turns in 1 RPC', async () => {
    const { local } = await checkouts()
    const repo = await realpath(await mkdtemp(join(tmpdir(), 'dsh-instructions-ancestor-add-')))
    tempDirs.push(repo)
    await mkdir(join(repo, '.git'), { recursive: true })
    await mkdir(join(repo, 'sub/deep'), { recursive: true })
    await write(join(repo, 'AGENTS.md'), 'root project rule')
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { countRpcs: true })
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: join(repo, 'sub/deep') } })

      // Turn 1: loads root AGENTS.md in 1 RPC.
      const turn1 = text(await step(ctx, agent))
      expect(turn1).toContain('root project rule')
      expect(rpcCalls).toHaveLength(1)

      // Turn 2: unchanged checkout, 1 RPC, no new instructions.
      expect(await step(ctx, agent)).toEqual([])
      expect(rpcCalls).toHaveLength(2)

      // External creation of /repo/sub/AGENTS.md without any fs tool touch.
      const subDisplay = join('sub', 'AGENTS.md')
      await write(join(repo, 'sub/AGENTS.md'), 'newly added package rule')
      const turn3 = text(await step(ctx, agent))
      expect(turn3).toContain(`Additional instructions from: ${subDisplay}`)
      expect(turn3).toContain('newly added package rule')
      expect(rpcCalls).toHaveLength(3)

      // External deletion followed by restoration of /repo/sub/AGENTS.md.
      await rm(join(repo, 'sub/AGENTS.md'))
      const turn4 = text(await step(ctx, agent))
      expect(turn4).toContain(`Instructions removed: ${subDisplay}`)
      expect(rpcCalls).toHaveLength(4)

      await write(join(repo, 'sub/AGENTS.md'), 'restored package rule')
      const turn5 = text(await step(ctx, agent))
      expect(turn5).toContain(`Additional instructions from: ${subDisplay}`)
      expect(turn5).toContain('restored package rule')
      expect(rpcCalls).toHaveLength(5)
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('reconciles host user-global edits alongside 1 snapshot RPC on an empty checkout and handles unavailable registry on Turn 2', async () => {
    const { local, remote } = await checkouts()
    const emptyCheckout = await realpath(await mkdtemp(join(tmpdir(), 'dsh-instructions-empty-')))
    tempDirs.push(emptyCheckout)
    await mkdir(join(emptyCheckout, '.git'), { recursive: true })
    const { ctx, agent, rpcCalls, disposeHost } = await setup(local, inProcess, { countRpcs: true })
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: emptyCheckout } })
      expect(text(await step(ctx, agent))).toContain('user-global rule')
      expect(rpcCalls).toHaveLength(1)

      await write(join(process.env.DSH_HOME!, 'AGENTS.md'), 'updated host user-global rule')
      const updated = text(await step(ctx, agent))
      expect(updated).toContain('Updated instructions from: $DSH_HOME/AGENTS.md')
      expect(updated).toContain('updated host user-global rule')
      expect(rpcCalls).toHaveLength(2)

      // Switch to a checkout with active project instructions and verify Turn 2 gracefully handles an unavailable registry.
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: join(remote, 'sub') } })
      expect(text(await step(ctx, agent))).toContain('remote checkout rule')
      expect(rpcCalls).toHaveLength(3)
      const warn = vi.spyOn(ctx.logger, 'warn')
      disposeHost?.()
      expect(await step(ctx, agent)).toEqual([])
      expect(warn).toHaveBeenCalledWith('workspace instructions of execution host %s are unavailable: %o', 'build', expect.any(Error))
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('removes stale nested project instructions when switching to an execution-host checkout in 1 RPC', async () => {
    const { local, remote } = await checkouts()
    await write(join(local, 'nested/AGENTS.md'), 'local nested rule')
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { countRpcs: true })
    try {
      expect(text(await step(ctx, agent))).toContain('local checkout rule')
      const sharedGlobal = join(process.env.DSH_AGENTS_HOME!, 'AGENTS.md')
      await write(sharedGlobal, 'transient shared rule')
      expect(text(await step(ctx, agent))).toContain('transient shared rule')

      const execution: ToolExecution = {
        token: Symbol('local-nested-read') as ToolExecutionToken,
        callId: brandString<ToolCallId>('local-nested-read'),
        rootCallId: brandString<ToolCallId>('local-nested-read'),
        name: 'read',
        arguments: { file_path: join('nested', 'file.txt') },
        agent,
        signal: new AbortController().signal,
      }
      ctx.emit('tools/result', execution, { content: [{ type: 'text', text: 'ok' }], isError: false, value: null })
      await vi.waitFor(() => {
        expect(agent.inbox.nextStep.some(message => message.source.kind === 'agent-instructions')).toBe(true)
      }, { timeout: 10_000 })
      const nestedTurn = await step(ctx, agent)
      expect(text(nestedTurn)).toContain('local nested rule')
      expect(rpcCalls).toHaveLength(0)
      await rm(sharedGlobal)

      // Switching to the execution-host checkout removes the nested scope that it lacks in 1 RPC.
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      const switched = await step(ctx, agent)
      expect(rpcCalls).toHaveLength(1)
      const source = switched[0]?.source
      expect(source?.kind === 'agent-instructions' ? source.changes : []).toContainEqual({
        action: 'remove',
        scope: 'nested\u0000AGENTS.md',
        path: join('nested', 'AGENTS.md'),
      })
      expect(text(switched)).toContain(`Instructions removed: ${join('nested', 'AGENTS.md')}`)
      expect(text(switched)).toContain('The previously loaded instructions from this file no longer apply.')
      expect(text(switched)).not.toContain('transient shared rule')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('handles sibling directory switches and same-host depth changes identically to local in 1 RPC each', async () => {
    const { local, remote } = await checkouts()
    await write(join(remote, 'a/AGENTS.md'), 'exec-host sibling a rule')
    await write(join(remote, 'b/AGENTS.md'), 'exec-host sibling b rule')
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { countRpcs: true })
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: join(remote, 'a') } })
      const first = text(await step(ctx, agent))
      expect(first).toContain('exec-host sibling a rule')
      expect(rpcCalls).toHaveLength(1)

      // Same-depth sibling switch keeps the baseline identity and injects sibling b via reconciliation in 1 RPC.
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: join(remote, 'b') } })
      const switched = text(await step(ctx, agent))
      expect(switched).toContain('exec-host sibling b rule')
      expect(switched).toContain(`Additional instructions from: ${join('b', 'AGENTS.md')}`)
      expect(rpcCalls).toHaveLength(2)

      expect(await step(ctx, agent)).toEqual([])
      expect(rpcCalls).toHaveLength(3)

      // Depth change on the same execution host (/remote/b -> /remote) invalidates expectedVersions and loads root AGENTS.md.
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      const atRoot = text(await step(ctx, agent))
      expect(rpcCalls).toHaveLength(4)
      expect(atRoot).toContain('This complete workspace instruction baseline replaces all earlier workspace instruction baselines.')
      expect(atRoot).toContain('Instructions from: AGENTS.md\n\nremote checkout rule')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('bounds combined execution-host response size by maxMessageBytes, prioritizing deeper files and keeping user-global rules', async () => {
    const { local, remote } = await checkouts()
    await write(join(remote, 'AGENTS.md'), `root-rule-${'r'.repeat(2000)}`)
    await write(join(remote, 'sub/AGENTS.md'), `sub-rule-${'s'.repeat(1200)}`)
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, {
      maxMessageBytes: 8192,
      maxSourceBytes: 10_000,
      countRpcs: true,
    })
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: join(remote, 'sub') } })
      const rendered = text(await step(ctx, agent))
      expect(rpcCalls).toHaveLength(1)
      expect(rendered).toContain('user-global rule')
      expect(rendered).toContain('sub-rule-')
      expect(rendered).not.toContain('root-rule-')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('skips budget-excluded baseline scopes and preserves duplicate-removal version metadata on Turn 2', async () => {
    const { local, remote } = await checkouts()
    await write(join(remote, 'AGENTS.md'), `omitted-base-${'b'.repeat(400)}`)
    await write(join(remote, 'CLAUDE.md'), 'kept-sibling')
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { maxBytes: 350, countRpcs: true })
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      const first = text(await step(ctx, agent))
      expect(first).toContain('kept-sibling')
      expect(first).not.toContain('omitted-base-')
      expect(rpcCalls).toHaveLength(1)
      expect(await step(ctx, agent)).toEqual([])
      expect(rpcCalls).toHaveLength(2)
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('promotes a hidden duplicate when its winning sibling is removed on Turn 2 in 1 RPC', async () => {
    const { local, remote } = await checkouts()
    await write(join(remote, 'CLAUDE.md'), 'remote checkout rule')
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { countRpcs: true })
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      const turn1 = text(await step(ctx, agent))
      expect(turn1).toContain('Instructions from: AGENTS.md\n\nremote checkout rule')
      expect(turn1).not.toContain('CLAUDE.md')
      expect(rpcCalls).toHaveLength(1)

      // Turn 2 caches CLAUDE.md as a hidden duplicate (versions has it, effective does not).
      expect(await step(ctx, agent)).toEqual([])
      expect(rpcCalls).toHaveLength(2)

      // Turn 3 removes AGENTS.md; CLAUDE.md must not be skipped by expectedVersions so it promotes cleanly.
      await rm(join(remote, 'AGENTS.md'))
      const turn3 = text(await step(ctx, agent))
      expect(rpcCalls).toHaveLength(3)
      expect(turn3).toContain('Instructions removed: AGENTS.md')
      expect(turn3).toContain('Additional instructions from: CLAUDE.md')
      expect(turn3).toContain('remote checkout rule')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('preserves candidate ordering, symlink dedup, maxSourceBytes, and missing-.git fallback on execution-host checkouts', async () => {
    const { local, remote } = await checkouts()
    await symlink(join(remote, 'AGENTS.md'), join(remote, 'CLAUDE.md'))
    await write(join(remote, 'AGENTS.local.md'), 'exec-host local overlay')
    await write(join(remote, 'CLAUDE.local.md'), 'exec-host claude local')
    await write(join(remote, 'sub/CLAUDE.md'), 'x'.repeat(200))
    const noGit = await realpath(await mkdtemp(join(tmpdir(), 'dsh-instructions-nogit-')))
    tempDirs.push(noGit)
    await write(join(noGit, 'AGENTS.md'), 'standalone exec-host rule')

    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { maxSourceBytes: 100, countRpcs: true })
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: join(remote, 'sub') } })
      const rendered = text(await step(ctx, agent))
      expect(rpcCalls).toHaveLength(1)
      expect(rendered).toContain('Instructions from: AGENTS.md\n\nremote checkout rule')
      expect(rendered).not.toContain('Instructions from: CLAUDE.md')
      expect(rendered).toContain('Instructions from: AGENTS.local.md\n\nexec-host local overlay')
      expect(rendered).toContain('Instructions from: CLAUDE.local.md\n\nexec-host claude local')
      expect(rendered).toContain(`Instructions from: ${join('sub', 'AGENTS.md')}\n\nremote sub rule`)
      expect(rendered).not.toContain(`Instructions from: ${join('sub', 'CLAUDE.md')}`)
      expect(rendered.indexOf('remote checkout rule')).toBeLessThan(rendered.indexOf('exec-host local overlay'))
      expect(rendered.indexOf('exec-host local overlay')).toBeLessThan(rendered.indexOf('exec-host claude local'))
      expect(rendered.indexOf('exec-host claude local')).toBeLessThan(rendered.indexOf('remote sub rule'))

      // Missing .git falls back to cwd as projectRoot in 1 RPC.
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: noGit } })
      const standalone = text(await step(ctx, agent))
      expect(rpcCalls).toHaveLength(2)
      expect(standalone).toContain('Instructions from: AGENTS.md\n\nstandalone exec-host rule')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('reconciles offline edits when an execution-host checkout session resumes in 1 RPC', async () => {
    const { local, remote } = await checkouts()
    const { ctx, agent } = await setup(local, inProcess)
    try {
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      expect(text(await step(ctx, agent))).toContain('remote checkout rule')

      // Simulate a fresh plugin mount (resumed session) after an offline edit to checkout AGENTS.md.
      await write(join(remote, 'AGENTS.md'), 'checkout rule updated offline')
      const resumedCtx = new Context()
      const resumedRpcs: number[] = []
      await mountAgentLoopTestDependencies(resumedCtx, { workingDirectory: true })
      await resumedCtx.plugin(ExecHostRegistry, {
        maxFrameBytes: 64 * 1024, maxMessageBytes: 1024 * 1024, maxPending: 8,
        cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
      })
      const registry = resumedCtx.get('execHosts')!
      const originalDefine = registry.define.bind(registry)
      vi.spyOn(registry, 'define').mockImplementation((fn, defineOptions) => {
        const runner = originalDefine(fn, defineOptions)
        return (handle, args, runOptions) => {
          resumedRpcs.push(1)
          return runner(handle, args, runOptions)
        }
      })
      resumedCtx.effect(() => registry.register({ handle: registry.handle('build'), displayName: 'Build host' }, inProcess))
      await resumedCtx.plugin(AgentInstructions, { maxBytes: 65536 })
      try {
        const resumed = text(await step(resumedCtx, agent))
        expect(resumedRpcs).toHaveLength(1)
        expect(resumed).toContain('Updated instructions from: AGENTS.md')
        expect(resumed).toContain('checkout rule updated offline')
      } finally {
        await resumedCtx.fiber.dispose()
      }
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('composes a pending instruction again for the checkout selected before it is sent', async () => {
    const { local, remote } = await checkouts()
    await write(join(local, 'nested/AGENTS.md'), 'local nested rule')
    await write(join(remote, 'nested/AGENTS.md'), 'remote nested rule')
    const { ctx, agent } = await setup(local, inProcess)
    try {
      await step(ctx, agent)
      await readOnThisMachine(ctx, agent, join('nested', 'file.txt'))
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      const switched = text(await step(ctx, agent))
      expect(switched).toContain('remote nested rule')
      expect(switched).not.toContain('local nested rule')
      expect(agent.inbox.nextStep.filter(message => message.source.kind === 'agent-instructions')).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('decides again which baseline files fit the budget when another checkout is selected', async () => {
    const { local, remote } = await checkouts()
    // The root file is over the budget on this machine and fits in the selected checkout.
    await write(join(local, 'AGENTS.md'), `local big rule ${'b'.repeat(600)}`)
    await write(join(local, 'sub/AGENTS.md'), 'local sub rule')
    const { ctx, agent } = await setup(join(local, 'sub'), inProcess, { maxBytes: 600 })
    try {
      const first = text(await step(ctx, agent))
      expect(first).toContain('budget 600 bytes: omitted AGENTS.md')
      expect(first).toContain('local sub rule')

      agent.session.append('workspace-root/change', { cwd: join(local, 'sub'), host: { id: 'build', cwd: join(remote, 'sub') } })
      const switched = text(await step(ctx, agent))
      expect(switched).toContain('Additional instructions from: AGENTS.md\n')
      expect(switched).toContain('remote checkout rule')

      // Back on this machine the root file is over the budget again, so it is reported as removed.
      agent.session.append('workspace-root/change', { cwd: join(local, 'sub') })
      const back = text(await step(ctx, agent))
      expect(back).toContain('Instructions removed: AGENTS.md\n')
      expect(back).not.toContain('local big rule')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('sends no file version of this machine to the execution host after a request on this machine was aborted', async () => {
    const { local, remote } = await checkouts()
    await write(join(remote, 'AGENTS.md'), 'local checkout rule')
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { countRpcs: true })
    try {
      await step(ctx, agent)
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      await step(ctx, agent)

      // Back on this machine, the request is aborted after its baseline load cached this machine's file versions.
      agent.session.append('workspace-root/change', { cwd: local })
      const files = ctx.get('fs')!
      const resolve = files.resolve.bind(files)
      const controller = new AbortController()
      const userGlobal = join(process.env.DSH_HOME!, 'AGENTS.md')
      const streamText = files.streamText.bind(files)
      let loaded = false
      const readSpy = vi.spyOn(files, 'streamText').mockImplementation((target, signal) => {
        if (target.displayPath === userGlobal) loaded = true
        return streamText(target, signal)
      })
      const resolveSpy = vi.spyOn(files, 'resolve').mockImplementation((path, options) => {
        if (loaded && path === userGlobal) controller.abort(new Error('step cancelled'))
        return resolve(path, options)
      })
      await expect(step(ctx, agent, controller.signal)).rejects.toThrow('step cancelled')
      expect(loaded).toBe(true)
      resolveSpy.mockRestore()
      readSpy.mockRestore()

      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      await step(ctx, agent)
      expect(rpcCalls).toHaveLength(2)
      expect(rpcCalls[1]).toHaveProperty('expectedVersions', {})
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('reads a file of the selected checkout although its version equals the one cached from the checkout left behind', async () => {
    const { local, remote } = await checkouts()
    await write(join(local, 'nested/AGENTS.md'), 'local nested rule')
    await write(join(remote, 'nested/AGENTS.md'), 'remote nested rule')
    const { ctx, agent, rpcCalls } = await setup(local, inProcess, { countRpcs: true })
    // This machine reports, for its nested file, the version that the execution host reports for its own.
    const files = ctx.get('fs')!
    const stat = files.stat.bind(files)
    const nested = await files.resolve(join(local, 'nested/AGENTS.md'))
    const remoteInfo = await stat(await files.resolve(join(remote, 'nested/AGENTS.md')))
    vi.spyOn(files, 'stat').mockImplementation(async (target, signal) => {
      const info = await stat(target, signal)
      if (info === undefined || remoteInfo === undefined || target.targetKey !== nested.targetKey) return info
      return { ...info, version: remoteInfo.version }
    })
    try {
      await step(ctx, agent)
      await readOnThisMachine(ctx, agent, join('nested', 'file.txt'))
      expect(text(await step(ctx, agent))).toContain('local nested rule')

      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: remote } })
      expect(text(await step(ctx, agent))).toContain('remote nested rule')
      // The next request shows that the execution host reports the version this machine was made to report.
      await step(ctx, agent)
      expect(remoteInfo).toBeDefined()
      expect(rpcCalls.at(-1)).toHaveProperty(['expectedVersions', join('nested', 'AGENTS.md')], remoteInfo?.version)
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)
})

describe('inspectProjectInstructions', () => {
  it('captures ancestor, extra, and touched directories while classifying loaded, unchanged, oversized, and unavailable files', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-snapshot-inspect-')))
    tempDirs.push(root)
    await mkdir(join(root, '.git'), { recursive: true })
    const rootAgents = join(root, 'AGENTS.md')
    const subAgents = join(root, 'sub/AGENTS.md')
    const extraAgents = join(root, 'extra/AGENTS.md')
    const touchedAgents = join(root, 'sub/deep/AGENTS.md')
    const oversizedPath = join(root, 'AGENTS.local.md')
    const binaryPath = join(root, 'sub/CLAUDE.md')
    const invalidUtf8Path = join(root, 'sub/AGENTS.local.md')
    await write(rootAgents, 'root agents')
    await mkdir(join(root, 'CLAUDE.md'), { recursive: true })
    await write(oversizedPath, 'x'.repeat(64))
    await write(subAgents, 'sub agents')
    await write(extraAgents, 'extra agents')
    await write(touchedAgents, 'touched agents')
    await writeFile(binaryPath, Buffer.from([0x61, 0x00, 0x62]))
    await writeFile(invalidUtf8Path, Buffer.from([0xff, 0xfe]))

    const { files, dispose } = await localFiles(root)
    try {
      const rootTarget = await files.resolve(rootAgents)
      const rootVersion = (await files.stat(rootTarget))!.version
      const readPaths: string[] = []
      const spyingFiles: InstructionFileSystem = {
        resolve: (p, opts) => files.resolve(p, opts),
        stat: async (t, s) => {
          const info = await files.stat(t, s)
          if (t.displayPath === rootAgents && info !== undefined) {
            return { type: info.type, version: info.version }
          }
          return info
        },
        streamText: (t, s) => {
          readPaths.push(t.displayPath)
          return files.streamText(t, s)
        },
      }
      const snapshot = await inspectProjectInstructions({
        cwd: join(root, 'sub'),
        projectRootMarkers: ['.git'],
        instructionFileCandidates: ['AGENTS.md', 'CLAUDE.md'],
        localInstructionFileCandidates: ['AGENTS.md', 'AGENTS.local.md', 'CLAUDE.local.md'],
        extraDirectories: ['extra', 'AGENTS.md'],
        touchedPaths: [join('deep', 'file.txt'), join(root, 'sub', 'deep', 'abs.txt'), join('..', 'outside.txt')],
        expectedVersions: { 'AGENTS.md': rootVersion },
        expectedRelativeRoot: JSON.stringify('..'),
        maxSourceBytes: 32,
      }, { files: spyingFiles, path: nodePath, signal: new AbortController().signal, limits: { maxMessageBytes: 1024 * 1024 } })

      expect(snapshot.projectRoot).toBe(root)
      expect(readPaths).not.toContain(rootAgents)
      expect(snapshot.entries[rootAgents]).toEqual({ status: 'unchanged', version: rootVersion })
      expect(snapshot.entries[oversizedPath]).toMatchObject({ status: 'oversized', size: 64 })
      expect(snapshot.entries[subAgents]).toMatchObject({ status: 'loaded', content: 'sub agents' })
      expect(snapshot.entries[extraAgents]).toMatchObject({ status: 'loaded', content: 'extra agents' })
      expect(snapshot.entries[touchedAgents]).toMatchObject({ status: 'loaded', content: 'touched agents' })
      expect(snapshot.entries[binaryPath]).toEqual({ status: 'unavailable' })
      expect(snapshot.entries[invalidUtf8Path]).toEqual({ status: 'unavailable' })
      expect(snapshot.entries[join(root, 'CLAUDE.md')]).toBeUndefined()
      expect(snapshot.entries[join(root, 'AGENTS.md', 'AGENTS.md')]).toBeUndefined()

      // When expectedVersions includes size and matches, unchanged preserves size.
      const subTarget = await files.resolve(subAgents)
      const subInfo = (await files.stat(subTarget))!
      const withSize = await inspectProjectInstructions({
        cwd: join(root, 'sub'),
        projectRootMarkers: ['.git'],
        instructionFileCandidates: ['AGENTS.md'],
        localInstructionFileCandidates: [],
        extraDirectories: [],
        touchedPaths: [],
        expectedVersions: { [join('sub', 'AGENTS.md')]: subInfo.version },
        expectedRelativeRoot: JSON.stringify('..'),
        maxSourceBytes: 32,
      }, { files, path: nodePath })
      expect(withSize.entries[subAgents]).toEqual({ status: 'unchanged', version: subInfo.version, size: subInfo.size })
    } finally {
      await dispose()
    }
  })

  it('keys home files by absolute path, skips streaming an unchanged one, and probes them after every project candidate', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-snapshot-home-')))
    tempDirs.push(root)
    const repo = join(root, 'repo')
    const projectFile = join(repo, 'AGENTS.md')
    const home = homeFilesOf(join(root, 'home'))
    await mkdir(join(repo, '.git'), { recursive: true })
    await write(projectFile, 'project rule')
    await write(home.dsh, 'home rule')
    await write(home.agents, 'shared home rule')
    const { files, dispose } = await localFiles(root)
    try {
      const versionOf = async (path: string): Promise<string> => (await files.stat(await files.resolve(path)))!.version
      const request = {
        cwd: repo,
        projectRootMarkers: ['.git'],
        instructionFileCandidates: ['AGENTS.md'],
        localInstructionFileCandidates: [],
        extraDirectories: [],
        touchedPaths: [],
        homeFiles: [home.dsh, home.agents, join(root, 'home', '.missing', 'AGENTS.md')],
        expectedVersions: { [home.dsh]: await versionOf(home.dsh) },
        expectedRelativeRoot: JSON.stringify(''),
        maxSourceBytes: 1024,
      }
      const snapshot = await inspectProjectInstructions(request, { files, path: nodePath })
      expect(snapshot.entries).toEqual({
        [home.dsh]: { status: 'unchanged', version: await versionOf(home.dsh), size: 9 },
        [home.agents]: { status: 'loaded', version: await versionOf(home.agents), size: 16, content: 'shared home rule' },
        [projectFile]: { status: 'loaded', version: await versionOf(projectFile), size: 12, content: 'project rule' },
      })

      // A message limit that holds only the project file leaves the broader home files unavailable.
      const projectEntryBytes = (projectFile.length + (await versionOf(projectFile)).length + 'project rule'.length) * 2 + 128
      const bounded = await inspectProjectInstructions({ ...request, expectedVersions: {} }, {
        files, path: nodePath, limits: { maxMessageBytes: 4096 + repo.length * 2 + projectEntryBytes },
      })
      expect(bounded.entries[projectFile]).toMatchObject({ status: 'loaded', content: 'project rule' })
      expect(bounded.entries[home.agents]).toEqual({ status: 'unavailable' })
      expect(bounded.entries[home.dsh]).toEqual({ status: 'unavailable' })
    } finally {
      await dispose()
    }
  })

  it('falls back to cwd when no root marker exists, skips missing markers, and rethrows non-missing marker errors', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-snapshot-nomarker-')))
    tempDirs.push(dir)
    await write(join(dir, 'AGENTS.md'), 'only here')

    const { files, dispose } = await localFiles(dir)
    try {
      const notFound = Object.assign(new Error('missing marker'), { code: 'FS_NOT_FOUND' })
      const missingMarkerFiles: InstructionFileSystem = {
        resolve: (p, opts) => p.endsWith('.missing-marker') ? Promise.reject(notFound) : files.resolve(p, opts),
        stat: (t, s) => files.stat(t, s),
        streamText: (t, s) => files.streamText(t, s),
      }
      const fallback = await inspectProjectInstructions({
        cwd: dir,
        projectRootMarkers: ['.missing-marker'],
        instructionFileCandidates: ['AGENTS.md'],
        localInstructionFileCandidates: [],
        extraDirectories: [],
        touchedPaths: [],
        expectedVersions: {},
        maxSourceBytes: 1024,
      }, { files: missingMarkerFiles, path: nodePath })
      expect(fallback.projectRoot).toBe(dir)
      expect(fallback.entries[join(dir, 'AGENTS.md')]).toMatchObject({ status: 'loaded', content: 'only here' })

      const eacces = Object.assign(new Error('permission denied'), { code: 'FS_PERMISSION_DENIED' })
      const deniedFiles: InstructionFileSystem = {
        resolve: (p, opts) => files.resolve(p, opts),
        stat: vi.fn().mockRejectedValueOnce(eacces),
        streamText: (t, s) => files.streamText(t, s),
      }
      await expect(inspectProjectInstructions({
        cwd: dir,
        projectRootMarkers: ['.git'],
        instructionFileCandidates: ['AGENTS.md'],
        localInstructionFileCandidates: [],
        extraDirectories: [],
        touchedPaths: [],
        expectedVersions: {},
        maxSourceBytes: 1024,
      }, { files: deniedFiles, path: nodePath, signal: new AbortController().signal })).rejects.toBe(eacces)

      const nonObjectFiles: InstructionFileSystem = {
        resolve: (p, opts) => files.resolve(p, opts),
        stat: vi.fn().mockRejectedValueOnce('raw failure'),
        streamText: (t, s) => files.streamText(t, s),
      }
      await expect(inspectProjectInstructions({
        cwd: dir,
        projectRootMarkers: ['.git'],
        instructionFileCandidates: ['AGENTS.md'],
        localInstructionFileCandidates: [],
        extraDirectories: [],
        touchedPaths: [],
        expectedVersions: {},
        maxSourceBytes: 1024,
      }, { files: nonObjectFiles, path: nodePath, signal: new AbortController().signal })).rejects.toBe('raw failure')
    } finally {
      await dispose()
    }
  })

  it('handles candidate stat errors, growing files, read failures, message limits, and cancellation', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-snapshot-races-')))
    tempDirs.push(dir)
    await mkdir(join(dir, '.git'), { recursive: true })
    const growingPath = join(dir, 'GROW.md')
    const vanishedPath = join(dir, 'VANISH.md')
    const deniedPath = join(dir, 'DENIED.md')
    const bigPath = join(dir, 'BIG.md')
    await write(growingPath, 'short')
    await write(vanishedPath, 'vanishes')
    await write(bigPath, 'a'.repeat(500))

    const { files, dispose } = await localFiles(dir)
    try {
      const racingFiles: InstructionFileSystem = {
        resolve: (p, opts) => files.resolve(p, opts),
        stat(target, signal) {
          if (target.displayPath === deniedPath) {
            return Promise.reject(Object.assign(new Error('denied'), { code: 'FS_PERMISSION_DENIED' }))
          }
          return files.stat(target, signal)
        },
        streamText(target, signal) {
          if (target.displayPath === growingPath) {
            return Promise.resolve((async function* () { yield await Promise.resolve('grew beyond the limit') })())
          }
          if (target.displayPath === vanishedPath) {
            return Promise.reject(Object.assign(new Error('gone'), { code: 'FS_NOT_FOUND' }))
          }
          return files.streamText(target, signal)
        },
      }
      const snapshot = await inspectProjectInstructions({
        cwd: dir,
        projectRootMarkers: ['.git'],
        instructionFileCandidates: ['DENIED.md', 'GROW.md', 'VANISH.md', 'BIG.md'],
        localInstructionFileCandidates: [],
        extraDirectories: [],
        touchedPaths: [],
        expectedVersions: {},
        maxSourceBytes: 1000,
      }, { files: racingFiles, path: nodePath, signal: new AbortController().signal, limits: { maxMessageBytes: 4200 } })
      expect(snapshot.entries[deniedPath]).toEqual({ status: 'unavailable' })
      expect(snapshot.entries[vanishedPath]).toEqual({ status: 'unavailable' })
      expect(snapshot.entries[bigPath]).toEqual({ status: 'unavailable' })

      const grew = await inspectProjectInstructions({
        cwd: dir,
        projectRootMarkers: ['.git'],
        instructionFileCandidates: ['GROW.md'],
        localInstructionFileCandidates: [],
        extraDirectories: [],
        touchedPaths: [],
        expectedVersions: {},
        maxSourceBytes: 10,
      }, { files: racingFiles, path: nodePath, signal: new AbortController().signal })
      expect(grew.entries[growingPath]).toMatchObject({ status: 'oversized', size: 21 })

      const controller = new AbortController()
      const reason = new Error('cancelled')
      controller.abort(reason)
      await expect(inspectProjectInstructions({
        cwd: dir,
        projectRootMarkers: ['.git'],
        instructionFileCandidates: ['BIG.md'],
        localInstructionFileCandidates: [],
        extraDirectories: [],
        touchedPaths: [],
        expectedVersions: {},
        maxSourceBytes: 1024,
      }, { files, path: nodePath, signal: controller.signal })).rejects.toBe(reason)
    } finally {
      await dispose()
    }
  })
})

describe('snapshotFileSystem', () => {
  it('serves stat and streamText from snapshot entries and rejects unavailable or non-loaded streams', async () => {
    const fs = snapshotFileSystem({
      projectRoot: '/repo',
      entries: {
        '/repo/loaded.md': { status: 'loaded', version: 'v1', size: 5, content: 'hello' },
        '/repo/unchanged.md': { status: 'unchanged', version: 'v2' },
        '/repo/unchanged-sized.md': { status: 'unchanged', version: 'v3', size: 10 },
        '/repo/oversized.md': { status: 'oversized', version: 'v4', size: 999 },
        '/repo/unavailable.md': { status: 'unavailable' },
      },
    })

    const loaded = await fs.resolve('/repo/loaded.md')
    expect(await fs.stat(loaded)).toEqual({ type: 'file', version: FsVersion('v1'), size: 5 })
    const chunks: string[] = []
    for await (const chunk of await fs.streamText(loaded)) chunks.push(chunk)
    expect(chunks).toEqual(['hello'])

    const unchanged = await fs.resolve('/repo/unchanged.md')
    expect(await fs.stat(unchanged)).toEqual({ type: 'file', version: FsVersion('v2') })
    await expect(fs.streamText(unchanged)).rejects.toBeInstanceOf(FsError)

    const unchangedSized = await fs.resolve('/repo/unchanged-sized.md')
    expect(await fs.stat(unchangedSized)).toEqual({ type: 'file', version: FsVersion('v3'), size: 10 })

    const oversized = await fs.resolve('/repo/oversized.md')
    expect(await fs.stat(oversized)).toEqual({ type: 'file', version: FsVersion('v4'), size: 999 })
    await expect(fs.streamText(oversized)).rejects.toBeInstanceOf(FsError)

    const unavailable = await fs.resolve('/repo/unavailable.md')
    await expect(fs.stat(unavailable)).rejects.toBeInstanceOf(FsError)
    await expect(fs.streamText(unavailable)).rejects.toBeInstanceOf(FsError)

    const absent = await fs.resolve('/repo/missing.md')
    expect(await fs.stat(absent)).toBeUndefined()
    await expect(fs.streamText(absent)).rejects.toBeInstanceOf(FsError)
  })

  it('exercises standalone provider baseline APIs for missing markers, errors, omitted size, and streaming cap', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-standalone-provider-')))
    tempDirs.push(dir)
    const agentsPath = join(dir, 'AGENTS.md')
    await write(agentsPath, '0123456789ABCDEF')
    const { files, dispose } = await localFiles(dir)
    try {
      const missingMarkerFiles: InstructionFileSystem = {
        resolve: (p, opts) => p.endsWith('.missing')
          ? Promise.reject(new FsError('missing marker', 'FS_NOT_FOUND'))
          : files.resolve(p, opts),
        stat: async (t, s) => {
          const info = await files.stat(t, s)
          if (info === undefined) return undefined
          return t.targetKey === agentsPath ? { type: info.type, version: info.version } : info
        },
        streamText: (t, s) => files.streamText(t, s),
      }
      const loaded = await AgentInstructions.loadBaselineInstructions({
        cwd: dir,
        dshHome: join(dir, 'unused-home'),
        agentsHome: join(dir, 'unused-agents'),
        projectRootMarkers: ['.missing'],
        maxBytes: 65536,
        maxSourceBytes: 1024,
      }, missingMarkerFiles)
      expect(loaded?.text).toContain('0123456789ABCDEF')

      const capped = await AgentInstructions.loadBaselineInstructions({
        cwd: dir,
        dshHome: join(dir, 'unused-home'),
        agentsHome: join(dir, 'unused-agents'),
        projectRootMarkers: ['.missing'],
        maxBytes: 65536,
        maxSourceBytes: 4,
      }, missingMarkerFiles)
      expect(capped).toBeUndefined()

      const denied = new FsError('denied', 'FS_PERMISSION_DENIED')
      const deniedFiles: InstructionFileSystem = {
        resolve: (p, opts) => files.resolve(p, opts),
        stat: (t, s) => t.targetKey.endsWith('.git') ? Promise.reject(denied) : files.stat(t, s),
        streamText: (t, s) => files.streamText(t, s),
      }
      await expect(AgentInstructions.loadBaselineInstructions({
        cwd: dir,
        dshHome: join(dir, 'unused-home'),
        agentsHome: join(dir, 'unused-agents'),
        projectRootMarkers: ['.git'],
        maxBytes: 65536,
      }, deniedFiles)).rejects.toBe(denied)
    } finally {
      await dispose()
    }
  })

  it('invalidates expectedVersions when pending switch baseline differs from durable visible baseline', async () => {
    const { local, remote } = await checkouts()
    await write(join(remote, 'sub', 'deep', 'file.ts'), 'export const x = 1\n')
    const { ctx, agent } = await setup(local, inProcess)
    try {
      expect(text(await step(ctx, agent))).toContain('local checkout rule')

      // Switch to a deeper directory of remote on a rejected pre-step so its baseline sits pending (not yet durable),
      // leaving baselinePreparations on that baseline while durable history still holds local's baselineIdentity.
      agent.session.append('workspace-root/change', { cwd: local, host: { id: 'build', cwd: join(remote, 'sub') } })
      await agentEvents(ctx, agent).waterfall(
        'agent/pre-step',
        { modelSelection: { provider: 'mock', model: 'mock' }, messages: [], turn: nextTurn++, step: 1, signal: new AbortController().signal },
        () => Promise.resolve({ kind: 'reject' as const, messages: [] }),
      )

      // Next compose with a touched path triggers buildSnapshotRequest with identity (local) !== preparedIdentity (remote).
      const exec: ToolExecution = {
        token: Symbol('tok-mismatch') as ToolExecutionToken,
        callId: brandString<ToolCallId>('call-mismatch'),
        rootCallId: brandString<ToolCallId>('call-mismatch'),
        name: 'read',
        arguments: { file_path: join(remote, 'sub', 'deep', 'file.ts') },
        agent,
        host: { id: brandString<ToolHostId>('build'), cwd: join(remote, 'sub') },
        signal: new AbortController().signal,
      }
      ctx.emit('tools/result', exec, { content: [{ type: 'text', text: 'ok' }], isError: false, value: null })
      const combined = text(await step(ctx, agent))
      expect(combined).toContain('remote checkout rule')
      expect(combined).toContain('remote sub rule')
      expect(combined).toContain('remote deep rule')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('execution-host home scopes', () => {
  it('lists the home files of an execution host in the path form of its platform', () => {
    expect(executionHostHomeFiles('/home/u', 'linux')).toEqual(['/home/u/.dsh/AGENTS.md', '/home/u/.agents/AGENTS.md'])
    expect(executionHostHomeFiles('C:\\Users\\u', 'win32')).toEqual(['C:\\Users\\u\\.dsh\\AGENTS.md', 'C:\\Users\\u\\.agents\\AGENTS.md'])
  })

  it.each([
    ['POSIX', '/home/u', 'linux'],
    ['Windows', 'C:\\Users\\u', 'win32'],
  ])('keys %s home files as user-global scopes of the user-global candidate group that map back to their paths', (_form, home, platform) => {
    const resolved = resolveConfig({ maxBytes: 65536 })
    const files = executionHostHomeFiles(home, platform)
    for (const path of files) {
      const scope = instructionScopeKey(path)
      const { directory, candidateName } = decodeScopeKey(scope)
      expect(candidateName).toBe('AGENTS.md')
      expect(inUserGlobalChain(directory)).toBe(true)
      expect(instructionCandidateGroup(directory)).toBe(instructionCandidateGroup('agents-global'))
      expect(scopeInstructionFile(scope, '/repo', resolved)).toEqual({ absolutePath: path, displayPath: path })
    }
    expect(new Set(files.map(instructionScopeKey)).size).toBe(2)
  })

  it('renders files that share an absolute path on two machines as separate sections when the chains are budgeted apart', () => {
    const files = [
      { absolutePath: '/home/u/.dsh/AGENTS.md', displayPath: '~/.dsh/AGENTS.md', content: 'this machine rule' },
      { absolutePath: '/home/u/.dsh/AGENTS.md', displayPath: '/home/u/.dsh/AGENTS.md', content: 'host home rule' },
      { absolutePath: '/repo/AGENTS.md', displayPath: 'AGENTS.md', content: 'project rule' },
    ]
    // The user-global chain fits alone and the whole set does not, so each chain renders under its own budget.
    const maxBytes = Buffer.byteLength(renderAgentInstructionSet(files.slice(0, 2), { maxBytes: 65536 }).rendered.text)
    const { rendered, included } = renderAgentInstructionSet(files, { maxBytes })
    expect(Buffer.byteLength(renderAgentInstructionSet(files, { maxBytes: 65536 }).rendered.text)).toBeGreaterThan(maxBytes)
    expect(rendered.text).toContain([
      'Instructions from: ~/.dsh/AGENTS.md', '', 'this machine rule', '',
      'Instructions from: /home/u/.dsh/AGENTS.md', '', 'host home rule', '',
      'Instructions from: AGENTS.md', '', 'project rule',
    ].join('\n'))
    expect(included.map(file => file.displayPath)).toEqual(files.map(file => file.displayPath))
  })

  it('budgets a home file of the execution host with the user-global chain', () => {
    const files = [
      { absolutePath: '/this/.dsh/AGENTS.md', displayPath: '~/.dsh/AGENTS.md', content: 'l'.repeat(100) },
      { absolutePath: '/home/u/.dsh/AGENTS.md', displayPath: '/home/u/.dsh/AGENTS.md', content: 'h'.repeat(500) },
      { absolutePath: '/repo/AGENTS.md', displayPath: 'AGENTS.md', content: 'p'.repeat(300) },
    ]
    // One byte short of the two user-global files: their chain drops its broadest file, and the project chain fits.
    const maxBytes = Buffer.byteLength(renderAgentInstructionSet(files.slice(0, 2), { maxBytes: 65536 }).rendered.text) - 1
    const { rendered } = renderAgentInstructionSet(files, { maxBytes })
    expect(rendered.omitted.map(file => file.displayPath)).toEqual(['~/.dsh/AGENTS.md'])
    expect(rendered.text).toContain(`Instructions from: /home/u/.dsh/AGENTS.md\n\n${'h'.repeat(500)}`)
    expect(rendered.text).toContain(`Instructions from: AGENTS.md\n\n${'p'.repeat(300)}`)
  })

  it('escapes project paths that would read as absolute, so they stay project scopes', () => {
    for (const relativePath of ['C:/sub/AGENTS.md', 'C:', '\\x/AGENTS.md']) {
      const escaped = escapeProjectDisplayPath(relativePath)
      expect(escaped).toBe(`.${sep}${relativePath}`)
      expect(inUserGlobalChain(scopeForDisplayPath(escaped))).toBe(false)
    }
    expect(escapeProjectDisplayPath('Cx/AGENTS.md')).toBe('Cx/AGENTS.md')
    expect(escapeProjectDisplayPath('')).toBe('')
  })

  it.skipIf(process.platform === 'win32')('keeps a POSIX project directory named like a drive in its own project scope', async () => {
    const { local } = await checkouts()
    const repo = await realpath(await mkdtemp(join(tmpdir(), 'dsh-instructions-drive-name-')))
    tempDirs.push(repo)
    await mkdir(join(repo, '.git'), { recursive: true })
    await write(join(repo, 'C:/sub/AGENTS.md'), 'drive-named directory rule')
    const { ctx, agent } = await setup(local, undefined)
    try {
      agent.session.append('workspace-root/change', { cwd: join(repo, 'C:/sub') })
      expect(text(await step(ctx, agent))).toContain('Instructions from: ./C:/sub/AGENTS.md\n\ndrive-named directory rule')
      expect(await step(ctx, agent)).toEqual([])

      await rm(join(repo, 'C:/sub/AGENTS.md'))
      const removed = await step(ctx, agent)
      const source = removed[0]?.source
      expect(source?.kind === 'agent-instructions' ? source.changes : []).toEqual([
        { action: 'remove', scope: './C:/sub\u0000AGENTS.md', path: './C:/sub/AGENTS.md' },
      ])
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)
})
