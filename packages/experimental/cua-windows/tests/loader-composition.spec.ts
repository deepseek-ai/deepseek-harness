/** Windows provider registration through the Loader without an interactive desktop. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { CuaOperation } from '@deepseek-ai/dsh-cua/api'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import { NativeError, type NativeClient } from '@deepseek-ai/dsh-cua/native-client'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as WindowsProvider from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const native = vi.hoisted(() => ({ request: vi.fn<NativeClient['request']>(),
  cleanup: vi.fn<NativeClient['requestCleanup']>(), clients: [] as { disposed: boolean }[],
}))
vi.mock('@deepseek-ai/dsh-cua/native-client', async original => ({
  ...await original<typeof import('@deepseek-ai/dsh-cua/native-client')>(),
  NativeClient: class {
    constructor() { native.clients.push(this) }
    disposed = false
    request = native.request
    requestCleanup = native.cleanup
    async dispose() { this.disposed = true }
  },
}))

// The provider uses the normal Windows setup path; the mock NativeClient never opens a desktop connection.
vi.mock('../src/windows-host.ts', async original => ({
  ...await original<typeof import('../src/windows-host.ts')>(), windowsHost: () => 'windows',
}))

async function setup(allow: boolean, history: number | 'off' = 60_000) {
  native.request.mockReset()
  native.cleanup.mockReset().mockResolvedValue({})
  native.clients.length = 0
  const directory = await mkdtemp(join(tmpdir(), 'dsh-cua-windows-loader-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) }
  })
  const configPath = join(directory, 'provider.yml')
  const profile = await readFile(new URL('./fixtures/provider.yml', import.meta.url), 'utf8')
  await writeFile(configPath, profile + `    recentActivityWindowMs: ${history}\n` + (allow ? '    blockSystemInput: false\n' : ''))
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(ComputerUseRegistry)
  await ctx.plugin(SubprocessLocal)
  ctx.baseUrl = `${pathToFileURL(directory).href}/`
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, { include: Include, 'windows-provider': WindowsProvider })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  const entry = [...ctx.loader.entries()].find(entry => entry.options.id === 'windows-provider')
  if (!entry?.fiber) throw new Error('Loader did not activate the Windows provider')
  await entry.fiber.await()
  const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>('cua-windows-loader') })
  let sequence = 0
  const call = async (request: CuaOperation, signal = new AbortController().signal) => {
    const batch = await ctx.tools.execute({ agent, signal,
      calls: [{ type: 'tool-call', id: brandString<ToolCallId>(`windows-input-${++sequence}`), name: 'cua', arguments: JSON.stringify(request) }] })
    return batch.results[0]!.result
  }
  const step = (signal = new AbortController().signal) => ctx.waterfall('agent/pre-step', {
    agent, messages: [], turn: 1, step: 2, modelSelection: { provider: 'test', model: 'test' }, signal,
  }, async () => ({ kind: 'enter' as const, messages: [] }))
  return { ctx, agent, fiber: entry.fiber, call, step }
}

it.each([false, true])('shows and dispatches explicit Windows system input only when allowed=%s', async (allow) => {
  const { ctx, agent, call } = await setup(allow)
  expect(ctx.tools.get('cua', agent)).toBeDefined()
  const prompt = await ctx.systemPrompt.assemble({ scope: agent })
  const promptText = prompt.sections.find(section => section.name === 'computer-use:dsh-cua')?.text
  if (promptText === undefined) throw new Error('Windows CUA prompt section is missing')
  expect(promptText).toContain('Windows:')
  expect(promptText.includes('You can request system input.')).toBe(allow)
  expect(promptText.includes('You cannot request system input.')).toBe(!allow)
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

  await ctx.plugin(UserQuestions)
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
  expect(native.request).toHaveBeenCalledExactlyOnceWith('pressKey', key, expect.any(AbortSignal), expect.any(String))
  expect(ask).not.toHaveBeenCalled()
  native.request.mockClear()
  if (allow) {
    const params = { ...key, useSystemInput: true }
    expect((await call({ method: 'pressKey', params })).isError).toBe(false)
    expect(ask.mock.calls.map(([request]) => request.questions[0]?.id)).toEqual(['cua-system-input'])
    expect(native.request).toHaveBeenCalledExactlyOnceWith('pressKey', params, expect.any(AbortSignal), expect.any(String))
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
    { query: 'Editor', maxAppMatches: 20 }, expect.any(AbortSignal), callId)
  for (const query of ['', null]) {
    native.request.mockResolvedValueOnce(apps)
    const allCallId = brandString<ToolCallId>(query === null ? 'all-apps-null' : 'all-apps-empty')
    const all = await ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{
      type: 'tool-call', id: allCallId, name: 'cua', arguments: JSON.stringify({ method: 'findApps', params: { query } }),
    }] })
    expect(all.results[0]!.result.isError).toBe(false)
    expect(all.results[0]!.result.value).toEqual(apps)
    expect(native.request).toHaveBeenLastCalledWith('findApps', { query, maxAppMatches: 20 }, expect.any(AbortSignal), allCallId)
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

it.each([60_000, 'off'] as const)('reports only observed-window activity when history is %s', async (history) => {
  const { ctx, call, step } = await setup(false, history)
  native.request.mockResolvedValueOnce({ sessionLocked: false })
  await call({ method: 'getCapabilities', params: {} })
  native.request.mockClear()
  expect(await step()).toMatchObject({ messages: [] })
  expect(native.request).not.toHaveBeenCalled()
  await ctx.plugin(UserQuestions)
  ctx.on('user-questions/request', async () => ({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }))
  native.request.mockResolvedValueOnce({ appHandle: 'editor', name: 'Editor', running: true,
    authorization: { id: 'a'.repeat(64), name: 'Editor' } })
  await call({ method: 'getApp', params: { selector: 'Editor' } })
  native.request.mockResolvedValueOnce({ appHandle: 'editor', windowId: '7', activityObservedAt: '1',
    snapshotId: 's', tree: '', windows: [], truncated: false })
  expect((await call({ method: 'getState', params: { appHandle: 'editor', windowId: '7' } })).isError).toBe(false)
  native.request.mockClear().mockResolvedValueOnce([
    { windowId: '7', source: 'agent', ageSeconds: 8 }, { windowId: '7', source: 'external-input', ageSeconds: 4 },
  ])
  const notice = await step()
  if (history === 'off') {
    expect(notice).toMatchObject({ messages: [] })
    expect(native.request).not.toHaveBeenCalled()
  } else {
    expect(notice).toMatchObject({ messages: [{ source: { kind: 'cua-activity' }, content: [{ type: 'text',
      text: '<system-reminder>\nActivity from another agent was last detected on window 7, 8 seconds ago.\nActivity from a user or an automated program was last detected on window 7, 4 seconds ago.\nYour actions may have been influenced.\n</system-reminder>',
    }] }] })
    expect(native.request).toHaveBeenCalledExactlyOnceWith('takeWindowActivity', { appHandle: 'editor', observations: { '7': '1' } }, expect.any(AbortSignal))
    native.request.mockResolvedValueOnce([])
    expect(await step()).toMatchObject({ messages: [] })
  }
})

it.each(['USER_ACTIVE', 'DESKTOP_QUEUE_TIMEOUT', 'INPUT_GAP_TIMEOUT'])(
  'preserves %s without a second Host dispatch or an extra activity reminder', async (code) => {
    const { ctx, call, step } = await setup(true, 'off')
    await ctx.plugin(UserQuestions)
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

it('discards unrequested windows and cancelled or retired observations', async () => {
  const { ctx, agent, call, step } = await setup(false)
  await ctx.plugin(UserQuestions)
  ctx.on('user-questions/request', async () => ({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }))
  native.request.mockResolvedValueOnce({ appHandle: 'editor', name: 'Editor', running: true,
    authorization: { id: 'a'.repeat(64), name: 'Editor' } })
  await call({ method: 'getApp', params: { selector: 'Editor' } })
  native.request.mockResolvedValueOnce({ appHandle: 'editor', windowId: '7', activityObservedAt: '1',
    snapshotId: 's', tree: '', windows: [], truncated: false })
  await call({ method: 'getState', params: { appHandle: 'editor', windowId: '7' } })
  native.request.mockResolvedValueOnce([{ windowId: '8', source: 'agent', ageSeconds: 1 }])
  expect(await step()).toMatchObject({ messages: [] })
  const stop = new AbortController()
  native.request.mockImplementationOnce(async () => { stop.abort(); throw stop.signal.reason })
  expect(await step(stop.signal)).toMatchObject({ messages: [] })
  native.request.mockImplementationOnce(async () => {
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    return [{ windowId: '7', source: 'agent', ageSeconds: 1 }]
  })
  expect(await step()).toMatchObject({ messages: [] })
})

it('keeps the newest completed read on each connection and clears observations at turn end', async () => {
  const { ctx, agent, call, step } = await setup(false)
  await ctx.plugin(UserQuestions)
  ctx.on('user-questions/request', async () => ({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }))
  const select = async () => {
    native.request.mockResolvedValueOnce({ appHandle: 'editor', name: 'Editor', running: true,
      authorization: { id: 'a'.repeat(64), name: 'Editor' } })
    expect((await call({ method: 'getApp', params: { selector: 'Editor' } })).isError).toBe(false)
  }
  const read = async (windowId: string, receipt?: string) => {
    native.request.mockResolvedValueOnce({ appHandle: 'editor', windowId, ...receipt !== undefined && { activityObservedAt: receipt },
      snapshotId: 's', tree: '', windows: [], truncated: false })
    expect((await call({ method: 'getState', params: { appHandle: 'editor', windowId } })).isError).toBe(false)
  }
  await select()
  await read('7')
  native.request.mockClear()
  expect(await step()).toMatchObject({ messages: [] })
  expect(native.request).not.toHaveBeenCalled()
  await read('7', '100')
  await read('7', '101')
  await read('7', '99')
  await read('8', '102')
  native.request.mockResolvedValueOnce([
    { windowId: '7', source: 'agent', ageSeconds: 1 }, { windowId: '8', source: 'external-input', ageSeconds: 0 },
  ])
  const notice = JSON.stringify(await step())
  expect(notice).toContain('window 7, 1 second ago.')
  expect(notice).toContain('window 8, less than a second ago.')
  expect(native.request).toHaveBeenLastCalledWith('takeWindowActivity', {
    appHandle: 'editor', observations: { '7': '101', '8': '102' },
  }, expect.any(AbortSignal))
  native.clients.at(-1)!.disposed = true
  native.request.mockClear()
  expect(await step()).toMatchObject({ messages: [] })
  expect(native.request).not.toHaveBeenCalled()
  await select()
  await read('7', '200')
  native.request.mockResolvedValueOnce([])
  await step()
  expect(native.request).toHaveBeenLastCalledWith('takeWindowActivity', {
    appHandle: 'editor', observations: { '7': '200' },
  }, expect.any(AbortSignal))
  native.cleanup.mockRejectedValueOnce(new Error('fixture connection closed'))
  const warn = vi.spyOn(ctx.logger, 'warn')
  agent.session.append('turn/start', { turn: 1 })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(native.cleanup).toHaveBeenCalledWith('clearWindowActivity', {})
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('Could not clear window activity at turn end: %s', expect.any(Error)) })
  native.request.mockClear()
  expect(await step()).toMatchObject({ messages: [] })
  expect(native.request).not.toHaveBeenCalled()
  await read('7', '300')
  native.clients.at(-1)!.disposed = true
  native.cleanup.mockClear()
  agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  expect(native.cleanup).not.toHaveBeenCalled()
})
