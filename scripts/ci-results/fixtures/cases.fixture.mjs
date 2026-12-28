import test, { describe, it } from 'node:test'

test('passes', () => {})
test('fails', () => { throw new Error('failure') })
test('todo', { todo: true }, () => { throw new Error('expected failure') })
test('skipped', { skip: true }, () => {})
describe('suite', () => {
  it('passes', () => {})
  it('fails', () => { throw new Error('failure') })
})
test('parent whose own code fails', async (t) => {
  await t.test('child', () => {})
  throw new Error('failure')
})
