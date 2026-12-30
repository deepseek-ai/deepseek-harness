/** Release rehearsal routing and persistent-runner isolation, without executing release builds. */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { load } from 'js-yaml'
import { describe, expect, it, onTestFinished } from 'vitest'

const root = resolve(import.meta.dirname, '../..')
const repository = 'deepseek-harness/deepseek-harness'
const selfhosted = ['self-hosted', 'linux', 'x64', 'vm-backup']
const hosted = 'ubuntu-24.04'
/** GitHub-hosted runner with the memory for the Host aggregate check, which every pack build outside pull requests runs. */
const largeHosted = 'dsh-ubuntu-24-04-8core'

interface Step {
  env?: Record<string, string>
  name?: string
  uses?: string
  run?: string
  if?: string
  with?: Record<string, unknown>
}
interface Workflow {
  on: Record<string, unknown>
  permissions: Record<string, string>
  jobs: Record<string, {
    name: string
    'runs-on': string
    steps: Step[]
    uses?: string
    if?: string
    with?: Record<string, unknown>
    needs?: string | string[]
    environment?: string
    permissions?: Record<string, string>
    outputs?: Record<string, string>
    env?: Record<string, string>
  }>
}

function workflow(file: string): Workflow {
  return load(readFileSync(resolve(root, '.github/workflows', file), 'utf8')) as Workflow
}

// This canonical-case corpus has matching Actions/JavaScript comparison results.
// This is not an Actions interpreter: string case-folding and general coercion differ.
// Missing context properties use the Actions empty-string value.
function evaluate(expression: string, context: Record<string, string | boolean>): unknown {
  const source = expression.trim().replace(/^\$\{\{|\}\}$/g, '')
    .replace(/\b(?:github|vars|runner|inputs|steps)(?:\.[a-zA-Z_][a-zA-Z_0-9-]*)+/g,
      key => JSON.stringify(context[key] ?? ''))
  return runInNewContext(source, {
    fromJSON: JSON.parse, startsWith: (value: string, prefix: string) => value.startsWith(prefix),
  }, { timeout: 1000 })
}

function assertSharedPersistentStore(run: string | undefined): void {
  expect(run).toContain('store_root="$HOME/.local/share/pnpm/store"')
  expect(run).toContain('echo "PNPM_CONFIG_STORE_DIR=$store_root" >> "$GITHUB_ENV"')
  expect(run).toContain('store_path=$(PNPM_CONFIG_STORE_DIR="$store_root" pnpm store path --silent)')
}

const trustedPr = {
  'vars.DSH_CI_FAILOVER_LINUX': 'selfhosted',
  'github.repository': repository,
  'github.actor': 'maintainer',
  'github.event_name': 'pull_request',
  'github.ref': 'refs/pull/42/merge',
  'github.event.pull_request.head.repo.full_name': repository,
  'github.event.pull_request.head.repo.fork': false,
  'github.event.pull_request.user.login': 'contributor',
}
const trustedPush = {
  'vars.DSH_CI_FAILOVER_LINUX': 'selfhosted',
  'github.repository': repository,
  'github.actor': 'maintainer',
  'github.event_name': 'push',
  'github.ref': 'refs/heads/master',
}
const fallbackCases: Array<[string, Record<string, string | boolean>]> = [
  ['unset switch', { ...trustedPr, 'vars.DSH_CI_FAILOVER_LINUX': '' }],
  ['hosted switch', { ...trustedPr, 'vars.DSH_CI_FAILOVER_LINUX': 'hosted' }],
  ['unknown switch', { ...trustedPr, 'vars.DSH_CI_FAILOVER_LINUX': 'true' }],
  ['fork PR', { ...trustedPr, 'github.event.pull_request.head.repo.full_name': 'outsider/fork', 'github.event.pull_request.head.repo.fork': true }],
  ['different head repository', { ...trustedPr, 'github.event.pull_request.head.repo.full_name': 'outsider/repo' }],
  ['fork flag', { ...trustedPr, 'github.event.pull_request.head.repo.fork': true }],
  ['Dependabot author rerun by maintainer', { ...trustedPr, 'github.event.pull_request.user.login': 'dependabot[bot]' }],
  ['Dependabot PR actor', { ...trustedPr, 'github.actor': 'dependabot[bot]' }],
  ['Dependabot push actor', { ...trustedPush, 'github.actor': 'dependabot[bot]' }],
  ['non-master push', { ...trustedPush, 'github.ref': 'refs/heads/topic' }],
  ['tag push', { ...trustedPush, 'github.ref': 'refs/tags/dsh-v1.0.0' }],
  ['push in another repository', { ...trustedPush, 'github.repository': 'outsider/fork' }],
  ['dispatch on master', { ...trustedPush, 'github.event_name': 'workflow_dispatch' }],
  ['dispatch on topic', { ...trustedPush, 'github.event_name': 'workflow_dispatch', 'github.ref': 'refs/heads/topic' }],
  ['dispatch on tag', { ...trustedPush, 'github.event_name': 'workflow_dispatch', 'github.ref': 'refs/tags/dsh-v1.0.0' }],
  ['pull_request_target', { ...trustedPr, 'github.event_name': 'pull_request_target' }],
  ['missing PR payload', { ...trustedPush, 'github.event_name': 'pull_request' }],
]

