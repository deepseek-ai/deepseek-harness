/** Application decisions are checked at dispatch and revocation cancels owned work. */
import { Context } from '@deepseek-ai/cordis'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as Domains from '@deepseek-ai/dsh-storage-domain'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import UserQuestions, { UserQuestionError, type AskUserQuestionAnswer, type AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import { expect, it, onTestFinished, vi } from 'vitest'
import { bindSubagentActivation } from '../../../subagent/subagent/tests/manager-internals.ts'
import { ApplicationAuthorizationResult, ApplicationAccess } from '../src/application-access.ts'
import type { CuaApplicationGrant } from '../src/application-types.ts'
import type { CuaAppHandle } from '../src/types.ts'
import { NativeClient, NativeError } from '../src/native-client.ts'
import { permissionFixture } from './permission-fixture.ts'
import { CuaPermissionStore } from '../src/permission-store.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const native = vi.hoisted(() => ({ instances: [] as Array<{
  disposed: boolean
  request: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
}> }))

vi.mock('../src/native-client.ts', async original => ({
  ...await original<typeof import('../src/native-client.ts')>(),
  NativeClient: class {
    disposed = false
    request = vi.fn(async (method: string) => method === 'openPermissionSettings' ? { opened: true }
      : { platform: 'darwin', accessibility: false, screenRecording: false, helper: { pid: 9 }, parent: { pid: 8 } })
    onFailed() { return () => undefined }
    invalidate() { this.disposed = true }
    dispose = vi.fn(async () => { this.disposed = true })
    constructor() { native.instances.push(this) }
  },
}))

const unusedConnector = () => { throw new Error('Mocked native client does not connect') }

const nativeConfig = { helperPath: '/fixture', cwd: '/', timeoutMs: 1000, connectTimeoutMs: 5000, screenshotTimeoutMs: 5000, axTimeoutMs: 100,
  maxRequestBytes: 4096, maxResponseBytes: 4096, graceMs: 100, textEventIntervalMs: 1, maxClickHoldMs: 5000 }
const identity = ApplicationAuthorizationResult.parse({ id: 'a'.repeat(64), name: 'Test application', executablePath: '/Applications/Fixture.app/Contents/MacOS/Fixture' })
const handle = 'fixture-app' as CuaAppHandle
const signal = new AbortController().signal

const alias = (letter: string, attributes: Record<string, string[]>) => ApplicationAuthorizationResult.parse({
  ...identity, id: letter.repeat(64), attributes,
})

async function setup(
  choice = 'Allow for this session',
  options: { writable?: boolean; questions?: boolean; initial?: readonly CuaApplicationGrant[]; approvalTimeoutMs?: number } = {},
) {
  native.instances.length = 0
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(SubagentRuntime)
  if (options.questions !== false) await ctx.plugin(UserQuestions)
  const owner = await ctx.agents.create({ sessionId: brandString<SessionId>('cua-access-test') })
  const answer = vi.fn<(request: AskUserQuestionRequest) => Promise<AskUserQuestionAnswer>>(async () => ({ answers: [{ id: 'cua-app-access', selected: [choice] }] }))
  ctx.on('user-questions/request', answer)
  const permissions = permissionFixture(ctx, options.initial, options.writable)
  const access = new ApplicationAccess(ctx, {
    store: permissions.store,
    ...(options.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: options.approvalTimeoutMs }),
  })
  const client = new NativeClient(ctx, nativeConfig, unusedConnector)
  return { ctx, owner, agent: owner.agent, answer, access, client, ...permissions }
}

it('learns permission attributes across observations without requiring a common attribute in the first and last', async () => {
  const f = await setup('Always allow')
  const launcher = alias('a', { 'windows.aumid': ['Example.App'] })
  const runtime = alias('b', { 'windows.aumid': ['Example.App'], 'windows.executablePath': ['C:\\APP\\APP.EXE'] })
  const later = alias('c', { 'windows.executablePath': ['C:\\APP\\APP.EXE'] })
  await f.access.select(f.agent, f.client, handle, launcher, signal)
  await f.access.select(f.agent, f.client, 'runtime' as CuaAppHandle, runtime, signal)
  const next = await f.ctx.agents.create({ sessionId: brandString<SessionId>('attribute-next-session') })
  const client = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(next.agent, client, 'later' as CuaAppHandle, later, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  expect((await f.access.status()).allowedApps).toHaveLength(1)
  expect(f.grants()[0]).not.toHaveProperty('attributes')
  await f.access.revoke(launcher.id)
  expect((await f.access.status()).allowedApps).toEqual([])
  await expect(f.access.run(f.client, handle, signal, async () => 'read')).resolves.toBe('read')
  await expect(f.access.run(client, 'later' as CuaAppHandle, signal, async () => 'read')).resolves.toBe('read')
  const fresh = await f.ctx.agents.create({ sessionId: brandString<SessionId>('attribute-after-revoke') })
  await f.access.select(fresh.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, later, signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it('keeps learned session permissions scoped to the session', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, alias('a', { 'windows.aumid': ['Example.App'] }), signal)
  const runtime = alias('b', { 'windows.aumid': ['Example.App'], 'windows.executablePath': ['C:\\APP.EXE'] })
  await f.access.select(f.agent, f.client, 'runtime' as CuaAppHandle, runtime, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  expect(f.grants()).toEqual([])
  const next = await f.ctx.agents.create({ sessionId: brandString<SessionId>('attribute-new-session') })
  await f.access.select(next.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, runtime, signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
  expect(f.grants()).toEqual([])
})

it('does not equate equal values from different attributes or match display names', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, alias('a', { 'windows.aumid': ['same-text'] }), signal)
  await f.access.select(f.agent, f.client, 'other' as CuaAppHandle, alias('b', { 'other.attribute': ['same-text'] }), signal)
  await f.access.select(f.agent, f.client, 'empty' as CuaAppHandle, alias('c', {}), signal)
  expect(f.answer).toHaveBeenCalledTimes(3)
  expect(ApplicationAuthorizationResult.safeParse({ ...identity, attributes: { 'windows.aumid': [''] } }).success).toBe(false)
  expect(ApplicationAuthorizationResult.safeParse({ ...identity, attributes: { 'cua.id': ['b'.repeat(64)] } }).success).toBe(false)
})

it('clears all saved grants connected by a later observation without interrupting active sessions', async () => {
  const f = await setup('Always allow')
  const first = alias('a', { 'windows.aumid': ['A'] })
  const second = alias('b', { 'windows.executablePath': ['B'] })
  await f.access.select(f.agent, f.client, handle, first, signal)
  await f.access.select(f.agent, f.client, 'second' as CuaAppHandle, second, signal)
  await f.access.select(f.agent, f.client, 'bridge' as CuaAppHandle,
    alias('c', { 'windows.aumid': ['A'], 'windows.executablePath': ['B'] }), signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
  expect((await f.access.status()).allowedApps).toHaveLength(1)
  await f.access.revoke(second.id)
  expect((await f.access.status()).allowedApps).toEqual([])
  await expect(f.access.run(f.client, handle, signal, async () => 'read')).resolves.toBe('read')
  await expect(f.access.run(f.client, 'second' as CuaAppHandle, signal, async () => 'read')).resolves.toBe('read')
  const fresh = await f.ctx.agents.create({ sessionId: brandString<SessionId>('attribute-after-clear') })
  await f.access.select(fresh.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, first, signal)
  expect(f.answer).toHaveBeenCalledTimes(3)
})

it('clears a connected record added before revoke runs its store transaction', async () => {
  const f = await setup('Always allow')
  const first = alias('a', { 'windows.aumid': ['A'] })
  const second = alias('b', { 'windows.executablePath': ['B'] })
  await f.access.select(f.agent, f.client, handle, first, signal)
  await f.access.select(f.agent, f.client, 'second' as CuaAppHandle, second, signal)
  await f.store.withState(signal, async (transaction) => {
    const app = transaction.state.applications[second.id]!
    await transaction.save({ ...transaction.state, applications: { ...transaction.state.applications,
      [second.id]: { ...app, attributes: { ...app.attributes, 'windows.aumid': ['A'] } } } })
  })
  await f.access.revoke(first.id)
  expect((await f.access.status()).allowedApps).toEqual([])
  await expect(f.access.run(f.client, 'second' as CuaAppHandle, signal, async () => 'read')).resolves.toBe('read')
  const fresh = await f.ctx.agents.create({ sessionId: brandString<SessionId>('connected-after-clear') })
  await f.access.select(fresh.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, second, signal)
  expect(f.answer).toHaveBeenCalledTimes(3)
})

it('rejects reselecting a retained handle after its record is revoked', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.save([])
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.answer).toHaveBeenCalledOnce()
  expect(f.client.disposed).toBe(true)
})

it('queues concurrent selections sharing a permission attribute behind one approval', async () => {
  const f = await setup('Always allow')
  const asked = Promise.withResolvers<undefined>()
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  onTestFinished(() => { answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] }) })
  f.answer.mockImplementationOnce(() => { asked.resolve(undefined); return answer.promise })
  const first = f.access.select(f.agent, f.client, handle, alias('a', { 'windows.aumid': ['A'] }), signal)
  await asked.promise
  const second = f.access.select(f.agent, f.client, 'second' as CuaAppHandle, alias('b', { 'windows.aumid': ['A'] }), signal)
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Always allow'] }] })
  await Promise.all([first, second])
  expect(f.answer).toHaveBeenCalledOnce()
})

