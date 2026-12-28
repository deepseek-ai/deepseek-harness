import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, openSync, closeSync } from 'node:fs'
import { join } from 'node:path'

const repository = 'deepseek-harness/deepseek-harness'
const workflows = {
  'win32-x64': ['windows-package', 'windows-x64-', '.zip'],
  'linux-x64': ['linux-package', 'linux-x64-', '.zip'],
  'darwin-arm64': ['macos-package', 'macos-arm64-', '.dmg'],
}

export function isWindowsInstaller(name) {
  return /-win-x64(?:-unsigned)?\.exe$/i.test(name)
}

export function selectArtifact({ platform, run, attempt, workflow, artifacts }) {
  const target = workflows[platform]
  if (!target) throw new Error(`Unsupported test platform: ${platform}`)
  if (![run, attempt].every(value => /^[1-9]\d*$/.test(value))) throw new Error('Expected positive --run and --attempt numbers')
  const [name, prefix, extension] = target
  if (workflow !== `.github/workflows/${name}.yml`) throw new Error(`Expected ${name}.yml for ${platform}, got ${workflow}`)
  const matches = artifacts.filter(item => item.name.startsWith(prefix) && item.name.endsWith(`-${run}-${attempt}${extension}`))
  if (matches.length !== 1 || matches[0].expired) throw new Error(`Expected one unexpired ${platform} package for ${run}/${attempt}; found ${matches.map(a => a.name).join(', ') || 'none'}`)
  return matches[0]
}

export async function downloadPackage(run, attempt, directory, stage) {
  const api = resource => `repos/${repository}/actions/${resource}`
  const metadata = (...args) => JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8' }))
  const source = metadata(api(`runs/${run}/attempts/${attempt}`))
  const pages = metadata('--paginate', '--slurp', api(`runs/${run}/artifacts?per_page=100`))
  const artifact = selectArtifact({ platform: `${process.platform}-${process.arch}`, run, attempt, workflow: source.path, artifacts: pages.flatMap(page => page.artifacts) })
  console.log(`Using ${artifact.name} (artifact ${artifact.id}, package run ${run}/${attempt})`)
  const output = join(directory, process.platform === 'darwin' ? 'package.dmg' : 'package.zip')
  stage('download artifact')
  const fd = openSync(output, 'wx')
  try {
    execFileSync('gh', ['api', api(`artifacts/${artifact.id}/zip`)], { stdio: ['ignore', fd, 'inherit'], timeout: 600_000 })
  } finally {
    closeSync(fd)
  }
  stage('verify SHA-256')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(output)) hash.update(chunk)
  if (`sha256:${hash.digest('hex')}` !== artifact.digest) throw new Error('Downloaded package digest differs from GitHub artifact metadata')
  return output
}
