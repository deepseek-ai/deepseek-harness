/**
 * A remote workspace through the Execution Host bundle as a profile composes it. The bundle's rows are applied as a
 * profile layer over a Host with file tools, beside one execution host whose daemon runs in its own process and
 * directory. A folder on that host becomes a workspace directory, and a Session created in that directory runs its
 * tool calls on the host while the directory itself stays empty.
 */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include, { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { createDetachedSession, registerScopedAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import * as LocalExecHost from '@deepseek-ai/dsh-exec-host-local'
import * as ExecHostPolicy from '@deepseek-ai/dsh-exec-host-policy'
import * as SshConfigExecHost from '@deepseek-ai/dsh-exec-host-ssh-config'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import ExecHostOptionService from '../src/index.ts'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { dsh: { bundle: { patch: string } } }
const patches = parseEntryYaml(readFileSync(join(packageRoot, manifest.dsh.bundle.patch), 'utf8')) as PatchOptions[]
const daemon = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-exec-host/src/daemon-entry.ts'))

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/**
 * Boot a Host with file tools, then apply the bundle patch as a profile layer. A second layer registers the `build`
 * execution host, a local daemon in `remote`, points SSH discovery at an empty configuration, and keeps the remote
 * workspaces in `store`, as an operator's profile patch would. `local` and `remote` hold a `note.txt` of their own.
 * @returns the root context, the Sessions' default local directory, the host's directory, and the store.
 */
async function boot(): Promise<{ ctx: Context; local: string; remote: string; store: string }> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-exec-host-workspace-loader-')))
  const local = join(root, 'local')
  const remote = join(root, 'remote')
  for (const [directory, label] of [[local, 'local'], [remote, 'remote']] as const) {
    await mkdir(directory)
    await writeFile(join(directory, 'note.txt'), `${label} note\n`)
  }
  const store = join(root, 'store')
  const sshConfig = join(root, 'ssh_config')
  await writeFile(sshConfig, '')
  const file = join(root, 'cordis.yml')
  await writeFile(file, [
    '- name: cordis:session-data',
    '- name: cordis:session-projection',
    '- name: cordis:system-prompt', '  config:', "    personaPrefix: ''",
    '- name: cordis:tools',
    '- name: cordis:agent',
    '- name: cordis:tool-registry-native',
    '- name: cordis:fs-local', '  config:', `    cwd: ${JSON.stringify(local)}`,
    '- name: cordis:working-directory', '  config:', `    defaultDirectory: ${JSON.stringify(local)}`,
    '- name: cordis:subprocess', '- name: cordis:sandbox',
    '- name: cordis:sandbox-policy', '  config:', '    mode: danger-full-access',
    '- name: cordis:tool-fs',
  ].join('\n') + '\n')
  const layer: PatchOptions[] = patches.map(patch => ({
    ...patch,
    ...patch.insert === undefined ? {} : { insert: patch.insert.map(row => ({ ...row, name: `cordis:${row.name}` })) },
  }))
  const operator: PatchOptions[] = [
    { id: 'exec-host-ssh-config', config: { file: sshConfig } },
    { id: 'client-ui-exec-host', config: { workspaces: store } },
    { insert: [{ id: 'exec-host-local', name: 'cordis:exec-host-local', config: { handle: 'build', displayName: 'Build box', cwd: remote, daemon } }] },
  ]
  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  Object.assign(ctx.loader.builtins, {
    'session-data': PersistedSessionDataService, 'session-projection': SessionProjectionRegistry, 'system-prompt': SystemPrompt,
    tools: ToolRuntime, agent: AgentRegistry, 'tool-registry-native': NativeRoot, 'fs-local': LocalFileSystem,
    'working-directory': WorkingDirectory, subprocess: LocalSubprocess, sandbox: LocalSandbox, 'sandbox-policy': SandboxPolicy,
    'tool-fs': ToolFs, 'exec-host-local': LocalExecHost,
    '@deepseek-ai/dsh-exec-host': ExecHostRegistry,
    '@deepseek-ai/dsh-exec-host-ssh-config': SshConfigExecHost,
    '@deepseek-ai/dsh-exec-host-policy': ExecHostPolicy,
    '@deepseek-ai/dsh-client-ui-exec-host': ExecHostOptionService,
  })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(file).href, patches: [...layer, ...operator] } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  return { ctx, local, remote, store }
}

/**
 * Create a Session in one directory and register its Agent, as creating a Session of a workspace does.
 * @param cwd - the workspace's directory, which the Session's header records.
 */
async function startSession(ctx: Context, name: string, cwd: string): Promise<Agent> {
  const id = brandString<SessionId>(name)
  return await registerScopedAgent(ctx, await createDetachedSession(ctx, { id, meta: { cwd } }))
}

let nextCall = 0

/** Run one model call through the selected tool root, as the Agent loop does. */
async function run(ctx: Context, owner: Agent, name: string, args: Record<string, unknown>) {
  const { results } = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId(`call-${++nextCall}`), name, arguments: JSON.stringify(args) }],
    signal: new AbortController().signal, agent: owner,
  })
  const result = results[0]!.result
  return { isError: result.isError, text: result.content.map(block => block.type === 'text' ? block.text : '').join('') }
}

describe('remote workspace through the Execution Host bundle', () => {
  it('runs the tool calls of a Session created in the workspace directory on the workspace\'s host', async () => {
    const { ctx, local, remote, store } = await boot()
    const hosts = ctx.execHostOption.watchHosts(AbortSignal.timeout(20_000))[Symbol.asyncIterator]()
    await expect(hosts.next()).resolves.toEqual({ done: false, value: [{ handle: 'build', displayName: 'Build box' }] })
    await hosts.return?.()

    const { path } = await ctx.execHostOption.createWorkspace('build', remote, AbortSignal.timeout(20_000))
    expect(path.startsWith(join(await realpath(store), '/'))).toBe(true)
    const owner = await startSession(ctx, 'remote-workspace-session', path)
    expect(ctx.execHostPolicy.allowedHosts(owner.session)).toEqual([{ kind: 'exec-host', id: 'build', cwd: remote }])
    expect(ctx.workingDirectory.host(owner.session)).toEqual({ id: 'build', cwd: remote })

    // Relative paths resolve in the host's directory: the same name reads the host's file, and a write lands there.
    const read = await run(ctx, owner, 'read', { file_path: 'note.txt' })
    expect(read).toMatchObject({ isError: false, text: expect.stringContaining('remote note') as string })
    const written = await run(ctx, owner, 'write', { file_path: 'made.txt', content: 'made on the host\n' })
    expect(written.isError).toBe(false)
    await expect(readFile(join(remote, 'made.txt'), 'utf8')).resolves.toBe('made on the host\n')
    // The workspace directory on this machine is only a name for the host's directory.
    await expect(readdir(path)).resolves.toEqual([])

    // A Session of a local directory keeps running on this machine.
    const other = await startSession(ctx, 'local-workspace-session', local)
    expect(ctx.execHostPolicy.allowedHosts(other.session)).toEqual([{ kind: 'local' }])
    const localRead = await run(ctx, other, 'read', { file_path: 'note.txt' })
    expect(localRead).toMatchObject({ isError: false, text: expect.stringContaining('local note') as string })
  }, 60_000)
})
