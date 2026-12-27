/**
 * Packs one job's result documents into a single JSON file for upload.
 *
 * Only regular documents written by this job are read: a document that cannot be parsed is skipped with a
 * warning, and a symbolic link in place of an input, the output directory, or the output file is refused.
 * Case names lose host paths and terminal control characters, which tests can embed through parameters.
 */
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { resultsDirectory } from './results.mjs'

const MAX_NAME_LENGTH = 512
const env = process.env

// Longer paths go first, so the checkout is replaced before the home directory that contains it.
const hostPaths = [process.cwd(), env.RUNNER_TEMP, homedir(), tmpdir()]
  .filter(path => path !== undefined && path.length > 1)
  .flatMap(path => [path, path.replaceAll('\\', '/'), path.replaceAll('\\', '\\\\')])
  .sort((left, right) => right.length - left.length)

function cleanName(name) {
  const text = hostPaths.reduce((value, path) => value.replaceAll(path, '[path]'), stripVTControlCharacters(name))
  return Array.from(text.replace(/[\s\x00-\x1F\x7F-\x9F]+/g, ' ').trim()).slice(0, MAX_NAME_LENGTH).join('')
}

function reduce(document) {
  if (typeof document !== 'object' || document === null || Array.isArray(document)) throw new Error('a result document must be an object')
  const { tests, ...run } = document
  if (tests === undefined) return document
  const counts = { passed: 0, failed: 0, skipped: 0 }
  for (const test of tests) counts[test.status === 'pending' ? 'skipped' : test.status] += 1
  return { ...run, counts, tests: tests.map(test => ({ ...test, name: cleanName(test.name) })) }
}

function lstatOrUndefined(path) {
  try {
    return lstatSync(path)
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

function readDocuments(directory) {
  const documents = []
  for (const name of readdirSync(directory).filter(entry => entry.endsWith('.json')).sort()) {
    const stats = lstatOrUndefined(join(directory, name))
    // A symbolic link or a directory in place of a document is not this job's output.
    if (stats === undefined || !stats.isFile()) continue
    try {
      documents.push(reduce(JSON.parse(readFileSync(join(directory, name), 'utf8'))))
    } catch (error) {
      const reason = error instanceof SyntaxError ? 'invalid JSON' : 'unreadable document'
      console.warn(`ci-results: skipped ${name} (${reason})`)
    }
  }
  return documents
}

const directory = resultsDirectory()
const documents = directory !== undefined && existsSync(directory) ? readDocuments(directory) : []
if (documents.length > 0) {
  const packedDirectory = join(directory, 'packed')
  const file = join(packedDirectory, 'ci-results.json')
  const packedState = lstatOrUndefined(packedDirectory)
  const fileState = lstatOrUndefined(file)
  if ((packedState !== undefined && !packedState.isDirectory()) || (fileState !== undefined && !fileState.isFile())) {
    console.warn('ci-results: the packed output path is not a regular directory and file; skipping upload.')
  } else {
    mkdirSync(packedDirectory, { recursive: true })
    const temporary = `${file}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(temporary, JSON.stringify({
      schemaVersion: 1,
      repository: env.GITHUB_REPOSITORY,
      workflow: env.GITHUB_WORKFLOW,
      runId: env.GITHUB_RUN_ID,
      runAttempt: Number(env.GITHUB_RUN_ATTEMPT),
      job: env.GITHUB_JOB,
      jobIndex: Number(env.DSH_CI_RESULTS_JOB_INDEX),
      headSha: env.GITHUB_SHA,
      ref: env.GITHUB_REF,
      runner: { os: env.RUNNER_OS, arch: env.RUNNER_ARCH },
      createdAt: new Date().toISOString(),
      documents,
    }) + '\n', { flag: 'wx' })
    renameSync(temporary, file)
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `file=${file}\n`)
  }
}
