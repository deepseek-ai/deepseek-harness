/** Build the platform window-capture helper against LibreOffice Kit’s frame-forwarding producer SDK. */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (!['darwin', 'win32'].includes(process.platform)) {
  console.log('app-cast: skipping native helper build (macOS and Windows only)')
  process.exit(0)
}
const args = process.argv.slice(2)
if (args.length !== 0 && (args.length !== 2 || args[0] !== '--arch')) {
  throw new Error('app-cast: usage: node native/build.mjs [--arch arm64|x64]')
}
const arch = args.length === 0 ? process.arch : args[1]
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

if (!existsSync(library)) throw new Error('app-cast: SDK static library is missing: ' + library)
const bin = resolve(root, 'bin')
mkdirSync(bin, { recursive: true })
if (process.platform === 'win32') {
  if (process.env.VSCMD_ARG_TGT_ARCH !== arch) throw new Error('app-cast: run in the MSVC developer environment for ' + arch)
  const output = resolve(bin, 'dsh-app-cast-helper.exe')
  run('cl', [
    '/nologo', '/std:c++17', '/EHsc', '/MD', '/O2', '/utf-8', '/D_WIN32_WINNT=0x0A00',
    '/I' + dirname(resolve(sdkRoot, sdk.header)), resolve(root, 'windows/Main.cpp'),
    '/Fo' + resolve(bin, 'Main.obj'), '/Fe' + output, library,
    '/link', 'windowsapp.lib', 'd3d11.lib', 'd3dcompiler.lib', 'dxgi.lib', 'user32.lib', 'advapi32.lib', 'bcrypt.lib', 'version.lib',
  ])
  console.log('app-cast: built ' + output)
  process.exit(0)
}
const output = resolve(bin, 'dsh-app-cast-helper')
const sources = readdirSync(resolve(root, 'Sources')).filter(name => name.endsWith('.swift')).sort()
const frameworks = ['ScreenCaptureKit', 'Metal', 'IOSurface', 'CoreFoundation', 'CoreMedia', 'CoreVideo', 'AppKit', 'CoreGraphics']
run('xcrun', [
  'swiftc', '-swift-version', '5', '-O', '-target', (arch === 'x64' ? 'x86_64' : 'arm64') + '-apple-macosx14.0',
  '-I', dirname(resolve(sdkRoot, sdk.header)), '-import-objc-header', resolve(root, 'Sources/Bridge.h'),
  ...sources.map(name => resolve(root, 'Sources', name)), library, '-lc++', '-lbsm',
  ...frameworks.flatMap(name => ['-framework', name]), '-o', output,
])
run('codesign', ['-s', '-', '-f', output])
console.log('app-cast: built ' + output)
