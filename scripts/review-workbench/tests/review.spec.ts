/** Regression coverage using the real Git, compiler, and HTML paths. */
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { Repository, role, sourcePaths, versionOnlyManifests } from '../src/git.ts'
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

test('release bumps stay together across locale, test support and other packages', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { commit, compare } = example(f)
  const manifests = ['packages/client/locale', 'packages/test-support/client-runtime', 'packages/core/session', 'benchmarks']
  const versions = (version: string) => Object.fromEntries(
    manifests.map(folder => [folder + '/package.json', JSON.stringify({ version }) + '\n']),
  )
  const old = commit(versions('1.0.0'))
  const report = compare(old, commit(versions('1.0.1')))
  expect(report.files.map(f => f.role)).toEqual(['config', 'config', 'config', 'config'])
  expect(report.repeated).toEqual([[0, 1, 2, 3]])
})

test('version-only manifest bumps do not expand their package sources', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { commit, compare, repo } = example(f)
  const version = (value: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ name: 'example', version: value, exports: { '.': { types: './lib/types/index.d.ts' } }, ...extra })
  const base = commit({ [manifest]: version('1.0.0') })
  const head = commit({ [manifest]: version('1.0.1') })
  const report = compare(base, head)
  expect(report.files.map(item => item.path)).toEqual([manifest])
  expect(report.notices).toEqual([])
  const files = repo.patches(base, head)
  const oldIndex = repo.tree(base)
  const newIndex = repo.tree(head)
  const manifests = new Set([manifest])
  const skipped = versionOnlyManifests(
    files,
    repo.read(oldIndex, manifests),
    repo.read(newIndex, manifests),
  )
  expect(skipped).toEqual(new Set([manifest]))
  expect(sourcePaths(files, newIndex, 'head').has(pkg + '/src/request.ts')).toBe(true)
  const paths = sourcePaths(files, newIndex, 'head', skipped)
  expect(paths.has(manifest)).toBe(false)
  expect(paths.has(pkg + '/src/request.ts')).toBe(false)
})

test('manifest bumps with non-version fields still expand their package sources', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { commit, repo } = example(f)
  const version = (value: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ name: 'example', version: value, exports: { '.': { types: './lib/types/index.d.ts' } }, ...extra })
  const base = commit({ [manifest]: version('1.0.0') })
  const head = commit({ [manifest]: version('1.0.1', { dependencies: { right: '1.0.0' } }) })
  const files = repo.patches(base, head)
  const oldIndex = repo.tree(base)
  const newIndex = repo.tree(head)
  const manifests = new Set([manifest])
  const skipped = versionOnlyManifests(
    files,
    repo.read(oldIndex, manifests),
    repo.read(newIndex, manifests),
  )
  expect(skipped.size).toBe(0)
  expect(sourcePaths(files, newIndex, 'head', skipped).has(pkg + '/src/request.ts')).toBe(true)
})

test('version-only manifest bumps keep packages expanded when another change moves their source', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { commit, compare } = example(f)
  const version = (value: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ name: 'example', version: value, exports: { '.': { types: './lib/types/index.d.ts' } }, ...extra })
  const moved = 'packages/other/src/alpha.ts'
  const source = readFileSync(join(f.dir, pkg + '/src/alpha.ts'), 'utf8')
  const base = commit({ [manifest]: version('1.0.0', { dependencies: { left: '1.0.0' } }) })
  f.git('rm', '-q', pkg + '/src/alpha.ts')
  const head = commit({ [manifest]: version('1.0.1', { dependencies: { left: '1.0.0' } }), [moved]: source })
  const report = compare(base, head)
  expect(report.files.map(item => [item.path, item.status])).toEqual([
    [manifest, 'M'],
    [moved, 'R'],
  ])
  expect(report.dependencies).toEqual([])
  expect(report.declarations).toEqual([])
  f.git('rm', '-q', moved)
  const next = commit({
    [manifest]: version('1.0.2', { dependencies: { left: '1.0.0' } }),
    [pkg + '/src/alpha.ts']: source,
  })
  const restored = compare(head, next)
  expect(restored.dependencies).toEqual([])
  expect(restored.declarations).toEqual([])
})

test('a dictionary-only change still reaches the public API through an unchanged entry', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { commit, compare } = example(f)
  const dictionary = pkg + '/src/client/locales.ts'
  const base = commit({
    [entry]: "export * from './client/locales.ts'\n",
    [dictionary]: "export type Key = 'accept'\n",
  })
  const report = compare(base, commit({ [dictionary]: "export type Key = 'accept' | 'reject'\n" }))
  expect(report.files[0]?.role).toBe('locale')
  expect(report.declarations).toMatchObject([{ name: 'Key', source: { file: 0, side: 'head', line: 1 } }])
})

