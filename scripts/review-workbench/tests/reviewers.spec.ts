/** Per-reviewer navigation keeps the original patch order in each PR. */
import { writeFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { readReviewers, reviewerScopes } from '../src/reviewers.ts'
import type { Patch, Pull } from '../src/types.ts'
import { fixture } from './fixture.ts'

const pull: Pull = {
  number: 1, title: 'Example', author: 'Author', state: 'open', isDraft: false,
  baseRefName: 'main', headRefName: 'branch', headRefOid: 'a'.repeat(40), baseRefOid: 'b'.repeat(40),
}
function patch(path: string, oldPath = path): Patch {
  return {
    path, oldPath, status: path === oldPath ? 'M' : 'R', additions: 0, deletions: 0,
    role: 'code', hunks: [], metadata: [], binary: false,
  }
}

test('a moved patch appears once for each reviewer named on either side', () => {
  const files = [patch('other'), patch('next', 'old'), patch('unknown'), patch('shared')]
  const names = new Map([
    ['old', ['alice', 'Bob', 'AUTHOR']],
    ['next', ['bob', 'carol']],
    ['shared', ['Alice', 'Bob']],
  ])
  expect(reviewerScopes({ pull, files }, path => names.get(path) ?? [])).toEqual([
    { login: 'alice', files: [1, 3] },
    { login: 'bob', files: [1, 3] },
    { login: 'carol', files: [1] },
  ])
})

test('the map distinguishes unassigned paths from missing, duplicate and malformed records', (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  function parse(rows: unknown[]) {
    writeFileSync(f.html, JSON.stringify(rows))
    return readReviewers(f.html)
  }
  const owners = parse([['a', []], ['__proto__', ['alice']]])
  expect(owners('a')).toEqual([])
  expect(owners('__proto__')).toEqual(['alice'])
  expect(() => owners('missing')).toThrow(/cover every changed path/)
  expect(() => parse([['a', []], ['a', ['alice']]])).toThrow(/Duplicate path/)
  expect(() => parse([['a', ['*']]])).toThrow()
})

test('a path with only its author has no other reviewer and local reports can omit the author', () => {
  const files = [patch('owned')]
  const owners = () => ['author']
  expect(reviewerScopes({ pull, files }, owners)).toEqual([])
  expect(reviewerScopes({ pull: { ...pull, author: null }, files }, owners)).toEqual([
    { login: 'author', files: [0] },
  ])
})
