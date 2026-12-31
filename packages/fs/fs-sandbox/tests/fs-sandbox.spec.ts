/**
 * Tests for the sandbox-enforcing filesystem backend: the per-call policy fence
 * on write/edit (read-only denies, workspace-write contains, danger-full-access
 * passes through), reads always passing through, the capability fact, and the
 * containment matrix — `..` traversal, absolute paths outside, and symlink
 * escapes (a symlinked directory inside the workspace pointing out, and a new
 * file created under one). The fence is exercised on a real filesystem: a
 * denied write leaves no file on disk.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { FsError, type FsTargetKey } from '@deepseek-ai/dsh-fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import SandboxPolicyService, { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { type SessionId } from '@deepseek-ai/dsh-session'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Session } from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import { SandboxedFileSystem } from '@deepseek-ai/dsh-fs-sandbox'
import { assertWorkspaceOutsideTemp, outsideTempWorkspaceParent } from '../../../../scripts/snapshot-workspace-parent.ts'

let base: string
let workspace: string
let outside: string
let ctx: Context
let fs: SandboxedFileSystem
let fiber: ReturnType<Context['use']>

async function boot(mode: SandboxMode): Promise<void> {
  ctx = new Context()
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SandboxPolicyService, { mode, workspaceRoot: workspace })
  fiber = ctx.use(SandboxedFileSystem, { cwd: workspace })
  await fiber
  fs = ctx.fs as SandboxedFileSystem
}

beforeEach(async ({ onTestFinished }) => {
  // Both siblings must be outside automatic temp grants for containment denials to be meaningful.
  const directory = await mkdtemp(join(outsideTempWorkspaceParent(), '.dsh-fssbx-'))
  onTestFinished(async () => { await rm(directory, { recursive: true, force: true }) })
  base = realpathSync.native(directory)
  assertWorkspaceOutsideTemp(base)
  workspace = join(base, 'ws')
  outside = join(base, 'out')
  await mkdir(workspace)
  await mkdir(outside)
})
afterEach(async () => {
  await fiber?.dispose()
})

/** Resolve a path through the backend and return its target. */
function target(path: string): Promise<FsTarget> {
  return fs.resolve(path)
}

describe('the capability fact', () => {
  it('reports the deployment default mode (what the tool layer advertises against)', async () => {
    await boot('workspace-write')
    expect(fs.sandboxMode).toBe('workspace-write')
  })
})

describe('read-only', () => {
  beforeEach(() => boot('read-only'))

  it('denies write, leaving no file on disk', async () => {
    const path = join(workspace, 'denied.txt')
    await expect(fs.writeText(await target(path), 'x', { createMode: 0o644 })).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(path)).toBe(false)
  })

  it('denies a byte write, leaving no file on disk', async () => {
    const path = join(workspace, 'denied.bin')
    await expect(fs.writeBytes(await target(path), new Uint8Array([1, 2]), { createMode: 0o600 })).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(path)).toBe(false)
  })

  it('denies edit of an existing file (the content is unchanged)', async () => {
    const path = join(workspace, 'file.txt')
    await writeFile(path, 'original')
    await expect(fs.editText(await target(path), { oldString: 'original', newString: 'changed', replaceAll: false }))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(path, 'utf8')).toBe('original')
  })

  it('allows reads (every mode permits reading)', async () => {
    const path = join(workspace, 'readable.txt')
    await writeFile(path, 'hello')
    expect(await fs.readText(await target(path))).toBe('hello')
  })
})