it('refuses raw handle dispatch until getApp obtains consent', async () => {
  const f = await setup()
  const dispatch = vi.fn(async () => null)
  await expect(f.access.run(f.client, handle, signal, dispatch)).rejects.toThrow('APP_ACCESS_REQUIRED')
  expect(dispatch).not.toHaveBeenCalled()
})

it('reuses saved application consent across versions and copies and keeps active sessions running after revoke', async () => {
  const f = await setup('Always allow')
  const first = { ...identity, iconPath: 'C:\\versions\\one\\App.exe' }
  await f.access.select(f.agent, f.client, handle, first, signal)
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-second-version') })
  const client = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  const nextHandle = 'other-copy' as CuaAppHandle
  const updated = { ...first, name: 'Updated name', executablePath: 'C:\\versions\\two\\App.exe' }
  await f.access.select(other.agent, client, nextHandle, updated, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  expect(f.grants()).toEqual([expect.objectContaining({ id: identity.id, executablePath: updated.executablePath })])
  await expect(f.access.run(f.client, handle, signal, async () => 'first')).resolves.toBe('first')
  await expect(f.access.run(client, nextHandle, signal, async () => 'second')).resolves.toBe('second')
  await f.access.revoke(identity.id)
  expect(f.grants()).toEqual([])
  await expect(f.access.run(f.client, handle, signal, async () => 'first')).resolves.toBe('first')
  await expect(f.access.run(client, nextHandle, signal, async () => 'second')).resolves.toBe('second')
  const third = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-third-version') })
  await f.access.select(third.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), nextHandle, updated, signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it('reads cached activity outside the desktop lock and discards it if another writer revokes consent', async () => {
  const f = await setup('Always allow')
  const query = vi.fn(async () => 'window activity')
  await expect(f.access.readCached(f.client, handle, signal, query)).rejects.toThrow('APP_ACCESS_REQUIRED')
  expect(query).not.toHaveBeenCalled()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const lease = vi.spyOn(f.store, 'withApplication').mockImplementation(() => { throw new Error('Desktop operation holds the lock') })
  await expect(f.access.readCached(f.client, handle, signal, query)).resolves.toBe('window activity')
  await expect(f.access.readCached(f.client, handle, signal, async () => {
    await f.save([])
    return 'withheld'
  })).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.client.disposed).toBe(true)
  expect(lease).not.toHaveBeenCalled()
})

it('saves, reuses, and clears a native identity without executable path metadata', async () => {
  const f = await setup('Always allow')
  const withoutPath = ApplicationAuthorizationResult.parse({ id: identity.id, name: identity.name })
  await f.access.select(f.agent, f.client, handle, withoutPath, signal)
  expect(f.answer.mock.calls[0]![0].questions[0]!.options).toContainEqual({ label: 'Always allow' })
  expect(f.grants()).toEqual([{ id: identity.id, name: identity.name }])
  const second = 'another-handle' as CuaAppHandle
  await f.access.select(f.agent, f.client, second, withoutPath, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  await expect(f.access.run(f.client, second, signal, async () => 'observed')).resolves.toBe('observed')
  await f.access.revoke(identity.id)
  expect(f.grants()).toEqual([])
  await expect(f.access.run(f.client, second, signal, async () => 'observed')).resolves.toBe('observed')
  const fresh = await f.ctx.agents.create({ sessionId: brandString<SessionId>('pathless-after-clear') })
  await f.access.select(fresh.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), second, withoutPath, signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it.each([
  { writable: true, withIcon: true },
  { writable: false, withIcon: false },
])('describes fixed approval for %j', async ({ writable, withIcon }) => {
  const f = await setup('Allow for this session', { writable })
  const icon = 'data:image/png;base64,aWNvbg=='
  await f.access.select(f.agent, f.client, handle, identity, signal, withIcon ? icon : undefined)
  const request = f.answer.mock.calls[0]![0]
  const question = request.questions[0]!
  expect(question).toMatchObject({
    id: 'cua-app-access',
    question: 'Allow computer use to launch if needed, read, capture, and control Test application?',
    detail: writable
      ? 'Once allowed, the agent can view and operate this app. You can manage app permissions anytime in plugin settings.'
      : 'Once allowed, the agent can view and operate this app for this session.',
    intent: { kind: 'approval', approve: 'Allow for this session', reject: 'Deny',
      subject: { name: 'Test application' }, display: {
        question: { en: 'Allow agent to control this application via computer use?',
          zh: '允许智能体自动操作此应用吗？',
          ja: 'エージェントが Computer Use でこのアプリを操作することを許可しますか？' },
        detail: writable
          ? { en: 'Once allowed, the agent can view and operate this app. You can manage app permissions anytime in plugin settings.',
            zh: '允许后，智能体将能够查看并操作此应用。你可随时在插件设置中管理应用权限。',
            ja: '許可すると、エージェントはこのアプリの内容を確認して操作できます。アプリの権限はプラグイン設定からいつでも管理できます。' }
          : { en: 'Once allowed, the agent can view and operate this app for this session.',
            zh: '允许后，智能体将能在本会话内查看并操作此应用。',
            ja: '許可すると、エージェントはこのセッション中にこのアプリの内容を確認して操作できます。' },
        ...(writable ? {} : {
          approve: { en: 'Allow for this session', zh: '本会话允许', ja: 'このセッションで許可',
            es: 'Permitir durante esta sesión', fr: 'Autoriser pour cette session', de: 'Für diese Sitzung zulassen',
            ru: 'Разрешить для этого сеанса', pt: 'Permitir nesta sessão' },
        }),
      },
    },
  })
  expect(question.options).toEqual(writable
    ? [{ label: 'Allow for this session' }, { label: 'Deny' }, { label: 'Always allow' }, { label: 'Always deny' }]
    : [{ label: 'Allow for this session' }, { label: 'Deny' }])
  if (writable) {
    expect(question.intent).toHaveProperty('remember', { approve: 'Always allow', reject: 'Always deny' })
    expect(question.intent).not.toHaveProperty('display.approve')
  } else {
    expect(question.intent).not.toHaveProperty('remember')
  }
  if (withIcon) expect(question.intent).toHaveProperty('subject.icon', icon)
  else expect(question.intent).not.toHaveProperty('subject.icon')
  expect(f.grants()).toEqual([])
})

it('reuses session consent across application handles and connections without granting global access', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await expect(f.access.run(f.client, handle, signal, async () => 'read')).resolves.toBe('read')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  expect(f.save).not.toHaveBeenCalled()
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await expect(f.access.run(replacement, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
  await f.access.select(f.agent, replacement, 'fresh-app' as CuaAppHandle, identity, signal)
  await f.access.select(f.agent, replacement, 'restarted-app' as CuaAppHandle, identity, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
  await expect(f.access.run(replacement, 'restarted-app' as CuaAppHandle, signal, async () => 'read')).resolves.toBe('read')
})

it.each(['Allow for this session', 'Always allow'])('shares %s across installation paths and keeps handles active across revoke until Always deny', async (choice) => {
  const f = await setup(choice)
  const copy = { ...identity, name: 'Second version', executablePath: '/Applications/Fixture Beta.app/Contents/MacOS/Fixture',
    iconPath: '/Applications/Fixture Beta.app' }
  const secondHandle = 'second-installation' as CuaAppHandle
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const saved = await f.store.withState(signal, async ({ state }) => state.applications[identity.id])
  await f.access.select(f.agent, f.client, secondHandle, copy, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  expect(await f.store.withState(signal, async ({ state }) => state.applications[identity.id])).toEqual(saved)
  for (const selected of [handle, secondHandle]) {
    await expect(f.access.run(f.client, selected, signal, async () => 'read')).resolves.toBe('read')
  }
  await f.access.revoke(identity.id)
  expect(f.grants()).toEqual([])
  for (const selected of [handle, secondHandle]) {
    await expect(f.access.run(f.client, selected, signal, async () => 'read')).resolves.toBe('read')
  }
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>(`deny-${choice}`) })
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] })
  await expect(f.access.select(other.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal))
    .rejects.toThrow('APP_ACCESS_DENIED')
  const dispatch = vi.fn(async () => 'must not run')
  for (const selected of [handle, secondHandle]) {
    await expect(f.access.run(f.client, selected, signal, dispatch)).rejects.toThrow('APP_ACCESS_REVOKED')
  }
  expect(dispatch).not.toHaveBeenCalled()
})

it('does not reuse a saved grant for another identity at the same executable path', async () => {
  const f = await setup('Deny', { initial: [identity] })
  const changed = { ...identity, id: ApplicationAuthorizationResult.shape.id.parse('b'.repeat(64)) }
  await expect(f.access.select(f.agent, f.client, handle, changed, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.answer).toHaveBeenCalledOnce()
  expect(f.grants()).toEqual([identity])
})

it('denies once without remembering when Deny is chosen and asks again next time', async () => {
  const f = await setup('Deny')
  await expect(f.access.select(f.agent, f.client, handle, identity, signal))
    .rejects.toThrow('User denied access to "Test application". Do not use another tool to bypass this decision.')
  expect((await f.access.status()).blockedApps).toEqual([])
  await expect(f.access.select(f.agent, f.client, handle, identity, signal))
    .rejects.toThrow('User denied access to "Test application". Do not use another tool to bypass this decision.')
  expect(f.answer).toHaveBeenCalledTimes(2)
  expect(f.grants()).toEqual([])
  expect((await f.access.status()).blockedApps).toEqual([])
})

it('treats explicit question cancellation as a one-time denial without adding to the deny list', async () => {
  const f = await setup()
  f.answer.mockRejectedValueOnce(new UserQuestionError('user cancelled', 'ASK_CANCELLED'))
  await expect(f.access.select(f.agent, f.client, handle, identity, signal))
    .rejects.toThrow('User denied access to "Test application". Do not use another tool to bypass this decision.')
  expect((await f.access.status()).blockedApps).toEqual([])
  await f.access.select(f.agent, f.client, handle, identity, signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it('persists Always deny to the deny list, denies future requests across sessions, and clears on retryApproval', async () => {
  const f = await setup('Always deny')
  const launcher = alias('a', { 'windows.aumid': ['Denied.App'] })
  const runtime = alias('b', { 'windows.aumid': ['Denied.App'], 'windows.executablePath': ['C:\\DENIED\\APP.EXE'] })
  const alwaysMessage = 'User denied this and all future access to "Test application". Do not use another tool to bypass this decision.'
  await expect(f.access.select(f.agent, f.client, handle, launcher, signal)).rejects.toThrow(alwaysMessage)
  expect(await f.access.status()).toMatchObject({ allowedApps: [], blockedApps: [{ id: launcher.id, name: launcher.name }] })
  await expect(f.access.select(f.agent, f.client, handle, launcher, signal)).rejects.toThrow(alwaysMessage)
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('denied-other-session') })
  await expect(f.access.select(other.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, runtime, signal))
    .rejects.toThrow(alwaysMessage)
  expect(f.answer).toHaveBeenCalledOnce()
  f.setWritable(false)
  await expect(f.access.retryApproval(launcher.id)).rejects.toThrow('Application permissions cannot be saved')
  f.setWritable(true)
  await f.access.retryApproval(launcher.id)
  expect((await f.access.status()).blockedApps).toEqual([])
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })
  await f.access.select(other.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, runtime, signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it('revokes existing session handles when another session adds the app to the deny list', async () => {
  const f = await setup('Allow for this session')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await expect(f.access.run(f.client, handle, signal, async () => 'allowed')).resolves.toBe('allowed')
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('always-deny-session') })
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] })
  await expect(f.access.select(other.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal))
    .rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.client.disposed).toBe(true)
  await expect(f.access.run(f.client, handle, signal, async () => 'stale')).rejects.toThrow('APP_ACCESS_REVOKED')
  expect((await f.access.status()).blockedApps).toEqual([expect.objectContaining({ id: identity.id })])
  await f.access.retryApproval(identity.id)
  const freshClient = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, freshClient, handle, identity, signal)
  expect(f.answer).toHaveBeenCalledTimes(3)
})

