import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { commandRunner, connectTimeoutOption, describeEnd, remoteCommand, shellQuote, sshOptionQuote } from '../src/openssh.ts'

describe('OpenSSH quoting', () => {
  it('single-quotes shell words, including embedded single quotes', () => {
    expect(shellQuote('/opt/it\'s here/daemon.js')).toBe('\'/opt/it\'\\\'\'s here/daemon.js\'')
  })

  it('double-quotes option paths and refuses paths containing double quotes', () => {
    expect(sshOptionQuote('/home/me/known hosts')).toBe('"/home/me/known hosts"')
    expect(() => sshOptionQuote('/a"b')).toThrow('OpenSSH option paths cannot contain double quotes: /a"b')
  })

  it('runs a stdio execution process with quoted executable and daemon paths', () => {
    const remote = { shell: 'posix' as const, node: '/opt/node here', daemonPath: "/opt/it's here/daemon.js", digest: 'expected-digest', ripgrep: undefined }
    const command = remoteCommand(remote)
    expect(command).toContain(`exec ${shellQuote('/opt/node here')} ${shellQuote('--input-type=module')} ${shellQuote('-e')}`)
    expect(command.endsWith(["/opt/it's here/daemon.js", 'serve', '--stdio'].map(shellQuote).join(' '))).toBe(true)
    expect(command).toContain('expected-digest')
    expect(remoteCommand({ ...remote, ripgrep: '/opt/rg here/rg' }).endsWith(
      ["/opt/it's here/daemon.js", 'serve', '--stdio', '--ripgrep', '/opt/rg here/rg'].map(shellQuote).join(' '),
    )).toBe(true)
  })
})

describe('OpenSSH connection timeout', () => {
  it('rounds milliseconds up to whole seconds for ConnectTimeout', () => {
    expect(connectTimeoutOption(10_000)).toBe('ConnectTimeout=10')
    expect(connectTimeoutOption(1500)).toBe('ConnectTimeout=2')
    expect(connectTimeoutOption(1)).toBe('ConnectTimeout=1')
  })
})

describe('OpenSSH helper commands', () => {
  it('passes text and binary standard input through unchanged', async () => {
    const ctx = new Context()
    await ctx.plugin(LocalSubprocessRuntime)
    try {
      const run = commandRunner(ctx.subprocess, tmpdir(), 1000, 4096)
      const digest = [process.execPath, '-e', 'process.stdout.write(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(0)).digest("hex"))'] as const
      const bytes = Uint8Array.from({ length: 70_000 }, (_, index) => index % 256)
      const signal = new AbortController().signal
      await expect(run(digest, [], { input: bytes, signal })).resolves.toMatchObject({ exitCode: 0, stdout: createHash('sha256').update(bytes).digest('hex') })
      await expect(run(digest, [], { input: 'text', signal })).resolves.toMatchObject({ stdout: createHash('sha256').update('text').digest('hex') })
      // A command that exits without reading its input is judged by its outcome: input larger than a pipe holds makes the
      // write fail once the command is gone, and that failure is not reported.
      const unread = new Uint8Array(4 * 1024 * 1024)
      await expect(run([process.execPath, '-e', 'process.exit(3)'], [], { input: unread, signal })).resolves.toMatchObject({ exitCode: 3 })
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('ssh process end', () => {
  it('names the exit code or signal and the retained stderr', async () => {
    await expect(describeEnd('box', Promise.resolve({ exitCode: 255, signal: null }), () => 'Host key verification failed.\n')).resolves
      .toEqual(new Error('ssh to box exited with code 255: Host key verification failed.'))
    await expect(describeEnd('box', Promise.resolve({ exitCode: null, signal: 'SIGTERM' }), () => '')).resolves
      .toEqual(new Error('ssh to box exited with SIGTERM'))
  })

  it('reports a process the provider could not run', async () => {
    await expect(describeEnd('box', Promise.reject(new Error('spawn ENOENT')), () => '')).resolves.toEqual(new Error('ssh to box failed: spawn ENOENT'))
    // A provider may reject with a non-Error value; the message still names it.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the case under test is a non-Error rejection.
    const rejected: Promise<never> = Promise.reject('gone')
    await expect(describeEnd('box', rejected, () => 'x')).resolves.toEqual(new Error('ssh to box failed: gone: x'))
  })
})
