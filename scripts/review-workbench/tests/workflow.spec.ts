/** Exercise the deployed workflow's event selection and GitHub response handling. */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { parse } from 'yaml'
import { z } from 'zod'
import { commandOptions } from '../src/process.ts'

const yaml = readFileSync(new URL('../../../.github/workflows/review-workbench.yml', import.meta.url), 'utf8')
const job = z.object({
  'runs-on': z.string(),
  'cache-mode': z.string(),
  permissions: z.record(z.string(), z.string()),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  if: z.string().optional(),
  concurrency: z.record(z.string(), z.unknown()).optional(),
  steps: z.array(z.object({
    id: z.string().optional(),
    uses: z.string().optional(),
    'working-directory': z.string().optional(),
    'continue-on-error': z.boolean().optional(),
    run: z.string().optional(),
    with: z.record(z.string(), z.unknown()).optional(),
    env: z.record(z.string(), z.string()).optional(),
  })),
})
const workflow = z.object({
  on: z.record(z.string(), z.unknown()),
  env: z.record(z.string(), z.string()),
  permissions: z.object({}).strict(),
  jobs: z.strictObject({ select: job, reviewers: job, generate: job, publish: job }),
}).parse(parse(yaml))

const { select, reviewers, generate, publish } = workflow.jobs

test('PR updates include drafts and every target, while title and body edits and disabled automation do no work', () => {
  expect(workflow.on).toEqual({
    pull_request: { types: ['opened', 'synchronize', 'reopened', 'edited'] },
    workflow_dispatch: {
      inputs: { pull_number: { description: 'Open PR number, including drafts', type: 'string', required: true } },
    },
  })
  expect(select.if?.replace(/\s+/g, ' ')).toBe("github.event_name == 'workflow_dispatch' || (vars.REVIEW_WORKBENCH_MODE != 'off' && " +
    "(github.event.action != 'edited' || github.event.changes.base.ref.from != null))")
  expect(workflow.env.PULL_NUMBER).toBe('${{ github.event.pull_request.number || inputs.pull_number }}')
  expect(workflow.env.EVENT_HEAD).toBe('${{ github.event.pull_request.head.sha }}')
  expect(workflow.env.EVENT_BASE).toBe('${{ github.event.pull_request.base.ref }}')
  expect(reviewers.needs).toBe('select')
  expect(reviewers.if).toBe("needs.select.outputs.eligible == 'true'")
  expect(generate.needs).toEqual(['select', 'reviewers'])
  expect(generate.if).toBe("!cancelled() && needs.select.outputs.eligible == 'true'")
  expect(publish.if).toBe("!cancelled() && needs.generate.result == 'success'")
})

