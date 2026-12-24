/**
 * Real Loader composition for checkout-scoped project context: after `change_host`, the next model request carries
 * the selected checkout's instruction chain and project skill catalog, the `skill` tool loads that checkout's body
 * and relative resources, user-global instructions and installed skills stay on the DSH host, and every path names
 * its host. Without `change_host`, a selected host is the agent's only machine, and the request carries that host's
 * own context under paths that name no host. Both checkouts share relative paths, the project skill name, and the
 * resource name, and differ in every content.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { createTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import * as AgentInstructions from '@deepseek-ai/dsh-agent-instructions'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import * as LocalExecHost from '@deepseek-ai/dsh-exec-host-local'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LlmRuntime, {
  LlmAdapter, ToolCallId, createUserMessage,
  type GenerateOptions, type LlmModelInfo, type LlmResolvedModelInfo, type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as SkillFileSystem from '@deepseek-ai/dsh-skill-filesystem'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as WorkingDirectoryContext from '@deepseek-ai/dsh-working-directory-context'
import * as ExecHostPolicy from '../src/index.ts'

const daemon = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-exec-host/src/daemon-entry.ts'))

/** One text block, then a stop. */
function textResponse(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

/** One tool call, then a tool-calls finish. */
function toolCall(id: string, name: string, args: object): StreamChunk[] {
  const callId = brandString<ToolCallId>(id)
  const argumentsJson = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: callId, name, argumentsDelta: argumentsJson },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name, arguments: argumentsJson } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

/** Model route that answers one scripted step per request and records every request it receives. */
class ScriptedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  private readonly script: StreamChunk[][] = []

  /** Append the steps of the next model calls. */
  plan(...steps: StreamChunk[][]): void {
    this.script.push(...steps)
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: 'scripted', name: 'Scripted', inputModalities: ['text'] }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text'] })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const chunks = this.script.shift()
    if (chunks === undefined) throw new Error('ScriptedAdapter: script exhausted')
    for (const chunk of chunks) yield chunk
  }
}

/** Registers the scripted route of one boot. */
function scriptedModel(adapter: ScriptedAdapter) {
  return {
    name: 'test-scripted-model',
    inject: ['llm'],
    apply(ctx: Context) {
      ctx.effect(() => ctx.llm.registerAdapter(['scripted'], adapter))
    },
  }
}

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  vi.unstubAllEnvs()
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function write(path: string, content: string): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

interface Booted {
  readonly ctx: Context
  readonly adapter: ScriptedAdapter
  readonly local: string
  readonly remote: string
  /** Home directory of the execution host's daemon, which inherits this process's environment. */
  readonly remoteHome: string
}

/**
 * Boot the composition with two checkouts of one layout. The harness home holds the user-global instruction file and
 * one installed skill; each checkout holds a root `AGENTS.md`, the identically named project skill, and its own
 * resource file. The home directory of the build host holds its own instruction file and one installed skill.
 */
