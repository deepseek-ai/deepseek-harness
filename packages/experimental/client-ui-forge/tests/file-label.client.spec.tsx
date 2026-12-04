// @vitest-environment jsdom
/** The label of a changed file: its name, then its directory, with the complete path on hover. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileLabel } from '../src/client/FileLabel.tsx'
import css from '../src/client/FileLabel.module.css'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** Render a label inside a button, the way the files menu and the local changes list hold it. */
function label(path: string, tooltip?: string) {
  const view = render(<button type="button"><FileLabel path={path} {...tooltip === undefined ? {} : { tooltip }} /></button>)
  const root = view.container.querySelector('[data-forge-file-label]')
  if (!(root instanceof HTMLElement)) throw new Error('no file label')
  const name = root.querySelector<HTMLElement>(`.${css.name}`)
  const directory = root.querySelector<HTMLElement>(`.${css.directory}`)
  return { view, root, name, directory, floor: directory?.style.getPropertyValue('--forge-directory-floor') }
}

/** Hover the label past its delay and read the tooltip. */
function hover(root: HTMLElement): string | null {
  vi.useFakeTimers()
  fireEvent.pointerEnter(root)
  act(() => { vi.advanceTimersByTime(1000) })
  return screen.getByRole('tooltip').textContent
}

describe('FileLabel', () => {
  it('names the file before its directory, reads the complete path to assistive technology, and shows it on hover', () => {
    const b = label('packages/core/agent-controller/README.md')
    expect(b.name?.textContent).toBe('README.md')
    expect(b.directory?.textContent).toBe('packages/core/agent-controller')
    expect((b.name?.compareDocumentPosition(b.directory as Node) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(b.view.getByRole('button', { name: 'packages/core/agent-controller/README.md' })).toBeTruthy()
    expect(hover(b.root)).toBe('packages/core/agent-controller/README.md')
  })

  it('shows only the name of a file at the repository root', () => {
    const b = label('package.json')
    expect(b.name?.textContent).toBe('package.json')
    expect(b.directory).toBeNull()
    expect(b.view.getByRole('button', { name: 'package.json' })).toBeTruthy()
  })

  it('draws a long name and a long directory as one text each, which the styles cut at the end', () => {
    const directory = '.agents/notes/implemented/feature'
    const name = '2026-10-09-session-change-request-bindings.i18n.yaml'
    const b = label(`${directory}/${name}`)
    expect([b.name?.childElementCount, b.name?.textContent]).toEqual([0, name])
    expect([b.directory?.childElementCount, b.directory?.textContent]).toEqual([0, directory])
  })

  it('gives a directory the floor it shows at least: its own length when short, twelve characters when long', () => {
    expect(label('src/app.ts').floor).toBe('3ch')
    expect(label('packages/core/agent-controller/README.md').floor).toBe('12ch')
    // A character outside the basic plane counts once.
    expect(label('文档😀/a.md').floor).toBe('3ch')
  })

  it('shows the tooltip it is given instead of the path', () => {
    const b = label('lib/b.txt', 'lib/a.txt → lib/b.txt')
    expect(b.view.getByRole('button', { name: 'lib/b.txt' })).toBeTruthy()
    expect(hover(b.root)).toBe('lib/a.txt → lib/b.txt')
  })

  it('waits 500ms of hover before showing the path', () => {
    const b = label('src/app.ts')
    vi.useFakeTimers()
    fireEvent.pointerEnter(b.root)
    act(() => { vi.advanceTimersByTime(499) })
    expect(screen.queryByRole('tooltip')).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByRole('tooltip').textContent).toBe('src/app.ts')
  })
})
