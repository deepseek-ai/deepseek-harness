/** Pull request and master scheduling for platform checks and their verdicts. */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { load } from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { gatesForMode } from '../run-gates.ts'

const root = resolve(import.meta.dirname, '../..')
const masterPush = "github.event_name == 'push' && github.ref == 'refs/heads/master'"
const runtimeBuilder = './.github/workflows/build-exe-for-python-sdk.yml'

interface Job {
  if?: string | boolean
  name?: string
  uses?: string
  needs?: string[]
  with?: Record<string, unknown>
  secrets?: Record<string, string>
  steps?: Array<{ name?: string; run?: string; if?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string> }>
  'runs-on'?: string | string[]
  'continue-on-error'?: boolean
}

interface Workflow {
  on: Record<string, unknown>
  jobs: Record<string, Job>
}

function workflow(name: string): Workflow {
  return load(readFileSync(resolve(root, '.github/workflows', name), 'utf8')) as Workflow
}

function commands(job: Job): string[] {
  return (job.steps ?? []).flatMap(step => step.run ? [step.run] : [])
}

// These boolean/string cases share Actions and JavaScript semantics. GitHub
// supplies status functions; this probe is not a general Actions interpreter.
function evaluate(expression: string, github: Record<string, unknown>, cancelled = false, results: string[] = []): unknown {
  const source = expression.trim().replace(/^[$][{][{]|[}][}]$/g, '')
    .replaceAll('needs.*.result', 'results')
  return runInNewContext(source, {
    cancelled: () => cancelled,
    always: () => true,
    contains: (values: string[], value: string) => values.includes(value),
    results,
    github,
  }, { timeout: 1000 })
}

function evaluateCondition(expression: string, cancelled: boolean, results: string[], event = 'pull_request', ref = 'refs/pull/42/merge'): unknown {
  const payload = event === 'pull_request' ? { pull_request: { draft: false } } : {}
  return evaluate(expression, { event_name: event, ref, event: payload }, cancelled, results)
}

const verdicts = [['ci.yml', 'all-checks-passed'], ['ci-windows.yml', 'windows-checks-passed'], ['ci-python.yml', 'python-checks-passed']] as const

describe('draft pull requests', () => {
  it('defers native macOS only on the first attempt of a draft run', () => {
    const { on, jobs } = workflow('node-addon-system.yml')
    expect(on.pull_request).toHaveProperty('types', ['opened', 'synchronize', 'reopened', 'ready_for_review'])
    expect(on.pull_request).toHaveProperty('paths', expect.arrayContaining(['native/system/**', 'pnpm-lock.yaml']))
    const step = jobs.matrix!.steps!.find(step => step.env?.MATRIX_TARGET)!
    expect(step.run).toContain('node ./scripts/github-matrix.mjs "$MATRIX_TARGET"')
    const target = step.env!.MATRIX_TARGET!
    for (const action of ['opened', 'synchronize', 'reopened', 'ready_for_review']) {
      const select = (draft: boolean, attempt: string) => evaluate(target, {
        event_name: 'pull_request', event: { action, pull_request: { draft } }, run_attempt: attempt,
      })
      if (action !== 'ready_for_review') expect(select(true, '1')).toBe('ci-draft')
      expect(select(false, '1')).toBe('ci')
      expect(select(true, '2')).toBe('ci')
    }
    for (const event_name of ['push', 'workflow_dispatch']) {
      expect(evaluate(target, { event_name, event: {}, run_attempt: '1' })).toBe('ci')
    }
  })

  it('keeps both native Linux builders on drafts and restores both Macs for full CI', () => {
    function matrix(target: string): unknown {
      return JSON.parse(execFileSync(process.execPath, ['./scripts/github-matrix.mjs', target], {
        cwd: resolve(root, 'native/system'), encoding: 'utf8',
      }))
    }
    const linux = [
      { platform: 'linux-arm64', runner: 'ubuntu-24.04-arm' },
      { platform: 'linux-x64', runner: 'ubuntu-24.04' },
    ]
    expect(matrix('ci-draft')).toEqual({ include: linux })
    expect(matrix('ci')).toEqual({ include: [
      { platform: 'darwin-arm64', runner: 'macos-latest' },
      { platform: 'darwin-x64', runner: 'macos-15-intel' },
      ...linux,
    ] })
  })

  it.each([
    ['ci.yml', 'all-checks-passed', 'all checks passed', ['node-24-coverage', 'node-24-coverage-report', 'node-24-web-snapshot']],
    ['ci-windows.yml', 'windows-checks-passed', 'windows checks passed', ['windows-coverage', 'windows-coverage-report']],
  ] as const)('%s defers expensive jobs without satisfying a protected check on drafts', (file, verdict, required, deferred) => {
    const { jobs } = workflow(file)
    const name = jobs[verdict]!.name!
    expect(name).toMatch(/^[$][{][{].*[}][}]$/)
    expect(evaluate(name, { event_name: 'push', event: {} })).toBe(required)
    for (const [action, draft, attempt, full] of [
      ['opened', true, '1', false],
      ['synchronize', true, '1', false],
      ['reopened', true, '1', false],
      ['synchronize', true, '2', true],
      ['ready_for_review', false, '1', true],
      ['synchronize', false, '1', true],
    ] as const) {
      const github = { event_name: 'pull_request', event: { action, pull_request: { draft } }, run_attempt: attempt }
      for (const [id, job] of Object.entries(jobs)) {
        if (typeof job.if !== 'string') throw new Error(`Missing event guard for ${id}`)
        const expensive = deferred.some(key => key === id)
        expect(evaluate(job.if, github), `${action} attempt ${attempt}: ${id}`).toBe(full || !expensive)
      }
      expect(evaluate(name, github) === required).toBe(!draft)
      if (file === 'ci-windows.yml') {
        expect(evaluate(jobs['windows-build']!.name!, github)).toBe(
          full ? 'windows node 24 / build & observational' : 'windows node 24 / build',
        )
      }
    }
    const aggregate = jobs[verdict]!
    const check = aggregate.steps!.find(step => step.name === 'Fail if any needed job did not succeed')!.if!
    // A failed-jobs-only rerun keeps the independent draft skips from attempt 1.
    const retry = { event_name: 'pull_request', event: { pull_request: { draft: true } }, run_attempt: '2' }
    const results: string[] = aggregate.needs!.map(id => deferred.some(key => key === id) ? 'skipped' : 'success')
    expect(evaluate(check, retry, false, results)).toBe(false)
    for (const result of ['failure', 'cancelled']) {
      results[0] = result
      expect(evaluate(check, retry, false, results)).toBe(true)
    }
  })
})

