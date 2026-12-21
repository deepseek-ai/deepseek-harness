/** First-use notice gating, dedicated profile persistence, skipping, expiry, and cross-session dismissal. */
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import * as Domains from '@deepseek-ai/dsh-storage-domain'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import Subprocess from '@deepseek-ai/dsh-subprocess'
import UserQuestions, { UserQuestionError, type AskUserQuestionAnswer, type AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import type { AskUserQuestionRequestEvent } from '@deepseek-ai/dsh-user-questions/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { bindSubagentActivation } from '../../../subagent/subagent/tests/manager-internals.ts'
import { ApplicationAccess, ApplicationAuthorizationResult } from '../src/application-access.ts'
import type { CuaApplicationGrant } from '../src/application-types.ts'
import { CUA_FIRST_USE_MACOS_DETAIL, CUA_FIRST_USE_QUESTION, CUA_FIRST_USE_QUESTION_ID } from '../src/first-use.ts'
import * as Cua from '../src/index.ts'
import type { NativeChannel } from '../src/native-client.ts'
import { CuaPermissionStore } from '../src/permission-store.ts'
import { permissionFixture } from './permission-fixture.ts'

const existingGrant: CuaApplicationGrant = {
  id: ApplicationAuthorizationResult.shape.id.parse('a'.repeat(64)),
  name: 'Calculator',
  executablePath: '/Applications/Calculator.app/Contents/MacOS/Calculator',
}

async function setup(options: {
  questions?: boolean
  initial?: readonly CuaApplicationGrant[]
  profileDir?: string
  storageRoot?: string
  approvalTimeoutMs?: number
  macos?: boolean
} = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(SubagentRuntime)
  if (options.questions !== false) await ctx.plugin(UserQuestions)
  if (options.profileDir !== undefined && options.storageRoot !== undefined) {
    await ctx.plugin(Storage)
    await ctx.plugin(JsonStorage, { root: options.storageRoot })
    await ctx.plugin(Domains, { backend: 'json' })
    ctx.provide('profileContext', { name: 'test', dir: options.profileDir })
  }
  await ctx.plugin(Cua, { enabled: true })
  const owner = await ctx.agents.create({ sessionId: brandString<SessionId>('cua-first-use-root') })
  const store = options.profileDir !== undefined
    ? new CuaPermissionStore(ctx, options.initial ?? [], 1000)
    : permissionFixture(ctx, options.initial).store
  const access = new ApplicationAccess(ctx, { store, approvalTimeoutMs: options.approvalTimeoutMs, macos: options.macos })
  const confirmFirstUse = (agent: typeof owner.agent, signal: AbortSignal) => access.confirmFirstUse(agent, signal)
  return { ctx, agent: owner.agent, store, access, confirmFirstUse }
}

function createFakeChannel(onRequest: (method: string) => unknown): NativeChannel {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const closed = Promise.withResolvers<undefined>()
  let buffer = ''
  stdin.setEncoding('utf8')
  stdin.on('data', (chunk: string) => {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line.length > 0) {
        const message = JSON.parse(line) as { id: string; method: string }
        const result = onRequest(message.method)
        stdout.write(`${JSON.stringify({ id: message.id, result })}\n`)
      }
      newline = buffer.indexOf('\n')
    }
  })
  const close = () => {
    stdin.end()
    stdout.end()
    closed.resolve(undefined)
  }
  return {
    stdin,
    stdout,
    done: closed.promise.then(() => undefined),
    close,
    waitForClose: () => closed.promise.then(() => undefined),
  }
}

