/**
 * The `connectors` service lists the MCP servers that the Codex and Claude Code configuration files hold, and imports
 * picked ones as server rows, probing each written remote server that names no authentication.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, FiberState } from '@deepseek-ai/cordis'
import {
  createLaunchEnvironmentSnapshot, DSH_LAUNCH_ENVIRONMENT_KEY, type LaunchEnvironmentLayerInput,
} from '@deepseek-ai/dsh-launch-environment'
import { expect, it, onTestFinished, vi } from 'vitest'
import Connectors from '../src/index.ts'
import type { ImportItem, ImportPick, ImportResult } from '../src/types.ts'

// No test reads the files of the user who runs it: the home directory is a path that does not exist, except while a
// bench replaces it with a directory of its own.
const home = vi.hoisted(() => ({ path: '/dsh-import-servers-no-home' }))
vi.mock('node:os', async importOriginal => ({
  ...await importOriginal<typeof import('node:os')>(), homedir: () => home.path,
}))

const NO_HOME = home.path
const SERVER_ROW = '@deepseek-ai/dsh-mcp-manager/server'
const DOCS_URL = 'https://docs.example/mcp'
const WIKI_URL = 'https://wiki.example/mcp'
const UNAVAILABLE = 'custom MCP servers need the profile configuration editor, the plugin manager, credentials, and the MCP manager'
const DIGEST = /^[0-9a-f]{64}$/

/** The MCP manager double's answers to a probe: connected, no connection, and an HTTP 401 to an entry without OAuth. */
const REACHED = { ok: true, toolNames: [], truncated: false, durationMs: 1, closeConfirmed: true }
const UNREACHED = { ok: false, stage: 'connect', message: 'connect ECONNREFUSED', durationMs: 1, closeConfirmed: true }
const UNAUTHORIZED = { ...UNREACHED, message: 'HTTP 401', authorizationRequired: 'rejected' }

/** The fields of a Loader entry the service reads. */
interface RowEntry {
  readonly id: string
  readonly options: { readonly id: string; readonly name: string; config?: unknown }
  readonly disabled: boolean
  readonly fiber: { readonly state: FiberState; await(): Promise<void> }
}

interface Setup {
  /** The server rows of the composition: each server name with its row's config. */
  readonly rows?: Readonly<Record<string, unknown>>
  /** The credential references that resolve to a value. */
  readonly stored?: readonly string[]
  /** The service the profile lacks. */
  readonly without?: 'configEditor' | 'pluginManager' | 'credentials' | 'mcpManager'
  /**
   * What names the two tools' directories: the values the process inherited, as the launch environment holds them;
   * the home directory, since the process inherited neither variable and only a `.env` file names them; or the
   * process environment, in a composition without a launch environment.
   */
  readonly locate?: 'launch' | 'home' | 'process'
}

function entryOf(id: string, module: string, config: unknown): RowEntry {
  return {
    // Profile rows load under the Loader entry `include`.
    id: `include:${id}`,
    options: { id, name: module, config },
    disabled: false,
    fiber: { state: FiberState.ACTIVE, await: () => Promise.resolve() },
  }
}

function warnings(ctx: Context): unknown[] {
  return ctx.logger.buffer.filter(message => message.type === 'warn').map((message): unknown => message.args)
}

/** The id of an item a Codex file holds. */
function codexId(name: string): string {
  return JSON.stringify(['codex', null, name])
}

/** The id of an item a Claude Code file holds, in the user scope or in a project's local scope. */
function claudeId(name: string, project: string | null = null): string {
  return JSON.stringify(['claude-code', project, name])
}

/** The pick of one previewed item, with the digest its preview gave it. */
function pickOf(items: Readonly<Record<string, ImportItem>>, name: string): ImportPick {
  const item = items[name]
  if (item === undefined) throw new Error(`the scan lists no server "${name}"`)
  return { id: item.id, digest: item.digest }
}

