/**
 * `ctx.execHosts.define()` sends only `fileOperation.toString()`, so the function must run with no module scope:
 * these evaluate its source in a fresh `node:vm` context holding only the globals a daemon supplies, and run hook-free
 * requests through it.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { fileOperation, type FileOperationEnv, type FileOperationRequest } from '@deepseek-ai/dsh-util-file-operations'

type RemoteFunction = (request: FileOperationRequest, env: FileOperationEnv) => Promise<unknown>

/** The documented daemon globals the source may reference, plus the bundler's `__name` helper. */
function daemonGlobals(): Record<string, unknown> {
  return {
    Buffer, TextDecoder, Number, Object, Date, Math,
    // A bundler that keeps function names wraps declarations in `__name`; the daemon worker supplies it the same way.
    __name: <T>(value: T): T => value,
  }
}

/** Evaluate the source the way a daemon does: no imports, no module scope, no `process` or `require`. */
function compile(): RemoteFunction {
  return vm.runInNewContext(`(${fileOperation.toString()})`, daemonGlobals()) as RemoteFunction
}

describe('fileOperation source is self-contained', () => {
  it('runs a hook-free request in a bare context', async (context) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'dsh-fs-operation-vm-'))
    // Only the directory this test created is removed.
    context.onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const remote = compile()
    const env = { fs, path, platform: process.platform, cwd: dir }
    const file = path.join(dir, 'a.txt')

    expect(await remote({ op: 'write', path: file, display: file, content: 'one\r\ntwo\r\n', options: { createMode: 0o644 }, basisMaxBytes: 1024 }, env))
      .toMatchObject({ operation: 'create', before: null })
    expect(await remote({ op: 'read', path: file, display: file }, env)).toBe('one\r\ntwo\r\n')
    expect(await remote({ op: 'readRegular', path: 'a.txt', cwd: undefined }, env))
      .toMatchObject({ status: 'file', display: file, info: { type: 'file', size: 10 }, content: 'one\r\ntwo\r\n' })
    expect(await remote({ op: 'edit', path: file, display: file, edit: { oldString: 'two', newString: 'dos', replaceAll: false }, expected: undefined }, env))
      .toMatchObject({ before: 'one\ntwo\n', after: 'one\ndos\n' })
    expect(await remote({ op: 'list', path: dir, display: dir }, env)).toMatchObject([{ name: 'a.txt', info: { type: 'file', size: 10 } }])
    expect(await readFile(file, 'utf8')).toBe('one\r\ndos\r\n')
    // The streamed-read step lives in the same source, so the text rules travel with it. Its arrays come from the
    // other realm, so their bytes are compared rather than their identity.
    const step = await remote({ op: 'text', bytes: Uint8Array.of(0xe2), tail: new Uint8Array(0), offset: 0, final: false, display: file }, env) as {
      text: string
      tail: Uint8Array
    }
    expect([step.text, [...step.tail]]).toEqual(['', [0xe2]])
  })

  it.for([0o000, 0o600, 0o644, 0o751, 0o777] as const)('accepts creation mode %i without module scope', async (createMode, context) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'dsh-fs-mode-'))
    context.onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'output')
    await compile()(
      { op: 'write', path: file, display: file, content: 'x', options: { createMode }, basisMaxBytes: 0 },
      { fs, path, platform: process.platform, cwd: dir },
    )
    const info = await fs.stat(file)
    expect(info.size).toBe(1)
    if (process.platform !== 'win32') {
      const reference = path.join(dir, 'reference')
      await writeFile(reference, '', { mode: createMode })
      expect(info.mode & 0o777).toBe((await fs.stat(reference)).mode & 0o777)
    }
  })

  it.for(['local', 'daemon'])('rejects malformed write options before a %s write', async (host, context) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'dsh-fs-options-'))
    context.onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const run: RemoteFunction = host === 'local' ? fileOperation : compile()
    const env = { fs, path, platform: process.platform, cwd: dir }
    const file = path.join(dir, 'new.txt')
    const write = { op: 'write', path: file, display: file, content: 'new', basisMaxBytes: 0 } as const
    const invalidModes = [-1, 0o1000, 0o4755, 0.5, NaN, Infinity, '0644'].map(createMode => ({ createMode }))
    for (const options of [null, 0o600, {}, ...invalidModes, { createMode: 0o644, kind: 'createIfAbsent' }]) {
      // @ts-expect-error The worker can receive untyped requests from a plugin.
      await expect(run({ ...write, options }, env)).rejects.toMatchObject({
        code: 'FS_INVALID_ARGUMENT',
        message: `cannot write "${file}": set createMode to an integer from 0o000 through 0o777 and put the write guard in options.expected`,
      })
    }
    expect(await fs.readdir(dir)).toEqual([])
    await writeFile(file, 'original')
    const legacy = { ...write, expected: { kind: 'createIfAbsent' } } as const
    const mixed = { ...legacy, options: { createMode: 0o644 } } as const
    // @ts-expect-error A guard left at the top level must not turn into an unconditional write.
    await expect(run(mixed, env)).rejects.toMatchObject({ code: 'FS_INVALID_ARGUMENT' })
    for (const expected of [null, false, { version: 'v' }, { kind: 'other' }, { kind: 'replaceIfVersion' },
      { kind: 'createIfAbsent', version: 'v' }, { kind: 'replaceIfVersion', version: 'v', extra: 0 },
      { kind: 'replaceIfVersion', version: 1 }]) {
      // @ts-expect-error A malformed wire guard must never authorize a replacement.
      await expect(run({ ...write, options: { createMode: 0o644, expected } }, env)).rejects.toMatchObject({ code: 'FS_INVALID_ARGUMENT' })
    }
    expect(await readFile(file, 'utf8')).toBe('original')
  })

  it('reports a rule failure as a coded error without module scope', async (context) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'dsh-fs-operation-vm-'))
    context.onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const remote = compile()
    const env = { fs, path, platform: process.platform, cwd: dir }
    const file = path.join(dir, 'bin')
    await writeFile(file, Buffer.from([0x68, 0x00, 0x69]))
    await expect(remote({ op: 'read', path: file, display: file }, env)).rejects.toMatchObject({
      code: 'FS_NOT_TEXT', message: `cannot read "${file}": binary file`,
    })
  })

  it('reads a failure of the machine\'s fs, which comes from another realm, by its fields', async (context) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'dsh-fs-operation-vm-'))
    context.onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const remote = compile()
    const file = path.join(dir, 'a.txt')
    await writeFile(file, 'a')
    const removing = (failure: Error): FileOperationEnv =>
      ({ fs: { ...fs, rm: () => Promise.reject(failure) }, path, platform: process.platform, cwd: dir })
    const request: FileOperationRequest = { op: 'delete', path: file, display: file, expected: undefined, basisMaxBytes: 0 }
    // Neither message gains the `<name>: ` prefix that stringifying the error would add.
    const refusal = Object.assign(new Error(`cannot rm "${file}": file access denied under read-only mode`), { name: 'SandboxError', code: 'SANDBOX_DENIED' })
    await expect(remote(request, removing(refusal))).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED', message: refusal.message })
    const busy = Object.assign(new Error('resource busy'), { code: 'EBUSY' })
    await expect(remote(request, removing(busy))).rejects.toMatchObject({ code: 'FS_IO_ERROR', message: `cannot delete "${file}": resource busy` })
    expect(await readFile(file, 'utf8')).toBe('a')
  })
})
