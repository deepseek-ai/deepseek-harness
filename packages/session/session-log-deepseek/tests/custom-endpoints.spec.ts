import { expect, it } from 'vitest'
import { parseCustomEndpoints } from '../src/custom-endpoints.ts'

it('normalizes exact DNS names and IP literals like a parsed request URL', () => {
  expect([...parseCustomEndpoints(' LOCALHOST ;BÜCHER.test.;[0:0::1];;127.0.0.1;localhost;')])
    .toEqual(['localhost', 'xn--bcher-kva.test', '[::1]', '127.0.0.1'])
})

it.each([
  '*', '*.example.com', 'https://example.com', 'user@example.com', 'example.com/path', 'example.com:8080',
  '[::1]/path', '::1', '.', 'two..labels', '0', '1', '127.1', 'a'.repeat(64), Array(6).fill('a'.repeat(50)).join('.'),
])('rejects an invalid entry at its position in the list (%s)', (value) => {
  expect(() => parseCustomEndpoints(`example.test;;example.test;${value}`))
    .toThrow('DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS entry 4 must be a bare hostname or IP address')
})