describe('master-only platform scheduling', () => {
  it.each(verdicts.flatMap(([file, job]) => ['success', 'failure', 'skipped', 'cancelled'].map(result => [file, job, result] as const)))(
    '%s %s reports %s dependencies in active runs but never starts a cancelled-run verdict', (file, job, result) => {
      const aggregate = workflow(file).jobs[job]!
      const results = aggregate.needs!.map(() => 'success')
      results[0] = result
      const condition = aggregate.if as string
      // A status function prevents Actions from implicitly gating on success().
      expect(condition).toContain('!cancelled()')
      expect(evaluateCondition(condition, false, results)).toBe(true)
      expect(evaluateCondition(condition, true, results)).toBe(false)
      expect(evaluateCondition(condition, false, results, 'push', 'refs/heads/master')).toBe(true)
      expect(evaluateCondition(condition, false, results, 'push', 'refs/heads/topic')).toBe(false)
      const failureStep = aggregate.steps!.find(step => step.name === 'Fail if any needed job did not succeed')!
      expect(evaluateCondition(failureStep.if!, false, results)).toBe(result !== 'success')
      expect(failureStep.run).toContain('exit 1')
    },
  )

  it('distinguishes the obsolete always verdict from the cancellable status guard', () => {
    expect(evaluateCondition("always() && github.event_name == 'pull_request'", true, ['success'])).toBe(true)
    expect(evaluateCondition(workflow('ci.yml').jobs['all-checks-passed']!.if as string, true, ['success'])).toBe(false)
  })

  it('keeps the required Python verdict on pull requests and master pushes in CI Python', () => {
    const pr = workflow('ci-python.yml')
    expect(Object.keys(pr.on).sort()).toEqual(['pull_request', 'workflow_call'])
    expect(pr.jobs['python-runtime']).toMatchObject({
      if: "github.event_name == 'pull_request' || (github.event_name == 'push' && github.ref == 'refs/heads/master')",
      uses: runtimeBuilder,
      with: { ci: true },
    })
    const targets = pr.jobs['python-runtime']!.with!.targets as string
    const selectTargets = (event: string, ref = 'refs/pull/42/merge'): unknown => runInNewContext(
      targets.trim().replace(/^[$][{][{]|[}][}]$/g, ''),
      { github: { event_name: event, ref } },
      { timeout: 1000 },
    )
    expect(selectTargets('pull_request')).toBe('node24-linux-x64,node24-win-x64')
    expect(selectTargets('push', 'refs/heads/master')).toBe('node24-linux-x64,node24-linux-arm64,node24-macos-arm64,node24-macos-x64,node24-win-x64')
    expect(pr.jobs.windows).toBeUndefined()
    expect(JSON.stringify(pr.jobs)).not.toMatch(/wine-windows-gates|check:windows-wine/)
    const aggregate = pr.jobs['python-checks-passed']!
    expect(aggregate.needs).toContain('python-runtime')
    expect(aggregate.needs).not.toContain('windows')
    expect(aggregate.needs!.every(id => id in pr.jobs)).toBe(true)
    expect(aggregate.if).toBe("${{ !cancelled() && (github.event_name == 'pull_request' || (github.event_name == 'push' && github.ref == 'refs/heads/master')) }}")
    expect(aggregate.steps).toContainEqual(expect.objectContaining({
      if: "contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled') || contains(needs.*.result, 'skipped')",
    }))
    for (const file of ['ci.yml', 'ci-windows.yml']) {
      expect(workflow(file).jobs['python-runtime']).toBeUndefined()
    }
  })

  it('reuses CI Python on master pushes with the full five-target runtime matrix and API credentials', () => {
    const master = workflow('ci-master.yml')
    expect(master.on.push).toEqual({ branches: ['master'] })
    expect(Object.keys(master.on).sort()).toEqual(['push', 'workflow_dispatch'])
    const python = master.jobs['python']!
    expect(python).toMatchObject({
      if: masterPush,
      uses: './.github/workflows/ci-python.yml',
      secrets: { DEEPSEEK_API_KEY_EXTERNAL: '${{ secrets.DEEPSEEK_API_KEY_EXTERNAL }}' },
    })
    expect(master.jobs['python-runtime']).toBeUndefined()
    expect(python.needs).toBeUndefined()
    expect(python['continue-on-error']).toBeUndefined()
    const pr = workflow('ci-python.yml')
    expect(pr.on.workflow_call).toBeDefined()
    expect((pr.on.workflow_call as { secrets?: Record<string, unknown> }).secrets)
      .toHaveProperty('DEEPSEEK_API_KEY_EXTERNAL')
    const builder = workflow('build-exe-for-python-sdk.yml')
    const build = builder.jobs.build!
    const preflight = build.steps!.find(step => step.name === 'Preflight installed-wheel real API test (POSIX)')!
    expect(preflight.if).toContain('inputs.ci')
    expect(preflight.if).toContain("github.event_name != 'pull_request'")
    expect(preflight.if).toContain('github.event.pull_request.head.repo.fork')
    expect(preflight.if).toContain("github.event.pull_request.user.login == 'dependabot[bot]'")
    expect(preflight.run).toContain('exit 1')
  })

  it('runs Wine once on hosted master CI and seeds its own apt cache', () => {
    const master = workflow('ci-master.yml')
    const wine = master.jobs.windows!
    expect(wine).toMatchObject({
      if: "(github.event_name == 'push' && github.ref == 'refs/heads/master') || (github.event_name == 'workflow_dispatch' && inputs.suite == 'wine')",
      'runs-on': 'ubuntu-latest',
    })
    expect(wine.needs).toBeUndefined()
    expect(wine['continue-on-error']).toBeUndefined()
    expect(master.jobs['wine-apt-cache']).toBeUndefined()
    expect(Object.values(master.jobs).flatMap(commands).filter(command => command.includes('wine-windows-gates.sh')))
      .toEqual(['bash scripts/wine-windows-gates.sh'])
    expect(wine.steps).toContainEqual(expect.objectContaining({
      uses: 'actions/cache@v6.1.0', with: { path: '~/wine-debs', key: '${{ steps.wine-cache-key.outputs.key }}' },
    }))
    expect(commands(wine).join('\n')).toContain('--download-only wine')
    expect(wine.steps).toContainEqual(expect.objectContaining({ name: 'Shut down wineserver', if: 'always()' }))
    // Graph construction needs a pnpm entrypoint but never launches it.
    const previous = process.env.npm_execpath
    process.env.npm_execpath = '/test/pnpm.cjs'
    try {
      for (const mode of ['ci-linux-primary', 'ci-windows-complete'] as const) {
        expect(gatesForMode(mode).map(gate => gate.displayCommand).join('\n')).not.toMatch(/wine/i)
      }
    } finally {
      if (previous === undefined) Reflect.deleteProperty(process.env, 'npm_execpath')
      else process.env.npm_execpath = previous
    }
    expect(process.env.npm_execpath).toBe(previous)
  })

  it('retains the complete release matrix independently of CI scheduling', () => {
    const release = workflow('python-release.yml')
    const calls = Object.values(release.jobs).filter(job => job.uses === runtimeBuilder)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.with).toMatchObject({
      release: true,
      targets: 'node24-linux-x64,node24-linux-arm64,node24-macos-arm64,node24-macos-x64,node24-win-x64',
    })
  })
})
