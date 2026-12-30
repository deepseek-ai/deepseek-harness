/** DOM and keymap bindings installed by the InputBar's existing effects. */
import type { MouseEvent, RefObject } from 'react'
import type { LexicalEditor } from 'lexical'
import { $getRoot } from 'lexical'
import { focusWithoutRing, isMobileDevice } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ComposerKeyboard } from '../../contract/draft-editor.ts'
import type { BusyEnterBehavior } from '../../contract/composer-submission.ts'
import { resolveSubmitMode } from '../submission-policy.ts'
import { registerComposerKeymap } from './keymap.ts'
import { DRAFT_SUBMITTED_TAG } from './runtime.ts'

/**
 * Transfer mobile editor focus after a submission empties the draft.
 * A control the user already focused retains focus.
 * @param editor - the Session-owned editor.
 * @param destination - stable, focusable non-text element that retains the composer's keyboard position.
 * @returns the update-listener cleanup.
 */
export function installDraftKeyboardDismissal(editor: LexicalEditor, destination: RefObject<HTMLElement | null>): () => void {
  return editor.registerUpdateListener(({ editorState, tags }) => {
    if (!tags.has(DRAFT_SUBMITTED_TAG) || !isMobileDevice()) return
    const input = editor.getRootElement()
    if (input === null || input.ownerDocument.activeElement !== input) return
    if (editorState.read(() => $getRoot().getTextContentSize() === 0) && destination.current !== null) {
      focusWithoutRing(destination.current, { preventScroll: true })
    }
  })
}

/**
 * Notify the view once a submitted draft update has emptied the editor.
 * @param editor - the Session-owned editor.
 * @param onCleared - drops view state owned only by the now-cleared draft.
 * @returns the update-listener cleanup.
 */
export function installDraftSubmittedCollapse(editor: LexicalEditor, onCleared: () => void): () => void {
  return editor.registerUpdateListener(({ editorState, tags }) => {
    if (!tags.has(DRAFT_SUBMITTED_TAG)) return
    if (!editorState.read(() => $getRoot().getTextContentSize() === 0)) return
    onCleared()
  })
}

interface DraftViewGate {
  locked: boolean
  machineBusy: boolean
  expanded: boolean
  canSteerQueue: boolean
  running: boolean
  steeringAvailable: boolean
  busyEnter: BusyEnterBehavior
  intakeFiles: (files: readonly File[], directories?: ReadonlySet<File>) => void
  uploadsPending: boolean
  /** Toast text explaining why pending uploads hold the send. */
  uploadsHeldText: string
  showToast: (text: string) => void
  canAcceptDrop: boolean
}

/**
 * Keep the active end of the selection visible, including when selecting backwards.
 * @param scrollRef - the InputBar-owned scrollport reference.
 */
export function revealDraftSelection(scrollRef: RefObject<HTMLDivElement | null>): void {
  const scrollEl = scrollRef.current
  if (scrollEl === null || scrollEl.scrollHeight <= scrollEl.clientHeight) return
  const selection = scrollEl.ownerDocument.getSelection()
  if (selection === null) return
  const focus = selection.focusNode
  if (focus === null || !scrollEl.contains(focus)) return
  const range = scrollEl.ownerDocument.createRange()
  range.setStart(focus, selection.focusOffset)
  range.collapse(true)
  let rect = range.getBoundingClientRect()
  if (rect.height === 0 && rect.width === 0) {
    // Some browsers expose only the line box for a caret on an empty line.
    const line = focus instanceof Element ? focus : focus.parentElement
    if (line === null) return
    rect = line.getBoundingClientRect()
  }
  const box = scrollEl.getBoundingClientRect()
  if (rect.bottom > box.bottom) scrollEl.scrollTop += rect.bottom - box.bottom
  else if (rect.top < box.top) scrollEl.scrollTop -= box.top - rect.top
}

/**
 * Focus the borrowed editor and reveal its restored selection.
 * @param editor - the Session-owned editor.
 * @param revealSelection - reveal the selection after Lexical restores it.
 */
export function focusDraftEditor(editor: LexicalEditor, revealSelection: () => void): void {
  // Lexical's focus() restores the editor selection but never calls the DOM
  // focus itself; preventScroll keeps the conversation scrollport still.
  editor.getRootElement()?.focus({ preventScroll: true })
  editor.focus(() => { revealSelection() })
}

/**
 * Forward wheel movement at the draft's edge to its conversation scrollport.
 * @param scrollRef - the InputBar-owned scrollport reference.
 * @returns the listener cleanup, or undefined when the element is absent.
 */
