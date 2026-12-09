/**
 * The Claude Code adapter locates the Claude Code `.claude.json` and reads its user-scope and local-scope servers as the
 * file states them, or as entries that yield none.
 */
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { claudeCodeAdapter } from '../src/import/claude-code.ts'

const DOCS_URL = 'https://docs.example/mcp'
const HOME = resolve('/home/user')

/** The servers of a file whose user scope holds the given entries. */
function user(servers: Readonly<Record<string, unknown>>) {
  return claudeCodeAdapter.read(JSON.stringify({ mcpServers: servers }))
}

/** The one server of a file whose user scope holds a single entry. */
function only(entry: unknown, name = 'docs') {
  const servers = user({ [name]: entry })
  expect(servers).toHaveLength(1)
  return servers[0]
}

it('locates `.claude.json` in the directory `CLAUDE_CONFIG_DIR` names, and otherwise in the home directory', () => {
  const named = resolve('/data/claude')
  const inherited: Record<string, string> = { CLAUDE_CONFIG_DIR: named, CODEX_HOME: resolve('/data/codex') }
  expect(claudeCodeAdapter.locate(name => inherited[name], HOME)).toBe(join(named, '.claude.json'))
  expect(claudeCodeAdapter.locate(() => undefined, HOME)).toBe(join(HOME, '.claude.json'))
})

it('reads a command with its arguments, and none of its environment or timeout', () => {
  const server = only({
    command: 'npx', args: ['-y', 'server-filesystem', '/tmp'], env: { MODE: 'fast', API_TOKEN: 'literal-token', KEY: '${GITHUB_TOKEN}' },
    timeout: 60_000,
  }, 'files')
  expect(server).toEqual({
    name: 'files', disabled: false, transport: 'stdio', command: 'npx', args: ['-y', 'server-filesystem', '/tmp'], cwd: '',
  })
  expect(JSON.stringify(server)).not.toMatch(/literal-token|GITHUB_TOKEN|MODE/)
})

it('reads each project\'s local-scope servers after the user-scope ones, with the project directory as a command\'s working directory', () => {
  const servers = claudeCodeAdapter.read(JSON.stringify({
    numStartups: 3,
    mcpServers: { files: { command: 'files-mcp' } },
    projects: {
      '/work/app': {
        mcpServers: { db: { command: 'db-mcp' }, wiki: { type: 'http', url: 'https://wiki.example/mcp' }, odd: 'text' },
        disabledMcpServers: ['db'],
      },
      '/work/site': { mcpServers: { db: { command: 'db-mcp' } }, disabledMcpServers: ['other'] },
      '/work/empty': { allowedTools: [] },
      '/work/flag': { mcpServers: { db: { command: 'db-mcp' } }, disabledMcpServers: 'db' },
    },
  }))
  expect(servers.map(server => [server.project, server.name, server.disabled])).toEqual([
    [undefined, 'files', false],
    ['/work/app', 'db', true],
    ['/work/app', 'wiki', false],
    ['/work/app', 'odd', false],
    ['/work/site', 'db', false],
    ['/work/flag', 'db', false],
  ])
  expect(servers[0]).toMatchObject({ transport: 'stdio', cwd: '' })
  expect(servers[1]).toMatchObject({ transport: 'stdio', command: 'db-mcp', cwd: '/work/app' })
  expect(servers[2]).toEqual({ name: 'wiki', project: '/work/app', disabled: false, transport: 'streamable-http', url: 'https://wiki.example/mcp' })
  expect(servers[3]).toEqual({ name: 'odd', project: '/work/app', disabled: false, blocked: { kind: 'entry', detail: 'mcpServers.odd' } })
  expect(servers[4]).toMatchObject({ transport: 'stdio', cwd: '/work/site' })
})

it('returns a local-scope command whose project directory holds an expression with that directory as written', () => {
  const [server] = claudeCodeAdapter.read(JSON.stringify({ projects: { '/work/${x}': { mcpServers: { db: { command: 'db-mcp' } } } } }))
  expect(server).toEqual({ name: 'db', project: '/work/${x}', disabled: false, transport: 'stdio', command: 'db-mcp', args: [], cwd: '/work/${x}' })
})

