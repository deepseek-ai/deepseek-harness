// @vitest-environment jsdom
/**
 * ReferenceChip visual face: icon selection per appearance, the trigger
 * marker fallback, label truncation container, and invalid styling.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import css from '../src/client/input/editor/ReferenceChip.module.css'
import { ReferenceChip, type ReferenceChipProps } from '../src/client/input/editor/ReferenceChip.tsx'

afterEach(cleanup)

const fallback: ReferenceChipProps['renderSlot'] = (_key, _owner, options) => options?.fallback

describe('ReferenceChip', () => {
  it('renders the source icon with the reference ID and draft icon placement', () => {
    const renderSlot = vi.fn(() => <span data-testid="tab-icon" />)
    const { container, getByTestId } = render(
      <ReferenceChip renderSlot={renderSlot} source="tabs" reference="tab-42" label="Notes" appearance="browser-tab" invalid={false} />,
    )
    expect(renderSlot).toHaveBeenCalledWith(
      'conversation.input.reference.icon',
      { reference: 'tab-42', size: 14, className: css.icon },
      expect.objectContaining({ entryKey: 'tabs' }),
    )
    expect(getByTestId('tab-icon')).toBeTruthy()
    expect(container.querySelector('svg')).toBeNull()
  })

  it('supplies the default icon when the source has no matching entry', () => {
    const { container } = render(
      <ReferenceChip renderSlot={fallback} source="tabs" reference="tab-42" label="Notes" appearance="browser-tab" invalid={false} />,
    )
    expect(container.querySelector('svg')).not.toBeNull()
  })

  it('renders the domain icon and the label', () => {
    const { container, getByTitle } = render(
      <ReferenceChip renderSlot={fallback} source="session" reference="Research notes" label="Research notes" appearance="session" invalid={false} />,
    )
    expect(getByTitle('Research notes')).toBeTruthy()
    expect(container.querySelector('svg')).not.toBeNull()
    expect(container.textContent).toBe('Research notes')
  })

  it('falls back to the trigger marker without an appearance', () => {
    const { container } = render(
      <ReferenceChip renderSlot={fallback} source="skill" reference="commit-helper" label="commit-helper" invalid={false} />,
    )
    expect(container.querySelector('svg')).toBeNull()
    expect(container.textContent).toBe('@commit-helper')
  })

  it('marks invalid references and shows the default icon without querying the source', () => {
    const renderSlot = vi.fn(() => null)
    const { container } = render(
      <ReferenceChip renderSlot={renderSlot} source="file" reference="gone" label="gone" appearance="folder" invalid />,
    )
    expect(renderSlot).not.toHaveBeenCalled()
    expect(container.querySelector('svg')).not.toBeNull()
    const chip = container.firstElementChild
    expect(chip).not.toBeNull()
    expect([...(chip?.classList ?? [])].some(name => name.includes('invalid'))).toBe(true)
  })
})
