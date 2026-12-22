/** Model-authored operation JSON cannot supply host configuration or bypass retained identities. */
import { expect, it } from 'vitest'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { COMMON_GUIDANCE } from '../src/guidance.ts'
import { CapabilitiesResult, MouseMotionRequest, NativeScreenshotResult, Request, ScreenshotResult, ShowResult, StateResult, SystemInputRequest, WindowsResult } from '../src/protocol.ts'

it('preserves opaque window IDs in requests and results', () => {
  const windowId = 'window-main'
  const request = { method: 'screenshot', params: { appHandle: 'app', windowId } }
  expect(Request.parse(request)).toEqual(request)
  const windows = [{ windowId, appName: 'Fixture', title: 'Window',
    bounds: { x: 0, y: 0, width: 100, height: 80 }, isOnScreen: true, onCurrentSpace: null }]
  expect(WindowsResult.parse(windows)).toEqual(windows)
  const state = { appHandle: 'app', windowId, focusedWindowId: windowId, snapshotId: 'snapshot', tree: '', windows, truncated: false }
  expect(StateResult.parse(state)).toEqual(state)
  for (const truncated of [false, true]) {
    const partial = { ...state, truncated, hasUnreadableElements: true }
    expect(StateResult.parse(partial)).toEqual(partial)
  }
  expect(() => StateResult.parse({ ...state, hasUnreadableElements: 'true' })).toThrow()
  expect(ShowResult.parse({ dispatched: true, foregroundChanged: false, windowId }).windowId).toBe(windowId)
  const nativeImage = { mimeType: 'image/png', data: 'AQ==', pixelWidth: 1, pixelHeight: 1,
    windowId, bounds: windows[0]!.bounds, coordinateSpace: 'window-pixels' }
  expect(NativeScreenshotResult.parse(nativeImage)).toEqual(nativeImage)
  expect(ScreenshotResult.parse({ ...nativeImage, coordinateSpace: 'screenshot-pixels' }).windowId).toBe(windowId)
})

it.each([0, -1, 1.5, '1', 2 ** 32])('keeps screenshot pixel dimensions numeric and bounded: %j', (dimension) => {
  const image = { mimeType: 'image/png', data: 'AQ==', pixelWidth: 1, pixelHeight: 1,
    windowId: 'window-main', bounds: { x: 0, y: 0, width: 100, height: 80 }, coordinateSpace: 'window-pixels' }
  expect(NativeScreenshotResult.safeParse({ ...image, pixelWidth: dimension }).success).toBe(false)
  expect(NativeScreenshotResult.safeParse({ ...image, pixelHeight: dimension }).success).toBe(false)
})

it.each(['', null, 'Editor', ' \t\n'])('admits explicit application discovery queries: %j', (query) => {
  const request = { method: 'findApps', params: { query } }
  expect(Request.parse(request)).toEqual(request)
})

it('admits launchApp only for an application handle', () => {
  const request = { method: 'launchApp', params: { appHandle: 'app' } }
  for (const schema of [Request, SystemInputRequest]) {
    expect(schema.parse(request)).toEqual(request)
    for (const params of [{}, { appHandle: '' }, { appHandle: 'app', windowId: '1' }, { selector: 'Editor' }])
      expect(schema.safeParse({ method: 'launchApp', params }).success).toBe(false)
    expect(schema.safeParse({ method: 'launch', params: { appHandle: 'app' } }).success).toBe(false)
  }
})

