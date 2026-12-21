/**
 * `readSources` locates and reads each tool's configuration file through the tool's adapter, `candidateOf` decides what
 * the server form can hold of a server an adapter returns, and `directoriesAmong` finds the directories among paths.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { FoundServer } from '../src/import/adapter.ts'
import { candidateOf, directoriesAmong, readSources, type ImportReading } from '../src/import/index.ts'
import { emptyDraft } from '../src/server-form.ts'
import type { ImportBlock } from '../src/types.ts'

const HOME = resolve('/home/user')
const DOCS_URL = 'https://docs.example/mcp'
// The ZCode file below the home directory.
const ZCODE_FILE = join('.zcode', 'cli', 'config.json')
// The Antigravity file below the home directory.
const ANTIGRAVITY_FILE = join('.gemini', 'config', 'mcp_config.json')

/** A directory of the running test's own, removed when the test ends. */
async function scratch(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-import-files-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

/** Where a scan looks for each tool's file when the process inherited the given variables. */
async function located(inherited: Readonly<Record<string, string | undefined>>) {
  return (await readSources(name => inherited[name], HOME)).map(({ file }) => file)
}

/** What a scan yields for the file `name` below `root`, the directory every variable names. */
async function readingIn(root: string, name: string): Promise<ImportReading | undefined> {
  const readings = await readSources(() => root, HOME)
  return readings.find(({ file }) => file.path === join(root, name))?.reading
}

it.each([
  ['unset', undefined],
  ['empty', ''],
  ['blank', ' \t'],
])('locates each tool\'s file under the home directory when its variable is %s', async (_case, value) => {
  expect(await located({ CODEX_HOME: value, CLAUDE_CONFIG_DIR: value, KIMI_CODE_HOME: value, HOME: value, USERPROFILE: value })).toEqual([
    { kind: 'codex', path: join(HOME, '.codex', 'config.toml') },
    { kind: 'claude-code', path: join(HOME, '.claude.json') },
    { kind: 'kimi-code', path: join(HOME, '.kimi-code', 'mcp.json') },
    { kind: 'zcode', path: join(HOME, ZCODE_FILE) },
    { kind: 'antigravity', path: join(HOME, ANTIGRAVITY_FILE) },
  ])
})

it('locates each tool\'s file by the directory its variable names, as the variable holds it', async () => {
  const codex = resolve('/data/codex home ')
  const claude = resolve('/data/claude')
  const kimi = resolve('/data/kimi')
  const home = resolve('/data/home')
  expect(await located({ CODEX_HOME: codex, CLAUDE_CONFIG_DIR: claude, KIMI_CODE_HOME: kimi, HOME: home })).toEqual([
    { kind: 'codex', path: join(codex, 'config.toml') },
    { kind: 'claude-code', path: join(claude, '.claude.json') },
    { kind: 'kimi-code', path: join(kimi, 'mcp.json') },
    { kind: 'zcode', path: join(home, ZCODE_FILE) },
    { kind: 'antigravity', path: join(home, ANTIGRAVITY_FILE) },
  ])
})

it('resolves a relative directory against the working directory', async () => {
  expect(await located({
    CODEX_HOME: 'tools/codex', CLAUDE_CONFIG_DIR: 'tools/claude', KIMI_CODE_HOME: 'tools/kimi', HOME: 'tools/home',
  })).toEqual([
    { kind: 'codex', path: resolve('tools/codex', 'config.toml') },
    { kind: 'claude-code', path: resolve('tools/claude', '.claude.json') },
    { kind: 'kimi-code', path: resolve('tools/kimi', 'mcp.json') },
    { kind: 'zcode', path: resolve('tools/home', ZCODE_FILE) },
    { kind: 'antigravity', path: resolve('tools/home', ANTIGRAVITY_FILE) },
  ])
})

it('reads the servers each tool\'s file holds through the tool\'s adapter', async () => {
  const root = await scratch()
  await writeFile(join(root, 'config.toml'), '[mcp_servers.files]\ncommand = "npx"\n')
  await writeFile(join(root, '.claude.json'), JSON.stringify({ mcpServers: { docs: { type: 'http', url: DOCS_URL } } }))
  await writeFile(join(root, 'mcp.json'), JSON.stringify({ mcpServers: { wiki: { transport: 'http', url: DOCS_URL } } }))
  await mkdir(dirname(join(root, ZCODE_FILE)), { recursive: true })
  await writeFile(join(root, ZCODE_FILE), JSON.stringify({ mcp: { servers: { tools: { type: 'stdio', command: 'node' } } } }))
  await mkdir(dirname(join(root, ANTIGRAVITY_FILE)), { recursive: true })
  await writeFile(join(root, ANTIGRAVITY_FILE), JSON.stringify({ mcpServers: { search: { serverUrl: DOCS_URL } } }))
  expect(await readingIn(root, 'config.toml')).toMatchObject({
    state: 'read', servers: [{ name: 'files', draft: { transport: 'stdio', command: 'npx' } }],
  })
  expect(await readingIn(root, '.claude.json')).toMatchObject({
    state: 'read', servers: [{ name: 'docs', draft: { transport: 'streamable-http', url: DOCS_URL } }],
  })
  expect(await readingIn(root, 'mcp.json')).toMatchObject({
    state: 'read', servers: [{ name: 'wiki', draft: { transport: 'streamable-http', url: DOCS_URL } }],
  })
  expect(await readingIn(root, ZCODE_FILE)).toMatchObject({
    state: 'read', servers: [{ name: 'tools', draft: { transport: 'stdio', command: 'node' } }],
  })
  expect(await readingIn(root, ANTIGRAVITY_FILE)).toMatchObject({
    state: 'read', servers: [{ name: 'search', draft: { transport: 'streamable-http', url: DOCS_URL } }],
  })
})

it('reads an empty Antigravity file as one that holds no server', async () => {
  const root = await scratch()
  await mkdir(dirname(join(root, ANTIGRAVITY_FILE)), { recursive: true })
  await writeFile(join(root, ANTIGRAVITY_FILE), '')
  expect(await readingIn(root, ANTIGRAVITY_FILE)).toStrictEqual({ state: 'read', servers: [] })
})

it('decides for every server of a file what the server form can hold', async () => {
  const root = await scratch()
  await writeFile(join(root, 'config.toml'), [
    '[mcp_servers.docs]', `url = "${DOCS_URL}"`,
    '[mcp_servers.tools]', 'command = "${HOME}/bin/tool"',
    '[mcp_servers.feed]', 'enabled = true',
  ].join('\n'))
  expect(await readingIn(root, 'config.toml')).toEqual({
    state: 'read', servers: [
      { name: 'docs', disabled: false, draft: { ...emptyDraft(), name: 'docs', url: DOCS_URL } },
      { name: 'tools', disabled: false, blocked: { kind: 'template' } },
      { name: 'feed', disabled: false, blocked: { kind: 'entry', detail: 'command' } },
    ],
  })
})

it('reports a file that does not exist as missing', async () => {
  const root = await scratch()
  expect(await readingIn(root, 'config.toml')).toStrictEqual({ state: 'missing' })
  const [, claude] = await readSources(name => name === 'CLAUDE_CONFIG_DIR' ? join(root, 'gone') : root, HOME)
  expect(claude).toStrictEqual({ file: { kind: 'claude-code', path: join(root, 'gone', '.claude.json') }, reading: { state: 'missing' } })
})

it('reports a path the file system refuses to read as unreadable, with the failure', async () => {
  const root = await scratch()
  await mkdir(join(root, 'config.toml'))
  const reading = await readingIn(root, 'config.toml')
  expect(reading).toMatchObject({ state: 'unreadable', reason: 'access' })
  expect(reading).toHaveProperty('error.code', 'EISDIR')
})

it.each([
  ['a Codex file that is not TOML', 'config.toml', '[mcp_servers.files]\nbearer_token = "sk-live-secret\n'],
  ['a Codex file whose servers are not a table', 'config.toml', 'mcp_servers = "sk-live-secret"'],
  ['a Claude Code file that is not JSON', '.claude.json', '{"mcpServers":{"files":{"env":{"API_KEY":"sk-live-secret"'],
  ['a Claude Code file whose servers are not an object', '.claude.json', '{"mcpServers":["sk-live-secret"]}'],
  ['a Kimi Code file that is not JSON', 'mcp.json', '{"mcpServers":{"files":{"env":{"API_KEY":"sk-live-secret"'],
  ['a ZCode file whose servers are not an object', ZCODE_FILE, '{"mcp":{"servers":["sk-live-secret"]}}'],
  ['an Antigravity file that is not JSON', ANTIGRAVITY_FILE, '{"mcpServers":{"files":{"env":{"API_KEY":"sk-live-secret"'],
])('reports %s as unreadable, without the parser\'s message', async (_case, name, text) => {
  const root = await scratch()
  await mkdir(dirname(join(root, name)), { recursive: true })
  await writeFile(join(root, name), text)
  expect(await readingIn(root, name)).toStrictEqual({ state: 'unreadable', reason: 'syntax' })
})

/** A command as an adapter returns it. */
function command(change: Partial<Extract<FoundServer, { transport: 'stdio' }>> = {}): FoundServer {
  return { name: 'files', disabled: false, transport: 'stdio', command: 'npx', args: [], cwd: '', ...change }
}

/** A remote server as an adapter returns it. */
function remote(url: string): FoundServer {
  return { name: 'docs', disabled: false, transport: 'streamable-http', url }
}

it('turns a command into the draft of a command without environment variables, with its project and its switch', () => {
  expect(candidateOf(command({ project: '/work/app', disabled: true, args: ['-y', 'files'], cwd: '/work/app' }))).toEqual({
    name: 'files', project: '/work/app', disabled: true,
    draft: { ...emptyDraft(), name: 'files', transport: 'stdio', command: 'npx', args: ['-y', 'files'], cwd: '/work/app' },
  })
  expect(candidateOf(command())).toMatchObject({ draft: { env: [], cwd: '' } })
})

it('turns a remote server into the draft of a server without headers and without authentication', () => {
  const candidate = candidateOf(remote(DOCS_URL))
  expect(candidate).toEqual({ name: 'docs', disabled: false, draft: { ...emptyDraft(), name: 'docs', url: DOCS_URL } })
  expect(candidate).toMatchObject({ draft: { transport: 'streamable-http', headers: [], auth: 'none' } })
})

it('passes on the reason an adapter gives for an entry, with the entry\'s project', () => {
  const blocked: ImportBlock = { kind: 'transport', detail: 'sse' }
  expect(candidateOf({ name: 'feed', project: '/work/app', disabled: false, blocked })).toEqual({
    name: 'feed', project: '/work/app', disabled: false, blocked,
  })
})

it.each<[string, Parameters<typeof command>[0], ImportBlock]>([
  ['an empty argument', { args: ['', 'x'] }, { kind: 'entry', detail: 'args' }],
  ['an argument with surrounding whitespace', { args: [' x'] }, { kind: 'entry', detail: 'args' }],
  ['an expression in the command', { command: '${HOME}/bin/tool' }, { kind: 'template' }],
  ['an expression in an argument', { args: ['${HOME}/data'] }, { kind: 'template' }],
  ['an expression with a default value in an argument', { args: ['--root', '${ROOT:-/tmp}'] }, { kind: 'template' }],
  ['an expression in the working directory', { cwd: '/work/${x}' }, { kind: 'template' }],
  ['a credential reference, which no import writes', { args: ['${credential:API_KEY}'] }, { kind: 'template' }],
  ['a blank command', { command: ' ' }, { kind: 'draft', problems: ['command-missing'] }],
  ['a name the server form refuses', { name: 'two words' }, { kind: 'draft', problems: ['name-invalid'] }],
])('blocks a command with %s', (_case, change, blocked) => {
  expect(candidateOf(command(change))).toEqual({ name: change?.name ?? 'files', disabled: false, blocked })
})

it.each<[string, string, ImportBlock]>([
  ['an expression', 'https://${HOST}/mcp', { kind: 'template' }],
  ['a variable in its query', `${DOCS_URL}?team=\${TEAM}`, { kind: 'template' }],
  ['another protocol', 'ftp://docs.example/mcp', { kind: 'draft', problems: ['url-invalid'] }],
])('blocks a remote server whose URL holds %s', (_case, url, blocked) => {
  expect(candidateOf(remote(url))).toEqual({ name: 'docs', disabled: false, blocked })
})

it('finds the directories among paths, and none for a file or a path that does not exist', async () => {
  const root = await scratch()
  const directory = join(root, 'project')
  const file = join(root, 'file')
  await mkdir(directory)
  await writeFile(file, '')
  expect([...await directoriesAmong([directory, file, join(root, 'gone'), join(file, 'below'), directory])]).toEqual([directory])
  expect([...await directoriesAmong([])]).toEqual([])
})
