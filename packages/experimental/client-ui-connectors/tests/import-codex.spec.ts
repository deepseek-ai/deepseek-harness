/** `readCodexServers` reads each `mcp_servers` entry of a Codex `config.toml` as a server an import writes, or as blocked. */
import { expect, it } from 'vitest'
import { readCodexServers } from '../src/import-codex.ts'
import { emptyDraft } from '../src/server-form.ts'

const DOCS_URL = 'https://docs.example/mcp'

/** The one server of a file that holds a single entry. */
function only(text: string) {
  const servers = readCodexServers(text)
  expect(servers).toHaveLength(1)
  return servers[0]
}

it('reads a command with its arguments, working directory, timeouts, and environment', () => {
  const servers = readCodexServers(`
model = "gpt-5"

[mcp_servers.files]
command = "npx"
args = ["-y", "server-filesystem", "/tmp"]
cwd = "/work"
startup_timeout_sec = 20
startup_timeout_ms = 5000
tool_timeout_sec = 90.5
env_vars = ["GITHUB_TOKEN", "HOME", { name = "API_KEY", source = "local" }, { name = "REMOTE_SECRET", source = "remote" }, { name = "DB_PASSWORD" }, "SET_TOKEN"]

[mcp_servers.files.env]
MODE = "fast"
API_TOKEN = "literal-token"
EMPTY_KEY = ""
SET_TOKEN = "already"
`)
  expect(servers).toEqual([{
    name: 'files',
    transport: 'stdio',
    target: 'npx -y server-filesystem /tmp',
    keys: ['MODE', 'API_TOKEN', 'EMPTY_KEY', 'SET_TOKEN', 'GITHUB_TOKEN', 'API_KEY', 'DB_PASSWORD'],
    notes: [],
    probe: false,
    // `startup_timeout_sec` wins over `startup_timeout_ms`.
    raw: { startupTimeoutMs: 20_000, toolCallTimeoutMs: 90_500 },
    draft: {
      ...emptyDraft(), name: 'files', transport: 'stdio', command: 'npx', args: ['-y', 'server-filesystem', '/tmp'], cwd: '/work',
      env: [
        { key: 'MODE', value: 'fast', secret: false },
        // A literal value under a credential-shaped name is stored as a secret; an empty one is copied.
        { key: 'API_TOKEN', value: 'literal-token', secret: true },
        { key: 'EMPTY_KEY', value: '', secret: false },
        { key: 'SET_TOKEN', value: 'already', secret: true },
        // The MCP manager withholds inherited variables with credential-shaped names, so the entry reads them by reference.
        // `HOME` is inherited as it is, a `remote` variable belongs to another machine, and `env` already sets `SET_TOKEN`.
        { key: 'GITHUB_TOKEN', value: '${credential:GITHUB_TOKEN}', secret: false },
        { key: 'API_KEY', value: '${credential:API_KEY}', secret: false },
        { key: 'DB_PASSWORD', value: '${credential:DB_PASSWORD}', secret: false },
      ],
    },
  }])
})

it('notes a server that is switched off in Codex, and reads `startup_timeout_ms` when no `startup_timeout_sec` is set', () => {
  expect(only('[mcp_servers.off]\ncommand = "node"\nenabled = false\nstartup_timeout_ms = 5000\nenvironment_id = "local"')).toEqual({
    name: 'off', transport: 'stdio', target: 'node', keys: [], notes: ['disabled'], probe: false,
    raw: { startupTimeoutMs: 5000 },
    draft: { ...emptyDraft(), name: 'off', transport: 'stdio', command: 'node' },
  })
})

it('reads a remote server with literal header values as secrets and environment-sourced values as references', () => {
  expect(only(`
[mcp_servers.docs]
url = "${DOCS_URL}"
enabled = true
bearer_token_env_var = "DOCS_TOKEN"
http_headers = { "X-Team" = "blue", "X-Empty" = "" }
env_http_headers = { "X-Key" = "DOCS_KEY" }
`)).toEqual({
    name: 'docs',
    transport: 'streamable-http',
    target: DOCS_URL,
    keys: ['X-Team', 'X-Empty', 'X-Key', 'Authorization'],
    notes: [],
    probe: false,
    raw: {},
    draft: {
      ...emptyDraft(), name: 'docs', url: DOCS_URL,
      headers: [
        { key: 'X-Team', value: 'blue', secret: true },
        { key: 'X-Empty', value: '', secret: false },
        { key: 'X-Key', value: '${credential:DOCS_KEY}', secret: false },
        { key: 'Authorization', value: 'Bearer ${credential:DOCS_TOKEN}', secret: false },
      ],
    },
  })
})

