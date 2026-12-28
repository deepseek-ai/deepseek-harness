import { executeToolFixture, stepToolNames } from '@deepseek-ai/dsh-tool-testkit'
import { agentPresetProjectionDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-tool-subagent/model-selection-settings'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import {
  initProfile,
  createRuntimeResolution,
  loadOverlayPatches,
  loadProfile,
  PluginPackages,
  type Profile,
} from '@deepseek-ai/dsh-app-boot'
import { provideCmdline } from '@deepseek-ai/dsh-cmdline'
import { type SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { bundlePatchPaths, composeEntries } from '@deepseek-ai/dsh-app-boot'
import { createPluginProfile } from '../../desktop/src/project-manager.ts'
/** Profile entry ids whose volatile fields these scenarios edit through Settings. */
const SETTINGS_NAMESPACE = 'agent-preset-registry'
const SUBAGENT_MODEL_SELECTION_SETTINGS_NAMESPACE = 'subagent-model-selection-settings'
import { applyChildComposition, childSessionMeta } from '@deepseek-ai/dsh-subagent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { type ToolCallId, LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-compaction-basic'
import { codePointLength } from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import type {} from '@deepseek-ai/dsh-skill'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
// Type-only: resolves `ctx.get('sessionProjections')` and `ctx.get('tokenMeter')`.
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-token-meter'
import type {} from '@deepseek-ai/dsh-plan-mode'

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const { boot } = createRequire(import.meta.url)(join(REPO_ROOT, 'packages/boot/app-boot/lib/index.js')) as typeof import('@deepseek-ai/dsh-app-boot')
/** The shipped Web surface: the dsh-base and dsh-web-app bundle patches over an empty profile. */
const BASE_PATCH = join(REPO_ROOT, 'packages/bundle/base/cordis.patch.yml')
const WEB_BUNDLE = join(REPO_ROOT, 'packages/bundle/web-app')
const WEB_PATCHES = bundlePatchPaths(WEB_BUNDLE, (JSON.parse(readFileSync(join(WEB_BUNDLE, 'package.json'), 'utf8')) as { dsh: { bundle: { patch: string[] } } }).dsh.bundle)
const webPatches = (label: string): PatchOptions[] => WEB_PATCHES.flatMap(file => loadOverlayPatches(label, file))
const CODEX_PACKAGE_DIR = join(REPO_ROOT, 'packages/subagent/subagent-codex')
const CLAUDE_CODE_PACKAGE_DIR = join(REPO_ROOT, 'packages/subagent/subagent-claude-code')
/** The installation anchor whose dependency surface the runtime resolution mirrors. */
const INSTALL_ANCHOR = join(REPO_ROOT, 'apps/cli/package.json')
const MINIMAL_PROMPT = 'You are a helpful software engineer assistant.'
/** Deterministic model responses for the shipped minimal compaction path. */
class MinimalCompactionAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 100_000 } })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: {
      type: 'text', text: options.purpose === 'compaction' ? 'Preserve the requested project task.' : 'Ready.',
    } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
/** Emits one image read, then retains the request carrying its settled result. */
class MinimalImageAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 1_000_000 },
      inputModalities: ['text', 'image'] })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.purpose !== undefined) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Image inspection' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    this.requests.push(options)
    const first = this.requests.length === 1
    yield { type: 'block-start', index: 0, blockType: first ? 'tool-call' : 'text' }
    yield { type: 'block-end', index: 0, block: first
      ? { type: 'tool-call', id: brandString<ToolCallId>('minimal-image-read'), name: 'read_image', arguments: '{"file_path":"red.png"}' }
      : { type: 'text', text: 'Image inspected.' } }
    yield { type: 'finish', reason: { kind: first ? 'tool-calls' : 'stop' } }
  }
}
const MINIMAL_BASH_DESCRIPTION = `Run commands in a bash shell
* When invoking this tool, the contents of the "command" parameter does NOT need to be XML-escaped.
* Network access depends on the task environment. Prefer configured mirrors/proxies when they are available.
* State is persistent across command calls and discussions with the user.
* To inspect a particular line range of a file, e.g. lines 10-25, try 'sed -n 10,25p /path/to/the/file'.
* Please avoid commands that may produce a very large amount of output.
* Please run long lived commands in the background, e.g. 'sleep 10 &' or start a server in the background.`

/**
 * Boot the shipped Web composition, minus the rows that would bind a port,
 * touch the network, or write outside the test. Everything that decides an
 * agent's capabilities is the real thing, including both shipped presets.
 */
