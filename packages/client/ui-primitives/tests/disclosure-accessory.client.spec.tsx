// @vitest-environment jsdom
/** Accessory content an ancestor supplies to the disclosure rows beneath it. */
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DisclosureAccessoryProvider, DisclosureRow } from '../src/client/index.ts'

afterEach(cleanup)

const mark = <span data-testid="mark">Reviewed</span>

function row(props: Partial<Parameters<typeof DisclosureRow>[0]> = {}) {
  return (
    <DisclosureRow icon={null} title="Read" open={false} expandable expandOnRowClick onToggle={() => {}} {...props} />
  )
}

describe('DisclosureAccessoryProvider', () => {
  it('shows its content after the header line of a row, outside the disclosure target', () => {
    const onToggle = vi.fn()
    const view = render(<DisclosureAccessoryProvider accessory={mark}>{row({ onToggle })}</DisclosureAccessoryProvider>)
    const shown = view.getByTestId('mark')
    const line = view.getByRole('button', { name: 'Read' })
    expect(shown.closest('[role="button"]')).toBeNull()
    expect(line.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(shown.closest('[data-disclosure-header]')).toBe(line.parentElement)
    fireEvent.click(shown)
    expect(onToggle).not.toHaveBeenCalled()
    fireEvent.click(line)
    expect(onToggle).toHaveBeenCalledOnce()
  })

  it('marks the header as having an accessory under scoped content so the title row ends at its content', () => {
    const hasAccessory = (element: ReturnType<typeof row>) => {
      const view = render(element)
      const marked = view.container.querySelector('[data-disclosure-header]')!.hasAttribute('data-has-accessory')
      view.unmount()
      return marked
    }
    expect(hasAccessory(row())).toBe(false)
    expect(hasAccessory(<DisclosureAccessoryProvider accessory={mark}>{row()}</DisclosureAccessoryProvider>)).toBe(true)
    expect(hasAccessory(<DisclosureAccessoryProvider accessory={null}>{row()}</DisclosureAccessoryProvider>)).toBe(false)
    expect(hasAccessory(row({ headerAccessory: <button type="button">Open</button> }))).toBe(true)
  })

  it('extends the title row over the blank part of its header line only for a row-click disclosure under scoped content', () => {
    // jsdom has no hit testing; the attribute selects the stylesheet rule that extends the row's pointer target.
    const blankExpands = (element: ReturnType<typeof row>) => {
      const view = render(element)
      const marked = view.container.querySelector('[data-disclosure-header]')!.hasAttribute('data-blank-expands')
      view.unmount()
      return marked
    }
    expect(blankExpands(<DisclosureAccessoryProvider accessory={mark}>{row()}</DisclosureAccessoryProvider>)).toBe(true)
    expect(blankExpands(row({ headerAccessory: <button type="button">Open</button> }))).toBe(false)
    expect(blankExpands(<DisclosureAccessoryProvider accessory={mark}>{row({ expandOnRowClick: false })}</DisclosureAccessoryProvider>))
      .toBe(false)
  })

  it('places its content between the title row and the accessory the row owner supplies', () => {
    const view = render(
      <DisclosureAccessoryProvider accessory={mark}>
        {row({ headerAccessory: <button type="button">Open</button> })}
      </DisclosureAccessoryProvider>,
    )
    const seat = view.getByTestId('mark').closest('[data-disclosure-accessory]')
    expect(seat?.previousElementSibling).toBe(view.container.querySelector('[data-disclosure-row]'))
    expect(seat?.nextElementSibling).toBe(view.getByRole('button', { name: 'Open' }))
  })

  it('supplies nothing to the rows inside an expanded body', () => {
    const view = render(
      <DisclosureAccessoryProvider accessory={mark}>
        {row({ open: true, children: row({ title: 'Nested' }) })}
      </DisclosureAccessoryProvider>,
    )
    expect(view.getAllByTestId('mark')).toHaveLength(1)
    expect(view.getByTestId('mark').closest('[data-disclosure-header]')?.textContent).toContain('Read')
  })

  it('renders no seat without a provider or with null content, and lets a nested provider replace the content', () => {
    const bare = render(row())
    expect(bare.container.querySelector('[data-disclosure-accessory]')).toBeNull()
    bare.unmount()
    const view = render(
      <DisclosureAccessoryProvider accessory={mark}>
        <DisclosureAccessoryProvider accessory={null}>{row()}</DisclosureAccessoryProvider>
        <DisclosureAccessoryProvider accessory={<span data-testid="inner">Inner</span>}>
          {row({ title: 'Inner row' })}
        </DisclosureAccessoryProvider>
      </DisclosureAccessoryProvider>,
    )
    expect(view.queryByTestId('mark')).toBeNull()
    expect(view.container.querySelectorAll('[data-disclosure-accessory]')).toHaveLength(1)
    expect(view.getByTestId('inner').closest('[data-disclosure-accessory]')?.previousElementSibling)
      .toBe(view.getByRole('button', { name: 'Inner row' }))
  })
})
