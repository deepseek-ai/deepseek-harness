// @vitest-environment jsdom
import { useCallback, useState, type ComponentProps } from 'react'
import { EMPTY_INBOX_DISPLAY, type SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { QuoteSelectionAction, type SelectionActionOwnerProps } from '../src/client/QuoteSelection.tsx'
import { brandString } from '@deepseek-ai/dsh-brand'

afterEach(cleanup)

type Props = ComponentProps<typeof QuoteSelectionAction>
function props(enabled = true, subagent: SessionSnapshot['subagent'] = null) {
  const inputActions = { insertQuote: vi.fn(() => true) }
  const renderSlot = vi.fn((_name: 'conversation.chat.selection-actions', _owner: SelectionActionOwnerProps) => null)
  const partial: Partial<Props> = {
    trigger: 'selection',
    dismiss: vi.fn(), readText: vi.fn((): string | null => 'Hello world'), clearSelection: vi.fn(),
    inputActions: inputActions as never,
    renderSlot: renderSlot as never,
    useSession: ((selector: (snapshot: SessionSnapshot) => unknown) => selector({ sessionId: brandString<SessionId>('quote-selection'), inbox: EMPTY_INBOX_DISPLAY, running: false, removed: !enabled, openState: 'open', openError: null, hasMore: false, loadingOlder: false, historyLoadStatus: 'idle', historyWasPartial: false, promptError: null, blank: false, subagent, lastAgentError: null, promptAttempted: true, awaitingFirstTurn: false })) as never,
    t: () => 'Quote text',
  }
  const value = partial as Props
  return { value, inputActions, renderSlot }
}

describe('quote action consumer', () => {
  it('inserts DOM text and clears the browser selection only after success', () => {
    const fixture = props()
    const view = render(<QuoteSelectionAction {...fixture.value} />)
    const button = view.getByRole('button', { name: 'Quote text' })
    fireEvent.pointerDown(button)
    fixture.inputActions.insertQuote.mockReturnValueOnce(false)
    fireEvent.click(button)
    expect(fixture.value.dismiss).not.toHaveBeenCalled()
    expect(fixture.value.clearSelection).not.toHaveBeenCalled()
    fireEvent.click(button)
    expect(fixture.inputActions.insertQuote).toHaveBeenLastCalledWith('Hello world')
    expect(fixture.value.clearSelection).toHaveBeenCalledOnce()
    expect(fixture.value.dismiss).toHaveBeenCalledOnce()
    expect(fixture.renderSlot).toHaveBeenCalledWith('conversation.chat.selection-actions', {
      readText: fixture.value.readText,
      clearSelection: fixture.value.clearSelection,
      dismiss: fixture.value.dismiss,
    })
  })

  it('closes an invalidated source without inserting stale text', () => {
    const fixture = props()
    vi.mocked(fixture.value.readText).mockReturnValue(null)
    const view = render(<QuoteSelectionAction {...fixture.value} />)
    fireEvent.click(view.getByRole('button'))
    expect(fixture.inputActions.insertQuote).not.toHaveBeenCalled()
    expect(fixture.value.dismiss).toHaveBeenCalledOnce()
  })

  it('hides the action when its Session is no longer writable', () => {
    const fixture = props(false)
    const view = render(<QuoteSelectionAction {...fixture.value} />)
    expect(view.queryByRole('button')).toBeNull()
    expect(fixture.value.dismiss).toHaveBeenCalledOnce()
  })

  it('allows quoting in continuable subagents and rejects one-shot records', () => {
    const child = {
      address: { parentSessionId: brandString<SessionId>('parent'), childSessionId: brandString<SessionId>('quote-selection'), mode: 'continuable' as const },
    }
    const fixture = props(true, child)
    const view = render(<QuoteSelectionAction {...fixture.value} />)
    expect(view.queryByRole('button')).not.toBeNull()
    view.rerender(<QuoteSelectionAction {...props(true, { ...child, address: { ...child.address, mode: 'one-shot' } }).value} />)
    expect(view.queryByRole('button')).toBeNull()
  })

  it('dismisses the surface when its Session becomes unwritable without reopening it on recovery', () => {
    function Surface({ value }: { value: Props }) {
      const [open, setOpen] = useState(true)
      const dismiss = useCallback(() => { setOpen(false) }, [])
      return open ? <QuoteSelectionAction {...value} dismiss={dismiss} /> : null
    }
    const fixture = props()
    const view = render(<Surface value={fixture.value} />)
    expect(view.queryByRole('button')).not.toBeNull()
    view.rerender(<Surface value={props(false).value} />)
    expect(view.queryByRole('button')).toBeNull()
    view.rerender(<Surface value={fixture.value} />)
    expect(view.queryByRole('button')).toBeNull()
  })

})
