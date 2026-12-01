/**
 * Verify that the repository starts TypeScript compilers only through the compiler entry, and that the
 * installed compilers are the pair the entry promises.
 *
 * Call sites. `typescript` (TypeScript 6, kept for its in-process API) and the `typescript7` alias both
 * declare a `tsc` command. pnpm links the alias's 7.x launcher into the root `node_modules/.bin`, while the
 * workspace packages that declare `typescript` themselves keep the 6.x launcher in theirs. A bare `tsc`
 * therefore compiles with a different TypeScript major depending on which package's script runs it, without
 * any error. Command text, that is workspace package scripts, CI and hook command blocks, and shell scripts,
 * must start a compiler with the `tsc-compat` command, and JavaScript or TypeScript sources by importing
 * [typescript-compiler.ts](./typescript-compiler.ts), which is also the only file that locates a compiler
 * launcher. {@link ADMITTED_LAUNCHERS} lists the exceptions.
 *
 * Installed pair. tsrs reproduces one TypeScript release, recorded as `tsrs.typescriptVersion` in its
 * manifest; it must equal the installed official compiler, and both must be the exact versions the root
 * manifest pins, so upgrading one without the other fails here. From 1.92.0, Oxlint uses the `tsrs-lint`
 * command of an installed tsrs as its type-aware backend in place of oxlint-tsgolint; reaching that version
 * while tsrs is installed fails here, because it would move CI lint onto tsrs without a decision.
 *
 * Discovery is syntax-aware, as `scripts/AGENTS.md` requires: command text is split into shell words. A path
 * that ends in a compiler command name locates a launcher wherever it appears. A bare command name is an
 * invocation when it ends its command or precedes an option; in a package script, CI command block, or shell
 * line it is also one when it starts its command or follows a runner such as `exec`. In that command text a
 * path that names the entry module is an invocation too, wherever it appears: the module is not a command,
 * and `tsc-compat` replaces a path that differs in every package. Prose in a source literal that mentions
 * `tsc`, such as `'tsc exited with 2'`, is not an invocation, and neither is a source literal that names the
 * entry module, which sources import.
 *
 * `tsrs` is both a command name and an implementation name. In command text an assignment contributes its
 * value as a word, so `tsc_js=node_modules/typescript/bin/tsc` locates a launcher. The value of
 * `DSH_TYPESCRIPT_COMPILER` is the exception when it names an implementation, as in
 * `DSH_TYPESCRIPT_COMPILER=tsrs tsc-compat -b`, also after `export`: it selects a compiler and starts none,
 * and the words after it are checked as any other command. A source literal that is exactly an implementation
 * name starts a compiler where it is an argument of a {@link PROCESS_STARTERS} call, directly or as an element
 * of an array literal argument, and selects one anywhere else, as in `implementationArgs('tsrs', …)` or
 * `DSH_TYPESCRIPT_COMPILER: 'tsrs'`. The scan recognizes those calls by name and does not follow a value into
 * another function: an implementation name passed to one of the repository's own wrappers, or to a process
 * function under another name, reads as a selection.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { load as loadYaml } from 'js-yaml'
import semver from 'semver'
import ts from 'typescript'
import { COMPILER_SELECTOR, IMPLEMENTATIONS, compilerManifest, isCompiler } from './typescript-compiler.ts'
import type { CompilerManifest, TypeScriptCompiler } from './typescript-compiler.ts'

const root = resolve(import.meta.dirname, '..')

/** The module that selects and locates compilers; the commands it names are the implementation. */
export const COMPILER_ENTRY = 'scripts/typescript-compiler.ts'

/** The command that starts the selected compiler from command text, provided by `scripts/tsc-compat`. */
const COMPILER_COMMAND_NAME = 'tsc-compat'

/** The entry and the specs that assert on compiler command lines. */
const ENTRY_OWNED: ReadonlySet<string> = new Set([
  COMPILER_ENTRY,
  'scripts/typescript-compiler.spec.ts',
  'scripts/verify-typescript-compiler.spec.ts',
])

/**
 * Shell files that locate the launcher of one implementation themselves, each with the reason it is admitted.
 * Any other compiler invocation in such a file still fails.
 */
