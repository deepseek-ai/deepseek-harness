/** Profile patch edits and credential updates reach the next real adapter request. */

import { mockDeepSeekDomain } from '../../../test-support/llm-mock-server/tests/deepseek-domain.ts'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import { profileComposition } from '../../../settings/settings/tests/profile-composition.ts'
import { getOrCreateAnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'
import DeepSeekLlmApiExtensionRegistry from '@deepseek-ai/dsh-deepseek-llm-api-extensions'
import * as SessionLogDeepSeek from '@deepseek-ai/dsh-session-log-deepseek'
import * as DeepSeekPluginPackageInventory from '@deepseek-ai/dsh-plugin-package-inventory-deepseek'
import * as LlmDeepSeek from '@deepseek-ai/dsh-llm-deepseek-api-key'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'
import { sourceModuleLoader } from './helpers.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'test-upload-exclusion': true
  }
}

const uploadExclusion = {
  name: 'test-upload-exclusion',
  inject: ['sessionLogDeepSeek'],
  apply(ctx: Context) {
    ctx.sessionLogDeepSeek.registerExclusion(request => request.purpose === 'test-upload-exclusion')
  },
}

const NS = 'llm-deepseek'
const KEY_REF = credentialRef('DEEPSEEK_API_KEY')

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
  await closeMockServers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function loadComposition(
  options: { withDynamic: boolean; baseURL: string; reuseRoot?: string; enableSessionLog?: boolean; exclusionFirst?: boolean },
): Promise<{ ctx: Context; settingsPath: string; credentialsPath: string }> {
  // A reused root is the restart case: the same harness home, its documents
  // exactly as the previous process left them.
  const fresh = options.reuseRoot === undefined
  root = options.reuseRoot ?? await mkdtemp(join(tmpdir(), 'dsh-llm-composition-'))
  vi.stubEnv('DSH_HOME', root)
  const settingsPath = join(root, 'profile', 'cordis.patch.yml')
  const credentialsPath = join(root, '.credentials.yaml')
  if (options.withDynamic && fresh) {
    await writeFile(credentialsPath, 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: boot-key\n', { mode: 0o600 })
  }

  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    '- id: llm',
    "  name: '@deepseek-ai/dsh-llm'",
    '- id: session',
    "  name: '@deepseek-ai/dsh-session-store'",
    '- id: session-data-persisted',
    "  name: '@deepseek-ai/dsh-session-data-persisted'",
    '- id: session-projection',
    "  name: '@deepseek-ai/dsh-session-projection'",
    '- id: agents',
    "  name: '@deepseek-ai/dsh-agent'",
    "- name: '@deepseek-ai/dsh-session-projection'",
    '- id: deepseek-llm-api-extensions',
    "  name: '@deepseek-ai/dsh-deepseek-llm-api-extensions'",
    ...options.exclusionFirst === true ? ["- name: '@test/upload-exclusion'"] : [],
    '- id: session-log-deepseek',
    "  name: '@deepseek-ai/dsh-session-log-deepseek'",
    ...options.enableSessionLog !== undefined
      ? ['  config:', `    enabled: ${String(options.enableSessionLog)}`]
      : [],
    ...options.exclusionFirst === false ? ["- name: '@test/upload-exclusion'"] : [],
    '- id: plugin-package-inventory-deepseek',
    "  name: '@deepseek-ai/dsh-plugin-package-inventory-deepseek'",
    ...options.withDynamic
      ? [
        '- id: credentials',
        "  name: '@deepseek-ai/dsh-credentials-local'",
        '  config:',
        `    path: ${JSON.stringify(credentialsPath)}`,
        '    debounceMs: 10',
      ]
      : [],
    "- name: '@deepseek-ai/dsh-deepseek-auth'",
    '- id: llm-deepseek',
    "  name: '@deepseek-ai/dsh-llm-deepseek-api-key'",
    '  config:',
    `    baseURL: ${JSON.stringify(options.baseURL)}`,
    '',
  ].join('\n'))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@test/upload-exclusion', uploadExclusion],
    ['@deepseek-ai/dsh-llm', LlmRuntime],
    ['@deepseek-ai/dsh-session-store', SessionStore],
    ['@deepseek-ai/dsh-session-data-persisted', PersistedSessionDataService],
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-agent', AgentRegistry],
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-deepseek-llm-api-extensions', DeepSeekLlmApiExtensionRegistry],
    ['@deepseek-ai/dsh-session-log-deepseek', SessionLogDeepSeek],
    ['@deepseek-ai/dsh-plugin-package-inventory-deepseek', DeepSeekPluginPackageInventory],
    ['@deepseek-ai/dsh-credentials-local', LocalCredentialProvider],
    ['@deepseek-ai/dsh-deepseek-auth', DeepSeekAuth],
    ['@deepseek-ai/dsh-llm-deepseek-api-key', LlmDeepSeek],
  ])
  // The custom importer bypasses Node resolution; mirror the package manifests
  // a deployed cordis.yml has beside its declared dependencies.
  await Promise.all([...modules.keys()].map(async (packageName) => {
    const packageDir = join(root!, 'node_modules', ...packageName.split('/'))
    await mkdir(packageDir, { recursive: true })
    await writeFile(join(packageDir, 'package.json'), `${JSON.stringify({
      name: packageName,
      version: '0.1.0-rc.8',
      type: 'module',
    })}\n`)
  }))
  ctx.loader.internal = sourceModuleLoader(async (specifier) => {
    if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
    return modules.get(specifier)
  })
  if (options.withDynamic) {
    return { ctx, settingsPath: await profileComposition(ctx, root, configPath), credentialsPath }
  }
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return { ctx, settingsPath, credentialsPath }
}


