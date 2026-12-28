/**
 * Web tests can share a browser, a session and console assertions across a file.
 * Replay the original project slice in a fresh worker, including the earlier steps.
 */
import { createVitest, parseCLI, type Reporter, type TestCase, type TestModule, type TestRunEndReason } from 'vitest/node'
import CiVitestReporter from './ci-results/vitest-reporter.ts'

const { filter, options } = parseCLI(['vitest', 'run', ...process.argv.slice(2)])
const results = new CiVitestReporter({ scope: 'web' })
let first: readonly TestModule[] | undefined
let initialOutcome: TestRunEndReason | undefined
let retryPassed = false

function canReplay(module: TestModule): boolean {
  if (module.ok() || !module.moduleId.endsWith('.e2e.ts') || module.errors().length
    || [...module.children.allSuites()].some(suite => suite.errors().length)) return false
  const tests = [...module.children.allTests()]
  // Replaying a file would also re-execute successful opt-outs and expected failures.
  return tests.some(test => test.result().state === 'failed')
    && tests.every(test => !test.options.fails && test.options.retry === undefined)
}

function executed(module: TestModule): Map<string, TestCase> {
  const tests = new Map<string, TestCase>()
  for (const test of module.children.allTests()) {
    const state = test.result().state
    if (state === 'passed' || state === 'failed') tests.set(test.id, test)
  }
  return tests
}

const reporter: Reporter = {
  onInit() { results.onInit() },
  onTestRunEnd(modules, errors, outcome) {
    if (!first) {
      initialOutcome = outcome
      first = modules
      results.onTestRunEnd(modules, errors, outcome)
      return
    }

    const cases = new Map<string, TestCase>()
    const reruns = new Map(modules.map(module => [module.id, module]))
    for (const original of first) {
      if (original.ok()) continue
      const rerun = reruns.get(original.id)
      if (!rerun) {
        // A failure in another file (including a snapshot or an opt-out) still blocks the job.
        if (outcome === 'passed') outcome = 'failed'
        continue
      }
      const before = executed(original)
      const after = executed(rerun)
      // The ID identifies the project, file and ordinal. A missing step, even a previously
      // successful one, can turn a final console check into an assertion on an empty page.
      const complete = before.size === after.size
        && [...before].every(([id, test]) => after.get(id)?.fullName === test.fullName)
      if (!complete) {
        console.error('Web replay did not execute the same steps in %s. Keeping the original failure.', original.relativeModuleId)
        if (outcome === 'passed') outcome = 'failed'
      }
      for (const [id, test] of after) {
        if (complete || (test.result().state === 'failed' && before.get(id)?.fullName === test.fullName)) cases.set(id, test)
      }
    }
    retryPassed = outcome === 'passed' && errors.length === 0
    results.onTestRunEnd(first, errors, outcome, { cases, modules })
  },
}

async function run(): Promise<void> {
  process.env.TEST = 'true'
  process.env.VITEST = 'true'
  process.env.NODE_ENV ??= 'test'
  const vitest = await createVitest('test', {
    ...options, watch: false, isolate: true, includeTaskLocation: true,
    reporters: ['default', ...process.env.GITHUB_ACTIONS === 'true' ? ['github-actions'] : [], reporter],
  })
  try {
    const initial = await vitest.start(filter)
    if (initialOutcome !== 'failed' || process.exitCode !== 1 || initial.unhandledErrors.length || !first) return
    const specs = first.filter(canReplay).map(module => module.toTestSpecification())
    if (!specs.length) return
    // These files already belong to this shard. Each project reapplies its own slice.
    delete vitest.config.shard
    console.log('Replaying %d failed web E2E file(s) in fresh workers.', specs.length)
    process.exitCode = 0
    const retry = await vitest.runTestSpecifications(specs)
    if (!retryPassed || retry.unhandledErrors.length) process.exitCode = 1
  } finally {
    await vitest.close()
  }
}

await run()
