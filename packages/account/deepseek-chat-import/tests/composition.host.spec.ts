/** The plugin row composes with real persistence and Workspace services through the Loader. */
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import * as AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ImageAttachmentRef, SaveImageAttachment } from '@deepseek-ai/dsh-attachment'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import * as SessionStore from '@deepseek-ai/dsh-session-store'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as SessionDataPersisted from '@deepseek-ai/dsh-session-data-persisted'
import * as SessionProjection from '@deepseek-ai/dsh-session-projection'
import * as SessionProjectionCache from '@deepseek-ai/dsh-session-projection-cache'
import * as SessionTitle from '@deepseek-ai/dsh-session-title'
import * as Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import * as Workspace from '@deepseek-ai/dsh-workspace'
import * as DeepseekChatImport from '../src/index.ts'
import { ACCOUNT_PATH, UPLOAD_PATH } from '../src/protocol.ts'
import { CLIENT, fileHost } from './helpers/account-source.ts'
import { finishedWire, harnessApi, unfinishedWire } from './helpers/harness-api.ts'
import type { BusinessApiAccount } from '../../deepseek-account/tests/business-api-stand-in.ts'
import type { ExportSessionFile } from '../src/format.ts'
import type { DeepseekChatImportLine } from '../src/types.ts'
import type { PeerId, Principal, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Test-only non-owner caller shared by the access specs. */
    'test-guest': { readonly kind: 'test-guest'; readonly guest: string }
  }
}

const BASE = Date.UTC(2026, 10, 11, 2, 0, 0)
const at = (ms: number): string => new Date(BASE + ms).toISOString()

let root: string | undefined
let context: Context | undefined
const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  while (closers.length > 0) await closers.pop()?.()
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

function chat(id: string, leafAt: number): ExportSessionFile {
  return {
    id, title: `title ${id}`, inserted_at: at(0),
    messages: [
      { id: 1, parent_id: null, role: 'USER', status: 'FINISHED', inserted_at: at(leafAt - 1), fragments: [{ type: 'REQUEST', content: `question ${id}` }] },
      { id: 2, parent_id: 1, role: 'ASSISTANT', status: 'FINISHED', inserted_at: at(leafAt), fragments: [{ type: 'RESPONSE', content: `answer ${id}` }] },
    ],
  }
}

/**
 * Boot the plugin rows through the Loader with stand-ins for the Connection route registry and the attachment store.
 * When `account` is given, the composition also has that stand-in as the DeepSeek account service.
 */
