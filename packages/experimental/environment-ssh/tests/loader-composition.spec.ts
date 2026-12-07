import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { format } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {  } from '@deepseek-ai/dsh-environment'
import { daemonSourceHook } from '@deepseek-ai/dsh-environment-local/src/launch.ts'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import EnvironmentRegistry from '@deepseek-ai/dsh-environment'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as SshTransport from '../src/index.ts'
import { SshHostKeyUntrustedError } from '../src/index.ts'
import * as Bootstrap from '../src/bootstrap.ts'
import { gzipTar, integrityOf, serve } from './fixtures/tarball.ts'

/** The pinned release these tests install from; it has no build until a test adds one for this host. */
const ripgrep = vi.hoisted(() => ({ version: '9.9.9-test', builds: {} as Record<string, { integrity: string; sha256: string }> }))
vi.mock('../src/ripgrep.ts', async importOriginal => ({ ...await importOriginal<typeof import('../src/ripgrep.ts')>(), RIPGREP_RELEASE: ripgrep }))

const node = process.execPath
const fake = fileURLToPath(new URL('fixtures/fake-openssh.ts', import.meta.url))
const sourceEntry = fileURLToPath(new URL('../../environment/src/daemon-entry.ts', import.meta.url))
const metadata = { version: '1.0.0-test-source', protocol: { major: 1, minor: 0 }, capabilities: [], node: '^24.22.3 || >=26.13.1' }
// A source daemon imports the tsx hook first, so its workspace imports resolve to `src/` without a built `lib/`.
const hook = daemonSourceHook(sourceEntry)
const source = `// dsh-environment-daemon ${JSON.stringify(metadata)}\n`
  + `${hook === undefined ? '' : `await import(${JSON.stringify(hook)})\n`}await import(${JSON.stringify(pathToFileURL(sourceEntry).href)})\n`
const bundle = { source, ...metadata, digest: createHash('sha256').update(source).digest('hex') }
beforeEach(() => { vi.spyOn(Bootstrap, 'loadDaemon').mockResolvedValue(bundle) })
const keyBase64 = randomBytes(32).toString('base64')
const fingerprint = `SHA256:${createHash('sha256').update(Buffer.from(keyBase64, 'base64')).digest('base64').replace(/=+$/, '')}`
let context: Context | undefined
let root: string | undefined

const servers: Server[] = []

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  vi.restoreAllMocks()
  ripgrep.builds = {}
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
}, 30_000)

interface Setup {
  readonly state?: Record<string, unknown>
  readonly config?: Record<string, unknown>
  readonly userKnownHosts?: string
}

async function boot(setup: Setup = {}): Promise<{ ctx: Context; knownHosts: string }> {
  root ??= await realpath(await mkdtemp(join(tmpdir(), 'dsh-rx-ssh-')))
  const statePath = join(root, 'state.json')
  const userKnownHosts = join(root, 'user_known_hosts')
  const knownHosts = join(root, 'dsh', 'known_hosts')
  await writeFile(statePath, JSON.stringify({ hostname: 'box.example', port: '22', userKnownHosts, keyType: 'ssh-ed25519', keyBase64, ...setup.state }))
  if (setup.userKnownHosts !== undefined) await writeFile(userKnownHosts, setup.userKnownHosts)
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-subprocess-local', LocalSubprocessRuntime],
    ['@deepseek-ai/dsh-sandbox-local', LocalSandbox],
    ['@deepseek-ai/dsh-sandbox-policy', SandboxPolicyService],
    ['@deepseek-ai/dsh-environment', EnvironmentRegistry],
    ['@deepseek-ai/dsh-environment-ssh', SshTransport],
  ])
  const transport = {
    handle: 'box', host: 'box', daemonPath: join(root, "remote directory's", 'daemon.mjs'), node, knownHostsFile: knownHosts,
    ssh: [node, fake, 'ssh', statePath], sshKeygen: [node, fake, 'keygen', statePath],
    ...setup.config,
  }
  const lines = [...modules.keys()].flatMap(name => [
    `- name: 'cordis:${name}'`,
    ...name === '@deepseek-ai/dsh-sandbox-policy' ? ['  config:', '    mode: danger-full-access'] : [],
    ...name === '@deepseek-ai/dsh-environment-ssh' ? ['  config:', `    ${JSON.stringify(transport)}`] : [],
  ])
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, lines.join('\n') + '\n')
  context = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  for (const [specifier, plugin] of modules) context.loader.builtins[specifier] = plugin
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  return { ctx: context, knownHosts }
}

const daemonPid = (ctx: Context, confirm?: () => Promise<boolean>) => ctx.environments.define(
  async (nodePath: string, env) => (await env.exec([nodePath, '-e', 'process.stdout.write(String(process.ppid))'])).stdout,
  { result: z.string() },
)(ctx.environments.handle('box'), node, { signal: new AbortController().signal, ...confirm === undefined ? {} : { confirm } })

