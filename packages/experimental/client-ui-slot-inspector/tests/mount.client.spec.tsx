// @vitest-environment jsdom
/** Slot inspector registration and interactions through the production slot renderer. */

import { afterEach, expect, it, vi } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-experimental-inspector/client'
import { apply, inject } from '../src/client/index.ts'
import { apply as applyHost } from '../src/index.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    'renderer.slot.inspector.detail': {
      kind: 'list'
      scope: 'root'
      owner: { title: string }
    }
    'renderer.slot.inspector.aaa': { kind: 'single'; scope: 'root' }
    'renderer.slot.inspector.zzz': { kind: 'single'; scope: 'root' }
    'modal.slot': { kind: 'single'; scope: 'root' }
  }
  interface SlotFactoryMap {
    'renderer.slot.inspector.factory': { scope: 'root' }
    'renderer.slot.inspector.alpha': { scope: 'root' }
    'renderer.slot.inspector.zeta': { scope: 'root' }
  }
}

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
  document.body.replaceChildren()
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: undefined })
  vi.restoreAllMocks()
})

async function createRuntime(): Promise<{ runtime: SlotTestRuntime; locale: LocaleRuntime }> {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  return { runtime, locale }
}

async function setup() {
  const anchor = document.createElement('div')
  anchor.setAttribute('data-slot', 'sidebar')
  anchor.setAttribute('data-plugin', '@deepseek-ai/dsh-client-ui-test')
  const content = document.createElement('div')
  anchor.append(content)
  const scrollIntoView = vi.fn()
  Object.defineProperty(content, 'scrollIntoView', { configurable: true, value: scrollIntoView })
  document.body.append(anchor)

  const { runtime, locale } = await createRuntime()
  await runtime.declare({
    'devtools.bottom.tab': { kind: 'list', scope: 'root' },
    'sidebar': { kind: 'single', scope: 'root' },
  })
  const feature = await runtime.mount({ inject, apply })
  const tab = runtime.renderSlot('devtools.bottom.tab', {})
  await act(async () => { await Promise.resolve() })
  return { runtime, locale, feature, tab, container: tab.container, anchor, content, scrollIntoView }
}

it('registers one labeled Slots tab and no bottom-panel entry', async () => {
  const { runtime, locale, container } = await setup()
  const sidebarRow = container.querySelector('[data-slot-tree-key="slot:sidebar"]')
  expect(sidebarRow?.querySelector('[data-tree-count="registrations"]')?.getAttribute('aria-label')).toBe('Registered entries: 0')
  expect(sidebarRow?.querySelector('[data-tree-count="registrations"]')?.getAttribute('role')).toBe('img')
  expect(sidebarRow?.querySelector('[data-tree-count="instances"]')?.getAttribute('aria-label')).toBe('Instances: 1')
  expect(sidebarRow?.querySelector('[data-tree-count="instances"]')?.getAttribute('role')).toBe('img')
  const entries = runtime.slots.entries('devtools.bottom.tab')
  expect(entries).toHaveLength(1)
  expect(entries[0]?.options.id).toBe('slots')
  expect(entries[0]?.locale).toBe('slotInspector')
  expect(resolveSlotLabel(entries[0]?.options.label)).toBe('Slots')
  expect(runtime.slots.entries('shell.bottom')).toHaveLength(0)
  act(() => { locale.setLocale('zh') })
  expect(resolveSlotLabel(entries[0]?.options.label)).toBe('插槽')

  const root = container.querySelector<HTMLElement>('[data-slot-inspector-panel]')
  expect(root).not.toBeNull()
  expect(root?.getAttribute('aria-label')).toBe('插槽')
  expect(container.querySelector('[role="tree"]')?.getAttribute('aria-label')).toBe('Slot 树')
  expect(container.querySelector('button[aria-label="Close panel"]')).toBeNull()
  expect(container.querySelector('[role="separator"][aria-label="Resize the panel"]')).toBeNull()
})