const rejectedRequests: Array<{ reason: string; request: JsonValue }> = [
  { reason: 'missing application query', request: { method: 'findApps', params: {} } },
  { reason: 'numeric application query', request: { method: 'findApps', params: { query: 7 } } },
  { reason: 'raw process ID instead of a selected app handle', request: { method: 'typeText', params: { pid: 17, text: 'hello' } } },
  { reason: 'unknown native method', request: { method: 'shutdown', params: {} } },
  { reason: 'zero node budget', request: { method: 'getState', params: { appHandle: 'app', maxElements: 0 } } },
  { reason: 'extra tool argument', request: { method: 'listApps', params: {}, helperPath: '/untrusted/helper' } },
  { reason: 'element click without an observed snapshot', request: { method: 'click', params: { appHandle: 'app', elementId: '0' } } },
  { reason: 'numeric element id', request: { method: 'click', params: { appHandle: 'app', snapshotId: 'snapshot', elementId: 0 } } },
  { reason: 'coordinate click without a window', request: { method: 'click', params: { appHandle: 'app', x: 1, y: 2 } } },
  { reason: 'numeric window id', request: { method: 'screenshot', params: { appHandle: 'app', windowId: 7 } } },
  { reason: 'mixed element and coordinate click', request: { method: 'click', params: { appHandle: 'app', snapshotId: 'snapshot', elementId: '0', windowId: '23', x: 1, y: 2 } } },
  { reason: 'non-string pressKey modifier', request: { method: 'pressKey', params: { appHandle: 'app', key: 'a', modifiers: ['command', 7] } } },
  { reason: 'sendKeyEvent modifiers', request: { method: 'sendKeyEvent', params: { appHandle: 'app', key: 'a', direction: 'down', modifiers: [] } } },
  { reason: 'sendKeyEvent without direction', request: { method: 'sendKeyEvent', params: { appHandle: 'app', key: 'a' } } },
  { reason: 'sendKeyEvent invalid direction', request: { method: 'sendKeyEvent', params: { appHandle: 'app', key: 'a', direction: 'press' } } },
  { reason: 'sendKeyEvent empty key', request: { method: 'sendKeyEvent', params: { appHandle: 'app', key: '', direction: 'down' } } },
]

it.each(rejectedRequests)('rejects $reason at operation admission', ({ request }) => {
  expect(Request.safeParse(request).success).toBe(false)
})

it.each([
  { method: 'click', params: { appHandle: 'app', windowId: '1', x: 1, y: 2 } },
  { method: 'drag', params: { appHandle: 'app', windowId: '1', fromX: 1, fromY: 2, toX: 3, toY: 4 } },
])('admits shared pointer modifiers for $method and rejects keyboard-only aliases', ({ method, params }) => {
  const request = (modifiers: string[]) => ({ method, params: { ...params, modifiers } })
  expect(Request.parse(request(['ctrl', 'alt', 'win']))).toEqual(request(['ctrl', 'alt', 'win']))
  for (const name of ['cmd', 'unknown']) expect(Request.safeParse(request([name])).success).toBe(false)
})

it('admits arbitrary provider-defined pressKey modifier names', () => {
  const request = { method: 'pressKey', params: { appHandle: 'app', key: 'PlatformKey', modifiers: ['platform-modifier', 'shift'] } }
  expect(Request.parse(request)).toEqual(request)
})

it('admits arbitrary key names with an explicit key-event direction', () => {
  const request = { method: 'sendKeyEvent', params: { appHandle: 'app', windowId: '23', key: 'Command', direction: 'down' } }
  expect(Request.parse(request)).toEqual(request)
})

it.each(['left', 'right', 'middle'])('admits explicit %s mouse-button events without coordinates', (mouseButton) => {
  for (const schema of [Request, SystemInputRequest]) {
    for (const direction of ['down', 'up']) {
      const request = { method: 'toggleMouse', params: { appHandle: 'app', windowId: '23', mouseButton, direction } }
      expect(schema.parse(request)).toEqual(request)
    }
  }
})

it.each([true, false])('admits the system button option only for capable providers (%s)', (useSystemInput) => {
  const request = { method: 'toggleMouse', params: { appHandle: 'a', windowId: '1', mouseButton: 'left', direction: 'down', useSystemInput } }
  expect(Request.safeParse(request).success).toBe(false)
  expect(SystemInputRequest.parse(request)).toEqual(request)
})

it.each([
  { mouseButton: undefined }, { mouseButton: 'back' },
  { direction: undefined }, { direction: 'press' },
  { appHandle: undefined }, { windowId: undefined },
  { x: 1 }, { y: 2 }, { normalized: true }, { elementId: '0' }, { snapshotId: 'snapshot' },
  { modifiers: [] }, { useSystemInput: 'yes' },
])('rejects invalid mouse-button event parameters %j', (invalid) => {
  const params = { appHandle: 'app', windowId: '23', mouseButton: 'left', direction: 'down', ...invalid }
  for (const schema of [Request, SystemInputRequest]) {
    expect(schema.safeParse({ method: 'toggleMouse', params }).success).toBe(false)
  }
})

