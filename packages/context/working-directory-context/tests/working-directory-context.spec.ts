import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { renderContextSnapshot, renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import type { ExecHostPolicyService } from '@deepseek-ai/dsh-exec-host-policy'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as WorkingDirectoryContext from '@deepseek-ai/dsh-working-directory-context'

const line = (directory: string): string => `Current working directory: ${JSON.stringify(directory)}.`

async function fixture(includeRuntimeContext = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-working-directory-context-')))
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx, { systemPrompt: { includeRuntimeContext } })
    await ctx.plugin(LocalFileSystem, { cwd: root })
    await ctx.plugin(WorkingDirectory, {})
    const contextFiber = ctx.plugin(WorkingDirectoryContext)
    await contextFiber
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(brandString<SessionId>('directory-context'), {}, { cwd: root })
    return {
      ctx, root, agent, contextFiber,
      assemble: () => ctx.systemPrompt.assemble({ agent, scope: agent }),
      async [Symbol.asyncDispose]() {
        await ctx.fiber.dispose()
        await rm(root, { recursive: true, force: true })
      },
    }
  } catch (error) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

describe('working-directory runtime context', () => {
  it('still recovers a missing directory when the Host marks its context optional', async () => {
    await using f = await fixture()
    await f.contextFiber.dispose()
    await f.ctx.plugin(WorkingDirectoryContext, { required: false })
    const child = join(f.root, 'missing')
    await mkdir(child)
    await f.ctx.workingDirectory.set(f.agent, child)
    await rm(child, { recursive: true })
    expect((await f.assemble()).contexts).toEqual([])
    expect(f.ctx.workingDirectory.get(f.agent.session)).toBe(f.root)
  })

  it.each([false, true])('validates once with a scoped optional directory and includeRuntimeContext=%s', async (includeRuntimeContext) => {
    await using f = await fixture(includeRuntimeContext)
    let validations = 0
    f.ctx.on('working-directory/access', async (_request, next) => {
      validations++
      return next()
    })
    const override = f.agent.ctx.plugin(WorkingDirectoryContext, { required: false })
    await override
    const assembly = await f.assemble()
    const refreshed = f.ctx.systemPrompt.refreshContext(assembly, { scope: f.agent, agent: f.agent })
    for (const view of [assembly, refreshed]) {
      if (includeRuntimeContext) expect(renderContextSnapshot(view)).toContain(line(f.root))
      else expect(view.contexts).toEqual([])
    }
    expect(validations).toBe(1)
    await override.dispose()
    expect(renderContextSnapshot(await f.assemble())).toContain(line(f.root))
  })

  it('provides required user context instead of a system-prompt directory, including recovery during assembly', async () => {
    await using f = await fixture()
    const child = join(f.root, 'temporary')
    await mkdir(child)
    await f.ctx.workingDirectory.set(f.agent, child)
    await rm(child, { recursive: true })
    const assembly = await f.assemble()
    expect(renderContextSnapshot(assembly)).toContain(line(f.root))
    expect(renderPrompt(assembly)).not.toContain(f.root)
    expect(renderContextSnapshot(await f.ctx.systemPrompt.assemble())).toBe('')
  })

  it.each(['remove', 'replace'] as const)('retains required current-directory context after an assembly transform can %s it', async (change) => {
    await using f = await fixture()
    f.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const assembled = await next()
      return {
        ...assembled,
        contexts: change === 'remove' ? [] : [{ name: 'working-directory:current', text: 'outdated directory' }],
      }
    })
    const assembled = await f.assemble()
    expect(assembled.contexts).toEqual([{ name: 'working-directory:current', text: line(f.root), interpolate: false }])
    expect(renderPrompt(assembled)).not.toContain(f.root)
  })

  it.each([false, true])('renders variable-looking directory names literally after context removal is %s', async (removeContext) => {
    await using f = await fixture()
    const directory = join(f.root, '{{project}}-{{unknown}}-{{malformed-name}}')
    await mkdir(directory)
    f.ctx.systemPrompt.variable('project', () => 'wrong-directory')
    if (removeContext) {
      f.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => ({ ...await next(), contexts: [] }))
    }
    await f.ctx.workingDirectory.set(f.agent, directory)
    const assembly = await f.assemble()
    expect(renderContextSnapshot(assembly)).toContain(line(directory))
    expect(renderContextSnapshot(assembly)).not.toContain('wrong-directory')
  })

  it('names the committed directory to a Session restored from a log whose change notice could not be queued', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    await mkdir(child)
    const inject = vi.spyOn(f.agent, 'inject').mockImplementation(() => { throw new Error('inbox unavailable') })
    const warn = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => {})
    try {
      await f.ctx.workingDirectory.set(f.agent, child)
    } finally {
      inject.mockRestore()
      warn.mockRestore()
    }
    const data = await f.ctx.sessionData.create(
      brandString<SessionId>('notice-failure-restored'),
      { cwd: f.root },
      { seed: f.agent.session.snapshotEvents() },
    )
    const restored = await f.ctx.agents.createFromData(data)
    try {
      expect(renderContextSnapshot(await f.ctx.systemPrompt.assemble({ agent: restored.agent, scope: restored.agent })))
        .toContain(line(child))
    } finally {
      await restored.dispose()
    }
  })

  it('names the original project to a Session whose log holds a directory change an earlier release stored', async () => {
    await using f = await fixture()
    const stored = join(f.root, 'stored')
    await mkdir(stored)
    f.agent.session.append('working-directory/change', { cwd: stored })
    // The model's history still names the stored directory; the next request names the project.
    expect(renderContextSnapshot(await f.assemble())).toContain(line(f.root))
  })

  it.each([
    ['the selected host\'s directory while the model cannot switch hosts', false, true, '/srv/app'],
    ['the Session\'s directory while the model can switch hosts', true, true, undefined],
    ['the Session\'s directory while this machine is selected', false, false, undefined],
    ['the Session\'s directory without the exec-host-policy service', undefined, true, undefined],
  ] as const)('names %s', async (_name, canSwitch, select, hostDirectory) => {
    await using f = await fixture()
    if (canSwitch !== undefined) f.ctx.provide('execHostPolicy', { canSwitchHosts: () => canSwitch } satisfies Pick<ExecHostPolicyService, 'canSwitchHosts'>)
    if (select) f.agent.session.append('workspace-root/change', { cwd: f.root, host: { id: 'build', cwd: '/srv/app' } })
    // The entry restored after a transform that removes it names the same directory.
    f.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => ({ ...await next(), contexts: [] }))
    expect((await f.assemble()).contexts).toEqual([
      { name: 'working-directory:current', text: line(hostDirectory ?? f.root), interpolate: false },
    ])
  })

  it('removes the entry and stops validating the directory when the plugin is disposed', async () => {
    await using f = await fixture()
    expect((await f.assemble()).contexts.map(entry => entry.name)).toEqual(['working-directory:current'])
    await f.contextFiber.dispose()
    const ensure = vi.spyOn(f.ctx.workingDirectory, 'ensure')
    try {
      expect((await f.assemble()).contexts).toEqual([])
      expect(ensure).not.toHaveBeenCalled()
    } finally {
      ensure.mockRestore()
    }
  })

  it('fails an assembly during which the plugin is disposed', async () => {
    await using f = await fixture()
    f.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      await f.contextFiber.dispose()
      return next()
    })
    await expect(f.assemble()).rejects.toMatchObject({
      name: 'WorkingDirectoryError',
      code: 'WORKING_DIRECTORY_UNAVAILABLE',
      message: 'working-directory context disposed',
    })
  })
})
