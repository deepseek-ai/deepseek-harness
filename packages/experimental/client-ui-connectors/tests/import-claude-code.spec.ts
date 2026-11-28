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

it('reads a command with its arguments and environment, and each `${NAME}` as a credential reference', () => {
  expect(only({
    command: '${TOOLS}/bin/server',
    args: ['--root', '${ROOT_DIR}/data', '--plain'],
    env: { MODE: 'fast', API_TOKEN: 'literal-token', GITHUB_TOKEN: '${GITHUB_TOKEN}', EMPTY_KEY: '', MIXED_KEY: 'a-${PART}' },
    timeout: 60_000,
  }, 'files')).toEqual({
    name: 'files',
    transport: 'stdio',
    target: '${credential:TOOLS}/bin/server --root ${credential:ROOT_DIR}/data --plain',
    keys: ['MODE', 'API_TOKEN', 'GITHUB_TOKEN', 'EMPTY_KEY', 'MIXED_KEY'],
    notes: [],
    probe: false,
    raw: { toolCallTimeoutMs: 60_000 },
    draft: {
      ...emptyDraft(), name: 'files', transport: 'stdio', command: '${credential:TOOLS}/bin/server',
      args: ['--root', '${credential:ROOT_DIR}/data', '--plain'],
      env: [
        { key: 'MODE', value: 'fast', secret: false },
        { key: 'API_TOKEN', value: 'literal-token', secret: true },
        // A value that reads a variable is template text, which the import never stores as a secret.
        { key: 'GITHUB_TOKEN', value: '${credential:GITHUB_TOKEN}', secret: false },
        { key: 'EMPTY_KEY', value: '', secret: false },
        { key: 'MIXED_KEY', value: 'a-${credential:PART}', secret: false },
      ],
    },
  })
})

it.each([
  ['below the smallest timeout Claude Code applies', 999.5, {}],
  ['at the smallest timeout Claude Code applies', 1000, { toolCallTimeoutMs: 1000 }],
])('reads a `timeout` %s', (_case, timeout, raw) => {
  expect(only({ command: 'npx', timeout })).toMatchObject({ probe: false, raw })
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
  expect(servers.map(server => [server.project, server.name, server.notes])).toEqual([
    [undefined, 'files', []],
    ['/work/app', 'db', ['disabled']],
    ['/work/app', 'wiki', ['probe']],
    ['/work/app', 'odd', []],
    ['/work/site', 'db', []],
    ['/work/flag', 'db', []],
  ])
  expect(servers[0]).toMatchObject({ draft: { cwd: '' } })
  expect(servers[1]).toMatchObject({ draft: { command: 'db-mcp', cwd: '/work/app' } })
  expect(servers[2]).toMatchObject({ draft: { url: 'https://wiki.example/mcp', cwd: '' } })
  expect(servers[3]).toEqual({ name: 'odd', project: '/work/app', target: '', keys: [], notes: [], blocked: { kind: 'entry', detail: 'mcpServers.odd' } })
  expect(servers[4]).toMatchObject({ draft: { cwd: '/work/site' } })
})

it('blocks a local-scope command whose project directory holds an expression the MCP manager would read', () => {
  const [server] = readClaudeCodeServers(JSON.stringify({ projects: { '/work/${x}': { mcpServers: { db: { command: 'db-mcp' } } } } }))
  expect(server).toEqual({
    name: 'db', project: '/work/${x}', transport: 'stdio', target: 'db-mcp', keys: [], notes: [], blocked: { kind: 'template' },
  })
})

