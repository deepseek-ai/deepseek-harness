/** The `writeBytes` endpoint: exact bytes, version conflicts, refused targets, and the byte cap. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { failureOf, openWorkspace, signal, type Harness } from './harness.ts'

let harness: Harness

function local(name: string) {
  return { path: `${harness.workspace}/${name}` }
}

function base64(content: string | Uint8Array): string {
  return Buffer.from(content).toString('base64')
}

beforeEach(async () => {
  harness = await openWorkspace('dsh-workspace-files-write-')
})

afterEach(async () => {
  await harness.dispose()
})

describe('workspaceFiles.writeBytes', () => {
  it('replaces the expected version with the exact bytes and reports the new version', async () => {
    const file = join(harness.workspace, 'data.bin')
    await writeFile(file, 'old')
    const endpoint = harness.endpoint()
    const before = await endpoint.stat(harness.scope, local('data.bin'), signal())
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index)

    const written = await endpoint.writeBytes(
      harness.scope, local('data.bin'), base64(bytes), { expectedVersion: before.version }, signal(),
    )

    expect(written).toEqual({ ...await endpoint.stat(harness.scope, local('data.bin'), signal()), bytes: 256 })
    expect(written.version).not.toBe(before.version)
    expect(new Uint8Array(await readFile(file))).toEqual(bytes)
  })

  it('creates a file and its directories only when nothing exists at the path', async () => {
    const endpoint = harness.endpoint()
    const target = local('new/dir/empty.txt')

    expect(await endpoint.writeBytes(harness.scope, target, '', { expectedVersion: null }, signal())).toMatchObject({ bytes: 0 })
    expect(await failureOf(endpoint.writeBytes(harness.scope, target, base64('x'), { expectedVersion: null }, signal())))
      .toEqual({ code: 'workspace-file/conflict', details: target })
    expect(await readFile(target.path, 'utf8')).toBe('')
  })

  it('reports a conflict and keeps the disk when the file changed or disappeared', async () => {
    const file = join(harness.workspace, 'notes.ts')
    await writeFile(file, 'v1')
    const endpoint = harness.endpoint()
    const { version } = await endpoint.stat(harness.scope, local('notes.ts'), signal())
    const conflict = { code: 'workspace-file/conflict', details: local('notes.ts') }
    const write = () => endpoint.writeBytes(harness.scope, local('notes.ts'), base64('mine'), { expectedVersion: version }, signal())

    // The other writer finishes after this call has started but before the backend compares versions.
    const resolve = harness.ctx.fs.resolve.bind(harness.ctx.fs)
    vi.spyOn(harness.ctx.fs, 'resolve').mockImplementationOnce(async (...args) => {
      await writeFile(file, 'theirs')
      return resolve(...args)
    })
    expect(await failureOf(write())).toEqual(conflict)
    expect(await readFile(file, 'utf8')).toBe('theirs')

    await unlink(file)
    expect(await failureOf(write())).toEqual(conflict)
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['not base64!', 'YQ', 'YR==', '_-8=', ' YQ=='])('refuses %j instead of storing other bytes', async (data) => {
    const write = vi.spyOn(harness.ctx.fs, 'writeBytes')
    expect(await failureOf(harness.endpoint().writeBytes(
      harness.scope, local('new.txt'), data, { expectedVersion: null }, signal(),
    ))).toEqual({ code: 'gateway/bad-request', details: {} })
    expect(write).not.toHaveBeenCalled()
  })

  it('accepts content at maxFileBytes and refuses one byte more', async () => {
    const endpoint = harness.endpoint({ maxFileBytes: 8 })
    const target = local('capped.txt')
    const { version } = await endpoint.writeBytes(harness.scope, target, base64('12345678'), { expectedVersion: null }, signal())

    expect(await failureOf(endpoint.writeBytes(
      harness.scope, target, base64('123456789'), { expectedVersion: version }, signal(),
    ))).toEqual({ code: 'workspace-file/too-large', details: { ...target, limit: 8 } })
    expect(await readFile(target.path, 'utf8')).toBe('12345678')
  })

  it('refuses links and directories', async () => {
    await writeFile(join(harness.outside, 'outside.ts'), 'old')
    await symlink(join(harness.outside, 'outside.ts'), join(harness.workspace, 'link.ts'))
    await symlink(join(harness.workspace, 'missing.ts'), join(harness.workspace, 'dangling.ts'))
    await mkdir(join(harness.workspace, 'dir'))

    for (const [name, kind] of [['link.ts', 'symlink'], ['dangling.ts', 'symlink'], ['dir', 'directory']] as const) {
      expect(await failureOf(harness.endpoint().writeBytes(
        harness.scope, local(name), base64('x'), { expectedVersion: null }, signal(),
      ))).toEqual({ code: 'workspace-file/not-regular-file', details: { ...local(name), kind } })
    }
    expect(await readFile(join(harness.outside, 'outside.ts'), 'utf8')).toBe('old')
  })

  it('reaches files outside the workspace without the Session sandbox mode', async () => {
    const write = vi.spyOn(harness.ctx.fs, 'writeBytes')
    const target = { path: `${harness.outside}/new.ts` }
    await harness.endpoint().writeBytes(harness.scope, target, base64('x'), { expectedVersion: null }, signal())

    expect(await readFile(target.path, 'utf8')).toBe('x')
    expect(write.mock.calls[0]?.[4]).toEqual({ mode: 'danger-full-access', workspaceRoot: harness.scope.roots[0]?.rootDir })
  })

  it('reports a path below a regular file as missing and passes other failures through', async () => {
    await writeFile(join(harness.workspace, 'plain.ts'), 'plain')
    const endpoint = harness.endpoint()
    expect(await failureOf(endpoint.writeBytes(
      harness.scope, local('plain.ts/child.ts'), base64('x'), { expectedVersion: null }, signal(),
    ))).toEqual({ code: 'workspace-file/not-found', details: local('plain.ts/child.ts') })

    const failure = new Error('disk failure')
    vi.spyOn(harness.ctx.fs, 'writeBytes').mockRejectedValueOnce(failure)
    await expect(endpoint.writeBytes(harness.scope, local('new.ts'), base64('x'), { expectedVersion: null }, signal()))
      .rejects.toBe(failure)
  })

  it('writes nothing once the caller has cancelled', async () => {
    await expect(harness.endpoint().writeBytes(
      harness.scope, local('new.ts'), base64('x'), { expectedVersion: null }, AbortSignal.abort(new Error('cancelled')),
    )).rejects.toThrow()
    await expect(readFile(join(harness.workspace, 'new.ts'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
