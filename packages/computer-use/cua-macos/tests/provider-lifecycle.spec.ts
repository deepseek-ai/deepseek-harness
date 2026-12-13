/** Native helper replacement is synchronized with Agent and provider disposal. */
import { randomUUID } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { executeModelToolFixture, executeDefinitionFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setImmediate } from 'node:timers/promises'
import { Context, FiberState } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import { initProfile, mountRootInclude, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import ConfigEditor from '@deepseek-ai/dsh-config-editor'
import Settings from '@deepseek-ai/dsh-settings'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import Hmr from '@deepseek-ai/dsh-hmr'
import type { Agent } from '@deepseek-ai/dsh-agent'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import type { CuaApplicationId } from '@deepseek-ai/dsh-cua/types'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import { COMMON_GUIDANCE, PLATFORM_INPUT_NOTES } from '@deepseek-ai/dsh-cua/guidance'
import * as Cua from '@deepseek-ai/dsh-cua'
import { CuaConfig, installCua, type CuaOperationPrepareEvent, type CuaOperationSubmitEvent } from '@deepseek-ai/dsh-cua'
import { createConfigProjector } from '@deepseek-ai/dsh-app-boot/src/config-schema/projector.ts'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import UserQuestions, { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import NodeRuntime, { type Config as NodeRuntimeConfig } from '@deepseek-ai/dsh-ptc-runtime-node'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { LlmAdapter, LlmError, type ToolCallId, type LlmResolvedModelInfo, type StreamChunk, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import Subprocess from '@deepseek-ai/dsh-subprocess'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import { expect, it, onTestFinished, vi } from 'vitest'
import sharp from 'sharp'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { watchWindowActivity } from '../src/recent-activity.ts'
import { StateResult } from '@deepseek-ai/dsh-cua/protocol'
import * as NativeProvider from '../src/index.ts'
import { NativeError, NativeClient, type NativePrepare } from '@deepseek-ai/dsh-cua/native-client'
import type { NativeBuildSpec } from '../src/native-build.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const native = vi.hoisted(() => ({
  connect: vi.fn<typeof import('../src/shared-native.ts')['createSharedNativeChannel']>(),
  prepare: vi.fn<(spec: NativeBuildSpec) => Promise<string>>(),
  architecture: vi.fn(() => 'arm64' as const),
  cleanup: vi.fn<NativeClient['requestCleanup']>(),
  request: vi.fn<NativeClient['request']>(), dispose: vi.fn(), instances: [] as Array<{ disposed: boolean; dispose: () => Promise<void> }>,
  reportDiagnostic: undefined as ((message: string) => void) | undefined,
}))
vi.mock('../src/shared-native.ts', () => ({ createSharedNativeChannel: native.connect }))
vi.mock('../src/native-build.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/native-build.ts')>(),
  nativeHostArchitecture: native.architecture,
  prepareNativeExecutable: native.prepare,
}))
vi.mock('@deepseek-ai/dsh-cua/native-client', async importOriginal => ({
  ...await importOriginal<typeof import('@deepseek-ai/dsh-cua/native-client')>(),
  NativeClient: class {
    disposed = false
    cleanupSettled = false
    constructor(...args: ConstructorParameters<typeof NativeClient>) {
      this.channel = args[2](args[0], args[1])
      native.reportDiagnostic = args[3]
      native.instances.push(this)
    }
    private readonly channel: ReturnType<typeof native.connect>
    private readonly cleanups = new Set<Parameters<NativeClient['registerCleanup']>[0]>()
    private cleaning?: Promise<void>
    requestCleanup = native.cleanup
    request = native.request
    registerCleanup(cleanup: Parameters<NativeClient['registerCleanup']>[0]) {
      if (this.disposed) throw new Error('The fixture connection is closing')
      this.cleanups.add(cleanup)
      return () => { this.cleanups.delete(cleanup) }
    }
    onFailed() { return () => undefined }
    invalidate() { this.disposed = true }
    async dispose() {
      const canRequest = !this.disposed
      this.disposed = true
      this.cleaning ??= Promise.resolve().then(async () => {
        try {
          const results = await Promise.allSettled([...this.cleanups].map(cleanup => Promise.resolve().then(() => cleanup(canRequest))))
          this.cleanups.clear()
          const failed = results.find(result => result.status === 'rejected')
          if (failed?.status === 'rejected') throw failed.reason
        } finally {
          this.channel.close()
          await this.channel.waitForClose()
        }
      })
      try { await this.cleaning } finally {
        try { await native.dispose() } finally { this.cleanupSettled = true }
      }
    }
  },
}))

const config = {
  permissionPollIntervalMs: 1000, recentActivityWindowMs: 30_000,
  inputGap: NativeProvider.Config({}).inputGap,
  blockSystemInput: false, requireSystemInputApproval: true, approvalTimeoutMs: 30_000,
  agentPreset: false, offerSkill: false,
  standaloneRunCode: CuaConfig({}).standaloneRunCode,
  helperPath: resolve('fixture-helper'), sourceSigning: 'ad-hoc', buildTimeoutMs: 300_000, timeoutMs: 10_000, connectTimeoutMs: 5000, screenshotTimeoutMs: 5000, axTimeoutMs: 3000, maxRequestBytes: 1024, maxResponseBytes: 4096, maxClipboardBytes: 8192, pasteReadTimeoutMs: 1000, maxAppMatches: 20,
  graceMs: 10, textEventIntervalMs: 8, maxClickHoldMs: 7000, maxElements: 64, maxDepth: 8, dragDurationMs: 200, dragSteps: 10,
} satisfies Omit<NativeProvider.Config, 'allowedApps'>

const { helperPath: _helperPath, ...automaticConfig } = config

it('keeps the watch duration macOS-owned and validates integer milliseconds', () => {
  expect(NativeProvider.Config({}).recentActivityWindowMs).toBe(30_000)
  expect(NativeProvider.Config({ recentActivityWindowMs: 1001 }).recentActivityWindowMs).toBe(1001)
  expect(CuaConfig({})).not.toHaveProperty('recentActivityWindowMs')
  for (const recentActivityWindowMs of [0, -1, 0.5, 2 ** 31]) {
    expect(() => NativeProvider.Config({ recentActivityWindowMs })).toThrow()
  }
})

it('resolves input gap overrides independently for each macOS action', () => {
  const defaults = {
    show: { quietForMs: 500, maxWaitMs: 2000, events: 'keyboard' },
    activate: { quietForMs: 1000, maxWaitMs: 4000, events: 'keyboard' },
    useSystemInput: { quietForMs: 500, maxWaitMs: 1000, events: 'all' },
  }
  expect(NativeProvider.Config({}).inputGap).toEqual(defaults)
  for (const action of ['show', 'activate', 'useSystemInput'] as const) {
    for (const override of [{ quietForMs: 123 }, { maxWaitMs: 321 }, { events: action === 'useSystemInput' ? 'keyboard' : 'all' }]) {
      expect(NativeProvider.Config({ inputGap: { [action]: override } }).inputGap)
        .toEqual({ ...defaults, [action]: { ...defaults[action], ...override } })
    }
    for (const key of ['quietForMs', 'maxWaitMs']) {
      for (const invalid of [0, -1, 0.5, 2 ** 31]) {
        expect(() => NativeProvider.Config({ inputGap: { [action]: { [key]: invalid } } })).toThrow()
      }
    }
    expect(() => NativeProvider.Config({ inputGap: { [action]: { events: 'mouse' } } })).toThrow()
  }
})

it('defaults to ad-hoc signing and requires a keychain path for certificate signing', () => {
  expect(NativeProvider.Config({}).sourceSigning).toBe('ad-hoc')
  expect(NativeProvider.Config({}).requireSystemInputApproval).toBe(true)
  expect(NativeProvider.Config({ sourceSigning: 'ad-hoc' }).sourceSigning).toBe('ad-hoc')
  for (const sourceSigning of [{ identity: 'Apple Development: Example', keychain: '/keychains/custom.keychain-db' }, { identity: 'ABC123', keychain: '/keychains/custom.keychain-db' }]) {
    expect(NativeProvider.Config({ sourceSigning }).sourceSigning).toEqual(sourceSigning)
  }
  for (const sourceSigning of ['local-identity', 'developer-id', {}, { identity: 'Example' }, { identity: '' }, { identity: ' ' }, { identity: 'Example', keychain: 'relative' }, ...['-', '--help', '-Example', ' Example'].map(identity => ({ identity, keychain: '/keychains/custom.keychain-db' }))]) {
    expect(() => NativeProvider.Config({ sourceSigning } as never)).toThrow()
  }
})

it('projects shared controls and macOS signing without adding signing to the shared schema', async () => {
  const project = await createConfigProjector()
  const projected = project(NativeProvider.Config, 'cua-macos')
  for (const field of ['sourceSigning', 'permissionPollIntervalMs', 'agentPreset', 'helperPath']) {
    expect(projected.schema.anyOf?.[0]).toHaveProperty(`properties.${field}`)
  }
  expect(CuaConfig({})).toMatchObject({ maxElements: 2000, maxDepth: 25 })
  expect(NativeProvider.Config({})).toMatchObject({ maxElements: 5000, maxDepth: 50 })
  const limits = { maxElements: 100000, maxDepth: 512 }
  expect(NativeProvider.Config(limits)).toMatchObject(limits)
  expect(() => NativeProvider.Config({ maxElements: 100001 })).toThrow()
  expect(() => NativeProvider.Config({ maxDepth: 513 })).toThrow()
  expect(CuaConfig({})).not.toHaveProperty('sourceSigning')
  expect(CuaConfig.dict).not.toHaveProperty('sourceSigning')
  expect(NativeProvider.Config({ sourceSigning: 'ad-hoc', timeoutMs: 1234 })).toMatchObject({
    agentPreset: 'ptc', sourceSigning: 'ad-hoc', permissionPollIntervalMs: 1000, timeoutMs: 1234,
  })
})

it('defaults the explicit click hold limit to five seconds and accepts a configured zero or larger limit', () => {
  expect(NativeProvider.Config({}).maxClickHoldMs).toBe(5000)
  for (const maxClickHoldMs of [0, 7000]) expect(NativeProvider.Config({ maxClickHoldMs }).maxClickHoldMs).toBe(maxClickHoldMs)
  for (const maxClickHoldMs of [-1, 0.5, 2 ** 31]) expect(() => NativeProvider.Config({ maxClickHoldMs })).toThrow()
})

class ImageAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text', 'image'] })
  }
  stream(): AsyncIterable<StreamChunk> { throw new Error('This direct tool test does not request model generation') }
}

const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC'
const imageMetadata = { pixelWidth: 1, pixelHeight: 1, bounds: { x: 2, y: 3, width: 1, height: 1 }, coordinateSpace: 'window-points', windowId: '7' }

/** Node runtime program formats each PTC case runs under; `complete` renders a statement producing the program value. */
const PTC_MODES = [
  { mode: 'per-call', config: { executionMode: 'per-call' }, complete: (expression: string) => `return ${expression};` },
  { mode: 'scoped REPL', config: { executionMode: 'persistent-in-memory', replScoped: true }, complete: (expression: string) => `${expression};` },
] as const satisfies readonly { mode: string; config: NodeRuntimeConfig; complete: (expression: string) => string }[]
type PtcMode = typeof PTC_MODES[number]

function fixtureChannel() {
  const done: PromiseWithResolvers<void> = Promise.withResolvers()
  const stdin = new PassThrough(), stdout = new PassThrough()
  const close = () => { stdin.destroy(); stdout.destroy(); done.resolve() }
  onTestFinished(close)
  return { stdin, stdout, done: done.promise, close, waitForClose: () => done.promise }
}

async function setup(
  model?: { provider: string; model: string }, ptc?: PtcMode, overrides: Parameters<typeof NativeProvider.Config>[0] = {},
) {
  native.connect.mockReset().mockImplementation(fixtureChannel)
  native.cleanup.mockReset().mockResolvedValue([])
  native.request.mockReset().mockResolvedValue([])
  native.dispose.mockReset()
  native.instances.length = 0
  native.reportDiagnostic = undefined
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, ptc ? { workingDirectory: true, tools: { mode: 'ptc' } } : {})
  await ctx.plugin(ComputerUseRegistry)
  if (ptc) {
    await ctx.plugin(SubprocessLocal)
    await ctx.plugin(Sandbox)
    await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' })
    await ctx.plugin(NodeRuntime, ptc.config)
  } else await ctx.plugin(Subprocess, [])
  const provider = await ctx.plugin(NativeProvider, { ...config, ...overrides })
  await mountAgentLoopTestHarness(ctx)
  const handle = await ctx.agents.create({ sessionId: brandString<SessionId>('native-lifecycle'), meta: { cwd: process.cwd() }, ...model ? { agentOptions: model } : {} })
  let index = 0
  const execute = (method = 'listApps', params: Record<string, unknown> = {}, signal = new AbortController().signal) => executeToolFixture(ctx, {
    agent: handle.agent, signal, callId: brandString<ToolCallId>(`lifecycle-${++index}`), name: 'cua', arguments: { method, params },
  })
  // Under a PTC root `cua` is a program binding; record the definition the first program call runs.
  const bindings: { cua?: ToolDefinition } = {}
  ctx.on('tools/execute', (exec, next) => {
    if (exec.name === 'cua' && exec.definition !== undefined) bindings.cua ??= exec.definition
    return next()
  })
  return { ctx, provider, handle, execute, ptc, bindings }
}

class WaitingModel extends LlmAdapter {
  constructor(private readonly entered: () => void) { super() }
  async * stream(options: import('@deepseek-ai/dsh-llm').GenerateOptions): AsyncIterable<StreamChunk> {
    this.entered()
    await new Promise<void>((resolve) => {
      if (options.signal?.aborted) resolve()
      else options.signal?.addEventListener('abort', () => { resolve() }, { once: true })
    })
    yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Fixture cancelled' } } }
  }
}

async function thinkingTurn(f: Awaited<ReturnType<typeof setup>>) {
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const provider = `thinking-${randomUUID()}`
  f.ctx.llm.registerAdapter([provider], new WaitingModel(entered.resolve))
  Object.assign(f.handle.agent.options, { provider, model: 'fixture' })
  f.handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Wait for input' }], source: { kind: 'user' } }))
  onTestFinished(async () => { f.handle.agent.cancel({ kind: 'user' }); await f.handle.agent.whenIdle() })
  await entered.promise
}

const panelApp = { id: brandString<CuaApplicationId>('a'.repeat(64)), name: 'Fixture', executablePath: '/fixture/app' }
const panelIconPath = '/fixture/selected-icon'
const panelIcon = 'data:image/png;base64,cG5n'

async function setupDelegatedPanel() {
  const { ctx, handle } = await setup({ provider: 'panel', model: 'fixture' }, undefined, { allowedApps: [panelApp] })
  await ctx.plugin(FileSystem)
  await ctx.plugin(WorkingDirectory)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  let entered: PromiseWithResolvers<void> = Promise.withResolvers()
  ctx.llm.registerAdapter(['panel'], new WaitingModel(() => { entered.resolve() }))
  native.request.mockImplementation(async (method) => {
    if (method === 'getApp') return { appHandle: 'fixture-handle', name: panelApp.name, running: true, authorization: panelApp }
    if (method === 'getState') return { appHandle: 'fixture-handle', windowId: '7', snapshotId: 'snapshot', tree: '', windows: [], truncated: false }
    if (method === 'applicationIcons') return { [panelIconPath]: panelIcon }
    return []
  })
  const signal = new AbortController().signal
  const start = async (parent: Agent) => {
    entered = Promise.withResolvers()
    const activation = await ctx.subagents.startActivation({ parent, provider: 'spawn', label: 'Fixture',
      prompt: [{ type: 'text', text: 'Fixture' }], signal, delivery: 'caller' })
    await entered.promise
    return { agent: ctx.agents.get(activation.childId)!, activation }
  }
  const tool = async (agent: Agent, method: string, params: Record<string, unknown>) => {
    const result = await executeToolFixture(ctx, { agent, name: 'cua', arguments: { method, params },
      signal, callId: brandString<ToolCallId>(randomUUID()) })
    expect(result.isError, JSON.stringify(result)).toBe(false)
  }
  const rows = async (agent: Agent) => {
    for await (const apps of ctx.cuaAccess.sessionApps(agent.id, signal)) return apps
    throw new Error('Missing initial CUA panel snapshot')
  }
  return { ctx, root: handle.agent, start, rows,
    icon: (agent: Agent) => ctx.cuaAccess.sessionAppIcon(agent.id, panelApp.id),
    select: (agent: Agent) => tool(agent, 'getApp', { selector: panelApp.name }),
    readWindow: (agent: Agent) => tool(agent, 'getState', { appHandle: 'fixture-handle', windowId: '7' }) }
}

