/**
 * File-tool calls that target a non-local environment run through `ctx.environments` against a real in-process
 * daemon and never touch `ctx.fs`; without the service they fail as `ENVIRONMENT_UNAVAILABLE`.
 */
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import EnvironmentRegistry from '@deepseek-ai/dsh-environment'
import { FileSystem } from '@deepseek-ai/dsh-fs'
import * as FsPolicy from '@deepseek-ai/dsh-fs-observation-policy'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ApprovalService, { type ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import { buildHost, callIn, mountEnvironment } from './environment-daemon.ts'
import { sessionAgent } from './session-fixture.ts'

/** A mounted `ctx.fs` whose every operation fails, so any local access is visible. */
class RefusingFs extends FileSystem {
  private refuse(): never { throw new Error('ctx.fs must not be used by a non-local call') }
  override resolve(): never { return this.refuse() }
  override processPath(): never { return this.refuse() }
  override fileUrl(): never { return this.refuse() }
  override contains(): never { return this.refuse() }
  override stat(): never { return this.refuse() }
  override lstat(): never { return this.refuse() }
  override readText(): never { return this.refuse() }
  override streamText(): never { return this.refuse() }
  override readBytes(): never { return this.refuse() }
  override readByteRange(): never { return this.refuse() }
  override listDir(): never { return this.refuse() }
  override writeText(): never { return this.refuse() }
  override editText(): never { return this.refuse() }
  override patchText(): never { return this.refuse() }
  override deleteFile(): never { return this.refuse() }
  override moveFile(): never { return this.refuse() }
  override watch(): never { return this.refuse() }
}

/** A confining `ctx.fs` that also refuses every operation. */
class ConfiningRefusingFs extends RefusingFs {
  override get sandboxMode(): SandboxMode { return 'workspace-write' }
}

async function setup(options: {
  environments?: boolean
  confining?: boolean
  mode?: SandboxMode
  approval?: boolean
} = {}): Promise<Context> {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, '/local/project')
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  if (options.confining === true) await ctx.plugin(SandboxPolicyService, { mode: options.mode ?? 'workspace-write' })
  await ctx.plugin(options.confining === true ? ConfiningRefusingFs : RefusingFs)
  await ctx.plugin(FsPolicy)
  if (options.approval === true) await ctx.plugin(ApprovalService)
  await ctx.plugin(ToolFs)
  if (options.environments !== false) await mountEnvironment(ctx)
  return ctx
}

const agent = sessionAgent('/local/project')
let dir: string

beforeEach(async (context) => {
  // Only the directory this test created is removed.
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'dsh-tool-fs-environment-')))
  context.onTestFinished(() => rm(dir, { recursive: true, force: true }))
})

