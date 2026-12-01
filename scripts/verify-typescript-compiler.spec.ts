import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { removeFixtureSafely } from './test-fixture-cleanup.ts'
import {
  ADMITTED_LAUNCHERS,
  COMPILER_ENTRY,
  OXLINT_TSRS_LINT_VERSION,
  PROCESS_STARTERS,
  codeViolations,
  compilerInvocations,
  scanRepository,
  scriptViolations,
  shellViolations,
  toolchainProblems,
  yamlCommandViolations,
} from './verify-typescript-compiler.ts'
import type { InstalledToolchain } from './verify-typescript-compiler.ts'

const repository = resolve(import.meta.dirname, '..')

describe('compiler invocations in command text', () => {
  it.each([
    ['tsc -b', ['tsc']],
    ['tsc --noEmit && tsc -b --dry', ['tsc', 'tsc']],
    ['pnpm exec tsc -p tsconfig.json', ['tsc']],
    ['pnpm run bundle && tsc', ['tsc']],
    ['tsc', ['tsc']],
    ['tsrs --noEmit --fast', ['tsrs']],
    ['npx tsgo -b', ['tsgo']],
    ['node --max-old-space-size=8192 ./node_modules/typescript/bin/tsc -p tsconfig.host.json', ['./node_modules/typescript/bin/tsc']],
    ['node node_modules/typescript7/bin/tsc', ['node_modules/typescript7/bin/tsc']],
    ['node_modules\\.bin\\tsc.cmd -b', ['node_modules\\.bin\\tsc.cmd']],
    ["tsc_js='node_modules/typescript/bin/tsc'", ['node_modules/typescript/bin/tsc']],
    ['bash -c "cd native/system && tsc -b"', ['tsc']],
    ['typescript/bin/tsc', ['typescript/bin/tsc']],
  ])('finds the compiler in %j', (command, expected) => {
    expect(compilerInvocations(command)).toEqual(expected)
  })

  it.each([
    ['tsc src/index.ts', ['tsc']],
    ['pnpm exec tsc src/index.ts', ['tsc']],
    ['CI=true NODE_ENV=test tsrs src/index.ts', ['tsrs']],
    ['pnpm run bundle && tsc src/index.ts', ['tsc']],
    ['echo done; npx tsgo src/index.ts', ['tsgo']],
  ])('finds a compiler that starts its command or follows a runner in command text: %j', (command, expected) => {
    expect(compilerInvocations(command, true)).toEqual(expected)
    // A source literal with the same words may be prose.
    expect(compilerInvocations(command.replace(/^.*(?:&& |; )/, '').replace(/^(?:[A-Z_]+=\S+ )+/, '').replace(/^pnpm exec |^npx /, ''))).toEqual([])
  })

  it.each([
    'node --max-old-space-size=8192 node_modules/typescript/bin/tsc src/index.ts',
    'cannot find node_modules/typescript7/bin/tsc in the snapshot',
  ])('finds a launcher path wherever it appears: %j', (text) => {
    expect(compilerInvocations(text)).toHaveLength(1)
  })

  it.each(['echo run tsc first', 'pnpm run typecheck # tsc -b', 'report "the tsc output" of each face'])('ignores %j in command text', (command) => {
    expect(compilerInvocations(command, true)).toEqual([])
  })

  it.each([
    'tsc-compat -b',
    'tsc-compat --noEmit && tsc-compat -b --dry',
    'tsx scripts/compile-referenced-projects.ts host-libraries && tsc-compat -p tsconfig.host.json',
    'pnpm exec tsc-compat -b tsconfig.client.json',
    'pnpm --dir native/system exec tsc-compat --version',
    'node_modules/.bin/tsc-compat -b',
    'tsx scripts/verify-typescript-compiler.ts',
    'pnpm exec vitest run scripts/typescript-compiler.spec.ts',
  ])('admits %j in command text', (command) => {
    expect(compilerInvocations(command, true)).toEqual([])
  })

  it.each([
    'DSH_TYPESCRIPT_COMPILER=tsrs tsc-compat -b',
    'export DSH_TYPESCRIPT_COMPILER=tsrs',
    'DSH_EXPERIMENTAL_TYPESCRIPT_COMPILER=1 tsc-compat -b',
    'bash -c "DSH_TYPESCRIPT_COMPILER=tsrs tsc-compat -b"',
    'echo "DSH_TYPESCRIPT_COMPILER=tsrs" >> "$GITHUB_ENV"',
  ])('admits a compiler selection: %j', (command) => {
    expect(compilerInvocations(command, true)).toEqual([])
    expect(compilerInvocations(command)).toEqual([])
  })

  it.each([
    ['DSH_TYPESCRIPT_COMPILER=tsrs tsrs -b', ['tsrs']],
    ['DSH_TYPESCRIPT_COMPILER=tsrs bash -c "tsrs -b"', ['tsrs']],
    ['DSH_TYPESCRIPT_COMPILER=tsc tsc-compat -b', ['tsc']],
    ['DSH_TYPESCRIPT_COMPILER=node_modules/.bin/tsrs tsc-compat -b', ['node_modules/.bin/tsrs']],
    ['TSC=tsrs tsc-compat -b', ['tsrs']],
  ])('finds a compiler started beside a selection, a selection that names no implementation, and another variable: %j', (command, expected) => {
    expect(compilerInvocations(command, true)).toEqual(expected)
  })

  it.each([
    ['node ../../scripts/typescript-compiler.ts -b', ['../../scripts/typescript-compiler.ts']],
    ['node ../../../../scripts/typescript-compiler.ts -b && pnpm run bundle', ['../../../../scripts/typescript-compiler.ts']],
    ['tsx scripts/typescript-compiler.ts -p tsconfig.host.json', ['scripts/typescript-compiler.ts']],
    ['pnpm exec tsx ./scripts/typescript-compiler.ts --noEmit', ['./scripts/typescript-compiler.ts']],
    ['node --max-old-space-size=8192 "$root/scripts/typescript-compiler.ts" -b', ['$root/scripts/typescript-compiler.ts']],
    ['node scripts\\typescript-compiler.ts -b', ['scripts\\typescript-compiler.ts']],
    ["entry='scripts/typescript-compiler.ts'", ['scripts/typescript-compiler.ts']],
    ['bash -c "cd native/system && node ../../scripts/typescript-compiler.ts -b"', ['../../scripts/typescript-compiler.ts']],
    ['node --import tsx/esm scripts/typescript-compiler.ts -b', ['scripts/typescript-compiler.ts']],
    ['git diff --quiet -- scripts/typescript-compiler.ts', ['scripts/typescript-compiler.ts']],
  ])('finds a path to the entry module wherever it appears in command text: %j', (command, expected) => {
    expect(compilerInvocations(command, true)).toEqual(expected)
    // A source literal with the same words names a module that sources import.
    expect(compilerInvocations(command)).toEqual([])
  })

  it.each([
    './typescript-compiler.ts',
    'scripts/typescript-compiler.ts',
    'tsx scripts/build.ts --scope typecheck',
    'tsc exited with 2',
    'report the tsc output of each face',
    'echo "Host tsc/tsdown, Client tsc/tsdown"',
    'wine_node "$scratch/logs/host-tsc.log" "$compiler_ts" -p tsconfig.host.json',
    'tsdown --config-loader native',
    'pnpm exec tsx scripts/dsh-tsc.ts -b',
    '# tsc -b is not used here',
    'eslint-plugin-tsc --fix',
  ])('ignores %j', (command) => {
    expect(compilerInvocations(command)).toEqual([])
  })
})