it('preserves an unavailable answerer error without granting access', async () => {
  const f = await setup()
  f.answer.mockRejectedValueOnce(new UserQuestionError('no answerer', 'NO_PROVIDER'))
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('no answerer')
  f.answer.mockRejectedValueOnce(new Error('connection closed'))
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('connection closed')
  expect(f.grants()).toEqual([])
})

it.each(['Always allow', 'Always deny'])('refuses a forged %s answer with an in-memory store', async (choice) => {
  const f = await setup(choice, { writable: false })
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.save).not.toHaveBeenCalled()
  expect(await f.access.status()).toMatchObject({ allowedApps: [], blockedApps: [] })
})

it('reuses saved identities when a task or helper is replaced', async () => {
  const f = await setup('Deny', { initial: [identity] })
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, replacement, handle, identity, signal)
  expect(f.answer).not.toHaveBeenCalled()
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
  await expect(f.access.run(replacement, handle, signal, async () => 'read')).resolves.toBe('read')
  const changed = { ...identity, id: 'b'.repeat(64) as typeof identity.id }
  await expect(f.access.select(f.agent, replacement, 'second' as CuaAppHandle, changed, signal)).rejects.toThrow('APP_ACCESS_DENIED')
})

it.each([
  { answers: [] },
  { answers: [{ id: 'another-question', selected: ['Allow for this session'] }] },
  { answers: [{ id: 'cua-app-access', selected: ['Allow for this session', 'Deny'] }] },
  { answers: [{ id: 'cua-app-access', selected: [], custom: 'Always allow' }] },
  { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'], custom: 'different scope' }] },
])('does not interpret an incomplete or free-text answer as consent: %j', async (answer) => {
  const f = await setup()
  f.answer.mockResolvedValueOnce(answer)
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
})

it('keeps a persistence failure closed and permits an explicit later decision', async () => {
  const f = await setup('Always allow')
  f.save.mockRejectedValueOnce(new Error('write refused'))
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('write refused')
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  expect(f.grants()).toHaveLength(1)
})

it('merges a concurrently saved decision using the latest grant list', async () => {
  const f = await setup('Always allow')
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  f.answer.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  const selected = f.access.select(f.agent, f.client, handle, identity, signal)
  await entered.promise
  await f.save([{ id: identity.id, name: 'Old label', executablePath: '/old' }])
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Always allow'] }] })
  await selected
  expect(f.grants()).toEqual([{ id: identity.id, name: identity.name, executablePath: identity.executablePath }])
})

it.each(['Always allow', 'Always deny'])('rejects %s when storage becomes unavailable during the question', async (choice) => {
  const f = await setup(choice)
  f.answer.mockImplementationOnce(async () => {
    f.setWritable(false)
    return { answers: [{ id: 'cua-app-access', selected: [choice] }] }
  })
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.save).not.toHaveBeenCalled()
  expect(await f.access.status()).toMatchObject({ allowedApps: [], blockedApps: [] })
})

