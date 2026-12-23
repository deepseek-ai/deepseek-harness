/** Exercise the handoff between independent Actions jobs without sending data to GitHub. */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect } from 'vitest'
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
  const summary = readFileSync(f.html, 'utf8')
  expect(summary).toContain(`| ${data.changed_files} | ${Buffer.byteLength(html)} |`)
  expect(summary).toMatch(/\| \d+ ms \| 0 \|/)
  expect(html).toContain('Review me')
  expect(html).not.toContain('dirty working copy')
})

test('the generator joins the reviewer artifact to both paths before rendering the static preview', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { live, json, report } = example(f)
  const env = { ...f.env, RUNNER_TEMP: f.dir, GITHUB_REPOSITORY: project, GITHUB_STEP_SUMMARY: f.html }
  const paths = new Set(report.files.flatMap(file => [file.path, file.oldPath]))
  const rows = [...paths].map(path => [path, path === 'docs/old.md' ? ['alice', 'User'] : []])
  writeFileSync(join(f.dir, 'target.json'), json)
  writeFileSync(join(f.dir, 'reviewers.json'), JSON.stringify(rows))
  execFileSync(process.execPath, [ci, 'generate', '--reviewers'], { cwd: f.dir, env, stdio: 'pipe' })
  const html = readFileSync(join(f.dir, 'review-workbench.html'), 'utf8')
  expect(checkReport(live, html)).toBe(0)
  expect(html).toContain('>@alice <small>1</small>')
  expect(html).not.toContain('>@User')
  expect(html).toContain('>Unassigned <small>7</small>')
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