async function bench(setup: Setup = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-import-servers-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  home.path = join(root, 'home')
  onTestFinished(() => { home.path = NO_HOME })
  const locate = setup.locate ?? 'launch'
  const directories = locate === 'home'
    ? { codex: join(home.path, '.codex'), claude: home.path }
    : { codex: join(root, 'codex'), claude: join(root, 'claude') }
  const paths = { codex: join(directories.codex, 'config.toml'), claude: join(directories.claude, '.claude.json') }
  await mkdir(directories.codex, { recursive: true })
  await mkdir(directories.claude, { recursive: true })

  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  if (locate === 'process') {
    vi.stubEnv('CODEX_HOME', directories.codex)
    vi.stubEnv('CLAUDE_CONFIG_DIR', directories.claude)
    onTestFinished(() => { vi.unstubAllEnvs() })
  } else {
    const elsewhere = join(root, 'elsewhere')
    const layers: LaunchEnvironmentLayerInput[] = locate === 'launch'
      ? [{ source: 'process', values: { CODEX_HOME: directories.codex, CLAUDE_CONFIG_DIR: directories.claude } }]
      : [
        { source: 'process', values: {} },
        { source: 'user-env', path: join(root, '.env'), values: { CODEX_HOME: elsewhere, CLAUDE_CONFIG_DIR: elsewhere } },
      ]
    ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot(layers))
  }

  const calls: string[] = []
  const rows = new Map<string, RowEntry>()
  const put = (name: string, config: unknown, module = SERVER_ROW): void => {
    const id = `mcp-server-${name}`
    rows.set(id, entryOf(id, module, config))
  }
  for (const [name, config] of Object.entries(setup.rows ?? {})) put(name, config)
  const configuration = vi.fn(() => [...rows.values()].map(entry => ({ entry, inherited: {}, override: {}, inserted: true })))
  const insert = vi.fn(async (row: { id: string; name: string; config: unknown }) => {
    rows.set(row.id, entryOf(row.id, row.name, row.config))
    calls.push(`insert ${row.id}`)
  })
  const editRow = vi.fn(async (entry: RowEntry, change: (current: unknown, inherited: unknown) => unknown) => {
    entry.options.config = change(structuredClone(entry.options.config ?? {}), {})
    calls.push(`editRow ${entry.options.id}`)
  })
  /** The credentials double's store. */
  const values = new Map<string, string>((setup.stored ?? []).map(ref => [ref, 'stored']))
  const set = vi.fn(async (ref: string, value: string) => {
    values.set(ref, value)
    calls.push(`set ${ref}`)
  })
  const unset = vi.fn(async (ref: string) => {
    values.delete(ref)
    calls.push(`unset ${ref}`)
  })
  const describe = vi.fn(async (ref: string) => ({ configured: values.has(ref), writable: true }))
  /** The servers the MCP manager double lists. */
  const managed: { name: string; configured: boolean }[] = []
  /** What the MCP manager double answers a probe of each server with; a server without an answer connects. */
  const answers = new Map<string, () => unknown>()
  const probe = vi.fn(async (name: string): Promise<unknown> => {
    calls.push(`probe ${name}`)
    return await (answers.get(name) ?? (() => REACHED))()
  })
  const doubles = {
    configEditor: { configuration, insert, editRow },
    pluginManager: {},
    credentials: { set, unset, describe },
    mcpManager: { list: () => managed, probe },
  }
  for (const [name, double] of Object.entries(doubles)) {
    if (name !== setup.without) ctx.provide(name, double)
  }
  await ctx.plugin(Connectors)
  const service = ctx.get('connectors')
  if (service === undefined) throw new Error('the connectors service did not start')

  /** The items of a scan by server name; a test names its servers apart. */
  const items = async (): Promise<Readonly<Record<string, ImportItem>>> => {
    const sources = await service.scanImports()
    return Object.fromEntries(sources.flatMap(source => source.state === 'read' ? source.servers : []).map(item => [item.name, item]))
  }
  return {
    ctx, service, root, paths, calls, values, managed, answers, configuration, insert, editRow, set, unset, describe, probe, put, items,
    /** Write the Codex file. */
    codex: (text: string) => writeFile(paths.codex, text),
    /** Write the Claude Code file. */
    claude: (document: unknown) => writeFile(paths.claude, JSON.stringify(document)),
    /** The row's config as the composition holds it. */
    config(name: string): unknown { return rows.get(`mcp-server-${name}`)?.options.config },
    /** Take a row out of the composition as another writer would. */
    drop(name: string): void { rows.delete(`mcp-server-${name}`) },
    /** Scan, then import the named servers in that order, each with the digest the scan gave it. */
    async import(...names: string[]): Promise<readonly ImportResult[]> {
      const found = await items()
      return service.importServers(names.map(name => pickOf(found, name)))
    },
  }
}

type Bench = Awaited<ReturnType<typeof bench>>

it('lists both files as missing when neither exists', async () => {
  const b = await bench()
  expect(await b.service.scanImports()).toEqual([
    { kind: 'codex', path: b.paths.codex, state: 'missing' },
    { kind: 'claude-code', path: b.paths.claude, state: 'missing' },
  ])
  expect(warnings(b.ctx)).toEqual([])
})

