/** The `stat` endpoint: the same gates as `read`, answering identity and freshness without content. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FsVersion } from '@deepseek-ai/dsh-fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import { failureOf, openWorkspace, signal, type Harness } from './harness.ts'

let harness: Harness

beforeEach(async () => {
  harness = await openWorkspace('dsh-workspace-files-stat-')
})

afterEach(async () => {
  await harness.dispose()
})

describe('workspaceFiles.stat', () => {
  it('returns the absolute path, a version, and the byte size', async () => {
    const path = join(harness.workspace, 'notes.txt')
    await writeFile(path, 'hello\n', 'utf8')
    const result = await harness.endpoint().stat(harness.scope, { path }, signal())
    expect(result.absolutePath).toBe(harness.ctx.fs.processPath(await harness.ctx.fs.resolve(path)))
    expect(result.version.length).toBeGreaterThan(0)
    expect(result.bytes).toBe(6)
  })

  it('answers with the version a read of the same file reports, and a new one after a write', async () => {
    const path = join(harness.workspace, 'notes.txt')
    await writeFile(path, 'one\n', 'utf8')
    const endpoint = harness.endpoint()
    const before = await endpoint.stat(harness.scope, { path }, signal())
    const page = await endpoint.read(harness.scope, { path }, {}, signal())
    expect(page.version).toBe(before.version)
    await writeFile(path, 'one\ntwo\n', 'utf8')
    const after = await endpoint.stat(harness.scope, { path }, signal())
    expect(after.version).not.toBe(before.version)
    expect(after.bytes).toBe(8)
  })

  it('rejects under a signal the caller already aborted, before any path resolves', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(harness.endpoint().stat(harness.scope, { path: join(harness.workspace, 'notes.txt') }, controller.signal)).rejects.toThrow()
  })

  it('resolves the absolute file directly under the caller\'s signal', async () => {
    const path = join(harness.workspace, 'notes.txt')
    await writeFile(path, 'hello\n', 'utf8')
    const fs = harness.ctx.fs
    const original = fs.resolve.bind(fs)
    const spy = vi.spyOn(fs, 'resolve').mockImplementation((p, opts) => original(p, opts))
    const controller = new AbortController()
    await harness.endpoint().stat(harness.scope, { path }, controller.signal)
    expect(spy.mock.calls.map(([, opts]) => opts?.signal)).toEqual([controller.signal])
    spy.mockRestore()
  })

  it('omits bytes when the backend reports no size', async () => {
    const path = join(harness.workspace, 'notes.txt')
    await writeFile(path, 'hello\n', 'utf8')
    vi.spyOn(harness.ctx.fs, 'stat').mockResolvedValue({ version: brandString<FsVersion>('v-sizeless'), type: 'file' })
    const result = await harness.endpoint().stat(harness.scope, { path }, signal())
    expect(result).toEqual({ absolutePath: result.absolutePath, version: 'v-sizeless' })
  })

  it('accepts outside files and refuses relative paths, symlinks, directories, missing and empty paths', async () => {
    await writeFile(join(harness.outside, 'secret.txt'), 'no', 'utf8')
    await symlink(join(harness.outside, 'secret.txt'), join(harness.workspace, 'link.txt'))
    await mkdir(join(harness.workspace, 'src'))
    const endpoint = harness.endpoint()
    expect((await failureOf(endpoint.stat(harness.scope, { path: 'notes.txt' }, signal()))).code).toBe('gateway/bad-request')
    expect(await failureOf(endpoint.stat(harness.scope, { path: join(harness.workspace, 'link.txt') }, signal()))).toMatchObject({
      code: 'workspace-file/not-regular-file',
      details: { kind: 'symlink' },
    })
    expect((await failureOf(endpoint.stat(harness.scope, { path: join(harness.workspace, 'src') }, signal()))).details).toMatchObject({ kind: 'directory' })
    expect(await endpoint.stat(harness.scope, { path: join(harness.outside, 'secret.txt') }, signal())).toMatchObject({ bytes: 2 })
    expect((await failureOf(endpoint.stat(harness.scope, { path: join(harness.workspace, 'nope.txt') }, signal()))).code).toBe('workspace-file/not-found')
    expect((await failureOf(endpoint.stat(harness.scope, { path: '' }, signal()))).code).toBe('gateway/bad-request')
  })
})