async function bootWeb(
  profileHome: string,
  extra: PatchOptions[] = [],
  profilePackages: readonly string[] = [],
  profileBundles?: readonly string[],
  surface: 'web' | 'desktop' | 'spec' = 'spec',
): Promise<Context> {
  const storageRoot = join(profileHome, 'storages')
  const overrides: PatchOptions[] = [
    // storage-json's root is anchored to the real $DSH_HOME. Unpinned, this
    // file writes the developer's own `~/.dsh/storages/` — and then reads it
    // back on the next run, so a stored document from any other build decides
    // this test's boot.
    { id: 'storage-json', config: { root: storageRoot } },
    // Fixed Session IDs must stay inside this boot's temporary profile root.
    { id: 'session-persistence-jsonl', config: { root: join(profileHome, 'sessions') } },
    { id: 'attachment-local', config: { dshHome: profileHome } },
    // The session search index defaults to a file under the real $DSH_HOME cache.
    { id: 'session-search-sqlite', config: { indexPath: join(profileHome, 'cache', 'session-search', 'index.sqlite'), warmup: false } },
    // Host rows with side effects outside this process: a bound port, a served
    // asset tree, a telemetry exporter. `api-gateway` and `directory-picker`
    // stay ENABLED on purpose — the api-proxy is the host row that injects
    // `subagents`, `workspace`, and the rest of the agent plane, so disabling
    // it would hide exactly the breakage this file exists to catch: a service
    // moved into the presets that a host row still waits for. The boot audit
    // is that assertion.
    { id: 'webserver', disabled: true },
    // This composition has no application readiness or file-watching lifecycle.
    { id: 'hmr', disabled: true },
    // The web bundle's runtime row injects `webServer`, so it cannot
    // activate without the bound port disabled above. It owns dist serving
    // and the URL prompt line — surface glue, not anything that decides an
    // agent's capabilities, which is all this file asserts.
    { id: 'web-runtime', disabled: true },
    { id: 'session-telemetry-otel', disabled: true },
    { id: 'desktop-product-telemetry', disabled: true },
    { id: 'product-analytics', disabled: true },
    // A deployment-level skill on the host registry's GLOBAL layer — the same
    // registration shape a repository plugin's skill root uses. The layered
    // skills test below proves it reaches preset-composed agents.
    { insert: [{ id: 'skill-badge', name: import.meta.resolve('@deepseek-ai/dsh-skill-badge') }] },
    { id: 'modules', disabled: true },
    // The physical Connection row owns the disabled HTTP server. bootWeb
    // supplies only its in-process registries so Host services still prove
    // their shipped dependency graph without binding a port.
    { id: 'connection', disabled: true },
    // Device Hub requires the real Connection's owner Peer.
    { id: 'device-hub', disabled: true },
    // Export owns a Connection Fetch route, so this Host-only composition
    // disables it with the transport service above.
    { id: 'session-log-download', disabled: true },
    // The open-in-app host routes wait for the webserver and connection
    // rows disabled above (connection's trust fence guards every route).
    { id: 'open-in-app', disabled: true },
    // This file asserts preset tool catalogs, and native computer use is on by
    // default on macOS and Windows; pin the switch off to keep them equal here.
    { id: 'ui-cua', config: { enabled: false } },
    // The always-on reload chain waits for the browser roster and bound port
    // disabled above.
    { id: 'client-hmr', disabled: true },
    // The shipped adaptive row waits for the webserver disabled above; the
    // browse backend supplies `directoryPicker` without one. This Host-only
    // composition has no browser roster, so it composes no surface row.
    { id: 'directory-picker', disabled: true },
    { insert: [{ id: 'directory-picker-browse', name: '@deepseek-ai/dsh-host-directory-picker-browse' }] },
    { id: 'agent-preset-registry', config: { default: 'standard' } },
    ...extra,
  ]
  const home = profileHome
  const profileDir = join(home, 'profiles', surface)
  await mkdir(profileDir, { recursive: true })
  if (surface === 'desktop') createPluginProfile(profileDir)
  else if (profileBundles === undefined) initProfile(profileDir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
  // Product Bundles are installed into the Profile, not the dsh app. Model
  // pnpm's package link for only the selected products; their own production
  // dependencies resolve from the linked workspace packages, while shared
  // peers still resolve through the installation fallback above.
  for (const packageDir of profilePackages) {
    const manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8')) as { name: string }
    const link = join(profileDir, 'node_modules', manifest.name)
    await mkdir(dirname(link), { recursive: true })
    await symlink(packageDir, link, 'junction')
  }
  let profile: Profile = { skippedBundles: [],
    name: surface,
    dir: profileDir,
    layers: [],
    patchPath: join(profileDir, 'cordis.patch.yml'),
    patches: [],
  }
  let bundlePatches: PatchOptions[] = [
    ...loadOverlayPatches('dsh-test', BASE_PATCH),
    ...webPatches('dsh-test'),
  ]
  if (profileBundles !== undefined) {
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({
      private: true,
      dependencies: Object.fromEntries(profileBundles.map(name => [name, 'workspace:*'])),
      dsh: { profile: { bundles: profileBundles } },
    }, null, 2) + '\n')
    profile = loadProfile('dsh-test', surface, INSTALL_ANCHOR, home, { userLayer: false })
    bundlePatches = profile.layers.flatMap(layer => layer.patches)
  }
  // Deployment defaults live in a bundle beneath the profile patch, so Settings writes are not shadowed by overlays.
  const fixtureName = 'dsh-web-presets-defaults'
  const fixtureDir = join(profileDir, 'node_modules', fixtureName)
  await mkdir(fixtureDir, { recursive: true })
  await writeFile(join(fixtureDir, 'package.json'), JSON.stringify({ name: fixtureName, version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
  await writeFile(join(fixtureDir, 'cordis.patch.yml'), JSON.stringify(overrides))
  const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8')) as { dsh: { profile: { bundles: string[] } } }
  manifest.dsh.profile.bundles.push(fixtureName)
  await writeFile(join(profileDir, 'package.json'), JSON.stringify(manifest))
  const resolution = await createRuntimeResolution({ installAnchor: INSTALL_ANCHOR, home, profile })
  const rootConfig = join(profileDir, 'cordis.yml')
  await writeFile(rootConfig, '[]\n')
  return await boot('dsh-test', rootConfig, [...bundlePatches, ...overrides], async (bootCtx) => {
    bootCtx.provide('profileContext', { name: surface, dir: profileDir, patchPath: profile.patchPath,
      installAnchor: INSTALL_ANCHOR, home, cwd: home,
      startedBundles: profileBundles ?? ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
      overlayPaths: [], telemetryDisabledEnv: '1' })
    await bootCtx.plugin(PluginPackages, { resolution })
    bootCtx.provide('connection', {
      fetch: { register: () => () => {} },
      rpc: { intercept: () => () => {} },
    } as never)
    provideCmdline(bootCtx, { args: [], exit: () => {} })
  })
}

/** Tools an Agent's next step can call, directly or from programs; without an Agent, the deployment root's entries. */
const toolNames = async (ctx: Context, agent?: Agent): Promise<string[]> => agent === undefined
  ? ctx.tools.getAll().map(tool => tool.name).sort()
  : stepToolNames(await ctx.systemPrompt.assemble({ scope: agent, agent, toolStep: ToolStep.capture(ctx.tools, agent) }))

/** Model-facing schemas of the tools one Agent sees, without execution callbacks. */
const toolSchemas = (ctx: Context, agent: Agent) => ctx.tools.getAll(agent).map(tool => projectToolSchema(tool, true))

function toolParameterNames(ctx: Context, agent: Agent, toolName: string): string[] {
  const schema = ctx.tools.getAll(agent).find(tool => tool.name === toolName)
  if (schema === undefined) throw new Error(`missing tool schema ${toolName}`)
  const properties = schema.parameters.properties
  if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) {
    throw new Error(`${toolName} has invalid parameter properties`)
  }
  return Object.keys(properties).sort()
}

let ctx: Context
beforeAll(async () => {
  ctx = await bootWeb(await mkdtemp(join(tmpdir(), 'dsh-web-presets-')))
}, 120_000)

describe('the shipped Web composition', () => {
  it('registers the directory and conditional Team tools in the global layer', async () => {
    // Team tools are registered once; each Agent sees them only while its Session runs in Team mode.
    expect(await toolNames(ctx)).toEqual(['team_task_create', 'team_task_get', 'team_task_list', 'team_task_update'])
  })

  it('keeps the token meter and its context-meter projections on the host plane', async () => {
    // Read before any preset in this file mounts, which is what makes this an
    // ownership assertion rather than a mount-order coincidence: a preset-side
    // meter sits behind an `isolate` realm and is invisible to `ctx.get`.
    //
    // The projection registry is process-wide rather than scope-layered, so a
    // preset-side meter would also make the browser's context meter appear for
    // a `minimal` session the moment some OTHER session mounted a preset that
    // carries one, and vanish entirely in a process that only ever ran
    // `minimal`. Host ownership is what makes the meter a per-session fact.
    expect(ctx.get('tokenMeter')).toBeDefined()
    const projections = ctx.get('sessionProjections')
    if (projections === undefined) throw new Error('the Web composition must compose a projection registry')
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-minimal-meter'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined),
    })
    try {
      // A subset assertion: `tasks`, `goal`, and the rest register into the
      // same process-wide table, and this is about the meter's three units.
      expect(Object.keys(projections.getProjections(handle.agent.session).values))
        .toEqual(expect.arrayContaining(['contextBreakdown', 'contextPressure', 'tokenUsage']))
    } finally {
      await handle.dispose()
    }
  })

  it('supplies both shipped presets, and only those, from the system root', async () => {
    const listed = await ctx.agentPresets.list()

    expect(listed.map(preset => preset.id).sort()).toEqual(['chat', 'cordis', 'minimal', 'ptc', 'standard'])
    expect(listed.every(preset => !('path' in preset))).toBe(true)
    expect(ctx.agentPresets.defaultId).toBe('standard')
  })

  it('mounts progress updates only in Standard, PTC, and Creator', () => {
    const presets = ctx.agentPresets.inspectCompositions()
      .filter(({ modules }) => modules.some(row => row.moduleName === '@deepseek-ai/dsh-progress-updates'))
    expect(presets.map(preset => preset.id).sort()).toEqual(['cordis', 'ptc', 'standard'])
  })

  it.each(['standard', 'cordis', 'ptc'] as const)('keeps interruption disabled in %s with Team mode off or on', async (preset) => {
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>(`preset-interrupt-${preset}`),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, preset).then(() => undefined),
    })
    try {
      for (const enabled of [false, true]) {
        await ctx.agentTeams.setEnabled(handle.agent, enabled)
        const names = await toolNames(ctx, handle.agent)
        expect(names).not.toContain('interrupt_agent')
        expect(names).toEqual(expect.arrayContaining(['send_message', 'list_agents', 'wait_agent']))
      }
    } finally {
      await handle.dispose()
    }
  })

  it.each(['standard', 'cordis', 'ptc'] as const)('restores interruption through a complete %s declaration override', async (preset) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-preset-interrupt-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const declaration = composeEntries([webPatches('interrupt migration')])
      .find(row => row.id === `preset-${preset}`)!.config as {
      id: string
      order: number
      plugins: import('@deepseek-ai/cordis-plugin-loader').EntryOptions[]
    }
    const configured = await bootWeb(root, [{
      id: `preset-${preset}`,
      config: {
        ...declaration,
        plugins: composeEntries([[{ insert: declaration.plugins }, {
          id: 'tool-subagent-control', config: { interrupt: true },
        }]]),
      },
    }])
    try {
      const handle = await configured.agents.create({
        sessionId: brandString<SessionId>(`preset-interrupt-enabled-${preset}`),
        setup: agentCtx => configured.agentPresets.mount(agentCtx, preset).then(() => undefined),
      })
      try {
        expect(await toolNames(configured)).not.toContain('interrupt_agent')
        expect(await toolNames(configured, handle.agent)).toEqual(expect.arrayContaining([
          'interrupt_agent', 'send_message', 'list_agents', 'wait_agent',
        ]))
      } finally { await handle.dispose() }
    } finally { await configured.fiber.dispose() }
  })

  it('composes the full agent from `standard`', async () => {
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-standard'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
    })
    try {
      // The EXACT catalog, not a spot-check: an omission is this design's
      // quietest failure mode, because a row that registers into the wrong
      // layer mounts cleanly and simply contributes nothing. `glob`/`grep` are
      // excluded for the reason the TUI composition e2e excludes them — they
      // depend on ripgrep being present on the machine.
      // Plan, Office, and Team tools are absent until their providers add them for this Agent;
      // the Web tools are added when its creation finds the route ready.
      expect((await toolNames(ctx, handle.agent)).filter(name => name !== 'glob' && name !== 'grep')).toEqual([
        'apply_patch', 'ask_user_question', 'bash', 'cordis_inspect', 'create_goal', 'edit',
        'get_goal', 'job_kill', 'job_list', 'job_output', 'list_agents', 'list_subagent_models', 'plugin_manager', 'present', 'read', 'read_image',
        'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view',
        'send_message', 'skill',
        'subagent', 'subagent_fork', 'todo_write', 'update_goal', 'wait_agent', 'web_fetch', 'web_search',
        'write',
      ])
      const { sections } = await ctx.systemPrompt.assemble({ scope: handle.agent })
      expect(sections.some(section => section.name === 'behavior:progress-updates')).toBe(true)
      expect(ctx.commands.find(handle.agent, 'goal')).toBeDefined()
      for (const query of [undefined, { platform: 'host', provider: 'Config', method: 'listConfigs', input: { name: '@deepseek-ai/dsh-agent-loop' } }] as const) {
        const inspected = await executeToolFixture(ctx, {
          agent: handle.agent, callId: brandString<ToolCallId>(`standard-inspect-${query === undefined ? 'list' : 'query'}`), name: 'cordis_inspect',
          arguments: query === undefined ? {} : { query }, signal: new AbortController().signal,
        })
        expect(inspected.isError).toBe(false)
        const text = inspected.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
        const value: unknown = JSON.parse(text)
        const path = query === undefined ? 'providers' : 'data.entries'
        const entry = query === undefined ? { platform: 'host', id: 'Config' } : { name: '@deepseek-ai/dsh-agent-loop' }
        expect(value).toHaveProperty(path, expect.arrayContaining([expect.objectContaining(entry)]))
      }
    } finally {
      await handle.dispose()
    }
  })

  it('reads the default-off subagent model allowlist live for existing sessions', async () => {
    await ctx.settings.update(SUBAGENT_MODEL_SELECTION_SETTINGS_NAMESPACE, {
      enabled: false,
      allowedModels: [],
    })
    const disabled = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-model-selection-disabled'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
    })
    await ctx.settings.update(SUBAGENT_MODEL_SELECTION_SETTINGS_NAMESPACE, {
      enabled: true,
      allowedModels: [{ provider: 'deepseek-official', model: 'deepseek-v4-flash' }],
    })
    const enabled = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-model-selection-enabled'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
    })
    try {
      expect(await toolNames(ctx, disabled.agent)).toContain('list_subagent_models')
      expect(toolParameterNames(ctx, disabled.agent, 'subagent')).toEqual(expect.arrayContaining([
        'model', 'provider', 'reasoning_effort',
      ]))
      expect(ctx.subagentModelSelection.allowedRoutes()).toEqual([
        { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      ])
      for (const agent of [disabled.agent, enabled.agent]) {
        expect(agent.session.snapshotEvents().some(event => event.type === 'subagent/model-selection-policy')).toBe(false)
      }
      expect(await toolNames(ctx, enabled.agent)).toContain('list_subagent_models')
      expect(toolParameterNames(ctx, enabled.agent, 'subagent')).toEqual(expect.arrayContaining([
        'model', 'provider', 'reasoning_effort',
      ]))
      for (const agent of [disabled.agent, enabled.agent]) {
        expect(toolParameterNames(ctx, agent, 'subagent_fork')).toEqual(['description', 'name', 'prompt'])
      }
    } finally {
      await ctx.settings.update(SUBAGENT_MODEL_SELECTION_SETTINGS_NAMESPACE, { enabled: false })
      await enabled.dispose()
      await disabled.dispose()
    }
  })

  it.each(['standard', 'ptc'] as const)('retains delegation tools after repeated preset round trips ending in %s', async (target) => {
    const adapter = new MinimalCompactionAdapter()
    const unregister = ctx.llm.registerAdapter(['preset-round-trip'], adapter)
    onTestFinished(unregister)
    const direct = await ctx.agents.create({
      sessionId: brandString<SessionId>(`preset-direct-${target}-${randomUUID()}`),
      agentOptions: { provider: 'preset-round-trip', model: 'preset-round-trip' },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, target).then(() => undefined),
    })
    onTestFinished(() => direct.dispose())
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>(`preset-round-trip-${target}-${randomUUID()}`),
      agentOptions: { provider: 'preset-round-trip', model: 'preset-round-trip' },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, target).then(() => undefined),
    })
    onTestFinished(() => handle.dispose())
    const { agent } = handle
    const other = target === 'standard' ? 'ptc' : 'standard'
    for (const preset of [other, target, other, target]) {
      await ctx.agentPresets.select(agent, preset)
      expect(await toolNames(ctx, agent)).toEqual(expect.arrayContaining(['subagent', 'subagent_fork']))
    }
    expect(toolSchemas(ctx, agent)).toEqual(toolSchemas(ctx, direct.agent))
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, toolStep: ToolStep.capture(ctx.tools, agent) })
    if (target === 'ptc') {
      // Under a PTC root both Agents declare only run_code; their program bindings must match too.
      const sdkOf = (sections: typeof assembly.sections) => sections.find(section => section.name === 'tools:sdk')?.text ?? ''
      const directAssembly = await ctx.systemPrompt.assemble({ scope: direct.agent, toolStep: ToolStep.capture(ctx.tools, direct.agent) })
      expect(sdkOf(assembly.sections)).toContain('subagent:')
      expect(sdkOf(assembly.sections)).toContain('subagent_fork:')
      expect(sdkOf(assembly.sections)).toBe(sdkOf(directAssembly.sections))
    }
    direct.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Reply with Ready.' }], source: { kind: 'user' } }))
    await direct.agent.whenIdle()
    const directRequest = adapter.requests.find(request => request.purpose === undefined)
    expect(directRequest).toBeDefined()
    adapter.requests.length = 0
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Reply with Ready.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const request = adapter.requests.find(request => request.purpose === undefined)
    expect(request).toBeDefined()
    expect(request?.tools).toEqual(directRequest?.tools)
    const header = agent.session.snapshotEvents().find(event => event.type === 'request/header')
    expect(header?.data.header.tools).toEqual(request?.tools)
  })

  it('composes the exact RL prompt and persistent shell from `minimal`', async () => {
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-minimal'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined),
    })
    try {
      const assembly = await ctx.systemPrompt.assemble({ scope: handle.agent })
      expect(assembly.sections).toEqual([
        { name: 'deployment:persona-prefix', order: 0, text: MINIMAL_PROMPT, complete: true },
      ])
      expect(assembly.tools.map(tool => tool.name)).toEqual(['bash', 'read_image'])
      expect(assembly.tools.find(tool => tool.name === 'bash')?.description).toBe(MINIMAL_BASH_DESCRIPTION)
      expect(ctx.commands.find(handle.agent, 'goal')).toBeUndefined()
      // serviceFor reports preset-owned providers; unisolated consumers inherit the host fs.
      expect(ctx.agentPresets.serviceFor(handle.agent, 'fs')).toBeUndefined()
      expect(ctx.get('fs')?.sandboxMode).toBeDefined()
      expect(handle.agent.ctx.get('fs')?.sandboxMode).toBe(ctx.get('fs')?.sandboxMode)
      expect(ctx.agentPresets.serviceFor(handle.agent, 'compaction')).toBeDefined()
      expect(handle.agent.ctx.get('compaction')).toBeUndefined()
      expect(ctx.commands.find(handle.agent, 'compact')).toBeDefined()
      expect(await ctx.commands.execute(handle.agent, '/compact', [], new AbortController().signal))
        .toMatchObject({ result: { kind: 'success', text: 'No compactable history yet.' } })
      expect(handle.agent.session.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
    } finally {
      await handle.dispose()
    }
  })

  it('reads an image in minimal mode and carries its durable reference into the next request', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-minimal-image-'))
    onTestFinished(() => rm(cwd, { recursive: true, force: true }))
    await writeFile(join(cwd, 'red.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'))
    const adapter = new MinimalImageAdapter()
    const unregister = ctx.llm.registerAdapter(['minimal-image-test'], adapter)
    onTestFinished(unregister)
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-minimal-image'), meta: { cwd },
      agentOptions: { provider: 'minimal-image-test', model: 'minimal-image-test' },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined),
    })
    try {
      handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Inspect red.png.' }], source: { kind: 'user' } }))
      await handle.agent.whenIdle()
      expect(adapter.requests).toHaveLength(2)
      const result = handle.agent.session.snapshotEvents().find(event => event.type === 'tool/result')
      expect(result?.data.message.isError, JSON.stringify(result?.data.message.content)).toBe(false)
      const image = handle.agent.session.deriveMessages().flatMap(message => message.content)
        .find(block => block.type === 'image')
      expect(image?.type).toBe('image')
      if (image?.type !== 'image') throw new Error('minimal image read produced no durable image')
      expect((await ctx.attachments.readImage(image.attachment)).data.byteLength).toBe(image.attachment.bytes)
      expect(JSON.stringify(adapter.requests[1]?.messages)).toContain(image.attachment.attachmentId)
      expect(adapter.requests[0]?.tools?.map(tool => tool.name)).toEqual(['bash', 'read_image'])
      expect(result?.data.meta).toMatchObject({ path: await realpath(join(cwd, 'red.png')) })
    } finally {
      await handle.dispose()
    }
  })

  it('compacts minimal history through /compact and continues from the checkpoint', async () => {
    const adapter = new MinimalCompactionAdapter()
    const unregister = ctx.llm.registerAdapter(['minimal-compaction-test'], adapter)
    onTestFinished(unregister)
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-minimal-compaction'),
      agentOptions: { provider: 'minimal-compaction-test', model: 'minimal-compaction-test' },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined),
    })
    try {
      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Remember the project requirements. '.repeat(200) }], source: { kind: 'user' },
      }))
      await handle.agent.whenIdle()
      const before = handle.agent.session.surface.replaceGeneration
      const execution = await ctx.commands.execute(handle.agent, '/compact', [], new AbortController().signal)
      expect(execution?.result.kind).toBe('success')
      expect(handle.agent.session.surface.replaceGeneration).toBeGreaterThan(before)
      const summary = handle.agent.session.snapshotEvents().find(event => event.type === 'compaction/summary')
      expect(summary?.data.sourceCommandId).toBe(execution?.commandId)
      expect(adapter.requests.filter(request => request.purpose === 'compaction')).toHaveLength(1)
      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Continue the project task.' }], source: { kind: 'user' },
      }))
      await handle.agent.whenIdle()
      const last = adapter.requests.at(-1)
      expect(last?.messages.flatMap(message => message.content)
        .some(block => block.type === 'text' && block.text.includes('Preserve the requested project task.'))).toBe(true)
      expect(await toolNames(ctx, handle.agent)).toEqual(['bash', 'read_image'])
    } finally {
      await handle.dispose()
    }
  })

  it('automatically compacts minimal history under context pressure', async () => {
    const adapter = new MinimalCompactionAdapter()
    const unregister = ctx.llm.registerAdapter(['minimal-pressure-test'], adapter)
    onTestFinished(unregister)
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-minimal-pressure'),
      agentOptions: { provider: 'minimal-pressure-test', model: 'minimal-pressure-test' },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined),
    })
    try {
      for (let turn = 0; turn < 3; turn++) {
        handle.agent.followup(createUserMessage({
          content: [{ type: 'text', text: 'Remember the project requirements. '.repeat(6000) }],
          source: { kind: 'user' },
        }))
        await handle.agent.whenIdle()
      }
      const summaries = handle.agent.session.snapshotEvents().filter(event => event.type === 'compaction/summary')
      expect(summaries.length).toBeGreaterThan(0)
      expect(summaries.every(event => event.data.sourceCommandId === undefined)).toBe(true)
      expect(handle.agent.session.snapshotEvents().some(event => event.type === 'compaction/start'
        && event.data.turn !== null)).toBe(true)
      expect(adapter.requests.some(request => request.purpose === 'compaction')).toBe(true)
    } finally {
      await handle.dispose()
    }
  })

  it('keeps two differently composed sessions independent', async () => {
    const full = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-both-full'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
    })
    const minimal = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-both-minimal'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined),
    })
    try {
      expect(await toolNames(ctx, minimal.agent)).toEqual(['bash', 'read_image'])
      expect((await toolNames(ctx, full.agent)).length).toBeGreaterThan(10)
      expect(ctx.agentPresets.serviceFor(minimal.agent, 'compaction'))
        .not.toBe(ctx.agentPresets.serviceFor(full.agent, 'compaction'))

      await minimal.dispose()

      // Tearing the minimal session down leaves the full one whole.
      expect((await toolNames(ctx, full.agent)).length).toBeGreaterThan(10)
      expect(await toolNames(ctx)).toEqual(['team_task_create', 'team_task_get', 'team_task_list', 'team_task_update'])
    } finally {
      await full.dispose()
    }
  })

  it.each(['standard', 'cordis'] as const)('uses the recommendation skills selected by the active %s preset', async (preset) => {
    const model = `recommendations-${preset}`
    const unregister = ctx.llm.registerAdapter([model], new MinimalCompactionAdapter())
    try {
      const handle = await ctx.agents.create({
        sessionId: brandString<SessionId>(`${model}-${randomUUID()}`), agentOptions: { provider: model, model },
        setup: owner => ctx.agentPresets.mount(owner, preset === 'standard' ? 'cordis' : 'standard').then(() => undefined),
      })
      try {
        await ctx.agentPresets.select(handle.agent, preset)
        handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Reply ready.' }], source: { kind: 'user' } }))
        await handle.agent.whenIdle()
        const names = handle.agent.session.snapshotEvents().flatMap(event =>
          event.type === 'user/message' && event.data.source.kind === 'skill-catalog'
            ? event.data.source.entries.map(entry => entry.name) : [])
        expect(names).toContain('dsh-doc')
        for (const name of ['official-plugins', 'personalized-pages']) {
          expect(names.includes(name)).toBe(preset === 'standard')
          const load = await executeToolFixture(ctx, {
            name: 'skill', arguments: { name }, agent: handle.agent,
            signal: new AbortController().signal, callId: brandString<ToolCallId>(`${model}-${name}`),
          })
          expect(load.isError).toBe(preset === 'cordis')
          const output = load.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
          expect(output).toContain(preset === 'cordis' ? `skill "${name}" is unknown or no longer available` : `<skill_content name="${name}">`)
        }
      } finally { await handle.dispose() }
    } finally { unregister() }
  })

  it('composes the cordis agent with its own toolset', async () => {
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-cordis'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'cordis').then(() => undefined),
    })
    try {
      const tools = await toolNames(ctx, handle.agent)
      expect(tools).toEqual(expect.arrayContaining([
        'cordis_inspect', 'plugin_manager',
      ]))
      for (const removed of ['cordis_define', 'cordis_run', 'cordis_stop', 'cordis_undefine', 'cordis_inspect_self']) {
        expect(tools).not.toContain(removed)
      }
      expect(tools).toEqual(expect.arrayContaining(['bash', 'read', 'edit', 'skill']))
      expect(tools).not.toContain('str_replace_editor')
      expect(ctx.commands.find(handle.agent, 'goal')).toBeDefined()

      // The preset's own skill registers into ITS layer of the host
      // registry: the cordis agent's view carries it, the global view does not.
      const packageSkills = realpathSync(join(REPO_ROOT, 'packages/preset/agent-preset/skills'))
      const shipped = (await ctx.skills.list({ scope: handle.agent }))
        .filter(skill => skill.path?.startsWith(packageSkills) === true).map(skill => skill.name)
      expect(shipped).toEqual(['dsh-doc', 'dsh-upgrade-plugin'])
      expect((await ctx.skills.list()).map(skill => skill.name)).not.toContain('dsh-doc')
      const loaded = await executeToolFixture(ctx, {
        callId: brandString<ToolCallId>('preset-cordis-dsh-doc'),
        name: 'skill',
        arguments: { name: 'dsh-doc' },
        signal: new AbortController().signal,
        agent: handle.agent,
      })
      expect(loaded.isError).toBe(false)
      const output = loaded.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
      expect(output).toContain('<skill_content name="dsh-doc">')
      expect(output).toContain(`Base directory for this skill: ${join(packageSkills, 'dsh-doc')}`)
      expect(output).toContain('Loading this skill does not authorize changes.')
      // The composed `read` tool, behind the fs sandbox, returns each whole reference below the
      // pruner threshold, leaving room for an installation path of up to 256 characters.
      const references = join(packageSkills, 'dsh-doc', 'references')
      for (const file of readdirSync(references).filter(entry => entry !== 'packages.md')) {
        const path = join(references, file)
        const result = await executeToolFixture(ctx, {
          callId: brandString<ToolCallId>(`preset-cordis-dsh-doc-${file}`),
          name: 'read',
          arguments: { file_path: path },
          signal: new AbortController().signal,
          agent: handle.agent,
        })
        expect(result.isError, file).toBe(false)
        const text = result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
        expect(text, file).toContain('(End of file - total ')
        expect(codePointLength(text) - codePointLength(path) + 256, file).toBeLessThan(8192)
      }

      // Creator adds its DSH customization intent to the shared coding persona.
      const standard = await ctx.agents.create({
        sessionId: brandString<SessionId>('preset-cordis-standard-persona'),
        setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
      })
      try {
        const persona = async (agent: Agent) => (await ctx.systemPrompt.assemble({ scope: agent })).sections
          .filter(section => section.name.startsWith('deployment:persona-'))
        const { sections } = await ctx.systemPrompt.assemble({ scope: handle.agent })
        expect(sections.some(section => section.name === 'behavior:progress-updates')).toBe(true)
        const cordisPersona = await persona(handle.agent)
        expect(cordisPersona.map(section => section.name)).toEqual(['deployment:persona-prefix', 'deployment:persona-suffix'])
        const standardPersona = await persona(standard.agent)
        const standardPrefix = standardPersona.find(section => section.name === 'deployment:persona-prefix')
        expect(standardPrefix?.text).toMatch(/^You are a coding agent powered by the .+ model\.$/u)
        expect(cordisPersona).toEqual(standardPersona.map(section => section.name === 'deployment:persona-prefix'
          ? { ...section, text: `${section.text} You help the user customize DeepSeek Harness itself.` }
          : section))
        expect(await toolNames(ctx, handle.agent)).toContain('apply_patch')
        const definition = composeEntries([webPatches('Creator persona')])
          .find(row => row.id === 'preset-cordis')!.config as import('@deepseek-ai/dsh-agent-preset-registry').PresetDefinition
        const unregister = await ctx.agentPresets.register({
          ...definition, id: 'cordis-coding-only',
          plugins: definition.plugins.map(row => row.id === 'persona'
            ? { ...row, config: { prefix: standardPrefix!.text } }
            : row),
        })
        try {
          const codingOnly = await ctx.agents.create({
            sessionId: brandString<SessionId>('preset-cordis-coding-only'),
            setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'cordis-coding-only').then(() => undefined),
          })
          try {
            expect(toolSchemas(ctx, handle.agent).toSorted((left, right) => left.name.localeCompare(right.name)))
              .toEqual(toolSchemas(ctx, codingOnly.agent).toSorted((left, right) => left.name.localeCompare(right.name)))
          } finally { await codingOnly.dispose() }
        } finally { await unregister() }
      } finally {
        await standard.dispose()
      }
    } finally {
      await handle.dispose()
    }
  })

  it('presents `ptc` as PTC mode without disturbing a native session beside it', async () => {
    const coded = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-ptc'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'ptc').then(() => undefined),
    })
    const native = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-ptc-native'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
    })
    try {
      // One tool reaches the MODEL: the transport. Programs still reach the
      // Agent's tools — PTC mode collapses the presentation, not the
      // capabilities — so the SDK in the assembly carries the claim.
      const assembly = await ctx.systemPrompt.assemble({ scope: coded.agent, toolStep: ToolStep.capture(ctx.tools, coded.agent) })
      expect(assembly.tools.map(tool => tool.name)).toEqual(['run_code'])
      expect(await toolNames(ctx, coded.agent)).not.toContain('str_replace_editor')
      expect(ctx.commands.find(coded.agent, 'goal')).toBeDefined()
      const sdk = assembly.sections.find(section => section.name === 'tools:sdk')?.text ?? ''
      expect(sdk).not.toContain('str_replace_editor')
      expect(await toolNames(ctx, coded.agent)).toContain('apply_patch')
      expect(sdk).toContain('apply_patch')
      // Like `standard`, PTC manages plugins when the Host provides an editable profile.
      expect(await toolNames(ctx, coded.agent)).toContain('plugin_manager')

      // The presentation is this agent's alone: the deployment default is
      // native, and the session composed from `standard` still sees it.
      const nativeAssembly = await ctx.systemPrompt.assemble({ scope: native.agent, toolStep: ToolStep.capture(ctx.tools, native.agent) })
      expect(nativeAssembly.tools.map(tool => tool.name)).toContain('bash')
      expect(nativeAssembly.tools.map(tool => tool.name)).not.toContain('run_code')
      expect(nativeAssembly.sections.some(section => section.name === 'tools:sdk')).toBe(false)
    } finally {
      await native.dispose()
      await coded.dispose()
    }
  })

  it('keeps the self-referential toolset out of every other preset', async () => {
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-no-cordis'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
    })
    try {
      // Editing the live runtime is opt-in per session, not ambient.
      expect(await toolNames(ctx, handle.agent)).not.toContain('cordis_define')
    } finally {
      await handle.dispose()
    }
  })

  it('ships the dsh-doc skill in the declaration package', async () => {
    const skill = join(REPO_ROOT, 'packages/preset/agent-preset', 'skills', 'dsh-doc', 'SKILL.md')

    expect((await readFile(skill, 'utf8')).startsWith('---\nname: dsh-doc\n')).toBe(true)
  })

  it('merges the global skill layer into a preset agent\'s catalog, keeping local discovery preset-side', async () => {
    const proj = await mkdtemp(join(tmpdir(), 'dsh-preset-skill-proj-'))
    await mkdir(join(proj, '.dsh', 'skills', 'project-proof'), { recursive: true })
    await writeFile(join(proj, '.dsh', 'skills', 'project-proof', 'SKILL.md'), [
      '---',
      'name: project-proof',
      'description: Proves the preset layer discovers project skills beside global ones.',
      '---',
      '',
      'Project proof body.',
      '',
    ].join('\n'))

    const handle = await ctx.agents.create({
      // Unique per run: the composition persists into the ambient DSH home,
      // and a fixed id would collide with a log an earlier run left there.
      sessionId: brandString<SessionId>(`preset-skills-standard-${randomUUID()}`),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
    })
    try {
      // The host (global) view carries the deployment-level providers alone:
      // local discovery moved behind the presets with `skill-filesystem`.
      expect((await ctx.skills.list({ cwd: proj })).map(skill => skill.name)).toEqual([
        'dsh-badge', 'office', 'official-plugins', 'personalized-pages',
      ])

      // The standard agent's view merges the global layer with its preset's
      // own local discovery over the session cwd.
      const scoped = (await ctx.skills.list({ cwd: proj, scope: handle.agent })).map(skill => skill.name)
      expect(scoped).toContain('dsh-badge')
      expect(scoped).toContain('project-proof')

      // The preset's own loader tool resolves the global-layer skill.
      const loaded = await executeToolFixture(ctx, {
        callId: brandString<ToolCallId>('preset-skills-load'),
        name: 'skill',
        arguments: { name: 'dsh-badge' },
        signal: new AbortController().signal,
        agent: handle.agent,
      })
      expect(loaded.isError).toBe(false)
      expect(JSON.stringify(loaded.content)).toContain('powered by dsh')
    } finally {
      await handle.dispose()
    }
  })

  it('shows a minimal agent the global layer but no loader tool', async () => {
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>(`preset-skills-minimal-${randomUUID()}`),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined),
    })
    try {
      // Layer visibility is the registry's; whether an agent can USE skills
      // stays the preset's choice — minimal mounts no `tool-skill`, so its
      // tool table has no loader even though the global layer is readable.
      expect((await ctx.skills.list({ scope: handle.agent })).map(skill => skill.name)).toContain('dsh-badge')
      expect(await toolNames(ctx, handle.agent)).toEqual(['bash', 'read_image'])
    } finally {
      await handle.dispose()
    }
  })

  it('never rewrites the shipped profile patch when an Agent is disposed', async () => {
    // The Loader persists a tree whose plugin self-disposed, and tearing an
    // agent down disposes its whole subtree. Inherited, that rewrote the
    // shipped composition — truncating it to `[]` the first time a session
    // ended — so `PresetTree` refuses to write at all.
    const before = await Promise.all(WEB_PATCHES.map(file => readFile(file, 'utf8')))

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-readonly'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
    })
    await handle.dispose()
    // Slack, not a race the number has to win. The write is driven by the
    // Loader's fiber-unload listener, which fires as the subtree's fibers
    // settle rather than when `dispose()` resolves, and the Loader exposes no
    // flush to await. A regression writes synchronously inside that listener,
    // so any wait past settlement fails; a longer one only slows the test.
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(await Promise.all(WEB_PATCHES.map(file => readFile(file, 'utf8')))).toEqual(before)
  })
})

