/** Build the checkout's Computer Use helper for this host, independently of release staging. */
import { constants, existsSync } from 'node:fs'
import { access, mkdir, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'
import { execa } from 'execa'
import { z } from 'zod'
import { verifyMacOSRuntimeCode } from '../apps/desktop/scripts/verify-macos-signature.mjs'
import { withFileLock, writeFileAtomic } from '../packages/util/atomic-write/src/index.ts'
import { CLIENT_BUILD_PROFILE_SELECTOR, parseClientBuildProfile } from './client-build-environment.ts'
import { CUA_APPLICATION, cuaApplicationDigest } from './cua-helper/payload.ts'
import { isEntry } from './release/process.ts'

type Variant = 'dev' | 'release'
interface BuildHost {
  platform: NodeJS.Platform
  arch: string
  env: NodeJS.ProcessEnv
}

const tools = {
  async run(command: string, args: string[]): Promise<void> {
    await execa(command, args, { stdio: 'inherit', killDescendants: true })
  },
  verifyMacOSRuntimeCode,
}

function macSigning(variant: Variant, env: NodeJS.ProcessEnv) {
  const identity = env.DSH_CUA_SIGNING_IDENTITY
  const keychain = env.DSH_CUA_SIGNING_KEYCHAIN
  if (variant === 'dev' && identity === undefined && keychain === undefined) return { args: ['--identity', '-'] }
  if (!identity || /^[-\s]/u.test(identity) || !keychain || !posix.isAbsolute(keychain)) {
    throw new Error('CUA: supply DSH_CUA_SIGNING_IDENTITY and an absolute DSH_CUA_SIGNING_KEYCHAIN path together; both are required for official macOS builds')
  }
  const args = ['--identity', identity, '--keychain', keychain]
  if (variant === 'dev') return { args }
  const match = /^Developer ID Application: (.+ \(([A-Z0-9]{10})\))$/u.exec(identity)
  if (!match?.[1] || !match[2]) throw new Error('CUA: official DSH_CUA_SIGNING_IDENTITY must be the full Developer ID Application: Name (TEAMID) certificate name')
  return { args, expected: { signingIdentity: match[1], teamId: match[2] } }
}

interface Target {
  native: string
  prepared: string
  arch: 'arm64' | 'x64'
  variant: Variant
}

async function buildMac({ native, prepared, arch, variant }: Target, env: NodeJS.ProcessEnv, runner: typeof tools): Promise<string> {
  const signing = macSigning(variant, env)
  await runner.run('/usr/bin/xcrun', ['python3', join(native, 'build_app.py'),
    '--scratch-path', join(native, '.build', `runtime-${arch}`), '--output-directory', prepared,
    '--arch', arch === 'x64' ? 'x86_64' : arch, '--variant', variant, ...signing.args])
  const { bundle } = z.object({ bundle: z.string().regex(/^[a-f0-9]{64}$/u) }).strict().parse(
    JSON.parse(await readFile(join(prepared, 'current.json'), 'utf8')),
  )
  const application = join(prepared, bundle, variant === 'dev' ? 'DSH Computer Use Dev.app' : CUA_APPLICATION)
  await access(join(application, 'Contents/MacOS/dsh-cua-native'), constants.X_OK)
  if (signing.expected) runner.verifyMacOSRuntimeCode(application, signing.expected)
  return bundle
}

async function buildWindows({ native, prepared, arch }: Target, runner: typeof tools): Promise<string> {
  const stage = await mkdtemp(join(prepared, '.publish-'))
  try {
    await runner.run('dotnet', ['publish', join(native, 'entry/CuaWindows.csproj'),
      '--configuration', 'Release', '--runtime', `win-${arch}`, '--self-contained', 'true',
      '--output', stage, '-p:EnableWindowsTargeting=true'])
    if (!(await stat(join(stage, 'dsh-cua-windows.exe'))).isFile()) throw new Error('CUA: dotnet publish did not produce a Windows helper')
    // Keep the whole publish directory, including sidecar DLLs, immutable while a running Host uses it.
    const generation = cuaApplicationDigest(stage)
    const destination = join(prepared, generation)
    if (!existsSync(destination)) await rename(stage, destination)
    else if (cuaApplicationDigest(destination) !== generation) throw new Error(`CUA: corrupted Windows helper at ${destination}`)
    return generation
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

/**
 * Atomically select a complete host generation or record an explicit opt-out. A failed build preserves the prior selection.
 * @param root - Repository root.
 * @param host - Current process platform, architecture and build environment.
 * @param runner - Native compiler and signing tools.
 * @returns Completion after publication, or immediately for hosts without a native provider.
 */
export async function buildNativeCua(root: string, host: BuildHost, runner = tools): Promise<void> {
  const { platform, arch, env } = host
  const skip = env.DSH_SKIP_CUA_HELPER_BUILD
  if (skip !== undefined && skip !== '1') throw new Error('CUA: DSH_SKIP_CUA_HELPER_BUILD must be 1 or unset')
  const profile = parseClientBuildProfile(env[CLIENT_BUILD_PROFILE_SELECTOR]) ?? env.DSH_CLIENT_BUILD_PROFILE
  if ((platform !== 'darwin' && platform !== 'win32') || (arch !== 'arm64' && arch !== 'x64')) return
  const provider = platform === 'darwin' ? 'cua-macos' : 'cua-windows'
  const native = join(root, 'packages/computer-use', provider, 'native')
  const prepared = join(native, '.build/prepared', arch)
  const selection = join(prepared, 'selection.json')
  const target: Target = { native, prepared, arch, variant: profile === 'official' ? 'release' : 'dev' }
  await mkdir(prepared, { recursive: true })
  await withFileLock(selection, async () => {
    if (skip === '1') {
      await writeFileAtomic(selection, '{"variant":"skipped"}\n', { mode: 0o644 })
      return
    }
    const generation = platform === 'darwin' ? await buildMac(target, env, runner) : await buildWindows(target, runner)
    await writeFileAtomic(selection, `${JSON.stringify({ variant: target.variant, generation })}\n`, { mode: 0o644 })
  }, { waitMs: 300_000 })
}

if (isEntry(import.meta.url)) {
  if (process.argv.length > 2) throw new Error('Usage: pnpm run build:native-cua (host architecture only)')
  await buildNativeCua(resolve(import.meta.dirname, '..'), process)
}