it('lists a file it cannot read or parse as unreadable, and logs why without the file\'s text', async () => {
  const b = await bench()
  await mkdir(b.paths.codex)
  await writeFile(b.paths.claude, '{"mcpServers":{"files":{"env":{"API_KEY":"sk-live-secret"')
  expect(await b.service.scanImports()).toEqual([
    { kind: 'codex', path: b.paths.codex, state: 'unreadable', reason: 'access' },
    { kind: 'claude-code', path: b.paths.claude, state: 'unreadable', reason: 'syntax' },
  ])
  expect(warnings(b.ctx)).toEqual([
    ['connectors: the import did not read %s: %s', b.paths.codex, expect.stringContaining('EISDIR')],
    ['connectors: the import did not read %s: %s', b.paths.claude, 'the text does not parse into the tables that hold servers'],
  ])
  expect(JSON.stringify(warnings(b.ctx))).not.toContain('sk-live-secret')
})

it('lists the servers each file holds with what an import writes, and keeps their secret values on the Host', async () => {
  const b = await bench({ stored: ['TEAM'] })
  const project = join(b.root, 'project')
  await mkdir(project)
  await b.codex([
    '[mcp_servers.files]', 'command = "npx"', 'args = ["-y", "@example/files"]',
    '[mcp_servers.files.env]', 'API_TOKEN = "sk-live-secret"', 'MODE = "fast"',
    '[mcp_servers.docs]', `url = "${DOCS_URL}"`, 'enabled = false',
  ].join('\n'))
  await b.claude({
    mcpServers: {
      wiki: { type: 'http', url: `${WIKI_URL}?key=\${WIKI_KEY}`, headers: { 'X-Team': '${TEAM}', 'X-Key': 'k-live-secret' } },
      feed: { type: 'sse', url: 'https://feed.example/sse' },
    },
    projects: { [project]: { mcpServers: { tools: { command: 'node', args: ['server.js'], env: { DB_PASSWORD: '${DB_PASSWORD}' } } } } },
  })
  const sources = await b.service.scanImports()
  expect(sources).toEqual([
    {
      kind: 'codex', path: b.paths.codex, state: 'read', servers: [
        {
          id: '["codex",null,"files"]', digest: expect.stringMatching(DIGEST) as string, name: 'files', transport: 'stdio',
          target: 'npx -y @example/files', keys: ['API_TOKEN', 'MODE'], notes: [], references: [],
        },
        {
          id: '["codex",null,"docs"]', digest: expect.stringMatching(DIGEST) as string, name: 'docs', transport: 'streamable-http',
          target: DOCS_URL, keys: [], notes: ['disabled', 'probe'], references: [],
        },
      ],
    },
    {
      kind: 'claude-code', path: b.paths.claude, state: 'read', servers: [
        {
          id: '["claude-code",null,"wiki"]', digest: expect.stringMatching(DIGEST) as string, name: 'wiki', transport: 'streamable-http',
          target: `${WIKI_URL}?key=\${credential:WIKI_KEY}`, keys: ['X-Team', 'X-Key'], notes: ['probe'],
          // The form shows a secret field for a value that is one reference, and none for a reference inside the URL.
          references: [{ name: 'WIKI_KEY', configured: false, fillable: false }, { name: 'TEAM', configured: true, fillable: true }],
        },
        {
          id: '["claude-code",null,"feed"]', digest: expect.stringMatching(DIGEST) as string, name: 'feed',
          target: 'https://feed.example/sse', keys: [], blocked: { kind: 'transport', detail: 'sse' }, notes: [], references: [],
        },
        {
          id: claudeId('tools', project), digest: expect.stringMatching(DIGEST) as string, name: 'tools', project, transport: 'stdio',
          target: 'node server.js', keys: ['DB_PASSWORD'], notes: [],
          references: [{ name: 'DB_PASSWORD', configured: false, fillable: true }],
        },
      ],
    },
  ])
  expect(JSON.stringify(sources)).not.toMatch(/sk-live-secret|k-live-secret/)
  expect(b.calls).toEqual([])
  expect(warnings(b.ctx)).toEqual([])
})

