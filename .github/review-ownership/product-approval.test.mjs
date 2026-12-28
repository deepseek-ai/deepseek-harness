import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import {
  compileApprovalGlobs,
  inspectApprovalDiff,
  isCommentExemptScriptPath,
  isCommentOrWhitespaceOnlyScriptChange,
  isApprovalPath,
  approvalScope,
  scanScript,
} from './product-approval.mjs'

const exec = promisify(execFile)
const { productApprovalPaths: policyPaths, techApprovalPaths } = JSON.parse(await readFile(new URL('approval-policy.json', import.meta.url), 'utf8'))

async function createTempGitRepo(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-product-approval-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = async (...args) => {
    const { stdout } = await exec('git', ['-C', root, ...args], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    return stdout.trim()
  }
  await git('init', '-q')
  await git('config', 'user.name', 'Approval Fixture')
  await git('config', 'user.email', 'fixture@example.invalid')
  await git('config', 'commit.gpgsign', 'false')
  await git('config', 'core.hooksPath', join(root, 'no-hooks'))
  const write = async (relPath, content) => {
    const full = join(root, relPath)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, content)
  }
  const commit = async (message = 'fixture') => {
    await git('add', '-A')
    await git('commit', '-qm', message)
    return git('rev-parse', 'HEAD')
  }
  return { root, git, write, commit }
}

test('matches the repository Product Approval include and exclude path patterns', () => {
  const repositoryGlobs = compileApprovalGlobs(policyPaths)
  const included = [
    'apps/desktop/src/main.ts',
    'apps/desktop/src/client/WelcomePage.tsx',
    'apps/desktop/src/assets/icon.png',
    'packages/account/deepseek-account/locale/en.json',
    'packages/experimental/session-search/package.json',
    'packages/client/ui-chat/locale/sub/zh.json',
    'packages/client/modules/src/index.ts',
    'packages/client/ui-chat/src/client/conversation-nodes/tool.ts',
    'packages/client/ui-chat/src/client/App.tsx',
    'packages/client/ui-chat/src/client/App.module.css',
    'packages/web/web-deepseek-api/src/index.js',
    'packages/web/web-deepseek-api/src/index.mjs',
    'packages/web/web-deepseek-api/src/index.cjs',
    'packages/bundle/base/src/cordis.yaml',
    'packages/bundle/base/src/cordis.yml',
    'packages/client/ui-primitives/src/icon.svg',
    'packages/client/ui-primitives/src/README.md',
    'packages/experimental/client-ui-exec-host/src/client/ExecHostOption.tsx',
    'packages/experimental/exec-host-policy/src/index.ts',
    'packages/experimental/exec-host-policy/locale/en.json',
    'packages/fs/fs-exec-host/src/index.ts',
    'packages/experimental/client-ui-im-connector/src/client/AddBotDialog.tsx',
    'packages/experimental/imagegen/src/index.ts',
  ]
  for (const path of included) {
    assert.equal(isApprovalPath(path, repositoryGlobs), true, path)
  }

  const excluded = [
    '',
    'docs/architecture.md',
    'scripts/verify-doc-refs.ts',
    'apps/desktop/tests/main.spec.ts',
    'apps/web/src/index.ts',
    'packages/core/session/src/session.ts',
    'packages/core/session/locale/en.json',
    'packages/core/session/package.json',
    'packages/experimental/im-bundle/package.json',
    'packages/client/modules/tests/package.json',
    'packages/test-support/llm-mock-server/src/index.ts',
    'packages/typert/typert/src/index.ts',
    'packages/experimental/exec-host/src/types.ts',
    'packages/experimental/exec-host-local/src/index.ts',
    'packages/experimental/exec-host-ssh/src/bootstrap/daemon.ts',
    'packages/experimental/exec-host-ssh-config/locale/en.json',
    'packages/experimental/im/src/index.ts',
    'packages/experimental/im-connector-lark/src/index.ts',
    'packages/experimental/im-bundle/locale/en.json',
    'packages/extensions/cordis-host-runner/src/api-catalog.ts',
    'packages/extensions/cordis-client-runner/src/client/api-catalog.ts',
    'packages/extensions/cordis-client-runner/src/client/slot-catalog.ts',
    'packages/client/ui-chat/tests/tool.spec.ts',
    'packages/client/ui-chat/README.md',
    'packages/client/ui-chat/src/data.json',
    'packages/client/src/index.ts',
  ]
  for (const path of excluded) {
    assert.equal(isApprovalPath(path, repositoryGlobs), false, path)
  }

  // Ordered negation and re-inclusion + single-character `?` wildcard
  const ordered = compileApprovalGlobs([
    'packages/**/*.ts',
    '!packages/core/**/*',
    'packages/core/keep?.ts',
  ])
  assert.equal(isApprovalPath('packages/client/a.ts', ordered), true)
  assert.equal(isApprovalPath('packages/core/skip.ts', ordered), false)
  assert.equal(isApprovalPath('packages/core/keep1.ts', ordered), true)
  assert.equal(isApprovalPath('packages/core/keep12.ts', ordered), false)

  for (const [invalid, message] of [
    [[], /non-empty array/u],
    [[''], /non-empty strings/u],
    [['!packages/core/**/*'], /at least one positive/u],
    [['/abs/path.ts'], /invalid productApprovalPaths glob/u],
    [['trailing/'], /invalid productApprovalPaths glob/u],
    [['a//b.ts'], /invalid productApprovalPaths glob/u],
    [['a\\b.ts'], /invalid productApprovalPaths glob/u],
    [['packages/*/src/*.{ts,tsx}'], /unsupported glob syntax/u],
    [['packages/[a-z]/src/*.ts'], /unsupported glob syntax/u],
    [['packages/a]/src/*.ts'], /unsupported glob syntax/u],
    [['packages/../secret.ts'], /invalid path segment/u],
    [['packages/a**b/index.ts'], /invalid globstar segment/u],
  ]) {
    assert.throws(() => compileApprovalGlobs(invalid), message)
  }
})

