/** Pure derivation of one logged `cua` call's collapsed-row label and argument excerpt. */
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'

type CuaCallArguments = ToolCallViewProps['block']['args']
type Params = Readonly<Record<string, unknown>>

/** Methods whose label identity is the method name itself. */
const METHOD_KINDS = [
  'getCapabilities', 'listApps', 'findApps', 'getApp', 'launchApp', 'activate', 'show', 'listWindows', 'getState',
  'listActions', 'getActionSchema', 'performAction', 'invoke', 'mouseMove', 'click', 'setValue', 'selectText',
  'typeText', 'paste', 'pressKey', 'scroll', 'drag', 'screenshot',
] as const

/**
 * Label identity of one call. Every kind owns an `action.*` entry for a
 * dispatched or completed call and an `attempt.*` entry for one that failed or
 * was stopped. A click splits by button and count, and the held-input methods
 * split by direction, because each variant reads as a different action.
 */
export type CuaActionKind = typeof METHOD_KINDS[number]
  | 'doubleClick' | 'rightClick' | 'mouseDown' | 'mouseUp' | 'keyDown' | 'keyUp'

/** Collapsed-row content derived from the call arguments alone. */
export interface CuaActionModel {
  /** Undefined while `method` is still streaming, and for a method without a label. */
  readonly kind: CuaActionKind | undefined
  /** One-line argument excerpt; the raw method name when it has no label. */
  readonly detail: string
}

/** Longest excerpt kept in the row; the row's own ellipsis handles narrower widths. */
const DETAIL_MAX_LENGTH = 200

/** The one argument that says what a call acted on, for methods that have one. */
const DETAIL_FIELDS: Readonly<Record<string, string>> = {
  typeText: 'text', paste: 'text', selectText: 'text', setValue: 'value', sendKeyEvent: 'key',
  getApp: 'selector', findApps: 'query', performAction: 'action', getActionSchema: 'action',
}

const HELD_INPUT_KINDS = {
  toggleMouse: { down: 'mouseDown', up: 'mouseUp' },
  sendKeyEvent: { down: 'keyDown', up: 'keyUp' },
} as const

function isMethodKind(method: string): method is typeof METHOD_KINDS[number] {
  return (METHOD_KINDS as readonly string[]).includes(method)
}

function actionKind(method: string, params: Params): CuaActionKind | undefined {
  if (method === 'click') {
    if (params.clickCount === 2) return 'doubleClick'
    return params.mouseButton === 'right' ? 'rightClick' : 'click'
  }
  if (method === 'toggleMouse' || method === 'sendKeyEvent') {
    const direction = params.direction
    return direction === 'down' || direction === 'up' ? HELD_INPUT_KINDS[method][direction] : undefined
  }
  return isMethodKind(method) ? method : undefined
}

function excerpt(value: unknown): string {
  if (value === undefined || value === null) return ''
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  // Keep the first line only.
  return text.trim().replace(/\r?\n[\s\S]*$/u, '').slice(0, DETAIL_MAX_LENGTH)
}

function actionDetail(method: string, params: Params): string {
  if (method === 'pressKey') {
    const modifiers: readonly unknown[] = Array.isArray(params.modifiers) ? params.modifiers : []
    return excerpt([...modifiers, params.key].filter(part => typeof part === 'string').join('+'))
  }
  const field = DETAIL_FIELDS[method]
  return field === undefined ? '' : excerpt(params[field])
}

/**
 * Derive the label identity and argument excerpt of one `cua` call.
 * @param args - Lazy argument view of a preparing, dispatched, or settled call.
 * @returns The label identity and excerpt; both are empty until `method` has fully arrived.
 */
export function cuaActionModel(args: CuaCallArguments): CuaActionModel {
  const method = args.complete('method') ? args.text('method') : undefined
  if (method === undefined) return { kind: undefined, detail: '' }
  const value = args.value('params')
  const params: Params = typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
  const kind = actionKind(method, params)
  return { kind, detail: kind === undefined ? method : actionDetail(method, params) }
}
