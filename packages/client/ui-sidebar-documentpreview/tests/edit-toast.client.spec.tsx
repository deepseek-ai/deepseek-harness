// @vitest-environment jsdom
/** The app-wide notice of a failed load or save for editing: what it says, how long it stays, and that a repeat restarts it. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { RemoteError, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createEditToastSource, EditToast, type EditToastProps, type EditToastState } from '../src/client/EditToast.tsx'
import { en } from '../src/client/locales.ts'
import type { EditFailure } from '../src/client/store.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function mount() {
  const source = createEditToastSource()
  const { toast } = source.hooks
  const props = {
    useToast: <T,>(select: (value: EditToastState | null) => T): T =>
      select(useSyncExternalStore(listener => toast.subscribe(listener), () => toast.getSnapshot())),
    dismiss: source.dismiss,
    t: makeTranslate(en),
  } as EditToastProps
  render(<EditToast {...props} />)
  return {
    report: (failure: EditFailure) => { act(() => { source.report(failure) }) },
    line: () => screen.queryByRole('alert')?.textContent,
    wait: (ms: number) => { act(() => { vi.advanceTimersByTime(ms) }) },
  }
}

const offline = new RemoteError('gateway/internal', 'offline', {})

it.each([
  [{ kind: 'not-utf8' }, en['error.notUtf8'], 4000],
  [{ kind: 'load', error: offline }, 'Read failed: offline', 6000],
  [{ kind: 'save', error: offline }, 'Save failed: offline', 6000],
] as const)('says why the file could not be edited or saved, and leaves once it has faded: %o', (failure, line, shown) => {
  const h = mount()
  expect(h.line()).toBeUndefined()
  h.report(failure)
  expect(h.line()).toBe(line)
  h.wait(shown - 1)
  expect(h.line()).toBe(line)
  h.wait(1)
  expect(h.line()).toBeUndefined()
})

it('shows the latest failure, and restarts the notice when the same one is reported again', () => {
  const h = mount()
  h.report({ kind: 'load', error: offline })
  h.report({ kind: 'not-utf8' })
  expect(h.line()).toBe(en['error.notUtf8'])
  h.wait(3000)
  h.report({ kind: 'not-utf8' })
  h.wait(3000)
  expect(h.line()).toBe(en['error.notUtf8'])
  h.wait(1000)
  expect(h.line()).toBeUndefined()
})