test('Tech rules cover dotfiles, line breaks and re-included vendor and configuration paths', () => {
  const rules = compileApprovalGlobs(techApprovalPaths, 'techApprovalPaths')
  for (const path of [
    'README.md',
    '.gitignore',
    '.github/workflows/ci.yml',
    'packages/core/session/src/index.ts',
    'packages/a/src/line\nbreak.ts',
    'vendor/tests/fixture.test.js',
    'tests/package.json',
    'snapshots/app/tsconfig.json',
    'packages/app/tests/tsdown.config.ts',
    'packages/app/tests/vitest.config.ts',
    'messages.i18n.yaml',
  ]) {
    assert.equal(isApprovalPath(path, rules), true, path)
  }
  for (const path of [
    'snapshots/expected.md',
    'tests/fixture.ts',
    'packages/app/tests/fixture.ts',
    'file.test.ts',
    'src/code.spec.tsx',
    'locale/messages.i18n.yaml',
    'packages/app/src/slot-catalog.ts',
    'packages/app/src/api-catalog.ts',
  ]) {
    assert.equal(isApprovalPath(path, rules), false, path)
  }
  assert.throws(() => compileApprovalGlobs(['bad/**a'], 'techApprovalPaths'), /invalid globstar segment in techApprovalPaths/u)
})

test('marks only non-JSX JS/TS extensions eligible for comment-only exemption', () => {
  for (const path of ['a.ts', 'a.mts', 'a.cts', 'a.js', 'a.mjs', 'a.cjs']) {
    assert.equal(isCommentExemptScriptPath(path), true, path)
  }
  for (const path of ['a.tsx', 'a.jsx', 'a.json', 'a.yaml', 'a.yml', 'a.svg', 'a.md', 'a.css', '']) {
    assert.equal(isCommentExemptScriptPath(path), false, path)
  }
})