it('shows a grandchild operation on the root panel after its direct creator is disposed', async () => {
  const f = await setupDelegatedPanel()
  const creator = await f.start(f.root)
  const leaf = await f.start(creator.agent)
  await creator.activation.dispose()
  await f.select(leaf.agent)
  await f.readWindow(leaf.agent)
  const active = await f.rows(leaf.agent)
  expect(active).toMatchObject([{ appId: panelApp.id, status: 'running' }])
  expect(await f.rows(f.root)).toEqual(active)
  expect(await f.rows(creator.agent)).toEqual([])
})

it('keeps the root row idle while a sibling holds the app without operating a window', async () => {
  const f = await setupDelegatedPanel()
  const first = await f.start(f.root)
  const second = await f.start(f.root)
  await f.select(first.agent)
  await f.readWindow(first.agent)
  const active = await f.rows(f.root)
  expect(active).toMatchObject([{ status: 'running' }])
  await f.select(second.agent)
  expect(await f.rows(second.agent)).toEqual([])
  await first.activation.dispose()
  expect(await f.rows(f.root)).toEqual([{ ...active[0], status: 'done' }])
  const side = await f.ctx.agents.create({ sessionId: brandString<SessionId>('panel-side'),
    meta: { origin: 'side', parentSession: f.root.id } })
  await f.select(side.agent)
  await second.activation.dispose()
  expect(await f.rows(f.root)).toEqual([{ ...active[0], status: 'inactive' }])
})

it('keeps the selected icon on root and child rows when a child uses an older root grant', async () => {
  const f = await setupDelegatedPanel()
  await f.select(f.root)
  expect(await f.icon(f.root)).toBeNull()
  const creator = await f.start(f.root)
  const child = await f.start(creator.agent)
  const sibling = await f.start(f.root)
  native.request.mockResolvedValueOnce({ appHandle: 'fixture-handle', name: panelApp.name, running: true,
    authorization: { ...panelApp, iconPath: panelIconPath } })
  await f.select(child.agent)
  await f.readWindow(child.agent)
  expect(await f.icon(f.root)).toBe(panelIcon)
  expect(await f.icon(child.agent)).toBe(panelIcon)
  expect(await f.icon(creator.agent)).toBeNull()
  expect(await f.icon(sibling.agent)).toBeNull()
  await child.activation.dispose()
  expect(await f.icon(f.root)).toBe(panelIcon)
  expect(await f.icon(child.agent)).toBeNull()
})

async function executeProgram(
  f: Awaited<ReturnType<typeof setup>>, name: 'run_code' | 'cua_run_code',
  code: string, description: string, signal = new AbortController().signal,
) {
  const input = { agent: f.handle.agent, callId: brandString<ToolCallId>(`keyboard-${name}`), name, arguments: { code, description }, signal }
  if (name === 'run_code') return executeModelToolFixture(f.ctx, input)
  const cua = f.bindings.cua
  if (cua === undefined) throw new Error('a run_code program must call cua before a cua_run_code program')
  const programs = new PtcToolRegistry(f.ctx, { name, description: 'Run a computer use program.', runtime: f.ctx.ptcRuntime })
  programs.register(cua)
  return executeDefinitionFixture(f.ctx, programs.getAll()[0]!, input)
}

async function selectApplication(f: Awaited<ReturnType<typeof setup>>) {
  await f.ctx.plugin(UserQuestions)
  f.ctx.on('user-questions/request', async () => ({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }))
  native.request.mockResolvedValueOnce({ appHandle: 'app-one', name: 'Fixture', running: true,
    authorization: { id: 'a'.repeat(64), name: 'Fixture', executablePath: '/fixture/app' } })
  // Under a PTC root the model reaches `cua` from a program.
  const selected = f.ptc === undefined
    ? await f.execute('getApp', { selector: 'Fixture' })
    : await executeProgram(f, 'run_code', f.ptc.complete("await tools.cua({ method: 'getApp', params: { selector: 'Fixture' } })"), 'Select Fixture')
  expect(selected.isError).toBe(false)
}

function activityStep(f: Awaited<ReturnType<typeof setup>>, signal = new AbortController().signal) {
  return f.ctx.waterfall('agent/pre-step', {
    agent: f.handle.agent, messages: [], turn: 1, step: 2, modelSelection: { provider: 'test', model: 'test' }, signal,
  }, async () => ({ kind: 'enter' as const, messages: [] }))
}

it.each([['agent', 'Another agent'], ['external-input', 'A user or an automated program']] as const)(
  'keeps the single-window wording for repeated %s hits', async (source, actor) => {
    const f = await setup()
    await selectApplication(f)
    native.request.mockResolvedValueOnce({ appHandle: 'app-one', windowId: '7', snapshotId: 's', tree: '', windows: [], truncated: false })
    await f.execute('getState', { appHandle: 'app-one', windowId: '7' })
    const hit = { appHandle: 'app-one', windowId: '7', source }
    native.request.mockResolvedValueOnce([hit, hit])
    expect(await activityStep(f)).toMatchObject({ messages: [{ source: { kind: 'cua-activity' }, content: [{ type: 'text',
      text: `<system-reminder>\n${actor} interacted with window 7. Check its current state before acting on an earlier observation.\n</system-reminder>`,
    }] }] })
    expect(await activityStep(f)).toMatchObject({ messages: [] })
  },
)

it('groups authorized windows once per source in a single model message', async () => {
  const f = await setup()
  await selectApplication(f)
  native.request.mockResolvedValueOnce({ appHandle: 'app-one', windowId: '7', snapshotId: 's', tree: '', windows: [], truncated: false })
  await f.execute('getState', { appHandle: 'app-one', windowId: '7' })
  const hit = (source: 'agent' | 'external-input', windowId: string, appHandle = 'app-one') => ({ source, windowId, appHandle })
  native.request.mockResolvedValueOnce([
    hit('agent', '9'), hit('external-input', '8'), hit('external-input', '7'), hit('agent', '7'),
    hit('agent', '9'), hit('external-input', '7'), hit('agent', '8', 'unselected'),
  ])
  expect(await activityStep(f)).toMatchObject({ messages: [{ source: { kind: 'cua-activity' }, content: [{ type: 'text', text: [
    '<system-reminder>',
    'A user or an automated program interacted with windows 7 and 8.',
    'Another agent interacted with windows 7 and 9.',
    'Recheck any listed window before relying on an earlier observation.',
    '</system-reminder>',
  ].join('\n') }] }] })
  native.request.mockResolvedValueOnce([hit('agent', '10'), hit('agent', '7'), hit('agent', '2')])
  expect(await activityStep(f)).toMatchObject({ messages: [{ content: [{ text: [
    '<system-reminder>',
    'Another agent interacted with windows 2, 7, and 10.',
    'Recheck any listed window before relying on an earlier observation.',
    '</system-reminder>',
  ].join('\n') }] }] })
  native.request.mockResolvedValueOnce([hit('agent', '7', 'unselected')])
  expect(await activityStep(f)).toMatchObject({ messages: [] })
})

it('keeps an unrelated authorized read out of another provider’s notice collector', async () => {
  const f = await setup()
  const other = new Context()
  onTestFinished(() => other.fiber.dispose())
  const collector = watchWindowActivity(other, NativeProvider.Config(config))
  const client = new NativeClient(f.ctx, { ...config, cwd: process.cwd() }, (host, bounds) => native.connect(host, bounds, config))
  onTestFinished(() => client.dispose())
  const readCached = vi.fn()
  collector.windowRead!({ agent: f.handle.agent, windowId: '7', appHandle: StateResult.shape.appHandle.parse('other'),
    client, access: { readCached } })({})
  expect(await other.waterfall('agent/pre-step', { agent: f.handle.agent, messages: [], turn: 1, step: 1,
    modelSelection: { provider: 'test', model: 'test' }, signal: new AbortController().signal },
  async () => ({ kind: 'enter' as const, messages: [] })) ).toMatchObject({ messages: [] })
  expect(readCached).not.toHaveBeenCalled()
})

it('collects a keyboard-only watch once after a cancelled step and checks the live application grant', async () => {
  const f = await setup()
  await selectApplication(f)
  native.request.mockResolvedValueOnce({ dispatched: true })
  await f.execute('typeText', { appHandle: 'app-one', text: 'a' })
  const controller = new AbortController()
  native.request.mockImplementationOnce(async () => {
    controller.abort()
    return [{ appHandle: 'app-one', windowId: '8', source: 'agent' }]
  })
  expect(await activityStep(f, controller.signal)).toMatchObject({ messages: [] })
  native.request.mockResolvedValueOnce([{ appHandle: 'app-one', windowId: '8', source: 'agent' },
    { appHandle: 'app-one', windowId: '8', source: 'external-input' }])
  expect(await activityStep(f)).toMatchObject({ messages: [{ content: [{ text: [
    '<system-reminder>',
    'A user or an automated program interacted with window 8.',
    'Another agent interacted with window 8.',
    'Recheck any listed window before relying on an earlier observation.',
    '</system-reminder>',
  ].join('\n') }] }] })
  const take = native.request.mock.calls.find(([method]) => method === 'takeWindowActivity')
  expect(take?.[1].readKey).toEqual(expect.any(String))
  expect(take?.[2]).toBeInstanceOf(AbortSignal)
  expect(await activityStep(f)).toMatchObject({ messages: [] })
})

it('waits for the activity owner channel to acknowledge closure during Agent disposal', async () => {
  const f = await setup()
  const transport = fixtureChannel()
  native.connect.mockReturnValueOnce(transport)
  await f.execute()
  const closing = vi.spyOn(transport, 'close')
  const waiting: PromiseWithResolvers<void> = Promise.withResolvers()
  const released: PromiseWithResolvers<void> = Promise.withResolvers()
  vi.spyOn(transport, 'waitForClose').mockImplementation(() => {
    waiting.resolve()
    return released.promise
  })
  let disposed = false
  const disposal = f.handle.dispose().then(() => { disposed = true })
  try {
    await waiting.promise
    expect(closing).toHaveBeenCalledOnce()
    expect(disposed).toBe(false)
  } finally { released.resolve(); await disposal }
  expect(disposed).toBe(true)
})

it('withholds denied windows and preserves a batch across interrupted authorization', async () => {
  const f = await setup()
  await selectApplication(f)
  native.request.mockResolvedValueOnce({ dispatched: true })
  await f.execute('typeText', { appHandle: 'app-one', text: 'a' })
  const rows = ['unselected', 'app-one'].map((appHandle, i) => ({ appHandle, windowId: String(i + 1), source: 'agent' }))
  const stop = new AbortController()
  native.request.mockResolvedValueOnce(rows).mockImplementationOnce(async () => { stop.abort(); return [] })
  expect(await activityStep(f, stop.signal)).toMatchObject({ messages: [] })
  const delivered = JSON.stringify(await activityStep(f))
  expect(delivered).toContain('interacted with window 2.')
  expect(delivered).not.toContain('interacted with window 1.')
  native.request.mockRejectedValueOnce(new NativeError('NATIVE_BUSY', 'fixture busy'))
  expect(await activityStep(f)).toMatchObject({ messages: [] })
  const started: PromiseWithResolvers<void> = Promise.withResolvers()
  native.request.mockImplementationOnce((_method, _params, signal) => new Promise((_resolve, reject) => {
    started.resolve()
    signal.addEventListener('abort', () => { reject(new Error('Activity query cancelled')) }, { once: true })
  }))
  const checking = activityStep(f)
  await started.promise
  await f.provider.dispose()
  expect(await checking).toMatchObject({ messages: [] })
})

it.each([
  { method: 'activate', caught: false }, { method: 'activate', caught: true }, { method: 'pressKey', caught: false },
])('reports a busy input refusal only through PTC ($method, caught: $caught)', async ({ method, caught }) => {
  const f = await setup(undefined, PTC_MODES[0], { requireSystemInputApproval: false })
  await selectApplication(f)
  const message = method === 'activate' ? 'Recent keyboard activity on this Mac. activate was not performed.'
    : 'Recent user input on this Mac. pressKey was not performed.'
  const sent: string[] = []
  native.request.mockImplementation(async (op) => {
    sent.push(op)
    if (op === method) throw new NativeError('USER_ACTIVE', message)
    return { dispatched: true }
  })
  const show = "await tools.cua({ method: 'show', params: { appHandle: 'app-one' } });"
  const params = { appHandle: 'app-one', ...method === 'pressKey' && { key: 'w', useSystemInput: true } }
  const operation = `await tools.cua(${JSON.stringify({ method, params })});`
  const handleRefusal = `try { ${operation} } catch (e) { if (!e.message.includes(${JSON.stringify(message)})) throw e }`
  const program = show + (caught ? handleRefusal : operation) + show
  const result = await executeProgram(f, 'run_code', program, 'Show a window, activate it and show it again')
  expect(result.isError).toBe(!caught)
  if (result.isError) expect(result.error.message).toContain(message)
  expect(sent).toEqual(caught ? ['show', method, 'show'] : ['show', method])
  const step = await f.ctx.waterfall('agent/pre-step', {
    agent: f.handle.agent, messages: [], turn: 1, step: 2, modelSelection: { provider: 'test', model: 'test' },
    signal: new AbortController().signal,
  }, async () => ({ kind: 'enter' as const, messages: [] }))
  expect(step).toMatchObject({ messages: [] })
})

it('accepts directional input on the Agent connection outside a turn', async () => {
  const f = await setup()
  await selectApplication(f)
  native.request.mockResolvedValueOnce({ dispatched: true })
  const result = await f.execute('sendKeyEvent', { appHandle: 'app-one', key: 'w', direction: 'down' })
  expect(result.isError).toBe(false)
  expect(native.request).toHaveBeenLastCalledWith('sendKeyEvent', { appHandle: 'app-one', key: 'w', direction: 'down' }, expect.any(AbortSignal), expect.any(String), undefined)
})

it.each(PTC_MODES)('holds a key across $mode programs in the same turn', async (mode) => {
  const f = await setup(undefined, mode)
  await thinkingTurn(f)
  await selectApplication(f)
  const held = new Set<string>()
  native.request.mockClear().mockImplementation(async (method, params) => {
    if (method === 'getHeldInputs') return [...held].map(key => ({ kind: 'key', key, appHandle: 'app-one', mode: 'application' }))
    expect(method).toBe('sendKeyEvent')
    const key = params.key
    if (typeof key !== 'string') throw new Error('The native fixture requires a key name')
    if (params.direction === 'down') held.add(key)
    else { expect(held.has(key)).toBe(true); held.delete(key) }
    return { dispatched: true }
  })
  expect((await executeProgram(f, 'run_code',
    mode.complete("await tools.cua({ method: 'sendKeyEvent', params: { appHandle: 'app-one', key: 'w', direction: 'down' } })"), 'Hold W')).isError).toBe(false)
  expect(held).toEqual(new Set(['w']))
  expect(native.cleanup).not.toHaveBeenCalled()
  expect((await executeProgram(f, 'cua_run_code',
    mode.complete("await tools.cua({ method: 'sendKeyEvent', params: { appHandle: 'app-one', key: 'w', direction: 'up' } })"), 'Release W')).isError).toBe(false)
  expect(held.size).toBe(0)
  expect(native.cleanup).not.toHaveBeenCalled()
  f.handle.agent.cancel({ kind: 'user' })
  await f.handle.agent.whenIdle()
  expect(native.cleanup).not.toHaveBeenCalled()
})

it('rejects a relative helper path before publishing computer-use operations', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await expect(NativeProvider.apply(ctx, { ...config, allowedApps: [], helperPath: 'relative-helper' })).rejects.toThrow('macOS CUA helperPath must be absolute')
})