it('asks once and persists dismissal across reloads in the same profile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-first-use-'))
  const storageRoot = join(root, 'storages')
  const profileDir = join(root, 'profile')
  await mkdir(profileDir)
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const first = await setup({ profileDir, storageRoot })
  const ask = vi.fn(async ({ questions }: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> => ({
    answers: [{ id: questions[0]!.id, selected: [questions[0]!.options?.[0]?.label ?? 'Got it'] }],
  }))
  first.ctx.on('user-questions/request', ask)
  expect(await first.confirmFirstUse(first.agent, new AbortController().signal)).toBe(true)
  expect(await first.confirmFirstUse(first.agent, new AbortController().signal)).toBe(false)
  expect(ask).toHaveBeenCalledOnce()
  expect(ask.mock.calls[0]?.[0].questions[0]?.id).toBe(CUA_FIRST_USE_QUESTION_ID)
  // The dismissal is saved without blocking the call.
  await vi.waitFor(async () => {
    expect(await first.store.withState(new AbortController().signal, ({ state }) => state.firstUseDismissed)).toBe(true)
  })

  // A fresh provider instance on the same profile remembers the dismissal.
  const second = await setup({ profileDir, storageRoot })
  const secondAsk = vi.fn(async () => ({ answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: ['Got it'] }] }))
  second.ctx.on('user-questions/request', secondAsk)
  await second.confirmFirstUse(second.agent, new AbortController().signal)
  expect(secondAsk).not.toHaveBeenCalled()
})

it.each([
  [false, CUA_FIRST_USE_QUESTION.detail],
  [true, CUA_FIRST_USE_MACOS_DETAIL],
])('sends the system permission hint only from a macOS Host (macos=%s)', async (macos, detail) => {
  const f = await setup({ macos })
  const ask = vi.fn(async ({ questions }: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> => ({
    answers: [{ id: questions[0]!.id, selected: ['Got it'] }],
  }))
  f.ctx.on('user-questions/request', ask)
  await f.confirmFirstUse(f.agent, new AbortController().signal)
  expect(ask.mock.calls[0]?.[0].questions[0]?.detail).toBe(detail)
})

it('treats profiles with stored applications as past first use', async () => {
  const f = await setup({ initial: [existingGrant] })
  const ask = vi.fn(async () => ({ answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: ['Got it'] }] }))
  f.ctx.on('user-questions/request', ask)
  await f.confirmFirstUse(f.agent, new AbortController().signal)
  expect(ask).not.toHaveBeenCalled()
})

it('skips without persisting for subagents and headless hosts without an answerer', async () => {
  const headless = await setup({ questions: false })
  await headless.confirmFirstUse(headless.agent, new AbortController().signal)

  const f = await setup()
  const child = await f.ctx.agents.create({
    sessionId: brandString<SessionId>('cua-first-use-child'),
    meta: { origin: 'subagent', parentSession: f.agent.id },
  })
  bindSubagentActivation(f.ctx, child.agent, f.agent)

  // No answerer registered yet: both subagent and root skip without persisting.
  await f.confirmFirstUse(child.agent, new AbortController().signal)
  await f.confirmFirstUse(f.agent, new AbortController().signal)

  // Once an interactive answerer attaches, the subagent still skips, while the root Session prompts.
  const ask = vi.fn(async ({ questions }: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> => ({
    answers: [{ id: questions[0]!.id, selected: [questions[0]!.options?.[0]?.label ?? 'Got it'] }],
  }))
  f.ctx.on('user-questions/request', ask)
  await f.confirmFirstUse(child.agent, new AbortController().signal)
  expect(ask).not.toHaveBeenCalled()
  await f.confirmFirstUse(f.agent, new AbortController().signal)
  expect(ask).toHaveBeenCalledOnce()
})

it('dismisses concurrent prompts in other Sessions together once any Session dismisses', async () => {
  const f = await setup()
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-first-use-second') })
  const waiters = new Map<SessionId, {
    answer: PromiseWithResolvers<AskUserQuestionAnswer>
    aborted: PromiseWithResolvers<undefined>
  }>()
  const bothAsked = Promise.withResolvers<undefined>()
  f.ctx.on('user-questions/request', async (request) => {
    const id = request.agent!.id
    const answer = Promise.withResolvers<AskUserQuestionAnswer>()
    const aborted = Promise.withResolvers<undefined>()
    waiters.set(id, { answer, aborted })
    request.signal?.addEventListener('abort', () => {
      aborted.resolve(undefined)
      answer.reject(new UserQuestionError('aborted', 'ASK_ABORTED'))
    }, { once: true })
    if (waiters.size === 2) bothAsked.resolve(undefined)
    return answer.promise
  })

  const firstRun = f.confirmFirstUse(f.agent, new AbortController().signal)
  const secondRun = f.confirmFirstUse(other.agent, new AbortController().signal)
  await bothAsked.promise

  waiters.get(f.agent.id)!.answer.resolve({
    answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: ['Got it'] }],
  })
  await Promise.all([firstRun, secondRun, waiters.get(other.agent.id)!.aborted.promise])
})