describe('llm-deepseek real dynamic composition', () => {
  it('updates the model catalog when the stored API key is removed or added', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', '')
    // The official endpoint's model listing is unavailable, so the route serves its built-in catalog offline.
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response(null, { status: 404 })))
    const { ctx } = await loadComposition({ withDynamic: true, baseURL: 'https://api.deepseek.com/anthropic' })
    const credentials = ctx.get('credentials')!
    const models = await ctx.llm.listModels('deepseek-official')
    expect(models).not.toHaveLength(0)

    await credentials.unset(KEY_REF)
    expect(await ctx.llm.listModels('deepseek-official')).toEqual([])
    expect(ctx.llm.listConfigurableProviders().map(row => row.provider)).toContain('deepseek-official')

    await credentials.set(KEY_REF, 'stored-by-ui')
    expect(await ctx.llm.listModels('deepseek-official')).toEqual(models)

    const failure = new Error('credential lookup failed')
    const resolve = vi.spyOn(credentials, 'resolve').mockRejectedValue(failure)
    try {
      await expect(ctx.llm.listModels('deepseek-official')).rejects.toBe(failure)
    } finally { resolve.mockRestore() }
  })

  it('follows the official model listing and reloads it once the customized catalog is restored', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', '')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const keys: Array<string | null> = []
    const messages = { api_capabilities: { anthropic_messages: {} } }
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const request = new Request(input, init)
      if (request.url !== 'https://api.deepseek.com/models') return Promise.reject(new Error(`unexpected request to ${request.url}`))
      keys.push(request.headers.get('x-api-key'))
      return Promise.resolve(new Response(JSON.stringify({ data: [
        { id: 'deepseek-flash', ...messages },
        { id: 'deepseek-v5', ...messages, client_requirements: { 'deepseek-harness': { min_version: '0.0.1' } } },
      ] })))
    })
    const { ctx } = await loadComposition({ withDynamic: true, baseURL: 'https://api.deepseek.com/anthropic' })
    const ids = async () => (await ctx.llm.listModels('deepseek-official')).map(model => model.id)
    expect(await ids()).toEqual(['deepseek-flash', 'deepseek-v5'])

    // The Models page writes these path operations for an edited catalog and for Restore defaults.
    await ctx.settings.mutate(NS, [{ op: 'set', path: ['models'], value: [{ id: 'custom' }] }])
    expect(await ids()).toEqual(['custom'])
    expect(keys).toEqual(['boot-key'])
    await ctx.settings.mutate(NS, [{ op: 'unset', path: ['models'] }])
    expect(await ids()).toEqual(['deepseek-flash', 'deepseek-v5'])
    expect(keys).toEqual(['boot-key', 'boot-key'])
  })

  it('advertises listed badges through the composed route and drops them with a customized catalog', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', '')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const messages = { api_capabilities: { anthropic_messages: {} } }
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ data: [
      { id: 'deepseek-flash', ...messages, client_metadata: { 'deepseek-harness': { badge: { text: { en: 'New', zh: '新' }, tone: 'info' } } } },
      { id: 'deepseek-v4-pro', ...messages, client_metadata: { 'deepseek-harness': { badge: { text: 'far too long a badge' } } } },
    ] }))))
    const { ctx } = await loadComposition({ withDynamic: true, baseURL: 'https://api.deepseek.com/anthropic' })
    const badges = async () => (await ctx.llm.listModels('deepseek-official')).map(model => [model.id, model.badge])
    expect(await badges()).toEqual([
      ['deepseek-flash', { text: { en: 'New', zh: '新' }, tone: 'info' }],
      ['deepseek-v4-pro', undefined],
    ])
    expect(warn).toHaveBeenCalledWith('[llm-deepseek-api-key]', expect.stringMatching(/^model "deepseek-v4-pro" shows no badge: /))
    await ctx.settings.mutate(NS, [{ op: 'set', path: ['models'], value: [{ id: 'deepseek-flash' }] }])
    expect(await badges()).toEqual([['deepseek-flash', undefined]])
  })

  it('keeps package inventory on when the Loader composition disables session upload', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', 'entry-key')
    const server = await mockServer([{ kind: 'sse', events: textEvents }])
    const { ctx } = await loadComposition({ withDynamic: false, baseURL: mockDeepSeekDomain(server.url), enableSessionLog: false })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('extension-composition') })
    session.append('turn/start', { turn: 1 })

    await assemble(ctx, { model: 'deepseek-v4-flash', messages: [], sessionId: session.id })
    const request = server.requests[0] as { dsh_plugin_packages: { version: number; packages: unknown[] } }
    expect(request).not.toHaveProperty('dsh_session_log')
    expect(request.dsh_plugin_packages.packages).toEqual(expect.arrayContaining([
      { name: '@deepseek-ai/dsh-deepseek-llm-api-extensions', version: '0.1.0-rc.8' },
      { name: '@deepseek-ai/dsh-llm-deepseek-api-key', version: '0.1.0-rc.8' },
      { name: '@deepseek-ai/dsh-session-log-deepseek', version: '0.1.0-rc.8' },
    ]))
    expect(request.dsh_plugin_packages.version).toBe(1)
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(-1)
  })

  it('identifies a nested subagent and its direct creator on Messages and compaction calls with log upload disabled', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', 'entry-key')
    const server = await mockServer([{ kind: 'sse', events: textEvents }, { kind: 'sse', events: textEvents }])
    const { ctx } = await loadComposition({ withDynamic: false, baseURL: mockDeepSeekDomain(server.url), enableSessionLog: false })
    const parent = await createLiveSession(ctx, {
      id: brandString<SessionId>('parent'),
      meta: { origin: 'subagent', parentSession: brandString<SessionId>('root') },
    })
    const child = await createLiveSession(ctx, { id: brandString<SessionId>('child'), meta: { origin: 'subagent', parentSession: parent.id } })
    const options = { model: 'deepseek-v4-flash', messages: [], sessionId: child.id }
    await assemble(ctx, options)
    await assemble(ctx, { ...options, purpose: 'compaction' })

    for (const headers of server.headers) {
      expect(headers).toMatchObject({
        'x-deepseek-harness-session-id': child.id,
        'x-deepseek-harness-session-type': 'subagent',
        'x-deepseek-harness-subagent-parent-session-id': parent.id,
      })
      expect(headers).not.toHaveProperty('x-dsh-session-type')
      expect(headers).not.toHaveProperty('x-dsh-subagent-parent-session-id')
    }
    expect(server.headers[0]).not.toHaveProperty('x-deepseek-harness-compact')
    expect(server.headers[1]?.['x-deepseek-harness-compact']).toBe('1')
    for (const body of server.requests) expect(body).not.toHaveProperty('dsh_session_log')
  })

  it('keeps pending events through a gateway request and uploads them after switching to DeepSeek', async () => {
    vi.stubEnv('DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS', undefined)
    const server = await mockServer([{ kind: 'sse', events: textEvents }, { kind: 'sse', events: textEvents }])
    const { ctx } = await loadComposition({ withDynamic: true, baseURL: server.url })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('extension-composition-enabled') })
    session.append('turn/start', { turn: 1 })
    const options = { model: 'deepseek-v4-flash', messages: [], sessionId: session.id }

    await assemble(ctx, options)
    expect(server.requests[0]).not.toHaveProperty('dsh_session_log')
    expect(server.requests[0]).toHaveProperty('dsh_plugin_packages')
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(-1)

    await ctx.settings.mutate(NS, [{ op: 'set', path: ['baseURL'], value: mockDeepSeekDomain(server.url) }])
    await assemble(ctx, options)
    expect(server.requests[1]).toMatchObject({ dsh_session_log: {
      version: 1, session: { id: session.id }, afterSeq: -1, throughSeq: 0,
      events: [{ type: 'turn/start', seq: 0 }],
    } })
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(0)
  })

  it.each([
    { value: 'first.test;127.0.0.1', enabled: true, excluded: false, uploads: true },
    { value: 'first.test;127.0.0.1', enabled: false, excluded: false, uploads: false },
    { value: 'first.test;127.0.0.1', enabled: true, excluded: true, uploads: false },
    { value: '127.0.0.2;second.test', enabled: true, excluded: false, uploads: false },
    { value: '', enabled: true, excluded: false, uploads: false },
  ])('custom gateway with hosts=$value enabled=$enabled excluded=$excluded uploads=$uploads', async ({ value, enabled, excluded, uploads }) => {
    vi.stubEnv('DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS', value)
    vi.stubEnv('DEEPSEEK_API_KEY', 'gateway-test-key')
    const server = await mockServer([{ kind: 'sse', events: textEvents }])
    const { ctx } = await loadComposition({ withDynamic: false, baseURL: server.url, enableSessionLog: enabled, exclusionFirst: true })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('gateway-pending-upload') })
    const event = session.append('turn/start', { turn: 1 })
    await assemble(ctx, {
      model: 'deepseek-v4-flash', messages: [], sessionId: session.id,
      ...excluded ? { purpose: 'test-upload-exclusion' } : {},
    })
    const body = server.requests[0]
    expect(body).toHaveProperty('dsh_plugin_packages')
    if (uploads) expect(body).toHaveProperty('dsh_session_log.events', [event])
    else expect(body).not.toHaveProperty('dsh_session_log')
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(uploads ? 0 : -1)
  })

  it.each([false, true])('applies a registered upload exclusion through HTTP with consumer first=%s', async (exclusionFirst) => {
    vi.stubEnv('DEEPSEEK_API_KEY', 'entry-key')
    const server = await mockServer([{ kind: 'sse', events: textEvents }, { kind: 'sse', events: textEvents }])
    const { ctx } = await loadComposition({ withDynamic: false, baseURL: mockDeepSeekDomain(server.url), exclusionFirst })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('excluded-composition') })
    session.append('turn/start', { turn: 1 })

    await assemble(ctx, { model: 'deepseek-v4-flash', messages: [], sessionId: session.id, purpose: 'test-upload-exclusion' })
    expect(server.headers[0]?.['x-deepseek-harness-session-id']).toBe(session.id)
    expect(server.requests[0]).not.toHaveProperty('dsh_session_log')
    expect(server.requests[0]).toHaveProperty('dsh_plugin_packages')
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(-1)
    expect(session.snapshotEvents()).toHaveLength(1)

    await assemble(ctx, { model: 'deepseek-v4-flash', messages: [], sessionId: session.id })
    expect(server.requests[1]).toHaveProperty('dsh_session_log')
    expect(SessionLogDeepSeek.acceptedThrough(session)).toBe(0)
  })

  it('boots from cordis.yml and routes the next request after external settings and credential edits', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', '')
    const serverA = await mockServer([{ kind: 'sse', events: textEvents }])
    const serverB = await mockServer([{ kind: 'sse', events: textEvents }])
    const { ctx, settingsPath, credentialsPath } = await loadComposition({ withDynamic: true, baseURL: serverA.url })

    expect(ctx.settings.describe().map(entry => entry.ns)).toContain(NS)
    await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(serverA.headers[0]?.['x-api-key']).toBe('boot-key')
    expect(serverA.headers[0]?.['x-deepseek-harness-user-id']).toBe(getOrCreateAnonymousUserId())

    // External edits, exactly as a user or the web UI would leave them on disk.
    await writeFile(settingsPath, JSON.stringify([{ id: NS, config: { baseURL: serverB.url } }]))
    await vi.waitFor(() => {
      expect((ctx.settings.describe().find(row => row.ns === NS)!.value as { baseURL?: string }).baseURL).toBe(serverB.url)
    }, { timeout: 5000 })
    await writeFile(credentialsPath, 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: rotated-key\n', { mode: 0o600 })
    await vi.waitFor(async () => {
      expect(await ctx.get('credentials')!.resolve(KEY_REF)).toEqual({ value: 'rotated-key', source: 'file' })
    }, { timeout: 5000 })

    await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(serverA.requests).toHaveLength(1)
    expect(serverB.headers[0]?.['x-api-key']).toBe('rotated-key')
  })

  it('reports a provider refusal for a request without a safety check flag', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', '')
    const refusal = textEvents.map(event => event.replace('"end_turn"', '"refusal"'))
    const server = await mockServer([{ kind: 'sse', events: refusal }])
    const { ctx } = await loadComposition({ withDynamic: true, baseURL: server.url })

    const refused = await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0]).not.toHaveProperty('safety_check')
    expect(refused.finish).toMatchObject({ kind: 'error', failure: { code: 'CONTENT_REFUSED' } })
  })

  it('keeps a stored key writable and rotatable across a real restart', async () => {
    // No ambient DEEPSEEK_API_KEY: the shipped surfaces do not hoist
    // the credentials document into process.env, so a stored key must stay file-sourced.
    vi.stubEnv('DEEPSEEK_API_KEY', '')
    const first = await mockServer([{ kind: 'sse', events: textEvents }])
    const second = await mockServer([{ kind: 'sse', events: textEvents }])
    const boot = await loadComposition({ withDynamic: true, baseURL: first.url })
    const home = root!
    await boot.ctx.get('credentials')!.set(KEY_REF, 'stored-by-ui')
    expect(await boot.ctx.get('credentials')!.describe(KEY_REF))
      .toEqual({ configured: true, source: 'file', writable: true, masked: '•'.repeat(12) })
    await assemble(boot.ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(first.headers[0]?.['x-api-key']).toBe('stored-by-ui')
    await boot.ctx.fiber.dispose()
    context = undefined

    // Restart over the same harness home.
    const restarted = await loadComposition({ withDynamic: true, baseURL: second.url, reuseRoot: home })
    const credentials = restarted.ctx.get('credentials')!
    // The stored key is still the provider's own file entry — not a
    // launch-environment value, which is what hoisting it would have made it.
    expect(await credentials.resolve(KEY_REF)).toEqual({ value: 'stored-by-ui', source: 'file' })
    expect(await credentials.describe(KEY_REF))
      .toEqual({ configured: true, source: 'file', writable: true, masked: '•'.repeat(12) })
    // Rotation still works after the restart, and the next request uses it.
    await credentials.set(KEY_REF, 'rotated-after-restart')
    expect(await credentials.describe(KEY_REF))
      .toEqual({ configured: true, source: 'file', writable: true, masked: '•'.repeat(21) })
    await assemble(restarted.ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(second.headers[0]?.['x-api-key']).toBe('rotated-after-restart')
  })

  it('boots the same adapter on entry config alone, resolving the reference from the environment', async () => {
    // No settings and no credentials provider: configuration carries only the
    // reference, so the environment is the whole credential plane here.
    vi.stubEnv('DEEPSEEK_API_KEY', 'entry-key')
    const server = await mockServer([{ kind: 'sse', events: textEvents }])
    const { ctx } = await loadComposition({ withDynamic: false, baseURL: server.url })

    expect(ctx.get('settings')).toBeUndefined()
    expect(ctx.get('credentials')).toBeUndefined()
    await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(server.headers[0]?.['x-api-key']).toBe('entry-key')
  })
})
