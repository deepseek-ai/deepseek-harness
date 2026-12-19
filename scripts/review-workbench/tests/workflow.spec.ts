/** Exercise the deployed workflow's event selection and GitHub response handling. */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
  needs: z.string().optional(),
  if: z.string().optional(),
  concurrency: z.record(z.string(), z.unknown()).optional(),
  steps: z.array(z.object({
    id: z.string().optional(),
    uses: z.string().optional(),
    run: z.string().optional(),
    with: z.record(z.string(), z.unknown()).optional(),
    env: z.record(z.string(), z.string()).optional(),
  })),
})
const workflow = z.object({
  on: z.record(z.string(), z.unknown()),
  env: z.record(z.string(), z.string()),
  permissions: z.object({}).strict(),
  jobs: z.strictObject({ select: job, generate: job, publish: job }),
}).parse(parse(yaml))

const { select, generate, publish } = workflow.jobs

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
  expect(generate.needs).toBe('select')
  expect(generate.if).toBe("needs.select.outputs.eligible == 'true'")
})

test('the candidate only runs read-only, while manual and automatic writers share one queue per PR', () => {
  for (const task of [select, generate, publish]) {
    expect(task['runs-on']).toBe('ubuntu-24.04')
    expect(task['cache-mode']).toBe('none')
    for (const step of task.steps.filter(s => s.uses?.startsWith('actions/checkout@')))
      expect(step.with?.['persist-credentials']).toBe(false)
  }
  for (const task of [generate, publish])
    expect(task.steps.some(step => step.run?.includes('--prod --frozen-lockfile --ignore-scripts'))).toBe(true)
  for (const task of [select, generate])
    expect(task.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' })

  expect(workflow.env.CONTROL_REF).toBe("${{ github.event_name == 'workflow_dispatch' && github.sha || " +
    "format('refs/heads/{0}', github.event.repository.default_branch) }}")
  expect(generate.steps.find(s => s.with?.path === 'control')?.with?.ref).toBe('${{ env.CONTROL_REF }}')
  expect(generate.steps.find(s => s.with?.path === 'candidate')?.with?.ref).toBe('${{ steps.target.outputs.head }}')
  expect(generate.steps.find(s => s.run?.endsWith('ci.ts generate'))?.env).toBeUndefined()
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
  expect(yaml).not.toContain('secrets.')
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