async function boot(
  saveImage: (input: SaveImageAttachment) => Promise<ImageAttachmentRef> = () => Promise.reject(new Error('unused')),
  account?: BusinessApiAccount,
  maxSessions = 1,
) {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-deepseek-import-loader-')))
  const workspacePath = join(root, 'project')
  const stagingDirectory = join(root, 'staging')
  await mkdir(workspacePath)
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@deepseek-ai/dsh-session-store'",
    "- name: '@deepseek-ai/dsh-session-persistence-jsonl'",
    '  config:',
    `    root: ${JSON.stringify(join(root, 'sessions'))}`,
    "- name: '@deepseek-ai/dsh-storage'",
    "- name: '@deepseek-ai/dsh-storage-json'",
    '  config:',
    `    root: ${JSON.stringify(join(root, 'storage'))}`,
    "- name: '@deepseek-ai/dsh-storage-domain'",
    '  config:',
    '    backend: json',
    "- name: '@deepseek-ai/dsh-workspace'",
    "- name: '@deepseek-ai/dsh-session-data-persisted'",
    "- name: '@deepseek-ai/dsh-agent'",
    "- name: '@deepseek-ai/dsh-session-projection'",
    "- name: '@deepseek-ai/dsh-session-title'",
    '  config:',
    '    fallbackMaxWords: 8',
    '    fallbackMaxBytes: 80',
    '    maxTitleBytes: 80',
    "- name: '@deepseek-ai/dsh-session-projection-cache'",
    '  config:',
    '    writeEveryEvents: 1',
    '    writeIntervalMs: 1000',
    "- name: '@deepseek-ai/dsh-typert-registry'",
    '- id: deepseek-chat-import',
    "  name: '@deepseek-ai/dsh-deepseek-chat-import'",
    '  config:',
    `    maxSessions: ${maxSessions}`,
    '    maxUploadBytes: 4096',
    `    stagingDirectory: ${JSON.stringify(stagingDirectory)}`,
    '    exportPollIntervalMs: 1',
    '    exportWaitTimeoutMs: 5000',
    '',
  ].join('\n'))

  context = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  const routes = new Map<string, ConnectionFetchRoute>()
  context.provide('connection', {
    fetch: {
      register: (route: ConnectionFetchRoute) => {
        routes.set(route.path, route)
        return () => { routes.delete(route.path); return Promise.resolve() }
      },
    },
  } as never)
  context.provide('attachments', { saveImage } as never)
  await context.use(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-session-store', SessionStore],
    ['@deepseek-ai/dsh-session-persistence-jsonl', JsonlPersistence],
    ['@deepseek-ai/dsh-storage', Storage],
    ['@deepseek-ai/dsh-storage-json', StorageJson],
    ['@deepseek-ai/dsh-storage-domain', StorageDomain],
    ['@deepseek-ai/dsh-workspace', Workspace],
    ['@deepseek-ai/dsh-session-data-persisted', SessionDataPersisted],
    ['@deepseek-ai/dsh-agent', AgentRegistry],
    ['@deepseek-ai/dsh-session-projection', SessionProjection],
    ['@deepseek-ai/dsh-session-title', SessionTitle],
    ['@deepseek-ai/dsh-session-projection-cache', SessionProjectionCache],
    ['@deepseek-ai/dsh-typert-registry', TypertRegistry],
    ['@deepseek-ai/dsh-deepseek-chat-import', DeepseekChatImport],
  ])
  context.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as never
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()

  const ctx = context
  if (account !== undefined) ctx.provide('deepseekAccount', account.service as never)
  ctx.agents.setFactory({
    async start(ownerCtx, request) {
      if (request.kind !== 'data') throw new Error('the import creates Agents from data only')
      const { data } = request
      const session = ctx.sessions.prepare(data, { mode: 'create' })
      // As the agent loop does: store the seed and markers before the Session enters the store.
      await data.flush()
      const leave = ctx.sessions.enter(session)
      ctx.sessions.announce(session)
      const agent = {} as Agent
      Object.assign(agent, { id: session.id, session, status: 'idle', ctx: ownerCtx })
      await registerTestAgent(ctx, agent)
      return { agent, dispose: async () => { leave(); await data.close() } }
    },
  })
  const workspace = await ctx.workspaceRegistry.create(workspacePath)
  const post = (body: Uint8Array, workspaceId: string = workspace.id): Promise<Response> => {
    const route = routes.get(UPLOAD_PATH)
    if (route === undefined) throw new Error('upload route is not registered')
    return route.fetch(new Request(`http://127.0.0.1${UPLOAD_PATH}?workspaceId=${workspaceId}`, {
      method: 'POST', body: new Uint8Array(body), headers: { 'content-type': 'application/octet-stream' },
    }))
  }
  const postAccount = (workspaceId: string = workspace.id): Promise<Response> => {
    const route = routes.get(ACCOUNT_PATH)
    if (route === undefined) throw new Error('account route is not registered')
    return route.fetch(new Request(`http://127.0.0.1${ACCOUNT_PATH}`, {
      method: 'POST', body: JSON.stringify({ workspaceId, client: CLIENT }), headers: { 'content-type': 'application/json' },
    }))
  }
  const importer = [...ctx.loader.entries()].find(entry => entry.options.id === 'deepseek-chat-import')
  return { ctx, routes, workspace, workspacePath, stagingDirectory, post, postAccount, importer }
}

const lines = async (response: Response): Promise<DeepseekChatImportLine[]> =>
  (await response.text()).split('\n').filter(line => line !== '').map(line => JSON.parse(line) as DeepseekChatImportLine)

