/**
 * The ZCode adapter locates the ZCode `config.json` and reads its servers as the file states them, or as entries that
 * yield none.
 */
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { zcodeAdapter } from '../src/import/zcode.ts'

const DOCS_URL = 'https://docs.example/mcp'
const WIKI_URL = 'https://wiki.example/mcp'
const HOME = resolve('/home/user')

/** The servers of a file that holds the given entries. */
function servers(entries: Readonly<Record<string, unknown>>) {
  return zcodeAdapter.read(JSON.stringify({ mcp: { servers: entries } }))
}

/** The one server of a file that holds a single entry. */
function only(entry: unknown, name = 'docs') {
  const found = servers({ [name]: entry })
  expect(found).toHaveLength(1)
  return found[0]
}

/** Where the adapter looks for the file when the process inherited the given variables. */
function located(inherited: Readonly<Record<string, string>>): string {
  return zcodeAdapter.locate(name => inherited[name], HOME)
}

it('locates `config.json` in `.zcode/cli` under the directory `HOME` names, or else `USERPROFILE`, or else the home directory', () => {
  const named = resolve('/data/home')
  const profile = resolve('/data/profile')
  expect(located({ HOME: named, USERPROFILE: profile, CODEX_HOME: resolve('/data/codex') })).toBe(join(named, '.zcode', 'cli', 'config.json'))
  expect(located({ USERPROFILE: profile })).toBe(join(profile, '.zcode', 'cli', 'config.json'))
  expect(located({ HOME: ' \t', USERPROFILE: profile })).toBe(join(profile, '.zcode', 'cli', 'config.json'))
  expect(located({ HOME: '', USERPROFILE: ' ' })).toBe(join(HOME, '.zcode', 'cli', 'config.json'))
  expect(located({})).toBe(join(HOME, '.zcode', 'cli', 'config.json'))
})

it('reads a command with its arguments and working directory, and none of its environment or timeout', () => {
  const server = only({
    type: 'stdio', command: 'npx', args: ['-y', 'server-filesystem', '/tmp'], cwd: '/work/app',
    env: { MODE: 'fast', API_TOKEN: 'literal-token' }, environment: { REGION: 'east' }, timeoutMs: 60_000, protocolVersion: '2025-06-18',
  }, 'files')
  expect(server).toEqual({
    name: 'files', disabled: false, transport: 'stdio', command: 'npx', args: ['-y', 'server-filesystem', '/tmp'], cwd: '/work/app',
  })
  expect(JSON.stringify(server)).not.toMatch(/literal-token|MODE|REGION/)
})

it.each([
  ['the type `http`', { type: 'http', url: DOCS_URL }],
  ['the type `remote`', { type: 'remote', url: DOCS_URL }],
  ['the type `streamableHttp`', { type: 'streamableHttp', url: DOCS_URL }],
  ['a URL and no type', { url: DOCS_URL }],
])('reads the URL of an entry with %s, and none of its headers or OAuth settings', (_case, entry) => {
  const server = only({
    ...entry, headers: { Authorization: 'Bearer abc123' }, http_headers: { 'X-Key': 'k-live-secret' }, oauth: { clientId: 'client-1' },
  })
  expect(server).toEqual({ name: 'docs', disabled: false, transport: 'streamable-http', url: DOCS_URL })
  expect(JSON.stringify(server)).not.toMatch(/abc123|live-secret|client-1/)
})

it('reads the entries in the file\'s order, and one that `enabled: false` or `enable: false` switches off as disabled', () => {
  expect(servers({
    files: { command: 'files-mcp', enabled: false },
    docs: { type: 'http', url: DOCS_URL, enable: false },
    wiki: { url: WIKI_URL, enabled: true, enable: true },
  })).toEqual([
    { name: 'files', disabled: true, transport: 'stdio', command: 'files-mcp', args: [], cwd: '' },
    { name: 'docs', disabled: true, transport: 'streamable-http', url: DOCS_URL },
    { name: 'wiki', disabled: false, transport: 'streamable-http', url: WIKI_URL },
  ])
})

