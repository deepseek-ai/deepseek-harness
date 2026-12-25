/**
 * Delegation policy through child session events appended before publication:
 * the parent's Auto identity and sandbox override plus the pinned
 * `approval/policy: never`.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SandboxedFileSystem from '@deepseek-ai/dsh-fs-sandbox'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import SandboxPolicyService, { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { Session, type SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import { mountLocalActivations, startPreparedActivation } from './local-activation.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

type Script = ConstructorParameters<typeof MockAdapter>[0]

const READ_ONLY_DENIAL = '[sandbox: file access denied under read-only mode]'
const contexts: Context[] = []
let workspace: string

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'dsh-inherit-')))
})

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  await rm(workspace, { recursive: true, force: true })
})

async function setupWalled(script: Script): Promise<{ ctx: Context; parent: Agent }> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await mountLocalActivations(ctx)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
  await ctx.plugin(SandboxedFileSystem, { cwd: workspace })
  await ctx.plugin(ToolFs)
  await ctx.plugin(ApprovalService)
  await ctx.plugin(AgentLoop, {})
  ctx.llm.registerAdapter(['mock'], new MockAdapter(script))
  const parent = await createTestAgent(ctx,
    brandString<SessionId>('parent'),
    { provider: 'mock', model: 'mock' },
    { cwd: workspace },
  )
  return { ctx, parent }
}

function spawnRequest(parent: Agent) {
  return {
    label: 'child task',
    prompt: [{ type: 'text' as const, text: 'child task' }],
    parent,
    signal: new AbortController().signal,

  }
}

function startParentStep(session: Session): void {
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
}

function finishParentTurn(session: Session): void {
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
}

function toolResultTexts(agent: Agent): string[] {
  return agent.session.snapshotEvents()
    .filter((event): event is SessionEvent<'tool/result'> => event.type === 'tool/result')
    .map(event => event.data.message.content
      .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
      .map(block => block.text)
      .join(''))
}

describe('in-process policy inheritance', () => {
  it.each(['auto', 'danger-full-access'] as const)(
    'records the parent %s identity before publishing a DSH in-process child',
    async (preset) => {
      const { ctx, parent } = await setupWalled([textResponse('child done')])
      parent.session.append('permission/preset', { preset })
      setSandboxMode(parent.session, 'danger-full-access')
      ctx.provide('permissionPresets', {
        current: (session: Session) => session === parent.session ? preset : 'custom',
      } as never)

      const run = await startPreparedActivation(spawnRequest(parent), {})
      try {
        await run.result
        const child = run.localAgent
        expect(child.session.snapshotEvents().slice(2, 5)).toMatchObject([
          { type: 'sandbox/mode', seq: 2, data: { mode: 'danger-full-access', source: 'delegation' } },
          { type: 'approval/policy', seq: 3, data: { policy: 'never', source: 'delegation' } },
          { type: 'permission/preset', seq: 4, data: { preset } },
        ])
      } finally {
        await run.dispose()
      }
    },
  )

  it.each([
    { seedPreset: 'auto', preset: 'danger-full-access' },
    { seedPreset: 'danger-full-access', preset: 'auto' },
  ] as const)('captures $preset before child creation and overrides the $seedPreset fork prefix', async ({ seedPreset, preset }) => {
    const { ctx, parent } = await setupWalled([textResponse('child done')])
    parent.session.append('permission/preset', { preset: seedPreset })
    setSandboxMode(parent.session, 'danger-full-access')
    startParentStep(parent.session)
    parent.session.append('permission/preset', { preset })
    let currentPreset: 'auto' | 'danger-full-access' = preset
    ctx.provide('permissionPresets', {
      current: (session: Session) => session === parent.session ? currentPreset : 'custom',
    } as never)

    const starting = startPreparedActivation(spawnRequest(parent), { inheritsParentContext: true })
    finishParentTurn(parent.session)
    currentPreset = seedPreset
    parent.session.append('permission/preset', { preset: seedPreset })
    const run = await starting
    try {
      await run.result
      const child = run.localAgent
      expect(child.session.snapshotEvents().filter(event => event.type === 'permission/preset')).toMatchObject([
        { data: { preset: seedPreset } },
        { data: { preset } },
      ])
    } finally {
      await run.dispose()
    }
  })

  it('records the parent sandbox override and the approval pin before publishing a spawn child', async () => {
    const script: Script = []
    const { ctx, parent } = await setupWalled(script)
    const blocked = join(workspace, 'spawn-blocked.txt')
    setSandboxMode(parent.session, 'read-only')
    // No parent approval override: the child pin must not depend on one.
    expect(ctx.approval.overrideOf(parent.session)).toBeUndefined()
    const parentLogLength = parent.session.snapshotEvents().length
    script.push(
      toolCallResponse('write', 'write', { file_path: blocked, content: 'escaped' }),
      textResponse('child done'),
    )

    const run = await startPreparedActivation(spawnRequest(parent), {})
    try {
      const result = await run.result
      const child = run.localAgent

      await expect(readFile(blocked, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      expect(toolResultTexts(child).join('\n')).toContain(READ_ONLY_DENIAL)
      expect(result.stopReason).toBe('completed')
      expect(child.session.snapshotEvents().slice(2, 4)).toMatchObject([
        { type: 'sandbox/mode', seq: 2, data: { mode: 'read-only', source: 'delegation' } },
        { type: 'approval/policy', seq: 3, data: { policy: 'never', source: 'delegation' } },
      ])
      expect(child.session.firstLiveSeq).toBe(0)
      expect(child.session.header.isSeeded).toBe(false)
      expect(child.session.inheritedEventCount).toBe(0)
      expect(ctx.sandboxPolicy.overrideOf(child.session)).toBe('read-only')
      expect(ctx.approval.overrideOf(child.session)).toBe('never')
      const request = child.session.snapshotEvents().find(
        (event): event is SessionEvent<'request/header'> => event.type === 'request/header',
      )
      const systemNode = child.session.snapshotEvents().find(
        (event): event is SessionEvent<'system/message'> => event.type === 'system/message',
      )
      const runtimeContext = child.session.snapshotEvents().find(
        (event): event is SessionEvent<'user/message'> => event.type === 'user/message'
          && event.data.source.kind === 'runtime-context',
      )
      if (request === undefined || systemNode === undefined || runtimeContext === undefined) {
        throw new Error('child request lacks its system node or runtime policy context')
      }
      expect(systemNode.seq).toBeLessThan(runtimeContext.seq)
      expect(runtimeContext.seq).toBeLessThan(request.seq)
      const contextText = runtimeContext.data.content
        .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
        .map(block => block.text)
        .join('\n')
      expect(contextText).toContain('Current DSH file policy: read-only')
      expect(contextText).toContain('Approval prompts are disabled')
      // The statement rides runtime context; the system node (surface node 0) stays uniform.
      expect(contextText).toContain('You are a delegated subagent')
      expect(contextText).toContain('Other user messages come from the human user')
      const systemHead = child.session.deriveMessages()[0]
      if (systemHead?.role !== 'system') throw new Error('child surface node 0 is not a system message')
      expect(child.session.surface.nodes[0]).toBe(systemNode.seq)
      const systemText = systemHead.content
        .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
        .map(block => block.text)
        .join('\n')
      expect(systemText).not.toContain('Approval prompts are disabled')
      expect(systemText).not.toContain('You are a delegated subagent')
      expect(parent.session.snapshotEvents().filter(event => event.type !== 'subagent/catalog')).toHaveLength(parentLogLength)
    } finally {
      await run.dispose()
    }
  })

  it('inherits a sandbox change after the last turn and records the delegated mode separately', async () => {
    const script: Script = []
    const { ctx, parent } = await setupWalled(script)
    const blocked = join(workspace, 'fork-blocked.txt')
    setSandboxMode(parent.session, 'workspace-write')
    startParentStep(parent.session)
    finishParentTurn(parent.session)
    setSandboxMode(parent.session, 'read-only')
    const seedLength = parent.session.seq
    script.push(
      toolCallResponse('write', 'write', { file_path: blocked, content: 'escaped' }),
      textResponse('child done'),
    )

    const starting = startPreparedActivation(spawnRequest(parent), { inheritsParentContext: true })
    setSandboxMode(parent.session, 'workspace-write')
    const run = await starting
    try {
      await run.result
      const child = run.localAgent

      expect(child.session.header.isSeeded).toBe(true)
      expect(child.session.inheritedEventCount).toBe(seedLength)
      const events = await child.session.readEvents()
      expect(events[seedLength]).toMatchObject({ type: 'session/end-seed', data: { inherited: true } })
      expect(child.session.firstLiveSeq).toBe(seedLength + 1)
      expect(events.filter(event => event.type === 'sandbox/mode')).toMatchObject([
        { seq: 0, data: { mode: 'workspace-write' } },
        { seq: seedLength - 1, data: { mode: 'read-only' } },
        { seq: seedLength + 3, data: { mode: 'read-only', source: 'delegation' } },
      ])
      await expect(readFile(blocked, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      expect(ctx.sandboxPolicy.overrideOf(child.session)).toBe('read-only')

      expect(() => { setSandboxMode(child.session, 'danger-full-access') }).toThrow('cannot append outside a SessionStore')
      expect(ctx.sandboxPolicy.overrideOf(child.session)).toBe('read-only')
    } finally {
      await run.dispose()
    }
  })

  it('captures policy at delegation before asynchronous child creation', async () => {
    const script: Script = [textResponse('child done')]
    const { ctx, parent } = await setupWalled(script)
    setSandboxMode(parent.session, 'read-only')

    const starting = startPreparedActivation(spawnRequest(parent), {})
    setSandboxMode(parent.session, 'danger-full-access')
    const run = await starting
    try {
      await run.result
      const child = run.localAgent
      expect(ctx.sandboxPolicy.overrideOf(parent.session)).toBe('danger-full-access')
      expect(ctx.sandboxPolicy.overrideOf(child.session)).toBe('read-only')
    } finally {
      await run.dispose()
    }
  })

  it('leaves an unswitched sandbox on the deployment default while still pinning approval', async () => {
    const script: Script = []
    const { parent } = await setupWalled(script)
    const allowed = join(workspace, 'default-allowed.txt')
    script.push(
      toolCallResponse('write', 'write', { file_path: allowed, content: 'fine' }),
      textResponse('child done'),
    )

    const run = await startPreparedActivation(spawnRequest(parent), {})
    try {
      await run.result
      const child = run.localAgent
      expect(await readFile(allowed, 'utf8')).toBe('fine')
      expect(child.session.snapshotEvents().some(event => event.type === 'sandbox/mode')).toBe(false)
      expect(child.session.snapshotEvents().filter(event => event.type === 'approval/policy')).toMatchObject([
        { seq: 2, data: { policy: 'never', source: 'delegation' } },
      ])
      expect(child.session.firstLiveSeq).toBe(0)
    } finally {
      await run.dispose()
    }
  })

  it('rejects a child escalation deterministically even when an answerer would allow it', async () => {
    const script: Script = []
    const { ctx, parent } = await setupWalled(script)
    // A granting answerer proves the pin resolves before any answerer runs.
    let consulted = false
    ctx.on('approval/request', () => {
      consulted = true
      return Promise.resolve('allowed-once' as const)
    })
    const blocked = join(workspace, 'escalation-blocked.txt')
    setSandboxMode(parent.session, 'read-only')
    script.push(
      toolCallResponse('write', 'write', {
        file_path: blocked,
        content: 'escaped',
        sandbox_permissions: 'workspace-write',
        justification: 'test escalation from a delegated child',
      }),
      textResponse('child done'),
    )

    const run = await startPreparedActivation(spawnRequest(parent), {})
    try {
      await run.result
      const child = run.localAgent

      await expect(readFile(blocked, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      expect(consulted).toBe(false)
      expect(toolResultTexts(child).join('\n'))
        .toContain('the user rejected escalating this operation to "workspace-write"')
      const asked = child.session.snapshotEvents().find(
        (event): event is SessionEvent<'approval/asked'> => event.type === 'approval/asked',
      )
      const decided = child.session.snapshotEvents().find(
        (event): event is SessionEvent<'approval/decided'> => event.type === 'approval/decided',
      )
      expect(asked?.data.toolName).toBe('write')
      expect(decided?.data).toMatchObject({ id: asked?.data.id, outcome: 'rejected' })
    } finally {
      await run.dispose()
    }
  })
})
