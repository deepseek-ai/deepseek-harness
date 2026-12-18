import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { format } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {  } from '@deepseek-ai/dsh-exec-host'
import { daemonSourceHook } from '@deepseek-ai/dsh-exec-host-local/src/launch.ts'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as SshTransport from '../src/index.ts'
import { SshHostKeyUntrustedError } from '../src/index.ts'
import { shellQuote } from '../src/openssh.ts'
import * as Bootstrap from '../src/bootstrap/daemon.ts'
import type { BootstrapRelease } from '@deepseek-ai/dsh-exec-host/bootstrap-releases'
import { destinationPath } from './fixtures/destination-path.ts'
import { gzipTar, integrityOf, ripgrepRelease, serve } from './fixtures/tarball.ts'

/** The pinned release these tests install from; it has no build until a test adds one for this host. */
const ripgrep = vi.hoisted(() => ({ name: 'ripgrep' as const, version: '9.9.9-test', builds: [] as BootstrapRelease<'ripgrep'>['builds'] }))
vi.mock('@deepseek-ai/dsh-exec-host/bootstrap-releases', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-exec-host/bootstrap-releases')>()
  return { ...actual, BOOTSTRAP_RELEASES: [actual.BOOTSTRAP_RELEASES[0], ripgrep] }
})
/** Make `build` the pinned release's only build, for this host's target. */
const pinRipgrep = (build: { integrity: string; sha256: string }): void => {
  ripgrep.builds = ripgrepRelease(ripgrep.version, { [`${process.platform}-${process.arch}`]: build }).builds
}

const node = process.execPath
const fake = fileURLToPath(new URL('fixtures/fake-openssh.ts', import.meta.url))
const fakeScp = fileURLToPath(new URL('fixtures/fake-scp.ts', import.meta.url))
const sourceEntry = fileURLToPath(new URL('../../exec-host/src/daemon-entry.ts', import.meta.url))
const metadata = { version: '1.0.0-test-source', protocol: { major: 1, minor: 0 }, capabilities: [], node: '^24.22.3 || >=26.13.1' }
// A source daemon imports the tsx hook first, so its workspace imports resolve to `src/` without a built `lib/`.
const hook = daemonSourceHook(sourceEntry)
const source = `// dsh-exec-host-daemon ${JSON.stringify(metadata)}\n`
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
  ripgrep.builds = []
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
  readonly nativeCopy?: boolean
}