test('SVG previews use the full committed image on each side, including lines outside the hunk', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { commit, compare } = example(f)
  const svg = (color: string) => [
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80">',
    '<title>图标</title>', '<g>', '<g>', '<g>',
    `<circle cx="40" cy="40" r="12" fill="${color}"/>`,
    '</g>', '</g>', '</g>', '</svg>',
  ].join('\n')
  const blue = svg('blue')
  const red = svg('red')
  const base = commit({ 'icon.svg': blue })
  const head = commit({ 'icon.svg': red })
  f.add('icon.svg', svg('green'))
  const patch = compare(base, head).files[0]!
  expect(patch.hunks[0]?.oldStart).toBeGreaterThan(1)
  expect(patch.svg).toEqual({ base: blue, head: red })
  expect(compare(f.head, base).files[0]?.svg).toEqual({ head: blue })
  expect(compare(head, f.head).files[0]?.svg).toEqual({ base: red })
  f.git('mv', 'icon.svg', 'moved.SVG')
  f.git('commit', '-qm', 'Rename image')
  expect(compare(head, f.git('rev-parse', 'HEAD')).files[0]?.svg).toEqual({ head: red })
})

test('drivers retain test titles while their recorded output remains separate', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const { commit, compare } = example(f)
  const next = commit({
    'apps/cli/tests/expected/example.expected.e2e.ts': "it('replays history', () => {})\n",
    'apps/cli/tests/expected/example.expected.txt': 'history\n',
  })
  const report = compare(f.head, next)
  expect(report.files.map(f => f.role)).toEqual(['tests', 'output'])
  expect(report.cases.added).toMatchObject([{ title: 'replays history', source: { file: 0 } }])
})

test.each([
  ['packages/client/locale/src/locale-settings.ts', 'code'],
  ['packages/client/locale/src/locales/en.ts', 'locale'],
  ['packages/client/locale/src/locales/index.ts', 'code'],
  ['packages/client/locale/locale/zh.json', 'locale'],
  ['packages/boot/plugin-manager/locale/tools/en.json', 'locale'],
  ['apps/desktop/installer/locales/pt_BR.json', 'locale'],
  ['packages/browser-use/extension/_locales/en/messages.json', 'locale'],
  ['packages/client/ui-chat/src/client/locale.ts', 'locale'],
  ['packages/client/ui-theme/src/styles/regular.woff2', 'media'],
  ['apps/desktop/resources/sound.wav', 'media'],
  ['apps/web/tests/fixtures/plugins/example/package.json', 'tests'],
  ['apps/web/tests/fixtures/plugins/example/locale/en.json', 'tests'],
  ['apps/web/tests/expected/preview.png', 'output'],
  ['apps/web/tests/README.md', 'docs'],
  ['apps/desktop/tests/windows-update-cua-helper.md', 'docs'],
  ['apps/web/tests/fixtures/plugins/example/README.md', 'tests'],
  ['packages/client/locale/src/index.ts', 'code'],
  ['packages/client/locale/tsconfig.client.json', 'config'],
  ['packages/client/locale/locale/en.json', 'locale'],
  ['packages/client/ui-chat/src/client/assets/empty.svg', 'media'],
  ['apps/web/tests/expected/view.expected.md', 'output'],
  ['packages/experimental/ci-observer/Cargo.lock', 'generated'],
  ['packages/experimental/ci-observer/src/observer/pulls/tests.rs', 'tests'],
  ['apps/desktop/packaging/electron-focus-patch/stubs.s', 'code'],
  ['packages/shared-texture/frame-forwarding/native/relay-transport.inc', 'code'],
  ['packages/experimental/webworker-runtime/tests/fixtures/vfs-example/home/storages/schedule.json', 'generated'],
  ['packages/test-support/client-runtime/tsconfig.json', 'config'],
  ['packages/test-support/client-runtime/src/bootstrap.ts', 'tests'],
  ['packages/util/deque/benchmarks/drain.ts', 'tests'],
  ['apps/desktop/scripts/dev.ts', 'config'],
  ['packages/experimental/inspector/skills/trace/scripts/captures.mjs', 'code'],
  ['packages/computer-use/cua-animations/native/build.mjs', 'config'],
  ['packages/computer-use/cua-animations/native/window-border/Border.metal', 'code'],
  ['packages/computer-use/cua-animations/native/window-border/Border.hlsl', 'code'],
  ['native/os/src/mac/layout_tests.rs', 'tests'],
  ['packages/computer-use/cua-windows/native/desktop-tests/Program.cs', 'tests'],
  ['packages/computer-use/cua-windows/native/desktop-tests/packages.lock.json', 'generated'],
  ['packages/bundle/sdk-preset/presets/standard.patch.yml', 'generated'],
  ['packages/bundle/web-app/presets/standard.patch.yml', 'config'],
  ['api-report/core/session.md', 'generated'],
  ['.agents/notes/archived/manifest.json', 'generated'],
  ['vitest.expected.config.ts', 'config'],
  ['vitest.e2e.config.ts', 'config'],
  ['scripts/translation-prompt.expected.spec.ts', 'tests'],
  ['scripts/snapshots/python-sdk-single-exe/minimal/result.json', 'output'],
  ['snapshots/session/headless.snapshot.ts', 'tests'],
  ['snapshots/session/example/cordis.snapshot.yml', 'tests'],
  ['snapshots/session/example/session.1.v4.jsonl', 'output'],
  ['snapshots/session/example/workspace/icon.svg', 'tests'],
  ['snapshots/session/example/workspace.expected/package.json', 'output'],
])('classifies %s as %s', (path, expected) => {
  expect(role(path)).toBe(expected)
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
