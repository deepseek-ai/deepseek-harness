import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { implementationFromExecutable, parseShellProbeOutput, probeShell } from '../src/probe.ts'
import { FakeSubprocess, probeHandle } from './execution-environment-fakes.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

function runtime(behavior: ConstructorParameters<typeof FakeSubprocess>[1]): FakeSubprocess {
  const ctx = new Context()
  contexts.push(ctx)
  return new FakeSubprocess(ctx, behavior)
}

const options = { timeoutMs: 1500, maxOutputBytes: 64, cwd: '/work' } as const
const bash = { dialect: 'bash', executable: 'bash' } as const
const pwsh = { dialect: 'pwsh', executable: 'pwsh' } as const

describe('shell implementation classification', () => {
  it.each([
    ['/bin/bash', 'gnu-bash'],
    ['/opt/homebrew/bin/bash', 'gnu-bash'],
    ['/bin/zsh', 'zsh'],
    ['/bin/dash', 'dash'],
    ['/bin/ash', 'busybox-ash'],
    ['/bin/busybox', 'busybox-ash'],
    ['/usr/bin/fish', 'fish'],
    ['/bin/mksh', 'mksh'],
    ['C:\\Program Files\\Git\\bin\\BASH.EXE', 'gnu-bash'],
    ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', undefined],
    ['sh', undefined],
  ] as const)('classifies %s as %s', (executable, expected) => {
    expect(implementationFromExecutable(executable)).toBe(expected)
  })

  it.each([
    ['GNU bash, version 5.2.21(1)-release (x86_64-pc-linux-gnu)', { shellImpl: 'gnu-bash', shellVersion: '5.2.21' }],
    ['GNU bash, version 3.2.57(1)-release (arm-apple-darwin23)', { shellImpl: 'gnu-bash', shellVersion: '3.2.57' }],
    ['BusyBox v1.36.1 (2024-06-10 07:11:47 UTC) multi-call binary.', { shellImpl: 'busybox-ash', shellVersion: '1.36.1' }],
    ['zsh 5.9 (x86_64-apple-darwin23.0)', { shellImpl: 'zsh', shellVersion: '5.9' }],
    ['fish, version 3.7.1', { shellImpl: 'fish', shellVersion: '3.7.1' }],
    ['mksh @(#)MIRBSD KSH R59 2020/10/31', { shellImpl: 'mksh', shellVersion: 'R59' }],
    ['7.4.6', { shellImpl: 'pwsh-7', shellVersion: '7.4.6' }],
    ['5.1.22621.4249', { shellImpl: 'pwsh-5', shellVersion: '5.1.22621.4249' }],
    ['6.2.7', { shellImpl: 'pwsh-6', shellVersion: '6.2.7' }],
    ['8.0.0', { shellImpl: 'other', shellVersion: '8.0.0' }],
    ['dash: Illegal option -', {}],
  ] as const)('parses %j', (output, expected) => {
    expect(parseShellProbeOutput(output)).toEqual(expected)
  })
})

