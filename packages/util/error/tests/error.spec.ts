import { describe, expect, it } from 'vitest'
import { HarnessError, errorMessage } from '../src/index.ts'

class SampleError extends HarnessError {}

describe('HarnessError', () => {
  it('carries a code, a cause, and the constructing class name', () => {
    const cause = new Error('underlying failure')
    const error = new SampleError('operation failed', 'SAMPLE_FAILED', { cause })

    expect(error).toBeInstanceOf(Error)
    expect(error).toBeInstanceOf(HarnessError)
    expect(error).toMatchObject({ name: 'SampleError', code: 'SAMPLE_FAILED', message: 'operation failed', cause })
  })

  it('names a direct instance HarnessError', () => {
    expect(new HarnessError('failed', 'FAILED').name).toBe('HarnessError')
  })
})

describe('errorMessage', () => {
  it('reads the message of an Error or a subclass', () => {
    expect(errorMessage(new Error('disk full'))).toBe('disk full')
    expect(errorMessage(new SampleError('quota reached', 'QUOTA'))).toBe('quota reached')
  })

  it('reads a string message off a non-Error object', () => {
    expect(errorMessage({ message: 'denied', code: 'EACCES' })).toBe('denied')
  })

  it.each([
    ['an abort reason object', { kind: 'user' }, '{"kind":"user"}'],
    ['an array', ['a', 1], '["a",1]'],
    ['a number', 42, '42'],
    ['a string', 'timed out', 'timed out'],
    ['undefined', undefined, 'undefined'],
    ['null', null, 'null'],
    ['a boolean', false, 'false'],
  ])('renders %s readably', (_label, value, expected) => {
    expect(errorMessage(value)).toBe(expected)
  })

  it('renders a non-string message property as data instead of as the message', () => {
    expect(errorMessage({ message: 42 })).toBe('{"message":42}')
  })

  it('names an object that has no JSON text instead of printing [object Object]', () => {
    expect(errorMessage({ toJSON() { return undefined } })).toBe('<unrepresentable thrown value>')
  })

  it('names an object JSON cannot represent and keeps primitive coercion', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(errorMessage(cyclic)).toBe('<unrepresentable thrown value>')
    expect(errorMessage(1n)).toBe('1')
  })

  it('stays total for a value whose message, JSON text, and coercion all throw', () => {
    const hostile = new Proxy({}, {
      getPrototypeOf() { throw new Error('trap') },
      has() { throw new Error('trap') },
      get() { throw new Error('trap') },
      ownKeys() { throw new Error('trap') },
    })
    expect(errorMessage(hostile)).toBe('<unprintable thrown value>')
  })
})
