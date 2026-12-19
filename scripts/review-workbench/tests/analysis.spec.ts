/** Reducers are tested with synthetic patches, including negative cases. */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { recurring, repeatedPatches, substitutions } from '../src/edits.ts'
import { schemaFields } from '../src/tools.ts'
import { comparePersistence } from '../src/persistence.ts'
import { selectGitHub } from '../src/github.ts'
import type { Patch, Pull } from '../src/types.ts'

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
  assert.deepEqual(repeatedPatches([a, b, c, d, e]), [[0, 1]])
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

function schema(digest: string, types: string[], extra: string[] = []) {
  return JSON.stringify({
    formatVersion: 2,
    roots: [{ key: 'event:demo', digest, kind: 'event' }],
    nodes: {
      [digest.slice(0, 16)]: {
        kind: 'object',
        properties: [{ name: 'events', type: 'seq', optional: false }],
        indices: [],
      },
      seq: { kind: 'array', element: 'variants' },
      variants: { kind: 'union', types },
      atom: { kind: 'primitive', type: 'number' },
      label: { kind: 'literal', value: 'resume' },
      branch: { kind: 'object', properties: [{ name: 'kind', type: 'label', optional: false }], indices: [] },
      options: { kind: 'union', types: extra },
    },
  })
}
test('the comparison follows content-addressed references and retains path changes', () => {
  const a = schema('aaaaaaaaaaaaaaaa01', ['atom'])
  const b = schema('bbbbbbbbbbbbbbbb02', ['atom', 'branch'])
    .replaceAll('seq', 'newseq')
    .replaceAll('variants', 'newvariants')
  const result = comparePersistence(a, b, 0)
  assert.equal(result.total, 1)
  assert.equal(result.roots[0]!.fields[0]!.path, '$.events[][kind="resume"]')
  assert.equal(result.roots[0]!.fields[0]!.label, 'Added')
  assert.equal(comparePersistence(a, a, 0).roots.length, 0)
  assert.throws(() => comparePersistence(a, b.replace('"newseq":', '"absent":'), 0), /Unknown type node/)
})
test('an unsupported schema layout never looks like an empty diff', () => {
  assert.throws(() => comparePersistence('{}', '{}', 0))
})

const pull = (number: number): Pull => ({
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