for (const [file, jobIds] of [['release.yml', ['dependencies', 'pack']], ['release-vendor.yml', ['pack']]] as const) {
  describe(file, () => {
    const release = workflow(file)
    it('preserves the logical jobs, rehearsal events and read-only permission', () => {
      expect(Object.keys(release.jobs)).toEqual(jobIds)
      expect(release.on).toEqual({ pull_request: null, push: { branches: ['master'] }, workflow_dispatch: null })
      expect(release.permissions).toEqual({ contents: 'read' })
    })
    for (const jobId of jobIds) {
      describe(jobId, () => {
        const job = release.jobs[jobId]!
        const fallback = (context: Record<string, string | boolean>): string =>
          jobId === 'pack' && evaluate("github.event_name != 'pull_request'", context) === true ? largeHosted : hosted
        it('routes trusted PRs and master pushes onto the existing Linux pool', () => {
          expect(evaluate(job['runs-on'], trustedPr)).toEqual(selfhosted)
          expect(evaluate(job['runs-on'], trustedPush)).toEqual(selfhosted)
          expect(evaluate(job['runs-on'], { ...trustedPush, 'vars.DSH_CI_FAILOVER_LINUX': '' })).toBe(fallback(trustedPush))
        })
        it.each(fallbackCases)('keeps %s hosted', (_name, context) => {
          expect(evaluate(job['runs-on'], context)).toBe(fallback(context))
        })
        it('cleans stale checkout output and isolates setup before any pnpm invocation', () => {
          expect(job.steps[0]).toMatchObject({ uses: 'actions/checkout@v7.0.1', with: { clean: true, 'persist-credentials': false } })
          const cacheIndex = job.steps.findIndex(step => step.run?.includes('NODE_COMPILE_CACHE='))
          const pnpmIndex = job.steps.findIndex(step => step.uses?.startsWith('pnpm/') || /\bpnpm\b/.test(step.run ?? ''))
          expect(cacheIndex).toBeGreaterThan(0)
          expect(cacheIndex).toBeLessThan(pnpmIndex)
          expect(job.steps[cacheIndex]?.run).toContain('echo "NODE_COMPILE_CACHE=${{ runner.temp }}/node-compile-cache" >> "$GITHUB_ENV"')
          expect(job.steps[cacheIndex]?.run).toContain('echo "npm_config_devdir=${{ runner.temp }}/node-gyp" >> "$GITHUB_ENV"')
          expect(job.steps[cacheIndex]?.run).toContain('echo "TMPDIR=${{ runner.temp }}" >> "$GITHUB_ENV"')
          expect(job.steps.find(step => step.uses === 'pnpm/action-setup@v5.0.0')?.with?.dest)
            .toBe('${{ runner.temp }}/setup-pnpm-${{ github.run_id }}-${{ github.run_attempt }}-${{ github.job }}')
          expect(job.steps.find(step => step.name === 'Install (immutable)')?.run).toBe('pnpm install --frozen-lockfile')
        })
        it('retains the configured shared npm cache', () => {
          expect(JSON.stringify(release)).not.toMatch(/npm_config_cache/i)
        })
        it.each(['', 'store_root="${RUNNER_TEMP%/*}/pnpm-store"', 'store_root="$RUNNER_TEMP/pnpm-store"'])(
          'rejects missing, runner-private, or job-temporary store placement: %s', (replacement) => {
            const run = job.steps.find(step => step.name === 'Configure pnpm store path')?.run
              ?.replace('store_root="$HOME/.local/share/pnpm/store"', replacement)
            expect(() => { assertSharedPersistentStore(run) }).toThrow()
          },
        )
        it('uses the shared persistent store without remote cache reads or writes on self-hosted', () => {
          assertSharedPersistentStore(job.steps.find(step => step.name === 'Configure pnpm store path')?.run)
          const caches = job.steps.filter(step => step.uses?.startsWith('actions/cache'))
          expect(caches.map(step => step.uses)).toEqual(['actions/cache/restore@v6.1.0'])
          for (const step of caches) {
            expect(evaluate(step.if!, { 'runner.environment': 'self-hosted' })).toBe(false)
            expect(evaluate(step.if!, { 'runner.environment': 'github-hosted' })).toBe(true)
          }
          const nodeSetup = job.steps.find(step => step.uses === 'actions/setup-node@v7.0.0')
          expect(nodeSetup?.with?.cache).toBeUndefined()
          expect(nodeSetup?.with?.['package-manager-cache']).toBe(false)
        })
        it('retains the dependency and pack verification commands', () => {
          const commands = job.steps.flatMap(step => step.run === undefined ? [] : [step.run])
          if (jobId === 'dependencies') {
            // Both verifications share one step so the lane pays the longer half.
            const combined = commands.find(command => command.includes('verify-package-dependencies'))
            expect(combined).toContain('verify-npm-install-layout')
            expect(combined).toContain('wait "$layout_pid"')
          } else {
            const family = file === 'release.yml' ? 'dsh' : 'vendor'
            const output = family === 'dsh' ? 'dist/npm' : 'dist/npm-vendor'
            expect(job.steps[0]?.with?.['fetch-depth']).toBe(1)
            expect(commands).toContain('pnpm run release:verify --family ' + family)
            expect(commands).toContain(family === 'dsh'
              ? "${{ github.event_name == 'pull_request' && 'pnpm run build:artifacts --profile official --stage-dsh-docs' || 'pnpm run build:official' }}"
              : "${{ github.event_name == 'pull_request' && 'pnpm exec tsx scripts/compile-referenced-projects.ts host-libraries' || 'pnpm run build:lib:host' }}")
            expect(commands).toContain('pnpm run release:pack --family ' + family + ' --out ' + output + ' --concurrency 8')
            expect(commands).toContain('pnpm run release:verify-packed-install --family ' + family + ' --from ' + output
              + (family === 'dsh' ? ' --from dist/npm-vendor --from dist/npm-landlock' : ''))
            // release.yml ends by uploading CI results.
            expect(job.steps.at(family === 'dsh' ? -2 : -1)).toMatchObject({ uses: 'actions/upload-artifact@v7.0.1', with: { path: output + '/*', 'retention-days': 7 } })
          }
          expect(JSON.stringify(job)).not.toMatch(/secrets\.|release:publish|npm-publish/)
        })
      })
    }
  })
}

