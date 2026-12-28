import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const directory = process.env.RETRY_FIXTURE_DIR
if (!directory) throw new Error('Missing RETRY_FIXTURE_DIR')

if (process.env.RETRY_CASE === 'expected') {
  it.fails('expected failure', () => { expect.fail('deliberate failure') })
} else {
  it('explicit opt-out', { retry: 0 }, () => {})
}
it('independent failure', () => {
  appendFileSync(join(directory, 'excluded'), 'attempt\n')
  expect.fail('private excluded failure')
})
