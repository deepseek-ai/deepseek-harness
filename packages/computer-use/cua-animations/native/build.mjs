/**
 * Build the platform animator into `native/bin/<platform>-<arch>/`, with the build record Desktop packaging checks
 * beside it. macOS builds the Swift package and ships the border shader source, which the
 * animator reads from its own directory. Windows publishes `native/windows` with the .NET SDK. Intermediate files go
 * to a temporary directory, so a build inside an installed package writes only to `native/bin`.
 *
 * `--check-toolchain` builds nothing: it exits 0 when the toolchain of this platform is installed, and exits 2 after
 * naming the missing toolchain on standard error when it is not.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

if (!['darwin', 'win32'].includes(process.platform)) {
  console.log('cua-animations: skipping the animator build (macOS and Windows only)')
  process.exit(0)
}
const { values } = parseArgs({ options: {
  arch: { type: 'string' }, 'output-directory': { type: 'string' }, 'check-toolchain': { type: 'boolean', default: false },
} })
const arch = values.arch ?? process.arch
if (arch !== 'arm64' && arch !== 'x64') throw new Error('cua-animations: --arch must be arm64 or x64')
const root = dirname(fileURLToPath(import.meta.url))

/** Run a build command, preserving compiler diagnostics; `probe` returns whether it succeeded instead of throwing. */
function run(command, commandArgs, probe = false) {
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: probe ? 'ignore' : 'inherit' })
  if (probe) return result.status === 0
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('cua-animations: ' + command + ' failed (' + (result.signal ?? result.status) + ')')
  return true
}

if (values['check-toolchain']) {
  // `dotnet --version` fails without an SDK. `xcode-select` reports a missing developer directory without the
  // installation dialog that `xcrun` opens on such a machine.
  const installed = process.platform === 'win32'
    ? run('dotnet', ['--version'], true)
    : run('/usr/bin/xcode-select', ['--print-path'], true) && run('/usr/bin/xcrun', ['--find', 'swift'], true)
  if (!installed) console.error('cua-animations: ' + (process.platform === 'win32' ? 'the .NET SDK' : 'the Swift toolchain') + ' is not installed')
  process.exit(installed ? 0 : 2)
}

const target = process.platform + '-' + arch
const bin = values['output-directory'] ?? resolve(root, 'bin', target)
mkdirSync(bin, { recursive: true })

/** Build the Swift package and copy its Metal source, and return the executable's path. */
function buildMacOS(scratch) {
  run('/usr/bin/xcrun', ['swift', 'build', '--package-path', root, '--scratch-path', scratch, '--configuration', 'release',
    '--product', 'dsh-cua-animator', '--arch', arch === 'x64' ? 'x86_64' : 'arm64'])
  const output = resolve(bin, 'dsh-cua-animator')
  // Rewriting a previously launched Mach-O in place can leave macOS using its old code signature.
  const staging = mkdtempSync(resolve(bin, '.animator-'))
  try {
    const next = resolve(staging, 'dsh-cua-animator')
    copyFileSync(resolve(scratch, 'release/dsh-cua-animator'), next)
    renameSync(next, output)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  const shader = resolve(root, 'window-border')
  const kernel = readFileSync(resolve(shader, 'Border.metal'), 'utf8')
  const color = readFileSync(resolve(shader, 'BorderColor.h'), 'utf8')
  writeFileSync(resolve(bin, 'WindowBorder.metal'), kernel.replace('#include "BorderColor.h"', () => color))
  rmSync(resolve(bin, 'WindowBorder.metallib'), { force: true })
  return output
}

/** Publish the .NET project with the packages its lock file names, and return the executable's path. */
function buildWindows(scratch) {
  // Select the PE architecture while restoring the same net48 packages as the solution build.
  run('dotnet', ['publish', resolve(root, 'windows/animator/CuaAnimator.csproj'), '--configuration', 'Release',
    '-p:PlatformTarget=' + arch, '-p:RuntimeIdentifier=', '--output', bin, '-p:EnableWindowsTargeting=true', '-p:RestoreLockedMode=true',
    '-p:AnimatorBuildRoot=' + scratch + '\\'])
  return resolve(bin, 'dsh-cua-animator.exe')
}

const scratch = mkdtempSync(resolve(tmpdir(), 'dsh-cua-animator-'))
let output
try {
  output = process.platform === 'win32' ? buildWindows(scratch) : buildMacOS(scratch)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
// Desktop packaging compares this record with the executable before it signs it.
const sha256 = createHash('sha256').update(readFileSync(output)).digest('hex')
writeFileSync(resolve(bin, 'dsh-cua-animator.json'), JSON.stringify({ platform: target, sha256 }) + '\n')
console.log('cua-animations: built ' + output)
