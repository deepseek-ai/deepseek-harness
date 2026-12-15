/** System-input approval timeout and CUA approvalTimeoutMs config schema tests. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionId } from '@deepseek-ai/dsh-session'
import UserQuestions, { type AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import type { AskUserQuestionRequestEvent } from '@deepseek-ai/dsh-user-questions/types'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { CuaConfig } from '../src/index.ts'
import { SystemInputControl } from '../src/system-input.ts'

describe('CuaConfig.approvalTimeoutMs', () => {
  it('defaults to 30_000, accepts 0 or false to disable, and rejects invalid values', () => {
    expect(CuaConfig({}).approvalTimeoutMs).toBe(30_000)
    expect(CuaConfig({ approvalTimeoutMs: 15_000 }).approvalTimeoutMs).toBe(15_000)
    expect(CuaConfig({ approvalTimeoutMs: 0 }).approvalTimeoutMs).toBe(0)
    expect(CuaConfig({ approvalTimeoutMs: false }).approvalTimeoutMs).toBe(false)
    for (const invalid of [-1, 1.5, 2_147_483_648, '30000', true]) {
      expect(() => CuaConfig({ approvalTimeoutMs: invalid } as Record<string, unknown>)).toThrow()
    }
  })
})

describe('SystemInputControl approval timeout', () => {
  it('throws SYSTEM_INPUT_APPROVAL_TIMED_OUT without caching denial for the session', async () => {
    vi.useFakeTimers()
    try {
      const ctx = new Context()
      onTestFinished(() => ctx.fiber.dispose())
      await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
      await mountAgentLoopTestHarness(ctx)
      await ctx.plugin(UserQuestions)
      const owner = await ctx.agents.create({ sessionId: brandString<SessionId>('cua-system-input-timeout') })
      const seen: AskUserQuestionRequestEvent[] = []
      const answer = vi.fn<(request: AskUserQuestionRequestEvent) => Promise<AskUserQuestionAnswer>>()
        .mockImplementationOnce((request) => {
          seen.push(request)
          return new Promise((_resolve, reject) => {
            request.signal?.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
          })
        })
        .mockImplementationOnce(async (request) => {
          seen.push(request)
          return { answers: [{ id: 'cua-system-input', selected: ['Allow for this session'] }] }
        })
      ctx.on('user-questions/request', answer)

      const control = new SystemInputControl(ctx, true, 30_000)
      const first = control.resolve(owner.agent, true)
      expect(first.useSystemInput).toBe(true)
      expect(first.prepare).toBeDefined()

      const pending = first.prepare!(new AbortController().signal)
      const rejection = expect(pending).rejects.toMatchObject({
        name: 'NativeError',
        code: 'SYSTEM_INPUT_APPROVAL_TIMED_OUT',
      })
      await vi.advanceTimersByTimeAsync(30_000)
      await rejection
      expect(seen[0]?.wait).toEqual({ id: expect.any(String) as string, timeoutMs: 30_000, onTimeout: 'reject' })

      // Timeout is not cached as a session denial, so a later request asks again and can succeed.
      const second = control.resolve(owner.agent, true)
      expect(second.prepare).toBeDefined()
      await expect(second.prepare!(new AbortController().signal)).resolves.toBeUndefined()
      expect(answer).toHaveBeenCalledTimes(2)
      expect(control.resolve(owner.agent, true).prepare).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('omits blocking timeout when approvalTimeoutMs is disabled', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await mountAgentLoopTestHarness(ctx)
    await ctx.plugin(UserQuestions)
    const owner = await ctx.agents.create({ sessionId: brandString<SessionId>('cua-system-input-no-timeout') })
    const seen: AskUserQuestionRequestEvent[] = []
    ctx.on('user-questions/request', async (request) => {
      seen.push(request)
      return { answers: [{ id: 'cua-system-input', selected: ['Allow for this session'] }] }
    })

    const control = new SystemInputControl(ctx, true, undefined)
    const route = control.resolve(owner.agent, true)
    await route.prepare!(new AbortController().signal)
    expect(seen[0]?.wait).toBeUndefined()
  })
})
