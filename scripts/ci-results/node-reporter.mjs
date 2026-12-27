/**
 * `node --test` reporter that records every case as a CI result document and prints nothing.
 *
 * It reads the runner's own events. It runs on Node 20, because the native addon is tested there.
 */
import { openResults, repositoryFile } from './results.mjs'

export default async function* ciNodeReporter(events) {
  const write = openResults('node-test', { node: process.versions.node })
  const tests = []
  // Files run in parallel, so each keeps its own suite names and last settled nesting.
  const files = new Map()
  for await (const { type, data } of events) {
    const key = data.file ?? data.entryFile ?? ''
    let file = files.get(key)
    if (file === undefined) {
      file = { names: [], depth: 0 }
      files.set(key, file)
    }
    if (type === 'test:start') file.names.splice(data.nesting, Infinity, data.name)
    if (type !== 'test:pass' && type !== 'test:fail') continue
    // Children settle before their parent. A parent is a case of its own only when its own code failed.
    const isParent = data.nesting < file.depth
    file.depth = data.nesting
    if (isParent && (type === 'test:pass' || data.details.error?.failureType === 'subtestsFailed')) continue
    const result = type === 'test:pass' ? 'passed' : 'failed'
    tests.push({
      file: data.file ? repositoryFile(data.file) : null,
      name: [...file.names.slice(0, data.nesting), data.name].join(' > '),
      line: data.line ?? null,
      column: data.column ?? null,
      // A failing `todo` test does not fail the run.
      status: data.skip === undefined && data.todo === undefined ? result : 'skipped',
      durationMs: data.details.duration_ms,
      retryCount: null,
    })
  }
  write?.(() => ({ outcome: tests.some(test => test.status === 'failed') ? 'failed' : 'passed', tests }))
}
