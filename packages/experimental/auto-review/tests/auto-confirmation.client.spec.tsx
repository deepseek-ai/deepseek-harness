// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { AutoConfirmation, type AutoConfirmationProps } from '../src/client/AutoConfirmation.tsx'
import { en } from '../src/client/locales.ts'

const t = makeTranslate(en) as AutoConfirmationProps['t']
const COST = 'Using the same model as the conversation adds 40–80% in token costs'

afterEach(cleanup)

function mount(model: string | null | undefined, navigable: boolean) {
  const reviewModel = createSnapshotStore<string | null | undefined>(model)
  const settingsNavigation = createSnapshotStore(navigable)
  const steps: string[] = []
  const dismiss = vi.fn(() => { steps.push('dismiss') })
  const openSettings = vi.fn(() => { steps.push('open') })
  const view = render(
    <AutoConfirmation
      dismiss={dismiss}
      openSettings={openSettings}
      useReviewModel={bindSnapshotSelector(reviewModel)}
      useSettingsNavigation={bindSnapshotSelector(settingsNavigation)}
      t={t}
    />,
  )
  return { view, reviewModel, settingsNavigation, steps }
}

describe('Auto confirmation content', () => {
  it('names the review model, the Session model when none is fixed, above the cost note', () => {
    const { view, reviewModel } = mount(null, true)
    expect(view.container.textContent).toBe(`Review model:Same as conversationOpen settings${COST}`)
    act(() => { reviewModel.set('Flash') })
    expect(view.container.textContent).toBe(`Review model:FlashOpen settings${COST}`)
  })

  it('shows only the cost note while the settings are unknown', () => {
    const { view, reviewModel } = mount(undefined, true)
    expect(view.container.textContent).toBe(COST)
    expect(view.queryByRole('button')).toBeNull()
    act(() => { reviewModel.set(null) })
    expect(view.getByRole('button', { name: 'Open settings' })).toBeTruthy()
  })

  it('closes the dialog before opening the settings', () => {
    const { view, steps } = mount('Flash', true)
    fireEvent.click(view.getByRole('button', { name: 'Open settings' }))
    expect(steps).toEqual(['dismiss', 'open'])
  })

  it('offers no settings action while the Plugins page is unreachable', () => {
    const { view, settingsNavigation } = mount('Flash', false)
    expect(view.container.textContent).toBe(`Review model:Flash${COST}`)
    expect(view.queryByRole('button')).toBeNull()
    act(() => { settingsNavigation.set(true) })
    expect(view.getByRole('button', { name: 'Open settings' })).toBeTruthy()
  })
})
