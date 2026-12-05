// @vitest-environment jsdom
/**
 * The retract control: offered after the first Turn only to a Peer who may
 * rewind a main conversation, disabled together with the Session's other
 * controls while a retraction runs, and reporting a failure beside the control
 * that asked while keeping its action row revealed.
 */
import { useSyncExternalStore } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ConversationLocation, TurnLocation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { zh } from '../src/client/locales.ts'
import { RetractAction, type RetractActionProps } from '../src/client/RetractAction.tsx'

afterEach(cleanup)

const SID = brandString<SessionId>('s1')
const MID = brandString<MessageId>('m2')
const LABEL = '撤回并从此处重来（这条消息及之后的内容归档）'

const turnLocation = (turn: number): ConversationLocation => ({
  kind: 'turn',
  turn: { turn, start: undefined, end: undefined, status: 'closed', steps: [], data: {} as TurnLocation['data'] },
})

/** The entry's in-flight Session set as the registration keeps it: one store shared by every control. */
function inFlight() {
  const store = createSnapshotStore<ReadonlySet<SessionId>>(new Set())
  return {
    useRetracting: <R,>(selector: (ids: ReadonlySet<SessionId>) => R): R =>
      useSyncExternalStore(listener => store.subscribe(listener), () => selector(store.getSnapshot())),
    set: (ongoing: boolean) => { store.set(ongoing ? new Set([SID]) : new Set()) },
  }
}

function props(over: {
  origin?: 'subagent' | 'side'
  allowed?: boolean
  location?: ConversationLocation
  flight?: ReturnType<typeof inFlight>
  messageId?: MessageId
} = {}) {
  const outcome = Promise.withResolvers<boolean>()
  const flight = over.flight ?? inFlight()
  const retract = vi.fn((_messageId: MessageId) => { flight.set(true); return outcome.promise.finally(() => { flight.set(false) }) })
  const byId = { [SID]: { id: SID, ...over.origin === undefined ? {} : { origin: over.origin } } }
  const useAccess = vi.fn((_action: string) => over.allowed ?? true)
  const partial: Partial<RetractActionProps> = {
    sessionId: SID,
    messageId: over.messageId ?? MID,
    location: over.location ?? turnLocation(2),
    retract,
    useRetracting: flight.useRetracting,
    t: makeTranslate(zh),
    useAccess,
    useSessions: selector => selector({ byId } as never),
  }
  return { retract, outcome, flight, useAccess, props: partial as RetractActionProps }
}

describe('RetractAction', () => {
  it('retracts the message on click, stays disabled and revealed while running, and keeps the row revealed while reporting a failure', async () => {
    const b = props({ location: { kind: 'unresolved' } })
    const view = render(<RetractAction {...b.props} />)
    const button = view.getByRole('button', { name: LABEL })
    expect(button.querySelector('[data-icon="dsw-icon-trash-outline-regular"]')).not.toBeNull()
    expect(b.useAccess).toHaveBeenCalledWith('rewind/rewind')
    fireEvent.click(button)
    expect(b.retract).toHaveBeenCalledExactlyOnceWith(MID)
    expect(button.hasAttribute('disabled')).toBe(true)
    expect(button.getAttribute('data-action-ongoing')).toBe('true')
    fireEvent.click(button)
    expect(b.retract).toHaveBeenCalledOnce()
    await act(async () => { b.outcome.resolve(false) })
    expect(button.hasAttribute('disabled')).toBe(false)
    expect(button.getAttribute('data-action-ongoing')).toBe('true')
    expect(view.getByRole('status').textContent).toBe('无法撤回这条消息')
    // The next attempt clears the earlier report.
    fireEvent.click(button)
    expect(view.queryByRole('status')).toBeNull()
  })

  it('disables the Session\'s other controls while one of them retracts, and reports the failure only beside the one that asked', async () => {
    const flight = inFlight()
    const first = props({ flight })
    const second = props({
      flight,
      messageId: brandString<MessageId>('m3'),
      location: {
        kind: 'step',
        turn: { turn: 3, start: undefined, end: undefined, status: 'closed', steps: [], data: {} as TurnLocation['data'] },
        step: { turn: 3, step: 1, start: undefined, end: undefined, status: 'closed', data: {} as never },
      },
    })
    const view = render(<><RetractAction {...first.props} /><RetractAction {...second.props} /></>)
    const [one, other] = view.getAllByRole('button', { name: LABEL })
    fireEvent.click(one!)
    expect(other!.hasAttribute('disabled')).toBe(true)
    expect(other!.getAttribute('data-action-ongoing')).toBe('true')
    fireEvent.click(other!)
    expect(second.retract).not.toHaveBeenCalled()
    await act(async () => { first.outcome.resolve(false) })
    expect(one!.hasAttribute('disabled')).toBe(false)
    expect(other!.hasAttribute('disabled')).toBe(false)
    expect(one!.getAttribute('data-action-ongoing')).toBe('true')
    expect(other!.hasAttribute('data-action-ongoing')).toBe(false)
    expect(view.getAllByRole('status')).toHaveLength(1)
    expect(one!.nextElementSibling?.getAttribute('role')).toBe('status')
    expect(other!.nextElementSibling).toBeNull()
  })

  it('keeps the control available and unpinned after a retraction that opened the child', async () => {
    const b = props()
    const view = render(<RetractAction {...b.props} />)
    const button = view.getByRole('button', { name: LABEL })
    fireEvent.click(button)
    await act(async () => { b.outcome.resolve(true) })
    expect(button.hasAttribute('disabled')).toBe(false)
    expect(button.hasAttribute('data-action-ongoing')).toBe(false)
    expect(view.queryByRole('status')).toBeNull()
  })

  it('lets a retraction settle after the control unmounted, as the child replacing the conversation unmounts it', async () => {
    const b = props()
    const view = render(<RetractAction {...b.props} />)
    fireEvent.click(view.getByRole('button', { name: LABEL }))
    view.unmount()
    await act(async () => { b.outcome.resolve(false) })
    expect(view.container.innerHTML).toBe('')
  })

  it.each([
    { name: 'a Peer who may not rewind', over: { allowed: false } },
    { name: 'a subagent conversation', over: { origin: 'subagent' as const } },
    { name: 'a side conversation', over: { origin: 'side' as const } },
    { name: 'a message in the first Turn', over: { location: turnLocation(1) } },
    { name: 'a Session-level message outside every Turn', over: { location: { kind: 'session' } as ConversationLocation } },
  ])('renders nothing for $name', ({ over }) => {
    const b = props(over)
    const view = render(<RetractAction {...b.props} />)
    expect(view.container.innerHTML).toBe('')
  })
})
