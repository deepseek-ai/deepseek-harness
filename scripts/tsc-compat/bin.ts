#!/usr/bin/env node
/**
 * The `tsc-compat` command: start the TypeScript compiler that the environment selects, with the arguments
 * `tsc` would receive. The root manifest installs this package as a local dependency, so pnpm puts the command
 * on the `PATH` of every workspace package script. [The compiler entry](../typescript-compiler.ts) owns the
 * selection and the launch.
 *
 * The first line must stay `#!/usr/bin/env node`. pnpm reads from it which program its shim runs this file
 * with, and it has no default program for `.ts`: without the line, the `.cmd` shim on Windows and the shell
 * shim elsewhere execute the file itself, which fails.
 *
 * Node runs this file without a loader, so it imports the entry by relative path and nothing else.
 */

import { runSelectedCompiler } from '../typescript-compiler.ts'

runSelectedCompiler(process.argv.slice(2))
