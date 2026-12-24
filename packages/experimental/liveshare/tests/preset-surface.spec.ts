/**
 * The shipped Web preset surfaces against LiveShare's source confinement layer.
 *
 * standard, cordis, and PTC carry the default filesystem and web suites, while minimal turns read,
 * write, and edit off and keeps only read_image. Chat has no filesystem tools and exposes only its
 * web tools. PTC additionally selects a program-only tool root. A shared Session must still accept
 * viewer prompts in every composition, while the installed guard continues to decide which tool
 * names a viewer turn may execute.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { MemorySessionDataService, createUnpublishedSession, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { RUN_CODE_NAME } from '@deepseek-ai/dsh-tools'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import * as ToolFsSearch from '@deepseek-ai/dsh-tool-fs-search'
import * as ToolWeb from '@deepseek-ai/dsh-tool-web'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import { createSourceAccess } from '../src/host/source-access.ts'
import { executeOneTool } from './tool-call.ts'

type PresetName = 'standard' | 'minimal' | 'ptc' | 'chat' | 'cordis'
type Tier = 'view' | 'write'

const testToolSignal = new AbortController().signal
const resources: { ctx: Context; scopes: Scope[]; tree: string }[] = []
let callCount = 0

afterEach(async () => {
  for (const resource of resources.splice(0).reverse()) {
    for (const scope of resource.scopes.reverse()) await scope.dispose()
    await resource.ctx.fiber.dispose()
    rmSync(resource.tree, { recursive: true, force: true })
  }
})

/** A session-scoped Agent stand-in the real tool runtime can drive without an AgentLoop. */
async function standInAgent(ctx: Context, id: SessionId, cwd: string): Promise<Omit<Agent, 'ctx'>> {
  const agentSession = await createUnpublishedSession(ctx, {
    id, seed: [], header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd, isSeeded: false },
  })
  const unsupported = (): never => { throw new Error('this test Agent does not support Inbox mutations') }
  return {
    id,
    options: {},
    model: { current: () => undefined, select: () => {} },
    session: agentSession,
    inbox: {
      nextTurn: [], nextStep: [], clear: unsupported, append: unsupported,
      prepend: unsupported, replace: unsupported, remove: unsupported, splice: unsupported,
    },
    status: 'idle',
    send: () => {},
    followup: () => {},
    wake: () => {},
    steer: () => {},
    inject: () => {},
    cancel: () => {},
    whenIdle: () => Promise.resolve(),
    runMaintenance: task => task(new AbortController().signal),
  }
}

interface PresetFixture {
  readonly ctx: Context
  readonly agent: Agent
  readonly root: string
  readonly tree: string
  readonly shareId: string
  readonly access: ReturnType<typeof createSourceAccess>
  readonly shipped: {
    readonly read: unknown
    readonly readImage: unknown
    readonly write: unknown
    readonly edit: unknown
    readonly glob: unknown
    readonly webSearch: unknown
    readonly webFetch: unknown
  }
  readonly ptcRoot?: PtcToolRegistry
}