it('serializes duplicate application questions and rejects waiting selections after Always deny', async () => {
  const f = await setup()
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] }) })
  f.answer.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  const first = f.access.select(f.agent, f.client, handle, identity, signal)
  await entered.promise
  const second = f.access.select(f.agent, f.client, handle, identity, signal)
  const result = Promise.allSettled([first, second])
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] })
  for (const settled of await result) {
    expect(settled.status).toBe('rejected')
    if (settled.status === 'rejected') expect(String(settled.reason)).toContain('APP_ACCESS_DENIED')
  }
  expect(f.answer).toHaveBeenCalledOnce()
  await expect(f.access.run(f.client, handle, signal, async () => 'leaked access')).rejects.toThrow('APP_ACCESS_REQUIRED')
})

it('reuses one accepted question for duplicate selections', async () => {
  const f = await setup()
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] }) })
  f.answer.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  const first = f.access.select(f.agent, f.client, handle, identity, signal)
  await entered.promise
  const second = f.access.select(f.agent, f.client, 'another-handle' as CuaAppHandle, identity, signal)
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })
  await Promise.all([first, second])
  expect(f.answer).toHaveBeenCalledOnce()
  await expect(f.access.run(f.client, handle, signal, async () => 'allowed')).resolves.toBe('allowed')
})

it('reports delegated approval with root-agent guidance without granting access', async () => {
  const f = await setup()
  f.answer.mockRejectedValueOnce(new UserQuestionError('ask_user_question is unavailable', 'DELEGATED_CALLER'))
  await expect(f.access.select(f.agent, f.client, handle, identity, signal))
    .rejects.toThrow('APP_APPROVAL_UNAVAILABLE: Application approval is unavailable in delegated tasks; use send_message to ask the root agent to approve Test application for this session, then retry')
  expect(f.grants()).toEqual([])
})

it('shares an allowed root decision with a delegated agent when an intermediate creator is offline', async () => {
  const f = await setup()
  const child = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-delegated-shared'),
    meta: { origin: 'subagent', parentSession: f.agent.id } })
  const grandchild = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-delegated-nested'),
    meta: { origin: 'subagent', parentSession: child.agent.id } })
  bindSubagentActivation(f.ctx, child.agent, f.agent)
  bindSubagentActivation(f.ctx, grandchild.agent, f.agent, [f.agent.id, child.agent.id])
  await child.dispose()
  expect(f.ctx.agents.get(child.agent.id)).toBeUndefined()
  expect(f.ctx.subagents.rootOf(grandchild.agent)).toBe(f.agent)
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const client = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(grandchild.agent, client, 'nested-handle' as CuaAppHandle, identity, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  await expect(f.access.run(client, 'nested-handle' as CuaAppHandle, signal, async () => 'allowed')).resolves.toBe('allowed')
})

it('shares one session grant when a root and delegated agent concurrently select an always-allowed application', async () => {
  const f = await setup(undefined, { initial: [identity] })
  const child = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-delegated-always'),
    meta: { origin: 'subagent', parentSession: f.agent.id } })
  bindSubagentActivation(f.ctx, child.agent, f.agent)
  const childClient = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await Promise.all([
    f.access.select(f.agent, f.client, handle, identity, signal),
    f.access.select(child.agent, childClient, handle, identity, signal),
  ])
  expect(f.answer).not.toHaveBeenCalled()
  const sessions = await f.store.withState(signal, ({ state }) => state.applications[identity.id]!.sessions)
  expect(sessions).toEqual({ [f.agent.id]: { decision: 'allow', identity, revision: 1 } })
  for (const client of [f.client, childClient]) {
    await expect(f.access.run(client, handle, signal, async () => 'read')).resolves.toBe('read')
  }
})