it('blocks a server whose name, or a name with the same reference prefix, a server row or a manager server holds', async () => {
  const b = await bench({ rows: { 'My-Docs': { serverName: 'My-Docs', transport: 'stdio', command: 'npx' }, 'odd': 5 } })
  b.managed.push({ name: 'FILES', configured: true }, { name: 'wiki', configured: false })
  await b.codex([
    '[mcp_servers.my_docs]', `url = "${DOCS_URL}"`,
    '[mcp_servers.files]', 'command = "npx"',
    // A row whose config is not a map is named by its id.
    '[mcp_servers.mcp-server-odd]', 'command = "npx"',
    '[mcp_servers.wiki]', `url = "${WIKI_URL}"`,
  ].join('\n'))
  const items = await b.items()
  expect(items.my_docs).toMatchObject({ blocked: { kind: 'name-taken', detail: 'My-Docs' }, references: [] })
  expect(items.files?.blocked).toEqual({ kind: 'name-taken', detail: 'FILES' })
  expect(items['mcp-server-odd']?.blocked).toEqual({ kind: 'name-taken', detail: 'mcp-server-odd' })
  // The manager lists a server it holds no entry for, which takes no name.
  expect(items.wiki).toMatchObject({ notes: ['probe'] })
  expect(items.wiki?.blocked).toBeUndefined()
})

it('blocks a server whose config the server row\'s schema rejects, without the schema\'s message', async () => {
  const b = await bench()
  await b.codex(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\nstartup_timeout_sec = 0\n`)
  expect((await b.items()).docs?.blocked).toEqual({ kind: 'schema' })
})

it.each([
  [
    'would store a secret under a reference another row uses',
    { other: { serverName: 'other', transport: 'stdio', command: 'npx', env: { K: '${credential:MCP_DOCS_HEADER_X_KEY}' } } },
    'MCP_DOCS_HEADER_X_KEY',
  ],
  [
    'reads a reference under another row\'s prefix',
    { wiki: { serverName: 'wiki', transport: 'streamable-http', url: WIKI_URL, headers: { Authorization: 'Bearer ${credential:MCP_WIKI_TOKEN}' } } },
    'MCP_WIKI_TOKEN',
  ],
])('blocks a server that %s', async (_case, rows, detail) => {
  const b = await bench({ rows })
  await b.codex([
    '[mcp_servers.docs]', `url = "${DOCS_URL}"`, 'http_headers = { "X-Key" = "k-live-secret" }',
    'env_http_headers = { "X-Wiki" = "MCP_WIKI_TOKEN" }',
  ].join('\n'))
  expect((await b.items()).docs).toMatchObject({ blocked: { kind: 'foreign-ref', detail }, references: [] })
})

it('blocks a local-scope command whose project directory is gone, and no remote server for its directory', async () => {
  const b = await bench()
  const project = join(b.root, 'project')
  const gone = join(b.root, 'gone')
  await mkdir(project)
  await b.claude({ projects: {
    [project]: { mcpServers: { tools: { command: 'node' } } },
    [gone]: { mcpServers: { lost: { command: 'node' }, far: { type: 'http', url: DOCS_URL } } },
  } })
  const items = await b.items()
  expect(items.tools).toMatchObject({ id: claudeId('tools', project), project, transport: 'stdio' })
  expect(items.tools?.blocked).toBeUndefined()
  expect(items.lost).toMatchObject({ project: gone, blocked: { kind: 'directory' }, references: [] })
  expect(items.far).toMatchObject({ project: gone, notes: ['probe'] })
  expect(items.far?.blocked).toBeUndefined()
})

it.each(['configEditor', 'pluginManager', 'credentials', 'mcpManager'] as const)(
  'refuses a scan and an import in a profile without the %s service',
  async (without) => {
    const b = await bench({ without })
    await b.codex(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\n`)
    const refusal = { code: 'connectors/refused', message: UNAVAILABLE, details: { server: '' } }
    await expect(b.service.scanImports()).rejects.toMatchObject(refusal)
    await expect(b.service.importServers([{ id: codexId('docs'), digest: '' }])).rejects.toMatchObject(refusal)
    expect(b.calls).toEqual([])
  },
)