it('links hover and selection to the page, shows properties, and reveals occurrences', async () => {
  const { container, anchor, content, scrollIntoView } = await setup()
  const row = container.querySelector<HTMLElement>('[data-slot-tree-key="slot:sidebar"]')
  expect(row).not.toBeNull()

  fireEvent.mouseEnter(row!)
  expect(document.querySelector('[data-slot-inspector-hover="sidebar"]')).not.toBeNull()
  act(() => { fireEvent.mouseLeave(row!) })
  expect(document.querySelector('[data-slot-inspector-hover="sidebar"]')).toBeNull()

  act(() => { fireEvent.click(row!) })
  expect(container.querySelector('[data-slot-tree-key="slot:sidebar"]')?.getAttribute('aria-selected')).toBe('true')
  expect(document.querySelector('[data-slot-inspector-selected="sidebar"]')).not.toBeNull()
  expect(document.querySelectorAll('[data-slot-inspector-flash="sidebar"]').length).toBeGreaterThan(0)
  const details = container.querySelector('aside')
  expect(details?.textContent).toContain('Declaration')
  expect(details?.textContent).toContain('Occupants')
  expect(details?.textContent).toContain('DOM')
  expect(details?.textContent).toContain('[data-slot="sidebar"]')
  expect(details?.textContent).toContain('dsh-client-ui-test')

  const occurrenceButton = container.querySelector<HTMLButtonElement>('button[data-slot-occurrence]')
  const locate = container.querySelector<HTMLButtonElement>('button[data-slot-occurrence-locate]')
  expect(locate).not.toBeNull()
  act(() => { fireEvent.click(locate!) })
  expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }))
  expect(occurrenceButton?.getAttribute('aria-pressed')).toBe('true')
  expect(content.getAttribute('data-slot-inspector-selected')).toBe('sidebar')
  expect(content.getAttribute('data-slot-inspector-flash')).toBe('sidebar')
  expect(anchor.getAttribute('data-slot')).toBe('sidebar')
})

it('switches the persistent highlight to the chosen DOM occurrence', async () => {
  const { container, content } = await setup()
  const secondAnchor = document.createElement('div')
  secondAnchor.setAttribute('data-slot', 'sidebar')
  secondAnchor.setAttribute('data-plugin', '@deepseek-ai/dsh-client-ui-test')
  const secondContent = document.createElement('div')
  secondAnchor.append(secondContent)
  await act(async () => {
    document.body.append(secondAnchor)
    await Promise.resolve()
  })
  const row = container.querySelector<HTMLElement>('[data-slot-tree-key="slot:sidebar"]')!
  act(() => { fireEvent.click(row) })
  const occurrences = container.querySelectorAll<HTMLButtonElement>('button[data-slot-occurrence]')
  expect(occurrences).toHaveLength(2)
  act(() => { fireEvent.click(occurrences[1]!) })
  expect(occurrences[0]?.getAttribute('aria-pressed')).toBe('false')
  expect(occurrences[1]?.getAttribute('aria-pressed')).toBe('true')
  expect(content.hasAttribute('data-slot-inspector-selected')).toBe(false)
  expect(secondContent.getAttribute('data-slot-inspector-selected')).toBe('sidebar')
  expect(secondContent.getAttribute('data-slot-inspector-flash')).toBe('sidebar')
  act(() => { fireEvent.click(row) })
  expect(content.getAttribute('data-slot-inspector-selected')).toBe('sidebar')
  expect(secondContent.getAttribute('data-slot-inspector-selected')).toBe('sidebar')
  expect(container.querySelector('[data-slot-tree-key="slot:sidebar"] [data-tree-count="instances"]')?.getAttribute('aria-label')).toBe('Instances: 2')
  expect(occurrences[1]?.getAttribute('aria-pressed')).toBe('false')
})

it('keeps multiple DOM occurrence disclosures open independently', async () => {
  const { container } = await setup()
  const secondAnchor = document.createElement('div')
  secondAnchor.setAttribute('data-slot', 'sidebar')
  const secondContent = document.createElement('div')
  secondAnchor.append(secondContent)
  await act(async () => {
    document.body.append(secondAnchor)
    await Promise.resolve()
  })
  const row = container.querySelector<HTMLElement>('[data-slot-tree-key="slot:sidebar"]')!
  act(() => { fireEvent.click(row) })
  const occurrences = container.querySelectorAll<HTMLButtonElement>('button[data-slot-occurrence]')
  expect(occurrences).toHaveLength(2)
  act(() => { fireEvent.click(occurrences[0]!) })
  act(() => { fireEvent.click(occurrences[1]!) })
  expect(occurrences[0]?.getAttribute('aria-expanded')).toBe('true')
  expect(occurrences[1]?.getAttribute('aria-expanded')).toBe('true')
  act(() => { fireEvent.click(occurrences[0]!) })
  expect(occurrences[0]?.getAttribute('aria-expanded')).toBe('false')
  expect(occurrences[1]?.getAttribute('aria-expanded')).toBe('true')
})