it('keeps vendor publication manual and entirely hosted', () => {
  const publish = workflow('release-vendor-publish.yml')
  expect(Object.keys(publish.on)).toEqual(['workflow_dispatch'])
  for (const [name, job] of Object.entries(publish.jobs)) expect(job['runs-on']).toBe(name === 'pack' ? largeHosted : hosted)
})
it('keeps DSH publication manual, selects the macOS and signed Windows helpers', () => {
  const publish = workflow('release-publish.yml')
  expect(Object.keys(publish.on)).toEqual(['workflow_dispatch'])
  expect(publish.jobs['cua-helper-macos']).toMatchObject({
    uses: './.github/workflows/cua-helper-package-macos.yml',
    with: { reuse: true, preset: 'production', cua_macos_run_id: '${{ inputs.cua_macos_run_id }}' },
  })
  expect(publish.jobs['cua-helper-windows']).toMatchObject({
    uses: './.github/workflows/cua-helper-package-windows.yml',
    with: {
      sign: true,
      'skip-signing-ref-check': '${{ inputs.skip-windows-signing-ref-check }}',
      cua_windows_run_id: '${{ inputs.cua_windows_run_id }}',
    },
  })
  expect(publish.on['workflow_dispatch']).toMatchObject({ inputs: { cua_windows_run_id: { type: 'string', default: '' } } })
  for (const [name, job] of Object.entries(publish.jobs)) {
    if (name !== 'cua-helper-macos' && name !== 'cua-helper-windows') expect(job['runs-on']).toBe(name === 'pack' ? largeHosted : hosted)
  }
  expect(JSON.stringify(publish)).not.toContain('cua_run_attempt')
  expect(publish.on['workflow_dispatch']).toMatchObject({ inputs: { 'skip-tag-check': {
    description: 'Skip release tag validation for the selected ref; other publication checks still apply.',
  } } })
  expect(publish.on['workflow_dispatch']).toMatchObject({ inputs: { 'skip-windows-signing-ref-check': { type: 'boolean', default: false } } })
  expect(publish.jobs['pack']!.needs).toEqual(['cua-helper-macos', 'cua-helper-windows'])
  expect(publish.jobs['publish']!.needs).toEqual(['pack', 'oidc-check', 'oidc-stage', 'oidc-activate'])
})

const releaseTag = 'refs/tags/dsh-v0.4.1-alpha.1'
const initJobs = ['oidc-stage', 'oidc-activate']
const buildJobs = ['cua-helper-macos', 'cua-helper-windows', 'pack']
const releaseJobs = [...buildJobs, 'publish']

/** Jobs of a publishing workflow that run after `oidc-check`, given its outputs and at most one failing job. */
function publishJobs(options: {
  file?: string
  mode: string
  ref: string
  missing?: string
  pending?: string
  skipTagCheck?: boolean
  failing?: string
}): string[] {
  const results: Record<string, string> = {}
  for (const [id, job] of Object.entries(workflow(options.file ?? 'release-publish.yml').jobs)) {
    const needs = [job.needs ?? []].flat()
    const outputs: Record<string, string> = { missing: options.missing ?? '0', pending: options.pending ?? '0' }
    const expression = (job.if ?? 'true')
      .replaceAll('needs.*.result', JSON.stringify(needs.map(need => results[need])))
      .replace(/needs\.([a-z-]+)\.result/g, (_match, need: string) => JSON.stringify(results[need]))
      .replace(/needs\.oidc-check\.outputs\.([a-z]+)/g, (_match, output: string) => JSON.stringify(outputs[output]))
      .replaceAll('!cancelled()', 'true')
      .replaceAll('contains(', '((list, value) => list.includes(value))(')
    // Without a status function, GitHub also requires every needed job to have succeeded.
    const statusChecked = job.if?.includes('cancelled()') === true || needs.every(need => results[need] === 'success')
    const runs = statusChecked && evaluate(expression, {
      'inputs.mode': options.mode, 'inputs.skip-tag-check': options.skipTagCheck ?? false, 'github.ref': options.ref,
    }) === true
    const outcome = id === options.failing ? 'failure' : 'success'
    results[id] = runs ? outcome : 'skipped'
  }
  return Object.keys(results).filter(id => id !== 'oidc-check' && results[id] !== 'skipped')
}

it.each([
  ['release from a tag', { mode: 'release', ref: releaseTag }, releaseJobs],
  ['release with an uninitialized package', { mode: 'release', ref: releaseTag, failing: 'oidc-check' }, buildJobs],
  ['release from a branch', { mode: 'release', ref: 'refs/heads/master' }, []],
  ['release from a branch without the tag check', { mode: 'release', ref: 'refs/heads/master', skipTagCheck: true }, buildJobs],
  ['initialization with new packages', { mode: 'oidc-init', ref: 'refs/heads/master', missing: '1', pending: '2' }, initJobs],
  ['initialization of existing packages', { mode: 'oidc-init', ref: 'refs/heads/release/dsh-0.4.0', pending: '2' }, ['oidc-activate']],
  ['initialization with nothing to do', { mode: 'oidc-init', ref: releaseTag }, []],
  ['initialization whose check fails after counting', { mode: 'oidc-init', ref: releaseTag, pending: '1', failing: 'oidc-check' }, []],
  ['initialization whose placeholder upload fails', { mode: 'oidc-init', ref: releaseTag, missing: '1', pending: '1', failing: 'oidc-stage' }, ['oidc-stage']],
  ['both with new packages', { mode: 'oidc-init-and-release', ref: releaseTag, missing: '1', pending: '1' }, [...initJobs, ...releaseJobs]],
  ['both with nothing to initialize', { mode: 'oidc-init-and-release', ref: releaseTag }, releaseJobs],
  ['both when activation fails', { mode: 'oidc-init-and-release', ref: releaseTag, pending: '1', failing: 'oidc-activate' }, ['oidc-activate', ...buildJobs]],
  ['both when the placeholder upload fails', { mode: 'oidc-init-and-release', ref: releaseTag, missing: '1', pending: '1', failing: 'oidc-stage' }, ['oidc-stage', ...buildJobs]],
  ['release whose pack fails', { mode: 'release', ref: releaseTag, failing: 'pack' }, buildJobs],
])('runs only the jobs of the selected publishing mode: %s', (_name, options, expected) => {
  expect(publishJobs(options)).toEqual(expected)
})