it('reads an entry by its `type`, and without one by its command before its URL', () => {
  expect(only({ type: 'http', url: DOCS_URL, command: 'npx' })).toMatchObject({ transport: 'streamable-http', url: DOCS_URL })
  expect(only({ type: 'stdio', command: 'npx', url: DOCS_URL })).toMatchObject({ transport: 'stdio', command: 'npx' })
  expect(only({ command: 'npx', url: DOCS_URL })).toMatchObject({ transport: 'stdio', command: 'npx' })
})

it('returns an expression, and a name or URL the server form refuses, as the file writes it', () => {
  expect(only({ command: '${TOOLS}/bin/server', args: ['--root', '${ROOT}'], cwd: '${HOME}/work' }, 'two words')).toEqual({
    name: 'two words', disabled: false, transport: 'stdio', command: '${TOOLS}/bin/server', args: ['--root', '${ROOT}'], cwd: '${HOME}/work',
  })
  expect(only({ url: 'ftp://docs.example/mcp' })).toMatchObject({ transport: 'streamable-http', url: 'ftp://docs.example/mcp' })
})

it.each([
  ['no command', { type: 'stdio', url: DOCS_URL }, 'command'],
  ['a command of another type', { type: 'stdio', command: ['npx'] }, 'command'],
  ['arguments of another type', { command: 'npx', args: 'x' }, 'args'],
  ['arguments that are not all text', { command: 'npx', args: ['x', 5] }, 'args'],
  ['a working directory of another type', { command: 'npx', cwd: 5 }, 'cwd'],
  ['a switch of another type, which the entry reads before its arguments', { command: 'npx', enabled: 'no', args: 5 }, 'enabled'],
  ['an older switch of another type', { command: 'npx', enable: 0 }, 'enable'],
])('blocks a command with %s', (_case, entry, detail) => {
  expect(only(entry, 'files')).toEqual({ name: 'files', disabled: false, blocked: { kind: 'entry', detail } })
})

it.each([
  ['names neither a command nor a URL', {}, 'command'],
  ['holds a command of another type', { command: ['npx'] }, 'command'],
  ['holds a switch of another type and neither a command nor a URL', { enabled: 'no' }, 'enabled'],
])('blocks an entry that %s, naming the field', (_case, entry, detail) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'entry', detail } })
})

it.each(['sse', 'ws', 'local'])('blocks the type %s, which is neither a command nor a streamable HTTP server', (type) => {
  expect(only({ type, url: DOCS_URL, command: 'npx' })).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'transport', detail: type } })
})

it.each([
  ['no URL', { type: 'http' }, 'url'],
  ['a URL of another type', { type: 'remote', url: ['x'] }, 'url'],
  ['a switch of another type', { url: DOCS_URL, enabled: 0 }, 'enabled'],
])('blocks a remote server with %s', (_case, entry, detail) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'entry', detail } })
})

it.each([['text', 'npx'], ['a list', ['npx']], ['null', null]])('blocks an entry that is %s', (_case, entry) => {
  expect(only(entry)).toEqual({ name: 'docs', disabled: false, blocked: { kind: 'entry', detail: 'mcp.servers.docs' } })
})

it('reads no server from a file that holds none', () => {
  expect(zcodeAdapter.read('{}')).toEqual([])
  expect(zcodeAdapter.read('{"plugins":{"enabled":[]}}')).toEqual([])
  expect(zcodeAdapter.read('{"mcp":null}')).toEqual([])
  expect(zcodeAdapter.read('{"mcp":{"servers":null}}')).toEqual([])
  expect(zcodeAdapter.read('{"mcp":{"servers":{}}}')).toEqual([])
})

it.each([
  ['text that is not JSON', '{ "mcp": ', SyntaxError],
  ['a document that is a list', '[]', new TypeError('the document is not an object')],
  ['a document that is null', 'null', new TypeError('the document is not an object')],
  ['an `mcp` that is a list', '{"mcp":[]}', new TypeError('mcp is not an object')],
  ['servers that are text', '{"mcp":{"servers":"x"}}', new TypeError('servers is not an object')],
])('throws for %s', (_case, text, error) => {
  expect(() => zcodeAdapter.read(text)).toThrow(error)
})
