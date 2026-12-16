/** Native artifact generation rejects unsupported declarations instead of emitting permissive admission data. */
import type { JSONSchema } from 'zod/v4/core'
import { afterEach, expect, it, vi } from 'vitest'
import { nativeProtocol } from '../src/native-schema.ts'
import { NativeOnlyOperations, Request } from '../src/protocol.ts'

const replacements = vi.hoisted(() => ({ values: new Map<number, JSONSchema.JSONSchema>(), calls: 0 }))
vi.mock('zod', async (original) => {
  const module = await original<typeof import('zod')>()
  return { ...module, z: { ...module.z, toJSONSchema: (...args: Parameters<typeof module.z.toJSONSchema>) =>
    replacements.values.get(replacements.calls++) ?? module.z.toJSONSchema(...args) } }
})
afterEach(() => { replacements.calls = 0; replacements.values.clear() })

it.each([
  [{ properties: { method: false } }, 'object schema'],
  [{ properties: { method: { const: 1 } } }, 'string literal'],
  [{ properties: { method: { const: 'getState' }, params: { type: 'string' } } }, 'object parameters'],
] satisfies Array<[JSONSchema.JSONSchema, string]>)('rejects an unsupported native declaration %j', (schema, message) => {
  replacements.values.set(0, schema)
  expect(() => nativeProtocol()).toThrow(message)
})

it('retains optional resource fields and tuple-valued parameters without inventing required fields', () => {
  replacements.values.set(Request.options.findIndex(schema => schema.shape.method.value === 'getState'), { properties: { method: { const: 'getState' }, params: { type: 'object', properties: {
    tuple: { type: 'array', items: [{ type: 'string' }] }, choice: { enum: ['one', 2] },
  } } } })
  replacements.values.set(Request.options.length + NativeOnlyOperations.length,
    { type: 'object', properties: { optionalLimit: { type: 'number' } } })
  const generated = nativeProtocol()
  expect(generated.fields.get('getState')).toContain('tuple')
  expect(generated.enums.get('getState')?.get('choice')).toEqual(new Set(['one']))
})

it('generates opaque string admission for native window targets', () => {
  const index = Request.options.findIndex(schema => schema.shape.method.value === 'screenshot')
  expect(JSON.parse(nativeProtocol().json)).toHaveProperty(
    ['oneOf', index, 'properties', 'params', 'properties', 'windowId'], { type: 'string', minLength: 1 },
  )
})

it('admits only locator fields for default invocation', () => {
  expect(nativeProtocol().fields.get('invoke')).toEqual(new Set(['appHandle', 'snapshotId', 'elementId', 'windowId']))
})

it('admits arbitrary pressKey modifier names without a generated string enum', () => {
  const native = nativeProtocol()
  expect(native.fields.get('pressKey')).toContain('modifiers')
  expect(native.enums.get('pressKey')?.has('modifiers') ?? false).toBe(false)
})

it('admits key events with only an explicit direction enum', () => {
  const native = nativeProtocol()
  expect(native.fields.get('sendKeyEvent')).toEqual(new Set(['appHandle', 'windowId', 'key', 'direction', 'useSystemInput']))
  expect(native.enums.get('sendKeyEvent')?.get('direction')).toEqual(new Set(['down', 'up']))
  expect(native.enums.get('sendKeyEvent')?.has('modifiers') ?? false).toBe(false)
  expect(native.enums.get('sendKeyEvent')?.has('key') ?? false).toBe(false)
})

it('admits mouse-button events with explicit button and direction enums and no coordinates', () => {
  const native = nativeProtocol()
  expect(native.fields.get('toggleMouse')).toEqual(new Set(['appHandle', 'windowId', 'mouseButton', 'direction', 'useSystemInput']))
  expect(native.enums.get('toggleMouse')?.get('mouseButton')).toEqual(new Set(['left', 'right', 'middle']))
  expect(native.enums.get('toggleMouse')?.get('direction')).toEqual(new Set(['down', 'up']))
})

it('admits useSystemInput on exactly the six input methods', () => {
  const native = nativeProtocol()
  const methods = [...native.fields].filter(([, names]) => names.has('useSystemInput')).map(([method]) => method)
  expect(methods.sort()).toEqual(['click', 'drag', 'mouseMove', 'pressKey', 'sendKeyEvent', 'toggleMouse'])
})

it('admits native-only activateOwner and optional windowId on native activate', () => {
  const native = nativeProtocol()
  expect(native.fields.get('activateOwner')).toEqual(new Set(['pid']))
  expect(native.fields.get('activate')).toEqual(new Set(['appHandle', 'windowId']))
})

it('accepts a parameter-free object schema without a properties dictionary', () => {
  replacements.values.set(0, { properties: { method: { const: 'getCapabilities' }, params: { type: 'object' } } })
  expect(nativeProtocol().fields.get('getCapabilities')).toEqual(new Set())
})
