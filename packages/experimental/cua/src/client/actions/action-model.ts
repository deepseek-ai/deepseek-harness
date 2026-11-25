/** Pure derivation of one logged `cua` call's collapsed-row label and argument excerpt. */
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'

type CuaCallArguments = ToolCallViewProps['block']['args']
type Params = Readonly<Record<string, unknown>>

/** Methods whose label identity is the method name itself. */
const METHOD_KINDS = [
  'getCapabilities', 'listApps', 'findApps', 'getApp', 'launchApp', 'activate', 'show', 'listWindows', 'getState',
  'listActions', 'getActionSchema', 'performAction', 'mouseMove', 'click', 'setValue', 'selectText',
  'typeText', 'paste', 'pressKey', 'scroll', 'drag', 'screenshot',
] as const

/**
 * Label identity of one call; every kind owns an `action.*` dictionary entry.
 * Pointer actions split by button and click count, and the held-input methods
 * split by direction, because each variant reads as a different action. A
 * click with a hold, an empty app search, an app-scoped or changes-only tree
 * read, and a cursor placement also read as their own actions.
 */
export type CuaActionKind = typeof METHOD_KINDS[number]
  | 'doubleClick' | 'rightClick' | 'middleClick' | 'rightDoubleClick' | 'middleDoubleClick' | 'rightDrag' | 'middleDrag'
  | 'clickAndHold' | 'doubleClickAndHold' | 'rightClickAndHold' | 'middleClickAndHold'
  | 'rightDoubleClickAndHold' | 'middleDoubleClickAndHold'
  | 'mouseDown' | 'mouseUp' | 'rightMouseDown' | 'rightMouseUp' | 'middleMouseDown' | 'middleMouseUp'
  | 'keyDown' | 'keyUp'
  | 'findAllApps' | 'getAppState' | 'getStateChanges' | 'getAppStateChanges'
  | 'placeCursorBefore' | 'placeCursorAfter'

/** What a call acted with, by how the row writes it. */
export type CuaActionDetail =
  | { readonly type: 'none' }
  /** Literal text the action entered, selected, or searched for; the row quotes it. */
  | { readonly type: 'text'; readonly text: string }
  /** An identifier, a JSON value, or the raw name of a method without a label; written as is. */
  | { readonly type: 'plain'; readonly text: string }
  /** One keystroke, in the names the model wrote. */
  | { readonly type: 'keys'; readonly modifiers: readonly string[]; readonly key: string }
  /** Lines scrolled; a positive value reveals content above or to the left. */
  | { readonly type: 'scroll'; readonly x: number; readonly y: number }
  /** The application, or one of its windows, that an app- or window-only operation targets; the row looks up its name. */
  | { readonly type: 'target'; readonly appHandle: string; readonly windowId: string | undefined }

/** Collapsed-row content derived from the call arguments alone. */
export interface CuaActionModel {
  /** Undefined while `method` is still streaming, and for a method without a label. */
  readonly kind: CuaActionKind | undefined
  /** Modifier names held during a pointer action, as the model wrote them. */
  readonly modifiers: readonly string[]
  readonly detail: CuaActionDetail
}

/** Longest excerpt kept in the row; the row's own ellipsis handles narrower widths. */
const DETAIL_MAX_LENGTH = 200

const NONE: CuaActionDetail = { type: 'none' }

/** Methods whose only argument of interest is the application or window they target. */
const TARGET_METHODS: ReadonlySet<string> = new Set(['launchApp', 'activate', 'show', 'getState', 'screenshot'])

/** The literal text a method enters or selects. */
const QUOTED_FIELDS: Readonly<Record<string, string>> = { typeText: 'text', paste: 'text', selectText: 'text' }

/** The identifier that says what a method acted on. */
const PLAIN_FIELDS: Readonly<Record<string, string>> = { getApp: 'selector' }

type Button = 'left' | 'right' | 'middle'

const CLICK_KINDS = { left: 'click', right: 'rightClick', middle: 'middleClick' } as const
const DOUBLE_CLICK_KINDS = { left: 'doubleClick', right: 'rightDoubleClick', middle: 'middleDoubleClick' } as const
const HOLD_KINDS = { left: 'clickAndHold', right: 'rightClickAndHold', middle: 'middleClickAndHold' } as const
const DOUBLE_HOLD_KINDS = { left: 'doubleClickAndHold', right: 'rightDoubleClickAndHold', middle: 'middleDoubleClickAndHold' } as const
const DRAG_KINDS = { left: 'drag', right: 'rightDrag', middle: 'middleDrag' } as const
const CURSOR_KINDS: Readonly<Record<string, CuaActionKind>> = { cursor_before: 'placeCursorBefore', cursor_after: 'placeCursorAfter' }
const HELD_INPUT_KINDS = {
  toggleMouse: {
    left: { down: 'mouseDown', up: 'mouseUp' },
    right: { down: 'rightMouseDown', up: 'rightMouseUp' },
    middle: { down: 'middleMouseDown', up: 'middleMouseUp' },
  },
  sendKeyEvent: { down: 'keyDown', up: 'keyUp' },
} as const

