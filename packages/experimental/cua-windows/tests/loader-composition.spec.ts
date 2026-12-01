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

const native = vi.hoisted(() => ({ request: vi.fn<NativeClient['request']>() }))
vi.mock('@deepseek-ai/dsh-cua/native-client', async original => ({
  ...await original<typeof import('@deepseek-ai/dsh-cua/native-client')>(),
  NativeClient: class {
    disposed = false
    request = native.request
    requestCleanup = vi.fn().mockResolvedValue({})
    async dispose() { this.disposed = true }
  },
}))

// The provider uses the normal Windows setup path; the mock NativeClient never opens a desktop connection.
vi.mock('../src/windows-host.ts', async original => ({
  ...await original<typeof import('../src/windows-host.ts')>(), windowsHost: () => 'windows',
}))

async function setup(allow: boolean, history: number | 'off' = 60_000) {
  native.request.mockReset()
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

it.each([60_000, 'off'] as const)('delivers desktop input and definite refusals at the next accepted step (history %s)', async (history) => {
  const { ctx, call, step } = await setup(false, history)
  native.request.mockResolvedValueOnce({ sessionLocked: false })
  expect((await call({ method: 'getCapabilities', params: {} })).isError).toBe(false)
  if (history !== 'off') native.request.mockResolvedValueOnce({ ageSeconds: 4 })
  const notice = await step()
  if (history === 'off') expect(notice).toMatchObject({ messages: [] })
  else expect(notice).toMatchObject({ messages: [{ source: { kind: 'cua-activity' }, content: [{
    type: 'text', text: '<system-reminder>\nInput was detected on this Windows PC 4 seconds ago.\n</system-reminder>',
  }] }] })
  expect(await step()).toMatchObject({ messages: [] })

  await ctx.plugin(UserQuestions)
  ctx.on('user-questions/request', async () => ({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }))
  native.request.mockResolvedValueOnce({ appHandle: 'app', name: 'Editor', running: true,
    authorization: { id: 'a'.repeat(64), name: 'Editor' } })
  expect((await call({ method: 'getApp', params: { selector: 'Editor' } })).isError).toBe(false)
  const busy = new NativeError('USER_ACTIVE', 'The user is operating this PC. This action was not executed.')
  native.request.mockRejectedValueOnce(busy).mockRejectedValueOnce(busy)
  expect(await call({ method: 'activate', params: { appHandle: 'app' } })).toMatchObject({
    isError: true, error: { info: { name: 'NativeError', code: 'USER_ACTIVE' } },
  })
  if (history !== 'off') native.request.mockResolvedValueOnce({})
  expect(await step()).toMatchObject({ messages: [{ source: { kind: 'cua-activity' }, content: [{
    type: 'text', text: '<system-reminder>\nThe user is operating this PC. The requested action was not executed.\n</system-reminder>',
  }] }] })
  expect(await step()).toMatchObject({ messages: [] })
})

it('retries an idle target once and stops a cancelled wait before reissuing it', async () => {
  const { ctx, call } = await setup(true, 'off')
  await ctx.plugin(UserQuestions)
  ctx.on('user-questions/request', async () => ({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }))
  native.request.mockResolvedValueOnce({ appHandle: 'editor', name: 'Editor', running: true,
    authorization: { id: 'a'.repeat(64), name: 'Editor' } })
  expect((await call({ method: 'getApp', params: { selector: 'Editor' } })).isError).toBe(false)
  const show = { method: 'show', params: { appHandle: 'editor', windowId: '7' } } as const
  const busy = new NativeError('USER_ACTIVE', 'Desktop input is recent')
  native.request.mockClear().mockRejectedValueOnce(busy).mockResolvedValueOnce({ dispatched: true, windowId: '7' })
  expect(await call(show)).toMatchObject({ isError: false, value: { dispatched: true } })
  expect(native.request.mock.calls.map(([method]) => method)).toEqual(['show', 'show'])

  const attempted = Promise.withResolvers<boolean>()
  native.request.mockClear().mockImplementationOnce(async () => { attempted.resolve(true); throw busy })
  const stop = new AbortController()
  const cancelled = call(show, stop.signal)
  await attempted.promise
  stop.abort()
  expect((await cancelled).isError).toBe(true)
  expect(native.request).toHaveBeenCalledTimes(1)

  native.request.mockClear().mockResolvedValueOnce({ dispatched: true })
  const release = { appHandle: 'editor', windowId: '7', mouseButton: 'left', direction: 'up', useSystemInput: true } as const
  expect((await call({ method: 'toggleMouse', params: release })).isError).toBe(false)
  expect(native.request).toHaveBeenCalledExactlyOnceWith('toggleMouse', release, expect.any(AbortSignal), expect.any(String))
})

it('reports a Windows peer independently of the desktop query and discards stale or misattributed input', async () => {
  const { ctx, agent, call, step } = await setup(false)
  await ctx.plugin(UserQuestions)
  ctx.on('user-questions/request', async () => ({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }))
  native.request.mockResolvedValueOnce({ appHandle: 'editor', name: 'Editor', running: true,
    authorization: { id: 'a'.repeat(64), name: 'Editor' } })
  await call({ method: 'getApp', params: { selector: 'Editor' } })
  const read = async () => {
    native.request.mockResolvedValueOnce({ appHandle: 'editor', windowId: '7', activityObservedAt: '1',
      snapshotId: 's', tree: '', windows: [], truncated: false })
    expect((await call({ method: 'getState', params: { appHandle: 'editor', windowId: '7' } })).isError).toBe(false)
  }
  await read()
  const peer = { windowId: '7', source: 'agent', ageSeconds: 1 }
  native.request.mockRejectedValueOnce(new Error('Desktop query failed')).mockResolvedValueOnce([peer])
  expect(JSON.stringify(await step())).toContain('another agent was last detected on window 7, 1 second ago')
  native.request.mockResolvedValueOnce([{ ...peer, source: 'external-input' }])
  expect(await step()).toMatchObject({ messages: [] })

  await read()
  const stop = new AbortController()
  native.request.mockImplementationOnce(async () => { stop.abort(); throw stop.signal.reason })
  expect(await step(stop.signal)).toMatchObject({ messages: [] })
  native.request.mockImplementationOnce(async () => {
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    return { ageSeconds: 4 }
  }).mockResolvedValueOnce([peer])
  expect(await step()).toMatchObject({ messages: [] })
  await read()
  native.request.mockImplementationOnce(async function(this: NativeClient) {
    await this.dispose()
    return {}
  })
  expect(await step()).toMatchObject({ messages: [] })
})
