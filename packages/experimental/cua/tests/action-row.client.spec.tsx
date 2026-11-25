// @vitest-environment jsdom
/** The `cua` row names the action in every state, states a failed or stopped outcome, and opens to the logged call or the screenshot. */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { CuaActionRow, type CuaActionRowProps, type CuaHostView } from '../src/client/actions/ActionRow.tsx'
import { en } from '../src/client/actions/locales.ts'
import type { CuaTargetNames } from '../src/target-names-types.ts'
import type { MessageImagesContentInput } from '@deepseek-ai/dsh-client-ui-conversation/client'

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

const SCREENSHOT = '{"method":"screenshot","params":{"appHandle":"a","windowId":"7"}}'
const ATTACHMENT = { attachmentId: 'sha256:abc', mediaType: 'image/png', width: 1, height: 1, bytes: 90 }

function shot(over: Partial<Settled> = {}, argsRaw = SCREENSHOT): Settled {
  return settled({ content: [{ type: 'text', text: '{"pixelWidth":1}' }, { type: 'image', attachment: ATTACHMENT }] as Settled['content'], ...over }, argsRaw)
}

/** Stand-in for the attachment plugin's gallery: the references it was asked to show. */
const gallery = vi.fn((_name: string, input: MessageImagesContentInput) => (
  <div data-testid="gallery">{input.images.map(image => 'attachment' in image && image.attachment.attachmentId).join(' ')}</div>
))

const useDisclosure: CuaActionRowProps['useDisclosure'] = () => {
  const [expanded, setExpanded] = useState(false)
  return { expanded, setExpanded, toggle: () => { setExpanded(open => !open) } }
}

function props(
  block: CuaActionRowProps['block'], inspect?: () => void, platform: CuaHostView['platform'] = null, names?: CuaTargetNames,
): CuaActionRowProps {
  const phase = 'kind' in block ? { phase: 'result' as const, block } : { phase: block.phase, block }
  const useCuaHost: CuaActionRowProps['useCuaHost'] = select => select({ platform })
  const useProjection = (key: string, select: (value: unknown) => unknown) => select(key === 'cuaTargets' ? names : undefined)
  return {
    ...phase, callId: 'c', toolName: 'cua', openFile: vi.fn(), loadImage: vi.fn(), useDisclosure, useCuaHost, useProjection, inspect,
    renderFactorySlot: gallery, t: makeTranslate(en),
  } as CuaActionRowProps
}

const call = (method: string, params: Record<string, unknown>) => JSON.stringify({ method, params })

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

it('quotes the first line of literal text and writes other values as JSON', () => {
  const view = render(<CuaActionRow {...props(settled({}, call('typeText', { appHandle: 'a', text: 'hello\nworld' })))} />)
  expect(view.getByRole('button').textContent).toBe('Type text“hello…”')
  expect(view.getByText('“hello…”').closest('[data-tone]')).toBeNull()
  view.rerender(<CuaActionRow {...props(settled({}, call('setValue', { value: 42 })))} />)
  expect(view.getByRole('button').textContent).toBe('Set value42')
  view.rerender(<CuaActionRow {...props(settled({}, call('getApp', { selector: 'test.fixture' })))} />)
  expect(view.getByRole('button').textContent).toBe('Select apptest.fixture')
})

it.each([
  [call('pressKey', { key: 's', modifiers: ['shift', 'command'] }), null, 'Press key⇧⌘S'],
  [call('pressKey', { key: 'tab', modifiers: ['shift'] }), null, 'Press keyShift+Tab'],
  [call('pressKey', { key: 'tab', modifiers: ['shift'] }), 'macos', 'Press key⇧Tab'],
  [call('pressKey', { key: 'return' }), 'macos', 'Press keyReturn'],
  [call('pressKey', { key: 'return' }), 'windows', 'Press keyEnter'],
  [call('pressKey', { key: 's', modifiers: ['shift', 'win'] }), 'macos', 'Press keyWin+Shift+S'],
  [call('sendKeyEvent', { key: 'w', direction: 'down' }), null, 'Hold key downW'],
  [call('sendKeyEvent', { key: 'option', direction: 'up' }), 'windows', 'Release key⌥'],
] as const)('writes the keys of %s for the host %s as %j', (argsRaw, platform, text) => {
  const view = render(<CuaActionRow {...props(settled({}, argsRaw), undefined, platform)} />)
  expect(view.getByRole('button').textContent).toBe(text)
})

it.each([
  [call('click', { mouseButton: 'middle', modifiers: ['command'] }), null, '⌘ Middle-click'],
  [call('click', { modifiers: ['ctrl', 'shift'] }), 'windows', 'Ctrl+Shift+Click'],
  [call('click', { modifiers: ['ctrl', 'shift'] }), 'macos', '⌃⇧ Click'],
  [call('drag', { mouseButton: 'right', modifiers: ['alt'] }), null, 'Alt+Drag with right button'],
  [call('toggleMouse', { mouseButton: 'right', direction: 'down' }), null, 'Press right mouse button'],
  [call('click', { holdMs: 500, modifiers: ['shift'] }), 'macos', '⇧ Click and hold'],
] as const)('names the button and held modifiers of %s for the host %s as %j', (argsRaw, platform, title) => {
  const view = render(<CuaActionRow {...props(settled({}, argsRaw), undefined, platform)} />)
  expect(view.getByRole('button').textContent).toBe(title)
})