test('exempts line comments, block comments, JSDoc, and whitespace-only script changes', () => {
  const cases = [
    [
      'line comment link rewrite',
      '// See .agents/notes/implemented/a.md\nexport const x = 1\n',
      '// See .agents/notes/archived/a.md\nexport const x = 1\n',
    ],
    [
      'JSDoc @deprecated link rewrite',
      '/**\n * @deprecated See ../../../../.agents/notes/implemented/a.md\n */\nexport function f() { return 1 }\n',
      '/**\n * @deprecated See ../../../../.agents/notes/archived/a.md\n */\nexport function f() { return 1 }\n',
    ],
    [
      'multiline JSDoc reflowed to single-line JSDoc',
      '/**\n * Line one\n * Line two\n */\nexport const v = 1\n',
      '/** Line one Line two */\nexport const v = 1\n',
    ],
    [
      'adding and removing trailing comments and blank lines',
      'export const a = 1 // old\n\nexport const b = 2 /* inline */\n',
      '  export const a = 1\nexport const b = 2\n// footer note\n',
    ],
    [
      'inline comment inside expression replaced with whitespace',
      'const sum = a + /* add */ b\n',
      'const sum = a + b\n',
    ],
    [
      'comment inside template expression and after division',
      'const r = (a + b) / 2 // division\nconst s = `hi ${x /* c */ + 1}`\n',
      'const r = (a + b) / 2 // updated\nconst s = `hi ${x /* d */ + 1}`\n',
    ],
    [
      'property named return followed by division and trailing comment',
      'const v = obj.return / 2 // old\n',
      'const v = obj.return / 2 // new\n',
    ],
    [
      'comment after regex literal and string division',
      'const re = /foo\\/bar/gi // old\nconst d = "10" / 2 // old\n',
      'const re = /foo\\/bar/gi // new\nconst d = "10" / 2 // new\n',
    ],
    [
      'comment edit beside unchanged triple-slash directive, export default regex, and for await regex',
      '/// <reference path="./a  b.d.ts" />\n// old\nasync function f(xs) { for await (const x of xs) /[//]x/.test(x) }\nexport default /[//]y/\n',
      '/// <reference path="./a  b.d.ts" />\n// new\nasync function f(xs) { for await (const x of xs) /[//]x/.test(x) }\nexport default /[//]y/\n',
    ],
    [
      'CRLF vs LF line endings only',
      'export const x = 1\r\nexport const y = 2\r\n',
      'export const x = 1\nexport const y = 2\n',
    ],
  ]
  for (const [label, before, after] of cases) {
    assert.equal(
      isCommentOrWhitespaceOnlyScriptChange(Buffer.from(before, 'utf8'), Buffer.from(after, 'utf8')),
      true,
      label,
    )
  }
})

