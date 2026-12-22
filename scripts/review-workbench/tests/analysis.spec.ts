/** Reducers are tested with synthetic patches, including negative cases. */
import { canonicalizeSchema, encodePersistenceSnapshot, schemaDigest } from '../../persistence-schema-model.ts'
import { parseSnapshot } from '../../persistence-snapshot.ts'
import { retrySnapshot, snapshot } from './snapshot.ts'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { recurring, repeatedPatches, substitutions } from '../src/edits.ts'
import { schemaFields } from '../src/tools.ts'
import { comparePersistence } from '../src/persistence.ts'
import { selectGitHub } from '../src/github.ts'
import type { Notice, Patch } from '../src/types.ts'

function patch(path: string, lines: string[]): Patch {
  return {
    path,
    oldPath: path,
    role: 'code',
    binary: false,
    metadata: [],
    status: 'M',
    additions: 1,
    deletions: 1,
    hunks: [{ lines, oldStart: 1, newStart: 1, context: '' }],
  }
}

test('substitutions retain the nearest shared member and whole identifiers', () => {
  assert.deepEqual(substitutions('ctx.fs', 'fs'), [['ctx.fs', 'fs']])
  assert.deepEqual(substitutions('ctx.fs', 'files.fs'), [['ctx.fs', 'files.fs']])
  assert.deepEqual(substitutions('const a = ctx.fs.read(x)', 'const a = files.fs.read(x)'), [
    ['ctx.fs', 'files.fs'],
  ])
  assert.deepEqual(substitutions('ctx.fs.write(q)', 'fs.write(q)'), [['ctx.fs', 'fs']])
  assert.deepEqual(substitutions('open(ctx, q)', 'open(files, q)'), [['ctx', 'files']])
  assert.deepEqual(substitutions('FileSystem', 'LocalFileSystem'), [['FileSystem', 'LocalFileSystem']])
  assert.deepEqual(substitutions('a(x)', 'a( x )'), [])
})
test('a repeated match on the same line counts once', () => {
  const files = [patch('a.ts', ['-ctx.fs.read(ctx.fs.read(x))', '+fs.read(fs.read(x))'])]
  assert.equal(recurring(files).length, 0)
  files.push(patch('b.ts', ['-ctx.fs.write(x)', '+fs.write(x)']))
  assert.deepEqual(recurring(files)[0]!.occurrences, [
    { file: 0, oldLine: 1, newLine: 1 },
    { file: 1, oldLine: 1, newLine: 1 },
  ])
})
test('grouping preserves change boundaries, exact bytes and roles', () => {
  const a = patch('a', [' c', '-before', '+after', ' context', '-b', '+a'])
  const b = patch('b', ['-before', '+after', ' elsewhere', '-b', '+a'])
  const c = patch('c', ['-before', '-b', '+after', '+a'])
  const d = patch('d', ['-before', '+after ', ' context', '-b', '+a'])
  const e: Patch = { ...a, role: 'tests' }
  const rename: Patch = { ...a, status: 'R', oldPath: 'old' }
  const withMode = { ...a, metadata: ['old mode 100644', 'new mode 100755'] }
  const missingNewline = patch('f', ['-before', '+after', ' context', '-b', '+a', '\\ No newline at end of file'])
  assert.deepEqual(repeatedPatches([a, b, c, d, e, rename, withMode, missingNewline]), [[0, 1]])
  const svg: Patch = { ...a, role: 'media', svg: { base: 'AA==', head: 'AQ==' } }
  assert.deepEqual(repeatedPatches([svg, { ...svg, svg: { base: 'AA==', head: 'Ag==' } }]), [])
})

test('nested tool schemas show presence and constraints separately', () => {
  const field = { type: 'string', minLength: 1 }
  const a = { type: 'object', properties: { path: field }, required: [] }
  const b = { type: 'object', properties: { path: { ...field, minLength: 2 } }, required: ['path'] }
  const rows = schemaFields(a, b)
  assert.deepEqual(
    rows.map(r => [r.path, r.before, r.after]),
    [
      ['input.path', 'optional · string', 'required · string'],
      ['input.path.minLength', '1', '2'],
    ],
  )
})
test('a method appears once even when a new oneOf branch shifts subsequent methods', () => {
  const method = (name: string) => ({
    type: 'object',
    properties: {
      method: { const: name },
      params: { type: 'object', properties: { value: { type: 'string' } } },
    },
    required: ['method', 'params'],
  })
  const rows = schemaFields({ oneOf: [method('existing')] }, { oneOf: [method('new'), method('existing')] })
  assert(rows.some(r => r.path === 'input[method=new].params.value' && r.after === 'optional · string'))
  assert(rows.every(r => !r.path.includes('existing')))
})
test('tool changes retain false, zero, null and fields with special names', () => {
  const rows = schemaFields(
    { minLength: 0, additionalProperties: false, default: null },
    { minLength: 1, additionalProperties: true, default: 'x' },
  )
  assert.deepEqual(
    rows.map(x => x.before),
    ['false', 'null', '0'],
  )
  const key: unknown = JSON.parse('{"properties":{"__proto__":{"type":"string"}}}')
  assert.equal(schemaFields({}, key)[0]!.path, 'input.__proto__')
})

