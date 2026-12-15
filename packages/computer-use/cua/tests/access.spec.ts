/** Application decisions are checked at dispatch and revocation cancels owned work. */
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import NodeRuntime from '@deepseek-ai/dsh-ptc-runtime-node'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import type { SessionId } from '@deepseek-ai/dsh-session'
import UserQuestions, { type AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import { bindSubagentActivation } from '../../../subagent/subagent/tests/manager-internals.ts'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ApplicationAuthorizationResult, installCuaAccess } from '../src/access.ts'
import { ApplicationAccess } from '../src/application-access.ts'
import * as Cua from '../src/index.ts'
import type { CuaApplicationGrant } from '../src/access-types.ts'
import type { CuaAppHandle } from '../src/types.ts'
import { NativeClient, NativeError } from '../src/native-client.ts'
import { permissionFixture } from './permission-fixture.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const native = vi.hoisted(() => ({ instances: [] as Array<{
  disposed: boolean
  cleanupSettled: boolean
  request: ReturnType<typeof vi.fn<(method: string) => Promise<unknown>>>
  dispose: ReturnType<typeof vi.fn<() => Promise<void>>>
}> }))

vi.mock('../src/native-client.ts', async original => ({
  ...await original<typeof import('../src/native-client.ts')>(),
  NativeClient: class {
    disposed = false
    cleanupSettled = false
    private readonly failureListeners = new Set<() => void>()
    request = vi.fn(async (method: string) => method === 'openPermissionSettings' ? { opened: true }
      : method === 'applicationIcons' ? {} : { platform: 'darwin' as const, accessibility: false, screenRecording: false, helper: { pid: 9 }, parent: { pid: 8 } })
    onFailed(listener: () => void) {
      this.failureListeners.add(listener)
      return () => { this.failureListeners.delete(listener) }
    }
    invalidate() {
      if (this.disposed) return
      this.disposed = true
      const listeners = [...this.failureListeners]
      this.failureListeners.clear()
      for (const listener of listeners) listener()
    }
    dispose = vi.fn(async () => { this.invalidate(); this.cleanupSettled = true })
    constructor() { native.instances.push(this) }
  },
}))

const unusedConnector = () => { throw new Error('Mocked native client does not connect') }

const nativeConfig = { helperPath: '/fixture', cwd: '/', timeoutMs: 1000, connectTimeoutMs: 5000, screenshotTimeoutMs: 5000, axTimeoutMs: 100,
  maxRequestBytes: 4096, maxResponseBytes: 4096, graceMs: 100, textEventIntervalMs: 1, maxClickHoldMs: 5000 }
const executablePath = '/Applications/Fixture.app/Contents/MacOS/Fixture'
const identity = ApplicationAuthorizationResult.parse({ id: 'a'.repeat(64), name: 'Test application', executablePath })
const handle = 'fixture-app' as CuaAppHandle
const signal = new AbortController().signal

async function setup(choice = 'Allow for this session', options: {
  writable?: boolean
  questions?: boolean
  initial?: readonly CuaApplicationGrant[]
} = {}) {
  native.instances.length = 0
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(SubagentRuntime)
  if (options.questions !== false) await ctx.plugin(UserQuestions)
  const owner = await ctx.agents.create({ sessionId: brandString<SessionId>('cua-access-test') })
  const answer = vi.fn<() => Promise<AskUserQuestionAnswer>>(async () => ({ answers: [{ id: 'cua-app-access', selected: [choice] }] }))
  ctx.on('user-questions/request', answer)
  const permissions = permissionFixture(ctx, options.initial, options.writable)
  const access = installCuaAccess(ctx, { native: nativeConfig, createChannel: unusedConnector, store: permissions.store,
    permissionParameters: (method, permission, locale) => ({ method, permission, locale }) })
  const client = new NativeClient(ctx, nativeConfig, unusedConnector)
  return { ctx, owner, agent: owner.agent, answer, access, client, ...permissions }
}

it('requires another user decision after the permission page permits asking again', async () => {
  const f = await setup('Always deny')
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect((await f.ctx.cuaAccess.applications()).blockedApps).toHaveLength(1)
  await f.ctx.cuaAccess.retryApproval(identity.id)
  expect((await f.ctx.cuaAccess.applications()).blockedApps).toEqual([])
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })
  const retryClient = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, retryClient, handle, identity, signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
  await f.ctx.cuaAccess.revoke(identity.id)
  await f.ctx.cuaAccess.retryApproval(identity.id)
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
})

it('persists a reusable identity and clears it for new sessions without interrupting active ones', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  expect(f.grants()).toEqual([{ id: identity.id, name: identity.name, executablePath: identity.executablePath }])
  await f.ctx.cuaAccess.revoke(identity.id)
  expect(f.grants()).toEqual([])
  expect(f.client.disposed).toBe(false)
  await expect(f.access.run(f.client, handle, signal, async () => 'active')).resolves.toBe('active')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  const fresh = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-after-ask-again') })
  await f.access.select(fresh.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it('completes revoke without cancelling or waiting for in-flight native operations', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const entered = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<string>()
  onTestFinished(() => { release.resolve('done') })
  const pending = f.access.run(f.client, handle, signal, async (operationSignal) => {
    entered.resolve(operationSignal)
    return release.promise
  })
  const operationSignal = await entered.promise
  await f.ctx.cuaAccess.revoke(identity.id)
  expect(f.grants()).toEqual([])
  expect(operationSignal.aborted).toBe(false)
  expect(f.client.disposed).toBe(false)
  release.resolve('done')
  await expect(pending).resolves.toBe('done')
})

it('waits for native cancellation to finish during dispose', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const entered = Promise.withResolvers<AbortSignal>(), cancelled = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  onTestFinished(() => { release.resolve(undefined) })
  const pending = f.access.run(f.client, handle, signal, async (operationSignal) => {
    operationSignal.addEventListener('abort', () => { cancelled.resolve(undefined) }, { once: true })
    entered.resolve(operationSignal)
    await release.promise
  })
  const rejected = expect(pending).rejects.toThrow()
  const operationSignal = await entered.promise
  let finished = false
  const closing = f.access.dispose().then(() => { finished = true })
  try {
    await cancelled.promise
    await setImmediate()
    expect(operationSignal.aborted).toBe(true)
    expect(finished).toBe(false)
    release.resolve(undefined)
    await closing
    await rejected
    expect(finished).toBe(true)
  } finally {
    release.resolve(undefined)
    await Promise.all([closing, rejected])
  }
})

it('fails closed without a human answerer and never offers persistence without its owner', async () => {
  const f = await setup('Always allow', { writable: false, questions: false })
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_APPROVAL_UNAVAILABLE')
  await f.ctx.plugin(UserQuestions)
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.save).not.toHaveBeenCalled()
  expect((await f.ctx.cuaAccess.applications()).persistentAvailable).toBe(false)
})