test('fails closed on code, string, template, regex, ASI, directive, binary, and syntax hazards', () => {
  const cases = [
    [
      'runtime code change',
      'export const x = 1\n',
      'export const x = 2\n',
    ],
    [
      'string containing comment-like text',
      'const url = "https://example.test/old"\n',
      'const url = "https://example.test/new"\n',
    ],
    [
      'template literal containing comment-like text',
      'const msg = `hello // old /* block */`\n',
      'const msg = `hello // new /* block */`\n',
    ],
    [
      'regex literal containing slashes after control paren',
      'if (ok) /foo\\/\\/old/g.test(s)\n',
      'if (ok) /foo\\/\\/new/g.test(s)\n',
    ],
    [
      'regex literal containing // inside char class after export default',
      'export default /[//]old/.test(x) ? 1 : 2\n',
      'export default /[//]new/.test(x) ? 999 : 0\n',
    ],
    [
      'regex literal containing // inside char class after instanceof',
      'const ok = x instanceof /[//]old/\n',
      'const ok = x instanceof /[//]new/\n',
    ],
    [
      'regex literal containing // inside char class after for await control paren',
      'async function f(xs) { for await (const x of xs) /[//]old/.test(x) }\n',
      'async function f(xs) { for await (const x of xs) /[//]new/.test(x) }\n',
    ],
    [
      'Unicode line separator U+2028 after line comment fails closed',
      '// note\u2028export const x = 1\n',
      '// note\u2028export const x = 2\n',
    ],
    [
      'Unicode paragraph separator U+2029 inside block comment fails closed',
      'function f() { return /*\u2029*/ 1 }\n',
      'function f() { return 1 }\n',
    ],
    [
      'regex literal flags changed',
      'const re = /foo/g\n',
      'const re = /foo/i\n',
    ],
    [
      'ASI newline removed from multiline block comment',
      'function f() { return /*\n*/ 1 }\n',
      'function f() { return 1 }\n',
    ],
    [
      'ASI newline removed between return and value',
      'function f() {\n  return\n  foo()\n}\n',
      'function f() {\n  return foo()\n}\n',
    ],
    [
      'unary plus vs increment spacing change',
      'const x = a + +b\n',
      'const x = a ++b\n',
    ],
    [
      'TypeScript triple-slash reference directive changed',
      '/// <reference types="node" />\nexport const x = 1\n',
      '/// <reference types="vite/client" />\nexport const x = 1\n',
    ],
    [
      'TypeScript triple-slash reference attribute whitespace changed',
      '/// <reference path="./a  b.d.ts" />\nexport const x = 1\n',
      '/// <reference path="./a b.d.ts" />\nexport const x = 1\n',
    ],
    [
      'whitespace inside string literal changed',
      'const s = "a  b"\n',
      'const s = "a b"\n',
    ],
    [
      'unclosed block comment fails closed',
      '/* unclosed\n',
      '/* still unclosed\n',
    ],
    [
      'unclosed template literal fails closed',
      'const s = `unclosed ${x\n',
      'const s = `unclosed ${x // comment\n',
    ],
    [
      'unclosed string literal fails closed',
      'const s = "unclosed\n',
      'const s = "unclosed // comment\n',
    ],
    [
      'hashbang change is treated as code',
      '#!/usr/bin/env node\nconsole.log(1)\n',
      '#!/usr/bin/env tsx\nconsole.log(1)\n',
    ],
  ]
  for (const [label, before, after] of cases) {
    assert.equal(
      isCommentOrWhitespaceOnlyScriptChange(Buffer.from(before, 'utf8'), Buffer.from(after, 'utf8')),
      false,
      label,
    )
  }

  assert.equal(scanScript('/* unclosed'), null)
  assert.equal(scanScript('const r = /unclosed\n'), null)
  assert.equal(scanScript('// line\u2028const x = 1\n'), null)
  assert.equal(scanScript('// line\u2029const x = 1\n'), null)
  // Linear scan check: a 200 KB single code segment without comments or strings must scan cleanly.
  const largeBody = 'export const identifierName = otherIdentifier + 12345\n'.repeat(4000)
  assert.equal(
    isCommentOrWhitespaceOnlyScriptChange(
      Buffer.from(`// before\n${largeBody}`, 'utf8'),
      Buffer.from(`// after\n${largeBody}`, 'utf8'),
    ),
    true,
    'large single-segment file scans linearly and exempts comment-only edit',
  )
  assert.equal(
    isCommentOrWhitespaceOnlyScriptChange(Buffer.from([0x61, 0x00, 0x62]), Buffer.from([0x61, 0x00, 0x63])),
    false,
    'NUL byte fails closed',
  )
  assert.equal(
    isCommentOrWhitespaceOnlyScriptChange(Buffer.from([0xff, 0xfe]), Buffer.from([0xff, 0xfd])),
    false,
    'invalid UTF-8 fails closed',
  )
})