it.each(['http', 'streamable-http'])('reads the URL of a server of the type %s, and none of its headers or OAuth settings', (type) => {
  const server = only({
    type, url: DOCS_URL, headers: { 'Authorization': 'Bearer abc123', 'X-Key': '${DOCS_KEY}' }, headersHelper: './headers.sh',
    oauth: { clientId: 'abc', scopes: 'read write' },
  })
  expect(server).toEqual({ name: 'docs', disabled: false, transport: 'streamable-http', url: DOCS_URL })
  expect(JSON.stringify(server)).not.toMatch(/abc123|DOCS_KEY|headers\.sh|read write/)
})

it.each([
  ['a command', { command: '${TOOLS}/bin/server' }, { command: '${TOOLS}/bin/server' }],
  ['an argument', { command: 'npx', args: ['--root', '${ROOT:-/tmp}'] }, { args: ['--root', '${ROOT:-/tmp}'] }],
  ['a URL', { type: 'http', url: `${DOCS_URL}?team=\${TEAM}` }, { url: `${DOCS_URL}?team=\${TEAM}` }],
])('returns a variable that Claude Code expands in %s as the file writes it', (_case, entry, written) => {
  expect(only(entry)).toMatchObject({ name: 'docs', disabled: false, ...written })
})

it('returns a server whose name or URL the server form refuses as the file writes it', () => {
  expect(only({ command: 'npx' }, 'two words')).toMatchObject({ name: 'two words', transport: 'stdio', command: 'npx' })
  expect(only({ type: 'http', url: 'ftp://docs.example/mcp' })).toMatchObject({ transport: 'streamable-http', url: 'ftp://docs.example/mcp' })
})

it.each([
  ['a `type` of another type', { type: 5, command: 'npx' }, 'type'],
  ['arguments of another type', { command: 'npx', args: 'x' }, 'args'],
  ['arguments that are not all text', { command: 'npx', args: ['x', 5] }, 'args'],
  ['a URL of another type, which the entry reads before its arguments', { command: 'npx', url: 5, args: 5 }, 'url'],
])('blocks a command with %s', (_case, entry, detail) => {
  expect(only(entry, 'files')).toEqual({ name: 'files', disabled: false, blocked: { kind: 'entry', detail } })
})

it.each([
  ['names neither a command nor a URL', {}, 'command'],
  ['holds a command of another type', { command: ['npx'] }, 'command'],
  ['holds a URL of another type', { url: 5 }, 'url'],
  // Claude Code refuses a remote server whose `type` is missing.
  ['holds a URL without a `type`', { url: DOCS_URL }, 'type'],
])('blocks an entry that %s, naming the field', (_case, entry, detail) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'entry', detail } })
})

it.each(['sse', 'ws', 'sdk'])('blocks the type %s, which the MCP manager does not connect', (type) => {
  expect(only({ type, url: DOCS_URL, command: 'npx' })).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'transport', detail: type } })
})

it.each([
  ['no URL', { type: 'http' }, 'url'],
  ['a URL of another type', { type: 'http', url: ['x'] }, 'url'],
  ['a command of another type', { type: 'http', url: DOCS_URL, command: 5 }, 'command'],
])('blocks a remote server with %s', (_case, entry, detail) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'entry', detail } })
})

it.each([['text', 'npx'], ['a list', ['npx']], ['null', null]])('blocks an entry that is %s', (_case, entry) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'entry', detail: 'mcpServers.docs' } })
})

it('reads no server from a file that holds none', () => {
  expect(claudeCodeAdapter.read('{}')).toEqual([])
  expect(claudeCodeAdapter.read('{"mcpServers":null,"projects":null}')).toEqual([])
  expect(claudeCodeAdapter.read('{"mcpServers":{},"projects":{"/work":{}}}')).toEqual([])
})

it.each([
  ['text that is not JSON', '{ "mcpServers": ', SyntaxError],
  ['a document that is a list', '[]', new TypeError('the document is not an object')],
  ['a document that is null', 'null', new TypeError('the document is not an object')],
  ['user-scope servers that are a list', '{"mcpServers":[]}', new TypeError('mcpServers is not an object')],
  ['projects that are text', '{"projects":"x"}', new TypeError('projects is not an object')],
  ['a project that is a list', '{"projects":{"/work":[]}}', new TypeError('/work is not an object')],
  ['a project whose servers are text', '{"projects":{"/work":{"mcpServers":"x"}}}', new TypeError('mcpServers is not an object')],
])('throws for %s', (_case, text, error) => {
  expect(() => claudeCodeAdapter.read(text)).toThrow(error)
})
