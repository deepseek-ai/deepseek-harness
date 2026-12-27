import { afterAll, beforeAll, describe, it } from 'vitest'

describe('outer', () => {
  describe('cleanup fails', () => {
    it('passes', () => {})
    afterAll(() => { throw new Error('cleanup') })
  })
  describe('setup fails', () => {
    beforeAll(() => { throw new Error('setup') })
    it('never runs', () => {})
  })
})
