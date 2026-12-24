/** Profile files, Loader, HMR, AgentLoop, skills and the card service are real; only model output is scripted. */
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import { boot, initProfile, loadProfileDirectory, readProfilePatches, readProfileManifest, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import Hmr from '@deepseek-ai/dsh-hmr'
import PluginManager from '@deepseek-ai/dsh-plugin-manager'
import { listedInPlugins } from '@deepseek-ai/dsh-plugin-manager/catalog'
import { CONNECTOR_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { type SessionId } from '@deepseek-ai/dsh-session'
import Sessions from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import Projections from '@deepseek-ai/dsh-session-projection'
import Agents from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { LlmAdapter, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import Skills from '@deepseek-ai/dsh-skill'
import Access from '@deepseek-ai/dsh-api-remote-access'
import * as ActionCards from '@deepseek-ai/dsh-action-cards'
import * as Recommendations from '../src/index.ts'
import { ACTION, logProposal } from './fixture.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

class Model extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'Continuing the requested task.' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Continuing the requested task.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** A shipped optional plugin that Plugins lists, so the cards enable it; the installation provides it switched off. */
const VOICE_INPUT = '@deepseek-ai/dsh-experimental-voice-input-bundle'
/** The manifest of the installation that `dsh` ships, whose dependencies hold every optional plugin. */
const SHIPPED = fileURLToPath(new URL('../../../../apps/cli/package.json', import.meta.url))

/**
 * Boot a profile whose base bundle composes the real services, with {@link VOICE_INPUT} in the installation and `connector`,
 * when given, as a profile dependency that is switched off. `installAnchor` names another installation's manifest.
 */
async function bootProfile({ connector, installAnchor, profileName = 'test' }: {
  connector?: string
  installAnchor?: string
  profileName?: string
} = {}) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-recommendations-'))
  let owner: Context | undefined
  onTestFinished(async () => { await owner?.fiber.dispose(); await rm(home, { recursive: true, force: true }) })
  const dir = join(home, 'profiles', profileName)
  const fixtureAnchor = join(home, 'package.json')
  await writeFile(fixtureAnchor, JSON.stringify({ name: 'installation', dependencies: { [VOICE_INPUT]: '1.0.0' } }))
  const anchor = installAnchor ?? fixtureAnchor
  initProfile(dir, ['fixture-base'])
  async function bundle(root: string, name: string, patch: string) {
    const path = join(root, 'node_modules', name)
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'package.json'), JSON.stringify({
      name, version: '1.0.0', description: 'Dictate messages',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(path, 'cordis.patch.yml'), patch)
    return path
  }
  /** A bundle whose one row, `id`, provides `service` once the bundle is switched on. */
  async function probe(root: string, name: string, id: string, service: string) {
    const path = await bundle(root, name, JSON.stringify([{ insert: [{ id, name: './plugin.mjs' }] }]))
    await writeFile(join(path, 'plugin.mjs'), `export function apply(ctx) { ctx.provide(${JSON.stringify(service)}, true) }\n`)
  }
  await bundle(dir, 'fixture-base', await readFile(new URL('./fixtures/cordis.yml', import.meta.url), 'utf8'))
  await probe(home, VOICE_INPUT, 'recommendation-probe', 'recommendationProbe')
  if (connector !== undefined) {
    // Bundle directories resolve from the installation first, where this copy then stands in for the workspace's own
    // connector package; declaring it in the profile makes it an installed bundle whose selection stays off.
    await probe(home, connector, 'connector-probe', 'connectorProbe')
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
    manifest.dependencies[connector] = '1.0.0'
    await writeFile(join(dir, 'package.json'), JSON.stringify(manifest))
  }
  await writeFile(join(dir, 'cordis.yml'), '[]\n')
  const profile: ProfileContext = {
    name: profileName, dir, home, cwd: home, patchPath: join(dir, 'cordis.patch.yml'), installAnchor: anchor,
    startedBundles: loadProfileDirectory('test', dir, anchor).layers.map(layer => layer.packageName),
    overlayPaths: [], telemetryDisabledEnv: undefined,
  }
  const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), (ctx) => {
    owner = ctx
    ctx.provide('profileContext', profile)
    ctx.provide('appReady', { onReady: (listener) => { listener(); return () => {} } })
    Object.assign(ctx.loader.builtins, {
      sessions: Sessions, sessionData: PersistedSessionDataService, projections: Projections, llm: Llm, prompt: SystemPrompt, tools: Tools,
      executor: NativeToolRegistry, skills: Skills, agents: Agents, loop: AgentLoop, access: Access, manager: PluginManager,
      actionCards: ActionCards, recommendations: Recommendations,
    })
  })
  await ctx.plugin(Timer)
  await ctx.plugin(Hmr, { root: [], ignored: [], debounce: 0 })
  await ctx.hmr.runExclusive(async () => {})
  expect([...ctx.loader.entries()].filter(entry => entry.options.id === 'action-cards')).toHaveLength(1)
  return { ctx, dir }
}