export const ADMITTED_LAUNCHERS: ReadonlyMap<string, { readonly compiler: TypeScriptCompiler; readonly reason: string }> = new Map([
  ['scripts/wine-windows-gates.sh', {
    compiler: 'typescript6',
    reason: 'The Wine gate always compiles with TypeScript 6, whatever compiler the environment selects, and starts its launcher by path.',
  }],
])

/** Path of an implementation's launcher in a hoisted `node_modules`, as a script at the repository root names it. */
function hoistedLauncher(compiler: TypeScriptCompiler): string {
  const implementation = IMPLEMENTATIONS[compiler]
  return posix.join('node_modules', implementation.package, compilerManifest(compiler).bin?.[implementation.bin] ?? '')
}

/** First Oxlint release that replaces oxlint-tsgolint with the `tsrs-lint` command of an installed tsrs. */
export const OXLINT_TSRS_LINT_VERSION = '1.92.0'

/** A path or bare word naming the command of TypeScript 6, the official native compiler, or tsrs. */
const COMPILER_COMMAND = /(?:^|[\\/])(?:tsc|tsrs|tsgo)(?:\.(?:cmd|exe|ps1|js|mjs|cjs))?$/

/** A path whose last segment is the file name of {@link COMPILER_ENTRY}. */
const ENTRY_MODULE_PATH = /(?:^|[\\/])typescript-compiler\.ts$/

/**
 * Names of the functions that start a process: those of `node:child_process`, and `execa`, the one execa call
 * form this repository uses. A call is one of them when the name it calls, as an identifier or as the property
 * of a member access such as `childProcess.spawnSync`, is in this set. The name alone decides, so a method of
 * the same name on another object, such as `RegExp.prototype.exec`, counts as one.
 */
export const PROCESS_STARTERS: ReadonlySet<string> = new Set([
  'spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork', 'execa',
])

/** Words after which the next word names the program to run. */
const RUNNERS: ReadonlySet<string> = new Set(['exec', 'npx', 'pnpx', 'bunx', 'dlx', 'node', 'tsx'])

/** YAML keys whose values are shell command text in GitHub workflows, Lefthook, and GitLab CI. */
const COMMAND_KEYS: ReadonlySet<string> = new Set(['run', 'script', 'before_script', 'after_script'])

const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/
const SHELL_FILE = /(?:\.(?:sh|ps1|cmd|bat)|(?:^|\/)Makefile)$/
const YAML_COMMAND_FILE = /^(?:\.github\/.+\.ya?ml|lefthook\.yml|\.gitlab-ci\.yml)$/

/** One compiler invocation that bypasses the compiler entry. */
export interface CompilerCallViolation {
  /** Repository-relative path, in POSIX separators. */
  readonly file: string
  /** Where in the file: a one-based line, a script name, or a YAML key path. */
  readonly where: string
  /** The command text or literal that starts or locates a compiler. */
  readonly text: string
}

interface ShellWord {
  readonly text: string
  /** Whether a quoted section contributed whitespace, so the word may itself be a command line. */
  readonly nested: boolean
  /** Whether the word is the last of its simple command. */
  ends: boolean
}

function shellWords(text: string): ShellWord[] {
  const words: ShellWord[] = []
  let current = ''
  let nested = false
  let quote: string | undefined
  let started = false
  const close = (ends: boolean): void => {
    const last = words.at(-1)
    if (started) words.push({ text: current, nested, ends })
    else if (ends && last !== undefined) last.ends = true
    current = ''
    nested = false
    started = false
  }
  for (let index = 0; index < text.length; index++) {
    const char = text.charAt(index)
    if (quote !== undefined) {
      if (char === quote) quote = undefined
      else {
        if (/\s/.test(char)) nested = true
        current += char
      }
    } else if (char === '"' || char === '\'') {
      quote = char
      started = true
    } else if (char === '#' && !started) {
      // A shell comment runs to the end of its line.
      const end = text.indexOf('\n', index)
      index = end === -1 ? text.length : end - 1
    } else if (char === '\n' || ';&|()`<>'.includes(char)) close(true)
    else if (/\s/.test(char)) close(false)
    else {
      current += char
      started = true
    }
  }
  close(true)
  return words
}