async function boot(setup: Setup = {}): Promise<{ ctx: Context; knownHosts: string; statePath: string }> {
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
    ['@deepseek-ai/dsh-exec-host', ExecHostRegistry],
    ['@deepseek-ai/dsh-exec-host-ssh', SshTransport],
  ])
  let ssh = [node, fake, 'ssh', statePath]
  if (setup.nativeCopy === true) {
    const executable = join(root, 'fake ssh')
    await writeFile(executable, `#!/bin/sh\nexec ${ssh.map(shellQuote).join(' ')} "$@"\n`)
    await chmod(executable, 0o700)
    ssh = [executable]
  }
  const transport = {
    handle: 'box', host: 'box', daemonPath: join(root, "remote directory's", 'daemon.mjs'), node, knownHostsFile: knownHosts,
    ssh, sshKeygen: [node, fake, 'keygen', statePath], scp: [node, fakeScp, statePath],
    ...setup.config,
  }
  const lines = [...modules.keys()].flatMap(name => [
    `- name: 'cordis:${name}'`,
    ...name === '@deepseek-ai/dsh-sandbox-policy' ? ['  config:', '    mode: danger-full-access'] : [],
    ...name === '@deepseek-ai/dsh-exec-host-ssh' ? ['  config:', `    ${JSON.stringify(transport)}`] : [],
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
  return { ctx: context, knownHosts, statePath }
}

const daemonPid = (ctx: Context, confirm?: () => Promise<boolean>) => ctx.execHosts.define(
  async (nodePath: string, env) => (await env.exec([nodePath, '-e', 'process.stdout.write(String(process.ppid))'])).stdout,
  { result: z.string() },
)(ctx.execHosts.handle('box'), node, { signal: new AbortController().signal, ...confirm === undefined ? {} : { confirm } })

it('rejects a POSIX daemonPath after detecting a native Windows target', async () => {
  const { ctx } = await boot({ state: { windows: true }, config: { hostKeys: [fingerprint] } })
  await expect(daemonPid(ctx)).rejects.toThrow('daemonPath must be an absolute path on box')
})

it('rejects a Windows daemonPath after detecting a POSIX target', async () => {
  const { ctx } = await boot({ config: { hostKeys: [fingerprint], daemonPath: 'C:\\dsh\\daemon.js' } })
  await expect(daemonPid(ctx)).rejects.toThrow('daemonPath must be an absolute path on box')
})

it.skipIf(process.platform === 'win32')('boots the daemon from a managed runtime copied from a YAML-configured local file', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-rx-ssh-')))
  root = directory
  const executable = join(directory, 'offline node')
  const log = join(directory, 'installed-executable.txt')
  await writeFile(executable, `#!/bin/sh\nprintf '%s\\n' "$0" >> ${shellQuote(log)}\nexec ${shellQuote(node)} "$@"\n`)
  const { ctx } = await boot({
    state: { home: directory },
    config: { node: undefined, bootstrap: { node: { file: executable, version: process.versions.node } }, hostKeys: [fingerprint] },
  })
  expect(await daemonPid(ctx)).toMatch(/^\d+$/)
  const paths = (await readFile(log, 'utf8')).trim().split('\n')
  const installed = paths.at(-1)!
  expect(installed).toMatch(/\/\.cache\/dsh\/daemon\/node\/[^/]+\/node$/)
  expect(await readFile(installed)).toEqual(await readFile(executable))
})

it.skipIf(process.platform === 'win32')('bootstraps Node and pinned ripgrep offline from the same YAML configuration', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-rx-ssh-')))
  root = directory
  const nodeFile = join(directory, 'offline node')
  const rgFile = join(directory, 'offline rg')
  const executable = Buffer.from('#!/bin/sh\nprintf "offline rg\\n"\n')
  await writeFile(nodeFile, `#!/bin/sh\nexec ${shellQuote(node)} "$@"\n`)
  await writeFile(rgFile, executable)
  const target = `${process.platform}-${process.arch}`
  pinRipgrep({ integrity: 'unused', sha256: createHash('sha256').update(executable).digest('hex') })
  let downloads = 0
  const registry = await serve(servers, () => { downloads++; return { status: 503, body: Buffer.alloc(0) } })
  const { ctx } = await boot({ state: { home: directory }, config: {
    node: undefined, hostKeys: [fingerprint], scp: [],
    bootstrap: {
      node: { version: process.versions.node, file: nodeFile, sources: ['https://node.example.invalid/dist'] },
      ripgrep: { file: rgFile, sources: [registry], downloadTimeoutMs: 1000, setupTimeoutMs: 10_000 },
      downloadStallTimeoutMs: 500,
    },
  } })
  const runHelper = ctx.execHosts.define(async (_input: null, env) => {
    return (await env.exec([env.ripgrep!, '--version'])).stdout
  }, { result: z.string() })
  await expect(runHelper(ctx.execHosts.handle('box'), null, { signal: new AbortController().signal })).resolves.toBe('offline rg\n')
  expect(await readFile(join(directory, "remote directory's", `rg-9.9.9-test-${target}`))).toEqual(executable)
  expect(downloads).toBe(0)
})