it('imports an uploaded archive through the registered route into a chosen Workspace', async () => {
  const { ctx, routes, workspace, workspacePath, stagingDirectory, post, postAccount } = await boot()
  const signal = new AbortController().signal
  const as = (principal: Principal) => ctx.extend({
    invocation: {
      request: { namespace: 'deepseekChatImport', method: 'limits', args: {} },
      service: 'deepseekChatImport',
      peer: { id: 'import-peer' as PeerId, ctx, principal, interactions: 'answer', signal, dispose: async () => {} },
      signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    } satisfies RemoteInvocation,
  }).deepseekChatImport
  // This composition mounts no account service, so the account import is not offered.
  expect(ctx.get('deepseekChatImport')?.limits(signal)).toEqual({ maxUploadBytes: 4096, maxSessions: 1, account: false })
  expect(as({ kind: 'owner' }).limits(signal)).toEqual({ maxUploadBytes: 4096, maxSessions: 1, account: false })
  expect(() => as({ kind: 'test-guest', guest: 'viewer' }).limits(signal))
    .toThrow(expect.objectContaining({ code: 'deepseekChatImport/owner-only', message: 'only the owner may import DeepSeek chat exports' }))
  expect(routes.get(UPLOAD_PATH)).toMatchObject({ methods: ['POST'], requestBody: 'streaming' })
  expect(routes.get(ACCOUNT_PATH)).toMatchObject({ methods: ['POST'], requestBody: 'buffered' })
  expect(await lines(await postAccount())).toEqual([{
    type: 'outcome', outcome: { ok: false, error: { reason: 'signed-out', message: 'the DeepSeek account service is not mounted' } },
  }])

  // An unsupported image type exercises the Host log: it stays a placeholder.
  const pictured = chat('new', 2_000)
  pictured.messages[0]!.fragments.unshift({
    type: 'FILE',
    files: [{
      id: 'img', file_name: 'a.bmp', file_size: 1, token_usage: 1, inserted_at: at(0),
      export_path: 'chat_sessions/new_files/a.bmp', is_image: true, width: 1, height: 1,
    }],
  })
  const answer = await lines(await post(zipSync({
    'manifest.json': strToU8('{"export_format_version":3}'),
    'chat_session_index.json': strToU8(JSON.stringify([
      { id: 'new', title: 'title new', pinned: false, inserted_at: at(0), updated_at: at(2_000), message_count: 2 },
      { id: 'old', title: 'title old', pinned: false, inserted_at: at(0), updated_at: at(1_000), message_count: 2 },
    ])),
    'chat_sessions/old.json': strToU8(JSON.stringify(chat('old', 1_000))),
    'chat_sessions/new.json': strToU8(JSON.stringify(pictured)),
    'chat_sessions/broken.json': strToU8('{'),
  })))
  const last = answer.at(-1)
  if (last?.type !== 'outcome' || !last.outcome.ok) throw new Error(`unexpected answer ${JSON.stringify(answer)}`)
  expect(answer.slice(0, -1)).toEqual([{ type: 'progress', done: 0, total: 1 }, { type: 'progress', done: 1, total: 1 }])
  const result = last.outcome.value
  expect(result).toMatchObject({ workspaceId: workspace.id, workspacePath, conversationCount: 2, omittedByLimit: 1, skipped: [] })
  expect(result.sessionIds).toHaveLength(1)
  const sessionId = SessionId(result.sessionIds[0]!)
  // The upload was staged in the configured directory, which the import leaves empty.
  expect(await readdir(stagingDirectory)).toEqual([])

  const stored = await ctx.sessionPersistence.list()
  expect(stored.map(snapshot => [snapshot.header.id, snapshot.header.cwd, snapshot.header.createdAt]))
    .toEqual([[sessionId, workspacePath, BASE + 1_999]])
  // The Agent created on the imported data announced the Session, so the cache writes its rows and the cold list reads
  // the title. The cache starts that write without the import waiting for it, so the row is read once it has landed.
  expect(ctx.sessions.get(sessionId)).toBeUndefined()
  const header = stored[0]!.header
  await vi.waitFor(() => {
    expect(ctx.sessionProjectionCache.checkpointRowsForHeader(header)).toBeDefined()
    expect(ctx.sessionProjections.getProjectionsFromCache(header, ['title'])?.values).toEqual({ title: 'title new' })
  })
  const handle = await ctx.sessionPersistence.open(sessionId, 'read')
  try {
    const { events } = await handle.read()
    expect(events.map(event => event.type)).toEqual([
      'turn/start', 'step/start', 'system/message', 'user/message', 'assistant/message', 'step/end', 'turn/end', 'session/title', 'session/end-seed',
    ])
    expect(JSON.stringify(events)).toContain('answer new')
  } finally {
    await handle.close()
  }
  expect(ctx.workspaceRegistry.get(workspace.id)?.sessionIds).toEqual([sessionId])
  // A failure outside the archive and the conversations is logged and ends the answer without an outcome.
  const logged = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  const registry = ctx.workspaceRegistry
  const found = registry.get(workspace.id)
  const lookup = vi.spyOn(registry, 'get')
  lookup.mockImplementationOnce(() => found).mockImplementationOnce(() => { throw new Error('registry broken') })
  await expect((await post(zipSync({
    'manifest.json': strToU8('{"export_format_version":3}'),
    'chat_session_index.json': strToU8(JSON.stringify([
      { id: 'new', title: 'title new', pinned: false, inserted_at: at(0), updated_at: at(2_000), message_count: 2 },
    ])),
    'chat_sessions/new.json': strToU8(JSON.stringify(chat('new', 2_000))),
  }))).text()).rejects.toThrow('registry broken')
  expect(logged).toHaveBeenCalledWith('deepseek-chat-import: import failed', new Error('registry broken'))
  lookup.mockRestore()
  // An id the registry holds no Workspace for is answered before the archive is read.
  expect(await lines(await post(new Uint8Array(4097), 'unregistered')))
    .toEqual([{ type: 'outcome', outcome: { ok: false, error: { reason: 'workspace-not-found', message: 'workspace unregistered does not exist' } } }])
  expect(await lines(await post(new Uint8Array(4097))))
    .toEqual([{ type: 'outcome', outcome: { ok: false, error: { reason: 'too-large', message: 'the archive exceeds 4096 bytes' } } }])

  await context?.fiber.dispose()
  context = undefined
  expect(routes.size).toBe(0)
})

