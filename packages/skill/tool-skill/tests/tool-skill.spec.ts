import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { afterEach, describe, expect, it } from 'vitest'
import { createUnpublishedSession, MemorySessionDataService, unsupportedModel, provideWorkingDirectoryFixture, unsupportedInbox } from '@deepseek-ai/dsh-agent-loop-testkit'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type ToolCallId, type Message } from '@deepseek-ai/dsh-llm'
import type { ContextFormed, MessageSource } from '@deepseek-ai/dsh-llm'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import {
  SESSION_FORMAT_VERSION, type SessionId, type SessionEvent, type UserMessage,
} from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session-store'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import AgentRegistry, { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import SkillRegistry, { type SkillSummary } from '@deepseek-ai/dsh-skill'
import * as SkillFileSystem from '@deepseek-ai/dsh-skill-filesystem'
import type { ExecHostPolicyService } from '@deepseek-ai/dsh-exec-host-policy'
import * as toolSkill from '@deepseek-ai/dsh-tool-skill'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'dsh-tool-skill': { kind: 'dsh-tool-skill' } & ContextFormed
    'later-contribution': { kind: 'later-contribution' } & ContextFormed
  }
}

type CheckpointSource = Extract<MessageSource, { readonly kind: 'compact-checkpoint' }>

/** Build a typed checkpoint source for a skill projection fixture. */
function checkpointSource(compactionId: string): CheckpointSource {
  return { kind: 'compact-checkpoint', compactionId: compactionId as CheckpointSource['compactionId'] }
}

const testToolSignal = new AbortController().signal

/** Every temp dir created by this file, removed after each test. */
const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempDir(name: string): Promise<string> {
  const dir = await import('node:fs/promises').then(fs => fs.mkdtemp(join(tmpdir(), `dsh-${name}-`)))
  tempDirs.push(dir)
  return dir
}

