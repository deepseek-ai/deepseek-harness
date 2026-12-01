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

it('reads a command with its arguments and working directory, and none of its environment or timeouts', () => {
  const servers = readCodexServers(`
model = "gpt-5"

[mcp_servers.files]
command = "npx"
args = ["-y", "server-filesystem", "/tmp"]
cwd = "/work"
startup_timeout_sec = 20
tool_timeout_sec = 90.5
env_vars = ["GITHUB_TOKEN", { name = "API_KEY", source = "local" }]

[mcp_servers.files.env]
MODE = "fast"
API_TOKEN = "literal-token"
`)
  expect(servers).toEqual([{
    name: 'files',
    disabled: false,
    draft: { ...emptyDraft(), name: 'files', transport: 'stdio', command: 'npx', args: ['-y', 'server-filesystem', '/tmp'], cwd: '/work' },
  }])
  expect(JSON.stringify(servers)).not.toMatch(/literal-token|GITHUB_TOKEN|MODE/)
})

it('notes a server that is switched off in Codex, and reads an entry of this machine\'s environment', () => {
  expect(only('[mcp_servers.off]\ncommand = "node"\nenabled = false\nenvironment_id = "local"')).toEqual({
    name: 'off', disabled: true, draft: { ...emptyDraft(), name: 'off', transport: 'stdio', command: 'node' },
  })
})

it('reads the URL of a remote server, and none of its headers, tokens, or OAuth settings', () => {
  const server = only(`
[mcp_servers.docs]
url = "${DOCS_URL}"
enabled = true
auth = "chatgpt"
bearer_token_env_var = "DOCS_TOKEN"
http_headers = { Authorization = "Bearer abc123", "X-Team" = "blue" }
env_http_headers = { "X-Key" = "DOCS_KEY" }
http_headers_helper = "print-headers"
scopes = ["read", "write"]

[mcp_servers.docs.oauth]
client_id = "abc"
client_secret = "s3cret"
`)
  expect(server).toEqual({ name: 'docs', disabled: false, draft: { ...emptyDraft(), name: 'docs', url: DOCS_URL } })
  expect(JSON.stringify(server)).not.toMatch(/abc123|DOCS_TOKEN|DOCS_KEY|s3cret|blue/)
})

it('reads an entry with a command and a URL as a command, as Codex does', () => {
  expect(only(`[mcp_servers.files]\ncommand = "npx"\nurl = "${DOCS_URL}"`)).toMatchObject({ draft: { transport: 'stdio', command: 'npx', url: '' } })
})

it.each([
  ['a name that is not an application entry', 'files', '/Applications/ChatGPT.app/Contents/Resources/node_repl'],
  ['an application entry name with a command outside an application bundle', 'node_repl', 'node'],
  ['an application entry name with an absolute command in another bundle', 'node_repl', '/Applications/Other.app/Contents/MacOS/tool'],
])('reads a command with %s', (_case, name, command) => {
  expect(only(`[mcp_servers.${name}]\ncommand = "${command}"`)).toMatchObject({ name, draft: { command } })
})

it.each([
  ['a field of another type', 'command = "npx"\nargs = "-y"\ncwd = 2', { kind: 'entry', detail: 'args' }],
  ['another environment', 'command = "npx"\nenvironment_id = "devbox"', { kind: 'environment', detail: 'devbox' }],
  ['an empty argument', 'command = "npx"\nargs = ["", "x"]', { kind: 'entry', detail: 'args' }],
  ['an argument with surrounding whitespace', 'command = "npx"\nargs = [" x"]', { kind: 'entry', detail: 'args' }],
  ['an expression in the command', 'command = "${HOME}/bin/tool"', { kind: 'template' }],
  ['an expression in an argument', 'command = "npx"\nargs = ["${HOME}/data"]', { kind: 'template' }],
  ['an expression in the working directory', 'command = "npx"\ncwd = "${HOME}"', { kind: 'template' }],
  ['a credential reference, which no import writes', 'command = "npx"\nargs = ["${credential:API_KEY}"]', { kind: 'template' }],
  ['a blank command', 'command = " "', { kind: 'draft', problems: ['command-missing'] }],
])('blocks a command with %s', (_case, body, blocked) => {
  expect(only(`[mcp_servers.files]\n${body}`)).toEqual({ name: 'files', disabled: false, blocked })
})

it.each([
  ['node_repl', '/Applications/ChatGPT.app/Contents/Resources/node_repl'],
  ['computer-use', './Codex Computer Use.app/Contents/MacOS/SkyComputerUseClient'],
])('blocks the entry %s that the Codex application writes for a tool in its bundle', (name, command) => {
  expect(only(`[mcp_servers.${name}]\ncommand = "${command}"\nargs = ["mcp"]`)).toEqual({ name, disabled: false, blocked: { kind: 'app-entry' } })
})

it.each([
  ['a field of another type', 'enabled = "no"', { kind: 'entry', detail: 'enabled' }],
  ['a command of another type', 'command = 5', { kind: 'entry', detail: 'command' }],
  ['another environment', 'environment_id = "devbox"', { kind: 'environment', detail: 'devbox' }],
])('blocks a remote server with %s', (_case, body, blocked) => {
  expect(only(`[mcp_servers.docs]\nurl = "${DOCS_URL}"\n${body}`)).toEqual({ name: 'docs', disabled: false, blocked })
})

it.each([
  ['an expression', 'https://${HOST}/mcp', { kind: 'template' }],
  ['another protocol', 'ftp://docs.example/mcp', { kind: 'draft', problems: ['url-invalid'] }],
])('blocks a remote server whose URL holds %s', (_case, url, blocked) => {
  expect(only(`[mcp_servers.docs]\nurl = "${url}"`)).toEqual({ name: 'docs', disabled: false, blocked })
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
  expect(only(text)).toEqual({ name: 'odd', disabled: false, blocked: { kind: 'entry', detail } })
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
