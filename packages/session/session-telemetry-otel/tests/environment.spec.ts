import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The packed worker runtime supplies a partial `node:os`; missing readers must
 * cost only their own facts, never the backend's activation.
 */

const available = vi.hoisted(() => ({ totalmem: true, cpus: true, arch: true }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    get totalmem() { return available.totalmem ? actual.totalmem : undefined },
    get cpus() { return available.cpus ? actual.cpus : undefined },
    get arch() { return available.arch ? actual.arch : undefined },
  }
})

const { sessionLogEnvironment } = await import('../src/environment.ts')

describe('sessionLogEnvironment on a partial node:os', () => {
  beforeEach(() => {
    available.totalmem = true
    available.cpus = true
    available.arch = true
  })

  it('reports every fact when the host module is complete', () => {
    const facts = sessionLogEnvironment()
    expect(facts.os_name).toBeTypeOf('string')
    expect(facts.os_version).toContain(' ')
    expect(facts.os_arch).toBeTypeOf('string')
    expect(facts.app_arch).toBeTypeOf('string')
    expect(facts.cpu_logical_count).toBeGreaterThan(0)
    expect(facts.memory_total_bytes).toBeGreaterThan(0)
  })

  it('omits only the facts whose reader is missing', () => {
    available.totalmem = false
    const withoutMemory = sessionLogEnvironment()
    expect(withoutMemory).not.toHaveProperty('memory_total_bytes')
    expect(withoutMemory.os_name).toBeTypeOf('string')
    expect(withoutMemory.cpu_logical_count).toBeGreaterThan(0)

    available.cpus = false
    const withoutCpu = sessionLogEnvironment()
    expect(withoutCpu).not.toHaveProperty('cpu_logical_count')
    expect(withoutCpu).not.toHaveProperty('cpu_model')
    expect(withoutCpu.os_arch).toBeTypeOf('string')

    available.arch = false
    const withoutArch = sessionLogEnvironment()
    expect(withoutArch).not.toHaveProperty('os_arch')
    expect(withoutArch).not.toHaveProperty('app_arch')
    expect(withoutArch.os_name).toBeTypeOf('string')
  })
})