test('the comparison follows content-addressed references and retains path changes', () => {
  const list = (types: number[]) => snapshot([
    { kind: 'object', properties: [{ name: 'events', type: 1, optional: false }], indices: [] },
    { kind: 'array', element: 2 },
    { kind: 'union', types },
    { kind: 'primitive', type: 'number' },
    { kind: 'object', properties: [{ name: 'kind', type: 5, optional: false }], indices: [] },
    { kind: 'literal', value: 'resume' },
    { kind: 'primitive', type: 'string' },
  ]).text
  const a = list([3, 6])
  const b = list([3, 4, 6])
  const result = comparePersistence(a, b, 0)
  assert.equal(result.total, 1)
  assert.equal(result.roots[0]!.fields[0]!.path, '$.events[][kind="resume"]')
  assert.equal(result.roots[0]!.fields[0]!.label, 'Added')
  assert.equal(comparePersistence(a, a, 0).roots.length, 0)
  assert.throws(() => comparePersistence(a, b.replace('"element":"', '"element":"absent'), 0), /unknown schema node/)
})

test('a shared tag cannot pair two arms and a reordered index is identified by key digest', () => {
  const variants = (type: 'string' | 'number') => snapshot([
    { kind: 'union', types: [1, 2] },
    { kind: 'object', properties: [{ name: 'kind', type: 3, optional: false }], indices: [] },
    { kind: 'object', properties: [{ name: 'kind', type: 3, optional: false }, { name: 'item', type: 4, optional: false }], indices: [] },
    { kind: 'literal', value: 'shared' },
    { kind: 'primitive', type },
  ]).text
  const rows = comparePersistence(variants('number'), variants('string'), 0).roots[0]!.fields
  assert.deepEqual(rows.map(r => r.label).sort(), ['Added', 'Removed'])
  const index = (key: number) => snapshot([
    { kind: 'object', properties: [], indices: [{ key, value: 3 }] },
    { kind: 'primitive', type: 'number' },
    { kind: 'primitive', type: 'string' },
    { kind: 'primitive', type: 'boolean' },
  ]).text
  assert.deepEqual(comparePersistence(index(1), index(2), 0).roots[0]!.fields.map(r => r.path), ['$[number]', '$[string]'])
})

test('retry modes retain both paths to a shared property and distinguish unchanged context', () => {
  const base = retrySnapshot(false)
  const head = retrySnapshot(true)
  const { roots, objects } = comparePersistence(base, head, 0)
  const paths = roots[0]!.fields
  assert.deepEqual(paths.map(f => f.path).sort(), [
    '$[mode="always"].failure.trace',
    '$[mode="normal"].failure.trace',
    '$[mode="normal"].id',
    '$[mode="normal"].trace',
  ])
  assert(paths.every(f => f.member?.optional && f.label === 'Optional added'))
  assert.equal(objects.length, 2)
  const failure = objects.findIndex(o => o.owner === 'retry.ts#Failure')
  assert.deepEqual(objects[failure]?.context, [{ name: 'id', type: 'string', optional: true }])
  assert.deepEqual(paths.filter(f => f.member?.object === failure).map(f => f.member?.selector).sort(),
    ['[mode="always"]', '[mode="normal"]'])
  assert.equal(objects.find(o => o.owner === 'retry.ts#Retry')?.variant, '[mode="normal"]')
  assert(comparePersistence(head, base, 0).roots[0]!.fields.every(f => f.member?.optional && f.label === 'Optional removed'))
})

test('matching names alone never combine distinct object pairs or hide ambiguous fields', () => {
  function revision(added: boolean) {
    const first = [{ name: 'a', type: 4, optional: false }]
    const second = [{ name: 'b', type: 4, optional: false }]
    const extra = added ? [{ name: 'tag', type: 4, optional: true }] : []
    return snapshot([
      { kind: 'tuple', elements: [1, 2, 3].map(type => ({ type, optional: false, rest: false })) },
      { kind: 'object', properties: [...first, ...extra], indices: [] },
      { kind: 'object', properties: [...second, ...extra], indices: [] },
      { kind: 'object', properties: [...first, ...second, ...extra], indices: [] },
      { kind: 'primitive', type: 'string' },
    ], { 1: ['x.ts#State'], 2: ['x.ts#State'], 3: ['x.ts#State', 'y.ts#State'] }).text
  }
  const result = comparePersistence(revision(false), revision(true), 0)
  assert.equal(result.objects.length, 2)
  assert.deepEqual(result.roots[0]!.fields.map(f => f.member?.object), [0, 1, undefined])
})