/** Mount each shipped preset's shared filesystem, search, and web tool subset in a preset ancestor scope. */
async function presetFixture(preset: PresetName, tier: Tier): Promise<PresetFixture> {
  const tree = mkdtempSync(join(tmpdir(), `liveshare-${preset}-`))
  const root = join(tree, 'workspace')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'inside.txt'), 'inside\n')
  writeFileSync(join(tree, 'outside.txt'), 'outside\n')
  const ctx = new Context()
  const scopes: Scope[] = []
  resources.push({ ctx, scopes, tree })
  provideWorkingDirectoryFixture(ctx, root)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  ctx.provide('subprocess', {} as never)
  // The Web composition mounts the attachment store, which makes tool-fs's read_image available.
  ctx.provide('attachments', {} as never)
  if (preset !== 'minimal') {
    ctx.provide('agents', { list: () => [], get: () => undefined } as never)
    ctx.provide('web', { searchReady: async () => true, fetchReady: async () => true } as never)
  }
  const sessionId = brandString<SessionId>('shared')
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write', workspaceRoot: root, sessionId }) } as never)
  if (preset !== 'ptc') await ctx.plugin(NativeToolRegistry)
  const presetKey = { id: `${preset}-preset` }
  let presetScope!: Scope
  await ctx.plugin(Object.assign(
    (inner: Context) => { presetScope = createScope(inner, presetKey) },
    { inject: ['tools', 'systemPrompt', 'fs', 'workingDirectory'] },
  ))
  scopes.push(presetScope)
  if (preset === 'minimal') {
    await presetScope.ctx.plugin(ToolFs, { read: false, readImage: true, write: false, edit: false })
  } else if (preset !== 'chat') {
    await presetScope.ctx.plugin(ToolFs)
    await presetScope.ctx.plugin(ToolFsSearch, { sampleOverCapGlobResults: false })
  }
  if (preset !== 'minimal') {
    await presetScope.ctx.plugin(ToolWeb, { fetch: true, searchTimeoutMs: 60000 })
  }
  if (preset !== 'chat') {
    // The shell presets compose tool-bash or its platform pair; the shared surface refuses it to viewer turns.
    presetScope.ctx.tools.register({
      name: 'bash', description: 'shell stand-in', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] },
      execute: async () => 'shell',
    } as never)
  }
  if (preset === 'cordis') {
    // Creation mode also exposes host-inspection tools; they are outside the shared surface.
    presetScope.ctx.tools.register({
      name: 'cordis_inspect', description: 'host tool stand-in', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] },
      execute: async () => 'host',
    } as never)
  }
  let ptcRoot: PtcToolRegistry | undefined
  if (preset === 'ptc') {
    ptcRoot = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME })
    presetScope.ctx.tools.setRoot(ptcRoot)
  }
  const key = await standInAgent(ctx, sessionId, root)
  let agentScope!: Scope
  await presetScope.ctx.plugin(Object.assign(
    (inner: Context) => { agentScope = createScope(inner, key, { parent: presetKey }) },
    { inject: ['tools', 'fs', 'systemPrompt'] },
  ))
  scopes.push(agentScope)
  const agent = Object.assign(key, { ctx: agentScope.ctx }) as Agent
  if (preset !== 'minimal') await agentEvents(ctx, agent).serial('agent/created', { source: 'startup' })
  const shipped = {
    read: ctx.tools.getRegistration('read', agent),
    readImage: ctx.tools.getRegistration('read_image', agent),
    write: ctx.tools.getRegistration('write', agent),
    edit: ctx.tools.getRegistration('edit', agent),
    glob: ctx.tools.getRegistration('glob', agent),
    webSearch: ctx.tools.getRegistration('web_search', agent),
    webFetch: ctx.tools.getRegistration('web_fetch', agent),
  }
  const shareId = 'share-1'
  const share = {
    shareId, sessionId, sessionIds: [sessionId], sessionTitle: 'shared', accessMode: 'open',
    relay: 'https://relay.example/liveshare', gatewayToken: 'token', allowedSubjectIds: [],
    createdAt: '2026-01-01T00:00:00Z', revision: 1, allowsFork: false, sessionMode: tier, online: true,
  }
  const access = createSourceAccess({
    ctx,
    ownerShares: new Map([[shareId, share]]),
    forks: { find: () => undefined, listForShare: () => [], enforcementInstalled: () => false, enforcedCeiling: () => undefined } as never,
    relay: { drivableModeOf: () => tier, refreshRelayAccess: async () => {} } as never,
    disposed: () => false,
    accessChanged: () => {},
    confinedExecution: () => true,
    turnIsViewerDriven: () => true,
  } as never)
  const outcome = await access.apply(share as never, sessionId, { context: agentScope.ctx, session: agent.session })
  expect(outcome.kind).toBe('installed')
  return { ctx, agent, root, tree, shareId, access, shipped, ...(ptcRoot === undefined ? {} : { ptcRoot }) }
}

function execution(agent: Agent, name: string, args: unknown = {}) {
  return { name, arguments: args, agent, token: Symbol(name) } as never
}

function denied(fixture: PresetFixture, name: string, args: unknown = {}) {
  return fixture.ctx.tools.checkGuards(execution(fixture.agent, name, args)) !== undefined
}

function call(fixture: PresetFixture, name: string, args: unknown) {
  callCount += 1
  return executeOneTool(fixture.ctx, {
    signal: testToolSignal,
    callId: brandString<ToolCallId>(`preset-${callCount}`),
    name, arguments: args, agent: fixture.agent,
  })
}