export function installDraftWheel(scrollRef: RefObject<HTMLDivElement | null>): (() => void) | undefined {
  const el = scrollRef.current
  if (el === null) return
  const onWheel = (e: WheelEvent): void => {
    const host = el.closest('[data-conversation-scroll]')
    if (host === null || e.deltaY === 0) return
    const atTop = el.scrollTop <= 0
    const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 1
    if ((e.deltaY < 0 && !atTop) || (e.deltaY > 0 && !atEnd)) return
    e.preventDefault()
    host.scrollTop += e.deltaY
  }
  el.addEventListener('wheel', onWheel, { passive: false })
  return () => { el.removeEventListener('wheel', onWheel) }
}

/**
 * Use the draft's intrinsic height for resizing and for the third-line threshold.
 * The scrollport's animated height and viewport cap do not affect either measurement.
 * @param scrollRef - the draft scrollport, whose first child grows with the text.
 * @returns cleanup for the observer and its CSS input.
 */
export function observeDraftHeight(scrollRef: RefObject<HTMLDivElement | null>): (() => void) | undefined {
  const scroll = scrollRef.current
  const content = scroll?.firstElementChild
  if (scroll === null || content == null) return
  const heightProperty = '--dsh-composer-content-height'
  let previous: number | undefined
  const observer = new ResizeObserver(([entry]) => {
    const height = entry?.borderBoxSize[0]?.blockSize
    if (height === undefined || height === previous) return
    previous = height
    const lineHeight = Number.parseFloat(getComputedStyle(content).lineHeight)
    scroll.toggleAttribute('data-draft-over-two-lines', height >= 3 * lineHeight)
    scroll.style.setProperty(heightProperty, `${height}px`)
  })
  observer.observe(content, { box: 'border-box' })
  return () => {
    observer.disconnect()
    scroll.removeAttribute('data-draft-over-two-lines')
    scroll.style.removeProperty(heightProperty)
  }
}

/**
 * Bind this view's file dialog through the existing keyboard face.
 * @param keyboard - the Session-owned composer operations.
 * @param gate - live intake availability retained by InputBar.
 * @param fileInputRef - the view's native file input.
 * @returns the picker unbind disposer.
 */
export function installDraftFilePicker(
  keyboard: ComposerKeyboard,
  gate: RefObject<Pick<DraftViewGate, 'canAcceptDrop'>>,
  fileInputRef: RefObject<HTMLInputElement | null>,
): () => void {
  return keyboard.bindFilePicker({
    available: () => gate.current.canAcceptDrop && fileInputRef.current !== null && !fileInputRef.current.disabled,
    open: () => { fileInputRef.current?.click() },
  })
}

/**
 * Bind editor gestures to the view's live guards and Session operations.
 * @param editor - the borrowed Session-owned editor.
 * @param keyboard - the existing composer keyboard operations.
 * @param gate - live view values read by the installed handlers.
 * @returns the keymap disposer.
 */
export function installDraftKeymap(
  editor: LexicalEditor,
  keyboard: ComposerKeyboard,
  gate: RefObject<DraftViewGate>,
): () => void {
  return registerComposerKeymap(editor, {
    arbitrate: (key, composing) => keyboard.arbitrate(key, composing),
    space: () => {
      if (gate.current.machineBusy || gate.current.locked) return false
      return keyboard.space()
    },
    dismissPopup: () => { keyboard.dismissPopup() },
    recallHistory: (direction) => {
      if (gate.current.machineBusy || gate.current.locked) return false
      return keyboard.recallHistory(direction)
    },
    canSubmit: () => !gate.current.locked && !gate.current.machineBusy,
    enterInsertsNewline: () => gate.current.expanded,
    submit: (accelerated) => {
      const g = gate.current
      // Empty-draft accelerated Enter acts on the queue instead of the
      // (empty) draft: the machine rejects empty drafts, so the gesture
      // steers every still-pending queued message into the running turn.
      if (accelerated && g.canSteerQueue) {
        keyboard.steerQueue()
        return
      }
      if (g.uploadsPending) {
        g.showToast(g.uploadsHeldText)
        return
      }
      keyboard.submit(resolveSubmitMode(
        g.busyEnter,
        g.running,
        accelerated ? 'accelerated' : 'enter',
        g.steeringAvailable,
      ), 'enter')
    },
    intakeFiles: (files, directories) => { gate.current.intakeFiles(files, directories) },
    pasteText: (text) => {
      if (gate.current.machineBusy || gate.current.locked) return
      keyboard.paste(text)
    },
  })
}

/**
 * Keep a toolbar press from moving focus away from the draft.
 * @param event - the toolbar button's mouse event.
 * @param editor - the borrowed editor, absent in the inert view.
 */
export function keepDraftFocus(event: MouseEvent<HTMLButtonElement>, editor: LexicalEditor | null): void {
  event.preventDefault()
  editor?.getRootElement()?.focus({ preventScroll: true })
}
