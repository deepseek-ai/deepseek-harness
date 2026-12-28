// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { ReviewSettings, type AutoReviewSettings, type ReviewSettingsProps } from '../src/client/ReviewSettings.tsx'

const t = makeTranslate(en) as ReviewSettingsProps['t']
const SETTINGS: AutoReviewSettings = { safeCalls: true }
const SAFE = 'Allow safe calls without review'

function ready(value: AutoReviewSettings, writable = true): ConfigFormSnapshot<AutoReviewSettings> {
  return { status: 'ready', value, base: undefined, user: undefined, revision: 1, writable }
}

function setup(options: {
  settings?: ConfigFormSnapshot<AutoReviewSettings>
  save?: ReviewSettingsProps['save']
} = {}) {
  const settings = createSnapshotStore(options.settings ?? ready(SETTINGS))
  const save = vi.fn(options.save ?? (async () => true))
  const view = render(<ReviewSettings useSettings={bindSnapshotSelector(settings)} save={save} t={t} />)
  return { view, settings, save }
}

afterEach(cleanup)

describe('Auto mode settings', () => {
  it('restores the saved preference and reports a rejected write', async () => {
    const { view } = setup({ save: async () => false })
    const toggle = view.getByRole('switch', { name: SAFE })
    fireEvent.click(toggle)
    expect((await view.findByRole('alert')).textContent).toBe('The setting wasn’t saved')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })

  it('saves the safe-call switch', async () => {
    const { view, save } = setup()
    fireEvent.click(view.getByRole('switch', { name: SAFE }))
    await waitFor(() => { expect(save).toHaveBeenCalledWith(false) })
  })

  it('shows the value being saved and locks the control until the Host answers', async () => {
    const answer = Promise.withResolvers<boolean>()
    const { view } = setup({ save: () => answer.promise })
    const toggle = view.getByRole('switch', { name: SAFE }) as HTMLButtonElement
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(toggle.disabled).toBe(true)
    await act(async () => { answer.resolve(true); await answer.promise })
    await waitFor(() => { expect(toggle.disabled).toBe(false) })
  })

  it('explains read-only, unavailable, and loading configurations', () => {
    const readOnly = setup({ settings: ready(SETTINGS, false) })
    expect(readOnly.view.getByText('Settings are read-only in this deployment')).toBeTruthy()
    expect(readOnly.view.getAllByRole('switch').map(toggle => (toggle as HTMLButtonElement).disabled)).toEqual([true])
    cleanup()
    const unavailable = setup({ settings: { ...ready(SETTINGS), status: 'unavailable', value: undefined } })
    expect(unavailable.view.getByText(/Auto mode settings aren’t available/u)).toBeTruthy()
    cleanup()
    const loading = setup({ settings: { ...ready(SETTINGS), status: 'loading', value: undefined } })
    expect(loading.view.container.textContent).toBe('')
  })
})