it.each(['Allow for this session', 'Deny'])('obtains %s before a stopped application can launch', async (choice) => {
  const f = await setup()
  await f.ctx.plugin(UserQuestions)
  const asked: PromiseWithResolvers<void> = Promise.withResolvers()
  const answer = Promise.withResolvers<{ answers: Array<{ id: string; selected: string[] }> }>()
  onTestFinished(() => { answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] }) })
  f.ctx.on('user-questions/request', async () => { asked.resolve(); return answer.promise })
  const dispatched: CuaOperationSubmitEvent[] = []
  f.ctx.on('cua/operation-submit', (event) => { dispatched.push(event) })
  native.request.mockImplementation(async (method: string) => method === 'getApp'
    ? { appHandle: 'pending-app', name: 'Fixture', running: false, authorization: {
      id: 'a'.repeat(64), name: 'Fixture', executablePath: '/fixture/app',
    } }
    : { appHandle: 'pending-app', name: 'Fixture', running: true })
  const pending = f.execute('getApp', { selector: 'Fixture' })
  await asked.promise
  expect(native.request.mock.calls.map(call => call[0])).toEqual(['getApp'])
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: [choice] }] })
  const result = await pending
  expect(result.isError).toBe(choice === 'Deny')
  if (choice === 'Deny') expect(result.error?.info).toEqual({ name: 'NativeError', code: 'APP_ACCESS_DENIED' })
  expect(native.request.mock.calls.map(call => call[0])).toEqual(choice === 'Deny' ? ['getApp'] : ['getApp', 'launchApp'])
  expect(dispatched.map(({ method, target }) => ({ method, target }))).toEqual([{ method: 'getApp', target: undefined },
    ...choice === 'Deny' ? [] : [{ method: 'launchApp', target: { appId: 'a'.repeat(64), appName: 'Fixture' } }]])
  if (choice !== 'Deny') expect(result.value).toMatchObject({ appHandle: 'pending-app', running: true })
})

it('rejects a launch result that changes the approved handle', async () => {
  const f = await setup()
  await f.ctx.plugin(UserQuestions)
  f.ctx.on('user-questions/request', async () => ({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }))
  native.request.mockResolvedValueOnce({ appHandle: 'pending-app', name: 'Fixture', running: false, authorization: {
    id: 'a'.repeat(64), name: 'Fixture', executablePath: '/fixture/app',
  } }).mockResolvedValueOnce({ appHandle: 'another-app', name: 'Fixture', running: true })
  const result = await f.execute('getApp', { selector: 'Fixture' })
  expect(result.isError).toBe(true)
  expect(result.error?.info).toEqual({ name: 'NativeError', code: 'NATIVE_PROTOCOL' })
  expect(JSON.stringify(result.content)).toContain('another handle')
})

it.each([true, false])('classifies native cancellation by whether the caller cancelled (%s)', async (callerCancelled) => {
  const f = await setup()
  await f.execute()
  const controller = new AbortController()
  native.request.mockImplementationOnce(async () => {
    if (callerCancelled) controller.abort()
    throw new NativeError('NATIVE_CANCELLED', 'Operation cancelled; inspect fresh state before retrying input')
  })
  const result = await f.execute('listApps', {}, controller.signal)
  expect(result.isError).toBe(true)
  expect(result.error?.info).toEqual(callerCancelled
    ? { name: 'AbortError', code: 'ABORTED' }
    : { name: 'NativeError', code: 'NATIVE_CANCELLED' })
})

it('rejects launchApp without a selected application', async () => {
  const f = await setup()
  const result = await f.execute('launchApp', { appHandle: 'unapproved' })
  expect(result.isError).toBe(true)
  expect(result.error?.info).toEqual({ name: 'NativeError', code: 'APP_ACCESS_REQUIRED' })
  expect(native.request).not.toHaveBeenCalled()
})

it('correlates a native request with its logged tool invocation', async () => {
  const f = await setup()
  const apps = [{ name: 'Editor', isRunning: true, pid: 101, identity: '/Applications/Editor.app' }]
  native.request.mockResolvedValueOnce(apps)
  expect((await f.execute()).value).toEqual(apps)
  expect(native.request).toHaveBeenCalledExactlyOnceWith('listApps', {}, expect.any(AbortSignal), brandString<ToolCallId>('lifecycle-1'), undefined)
})

it('reports declared methods outside a turn while merging runtime native fields', async () => {
  const f = await setup()
  const runtime = { permissions: { accessibility: true, screenRecording: false }, sessionLocked: false }
  native.request.mockResolvedValueOnce(runtime)
  const result = await f.execute('getCapabilities')
  expect(result.isError).toBe(false)
  expect(result.value).toEqual({ ...runtime, platform: 'macos', systemInput: true, appLevelAccessibility: true, keyboard: ['app'], browser: false,
    coordinateSpace: 'screenshot-pixels', methods: [
      'activate', 'click', 'drag', 'findApps', 'getActionSchema', 'getApp', 'getCapabilities', 'getState', 'invoke', 'launchApp',
      'listActions', 'listApps', 'listWindows', 'mouseMove', 'paste', 'performAction', 'pressKey', 'screenshot', 'scroll',
      'selectText', 'sendKeyEvent', 'setValue', 'show', 'toggleMouse', 'typeText',
    ] })
  expect(native.request).toHaveBeenCalledExactlyOnceWith('getCapabilities', {}, expect.any(AbortSignal), brandString<ToolCallId>('lifecycle-1'), undefined)
})

it('sends native diagnostics to the Host logger without changing the tool result', async () => {
  const f = await setup()
  const messages: string[] = []
  const debug = vi.spyOn(f.provider.ctx.logger, 'debug').mockImplementation((message: unknown) => { messages.push(String(message)) })
  onTestFinished(() => { debug.mockRestore() })
  const result = await f.execute()
  native.reportDiagnostic?.('fixture screenshot phase')
  expect(messages).toEqual(['fixture screenshot phase'])
  expect(JSON.stringify(result)).not.toContain('fixture screenshot phase')
})

it('rejects helper acquisition when Agent disposal begins during replacement cleanup', async () => {
  const f = await setup()
  await f.execute()
  const previous = native.instances[0]
  if (!previous) throw new Error('No helper was acquired')
  previous.disposed = true
  const acquisition: PromiseWithResolvers<void> = Promise.withResolvers()
  const disposal: PromiseWithResolvers<void> = Promise.withResolvers()
  const release: PromiseWithResolvers<void> = Promise.withResolvers()
  let calls = 0
  native.dispose.mockImplementation(async () => {
    if (++calls === 1) acquisition.resolve()
    else disposal.resolve()
    await release.promise
  })
  onTestFinished(() => { release.resolve() })
  const reacquiring = f.execute()
  await acquisition.promise
  const disposing = f.handle.dispose()
  try {
    await disposal.promise
    release.resolve()
    expect((await reacquiring).isError).toBe(true)
    await disposing
    expect(native.instances).toHaveLength(1)
    expect(native.request).toHaveBeenCalledTimes(1)
  } finally { release.resolve(); await disposing; await reacquiring }
})

it('aborts pending replacement before provider disposal can finish', async () => {
  const f = await setup()
  await f.execute()
  const previous = native.instances[0]
  if (!previous) throw new Error('No helper was acquired')
  previous.disposed = true
  const acquisition: PromiseWithResolvers<void> = Promise.withResolvers()
  const release: PromiseWithResolvers<void> = Promise.withResolvers()
  native.dispose.mockImplementation(async () => { acquisition.resolve(); await release.promise })
  onTestFinished(() => { release.resolve() })
  const reacquiring = f.execute()
  await acquisition.promise
  let disposed = false
  const disposing = f.provider.dispose().then(() => { disposed = true })
  try {
    await Promise.resolve()
    expect(disposed).toBe(false)
    release.resolve()
    expect((await reacquiring).isError).toBe(true)
    await disposing
    expect(native.instances).toHaveLength(1)
    expect(f.ctx.tools.getAll()).toEqual([])
  } finally { release.resolve(); await disposing; await reacquiring }
})

it('replaces a failed helper before dispatching the next operation', async () => {
  const f = await setup()
  await f.execute()
  const previous = native.instances[0]
  if (!previous) throw new Error('No helper was acquired')
  previous.disposed = true
  expect((await f.execute()).isError).toBe(false)
  expect(native.dispose).toHaveBeenCalledTimes(1)
  expect(native.instances).toHaveLength(2)
})

it('keeps Agent disposal pending until its helper cleanup completes', async () => {
  const f = await setup()
  await f.execute()
  const started: PromiseWithResolvers<void> = Promise.withResolvers()
  const release: PromiseWithResolvers<void> = Promise.withResolvers()
  native.dispose.mockImplementation(async () => { started.resolve(); await release.promise })
  onTestFinished(() => { release.resolve() })
  let disposed = false
  const disposing = f.handle.dispose().then(() => { disposed = true })
  try {
    await started.promise
    // Drain this turn's promise continuations while cleanup remains held by the explicit barrier.
    await setImmediate()
    expect(disposed).toBe(false)
    release.resolve()
    await disposing
    expect(disposed).toBe(true)
  } finally { release.resolve(); await disposing }
})

it('retains the computer-use registration until permission helper cleanup settles', async () => {
  const f = await setup()
  native.request.mockResolvedValue({ platform: 'darwin' as const, accessibility: false, screenRecording: false, helper: { pid: 9 }, parent: { pid: 8 } })
  await f.ctx.cuaAccess.systemStatus()
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  native.dispose.mockImplementation(async () => { entered.resolve(undefined); await release.promise })
  onTestFinished(() => { release.resolve(undefined) })
  const registry = f.ctx.computerUse
  const closing = f.provider.dispose()
  try {
    await entered.promise
    expect(registry.providerName).toBe('dsh-cua')
    release.resolve(undefined)
    await closing
    expect(registry.providerName).toBeUndefined()
  } finally { release.resolve(undefined); await closing }
})

it('joins helper cleanup already started by Agent disposal when the provider unloads', async () => {
  const f = await setup()
  await f.execute()
  const started: PromiseWithResolvers<void> = Promise.withResolvers()
  const release: PromiseWithResolvers<void> = Promise.withResolvers()
  native.dispose.mockImplementation(async () => { started.resolve(); await release.promise })
  onTestFinished(() => { release.resolve() })
  const agentClosing = f.handle.dispose()
  await started.promise
  let providerClosed = false
  const providerClosing = f.provider.dispose().then(() => { providerClosed = true })
  try {
    await setImmediate()
    expect(providerClosed).toBe(false)
    release.resolve()
    await Promise.all([agentClosing, providerClosing])
    expect(native.dispose).toHaveBeenCalledTimes(1)
  } finally { release.resolve(); await Promise.all([agentClosing, providerClosing]) }
})

it('reports failed cleanup after waiting for other owners and releasing their Agent effects', async () => {
  const f = await setup()
  await f.execute()
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('native-lifecycle-other') })
  await executeToolFixture(f.ctx, {
    agent: other.agent, signal: new AbortController().signal, callId: brandString<ToolCallId>('other-owner'),
    name: 'cua', arguments: { method: 'listApps', params: {} },
  })
  const failure = new Error('native range observation failed')
  const started: PromiseWithResolvers<void> = Promise.withResolvers()
  const release: PromiseWithResolvers<void> = Promise.withResolvers()
  native.dispose.mockImplementationOnce(async () => { throw failure })
    .mockImplementationOnce(async () => { started.resolve(); await release.promise })
  onTestFinished(() => { release.resolve() })
  const reported: unknown[] = []
  const errors = vi.spyOn(f.provider.ctx.logger, 'error').mockImplementation((error: unknown) => { reported.push(error) })
  onTestFinished(() => { errors.mockRestore() })
  let closed = false
  const closing = f.provider.dispose().then(() => { closed = true })
  try {
    await started.promise
    await setImmediate()
    expect(closed).toBe(false)
    expect(errors).not.toHaveBeenCalled()
    release.resolve()
    await closing
    expect(native.dispose).toHaveBeenCalledTimes(2)
    const aggregate = reported.find(error => error instanceof AggregateError)
    expect(aggregate?.errors).toContain(failure)
    expect(f.ctx.computerUse.providerName).toBeUndefined()
    const errorsBeforeAgentDisposal = errors.mock.calls.length
    await Promise.all([f.handle.dispose(), other.dispose()])
    expect(native.dispose).toHaveBeenCalledTimes(2)
    expect(errors).toHaveBeenCalledTimes(errorsBeforeAgentDisposal)
    expect(f.ctx.tools.getAll()).toEqual([])
  } finally { release.resolve(); await closing }
})