test('inspectApprovalDiff exempts comment-only .ts edits and catches code, .tsx, adds, deletes, renames, modes, and symlinks', async t => {
  const { root, git, write, commit } = await createTempGitRepo(t)
  await write('packages/client/modules/src/comment-only.ts', '/**\n * See implemented/a.md\n */\nexport const a = 1\n')
  await write('packages/client/modules/src/code-change.ts', '// header\nexport const b = 1\n')
  await write('packages/client/modules/src/view.tsx', 'export const V = () => <div>hello // old</div>\n')
  await write('packages/client/modules/src/mode-only.ts', 'export const m = 1\n')
  await write('packages/client/modules/src/to-delete.ts', '// only comment\n')
  await write('packages/client/modules/src/to-rename.ts', 'export const r = 1\n')
  await write('packages/core/session/src/core-code.ts', 'export const c = 1\n')
  await write('apps/desktop/src/main.ts', '// old link\nexport const d = 1\n')
  const base = await commit('base')

  // Comment-only PR: touches comment-only.ts, apps/desktop/src/main.ts, and core code
  await write('packages/client/modules/src/comment-only.ts', '/**\n * See archived/a.md\n */\nexport const a = 1\n')
  await write('apps/desktop/src/main.ts', '// new link\nexport const d = 1\n')
  await write('packages/core/session/src/core-code.ts', 'export const c = 2\n')
  await write('docs/note.md', 'hello\n')
  const commentOnlyHead = await commit('comment-only')

  const exempt = await inspectApprovalDiff(root, base, commentOnlyHead, { productPatterns: policyPaths })
  assert.equal(exempt.mergeBase, base)
  assert.deepEqual(exempt.productFiles, [])

  // Code, .tsx JSX text, add, delete, rename, mode flip, and symlink must all trigger
  await write('packages/client/modules/src/code-change.ts', '// header\nexport const b = 2\n')
  await write('packages/client/modules/src/view.tsx', 'export const V = () => <div>hello // new</div>\n')
  await write('packages/client/modules/src/added.ts', '// comment only new file\n')
  await git('rm', 'packages/client/modules/src/to-delete.ts')
  await git('mv', 'packages/client/modules/src/to-rename.ts', 'packages/client/modules/src/renamed.ts')
  await write('packages/client/modules/locale/en.json', '{"ok":"yes"}\n')
  await git('add', '-A')
  // Stage executable bit flip and symlink directly in the Git index so the fixture is OS-independent.
  await git('update-index', '--chmod=+x', 'packages/client/modules/src/mode-only.ts')
  const targetFile = join(root, '.git', 'symlink-target.txt')
  await writeFile(targetFile, 'code-change.ts', 'utf8')
  const linkOid = await git('hash-object', '-w', targetFile)
  await git('update-index', '--add', '--cacheinfo', `120000,${linkOid},packages/client/modules/src/link.ts`)
  await git('commit', '-qm', 'mixed')
  const mixedHead = await git('rev-parse', 'HEAD')

  const triggered = await inspectApprovalDiff(root, base, mixedHead, { productPatterns: policyPaths })
  assert.deepEqual(triggered.productFiles, [
    'packages/client/modules/locale/en.json',
    'packages/client/modules/src/added.ts',
    'packages/client/modules/src/code-change.ts',
    'packages/client/modules/src/link.ts',
    'packages/client/modules/src/mode-only.ts',
    'packages/client/modules/src/renamed.ts',
    'packages/client/modules/src/to-delete.ts',
    'packages/client/modules/src/to-rename.ts',
    'packages/client/modules/src/view.tsx',
  ])
})

test('Product reviews plugin display and visibility changes independently of Tech', async t => {
  const { root, write, commit } = await createTempGitRepo(t)
  const bundle = { patch: './cordis.patch.yml' }
  const withBundle = fields => ({ dsh: { bundle: { ...bundle, ...fields } } })
  const visible = withBundle({})
  const hidden = withBundle({ listedByDefault: false })
  const cases = [
    ['session-search', hidden, visible, true],
    ['hide', visible, hidden, true],
    ['platform', visible, withBundle({ platforms: ['darwin'] }), true],
    ['platform-order', withBundle({ platforms: ['darwin', 'linux'] }), withBundle({ platforms: ['linux', 'darwin'] }), true],
    ['remove-bundle', visible, {}, true],
    ['remove-patch', visible, { dsh: { bundle: {} } }, true],
    ['patch-list', visible, withBundle({ patch: [bundle.patch] }), false],
    ['switch-patch', visible, withBundle({ patch: './other.yml' }), true],
    ['append-patch', visible, withBundle({ patch: [bundle.patch, './other.yml'] }), true],
    ['empty-patch', withBundle({ patch: [] }), { ...withBundle({ patch: [] }), version: '2' }, true],
    ['blank-patch', withBundle({ patch: '' }), { ...withBundle({ patch: [''] }), version: '2' }, true],
    ['rename', { name: 'old' }, { name: 'new' }, true],
    ['description', {}, { description: 'New description' }, true],
    ['icon', { icon: 'icon.svg' }, {}, true],
    ['release', { ...hidden, version: '1.0.0' }, { version: '1.0.1', ...hidden }, false],
    ['dependency', {}, { dependencies: { example: '1.0.0' } }, false],
    ['default', visible, withBundle({ listedByDefault: true }), false],
    ['technical', {}, { exports: './lib/index.js', dsh: { client: { platform: 'web' } } }, false],
    ['im-bundle', visible, hidden, false],
  ]
  const techFiles = []
  const productFiles = []
  for (const [name, before, , required] of cases) {
    const path = `packages/experimental/${name}/package.json`
    await write(path, JSON.stringify(before))
    techFiles.push(path)
    if (required) productFiles.push(path)
  }
  const base = await commit('base')
  for (const [name, , after] of cases) {
    await write(`packages/experimental/${name}/package.json`, JSON.stringify(after, null, 2))
  }
  const head = await commit('change plugin metadata')
  const result = await inspectApprovalDiff(root, base, head, { productPatterns: policyPaths, techPatterns: techApprovalPaths })
  assert.deepEqual(result.productFiles, productFiles.sort())
  assert.deepEqual(result.techFiles, techFiles.sort())
})

