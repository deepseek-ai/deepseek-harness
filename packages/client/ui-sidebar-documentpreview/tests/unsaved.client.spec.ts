// @vitest-environment jsdom
/** Which tabs ask before their draft is dropped, how each question settles, and when the browser confirms leaving the page. */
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

function controls() {
  return { setAsking: vi.fn(), discard: vi.fn() }
}

it('asks in the unsaved tab of the same Session only, until its changes are gone', () => {
  const unsaved = new UnsavedTabs()
  const tab = controls()
  const release = unsaved.add(SESSION, TAB, tab)

  expect(unsaved.confirm(OTHER_SESSION, TAB)).toBeUndefined()
  expect(tab.setAsking).not.toHaveBeenCalled()
  expect(unsaved.confirm(SESSION, TAB)).toBeInstanceOf(Promise)
  expect(tab.setAsking).toHaveBeenCalledExactlyOnceWith(true)

  release()
  expect(tab.setAsking).toHaveBeenLastCalledWith(false)
  expect(unsaved.confirm(SESSION, TAB)).toBeUndefined()
})

it.each([true, false])('settles the question with the answer %s, and leaves dropping the draft to whoever asked', async (confirmed) => {
  const unsaved = new UnsavedTabs()
  const tab = controls()
  unsaved.add(SESSION, TAB, tab)
  const answer = unsaved.confirm(SESSION, TAB)
  unsaved.answer(OTHER_SESSION, TAB, !confirmed)
  expect(tab.setAsking).toHaveBeenLastCalledWith(true)
  unsaved.answer(SESSION, TAB, confirmed)
  await expect(answer).resolves.toBe(confirmed)
  expect(tab.setAsking).toHaveBeenLastCalledWith(false)
  // An answer without an open question changes nothing.
  unsaved.answer(SESSION, TAB, !confirmed)
  expect(tab.discard).not.toHaveBeenCalled()

  unsaved.discard(OTHER_SESSION, TAB)
  expect(tab.discard).not.toHaveBeenCalled()
  unsaved.discard(SESSION, TAB)
  expect(tab.discard).toHaveBeenCalledOnce()
})

it.each([
  ['the text is clean again', true],
  ['the draft is gone', false],
])('settles an open question once %s', async (_case, clean) => {
  const unsaved = new UnsavedTabs()
  const release = unsaved.add(SESSION, TAB, controls())
  const answer = unsaved.confirm(SESSION, TAB)
  release(clean)
  release(!clean)
  await expect(answer).resolves.toBe(clean)
})

it('asks in one tab at a time: a later question refuses the earlier one', async () => {
  const unsaved = new UnsavedTabs()
  const first = controls()
  const second = controls()
  unsaved.add(SESSION, TAB, first)
  unsaved.add(SESSION, SECOND_TAB, second)
  const earlier = unsaved.confirm(SESSION, TAB)
  const replaced = unsaved.confirm(SESSION, SECOND_TAB)
  await expect(earlier).resolves.toBe(false)
  expect(first.setAsking).toHaveBeenLastCalledWith(false)
  expect(second.setAsking).toHaveBeenLastCalledWith(true)

  // Asking again in the same tab leaves its dialog open for the new question only.
  const latest = unsaved.confirm(SESSION, SECOND_TAB)
  await expect(replaced).resolves.toBe(false)
  expect(second.setAsking).toHaveBeenLastCalledWith(true)
  unsaved.answer(SESSION, SECOND_TAB, true)
  await expect(latest).resolves.toBe(true)
})

it('confirms leaving the page while any tab is unsaved, and refuses open questions when the plugin ends', async () => {
  const unsaved = new UnsavedTabs()
  const stop = unsaved.guardPage()
  onTestFinished(stop)
  expect(confirmsLeaving()).toBe(false)

  const release = unsaved.add(SESSION, TAB, controls())
  unsaved.add(OTHER_SESSION, TAB, controls())
  release()
  expect(confirmsLeaving()).toBe(true)

  const answer = unsaved.confirm(OTHER_SESSION, TAB)
  stop()
  await expect(answer).resolves.toBe(false)
  expect(confirmsLeaving()).toBe(false)
  expect(unsaved.confirm(OTHER_SESSION, TAB)).toBeUndefined()
})
