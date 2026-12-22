/** Regression coverage using the real Git, compiler, and HTML paths. */
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { Repository, role } from '../src/git.ts'
import { compareRevisions } from '../src/report.ts'
import { formatDeclarations } from '../src/signature.ts'
import { objectId, selectGitHub } from '../src/github.ts'
import { render } from '../src/html.ts'
import { fixture } from './fixture.ts'

const pkg = 'packages/a/b'
const entry = pkg + '/src/index.ts'
const manifest = pkg + '/package.json'

function example(f: ReturnType<typeof fixture>) {
  const repo = new Repository(f.dir)
  function commit(files: Record<string, string>) {
    for (const [name, value] of Object.entries(files)) f.add(name, value)
    f.git('add', ...Object.keys(files))
    f.git('commit', '-qm', 'Change public entry')
    return repo.resolve('HEAD')
  }
  function compare(base: string, head: string) {
    return compareRevisions(repo, {
      number: 7, title: 'Demo', state: 'local', isDraft: false,
      headRefName: 'topic', baseRefName: 'main', baseRefOid: base, headRefOid: head,
    }, base)
  }
  return { commit, compare, repo }
}

test('API changes retain field modifiers, generic bounds and literal values without function bodies', async (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { commit, compare } = example(f)
  const before = [
    'export class Box { size: number = 1 }',
    'export const apply = <T>(s: T): T => s',
    'export const flag = true, cost = -1, token = null',
    'export const stable = (n: number): string => String(n)',
    'export type Tag = "x"',
  ].join('\n')
  const after = [
    'export class Box { static readonly size: number = 2 }',
    'export const apply = <T extends string>(s: T): T => s',
    'export const flag = false, cost = -2, token = true',
    'export const stable: (n: number) => string = n => n.toString()',
    "export type Tag='x'",
  ].join('\n')
  const { declarations } = await formatDeclarations(compare(commit({ [entry]: before }), commit({ [entry]: after })))
  expect(declarations.map(d => d.name).sort()).toEqual(['Box.size', 'apply', 'cost', 'flag', 'token'])
  expect(declarations.find(d => d.name === 'Box.size')?.after).toBe('static readonly size: number')
  expect(declarations.find(d => d.name === 'apply')?.after).toBe('apply: <T extends string>(s: T) => T')
})

test('entry alias changes and manifest-only switches point at the edited export, not its untouched definition', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { commit, compare } = example(f)
  const first = commit({ [entry]: "export { Request } from './request.ts'\n" })
  const next = commit({ [entry]: "// Public names\nexport { Request as Renamed } from './request.ts'\n" })
  const renamed = compare(first, next)
  expect(renamed.declarations).toMatchObject([
    { name: 'Request', after: undefined, source: { side: 'base', line: 1 } },
    { name: 'Renamed', before: undefined, source: { side: 'head', line: 2 } },
  ])
  const last = commit({ [manifest]: JSON.stringify({ exports: { '.': { types: './lib/types/request.d.ts' } } }) })
  const moved = compare(next, last)
  expect(moved.declarations.map(d => d.name).sort()).toEqual(['Renamed', 'Request', 'internal'])
  expect(moved.declarations.every(d => moved.files[d.source.file]?.path === manifest && d.source.line === 1)).toBe(true)
})

test('destructured exports are compared by public binding including renamed and typed members', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { commit, compare } = example(f)
  const a = commit({ [entry]: 'export const { a, b }: { a: string; b: number } = data\nexport const [x] = [1] as const' })
  const b = commit({ [entry]: 'export const { a, b: c }: { a: boolean; b: number } = data\nexport const [y] = [1] as const' })
  const rows = compare(a, b).declarations
  expect(rows.map(d => d.name).sort()).toEqual(['a', 'b', 'c', 'x', 'y'])
  expect(rows.find(d => d.name === 'a')).toMatchObject({ before: 'a: string', after: 'a: boolean' })
})

test('Git type changes combine delete and create hunks under one path in either direction', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { repo, commit } = example(f)
  const initial = commit({ 'docs/link': 'old\ntext\n' })
  f.add('target', 'file.md')
  const blob = f.git('hash-object', '-w', 'target')
  f.git('update-index', '--add', '--cacheinfo', '120000,' + blob + ',docs/link')
  f.git('commit', '-qm', 'Replace file with link')
  const head = repo.resolve('HEAD')
  for (const [base, tip, added, removed] of [[initial, head, 1, 2], [head, initial, 2, 1]] as const) {
    const rows = repo.patches(base, tip)
    expect(rows).toMatchObject([{ path: 'docs/link', status: 'T', additions: added, deletions: removed }])
    expect(rows[0]?.hunks).toHaveLength(2)
    expect(rows[0]?.metadata).toHaveLength(2)
  }
})