it('reads a literal bearer header as the header token, and keeps any other `Authorization` value as a header', () => {
  expect(only(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\nhttp_headers = { authorization = "Bearer abc123", "X-Team" = "blue" }`)).toMatchObject({
    keys: ['authorization', 'X-Team'],
    notes: [],
    probe: false,
    draft: { auth: 'token', token: 'abc123', headers: [{ key: 'X-Team', value: 'blue', secret: true }] },
  })
  expect(only(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\nhttp_headers = { Authorization = "Basic abc" }`)).toMatchObject({
    notes: [],
    probe: false,
    draft: { auth: 'none', token: '', headers: [{ key: 'Authorization', value: 'Basic abc', secret: true }] },
  })
})

it.each([
  ['names no authentication', ''],
  ['names the sign-in Codex assumes', 'auth = "oauth"'],
])('marks a remote server that %s for a probe', (_case, line) => {
  expect(only(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\n${line}`)).toMatchObject({
    notes: ['probe'], probe: true, raw: {}, draft: { ...emptyDraft(), name: 'docs', url: DOCS_URL },
  })
})

it('reads a client ID or scopes as OAuth, and names the grant after the server in the form of a credential key', () => {
  expect(readCodexServers(`
[mcp_servers.Wiki_1]
url = "https://wiki.example/mcp"
scopes = ["read", "write"]
auth = "oauth"

[mcp_servers.Wiki_1.oauth]
client_id = "abc"
callback_port = 3000

[mcp_servers.1x]
url = "https://x.example/mcp"
scopes = ["read"]
`)).toMatchObject([
    {
      name: 'Wiki_1', notes: ['oauth', 'client-id'], probe: false, raw: { oauth: { credentialKey: 'mcp-client/wiki-1' } },
      draft: { auth: 'oauth', clientId: 'abc', scope: 'read write' },
    },
    {
      name: '1x', notes: ['oauth'], probe: false, raw: { oauth: { credentialKey: 'mcp-client/server-1x' } },
      draft: { auth: 'oauth', clientId: '', scope: 'read' },
    },
  ])
})

it('leaves the OAuth fields out of a server whose header authorizes the request', () => {
  expect(only(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\nbearer_token_env_var = "DOCS_TOKEN"\nscopes = ["read"]`)).toMatchObject({
    notes: [], probe: false, raw: {}, draft: { auth: 'none', clientId: '', scope: '' },
  })
})

it.each([
  ['a name that is not an application entry', 'files', '/Applications/ChatGPT.app/Contents/Resources/node_repl'],
  ['an application entry name with a command outside an application bundle', 'node_repl', 'node'],
  ['an application entry name with an absolute command in another bundle', 'node_repl', '/Applications/Other.app/Contents/MacOS/tool'],
])('reads a command with %s', (_case, name, command) => {
  expect(only(`[mcp_servers.${name}]\ncommand = "${command}"`)).toMatchObject({ name, target: command, draft: { command } })
})

it.each([
  ['a field of another type', 'command = "npx"\nargs = "-y"\ncwd = 2', { kind: 'entry', detail: 'args' }, 'npx'],
  ['a variable list of another type', 'command = "npx"\nenv_vars = [1]', { kind: 'entry', detail: 'env_vars' }, 'npx'],
  ['a variable without a name', 'command = "npx"\nenv_vars = [{ source = "local" }]', { kind: 'entry', detail: 'env_vars' }, 'npx'],
  ['a variable from an unknown source', 'command = "npx"\nenv_vars = [{ name = "A", source = "vault" }]', { kind: 'entry', detail: 'env_vars' }, 'npx'],
  ['a timeout that is not a finite number', 'command = "npx"\nstartup_timeout_sec = inf', { kind: 'entry', detail: 'startup_timeout_sec' }, 'npx'],
  ['another environment', 'command = "npx"\nenvironment_id = "devbox"', { kind: 'environment', detail: 'devbox' }, 'npx'],
  ['a field Codex reads on a remote server only', 'command = "npx"\nurl = "https://x.example/mcp"', { kind: 'entry', detail: 'url' }, 'npx'],
  ['an empty argument', 'command = "npx"\nargs = ["", "x"]', { kind: 'entry', detail: 'args' }, 'npx  x'],
  ['an argument with surrounding whitespace', 'command = "npx"\nargs = [" x"]', { kind: 'entry', detail: 'args' }, 'npx  x'],
  ['an expression in an argument', 'command = "npx"\nargs = ["${HOME}/data"]', { kind: 'template' }, 'npx ${…}/data'],
  ['an expression in the working directory', 'command = "npx"\ncwd = "${HOME}"', { kind: 'template' }, 'npx'],
  ['an expression in a plain environment value', 'command = "npx"\nenv = { MODE = "${MODE}" }', { kind: 'template' }, 'npx'],
  ['a tool timeout below one millisecond', 'command = "npx"\ntool_timeout_sec = 0', { kind: 'schema' }, 'npx'],
  ['a tool timeout no timer can hold', 'command = "npx"\ntool_timeout_sec = 3000000', { kind: 'schema' }, 'npx'],
  ['a blank command', 'command = " "', { kind: 'draft', problems: ['command-missing'] }, ' '],
  ['two variables that differ only in `-` and `_`', 'command = "npx"\nenv = { A_B = "1", "A-B" = "2" }', { kind: 'draft', problems: ['row-key-duplicate'] }, 'npx'],
  ['a variable the Loader would evaluate', 'command = "npx"\nenv = { __jsExpr = "1" }', { kind: 'draft', problems: ['row-key-reserved'] }, 'npx'],
  ['a variable without a name', 'command = "npx"\nenv = { "" = "1" }', { kind: 'draft', problems: ['row-key-missing'] }, 'npx'],
])('blocks a command with %s', (_case, body, blocked, target) => {
  expect(only(`[mcp_servers.files]\n${body}`)).toEqual({ name: 'files', transport: 'stdio', target, keys: expect.any(Array) as string[], notes: [], blocked })
})

