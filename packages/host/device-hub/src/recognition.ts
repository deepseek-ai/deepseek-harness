/** Stable directory IDs for recognition sources and the built-in browser profile policy. */
import { createHash } from 'node:crypto'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { DeviceId } from './types.ts'

/** Name advertised by the default browser recognition policy. */
export const browserProfileSource = 'browser-profile'

/**
 * Check the format of a key read from the browser's origin-local profile store.
 * @param evidence - value supplied by an authenticated browser.
 * @returns whether it is an origin-local lowercase UUIDv4.
 */
export function isBrowserProfileKey(evidence: JsonValue): evidence is string {
  return typeof evidence === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(evidence)
}

/**
 * Derive a stable directory UUID without exposing the key used to recognize the device.
 * @param source - registered namespace of the recognizing plugin.
 * @param key - private identifier verified within that namespace.
 * @returns the public UUIDv8 for that source and key.
 */
export function recognizedDeviceId(source: string, key: string): DeviceId {
  const hash = createHash('sha256')
  if (source === browserProfileSource) hash.update('dsh-device-hub/browser-profile\0').update(key)
  else hash.update('dsh-device-hub/recognition\0').update(JSON.stringify([source, key]))
  const digest = hash.digest()
  digest[6] = (digest.readUInt8(6) & 0x0f) | 0x80
  digest[8] = (digest.readUInt8(8) & 0x3f) | 0x80
  const hex = digest.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as DeviceId
}
