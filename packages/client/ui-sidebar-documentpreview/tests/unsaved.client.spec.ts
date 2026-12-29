// @vitest-environment jsdom
/** Which tabs ask before they close, which Sessions they keep, and when the browser confirms leaving the page. */
import { expect, it, onTestFinished, vi } from 'vitest'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { UnsavedTabs } from '../src/client/unsaved.ts'
import { sessionHolds } from './fixtures.client.ts'

const TAB = 'tab-1' as TabId
const SECOND_TAB = 'tab-2' as TabId
const SESSION = 's-1' as SessionId
const OTHER_SESSION = 's-2' as SessionId

/** Whether the browser would confirm before unloading the page. */
function confirmsLeaving(): boolean {
  return !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
}

it('asks in the unsaved tab of the same Session only, until its changes are gone', () => {
  const unsaved = new UnsavedTabs(sessionHolds())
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
  const unsaved = new UnsavedTabs(sessionHolds())
  const first = vi.fn()
  const second = vi.fn()
  unsaved.add(SESSION, TAB, first)
  unsaved.add(SESSION, SECOND_TAB, second)
  unsaved.ask(SESSION, TAB)
  unsaved.ask(SESSION, SECOND_TAB)
  expect(first).toHaveBeenLastCalledWith(false)
  expect(second).toHaveBeenLastCalledWith(true)
})

it('keeps the Session of each unsaved tab, without its connection, until the tab or the plugin ends the record', () => {
  const sessions = sessionHolds()
  const unsaved = new UnsavedTabs(sessions)
  const stop = unsaved.guardPage()
  const release = unsaved.add(SESSION, TAB, () => {})
  unsaved.add(SESSION, SECOND_TAB, () => {})
  unsaved.add(OTHER_SESSION, TAB, () => {})
  expect(sessions.retain).toHaveBeenCalledWith(SESSION, { source: 'unsavedFile', connection: false })
  release()
  expect(sessions.held).toEqual([SESSION, OTHER_SESSION])
  stop()
  expect(sessions.held).toEqual([])
})

it('confirms leaving the page while any tab is unsaved', () => {
  const unsaved = new UnsavedTabs(sessionHolds())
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
