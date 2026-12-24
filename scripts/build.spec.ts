import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { animatorBuild, buildCompiler, buildGates, parseBuildArguments } from './build.ts'
import { compilerDisplayCommand, describeCompiler, implementationArgs, resolveCompiler } from './typescript-compiler.ts'

const root = resolve(import.meta.dirname, '..')

/**
 * The `scripts` object of a repository manifest, the part the build orchestration reads.
 * @param manifest - Repository-relative manifest path.
 * @returns The declared scripts; an absent object is an empty record.
 */
function packageScripts(manifest: string): Record<string, string | undefined> {
  const parsed: unknown = JSON.parse(readFileSync(resolve(root, manifest), 'utf8'))
  if (parsed === null || typeof parsed !== 'object' || !('scripts' in parsed) || typeof parsed.scripts !== 'object' || parsed.scripts === null) return {}
  return parsed.scripts as Record<string, string | undefined>
}

/** The compiler a command resolves on this machine. */
const compiler = resolveCompiler()

const artifactGraph = {
  'native': [],
  'host-typert': [],
  'host-src': ['native', 'host-typert'],
  'host-bundle': ['host-src'],
  'desktop-bundle': ['host-bundle'],
  'client-src': ['desktop-bundle'],
  'client-bundle': ['client-src'],
  'web': ['client-bundle'],
}

function graph(gates: ReturnType<typeof buildGates>): Record<string, string[] | undefined> {
  return Object.fromEntries(gates.map(gate => [gate.id, gate.needs]))
}

