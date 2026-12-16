import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type { Server } from 'node:http'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bootstrapDaemon, loadDaemon, type DaemonBundle } from '../src/bootstrap/daemon.ts'
import { SshExecHostError } from '../src/errors.ts'
import { remoteCommand, shellQuote, type SshCommandResult } from '../src/openssh.ts'
import { destinationPath } from './fixtures/destination-path.ts'
import { gzipTar, integrityOf, ripgrepRelease, serve, type Answer } from './fixtures/tarball.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, readFile: vi.fn(original.readFile) }
})

/** First-line metadata of a daemon artifact, as the execution host package's build writes it. */
interface Metadata {
  readonly version: string
  readonly protocol: { readonly major: number; readonly minor: number }
  readonly capabilities: readonly string[]
  readonly node: string
}

const metadata: Metadata = {
  version: '1.2.3-test', protocol: { major: 1, minor: 0 }, capabilities: [], node: '^24.22.3 || >=26.13.1',
}
const banner = (value: object): string => `// dsh-exec-host-daemon ${JSON.stringify(value)}\n`
const artifact = (value: Metadata): string => `${banner(value)}throw new Error('daemon source must never execute during bootstrap')\n`
const digestOf = (source: string | Uint8Array): string => createHash('sha256').update(source).digest('hex')
const bundleOf = (value: Metadata): DaemonBundle => {
  const source = artifact(value)
  return { source, ...value, digest: digestOf(source) }
}
const bundle = bundleOf(metadata)
/** Protocol 1.0 defines no capability names; this bundle stands for a later minor whose daemon implements `later`. */
const laterBundle = bundleOf({ ...metadata, protocol: { major: 1, minor: 1 }, capabilities: ['later'] })
const active = () => new AbortController().signal
/** A release with no build for any target, so a test about the daemon downloads nothing. */
const release = ripgrepRelease('0.0.0-test', {})
/** Download settings of a registry nothing listens on. */
const settings = {
  shell: 'posix' as const, ripgrepSources: ['http://127.0.0.1:9'] as const, downloadTimeoutMs: 10_000,
  downloadStallTimeoutMs: 10_000, ripgrepSetupTimeoutMs: 10_000,
}

/** Working directory and `PATH` of the destination's shell, which each test replaces. */
let destination: { cwd: string; path: string }

async function execute(command: string, input?: string | Uint8Array): Promise<SshCommandResult> {
  return await new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], {
      stdio: ['pipe', 'pipe', 'pipe'], cwd: destination.cwd, env: { ...process.env, PATH: destination.path },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
    child.once('error', reject)
    child.once('close', (exitCode, signal) => {
      if (signal !== null) reject(new Error(`Bootstrap test command terminated by ${signal}`))
      else resolve({ exitCode, stdout, stderr })
    })
    // A concurrent installer may finish without reading this invocation's upload.
    child.stdin.on('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'EPIPE') reject(error) })
    child.stdin.end(input)
  })
}

const target = `${process.platform}-${process.arch}`
const executable = Buffer.from('#!/bin/sh\necho "installed rg $*"\n')
const tarball = gzipTar([{ name: 'package/bin/rg', body: executable }])
/** A release whose only build, for this host's target, is `tarball`. */
const build = { integrity: integrityOf(tarball), sha256: digestOf(executable) }
const pinnedRipgrep = ripgrepRelease('9.9.9-test', { [target]: build })
const tarballPath = `/@vscode/ripgrep-${target}/-/ripgrep-${target}-9.9.9-test.tgz`
const servers: Server[] = []