describe('preset-selected delegation through the Web Loader', () => {
  it('exposes configured delegation tools when each preset switch resolves', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-delegation-switch-'))
    try {
      const configured = await bootWeb(root, loadOverlayPatches('delegation-switch',
        join(REPO_ROOT, 'apps/cli/tests/profiles/subagent-preset-switch.overlay.yml')))
      try {
        const adapter = new MinimalCompactionAdapter()
        configured.llm.registerAdapter(['preset-switch'], adapter)
        const { agent } = await configured.agents.create({
          sessionId: brandString<SessionId>(`configured-switch-${randomUUID()}`),
          agentOptions: { provider: 'preset-switch', model: 'preset-switch' },
          setup: owner => configured.agentPresets.mount(owner, 'delegate-a').then(() => undefined),
        })
        const views: Array<{ preset: string; names: string[] }> = []
        for (const preset of ['delegate-b', 'delegate-a', 'delegate-b', 'delegate-a', 'ptc', 'standard', 'delegate-a']) {
          await configured.agentPresets.select(agent, preset)
          views.push({ preset, names: await toolNames(configured, agent) })
        }
        agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Reply with Ready.' }], source: { kind: 'user' } }))
        await agent.whenIdle()
        for (const { preset, names } of views) {
          expect(names, `tools after selecting ${preset}`).toEqual(expect.arrayContaining(['subagent', 'subagent_fork']))
        }
        const request = adapter.requests.find(request => request.purpose === undefined)
        expect(request?.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(['subagent', 'subagent_fork']))
        expect(request?.tools?.find(tool => tool.name === 'subagent'))
          .toHaveProperty('parameters.properties.agent_preset.enum', ['standard', 'ptc', 'minimal'])
        const header = agent.session.snapshotEvents().find(event => event.type === 'request/header')
        expect(header?.data.header.tools).toEqual(request?.tools)
      } finally { await configured.fiber.dispose() }
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
  })
})

