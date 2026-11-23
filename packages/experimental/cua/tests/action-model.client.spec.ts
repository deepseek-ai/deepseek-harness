/** Each `cua` method maps to an action label, with an excerpt where the arguments name what it used. */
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

it('labels every method the tool accepts', () => {
  const kinds = new Set<CuaActionKind>()
  for (const method of METHODS) {
    const directions = method === 'toggleMouse' || method === 'sendKeyEvent' ? ['down', 'up'] : [undefined]
    for (const direction of directions) {
      const { kind } = model({ method, params: { direction } })
      expect(kind, method).toBeDefined()
      kinds.add(kind!)
    }
  }
  kinds.add(model({ method: 'click', params: { clickCount: 2, mouseButton: 'right' } }).kind!)
  kinds.add(model({ method: 'click', params: { mouseButton: 'right' } }).kind!)
  expect([...kinds].map(kind => `action.${kind}`).sort()).toEqual(Object.keys(en).filter(key => key.startsWith('action.')).sort())
  expect([...kinds].map(kind => `attempt.${kind}`).sort()).toEqual(Object.keys(en).filter(key => key.startsWith('attempt.')).sort())
})

it.each([
  [{ method: 'click', params: { elementId: '0' } }, 'click', ''],
  [{ method: 'click', params: { clickCount: 2 } }, 'doubleClick', ''],
  [{ method: 'click', params: { mouseButton: 'right' } }, 'rightClick', ''],
  [{ method: 'toggleMouse', params: { mouseButton: 'left', direction: 'down' } }, 'mouseDown', ''],
  [{ method: 'toggleMouse', params: { mouseButton: 'left', direction: 'up' } }, 'mouseUp', ''],
  [{ method: 'sendKeyEvent', params: { key: 'w', direction: 'down' } }, 'keyDown', 'w'],
  [{ method: 'sendKeyEvent', params: { key: 'w', direction: 'up' } }, 'keyUp', 'w'],
  [{ method: 'typeText', params: { text: '  hello\nworld' } }, 'typeText', 'hello'],
  [{ method: 'paste', params: { text: 'x'.repeat(300) } }, 'paste', 'x'.repeat(200)],
  [{ method: 'selectText', params: { text: 'Total' } }, 'selectText', 'Total'],
  [{ method: 'setValue', params: { value: 42 } }, 'setValue', '42'],
  [{ method: 'setValue', params: { value: null } }, 'setValue', ''],
  [{ method: 'pressKey', params: { key: 'c', modifiers: ['command', 'shift'] } }, 'pressKey', 'command+shift+c'],
  [{ method: 'pressKey', params: { key: 'Enter' } }, 'pressKey', 'Enter'],
  [{ method: 'getApp', params: { selector: 'test.fixture' } }, 'getApp', 'test.fixture'],
  [{ method: 'findApps', params: { query: null } }, 'findApps', ''],
  [{ method: 'performAction', params: { action: 'AXRaise' } }, 'performAction', 'AXRaise'],
  [{ method: 'getActionSchema', params: { action: 'AXRaise' } }, 'getActionSchema', 'AXRaise'],
  [{ method: 'screenshot', params: { appHandle: 'app', windowId: '7' } }, 'screenshot', ''],
  [{ method: 'screenshot' }, 'screenshot', ''],
  [{ method: 'screenshot', params: ['unexpected'] }, 'screenshot', ''],
] as const)('derives %j as %s', (call, kind, detail) => {
  expect(model(call)).toEqual({ kind, detail })
})

it('keeps an unlabeled method name visible', () => {
  expect(model({ method: 'teleport', params: {} })).toEqual({ kind: undefined, detail: 'teleport' })
  expect(model({ method: 'sendKeyEvent', params: { key: 'w', direction: 'sideways' } }))
    .toEqual({ kind: undefined, detail: 'sendKeyEvent' })
})

it('waits for the complete method name while arguments stream', () => {
  const args = new PartialArguments()
  args.append('{"method":"cli')
  expect(cuaActionModel(args)).toEqual({ kind: undefined, detail: '' })
  args.append('ck","params":{"clickCount":2')
  expect(cuaActionModel(args)).toEqual({ kind: 'click', detail: '' })
  args.append('}}')
  expect(cuaActionModel(args)).toEqual({ kind: 'doubleClick', detail: '' })
  expect(model({ params: {} })).toEqual({ kind: undefined, detail: '' })
})