it('rejects a delegated selection while the root approval is pending and shares it after approval', async () => {
  const f = await setup()
  const child = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-delegated-pending'),
    meta: { origin: 'subagent', parentSession: f.agent.id } })
  bindSubagentActivation(f.ctx, child.agent, f.agent)
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  const entered = Promise.withResolvers<undefined>()
  onTestFinished(() => { answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] }) })
  f.answer.mockImplementationOnce(() => { entered.resolve(undefined); return answer.promise })
  const root = f.access.select(f.agent, f.client, handle, identity, signal)
  await entered.promise
  const client = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await expect(f.access.select(child.agent, client, 'child-handle' as CuaAppHandle, identity, signal))
    .rejects.toThrow('APP_APPROVAL_UNAVAILABLE: Application approval is unavailable in delegated tasks; use send_message to ask the root agent to approve Test application for this session, then retry')
  expect(f.answer).toHaveBeenCalledOnce()
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })
  await root
  await f.access.select(child.agent, client, 'child-handle' as CuaAppHandle, identity, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  await expect(f.access.run(client, 'child-handle' as CuaAppHandle, signal, async () => 'allowed')).resolves.toBe('allowed')
})

it('keeps its own session when a delegated parent is not live', async () => {
  const f = await setup()
  const child = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-delegated-orphan'),
    meta: { origin: 'subagent', parentSession: brandString<SessionId>('cua-absent-parent') } })
  await expect(f.access.select(child.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal))
    .rejects.toThrow('APP_APPROVAL_UNAVAILABLE')
  expect(f.answer).not.toHaveBeenCalled()
})

it('propagates unexpected subagent root lookup failures', async () => {
  const f = await setup()
  for (const failure of [new Error('root lookup failed'), new NativeError('ROOT_FAILED', 'root lookup failed')]) {
    const rootOf = vi.spyOn(f.ctx.subagents, 'rootOf').mockImplementationOnce(() => { throw failure })
    try {
      await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toBe(failure)
    } finally {
      rootOf.mockRestore()
    }
  }
  expect(f.answer).not.toHaveBeenCalled()
})

it('keeps a delegated agent without the root decision unable to ask', async () => {
  const f = await setup()
  const child = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-delegated-unapproved'),
    meta: { origin: 'subagent', parentSession: f.agent.id } })
  bindSubagentActivation(f.ctx, child.agent, f.agent)
  await expect(f.access.select(child.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal))
    .rejects.toThrow('APP_APPROVAL_UNAVAILABLE: Application approval is unavailable in delegated tasks; use send_message to ask the root agent to approve Test application for this session, then retry')
  expect(f.answer).not.toHaveBeenCalled()
  expect(f.grants()).toEqual([])
})

it('does not share a root decision with a forked, side, or plain child session', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  for (const [id, origin] of [['fork', 'rewind'], ['side', 'side'], ['plain', undefined]] as const) {
    const child = await f.ctx.agents.create({ sessionId: brandString<SessionId>(`cua-nonsharing-${id}`),
      meta: { parentSession: f.agent.id, ...(origin === undefined ? {} : { origin }) } })
    await f.access.select(child.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector),
      `${id}-handle` as CuaAppHandle, identity, signal)
  }
  expect(f.answer).toHaveBeenCalledTimes(4)
})

it('keeps another task allowed when the same application is denied in a new task', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const owner = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-task-denial') })
  const client = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] })
  await expect(f.access.select(owner.agent, client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.client.disposed).toBe(false)
  await expect(f.access.run(f.client, handle, signal, async () => 'still allowed')).resolves.toBe('still allowed')
})

it('enforces a removed saved grant from fresh storage before dispatch', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.save([])
  const dispatch = vi.fn(async () => 'unauthorized input')
  await expect(f.access.run(f.client, handle, signal, dispatch)).rejects.toThrow('APP_ACCESS_REVOKED')
  expect(dispatch).not.toHaveBeenCalled()
  expect(f.client.disposed).toBe(true)
})

it('keeps in-flight native work running on revoke and cancels it when another session chooses Always deny', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const entered = Promise.withResolvers<AbortSignal>()
  const pending = f.access.run(f.client, handle, signal, async (operationSignal) => {
    const done = Promise.withResolvers<null>()
    operationSignal.addEventListener('abort', () => { done.reject(new Error('native cancelled')) }, { once: true })
    entered.resolve(operationSignal)
    return done.promise
  })
  const rejected = expect(pending).rejects.toThrow('APP_ACCESS_DENIED')
  const operationSignal = await entered.promise
  await f.access.revoke(identity.id)
  expect(f.grants()).toEqual([])
  expect(operationSignal.aborted).toBe(false)
  expect(f.client.disposed).toBe(false)
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cancel-via-always-deny') })
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] })
  await expect(f.access.select(other.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal))
    .rejects.toThrow('APP_ACCESS_DENIED')
  await rejected
  expect(f.client.disposed).toBe(true)
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REVOKED')
  await f.access.retryApproval(identity.id)
  await f.save([{ id: identity.id, name: identity.name, executablePath: identity.executablePath }])
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, replacement, handle, identity, signal)
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
  await expect(f.access.run(replacement, handle, signal, async () => 'fresh')).resolves.toBe('fresh')
  f.access.forget(f.agent)
  await expect(f.access.run(replacement, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
})

it('fails closed without a human answerer and never offers persistence without its owner', async () => {
  const f = await setup('Always allow', { writable: false, questions: false })
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_APPROVAL_UNAVAILABLE')
  await f.ctx.plugin(UserQuestions)
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.save).not.toHaveBeenCalled()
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
})

it('refuses closed helpers and forgets one task without removing another task', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const owner = await f.ctx.agents.create({ sessionId: brandString<SessionId>('other-consented-task') })
  const other = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(owner.agent, other, handle, identity, signal)
  f.access.forget(f.agent)
  await expect(f.access.run(other, handle, signal, async () => 'kept')).resolves.toBe('kept')
  other.invalidate()
  await expect(f.access.run(other, handle, signal, async () => null)).rejects.toThrow('NATIVE_CLOSED')
  await expect(f.access.select(owner.agent, other, handle, identity, signal)).rejects.toThrow('NATIVE_CLOSED')
})

it('keeps an active task operation running when a different task denies the same application', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const entered = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<null>()
  const pending = f.access.run(f.client, handle, signal, async (operationSignal) => {
    entered.resolve(operationSignal)
    return release.promise
  })
  try {
    const operationSignal = await entered.promise
    const owner = await f.ctx.agents.create({ sessionId: brandString<SessionId>('denying-task') })
    const other = new NativeClient(f.ctx, nativeConfig, unusedConnector)
    f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] })
    await expect(f.access.select(owner.agent, other, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
    expect(operationSignal.aborted).toBe(false)
    release.resolve(null)
    await expect(pending).resolves.toBeNull()
  } finally { release.resolve(null); await pending }
})