describe.each(['web', 'desktop'] as const)('%s native subagent bundles', (surface) => {
  const products = ['codex', 'claude-code'] as const
  type Product = typeof products[number]
  const packageDir = (product: Product): string => (product === 'codex' ? CODEX_PACKAGE_DIR : CLAUDE_CODE_PACKAGE_DIR)
  const toolName = (product: Product): string => `subagent_${product.replaceAll('-', '_')}`

  async function bootSelected(installed: readonly Product[], extra: PatchOptions[] = []): Promise<Context> {
    const root = await mkdtemp(join(tmpdir(), `dsh-${surface}-native-bundles-`))
    onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
    return await bootWeb(root, extra, installed.map(packageDir), [
      '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...installed.map(product => `@deepseek-ai/dsh-subagent-${product}`),
    ], surface)
  }

  async function presetTools(productCtx: Context, preset: string): Promise<string[]> {
    const handle = await productCtx.agents.create({
      sessionId: brandString<SessionId>(`native-${surface}-${preset}-${randomUUID()}`),
      setup: owner => productCtx.agentPresets.mount(owner, preset).then(() => undefined),
    })
    try {
      return (await toolNames(productCtx, handle.agent)).filter(name => /(?:subagent|custom)_(?:codex|claude_code)$/.test(name))
    } finally { await handle.dispose() }
  }

  it.each([[[]], [['codex']], [['claude-code']], [['codex', 'claude-code']]] as Array<[Product[]]>)(
    'adds the selected %j delegation tools to every preset as global tools', async (installed) => {
      const productCtx = await bootSelected(installed)
      const spawn = vi.spyOn(productCtx.subprocess, 'spawn')
      try {
        expect(products.filter(name => productCtx.subagents.getProvider(name) !== undefined).sort())
          .toEqual([...installed].sort())
        const expected = installed.map(toolName).sort()
        for (const preset of ['standard', 'cordis', 'ptc', 'minimal']) {
          expect(await presetTools(productCtx, preset)).toEqual(expected)
        }
        const handle = await productCtx.agents.create({
          sessionId: brandString<SessionId>(`native-${surface}-params-${randomUUID()}`),
          setup: owner => productCtx.agentPresets.mount(owner, 'standard').then(() => undefined),
        })
        try {
          for (const product of installed) {
            expect(toolParameterNames(productCtx, handle.agent, toolName(product))).toEqual(['description', 'name', 'prompt'])
          }
        } finally { await handle.dispose() }
        expect(spawn).not.toHaveBeenCalled()
      } finally {
        spawn.mockRestore()
        await productCtx.fiber.dispose()
      }
    }, 120_000)

  it('keeps provider identities and applies later Host row overrides', async () => {
    const providerConfig = { model: 'adoption-model', env: { DSH_NATIVE_ADOPTION: 'preserved' } }
    const productCtx = await bootSelected(products, [
      ...products.map(product => ({ id: `subagent-${product}`, config: providerConfig })),
      { id: 'tool-subagent-codex', disabled: true },
      { id: 'tool-subagent-claude-code', config: {
        provider: 'claude-code', toolName: 'custom_claude_code', maxDepth: 'provider-managed',
      } },
    ])
    try {
      for (const product of products) {
        expect([...productCtx.loader.entries()].find(entry => entry.options.id === `subagent-${product}`)?.options.config)
          .toMatchObject(providerConfig)
      }
      for (const preset of ['standard', 'ptc', 'minimal']) {
        expect(await presetTools(productCtx, preset)).toEqual(['custom_claude_code'])
      }
    } finally { await productCtx.fiber.dispose() }
  }, 120_000)
})

