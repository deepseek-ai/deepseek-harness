// @vitest-environment jsdom
/** The composer preset notice's dismissal is one browser-local fact shared by every Session. */

import { afterEach, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createComposerNoticeStore, createComposerNoticeYieldStore } from '../src/client/composer-notice-store.ts'

afterEach(() => { localStorage.clear() })

it('reports the notice as not dismissed until it is, and remembers the dismissal across plugin reloads', () => {
  const first = createComposerNoticeStore()
  expect(first.getSnapshot()).toBe(false)

  first.set(true)

  expect(localStorage.getItem('dsh.agent-preset.composer-notice-dismissed')).toBe('true')
  expect(createComposerNoticeStore().getSnapshot()).toBe(true)
})

it('forgets on a plugin reload which Sessions the notice stepped aside in', () => {
  const first = createComposerNoticeYieldStore()
  expect(first.getSnapshot()).toEqual([])

  first.set([brandString<SessionId>('s1')])

  expect(createComposerNoticeYieldStore().getSnapshot()).toEqual([])
  expect(localStorage.length).toBe(0)
})