it('projects task decisions, observes live config removal, and forgets a disposed task', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  expect((await f.ctx.cuaAccess.applications()).allowedApps).toHaveLength(1)
  await f.save([])
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REVOKED')
  await f.owner.dispose()
  f.access.forget(f.agent)
})

it('refuses to promise revocation of a saved decision without persistence', async () => {
  const f = await setup('Deny', { initial: [identity], writable: false })
  await expect(f.ctx.cuaAccess.revoke(identity.id)).rejects.toThrow('cannot be saved')
  expect(f.grants()).toEqual([identity])
})

it('reads the consented application behind a selected handle', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  expect(f.access.selectedApplication(f.client, handle)).toEqual(identity)
  expect(f.access.selectedApplication(f.client, 'unselected-app' as CuaAppHandle)).toBeUndefined()
})

it('checks native permissions without converting an OS request into a grant', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const before = (await f.ctx.cuaAccess.applications())
  expect(before).toEqual({ allowedApps: [], blockedApps: [], persistentAvailable: true })
  expect(await f.ctx.cuaAccess.systemStatus()).toMatchObject({ platform: 'darwin' as const, accessibility: false, screenRecording: false })
  expect(await f.ctx.cuaAccess.requestPermission('accessibility', 'en')).toMatchObject({ platform: 'darwin' as const, accessibility: false })
  await f.ctx.cuaAccess.openSettings('screenRecording', 'en')
  const transport = native.instances[1]!
  expect(transport.request).toHaveBeenCalledWith('requestPermission',
    { method: 'requestPermission', permission: 'accessibility', locale: 'en' }, expect.any(AbortSignal))
  expect(transport.request).toHaveBeenCalledWith('openPermissionSettings', { method: 'openPermissionSettings', permission: 'screenRecording', locale: 'en' }, expect.any(AbortSignal))
  transport.request.mockRejectedValueOnce(new Error('transport ended'))
  await expect(f.ctx.cuaAccess.systemStatus()).rejects.toThrow('transport ended')
  transport.disposed = true
  expect(await f.ctx.cuaAccess.systemStatus()).toMatchObject({ platform: 'darwin', screenRecording: false })
  expect(transport.dispose).toHaveBeenCalledOnce()
  await f.access.dispose()
  await expect(f.ctx.cuaAccess.systemStatus()).rejects.toThrow()
  await expect(f.ctx.cuaAccess.revoke(identity.id)).rejects.toThrow()
})

it('retires a control connection whose cleanup already settled during a failed request', async () => {
  const f = await setup()
  await f.ctx.cuaAccess.systemStatus()
  const control = native.instances.at(-1)!
  control.dispose.mockRejectedValue(new Error('stale close failure'))
  control.request.mockImplementationOnce(() => {
    control.disposed = true
    control.cleanupSettled = true
    return Promise.reject(new Error('operation and close failed'))
  })
  await expect(f.ctx.cuaAccess.systemStatus()).rejects.toThrow('operation and close failed')
  expect(await f.ctx.cuaAccess.systemStatus()).toMatchObject({ platform: 'darwin', accessibility: false })
  expect(control.dispose).not.toHaveBeenCalled()
})

it('does not open a replacement control connection after provider disposal begins', async () => {
  const f = await setup()
  await f.ctx.cuaAccess.systemStatus()
  const control = native.instances.at(-1)!
  control.disposed = true
  const released = Promise.withResolvers<undefined>(), entered = Promise.withResolvers<undefined>()
  onTestFinished(() => { released.resolve(undefined) })
  control.dispose.mockImplementationOnce(async () => { entered.resolve(undefined); await released.promise })
  const pending = f.ctx.cuaAccess.systemStatus()
  const rejected = expect(pending).rejects.toThrow()
  await entered.promise
  const count = native.instances.length
  const closing = f.access.dispose()
  released.resolve(undefined)
  await Promise.all([closing, rejected])
  expect(native.instances).toHaveLength(count)
})


it('isolates other tasks and applications while revoking and forgetting one decision', async () => {
  const f = await setup()
  const owner = await f.ctx.agents.create({ sessionId: brandString<SessionId>('another-cua-task') })
  const otherClient = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  const other = { ...identity, id: 'b'.repeat(64) as typeof identity.id }
  const otherHandle = 'other-app' as CuaAppHandle
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.access.select(f.agent, f.client, otherHandle, other, signal)
  await f.access.select(owner.agent, otherClient, otherHandle, other, signal)
  await f.ctx.cuaAccess.retryApproval(identity.id)
  const started: PromiseWithResolvers<void> = Promise.withResolvers()
  const release: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { release.resolve() })
  const continuing = f.access.run(otherClient, otherHandle, signal, async (operationSignal) => {
    started.resolve()
    await release.promise
    return !operationSignal.aborted
  })
  await started.promise
  await f.ctx.cuaAccess.revoke(identity.id)
  release.resolve()
  expect(await continuing).toBe(true)
  f.access.forget(f.agent)
  await expect(f.access.run(otherClient, otherHandle, signal, async () => 'still allowed')).resolves.toBe('still allowed')
  await owner.dispose()
})

it('removes a grant whose save is already pending when another task clears it without interrupting active sessions', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const owner = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-concurrent-save') })
  const client = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const release: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { release.resolve() })
  const save = f.save.getMockImplementation()!
  f.save.mockImplementationOnce(async (...args) => { entered.resolve(); await release.promise; await save(...args) })
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Always allow'] }] })
  const selection = f.access.select(owner.agent, client, handle, identity, signal)
  const settledSelection = Promise.allSettled([selection])
  await entered.promise
  const cleared = f.ctx.cuaAccess.revoke(identity.id)
  release.resolve()
  await cleared
  await settledSelection
  expect(f.grants()).toEqual([])
  expect(f.save).toHaveBeenCalledTimes(2)
  expect(client.disposed).toBe(false)
  expect(f.client.disposed).toBe(false)
  await expect(f.access.run(client, handle, signal, async () => 'active')).resolves.toBe('active')
  const fresh = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-concurrent-save-fresh') })
  await f.access.select(fresh.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal)
  expect(f.answer).toHaveBeenCalledTimes(3)
})

