/** Which of an environment's directories a Session can be granted and shown. */
import { rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { physicalDirectory, usableDirectories, within } from '../src/directories.ts'
import { cleanup, scratch } from './harness.ts'

afterEach(cleanup)

/** An inspector that knows the listed physical directories and maps the given aliases to their targets. */
const inspector = (present: readonly string[], aliases: Readonly<Record<string, string>> = {}) =>
  async (path: string): Promise<string | undefined> => aliases[path] ?? present.find(directory => directory === path)

describe('containment of physical paths', () => {
  it('holds for a directory itself and anything below it, and for nothing else', () => {
    expect(within('/code/shop', '/code/shop')).toBe(true)
    expect(within('/code/shop', '/code/shop/src/app')).toBe(true)
    expect(within('/code/shop', '/code')).toBe(false)
    expect(within('/code/shop', '/code/shop-api')).toBe(false)
    expect(within('/code/shop', '/docs/wiki')).toBe(false)
    expect(within('/code/shop', '/code/shop/..data')).toBe(true)
  })
})

describe('the usable directories of an environment', () => {
  const main = '/code/shop-web'
  const api = '/code/shop-api'
  const wiki = '/docs/wiki'

  it('keeps existing directories in listed order and leaves out a missing one', async () => {
    await expect(usableDirectories(inspector([api, wiki]), main, [wiki, '/gone', api])).resolves.toEqual([wiki, api])
    await expect(usableDirectories(inspector([]), main, [wiki, api])).resolves.toEqual([])
    await expect(usableDirectories(inspector([api]), main, [])).resolves.toEqual([])
  })

  it('leaves out a directory listed under a path that is not its physical one, a relative path, and a repeat', async () => {
    const present = [api, wiki]
    await expect(usableDirectories(inspector(present, { '/links/api': api }), main, ['/links/api', wiki, 'docs', wiki]))
      .resolves.toEqual([wiki])
  })

  it('leaves out the main folder and a directory inside it, whose files the workspace root already covers', async () => {
    const inside = `${main}/packages/ui`
    await expect(usableDirectories(inspector([main, inside, api]), main, [main, inside, api])).resolves.toEqual([api])
    // A Session without a starting directory has no main folder to compare with.
    await expect(usableDirectories(inspector([main, inside]), undefined, [inside])).resolves.toEqual([inside])
  })

  it('leaves out a directory that another listed directory contains, and keeps one that contains the main folder', async () => {
    const code = '/code'
    await expect(usableDirectories(inspector([code, api, wiki]), main, [api, code, wiki])).resolves.toEqual([code, wiki])
    // The outer directory is missing, so the inner one stands for itself.
    await expect(usableDirectories(inspector([api, wiki]), main, [api, code, wiki])).resolves.toEqual([api, wiki])
  })
})

describe('the physical directory a path names', () => {
  it('resolves an existing directory and a symlink to one, and nothing for a file or a missing path', async () => {
    const base = await scratch('real')
    const ctx = new Context()
    await ctx.plugin(LocalFileSystem, { cwd: base })
    try {
      const signal = new AbortController().signal
      const real = join(base, 'real')
      await symlink(real, join(base, 'alias'))
      await writeFile(join(base, 'file'), '')
      await expect(physicalDirectory(ctx.fs, real, signal)).resolves.toBe(real)
      await expect(physicalDirectory(ctx.fs, join(base, 'alias'), signal)).resolves.toBe(real)
      await expect(physicalDirectory(ctx.fs, join(base, 'file'), signal)).resolves.toBeUndefined()
      await expect(physicalDirectory(ctx.fs, join(base, 'missing'), signal)).resolves.toBeUndefined()
      await rm(real, { recursive: true })
      await expect(physicalDirectory(ctx.fs, real, signal)).resolves.toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