async function writeSkill(root: string, name: string, description: string, body: string): Promise<void> {
  const dir = join(root, name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`)
}

/** What the skill tool reads from `ctx.execHostPolicy`; a test changes `canSwitch` between calls. */
interface HostSwitch extends Pick<ExecHostPolicyService, 'canSwitchHosts' | 'localAlias'> {
  /** Whether the model of every Session can switch hosts. */
  canSwitch: boolean
}

/** A `ctx.execHostPolicy` double that names the local host `local`. */
function hostSwitching(canSwitch: boolean): HostSwitch {
  const double: HostSwitch = { canSwitch, localAlias: 'local', canSwitchHosts: () => double.canSwitch }
  return double
}

async function setup(
  home: string, config: toolSkill.Config = {},
  host?: (session: Session) => { readonly id: string; readonly cwd: string } | undefined,
  hostSwitch?: HostSwitch,
): Promise<Context> {
  const ctx = new Context()
  if (host === undefined) provideWorkingDirectoryFixture(ctx, home)
  else {
    ctx.provide('workingDirectory', {
      ensure: (agent: Agent) => Promise.resolve(agent.session.header.cwd ?? home),
      host,
    })
  }
  // The service reports what the skill tool reads; the switch-style plugin around it is not needed here.
  if (hostSwitch !== undefined) ctx.provide('execHostPolicy', hostSwitch)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false })
  await ctx.plugin(toolSkill, config)
  return ctx
}

async function agentForCwd(ctx: Context, cwd: string): Promise<Agent> {
  const id = brandString<SessionId>(`tool-skill-${cwd}`)
  const session = await createUnpublishedSession(ctx, {
    id,
    seed: [],
    header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd, isSeeded: false },
  })
  return {
    ctx: new Context(),
    id,
    options: {},
    session,
    model: unsupportedModel(),
    inbox: unsupportedInbox(),
    status: 'idle',
    send: () => {},
    followup: () => {},
    wake: () => {},
    steer: () => {},
    inject: () => { throw new Error('step-boundary catalog must not use agent.inject()') },
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}

function sessionAgent(session: Session, id = 'tool-skill-agent'): Agent {
  const agent: Agent = {
    id: brandString<SessionId>(id),
    options: {},
    session,
    model: unsupportedModel(),
    inbox: unsupportedInbox(),
    status: 'running',
    ctx: new Context(),
    send: () => {},
    followup: () => {},
    wake: () => {},
    steer: () => {},
    inject: () => { throw new Error('step-boundary catalog must not use agent.inject()') },
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  return agent
}

function openMessageTurn(session: Session, turn = 1): void {
  session.append('turn/start', { turn })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: `turn ${turn}` }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
}

async function fireStep(ctx: Context, agent: Agent, turn: number, step: number): Promise<void> {
  const signal = new AbortController().signal
  const decision = await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { modelSelection: { provider: 'mock', model: 'mock' }, messages: [], turn, step, signal },
    () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
  )
  if (decision.kind === 'enter') {
    for (const message of decision.messages) {
      agent.session.append('user/message', message, { surfaceOp: 'append' })
    }
  }
}

async function proposeStep(
  ctx: Context,
  agent: Agent,
  messages: UserMessage[],
): Promise<PreStepDecision> {
  const signal = new AbortController().signal
  return await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { modelSelection: { provider: 'mock', model: 'mock' }, messages, turn: 1, step: 1, signal },
    () => Promise.resolve({ kind: 'enter' as const, messages }),
  )
}

function catalogMessages(session: Session): Extract<SessionEvent, { type: 'user/message' }>[] {
  return session.snapshotEvents().filter((event): event is Extract<SessionEvent, { type: 'user/message' }> => event.type === 'user/message'
    && event.data.source.kind === 'skill-catalog')
}

function readableCatalog(event: Extract<SessionEvent, { type: 'user/message' }>): boolean {
  const entries = (event.data.source as { entries?: unknown }).entries
  return Array.isArray(entries)
    && entries.every(entry => typeof entry === 'object' && entry !== null
      && typeof (entry as { name?: unknown }).name === 'string'
      && typeof (entry as { description?: unknown }).description === 'string')
}

function catalogContent(entries: string[]): Message['content'] {
  return [{
    type: 'text',
    text: ['<system-reminder>', '<available_skills>', ...entries, '</available_skills>', '</system-reminder>'].join('\n'),
  }]
}

async function composePrefix(ctx: Context, cwd: string, signal = new AbortController().signal): Promise<Message[]> {
  return await composePrefixForAgent(ctx, await agentForCwd(ctx, cwd), signal)
}

async function composePrefixForAgent(ctx: Context, agent: Agent, signal = new AbortController().signal): Promise<Message[]> {
  const decision = await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { modelSelection: { provider: 'mock', model: 'mock' }, messages: [], turn: 1, step: 1, signal },
    () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
  )
  if (decision.kind === 'enter') {
    for (const message of decision.messages) {
      agent.session.append('user/message', message, { surfaceOp: 'append' })
    }
  }
  return agent.session.deriveMessages()
}

async function mintAgentScope(ctx: Context, subject: string | Agent): Promise<{ agent: Agent; scope: Scope }> {
  const agent = typeof subject === 'string' ? await agentForCwd(ctx, subject) : subject
  let scope!: Scope
  await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, agent) }, {
    inject: ['tools'],
  }))
  return { agent, scope }
}

describe('dsh-tool-skill', () => {
  it('registers the skill tool schema and removes it on dispose', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AgentRegistry)
    const home = await tempDir('tool-schema')
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false })
    ctx.skills.register({ name: 'lifecycle-skill', description: 'Lifecycle', source: 'runtime', content: 'body' })

    const fiber = await ctx.plugin(toolSkill)
    expect(ctx.tools.getAll().map(tool => tool.name)).toEqual(['skill'])
    expect(await composePrefix(ctx, '/workspace')).toHaveLength(1)
    expect(ctx.tools.get('skill')?.host).toBe('independent')
    expect(ctx.tools.get('skill')?.presentCall?.({ name: 'project-skill' })).toEqual({
      card: 'generic',
      title: 'Load skill project-skill',
      kind: 'read',
      rawInput: 'project-skill',
    })
    await fiber.dispose()
    expect(ctx.tools.getAll()).toEqual([])
    expect(await composePrefix(ctx, '/workspace')).toEqual([])

    toolSkill.apply(ctx)
    expect(ctx.tools.getAll().map(tool => tool.name)).toEqual(['skill'])
  })

  it('looks skills up in the checkout of the selected execution host for the catalog, loads, and invocations', async () => {
    const home = await tempDir('exec-host-policy-lookup')
    // The interface an Agent carries, which the store's class satisfies.
    const selected = new Set<Agent['session']>()
    const ctx = await setup(home, {}, session => selected.has(session) ? { id: 'build', cwd: '/srv/app' } : undefined)
    const lookups: { cwd?: string | undefined; host?: string | undefined }[] = []
    const candidate = (host: string | undefined) => ({
      name: 'checkout-skill',
      description: host === undefined ? 'Local checkout skill' : `Checkout skill on ${host}`,
      invocation: { modelInvocable: true, userInvocable: true },
      source: 'project-agents',
      provider: 'checkout-probe',
      rank: 10,
      locator: host ?? 'local',
    })
    ctx.skills.registerProvider(() => ({
      name: 'checkout-probe',
      async list({ cwd, host }) {
        lookups.push({ cwd, host })
        return [candidate(host)]
      },
      async get(found, { host }) {
        const where = host ?? 'local'
        return { ...candidate(host), content: `Body from ${String(found.locator)} read in ${where}.` }
      },
    }))
    const agent = await agentForCwd(ctx, '/workspace/local')
    selected.add(agent.session)

    const catalog = JSON.stringify(await composePrefixForAgent(ctx, agent))
    expect(catalog).toContain('Checkout skill on build')
    const loaded = await executeToolFixture(ctx, {
      signal: testToolSignal, callId: brandString<ToolCallId>('checkout-load'), name: 'skill', arguments: { name: 'checkout-skill' }, agent,
    })
    expect(JSON.stringify(loaded.content)).toContain('Body from build read in build.')
    const invoked = await proposeStep(ctx, agent, [createUserMessage({ content: [{ type: 'text', text: '/checkout-skill' }], source: { kind: 'user' } })])
    if (invoked.kind !== 'enter') throw new Error('expected enter')
    expect(JSON.stringify(invoked.messages.at(-1)?.content)).toContain('Body from build read in build.')
    expect(lookups.every(lookup => lookup.cwd === '/srv/app' && lookup.host === 'build')).toBe(true)

    selected.delete(agent.session)
    expect(JSON.stringify(await composePrefixForAgent(ctx, agent))).toContain('Local checkout skill')
    expect(lookups.at(-1)).toEqual({ cwd: '/workspace/local', host: undefined })
  })

  it('names the host of a base directory while the model can switch hosts, and none otherwise', async () => {
    const home = await tempDir('exec-host-policy-names')
    const selected = new Set<Agent['session']>()
    const hostSwitch = hostSwitching(true)
    const ctx = await setup(home, {}, session => selected.has(session) ? { id: 'build', cwd: '/srv/app' } : undefined, hostSwitch)
    const summary = {
      name: 'base-skill', description: 'Base skill', invocation: { modelInvocable: true, userInvocable: true },
      source: 'project-agents', provider: 'base-probe',
    }
    // A provider names the execution host that holds a directory it read there.
    const base = (host: string | undefined) => ({ kind: 'directory' as const, path: '/skills/base', ...host === undefined ? {} : { host } })
    ctx.skills.registerProvider(() => ({
      name: 'base-probe',
      async list({ host }) {
        return [{ ...summary, resourceBase: base(host), rank: 10, locator: null }]
      },
      async get(_found, { host }) {
        return { ...summary, resourceBase: base(host), content: 'Base body.' }
      },
    }))
    const agent = await agentForCwd(ctx, '/workspace/local')
    const load = async () => {
      const result = await executeToolFixture(ctx, {
        signal: testToolSignal, callId: brandString<ToolCallId>('base-load'), name: 'skill', arguments: { name: 'base-skill' }, agent,
      })
      return { text: result.content.map(block => block.type === 'text' ? block.text : '').join(''), value: result.value }
    }

    expect((await load()).text).toContain('Base directory for this skill: /skills/base on host "local"\n')
    const invoked = await proposeStep(ctx, agent, [createUserMessage({ content: [{ type: 'text', text: '/base-skill' }], source: { kind: 'user' } })])
    if (invoked.kind !== 'enter') throw new Error('expected enter')
    expect(JSON.stringify(invoked.messages.at(-1)?.content)).toContain('Base directory for this skill: /skills/base on host \\"local\\"')
    selected.add(agent.session)
    const remote = await load()
    expect(remote.text).toContain('Base directory for this skill: /skills/base on host "build"\n')
    expect(remote.value).toMatchObject({ resourceBase: { kind: 'directory', path: '/skills/base', host: 'build' } })

    // A selected host that is the agent's only machine needs no name.
    hostSwitch.canSwitch = false
    const only = await load()
    expect(only.text).toContain('Base directory for this skill: /skills/base\n')
    expect(JSON.stringify(only.value)).not.toContain('"host"')
  })

  it('decides the host switch once, so a list recorded during a lookup changes neither the filter nor the name', async () => {
    const home = await tempDir('exec-host-policy-snapshot')
    const selected = new Set<Agent['session']>()
    const hostSwitch = hostSwitching(true)
    const ctx = await setup(home, {}, session => selected.has(session) ? { id: 'build', cwd: '/srv/app' } : undefined, hostSwitch)
    // The skill's directory is on this machine, which the selected host's Session reads only while it can switch.
    const found = {
      name: 'snapshot-skill', description: 'Snapshot skill', invocation: { modelInvocable: true, userInvocable: true },
      source: 'project-agents', provider: 'snapshot-probe', rank: 10, locator: null,
      resourceBase: { kind: 'directory' as const, path: '/skills/base' },
    }
    ctx.skills.registerProvider(() => ({
      name: 'snapshot-probe',
      async list() {
        // The list shrinks to the selected host alone while the registry awaits this provider.
        hostSwitch.canSwitch = false
        return [found]
      },
      async get() {
        return { ...found, content: 'Base body.' }
      },
    }))
    const agent = await agentForCwd(ctx, '/workspace/local')
    selected.add(agent.session)
    // The lookup started while the model could switch hosts: the skill of this machine stays usable, and its
    // directory names this machine. A filter or a name that read the shorter list would drop or unname it.
    const result = await executeToolFixture(ctx, {
      signal: testToolSignal, callId: brandString<ToolCallId>('snapshot-load'), name: 'skill', arguments: { name: 'snapshot-skill' }, agent,
    })
    expect(result.content.map(block => block.type === 'text' ? block.text : '').join('')).toContain('Base directory for this skill: /skills/base on host "local"')
  })

  it('leaves out the skills of this machine while a selected execution host is the agent\'s only machine', async () => {
    const home = await tempDir('exec-host-policy-only-machine')
    const selected = new Set<Agent['session']>()
    const hostSwitch = hostSwitching(false)
    const ctx = await setup(home, {}, session => selected.has(session) ? { id: 'build', cwd: '/srv/app' } : undefined, hostSwitch)
    const skills: Omit<SkillSummary, 'invocation' | 'source' | 'provider'>[] = [
      { name: 'remote-skill', description: 'On the build host', resourceBase: { kind: 'directory', path: '/srv/app/.agents/skills/remote-skill', host: 'build' } },
      { name: 'local-skill', description: 'On this machine', resourceBase: { kind: 'directory', path: '/home/me/.agents/skills/local-skill' } },
      { name: 'url-skill', description: 'At a URL', resourceBase: { kind: 'url', url: 'https://skills.example.test/url-skill' } },
      { name: 'opaque-skill', description: 'Managed by a plugin here', resourceBase: { kind: 'opaque', description: 'plugin memory' } },
      { name: 'plain-skill', description: 'Without resources' },
      { name: 'moved-skill', description: 'Listed on the build host', resourceBase: { kind: 'directory', path: '/srv/app/.agents/skills/moved-skill', host: 'build' } },
    ]
    ctx.skills.registerProvider(() => ({
      name: 'mixed-probe',
      async list() {
        return skills.map(skill => ({
          ...skill, invocation: { modelInvocable: true, userInvocable: true }, source: 'runtime', provider: 'mixed-probe', rank: 10, locator: null,
        }))
      },
      async get(found) {
        // A later discovery can find a skill of the same name on this machine only.
        if (found.name === 'moved-skill') return { ...found, resourceBase: { kind: 'directory', path: '/home/me/.agents/skills/moved-skill' }, content: 'Local copy.' }
        return { ...found, content: `${found.name} body.` }
      },
    }))
    const agent = await agentForCwd(ctx, '/workspace/local')
    const catalog = async () => JSON.stringify(await composePrefixForAgent(ctx, agent))
    selected.add(agent.session)

    const only = await catalog()
    for (const name of ['remote-skill', 'url-skill', 'plain-skill']) expect(only).toContain(`\`${name}\``)
    for (const name of ['local-skill', 'opaque-skill']) expect(only).not.toContain(`\`${name}\``)
    for (const name of ['local-skill', 'moved-skill']) {
      const loaded = await executeToolFixture(ctx, {
        signal: testToolSignal, callId: brandString<ToolCallId>(`${name}-load`), name: 'skill', arguments: { name }, agent,
      })
      expect(loaded.error?.info).toEqual({ name: 'SkillError', code: 'SKILL_NOT_FOUND' })
      const invoked = await proposeStep(ctx, agent, [createUserMessage({ content: [{ type: 'text', text: `/${name}` }], source: { kind: 'user' } })])
      if (invoked.kind !== 'enter') throw new Error('expected enter')
      expect(JSON.stringify(invoked.messages)).not.toMatch(/local-skill body\.|Local copy\./)
    }

    // On this machine, and while the model can switch hosts, every skill qualifies.
    selected.delete(agent.session)
    expect(await catalog()).toContain('`local-skill`')
    selected.add(agent.session)
    hostSwitch.canSwitch = true
    expect(await catalog()).toContain('`local-skill`')
  })

  it('keeps the skills of this machine on a selected execution host without the exec-host-policy service', async () => {
    const home = await tempDir('exec-host-policy-no-service')
    const ctx = await setup(home, {}, () => ({ id: 'build', cwd: '/srv/app' }))
    ctx.skills.register({
      name: 'local-skill', description: 'On this machine', source: 'runtime', provider: 'runtime',
      resourceBase: { kind: 'directory', path: '/home/me/.agents/skills/local-skill' }, content: 'Local body.',
    })
    const agent = await agentForCwd(ctx, '/workspace/local')
    expect(JSON.stringify(await composePrefixForAgent(ctx, agent))).toContain('`local-skill`')
  })

  it('forwards the step abort signal to skill discovery', async () => {
    const home = await tempDir('tool-prefix-signal')
    const ctx = await setup(home)
    let seenSignal: AbortSignal | undefined
    ctx.skills.registerProvider(() => ({
      name: 'signal-probe',
      async list(options) {
        seenSignal = options.signal
        return []
      },
      async get() {
        return undefined
      },
    }))
    const controller = new AbortController()

    await composePrefix(ctx, '/workspace', controller.signal)

    expect(seenSignal).toBe(controller.signal)
  })

  it('injects a stable durable name-and-description catalog at the first step', async () => {
    const home = await tempDir('tool-catalog')
    const ctx = await setup(home, { catalogDescriptionMaxLength: 50 })
    ctx.skills.register({
      name: 'z-skill',
      description: 'Long   description '.repeat(5),
      whenToUse: 'Never render this routing hint.',
      source: 'secret-source',
      provider: 'runtime',
      resourceBase: { kind: 'directory', path: '/secret/path' },
      content: 'Secret body.',
    })
    ctx.skills.register({
      name: 'a-skill',
      description: 'Use {{placeholder}} <safely> & carefully.',
      source: 'runtime',
      provider: 'runtime',
      content: 'A body.',
    })
    ctx.skills.register({
      name: 'model-only-skill',
      description: 'Model-only skill.',
      invocation: { modelInvocable: true, userInvocable: false },
      source: 'runtime',
      content: 'Model-only body.',
    })
    ctx.skills.register({
      name: 'user-only-skill',
      description: 'User-only skill.',
      invocation: { modelInvocable: false, userInvocable: true },
      source: 'runtime',
      content: 'User-only body.',
    })
    ctx.on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      if (decision.kind === 'reject') return decision
      return {
        ...decision,
        messages: [
          ...decision.messages,
          createUserMessage({
            content: [{ type: 'text', text: 'later contribution' }],
            source: { kind: 'later-contribution' },
          }),
        ],
      }
    })

    const prefix = await composePrefix(ctx, '/workspace')

    expect(prefix).toEqual([
      {
        id: expect.any(String) as unknown,
        role: 'user',
        content: [{ type: 'text', text: 'later contribution' }],
        source: { kind: 'later-contribution' },
      },
      {
        id: expect.any(String) as unknown,
        role: 'user',
        source: {
          kind: 'skill-catalog',
          form: 'catalog',
          entries: [
            { name: 'a-skill', description: 'Use {{placeholder}} <safely> & carefully.' },
            { name: 'model-only-skill', description: 'Model-only skill.' },
            { name: 'z-skill', description: 'Long description Long description Long descript...' },
          ],
        },
        content: [{
          type: 'text',
          text: [
            '<system-reminder>',
            'A skill is a reusable set of task-specific instructions. The following skills are available in this session:',
            '',
            '<available_skills>',
            '- `a-skill`: Use {{placeholder}} &lt;safely&gt; &amp; carefully.',
            '- `model-only-skill`: Model-only skill.',
            '- `z-skill`: Long description Long description Long descript...',
            '</available_skills>',
            '',
            "If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.",
            'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
            '</system-reminder>',
          ].join('\n'),
        }],
      },
    ])
    const rendered = JSON.stringify(prefix[1])
    expect(rendered).not.toContain('whenToUse')
    expect(rendered).not.toContain('secret-source')
    expect(rendered).not.toContain('/secret/path')
    expect(rendered).not.toContain('Secret body')
    expect(rendered).not.toContain('user-only-skill')
    expect(renderPrompt(await ctx.systemPrompt.assemble({ agent: await agentForCwd(ctx, '/workspace') }))).not.toContain('<available_skills>')
  })

  it('does not inject a catalog when no model-invocable skills are available', async () => {
    const home = await tempDir('tool-empty-catalog')
    const ctx = await setup(home)
    ctx.skills.register({
      name: 'user-only-skill',
      description: 'User-only skill',
      invocation: { modelInvocable: false, userInvocable: true },
      source: 'runtime',
      content: 'User-only body.',
    })

    const agent = await agentForCwd(ctx, '/workspace')
    expect(await composePrefixForAgent(ctx, agent)).toEqual([])
    expect(await composePrefixForAgent(ctx, agent)).toEqual([])
  })

  it('reports incomplete empty discovery and publishes recovery without an entry change', async () => {
    const home = await tempDir('tool-incomplete-prefix')
    const ctx = await setup(home)
    let failing = true
    const provider = {
      name: 'recovering',
      async list() {
        if (failing) throw new Error('temporarily unavailable')
        return []
      },
      async get() {
        return undefined
      },
    }
    let invalidate = (): void => {}
    ctx.skills.registerProvider((control) => {
      invalidate = control.invalidate
      return provider
    })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('incomplete-prefix') })
    const agent = sessionAgent(session)
    openMessageTurn(session)

    await composePrefixForAgent(ctx, agent)
    expect(catalogMessages(session)).toMatchObject([{ data: { source: { entries: [], incomplete: true } } }])
    const initial = JSON.stringify(catalogMessages(session)[0]?.data.content)
    expect(initial).toContain('No skills could be confirmed in this discovery attempt.')
    expect(initial).toContain('Discovery will be retried on the next request.')
    expect(initial).not.toContain('The following skills are available')
    expect(initial).not.toContain('If the user names a skill')
    await fireStep(ctx, agent, 1, 1)
    expect(catalogMessages(session)).toHaveLength(1)
    failing = false
    invalidate()
    await fireStep(ctx, agent, 1, 1)

    expect(catalogMessages(session)).toHaveLength(2)
    expect(catalogMessages(session)[1]?.data.source).toEqual({
      kind: 'skill-catalog', form: 'catalog', update: true, entries: [],
    })
  })

  it('distinguishes an incomplete empty replacement from confirmed removal and republishes recovery', async () => {
    const home = await tempDir('tool-incomplete-empty-update')
    const ctx = await setup(home)
    const definition = { name: 'recovering-skill', description: 'Recovering skill', source: 'runtime' as const, content: 'Recovered body.' }
    const unregister = ctx.skills.register(definition)
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('incomplete-empty-update') })
    const agent = sessionAgent(session)
    openMessageTurn(session)
    await composePrefixForAgent(ctx, agent)
    unregister()
    const unregisterFailure = ctx.skills.registerProvider(() => ({
      name: 'unavailable',
      async list() { throw new Error('temporarily unavailable') },
      async get() { return undefined },
    }))

    await fireStep(ctx, agent, 1, 1)
    const update = catalogMessages(session)[1]
    expect(update?.data.source).toMatchObject({ update: true, incomplete: true, entries: [] })
    const text = JSON.stringify(update?.data.content)
    expect(text).toContain('No skills could be confirmed in this discovery attempt.')
    expect(text).toContain('Discovery will be retried on the next request.')
    expect(text).toContain('Do not use names from earlier skill catalogs.')
    expect(text).not.toContain('No skills are currently available')
    expect(text).not.toContain('Listed skills remain available')
    await fireStep(ctx, agent, 1, 2)
    expect(catalogMessages(session)).toHaveLength(2)

    unregisterFailure()
    ctx.skills.register(definition)
    await fireStep(ctx, agent, 1, 3)
    expect(catalogMessages(session)[2]?.data.source).toEqual({
      kind: 'skill-catalog', form: 'catalog', update: true,
      entries: [{ name: 'recovering-skill', description: 'Recovering skill' }],
    })
  })

  it('records an empty baseline across repeated step observations', async () => {
    const home = await tempDir('tool-empty-step')
    const ctx = await setup(home)
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('empty-step') })
    const agent = sessionAgent(session)
    openMessageTurn(session)

    await fireStep(ctx, agent, 1, 1)
    await fireStep(ctx, agent, 1, 2)

    expect(catalogMessages(session)).toEqual([])
  })

  it('deduplicates or replaces a catalog already proposed for the same step', async () => {
    const home = await tempDir('tool-proposed-catalog')
    const ctx = await setup(home)
    const disposeFirst = ctx.skills.register({
      name: 'first-skill',
      description: 'First skill',
      source: 'runtime',
      content: 'First body.',
    })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('proposed-catalog') })
    const agent = sessionAgent(session)
    openMessageTurn(session)
    await fireStep(ctx, agent, 1, 1)
    const initial = catalogMessages(session)[0]?.data
    if (initial === undefined) throw new Error('expected initial catalog')

    const duplicate = await proposeStep(ctx, agent, [initial])
    expect(duplicate).toEqual({ kind: 'enter', messages: [] })

    ctx.skills.register({
      name: 'second-skill',
      description: 'Second skill',
      source: 'runtime',
      content: 'Second body.',
    })
    const companion = createUserMessage({
      content: [{ type: 'text', text: 'keep this message' }],
      source: { kind: 'user' },
    })
    const replaced = await proposeStep(ctx, agent, [companion, initial])
    expect(replaced.kind).toBe('enter')
    if (replaced.kind === 'reject') throw new Error('expected catalog replacement')
    expect(replaced.messages).toHaveLength(2)
    expect(replaced.messages[0]).toBe(companion)
    expect(replaced.messages[1]?.id).not.toBe(initial.id)
    expect(JSON.stringify(replaced.messages[1]?.content)).toContain('second-skill')

    disposeFirst()
  })

  it('removes a stale proposed catalog before the first empty baseline', async () => {
    const home = await tempDir('tool-proposed-empty-catalog')
    const ctx = await setup(home)
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('proposed-empty-catalog') })
    const malformed = createUserMessage({
      content: [{ type: 'text', text: 'preserve unreadable claimed context' }],
      source: { kind: 'skill-catalog', form: 'catalog' } as never,
    })
    const stale = createUserMessage({
      content: catalogContent(['- `stale-skill`: Stale skill']),
      source: {
        kind: 'skill-catalog',
        form: 'catalog',
        entries: [{ name: 'stale-skill', description: 'Stale skill' }],
      },
    })

    const decision = await proposeStep(ctx, sessionAgent(session), [malformed, stale])

    expect(decision).toEqual({ kind: 'enter', messages: [malformed] })
  })

  it('keeps a proposed catalog that already matches the current snapshot', async () => {
    const home = await tempDir('tool-matching-proposal')
    const ctx = await setup(home)
    ctx.skills.register({
      name: 'first-skill',
      description: 'First skill',
      source: 'runtime',
      content: 'First body.',
    })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('matching-proposal') })
    const proposed = createUserMessage({
      content: catalogContent(['- `first-skill`: First skill']),
      source: {
        kind: 'skill-catalog',
        form: 'catalog',
        entries: [{ name: 'first-skill', description: 'First skill' }],
      },
    })

    const decision = await proposeStep(ctx, sessionAgent(session), [proposed])

    expect(decision).toEqual({ kind: 'enter', messages: [proposed] })
  })

  it('injects complete replacement catalogs for additions and an empty tombstone for removals', async () => {
    const home = await tempDir('tool-dynamic-catalog')
    const ctx = await setup(home)
    const disposeFirst = ctx.skills.register({
      name: 'first-skill',
      description: 'First skill',
      source: 'runtime',
      content: 'First body.',
    })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('dynamic-catalog') })
    const agent = sessionAgent(session)
    openMessageTurn(session)

    expect(JSON.stringify(await composePrefixForAgent(ctx, agent))).toContain('first-skill')
    await fireStep(ctx, agent, 1, 1)
    expect(catalogMessages(session)).toHaveLength(1)

    const disposeSecond = ctx.skills.register({
      name: 'second-skill',
      description: 'Second skill',
      source: 'runtime',
      content: 'Second body.',
    })
    await fireStep(ctx, agent, 1, 2)

    const addition = catalogMessages(session)[1]
    if (addition?.type !== 'user/message') throw new Error('expected catalog addition')
    expect(JSON.stringify(addition.data.content)).toContain('first-skill')
    expect(JSON.stringify(addition.data.content)).toContain('second-skill')

    disposeSecond()
    disposeFirst()
    await fireStep(ctx, agent, 1, 3)

    const removal = catalogMessages(session)[2]
    if (removal?.type !== 'user/message') throw new Error('expected catalog removal')
    expect(JSON.stringify(removal.data.content)).toContain('No skills are currently available')
    expect(JSON.stringify(removal.data.content)).not.toContain('first-skill')
    expect(JSON.stringify(removal.data.content)).not.toContain('second-skill')

    await fireStep(ctx, agent, 1, 4)
    expect(catalogMessages(session)).toHaveLength(3)
  })

  it('resumes from the durable entries of the latest visible catalog', async () => {
    // Catalog identity lives on `source.entries`: the model-facing prose does
    // not decide whether a republish is needed, so a seeded message is
    // recognized by its source alone and malformed prose cannot hide (or fake)
    // a published catalog. A foreign-sourced message is not this plugin's
    // catalog at all.
    const home = await tempDir('tool-catalog-resume')
    const ctx = await setup(home)
    ctx.skills.register({
      name: 'resumed-skill',
      description: 'Resumed skill',
      source: 'runtime',
      content: 'Resumed body.',
    })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('catalog-resume') })
    const agent = sessionAgent(session)
    openMessageTurn(session)
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'prose a reader cannot rely on' }],
      source: {
        kind: 'skill-catalog',
        form: 'catalog',
        entries: [{ name: 'old-skill', description: 'Old skill' }],
      },
    }), { surfaceOp: 'append' })
    session.append('user/message', createUserMessage({
      content: catalogContent(['- `resumed-skill`: Resumed skill']),
      source: { kind: 'dsh-tool-skill' },
    }), { surfaceOp: 'append' })

    await fireStep(ctx, agent, 1, 1)

    // The seeded entries differ from the live snapshot, so one replacement
    // lands; the foreign-sourced lookalike neither counts as published nor
    // suppresses it.
    expect(catalogMessages(session)).toHaveLength(2)
    const latest = catalogMessages(session).at(-1)
    expect(latest?.data.source).toMatchObject({
      kind: 'skill-catalog',
      form: 'catalog',
      update: true,
      entries: [{ name: 'resumed-skill', description: 'Resumed skill' }],
    })
    expect(JSON.stringify(latest?.data.content)).toContain('resumed-skill')

    // A second step over unchanged entries republishes nothing.
    await fireStep(ctx, agent, 1, 2)
    expect(catalogMessages(session)).toHaveLength(2)
  })

  it('treats a malformed durable catalog as unrecognizable instead of failing the step', async () => {
    // Seeds reach `agent.session.snapshotEvents()` from persistence on resume or fork,
    // and seed validation only guarantees a source object with a non-empty
    // `kind`. A catalog whose entries are missing or wrongly shaped must be
    // skipped like any foreign record; throwing here would fail every later
    // step of that session at the latest possible point.
    const home = await tempDir('tool-catalog-malformed')
    const ctx = await setup(home)
    ctx.skills.register({
      name: 'live-skill',
      description: 'Live skill',
      source: 'runtime',
      content: 'Live body.',
    })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('catalog-malformed') })
    const agent = sessionAgent(session)
    openMessageTurn(session)
    for (const source of [
      { kind: 'skill-catalog', form: 'catalog' },
      { kind: 'skill-catalog', form: 'catalog', entries: null },
      { kind: 'skill-catalog', form: 'catalog', entries: 'not-an-array' },
      { kind: 'skill-catalog', form: 'catalog', entries: [null] },
      { kind: 'skill-catalog', form: 'catalog', entries: [{ name: 'x' }] },
      { kind: 'skill-catalog', form: 'catalog', entries: [{ description: 'no name' }] },
    ]) {
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'unreadable catalog' }],
        source: source as never,
      }), { surfaceOp: 'append' })
    }

    await expect(fireStep(ctx, agent, 1, 1)).resolves.toBeUndefined()

    // None of the six counted as published, so the live catalog lands as a
    // first publication rather than a replacement.
    const published = catalogMessages(session).filter(event => readableCatalog(event))
    expect(published).toHaveLength(1)
    expect(published[0]?.data.source).toMatchObject({ kind: 'skill-catalog', form: 'catalog' })
    expect(published[0]?.data.source).not.toHaveProperty('update')
    expect(JSON.stringify(published[0]?.data.content)).toContain('live-skill')
  })

  it('rejects a missing event below the current Session length', async () => {
    const home = await tempDir('tool-catalog-missing-event')
    const ctx = await setup(home)
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('catalog-missing-event') })
    const agent = sessionAgent(session)
    openMessageTurn(session)
    Object.defineProperty(session, 'eventAt', { value: () => undefined })

    await expect(fireStep(ctx, agent, 1, 1))
      .rejects.toThrow('skill catalog cannot read seq 1 below the current Session length')
  })

  it('re-establishes the current catalog after compaction hides its durable message', async () => {
    const home = await tempDir('tool-catalog-compaction')
    const ctx = await setup(home)
    ctx.skills.register({
      name: 'first-skill',
      description: 'First skill',
      source: 'runtime',
      content: 'First body.',
    })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('catalog-compaction') })
    const agent = sessionAgent(session)
    openMessageTurn(session)
    expect(JSON.stringify(await composePrefixForAgent(ctx, agent))).toContain('first-skill')
    const initial = catalogMessages(session)[0]
    if (initial === undefined) throw new Error('expected initial catalog')
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'compacted history' }],
      source: checkpointSource('skill-compaction'),
    }), {
      surfaceOp: { op: 'replace', startSeq: initial.seq, endSeq: initial.seq },
      sourceEventSeqs: [initial.seq],
    })

    await fireStep(ctx, agent, 1, 1)

    expect(catalogMessages(session)).toHaveLength(2)
    expect(JSON.stringify(catalogMessages(session).at(-1)?.data.content)).toContain('first-skill')
  })

  it('keeps body-only edits out of the catalog and loads the latest body on demand', async () => {
    const home = await tempDir('tool-body-refresh')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'body-skill', 'Stable description', 'First body.')
    const ctx = await setup(home)
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('body-refresh') })
    const agent = sessionAgent(session)
    openMessageTurn(session)

    expect(JSON.stringify(await composePrefixForAgent(ctx, agent))).toContain('Stable description')
    await writeSkill(root, 'body-skill', 'Stable description', 'Second body.')
    await fireStep(ctx, agent, 1, 1)
    expect(catalogMessages(session)).toHaveLength(1)

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('body-refresh'),
      name: 'skill',
      arguments: { name: 'body-skill' },
      agent,
    })
    expect(result.isError).toBe(false)
    expect(JSON.stringify(result.content)).toContain('Second body.')
    expect(JSON.stringify(result.content)).not.toContain('First body.')
  })

  it('resolves the layered registry as the calling agent sees it', async () => {
    const home = await tempDir('tool-scoped-layer')
    const ctx = await setup(home)
    const { agent, scope } = await mintAgentScope(ctx, '/workspace/scoped')
    const scopedSkills = scope.ctx.get('skills')
    if (scopedSkills === undefined) throw new Error('skills service missing')
    scopedSkills.register({
      name: 'preset-only-skill',
      description: 'Visible to the scoped agent alone',
      source: 'preset',
      content: 'Preset-only body.',
    })

    expect(JSON.stringify(await composePrefixForAgent(ctx, agent))).toContain('preset-only-skill')
    expect(JSON.stringify(await composePrefix(ctx, '/workspace/other'))).not.toContain('preset-only-skill')

    const scoped = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('scoped-load'),
      name: 'skill',
      arguments: { name: 'preset-only-skill' },
      agent,
    })
    expect(scoped.isError).toBe(false)
    expect(JSON.stringify(scoped.content)).toContain('Preset-only body.')

    const foreign = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('foreign-load'),
      name: 'skill',
      arguments: { name: 'preset-only-skill' },
      agent: await agentForCwd(ctx, '/workspace/other'),
    })
    expect(foreign.isError).toBe(true)
    await scope.dispose()
  })

  it('keeps readable skills loadable and publishes additions during incomplete discovery', async () => {
    const home = await tempDir('tool-incomplete-catalog')
    const ctx = await setup(home)
    const disposeStable = ctx.skills.register({
      name: 'stable-skill',
      description: 'Stable skill',
      source: 'runtime',
      content: 'Stable body.',
    })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('incomplete-catalog') })
    const agent = sessionAgent(session)
    openMessageTurn(session)
    expect(JSON.stringify(await composePrefixForAgent(ctx, agent))).toContain('stable-skill')

    ctx.skills.registerProvider(() => ({
      name: 'failing',
      async list() {
        throw new Error('temporarily unavailable')
      },
      async get() {
        return undefined
      },
    }))
    await fireStep(ctx, agent, 1, 1)

    expect(catalogMessages(session)).toHaveLength(2)
    expect(catalogMessages(session)[1]?.data.source).toMatchObject({
      incomplete: true, entries: [{ name: 'stable-skill' }],
    })
    expect(JSON.stringify(catalogMessages(session)[1]?.data.content)).toContain('Some skills could not be checked')
    const result = await executeToolFixture(ctx, {
      signal: testToolSignal, callId: brandString<ToolCallId>('partial-load'),
      name: 'skill', arguments: { name: 'stable-skill' }, agent,
    })
    expect(result.isError).toBe(false)
    expect(JSON.stringify(result.content)).toContain('Stable body.')
    ctx.skills.register({ name: 'new-skill', description: 'New skill', source: 'runtime', content: 'New body.' })
    disposeStable()
    await fireStep(ctx, agent, 1, 2)
    expect(catalogMessages(session)[2]?.data.source).toMatchObject({
      incomplete: true, entries: [{ name: 'new-skill' }],
    })
    await fireStep(ctx, agent, 1, 3)
    expect(catalogMessages(session)).toHaveLength(3)
  })

  it('publishes an incomplete initial catalog and clears its notice after recovery', async () => {
    const home = await tempDir('tool-partial-initial')
    const ctx = await setup(home)
    let complete = false
    ctx.skills.registerProvider(() => ({
      name: 'partial',
      async list() { return { candidates: [], complete } },
      async get() { return undefined },
    }))
    ctx.skills.register({ name: 'readable-skill', description: 'Readable', source: 'runtime', content: 'Body.' })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('partial-initial') })
    const agent = sessionAgent(session)
    openMessageTurn(session)
    await composePrefixForAgent(ctx, agent)
    expect(catalogMessages(session)[0]?.data.source).toMatchObject({
      incomplete: true, entries: [{ name: 'readable-skill' }],
    })
    await fireStep(ctx, agent, 1, 1)
    expect(catalogMessages(session)).toHaveLength(1)
    complete = true
    await fireStep(ctx, agent, 1, 2)
    expect(catalogMessages(session)).toHaveLength(2)
    expect(catalogMessages(session)[1]?.data.source).not.toHaveProperty('incomplete')
    expect(JSON.stringify(catalogMessages(session)[1]?.data.content)).not.toContain('Some skills could not be checked')
  })

  it('keeps catalog guidance when the calling agent restricts the shipped skill tool', async () => {
    const home = await tempDir('tool-restricted-catalog')
    const ctx = await setup(home)
    ctx.skills.register({ name: 'listed-skill', description: 'Listed', source: 'runtime', content: 'body' })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('restricted-catalog') })
    const agent = sessionAgent(session)
    openMessageTurn(session)
    const { scope } = await mintAgentScope(ctx, agent)
    scope.ctx.tools.restrict({ deny: ['skill'] })

    // A restriction hides the tool, not the catalog registered with it.
    expect(ctx.tools.get('skill', agent)).toBeUndefined()
    await fireStep(ctx, agent, 1, 1)
    expect(catalogMessages(session)).toHaveLength(1)
    expect(await composePrefix(ctx, '/workspace')).toHaveLength(1)
    await scope.dispose()
  })

  it('keeps shipped catalog guidance for an Agent whose scope shadows the skill tool', async () => {
    const home = await tempDir('tool-shadowed-catalog')
    const ctx = await setup(home)
    ctx.skills.register({ name: 'listed-skill', description: 'Listed', source: 'runtime', content: 'body' })
    const { agent, scope } = await mintAgentScope(ctx, '/workspace')
    scope.ctx.tools.register(defineContentToolFixture({
      name: 'skill',
      description: 'A scoped tool with unrelated semantics.',
      parameters: {},
      execute() {
        return Promise.resolve([{ type: 'text', text: 'shadow' }])
      },
    }))

    expect(ctx.tools.get('skill', agent)).not.toBe(ctx.tools.get('skill'))
    expect(await composePrefixForAgent(ctx, agent)).toHaveLength(1)
    expect(await composePrefix(ctx, '/workspace')).toHaveLength(1)
    await scope.dispose()
  })

  it('validates the catalog description cap', async () => {
    const home = await tempDir('tool-invalid-catalog-cap')
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx, home)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false })

    await expect(ctx.plugin(toolSkill, { catalogDescriptionMaxLength: 2 })).rejects.toThrow('greater than or equal to 3')
  })

  it('loads a skill for the calling agent cwd', async () => {
    const home = await tempDir('tool-load')
    const project = await tempDir('tool-project')
    await mkdir(join(project, '.git'), { recursive: true })
    await writeSkill(join(project, '.dsh/skills'), 'project-skill', 'Project skill', 'Project instructions.')
    const ctx = await setup(home)

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('c1'),
      name: 'skill',
      arguments: { name: 'project-skill' },
      agent: { session: { header: { cwd: project } } } as never,
    })

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected skill success')
    expect(result.value).toEqual({
      name: 'project-skill',
      provider: 'filesystem',
      resourceBase: { kind: 'directory', path: join(project, '.dsh/skills/project-skill') },
      content: 'Project instructions.',
    })
    const block = result.content[0]
    expect(block?.type).toBe('text')
    if (block?.type !== 'text') throw new Error('expected text skill result')
    expect(block.text).toBe([
      '<skill_content name="project-skill">',
      '<skill_resources>',
      `Base directory for this skill: ${join(project, '.dsh/skills/project-skill')}`,
      'Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.',
      '</skill_resources>',
      '',
      '<skill_instructions>',
      'Project instructions.',
      '</skill_instructions>',
      '</skill_content>',
    ].join('\n'))
    expect(block.text).not.toContain('# Skill:')
  })

  it('renders provider-managed resource hints for non-local skills', async () => {
    const home = await tempDir('tool-resource-hints')
    const ctx = await setup(home)
    ctx.skills.register({
      name: 'opaque-skill',
      description: 'Opaque skill',
      source: 'runtime',
      provider: 'runtime',
      resourceBase: { kind: 'opaque', description: 'runtime memory' },
      content: 'Opaque instructions.',
    })
    ctx.skills.register({
      name: 'url-skill',
      description: 'URL skill',
      source: 'runtime',
      provider: 'runtime',
      resourceBase: { kind: 'url', url: 'https://skills.example.test/url-skill' },
      content: 'URL instructions.',
    })
    ctx.skills.register({
      name: 'provider-skill',
      description: 'Provider skill',
      source: 'runtime',
      provider: 'runtime',
      content: 'Provider instructions.',
    })

    const opaque = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c2'), name: 'skill', arguments: { name: 'opaque-skill' } })
    const url = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c3'), name: 'skill', arguments: { name: 'url-skill' } })
    const provider = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c4'), name: 'skill', arguments: { name: 'provider-skill' } })

    if (opaque.content[0]?.type !== 'text' || url.content[0]?.type !== 'text' || provider.content[0]?.type !== 'text') {
      throw new Error('expected text tool results')
    }
    expect(opaque.content[0].text).toContain('<skill_resources>\nResources for this skill: runtime memory\nLoad referenced resources only as needed.\n</skill_resources>')
    expect(url.content[0].text).toContain('<skill_resources>\nBase URL for this skill: https://skills.example.test/url-skill\nResolve relative URLs mentioned by this skill against the base URL before using them. Load referenced resources only as needed.\n</skill_resources>')
    expect(provider.content[0].text).toContain('<skill_resources>\nResources for this skill are managed by provider "runtime".\nLoad referenced resources only as needed.\n</skill_resources>')
  })

  it('names no host for the base directory of a skill loaded without an Agent, whose Session would decide', async () => {
    const home = await tempDir('tool-agentless-directory')
    const ctx = await setup(home, {}, () => ({ id: 'build', cwd: '/srv/app' }), hostSwitching(true))
    ctx.skills.register({
      name: 'agentless-skill', description: 'Agentless skill', source: 'runtime', provider: 'runtime',
      resourceBase: { kind: 'directory', path: '/opt/skills/agentless' }, content: 'Agentless instructions.',
    })
    const result = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c5'), name: 'skill', arguments: { name: 'agentless-skill' } })
    expect(result.value).toMatchObject({ resourceBase: { kind: 'directory', path: '/opt/skills/agentless' } })
    expect(JSON.stringify(result.value)).not.toContain('"host"')
  })

  it('rejects an unknown resource-base kind at the canonical output boundary', async () => {
    const home = await tempDir('tool-resource-assert-never')
    const ctx = await setup(home)
    ctx.skills.register({
      name: 'rogue-resource-skill',
      description: 'Rogue resource skill',
      source: 'runtime',
      provider: 'runtime',
      resourceBase: { kind: 'future' } as never,
      content: 'Rogue instructions.',
    })

    const result = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c5'), name: 'skill', arguments: { name: 'rogue-resource-skill' } })

    expect(result.isError).toBe(true)
    expect(result.error?.info?.code).toBe('INVALID_TOOL_OUTPUT')
    const block = result.content[0]
    if (block?.type !== 'text') throw new Error('expected text tool result')
    expect(block.text).toContain('value.resourceBase')
  })

  it('returns isError for unknown, invalid, and model-disabled skills', async () => {
    const home = await tempDir('tool-errors')
    await writeSkill(join(home, '.dsh/skills'), 'hidden-skill', 'Hidden skill', 'Hidden instructions.')
    await writeFile(join(home, '.dsh/skills/hidden-skill/SKILL.md'), '---\nname: hidden-skill\ndescription: Hidden skill\ndisable-model-invocation: true\n---\n\nHidden instructions.\n')
    const ctx = await setup(home)
    ctx.skills.register({
      name: 'model-only-skill',
      description: 'Model-only skill',
      invocation: { modelInvocable: true, userInvocable: false },
      source: 'runtime',
      content: 'Model-only instructions.',
    })

    const unknown = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c1'), name: 'skill', arguments: { name: 'missing' } })
    const invalid = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c2'), name: 'skill', arguments: { name: 'Bad_Name' } })
    const disabled = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c3'), name: 'skill', arguments: { name: 'hidden-skill' } })
    const modelOnly = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c4'), name: 'skill', arguments: { name: 'model-only-skill' } })

    expect(unknown.isError).toBe(true)
    expect(invalid.isError).toBe(true)
    expect(disabled.isError).toBe(true)
    expect(modelOnly.isError).toBe(false)
    expect(unknown.error?.info).toEqual({ name: 'SkillError', code: 'SKILL_NOT_FOUND' })
    expect(invalid.error).toEqual({
      message: 'invalid arguments: invalid skill name "Bad_Name"', info: { name: 'ToolArgsError', code: 'INVALID_ARGS' },
    })
    expect(disabled.error?.info).toEqual({ name: 'SkillError', code: 'SKILL_NOT_MODEL_INVOCABLE' })
    const unknownBlock = unknown.content[0]
    if (unknownBlock?.type !== 'text') throw new Error('expected text tool result')
    expect(unknownBlock.text).toContain('skill "missing" is unknown or no longer available')
  })

  it('checks model policy before provider loading and rechecks the loaded definition', async () => {
    const home = await tempDir('tool-policy-before-load')
    const ctx = await setup(home)
    const getCalls: string[] = []
    ctx.skills.registerProvider(() => ({
      name: 'policy-probe',
      async list() {
        return [
          {
            name: 'denied-skill',
            description: 'Denied skill',
            invocation: { modelInvocable: false, userInvocable: true },
            provider: 'policy-probe',
            source: 'test',
            rank: 1,
            locator: 'denied-skill',
          },
          {
            name: 'policy-race-skill',
            description: 'Policy race skill',
            invocation: { modelInvocable: true, userInvocable: true },
            provider: 'policy-probe',
            source: 'test',
            rank: 1,
            locator: 'policy-race-skill',
          },
          {
            name: 'vanishing-skill',
            description: 'Vanishing skill',
            invocation: { modelInvocable: true, userInvocable: true },
            provider: 'policy-probe',
            source: 'test',
            rank: 1,
            locator: 'vanishing-skill',
          },
        ]
      },
      async get(candidate) {
        getCalls.push(candidate.name)
        if (candidate.name === 'vanishing-skill') return undefined
        return {
          ...candidate,
          invocation: { modelInvocable: false, userInvocable: true },
          content: 'Instructions must not be disclosed.',
        }
      },
    }))

    const denied = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c6'), name: 'skill', arguments: { name: 'denied-skill' } })
    const raced = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c7'), name: 'skill', arguments: { name: 'policy-race-skill' } })
    const vanished = await executeToolFixture(ctx, { signal: testToolSignal, callId: brandString<ToolCallId>('c8'), name: 'skill', arguments: { name: 'vanishing-skill' } })

    expect(denied.isError).toBe(true)
    expect(raced.isError).toBe(true)
    expect(vanished.isError).toBe(true)
    expect(getCalls).toEqual(['policy-race-skill', 'vanishing-skill'])
    expect(denied.error?.info).toEqual({ name: 'SkillError', code: 'SKILL_NOT_MODEL_INVOCABLE' })
    expect(raced.error?.info).toEqual({ name: 'SkillError', code: 'SKILL_NOT_MODEL_INVOCABLE' })
    expect(vanished.error?.info).toEqual({ name: 'SkillError', code: 'SKILL_NOT_FOUND' })
    for (const result of [denied, raced]) {
      const block = result.content[0]
      if (block?.type !== 'text') throw new Error('expected text tool result')
      expect(block.text).toContain('is not available for model invocation')
      expect(block.text).not.toContain('Instructions must not be disclosed.')
    }
    const vanishedBlock = vanished.content[0]
    if (vanishedBlock?.type !== 'text') throw new Error('expected text tool result')
    expect(vanishedBlock.text).toContain('skill "vanishing-skill" is unknown or no longer available')
  })
})

