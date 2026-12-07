// @vitest-environment jsdom
/** The new file preview switch follows the accepted Host value and reports refused or failed writes. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { SettingsRow, type NewFilePreviewSettings } from '../src/client/source/SettingsRow.tsx'
import { en } from '../src/client/source/locales.ts'

afterEach(cleanup)
type Props = Parameters<typeof SettingsRow>[0]

function fixture(snapshot: Partial<ConfigFormSnapshot<NewFilePreviewSettings>> = {}) {
  let current: ConfigFormSnapshot<NewFilePreviewSettings> = {
    status: 'ready', value: { newFilePreview: false }, base: {}, user: {}, revision: 0, writable: true, ...snapshot,
  }
  const listeners = new Set<() => void>()
  const form = {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  const setEnabled = vi.fn(async (newFilePreview: boolean) => {
    current = { ...current, value: { newFilePreview } }
    for (const listener of listeners) listener()
    return true
  })
  const props = { useNewFilePreview: bindSnapshotSelector(form), setEnabled, t: makeTranslate(en) } as Props
  return { props, setEnabled }
}

it('shows the accepted value with its copy and writes a toggle', async () => {
  const { props, setEnabled } = fixture()
  render(<SettingsRow {...props} />)
  expect(screen.getByText(en['settings.title'])).toBeTruthy()
  const toggle = screen.getByRole('switch', { name: en['settings.title'] })
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle)
  await waitFor(() => { expect(toggle.getAttribute('aria-checked')).toBe('true') })
  expect(setEnabled).toHaveBeenCalledWith(true)
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['refused', 'rejected'] as const)('keeps the accepted value and reports a %s write', async (failure) => {
  const { props, setEnabled } = fixture()
  if (failure === 'refused') setEnabled.mockResolvedValueOnce(false)
  else setEnabled.mockRejectedValueOnce(new Error('Disconnected'))
  render(<SettingsRow {...props} />)
  fireEvent.click(screen.getByRole('switch'))
  expect((await screen.findByRole('alert')).textContent).toBe(en['settings.error'])
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')
})

it('disables the switch while a write is pending and until the Host value is ready and writable', async () => {
  const { props, setEnabled } = fixture()
  const pending = Promise.withResolvers<boolean>()
  setEnabled.mockReturnValueOnce(pending.promise)
  render(<SettingsRow {...props} />)
  fireEvent.click(screen.getByRole('switch'))
  await waitFor(() => { expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true) })
  pending.resolve(true)
  await waitFor(() => { expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(false) })
  cleanup()
  for (const snapshot of [{ status: 'loading' as const, value: undefined }, { writable: false }]) {
    const view = render(<SettingsRow {...fixture(snapshot).props} />)
    expect(view.getByRole('switch').hasAttribute('disabled')).toBe(true)
    view.unmount()
  }
})
