/** Isolated real-provider fixtures for patch reports and observation state. */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context, type Component } from '@deepseek-ai/cordis'
import { provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { FsVersion } from '@deepseek-ai/dsh-fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { FsObservation } from '@deepseek-ai/dsh-fs'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { SandboxedFileSystem } from '@deepseek-ai/dsh-fs-sandbox'
import * as FsPolicy from '@deepseek-ai/dsh-fs-observation-policy'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as PtcToolRegistry from '@deepseek-ai/dsh-tool-registry-ptc'
import type { ToolExecution, ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import { onTestFinished, vi } from 'vitest'
import * as ToolFs from '../../src/index.ts'
import { executePatch } from '../../src/patch/index.ts'
import { CallFileSelection, localFiles } from '../../src/exec-host.ts'
import type { PatchOperationRecord } from '../../src/patch/types.ts'
import { FsSandboxController } from '../../src/sandbox.ts'

export const patch = (...operations: string[]) => ['*** Begin Patch', ...operations, '*** End Patch'].join('\n')
export const add = (path: string, content = 'new') => `*** Add File: ${path}\n+${content}`
export const update = (path: string, before = 'old', after = 'new') => `*** Update File: ${path}\n@@\n-${before}\n+${after}`
export const remove = (path: string) => `*** Delete File: ${path}`
export const move = (source: string, destination: string, before = 'old', after = 'new') =>
  `*** Update File: ${source}\n*** Move to: ${destination}\n@@\n-${before}\n+${after}`

/** `ptcRuntime` is the runtime plugin the PTC registry (`toolMode: 'ptc'`) waits for. */
export async function setup(options: { policy?: boolean; mode?: SandboxMode; provider?: typeof LocalFileSystem; applyPatch?: boolean; toolMode?: 'native' | 'ptc'; ptcRuntime?: Component } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-patch-executor-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const workspace = join(root, 'workspace')
  const providerRoot = join(root, 'provider')
  await mkdir(workspace)
  await mkdir(providerRoot)
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  onTestFinished(() => { vi.restoreAllMocks() })
  provideWorkingDirectoryFixture(ctx, workspace)
  await ctx.use(PersistedSessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  const registry = ctx.use((options.toolMode ?? 'native') === 'ptc' ? PtcToolRegistry : NativeToolRegistry)
  if (options.ptcRuntime !== undefined) await ctx.use(options.ptcRuntime)
  await registry
  if (options.mode !== undefined) {
    await ctx.use(SandboxPolicyService, { mode: options.mode })
    await ctx.use(SandboxedFileSystem, { cwd: providerRoot })
  } else await ctx.use(options.provider ?? LocalFileSystem, { cwd: providerRoot })
  if (options.policy !== false) await ctx.use(FsPolicy)
  const toolFiber = ctx.use(ToolFs, { applyPatch: options.applyPatch ?? true })
  await toolFiber
  const fs = ctx.fs as LocalFileSystem
  const controller = new AbortController()
  const exec: ToolExecution = {
    signal: controller.signal, callId: brandString<ToolCallId>('patch-test'), rootCallId: brandString<ToolCallId>('patch-test'),
    token: Symbol('patch-test') as ToolExecutionToken, name: 'apply_patch', arguments: {},
    // Only the session header and owner identity are consumed by these services.
    agent: { session: { header: { cwd: workspace } } } as never,
  }
  const selection = new CallFileSelection(ctx)
  const sandbox = new FsSandboxController(ctx, selection)
  const policy = options.mode === undefined ? undefined : { mode: options.mode, workspaceRoot: workspace }
  const observations: { path: string; observation: FsObservation }[] = []
  ctx.on('fs/observed', (target, observation) => { observations.push({ path: target.displayPath, observation }) })
  const target = (name: string) => fs.resolve(name, { cwd: workspace })
  const file = async (name: string, text: string, observed = true) => {
    await writeFile(resolve(workspace, name), text)
    const resolved = await target(name)
    if (observed) {
      const info = await fs.stat(resolved)
      if (!info) throw new Error('Fixture file missing')
      ctx.emit('fs/observed', resolved, { kind: 'present', version: info.version }, exec)
    }
    observations.length = 0
    return resolved
  }
  const absent = async (name: string) => {
    ctx.emit('fs/observed', await target(name), { kind: 'absent' }, exec)
    observations.length = 0
  }
  const record = (
    kind: PatchOperationRecord['kind'], name: string, index = 0, patchLine = 2, destination?: string,
  ): PatchOperationRecord => ({
    kind, path: resolve(workspace, name), index, patchLine,
    ...(destination === undefined ? {} : { destination: resolve(workspace, destination) }),
  })
  const run = async (text: string) => executePatch(ctx, await localFiles(ctx, exec), sandbox, exec, { patch: text, policy })
  const bytes = (name: string) => readFile(resolve(workspace, name), 'utf8')
  const editIntent = async (name: string) => ctx.waterfall('fs/edit-intent', await target(name), exec, () => undefined)
  const version = async (name: string) => (await fs.stat(await target(name)))?.version ?? brandString<FsVersion>('missing-fixture')
  return { ctx, fs, toolFiber, workspace, controller, exec, sandbox, policy, observations,
    target, file, absent, record, run, bytes, editIntent, version }
}
