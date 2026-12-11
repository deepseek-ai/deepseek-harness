import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  probeRuntimeTarget, runtimeCommand, type RuntimeCommandRunner, type RuntimeOperation, type RuntimeTarget,
} from '../src/bootstrap/runtime-platform.ts'
import { destinationPath } from './fixtures/destination-path.ts'
import { installerArguments } from './fixtures/installer.ts'

const linux: RuntimeTarget = { platform: 'linux', arch: 'x64', distribution: 'linux-x64' }
const win32: RuntimeTarget = { platform: 'win32', arch: 'x64', distribution: 'win-x64' }
const result = (stdout: string, exitCode: number | null = 0) => ({ stdout, stderr: '', exitCode })
const signal = () => new AbortController().signal
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function runWith(...answers: ReturnType<typeof result>[]) {
  return vi.fn<RuntimeCommandRunner>(async () => answers.shift() ?? result('', 1))
}

describe('SSH runtime destination detection', () => {
  it.each([
    ['Darwin\nx86_64\n', 'darwin', 'x64', 'darwin-x64'], ['Darwin\narm64\n', 'darwin', 'arm64', 'darwin-arm64'],
    ['Linux\nx86_64\n', 'linux', 'x64', 'linux-x64'], ['Linux\nx86_64\nmusl\n', 'linux', 'x64', 'linux-x64-musl'],
    ['Linux\naarch64\n', 'linux', 'arm64', 'linux-arm64'], ['Linux\naarch64\nmusl\n', 'linux', 'arm64', 'linux-arm64-musl'],
    ['Linux\nppc64le\n', 'linux', 'ppc64', 'linux-ppc64le'], ['Linux\ns390x\n', 'linux', 's390x', 'linux-s390x'],
    ['Linux\narmv7l\n', 'linux', 'arm', 'linux-armv7l'], ['Linux\nriscv64\n', 'linux', 'riscv64', 'linux-riscv64'],
  ])('maps %s to %s on %s', async (stdout, platform, arch, distribution) => {
    const run = runWith(result(stdout))
    await expect(probeRuntimeTarget(run, signal())).resolves.toEqual({ platform, arch, distribution })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it.each(['x64', 'arm64'])('uses PowerShell to identify native Windows %s', async (arch) => {
    const run = runWith(result('', 1), result(`${arch}\r\n`))
    await expect(probeRuntimeTarget(run, signal())).resolves.toEqual({ platform: 'win32', arch, distribution: `win-${arch}` })
    expect(run.mock.calls[1]?.[0]).toMatch(/^powershell\.exe .* -EncodedCommand /)
  })

  it('uses the Windows probe when the login shell reports a Unix compatibility layer', async () => {
    const run = runWith(result('MINGW64_NT-10.0\nx86_64\n'), result('arm64\r\n'))
    await expect(probeRuntimeTarget(run, signal())).resolves.toEqual({ platform: 'win32', arch: 'arm64', distribution: 'win-arm64' })
  })

  it('reports the Node on PATH with the target, and does not look for one beside a configured Node executable', async () => {
    const posix = runWith(result('Linux\nx86_64\nmusl\nnode 24.22.3 /opt/node dir/bin/node\n'))
    await expect(probeRuntimeTarget(posix, signal())).resolves.toEqual({
      platform: 'linux', arch: 'x64', distribution: 'linux-x64-musl', node: { path: '/opt/node dir/bin/node', version: '24.22.3' },
    })
    expect(posix.mock.calls[0]?.[0]).toContain('command -v node')
    const windows = runWith(result('', 1), result('arm64\r\nnode 26.14.0 C:\\Program Files\\nodejs\\node.exe\r\n'))
    await expect(probeRuntimeTarget(windows, signal())).resolves.toEqual({
      platform: 'win32', arch: 'arm64', distribution: 'win-arm64', node: { path: 'C:\\Program Files\\nodejs\\node.exe', version: '26.14.0' },
    })
    const script = (command: string) => Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le')
    expect(script(windows.mock.calls[1]![0])).toContain('Get-Command -Name node.exe')
    // A name that is not an absolute path on the destination is not an executable to start.
    for (const stdout of ['Darwin\narm64\nnode 24.22.3 node\n', 'Linux\nx86_64\nnode 24.22.3 C:\\node.exe\n']) {
      await expect(probeRuntimeTarget(runWith(result(stdout)), signal())).resolves.not.toHaveProperty('node')
    }
    // A node that prints no version, or several lines, leaves the target as detected and without a Node.
    for (const lookup of ['node  /usr/bin/node\n', 'node a banner\n24.22.3 /usr/bin/node\n']) {
      await expect(probeRuntimeTarget(runWith(result(`Linux\nx86_64\n${lookup}`)), signal())).resolves
        .toEqual({ platform: 'linux', arch: 'x64', distribution: 'linux-x64' })
      const windows = runWith(result('', 1), result(`x64\r\n${lookup.replaceAll('\n', '\r\n')}`))
      await expect(probeRuntimeTarget(windows, signal())).resolves.toEqual({ platform: 'win32', arch: 'x64', distribution: 'win-x64' })
    }
    const configured = runWith(result('Linux\nx86_64\n'), result('', 1), result('x64\r\n'))
    await probeRuntimeTarget(configured, signal(), true)
    await probeRuntimeTarget(configured, signal(), true)
    expect(configured.mock.calls[0]?.[0]).not.toContain('command -v node')
    expect(script(configured.mock.calls[2]![0])).not.toContain('Get-Command')
  })

  it('admits a target without a managed Node build when its PATH has a Node', async () => {
    const node = { path: '/usr/local/bin/node', version: '24.22.3' }
    await expect(probeRuntimeTarget(runWith(result('FreeBSD\namd64\nnode 24.22.3 /usr/local/bin/node\n')), signal()))
      .resolves.toEqual({ platform: 'posix', arch: 'amd64', distribution: '', node })
    await expect(probeRuntimeTarget(runWith(result('DSH_POSIX_UNAME_UNAVAILABLE\nnode 24.22.3 /usr/local/bin/node\n', 1)), signal()))
      .resolves.toEqual({ platform: 'posix', arch: '', distribution: '', node })
    await expect(probeRuntimeTarget(runWith(result('', 1), result('x86\r\nnode 24.22.3 C:\\nodejs\\node.exe\r\n')), signal()))
      .resolves.toEqual({ platform: 'win32', arch: 'x86', distribution: '', node: { path: 'C:\\nodejs\\node.exe', version: '24.22.3' } })
    // A lookup line whose path cannot be started leaves the target without a Node.
    await expect(probeRuntimeTarget(runWith(result('FreeBSD\namd64\nnode 24.22.3 node\n')), signal()))
      .rejects.toMatchObject({ code: 'EXEC_HOST_SSH_NODE_UNSUPPORTED', message: expect.stringContaining('FreeBSD amd64') as string })
  })

  it('allows an explicit Node executable on an unmanaged SSH shell only by request', async () => {
    await expect(probeRuntimeTarget(runWith(result('FreeBSD\namd64\n')), signal()))
      .rejects.toMatchObject({ code: 'EXEC_HOST_SSH_NODE_UNSUPPORTED' })
    await expect(probeRuntimeTarget(runWith(result('FreeBSD\namd64\n')), signal(), true))
      .resolves.toEqual({ platform: 'posix', arch: 'amd64', distribution: '' })
    await expect(probeRuntimeTarget(runWith(result('', 1), result('x86\r\n')), signal(), true))
      .resolves.toEqual({ platform: 'win32', arch: 'x86', distribution: '' })
    await expect(probeRuntimeTarget(runWith(result('', 1), result('', 1)), signal(), true))
      .rejects.toMatchObject({ code: 'EXEC_HOST_SSH_NODE_UNSUPPORTED' })
    await expect(probeRuntimeTarget(runWith(result('Linux\ni686\n')), signal(), true))
      .resolves.toEqual({ platform: 'posix', arch: 'i686', distribution: '' })
    await expect(probeRuntimeTarget(runWith(result('Darwin\n')), signal(), true))
      .rejects.toMatchObject({ code: 'EXEC_HOST_SSH_NODE_UNSUPPORTED' })
    await expect(probeRuntimeTarget(runWith(result('')), signal(), true))
      .rejects.toMatchObject({
        code: 'EXEC_HOST_SSH_NODE_UNSUPPORTED',
        message: 'No managed Node target for unknown OS unknown architecture. Configure a supported Node executable.',
      })
    await expect(probeRuntimeTarget(runWith(result('', 1), result('x86')), signal()))
      .rejects.toMatchObject({ code: 'EXEC_HOST_SSH_NODE_UNSUPPORTED' })
  })

  it('treats uname failure as a POSIX shell only for an explicit Node executable', async () => {
    const noUname = result('DSH_POSIX_UNAME_UNAVAILABLE\n', 1)
    const managed = runWith(noUname)
    await expect(probeRuntimeTarget(managed, signal()))
      .rejects.toMatchObject({
        code: 'EXEC_HOST_SSH_NODE_UNSUPPORTED',
        message: 'Cannot detect a managed Node target without uname. Install uname or configure a supported Node executable.',
      })
    expect(managed).toHaveBeenCalledTimes(1)
    await expect(probeRuntimeTarget(runWith(noUname), signal(), true))
      .resolves.toEqual({ platform: 'posix', arch: '', distribution: '' })
  })

  it.each([255, null])('reports SSH outcome %s without starting another probe', async (code) => {
    const run = runWith(result('', code), result('x64'))
    await expect(probeRuntimeTarget(run, signal())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED' })
    expect(run).toHaveBeenCalledTimes(1)
    await expect(probeRuntimeTarget(runWith(result('', 1), result('', code)), signal()))
      .rejects.toMatchObject({ code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED' })
  })

  it('does not try PowerShell after the caller cancels uname', async () => {
    const stop = new AbortController()
    const reason = new Error('cancelled test')
    const run = vi.fn<RuntimeCommandRunner>(async () => { stop.abort(reason); return result('', 1) })
    await expect(probeRuntimeTarget(run, stop.signal)).rejects.toBe(reason)
    expect(run).toHaveBeenCalledTimes(1)
  })
})

const key = '24.22.3-test-abcdef'
const version = '24.22.3'
const entry = Buffer.from(`#!/bin/sh\ncase "$1" in --version) printf 'v${version}\\n' ;; -p) printf 'linux/x64\\n' ;; *) exit 1 ;; esac\n`)
const upload = { kind: 'upload' } as const
const options = { kind: 'install', key, version, maxBytes: 1024 } as const
const success = (process: SpawnSyncReturns<string>): string => {
  expect(process.error).toBeUndefined()
  expect(process.signal).toBeNull()
  expect(process.status, process.stderr).toBe(0)
  return process.stdout
}

async function temporaryProfile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-node-runtime-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return realpath(dir)
}

describe.skipIf(process.platform === 'win32')('POSIX pre-Node commands', () => {
  it('recognizes a real POSIX shell whose PATH has no uname', async () => {
    const root = await temporaryProfile()
    const run = vi.fn<RuntimeCommandRunner>(async (command) => {
      const child = spawnSync('/bin/sh', ['-c', command], { env: { ...process.env, PATH: root }, encoding: 'utf8', timeout: 10_000 })
      expect(child.error).toBeUndefined()
      expect(child.signal).toBeNull()
      return { exitCode: child.status, stdout: child.stdout, stderr: child.stderr }
    })
    await expect(probeRuntimeTarget(run, signal(), true)).resolves.toEqual({ platform: 'posix', arch: '', distribution: '' })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('finds the node a real POSIX shell starts from PATH, and none when that node does not run', async () => {
    const bin = join(await temporaryProfile(), "destination's bin")
    const probe = async (path: string): Promise<RuntimeTarget> => await probeRuntimeTarget(async (command) => {
      const child = spawnSync('/bin/sh', ['-c', command], { env: { ...process.env, PATH: path }, encoding: 'utf8', timeout: 10_000 })
      expect(child.error).toBeUndefined()
      return { exitCode: child.status, stdout: child.stdout, stderr: child.stderr }
    }, signal())
    const node = '[ "$*" = "-p process.versions.node" ] && echo 26.14.0'
    const found = await probe(destinationPath(bin, { node }))
    expect(found.node).toEqual({ path: join(bin, 'node'), version: '26.14.0' })
    // A node that fails, prints no version or prints several lines leaves the same target without a Node.
    const { node: _node, ...target } = found
    for (const script of [undefined, 'exit 0', 'echo "a banner"; echo 26.14.0']) {
      expect(await probe(destinationPath(bin, script === undefined ? {} : { node: script }))).toEqual(target)
    }
    // Without uname the shell still reports its Node, which is all such a target can start.
    await writeFile(join(bin, 'uname'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
    expect(await probe(destinationPath(bin, { node }))).toEqual({ platform: 'posix', arch: '', distribution: '', node: { path: join(bin, 'node'), version: '26.14.0' } })
  })

  it('publishes verified executable bytes and disregards an incomplete or corrupted cache', async () => {
    const root = await temporaryProfile()
    const home = join(root, "remote user's home")
    const target = join(home, '.cache', 'dsh', 'daemon', 'node', key, 'node')
    const env = { ...process.env, HOME: home }
    const run = (op: RuntimeOperation, input?: Buffer) =>
      spawnSync('/bin/sh', ['-c', runtimeCommand(linux, op)], { env, input, encoding: 'utf8', timeout: 10_000 })
    const cache = { kind: 'cached', key } as const
    const install = { ...options, acquisition: upload, digest: hash(entry) }
    expect(success(run(cache))).toBe('')
    const badHash = run({ ...install, digest: '0'.repeat(64) }, entry)
    expect(badHash.status).toBe(1)
    expect(badHash.stderr).toContain('SHA-256 mismatch')
    const oversized = run({ ...install, maxBytes: entry.length - 1 }, entry)
    expect(oversized.status).toBe(1)
    expect(oversized.stderr).toContain('too large')
    const wrongVersion = run({ ...install, version: '25.0.0' }, entry)
    expect(wrongVersion.status).toBe(1)
    expect(wrongVersion.stderr).toContain('did not report the requested version')
    const arm = Buffer.from(entry.toString().replace('linux/x64', 'linux/arm64'))
    const wrongArch = run({ ...install, digest: hash(arm) }, arm)
    expect(wrongArch.status).toBe(1)
    expect(wrongArch.stderr).toContain('does not match the target platform and architecture')
    expect(success(run(cache))).toBe('')
    expect(success(run(install, entry))).toBe(`${target}\n`)
    expect(await readFile(target)).toEqual(entry)
    expect((await stat(target)).mode & 0o777).toBe(0o700)
    expect(await readdir(join(target, '..'))).toEqual(['node', 'node.sha256'])
    expect(success(run({ ...cache, digest: hash(entry) }))).toBe(`${target}\n`)
    const corrupted = Buffer.from('corrupted bytes')
    await writeFile(target, corrupted)
    expect(success(run(cache))).toBe('')
    await writeFile(`${target}.sha256`, hash(corrupted))
    expect(success(run({ ...cache, digest: hash(entry) }))).toBe('')
    await writeFile(`${target}.sha256`, hash(entry))
    expect(success(run(cache))).toBe('')
    expect(success(run(install, entry))).toBe(`${target}\n`)
    expect(success(run(cache))).toBe(`${target}\n`)
  })

  it('requests HTTPS explicitly and installs only the exact archive member', async () => {
    const root = await temporaryProfile()
    const bin = join(root, 'bin')
    await mkdir(bin)
    const curl = join(bin, 'curl')
    await writeFile(curl, `#!/bin/sh
[ "$1" = -q ] || exit 55
while [ "$#" -gt 0 ]; do
  case "$1" in
    --proto|--proto-redir) [ "$2" = '=https' ] || exit 55; shift ;;
    --url) [ "$2" = "$EXPECTED_URL" ] || exit 56; shift ;;
    --head) exit 0 ;;
    --output) [ "$2" = '-' ] || exit 58; cat "$FIXTURE_PAYLOAD"; exit "\${FIXTURE_CURL_STATUS:-0}" ;;
  esac
  shift
done
exit 57
`)
    await chmod(curl, 0o700)
    const bundle = "test release's"
    const member = `${bundle}/bin/node`
    const archive = join(root, 'payload.tar.gz')
    await mkdir(join(root, bundle, 'bin'), { recursive: true })
    await writeFile(join(root, member), entry)
    await writeFile(join(root, bundle, 'unrelated'), 'must not be materialized')
    success(spawnSync('tar', ['-czf', archive, '-C', root, bundle], { encoding: 'utf8', timeout: 10_000 }))
    const request = { url: "https://test.invalid/version/asset's.gz", timeoutSeconds: 1 }
    const env = { ...process.env, HOME: root, TMPDIR: root, PATH: `${bin}:${process.env.PATH}`, EXPECTED_URL: request.url, FIXTURE_PAYLOAD: archive }
    const run = (operation: RuntimeOperation, overrides?: NodeJS.ProcessEnv) =>
      spawnSync('/bin/sh', ['-c', runtimeCommand(linux, operation)], { env: { ...env, ...overrides }, encoding: 'utf8', timeout: 10_000 })
    expect(success(run({ ...request, kind: 'probeSource' }))).toBe('')
    const executable = success(run({
      ...options, archiveMember: member, digest: hash(await readFile(archive)), acquisition: { ...request, kind: 'download', idleMs: 5000 },
    })).trim()
    expect(await readFile(executable)).toEqual(entry)
    expect(await readdir(join(executable, '..'))).toEqual(['node', 'node.sha256'])
    const checksumFile = join(root, 'manifest')
    const manifest = `${hash(entry)}  ${member}\n`
    await writeFile(checksumFile, manifest)
    expect(success(run({ ...request, kind: 'manifest' }, { FIXTURE_PAYLOAD: checksumFile }))).toBe(manifest)
    const failedCurl = run({ ...request, kind: 'manifest' }, { FIXTURE_PAYLOAD: checksumFile, FIXTURE_CURL_STATUS: '18' })
    expect(failedCurl.status).toBe(1)
    expect(failedCurl.stdout).toBe('')
    expect(failedCurl.stderr).toContain('curl exit 18')
    await writeFile(checksumFile, Buffer.alloc(65536, 0x41))
    expect(success(run({ ...request, kind: 'manifest' }, { FIXTURE_PAYLOAD: checksumFile }))).toHaveLength(65536)
    await writeFile(checksumFile, Buffer.alloc(65537, 0x41))
    const tooBig = run({ ...request, kind: 'manifest' }, { FIXTURE_PAYLOAD: checksumFile })
    expect(tooBig.status).toBe(1)
    expect(tooBig.stdout).toBe('')
    expect(tooBig.stderr).toContain('Node runtime payload is too large')
  })
})

describe('installer commands', () => {
  const download = { kind: 'download', url: 'https://npmmirror.com/mirrors/node/v24.22.3/win-x64/node.exe', timeoutSeconds: 20, idleMs: 5000 } as const
  const operations: RuntimeOperation[] = [
    { kind: 'probeSource', timeoutSeconds: 3, url: "https://example.test/node's.exe" },
    { kind: 'manifest', url: 'https://nodejs.org/dist/v24.22.3/SHASUMS256.txt', timeoutSeconds: 3 },
    { kind: 'cached', key }, { kind: 'cached', key, digest: hash(entry) },
    { ...options, digest: hash(entry), acquisition: upload }, { ...options, digest: hash(entry), archiveMember: 'node/bin/node', acquisition: download },
  ]
  /** The PowerShell lines before the installer, and the installer the command carries. */
  const windowsParts = (command: string) => {
    const script = Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le')
    const deflated = /FromBase64String\('([^']+)'\)/.exec(script)![1]!
    return { prefix: script.slice(script.indexOf('\n')), installer: inflateRawSync(Buffer.from(deflated, 'base64')).toString('utf8') }
  }

  it('passes each operation to one static installer as arguments', () => {
    const posix = operations.map(operation => runtimeCommand(linux, operation))
    expect(new Set(posix.map(command => command.slice(0, command.indexOf("'dsh-node-installer'")))).size).toBe(1)
    const windows = operations.map(operation => runtimeCommand(win32, operation))
    expect(new Set(windows.map(command => JSON.stringify(windowsParts(command)))).size).toBe(1)
    const expected = [
      ['probe', "https://example.test/node's.exe", '3'],
      ['manifest', 'https://nodejs.org/dist/v24.22.3/SHASUMS256.txt', '3', '65536'],
      ['cached', key, ''], ['cached', key, hash(entry)],
      ['install', key, version, hash(entry), '1024', '', 'linux/x64', '', '', ''],
      ['install', key, version, hash(entry), '1024', 'node/bin/node', 'linux/x64', download.url, '20', '5'],
    ]
    expect(posix.map(installerArguments)).toEqual(expected)
    expect(windows.map(installerArguments)).toEqual(expected.map(args => args.map(arg => arg.replace('linux/x64', 'win32/x64'))))
  })

  it('bounds Windows downloads with curl and hashes without optional modules', () => {
    const { installer } = windowsParts(runtimeCommand(win32, operations[0]!))
    expect(installer).toContain("Fetch $a[1] $a[2] @('--head', '--output', 'NUL')")
    expect(installer).toContain('--proto =https --proto-redir =https')
    expect(installer).toContain('Bounded Node runtime downloads require curl 8.4.0 or newer')
    expect(installer).toContain("@('--connect-timeout', $idle, '--speed-limit', '1', '--speed-time', $idle)")
    expect(installer).toContain('[Security.Cryptography.SHA256]::Create()')
    expect(installer).not.toContain('Get-FileHash')
  })

  it('bounds Windows installer commands for cmd.exe', () => {
    const install = { ...options, key: `${version}-win-x64-${'0'.repeat(64)}`, digest: hash(entry) }
    expect(runtimeCommand(win32, { ...install, acquisition: download }).length).toBeLessThan(8000)
    expect(runtimeCommand(win32, { ...install, acquisition: upload }).length).toBeLessThan(8000)
    expect(() => runtimeCommand(win32, { ...install, acquisition: { ...download, url: `${download.url}/${'0'.repeat(8000)}` } }))
      .toThrow('Configure a shorter Node runtime source URL')
  })
})

describe('Windows pre-Node commands', () => {
  it.skipIf(process.platform !== 'win32')('finds the node.exe Windows PowerShell starts from PATH, and none when it is absent or fails', async () => {
    const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
    const withoutNode = `${system};${join(system, 'WindowsPowerShell', 'v1.0')}`
    const probe = async (env: NodeJS.ProcessEnv): Promise<RuntimeTarget> => await probeRuntimeTarget(async (command) => {
      // The Windows OpenSSH command shell does not run the POSIX probe.
      if (!command.startsWith('powershell.exe ')) return result('', 1)
      const [bin, ...argv] = command.split(' ')
      const child = spawnSync(bin!, argv, { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 20_000 })
      expect(child.error).toBeUndefined()
      return { exitCode: child.status, stdout: child.stdout, stderr: child.stderr }
    }, signal())
    const withNode = `${dirname(process.execPath)};${withoutNode}`
    const target = await probe({ PATH: withNode })
    expect(target).toMatchObject({ platform: 'win32', node: { version: process.versions.node } })
    expect(target.node?.path.toLowerCase()).toBe(process.execPath.toLowerCase())
    expect(await probe({ PATH: withoutNode })).not.toHaveProperty('node')
    // Node exits with a failure before it evaluates anything when a preloaded module is missing.
    const failing = await probe({ PATH: withNode, NODE_OPTIONS: '--require ./dsh-absent-preload.cjs' })
    expect(failing).toMatchObject({ platform: 'win32' })
    expect(failing).not.toHaveProperty('node')
  })

  it.skipIf(process.platform !== 'win32')('reports unreachable probe and manifest sources and removes the staging directory', async () => {
    const temp = await temporaryProfile()
    const env = { ...process.env, TEMP: temp, TMP: temp }
    const run = (operation: RuntimeOperation) => {
      const [bin, ...argv] = runtimeCommand(win32, operation).split(' ')
      return spawnSync(bin!, argv, { env, encoding: 'utf8', timeout: 20_000 })
    }
    const request = { url: 'https://127.0.0.1:9/v24.22.3/SHASUMS256.txt', timeoutSeconds: 3 }
    const probe = run({ ...request, kind: 'probeSource' })
    expect(probe.error).toBeUndefined()
    expect(probe.status).toBe(1)
    const manifest = run({ ...request, kind: 'manifest' })
    expect(manifest.error).toBeUndefined()
    expect(manifest.status).not.toBe(0)
    expect(manifest.stdout).toBe('')
    expect(await readdir(temp)).toEqual([])
  })

  it.skipIf(process.platform !== 'win32')('uploads raw executable bytes and verifies the Windows cache receipt', async () => {
    const root = await temporaryProfile()
    const home = join(root, 'Unicode 用户 profile')
    await mkdir(home)
    const env = { ...process.env, USERPROFILE: home }
    const run = (op: RuntimeOperation, input?: Buffer) => {
      const [bin, ...argv] = runtimeCommand({ ...win32, arch: process.arch }, op).split(' ')
      return spawnSync(bin!, argv, { env, input, encoding: 'utf8', timeout: 20_000 })
    }
    const cache = { kind: 'cached', key } as const
    expect(success(run(cache))).toBe('')
    const bytes = await readFile(process.execPath)
    const digest = hash(bytes)
    const install = { ...options, version: process.versions.node, maxBytes: bytes.length, digest, acquisition: upload }
    const exe = success(run(install, bytes)).trim()
    expect(exe).toBe(join(home, '.cache', 'dsh', 'daemon', 'node', key, 'node.exe'))
    expect(hash(await readFile(exe))).toBe(digest)
    expect(success(run({ ...cache, digest })).trim()).toBe(exe)
    const corrupted = Buffer.from('corrupted Windows executable')
    await writeFile(exe, corrupted)
    expect(success(run(cache))).toBe('')
    await writeFile(`${exe}.sha256`, hash(corrupted))
    expect(success(run({ ...cache, digest }))).toBe('')
    expect(success(run(install, bytes)).trim()).toBe(exe)
    expect(hash(await readFile(exe))).toBe(digest)
    expect(await readdir(join(exe, '..'))).toEqual(['node.exe', 'node.exe.sha256'])
  })
})