async function boot(): Promise<Booted> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-exec-host-policy-checkout-')))
  const home = join(root, 'home')
  const local = join(root, 'local')
  const remote = join(root, 'remote')
  for (const [name, label] of [['local', 'Local'], ['remote', 'Remote']] as const) {
    const checkout = join(root, name)
    await mkdir(join(checkout, '.git'), { recursive: true })
    await write(join(checkout, 'AGENTS.md'), `${label} checkout instructions.\n`)
    await write(join(checkout, '.agents/skills/shared-skill/SKILL.md'), [
      '---', 'name: shared-skill', `description: ${label} project skill`, '---', '', `${label} skill body loads references/notes.md.`,
    ].join('\n'))
    await write(join(checkout, '.agents/skills/shared-skill/references/notes.md'), `${label} resource notes.\n`)
  }
  await write(join(home, 'AGENTS.md'), 'User-global instructions from the DSH host.\n')
  await write(join(home, '.agents/skills/installed-skill/SKILL.md'), [
    '---', 'name: installed-skill', 'description: Installed on the DSH host', '---', '', 'Installed skill body.',
  ].join('\n'))
  vi.stubEnv('DSH_HOME', home)
  vi.stubEnv('DSH_AGENTS_HOME', join(home, '.agents'))
  // The local daemon reads its home from the environment it inherits, so it never sees the real home of this user.
  const remoteHome = join(root, 'remote-home')
  await write(join(remoteHome, '.dsh/AGENTS.md'), 'Home instructions on the build host.\n')
  await write(join(remoteHome, '.agents/skills/home-skill/SKILL.md'), [
    '---', 'name: home-skill', 'description: Installed in the build host home', '---', '', 'Home skill body.',
  ].join('\n'))
  vi.stubEnv('HOME', remoteHome)
  vi.stubEnv('USERPROFILE', remoteHome)
  const adapter = new ScriptedAdapter()
  const modules = {
    'session-projection': SessionProjectionRegistry, sessions: SessionStore, 'session-data': PersistedSessionData, 'system-prompt': SystemPrompt,
    tools: ToolRuntime, agent: AgentRegistry,
    'agent-loop': AgentLoop, fs: LocalFileSystem, 'working-directory': WorkingDirectory,
    'working-directory-context': WorkingDirectoryContext, 'tool-fs': ToolFs,
    subprocess: LocalSubprocess, sandbox: LocalSandbox, 'sandbox-policy': SandboxPolicy,
    'exec-host': ExecHostRegistry, 'exec-host-local': LocalExecHost,
    'tool-registry-native': NativeRoot, 'exec-host-policy': ExecHostPolicy, 'agent-instructions': AgentInstructions,
    skill: SkillRegistry, 'skill-filesystem': SkillFileSystem, 'tool-skill': ToolSkill,
    llm: LlmRuntime, model: scriptedModel(adapter),
  }
  const file = join(root, 'cordis.yml')
  await writeFile(file, [
    '- name: cordis:session-projection',
    '- name: cordis:system-prompt', '  config:', "    personaPrefix: ''",
    '- name: cordis:tools',
    '- name: cordis:agent',
    '- name: cordis:sessions',
    '- name: cordis:session-data',
    '- name: cordis:agent-loop',
    '- name: cordis:llm', '- name: cordis:model',
    '- name: cordis:fs', '  config:', `    cwd: ${JSON.stringify(local)}`,
    '- name: cordis:working-directory', '  config:', `    defaultDirectory: ${JSON.stringify(local)}`,
    '- name: cordis:working-directory-context',
    '- name: cordis:tool-fs',
    '- name: cordis:subprocess', '- name: cordis:sandbox',
    '- name: cordis:sandbox-policy', '  config:', '    mode: danger-full-access',
    '- name: cordis:exec-host',
    '- name: cordis:exec-host-local', '  config:', `    ${JSON.stringify({ handle: 'build', displayName: 'Build box', cwd: remote, daemon })}`,
    '- name: cordis:tool-registry-native',
    '- name: cordis:exec-host-policy',
    '- name: cordis:agent-instructions', '  config:', '    maxBytes: 65536',
    '- name: cordis:skill',
    '- name: cordis:skill-filesystem', '  config:', `    ${JSON.stringify({ dshHome: home, agentsHome: join(home, '.agents'), watch: false })}`,
    '- name: cordis:tool-skill',
  ].join('\n') + '\n')
  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  Object.assign(ctx.loader.builtins, modules)
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(file).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  return { ctx, adapter, local, remote, remoteHome }
}

/** Make the build host the only machine the Session may use and run its calls there, as a workspace of a folder on a host does. */
async function selectBuildHost(ctx: Context, agent: Agent, cwd: string): Promise<void> {
  const host = { kind: 'exec-host', id: 'build', cwd } as const
  ctx.execHostPolicy.setAllowedHosts(agent.session, [host])
  await ctx.execHostPolicy.setCurrentHost(agent, host)
}

async function createAgent(ctx: Context, cwd: string): Promise<Agent> {
  return await createTestAgent(ctx, brandString<SessionId>('checkout-context'), { provider: 'scripted', model: 'scripted' }, { cwd })
}

/** Send one user turn and wait for the driver to return to idle. */
async function turn(ctx: Context, agent: Agent, text: string): Promise<void> {
  const idle = new Promise<void>((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject !== agent || status !== 'idle') return
      dispose()
      resolve()
    })
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await idle
}

function messageText(request: GenerateOptions): string {
  return request.messages.flatMap(message => message.content.map(block => block.type === 'text' ? block.text : '')).join('\n')
}

/** Text one request carries in messages of one user-context source kind. */
function contextText(request: GenerateOptions, kind: string): string {
  return contextTexts(request, kind).join('\n')
}