it.each([
  { appHandle: 'app', snapshotId: 'snapshot', elementId: '0' },
  { appHandle: 'app', windowId: '23', x: 1, y: 2 },
  { appHandle: 'app', windowId: '23', x: 1, y: 2, normalized: true },
])('validates optional per-press hold duration for %j', (params) => {
  for (const holdMs of [0, 1, 800, 5000, 7000]) {
    const request = { method: 'click', params: { ...params, holdMs } }
    expect(Request.parse(request)).toEqual(request)
  }
  for (const holdMs of [-1, 1.5, Infinity, NaN, '800', null]) {
    expect(Request.safeParse({ method: 'click', params: { ...params, holdMs } }).success).toBe(false)
  }
})

it.each([
  '', 'not base64!', 'AQ', 'AQ===', 'AQ==\n', 'A Q==', 'AQ-_', 'AB==', 'AAF=',
])('rejects noncanonical screenshot base64 %j', (data) => {
  expect(ScreenshotResult.safeParse({
    mimeType: 'image/png', data, pixelWidth: 1, pixelHeight: 1, windowId: '23',
    bounds: { x: 0, y: 0, width: 10, height: 10 }, coordinateSpace: 'screenshot-pixels',
  }).success).toBe(false)
})

it.each([
  { mimeType: 'application/octet-stream' }, { pixelWidth: 0 }, { pixelHeight: -1 },
  { bounds: { x: 0, y: 0, width: 0, height: 10 } }, { coordinateSpace: 'screen-pixels' },
])('retains screenshot metadata validation for %j', (invalid) => {
  expect(ScreenshotResult.safeParse({
    mimeType: 'image/png', data: 'AQ==', pixelWidth: 1, pixelHeight: 1, windowId: '23',
    bounds: { x: 0, y: 0, width: 10, height: 10 }, coordinateSpace: 'screenshot-pixels', ...invalid,
  }).success).toBe(false)
})

it('accepts disclosure options and bounded per-read traversal limits', () => {
  const params = { appHandle: 'app', includeMenus: true, details: false, maxDepth: 513, maxElements: 100001 }
  expect(Request.parse({ method: 'getState', params })).toEqual({ method: 'getState', params })
  expect(Request.safeParse({ method: 'getState', params: { ...params, details: 'all' } }).success).toBe(false)
  expect(Request.safeParse({ method: 'getState', params: { ...params, maxDepth: -1 } }).success).toBe(false)
})

it.each([
  { appHandle: 'app', snapshotId: 'snapshot', elementId: '0' },
  { appHandle: 'app', windowId: '23', x: 1, y: 2 },
])('accepts a mouse move target %j without button input', (params) => {
  expect(Request.parse({ method: 'mouseMove', params })).toEqual({ method: 'mouseMove', params })
  for (const extra of [{ mouseButton: 'left' }, { clickCount: 1 }, { modifiers: ['shift'] }, { useSystemInput: 'yes' }]) {
    expect(Request.safeParse({ method: 'mouseMove', params: { ...params, ...extra } }).success).toBe(false)
  }
})

it.each([
  { appHandle: 'app', elementId: '0' },
  { appHandle: 'app', x: 1, y: 2 },
  { appHandle: 'app', snapshotId: 'snapshot', elementId: '0', windowId: '23', x: 1, y: 2 },
])('rejects incomplete or mixed mouse move targets %j', (params) => {
  expect(Request.safeParse({ method: 'mouseMove', params }).success).toBe(false)
})

it('rejects the retired hover operation name', () => {
  expect(Request.safeParse({ method: 'hover', params: { appHandle: 'app', snapshotId: 'snapshot', elementId: '0' } }).success).toBe(false)
})