describe('probeShell', () => {
  it('runs the resolved bash with the bounded version argv and shares one deadline signal across lookup and spawn', async () => {
    let argv: readonly string[] | undefined
    let lookupSignal: AbortSignal | undefined
    const subject = runtime({
      resolveExecutable: (_command, _env, signal) => { lookupSignal = signal; return Promise.resolve('/usr/bin/bash') },
      spawn: (spec) => { argv = spec.argv; return probeHandle({ stdout: 'GNU bash, version 5.2.21(1)-release\n' }) },
    })
    expect(await probeShell(subject, bash, options)).toEqual({ shellImpl: 'gnu-bash', shellVersion: '5.2.21' })
    const spec = subject.spawns[0]!
    expect(argv).toEqual(['/usr/bin/bash', '--version'])
    expect(spec.cwd).toBe('/work')
    expect(spec.graceMs).toBe(1500)
    expect(spec.stdio).toEqual({ stdin: 'ignore', stdout: { maxBytes: 64 }, stderr: { maxBytes: 64 } })
    expect(lookupSignal).toBeInstanceOf(AbortSignal)
    expect(spec.signal).toBe(lookupSignal)
  })

  it('spawns an already-resolved absolute executable directly without re-validating it via resolveExecutable', async () => {
    const alias = 'C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe'
    let lookups = 0
    const subject = runtime({
      resolveExecutable: () => { lookups += 1; return Promise.reject(new Error('EACCES')) },
      spawn: () => probeHandle({ stdout: '7.4.6\n' }),
    })
    expect(await probeShell(subject, { dialect: 'pwsh', executable: alias }, options)).toEqual({
      shellImpl: 'pwsh-7', shellVersion: '7.4.6',
    })
    expect(lookups).toBe(0)
    expect(subject.spawns[0]!.argv).toEqual([
      alias, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()',
    ])
  })

  it('probes PowerShell through its version expression', async () => {
    const subject = runtime({
      resolveExecutable: () => Promise.resolve('C:\\Program Files\\PowerShell\\7\\pwsh.exe'),
      spawn: () => probeHandle({ stdout: '7.4.6\n' }),
    })
    expect(await probeShell(subject, pwsh, options)).toEqual({ shellImpl: 'pwsh-7', shellVersion: '7.4.6' })
    expect(subject.spawns[0]!.argv).toEqual([
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe', '-NoLogo', '-NoProfile', '-NonInteractive',
      '-Command', '$PSVersionTable.PSVersion.ToString()',
    ])
  })

  it('reports a retryable failure when the executable cannot resolve', async () => {
    const subject = runtime({
      resolveExecutable: () => Promise.reject(new Error('missing')),
      spawn: () => probeHandle({}),
    })
    expect(await probeShell(subject, bash, options)).toBeUndefined()
    expect(subject.spawns).toEqual([])
  })

  it('reports a retryable failure instead of trusting a name when spawning fails', async () => {
    const subject = runtime({
      resolveExecutable: () => Promise.resolve('/bin/zsh'),
      spawn: () => { throw new Error('refused') },
    })
    expect(await probeShell(subject, { ...bash, executable: 'zsh' }, options)).toBeUndefined()
  })

  it('reports a retryable failure when the provider rejects after spawn', async () => {
    const subject = runtime({
      resolveExecutable: () => Promise.resolve('/bin/bash'),
      spawn: () => probeHandle({ outcome: Promise.reject(new Error('provider lost')) }),
    })
    expect(await probeShell(subject, bash, options)).toBeUndefined()
  })

  it('ignores output from a nonzero exit while keeping the name classification', async () => {
    const subject = runtime({
      resolveExecutable: () => Promise.resolve('/bin/bash'),
      spawn: () => probeHandle({ stdout: 'GNU bash, version 9.9.9(1)-release\n', outcome: Promise.resolve({ exitCode: 2, signal: null }) }),
    })
    expect(await probeShell(subject, bash, options)).toEqual({ shellImpl: 'gnu-bash' })
  })

  it('reads stderr patterns and lets parsed output override the executable name', async () => {
    const subject = runtime({
      resolveExecutable: () => Promise.resolve('/bin/dash'),
      spawn: () => probeHandle({ stderr: 'fish, version 3.7.1\n' }),
    })
    expect(await probeShell(subject, bash, options)).toEqual({ shellImpl: 'fish', shellVersion: '3.7.1' })
  })

  it('returns no facts for unrecognized output without a name classification', async () => {
    const subject = runtime({
      resolveExecutable: () => Promise.resolve('/opt/weird-shell'),
      spawn: () => probeHandle({ stdout: 'unknown\n' }),
    })
    expect(await probeShell(subject, bash, options)).toEqual({})
  })

  it('aborts executable lookup when the caller lifecycle signal aborts', async () => {
    const controller = new AbortController()
    let lookupSignal: AbortSignal | undefined
    const subject = runtime({
      resolveExecutable: (_command, _env, signal) => {
        lookupSignal = signal
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
        })
      },
      spawn: () => probeHandle({}),
    })
    const pending = probeShell(subject, bash, { ...options, signal: controller.signal })
    controller.abort(new Error('disposed'))
    expect(await pending).toBeUndefined()
    expect(lookupSignal?.aborted).toBe(true)
    expect(subject.spawns).toEqual([])
  })
})