/**
 * Find the compiler invocations in command text.
 * @param text - Shell command text, or a string literal that may hold a command, a command word, or a launcher path.
 * @param commandText - Whether `text` is known to be shell command text and not a source literal that may be prose.
 * @returns Each launcher path, and each bare compiler command name that ends its command or precedes an option
 *   or, in command text, starts its command or follows a runner. In command text, also each path that names the
 *   entry module. An assignment contributes its value, except that a value of `DSH_TYPESCRIPT_COMPILER` that
 *   names an implementation selects one and starts nothing; a quoted multi-word section is searched as a
 *   command line of its own.
 */
export function compilerInvocations(text: string, commandText = false): string[] {
  const found: string[] = []
  const words = shellWords(text)
  let startsCommand = true
  for (const [index, word] of words.entries()) {
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/.exec(word.text)
    const assigned = assignment?.[2]
    const runs = startsCommand || RUNNERS.has(words[index - 1]?.text ?? '')
    // An assignment prefix leaves the following word at the start of its command.
    startsCommand = word.ends || (startsCommand && assigned !== undefined)
    if (word.nested) {
      found.push(...compilerInvocations(word.text, commandText))
      continue
    }
    // A selection names an implementation and starts none. `export` and `env` are words of their own, so the
    // assignment after them is this same word.
    if (assignment?.[1] === COMPILER_SELECTOR && assigned !== undefined && isCompiler(assigned)) continue
    const value = assigned ?? word.text
    if (commandText && ENTRY_MODULE_PATH.test(value)) {
      found.push(value)
      continue
    }
    if (!COMPILER_COMMAND.test(value)) continue
    const next = word.ends ? undefined : words[index + 1]
    if (/[\\/]/.test(value) || next === undefined || next.text.startsWith('-') || (commandText && runs)) found.push(value)
  }
  return found
}

/**
 * Check the scripts of one workspace manifest.
 * @param file - Repository-relative manifest path.
 * @param scripts - The manifest's `scripts` map.
 * @returns One violation per invocation in a script that starts a compiler directly or runs the entry module as
 *   a command.
 */
export function scriptViolations(file: string, scripts: Readonly<Record<string, string>>): CompilerCallViolation[] {
  return Object.entries(scripts).flatMap(([name, command]) =>
    compilerInvocations(command, true).map(() => ({ file, where: `scripts.${name}`, text: command })))
}

/**
 * Check a shell script, command file, or Makefile.
 * @param file - Repository-relative path.
 * @param text - File content.
 * @returns One violation per invocation in a line that starts or locates a compiler directly or runs the entry
 *   module as a command, except the launcher that {@link ADMITTED_LAUNCHERS} admits for the file.
 */
export function shellViolations(file: string, text: string): CompilerCallViolation[] {
  const admitted = ADMITTED_LAUNCHERS.get(file)
  const launcher = admitted === undefined ? undefined : hoistedLauncher(admitted.compiler)
  return text.split('\n').flatMap((line, index) =>
    compilerInvocations(line, true)
      .filter(invocation => invocation !== launcher)
      .map(() => ({ file, where: String(index + 1), text: line.trim() })))
}

/**
 * Check the command blocks of a GitHub workflow or action, Lefthook configuration, or GitLab CI file.
 * @param file - Repository-relative path.
 * @param text - YAML document.
 * @returns One violation per invocation in a command block that starts a compiler directly or runs the entry
 *   module as a command.
 * @throws If the document is not valid YAML.
 */
export function yamlCommandViolations(file: string, text: string): CompilerCallViolation[] {
  const violations: CompilerCallViolation[] = []
  const visit = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      for (const [index, child] of node.entries()) visit(child, `${path}[${String(index)}]`)
    } else if (typeof node === 'object' && node !== null) {
      for (const [key, child] of Object.entries(node)) {
        const childPath = path === '' ? key : `${path}.${key}`
        const commands = COMMAND_KEYS.has(key) ? [child].flat().filter(command => typeof command === 'string') : []
        for (const command of commands) {
          for (const invocation of compilerInvocations(command, true)) violations.push({ file, where: childPath, text: invocation })
        }
        if (commands.length === 0) visit(child, childPath)
      }
    }
  }
  visit(loadYaml(text), '')
  return violations
}

/** Whether a literal is an argument of a process-starting call, directly or as an element of an array literal argument. */
function startsProcess(literal: ts.Node): boolean {
  const argument = ts.isArrayLiteralExpression(literal.parent) ? literal.parent : literal
  const call = argument.parent
  if (!ts.isCallExpression(call) || !call.arguments.some(candidate => candidate === argument)) return false
  const callee = call.expression
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined
  return name !== undefined && PROCESS_STARTERS.has(name)
}

