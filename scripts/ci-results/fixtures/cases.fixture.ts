import { describe, expect, it } from 'vitest'

let runs = 0

describe('suite', () => {
  it('passes', () => { expect(1).toBe(1) })
  it('fails', () => { expect(1).toBe(2) })
  it('recovers', { retry: 1 }, () => { expect(++runs).toBe(2) })
  it.skip('skipped', () => {})
  it('measures', ({ task }) => {
    task.meta.measurements = [{ kind: 'time', benchmark: 'fixture', measures: 'work', affects: 'nothing', metric: 'openMs', ms: 900, ioShare: 0, budgetMs: 550 }]
    // A runner started by this worker would inherit the variable.
    expect(process.env.DSH_CI_RESULTS_DIR).toBeUndefined()
  })
})