it.each(['0', '42.12345', 'runtime:7/child', 'e12'])('admits an opaque element id %j without provider format rules', (elementId) => {
  const params = { appHandle: 'app', snapshotId: 'snapshot', elementId }
  expect(Request.parse({ method: 'click', params })).toEqual({ method: 'click', params })
  expect(Request.safeParse({ method: 'click', params: { ...params, elementId: '' } }).success).toBe(false)
})

it('admits action schema queries with only a nonempty action name', () => {
  const params = { action: 'Transform.Resize' }
  for (const schema of [Request, SystemInputRequest]) {
    expect(schema.parse({ method: 'getActionSchema', params })).toEqual({ method: 'getActionSchema', params })
    for (const invalid of [
      {}, { action: '' }, { action: 1 }, { ...params, appHandle: 'app' },
      { ...params, windowId: '23' }, { ...params, snapshotId: 'snapshot' },
      { ...params, elementId: '0' }, { ...params, argument: null },
    ]) expect(schema.safeParse({ method: 'getActionSchema', params: invalid }).success).toBe(false)
  }
})

it('admits an element action query only with a retained snapshot identity', () => {
  const params = { appHandle: 'app', snapshotId: 'snapshot', elementId: '42.12345' }
  expect(Request.parse({ method: 'listActions', params })).toEqual({ method: 'listActions', params })
  for (const invalid of [
    { appHandle: 'app', elementId: '0' },
    { appHandle: 'app', snapshotId: 'snapshot' },
    { appHandle: 'app', snapshotId: 'snapshot', elementId: '' },
    { appHandle: 'app', snapshotId: 'snapshot', elementId: '0', action: 'AXPress' },
  ]) expect(Request.safeParse({ method: 'listActions', params: invalid }).success).toBe(false)
})

it.each([
  { appHandle: 'app', snapshotId: 'snapshot', elementId: '0', action: 'AXPress' },
  { appHandle: 'app', snapshotId: 'snapshot', elementId: '0', action: 'AXPress', argument: null },
  { appHandle: 'app', snapshotId: 'snapshot', elementId: '0', action: 'AXTextArea.AXValue.Set', argument: 'hello' },
  { appHandle: 'app', snapshotId: 'snapshot', elementId: '0', action: 'AXTextArea.AXSelectedTextRange.Set', argument: { location: 0, length: 3 } },
  { appHandle: 'app', snapshotId: 'snapshot', elementId: '0', action: 'AXWindow.AXPosition.Set', argument: { x: 10, y: 20 } },
])('admits performAction $action with its direct argument', (params) => {
  expect(Request.parse({ method: 'performAction', params })).toEqual({ method: 'performAction', params })
})

it('requires a retained snapshot and a nonempty action for performAction', () => {
  for (const invalid of [
    { appHandle: 'app', snapshotId: 'snapshot', elementId: '0' },
    { appHandle: 'app', snapshotId: 'snapshot', elementId: '0', action: '' },
    { appHandle: 'app', elementId: '0', action: 'AXPress' },
    { appHandle: 'app', snapshotId: 'snapshot', elementId: '0', action: 'AXPress', extra: true },
  ]) expect(Request.safeParse({ method: 'performAction', params: invalid }).success).toBe(false)
})

it('admits default invocation only with retained locator fields', () => {
  const params = { appHandle: 'app', snapshotId: 'snapshot', elementId: '42.12345' }
  expect(Request.parse({ method: 'invoke', params })).toEqual({ method: 'invoke', params })
  for (const invalid of [
    { appHandle: 'app', elementId: '0' },
    { appHandle: 'app', snapshotId: 'snapshot' },
    { appHandle: 'app', snapshotId: 'snapshot', elementId: '' },
    { ...params, action: 'AXPress' },
    { ...params, argument: null },
    { ...params, mouseButton: 'left' },
    { ...params, modifiers: ['shift'] },
  ]) expect(Request.safeParse({ method: 'invoke', params: invalid }).success).toBe(false)
})

it.each([
  'First document', 42, true, ['line'], { x: 10, y: 20 },
])('admits a setValue JSON value %j', (value) => {
  const params = { appHandle: 'app', snapshotId: 'snapshot', elementId: '0', value }
  expect(Request.parse({ method: 'setValue', params })).toEqual({ method: 'setValue', params })
})

