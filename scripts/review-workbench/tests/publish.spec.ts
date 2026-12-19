/** Publication uses synthetic API responses. Tests never need a GitHub token. */
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { execFileSync } from 'node:child_process'
import { publish } from '../src/publish.ts'
import type { Selection } from '../src/types.ts'

const selection: Selection = {
  repository: 'example/project',
  initial: 7,
  layers: [
    {
      number: 7,
      title: 'Test',
      baseRefName: 'main',
      headRefName: 'topic',
      isDraft: false,
      changedFiles: 2, additions: 3, deletions: 1,
      state: 'open',
      baseRefOid: 'a'.repeat(40),
      headRefOid: 'b'.repeat(40),
    },
  ],
}
const mergeBase = 'e'.repeat(40)
const body = '<html><body>Hello</body></html>\n'
const pull = {
  number: 7,
  state: 'open',
  changed_files: 2, additions: 3, deletions: 1,
  base: { ref: 'main', sha: selection.layers[0]!.baseRefOid },
  head: { sha: selection.layers[0]!.headRefOid },
}
const artifact = {
  number: 2,
  name: 'review-workbench',
  type: 'embedded_html',
  body,
  commit_oid: pull.head.sha,
}
const base = 'repos/example/project/pulls/7'
test('publication is by name, pins the compared head, and reads the result by number', () => {
  const calls: string[] = []
  const url = publish(selection, body, mergeBase, (method, path, input) => {
    calls.push(method + ' ' + path)
    if (method === 'PUT') {
      assert.deepEqual(input, { type: 'embedded_html', body, commit_oid: pull.head.sha })
      return artifact
    }
    return path === base ? pull : { artifact }
  })
  assert.deepEqual(calls, [
    `GET ${base}`,
    `PUT ${base}/artifacts/review-workbench`,
    `GET ${base}/artifacts/2`,
    `GET ${base}`,
  ])
  assert.equal(url, 'https://github.com/example/project/pull/7/artifacts/2')
})
test('publication checks head, base branch, merge base and counts across unrelated base advances', () => {
  const advanced = { ...pull, base: { ...pull.base, sha: 'd'.repeat(40) } }
  for (const invalid of [
    { ...pull, head: { sha: 'd'.repeat(40) } }, { ...pull, changed_files: 3 },
    { ...pull, deletions: 6 }, { ...pull, additions: 8 }, advanced,
  ]) {
    assert.throws(() => publish(selection, body, mergeBase, (method, path) => {
      assert.equal(method, 'GET')
      if (path === base) return invalid
      return { merge_base_commit: { sha: 'd'.repeat(40) } }
    }), /changed/)
  }
  let compared = 0
  const url = publish(selection, body, mergeBase, (method, path) => {
    if (path === base) return advanced
    if (path.includes('/compare/')) {
      compared++
      return { merge_base_commit: { sha: mergeBase } }
    }
    return method === 'PUT' ? artifact : { artifact }
  })
  assert.equal(compared, 2)
  assert.match(url, /artifacts\/2$/)
})

test('publication reports an existing remote write when body or revision verification fails', () => {
  for (const a of [
    { ...artifact, body: 'truncated' },
    { ...artifact, commit_oid: 'f'.repeat(40) },
    { ...artifact, type: 'generic' },
  ]) {
    assert.throws(
      () =>
        publish(selection, body, mergeBase, (method, path) => {
          if (method === 'PUT') return artifact
          return path === base ? pull : { artifact: a }
        }),
      /written at .*artifacts\/2, but verification failed/,
    )
  }
  let seen = false
  assert.throws(
    () =>
      publish(selection, body, mergeBase, (method, path) => {
        if (method === 'PUT') {
          seen = true
          return artifact
        }
        if (path !== base) return { artifact }
        return seen ? { ...pull, head: { sha: 'c'.repeat(40) } } : pull
      }),
    /verification failed.*changed/,
  )
})
test('an unconfirmed write does not trigger a second PUT', () => {
  let writes = 0
  assert.throws(
    () =>
      publish(selection, body, mergeBase, (method) => {
        if (method === 'GET') return pull
        writes++
        throw new Error('connection interrupted')
      }),
    /not confirmed/,
  )
  assert.equal(writes, 1)
})
test('offline comparisons and untargeted stacks cannot publish', () => {
  const cases = [
    { ...selection, stack: 9 },
    { ...selection, layers: [...selection.layers, ...selection.layers] },
    { ...selection, layers: [{ ...selection.layers[0]!, state: 'local' as const }] },
  ]
  for (const c of cases)
    assert.throws(() => publish(c, body, mergeBase, () => assert.fail('Unexpected network call')), /single GitHub PR/)
  for (const args of [
    ['--stack', '12'],
    ['12', '--base', 'main', '--head', 'HEAD'],
  ]) {
    assert.throws(
      () => execFileSync(process.execPath, [fileURLToPath(new URL('../src/cli.ts', import.meta.url)), ...args, '--publish'], { stdio: 'pipe' }),
      /--publish requires one GitHub PR/,
    )
  }
})

test('the last check before PUT refuses closed and retargeted PRs even if both commit IDs match', () => {
  for (const updated of [{ ...pull, state: 'closed' }, { ...pull, base: { ...pull.base, ref: 'release' } }]) {
    assert.throws(() => publish(selection, body, mergeBase, (method) => {
      assert.equal(method, 'GET')
      return updated
    }), /closed|changed/)
  }
})

test('the CLI can supplement a historical PR without loosening the revision checks', () => {
  for (const state of ['closed', 'merged'] as const) {
    const previous = { ...selection, layers: selection.layers.map(p => ({ ...p, state })) }
    const url = publish(previous, body, mergeBase, (method, path) => {
      if (path === base) return { ...pull, state: 'closed' }
      return method === 'PUT' ? artifact : { artifact }
    })
    assert.match(url, /artifacts\/2$/)
  }
})