describe('SSH transport through real Loader composition', () => {
  it('reuses a direct SSH execution process and starts a fresh one after the host reconnects', async () => {
    const config = { hostKeys: [fingerprint] }
    const { ctx, knownHosts } = await boot({ config })
    const processId = await daemonPid(ctx)
    expect(await readFile(join(root!, "remote directory's", 'daemon.mjs'), 'utf8')).toBe(source)
    expect(await daemonPid(ctx)).toBe(processId)
    expect(await readFile(knownHosts, 'utf8')).toBe(`box.example ssh-ed25519 ${keyBase64}\n`)
    await context!.fiber.dispose()
    context = undefined
    expect(() => process.kill(Number(processId), 0)).toThrow()
    const again = await boot({ config })
    expect(await daemonPid(again.ctx)).not.toBe(processId)
  })

  it('launches a reused compatible daemon from another release using its verified digest', async () => {
    const { ctx } = await boot({ config: { hostKeys: [fingerprint] } })
    const olderMetadata = { ...metadata, version: '0.9.0-test-source' }
    const olderSource = `// dsh-environment-daemon ${JSON.stringify(olderMetadata)}\n`
      + `${hook === undefined ? '' : `await import(${JSON.stringify(hook)})\n`}await import(${JSON.stringify(pathToFileURL(sourceEntry).href)})\n`
    const daemonDir = join(root!, "remote directory's")
    const daemonFile = join(daemonDir, 'daemon.mjs')
    await mkdir(daemonDir, { recursive: true })
    await writeFile(daemonFile, olderSource)
    await expect(daemonPid(ctx)).resolves.toMatch(/^\d+$/)
    expect(await readFile(daemonFile, 'utf8')).toBe(olderSource)
  })

  it('derives a provider handle and admits an explicit display name', async () => {
    const { ctx } = await boot({ config: { handle: undefined, displayName: 'Build host' } })
    expect(ctx.environments.list()).toEqual([{ handle: 'ssh-box', displayName: 'Build host' }])
  })

  it('asks a person to trust an unknown host key and records it only when they agree', async () => {
    const { ctx, knownHosts } = await boot()
    const untrusted = daemonPid(ctx)
    await expect(untrusted).rejects.toBeInstanceOf(SshHostKeyUntrustedError)
    await expect(untrusted).rejects.toThrow(`SSH host key of box.example is not trusted. After verifying it on the host, add its fingerprint to hostKeys:\nED25519 ${fingerprint}`)
    const questions: unknown[] = []
    const declined = daemonPid(ctx, async (...question) => { questions.push(...question); return false })
    await expect(declined).rejects.toBeInstanceOf(SshHostKeyUntrustedError)
    expect(existsSync(knownHosts)).toBe(false)
    await expect(daemonPid(ctx, async () => true)).resolves.toMatch(/^\d+$/)
    expect(questions).toEqual([{
      hostname: 'box.example',
      port: 22,
      keys: [{ type: 'ED25519', fingerprint }],
      detail: `Trust the SSH host key of box.example? Compare with \`ssh-keygen -lf\` of the host's /etc/ssh/ssh_host_*_key.pub:\nED25519 ${fingerprint}`,
    }])
    expect(await readFile(knownHosts, 'utf8')).toBe(`box.example ssh-ed25519 ${keyBase64}\n`)
  })

  it('uses keys the user already trusts without fetching, under the alias OpenSSH records and a home-relative file', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-rx-ssh-')))
    vi.stubEnv('HOME', root)
    try {
      const { ctx } = await boot({
        state: { port: '2222', alias: 'box-alias', unreachable: true, userKnownHosts: '~/user_known_hosts' },
        userKnownHosts: `box-alias ssh-ed25519 ${keyBase64}\n`,
      })
      await expect(daemonPid(ctx)).resolves.toMatch(/^\d+$/)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('records scanned keys under the bracketed host and port name', async () => {
    const { ctx, knownHosts } = await boot({ state: { port: '2222' }, config: { hostKeys: [fingerprint] } })
    await expect(daemonPid(ctx)).resolves.toMatch(/^\d+$/)
    expect(await readFile(knownHosts, 'utf8')).toBe(`[box.example]:2222 ssh-ed25519 ${keyBase64}\n`)
  })

  it('falls back to the destination name and port 22 and records keys in the DSH state directory by default', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-rx-ssh-home-')))
    const home = root
    vi.stubEnv('DSH_HOME', home)
    try {
      root = undefined
      const { ctx } = await boot({ state: { minimalConfig: true, hostname: 'box' }, config: { hostKeys: [fingerprint], knownHostsFile: undefined } })
      await expect(daemonPid(ctx)).resolves.toMatch(/^\d+$/)
      expect(await readFile(join(home, 'state', 'environment-ssh', 'known_hosts'), 'utf8')).toBe(`box ssh-ed25519 ${keyBase64}\n`)
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  })

  it('leaves a changed host key to the strict check, which refuses the connection before any run', async () => {
    const { ctx } = await boot({ userKnownHosts: `box.example ssh-ed25519 ${randomBytes(32).toString('base64')}\n` })
    const refused = daemonPid(ctx, async () => true)
    await expect(refused).rejects.toThrow('REMOTE HOST IDENTIFICATION HAS CHANGED')
    await expect(refused).rejects.toEqual(expect.objectContaining({ code: 'ENVIRONMENT_SSH_BOOTSTRAP_FAILED' }))
  })

  it('reports OpenSSH configuration, scanning, fingerprint and output-size failures', async () => {
    for (const [state, config, message] of [
      [{ failConfig: true }, {}, 'ssh -G box failed: ssh: Could not resolve hostname box'],
      [{ unreachable: true }, {}, 'ssh could not fetch the host key of box: ssh: connect to host box.example port 22: Connection refused'],
      [{ keygenFails: true }, {}, 'ssh-keygen could not fingerprint a key of box.example: (stdin) is not a public key file.'],
      [{ configPadding: 100 }, { maxOutputBytes: 1024 }, 'printed more than 1024 bytes'],
    ] as const) {
      if (context !== undefined) await context.fiber.dispose()
      if (root !== undefined) await rm(root, { recursive: true, force: true })
      root = undefined
      const { ctx } = await boot({ state, config })
      await expect(daemonPid(ctx)).rejects.toThrow(message)
    }
  })

  it('reports missing local and remote prerequisites before admitting a run', async () => {
    for (const config of [
      { ssh: ['/nonexistent/ssh'], code: 'ENVIRONMENT_SSH_DEPENDENCY_MISSING' },
      { sshKeygen: ['/nonexistent/ssh-keygen'], code: 'ENVIRONMENT_SSH_DEPENDENCY_MISSING' },
      { node: '/nonexistent/remote-node', code: 'ENVIRONMENT_SSH_NODE_NOT_FOUND' },
    ]) {
      const { code, ...settings } = config
      if (context !== undefined) await context.fiber.dispose()
      const { ctx } = await boot({ config: { ...settings, hostKeys: [fingerprint] } })
      await expect(daemonPid(ctx)).rejects.toMatchObject({ code })
    }
  })

  it('stops connecting after a daemon it cannot upgrade, reporting that outcome on every later run', async () => {
    const { ctx } = await boot({ config: { hostKeys: [fingerprint] } })
    const refusal = new Bootstrap.SshEnvironmentError(
      'ENVIRONMENT_DAEMON_UPGRADE_REQUIRED',
      'The execution daemon on box at /remote/daemon.mjs speaks version 1.0.0 protocol 1.0; this Harness speaks version 2.0.0 protocol 2.0.',
    )
    const bootstrap = vi.spyOn(Bootstrap, 'bootstrapDaemon').mockRejectedValueOnce(refusal)
    await expect(daemonPid(ctx)).rejects.toBe(refusal)
    // The second run fails before any SSH command, with the report the first one produced.
    await expect(daemonPid(ctx)).rejects.toBe(refusal)
    expect(bootstrap).toHaveBeenCalledTimes(1)
  })

  it('installs ripgrep beside the daemon and starts the daemon with it', async () => {
    const executable = Buffer.from('#!/bin/sh\necho "rg $*"\n')
    const tarball = gzipTar([{ name: 'package/bin/rg', body: executable }])
    const target = `${process.platform}-${process.arch}`
    ripgrep.builds[target] = { integrity: integrityOf(tarball), sha256: createHash('sha256').update(executable).digest('hex') }
    const npmRegistry = await serve(servers, () => ({ status: 200, body: tarball }))
    const { ctx } = await boot({ config: { hostKeys: [fingerprint], npmRegistry } })
    const version = ctx.environments.define(async (_args: null, env) => ({
      path: env.ripgrep, stdout: env.ripgrep === undefined ? undefined : (await env.exec([env.ripgrep, '--version'])).stdout,
    }), { result: z.object({ path: z.string().optional(), stdout: z.string().optional() }) })
    await expect(version(ctx.environments.handle('box'), null, { signal: new AbortController().signal })).resolves.toEqual({
      path: join(root!, "remote directory's", `rg-9.9.9-test-${target}`), stdout: 'rg --version\n',
    })
  })

  /** Collect the provider's warnings. */
  const providerWarnings = (ctx: Context): string[] => {
    const warnings: string[] = []
    ctx.logger.exporter({ export: (message) => { if (message.type === 'warn') warnings.push(format(...message.args as unknown[])) } })
    return warnings
  }
  const installed = (ctx: Context) => ctx.environments.define((_args: null, env) => 'ripgrep' in env, { result: z.boolean() })(
    ctx.environments.handle('box'), null, { signal: new AbortController().signal },
  )

  it('warns once and starts the daemon without ripgrep when it cannot be installed, and does not retry until reload', async () => {
    ripgrep.builds[`${process.platform}-${process.arch}`] = { integrity: 'sha512-unreachable', sha256: 'unreachable' }
    const bootstrap = vi.spyOn(Bootstrap, 'bootstrapDaemon')
    const { ctx } = await boot({ config: { hostKeys: [fingerprint], npmRegistry: 'http://127.0.0.1:9' } })
    const warnings = providerWarnings(ctx)
    await expect(installed(ctx)).resolves.toBe(false)
    // Port 9 is one fetch refuses to contact, so both downloads fail at once.
    const [warning, ...others] = warnings.filter(text => text.startsWith('environment-ssh:'))
    expect(others).toEqual([])
    expect(warning).toMatch(/^environment-ssh: ripgrep could not be installed on box; downloading on the destination failed: /)
    expect(warning).toMatch(/fetch failed \(bad port\); downloading on this host and uploading failed: .*fetch failed \(bad port\), /)
    expect(warning).toMatch(/, so glob and grep fail in environment "box" until this provider reloads$/)
    // A daemon that exits makes the next run connect again, through the same provider. A run sent before the host sees
    // the closed connection fails with an unknown outcome, so runs repeat until one reaches the new connection.
    const pid = Number(await daemonPid(ctx))
    process.kill(pid, 'SIGTERM')
    await vi.waitFor(() => { expect(() => process.kill(pid, 0)).toThrow() }, { timeout: 10_000 })
    await vi.waitFor(async () => { await expect(installed(ctx)).resolves.toBe(false) }, { timeout: 30_000, interval: 100 })
    expect(bootstrap.mock.calls.map(call => call[3]?.version)).toEqual(['9.9.9-test', undefined])
    expect(warnings.filter(text => text.startsWith('environment-ssh:'))).toHaveLength(1)
  })

  it('starts the daemon without ripgrep when the installation outlasts its budget', async () => {
    const tarball = gzipTar([{ name: 'package/bin/rg', body: Buffer.from('#!/bin/sh\n') }])
    ripgrep.builds[`${process.platform}-${process.arch}`] = { integrity: integrityOf(tarball), sha256: 'unused' }
    // The destination is refused; this host's download starts and then receives nothing more.
    let requests = 0
    const npmRegistry = await serve(servers, () => ++requests === 1
      ? { status: 404, body: Buffer.alloc(0) }
      : { status: 200, body: Buffer.alloc(1), hold: true })
    const config = {
      hostKeys: [fingerprint], npmRegistry, downloadTimeoutMs: 60_000, downloadStallTimeoutMs: 60_000, ripgrepInstallTimeoutMs: 1500,
    }
    const { ctx } = await boot({ config })
    const warnings = providerWarnings(ctx)
    await expect(installed(ctx)).resolves.toBe(false)
    expect(warnings.filter(text => text.startsWith('environment-ssh:'))).toEqual([expect.stringMatching(
      /downloading on this host and uploading failed: the ripgrep installation did not finish within ripgrepInstallTimeoutMs \(1500 ms\), /,
    )])
  })

  it('refuses invalid configuration at load', async () => {
    const owner = new Context()
    const base = {
      handle: 'box', host: 'box', daemonPath: '/opt/daemon.js', node: 'node', hostKeys: [],
      ssh: ['ssh'], sshKeygen: ['ssh-keygen'], killGraceMs: 1, maxOutputBytes: 1,
      npmRegistry: 'https://registry.npmjs.org', downloadTimeoutMs: 1, downloadStallTimeoutMs: 1, ripgrepInstallTimeoutMs: 1,
    }
    expect(() => { SshTransport.apply(owner, { ...base, daemonPath: 'daemon.js' }) }).toThrow('daemonPath must be an absolute path on the destination')
    expect(() => { SshTransport.apply(owner, { ...base, host: '-oProxyCommand=x' }) }).toThrow('host must not start with a dash')
    expect(() => { SshTransport.apply(owner, { ...base, ssh: ['ssh', '-o', 'StrictHostKeyChecking=no'] }) }).toThrow('tool prefixes must not contain options')
    expect(() => { SshTransport.apply(owner, { ...base, knownHostsFile: 'known_hosts' }) }).toThrow('knownHostsFile must be an absolute path')
    expect(() => { SshTransport.apply(owner, { ...base, npmRegistry: 'file:///registry' }) }).toThrow('npmRegistry must be an http or https URL')
    await owner.fiber.dispose()
  })
})
