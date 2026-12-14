// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DropZone } from '../src/client/DropZone.tsx'

afterEach(() => { cleanup() })

const RECT = { left: 924, top: 10, width: 516, height: 800 }

/** jsdom lacks DragEvent; attach the transfer and related target a browser would supply. */
function fire(target: Element, kind: 'dragEnter' | 'dragOver' | 'dragLeave' | 'drop', relatedTarget: Node | null = null) {
  const event = createEvent[kind](target)
  const transfer = { dropEffect: 'none' }
  Object.defineProperties(event, { dataTransfer: { value: transfer }, relatedTarget: { value: relatedTarget } })
  fireEvent(target, event)
  return { event, transfer }
}

function mount(options: { quiet?: boolean; raised?: boolean } = {}) {
  const onDrop = vi.fn()
  render(<DropZone rect={RECT} icon={<svg data-testid="glyph" />} label="Open in sidebar" onDrop={onDrop} {...options} />)
  const zone = document.querySelector<HTMLElement>('[data-drop-zone]')!
  return { zone, onDrop }
}

it('covers its rectangle and shows the glyph above the label', () => {
  const { zone } = mount()
  expect([zone.style.left, zone.style.top, zone.style.width, zone.style.height]).toEqual(['924px', '10px', '516px', '800px'])
  const label = screen.getByText('Open in sidebar')
  expect(screen.getByTestId('glyph').compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(['data-active', 'data-quiet', 'data-raised'].filter(name => zone.hasAttribute(name))).toEqual([])
})

it('claims the drag as a copy and takes the active state only while the pointer is over it', () => {
  const { zone } = mount()
  const documentOver = vi.fn()
  document.addEventListener('dragover', documentOver)
  const over = fire(zone, 'dragOver')
  document.removeEventListener('dragover', documentOver)
  expect(over.event.defaultPrevented).toBe(true)
  expect(over.transfer.dropEffect).toBe('copy')
  expect(documentOver).not.toHaveBeenCalled()
  expect(zone.hasAttribute('data-active')).toBe(true)
  // Moving between the zone's own children keeps the active state; leaving the zone clears it.
  fire(zone, 'dragLeave', screen.getByText('Open in sidebar'))
  expect(zone.hasAttribute('data-active')).toBe(true)
  fire(zone, 'dragLeave')
  expect(zone.hasAttribute('data-active')).toBe(false)
  expect(fire(zone, 'dragEnter').transfer.dropEffect).toBe('copy')
  expect(zone.hasAttribute('data-active')).toBe(true)
})

it('reports a drop once, keeps it from document handlers, and leaves the active state', () => {
  const { zone, onDrop } = mount()
  fire(zone, 'dragEnter')
  const documentDrop = vi.fn()
  document.addEventListener('drop', documentDrop)
  const drop = fire(zone, 'drop')
  document.removeEventListener('drop', documentDrop)
  expect(drop.event.defaultPrevented).toBe(true)
  expect(documentDrop).not.toHaveBeenCalled()
  expect(onDrop).toHaveBeenCalledExactlyOnceWith()
  expect(zone.hasAttribute('data-active')).toBe(false)
})

it('hides its card while the pointer is over another zone and shows it again elsewhere', () => {
  const view = render(<>
    <DropZone rect={RECT} icon={<svg />} label="Open in sidebar" onDrop={vi.fn()} />
    <DropZone rect={{ left: 1000, top: 700, width: 400, height: 100 }} icon={<svg />} label="Reference this session"
      quiet raised onDrop={vi.fn()} />
    <p>Chat</p>
  </>)
  const [sidebar, composer] = [...document.querySelectorAll<HTMLElement>('[data-drop-zone]')] as [HTMLElement, HTMLElement]
  const quiet = (): boolean[] => [sidebar, composer].map(zone => zone.hasAttribute('data-quiet'))
  expect(quiet()).toEqual([false, true])

  // Over the composer's zone, or its label, only that zone's card shows.
  fire(composer, 'dragEnter')
  expect(quiet()).toEqual([true, true])
  expect([sidebar, composer].map(zone => zone.hasAttribute('data-active'))).toEqual([false, true])
  fire(screen.getByText('Reference this session'), 'dragOver')
  expect(quiet()).toEqual([true, true])
  // Over the Sidebar's zone or outside every zone, the Sidebar's card is back.
  fire(composer, 'dragLeave')
  fire(sidebar, 'dragOver')
  expect(quiet()).toEqual([false, true])
  expect([sidebar, composer].map(zone => zone.hasAttribute('data-active'))).toEqual([true, false])
  fire(composer, 'dragOver')
  fire(screen.getByText('Chat'), 'dragOver')
  expect(quiet()).toEqual([false, true])
  // A drag event that targets the document itself is outside every zone.
  fire(composer, 'dragOver')
  expect(quiet()).toEqual([true, true])
  act(() => { document.dispatchEvent(new Event('dragover')) })
  expect(quiet()).toEqual([false, true])

  const removed = vi.spyOn(document, 'removeEventListener')
  view.unmount()
  expect(removed.mock.calls.filter(([type]) => type === 'dragenter' || type === 'dragover')).toHaveLength(4)
  removed.mockRestore()
})

it('marks a quiet zone and a raised zone for the stylesheet', () => {
  const { zone } = mount({ quiet: true, raised: true })
  expect(['data-quiet', 'data-raised'].every(name => zone.hasAttribute(name))).toBe(true)
})