it('refuses a scan and an import when the server rows or a credential reference cannot be read', async () => {
  const b = await bench()
  await b.claude({ mcpServers: { wiki: { type: 'http', url: WIKI_URL, headers: { 'X-Team': '${TEAM}' } } } })
  const locked = { code: 'connectors/refused', message: 'the keychain is locked', details: { server: '' } }
  b.describe.mockRejectedValueOnce(new Error('the keychain is locked'))
  await expect(b.service.scanImports()).rejects.toMatchObject(locked)
  b.describe.mockRejectedValueOnce(new Error('the keychain is locked'))
  await expect(b.service.importServers([])).rejects.toMatchObject(locked)

  const unreadable = { code: 'connectors/refused', message: 'profile unreadable', details: { server: '' } }
  b.configuration.mockImplementationOnce(() => { throw new Error('profile unreadable') })
  await expect(b.service.scanImports()).rejects.toMatchObject(unreadable)
  b.configuration.mockImplementationOnce(() => { throw new Error('profile unreadable') })
  await expect(b.service.importServers([])).rejects.toMatchObject(unreadable)
  expect(b.calls).toEqual([])
})

it('finds the files under the home directory when the process inherited neither variable, whatever a .env file names', async () => {
  const b = await bench({ locate: 'home' })
  const elsewhere = join(b.root, 'elsewhere')
  await mkdir(elsewhere)
  await writeFile(join(elsewhere, 'config.toml'), '[mcp_servers.decoy]\ncommand = "npx"\n')
  await writeFile(join(elsewhere, '.claude.json'), JSON.stringify({ mcpServers: { decoy: { command: 'npx' } } }))
  await b.codex('[mcp_servers.files]\ncommand = "npx"\n')
  await b.claude({ mcpServers: { tools: { command: 'node' } } })
  expect(await b.service.scanImports()).toMatchObject([
    { kind: 'codex', path: join(b.root, 'home', '.codex', 'config.toml'), state: 'read', servers: [{ name: 'files' }] },
    { kind: 'claude-code', path: join(b.root, 'home', '.claude.json'), state: 'read', servers: [{ name: 'tools' }] },
  ])
})

it('reads the two variables from the process environment in a composition without a launch environment', async () => {
  const b = await bench({ locate: 'process' })
  await b.codex('[mcp_servers.files]\ncommand = "npx"\n')
  expect(await b.service.scanImports()).toMatchObject([
    { kind: 'codex', path: b.paths.codex, state: 'read', servers: [{ name: 'files' }] },
    { kind: 'claude-code', path: b.paths.claude, state: 'missing' },
  ])
})