describe('SSH daemon bootstrap', () => {
  let root: string
  let config: { host: string; node: string; daemonPath: string } & typeof settings
  let calls: { command: string; input: string | Uint8Array | undefined }[]
  let run: typeof execute
  /** Write a daemon artifact with the given first-line metadata to the configured destination. */
  const publish = async (value: Partial<Metadata>): Promise<string> => {
    const source = artifact({ ...metadata, ...value })
    await fs.mkdir(join(root, "daemon folder's path"), { recursive: true })
    await fs.writeFile(config.daemonPath, source)
    return source
  }

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'dsh-bootstrap-'))
    destination = { cwd: root, path: destinationPath(join(root, 'bin')) }
    // The host test runner may use an older engine; only remote version fixtures change.
    const preload = join(root, 'supported.cjs')
    await fs.writeFile(preload, "Object.defineProperty(process.versions, 'node', { value: '24.22.3' })\n")
    const node = join(root, "node executable's path")
    await fs.writeFile(node, `#!/bin/sh\nexec ${shellQuote(process.execPath)} --require ${shellQuote(preload)} "$@"\n`, { mode: 0o700 })
    config = { ...settings, host: 'test-box', node, daemonPath: join(root, "daemon folder's path", 'daemon.js') }
    calls = []
    run = async (command, input) => { calls.push({ command, input }); return await execute(command, input) }
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const server of servers.splice(0)) {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
    await fs.rm(root, { recursive: true, force: true })
  })

  it('uploads an absent daemon privately, then reuses identical bytes without an upload', async () => {
    await bootstrapDaemon(run, config, bundle, release, active())
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(bundle.source)
    expect((await fs.stat(config.daemonPath)).mode & 0o777).toBe(0o600)
    expect((await fs.stat(join(root, "daemon folder's path"))).mode & 0o777).toBe(0o700)
    expect(calls.map(call => call.input)).toEqual([undefined, bundle.source])
    expect(await fs.readdir(join(root, "daemon folder's path"))).toEqual(['daemon.js'])
    await bootstrapDaemon(run, config, bundle, release, active())
    expect(calls).toHaveLength(3)
    expect(calls[2]?.input).toBeUndefined()
  })

  it('resolves an omitted daemonPath from the remote home directory, naming the protocol major', async () => {
    await fs.appendFile(join(root, 'supported.cjs'), `require('node:os').homedir = () => ${JSON.stringify(root)};\n`)
    const remote = { ...settings, host: config.host, node: config.node }
    const { daemonPath: destination } = await bootstrapDaemon(run, remote, bundle, release, active())
    expect(destination).toBe(join(root, '.cache', 'dsh', 'daemon', 'daemon-1.js'))
    expect(await fs.readFile(destination, 'utf8')).toBe(bundle.source)
  })

  it('lets two protocol majors share one destination through their default paths', async () => {
    await fs.appendFile(join(root, 'supported.cjs'), `require('node:os').homedir = () => ${JSON.stringify(root)};\n`)
    const remote = { ...settings, host: config.host, node: config.node }
    const first = bundleOf({ ...metadata, version: '1.0.0-test', protocol: { major: 1, minor: 0 } })
    const second = bundleOf({ ...metadata, version: '1.0.0-test', protocol: { major: 2, minor: 0 } })
    const [{ daemonPath: older }, { daemonPath: newer }] = [
      await bootstrapDaemon(run, remote, first, release, active()), await bootstrapDaemon(run, remote, second, release, active()),
    ]
    expect([older, newer]).toEqual([
      join(root, '.cache', 'dsh', 'daemon', 'daemon-1.js'), join(root, '.cache', 'dsh', 'daemon', 'daemon-2.js'),
    ])
    expect(await fs.readFile(older, 'utf8')).toBe(first.source)
    expect(await fs.readFile(newer, 'utf8')).toBe(second.source)
    // Each release keeps reusing its own file: the other major's daemon is never consulted.
    const reuses = calls.length
    await expect(bootstrapDaemon(run, remote, first, release, active())).resolves.toMatchObject({ daemonPath: older })
    await expect(bootstrapDaemon(run, remote, second, release, active())).resolves.toMatchObject({ daemonPath: newer })
    expect(calls.slice(reuses).map(call => call.input)).toEqual([undefined, undefined])
  })

  it('reuses a daemon that covers every required capability, whatever its release', async () => {
    const installed: Partial<Metadata>[] = [
      { version: '0.9.0', protocol: { major: 1, minor: 0 } },
      // A patch difference is not an upgrade: the installed daemon keeps running.
      { version: '1.2.4-test', protocol: { major: 1, minor: 0 } },
      // A newer minor covers the capabilities this release requires, so a rolled-back Harness still works.
      { version: '1.3.0', protocol: { major: 1, minor: 1 }, capabilities: ['later'] },
    ]
    for (const value of installed) {
      await fs.rm(config.daemonPath, { force: true })
      const source = await publish(value)
      calls = []
      await expect(bootstrapDaemon(run, config, bundle, release, active())).resolves.toMatchObject({
        daemonPath: config.daemonPath, digest: digestOf(source),
      })
      expect(calls.map(call => call.input)).toEqual([undefined])
      expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(source)
    }
  })

  it('re-bootstraps a daemon that predates a required capability and then reuses it', async () => {
    await publish({ version: '1.0.0', protocol: { major: 1, minor: 0 }, capabilities: [] })
    await expect(bootstrapDaemon(run, config, laterBundle, release, active())).resolves.toMatchObject({
      daemonPath: config.daemonPath, digest: laterBundle.digest,
    })
    expect(calls.map(call => call.input)).toEqual([undefined, laterBundle.source])
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(laterBundle.source)
    expect(await fs.readdir(join(root, "daemon folder's path"))).toEqual(['daemon.js'])
    const uploads = calls.length
    await expect(bootstrapDaemon(run, config, laterBundle, release, active())).resolves.toMatchObject({
      daemonPath: config.daemonPath, digest: laterBundle.digest,
    })
    expect(calls.slice(uploads).map(call => call.input)).toEqual([undefined])
  })

  it('replaces a different build of the same release', async () => {
    const existing = await publish({})
    await fs.writeFile(config.daemonPath, `${existing}// a local build difference\n`)
    const other = await fs.readFile(config.daemonPath, 'utf8')
    await expect(bootstrapDaemon(run, config, bundle, release, active())).resolves.toMatchObject({
      daemonPath: config.daemonPath, digest: bundle.digest,
    })
    expect(calls.map(call => call.input)).toEqual([undefined, bundle.source])
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(bundle.source)
    expect(other).not.toBe(bundle.source)
  })

  it.each([
    [
      'an older', bundleOf({ ...metadata, version: '2.0.0', protocol: { major: 2, minor: 0 } }),
      { version: '1.0.0', protocol: { major: 1, minor: 7 }, capabilities: [] }, 'provides no capabilities',
      'Upgrade the Harness that installed this daemon to protocol 2',
    ],
    [
      'a newer', bundle, { version: '2.0.0', protocol: { major: 2, minor: 0 }, capabilities: ['later'] }, 'provides capabilities later',
      'Upgrade this Harness to one that speaks protocol 2',
    ],
  ])('refuses %s protocol major without replacing the file', async (_name, local, existing, provided, action) => {
    const source = await publish(existing)
    const refusal = bootstrapDaemon(run, config, local, release, active())
    await expect(refusal).rejects.toMatchObject({
      name: 'SshExecHostError',
      code: 'EXEC_HOST_DAEMON_UPGRADE_REQUIRED',
      message: expect.stringContaining(config.daemonPath) as string,
    })
    await expect(refusal).rejects.toMatchObject({
      message: expect.stringContaining(`${existing.version} protocol ${existing.protocol.major}.${existing.protocol.minor}`) as string,
    })
    await expect(refusal).rejects.toMatchObject({ message: expect.stringContaining(provided) as string })
    await expect(refusal).rejects.toMatchObject({
      message: expect.stringContaining(`${local.version} protocol ${local.protocol.major}.0 and requires no capabilities`) as string,
    })
    await expect(refusal).rejects.toMatchObject({ message: expect.stringContaining(action) as string })
    expect(calls.map(call => call.input)).toEqual([undefined])
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(source)
  })

  it('refuses the single-integer protocol daemon of an earlier release at a shared daemonPath without replacing it', async () => {
    await fs.mkdir(join(root, "daemon folder's path"))
    // The banner of release 0.2.3-alpha.3, which installs at `daemon.js` and speaks protocol 3.
    const source = `// dsh-environment-daemon ${JSON.stringify({ version: '0.2.3-alpha.3', protocol: 3, node: metadata.node })}\nprocess.exit(99)\n`
    await fs.writeFile(config.daemonPath, source)
    const refusal = bootstrapDaemon(run, config, bundle, release, active())
    await expect(refusal).rejects.toMatchObject({ name: 'SshExecHostError', code: 'EXEC_HOST_DAEMON_UPGRADE_REQUIRED' })
    await expect(refusal).rejects.toThrow(
      `SSH daemon bootstrap on test-box: ${config.daemonPath} holds daemon version 0.2.3-alpha.3 speaking single-integer protocol 3, which releases before protocol 1.0 use; this Harness speaks protocol 1.0 and never replaces it. Upgrade the Harness that installed it to a release that speaks protocol 1, or configure a distinct daemonPath for each Harness; remove the file after inspection only when no Harness uses it.`,
    )
    expect(calls.map(call => call.input)).toEqual([undefined])
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(source)
  })

  it.each([
    ['a newer minor', { version: '1.2.3-test', protocol: { major: 1, minor: 2 } }],
    ['a newer patch', { version: '1.2.4-test', protocol: { major: 1, minor: 1 } }],
  ])('refuses to overwrite %s that lacks a required capability', async (_name, existing) => {
    const source = await publish({ ...existing, capabilities: [] })
    const refusal = bootstrapDaemon(run, config, laterBundle, release, active())
    await expect(refusal).rejects.toMatchObject({ code: 'EXEC_HOST_DAEMON_UPGRADE_REQUIRED' })
    await expect(refusal).rejects.toMatchObject({
      message: expect.stringContaining('requires capabilities later. It lacks later') as string,
    })
    await expect(refusal).rejects.toMatchObject({ message: expect.stringContaining('never downgrades') as string })
    expect(calls.map(call => call.input)).toEqual([undefined])
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(source)
  })

  it('refuses a daemon whose release cannot be ordered against the bundle', async () => {
    const source = await publish({ version: 'not-a-version', capabilities: [] })
    await expect(bootstrapDaemon(run, config, laterBundle, release, active())).rejects.toMatchObject({
      code: 'EXEC_HOST_SSH_DAEMON_INCOMPATIBLE', message: expect.stringContaining('not a semantic version') as string,
    })
    expect(calls.map(call => call.input)).toEqual([undefined])
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(source)
  })

  it('does not downgrade a newer release published after the upgrade probe', async () => {
    await publish({ version: '1.0.0', capabilities: [] })
    const newer = artifact({ ...metadata, version: '2.0.0', capabilities: [] })
    const competingRun = async (command: string, input?: string | Uint8Array) => {
      if (input !== undefined) await fs.writeFile(config.daemonPath, newer)
      return await run(command, input)
    }
    await expect(bootstrapDaemon(competingRun, config, laterBundle, release, active())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_DAEMON_INCOMPATIBLE' })
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(newer)
  })

  it('refuses to execute bytes replaced after bootstrap', async () => {
    const executableSource = `// dsh-exec-host-daemon ${JSON.stringify(metadata)}\nprocess.stdout.write('original')\n`
    const executableBundle = { ...bundle, source: executableSource, digest: digestOf(executableSource) }
    await bootstrapDaemon(run, config, executableBundle, release, active())
    const command = remoteCommand({ ...config, digest: executableBundle.digest, ripgrep: undefined })
    expect((await execute(command)).stdout).toBe('original')
    await fs.writeFile(config.daemonPath, executableSource.replace("'original'", "'replacement'"))
    const refused = await execute(command)
    expect(refused.exitCode).not.toBe(0)
    expect(refused.stdout).toBe('')
    expect(refused.stderr).toContain('Execution daemon changed after bootstrap')
  })

  it('preserves another installer lock and permits retry after its release', async () => {
    const older = await publish({ version: '1.0.0', capabilities: [] })
    await fs.mkdir(`${config.daemonPath}.install-lock`)
    await expect(bootstrapDaemon(run, config, laterBundle, release, active())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED', message: expect.stringContaining('installation is busy') as string })
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(older)
    expect((await fs.stat(`${config.daemonPath}.install-lock`)).isDirectory()).toBe(true)
    await fs.rmdir(`${config.daemonPath}.install-lock`)
    await bootstrapDaemon(run, config, laterBundle, release, active())
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(laterBundle.source)
  })

  it.each([
    ['unrecognized source', 'process.exit(99)\n'],
    ['extra metadata fields', banner({ ...metadata, extra: true })],
    ['an integer protocol beside capability names', banner({ ...metadata, protocol: 1 })],
    ['protocol fields beyond major and minor', banner({ ...metadata, protocol: { major: 1, minor: 0, patch: 1 } })],
    ['a negative protocol major', banner({ ...metadata, protocol: { major: -1, minor: 0 } })],
    ['capabilities that are not an array', banner({ ...metadata, capabilities: 'later' })],
    ['an empty capability name', banner({ ...metadata, capabilities: ['later', ''] })],
    ['a repeated capability name', banner({ ...metadata, capabilities: ['later', 'later'] })],
    ['a missing version', banner({ ...metadata, version: '' })],
    ['invalid JSON', '// dsh-exec-host-daemon {\n'],
    ['missing metadata line ending', `// dsh-exec-host-daemon ${JSON.stringify(metadata)}`],
  ])('preserves a preexisting daemon with %s', async (_name, existing) => {
    await fs.mkdir(join(root, "daemon folder's path"))
    await fs.writeFile(config.daemonPath, existing)
    await expect(bootstrapDaemon(run, config, bundle, release, active())).rejects.toMatchObject({ name: 'SshExecHostError', code: 'EXEC_HOST_SSH_DAEMON_INCOMPATIBLE' })
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(existing)
    expect(calls).toHaveLength(1)
  })

  it('rejects directories and symlinks without replacing them', async () => {
    await fs.mkdir(config.daemonPath, { recursive: true })
    await expect(bootstrapDaemon(run, config, bundle, release, active())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_DAEMON_INCOMPATIBLE' })
    await fs.rmdir(config.daemonPath)
    const target = join(root, 'target.js')
    await fs.writeFile(target, bundle.source)
    await fs.symlink(target, config.daemonPath)
    await expect(bootstrapDaemon(run, config, bundle, release, active())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_DAEMON_INCOMPATIBLE' })
    expect(await fs.readlink(config.daemonPath)).toBe(target)
  })

  it('classifies a missing configured Node executable before attempting upload', async () => {
    config.node = join(root, 'absent-node')
    await expect(bootstrapDaemon(run, config, bundle, release, active())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_NODE_NOT_FOUND', message: expect.stringContaining('test-box') as string })
    expect(calls).toHaveLength(1)
  })

  it.each(['24.22.2', '25.0.0', '26.13.0'])('rejects unsupported Node %s', async (version) => {
    await fs.writeFile(join(root, 'supported.cjs'), `Object.defineProperty(process.versions, 'node', { value: ${JSON.stringify(version)} })\n`)
    await expect(bootstrapDaemon(run, config, bundle, release, active())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_NODE_UNSUPPORTED', message: expect.stringContaining(version) as string })
    expect(calls).toHaveLength(1)
  })

  it.each(['24.23.0', '26.13.1', '26.14.0', '27.0.0'])('accepts supported Node %s', async (version) => {
    await fs.writeFile(join(root, 'supported.cjs'), `Object.defineProperty(process.versions, 'node', { value: ${JSON.stringify(version)} })\n`)
    await bootstrapDaemon(run, config, bundle, release, active())
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(bundle.source)
  })

  it('uses the daemon engine range when selecting supported Node versions', async () => {
    const custom = { ...bundle, node: '>=28.1.0 <29' }
    await expect(bootstrapDaemon(run, config, custom, release, active())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_NODE_UNSUPPORTED' })
    expect(calls).toHaveLength(1)
    await expect(fs.stat(config.daemonPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await fs.writeFile(join(root, 'supported.cjs'), "Object.defineProperty(process.versions, 'node', { value: '28.1.0' })\n")
    await bootstrapDaemon(run, config, custom, release, active())
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(custom.source)
  })

  it('reports a required builtin that the configured runtime cannot load', async () => {
    await fs.appendFile(join(root, 'supported.cjs'), `
const Module = require('node:module');
const original = Module._load;
Module._load = function(name, ...args) {
  if (name === 'node:child_process') throw new Error('builtin disabled');
  return original.call(this, name, ...args);
};
`)
    await expect(bootstrapDaemon(run, config, bundle, release, active())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_DEPENDENCY_MISSING', message: expect.stringContaining('node:child_process') as string })
  })

  it('publishes only one daemon when two uploads reach the absent target together', async () => {
    let arrivals = 0
    let releaseUploads!: () => void
    const barrier = new Promise<void>((resolve) => { releaseUploads = resolve })
    const concurrentRun = async (command: string, input?: string | Uint8Array) => {
      if (input !== undefined) {
        arrivals++
        if (arrivals === 2) releaseUploads()
        await barrier
      }
      return await run(command, input)
    }
    const results = await Promise.allSettled([
      bootstrapDaemon(concurrentRun, config, bundle, release, active()), bootstrapDaemon(concurrentRun, config, bundle, release, active()),
    ])
    expect(results.some(result => result.status === 'fulfilled')).toBe(true)
    for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED', message: expect.stringContaining('installation is busy') as string })
    expect((await bootstrapDaemon(run, config, bundle, release, active())).daemonPath).toBe(config.daemonPath)
    expect(arrivals).toBe(2)
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(bundle.source)
    expect(await fs.readdir(join(root, "daemon folder's path"))).toEqual(['daemon.js'])
  })

  it('rejects a different build published between the probe and the upload without changing it', async () => {
    const existing = `${bundle.source}// competing build\n`
    const competingRun = async (command: string, input?: string | Uint8Array) => {
      if (input !== undefined) {
        await fs.mkdir(join(root, "daemon folder's path"))
        await fs.writeFile(config.daemonPath, existing)
      }
      return await run(command, input)
    }
    await expect(bootstrapDaemon(competingRun, config, bundle, release, active())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_DAEMON_INCOMPATIBLE' })
    expect(await fs.readFile(config.daemonPath, 'utf8')).toBe(existing)
  })

  it('rejects corrupted upload bytes and leaves the target absent', async () => {
    await expect(bootstrapDaemon((command, input) => run(command, input === undefined ? undefined : `${input}corrupt`), config, bundle, release, active()))
      .rejects.toMatchObject({ code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED', message: expect.stringContaining('SHA-256 mismatch') as string })
    await expect(fs.stat(config.daemonPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('preserves cancellation before dispatch, between phases, and from a rejected runner', async () => {
    const controller = new AbortController()
    const reason = new Error('cancel bootstrap')
    controller.abort(reason)
    await expect(bootstrapDaemon(run, config, bundle, release, controller.signal)).rejects.toBe(reason)
    expect(calls).toHaveLength(0)
    const midway = new AbortController()
    await expect(bootstrapDaemon(async (command, input) => {
      const result = await run(command, input)
      midway.abort(reason)
      return result
    }, config, bundle, release, midway.signal)).rejects.toBe(reason)
    expect(calls).toHaveLength(1)
    const rejected = new AbortController()
    await expect(bootstrapDaemon(async () => {
      rejected.abort(reason)
      throw reason
    }, config, bundle, release, rejected.signal)).rejects.toBe(reason)
  })

  it('preserves cancellation during a real upload without publishing partial bytes', async () => {
    const ready = join(root, 'upload-opened')
    await fs.appendFile(join(root, 'supported.cjs'), `
const fs = require('node:fs');
const original = fs.openSync;
fs.openSync = function(file, ...args) {
  const fd = original.call(this, file, ...args);
  if (String(file).includes('.upload-')) {
    fs.writeFileSync(${JSON.stringify(ready)}, 'ready');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
  return fd;
};
`)
    const controller = new AbortController()
    const reason = new Error('cancel active upload')
    let terminate: (() => void) | undefined
    let closed: Promise<void> | undefined
    let stopped = false
    const uploading = async (command: string, input?: string | Uint8Array): Promise<SshCommandResult> => {
      if (input === undefined) return await execute(command)
      return await new Promise((resolve, reject) => {
        const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'] })
        terminate = () => { child.kill('SIGKILL') }
        closed = new Promise<void>((finish) => { child.once('close', () => { stopped = true; finish() }) })
        const abort = (): void => { child.kill('SIGTERM') }
        controller.signal.addEventListener('abort', abort, { once: true })
        let stdout = ''
        let stderr = ''
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
        child.once('error', reject)
        child.once('close', (exitCode) => {
          controller.signal.removeEventListener('abort', abort)
          resolve({ exitCode, stdout, stderr })
        })
        child.stdin.on('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'EPIPE') reject(error) })
        child.stdin.end(input)
      })
    }
    const pending = bootstrapDaemon(uploading, config, bundle, release, controller.signal)
    const rejected = expect(pending).rejects.toBe(reason)
    try {
      await vi.waitFor(async () => { expect(await fs.readFile(ready, 'utf8')).toBe('ready') }, { timeout: 10_000 })
      controller.abort(reason)
      await rejected
      expect(stopped).toBe(true)
      await expect(fs.stat(config.daemonPath)).rejects.toMatchObject({ code: 'ENOENT' })
      // Forced termination may leave its private temporary file, which the test root owns.
      expect(await fs.readdir(join(root, "daemon folder's path"))).toEqual([expect.stringMatching(/^daemon\.js\.upload-/)])
    } finally {
      terminate?.()
      await closed
      await pending.catch((error: unknown) => {
        // The assertion above owns the bootstrap rejection; cleanup only waits for settlement.
        return error
      })
    }
  })

  it('converts runner failures and malformed process responses into bootstrap errors', async () => {
    const cause = new Error('ssh unavailable')
    await expect(bootstrapDaemon(async () => { throw cause }, config, bundle, release, active())).rejects.toMatchObject({ name: 'SshExecHostError', code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED', cause })
    for (const result of [
      { exitCode: 255, stdout: '', stderr: 'permission denied' },
      { exitCode: 0, stdout: 'not JSON', stderr: '' },
      { exitCode: 0, stdout: '{"status":"ready","nodeVersion":"24.22.3","daemonPath":"/test/daemon.js","unexpected":true}', stderr: '' },
      { exitCode: 0, stdout: '{"status":"error","nodeVersion":"24.22.3","daemonPath":"/test/daemon.js","code":"FOREIGN","message":"bad"}', stderr: '' },
    ]) await expect(bootstrapDaemon(async () => result, config, bundle, release, active())).rejects.toBeInstanceOf(SshExecHostError)
    // Every phase answers as a probe would, so the upload is refused for its answer.
    const probed = { status: 'missing', nodeVersion: '24.22.3', platform: 'linux', arch: 'x64', daemonPath: '/test/daemon.js', ripgrep: { path: '/test/rg', digest: null, writable: true, onPath: null } }
    await expect(bootstrapDaemon(async () => ({ exitCode: 0, stdout: JSON.stringify(probed), stderr: '' }), config, bundle, release, active())).rejects.toMatchObject({
      code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED', message: expect.stringContaining('a upload phase answered missing') as string,
    })
  })

  it('reports filesystem installation failures without changing an existing parent file', async () => {
    await fs.writeFile(join(root, "daemon folder's path"), 'parent is a file')
    await expect(bootstrapDaemon(run, config, bundle, release, active())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED' })
    expect(await fs.readFile(join(root, "daemon folder's path"), 'utf8')).toBe('parent is a file')
  })

  /** Start a registry whose answers follow `answers`, the last one repeating; records each requested path. */
  const registry = async (...answers: Answer[]): Promise<{ url: string; requested: string[] }> => {
    const requested: string[] = []
    const url = await serve(servers, (path) => {
      requested.push(path)
      return answers[Math.min(requested.length, answers.length) - 1]!
    })
    return { url, requested }
  }
  const ripgrepPath = (): string => join(root, "daemon folder's path", `rg-9.9.9-test-${target}`)
  const served: Answer = { status: 200, body: tarball }
  const missing: Answer = { status: 404, body: Buffer.from('not found') }

  it('downloads ripgrep on the destination beside the daemon, then reuses it without a download', async () => {
    const { url, requested } = await registry(served)
    // A trailing slash on the registry URL is not doubled.
    const settings = { ...config, ripgrepSources: [`${url}/`] as const }
    await expect(bootstrapDaemon(run, settings, bundle, pinnedRipgrep, active())).resolves
      .toEqual({ daemonPath: config.daemonPath, digest: bundle.digest, ripgrep: { path: ripgrepPath() } })
    expect(await fs.readFile(ripgrepPath())).toEqual(executable)
    expect((await fs.stat(ripgrepPath())).mode & 0o777).toBe(0o755)
    expect(requested).toEqual([tarballPath])
    expect(calls.map(call => call.input)).toEqual([undefined, bundle.source, undefined])
    expect((await execute(`${shellQuote(ripgrepPath())} --version`)).stdout).toBe('installed rg --version\n')
    await expect(bootstrapDaemon(run, settings, bundle, pinnedRipgrep, active())).resolves
      .toEqual({ daemonPath: config.daemonPath, digest: bundle.digest, ripgrep: { path: ripgrepPath() } })
    expect(calls).toHaveLength(4)
    expect(requested).toHaveLength(1)
  })

  /** Write an executable `rg` that prints `output` for any arguments, and return its path. */
  const writeRipgrep = async (directory: string, output: string): Promise<string> => {
    await fs.mkdir(directory, { recursive: true })
    const file = join(directory, 'rg')
    await fs.writeFile(file, `#!/bin/sh\necho ${shellQuote(output)}\n`, { mode: 0o700 })
    return file
  }

  it('uses the rg on the destination PATH from ripgrep 14.0.0 on, downloading and installing nothing', async () => {
    const { url, requested } = await registry(served)
    const onPath = await writeRipgrep(join(root, 'bin'), 'ripgrep 14.0.0 (rev 1234)')
    const settings = { ...config, ripgrepSources: [url] as const, ripgrepFile: join(root, 'absent offline rg') }
    await expect(bootstrapDaemon(run, settings, bundle, pinnedRipgrep, active())).resolves
      .toEqual({ daemonPath: config.daemonPath, digest: bundle.digest, ripgrep: { path: onPath } })
    // A release with no build for this target needs none either.
    await expect(bootstrapDaemon(run, settings, bundle, ripgrepRelease('9.9.9-test', { 'aix-ppc64': build }), active())).resolves
      .toMatchObject({ ripgrep: { path: onPath } })
    expect(requested).toEqual([])
    expect(calls.map(call => call.input)).toEqual([undefined, bundle.source, undefined])
    await expect(fs.lstat(ripgrepPath())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('passes over PATH entries that are relative or hold no executable rg file', async () => {
    await writeRipgrep(join(root, 'relative'), 'ripgrep 1.0.0')
    await fs.mkdir(join(root, 'holds a directory', 'rg'), { recursive: true })
    await fs.chmod(await writeRipgrep(join(root, 'holds a document'), 'ripgrep 2.0.0'), 0o600)
    const onPath = await writeRipgrep(join(root, 'later'), 'ripgrep 16.0.0')
    destination.path = ['relative', '', join(root, 'absent'), join(root, 'holds a directory'), join(root, 'holds a document'), join(root, 'later'), destination.path].join(delimiter)
    await expect(bootstrapDaemon(run, config, bundle, pinnedRipgrep, active())).resolves.toMatchObject({ ripgrep: { path: onPath } })
  })

  it.each([
    { label: 'reports a release before 14.0.0', script: 'echo "ripgrep 13.0.0"' },
    { label: 'reports another program', script: 'echo "rg 14.1.0, a different tool"' },
    { label: 'does not run', script: 'exit 1' },
    { label: 'does not answer in time', script: 'exec sleep 30' },
  ])('installs the pinned ripgrep when the rg on PATH $label', async ({ script }) => {
    const { url, requested } = await registry(served)
    // Only the first rg on PATH is asked: a later one that would do is not used.
    destination.path = [destination.path, join(root, 'later')].join(delimiter)
    await writeRipgrep(join(root, 'later'), 'ripgrep 14.1.0')
    await fs.writeFile(join(root, 'bin', 'rg'), `#!/bin/sh\n${script}\n`, { mode: 0o700 })
    const started = Date.now()
    const settings = { ...config, ripgrepSources: [url] as const, downloadStallTimeoutMs: 1000 }
    await expect(bootstrapDaemon(run, settings, bundle, pinnedRipgrep, active())).resolves
      .toEqual({ daemonPath: config.daemonPath, digest: bundle.digest, ripgrep: { path: ripgrepPath() } })
    expect(Date.now() - started).toBeLessThan(20_000)
    expect(requested).toEqual([tarballPath])
  })

  it('does not start the rg on PATH when it is given no release', async () => {
    const started = join(root, 'started')
    await fs.writeFile(join(root, 'bin', 'rg'), `#!/bin/sh\ntouch ${shellQuote(started)}\necho 'ripgrep 14.1.0'\n`, { mode: 0o700 })
    await expect(bootstrapDaemon(run, config, bundle, undefined, active())).resolves
      .toEqual({ daemonPath: config.daemonPath, digest: bundle.digest, ripgrep: undefined })
    await expect(fs.lstat(started)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('downloads on this host and uploads ripgrep over standard input when the destination cannot download it', async () => {
    const { url, requested } = await registry({ status: 503, body: Buffer.from('unavailable') }, served)
    await expect(bootstrapDaemon(run, { ...config, ripgrepSources: [url] }, bundle, pinnedRipgrep, active())).resolves
      .toEqual({ daemonPath: config.daemonPath, digest: bundle.digest, ripgrep: { path: ripgrepPath() } })
    expect(requested).toEqual([tarballPath, tarballPath])
    expect(calls.map(call => call.input)).toEqual([undefined, bundle.source, undefined, executable])
    expect(await fs.readFile(ripgrepPath())).toEqual(executable)
    expect((await fs.stat(ripgrepPath())).mode & 0o777).toBe(0o755)
  })

  it('tries later ripgrep sources on the destination before starting any host download', async () => {
    const first = await registry(missing)
    const second = await registry(served)
    const settings = { ...config, ripgrepSources: [first.url, second.url] as const }
    await expect(bootstrapDaemon(run, settings, bundle, pinnedRipgrep, active())).resolves.toMatchObject({
      ripgrep: { path: ripgrepPath() },
    })
    expect(first.requested).toEqual([tarballPath])
    expect(second.requested).toEqual([tarballPath])
    expect(calls.map(call => call.input)).toEqual([undefined, bundle.source, undefined, undefined])
    expect(await fs.readFile(ripgrepPath())).toEqual(executable)
  })

  it.each(['rejected', 255, null] as const)('stops ripgrep acquisition on SSH failure %s without another network request', async (result) => {
    const first = await registry(served)
    const second = await registry(served)
    let attempts = 0
    const unreachable = async (command: string, input?: string | Uint8Array): Promise<SshCommandResult> => {
      if (!command.includes('"mode":"ripgrep"')) return await run(command, input)
      attempts++
      if (result === 'rejected') throw new Error('SSH command unavailable')
      return { exitCode: result, stdout: '', stderr: 'SSH connection lost' }
    }
    const settings = { ...config, ripgrepSources: [first.url, second.url] as const }
    const { ripgrep } = await bootstrapDaemon(unreachable, settings, bundle, pinnedRipgrep, active())
    expect(ripgrep).toHaveProperty('failure', expect.stringMatching(/^ripgrep could not be installed on test-box; SSH/))
    expect(attempts).toBe(1)
    expect([...first.requested, ...second.requested]).toEqual([])
    await expect(fs.lstat(ripgrepPath())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each([
    { label: 'an unpinned executable', bytes: Buffer.from('wrong bytes'), error: 'ripgrep SHA-256 mismatch' },
    { label: 'a directory', bytes: undefined, error: 'must name a regular ripgrep executable' },
  ])('does not try the network or upload $label supplied as a local ripgrep file', async ({ bytes, error }) => {
    const { url, requested } = await registry(served)
    const ripgrepFile = join(root, 'offline rg')
    if (bytes === undefined) await fs.mkdir(ripgrepFile)
    else await fs.writeFile(ripgrepFile, bytes)
    const settings = { ...config, ripgrepSources: [url] as const, ripgrepFile }
    await expect(bootstrapDaemon(run, settings, bundle, pinnedRipgrep, active())).resolves.toMatchObject({
      ripgrep: { failure: expect.stringContaining(error) as string },
    })
    expect(calls.map(call => call.input)).toEqual([undefined, bundle.source])
    expect(requested).toEqual([])
    await expect(fs.lstat(ripgrepPath())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports a non-Error rejection from the offline file adapter without starting a download', async () => {
    const { url, requested } = await registry(served)
    const ripgrepFile = join(root, 'offline rg')
    vi.spyOn(fs, 'open').mockRejectedValueOnce('file read refused')
    await expect(bootstrapDaemon(run, { ...config, ripgrepSources: [url], ripgrepFile }, bundle, pinnedRipgrep, active()))
      .resolves.toMatchObject({ ripgrep: { failure: 'ripgrep could not be installed on test-box from bootstrap.ripgrep.file: file read refused' } })
    expect(requested).toEqual([])
    await expect(fs.lstat(ripgrepPath())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('connects without ripgrep when both downloads fail, naming both failures', async () => {
    const { url } = await registry(missing)
    const { daemonPath, ripgrep } = await bootstrapDaemon(run, { ...config, ripgrepSources: [url] }, bundle, pinnedRipgrep, active())
    expect(daemonPath).toBe(config.daemonPath)
    expect(ripgrep).toEqual({
      failure: 'ripgrep could not be installed on test-box; downloading on the destination failed: SSH daemon bootstrap on test-box: '
        + `Cannot download ${url}${tarballPath}: the registry answered HTTP 404; downloading on this host and uploading failed: `
        + `Cannot download ${url}${tarballPath}: the registry answered HTTP 404`,
    })
    await expect(fs.lstat(ripgrepPath())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses uploaded ripgrep bytes whose digest differs from the pinned one', async () => {
    const { url } = await registry({ status: 503, body: Buffer.from('unavailable') }, served)
    const corrupting = (command: string, input?: string | Uint8Array) =>
      run(command, input instanceof Uint8Array ? Buffer.concat([input, Buffer.from('corrupt')]) : input)
    const { ripgrep } = await bootstrapDaemon(corrupting, { ...config, ripgrepSources: [url] }, bundle, pinnedRipgrep, active())
    const mismatch = /uploading failed: SSH daemon bootstrap on test-box: ripgrep SHA-256 mismatch: expected [0-9a-f]{64}/
    expect(ripgrep).toEqual({ failure: expect.stringMatching(mismatch) as string })
    await expect(fs.lstat(ripgrepPath())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('names a destination whose platform and architecture the release has no build for, without downloading', async () => {
    const { url, requested } = await registry(served)
    const elsewhere = ripgrepRelease('9.9.9-test', { 'aix-ppc64': build })
    await expect(bootstrapDaemon(run, { ...config, ripgrepSources: [url] }, bundle, elsewhere, active())).resolves.toEqual({
      daemonPath: config.daemonPath, digest: bundle.digest,
      ripgrep: { failure: `test-box runs ${target}, for which @vscode/ripgrep 9.9.9-test has no build` },
    })
    expect(requested).toEqual([])
    expect(calls).toHaveLength(2)
  })

  it('replaces a symlink at the ripgrep path without following it', async () => {
    const { url } = await registry(served)
    await fs.mkdir(join(root, "daemon folder's path"))
    const linked = join(root, 'linked-target')
    await fs.writeFile(linked, 'kept')
    await fs.symlink(linked, ripgrepPath())
    await bootstrapDaemon(run, { ...config, ripgrepSources: [url] }, bundle, pinnedRipgrep, active())
    expect((await fs.lstat(ripgrepPath())).isFile()).toBe(true)
    expect(await fs.readFile(ripgrepPath())).toEqual(executable)
    expect(await fs.readFile(linked, 'utf8')).toBe('kept')
  })

  it('replaces a file at the ripgrep path whose digest differs from the pinned one', async () => {
    const { url, requested } = await registry(served)
    await fs.mkdir(join(root, "daemon folder's path"))
    await fs.writeFile(ripgrepPath(), 'a different executable', { mode: 0o755 })
    await expect(bootstrapDaemon(run, { ...config, ripgrepSources: [url] }, bundle, pinnedRipgrep, active())).resolves
      .toEqual({ daemonPath: config.daemonPath, digest: bundle.digest, ripgrep: { path: ripgrepPath() } })
    expect(requested).toEqual([tarballPath])
    expect(await fs.readFile(ripgrepPath())).toEqual(executable)
  })

  it('reports a directory at the ripgrep path without replacing it', async () => {
    const { url } = await registry(served)
    await fs.mkdir(ripgrepPath(), { recursive: true })
    const { daemonPath, ripgrep } = await bootstrapDaemon(run, { ...config, ripgrepSources: [url] }, bundle, pinnedRipgrep, active())
    expect(daemonPath).toBe(config.daemonPath)
    expect(ripgrep).toEqual({
      failure: expect.stringMatching(/^ripgrep could not be installed on test-box; downloading on the destination failed: /) as string,
    })
    expect((await fs.stat(ripgrepPath())).isDirectory()).toBe(true)
  })

  it.skipIf(process.getuid?.() === 0)('reports a daemon directory that admits no new file before downloading', async () => {
    const { url, requested } = await registry(served)
    await bootstrapDaemon(run, config, bundle, release, active())
    const directory = join(root, "daemon folder's path")
    await fs.chmod(directory, 0o555)
    try {
      await expect(bootstrapDaemon(run, { ...config, ripgrepSources: [url] }, bundle, pinnedRipgrep, active())).resolves.toEqual({
        daemonPath: config.daemonPath, digest: bundle.digest,
        ripgrep: { failure: `ripgrep cannot be installed on test-box, because ${directory} admits no new file` },
      })
      expect(requested).toEqual([])
    } finally {
      await fs.chmod(directory, 0o700)
    }
  })

  it('ends an installation that outlasts its budget and still returns the daemon', async () => {
    const { url } = await registry({ status: 503, body: Buffer.from('unavailable') }, served)
    // The upload never finishes; like a real runner, this one ends its command when the signal aborts.
    const stalling = async (command: string, input: string | Uint8Array | undefined, signal: AbortSignal) => {
      if (!(input instanceof Uint8Array)) return await run(command, input)
      calls.push({ command, input })
      return await new Promise<SshCommandResult>((_resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new Error('ssh terminated')) }, { once: true })
      })
    }
    const started = Date.now()
    const budget = { ...config, ripgrepSources: [url] as const, ripgrepSetupTimeoutMs: 1000 }
    const { daemonPath, ripgrep } = await bootstrapDaemon(stalling, budget, bundle, pinnedRipgrep, active())
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(daemonPath).toBe(config.daemonPath)
    const expired = /failed: the ripgrep setup did not finish within bootstrap\.ripgrep\.setupTimeoutMs \(1000 ms\)$/
    expect(ripgrep).toEqual({ failure: expect.stringMatching(expired) as string })
    expect(calls.at(-1)?.input).toEqual(executable)
  })

  it('stops at a cancellation while ripgrep installs', async () => {
    const controller = new AbortController()
    const reason = new Error('cancel ripgrep')
    const cancelling = async (command: string, input?: string | Uint8Array) => {
      if (command.includes('"mode":"ripgrep"')) {
        controller.abort(reason)
        throw reason
      }
      return await run(command, input)
    }
    await expect(bootstrapDaemon(cancelling, { ...config, ripgrepSources: ['http://127.0.0.1:9'] as const }, bundle, pinnedRipgrep, controller.signal))
      .rejects.toBe(reason)
  })

  it('loads the installed artifact banner and hashes its complete source', async () => {
    vi.spyOn(fs, 'readFile').mockResolvedValueOnce(bundle.source)
    await expect(loadDaemon()).resolves.toEqual(bundle)
  })

  it.each([
    'unrecognized\n',
    '// dsh-exec-host-daemon {\n',
    banner({ ...metadata, protocol: 1 }),
    banner({ ...metadata, capabilities: ['later', 'later'] }),
    `// dsh-exec-host-daemon ${JSON.stringify(metadata)}`,
    `// dsh-exec-host-daemon ${' '.repeat(4097)}\n`,
  ])('rejects a missing or invalid local daemon banner', async (invalid) => {
    vi.spyOn(fs, 'readFile').mockResolvedValueOnce(invalid)
    await expect(loadDaemon()).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED' })
  })

  it('preserves the cause when the installed daemon cannot be read', async () => {
    const cause = new Error('artifact missing')
    vi.spyOn(fs, 'readFile').mockRejectedValueOnce(cause)
    await expect(loadDaemon()).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED', cause })
  })
})
