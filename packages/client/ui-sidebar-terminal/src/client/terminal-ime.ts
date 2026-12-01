/** Delivery of input-method commits that the emulator leaves unsent. */
import type { IDisposable, Terminal } from '@xterm/xterm'

/** The key code xterm.js reports for every key of a composition-aware input method. */
const COMPOSITION_KEY_CODE = 229

/**
 * Deliver text a composition-aware input method commits but the emulator never sends.
 *
 * Such an input method reports every key as keyCode 229 and inserts the character afterwards, so
 * xterm.js leaves the commit to a deferred helper-textarea diff; when that diff runs before the
 * text lands, nothing is delivered (xtermjs/xterm.js#5835). Only a commit that follows such a key is
 * considered, and it is delivered only when the emulator sent nothing carrying its text since that
 * key, so text the emulator sends itself is never repeated. Composing text stays with the emulator.
 * @param terminal - opened emulator whose commits this observes.
 * @param container - element above the emulator's textarea, so this runs before its own listeners.
 * @returns listener and data-event disposers; a commit still pending when disposed is discarded.
 */
export function observeImeCommits(terminal: Terminal, container: HTMLElement): IDisposable {
  let disposed = false
  let forwarding = false
  let sent = 0
  let pending = 0
  /** Delivery count when the current keystroke reported a composition key, if it did. */
  let typed: number | undefined
  /** Data the emulator sent while a commit was undecided, by delivery order. */
  const delivered: { at: number; data: string }[] = []
  const data = terminal.onData((payload) => {
    if (forwarding) return
    sent += 1
    if (pending > 0) delivered.push({ at: sent, data: payload })
  })
  // The marker covers one keystroke: from its keydown until its keyup.
  const keydown = (event: KeyboardEvent): void => {
    // oxlint-disable-next-line typescript/no-deprecated -- xterm.js reports input-method keys only through keyCode.
    typed = event.keyCode === COMPOSITION_KEY_CODE ? sent : undefined
  }
  const keyup = (): void => { typed = undefined }
  const commit = (event: InputEvent): void => {
    const mark = typed
    const text = event.data
    if (mark === undefined || event.isComposing || event.inputType !== 'insertText' || text === null || text === '') return
    pending += 1
    setTimeout(() => {
      pending -= 1
      const handled = delivered.some(entry => entry.at > mark && entry.data.includes(text))
      if (pending === 0) delivered.length = 0
      if (disposed || handled) return
      forwarding = true
      try { terminal.input(text, true) } finally { forwarding = false }
    }, 0)
  }
  container.addEventListener('keydown', keydown, { capture: true })
  container.addEventListener('keyup', keyup, { capture: true })
  container.addEventListener('input', commit, { capture: true })
  return {
    dispose: () => {
      disposed = true
      container.removeEventListener('keydown', keydown, { capture: true })
      container.removeEventListener('keyup', keyup, { capture: true })
      container.removeEventListener('input', commit, { capture: true })
      data.dispose()
    },
  }
}