it('keeps occurrence identity and refresh details across resampling and DOM changes', async () => {
  const { container, anchor, content } = await setup()
  const secondAnchor = document.createElement('div')
  secondAnchor.setAttribute('data-slot', 'sidebar')
  const secondContent = document.createElement('div')
  secondAnchor.append(secondContent)
  document.body.append(secondAnchor)
  const row = container.querySelector<HTMLElement>('[data-slot-tree-key="slot:sidebar"]')!
  act(() => { fireEvent.click(row) })
  let occurrences = container.querySelectorAll<HTMLButtonElement>('button[data-slot-occurrence]')
  expect(occurrences).toHaveLength(2)
  act(() => { fireEvent.click(occurrences[1]!) })
  expect(secondContent.getAttribute('data-slot-inspector-selected')).toBe('sidebar')

  document.body.append(anchor)
  act(() => { fireEvent.mouseEnter(row) })
  occurrences = container.querySelectorAll<HTMLButtonElement>('button[data-slot-occurrence]')
  expect(occurrences[0]?.getAttribute('aria-pressed')).toBe('true')
  expect(occurrences[0]?.getAttribute('aria-expanded')).toBe('true')
  expect(secondContent.getAttribute('data-slot-inspector-selected')).toBe('sidebar')
  expect(content.hasAttribute('data-slot-inspector-selected')).toBe(false)

  act(() => { anchor.remove() })
  act(() => { fireEvent.mouseLeave(row) })
  occurrences = container.querySelectorAll<HTMLButtonElement>('button[data-slot-occurrence]')
  expect(occurrences).toHaveLength(1)
  expect(secondContent.getAttribute('data-slot-inspector-selected')).toBe('sidebar')
})

it('samples tree counts and the DOM list from the same render', async () => {
  const { container } = await setup()
  const row = container.querySelector<HTMLElement>('[data-slot-tree-key="slot:sidebar"]')!
  act(() => { fireEvent.click(row) })
  expect(container.querySelector('[data-slot-tree-key="slot:sidebar"] [data-tree-count="instances"]')?.getAttribute('aria-label')).toBe('Instances: 1')
  expect(container.querySelectorAll('button[data-slot-occurrence]')).toHaveLength(1)
  const secondAnchor = document.createElement('div')
  secondAnchor.setAttribute('data-slot', 'sidebar')
  secondAnchor.append(document.createElement('div'))
  document.body.append(secondAnchor)
  act(() => { fireEvent.mouseEnter(row) })
  expect(container.querySelector('[data-slot-tree-key="slot:sidebar"] [data-tree-count="instances"]')?.getAttribute('aria-label')).toBe('Instances: 2')
  expect(container.querySelectorAll('button[data-slot-occurrence]')).toHaveLength(2)
})

it('shows only an instance count for Factory rows', async () => {
  const { runtime, container } = await setup()
  const anchor = document.createElement('div')
  anchor.setAttribute('data-slot-factory', 'renderer.slot.inspector.factory')
  const content = document.createElement('div')
  anchor.append(content)
  document.body.append(anchor)
  await act(async () => {
    runtime.ctx.slots.registerFactory({ name: 'renderer.slot.inspector.factory', scope: 'root' }, () => null)
    runtime.ctx.slots.register({ name: 'devtools.bottom.tab', id: 'factory-refresh', label: 'Refresh' }, () => null)
    await Promise.resolve()
  })
  const row = container.querySelector<HTMLElement>('[data-slot-tree-key="factory:renderer.slot.inspector.factory"]')
  expect(row).not.toBeNull()
  expect(row?.querySelector('[data-tree-count="registrations"]')).toBeNull()
  expect(row?.querySelector('[data-tree-count="instances"]')?.getAttribute('aria-label')).toBe('Instances: 1')
})

it('sorts Factory roots and Slot children lexicographically', async () => {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  runtime.ctx.slots.registerFactory({ name: 'renderer.slot.inspector.zeta', scope: 'root' }, () => null)
  runtime.ctx.slots.registerFactory({ name: 'renderer.slot.inspector.factory', scope: 'root' }, () => null)
  runtime.ctx.slots.registerFactory({ name: 'renderer.slot.inspector.alpha', scope: 'root' }, () => null)
  await runtime.declare({
    'modal.slot': { kind: 'single', scope: 'root' },
    'devtools.bottom.tab': { kind: 'list', scope: 'root' },
    'renderer.slot.inspector.zzz': { kind: 'single', scope: 'root' },
    'renderer.slot.inspector.aaa': { kind: 'single', scope: 'root' },
  })
  await runtime.mount({ inject, apply })
  const tab = runtime.renderSlot('devtools.bottom.tab', {})
  await act(async () => { await Promise.resolve() })
  const childKeys = [...tab.container.ownerDocument.querySelectorAll('[data-slot-tree-key][aria-level="2"]')]
    .map(element => element.getAttribute('data-slot-tree-key'))
  expect(childKeys).toEqual([
    'slot:devtools.bottom.tab',
    'slot:modal.slot',
    'slot:renderer.slot.inspector.aaa',
    'slot:renderer.slot.inspector.zzz',
  ])
  const factoryKeys = [...tab.container.ownerDocument.querySelectorAll('[data-slot-tree-key^="factory:"][aria-level="1"]')]
    .map(element => element.getAttribute('data-slot-tree-key'))
  expect(factoryKeys).toEqual([
    'factory:renderer.slot.inspector.alpha',
    'factory:renderer.slot.inspector.factory',
    'factory:renderer.slot.inspector.zeta',
  ])
})

