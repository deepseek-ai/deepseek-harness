// @vitest-environment jsdom
/**
 * The retract control and root failure overlay: offered on every durable sent
 * message to a Peer who may rewind a main conversation, disabling controls
 * while a retraction runs, and rendering transient failure Toasts.
 */
import { useSyncExternalStore } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { zh } from '../src/client/locales.ts'
import {
  RetractAction, RewindOverlay, type RetractActionProps, type RewindNotice, type RewindOverlayProps,
} from '../src/client/RetractAction.tsx'

afterEach(cleanup)

const SID = brandString<SessionId>('s1')
const MID = brandString<MessageId>('m2')
const LABEL = '撤回并从此处重来'

function useStoreSelector<T>(store: ObservableSnapshot<T>) {
  return <R,>(selector: (value: T) => R): R =>
    useSyncExternalStore(listener => store.subscribe(listener), () => selector(store.getSnapshot()))
}

function actionFixture(over: {
  origin?: 'subagent' | 'side'
  allowed?: boolean
  retracting?: ReturnType<typeof createSnapshotStore<ReadonlySet<SessionId>>>
  messageId?: MessageId
} = {}) {
  const retracting = over.retracting ?? createSnapshotStore<ReadonlySet<SessionId>>(new Set())
  const retract = vi.fn(async (_messageId: MessageId) => true)
  const byId = { [SID]: { id: SID, ...over.origin === undefined ? {} : { origin: over.origin } } }
  const useAccess = vi.fn((_action: string) => over.allowed ?? true)
  const partial: Partial<RetractActionProps> = {
    sessionId: SID,
    messageId: over.messageId ?? MID,
    retract,
    useRetracting: useStoreSelector(retracting),
    t: makeTranslate(zh),
    useAccess,
    useSessions: selector => selector({ byId } as never),
  }
  return { retract, retracting, useAccess, props: partial as RetractActionProps }
}

function overlayFixture() {
  const notice = createSnapshotStore<RewindNotice | null>(null)
  const dismissNotice = vi.fn(() => { notice.set(null) })
  const partial: Partial<RewindOverlayProps> = {
    useNotice: useStoreSelector(notice),
    dismissNotice,
    t: makeTranslate(zh),
  }
  return { notice, dismissNotice, props: partial as RewindOverlayProps }
}

describe('RetractAction', () => {
  it('retracts on every durable sent message, including the first Turn, and disables all Session controls together while running', () => {
    const retracting = createSnapshotStore<ReadonlySet<SessionId>>(new Set())
    const first = actionFixture({ retracting, messageId: brandString<MessageId>('m1') })
    const second = actionFixture({ retracting, messageId: MID })
    const view = render(<><RetractAction {...first.props} /><RetractAction {...second.props} /></>)
    const [one, two] = view.getAllByRole('button', { name: LABEL })
    expect(one!.querySelector('[data-icon="dsw-icon-trash-outline-regular"]')).not.toBeNull()
    expect(first.useAccess).toHaveBeenCalledWith('rewind/rewind')

    fireEvent.click(one!)
    expect(first.retract).toHaveBeenCalledExactlyOnceWith(brandString<MessageId>('m1'))

    act(() => { retracting.set(new Set([SID])) })
    expect(one!.hasAttribute('disabled')).toBe(true)
    expect(two!.hasAttribute('disabled')).toBe(true)

    act(() => { retracting.set(new Set()) })
    expect(one!.hasAttribute('disabled')).toBe(false)
  })

  it.each([
    { name: 'a Peer who may not rewind', over: { allowed: false } },
    { name: 'a subagent conversation', over: { origin: 'subagent' as const } },
    { name: 'a side conversation', over: { origin: 'side' as const } },
  ])('renders nothing for $name', ({ over }) => {
    const b = actionFixture(over)
    const view = render(<RetractAction {...b.props} />)
    expect(view.container.innerHTML).toBe('')
  })
})

describe('RewindOverlay', () => {
  it('renders nothing while idle and dismisses transient failure Toasts on completion', async () => {
    vi.useFakeTimers()
    try {
      const b = overlayFixture()
      const view = render(<RewindOverlay {...b.props} />)
      expect(view.container.innerHTML).toBe('')

      act(() => { b.notice.set({ serial: 1, key: 'noTurn' }) })
      expect(screen.getByText('这条消息之前没有已完成的轮次')).toBeDefined()

      await act(async () => { vi.runAllTimers() })
      expect(b.dismissNotice).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })
})
