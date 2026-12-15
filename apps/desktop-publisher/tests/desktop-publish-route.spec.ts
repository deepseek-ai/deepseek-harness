import { expect, it } from 'vitest'
import { resolveDesktopPublishRoute } from '@deepseek-ai/dsh-desktop-publisher/desktop-publish-route.ts'

function fixture() {
  const run = { id: 42, run_attempt: 2, head_sha: 'a'.repeat(40), path: '.github/workflows/macos-package.yml',
    conclusion: 'success', event: 'workflow_dispatch', repository: { full_name: 'owner/repo' } }
  const source = { repository: 'owner/repo', runId: '42', attempt: '2', commit: run.head_sha, runnerName: 'mini',
    workflowCommit: run.head_sha, sourceRef: 'master', channel: 'nightly',
    target: 'mac-arm64', preset: 'test', publishRequested: true, qualification: 'notarized' }
  const jobs = [{ name: 'package', runner_name: 'mini', conclusion: 'success', labels: ['self-hosted', 'dsh-mini'] }]
  const routes = { mini: { label: 'dsh-mini', target: 'mac-arm64' } }
  return { run, source, jobs, routes }
}

it.each([
  ['win-x64', 'windows-package.yml', 'win-arm64'],
  ['win-arm64', 'windows-arm64-package.yml', 'win-x64'],
])('binds the %s manifest to its workflow even on a dual-architecture runner', (target, workflow, other) => {
  const { run, source, jobs, routes } = fixture()
  run.path = '.github/workflows/' + workflow
  source.qualification = 'signed'
  source.target = target
  routes.mini.target = other
  expect(() => resolveDesktopPublishRoute('owner/repo', run, { source }, jobs, routes)).toThrow(/no configured/u)
  const both = { mini: { ...routes.mini, target: ['win-x64', 'win-arm64'] } }
  expect(resolveDesktopPublishRoute('owner/repo', run, { source }, jobs, both).target).toBe(target)
  source.target = other
  expect(() => resolveDesktopPublishRoute('owner/repo', run, { source }, jobs, both)).toThrow(/does not match/u)
})

it('routes the exact successful attempt to its registered machine', () => {
  const f = fixture()
  expect(resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, f.routes))
    .toMatchObject({ runId: '42', attempt: '2', runnerLabel: 'dsh-mini', preset: 'test' })
})

it.each(['test', 'production'])('explains how to rebuild debugging packages for %s', (preset) => {
  for (const [qualification, remedy] of [['unsigned', 'signing=signed'], ['unnotarized', '取消勾选“跳过公证”']]) {
    const f = fixture()
    f.source.preset = preset
    f.source.qualification = qualification!
    expect(() => resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, f.routes)).toThrow(remedy)
    expect(() => resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, f.routes)).toThrow('重跑当前发布任务无效')
  }
})

it.each(['attempt', 'repository', 'commit', 'mode', 'runner', 'workflow'] as const)('rejects mismatched %s evidence', (field) => {
  const f = fixture()
  if (field === 'attempt') f.source.attempt = '1'
  if (field === 'repository') f.source.repository = 'other/repo'
  if (field === 'commit') f.source.workflowCommit = 'b'.repeat(40)
  if (field === 'mode') f.source.qualification = 'unnotarized'
  if (field === 'runner') f.jobs[0]!.runner_name = 'laptop'
  if (field === 'workflow') f.run.path = '.github/workflows/ci.yml'
  expect(() => resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, f.routes)).toThrow()
})

it('fails closed when a publishing route or its unique label is missing', () => {
  const f = fixture()
  expect(() => resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, {})).toThrow(/no configured/u)
  const duplicates = { ...f.routes, laptop: { label: 'dsh-mini', target: 'mac-arm64' } }
  expect(() => resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, duplicates)).toThrow(/unique runner label/u)
})

it('keeps the packaged source separate from the workflow commit', () => {
  const f = fixture()
  f.source.commit = 'b'.repeat(40)
  f.source.sourceRef = 'dsh-v1.0.0'
  expect(resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, f.routes))
    .toMatchObject({ commit: 'b'.repeat(40), sourceRef: 'dsh-v1.0.0', channel: 'nightly' })
})

it('accepts a retained package that did not request publication during packaging', () => {
  const f = fixture()
  f.source.publishRequested = false
  expect(resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, f.routes)).toMatchObject({ runId: '42' })
})

it('ignores unrelated successful jobs on the packaging machine', () => {
  const f = fixture()
  f.jobs.push({ ...f.jobs[0]!, name: 'diagnostics' })
  expect(resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, f.routes)).toMatchObject({ runnerName: 'mini' })
})

it('allows repository branch packages for test but rejects them for production', () => {
  const f = fixture()
  f.source.sourceRef = 'feature/desktop-update'
  expect(resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, f.routes))
    .toMatchObject({ sourceRef: f.source.sourceRef, preset: 'test' })
  f.source.preset = 'production'
  expect(() => resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, f.routes)).toThrow(/Production source/u)
})

it('matches Intel artifacts to the Intel workflow on a machine serving both architectures', () => {
  const f = fixture()
  f.source.target = 'mac-x64'
  const routes = { mini: { label: 'dsh-mini', target: ['mac-arm64', 'mac-x64'] } }
  expect(() => resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, routes)).toThrow(/does not match/u)
  f.run.path = '.github/workflows/macos-intel-package.yml'
  expect(resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, routes))
    .toMatchObject({ target: 'mac-x64', runnerLabel: 'dsh-mini' })
  expect(() => resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, f.routes)).toThrow(/no configured/u)
  f.source.target = 'mac-arm64'
  expect(() => resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, routes)).toThrow(/does not match/u)
})

it('accepts a successful package when the attempt failed during archival', () => {
  const f = fixture()
  f.run.conclusion = 'failure'
  f.jobs.push({ ...f.jobs[0]!, name: 'upload-artifact', conclusion: 'failure' })
  expect(resolveDesktopPublishRoute('owner/repo', f.run, { source: f.source }, f.jobs, f.routes))
    .toMatchObject({ runId: '42', attempt: '2' })
})

it.each([null, undefined])('routes from successful package evidence without a run conclusion (%s)', (conclusion) => {
  const f = fixture()
  const run = { ...f.run, conclusion }
  expect(resolveDesktopPublishRoute('owner/repo', run, { source: f.source }, f.jobs, f.routes))
    .toMatchObject({ runId: '42', attempt: '2', runnerLabel: 'dsh-mini' })
  f.jobs[0]!.conclusion = 'failure'
  expect(() => resolveDesktopPublishRoute('owner/repo', run, { source: f.source }, f.jobs, f.routes))
    .toThrow('single successful packaging runner')
})

it('routes qualified AppImages from the configured Linux workflow and runner', () => {
  const f = fixture()
  f.run.path = '.github/workflows/linux-package.yml'
  f.routes.mini.target = 'linux-x64'
  const source = { ...f.source, target: 'linux-x64', qualification: 'appimage' }
  const route = (overrides: Partial<typeof source>) =>
    resolveDesktopPublishRoute('owner/repo', f.run, { source: { ...source, ...overrides } }, f.jobs, f.routes)
  for (const preset of ['test', 'production']) {
    for (const channel of ['stable', 'develop', 'nightly']) {
      expect(route({ preset, channel })).toMatchObject({ target: 'linux-x64', preset, channel })
    }
  }
  for (const invalid of [{ preset: 'production', sourceRef: 'feature' }, { qualification: 'signed' }]) {
    expect(() => route(invalid)).toThrow()
  }
})
