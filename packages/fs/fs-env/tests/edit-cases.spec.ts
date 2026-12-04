/**
 * Two tables of file-operation cases — literal edits, and patches and moves — run against the local provider and
 * against an environment's file operations through a real in-process daemon; both apply the same rules, so
 * every case expects the same result, message, and stored bytes.
 */
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import EnvironmentRegistry from '@deepseek-ai/dsh-environment'
import { serveConnection } from '@deepseek-ai/dsh-environment/src/daemon.ts'
import { FsVersion, type FsEditRequest, type FsErrorCode } from '@deepseek-ai/dsh-fs'
import { parsePatch, type PatchHunk } from '@deepseek-ai/dsh-fs-patch'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { EnvironmentFiles, type EnvironmentFileOperations } from '../src/index.ts'

type Files = Pick<EnvironmentFileOperations, 'resolve' | 'stat' | 'editText' | 'patchText' | 'moveFile'>

/** One edit of a file holding `content`; `expected` is the outcome, and `stored` the file bytes afterwards. */
interface EditCase {
  name: string
  content: string | Uint8Array
  edit: FsEditRequest
  stale?: boolean
  expected: { before: string; after: string } | { code: FsErrorCode; message: (path: string) => string }
  stored: string | Uint8Array
}

const edit = (oldString: string, newString: string, replaceAll = false): FsEditRequest => ({ oldString, newString, replaceAll })
const binary = Uint8Array.of(0x61, 0x00, 0x62)
const invalid = Uint8Array.of(0x61, 0xff, 0x62)

const cases: EditCase[] = [
  { name: 'unique match', content: 'one two', edit: edit('two', '2'), expected: { before: 'one two', after: 'one 2' }, stored: 'one 2' },
  {
    name: 'ambiguous match', content: 'a a a', edit: edit('a', 'b'), stored: 'a a a',
    expected: { code: 'FS_AMBIGUOUS_EDIT', message: path => `old_string matched 3 times in "${path}"; provide a more specific old_string or set replace_all to true` },
  },
  { name: 'replace all', content: 'a a a', edit: edit('a', 'b', true), expected: { before: 'a a a', after: 'b b b' }, stored: 'b b b' },
  {
    name: 'no match', content: 'one', edit: edit('two', '2'), stored: 'one',
    expected: { code: 'FS_EDIT_NOT_FOUND', message: path => `old_string was not found in "${path}"` },
  },
  {
    name: 'empty old_string', content: 'one', edit: edit('', '2'), stored: 'one',
    expected: { code: 'FS_EDIT_NOT_FOUND', message: () => 'old_string must be a non-empty string' },
  },
  {
    name: 'CRLF file with LF strings', content: 'one\r\ntwo\r\nthree\r\n', edit: edit('one\ntwo', 'uno\ndos'),
    expected: { before: 'one\ntwo\nthree\n', after: 'uno\ndos\nthree\n' }, stored: 'uno\r\ndos\r\nthree\r\n',
  },
  {
    name: 'binary file', content: binary, edit: edit('a', 'b'), stored: binary,
    expected: { code: 'FS_NOT_TEXT', message: path => `cannot edit "${path}": binary file` },
  },
  {
    name: 'invalid UTF-8', content: invalid, edit: edit('a', 'b'), stored: invalid,
    expected: { code: 'FS_NOT_TEXT', message: path => `cannot edit "${path}": invalid UTF-8 text` },
  },
  {
    name: 'stale version', content: 'one', edit: edit('one', '1'), stale: true, stored: 'one',
    expected: { code: 'FS_STALE_VERSION', message: path => `cannot edit "${path}": file changed since it was read` },
  },
]

async function local(): Promise<{ files: Files; dispose: () => Promise<void> }> {
  const ctx = new Context()
  await ctx.plugin(LocalFileSystem, {})
  return { files: ctx.fs, dispose: () => ctx.fiber.dispose() }
}

async function environment(): Promise<{ files: Files; dispose: () => Promise<void> }> {
  const ctx = new Context()
  await ctx.plugin(EnvironmentRegistry, {
    maxFrameBytes: 64 * 1024, maxMessageBytes: 1024 * 1024, maxPending: 8, cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
  })
  const environments = ctx.get('environments')!
  const handle = environments.handle('build-host')
  environments.register({ handle, displayName: 'Build host' }, {
    async open() {
      const toDaemon = new PassThrough()
      const toHost = new PassThrough()
      const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
      return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
    },
  })
  return { files: new EnvironmentFiles(environments).files(handle), dispose: () => ctx.fiber.dispose() }
}

