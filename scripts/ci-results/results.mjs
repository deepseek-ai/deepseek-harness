/**
 * Writes CI results: one JSON document per test process or gate run.
 *
 * DSH_CI_RESULTS_DIR selects the directory, and a relative value resolves against RUNNER_TEMP. Nothing is
 * written while it is unset. In GitHub Actions the directory must resolve inside RUNNER_TEMP. A failed write
 * warns and never throws, so recording cannot change a test result.
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
/** Resolve symbolic links in existing ancestors and append the parts that do not exist yet. */
function canonical(target) {
  let current = resolve(target)
  const missing = []
  for (;;) {
    try {
      const real = realpathSync(current)
      return missing.length === 0 ? real : join(real, ...missing.reverse())
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
      const parent = dirname(current)
      if (parent === current) return resolve(target)
      missing.push(basename(current))
      current = parent
    }
  }
}

function within(parent, child) {
  const path = relative(parent, child)
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

/**
 * Locate the directory that receives result documents.
 * @returns the absolute directory, or undefined while DSH_CI_RESULTS_DIR is unset or, in GitHub Actions,
 * resolves outside RUNNER_TEMP.
 */
export function resultsDirectory() {
  const directory = process.env.DSH_CI_RESULTS_DIR
  if (!directory) return undefined
  const base = process.env.RUNNER_TEMP || tmpdir()
  if (process.env.GITHUB_ACTIONS !== 'true') return resolve(base, directory)
  let target
  try {
    target = canonical(resolve(base, directory))
  } catch (_unresolvable) {
    // An unresolvable path is outside RUNNER_TEMP for this purpose; the warning below states the result.
  }
  if (target !== undefined && within(canonical(base), target)) return target
  console.warn('ci-results: DSH_CI_RESULTS_DIR must resolve inside RUNNER_TEMP in CI; results are disabled.')
  return undefined
}

export function repositoryFile(file) {
  const path = relative(root, file)
  return path.startsWith('..') || isAbsolute(path) ? null : path.split(sep).join('/')
}

export function openResults(kind, identity = {}) {
  const directory = resultsDirectory()
  if (directory === undefined) return undefined
  const file = join(directory, `${kind}-${process.pid}-${randomBytes(4).toString('hex')}.json`)
  const head = { kind, ...identity, startedAt: new Date().toISOString() }
  const write = (build) => {
    try {
      const text = JSON.stringify({ ...head, updatedAt: new Date().toISOString(), ...build() })
      mkdirSync(directory, { recursive: true })
      writeFileSync(`${file}.tmp`, text)
      renameSync(`${file}.tmp`, file)
      return true
    } catch (error) {
      console.warn(`ci-results: a ${kind} document was not written (${error.code ?? error.name})`)
      return false
    }
  }
  if (!write(() => ({ outcome: 'started' }))) return undefined
  return (build) => { write(build) }
}
