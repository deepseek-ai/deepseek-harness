/** Each `cua` method maps to an action label, its held modifiers, and a typed detail where the arguments name what it used. */
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { expect, it } from 'vitest'
import { cuaActionModel, type CuaActionKind } from '../src/client/actions/action-model.ts'
import { en } from '../src/client/actions/locales.ts'

/** The methods of the model-facing request schema in `src/protocol.ts`. */
const METHODS = [
  'getCapabilities', 'listApps', 'findApps', 'getApp', 'launchApp', 'activate', 'show', 'listWindows', 'getState',
  'listActions', 'getActionSchema', 'performAction', 'invoke', 'toggleMouse', 'mouseMove', 'click', 'setValue',
  'selectText', 'typeText', 'paste', 'pressKey', 'sendKeyEvent', 'scroll', 'drag', 'screenshot',
]

const model = (call: unknown) => cuaActionModel(PartialArguments.fromObject(call))

const NONE = { type: 'none' }
const text = (value: string) => ({ type: 'text', text: value })
const plain = (value: string) => ({ type: 'plain', text: value })
const target = (appHandle: string, windowId?: string) => ({ type: 'target', appHandle, windowId })

it('labels every method the tool accepts, by button and direction', () => {
  const kinds = new Set<CuaActionKind>()
  for (const method of METHODS) {
    const directions = method === 'toggleMouse' || method === 'sendKeyEvent' ? ['down', 'up'] : [undefined]
    for (const direction of directions) {
      for (const mouseButton of [undefined, 'left', 'right', 'middle']) {
        const { kind } = model({ method, params: { direction, mouseButton } })
        expect(kind, method).toBeDefined()
        kinds.add(kind!)
      }
    }
  }
  for (const clickCount of [undefined, 2]) {
    for (const holdMs of [undefined, 500]) {
      for (const mouseButton of [undefined, 'right', 'middle']) {
        kinds.add(model({ method: 'click', params: { clickCount, holdMs, mouseButton } }).kind!)
      }
    }
  }
  for (const params of [{ windowId: '7' }, { showDiff: true }, { windowId: '7', showDiff: true }]) {
    kinds.add(model({ method: 'getState', params }).kind!)
  }
  kinds.add(model({ method: 'findApps', params: { query: null } }).kind!)
  for (const selectionType of ['cursor_before', 'cursor_after']) {
    kinds.add(model({ method: 'selectText', params: { selectionType } }).kind!)
  }
  expect([...kinds].map(kind => `action.${kind}`).sort()).toEqual(Object.keys(en).filter(key => key.startsWith('action.')).sort())
})