/**
 * Check the string literals of one JavaScript or TypeScript source.
 * @param file - Repository-relative path; its extension selects JSX parsing.
 * @param text - Source text.
 * @returns One violation per string or template literal that holds a compiler invocation. A literal that is
 *   exactly an implementation name, such as `'tsrs'`, is a violation only as an argument of a
 *   {@link PROCESS_STARTERS} call, directly or as an element of an array literal argument; anywhere else it
 *   selects a compiler and does not start one.
 */
export function codeViolations(file: string, text: string): CompilerCallViolation[] {
  const kind = /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const violations: CompilerCallViolation[] = []
  const visit = (node: ts.Node): void => {
    const literal = ts.isStringLiteralLike(node) ? node.text : ts.isTemplateExpression(node) ? node.head.text : undefined
    if (literal !== undefined && (!isCompiler(literal) || startsProcess(node)) && compilerInvocations(literal).length > 0) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
      violations.push({ file, where: String(line + 1), text: (node.getText(source).split('\n')[0] ?? '').trim() })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return violations
}

function workspaceManifests(repositoryRoot: string): string[] {
  const workspace = loadYaml(readFileSync(resolve(repositoryRoot, 'pnpm-workspace.yaml'), 'utf8')) as { packages?: unknown }
  if (!Array.isArray(workspace.packages)) throw new Error('verify-typescript-compiler: pnpm-workspace.yaml lists no packages')
  const patterns = workspace.packages.map(pattern => `${String(pattern)}/package.json`)
  return ['package.json', ...globSync(patterns, { cwd: repositoryRoot }).map(path => path.replaceAll('\\', '/')).sort()]
}

/**
 * Scan one repository for compiler invocations outside the compiler entry.
 * @param repositoryRoot - Root containing `pnpm-workspace.yaml`.
 * @param files - Repository-relative paths of the files under version control or awaiting it, in POSIX separators.
 * @returns Every violation, in scan order.
 * @throws If the scan would cover no workspace manifest, no CI command file, or no source naming a compiler,
 *   or if it does not recognize the compiler commands that the entry names.
 */
export function scanRepository(repositoryRoot: string, files: readonly string[]): CompilerCallViolation[] {
  const read = (file: string): string => readFileSync(resolve(repositoryRoot, file), 'utf8')
  const manifests = workspaceManifests(repositoryRoot)
  const commandFiles = files.filter(file => YAML_COMMAND_FILE.test(file))
  // Parsing every source would dominate the gate; only a file that names a compiler command can invoke one.
  const sources = files.filter(file => CODE_FILE.test(file)).filter(file => /tsc|tsrs|tsgo/.test(read(file)))
  if (manifests.length < 2 || commandFiles.length === 0 || !sources.includes(COMPILER_ENTRY)) {
    throw new Error(
      `verify-typescript-compiler: narrowed corpus (${String(manifests.length)} workspace manifest(s), `
      + `${String(commandFiles.length)} CI command file(s), entry ${sources.includes(COMPILER_ENTRY) ? 'found' : 'missing'})`,
    )
  }
  if (codeViolations(COMPILER_ENTRY, read(COMPILER_ENTRY)).length === 0) {
    throw new Error(`verify-typescript-compiler: the scan does not recognize the compiler commands that ${COMPILER_ENTRY} names`)
  }
  return [
    ...manifests.flatMap((file) => {
      const manifest = JSON.parse(read(file)) as { scripts?: Record<string, string> }
      return scriptViolations(file, manifest.scripts ?? {})
    }),
    ...commandFiles.flatMap(file => yamlCommandViolations(file, read(file))),
    ...files.filter(file => SHELL_FILE.test(file)).flatMap(file => shellViolations(file, read(file))),
    ...sources.filter(file => !ENTRY_OWNED.has(file)).flatMap(file => codeViolations(file, read(file))),
  ]
}

/** The installed compilers and the versions the root manifest pins. */
export interface InstalledToolchain {
  /** `devDependencies` of the root manifest. */
  readonly pinned: Readonly<Record<string, string | undefined>>
  /** Manifest installed under the `typescript7` alias. */
  readonly official: CompilerManifest
  /** Manifest of the installed tsrs. */
  readonly tsrs: CompilerManifest
  /** Version installed as `typescript`. */
  readonly typescript6Version: string
  /** Version of the installed Oxlint. */
  readonly oxlintVersion: string
}

/**
 * Check that the installed compilers are the pinned, mutually aligned pair.
 * @param installed - Installed manifests and root pins.
 * @returns One actionable message per broken rule; empty when the pair is consistent.
 */
export function toolchainProblems(installed: InstalledToolchain): string[] {
  const { pinned, official, tsrs } = installed
  const problems: string[] = []
  const officialPin = `npm:typescript@${official.version}`
  if (official.name !== 'typescript' || pinned.typescript7 !== officialPin) {
    problems.push(
      `typescript7 is pinned as ${JSON.stringify(pinned.typescript7)} but ${official.name}@${official.version} is installed;`
      + ` the root manifest must pin the exact alias ${JSON.stringify(officialPin)}. Run pnpm install after changing the pin.`,
    )
  }
  if (pinned.tsrs !== tsrs.version) {
    problems.push(`tsrs is pinned as ${JSON.stringify(pinned.tsrs)} but ${tsrs.version} is installed; pin the exact version and run pnpm install.`)
  }
  const reproduced = tsrs.tsrs?.typescriptVersion
  if (reproduced !== official.version) {
    problems.push(
      `tsrs@${tsrs.version} reproduces TypeScript ${String(reproduced)}, but the official compiler is ${official.version};`
      + ' upgrade typescript7 and tsrs together so that both implement the same release.',
    )
  }
  if (semver.major(installed.typescript6Version) !== 6) {
    problems.push(
      `typescript@${installed.typescript6Version} is installed, but gates, Typert, and tests import the TypeScript 6 compiler API`
      + ' from that name; migrate those importers before moving it to another major.',
    )
  }
  if (semver.gte(installed.oxlintVersion, OXLINT_TSRS_LINT_VERSION)) {
    problems.push(
      `oxlint@${installed.oxlintVersion} uses the tsrs-lint command of the installed tsrs as its type-aware backend in place of`
      + ` oxlint-tsgolint (from ${OXLINT_TSRS_LINT_VERSION}). That would run CI lint on tsrs. Decide the lint backend explicitly in`
      + ' the same change that upgrades Oxlint, then update this check to state the decision.',
    )
  }
  return problems
}

function installedVersion(repositoryRoot: string, name: string): string {
  return (JSON.parse(readFileSync(resolve(repositoryRoot, 'node_modules', name, 'package.json'), 'utf8')) as { version: string }).version
}

function main(): void {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    // The index still lists a file that was deleted without staging the deletion.
  }).split('\0').filter(file => file !== '' && existsSync(resolve(root, file)))
  const violations = scanRepository(root, files)
  const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> }
  const problems = toolchainProblems({
    pinned: manifest.devDependencies,
    official: compilerManifest('typescript7'),
    tsrs: compilerManifest('tsrs'),
    typescript6Version: compilerManifest('typescript6').version,
    oxlintVersion: installedVersion(root, 'oxlint'),
  })
  if (violations.length === 0 && problems.length === 0) {
    console.log(`verify-typescript-compiler: every compiler starts through ${COMPILER_ENTRY}; installed compilers match their pins.`)
    return
  }
  if (violations.length > 0) {
    console.error(`verify-typescript-compiler: start compilers with ${COMPILER_COMMAND_NAME}, or by importing ${COMPILER_ENTRY}. A bare tsc is`)
    console.error('TypeScript 7 in the root package and TypeScript 6 in workspace packages that declare typescript.\n')
    for (const violation of violations) console.error(`  ${violation.file} (${violation.where}): ${violation.text}`)
    console.error(`\nIn a package script use \`${COMPILER_COMMAND_NAME} <arguments>\`; in a workflow, hook, or shell script,`)
    console.error(`\`pnpm exec ${COMPILER_COMMAND_NAME} <arguments>\`. A repository script imports ${COMPILER_ENTRY}: it resolves the`)
    console.error('command\'s compiler once with resolveCommandCompiler and starts it with implementationArgs.')
  }
  for (const problem of problems) console.error(`verify-typescript-compiler: ${problem}`)
  process.exit(1)
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) main()