const resultText = (result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string =>
  result.content.filter(block => block.type === 'text').map(block => block.text).join('')

describe('shipped Web preset surfaces', () => {
  it.each(['standard', 'cordis'] as const)(
    '%s drives both tiers, confines reads and writes, and refuses unrelated tools',
    async (preset) => {
      const view = await presetFixture(preset, 'view')
      expect(view.access.confined(view.shareId, 'shared')).toBe(true)
      expect(view.shipped.read).toBeDefined()
      expect(view.shipped.glob).toBeDefined()
      expect(view.ctx.tools.getRegistration('read', view.agent)).not.toBe(view.shipped.read)
      expect(view.ctx.tools.getRegistration('glob', view.agent)).not.toBe(view.shipped.glob)
      expect(view.shipped.webSearch).toBeDefined()
      expect(view.ctx.tools.getRegistration('web_search', view.agent)).toBe(view.shipped.webSearch)
      expect(denied(view, 'web_search', { queries: ['x'] })).toBe(false)
      expect(denied(view, 'bash', { command: 'ls' })).toBe(true)
      expect(denied(view, 'write', { file_path: join(view.root, 'inside.txt'), content: 'view\n' })).toBe(true)
      if (preset === 'cordis') expect(denied(view, 'cordis_inspect')).toBe(true)
      const inside = await call(view, 'read', { file_path: join(view.root, 'inside.txt') })
      expect(inside.isError).toBe(false)
      expect(resultText(inside)).toContain('inside')
      const outside = await call(view, 'read', { file_path: join(view.tree, 'outside.txt') })
      expect(outside.isError).toBe(true)
      expect(resultText(outside)).toMatch(/not inside the workspace this session was granted/u)

      const write = await presetFixture(preset, 'write')
      expect(denied(write, 'write', { file_path: join(write.root, 'inside.txt'), content: 'view\n' })).toBe(false)
      const wrote = await call(write, 'write', { file_path: join(write.root, 'inside.txt'), content: 'view\n' })
      expect(wrote.isError).toBe(false)
      expect(readFileSync(join(write.root, 'inside.txt'), 'utf8')).toBe('view\n')
      expect(denied(write, 'bash', { command: 'ls' })).toBe(true)
    },
  )

  it('chat drives both tiers with only its web tools and no filesystem replacements', async () => {
    for (const tier of ['view', 'write'] as const) {
      const fixture = await presetFixture('chat', tier)
      expect(fixture.access.confinementRefusal(fixture.shareId, 'shared')).toBeUndefined()
      expect(fixture.access.confined(fixture.shareId, 'shared')).toBe(true)
      expect(fixture.shipped.read).toBeUndefined()
      expect(fixture.shipped.readImage).toBeUndefined()
      expect(fixture.shipped.webSearch).toBeDefined()
      expect(fixture.shipped.webFetch).toBeDefined()
      expect(fixture.ctx.tools.getRegistration('web_search', fixture.agent)).toBe(fixture.shipped.webSearch)
      expect(fixture.ctx.tools.getRegistration('web_fetch', fixture.agent)).toBe(fixture.shipped.webFetch)
      expect(denied(fixture, 'web_search', { queries: ['x'] })).toBe(false)
      expect(denied(fixture, 'web_fetch', { url: 'https://example.com' })).toBe(false)
      expect(denied(fixture, 'read')).toBe(true)
      expect(denied(fixture, 'write')).toBe(true)
      expect(denied(fixture, 'bash')).toBe(true)
    }
  })

  it('minimal has no read/write anchor, still drives both tiers, and refuses the missing names', async () => {
    for (const tier of ['view', 'write'] as const) {
      const fixture = await presetFixture('minimal', tier)
      expect(fixture.access.confinementRefusal(fixture.shareId, 'shared')).toBeUndefined()
      expect(fixture.access.confined(fixture.shareId, 'shared')).toBe(true)
      expect(fixture.shipped.read).toBeUndefined()
      expect(fixture.shipped.write).toBeUndefined()
      expect(fixture.shipped.edit).toBeUndefined()
      expect(fixture.shipped.readImage).toBeDefined()
      expect(fixture.shipped.webSearch).toBeUndefined()
      expect(fixture.ctx.tools.getRegistration('read_image', fixture.agent)).not.toBe(fixture.shipped.readImage)
      expect(fixture.ctx.tools.getRegistration('read', fixture.agent)).toBeUndefined()
      expect(denied(fixture, 'read_image', { file_path: join(fixture.root, 'inside.txt') })).toBe(false)
      for (const name of ['read', 'write', 'edit', 'bash']) expect(denied(fixture, name)).toBe(true)
    }
  })

  it('PTC drives both tiers from scope registrations while the root exposes only run_code', async () => {
    for (const tier of ['view', 'write'] as const) {
      const fixture = await presetFixture('ptc', tier)
      expect(fixture.shipped.read).toBeDefined()
      expect(fixture.shipped.write).toBeDefined()
      expect(fixture.ctx.tools.get('read', fixture.agent)).toBeUndefined()
      expect(fixture.ctx.tools.get('run_code', fixture.agent)).toBeDefined()
      expect(fixture.ctx.tools.getRegistration('read', fixture.agent)).not.toBe(fixture.shipped.read)
      expect(fixture.ptcRoot?.bindings(fixture.agent).find(definition => definition.name === 'read'))
        .not.toBe(fixture.shipped.read)
      expect(fixture.access.confinementRefusal(fixture.shareId, 'shared')).toBeUndefined()
      expect(fixture.access.confined(fixture.shareId, 'shared')).toBe(true)
      expect(denied(fixture, 'bash', { command: 'ls' })).toBe(true)
      expect(denied(fixture, 'write', { file_path: join(fixture.root, 'inside.txt'), content: 'view\n' })).toBe(tier === 'view')
      expect(denied(fixture, 'run_code', { code: 'return 1' })).toBe(false)
      expect(denied(fixture, 'read', { file_path: join(fixture.root, 'inside.txt') })).toBe(false)
    }
  })
})
