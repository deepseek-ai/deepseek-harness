// @vitest-environment jsdom
/** Bounded value formatting for occurrence props. */

import { expect, it } from 'vitest'
import { inspectProps } from '../src/client/inspect-value.ts'

it('summarizes non-JSON values, accessors, and cycles without invoking getters', () => {
  const circular: Record<string, unknown> = { name: 'loop' }
  circular['self'] = circular
  let readGetter = false
  const value: Record<string, unknown> = {
    text: 'hello',
    count: 2,
    flag: true,
    missing: undefined,
    big: 4n,
    symbol: Symbol('tag'),
    fn: function namedHook() {},
    date: new Date('2026-01-01T00:00:00.000Z'),
    error: new Error('broken'),
    regexp: /a+/,
    map: new Map([['a', 1]]),
    set: new Set([1]),
    promise: Promise.resolve(1),
    element: document.createElement('button'),
    bytes: Uint8Array.from([1, 2]),
    list: [1, { nested: true }],
    circular,
  }
  Object.defineProperty(value, 'lazy', {
    enumerable: true,
    get: () => {
      readGetter = true
      return 'value'
    },
  })
  Object.defineProperty(value, 'throwing', {
    enumerable: true,
    get: () => { throw new Error('must not read') },
  })
  const inspected = inspectProps(value)
  expect(inspected['text']).toBe('hello')
  expect(inspected['count']).toBe(2)
  expect(inspected['missing']).toBeUndefined()
  expect(inspected['big']).toBe('4n')
  expect(inspected['symbol']).toBe(String(Symbol('tag')))
  expect(inspected['fn']).toBe('ƒ namedHook')
  expect(inspected['date']).toBe('2026-01-01T00:00:00.000Z')
  expect(inspected['error']).toBe('Error: broken')
  expect(inspected['regexp']).toBe('/a+/')
  expect(inspected['map']).toBe('Map(1)')
  expect(inspected['set']).toBe('Set(1)')
  expect(inspected['promise']).toBe('Promise')
  expect(inspected['element']).toBe('<button>')
  expect(inspected['circular']).toEqual({ name: 'loop', self: '[Circular]' })
  expect(inspected['lazy']).toBe('[Getter]')
  expect(inspected['throwing']).toBe('[Getter]')
  expect(readGetter).toBe(false)
})

it('bounds depth, object entries, and array entries', () => {
  const wide = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`k${index}`, index]))
  const long = Array.from({ length: 130 }, (_, index) => index)
  const deep = { a: { b: { c: { d: { e: 1 } } } } }
  const inspected = inspectProps({ wide, long, deep })
  const wideValue = inspected['wide'] as Record<string, unknown>
  expect(Object.keys(wideValue)).toHaveLength(51)
  expect(wideValue['…']).toBe('20 more')
  const longValue = inspected['long'] as unknown[]
  expect(longValue).toHaveLength(101)
  expect(longValue.at(-1)).toBe('… 30 more')
  expect(inspected['deep']).toEqual({ a: { b: { c: '[Object]' } } })
})
