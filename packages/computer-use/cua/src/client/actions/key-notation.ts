/** Keyboard notation of `cua` key and modifier names for the controlled computer's operating system. */

/** Operating system whose keyboard notation a row uses. */
export type CuaKeyPlatform = 'macos' | 'windows'

type Modifier = 'fn' | 'win' | 'control' | 'option' | 'shift' | 'command'

/** Every modifier spelling a provider accepts. */
const MODIFIERS: Readonly<Record<string, Modifier>> = {
  fn: 'fn', win: 'win', control: 'control', ctrl: 'control', option: 'option', alt: 'option', shift: 'shift',
  command: 'command', cmd: 'command',
}

/** Spellings that only one provider accepts, which therefore identify its operating system. */
const PLATFORM_SPELLINGS: Readonly<Record<string, CuaKeyPlatform>> = {
  command: 'macos', cmd: 'macos', option: 'macos', fn: 'macos', win: 'windows',
}

/** Apple's modifier symbols and Microsoft's key names. */
const MODIFIER_NAMES: Readonly<Record<CuaKeyPlatform, Readonly<Record<Modifier, string>>>> = {
  macos: { fn: 'Fn', control: '⌃', option: '⌥', shift: '⇧', command: '⌘', win: 'Win' },
  windows: { fn: 'Fn', win: 'Win', control: 'Ctrl', option: 'Alt', shift: 'Shift', command: 'Cmd' },
}

/** Each system's conventional order of held modifiers. */
const MODIFIER_ORDER: Readonly<Record<CuaKeyPlatform, readonly Modifier[]>> = {
  macos: ['fn', 'control', 'option', 'shift', 'command', 'win'],
  windows: ['fn', 'win', 'control', 'option', 'shift', 'command'],
}

/** Keys both keyboards label the same way, by every spelling a provider accepts. */
const SHARED_KEYS: Readonly<Record<string, string>> = {
  tab: 'Tab', space: 'Space', escape: 'Esc', esc: 'Esc', capslock: 'Caps Lock', home: 'Home', end: 'End',
  pageup: 'Page Up', pagedown: 'Page Down', insert: 'Insert', numlock: 'Num Lock', scrolllock: 'Scroll Lock',
  printscreen: 'Print Screen', plus: '+',
  left: '←', left_arrow: '←', arrowleft: '←', right: '→', right_arrow: '→', arrowright: '→',
  up: '↑', up_arrow: '↑', arrowup: '↑', down: '↓', down_arrow: '↓', arrowdown: '↓',
}

/**
 * Keys the two keyboards label differently. A Mac labels the main Enter key
 * Return and the backward-delete key Delete, and its provider reads `delete`
 * as that key; the Windows provider reads `delete` as the forward-delete key.
 */
const PLATFORM_KEYS: Readonly<Record<CuaKeyPlatform, Readonly<Record<string, string>>>> = {
  macos: {
    return: 'Return', enter: 'Return', delete: 'Delete', backspace: 'Delete', del: 'Forward Delete', forward_delete: 'Forward Delete',
    forwarddelete: 'Forward Delete', page_up: 'Page Up', page_down: 'Page Down', minus: '-',
  },
  windows: { return: 'Enter', enter: 'Enter', delete: 'Delete', forwarddelete: 'Delete', backspace: 'Backspace' },
}

/** Numeric-keypad keys follow this word, to tell them from the main keys of the same name. */
const KEYPAD = 'Numpad'

const KEYPAD_KEYS: Readonly<Record<string, string>> = {
  enter: 'Enter', add: '+', plus: '+', subtract: '-', minus: '-', multiply: '*', divide: '/', decimal: '.', period: '.',
  separator: ',', equal: '=', clear: 'Clear',
}

/** Capitalize the first character unless its capital form is longer, as for `ß`. */
function capitalize(name: string): string {
  const [first = ''] = name
  const capital = first.toUpperCase()
  return capital.length === first.length ? capital + name.slice(first.length) : name
}

