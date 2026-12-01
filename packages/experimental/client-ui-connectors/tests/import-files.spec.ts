/**
 * `importFiles` locates each tool's user-level configuration file, `readSource` reads the servers one file holds, and
 * `directoriesAmong` finds the directories among paths.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { directoriesAmong, importFiles, readSource } from '../src/import.ts'

const HOME = resolve('/home/user')

/** A directory of the running test's own, removed when the test ends. */
async function scratch(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-import-files-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

it.each([
  ['unset', undefined],
  ['empty', ''],
  ['blank', ' \t'],
])('locates each tool\'s file under the home directory when its variable is %s', (_case, value) => {
  expect(importFiles(value, value, HOME)).toEqual([
    { kind: 'codex', path: join(HOME, '.codex', 'config.toml') },
    { kind: 'claude-code', path: join(HOME, '.claude.json') },
  ])
})

it('locates each tool\'s file in the directory its variable names, as the variable holds it', () => {
  const codex = resolve('/data/codex home ')
  const claude = resolve('/data/claude')
  expect(importFiles(codex, claude, HOME)).toEqual([
    { kind: 'codex', path: join(codex, 'config.toml') },
    { kind: 'claude-code', path: join(claude, '.claude.json') },
  ])
})

it('resolves a relative directory against the working directory', () => {
  expect(importFiles('tools/codex', 'tools/claude', HOME)).toEqual([
    { kind: 'codex', path: resolve('tools/codex', 'config.toml') },
    { kind: 'claude-code', path: resolve('tools/claude', '.claude.json') },
  ])
})

it('reads the servers a Codex file and a Claude Code file hold', async () => {
  const root = await scratch()
  const codex = join(root, 'config.toml')
  const claude = join(root, '.claude.json')
  await writeFile(codex, '[mcp_servers.files]\ncommand = "npx"\n')
  await writeFile(claude, JSON.stringify({ mcpServers: { docs: { type: 'http', url: 'https://docs.example/mcp' } } }))
  expect(await readSource({ kind: 'codex', path: codex })).toMatchObject({
    state: 'read', servers: [{ name: 'files', draft: { transport: 'stdio', command: 'npx' } }],
  })
  expect(await readSource({ kind: 'claude-code', path: claude })).toMatchObject({
    state: 'read', servers: [{ name: 'docs', draft: { transport: 'streamable-http', url: 'https://docs.example/mcp' } }],
  })
})

it('reports a file that does not exist as missing', async () => {
  const root = await scratch()
  expect(await readSource({ kind: 'codex', path: join(root, 'config.toml') })).toStrictEqual({ state: 'missing' })
  expect(await readSource({ kind: 'claude-code', path: join(root, 'gone', '.claude.json') })).toStrictEqual({ state: 'missing' })
})

it('reports a path the file system refuses to read as unreadable, with the failure', async () => {
  const root = await scratch()
  const path = join(root, 'config.toml')
  await mkdir(path)
  const reading = await readSource({ kind: 'codex', path })
  expect(reading).toMatchObject({ state: 'unreadable', reason: 'access' })
  expect(reading).toHaveProperty('error.code', 'EISDIR')
})

it.each([
  ['a Codex file that is not TOML', 'codex', '[mcp_servers.files]\nbearer_token = "sk-live-secret\n'],
  ['a Codex file whose servers are not a table', 'codex', 'mcp_servers = "sk-live-secret"'],
  ['a Claude Code file that is not JSON', 'claude-code', '{"mcpServers":{"files":{"env":{"API_KEY":"sk-live-secret"'],
  ['a Claude Code file whose servers are not an object', 'claude-code', '{"mcpServers":["sk-live-secret"]}'],
] as const)('reports %s as unreadable, without the parser\'s message', async (_case, kind, text) => {
  const root = await scratch()
  const path = join(root, 'file')
  await writeFile(path, text)
  expect(await readSource({ kind, path })).toStrictEqual({ state: 'unreadable', reason: 'syntax' })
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
