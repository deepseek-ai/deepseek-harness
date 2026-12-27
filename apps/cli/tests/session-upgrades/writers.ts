/** Install published DSH writers in private npm projects, independently of this checkout. */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

const registry = 'https://registry.npmjs.org'
const run = promisify(execFile)
const published = z.object({ time: z.record(z.string(), z.string()) })
const manifest = z.object({ name: z.string(), version: z.string() })
const installed = z.object({ packages: z.record(z.string(), z.object({
  version: z.string(), integrity: z.string().optional(), resolved: z.string().optional(),
})) })

const integrity = z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/)

/** Identifies the npm artifacts that wrote one family of Session files. */
export const writerSchema = z.object({
  version: z.string().regex(/^0\.[1-9]\d*\.\d+-(?:rc|alpha)\.\d+$/),
  cli: integrity, session: integrity, jsonl: integrity,
  cordisVersion: z.string().min(1),
})

/** Read only the packages present on this platform, including nested copies. */
async function inspect(directory: string, version: string) {
  const tree = installed.parse(JSON.parse(await readFile(join(directory, 'node_modules/.package-lock.json'), 'utf8')))
  const artifacts = new Map<string, string>()
  for (const [path, entry] of Object.entries(tree.packages)) {
    const name = path.split('node_modules/').at(-1)
    if (name === undefined || !/^@deepseek-ai\/dsh(?:$|-)/.test(name)) continue
    if (!entry.resolved?.startsWith(registry + '/') || !entry.integrity) throw new Error(`Missing npm source for ${path}`)
    const pkg = manifest.parse(JSON.parse(await readFile(join(directory, path, 'package.json'), 'utf8')))
    if (pkg.name !== name || pkg.version !== version || entry.version !== version) {
      throw new Error(`Expected ${name}@${version}, found ${pkg.name}@${pkg.version} in ${path}`)
    }
    artifacts.set(name, entry.integrity)
  }
  return writerSchema.parse({
    version,
    cli: artifacts.get('@deepseek-ai/dsh'),
    session: artifacts.get('@deepseek-ai/dsh-session'),
    jsonl: artifacts.get('@deepseek-ai/dsh-session-persistence-jsonl'),
    cordisVersion: tree.packages['node_modules/@deepseek-ai/cordis']?.version,
  })
}

/**
 * Resolve an exact npm writer. Early DSH dependency ranges can select a later RC.
 * @param root - private scratch space shared by this recording run.
 * @param version - exact publication from the recording plan.
 * @returns Verified writer identity and its installed dsh entry.
 */
export async function prepareWriter(root: string, version: string) {
  writerSchema.shape.version.parse(version)
  const directory = join(root, version)
  if (!existsSync(join(directory, 'node_modules/.package-lock.json'))) {
    await mkdir(directory, { recursive: true })
    const response = await fetch(`${registry}/@deepseek-ai%2fdsh`, { signal: AbortSignal.timeout(60_000) })
    if (!response.ok) throw new Error(`npm metadata request failed (${response.status})`)
    const date = published.parse(await response.json()).time[version]
    if (!date) throw new Error(`Missing npm publication for @deepseek-ai/dsh@${version}`)
    // Early same-day RCs used overlapping ranges. Later publish jobs took up to
    // seven hours to publish the last UI package after the CLI.
    const publishMinutes = /^0\.1\.[01]-/.test(version) ? 30 : 480
    const before = new Date(Date.parse(date) + publishMinutes * 60_000).toISOString()
    await run('npm', [
      'install', '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact', '--prefer-offline',
      '--registry', registry, '--cache', join(root, 'cache'), '--before', before, `@deepseek-ai/dsh@${version}`,
    ], { cwd: directory, env: { PATH: process.env.PATH, HOME: directory }, timeout: 900_000 })
  }
  const writer = await inspect(directory, version)
  if (version === '0.1.3-alpha.2' && !existsSync(join(directory, 'node_modules/fs-ext/build/Release/fs_ext.node'))) {
    // This release takes its Session write lock through fs-ext@2.1.1.
    const node = dirname(dirname(process.execPath))
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: directory }
    if (existsSync(join(node, 'include/node/node.h'))) env.npm_package_config_node_gyp_nodedir = node
    if (process.platform === 'darwin' && existsSync('/opt/homebrew/include/uv.h')) env.CPATH = '/opt/homebrew/include'
    await run('npm', ['rebuild', 'fs-ext@2.1.1', '--cache', join(root, 'cache')], { cwd: directory, env, timeout: 180_000 })
  }
  return { bin: join(directory, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), writer }
}