it('announces the first attached Session once per import and continues after an observer fails', async () => {
  const { ctx, workspace, post } = await boot(undefined, undefined, 2)
  const attached: number[] = []
  ctx.on('deepseek-chat-import/first-session', () => { throw new Error('observer failed') })
  ctx.on('deepseek-chat-import/first-session', () => { attached.push(workspace.sessionIds.length) })
  const metadata = {
    'manifest.json': strToU8('{"export_format_version":3}'),
    'chat_session_index.json': strToU8(JSON.stringify(['first', 'second'].map(id => ({
      id, title: `title ${id}`, pinned: false, inserted_at: at(0), updated_at: at(1_000), message_count: 2,
    })))),
  }
  expect((await lines(await post(zipSync(metadata)))).at(-1)).toMatchObject({
    type: 'outcome', outcome: { ok: true, value: { sessionIds: [] } },
  })
  expect(attached).toEqual([])

  const answer = await lines(await post(zipSync({
    ...metadata,
    'chat_sessions/first.json': strToU8(JSON.stringify(chat('first', 1_000))),
    'chat_sessions/second.json': strToU8(JSON.stringify(chat('second', 1_000))),
  })))
  expect(answer.at(-1)).toMatchObject({ type: 'outcome', outcome: { ok: true } })
  expect(workspace.sessionIds).toHaveLength(2)
  expect(attached).toEqual([1])
})

it('cancels a running import when the plugin unloads and finishes unloading only after it stops', async () => {
  const saving = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<ImageAttachmentRef>()
  const { ctx, routes, post, importer } = await boot(() => {
    saving.resolve(undefined)
    return release.promise
  })
  const conversation = chat('pictured', 1_000)
  conversation.messages[0]!.fragments.unshift({
    type: 'FILE',
    files: [{ id: 'img', file_name: 'a.png', file_size: 1, token_usage: 1, inserted_at: at(0), export_path: 'chat_sessions/pictured_files/a.png', is_image: true, width: 1, height: 1 }],
  })
  const response = await post(zipSync({
    'manifest.json': strToU8('{"export_format_version":3}'),
    'chat_session_index.json': strToU8(JSON.stringify([
      { id: 'pictured', title: 'pictured', pinned: false, inserted_at: at(0), updated_at: at(1_000), message_count: 2 },
    ])),
    'chat_sessions/pictured.json': strToU8(JSON.stringify(conversation)),
    'chat_sessions/pictured_files/a.png': new Uint8Array([1]),
  }))
  await saving.promise
  expect(await lines(await post(new Uint8Array(1))))
    .toEqual([{ type: 'outcome', outcome: { ok: false, error: { reason: 'busy', message: 'another import is running' } } }])
  let unloaded = false
  const disposing = importer!.fiber!.dispose().then(() => { unloaded = true })
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(unloaded).toBe(false)
  release.resolve({ attachmentId: AttachmentId(`sha256:${'a'.repeat(64)}`), mediaType: 'image/png', bytes: 1, width: 1, height: 1, name: 'a.png' })
  await disposing
  expect(await lines(response)).toEqual([{ type: 'progress', done: 0, total: 1 }])
  expect(routes.size).toBe(0)
  expect(await ctx.sessionPersistence.list()).toEqual([])
})