it('names the missing field of a request that matches none of its accepted forms', async () => {
  const f = await setup()
  const result = await f.execute('click', { appHandle: 'app', windowId: '7', x: 20 })
  expect(result.error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
  const text = JSON.stringify(result.content)
  expect(text).toContain('params: matches none of the accepted forms')
  expect(text).toContain('params.y: Invalid input: expected number, received undefined')
  expect(native.request).not.toHaveBeenCalled()
})

it('names an unknown top-level request key', async () => {
  const f = await setup()
  const result = await executeToolFixture(f.ctx, {
    agent: f.handle.agent, signal: new AbortController().signal, callId: brandString<ToolCallId>('extra-key'), name: 'cua',
    arguments: { method: 'listApps', params: {}, extra: 1 },
  })
  expect(result.content).toEqual([{ type: 'text', text: 'Error: invalid arguments: arguments: Unrecognized key: "extra"' }])
})

it('rejects malformed and unowned operations before acquiring a helper', async () => {
  const f = await setup()
  const malformed = await f.execute('screenshot', { pid: 9, windowId: '7' })
  expect(malformed.isError).toBe(true)
  expect(malformed.error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
  const unowned = await executeToolFixture(f.ctx, {
    signal: new AbortController().signal, callId: brandString<ToolCallId>('unowned'), name: 'cua', arguments: { method: 'listApps', params: {} },
  })
  expect(unowned.isError).toBe(true)
  expect(unowned.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
  expect(native.instances).toEqual([])
  expect(native.request).not.toHaveBeenCalled()
})

it.each([false, true])('rejects an ended Agent with prior helper acquisition %s', async (acquired) => {
  const f = await setup()
  if (acquired) await f.execute()
  await f.handle.dispose()
  const requests = native.request.mock.calls.length
  const result = await f.execute()
  expect(result.isError).toBe(true)
  expect(result.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
  expect(JSON.stringify(result.content)).toContain('agent has been disposed')
  expect(native.instances).toHaveLength(acquired ? 1 : 0)
  expect(native.request).toHaveBeenCalledTimes(requests)
})

it('supplies configured resource bounds and clears registrations on unload', async () => {
  const f = await setup()
  await selectApplication(f)
  native.request.mockResolvedValueOnce({ appHandle: 'app-one', windowId: null, snapshotId: 's', tree: 'Window', truncated: false,
    windows: [{ windowId: '7', appName: 'Fixture', title: 'Window', bounds: imageMetadata.bounds, isOnScreen: true, onCurrentSpace: true }] })
  await f.execute('getState', { appHandle: 'app-one' })
  expect(native.request).toHaveBeenLastCalledWith('getState', { appHandle: 'app-one', maxElements: 64, maxDepth: 8 }, expect.any(AbortSignal), brandString<ToolCallId>('lifecycle-2'), undefined)
  await f.execute('drag', { appHandle: 'app-one', windowId: '7', fromX: 1, fromY: 2, toX: 3, toY: 4, relative: true })
  expect(native.request).toHaveBeenLastCalledWith('drag', expect.objectContaining({ durationMs: 200, steps: 10 }), expect.any(AbortSignal), brandString<ToolCallId>('lifecycle-3'), undefined)
  await f.execute('paste', { appHandle: 'app-one', text: 'hello', format: 'text' })
  expect(native.request).toHaveBeenLastCalledWith('paste', expect.objectContaining({ maxClipboardBytes: 8192, pasteReadTimeoutMs: 1000, maxElements: 64, maxDepth: 8 }), expect.any(AbortSignal), brandString<ToolCallId>('lifecycle-4'), undefined)
  await f.execute('findApps', { query: 'Fixture' })
  expect(native.request).toHaveBeenLastCalledWith('findApps', { query: 'Fixture', maxAppMatches: 20 }, expect.any(AbortSignal), brandString<ToolCallId>('lifecycle-5'), undefined)
  for (const query of ['', null]) {
    native.request.mockResolvedValueOnce([])
    expect((await f.execute('findApps', { query })).value).toEqual([])
    expect(native.request).toHaveBeenLastCalledWith('findApps', { query, maxAppMatches: 20 }, expect.any(AbortSignal), expect.any(String), undefined)
  }
  await f.provider.dispose()
  expect(f.ctx.tools.getAll()).toEqual([])
  expect(native.dispose).toHaveBeenCalledTimes(1)
})

it('keeps native element diagnostics out of model-visible state and structured tool values', async () => {
  const f = await setup()
  await selectApplication(f)
  const visible = { appHandle: 'app-one', windowId: null, focusedWindowId: null,
    snapshotId: 'state-one', tree: '- [0] AXButton "Save"', windows: [], truncated: false }
  native.request.mockResolvedValue({ ...visible, elements: [{ elementId: '0', role: 'AXButton', bounds: [10, 20, 30, 40] }] })
  const result = await f.execute('getState', { appHandle: 'app-one' })
  expect(result.isError).toBe(false)
  expect(result.value).toMatchObject(visible)
  expect(result.value).not.toHaveProperty('elements')
  const content = result.content.find(block => block.type === 'text')
  if (content?.type !== 'text') throw new Error('State text was not projected')
  expect(JSON.parse(content.text)).toEqual(visible)
})

it('preserves screenshot attachments and invalidates pixel coordinates when window listings observe a resize', async () => {
  const f = await setup({ provider: 'image-fixture', model: 'vision' })
  await selectApplication(f)
  f.ctx.llm.registerAdapter(['image-fixture'], new ImageAdapter())
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-image-'))
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await f.ctx.plugin(LocalAttachmentStore, { dshHome: root })
  const data = imageData
  const metadata = imageMetadata
  native.request.mockResolvedValue({ ...metadata, mimeType: 'image/png', data })
  const result = await f.execute('screenshot', { appHandle: 'app-one', windowId: '7' })
  expect(result.isError).toBe(false)
  const text = result.content.find(block => block.type === 'text')
  if (text?.type !== 'text') throw new Error('Screenshot coordinates were not returned')
  expect(JSON.parse(text.text)).toEqual({ ...metadata, coordinateSpace: 'screenshot-pixels' })
  const image = result.content.find(block => block.type === 'image')
  if (image?.type !== 'image') throw new Error('Screenshot attachment was not admitted')
  const stored = await f.ctx.attachments.readImage(image.attachment)
  expect(Buffer.from(stored.data).toString('base64')).toBe(data)
  expect(result.value).toMatchObject({ ...metadata, coordinateSpace: 'screenshot-pixels', mimeType: 'image/png', data })
  const window = { windowId: '7', appName: 'Fixture', title: 'Window', bounds: metadata.bounds, isOnScreen: false, onCurrentSpace: true }
  const hiddenPanel = { ...window, cacheOnly: true }
  const minimizedDocument = { ...window, windowId: '8', title: 'Document' }
  native.request.mockResolvedValueOnce([hiddenPanel, minimizedDocument])
  const discovery = await f.execute('listWindows', { appHandle: 'app-one' })
  expect(discovery.value).toEqual([minimizedDocument])
  expect(discovery.content).toEqual([{ type: 'text', text: JSON.stringify([minimizedDocument]) }])
  for (const windowId of [null, '7']) {
    native.request.mockResolvedValueOnce({ appHandle: 'app-one', windowId, snapshotId: 'snapshot', tree: '',
      windows: [hiddenPanel, minimizedDocument], truncated: false })
    const state = await f.execute('getState', { appHandle: 'app-one', ...windowId === null ? {} : { windowId } })
    expect(state.value).toMatchObject({ windows: windowId === null ? [minimizedDocument] : [window, minimizedDocument] })
  }
  native.request.mockResolvedValueOnce([{ ...window, isOnScreen: true }, minimizedDocument])
  await f.execute('listWindows', { appHandle: 'app-one' })
  native.request.mockResolvedValueOnce({ dispatched: true })
  expect((await f.execute('click', { appHandle: 'app-one', windowId: '7', x: 0, y: 0 })).isError).toBe(false)
  const resizedBounds = { ...metadata.bounds, width: 2 }
  native.request.mockResolvedValueOnce([{ ...hiddenPanel, bounds: resizedBounds }])
  expect((await f.execute('listWindows', { appHandle: 'app-one' })).value).toEqual([])
  native.request.mockResolvedValueOnce([{ ...window, bounds: resizedBounds, isOnScreen: true }])
  await f.execute('listWindows', { appHandle: 'app-one' })
  native.request.mockClear()
  const click = await f.execute('click', { appHandle: 'app-one', windowId: '7', x: 0, y: 0 })
  expect(click.isError).toBe(true)
  expect(click.error?.info).toEqual({ name: 'NativeError', code: 'SCREENSHOT_REQUIRED' })
  expect(JSON.stringify(click.content)).toContain('SCREENSHOT_REQUIRED')
  expect(native.request).not.toHaveBeenCalled()
})

it.each([100_000, 300])('maps final request-image pixels to native points under a %s-byte hard limit', async (maxImageBytes) => {
  const f = await setup({ provider: 'image-fixture', model: 'vision' })
  await selectApplication(f)
  class ResizingAdapter extends ImageAdapter {
    override imageRequestTarget(_provider: string, _model: string, _image: ImageAttachmentRef) {
      return { width: 20, height: 10, maxImageBytes, imageTargetBytes: maxImageBytes }
    }
  }
  f.ctx.llm.registerAdapter(['image-fixture'], new ResizingAdapter())
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-coordinate-image-'))
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await f.ctx.plugin(LocalAttachmentStore, { dshHome: root })
  const save = vi.spyOn(f.ctx.attachments, 'saveImages')
  const pixels = Buffer.alloc(40 * 20 * 3)
  let state = 0x2545f491
  for (let index = 0; index < pixels.length; index++) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    pixels[index] = state & 255
  }
  const image = await sharp(pixels, { raw: { width: 40, height: 20, channels: 3 } }).png().toBuffer()
  native.request.mockResolvedValue({ ...imageMetadata, bounds: { x: 10, y: 20, width: 400, height: 200 },
    pixelWidth: 40, pixelHeight: 20, mimeType: 'image/png', data: image.toString('base64') })
  const result = await f.execute('screenshot', { appHandle: 'app-one', windowId: '7' })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ coordinateSpace: 'screenshot-pixels' })
  const value = result.value as { data: string; pixelWidth: number; pixelHeight: number }
  const encoded = Buffer.from(value.data, 'base64')
  expect(encoded.byteLength).toBeLessThanOrEqual(maxImageBytes)
  expect(await sharp(encoded).metadata()).toMatchObject({ width: value.pixelWidth, height: value.pixelHeight })
  if (maxImageBytes === 300) expect(value.pixelWidth).toBeLessThan(20)
  else expect(value).toMatchObject({ pixelWidth: 20, pixelHeight: 10 })
  expect(save).toHaveBeenCalledTimes(1)
  native.request.mockResolvedValue({ dispatched: true })
  expect((await f.execute('click', { appHandle: 'app-one', windowId: '7', x: value.pixelWidth / 2, y: value.pixelHeight / 2 })).isError).toBe(false)
  expect(native.request).toHaveBeenLastCalledWith('click', { appHandle: 'app-one', windowId: '7', x: 200, y: 100 }, expect.any(AbortSignal), expect.any(String), undefined)
  expect((await f.execute('click', { appHandle: 'app-one', windowId: '7', x: 999, y: 999, relative: true })).isError).toBe(false)
  expect(native.request).toHaveBeenLastCalledWith('click', { appHandle: 'app-one', windowId: '7', x: 399, y: 199 }, expect.any(AbortSignal), expect.any(String), undefined)
})

it.each([{ appHandle: 'foreign', windowId: '7' }, { appHandle: 'app-one', windowId: null }])(
  'rejects a helper observation for the wrong target before releasing its contents: %j', async (identity) => {
    const f = await setup()
    await selectApplication(f)
    native.request.mockResolvedValueOnce({ ...identity, snapshotId: 'other', tree: 'foreign content', truncated: false, windows: [] })
    const result = await f.execute('getState', { appHandle: 'app-one', windowId: '7' })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('NATIVE_PROTOCOL')
    expect(JSON.stringify(result.content)).not.toContain('foreign content')
  },
)

it('rejects a screenshot from another window before attachment admission', async () => {
  const f = await setup({ provider: 'image-fixture', model: 'vision' })
  await selectApplication(f)
  f.ctx.llm.registerAdapter(['image-fixture'], new ImageAdapter())
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-wrong-window-'))
  onTestFinished(async () => { try { await f.ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) } })
  await f.ctx.plugin(LocalAttachmentStore, { dshHome: root })
  const save = vi.spyOn(f.ctx.attachments, 'saveImages')
  native.request.mockResolvedValueOnce({ ...imageMetadata, windowId: '8', mimeType: 'image/png', data: imageData })
  const result = await f.execute('screenshot', { appHandle: 'app-one', windowId: '7' })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('NATIVE_PROTOCOL')
  expect(save).not.toHaveBeenCalled()
})

it.each([{ pixelWidth: 2 }, { pixelHeight: 2 }])('rejects native screenshot dimensions that disagree with decoded bytes: %j', async (invalid) => {
  const f = await setup({ provider: 'image-fixture', model: 'vision' })
  await selectApplication(f)
  f.ctx.llm.registerAdapter(['image-fixture'], new ImageAdapter())
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-image-metadata-'))
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await f.ctx.plugin(LocalAttachmentStore, { dshHome: root })
  native.request.mockResolvedValue({ ...imageMetadata, ...invalid, mimeType: 'image/png', data: imageData })
  const result = await f.execute('screenshot', { appHandle: 'app-one', windowId: '7' })
  expect(result.isError).toBe(true)
  expect(result.error?.info).toEqual({ name: 'NativeError', code: 'NATIVE_PROTOCOL' })
  expect(JSON.stringify(result.content)).toContain('dimensions disagree')
  expect(result.content.some(block => block.type === 'image')).toBe(false)
})

it('refuses screenshot capture when no attachment store is mounted', async () => {
  const f = await setup({ provider: 'image-fixture', model: 'vision' })
  await selectApplication(f)
  native.request.mockClear()
  const result = await f.execute('screenshot', { appHandle: 'app-one', windowId: '7' })
  expect(result.isError).toBe(true)
  expect(result.error?.info).toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
  expect(JSON.stringify(result.content)).toContain('require an attachment store')
  expect(native.request).not.toHaveBeenCalled()
})

it('captures screenshots through a configured target without resolving a model route', async () => {
  const f = await setup(undefined, undefined, { screenshotTarget: { longEdge: 10, maxBytes: 100_000 } })
  await selectApplication(f)
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-fixed-target-'))
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await f.ctx.plugin(LocalAttachmentStore, { dshHome: root })
  const resolve = vi.spyOn(f.ctx.llm, 'resolveModelInfo')
  const image = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#4488cc' } }).png().toBuffer()
  native.request.mockResolvedValue({ ...imageMetadata, bounds: { x: 10, y: 20, width: 400, height: 200 },
    pixelWidth: 40, pixelHeight: 20, mimeType: 'image/png', data: image.toString('base64') })
  const result = await f.execute('screenshot', { appHandle: 'app-one', windowId: '7' })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(resolve).not.toHaveBeenCalled()
  // The long edge of 40x20 scales to 10, so the short edge rounds to 5 and coordinates map back to native points.
  expect(result.value).toMatchObject({ pixelWidth: 10, pixelHeight: 5, coordinateSpace: 'screenshot-pixels' })
  expect(result.content.filter(block => block.type === 'image')).toHaveLength(1)
  native.request.mockResolvedValue({ dispatched: true })
  expect((await f.execute('click', { appHandle: 'app-one', windowId: '7', x: 5, y: 2.5 })).isError).toBe(false)
  expect(native.request).toHaveBeenLastCalledWith('click', { appHandle: 'app-one', windowId: '7', x: 200, y: 100 }, expect.any(AbortSignal), expect.any(String), undefined)
})

it('validates the configured screenshot target as a complete integer pair', () => {
  expect(NativeProvider.Config({})).not.toHaveProperty('screenshotTarget')
  expect(NativeProvider.Config({ screenshotTarget: { longEdge: 2048, maxBytes: 2_097_152 } }).screenshotTarget)
    .toEqual({ longEdge: 2048, maxBytes: 2_097_152 })
  const invalid = [
    { longEdge: 2048 }, { maxBytes: 4096 }, { longEdge: 0, maxBytes: 4096 },
    { longEdge: 1.5, maxBytes: 4096 }, { longEdge: 1024, maxBytes: 512 },
  ]
  for (const screenshotTarget of invalid) {
    expect(() => NativeProvider.Config({ screenshotTarget } as never)).toThrow()
  }
})

it.each(['unresolved', 'unknown', 'text-only', 'provider-error'] as const)(
  'refuses screenshot capture and storage for a %s model route', async (route) => {
    const f = await setup(route === 'unresolved' ? undefined : { provider: 'image-fixture', model: 'vision' })
    await selectApplication(f)
    const root = await mkdtemp(join(tmpdir(), 'dsh-cua-image-route-'))
    onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
    await f.ctx.plugin(LocalAttachmentStore, { dshHome: root })
    const saved = vi.spyOn(f.ctx.attachments, 'saveImages')
    const resolve = vi.spyOn(f.ctx.llm, 'resolveModelInfo')
    if (route === 'provider-error') resolve.mockRejectedValue(new LlmError('model lookup failed', 'UNKNOWN_MODEL'))
    else resolve.mockResolvedValue({ provider: 'image-fixture', id: 'vision', name: 'Vision',
      ...route === 'text-only' ? { inputModalities: ['text'] } : {},
    })
    native.request.mockClear()
    const result = await f.execute('screenshot', { appHandle: 'app-one', windowId: '7' })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain(route === 'unresolved' ? 'model route could not be resolved'
      : route === 'provider-error' ? 'model lookup failed' : 'MODEL_DOES_NOT_SUPPORT_IMAGES: CUA screenshots require model')
    expect(result.error?.info).toEqual(route === 'unresolved'
      ? { name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' }
      : route === 'provider-error' ? { name: 'LlmError', code: 'UNKNOWN_MODEL' } : { name: 'NativeError', code: 'MODEL_DOES_NOT_SUPPORT_IMAGES' })
    expect(native.request).not.toHaveBeenCalled()
    expect(saved).not.toHaveBeenCalled()
  },
)

it.each([
  { failure: 'opaque failure', summary: 'Image processing failed' },
  { failure: new Error('image target unavailable'), summary: 'image target unavailable' },
])('reports an unclassified model image preparation failure: $summary', async ({ failure, summary }) => {
  const f = await setup({ provider: 'image-fixture', model: 'vision' })
  await selectApplication(f)
  f.ctx.llm.registerAdapter(['image-fixture'], new ImageAdapter())
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-image-preparation-'))
  onTestFinished(async () => { try { await f.ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) } })
  await f.ctx.plugin(LocalAttachmentStore, { dshHome: root })
  vi.spyOn(f.ctx.attachments, 'readImageRequest').mockRejectedValue(failure)
  native.request.mockResolvedValue({ ...imageMetadata, mimeType: 'image/png', data: imageData })
  const result = await f.execute('screenshot', { appHandle: 'app-one', windowId: '7' })
  const content = JSON.stringify(result.content)
  expect(result.isError).toBe(true)
  expect(content).toContain('SCREENSHOT_IMAGE_FAILED: Screenshot model image preparation failed for window 7')
  expect(content).toContain(summary)
  expect(content).not.toContain(imageData)
})

it('returns an image-admission failure without emitting a successful screenshot', async () => {
  const f = await setup({ provider: 'image-fixture', model: 'vision' })
  await selectApplication(f)
  f.ctx.llm.registerAdapter(['image-fixture'], new ImageAdapter())
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-image-invalid-'))
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await f.ctx.plugin(LocalAttachmentStore, { dshHome: root })
  native.request.mockResolvedValue({ ...imageMetadata, mimeType: 'image/png', data: 'AQ==' })
  const result = await f.execute('screenshot', { appHandle: 'app-one', windowId: '7' })
  expect(result.isError).toBe(true)
  expect(result.content.some(block => block.type === 'image')).toBe(false)
  expect(JSON.stringify(result.content)).toContain('INVALID_IMAGE: Screenshot image admission failed for window 7')
})

