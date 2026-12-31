// @vitest-environment jsdom
/** Which tabs ask before their draft is dropped, how each question settles, and when the browser confirms leaving the page. */
import { expect, it, onTestFinished, vi } from 'vitest'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { UnsavedTabs } from '../src/client/unsaved.ts'

const [TAB, SECOND_TAB] = ['tab-1', 'tab-2'] as [TabId, TabId]
const [SESSION, OTHER_SESSION] = ['s-1', 's-2'] as [SessionId, SessionId]
const confirmsLeaving = (): boolean => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
const controls = () => ({ setAsking: vi.fn(), discard: vi.fn() })

it.each([true, false])('asks only in the unsaved tab of the Session, settles %s, and leaves discarding to the caller', async (confirmed) => {
  const unsaved = new UnsavedTabs()
  const tab = controls()
  const release = unsaved.add(SESSION, TAB, tab)
  expect(unsaved.confirm(OTHER_SESSION, TAB)).toBeUndefined()
  expect(tab.setAsking).not.toHaveBeenCalled()
  const answer = unsaved.confirm(SESSION, TAB)
  unsaved.answer(OTHER_SESSION, TAB, !confirmed)
  expect(tab.setAsking).toHaveBeenLastCalledWith(true)
  unsaved.answer(SESSION, TAB, confirmed)
  await expect(answer).resolves.toBe(confirmed)
  expect(tab.setAsking).toHaveBeenLastCalledWith(false)
  unsaved.answer(SESSION, TAB, !confirmed)
  unsaved.discard(OTHER_SESSION, TAB)
  expect(tab.discard).not.toHaveBeenCalled()
  unsaved.discard(SESSION, TAB)
  expect(tab.discard).toHaveBeenCalledOnce()
  release()
  expect(unsaved.confirm(SESSION, TAB)).toBeUndefined()
})

it.each([true, false])('settles an open question as %s when the record ends, and ignores later releases', async (clean) => {
  const unsaved = new UnsavedTabs()
  const release = unsaved.add(SESSION, TAB, controls())
  const answer = unsaved.confirm(SESSION, TAB)
  release(clean)
  release(!clean)
  await expect(answer).resolves.toBe(clean)
})

it('asks in one tab at a time: a later question refuses the earlier one', async () => {
  const unsaved = new UnsavedTabs()
  const [first, second] = [controls(), controls()]
  unsaved.add(SESSION, TAB, first)
  unsaved.add(SESSION, SECOND_TAB, second)
  const earlier = unsaved.confirm(SESSION, TAB)
  const replaced = unsaved.confirm(SESSION, SECOND_TAB)
  await expect(earlier).resolves.toBe(false)
  expect(first.setAsking).toHaveBeenLastCalledWith(false)
  expect(second.setAsking).toHaveBeenLastCalledWith(true)
  const latest = unsaved.confirm(SESSION, SECOND_TAB)
  await expect(replaced).resolves.toBe(false)
  unsaved.answer(SESSION, SECOND_TAB, true)
  await expect(latest).resolves.toBe(true)
})

it('confirms leaving the page while any tab is unsaved, and refuses open questions when the plugin ends', async () => {
  const unsaved = new UnsavedTabs()
  const stop = unsaved.guardPage()
  onTestFinished(stop)
  expect(confirmsLeaving()).toBe(false)
  unsaved.add(SESSION, TAB, controls())()
  unsaved.add(OTHER_SESSION, TAB, controls())
  expect(confirmsLeaving()).toBe(true)
  const answer = unsaved.confirm(OTHER_SESSION, TAB)
  stop()
  await expect(answer).resolves.toBe(false)
  expect(confirmsLeaving()).toBe(false)
  expect(unsaved.confirm(OTHER_SESSION, TAB)).toBeUndefined()
})
