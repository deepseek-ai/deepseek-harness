/** Windows provider registration through the Loader without an interactive desktop. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { WindowsNativeRuntime } from '../src/native-runtime.ts'
import { watchWindowActivity } from '../src/recent-activity.ts'
import { StateResult } from '@deepseek-ai/dsh-cua/protocol'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { CuaOperation } from '@deepseek-ai/dsh-cua/api'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import { NativeError, NativeClient, type NativeChannel } from '@deepseek-ai/dsh-cua/native-client'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as WindowsProvider from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const native = vi.hoisted(() => ({ connect: vi.fn<WindowsNativeRuntime['connect']>(), request: vi.fn<NativeClient['request']>(),
  cleanup: vi.fn<NativeClient['requestCleanup']>(), clients: [] as { disposed: boolean }[],
}))
vi.mock('@deepseek-ai/dsh-cua/native-client', async original => ({
  ...await original<typeof import('@deepseek-ai/dsh-cua/native-client')>(),
  NativeClient: class {
    private channel: NativeChannel
    constructor(...args: ConstructorParameters<typeof NativeClient>) {
      native.clients.push(this)
      this.channel = args[2](args[0], args[1])
    }
    disposed = false
    request = native.request
    requestCleanup = native.cleanup
    onFailed() { return () => undefined }
    async dispose() { this.disposed = true; this.channel.close(); await this.channel.waitForClose() }
  },
}))

vi.mock('../src/native-runtime.ts', () => ({ WindowsNativeRuntime: class {
  connect = native.connect
  dispose() {}
} }))

function fixtureChannel(): NativeChannel {
  const done: PromiseWithResolvers<void> = Promise.withResolvers()
  return { stdin: new PassThrough(), stdout: new PassThrough(), done: done.promise,
    close() { done.resolve() }, waitForClose: () => done.promise }
}

// The provider uses the normal Windows setup path; the mock NativeClient never opens a desktop connection.
vi.mock('../src/windows-host.ts', async original => ({
  ...await original<typeof import('../src/windows-host.ts')>(), windowsHost: () => 'windows',
}))

async function setup(allow: boolean, history: number | 'off' = 30_000, simulateUserInput = false) {
  native.connect.mockReset().mockImplementation(fixtureChannel)
  native.request.mockReset().mockResolvedValue([])
  native.cleanup.mockReset().mockResolvedValue({})
  native.clients.length = 0
  const directory = await mkdtemp(join(tmpdir(), 'dsh-cua-windows-loader-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) }
  })
  const configPath = join(directory, 'provider.yml')
  const profile = await readFile(new URL('./fixtures/provider.yml', import.meta.url), 'utf8')
  const simulation = simulateUserInput ? '    simulateUserInput: true\n' : ''
  await writeFile(configPath, profile + simulation + `    recentActivityWindowMs: ${history}\n` + (allow ? '' : '    blockSystemInput: true\n'))
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.use(ComputerUseRegistry)
  await ctx.use(SubprocessLocal)
  ctx.baseUrl = `${pathToFileURL(directory).href}/`
  await ctx.use(Loader)
  Object.assign(ctx.loader.builtins, { include: Include, 'windows-provider': WindowsProvider })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  const entry = [...ctx.loader.entries()].find(entry => entry.options.id === 'windows-provider')
  if (!entry?.fiber) throw new Error('Loader did not activate the Windows provider')
  await entry.fiber.await()
  const handle = await ctx.agents.create({ sessionId: brandString<SessionId>('cua-windows-loader') })
  const { agent } = handle
  let sequence = 0
  const call = async (request: CuaOperation, signal = new AbortController().signal) => {
    const batch = await ctx.tools.execute({ agent, signal,
      calls: [{ type: 'tool-call', id: brandString<ToolCallId>(`windows-input-${++sequence}`), name: 'cua', arguments: JSON.stringify(request) }] })
    return batch.results[0]!.result
  }
  const step = (signal = new AbortController().signal) => ctx.waterfall('agent/pre-step', {
    agent, messages: [], turn: 1, step: 2, modelSelection: { provider: 'test', model: 'test' }, signal,
  }, async () => ({ kind: 'enter' as const, messages: [] }))
  return { ctx, agent, handle, fiber: entry.fiber, call, step }
}

it.each([false, true])('shows and dispatches explicit Windows system input only when allowed=%s', async (allow) => {
  const { ctx, agent, call } = await setup(allow)
  expect(ctx.tools.get('cua', agent)).toBeDefined()
  expect(ctx.tools.get('cua')).toBe(ctx.tools.get('cua', agent))
  expect(ctx.tools.get('cua_run_code', agent)).toBeUndefined()
  const prompt = await ctx.systemPrompt.assemble({ scope: agent })
  const promptText = prompt.sections.find(section => section.name === 'computer-use:dsh-cua')?.text
  if (promptText === undefined) throw new Error('Windows CUA prompt section is missing')
  expect(promptText).toContain('Windows:')
  expect(promptText.includes('You can request system input.')).toBe(allow)
  expect(promptText.includes('System input is disabled by the user in Computer Use settings, so you cannot request it.')).toBe(!allow)
  expect(promptText.includes('useSystemInput')).toBe(allow)
  expect(promptText.includes('SendInput')).toBe(allow)
  expect(promptText).toContain('PostMessage')
  expect(promptText).toContain('a system reminder lists any remaining keys and mouse buttons')
  const toggleMouse = promptText.split('\n').find(line => line.startsWith('- toggleMouse('))
  expect(toggleMouse?.includes('options?: { useSystemInput?: boolean }')).toBe(allow)
  expect(toggleMouse).toContain("Send 'up' to release a held button immediately.")
  expect(toggleMouse).toContain('press or release the specified mouse button at the current pointer position without moving it.')
  expect(toggleMouse).not.toContain('Not implemented')
  if (!allow) expect(`${promptText}\n`).toBe(await readFile(new URL('./fixtures/provider-prompt.expected.md', import.meta.url), 'utf8'))
  expect(JSON.stringify(ctx.tools.get('cua', agent)!.parameters).includes('useSystemInput')).toBe(allow)
  native.request.mockResolvedValueOnce({ sessionLocked: false })
  expect((await call({ method: 'getCapabilities', params: {} })).value).toMatchObject({ platform: 'windows', systemInput: allow })
  expect(ctx.cuaAccess.systemInputConfiguration().blocked).toBe(!allow)

  await ctx.use(UserQuestions)
  const ask = vi.spyOn(ctx.userQuestions, 'ask').mockImplementation(async ({ questions }) => ({
    answers: [{ id: questions[0]!.id, selected: ['Allow for this session'] }],
  }))
  native.request.mockResolvedValueOnce({ appHandle: 'app', name: 'Editor', running: true,
    authorization: { id: 'a'.repeat(64), name: 'Editor' } })
  expect((await call({ method: 'getApp', params: { selector: 'Editor' } })).isError).toBe(false)
  ask.mockClear()
  native.request.mockClear().mockResolvedValue({ dispatched: true })
  const key = { appHandle: 'app', windowId: '7', key: 'Tab', modifiers: [] }
  expect((await call({ method: 'pressKey', params: key })).isError).toBe(false)
  expect(native.request).toHaveBeenCalledExactlyOnceWith('pressKey', key, expect.any(AbortSignal), expect.any(String), undefined)
  expect(ask).not.toHaveBeenCalled()
  native.request.mockClear()
  if (allow) {
    const params = { ...key, useSystemInput: true }
    native.request.mockRejectedValueOnce(new NativeError('FOREGROUND_DENIED', 'Windows refused foreground access'))
    const deniedActivate = await call({ method: 'pressKey', params })
    expect(deniedActivate.isError).toBe(true)
    expect(JSON.stringify(deniedActivate.content)).toContain('SYSTEM_INPUT_APPROVED')
    expect(JSON.stringify(deniedActivate.content)).toContain('FOREGROUND_DENIED: Windows refused foreground access')
    expect(ask.mock.calls.map(([request]) => request.questions[0]?.id)).toEqual(['cua-system-input'])
    expect(native.request).toHaveBeenCalledExactlyOnceWith('activate', { appHandle: 'app' }, expect.any(AbortSignal))
    native.request.mockClear()
    expect((await call({ method: 'pressKey', params })).isError).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(native.request).toHaveBeenCalledExactlyOnceWith('pressKey', params, expect.any(AbortSignal), expect.any(String), undefined)
  } else {
    for (const useSystemInput of [false, true]) {
      const blocked = await call({ method: 'pressKey', params: { ...key, useSystemInput } })
      expect(blocked.isError).toBe(true)
      expect(JSON.stringify(blocked.content)).toContain('useSystemInput')
    }
    expect(ask).not.toHaveBeenCalled()
    expect(native.request).not.toHaveBeenCalled()
  }
})

it('rejects invalid input and forwards application searches with the Windows provider', async () => {
  const { ctx, agent, fiber } = await setup(false)
  const batch = await ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{
    type: 'tool-call', id: brandString<ToolCallId>('invalid-window'), name: 'cua',
    arguments: JSON.stringify({ method: 'screenshot', params: { appHandle: 'app', windowId: 7 } }),
  }] })
  expect(batch.results[0]?.result.isError).toBe(true)
  expect(JSON.stringify(batch.results[0]?.result.content)).toContain('string')
  const apps = [
    { id: 'Fixture.Editor!App', displayName: 'Editor One', identity: null, isRunning: false },
    { id: 'C:\\Tools\\Editor.exe', displayName: 'Editor Two', identity: null, isRunning: true },
  ]
  native.request.mockResolvedValueOnce([apps[0]!, { ...apps[1]!, pid: 4120 }])
  const callId = brandString<ToolCallId>('find-apps')
  const found = await ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{
    type: 'tool-call', id: callId, name: 'cua',
    arguments: JSON.stringify({ method: 'findApps', params: { query: 'Editor' } }),
  }] })
  expect(found.results).toHaveLength(1)
  expect(found.results[0]!.result.isError).toBe(false)
  expect(found.results[0]!.result.value).toEqual(apps)
  expect(native.request).toHaveBeenCalledExactlyOnceWith('findApps',
    { query: 'Editor', maxAppMatches: 20 }, expect.any(AbortSignal), callId, undefined)
  for (const query of ['', null]) {
    native.request.mockResolvedValueOnce(apps)
    const allCallId = brandString<ToolCallId>(query === null ? 'all-apps-null' : 'all-apps-empty')
    const all = await ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{
      type: 'tool-call', id: allCallId, name: 'cua', arguments: JSON.stringify({ method: 'findApps', params: { query } }),
    }] })
    expect(all.results[0]!.result.isError).toBe(false)
    expect(all.results[0]!.result.value).toEqual(apps)
    expect(native.request).toHaveBeenLastCalledWith('findApps', { query, maxAppMatches: 20 }, expect.any(AbortSignal), allCallId, undefined)
  }
  const requestsBeforeLaunch = native.request.mock.calls.length
  const deniedLaunch = await ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{
    type: 'tool-call', id: brandString<ToolCallId>('launch-without-consent'), name: 'cua',
    arguments: JSON.stringify({ method: 'launchApp', params: { appHandle: 'unselected-app' } }),
  }] })
  expect(deniedLaunch.results[0]!.result.isError).toBe(true)
  expect(JSON.stringify(deniedLaunch.results[0]!.result.content)).toContain('APP_ACCESS_REQUIRED')
  expect(native.request).toHaveBeenCalledTimes(requestsBeforeLaunch)
  await fiber.dispose()
  expect(ctx.tools.get('cua', agent)).toBeUndefined()
})

it.each(['USER_ACTIVE', 'DESKTOP_QUEUE_TIMEOUT', 'INPUT_GAP_TIMEOUT'])(
  'preserves %s without a second Host dispatch or an extra activity reminder', async (code) => {
    const { ctx, call, step } = await setup(true, 'off')
    await ctx.use(UserQuestions)
    ctx.on('user-questions/request', async () => ({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }))
    native.request.mockResolvedValueOnce({ appHandle: 'editor', name: 'Editor', running: true,
      authorization: { id: 'a'.repeat(64), name: 'Editor' } })
    await call({ method: 'getApp', params: { selector: 'Editor' } })
    native.request.mockClear().mockRejectedValueOnce(new NativeError(code, 'This action was not performed.'))
    expect(await call({ method: 'show', params: { appHandle: 'editor', windowId: '7' } })).toMatchObject({
      isError: true, error: { info: { name: 'NativeError', code } },
    })
    expect(native.request).toHaveBeenCalledTimes(1)
    native.request.mockClear()
    expect(await step()).toMatchObject({ messages: [] })
    expect(native.request).not.toHaveBeenCalled()
  })

async function selectEditor(f: Awaited<ReturnType<typeof setup>>) {
  await f.ctx.use(UserQuestions)
  f.ctx.on('user-questions/request', async () => ({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }))
  native.request.mockResolvedValueOnce({ appHandle: 'app-one', name: 'Editor', running: true,
    authorization: { id: 'a'.repeat(64), name: 'Editor' } })
  expect((await f.call({ method: 'getApp', params: { selector: 'Editor' } })).isError).toBe(false)
}

it('lets unrelated tools run without starting a native watch reader', async () => {
  const { ctx, agent, step } = await setup(false)
  ctx.tools.register({ name: 'watch-test-status', description: 'Return fixture status', parameters: {},
    output: { schema: { type: 'string' }, render: () => [] }, async execute() { return 'ok' } })
  const batch = await ctx.tools.execute({ agent, signal: new AbortController().signal,
    calls: [{ type: 'tool-call', id: brandString<ToolCallId>('other'), name: 'watch-test-status', arguments: '{}' }] })
  expect(batch.results[0]?.result.value).toBe('ok')
  expect(await step()).toMatchObject({ messages: [] })
  expect(native.connect).not.toHaveBeenCalled()
})

it.each([30_000, 'off'] as const)('simulates user input across Sessions of the enabled provider with watches %s', async (history) => {
  const f = await setup(false, history, true)
  await selectEditor(f)
  expect(native.connect.mock.calls.at(-1)?.[0]).toMatchObject({ simulateUserInput: true })
  const peer = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-windows-loader-peer') })
  const batch = await f.ctx.tools.execute({ agent: peer.agent, signal: new AbortController().signal,
    calls: [{ type: 'tool-call', id: brandString<ToolCallId>('peer'), name: 'cua', arguments: '{"method":"listApps","params":{}}' }] })
  expect(batch.results[0]?.result.isError).toBe(false)
  expect(native.connect.mock.calls.map(([options]) => options.simulateUserInput)).toEqual([true, true])
})

it('skips activity collection on a connection with watches off', async () => {
  const f = await setup(false, 'off')
  await selectEditor(f)
  expect(native.connect.mock.calls[0]?.[0]).not.toHaveProperty('simulateUserInput')
  native.request.mockResolvedValueOnce({ dispatched: true })
  await f.call({ method: 'show', params: { appHandle: 'app-one', windowId: '4' } })
  native.request.mockClear()
  expect(await f.step()).toMatchObject({ messages: [] })
  expect(native.request).not.toHaveBeenCalled()
})

it.each([['agent', 'Another agent'], ['external-input', 'A user or an automated program']] as const)(
  'keeps the single-window wording for repeated %s hits', async (source, actor) => {
    const f = await setup(false)
    await selectEditor(f)
    native.request.mockResolvedValueOnce({ appHandle: 'app-one', windowId: '7', snapshotId: 's', tree: '', windows: [], truncated: false })
    await f.call({ method: 'getState', params: { appHandle: 'app-one', windowId: '7' } })
    f.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const hit = { appHandle: 'app-one', windowId: '7', source }
    native.request.mockResolvedValueOnce([hit, hit])
    expect(await f.step()).toMatchObject({ messages: [{ source: { kind: 'cua-activity' }, content: [{ type: 'text',
      text: `<system-reminder>\n${actor} interacted with window 7. Check its current state before acting on an earlier observation.\n</system-reminder>`,
    }] }] })
    expect(await f.step()).toMatchObject({ messages: [] })
  },
)

it('groups authorized windows once per source in a single model message', async () => {
  const f = await setup(false)
  await selectEditor(f)
  native.request.mockResolvedValueOnce({ appHandle: 'app-one', windowId: '7', snapshotId: 's', tree: '', windows: [], truncated: false })
  await f.call({ method: 'getState', params: { appHandle: 'app-one', windowId: '7' } })
  const hit = (source: 'agent' | 'external-input', windowId: string, appHandle = 'app-one') => ({ source, windowId, appHandle })
  native.request.mockResolvedValueOnce([
    hit('agent', '9'), hit('external-input', '8'), hit('external-input', '7'), hit('agent', '7'),
    hit('agent', '9'), hit('external-input', '7'), hit('agent', '8', 'unselected'),
  ])
  expect(await f.step()).toMatchObject({ messages: [{ source: { kind: 'cua-activity' }, content: [{ type: 'text', text: [
    '<system-reminder>',
    'A user or an automated program interacted with windows 7 and 8.',
    'Another agent interacted with windows 7 and 9.',
    'Recheck any listed window before relying on an earlier observation.',
    '</system-reminder>',
  ].join('\n') }] }] })
  native.request.mockResolvedValueOnce([hit('agent', '10'), hit('agent', '7'), hit('agent', '2')])
  expect(await f.step()).toMatchObject({ messages: [{ content: [{ text: [
    '<system-reminder>',
    'Another agent interacted with windows 2, 7, and 10.',
    'Recheck any listed window before relying on an earlier observation.',
    '</system-reminder>',
  ].join('\n') }] }] })
  native.request.mockResolvedValueOnce([hit('agent', '7', 'unselected')])
  expect(await f.step()).toMatchObject({ messages: [] })
})

it('keeps an unrelated authorized read out of another provider’s notice collector', async () => {
  const f = await setup(false)
  const other = new Context()
  onTestFinished(() => other.fiber.dispose())
  const config = WindowsProvider.Config({})
  const runtime = new WindowsNativeRuntime(f.ctx, 25, 'pipe')
  const collector = watchWindowActivity(other, config, runtime)
  const client = new NativeClient(f.ctx, { ...config, helperPath: 'test', cwd: process.cwd() },
    (_host, bounds) => runtime.connect({ ...bounds, inputGap: config.inputGap }))
  onTestFinished(() => client.dispose())
  const readCached = vi.fn()
  collector.windowRead!({ agent: f.agent, windowId: '7', appHandle: StateResult.shape.appHandle.parse('other'),
    client, access: { readCached } })({})
  expect(await other.waterfall('agent/pre-step', { agent: f.agent, messages: [], turn: 1, step: 1,
    modelSelection: { provider: 'test', model: 'test' }, signal: new AbortController().signal },
  async () => ({ kind: 'enter' as const, messages: [] })) ).toMatchObject({ messages: [] })
  expect(readCached).not.toHaveBeenCalled()
})

it('collects a keyboard-only watch once after a cancelled step and checks the live application grant', async () => {
  const f = await setup(false)
  await selectEditor(f)
  native.request.mockResolvedValueOnce({ dispatched: true })
  await f.call({ method: 'typeText', params: { appHandle: 'app-one', windowId: '8', text: 'a' } })
  const controller = new AbortController()
  native.request.mockImplementationOnce(async () => {
    controller.abort()
    return [{ appHandle: 'app-one', windowId: '8', source: 'agent' }]
  })
  expect(await f.step(controller.signal)).toMatchObject({ messages: [] })
  native.request.mockResolvedValueOnce([{ appHandle: 'app-one', windowId: '8', source: 'agent' },
    { appHandle: 'app-one', windowId: '8', source: 'external-input' }])
  expect(await f.step()).toMatchObject({ messages: [{ content: [{ text: [
    '<system-reminder>',
    'A user or an automated program interacted with window 8.',
    'Another agent interacted with window 8.',
    'Recheck any listed window before relying on an earlier observation.',
    '</system-reminder>',
  ].join('\n') }] }] })
  const take = native.request.mock.calls.find(([method]) => method === 'takeWindowActivity')
  expect(take?.[1].readKey).toEqual(expect.any(String))
  expect(take?.[2]).toBeInstanceOf(AbortSignal)
  expect(await f.step()).toMatchObject({ messages: [] })
})

it('waits for the activity owner channel to acknowledge closure during Agent disposal', async () => {
  const f = await setup(false)
  const transport = fixtureChannel()
  native.connect.mockReturnValueOnce(transport)
  await f.call({ method: 'getCapabilities', params: {} })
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
  const f = await setup(false)
  await selectEditor(f)
  native.request.mockResolvedValueOnce({ dispatched: true })
  await f.call({ method: 'typeText', params: { appHandle: 'app-one', windowId: '8', text: 'a' } })
  const rows = ['unselected', 'app-one'].map((appHandle, i) => ({ appHandle, windowId: String(i + 1), source: 'agent' }))
  const stop = new AbortController()
  native.request.mockResolvedValueOnce(rows).mockImplementationOnce(async () => { stop.abort(); return [] })
  expect(await f.step(stop.signal)).toMatchObject({ messages: [] })
  const delivered = JSON.stringify(await f.step())
  expect(delivered).toContain('interacted with window 2.')
  expect(delivered).not.toContain('interacted with window 1.')
  native.request.mockRejectedValueOnce(new NativeError('NATIVE_BUSY', 'fixture busy'))
  expect(await f.step()).toMatchObject({ messages: [] })
  const started: PromiseWithResolvers<void> = Promise.withResolvers()
  native.request.mockImplementationOnce((_method, _params, signal) => new Promise((_resolve, reject) => {
    started.resolve()
    signal.addEventListener('abort', () => { reject(new Error('Activity query cancelled')) }, { once: true })
  }))
  const checking = f.step()
  await started.promise
  await f.fiber.dispose()
  expect(await checking).toMatchObject({ messages: [] })
})