it('keeps revoked helper handles invalid after Always deny and retryApproval', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  f.ctx.emit('cua/operation-submit', { sessionId: f.agent.id, method: 'launchApp',
    target: { appId: identity.id, appName: identity.name }, finished: Promise.resolve({}) })
  const panel = f.ctx.cuaAccess.sessionApps(f.agent.id, signal)[Symbol.asyncIterator]()
  onTestFinished(async () => { await panel.return?.() })
  expect((await panel.next()).value).toMatchObject([{ status: 'done' }])
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-deny-then-retry') })
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] })
  await expect(f.access.select(other.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal))
    .rejects.toThrow('APP_ACCESS_DENIED')
  expect((await panel.next()).value).toMatchObject([{ status: 'inactive' }])
  expect(f.client.disposed).toBe(true)
  await f.ctx.cuaAccess.retryApproval(identity.id)
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('NATIVE_CLOSED')
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  const replacementHandle = 'replacement-app' as CuaAppHandle
  await f.access.select(f.agent, replacement, replacementHandle, identity, signal)
  const oldDispatch = vi.fn(async () => 'stale window')
  await expect(f.access.run(f.client, handle, signal, oldDispatch)).rejects.toThrow('APP_ACCESS_REQUIRED')
  expect(oldDispatch).not.toHaveBeenCalled()
  await expect(f.access.run(replacement, replacementHandle, signal, async () => 'fresh window')).resolves.toBe('fresh window')
})

it('projects restored persistent grants without showing the same application as blocked', async () => {
  const f = await setup('Deny')
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  await f.save([identity])
  expect((await f.ctx.cuaAccess.applications()).blockedApps).toEqual([])
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, replacement, handle, identity, signal)
  expect((await f.ctx.cuaAccess.applications()).allowedApps).toEqual([identity])
  expect(f.answer).toHaveBeenCalledOnce()
})

it('clears a saved grant without stopping active helpers', async () => {
  const f = await setup('Always allow')
  const dispose = vi.spyOn(f.client, 'dispose')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.ctx.cuaAccess.revoke(identity.id)
  expect(f.grants()).toEqual([])
  expect(dispose).not.toHaveBeenCalled()
  expect(f.client.disposed).toBe(false)
  await expect(f.access.run(f.client, handle, signal, async () => 'still active')).resolves.toBe('still active')
})

it('rejects an answer for a helper that exits while the human question is pending', async () => {
  const f = await setup()
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] }) })
  f.answer.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  const selected = f.access.select(f.agent, f.client, handle, identity, signal)
  const rejected = expect(selected).rejects.toThrow('NATIVE_CLOSED')
  await entered.promise
  f.client.invalidate()
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })
  await rejected
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, replacement, handle, identity, signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it('keeps other session grants after Always deny while requiring fresh native handles', async () => {
  const f = await setup()
  const other = { ...identity, id: 'b'.repeat(64) as typeof identity.id }
  const otherHandle = 'other-application' as CuaAppHandle
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.access.select(f.agent, f.client, otherHandle, other, signal)
  const denier = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-other-grant-denier') })
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] })
  await expect(f.access.select(denier.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal))
    .rejects.toThrow('APP_ACCESS_DENIED')
  await expect(f.access.run(f.client, otherHandle, signal, async () => 'old handle')).rejects.toThrow('NATIVE_CLOSED')
  const state = (await f.ctx.cuaAccess.applications())
  expect(state.blockedApps).toHaveLength(1)
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, replacement, otherHandle, other, signal)
  await expect(f.access.run(replacement, otherHandle, signal, async () => 'new handle')).resolves.toBe('new handle')
  expect(f.answer).toHaveBeenCalledTimes(3)
})

it('does not let a stale revoked task invalidate another task after a saved grant is restored', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.save([])
  await f.save([identity])
  const owner = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-restored-grant') })
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(owner.agent, replacement, handle, identity, signal)
  await expect(f.access.run(f.client, handle, signal, async () => 'stale')).rejects.toThrow('APP_ACCESS_REVOKED')
  expect(replacement.disposed).toBe(false)
  await expect(f.access.run(replacement, handle, signal, async () => 'restored')).resolves.toBe('restored')
})

it('offers fixed approval actions with native metadata while keeping icons out of saved grants', async () => {
  const f = await setup('Always allow')
  const ask = vi.spyOn(f.ctx.userQuestions, 'ask')
  const icon = 'data:image/png;base64,aWNvbg=='
  await f.access.select(f.agent, f.client, handle, identity, signal, icon)
  expect(ask.mock.calls[0]?.[0].questions[0]?.intent).toMatchObject({
    kind: 'approval', approve: 'Allow for this session', reject: 'Deny',
    remember: { approve: 'Always allow', reject: 'Always deny' },
    subject: { name: identity.name, icon },
  })
  expect(f.grants()).toEqual([{ id: identity.id, name: identity.name, executablePath: identity.executablePath }])
})

it('reads application decisions without native work and retrieves icons separately', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  expect((await f.ctx.cuaAccess.applications()).allowedApps).toEqual(f.grants())
  expect(native.instances).toHaveLength(1)
  await f.ctx.cuaAccess.systemStatus()
  const control = native.instances.at(-1)!
  const pending = Promise.withResolvers<Record<string, string>>()
  onTestFinished(() => { pending.resolve({}) })
  control.request.mockReturnValueOnce(pending.promise)
  const icons = f.ctx.cuaAccess.applicationIcons()
  expect((await f.ctx.cuaAccess.applications()).allowedApps).toEqual(f.grants())
  pending.resolve({ [executablePath]: 'data:image/png;base64,aWNvbg==' })
  expect(await icons).toEqual({ [executablePath]: 'data:image/png;base64,aWNvbg==' })
  expect(f.grants()[0]).not.toHaveProperty('icon')
})

it('skips native icon work for an empty application list and propagates icon failures independently', async () => {
  const f = await setup()
  expect(await f.ctx.cuaAccess.applicationIcons()).toEqual({})
  expect(native.instances).toHaveLength(1)
  await f.access.select(f.agent, f.client, handle, identity, signal)
  expect(await f.ctx.cuaAccess.applicationIcons()).toEqual({})
  expect(native.instances).toHaveLength(1)
  await f.save([{ id: identity.id, name: identity.name, executablePath: identity.executablePath }])
  await f.ctx.cuaAccess.systemStatus()
  native.instances.at(-1)!.request.mockRejectedValueOnce(new Error('icons unavailable'))
  await expect(f.ctx.cuaAccess.applicationIcons()).rejects.toThrow('icons unavailable')
  expect((await f.ctx.cuaAccess.applications()).allowedApps).toHaveLength(1)
  expect(await f.ctx.cuaAccess.systemStatus()).toMatchObject({ platform: 'darwin', accessibility: false })
})

it('loads a saved Shell icon without requiring an executable path', async () => {
  const f = await setup('Always allow'), iconPath = 'shell:AppsFolder\\Package!App'
  await f.save([{ id: identity.id, name: identity.name, iconPath }])
  await f.ctx.cuaAccess.systemStatus()
  const control = native.instances.at(-1)!
  control.request.mockResolvedValueOnce({ [iconPath]: 'data:image/png;base64,aWNvbg==' })
  expect(await f.ctx.cuaAccess.applicationIcons()).toEqual({ [iconPath]: 'data:image/png;base64,aWNvbg==' })
  expect(control.request).toHaveBeenLastCalledWith('applicationIcons', { paths: [iconPath] }, expect.any(AbortSignal))
})

