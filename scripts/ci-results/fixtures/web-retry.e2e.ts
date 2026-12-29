import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const directory = process.env.RETRY_FIXTURE_DIR
if (!directory) throw new Error('Missing RETRY_FIXTURE_DIR')
const marker = join(directory, 'first')
const second = existsSync(marker)
const scenario = process.env.RETRY_CASE
beforeAll(() => {
  appendFileSync(join(directory, 'workers'), String(process.pid) + '\n')
  if (scenario === 'setup' || (second && scenario === 'retry-setup')) throw new Error('private setup failure')
})
afterAll(() => {
  if (second && scenario === 'retry-cleanup') throw new Error('private cleanup failure')
})

describe('shared page', () => {
  const pageErrors: string[] = []
  afterAll(() => {
    if (second && scenario === 'suite-cleanup') throw new Error('private suite cleanup failure')
  })
  // The last assertion alone would always see an empty page.
  it.skipIf(second && scenario === 'missing-step').each([1])('same title', () => {
    if (scenario === 'permanent' || !second) pageErrors.push('page error')
    if (second && scenario === 'new-failure') throw new Error('additional failure')
  })
  it('same title', scenario === 'opt-out' ? { retry: 0 } : {}, ({ skip }) => {
    if (!second) writeFileSync(marker, String(process.pid))
    if (second && scenario === 'skip') skip()
    if (second) expect(readFileSync(marker, 'utf8')).not.toBe(String(process.pid))
    expect(pageErrors).toEqual([])
  })
  it.skip('disabled', () => {})
})