it.each([
  [{ method: 'click', params: { elementId: '0' } }, 'click', [], NONE],
  [{ method: 'click', params: { clickCount: 2 } }, 'doubleClick', [], NONE],
  [{ method: 'click', params: { mouseButton: 'right' } }, 'rightClick', [], NONE],
  [{ method: 'click', params: { mouseButton: 'middle', modifiers: ['command', 7, 'shift'] } }, 'middleClick', ['command', 'shift'], NONE],
  [{ method: 'click', params: { clickCount: 2, mouseButton: 'right' } }, 'rightDoubleClick', [], NONE],
  [{ method: 'click', params: { clickCount: 2, mouseButton: 'middle', modifiers: ['shift'] } }, 'middleDoubleClick', ['shift'], NONE],
  [{ method: 'click', params: { holdMs: 800 } }, 'clickAndHold', [], NONE],
  [{ method: 'click', params: { holdMs: 0 } }, 'click', [], NONE],
  [{ method: 'click', params: { holdMs: '800' } }, 'click', [], NONE],
  [{ method: 'click', params: { clickCount: 2, holdMs: 800 } }, 'doubleClickAndHold', [], NONE],
  [{ method: 'click', params: { mouseButton: 'right', holdMs: 800 } }, 'rightClickAndHold', [], NONE],
  [{ method: 'click', params: { mouseButton: 'middle', holdMs: 800, modifiers: ['shift'] } }, 'middleClickAndHold', ['shift'], NONE],
  [{ method: 'click', params: { clickCount: 2, mouseButton: 'right', holdMs: 800 } }, 'rightDoubleClickAndHold', [], NONE],
  [{ method: 'click', params: { clickCount: 2, mouseButton: 'middle', holdMs: 800 } }, 'middleDoubleClickAndHold', [], NONE],
  [{ method: 'click', params: { clickCount: 2, mouseButton: 'right', holdMs: 0 } }, 'rightDoubleClick', [], NONE],
  [{ method: 'drag', params: { fromX: 1, fromY: 2, toX: 3, toY: 4 } }, 'drag', [], NONE],
  [{ method: 'drag', params: { mouseButton: 'right', modifiers: ['alt'] } }, 'rightDrag', ['alt'], NONE],
  [{ method: 'drag', params: { mouseButton: 'middle', modifiers: 'alt' } }, 'middleDrag', [], NONE],
  [{ method: 'toggleMouse', params: { mouseButton: 'left', direction: 'down' } }, 'mouseDown', [], NONE],
  [{ method: 'toggleMouse', params: { mouseButton: 'left', direction: 'up' } }, 'mouseUp', [], NONE],
  [{ method: 'toggleMouse', params: { mouseButton: 'right', direction: 'down' } }, 'rightMouseDown', [], NONE],
  [{ method: 'toggleMouse', params: { mouseButton: 'middle', direction: 'up' } }, 'middleMouseUp', [], NONE],
  [{ method: 'sendKeyEvent', params: { key: 'w', direction: 'down' } }, 'keyDown', [], { type: 'keys', modifiers: [], key: 'w' }],
  [{ method: 'sendKeyEvent', params: { key: 'shift', direction: 'up' } }, 'keyUp', [], { type: 'keys', modifiers: [], key: 'shift' }],
  [{ method: 'pressKey', params: { key: 'c', modifiers: ['command', 'shift'] } }, 'pressKey', [], { type: 'keys', modifiers: ['command', 'shift'], key: 'c' }],
  [{ method: 'pressKey', params: { key: 'Enter' } }, 'pressKey', [], { type: 'keys', modifiers: [], key: 'Enter' }],
  [{ method: 'pressKey', params: { modifiers: ['shift'] } }, 'pressKey', [], NONE],
  [{ method: 'typeText', params: { text: '  hello\nworld' } }, 'typeText', [], text('  hello…')],
  [{ method: 'typeText', params: { text: 'hello\r\n' } }, 'typeText', [], text('hello…')],
  [{ method: 'typeText', params: { text: '' } }, 'typeText', [], text('')],
  [{ method: 'typeText', params: { text: 5 } }, 'typeText', [], NONE],
  [{ method: 'paste', params: { text: 'x'.repeat(300) } }, 'paste', [], text(`${'x'.repeat(200)}…`)],
  [{ method: 'paste', params: { text: 'x'.repeat(200) } }, 'paste', [], text('x'.repeat(200))],
  [{ method: 'selectText', params: { text: 'Total' } }, 'selectText', [], text('Total')],
  [{ method: 'selectText', params: { text: 'Total', selectionType: 'text' } }, 'selectText', [], text('Total')],
  [{ method: 'selectText', params: { text: 'Total', selectionType: 'cursor_before' } }, 'placeCursorBefore', [], text('Total')],
  [{ method: 'selectText', params: { text: 'Total', selectionType: 'cursor_after' } }, 'placeCursorAfter', [], text('Total')],
  [{ method: 'selectText', params: { text: 'Total', selectionType: 'sideways' } }, 'selectText', [], text('Total')],
  [{ method: 'findApps', params: { query: 'Safari' } }, 'findApps', [], text('Safari')],
  [{ method: 'findApps', params: { query: null } }, 'findAllApps', [], NONE],
  [{ method: 'findApps', params: { query: '' } }, 'findAllApps', [], NONE],
  [{ method: 'findApps', params: {} }, 'findApps', [], NONE],
  [{ method: 'getState', params: { appHandle: 'a', windowId: '7' } }, 'getState', [], target('a', '7')],
  [{ method: 'getState', params: { appHandle: 'a' } }, 'getAppState', [], target('a')],
  [{ method: 'getState', params: { appHandle: 'a', windowId: '7', showDiff: true } }, 'getStateChanges', [], target('a', '7')],
  [{ method: 'getState', params: { appHandle: 'a', showDiff: true } }, 'getAppStateChanges', [], target('a')],
  [{ method: 'getState', params: { windowId: '7', includeMenus: false, details: 'yes' } }, 'getState', [], NONE],
  [{ method: 'setValue', params: { value: 'draft' } }, 'setValue', [], text('draft')],
  [{ method: 'setValue', params: { value: 42 } }, 'setValue', [], plain('42')],
  [{ method: 'setValue', params: { value: null } }, 'setValue', [], plain('null')],
  [{ method: 'setValue', params: { value: { checked: true } } }, 'setValue', [], plain('{"checked":true}')],
  [{ method: 'setValue', params: {} }, 'setValue', [], NONE],
  [{ method: 'getApp', params: { selector: 'test.fixture' } }, 'getApp', [], plain('test.fixture')],
  [{ method: 'getApp', params: {} }, 'getApp', [], NONE],
  [{ method: 'performAction', params: { action: 'AXRaise' } }, 'performAction', [], NONE],
  [{ method: 'invoke', params: { elementId: '0' } }, 'performAction', [], NONE],
  [{ method: 'getActionSchema', params: { action: 'AXRaise' } }, 'getActionSchema', [], NONE],
  [{ method: 'scroll', params: { deltaLinesX: 0, deltaLinesY: -3 } }, 'scroll', [], { type: 'scroll', x: 0, y: -3 }],
  [{ method: 'scroll', params: { deltaLinesX: 2 } }, 'scroll', [], { type: 'scroll', x: 2, y: 0 }],
  [{ method: 'scroll', params: { deltaLinesX: 0, deltaLinesY: 0 } }, 'scroll', [], NONE],
  [{ method: 'scroll', params: { deltaLinesY: 'far' } }, 'scroll', [], NONE],
  [{ method: 'screenshot', params: { appHandle: 'app', windowId: '7' } }, 'screenshot', [], target('app', '7')],
  [{ method: 'show', params: { appHandle: 'app', windowId: 7 } }, 'show', [], target('app')],
  [{ method: 'launchApp', params: { appHandle: 'app' } }, 'launchApp', [], target('app')],
  [{ method: 'activate', params: { appHandle: '' } }, 'activate', [], NONE],
  [{ method: 'listWindows', params: { appHandle: 'app' } }, 'listWindows', [], NONE],
  [{ method: 'screenshot' }, 'screenshot', [], NONE],
  [{ method: 'screenshot', params: ['unexpected'] }, 'screenshot', [], NONE],
] as const)('derives %j as %s', (call, kind, modifiers, detail) => {
  expect(model(call)).toEqual({ kind, modifiers, detail })
})

it('keeps an unlabeled method name visible', () => {
  expect(model({ method: 'teleport', params: {} })).toEqual({ kind: undefined, modifiers: [], detail: plain('teleport') })
  expect(model({ method: 'sendKeyEvent', params: { key: 'w', direction: 'sideways' } }))
    .toEqual({ kind: undefined, modifiers: [], detail: plain('sendKeyEvent') })
})

it('waits for the complete method name while arguments stream', () => {
  const args = new PartialArguments()
  args.append('{"method":"cli')
  expect(cuaActionModel(args)).toEqual({ kind: undefined, modifiers: [], detail: NONE })
  args.append('ck","params":{"clickCount":2')
  expect(cuaActionModel(args)).toEqual({ kind: 'click', modifiers: [], detail: NONE })
  args.append('}}')
  expect(cuaActionModel(args)).toEqual({ kind: 'doubleClick', modifiers: [], detail: NONE })
  expect(model({ params: {} })).toEqual({ kind: undefined, modifiers: [], detail: NONE })
})
