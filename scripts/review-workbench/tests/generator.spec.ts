/** End-to-end Git and rendering checks with no network access. */
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'vitest'
import { Repository } from '../src/git.ts'
import { render } from '../src/html.ts'
import { buildReport } from '../src/report.ts'
import type { Pull, Report } from '../src/types.ts'
import { fixture } from './fixture.ts'

function request(base: string, head: string): Pull {
  return {
    number: 42,
    title: 'Demo',
    isDraft: false,
    state: 'LOCAL',
    baseRefName: 'main',
    headRefName: 'example',
    baseRefOid: base,
    headRefOid: head,
  }
}
test('a dirty checkout remains untouched and the offline CLI uses pinned commits', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const before = f.git('status', '--porcelain')
  const repo = new Repository(f.dir)
  assert.equal(repo.remote(), 'example/project')
  const report = buildReport(repo, {
    ...request(f.base, f.head),
    baseRefName: f.base,
    headRefName: f.head,
    title: 'Sample </script> change',
  })
  assert.deepEqual(report.declarations.map(x => x.name).sort(), ['Request.origin', 'Request.title'])
  assert.deepEqual(
    report.cases.added.map(x => x.title),
    ['new behavior'],
  )
  assert.deepEqual(
    report.cases.removed.map(x => x.title),
    ['old behavior'],
  )
  assert.equal(report.dependencies.length, 2)
  assert.equal(report.repeated.length, 1)
  assert.equal(report.replacements.length, 2)
  assert.equal(report.tools[0]!.changes[0]!.name, 'sample')
  assert(report.tools[0]!.changes[0]!.fields.some(x => x.path === 'input.path.minLength' && x.after === '1'))
  assert.equal(report.files.find(x => x.status === 'R')?.path, 'docs/renamed.md')
  assert.equal(f.git('status', '--porcelain'), before)
  execFileSync(process.execPath, [
    fileURLToPath(new URL('../src/cli.ts', import.meta.url)),
    '42',
    '--base',
    f.base,
    '--head',
    f.head,
    '--repo',
    f.dir,
    '-o',
    f.html,
  ])
  const html = readFileSync(f.html, 'utf8')
  assert(!html.includes('dirty working copy'))
  assert(!html.includes('src="https:'))
  assert(!html.includes('</script><script>window.unexpected'))
  const payload = JSON.parse(html.split('id="payload" type="application/json">')[1]!.split('</script>')[0]!) as { reports: unknown[] }
  assert.deepEqual(payload.reports[0], JSON.parse(JSON.stringify(report)))
})
test('a linked tree is allowed, a different clone is rejected', (t) => {
  const f = fixture(),
    other = fixture()
  t.onTestFinished(f.dispose)
  t.onTestFinished(other.dispose)
  const dir = join(f.dir, 'linked')
  f.git('worktree', 'add', '--quiet', '--detach', dir, f.base)
  const repo = new Repository(f.dir, dir)
  assert.equal(repo.resolve('HEAD'), f.base)
  assert.equal(buildReport(repo, request(f.base, f.head)).base, f.base)
  assert.throws(() => new Repository(f.dir, other.dir), /must belong/)
})
test('changed tools and malformed evidence have explicit statuses', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  f.add('docs/tool-catalog.md', '### Invalid format\n')
  f.add('docs/persistence-schema.json', '{}')
  f.git('add', 'docs')
  f.git('commit', '-q', '-m', 'Unrecognized formats')
  const repo = new Repository(f.dir)
  const report = buildReport(repo, request(f.head, repo.resolve('HEAD')))
  assert.equal(report.notices.filter(n => n.scope === 'Tool schemas').length, 1)
  assert.equal(report.notices.filter(n => n.scope === 'Persistence').length, 1)
})
test('only a matching root and digest attach a recorded compatibility decision', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const id = 'b'.repeat(64),
    key = id.slice(0, 16)
  f.add(
    'docs/persistence-schema.json',
    JSON.stringify({
      formatVersion: 2,
      roots: [{ key: 'event:test', kind: 'event', digest: id }],
      nodes: { [key]: { kind: 'primitive', type: 'number' } },
    }),
  )
  const fence = '\x60\x60\x60'
  const record = (digest: string) =>
    fence +
    'yaml persistence-change\nchanges:\n  - root: "event:test"\n    after: "' +
    digest +
    '"\n    decision: same-version\n' +
    fence +
    '\n'
  const repo = new Repository(f.dir)
  function run(digest: string): Report {
    f.add('docs/persistence-changes/test.md', record(digest))
    f.git('add', 'docs')
    f.git('commit', '-q', '-m', 'Record')
    return buildReport(repo, request(f.head, repo.resolve('HEAD')))
  }
  assert.equal(run('c'.repeat(64)).persistence.roots[0]!.decision, undefined)
  assert.equal(run(id).persistence.roots[0]!.decision?.value, 'same-version')
})
test('binary, unusual paths, absent newline, and duplicate schema content stay distinguishable', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const repo = new Repository(f.dir)
  f.add('docs/notes ü foo.md', 'plain text')
  f.add('image.dat', 'a\0b')
  f.add(
    'snapshots/web/copy/tool-schemas.expected.json',
    readFileSync(join(f.dir, 'snapshots/web/new/tool-schemas.expected.json'), 'utf8'),
  )
  f.git('add', 'docs', 'snapshots', 'image.dat')
  f.git('commit', '-q', '-m', 'More evidence')
  const report = buildReport(repo, request(f.head, repo.resolve('HEAD')))
  assert(report.files.some(x => x.path.includes(' ü ') && x.hunks[0]!.lines.some(l => l.startsWith('\\'))))
  assert(report.files.some(x => x.binary && x.path === 'image.dat'))
  assert.equal(report.tools[0]!.copies.length, 1)
  assert.equal(report.tools[0]!.changes[0]!.kind, 'same-content')
})

