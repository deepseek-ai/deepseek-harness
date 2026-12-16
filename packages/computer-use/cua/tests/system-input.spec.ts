/** System-input approval timeout and CUA approvalTimeoutMs config schema tests. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionId } from '@deepseek-ai/dsh-session'
import UserQuestions, { type AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { CuaConfig } from '../src/index.ts'
import { SystemInputControl } from '../src/system-input.ts'

describe('CuaConfig.approvalTimeoutMs', () => {
  it('defaults to 30 seconds and accepts a positive duration or false', () => {
    expect(CuaConfig({}).approvalTimeoutMs).toBe(30_000)
    expect(CuaConfig({ approvalTimeoutMs: 15_000 }).approvalTimeoutMs).toBe(15_000)
    expect(CuaConfig({ approvalTimeoutMs: false }).approvalTimeoutMs).toBe(false)
    for (const invalid of [0, -1, 1.5, 2_147_483_648, '30000', true]) {
      expect(() => CuaConfig({ approvalTimeoutMs: invalid } as Record<string, unknown>)).toThrow()
    }
  })
})

it('asks again after a system input approval times out without caching a denial', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(UserQuestions)
  const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>('cua-system-input-timeout') })
  const answer = vi.fn<() => Promise<AskUserQuestionAnswer>>()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce({ answers: [{ id: 'cua-system-input', selected: ['Allow for this session'] }] })
  ctx.on('user-questions/request', answer)
  const control = new SystemInputControl(ctx, true, 30_000)
  const nativeClient = { request: vi.fn() }
  const prepare = () => control.resolve(agent, true, nativeClient).prepare!(new AbortController().signal)
  vi.useFakeTimers()
  try {
    const rejection = expect(prepare()).rejects.toMatchObject({
      name: 'NativeError',
      code: 'SYSTEM_INPUT_APPROVAL_TIMED_OUT',
    })
    await vi.advanceTimersByTimeAsync(30_000)
    await rejection
  } finally {
    vi.useRealTimers()
  }
  await expect(prepare()).resolves.toBeUndefined()
  expect(answer).toHaveBeenCalledTimes(2)
  expect(control.resolve(agent, true, nativeClient).prepare).toBeUndefined()
})
