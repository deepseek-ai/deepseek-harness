/** Skill-based progressive disclosure for CUA guidance and runtime fallback behavior. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as ToolCua from '@deepseek-ai/dsh-tool-cua'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import Subprocess from '@deepseek-ai/dsh-subprocess'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { expect, it, onTestFinished } from 'vitest'
import { CuaConfig, installCua } from '../src/index.ts'
import { CUA_PROMPT_SECTION_NAME } from '../src/guidance.ts'
import { COMPUTER_USE_API_ONLY_DESCRIPTION, COMPUTER_USE_DISCLOSURE_DESCRIPTION } from '../src/skill.ts'

const COMPUTER_USE_RULES = readFileSync(new URL('../assets/computer-use.md', import.meta.url), 'utf8').trimEnd()

const RAW_GUIDANCE = 'Fixture CUA raw guidance'
const PROGRAM_GUIDANCE = 'Fixture CUA program guidance'
const EXPECTED_PROGRAM_TEXT = `${PROGRAM_GUIDANCE}\n\nAccessibility tree defaults: maxElements=2000, maxDepth=25.\n\nMaximum click holdMs: 5000 ms.`
const EXPECTED_RAW_TAIL = '\n\nAccessibility tree defaults: maxElements=2000, maxDepth=25.\n\nMaximum click holdMs: 5000 ms.'

const provider = {
  name: 'test-cua-disclosure',
  inject: ['computerUse', 'subprocess', 'tools', 'systemPrompt', 'agents'],
  Config: CuaConfig,
  apply(ctx: Context, config: CuaConfig) {
    installCua(ctx, config, {
      helperPath: resolve('unused-cua-helper'),
      createChannel() { throw new Error('Disclosure tests must not start a native helper') },
      permissionParameters: (_method, permission, locale) => ({ permission, locale }),
      getGuidance: kind => kind === 'raw' ? RAW_GUIDANCE : PROGRAM_GUIDANCE,
      capabilities: {
        platform: 'macos', methods: ['getCapabilities', 'getApp', 'getState'], appLevelAccessibility: true,
        keyboard: ['app'], browser: false, coordinateSpace: 'screenshot-pixels',
      },
    })
  },
}

async function setup(options: { withSkills?: boolean; withSkillTool?: boolean; withPresets?: boolean } = {}) {
  const { withSkills = true, withSkillTool = true, withPresets = true } = options
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.baseUrl = import.meta.url
  await ctx.use(Loader)
  ctx.loader.builtins['tool-cua'] = ToolCua
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.use(Sandbox)
  await ctx.use(SandboxPolicy, { mode: 'danger-full-access' })
  await mountAgentLoopTestHarness(ctx)
  await ctx.use(ComputerUseRegistry)
  await ctx.use(Subprocess, [])
  if (withSkills) await ctx.use(SkillRegistry)
  if (withSkillTool) await ctx.use(ToolSkill)
  if (withPresets) {
    await ctx.use(AgentPresets, { default: 'standard' })
    for (const id of ['standard', 'ptc']) {
      await ctx.use({
        inject: ['agentPresets'],
        async* apply(owner: Context) {
          yield await owner.agentPresets.register({ id, plugins: [{
            name: 'cordis:tool-cua', config: { exposedTool: id === 'ptc' ? 'cua' : 'cua_run_code' },
          }] })
        },
      })
    }
  }
  const create = (id: string, preset?: string) => ctx.agents.create({
    sessionId: brandString<SessionId>(id),
    ...(preset === undefined ? {} : { setup: async (owner) => { await ctx.agentPresets.mount(owner, preset) } }),
  })
  return { ctx, create }
}

async function cuaPromptText(ctx: Context, scope?: Context['agents'] extends { get(id: never): infer A } ? A : never) {
  const assembly = await ctx.systemPrompt.assemble(scope === undefined ? undefined : { scope })
  return assembly.sections.find(section => section.name === CUA_PROMPT_SECTION_NAME)?.text
}

it('discloses raw PTC and program CUA guidance 1:1 through the unified computer-use skill by default', async () => {
  const { ctx, create } = await setup()
  ctx.provide('ptcRuntime', { programFormat: 'function-body', retainsState: true })
  await ctx.use(provider, {})

  const ptcHandle = await create('cua-ptc', 'ptc')
  const rawSection = await cuaPromptText(ctx, ptcHandle.agent)
  expect(rawSection).toContain('skill({ name: "computer-use" })')
  expect(rawSection).not.toContain('tools.skill')
  expect(rawSection).not.toContain(RAW_GUIDANCE)
  expect(await ctx.skills.get('cua', { scope: ptcHandle.agent })).toBeUndefined()

  const rawSkill = await ctx.skills.get('computer-use', { scope: ptcHandle.agent })
  expect(rawSkill).toBeDefined()
  expect(rawSkill?.description).toBe(COMPUTER_USE_DISCLOSURE_DESCRIPTION)
  expect(rawSkill?.invocation).toEqual({ modelInvocable: true, userInvocable: true })
  expect(rawSkill?.source).toBe('runtime')
  expect(rawSkill?.content).toContain(COMPUTER_USE_RULES)
  expect(rawSkill?.content).toContain(`${RAW_GUIDANCE}${EXPECTED_RAW_TAIL}`)
  expect(rawSkill?.content).toContain('connectCua(() => tools.cua)')

  const stdHandle = await create('cua-std', 'standard')
  const programSection = await cuaPromptText(ctx, stdHandle.agent)
  expect(programSection).toContain('cua_run_code')
  expect(programSection).toContain('skill({ name: "computer-use" })')
  expect(programSection).not.toContain(PROGRAM_GUIDANCE)

  const programSkill = await ctx.skills.get('computer-use', { scope: stdHandle.agent })
  expect(programSkill?.content).toBe(`# CUA API reference and platform rules\n\n${EXPECTED_PROGRAM_TEXT}\n\n${COMPUTER_USE_RULES}`)

  await ctx.agentPresets.select(ptcHandle.agent, 'standard')
  expect(await cuaPromptText(ctx, ptcHandle.agent)).toContain('cua_run_code')
  expect((await ctx.skills.get('computer-use', { scope: ptcHandle.agent }))?.content).toBe(`# CUA API reference and platform rules\n\n${EXPECTED_PROGRAM_TEXT}\n\n${COMPUTER_USE_RULES}`)

  await ctx.agentPresets.select(ptcHandle.agent, 'ptc')
  expect(await cuaPromptText(ctx, ptcHandle.agent)).toContain('skill({ name: "computer-use" })')
  expect((await ctx.skills.get('computer-use', { scope: ptcHandle.agent }))?.content).toContain(`${RAW_GUIDANCE}${EXPECTED_RAW_TAIL}`)

  await ptcHandle.dispose()
  expect((await ctx.skills.get('computer-use', { scope: stdHandle.agent }))?.content).toBe(`# CUA API reference and platform rules\n\n${EXPECTED_PROGRAM_TEXT}\n\n${COMPUTER_USE_RULES}`)
})

it('falls back to full inline guidance when skills service or skill tool is unavailable', async () => {
  const withoutSkillTool = await setup({ withSkills: true, withSkillTool: false })
  await withoutSkillTool.ctx.use(provider, {})
  const noToolHandle = await withoutSkillTool.create('no-skill-tool', 'ptc')
  expect(await cuaPromptText(withoutSkillTool.ctx, noToolHandle.agent)).toBe(`${RAW_GUIDANCE}${EXPECTED_RAW_TAIL}`)
  expect((await withoutSkillTool.ctx.skills.get('computer-use', { scope: noToolHandle.agent }))?.content).toBe(COMPUTER_USE_RULES)

  const withoutSkills = await setup({ withSkills: false, withSkillTool: false })
  await withoutSkills.ctx.use(provider, {})
  const noServiceHandle = await withoutSkills.create('no-skills', 'standard')
  expect(await cuaPromptText(withoutSkills.ctx, noServiceHandle.agent)).toBe(EXPECTED_PROGRAM_TEXT)

  const globalFallback = await setup({ withSkills: true, withSkillTool: false, withPresets: false })
  await globalFallback.ctx.use(provider, { agentPreset: false })
  const globalFallbackAgent = await globalFallback.create('globalFallback')
  expect(await cuaPromptText(globalFallback.ctx, globalFallbackAgent.agent)).toBe(`${RAW_GUIDANCE}${EXPECTED_RAW_TAIL}`)
  const globalFallbackSkill = await globalFallback.ctx.skills.get('computer-use', { scope: globalFallbackAgent.agent })
  expect(globalFallbackSkill?.content).toBe(COMPUTER_USE_RULES)

  const globalNoRules = await setup({ withSkills: true, withSkillTool: false, withPresets: false })
  await globalNoRules.ctx.use(provider, { agentPreset: false, offerSkill: false })
  const globalNoRulesAgent = await globalNoRules.create('globalNoRules')
  expect(await cuaPromptText(globalNoRules.ctx, globalNoRulesAgent.agent)).toBe(`${RAW_GUIDANCE}${EXPECTED_RAW_TAIL}`)
  expect(await globalNoRules.ctx.skills.get('computer-use', { scope: globalNoRulesAgent.agent })).toBeUndefined()
})

it('supports all combinations of progressiveDisclosure and offerSkill', async () => {
  const inlineWithRules = await setup()
  await inlineWithRules.ctx.use(provider, { progressiveDisclosure: false, offerSkill: true })
  const inlineRulesHandle = await inlineWithRules.create('inline-rules', 'ptc')
  expect(await cuaPromptText(inlineWithRules.ctx, inlineRulesHandle.agent)).toBe(`${RAW_GUIDANCE}${EXPECTED_RAW_TAIL}`)
  const rulesOnly = await inlineWithRules.ctx.skills.get('computer-use', { scope: inlineRulesHandle.agent })
  expect(rulesOnly?.content).toBe(COMPUTER_USE_RULES)
  expect(rulesOnly?.invocation).toEqual({ modelInvocable: true, userInvocable: true })

  const apiOnlySkill = await setup()
  apiOnlySkill.ctx.provide('ptcRuntime', { programFormat: 'function-body', retainsState: true })
  await apiOnlySkill.ctx.use(provider, { progressiveDisclosure: true, offerSkill: false })
  const apiOnlyHandle = await apiOnlySkill.create('api-only-skill', 'ptc')
  expect(await cuaPromptText(apiOnlySkill.ctx, apiOnlyHandle.agent)).toContain('skill({ name: "computer-use" })')
  expect(await cuaPromptText(apiOnlySkill.ctx, apiOnlyHandle.agent)).not.toContain(RAW_GUIDANCE)
  const disclosedApiOnly = await apiOnlySkill.ctx.skills.get('computer-use', { scope: apiOnlyHandle.agent })
  expect(disclosedApiOnly?.description).toBe(COMPUTER_USE_API_ONLY_DESCRIPTION)
  expect(disclosedApiOnly?.invocation).toEqual({ modelInvocable: true, userInvocable: false })
  expect(disclosedApiOnly?.content).toContain(`${RAW_GUIDANCE}${EXPECTED_RAW_TAIL}`)
  expect(disclosedApiOnly?.content).not.toContain(COMPUTER_USE_RULES)

  const inlineNoSkill = await setup()
  await inlineNoSkill.ctx.use(provider, { progressiveDisclosure: false, offerSkill: false })
  const noSkillHandle = await inlineNoSkill.create('inline-no-skill', 'ptc')
  expect(await cuaPromptText(inlineNoSkill.ctx, noSkillHandle.agent)).toBe(`${RAW_GUIDANCE}${EXPECTED_RAW_TAIL}`)
  expect(await inlineNoSkill.ctx.skills.get('computer-use', { scope: noSkillHandle.agent })).toBeUndefined()
})

it('supports uncomposed agentPreset: false registration and cleans up the runtime skill on unload', async () => {
  const { ctx } = await setup({ withPresets: false })
  ctx.provide('ptcRuntime', { programFormat: 'function-body', retainsState: true })
  const mounted = ctx.use(provider, { agentPreset: false })
  await mounted

  const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>('raw-uncomposed') })
  const prompt = await cuaPromptText(ctx, agent)
  expect(prompt).toContain('skill({ name: "computer-use" })')
  expect(prompt).not.toContain('tools.skill')
  expect(await ctx.skills.get('cua')).toBeUndefined()
  const globalSkill = await ctx.skills.get('computer-use', { scope: agent })
  expect(globalSkill?.content).toContain(COMPUTER_USE_RULES)
  expect(globalSkill?.content).toContain(`${RAW_GUIDANCE}${EXPECTED_RAW_TAIL}`)

  await mounted.dispose()
  expect(await ctx.skills.get('computer-use', { scope: agent })).toBeUndefined()
})

it('discloses via tools.skill when PtcToolRegistry replaces the top-level tool root', async () => {
  const withSkill = await setup()
  withSkill.ctx.provide('ptcRuntime', { language: 'typescript', programFormat: 'function-body', retainsState: true })
  await withSkill.ctx.use(provider, {})
  const ptcHandle = await withSkill.ctx.agents.create({
    sessionId: brandString<SessionId>('ptc-root-cua'),
    setup: async (owner) => {
      await withSkill.ctx.agentPresets.mount(owner, 'ptc')
      new PtcToolRegistry(owner, { name: 'run_code' }).mountRoot()
    },
  })
  expect(withSkill.ctx.tools.get('skill', ptcHandle.agent)).toBeUndefined()
  const toolStep = ToolStep.capture(withSkill.ctx.tools, ptcHandle.agent)
  const assembly = await withSkill.ctx.systemPrompt.assemble({ scope: ptcHandle.agent, toolStep })
  const section = assembly.sections.find(item => item.name === CUA_PROMPT_SECTION_NAME)?.text
  expect(section).toContain('inspect(await tools.skill({ name: "computer-use" }))')
  expect(section).not.toContain(RAW_GUIDANCE)

  const stdPtcHandle = await withSkill.ctx.agents.create({
    sessionId: brandString<SessionId>('ptc-root-cua-standard'),
    setup: async (owner) => {
      await withSkill.ctx.agentPresets.mount(owner, 'standard')
      new PtcToolRegistry(owner, { name: 'run_code' }).mountRoot()
    },
  })
  const stdToolStep = ToolStep.capture(withSkill.ctx.tools, stdPtcHandle.agent)
  const stdAssembly = await withSkill.ctx.systemPrompt.assemble({ scope: stdPtcHandle.agent, toolStep: stdToolStep })
  const stdSection = stdAssembly.sections.find(item => item.name === CUA_PROMPT_SECTION_NAME)?.text
  expect(stdSection).toContain('cua_run_code')
  expect(stdSection).toContain('inspect(await tools.skill({ name: "computer-use" }))')

  const withoutSkill = await setup({ withSkillTool: false })
  withoutSkill.ctx.provide('ptcRuntime', { language: 'typescript', programFormat: 'function-body', retainsState: true })
  await withoutSkill.ctx.use(provider, {})
  const fallbackHandle = await withoutSkill.ctx.agents.create({
    sessionId: brandString<SessionId>('ptc-root-no-skill'),
    setup: async (owner) => {
      await withoutSkill.ctx.agentPresets.mount(owner, 'ptc')
      new PtcToolRegistry(owner, { name: 'run_code' }).mountRoot()
    },
  })
  const fallbackStep = ToolStep.capture(withoutSkill.ctx.tools, fallbackHandle.agent)
  const fallbackAssembly = await withoutSkill.ctx.systemPrompt.assemble({ scope: fallbackHandle.agent, toolStep: fallbackStep })
  const fallbackSection = fallbackAssembly.sections.find(item => item.name === CUA_PROMPT_SECTION_NAME)?.text
  expect(fallbackSection).toContain(`${RAW_GUIDANCE}${EXPECTED_RAW_TAIL}`)
})

it('falls back to inline guidance when another skill shadows computer-use or disables model invocation', async () => {
  const { ctx, create } = await setup()
  await ctx.use(provider, { agentPreset: false })
  const { agent } = await create('shadow', 'ptc')
  expect(await cuaPromptText(ctx, agent)).toContain('skill({ name: "computer-use" })')

  const removeShadow = agent.ctx.get('skills')!.registerProvider(() => ({
    name: 'workspace',
    list: () => Promise.resolve([{
      name: 'computer-use',
      description: 'Shadowed CUA skill.',
      invocation: { modelInvocable: false, userInvocable: true },
      provider: 'workspace',
      source: 'project',
      rank: 100,
      locator: 'computer-use',
    }]),
    get: entry => Promise.resolve({ ...entry, content: 'shadowed' }),
  }))
  expect(await cuaPromptText(ctx, agent)).toContain(RAW_GUIDANCE)

  removeShadow()
  const removeForeign = agent.ctx.get('skills')!.registerProvider(() => ({
    name: 'workspace',
    list: () => Promise.resolve([{
      name: 'computer-use',
      description: 'Foreign CUA skill.',
      invocation: { modelInvocable: true, userInvocable: false },
      provider: 'workspace',
      source: 'project',
      rank: 100,
      locator: 'computer-use',
    }]),
    get: entry => Promise.resolve({ ...entry, content: 'foreign' }),
  }))
  expect(await cuaPromptText(ctx, agent)).toContain(RAW_GUIDANCE)

  removeForeign()
  expect(await cuaPromptText(ctx, agent)).toContain('skill({ name: "computer-use" })')
})