describe('file tools in a non-local environment', () => {
  it('declares environment support for the text file tools', async () => {
    const ctx = await setup()
    expect(['read', 'write', 'edit', 'apply_patch'].map(name => ctx.tools.get(name)?.environment)).toEqual(['bound', 'bound', 'bound', 'bound'])
  })

  it('writes, reads, and edits in the directory the target names, guarded by observations of that environment', async () => {
    const ctx = await setup()
    const target = { id: buildHost, cwd: dir }
    const written = await callIn(ctx, 'write', { file_path: 'a.txt', content: 'hello\n' }, target, agent)
    expect(written).toMatchObject({ isError: false, value: { path: path.join(dir, 'a.txt'), operation: 'create' } })
    const read = await callIn(ctx, 'read', { file_path: 'a.txt' }, target, agent)
    expect(read).toMatchObject({ isError: false, value: { path: path.join(dir, 'a.txt'), lines: [{ number: 1, text: 'hello' }] } })
    const edited = await callIn(ctx, 'edit', { file_path: 'a.txt', old_string: 'hello', new_string: 'bye' }, target, agent)
    expect(edited).toMatchObject({ isError: false, value: { before: 'hello\n', after: 'bye\n' } })
    expect(await readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('bye\n')

    await writeFile(path.join(dir, 'unread.txt'), 'x')
    const unread = await callIn(ctx, 'edit', { file_path: 'unread.txt', old_string: 'x', new_string: 'y' }, target, agent)
    expect(unread.error).toMatchObject({ info: { code: 'FS_NOT_OBSERVED' } })
  })

  it('defines the environment file functions when the service loads, not per call', async (context) => {
    const ctx = await setup()
    const define = vi.spyOn(EnvironmentRegistry.prototype, 'define')
    context.onTestFinished(() => { define.mockRestore() })
    await writeFile(path.join(dir, 'a.txt'), 'a')
    expect((await callIn(ctx, 'read', { file_path: 'a.txt' }, { id: buildHost, cwd: dir }, agent)).isError).toBe(false)
    expect((await callIn(ctx, 'write', { file_path: 'a.txt', content: 'b' }, { id: buildHost, cwd: dir }, agent)).isError).toBe(false)
    expect(define).not.toHaveBeenCalled()
  })

  it('fails as ENVIRONMENT_UNAVAILABLE after the environment service unloads', async () => {
    const ctx = await setup({ environments: false })
    const fiber = await mountEnvironment(ctx)
    expect((await callIn(ctx, 'write', { file_path: 'a.txt', content: 'a' }, { id: buildHost, cwd: dir }, agent)).isError).toBe(false)
    await fiber.dispose()
    const result = await callIn(ctx, 'read', { file_path: 'a.txt' }, { id: buildHost, cwd: dir }, agent)
    expect(result.error).toMatchObject({ info: { code: 'ENVIRONMENT_UNAVAILABLE' } })
  })

  it('resolves relative paths against the environment directory when the target names none', async () => {
    const ctx = await setup()
    const read = await callIn(ctx, 'read', { file_path: 'package.json', limit: 1 }, { id: buildHost }, agent)
    expect(read).toMatchObject({ isError: false, value: { path: path.join(process.cwd(), 'package.json') } })
  })

  it('applies a patch that adds, updates, moves, and deletes files', async () => {
    const ctx = await setup()
    const target = { id: buildHost, cwd: dir }
    await writeFile(path.join(dir, 'keep.txt'), 'one\r\ntwo\r\n')
    await writeFile(path.join(dir, 'old.txt'), 'moved\n')
    await writeFile(path.join(dir, 'gone.txt'), 'bye\n')
    for (const name of ['keep.txt', 'old.txt', 'gone.txt']) expect((await callIn(ctx, 'read', { file_path: name }, target, agent)).isError).toBe(false)
    const patch = [
      '*** Begin Patch',
      '*** Add File: sub/new.txt', '+created',
      '*** Update File: keep.txt', '@@', '-one', '+uno',
      '*** Update File: old.txt', '*** Move to: renamed.txt', '@@', '-moved', '+renamed',
      '*** Delete File: gone.txt',
      '*** End Patch',
    ].join('\n')
    const result = await callIn(ctx, 'apply_patch', { input: patch }, target, agent)
    expect(result).toMatchObject({ isError: false, value: { phase: 'commit', cancelled: false } })
    expect((await readdir(dir)).sort()).toEqual(['keep.txt', 'renamed.txt', 'sub'])
    expect(await readFile(path.join(dir, 'keep.txt'), 'utf8')).toBe('uno\r\ntwo\r\n')
    expect(await readFile(path.join(dir, 'renamed.txt'), 'utf8')).toBe('renamed\n')
    expect(await readFile(path.join(dir, 'sub', 'new.txt'), 'utf8')).toBe('created\n')
  })

  it('refuses a patch whose hunk does not match before changing any file', async () => {
    const ctx = await setup()
    await mkdir(path.join(dir, 'sub'))
    await writeFile(path.join(dir, 'sub', 'a.txt'), 'one\n')
    const patch = '*** Begin Patch\n*** Add File: b.txt\n+b\n*** Update File: sub/a.txt\n@@\n-zero\n+uno\n*** End Patch'
    const result = await callIn(ctx, 'apply_patch', { input: patch }, { id: buildHost, cwd: dir }, agent)
    expect(result).toMatchObject({ isError: true })
    expect((await readdir(dir)).sort()).toEqual(['sub'])
  })

  it('fails as ENVIRONMENT_UNAVAILABLE without an environment service', async () => {
    const ctx = await setup({ environments: false })
    for (const [name, args] of [
      ['read', { file_path: 'a.txt' }],
      ['write', { file_path: 'a.txt', content: 'x' }],
      ['edit', { file_path: 'a.txt', old_string: 'x', new_string: 'y' }],
      ['apply_patch', { input: '*** Begin Patch\n*** Delete File: a.txt\n*** End Patch' }],
    ] as const) {
      const result = await callIn(ctx, name, args, { id: buildHost, cwd: dir }, agent)
      expect(result.error, name).toMatchObject({ info: { name: 'EnvironmentUnavailableError', code: 'ENVIRONMENT_UNAVAILABLE' } })
    }
  })

  it('asks the escalation of an environment mutation on this host, naming the environment', async () => {
    // The mutation's policy travels with its runs; danger-full-access keeps every run here independent of the host's
    // sandbox mechanisms, and a Session narrowed to workspace-write leaves the escalation a wider mode to ask for.
    const ctx = await setup({ confining: true, mode: 'danger-full-access', approval: true })
    const target = { id: buildHost, cwd: dir }
    const asked: (string | undefined)[] = []
    let outcome: ApprovalOutcome = 'allowed-once'
    ctx.on('approval/request', ({ reason }) => {
      asked.push(reason)
      return Promise.resolve(outcome)
    })
    expect((await callIn(ctx, 'write', { file_path: 'a.txt', content: 'x', justification: ' ' }, target, agent)).isError).toBe(false)

    const narrowed = () => sessionAgent('/local/project', [{ type: 'sandbox/mode', data: { mode: 'workspace-write' } }])
    const escalation = { sandbox_permissions: 'danger-full-access', justification: 'needs access' }
    const granted = await callIn(ctx, 'write', { file_path: 'b.txt', content: 'x', ...escalation }, target, narrowed())
    expect(granted.isError, JSON.stringify(granted.content)).toBe(false)
    outcome = 'rejected'
    const rejected = await callIn(ctx, 'write', { file_path: 'c.txt', content: 'x', ...escalation }, target, narrowed())
    expect(rejected.error).toMatchObject({ info: { code: 'SANDBOX_ESCALATION_REJECTED' } })
    const reason = `escalate sandbox to danger-full-access on Build host in ${dir}: needs access`
    expect(asked).toEqual([reason, reason])

    const orphan = await callIn(ctx, 'write', { file_path: 'd.txt', content: 'x', justification: 'needs access' }, target, agent)
    expect(orphan.error).toMatchObject({ info: { code: 'SANDBOX_ESCALATION_INVALID_ARGUMENT' } })
    expect((await readdir(dir)).sort()).toEqual(['a.txt', 'b.txt'])
  })
})
