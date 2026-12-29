/**
 * Keys of the code viewer editor, without CodeMirror: the physical combinations that the keyboard service forwards to
 * a focused viewer, by focus position. Every other key keeps its browser behavior.
 */
import type { ShortcutGesture } from '@deepseek-ai/dsh-client-shortcuts/client'

/** Modifier that Mod means on the receiving device: Command on macOS, Control elsewhere. */
type PrimaryModifier = 'meta' | 'control'

/**
 * Editor action of one supported key. Except for `copy`, `paste`, `save`, and `focusSearchField`, each name is the
 * CodeMirror command that `editor.ts` runs.
 */
export type CodeKeyAction =
  | 'cursorCharLeft' | 'selectCharLeft' | 'cursorCharRight' | 'selectCharRight'
  | 'cursorLineUp' | 'selectLineUp' | 'cursorLineDown' | 'selectLineDown'
  | 'cursorLineBoundaryBackward' | 'selectLineBoundaryBackward' | 'cursorLineBoundaryForward' | 'selectLineBoundaryForward'
  | 'cursorPageUp' | 'selectPageUp' | 'cursorPageDown' | 'selectPageDown'
  | 'openSearchPanel' | 'selectAll' | 'selectNextOccurrence' | 'copy' | 'paste' | 'save'
  | 'focusSearchField' | 'closeSearchPanel' | 'findNext' | 'findPrevious'

type Modifier = 'control' | 'alt' | 'shift' | 'meta'

/** Source action of each navigation key without modifiers, then with Shift alone, which extends the selection. */
const MOVES = new Map<string, readonly [CodeKeyAction, CodeKeyAction]>([
  ['ArrowLeft', ['cursorCharLeft', 'selectCharLeft']],
  ['ArrowRight', ['cursorCharRight', 'selectCharRight']],
  ['ArrowUp', ['cursorLineUp', 'selectLineUp']],
  ['ArrowDown', ['cursorLineDown', 'selectLineDown']],
  ['Home', ['cursorLineBoundaryBackward', 'selectLineBoundaryBackward']],
  ['End', ['cursorLineBoundaryForward', 'selectLineBoundaryForward']],
  ['PageUp', ['cursorPageUp', 'selectPageUp']],
  ['PageDown', ['cursorPageDown', 'selectPageDown']],
])

/** Source action of each letter key held with Mod alone. */
const PRIMARY = new Map<string, CodeKeyAction>([
  ['KeyF', 'openSearchPanel'], ['KeyA', 'selectAll'], ['KeyD', 'selectNextOccurrence'], ['KeyC', 'copy'], ['KeyV', 'paste'], ['KeyS', 'save'],
])

/** Whether the gesture holds exactly `modifiers`; any additional modifier fails the match. */
function holds(gesture: ShortcutGesture, ...modifiers: readonly Modifier[]): boolean {
  return (['control', 'alt', 'shift', 'meta'] as const).every(modifier => gesture[modifier] === modifiers.includes(modifier))
}

/** Find-panel action: Escape, Mod+F, and Mod+S anywhere in the panel, Enter and Shift+Enter in its query field. */
function panelAction(gesture: ShortcutGesture, target: Element, primary: PrimaryModifier): CodeKeyAction | undefined {
  if (gesture.code === 'Escape' && holds(gesture)) return 'closeSearchPanel'
  if (gesture.code === 'KeyF' && holds(gesture, primary)) return 'focusSearchField'
  if (gesture.code === 'KeyS' && holds(gesture, primary)) return 'save'
  // Enter on a panel button keeps its native activation. The numeric keypad's Enter confirms a query like the main one.
  if ((gesture.code !== 'Enter' && gesture.code !== 'NumpadEnter') || !target.matches('[main-field]')) return undefined
  if (holds(gesture)) return 'findNext'
  if (holds(gesture, 'shift')) return 'findPrevious'
  return undefined
}

/**
 * Resolve the editor action of a key pressed with focus inside a code viewer editor.
 * @param gesture - physical key and modifier state.
 * @param target - focused element: the source text (`.cm-content`) or a control of the find panel (`.cm-search`).
 * @param primary - the device's Mod modifier.
 * @returns the action to forward, or undefined to leave the key to the browser.
 */
export function codeKeyAction(gesture: ShortcutGesture, target: Element, primary: PrimaryModifier): CodeKeyAction | undefined {
  if (target.closest('.cm-search') !== null) return panelAction(gesture, target, primary)
  if (target.closest('.cm-content') === null) return undefined
  if (holds(gesture, primary)) return PRIMARY.get(gesture.code)
  const move = MOVES.get(gesture.code)
  if (move === undefined) return undefined
  if (holds(gesture)) return move[0]
  if (holds(gesture, 'shift')) return move[1]
  return undefined
}
