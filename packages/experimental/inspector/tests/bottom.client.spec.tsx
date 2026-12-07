// @vitest-environment jsdom
/** Bottom Inspector lifetime and shortcuts through the production slot renderer. */
import { afterEach, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { SlotTestRuntime, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import ShortcutsService from '@deepseek-ai/dsh-client-shortcuts/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { registerInspectorPage } from '../src/client/bottom/page.tsx'
import { inspectorId } from '../src/shared/identity.ts'
import { INSPECTOR_DEVTOOLS_ROUTE, INSPECTOR_OPEN_CAPTURE_MESSAGE } from '../src/shared/web.ts'
import type { StallProfileSummary } from '../src/shared/stalls.ts'

const capture = (id: string, capturedAt: number): StallProfileSummary =>
  ({ id: inspectorId<'StallProfileId'>(id, 'id'), capturedAt, durationMs: 250 })

const ID = 'inspector.toggle' as ShortcutCommandId
const sourceId = inspectorId<'InspectorSourceId'>('client-page', 'sourceId')
const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
  localStorage.clear()
})

async function setup() {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.ctx.plugin(ShortcutsService, syncedConfig({})).await()
  await expect.poll(() => runtime.ctx.shortcuts.config.getSnapshot().status).toBe('ready')
  await runtime.declare({ 'shell.bottom': { kind: 'single', scope: 'root' } })
  const listeners = new Set<(capture: StallProfileSummary | undefined) => void>()
  const captures = {
    open: (capture?: StallProfileSummary) => { for (const listener of [...listeners]) listener(capture) },
    subscribe: (listener: (capture: StallProfileSummary | undefined) => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  const options = { frontendPath: INSPECTOR_DEVTOOLS_ROUTE, openCaptureMessage: INSPECTOR_OPEN_CAPTURE_MESSAGE, captures }
  const plugin = { inject: ['locale', 'shortcuts', 'slots'], apply: (ctx: typeof runtime.ctx) => { registerInspectorPage(ctx, sourceId, options) } }
  const provider = await runtime.mount(plugin)
  const body = runtime.renderSlot('shell.bottom', {})
  return { runtime, locale, provider, body, plugin, captures, listeners }
}

function press(target: EventTarget = window, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key: '>', code: 'Period', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true, composed: true, ...options,
  })
  act(() => { target.dispatchEvent(event) })
  return event
}

it('opens on Mod+Shift+Period without a Session or Sidebar and retains the iframe while collapsed', async () => {
  const { runtime, body } = await setup()
  expect(body.container.querySelector('iframe')).toBeNull()
  expect(runtime.ctx.shortcuts.catalog.getSnapshot().find(row => row.id === ID)?.binding)
    .toEqual({ code: 'Period', modifiers: ['control', 'shift'] })
  expect(press(window, { ctrlKey: false }).defaultPrevented).toBe(false)
  expect(body.container.querySelector('iframe')).toBeNull()
  expect(press().defaultPrevented).toBe(true)
  const frame = body.view.getByTitle('NodeJS inspector')
  expect(frame.getAttribute('src')).toBe('inspector/devtools/devtools_app.html?disableLocaleInfoBar=true&clientSourceId=client-page')
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer')
  expect(frame.getAttribute('name')).toBe('dsh-nodejs-inspector')
  const close = body.view.getByRole('button', { name: 'Collapse' })
  expect(close.textContent).toBe('')
  expect(close.querySelector('svg')).not.toBeNull()
  expect(press(window, { repeat: true }).defaultPrevented).toBe(true)
  expect(body.container.querySelector('section')?.hidden).toBe(false)
  press()
  expect(body.container.querySelector('section')?.hidden).toBe(true)
  press()
  expect(body.view.getByTitle('NodeJS inspector')).toBe(frame)
  expect(body.container.querySelector('section')?.hidden).toBe(false)
})