it.each([
  { owner: 'provider', stage: 'admission' },
  { owner: 'provider', stage: 'storage' },
  { owner: 'agent', stage: 'admission' },
  { owner: 'agent', stage: 'storage' },
])('waits for screenshot $stage and cancels its result during $owner disposal', async ({ owner, stage }) => {
  const f = await setup({ provider: 'image-fixture', model: 'vision' })
  await selectApplication(f)
  f.ctx.llm.registerAdapter(['image-fixture'], new ImageAdapter())
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-image-disposal-'))
  onTestFinished(async () => { try { await f.ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) } })
  await f.ctx.plugin(LocalAttachmentStore, { dshHome: root })
  native.request.mockResolvedValue({ ...imageMetadata, mimeType: 'image/png', data: imageData })
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const release: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { release.resolve() })
  let admissionSignal: AbortSignal | undefined
  const resolveModel = f.ctx.llm.resolveModelInfo.bind(f.ctx.llm)
  const admission = vi.spyOn(f.ctx.llm, 'resolveModelInfo').mockImplementation(async (provider, model, signal) => {
    admissionSignal = signal
    if (stage === 'admission') { entered.resolve(); await release.promise }
    return resolveModel(provider, model, signal)
  })
  const saveImages = f.ctx.attachments.saveImages.bind(f.ctx.attachments)
  const storage = vi.spyOn(f.ctx.attachments, 'saveImages').mockImplementation(async (images) => {
    if (stage === 'storage') { entered.resolve(); await release.promise }
    return saveImages(images)
  })
  const pending = f.execute('screenshot', { appHandle: 'app-one', windowId: '7' })
  let closing: Promise<void> | undefined
  try {
    const reached = await Promise.race([entered.promise.then(() => true), pending.then(() => false)])
    expect(reached).toBe(true)
    let closed = false
    closing = (owner === 'provider' ? f.provider.dispose() : f.handle.dispose()).then(() => { closed = true })
    await setImmediate()
    expect(admissionSignal?.aborted).toBe(true)
    expect(closed).toBe(false)
    release.resolve()
    expect((await pending).isError).toBe(true)
    await closing
    expect(closed).toBe(true)
    expect(storage).toHaveBeenCalledTimes(stage === 'storage' ? 1 : 0)
  } finally {
    release.resolve()
    await Promise.allSettled([pending, closing])
    admission.mockRestore()
    storage.mockRestore()
  }
})

it('prepares the selected native component before registering CUA and creates no helper until a tool call', async () => {
  const f = await setup()
  await f.provider.dispose()
  native.prepare.mockReset().mockResolvedValue(resolve('prepared-helper'))
  await NativeProvider.apply(f.ctx, { ...automaticConfig, allowedApps: [] })
  expect(native.prepare).toHaveBeenCalledTimes(1)
  expect(native.prepare.mock.calls[0]![0].sourceSigning).toBe('ad-hoc')
  expect(native.instances).toHaveLength(0)
  // The companion launcher opens a connection only when a Host starts a companion.
  expect(f.ctx.get('cuaCompanionLauncher')).toBeDefined()
  await f.execute()
  expect(native.instances).toHaveLength(1)
  const signal = native.prepare.mock.calls[0]![0].signal
  await f.ctx.fiber.dispose()
  expect(signal.aborted).toBe(true)
  expect(f.ctx.get('cuaCompanionLauncher')).toBeUndefined()
})

it('adds an installation-owned bridge URL when persistent PTC is available', async () => {
  const f = await setup()
  const text = async () => (await f.ctx.systemPrompt.assemble()).sections.find(section => section.name === 'computer-use:dsh-cua')?.text
  expect(await text()).toContain('Accessibility tree defaults: maxElements=64, maxDepth=8.')
  expect(await text()).not.toContain('Persistent PTC initialization:')
  await f.ctx.plugin(FileSystem)
  await f.ctx.plugin(Sandbox)
  await f.ctx.plugin(SandboxPolicy)
  await f.ctx.plugin(NodeRuntime, { executionMode: 'persistent-in-memory' })
  expect(await text()).toContain(new URL('../../cua/lib/bridge.js', import.meta.url).href)
})

it('keeps Cordis loading until preparation succeeds and reports preparation failure through the fiber', async () => {
  const f = await setup()
  await f.provider.dispose()
  const ready: PromiseWithResolvers<string> = Promise.withResolvers()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { ready.resolve(resolve('prepared-helper')) })
  native.prepare.mockReset().mockImplementation(() => { entered.resolve(); return ready.promise })
  await f.ctx.plugin(Loader)
  f.ctx.loader.builtins.cua = NativeProvider
  const entry = f.ctx.loader.resolve(await f.ctx.loader.create({ name: 'cordis:cua', config: automaticConfig }))
  const provider = entry.fiber!
  await entered.promise
  expect(provider.state).toBe(FiberState.LOADING)
  expect(f.ctx.tools.getAll().some(tool => tool.name === 'cua')).toBe(false)
  const failed = expect(provider.await()).rejects.toThrow('compiler unavailable')
  ready.reject(new Error('compiler unavailable'))
  await failed
  expect(provider.state).toBe(FiberState.FAILED)
  expect(f.ctx.tools.getAll().some(tool => tool.name === 'cua')).toBe(false)
  expect(native.instances).toHaveLength(0)
})

it('waits for canceled preparation and never publishes its late success', async () => {
  const f = await setup()
  await f.provider.dispose()
  const ready = Promise.withResolvers<string>()
  onTestFinished(() => { ready.resolve(resolve('late-helper')) })
  native.prepare.mockReset().mockReturnValue(ready.promise)
  const starting = Promise.resolve(NativeProvider.apply(f.ctx, { ...automaticConfig, allowedApps: [] }))
  const failed = expect(starting).rejects.toThrow()
  const signal = native.prepare.mock.calls[0]![0].signal
  const aborted = new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => { resolve() }, { once: true })
  })
  let closed = false
  const closing = f.ctx.fiber.dispose().then(() => { closed = true })
  try {
    await aborted
    expect(closed).toBe(false)
  } finally {
    ready.resolve(resolve('late-helper'))
    await Promise.all([closing, failed])
  }
  expect(native.instances).toHaveLength(0)
})

it('rejects an unsupported native host before starting preparation', async () => {
  const f = await setup()
  await f.provider.dispose()
  native.architecture.mockImplementationOnce(() => { throw new Error('unsupported host') })
  native.prepare.mockReset()
  await expect(NativeProvider.apply(f.ctx, { ...automaticConfig, allowedApps: [] })).rejects.toThrow('unsupported host')
  expect(native.prepare).not.toHaveBeenCalled()
})