const vendorTag = 'refs/tags/vendor-cordis-v4.3.1'

it.each([
  ['release from a tag', { mode: 'release', ref: vendorTag }, ['pack', 'publish']],
  ['release with an uninitialized package', { mode: 'release', ref: vendorTag, failing: 'oidc-check' }, ['pack']],
  ['release from a branch', { mode: 'release', ref: 'refs/heads/master' }, ['pack']],
  ['initialization with new packages', { mode: 'oidc-init', ref: 'refs/heads/master', missing: '1', pending: '2' }, initJobs],
  ['both with new packages', { mode: 'oidc-init-and-release', ref: vendorTag, missing: '1', pending: '1' }, [...initJobs, 'pack', 'publish']],
  ['both when activation fails', { mode: 'oidc-init-and-release', ref: vendorTag, pending: '1', failing: 'oidc-activate' }, ['oidc-activate', 'pack']],
])('runs only the jobs of the selected vendor publishing mode: %s', (_name, options, expected) => {
  expect(publishJobs({ ...options, file: 'release-vendor-publish.yml' })).toEqual(expected)
})

it('initializes both families with the same jobs, each for its own packages', () => {
  const [dsh, vendor] = ['release-publish.yml', 'release-vendor-publish.yml'].map((file) => {
    const { on, jobs } = workflow(file)
    const { inputs } = on['workflow_dispatch'] as { inputs: Record<string, unknown> }
    expect(inputs['mode']).toMatchObject({ default: 'oidc-init-and-release' })
    return { inputs: [inputs['mode'], inputs['oidc-packages']], jobs: ['oidc-check', ...initJobs].map(id => jobs[id]) }
  })
  expect(JSON.stringify(vendor)).toBe(JSON.stringify(dsh).replaceAll('--family dsh', '--family vendor'))
})

it.each(['release-publish.yml', 'release-vendor-publish.yml'])('names the job that `release:oidc trust` looks for: %s', (file) => {
  expect(workflow(file).jobs['oidc-activate']!.name).toBe('Activate npm OIDC')
})

it('queues publishing and dist-tag moves behind each other without cancelling any', () => {
  for (const [file, job] of [['release-publish.yml', 'publish'], ['release-vendor-publish.yml', 'publish'], ['npm-dist-tag.yml', 'apply']] as const) {
    const { jobs } = load(readFileSync(resolve(root, '.github/workflows', file), 'utf8')) as { jobs: Record<string, { concurrency?: unknown }> }
    expect(jobs[job]!.concurrency, file).toEqual({ group: 'Release-publish', queue: 'max', 'cancel-in-progress': false })
  }
})

it('starts building without waiting for OIDC setup', () => {
  expect(workflow('release-publish.yml').jobs['cua-helper-macos']!.needs).toBeUndefined()
  expect(workflow('release-publish.yml').jobs['cua-helper-windows']!.needs).toBeUndefined()
  expect(workflow('release-vendor-publish.yml').jobs['pack']!.needs).toBeUndefined()
})

it.each([
  ['release-publish.yml', 'pnpm run release:oidc verify --family dsh', 'pnpm run release:publish --family dsh'],
  ['release-vendor-publish.yml', 'pnpm run release:oidc verify --family vendor', 'pnpm run release:publish --family vendor'],
])('publishes %s only through OIDC and keeps the stage-only token out of the publishing jobs', (file, verify, publish) => {
  const { jobs } = workflow(file)
  const tokenJobs = Object.keys(jobs).filter(id => JSON.stringify(jobs[id]).includes('secrets.'))
  expect(tokenJobs).toEqual(['oidc-stage'])
  for (const id of tokenJobs) expect(jobs[id]).toMatchObject({ environment: 'npm-stage' })
  for (const id of ['oidc-activate', 'publish']) {
    expect(jobs[id]).toMatchObject({ environment: 'npm-publish', permissions: { contents: 'read', 'id-token': 'write' } })
  }
  const steps = jobs['publish']!.steps.map(step => step.run ?? '')
  const verifyIndex = steps.indexOf(verify)
  expect(verifyIndex).toBeGreaterThan(-1)
  expect(steps.findIndex(run => run.includes(publish))).toBeGreaterThan(verifyIndex)
})

const companions = [
  ['dispatch-python', 'publish-python', 'python-release.yml', ['-F', 'inputs[publish]=true']],
  ['dispatch-docs', 'deploy-docs', 'docs-pages.yml', []],
] as const

it.each(companions)('runs %s independently when requested on a DSH tag', (jobId, input) => {
  const publish = workflow('release-publish.yml')
  const dispatch = publish.jobs[jobId]!
  expect(publish.on['workflow_dispatch']).toMatchObject({ inputs: { [input]: { type: 'boolean', default: false } } })
  expect(dispatch.needs).toBeUndefined()
  expect(dispatch.permissions).toEqual({ actions: 'write' })
  const ref = 'refs/tags/dsh-v0.2.3-alpha.4'
  const defaults = { 'inputs.publish-python': false, 'inputs.deploy-docs': false }
  expect(evaluate(dispatch.if!, { ...defaults, 'github.ref': ref })).toBe(false)
  expect(evaluate(dispatch.if!, { ...defaults, 'github.ref': ref, [`inputs.${input}`]: true })).toBe(true)
  const toggles = { 'inputs.publish-python': true, 'inputs.deploy-docs': true }
  expect(evaluate(dispatch.if!, { ...toggles, 'github.ref': ref })).toBe(true)
  expect(evaluate(dispatch.if!, { ...toggles, 'github.ref': ref, [`inputs.${input}`]: false })).toBe(false)
  for (const otherRef of ['refs/heads/dsh-v0.2.3-alpha.4', 'refs/tags/python-v0.2.3-alpha.4']) {
    expect(evaluate(dispatch.if!, { ...toggles, 'github.ref': otherRef, 'inputs.skip-tag-check': true })).toBe(false)
  }
})

