// @vitest-environment jsdom
/** Fold coordination belongs to its viewport; ordinary searchable hiding stays immediate. */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChatViewport } from '../src/client/chat/use-chat-viewport.ts'
import { ScrollFollow } from '../src/client/chat/use-scroll-follow.ts'
import { useSearchableHidden } from '../src/client/chat/searchable-hidden.ts'

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { cleanup(); vi.useRealTimers() })

function viewport() {
  const list = document.createElement('div')
  const column = document.createElement('div')
  const row = document.createElement('div')
  const spacer = document.createElement('div')
  spacer.dataset.chatTurnSpacer = ''
  Object.defineProperty(row, 'offsetHeight', { value: 80 })
  column.append(row)
  list.append(column, spacer)
  document.body.append(list)
  const owner = new ChatViewport()
  owner.attach(list, column)
  const unbind = owner.bindReader({ follow: new ScrollFollow(false, 25), landedAtTail: vi.fn(), pending: () => false })
  return { list, row, spacer, owner, dispose: () => { unbind(); owner.detach(); list.remove() } }
}

it('isolates fold anchoring and batch room between viewports', async () => {
  const first = viewport()
  const second = viewport()
  try {
    first.owner.motion.collapse(first.row, () => { first.row.hidden = true })
    await Promise.resolve()
    expect(first.list.style.overflowAnchor).toBe('none')
    expect(first.spacer.style.height).toBe('80px')
    expect(second.list.style.overflowAnchor).toBe('')
    expect(second.spacer.style.height).toBe('')
  } finally {
    first.dispose()
    second.dispose()
  }
  expect(vi.getTimerCount()).toBe(0)
})

it('sets its scrollport for the tail and for folds, and leaves it clean on detach', async () => {
  const test = viewport()
  const anchoring = () => test.list.style.overflowAnchor
  try {
    expect(anchoring()).toBe('')
    test.owner.setFollowing(true)
    expect(anchoring()).toBe('none')
    test.owner.motion.collapse(test.row, () => { test.row.hidden = true })
    await Promise.resolve()
    test.owner.setFollowing(false)
    expect(anchoring()).toBe('none')
    test.owner.motion.clear()
    expect(anchoring()).toBe('')
    test.owner.setFollowing(true)
    expect(test.list.style.overscrollBehaviorY).toBe('none')
    test.owner.detach()
    expect([anchoring(), test.list.style.overscrollBehaviorY]).toEqual(['', ''])
    test.owner.attach(test.list, test.list.firstElementChild as HTMLElement)
    expect([anchoring(), test.list.style.overscrollBehaviorY]).toEqual(['none', 'none'])
  } finally {
    test.dispose()
  }
})

function Searchable({ hidden }: { hidden: boolean }) {
  const ref = useSearchableHidden(hidden, () => {})
  return <div ref={ref} data-testid="row">Details</div>
}

it('keeps ordinary searchable hiding immediate inside a motion-enabled parent', () => {
  const view = render(<div data-chat-motion=""><Searchable hidden={false} /></div>)
  const row = view.getByTestId('row')
  Object.defineProperty(row, 'offsetHeight', { value: 80 })
  view.rerender(<div data-chat-motion=""><Searchable hidden /></div>)
  expect(row.getAttribute('hidden')).toBe('until-found')
  expect(row.style.transition).toBe('')
  act(() => { vi.runAllTimers() })
})
