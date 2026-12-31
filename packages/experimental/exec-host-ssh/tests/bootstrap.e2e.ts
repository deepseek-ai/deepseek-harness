import { existsSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { Context, FiberState } from '@deepseek-ai/cordis'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import * as SshExecHost from '../src/index.ts'
import { loadDaemon } from '../src/bootstrap/daemon.ts'

const artifact = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-exec-host/daemon.js'))
const fake = fileURLToPath(new URL('fixtures/fake-openssh.ts', import.meta.url))

describe.skipIf(process.platform === 'win32' || !existsSync(artifact))('SSH bootstrap with standalone deployment artifact', () => {
  it('installs the built daemon, executes it outside the repository, and reuses its verified file', async () => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-ssh-deploy-')))
    const owner = new Context()
    onTestFinished(async () => { await owner.fiber.dispose(); await rm(directory, { recursive: true, force: true }) })
    const key = randomBytes(32).toString('base64')
    const fingerprint = `SHA256:${createHash('sha256').update(Buffer.from(key, 'base64')).digest('base64').replace(/=+$/, '')}`
    const state = join(directory, 'state.json')
    await writeFile(join(directory, 'package.json'), JSON.stringify({ type: 'commonjs' }))
    await writeFile(state, JSON.stringify({ hostname: 'box.example', port: '22', userKnownHosts: join(directory, 'user_known_hosts'), keyType: 'ssh-ed25519', keyBase64: key }))
    await owner.use(LocalSubprocess)
    await owner.use(LocalSandbox, {})
    // The sandbox policy waits for the Session projections, which this composition does not mount.
    expect(await owner.use(SandboxPolicy, { mode: 'danger-full-access' }).settle()).toEqual({ state: FiberState.PENDING, inject: ['sessionProjections'] })
    await owner.use(ExecHostRegistry)
    const daemon = join(directory, "remote destination's", 'daemon.js')
    const config = SshExecHost.Config({
      host: 'box', handle: 'built-ssh', daemonPath: daemon, node: process.execPath,
      hostKeys: [fingerprint], knownHostsFile: join(directory, 'known_hosts'),
      ssh: [process.execPath, fake, 'ssh', state], sshKeygen: [process.execPath, fake, 'keygen', state],
      // fetch refuses port 9, so ripgrep installation fails at once and the daemon starts without it.
      bootstrap: { ripgrep: { sources: ['http://127.0.0.1:9'] } },
    })
    const bundle = await loadDaemon()
    await mkdir(join(directory, "remote destination's"))
    // A different build of the same release is replaced; the verified file is then reused unchanged.
    const other = `${bundle.source}// a different build of the same release\n`
    await writeFile(daemon, other)
    const first = owner.use(SshExecHost, config)
    await first
    const bytes = randomBytes(256 * 1024)
    const localPath = join(directory, 'local.bin')
    const remotePath = join(directory, "remote destination's", 'remote.bin')
    await writeFile(localPath, bytes)
    await owner.execHosts.copy(owner.execHosts.handle('built-ssh'), { direction: 'upload', localPath, remotePath }, {
      signal: new AbortController().signal, compression: true,
    })
    expect(await readFile(remotePath)).toEqual(bytes)
    const print = owner.execHosts.define(async (node: string, env) => {
      return (await env.exec([node, '-e', 'process.stdout.write("bootstrapped")'])).stdout
    }, { result: z.string() })
    const execute = () => print(owner.execHosts.handle('built-ssh'), process.execPath, { signal: new AbortController().signal })
    await expect(execute()).resolves.toBe('bootstrapped')
    expect(await readFile(daemon, 'utf8')).toBe(bundle.source)
    const manifest = z.object({ version: z.string() }).parse(JSON.parse(await readFile(new URL('../../exec-host/package.json', import.meta.url), 'utf8')))
    expect(bundle.version).toBe(manifest.version)
    expect([bundle.protocol, bundle.capabilities]).toEqual([{ major: 2, minor: 0 }, []])
    const installed = await stat(daemon)
    await first.dispose()
    await owner.use(SshExecHost, config)
    await expect(execute()).resolves.toBe('bootstrapped')
    expect((await stat(daemon)).mtimeMs).toBe(installed.mtimeMs)
  })
})
