/**
 * Base64 conversion: `base64ToBytes` inverts `bytesToBase64` byte for byte,
 * through the runtime's own `Uint8Array` methods when present and through
 * `atob` and `btoa` otherwise, and rejects invalid text on both paths.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { base64ToBytes, bytesToBase64 } from '../src/index.ts'

const nativeFromBase64 = Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64')
const nativeToBase64 = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'toBase64')

const SAMPLES = [
  new Uint8Array(),
  new Uint8Array([0, 127, 128, 255]),
  Uint8Array.from({ length: 256 }, (_, index) => index),
  new Uint8Array(0x8001).fill(65),
]

const INVALID = ['%%%%', 'A', 'AA=', 'AA==AA==']

function hideNativeDecoder(): void {
  Reflect.deleteProperty(Uint8Array, 'fromBase64')
}

function hideNativeEncoder(): void {
  Reflect.deleteProperty(Uint8Array.prototype, 'toBase64')
}

afterEach(() => {
  hideNativeDecoder()
  if (nativeFromBase64 !== undefined) Object.defineProperty(Uint8Array, 'fromBase64', nativeFromBase64)
  hideNativeEncoder()
  if (nativeToBase64 !== undefined) Object.defineProperty(Uint8Array.prototype, 'toBase64', nativeToBase64)
})

describe('bytesToBase64', () => {
  it('encodes through btoa, also across chunks, when the runtime lacks Uint8Array.prototype.toBase64', () => {
    hideNativeEncoder()
    for (const sample of SAMPLES) expect(bytesToBase64(sample)).toBe(Buffer.from(sample).toString('base64'))
  })

  it('returns the runtime toBase64 result when present', () => {
    const toBase64 = vi.fn(() => 'AQI=')
    Object.defineProperty(Uint8Array.prototype, 'toBase64', { configurable: true, writable: true, value: toBase64 })
    const data = Uint8Array.of(1, 2)
    expect(bytesToBase64(data)).toBe('AQI=')
    expect(toBase64.mock.contexts).toEqual([data])
  })

  it.runIf(nativeToBase64 !== undefined)('matches the native encoder', () => {
    const native = SAMPLES.map(sample => bytesToBase64(sample))
    hideNativeEncoder()
    expect(SAMPLES.map(sample => bytesToBase64(sample))).toEqual(native)
  })
})

describe('base64ToBytes', () => {
  it('decodes through atob into exactly sized bytes when the runtime lacks Uint8Array.fromBase64', () => {
    hideNativeDecoder()
    for (const sample of SAMPLES) {
      const decoded = base64ToBytes(bytesToBase64(sample))
      expect(decoded).toEqual(sample)
      expect(decoded.buffer.byteLength).toBe(sample.length)
    }
  })

  it('rejects invalid base64 through atob', () => {
    hideNativeDecoder()
    for (const text of INVALID) expect(() => base64ToBytes(text), text).toThrow()
  })

  it('returns the runtime Uint8Array.fromBase64 result when present', () => {
    const decoded = Uint8Array.of(1, 2)
    const fromBase64 = vi.fn((_text: string) => decoded)
    Object.defineProperty(Uint8Array, 'fromBase64', { configurable: true, writable: true, value: fromBase64 })
    expect(base64ToBytes('AQI=')).toBe(decoded)
    expect(fromBase64).toHaveBeenCalledExactlyOnceWith('AQI=')
  })

  it.runIf(nativeFromBase64 !== undefined)('matches the native decoder on valid and invalid text', () => {
    const texts = [...SAMPLES.map(sample => bytesToBase64(sample)), 'AH+A/w', ' AH+A\n/w== ']
    const native = texts.map(text => base64ToBytes(text))
    for (const text of INVALID) expect(() => base64ToBytes(text), text).toThrow()
    hideNativeDecoder()
    expect(texts.map(text => base64ToBytes(text))).toEqual(native)
  })
})