describe('repository build CLI', () => {
  // The sentinel makes parseArgs fail fast if the check ever stops running first.
  it('rejects a Node process without TypeScript type stripping before any build step', () => {
    const result = spawnSync(
      process.execPath,
      ['--no-experimental-strip-types', '--import', 'tsx/esm', resolve(root, 'scripts/build.ts'), '--spec-sentinel'],
      { cwd: root, encoding: 'utf8' },
    )
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('build: Node.js TypeScript type stripping is unavailable')
  })

  it('rejects the removed artifacts-only flag before any build step', () => {
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx/esm', resolve(root, 'scripts/build.ts'), '--artifacts-only'],
      { cwd: root, encoding: 'utf8' },
    )
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("Unknown option '--artifacts-only'")
  })

  it('selects the complete build by default and one step set by scope', () => {
    const defaults = { profile: undefined, serial: false, stageDshDocs: false, crossCheck: false }
    expect(parseBuildArguments([])).toEqual({ ...defaults, scope: 'complete' })
    expect(parseBuildArguments(['--scope', 'artifacts', '--profile', 'official'])).toEqual({ ...defaults, scope: 'artifacts', profile: 'official' })
    expect(parseBuildArguments(['--scope', 'check'])).toEqual({ ...defaults, scope: 'check' })
    expect(parseBuildArguments(['--scope', 'typecheck'])).toEqual({ ...defaults, scope: 'typecheck' })
    expect(parseBuildArguments(['--scope', 'typecheck', '--cross-check'])).toEqual({ ...defaults, scope: 'typecheck', crossCheck: true })
  })

  it.each([
    [{}, 'typescript6', 'tsrs'],
    [{ CI: 'true' }, 'typescript6', 'typescript7'],
    [{ DSH_LEGACY_TYPESCRIPT_COMPILER: '1', CI: 'true' }, 'typescript7', 'typescript6'],
    [{ DSH_LEGACY_TYPESCRIPT_COMPILER: '1' }, 'typescript7', 'typescript6'],
    [{ DSH_TYPESCRIPT_COMPILER: 'typescript7' }, 'typescript6', 'typescript7'],
    [{ CI: 'true', DSH_TYPESCRIPT_COMPILER: 'typescript6' }, 'typescript7', 'typescript6'],
    [{ DSH_LEGACY_TYPESCRIPT_COMPILER: '1', DSH_TYPESCRIPT_COMPILER: 'tsrs' }, 'typescript6', 'tsrs'],
  ] as const)('cross-checks the build of %j with %s', (selection, expected, builds) => {
    const env: NodeJS.ProcessEnv = { ...selection }
    const { compiler, description } = buildCompiler(true, env)
    expect(compiler).toBe(expected)
    expect(description).toBe(`${describeCompiler(expected)} (cross-check of ${builds})`)
    // Every process the command starts resolves the compiler that checks, not the one that builds.
    expect(env.DSH_TYPESCRIPT_COMPILER).toBe(expected)
  })

  it.each([
    [{}, 'tsrs', ''],
    [{ CI: 'true' }, 'typescript7', ''],
    [{ DSH_LEGACY_TYPESCRIPT_COMPILER: '1' }, 'typescript6', ' (DSH_LEGACY_TYPESCRIPT_COMPILER=1)'],
    [{ DSH_LEGACY_TYPESCRIPT_COMPILER: '1', CI: 'true' }, 'typescript6', ' (DSH_LEGACY_TYPESCRIPT_COMPILER=1)'],
    [{ DSH_TYPESCRIPT_COMPILER: 'typescript6' }, 'typescript6', ''],
    [{ DSH_LEGACY_TYPESCRIPT_COMPILER: '1', CI: 'true', DSH_TYPESCRIPT_COMPILER: 'tsrs' }, 'tsrs', ''],
  ] as const)('resolves %j to %s for a build, with the start-line note %j', (selection, expected, selectedBy) => {
    const env: NodeJS.ProcessEnv = { ...selection }
    expect(buildCompiler(false, env)).toEqual({ compiler: expected, description: `${describeCompiler(expected)}${selectedBy}` })
    expect(env.DSH_TYPESCRIPT_COMPILER).toBe(expected)
  })

  it.each([false, true])('resolves no compiler for an unknown name or a legacy switch value other than 1 (cross-check %j)', (crossCheck) => {
    expect(() => buildCompiler(crossCheck, { DSH_TYPESCRIPT_COMPILER: 'ts6' })).toThrow('names no compiler')
    const misconfigured: NodeJS.ProcessEnv = { DSH_LEGACY_TYPESCRIPT_COMPILER: 'true', DSH_TYPESCRIPT_COMPILER: 'typescript7' }
    expect(() => buildCompiler(crossCheck, misconfigured)).toThrow('DSH_LEGACY_TYPESCRIPT_COMPILER must be 1 when set, got "true"')
    expect(misconfigured.DSH_TYPESCRIPT_COMPILER).toBe('typescript7')
  })

  it.each([
    [['--scope', 'complete'], '--scope must be artifacts, check, or typecheck'],
    [['--scope', 'lib'], '--scope must be artifacts, check, or typecheck'],
    [['--scope', 'check', '--profile', 'official'], '--profile selects artifact values and does not apply to --scope check'],
    [['--scope', 'typecheck', '--profile', 'official'], '--profile selects artifact values and does not apply to --scope typecheck'],
    [['--scope', 'check', '--stage-dsh-docs'], '--stage-dsh-docs installs build output and does not apply to --scope check'],
    [['--scope', 'typecheck', '--stage-dsh-docs'], '--stage-dsh-docs installs build output and does not apply to --scope typecheck'],
    [['--cross-check'], '--cross-check type-checks with the other TypeScript major and applies only to --scope typecheck'],
    [['--scope', 'artifacts', '--cross-check'], '--cross-check type-checks with the other TypeScript major and applies only to --scope typecheck'],
    [['--scope', 'check', '--cross-check'], '--cross-check type-checks with the other TypeScript major and applies only to --scope typecheck'],
  ])('rejects %j', (args, message) => {
    expect(() => parseBuildArguments(args)).toThrow(message)
  })
})

