/** A native CUA provider registers the packaged computer-use skill in a mounted skill registry while `offerSkill` is on. */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { Context, FiberState } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import Subprocess from '@deepseek-ai/dsh-subprocess'
import { expect, it, onTestFinished } from 'vitest'
import * as Cua from '../src/index.ts'

const SUMMARY = {
  name: 'computer-use',
  description: 'MUST read and follow this entire skill before any cua tool call, including capability queries, accessibility reads, screenshots, app/window operations, and input actions. Defines rules for minimizing disruption, handling failures, obtaining user approval, and protecting privacy. If this skill cannot be read, stop before using cua.',
  invocation: { modelInvocable: true, userInvocable: true },
  provider: 'dsh-cua',
  source: 'runtime',
}

const provider = {
  name: 'test-cua-skill',
  inject: ['computerUse', 'subprocess', 'tools', 'systemPrompt', 'agents'],
  Config: Cua.CuaConfig,
  apply(ctx: Context, config: Cua.CuaConfig) {
    Cua.installCua(ctx, config, {
      helperPath: resolve('unused-cua-helper'),
      createChannel() { throw new Error('Skill tests must not start a native helper') },
      permissionParameters: () => ({}),
      getGuidance: () => 'Fixture CUA guidance',
      capabilities: {
        platform: 'macos', methods: ['getCapabilities'], systemInput: true, appLevelAccessibility: true,
        keyboard: ['app'], browser: false, coordinateSpace: 'screenshot-pixels',
      },
    })
  },
}

async function host(): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await mountAgentLoopTestHarness(ctx)
  await ctx.use(ComputerUseRegistry)
  await ctx.use(Subprocess, [])
  return ctx
}

it('registers no skill when offerSkill is false', async () => {
  const ctx = await host()
  await ctx.use(SkillRegistry)
  const { agent: scope } = await ctx.agents.create({ sessionId: brandString<SessionId>('skill') })
  const entry = ctx.use(provider, { offerSkill: false, agentPreset: false })
  await entry

  expect(entry.state).toBe(FiberState.ACTIVE)
  expect(await ctx.skills.list({ scope })).toEqual([])
  expect(await ctx.skills.get('computer-use', { scope })).toBeUndefined()
})

it('lists the skill by default, loads the packaged rules, and withdraws both with the provider', async () => {
  const ctx = await host()
  await ctx.use(SkillRegistry)
  const { agent: scope } = await ctx.agents.create({ sessionId: brandString<SessionId>('skill') })
  const entry = ctx.use(provider, { agentPreset: false })
  await entry

  expect(await ctx.skills.list({ scope })).toEqual([SUMMARY])
  const packaged = await readFile(new URL('../assets/computer-use.md', import.meta.url), 'utf8')
  expect(await ctx.skills.get('computer-use', { scope })).toEqual({ ...SUMMARY, content: packaged.trimEnd() })

  await entry.dispose()
  expect(await ctx.skills.list({ scope })).toEqual([])
  expect(await ctx.skills.get('computer-use', { scope })).toBeUndefined()
})
