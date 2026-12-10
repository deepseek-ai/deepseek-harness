/** Public JSON carried by Device Hub remote methods. */
import { snapshotJsonValue, type JsonValue } from '@deepseek-ai/dsh-util-values'

/**
 * Detach a value that the Hub's JSON record codec can transmit without dropping properties.
 * @param value - plugin-owned data to publish.
 * @returns a detached snapshot, or undefined if the value cannot be transmitted losslessly.
 */
export function snapshotDeviceJson(value: JsonValue): JsonValue | undefined {
  const snapshot = snapshotJsonValue(value)
  const remaining = [snapshot]
  for (let item = remaining.pop(); item !== undefined; item = remaining.pop()) {
    if (item === null || typeof item !== 'object') continue
    // The remote JSON record decoder omits this own property at every nesting level.
    if (Object.hasOwn(item, '__proto__')) return undefined
    for (const child of Object.values(item)) remaining.push(child)
  }
  return snapshot
}
