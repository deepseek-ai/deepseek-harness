/** Keep the packaged Desktop executable and its libraries available to sandboxed workers. */
import { dirname } from 'node:path/posix'

/**
 * An AppImage can run from a mount or an extracted directory under `/tmp`.
 * Only the running executable and the module loaded from its archive identify the application directory.
 * @param executable - Host process executable path.
 * @param moduleFile - Absolute path of the loaded Bubblewrap module.
 * @returns A read-only bind for the application directory hidden by the private `/tmp`, or no arguments.
 */
export function temporaryRuntimeMount(executable: string, moduleFile: string): string[] {
  const root = dirname(executable)
  if (!root.startsWith('/tmp/') || !moduleFile.startsWith(`${root}/resources/app.asar/`)) return []
  return ['--ro-bind', root, root]
}
