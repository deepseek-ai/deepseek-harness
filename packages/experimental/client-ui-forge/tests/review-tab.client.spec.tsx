// @vitest-environment jsdom
/** The review tab body and title under their resource seats. */
import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { reviewAddress } from '../src/client/review-address.ts'
import { ReviewTabBody, ReviewTabTitle, type ReviewTabBodyProps, type ReviewTabTitleProps } from '../src/client/ReviewTab.tsx'

const URL = 'https://github.com/octo/demo/pull/7'
afterEach(() => { document.body.innerHTML = '' })

describe('ReviewTabBody', () => {
  it('renders the detail Factory for the address URL with tab placement', () => {
    const renderFactorySlot = vi.fn(() => <div data-detail="" />)
    const props = {
      useTabInfo: () => ({ tab: { contentId: reviewAddress(URL), title: 'Review #7', visible: true, id: 'tab-1' } }),
      renderFactorySlot,
    } as never as ReviewTabBodyProps
    const view = render(<ReviewTabBody {...props} />)
    expect(renderFactorySlot).toHaveBeenCalledWith('forge.review.detail', { url: URL, placement: 'tab', visible: true, tabId: 'tab-1' })
    expect(view.container.querySelector('[data-detail]')).not.toBeNull()
  })

  it('refuses an address the type did not claim', () => {
    const props = {
      useTabInfo: () => ({ tab: { contentId: 'dsh-resource://forge-review/bad', title: 'bad' } }),
      renderFactorySlot: vi.fn(),
    } as never as ReviewTabBodyProps
    expect(() => render(<ReviewTabBody {...props} />)).toThrow('not a review address')
  })
})

describe('ReviewTabTitle', () => {
  it('shows the current-language title and glyph for the address', () => {
    const props = {
      useTabInfo: () => ({ tab: { contentId: reviewAddress(URL), title: 'captured' } }),
      t: makeTranslate(en),
    } as never as ReviewTabTitleProps
    const view = render(<ReviewTabTitle {...props} />)
    expect(view.container.textContent).toBe('Review #7')
    expect(view.container.querySelector('svg')).not.toBeNull()
  })

  it('keeps the captured title for an address the type did not claim', () => {
    const props = {
      useTabInfo: () => ({ tab: { contentId: 'dsh-resource://forge-review/bad', title: 'captured' } }),
      t: makeTranslate(en),
    } as never as ReviewTabTitleProps
    const view = render(<ReviewTabTitle {...props} />)
    expect(view.container.textContent).toBe('captured')
  })
})
