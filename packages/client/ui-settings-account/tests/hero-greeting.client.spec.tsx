// @vitest-environment jsdom
/** Account greeting layer of the blank-home headline. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { AccountDetails, AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { HeroGreeting } from '../src/client/HeroGreeting.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** The default headline the layer wraps. */
const DEFAULT_HEADLINE = 'Into the Unknown'

/**
 * @param hour - device-local hour.
 * @param minute - minute of that hour, which picks the daytime line.
 * @param second - second of that minute; 1 greets and 5 does not.
 * @returns that device-local time on an arbitrary day.
 */
function at(hour: number, minute = 30, second = 1): Date {
  return new Date(2026, 11, 10, hour, minute, second)
}

/**
 * @param status - Host account state, or undefined before the account stream responds.
 * @param profile - profile query outcome, or undefined while it loads.
 * @returns the account snapshot the layer observes.
 */
function account(status: AccountView['status'] | undefined, profile?: AccountDetails['profile']): AccountSnapshot {
  const view: AccountView = { status: status ?? 'signed-out', attempt: null, links: { usageUrl: '', topUpUrl: '' } }
  return {
    view: status === undefined ? undefined : view,
    details: profile === undefined ? undefined : { profile },
    avatar: undefined, failed: false,
  }
}

/** A signed-in account whose profile, with a name and a contact, has loaded. */
const SIGNED_IN = account('credential-stored', { status: 'ready', value: { id: null, name: '小鲸', contact: '138******00' } })

/**
 * Mount the layer around the default headline the way the headline slot does, with the device clock at `time`.
 * @param snapshot - account state the layer observes.
 * @param time - device-local time the home appears.
 * @param copy - account dictionary of the active language.
 * @returns the rendered view and a rerender with a new account state.
 */
function mount(snapshot: AccountSnapshot, time: Date, copy: typeof en | typeof zh = zh) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(time)
  const element = (current: AccountSnapshot) => (
    <HeroGreeting t={makeTranslate(copy)} useAccount={selector => selector(current)}>
      <span>{DEFAULT_HEADLINE}</span>
    </HeroGreeting>
  )
  const view = render(element(snapshot))
  return { view, rerender: (current: AccountSnapshot) => { view.rerender(element(current)) } }
}

/**
 * @param snapshot - account state the layer observes.
 * @param time - device-local time the home appears.
 * @param copy - account dictionary of the active language.
 * @returns everything that home's headline shows.
 */
function headlineOf(snapshot: AccountSnapshot, time: Date, copy: typeof en | typeof zh = zh): string | null {
  const text = mount(snapshot, time, copy).view.container.textContent
  cleanup()
  return text
}

it.each([
  [0, 0, '夜深了，在想什么？'], [4, 59, '夜深了，在想什么？'],
  [5, 0, '早上好，带着好奇心出发吧'], [10, 59, '早上好，带着好奇心出发吧'],
  [11, 0, '今天想创造什么？'], [17, 59, '欢迎回来，有新想法了吗？'],
  [18, 0, '一起探索智能的边界'], [23, 59, '一起探索智能的边界'],
])('greets a signed-in account in place of the default headline at %i:%i', (hour, minute, greeting) => {
  expect(headlineOf(SIGNED_IN, at(hour, minute))).toBe(greeting)
})

it.each([
  [2, "What's on your mind tonight?"],
  [8, 'Good morning, let curiosity lead the way'],
  [14, 'What do you want to create today?'],
  [20, "Let's explore the edges of intelligence"],
])('greets in the active language at %i:30', (hour, greeting) => {
  expect(headlineOf(SIGNED_IN, at(hour), en)).toBe(greeting)
})

it.each([
  [0, '今天想创造什么？'],
  [1, '开始深度求索吧'],
  [2, '欢迎回来，有新想法了吗？'],
  [3, '今天想创造什么？'],
])('rotates the three daytime lines by the minute the home appears in, here minute %i', (minute, greeting) => {
  expect(headlineOf(SIGNED_IN, at(14, minute))).toBe(greeting)
})

it.each([
  [0, 'What do you want to create today?'],
  [1, 'Time for a deep dive'],
  [2, 'Welcome back, got a new idea?'],
])('rotates the daytime lines in the active language, here minute %i', (minute, greeting) => {
  expect(headlineOf(SIGNED_IN, at(14, minute), en)).toBe(greeting)
})

it('greets a home that appeared in the first three of every ten seconds', () => {
  const greeted = Array.from({ length: 60 }, (_, second) => headlineOf(SIGNED_IN, at(8, 30, second)) !== DEFAULT_HEADLINE)
  expect(greeted.slice(0, 10)).toEqual([true, true, true, false, false, false, false, false, false, false])
  expect(greeted.filter(Boolean)).toHaveLength(18)
})

it.each([
  ['while the profile loads', account('credential-stored')],
  ['when the profile could not be read', account('credential-stored', { status: 'failed' })],
  ['without the profile name once the profile has loaded', SIGNED_IN],
])('greets a signed-in account %s', (_case, snapshot) => {
  expect(headlineOf(snapshot, at(8))).toBe('早上好，带着好奇心出发吧')
})

it.each([
  ['before the account stream responds', account(undefined)],
  ['while signed out', account('signed-out')],
  ['for a signed-out account that still holds a profile', { ...SIGNED_IN, view: account('signed-out').view }],
])('keeps the default headline %s', (_case, snapshot) => {
  expect(headlineOf(snapshot, at(8))).toBe(DEFAULT_HEADLINE)
})

it('greets once the account is signed in and returns to the default headline on sign-out', () => {
  const { view, rerender } = mount(account(undefined), at(8))
  expect(view.container.textContent).toBe(DEFAULT_HEADLINE)
  rerender(account('credential-stored'))
  expect(view.container.textContent).toBe('早上好，带着好奇心出发吧')
  rerender(account('signed-out'))
  expect(view.container.textContent).toBe(DEFAULT_HEADLINE)
})

it('decides once, when the home appears, whether it greets and with which line', () => {
  const greeted = mount(SIGNED_IN, at(8))
  vi.setSystemTime(at(14))
  greeted.rerender(SIGNED_IN)
  expect(greeted.view.container.textContent).toBe('早上好，带着好奇心出发吧')
  cleanup()
  const daytime = mount(SIGNED_IN, at(14, 0))
  vi.setSystemTime(at(14, 1))
  daytime.rerender(SIGNED_IN)
  expect(daytime.view.container.textContent).toBe('今天想创造什么？')
  cleanup()
  const plain = mount(SIGNED_IN, at(8, 30, 5))
  vi.setSystemTime(at(8))
  plain.rerender(SIGNED_IN)
  expect(plain.view.container.textContent).toBe(DEFAULT_HEADLINE)
})