async function permissionProfile(allowedApps: Array<{ id: string; name: string; executablePath?: string }> = [],
  homeProviderConfig?: Record<string, unknown> | string, profileBlocked?: boolean) {
  const f = await setup()
  await f.provider.dispose()
  const home = await mkdtemp(join(tmpdir(), 'cua-grant-profile-')), dir = join(home, 'profile')
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(home, { recursive: true, force: true }) })
  initProfile(dir, ['permission-fixture-bundle'])
  const bundle = join(dir, 'node_modules', 'permission-fixture-bundle')
  await mkdir(bundle, { recursive: true })
  await writeFile(join(home, 'package.json'), '{"name":"test-installation"}\n')
  await writeFile(join(bundle, 'package.json'), JSON.stringify({ name: 'permission-fixture-bundle', version: '1.0.0',
    dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
  const { blockSystemInput: _optIn, ...profileConfig } = config
  await writeFile(join(bundle, 'cordis.patch.yml'), JSON.stringify([{ insert: [
    { id: 'ui-cua', name: 'cordis:ui-cua' },
    { id: 'cua', name: 'cordis:cua', inject: ['cuaInputPreference'], config: { ...profileConfig, allowedApps } },
  ] }]))
  if (homeProviderConfig) await writeFile(join(home, 'cordis.patch.yml'), typeof homeProviderConfig === 'string'
    ? `- id: cua\n  config: !!js ${JSON.stringify(homeProviderConfig)}\n`
    : JSON.stringify([{ id: 'cua', config: homeProviderConfig }]))
  if (profileBlocked !== undefined) await writeFile(join(dir, 'cordis.patch.yml'), JSON.stringify([
    { id: 'ui-cua', config: { blockSystemInput: profileBlocked } },
  ]))
  await writeFile(join(dir, 'cordis.yml'), '[]\n')
  const profile: ProfileContext = { name: 'test', startedBundles: ['permission-fixture-bundle'], dir,
    patchPath: join(dir, 'cordis.patch.yml'), installAnchor: join(home, 'package.json'), cwd: home, home,
    overlayPaths: [], telemetryDisabledEnv: undefined }
  f.ctx.baseUrl = pathToFileURL(home).href + '/'
  f.ctx.provide('profileContext', profile)
  f.ctx.provide('appReady', { onReady: (listener: () => void) => { listener(); return () => {} } })
  await f.ctx.plugin(Loader)
  f.ctx.loader.builtins.cua = NativeProvider
  f.ctx.loader.builtins['ui-cua'] = Cua
  await f.ctx.plugin(ConfigEditor)
  await f.ctx.plugin(Storage)
  await f.ctx.plugin(StorageJson, { root: join(home, 'storages') })
  await f.ctx.plugin(StorageDomain, { backend: 'json' })
  await mountRootInclude(f.ctx, join(dir, 'cordis.yml'), readProfilePatches('test', profile))
  await f.ctx.loader.await()
  native.request.mockImplementation(async (method: string) => method === 'applicationIcons' ? {}
    : { platform: 'darwin' as const, accessibility: true, screenRecording: true, helper: { pid: 2 }, parent: { pid: 1 } })
  expect((await f.ctx.cuaAccess.applications()).persistentAvailable).toBe(true)
  await f.ctx.plugin(Settings)
  await f.ctx.plugin(Timer)
  await f.ctx.plugin(Hmr, { root: [], ignored: [], debounce: 0 })
  await f.ctx.hmr.runExclusive(async () => {})
  return { ...f, profile }
}

it('changes the active profile input policy for an existing agent before any approval or native input', async () => {
  const f = await permissionProfile()
  expect(f.ctx.cuaAccess.systemInputConfiguration()).toEqual({ blocked: true, writable: true })
  const interfaceText = async () => {
    const view = await f.ctx.systemPrompt.assemble({ scope: f.handle.agent })
    return JSON.stringify([view.sections, f.ctx.tools.get('cua', f.handle.agent)!.parameters])
  }
  expect(await interfaceText()).not.toContain('useSystemInput')
  expect((await f.execute('getCapabilities')).value).toMatchObject({ systemInput: false })
  await selectApplication(f)
  const ask = vi.spyOn(f.ctx.userQuestions, 'ask')
  native.request.mockClear()
  for (const useSystemInput of [true, false]) {
    const result = await f.execute('pressKey', { appHandle: 'app-one', key: 'Tab', modifiers: [], useSystemInput })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('useSystemInput')
  }
  expect(ask).not.toHaveBeenCalled()
  expect(native.request).not.toHaveBeenCalled()
  expect((await f.execute('pressKey', { appHandle: 'app-one', key: 'Tab', modifiers: [] })).isError).toBe(false)
  await f.ctx.cuaAccess.setSystemInputBlocked(false)
  expect(await interfaceText()).toContain('useSystemInput')
  expect((await f.execute('getCapabilities')).value).toMatchObject({ systemInput: true })
  expect(await readFile(f.profile.patchPath, 'utf8')).toContain('blockSystemInput: false')
  await f.ctx.cuaAccess.setSystemInputBlocked(true)
  expect(await interfaceText()).not.toContain('useSystemInput')
})

it('serves permission queries while a switch change drains the previous tool connection', async () => {
  const f = await permissionProfile()
  expect((await f.execute('getCapabilities')).value).toMatchObject({ systemInput: false })
  const closing = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  onTestFinished(() => { release.resolve(undefined) })
  native.dispose.mockImplementationOnce(() => { closing.resolve(undefined); return release.promise })
  const saved = f.ctx.settings.update('ui-cua', { blockSystemInput: false })
  try {
    await closing.promise
    expect(f.ctx.cuaAccess.systemInputConfiguration()).toEqual({ blocked: false, writable: true })
    expect(await f.ctx.cuaAccess.systemStatus()).toMatchObject({ platform: 'darwin', accessibility: true })
    expect(await f.ctx.cuaAccess.applications()).toMatchObject({ allowedApps: [] })
    expect(await f.ctx.cuaAccess.applicationIcons()).toEqual({})
  } finally {
    release.resolve(undefined)
    await saved
  }
  await vi.waitFor(() => { expect(JSON.stringify(f.ctx.tools.get('cua', f.handle.agent)?.parameters)).toContain('useSystemInput') })
  expect((await f.execute('getCapabilities')).value).toMatchObject({ systemInput: true })
})

it('saves the switch in the profile while a home patch configures native signing', async () => {
  const f = await permissionProfile([], { agentPreset: false, sourceSigning: 'ad-hoc', helperPath: config.helperPath })
  const homePatch = join(f.profile.home, 'cordis.patch.yml')
  const initialHome = await readFile(homePatch, 'utf8')
  for (const blocked of [false, true]) {
    expect(f.ctx.cuaAccess.systemInputConfiguration()).toEqual({ blocked: !blocked, writable: true })
    await f.ctx.settings.update('ui-cua', { blockSystemInput: blocked })
    expect((await f.execute('getCapabilities')).value).toMatchObject({ systemInput: !blocked })
    const saved = await readFile(f.profile.patchPath, 'utf8')
    expect(saved).toContain('id: ui-cua')
    expect(saved).not.toContain('sourceSigning')
    expect(await readFile(homePatch, 'utf8')).toBe(initialHome)
  }
})

it.each([
  { blocked: true, expression: true }, { blocked: false, expression: true }, { blocked: true, expression: false },
])('keeps the home policy ahead of the opposite profile preference ($blocked, expression=$expression)', async ({ blocked, expression }) => {
  const provider = { agentPreset: false, blockSystemInput: blocked, helperPath: config.helperPath }
  const f = await permissionProfile([], expression ? `(${JSON.stringify(provider)})` : provider, !blocked)
  expect(f.ctx.cuaAccess.systemInputConfiguration()).toEqual({ blocked, writable: false })
  const before = await readFile(f.profile.patchPath, 'utf8')
  await expect(f.ctx.cuaAccess.setSystemInputBlocked(!blocked)).rejects.toThrow('no editable provider entry')
  expect(await readFile(f.profile.patchPath, 'utf8')).toBe(before)
  expect((await f.execute('getCapabilities')).value).toMatchObject({ systemInput: !blocked })
})

it('stores revocation without entering the HMR configuration queue', async () => {
  const grant = { id: 'a'.repeat(64), name: 'Fixture', executablePath: '/fixture/app' }
  const f = await permissionProfile([grant])
  const before = await readFile(f.profile.patchPath, 'utf8')
  const acquired = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  onTestFinished(() => { release.resolve(undefined) })
  const blocked = f.ctx.hmr.runExclusive(async () => { acquired.resolve(undefined); await release.promise })
  await acquired.promise
  await f.ctx.cuaAccess.revoke(grant.id as import('@deepseek-ai/dsh-cua/types').CuaApplicationId)
  expect((await f.ctx.cuaAccess.applications()).allowedApps).toEqual([])
  expect(await readFile(f.profile.patchPath, 'utf8')).toBe(before)
  release.resolve(undefined)
  await blocked
})

it.each([true, false])('stores application consent separately from configuration (path present: %s)', async (hasPath) => {
  const f = await permissionProfile(), { profile } = f
  expect(f.ctx.settings.describe().find(row => row.ns === 'cua')).toBeUndefined()
  await f.ctx.plugin(UserQuestions)
  f.ctx.on('user-questions/request', async () => ({ answers: [{ id: 'cua-app-access', selected: ['Always allow'] }] }))
  const authorization = { id: 'a'.repeat(64), name: 'Fixture', ...(hasPath ? { executablePath: '/fixture/app' } : {}) }
  native.request.mockResolvedValue({ appHandle: 'signed-app', running: true, name: 'Fixture', authorization })
  expect((await f.execute('getApp', { selector: 'Fixture' })).isError).toBe(false)
  expect(await readFile(profile.patchPath, 'utf8')).not.toContain(authorization.id)
  const files = await readdir(join(profile.home, 'storages'))
  const stored = files.find(file => file.startsWith('cua_permissions_'))!
  expect(await readFile(join(profile.home, 'storages', stored), 'utf8')).toContain(authorization.id)
  native.request.mockImplementation(async (method: string) => method === 'applicationIcons' ? {}
    : { platform: 'darwin' as const, accessibility: true, screenRecording: true, helper: { pid: 2 }, parent: { pid: 1 } })
  const permission = await f.ctx.cuaAccess.applications()
  expect(permission.allowedApps).toHaveLength(1)
  await f.ctx.cuaAccess.revoke(permission.allowedApps[0]!.id)
  expect((await f.ctx.cuaAccess.applications()).allowedApps).toEqual([])
  await f.ctx.cuaAccess.retryApproval(permission.allowedApps[0]!.id)

})

it.each(['Allow for this session', 'Always allow'])('applies the legacy helper session limit to %s even with a saved grant', async (choice) => {
  const grant = { id: 'a'.repeat(64), name: 'Fixture' }
  const f = await permissionProfile([grant])
  await f.ctx.plugin(UserQuestions)
  const offered = vi.fn()
  f.ctx.on('user-questions/request', async ({ questions }) => {
    offered(questions[0]!.options)
    return { answers: [{ id: 'cua-app-access', selected: [choice] }] }
  })
  native.request.mockResolvedValue({ appHandle: 'old-app', name: 'Fixture', running: true,
    authorization: { ...grant, persistable: false } })
  const result = await f.execute('getApp', { selector: 'Fixture' })
  expect(offered).toHaveBeenCalledWith([{ label: 'Allow for this session' }, { label: 'Deny' }])
  if (choice === 'Always allow') expect(result.error?.info).toMatchObject({ code: 'APP_ACCESS_DENIED' })
  else expect(result.isError).toBe(false)
  expect((await f.ctx.cuaAccess.applications()).allowedApps).toEqual([grant])
})

it('rejects an application handle before any helper or consent has been acquired', async () => {
  const f = await setup()
  const result = await f.execute('getState', { appHandle: 'unselected-app' })
  expect(result.isError).toBe(true)
  expect(result.error?.info).toEqual({ name: 'NativeError', code: 'APP_ACCESS_REQUIRED' })
  expect(JSON.stringify(result.content)).toContain('APP_ACCESS_REQUIRED')
  expect(native.instances).toHaveLength(0)
  expect(native.request).not.toHaveBeenCalled()
})

it.each([
  { path: '/fixture/app', fields: {} },
  { path: undefined, fields: {} },
  { path: '/fixture/app', fields: { persistable: true } },
])('uses configured grants without requesting a human answer for %j', async ({ path, fields }) => {
  const f = await setup()
  await f.provider.dispose()
  const grant = { id: 'a'.repeat(64), name: 'Fixture', ...(path ? { executablePath: path } : {}) }
  await f.ctx.plugin(NativeProvider, { ...config, allowedApps: [grant] })
  const authorization = { ...grant, ...fields }
  native.request.mockResolvedValueOnce({ appHandle: 'saved-app', name: 'Fixture', running: true, authorization })
  expect((await f.execute('getApp', { selector: 'Fixture' })).isError).toBe(false)
  native.request.mockResolvedValue({ dispatched: true })
  expect((await f.execute('activate', { appHandle: 'saved-app' })).isError).toBe(false)
  expect(native.instances).toHaveLength(1)
  expect(native.request).toHaveBeenCalledTimes(2)
})

it('retires failed cleanup without replaying an operation or retaining old handles', async () => {
  const f = await setup()
  await selectApplication(f)
  const previous = native.instances[0]!
  previous.disposed = true
  const bothWaiting: PromiseWithResolvers<void> = Promise.withResolvers()
  const cleanup: PromiseWithResolvers<void> = Promise.withResolvers()
  let waiters = 0
  native.dispose.mockImplementation(() => {
    if (++waiters === 2) bothWaiting.resolve()
    return cleanup.promise
  })
  const requests = Promise.all([f.execute('listApps'), f.execute('listApps')])
  try { await bothWaiting.promise } finally { cleanup.reject(new Error('cleanup acknowledgement missing')) }
  for (const failed of await requests) {
    expect(failed.isError).toBe(true)
    expect(JSON.stringify(failed.content)).toContain('cleanup acknowledgement missing')
  }
  native.dispose.mockReset()
  expect(native.instances).toHaveLength(1)
  expect((await f.execute('getState', { appHandle: 'app-one' })).isError).toBe(true)
  expect(native.instances).toHaveLength(1)
  native.request.mockResolvedValueOnce([])
  expect((await f.execute()).isError).toBe(false)
  expect(native.instances).toHaveLength(2)
})

it('retires a connection whose cleanup rejected during the failing request so the first getCapabilities recovers', async () => {
  const f = await setup()
  await selectApplication(f)
  const cleanupError = new Error('Native connection did not finish cleanup within 3000ms')
  native.dispose.mockRejectedValue(cleanupError)
  native.request.mockImplementationOnce(async () => {
    try { await native.instances[0]!.dispose() } catch (error) {
      throw new AggregateError([new NativeError('NATIVE_CLEANUP', 'Cancellation unacknowledged'), error],
        `Native operation and cleanup failed.\nOperation: NATIVE_CLEANUP\nCleanup: ${String(error)}`)
    }
    throw new Error('expected cleanup to reject')
  })
  const failed = await f.execute('listWindows', { appHandle: 'app-one' })
  expect(failed.isError).toBe(true)
  expect(JSON.stringify(failed.content)).toContain('NATIVE_CLEANUP')
  expect(JSON.stringify(failed.content)).toContain('did not finish cleanup within 3000ms')
  expect(native.instances).toHaveLength(1)
  native.request.mockResolvedValueOnce({})
  expect((await f.execute('getCapabilities')).isError).toBe(false)
  expect(native.instances).toHaveLength(2)
  expect((await f.execute('listWindows', { appHandle: 'app-one' })).error?.info?.code).toBe('APP_ACCESS_REQUIRED')
  expect(native.dispose).toHaveBeenCalledTimes(1)
})

it('rejects a selected handle when the native connection failed while idle', async () => {
  const f = await setup()
  await selectApplication(f)
  native.instances[0]!.disposed = true
  const stale = await f.execute('listWindows', { appHandle: 'app-one' })
  expect(stale.error?.info?.code).toBe('NATIVE_CLOSED')
  expect(native.request.mock.calls.map(([method]) => method)).toEqual(['getApp'])
  native.request.mockResolvedValueOnce({})
  expect((await f.execute('getCapabilities')).isError).toBe(false)
  expect(native.instances).toHaveLength(2)
})

it('keeps the replacement connection and its handles when an old request finishes late', async () => {
  const f = await setup()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const reply = Promise.withResolvers<never>()
  native.request.mockImplementationOnce(() => { entered.resolve(); return reply.promise })
  const old = f.execute('listApps')
  try {
    await entered.promise
    native.instances[0]!.disposed = true
    native.request.mockResolvedValueOnce({})
    expect((await f.execute('getCapabilities')).isError).toBe(false)
    await selectApplication(f)
  } finally {
    reply.reject(new Error('Old request failed'))
    await old
  }
  expect(JSON.stringify((await old).content)).toContain('Old request failed')
  native.request.mockResolvedValueOnce({ dispatched: true })
  expect((await f.execute('activate', { appHandle: 'app-one' })).value).toEqual({ dispatched: true })
  expect(native.instances).toHaveLength(2)
})

it('routes permission actions through the macOS provider with the Client language and configured interval', async () => {
  const f = await setup()
  native.request.mockResolvedValueOnce({ platform: 'darwin', accessibility: false, screenRecording: false, helper: { pid: 9 }, parent: { pid: 8 } })
  await f.ctx.cuaAccess.requestPermission('accessibility', 'zh')
  expect(native.request).toHaveBeenLastCalledWith('requestPermission', {
    permission: 'accessibility', pollIntervalMs: 1000,
    instruction: '将 {application} 拖入系统设置中的列表以允许辅助功能', backLabel: '返回', finderLabel: '在 Finder 中显示',
    unavailableMessage: '找不到此应用。请重新启用“自动电脑操作”插件后重试',
    settingsMessage: '请手动打开系统设置 > 隐私与安全性 > 辅助功能',
  }, expect.any(AbortSignal))
  native.request.mockResolvedValueOnce({ opened: true })
  await f.ctx.cuaAccess.openSettings('screenRecording', 'en')
  expect(native.request).toHaveBeenLastCalledWith('openPermissionSettings', {
    permission: 'screenRecording', settingsMessage: 'Open System Settings > Privacy & Security > Screen Recording manually.',
  }, expect.any(AbortSignal))
})

const hoverTarget = { appHandle: 'app-one', snapshotId: 'snapshot', elementId: '0' }
const physicalHover = { ...hoverTarget, useSystemInput: true }

async function hoverFixture(requireApproval = true) {
  const f = await setup()
  if (!requireApproval) {
    await f.provider.dispose()
    await f.ctx.plugin(NativeProvider, { ...config, requireSystemInputApproval: false })
  }
  await thinkingTurn(f)
  const questions = await f.ctx.plugin(UserQuestions)
  const questionId = 'cua-system-input'
  const approved = { answers: [{ id: questionId, selected: ['Allow for this session'] }] }
  const ask = vi.fn(async () => approved)
  f.ctx.on('user-questions/request', async ({ questions }) => questions[0]!.id === questionId ? ask()
    : { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })
  let index = 0
  const call = (agent: typeof f.handle.agent, method: string, params: Record<string, unknown>) => executeToolFixture(f.ctx, {
    agent, signal: new AbortController().signal, callId: brandString<ToolCallId>(`hover-${++index}`), name: 'cua', arguments: { method, params },
  })
  const select = async (agent = f.handle.agent) => {
    native.request.mockResolvedValueOnce({ appHandle: 'app-one', name: 'Fixture', running: true,
      authorization: { id: 'a'.repeat(64), name: 'Fixture' } })
    expect((await call(agent, 'getApp', { selector: 'Fixture' })).isError).toBe(false)
  }
  await select()
  native.request.mockClear()
  return { ...f, ask, approved, call, select, questions }
}

it('disables both approval deadlines when approvalTimeoutMs is false', async () => {
  const f = await setup(undefined, undefined, { approvalTimeoutMs: false })
  await thinkingTurn(f)
  await f.ctx.plugin(UserQuestions)
  const asked: string[] = []
  f.ctx.on('user-questions/request', async ({ questions, timeout }) => {
    expect(timeout).toBeUndefined()
    const id = questions[0]!.id
    asked.push(id)
    return { answers: [{ id, selected: ['Allow for this session'] }] }
  })
  native.request.mockResolvedValueOnce({ appHandle: 'app-one', name: 'Fixture', running: true,
    authorization: { id: 'a'.repeat(64), name: 'Fixture' } })
  expect((await f.execute('getApp', { selector: 'Fixture' })).isError).toBe(false)
  expect((await f.execute('mouseMove', physicalHover)).isError).toBe(false)
  expect(asked).toEqual(['cua-app-access', 'cua-system-input'])
})

it('requires an explicit system-pointer request on every move and asks only once per session', async () => {
  const f = await hoverFixture()
  native.request.mockRejectedValueOnce(new Error('HOVER_UNAVAILABLE'))
  expect(JSON.stringify((await f.execute('mouseMove', hoverTarget)).content)).toContain('HOVER_UNAVAILABLE')
  expect(f.ask).not.toHaveBeenCalled()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const answer = Promise.withResolvers<typeof f.approved>()
  f.ask.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  onTestFinished(() => { answer.resolve(f.approved) })
  const pending = f.execute('mouseMove', physicalHover)
  await entered.promise
  expect(native.request).toHaveBeenCalledTimes(1)
  expect(JSON.stringify((await f.execute('mouseMove', physicalHover)).content)).toContain('SYSTEM_INPUT_PENDING')
  answer.resolve(f.approved)
  expect((await pending).isError).toBe(false)
  for (const [params, physical] of [
    [hoverTarget, false], [{ ...hoverTarget, useSystemInput: false }, false], [physicalHover, true],
  ] as const) {
    expect((await f.execute('mouseMove', params)).isError).toBe(false)
    expect(native.request).toHaveBeenLastCalledWith('mouseMove', { ...hoverTarget, useSystemInput: physical }, expect.any(AbortSignal), expect.any(String), undefined)
  }
  expect(native.request.mock.calls[1]?.[0]).toBe('activate')
  expect(native.request.mock.calls[1]?.[1]).toEqual({ appHandle: 'app-one' })
  expect(native.request.mock.calls[2]?.[1]).toEqual(physicalHover)
  expect(f.ask).toHaveBeenCalledTimes(1)
})

it.each([true, false])('shares the system input decision for a system button with pointer movement (allow=%s)', async (allow) => {
  const f = await hoverFixture()
  const target = { appHandle: 'app-one', windowId: '7', mouseButton: 'left', direction: 'down' }
  const routes: Array<[string, boolean | undefined]> = []
  f.ctx.on('cua/operation-submit', ({ method, useSystemInput }) => { routes.push([method, useSystemInput]) })
  for (const params of [target, { ...target, useSystemInput: false }]) {
    expect((await f.execute('toggleMouse', params)).isError).toBe(false)
    expect(native.request.mock.lastCall?.[1]).toEqual(target)
  }
  expect(routes.splice(0)).toEqual([['toggleMouse', false], ['toggleMouse', false]])
  expect(f.ask).not.toHaveBeenCalled()
  const answer = Promise.withResolvers<typeof f.approved>()
  f.ask.mockImplementationOnce(() => answer.promise)
  native.request.mockClear()
  const pending = f.execute('toggleMouse', { ...target, useSystemInput: true })
  try {
    await vi.waitFor(() => { expect(f.ask).toHaveBeenCalledOnce() })
    expect(native.request).not.toHaveBeenCalled()
  } finally {
    answer.resolve(allow ? f.approved : { answers: [{ id: 'cua-system-input', selected: ['Deny'] }] })
  }
  const results = [await pending, await f.execute('mouseMove', physicalHover),
    await f.execute('toggleMouse', { ...target, direction: 'up', useSystemInput: true })]
  if (allow) {
    expect(results.every(result => !result.isError)).toBe(true)
    expect(native.request.mock.calls.map(([method, params]) => [method, params.useSystemInput]))
      .toEqual([['activate', undefined], ['toggleMouse', true], ['mouseMove', true], ['toggleMouse', undefined]])
    expect(native.request.mock.calls[0]?.[1]).toEqual({ appHandle: 'app-one', windowId: '7' })
    expect(routes).toEqual([['toggleMouse', true], ['mouseMove', true], ['toggleMouse', undefined]])
    f.handle.agent.cancel({ kind: 'user' })
    await f.handle.agent.whenIdle()
    expect(native.cleanup).toHaveBeenCalledWith('releaseHeldInputs', {})
  } else {
    for (const result of results.slice(0, 2)) expect(JSON.stringify(result.content)).toContain('SYSTEM_INPUT_DENIED')
    expect(results[2]?.isError).toBe(false)
    expect(native.request.mock.calls.map(([method]) => method)).toEqual(['toggleMouse'])
    expect(routes).toEqual([['toggleMouse', undefined]])
  }
  expect(f.ask).toHaveBeenCalledOnce()
})

it.each([true, false])('asks before a system drag and shares the session decision with hover (allow=%s)', async (allow) => {
  const f = await hoverFixture()
  const target = { appHandle: 'app-one', windowId: '7', relative: true, fromX: 100, fromY: 200, toX: 300, toY: 400 }
  native.request.mockResolvedValueOnce({ appHandle: target.appHandle, windowId: null, snapshotId: 's', tree: '', truncated: false,
    windows: [{ windowId: '7', appName: 'Fixture', title: '', bounds: imageMetadata.bounds, isOnScreen: true, onCurrentSpace: true }] })
  await f.execute('getState', { appHandle: target.appHandle })
  if (!allow) f.ask.mockResolvedValue({ answers: [{ id: 'cua-system-input', selected: ['Deny'] }] })
  native.request.mockClear()
  const drag = await f.execute('drag', { ...target, useSystemInput: true })
  const hover = await f.execute('mouseMove', physicalHover)
  expect(f.ask).toHaveBeenCalledTimes(1)
  if (allow) {
    expect(drag.isError).toBe(false)
    expect(hover.isError).toBe(false)
    expect(native.request.mock.calls.map(([method, params]) => [method, params.useSystemInput]))
      .toEqual([['activate', undefined], ['drag', true], ['mouseMove', true]])
    expect(native.request.mock.calls[0]?.[1]).toEqual({ appHandle: 'app-one', windowId: '7' })
  } else {
    for (const result of [drag, hover]) expect(JSON.stringify(result.content)).toContain('SYSTEM_INPUT_DENIED')
    expect(native.request).not.toHaveBeenCalled()
  }
  for (const params of [target, { ...target, useSystemInput: false }]) {
    expect((await f.execute('drag', params)).isError).toBe(false)
    expect(native.request.mock.lastCall?.[1]).not.toHaveProperty('useSystemInput')
  }
  expect(f.ask).toHaveBeenCalledTimes(1)
})

it('keeps refusals and grants separate and forgets a closed session on reopen', async () => {
  const f = await hoverFixture()
  expect((await f.execute('mouseMove', physicalHover)).isError).toBe(false)
  const { agent } = await f.ctx.agents.create({ sessionId: brandString<SessionId>('other-mouse-session') })
  expect(JSON.stringify((await f.call(agent, 'mouseMove', physicalHover)).content)).toContain('APP_ACCESS_REQUIRED')
  await f.select(agent)
  f.ask.mockResolvedValueOnce({ answers: [{ id: 'cua-system-input', selected: ['Deny'] }] })
  native.request.mockClear()
  for (let i = 0; i < 2; i++) expect(JSON.stringify((await f.call(agent, 'mouseMove', physicalHover)).content)).toContain('SYSTEM_INPUT_DENIED')
  expect(native.request).not.toHaveBeenCalled()
  expect((await f.call(agent, 'mouseMove', hoverTarget)).isError).toBe(false)
  expect(native.request).toHaveBeenLastCalledWith('mouseMove', { ...hoverTarget, useSystemInput: false }, expect.any(AbortSignal), expect.any(String), undefined)
  expect((await f.execute('mouseMove', physicalHover)).isError).toBe(false)
  expect(native.request).toHaveBeenLastCalledWith('mouseMove', physicalHover, expect.any(AbortSignal), expect.any(String), undefined)
  const sessionId = f.handle.agent.id
  await f.handle.dispose()
  const reopened = await f.ctx.agents.create({ sessionId })
  await thinkingTurn({ ...f, handle: reopened })
  await f.select(reopened.agent)
  expect((await f.call(reopened.agent, 'mouseMove', hoverTarget)).isError).toBe(false)
  expect(native.request).toHaveBeenLastCalledWith('mouseMove', { ...hoverTarget, useSystemInput: false }, expect.any(AbortSignal), expect.any(String), undefined)
  expect((await f.call(reopened.agent, 'mouseMove', physicalHover)).isError).toBe(false)
  expect(f.ask).toHaveBeenCalledTimes(3)
})

it('rechecks the selection after a pending approval and does not dispatch revoked or stale input', async () => {
  const f = await permissionProfile([], undefined, false)
  await thinkingTurn(f)
  await f.ctx.plugin(UserQuestions)
  let appChoice = 'Allow for this session'
  const approved = { answers: [{ id: 'cua-system-input', selected: ['Allow for this session'] }] }
  const ask = vi.fn(async () => approved)
  f.ctx.on('user-questions/request', async ({ questions }) => questions[0]!.id === 'cua-system-input' ? ask()
    : { answers: [{ id: 'cua-app-access', selected: [appChoice] }] })
  const call = (agent: typeof f.handle.agent, method: string, params: Record<string, unknown>, id: string) => executeToolFixture(f.ctx, {
    agent, signal: new AbortController().signal, callId: brandString<ToolCallId>(id), name: 'cua', arguments: { method, params },
  })
  native.request.mockResolvedValueOnce({ appHandle: 'app-one', name: 'Fixture', running: true,
    authorization: { id: 'a'.repeat(64), name: 'Fixture' } })
  expect((await call(f.handle.agent, 'getApp', { selector: 'Fixture' }, 'revoke-select-1')).isError).toBe(false)
  native.request.mockClear()
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('always-deny-during-prepare') })
  ask.mockImplementationOnce(async () => {
    appChoice = 'Always deny'
    native.request.mockResolvedValueOnce({ appHandle: 'app-two', name: 'Fixture', running: true,
      authorization: { id: 'a'.repeat(64), name: 'Fixture' } })
    expect((await call(other.agent, 'getApp', { selector: 'Fixture' }, 'revoke-select-2')).isError).toBe(true)
    return approved
  })
  expect((await f.execute('mouseMove', physicalHover)).isError).toBe(true)
  expect(native.request.mock.calls.map(([method]) => method)).toEqual(['getApp'])
})