it('reads a remote server with literal header values as secrets and each `${NAME}` as a credential reference', () => {
  expect(only({
    type: 'http',
    url: `${DOCS_URL}?team=\${TEAM}`,
    headers: { 'X-Team': 'blue', 'X-Empty': '', 'X-Key': '${DOCS_KEY}', 'Authorization': 'Bearer ${DOCS_TOKEN}' },
  })).toEqual({
    name: 'docs',
    transport: 'streamable-http',
    target: `${DOCS_URL}?team=\${credential:TEAM}`,
    keys: ['X-Team', 'X-Empty', 'X-Key', 'Authorization'],
    notes: [],
    probe: false,
    raw: {},
    draft: {
      ...emptyDraft(), name: 'docs', url: `${DOCS_URL}?team=\${credential:TEAM}`,
      headers: [
        { key: 'X-Team', value: 'blue', secret: true },
        { key: 'X-Empty', value: '', secret: false },
        { key: 'X-Key', value: '${credential:DOCS_KEY}', secret: false },
        { key: 'Authorization', value: 'Bearer ${credential:DOCS_TOKEN}', secret: false },
      ],
    },
  })
})

it.each(['http', 'streamable-http'])('reads the type %s as a remote server, and marks one that names no authentication for a probe', (type) => {
  expect(only({ type, url: DOCS_URL })).toEqual({
    name: 'docs', transport: 'streamable-http', target: DOCS_URL, keys: [], notes: ['probe'], probe: true, raw: {},
    draft: { ...emptyDraft(), name: 'docs', url: DOCS_URL },
  })
})

it('reads a literal bearer header as the header token', () => {
  expect(only({ type: 'http', url: DOCS_URL, headers: { Authorization: 'Bearer abc123' } })).toMatchObject({
    keys: ['Authorization'], notes: [], probe: false, raw: {}, draft: { auth: 'token', token: 'abc123', headers: [] },
  })
})

it('reads a client ID or scopes as OAuth, and no other OAuth setting', () => {
  expect(user({
    Wiki_1: { type: 'http', url: 'https://wiki.example/mcp', oauth: { clientId: 'abc', scopes: 'read write', callbackPort: 3000 } },
    notes: { type: 'http', url: 'https://notes.example/mcp', oauth: { scopes: 'read' } },
    plain: { type: 'http', url: 'https://plain.example/mcp', oauth: { callbackPort: 3000 } },
  })).toMatchObject([
    {
      name: 'Wiki_1', notes: ['oauth', 'client-id'], probe: false, raw: { oauth: { credentialKey: 'mcp-client/wiki-1' } },
      draft: { auth: 'oauth', clientId: 'abc', scope: 'read write' },
    },
    {
      name: 'notes', notes: ['oauth'], probe: false, raw: { oauth: { credentialKey: 'mcp-client/notes' } },
      draft: { auth: 'oauth', clientId: '', scope: 'read' },
    },
    { name: 'plain', notes: ['probe'], probe: true, raw: {}, draft: { auth: 'none', clientId: '', scope: '' } },
  ])
})

it.each([
  ['a `type` of another type', { type: 5, command: 'npx' }, 'type'],
  ['arguments of another type', { command: 'npx', args: 'x' }, 'args'],
  ['arguments that are not all text', { command: 'npx', args: ['x', 5] }, 'args'],
  ['an environment of another type', { command: 'npx', env: ['A=1'] }, 'env'],
  ['an environment value of another type', { command: 'npx', env: { A: 1 } }, 'env'],
  ['a timeout of another type, which the entry reads before its arguments', { command: 'npx', timeout: '60', args: 5 }, 'timeout'],
])('blocks a command with %s', (_case, entry, detail) => {
  expect(only(entry, 'files')).toEqual({ name: 'files', transport: 'stdio', target: 'npx', keys: [], notes: [], blocked: { kind: 'entry', detail } })
})

it('blocks a command with a timeout that is not a finite number', () => {
  expect(readClaudeCodeServers('{"mcpServers":{"files":{"command":"npx","timeout":1e999}}}')).toMatchObject([
    { name: 'files', blocked: { kind: 'entry', detail: 'timeout' } },
  ])
})