it('keeps refused applications visible without an icon target', async () => {
  const f = await setup('Always deny')
  const application = { ...identity, name: 'Windows application', executablePath: 'C:\\App.exe' }
  await expect(f.access.select(f.agent, f.client, handle, application, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  const current = await f.ctx.cuaAccess.applications()
  expect(current.allowedApps).toEqual([])
  expect(current.blockedApps).toEqual([{ id: application.id, name: application.name, executablePath: application.executablePath }])
  expect(native.instances).toHaveLength(1)
  expect(native.instances[0]!.request).not.toHaveBeenCalled()
  await f.ctx.cuaAccess.retryApproval(application.id)
  expect((await f.ctx.cuaAccess.applications()).blockedApps).toEqual([])
  expect(f.answer).toHaveBeenCalledOnce()
})

it('publishes new Windows grants and revocations while icons are pending', async () => {
  const f = await setup('Always allow')
  const previous = { id: identity.id, name: 'Previous label', executablePath }
  const current = { ...identity, iconPath: executablePath }
  await f.save([previous])
  await f.ctx.cuaAccess.systemStatus()
  const control = native.instances.at(-1)!
  const pending = Promise.withResolvers<Record<string, string>>()
  onTestFinished(() => { pending.resolve({}) })
  control.request.mockReturnValueOnce(pending.promise)
  const icons = f.ctx.cuaAccess.applicationIcons()
  await vi.waitFor(() => { expect(control.request).toHaveBeenCalledWith('applicationIcons', { paths: [executablePath] }, expect.any(AbortSignal)) })
  await f.access.select(f.agent, f.client, handle, current, signal)
  expect(await f.ctx.cuaAccess.applications()).toMatchObject({
    allowedApps: [expect.objectContaining({ id: current.id, name: current.name, iconPath: current.iconPath })],
  })
  await f.ctx.cuaAccess.revoke(current.id)
  expect(await f.ctx.cuaAccess.applications()).toMatchObject({ allowedApps: [] })
  pending.resolve({ [executablePath]: 'data:image/png;base64,aWNvbg==' })
  expect(await icons).toEqual({ [executablePath]: 'data:image/png;base64,aWNvbg==' })
  expect(control.request).toHaveBeenCalledTimes(2)
  expect(control.request).toHaveBeenLastCalledWith('applicationIcons', { paths: [executablePath] }, expect.any(AbortSignal))
})

it('keeps a saved Windows app current when only its Shell icon target is available', async () => {
  const grant = { id: identity.id, name: identity.name, iconPath: 'shell:AppsFolder\\Package!App' }
  const f = await setup('Always allow', { initial: [grant] })
  await f.ctx.cuaAccess.systemStatus()
  const control = native.instances.at(-1)!
  control.request.mockResolvedValueOnce({ [grant.iconPath]: 'data:image/png;base64,aWNvbg==' })
  expect(await f.ctx.cuaAccess.applications()).toMatchObject({ allowedApps: [grant] })
  expect(await f.ctx.cuaAccess.applicationIcons()).toEqual({ [grant.iconPath]: 'data:image/png;base64,aWNvbg==' })
  expect(control.request).toHaveBeenCalledTimes(2)
  expect(control.request).toHaveBeenLastCalledWith('applicationIcons', { paths: [grant.iconPath] }, expect.any(AbortSignal))
  expect(f.answer).not.toHaveBeenCalled()
})

it('keeps pathless grants manageable without requesting their icons', async () => {
  const grant = { id: identity.id, name: identity.name }
  const f = await setup('Always allow', { initial: [grant] })
  expect((await f.ctx.cuaAccess.applications()).allowedApps).toEqual([grant])
  expect(await f.ctx.cuaAccess.applicationIcons()).toEqual({})
  expect(native.instances).toHaveLength(1)
  expect(native.instances[0]!.request).not.toHaveBeenCalled()
  await f.ctx.cuaAccess.revoke(identity.id)
  expect((await f.ctx.cuaAccess.applications()).allowedApps).toEqual([])
})

it('preserves captured launch metadata separately from the current helper parent', async () => {
  const f = await setup()
  await f.ctx.cuaAccess.systemStatus()
  const control = native.instances.at(-1)!
  const launchApplication = { name: 'Visual Studio Code', path: '/Applications/Visual Studio Code.app', icon: 'data:image/png;base64,aWNvbg==' }
  control.request.mockResolvedValueOnce({ platform: 'darwin' as const, accessibility: false, screenRecording: false,
    helper: { pid: 9 }, parent: { pid: 1, path: '/sbin/launchd' }, launchApplication })
  expect(await f.ctx.cuaAccess.systemStatus()).toEqual({ platform: 'darwin', accessibility: false, screenRecording: false,
    helper: { pid: 9 }, parent: { pid: 1, path: '/sbin/launchd' }, launchApplication })
})

it.each([
  ['helper', {}], ['parent', {}], ['helper', { pid: 0 }], ['parent', { pid: -1 }],
  ['helper', { pid: 1.5 }], ['parent', { pid: '1' }],
] as const)('rejects an invalid macOS %s PID from native permission diagnostics: %j', async (field, processInfo) => {
  const f = await setup()
  await f.ctx.cuaAccess.systemStatus()
  native.instances.at(-1)!.request.mockResolvedValueOnce({
    platform: 'darwin', accessibility: false, screenRecording: false, helper: { pid: 9 }, parent: { pid: 1 }, [field]: processInfo,
  })
  await expect(f.ctx.cuaAccess.systemStatus()).rejects.toMatchObject({ issues: [{ path: [field, 'pid'] }] })
})

it('omits the Windows helper PID while retaining its diagnostic name and path', async () => {
  const f = await setup()
  await f.ctx.cuaAccess.systemStatus()
  const status = { platform: 'windows', sessionLocked: null, captureAvailable: true, elevated: false }
  const helper = { name: 'dsh-cua-windows', path: 'C:/fixture/dsh-cua-windows.exe' }
  native.instances.at(-1)!.request.mockResolvedValueOnce({ ...status, helper: { ...helper, pid: 4 } })
  expect(await f.ctx.cuaAccess.systemStatus()).toEqual({ ...status, helper })
})

it('omits session-only grants from the permission page and retains their access after another session saves a grant', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const other = { ...identity, id: 'b'.repeat(64) as typeof identity.id, name: 'Another application', executablePath: '/Applications/Other.app' }
  await f.access.select(f.agent, f.client, 'other-application' as CuaAppHandle, other, signal)
  expect((await f.ctx.cuaAccess.applications())).toEqual({ allowedApps: [], blockedApps: [], persistentAvailable: true })
  const owner = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-always-allow') })
  const client = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Always allow'] }] })
  await f.access.select(owner.agent, client, handle, identity, signal)
  const state = (await f.ctx.cuaAccess.applications())
  expect(state.allowedApps.map(app => app.id)).toEqual([identity.id])
  expect(state.blockedApps).toEqual([])
  await expect(f.access.run(f.client, handle, signal, async () => 'still allowed')).resolves.toBe('still allowed')
})

it('refuses input-policy changes for a provider without explicit system input', async () => {
  const f = await setup()
  expect(f.ctx.cuaAccess.systemInputConfiguration()).toEqual({ blocked: null, writable: false })
  await expect(f.ctx.cuaAccess.setSystemInputBlocked(true)).rejects.toThrow('no editable provider entry')
})

it('reports preview and animation preferences as applicable only while a plugin declares itself', async () => {
  const f = await setup()
  expect(f.ctx.cuaAccess.previewAvailable()).toBe(false)
  expect(f.ctx.cuaAccess.animationsAvailable()).toBe(false)
  const entry = f.ctx.plugin(Cua)
  await entry
  const preference = f.ctx.get('cuaPreviewPreference')!
  const animation = f.ctx.get('cuaAnimationPreference')!
  expect(preference.blocked.get()).toBe(false)
  expect(animation.blocked.get()).toBe(false)
  expect(f.ctx.cuaAccess.previewAvailable()).toBe(false)
  expect(f.ctx.cuaAccess.animationsAvailable()).toBe(false)
  const first = preference.register(), second = preference.register()
  const anim = animation.register()
  expect(f.ctx.cuaAccess.previewAvailable()).toBe(true)
  expect(f.ctx.cuaAccess.animationsAvailable()).toBe(true)
  first()
  expect(f.ctx.cuaAccess.previewAvailable()).toBe(true)
  second()
  anim()
  expect(f.ctx.cuaAccess.previewAvailable()).toBe(false)
  expect(f.ctx.cuaAccess.animationsAvailable()).toBe(false)
  const preview = vi.fn(), animations = vi.fn(), input = vi.fn()
  onTestFinished(preference.onChange(preview))
  onTestFinished(animation.onChange(animations))
  onTestFinished(f.ctx.get('cuaInputPreference')!.onChange(input))
  entry.ctx.emit('loader/volatile-update', [['blockPreview']])
  expect([preview.mock.calls.length, animations.mock.calls.length, input.mock.calls.length]).toEqual([1, 0, 0])
  entry.ctx.emit('loader/volatile-update', [['blockAnimations']])
  expect([preview.mock.calls.length, animations.mock.calls.length, input.mock.calls.length]).toEqual([1, 1, 0])
  entry.ctx.emit('loader/volatile-update', [['blockSystemInput']])
  expect([preview.mock.calls.length, animations.mock.calls.length, input.mock.calls.length]).toEqual([1, 1, 1])
})

it.each([[{}, 1], [{ enabled: false }, 0], [{ enabled: true }, 1]] as const)('with config %j applies %i runtime row that injects cuaEnabled', async (config, applied) => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const entry = ctx.plugin(Cua, config)
  await entry
  const apply = vi.fn()
  ctx.plugin({ name: 'cua-runtime-row', inject: ['cuaEnabled'], apply })
  await setImmediate()
  expect(apply).toHaveBeenCalledTimes(applied)
  // A volatile update re-evaluates the activation without reloading a row whose state did not change.
  entry.ctx.emit('loader/volatile-update', [['enabled']])
  await setImmediate()
  expect(apply).toHaveBeenCalledTimes(applied)
})