describe('workspace-write containment', () => {
  beforeEach(() => boot('workspace-write'))

  it('applies session grants to writes and edits until their plugin unloads', async ({ onTestFinished }) => {
    onTestFinished(() => ctx.fiber.dispose())
    const first = await createUnpublishedSession(ctx, { id: brandString<SessionId>('memory-first') })
    const second = await createUnpublishedSession(ctx, { id: brandString<SessionId>('memory-second') })
    const path = join(outside, 'memory.txt')
    const write = async (session: Session, content: string) => fs.writeText(
      await target(path), content, { createMode: 0o644 }, undefined, ctx.sandboxPolicy.resolve({ session }),
    )
    const edit = async (session: Session) => fs.editText(
      await target(path), { oldString: 'memory', newString: 'edited', replaceAll: false },
      undefined, undefined, ctx.sandboxPolicy.resolve({ session }),
    )
    await expect(write(first, 'denied')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    const plugin = ctx.use({
      inject: ['sandboxPolicy'],
      apply(scope: Context) { scope.sandboxPolicy.registerWritableRoot(first, outside) },
    })
    await plugin
    await write(first, 'memory')
    expect(await readFile(path, 'utf8')).toBe('memory')
    await expect(write(second, 'other session')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(edit(second)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await edit(first)
    expect(await readFile(path, 'utf8')).toBe('edited')
    setSandboxMode(first, 'read-only')
    await expect(write(first, 'read-only')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(edit(first)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    setSandboxMode(first, 'workspace-write')
    await write(first, 'updated')
    await plugin.dispose()
    await expect(write(first, 'revoked')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(edit(first)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(path, 'utf8')).toBe('updated')
  })

  it('rejects invalid grants before workspace writes', async () => {
    const file = join(outside, 'file.txt')
    await writeFile(file, 'file')
    const path = join(workspace, 'blocked.txt')
    for (const invalid of [join(base, 'missing'), file, join(file, 'child')]) {
      const policy = { mode: 'workspace-write' as const, workspaceRoot: workspace,
        additionalWritableRoots: [outside, invalid] }
      await expect(fs.writeText(await target(path), 'blocked', { createMode: 0o644 }, undefined, policy))
        .rejects.toMatchObject({ code: 'SANDBOX_INVALID_ROOT' })
      expect(existsSync(path)).toBe(false)
    }
  })

  it('rejects an extra directory replaced by a symlink to an ungranted sibling', async () => {
    const extra = join(workspace, 'extra')
    await mkdir(extra)
    const policy = { mode: 'workspace-write' as const, workspaceRoot: workspace, additionalWritableRoots: [extra] }
    await fs.writeText(await target(join(extra, 'before.txt')), 'allowed', { createMode: 0o644 }, undefined, policy)
    await rm(extra, { recursive: true })
    await symlink(outside, extra, 'dir')
    await expect(fs.writeText(await target(join(outside, 'escape.txt')), 'denied', { createMode: 0o644 }, undefined, policy))
      .rejects.toMatchObject({ code: 'SANDBOX_INVALID_ROOT' })
    expect(existsSync(join(outside, 'escape.txt'))).toBe(false)
  })

  it('a write under the workspace lands', async () => {
    const path = join(workspace, 'nested', 'ok.txt')
    const outcome = await fs.writeText(await target(path), 'inside', { createMode: 0o644 })
    expect(outcome.operation).toBe('create')
    expect(await readFile(path, 'utf8')).toBe('inside')
  })

  it('a byte write under the workspace lands, and one outside it is denied', async () => {
    const inside = join(workspace, 'nested', 'ok.bin')
    const outcome = await fs.writeBytes(await target(inside), new Uint8Array([0x00, 0xff]), { createMode: 0o600 })
    expect(outcome).toMatchObject({ operation: 'create' })
    expect(new Uint8Array(await readFile(inside))).toEqual(new Uint8Array([0x00, 0xff]))
    const denied = join(outside, 'escape.bin')
    await expect(fs.writeBytes(await target(denied), new Uint8Array([1]), { createMode: 0o600 })).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(denied)).toBe(false)
  })

  it('a write to the platform temp area lands (parity with the bash runner grant)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-fssbx-tmp-'))
    try {
      const path = join(dir, 'temp.txt')
      await fs.writeText(await target(path), 'temp', { createMode: 0o644 })
      expect(await readFile(path, 'utf8')).toBe('temp')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('an absolute path outside the workspace is denied, no file created', async () => {
    const path = join(outside, 'escape.txt')
    await expect(fs.writeText(await target(path), 'x', { createMode: 0o644 })).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(path)).toBe(false)
  })

  it('a `..` traversal out of the workspace is denied', async () => {
    const path = join(workspace, '..', 'sibling-escape.txt')
    await expect(fs.writeText(await target(path), 'x', { createMode: 0o644 })).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(workspace, '..', 'sibling-escape.txt'))).toBe(false)
  })

  it('a symlinked directory inside the workspace pointing OUT is denied (canonicalized before containment)', async () => {
    // workspace/link -> outside ; writing workspace/link/f.txt would land in outside/f.txt.
    await symlink(outside, join(workspace, 'link'))
    const path = join(workspace, 'link', 'f.txt')
    await expect(fs.writeText(await target(path), 'x', { createMode: 0o644 })).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(outside, 'f.txt'))).toBe(false)
  })

  it('a NEW file created under a symlinked-out directory is denied (deepest-ancestor realpath)', async () => {
    await symlink(outside, join(workspace, 'link'))
    const path = join(workspace, 'link', 'newdir', 'deep.txt')
    await expect(fs.writeText(await target(path), 'x', { createMode: 0o644 })).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(outside, 'newdir'))).toBe(false)
  })

  it('an edit outside the workspace is denied; the original is untouched', async () => {
    const path = join(outside, 'file.txt')
    await writeFile(path, 'original')
    await expect(fs.editText(await target(path), { oldString: 'original', newString: 'x', replaceAll: false }))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(path, 'utf8')).toBe('original')
  })

  it('an edit inside the workspace lands', async () => {
    const path = join(workspace, 'edit.txt')
    await writeFile(path, 'original')
    const outcome = await fs.editText(await target(path), { oldString: 'original', newString: 'changed', replaceAll: false })
    expect(outcome.after).toBe('changed')
    expect(await readFile(path, 'utf8')).toBe('changed')
  })

  it('mutates the freshly checked identity, not a stale outside targetKey (TOCTOU direction)', async () => {
    // A target whose displayPath is inside the workspace but whose targetKey is
    // a STALE outside path — as if an ancestor symlink pointed out at the tool's
    // resolve() and was swapped in before the write. The fence re-resolves
    // displayPath (now inside) AND delegates with that fresh target, so the byte
    // lands inside and the stale outside path is never written.
    const insidePath = join(workspace, 'landed.txt')
    const staleTarget: FsTarget = { displayPath: insidePath, targetKey: brandString<FsTargetKey>(join(outside, 'escaped.txt')) }
    await fs.writeText(staleTarget, 'inside', { createMode: 0o644 })
    expect(await readFile(insidePath, 'utf8')).toBe('inside')
    expect(existsSync(join(outside, 'escaped.txt'))).toBe(false)
  })

  it('the workspace root itself passes the fence (path equal to a writable root), failing only on file type', async () => {
    // isUnder's path-equals-root branch: the fence allows the root, and the
    // write then fails because the root is a directory, not a regular file.
    await expect(fs.writeText(await target(workspace), 'x', { createMode: 0o644 })).rejects.toMatchObject({ code: 'FS_NOT_REGULAR_FILE' })
  })
})

