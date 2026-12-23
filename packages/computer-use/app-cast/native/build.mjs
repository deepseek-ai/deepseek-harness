/**
 * Build the platform window-capture helper against LibreOffice Kit’s frame-forwarding producer SDK into
 * `native/bin/<platform>-<arch>/`, with the build record Desktop packaging checks beside it.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

if (!['darwin', 'win32'].includes(process.platform)) {
  console.log('app-cast: skipping native helper build (macOS and Windows only)')
  process.exit(0)
}
const { values } = parseArgs({ options: { arch: { type: 'string' }, 'output-directory': { type: 'string' } } })
const arch = values.arch ?? process.arch
if (arch !== 'arm64' && arch !== 'x64') throw new Error('app-cast: --arch must be arm64 or x64')
const root = dirname(fileURLToPath(import.meta.url))
const sdkRoot = dirname(fileURLToPath(import.meta.resolve('@deepseek-ai/libreoffice-kit/frame-forwarding/sdk')))
const sdk = JSON.parse(readFileSync(resolve(sdkRoot, 'sdk.json'), 'utf8'))
const library = resolve(sdkRoot, sdk.staticLibraries[process.platform + '-' + arch])

/** Run a build command, preserving compiler diagnostics and rejecting signal exits. */
function run(command, commandArgs, cwd = root) {
  const result = spawnSync(command, commandArgs, { cwd, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('app-cast: ' + command + ' failed (' + (result.signal ?? result.status) + ')')
}

const compileSdk = process.platform === 'win32' && arch === 'arm64'
if (!compileSdk && !existsSync(library)) throw new Error('app-cast: SDK static library is missing: ' + library)
const target = process.platform + '-' + arch
const bin = values['output-directory'] ?? resolve(root, 'bin', target)
mkdirSync(bin, { recursive: true })

/** Write the record Desktop packaging compares with the helper and with the LibreOffice Kit it ships before signing the helper. */
function record(output) {
  const sha256 = createHash('sha256').update(readFileSync(output)).digest('hex')
  copyFileSync(resolve(sdkRoot, 'LICENSE'), resolve(bin, 'dsh-app-cast-helper.LICENSE'))
  writeFileSync(resolve(bin, 'dsh-app-cast-helper.json'), JSON.stringify({ platform: target, sha256, sdk: sdk.version }) + '\n')
}
/** Compile the Windows helper with MSVC and return its path. */
function buildWindows() {
  if (process.env.VSCMD_ARG_TGT_ARCH !== arch) throw new Error('app-cast: run in the MSVC developer environment for ' + arch)
  // The ARM64 prebuild references STL symbols absent from VS 2022. Compile its SDK sources with the helper.
  const inputs = compileSdk ? sdk.sources.map(source => resolve(sdkRoot, source)) : [library]
  const scratch = mkdtempSync(resolve(tmpdir(), 'dsh-app-cast-'))
  const output = resolve(bin, 'dsh-app-cast-helper.exe')
  run('cl', [
    '/nologo', '/std:c++17', '/EHsc', '/MD', '/O2', '/utf-8', '/D_WIN32_WINNT=0x0A00',
    '/I' + dirname(resolve(sdkRoot, sdk.header)), resolve(root, 'windows/Main.cpp'),
    '/Fe' + output, ...inputs,
    '/link', 'windowsapp.lib', 'd3d11.lib', 'd3dcompiler.lib', 'dxgi.lib', 'user32.lib', 'advapi32.lib', 'bcrypt.lib',
  ], scratch)
  rmSync(scratch, { recursive: true, force: true })
  return output
}

/** Compile the macOS helper with swiftc, sign it ad hoc and return its path. */
function buildMacOS() {
  const output = resolve(bin, 'dsh-app-cast-helper')
  const sources = readdirSync(resolve(root, 'macos')).filter(name => name.endsWith('.swift')).sort()
  const frameworks = ['ScreenCaptureKit', 'Metal', 'IOSurface', 'CoreFoundation', 'CoreMedia', 'CoreVideo', 'AppKit', 'CoreGraphics', 'ApplicationServices']
  run('xcrun', [
    'swiftc', '-swift-version', '5', '-O', '-target', (arch === 'x64' ? 'x86_64' : 'arm64') + '-apple-macosx14.0',
    '-I', dirname(resolve(sdkRoot, sdk.header)), '-import-objc-header', resolve(root, 'macos/Bridge.h'),
    ...sources.map(name => resolve(root, 'macos', name)), library, '-lc++', '-lbsm',
    ...frameworks.flatMap(name => ['-framework', name]), '-o', output,
  ])
  // Ad-hoc signing lets a source build run; Desktop packaging re-signs the helper with the application's identity.
  run('codesign', ['-s', '-', '-f', output])
  return output
}

const output = process.platform === 'win32' ? buildWindows() : buildMacOS()
record(output)
console.log('app-cast: built ' + output)
