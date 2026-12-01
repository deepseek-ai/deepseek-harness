/**
 * `readClaudeCodeServers` reads the user-scope and local-scope servers of a Claude Code `.claude.json` as servers an
 * import writes, or as blocked.
 */
import { expect, it } from 'vitest'
import { readClaudeCodeServers } from '../src/import-claude-code.ts'
import { emptyDraft } from '../src/server-form.ts'

const DOCS_URL = 'https://docs.example/mcp'

/** The servers of a file whose user scope holds the given entries. */
function user(servers: Readonly<Record<string, unknown>>) {
  return readClaudeCodeServers(JSON.stringify({ mcpServers: servers }))
}

/** The one server of a file whose user scope holds a single entry. */
function only(entry: unknown, name = 'docs') {
  const servers = user({ [name]: entry })
  expect(servers).toHaveLength(1)
  return servers[0]
}

it('reads a command with its arguments, and none of its environment or timeout', () => {
  const server = only({
    command: 'npx', args: ['-y', 'server-filesystem', '/tmp'], env: { MODE: 'fast', API_TOKEN: 'literal-token', KEY: '${GITHUB_TOKEN}' },
    timeout: 60_000,
  }, 'files')
  expect(server).toEqual({
    name: 'files', disabled: false,
    draft: { ...emptyDraft(), name: 'files', transport: 'stdio', command: 'npx', args: ['-y', 'server-filesystem', '/tmp'] },
  })
  expect(JSON.stringify(server)).not.toMatch(/literal-token|GITHUB_TOKEN|MODE/)
})

it('reads each project\'s local-scope servers after the user-scope ones, with the project directory as a command\'s working directory', () => {
  const servers = readClaudeCodeServers(JSON.stringify({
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
  expect(servers[0]).toMatchObject({ draft: { cwd: '' } })
  expect(servers[1]).toMatchObject({ draft: { command: 'db-mcp', cwd: '/work/app' } })
  expect(servers[2]).toMatchObject({ draft: { url: 'https://wiki.example/mcp', cwd: '' } })
  expect(servers[3]).toEqual({ name: 'odd', project: '/work/app', disabled: false, blocked: { kind: 'entry', detail: 'mcpServers.odd' } })
  expect(servers[4]).toMatchObject({ draft: { cwd: '/work/site' } })
})

it('blocks a local-scope command whose project directory holds an expression the MCP manager would read', () => {
  const [server] = readClaudeCodeServers(JSON.stringify({ projects: { '/work/${x}': { mcpServers: { db: { command: 'db-mcp' } } } } }))
  expect(server).toEqual({ name: 'db', project: '/work/${x}', disabled: false, blocked: { kind: 'template' } })
})

it.each(['http', 'streamable-http'])('reads the URL of a server of the type %s, and none of its headers or OAuth settings', (type) => {
  const server = only({
    type, url: DOCS_URL, headers: { 'Authorization': 'Bearer abc123', 'X-Key': '${DOCS_KEY}' }, headersHelper: './headers.sh',
    oauth: { clientId: 'abc', scopes: 'read write' },
  })
  expect(server).toEqual({ name: 'docs', disabled: false, draft: { ...emptyDraft(), name: 'docs', url: DOCS_URL } })
  expect(JSON.stringify(server)).not.toMatch(/abc123|DOCS_KEY|headers\.sh|read write/)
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

it.each([
  ['a command', { command: '${TOOLS}/bin/server' }],
  ['an argument', { command: 'npx', args: ['--root', '${ROOT:-/tmp}'] }],
  ['a URL', { type: 'http', url: `${DOCS_URL}?team=\${TEAM}` }],
])('blocks a variable that Claude Code expands in %s', (_case, entry) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'template' } })
})

it('blocks a server whose name or URL the server form refuses', () => {
  expect(only({ command: 'npx' }, 'two words')).toMatchObject({ blocked: { kind: 'draft', problems: ['name-invalid'] } })
  expect(only({ type: 'http', url: 'ftp://docs.example/mcp' })).toMatchObject({ blocked: { kind: 'draft', problems: ['url-invalid'] } })
})

it.each([['text', 'npx'], ['a list', ['npx']], ['null', null]])('blocks an entry that is %s', (_case, entry) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'entry', detail: 'mcpServers.docs' } })
})

it('reads no server from a file that holds none', () => {
  expect(readClaudeCodeServers('{}')).toEqual([])
  expect(readClaudeCodeServers('{"mcpServers":null,"projects":null}')).toEqual([])
  expect(readClaudeCodeServers('{"mcpServers":{},"projects":{"/work":{}}}')).toEqual([])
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
  expect(() => readClaudeCodeServers(text)).toThrow(error)
})