it('expands React-derived identity and render props for an occurrence', async () => {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'devtools.bottom.tab': { kind: 'list', scope: 'root' },
    'renderer.slot.inspector.detail': {
      kind: 'list',
      scope: 'root',
    },
  })
  await runtime.mount({ inject, apply })
  runtime.slots.register({
    name: 'renderer.slot.inspector.detail',
    id: 'plugins',
    order: 10,
    registrant: 'DetailReg',
  }, () => <span>Occurrence content</span>)
  const tab = runtime.renderSlot('devtools.bottom.tab', {})
  const detailView = runtime.renderSlot('renderer.slot.inspector.detail', { title: 'owner-title' })
  await runtime.flush()
  const row = tab.container.querySelector<HTMLElement>('[data-slot-tree-key="slot:renderer.slot.inspector.detail"]')
  expect(row).not.toBeNull()
  act(() => { fireEvent.click(row!) })
  const occurrence = tab.container.querySelector<HTMLButtonElement>('button[data-slot-occurrence]')
  expect(occurrence).not.toBeNull()
  act(() => { fireEvent.click(occurrence!) })
  expect(occurrence?.getAttribute('aria-expanded')).toBe('true')
  const details = tab.container.querySelector<HTMLElement>('[data-slot-inspector-occurrence-details]')
  expect(details).not.toBeNull()
  expect(details?.textContent).toContain('plugins')
  expect(details?.textContent).toContain('DetailReg')
  expect(details?.textContent).toContain('owner-title')
  expect(details?.textContent).toContain('Render props')
  expect(details?.textContent).not.toContain('Inject props')
  expect(details?.querySelector('details')?.hasAttribute('open')).toBe(true)
  runtime.slots.register({
    name: 'renderer.slot.inspector.detail',
    id: 'second',
    order: 20,
    registrant: 'SecondReg',
  }, () => <span>Second content</span>)
  detailView.update({ title: 'owner-title' })
  await runtime.flush()
  const refreshedDetails = tab.container.querySelector<HTMLElement>('[data-slot-inspector-occurrence-details]')
  expect(refreshedDetails?.textContent).toContain('SecondReg')
  expect(refreshedDetails?.textContent).toContain('plugins')
  act(() => { fireEvent.click(occurrence!) })
  expect(occurrence?.getAttribute('aria-expanded')).toBe('false')
  expect(tab.container.querySelector('[data-slot-inspector-occurrence-details]')).toBeNull()
})

it('navigates the tree by keyboard, draws all bounds, and resizes the panes', async () => {
  const { container } = await setup()
  const sidebar = container.querySelector<HTMLElement>('[data-slot-tree-key="slot:sidebar"]')!
  act(() => { fireEvent.click(sidebar) })
  act(() => { fireEvent.keyDown(sidebar, { key: 'ArrowUp' }) })
  const previous = container.querySelector<HTMLElement>('[aria-selected="true"]')
  expect(previous?.getAttribute('data-slot-tree-key')).toBe('slot:devtools.bottom.tab')
  act(() => { fireEvent.keyDown(previous!, { key: 'Home' }) })
  const root = container.querySelector<HTMLElement>('[aria-selected="true"]')!
  expect(root.getAttribute('data-slot-tree-key')).toBe('slot:root')
  act(() => { fireEvent.keyDown(root, { key: 'ArrowRight' }) })
  expect(container.querySelector('[aria-selected="true"]')?.getAttribute('data-slot-tree-key')).toBe('slot:devtools.bottom.tab')
  act(() => { fireEvent.keyDown(container.querySelector<HTMLElement>('[aria-selected="true"]')!, { key: 'ArrowLeft' }) })
  expect(container.querySelector('[aria-selected="true"]')?.getAttribute('data-slot-tree-key')).toBe('slot:root')
  act(() => { fireEvent.keyDown(container.querySelector<HTMLElement>('[aria-selected="true"]')!, { key: 'End' }) })
  expect(container.querySelector('[aria-selected="true"]')?.getAttribute('data-slot-tree-key')).toBe('slot:sidebar')

  const boxes = container.querySelector<HTMLButtonElement>('button[aria-label="Show all slot bounds"]')!
  act(() => { fireEvent.click(boxes) })
  expect(document.querySelector('[data-slot-inspector-box="sidebar"]')).not.toBeNull()
  act(() => { fireEvent.click(boxes) })
  expect(document.querySelector('[data-slot-inspector-box="sidebar"]')).toBeNull()

  const splitter = container.querySelector<HTMLElement>('[role="separator"][aria-label="Resize the tree and properties panes"]')!
  const before = splitter.getAttribute('aria-valuenow')
  act(() => { fireEvent.keyDown(splitter, { key: 'ArrowRight' }) })
  expect(Number(splitter.getAttribute('aria-valuenow'))).toBeGreaterThan(Number(before))
})

