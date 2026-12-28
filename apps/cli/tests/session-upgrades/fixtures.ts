/** Isolated external resources used by the released plugins. No fixture appends Session events. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execute } from './process.ts'
import type { workspace } from './workspace.ts'

type Project = Awaited<ReturnType<typeof workspace>>

/** Special resources required at recording time only. */
export type Setup = 'git' | 'runtime' | 'powershell' | 'native-cli' | 'clock' | 'tagged-team' | 'hosts' | 'im'

const tag = 'dsh-v0.1.0-rc.8'
const teamSources = 'da7a4446909feb04f30b8b3ad0278a2c5ff3011f9c30cda3df2e719bfb0ed1f1'

/**
 * The original followup_task plugin was private and never shipped to npm.
 * Compile just the two tagged plugins as a profile overlay. All application,
 * loop, tool registry and persistence packages still come from npm.
 */
async function taggedTeam(paths: Project, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const ts = await import('typescript')
  const git = (args: string[]) => execute('git', args, { cwd: process.cwd(), env, timeout: 30_000 }, signal)
  const listing = await git(['ls-tree', '-r', tag, '--', 'packages/experimental/agent-team/src', 'packages/experimental/tool-agent-team/src'])
  assert.equal(createHash('sha256').update(listing.stdout).digest('hex'), teamSources, `Unexpected Team plugin sources at ${tag}`)
  for (const entry of listing.stdout.trim().split('\n')) {
    const path = entry.split('\t')[1]!
    const [, , leaf, , file] = path.split('/')
    assert((leaf === 'agent-team' || leaf === 'tool-agent-team') && file && file.endsWith('.ts'))
    const name = '@deepseek-ai/dsh-experimental-' + leaf
    const target = join(paths.home, 'node_modules', name)
    await mkdir(target, { recursive: true })
    const source = await git(['show', tag + ':' + path])
    const js = ts.transpileModule(source.stdout, { fileName: path, compilerOptions: {
      rewriteRelativeImportExtensions: true, verbatimModuleSyntax: true, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024,
    } })
    await writeFile(join(target, file.replace(/\.ts$/, '.js')), js.outputText)
    if (file === 'index.ts') {
      await writeFile(join(target, 'package.json'), JSON.stringify({ name, private: true, type: 'module', main: 'index.js' }))
    }
  }
}

/**
 * Prepare a disposable dependency or external provider. Any returned overlay
 * is applied alongside the scenario's static profile settings.
 * @param setup - selected resource.
 * @param paths - private recording paths.
 * @param env - isolated writer environment that this setup can extend.
 * @param signal - recording cancellation.
 * @returns A launch patch for resources with dynamically allocated paths.
 */
export async function prepareFixture(
  setup: Setup, paths: Project, env: NodeJS.ProcessEnv, signal: AbortSignal,
): Promise<string | undefined> {
  switch (setup) {
    case 'im': {
      const adapter = join(paths.root, 'im-fixture.mjs')
      await copyFile(new URL('./im-fixture.mjs', import.meta.url), adapter)
      return JSON.stringify([
        { insert: [
          { id: 'satori', name: '@deepseek-ai/cordis-plugin-im-core' },
          { id: 'im', name: '@deepseek-ai/dsh-im' },
          { id: 'seed', name: adapter },
        ] },
        { id: 'sdk-jsonrpc-server', inject: ['sdkAppStartup', 'loader', 'surveySeed'] },
      ])
    }
    case 'tagged-team':
      await taggedTeam(paths, env, signal)
      return
    case 'git': {
      for (const args of [['init', '-q'], ['add', 'note.txt'], ['-c', 'user.name=Example',
        '-c', 'user.email=test@example.com', 'commit', '-qm', 'Initial survey']]) {
        await execute('git', args, { cwd: paths.project, env, timeout: 30_000 }, signal)
      }
      return
    }
    case 'powershell': {
      const bin = process.env.DSH_TEST_PWSH_DIR
      if (bin) env.PATH = [bin, env.PATH].join(delimiter)
      env.POWERSHELL_TELEMETRY_OPTOUT = '1'
      return
    }
    case 'clock':
      env.DSH_TEST_SCHEDULE_NOW = String(Date.parse('2030-01-01T00:00:00Z'))
      return
    case 'native-cli': {
      const peer = fileURLToPath(new URL('../../../../packages/experimental/subagent-oar/tests/fixtures/claude-protocol.mjs', import.meta.url))
      const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
      await writeFile(join(paths.root, 'claude'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(peer)} "$@"\n`, { mode: 0o700 })
      env.PATH = [paths.root, env.PATH].join(delimiter)
      return JSON.stringify([{ insert: [
        { id: 'survey-provider', name: '@deepseek-ai/dsh-experimental-subagent-oar', config: {
          runtime: 'claude', providerName: 'oar-claude', timeoutMs: 10_000,
          env: { OAR_ARGV_FILE: join(paths.root, 'argv.json') },
        } },
        { id: 'survey-tools', name: '@deepseek-ai/dsh-experimental-tool-subagent-oar', config: { providers: { claude: 'oar-claude' } } },
      ] }])
    }
    case 'hosts': {
      const cwd = join(paths.project, 'dev')
      const allow = fileURLToPath(new URL('../../../../packages/experimental/exec-host-policy/tests/fixtures/allow-hosts.ts', import.meta.url))
      return JSON.stringify([{ insert: [
        { id: 'survey-host', name: '@deepseek-ai/dsh-exec-host' },
        { id: 'dev', name: '@deepseek-ai/dsh-exec-host-local', config: { handle: 'dev', displayName: 'Survey station', cwd } },
        { id: 'survey-policy', name: '@deepseek-ai/dsh-exec-host-policy', config: { style: 'switch' } },
        { id: 'add-survey', name: allow, config: { hosts: [{ kind: 'local' }, { kind: 'exec-host', id: 'dev', cwd }] } },
      ] }])
    }
    case 'runtime': {
      const source = join(paths.root, 'runtime')
      const python = join(source, 'dependencies/python')
      await mkdir(join(python, 'lib/python3.12/site-packages'), { recursive: true })
      await mkdir(join(python, 'bin'))
      await writeFile(join(python, 'bin/python3'), 'fixture')
      await writeFile(join(source, 'runtime.json'), JSON.stringify({
        desktopVersion: '1', platform: process.platform, arch: process.arch, python: '3.12.14', pythonPackages: {},
      }))
      return JSON.stringify([{ id: 'workspace-dependencies', disabled: false, config: { source } }])
    }
  }
}
