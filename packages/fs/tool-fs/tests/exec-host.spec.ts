/**
 * File-tool calls that target a non-local execution host run through `ctx.execHosts` against a real in-process
 * daemon and never touch `ctx.fs`; without the service they fail as `HOST_UNAVAILABLE`.
 */
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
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
import { buildHost, callIn, mountExecHost } from './exec-host-daemon.ts'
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
  execHosts?: boolean
  confining?: boolean
  mode?: SandboxMode
  approval?: boolean
  readStreamMinSize?: number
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
  await ctx.plugin(ToolFs, options.readStreamMinSize === undefined ? {} : { readStreamMinSize: options.readStreamMinSize })
  if (options.execHosts !== false) await mountExecHost(ctx)
  return ctx
}

const agent = sessionAgent('/local/project')
let dir: string

beforeEach(async (context) => {
  // Only the directory this test created is removed.
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'dsh-tool-fs-exec-host-')))
  context.onTestFinished(() => rm(dir, { recursive: true, force: true }))
})

describe('file tools on a non-local exec host', () => {
  it('declares host support for the text file tools', async () => {
    const ctx = await setup()
    expect(['read', 'write', 'edit', 'apply_patch'].map(name => ctx.tools.get(name)?.host)).toEqual(['bound', 'bound', 'bound', 'bound'])
  })

  it('writes, reads, and edits in the directory the target names, guarded by observations of that exec host', async () => {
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

  it('defines the exec-host file functions when the service loads, not per call', async (context) => {
    const ctx = await setup()
    const define = vi.spyOn(ExecHostRegistry.prototype, 'define')
    context.onTestFinished(() => { define.mockRestore() })
    await writeFile(path.join(dir, 'a.txt'), 'a')
    expect((await callIn(ctx, 'read', { file_path: 'a.txt' }, { id: buildHost, cwd: dir }, agent)).isError).toBe(false)
    expect((await callIn(ctx, 'write', { file_path: 'a.txt', content: 'b' }, { id: buildHost, cwd: dir }, agent)).isError).toBe(false)
    expect(define).not.toHaveBeenCalled()
  })

  it('fails as HOST_UNAVAILABLE after the exec-host service unloads', async () => {
    const ctx = await setup({ execHosts: false })
    const fiber = await mountExecHost(ctx)
    expect((await callIn(ctx, 'write', { file_path: 'a.txt', content: 'a' }, { id: buildHost, cwd: dir }, agent)).isError).toBe(false)
    await fiber.dispose()
    const result = await callIn(ctx, 'read', { file_path: 'a.txt' }, { id: buildHost, cwd: dir }, agent)
    expect(result.error).toMatchObject({ info: { code: 'HOST_UNAVAILABLE' } })
  })

  it('resolves relative paths against the exec-host directory when the target names none', async () => {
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

  it('fails as HOST_UNAVAILABLE without an exec-host service', async () => {
    const ctx = await setup({ execHosts: false })
    for (const [name, args] of [
      ['read', { file_path: 'a.txt' }],
      ['write', { file_path: 'a.txt', content: 'x' }],
      ['edit', { file_path: 'a.txt', old_string: 'x', new_string: 'y' }],
      ['apply_patch', { input: '*** Begin Patch\n*** Delete File: a.txt\n*** End Patch' }],
    ] as const) {
      const result = await callIn(ctx, name, args, { id: buildHost, cwd: dir }, agent)
      expect(result.error, name).toMatchObject({ info: { name: 'HostUnavailableError', code: 'HOST_UNAVAILABLE' } })
    }
  })

  it('asks the escalation of an exec-host mutation on this host, naming the exec host', async () => {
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

  it('reads an exec-host file in one RPC, emits observations, and falls back to streaming at streamMinSize', async (context) => {
    const ops: string[] = []
    let restore: (() => void) | undefined
    const wrapDefine = (): void => {
      const spy = vi.spyOn(ExecHostRegistry.prototype, 'define').mockImplementation(function (this: ExecHostRegistry, fn, opts) {
        spy.mockRestore()
        const runner = this.define(fn, opts)
        wrapDefine()
        return (handle, args, call) => {
          ops.push((args as { op: string }).op)
          return runner(handle, args, call)
        }
      })
      restore = () => { spy.mockRestore() }
    }
    wrapDefine()
    context.onTestFinished(() => { restore?.() })

    const ctx = await setup({ readStreamMinSize: 8 })
    const observed: Array<{ displayPath: string; kind: string; version?: string }> = []
    ctx.on('fs/observed', (target, observation) => {
      observed.push({
        displayPath: target.displayPath,
        kind: observation.kind,
        ...observation.kind === 'present' ? { version: observation.version } : {},
      })
    })

    const target = { id: buildHost, cwd: dir }
    await writeFile(path.join(dir, 'small.txt'), 'hi\n')
    await writeFile(path.join(dir, 'large.txt'), '0123456789\n')
    await mkdir(path.join(dir, 'sub'))

    const small = await callIn(ctx, 'read', { file_path: 'small.txt' }, target, agent)
    expect(small).toMatchObject({ isError: false, value: { path: path.join(dir, 'small.txt'), lines: [{ number: 1, text: 'hi' }] } })
    expect(ops).toEqual(['readRegular'])
    expect(observed).toEqual([{ displayPath: path.join(dir, 'small.txt'), kind: 'present', version: expect.any(String) as string }])

    ops.length = 0
    observed.length = 0
    const missing = await callIn(ctx, 'read', { file_path: 'missing.txt' }, target, agent)
    expect(missing.error).toMatchObject({ info: { code: 'FS_NOT_FOUND' } })
    expect(ops).toEqual(['readRegular'])
    expect(observed).toEqual([{ displayPath: path.join(dir, 'missing.txt'), kind: 'absent' }])

    ops.length = 0
    observed.length = 0
    const notFile = await callIn(ctx, 'read', { file_path: 'sub' }, target, agent)
    expect(notFile.error).toMatchObject({ info: { code: 'FS_NOT_REGULAR_FILE' } })
    expect(ops).toEqual(['readRegular'])
    expect(observed).toEqual([])

    ops.length = 0
    observed.length = 0
    const large = await callIn(ctx, 'read', { file_path: 'large.txt' }, target, agent)
    expect(large).toMatchObject({ isError: false, value: { path: path.join(dir, 'large.txt'), lines: [{ number: 1, text: '0123456789' }] } })
    expect(ops).toEqual(['readRegular', 'byteRange'])
    expect(observed).toEqual([{ displayPath: path.join(dir, 'large.txt'), kind: 'present', version: expect.any(String) as string }])
  })
})
