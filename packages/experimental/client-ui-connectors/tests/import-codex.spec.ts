/**
 * The Codex adapter locates the Codex `config.toml` and reads each `mcp_servers` entry as the server the file states, or
 * as an entry that yields none.
 */
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { codexAdapter } from '../src/import/codex.ts'

const DOCS_URL = 'https://docs.example/mcp'
const HOME = resolve('/home/user')

/** The one server of a file that holds a single entry. */
function only(text: string) {
  const servers = codexAdapter.read(text)
  expect(servers).toHaveLength(1)
  return servers[0]
}

it('locates `config.toml` in the directory `CODEX_HOME` names, and otherwise in `.codex` under the home directory', () => {
  const named = resolve('/data/codex')
  const inherited: Record<string, string> = { CODEX_HOME: named, CLAUDE_CONFIG_DIR: resolve('/data/claude') }
  expect(codexAdapter.locate(name => inherited[name], HOME)).toBe(join(named, 'config.toml'))
  expect(codexAdapter.locate(() => undefined, HOME)).toBe(join(HOME, '.codex', 'config.toml'))
})

it('reads a command with its arguments and working directory, and none of its environment or timeouts', () => {
  const servers = codexAdapter.read(`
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
    name: 'files', disabled: false, transport: 'stdio', command: 'npx', args: ['-y', 'server-filesystem', '/tmp'], cwd: '/work',
  }])
  expect(JSON.stringify(servers)).not.toMatch(/literal-token|GITHUB_TOKEN|MODE/)
})

it('notes a server that is switched off in Codex, and reads an entry of this machine\'s environment', () => {
  expect(only('[mcp_servers.off]\ncommand = "node"\nenabled = false\nenvironment_id = "local"')).toEqual({
    name: 'off', disabled: true, transport: 'stdio', command: 'node', args: [], cwd: '',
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
  expect(server).toEqual({ name: 'docs', disabled: false, transport: 'streamable-http', url: DOCS_URL })
  expect(JSON.stringify(server)).not.toMatch(/abc123|DOCS_TOKEN|DOCS_KEY|s3cret|blue/)
})

it('reads an entry with a command and a URL as a command, as Codex does', () => {
  expect(only(`[mcp_servers.files]\ncommand = "npx"\nurl = "${DOCS_URL}"`)).toEqual({
    name: 'files', disabled: false, transport: 'stdio', command: 'npx', args: [], cwd: '',
  })
})

it.each([
  ['a name that is not an application entry', 'files', '/Applications/ChatGPT.app/Contents/Resources/node_repl'],
  ['an application entry name with a command outside an application bundle', 'node_repl', 'node'],
  ['an application entry name with an absolute command in another bundle', 'node_repl', '/Applications/Other.app/Contents/MacOS/tool'],
])('reads a command with %s', (_case, name, command) => {
  expect(only(`[mcp_servers.${name}]\ncommand = "${command}"`)).toMatchObject({ name, transport: 'stdio', command })
})

it.each([
  ['an empty argument', 'command = "npx"\nargs = ["", "x"]', { args: ['', 'x'] }],
  ['an argument with surrounding whitespace', 'command = "npx"\nargs = [" x"]', { args: [' x'] }],
  ['an expression in the command', 'command = "${HOME}/bin/tool"', { command: '${HOME}/bin/tool' }],
  ['an expression in an argument', 'command = "npx"\nargs = ["${HOME}/data"]', { args: ['${HOME}/data'] }],
  ['an expression in the working directory', 'command = "npx"\ncwd = "${HOME}"', { cwd: '${HOME}' }],
  ['a credential reference', 'command = "npx"\nargs = ["${credential:API_KEY}"]', { args: ['${credential:API_KEY}'] }],
  ['a blank command', 'command = " "', { command: ' ' }],
])('returns a command with %s as the file writes it', (_case, body, written) => {
  expect(only(`[mcp_servers.files]\n${body}`)).toMatchObject({ name: 'files', disabled: false, transport: 'stdio', ...written })
})

it.each([
  ['an expression', 'https://${HOST}/mcp'],
  ['another protocol', 'ftp://docs.example/mcp'],
])('returns a remote server whose URL holds %s as the file writes it', (_case, url) => {
  expect(only(`[mcp_servers.docs]\nurl = "${url}"`)).toEqual({ name: 'docs', disabled: false, transport: 'streamable-http', url })
})

it('returns a server whose name the server form refuses under that name', () => {
  expect(only('[mcp_servers."two words"]\ncommand = "npx"')).toMatchObject({ name: 'two words', transport: 'stdio', command: 'npx' })
})

it.each([
  ['a field of another type', 'command = "npx"\nargs = "-y"\ncwd = 2', { kind: 'entry', detail: 'args' }],
  ['another environment', 'command = "npx"\nenvironment_id = "devbox"', { kind: 'environment', detail: 'devbox' }],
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
  ['is not a table', '[mcp_servers]\nodd = "text"', 'mcp_servers.odd'],
  ['is a list', '[mcp_servers]\nodd = [1]', 'mcp_servers.odd'],
  ['names neither a command nor a URL', '[mcp_servers.odd]\nenabled = true', 'command'],
  ['holds a command of another type', '[mcp_servers.odd]\ncommand = 5', 'command'],
  ['holds a URL of another type', '[mcp_servers.odd]\nurl = 5', 'url'],
])('blocks an entry that %s, naming the field', (_case, text, detail) => {
  expect(only(text)).toEqual({ name: 'odd', disabled: false, blocked: { kind: 'entry', detail } })
})

it('lists the servers in file order, and none for a file without servers', () => {
  expect(codexAdapter.read('[mcp_servers.b]\ncommand = "b"\n\n[mcp_servers.a]\ncommand = "a"').map(server => server.name)).toEqual(['b', 'a'])
  expect(codexAdapter.read('model = "gpt-5"')).toEqual([])
  expect(codexAdapter.read('')).toEqual([])
})

it('throws for text that is not TOML and for an `mcp_servers` that is not a table', () => {
  expect(() => codexAdapter.read('[mcp_servers')).toThrow()
  expect(() => codexAdapter.read('mcp_servers = 5')).toThrow(new TypeError('mcp_servers is not a table'))
})