it('does not persist or dismiss other Sessions when one Session aborts its own wait', async () => {
  const f = await setup()
  const other = await f.ctx.agents.create({ sessionId: brandString<SessionId>('cua-first-use-other') })
  const waiters = new Map<SessionId, PromiseWithResolvers<AskUserQuestionAnswer>>()
  const bothAsked = Promise.withResolvers<undefined>()
  f.ctx.on('user-questions/request', async (request) => {
    const answer = Promise.withResolvers<AskUserQuestionAnswer>()
    waiters.set(request.agent!.id, answer)
    request.signal?.addEventListener('abort', () => {
      answer.reject(new UserQuestionError('aborted', 'ASK_ABORTED'))
    }, { once: true })
    if (waiters.size === 2) bothAsked.resolve(undefined)
    return answer.promise
  })

  const controller = new AbortController()
  const firstRun = f.confirmFirstUse(f.agent, controller.signal)
  const secondRun = f.confirmFirstUse(other.agent, new AbortController().signal)
  await bothAsked.promise

  controller.abort()
  await expect(firstRun).rejects.toMatchObject({ code: 'ASK_ABORTED' })

  // The other Session remains pending until it is dismissed itself.
  let secondSettled = false
  void secondRun.then(() => { secondSettled = true })
  await Promise.resolve()
  expect(secondSettled).toBe(false)

  waiters.get(other.agent.id)!.resolve({
    answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: ['Got it'] }],
  })
  await secondRun
})

it('treats cancel as dismissal and closes a parallel notice in the same Session', async () => {
  const f = await setup()
  const answers: PromiseWithResolvers<AskUserQuestionAnswer>[] = []
  const bothAsked = Promise.withResolvers<undefined>()
  const listener = vi.fn(async (request: AskUserQuestionRequest) => {
    const answer = Promise.withResolvers<AskUserQuestionAnswer>()
    answers.push(answer)
    request.signal?.addEventListener('abort', () => {
      answer.reject(new UserQuestionError('aborted', 'ASK_ABORTED'))
    }, { once: true })
    if (answers.length === 2) bothAsked.resolve(undefined)
    return answer.promise
  })
  f.ctx.on('user-questions/request', listener)

  const first = f.confirmFirstUse(f.agent, new AbortController().signal)
  const second = f.confirmFirstUse(f.agent, new AbortController().signal)
  await bothAsked.promise

  answers[0]!.reject(new UserQuestionError('cancelled', 'ASK_CANCELLED'))
  await Promise.all([first, second])
  await f.confirmFirstUse(f.agent, new AbortController().signal)
  expect(listener).toHaveBeenCalledTimes(2)
})

it('closes an unanswered notice at the approval timeout without saving, then shows it again', async () => {
  const f = await setup({ approvalTimeoutMs: 20 })
  const listener = vi.fn(async (request: AskUserQuestionRequestEvent) => {
    const answer = Promise.withResolvers<AskUserQuestionAnswer>()
    request.signal?.addEventListener('abort', () => {
      answer.reject(new UserQuestionError('aborted', 'ASK_ABORTED'))
    }, { once: true })
    return answer.promise
  })
  f.ctx.on('user-questions/request', listener)

  expect(await f.confirmFirstUse(f.agent, new AbortController().signal)).toBe(false)
  expect(listener.mock.calls[0]?.[0].timeout).toBeDefined()
  expect(await f.store.withState(new AbortController().signal, ({ state }) => state.firstUseDismissed)).toBeUndefined()

  await f.confirmFirstUse(f.agent, new AbortController().signal)
  expect(listener).toHaveBeenCalledTimes(2)
})