it.skipIf(process.platform === 'win32').each(companions)(
  'records the run started by %s and reports a missing run link', (jobId, _input, workflowFile, inputs) => {
    const step = workflow('release-publish.yml').jobs[jobId]!.steps[0]!
    expect(step.env).toEqual({ GH_TOKEN: '${{ github.token }}' })
    const dir = mkdtempSync(join(tmpdir(), 'dsh-dispatch-'))
    onTestFinished(() => {
      rmSync(dir, { recursive: true, force: true })
    })
    const summary = join(dir, 'summary')
    // Shell startup diagnostics can appear on stderr before the first gh call.
    const argsFile = join(dir, 'gh-args')
    const tag = 'dsh-v0.2.3-alpha.4'
    const url = `https://github.com/${repository}/actions/runs/123`
    const run = (mockUrl: string) => spawnSync('bash', ['-eo', 'pipefail', '-c', `
      gh() {
        printf '%s\\n' "$@" >> "$GH_ARGS_FILE"
        printf '%s' "$MOCK_RUN_URL"
      }
      ${step.run}
    `], {
      encoding: 'utf8',
      env: {
        GITHUB_REPOSITORY: repository,
        GITHUB_REF_NAME: tag,
        GITHUB_STEP_SUMMARY: summary,
        GH_ARGS_FILE: argsFile,
        MOCK_RUN_URL: mockUrl,
      },
    })
    const success = run(url)
    expect(success.error).toBeUndefined()
    expect(success.status, success.stderr).toBe(0)
    expect(readFileSync(argsFile, 'utf8').trimEnd().split('\n')).toEqual([
      'api', '--method', 'POST', '-H', 'X-GitHub-Api-Version: 2026-03-10',
      `repos/${repository}/actions/workflows/${workflowFile}/dispatches`,
      '-f', `ref=${tag}`, ...inputs, '--jq', '.html_url // empty',
    ])
    const recorded = readFileSync(summary, 'utf8')
    expect(recorded).toContain(`](${url}) for \`${tag}\``)
    const missingRun = run('')
    expect(missingRun.error).toBeUndefined()
    expect(missingRun.status).toBe(1)
    expect(missingRun.stdout).toContain('before dispatching again')
    expect(readFileSync(summary, 'utf8')).toBe(recorded)
  },
)

it('skips installation and signing on a helper match and exports the original producer identifiers', () => {
  const helper = workflow('cua-helper-package-macos.yml')
  expect(helper.permissions).toEqual({ contents: 'read', actions: 'read' })
  const job = helper.jobs['package']!
  const select = job.steps.find(step => step.name === 'Find reusable CUA helper')!
  expect(select.run).toBe('node scripts/cua-helper/select-artifact.ts')
  expect(Boolean(evaluate(select.if!, {}))).toBe(false)
  expect(evaluate(select.if!, { 'inputs.reuse': true })).toBe(true)
  expect(select.env?.['CUA_BUILD_KEY']).toBe('${{ steps.build-inputs.outputs.build-key }}')
  const inputs = job.steps.find(step => step.name === 'Record CUA helper build inputs')!
  expect(inputs.run).toBe('node scripts/cua-helper/build-inputs.ts')
  expect(inputs.if).toBeUndefined()
  expect(job.steps.indexOf(inputs)).toBeLessThan(job.steps.indexOf(select))
  const expensive = job.steps.filter(step => step.uses === 'pnpm/action-setup@v5.0.0'
    || step.name === 'Install locked dependencies' || step.name === 'Build and verify notarized applications'
    || step.uses === 'actions/upload-artifact@v7.0.1')
  expect(expensive).toHaveLength(4)
  expect(job.steps.find(step => step.name === 'Install locked dependencies')?.run)
    .toBe('pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile')
  const build = job.steps.find(step => step.name === 'Build and verify notarized applications')!
  expect(build.run).toContain('node --import tsx/esm scripts/cua-helper/package.ts --out dist/cua-helper')
  expect(build.run).not.toContain('pnpm exec')
  for (const step of expensive) {
    expect(job.steps.indexOf(select)).toBeLessThan(job.steps.indexOf(step))
    expect(evaluate(step.if!, { 'steps.retained.outputs.artifact-id': '456' })).toBe(false)
    expect(evaluate(step.if!, { 'steps.retained.outputs.artifact-id': '' })).toBe(true)
  }
})

it.each(['macos', 'windows'])('identifies the original %s helper artifact and build', (platform) => {
  const job = workflow(`cua-helper-package-${platform}.yml`).jobs['package']!
  expect(job.outputs).toEqual({
    'artifact-id': '${{ steps.retained.outputs.artifact-id || steps.upload.outputs.artifact-id }}',
    'run-id': '${{ steps.retained.outputs.run-id || github.run_id }}',
    'build-key': '${{ steps.build-inputs.outputs.build-key }}',
  })
  const upload = job.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'))
  const name = [`cua-helper-${platform}`, '${{ github.run_id }}', '${{ github.run_attempt }}', '${{ steps.build-inputs.outputs.build-key }}'].join('-')
  expect(upload?.with?.name).toBe(name)
})

