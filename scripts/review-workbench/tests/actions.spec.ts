/** Exercise the handoff between independent Actions jobs without sending data to GitHub. */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect } from 'vitest'
import { parse } from 'yaml'
import { z } from 'zod'
import { checkReport, readTarget } from '../src/actions.ts'
import { Repository } from '../src/git.ts'
import { render } from '../src/html.ts'
import { compareRevisions } from '../src/report.ts'
import { fixture } from './fixture.ts'

const project = 'example/project'
const ci = fileURLToPath(new URL('../src/ci.ts', import.meta.url))

function example(f: ReturnType<typeof fixture>) {
  const repo = new Repository(f.dir)
  const files = repo.patches(f.base, f.head)
  const data = {
    number: 7, title: 'Review me', state: 'open', draft: true, author: 'user',
    head: { ref: 'example', sha: f.head },
    base: { ref: 'main', sha: 'a'.repeat(40) },
    mergeBase: f.base,
    commits: 1,
    changed_files: files.length,
    additions: files.reduce((n, file) => n + file.additions, 0),
    deletions: files.reduce((n, file) => n + file.deletions, 0),
  }
  const json = JSON.stringify(data)
  const live = readTarget(project, json)
  const report = compareRevisions(repo, live.pull, live.base)
  return { live, data, json, report }
}

test('the read-only job uses the PR head with the supplied merge base, including drafts', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { live, json, data } = example(f)
  const env = { ...f.env, RUNNER_TEMP: f.dir, GITHUB_REPOSITORY: project, GITHUB_STEP_SUMMARY: f.html }
  const generate = () => execFileSync(process.execPath, [ci, 'generate'], { cwd: f.dir, env, stdio: 'pipe' })
  const input = join(f.dir, 'target.json')
  writeFileSync(input, JSON.stringify({ ...data, head: data.base }))
  expect(generate).toThrow(/checkout differs/)
  writeFileSync(input, json)
  generate()
  const html = readFileSync(join(f.dir, 'review-workbench.html'), 'utf8')
  expect(checkReport(live, html)).toBe(0)
  expect(html).toContain('Review me')
  expect(html).not.toContain('dirty working copy')
})

test('the publisher rejects stale, retargeted, foreign, truncated or unverified reports', async (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { live, report, data } = example(f)
  const html = await render(live.selection, [report], true)
  for (const update of [
    { number: 8 }, { base: { ...data.base, ref: 'release' } },
    { head: data.base }, { mergeBase: f.head }, { changed_files: 0 }, { additions: 0 }, { deletions: 0 },
  ]) {
    const fresh = readTarget(project, JSON.stringify({ ...data, ...update }))
    expect(() => checkReport(fresh, html)).toThrow(/live PR|totals disagree/)
  }
  const advanced = { ...data, base: { ...data.base, sha: 'f'.repeat(40) } }
  expect(checkReport(readTarget(project, JSON.stringify(advanced)), html)).toBe(0)
  const localOnly = await render(live.selection, [report], false)
  expect(() => checkReport(live, localOnly)).toThrow(/preview/)
  expect(() => checkReport(live, html.replace('"formatVersion":1', '"formatVersion":2'))).toThrow(/version/)
  expect(() => readTarget(project, JSON.stringify({ ...data, state: 'closed' }))).toThrow()
  expect(() => checkReport(readTarget('other/project', JSON.stringify(data)), html)).toThrow(/live PR/)
  expect(() => checkReport(live, html.slice(0, 300))).toThrow(/payload/)
  expect(() => checkReport(live, html + html)).toThrow(/payload/)
  const stack = await render({ ...live.selection, stack: 12 }, [report], true)
  expect(() => checkReport(live, stack)).toThrow()
  const mismatch = { ...report, notices: [{ scope: 'git' as const, message: 'Mismatch' }] }
  const invalid = await render(live.selection, [mismatch], true)
  expect(() => checkReport(live, invalid)).toThrow(/totals disagree/)
})

test('every analyzer notice survives the handoff and requires a visible warning', async (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { live, report } = example(f)
  const scopes = ['dependencies', 'tools', 'persistence', 'api', 'titles', 'encoding', 'replace'] as const
  report.notices = scopes.map(scope => ({ scope, message: 'Incomplete input' }))
  const html = await render(live.selection, [report], true)
  expect(checkReport(live, html)).toBe(scopes.length)
  expect(() => checkReport(live, html.replace('data-analysis-limit', ''))).toThrow(/warning/)
})

test('only a manual dispatch can start the two hosted jobs and only the isolated writer can publish', () => {
  const source = readFileSync(new URL('../../../.github/workflows/review-workbench.yml', import.meta.url), 'utf8')
  const job = z.object({
    'runs-on': z.string(),
    'cache-mode': z.string(),
    permissions: z.record(z.string(), z.string()),
    needs: z.string().optional(),
    steps: z.array(z.object({
      uses: z.string().optional(),
      run: z.string().optional(),
      with: z.record(z.string(), z.unknown()).optional(),
      env: z.record(z.string(), z.string()).optional(),
    })),
  })
  const workflow = z.object({
    on: z.record(z.string(), z.unknown()),
    permissions: z.object({}).strict(),
    jobs: z.strictObject({ generate: job, publish: job }),
  }).parse(parse(source))
  expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
  const { generate, publish } = workflow.jobs
  for (const task of [generate, publish]) {
    expect(task['runs-on']).toBe('ubuntu-24.04')
    expect(task['cache-mode']).toBe('none')
    expect(task.steps.some(step => step.run?.includes('--prod --frozen-lockfile --ignore-scripts'))).toBe(true)
    for (const step of task.steps.filter(step => step.uses?.startsWith('actions/checkout@')))
      expect(step.with?.['persist-credentials']).toBe(false)
  }
  expect(generate.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' })
  expect(generate.steps.find(step => step.with?.path === 'candidate')?.with?.ref).toBe('${{ steps.target.outputs.head }}')
  expect(generate.steps.find(step => step.run?.endsWith('ci.ts generate'))?.env).toBeUndefined()
  expect(publish.needs).toBe('generate')
  expect(publish.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' })
  const refs = publish.steps.filter(step => step.uses?.startsWith('actions/checkout@')).map(step => step.with?.ref)
  expect(refs).toEqual(['${{ github.sha }}'])
  expect(publish.steps.find(step => step.uses?.startsWith('actions/download-artifact@'))?.with?.['digest-mismatch']).toBe('error')
  expect(source).not.toContain('secrets.')
})
