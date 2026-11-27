// @vitest-environment jsdom
/** The display setting turns automatic previews on and off for this client. */
import { useSyncExternalStore, type ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SettingsRow } from '../src/client/SettingsRow.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('shows the stored preference and writes the toggled value', () => {
  const enabled = createSnapshotStore(true)
  const dictionary: Record<string, string> = en
  const props = {
    t: (key: string) => dictionary[key] ?? key,
    useEnabled: <S,>(select: (value: boolean) => S): S =>
      select(useSyncExternalStore(listener => enabled.subscribe(listener), () => enabled.getSnapshot())),
    setEnabled: (value: boolean) => { enabled.set(value) },
  } as Partial<ComponentProps<typeof SettingsRow>> as ComponentProps<typeof SettingsRow>
  render(<SettingsRow {...props} />)
  const toggle = screen.getByRole('switch', { name: en.enabled })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(toggle)
  expect(enabled.getSnapshot()).toBe(false)
  expect(toggle.getAttribute('aria-checked')).toBe('false')
})
