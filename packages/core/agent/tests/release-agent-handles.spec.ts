/** Shared teardown for owned Agent handles. @module */
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent, type AgentHandle } from '@deepseek-ai/dsh-agent'

function handle(dispose: () => Promise<void>): AgentHandle {
  return { agent: { id: 'agent' } as Agent, dispose }
}

async function registry(): Promise<AgentRegistry> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  return ctx.agents
}

describe('AgentRegistry.release', () => {
  it('resolves without draining or disposing when no handle is held', async () => {
    const agents = await registry()
    const drain = vi.fn(() => Promise.resolve())
    await agents.release([], drain, 'failed')
    expect(drain).not.toHaveBeenCalled()
  })

  it('drains every Agent before disposing the handles', async () => {
    const agents = await registry()
    const order: string[] = []
    const first = handle(async () => { order.push('dispose:first') })
    const second = handle(async () => { order.push('dispose:second') })
    await agents.release([first, second], async (drained) => {
      order.push(`drain:${drained.length}`)
      await Promise.resolve()
    }, 'failed')
    expect(order[0]).toBe('drain:2')
    expect(order.slice(1).sort()).toEqual(['dispose:first', 'dispose:second'])
  })

  it('disposes every handle without a drain callback', async () => {
    const agents = await registry()
    const dispose = vi.fn(() => Promise.resolve())
    await agents.release([handle(dispose)])
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('groups drain and disposal failures while still disposing every handle', async () => {
    const agents = await registry()
    const later = new Error('dispose failed')
    const second = vi.fn(() => Promise.reject(later))
    const first = vi.fn(() => Promise.resolve())
    const failure: unknown = await agents.release(
      [handle(first), handle(second)],
      () => Promise.reject(new Error('drain failed')),
      'release failed',
    ).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AggregateError)
    if (!(failure instanceof AggregateError)) throw new Error('expected an aggregate release failure')
    expect(failure.message).toBe('release failed')
    expect(failure.errors.map(String)).toEqual(['Error: drain failed', 'Error: dispose failed'])
    expect(first).toHaveBeenCalledOnce()
    expect(second).toHaveBeenCalledOnce()
  })
})
