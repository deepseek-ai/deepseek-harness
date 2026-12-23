/** Isolated worker that seeds a header-only Session corpus over project directories or measures Workspace registry startup over it. */

import { mkdir, rm, writeFile } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { dirname, join, sep } from 'node:path'
import { performance } from 'node:perf_hooks'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SESSION_FORMAT_VERSION, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import { generationLogPath, toHeaderLine } from '../../packages/session/session-persistence-jsonl/src/format.ts'
import { compressZstdFrame } from '../../packages/session/session-persistence-jsonl/src/zstd.ts'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import { forEachConcurrently } from './synthetic-corpus.ts'
import { EXISTING_PROJECTS, PROJECTS, SESSIONS } from './workspace-corpus.ts'

const TIME_ZERO = 1_700_000_000_000

/** Corpus filesystem calls of one interval, counted at `node:fs/promises`. */
export interface FsCalls {
  /** `readdir` calls under the persistence root. */
  readonly readdir: number
  /** `realpath` calls under the project directories. */
  readonly realpath: number
  /** Largest number of those `realpath` calls in flight at once. */
  readonly maxRealpathInFlight: number
}

/** Seeding report: the corpus and the filesystem calls of the registry startup that groups it into Workspaces. */
export interface SeedReport {
  readonly mode: 'seed'
  readonly sessions: number
  readonly projects: number
  readonly workspaces: number
  readonly calls: FsCalls
}

/** Cold `sessionPersistence.list()` in a fresh process. */
export interface ListReport {
  readonly mode: 'list'
  readonly listMs: number
  readonly listCpuMs: number
  readonly sessions: number
  readonly calls: FsCalls
}

/** Workspace registry startup in a fresh process over an initialized registry. */
export interface BootReport {
  readonly mode: 'boot'
  readonly bootMs: number
  readonly bootCpuMs: number
  readonly workspaces: number
  readonly members: number
  readonly calls: FsCalls
  readonly peakRssMb: number
}

/** Any worker report. */
export type WorkspaceStartupReport = SeedReport | ListReport | BootReport

const counted = { readdir: 0, realpath: 0, realpathInFlight: 0, maxRealpathInFlight: 0 }

/** Whether `path` is `directory` or lies below it. */
function within(directory: string, path: unknown): boolean {
  return typeof path === 'string' && (path === directory || path.startsWith(directory + sep))
}

/**
 * Count corpus calls through the built packages' live `node:fs/promises` bindings without changing their results:
 * `readdir` under the persistence root and `realpath` under the project directories.
 */
function countFsCalls(root: string): void {
  const sessions = join(root, 'sessions')
  const projects = join(root, 'projects')
  const fsPromises = createRequire(import.meta.url)('node:fs/promises') as typeof import('node:fs/promises')
  const { readdir, realpath } = fsPromises
  Object.assign(fsPromises, {
    readdir: (...args: Parameters<typeof readdir>) => {
      if (within(sessions, args[0])) counted.readdir++
      return readdir(...args)
    },
    realpath: async (...args: Parameters<typeof realpath>) => {
      if (!within(projects, args[0])) return await realpath(...args)
      counted.realpath++
      counted.maxRealpathInFlight = Math.max(counted.maxRealpathInFlight, ++counted.realpathInFlight)
      try {
        return await realpath(...args)
      } finally {
        counted.realpathInFlight--
      }
    },
  })
  syncBuiltinESMExports()
}

function takeCalls(): FsCalls {
  const calls = { readdir: counted.readdir, realpath: counted.realpath, maxRealpathInFlight: counted.maxRealpathInFlight }
  Object.assign(counted, { readdir: 0, realpath: 0, maxRealpathInFlight: 0 })
  return calls
}

function cpuMs(): number {
  const usage = process.cpuUsage()
  return (usage.user + usage.system) / 1_000
}

function projectDirectory(root: string, project: number): string {
  return join(root, 'projects', `group-${String(project % 17)}`, `project-${String(project).padStart(4, '0')}`)
}

/**
 * Assign Sessions to projects: every project gets one, the rest follow a 1/rank weight.
 * @returns Session counts per project.
 */