test('an unsupported schema layout never looks like an empty diff', () => {
  assert.throws(() => comparePersistence('{}', '{}', 0))
})

const pull = (number: number) => ({
  number,
  title: 'Demo',
  state: 'OPEN',
  isDraft: false,
  author: null,
  baseRefName: 'main',
  headRefName: 'branch',
  baseRefOid: 'a'.repeat(40),
  headRefOid: 'b'.repeat(40),
  commits: { totalCount: 1 },
  changedFiles: 1,
  additions: 1,
  deletions: 0,
})
function stacked(n: number, position: number, more: boolean) {
  return {
    pullRequest: {
      ...pull(2),
      stack: {
        number: 90,
        size: 2,
        entries: {
          nodes: [{ position, pullRequest: pull(n) }],
          pageInfo: { hasNextPage: more, endCursor: more ? 'next' : null },
        },
      },
    },
  }
}
test('the requested layer opens first and each comparison uses its own PR metadata', () => {
  const s = selectGitHub('example/project', 2, 'pr', (_, v) =>
    v.cursor ? stacked(2, 2, false) : stacked(1, 1, true),
  )
  assert.equal(s.initial, 2)
  assert.deepEqual(
    s.layers.map(p => p.number),
    [1, 2],
  )
  assert.equal(s.stack, 90)
})
test('stack lookup follows cursors and starts at the bottom PR', () => {
  const s = selectGitHub('example/project', 90, 'stack', (q, v) => {
    if (q.includes('pullRequests('))
      return {
        pullRequests: {
          nodes: [{ number: 2, stack: v.cursor ? { number: 90 } : null }],
          pageInfo: { hasNextPage: !v.cursor, endCursor: v.cursor ? null : 'search' },
        },
      }
    return v.cursor ? stacked(2, 2, false) : stacked(1, 1, true)
  })
  assert.equal(s.initial, 1)
})
test('a partial stack fails instead of implying complete coverage', () => {
  assert.throws(() => selectGitHub('example/project', 2, 'pr', () => stacked(2, 2, false)), /Incomplete/)
})

test('ordering is immaterial for required keys and uniquely discriminated alternatives', () => {
  const a = { properties: { kind: { const: 'a' } } }
  const b = { properties: { kind: { const: 'b' } } }
  for (const key of ['oneOf', 'anyOf']) {
    assert.deepEqual(schemaFields({ [key]: [a, b] }, { [key]: [b, a] }), [])
  }
  assert.deepEqual(schemaFields({ required: ['a', 'b'] }, { required: ['b', 'a'] }), [])
  for (const value of [true, null, 1]) {
    const [row] = schemaFields({ const: value }, { const: String(value) })
    assert.equal(row?.before, String(value))
    assert.equal(row?.after, JSON.stringify(String(value)))
  }
})

test('optional chaining preserves complete members when shortening a substitution', () => {
  assert.deepEqual(substitutions('const x = a?.b', 'const x = x?.a?.b'), [['a', 'x?.a']])
  assert.deepEqual(substitutions('foo?.bar?.baz()', 'other?.bar?.baz()'), [['foo?.bar', 'other?.bar']])
  const notices: Notice[] = []
  const changes = patch('a.ts', ['-' + 'a'.repeat(4097), '+b', ' separator', '-' + '+'.repeat(300), '+' + '-'.repeat(300)])
  recurring([changes], notices)
  assert.match(notices[0]!.message, /Skipped 2/)
})

test('review reads legacy source coordinates without allowing them in current or historical validation', () => {
  const schema = canonicalizeSchema([{ kind: 'primitive', type: 'number' }], 0)
  const text = encodePersistenceSnapshot({
    formatVersion: 2, roots: [], types: [{ schema, digest: schemaDigest(schema), names: ['Sample'], sources: ['a.ts:1'] }],
  })
  assert.throws(() => parseSnapshot(text, 'current'), /line numbers/)
  assert.throws(() => parseSnapshot(text, 'historical'), /line numbers/)
  assert.equal(parseSnapshot(text, 'review').inventory.types.length, 1)
  assert.throws(() => parseSnapshot(text.replace('"number"', '"string"'), 'review'), /digest/)
})
