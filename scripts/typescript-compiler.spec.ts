import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { describe, expect, it, onTestFinished } from 'vitest'
import { pnpmInvocation } from './pnpm-invocation.ts'
import { removeFixtureSafely } from './test-fixture-cleanup.ts'
import {
  COMPILER_SELECTOR,
  DEFAULT_COMPILERS,
  IMPLEMENTATIONS,
  LEGACY_COMPILER,
  LEGACY_COMPILER_SWITCH,
  compilerDisplayCommand,
  compilerManifest,
  describeCompiler,
  describeCompilerSelection,
  implementationArgs,
  isCompiler,
  resolveCommandCompiler,
  resolveCompiler,
  resolveCompilerSelection,
} from './typescript-compiler.ts'
import type { TypeScriptCompiler } from './typescript-compiler.ts'

const root = resolve(import.meta.dirname, '..')
const entry = resolve(root, 'scripts/typescript-compiler.ts')
const compilers: readonly TypeScriptCompiler[] = ['typescript6', 'typescript7', 'tsrs']

/** Directory and manifest of the package that provides the `tsc-compat` command. */
const commandPackage = resolve(root, 'scripts/tsc-compat')
const commandManifest = JSON.parse(readFileSync(join(commandPackage, 'package.json'), 'utf8')) as { name: string; bin: Record<string, string> }
/** The file that the shim of the command runs with Node. */
const launcher = resolve(commandPackage, commandManifest.bin['tsc-compat'] ?? '')

/** Everything an official compiler prints for `--version`. */
const versionLine = (compiler: 'typescript6' | 'typescript7'): string => `Version ${compilerManifest(compiler).version}`
/** Start of what tsrs prints for `--version`: the TypeScript release it reproduces, then its own version. */
const tsrsVersion = `${versionLine('typescript7')} (tsrs ${compilerManifest('tsrs').version}`

/** A one-file project whose source carries `source`. */
function project(source = 'export const value: number = 42\n'): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-typescript-compiler-'))
  onTestFinished(() => { removeFixtureSafely(directory) })
  mkdirSync(join(directory, 'src'))
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ type: 'module' }))
  writeFileSync(join(directory, 'src/index.ts'), source)
  writeFileSync(join(directory, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { target: 'ES2024', module: 'NodeNext', strict: true, composite: true, rootDir: 'src', outDir: 'lib', types: [] },
    include: ['src'],
  }))
  return directory
}

/** Environment for a child that must not inherit this process's `CI`, compiler name, or legacy switch. */
function environment(overrides: Record<string, string>): NodeJS.ProcessEnv {
  const inherited = { ...process.env }
  for (const name of ['CI', COMPILER_SELECTOR, LEGACY_COMPILER_SWITCH]) Reflect.deleteProperty(inherited, name)
  return { ...inherited, ...overrides }
}

/** Run the launcher of `tsc-compat` with Node, as the shim of the command does. */
function runCommand(compilerArguments: readonly string[], overrides: Record<string, string> = {}, nodeArguments: readonly string[] = []) {
  return spawnSync(process.execPath, [...nodeArguments, launcher, ...compilerArguments], { cwd: root, encoding: 'utf8', env: environment(overrides) })
}

/** Run `tsc-compat` by name through pnpm in a repository directory, as a terminal there does. */
function runCommandByName(directory: string, compilerArguments: readonly string[], overrides: Record<string, string> = {}) {
  const pnpm = pnpmInvocation(['exec', 'tsc-compat', ...compilerArguments])
  return spawnSync(pnpm.command, pnpm.args, { cwd: resolve(root, directory), encoding: 'utf8', env: environment(overrides) })
}

/**
 * Run a command line in a repository directory through the shell that pnpm runs package scripts with: `cmd.exe`
 * and the `.cmd` shim of the command on Windows.
 */