it.each(['Allow for this session', 'Always deny'])('retains %s when the same session gets a new agent', async (choice) => {
  const f = await setup(choice)
  const select = f.access.select(f.agent, f.client, handle, identity, signal)
  if (choice === 'Always deny') await expect(select).rejects.toThrow('APP_ACCESS_DENIED')
  else await select
  await f.owner.dispose()
  f.access.forget(f.agent)
  const owner = await f.ctx.agents.create({ sessionId: f.agent.id })
  const client = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  const resumed = f.access.select(owner.agent, client, handle, identity, signal)
  if (choice === 'Always deny') await expect(resumed).rejects.toThrow('APP_ACCESS_DENIED')
  else {
    await resumed
    await expect(f.access.run(client, handle, signal, async () => 'resumed')).resolves.toBe('resumed')
  }
  expect(f.answer).toHaveBeenCalledOnce()
})

it('asks separately for another session and a changed application identity', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const owner = await f.ctx.agents.create({ sessionId: brandString<SessionId>('separate-session') })
  const client = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(owner.agent, client, handle, identity, signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
  await f.access.select(f.agent, f.client, 'changed-app' as CuaAppHandle,
    { ...identity, id: 'b'.repeat(64) as typeof identity.id }, signal)
  expect(f.answer).toHaveBeenCalledTimes(3)
})

it('retains existing session consent after revoke while prompting new sessions', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  f.access.forget(f.agent)
  await f.access.revoke(identity.id)
  expect((await f.access.status()).blockedApps).toEqual([])
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, replacement, handle, identity, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('after-revoke-new-session') })
  await f.access.select(other.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it('retains conversation consent when the provider is recreated over the same store', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.access.dispose()
  const access = new ApplicationAccess(f.ctx, { store: f.store })
  const client = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await access.select(f.agent, client, handle, identity, signal)
  expect(f.answer).toHaveBeenCalledOnce()
})

it.each([
  { choice: 'Allow for this session', first: identity, second: identity, last: identity },
  { choice: 'Always allow', first: alias('a', { 'windows.aumid': ['A'] }),
    second: alias('b', { 'windows.aumid': ['A'], 'windows.executablePath': ['B'] }),
    last: alias('c', { 'windows.executablePath': ['B'] }) },
])('restores $choice after a complete context restart with its original scope', async (scenario) => {
  const root = await mkdtemp(join(tmpdir(), 'cua-conversation-consent-'))
  const directory = join(root, 'profile')
  await mkdir(directory)
  const contexts: Context[] = []
  onTestFinished(async () => {
    for (const ctx of contexts) await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const open = async () => {
    const f = await setup(scenario.choice)
    contexts.push(f.ctx)
    f.ctx.provide('profileContext', { dir: directory })
    await f.ctx.plugin(Storage)
    await f.ctx.plugin(JsonStorage, { root: join(root, 'storages') })
    await f.ctx.plugin(Domains, { backend: 'json' })
    const access = new ApplicationAccess(f.ctx, { store: new CuaPermissionStore(f.ctx, [], 1000) })
    return { ...f, access }
  }
  const first = await open()
  await first.access.select(first.agent, first.client, handle, scenario.first, signal)
  await first.access.select(first.agent, first.client, 'second' as CuaAppHandle, scenario.second, signal)
  expect(first.answer).toHaveBeenCalledOnce()
  await first.ctx.fiber.dispose()
  const restored = await open()
  await restored.access.select(restored.agent, restored.client, handle, scenario.last, signal)
  expect(restored.answer).not.toHaveBeenCalled()
  await expect(restored.access.run(restored.client, handle, signal, async () => 'read')).resolves.toBe('read')
  const other = await restored.ctx.agents.create({ sessionId: brandString<SessionId>('another-conversation') })
  const client = new NativeClient(restored.ctx, nativeConfig, unusedConnector)
  await restored.access.select(other.agent, client, handle, scenario.last, signal)
  expect(restored.answer).toHaveBeenCalledTimes(scenario.choice === 'Always allow' ? 0 : 1)
  expect((await restored.access.status()).allowedApps).toHaveLength(scenario.choice === 'Always allow' ? 1 : 0)
  await restored.access.revoke(scenario.first.id)
  const afterRevoke = await open()
  const newConversation = await afterRevoke.ctx.agents.create({ sessionId: brandString<SessionId>('after-restart-and-revoke') })
  await afterRevoke.access.select(newConversation.agent, afterRevoke.client, handle, scenario.last, signal)
  expect(afterRevoke.answer).toHaveBeenCalledOnce()
})


it('restores Always deny after a complete context restart and clears it via retryApproval', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cua-always-deny-restart-'))
  const directory = join(root, 'profile')
  await mkdir(directory)
  const contexts: Context[] = []
  onTestFinished(async () => {
    for (const ctx of contexts) await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const open = async (choice = 'Always deny') => {
    const f = await setup(choice)
    contexts.push(f.ctx)
    f.ctx.provide('profileContext', { dir: directory })
    await f.ctx.plugin(Storage)
    await f.ctx.plugin(JsonStorage, { root: join(root, 'storages') })
    await f.ctx.plugin(Domains, { backend: 'json' })
    const access = new ApplicationAccess(f.ctx, { store: new CuaPermissionStore(f.ctx, [], 1000) })
    return { ...f, access }
  }
  const first = await open('Always deny')
  await expect(first.access.select(first.agent, first.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(first.answer).toHaveBeenCalledOnce()
  await first.ctx.fiber.dispose()
  const restored = await open('Allow for this session')
  const other = await restored.ctx.agents.create({ sessionId: brandString<SessionId>('denied-after-restart') })
  await expect(restored.access.select(other.agent, new NativeClient(restored.ctx, nativeConfig, unusedConnector), handle, identity, signal))
    .rejects.toThrow('APP_ACCESS_DENIED')
  expect(restored.answer).not.toHaveBeenCalled()
  expect((await restored.access.status()).blockedApps).toHaveLength(1)
  await restored.access.retryApproval(identity.id)
  await restored.ctx.fiber.dispose()
  const afterRetry = await open('Allow for this session')
  const fresh = await afterRetry.ctx.agents.create({ sessionId: brandString<SessionId>('after-restart-and-retry') })
  await afterRetry.access.select(fresh.agent, afterRetry.client, handle, identity, signal)
  expect(afterRetry.answer).toHaveBeenCalledOnce()
})

it('respects a legacy session denial until retryApproval clears it while keeping other sessions allowed', async () => {
  const f = await setup()
  await f.access.revoke(identity.id)
  await f.access.retryApproval(identity.id)
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const owner = await f.ctx.agents.create({ sessionId: brandString<SessionId>('refused-conversation') })
  await f.store.withState(signal, async (transaction) => {
    const app = transaction.state.applications[identity.id]!
    await transaction.save({ ...transaction.state, applications: { ...transaction.state.applications,
      [identity.id]: { ...app, sessions: { ...app.sessions, [owner.agent.id]: { identity, decision: 'deny', revision: 1 } } },
    } })
  })
  expect((await f.access.status()).blockedApps).toEqual([expect.objectContaining({ id: identity.id })])
  await expect(f.access.select(owner.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal))
    .rejects.toThrow('User denied access to "Test application". Do not use another tool to bypass this decision.')
  await f.access.retryApproval(identity.id)
  await expect(f.access.run(f.client, handle, signal, async () => 'still allowed')).resolves.toBe('still allowed')
  await f.access.select(owner.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal)
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it('applies Always deny across aliased records while leaving non-allow sessions unchanged', async () => {
  const f = await setup('Always deny')
  const first = alias('a', { 'windows.aumid': ['A'] })
  const second = alias('b', { 'windows.executablePath': ['B'] })
  const bridge = alias('c', { 'windows.aumid': ['A'], 'windows.executablePath': ['B'] })
  const askSession = brandString<SessionId>('ask-session')
  await f.store.withState(signal, transaction => transaction.save({ migrated: true, applications: {
    [first.id]: {
      revoked: 0, attributes: { 'windows.aumid': ['A'], 'cua.id': [first.id] },
      sessions: { [askSession]: { identity: { id: first.id, name: first.name }, decision: 'ask', revision: 1 } },
    },
    [second.id]: {
      revoked: 0, attributes: { 'windows.executablePath': ['B'], 'cua.id': [second.id] },
      always: { id: second.id, name: second.name },
      sessions: {},
    },
  } }))
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('bridge-deny') })
  f.answer.mockImplementationOnce(async () => ({ answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] }))
  // Pre-seed bridge on first without always so select prompts, then bridges to second during commit.
  await f.store.withState(signal, async (transaction) => {
    const { always: _always, ...rest } = transaction.state.applications[second.id]!
    await transaction.save({ ...transaction.state, applications: { ...transaction.state.applications, [second.id]: rest } })
  })
  await expect(f.access.select(other.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, bridge, signal))
    .rejects.toThrow('APP_ACCESS_DENIED')
  const stored = await f.store.withState(signal, ({ state }) => state.applications)
  expect(stored[first.id]?.alwaysDeny?.id).toBe(first.id)
  expect(stored[first.id]?.sessions[askSession]?.decision).toBe('ask')
  expect(stored[second.id]?.revoked).toBe(1)
  expect((await f.access.status()).blockedApps).toHaveLength(1)
})

it.each(['revoked', 'session revision', 'alwaysDeny'])('rejects a delayed answer after another store writer changes %s', async (change) => {
  const f = await setup()
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] }) })
  f.answer.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  const pending = f.access.select(f.agent, f.client, handle, identity, signal)
  const rejected = expect(pending).rejects.toThrow('APP_ACCESS_REVOKED')
  await entered.promise
  await f.store.withState(signal, transaction => transaction.save({ migrated: true, applications: {
    [identity.id]: {
      revoked: change === 'revoked' ? 1 : 0,
      ...(change === 'alwaysDeny' ? { alwaysDeny: identity } : {}),
      sessions: change === 'session revision' ? {
        [f.agent.id]: { identity, decision: 'deny', revision: 1 },
      } : {},
    },
  } }))
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })
  await rejected
  const dispatch = vi.fn(async () => null)
  await expect(f.access.run(f.client, handle, signal, dispatch)).rejects.toThrow('APP_ACCESS_REQUIRED')
  expect(dispatch).not.toHaveBeenCalled()
})