it.skipIf(process.platform === 'win32')('starts the daemon with the Node and rg on the destination PATH, installing neither', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-rx-ssh-')))
  root = directory
  const bin = join(directory, "destination's own bin")
  const started = join(directory, 'started-node.txt')
  const path = destinationPath(bin, {
    node: `printf '%s\\n' "$0" >> ${shellQuote(started)}\nexec ${shellQuote(node)} "$@"`, rg: 'echo "ripgrep 14.1.0 of the destination"',
  })
  const offline = join(directory, 'offline executable')
  await writeFile(offline, 'never uploaded')
  pinRipgrep({ integrity: 'unused', sha256: 'unused' })
  let downloads = 0
  const registry = await serve(servers, () => { downloads++; return { status: 503, body: Buffer.alloc(0) } })
  const { ctx } = await boot({ state: { home: directory, path }, config: {
    node: undefined, hostKeys: [fingerprint],
    bootstrap: { node: { file: offline, sources: ['https://node.example.invalid/dist'] }, ripgrep: { file: offline, sources: [registry] } },
  } })
  const lines: string[] = []
  await ctx.execHosts.capabilities(ctx.execHosts.handle('box'), {
    signal: new AbortController().signal, progress: { stage: () => {}, log: (_level, message) => { lines.push(message) } },
  })
  // The connection log names the executables the destination already had.
  expect(lines).toContain(`Use Node.js ${process.versions.node} at ${join(bin, 'node')} on box`)
  expect(lines).toContain(`Use ripgrep 14.1.0 at ${join(bin, 'rg')} on box`)
  const search = ctx.execHosts.define(async (_input: null, env) => ({
    ripgrep: env.ripgrep, version: (await env.exec([env.ripgrep!, '--version'])).stdout,
  }), { result: z.object({ ripgrep: z.string(), version: z.string() }) })
  await expect(search(ctx.execHosts.handle('box'), null, { signal: new AbortController().signal })).resolves
    .toEqual({ ripgrep: join(bin, 'rg'), version: 'ripgrep 14.1.0 of the destination\n' })
  // The version lookup, the daemon probe, its installation and the daemon itself all start the destination's Node.
  expect(new Set((await readFile(started, 'utf8')).trim().split('\n'))).toEqual(new Set([join(bin, 'node')]))
  expect(existsSync(join(directory, '.cache', 'dsh', 'daemon', 'node'))).toBe(false)
  expect(await readdir(join(directory, "remote directory's"))).toEqual(['daemon.mjs'])
  expect(downloads).toBe(0)
})

