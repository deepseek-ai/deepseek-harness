/** Keys and held modifiers are written the way the controlled computer's keyboard and system name them. */
import { expect, it } from 'vitest'
import { keyChord, keyName, keyPlatformOf, modifiedLabel } from '../src/client/actions/key-notation.ts'

it.each([
  ['s', 'macos', 'S'], ['S', 'windows', 'S'], ['7', 'macos', '7'], ['+', 'macos', '+'], ['plus', 'windows', '+'],
  ['Return', 'macos', 'Return'], ['enter', 'macos', 'Return'], ['return', 'windows', 'Enter'],
  ['delete', 'macos', 'Delete'], ['backspace', 'macos', 'Delete'], ['forward_delete', 'macos', 'Forward Delete'],
  ['backspace', 'windows', 'Backspace'], ['forwarddelete', 'windows', 'Delete'],
  ['esc', 'macos', 'Esc'], ['Escape', 'windows', 'Esc'], ['pagedown', 'windows', 'Page Down'], ['f11', 'macos', 'F11'],
  ['left_arrow', 'macos', '←'], ['arrowup', 'windows', '↑'], ['down', 'macos', '↓'], ['right', 'windows', '→'],
  ['kp_7', 'windows', 'Numpad 7'], ['kp_add', 'macos', 'Numpad +'], ['kp_clear', 'macos', 'Numpad Clear'], ['kp_tab', 'macos', 'Numpad Tab'],
  ['Numpad1', 'macos', 'Numpad 1'], ['KP7', 'macos', 'Numpad 7'], ['Keypad0', 'macos', 'Numpad 0'],
  ['NumpadAdd', 'macos', 'Numpad +'], ['NumpadDecimal', 'macos', 'Numpad .'], ['Page_Down', 'macos', 'Page Down'],
  ['minus', 'macos', '-'], ['ForwardDelete', 'macos', 'Forward Delete'], ['KeypadAdd', 'macos', 'KeypadAdd'],
  ['Numpad1', 'windows', 'Numpad1'], ['Page_Down', 'windows', 'Page_Down'], ['minus', 'windows', 'Minus'],
  ['shift', 'macos', '⇧'], ['shift', 'windows', 'Shift'], ['cmd', 'macos', '⌘'], ['control', 'macos', '⌃'], ['alt', 'macos', '⌥'],
  ['win', 'windows', 'Win'], ['ctrl', 'windows', 'Ctrl'], ['fn', 'macos', 'Fn'],
  ['volumeup', 'macos', 'Volumeup'], ['ß', 'windows', 'ß'], ['', 'macos', ''],
] as const)('labels the key %j on %s as %j', (name, platform, label) => {
  expect(keyName(name, platform)).toBe(label)
})

it.each([
  [['command', 'shift'], 's', 'macos', '⇧⌘S'],
  [['shift', 'cmd'], 'Return', 'macos', '⇧⌘Return'],
  [['ctrl', 'alt'], 'f11', 'macos', '⌃⌥F11'],
  [['fn'], 'f11', 'macos', 'Fn F11'],
  [['shift', 'ctrl'], 's', 'windows', 'Ctrl+Shift+S'],
  [['shift', 'win'], 's', 'windows', 'Win+Shift+S'],
  [['control', 'ctrl', 'Ctrl'], 'c', 'windows', 'Ctrl+C'],
  [['hyper', 'hyper'], 'k', 'macos', 'Hyper K'],
  [[], 'Tab', 'windows', 'Tab'],
] as const)('writes %j with %j on %s as %j', (modifiers, key, platform, chord) => {
  expect(keyChord(modifiers, key, platform)).toBe(chord)
})

it.each([
  [[], 'Click', 'macos', 'Click'],
  [['command', 'shift'], 'Click', 'macos', '⇧⌘ Click'],
  [['fn', 'cmd'], 'Drag', 'macos', 'Fn ⌘ Drag'],
  [['ctrl'], 'Middle-click', 'windows', 'Ctrl+Middle-click'],
] as const)('prefixes %j to %j on %s as %j', (modifiers, label, platform, title) => {
  expect(modifiedLabel(modifiers, label, platform)).toBe(title)
})

it('identifies the system only from names one provider accepts', () => {
  expect(keyPlatformOf(['cmd'])).toBe('macos')
  expect(keyPlatformOf(['shift', 'Option'])).toBe('macos')
  expect(keyPlatformOf(['fn'])).toBe('macos')
  expect(keyPlatformOf(['ctrl', 'win'])).toBe('windows')
  expect(keyPlatformOf(['ctrl', 'alt', 'shift', 's'])).toBeUndefined()
  expect(keyPlatformOf([])).toBeUndefined()
})
