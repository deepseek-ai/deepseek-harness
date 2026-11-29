/**
 * Select and start the TypeScript compiler that emits and type-checks this repository.
 *
 * `DSH_TYPESCRIPT_COMPILER` names one of three interchangeable implementations: `typescript6`, the JavaScript
 * compiler of the `typescript` dependency; `typescript7`, the official native compiler installed under that
 * alias; and `tsrs`, the Rust port of the same TypeScript 7 release. Every command-line compilation in the
 * repository starts the selected one with the same arguments.
 *
 * {@link resolveCompilerSelection} is the only decision, and applies three rules in order. The variable names
 * the implementation on any machine. Without it, `DSH_EXPERIMENTAL_TYPESCRIPT_COMPILER=1` selects the
 * {@link EXPERIMENTAL_COMPILERS} entry of the machine. Without either, every machine compiles with
 * {@link DEFAULT_COMPILER}, as it did before the native compilers were installed. A command resolves once,
 * where it starts. Each of its steps that compiles then starts that implementation with
 * {@link implementationArgs}, which reads the implementation's row of {@link IMPLEMENTATIONS} and nothing else.
 *
 * Command text starts the compiler with the `tsc-compat` command: `tsc-compat -b tsconfig.client.json` in a
 * package script, and `pnpm exec tsc-compat -b tsconfig.client.json` in a terminal, workflow, hook, or shell
 * script. [Its package](./tsc-compat/package.json) is a local dependency of the root manifest, so pnpm puts
 * the command on the `PATH` of every workspace package script, and its launcher calls
 * {@link runSelectedCompiler}. That process is the start of its own command, so it resolves and then starts
 * the implementation. A repository script imports this module instead. Every package script, workflow, and
 * repository script starts a compiler through this module, because a bare `tsc` resolves to a different
 * TypeScript major depending on which workspace package runs it
 * ([call-site check](./verify-typescript-compiler.ts)). The module is not a command itself: run as one, it
 * names `tsc-compat` and exits with 1.
 *
 * The compiler API that gates, Typert, and tests import is the `typescript` dependency, TypeScript 6,
 * whatever this module selects.
 *
 * The `tsc-compat` launcher runs under plain `node` and imports this file. Node type stripping accepts
 * erasable syntax only and resolves no tsconfig `paths`, so the file imports only `node:` modules.
 */

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Environment variable that names the compiler implementation. */
export const COMPILER_SELECTOR = 'DSH_TYPESCRIPT_COMPILER'

/**
 * Environment variable that, set to `1`, selects {@link EXPERIMENTAL_COMPILERS} where
 * `DSH_TYPESCRIPT_COMPILER` names no implementation. Unset or empty is off, and any other value is an error.
 */
export const EXPERIMENTAL_COMPILER_SWITCH = 'DSH_EXPERIMENTAL_TYPESCRIPT_COMPILER'

/** How one compiler implementation starts. */
export interface CompilerImplementation {
  /** Name the root manifest installs the package under. */
  readonly package: string
  /** Key of the launcher in the package's `bin` map. */
  readonly bin: string
  /** Node options the launcher needs. */
  readonly nodeArguments: readonly string[]
  /** Compiler arguments that make its watch mode poll for changes; empty when it has no polling option. */
  readonly pollingWatchArguments: readonly string[]
  /** Name of the official compiler of the other TypeScript major, which type-checks a second time what this one builds. */
  readonly crossCheck: string
}

/**
 * The compiler implementations by the name `DSH_TYPESCRIPT_COMPILER` gives them. `typescript6` runs on the
 * V8 heap, and the Host programs exceed Node's default heap limit. The native compilers reject the watch
 * options of `typescript6` and have no polling option of their own.
 */
export const IMPLEMENTATIONS = {
  typescript6: {
    package: 'typescript',
    bin: 'tsc',
    nodeArguments: ['--max-old-space-size=8192'],
    pollingWatchArguments: ['--watchFile', 'fixedPollingInterval', '--watchDirectory', 'fixedPollingInterval'],
    crossCheck: 'typescript7',
  },
  typescript7: { package: 'typescript7', bin: 'tsc', nodeArguments: [], pollingWatchArguments: [], crossCheck: 'typescript6' },
  tsrs: { package: 'tsrs', bin: 'tsrs', nodeArguments: [], pollingWatchArguments: [], crossCheck: 'typescript6' },
} as const satisfies Record<string, CompilerImplementation>

