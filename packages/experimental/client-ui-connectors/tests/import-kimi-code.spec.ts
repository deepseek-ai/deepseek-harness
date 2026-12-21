/**
 * The Kimi Code adapter locates the Kimi Code `mcp.json` and reads its servers as the file states them, or as entries
 * that yield none.
 */
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { kimiCodeAdapter } from '../src/import/kimi-code.ts'

const DOCS_URL = 'https://docs.example/mcp'
const WIKI_URL = 'https://wiki.example/mcp'
const HOME = resolve('/home/user')

/** The servers of a file that holds the given entries. */
function servers(entries: Readonly<Record<string, unknown>>) {
  return kimiCodeAdapter.read(JSON.stringify({ mcpServers: entries }))
}

/** The one server of a file that holds a single entry. */
function only(entry: unknown, name = 'docs') {
  const found = servers({ [name]: entry })
  expect(found).toHaveLength(1)
  return found[0]
}

it('locates `mcp.json` in the directory `KIMI_CODE_HOME` names, and otherwise in `.kimi-code` under the home directory', () => {
  const named = resolve('/data/kimi')
  const inherited: Record<string, string> = { KIMI_CODE_HOME: named, CODEX_HOME: resolve('/data/codex') }
  expect(kimiCodeAdapter.locate(name => inherited[name], HOME)).toBe(join(named, 'mcp.json'))
  expect(kimiCodeAdapter.locate(() => undefined, HOME)).toBe(join(HOME, '.kimi-code', 'mcp.json'))
})

it('reads a command with its arguments and working directory, and none of its environment, timeouts, or tool lists', () => {
  const server = only({
    command: 'npx', args: ['-y', 'server-filesystem', '/tmp'], cwd: '/work/app', env: { MODE: 'fast', API_TOKEN: 'literal-token' },
    startupTimeoutMs: 20_000, toolTimeoutMs: 60_000, enabledTools: ['read_file'], disabledTools: ['write_file'], deferred: true,
  }, 'files')
  expect(server).toEqual({
    name: 'files', disabled: false, transport: 'stdio', command: 'npx', args: ['-y', 'server-filesystem', '/tmp'], cwd: '/work/app',
  })
  expect(JSON.stringify(server)).not.toMatch(/literal-token|MODE|read_file|write_file/)
})

it.each([
  ['the transport `http`', { transport: 'http', url: DOCS_URL }],
  ['a URL and no transport', { url: DOCS_URL }],
])('reads the URL of an entry with %s, and none of its headers, token, or OAuth setting', (_case, entry) => {
  const server = only({ ...entry, headers: { Authorization: 'Bearer abc123' }, bearerTokenEnvVar: 'DOCS_TOKEN', auth: 'oauth' })
  expect(server).toEqual({ name: 'docs', disabled: false, transport: 'streamable-http', url: DOCS_URL })
  expect(JSON.stringify(server)).not.toMatch(/abc123|DOCS_TOKEN|oauth/)
})

it('reads the entries in the file\'s order, and one that `enabled: false` switches off as disabled', () => {
  expect(servers({
    files: { command: 'files-mcp', enabled: false },
    docs: { url: DOCS_URL, enabled: false },
    wiki: { transport: 'http', url: WIKI_URL, enabled: true },
  })).toEqual([
    { name: 'files', disabled: true, transport: 'stdio', command: 'files-mcp', args: [], cwd: '' },
    { name: 'docs', disabled: true, transport: 'streamable-http', url: DOCS_URL },
    { name: 'wiki', disabled: false, transport: 'streamable-http', url: WIKI_URL },
  ])
})

it('reads an entry by its `transport`, without one by its command before its URL, and by no `type`', () => {
  expect(only({ transport: 'http', url: DOCS_URL, command: 'npx' })).toMatchObject({ transport: 'streamable-http', url: DOCS_URL })
  expect(only({ transport: 'stdio', command: 'npx', url: DOCS_URL })).toMatchObject({ transport: 'stdio', command: 'npx' })
  expect(only({ command: 'npx', url: DOCS_URL })).toMatchObject({ transport: 'stdio', command: 'npx' })
  expect(only({ type: 'sse', url: DOCS_URL })).toMatchObject({ transport: 'streamable-http', url: DOCS_URL })
  expect(only({ type: 'http', command: 'npx' })).toMatchObject({ transport: 'stdio', command: 'npx' })
})

