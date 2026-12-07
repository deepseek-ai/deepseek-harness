/** Seeds a private DSH home with synthetic projection-cache records, or times one built `dsh --profile web` launch over it. */

import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { projectionCacheDomainSpec } from '@deepseek-ai/dsh-session-projection-cache'
import { startMockLlmServer } from '@deepseek-ai/dsh-llm-mock-server'
import { serializeRecord } from '../../packages/storage/storage-json/src/format.ts'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import { syntheticRecord } from './projection-cache-shape.ts'

/** Facts of one seeded projection cache. */
export interface SeedReport {
  readonly mode: 'seed'
  /** Directory holding the record documents. */
  readonly directory: string
  readonly records: number
  /** JSON values across all records. */
  readonly values: number
  /** Bytes of the stored documents, in the format the current per-record writer produces. */
  readonly storedBytes: number
}

/** One launch, from spawning the built CLI to its printed Web URL. */
export interface LaunchReport {
  readonly mode: 'launch'
  readonly readyMs: number
  /** Peak resident set size of the CLI process when it printed its URL; `null` without Linux `/proc`. */
  readonly peakRssMb: number | null
  /** Requests the mock model provider received; startup must send none. */
  readonly modelRequests: number
}

/** Any worker report. */
export type WebStartupReport = SeedReport | LaunchReport

const DSH_BIN = join(import.meta.dirname, '..', '..', '..', 'apps', 'cli', 'lib', 'bin.js')
const BASE_TIME = 1_760_000_000_000
/** Concurrent document writes while seeding. */
const IO_CONCURRENCY = 16
/** Launch deadline; a slower start fails instead of hanging the benchmark. */
const READY_TIMEOUT_MS = 120_000
/** Bound on graceful shutdown after the measurement. */
const EXIT_TIMEOUT_MS = 30_000
const READY_LINE = /^dsh web: http:\/\/127\.0\.0\.1:\d+\//m

async function seed(home: string, records: number): Promise<SeedReport> {
  const directory = join(home, 'storages', projectionCacheDomainSpec.name, 'sessions')
  await mkdir(directory, { recursive: true })
  let values = 0
  let storedBytes = 0
  let next = 0
  const writer = async (): Promise<void> => {
    for (let rank = next++; rank < records; rank = next++) {
      const built = syntheticRecord(rank, records, {
        formatVersion: SESSION_FORMAT_VERSION, createdAt: BASE_TIME + rank, cwd: '/synthetic-workspace', isSeeded: false, inheritedEventCount: 0,
      })
      const text = serializeRecord(projectionCacheDomainSpec.version, built.record)
      values += built.values
      storedBytes += Buffer.byteLength(text)
      await writeFile(join(directory, `startup-bench-${String(rank).padStart(5, '0')}.json`), text, { flag: 'wx' })
    }
  }
  await Promise.all(Array.from({ length: IO_CONCURRENCY }, () => writer()))
  return { mode: 'seed', directory, records, values, storedBytes }
}

/** Read a Linux process's peak resident set size (`VmHWM`). */
async function peakRssMb(pid: number | undefined): Promise<number | null> {
  if (pid === undefined) return null
  let status: string
  try {
    status = await readFile(`/proc/${String(pid)}/status`, 'utf8')
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  const kib = /^VmHWM:\s+(\d+) kB$/m.exec(status)?.[1]
  if (kib === undefined) throw new Error(`/proc/${String(pid)}/status has no VmHWM line`)
  return Math.round(Number(kib) / 102.4) / 10
}

async function launch(home: string): Promise<LaunchReport> {
  const model = await startMockLlmServer({ sequence: ['success'], repeatLast: true })
  try {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, HOME: home, USERPROFILE: home, DSH_HOME: home, DSH_AGENTS_HOME: join(home, 'agents'),
      DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: 'synthetic-benchmark-key', DEEPSEEK_BASE_URL: model.baseURL,
    }
    const started = performance.now()
    const child = spawn(process.execPath, [DSH_BIN, '--profile', 'web', '--port', '0', '--no-open'], {
      cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    // `exit` rather than `close`: a helper process that inherited the pipes must not delay shutdown. A spawn
    // failure emits only `error`.
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', resolve)
      child.once('error', () => { resolve(null) })
    })
    try {
      const readyMs = await new Promise<number>((resolve, reject) => {
        const deadline = setTimeout(() => { reject(new Error('dsh web did not print its URL in time')) }, READY_TIMEOUT_MS)
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
          stdout += chunk
          if (READY_LINE.test(stdout)) {
            clearTimeout(deadline)
            resolve(performance.now() - started)
          }
        })
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
        child.once('error', (error) => { clearTimeout(deadline); reject(error) })
        void exited.then((code) => { clearTimeout(deadline); reject(new Error(`dsh web exited with ${String(code)} before printing its URL`)) })
      })
      return { mode: 'launch', readyMs, peakRssMb: await peakRssMb(child.pid), modelRequests: model.requests.length }
    } catch (error: unknown) {
      throw new Error(`${String(error)}\nstdout:\n${stdout}\nstderr:\n${stderr.split('\n').slice(-20).join('\n')}`)
    } finally {
      child.kill('SIGTERM')
      const forced = setTimeout(() => child.kill('SIGKILL'), EXIT_TIMEOUT_MS)
      await exited
      clearTimeout(forced)
    }
  } finally {
    await model.close()
  }
}

assertBuiltBenchmarkRuntime(import.meta.url, Object.fromEntries([
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-session-projection-cache',
].map(name => [name, import.meta.resolve(name)])))

const USAGE = 'usage: web-startup.worker.js <home> <seed records|launch>'
const [home, mode, count] = process.argv.slice(2)
if (home === undefined) throw new Error(USAGE)
let report: WebStartupReport
switch (mode) {
  case 'seed': {
    const records = Number(count)
    if (!Number.isSafeInteger(records) || records < 1) throw new Error(USAGE)
    report = await seed(home, records)
    break
  }
  case 'launch':
    report = await launch(home)
    break
  default:
    throw new Error(USAGE)
}
process.stdout.write(JSON.stringify(report) + '\n')