describe('call sites by file kind', () => {
  it('rejects a package script that starts a compiler or runs the entry module, and names the script', () => {
    expect(scriptViolations('native/system/package.json', {
      'build:ts': 'tsc -b',
      'build:js': 'node ../../scripts/typescript-compiler.ts -b',
      'build:native': 'tsx ./scripts/build.ts',
      typecheck: 'tsc-compat --noEmit && tsc-compat -b --dry',
    })).toEqual([
      { file: 'native/system/package.json', where: 'scripts.build:ts', text: 'tsc -b' },
      { file: 'native/system/package.json', where: 'scripts.build:js', text: 'node ../../scripts/typescript-compiler.ts -b' },
    ])
  })

  it('rejects a workflow step, a Lefthook job, and a GitLab script that start a compiler or run the entry module', () => {
    const workflow = [
      'on:',
      '  pull_request:',
      '    paths:',
      "      - 'scripts/typescript-compiler.ts'",
      "      - 'scripts/tsc-compat/**'",
      'jobs:',
      '  build:',
      '    steps:',
      '      - name: tsc is only mentioned here',
      '        run: pnpm run typecheck',
      '      - run: |',
      '          pnpm install --frozen-lockfile',
      '          pnpm exec tsc -b tsconfig.client.json',
      '      - run: pnpm exec tsc-compat -b tsconfig.client.json',
      '      - run: node scripts/typescript-compiler.ts -b tsconfig.client.json',
      '',
    ].join('\n')
    expect(yamlCommandViolations('.github/workflows/ci.yml', workflow)).toEqual([
      { file: '.github/workflows/ci.yml', where: 'jobs.build.steps[1].run', text: 'tsc' },
      { file: '.github/workflows/ci.yml', where: 'jobs.build.steps[3].run', text: 'scripts/typescript-compiler.ts' },
    ])
    expect(yamlCommandViolations('lefthook.yml', 'pre-push:\n  jobs:\n    - name: typecheck\n      run: node_modules/.bin/tsc -b\n'))
      .toEqual([{ file: 'lefthook.yml', where: 'pre-push.jobs[0].run', text: 'node_modules/.bin/tsc' }])
    expect(yamlCommandViolations('lefthook.yml', [
      'pre-push:',
      '  jobs:',
      '    - run: pnpm exec tsc-compat -b tsconfig.client.json',
      '    - run: node_modules/.bin/tsx scripts/typescript-compiler.ts -b tsconfig.client.json',
      '',
    ].join('\n'))).toEqual([{ file: 'lefthook.yml', where: 'pre-push.jobs[1].run', text: 'scripts/typescript-compiler.ts' }])
    expect(yamlCommandViolations('.gitlab-ci.yml', 'check:\n  script:\n    - pnpm install\n    - tsc --noEmit\n'))
      .toEqual([{ file: '.gitlab-ci.yml', where: 'check.script', text: 'tsc' }])
  })

  it('rejects a shell script that locates a launcher or runs the entry module, and reports the line', () => {
    const script = [
      '#!/usr/bin/env bash',
      '# tsc -b would bypass the entry',
      "tsc_js='node_modules/typescript/bin/tsc'",
      'echo "Host tsc/tsdown"',
      'pnpm exec tsc-compat -p tsconfig.host.json',
      'node "$repo_root/scripts/typescript-compiler.ts" -p tsconfig.host.json',
      '',
    ].join('\n')
    expect(shellViolations('scripts/example.sh', script)).toEqual([
      { file: 'scripts/example.sh', where: '3', text: "tsc_js='node_modules/typescript/bin/tsc'" },
      { file: 'scripts/example.sh', where: '6', text: 'node "$repo_root/scripts/typescript-compiler.ts" -p tsconfig.host.json' },
    ])
  })

  it('admits a compiler selection in every file kind, and rejects a compiler started beside one', () => {
    expect(scriptViolations('native/system/package.json', {
      'build:ts': 'DSH_TYPESCRIPT_COMPILER=tsrs tsc-compat -b',
      'build:direct': 'DSH_TYPESCRIPT_COMPILER=tsrs tsrs -b',
    })).toEqual([
      { file: 'native/system/package.json', where: 'scripts.build:direct', text: 'DSH_TYPESCRIPT_COMPILER=tsrs tsrs -b' },
    ])
    const workflow = [
      'jobs:',
      '  build:',
      '    steps:',
      '      - run: |',
      '          export DSH_TYPESCRIPT_COMPILER=tsrs',
      '          pnpm exec tsc-compat -b tsconfig.client.json',
      '      - run: DSH_TYPESCRIPT_COMPILER=typescript7 tsc -b',
      '',
    ].join('\n')
    expect(yamlCommandViolations('.github/workflows/ci.yml', workflow))
      .toEqual([{ file: '.github/workflows/ci.yml', where: 'jobs.build.steps[1].run', text: 'tsc' }])
    const script = [
      'export DSH_TYPESCRIPT_COMPILER=tsrs',
      'DSH_TYPESCRIPT_COMPILER=typescript6 pnpm exec tsc-compat -p tsconfig.host.json',
      'DSH_TYPESCRIPT_COMPILER=tsrs tsrs -b',
      '',
    ].join('\n')
    expect(shellViolations('scripts/example.sh', script))
      .toEqual([{ file: 'scripts/example.sh', where: '3', text: 'DSH_TYPESCRIPT_COMPILER=tsrs tsrs -b' }])
    const source = [
      "const selection = 'DSH_TYPESCRIPT_COMPILER=tsrs'",
      'const direct = `DSH_TYPESCRIPT_COMPILER=tsrs tsrs -b`',
      '',
    ].join('\n')
    expect(codeViolations('scripts/example.ts', source).map(violation => violation.where)).toEqual(['2'])
  })

  it('admits the TypeScript 6 launcher in the Wine gate, and nothing else there', () => {
    const file = 'scripts/wine-windows-gates.sh'
    expect([...ADMITTED_LAUNCHERS.keys()]).toEqual([file])
    expect(ADMITTED_LAUNCHERS.get(file)?.compiler).toBe('typescript6')
    expect(ADMITTED_LAUNCHERS.get(file)?.reason).toContain('TypeScript 6')
    const located = "tsc_js='node_modules/typescript/bin/tsc'"
    expect(shellViolations(file, `#!/usr/bin/env bash\n${located}\n`)).toEqual([])
    // The same launcher in another file, and any other compiler in the admitted file, still fail.
    expect(shellViolations('scripts/example.sh', `${located}\n`)).toHaveLength(1)
    expect(shellViolations(file, `${located}\ntsc_js='node_modules/typescript7/bin/tsc'\npnpm exec tsc -b\ntsrs -b\n`).map(violation => violation.where))
      .toEqual(['2', '3', '4'])
    // The repository's script locates that launcher, so the exception is in use.
    expect(readFileSync(resolve(repository, file), 'utf8').split('\n')).toContain(located)
  })

  it('rejects source literals that start or locate a compiler', () => {
    const source = [
      "await pnpm('exec', 'tsc', '-b', closureDirectory)",
      "const launcher = fileURLToPath(import.meta.resolve('typescript/bin/tsc'))",
      "execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-b'])",
      'spawnStage(supervisor, `tsc -b ${program} --watch`, command)',
      "const compiler = env.DSH_TYPESCRIPT_COMPILER === 'tsrs'",
      "throw new Error('tsc exited with 2')",
      '// tsc -b in a comment',
      '',
    ].join('\n')
    expect(codeViolations('scripts/example.ts', source).map(violation => [violation.where, violation.text])).toEqual([
      ['1', "'tsc'"],
      ['2', "'typescript/bin/tsc'"],
      ['3', "'node_modules/typescript/bin/tsc'"],
      ['4', '`tsc -b ${program} --watch`'],
    ])
  })

  it.each([...PROCESS_STARTERS])('rejects an implementation name that %s receives as the command or in its argument list', (starter) => {
    const source = [
      `${starter}('tsrs', ['-b'])`,
      `${starter}('pnpm', ['exec', 'tsrs', '-b'])`,
      `childProcess.${starter}('pnpm', [...flags, 'exec', \`tsrs\`])`,
      '',
    ].join('\n')
    expect(codeViolations('scripts/example.ts', source).map(violation => [violation.where, violation.text])).toEqual([
      ['1', "'tsrs'"],
      ['2', "'tsrs'"],
      ['3', '`tsrs`'],
    ])
  })

  it('rejects the two spawnSync forms and the execa form by line', () => {
    const source = [
      "spawnSync('tsrs', ['-b'])",
      "spawnSync('pnpm', ['exec', 'tsrs', '-b'])",
      "await execa('tsrs', ['--noEmit'], { cwd: root })",
      '',
    ].join('\n')
    expect(codeViolations('scripts/example.ts', source).map(violation => violation.where)).toEqual(['1', '2', '3'])
  })

  it('recognizes a process-starting call by the name it calls, whatever object owns the method', () => {
    expect(codeViolations('scripts/example.ts', "const match = pattern.exec('tsrs')\n")).toHaveLength(1)
    expect(codeViolations('scripts/example.ts', "const match = pattern.test('tsrs')\n")).toEqual([])
  })

  it('admits an implementation name that selects a compiler, also inside a call that starts a process', () => {
    const source = [
      "const args = implementationArgs('tsrs', ['-b'])",
      "spawnSync(process.execPath, implementationArgs('tsrs', ['-b']), { stdio: 'inherit' })",
      "spawnSync(process.execPath, args, { env: { ...process.env, DSH_TYPESCRIPT_COMPILER: 'tsrs' } })",
      "expect(resolveCompiler(env)).toBe('tsrs')",
      "const compilers = ['typescript6', 'typescript7', 'tsrs'] as const",
      "if (compiler === 'tsrs') spawn(process.execPath, args)",
      '',
    ].join('\n')
    expect(codeViolations('scripts/example.ts', source)).toEqual([])
  })

  it('does not follow an implementation name into the repository\'s own functions or a process function under another name', () => {
    const source = [
      "await run('tsrs', ['-b'])",
      "const pnpm = pnpmInvocation(['exec', 'tsrs', '-b'])",
      "nodeSpawnSync('tsrs', ['-b'])",
      "await promisify(execFile)('tsrs', ['-b'])",
      '',
    ].join('\n')
    expect(codeViolations('scripts/example.ts', source)).toEqual([])
    // The same calls with a name that only a command has are reported wherever the literal is.
    expect(codeViolations('scripts/example.ts', source.replaceAll('tsrs', 'tsc'))).toHaveLength(4)
  })

  it('parses JSX sources', () => {
    expect(codeViolations('apps/example/view.tsx', "export const View = () => <button onClick={() => run('tsc -b')}>Build</button>\n"))
      .toHaveLength(1)
  })
})