it('moves selection and focus to the ancestor when collapsing its branch', async () => {
  const { container } = await setup()
  const root = container.querySelector<HTMLElement>('[data-slot-tree-key="slot:root"]')!
  const child = container.querySelector<HTMLElement>('[data-slot-tree-key="slot:devtools.bottom.tab"]')!
  act(() => { fireEvent.click(child) })
  expect(child.getAttribute('aria-selected')).toBe('true')
  expect(child.tabIndex).toBe(0)
  const disclosure = root.querySelector<HTMLButtonElement>('button')!
  act(() => { fireEvent.click(disclosure) })
  expect(container.querySelector('[data-slot-tree-key="slot:devtools.bottom.tab"]')).toBeNull()
  const selected = container.querySelector<HTMLElement>('[data-slot-tree-key="slot:root"]')!
  expect(selected.getAttribute('aria-selected')).toBe('true')
  expect(selected.tabIndex).toBe(0)
  expect([...container.querySelectorAll<HTMLElement>('[role="treeitem"]')].filter(row => row.tabIndex === 0)).toHaveLength(1)
})

it('picks a target from the page and exits picker mode', async () => {
  const { container, content } = await setup()
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => content })
  const pick = container.querySelector<HTMLButtonElement>('button[aria-label="Select a slot in the page"]')!
  act(() => { fireEvent.click(pick) })
  expect(pick.getAttribute('aria-pressed')).toBe('true')
  expect(container.textContent).toContain('Move over the page and click a slot; Esc cancels.')
  expect(document.documentElement.hasAttribute('data-slot-inspector-picking')).toBe(true)

  act(() => {
    content.dispatchEvent(new MouseEvent('pointermove', { clientX: 20, clientY: 30, bubbles: true }))
  })
  expect(content.getAttribute('data-slot-inspector-hover')).toBe('sidebar')
  act(() => {
    window.dispatchEvent(new MouseEvent('click', { clientX: 20, clientY: 30, button: 0, cancelable: true }))
  })
  expect(pick.getAttribute('aria-pressed')).toBe('false')
  expect(document.documentElement.hasAttribute('data-slot-inspector-picking')).toBe(false)
  expect(container.querySelector('[data-slot-tree-key="slot:sidebar"]')?.getAttribute('aria-selected')).toBe('true')
  expect(content.hasAttribute('data-slot-inspector-hover')).toBe(false)
})

it('registers only after the tab host declares the slot and unloads with the plugin', async () => {
  const { runtime } = await createRuntime()
  const feature = await runtime.mount({ inject, apply })
  expect(runtime.slots.entries('devtools.bottom.tab')).toHaveLength(0)
  await runtime.declare({ 'devtools.bottom.tab': { kind: 'list', scope: 'root' } })
  expect(runtime.slots.entries('devtools.bottom.tab')).toHaveLength(1)
  const tab = runtime.renderSlot('devtools.bottom.tab', {})
  await act(async () => { await Promise.resolve() })
  expect(tab.container.querySelector('[data-slot-inspector-panel]')).not.toBeNull()
  await feature.dispose()
  expect(runtime.slots.entries('devtools.bottom.tab')).toHaveLength(0)
  expect(tab.container.querySelector('[data-slot-inspector-panel]')).toBeNull()
})

it('keeps the Host half inert', () => {
  expect(() => { applyHost() }).not.toThrow()
})
