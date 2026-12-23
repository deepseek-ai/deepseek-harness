/** A small, local Git history for CLI and browser tests. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { commandOptions } from '../src/process.ts'
import type { Report } from '../src/types.ts'
import { join, dirname } from 'node:path'

/**
 * Assign overlapping review scopes to the sample comparison.
 * @param report - Report generated from the fixture's two commits.
 * @returns A copy in which both reviewers cover the interface change.
 */
export function withReviewers(report: Report): Report {
  function index(path: string) {
    const file = report.files.findIndex(patch => patch.path === path)
    if (file < 0) throw new Error('Missing fixture file: ' + path)
    return file
  }
  const shared = index('packages/a/b/src/request.ts')
  const reviewers = [
    { login: 'alice', files: [index('packages/a/b/src/alpha.ts'), shared] },
    { login: 'bob', files: [index('docs/renamed.md'), index('packages/a/b/src/beta.ts'), shared] },
  ]
  return { ...report, reviewers }
}

/**
 * Create two commits and leave an unrelated uncommitted edit.
 * @returns An isolated temporary repository with a cleanup function.
 */
export function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-'))
  try {
    return populate(dir)
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
}

function populate(dir: string) {
  const env = {
    ...commandOptions('git', false).env,
    HOME: dir,
    USERPROFILE: dir,
    XDG_CONFIG_HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(dir, 'empty-config'),
  }
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      env,
    }).trim()
  const add = (p: string, s: string) => {
    const full = join(dir, p)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, s)
  }
  function commit(title: string) {
    git('add', '--all')
    git('commit', '--quiet', '-m', title)
    return git('rev-parse', 'HEAD')
  }
  git('init', '--quiet', '-b', 'main')
  git('config', 'user.name', 'Test Author')
  git('config', 'user.email', 'author@example.invalid')
  git('remote', 'add', 'origin', 'git@github.com:example/project.git')
  add(
    'packages/a/b/package.json',
    JSON.stringify({
      name: 'example',
      exports: { '.': { types: './lib/types/index.d.ts' } },
      dependencies: { left: '1.0.0' },
    }),
  )
  add('packages/a/b/src/index.ts', "export type * from './request.ts'\n")
  add(
    'packages/a/b/src/request.ts',
    "export interface Request {\n  origin?: 'side'\n}\nexport function internal() { return 0 }\n",
  )
  for (const id of ['alpha', 'beta'])
    add(
      'packages/a/b/src/' + id + '.ts',
      `// ${id}\nctx.fs.read()\nctx.fs.write()\nctx.fs.list()\nctx.fs.stat()\n`,
    )
  add('packages/a/b/tests/request.spec.ts', "it('old behavior', () => {})\n")
  add('docs/old.md', 'unchanged\n')
  const base = commit('Base')
  add(
    'packages/a/b/src/request.ts',
    'export interface Request {\n  title?: string\n}\nexport function internal() { return 2 }\n',
  )
  add(
    'packages/a/b/package.json',
    JSON.stringify({
      name: 'example',
      exports: { '.': { types: './lib/types/index.d.ts' } },
      dependencies: { right: '1.0.0' },
    }),
  )
  for (const id of ['alpha', 'beta'])
    add(
      'packages/a/b/src/' + id + '.ts',
      `// ${id}\nfs.read()\nfs.write()\nfiles.fs.list()\nfiles.fs.stat()\n`,
    )
  add('packages/a/b/tests/request.spec.ts', "it('new behavior', () => {})\n")
  add(
    'snapshots/web/new/tool-schemas.expected.json',
    JSON.stringify(
      {
        initial: [
          {
            name: 'sample',
            parameters: {
              type: 'object',
              properties: { path: { type: 'string', minLength: 1 } },
              required: ['path'],
            },
          },
        ],
        changes: [],
      },
      null,
      2,
    ),
  )
  add('docs/test file.md', '</script><script>window.unexpected=true</script>\n')
  renameSync(join(dir, 'docs/old.md'), join(dir, 'docs/renamed.md'))
  const head = commit('Sample </script> change')
  add('packages/a/b/src/request.ts', 'dirty working copy\n')
  const html = join(dir, 'report.html')
  return { dir, base, head, env, html, git, add, dispose: () => { rmSync(dir, { recursive: true, force: true }) } }
}