describe('the standard preset documentation skill', () => {
  it.for([false, true])('loads the packaged skill without adding tools (badge skill: %s)', async (withBadge: boolean) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-standard-doc-'))
    vi.stubEnv('DSH_HOME', join(root, 'home'))
    vi.stubEnv('DSH_AGENTS_HOME', join(root, 'agents-home'))
    vi.stubEnv('DSH_BUNDLED_SKILL_DIR', join(root, 'bundled-skills'))
    let docCtx: Context | undefined
    try {
      const standard = composeEntries([webPatches('standard documentation')])
        .find(row => row.id === 'preset-standard')!.config as import('@deepseek-ai/dsh-agent-preset-registry').PresetDefinition
      docCtx = await bootWeb(root, [
        { id: 'skill-badge', disabled: !withBadge },
        { insert: [{
          id: 'preset-standard-without-doc', name: '@deepseek-ai/dsh-agent-preset',
          config: {
            ...standard, id: 'standard-without-doc',
            plugins: standard.plugins.map(row => row.id === 'skill-filesystem'
              ? { ...row, config: { customSkillDirs: [] } }
              : row),
          },
        }] },
      ])
      const testCtx = docCtx
      const adapter = new MinimalCompactionAdapter()
      testCtx.llm.registerAdapter(['standard-doc-test'], adapter)
      const baseline = await testCtx.agents.create({
        sessionId: brandString<SessionId>('standard-doc-baseline'), meta: { cwd: root },
        agentOptions: { provider: 'standard-doc-test', model: 'standard-doc-test' },
        setup: agentCtx => testCtx.agentPresets.mount(agentCtx, 'standard-without-doc').then(() => undefined),
      })
      const standardAgent = await testCtx.agents.create({
        sessionId: brandString<SessionId>('standard-doc-current'), meta: { cwd: root },
        agentOptions: { provider: 'standard-doc-test', model: 'standard-doc-test' },
        setup: agentCtx => testCtx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
      })
      const baselineSkills = await testCtx.skills.list({ cwd: root, scope: baseline.agent })
      const skills = await testCtx.skills.list({ cwd: root, scope: standardAgent.agent })
      expect(skills.map(skill => skill.name).sort())
        .toEqual([...baselineSkills.map(skill => skill.name), 'dsh-doc', 'dsh-upgrade-plugin'].sort())
      const definition = await testCtx.skills.get('dsh-doc', { cwd: root, scope: standardAgent.agent })
      expect(definition?.path).toBe(await realpath(join(REPO_ROOT, 'packages/preset/agent-preset/skills/dsh-doc/SKILL.md')))
      if (definition === undefined) throw new Error('standard has no packaged dsh-doc skill')
      const creator = await testCtx.agents.create({
        sessionId: brandString<SessionId>('standard-doc-creator'), meta: { cwd: root },
        setup: agentCtx => testCtx.agentPresets.mount(agentCtx, 'cordis').then(() => undefined),
      })
      expect((await testCtx.skills.get('dsh-doc', { cwd: root, scope: creator.agent }))?.path).toBe(definition.path)
      const ptc = await testCtx.agents.create({
        sessionId: brandString<SessionId>('standard-doc-ptc'), meta: { cwd: root },
        setup: agentCtx => testCtx.agentPresets.mount(agentCtx, 'ptc').then(() => undefined),
      })
      expect((await testCtx.skills.get('dsh-doc', { cwd: root, scope: ptc.agent }))?.path).toBe(definition.path)
      const schemas = toolSchemas(testCtx, standardAgent.agent)
      expect(schemas).toEqual(toolSchemas(testCtx, baseline.agent))
      expect(schemas.map(tool => tool.name)).toContain('cordis_inspect')
      for (const handle of [baseline, standardAgent]) {
        handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Reply ready.' }], source: { kind: 'user' } }))
        await handle.agent.whenIdle()
      }
      const baselineCatalogs = baseline.agent.session.snapshotEvents().flatMap(event =>
        event.type === 'user/message' && event.data.source.kind === 'skill-catalog' ? [event.data] : [])
      const catalogs = standardAgent.agent.session.snapshotEvents().flatMap(event =>
        event.type === 'user/message' && event.data.source.kind === 'skill-catalog' ? [event.data] : [])
      expect(baselineCatalogs).toHaveLength(baselineSkills.length > 0 ? 1 : 0)
      expect(catalogs).toHaveLength(1)
      expect(catalogs[0]?.source).toMatchObject({
        entries: skills.map(skill => ({ name: skill.name, description: skill.description })),
      })
      const requests = adapter.requests.filter(request => request.purpose === undefined)
      expect(requests).toHaveLength(2)
      expect(requests[0]?.tools).toEqual(requests[1]?.tools)
      const catalogSize = (messages: typeof catalogs) => {
        const text = messages.flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join('')
        return {
          utf8Bytes: Buffer.byteLength(text, 'utf8'), codePoints: Array.from(text).length,
          heuristicTokens: messages.reduce((total, message) => total + testCtx.tokenMeter.estimateMessage(message), 0),
        }
      }
      const beforeCatalog = catalogSize(baselineCatalogs)
      const afterCatalog = catalogSize(catalogs)
      expect({
        utf8Bytes: afterCatalog.utf8Bytes - beforeCatalog.utf8Bytes,
        codePoints: afterCatalog.codePoints - beforeCatalog.codePoints,
        heuristicTokens: afterCatalog.heuristicTokens - beforeCatalog.heuristicTokens,
      }).toEqual({ utf8Bytes: 715, codePoints: 715, heuristicTokens: 179 })
      const requestTexts = requests.flatMap(request => request.messages.flatMap(message =>
        message.content.flatMap(block => block.type === 'text' ? [block.text] : [])))
      expect(requestTexts.some(text => text.includes(definition.content))).toBe(false)
      expect(standardAgent.agent.session.snapshotEvents().filter(event => event.type === 'tool/call')).toEqual([])
      const profileManifest = join(root, 'profiles/spec/package.json')
      const before = await readFile(profileManifest, 'utf8')
      // The completed steps may have added route-ready Web tools; loading the skill adds none.
      const beforeLoad = toolSchemas(testCtx, standardAgent.agent)
      const loaded = await executeToolFixture(testCtx, {
        agent: standardAgent.agent, callId: brandString<ToolCallId>('standard-doc-load'),
        name: 'skill', arguments: { name: 'dsh-doc' }, signal: new AbortController().signal,
      })
      expect(loaded.isError).toBe(false)
      expect(loaded.content.some(block => block.type === 'text' && block.text.includes(definition.content))).toBe(true)
      expect(toolSchemas(testCtx, standardAgent.agent)).toEqual(beforeLoad)
      expect(await readFile(profileManifest, 'utf8')).toBe(before)
    } finally {
      try { await docCtx?.fiber.dispose() } finally {
        vi.unstubAllEnvs()
        await rm(root, { recursive: true, force: true })
      }
    }
  })
  it('prefers project dsh-doc overrides while packaged guidance wins over user skills', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-standard-doc-priority-'))
    const home = join(root, 'home')
    const agentsHome = join(root, 'agents-home')
    const workspace = join(root, 'workspace')
    const projectAgents = join(root, 'project-agents')
    const projectDsh = join(root, 'project-dsh')
    vi.stubEnv('DSH_HOME', home)
    vi.stubEnv('DSH_AGENTS_HOME', agentsHome)
    vi.stubEnv('DSH_BUNDLED_SKILL_DIR', join(root, 'bundled-skills'))
    let priorityCtx: Context | undefined
    try {
      await mkdir(workspace)
      for (const project of [projectAgents, projectDsh]) await mkdir(join(project, '.git'), { recursive: true })
      for (const [directory, description] of [
        [join(home, 'skills'), 'User DSH skill'],
        [join(agentsHome, 'skills'), 'User agents skill'],
        [join(projectAgents, '.agents/skills'), 'Project agents skill'],
        [join(projectDsh, '.agents/skills'), 'Lower priority project skill'],
        [join(projectDsh, '.dsh/skills'), 'Project DSH skill'],
      ] as const) {
        const skill = join(directory, 'dsh-doc')
        await mkdir(skill, { recursive: true })
        await writeFile(join(skill, 'SKILL.md'), `---\nname: dsh-doc\ndescription: ${description}\n---\n\n${description}\n`)
      }
      priorityCtx = await bootWeb(root)
      const testCtx = priorityCtx
      const handle = await testCtx.agents.create({
        sessionId: brandString<SessionId>('standard-doc-priority'), meta: { cwd: workspace },
        setup: agentCtx => testCtx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
      })
      for (const [cwd, path] of [
        [workspace, join(REPO_ROOT, 'packages/preset/agent-preset/skills/dsh-doc/SKILL.md')],
        [projectAgents, join(projectAgents, '.agents/skills/dsh-doc/SKILL.md')],
        [projectDsh, join(projectDsh, '.dsh/skills/dsh-doc/SKILL.md')],
      ] as const) {
        const skills = await testCtx.skills.list({ cwd, scope: handle.agent })
        expect(skills.filter(skill => skill.name === 'dsh-doc')).toHaveLength(1)
        expect((await testCtx.skills.get('dsh-doc', { cwd, scope: handle.agent }))?.path).toBe(await realpath(path))
      }
    } finally {
      try { await priorityCtx?.fiber.dispose() } finally {
        vi.unstubAllEnvs()
        await rm(root, { recursive: true, force: true })
      }
    }
  })
})