describe.skipIf(process.platform === 'win32')('native SSH file copies through Loader', () => {
  it('uploads and downloads literal paths through the alias and its strict SSH configuration without starting the daemon', async () => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-rx-ssh-')))
    root = directory
    const configFile = join(directory, 'ssh config')
    const { ctx, knownHosts, statePath } = await boot({
      nativeCopy: true, state: { alias: 'box-key', port: '2222' }, config: { host: 'login@box', hostKeys: [fingerprint], configFile },
    })
    const localPath = join(directory, '-source: with spaces')
    const remotePath = join(directory, "'literal\\[a]?*.txt")
    const bytes = Uint8Array.of(0, 255, 22, 128)
    await writeFile(localPath, bytes)
    const handle = ctx.execHosts.handle('box')
    const signal = new AbortController().signal
    await ctx.execHosts.copy(handle, { direction: 'upload', localPath, remotePath }, { signal, compression: true, maxBytesPerSecond: 1025 })
    expect(await readFile(remotePath)).toEqual(Buffer.from(bytes))
    expect(await readFile(knownHosts, 'utf8')).toBe(`box-key ssh-ed25519 ${keyBase64}\n`)
    expect(JSON.parse(await readFile(`${statePath}.scp`, 'utf8'))).toEqual([
      '-s', '-S', join(directory, 'fake ssh'), '-F', configFile, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', `UserKnownHostsFile="${knownHosts}" "${join(directory, 'user_known_hosts')}"`, '-o', 'ConnectTimeout=10',
      '-o', 'ControlPath=none',
      '-o', 'Compression=yes', '-l', '8', '--', localPath, `login@box:${remotePath}`,
    ])
    const received = join(directory, 'received')
    await ctx.execHosts.copy(handle, { direction: 'download', localPath: received, remotePath }, { signal })
    expect(await readFile(received)).toEqual(Buffer.from(bytes))
    const argv = JSON.parse(await readFile(`${statePath}.scp`, 'utf8')) as string[]
    expect(argv.slice(-3)).toEqual(['--', `login@box:${directory}/'literal\\\\\\[a]\\?\\*.txt`, received])
    expect(argv).toContain('Compression=no')
    expect(existsSync(join(directory, "remote directory's", 'daemon.mjs'))).toBe(false)
  })

  it('does not start a copy before the host key is trusted', async () => {
    const { ctx, statePath } = await boot({ nativeCopy: true })
    const request = { direction: 'upload', localPath: join(root!, 'source'), remotePath: join(root!, 'destination') } as const
    await writeFile(request.localPath, 'exact')
    await expect(ctx.execHosts.copy(ctx.execHosts.handle('box'), request, { signal: new AbortController().signal }))
      .rejects.toBeInstanceOf(SshHostKeyUntrustedError)
    expect(existsSync(`${statePath}.scp`)).toBe(false)
    expect(existsSync(request.remotePath)).toBe(false)
  })

  it('applies the configured connection timeout to SCP copies', async () => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-rx-ssh-')))
    root = directory
    const { ctx, statePath } = await boot({ nativeCopy: true, config: { hostKeys: [fingerprint], connectTimeoutMs: 1500 } })
    const source = join(directory, 'source')
    const destination = join(directory, 'destination')
    await writeFile(source, 'exact')
    await ctx.execHosts.copy(ctx.execHosts.handle('box'), { direction: 'upload', localPath: source, remotePath: destination }, { signal: new AbortController().signal })
    expect(JSON.parse(await readFile(`${statePath}.scp`, 'utf8'))).toContain('ConnectTimeout=2')
  })

  it('stops waiting for confirmation on cancellation without recording a later answer', async () => {
    const { ctx, knownHosts, statePath } = await boot({ nativeCopy: true })
    const request = { direction: 'upload', localPath: join(root!, 'source'), remotePath: join(root!, 'destination') } as const
    await writeFile(request.localPath, 'exact')
    const controller = new AbortController()
    const reason = new DOMException('Copy cancelled', 'AbortError')
    const answer = Promise.withResolvers<boolean>()
    let asked = false
    let rejected: unknown
    const operation = ctx.execHosts.copy(ctx.execHosts.handle('box'), request, {
      signal: controller.signal,
      confirm: () => { asked = true; return answer.promise },
    }).catch((error: unknown) => { rejected = error })
    try {
      await vi.waitFor(() => { expect(asked).toBe(true) }, { timeout: 10_000 })
      controller.abort(reason)
      await vi.waitFor(() => { expect(rejected).toBe(reason) }, { timeout: 10_000 })
    } finally {
      controller.abort(reason)
      answer.resolve(true)
      await operation
    }
    expect(existsSync(knownHosts)).toBe(false)
    expect(existsSync(`${statePath}.scp`)).toBe(false)
  })

  it.each([
    { label: 'it is not configured', config: { scp: undefined }, nativeCopy: true },
    { label: 'its executable is absent', config: { scp: ['/nonexistent/scp'] }, nativeCopy: true },
    { label: 'the SSH prefix has multiple arguments', config: {}, nativeCopy: false },
    { label: 'the destination is an SSH URI', config: { host: 'ssh://box' }, nativeCopy: true },
    { label: 'the requested rate is below its minimum', config: {}, nativeCopy: true, maxBytesPerSecond: 127 },
  ])('uses the daemon copy protocol when native SCP cannot run because $label', async (settings) => {
    const { ctx, statePath } = await boot({ nativeCopy: settings.nativeCopy, config: { ...settings.config, hostKeys: [fingerprint] } })
    const request = { direction: 'download', localPath: join(root!, 'downloaded'), remotePath: join(root!, 'source') } as const
    await writeFile(request.remotePath, 'exact')
    const { maxBytesPerSecond } = settings
    await ctx.execHosts.copy(ctx.execHosts.handle('box'), request, {
      signal: new AbortController().signal, ...maxBytesPerSecond === undefined ? {} : { maxBytesPerSecond },
    })
    expect(await readFile(request.localPath, 'utf8')).toBe('exact')
    expect(existsSync(`${statePath}.scp`)).toBe(false)
    expect(existsSync(join(root!, "remote directory's", 'daemon.mjs'))).toBe(true)
  })

  it('does not fall back when a configured SCP command is invalid rather than missing', async () => {
    const { ctx, knownHosts } = await boot({ nativeCopy: true, config: { scp: ['./custom-scp'], hostKeys: [fingerprint] } })
    const request = { direction: 'upload', localPath: join(root!, 'source'), remotePath: join(root!, 'destination') } as const
    await writeFile(request.localPath, 'exact')
    const copying = ctx.execHosts.copy(ctx.execHosts.handle('box'), request, { signal: new AbortController().signal })
    await expect(copying).rejects.toMatchObject({ code: 'EXEC_HOST_COPY_FAILED' })
    await expect(copying).rejects.toThrow('command "./custom-scp" is a relative path')
    expect(existsSync(request.remotePath)).toBe(false)
    expect(existsSync(knownHosts)).toBe(false)
  })

  it.each(['upload', 'download'] as const)('reports %s progress from SCP debug records and still judges the copy by its exit status', async (direction) => {
    const { ctx, statePath } = await boot({ nativeCopy: true, config: { hostKeys: [fingerprint] } })
    const request = { direction, localPath: join(root!, 'local'), remotePath: join(root!, 'remote') }
    await writeFile(direction === 'upload' ? request.localPath : request.remotePath, 'exact')
    const reported: number[] = []
    await ctx.execHosts.copy(ctx.execHosts.handle('box'), request, {
      signal: new AbortController().signal, onProgress: (bytes) => { reported.push(bytes) },
    })
    expect(reported).toEqual([3, 5])
    expect(JSON.parse(await readFile(`${statePath}.scp`, 'utf8'))).toContain('-vvv')
    expect(await readFile(direction === 'upload' ? request.remotePath : request.localPath, 'utf8')).toBe('exact')
  })

  it('keeps SCP debug output out of a failed copy that reported progress', async () => {
    const { ctx } = await boot({ nativeCopy: true, config: { hostKeys: [fingerprint] }, state: { scpOutcome: 'partial' } })
    const request = { direction: 'upload', localPath: join(root!, 'source'), remotePath: join(root!, 'destination') } as const
    await writeFile(request.localPath, 'exact')
    const copying = ctx.execHosts.copy(ctx.execHosts.handle('box'), request, { signal: new AbortController().signal, onProgress: () => {} })
    await expect(copying).rejects.toThrow(/\(exit code 17\)\. The destination may be incomplete\. secure copy failed after writing$/)
  })

  it.each([
    { ending: 'a nonzero exit', scpOutcome: 'partial', detail: '(exit code 17). The destination may be incomplete. secure copy failed after writing' },
    { ending: 'a signal', scpOutcome: 'signal', detail: '(terminated). The destination may be incomplete.' },
  ])('leaves partial data without using the protocol when SCP stops with $ending', async ({ scpOutcome, detail }) => {
    const { ctx } = await boot({ nativeCopy: true, config: { hostKeys: [fingerprint] }, state: { scpOutcome } })
    const request = { direction: 'upload', localPath: join(root!, 'source'), remotePath: join(root!, 'destination') } as const
    await writeFile(request.localPath, 'exact')
    const copying = ctx.execHosts.copy(ctx.execHosts.handle('box'), request, { signal: new AbortController().signal })
    await expect(copying).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_COPY_FAILED' })
    await expect(copying).rejects.toThrow(detail)
    expect(await readFile(request.remotePath, 'utf8')).toBe('partial data')
    expect(existsSync(join(root!, "remote directory's", 'daemon.mjs'))).toBe(false)
  })

  it('releases the running SCP process before reporting caller cancellation', async () => {
    const { ctx, statePath } = await boot({ nativeCopy: true, config: { hostKeys: [fingerprint] }, state: { scpOutcome: 'hold' } })
    const request = { direction: 'upload', localPath: join(root!, 'source'), remotePath: join(root!, 'destination') } as const
    await writeFile(request.localPath, 'exact')
    const controller = new AbortController()
    const reason = new DOMException('Copy cancelled', 'AbortError')
    const done = expect(ctx.execHosts.copy(ctx.execHosts.handle('box'), request, { signal: controller.signal })).rejects.toBe(reason)
    let pid: number
    try {
      pid = await vi.waitFor(async () => Number(await readFile(`${statePath}.started`, 'utf8')), { timeout: 10_000 })
    } finally {
      controller.abort(reason)
      await done
    }
    expect(() => process.kill(pid, 0)).toThrow()
    expect(await readFile(request.remotePath, 'utf8')).toBe('partial data')
    expect(existsSync(join(root!, "remote directory's", 'daemon.mjs'))).toBe(false)
  })
})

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
    const olderSource = `// dsh-exec-host-daemon ${JSON.stringify(olderMetadata)}\n`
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
    expect(ctx.execHosts.list()).toEqual([{ handle: 'ssh-box', displayName: 'Build host' }])
  })

  it('asks a person to trust an unknown host key and records it only when they agree', async () => {
    const { ctx, knownHosts } = await boot({ state: { connectTimeout: '10' } })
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

  it('bounds each SSH connection attempt by the configured timeout, rounding up to whole seconds', async () => {
    const { ctx } = await boot({ state: { connectTimeout: '2' }, config: { hostKeys: [fingerprint], connectTimeoutMs: 1500 } })
    await expect(daemonPid(ctx)).resolves.toMatch(/^\d+$/)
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
      expect(await readFile(join(home, 'state', 'exec-host-ssh', 'known_hosts'), 'utf8')).toBe(`box ssh-ed25519 ${keyBase64}\n`)
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  })

  it('leaves a changed host key to the strict check, which refuses the connection before any run', async () => {
    const { ctx } = await boot({ userKnownHosts: `box.example ssh-ed25519 ${randomBytes(32).toString('base64')}\n` })
    const refused = daemonPid(ctx, async () => true)
    await expect(refused).rejects.toThrow('REMOTE HOST IDENTIFICATION HAS CHANGED')
    await expect(refused).rejects.toEqual(expect.objectContaining({ code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED' }))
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
      { ssh: ['/nonexistent/ssh'], code: 'EXEC_HOST_SSH_DEPENDENCY_MISSING' },
      { sshKeygen: ['/nonexistent/ssh-keygen'], code: 'EXEC_HOST_SSH_DEPENDENCY_MISSING' },
      { node: '/nonexistent/remote-node', code: 'EXEC_HOST_SSH_NODE_NOT_FOUND' },
    ]) {
      const { code, ...settings } = config
      if (context !== undefined) await context.fiber.dispose()
      const { ctx } = await boot({ config: { ...settings, hostKeys: [fingerprint] } })
      await expect(daemonPid(ctx)).rejects.toMatchObject({ code })
    }
  })

  it('stops connecting after a daemon it cannot upgrade, reporting that outcome on every later run', async () => {
    const { ctx } = await boot({ config: { hostKeys: [fingerprint] } })
    const refusal = new SshTransport.SshExecHostError(
      'EXEC_HOST_DAEMON_UPGRADE_REQUIRED',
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
    pinRipgrep({ integrity: integrityOf(tarball), sha256: createHash('sha256').update(executable).digest('hex') })
    const npmRegistry = await serve(servers, () => ({ status: 200, body: tarball }))
    const { ctx } = await boot({ config: {
      hostKeys: [fingerprint], bootstrap: { ripgrep: { sources: [npmRegistry] } },
    } })
    const version = ctx.execHosts.define(async (_args: null, env) => ({
      path: env.ripgrep, stdout: env.ripgrep === undefined ? undefined : (await env.exec([env.ripgrep, '--version'])).stdout,
    }), { result: z.object({ path: z.string().optional(), stdout: z.string().optional() }) })
    await expect(version(ctx.execHosts.handle('box'), null, { signal: new AbortController().signal })).resolves.toEqual({
      path: join(root!, "remote directory's", `rg-9.9.9-test-${target}`), stdout: 'rg --version\n',
    })
  })

  /** Collect the provider's warnings. */
  const providerWarnings = (ctx: Context): string[] => {
    const warnings: string[] = []
    ctx.logger.exporter({ export: (message) => { if (message.type === 'warn') warnings.push(format(...message.args as unknown[])) } })
    return warnings
  }
  const installed = (ctx: Context) => ctx.execHosts.define((_args: null, env) => 'ripgrep' in env, { result: z.boolean() })(
    ctx.execHosts.handle('box'), null, { signal: new AbortController().signal },
  )

  it('warns once and starts the daemon without ripgrep when it cannot be installed, and does not retry until reload', async () => {
    pinRipgrep({ integrity: 'sha512-unreachable', sha256: 'unreachable' })
    const bootstrap = vi.spyOn(Bootstrap, 'bootstrapDaemon')
    const { ctx } = await boot({ config: { hostKeys: [fingerprint], bootstrap: { ripgrep: { sources: ['http://127.0.0.1:9'] } } } })
    const warnings = providerWarnings(ctx)
    const stages: string[] = []
    const warnLogs: string[] = []
    await ctx.execHosts.capabilities(ctx.execHosts.handle('box'), {
      signal: new AbortController().signal,
      progress: {
        stage: (stage) => { stages.push(stage) },
        log: (level, message) => { if (level === 'warn') warnLogs.push(message) },
      },
    })
    await expect(installed(ctx)).resolves.toBe(false)
    expect(stages).toEqual(['connect', 'platform', 'node', 'daemon', 'ripgrep', 'start'])
    expect(warnLogs).toHaveLength(2)
    expect(warnLogs[0]).toMatch(/^Downloading ripgrep on box failed: /u)
    expect(warnLogs[1]).toContain('ripgrep could not be installed on box')
    // Port 9 is one fetch refuses to contact, so both downloads fail at once.
    const [warning, ...others] = warnings.filter(text => text.startsWith('exec-host-ssh:'))
    expect(others).toEqual([])
    expect(warning).toMatch(/^exec-host-ssh: ripgrep could not be installed on box; downloading on the destination failed: /)
    expect(warning).toMatch(/fetch failed \(bad port\); downloading on this host and uploading failed: .*fetch failed \(bad port\), /)
    expect(warning).toMatch(/, so glob and grep fail in execution host "box" until this provider reloads$/)
    // A daemon that exits makes the next run connect again, through the same provider. A run sent before the host sees
    // the closed connection fails with an unknown outcome, so runs repeat until one reaches the new connection.
    const pid = Number(await daemonPid(ctx))
    process.kill(pid, 'SIGTERM')
    await vi.waitFor(() => { expect(() => process.kill(pid, 0)).toThrow() }, { timeout: 10_000 })
    await vi.waitFor(async () => { await expect(installed(ctx)).resolves.toBe(false) }, { timeout: 30_000, interval: 100 })
    expect(bootstrap.mock.calls.map(call => call[3]?.version)).toEqual(['9.9.9-test', undefined])
    expect(warnings.filter(text => text.startsWith('exec-host-ssh:'))).toHaveLength(1)
  })

  it('starts the daemon without ripgrep when the installation outlasts its budget', async () => {
    const tarball = gzipTar([{ name: 'package/bin/rg', body: Buffer.from('#!/bin/sh\n') }])
    pinRipgrep({ integrity: integrityOf(tarball), sha256: 'unused' })
    // The destination is refused; this host's download starts and then receives nothing more.
    let requests = 0
    const npmRegistry = await serve(servers, () => ++requests === 1
      ? { status: 404, body: Buffer.alloc(0) }
      : { status: 200, body: Buffer.alloc(1), hold: true })
    const config = {
      hostKeys: [fingerprint],
      bootstrap: { ripgrep: { sources: [npmRegistry], downloadTimeoutMs: 60_000, setupTimeoutMs: 1500 }, downloadStallTimeoutMs: 60_000 },
    }
    const { ctx } = await boot({ config })
    const warnings = providerWarnings(ctx)
    await expect(installed(ctx)).resolves.toBe(false)
    expect(warnings.filter(text => text.startsWith('exec-host-ssh:'))).toEqual([expect.stringMatching(
      /uploading failed: the ripgrep setup did not finish within bootstrap\.ripgrep\.setupTimeoutMs \(1500 ms\), /,
    )])
  })

  it('refuses invalid configuration at load', async () => {
    const owner = new Context()
    const base = {
      handle: 'box', host: 'box', daemonPath: '/opt/daemon.js', node: 'node', hostKeys: [],
      ssh: ['ssh'], sshKeygen: ['ssh-keygen'], connectTimeoutMs: 10_000, scp: ['scp'], killGraceMs: 1, maxOutputBytes: 1,
    }
    expect(() => { SshTransport.apply(owner, { ...base, daemonPath: 'daemon.js' }) }).toThrow('daemonPath must be an absolute path on the destination')
    expect(() => { SshTransport.apply(owner, { ...base, host: '-oProxyCommand=x' }) }).toThrow('host must not start with a dash')
    expect(() => { SshTransport.apply(owner, { ...base, ssh: ['ssh', '-o', 'StrictHostKeyChecking=no'] }) }).toThrow('tool prefixes must not contain options')
    expect(() => { SshTransport.apply(owner, { ...base, connectTimeoutMs: 0 }) }).toThrow()
    expect(() => SshTransport.Config({ host: 'box', connectTimeoutMs: 0 })).toThrow()
    expect(SshTransport.Config({ host: 'box' }).connectTimeoutMs).toBe(10_000)
    expect(() => { SshTransport.apply(owner, { ...base, knownHostsFile: 'known_hosts' }) }).toThrow('knownHostsFile must be an absolute path')
    expect(() => { SshTransport.apply(owner, { ...base, bootstrap: { ripgrep: { sources: ['file:///registry'] } } }) }).toThrow('Expected a plain HTTP or HTTPS npm registry base URL')
    expect(() => { SshTransport.apply(owner, { ...base, nodeRuntimeFile: node } as never) }).toThrow('nodeRuntimeFile')
    expect(() => { SshTransport.apply(owner, { ...base, bootstrap: { node: { file: node } } }) }).toThrow('Configure either node or bootstrap.node.file, not both.')
    expect(() => { SshTransport.apply(owner, { ...base, bootstrap: { ripgrep: { file: 'relative-rg' } } }) }).toThrow('File must be absolute or start with ~/')
    for (const source of ['http://node.example', 'https://user@node.example', 'https://node.example/?token=secret']) {
      expect(() => { SshTransport.apply(owner, { ...base, bootstrap: { node: { sources: [source] } } }) }).toThrow('Expected a plain HTTPS base URL')
    }
    expect(() => { SshTransport.apply(owner, { ...base, bootstrap: { ripgrep: { sources: ['https://registry.example:not-a-port'] } } }) }).toThrow('Expected a plain HTTP or HTTPS npm registry base URL')
    expect(() => { SshTransport.apply(owner, { ...base, bootstrap: { ripgrep: { sources: [] } } }) }).toThrow()
    expect(() => { SshTransport.apply(owner, { ...base, bootstrap: { ripgrep: { setupTimeoutMs: 0 } } }) }).toThrow()
    await owner.fiber.dispose()
  })
})