function runScriptLine(directory: string, line: string, overrides: Record<string, string> = {}) {
  // `-c` selects the shell mode of `pnpm exec` and is accepted only before `exec`.
  const pnpm = pnpmInvocation(['-c', 'exec', line])
  return spawnSync(pnpm.command, pnpm.args, { cwd: resolve(root, directory), encoding: 'utf8', env: environment(overrides) })
}

describe('implementation table', () => {
  it('names three implementations', () => {
    expect(Object.keys(IMPLEMENTATIONS)).toEqual(compilers)
  })

  it('gives polling watch options to TypeScript 6 only: the native compilers have none', () => {
    expect(compilers.map(compiler => IMPLEMENTATIONS[compiler].pollingWatchArguments)).toEqual([
      ['--watchFile', 'fixedPollingInterval', '--watchDirectory', 'fixedPollingInterval'],
      [],
      [],
    ])
  })

  it('cross-checks every implementation with the official compiler of the other TypeScript major', () => {
    expect(compilers.map(compiler => [compiler, IMPLEMENTATIONS[compiler].crossCheck])).toEqual([
      ['typescript6', 'typescript7'],
      ['typescript7', 'typescript6'],
      ['tsrs', 'typescript6'],
    ])
    const major = (compiler: TypeScriptCompiler): string | undefined => compilerManifest(compiler).version.split('.')[0]
    for (const compiler of compilers) {
      const crossCheck: TypeScriptCompiler = IMPLEMENTATIONS[compiler].crossCheck
      expect(major(crossCheck)).not.toBe(major(compiler))
      // Microsoft publishes both TypeScript packages under this manifest name; tsrs is a third-party port.
      expect(compilerManifest(crossCheck).name).toBe('typescript')
    }
  })

  it('recognizes implementation names only', () => {
    expect(compilers.every(isCompiler)).toBe(true)
    expect(['typescript', 'tsc', 'TSRS', '', 'constructor', 'toString'].filter(isCompiler)).toEqual([])
  })
})