it('returns an expression, and a name or URL the server form refuses, as the file writes it', () => {
  expect(only({ command: '${TOOLS}/bin/server', args: ['--root', '${ROOT}'], cwd: '${HOME}/work' }, 'two words')).toEqual({
    name: 'two words', disabled: false, transport: 'stdio', command: '${TOOLS}/bin/server', args: ['--root', '${ROOT}'], cwd: '${HOME}/work',
  })
  expect(only({ url: 'ftp://docs.example/mcp' })).toMatchObject({ transport: 'streamable-http', url: 'ftp://docs.example/mcp' })
})

it.each([
  ['no command', { transport: 'stdio', url: DOCS_URL }, 'command'],
  ['a command of another type', { transport: 'stdio', command: ['npx'] }, 'command'],
  ['arguments of another type', { command: 'npx', args: 'x' }, 'args'],
  ['arguments that are not all text', { command: 'npx', args: ['x', 5] }, 'args'],
  ['a working directory of another type', { command: 'npx', cwd: 5 }, 'cwd'],
  ['a switch of another type', { command: 'npx', enabled: 'no' }, 'enabled'],
  ['an executor of another type', { command: 'npx', executor: 5 }, 'executor'],
  ['an environment of another type', { command: 'npx', environment_id: 5 }, 'environment_id'],
  ['arguments of another type, which the entry reads before its executor', { command: 'npx', executor: 5, args: 5 }, 'args'],
  // Kimi Code starts no command with another executor.
  ['an executor other than `local`', { command: 'npx', executor: 'kaos' }, 'executor'],
])('blocks a command with %s', (_case, entry, detail) => {
  expect(only(entry, 'files')).toEqual({ name: 'files', disabled: false, blocked: { kind: 'entry', detail } })
})

it('blocks a command that runs in an environment other than `local`, with the environment\'s id', () => {
  expect(only({ command: 'npx', environment_id: 'devbox' }, 'files')).toEqual({
    name: 'files', disabled: false, blocked: { kind: 'environment', detail: 'devbox' },
  })
  expect(only({ command: 'npx', executor: 'local', environment_id: 'local' }, 'files')).toEqual({
    name: 'files', disabled: false, transport: 'stdio', command: 'npx', args: [], cwd: '',
  })
})

it.each([
  ['names neither a command nor a URL', {}, 'command'],
  // A project's file changes a user-level server with an entry of this form.
  ['holds settings alone', { enabled: false, disabledTools: ['write_file'] }, 'command'],
  ['holds a command of another type', { command: ['npx'] }, 'command'],
  ['holds a `transport` of another type', { transport: 5, command: 'npx' }, 'transport'],
])('blocks an entry that %s, naming the field', (_case, entry, detail) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'entry', detail } })
})

it.each(['sse', 'ws'])('blocks the transport %s, which the MCP manager does not connect', (transport) => {
  expect(only({ transport, url: DOCS_URL, command: 'npx' })).toEqual({
    name: 'docs', disabled: false, blocked: { kind: 'transport', detail: transport },
  })
})

it.each([
  ['no URL', { transport: 'http' }, 'url'],
  ['a URL of another type', { transport: 'http', url: ['x'] }, 'url'],
  ['a switch of another type', { url: DOCS_URL, enabled: 0 }, 'enabled'],
])('blocks a remote server with %s', (_case, entry, detail) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'entry', detail } })
})

it.each([['text', 'npx'], ['a list', ['npx']], ['null', null]])('blocks an entry that is %s', (_case, entry) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'entry', detail: 'mcpServers.docs' } })
})

it('reads no server from a file that holds none', () => {
  expect(kimiCodeAdapter.read('{}')).toEqual([])
  expect(kimiCodeAdapter.read('{"mcpServers":null}')).toEqual([])
  expect(kimiCodeAdapter.read('{"mcpServers":{}}')).toEqual([])
})

it.each([
  ['text that is not JSON', '{ "mcpServers": ', SyntaxError],
  ['a document that is a list', '[]', new TypeError('the document is not an object')],
  ['a document that is null', 'null', new TypeError('the document is not an object')],
  ['servers that are a list', '{"mcpServers":[]}', new TypeError('mcpServers is not an object')],
])('throws for %s', (_case, text, error) => {
  expect(() => kimiCodeAdapter.read(text)).toThrow(error)
})
