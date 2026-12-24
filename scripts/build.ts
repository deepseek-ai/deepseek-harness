/**
 * Build repository artifacts, type-check the aggregate test and script programs, or both.
 *
 * `--scope artifacts` emits every artifact and binds the client outputs to their public environment.
 * macOS and Windows builds prepare the host Computer Use helper and, when its toolchain is installed, the animator.
 * `--scope check` type-checks only the Host and Client aggregate programs against the package
 * declarations already on disk; the default runs both step sets as one dependency graph, so the
 * aggregate checks overlap the remaining artifact steps. `--scope typecheck` (`pnpm run typecheck`)
 * generates Typert declarations before package compilation, then type-checks every package project
 * and both aggregate programs without bundling.
 *
 * `--stage-dsh-docs` (added by `pnpm run build` and `build:official`) installs the published
 * documentation subset into the `@deepseek-ai/dsh` package tree after every step passes. The
 * package has no `prepack` hook: packing it publishes the tree the latest complete build wrote,
 * and `release:pack` refuses to run while the package's own `docs/` lacks the staged tree.
 *
 * `--cross-check`, with `--scope typecheck` (`pnpm run typecheck:cross-check`), type-checks with the
 * official compiler of the other TypeScript major than the one that builds on this machine. That
 * compiler does not accept the build's incremental state, so it compiles every project, and the next
 * build compiles every project again.
 */

import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  CLIENT_BUILD_RECORD_PATH,
  CLIENT_BUILD_PROFILE_SELECTOR,
  clientBuildProcessEnvironment,
  repositoryClientBuildEnvironment,
  resolveClientBuildEnvironment,
  writeClientBuildRecord,
} from './client-build-environment.ts'
import { aggregateBuildArgs, aggregateCheckArgs, contractSteps, libraryBuildSteps } from './compile-referenced-projects.ts'
import type { LibraryStep } from './compile-referenced-projects.ts'
import { pnpmCommand } from './release/process.ts'
import { defaultParallelism, describeDefaultParallelism } from './parallelism.ts'
import {
  COMPILER_SELECTOR,
  IMPLEMENTATIONS,
  compilerDisplayCommand,
  describeCompiler,
  describeCompilerSelection,
  implementationArgs,
  resolveCommandCompiler,
  resolveCompilerSelection,
} from './typescript-compiler.ts'
import type { TypeScriptCompiler } from './typescript-compiler.ts'
import { runAggregate } from './run-gates.ts'
import type { Gate } from './run-gates.ts'
import { stagePublishedDshDocs } from './stage-dsh-docs.ts'

/**
 * Steps one build invocation runs: every artifact and check, only artifacts, only aggregate checks,
 * or every type check with the generated Typert declarations it needs.
 */
export type BuildScope = 'complete' | 'artifacts' | 'check' | 'typecheck'

/** Parsed command-line selection of one build invocation. */
export interface BuildArguments {
  readonly scope: BuildScope
  /** Artifact profile requested by `--profile`; `complete` and `artifacts` scopes only. */
  readonly profile: string | undefined
  /** Run build steps without overlap, including when a concurrency override is set. */
  readonly serial: boolean
  /** Install the published documentation subset for `@deepseek-ai/dsh` as a final artifact step. */
  readonly stageDshDocs: boolean
  /** Type-check with the official compiler of the other TypeScript major; `typecheck` scope only. */
  readonly crossCheck: boolean
}

/**
 * Parse the build command line.
 * @param args - Arguments after the script path.
 * @returns The selected scope, the requested client build profile, and the step options.
 * @throws If an option is unknown, the scope is not `artifacts`, `check`, or `typecheck`,
 *   `--profile` accompanies `--scope check` or `--scope typecheck`, or `--cross-check` accompanies
 *   any scope other than `typecheck`.
 */
