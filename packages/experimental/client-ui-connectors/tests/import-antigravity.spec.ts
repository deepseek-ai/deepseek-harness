/**
 * The Antigravity adapter locates the Antigravity `mcp_config.json` and reads its servers as the file states them, or
 * as entries that yield none.
 */
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { antigravityAdapter } from '../src/import/antigravity.ts'

const DOCS_URL = 'https://docs.example/mcp'
const WIKI_URL = 'https://wiki.example/mcp'
const HOME = resolve('/home/user')
const FILE = join('.gemini', 'config', 'mcp_config.json')

/** The servers of a file that holds the given entries. */
function servers(entries: Readonly<Record<string, unknown>>) {
  return antigravityAdapter.read(JSON.stringify({ mcpServers: entries }))
}

/** The one server of a file that holds a single entry. */
function only(entry: unknown, name = 'docs') {
  const found = servers({ [name]: entry })
  expect(found).toHaveLength(1)
  return found[0]
}

/** Where the adapter looks for the file when the process inherited the given variables. */
function located(inherited: Readonly<Record<string, string>>): string {
  return antigravityAdapter.locate(name => inherited[name], HOME)
}

it('locates `mcp_config.json` in `.gemini/config` under the directory `HOME` names, or else `USERPROFILE`, or else the home directory', () => {
  const named = resolve('/data/home')
  const profile = resolve('/data/profile')
  expect(located({ HOME: named, USERPROFILE: profile, CODEX_HOME: resolve('/data/codex') })).toBe(join(named, FILE))
  expect(located({ USERPROFILE: profile })).toBe(join(profile, FILE))
  expect(located({ HOME: ' \t', USERPROFILE: profile })).toBe(join(profile, FILE))
  expect(located({ HOME: '', USERPROFILE: ' ' })).toBe(join(HOME, FILE))
  expect(located({})).toBe(join(HOME, FILE))
})

it('reads a command with its arguments and working directory, and none of its environment or tool settings', () => {
  const server = only({
    command: 'npx', args: ['-y', 'server-filesystem', '/tmp'], cwd: '/work/app',
    env: { MODE: 'fast', API_TOKEN: 'literal-token' }, disabledTools: ['write_file'], timeoutSeconds: 60,
  }, 'files')
  expect(server).toEqual({
    name: 'files', disabled: false, transport: 'stdio', command: 'npx', args: ['-y', 'server-filesystem', '/tmp'], cwd: '/work/app',
  })
  expect(JSON.stringify(server)).not.toMatch(/literal-token|MODE|write_file/)
})

it.each([
  ['a `url`', { url: DOCS_URL }],
  ['a `serverUrl`', { serverUrl: DOCS_URL }],
  ['a `url` beside another `serverUrl`', { url: DOCS_URL, serverUrl: WIKI_URL }],
])('reads the URL of an entry with %s, and none of its headers or sign-in settings', (_case, entry) => {
  const server = only({
    ...entry, headers: { Authorization: 'Bearer abc123' }, oauth: { clientId: 'client-1', clientSecret: 's-live-secret' },
    authProviderType: 'google_credentials',
  })
  expect(server).toEqual({ name: 'docs', disabled: false, transport: 'streamable-http', url: DOCS_URL })
  expect(JSON.stringify(server)).not.toMatch(/abc123|live-secret|client-1|google_credentials/)
})

it('reads the entries in the file\'s order, and one that `disabled: true` switches off as disabled', () => {
  expect(servers({
    files: { command: 'files-mcp', disabled: true },
    docs: { serverUrl: DOCS_URL, disabled: true },
    wiki: { url: WIKI_URL, disabled: false },
  })).toEqual([
    { name: 'files', disabled: true, transport: 'stdio', command: 'files-mcp', args: [], cwd: '' },
    { name: 'docs', disabled: true, transport: 'streamable-http', url: DOCS_URL },
    { name: 'wiki', disabled: false, transport: 'streamable-http', url: WIKI_URL },
  ])
})

it('reads an entry with a command as a command, whatever URL it also holds', () => {
  expect(only({ command: 'npx', url: DOCS_URL, serverUrl: WIKI_URL })).toEqual({
    name: 'docs', disabled: false, transport: 'stdio', command: 'npx', args: [], cwd: '',
  })
})

it('returns an expression, and a name or URL the server form refuses, as the file writes it', () => {
  expect(only({ command: '${TOOLS}/bin/server', args: ['--root', '${ROOT}'], cwd: '${HOME}/work' }, 'two words')).toEqual({
    name: 'two words', disabled: false, transport: 'stdio', command: '${TOOLS}/bin/server', args: ['--root', '${ROOT}'], cwd: '${HOME}/work',
  })
  expect(only({ url: 'ftp://docs.example/mcp' })).toMatchObject({ transport: 'streamable-http', url: 'ftp://docs.example/mcp' })
})

it.each([
  ['arguments of another type', { command: 'npx', args: 'x' }, 'args'],
  ['arguments that are not all text', { command: 'npx', args: ['x', 5] }, 'args'],
  ['a working directory of another type', { command: 'npx', cwd: 5 }, 'cwd'],
  ['a switch of another type, which the entry reads before its arguments', { command: 'npx', disabled: 'yes', args: 5 }, 'disabled'],
])('blocks a command with %s', (_case, entry, detail) => {
  expect(only(entry, 'files')).toEqual({ name: 'files', disabled: false, blocked: { kind: 'entry', detail } })
})

it.each([
  ['names neither a command nor a URL', {}, 'command'],
  ['holds only a switch', { disabled: true }, 'command'],
  ['holds a command of another type', { command: ['npx'] }, 'command'],
  ['holds a command of another type beside a URL', { command: 5, url: DOCS_URL }, 'command'],
  ['holds a `url` of another type', { url: ['x'] }, 'url'],
  ['holds a `url` of another type beside a `serverUrl`', { url: 5, serverUrl: DOCS_URL }, 'url'],
  ['holds a `serverUrl` of another type', { serverUrl: 5 }, 'serverUrl'],
  ['holds a URL and a switch of another type', { url: DOCS_URL, disabled: 0 }, 'disabled'],
])('blocks an entry that %s, naming the field', (_case, entry, detail) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'entry', detail } })
})

it.each([['text', 'npx'], ['a list', ['npx']], ['null', null]])('blocks an entry that is %s', (_case, entry) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'entry', detail: 'mcpServers.docs' } })
})

it('reads no server from a file that is empty or holds none', () => {
  expect(antigravityAdapter.read('')).toEqual([])
  expect(antigravityAdapter.read(' \n\t')).toEqual([])
  expect(antigravityAdapter.read('{}')).toEqual([])
  expect(antigravityAdapter.read('{"plugins":{}}')).toEqual([])
  expect(antigravityAdapter.read('{"mcpServers":null}')).toEqual([])
  expect(antigravityAdapter.read('{"mcpServers":{}}')).toEqual([])
})

it.each([
  ['text that is not JSON', '{ "mcpServers": ', SyntaxError],
  ['a document that is a list', '[]', new TypeError('the document is not an object')],
  ['a document that is null', 'null', new TypeError('the document is not an object')],
  ['servers that are a list', '{"mcpServers":[]}', new TypeError('mcpServers is not an object')],
  ['servers that are text', '{"mcpServers":"x"}', new TypeError('mcpServers is not an object')],
])('throws for %s', (_case, text, error) => {
  expect(() => antigravityAdapter.read(text)).toThrow(error)
})