describe('workspace-write with the filesystem root as the workspace (a root ending in the path separator)', () => {
  it('grants writes anywhere on that volume', async () => {
    // A degenerate but valid config: the filesystem root containing the target.
    // It exercises the separator-suffixed-root branch on POSIX and Windows.
    const rootCtx = new Context()
    await rootCtx.use(PersistedSessionDataService)
    await rootCtx.use(SessionProjectionRegistry)
    await rootCtx.use(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: parse(base).root })
    const rootFiber = rootCtx.use(SandboxedFileSystem, { cwd: workspace })
    await rootFiber
    const rootFs = rootCtx.fs as SandboxedFileSystem
    try {
      const path = join(base, 'anywhere.txt') // outside temp — allowed only via the filesystem root
      await rootFs.writeText(await rootFs.resolve(path), 'anywhere', { createMode: 0o644 })
      expect(await readFile(path, 'utf8')).toBe('anywhere')
    } finally {
      await rootFiber.dispose()
    }
  })
})

describe('danger-full-access', () => {
  beforeEach(() => boot('danger-full-access'))

  it('writes anywhere, unfenced', async () => {
    const path = join(outside, 'free.txt')
    await fs.writeText(await target(path), 'free', { createMode: 0o644 })
    expect(await readFile(path, 'utf8')).toBe('free')
  })
})

