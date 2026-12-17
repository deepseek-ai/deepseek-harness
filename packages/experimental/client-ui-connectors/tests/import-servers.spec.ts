/**
 * The `connectors` service lists the MCP servers that other tools' configuration files hold, and imports picked ones
 * as server rows that carry a name and a URL, or a name and a command.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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
  /** The service the profile lacks. */
  readonly without?: 'configEditor' | 'pluginManager' | 'credentials' | 'mcpManager'
  /**
   * What names the tools' directories: the values the process inherited, as the launch environment holds them; the
   * home directory, since the process inherited none of the variables and only a `.env` file names them; or the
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

/** The id of an item a Kimi Code, ZCode, or Antigravity file holds. */
function toolId(kind: 'kimi-code' | 'zcode' | 'antigravity', name: string): string {
  return JSON.stringify([kind, null, name])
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
  // ZCode and Antigravity have no variable for their directories: `HOME` names the home directory they lie under.
  const directories = locate === 'home'
    ? { codex: join(home.path, '.codex'), claude: home.path, kimi: join(home.path, '.kimi-code'), userHome: home.path }
    : { codex: join(root, 'codex'), claude: join(root, 'claude'), kimi: join(root, 'kimi'), userHome: join(root, 'zcode') }
  const paths = {
    codex: join(directories.codex, 'config.toml'), claude: join(directories.claude, '.claude.json'),
    kimi: join(directories.kimi, 'mcp.json'), zcode: join(directories.userHome, '.zcode', 'cli', 'config.json'),
    antigravity: join(directories.userHome, '.gemini', 'config', 'mcp_config.json'),
  }
  for (const path of Object.values(paths)) await mkdir(dirname(path), { recursive: true })
  const named = {
    CODEX_HOME: directories.codex, CLAUDE_CONFIG_DIR: directories.claude, KIMI_CODE_HOME: directories.kimi, HOME: directories.userHome,
  }

  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  if (locate === 'process') {
    onTestFinished(() => { vi.unstubAllEnvs() })
    for (const [name, value] of Object.entries(named)) vi.stubEnv(name, value)
  } else {
    const elsewhere = join(root, 'elsewhere')
    const layers: LaunchEnvironmentLayerInput[] = locate === 'launch'
      ? [{ source: 'process', values: named }]
      : [
        { source: 'process', values: {} },
        { source: 'user-env', path: join(root, '.env'), values: Object.fromEntries(Object.keys(named).map(name => [name, elsewhere])) },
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
  const set = vi.fn(async (ref: string) => { calls.push(`set ${ref}`) })
  const unset = vi.fn(async (ref: string) => { calls.push(`unset ${ref}`) })
  /** The servers the MCP manager double lists. */
  const managed: { name: string; configured: boolean }[] = []
  const doubles = {
    configEditor: { configuration, insert },
    pluginManager: {},
    credentials: { set, unset },
    mcpManager: { list: () => managed },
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
    ctx, service, root, paths, calls, managed, configuration, insert, items,
    /** Write the Codex file. */
    codex: (text: string) => writeFile(paths.codex, text),
    /** Write the Claude Code file. */
    claude: (document: unknown) => writeFile(paths.claude, JSON.stringify(document)),
    /** Write the Kimi Code file. */
    kimi: (document: unknown) => writeFile(paths.kimi, JSON.stringify(document)),
    /** Write the ZCode file. */
    zcode: (document: unknown) => writeFile(paths.zcode, JSON.stringify(document)),
    /** Write the Antigravity file. */
    antigravity: (document: unknown) => writeFile(paths.antigravity, JSON.stringify(document)),
    /** The row's config as the composition holds it. */
    config(name: string): unknown { return rows.get(`mcp-server-${name}`)?.options.config },
    /** Scan, then import the named servers in that order, each with the digest the scan gave it. */
    async import(...names: string[]): Promise<readonly ImportResult[]> {
      const found = await items()
      return service.importServers(names.map(name => pickOf(found, name)))
    },
  }
}

it('lists every file as missing when none exists', async () => {
  const b = await bench()
  expect(await b.service.scanImports()).toEqual([
    { kind: 'codex', path: b.paths.codex, state: 'missing' },
    { kind: 'claude-code', path: b.paths.claude, state: 'missing' },
    { kind: 'kimi-code', path: b.paths.kimi, state: 'missing' },
    { kind: 'zcode', path: b.paths.zcode, state: 'missing' },
    { kind: 'antigravity', path: b.paths.antigravity, state: 'missing' },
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
    { kind: 'kimi-code', path: b.paths.kimi, state: 'missing' },
    { kind: 'zcode', path: b.paths.zcode, state: 'missing' },
    { kind: 'antigravity', path: b.paths.antigravity, state: 'missing' },
  ])
  expect(warnings(b.ctx)).toEqual([
    ['connectors: the import did not read %s: %s', b.paths.codex, expect.stringContaining('EISDIR')],
    ['connectors: the import did not read %s: %s', b.paths.claude, 'the text does not parse into the tables that hold servers'],
  ])
  expect(JSON.stringify(warnings(b.ctx))).not.toContain('sk-live-secret')
})

it('lists the servers each file holds by name, with the command line of a local command, and keeps URLs on the Host', async () => {
  const b = await bench()
  const project = join(b.root, 'project')
  await mkdir(project)
  await b.codex([
    '[mcp_servers.files]', 'command = "npx"', 'args = ["-y", "@example/files"]',
    '[mcp_servers.files.env]', 'API_TOKEN = "sk-live-secret"',
    '[mcp_servers.docs]', `url = "${DOCS_URL}"`, 'enabled = false',
  ].join('\n'))
  await b.claude({
    mcpServers: {
      wiki: { type: 'http', url: `${WIKI_URL}?key=k-live-secret`, headers: { 'X-Key': 'h-live-secret' } },
      feed: { type: 'sse', url: 'https://feed.example/sse' },
    },
    projects: { [project]: { mcpServers: { tools: { command: 'node', args: ['server.js'] } } } },
  })
  await b.kimi({ mcpServers: {
    notes: { url: 'https://notes.example/mcp', headers: { Authorization: 'Bearer n-live-secret' }, enabled: false },
    box: { command: 'node', args: ['box.js'], environment_id: 'devbox' },
  } })
  await b.zcode({ mcp: { servers: {
    maps: { type: 'remote', url: 'https://maps.example/mcp?key=m-live-secret' },
    shell: { command: 'uvx', args: ['shell-mcp'], env: { TOKEN: 'z-live-secret' } },
  } } })
  await b.antigravity({ mcpServers: {
    search: { serverUrl: 'https://search.example/mcp', headers: { Authorization: 'Bearer a-live-secret' }, disabled: true },
    sheets: { command: 'uvx', args: ['sheets-mcp'], env: { TOKEN: 'g-live-secret' }, oauth: { clientSecret: 'o-live-secret' } },
    empty: {},
  } })
  const sources = await b.service.scanImports()
  expect(sources).toEqual([
    {
      kind: 'codex', path: b.paths.codex, state: 'read', servers: [
        {
          id: '["codex",null,"files"]', digest: expect.stringMatching(DIGEST) as string, name: 'files', command: 'npx -y @example/files',
          disabled: false,
        },
        { id: '["codex",null,"docs"]', digest: expect.stringMatching(DIGEST) as string, name: 'docs', disabled: true },
      ],
      held: 0,
    },
    {
      kind: 'claude-code', path: b.paths.claude, state: 'read', servers: [
        { id: '["claude-code",null,"wiki"]', digest: expect.stringMatching(DIGEST) as string, name: 'wiki', disabled: false },
        {
          id: '["claude-code",null,"feed"]', digest: expect.stringMatching(DIGEST) as string, name: 'feed', disabled: false,
          blocked: { kind: 'transport', detail: 'sse' },
        },
        {
          id: claudeId('tools', project), digest: expect.stringMatching(DIGEST) as string, name: 'tools', project, command: 'node server.js',
          disabled: false,
        },
      ],
      held: 0,
    },
    {
      kind: 'kimi-code', path: b.paths.kimi, state: 'read', servers: [
        { id: toolId('kimi-code', 'notes'), digest: expect.stringMatching(DIGEST) as string, name: 'notes', disabled: true },
        {
          id: toolId('kimi-code', 'box'), digest: expect.stringMatching(DIGEST) as string, name: 'box', disabled: false,
          blocked: { kind: 'environment', detail: 'devbox' },
        },
      ],
      held: 0,
    },
    {
      kind: 'zcode', path: b.paths.zcode, state: 'read', servers: [
        { id: toolId('zcode', 'maps'), digest: expect.stringMatching(DIGEST) as string, name: 'maps', disabled: false },
        {
          id: toolId('zcode', 'shell'), digest: expect.stringMatching(DIGEST) as string, name: 'shell', command: 'uvx shell-mcp',
          disabled: false,
        },
      ],
      held: 0,
    },
    {
      kind: 'antigravity', path: b.paths.antigravity, state: 'read', servers: [
        { id: toolId('antigravity', 'search'), digest: expect.stringMatching(DIGEST) as string, name: 'search', disabled: true },
        {
          id: toolId('antigravity', 'sheets'), digest: expect.stringMatching(DIGEST) as string, name: 'sheets', command: 'uvx sheets-mcp',
          disabled: false,
        },
        {
          id: toolId('antigravity', 'empty'), digest: expect.stringMatching(DIGEST) as string, name: 'empty', disabled: false,
          blocked: { kind: 'entry', detail: 'command' },
        },
      ],
      held: 0,
    },
  ])
  expect(JSON.stringify(sources)).not.toMatch(/live-secret|(wiki|docs|notes|maps|search)\.example/)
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
  expect(items.my_docs?.blocked).toEqual({ kind: 'name-taken', detail: 'My-Docs' })
  expect(items.files).toMatchObject({ blocked: { kind: 'name-taken', detail: 'FILES' } })
  // A server that cannot be imported names no command line.
  expect(items.files?.command).toBeUndefined()
  expect(items['mcp-server-odd']?.blocked).toEqual({ kind: 'name-taken', detail: 'mcp-server-odd' })
  // The manager lists a server it holds no entry for, which takes no name.
  expect(items.wiki?.blocked).toBeUndefined()
})

it('leaves out and counts the servers that rows of their names already hold, whatever else the rows carry', async () => {
  const b = await bench({ rows: {
    'docs': {
      serverName: 'docs', transport: 'streamable-http', url: DOCS_URL, toolCallTimeoutMs: 5000,
      headers: { Authorization: 'Bearer ${credential:MCP_DOCS_TOKEN}' },
    },
    // The name differs in case, and the row states neither arguments nor an environment.
    'Files': { serverName: 'Files', transport: 'stdio', command: 'npx' },
  } })
  await b.codex([
    '[mcp_servers.docs]', `url = "${DOCS_URL}"`,
    '[mcp_servers.files]', 'command = "npx"',
    '[mcp_servers.wiki]', `url = "${WIKI_URL}"`,
  ].join('\n'))
  await b.claude({ mcpServers: { docs: { type: 'http', url: DOCS_URL } } })
  expect(await b.service.scanImports()).toMatchObject([
    { kind: 'codex', state: 'read', servers: [{ name: 'wiki' }], held: 2 },
    { kind: 'claude-code', state: 'read', servers: [], held: 1 },
    { kind: 'kimi-code', state: 'missing' },
    { kind: 'zcode', state: 'missing' },
    { kind: 'antigravity', state: 'missing' },
  ])
  expect(b.calls).toEqual([])
})

it('blocks a server whose name a row holds with another URL, argument list, or working directory, or in a config the form cannot edit', async () => {
  const b = await bench({ rows: {
    docs: { serverName: 'docs', transport: 'streamable-http', url: WIKI_URL },
    files: { serverName: 'files', transport: 'stdio', command: 'npx', args: ['-y', '@example/other'] },
    tools: { serverName: 'tools', transport: 'stdio', command: 'node', cwd: '/srv/tools' },
    feed: { serverName: 'feed', transport: 'streamable-http', url: { __jsExpr: `'${DOCS_URL}'` } },
  } })
  await b.codex([
    '[mcp_servers.docs]', `url = "${DOCS_URL}"`,
    '[mcp_servers.files]', 'command = "npx"', 'args = ["-y", "@example/files"]',
    '[mcp_servers.tools]', 'command = "node"',
    '[mcp_servers.feed]', `url = "${DOCS_URL}"`,
  ].join('\n'))
  expect(await b.service.scanImports()).toMatchObject([
    {
      kind: 'codex', state: 'read', held: 0,
      servers: ['docs', 'files', 'tools', 'feed'].map(name => ({ name, blocked: { kind: 'name-taken', detail: name } })),
    },
    { kind: 'claude-code', state: 'missing' },
    { kind: 'kimi-code', state: 'missing' },
    { kind: 'zcode', state: 'missing' },
    { kind: 'antigravity', state: 'missing' },
  ])
})

it('lists no server of an import again, and skips a pick whose server an import wrote after its preview', async () => {
  const b = await bench()
  const project = join(b.root, 'project')
  await mkdir(project)
  await b.codex(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\n`)
  await b.claude({ projects: { [project]: { mcpServers: { tools: { command: 'node', args: ['server.js'] } } } } })
  const previewed = await b.items()
  expect(await b.import('docs', 'tools')).toEqual([
    { id: codexId('docs'), status: 'imported' }, { id: claudeId('tools', project), status: 'imported' },
  ])
  expect(await b.service.scanImports()).toEqual([
    { kind: 'codex', path: b.paths.codex, state: 'read', servers: [], held: 1 },
    { kind: 'claude-code', path: b.paths.claude, state: 'read', servers: [], held: 1 },
    { kind: 'kimi-code', path: b.paths.kimi, state: 'missing' },
    { kind: 'zcode', path: b.paths.zcode, state: 'missing' },
    { kind: 'antigravity', path: b.paths.antigravity, state: 'missing' },
  ])
  expect(await b.service.importServers([pickOf(previewed, 'docs')])).toEqual([{ id: codexId('docs'), status: 'skipped' }])
  expect(b.calls).toEqual(['insert mcp-server-docs', 'insert mcp-server-tools'])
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
  expect(items.tools).toMatchObject({ id: claudeId('tools', project), project, command: 'node' })
  expect(items.tools?.blocked).toBeUndefined()
  expect(items.lost).toMatchObject({ project: gone, blocked: { kind: 'directory' } })
  expect(items.far).toMatchObject({ project: gone })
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

it('refuses a scan and an import when the server rows cannot be read', async () => {
  const b = await bench()
  const unreadable = { code: 'connectors/refused', message: 'profile unreadable', details: { server: '' } }
  b.configuration.mockImplementationOnce(() => { throw new Error('profile unreadable') })
  await expect(b.service.scanImports()).rejects.toMatchObject(unreadable)
  b.configuration.mockImplementationOnce(() => { throw new Error('profile unreadable') })
  await expect(b.service.importServers([])).rejects.toMatchObject(unreadable)
  expect(b.calls).toEqual([])
})

it('finds the files under the home directory when the process inherited none of the variables, whatever a .env file names', async () => {
  const b = await bench({ locate: 'home' })
  const elsewhere = join(b.root, 'elsewhere')
  const decoy = JSON.stringify({ mcpServers: { decoy: { command: 'npx' } }, mcp: { servers: { decoy: { command: 'npx' } } } })
  const nested = [join('.zcode', 'cli', 'config.json'), join('.gemini', 'config', 'mcp_config.json')]
  for (const file of nested) await mkdir(dirname(join(elsewhere, file)), { recursive: true })
  await writeFile(join(elsewhere, 'config.toml'), '[mcp_servers.decoy]\ncommand = "npx"\n')
  for (const file of ['.claude.json', 'mcp.json', ...nested]) await writeFile(join(elsewhere, file), decoy)
  await b.codex('[mcp_servers.files]\ncommand = "npx"\n')
  await b.claude({ mcpServers: { tools: { command: 'node' } } })
  await b.kimi({ mcpServers: { notes: { command: 'node' } } })
  await b.zcode({ mcp: { servers: { maps: { command: 'node' } } } })
  await b.antigravity({ mcpServers: { search: { command: 'node' } } })
  expect(await b.service.scanImports()).toMatchObject([
    { kind: 'codex', path: join(b.root, 'home', '.codex', 'config.toml'), state: 'read', servers: [{ name: 'files' }] },
    { kind: 'claude-code', path: join(b.root, 'home', '.claude.json'), state: 'read', servers: [{ name: 'tools' }] },
    { kind: 'kimi-code', path: join(b.root, 'home', '.kimi-code', 'mcp.json'), state: 'read', servers: [{ name: 'notes' }] },
    { kind: 'zcode', path: join(b.root, 'home', '.zcode', 'cli', 'config.json'), state: 'read', servers: [{ name: 'maps' }] },
    {
      kind: 'antigravity', path: join(b.root, 'home', '.gemini', 'config', 'mcp_config.json'), state: 'read', servers: [{ name: 'search' }],
    },
  ])
})

it('reads the variables from the process environment in a composition without a launch environment', async () => {
  const b = await bench({ locate: 'process' })
  await b.codex('[mcp_servers.files]\ncommand = "npx"\n')
  await b.zcode({ mcp: { servers: { maps: { command: 'node' } } } })
  await b.antigravity({ mcpServers: { search: { command: 'node' } } })
  expect(await b.service.scanImports()).toMatchObject([
    { kind: 'codex', path: b.paths.codex, state: 'read', servers: [{ name: 'files' }] },
    { kind: 'claude-code', path: b.paths.claude, state: 'missing' },
    { kind: 'kimi-code', path: b.paths.kimi, state: 'missing' },
    { kind: 'zcode', path: b.paths.zcode, state: 'read', servers: [{ name: 'maps' }] },
    { kind: 'antigravity', path: b.paths.antigravity, state: 'read', servers: [{ name: 'search' }] },
  ])
})

it('writes a picked remote server as a server row with its URL, and without its headers, token, or OAuth settings', async () => {
  const b = await bench()
  await b.codex([
    '[mcp_servers.docs]', `url = "${DOCS_URL}"`, 'bearer_token_env_var = "DOCS_TOKEN"', 'http_headers = { "X-Key" = "k-live-secret" }',
    'startup_timeout_sec = 20', 'scopes = ["read"]',
    '[mcp_servers.docs.oauth]', 'client_id = "client-1"',
  ].join('\n'))
  expect(await b.import('docs')).toEqual([{ id: codexId('docs'), status: 'imported' }])
  expect(b.insert).toHaveBeenCalledExactlyOnceWith({
    id: 'mcp-server-docs', name: SERVER_ROW, config: { serverName: 'docs', transport: 'streamable-http', url: DOCS_URL, headers: {} },
  })
  // No secret is stored, and no server is contacted.
  expect(b.calls).toEqual(['insert mcp-server-docs'])
  expect(warnings(b.ctx)).toEqual([])
})

it('writes a picked command with its arguments and project directory, and without its environment', async () => {
  const b = await bench()
  const project = join(b.root, 'project')
  await mkdir(project)
  await b.codex([
    '[mcp_servers.files]', 'command = "npx"', 'args = ["-y", "@example/files"]',
    '[mcp_servers.files.env]', 'API_TOKEN = "sk-live-secret"', 'MODE = "fast"',
  ].join('\n'))
  await b.claude({ projects: { [project]: { mcpServers: { tools: { command: 'node', args: ['server.js'], env: { MODE: 'fast' } } } } } })
  expect(await b.import('files', 'tools')).toEqual([
    { id: codexId('files'), status: 'imported' }, { id: claudeId('tools', project), status: 'imported' },
  ])
  expect(b.config('files')).toEqual({ serverName: 'files', transport: 'stdio', command: 'npx', args: ['-y', '@example/files'], env: {} })
  expect(b.config('tools')).toEqual({ serverName: 'tools', transport: 'stdio', command: 'node', args: ['server.js'], env: {}, cwd: project })
  expect(b.calls).toEqual(['insert mcp-server-files', 'insert mcp-server-tools'])
})

it('writes a picked Kimi Code command and a picked ZCode remote server as the rows of any other tool\'s servers', async () => {
  const b = await bench()
  await b.kimi({ mcpServers: { notes: { command: 'node', args: ['notes.js'], cwd: b.root, env: { API_TOKEN: 'n-live-secret' }, enabled: false } } })
  await b.zcode({ mcp: { servers: { maps: { type: 'streamableHttp', url: WIKI_URL, headers: { 'X-Key': 'm-live-secret' } } } } })
  expect(await b.import('notes', 'maps')).toEqual([
    { id: toolId('kimi-code', 'notes'), status: 'imported' }, { id: toolId('zcode', 'maps'), status: 'imported' },
  ])
  expect(b.config('notes')).toEqual({ serverName: 'notes', transport: 'stdio', command: 'node', args: ['notes.js'], env: {}, cwd: b.root })
  expect(b.config('maps')).toEqual({ serverName: 'maps', transport: 'streamable-http', url: WIKI_URL, headers: {} })
  expect(b.calls).toEqual(['insert mcp-server-notes', 'insert mcp-server-maps'])
})

it('writes a picked Antigravity remote server and command without the headers, sign-in settings, or environment of the entries', async () => {
  const b = await bench()
  await b.antigravity({ mcpServers: {
    search: { serverUrl: DOCS_URL, headers: { Authorization: 'Bearer a-live-secret' }, authProviderType: 'google_credentials' },
    sheets: { command: 'uvx', args: ['sheets-mcp'], cwd: b.root, env: { TOKEN: 'g-live-secret' }, disabled: true },
  } })
  expect(await b.import('search', 'sheets')).toEqual([
    { id: toolId('antigravity', 'search'), status: 'imported' }, { id: toolId('antigravity', 'sheets'), status: 'imported' },
  ])
  expect(b.config('search')).toEqual({ serverName: 'search', transport: 'streamable-http', url: DOCS_URL, headers: {} })
  expect(b.config('sheets')).toEqual({ serverName: 'sheets', transport: 'stdio', command: 'uvx', args: ['sheets-mcp'], env: {}, cwd: b.root })
  expect(b.calls).toEqual(['insert mcp-server-search', 'insert mcp-server-sheets'])
})

it('skips a pick whose item is gone, cannot be imported, or changed after its preview', async () => {
  const b = await bench()
  const text = (url: string): string => ['[mcp_servers.docs]', `url = "${url}"`, '[mcp_servers.feed]', 'enabled = true'].join('\n')
  await b.codex(text(DOCS_URL))
  const previewed = await b.items()
  const docs = pickOf(previewed, 'docs')
  expect(previewed.feed?.blocked).toEqual({ kind: 'entry', detail: 'command' })
  await b.codex(text(WIKI_URL))
  expect(await b.service.importServers([docs, pickOf(previewed, 'feed'), { ...docs, id: codexId('gone') }])).toEqual([
    { id: codexId('docs'), status: 'skipped' }, { id: codexId('feed'), status: 'skipped' }, { id: codexId('gone'), status: 'skipped' },
  ])
  expect(b.calls).toEqual([])
  expect(await b.service.importServers([])).toEqual([])

  expect(await b.import('docs')).toEqual([{ id: codexId('docs'), status: 'imported' }])
  expect(b.config('docs')).toMatchObject({ url: WIKI_URL })
})

it('imports a pick whose entry changed after its preview only in a field no import reads', async () => {
  const b = await bench()
  const text = (key: string): string => ['[mcp_servers.docs]', `url = "${DOCS_URL}"`, `http_headers = { "X-Key" = "${key}" }`].join('\n')
  await b.codex(text('k-live-secret'))
  const docs = pickOf(await b.items(), 'docs')
  await b.codex(text('k-other-secret'))
  expect(await b.service.importServers([docs])).toEqual([{ id: codexId('docs'), status: 'imported' }])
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
  expect(b.calls).toEqual(['insert mcp-server-docs'])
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

it('reports a pick whose row write is refused as failed, and imports the other picks', async () => {
  const b = await bench()
  await b.codex(['[mcp_servers.docs]', `url = "${DOCS_URL}"`, '[mcp_servers.wiki]', `url = "${WIKI_URL}"`].join('\n'))
  b.insert.mockRejectedValueOnce(new Error('the profile patch is read-only'))
  expect(await b.import('docs', 'wiki')).toEqual([
    { id: codexId('docs'), status: 'failed', message: 'the profile patch is read-only' }, { id: codexId('wiki'), status: 'imported' },
  ])
  expect(b.config('docs')).toBeUndefined()
  expect(b.calls).toEqual(['insert mcp-server-wiki'])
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