it.each([
  ['macos', 'dist/cua-helper', 'Stage verified macOS helper applications'],
  ['windows', 'dist/cua-helper-windows', 'Stage Windows CUA helper'],
])('stages the selected %s artifact after building and before packing', (platform, path, stageName) => {
  const publish = workflow('release-publish.yml')
  expect(publish.permissions).toEqual({ contents: 'read', actions: 'read' })
  const pack = publish.jobs['pack']!
  expect(pack.permissions).toEqual({ contents: 'read', actions: 'read' })
  const download = pack.steps.find(step => step.with?.path === path)!
  const producer = 'needs.cua-helper-' + platform + '.outputs'
  expect(download.uses).toBe('actions/download-artifact@v8.0.1')
  expect(download.with).toEqual({
    'artifact-ids': '${{ ' + producer + '.artifact-id }}', 'run-id': '${{ ' + producer + '.run-id }}',
    'github-token': '${{ github.token }}', path,
  })
  expect(download.if).toBeUndefined()
  const stage = pack.steps.find(step => step.name === stageName)!
  expect(stage.if).toBeUndefined()
  if (platform === 'macos') {
    expect(stage.env).toEqual({ CUA_EXPECTED_BUILD_KEY: '${{ needs.cua-helper-macos.outputs.build-key }}' })
    expect(stage.run).toContain('scripts/cua-helper/stage.ts --from dist/cua-helper/extracted')
  } else {
    expect(stage.env).toEqual({ CUA_BUILD_KEY: '${{ needs.cua-helper-windows.outputs.build-key }}' })
    expect(stage.run).toContain('.signing == "authenticode" and .commit == env.GITHUB_SHA and .buildKey == env.CUA_BUILD_KEY')
    expect(stage.run).toContain('dest=packages/computer-use/cua-windows/native/bin/win-x64')
    expect(stage.run).toContain('unzip -q dist/cua-helper-windows/cua-helper-win-x64.zip -d "$dest"')
    expect(stage.run).toContain('test -f "$dest/dsh-app-cast-helper.exe"')
    expect(stage.run).toContain('test -f "$dest/dsh-app-cast-helper.LICENSE"')
    expect(stage.run).toContain('test -f "$dest/dsh-app-cast-helper.json"')
  }
  expect(pack.steps.indexOf(stage)).toBeGreaterThan(pack.steps.indexOf(download))
  expect(pack.steps.indexOf(stage)).toBeGreaterThan(pack.steps.findIndex(step => step.name === 'Build'))
  expect(pack.steps.indexOf(stage)).toBeLessThan(pack.steps.findIndex(step => step.name === 'Pack release tarballs'))
})

function checkHelperRef(step: Step, env: NodeJS.ProcessEnv, allowed: boolean, diagnostic: string): void {
  const source = /^node -e '([\s\S]+)'$/u.exec(step.run!.trim())?.[1]
  expect(source).toBeDefined()
  const cwd = mkdtempSync(join(tmpdir(), 'cua-workflow-ref-'))
  onTestFinished(() => { rmSync(cwd, { recursive: true, force: true }) })
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ version: '1.2.3' }))
  const result = spawnSync(process.execPath, ['-e', source!], {
    cwd, encoding: 'utf8', timeout: 15_000, env: { SystemRoot: process.env.SystemRoot, ...env },
  })
  expect(result.error).toBeUndefined()
  expect(result.signal).toBeNull()
  expect(result.status, result.stderr).toBe(allowed ? 0 : 1)
  if (!allowed) expect(result.stderr).toContain(diagnostic)
}

it.each([
  ['refs/heads/master', 'workflow_dispatch', 'false', true],
  ['refs/tags/dsh-v1.2.3', 'workflow_dispatch', 'false', true],
  ['refs/tags/dsh-v1.2.4', 'workflow_dispatch', 'false', false],
  ['refs/heads/topic', 'workflow_dispatch', 'false', false],
  ['refs/heads/dsh-v1.2.3', 'workflow_dispatch', 'false', false],
  ['refs/heads/master', 'pull_request_target', 'false', false],
  // The option admits any ref and still requires a manual run.
  ['refs/heads/topic', 'workflow_dispatch', 'true', true],
  ['refs/heads/topic', 'workflow_dispatch', '', false],
  ['refs/heads/topic', 'pull_request_target', 'true', false],
] as const)('checks the Windows signing source %s on %s with the ref check option %j immediately after checkout', (ref, event, skip, allowed) => {
  const steps = workflow('cua-helper-package-windows.yml').jobs['package']!.steps
  const validation = steps[2]!
  expect(validation).toMatchObject({
    id: 'validate-signing-source', if: 'inputs.sign', env: { SKIP_SIGNING_REF_CHECK: '${{ inputs.skip-signing-ref-check }}' },
  })
  expect(validation).not.toHaveProperty('continue-on-error')
  checkHelperRef(validation, { GITHUB_REF: ref, GITHUB_EVENT_NAME: event, SKIP_SIGNING_REF_CHECK: skip }, allowed, 'Windows npm signing requires')
})

it('resets the persistent Windows signing checkout before Git can traverse pnpm junctions', () => {
  const desktop = workflow('windows-package.yml').jobs['package']!.steps
  const reset = desktop.find(step => step.name === 'Reset packaging checkout')!
  const steps = workflow('cua-helper-package-windows.yml').jobs['package']!.steps
  expect(reset.run).toBeTruthy()
  expect(steps[0]).toEqual({ ...reset, if: 'inputs.sign' })
  expect(steps[1]?.uses).toMatch(/^actions\/checkout@/u)
})

