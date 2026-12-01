import { describe, expect, it } from 'vitest'
import * as client from '../src/client/index.ts'
import * as host from '../src/index.ts'

describe('ui-react entries', () => {
  it('exports only the plugin body from each entry', () => {
    expect(Object.keys(client)).toEqual(['apply'])
    expect(Object.keys(host)).toEqual(['apply'])
  })

  it('has Host and Client plugin bodies that take no context and do not throw', () => {
    expect(host.apply).toHaveLength(0)
    expect(client.apply).toHaveLength(0)
    expect(() => { host.apply() }).not.toThrow()
    expect(() => { client.apply() }).not.toThrow()
  })
})