it('resizes with the owned pointer, bounds the height, and retains it across collapse', async () => {
  const { body } = await setup()
  press()
  const panel = body.container.querySelector('section')!
  const frame = body.view.getByTitle('NodeJS inspector')
  const divider = body.view.getByRole('separator', { name: 'Resize NodeJS inspector panel' })
  let captured: number | undefined
  Object.assign(divider, {
    setPointerCapture: (id: number) => { captured = id },
    hasPointerCapture: (id: number) => captured === id,
    releasePointerCapture: () => { captured = undefined },
  })
  const pointer = (type: string, clientY: number, pointerId = 1, button = 0): void => {
    act(() => { divider.dispatchEvent(new PointerEvent(type, { clientY, pointerId, button, bubbles: true })) })
  }
  const height = () => parseFloat(panel.style.getPropertyValue('--inspector-height'))
  pointer('pointerdown', 500, 1, 2)
  pointer('pointermove', 400)
  expect(height()).toBe(45)
  pointer('pointerdown', 500)
  pointer('pointerdown', 200, 2)
  pointer('pointermove', 0, 2)
  pointer('pointerup', 0, 2)
  expect(height()).toBe(45)
  pointer('pointermove', 500 - window.innerHeight / 10)
  expect(height()).toBeCloseTo(55)
  pointer('pointerup', 500 - window.innerHeight / 5)
  expect(height()).toBeCloseTo(65)
  expect(captured).toBeUndefined()
  pointer('pointermove', 0)
  expect(height()).toBeCloseTo(65)
  pointer('pointerdown', 500)
  pointer('pointermove', -window.innerHeight)
  expect(height()).toBe(80)
  pointer('pointermove', window.innerHeight * 2)
  expect(height()).toBe(20)
  pointer('pointercancel', 0)
  expect(captured).toBeUndefined()
  pointer('pointermove', 0)
  expect(height()).toBe(20)
  pointer('pointerdown', 500)
  pointer('lostpointercapture', 500)
  pointer('pointermove', 0)
  expect(height()).toBe(20)
  press()
  press()
  expect(height()).toBe(20)
  expect(body.view.getByTitle('NodeJS inspector')).toBe(frame)
})

it('resizes the horizontal divider with arrow keys and Home or End', async () => {
  const { body } = await setup()
  press()
  const divider = body.view.getByRole('separator')
  expect(divider.getAttribute('aria-orientation')).toBe('horizontal')
  expect(divider.getAttribute('aria-controls')).toBe(body.container.querySelector('section')!.id)
  for (const [key, value] of [['ArrowUp', '50'], ['ArrowDown', '45'], ['Home', '20'], ['End', '80']] as const) {
    expect(press(divider, { key, code: key, ctrlKey: false, shiftKey: false }).defaultPrevented).toBe(true)
    expect(divider.getAttribute('aria-valuenow')).toBe(value)
  }
  expect(press(divider, { key: 'a', code: 'KeyA', ctrlKey: false, shiftKey: false }).defaultPrevented).toBe(false)
  expect(divider.getAttribute('aria-valuenow')).toBe('80')
})

it('routes frame input through the effective binding and restores opener focus', async () => {
  const { runtime, body } = await setup()
  const opener = document.createElement('input')
  document.body.append(opener)
  try {
    opener.focus()
    press(opener)
    const frame = body.view.getByTitle<HTMLIFrameElement>('NodeJS inspector')
    const document = frame.contentDocument!
    frame.focus()
    expect(press(document).defaultPrevented).toBe(true)
    expect(body.container.querySelector('section')?.hidden).toBe(true)
    expect(opener.ownerDocument.activeElement).toBe(opener)
    press(opener)
    press(document, { isComposing: true })
    expect(body.container.querySelector('section')?.hidden).toBe(false)
    await act(async () => {
      const { revision } = runtime.ctx.shortcuts.config.getSnapshot()
      await runtime.ctx.shortcuts.edit({ type: 'set', id: ID, binding: { code: 'Comma', modifiers: ['primary', 'shift'] } }, revision)
    })
    expect(press(document).defaultPrevented).toBe(false)
    expect(body.container.querySelector('section')?.hidden).toBe(false)
    expect(press(document, { code: 'Comma', key: '<', ctrlKey: true }).defaultPrevented).toBe(true)
    expect(body.container.querySelector('section')?.hidden).toBe(true)
  } finally { opener.remove() }
})