describe('compiler resolution', () => {
  const machines = [{}, { CI: 'true' }, { CI: 'false' }]
  /** Environments in which neither variable selects: unset and empty are the same. */
  const unselected = [
    {},
    { [COMPILER_SELECTOR]: '' },
    { [LEGACY_COMPILER_SWITCH]: '' },
    { [COMPILER_SELECTOR]: '', [LEGACY_COMPILER_SWITCH]: '' },
  ]

  it('resolves the official native compiler on a CI machine and tsrs on any other when the environment selects nothing', () => {
    expect(DEFAULT_COMPILERS).toEqual({ ci: 'typescript7', local: 'tsrs' })
    for (const env of unselected) {
      expect(resolveCompilerSelection({ ...env, CI: 'true' })).toEqual({ compiler: 'typescript7', source: 'default' })
      expect(resolveCompilerSelection(env)).toEqual({ compiler: 'tsrs', source: 'default' })
      expect(resolveCompilerSelection({ ...env, CI: 'false' })).toEqual({ compiler: 'tsrs', source: 'default' })
    }
  })

  it('resolves TypeScript 6 on every machine under the legacy switch', () => {
    expect(LEGACY_COMPILER).toBe('typescript6')
    for (const unnamed of [{}, { [COMPILER_SELECTOR]: '' }]) {
      for (const machine of machines) {
        expect(resolveCompilerSelection({ ...unnamed, ...machine, [LEGACY_COMPILER_SWITCH]: '1' })).toEqual({ compiler: 'typescript6', source: 'legacy' })
      }
    }
  })

  it.each(compilers)('resolves %s by name on any machine, whatever the legacy switch', (compiler) => {
    for (const machine of machines) {
      for (const legacy of [{}, { [LEGACY_COMPILER_SWITCH]: '' }, { [LEGACY_COMPILER_SWITCH]: '1' }]) {
        expect(resolveCompilerSelection({ ...machine, ...legacy, [COMPILER_SELECTOR]: compiler }))
          .toEqual({ compiler, source: 'named' })
      }
    }
  })

  it.each(['ts6', 'tsgo', 'TSRS', ' tsrs', 'typescript'])('rejects the unknown name %j on any machine and lists every name', (value) => {
    const message = `${COMPILER_SELECTOR}=${JSON.stringify(value)} names no compiler; expected one of typescript6, typescript7, tsrs`
    expect(() => resolveCompiler({ [COMPILER_SELECTOR]: value })).toThrow(message)
    expect(() => resolveCompiler({ [COMPILER_SELECTOR]: value, CI: 'true' })).toThrow(message)
    expect(() => resolveCompiler({ [COMPILER_SELECTOR]: value, [LEGACY_COMPILER_SWITCH]: '1' })).toThrow(message)
  })

  it.each(['true', '0', 'yes', 'on', ' 1', '1 '])('rejects the legacy switch value %j, also beside a named compiler', (value) => {
    const message = `typescript-compiler: ${LEGACY_COMPILER_SWITCH} must be 1 when set, got ${JSON.stringify(value)}`
    for (const machine of machines) {
      expect(() => resolveCompiler({ ...machine, [LEGACY_COMPILER_SWITCH]: value })).toThrow(message)
      for (const compiler of compilers) {
        expect(() => resolveCompiler({ ...machine, [LEGACY_COMPILER_SWITCH]: value, [COMPILER_SELECTOR]: compiler })).toThrow(message)
      }
    }
  })

  it('returns the implementation of the selection, and fails as the selection does', () => {
    const environments: NodeJS.ProcessEnv[] = [
      {},
      { CI: 'true' },
      { [LEGACY_COMPILER_SWITCH]: '1' },
      { [LEGACY_COMPILER_SWITCH]: '1', CI: 'true' },
      { [LEGACY_COMPILER_SWITCH]: '1', [COMPILER_SELECTOR]: 'tsrs' },
    ]
    expect(environments.map(env => resolveCompiler(env))).toEqual(['tsrs', 'typescript7', 'typescript6', 'typescript6', 'tsrs'])
    expect(environments.map(env => resolveCompilerSelection(env).compiler)).toEqual(environments.map(env => resolveCompiler(env)))
  })

  it('ignores the build profile and every other variable', () => {
    const others = { DSH_BUILD_CLIENT_PROFILE: 'official', GOGC: '50', GOMEMLIMIT: '6GiB', NODE_ENV: 'production' }
    expect(resolveCompiler({ ...others, [COMPILER_SELECTOR]: 'typescript7' })).toBe('typescript7')
    expect(resolveCompiler(others)).toBe('tsrs')
    expect(resolveCompiler({ ...others, CI: 'true' })).toBe('typescript7')
    expect(resolveCompiler({ ...others, [LEGACY_COMPILER_SWITCH]: '1' })).toBe('typescript6')
    expect(resolveCompiler({ ...others, [LEGACY_COMPILER_SWITCH]: '1', CI: 'true' })).toBe('typescript6')
  })

  it('names the resolved compiler in the environment of the command that resolves it', () => {
    const ci: NodeJS.ProcessEnv = { CI: 'true' }
    expect(resolveCommandCompiler(ci)).toBe('typescript7')
    expect(ci).toEqual({ CI: 'true', [COMPILER_SELECTOR]: 'typescript7' })
    const local: NodeJS.ProcessEnv = {}
    expect(resolveCommandCompiler(local)).toBe('tsrs')
    expect(local).toEqual({ [COMPILER_SELECTOR]: 'tsrs' })
    // Inside the command the name decides, whatever `CI` one of its steps sets.
    expect(resolveCompilerSelection({ ...local, CI: 'true' })).toEqual({ compiler: 'tsrs', source: 'named' })
    const selected: NodeJS.ProcessEnv = { CI: 'true', [COMPILER_SELECTOR]: 'tsrs' }
    expect(resolveCommandCompiler(selected)).toBe('tsrs')
    expect(selected).toEqual({ CI: 'true', [COMPILER_SELECTOR]: 'tsrs' })
    const unknown: NodeJS.ProcessEnv = { [COMPILER_SELECTOR]: 'ts6' }
    expect(() => resolveCommandCompiler(unknown)).toThrow('names no compiler')
    expect(unknown).toEqual({ [COMPILER_SELECTOR]: 'ts6' })
    const misconfigured: NodeJS.ProcessEnv = { [LEGACY_COMPILER_SWITCH]: 'true' }
    expect(() => resolveCommandCompiler(misconfigured)).toThrow('must be 1 when set')
    expect(misconfigured).toEqual({ [LEGACY_COMPILER_SWITCH]: 'true' })
  })

  it('gives the processes of a command the compiler that the legacy switch selected, as a name', () => {
    const command: NodeJS.ProcessEnv = { [LEGACY_COMPILER_SWITCH]: '1' }
    expect(resolveCommandCompiler(command)).toBe('typescript6')
    expect(command).toEqual({ [LEGACY_COMPILER_SWITCH]: '1', [COMPILER_SELECTOR]: 'typescript6' })
    expect(resolveCompilerSelection(command)).toEqual({ compiler: 'typescript6', source: 'named' })
  })
})

