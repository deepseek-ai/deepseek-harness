/** Keep the packaged runtime executable and its libraries available to sandboxed workers. */
import { dirname } from 'node:path/posix'

/**
 * Find the deepest directory containing both the executable and the loaded module, or undefined
 * when they meet only at `/tmp` or higher.
 * @param executable - Host process executable path.
 * @param moduleFile - Absolute path of the loaded Bubblewrap module.
 * @returns The shared directory, or undefined when binding it would expose unrelated temporary files.
 */
function sharedApplicationDirectory(executable: string, moduleFile: string): string | undefined {
  const left = dirname(executable).split('/')
  const right = dirname(moduleFile).split('/')
  let shared = 0
  while (shared < left.length && shared < right.length && left[shared] === right[shared]) shared += 1
  // Both paths are absolute, so the first two segments are '' and 'tmp'. Sharing only those means /tmp itself.
  if (shared <= 2) return undefined
  return left.slice(0, shared).join('/')
}

/**
 * An AppImage can run from a mount or an extracted directory under `/tmp`, and its executable and
 * loaded Bubblewrap module can sit in different subdirectories of that tree: an Electron binary at
 * the root with `resources/app.asar`, or a bundled Node binary under `resources/`.
 * @param executable - Host process executable path.
 * @param moduleFile - Absolute path of the loaded Bubblewrap module.
 * @returns A read-only bind for the shared application directory hidden by the private `/tmp`, or no arguments.
 */
export function temporaryRuntimeMount(executable: string, moduleFile: string): string[] {
  const root = sharedApplicationDirectory(executable, moduleFile)
  if (root === undefined || !root.startsWith('/tmp/')) return []
  return ['--ro-bind', root, root]
}
