/**
 * Compare two compiler implementations on this repository.
 *
 * `pnpm run verify-compiler-parity <implementation> <implementation> [--outputs bytes|names]` takes any two
 * names of the [implementation table](./typescript-compiler.ts). From clean build output, each implementation
 * runs the compiler steps that every build runs: Host package projects, Client package projects, and the Host
 * and Client aggregate programs. The check then counts where the two agree and where
 * they differ: in each step's result and diagnostics, in the set of output files, and in the bytes of every
 * file that both wrote. tsbuildinfo files are not compared; implementations need not share incremental state.
 *
 * `--outputs` states what the output files must agree in. `bytes`, the default, requires identical files.
 * `names` requires the same set of files and only reports how many differ in content, for two implementations
 * whose emitted text differs by design, as that of TypeScript 6 and TypeScript 7 does.
 *
 * The run removes the repository's build output (`pnpm run clean`) and leaves the tree that the second
 * implementation built, so it must not run beside a build, a `dev:web` loop, or any gate that reads `lib/`.
 * It starts both implementations by name, whatever the environment selects.
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { globSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { load as loadYaml } from 'js-yaml'
import { referencedProjectsArgs, runPnpmCommand } from './compile-referenced-projects.ts'
import { IMPLEMENTATIONS, compilerManifest, implementationArgs, isCompiler } from './typescript-compiler.ts'
import type { TypeScriptCompiler } from './typescript-compiler.ts'

/** Compiler steps compared, in the order `pnpm run typecheck` runs them for one face after the other. */
export const PARITY_STEPS = ['host packages', 'client packages', 'host aggregate', 'client aggregate'] as const

/** Name of one compared compiler step. */
export type ParityStep = (typeof PARITY_STEPS)[number]

/** What the output files of the two implementations must agree in. */
export type OutputScope = 'bytes' | 'names'

/** What one compiler step printed and how it ended. */
export interface StepOutcome {
  /** Exit code, or null when a signal ended the compiler. */
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

/** One side of the comparison: step outcomes, and output file digests by repository-relative path. */
export interface CompilerResult {
  readonly steps: Readonly<Record<ParityStep, StepOutcome>>
  readonly files: ReadonlyMap<string, string>
}

/** One compared property of two results. */
export interface ParityItem {
  /** The property, as the report names it. */
  readonly item: string
  /** Number of steps or files that agree. */
  readonly same: number
  /** One line per step or file that differs. */
  readonly different: readonly string[]
  /** Whether a difference fails the comparison. */
  readonly required: boolean
}

/** A selected pair of implementations and the required output agreement. */
export interface ParityArguments {
  readonly compilers: readonly [TypeScriptCompiler, TypeScriptCompiler]
  readonly outputs: OutputScope
}

/**
 * Parse the comparison command line.
 * @param args - Arguments after the script path.
 * @returns The two implementations in the order given, and the output scope.
 * @throws If the arguments do not name two different implementations, or `--outputs` is neither `bytes` nor `names`.
 */
export function parseParityArguments(args: readonly string[]): ParityArguments {
  const { positionals: [left, right, ...rest], values: { outputs } } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: { outputs: { type: 'string', default: 'bytes' } },
  })
  if (left === undefined || right === undefined || !isCompiler(left) || !isCompiler(right) || left === right || rest.length > 0) {
    throw new Error(`verify-compiler-parity: expected two different implementations of ${Object.keys(IMPLEMENTATIONS).join(', ')}`)
  }
  if (outputs !== 'bytes' && outputs !== 'names') {
    throw new Error(`verify-compiler-parity: --outputs must be bytes or names, got ${JSON.stringify(outputs)}`)
  }
  return { compilers: [left, right], outputs }
}

function firstDifference(names: readonly [string, string], left: string, right: string): string {
  const leftLines = left.split('\n')
  const rightLines = right.split('\n')
  const index = leftLines.findIndex((line, position) => line !== rightLines[position])
  const line = index === -1 ? leftLines.length : index
  return `line ${String(line + 1)}: ${names[0]} ${JSON.stringify(leftLines[line] ?? '')}, ${names[1]} ${JSON.stringify(rightLines[line] ?? '')}`
}

/**
 * Compare the results of two implementations.
 * @param names - Names of the two implementations, as the difference lines cite them.
 * @param left - Result of the first implementation.
 * @param right - Result of the second implementation.
 * @param outputs - Whether differing file content fails the comparison or is only counted.
 * @returns Step results, step diagnostics, output file names, and output file bytes, in that order.
 */
