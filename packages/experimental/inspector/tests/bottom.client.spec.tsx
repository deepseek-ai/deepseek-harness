// @vitest-environment jsdom
/** Inspector bottom-panel tabs, lifetime, and shortcuts through the production slot renderer. */
import { afterEach, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { SlotTestRuntime, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots/client'
import ShortcutsService from '@deepseek-ai/dsh-client-shortcuts/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { registerInspectorPage } from '../src/client/bottom/page.tsx'
import { DEVTOOLS_TAB_SLOT, type DevtoolsTabProps } from '../src/client/contract.ts'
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
  vi.restoreAllMocks()
})

interface MockTabInjected {
  readonly id: string
}

function MockTab({ id }: DevtoolsTabProps & InjectFace<MockTabInjected>) {
  return <div data-mock-tab={id}>{`Body ${id}`}</div>
}

interface FlakyTabInjected extends MockTabInjected {
  readonly fail: boolean
}

function FlakyTab({ id, fail }: DevtoolsTabProps & InjectFace<FlakyTabInjected>) {
  if (fail) throw new Error('mock tab render failure')
  return <div data-mock-tab={id}>Recovered body</div>
}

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

async function addTab(runtime: SlotTestRuntime, options: {
  id: string
  label?: string | (() => string)
  order?: number
}) {
  return runtime.mount({
    inject: ['slots'],
    apply(ctx) {
      ctx.slots.inject(DEVTOOLS_TAB_SLOT, () => ctx.slots.register({
        name: DEVTOOLS_TAB_SLOT,
        id: options.id,
        ...(options.label === undefined ? {} : { label: options.label }),
        ...(options.order === undefined ? {} : { order: options.order }),
        inject: () => ({ id: options.id }),
      }, MockTab))
    },
  })
}

async function addFlakyTab(runtime: SlotTestRuntime, fail: () => boolean) {
  return runtime.mount({
    inject: ['slots'],
    apply(ctx) {
      ctx.slots.inject(DEVTOOLS_TAB_SLOT, () => ctx.slots.register({
        name: DEVTOOLS_TAB_SLOT,
        id: 'flaky',
        label: 'Flaky tab',
        inject: () => ({ id: 'flaky', fail: fail() }),
      }, FlakyTab))
    },
  })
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
  const panel = body.container.querySelector('section')!
  expect(panel.hidden).toBe(false)
  expect(panel.getAttribute('aria-label')).toBe('NodeJS inspector')
  expect(body.view.getByRole('tablist', { name: 'Developer tools views' })).toBeTruthy()
  const nodeTab = body.view.getByRole('tab', { name: 'NodeJS inspector' })
  expect(nodeTab.getAttribute('aria-selected')).toBe('true')
  expect(nodeTab.getAttribute('tabindex')).toBe('0')
  const nodePanel = document.getElementById(nodeTab.getAttribute('aria-controls')!)!
  expect(nodePanel.getAttribute('role')).toBe('tabpanel')
  expect(nodePanel.contains(frame)).toBe(true)
  const close = body.view.getByRole('button', { name: 'Collapse' })
  expect(close.textContent).toBe('')
  expect(close.querySelector('svg')).not.toBeNull()
  expect(press(window, { repeat: true }).defaultPrevented).toBe(true)
  expect(panel.hidden).toBe(false)
  press()
  expect(panel.hidden).toBe(true)
  press()
  expect(body.view.getByTitle('NodeJS inspector')).toBe(frame)
  expect(panel.hidden).toBe(false)
})

it('orders contributed tabs by the slot ledger and mounts only the active body', async () => {
  const { runtime, body } = await setup()
  await addTab(runtime, { id: 'second', label: 'Second tab', order: 20 })
  await addTab(runtime, { id: 'first', label: 'First tab', order: 10 })
  press()
  const nodeTab = body.view.getByRole('tab', { name: 'NodeJS inspector' })
  const nodeFrame = body.view.getByTitle('NodeJS inspector')
  const names = body.view.getAllByRole('tab').map(tab => tab.textContent)
  expect(names).toEqual(['NodeJS inspector', 'First tab', 'Second tab'])
  expect(body.container.querySelector('[data-mock-tab]')).toBeNull()

  act(() => { body.view.getByRole('tab', { name: 'First tab' }).click() })
  expect(body.view.getByRole('tab', { name: 'First tab' }).getAttribute('aria-selected')).toBe('true')
  expect(nodeTab.getAttribute('aria-selected')).toBe('false')
  expect(body.view.getByText('Body first')).toBeTruthy()
  expect(body.container.querySelector('[data-mock-tab="second"]')).toBeNull()
  const nodePanel = document.getElementById(nodeTab.getAttribute('aria-controls')!)!
  expect(nodePanel.hidden).toBe(true)
  expect(body.container.contains(nodeFrame)).toBe(true)

  act(() => { body.view.getByRole('tab', { name: 'Second tab' }).click() })
  expect(body.view.getByText('Body second')).toBeTruthy()
  expect(body.container.querySelector('[data-mock-tab="first"]')).toBeNull()

  act(() => { nodeTab.click() })
  expect(body.container.querySelector('[data-mock-tab]')).toBeNull()
  expect(nodePanel.hidden).toBe(false)
  expect(body.view.getByTitle('NodeJS inspector')).toBe(nodeFrame)
})