/** Text of each message of one user-context source kind that one request carries, in request order. */
function contextTexts(request: GenerateOptions, kind: string): string[] {
  return request.messages.flatMap((message) => {
    const source = (message as { source?: { kind?: string } }).source
    return message.role === 'user' && source?.kind === kind
      ? [message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')]
      : []
  })
}

describe('checkout instructions and skills through real Loader composition', () => {
  it.each(['local', 'remote'])('gives the agent the %s checkout as its only machine when change_host is disabled', async (checkout) => {
    const { ctx, adapter, local, remote, remoteHome } = await boot()
    const agent = await createAgent(ctx, local)
    const label = checkout === 'remote' ? 'Remote' : 'Local'
    if (checkout === 'remote') await selectBuildHost(ctx, agent, remote)
    adapter.plan(toolCall('read-checkout', 'read', { file_path: 'AGENTS.md' }), textResponse('Read the checkout.'))

    await turn(ctx, agent, 'Read the checkout instructions.')
    expect(adapter.requests).toHaveLength(2)
    const [first, afterRead] = adapter.requests
    const names = first!.tools?.map(tool => tool.name)
    expect(names).toContain('read')
    expect(names).not.toContain('change_host')
    expect(contextText(first!, 'agent-instructions')).toContain(`Instructions from: AGENTS.md\n\n${label} checkout instructions.`)
    // This machine's user-global instructions stay, and the home instructions of a selected host join them.
    expect(contextText(first!, 'agent-instructions')).toContain('User-global instructions from the DSH host.')
    const homeInstructions = `Instructions from: ${join(remoteHome, '.dsh/AGENTS.md')}\n\nHome instructions on the build host.`
    if (checkout === 'remote') expect(contextText(first!, 'agent-instructions')).toContain(homeInstructions)
    else expect(contextText(first!, 'agent-instructions')).not.toContain(homeInstructions)
    // The catalog lists the skills of the agent's only machine: the project and home skills of a selected host, and
    // none installed on this machine.
    const catalog = contextText(first!, 'skill-catalog')
    expect(catalog).toContain(`- \`shared-skill\`: ${label} project skill`)
    expect(catalog.includes('- `home-skill`: Installed in the build host home')).toBe(checkout === 'remote')
    expect(catalog.includes('- `installed-skill`: Installed on the DSH host')).toBe(checkout === 'local')
    const readResult = afterRead!.messages.find(message => message.role === 'tool')
    const readText = readResult?.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    expect(readText).toContain(`${label} checkout instructions.`)
    // The working-directory line names the directory on the agent's only machine.
    expect(messageText(first!)).toContain(`Current working directory: ${JSON.stringify(checkout === 'remote' ? remote : local)}.`)
    for (const request of adapter.requests) {
      expect(messageText(request)).not.toContain('Tool calls run on')
      expect(messageText(request)).not.toContain('on host')
    }
  })

  it('gives the agent the context of the host that a Host plugin selects between two turns', async () => {
    const { ctx, adapter, local, remote, remoteHome } = await boot()
    const agent = await createAgent(ctx, local)
    adapter.plan(textResponse('Started here.'), toolCall('load-remote', 'skill', { name: 'shared-skill' }), textResponse('Remote skill read.'))

    await turn(ctx, agent, 'Start on this machine.')
    await selectBuildHost(ctx, agent, remote)
    await turn(ctx, agent, 'Load the project skill.')
    const [, switched, loaded] = adapter.requests
    // The request that follows the selection adds the host's home file and the checkout's file, which differs from this
    // machine's; this machine's user-global instructions stay as the first request gave them.
    const instructions = contextTexts(switched!, 'agent-instructions')
    expect(instructions).toHaveLength(2)
    expect(instructions[1]).toContain(`Additional instructions from: ${join(remoteHome, '.dsh/AGENTS.md')}\n`)
    expect(instructions[1]).toContain('Home instructions on the build host.')
    expect(instructions[1]).toContain('Updated instructions from: AGENTS.md\n')
    expect(instructions[1]).toContain('Remote checkout instructions.')
    expect(instructions[1]).not.toContain('User-global instructions from the DSH host.')
    // The replacement catalog lists the host's skills and none installed on this machine.
    const catalog = contextTexts(switched!, 'skill-catalog').at(-1)
    expect(catalog).toContain('This complete catalog replaces every earlier available-skills list in this session')
    expect(catalog).toContain('- `shared-skill`: Remote project skill')
    expect(catalog).toContain('- `home-skill`: Installed in the build host home')
    expect(catalog).not.toContain('installed-skill')
    expect(messageText(loaded!)).toContain(`Base directory for this skill: ${join(remote, '.agents/skills/shared-skill')}\n`)
    // The working-directory line follows the selection.
    expect(contextTexts(switched!, 'runtime-context').at(-1)).toContain(`Current working directory: ${JSON.stringify(remote)}.`)
  }, 120_000)

  it('follows change_host for project instructions and skills, and returns to this machine with change_host local', async () => {
    const { ctx, adapter, local, remote } = await boot()
    adapter.plan(
      toolCall('switch-remote', 'change_host', { host: 'build' }),
      textResponse('Switched to the build host.'),
      toolCall('load-remote', 'skill', { name: 'shared-skill' }),
      toolCall('resource-remote', 'read', { file_path: join(remote, '.agents/skills/shared-skill/references/notes.md') }),
      textResponse('Remote skill read.'),
      toolCall('switch-local', 'change_host', { host: 'local' }),
      toolCall('load-local', 'skill', { name: 'shared-skill' }),
      toolCall('resource-local', 'read', { file_path: join(local, '.agents/skills/shared-skill/references/notes.md') }),
      textResponse('Local skill read.'),
    )
    const agent = await createAgent(ctx, local)
    // A Session that may use this machine and the build host lets its model switch between them.
    ctx.execHostPolicy.setAllowedHosts(agent.session, [{ kind: 'local' }, { kind: 'exec-host', id: 'build', cwd: remote }])
    expect(adapter.requests).toHaveLength(0)

    await turn(ctx, agent, 'Work in this checkout.')
    const [first, switched] = adapter.requests
    expect(messageText(first!)).toContain('Tool calls run on the local machine, host "local".')
    expect(messageText(switched!)).toContain(`Tool calls run on host "build" (Build box) in directory ${JSON.stringify(remote)}`)
    // The working-directory line keeps this machine's directory while the model can switch hosts.
    expect(contextTexts(switched!, 'runtime-context').at(-1)).toContain(`Current working directory: ${JSON.stringify(local)}.`)
    // Instruction paths name their host.
    expect(contextText(first!, 'agent-instructions')).toContain('Instructions from: AGENTS.md on host "local"\n\nLocal checkout instructions.')
    expect(contextText(first!, 'agent-instructions')).toContain('Instructions from: $DSH_HOME/AGENTS.md on host "local"\n\nUser-global instructions from the DSH host.')
    expect(contextText(first!, 'skill-catalog')).toContain('- `shared-skill`: Local project skill')
    expect(contextText(first!, 'skill-catalog')).toContain('- `installed-skill`: Installed on the DSH host')
    // The request that follows the switch carries the selected checkout's catalog and the one instruction file that
    // differs there, under a heading that names the build host; the user-global instructions stay as the first
    // request gave them.
    const switchedInstructions = contextTexts(switched!, 'agent-instructions')
    expect(switchedInstructions).toHaveLength(2)
    expect(switchedInstructions[1]).toContain('Updated instructions from: AGENTS.md on host "build"\n')
    expect(switchedInstructions[1]).toContain('Remote checkout instructions.')
    expect(switchedInstructions[1]).not.toContain('User-global instructions from the DSH host.')
    expect(contextText(switched!, 'skill-catalog')).toContain('- `shared-skill`: Remote project skill')
    expect(contextText(switched!, 'skill-catalog')).toContain('- `installed-skill`: Installed on the DSH host')

    await turn(ctx, agent, 'Load the project skill.')
    const [, , beforeLoad, loaded, resource] = adapter.requests
    expect(contextText(beforeLoad!, 'agent-instructions')).toContain('Remote checkout instructions.')
    expect(messageText(loaded!)).toContain(`Base directory for this skill: ${join(remote, '.agents/skills/shared-skill')} on host "build"\n`)
    expect(messageText(loaded!)).toContain('Remote skill body loads references/notes.md.')
    expect(messageText(resource!)).toContain(`<path>${join(remote, '.agents/skills/shared-skill/references/notes.md')}</path>`)
    expect(messageText(resource!)).toContain('Remote resource notes.')
    expect(messageText(resource!)).not.toContain('Local resource notes.')

    await turn(ctx, agent, 'Go back to this machine.')
    const [, , , , , , back, backLoaded, backResource] = adapter.requests
    // The request that follows the switch back carries this machine's instruction file again.
    const backInstructions = contextTexts(back!, 'agent-instructions')
    expect(backInstructions).toHaveLength(3)
    expect(backInstructions[2]).toContain('Updated instructions from: AGENTS.md on host "local"\n')
    expect(backInstructions[2]).toContain('Local checkout instructions.')
    expect(backInstructions[2]).not.toContain('User-global instructions from the DSH host.')
    expect(contextText(back!, 'skill-catalog')).toContain('- `shared-skill`: Local project skill')
    expect(messageText(backLoaded!)).toContain(`Base directory for this skill: ${join(local, '.agents/skills/shared-skill')} on host "local"\n`)
    expect(messageText(backLoaded!)).toContain('Local skill body loads references/notes.md.')
    expect(messageText(backResource!)).toContain(`<path>${join(local, '.agents/skills/shared-skill/references/notes.md')}</path>`)
    expect(messageText(backResource!)).toContain('Local resource notes.')

    expect(agent.session.snapshotEvents().flatMap(event =>
      event.type === 'workspace-root/change' ? [event.data] : [])).toEqual([
      { cwd: local, host: { id: 'build', cwd: remote } },
      { cwd: local },
    ])
    expect(adapter.requests).toHaveLength(9)
    expect(await readFile(join(remote, 'AGENTS.md'), 'utf8')).toBe('Remote checkout instructions.\n')
    expect(await readFile(join(local, 'AGENTS.md'), 'utf8')).toBe('Local checkout instructions.\n')
  }, 120_000)
})
