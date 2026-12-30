// @vitest-environment jsdom
/** Which tabs stay mounted in edit mode, which ask before they close, and when the browser confirms leaving the page. */
import { expect, it, onTestFinished, vi } from 'vitest'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { UnsavedTabs } from '../src/client/unsaved.ts'

const TAB = 'tab-1' as TabId
const SECOND_TAB = 'tab-2' as TabId
const SESSION = 's-1' as SessionId
const OTHER_SESSION = 's-2' as SessionId

/** Whether the browser would confirm before unloading the page. */
function confirmsLeaving(): boolean {
  return !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
}

it('asks in the unsaved tab of the same Session only, until its changes are gone', () => {
  const unsaved = new UnsavedTabs()
  const setClosing = vi.fn()
  const release = unsaved.add(SESSION, TAB, setClosing)

  expect(unsaved.ask(OTHER_SESSION, TAB)).toBe(false)
  expect(setClosing).not.toHaveBeenCalled()
  expect(unsaved.ask(SESSION, TAB)).toBe(true)
  expect(setClosing).toHaveBeenCalledExactlyOnceWith(true)

  release()
  expect(unsaved.ask(SESSION, TAB)).toBe(false)
})

it('asks in one tab at a time when several close at once', () => {
  const unsaved = new UnsavedTabs()
  const first = vi.fn()
  const second = vi.fn()
  unsaved.add(SESSION, TAB, first)
  unsaved.add(SESSION, SECOND_TAB, second)
  unsaved.ask(SESSION, TAB)
  unsaved.ask(SESSION, SECOND_TAB)
  expect(first).toHaveBeenLastCalledWith(false)
  expect(second).toHaveBeenLastCalledWith(true)
})

it('records which tabs are in edit mode until edit mode or the plugin ends', () => {
  const unsaved = new UnsavedTabs()
  const stop = unsaved.guardPage()
  const release = unsaved.edit(SESSION, TAB)
  unsaved.edit(OTHER_SESSION, SECOND_TAB)
  expect(unsaved.isEditing(SESSION, TAB)).toBe(true)
  expect(unsaved.isEditing(OTHER_SESSION, TAB)).toBe(false)
  release()
  expect(unsaved.isEditing(SESSION, TAB)).toBe(false)
  expect(unsaved.isEditing(OTHER_SESSION, SECOND_TAB)).toBe(true)
  stop()
  expect(unsaved.isEditing(OTHER_SESSION, SECOND_TAB)).toBe(false)
})

it('confirms leaving the page while any tab is unsaved', () => {
  const unsaved = new UnsavedTabs()
  const stop = unsaved.guardPage()
  onTestFinished(stop)
  expect(confirmsLeaving()).toBe(false)

  const release = unsaved.add(SESSION, TAB, () => {})
  unsaved.add(OTHER_SESSION, TAB, () => {})
  release()
  expect(confirmsLeaving()).toBe(true)

  stop()
  expect(confirmsLeaving()).toBe(false)
})