export function parseBuildArguments(args: readonly string[]): BuildArguments {
  const { values } = parseArgs({
    args: [...args],
    options: {
      'cross-check': { type: 'boolean', default: false },
      profile: { type: 'string' },
      scope: { type: 'string' },
      serial: { type: 'boolean', default: false },
      'stage-dsh-docs': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  })
  if (values.scope !== undefined && values.scope !== 'artifacts' && values.scope !== 'check' && values.scope !== 'typecheck') {
    throw new Error(`build: --scope must be artifacts, check, or typecheck, got ${JSON.stringify(values.scope)}; omit it for the complete build`)
  }
  const scope: BuildScope = values.scope ?? 'complete'
  if ((scope === 'check' || scope === 'typecheck') && values.profile !== undefined) {
    throw new Error(`build: --profile selects artifact values and does not apply to --scope ${scope}`)
  }
  if (values['stage-dsh-docs'] && scope !== 'complete' && scope !== 'artifacts') {
    throw new Error(`build: --stage-dsh-docs installs build output and does not apply to --scope ${scope}`)
  }
  // A build that emitted with another compiler than its default would leave artifacts nobody asked for.
  if (values['cross-check'] && scope !== 'typecheck') {
    throw new Error('build: --cross-check type-checks with the other TypeScript major and applies only to --scope typecheck')
  }
  return {
    scope,
    profile: values.profile,
    serial: values.serial,
    stageDshDocs: values['stage-dsh-docs'],
    crossCheck: values['cross-check'],
  }
}

/** Package whose native build leaves the Computer Use animator of this machine's platform. */
const ANIMATOR_PACKAGE = 'packages/computer-use/cua-animations'

/** Exit status and error output of the animator build script's `--check-toolchain` run. */
export interface AnimatorToolchainCheck {
  readonly status: number | null
  readonly stderr: string
}

/**
 * Decide whether an artifact build compiles the Computer Use animator. The animator exists for macOS and Windows.
 * There, a machine with the animator's toolchain builds it, and a compilation failure fails the build; a machine
 * without that toolchain skips it, so that a build does not require the Swift toolchain or the .NET SDK.
 * @param root - Repository root.
 * @param platform - Platform this build runs on.
 * @param check - Runs the animator build script with `--check-toolchain`: status 0 when the toolchain is installed,
 *   status 2 with the missing toolchain named on standard error when it is not.
 * @returns Whether to add the animator step, with the warning to print when the toolchain is not installed.
 * @throws If the check ends with any other status.
 */
export function animatorBuild(
  root: string,
  platform: NodeJS.Platform,
  check: (script: string) => AnimatorToolchainCheck = script => spawnSync(process.execPath, [script, '--check-toolchain'], { encoding: 'utf8' }),
): { readonly build: boolean; readonly warning?: string } {
  if (platform !== 'darwin' && platform !== 'win32') return { build: false }
  const { status, stderr } = check(resolve(root, ANIMATOR_PACKAGE, 'native/build.mjs'))
  if (status === 0) return { build: true }
  if (status !== 2) throw new Error(`build: the Computer Use animator toolchain check failed (${String(status)}): ${stderr.trim()}`)
  return {
    build: false,
    warning: `build: skipping the Computer Use animator: ${stderr.trim()}. Computer Use draws no window border or pointer `
      + `until \`pnpm --dir ${ANIMATOR_PACKAGE} run build:native\` builds it.`,
  }
}

/**
 * Construct the build steps of one scope as a gate dependency graph.
 * Artifact steps generate Typert from source before Host compilation, then bundle Host,
 * Desktop, and Client artifacts before Web. The system addon precedes Host compilation.
 * Computer Use builds independently of the TypeScript programs.
 * The typecheck scope generates Typert before compiling Host and Client packages; it writes no
 * bundle. In complete and typecheck scopes each aggregate check waits only for its own face's
 * package compilation; alone, the
 * checks have no predecessors and read whatever declarations already exist. The typecheck scope
 * checks aggregates in build mode, which skips a program whose tsbuildinfo is current; the other
 * scopes use project mode, which compiles no reference.
 * @param root - Repository root containing the compiler and bundle configurations.
 * @param scope - Steps to include.
 * @param compiler - Compiler the command resolved; each compiler step starts it.
 * @param environment - Environment overlay applied to every step; the parent value of a key mapped to `undefined` is removed.
 * @param serial - Whether each step must wait for the preceding step in report order.
 * @param animator - Whether the artifact steps include the Computer Use animator, as {@link animatorBuild} decides.
 * @param platform - Build host. Only macOS and Windows have a local Computer Use helper.
 * @returns The gate graph in report order.
 * @throws If an aggregate configuration is invalid.
 */
export function buildGates(
  root: string,
  scope: BuildScope,
  compiler: TypeScriptCompiler,
  environment: Readonly<Record<string, string | undefined>> = {},
  serial = false,
  animator = false,
  platform: NodeJS.Platform = process.platform,
): Gate[] {
  const env = { ...environment }
  const gates: Gate[] = []
  if (scope === 'complete' || scope === 'artifacts') {
    gates.push(pnpmGate('native', 'native addon', ['run', 'build:native-system'], [], env))
    if (platform === 'darwin' || platform === 'win32') {
      // An explicit skip still publishes a selection so a previous build cannot supply a stale helper.
      gates.push(pnpmGate('cua-helper', 'Computer Use helper', ['run', 'build:native-cua'], [], env))
    }
    if (animator) gates.push(pnpmGate('animator', 'Computer Use animator', ['--dir', ANIMATOR_PACKAGE, 'run', 'build:native'], [], env))
    for (const step of libraryBuildSteps(root, compiler, 'all')) {
      gates.push(libraryGate(step, step.id === 'host-src' ? ['native', ...step.needs] : step.needs, env))
    }
    gates.push(pnpmGate('web', 'Web build', ['run', 'build:web'], ['client-bundle'], env))
  }
  if (scope === 'typecheck') {
    for (const step of contractSteps(root, compiler, 'all')) gates.push(libraryGate(step, step.needs, env))
  }
  if (scope !== 'artifacts') {
    for (const face of ['host', 'client'] as const) {
      gates.push({
        id: `${face}-check`,
        label: `${face} aggregate check`,
        displayCommand: compilerDisplayCommand(compiler, `${scope === 'typecheck' ? '-b' : '-p'} tsconfig.${face}.json`),
        command: process.execPath,
        args: implementationArgs(compiler, scope === 'typecheck' ? aggregateBuildArgs(face) : aggregateCheckArgs(face)),
        needs: scope === 'check' ? [] : [`${face}-src`],
        env,
      })
    }
  }
  if (serial) {
    return gates.map((gate, index) => {
      const previous = gates[index - 1]
      return previous === undefined ? gate : { ...gate, needs: [...new Set([...(gate.needs ?? []), previous.id])] }
    })
  }
  return gates
}

function libraryGate(step: LibraryStep, needs: readonly string[], env: Record<string, string | undefined>): Gate {
  return {
    id: step.id,
    label: step.label,
    displayCommand: step.displayCommand,
    command: step.command,
    args: [...step.args],
    needs: [...needs],
    env,
  }
}

function pnpmGate(
  id: string,
  label: string,
  args: readonly string[],
  needs: readonly string[],
  env: Record<string, string | undefined>,
): Gate {
  const [command, ...prefix] = pnpmCommand()
  return { id, label, displayCommand: `pnpm ${args.join(' ')}`, command, args: [...prefix, ...args], needs: [...needs], env }
}

/**
 * Resolve the compiler that every step of one build invocation starts, and name it in the environment.
 * @param crossCheck - Use the official compiler of the other TypeScript major than the one that builds in
 *   this environment, as the `crossCheck` column of the [implementation table](./typescript-compiler.ts) names it.
 * @param env - Environment of this process; receives the name of the returned compiler.
 * @returns The compiler, and its description for the start line: with the legacy switch when the switch
 *   selected it, or with the compiler that builds when this is a cross-check.
 * @throws If the environment names no known compiler or sets the legacy switch to a value other than `1`.
 */
export function buildCompiler(
  crossCheck: boolean,
  env: NodeJS.ProcessEnv = process.env,
): { readonly compiler: TypeScriptCompiler; readonly description: string } {
  const builds = resolveCompilerSelection(env)
  // A cross-check selects its compiler as a caller would, so every process it starts resolves the same one.
  if (crossCheck) env[COMPILER_SELECTOR] = IMPLEMENTATIONS[builds.compiler].crossCheck
  const compiler = resolveCommandCompiler(env)
  return {
    compiler,
    description: crossCheck ? `${describeCompiler(compiler)} (cross-check of ${builds.compiler})` : describeCompilerSelection(builds),
  }
}

/**
 * Express a complete child environment as an overlay on the parent environment.
 * @param parent - Environment the gate executor merges the overlay into.
 * @param child - Complete environment every step must observe.
 * @returns `child` plus an `undefined` entry for each parent key it omits.
 */
function environmentOverlay(parent: NodeJS.ProcessEnv, child: NodeJS.ProcessEnv): Record<string, string | undefined> {
  return { ...Object.fromEntries(Object.keys(parent).map(name => [name, undefined])), ...child }
}

async function main(): Promise<number> {
  // tsdown.config.ts loads only through Node type stripping (`--config-loader native`); this names the cause before tsdown fails.
  if (!process.features.typescript) {
    throw new Error('build: Node.js TypeScript type stripping is unavailable in this Node.js process; remove --no-experimental-strip-types from NODE_OPTIONS or use a Node.js build with TypeScript support')
  }
  const { scope, profile, serial, stageDshDocs, crossCheck } = parseBuildArguments(process.argv.slice(2))
  const root = resolve(import.meta.dirname, '..')
  const name = scope === 'complete' ? 'build' : scope === 'typecheck' ? 'typecheck' : `build:${scope}`
  // Resolved once, before any step starts; each compiler step starts the result.
  const { compiler, description } = buildCompiler(crossCheck)
  console.log(`${name}: TypeScript compiler ${description}`)
  const budget = defaultParallelism()
  const workers = (gates: readonly Gate[]) => ({
    workers: serial ? 1 : Math.min(gates.length, budget),
    source: serial ? '--serial' : describeDefaultParallelism(),
  })
  if (scope === 'check' || scope === 'typecheck') {
    const gates = buildGates(root, scope, compiler, {}, serial)
    return runAggregate(name, gates, workers(gates))
  }

  const repositoryEnvironment = repositoryClientBuildEnvironment(root, process.env)
  const clientEnvironment = resolveClientBuildEnvironment(repositoryEnvironment, profile ?? process.env[CLIENT_BUILD_PROFILE_SELECTOR])
  const environment = environmentOverlay(process.env, clientBuildProcessEnvironment(process.env, clientEnvironment))
  rmSync(resolve(root, CLIENT_BUILD_RECORD_PATH), { force: true })
  const animator = animatorBuild(root, process.platform)
  if (animator.warning !== undefined) console.warn(animator.warning)
  const gates = buildGates(root, scope, compiler, environment, serial, animator.build)
  const exitCode = await runAggregate(name, gates, workers(gates))
  if (exitCode !== 0) return exitCode
  if (stageDshDocs) {
    const started = performance.now()
    await stagePublishedDshDocs()
    console.log(`build: staged published docs into apps/cli/docs in ${((performance.now() - started) / 1000).toFixed(1)}s`)
  }
  const record = writeClientBuildRecord(root, clientEnvironment)
  console.log(
    `build: recorded ${String(record.artifacts.fileCount)} client artifact(s) with ${String(Object.keys(record.environment).length)} public value(s)`,
  )
  return 0
}

if (import.meta.main) process.exitCode = await main()
