/**
 * UUID minting and base64 byte conversion that work in every JavaScript
 * context this repository ships to. `crypto.randomUUID` is a secure-context
 * Web API — a page or worker served over plain HTTP on a LAN address has no
 * such method — while `crypto.getRandomValues` is unrestricted everywhere
 * (browsers, workers, Node ≥ 19). One implementation here replaces
 * per-caller polyfills; the `no-restricted-properties` lint rule points
 * `crypto.randomUUID` callers at this module.
 * @module @deepseek-ai/dsh-util-crypto
 */

/** RFC 9562 UUID string, the shape `crypto.randomUUID` declares. */
export type Uuid = `${string}-${string}-${string}-${string}-${string}`

/** ES2026 `Uint8Array.prototype.toBase64`, which the ES2024 compiler library does not declare. */
interface NativeBase64Encoder {
  toBase64(): string
}

function hasNativeBase64Encoder(data: Uint8Array): data is Uint8Array & NativeBase64Encoder {
  return 'toBase64' in data
}

/**
 * Encode bytes as canonical base64. Uses `Uint8Array.prototype.toBase64` when the runtime provides it, which takes a
 * small fraction of the time on large input, and `btoa` over bounded chunks otherwise; both produce the same text.
 * @param data - Bytes to encode.
 * @returns base64 text.
 */
export function bytesToBase64(data: Uint8Array): string {
  if (hasNativeBase64Encoder(data)) return data.toBase64()
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < data.length; offset += chunk) {
    binary += String.fromCharCode(...data.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

/** ES2026 `Uint8Array.fromBase64`, which the ES2024 compiler library does not declare. */
interface NativeBase64Decoder {
  fromBase64(text: string): Uint8Array<ArrayBuffer>
}

function hasNativeBase64Decoder(
  constructor: Uint8ArrayConstructor,
): constructor is Uint8ArrayConstructor & NativeBase64Decoder {
  return 'fromBase64' in constructor
}

/**
 * Decode base64 text into a new byte array. Uses `Uint8Array.fromBase64` when
 * the runtime provides it and `atob` otherwise; both accept the same
 * forgiving base64 syntax and produce the same bytes.
 * @param text - base64 text.
 * @returns decoded bytes backed by their own `ArrayBuffer`.
 * @throws When `text` is not valid base64.
 */
export function base64ToBytes(text: string): Uint8Array<ArrayBuffer> {
  if (hasNativeBase64Decoder(Uint8Array)) return Uint8Array.fromBase64(text)
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/**
 * Random v4 UUID, minted from `crypto.getRandomValues`.
 * @returns the UUID string.
 */
export function randomUUID(): Uuid {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  // RFC 9562 §5.4: version 4 in the high nibble of byte 6, variant 10 in byte 8.
  const hex = Array.from(bytes, (byte, index) => {
    const pinned = index === 6 ? (byte & 0x0f) | 0x40 : index === 8 ? (byte & 0x3f) | 0x80 : byte
    return pinned.toString(16).padStart(2, '0')
  }).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