/** Name of a compiler implementation. */
export type TypeScriptCompiler = keyof typeof IMPLEMENTATIONS

/**
 * Implementation that compiles on every machine when the environment selects none. It is the compiler the
 * repository used before the native compilers were installed, so what an unconfigured machine checks, builds,
 * and releases does not change.
 */
export const DEFAULT_COMPILER: TypeScriptCompiler = 'typescript6'

/**
 * Implementations that the experimental switch selects: the official native compiler on a CI machine
 * (`CI=true`), and its faster port on any other machine.
 */
export const EXPERIMENTAL_COMPILERS = {
  ci: 'typescript7',
  local: 'tsrs',
} as const satisfies Record<'ci' | 'local', TypeScriptCompiler>

/** A resolved compiler and what selected it. */
export interface CompilerSelection {
  readonly compiler: TypeScriptCompiler
  /**
   * `named` when `DSH_TYPESCRIPT_COMPILER` names the compiler, `experimental` when the experimental switch
   * selected it, and `default` when the environment selects nothing. A process inside a command that already
   * resolved reads `named`, because the command names its result in the environment.
   */
  readonly source: 'named' | 'experimental' | 'default'
}

/**
 * Test whether a string names a compiler implementation.
 * @param name - Candidate name.
 * @returns Whether {@link IMPLEMENTATIONS} has a row of that name.
 */
export function isCompiler(name: string): name is TypeScriptCompiler {
  return Object.hasOwn(IMPLEMENTATIONS, name)
}

function experimentalSwitchEnabled(env: NodeJS.ProcessEnv): boolean {
  const value = env[EXPERIMENTAL_COMPILER_SWITCH]
  if (value === undefined || value === '') return false
  if (value === '1') return true
  throw new Error(`typescript-compiler: ${EXPERIMENTAL_COMPILER_SWITCH} must be 1 when set, got ${JSON.stringify(value)}`)
}

/**
 * Resolve the compiler that the environment selects, and what selected it. No other code reads `CI` or the
 * experimental switch to choose a compiler.
 * @param env - Environment carrying `DSH_TYPESCRIPT_COMPILER`, `DSH_EXPERIMENTAL_TYPESCRIPT_COMPILER`, and `CI`.
 * @returns The implementation `DSH_TYPESCRIPT_COMPILER` names. When that variable is unset or empty and the
 *   experimental switch is `1`, the {@link EXPERIMENTAL_COMPILERS} entry of the machine: `ci` with `CI=true`,
 *   `local` otherwise. When neither selects, {@link DEFAULT_COMPILER}.
 * @throws If `DSH_TYPESCRIPT_COMPILER` names no implementation, or if the experimental switch has a value other
 *   than `1`, whether or not an implementation is named.
 */
export function resolveCompilerSelection(env: NodeJS.ProcessEnv = process.env): CompilerSelection {
  const experimental = experimentalSwitchEnabled(env)
  const requested = env[COMPILER_SELECTOR]
  if (requested !== undefined && requested !== '') {
    if (isCompiler(requested)) return { compiler: requested, source: 'named' }
    throw new Error(
      `typescript-compiler: ${COMPILER_SELECTOR}=${JSON.stringify(requested)} names no compiler;`
      + ` expected one of ${Object.keys(IMPLEMENTATIONS).join(', ')}`,
    )
  }
  if (experimental) return { compiler: EXPERIMENTAL_COMPILERS[env.CI === 'true' ? 'ci' : 'local'], source: 'experimental' }
  return { compiler: DEFAULT_COMPILER, source: 'default' }
}

/**
 * Resolve the compiler that the environment selects.
 * @param env - Environment that {@link resolveCompilerSelection} reads.
 * @returns The implementation of that selection.
 * @throws As {@link resolveCompilerSelection}.
 */
export function resolveCompiler(env: NodeJS.ProcessEnv = process.env): TypeScriptCompiler {
  return resolveCompilerSelection(env).compiler
}

/**
 * Resolve the compiler of the command that this process runs, and name it in the environment. Every process
 * the command starts, including a package script that runs `tsc-compat`, then compiles with the same implementation.
 * @param env - Environment of this process; receives the resolved name in `DSH_TYPESCRIPT_COMPILER`.
 * @returns The resolved implementation.
 * @throws As {@link resolveCompiler}.
 */
export function resolveCommandCompiler(env: NodeJS.ProcessEnv = process.env): TypeScriptCompiler {
  const compiler = resolveCompiler(env)
  env[COMPILER_SELECTOR] = compiler
  return compiler
}