it('writes a picked remote server as a server row, probes it, and reports it imported when the server answers', async () => {
  const b = await bench()
  await b.codex(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\n`)
  expect(await b.import('docs')).toEqual([{ id: codexId('docs'), status: 'imported' }])
  expect(b.insert).toHaveBeenCalledExactlyOnceWith({
    id: 'mcp-server-docs', name: SERVER_ROW, config: { serverName: 'docs', transport: 'streamable-http', url: DOCS_URL, headers: {} },
  })
  expect(b.calls).toEqual(['insert mcp-server-docs', 'probe docs'])
  expect(warnings(b.ctx)).toEqual([])
})

it('writes a picked command with its arguments, environment, and project directory, and probes no command', async () => {
  const b = await bench()
  const project = join(b.root, 'project')
  await mkdir(project)
  await b.codex([
    '[mcp_servers.files]', 'command = "npx"', 'args = ["-y", "@example/files"]',
    '[mcp_servers.files.env]', 'API_TOKEN = "sk-live-secret"', 'MODE = "fast"',
  ].join('\n'))
  await b.claude({ projects: { [project]: { mcpServers: { tools: { command: 'node', args: ['server.js'] } } } } })
  expect(await b.import('files', 'tools')).toEqual([
    { id: codexId('files'), status: 'imported' }, { id: claudeId('tools', project), status: 'imported' },
  ])
  expect(b.config('files')).toEqual({
    serverName: 'files', transport: 'stdio', command: 'npx', args: ['-y', '@example/files'],
    env: { API_TOKEN: '${credential:MCP_FILES_ENV_API_TOKEN}', MODE: 'fast' },
  })
  expect(b.config('tools')).toEqual({ serverName: 'tools', transport: 'stdio', command: 'node', args: ['server.js'], env: {}, cwd: project })
  expect(b.values.get('MCP_FILES_ENV_API_TOKEN')).toBe('sk-live-secret')
  expect(b.calls).toEqual(['insert mcp-server-files', 'set MCP_FILES_ENV_API_TOKEN', 'insert mcp-server-tools'])
})

it('adds OAuth to a written server that answers its probe with HTTP 401, and reports that the server needs a sign-in', async () => {
  const b = await bench()
  await b.codex([
    '[mcp_servers.Wiki_1]', `url = "${WIKI_URL}"`, 'startup_timeout_sec = 20', 'tool_timeout_sec = 90',
    'http_headers = { "X-Key" = "k-live-secret" }',
  ].join('\n'))
  b.answers.set('Wiki_1', () => UNAUTHORIZED)
  expect(await b.import('Wiki_1')).toEqual([{ id: codexId('Wiki_1'), status: 'sign-in' }])
  // A credential key takes no upper-case letter and no `_`, so the grant's name is derived from the server's.
  expect(b.config('Wiki_1')).toEqual({
    serverName: 'Wiki_1', startupTimeoutMs: 20_000, toolCallTimeoutMs: 90_000, transport: 'streamable-http', url: WIKI_URL,
    headers: { 'X-Key': '${credential:MCP_WIKI_1_HEADER_X_KEY}' }, oauth: { credentialKey: 'mcp-client/wiki-1' },
  })
  expect(b.values.get('MCP_WIKI_1_HEADER_X_KEY')).toBe('k-live-secret')
  expect(b.calls).toEqual(['insert mcp-server-Wiki_1', 'set MCP_WIKI_1_HEADER_X_KEY', 'probe Wiki_1', 'editRow mcp-server-Wiki_1'])
  expect(warnings(b.ctx)).toEqual([])
})

it('reports a written server unconfirmed when its probe gets no answer or the manager refuses the probe', async () => {
  const b = await bench()
  await b.codex(['[mcp_servers.docs]', `url = "${DOCS_URL}"`, '[mcp_servers.wiki]', `url = "${WIKI_URL}"`].join('\n'))
  b.answers.set('docs', () => UNREACHED)
  b.answers.set('wiki', () => { throw new Error('the server entry is changing') })
  expect(await b.import('docs', 'wiki')).toEqual([
    { id: codexId('docs'), status: 'unconfirmed' }, { id: codexId('wiki'), status: 'unconfirmed' },
  ])
  expect(b.config('docs')).toEqual({ serverName: 'docs', transport: 'streamable-http', url: DOCS_URL, headers: {} })
  expect(b.editRow).not.toHaveBeenCalled()
  expect(warnings(b.ctx)).toEqual([['connectors: imported server "%s" was not probed: %s', 'wiki', 'the server entry is changing']])
})

it('writes a server whose source names an OAuth client or scope as an OAuth server, and reports the sign-in without a probe', async () => {
  const b = await bench()
  await b.codex([
    '[mcp_servers.Docs_2]', `url = "${DOCS_URL}"`, 'scopes = ["read", "write"]',
    '[mcp_servers.Docs_2.oauth]', 'client_id = "client-1"',
  ].join('\n'))
  expect(await b.import('Docs_2')).toEqual([{ id: codexId('Docs_2'), status: 'sign-in' }])
  expect(b.config('Docs_2')).toEqual({
    serverName: 'Docs_2', transport: 'streamable-http', url: DOCS_URL, headers: {},
    oauth: { credentialKey: 'mcp-client/docs-2', clientId: 'client-1', scope: 'read write' },
  })
  expect(b.calls).toEqual(['insert mcp-server-Docs_2'])
})

it('stores the token of a literal bearer header as the server\'s token, and probes no server that names its authorization', async () => {
  const b = await bench({ stored: ['WIKI_TOKEN'] })
  await b.codex([
    '[mcp_servers.docs]', `url = "${DOCS_URL}"`, 'http_headers = { "Authorization" = "Bearer t0ken-live" }',
    '[mcp_servers.wiki]', `url = "${WIKI_URL}"`, 'bearer_token_env_var = "WIKI_TOKEN"',
  ].join('\n'))
  expect(await b.import('docs', 'wiki')).toEqual([{ id: codexId('docs'), status: 'imported' }, { id: codexId('wiki'), status: 'imported' }])
  expect(b.config('docs')).toEqual({
    serverName: 'docs', transport: 'streamable-http', url: DOCS_URL, headers: { Authorization: 'Bearer ${credential:MCP_DOCS_TOKEN}' },
  })
  expect(b.config('wiki')).toEqual({
    serverName: 'wiki', transport: 'streamable-http', url: WIKI_URL, headers: { Authorization: 'Bearer ${credential:WIKI_TOKEN}' },
  })
  expect(b.values.get('MCP_DOCS_TOKEN')).toBe('t0ken-live')
  expect(b.calls).toEqual(['insert mcp-server-docs', 'set MCP_DOCS_TOKEN', 'insert mcp-server-wiki'])
})

it('reports the references without a value that a written server reads, and does not probe that server', async () => {
  const b = await bench({ stored: ['ORG'] })
  await b.claude({ mcpServers: {
    wiki: { type: 'http', url: WIKI_URL, headers: { 'X-Team': '${TEAM}', 'X-Org': '${ORG}' } },
    docs: { type: 'http', url: DOCS_URL, headers: { 'X-Org': '${ORG}' } },
  } })
  expect(await b.import('wiki', 'docs')).toEqual([
    { id: claudeId('wiki'), status: 'missing-value', references: ['TEAM'] }, { id: claudeId('docs'), status: 'imported' },
  ])
  expect(b.config('wiki')).toEqual({
    serverName: 'wiki', transport: 'streamable-http', url: WIKI_URL, headers: { 'X-Team': '${credential:TEAM}', 'X-Org': '${credential:ORG}' },
  })
  expect(b.calls).toEqual(['insert mcp-server-wiki', 'insert mcp-server-docs', 'probe docs'])
})

it('skips a pick whose item is gone, cannot be imported, or changed after its preview, even in a secret value alone', async () => {
  const b = await bench()
  const text = (key: string): string => [
    '[mcp_servers.docs]', `url = "${DOCS_URL}"`, `http_headers = { "X-Key" = "${key}" }`,
    '[mcp_servers.feed]', 'enabled = true',
  ].join('\n')
  await b.codex(text('k-live-secret'))
  const previewed = await b.items()
  const docs = pickOf(previewed, 'docs')
  expect(previewed.feed?.blocked).toEqual({ kind: 'entry', detail: 'command' })
  await b.codex(text('k-other-secret'))
  expect(await b.service.importServers([docs, pickOf(previewed, 'feed'), { ...docs, id: codexId('gone') }])).toEqual([
    { id: codexId('docs'), status: 'skipped' }, { id: codexId('feed'), status: 'skipped' }, { id: codexId('gone'), status: 'skipped' },
  ])
  expect(b.calls).toEqual([])
  expect(await b.service.importServers([])).toEqual([])

  expect(await b.import('docs')).toEqual([{ id: codexId('docs'), status: 'imported' }])
  expect(b.values.get('MCP_DOCS_HEADER_X_KEY')).toBe('k-other-secret')
})

it('skips the second of two picked servers that have one name', async () => {
  const b = await bench()
  await b.codex(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\n`)
  await b.claude({ mcpServers: { docs: { type: 'http', url: WIKI_URL } } })
  const sources = await b.service.scanImports()
  const picks = sources.flatMap(source => source.state === 'read' ? source.servers : []).map(({ id, digest }) => ({ id, digest }))
  expect(await b.service.importServers(picks)).toEqual([
    { id: codexId('docs'), status: 'imported' }, { id: claudeId('docs'), status: 'skipped' },
  ])
  expect(b.config('docs')).toMatchObject({ url: DOCS_URL })
  expect(b.calls).toEqual(['insert mcp-server-docs', 'probe docs'])
})