test('Product reviews manifests above 1 MiB on either side of the diff', async t => {
  const { root, write, commit } = await createTempGitRepo(t)
  const atLimit = '{}'.padEnd(1024 * 1024)
  const oversized = atLimit + ' '
  const grow = 'packages/client/grow/package.json'
  const shrink = 'packages/client/shrink/package.json'
  const limit = 'packages/client/limit/package.json'
  await write(grow, '{}')
  await write(shrink, oversized)
  await write(limit, '{}')
  const base = await commit('base')
  await write(grow, oversized)
  await write(shrink, '{}')
  await write(limit, atLimit)
  const head = await commit('format manifests')
  const result = await inspectApprovalDiff(root, base, head, { productPatterns: policyPaths })
  assert.deepEqual(result.productFiles, [grow, shrink])
})

test('Product requires review when package metadata cannot be compared safely', async t => {
  const { root, git, write, commit } = await createTempGitRepo(t)
  const files = {
    'packages/client/binary/package.json': Buffer.from([0xff]),
    'packages/client/bom/package.json': '\uFEFF{}',
    'packages/client/broken/package.json': '{',
    'packages/client/invalid/package.json': '{"dsh":{"bundle":{"patch":"./a.yml","listedByDefault":null}}}',
    'packages/client/locale/locale/package.json': '{"version":"2"}',
    'packages/client/mode/package.json': '{}',
    'packages/client/removed/package.json': undefined,
    'packages/client/wrong-type/package.json': '[]',
  }
  for (const path of Object.keys(files)) await write(path, '{}')
  const base = await commit('base')
  for (const [path, after] of Object.entries(files)) {
    if (after === undefined) await git('rm', path)
    else await write(path, after)
  }
  const added = 'packages/client/added/package.json'
  await write(added, '{}')
  await git('add', '-A')
  await git('update-index', '--chmod=+x', 'packages/client/mode/package.json')
  await git('commit', '-qm', 'change manifests')
  const result = await inspectApprovalDiff(root, base, 'HEAD', { productPatterns: policyPaths })
  assert.deepEqual(result.productFiles, [added, ...Object.keys(files)].sort())
})

test('Tech inspects both sides of renames across excluded directories without reading script blobs', async t => {
  const { root, git, write, commit } = await createTempGitRepo(t)
  await write('src/removed.ts', 'export const x = 1\n')
  await write('tests/added.ts', 'export const y = 1\n')
  await write('src/edited.ts', '// old\n')
  const base = await commit('base')
  await git('mv', 'src/removed.ts', 'tests/removed.ts')
  await git('mv', 'tests/added.ts', 'src/added.ts')
  await write('src/edited.ts', '// new\n')
  const head = await commit('renames')
  const result = await inspectApprovalDiff(root, base, head, {
    techPatterns: techApprovalPaths,
    git: async (cwd, args, { env }) => {
      assert.ok(['merge-base', 'diff'].includes(args[0]), args.join(' '))
      return exec('git', args, { cwd, env, encoding: 'buffer' })
    },
  })
  assert.deepEqual(result, { mergeBase: base, productFiles: [], techFiles: ['src/added.ts', 'src/edited.ts', 'src/removed.ts'] })
})