export function compareResults(
  names: readonly [string, string],
  left: CompilerResult,
  right: CompilerResult,
  outputs: OutputScope,
): ParityItem[] {
  const results: string[] = []
  const diagnostics: string[] = []
  for (const step of PARITY_STEPS) {
    const [first, second] = [left.steps[step], right.steps[step]]
    // Any non-zero code means diagnostics or a crash; the implementations number them differently.
    if ((first.status === 0) !== (second.status === 0)) {
      results.push(`${step}: ${names[0]} exited with ${String(first.status)}, ${names[1]} with ${String(second.status)}`)
    }
    const stream = (['stdout', 'stderr'] as const).find(name => first[name] !== second[name])
    if (stream !== undefined) diagnostics.push(`${step}: ${stream} ${firstDifference(names, first[stream], second[stream])}`)
  }
  const unpaired: string[] = []
  const changed: string[] = []
  let paired = 0
  for (const file of [...new Set([...left.files.keys(), ...right.files.keys()])].sort()) {
    const [first, second] = [left.files.get(file), right.files.get(file)]
    if (first === undefined || second === undefined) unpaired.push(`${file}: written by ${names[first === undefined ? 1 : 0]} only`)
    else if (first === second) paired++
    else changed.push(file)
  }
  return [
    { item: 'step results', same: PARITY_STEPS.length - results.length, different: results, required: true },
    { item: 'step diagnostics', same: PARITY_STEPS.length - diagnostics.length, different: diagnostics, required: true },
    { item: 'output file names', same: paired + changed.length, different: unpaired, required: true },
    { item: 'output file bytes', same: paired, different: changed, required: outputs === 'bytes' },
  ]
}

function stepArguments(root: string): Record<ParityStep, string[]> {
  return {
    'host packages': referencedProjectsArgs(root, 'host'),
    'client packages': referencedProjectsArgs(root, 'client'),
    'host aggregate': ['-b', 'tsconfig.host.json'],
    'client aggregate': ['-b', 'tsconfig.client.json'],
  }
}

/**
 * Digest every file under the `lib` build output directory of each workspace package.
 * @param root - Repository root containing `pnpm-workspace.yaml`.
 * @returns SHA-256 by repository-relative path, in POSIX separators, for every file except tsbuildinfo files.
 * @throws If the workspace lists no packages, or no output file exists, which would make the comparison pass
 *   by comparing nothing.
 */
export function outputDigests(root: string): Map<string, string> {
  const workspace = loadYaml(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')) as { packages?: unknown }
  if (!Array.isArray(workspace.packages)) throw new Error('verify-compiler-parity: pnpm-workspace.yaml lists no packages')
  const files = globSync(workspace.packages.map(pattern => `${String(pattern)}/lib/**`), { cwd: root })
    .map(file => file.replaceAll('\\', '/'))
    .filter(file => !file.endsWith('.tsbuildinfo') && statSync(join(root, file)).isFile())
    .sort()
  if (files.length === 0) throw new Error('verify-compiler-parity: the build left no output file to compare')
  return new Map(files.map(file => [file, createHash('sha256').update(readFileSync(join(root, file))).digest('hex')]))
}

function build(root: string, compiler: TypeScriptCompiler, prepare: () => void): CompilerResult {
  prepare()
  const outcome = (step: ParityStep, args: readonly string[]): StepOutcome => {
    const started = performance.now()
    const { error, status, stdout, stderr } = spawnSync(process.execPath, implementationArgs(compiler, [...args, '--pretty', 'false']), {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 1 << 30,
    })
    if (error !== undefined) throw error
    console.log(`verify-compiler-parity: ${compiler} ${step}: exit ${String(status)} in ${((performance.now() - started) / 1000).toFixed(1)}s`)
    return { status, stdout, stderr }
  }
  const args = stepArguments(root)
  const steps = {
    'host packages': outcome('host packages', args['host packages']),
    'client packages': outcome('client packages', args['client packages']),
    'host aggregate': outcome('host aggregate', args['host aggregate']),
    'client aggregate': outcome('client aggregate', args['client aggregate']),
  }
  return { steps, files: outputDigests(root) }
}

/**
 * Build one repository with each of two implementations from the state `prepare` leaves, and compare the results.
 * @param root - Repository root holding `tsconfig.host.json` and `tsconfig.client.json`.
 * @param selection - The two implementations and the required output agreement.
 * @param prepare - Removes build output and regenerates what package compilation reads; called before each build.
 * @returns The compared properties, as {@link compareResults} orders them.
 * @throws If a compiler cannot start or a build leaves no output file.
 */
export function compareCompilers(root: string, { compilers, outputs }: ParityArguments, prepare: () => void): ParityItem[] {
  const [left, right] = compilers
  return compareResults(compilers, build(root, left, prepare), build(root, right, prepare), outputs)
}

function main(): void {
  const selection = parseParityArguments(process.argv.slice(2))
  const root = resolve(import.meta.dirname, '..')
  const [left, right] = selection.compilers.map(compiler => `${compiler} ${compilerManifest(compiler).version}`)
  console.log(`verify-compiler-parity: comparing ${String(left)} with ${String(right)}; this removes build output.`)
  const items = compareCompilers(root, selection, () => {
    runPnpmCommand(root, ['run', 'clean'])
    // Package compilation reads the Typert declarations generated from source.
    runPnpmCommand(root, ['exec', 'tsx', 'scripts/generate-typert.ts'])
  })
  for (const { item, same, different, required } of items) {
    console.log(`verify-compiler-parity: ${item}: ${String(same)} same, ${String(different.length)} different${required ? '' : ' (counted, not required)'}`)
  }
  const failed = items.filter(({ different, required }) => required && different.length > 0)
  for (const { item, different } of failed) {
    console.error(`verify-compiler-parity: ${item} differ between ${selection.compilers.join(' and ')}:`)
    for (const line of different.slice(0, 10)) console.error(`  ${line}`)
    if (different.length > 10) console.error(`  ... and ${String(different.length - 10)} more`)
  }
  if (failed.length > 0) process.exit(1)
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) main()