/**
 * Identify the operating system from spellings only one provider accepts.
 * @param names - Modifier or key names as the model wrote them.
 * @returns The system the names belong to, or undefined when every name is valid on both.
 */
export function keyPlatformOf(names: readonly string[]): CuaKeyPlatform | undefined {
  for (const name of names) {
    const platform = PLATFORM_SPELLINGS[name.toLowerCase()]
    if (platform !== undefined) return platform
  }
  return undefined
}

/**
 * Name one key as its keyboard prints it. Key names stay in English in every
 * display language, as in the application's own shortcut list.
 * @param name - Key or modifier name as the model wrote it.
 * @param platform - System whose keyboard applies.
 * @returns A capital letter, a conventional key name, or the written name capitalized.
 */
export function keyName(name: string, platform: CuaKeyPlatform): string {
  const key = name.toLowerCase()
  const modifier = MODIFIERS[key]
  if (modifier !== undefined) return MODIFIER_NAMES[platform][modifier]
  if (/^f\d{1,2}$/u.test(key)) return key.toUpperCase()
  if (platform === 'macos') {
    const digit = /^(?:numpad|keypad|kp)(\d)$/u.exec(key)?.[1]
    if (digit !== undefined) return `${KEYPAD} ${digit}`
    const operator = /^numpad(enter|add|subtract|multiply|divide|decimal|equal)$/u.exec(key)?.[1]
    if (operator !== undefined) return `${KEYPAD} ${KEYPAD_KEYS[operator]}`
  }
  if (key.startsWith('kp_')) {
    const keypad = key.slice('kp_'.length)
    return `${KEYPAD} ${KEYPAD_KEYS[keypad] ?? capitalize(keypad)}`
  }
  return PLATFORM_KEYS[platform][key] ?? SHARED_KEYS[key] ?? capitalize(name)
}

/** Held modifiers in the system's order; repeats and aliases collapse, and an unknown name follows as written. */
function modifierParts(modifiers: readonly string[], platform: CuaKeyPlatform): string[] {
  const held = new Set(modifiers.map(name => MODIFIERS[name.toLowerCase()]))
  const known = MODIFIER_ORDER[platform].filter(modifier => held.has(modifier)).map(modifier => MODIFIER_NAMES[platform][modifier])
  const unknown = modifiers.filter(name => MODIFIERS[name.toLowerCase()] === undefined).map(capitalize)
  return [...new Set([...known, ...unknown])]
}

/** Windows joins every part with a plus sign; macOS joins symbols directly and keeps a space after a word such as Fn. */
function join(parts: readonly string[], platform: CuaKeyPlatform): string {
  if (platform === 'windows') return parts.join('+')
  return parts.map((part, index) => (index < parts.length - 1 && /^[\p{L}\p{N}]/u.test(part) ? `${part} ` : part)).join('')
}

/**
 * Write one keystroke in the system's notation: `⇧⌘S` on macOS and `Ctrl+Shift+S` on Windows.
 * @param modifiers - Modifier names as the model wrote them.
 * @param key - Key name as the model wrote it.
 * @param platform - System whose notation applies.
 * @returns The modifiers followed by the key's name.
 */
export function keyChord(modifiers: readonly string[], key: string, platform: CuaKeyPlatform): string {
  return join([...modifierParts(modifiers, platform), keyName(key, platform)], platform)
}

/**
 * Prefix an action label with the modifiers held during it: `⌘ Click` on macOS and `Ctrl+Click` on Windows.
 * @param modifiers - Modifier names as the model wrote them.
 * @param label - Localized action label.
 * @param platform - System whose notation applies.
 * @returns The label alone when no modifier is held.
 */
export function modifiedLabel(modifiers: readonly string[], label: string, platform: CuaKeyPlatform): string {
  const parts = modifierParts(modifiers, platform)
  if (parts.length === 0) return label
  return platform === 'windows' ? join([...parts, label], platform) : `${join(parts, platform)} ${label}`
}
