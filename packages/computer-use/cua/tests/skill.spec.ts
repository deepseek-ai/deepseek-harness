/** A native CUA provider registers the packaged computer-use skill in a mounted skill registry while `offerSkill` is on. */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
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
  await ctx.plugin(ComputerUseRegistry)
  await ctx.plugin(Subprocess, [])
  return ctx
}

it('registers no skill when offerSkill is false', async () => {
  const ctx = await host()
  await ctx.plugin(SkillRegistry)
  const entry = await ctx.plugin(provider, { offerSkill: false })

  expect(entry.state).toBe(FiberState.ACTIVE)
  expect(await ctx.skills.list()).toEqual([])
  expect(await ctx.skills.get('computer-use')).toBeUndefined()
})

it('lists the skill by default, loads the packaged rules, and withdraws both with the provider', async () => {
  const ctx = await host()
  await ctx.plugin(SkillRegistry)
  const entry = await ctx.plugin(provider, {})

  expect(await ctx.skills.list()).toEqual([SUMMARY])
  const packaged = await readFile(new URL('../assets/computer-use.md', import.meta.url), 'utf8')
  expect(await ctx.skills.get('computer-use')).toEqual({ ...SUMMARY, content: packaged.trimEnd() })

  await entry.dispose()
  expect(await ctx.skills.list()).toEqual([])
  expect(await ctx.skills.get('computer-use')).toBeUndefined()
})
