/**
 * Tests for the sandbox-policy home: the deployment default (mode +
 * workspaceRoot) the service exposes, and the per-session `sandbox/mode`
 * override kit (fold + write path) every enforcing capability reads.
 */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session-store'
import SandboxPolicyService, { SANDBOX_MODES, setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { checkpointRowsOf, createDetachedSession, createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderContextSnapshot, renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import type { ExecHostPolicyService } from '@deepseek-ai/dsh-exec-host-policy'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import { brandString } from '@deepseek-ai/dsh-brand'

async function mounted(config: { mode?: 'read-only' | 'workspace-write' | 'danger-full-access'; workspaceRoot?: string; additionalWritableRoots?: string[] } = {}) {
  const ctx = new Context()
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicyService, config)
  return ctx
}

let fixtureCtx: Context
beforeEach(async () => {
  fixtureCtx = new Context()
  await fixtureCtx.plugin(MemorySessionDataService)
})
afterEach(async () => {
  await fixtureCtx.fiber.dispose()
})

async function session(ctx: Context, id: string, cwd?: string): Promise<Session> {
  const sessionId = brandString<SessionId>(id)
  return createUnpublishedSession(ctx, {
    id: sessionId,
    header: {
      version: SESSION_FORMAT_VERSION,
      id: sessionId,
      createdAt: 0,
      isSeeded: false,
      ...cwd === undefined ? {} : { cwd },
    },
  })
}

function agentFor(activeSession: SessionInterface): Agent {
  return { session: activeSession } as Agent
}

async function policyContext(ctx: Context, activeSession: Session): Promise<string | undefined> {
  return (await ctx.systemPrompt.assemble({ agent: agentFor(activeSession) }))
    .contexts.find(context => context.name === 'sandbox:policy')?.text
}

describe('SandboxPolicyService', () => {
  it('defaults to read-only under the process cwd', async () => {
    const ctx = await mounted()
    expect(ctx.sandboxPolicy.defaultMode).toBe('read-only')
    expect(ctx.sandboxPolicy.workspaceRoot).toBe(resolve(process.cwd()))
  })

  it('preserves an absolute execution-world root without host path normalization', async () => {
    const ctx = await mounted({ mode: 'workspace-write', workspaceRoot: '/ws/../ws/./sub' })
    expect(ctx.sandboxPolicy.defaultMode).toBe('workspace-write')
    expect(ctx.sandboxPolicy.workspaceRoot).toBe('/ws/../ws/./sub')
  })

  it.each(['relative/workspace', '/invalid\0root'])('rejects an invalid deployment workspace root at load: %j', async (workspaceRoot) => {
    const ctx = new Context()
    try {
      await ctx.plugin(PersistedSessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await expect(ctx.plugin(SandboxPolicyService, { workspaceRoot }))
        .rejects.toThrow('sandbox-policy: workspace root must be an absolute execution-world path')
      expect(ctx.get('sandboxPolicy')).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rejects a session cwd containing a NUL byte with SANDBOX_INVALID_ROOT', async () => {
    const cwd = '/invalid\0session'
    const ctx = await mounted({ mode: 'workspace-write', workspaceRoot: '/ws' })
    try {
      const invalid = await session(fixtureCtx, 'sess-invalid-cwd', cwd)
      expect(() => ctx.sandboxPolicy.resolve({ session: invalid })).toThrow(expect.objectContaining({
        name: 'SandboxInvalidRootError',
        code: 'SANDBOX_INVALID_ROOT',
        message: `Invalid sandbox workspace root ${JSON.stringify(cwd)}: the Session working directory must be an absolute execution-world path without NUL bytes`,
      }))
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('resolves the deployment policy for an agentless call', async () => {
    const ctx = await mounted({ mode: 'workspace-write', workspaceRoot: '/fallback' })
    expect(ctx.sandboxPolicy.resolve()).toEqual({
      mode: 'workspace-write',
      workspaceRoot: '/fallback',
    })
  })

  it('carries a frozen detached copy of the configured extra writable roots in execution-world spelling', async () => {
    const configured = ['/projects/shared/.git', '/projects/shared/../shared/worktrees']
    const ctx = await mounted({ mode: 'workspace-write', workspaceRoot: '/fallback', additionalWritableRoots: configured })
    configured.push('/late/mutation')
    const policy = ctx.sandboxPolicy.resolve()
    expect(policy.additionalWritableRoots).toEqual(['/projects/shared/.git', '/projects/shared/../shared/worktrees'])
    expect(Object.isFrozen(policy.additionalWritableRoots)).toBe(true)
    expect(Object.isFrozen(ctx.sandboxPolicy.additionalWritableRoots)).toBe(true)
  })

  it('rejects a relative additional writable root at load', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(PersistedSessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await expect(ctx.plugin(SandboxPolicyService, { additionalWritableRoots: ['relative/extra'] }))
        .rejects.toThrow('sandbox-policy: writable directories must be absolute execution-world paths without NUL bytes')
      expect(ctx.get('sandboxPolicy')).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('resolves each session mode and cwd together without changing the fallback', async () => {
    const ctx = await mounted({ mode: 'workspace-write', workspaceRoot: '/fallback' })
    const first = await session(fixtureCtx, 'sess-first', '/projects/first')
    const second = await session(fixtureCtx, 'sess-second', '/projects/second')
    setSandboxMode(second, 'read-only')

    expect(ctx.sandboxPolicy.resolve({ session: first })).toEqual({
      mode: 'workspace-write',
      workspaceRoot: '/projects/first',
      sessionId: 'sess-first',
    })
    expect(ctx.sandboxPolicy.resolve({ session: second })).toEqual({
      mode: 'read-only',
      workspaceRoot: '/projects/second',
      sessionId: 'sess-second',
    })
    expect(ctx.sandboxPolicy.overrideOf(first)).toBeUndefined()
    expect(ctx.sandboxPolicy.overrideOf(second)).toBe('read-only')
    expect(ctx.sandboxPolicy.resolve()).toEqual({
      mode: 'workspace-write',
      workspaceRoot: '/fallback',
    })
  })

  it.skipIf(process.platform === 'win32')('preserves symlink-sensitive session cwd for its enforcing provider', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-policy-cwd-'))
    try {
      const lexical = join(root, 'lexical')
      const physical = join(root, 'physical')
      const child = join(physical, 'child')
      mkdirSync(lexical)
      mkdirSync(child, { recursive: true })
      const link = join(lexical, 'link')
      symlinkSync(child, link, 'dir')
      const cwd = `${link}${sep}..`
      const ctx = await mounted({ mode: 'workspace-write', workspaceRoot: '/fallback' })

      expect(ctx.sandboxPolicy.resolve({ session: await session(fixtureCtx, 'sess-symlink-parent', cwd) })).toEqual({
        mode: 'workspace-write',
        workspaceRoot: cwd,
        sessionId: 'sess-symlink-parent',
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('lets an approved mode outrank the session mode while retaining its root', async () => {
    const ctx = await mounted({ workspaceRoot: '/fallback' })
    const active = await session(fixtureCtx, 'sess-approved', '/projects/approved')
    setSandboxMode(active, 'read-only')
    expect(ctx.sandboxPolicy.resolve({ session: active, mode: 'danger-full-access' })).toEqual({
      mode: 'danger-full-access',
      workspaceRoot: '/projects/approved',
      sessionId: 'sess-approved',
    })
  })

  it('uses the configured root when a session has no cwd', async () => {
    const ctx = await mounted({ workspaceRoot: '/fallback' })
    expect(ctx.sandboxPolicy.resolve({ session: await session(fixtureCtx, 'sess-no-cwd') }).workspaceRoot).toBe('/fallback')
  })

  it('rejects a mode outside the closed vocabulary at load', async () => {
    const ctx = new Context()
    // Config validation runs when the fiber activates, and the policy seam
    // requires the projection registry (mandatory injection) to activate.
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    // schemastery rejects the union violation when the plugin loads.
    await expect(ctx.plugin(SandboxPolicyService, { mode: 'yolo' as never })).rejects.toThrow()
  })

  it('disposes the service and context contribution from a child fiber (HMR safety)', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    const fiber = await ctx.plugin(SandboxPolicyService, {})
    expect(ctx.sandboxPolicy).toBeDefined()
    expect(await policyContext(ctx, await session(fixtureCtx, 'sess-hmr'))).toContain('read-only')
    await fiber.dispose()
    expect(ctx.get('sandboxPolicy')).toBeUndefined()
    expect((await ctx.systemPrompt.assemble()).contexts.find(context => context.name === 'sandbox:policy')).toBeUndefined()
  })
})

describe('session writable-root registrations', () => {
  it('isolates live Sessions, preserves configured roots, and detaches resolved policies', async ({ onTestFinished }) => {
    const ctx = await mounted({ mode: 'workspace-write', additionalWritableRoots: ['/shared'] })
    onTestFinished(() => ctx.fiber.dispose())
    const first = await session(fixtureCtx, 'first', '/workspace')
    const second = await session(fixtureCtx, 'second', '/workspace')
    const before = ctx.sandboxPolicy.resolve({ session: first })
    const remove = ctx.sandboxPolicy.registerWritableRoot(first, '/memory')
    const granted = ctx.sandboxPolicy.resolve({ session: first })

    expect(granted.additionalWritableRoots).toEqual(['/shared', '/memory'])
    expect(Object.isFrozen(granted.additionalWritableRoots)).toBe(true)
    expect(before.additionalWritableRoots).toEqual(['/shared'])
    expect(ctx.sandboxPolicy.resolve({ session: second }).additionalWritableRoots).toEqual(['/shared'])
    expect(ctx.sandboxPolicy.resolve().additionalWritableRoots).toEqual(['/shared'])
    const resumed = await createUnpublishedSession(fixtureCtx, { id: first.id, seed: first.snapshotEvents(), header: first.header })
    expect(ctx.sandboxPolicy.resolve({ session: resumed }).additionalWritableRoots).toEqual(['/shared'])

    remove()
    expect(ctx.sandboxPolicy.resolve({ session: first }).additionalWritableRoots).toEqual(['/shared'])
    expect(granted.additionalWritableRoots).toEqual(['/shared', '/memory'])
  })

  it('keeps duplicate grants independently owned across plugin unload and explicit disposal', async ({ onTestFinished }) => {
    const ctx = await mounted({ mode: 'workspace-write', additionalWritableRoots: ['/shared'] })
    onTestFinished(() => ctx.fiber.dispose())
    const active = await session(fixtureCtx, 'duplicates')
    const fiber = await ctx.plugin({
      inject: ['sandboxPolicy'],
      apply(scope: Context) {
        scope.sandboxPolicy.registerWritableRoot(active, '/memory')
        scope.sandboxPolicy.registerWritableRoot(active, '/plugin-only')
        scope.sandboxPolicy.registerWritableRoot(active, '/shared')
      },
    })
    const remove = ctx.sandboxPolicy.registerWritableRoot(active, '/memory')
    expect(ctx.sandboxPolicy.resolve({ session: active }).additionalWritableRoots).toEqual(['/shared', '/memory', '/plugin-only'])
    await fiber.dispose()
    expect(ctx.sandboxPolicy.resolve({ session: active }).additionalWritableRoots).toEqual(['/shared', '/memory'])
    remove()
    const replacement = ctx.sandboxPolicy.registerWritableRoot(active, '/replacement')
    remove()
    expect(ctx.sandboxPolicy.resolve({ session: active }).additionalWritableRoots).toEqual(['/shared', '/replacement'])
    replacement()
    expect(ctx.sandboxPolicy.resolve({ session: active }).additionalWritableRoots).toEqual(['/shared'])
  })

  it.each(['relative/memory', '/memory\0invalid'])('rejects an invalid directory without installing a grant: %j', async (directory) => {
    const ctx = await mounted()
    try {
      const active = await session(fixtureCtx, 'invalid')
      expect(() => ctx.sandboxPolicy.registerWritableRoot(active, directory)).toThrow('absolute execution-world paths')
      expect(ctx.sandboxPolicy.resolve({ session: active }).additionalWritableRoots).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('updates request context without changing read-only policy or the stable prompt', async ({ onTestFinished }) => {
    const ctx = await mounted({ mode: 'workspace-write' })
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SystemPrompt)
    const active = await session(fixtureCtx, 'context', '/workspace')
    const before = await ctx.systemPrompt.assemble({ agent: agentFor(active) })
    const remove = ctx.sandboxPolicy.registerWritableRoot(active, '/memory')
    const after = await ctx.systemPrompt.assemble({ agent: agentFor(active) })
    expect(renderPrompt(after)).toBe(renderPrompt(before))
    expect(renderContextSnapshot(after)).toContain('Additional writable directories: ["/memory"]')
    setSandboxMode(active, 'read-only')
    expect(ctx.sandboxPolicy.resolve({ session: active }).mode).toBe('read-only')
    expect(await policyContext(ctx, active)).not.toContain('/memory')
    setSandboxMode(active, 'workspace-write')
    remove()
    expect(ctx.sandboxPolicy.resolve({ session: active }).additionalWritableRoots).toBeUndefined()
    expect(await policyContext(ctx, active)).not.toContain('/memory')
  })
})

describe('sandbox:policy request context', () => {
  async function promptMounted(config: { mode?: 'read-only' | 'workspace-write' | 'danger-full-access'; workspaceRoot?: string; additionalWritableRoots?: string[] } = {}): Promise<Context> {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(SandboxPolicyService, config)
    return ctx
  }

  it.each(['read-only', 'workspace-write', 'danger-full-access'] as const)('renders the exact %s policy without a capability inventory', async (mode) => {
    const ctx = await promptMounted({ mode, workspaceRoot: '/fallback' })
    const workspaceRoot = '/projects/../projects/current'
    const expected = {
      'read-only': 'Current DSH file policy: read-only. Any available operation enforced by the DSH file sandbox cannot modify files in the standing mode. Do not refuse a required modification from this policy alone: try an available tool normally and follow any denial and escalation guidance it returns.',
      'workspace-write': `Current DSH file policy: workspace-write. Any available operation enforced by the DSH file sandbox may modify files under the session workspace: ${JSON.stringify(workspaceRoot)}. Some platform temporary areas may also be writable.`,
      'danger-full-access': 'Current DSH file policy: danger-full-access. The DSH file sandbox does not restrict file modifications by available operations.',
    } as const

    expect(await policyContext(ctx, await session(fixtureCtx, `sess-${mode}`, '/projects/../projects/current'))).toBe(expected[mode])
  })

  it('renders explicit extra writable directories under workspace-write', async () => {
    const ctx = await promptMounted({
      mode: 'workspace-write',
      workspaceRoot: '/fallback',
      additionalWritableRoots: ['/projects/shared/.git', '/projects/shared/worktrees'],
    })
    expect(await policyContext(ctx, await session(fixtureCtx, 'sess-extra', '/projects/current'))).toBe(
      `Current DSH file policy: workspace-write. Any available operation enforced by the DSH file sandbox may modify files under the session workspace: ${JSON.stringify('/projects/current')}. Additional writable directories: ["/projects/shared/.git","/projects/shared/worktrees"]. On Windows, these additional grants apply to file tools only, not sandboxed processes. Some platform temporary areas may also be writable.`,
    )
  })

  it('does not advertise extra directories under read-only, which grants nothing', async () => {
    const ctx = await promptMounted({
      mode: 'read-only',
      workspaceRoot: '/fallback',
      additionalWritableRoots: ['/projects/shared/.git'],
    })
    expect(await policyContext(ctx, await session(fixtureCtx, 'sess-readonly-extra', '/projects/current'))).toBe(
      'Current DSH file policy: read-only. Any available operation enforced by the DSH file sandbox cannot modify files in the standing mode. Do not refuse a required modification from this policy alone: try an available tool normally and follow any denial and escalation guidance it returns.',
    )
  })

  it.each([
    ['the model cannot switch hosts', false, { id: 'build', cwd: '/srv/app' }, '/srv/app'],
    ['the model can switch hosts', true, { id: 'build', cwd: '/srv/app' }, '/projects/current'],
    ['this machine is selected', false, undefined, '/projects/current'],
    ['no exec-host-policy service reports the mode', undefined, { id: 'build', cwd: '/srv/app' }, '/projects/current'],
  ] as const)('roots workspace-write at a selected execution host only while it is the only machine (%s)', async (name, canSwitch, selected, root) => {
    const ctx = await promptMounted({ mode: 'workspace-write', workspaceRoot: '/fallback', additionalWritableRoots: ['/projects/shared'] })
    ctx.provide('workingDirectory', { get: () => '/projects/current', host: () => selected } satisfies Pick<WorkingDirectoryService, 'get' | 'host'>)
    if (canSwitch !== undefined) ctx.provide('execHostPolicy', { canSwitchHosts: () => canSwitch } satisfies Pick<ExecHostPolicyService, 'canSwitchHosts'>)
    const text = await policyContext(ctx, await session(fixtureCtx, `sess-host-${name.replaceAll(' ', '-')}`, '/projects/current'))
    expect(text).toContain(`may modify files under the session workspace: ${JSON.stringify(root)}.`)
    // Calls on an execution host carry no extra writable directories of this machine.
    expect(text?.includes('Additional writable directories')).toBe(root !== '/srv/app')
  })

  it('keeps the complete rendered prompt byte-stable across TMPDIR changes', async () => {
    const ctx = await promptMounted({ mode: 'workspace-write' })
    const active = await session(fixtureCtx, 'sess-tmpdir-stability', '/projects/current')
    const previous = process.env.TMPDIR
    try {
      process.env.TMPDIR = '/tmp/first-host-temp'
      const firstAssembly = await ctx.systemPrompt.assemble({ agent: agentFor(active) })
      const firstPrompt = renderPrompt(firstAssembly)
      const firstContext = renderContextSnapshot(firstAssembly)
      process.env.TMPDIR = '/tmp/second-host-temp'
      const secondAssembly = await ctx.systemPrompt.assemble({ agent: agentFor(active) })
      expect(renderPrompt(secondAssembly)).toBe(firstPrompt)
      expect(renderContextSnapshot(secondAssembly)).toBe(firstContext)
      expect(firstContext).not.toContain('host-temp')
    } finally {
      if (previous === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = previous
    }
  })

  it('reflects the latest durable switch on the next assembly and stays byte-stable otherwise', async () => {
    const ctx = await promptMounted()
    const active = await session(fixtureCtx, 'sess-switch', '/projects/current')
    const first = await policyContext(ctx, active)
    expect(await policyContext(ctx, active)).toBe(first)

    setSandboxMode(active, 'danger-full-access')
    const danger = await policyContext(ctx, active)
    expect(danger).toBe('Current DSH file policy: danger-full-access. The DSH file sandbox does not restrict file modifications by available operations.')
    expect(await policyContext(ctx, active)).toBe(danger)

    setSandboxMode(active, 'workspace-write')
    expect(await policyContext(ctx, active)).toBe(`Current DSH file policy: workspace-write. Any available operation enforced by the DSH file sandbox may modify files under the session workspace: ${JSON.stringify('/projects/current')}. Some platform temporary areas may also be writable.`)
  })

  it('reconstructs resumed policy from the session log and omits diagnostics without an agent', async () => {
    const active = await session(fixtureCtx, 'sess-resume', '/projects/current')
    setSandboxMode(active, 'workspace-write')
    const resumed = await createUnpublishedSession(fixtureCtx, { id: active.id, seed: active.snapshotEvents(), header: active.header })
    const ctx = await promptMounted({ mode: 'read-only' })

    expect(await policyContext(ctx, resumed)).toContain('workspace-write')
    expect((await ctx.systemPrompt.assemble()).contexts.find(context => context.name === 'sandbox:policy')?.text).toBe('')
  })
})

describe('the sandbox/mode session kit', () => {
  it('SANDBOX_MODES lists every mode for advertisement and validation', () => {
    expect(SANDBOX_MODES).toEqual(['read-only', 'workspace-write', 'danger-full-access'])
  })

  it('the sandboxMode projection folds to the last switch, or null without one', async () => {
    const ctx = await mounted()
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>('sess-fold') })
    expect(checkpointRowsOf(ctx, session).sandboxMode?.val).toBeNull()
    setSandboxMode(session, 'workspace-write')
    setSandboxMode(session, 'read-only')
    expect(checkpointRowsOf(ctx, session).sandboxMode?.val).toBe('read-only')
  })

  it('setSandboxMode appends exactly one sandbox/mode event per switch', async () => {
    const session = await createUnpublishedSession(fixtureCtx, { id: brandString<SessionId>('sess-write') })
    setSandboxMode(session, 'danger-full-access')
    const modeEvents = session.snapshotEvents().filter(e => e.type === 'sandbox/mode')
    expect(modeEvents).toHaveLength(1)
    expect(modeEvents[0]?.data).toEqual({ mode: 'danger-full-access' })
  })
})

describe('execution-scoped sandbox mode inheritance', () => {
  it('inherits execution-scoped mode via parent token, yields to explicit mode, and cleans up on release', async ({ onTestFinished }) => {
    const ctx = await mounted({ mode: 'read-only' })
    onTestFinished(() => ctx.fiber.dispose())
    const active = await session(fixtureCtx, 'exec-inherit')
    const parentToken = Symbol('run_code')

    expect(ctx.sandboxPolicy.resolve({ session: active, parent: parentToken }).mode).toBe('read-only')

    const release = ctx.sandboxPolicy.registerExecutionMode(parentToken, 'workspace-write')
    expect(ctx.sandboxPolicy.resolve({ session: active, parent: parentToken }).mode).toBe('workspace-write')
    expect(ctx.sandboxPolicy.resolve({ session: active, parent: parentToken, mode: 'danger-full-access' }).mode).toBe('danger-full-access')

    release()
    expect(ctx.sandboxPolicy.resolve({ session: active, parent: parentToken }).mode).toBe('read-only')
  })

  it('prefers parent execution mode over a non-default session override and restores session mode on release', async ({ onTestFinished }) => {
    const ctx = await mounted({ mode: 'read-only' })
    onTestFinished(() => ctx.fiber.dispose())
    const active = await session(fixtureCtx, 'exec-session-override')
    setSandboxMode(active, 'workspace-write')
    const parentToken = Symbol('run_code')

    expect(ctx.sandboxPolicy.resolve({ session: active, parent: parentToken }).mode).toBe('workspace-write')

    const release = ctx.sandboxPolicy.registerExecutionMode(parentToken, 'danger-full-access')
    expect(ctx.sandboxPolicy.resolve({ session: active, parent: parentToken }).mode).toBe('danger-full-access')

    release()
    expect(ctx.sandboxPolicy.resolve({ session: active, parent: parentToken }).mode).toBe('workspace-write')
  })
})