describe('repository scan', () => {
  function fixture(files: Readonly<Record<string, string>>): { root: string; files: string[] } {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-typescript-compiler-'))
    onTestFinished(() => { removeFixtureSafely(root) })
    const complete: Record<string, string> = {
      'pnpm-workspace.yaml': 'packages:\n  - packages/*/*\n  - native/system\n',
      'package.json': JSON.stringify({ scripts: { typecheck: 'tsx scripts/build.ts --scope typecheck' } }),
      'native/system/package.json': JSON.stringify({ scripts: { 'build:ts': 'tsc-compat -b' } }),
      'packages/util/brand/package.json': JSON.stringify({ name: 'brand' }),
      '.github/workflows/ci.yml': 'jobs:\n  lint:\n    steps:\n      - run: pnpm run typecheck\n',
      [COMPILER_ENTRY]: "export const IMPLEMENTATIONS = { typescript7: { package: 'typescript7', bin: 'tsc' } }\n",
      ...files,
    }
    for (const [file, text] of Object.entries(complete)) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), text)
    }
    return { root, files: Object.keys(complete) }
  }

  it('accepts a repository whose only compiler command names are in the entry', () => {
    const { root, files } = fixture({ 'scripts/build.ts': "import { implementationArgs } from './typescript-compiler.ts'\nexport const args = implementationArgs('typescript7', ['-b'])\n" })
    expect(scanRepository(root, files)).toEqual([])
  })

  it('reports a bypass in every scanned file kind', () => {
    const { root, files } = fixture({
      'packages/util/brand/package.json': JSON.stringify({ scripts: { build: 'tsc -b' } }),
      '.github/workflows/release.yml': 'jobs:\n  pack:\n    steps:\n      - run: pnpm exec tsc -b\n',
      'scripts/gate.sh': 'node node_modules/typescript/bin/tsc -p tsconfig.host.json\n',
      'scripts/doc-typecheck.ts': "execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-b'])\n",
      'apps/desktop/scripts/dev.mjs': "spawn('tsc', ['-b'])\n",
    })
    expect(scanRepository(root, files).map(violation => violation.file).sort()).toEqual([
      '.github/workflows/release.yml',
      'apps/desktop/scripts/dev.mjs',
      'packages/util/brand/package.json',
      'scripts/doc-typecheck.ts',
      'scripts/gate.sh',
    ])
  })

  it('reports the entry module run as a command in every kind of command text, and not in a source that imports it', () => {
    const { root, files } = fixture({
      'native/system/package.json': JSON.stringify({ scripts: { 'build:ts': 'node ../../scripts/typescript-compiler.ts -b' } }),
      '.github/workflows/release.yml': 'jobs:\n  pack:\n    steps:\n      - run: node scripts/typescript-compiler.ts -b\n',
      'lefthook.yml': 'pre-push:\n  jobs:\n    - run: node_modules/.bin/tsx scripts/typescript-compiler.ts --noEmit\n',
      'scripts/gate.sh': 'node "$repo_root/scripts/typescript-compiler.ts" -p tsconfig.host.json\n',
      'scripts/build.ts': "import { implementationArgs } from './typescript-compiler.ts'\nexport const args = implementationArgs('tsrs', ['-b'])\n",
    })
    expect(scanRepository(root, files).map(violation => violation.file).sort()).toEqual([
      '.github/workflows/release.yml',
      'lefthook.yml',
      'native/system/package.json',
      'scripts/gate.sh',
    ])
  })

  it('fails on a narrowed corpus instead of passing', () => {
    const complete = fixture({})
    expect(() => scanRepository(complete.root, complete.files.filter(file => !file.startsWith('.github/')))).toThrow('narrowed corpus')
    expect(() => scanRepository(complete.root, complete.files.filter(file => file !== COMPILER_ENTRY))).toThrow('narrowed corpus')
    const noPackages = fixture({ 'pnpm-workspace.yaml': 'packages:\n  - absent/*\n' })
    expect(() => scanRepository(noPackages.root, noPackages.files)).toThrow('narrowed corpus (1 workspace manifest(s)')
  })

  it('fails when it does not recognize the compiler commands that the entry names', () => {
    const { root, files } = fixture({ [COMPILER_ENTRY]: '// tsc is named elsewhere\nexport {}\n' })
    expect(() => scanRepository(root, files)).toThrow('does not recognize the compiler commands')
  })
})