it('walks the tablist with arrow, Home, and End keys', async () => {
  const { runtime, body } = await setup()
  await addTab(runtime, { id: 'extra', label: 'Extra tab' })
  press()
  const nodeTab = body.view.getByRole('tab', { name: 'NodeJS inspector' })
  act(() => { nodeTab.focus() })
  const key = (target: EventTarget, init: KeyboardEventInit): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    act(() => { target.dispatchEvent(event) })
    return event
  }
  expect(key(nodeTab, { key: 'ArrowRight' }).defaultPrevented).toBe(true)
  const extra = body.view.getByRole('tab', { name: 'Extra tab' })
  expect(extra.getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(extra)
  key(extra, { key: 'ArrowLeft' })
  expect(nodeTab.getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(nodeTab)
  key(nodeTab, { key: 'End' })
  expect(extra.getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(extra)
  key(extra, { key: 'Home' })
  expect(nodeTab.getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(nodeTab)
  expect(key(nodeTab, { key: 'ArrowRight', ctrlKey: true }).defaultPrevented).toBe(false)
  expect(key(nodeTab, { key: 'a' }).defaultPrevented).toBe(false)
})

it('resolves contributed labels reactively across locale changes', async () => {
  const { runtime, locale, body } = await setup()
  act(() => {
    locale.register('mockTabLabels', 'en', { title: 'Extra tab' })
    locale.register('mockTabLabels', 'zh', { title: '额外标签' })
  })
  const t = locale.bind('mockTabLabels')
  await addTab(runtime, { id: 'extra', label: () => t('title') })
  press()
  expect(body.view.getByRole('tab', { name: 'Extra tab' })).toBeTruthy()
  act(() => { locale.setLocale('zh') })
  expect(body.view.getByRole('tab', { name: '额外标签' })).toBeTruthy()
  expect(body.view.getByRole('tab', { name: 'NodeJS 诊断' })).toBeTruthy()
  expect(body.view.getByRole('button', { name: '收起' })).toBeTruthy()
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

it('routes frame input through the effective binding only while NodeJS is active and restores opener focus', async () => {
  const { runtime, body } = await setup()
  await addTab(runtime, { id: 'extra', label: 'Extra tab' })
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
    const inactive = press(document)
    expect(inactive.defaultPrevented).toBe(false)
    expect(body.container.querySelector('section')?.hidden).toBe(true)
    press(opener)
    press(document, { isComposing: true })
    expect(body.container.querySelector('section')?.hidden).toBe(false)
    act(() => { body.view.getByRole('tab', { name: 'Extra tab' }).click() })
    const hiddenNodeKey = press(document)
    expect(hiddenNodeKey.defaultPrevented).toBe(false)
    expect(body.container.querySelector('section')?.hidden).toBe(false)
    act(() => { body.view.getByRole('tab', { name: 'NodeJS inspector' }).click() })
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

it('contains a contributed tab failure with a localized retry fallback', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { runtime, locale, body } = await setup()
  let fail = true
  await addFlakyTab(runtime, () => fail)
  press()
  await act(async () => { body.view.getByRole('tab', { name: 'Flaky tab' }).click() })
  expect(body.view.getByText('This tab failed to render.')).toBeTruthy()
  expect(body.view.getByRole('tab', { name: 'Flaky tab' }).getAttribute('aria-selected')).toBe('true')
  expect(consoleError).toHaveBeenCalled()
  act(() => { locale.setLocale('zh') })
  expect(body.view.getByText('此标签页渲染失败')).toBeTruthy()
  fail = false
  await act(async () => { body.view.getByRole('button', { name: '重试' }).click() })
  expect(body.view.getByText('Recovered body')).toBeTruthy()
  expect(body.view.getByRole('tab', { name: 'Flaky tab' }).getAttribute('aria-selected')).toBe('true')
})

it('contains a whole-panel failure and resets the panel', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { runtime, body } = await setup()
  let broken = true
  await addTab(runtime, {
    id: 'broken-label',
    label: () => {
      if (broken) throw new Error('mock label failure')
      return 'Recovered tab'
    },
  })
  press()
  expect(body.view.getByText('This panel failed to render.')).toBeTruthy()
  broken = false
  await act(async () => { body.view.getByRole('button', { name: 'Retry' }).click() })
  expect(body.view.getByRole('tab', { name: 'Recovered tab' })).toBeTruthy()
  expect(body.view.getByRole('tab', { name: 'NodeJS inspector' })).toBeTruthy()
  expect(body.view.getByTitle('NodeJS inspector')).toBeTruthy()
})

it('removes the command and frame on unload and starts a fresh closed panel on reload', async () => {
  const { runtime, locale, provider, body, plugin } = await setup()
  await addTab(runtime, { id: 'extra', label: 'Extra tab' })
  press()
  const frame = body.view.getByTitle('NodeJS inspector')
  expect(body.view.getByRole('tab', { name: 'Extra tab' })).toBeTruthy()
  expect(runtime.ctx.slots.spec(DEVTOOLS_TAB_SLOT)).toBeDefined()
  await provider.dispose()
  expect(runtime.ctx.shortcuts.catalog.getSnapshot().find(row => row.id === ID)).toBeUndefined()
  expect(frame.isConnected).toBe(false)
  expect(runtime.ctx.slots.spec(DEVTOOLS_TAB_SLOT)).toBeUndefined()
  expect(runtime.ctx.slots.entries(DEVTOOLS_TAB_SLOT)).toHaveLength(0)
  expect(locale.bind('inspectorPanel')('frameTitle')).toBe('frameTitle')
  await runtime.mount(plugin)
  expect(body.container.querySelector('iframe')).toBeNull()
  press()
  expect(body.view.getByTitle('NodeJS inspector')).not.toBe(frame)
  expect(body.view.getByRole('tab', { name: 'Extra tab' })).toBeTruthy()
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
  expect(body.view.getByRole('tablist', { name: '開発者ツールのビュー' })).toBeTruthy()
  expect(body.container.querySelector('section')?.getAttribute('aria-label')).toBe('NodeJS インスペクター')
  expect(runtime.ctx.shortcuts.catalog.getSnapshot().find(row => row.id === ID)?.label).toBe('NodeJS インスペクターの表示切り替え')
})

it('switches to NodeJS for a capture request and loads the capture once the frame has loaded', async () => {
  const { runtime, body, captures, provider, listeners } = await setup()
  await addTab(runtime, { id: 'extra', label: 'Extra tab' })
  press()
  act(() => { body.view.getByRole('tab', { name: 'Extra tab' }).click() })
  const frame = body.view.getByTitle('NodeJS inspector') as HTMLIFrameElement
  expect(frame.closest('[role="tabpanel"]')?.hasAttribute('hidden')).toBe(true)
  const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => undefined)
  act(() => { frame.dispatchEvent(new Event('load')) })
  expect(post).not.toHaveBeenCalled()
  act(() => { captures.open(capture('7', 1_700_000_000_007)) })
  expect(body.view.getByRole('tab', { name: 'NodeJS inspector' }).getAttribute('aria-selected')).toBe('true')
  expect(frame.closest('[role="tabpanel"]')?.hasAttribute('hidden')).toBe(false)
  expect(post).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenLastCalledWith({ type: INSPECTOR_OPEN_CAPTURE_MESSAGE, captureId: '7', capturedAt: 1_700_000_000_007 }, window.location.origin)
  act(() => { captures.open(capture('8', 1_700_000_000_008)) })
  expect(post).toHaveBeenLastCalledWith({ type: INSPECTOR_OPEN_CAPTURE_MESSAGE, captureId: '8', capturedAt: 1_700_000_000_008 }, window.location.origin)
  await provider.dispose()
  expect(listeners.size).toBe(0)
})

it('opens a hidden panel for a capture request and loads it after the frame loads', async () => {
  const { body, captures } = await setup()
  act(() => { captures.open(capture('7', 1_700_000_000_007)) })
  expect(body.container.querySelector('section')?.hidden).toBe(false)
  const frame = body.view.getByTitle('NodeJS inspector') as HTMLIFrameElement
  const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => undefined)
  expect(post).not.toHaveBeenCalled()
  act(() => { frame.dispatchEvent(new Event('load')) })
  expect(post).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenLastCalledWith({ type: INSPECTOR_OPEN_CAPTURE_MESSAGE, captureId: '7', capturedAt: 1_700_000_000_007 }, window.location.origin)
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
