import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { bootstrapDaemon, type DaemonBundle } from '../src/bootstrap/daemon.ts'
import { powershellCommand, powershellLiteral, remoteCommand } from '../src/openssh.ts'
import { gzipTar, integrityOf, ripgrepRelease } from './fixtures/tarball.ts'

function invocation(command: string, native: boolean): [string, string[]] {
  // Match the default Windows OpenSSH command shell before PowerShell starts.
  if (native) return [process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', command]]
  // Replay Node on other hosts; only the native case exercises ProcessStartInfo and shell parsing.
  const encodedScript = /^powershell\.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/=]+)$/.exec(command)?.[1]
  if (encodedScript === undefined) throw new Error('expected an encoded PowerShell command')
  const script = Buffer.from(encodedScript, 'base64').toString('utf16le')
  const nodeArguments = /^\$start\.Arguments = '--input-type=(module|commonjs) -e "([^"]+)" ([A-Za-z0-9+/=]+)'$/m
  const [, format, evaluator, source] = nodeArguments.exec(script) ?? []
  if (format === undefined || evaluator === undefined || source === undefined) throw new Error('expected arguments for a standalone Node process')
  return [process.execPath, [`--input-type=${format}`, '-e', evaluator.replaceAll("''", "'"), source]]
}

function execute(command: string, input: string | Uint8Array | undefined, native: boolean) {
  const [program, args] = invocation(command, native)
  // The replayed destination is this machine, whose own rg an empty PATH keeps out of the bootstrap.
  const env = native ? process.env : { ...process.env, PATH: '' }
  const result = spawnSync(program, args, { input, timeout: 10_000, windowsVerbatimArguments: native, env })
  if (result.error !== undefined) throw result.error
  return result
}

function exchange(command: string, payload: Uint8Array, expectedOutput: number, native: boolean): Promise<Buffer> {
  const [program, args] = invocation(command, native)
  return new Promise((resolve, reject) => {
    const child = execFile(program, args, { encoding: 'buffer', timeout: 10_000, windowsVerbatimArguments: native }, (error, stdout, stderr) => {
      if (error === null) resolve(stdout)
      else reject(new Error(`Daemon byte round trip failed: ${stderr.toString()}`, { cause: error }))
    })
    let received = 0
    child.stdout?.on('data', (bytes: Buffer) => {
      received += bytes.length
      // The real daemon cannot require EOF before answering a request.
      if (received >= expectedOutput) child.stdin?.end()
    })
    child.stdin?.on('error', () => { child.kill() })
    child.stdin?.write(payload)
  })
}

it('keeps literal data out of the Windows login shell command', () => {
  const text = "C:\\name with 'curly’ and %path% & punctuation\\node.exe"
  const script = `Write-Output ${powershellLiteral(text)}`
  const encoded = powershellCommand(script).split(' ').at(-1) ?? ''
  expect(script).toBe("Write-Output 'C:\\name with ''curly’’ and %path% & punctuation\\node.exe'")
  expect(Buffer.from(encoded, 'base64').toString('utf16le')).toBe(script)
})

const lanes = [{ name: 'Node replay', native: false }, ...process.platform === 'win32' ? [{ name: 'cmd.exe and Windows PowerShell', native: true }] : []]
it.each(lanes)('installs a daemon and preserves binary stdin and stdout through $name', async ({ native }) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-win-launch-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  await writeFile(join(root, 'package.json'), '{"type":"commonjs"}')
  const directory = join(root, "spaces and 'quote’ & punctuation Ω")
  await mkdir(directory)
  const daemonPath = join(directory, 'daemon.js')
  const metadata = { version: '1.2.3', protocol: { major: 1, minor: 1 }, capabilities: [], node: process.versions.node }
  const target = `${process.platform}-${process.arch}`
  const ripgrep = join(directory, `rg-${metadata.version}-${target}`)
  const source = `// dsh-exec-host-daemon ${JSON.stringify(metadata)}\n` + `/* ${'large É\n'.repeat(3000)} */\n` + `
    import { stdin, stdout } from 'node:process';
    stdout.write(JSON.stringify(process.argv.slice(1)) + '\\n');
    stdin.pipe(stdout);
  `
  const bundle: DaemonBundle = { ...metadata, source, digest: createHash('sha256').update(source).digest('hex') }
  const config = {
    shell: 'windows' as const, host: 'test-box', node: process.execPath, daemonPath,
    ripgrepSources: ['http://127.0.0.1:9'] as const, downloadTimeoutMs: 10_000, downloadStallTimeoutMs: 5000, ripgrepSetupTimeoutMs: 20_000,
  }
  const phases: string[] = []
  const run = (command: string, input?: string | Uint8Array) => {
    expect(command.length).toBeLessThan(8191)
    if (!(input instanceof Uint8Array)) throw new Error('expected bootstrap stdin bytes')
    const bytes = Buffer.from(input)
    const { request } = JSON.parse(bytes.subarray(0, bytes.indexOf(10)).toString()) as { request: { mode: string; download?: object } }
    phases.push(request.mode)
    if (request.download !== undefined) return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'Registry unreachable on destination' })
    const { status, stdout, stderr } = execute(command, input, native)
    return Promise.resolve({ exitCode: status, stdout: stdout.toString(), stderr: stderr.toString().trim() })
  }
  const signal = new AbortController().signal
  const installed = await bootstrapDaemon(run, config, bundle, undefined, signal)
  expect(await readFile(daemonPath, 'utf8')).toBe(source)
  expect(await bootstrapDaemon(run, config, bundle, undefined, signal)).toEqual(installed)
  expect(phases).toEqual(['probe', 'upload', 'probe'])

  const executable = Buffer.from([0xff, 0, 0x0a, 0x80])
  const tarball = gzipTar([{ name: 'package/bin/rg', body: executable }])
  const build = { integrity: integrityOf(tarball), sha256: createHash('sha256').update(executable).digest('hex') }
  const registry = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(Uint8Array.from(tarball)))
  try {
    const boot = await bootstrapDaemon(run, config, bundle, ripgrepRelease(metadata.version, { [target]: build }), signal)
    expect(boot.ripgrep).toEqual({ path: ripgrep })
    expect(registry).toHaveBeenCalledTimes(1)
  } finally {
    registry.mockRestore()
  }
  expect(await readFile(ripgrep)).toEqual(executable)

  const payload = Uint8Array.from({ length: 131_072 }, (_, index) => index % 256)
  const command = remoteCommand({ ...config, ...installed, ripgrep })
  const header = Buffer.from(`${JSON.stringify([daemonPath, 'serve', '--stdio', '--ripgrep', ripgrep])}\n`)
  const output = await exchange(command, payload, header.length + payload.length, native)
  expect(output).toEqual(Buffer.concat([header, payload]))

  await writeFile(daemonPath, source + '// changed after verification\n')
  const changed = execute(command, undefined, native)
  expect(changed.status).toBe(1)
  expect(changed.stderr.toString()).toContain('Execution daemon changed after bootstrap')
  expect(changed.stdout.length).toBe(0)
})

it('rejects a daemon command that cannot fit through cmd.exe', () => {
  expect(() => remoteCommand({ shell: 'windows', node: 'node', daemonPath: 'C:\\' + 'x'.repeat(5000), digest: '', ripgrep: undefined }))
    .toThrow(expect.objectContaining({ code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED' }))
})
