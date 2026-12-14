/** Convert arbitrary live values into a bounded JSON-safe display tree. */

const MAX_DEPTH = 4
const MAX_ENTRIES = 50
const MAX_ARRAY_ENTRIES = 100

function inspectString(value: unknown): string {
  if (typeof value === 'function') {
    const named = value as { readonly name?: unknown }
    return typeof named.name === 'string' && named.name !== '' ? `ƒ ${named.name}` : 'ƒ'
  }
  if (typeof value === 'symbol') return String(value)
  if (typeof value === 'bigint') return `${value}n`
  if (typeof Node !== 'undefined' && value instanceof Node) {
    if (value instanceof Element) return `<${value.tagName.toLowerCase()}>`
    return value.nodeName
  }
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Error) return `${value.name}: ${value.message}`
  if (value instanceof RegExp) return String(value)
  if (value instanceof Map) return `Map(${value.size})`
  if (value instanceof Set) return `Set(${value.size})`
  if (value instanceof Promise) return 'Promise'
  if (value instanceof WeakMap) return 'WeakMap'
  if (value instanceof WeakSet) return 'WeakSet'
  return Object.prototype.toString.call(value)
}

function inspectObject(
  value: object,
  depth: number,
  ancestors: Set<object>,
): Record<string, unknown> {
  const output: Record<string, unknown> = {}
  const keys = Object.keys(value)
  const limit = Math.min(keys.length, MAX_ENTRIES)
  for (let index = 0; index < limit; index += 1) {
    const key = keys[index]
    if (key === undefined) continue
    try {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (descriptor === undefined) continue
      const item = 'value' in descriptor
        ? inspectValue(descriptor.value, depth + 1, ancestors)
        : '[Getter]'
      Object.defineProperty(output, key, { value: item, enumerable: true, configurable: true, writable: true })
    } catch (error) {
      Object.defineProperty(output, key, {
        value: `[Unreadable: ${error instanceof Error ? error.message : String(error)}]`,
        enumerable: true,
        configurable: true,
        writable: true,
      })
    }
  }
  if (keys.length > limit) {
    Object.defineProperty(output, '…', {
      value: `${keys.length - limit} more`,
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  return output
}

function inspectValue(value: unknown, depth: number, ancestors: Set<object>): unknown {
  if (value === null) return null
  const type = typeof value
  if (type === 'string' || type === 'number' || type === 'boolean' || type === 'undefined') return value
  if (
    type === 'function' || type === 'symbol' || type === 'bigint'
    || value instanceof Date || value instanceof Error || value instanceof RegExp
    || value instanceof Map || value instanceof Set || value instanceof Promise
    || value instanceof WeakMap || value instanceof WeakSet
    || (typeof Node !== 'undefined' && value instanceof Node)
  ) {
    return inspectString(value)
  }
  if (typeof value !== 'object') return inspectString(value)
  if (ancestors.has(value)) return '[Circular]'
  if (depth >= MAX_DEPTH) return Array.isArray(value) ? `[Array(${value.length})]` : '[Object]'
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      const output: unknown[] = []
      const limit = Math.min(value.length, MAX_ARRAY_ENTRIES)
      for (let index = 0; index < limit; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, index)
        output.push(descriptor !== undefined && 'value' in descriptor
          ? inspectValue(descriptor.value, depth + 1, ancestors)
          : undefined)
      }
      if (value.length > limit) output.push(`… ${String(value.length - limit)} more`)
      return output
    }
    return inspectObject(value, depth, ancestors)
  } finally {
    ancestors.delete(value)
  }
}

/**
 * Convert one props object into a bounded display object for JsonTree.
 * @param value - Live props or inject object.
 * @returns JSON-safe object with circular and non-JSON values summarized.
 */
export function inspectProps(value: Readonly<object>): Record<string, unknown> {
  return inspectObject(value, 0, new Set())
}