test('the candidate only runs read-only, while manual and automatic writers share one queue per PR', () => {
  for (const task of [select, reviewers, generate, publish]) {
    expect(task['runs-on']).toBe('ubuntu-24.04')
    expect(task['cache-mode']).toBe('none')
    for (const step of task.steps.filter(s => s.uses?.startsWith('actions/checkout@')))
      expect(step.with?.['persist-credentials']).toBe(false)
  }
  for (const task of [generate, publish])
    expect(task.steps.some(step => step.run?.includes('--prod --frozen-lockfile --ignore-scripts'))).toBe(true)
  for (const task of [select, reviewers, generate])
    expect(task.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' })

  expect(workflow.env.CONTROL_REF).toBe("${{ github.event_name == 'workflow_dispatch' && github.sha || " +
    "format('refs/heads/{0}', github.event.repository.default_branch) }}")
  expect(generate.steps.find(s => s.with?.path === 'control')?.with?.ref).toBe('${{ env.CONTROL_REF }}')
  expect(generate.steps.find(s => s.with?.path === 'candidate')?.with?.ref).toBe('${{ steps.target.outputs.head }}')
  const render = generate.steps.find(s => s.run?.includes('ci.ts generate'))
  expect(render?.run).toContain('ci.ts generate --reviewers')
  expect(render?.env).toBeUndefined()
  expect(publish.needs).toBe('generate')
  expect(publish.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' })
  expect(publish.concurrency).toEqual({
    group: 'review-workbench-${{ github.event.pull_request.number || inputs.pull_number }}',
    'cancel-in-progress': false,
    queue: 'max',
  })
  const refs = publish.steps.filter(s => s.uses?.startsWith('actions/checkout@')).map(s => s.with?.ref)
  expect(refs).toEqual(['${{ env.CONTROL_REF }}'])
  expect(publish.steps.find(s => s.uses?.startsWith('actions/download-artifact@'))?.with?.['digest-mismatch']).toBe('error')
  expect(JSON.stringify([select, generate, publish])).not.toContain('secrets.')
})

test('only the isolated path lookup can mint a token, limited to policy contents', () => {
  const mint = reviewers.steps.find(s => s.id === 'policy-token')
  expect(mint?.uses).toMatch(/^actions\/create-github-app-token@[0-9a-f]{40}$/)
  expect(mint?.with).toEqual({
    'client-id': '${{ vars.DSH_APPROVAL_APP_CLIENT_ID }}',
    'private-key': '${{ secrets.DSH_APPROVAL_APP_PRIVATE_KEY }}',
    owner: 'deepseek-harness',
    repositories: 'deepseek-harness-check',
    'permission-contents': 'read',
  })
  expect(yaml.match(/secrets\.\w+/g)).toEqual(['secrets.DSH_APPROVAL_APP_PRIVATE_KEY'])
  const checkouts = reviewers.steps.filter(s => s.uses?.startsWith('actions/checkout@'))
  expect(checkouts.map(s => s.with?.ref)).toEqual(['${{ env.CONTROL_REF }}', 'master'])
  expect(checkouts[1]?.with).toMatchObject({
    repository: 'deepseek-harness/deepseek-harness-check',
    token: '${{ steps.policy-token.outputs.token }}',
  })
  expect(reviewers.steps.find(s => s.uses?.startsWith('actions/upload-artifact@'))?.with)
    .toMatchObject({ name: 'workbench-reviewers', path: '${{ runner.temp }}/reviewers.json' })
  expect(generate.steps.find(s => s.id === 'reviewer-map')).toMatchObject({
    'continue-on-error': true,
    with: { name: 'workbench-reviewers', 'digest-mismatch': 'error' },
  })
})

test.skipIf(process.platform === 'win32')('lookup shares only named logins and keeps unassigned paths explicit', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-rules-'))
  t.onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const script = reviewers.steps.find(s => s['working-directory'] === 'policy')?.run
  if (!script) throw new Error('Reviewer lookup is missing')
  const src = join(dir, 'packages/merge-policy/src')
  mkdirSync(src, { recursive: true })
  writeFileSync(join(src, 'rule-set.ts'), 'export function loadRuleSet() { return { review: { mode: "report" } } }')
  writeFileSync(join(src, 'coverage.ts'), `
    export function needOf(config, path) {
      if (path === 'unknown') return undefined
      return { capable: [{ login: 'alice', area: 'internal' }], fallback: [{ login: 'other' }] }
    }
  `)
  const run = () => spawnSync('bash', ['-eu', '-c', script], {
    cwd: dir, env: { ...commandOptions('git', false).env, RUNNER_TEMP: dir },
  })
  writeFileSync(join(dir, 'paths'), 'path\nwith whitespace\0unknown\0')
  expect(run().status).toBe(0)
  expect(JSON.parse(readFileSync(join(dir, 'reviewers.json'), 'utf8'))).toEqual([
    ['path\nwith whitespace', ['alice']], ['unknown', []],
  ])
  writeFileSync(join(dir, 'paths'), Buffer.from([0xff, 0]))
  expect(run().status).toBe(1)
})

const pilot = 'a'.repeat(40)
const head = 'b'.repeat(40)
const mock = `
function gh() {
  case "$2" in
    "repos/example/project/pulls/10803") printf '%s\\n' "$PILOT" ;;
    "repos/example/project/compare/$PILOT...$EVENT_HEAD?per_page=1") printf '%s\\n' "$STATUS" ;;
    "repos/example/project/pulls/42") printf '%s\\n' "$PULL" ;;
    "repos/example/project/compare/$BASE...$HEAD?per_page=1") printf '%s\\n' "$BASE" ;;
    *) echo "Unexpected API call: $2" >&2; exit 1 ;;
  esac
}
`
function run(script: string, overrides: NodeJS.ProcessEnv) {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-event-'))
  try {
    const output = join(dir, 'output')
    const result = spawnSync('bash', ['-eu', '-c', mock + script], {
      encoding: 'utf8',
      env: {
        ...commandOptions('git', false).env, RUNNER_TEMP: dir, GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: 'example/project', GITHUB_STEP_SUMMARY: join(dir, 'summary'),
        GITHUB_REF: 'refs/pull/42/merge', GITHUB_EVENT_NAME: 'pull_request', PULL_NUMBER: '42',
        HEAD_REPOSITORY: 'example/project', PR_AUTHOR: 'contributor', GITHUB_ACTOR: 'contributor',
        EVENT_HEAD: head, EVENT_BASE: 'main', DEFAULT_BRANCH: 'main', PILOT: pilot,
        BASE: 'c'.repeat(40), HEAD: head,
        PULL: JSON.stringify({ state: 'open', number: 42, base: { ref: 'main', sha: 'c'.repeat(40) }, head: { sha: head } }),
        ...overrides,
      },
    })
    if (result.error) throw result.error
    return { status: result.status, error: result.stderr, output: result.status === 0 ? readFileSync(output, 'utf8') : '' }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test.skipIf(process.platform === 'win32')('the pilot merge must be an ancestor, except for manual default-branch dispatch', () => {
  const script = select.steps.find(s => s.id === 'select')?.run
  if (!script) throw new Error('Missing workflow selection script.')
  for (const status of ['ahead', 'identical']) expect(run(script, { STATUS: status }).output).toBe('eligible=true\n')
  for (const status of ['behind', 'diverged']) expect(run(script, { STATUS: status }).output).toBe('eligible=false\n')
  expect(run(script, { STATUS: 'bad-response' }).status).toBe(1)
  expect(run(script, { PILOT: 'null' }).status).toBe(1)
  const manual = { GITHUB_EVENT_NAME: 'workflow_dispatch', PILOT: 'null' }
  expect(run(script, manual).status).toBe(1)
  expect(run(script, { ...manual, GITHUB_REF: 'refs/heads/main' }).output).toBe('eligible=true\n')
})

test.skipIf(process.platform === 'win32')('restricted PR events defer to manual publication without requesting a write token', () => {
  const step = select.steps.find(s => s.id === 'select')
  if (!step?.run) throw new Error('Missing workflow selection script.')
  expect(step.env?.HEAD_REPOSITORY).toBe('${{ github.event.pull_request.head.repo.full_name }}')
  expect(step.env?.PR_AUTHOR).toBe('${{ github.event.pull_request.user.login }}')
  for (const event of [
    { HEAD_REPOSITORY: 'fork/project' },
    { PR_AUTHOR: 'dependabot[bot]' },
    { GITHUB_ACTOR: 'dependabot[bot]' },
  ]) {
    expect(run(step.run, { ...event, STATUS: 'ahead' }).output).toBe('eligible=false\n')
    expect(run(step.run, { ...event, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main' }).output)
      .toBe('eligible=true\n')
  }
  expect(run(step.run, { PR_AUTHOR: 'ci-helper[bot]', STATUS: 'ahead' }).output).toBe('eligible=true\n')
})

const hasJq = process.platform !== 'win32' && spawnSync('bash', ['-c', 'command -v jq'], {
  ...commandOptions('git', false), stdio: 'ignore',
}).status === 0

test.skipIf(!hasJq)('both jobs refuse stale PR events and manual runs resolve the current revision', () => {
  const script = readFileSync(fileURLToPath(new URL('../target.sh', import.meta.url)), 'utf8')
  expect(run(script, {}).output).toContain('head=' + head)
  expect(run(script, { EVENT_HEAD: 'd'.repeat(40) }).error).toContain('moved since this event')
  expect(run(script, { EVENT_BASE: 'previous' }).error).toContain('moved since this event')
  expect(run(script, { GITHUB_EVENT_NAME: 'workflow_dispatch', EVENT_HEAD: '', EVENT_BASE: '' }).output).toContain('head=' + head)
})
