import { availableParallelism } from 'node:os'
import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'
import { ciResultsReporters } from './scripts/ci-results/vitest-reporter.ts'
import { standardDecoratorPlugin, vitestExecArgv } from './vitest.shared.ts'

const DEFAULT_SNAPSHOT_MAX_CONCURRENCY = 5

function positiveIntFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback

  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, got ${JSON.stringify(raw)}`)
  }
  return value
}

const snapshotMaxConcurrency = positiveIntFromEnv(
  'DSH_SNAPSHOT_MAX_CONCURRENCY',
  Math.min(DEFAULT_SNAPSHOT_MAX_CONCURRENCY, availableParallelism()),
)

const skipWebAdaptersRaw = process.env.DSH_SNAPSHOT_SKIP_WEB_ADAPTERS
if (skipWebAdaptersRaw !== undefined && skipWebAdaptersRaw !== '' && skipWebAdaptersRaw !== '1') {
  throw new Error(`DSH_SNAPSHOT_SKIP_WEB_ADAPTERS must be 1 when set, got ${JSON.stringify(skipWebAdaptersRaw)}`)
}
const skipWebAdapters = skipWebAdaptersRaw === '1'

const snapshotMaxWorkers = process.env.DSH_SNAPSHOT_MAX_WORKERS
  ? positiveIntFromEnv('DSH_SNAPSHOT_MAX_WORKERS', availableParallelism())
  : undefined

// Replay is the keyless default: boot real subprocess paths from recorded model responses and diff
// assembled requests, normalized protocol or transcript output, and persisted-log expected outputs.
// `record` calls the real API and updates fixtures and expected outputs; `refresh` replays committed scripts
// and updates current expected outputs. Replay/refresh never load `.env`; only record reads a key from the
// environment or root `.env`.
if (process.env.DSH_SNAPSHOT === 'record') {
  try {
    process.loadEnvFile(new URL('.env', import.meta.url).pathname)
  } catch (error) {
    // ENOENT (no .env) is fine — the key may already be in the environment.
    // Surface any other failure rather than silently recording with wrong env.
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error
  }
}

export default defineConfig({
  // Same resolution note as vitest.config.ts: bare workspace names resolve
  // through the tsconfig.base.json paths facade; the native option cannot do
  // this (the root tsconfig is a solution file with no paths).
  plugins: [tsconfigPaths({ projects: ['./tsconfig.base.json'] }), standardDecoratorPlugin()],
  test: {
    ...ciResultsReporters('snapshot'),
    execArgv: vitestExecArgv,
    setupFiles: ['./scripts/test-proxy-environment.ts'],
    include: [
      'scripts/session-snapshot-corpus.corpus.ts',
      // The assembled Web snapshot executes generated client bundles; source
      // mode remains the zero-build path, while lib mode requires a prior build.
      // DSH_SNAPSHOT_SKIP_WEB_ADAPTERS=1 (only unset or 1) drops them for a CI
      // lane whose web snapshot shards already run these files.
      ...(process.env.DSH_EXAMPLE_MODE === 'lib' && !skipWebAdapters ? ['apps/web/tests/**/*.snapshot.ts'] : []),
      'snapshots/**/*.snapshot.ts',
    ],
    // Replay never writes committed outputs and every scenario owns its
    // mutable runtime state (the subprocess suites use a unique temp dir and
    // fixture set per scenario), so replay runs the snapshot files in
    // parallel with separate file-worker and in-file concurrency budgets.
    // Without a file-worker override, in-file concurrency 1 is fully serial. Record
    // and refresh stay serial: record spends real API quota per scenario, and
    // refresh write-back harvests volatile values from fixtures already on
    // disk, so concurrent writers would corrupt expected outputs.
    testTimeout: 120_000,
    hookTimeout: 30_000,
    fileParallelism: (process.env.DSH_SNAPSHOT || 'replay') === 'replay'
      && (snapshotMaxWorkers ?? snapshotMaxConcurrency) > 1,
    maxConcurrency: snapshotMaxConcurrency,
    ...snapshotMaxWorkers === undefined ? {} : { maxWorkers: snapshotMaxWorkers },
  },
})