it.each(['function-body', 'repl', 'script', 'scoped-repl'] as const)('enables retention for effective %s semantics with one profile edit', async (programFormat) => {
  const f = await setup()
  expect(f.ctx.cuaAccess.ptcConfiguration()).toEqual({ persistent: false, writable: false })
  await expect(f.ctx.cuaAccess.enablePersistentPtc()).rejects.toThrow('no editable profile entry')
  const entry = { options: { id: 'ptc-runtime' } }
  const runtime = { programFormat, retainsState: false }
  const edit = vi.fn(async (received: object, change: (current: Record<string, unknown>) => Record<string, unknown>) => {
    expect(received).toBe(entry)
    // Effective mode can come from a lower profile; stale local flags must be replaced.
    expect(change({ timeoutMs: 4200, scriptPersistence: true, replScoped: programFormat === 'script' })).toEqual({
      timeoutMs: 4200, executionMode: programFormat === 'script' ? 'vm-script' : 'persistent-in-memory',
      scriptPersistence: programFormat === 'script', replScoped: programFormat !== 'script',
    })
    runtime.retainsState = true
  })
  f.ctx.provide('ptcRuntime', runtime)
  f.ctx.provide('configEditor', { entries: () => [entry], edit })
  expect(f.ctx.cuaAccess.ptcConfiguration()).toEqual({ persistent: false, writable: true })
  expect(edit).not.toHaveBeenCalled()
  await f.ctx.cuaAccess.enablePersistentPtc()
  expect(f.ctx.cuaAccess.ptcConfiguration()).toEqual({ persistent: true, writable: true })
  await f.ctx.cuaAccess.enablePersistentPtc()
  expect(edit).toHaveBeenCalledOnce()
})

it('runs scoped REPL programs after enabling persistence for a per-call PTC runtime', async () => {
  const f = await setup()
  await f.ctx.plugin(Subprocess)
  await f.ctx.plugin(Sandbox)
  await f.ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' })
  let config: Record<string, unknown> = { executionMode: 'per-call' }
  let mounted = await f.ctx.plugin(NodeRuntime, config)
  const entry = { options: { id: 'ptc-runtime' } }
  // The editor applies the profile change by replacing the runtime, as a Loader reload does.
  f.ctx.provide('configEditor', { entries: () => [entry], edit: async (_entry: object, change: (current: Record<string, unknown>) => Record<string, unknown>) => {
    config = change(config)
    await mounted.dispose()
    mounted = await f.ctx.plugin(NodeRuntime, config)
  } })
  expect(f.ctx.get('ptcRuntime')?.programFormat).toBe('function-body')
  await f.ctx.cuaAccess.enablePersistentPtc()
  expect(config).toMatchObject({ executionMode: 'persistent-in-memory', replScoped: true })
  const runtime = f.ctx.get('ptcRuntime')
  if (runtime === undefined) throw new Error('missing persistent runtime')
  expect(runtime.programFormat).toBe('scoped-repl')
  const owner = {}
  const run = (program: string) => runtime.run(runtime.resolve({ program, bindings: [], stateOwner: owner, discardCompletion: true }))
  expect((await run('const value = 1\nglobalThis.readFirst = () => value')).error).toBeUndefined()
  expect(await run('const value = 2\ninspect(value, readFirst())')).toMatchObject({ output: [{ type: 'text', text: '2 1\n' }] })
  await runtime.release(owner)
})