test('approvalScope fetches via isolated bare repo, deepens when needed, ignores base-only edits, and strips credentials', async t => {
  const { root, git, write, commit } = await createTempGitRepo(t)
  await write('packages/client/modules/src/index.ts', '// old\nexport const x = 1\n')
  await write('apps/desktop/src/base-only.ts', 'export const base = 1\n')
  const fork = await commit('fork')

  // Advance PR branch with comment-only edit
  await write('packages/client/modules/src/index.ts', '// new\nexport const x = 1\n')
  const prCommentHead = await commit('pr-comment')

  // Also create a code-change head
  await write('packages/client/modules/src/index.ts', '// new\nexport const x = 2\n')
  const prCodeHead = await commit('pr-code')

  // Advance master by 3 commits touching apps/desktop/src/base-only.ts (so depth=1 must deepen!)
  await git('checkout', '--detach', fork)
  for (let step = 2; step <= 4; step++) {
    await write('apps/desktop/src/base-only.ts', `export const base = ${step}\n`)
    await commit(`base-${step}`)
  }
  const masterTip = await git('rev-parse', 'HEAD')

  const remoteRoot = await mkdtemp(join(tmpdir(), 'dsh-product-approval-remote-'))
  t.after(() => rm(remoteRoot, { recursive: true, force: true }))
  const bareRemote = join(remoteRoot, 'owner', 'repo.git')
  await mkdir(dirname(bareRemote), { recursive: true })
  await exec('git', ['clone', '--bare', '-q', root, bareRemote])
  await exec('git', ['-C', bareRemote, 'update-ref', 'refs/heads/master', masterTip])
  await exec('git', ['-C', bareRemote, 'update-ref', 'refs/pull/42/head', prCommentHead])
  await exec('git', ['-C', bareRemote, 'update-ref', 'refs/pull/43/head', prCodeHead])

  const serverUrl = pathToFileURL(remoteRoot).href
  const env = {
    PATH: process.env.PATH,
    READ_TOKEN: 'secret-read-token',
    GITHUB_TOKEN: 'unused-job-token',
    APPROVAL_TOKEN: 'secret-pat',
    COMMENT_TOKEN: 'secret-comment-token',
    GITHUB_SERVER_URL: serverUrl,
  }

  // Test with initialDepth=1 so deepening (--unshallow) is exercised cleanly
  const exemptResult = await approvalScope(
    { repository: 'owner/repo', number: 42, headSha: prCommentHead },
    async path => {
      assert.equal(path, '/repos/owner/repo/pulls/42')
      return { head: { sha: prCommentHead }, base: { ref: 'master' } }
    },
    { environment: env, initialDepth: 1, productPatterns: policyPaths, techPatterns: techApprovalPaths },
  )
  assert.deepEqual(exemptResult, { productFiles: [], techFiles: ['packages/client/modules/src/index.ts'] })

  const codeResult = await approvalScope(
    { repository: 'owner/repo', number: 43, headSha: prCodeHead },
    async path => {
      assert.equal(path, '/repos/owner/repo/pulls/43')
      return { head: { sha: prCodeHead }, base: { ref: 'master' } }
    },
    { environment: env, initialDepth: 1, productPatterns: policyPaths },
  )
  assert.deepEqual(codeResult, { productFiles: ['packages/client/modules/src/index.ts'], techFiles: [] })

  // Verify missing READ_TOKEN fails without falling back to GITHUB_TOKEN
  await assert.rejects(
    approvalScope(
      { repository: 'owner/repo', number: 42, headSha: prCommentHead },
      async () => { throw new Error('must not call GitHub without READ_TOKEN') },
      { environment: { GITHUB_TOKEN: 'job-token' }, productPatterns: policyPaths },
    ),
    /READ_TOKEN is not set/u,
  )
})