test('a manifest switching shared schemas compares its two logical tool sets', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const manifest = 'snapshots/web/consumer/snapshot.yml'
  f.add(manifest, 'header:\n  toolSchemasSource: new\n')
  f.add(
    'snapshots/session/another/tool-schemas.expected.json',
    JSON.stringify({
      initial: [
        { name: 'sample', parameters: { type: 'object', properties: { other: { type: 'number' } } } },
      ],
      changes: [],
    }),
  )
  f.git('add', 'snapshots')
  f.git('commit', '-q', '-m', 'Two scenarios')
  const repo = new Repository(f.dir),
    base = repo.resolve('HEAD')
  f.add(manifest, 'header:\n  toolSchemasSource: session/another\n')
  f.git('add', 'snapshots')
  f.git('commit', '-q', '-m', 'Switch the input source')
  const report = buildReport(repo, request(base, repo.resolve('HEAD')))
  const compared = report.tools[0]!
  assert.equal(compared.references?.head, 'snapshots/session/another/tool-schemas.expected.json')
  assert.deepEqual(compared.changes[0]!.fields.map(e => e.path).sort(), [
    'input.other',
    'input.path',
    'input.path.minLength',
  ])
  f.add(manifest, 'header:\n  toolSchemasSource: missing\n')
  f.git('add', 'snapshots')
  f.git('commit', '-q', '-m', 'Dangling source')
  assert.equal(buildReport(repo, request(base, repo.resolve('HEAD'))).notices[0]!.scope, 'Tool schemas')
})

test('manifest-only edits trace Typert outputs and JS entries back to the pinned TypeScript sources', async (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const root = 'packages/a/b'
  f.add(root + '/package.json', JSON.stringify({
    exports: {
      '.': { types: './lib/types/index.d.ts' },
      './runtime': './lib/request.js',
      './typert': { types: './lib/typert.host.d.ts' },
      './remote': { types: './lib/typert.remote-client.d.ts' },
    },
  }))
  f.git('add', root + '/package.json')
  f.git('commit', '-q', '-m', 'Declare generated entries')
  const head = f.git('rev-parse', 'HEAD')
  const pull = request(f.head, head)
  const report = buildReport(new Repository(f.dir), pull)
  assert.deepEqual(report.notices, [])
  assert.deepEqual(report.generatedEntries, ['host', 'remote-client'].map(name => ({
    output: root + '/lib/typert.' + name + '.d.ts',
    input: root + '/src/index.ts',
    side: 'head',
  })))
  const html = await render({ initial: 42, repository: 'example/demo', layers: [pull] }, [report], true)
  assert(html.includes('/blob/' + head + '/' + root + '/src/index.ts'))
})

test('an unrecognized generated entry leaves a visible analysis warning', async (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const file = 'packages/a/b/package.json'
  f.add(file, JSON.stringify({ exports: { './other': { types: './lib/typert.host.d.ts' } } }))
  f.git('add', file)
  f.git('commit', '-q', '-m', 'Unknown export')
  const pull = request(f.head, f.git('rev-parse', 'HEAD'))
  const report = buildReport(new Repository(f.dir), pull)
  assert.equal(report.notices[0]?.scope, 'Public API')
  assert.deepEqual(report.generatedEntries, [])
  const html = await render({ initial: 42, repository: 'example/demo', layers: [pull] }, [report], true)
  assert.match(html.split('<script')[0]!, /<strong>Incomplete analysis<\/strong>.*Public API/)
})