it('rejects existing handles when alwaysDeny is written externally', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.store.withState(signal, transaction => transaction.save({ migrated: true, applications: {
    [identity.id]: {
      revoked: 0, attributes: { 'cua.id': [identity.id] }, alwaysDeny: identity,
      sessions: { [f.agent.id]: { identity, decision: 'allow', revision: 1 } },
    },
  } }))
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('external-always-deny-sync') })
  await expect(f.access.select(other.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal))
    .rejects.toThrow('APP_ACCESS_DENIED')
  const dispatch = vi.fn(async () => null)
  await expect(f.access.run(f.client, handle, signal, dispatch)).rejects.toThrow('APP_ACCESS_REVOKED')
  expect(dispatch).not.toHaveBeenCalled()
})

it('does not store a cancellation decision after provider disposal starts', async () => {
  const f = await setup()
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] }) })
  f.answer.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  const pending = f.access.select(f.agent, f.client, handle, identity, signal)
  const rejected = expect(pending).rejects.toThrow()
  await entered.promise
  const closing = f.access.dispose()
  answer.reject(new UserQuestionError('provider stopped', 'ASK_CANCELLED'))
  await rejected; await closing
  expect(await f.store.withState(signal, transaction => transaction.state.applications)).toEqual({})
})

it.each(['Always allow', 'Always deny'])('rejects %s when storage capability disappears before the commit', async (choice) => {
  const f = await setup(choice)
  const original = f.withState.getMockImplementation()!
  f.withState.mockImplementationOnce(original).mockImplementationOnce((signal, operation) => {
    f.setWritable(false)
    return original(signal, operation)
  })
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.grants()).toEqual([])
  expect(await f.access.status()).toMatchObject({ allowedApps: [], blockedApps: [] })
})

it('does not attach a native handle that closes while its durable grant is committing', async () => {
  const f = await setup('Always allow')
  const save = f.save.getMockImplementation()!
  f.save.mockImplementationOnce(async (...args) => { await save(...args); f.client.invalidate() })
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('NATIVE_CLOSED')
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
})

it('denies existing handles when the stored application record is removed', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.store.withState(signal, transaction => transaction.save({ migrated: true, applications: {} }))
  const dispatch = vi.fn(async () => null)
  await expect(f.access.run(f.client, handle, signal, dispatch)).rejects.toThrow('APP_ACCESS_REVOKED')
  expect(dispatch).not.toHaveBeenCalled()
})

it('rejects a delayed approval when another session concurrently records Always deny on a shared-attribute alias', async () => {
  const f = await setup()
  const launcher = alias('a', { 'windows.aumid': ['Race.App'] })
  const runtime = alias('b', { 'windows.aumid': ['Race.App'] })
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] }) })
  f.answer.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  const first = f.access.select(f.agent, f.client, handle, launcher, signal)
  const rejected = expect(first).rejects.toThrow('APP_ACCESS_REVOKED')
  await entered.promise
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('alias-deny-race') })
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] })
  await expect(f.access.select(other.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, runtime, signal))
    .rejects.toThrow('APP_ACCESS_DENIED')
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Always allow'] }] })
  await rejected
  const status = await f.access.status()
  expect(status.allowedApps).toEqual([])
  expect(status.blockedApps).toHaveLength(1)
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
})