it.each(['normal', 'consumer-unload'] as const)('enables through the real Loader/HMR queue: %s', async (scenario) => {
  const { ctx, dir } = await bootProfile()
  const name = VOICE_INPUT
  const model = new Model()
  ctx.llm.registerAdapter(['mock'], model)
  const { agent } = await ctx.agents.create({
    sessionId: brandString<SessionId>('recommendation-live'),
    agentOptions: { provider: 'mock', model: 'test' },
  })
  const cardId = logProposal(ctx, agent, 'card-live', { title: 'Voice input', brief: 'Dictate a message', details: { name } })
  expect((await ctx.skills.list()).map(skill => skill.name)).toContain('official-plugins')
  expect(readProfileManifest('test', dir).dsh?.profile?.bundles).not.toContain(name)
  if (scenario === 'consumer-unload') {
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    onTestFinished(() => { release.resolve(undefined) })
    const reload = ctx.hmr.runExclusive(async () => {
      entered.resolve(undefined)
      await release.promise
      const fiber = [...ctx.loader.entries()].find(entry => entry.options.name === 'cordis:recommendations')?.fiber
      expect(fiber).toBeDefined()
      await fiber!.dispose()
    })
    await entered.promise
    const exclusive = vi.spyOn(ctx.hmr, 'runExclusive')
    const action = ctx.actionCards.act(agent, cardId, 'enable')
    await vi.waitFor(() => { expect(exclusive).toHaveBeenCalledOnce() })
    release.resolve(undefined)
    await reload
    expect(await action).toEqual({ status: 'unconfirmed', reason: 'closing' })
    expect(ctx.actionCards.view(agent.session).decisions[cardId]).toEqual({ cardId, action: ACTION, phase: 'unconfirmed' })
    expect(ctx.get('pluginRecommendations')).toBeUndefined()
    expect(await ctx.skills.list()).toEqual([])
    await ctx.hmr.runExclusive(async () => {})
    expect(readProfileManifest('test', dir).dsh?.profile?.bundles).toContain(name)
    expect((await ctx.pluginManager.listBundles()).find(bundle => bundle.name === name)?.enabled).toBe(true)
    expect(model.requests).toHaveLength(0)
    return
  }
  const enabled = { cardId, action: ACTION, phase: 'enabled' }
  expect(await ctx.actionCards.act(agent, cardId, 'enable')).toEqual({ status: 'settled', decision: enabled })
  expect(readProfileManifest('test', dir).dsh?.profile?.bundles).toContain(name)
  expect([...ctx.loader.entries()].find(entry => entry.options.id === 'recommendation-probe')?.fiber).toBeDefined()
  expect((await ctx.pluginManager.listBundles()).find(bundle => bundle.name === name)?.enabled).toBe(true)
  // The outcome reaches the model with the next request; enabling starts no turn by itself.
  expect(agent.status).toBe('idle')
  expect(model.requests).toHaveLength(0)
  expect(ctx.actionCards.view(agent.session).decisions[cardId]).toEqual(enabled)
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Thanks.' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  expect(model.requests).toHaveLength(1)
  expect(JSON.stringify(model.requests[0]?.messages)).toContain('enabled means the plugin is on now')
})

it('composes the skill\'s catalog entry from the real profile, and again after a Plugin Manager change', async () => {
  const linear = '@deepseek-ai/dsh-linear'
  const { ctx } = await bootProfile({ connector: linear })
  const entry = async () => (await ctx.skills.list()).find(skill => skill.name === 'official-plugins')?.description
  // Linear is installed and switched off, so a card could still offer it beside the six connectors the profile lacks.
  expect(await entry()).toContain('; or a task needs Feishu, WeCom, DingTalk, Tencent Meeting, Notion, Tencent Docs or Linear. ')
  expect((await ctx.pluginManager.setBundleEnabled(linear, true)).application).toBe('applied')
  expect([...ctx.loader.entries()].find(item => item.options.id === 'connector-probe')?.fiber).toBeDefined()
  expect(await entry()).toContain('; or a task needs Feishu, WeCom, DingTalk, Tencent Meeting, Notion or Tencent Docs. ')
})

it.each([
  ['desktop', true],
  ['web', false],
])('catalogs from the shipped installation exactly the plugins that Plugins lists: %s', async (profileName, desktop) => {
  const { ctx } = await bootProfile({ installAnchor: SHIPPED, profileName })
  const connectors: readonly string[] = CONNECTOR_BUNDLES
  const shipped = (await ctx.pluginManager.listBundles()).filter(bundle => bundle.optional)
  const skill = await ctx.skills.get('official-plugins')
  const catalog = JSON.parse(skill!.content.split('## Official plugins\n\n')[1]!) as { name: string }[]
  expect(catalog.map(entry => entry.name).filter(item => !connectors.includes(item)))
    .toEqual(shipped.filter(bundle => listedInPlugins(bundle, desktop)).map(bundle => bundle.name))
})
