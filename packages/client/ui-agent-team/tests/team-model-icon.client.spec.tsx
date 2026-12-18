// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TeamModelIcon } from '../src/client/TeamModelIcon.tsx'

afterEach(cleanup)

it('renders the Agents icon at the size the model seat reserves', () => {
  const { container } = render(<TeamModelIcon size={14} />)
  const icon = container.querySelector('svg[data-icon="dsw-icon-agents-outline-regular"]')
  expect(icon?.getAttribute('width')).toBe('14')
  expect(icon?.getAttribute('height')).toBe('14')
  expect(icon?.getAttribute('aria-hidden')).toBe('true')
})