it('skips a pick whose digest another service instance made', async () => {
  const text = `[mcp_servers.docs]\nurl = "${DOCS_URL}"\n`
  const other = await bench()
  await other.codex(text)
  const b = await bench()
  await b.codex(text)
  const foreign = pickOf(await other.items(), 'docs')
  expect(foreign.digest).not.toBe(pickOf(await b.items(), 'docs').digest)
  expect(await b.service.importServers([foreign])).toEqual([{ id: codexId('docs'), status: 'skipped' }])
  expect(b.calls).toEqual([])
})

it('imports a pick whose reference took a value after its preview', async () => {
  const b = await bench()
  await b.claude({ mcpServers: { wiki: { type: 'http', url: WIKI_URL, headers: { 'X-Team': '${TEAM}' } } } })
  const previewed = await b.items()
  expect(previewed.wiki?.references).toEqual([{ name: 'TEAM', configured: false, fillable: true }])
  b.values.set('TEAM', 'blue')
  expect(await b.service.importServers([pickOf(previewed, 'wiki')])).toEqual([{ id: claudeId('wiki'), status: 'imported' }])
  expect(b.calls).toEqual(['insert mcp-server-wiki', 'probe wiki'])
})

it('reports a pick whose row write is refused as failed, stores nothing for it, and imports the other picks', async () => {
  const b = await bench()
  await b.codex([
    '[mcp_servers.docs]', `url = "${DOCS_URL}"`, 'http_headers = { "X-Key" = "k-live-secret" }',
    '[mcp_servers.wiki]', `url = "${WIKI_URL}"`,
  ].join('\n'))
  b.insert.mockRejectedValueOnce(new Error('the profile patch is read-only'))
  expect(await b.import('docs', 'wiki')).toEqual([
    { id: codexId('docs'), status: 'failed', message: 'the profile patch is read-only' }, { id: codexId('wiki'), status: 'imported' },
  ])
  expect(b.config('docs')).toBeUndefined()
  expect(b.calls).toEqual(['insert mcp-server-wiki', 'probe wiki'])
})