function sessionsPerProject(): number[] {
  const weights = Array.from({ length: PROJECTS }, (_, rank) => 1 / (rank + 1))
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  const counts = weights.map(weight => 1 + Math.floor((weight / total) * (SESSIONS - PROJECTS)))
  let assigned = counts.reduce((sum, count) => sum + count, 0)
  for (let project = 0; assigned < SESSIONS; project = (project + 1) % PROJECTS, assigned++) {
    counts[project] = (counts[project] as number) + 1
  }
  return counts
}

async function mountStorage(ctx: Context, root: string): Promise<void> {
  await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions'), compression: 'zstd' })
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'storages') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
}

/** Write header-only Session logs, group them into Workspaces once, then remove the missing project directories. */
async function seed(root: string): Promise<SeedReport> {
  const headers: SessionHeader[] = []
  for (const [project, count] of sessionsPerProject().entries()) {
    const cwd = projectDirectory(root, project)
    await mkdir(cwd, { recursive: true })
    for (let index = 0; index < count; index++) {
      const rank = headers.length
      headers.push({
        version: SESSION_FORMAT_VERSION,
        id: brandString<SessionId>(`bench-workspace-${String(rank).padStart(5, '0')}`),
        createdAt: TIME_ZERO - rank * 60_000,
        cwd,
        isSeeded: false,
        delegationDepth: 0,
      })
    }
  }
  await forEachConcurrently(headers.length, async (rank) => {
    const header = headers[rank] as SessionHeader
    const path = generationLogPath(join(root, 'sessions'), header.cwd, header.id, SESSION_FORMAT_VERSION, 'zstd')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, await compressZstdFrame(JSON.stringify(toHeaderLine(header)) + '\n'))
  })
  const ctx = new Context()
  let workspaces: number
  let calls: FsCalls
  try {
    await mountStorage(ctx, root)
    takeCalls()
    await ctx.plugin(WorkspaceRegistry)
    calls = takeCalls()
    workspaces = ctx.workspaceRegistry.list().length
  } finally {
    await ctx.fiber.dispose()
  }
  for (let project = EXISTING_PROJECTS; project < PROJECTS; project++) {
    await rm(projectDirectory(root, project), { recursive: true })
  }
  return { mode: 'seed', sessions: headers.length, projects: PROJECTS, workspaces, calls }
}

async function measureList(root: string): Promise<ListReport> {
  const ctx = new Context()
  try {
    await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions'), compression: 'zstd' })
    takeCalls()
    const started = performance.now()
    const cpuStarted = cpuMs()
    const snapshots = await ctx.sessionPersistence.list()
    const listMs = performance.now() - started
    const listCpuMs = cpuMs() - cpuStarted
    return { mode: 'list', listMs, listCpuMs, sessions: snapshots.length, calls: takeCalls() }
  } finally {
    await ctx.fiber.dispose()
  }
}

async function measureBoot(root: string): Promise<BootReport> {
  const ctx = new Context()
  try {
    await mountStorage(ctx, root)
    takeCalls()
    const started = performance.now()
    const cpuStarted = cpuMs()
    await ctx.plugin(WorkspaceRegistry)
    const bootMs = performance.now() - started
    const bootCpuMs = cpuMs() - cpuStarted
    const calls = takeCalls()
    const workspaces = ctx.workspaceRegistry.list()
    return {
      mode: 'boot',
      bootMs,
      bootCpuMs,
      workspaces: workspaces.length,
      members: workspaces.reduce((sum, workspace) => sum + workspace.sessionIds.length, 0),
      calls,
      peakRssMb: Math.round(process.resourceUsage().maxRSS / 102.4) / 10,
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

assertBuiltBenchmarkRuntime(import.meta.url, Object.fromEntries([
  '@deepseek-ai/dsh-session-persistence-jsonl',
  '@deepseek-ai/dsh-workspace',
].map(name => [name, import.meta.resolve(name)])))

const USAGE = 'usage: workspace-startup.worker.js <root> <seed|list|boot>'
const [root, mode] = process.argv.slice(2)
if (root === undefined) throw new Error(USAGE)
countFsCalls(root)
let report: WorkspaceStartupReport
switch (mode) {
  case 'seed':
    report = await seed(root)
    break
  case 'list':
    report = await measureList(root)
    break
  case 'boot':
    report = await measureBoot(root)
    break
  default:
    throw new Error(USAGE)
}
process.stdout.write(JSON.stringify(report) + '\n')