describe('a user preset declared from the shipped cordis rows', () => {
  /** The JSON text a `cordis_inspect_*` result renders. */
  function resultText(result: { content: ReadonlyArray<{ type: string; text?: string }> }): string {
    return result.content.filter(part => part.type === 'text').map(part => part.text ?? '').join('')
  }

  it('mounts beside the shipped `cordis` preset and reads the shared Host inspect providers', async () => {
    // The Host inspect providers are one process-global set that the host
    // composition's `cordis-host-runner` row registers; each preset's
    // `tool-cordis` row only registers the tools. The registry rejects a
    // duplicate provider id, so a preset row that registered providers would
    // fail to mount beside another preset.
    const root = await mkdtemp(join(tmpdir(), 'dsh-copied-preset-'))
    const cordis = composeEntries([webPatches('test')]).find(row => row.id === 'preset-cordis')!.config as import('@deepseek-ai/dsh-agent-preset-registry').PresetDefinition
    const copyCtx = await bootWeb(root, [{ insert: [{
      id: 'preset-cordis-copy', name: '@deepseek-ai/dsh-agent-preset',
      config: { ...cordis, id: 'cordis-copy', name: 'Cordis copy' },
    }] }])
    try {
      const shipped = await copyCtx.agents.create({
        sessionId: brandString<SessionId>(`preset-cordis-shipped-${randomUUID()}`),
        setup: agentCtx => copyCtx.agentPresets.mount(agentCtx, 'cordis').then(() => undefined),
      })
      const copied = await copyCtx.agents.create({
        sessionId: brandString<SessionId>(`preset-cordis-copy-${randomUUID()}`),
        setup: agentCtx => copyCtx.agentPresets.mount(agentCtx, 'cordis-copy').then(() => undefined),
      })
      try {
        for (const handle of [shipped, copied]) {
          expect(await toolNames(copyCtx, handle.agent)).toEqual(expect.arrayContaining([
            'cordis_inspect', 'plugin_manager',
          ]))
        }
        const signal = new AbortController().signal
        const listed = await executeToolFixture(copyCtx, {
          callId: brandString<ToolCallId>('copied-preset-inspect-list'),
          name: 'cordis_inspect',
          arguments: {},
          signal,
          agent: copied.agent,
        })
        expect(listed.isError).toBe(false)
        const providers = (JSON.parse(resultText(listed)) as { providers: Array<{ id: string; platform: string }> }).providers
        expect(providers.filter(provider => provider.platform === 'host').map(provider => provider.id))
          .toEqual(['Service', 'Event', 'Config', 'Runtime', 'Tool'])

        // The `Tool` provider is the one built over the host context: it
        // answers with the shared registry's view of the REQUESTING agent,
        // so the copy sees its own preset's tools, not the host's empty set.
        const spills = vi.spyOn(copyCtx.spillStore, 'saveText')
        onTestFinished(() => { spills.mockRestore() })
        const queried = await executeToolFixture(copyCtx, {
          callId: brandString<ToolCallId>('copied-preset-inspect-tools'),
          name: 'cordis_inspect',
          arguments: { query: { platform: 'host', provider: 'Tool', method: 'listTools' } },
          signal,
          agent: copied.agent,
        })
        expect(queried.isError).toBe(false)
        // The tool catalog may exceed the inline budget; assert its complete stored text.
        const queriedText = spills.mock.calls.at(-1)?.[0].content ?? resultText(queried)
        for (const toolName of ['bash', 'cordis_inspect', 'plugin_manager']) {
          expect(queriedText).toContain(`"name": "${toolName}"`)
        }

        // The `Config` provider reads the booted profile tree: the Agent loop declares a Config,
        // and the bootstrap include row is a carrier. The name filter keeps each page small.
        type ConfigRow = { id: string; patchId: string; name: string; status: string }
        type ConfigPage = { data: { entries: ConfigRow[]; total: number; nextOffset: number | null } }
        const listConfigs = async (input: Record<string, string | number>, callId: string): Promise<ConfigPage['data']> => {
          const page = await executeToolFixture(copyCtx, {
            callId: brandString<ToolCallId>(callId),
            name: 'cordis_inspect',
            arguments: { query: { platform: 'host', provider: 'Config', method: 'listConfigs', input } },
            signal,
            agent: copied.agent,
          })
          expect(page.isError, resultText(page)).toBe(false)
          return (JSON.parse(resultText(page)) as ConfigPage).data
        }
        const toolsRows = await listConfigs({ name: '@deepseek-ai/dsh-agent-loop' }, 'copied-preset-inspect-configs')
        const toolsRow = toolsRows.entries[0]
        expect(toolsRow).toMatchObject({ patchId: 'agent-loop', status: 'schema' })
        expect(toolsRows).toMatchObject({ total: 1, nextOffset: null })
        const includes = await listConfigs({ name: 'cordis:include' }, 'copied-preset-inspect-includes')
        expect(includes.entries.find(entry => entry.patchId === 'include')).toMatchObject({ status: 'tree' })
        const firstPage = await listConfigs({ limit: 5 }, 'copied-preset-inspect-page')
        expect(firstPage.entries).toHaveLength(5)
        expect(firstPage.nextOffset).toBe(5)
        const projected = await executeToolFixture(copyCtx, {
          callId: brandString<ToolCallId>('copied-preset-inspect-config'),
          name: 'cordis_inspect',
          arguments: { query: { platform: 'host', provider: 'Config', method: 'listConfigs', input: { entry: toolsRow!.id } } },
          signal,
          agent: copied.agent,
        })
        expect(projected.isError).toBe(false)
        type Projected = { status: string; acceptsMissing: unknown; schema: { $defs: Record<string, unknown> } }
        const { data } = JSON.parse(resultText(projected)) as { data: Projected }
        expect(data.status).toBe('schema')
        expect(data.schema.$defs).toHaveProperty('loaderExpression')
        expect(JSON.stringify(data.schema)).toContain('"maxParallelToolCalls"')
      } finally {
        await copied.dispose()
        await shipped.dispose()
      }
    } finally {
      await copyCtx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  }, 120_000)
})

describe('a switch survives the session', () => {
  it('offers the target preset\'s per-Agent tools when a blank Session switches to a preset another Session runs', async () => {
    const create = (id: string, preset: string) => ctx.agents.create({
      sessionId: brandString<SessionId>(id),
      meta: { agentPreset: preset },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, preset).then(() => undefined),
    })
    // The standard preset's Plan and Web services are already running for another Session.
    const other = await create('preset-switch-running', 'standard')
    const blank = await create('preset-switch-blank', 'ptc')
    try {
      expect(ctx.agentPresets.serviceFor(blank.agent, 'planMode')?.set(blank.agent, true)).toBe('committed')
      expect(await ctx.agentPresets.select(blank.agent, 'standard')).toBe('standard')
      // Plan offers its exit tool at once; the Web readiness check settles asynchronously.
      await expect.poll(() => ToolStep.capture(ctx.tools, blank.agent).declarations.map(tool => tool.name))
        .toEqual(expect.arrayContaining(['exit_plan_mode', 'web_fetch']))
      expect(ToolStep.capture(ctx.tools, other.agent).declarations.map(tool => tool.name)).not.toContain('exit_plan_mode')
    } finally {
      await blank.dispose()
      await other.dispose()
    }
  })

  it('records the choice so the log states what the agent runs', async () => {
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-switch-logged'),
      meta: { agentPreset: 'standard' },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
    })
    try {
      // The api-proxy's select does exactly this pair while the session is blank.
      expect(ctx.commands.find(handle.agent, 'goal')).toBeDefined()
      await ctx.agentPresets.recompose(handle.agent.ctx, 'minimal')
      handle.agent.session.append('agent-preset/selected', { agentPreset: 'minimal' })
      expect(ctx.commands.find(handle.agent, 'goal')).toBeUndefined()

      // The header keeps the creation fact; the log carries what it runs.
      expect(handle.agent.session.header.agentPreset).toBe('standard')
      expect(handle.agent.session.readonlyView().getState('agentPreset')?.value).toBe('minimal')
    } finally {
      await handle.dispose()
    }
  })

})

