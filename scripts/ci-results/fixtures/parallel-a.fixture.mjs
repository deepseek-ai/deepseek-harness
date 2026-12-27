import { describe, it } from 'node:test'

describe('a suite', () => {
  it('a first', async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  it('a second', () => {})
})
it('a top', () => {})
