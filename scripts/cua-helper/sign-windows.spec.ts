/** Exercise the npm signing entry point without a Windows certificate store or hardware token. */
import { X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { rootCertificates } from 'node:tls'
import { expect, it, onTestFinished, vi } from 'vitest'

const directory = resolve(import.meta.dirname, '../../dist/cua-helper-win-x64')
const appCastDirectory = resolve(import.meta.dirname, '../../packages/computer-use/app-cast/native/bin/win32-x64')
const desktop = resolve(import.meta.dirname, '../../apps/desktop')
const fixture = vi.hoisted(() => ({
  environment: {
    DSH_DESKTOP_WINDOWS_CER_FILE: '',
    DSH_DESKTOP_WINDOWS_SIGNTOOL: 'fixture-signtool.exe',
    DSH_DESKTOP_WINDOWS_KEY_CONTAINER: 'fixture-container',
    DSH_DESKTOP_WINDOWS_TOKEN_PIN: 'fixture-pin',
  },
  stage: vi.fn(async (_options: { stage: string; record: (event: object) => void }, action: () => Promise<void>) => action()),
  createSigner: vi.fn(), tokenSigner: vi.fn(), signCode: vi.fn(),
  finish: vi.fn(), preflight: vi.fn(), inspect: vi.fn(), record: vi.fn(),
}))
vi.mock('../release/process.ts', () => ({ isEntry: () => true }))
vi.mock('../../apps/desktop/scripts/desktop-package-environment.mjs', () => ({
  loadDesktopPackageEnvironment: (platform: string, env: NodeJS.ProcessEnv) => {
    expect(platform).toBe('win32')
    expect(env.DSH_PACKAGING_PRESET).toBe('production')
    return fixture.environment
  },
}))
vi.mock('../../apps/desktop/scripts/packaging-run.mjs', async importOriginal => ({
  ...await importOriginal<typeof import('../../apps/desktop/scripts/packaging-run.mjs')>(),
  createPackagingRun: () => ({ directory: 'fixture-run', run: fixture.preflight, finish: fixture.finish }),
  recordPackagingEvent: fixture.record,
}))
vi.mock('../../apps/desktop/scripts/windows-signing-stage.mjs', () => ({
  withWindowsSigningStage: fixture.stage,
}))
vi.mock('../../apps/desktop/scripts/windows-sign.mjs', () => ({ createWindowsTokenSigner: fixture.createSigner }))
vi.mock('../../apps/desktop/scripts/windows-runtime-signature.mjs', () => ({
  signWindowsCode: fixture.signCode, inspectWindowsRuntimeSignature: fixture.inspect,
}))

it.each(['valid', 'preflight', 'signing', 'signing and journal', 'untrusted', 'wrong certificate', 'no timestamp', 'no certificate'])(
  'finishes the Windows helper signing run according to the signing outcome (%s)', async (outcome) => {
    vi.resetModules()
    vi.clearAllMocks()
    const root = mkdtempSync(join(tmpdir(), 'cua-sign-test-'))
    onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    onTestFinished(() => { stderr.mockRestore() })
    const certificate = rootCertificates[0]!
    const thumbprint = new X509Certificate(certificate).fingerprint.replaceAll(':', '')
    const certificateFile = join(root, 'fixture.cer')
    writeFileSync(certificateFile, certificate)
    fixture.environment.DSH_DESKTOP_WINDOWS_CER_FILE = outcome === 'no certificate' ? '' : certificateFile
    fixture.createSigner.mockReturnValue(fixture.tokenSigner)
    if (outcome === 'preflight') fixture.preflight.mockRejectedValueOnce(new Error('preflight failed'))
    const signingFailed = outcome === 'signing' || outcome === 'signing and journal'
    const inherited = signingFailed ? join(root, 'outer-run') : undefined
    vi.stubEnv('DSH_DESKTOP_PACKAGING_RUN_DIR', inherited)
    onTestFinished(() => { vi.unstubAllEnvs() })
    let signingRunDirectory: string | undefined
    fixture.signCode.mockImplementation(async () => {
      signingRunDirectory = process.env.DSH_DESKTOP_PACKAGING_RUN_DIR
      if (signingFailed) throw new Error('signing failed fixture-pin fixture-container')
    })
    if (outcome === 'signing and journal') fixture.finish.mockImplementationOnce(() => { throw new Error('result.json write failed') })
    fixture.inspect.mockResolvedValue({
      status: outcome === 'untrusted' ? 'NotTrusted' : 'Valid',
      thumbprint: outcome === 'wrong certificate' ? '0'.repeat(40) : thumbprint.toLowerCase(),
      timestamped: outcome !== 'no timestamp',
    })
    const previousArgv = process.argv
    process.argv = [
      process.execPath, 'scripts/cua-helper/sign-windows.ts',
      '--target', 'dist/cua-helper-win-x64/dsh-cua-windows.exe',
      '--target', 'packages/computer-use/app-cast/native/bin/win32-x64/dsh-app-cast-helper.exe',
    ]
    onTestFinished(() => { process.argv = previousArgv })
    const signing = import('./sign-windows.ts')
    if (outcome === 'no certificate') {
      await expect(signing).rejects.toThrow('requires the Desktop release certificate')
      expect(fixture.preflight).not.toHaveBeenCalled()
      return
    }
    if (outcome === 'valid') await signing
    else if (outcome === 'signing and journal') await expect(signing).rejects.toThrow('result.json write failed')
    else await expect(signing).rejects.toThrow('Windows CUA signing failed')
    expect(fixture.finish).toHaveBeenCalledExactlyOnceWith(outcome === 'valid')
    expect(process.env.DSH_DESKTOP_PACKAGING_RUN_DIR).toBe(inherited)
    expect(fixture.stage.mock.calls.map(([options]) => options.stage)).toEqual(['cua-helper-win-x64'])
    expect(fixture.stage).toHaveBeenCalledBefore(fixture.preflight)
    expect(fixture.preflight).toHaveBeenCalledExactlyOnceWith('preflight:windows-signing', process.execPath,
      ['--import', 'tsx/esm', join(desktop, 'scripts/windows-signing-preflight.ts')],
      { cwd: desktop, env: fixture.environment, timeoutMs: 60_000 })
    if (outcome === 'preflight') {
      expect(fixture.createSigner).not.toHaveBeenCalled()
      expect(fixture.signCode).not.toHaveBeenCalled()
    } else {
      expect(fixture.preflight).toHaveBeenCalledBefore(fixture.createSigner)
      expect(fixture.createSigner).toHaveBeenCalledExactlyOnceWith({
        certificateFile, runDirectory: 'fixture-run', signTool: 'fixture-signtool.exe',
        keyContainer: 'fixture-container', tokenPin: 'fixture-pin',
      })
      const expectedOptions = {
        sign: fixture.tokenSigner, thumbprint, record: fixture.stage.mock.calls[0]![0].record,
      }
      if (outcome === 'valid') {
        expect(fixture.signCode.mock.calls).toEqual([
          [directory, expectedOptions],
          [appCastDirectory, expectedOptions],
        ])
      } else {
        expect(fixture.signCode).toHaveBeenCalledWith(directory, expectedOptions)
      }
      expect(signingRunDirectory).toBe('fixture-run')
    }
    if (signingFailed) {
      expect(fixture.inspect).not.toHaveBeenCalled()
      expect(stderr.mock.calls.flat().join('')).toContain('signing failed [REDACTED] [REDACTED]')
    }
    if (outcome === 'valid') {
      expect(fixture.inspect.mock.calls).toEqual([
        [join(directory, 'dsh-cua-windows.exe')],
        [join(appCastDirectory, 'dsh-app-cast-helper.exe')],
      ])
      expect(fixture.signCode).toHaveBeenCalledBefore(fixture.inspect)
      expect(fixture.record).toHaveBeenCalledTimes(2)
    } else expect(fixture.record).not.toHaveBeenCalled()
  },
)

it('holds the signing lock until the supervisor terminates a stalled preflight', async () => {
  vi.resetModules()
  vi.clearAllMocks()
  const root = mkdtempSync(join(tmpdir(), 'cua-preflight-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  onTestFinished(() => { stderr.mockRestore() })
  fixture.environment.DSH_DESKTOP_WINDOWS_CER_FILE = join(root, 'fixture.cer')
  writeFileSync(fixture.environment.DSH_DESKTOP_WINDOWS_CER_FILE, rootCertificates[0]!)
  const { createPackagingRun } = await vi.importActual<typeof import('../../apps/desktop/scripts/packaging-run.mjs')>(
    '../../apps/desktop/scripts/packaging-run.mjs')
  const supervisor = createPackagingRun(root, {})
  fixture.preflight.mockImplementationOnce((stage: string) => supervisor.run(stage, process.execPath,
    ['-e', 'setInterval(() => {}, 1000)'], { cwd: root, env: { SystemRoot: process.env.SystemRoot }, timeoutMs: 100 }))
  let eventsAtRelease = ''
  fixture.stage.mockImplementationOnce(async (_options, action) => {
    try { await action() }
    finally { eventsAtRelease = readFileSync(join(supervisor.directory, 'events.jsonl'), 'utf8') }
  })
  const previousArgv = process.argv
  process.argv = [process.execPath, 'scripts/cua-helper/sign-windows.ts']
  onTestFinished(() => { process.argv = previousArgv })
  await expect(import('./sign-windows.ts')).rejects.toThrow('Windows CUA signing failed')
  const events = eventsAtRelease.trim().split('\n').map(line => JSON.parse(line) as { type: string; childPid?: number })
  expect(events.at(-1)).toMatchObject({ type: 'stage-end', timedOut: true, terminationError: false })
  const childPid = events.find(event => event.type === 'stage-spawn')?.childPid
  expect(childPid).toBeGreaterThan(0)
  expect(() => process.kill(childPid!, 0)).toThrow()
  expect(fixture.signCode).not.toHaveBeenCalled()
  expect(fixture.finish).toHaveBeenCalledExactlyOnceWith(false)
  supervisor.finish(false)
})