it('keeps modal arbitration and updates locale without replacing the iframe', async () => {
  const { locale, body } = await setup()
  const modal = document.createElement('div')
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-modal', 'true')
  document.body.append(modal)
  try {
    press()
    expect(body.container.querySelector('iframe')).toBeNull()
  } finally { modal.remove() }
  press()
  const frame = body.view.getByTitle('NodeJS inspector')
  act(() => { locale.setLocale('zh') })
  expect(body.view.getByTitle('NodeJS 诊断')).toBe(frame)
  act(() => { body.view.getByRole('button', { name: '收起' }).click() })
  expect(body.container.querySelector('section')?.hidden).toBe(true)
})

it('removes the command and frame on unload and starts a fresh closed panel on reload', async () => {
  const { runtime, locale, provider, body, plugin } = await setup()
  press()
  const frame = body.view.getByTitle('NodeJS inspector')
  await provider.dispose()
  expect(runtime.ctx.shortcuts.catalog.getSnapshot().find(row => row.id === ID)).toBeUndefined()
  expect(frame.isConnected).toBe(false)
  expect(locale.bind('inspectorPanel')('frameTitle')).toBe('frameTitle')
  await runtime.mount(plugin)
  expect(body.container.querySelector('iframe')).toBeNull()
  press()
  expect(body.view.getByTitle('NodeJS inspector')).not.toBe(frame)
})

it('uses Japanese panel and shortcut labels through the production registration', async () => {
  const { runtime, locale, body } = await setup()
  act(() => {
    locale.addLanguage({ id: 'ja', label: '日本語', fallback: 'en' })
    locale.setLocale('ja')
  })
  press()
  expect(body.view.getByRole('button', { name: '折りたたむ' })).toBeTruthy()
  expect(body.view.getByTitle('NodeJS インスペクター')).toBeTruthy()
  expect(body.container.querySelector('section')?.getAttribute('aria-label')).toBe('NodeJS インスペクター')
  expect(runtime.ctx.shortcuts.catalog.getSnapshot().find(row => row.id === ID)?.label).toBe('NodeJS インスペクターの表示切り替え')
})

it('opens the panel for a capture request and loads the capture once its frame has loaded', async () => {
  const { body, captures, provider, listeners } = await setup()
  act(() => { captures.open(capture('7', 1_700_000_000_007)) })
  expect(body.container.querySelector('section')?.hidden).toBe(false)
  const frame = body.view.getByTitle('NodeJS inspector') as HTMLIFrameElement
  const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => undefined)
  expect(post).not.toHaveBeenCalled()
  act(() => { frame.dispatchEvent(new Event('load')) })
  expect(post).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenLastCalledWith({ type: INSPECTOR_OPEN_CAPTURE_MESSAGE, captureId: '7', capturedAt: 1_700_000_000_007 }, window.location.origin)
  act(() => { captures.open(capture('8', 1_700_000_000_008)) })
  expect(post).toHaveBeenLastCalledWith({ type: INSPECTOR_OPEN_CAPTURE_MESSAGE, captureId: '8', capturedAt: 1_700_000_000_008 }, window.location.origin)
  await provider.dispose()
  expect(listeners.size).toBe(0)
})

it('shows the panel for a request without a capture and posts nothing to its frame', async () => {
  const { body, captures } = await setup()
  act(() => { captures.open() })
  expect(body.container.querySelector('section')?.hidden).toBe(false)
  const frame = body.view.getByTitle('NodeJS inspector') as HTMLIFrameElement
  const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => undefined)
  act(() => { frame.dispatchEvent(new Event('load')) })
  act(() => { captures.open() })
  expect(post).not.toHaveBeenCalled()
  expect(body.container.querySelector('section')?.hidden).toBe(false)
})
