// @vitest-environment jsdom
/** The `cua` row names the action in every state, states a failed or stopped outcome, and keeps the logged call on expansion. */
import { cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { CuaActionRow, type CuaActionRowProps } from '../src/client/actions/ActionRow.tsx'
import { en } from '../src/client/actions/locales.ts'

afterEach(cleanup)

type Started = Extract<CuaActionRowProps, { phase: 'start' }>['block']
type Settled = Extract<CuaActionRowProps, { phase: 'result' }>['block']
type Preparing = Extract<CuaActionRowProps, { phase: 'preparing' }>['block']

const CLICK = '{"method":"click","params":{"appHandle":"fixture-app","windowId":"7","elementId":"0"}}'

function started(argsRaw = CLICK): Started {
  return { phase: 'start', callId: 'c', name: 'cua', argsRaw, args: PartialArguments.fromText(argsRaw), turn: 1, step: 1, time: 1, subCalls: [] }
}

function settled(over: Partial<Settled> = {}, argsRaw = CLICK): Settled {
  return {
    kind: 'tool-result', seq: 2, time: 2, callId: 'c', name: 'cua', args: PartialArguments.fromText(argsRaw),
    call: { name: 'cua', argsRaw }, callTime: 1, content: [{ type: 'text', text: '{"dispatched":true}' }], isError: false, subCalls: [],
    ...over,
  }
}

function preparing(args: PartialArguments): Preparing {
  return { phase: 'preparing', callId: 'c', name: 'cua', args, turn: 1, step: 1, time: 1, subCalls: [] }
}

const useDisclosure: CuaActionRowProps['useDisclosure'] = () => {
  const [expanded, setExpanded] = useState(false)
  return { expanded, setExpanded, toggle: () => { setExpanded(open => !open) } }
}

function props(block: CuaActionRowProps['block'], inspect?: () => void): CuaActionRowProps {
  const phase = 'kind' in block ? { phase: 'result' as const, block } : { phase: block.phase, block }
  return { ...phase, callId: 'c', toolName: 'cua', openFile: vi.fn(), loadImage: vi.fn(), useDisclosure, inspect, t: makeTranslate(en) } as CuaActionRowProps
}

const root = (view: ReturnType<typeof render>) => view.container.querySelector('[data-tool="cua"]')!

it('names a completed action and discloses the logged arguments and result', () => {
  const inspect = vi.fn()
  const view = render(<CuaActionRow {...props(settled(), inspect)} />)
  expect(root(view).getAttribute('data-state')).toBe('ok')
  const row = view.getByRole('button', { name: 'Click' })
  expect(view.queryByText('{"dispatched":true}')).toBeNull()
  fireEvent.click(row)
  expect(view.getByText('IN').nextElementSibling?.textContent).toContain('"elementId": "0"')
  expect(view.getByText('OUT').nextElementSibling?.textContent).toBe('{"dispatched":true}')
  fireEvent.click(view.getByRole('button', { name: 'Inspect' }))
  expect(inspect).toHaveBeenCalledOnce()
  fireEvent.click(row)
  expect(view.queryByText('IN')).toBeNull()
})

it('summarizes the argument that names what the action used', () => {
  const view = render(<CuaActionRow {...props(settled({}, '{"method":"typeText","params":{"appHandle":"a","text":"hello"}}'))} />)
  expect(view.getByRole('button').textContent).toBe('Type texthello')
  expect(view.getByText('hello').closest('[data-tone]')).toBeNull()
})

it.each([
  ['{"method":"click","params":{}}', 'cursor-outline'],
  ['{"method":"selectText","params":{"text":"total"}}', 'cursor-outline'],
  ['{"method":"pressKey","params":{"key":"s"}}', 'keyboard-outline'],
  ['{"method":"setValue","params":{"value":"42"}}', 'keyboard-outline'],
  ['{"method":"screenshot","params":{}}', 'screenshot-outline'],
  ['{"method":"getState","params":{}}', 'window-outline'],
  ['{"method":"launchApp","params":{}}', 'window-outline'],
  ['{"method":"teleport","params":{}}', 'sparkle'],
])('marks %s with the %s glyph', (argsRaw, glyph) => {
  const view = render(<CuaActionRow {...props(settled({}, argsRaw))} />)
  expect(root(view).querySelector('svg')?.getAttribute('data-icon')).toBe(`dsw-icon-${glyph}-regular`)
})

it('keeps the action glyph while the call is prepared and dispatched', () => {
  const view = render(<CuaActionRow {...props(preparing(PartialArguments.fromText('{"method":"screenshot","params":{')))} />)
  const glyph = () => root(view).querySelector('svg')?.getAttribute('data-icon')
  expect(glyph()).toBe('dsw-icon-screenshot-outline-regular')
  view.rerender(<CuaActionRow {...props(preparing(PartialArguments.fromText('{')))} />)
  expect(glyph()).toBe('dsw-icon-sparkle-regular')
  view.rerender(<CuaActionRow {...props(started())} />)
  expect(glyph()).toBe('dsw-icon-cursor-outline-regular')
})

it('shows a dispatched call as the action in progress', () => {
  const view = render(<CuaActionRow {...props(started())} />)
  expect(root(view).getAttribute('data-state')).toBe('running')
  expect(view.getByText('Running')).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Click' }))
  expect(view.getByText('IN')).toBeTruthy()
  expect(view.queryByText('OUT')).toBeNull()
  expect(view.queryByRole('button', { name: 'Inspect' })).toBeNull()
})

it('reports a failed attempt with the first line of its error', () => {
  const failed = settled({ isError: true, content: [{ type: 'text', text: 'Element 0 is stale\nRead fresh state.' }] })
  const view = render(<CuaActionRow {...props(failed)} />)
  expect(root(view).getAttribute('data-state')).toBe('error')
  expect(view.getByRole('button').textContent).toBe('ClickFailed: Element 0 is stale')
  expect(view.getByText('Failed: Element 0 is stale').closest('[data-tone]')?.getAttribute('data-tone')).toBe('error')
  fireEvent.click(view.getByRole('button'))
  expect(view.getByText('OUT').nextElementSibling?.hasAttribute('data-error')).toBe(true)
})

it('reports a failure without result text by its recorded error', () => {
  const view = render(<CuaActionRow {...props(settled({ isError: true, content: [], error: { name: 'NativeError', code: 'APP_ACCESS_REQUIRED' } }))} />)
  expect(view.getByRole('button').textContent).toBe('ClickFailed: NativeError: APP_ACCESS_REQUIRED')
  view.rerender(<CuaActionRow {...props(settled({ isError: true, content: [] }))} />)
  expect(view.getByRole('button').textContent).toBe('ClickFailed')
})

it('reports a stopped attempt by its outcome', () => {
  const stopped = settled({ isError: true, content: [{ type: 'text', text: 'Interrupted' }], error: { name: 'Interrupted', code: 'interrupted' } })
  const view = render(<CuaActionRow {...props(stopped)} />)
  expect(root(view).getAttribute('data-state')).toBe('stopped')
  expect(view.getByRole('button').textContent).toBe('ClickStopped')
  expect(view.getByText('Stopped').closest('[data-tone]')?.getAttribute('data-tone')).toBe('stopped')
})

it('shows a screenshot result as its metadata and image size', () => {
  const attachment = { attachmentId: 'sha256:abc', mediaType: 'image/png', width: 1, height: 1, bytes: 90 }
  const shot = settled({ content: [
    { type: 'text', text: '{"pixelWidth":1}' }, { type: 'image', attachment }, { type: 'image', attachment: { ...attachment, name: 'window.png' } },
    { type: 'reasoning', text: 'kept' },
  ] as Settled['content'] }, '{"method":"screenshot","params":{"appHandle":"a","windowId":"7"}}')
  const view = render(<CuaActionRow {...props(shot)} />)
  fireEvent.click(view.getByRole('button', { name: 'Take screenshot' }))
  const output = view.getByText('OUT').nextElementSibling?.textContent
  expect(output).toContain('{"pixelWidth":1}\nsha256:abc (1x1px, 90 bytes)\nwindow.png (1x1px, 90 bytes)')
  expect(output).toContain('"text": "kept"')
})

it('falls back to the tool title for a call without a labeled method', () => {
  const view = render(<CuaActionRow {...props(settled({}, '{"method":"teleport","params":{}}'))} />)
  expect(view.getByRole('button').textContent).toBe('Computer useteleport')
  view.rerender(<CuaActionRow {...props(settled({ call: null, args: PartialArguments.EMPTY, content: [] }))} />)
  expect(view.queryByRole('button')).toBeNull()
  expect(root(view).textContent).toBe('Computer use')
  view.rerender(<CuaActionRow {...props(settled({ content: [] }, '{"method":"click"'))} />)
  fireEvent.click(view.getByRole('button', { name: 'Click' }))
  expect(view.getByText('IN').nextElementSibling?.textContent).toBe('{"method":"click"')
})

it('names the action as soon as the streamed method is complete', () => {
  const unused = vi.fn(() => { throw new Error('preparation must not subscribe to disclosure resets') })
  const args = PartialArguments.fromText('{')
  const view = render(<CuaActionRow {...props(preparing(args))} useDisclosure={unused} />)
  expect(root(view).getAttribute('data-state')).toBe('preparing')
  expect(root(view).textContent).toBe('Preparing computer actionComputer use')
  expect(view.queryByRole('button')).toBeNull()
  view.rerender(<CuaActionRow {...props(preparing(PartialArguments.fromText('{"method":"screenshot","params":{')))} useDisclosure={unused} />)
  expect(root(view).textContent).toBe('Preparing computer actionTake screenshot')
  expect(unused).not.toHaveBeenCalled()
})
