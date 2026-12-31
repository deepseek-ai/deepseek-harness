/**
 * The Execution Host bundle as a profile composes it: the rows its patch inserts, applied as a bundle layer over a Host
 * that runs no execution-host plugin, with one concrete Host alias in the SSH configuration.
 */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context, FiberState } from '@deepseek-ai/cordis'
import Include, { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { createDetachedSession, registerScopedAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import * as SshConfigExecHost from '@deepseek-ai/dsh-exec-host-ssh-config'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ExecHostPolicy from '@deepseek-ai/dsh-exec-host-policy'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import ExecHostOptionService from '../src/index.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  name: string
  dependencies: Record<string, string>
  dsh: { bundle: { patch: string } }
}
const patches = parseEntryYaml(readFileSync(join(root, manifest.dsh.bundle.patch), 'utf8')) as PatchOptions[]
const rows = patches.flatMap(patch => patch.insert ?? [])

/** The plugin each row of the bundle patch names, as the Loader builtin that stands in for its installed package. */
const PLUGINS: Record<string, unknown> = {
  '@deepseek-ai/dsh-exec-host': ExecHostRegistry,
  '@deepseek-ai/dsh-exec-host-ssh-config': SshConfigExecHost,
  '@deepseek-ai/dsh-exec-host-policy': ExecHostPolicy,
  '@deepseek-ai/dsh-client-ui-exec-host': ExecHostOptionService,
}

let context: Context | undefined
let directory: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  directory = undefined
})

/**
 * Boot the Host services a Web profile provides, then apply the bundle patch over them as a profile layer. A second
 * layer points SSH discovery at a temporary configuration, as an operator's profile patch would.
 * @returns the root context, the Include entry id of the profile, and the Session's local directory.
 */
async function boot(): Promise<{ ctx: Context; profile: string; local: string }> {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-exec-host-bundle-')))
  const local = join(directory, 'project')
  await mkdir(local)
  const sshConfig = join(directory, 'ssh_config')
  await writeFile(sshConfig, 'Host dev\n  HostName dev.example\nHost *.wild\n  User nobody\n')
  const file = join(directory, 'cordis.yml')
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
  ].join('\n') + '\n')
  const layer: PatchOptions[] = patches.map(patch => ({
    ...patch,
    ...patch.insert === undefined ? {} : { insert: patch.insert.map(row => ({ ...row, name: `cordis:${row.name}` })) },
  }))
  const operator: PatchOptions = {
    id: 'exec-host-ssh-config',
    config: { file: sshConfig, ssh: { ssh: ['/nonexistent/configured-ssh'] } },
  }
  // The bundle's own value is a Loader expression over the Harness home, which this Host does not provide.
  const store: PatchOptions = { id: 'client-ui-exec-host', config: { workspaces: join(directory, 'workspaces') } }
  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(directory).href + '/'
  await ctx.use(Loader)
  ctx.loader.builtins.include = Include
  Object.assign(ctx.loader.builtins, {
    'session-data': PersistedSessionDataService, 'session-projection': SessionProjectionRegistry, 'system-prompt': SystemPrompt, tools: ToolRuntime,
    agent: AgentRegistry,
    'tool-registry-native': NativeRoot, 'fs-local': LocalFileSystem, 'working-directory': WorkingDirectory,
    subprocess: LocalSubprocess, sandbox: LocalSandbox, 'sandbox-policy': SandboxPolicy,
  })
  for (const [name, plugin] of Object.entries(PLUGINS)) ctx.loader.builtins[name] = plugin
  const profile = await ctx.loader.create({
    name: 'cordis:include', config: { path: pathToFileURL(file).href, patches: [...layer, operator, store] },
  })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber
  return { ctx, profile, local }
}

describe('Execution Host bundle', () => {
  it('inserts the registry, SSH discovery, tool routing and this package, each a runtime dependency', () => {
    expect(patches.map(patch => Object.keys(patch))).toEqual([['insert']])
    expect(rows.map(row => [row.id, row.name])).toEqual([
      ['exec-host', '@deepseek-ai/dsh-exec-host'],
      ['exec-host-ssh-config', '@deepseek-ai/dsh-exec-host-ssh-config'],
      ['exec-host-policy', '@deepseek-ai/dsh-exec-host-policy'],
      ['client-ui-exec-host', '@deepseek-ai/dsh-client-ui-exec-host'],
    ])
    // exec-host-policy runs in its default switch style, and discovery reads the user's own SSH configuration.
    // This package's row names the directory of its remote workspaces, which the Loader resolves in the Harness home.
    const configured = rows.filter(row => row.config !== undefined || row.disabled !== undefined)
    expect(configured.map(row => row.id)).toEqual(['client-ui-exec-host'])
    expect(configured[0]?.config).toHaveProperty('workspaces')
    for (const row of rows) {
      if (row.name !== manifest.name) expect(manifest.dependencies).toHaveProperty(row.name)
    }
    // Discovery starts each alias through the single-destination SSH provider as a child plugin, so the bundle
    // installs that package without a row of its own.
    expect(manifest.dependencies).toHaveProperty('@deepseek-ai/dsh-exec-host-ssh')
  })

  it('lists each concrete SSH Host alias for a workspace, offers no change_host to an Agent with one machine, and unloads with the profile', async () => {
    const { ctx, profile } = await boot()
    expect(ctx.execHosts.list()).toEqual([{ handle: 'ssh-dev', displayName: 'dev' }])

    const session = await createDetachedSession(ctx, { id: brandString<SessionId>('exec-host-bundle') })
    // A Session may use one machine, here the local one, so its Agent's model has no host to switch to.
    const agent = await registerScopedAgent(ctx, session)
    expect(ctx.execHostPolicy.canSwitchHosts(session)).toBe(false)
    expect(ctx.tools.getAll(agent).map(tool => tool.name)).not.toContain('change_host')
    const lists = ctx.execHostOption.watchHosts(AbortSignal.timeout(5_000))[Symbol.asyncIterator]()
    await expect(lists.next()).resolves.toEqual({ done: false, value: [{ handle: 'ssh-dev', displayName: 'dev' }] })
    await lists.return?.()
    // Browsing the alias goes through the registry and the SSH provider, which starts the configured ssh.
    const listing = ctx.execHostOption.listDirectories('ssh-dev', undefined, AbortSignal.timeout(20_000))
    await expect(listing).rejects.toThrow('/nonexistent/configured-ssh')
    await expect(listing).rejects.toMatchObject({
      code: 'execHostOption/unavailable', details: { host: 'ssh-dev', reason: 'sshDependencyMissing' },
    })

    const fiber = ctx.loader.resolve(profile).fiber!
    ctx.loader.remove(profile)
    expect(await fiber.settle()).toEqual({ state: FiberState.DISPOSED })
    for (const service of ['execHosts', 'execHostPolicy', 'execHostOption'] as const) expect(ctx.get(service)).toBeUndefined()
  }, 30_000)
})
