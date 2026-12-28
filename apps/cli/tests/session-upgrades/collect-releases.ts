/** Rebuild the offline reference list from the matching local release tags. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { scenarios } from './scenarios.ts'

function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}

const previous = new Map<string, Set<string>>()
function changes(kind: string, current: Set<string>) {
  assert(current.size, 'Missing release ' + kind)
  const old = previous.get(kind) ?? new Set<string>()
  const changes = [
    ...[...old].filter(name => !current.has(name)).sort().map(name => '-' + name),
    ...[...current].filter(name => !old.has(name)).sort().map(name => '+' + name),
  ]
  previous.set(kind, current)
  return changes.length ? changes : undefined
}

const versions = [...new Set(scenarios.map(scenario => scenario.version))]
  .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
const rows = versions.map((version) => {
  const tag = 'dsh-v' + version
  const show = (file: string) => git('show', tag + ':' + file)
  const tree = git('ls-tree', '-r', '--name-only', tag, '--', 'packages/bundle', 'packages/preset', 'apps/cli/config')
  const tools = new Set([...show('docs/tool-catalog.md').matchAll(/^### `([^`]+)`/gm)].map(match => match[1]!))
  const declarations = show('packages/core/session/src/known-event-types.ts').split('])')[0]!
  const events = new Set([...declarations.matchAll(/^  '([^']+)',/gm)].map(match => match[1]!))
  const presets = new Set<string>()
  const profiles = new Set<string>()
  for (const file of tree.split('\n')) {
    const preset = file.match(/^(?:apps\/cli\/config\/agent-presets|packages\/preset\/agent-presets\/presets)\/([^/]+)\/preset\.yml$/)
      ?? file.match(/^packages\/bundle\/(?:web-app|sdk-preset)\/presets\/([^/]+)\.patch\.yml$/)
    if (preset) presets.add(preset[1]!)
    const bundle = file.match(/^packages\/bundle\/([^/]+)\/cordis\.patch\.yml$/)?.[1]
    if (bundle && bundle !== 'base') profiles.add(bundle.replace(/-app$/, ''))
  }
  return JSON.stringify({
    version, tools: changes('tools', tools), events: changes('events', events),
    profiles: changes('profiles', profiles), presets: changes('presets', presets),
  })
})
const output = '[\n  ' + rows.join(',\n  ') + '\n]\n'
const { values } = parseArgs({ options: { check: { type: 'boolean' } } })
if (values.check) {
  assert.equal(readFileSync(new URL('releases.json', import.meta.url), 'utf8'), output, 'Release inventory differs from its tags')
} else {
  process.stdout.write(output)
}
