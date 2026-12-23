/** Sign Windows runtime code before executing it, retaining vendor signatures and fail-stop hardware protection. */
import { X509Certificate } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createWindowsTokenSigner } from './windows-sign.mjs'
import { inspectWindowsRuntimeSignature, signWindowsCode, type WindowsCodeSigningOptions } from './windows-runtime-signature.mjs'
import { createCachedSigner, signatureCacheIdentity } from './windows-signature-cache.mjs'
import { resolveWindowsPackageSettings } from './windows-package-settings.mjs'
import { prepareWindowsSignatureCacheDirectory, resolveWindowsSignatureCacheDirectory } from './windows-signature-cache-directory.mjs'
import { withWindowsSigningStage } from './windows-signing-stage.mjs'
import { failPackagingRun, recordPackagingEvent } from './packaging-run.mjs'
import { desktopTargetPlatform, resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { smokePrimaryRuntime } from './prepare-primary-runtime.ts'
import { verifyDesktopRuntime, writeDesktopRuntimeAsync, type DesktopRuntimeDescriptor } from '../src/runtime-tree.ts'
import { smokePreparedRuntime } from './smoke-prepared-runtime.ts'

/**
 * Sign the bundled interpreters before their smoke checks.
 * @param root Materialized primary runtime.
 * @param options Supervised signer, certificate identity, audit sink and runtime check.
 * @returns Resolves after verified signatures and the checks available on the build host.
 */
export async function signWindowsPrimaryRuntime(
  root: string, options: WindowsCodeSigningOptions & { smoke: (root: string) => void },
): Promise<void> {
  await signWindowsCode(root, options)
  options.smoke(root)
  const deferred = process.platform === 'win32' && desktopTargetPlatform(resolveDesktopBuildTarget()).arch !== process.arch
  options.record({ type: deferred ? 'primary-runtime-smoke-deferred' : 'primary-runtime-smoke-success' })
}

/**
 * Seal application dependency hashes only after all Windows code is signed.
 * @param root Materialized production dependency directory.
 * @param version Expected release version.
 * @param options Supervised signing dependencies and a smoke receiving the signed descriptor.
 * @returns Resolves after final inventory verification and smoke; any failure stops the stage.
 */
export async function signWindowsDesktopRuntime(root: string, version: string,
  options: WindowsCodeSigningOptions & { smoke: (descriptor: DesktopRuntimeDescriptor) => Promise<void> }): Promise<void> {
  const target = process.platform === 'win32' ? desktopTargetPlatform(resolveDesktopBuildTarget()) : process
  const descriptor = await verifyDesktopRuntime(root, version, target)
  await signWindowsCode(root, options)
  await writeDesktopRuntimeAsync(root, descriptor.release, descriptor.sharedPackages.map(entry => entry.name), target)
  const signed = await verifyDesktopRuntime(root, version, target)
  await options.smoke(signed)
  await verifyDesktopRuntime(root, version, target)
}

async function main(): Promise<void> {
  if (process.platform !== 'win32' || !resolveDesktopBuildTarget().startsWith('win-')) throw new Error('primary runtime signing requires a Windows host and target')
  const { signatureCacheConcurrency } = resolveWindowsPackageSettings(process.env)
  const runDirectory = process.env.DSH_DESKTOP_PACKAGING_RUN_DIR
  if (!runDirectory) throw new Error('primary runtime signing requires a supervised packaging run')
  await readFile(join(runDirectory, 'run.json'))
  const certificateFile = process.env.DSH_DESKTOP_WINDOWS_CER_FILE
  if (!certificateFile) throw new Error('primary runtime signing requires the configured certificate')
  const thumbprint = new X509Certificate(await readFile(certificateFile)).fingerprint.replaceAll(':', '')
  const record = (event: object): void => { recordPackagingEvent(runDirectory, event) }
  try {
    await withWindowsSigningStage({ stage: process.argv.includes('--dsh') ? 'dsh-runtime' : 'primary-runtime', record }, async () => {
      const paths = resolveDesktopTargetBuildPaths()
      const sign = createWindowsTokenSigner({ certificateFile, signTool: process.env.DSH_DESKTOP_WINDOWS_SIGNTOOL,
        keyContainer: process.env.DSH_DESKTOP_WINDOWS_KEY_CONTAINER, tokenPin: process.env.DSH_DESKTOP_WINDOWS_TOKEN_PIN })
      const identity = await signatureCacheIdentity([
        await realpath(certificateFile), await realpath(process.env.DSH_DESKTOP_WINDOWS_SIGNTOOL!),
        join(import.meta.dirname, 'windows-sign.cmd'), join(import.meta.dirname, 'windows-sign.mjs'),
        join(import.meta.dirname, 'windows-timestamp.mjs'),
      ])
      const cacheRoot = resolveWindowsSignatureCacheDirectory(process.env)
      await prepareWindowsSignatureCacheDirectory(cacheRoot)
      const cachedSign = createCachedSigner({ root: cacheRoot, identity, thumbprint,
        sign, inspect: inspectWindowsRuntimeSignature, record })
      const options = { thumbprint, sign: cachedSign, record,
        cache: { restore: cachedSign.restore, concurrency: signatureCacheConcurrency } }
      record({ type: 'signature-cache-open', root: cachedSign.summary().root, identity })
      try {
        if (process.argv.includes('--dsh')) {
          const version = JSON.parse(await readFile(join(paths.dsh, 'package.json'), 'utf8')).version as string
          await signWindowsDesktopRuntime(paths.dsh, version, { ...options,
            smoke: descriptor => smokePreparedRuntime(paths.dsh, join(paths.electron, 'electron.exe'), paths.runtime, descriptor),
          })
        } else {
          await signWindowsPrimaryRuntime(join(paths.runtime, 'primary-runtime'), { ...options, smoke: smokePrimaryRuntime })
        }
      } finally {
        const summary = cachedSign.summary()
        record({ type: 'signature-cache-summary', ...summary })
        process.stdout.write(`SIGNATURE_CACHE_SUMMARY ${JSON.stringify(summary)}\n`)
      }
    })
  } catch (error) {
    failPackagingRun(runDirectory, 'primary-runtime-signing-or-smoke-failed')
    throw error
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) await main()