it('imports the export of the signed-in account through the registered account route', async () => {
  const archive = zipSync({
    'manifest.json': strToU8('{"export_format_version":3}'),
    'user.json': strToU8('{"email":"person@example.invalid"}'),
    'chat_session_index.json': strToU8(JSON.stringify([
      { id: 'new', title: 'title new', pinned: false, inserted_at: at(0), updated_at: at(2_000), message_count: 2 },
    ])),
    'chat_sessions/new.json': strToU8(JSON.stringify(chat('new', 2_000))),
  })
  const host = await fileHost((response) => { response.writeHead(200, { 'content-length': String(archive.byteLength) }).end(archive) })
  closers.push(host.close)
  const api = await harnessApi()
  closers.push(api.close)
  api.answers.export = { bizCode: 2 }
  api.answers.download = [{ bizData: unfinishedWire('PENDING') }, { bizData: finishedWire(host.url, 1_700_000_000) }]
  api.account.signIn()
  const { ctx, workspace, workspacePath, postAccount } = await boot(undefined, api.account)
  const firstSession = vi.fn()
  ctx.on('deepseek-chat-import/first-session', firstSession)
  expect(ctx.get('deepseekChatImport')?.limits(new AbortController().signal)).toEqual({ maxUploadBytes: 4096, maxSessions: 1, account: true })

  const answer = await lines(await postAccount())
  expect(firstSession).toHaveBeenCalledOnce()
  const last = answer.at(-1)
  if (last?.type !== 'outcome' || !last.outcome.ok) throw new Error(`unexpected answer ${JSON.stringify(answer)}`)
  expect(answer.slice(0, -1)).toEqual([
    { type: 'export', state: 'requesting' },
    { type: 'export', state: 'waiting' },
    { type: 'download', received: archive.byteLength, total: archive.byteLength },
    { type: 'progress', done: 0, total: 1 },
    { type: 'progress', done: 1, total: 1 },
  ])
  // The server refused a new export, so the outcome names when the downloaded one was written.
  expect(last.outcome.reusedExportAt).toBe(1_700_000_000_000)
  expect(last.outcome.value).toMatchObject({ workspaceId: workspace.id, workspacePath, conversationCount: 1, skipped: [] })
  const sessionId = SessionId(last.outcome.value.sessionIds[0]!)
  const handle = await ctx.sessionPersistence.open(sessionId, 'read')
  try {
    const stored = JSON.stringify((await handle.read()).events)
    expect(stored).toContain('answer new')
    // Account details in the export are not part of any Session.
    expect(stored).not.toContain('person@example.invalid')
  } finally {
    await handle.close()
  }
  expect(ctx.workspaceRegistry.get(workspace.id)?.sessionIds).toEqual([sessionId])
  // The sign-in went to the two export routes of the Harness API, each time with the requesting UI.
  expect(api.requests.map(request => [request.url, request.token, request.locale])).toEqual([
    ['/api/v0/chat_history/export', 'test-account-token', CLIENT.locale],
    ['/api/v0/chat_history/download', 'test-account-token', CLIENT.locale],
    ['/api/v0/chat_history/download', 'test-account-token', CLIENT.locale],
  ])
  expect(api.account.asked.map(asked => [asked.domain, asked.client.version])).toEqual([
    ['harness', '1.2.3'], ['harness', '1.2.3'], ['harness', '1.2.3'],
  ])
})