it.each([
  ['names neither a command nor a URL', {}, 'command', ''],
  ['holds a command of another type', { command: ['npx'] }, 'command', ''],
  ['holds a URL of another type', { url: 5 }, 'url', ''],
  // Claude Code refuses a remote server whose `type` is missing.
  ['holds a URL without a `type`', { url: 'https://${HOST}/mcp' }, 'type', 'https://${credential:HOST}/mcp'],
])('blocks an entry that %s, naming the field', (_case, entry, detail, target) => {
  expect(only(entry)).toEqual({ name: 'docs', target, keys: [], notes: [], blocked: { kind: 'entry', detail } })
})

it.each(['sse', 'ws', 'sdk'])('blocks the type %s, which the MCP manager does not connect', (type) => {
  expect(only({ type, url: DOCS_URL, command: 'npx' })).toEqual({
    name: 'docs', target: DOCS_URL, keys: [], notes: [], blocked: { kind: 'transport', detail: type },
  })
})

it.each([
  ['no URL', { type: 'http' }, { kind: 'entry', detail: 'url' }, ''],
  ['headers of another type', { type: 'http', url: DOCS_URL, headers: { A: 1 } }, { kind: 'entry', detail: 'headers' }, DOCS_URL],
  ['OAuth settings of another type', { type: 'http', url: DOCS_URL, oauth: 'yes' }, { kind: 'entry', detail: 'oauth' }, DOCS_URL],
  ['an OAuth setting of another type', { type: 'http', url: DOCS_URL, oauth: { clientId: 5, scopes: ['read'] } }, {
    kind: 'entry', detail: 'oauth.clientId',
  }, DOCS_URL],
  ['a command that writes its headers', { type: 'http', url: DOCS_URL, headersHelper: './headers.sh' }, {
    kind: 'helper', detail: 'headersHelper',
  }, DOCS_URL],
  ['a field of another type beside such a command', { type: 'http', url: DOCS_URL, headers: 5, headersHelper: './headers.sh' }, {
    kind: 'entry', detail: 'headers',
  }, DOCS_URL],
])('blocks a remote server with %s', (_case, entry, blocked, target) => {
  expect(only(entry)).toEqual({ name: 'docs', transport: 'streamable-http', target, keys: [], notes: [], blocked })
})

it.each([
  ['a command', { command: '${BIN:-npx}' }, '${…}'],
  ['an argument', { command: 'npx', args: ['${ROOT:-/tmp}'] }, 'npx ${…}'],
  ['an environment value', { command: 'npx', env: { MODE: '${MODE:-fast}' } }, 'npx'],
  ['an environment value under a credential-shaped name', { command: 'npx', env: { API_KEY: 'k-${API_KEY:-abc}' } }, 'npx'],
  ['a URL', { type: 'http', url: 'https://${HOST:-docs.example}/mcp' }, 'https://${…}/mcp'],
  ['a header value', { type: 'http', url: DOCS_URL, headers: { 'X-Key': '${KEY:-abc}' } }, DOCS_URL],
  ['an authorization header', { type: 'http', url: DOCS_URL, headers: { Authorization: 'Bearer ${TOKEN:-abc}' } }, DOCS_URL],
])('blocks an expression with a default value in %s, and keeps its text out of the server', (_case, entry, target) => {
  const server = only(entry)
  expect(server).toMatchObject({ target, blocked: { kind: 'template' } })
  expect(JSON.stringify(server)).not.toContain(':-')
})

it('blocks a remote server whose URL the server form cannot check until its variable resolves', () => {
  expect(only({ type: 'http', url: '${BASE}/mcp' })).toMatchObject({
    target: '${credential:BASE}/mcp', blocked: { kind: 'draft', problems: ['url-invalid'] },
  })
})

it.each([['text', 'npx'], ['a list', ['npx']], ['null', null]])('blocks an entry that is %s', (_case, entry) => {
  expect(only(entry)).toEqual({ name: 'docs', target: '', keys: [], notes: [], blocked: { kind: 'entry', detail: 'mcpServers.docs' } })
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
