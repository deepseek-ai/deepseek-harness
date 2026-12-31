/**
 * Prepare a patched Electron for development launches that run the installed package directly.
 *
 * macOS prepares its own development bundle in [development-app.ts](development-app.ts) and patches
 * that copy. Other platforms run the package's own executable, so this stages a patched copy and
 * leaves the installed package untouched: pnpm links those files from its store, and rewriting them
 * would change the store's bytes for every project.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { FOCUS_PATCH_REVISION, patchElectronDistribution, resolveTarget }
  from '../packaging/electron-focus-patch/patch.ts'

/** The installed Electron package and the development directory that stages its patch. */
export interface DevelopmentElectronOptions {
  readonly electron: string
  readonly directory: string
  readonly platform: NodeJS.Platform
  readonly arch: string
}

/**
 * Stage and patch one Electron distribution for development.
 * @param options - Installed executable, staging directory, and the target being launched.
 * @returns the executable to launch instead of the installed one.
 */
export function prepareDevelopmentElectron(options: DevelopmentElectronOptions): string {
  // Reject an unsupported target before copying a distribution that the patcher would refuse.
  resolveTarget(options.platform, options.arch)
  // macOS resolves to the app's executable, so its distribution sits four levels above it.
  const source = options.platform === 'darwin'
    ? dirname(dirname(dirname(dirname(options.electron))))
    : dirname(options.electron)
  const staged = join(options.directory, 'electron')
  const stamp = join(staged, 'dsh-development-electron.json')
  const metadata = statSync(options.electron)
  // The patch only touches one binary, so its identity is the patch revision plus that binary.
  const identity = JSON.stringify({ revision: FOCUS_PATCH_REVISION, source: options.electron,
    size: metadata.size, modified: metadata.mtimeMs, platform: options.platform, arch: options.arch })
  if (!lstatSync(staged, { throwIfNoEntry: false })?.isDirectory() || !existsSync(stamp) || readFileSync(stamp, 'utf8') !== identity) {
    rmSync(staged, { recursive: true, force: true })
    // Resolve the distribution root while preserving relative links inside macOS frameworks.
    cpSync(realpathSync(source), staged, { recursive: true, verbatimSymlinks: true })
    patchElectronDistribution(staged, options.platform, options.arch)
    // Re-sign the macOS bundle ad-hoc so Apple Silicon executes the modified Electron Framework.
    if (options.platform === 'darwin') {
      execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', join(staged, 'Electron.app')], { stdio: 'pipe' })
    }
    mkdirSync(staged, { recursive: true })
    writeFileSync(stamp, identity, { mode: 0o600 })
    // Distinguish the staged copy in crash reports and third-party signature checks.
    console.log(`desktop development: staged focus-patched Electron ${createHash('sha256').update(identity).digest('hex').slice(0, 12)}`)
  }
  return join(staged, relative(source, options.electron))
}
