/** Prompt-to-first-model-request latency of new conversations through the built dsh sdk profile. */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import { CONVERSATIONS, WORKER_DEADLINE_MS } from './first-request.constants.ts'

/** Milliseconds from each prompt's submission to the model receiving its first request, in conversation order. */
export interface FirstRequestReport {
  readonly promptToRequestMs: readonly number[]
}

function now(): number {
  return performance.timeOrigin + performance.now()
}

async function run(root: string): Promise<FirstRequestReport> {
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  await mkdir(cwd, { recursive: true })
  await mkdir(home, { recursive: true })
  const patch = join(root, 'profile.patch.yml')
  await writeFile(patch, [
    '- id: llm-deepseek', '  disabled: true',
    '- insert:',
    '    - id: benchmark-model', '      name: ' + JSON.stringify(join(import.meta.dirname, 'request-clock.js')),
    '',
  ].join('\n'))
  const harness = new DeepSeekHarness({
    dshBin: join(import.meta.dirname, '..', '..', '..', 'apps', 'cli', 'lib', 'bin.js'),
    profile: 'sdk', dshHome: home, processCwd: cwd, cwd,
    provider: 'bench', model: 'bench', patches: [patch],
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, DSH_AGENTS_HOME: join(home, 'agents') },
    initializeTimeoutMs: 30_000, requestTimeoutMs: 30_000,
  })
  let closing: Promise<void> | undefined
  const close = (): Promise<void> => closing ??= harness.close()
  let expired = false
  const deadline = setTimeout(() => {
    expired = true
    // The awaited finally close below reports shutdown failures; this only ends the pending SDK calls.
    void close().catch(() => undefined)
  }, WORKER_DEADLINE_MS)
  try {
    await harness.start()
    const promptToRequestMs: number[] = []
    for (let conversation = 0; conversation < CONVERSATIONS; conversation++) {
      const submitted = now()
      // Without a session id, each run opens a new conversation.
      const result = await harness.run('Synthetic prompt ' + String(conversation))
      // A turn that fails before its first message resolves normally with an empty reply; `Number('')` is 0.
      const arrived = result.finalResponse.trim() === '' ? Number.NaN : Number(result.finalResponse)
      if (!Number.isFinite(arrived)) throw new Error('the conversation did not reach the benchmark model: ' + JSON.stringify(result.finalResponse))
      promptToRequestMs.push(arrived - submitted)
    }
    return { promptToRequestMs }
  } catch (error) {
    if (expired) throw new Error(`first-request worker passed its ${String(WORKER_DEADLINE_MS)} ms deadline`, { cause: error })
    throw error
  } finally {
    clearTimeout(deadline)
    await close()
  }
}

assertBuiltBenchmarkRuntime(import.meta.url, { '@deepseek-ai/dsh-sdk-client': import.meta.resolve('@deepseek-ai/dsh-sdk-client') })
const [root] = process.argv.slice(2)
if (root === undefined) throw new Error('usage: first-request.worker.js <root>')
process.stdout.write(JSON.stringify(await run(root)) + '\n')