it.each([
  ['node_repl', '/Applications/ChatGPT.app/Contents/Resources/node_repl'],
  ['computer-use', './Codex Computer Use.app/Contents/MacOS/SkyComputerUseClient'],
])('blocks the entry %s that the Codex application writes for a tool in its bundle', (name, command) => {
  expect(only(`[mcp_servers.${name}]\ncommand = "${command}"\nargs = ["mcp"]`)).toEqual({
    name, transport: 'stdio', target: `${command} mcp`, keys: [], notes: [], blocked: { kind: 'app-entry' },
  })
})

it.each([
  ['a nested field of another type', '[mcp_servers.docs.oauth]\nclient_id = 5', { kind: 'entry', detail: 'oauth.client_id' }],
  ['another environment', 'environment_id = "devbox"', { kind: 'environment', detail: 'devbox' }],
  ['a field Codex reads on a command only', 'args = ["x"]', { kind: 'entry', detail: 'args' }],
  ['a literal bearer token field, which Codex refuses', 'bearer_token = "abc"', { kind: 'entry', detail: 'bearer_token' }],
  ['a command that writes its headers', 'http_headers_helper = "print-headers"', { kind: 'helper', detail: 'http_headers_helper' }],
  ['an OAuth client secret', '[mcp_servers.docs.oauth]\nclient_id = "abc"\nclient_secret = "s3cret"', { kind: 'client-secret' }],
  ['a sign-in only Codex performs', 'auth = "chatgpt"', { kind: 'auth', detail: 'chatgpt' }],
  ['a header variable the credentials service cannot name', 'env_http_headers = { "X-Key" = "MY-VAR" }', { kind: 'template' }],
  ['a second authorization header beside a bearer token', 'http_headers = { Authorization = "Bearer abc", authorization = "Bearer def" }', {
    kind: 'draft', problems: ['authorization-header'],
  }],
])('blocks a remote server with %s', (_case, body, blocked) => {
  expect(only(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\n${body}`)).toEqual({
    name: 'docs', transport: 'streamable-http', target: DOCS_URL, keys: expect.any(Array) as string[], notes: expect.any(Array) as string[], blocked,
  })
})

it.each([
  ['an expression', 'https://${HOST}/mcp', 'https://${…}/mcp', { kind: 'template' }],
  ['another protocol', 'ftp://docs.example/mcp', 'ftp://docs.example/mcp', { kind: 'draft', problems: ['url-invalid'] }],
])('blocks a remote server whose URL holds %s', (_case, url, target, blocked) => {
  expect(only(`[mcp_servers.docs]\nurl = "${url}"`)).toMatchObject({ transport: 'streamable-http', target, blocked })
})

it('blocks a server whose name the server form refuses', () => {
  expect(only('[mcp_servers."two words"]\ncommand = "npx"')).toMatchObject({ name: 'two words', blocked: { kind: 'draft', problems: ['name-invalid'] } })
})

it.each([
  ['is not a table', '[mcp_servers]\nodd = "text"', 'mcp_servers.odd'],
  ['is a list', '[mcp_servers]\nodd = [1]', 'mcp_servers.odd'],
  ['names neither a command nor a URL', '[mcp_servers.odd]\nenabled = true', 'command'],
  ['holds a command of another type', '[mcp_servers.odd]\ncommand = 5', 'command'],
  ['holds a URL of another type', '[mcp_servers.odd]\nurl = 5', 'url'],
])('blocks an entry that %s, naming the field', (_case, text, detail) => {
  expect(only(text)).toEqual({ name: 'odd', target: '', keys: [], notes: [], blocked: { kind: 'entry', detail } })
})

it('lists the servers in file order, and none for a file without servers', () => {
  expect(readCodexServers('[mcp_servers.b]\ncommand = "b"\n\n[mcp_servers.a]\ncommand = "a"').map(server => server.name)).toEqual(['b', 'a'])
  expect(readCodexServers('model = "gpt-5"')).toEqual([])
  expect(readCodexServers('')).toEqual([])
})

it('throws for text that is not TOML and for an `mcp_servers` that is not a table', () => {
  expect(() => readCodexServers('[mcp_servers')).toThrow()
  expect(() => readCodexServers('mcp_servers = 5')).toThrow(new TypeError('mcp_servers is not a table'))
})
