/** Shared teardown for owned Agent handles. @module */
import { describe, expect, it, vi } from 'vitest'
import { releaseAgentHandles, type Agent, type AgentHandle } from '@deepseek-ai/dsh-agent'

function handle(dispose: () => Promise<void>): AgentHandle {
  return { agent: { id: 'agent' } as Agent, dispose }
}

describe('releaseAgentHandles', () => {
  it('resolves without draining or disposing when no handle is held', async () => {
    const drain = vi.fn(() => Promise.resolve())
    await releaseAgentHandles([], drain, 'failed')
    expect(drain).not.toHaveBeenCalled()
  })

  it('drains every Agent before disposing the handles', async () => {
    const order: string[] = []
    const first = handle(async () => { order.push('dispose:first') })
    const second = handle(async () => { order.push('dispose:second') })
    await releaseAgentHandles([first, second], async (agents) => {
      order.push(`drain:${agents.length}`)
      await Promise.resolve()
    }, 'failed')
    expect(order[0]).toBe('drain:2')
    expect(order.slice(1).sort()).toEqual(['dispose:first', 'dispose:second'])
  })

  it('disposes every handle without a drain callback', async () => {
    const dispose = vi.fn(() => Promise.resolve())
    await releaseAgentHandles([handle(dispose)])
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('groups drain and disposal failures while still disposing every handle', async () => {
    const later = new Error('dispose failed')
    const second = vi.fn(() => Promise.reject(later))
    const first = vi.fn(() => Promise.resolve())
    const failure: unknown = await releaseAgentHandles(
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