it('retains Windows signing diagnostics even on failure, only after source validation succeeds', () => {
  const job = workflow('cua-helper-package-windows.yml').jobs['package']!
  expect(job.steps.at(-1)).toMatchObject({
    if: "always() && inputs.sign && steps.validate-signing-source.outcome == 'success' && steps.retained.outputs.artifact-id == ''",
    'continue-on-error': true,
    uses: 'actions/upload-artifact@v7.0.1',
    with: {
      name: 'cua-windows-signing-logs-${{ github.run_id }}-${{ github.run_attempt }}',
      path: '${{ github.workspace }}/apps/desktop/.desktop-build/packaging-runs/',
      'include-hidden-files': true, 'if-no-files-found': 'warn', 'retention-days': 14,
    },
  })
  expect(job.steps.find(step => step.with?.path === 'dist/cua-helper-win-x64.zip')).toMatchObject({ id: 'upload' })
})

it('signs only npm builds and hashes the verified files before archiving', () => {
  const helper = workflow('cua-helper-package-windows.yml')
  expect(Object.keys(helper.on).sort()).toEqual(['workflow_call', 'workflow_dispatch'])
  expect(helper.on['workflow_dispatch']).toBeNull()
  expect(helper.on['workflow_call']).toMatchObject({
    inputs: {
      sign: { type: 'boolean', default: false },
      'skip-signing-ref-check': { type: 'boolean', default: false },
      cua_windows_run_id: { type: 'string', default: '' },
    },
  })
  expect(workflow('dsh-internal-release.yml').jobs['cua-helper-windows']!.with).toBeUndefined()
  expect(Object.keys(helper.jobs)).toEqual(['package'])
  const job = helper.jobs['package']!
  expect(job.needs).toBeUndefined()
  expect(job.if).toBeUndefined()
  expect(job).toHaveProperty('concurrency', {
    group: "${{ inputs.sign && 'ci4web-package' || format('cua-windows-{0}-{1}', github.run_id, github.run_attempt) }}",
    queue: 'max', 'cancel-in-progress': false,
  })
  expect(job.steps.find(step => step.name === 'Install signing dependencies')?.run)
    .toBe('pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile')
  expect(evaluate(job['runs-on'], { 'inputs.sign': true })).toBe('dsh-win-package-trial')
  expect(evaluate(job['runs-on'], { 'inputs.sign': false })).toBe('windows-latest')
  const buildAppCast = job.steps.find(step => step.name === 'Build Windows app-cast helper')!
  expect(buildAppCast.if).toBe("inputs.sign && steps.retained.outputs.artifact-id == ''")
  expect(buildAppCast.run).toContain('packages/computer-use/app-cast/native/build.mjs')
  expect(buildAppCast.run).toContain("'--output-directory', 'dist/cua-helper-win-x64'")
  const signing = job.steps.find(step => step.run === 'node --import tsx/esm scripts/cua-helper/sign-windows.ts')!
  expect(signing).toMatchObject({ if: "inputs.sign && steps.retained.outputs.artifact-id == ''", id: 'signing' })
  const metadata = job.steps.find(step => step.name === 'Add helper metadata')!
  expect(metadata.env).toEqual({
    SIGNED: "${{ steps.signing.outcome == 'success' }}",
    INCLUDE_APP_CAST: '${{ inputs.sign }}',
    CUA_BUILD_KEY: '${{ steps.build-inputs.outputs.build-key }}',
  })
  expect(metadata.run).toContain("signing = if ($env:SIGNED -eq 'true') { 'authenticode' } else { 'unsigned' }")
  expect(metadata.run).toContain('Get-FileHash $_.FullName -Algorithm SHA256')
  expect(metadata.run).toContain('dsh-app-cast-helper.json')
  const names = job.steps.map(step => step.name)
  expect(names.indexOf('Publish Windows CUA helper')).toBeGreaterThan(-1)
  expect(job.steps.indexOf(buildAppCast)).toBeGreaterThan(names.indexOf('Publish Windows CUA helper'))
  expect(job.steps.indexOf(signing)).toBeGreaterThan(job.steps.indexOf(buildAppCast))
  expect(job.steps.indexOf(metadata)).toBeGreaterThan(job.steps.indexOf(signing))
  expect(names.indexOf('Archive publish output')).toBeGreaterThan(job.steps.indexOf(metadata))
})

it('reuses the original Windows ZIP without signing or uploading a copy', () => {
  const helper = workflow('cua-helper-package-windows.yml')
  expect(helper.permissions).toEqual({ contents: 'read', actions: 'read' })
  const job = helper.jobs['package']!
  const selection = job.steps.find(step => step.name === 'Find reusable signed Windows CUA helper')!
  expect(selection).toMatchObject({
    id: 'retained', if: 'inputs.sign', run: 'node scripts/cua-helper/select-artifact.ts --windows',
    env: { GH_TOKEN: '${{ github.token }}', CUA_WINDOWS_RUN_ID: '${{ inputs.cua_windows_run_id }}', CUA_BUILD_KEY: '${{ steps.build-inputs.outputs.build-key }}' },
  })
  const inputs = job.steps.find(step => step.name === 'Record Windows CUA helper build inputs')!
  expect(inputs.env).toEqual({ INCLUDE_APP_CAST: '${{ inputs.sign }}' })
  expect(inputs.run).toContain('win-x64+app-cast')
  expect(inputs.run).toContain('$env:GITHUB_SHA`n$sdk`n$scope')
  expect(job.steps.indexOf(inputs)).toBeLessThan(job.steps.indexOf(selection))
  const build = job.steps.slice(job.steps.indexOf(selection) + 1, -1)
  expect(build).toHaveLength(9)
  for (const step of build) {
    expect(evaluate(step.if!, { 'inputs.sign': true, 'steps.retained.outputs.artifact-id': '456' })).toBe(false)
    expect(evaluate(step.if!, { 'inputs.sign': true, 'steps.retained.outputs.artifact-id': '' })).toBe(true)
  }
  expect(build.filter(step => evaluate(step.if!, { 'inputs.sign': false })).map(step => step.name ?? step.uses)).toEqual([
    'Restore locked Windows helper and run protocol checks', 'Publish Windows CUA helper', 'Add helper metadata',
    'Archive publish output', 'actions/upload-artifact@v7.0.1',
  ])
})

