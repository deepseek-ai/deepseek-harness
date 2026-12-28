/** Real helper dispatch over private in-memory transport, without changing the Harness process cwd. */
import { readFile, stat, symlink, writeFile } from 'node:fs/promises'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SshFileSystem } from '@deepseek-ai/dsh-fs-ssh'
import { LocalSandboxProvider } from '@deepseek-ai/dsh-sandbox-local'
import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import { LocalSubprocessRuntime } from '@deepseek-ai/dsh-subprocess-local'
import { z } from 'zod'
import { createHelperHarness as helper } from './fixtures/helper.ts'
import { hunkSchema, moveOptionsSchema, moveResultSchema, deleteResultSchema, targetSchema, writeBytesResultSchema, writeResultSchema, editResultSchema, infoSchema, entriesSchema } from '../src/schemas.ts'


const policy = (workspaceRoot: string) => ({ mode: 'workspace-write', workspaceRoot })

describe.skipIf(process.platform === 'win32')('SSH helper runtime', () => {
  it('binds relative filesystem operations to the negotiated workspace without chdir', async () => {
    const before = process.cwd()
    const test = await helper(false)
    try {
      await expect(test.client.request('heartbeat', {}, z.null())).rejects.toThrow('not accepting')
      const facts = await test.hello()
      expect(facts.workspace).toBe(test.root)
      expect(process.cwd()).toBe(before)
      await expect(test.hello()).rejects.toThrow('already completed')
      await expect(test.client.request('unrecognized', {}, z.unknown())).rejects.toThrow('Unknown SSH helper operation')
      await test.client.request('heartbeat', {}, z.null())
      expect(await test.client.request('fs.resolve', { path: '.' }, targetSchema)).toMatchObject({ targetKey: test.root })
      await test.client.request('close', {}, z.null())
      await expect(test.client.request('fs.stat', {}, z.unknown())).rejects.toThrow('not accepting')
    } finally { await test.close() }
  })

  it('preserves guarded write/edit outcomes and filesystem error codes across RPC', async () => {
    const test = await helper()
    try {
      const target = await test.client.request('fs.resolve', { path: 'file.txt' }, targetSchema)
      const created = await test.client.request('fs.write', { target, content: 'first text', policy: policy(test.root), options: { createMode: 0o644, expected: { kind: 'createIfAbsent' } } }, writeResultSchema)
      expect(created).toMatchObject({ operation: 'create', before: null, after: 'first text' })
      await expect(test.client.request('fs.write', { target, content: 'stale', policy: policy(test.root), options: { createMode: 0o644, expected: { kind: 'replaceIfVersion', version: 'stale' } } }, writeResultSchema)).rejects.toMatchObject({ code: 'FS_STALE_VERSION' })
      const updated = await test.client.request('fs.write', { target, content: 'second text', policy: policy(test.root), options: { createMode: 0o644, expected: { kind: 'replaceIfVersion', version: created.version } } }, writeResultSchema)
      const edited = await test.client.request('fs.edit', { target, edit: { oldString: 'second', newString: 'third', replaceAll: false }, expected: { version: updated.version }, policy: policy(test.root) }, editResultSchema)
      expect(edited.after).toBe('third text')
      await test.client.request('fs.edit', { target, edit: { oldString: 'third', newString: 'fourth', replaceAll: false }, policy: policy(test.root) }, editResultSchema)
      expect(await test.client.request('fs.readText', { target }, z.string())).toBe('fourth text')
      await expect(test.client.request('fs.write', { target, content: 'denied', options: { createMode: 0o644 }, policy: { mode: 'read-only', workspaceRoot: test.root } }, writeResultSchema)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    } finally { await test.close() }
  })

  it('reports malformed SSH write requests as I/O failures before creating files', async () => {
    const test = await helper()
    try {
      const target = await test.client.request('fs.resolve', { path: 'private.txt' }, targetSchema)
      const binary = await test.client.request('fs.resolve', { path: 'shared.bin' }, targetSchema)
      const sandbox = policy(test.root)
      const write = { target, content: 'x', options: { createMode: 0o644 }, policy: sandbox }
      await expect(test.client.request('fs.write', { ...write, target: null }, writeResultSchema))
        .rejects.toMatchObject({ code: 'FS_IO_ERROR', message: 'cannot write: supply a valid SSH file target' })
      await expect(test.client.request('fs.writeBytes', { target: binary, data: '***', options: { createMode: 0o600 }, policy: sandbox }, writeBytesResultSchema))
        .rejects.toMatchObject({ code: 'FS_IO_ERROR', message: expect.stringContaining('invalid SSH write request at data') as string })
      for (const [field, payload] of [
        ['root', { ...write, extra: 1 }],
        ['content', { ...write, content: 1 }],
        ['policy', { ...write, policy: null }],
        ['policy', { ...write, policy: null, options: {} }],
      ] as const) {
        await expect(test.client.request('fs.write', payload, writeResultSchema)).rejects.toMatchObject({
          code: 'FS_IO_ERROR', message: expect.stringContaining(`invalid SSH write request at ${field}`) as string,
        })
      }
      await expect(stat(`${test.root}/private.txt`)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(stat(`${test.root}/shared.bin`)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { await test.close() }
  })

  it('reports the same invalid remote policy as an I/O failure for writes and edits', async () => {
    const test = await helper()
    onTestFinished(test.close)
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    ctx.provide('ssh', test.connection)
    ctx.provide('sandboxPolicy', { resolve: () => policy('relative') })
    await ctx.use(SshFileSystem)
    const target = await ctx.fs.resolve('file.txt')
    const failure = { name: 'FsError', code: 'FS_IO_ERROR' }
    await expect(ctx.fs.writeText(target, 'x', { createMode: 0o644 })).rejects.toMatchObject(failure)
    await expect(ctx.fs.editText(target, { oldString: 'x', newString: 'y', replaceAll: false })).rejects.toMatchObject(failure)
    await expect(stat(`${test.root}/file.txt`)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('applies the remote creation mode to text and bytes subject to the host umask', async () => {
    const test = await helper()
    try {
      const sandbox = policy(test.root)
      for (const createMode of [0o000, 0o600, 0o644, 0o777]) {
        const text = await test.client.request('fs.resolve', { path: `${createMode}.txt` }, targetSchema)
        const binary = await test.client.request('fs.resolve', { path: `${createMode}.bin` }, targetSchema)
        const options = { createMode }
        await test.client.request('fs.write', { target: text, content: 'x', options, policy: sandbox }, writeResultSchema)
        await test.client.request('fs.writeBytes', { target: binary, data: 'AA==', options, policy: sandbox }, writeBytesResultSchema)
        const reference = `${test.root}/${createMode}.reference`
        await writeFile(reference, '', { mode: createMode })
        const expectedMode = (await stat(reference)).mode & 0o777
        expect((await stat(`${test.root}/${createMode}.txt`)).mode & 0o777).toBe(expectedMode)
        expect((await stat(`${test.root}/${createMode}.bin`)).mode & 0o777).toBe(expectedMode)
      }
    } finally { await test.close() }
  })

  it('writes exact bytes and refuses one above its frame budget', async () => {
    const test = await helper()
    try {
      const target = await test.client.request('fs.resolve', { path: 'blob.bin' }, targetSchema)
      const data = Buffer.from([0x00, 0xff, 0x0a, 0x89])
      const created = await test.client.request('fs.writeBytes', {
        target, data: data.toString('base64'), policy: policy(test.root), options: { createMode: 0o600, expected: { kind: 'createIfAbsent' } },
      }, writeBytesResultSchema)
      expect(created).toMatchObject({ operation: 'create' })
      expect(await readFile(`${test.root}/blob.bin`)).toEqual(data)
      await expect(test.client.request('fs.writeBytes', {
        target, data: data.toString('base64'), options: { createMode: 0o600 }, policy: { mode: 'read-only', workspaceRoot: test.root },
      }, writeBytesResultSchema)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      // One byte past the helper's 8 MiB limit for a single byte write.
      const oversized = Buffer.alloc(8 * 1024 * 1024 + 1, 0x41).toString('base64')
      await expect(test.client.request('fs.writeBytes', {
        target, data: oversized, options: { createMode: 0o600 }, policy: policy(test.root),
      }, writeBytesResultSchema)).rejects.toMatchObject({ code: 'FS_TOO_LARGE' })
    } finally { await test.close() }
  })

  it('returns metadata, byte ranges and canonical symlink observations', async () => {
    const test = await helper()
    try {
      await writeFile(`${test.root}/bytes`, 'abcdef')
      await symlink(`${test.root}/bytes`, `${test.root}/link`)
      const target = await test.client.request('fs.resolve', { path: 'link', cwd: test.root }, targetSchema)
      expect(target.targetKey).toBe(`${test.root}/bytes`)
      expect(await test.client.request('fs.lstat', { path: 'link', cwd: test.root }, z.unknown())).toMatchObject({ type: 'symlink' })
      expect(await test.client.request('fs.lstat', { path: 'absent' }, z.null())).toBeNull()
      expect(await test.client.request('fs.stat', { target }, infoSchema)).toMatchObject({ type: 'file', size: 6 })
      const missing = await test.client.request('fs.resolve', { path: 'absent' }, targetSchema)
      expect(await test.client.request('fs.stat', { target: missing }, z.null())).toBeNull()
      expect(Buffer.from(await test.client.request('fs.readBytes', { target, maxBytes: 16 }, z.string()), 'base64').toString()).toBe('abcdef')
      expect(Buffer.from(await test.client.request('fs.readRange', { target, offset: 1, length: 3 }, z.string()), 'base64').toString()).toBe('bcd')
      const directory = await test.client.request('fs.resolve', { path: '.' }, targetSchema)
      expect((await test.client.request('fs.list', { target: directory }, entriesSchema)).map(entry => entry.name)).toContain('bytes')
      await expect(test.client.request('fs.readRange', { target, offset: -1, length: 3 }, z.string())).rejects.toThrow()
    } finally { await test.close() }
  })

  it('closes remote text iterators after completion and explicit early return', async () => {
    const test = await helper()
    try {
      await writeFile(`${test.root}/text`, 'streamed')
      const target = await test.client.request('fs.resolve', { path: 'text' }, targetSchema)
      const nextSchema = z.object({ done: z.boolean(), value: z.string() })
      const id = await test.client.request('fs.stream', { target }, z.string())
      expect(await test.client.request('fs.next', { id }, nextSchema)).toEqual({ done: false, value: 'streamed' })
      let next = await test.client.request('fs.next', { id }, nextSchema)
      while (!next.done) {
        expect(next.value).toBe('')
        next = await test.client.request('fs.next', { id }, nextSchema)
      }
      expect(next.value).toBe('')
      await expect(test.client.request('fs.next', { id }, nextSchema)).rejects.toThrow('Unknown SSH text stream')
      const early = await test.client.request('fs.stream', { target }, z.string())
      await test.client.request('fs.streamClose', { id: early }, z.null())
      await expect(test.client.request('fs.next', { id: early }, nextSchema)).rejects.toThrow('Unknown SSH text stream')
    } finally { await test.close() }
  })

  it('refuses unconfined sandbox requests and resolves executables in the helper world', async () => {
    const test = await helper()
    const confine = vi.spyOn(LocalSandboxProvider.prototype, 'confine').mockImplementation(async argv => ({
      argv: ['confined', ...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [],
    }))
    const resolveExecutable = vi.spyOn(LocalSubprocessRuntime.prototype, 'resolveExecutable')
    const describe = vi.spyOn(LocalSandboxProvider.prototype, 'describe').mockResolvedValue({ runner: 'seatbelt', enforcement: 'full' })
    try {
      await expect(test.client.request('sandbox', { argv: ['true'], policy: { mode: 'danger-full-access', workspaceRoot: test.root } }, z.unknown())).rejects.toThrow('does not need')
      expect(await test.client.request('executable', { command: process.execPath, env: { REMOVED: null } }, z.string())).toBe(process.execPath)
      expect(await test.client.request('executable', { command: process.execPath }, z.string())).toBe(process.execPath)
      expect(await test.client.request('terminal.environment', {}, z.unknown())).toMatchObject({ platform: 'posix' })
      await expect(test.client.request('executable', { command: `${test.root}/absent` }, z.string())).rejects.toMatchObject({ code: 'SUBPROCESS_EXECUTABLE_NOT_FOUND' })
      await expect(test.client.request('executable', { command: './relative' }, z.string())).rejects.toThrow('relative')
      const missing = Object.assign(new Error('absent module copy'), { name: 'SubprocessExecutableNotFoundError' })
      expect(missing).not.toBeInstanceOf(SubprocessExecutableNotFoundError)
      resolveExecutable.mockRejectedValueOnce(missing)
      await expect(test.client.request('executable', { command: 'foreign-missing' }, z.string()))
        .rejects.toMatchObject({ code: 'SUBPROCESS_EXECUTABLE_NOT_FOUND', message: 'absent module copy' })
      const factsSchema = z.looseObject({
        argv: z.array(z.string()),
        enforcement: z.enum(['full', 'partial']),
        backend: z.looseObject({ runner: z.string(), enforcement: z.enum(['full', 'partial']) }).nullable(),
      })
      const wrapped = await test.client.request('sandbox', { argv: ['true'], policy: policy(test.root) }, factsSchema)
      expect(wrapped.argv).toEqual(['confined', 'true'])
      expect(wrapped.backend).toEqual({ runner: 'seatbelt', enforcement: 'full' })
      expect(confine).toHaveBeenCalledWith(['true'], policy(test.root), expect.any(AbortSignal))
      expect(describe).toHaveBeenCalledWith(expect.any(AbortSignal))
      describe.mockResolvedValueOnce(undefined)
      expect((await test.client.request('sandbox', { argv: ['true'], policy: policy(test.root) }, factsSchema)).backend).toBeNull()
      describe.mockRejectedValueOnce(new Error('description unavailable'))
      expect((await test.client.request('sandbox', { argv: ['true'], policy: policy(test.root) }, factsSchema)).backend).toBeNull()
    } finally { resolveExecutable.mockRestore(); confine.mockRestore(); describe.mockRestore(); await test.close() }
  })
})

describe.skipIf(process.platform === 'win32')('guarded patch helper dispatch', () => {
  it.each([false, true])('executes patch, move, and delete with guards %s through the sandbox provider', async (guarded) => {
    const test = await helper()
    try {
      await writeFile(`${test.root}/a`, 'old\r\n')
      const target = await test.client.request('fs.resolve', { path: 'a' }, targetSchema)
      const destination = await test.client.request('fs.resolve', { path: 'b' }, targetSchema)
      const info = await test.client.request('fs.stat', { target }, infoSchema)
      const hunks = [{ lineNumber: 3, oldLines: ['old'], newLines: ['new'], isEndOfFile: false }]
      const patched = await test.client.request('fs.patch', { target, hunks, expected: guarded ? { version: info.version } : undefined, policy: policy(test.root) }, editResultSchema)
      expect(patched).toMatchObject({ before: 'old\n', after: 'new\n' })
      expect(await readFile(`${test.root}/a`, 'utf8')).toBe('new\r\n')
      const options = guarded ? { hunks: [{ ...hunks[0], context: 'new', oldLines: [], newLines: ['tail'] }], expectedSource: { version: patched.version }, expectedDestination: { kind: 'createIfAbsent' } } : {}
      const moved = await test.client.request('fs.move', { source: target, destination, options, policy: policy(test.root) }, moveResultSchema)
      expect(moved).toMatchObject({ sourceBefore: 'new\n', sourceDeleted: true, destination: { operation: 'create', before: null, after: guarded ? 'new\ntail\n' : 'new\n' } })
      await expect(readFile(`${test.root}/a`)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(`${test.root}/b`, 'utf8')).toBe(guarded ? 'new\r\ntail\r\n' : 'new\r\n')
      expect(await test.client.request('fs.delete', { target: destination, expected: guarded ? { version: moved.destination.version } : undefined, policy: policy(test.root) }, deleteResultSchema)).toEqual({ before: guarded ? 'new\ntail\n' : 'new\n' })
      await expect(readFile(`${test.root}/b`)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { await test.close() }
  })

  it('rejects malformed hunks and read-only mutations without changing source bytes', async () => {
    const test = await helper()
    try {
      await writeFile(`${test.root}/a`, 'old')
      const target = await test.client.request('fs.resolve', { path: 'a' }, targetSchema)
      await expect(test.client.request('fs.patch', { target, hunks: [{ lineNumber: 0 }], policy: policy(test.root) }, editResultSchema)).rejects.toThrow()
      const denied = { mode: 'read-only', workspaceRoot: test.root }
      for (const [method, params] of [
        ['fs.patch', { target, hunks: [], policy: denied }],
        ['fs.delete', { target, policy: denied }],
        ['fs.move', { source: target, destination: target, options: {}, policy: denied }],
      ] as const) await expect(test.client.request(method, params, z.unknown())).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      expect(await readFile(`${test.root}/a`, 'utf8')).toBe('old')
    } finally { await test.close() }
  })
})

it.each([
  { lineNumber: 0 }, { lineNumber: 1.5 }, { context: 1 }, { oldLines: [1] }, { newLines: [false] },
  { isEndOfFile: 'true' }, { extra: true },
])('rejects invalid hunk fields %j', (fields) => {
  const valid = { lineNumber: 3, oldLines: ['old'], newLines: ['new'], isEndOfFile: false }
  expect(hunkSchema.safeParse({ ...valid, ...fields }).success).toBe(false)
  expect(moveOptionsSchema.safeParse({ hunks: [{ ...valid, ...fields }] }).success).toBe(false)
})
