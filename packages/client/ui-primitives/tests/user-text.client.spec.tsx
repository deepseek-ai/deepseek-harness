// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReferenceChip } from '../src/client/user-text.tsx'
import css from '../src/client/user-text.module.css'

afterEach(cleanup)

describe('ReferenceChip in user text', () => {
  it('uses the owner icon with the inline size and placement', () => {
    const renderIcon = vi.fn(() => <span data-testid="tab-icon" />)
    const { container, getByTestId } = render(
      <ReferenceChip appearance="browser-tab" label="Notes" title="Notes" renderIcon={renderIcon} />,
    )
    expect(renderIcon).toHaveBeenCalledWith({ size: 16, className: css.refIcon })
    expect(getByTestId('tab-icon')).toBeTruthy()
    expect(container.querySelector('svg')).toBeNull()
  })

  it('uses the appearance icon when the owner returns null', () => {
    const { container } = render(
      <ReferenceChip appearance="browser-tab" label="Notes" title="Notes" renderIcon={() => null} />,
    )
    expect(container.querySelector('svg')).not.toBeNull()
  })
})
