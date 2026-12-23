/**
 * Which of the other directories of a Session's environment can be granted and listed, read through the
 * execution-world filesystem. The module holds no state.
 * @module
 */

import { isAbsolute, relative, sep } from 'node:path'
import type { FileSystem } from '@deepseek-ai/dsh-fs'

/**
 * Whether physical `path` is physical `root` or lies below it; the test is lexical.
 * @param root - physical absolute directory.
 * @param path - physical absolute path.
 * @returns whether `root` contains `path`.
 */
export function within(root: string, path: string): boolean {
  const rest = relative(root, path)
  return rest === '' || (rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest))
}

/**
 * Resolve a path to the existing directory it names.
 * @param fs - execution-world filesystem.
 * @param path - absolute directory path.
 * @param signal - cancellation of the reads.
 * @returns the physical directory, or undefined when the path names no existing directory.
 */
export async function physicalDirectory(fs: FileSystem, path: string, signal: AbortSignal): Promise<string | undefined> {
  const target = await fs.resolve(path, { signal })
  return (await fs.stat(target, signal))?.type === 'directory' ? fs.processPath(target) : undefined
}

/**
 * Choose the listed directories a Session can use right now, in listed order. A directory is left out when
 * it is not an existing directory under its own physical path, which is what the sandbox requires of a
 * write root; when it is the Session's main folder or lies inside it, where the workspace root already
 * covers it; or when another chosen directory contains it.
 * @param inspect - resolves an absolute path to the existing physical directory it names, or to undefined.
 * @param main - physical main folder of the Session, or undefined when its header records no directory.
 * @param roots - the other directories of the environment the Session follows.
 * @returns the directories to grant and list.
 */
export async function usableDirectories(
  inspect: (path: string) => Promise<string | undefined>, main: string | undefined, roots: readonly string[],
): Promise<string[]> {
  const candidates = [...new Set(roots)].filter(root => isAbsolute(root))
  const physical = await Promise.all(candidates.map(inspect))
  const present = candidates.filter((root, index) => physical[index] === root && (main === undefined || !within(main, root)))
  return present.filter(root => !present.some(other => other !== root && within(other, root)))
}