describe('compiler launch', () => {
  it.each(compilers)('starts %s by name with the Node options of its table row', (compiler) => {
    const implementation = IMPLEMENTATIONS[compiler]
    const args = implementationArgs(compiler, ['--version'])
    expect(args.slice(0, -2)).toEqual(implementation.nodeArguments)
    expect(args.at(-2)).toMatch(new RegExp(`[\\\\/]bin[\\\\/]${implementation.bin}$`))
    const version = spawnSync(process.execPath, args, { encoding: 'utf8', env: environment({}) })
    expect(version.status, version.stderr).toBe(0)
    expect(version.stdout).toContain(compilerManifest(compiler).version)
  })

  it.each(compilers)('passes compiler arguments to %s unchanged, keeping project paths relative', (compiler) => {
    expect(implementationArgs(compiler, ['-b', 'packages/util/brand', '--noCheck']).slice(-3)).toEqual(['-b', 'packages/util/brand', '--noCheck'])
  })

  it('installs TypeScript 6 and two implementations of one TypeScript 7 release', () => {
    expect(compilerManifest('typescript6').version).toMatch(/^6\./)
    expect(compilerManifest('typescript7')).toMatchObject({ name: 'typescript', bin: { tsc: './bin/tsc' } })
    expect(compilerManifest('tsrs').tsrs?.typescriptVersion).toBe(compilerManifest('typescript7').version)
  })

  it.each(compilers)('the command starts %s when the environment selects it, on any machine', (compiler) => {
    for (const machine of [{}, { CI: 'true' }]) {
      const result = runCommand(['--version'], { ...machine, [COMPILER_SELECTOR]: compiler })
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain(compilerManifest(compiler).version)
    }
  })

  it('the command starts the default compiler of the machine without a selection', () => {
    expect(runCommand(['--version']).stdout.trim()).toContain(tsrsVersion)
    expect(runCommand(['--version'], { CI: 'true' }).stdout.trim()).toBe(versionLine('typescript7'))
  })

  it('the command starts TypeScript 6 on any machine under the legacy switch, and a named compiler before it', () => {
    const legacy = { [LEGACY_COMPILER_SWITCH]: '1' }
    expect(runCommand(['--version'], legacy).stdout.trim()).toBe(versionLine('typescript6'))
    expect(runCommand(['--version'], { ...legacy, CI: 'true' }).stdout.trim()).toBe(versionLine('typescript6'))
    expect(runCommand(['--version'], { ...legacy, [COMPILER_SELECTOR]: 'typescript7' }).stdout.trim()).toBe(versionLine('typescript7'))
  })

  it('fails the command without starting a compiler for an unknown name', () => {
    const unknown = runCommand(['--version'], { [COMPILER_SELECTOR]: 'ts6' })
    expect([unknown.status, unknown.stdout]).toEqual([1, ''])
    expect(unknown.stderr.trim())
      .toBe(`typescript-compiler: ${COMPILER_SELECTOR}="ts6" names no compiler; expected one of typescript6, typescript7, tsrs`)
  })

  it('fails the command without starting a compiler for a legacy switch value other than 1', () => {
    for (const selection of [{}, { [COMPILER_SELECTOR]: 'typescript6' }]) {
      const misconfigured = runCommand(['--version'], { ...selection, [LEGACY_COMPILER_SWITCH]: 'true' })
      expect([misconfigured.status, misconfigured.stdout]).toEqual([1, ''])
      expect(misconfigured.stderr.trim()).toBe(`typescript-compiler: ${LEGACY_COMPILER_SWITCH} must be 1 when set, got "true"`)
    }
  })

  it.each(compilers)('reports diagnostics and a failing exit code from %s', (compiler) => {
    const directory = project('export const value: number = "invalid"\n')
    const result = runCommand(['-p', directory, '--pretty', 'false'], { [COMPILER_SELECTOR]: compiler })
    expect(result.status).not.toBe(0)
    expect(result.stdout).toContain('src/index.ts(1,14): error TS2322')
  })

  it.each(compilers)('runs %s as a child and forwards its exit code where Node cannot replace its process', (compiler) => {
    // Node on Windows has no execve; the override takes the command down the same branch.
    const windows = ['--import', 'data:text/javascript,Object.defineProperty(process,"platform",{value:"win32"})']
    const passed = runCommand(['--version'], { [COMPILER_SELECTOR]: compiler }, windows)
    expect(passed.status, passed.stderr).toBe(0)
    expect(passed.stdout).toContain(compilerManifest(compiler).version)
    const failed = runCommand(['-p', project('export const value: number = "invalid"\n'), '--pretty', 'false'], { [COMPILER_SELECTOR]: compiler }, windows)
    expect(failed.status).toBeGreaterThan(0)
    expect(failed.stdout).toContain('src/index.ts(1,14): error TS2322')
  })

  it.runIf(process.platform === 'linux')('gives the compiler process the Node options of its table row', async () => {
    const child = spawn(process.execPath, [launcher, '-b', project(), '--watch'], { env: environment({ [COMPILER_SELECTOR]: 'typescript6' }), stdio: 'ignore' })
    onTestFinished(() => { child.kill('SIGKILL') })
    const compilerLauncher = implementationArgs('typescript6', []).at(-1) ?? ''
    const commandLine = (): string[] => readFileSync(`/proc/${String(child.pid)}/cmdline`, 'utf8').split('\0')
    // The command replaces its own process, so the same process id then runs the compiler. The command line
    // reads as empty while the kernel replaces the program, so wait for the compiler and not for the command to go.
    for (let attempt = 0; attempt < 400 && !commandLine().includes(compilerLauncher); attempt++) await sleep(25)
    expect(commandLine().slice(1, 3)).toEqual([...IMPLEMENTATIONS.typescript6.nodeArguments, compilerLauncher])
  }, 30_000)
})

