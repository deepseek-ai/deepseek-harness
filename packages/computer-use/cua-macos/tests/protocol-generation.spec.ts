/** Native admission artifacts follow the model schema without exposing Host-only operations. */
import { readFile } from 'node:fs/promises'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { describe, expect, it } from 'vitest'
import { renderNativeProtocol } from '../native/generate-protocol.ts'
import { Request } from '@deepseek-ai/dsh-cua/protocol'

describe('native protocol generation', () => {
  it('keeps native JSON Schema and Swift admission tables current', async () => {
    const generated = renderNativeProtocol()
    expect(await readFile(new URL('../native/protocol.schema.json', import.meta.url), 'utf8')).toBe(generated.json)
    expect(await readFile(new URL('../native/Sources/CuaNative/NativeProtocol.generated.swift', import.meta.url), 'utf8')).toBe(generated.swift)
  })

  it('admits signed motion with optional system input', () => {
    const validate = new Ajv2020().compile(JSON.parse(renderNativeProtocol().json))
    const params = { appHandle: 'app', windowId: '1', moveBy: true, x: -10, y: 5 }
    const request = { id: 'motion', method: 'mouseMove', params }
    expect(validate(request)).toBe(true)
    for (const useSystemInput of [false, true]) expect(validate({ ...request, params: { ...params, useSystemInput } })).toBe(true)
    for (const conflict of [{ useSystemInput: 'yes' }, { normalized: true }, { x: 1.25 }, { elementId: '0' }]) {
      expect(validate({ ...request, params: { ...params, ...conflict } })).toBe(false)
    }
  })

  it('admits only the bundled app-cast companion on the private protocol', () => {
    const validate = new Ajv2020().compile(JSON.parse(renderNativeProtocol().json))
    const request = { id: 'cast', method: 'startCompanion', params: { kind: 'app-cast', socket: '/tmp/cast.sock' } }
    expect(validate(request)).toBe(true)
    for (const extra of [{ kind: 'other' }, { executable: '/bin/cat' }, { arguments: [] }]) {
      expect(validate({ ...request, params: { ...request.params, ...extra } })).toBe(false)
    }
  })

  it('uses the requesting connection for held-input queries and cleanup', () => {
    const validate = new Ajv2020().compile(JSON.parse(renderNativeProtocol().json))
    for (const method of ['getHeldInputs', 'releaseHeldInputs']) {
      expect(validate({ id: 'held', method, params: {} })).toBe(true)
      expect(validate({ id: 'foreign', method, params: { taskId: 'other' } })).toBe(false)
    }
  })

  it('resolves recursive JSON arguments in the complete native request schema', () => {
    const validate = new Ajv2020().compile(JSON.parse(renderNativeProtocol().json))
    const target = { appHandle: 'app', snapshotId: 'snapshot', elementId: '0' }
    const value = { values: [null, { nested: [false, 7] }] }
    expect(validate({ id: 'value', method: 'setValue', params: { ...target, value } })).toBe(true)
    expect(validate({ id: 'action', method: 'performAction', params: { ...target, action: 'AXTextArea.AXValue.Set', argument: value } })).toBe(true)
    expect(validate({ id: 'invalid', method: 'setValue', params: target })).toBe(false)
  })

  it.each(['', null, ' \t\n', 'Editor'])('admits strings and null as native application queries: %j', (query) => {
    const validate = new Ajv2020().compile(JSON.parse(renderNativeProtocol().json))
    expect(validate({ id: 'all-apps', method: 'findApps', params: { query, maxAppMatches: 1 } })).toBe(true)
  })

  it('admits shared pointer modifier names for native input validation', () => {
    const validate = new Ajv2020().compile(JSON.parse(renderNativeProtocol().json))
    const requests = [
      { method: 'click', params: { appHandle: 'app', snapshotId: 'snapshot', elementId: '0' } },
      { method: 'click', params: { appHandle: 'app', windowId: '1', x: 1, y: 2 } },
      { method: 'drag', params: { appHandle: 'app', windowId: '1', fromX: 1, fromY: 2, toX: 3, toY: 4, durationMs: 100, steps: 2 } },
    ]
    for (const { method, params } of requests) {
      for (const modifier of ['command', 'control', 'ctrl', 'option', 'alt', 'shift', 'win', 'fn']) {
        expect(validate({ id: 'modifiers', method, params: { ...params, modifiers: [modifier] } })).toBe(true)
      }
      for (const modifier of ['unknown', 7]) {
        expect(validate({ id: 'modifiers', method, params: { ...params, modifiers: [modifier] } })).toBe(false)
      }
    }
  })

  it('admits an action schema request with only an action name', () => {
    const validate = new Ajv2020().compile(JSON.parse(renderNativeProtocol().json))
    expect(validate({ id: 'schema', method: 'getActionSchema', params: { action: 'AXPress' } })).toBe(true)
    const invalid = [
      {}, { action: '' }, { action: 7 }, { action: 'AXPress', appHandle: 'app' },
      { action: 'AXPress', windowId: '1' }, { action: 'AXPress', snapshotId: 'snapshot' },
      { action: 'AXPress', elementId: '0' },
    ]
    for (const params of invalid) {
      expect(validate({ id: 'schema', method: 'getActionSchema', params })).toBe(false)
    }
  })

  it('enforces macOS tree budgets at native admission', () => {
    const validate = new Ajv2020().compile(JSON.parse(renderNativeProtocol().json))
    const read = (maxElements: number, maxDepth: number) => ({
      id: 'tree', method: 'getState', params: { appHandle: 'app', maxElements, maxDepth },
    })
    expect(validate(read(100000, 512))).toBe(true)
    expect(validate(read(100001, 512))).toBe(false)
    expect(validate(read(100000, 513))).toBe(false)
  })

  it('rejects a key array at both model and native pressKey admission', () => {
    const request = { method: 'pressKey', params: { appHandle: 'app', key: ['w', 'd'] } }
    expect(Request.safeParse(request).success).toBe(false)
    const validate = new Ajv2020().compile(JSON.parse(renderNativeProtocol().json))
    expect(validate({ id: 'shortcut', ...request })).toBe(false)
  })

  it.each([
    { method: 'drag', params: { appHandle: 'app', windowId: '1', fromX: 1, fromY: 1, toX: 2, toY: 2, steps: 1 } },
    { method: 'paste', params: { appHandle: 'app', text: 'text', maxClipboardBytes: 1024 } },
    { method: 'paste', params: { appHandle: 'app', text: 'text', pasteReadTimeoutMs: 1000 } },
    { method: 'mouseMove', params: { appHandle: 'app', windowId: '1', x: 0, y: 0, allowSystemPointer: true } },
    { method: 'findApps', params: { query: 'Editor', maxAppMatches: 1 } },
    { method: 'getHeldInputs', params: {} },
    { method: 'releaseHeldInputs', params: {} },
    { method: 'takeWindowActivity', params: {} },
    { method: 'startCompanion', params: { kind: 'app-cast', socket: '/tmp/cast.sock' } },
    { method: 'applicationIcons', params: { paths: ['/Applications/Fixture.app'] } },
    { method: 'permissionStatus', params: {} },
    { method: 'requestPermission', params: { permission: 'accessibility' } },
    { method: 'openPermissionSettings', params: { permission: 'screenRecording' } },
  ])('rejects Host-only request data at model admission: $method', (request) => {
    expect(Request.safeParse(request).success).toBe(false)
  })
})
