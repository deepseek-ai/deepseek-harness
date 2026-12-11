/** Build the Computer Use animator from its installed sources before signing the Desktop runtime. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { matchingArchitecture, nativeBuildEnvironment } from './native-package-builds.mjs'

/**
 * @param root - Materialized runtime containing the installed plugin, if selected.
 * @param target - Packaging platform and CPU.
 */
export function buildCuaAnimator(root: string, target: { platform: string; arch: string }): void {
  const plugin = join(root, 'node_modules/@deepseek-ai/dsh-cua-animations')
  if (!existsSync(join(plugin, 'package.json'))) return
  const native = join(plugin, 'native')
  execFileSync(process.execPath, [join(native, 'build.mjs'), '--arch', target.arch],
    { cwd: plugin, env: nativeBuildEnvironment(target.arch), stdio: 'inherit' })
  const platform = `${target.platform}-${target.arch}`
  const prefix = join(native, 'bin', platform, 'dsh-cua-animator')
  const bytes = readFileSync(target.platform === 'win32' ? prefix + '.exe' : prefix)
  const record = JSON.parse(readFileSync(prefix + '.json', 'utf8')) as { platform?: unknown; sha256?: unknown }
  if (record.platform !== platform || record.sha256 !== createHash('sha256').update(bytes).digest('hex')) {
    throw new Error(`desktop runtime: CUA animator differs from its build record for ${platform}`)
  }
  if (!matchingArchitecture(bytes, target)) throw new Error(`desktop runtime: CUA animator is not ${platform}`)
}