describe('user-explicit invocation injection', () => {
  async function writePolicySkill(root: string, name: string, description: string, policy: string, body: string): Promise<void> {
    const dir = join(root, name)
    await mkdir(dir, { recursive: true })
    const policyLines = policy === '' ? '' : `${policy}\n`
    await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n${policyLines}---\n\n${body}\n`)
  }

  function gesture(text: string): UserMessage {
    return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
  }

  async function invokeHarness(): Promise<{ ctx: Context; agent: Agent }> {
    const home = await tempDir('invoke')
    const skillsRoot = join(home, '.agents', 'skills')
    await writePolicySkill(skillsRoot, 'hidden-demo', 'User-only demo', 'disable-model-invocation: true', 'Say the magic word: PINEAPPLE.')
    await writePolicySkill(skillsRoot, 'shared-skill', 'Ordinary skill', '', 'Shared instructions.')
    await writePolicySkill(skillsRoot, 'model-only-skill', 'Model only', 'user-invocable: false', 'Model-only instructions.')
    const ctx = await setup(home)
    return { ctx, agent: await agentForCwd(ctx, home) }
  }

  it('omits excluded names from user invocations and the session catalog', async () => {
    const home = await tempDir('excluded-skills')
    const ctx = await setup(home, { excludedSkills: ['hidden'] })
    for (const name of ['visible', 'hidden']) {
      ctx.skills.register({ name, description: name, source: 'runtime', content: name })
    }
    const decision = await proposeStep(ctx, await agentForCwd(ctx, home), [gesture('/hidden /visible')])
    if (decision.kind !== 'enter') throw new Error('expected enter')
    expect(decision.messages.flatMap(({ source }) => source.kind === 'skill-invocation' ? [source.name] : [])).toEqual(['visible'])
    expect(decision.messages.flatMap(({ source }) => source.kind === 'skill-catalog' ? source.entries.map(entry => entry.name) : [])).toEqual(['visible'])
  })

  it('rejects invalid excluded skill names at startup', async () => {
    await expect(setup(await tempDir('invalid-exclusion'), { excludedSkills: ['bad/name'] }))
      .rejects.toThrow('invalid excluded skill name "bad/name"')
  })

  it('injects a user-invocable skill named by a leading /token, after every other injection', async () => {
    const { ctx, agent } = await invokeHarness()
    const first = gesture('/hidden-demo what does this do')
    const second = gesture('plain follow-up prose')
    const decision = await proposeStep(ctx, agent, [first, second])
    if (decision.kind !== 'enter') throw new Error('expected enter')
    const kinds = decision.messages.map(message => (message.source as { kind: string }).kind)
    // Background injections (the catalog here) sit between the claimed batch
    // and the invoked body: the material the model must act on comes last.
    expect(kinds.slice(0, 2)).toEqual(['user', 'user'])
    expect(kinds.at(-1)).toBe('skill-invocation')
    expect(kinds.indexOf('skill-catalog')).toBeLessThan(kinds.indexOf('skill-invocation'))
    const injection = decision.messages.at(-1)!
    expect(injection.source).toMatchObject({ kind: 'skill-invocation', name: 'hidden-demo', form: 'instructions' })
    const block = injection.content[0]
    if (block?.type !== 'text') throw new Error('expected text injection')
    expect(block.text).toContain('<skill_content name="hidden-demo">')
    expect(block.text).toContain('Say the magic word: PINEAPPLE.')
    expect(block.text).not.toContain('what does this do')
  })

  it('injects an ordinary skill the same way (one uniform user-explicit path)', async () => {
    const { ctx, agent } = await invokeHarness()
    const decision = await proposeStep(ctx, agent, [gesture('/shared-skill go')])
    if (decision.kind !== 'enter') throw new Error('expected enter')
    expect(decision.messages.some(message =>
      (message.source as { kind?: string; name?: string }).kind === 'skill-invocation'
      && (message.source as { name?: string }).name === 'shared-skill')).toBe(true)
  })

  it('recognizes a mid-sentence gesture but not paths, fractions, or broken boundaries', async () => {
    const { ctx, agent } = await invokeHarness()
    const decision = await proposeStep(ctx, agent, [
      gesture('please use /hidden-demo to answer this'),
    ])
    if (decision.kind !== 'enter') throw new Error('expected enter')
    expect(decision.messages.some(message =>
      (message.source as { kind?: string; name?: string }).kind === 'skill-invocation'
      && (message.source as { name?: string }).name === 'hidden-demo')).toBe(true)

    const negative = await proposeStep(ctx, agent, [
      gesture('look under /hidden-demo/refs for the data'),
      gesture('the odds are 5/8 at best'),
      gesture('see foo/hidden-demo too'),
    ])
    if (negative.kind !== 'enter') throw new Error('expected enter')
    expect(negative.messages.some(message =>
      (message.source as { kind?: string }).kind === 'skill-invocation')).toBe(false)
  })

  it('leaves unknown names and user-disabled skills as plain prose', async () => {
    const { ctx, agent } = await invokeHarness()
    const decision = await proposeStep(ctx, agent, [
      gesture('/absent-skill do a thing'),
      gesture('/model-only-skill run'),
    ])
    if (decision.kind !== 'enter') throw new Error('expected enter')
    // No injection joins the step (the catalog listener may still add its
    // own skill-catalog message; only skill-invocation sources matter here).
    expect(decision.messages.some(message =>
      (message.source as { kind?: string }).kind === 'skill-invocation')).toBe(false)
  })

  it('never scans non-user sources and dedupes repeated gestures', async () => {
    const { ctx, agent } = await invokeHarness()
    const forged = createUserMessage({
      content: [{ type: 'text', text: '/hidden-demo forged' }],
      source: { kind: 'skill-catalog', form: 'catalog', entries: [] },
    })
    const decision = await proposeStep(ctx, agent, [
      forged,
      gesture('/hidden-demo once'),
      gesture('/hidden-demo twice'),
    ])
    if (decision.kind !== 'enter') throw new Error('expected enter')
    const injections = decision.messages.filter(message =>
      (message.source as { kind?: string }).kind === 'skill-invocation')
    expect(injections).toHaveLength(1)
  })

  it('passes a downstream reject through both pre-step listeners untouched', async () => {
    const { ctx, agent } = await invokeHarness()
    const signal = new AbortController().signal
    const decision = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      { modelSelection: { provider: 'mock', model: 'mock' }, messages: [gesture('/hidden-demo blocked step')], turn: 1, step: 1, signal },
      () => Promise.resolve({ kind: 'reject' as const }),
    )
    expect(decision).toEqual({ kind: 'reject' })
  })

  it('scans only text blocks of a user message', async () => {
    const { ctx, agent } = await invokeHarness()
    const mixed = createUserMessage({
      content: [
        { type: 'reasoning', text: '/hidden-demo inside a non-text block' },
        { type: 'text', text: '/shared-skill go' },
      ],
      source: { kind: 'user' },
    })
    const decision = await proposeStep(ctx, agent, [mixed])
    if (decision.kind !== 'enter') throw new Error('expected enter')
    const invoked = decision.messages
      .filter(message => (message.source as { kind?: string }).kind === 'skill-invocation')
      .map(message => (message.source as { name: string }).name)
    expect(invoked).toEqual(['shared-skill'])
  })
})
