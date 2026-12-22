/** Paths come from the visible patch set and keep their report indices after sorting. */
import { expect, test } from 'vitest'
import { buildFileTree } from '../src/file-tree.ts'

const files = [
  'README.md',
  'packages/client/editor/src/views/main.ts',
  'packages/client/editor/src/views/list.ts',
  'packages/client/editor/tests/views/main.ts',
  'packages/client/shell/src/main.ts',
].map(path => ({ path }))

test('directory chains end at a branch and never absorb the last filename', () => {
  const tree = buildFileTree(files, [0, 1, 2, 3, 4])
  expect(tree).toMatchObject([
    {
      name: 'packages/client',
      count: 4,
      children: [
        {
          name: 'editor',
          count: 3,
          children: [
            {
              name: 'src/views',
              path: 'packages/client/editor/src/views',
              children: [{ name: 'list.ts', index: 2 }, { name: 'main.ts', index: 1 }],
            },
            { name: 'tests/views', children: [{ name: 'main.ts', index: 3 }] },
          ],
        },
        { name: 'shell/src', children: [{ name: 'main.ts', index: 4 }] },
      ],
    },
    { name: 'README.md', index: 0 },
  ])
})

test('filtering removes hidden branches before compaction and preserves patch links', () => {
  expect(buildFileTree(files, [2, 1])).toEqual([{
    kind: 'folder', name: 'packages/client/editor/src/views', path: 'packages/client/editor/src/views', count: 2,
    children: [
      { kind: 'file', name: 'list.ts', index: 2 },
      { kind: 'file', name: 'main.ts', index: 1 },
    ],
  }])
  expect(buildFileTree(files, [])).toEqual([])
})

test('a file beside a subfolder stops folding, even when a deleted file shares a directory name', () => {
  const paths = ['src', 'src/config/file10.ts', 'src/index.ts', 'src/config/file2.ts'].map(path => ({ path }))
  expect(buildFileTree(paths, [0, 1, 2, 3])).toMatchObject([
    {
      kind: 'folder', name: 'src', count: 3,
      children: [
        { name: 'config', children: [{ index: 3 }, { index: 1 }] },
        { name: 'index.ts', index: 2 },
      ],
    },
    { kind: 'file', name: 'src', index: 0 },
  ])
})