test('a legacy encoded line is reported without dropping adjacent patches', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { compare } = example(f)
  writeFileSync(join(f.dir, 'legacy.txt'), Buffer.from([65, 233, 66, 10]))
  f.add('ok.txt', 'hi\n')
  f.git('add', 'legacy.txt', 'ok.txt')
  f.git('commit', '-qm', 'Legacy text')
  const report = compare(f.head, f.git('rev-parse', 'HEAD'))
  expect(report.files[1]?.hunks[0]?.lines).toEqual(['+hi'])
  expect(report.notices[0]?.message).toContain('legacy.txt')
})

test('offline comparison works without an origin and fetch gives a separate recovery message', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  f.git('remote', 'remove', 'origin')
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, '7', '--repo', f.dir, '-o', f.html, ...args],
    { stdio: 'pipe', env: f.env })
  run('--base', f.base, '--head', f.head)
  expect(readFileSync(f.html, 'utf8')).toContain('"repository":""')
  expect(() => run('--github', project, '--fetch')).toThrow(/configure a matching GitHub origin/)
  expect(() => run('--with-stack', '--publish')).toThrow(/requires one GitHub PR/)
  expect(() => run('--with-stack', '--single')).toThrow(/Choose one/)
})

const project = 'example/project'

test('full object names and stack pagination fail independently of missing membership', () => {
  for (const length of [39, 40, 41, 63, 64, 65])
    expect(objectId.safeParse('a'.repeat(length)).success).toBe([40, 64].includes(length))
  expect(() => selectGitHub(project, 17, 'stack', () => ({
    pullRequests: { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'stuck' } },
  }))).toThrow(/pagination stalled/)
  expect(() => selectGitHub(project, 17, 'stack', () => ({
    pullRequests: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
  }))).toThrow(/No visible member/)
})

test('generated source, catalogs and snapshots have distinct roles', () => {
  for (const p of [
    'THIRD_PARTY_NOTICES.md', 'docs/cli-help.md', 'docs/cli-help.zh.md',
    'docs/cordis-api/context.md', 'docs/agent-lifecycle.md',
    'packages/core/session/src/known-event-types.ts', 'packages/session/session-format-catalog/src/generated.ts',
  ]) expect(role(p)).toBe('generated')
  expect(role('snapshots/web/case/snapshot.yml')).toBe('output')
  expect(role('packages/core/plugin/SKILL.md')).toBe('code')
  expect(role('docs/development.md')).toBe('docs')
})

test('changing only the location of a shared snapshot manifest compares its referenced tool set', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { commit, compare } = example(f)
  const path = 'snapshots/web/consumer/snapshot.yml'
  const text = 'header:\n  toolSchemasSource: new\n'
  const base = commit({ 'docs/candidate.yml': text })
  f.git('rm', '-q', 'docs/candidate.yml')
  const head = commit({ [path]: text })
  const report = compare(base, head)
  expect(report.files[0]?.status).toBe('R')
  expect(report.tools[0]?.changes[0]).toMatchObject({ kind: 'added', name: 'sample' })
  expect(compare(head, base).tools[0]?.changes[0]?.kind).toBe('removed')
})

test('an invalid package manifest names the file and the parser failure', async (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { commit, compare } = example(f)
  const head = commit({ [manifest]: '{' })
  const report = compare(f.head, head)
  expect(report.notices.find(n => n.scope === 'api')?.message).toMatch(/Invalid API manifest.*package.json/)
  const html = await render({ initial: 7, repository: project, layers: [report.pull] }, [report], true)
  const preview = html.split('<script')[0]!
  expect(preview).toMatch(/Analysis limits · Dependencies.*package.json/s)
  expect(preview).toContain('data-analysis-limit')
  expect(preview).not.toContain(':has(')
})

test('typed analysis has a finite file budget and unknown Git histories give actionable errors', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { repo } = example(f)
  const index = new Map(Array.from({ length: 4097 }, (_, i) => [String(i) + '.ts', f.head]))
  expect(repo.exceedsSourceBudget(index, new Set(index.keys()))).toBe(true)
  const unrelated = f.git('commit-tree', f.git('rev-parse', 'HEAD^{tree}'), '-m', 'Independent')
  expect(() => repo.mergeBase(f.base, unrelated)).toThrow(/shared history/)
})

test('script-free source links keep the deleted side when no line can be located', async (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { compare } = example(f)
  const report = compare(f.base, f.head)
  const file = report.files.findIndex(item => item.status === 'R')
  report.toolSources = [{ name: 'parameters', fields: [], source: { file, side: 'base', line: 0 } }]
  const html = await render({ initial: 7, repository: project, layers: [report.pull] }, [report], true)
  expect(html.split('<script')[0]).toContain('/blob/' + f.base + '/docs/old.md"')
})
