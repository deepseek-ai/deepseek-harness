// @vitest-environment jsdom
/** The chip title: the file type's sheet, then the name the registry captured. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { textDefinition } from '../src/client/definition.ts'
import { TextTitle } from '../src/client/TextTitle.tsx'

afterEach(cleanup)

function props(title: string): PropsRuntime<'sidebar.right.pane.tab.title'> {
  return { useTabInfo: () => ({ tab: { title } }) } as unknown as PropsRuntime<'sidebar.right.pane.tab.title'>
}

describe('TextTitle', () => {
  it('draws the type sheet before the title text, sized to the chip line', () => {
    const { container } = render(<TextTitle {...props('README.md')} />)
    const svg = container.querySelector('svg')
    expect(svg?.getAttribute('width')).toBe('16')
    expect(svg?.getAttribute('aria-hidden')).toBe('true')
    expect(container.textContent).toBe('README.md')
  })

  it('picks the sheet from the title\'s extension', () => {
    const markdown = render(<TextTitle {...props('notes.md')} />).container.querySelector('svg')?.innerHTML
    const title = textDefinition().title('dsh-resource://file/session/s1/srv/notes.md?host=build')
    const remote = render(<TextTitle {...props(title)} />).container
    expect(remote.textContent).toBe('notes.md')
    expect(remote.querySelector('svg')?.innerHTML).toBe(markdown)
    const pdf = render(<TextTitle {...props('paper.pdf')} />).container.querySelector('svg')?.innerHTML
    expect(markdown).not.toBe(pdf)
  })
})