it('revalidates window coordinates after the user answers', async () => {
  const f = await hoverFixture()
  native.request.mockResolvedValueOnce([{ windowId: '7', appName: 'Fixture', title: 'Window', bounds: { x: 0, y: 0, width: 100, height: 100 },
    isOnScreen: true, onCurrentSpace: true }])
  await f.execute('listWindows', { appHandle: 'app-one' })
  f.ask.mockImplementationOnce(async () => {
    native.request.mockResolvedValueOnce([])
    await f.execute('listWindows', { appHandle: 'app-one' })
    return f.approved
  })
  const result = await f.execute('mouseMove', { appHandle: 'app-one', windowId: '7', x: 500, y: 500, relative: true, useSystemInput: true })
  expect(JSON.stringify(result.content)).toContain('STALE_SNAPSHOT')
  expect(native.request.mock.calls.map(([name]) => name)).toEqual(['listWindows', 'listWindows'])
})

it('drops dismissal, aborted answers and missing human answerers without allowing input', async () => {
  const f = await hoverFixture()
  f.ask.mockRejectedValueOnce(new UserQuestionError('dismissed', 'ASK_CANCELLED'))
  expect(JSON.stringify((await f.execute('mouseMove', physicalHover)).content)).toContain('SYSTEM_INPUT_APPROVAL_CANCELLED')
  f.ask.mockRejectedValueOnce(new UserQuestionError('The answer channel disconnected', 'ASK_ABORTED'))
  expect(JSON.stringify((await f.execute('mouseMove', physicalHover)).content)).toContain('The answer channel disconnected')
  const controller = new AbortController()
  f.ask.mockImplementationOnce(async () => { controller.abort(); return f.approved })
  await Promise.allSettled([f.execute('mouseMove', physicalHover, controller.signal)])
  expect(native.request).not.toHaveBeenCalled()
  expect((await f.execute('mouseMove', physicalHover)).isError).toBe(false)
  expect(f.ask).toHaveBeenCalledTimes(4)
  await f.provider.dispose()
  await f.ctx.plugin(NativeProvider, config)
  await f.select()
  await f.questions.dispose()
  expect(JSON.stringify((await f.execute('mouseMove', physicalHover)).content)).toContain('SYSTEM_INPUT_APPROVAL_UNAVAILABLE')
})

it('waits the input gap and focuses Desktop before asking for system input, then implicitly activates the target', async () => {
  const f = await hoverFixture()
  const order: string[] = []
  const isFocused = vi.fn(async () => { order.push('isFocused'); return false })
  const focus = vi.fn(async () => { order.push('focus') })
  f.ctx.provide('desktopWindow', { isFocused, focus })
  native.request.mockImplementation(async (method) => {
    order.push(`native:${method}`)
    return { dispatched: true }
  })
  f.ask.mockImplementationOnce(async () => {
    order.push('ask')
    return f.approved
  })
  const target = { appHandle: 'app-one', windowId: '7', mouseButton: 'left', direction: 'down', useSystemInput: true }
  expect((await f.execute('toggleMouse', target)).isError).toBe(false)
  expect(order).toEqual(['isFocused', 'native:waitInputGap', 'focus', 'ask', 'native:activate', 'native:toggleMouse'])
  expect(native.request).toHaveBeenNthCalledWith(1, 'waitInputGap', {}, expect.any(AbortSignal))
  expect(native.request).toHaveBeenNthCalledWith(2, 'activate', { appHandle: 'app-one', windowId: '7' }, expect.any(AbortSignal))
  // A second system-input call reuses the session grant without focusing Desktop or activating implicitly.
  order.length = 0
  expect((await f.execute('mouseMove', physicalHover)).isError).toBe(false)
  expect(order).toEqual(['native:mouseMove'])
  expect(isFocused).toHaveBeenCalledTimes(1)
  expect(focus).toHaveBeenCalledTimes(1)
})

it('skips waitInputGap and focus when Desktop is already focused, and still activates the target after approval', async () => {
  const f = await hoverFixture()
  const isFocused = vi.fn(async () => true)
  const focus = vi.fn(async () => undefined)
  f.ctx.provide('desktopWindow', { isFocused, focus })
  expect((await f.execute('mouseMove', physicalHover)).isError).toBe(false)
  expect(isFocused).toHaveBeenCalledTimes(1)
  expect(focus).not.toHaveBeenCalled()
  expect(f.ask).toHaveBeenCalledTimes(1)
  expect(native.request.mock.calls.map(([method]) => method)).toEqual(['activate', 'mouseMove'])
})

it.each(['USER_ACTIVE', 'INPUT_GAP_TIMEOUT', 'DESKTOP_QUEUE_TIMEOUT', 'UNSUPPORTED'] as const)(
  'still asks quietly without focusing Desktop when waitInputGap returns %s',
  async (code) => {
    const f = await hoverFixture()
    const focus = vi.fn(async () => undefined)
    f.ctx.provide('desktopWindow', { isFocused: async () => false, focus })
    native.request.mockRejectedValueOnce(new NativeError(code, 'busy'))
    expect((await f.execute('mouseMove', physicalHover)).isError).toBe(false)
    expect(focus).not.toHaveBeenCalled()
    expect(f.ask).toHaveBeenCalledTimes(1)
    expect(native.request.mock.calls.map(([method]) => method)).toEqual(['waitInputGap', 'activate', 'mouseMove'])
  },
)

it('propagates fatal waitInputGap failures and clears pending state, while tolerating Desktop IPC errors', async () => {
  const f = await hoverFixture()
  const isFocused = vi.fn<() => Promise<boolean>>()
  const focus = vi.fn<() => Promise<void>>()
  f.ctx.provide('desktopWindow', { isFocused, focus })

  isFocused.mockResolvedValueOnce(false)
  native.request.mockRejectedValueOnce(new NativeError('NATIVE_CLOSED', 'helper closed'))
  expect(JSON.stringify((await f.execute('mouseMove', physicalHover)).content)).toContain('NATIVE_CLOSED')
  expect(focus).not.toHaveBeenCalled()
  expect(f.ask).not.toHaveBeenCalled()

  isFocused.mockRejectedValueOnce(new Error('ipc lost'))
  f.ask.mockResolvedValueOnce({ answers: [{ id: 'cua-system-input', selected: ['Deny'] }] })
  expect(JSON.stringify((await f.execute('mouseMove', physicalHover)).content)).toContain('SYSTEM_INPUT_DENIED')
  expect(focus).not.toHaveBeenCalled()
  expect(f.ask).toHaveBeenCalledTimes(1)

  const second = await hoverFixture()
  const focusFail = vi.fn(async () => { throw new Error('focus ipc lost') })
  second.ctx.provide('desktopWindow', { isFocused: async () => false, focus: focusFail })
  native.request.mockClear()
  expect((await second.execute('mouseMove', physicalHover)).isError).toBe(false)
  expect(focusFail).toHaveBeenCalledTimes(1)
  expect(second.ask).toHaveBeenCalledTimes(1)
  expect(native.request.mock.calls.map(([method]) => method)).toEqual(['waitInputGap', 'activate', 'mouseMove'])
})

it('aborts cleanly if cancelled during Desktop focus checks, input-gap wait, or focus request', async () => {
  const f = await hoverFixture()
  const abortInFocusCheck = new AbortController()
  f.ctx.provide('desktopWindow', {
    isFocused: async (signal) => {
      abortInFocusCheck.abort(new Error('cancelled during check'))
      signal?.throwIfAborted()
      return false
    },
    focus: vi.fn(async () => undefined),
  })
  await expect(f.execute('mouseMove', physicalHover, abortInFocusCheck.signal)).resolves.toMatchObject({ isError: true })
  expect(f.ask).not.toHaveBeenCalled()

  const abortInGap = new AbortController()
  const f2 = await hoverFixture()
  f2.ctx.provide('desktopWindow', { isFocused: async () => false, focus: vi.fn(async () => undefined) })
  native.request.mockImplementationOnce(async () => {
    abortInGap.abort(new Error('cancelled during gap'))
    throw new NativeError('NATIVE_CANCELLED', 'cancelled')
  })
  await expect(f2.execute('mouseMove', physicalHover, abortInGap.signal)).resolves.toMatchObject({ isError: true })
  expect(f2.ask).not.toHaveBeenCalled()

  const abortInFocus = new AbortController()
  const f3 = await hoverFixture()
  f3.ctx.provide('desktopWindow', {
    isFocused: async () => false,
    focus: async (signal) => {
      abortInFocus.abort(new Error('cancelled during focus'))
      signal?.throwIfAborted()
    },
  })
  await expect(f3.execute('mouseMove', physicalHover, abortInFocus.signal)).resolves.toMatchObject({ isError: true })
  expect(f3.ask).not.toHaveBeenCalled()
})

it.each(['FOREGROUND_DENIED', 'USER_ACTIVE', 'WINDOW_NOT_FOUND'] as const)(
  'falls back to SYSTEM_INPUT_APPROVED when post-approval activation fails with %s',
  async (code) => {
    const f = await hoverFixture()
    const submitted: string[] = []
    f.ctx.on('cua/operation-submit', ({ method }) => { submitted.push(method) })
    native.request.mockRejectedValueOnce(new NativeError(code, 'activation failed'))
    const first = await f.execute('mouseMove', physicalHover)
    expect(first.isError).toBe(true)
    expect(JSON.stringify(first.content)).toContain('SYSTEM_INPUT_APPROVED')
    expect(native.request.mock.calls.map(([method]) => method)).toEqual(['activate'])
    expect(submitted).toEqual([])
    // The approval is retained, so the next system-input call dispatches directly without asking again.
    expect((await f.execute('mouseMove', physicalHover)).isError).toBe(false)
    expect(f.ask).toHaveBeenCalledTimes(1)
    expect(native.request.mock.calls.map(([method]) => method)).toEqual(['activate', 'mouseMove'])
    expect(submitted).toEqual(['mouseMove'])
  },
)

it('falls back to SYSTEM_INPUT_APPROVED when post-approval dispatch still reports FOREGROUND_REQUIRED', async () => {
  const f = await hoverFixture()
  native.request
    .mockResolvedValueOnce({ dispatched: true, foregroundChanged: false })
    .mockRejectedValueOnce(new NativeError('FOREGROUND_REQUIRED', 'target is still behind Desktop'))
  const first = await f.execute('mouseMove', physicalHover)
  expect(first.isError).toBe(true)
  expect(JSON.stringify(first.content)).toContain('SYSTEM_INPUT_APPROVED')
  expect(native.request.mock.calls.map(([method]) => method)).toEqual(['activate', 'mouseMove'])
  expect((await f.execute('mouseMove', physicalHover)).isError).toBe(false)
  expect(f.ask).toHaveBeenCalledTimes(1)
})

it('propagates fatal, locked, aborted, and non-foreground errors after post-approval activation', async () => {
  for (const code of ['SESSION_LOCKED', 'NATIVE_CLOSED'] as const) {
    const f = await hoverFixture()
    native.request.mockRejectedValueOnce(new NativeError(code, 'fatal'))
    const result = await f.execute('mouseMove', physicalHover)
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain(code)
    expect(JSON.stringify(result.content)).not.toContain('SYSTEM_INPUT_APPROVED')
  }

  const abortedFixture = await hoverFixture()
  const controller = new AbortController()
  native.request.mockImplementationOnce(async () => {
    controller.abort(new Error('cancelled during activate'))
    throw new NativeError('FOREGROUND_DENIED', 'aborted')
  })
  const aborted = await abortedFixture.execute('mouseMove', physicalHover, controller.signal)
  expect(aborted.isError).toBe(true)
  expect(JSON.stringify(aborted.content)).not.toContain('SYSTEM_INPUT_APPROVED')

  const obscuredFixture = await hoverFixture()
  native.request
    .mockResolvedValueOnce({ dispatched: true })
    .mockRejectedValueOnce(new NativeError('WINDOW_OBSCURED', 'covered by another window'))
  const obscured = await obscuredFixture.execute('mouseMove', physicalHover)
  expect(obscured.isError).toBe(true)
  expect(JSON.stringify(obscured.content)).toContain('WINDOW_OBSCURED')
  expect(JSON.stringify(obscured.content)).not.toContain('SYSTEM_INPUT_APPROVED')
})

it('allows only the explicitly requested physical move when approval is disabled', async () => {
  const f = await hoverFixture(false)
  for (const [target, expected] of [[hoverTarget, false], [physicalHover, true], [hoverTarget, false]] as const) {
    expect((await f.execute('mouseMove', target)).isError).toBe(false)
    expect(native.request).toHaveBeenLastCalledWith('mouseMove', { ...hoverTarget, useSystemInput: expected }, expect.any(AbortSignal), expect.any(String), undefined)
  }
  expect(f.ask).not.toHaveBeenCalled()
})