it('requires a setValue value and rejects unknown parameters', () => {
  for (const invalid of [
    { appHandle: 'app', snapshotId: 'snapshot', elementId: '0' },
    { appHandle: 'app', elementId: '0', value: 'text' },
    { appHandle: 'app', snapshotId: 'snapshot', elementId: '0', value: 'text', attribute: 'AXValue' },
  ]) expect(Request.safeParse({ method: 'setValue', params: invalid }).success).toBe(false)
})

it('describes signed movement once in both the object API and raw tool', () => {
  const description = 'Use signed 32-bit integers for [dx, dy]. Positive x moves right and positive y moves down. Using moveBy and normalized together is not supported.'
  expect(MouseMotionRequest.shape.params.shape.moveBy.description).toBe(description)
  const move = COMMON_GUIDANCE.split('\n').find(line => line.startsWith('- mouseMove('))
  expect(move).toContain('With moveBy: true, no screenshot or accessibility tree is required. ' + description)
  expect(move?.match(/\[dx, dy\]/g)).toHaveLength(1)
})

it('admits signed motion independently of system input', () => {
  const params = { appHandle: 'a', windowId: '1', moveBy: true, x: -2147483648, y: 2147483647 }
  const request = { method: 'mouseMove', params }
  for (const schema of [Request, SystemInputRequest]) {
    expect(schema.parse(request)).toEqual(request)
    for (const extra of [{ normalized: true }, { relative: true }, { elementId: '0' }, { snapshotId: 's' },
      { moveBy: 'yes' }, { x: -2147483649 }, { y: 2147483648 }, { x: 0.5 }]) {
      expect(schema.safeParse({ ...request, params: { ...params, ...extra } }).success).toBe(false)
    }
  }
  for (const useSystemInput of [true, false]) {
    const routed = { ...request, params: { ...params, useSystemInput } }
    expect(Request.safeParse(routed).success).toBe(false)
    expect(SystemInputRequest.parse(routed)).toEqual(routed)
  }
})

it.each(['click', 'mouseMove', 'scroll', 'drag'])('validates 0–999 integer coordinates for %s', (method) => {
  const params = { appHandle: 'app', windowId: '7', normalized: true,
    ...method === 'drag' ? { fromX: 0, fromY: 0, toX: 999, toY: 999 } : { x: 0, y: 999 },
    ...method === 'scroll' ? { deltaLinesX: 0, deltaLinesY: -1 } : {},
  }
  expect(Request.safeParse({ method, params }).success).toBe(true)
  for (const field of method === 'drag' ? ['fromX', 'fromY', 'toX', 'toY'] : ['x', 'y']) {
    for (const value of [-1, 1000, 0.5]) {
      expect(Request.safeParse({ method, params: { ...params, [field]: value } }).success).toBe(false)
    }
    expect(Request.safeParse({ method, params: { ...params, normalized: false, [field]: 1000 } }).success).toBe(true)
  }
})

it.each([true, false])('requires the reported application-level accessibility capability: %s', (appLevelAccessibility) => {
  const capabilities = {
    platform: 'macos', permissions: { accessibility: true, screenRecording: false }, appLevelAccessibility,
    keyboard: ['app'], sessionLocked: false, methods: [], coordinateSpace: 'screenshot-pixels', browser: false,
  }
  expect(CapabilitiesResult.parse(capabilities)).toEqual({ ...capabilities, systemInput: false })
  const { appLevelAccessibility: _omitted, ...missing } = capabilities
  expect(CapabilitiesResult.safeParse(missing).success).toBe(false)
})

it.each([
  { keyboard: [] },
  { keyboard: ['app'] },
  { keyboard: ['window'] },
  { keyboard: ['app', 'window'] },
  { keyboard: ['app', 'app'] },
] as const)('accepts keyboard scopes $keyboard without adding nonempty or unique constraints', ({ keyboard }) => {
  const capabilities = {
    platform: 'windows', permissions: { accessibility: true, screenRecording: true }, appLevelAccessibility: false,
    keyboard, sessionLocked: false, methods: [], coordinateSpace: 'screenshot-pixels', browser: false,
  }
  expect(CapabilitiesResult.parse(capabilities)).toEqual({ ...capabilities, systemInput: false })
})