// The environment daemon is exercised on the POSIX lanes, like the other environment suites.
describe.each([
  ['the local provider', local, false],
  ['an environment', environment, process.platform === 'win32'],
] as const)('edits through %s', (_label, setup, skip) => {
  let files: Files
  let dispose: () => Promise<void>
  let dir: string

  beforeAll(async () => {
    if (skip) return
    ({ files, dispose } = await setup())
  })
  afterAll(async () => { await dispose?.() })
  beforeEach(async (context) => {
    // Only the directory this test created is removed.
    dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-fs-env-edit-')))
    context.onTestFinished(() => rm(dir, { recursive: true, force: true }))
  })

  it.skipIf(skip).each(cases)('$name', async ({ content, edit: request, stale, expected, stored }) => {
    const path = join(dir, 'file.txt')
    await writeFile(path, content)
    const target = await files.resolve(path)
    const version = stale === true ? FsVersion('stale') : (await files.stat(target))?.version
    const outcome = files.editText(target, request, version === undefined ? undefined : { version })
    if ('code' in expected) {
      await expect(outcome).rejects.toMatchObject({ name: 'FsError', code: expected.code, message: expected.message(path) })
    } else {
      expect(await outcome).toMatchObject(expected)
    }
    expect(new Uint8Array(await readFile(path))).toEqual(typeof stored === 'string' ? new TextEncoder().encode(stored) : stored)
  })
})

/** One patch or move; `expected` is the reported outcome, `stored` the files left behind. */
interface ChangeCase {
  name: string
  content: string
  /** Patch hunks applied in place, or at the move destination. */
  hunks?: readonly PatchHunk[]
  /** Move the file to `moved` instead of patching it in place. */
  moved?: string
  stale?: boolean
  /** A move reports its destination, which is a creation here, so `before` is null. */
  expected: { before: string | null; after: string } | { code: FsErrorCode; message: (path: string) => string }
  stored: Record<string, string>
}

/** The hunks of one `*** Update File` operation. */
const hunks = (body: string): readonly PatchHunk[] => {
  const [operation] = parsePatch(`*** Begin Patch\n*** Update File: f\n${body}\n*** End Patch`)
  return operation?.kind === 'update' ? operation.hunks : []
}

const changeCases: ChangeCase[] = [
  {
    name: 'patch a CRLF file', content: 'one\r\ntwo\r\n', hunks: hunks('@@\n-one\n+uno'),
    expected: { before: 'one\ntwo\n', after: 'uno\ntwo\n' }, stored: { 'file.txt': 'uno\r\ntwo\r\n' },
  },
  {
    name: 'patch with an unmatched hunk', content: 'one\n', hunks: hunks('@@\n-zero\n+uno'),
    expected: { code: 'FS_PATCH_MISMATCH', message: path => `cannot patch "${path}": hunk at patch line 3 (oldLines) does not match` },
    stored: { 'file.txt': 'one\n' },
  },
  {
    name: 'patch a stale file', content: 'one\n', hunks: hunks('@@\n-one\n+uno'), stale: true,
    expected: { code: 'FS_STALE_VERSION', message: path => `cannot patch "${path}": file changed since it was read` },
    stored: { 'file.txt': 'one\n' },
  },
  {
    name: 'move a CRLF file with hunks', content: 'one\r\ntwo\r\n', hunks: hunks('@@\n-two\n+dos'), moved: 'moved.txt',
    expected: { before: null, after: 'one\ndos\n' }, stored: { 'moved.txt': 'one\r\ndos\r\n' },
  },
]

describe.each([
  ['the local provider', local, false],
  ['an environment', environment, process.platform === 'win32'],
] as const)('patches and moves through %s', (_label, setup, skip) => {
  let files: Files
  let dispose: () => Promise<void>
  let dir: string

  beforeAll(async () => {
    if (skip) return
    ({ files, dispose } = await setup())
  })
  afterAll(async () => { await dispose?.() })
  beforeEach(async (context) => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-fs-env-change-')))
    context.onTestFinished(() => rm(dir, { recursive: true, force: true }))
  })

  it.skipIf(skip).each(changeCases)('$name', async ({ content, hunks: change, moved, stale, expected, stored }) => {
    const path = join(dir, 'file.txt')
    await writeFile(path, content)
    const target = await files.resolve(path)
    const version = stale === true ? FsVersion('stale') : (await files.stat(target))?.version
    const guard = version === undefined ? undefined : { version }
    const move = {
      ...change === undefined ? {} : { hunks: change },
      ...guard === undefined ? {} : { expectedSource: guard },
    }
    const outcome = moved === undefined
      ? files.patchText(target, change ?? [], guard)
      : files.moveFile(target, await files.resolve(join(dir, moved)), move)
    if ('code' in expected) {
      await expect(outcome).rejects.toMatchObject({ name: 'FsError', code: expected.code, message: expected.message(path) })
    } else if (moved === undefined) {
      expect(await outcome).toMatchObject(expected)
    } else {
      expect(await outcome).toMatchObject({ sourceDeleted: true, destination: expected })
    }
    const present = await readdir(dir)
    expect(present.sort()).toEqual(Object.keys(stored).sort())
    for (const [name, text] of Object.entries(stored)) expect(await readFile(join(dir, name), 'utf8')).toBe(text)
  })
})