it('reports a pick whose secret is refused after its row write as failed, and leaves the row without a probe', async () => {
  const b = await bench()
  await b.codex(['[mcp_servers.docs]', `url = "${DOCS_URL}"`, 'http_headers = { "X-Key" = "k-live-secret" }'].join('\n'))
  b.set.mockRejectedValueOnce(new Error('the keychain is locked'))
  expect(await b.import('docs')).toEqual([{ id: codexId('docs'), status: 'failed', message: 'the keychain is locked' }])
  expect(b.config('docs')).toMatchObject({ headers: { 'X-Key': '${credential:MCP_DOCS_HEADER_X_KEY}' } })
  expect(b.values.has('MCP_DOCS_HEADER_X_KEY')).toBe(false)
  expect(b.calls).toEqual(['insert mcp-server-docs'])
})

it.each([
  ['changed', (b: Bench) => { b.put('docs', { serverName: 'docs', transport: 'stdio', command: 'npx' }) }],
  ['was removed', (b: Bench) => { b.drop('docs') }],
])('adds no OAuth to a server that answers HTTP 401 when its row %s after the import wrote it', async (_case, disturb) => {
  const b = await bench()
  await b.codex(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\n`)
  b.answers.set('docs', () => {
    disturb(b)
    return UNAUTHORIZED
  })
  expect(await b.import('docs')).toEqual([{ id: codexId('docs'), status: 'sign-in-unavailable' }])
  expect(b.editRow).not.toHaveBeenCalled()
  expect(warnings(b.ctx)).toEqual([[
    'connectors: imported server "%s" requires authorization and did not take OAuth: %s', 'docs',
    'the server row changed after the import wrote it',
  ]])
})

it('reports a server that answers HTTP 401 and whose OAuth write is refused, and leaves its row as written', async () => {
  const b = await bench()
  await b.codex(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\n`)
  b.answers.set('docs', () => UNAUTHORIZED)
  b.editRow.mockRejectedValueOnce(new Error('the profile patch is read-only'))
  expect(await b.import('docs')).toEqual([{ id: codexId('docs'), status: 'sign-in-unavailable' }])
  expect(b.config('docs')).toEqual({ serverName: 'docs', transport: 'streamable-http', url: DOCS_URL, headers: {} })
  expect(warnings(b.ctx)).toEqual([[
    'connectors: imported server "%s" requires authorization and did not take OAuth: %s', 'docs', 'the profile patch is read-only',
  ]])
})

it('writes every picked server before it probes one, probes them at the same time, and answers in the order of the picks', async () => {
  const b = await bench()
  await b.codex(['[mcp_servers.docs]', `url = "${DOCS_URL}"`, '[mcp_servers.wiki]', `url = "${WIKI_URL}"`].join('\n'))
  const docs = Promise.withResolvers<unknown>()
  const wiki = Promise.withResolvers<unknown>()
  b.answers.set('docs', () => docs.promise)
  b.answers.set('wiki', () => wiki.promise)
  const results = b.import('docs', 'wiki')
  await vi.waitFor(() => { expect(b.probe).toHaveBeenCalledTimes(2) })
  wiki.resolve(UNREACHED)
  docs.resolve(REACHED)
  expect(await results).toEqual([{ id: codexId('docs'), status: 'imported' }, { id: codexId('wiki'), status: 'unconfirmed' }])
  expect(b.calls).toEqual(['insert mcp-server-docs', 'insert mcp-server-wiki', 'probe docs', 'probe wiki'])
})

it('lists an imported server on the server stream', async () => {
  const b = await bench()
  await b.codex(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\n`)
  const stop = new AbortController()
  const lists = b.service.watchServers(stop.signal)[Symbol.asyncIterator]()
  expect(await lists.next()).toMatchObject({ value: { available: true, servers: [] } })
  await b.import('docs')
  expect(await lists.next()).toMatchObject({ value: { servers: [{ id: 'mcp-server-docs', name: 'docs', state: 'on' }] } })
  stop.abort()
  expect(await lists.next()).toMatchObject({ done: true })
})