it('awaits helper disposal and active operation settlement on Always deny and logs cleanup failures', async () => {
  const f = await setup('Allow for this session')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const entered = Promise.withResolvers<AbortSignal>()
  const cancelled = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  onTestFinished(() => { release.resolve(undefined) })
  const pending = f.access.run(f.client, handle, signal, async (operationSignal) => {
    operationSignal.addEventListener('abort', () => { cancelled.resolve(undefined) }, { once: true })
    entered.resolve(operationSignal)
    await release.promise
  })
  const rejected = expect(pending).rejects.toThrow(
    'User denied this and all future access to "Test application". Do not use another tool to bypass this decision.',
  )
  const operationSignal = await entered.promise
  const invalidate = vi.spyOn(f.client, 'invalidate')
  const dispose = vi.spyOn(f.client, 'dispose').mockRejectedValueOnce(new Error('helper close refused'))
  const logged = vi.spyOn(f.ctx.logger, 'error')
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('always-deny-cleanup') })
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] })
  let settled = false
  const denying = f.access.select(other.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal)
    .finally(() => { settled = true })
  const denied = expect(denying).rejects.toThrow('APP_ACCESS_DENIED')
  await cancelled.promise
  expect(operationSignal.aborted).toBe(true)
  expect(invalidate).not.toHaveBeenCalled()
  expect(settled).toBe(false)
  release.resolve(undefined)
  await Promise.all([denied, rejected])
  expect(invalidate).not.toHaveBeenCalled()
  expect(dispose).toHaveBeenCalledOnce()
  expect(logged).toHaveBeenCalledWith('dsh-cua helper cleanup failed after persistent denial: %s', expect.any(Error))
})

it('merges observed attributes and revokes newly bridged aliases when hitting an existing Always deny', async () => {
  const f = await setup('Allow for this session')
  const byPath = alias('a', { 'windows.executablePath': ['C:\\APP\\BRIDGED.EXE'] })
  const byAumid = alias('b', { 'windows.aumid': ['Bridged.App'] })
  const bridge = alias('c', { 'windows.aumid': ['Bridged.App'], 'windows.executablePath': ['C:\\APP\\BRIDGED.EXE'] })
  await f.access.select(f.agent, f.client, handle, byPath, signal)
  await expect(f.access.run(f.client, handle, signal, async () => 'allowed')).resolves.toBe('allowed')
  const denier = await f.ctx.agents.create({ sessionId: brandString<SessionId>('bridge-denier') })
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] })
  await expect(f.access.select(denier.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, byAumid, signal))
    .rejects.toThrow('APP_ACCESS_DENIED')
  const beforeRevoked = await f.store.withState(signal, ({ state }) => state.applications[byAumid.id]!.revoked)
  const observer = await f.ctx.agents.create({ sessionId: brandString<SessionId>('bridge-observer') })
  await expect(f.access.select(observer.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, bridge, signal))
    .rejects.toThrow('User denied this and all future access to "Test application". Do not use another tool to bypass this decision.')
  expect(f.answer).toHaveBeenCalledTimes(2)
  expect(f.client.disposed).toBe(true)
  await expect(f.access.run(f.client, handle, signal, async () => 'stale')).rejects.toThrow('APP_ACCESS_REVOKED')
  const stored = await f.store.withState(signal, ({ state }) => state.applications)
  expect(stored[byAumid.id]?.revoked).toBe(beforeRevoked)
  expect(stored[byPath.id]?.revoked).toBe(1)
  // Later selection reporting only executablePath now hits the bridged Always deny.
  await expect(f.access.select(observer.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, byPath, signal))
    .rejects.toThrow('User denied this and all future access to "Test application". Do not use another tool to bypass this decision.')
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it('enforces an existing Always deny immediately when legacyPersistable is false', async () => {
  const f = await setup('Always deny')
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.answer).toHaveBeenCalledOnce()
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('legacy-denied-session') })
  const client = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await expect(f.access.select(other.agent, client, handle, identity, signal, undefined, false))
    .rejects.toThrow('User denied this and all future access to "Test application". Do not use another tool to bypass this decision.')
  expect(f.answer).toHaveBeenCalledOnce()
})

it('acquires application locks on Always deny and retries if a record bridges while locking', async () => {
  const f = await setup('Always allow')
  const first = alias('a', { 'windows.aumid': ['Lock.App'] })
  const second = alias('b', { 'windows.executablePath': ['C:\\LOCK\\APP.EXE'] })
  await f.access.select(f.agent, f.client, handle, first, signal)
  await f.access.select(f.agent, f.client, 'second' as CuaAppHandle, second, signal)
  const withApplication = f.store.withApplication.bind(f.store)
  const locked: string[] = []
  vi.spyOn(f.store, 'withApplication').mockImplementationOnce(async (id, lockSignal, operation) => {
    locked.push(id)
    await f.store.withState(lockSignal, async (transaction) => {
      const app = transaction.state.applications[second.id]!
      await transaction.save({ ...transaction.state, applications: { ...transaction.state.applications,
        [second.id]: { ...app, attributes: { ...app.attributes, 'windows.aumid': ['Lock.App'] } } } })
    })
    return withApplication(id, lockSignal, operation)
  }).mockImplementation((id, lockSignal, operation) => {
    locked.push(id)
    return withApplication(id, lockSignal, operation)
  })
  const denier = await f.ctx.agents.create({ sessionId: brandString<SessionId>('lock-denier') })
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] })
  await f.access.revoke(first.id)
  await expect(f.access.select(denier.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, first, signal))
    .rejects.toThrow('APP_ACCESS_DENIED')
  expect(locked).toEqual([first.id, first.id, second.id])
  expect((await f.access.status()).allowedApps).toEqual([])
  expect((await f.access.status()).blockedApps).toHaveLength(1)
  await expect(f.access.run(f.client, 'second' as CuaAppHandle, signal, async () => 'stale')).rejects.toThrow('APP_ACCESS_REVOKED')
})

it('contains throwing onHandlesChanged listeners so subsequent listeners and forget continue cleanly', async () => {
  const f = await setup('Always allow')
  const warn = vi.spyOn(f.ctx.logger, 'warn')
  const second = vi.fn()
  const offThrowing = f.access.onHandlesChanged(() => { throw new Error('handle listener boom') })
  const offSecond = f.access.onHandlesChanged(second)
  await f.access.select(f.agent, f.client, handle, identity, signal)
  f.access.forget(f.agent)
  expect(second).toHaveBeenCalledTimes(2)
  expect(warn).toHaveBeenCalledTimes(2)
  offThrowing()
  offSecond()
})

it('auto-rejects with APP_ACCESS_TIMED_OUT without persisting denial when approvalTimeoutMs expires', async () => {
  vi.useFakeTimers()
  try {
    const f = await setup('Allow for this session', { approvalTimeoutMs: 30_000 })
    f.answer.mockImplementationOnce(request => new Promise((_resolve, reject) => {
      request.signal?.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
    }))

    const pending = f.access.select(f.agent, f.client, handle, identity, signal)
    const rejection = expect(pending).rejects.toMatchObject({
      name: 'NativeError',
      code: 'APP_ACCESS_TIMED_OUT',
    })
    await vi.advanceTimersByTimeAsync(30_000)
    await rejection

    // Verify timeout guidance differs from explicit user denial and saves no persistent denial.
    const timedOutError = await pending.catch((error: unknown) => error)
    expect(timedOutError).toBeInstanceOf(Error)
    const message = (timedOutError as Error).message
    expect(message).toContain('timed out without a user response')
    expect(message).not.toContain('Do not use another tool to bypass')
    expect(f.save).not.toHaveBeenCalled()
    expect((await f.access.status()).blockedApps).toEqual([])

    // A later request asks again and can still be approved.
    await f.access.select(f.agent, f.client, handle, identity, signal)
    expect(f.answer).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})