/** The manifest fields this repository reads from an installed compiler package. */
export interface CompilerManifest {
  readonly name: string
  readonly version: string
  readonly bin?: Readonly<Record<string, string>>
  /** Present in tsrs: the TypeScript release whose behavior the port reproduces. */
  readonly tsrs?: { readonly typescriptVersion?: string }
}

function manifestPath(compiler: TypeScriptCompiler): string {
  // The packages export no `./bin/*`, so the launcher is located through the exported manifest.
  return fileURLToPath(import.meta.resolve(`${IMPLEMENTATIONS[compiler].package}/package.json`))
}

/**
 * Read the manifest of an installed compiler package.
 * @param compiler - Implementation whose package is read.
 * @returns The installed manifest.
 * @throws If the package is not installed.
 */
export function compilerManifest(compiler: TypeScriptCompiler): CompilerManifest {
  return JSON.parse(readFileSync(manifestPath(compiler), 'utf8')) as CompilerManifest
}

/**
 * Describe a compiler for a command's start line.
 * @param compiler - Implementation to describe.
 * @returns The implementation name and its installed version.
 * @throws If the package is not installed.
 */
export function describeCompiler(compiler: TypeScriptCompiler): string {
  return `${compiler} ${compilerManifest(compiler).version}`
}

/**
 * Describe the compiler a command resolved, for its start line.
 * @param selection - Selection the command resolved where it started.
 * @returns The description of the compiler, followed by the experimental switch when the switch selected it.
 * @throws If the package is not installed.
 */
export function describeCompilerSelection(selection: CompilerSelection): string {
  const description = describeCompiler(selection.compiler)
  return selection.source === 'experimental' ? `${description} (${EXPERIMENTAL_COMPILER_SWITCH}=1)` : description
}

/**
 * Resolve the Node arguments that start one implementation. A step passes the compiler its command resolved;
 * a caller that must compile with one particular implementation names it.
 * @param compiler - Implementation to start.
 * @param compilerArguments - Arguments after the compiler command, exactly as `tsc` would receive them.
 * @returns Arguments for `process.execPath`.
 * @throws If the package is not installed or declares no such command.
 */
export function implementationArgs(compiler: TypeScriptCompiler, compilerArguments: readonly string[]): string[] {
  const implementation: CompilerImplementation = IMPLEMENTATIONS[compiler]
  const launcher = compilerManifest(compiler).bin?.[implementation.bin]
  if (launcher === undefined) throw new Error(`typescript-compiler: ${implementation.package} declares no ${implementation.bin} command`)
  return [...implementation.nodeArguments, join(dirname(manifestPath(compiler)), launcher), ...compilerArguments]
}

/**
 * Render a compiler command for progress and failure reports.
 * @param compiler - Implementation the step starts.
 * @param summary - Compiler arguments as shown to the reader; a caller summarizes a long reference list.
 * @returns The implementation's command name followed by the summary.
 */
export function compilerDisplayCommand(compiler: TypeScriptCompiler, summary: string): string {
  return `${IMPLEMENTATIONS[compiler].bin} ${summary}`
}

/**
 * Run the `tsc-compat` command in this process: resolve the compiler that the environment selects and start it.
 * Where Node can replace its process, the compiler replaces this one and the call does not return. Where it
 * cannot, as on Windows, the compiler runs as a child, and its exit code becomes the exit code of this process.
 * A selection that {@link resolveCompiler} rejects prints that error and sets exit code 1 without starting a
 * compiler.
 * @param compilerArguments - Arguments after the command, exactly as `tsc` would receive them.
 * @throws If the package of the selected compiler is not installed or declares no such command.
 */
export function runSelectedCompiler(compilerArguments: readonly string[]): void {
  let compiler: TypeScriptCompiler
  try {
    compiler = resolveCompiler()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
    return
  }
  const args = implementationArgs(compiler, compilerArguments)
  // Node cannot replace its process on Windows; there the compiler runs as a child.
  if (process.platform !== 'win32' && process.execve !== undefined) process.execve(process.execPath, [process.execPath, ...args])
  process.exitCode = spawnSync(process.execPath, args, { stdio: 'inherit' }).status ?? 1
}

if (import.meta.main) {
  console.error(
    'typescript-compiler: this module is not a command. Start the compiler with `tsc-compat <arguments>` in a package script,'
    + ' or with `pnpm exec tsc-compat <arguments>` in a terminal, workflow, hook, or shell script.',
  )
  process.exitCode = 1
}