it.each([true, false])('rejects a delegated pointer move before asking or dispatching with approval=%s', async (approval) => {
  const f = await hoverFixture(approval)
  const { agent } = await f.ctx.agents.create({ sessionId: brandString<SessionId>('delegated-mouse-session'),
    meta: { origin: 'subagent', parentSession: f.handle.agent.id } })
  // This case starts with application access already granted to the child.
  const selectAnswer = vi.spyOn(f.ctx.userQuestions, 'ask')
    .mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })
  await f.select(agent)
  selectAnswer.mockClear()
  native.request.mockClear()
  const refused = await f.call(agent, 'mouseMove', physicalHover)
  expect(JSON.stringify(refused.content)).toContain('SYSTEM_INPUT_UNAVAILABLE')
  expect(selectAnswer).not.toHaveBeenCalled()
  expect(f.ask).not.toHaveBeenCalled()
  expect(native.request).not.toHaveBeenCalled()
})

it.each([true, false])('uses the declared systemInput capability for a non-macOS provider (%s)', async (systemInput) => {
  const f = await setup()
  await f.provider.dispose()
  await f.ctx.plugin({ name: 'fixture-window-provider', inject: NativeProvider.inject, apply(ctx: Context) {
    installCua(ctx, CuaConfig(config), {
      helperPath: config.helperPath,
      createChannel: (owner, nativeConfig) => native.connect(owner, nativeConfig, config),
      getGuidance: () => COMMON_GUIDANCE.replace(PLATFORM_INPUT_NOTES, ''),
      permissionParameters: () => ({}),
      capabilities: { platform: 'fixture', methods: ['getApp', 'getCapabilities', 'mouseMove'], systemInput,
        appLevelAccessibility: true, keyboard: ['app'], coordinateSpace: 'screenshot-pixels', browser: false },
    })
  } })
  native.request.mockResolvedValueOnce({ systemInput: !systemInput })
  expect((await f.execute('getCapabilities')).value).toMatchObject({ platform: 'fixture', systemInput })
  const sections = (await f.ctx.systemPrompt.assemble({ scope: f.handle.agent })).sections
  const guidance = sections.find(section => section.name === 'computer-use:dsh-cua')!.text
  expect(guidance.includes('relative?: boolean, useSystemInput?: boolean')).toBe(systemInput)
  expect(guidance.includes('When approval is enabled, the first explicit system input requests permission;')).toBe(systemInput)
  expect(JSON.stringify(f.ctx.tools.get('cua', f.handle.agent)!.parameters).includes('useSystemInput')).toBe(systemInput)
  await selectApplication(f)
  native.request.mockClear()
  const answer = vi.spyOn(f.ctx.userQuestions, 'ask').mockResolvedValue({
    answers: [{ id: 'cua-system-input', selected: ['Allow for this session'] }],
  })
  if (!systemInput) {
    const denied = await f.execute('drag', { appHandle: 'app-one', windowId: '7', fromX: 1, fromY: 1, toX: 2, toY: 2, useSystemInput: true })
    expect(denied.isError).toBe(true)
    expect(JSON.stringify(denied.content)).toContain('useSystemInput')
    expect(native.request).not.toHaveBeenCalled()
    expect(answer).not.toHaveBeenCalled()
  }
  const physical = await f.execute('mouseMove', physicalHover)
  expect(physical.isError).toBe(!systemInput)
  expect(answer).toHaveBeenCalledTimes(systemInput ? 1 : 0)
  if (systemInput) expect(native.request).toHaveBeenLastCalledWith('mouseMove', physicalHover, expect.any(AbortSignal), expect.any(String), undefined)
  else expect(native.request).not.toHaveBeenCalled()
  expect((await f.execute('mouseMove', hoverTarget)).isError).toBe(false)
  expect(native.request).toHaveBeenLastCalledWith('mouseMove', systemInput ? { ...hoverTarget, useSystemInput: false } : hoverTarget,
    expect.any(AbortSignal), expect.any(String), undefined)
})

it('keeps complete system moves available outside a turn without registering a persistent hold', async () => {
  const f = await setup(undefined, undefined, { requireSystemInputApproval: false })
  await selectApplication(f)
  native.request.mockClear()
  expect((await f.execute('mouseMove', physicalHover)).isError).toBe(false)
  expect(native.request).toHaveBeenCalledExactlyOnceWith('mouseMove', physicalHover, expect.any(AbortSignal), expect.any(String), undefined)
  await f.handle.dispose()
  expect(native.cleanup).not.toHaveBeenCalled()
})

it.each([true, false])('shares approval between system clicks and keyboard chords (allow=%s)', async (allow) => {
  const f = await hoverFixture()
  f.ask.mockResolvedValue(allow ? f.approved : { answers: [{ id: 'cua-system-input', selected: ['Deny'] }] })
  const click = { ...hoverTarget, modifiers: ['shift'], useSystemInput: true }
  const chord = { appHandle: 'app-one', key: 's', modifiers: ['command'], useSystemInput: true }
  for (const [method, params] of [['click', click], ['pressKey', chord]] as const) {
    const result = await f.execute(method, params)
    expect(result.isError).toBe(!allow)
    if (allow) {
      expect(native.request).toHaveBeenLastCalledWith(method, params, expect.any(AbortSignal), expect.any(String), undefined)
    }
    else expect(JSON.stringify(result.content)).toContain('SYSTEM_INPUT_DENIED')
  }
  expect(f.ask).toHaveBeenCalledTimes(1)
  if (!allow) expect(native.request).not.toHaveBeenCalled()
})

it('announces every submitted operation with its target and settles each announcement with its request', async () => {
  const f = await setup()
  const dispatched: CuaOperationSubmitEvent[] = []
  f.ctx.on('cua/operation-submit', (event) => { dispatched.push(event) })
  await selectApplication(f)
  native.request.mockResolvedValueOnce([])
  expect((await f.execute('listWindows', { appHandle: 'app-one' })).isError).toBe(false)
  const show = () => f.execute('show', { appHandle: 'app-one', windowId: '7' })
  const reply = Promise.withResolvers<{ dispatched: boolean; windowId: string; foregroundChanged: boolean }>()
  const submitted = Promise.withResolvers<number>()
  native.request.mockImplementationOnce(() => { submitted.resolve(dispatched.length); return reply.promise })
  const shown = show()
  expect(await submitted.promise).toBe(3)
  expect(dispatched.map(({ finished: _finished, ...event }) => event)).toStrictEqual([
    { sessionId: f.handle.agent.id, method: 'getApp' },
    { sessionId: f.handle.agent.id, method: 'listWindows', target: { appId: 'a'.repeat(64), appName: 'Fixture' } },
    { sessionId: f.handle.agent.id, method: 'show', target: { appId: 'a'.repeat(64), appName: 'Fixture', windowId: '7' } },
  ])
  let settled = false
  void dispatched[2]!.finished.then(() => { settled = true })
  await setImmediate()
  expect(settled).toBe(false)
  reply.resolve({ dispatched: true, windowId: '7', foregroundChanged: false })
  expect((await shown).isError).toBe(false)
  await expect(dispatched[2]!.finished).resolves.toStrictEqual({ windowId: '7' })
  native.request.mockRejectedValueOnce(new NativeError('WINDOW_CHANGED', 'The window closed'))
  expect((await show()).isError).toBe(true)
  expect(dispatched).toHaveLength(4)
  await expect(dispatched[3]!.finished).resolves.toStrictEqual({})
})

it('reports the window that activate and show name in their replies, and keeps it out of the result of activate', async () => {
  const f = await setup()
  const dispatched: CuaOperationSubmitEvent[] = []
  f.ctx.on('cua/operation-submit', (event) => { dispatched.push(event) })
  await selectApplication(f)
  const run = async (method: 'activate' | 'show', reply: string | Record<string, string | boolean | null>) => {
    native.request.mockResolvedValueOnce(reply)
    const result = await f.execute(method, { appHandle: 'app-one' })
    return [result.value, await dispatched.at(-1)!.finished]
  }
  expect(await run('activate', { dispatched: true, foregroundChanged: true, windowId: '7' }))
    .toStrictEqual([{ dispatched: true, foregroundChanged: true }, { windowId: '7' }])
  expect(await run('activate', { dispatched: false, foregroundChanged: null, windowId: null }))
    .toStrictEqual([{ dispatched: false, foregroundChanged: null }, {}])
  // A helper built before the reply of activate named its window.
  expect(await run('activate', { dispatched: true })).toStrictEqual([{ dispatched: true }, {}])
  expect(await run('show', { dispatched: true, windowId: '9', foregroundChanged: false }))
    .toStrictEqual([{ dispatched: true, windowId: '9', foregroundChanged: false }, { windowId: '9' }])
  expect(await run('show', 'unexpected')).toStrictEqual(['unexpected', {}])
  expect(dispatched.at(-1)).toMatchObject({ method: 'show', target: { appName: 'Fixture' } })
})

/**
 * An operation whose native request hands `prepare` to its observer once and settles when `finish` runs.
 * `observed` settles when the observer does, which is when the native client tells a waiting helper to act.
 */
function observedOperation(f: Awaited<ReturnType<typeof setup>>, prepare: NativePrepare, method = 'invoke',
  args: Record<string, unknown> = { appHandle: 'app-one', windowId: '7', snapshotId: 'snapshot', elementId: '1' }) {
  const observed: PromiseWithResolvers<void> = Promise.withResolvers()
  const reply = Promise.withResolvers<{ dispatched: boolean }>()
  native.request.mockImplementationOnce(async (_method, _params, _signal, _callId, observePrepare) => {
    await observePrepare!(prepare)
    observed.resolve()
    return reply.promise
  })
  const executed = f.execute(method, args)
  return { executed, observed: observed.promise, finish: () => { reply.resolve({ dispatched: true }) } }
}

it('passes an observer with a request only while cua/operation-prepare has a listener', async () => {
  const f = await setup()
  await selectApplication(f)
  native.request.mockResolvedValue({ dispatched: true })
  await f.execute('activate', { appHandle: 'app-one' })
  expect(native.request).toHaveBeenLastCalledWith('activate', { appHandle: 'app-one' }, expect.any(AbortSignal), expect.any(String), undefined)
  const dispose = f.ctx.on('cua/operation-prepare', () => {})
  await f.execute('activate', { appHandle: 'app-one' })
  expect(native.request).toHaveBeenLastCalledWith('activate', { appHandle: 'app-one' }, expect.any(AbortSignal), expect.any(String), expect.any(Function))
  dispose()
  await f.execute('activate', { appHandle: 'app-one' })
  expect(native.request).toHaveBeenLastCalledWith('activate', { appHandle: 'app-one' }, expect.any(AbortSignal), expect.any(String), undefined)
})

it('reports the key or text of a keyboard operation, and no input for any other operation without a pointer position', async () => {
  const f = await setup()
  await selectApplication(f)
  const events: CuaOperationPrepareEvent[] = []
  f.ctx.on('cua/operation-prepare', (event) => { events.push(event) })
  const sessionId = f.handle.agent.id
  for (const [method, args] of [
    ['pressKey', { appHandle: 'app-one', windowId: '7', key: 'a', modifiers: ['shift', 'command'] }],
    ['pressKey', { appHandle: 'app-one', key: 'Return' }],
    ['sendKeyEvent', { appHandle: 'app-one', key: 'shift', direction: 'down' }],
    ['sendKeyEvent', { appHandle: 'app-one', key: 'shift', direction: 'up' }],
    ['typeText', { appHandle: 'app-one', windowId: '7', text: 'typed text' }],
    ['paste', { appHandle: 'app-one', text: 'pasted text' }],
    ['selectText', { appHandle: 'app-one', snapshotId: 'snapshot', elementId: '1', text: 'selected' }],
    ['activate', { appHandle: 'app-one' }],
  ] as const) {
    const operation = observedOperation(f, {}, method, args)
    await operation.observed
    operation.finish()
    expect((await operation.executed).isError).toBe(false)
  }
  expect(events).toStrictEqual([
    { sessionId, method: 'pressKey', windowId: '7', input: { type: 'key', key: 'a', modifiers: ['shift', 'command'] } },
    { sessionId, method: 'pressKey', input: { type: 'key', key: 'Return', modifiers: [] } },
    { sessionId, method: 'sendKeyEvent', input: { type: 'key', key: 'shift', modifiers: [], direction: 'down' } },
    { sessionId, method: 'sendKeyEvent', input: { type: 'key', key: 'shift', modifiers: [], direction: 'up' } },
    { sessionId, method: 'typeText', windowId: '7', input: { type: 'text', text: 'typed text' } },
    { sessionId, method: 'paste', input: { type: 'text', text: 'pasted text' } },
    { sessionId, method: 'selectText' },
    { sessionId, method: 'activate' },
  ])
})

it('emits submit and then prepare for one request, and settles its observer after the prepare listeners', async () => {
  const f = await setup()
  await selectApplication(f)
  const pointer = { x: 20, y: 10, gesture: { kind: 'drag' as const, toX: 40, toY: 30, durationMs: 200 } }
  const order: unknown[] = []
  const ready: PromiseWithResolvers<void> = Promise.withResolvers()
  f.ctx.on('cua/operation-submit', ({ method, target }) => { if (method === 'invoke') order.push(['submit', target]) })
  f.ctx.on('cua/operation-prepare', async (event) => { await ready.promise; order.push(['prepare', event]) })
  const invoke = observedOperation(f, { pointer })
  let settled = false
  void invoke.observed.then(() => { settled = true })
  await vi.waitFor(() => { expect(order).toStrictEqual([['submit', { appId: 'a'.repeat(64), appName: 'Fixture', windowId: '7' }]]) })
  await setImmediate()
  expect(settled).toBe(false)
  ready.resolve()
  await invoke.observed
  expect(order.slice(1)).toStrictEqual([['prepare', { sessionId: f.handle.agent.id, method: 'invoke', windowId: '7', input: { type: 'pointer', ...pointer } }]])
  invoke.finish()
  expect((await invoke.executed).isError).toBe(false)
})

it('settles the observer of a prepared operation when a prepare listener fails', async () => {
  const f = await setup()
  await selectApplication(f)
  const warnings: unknown[][] = []
  f.ctx.logger.exporter({ export: (message) => { if (message.type === 'warn') warnings.push(message.args) } })
  f.ctx.on('cua/operation-prepare', () => Promise.reject(new Error('prepare rejected')))
  const delivered = vi.fn<(event: CuaOperationPrepareEvent) => void>()
  f.ctx.on('cua/operation-prepare', delivered)
  const invoke = observedOperation(f, { pointer: { x: 20, y: 10, gesture: { kind: 'move' } } })
  await invoke.observed
  invoke.finish()
  await invoke.executed
  expect(delivered).toHaveBeenCalledOnce()
  expect(warnings).toEqual([
    ['cua/operation-prepare listener failed: %s', expect.objectContaining({ errors: [expect.objectContaining({ message: 'prepare rejected' })] })],
  ])
})

it('submits an operation when its listeners fail', async () => {
  const f = await setup()
  await selectApplication(f)
  f.handle.agent.session.append('turn/start', { turn: 1 })
  const logged: Array<{ type: string; args: unknown[] }> = []
  f.ctx.logger.exporter({ export: (message) => {
    if (message.type === 'warn' || message.type === 'error') logged.push({ type: message.type, args: message.args })
  } })
  f.ctx.on('cua/operation-submit', () => { throw new Error('listener threw') })
  // oxlint-disable-next-line typescript/no-misused-promises -- exercises rejected-listener containment
  f.ctx.on('cua/operation-submit', () => Promise.reject(new Error('listener rejected')))
  const delivered = vi.fn<(event: CuaOperationSubmitEvent) => void>()
  f.ctx.on('cua/operation-submit', delivered)
  native.request.mockResolvedValueOnce({ dispatched: true, windowId: '7', foregroundChanged: false })
  expect((await f.execute('show', { appHandle: 'app-one', windowId: '7' })).isError).toBe(false)
  expect(native.request).toHaveBeenLastCalledWith('show', { appHandle: 'app-one', windowId: '7' }, expect.any(AbortSignal), expect.any(String), undefined)
  expect(delivered).toHaveBeenCalledOnce()
  await vi.waitFor(() => { expect(logged).toHaveLength(2) })
  expect(logged).toEqual(expect.arrayContaining([
    { type: 'warn', args: ['cua/operation-submit listener failed: %s',
      expect.objectContaining({ errors: [expect.objectContaining({ message: 'listener threw' })] })] },
    { type: 'error', args: [expect.objectContaining({ message: 'listener rejected' })] },
  ]))
})