describe('installed compiler pair', () => {
  const installed: InstalledToolchain = {
    pinned: { typescript7: 'npm:typescript@7.1.0-beta', tsrs: '7.1.0-beta.tsrs5' },
    official: { name: 'typescript', version: '7.1.0-beta' },
    tsrs: { name: 'tsrs', version: '7.1.0-beta.tsrs5', tsrs: { typescriptVersion: '7.1.0-beta' } },
    typescript6Version: '6.0.3',
    oxlintVersion: '1.81.0',
  }

  it('accepts the aligned pair', () => {
    expect(toolchainProblems(installed)).toEqual([])
  })

  it('accepts the installed toolchain of this repository', async () => {
    const { compilerManifest } = await import('./typescript-compiler.ts')
    const { readFileSync } = await import('node:fs')
    const read = (path: string) => JSON.parse(readFileSync(resolve(repository, path), 'utf8')) as { version: string; devDependencies: Record<string, string> }
    expect(toolchainProblems({
      pinned: read('package.json').devDependencies,
      official: compilerManifest('typescript7'),
      tsrs: compilerManifest('tsrs'),
      typescript6Version: compilerManifest('typescript6').version,
      oxlintVersion: read('node_modules/oxlint/package.json').version,
    })).toEqual([])
  })

  it('rejects an official compiler upgraded without tsrs', () => {
    const problems = toolchainProblems({
      ...installed,
      pinned: { ...installed.pinned, typescript7: 'npm:typescript@7.1.1' },
      official: { name: 'typescript', version: '7.1.1' },
    })
    expect(problems).toEqual([expect.stringContaining('tsrs@7.1.0-beta.tsrs5 reproduces TypeScript 7.1.0-beta, but the official compiler is 7.1.1')])
  })

  it('rejects tsrs upgraded without the official compiler', () => {
    const problems = toolchainProblems({
      ...installed,
      pinned: { ...installed.pinned, tsrs: '7.2.0-tsrs1' },
      tsrs: { name: 'tsrs', version: '7.2.0-tsrs1', tsrs: { typescriptVersion: '7.2.0' } },
    })
    expect(problems).toEqual([expect.stringContaining('reproduces TypeScript 7.2.0, but the official compiler is 7.1.0-beta')])
  })

  it('rejects a tsrs manifest that names no TypeScript release', () => {
    expect(toolchainProblems({ ...installed, tsrs: { name: 'tsrs', version: '7.1.0-beta.tsrs5' } }))
      .toEqual([expect.stringContaining('reproduces TypeScript undefined')])
  })

  it.each([
    ['a range for the official compiler', { typescript7: 'npm:typescript@^7.1.0-beta', tsrs: '7.1.0-beta.tsrs5' }, 'must pin the exact alias "npm:typescript@7.1.0-beta"'],
    ['an alias of another package', { typescript7: 'npm:@typescript/native-preview@7.1.0-beta', tsrs: '7.1.0-beta.tsrs5' }, 'must pin the exact alias'],
    ['a missing official compiler pin', { tsrs: '7.1.0-beta.tsrs5' }, 'typescript7 is pinned as undefined'],
    ['a range for tsrs', { typescript7: 'npm:typescript@7.1.0-beta', tsrs: '^7.1.0-beta.tsrs5' }, 'tsrs is pinned as "^7.1.0-beta.tsrs5" but 7.1.0-beta.tsrs5 is installed'],
  ])('rejects %s', (_label, pinned, message) => {
    expect(toolchainProblems({ ...installed, pinned })).toEqual([expect.stringContaining(message)])
  })

  it('rejects an installed official compiler that is not the pinned package', () => {
    expect(toolchainProblems({ ...installed, official: { name: '@typescript/native-preview', version: '7.1.0-beta' } }))
      .toEqual([expect.stringContaining('but @typescript/native-preview@7.1.0-beta is installed')])
  })

  it('rejects moving the typescript dependency off TypeScript 6', () => {
    expect(toolchainProblems({ ...installed, typescript6Version: '7.0.2' }))
      .toEqual([expect.stringContaining('typescript@7.0.2 is installed, but gates, Typert, and tests import the TypeScript 6 compiler API')])
  })

  it.each([OXLINT_TSRS_LINT_VERSION, '1.92.1', '2.0.0'])('rejects Oxlint %s, which would lint with tsrs', (oxlintVersion) => {
    expect(toolchainProblems({ ...installed, oxlintVersion }))
      .toEqual([expect.stringContaining(`oxlint@${oxlintVersion} uses the tsrs-lint command of the installed tsrs`)])
  })

  it.each(['1.81.0', '1.91.9'])('accepts Oxlint %s, which lints with oxlint-tsgolint', (oxlintVersion) => {
    expect(toolchainProblems({ ...installed, oxlintVersion })).toEqual([])
  })
})
