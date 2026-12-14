/** Replay GitHub run history at the Windows selector entry point without a token or signing machine. */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'

const repository = 'deepseek-harness/deepseek-harness'
const commit = 'c'.repeat(40)
const key = 'a'.repeat(64)
const jobName = 'cua-helper-windows / package'
const signStep = 'Sign and verify Windows CUA helper'
const artifactName = `cua-helper-windows-123-1-${key}`

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cua-windows-selection-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const run = {
    id: 123, run_attempt: 2, path: '.github/workflows/release-publish.yml', event: 'workflow_dispatch',
    head_sha: commit, status: 'completed', conclusion: 'failure',
    repository: { full_name: repository }, head_repository: { full_name: repository },
  }
  const signing = { name: signStep, conclusion: 'success' }
  const producer = { name: jobName, run_attempt: 1, conclusion: 'success', steps: [signing] }
  const jobs = [producer, { name: 'Publish to npm', run_attempt: 2, conclusion: 'failure', steps: [] }]
  const artifact = { id: 456, name: artifactName, size_in_bytes: 4096, expired: false }
  const artifacts = [artifact]
  const preload = join(root, 'github.mjs')
  writeFileSync(preload, `import { readFileSync } from 'node:fs'
const data = JSON.parse(readFileSync('data.json', 'utf8'))
globalThis.fetch = async input => {
  const { pathname, searchParams } = new URL(input)
  if (pathname === '/repos/${repository}/actions/workflows/release-publish.yml/runs') {
    if (process.env.CUA_WINDOWS_RUN_ID || searchParams.get('head_sha') !== '${commit}'
      || searchParams.get('event') !== 'workflow_dispatch' || searchParams.get('status') !== 'completed') return new Response(null, { status: 400 })
    return Response.json({ workflow_runs: process.env.GITHUB_RUN_ID === '123' ? [] : [{ id: 123 }] })
  }
  if (!pathname.startsWith('/repos/${repository}/actions/runs/123')) return new Response(null, { status: 400 })
  switch (pathname.split('/runs/123')[1]) {
    case '': return Response.json({ run_attempt: 2 })
    case '/attempts/2': return Response.json(data.run)
    case '/jobs': return Response.json({ jobs: data.jobs })
    case '/artifacts': return Response.json({ artifacts: data.artifacts })
    default: return new Response(null, { status: 400 })
  }
}
`)
  function select(runId = '', retry = false) {
    writeFileSync(join(root, 'data.json'), JSON.stringify({ run, jobs, artifacts }))
    const output = join(root, 'output')
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(import.meta.dirname, 'select-artifact.ts'), '--windows'], {
      cwd: root, encoding: 'utf8', timeout: 15_000,
      env: {
        SystemRoot: process.env.SystemRoot, GH_TOKEN: 'fixture-token', GITHUB_REPOSITORY: repository,
        GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(root, 'summary'), CUA_BUILD_KEY: key, CUA_WINDOWS_RUN_ID: runId,
        GITHUB_SHA: commit, GITHUB_RUN_ID: retry ? '123' : '234', GITHUB_RUN_ATTEMPT: retry ? '3' : '1',
      },
    })
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    if (result.status !== 0) {
      expect(existsSync(output)).toBe(false)
      throw new Error(result.stderr)
    }
    return readFileSync(output, 'utf8')
  }
  return { run, producer, signing, jobs, artifact, artifacts, select }
}

const hit = 'artifact-id=456\nrun-id=123\n'
const miss = 'artifact-id=\nrun-id=\n'

it.each(['', '123'])('keeps the signed ZIP after an npm-only retry with run ID %j', (runId) => {
  expect(fixture().select(runId)).toBe(hit)
})

it('can reuse an earlier signed attempt while the same release run is being retried', () => {
  const f = fixture()
  f.jobs.push({ name: jobName, run_attempt: 2, conclusion: 'success', steps: [
    { name: 'Find reusable signed Windows CUA helper', conclusion: 'success' }, { name: signStep, conclusion: 'skipped' },
  ] }, { name: jobName, run_attempt: 3, conclusion: 'in_progress', steps: [] })
  expect(f.select('', true)).toBe(hit)
})

it.each(['unsigned', 'different SDK', 'different commit', 'expired', 'skipped signing', 'failed job', 'failed rerun', 'wrong attempt'])(
  'rebuilds on automatic %s but never substitutes another ZIP for an explicit run', (change) => {
    const f = fixture()
    if (change === 'unsigned') f.producer.steps = []
    if (change === 'different SDK') f.artifact.name = artifactName.replace(key, 'f'.repeat(64))
    if (change === 'different commit') f.run.head_sha = 'd'.repeat(40)
    if (change === 'expired') f.artifact.expired = true
    if (change === 'skipped signing') f.signing.conclusion = 'skipped'
    if (change === 'failed job') f.producer.conclusion = 'failure'
    if (change === 'failed rerun') f.jobs.push({ ...f.producer, run_attempt: 2, conclusion: 'failure' })
    if (change === 'wrong attempt') f.artifact.name = artifactName.replace('-123-1-', '-123-2-')
    expect(() => f.select('123')).toThrow('CUA reuse:')
    expect(f.select()).toBe(miss)
  },
)

it.each(['manual', 'internal', 'fork', 'ambiguous'])('rejects %s producer evidence', (change) => {
  const f = fixture()
  if (change === 'manual') f.run.path = '.github/workflows/cua-helper-package-windows.yml'
  if (change === 'internal') f.run.path = '.github/workflows/dsh-internal-release.yml'
  if (change === 'fork') f.run.head_repository.full_name = 'outsider/fork'
  if (change === 'ambiguous') f.artifacts.push({ ...f.artifact, id: 457 })
  expect(() => f.select('123')).toThrow('CUA reuse:')
})