function isMethodKind(method: string): method is typeof METHOD_KINDS[number] {
  return (METHOD_KINDS as readonly string[]).includes(method)
}

/** The pressed button; the tool presses the left button when none is named. */
function button(params: Params): Button {
  return params.mouseButton === 'right' || params.mouseButton === 'middle' ? params.mouseButton : 'left'
}

function actionKind(method: string, params: Params): CuaActionKind | undefined {
  switch (method) {
    case 'click': {
      // A zero hold releases immediately, as an ordinary click does.
      const held = typeof params.holdMs === 'number' && params.holdMs > 0
      if (params.clickCount === 2) return (held ? DOUBLE_HOLD_KINDS : DOUBLE_CLICK_KINDS)[button(params)]
      return (held ? HOLD_KINDS : CLICK_KINDS)[button(params)]
    }
    case 'drag': return DRAG_KINDS[button(params)]
    // A default action and a named one read the same; the name stays in the expanded arguments.
    case 'invoke': return 'performAction'
    // A null or empty query lists every discoverable application.
    case 'findApps': return params.query === null || params.query === '' ? 'findAllApps' : 'findApps'
    case 'getState': {
      const app = params.windowId === undefined
      if (params.showDiff === true) return app ? 'getAppStateChanges' : 'getStateChanges'
      return app ? 'getAppState' : 'getState'
    }
    case 'selectText':
      return typeof params.selectionType === 'string' ? CURSOR_KINDS[params.selectionType] ?? 'selectText' : 'selectText'
  }
  if (method === 'toggleMouse' || method === 'sendKeyEvent') {
    const direction = params.direction
    if (direction !== 'down' && direction !== 'up') return undefined
    return method === 'toggleMouse' ? HELD_INPUT_KINDS.toggleMouse[button(params)][direction] : HELD_INPUT_KINDS.sendKeyEvent[direction]
  }
  return isMethodKind(method) ? method : undefined
}

/** First line only, marked with an ellipsis when a later line or the length limit cut it. */
function excerpt(text: string): string {
  const kept = text.replace(/\r?\n[\s\S]*$/u, '').slice(0, DETAIL_MAX_LENGTH)
  return kept.length < text.length ? `${kept}…` : kept
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function actionDetail(method: string, params: Params): CuaActionDetail {
  if (method === 'pressKey' || method === 'sendKeyEvent') {
    return typeof params.key === 'string' ? { type: 'keys', modifiers: strings(params.modifiers), key: params.key } : NONE
  }
  if (method === 'scroll') {
    const x = typeof params.deltaLinesX === 'number' ? params.deltaLinesX : 0
    const y = typeof params.deltaLinesY === 'number' ? params.deltaLinesY : 0
    return x === 0 && y === 0 ? NONE : { type: 'scroll', x, y }
  }
  if (TARGET_METHODS.has(method)) {
    if (typeof params.appHandle !== 'string' || params.appHandle === '') return NONE
    const windowId = typeof params.windowId === 'string' && params.windowId !== '' ? params.windowId : undefined
    return { type: 'target', appHandle: params.appHandle, windowId }
  }
  if (method === 'findApps') {
    // An empty query lists every app, which its label already says.
    return typeof params.query === 'string' && params.query !== '' ? { type: 'text', text: excerpt(params.query) } : NONE
  }
  if (method === 'setValue') {
    const value = params.value
    if (value === undefined) return NONE
    return typeof value === 'string' ? { type: 'text', text: excerpt(value) } : { type: 'plain', text: excerpt(JSON.stringify(value)) }
  }
  const textField = QUOTED_FIELDS[method]
  if (textField !== undefined) {
    const text = params[textField]
    return typeof text === 'string' ? { type: 'text', text: excerpt(text) } : NONE
  }
  const plainField = PLAIN_FIELDS[method]
  if (plainField !== undefined) {
    const plain = params[plainField]
    return typeof plain === 'string' ? { type: 'plain', text: excerpt(plain) } : NONE
  }
  return NONE
}

/**
 * Derive the label identity, held modifiers, and argument detail of one `cua` call.
 * @param args - Lazy argument view of a preparing, dispatched, or settled call.
 * @returns The row content; the kind is undefined and the detail empty until `method` has fully arrived.
 */
export function cuaActionModel(args: CuaCallArguments): CuaActionModel {
  const method = args.complete('method') ? args.text('method') : undefined
  if (method === undefined) return { kind: undefined, modifiers: [], detail: NONE }
  const value = args.value('params')
  const params: Params = typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
  const kind = actionKind(method, params)
  if (kind === undefined) return { kind, modifiers: [], detail: { type: 'plain', text: method } }
  // Only click and drag hold modifiers; a keystroke's modifiers belong to its detail.
  const modifiers = method === 'click' || method === 'drag' ? strings(params.modifiers) : []
  return { kind, modifiers, detail: actionDetail(method, params) }
}