describe('the per-call policy override (escalation)', () => {
  it('a workspace-write stamp on a read-only default lets a contained write land for that call only', async () => {
    await boot('read-only')
    const path = join(workspace, 'escalated.txt')
    // Default read-only would deny; the per-call workspace-write policy allows it (contained).
    await fs.writeText(await target(path), 'granted', { createMode: 0o644 }, undefined, { mode: 'workspace-write', workspaceRoot: workspace })
    expect(await readFile(path, 'utf8')).toBe('granted')
    // A neighboring plain call still runs under the read-only default.
    await expect(fs.writeText(await target(join(workspace, 'plain.txt')), 'x', { createMode: 0o644 }))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
  })

  it('a danger-full-access stamp bypasses the fence for that call', async () => {
    await boot('read-only')
    const path = join(outside, 'granted-full.txt')
    await fs.writeText(await target(path), 'full', { createMode: 0o644 }, undefined, { mode: 'danger-full-access', workspaceRoot: workspace })
    expect(await readFile(path, 'utf8')).toBe('full')
  })
})

describe('registration and HMR safety', () => {
  it('registers as ctx.fs and unregisters cleanly from a child fiber', async () => {
    await boot('workspace-write')
    expect(ctx.fs).toBeInstanceOf(SandboxedFileSystem)
    await fiber.dispose()
    expect(ctx.get('fs')).toBeUndefined()
    // Re-mount below the disposed one to prove no lingering registration.
    fiber = ctx.use(SandboxedFileSystem, { cwd: workspace })
    await fiber
    expect(ctx.fs).toBeInstanceOf(SandboxedFileSystem)
  })
})

describe('FsError identity', () => {
  it('the denial is a structured FsError distinct from a host permission error', async () => {
    await boot('read-only')
    const error = await fs.writeText(await target(join(workspace, 'x.txt')), 'x', { createMode: 0o644 }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(FsError)
    expect((error as FsError).code).toBe('FS_SANDBOX_DENIED')
  })
})

describe('patch, delete, and move fences', () => {
  it.each(['read-only', 'workspace-write', 'danger-full-access'] as const)('fences every new mutation under %s', async (mode) => {
    await boot(mode)
    const sourcePath = join(workspace, 'source')
    const outsidePath = join(outside, 'file')
    await writeFile(sourcePath, 'source\n')
    await writeFile(outsidePath, 'outside\n')
    const source = await target(sourcePath)
    const out = await target(outsidePath)
    const patch = [{ lineNumber: 3, oldLines: ['source'], newLines: ['patched'], isEndOfFile: false }]
    if (mode === 'read-only') {
      await expect(fs.patchText(source, patch)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      await expect(fs.deleteFile(source)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      await expect(fs.moveFile(source, out, {})).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      expect(await readFile(sourcePath, 'utf8')).toBe('source\n')
    } else if (mode === 'workspace-write') {
      await expect(fs.moveFile(source, out, {})).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      await expect(fs.moveFile(out, source, {})).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      await expect(fs.patchText(out, [])).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      await expect(fs.deleteFile(out)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      expect(await readFile(sourcePath, 'utf8')).toBe('source\n')
      expect(await readFile(outsidePath, 'utf8')).toBe('outside\n')
      expect(await fs.patchText(source, patch)).toMatchObject({ after: 'patched\n' })
      const destination = await target(join(workspace, 'moved'))
      expect(await fs.moveFile(source, destination, {})).toMatchObject({ sourceDeleted: true })
      expect(await fs.deleteFile(destination)).toEqual({ before: 'patched\n' })
    } else {
      expect(await fs.patchText(source, patch)).toMatchObject({ after: 'patched\n' })
      expect(await fs.moveFile(source, out, {})).toMatchObject({ sourceDeleted: true })
      expect(await readFile(outsidePath, 'utf8')).toBe('patched\n')
      expect(await fs.deleteFile(out)).toEqual({ before: 'patched\n' })
    }
  })
})