it('checks out the Actions run commit and exposes only the preset on the manual helper form', () => {
  const helper = workflow('cua-helper-package-macos.yml')
  const dispatch = helper.on['workflow_dispatch'] as { inputs: Record<string, unknown> }
  const called = helper.on['workflow_call'] as { inputs: Record<string, unknown> }
  expect(Object.keys(dispatch.inputs)).toEqual(['preset'])
  expect(called.inputs).toEqual({ reuse: { type: 'boolean', default: false },
    cua_macos_run_id: { type: 'string', default: '' }, preset: { type: 'string', default: 'production' } })
  const job = helper.jobs['package']!
  const checkout = job.steps.find(step => step.uses === 'actions/checkout@v7.0.1')!
  expect(checkout.with).toEqual({ 'persist-credentials': false, clean: true })
  expect(job.env).not.toHaveProperty('PACKAGE_SOURCE_REF')
  expect(JSON.stringify(helper)).not.toContain('source_ref')
  expect(workflow('release-publish.yml').jobs['cua-helper-macos']!.with).not.toHaveProperty('source_ref')
})

it.each([
  ['refs/heads/release-candidate', 'test', true, ''],
  ['refs/tags/dsh-v1.2.3', 'production', true, ''],
  ['refs/tags/dsh-v1.2.4', 'production', false, 'Release tag must match product version'],
  ['refs/heads/master', 'invalid', false, 'Invalid preset'],
  ['refs/pull/42/merge', 'test', false, 'Select a trusted repository branch or release tag'],
  ['', 'test', false, 'Select a trusted repository branch or release tag'],
] as const)('validates the run ref %s and preset %s before dependency installation', (ref, preset, accepted, diagnostic) => {
  const job = workflow('cua-helper-package-macos.yml').jobs['package']!
  const validation = job.steps.find(step => step.name === 'Validate run ref and preset')!
  checkHelperRef(validation, { GITHUB_REF: ref, DSH_PACKAGING_PRESET: preset, PACKAGE_SOURCE_REF: 'refs/tags/dsh-v0.0.0' }, accepted, diagnostic)
  expect(job.steps.indexOf(validation)).toBeLessThan(job.steps.findIndex(step => step.name === 'Record CUA helper build inputs'))
})

it.each([
  [false, '', true],
  [true, '', true],
  [true, '456', false],
] as const)('builds for reuse=%s and selected artifact=%s only when required', (reuse, artifactId, build) => {
  const steps = workflow('cua-helper-package-macos.yml').jobs['package']!.steps
  const selection = steps.find(step => step.name === 'Find reusable CUA helper')!
  expect(Boolean(evaluate(selection.if!, reuse ? { 'inputs.reuse': true } : {}))).toBe(reuse)
  for (const step of steps.filter(step => step.uses === 'pnpm/action-setup@v5.0.0'
    || step.name === 'Install locked dependencies' || step.name === 'Build and verify notarized applications'
    || step.uses === 'actions/upload-artifact@v7.0.1')) {
    expect(evaluate(step.if!, { 'steps.retained.outputs.artifact-id': artifactId })).toBe(build)
  }
})

it('moves npm dist-tags only on request, after one approval and never beside a publish job', () => {
  const file = '.github/workflows/npm-dist-tag.yml'
  const { on, permissions, env, jobs } = load(readFileSync(resolve(root, file), 'utf8')) as Workflow & {
    env: Record<string, string>
    jobs: Record<string, { concurrency?: unknown }>
  }
  expect(Object.keys(on)).toEqual(['workflow_dispatch'])
  expect(on['workflow_dispatch']).toMatchObject({ inputs: { release: { required: false, default: '' }, 'dist-tag': { default: 'latest' }, packages: { default: '' } } })
  expect(permissions).toEqual({ contents: 'read' })

  // The tag of the run is the default release; a named one wins; a branch names none and stops at the first step.
  const release = (named: string, type: string, ref: string): unknown =>
    evaluate(env['RELEASE']!, { 'inputs.release': named, 'github.ref_type': type, 'github.ref_name': ref })
  expect(release('', 'tag', 'dsh-v0.4.1')).toBe('dsh-v0.4.1')
  expect(release('dsh-v0.3.0', 'tag', 'dsh-v0.4.1')).toBe('dsh-v0.3.0')
  expect(release('dsh-v0.3.0', 'branch', 'master')).toBe('dsh-v0.3.0')
  expect(release('', 'branch', 'master')).toBe('')
  expect(jobs['plan']!.steps[0]).toMatchObject({ if: "env.RELEASE == ''" })
  expect(jobs['plan']!.steps[0]!.run).toContain('exit 1')

  expect(jobs['plan']!.environment).toBeUndefined()
  expect(JSON.stringify(jobs['plan'])).not.toContain('secrets.')
  expect(jobs['apply']).toMatchObject({
    needs: 'plan', if: "needs.plan.outputs.changes != '0'", environment: 'npm-stage',
    concurrency: { group: 'Release-publish', queue: 'max', 'cancel-in-progress': false },
  })
  for (const job of Object.values(jobs)) {
    // The packages come from the named release; the scripts come from the ref of the run.
    expect(job.steps.find(step => step.with?.path === 'release-source')!.with).toMatchObject({ ref: 'refs/tags/${{ env.RELEASE }}' })
    for (const step of job.steps) expect(step.run ?? '').not.toContain('${{')
  }
  expect(jobs['apply']!.steps.filter(step => JSON.stringify(step).includes('secrets.'))).toEqual([jobs['apply']!.steps.at(-1)])
})
