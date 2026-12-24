/** Read the source checkout's native helper selection without changing any build output. */
import { constants } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { NativeError } from './native-client.ts'

const Selection = z.union([
  z.strictObject({ variant: z.literal('skipped') }),
  z.strictObject({ variant: z.enum(['dev', 'release']), generation: z.string().regex(/^[a-f0-9]{64}$/) }),
])

/** Inputs for resolving a prebuilt helper at provider activation. */
export interface NativeHelperSpec {
  /** Platform provider package directory. */
  packageRoot: string
  /** Architecture of the host that runs the helper. */
  architecture: 'arm64' | 'x64'
  /** Receives notices for skipped builds. */
  logger: { warn(message: string): void }
}

/**
 * Recognize a declared package directory inside a DSH source checkout.
 * @param packageRoot - Real directory containing the platform package.
 * @param directory - Repository-relative source directory owned by that provider.
 * @returns Whether to use the checkout's selection instead of an installed payload.
 */
export async function sourceNativePackage(packageRoot: string, directory: string): Promise<boolean> {
  const root = resolve(packageRoot, '../../..')
  if (join(root, directory) !== packageRoot) return false
  try {
    const manifest: unknown = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    return typeof manifest === 'object' && manifest !== null && 'name' in manifest && manifest.name === '@deepseek-ai/dsh-root'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/**
 * Resolve the immutable generation selected by a local build, never a previous generation or installed binary.
 * @param spec - Source package and host inputs.
 * @param platform - Native provider that owns the selected executable.
 * @returns The executable path, or undefined only if the build explicitly skipped this helper.
 * @throws NativeError if the selection or its executable is missing or invalid.
 */
export async function sourceNativeHelper(spec: NativeHelperSpec, platform: 'macos' | 'windows'): Promise<string | undefined> {
  const { packageRoot, architecture, logger } = spec
  const directory = join(packageRoot, 'native', '.build', 'prepared', architecture)
  const path = join(directory, 'selection.json')
  try {
    const selection = Selection.parse(JSON.parse(await readFile(path, 'utf8')))
    if (selection.variant === 'skipped') {
      logger.warn('The build skipped the Computer Use helper. Computer Use is unavailable. Run pnpm run build:native-cua and restart DSH to enable it.')
      return undefined
    }
    const application = selection.variant === 'dev' ? 'DSH Computer Use Dev.app' : 'DSH Computer Use.app'
    const executable = platform === 'macos'
      ? join(directory, selection.generation, application, 'Contents', 'MacOS', 'dsh-cua-native')
      : join(directory, selection.generation, 'dsh-cua-windows.exe')
    if (!(await stat(executable)).isFile()) throw new NativeError('NATIVE_HELPER_INVALID', `Not a file: ${executable}`)
    await access(executable, platform === 'macos' ? constants.X_OK : constants.R_OK)
    return executable
  } catch (cause) {
    throw new NativeError('NATIVE_HELPER_UNAVAILABLE', `Cannot load the Computer Use helper selected by ${path}. Run pnpm run build:native-cua on the target platform and restart DSH.`, { cause })
  }
}
