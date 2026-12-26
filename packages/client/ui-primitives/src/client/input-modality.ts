/**
 * Document-wide input tracking shared by tooltips and focus-ring styles.
 * Tooltips follow the last input; rings follow navigation or a key followed by
 * focus on a different control. Modifiers and refocusing alone keep rings silent.
 * Module-level listeners live for the document lifetime; Node imports are inert.
 */

/** Modality values published on the document element. */
export const INPUT_MODALITY = { pointer: 'pointer', keyboard: 'keyboard' } as const

/** Attribute carrying whether focus navigation last owned focus. */
export const INPUT_MODALITY_ATTRIBUTE = 'data-input-modality'

/** Local focus-ring suppression for the theme, independent of selectors on the document root. */
export const POINTER_FOCUS_ATTRIBUTE = 'data-dsh-pointer-focus'

const FOCUS_NAVIGATION = new Set(['Tab', 'Home', 'End', 'PageUp', 'PageDown'])

let pointerType: string | null = null
let pointerOwnsFocus = false
let keyFocusOrigin: EventTarget | undefined

function markFocus(): void {
  const active = document.activeElement
  if (active !== document.body) active?.toggleAttribute(POINTER_FOCUS_ATTRIBUTE, pointerOwnsFocus)
}

function publish(): void {
  document.documentElement.setAttribute(INPUT_MODALITY_ATTRIBUTE, pointerOwnsFocus ? INPUT_MODALITY.pointer : INPUT_MODALITY.keyboard)
  // A pointer press or a navigation key can change ring visibility without moving focus.
  markFocus()
}

/**
 * Whether the last input came from a pointer, independently of ring visibility.
 * @returns True after pointer input; false after any key.
 */
export function pointerModality(): boolean {
  return pointerType !== null
}

/**
 * Whether the most recent pointer or keyboard input was touch.
 * @returns True after touch input until another pointer or key is used.
 */
export function touchModality(): boolean {
  return pointerType === 'touch'
}

if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', (event) => {
    pointerType = event.pointerType
    pointerOwnsFocus = true
    keyFocusOrigin = undefined
    publish()
  }, true)
  window.addEventListener('keydown', (event) => {
    pointerType = null
    if (event.isComposing) {
      keyFocusOrigin = undefined
      return
    }
    // composedPath preserves the real control inside an open shadow root.
    keyFocusOrigin = event.composedPath()[0]
    if (!FOCUS_NAVIGATION.has(event.key) && !event.key.startsWith('Arrow')) return
    pointerOwnsFocus = false
    publish()
  }, true)
  window.addEventListener('focus', markFocus, true)
  window.addEventListener('blur', (event) => {
    if (event.target instanceof Element) event.target.removeAttribute(POINTER_FOCUS_ATTRIBUTE)
  }, true)
  window.addEventListener('focusin', (event) => {
    if (keyFocusOrigin === undefined || event.composedPath()[0] === keyFocusOrigin) return
    keyFocusOrigin = undefined
    if (!pointerOwnsFocus) return
    pointerOwnsFocus = false
    publish()
  }, true)
  window.addEventListener('blur', () => { keyFocusOrigin = undefined })
}
