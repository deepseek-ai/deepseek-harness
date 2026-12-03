/** Cold parent-catalog observations beside fork children with tool-heavy inherited histories. */

import { performance } from 'node:perf_hooks'
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SESSION_FORMAT_VERSION, type SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionQueryEngine from '@deepseek-ai/dsh-session-query'
import SubagentRuntime, { SUBAGENT_DESCRIPTOR_VERSION } from '@deepseek-ai/dsh-subagent'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import { PARENT_ID, syntheticHistory, TIME_ZERO, WORKLOAD } from './workload.ts'

/** Two complete catalog reads in one fresh Host, with each parent observation released. */
export interface CatalogReport {
  readonly totalMs: number
  readonly firstMs: number
  readonly repeatMs: number
  readonly cpuUserMs: number
  readonly cpuSystemMs: number
  readonly children: number
  readonly peakRssMb: number
}

class CatalogQuery extends SessionQueryEngine {
  override searchSessions(): Promise<never> {
    return Promise.reject(new Error('search is outside the child-catalog benchmark'))
  }
  override searchEvents(): Promise<never> {
    return Promise.reject(new Error('search is outside the child-catalog benchmark'))
  }
}

async function seed(ctx: Context): Promise<void> {
  const memory = new Context()
  try {
    await memory.plugin(MemorySessionDataService)
    await seedFrom(ctx, memory)
  } finally {
    await memory.fiber.dispose()
  }
}

async function seedFrom(ctx: Context, memory: Context): Promise<void> {
  const inherited = await syntheticHistory(memory, WORKLOAD.childHistoryTurns)
  const catalog: SessionEvent[] = []
  for (let child = 0; child < WORKLOAD.children; child++) {
    const id = brandString<SessionId>('bench-child-' + String(child))
    catalog.push({
      type: 'subagent/catalog', seq: SessionSeq(child), time: TIME_ZERO + child,
      data: { version: 0, childId: id, childCreatedAt: TIME_ZERO + child,
        mode: 'continuable', label: 'Synthetic child ' + String(child) },
    })
    const events: SessionEvent[] = [
      ...inherited,
      { type: 'session/end-seed', seq: SessionSeq(inherited.length), time: TIME_ZERO + inherited.length, data: { inherited: true } },
      { type: 'subagent/descriptor', seq: SessionSeq(inherited.length + 1), time: TIME_ZERO + inherited.length + 1, data: {
        version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'continuable', provider: 'fork', label: 'Synthetic child ' + String(child),
      } },
    ]
    const handle = await ctx.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION, id, createdAt: TIME_ZERO + child, cwd: '/bench',
      parentSession: PARENT_ID, isSeeded: true, origin: 'subagent', delegationDepth: 1,
    }, { inheritedEventCount: SessionLogOffset(inherited.length) })
    try {
      await handle.append(events)
      await handle.flush()
    } finally { await handle.close() }
  }
  const parent = await ctx.sessionPersistence.create({
    version: SESSION_FORMAT_VERSION, id: PARENT_ID, createdAt: TIME_ZERO, cwd: '/bench',
    isSeeded: false,
  })
  try {
    await parent.append(catalog)
    await parent.flush()
  } finally { await parent.close() }
}

async function run(root: string, mode: string): Promise<CatalogReport | { seeded: true }> {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(JsonlSessionPersistence, { root, compression: 'zstd' })
    await ctx.plugin(CatalogQuery)
    provideWorkingDirectoryFixture(ctx, '/bench')
    await ctx.plugin(SubagentRuntime)
    if (mode === 'seed') {
      await seed(ctx)
      return { seeded: true }
    }
    const readCatalog = async () => {
      using observation = await ctx.sessionQuery.observeSession(PARENT_ID)
      const catalog = observation.projections?.values.subagentCatalog
      if (catalog === undefined) throw new Error('child-catalog projection is unavailable')
      return catalog
    }
    const cpuStart = process.cpuUsage()
    const start = performance.now()
    const first = await readCatalog()
    const firstDone = performance.now()
    const repeated = await readCatalog()
    const end = performance.now()
    const cpu = process.cpuUsage(cpuStart)
    if (first.length !== WORKLOAD.children || repeated.length !== WORKLOAD.children) {
      throw new Error('child-catalog benchmark did not reach the complete healthy catalog')
    }
    return {
      totalMs: end - start, firstMs: firstDone - start, repeatMs: end - firstDone,
      cpuUserMs: cpu.user / 1_000, cpuSystemMs: cpu.system / 1_000,
      children: first.length, peakRssMb: process.resourceUsage().maxRSS / 1_024,
    }
  } finally { await ctx.fiber.dispose() }
}

assertBuiltBenchmarkRuntime(import.meta.url, Object.fromEntries([
  '@deepseek-ai/dsh-subagent', '@deepseek-ai/dsh-session-query',
  '@deepseek-ai/dsh-session-persistence-jsonl',
].map(name => [name, import.meta.resolve(name)])))
const [root, mode] = process.argv.slice(2)
if (root === undefined || (mode !== 'seed' && mode !== 'catalog')) {
  throw new Error('usage: child-catalog.worker.js <root> <seed|catalog>')
}
process.stdout.write(JSON.stringify(await run(root, mode)) + '\n')