it('rejects invalid application identities before a permission file or native handle can be touched', async () => {
  const f = await setup()
  const invalid = '../another-profile' as import('../src/application-types.ts').CuaApplicationId
  await expect(f.ctx.cuaAccess.revoke(invalid)).rejects.toThrow()
  await expect(f.ctx.cuaAccess.retryApproval(invalid)).rejects.toThrow()
  expect(f.save).not.toHaveBeenCalled()
  expect(f.client.disposed).toBe(false)
})

it('does not reactivate old handles when stored permission was revoked and later restored', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.save([])
  await f.save([{ id: identity.id, name: identity.name, executablePath: identity.executablePath }])
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.client.disposed).toBe(true)
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, replacement, handle, identity, signal)
  expect(f.answer).toHaveBeenCalledOnce()
})

it('retires a control connection after reporting failed cleanup so later status can recover', async () => {
  const f = await setup()
  await f.ctx.cuaAccess.systemStatus()
  const previous = native.instances.at(-1)!
  previous.disposed = true
  previous.dispose.mockRejectedValue(new Error('cleanup was not acknowledged'))
  await expect(f.ctx.cuaAccess.systemStatus()).rejects.toThrow('cleanup was not acknowledged')
  await expect(f.ctx.cuaAccess.systemStatus()).resolves.toMatchObject({ platform: 'darwin' })
  expect(native.instances.at(-1)).not.toBe(previous)
  expect(previous.dispose).toHaveBeenCalledOnce()
})
it.each([new NativeError('SETTINGS_UNAVAILABLE', '请手动打开系统设置'), new Error('transport ended'), new NativeError('NATIVE_EXIT', 'helper exited')])(
  'preserves provider and transport settings failures: %s', async (failure) => {
    const f = await setup()
    await f.ctx.cuaAccess.systemStatus()
    native.instances.at(-1)!.request.mockRejectedValueOnce(failure)
    await expect(f.ctx.cuaAccess.openSettings('accessibility', 'en')).rejects.toBe(failure)
  },
)

it('answers no icon for an application the Session holds no decision for', async () => {
  // A saved grant alone is no decision of this Session.
  const f = await setup('Allow for this session', { initial: [{ id: identity.id, name: identity.name, executablePath }] })
  expect(await f.ctx.cuaAccess.sessionAppIcon(f.agent.id, identity.id)).toBeNull()
  expect(native.instances).toHaveLength(1)
  await expect(f.ctx.cuaAccess.sessionAppIcon(f.agent.id, 'constructor' as CuaApplicationGrant['id'])).rejects.toThrow()
})

it('loads an application icon from the Session\'s saved decision, without its Agent and after revocation', async () => {
  const f = await setup()
  const shell = { ...identity, id: 'b'.repeat(64) as CuaApplicationGrant['id'], name: 'Shell application', iconPath: 'shell:AppsFolder\\Package!App' }
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.access.select(f.agent, f.client, 'shell-app' as CuaAppHandle, shell, signal)
  // A Session answers only from its own decisions.
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-other-session') })
  await f.ctx.cuaAccess.revoke(identity.id)
  f.access.forget(f.agent)
  await f.ctx.cuaAccess.systemStatus()
  const control = native.instances.at(-1)!
  control.request.mockResolvedValueOnce({ [executablePath]: 'data:image/png;base64,aWNvbg==' })
  expect(await f.ctx.cuaAccess.sessionAppIcon(f.agent.id, identity.id)).toBe('data:image/png;base64,aWNvbg==')
  expect(control.request).toHaveBeenLastCalledWith('applicationIcons', { paths: [executablePath] }, expect.any(AbortSignal))
  // The shell icon target is preferred over the executable path the same decision recorded.
  control.request.mockResolvedValueOnce({ [shell.iconPath]: 'data:image/png;base64,c2hlbGw=' })
  expect(await f.ctx.cuaAccess.sessionAppIcon(f.agent.id, shell.id)).toBe('data:image/png;base64,c2hlbGw=')
  expect(control.request).toHaveBeenLastCalledWith('applicationIcons', { paths: [shell.iconPath] }, expect.any(AbortSignal))
  const requests = control.request.mock.calls.length
  expect(await f.ctx.cuaAccess.sessionAppIcon(other.agent.id, shell.id)).toBeNull()
  expect(control.request).toHaveBeenCalledTimes(requests)
})

it('answers no icon when the decision recorded no target or the target has no icon', async () => {
  const f = await setup()
  const pathless = ApplicationAuthorizationResult.parse({ id: 'b'.repeat(64), name: 'Pathless' })
  await f.access.select(f.agent, f.client, handle, pathless, signal)
  expect(await f.ctx.cuaAccess.sessionAppIcon(f.agent.id, pathless.id)).toBeNull()
  expect(native.instances).toHaveLength(1)
  await f.access.select(f.agent, f.client, 'with-path' as CuaAppHandle, identity, signal)
  await f.ctx.cuaAccess.systemStatus()
  native.instances.at(-1)!.request.mockResolvedValueOnce({})
  expect(await f.ctx.cuaAccess.sessionAppIcon(f.agent.id, identity.id)).toBeNull()
})

it('reads child and root icons from their latest activity without opening saved decisions', async () => {
  const f = await setup()
  const child = await f.ctx.agents.create({ sessionId: brandString<SessionId>('icon-child'),
    meta: { origin: 'subagent', parentSession: f.agent.id } })
  bindSubagentActivation(f.ctx, child.agent, f.agent)
  // The root's saved target predates the selection used by the child.
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const iconTarget = '/fixture/selected-icon'
  const childClient = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(child.agent, childClient, 'child-app' as CuaAppHandle, { ...identity, iconPath: iconTarget }, signal)
  const readApplications = vi.spyOn(ApplicationAccess.prototype, 'activeApplications')
  onTestFinished(() => { readApplications.mockRestore() })
  f.ctx.emit('cua/operation-submit', { sessionId: child.agent.id, method: 'launchApp',
    target: { appId: identity.id, appName: identity.name }, finished: Promise.resolve({}) })
  expect(readApplications).toHaveBeenCalledTimes(1)
  await f.ctx.cuaAccess.systemStatus()
  const control = native.instances.at(-1)!
  f.withState.mockClear()
  for (const sessionId of [child.agent.id, f.agent.id]) {
    control.request.mockResolvedValueOnce({ [iconTarget]: 'data:image/png;base64,aWNvbg==' })
    expect(await f.ctx.cuaAccess.sessionAppIcon(sessionId, identity.id)).toBe('data:image/png;base64,aWNvbg==')
    expect(control.request).toHaveBeenLastCalledWith('applicationIcons', { paths: [iconTarget] }, expect.any(AbortSignal))
  }
  const pathlessClient = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(child.agent, pathlessClient, 'pathless-app' as CuaAppHandle,
    ApplicationAuthorizationResult.parse({ id: identity.id, name: identity.name }), signal)
  f.withState.mockClear()
  f.ctx.emit('cua/operation-submit', { sessionId: child.agent.id, method: 'launchApp',
    target: { appId: identity.id, appName: identity.name }, finished: Promise.resolve({}) })
  const requests = control.request.mock.calls.length
  expect(await f.ctx.cuaAccess.sessionAppIcon(f.agent.id, identity.id)).toBeNull()
  const childPanel = f.ctx.cuaAccess.sessionApps(child.agent.id, signal)[Symbol.asyncIterator]()
  onTestFinished(async () => { await childPanel.return?.() })
  expect((await childPanel.next()).value).toMatchObject([{ appId: identity.id, status: 'done' }])
  expect(control.request).toHaveBeenCalledTimes(requests)
  expect(f.withState).not.toHaveBeenCalled()
})