it.each([
  [{ deltaLinesX: 0, deltaLinesY: -3 }, 'ScrollDown 3 lines'],
  [{ deltaLinesX: 0, deltaLinesY: 1 }, 'ScrollUp 1 line'],
  [{ deltaLinesX: 1, deltaLinesY: 0 }, 'ScrollLeft 1 line'],
  [{ deltaLinesX: -2, deltaLinesY: 1 }, 'ScrollUp 1 line, Right 2 lines'],
  [{}, 'Scroll'],
])('states the direction and distance of the scroll %j as %j', (params, text) => {
  const view = render(<CuaActionRow {...props(settled({}, call('scroll', params)))} />)
  expect(view.getByRole('button').textContent).toBe(text)
})

it.each([
  [call('getState', { appHandle: 'a', windowId: '7', includeMenus: true, details: true }), 'Read window content'],
  [call('getState', { appHandle: 'a', showDiff: true }), 'Read app changes'],
  [call('getActionSchema', { action: 'AXRaise' }), 'Check action parameters'],
  [call('performAction', { action: 'AXRaise' }), 'Perform action'],
  [call('invoke', { elementId: '0' }), 'Perform action'],
  [call('findApps', { query: '' }), 'List all apps'],
  [call('selectText', { text: 'Total', selectionType: 'cursor_after' }), 'Place cursor after“Total”'],
])('writes %s as %j', (argsRaw, text) => {
  const view = render(<CuaActionRow {...props(settled({}, argsRaw))} />)
  expect(view.getByRole('button').textContent).toBe(text)
})

const NAMES: CuaTargetNames = {
  apps: { a: 'Safari', b: 'Notes' },
  windows: { a: { 7: 'Start page' }, c: { 3: 'Orphan' } },
}

it.each([
  [call('getState', { appHandle: 'a', windowId: '7' }), 'Read window contentSafari — Start page'],
  [call('getState', { appHandle: 'a' }), 'Read app contentSafari'],
  [call('screenshot', { appHandle: 'a', windowId: '9' }), 'Take screenshotSafari'],
  [call('screenshot', { appHandle: 'c', windowId: '3' }), 'Take screenshotOrphan'],
  [call('show', { appHandle: 'b' }), 'Show windowNotes'],
  [call('launchApp', { appHandle: 'b' }), 'Launch appNotes'],
  [call('activate', { appHandle: 'constructor' }), 'Activate app'],
  [call('activate', { appHandle: 'z' }), 'Activate app'],
  [call('click', { appHandle: 'a', windowId: '7', elementId: '0' }), 'Click'],
])('names the target of %s from the observed names as %j', (argsRaw, text) => {
  const view = render(<CuaActionRow {...props(settled({}, argsRaw), undefined, null, NAMES)} />)
  expect(view.getByRole('button').textContent).toBe(text)
})

it('shows the target names observed before it first renders and ignores later ones', () => {
  const observed = createSnapshotStore<CuaTargetNames | undefined>(undefined)
  const useNames = bindSnapshotSelector(observed)
  const useProjection = ((_key: string, select: (value: unknown) => unknown, same?: (a: unknown, b: unknown) => boolean) =>
    useNames(select, same)) as CuaActionRowProps['useProjection']
  const publish = (names: CuaTargetNames) => { act(() => { observed.set(names) }) }
  const row = { ...props(settled({}, call('screenshot', { appHandle: 'a', windowId: '7' }))), useProjection }
  const early = render(<CuaActionRow {...row} />)
  publish(NAMES)
  early.rerender(<CuaActionRow {...row} />)
  expect(early.getByRole('button').textContent).toBe('Take screenshot')
  early.unmount()
  const later = render(<CuaActionRow {...row} />)
  publish({ apps: { a: 'Preview' }, windows: { a: { 7: 'Renamed' } } })
  later.rerender(<CuaActionRow {...row} />)
  expect(later.getByRole('button').textContent).toBe('Take screenshotSafari — Start page')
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

it('opens a successful screenshot to the captured image in place of the logged call', () => {
  const loadImage = vi.fn(() => Promise.resolve('blob:shot'))
  const inspect = vi.fn()
  const view = render(<CuaActionRow {...props(shot(), inspect)} loadImage={loadImage} />)
  expect(loadImage).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: 'Take screenshot' }))
  expect(view.getByTestId('gallery').textContent).toBe('sha256:abc')
  expect(gallery.mock.lastCall?.slice(0, 2)).toEqual([
    'conversation.images.content', { images: [{ attachment: ATTACHMENT }], loadImage, align: 'start' },
  ])
  expect(loadImage).toHaveBeenCalledExactlyOnceWith(ATTACHMENT)
  expect(view.queryByText('IN')).toBeNull()
  expect(view.queryByText('OUT')).toBeNull()
  fireEvent.click(view.getByRole('button', { name: 'Inspect' }))
  expect(inspect).toHaveBeenCalledOnce()
})