describe('repository build steps', () => {
  it('parses the explicit serial build option', () => {
    expect(parseBuildArguments(['--profile', 'official', '--serial']))
      .toEqual({ scope: 'complete', profile: 'official', serial: true, stageDshDocs: false, crossCheck: false })
  })

  it('stages the published documentation only for the build and build:official scripts', () => {
    const scripts = packageScripts('package.json')
    expect(parseBuildArguments(['--profile', 'official', '--stage-dsh-docs'])).toMatchObject({ scope: 'complete', profile: 'official', stageDshDocs: true })
    expect(parseBuildArguments(['--scope', 'artifacts', '--stage-dsh-docs'])).toMatchObject({ scope: 'artifacts', stageDshDocs: true })
    const staging = (name: string): boolean => {
      const args = scripts[name]?.trim().split(/\s+/u).slice(2)
      if (args === undefined) throw new TypeError(`package.json declares no ${name} script`)
      return parseBuildArguments(args).stageDshDocs
    }
    expect(staging('build')).toBe(true)
    expect(staging('build:official')).toBe(true)
    for (const name of ['build:artifacts', 'build:check', 'typecheck']) expect(staging(name)).toBe(false)
    expect(packageScripts('apps/cli/package.json').prepack).toBeUndefined()
  })

  it.each(['complete', 'artifacts', 'check', 'typecheck'] as const)('chains every %s step when serial execution is selected', (scope) => {
    const original = buildGates(root, scope, compiler)
    const serial = buildGates(root, scope, compiler, {}, true)
    expect(serial.map(gate => gate.id)).toEqual(original.map(gate => gate.id))
    for (const [index, gate] of serial.entries()) {
      const previous = serial[index - 1]
      if (previous !== undefined) expect(gate.needs).toContain(previous.id)
      for (const dependency of original[index]!.needs ?? []) expect(gate.needs).toContain(dependency)
    }
  })

  const isCompilerStep = (gate: { id: string }): boolean => /^(?:host|client)-(?:src|check)$/.test(gate.id)

  it.each(['complete', 'check', 'typecheck'] as const)('starts the resolved implementation itself in every compiler step of the %s scope', (scope) => {
    const compilerSteps = buildGates(root, scope, compiler).filter(isCompilerStep)
    expect(compilerSteps.map(gate => gate.id)).toEqual(scope === 'check'
      ? ['host-check', 'client-check']
      : ['host-src', 'client-src', 'host-check', 'client-check'])
    const launch = implementationArgs(compiler, [])
    for (const gate of compilerSteps) expect([gate.command, ...gate.args.slice(0, launch.length)]).toEqual([process.execPath, ...launch])
  })

  it.each(['typescript6', 'typescript7', 'tsrs'] as const)('builds the same steps for %s, with the Node options of its table row', (name) => {
    const gates = buildGates(root, 'typecheck', name)
    expect(gates.map(gate => [gate.id, gate.needs])).toEqual(buildGates(root, 'typecheck', compiler).map(gate => [gate.id, gate.needs]))
    expect(gates.find(gate => gate.id === 'client-check')?.args).toEqual(implementationArgs(name, ['-b', 'tsconfig.client.json']))
    expect(gates.filter(isCompilerStep).every(gate => gate.displayCommand?.startsWith(compilerDisplayCommand(name, '')))).toBe(true)
  })

  it('shows compiler steps as the command of the implementation', () => {
    expect(buildGates(root, 'check', compiler).map(gate => gate.displayCommand))
      .toEqual(['-p tsconfig.host.json', '-p tsconfig.client.json'].map(summary => compilerDisplayCommand(compiler, summary)))
    expect(buildGates(root, 'typecheck', compiler).map(gate => gate.displayCommand))
      .toContain(compilerDisplayCommand(compiler, '-b <tsconfig.host.json references>'))
  })

  it('finishes Host and Desktop readers before Client compilation rewrites shared outputs', () => {
    expect(graph(buildGates(root, 'artifacts', compiler, {}, false, false, 'linux'))).toEqual(artifactGraph)
  })

  it.each([
    ['darwin', 'artifacts', {}],
    ['win32', 'complete', { DSH_CLIENT_BUILD_PROFILE: 'official' }],
    ['darwin', 'complete', { DSH_SKIP_CUA_HELPER_BUILD: '1' }],
  ] as const)('prepares the %s helper selection in %s without an animator toolchain (%j)', (platform, scope, env) => {
    expect(packageScripts('package.json')['build:native-cua']).toBe('tsx scripts/build-native-cua.ts')
    const helpers = buildGates(root, scope, compiler, env, false, false, platform).filter(gate => gate.id === 'cua-helper')
    expect(helpers).toMatchObject([{ displayCommand: 'pnpm run build:native-cua', needs: [], env }])
  })

  it.each([
    ['darwin', 'artifacts'], ['darwin', 'complete'], ['win32', 'artifacts'], ['win32', 'complete'],
  ] as const)('builds the Computer Use animator on %s in %s when its toolchain is installed', (platform, scope) => {
    const scripts: string[] = []
    const installed = animatorBuild(root, platform, (script) => { scripts.push(script); return { status: 0, stderr: '' } })
    expect(installed).toEqual({ build: true })
    expect(scripts).toEqual([resolve(root, 'packages/computer-use/cua-animations/native/build.mjs')])
    const gates = buildGates(root, scope, compiler, {}, false, installed.build, platform)
    expect(graph(gates)).toMatchObject({ ...artifactGraph, animator: [], 'cua-helper': [] })
    expect(gates.find(gate => gate.id === 'animator')?.displayCommand)
      .toBe('pnpm --dir packages/computer-use/cua-animations run build:native')
  })

  it.each(['check', 'typecheck'] as const)('omits both Computer Use steps from %s', (scope) => {
    const ids = buildGates(root, scope, compiler, {}, false, true, 'darwin').map(gate => gate.id)
    expect(ids).not.toContain('animator')
    expect(ids).not.toContain('cua-helper')
  })

  it('skips the animator with a warning when its toolchain is not installed, and fails when the check itself fails', () => {
    const missing = animatorBuild(root, 'win32', () => ({ status: 2, stderr: 'cua-animations: the .NET SDK is not installed\n' }))
    expect(missing).toEqual({
      build: false,
      warning: 'build: skipping the Computer Use animator: cua-animations: the .NET SDK is not installed. Computer Use draws no window '
        + 'border or pointer until `pnpm --dir packages/computer-use/cua-animations run build:native` builds it.',
    })
    expect(() => animatorBuild(root, 'darwin', () => ({ status: 1, stderr: 'Unknown option\n' })))
      .toThrow('build: the Computer Use animator toolchain check failed (1): Unknown option')
    expect(() => animatorBuild(root, 'darwin', () => ({ status: null, stderr: '' }))).toThrow('toolchain check failed (null)')
  })

  it('never checks for the animator toolchain on a platform without an animator', () => {
    expect(animatorBuild(root, 'linux', () => { throw new Error('checked') })).toEqual({ build: false })
  })

  it('checks both aggregate programs without artifact predecessors', () => {
    const gates = buildGates(root, 'check', compiler)
    expect(graph(gates)).toEqual({ 'host-check': [], 'client-check': [] })
    expect(gates.map(gate => gate.args.slice(-2))).toEqual([
      ['-p', 'tsconfig.host.json'],
      ['-p', 'tsconfig.client.json'],
    ])
  })

  it('starts each aggregate check after its own package compilation in the complete build', () => {
    expect(graph(buildGates(root, 'complete', compiler, {}, false, false, 'linux'))).toEqual({
      ...artifactGraph,
      'host-check': ['host-src'],
      'client-check': ['client-src'],
    })
  })

  it('type-checks every program after source-only Typert generation', () => {
    const gates = buildGates(root, 'typecheck', compiler)
    expect(graph(gates)).toEqual({
      'host-typert': [],
      'host-src': ['host-typert'],
      'client-src': ['host-src'],
      'host-check': ['host-src'],
      'client-check': ['client-src'],
    })
    expect(gates.find(gate => gate.id === 'host-typert')?.args.at(-1)).toBe(resolve(root, 'scripts/generate-typert.ts'))
    expect(gates.filter(gate => gate.id.endsWith('-check')).map(gate => gate.args.slice(-2))).toEqual([
      ['-b', 'tsconfig.host.json'],
      ['-b', 'tsconfig.client.json'],
    ])
  })

  it('applies the environment overlay to every step', () => {
    const environment = { DSH_CLIENT_TITLE: 'Title', DSH_BUILD_CLIENT_PROFILE: undefined }
    for (const gate of buildGates(root, 'complete', compiler, environment)) expect(gate.env).toEqual(environment)
  })
})
