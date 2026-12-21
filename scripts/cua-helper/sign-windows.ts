/** Sign the freshly built Windows helpers before computing the npm payload hashes. */
import { X509Certificate } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { loadDesktopPackageEnvironment } from '../../apps/desktop/scripts/desktop-package-environment.mjs'
import { createPackagingRun, recordPackagingEvent } from '../../apps/desktop/scripts/packaging-run.mjs'
import { packagingErrorDetails } from '../../apps/desktop/scripts/packaging-step.mjs'
import { inspectWindowsRuntimeSignature, signWindowsCode } from '../../apps/desktop/scripts/windows-runtime-signature.mjs'
import { createWindowsTokenSigner } from '../../apps/desktop/scripts/windows-sign.mjs'
import { withWindowsSigningStage } from '../../apps/desktop/scripts/windows-signing-stage.mjs'
import { isEntry } from '../release/process.ts'

async function main(): Promise<void> {
  const root = resolve(import.meta.dirname, '../..')
  const desktop = join(root, 'apps/desktop')
  const { values } = parseArgs({ options: { target: { type: 'string', multiple: true } }, allowPositionals: false })
  const targets = values.target && values.target.length > 0 ? values.target : ['dist/cua-helper-win-x64/dsh-cua-windows.exe']
  const executables = targets.map(target => resolve(root, target))
  const environment = loadDesktopPackageEnvironment('win32', { ...process.env, DSH_PACKAGING_PRESET: 'production' })
  const certificateFile = environment.DSH_DESKTOP_WINDOWS_CER_FILE
  if (!certificateFile) throw new Error('Windows CUA signing requires the Desktop release certificate')
  const thumbprint = new X509Certificate(await readFile(certificateFile)).fingerprint.replaceAll(':', '')
  const run = createPackagingRun(join(desktop, '.desktop-build/packaging-runs'), {
    target: 'cua-helper-win-x64', commit: process.env.GITHUB_SHA,
  })
  const record = (event: object): void => { recordPackagingEvent(run.directory, event) }
  // signWindowsCode records its enumeration and inspection phases in the run this variable names.
  const previousDirectory = process.env.DSH_DESKTOP_PACKAGING_RUN_DIR
  process.env.DSH_DESKTOP_PACKAGING_RUN_DIR = run.directory
  try {
    await withWindowsSigningStage({ stage: 'cua-helper-win-x64', record }, async () => {
      await run.run('preflight:windows-signing', process.execPath,
        ['--import', 'tsx/esm', join(desktop, 'scripts/windows-signing-preflight.ts')],
        { cwd: desktop, env: environment, timeoutMs: 60_000 })
      const sign = createWindowsTokenSigner({
        certificateFile, runDirectory: run.directory, signTool: environment.DSH_DESKTOP_WINDOWS_SIGNTOOL,
        keyContainer: environment.DSH_DESKTOP_WINDOWS_KEY_CONTAINER, tokenPin: environment.DSH_DESKTOP_WINDOWS_TOKEN_PIN,
      })
      for (const directory of new Set(executables.map(executable => dirname(executable)))) {
        await signWindowsCode(directory, { sign, thumbprint, record })
      }
      for (const executable of executables) {
        // The shared signer preserves valid third-party signatures. Each entry point must belong to this release.
        const signature = await inspectWindowsRuntimeSignature(executable)
        if (signature.status !== 'Valid' || !signature.timestamped || signature.thumbprint?.toUpperCase() !== thumbprint) {
          throw new Error(`Windows helper ${basename(executable)} requires the release certificate and a valid timestamp`)
        }
        record({ type: 'cua-helper-verified', executable: basename(executable), ...signature })
      }
    })
  } catch (error) {
    const secrets = [environment.DSH_DESKTOP_WINDOWS_TOKEN_PIN ?? '', environment.DSH_DESKTOP_WINDOWS_KEY_CONTAINER ?? '']
    process.stderr.write(`${packagingErrorDetails(error, secrets)}\n`)
    run.finish(false)
    throw new Error(`Windows CUA signing failed. See ${run.directory}/events.jsonl`)
  } finally {
    if (previousDirectory === undefined) delete process.env.DSH_DESKTOP_PACKAGING_RUN_DIR
    else process.env.DSH_DESKTOP_PACKAGING_RUN_DIR = previousDirectory
  }
  run.finish(true)
}

if (isEntry(import.meta.url)) await main()