// These cases start the command through pnpm on every platform, Windows included, where a pnpm process takes
// seconds to start: each has a 120 s limit and no platform condition.
describe('the tsc-compat command', () => {
  const versionLines = (output: string): string[] => output.split(/\r?\n/).filter(line => line.startsWith('Version '))

  it('is a local dependency of the root manifest, so one installation serves every workspace package', () => {
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> }
    expect(manifest.devDependencies[commandManifest.name]).toBe('link:./scripts/tsc-compat')
    expect(commandManifest).toMatchObject({ name: 'tsc-compat', private: true, bin: { 'tsc-compat': './bin.ts' } })
  })

  it('names Node in the first line of its launcher', () => {
    // pnpm reads from this line which program its shim runs the launcher with, and it has no default program
    // for `.ts`: without the line, the shim executes the file itself, which fails on every platform.
    expect(readFileSync(launcher, 'utf8').split(/\r?\n/)[0]).toBe('#!/usr/bin/env node')
  })

  // pnpm puts the commands of the root package on the PATH of every workspace package; the nested packages
  // install no copy of their own, and two of them declare `typescript`, whose `tsc` there is TypeScript 6.
  it.each(['.', 'apps/desktop', 'native/system/packages/entry', 'packages/util/brand'])('starts the default compiler by name from %s', (directory) => {
    const result = runCommandByName(directory, ['--version'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toContain(tsrsVersion)
  }, 120_000)

  it('starts the compiler that the environment names, from a nested workspace package', () => {
    const result = runCommandByName('native/system/packages/entry', ['--version'], { [COMPILER_SELECTOR]: 'typescript7' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe(versionLine('typescript7'))
  }, 120_000)

  // Package scripts chain the command in one line, as in `tsc-compat --noEmit && tsc-compat -b --dry`.
  it('runs each command of a script line in a nested workspace package', () => {
    const result = runScriptLine('native/system/packages/entry', 'tsc-compat --version && tsc-compat --version')
    expect(result.status, result.stderr).toBe(0)
    expect(versionLines(result.stdout)).toEqual([expect.stringContaining(tsrsVersion), expect.stringContaining(tsrsVersion)])
  }, 120_000)

  it('stops a script line at the first command that fails', () => {
    const result = runScriptLine('native/system/packages/entry', 'tsc-compat --version && tsc-compat --version', { [COMPILER_SELECTOR]: 'ts6' })
    expect(result.status).toBeGreaterThan(0)
    expect(versionLines(result.stdout)).toEqual([])
    // One report: the second command of the line did not start.
    expect(result.stderr.match(/names no compiler/g)).toHaveLength(1)
  }, 120_000)

  it('the entry module refuses to run as a command and names tsc-compat', () => {
    const result = spawnSync(process.execPath, [entry, '--version'], { cwd: root, encoding: 'utf8', env: environment({}) })
    expect([result.status, result.stdout]).toEqual([1, ''])
    expect(result.stderr).toContain('this module is not a command')
    expect(result.stderr).toContain('`tsc-compat <arguments>` in a package script')
    expect(result.stderr).toContain('`pnpm exec tsc-compat <arguments>` in a terminal')
  })
})

describe('compiler reports', () => {
  it('renders a step as the command of the implementation it starts', () => {
    expect(compilers.map(compiler => compilerDisplayCommand(compiler, '-b tsconfig.host.json')))
      .toEqual(['tsc -b tsconfig.host.json', 'tsc -b tsconfig.host.json', 'tsrs -b tsconfig.host.json'])
  })

  it.each(compilers)('describes %s by name and installed version', (compiler) => {
    expect(describeCompiler(compiler)).toBe(`${compiler} ${compilerManifest(compiler).version}`)
  })

  it('names the legacy switch in the start line of a command whose compiler the switch selected, and nothing otherwise', () => {
    const startLine = (env: NodeJS.ProcessEnv): string => describeCompilerSelection(resolveCompilerSelection(env))
    expect(startLine({ [LEGACY_COMPILER_SWITCH]: '1' })).toBe(`${describeCompiler('typescript6')} (${LEGACY_COMPILER_SWITCH}=1)`)
    expect(startLine({ [LEGACY_COMPILER_SWITCH]: '1', CI: 'true' })).toBe(`${describeCompiler('typescript6')} (${LEGACY_COMPILER_SWITCH}=1)`)
    expect(startLine({})).toBe(describeCompiler('tsrs'))
    expect(startLine({ CI: 'true' })).toBe(describeCompiler('typescript7'))
    expect(startLine({ [COMPILER_SELECTOR]: 'typescript6' })).toBe(describeCompiler('typescript6'))
    expect(startLine({ [LEGACY_COMPILER_SWITCH]: '1', [COMPILER_SELECTOR]: 'typescript6' })).toBe(describeCompiler('typescript6'))
  })
})
