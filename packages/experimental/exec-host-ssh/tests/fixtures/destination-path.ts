/** The `PATH` of a test destination, which runs on this machine and would otherwise find this machine's executables. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'

/**
 * Create `directory` with a `node` and an `rg`, and put it before this machine's `PATH`. Each is the given POSIX shell
 * script, or one that fails, which stands for a destination without that executable.
 * @param directory - directory to create for the two executables.
 * @param scripts - bodies of the executables the destination has.
 * @returns the `PATH` value for the destination's shell.
 */
export function destinationPath(directory: string, scripts: { readonly node?: string; readonly rg?: string } = {}): string {
  mkdirSync(directory, { recursive: true })
  for (const name of ['node', 'rg'] as const) {
    writeFileSync(join(directory, name), `#!/bin/sh\n${scripts[name] ?? 'exit 127'}\n`, { mode: 0o700 })
  }
  return `${directory}${delimiter}${process.env.PATH ?? ''}`
}