it.each([
  { keyboard: ['screen'] },
  { keyboard: ['app', 'screen'] },
  { keyboard: ['App'] },
])('rejects an unsupported keyboard scope in $keyboard', ({ keyboard }) => {
  const capabilities = {
    platform: 'macos', permissions: { accessibility: true, screenRecording: false }, appLevelAccessibility: true,
    keyboard, sessionLocked: false, methods: [], coordinateSpace: 'screenshot-pixels', browser: false,
  }
  expect(CapabilitiesResult.safeParse(capabilities).success).toBe(false)
})

it('requires keyboard scopes', () => {
  const capabilities = {
    platform: 'macos', permissions: { accessibility: true, screenRecording: false }, appLevelAccessibility: true,
    sessionLocked: false, methods: [], coordinateSpace: 'screenshot-pixels', browser: false,
  }
  expect(CapabilitiesResult.safeParse(capabilities).success).toBe(false)
})

it.each<[string, Record<string, number | boolean>]>([
  ['mouseMove', { x: 0, y: 0 }],
  ['drag', { fromX: 1, fromY: 2, toX: 3, toY: 4 }],
  ['drag', { normalized: true, fromX: 1, fromY: 2, toX: 3, toY: 4 }],
])('admits %s system-pointer control only for supporting providers', (method, points) => {
  const target = { appHandle: 'app', windowId: '1', ...points }
  const request = { method, params: { ...target, useSystemInput: true } }
  expect(Request.safeParse(request).success).toBe(false)
  expect(SystemInputRequest.safeParse(request).success).toBe(true)
  expect(SystemInputRequest.safeParse({ ...request, params: { ...target, useSystemInput: 'true' } }).success).toBe(false)
  expect(SystemInputRequest.safeParse({ ...request, params: { ...target, arbitraryField: true } }).success).toBe(false)
})

it.each([
  { method: 'mouseMove', params: { appHandle: 'a', windowId: '1', x: 2, y: 3 } },
  { method: 'toggleMouse', params: { appHandle: 'a', windowId: '1', mouseButton: 'left', direction: 'down' } },
  { method: 'click', params: { appHandle: 'a', windowId: '1', x: 2, y: 3, modifiers: ['shift'] } },
  { method: 'drag', params: { appHandle: 'a', windowId: '1', fromX: 2, fromY: 3, toX: 4, toY: 5 } },
  { method: 'pressKey', params: { appHandle: 'a', key: 's', modifiers: ['command'] } },
  { method: 'sendKeyEvent', params: { appHandle: 'a', key: 'shift', direction: 'down' } },
])('selects system input for $method only on a supporting provider', ({ method, params }) => {
  for (const useSystemInput of [true, false]) {
    const request = { method, params: { ...params, useSystemInput } }
    expect(SystemInputRequest.parse(request)).toEqual(request)
    expect(Request.safeParse(request).success).toBe(false)
  }
  expect(SystemInputRequest.safeParse({ method, params: { ...params, useSystemPointer: true } }).success).toBe(false)
})

it.each([
  { method: 'typeText', params: { appHandle: 'a', text: 'text' } },
  { method: 'paste', params: { appHandle: 'a', text: 'text' } },
  { method: 'scroll', params: { appHandle: 'a', windowId: '1', x: 2, y: 3, deltaLinesX: 0, deltaLinesY: 1 } },
  { method: 'invoke', params: { appHandle: 'a', snapshotId: 'snapshot', elementId: 'button' } },
])('keeps the input route fixed for $method', ({ method, params }) => {
  expect(SystemInputRequest.safeParse({ method, params: { ...params, useSystemInput: true } }).success).toBe(false)
})

it.each([true, false])('admits showDiff=%s and rejects non-boolean values', (showDiff) => {
  const params = { appHandle: 'app', showDiff }
  expect(Request.parse({ method: 'getState', params })).toEqual({ method: 'getState', params })
  for (const invalid of ['true', 1, null]) {
    expect(Request.safeParse({ method: 'getState', params: { ...params, showDiff: invalid } }).success).toBe(false)
  }
})