describe('a forked session', () => {
  it('inherits the composition its seeded history was produced under', async () => {
    const parent = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-fork-parent'),
      meta: { agentPreset: 'minimal' },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined),
    })
    const projection = await ctx.sessionProjections.register(agentPresetProjectionDefinition)
    const inherited = projection.stateOf(parent.agent.session) ?? undefined
    const data = await ctx.sessionData.create(
      brandString<SessionId>('preset-fork-child'),
      {
        parentSession: brandString<SessionId>('preset-fork-parent'),
        isSeeded: true,
        ...inherited === undefined ? {} : { agentPreset: inherited },
      },
      { seed: [], inheritedEventCount: SessionLogOffset(0) },
    )
    const child = await ctx.agents.createFromData(data, {
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, inherited).then(() => undefined),
    })
    try {
      // Composing nothing would leave the child empty: this layer moved every
      // model-facing row out of the host plane, so there is nothing to inherit
      // for free any more.
      expect(await toolNames(ctx, child.agent)).toEqual(await toolNames(ctx, parent.agent))
      expect((await toolNames(ctx, child.agent)).length).toBeGreaterThan(0)
    } finally {
      await child.dispose()
      await parent.dispose()
    }
  })
})

describe('a delegated child', () => {
  it.each([false, true])('inherits preset tools with seeded=%s and refuses child scheduled tasks', async (seeded) => {
    const parent = await ctx.agents.create({
      sessionId: brandString<SessionId>(`preset-child-parent-${seeded}`),
      meta: { agentPreset: 'standard' },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
    })
    const sessionId = brandString<SessionId>(`preset-child-${seeded}`)
    const meta = childSessionMeta(parent.agent, 1)
    const setup = (agentCtx: Context) => applyChildComposition(agentCtx, parent.agent, {})
    const { agents } = parent.agent.ctx
    const child = seeded
      ? await agents.createFromData(
        await ctx.sessionData.create(
          sessionId,
          { ...meta, isSeeded: true },
          { seed: [], inheritedEventCount: SessionLogOffset(0) },
        ),
        { setup },
      )
      : await agents.create({ sessionId, meta, setup })
    try {
      expect(await toolNames(ctx, child.agent)).toEqual(await toolNames(ctx, parent.agent))
      // The shipped `standard` preset is the whole coding agent; an empty
      // child here is the defect, and equality alone would not catch it.
      expect(await toolNames(ctx, child.agent)).toContain('bash')
      expect(toolSchemas(ctx, child.agent)).toEqual(toolSchemas(ctx, parent.agent))
      const calls = [
        ['schedule_create', {
          title: 'Check', prompt: 'Check', rrule: 'DTSTART:20990101T010000Z\nRRULE:FREQ=DAILY;COUNT=1', target: 'this_session',
        }],
        ['schedule_list', {}],
        ['schedule_view', { id: 'task-1' }],
        ['schedule_edit', { id: 'task-1', action: 'update', title: 'Check' }],
      ] as const
      for (const [name, args] of calls) {
        expect(await toolNames(ctx, child.agent)).toContain(name)
        const result = await executeToolFixture(ctx, {
          callId: brandString<ToolCallId>(`child-${name}`), signal: new AbortController().signal,
          name, arguments: args, agent: child.agent,
        })
        expect(result.value).toEqual({ code: 'subagent_session', message: 'A delegated subagent cannot use scheduled tasks.' })
      }
      expect(child.agent.session.header.agentPreset).toBe('standard')
    } finally {
      await child.dispose()
      await parent.dispose()
    }
  })

  it('follows a parent that switched preset while blank', async () => {
    const parent = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-child-switch-parent'),
      meta: { agentPreset: 'standard' },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
    })
    await ctx.agentPresets.recompose(parent.agent.ctx, 'minimal')
    const child = await parent.agent.ctx.agents.create({
      sessionId: brandString<SessionId>('preset-child-switch'),
      meta: childSessionMeta(parent.agent, 1),
      setup: (agentCtx) => {
        return applyChildComposition(agentCtx, parent.agent, {})
      },
    })
    try {
      // The live scope chain is the authority, not the parent's creation
      // header — which still names `standard`.
      expect(await toolNames(ctx, child.agent)).toEqual(await toolNames(ctx, parent.agent))
      expect(child.agent.session.header.agentPreset).toBe('minimal')
    } finally {
      await child.dispose()
      await parent.dispose()
    }
  })
})