it('rethrows a failure of the question service unchanged', async () => {
  const f = await setup()
  f.ctx.on('user-questions/request', async () => ({ answers: [] }))
  vi.spyOn(f.ctx.get('userQuestions')!, 'ask').mockRejectedValue(new Error('question service failed'))
  await expect(f.confirmFirstUse(f.agent, new AbortController().signal)).rejects.toThrow('question service failed')
})

it('continues when the dismissal cannot be saved', async () => {
  const f = await setup()
  const ask = vi.fn(async ({ questions }: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> => ({
    answers: [{ id: questions[0]!.id, selected: ['Got it'] }],
  }))
  f.ctx.on('user-questions/request', ask)
  const warn = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => {})
  const stored = vi.spyOn(f.store, 'withState')
  const withState = stored.getMockImplementation()!
  stored.mockImplementation((signal, operation) => withState(signal, transaction =>
    operation({ ...transaction, save: () => Promise.reject(new Error('disk full')) })))

  await f.confirmFirstUse(f.agent, new AbortController().signal)
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('cua first-use dismissal was not saved: %s', expect.any(Error)) })
  // The notice stays dismissed for this provider instance.
  await f.confirmFirstUse(f.agent, new AbortController().signal)
  expect(ask).toHaveBeenCalledOnce()
})

it.each([false, true])('emits first-use notice on getApp and applies the default timeout only when ui-cua is mounted (uiCua=%s)', async (withUiCua) => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(ComputerUseRegistry)
  await ctx.plugin(Subprocess, [])
  await ctx.plugin(UserQuestions)
  if (withUiCua) await ctx.plugin(Cua, { enabled: true })

  const events: string[] = []
  await ctx.plugin({
    name: 'test-cua-first-use-provider',
    inject: ['computerUse', 'subprocess', 'tools', 'systemPrompt', 'agents'],
    Config: Cua.CuaConfig,
    apply(owner: Context, config: Cua.CuaConfig) {
      Cua.installCua(owner, config, {
        helperPath: resolve('unused-cua-helper'),
        createChannel: () => createFakeChannel((method) => {
          events.push(`native:${method}`)
          return {
            appHandle: 'app-1',
            name: 'Calculator',
            running: true,
            authorization: {
              id: 'a'.repeat(64),
              name: 'Calculator',
              executablePath: '/Applications/Calculator.app/Contents/MacOS/Calculator',
            },
          }
        }),
        permissionParameters: (_method, permission, locale) => ({ permission, locale }),
        getGuidance: () => 'Fixture CUA guidance',
        capabilities: {
          platform: 'macos',
          methods: ['getCapabilities', 'getApp'],
          appLevelAccessibility: true,
          keyboard: ['app'],
          browser: false,
          coordinateSpace: 'screenshot-pixels',
        },
      })
    },
  }, { agentPreset: false })

  ctx.on('user-questions/request', async ({ questions, timeout }) => {
    const id = questions[0]!.id
    events.push(`question:${id}${timeout === undefined ? '' : ':timed'}`)
    return { answers: [{ id, selected: [questions[0]!.options?.[0]?.label ?? 'Got it'] }] }
  })

  const owner = await ctx.agents.create({ sessionId: brandString<SessionId>('cua-first-use-e2e') })
  const execution = await ctx.agents.withInitiator(owner.agent, () => ctx.tools.execute({
    agent: owner.agent,
    calls: [{
      type: 'tool-call',
      name: 'cua',
      id: brandString<ToolCallId>('cua-first-use-call'),
      arguments: JSON.stringify({ method: 'getApp', params: { selector: 'Calculator' } }),
    }],
    signal: new AbortController().signal,
  }))
  expect(execution.results[0]?.result.isError).toBe(false)

  expect(events).toEqual(withUiCua
    ? ['question:cua-first-use:timed', 'native:getApp', 'question:cua-app-access']
    : ['native:getApp', 'question:cua-app-access'])
})

it('keeps the notice icon identical to the package icon', async () => {
  const [packageIcon, noticeIcon] = await Promise.all([
    readFile(new URL('../icon.svg', import.meta.url)),
    readFile(new URL('../src/client/assets/icon.svg', import.meta.url)),
  ])
  expect(noticeIcon.equals(packageIcon)).toBe(true)
})