it('keeps activity local to an unmanaged subagent even when its parent Session is live', async () => {
  const f = await setup()
  const child = await f.ctx.agents.create({ sessionId: brandString<SessionId>('unmanaged-child'),
    meta: { origin: 'subagent', parentSession: f.agent.id } })
  f.ctx.emit('cua/operation-submit', { sessionId: child.agent.id, method: 'launchApp',
    target: { appId: identity.id, appName: identity.name }, finished: Promise.resolve({}) })
  for (const [session, expected] of [[child.agent.id, [{ appId: identity.id }]], [f.agent.id, []]] as const) {
    for await (const rows of f.ctx.cuaAccess.sessionApps(session, signal)) {
      expect(rows).toMatchObject(expected)
      break
    }
  }
})

it('streams live Session apps with running/done/inactive status across window ops, launchApp, turn restarts, handle close, subagents, disconnect, and disposal', async () => {
  const thirdApp = { ...identity, id: 'd'.repeat(64) as CuaApplicationGrant['id'], name: 'Safari' }
  const f = await setup('Allow for this session', { initial: [{ id: thirdApp.id, name: thirdApp.name, executablePath }] })
  const secondApp = { ...identity, id: 'b'.repeat(64) as CuaApplicationGrant['id'], name: 'Notes' }
  const otherSession = brandString<SessionId>('cua-other-apps')
  const controller = new AbortController()
  const secondViewer = new AbortController()
  onTestFinished(() => { controller.abort(); secondViewer.abort() })

  // Pre-aborted subscriber exits immediately.
  const preAborted = new AbortController()
  preAborted.abort()
  const empty = f.ctx.cuaAccess.sessionApps(f.agent.id, preAborted.signal)[Symbol.asyncIterator]()
  expect(await empty.next()).toEqual({ done: true, value: undefined })

  const stream = f.ctx.cuaAccess.sessionApps(f.agent.id, controller.signal)[Symbol.asyncIterator]()
  const mirror = f.ctx.cuaAccess.sessionApps(f.agent.id, secondViewer.signal)[Symbol.asyncIterator]()
  expect(await stream.next()).toEqual({ done: false, value: [] })
  expect(await mirror.next()).toEqual({ done: false, value: [] })

  // Operations without a windowId other than launchApp are ignored so getApp/listWindows alone do not create an app row.
  f.ctx.emit('cua/operation-submit', { sessionId: f.agent.id, method: 'listApps', finished: Promise.resolve({}) })
  f.ctx.emit('cua/operation-submit', {
    sessionId: f.agent.id, method: 'listWindows', target: { appId: identity.id, appName: 'Fixture' }, finished: Promise.resolve({}),
  })

  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.access.select(f.agent, f.client, 'second-app' as CuaAppHandle, secondApp, signal)

  // turn/start while no apps are tracked is a no-op.
  f.agent.session.append('turn/start', { turn: 1 })

  // A late dispatch for an absent Agent cannot repopulate its panel.
  f.ctx.emit('cua/operation-submit', {
    sessionId: otherSession, method: 'click',
    target: { appId: identity.id, appName: 'Fixture', windowId: '99' },
    finished: Promise.resolve({}),
  })

  vi.useFakeTimers()
  vi.setSystemTime(1000)
  onTestFinished(() => { vi.useRealTimers() })

  // First window operation + open turn + active handle -> status is 'running'.
  const firstUpdate = stream.next()
  const mirrorUpdate = mirror.next()
  f.ctx.emit('cua/operation-submit', {
    sessionId: f.agent.id, method: 'click',
    target: { appId: identity.id, appName: 'Fixture', windowId: '7' },
    finished: Promise.resolve({}),
  })
  expect(await firstUpdate).toEqual({
    done: false,
    value: [{ appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'running' }],
  })
  expect(await mirrorUpdate).toEqual({
    done: false,
    value: [{ appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'running' }],
  })
  // Close the second viewer while keeping the first viewer active.
  secondViewer.abort()
  await mirror.return?.()

  // Another window of the same app at the same timestamp produces no duplicate row or frame.
  f.ctx.emit('cua/operation-submit', {
    sessionId: f.agent.id, method: 'click',
    target: { appId: identity.id, appName: 'Fixture', windowId: '77' },
    finished: Promise.resolve({}),
  })

  // Advancing 60s ages Fixture from 'running' to 'done' while the handle remains active.
  const agedOut = stream.next()
  vi.advanceTimersByTime(60_000)
  expect(await agedOut).toEqual({
    done: false,
    value: [{ appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'done' }],
  })

  // launchApp (without windowId) counts as an app operation and enters 'running'.
  vi.setSystemTime(70_000)
  const launched = stream.next()
  f.ctx.emit('cua/operation-submit', {
    sessionId: f.agent.id, method: 'launchApp',
    target: { appId: secondApp.id, appName: 'Notes' },
    finished: Promise.resolve({}),
  })
  expect(await launched).toEqual({
    done: false,
    value: [
      { appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'done' },
      { appId: secondApp.id, appName: 'Notes', lastUsedAt: 70_000, status: 'running' },
    ],
  })

  // Ending the turn transitions Notes to 'done', and starting a new turn within 60s returns Notes to 'running' until 60s expires.
  vi.setSystemTime(80_000)
  const afterTurnEnd = stream.next()
  f.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(await afterTurnEnd).toEqual({
    done: false,
    value: [
      { appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'done' },
      { appId: secondApp.id, appName: 'Notes', lastUsedAt: 70_000, status: 'done' },
    ],
  })
  vi.setSystemTime(90_000)
  const resumedTurn = stream.next()
  f.agent.session.append('turn/start', { turn: 2 })
  expect(await resumedTurn).toEqual({
    done: false,
    value: [
      { appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'done' },
      { appId: secondApp.id, appName: 'Notes', lastUsedAt: 70_000, status: 'running' },
    ],
  })
  // Remaining 40s of the 60s window expires at 130_000.
  const resumedExpiry = stream.next()
  vi.advanceTimersByTime(40_000)
  expect(await resumedExpiry).toEqual({
    done: false,
    value: [
      { appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'done' },
      { appId: secondApp.id, appName: 'Notes', lastUsedAt: 70_000, status: 'done' },
    ],
  })

  // Refresh Notes in the open turn, then forget handles: handle close clears the active record so re-selecting
  // via getApp while the turn is still open within 60s restores 'done' (not 'running').
  vi.setSystemTime(140_000)
  const rerun = stream.next()
  f.ctx.emit('cua/operation-submit', {
    sessionId: f.agent.id, method: 'click',
    target: { appId: secondApp.id, appName: 'Notes', windowId: '88' },
    finished: Promise.resolve({}),
  })
  expect(await rerun).toEqual({
    done: false,
    value: [
      { appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'done' },
      { appId: secondApp.id, appName: 'Notes', lastUsedAt: 140_000, status: 'running' },
    ],
  })
  const afterForget = stream.next()
  f.access.forget(f.agent)
  expect(await afterForget).toEqual({
    done: false,
    value: [
      { appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'inactive' },
      { appId: secondApp.id, appName: 'Notes', lastUsedAt: 140_000, status: 'inactive' },
    ],
  })
  vi.setSystemTime(150_000)
  const afterReselect = stream.next()
  await f.access.select(f.agent, f.client, 'second-app' as CuaAppHandle, secondApp, signal)
  expect((await afterReselect).value).toEqual([
    { appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'inactive' },
    { appId: secondApp.id, appName: 'Notes', lastUsedAt: 140_000, status: 'done' },
  ])

  // Subagent operations roll up to the parent Session, stay running while the subagent runs,
  // retain the icon target on the parent, and become inactive
  // on the parent once the subagent forgets its handle and disposes.
  const sub = await f.ctx.agents.create({
    sessionId: brandString<SessionId>('cua-sub-session'),
    meta: { origin: 'subagent', parentSession: f.agent.id },
  })
  bindSubagentActivation(f.ctx, sub.agent, f.agent)
  const subClient = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(sub.agent, subClient, 'sub-app' as CuaAppHandle, thirdApp, signal)
  sub.agent.session.append('turn/start', { turn: 1 })
  vi.setSystemTime(160_000)
  const afterSubOp = stream.next()
  f.ctx.emit('cua/operation-submit', {
    sessionId: sub.agent.id, method: 'click',
    target: { appId: thirdApp.id, appName: 'Safari', windowId: '3' },
    finished: Promise.resolve({}),
  })
  expect(await afterSubOp).toEqual({
    done: false,
    value: [
      { appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'inactive' },
      { appId: secondApp.id, appName: 'Notes', lastUsedAt: 140_000, status: 'done' },
      { appId: thirdApp.id, appName: 'Safari', lastUsedAt: 160_000, status: 'running' },
    ],
  })
  // Parent can load the icon for a subagent-only Always-allow app; unrelated sessions still cannot.
  await f.ctx.cuaAccess.systemStatus()
  const control = native.instances.at(-1)!
  control.request.mockResolvedValueOnce({ [executablePath]: 'data:image/png;base64,c3Vi' })
  expect(await f.ctx.cuaAccess.sessionAppIcon(f.agent.id, thirdApp.id)).toBe('data:image/png;base64,c3Vi')
  expect(await f.ctx.cuaAccess.sessionAppIcon(otherSession, thirdApp.id)).toBeNull()

  // A select-only sibling keeps Safari in done after sub disposes, then flips to inactive when the sibling disposes.
  const holder = await f.ctx.agents.create({
    sessionId: brandString<SessionId>('cua-holder-session'),
    meta: { origin: 'subagent', parentSession: f.agent.id },
  })
  bindSubagentActivation(f.ctx, holder.agent, f.agent)
  const holderClient = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(holder.agent, holderClient, 'holder-app' as CuaAppHandle, thirdApp, signal)
  const afterSubDispose = stream.next()
  await sub.dispose()
  expect(await afterSubDispose).toEqual({
    done: false,
    value: [
      { appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'inactive' },
      { appId: secondApp.id, appName: 'Notes', lastUsedAt: 140_000, status: 'done' },
      { appId: thirdApp.id, appName: 'Safari', lastUsedAt: 160_000, status: 'done' },
    ],
  })
  f.access.forget(sub.agent)
  const afterHolderDispose = stream.next()
  await holder.dispose()
  expect(await afterHolderDispose).toEqual({
    done: false,
    value: [
      { appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'inactive' },
      { appId: secondApp.id, appName: 'Notes', lastUsedAt: 140_000, status: 'done' },
      { appId: thirdApp.id, appName: 'Safari', lastUsedAt: 160_000, status: 'inactive' },
    ],
  })
  f.access.forget(holder.agent)

  // When the native helper disconnects while the Agent is still alive (without forget), active apps flip to inactive
  // and their recent-operation records are pruned so a fresh handle starts in 'done'.
  const afterHelperDisconnect = stream.next()
  f.client.invalidate()
  expect(await afterHelperDisconnect).toEqual({
    done: false,
    value: [
      { appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'inactive' },
      { appId: secondApp.id, appName: 'Notes', lastUsedAt: 140_000, status: 'inactive' },
      { appId: thirdApp.id, appName: 'Safari', lastUsedAt: 160_000, status: 'inactive' },
    ],
  })

  // Withdrawn agents service during teardown is handled without throwing when projecting running state.
  const freshClient = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  const afterFreshSelect = stream.next()
  await f.access.select(f.agent, freshClient, 'fresh-app' as CuaAppHandle, secondApp, signal)
  await afterFreshSelect
  vi.setSystemTime(170_000)
  const afterFreshOp = stream.next()
  f.ctx.emit('cua/operation-submit', {
    sessionId: f.agent.id, method: 'click',
    target: { appId: secondApp.id, appName: 'Notes', windowId: '9' },
    finished: Promise.resolve({}),
  })
  await afterFreshOp
  const getSpy = vi.spyOn(f.ctx, 'get').mockReturnValue(undefined)
  const afterWithdrawnAgents = stream.next()
  f.agent.session.append('turn/start', { turn: 3 })
  expect((await afterWithdrawnAgents).value).toEqual([
    { appId: identity.id, appName: 'Fixture', lastUsedAt: 1000, status: 'inactive' },
    { appId: secondApp.id, appName: 'Notes', lastUsedAt: 170_000, status: 'done' },
    { appId: thirdApp.id, appName: 'Safari', lastUsedAt: 160_000, status: 'inactive' },
  ])
  getSpy.mockRestore()

  // Disposing an Agent with no apps is a no-op; disposing f.agent clears its remaining apps.
  const idle = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-idle-session') })
  await idle.dispose()
  const afterDispose = stream.next()
  await f.owner.dispose()
  expect(await afterDispose).toEqual({ done: false, value: [] })

  // Provider disposal ends open streams cleanly.
  const ended = stream.next()
  await f.ctx.fiber.dispose()
  expect(await ended).toEqual({ done: true, value: undefined })
})