it('shows a screenshot whose image cannot be loaded as its metadata and image size', async () => {
  const loadImage = vi.fn(() => Promise.reject(new Error('missing')))
  const unreadable = shot({ content: [
    { type: 'text', text: '{"pixelWidth":1}' }, { type: 'image', attachment: ATTACHMENT }, { type: 'image', attachment: { ...ATTACHMENT, name: 'window.png' } },
    { type: 'reasoning', text: 'kept' },
  ] as Settled['content'] })
  const view = render(<CuaActionRow {...props(unreadable)} loadImage={loadImage} />)
  fireEvent.click(view.getByRole('button', { name: 'Take screenshot' }))
  const output = (await view.findByText('OUT')).nextElementSibling?.textContent
  expect(output).toContain('{"pixelWidth":1}\nsha256:abc (1x1px, 90 bytes)\nwindow.png (1x1px, 90 bytes)')
  expect(output).toContain('"text": "kept"')
  expect(view.getByText('IN').nextElementSibling?.textContent).toContain('"method": "screenshot"')
  expect(view.queryByTestId('gallery')).toBeNull()
})

it('loads the screenshot again each time the row opens', async () => {
  const loadImage = vi.fn<CuaActionRowProps['loadImage']>().mockRejectedValueOnce(new Error('missing')).mockResolvedValue('blob:shot')
  const view = render(<CuaActionRow {...props(shot())} loadImage={loadImage} />)
  const row = view.getByRole('button', { name: 'Take screenshot' })
  fireEvent.click(row)
  await view.findByText('OUT')
  fireEvent.click(row)
  fireEvent.click(row)
  expect(view.queryByText('OUT')).not.toBeNull()
  await view.findByTestId('gallery')
  expect(view.queryByText('OUT')).toBeNull()
  expect(loadImage).toHaveBeenCalledTimes(2)
})

it('ignores a load that settles after the row closed', async () => {
  const reads = Array.from({ length: 4 }, () => Promise.withResolvers<string>())
  const loadImage = vi.fn<CuaActionRowProps['loadImage']>()
  for (const read of reads) loadImage.mockReturnValueOnce(read.promise)
  const view = render(<CuaActionRow {...props(shot())} loadImage={loadImage} />)
  const row = view.getByRole('button', { name: 'Take screenshot' })
  // Settle the open row's pending load while the row is closed, then open it onto the next load.
  const settleWhileClosed = async (settle: () => void): Promise<void> => {
    fireEvent.click(row)
    await act(async () => { settle() })
    fireEvent.click(row)
  }
  fireEvent.click(row)
  await settleWhileClosed(() => { reads[0]!.reject(new Error('missing')) })
  expect(view.queryByTestId('gallery')).not.toBeNull()
  await act(async () => { reads[1]!.reject(new Error('missing')) })
  expect(view.queryByText('OUT')).not.toBeNull()
  fireEvent.click(row)
  fireEvent.click(row)
  await settleWhileClosed(() => { reads[2]!.resolve('blob:shot') })
  expect(loadImage).toHaveBeenCalledTimes(4)
  expect(view.queryByText('OUT')).not.toBeNull()
  expect(view.queryByTestId('gallery')).toBeNull()
})

it.each([
  ['a failed screenshot', shot({ isError: true, content: [{ type: 'text', text: 'SCREENSHOT_FAILED' }] })],
  ['a screenshot result without an image', shot({ content: [{ type: 'text', text: '{"pixelWidth":1}' }] })],
  ['an image returned by another method', shot({}, CLICK)],
])('keeps the logged call for %s', (_case, block) => {
  const loadImage = vi.fn(() => Promise.resolve('blob:shot'))
  const view = render(<CuaActionRow {...props(block)} loadImage={loadImage} />)
  fireEvent.click(view.getByRole('button'))
  expect(view.queryByText('IN')).not.toBeNull()
  expect(view.queryByTestId('gallery')).toBeNull()
  expect(loadImage).not.toHaveBeenCalled()
})

it('keeps the logged call of a screenshot in a composition without the image gallery', () => {
  const absent: CuaActionRowProps['renderFactorySlot'] = (_name, _input, options) => options?.fallback
  const view = render(<CuaActionRow {...props(shot())} renderFactorySlot={absent} />)
  fireEvent.click(view.getByRole('button', { name: 'Take screenshot' }))
  expect(view.getByText('OUT').nextElementSibling?.textContent).toBe('{"pixelWidth":1}\nsha256:abc (1x1px, 90 bytes)')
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
  view.rerender(<CuaActionRow {...props(preparing(PartialArguments.fromText('{"method":"click","params":{"modifiers":["command"]}}')))} useDisclosure={unused} />)
  expect(root(view).textContent).toBe('Preparing computer action⌘ Click')
  expect(unused).not.toHaveBeenCalled()
})