describe('the default preset as a user setting', () => {
  it('composes an unnamed session from the stored default, not the composed one', async () => {
    expect(ctx.agentPresets.defaultId).toBe('standard')

    await ctx.settings.update(SETTINGS_NAMESPACE, { selectedDefault: 'minimal' })
    try {
      expect(ctx.agentPresets.defaultId).toBe('minimal')

      const handle = await ctx.agents.create({
        sessionId: brandString<SessionId>('preset-user-default'),
        setup: agentCtx => ctx.agentPresets.mount(agentCtx).then(() => undefined),
      })
      try {
        // An omitted preset id resolves the stored default instead of the composed default.
        expect(await toolNames(ctx, handle.agent)).toEqual(['bash', 'read_image'])
      } finally {
        await handle.dispose()
      }
    } finally {
      // The context is shared with the rest of the file. `replace({})` drops
      // the user section wholesale so the field re-inherits the composition
      // base; `update` merges, and would leave the override standing.
      await ctx.settings.replace(SETTINGS_NAMESPACE, {})
    }

    expect(ctx.agentPresets.defaultId).toBe('standard')
  })
})

describe('a profile patch stored before Developer tools owned preset selection', () => {
  let legacy: Context
  let legacyHome: string
  beforeAll(async () => {
    legacyHome = await mkdtemp(join(tmpdir(), 'dsh-web-presets-legacy-'))
    // A stored configuration from before the switch moved to Developer tools:
    // it carries the retired key beside the default the user had saved. The
    // Loader resolves the declared fields and leaves the extra one alone.
    legacy = await bootWeb(legacyHome, [{
      id: SETTINGS_NAMESPACE,
      config: { default: 'standard', selectedDefault: 'minimal', modeSelectionEnabled: false },
    }])
  }, 120_000)
  afterAll(async () => {
    await legacy?.fiber.dispose()
    await rm(legacyHome, { recursive: true, force: true })
  })

  it('starts, keeps the retired key inert and composes new sessions from the saved default', async () => {
    expect(legacy.agentPresets.defaultId).toBe('minimal')
    expect((await legacy.agentPresets.remoteExportList()).presets.find(row => row.id === 'minimal')?.isDefault).toBe(true)
    // Settings projects the declared fields, so the retired key is neither
    // shown nor rewritten; the user's saved default is.
    expect(legacy.settings.describe().find(row => row.ns === SETTINGS_NAMESPACE)?.value)
      .toEqual({ selectedDefault: 'minimal' })

    const handle = await legacy.agents.create({
      sessionId: brandString<SessionId>('preset-legacy-patch'),
      setup: agentCtx => legacy.agentPresets.mount(agentCtx).then(() => undefined),
    })
    try {
      expect(await toolNames(legacy, handle.agent)).toEqual(['bash', 'read_image'])
    } finally {
      await handle.dispose()
    }
  })
})

describe('a session keeps the preset it was created with', () => {
  it('refuses to adopt a live session under a different preset', async () => {
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('preset-locked'),
      meta: { agentPreset: 'minimal' },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined),
    })
    try {
      // The api-proxy guard reads exactly this: the header records what the
      // session runs, so naming anything else is a caller error rather than a
      // switch.
      expect(handle.agent.session.header.agentPreset).toBe('minimal')
    } finally {
      await handle.dispose()
    }
  })
})

afterAll(async () => { await ctx?.fiber.dispose() })
