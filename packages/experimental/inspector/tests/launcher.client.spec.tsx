// @vitest-environment jsdom
/** Floating Host CPU capture launcher through the production slot renderer. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, screen } from '@testing-library/react'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { registerInspectorLauncher } from '../src/client/launcher/launcher.tsx'
import { inspectorId } from '../src/shared/identity.ts'
import type { StallProfileReader, StallProfileSummary } from '../src/shared/stalls.ts'

const ENTRY_ID = 'experimental-inspector.launcher'
const POSITION_STORAGE_KEY = 'dsh.experimental-inspector.launcher-position.v0'
const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
  sessionStorage.clear()
  localStorage.clear()
  vi.restoreAllMocks()
})

/** One retained capture with a canonical id. */
function profile(id: string, capturedAt: number, durationMs: number): StallProfileSummary {
  return { id: inspectorId<'StallProfileId'>(id, 'id'), capturedAt, durationMs }
}

/** Worker-side retained captures with synchronous subscriber delivery. */
class FakeStalls implements StallProfileReader {
  readonly profiles: StallProfileSummary[] = []
  listCalls = 0
  private failures = 0
  private holding = false
  private readonly held: Array<{
    resolve: (profiles: readonly StallProfileSummary[]) => void
    reject: (error: Error) => void
  }> = []
  private readonly listeners = new Set<(profiles: readonly StallProfileSummary[]) => void>()

  /** @returns The retained captures, oldest first. */
  list(): Promise<readonly StallProfileSummary[]> {
    this.listCalls += 1
    if (this.holding) {
      return new Promise((resolve, reject) => { this.held.push({ resolve, reject }) })
    }
    if (this.failures > 0) {
      this.failures -= 1
      return Promise.reject(new Error('offline'))
    }
    return Promise.resolve([...this.profiles])
  }

  /** @param listener - receives the retained snapshot on subscribe and on every publish. */
  subscribe(listener: (profiles: readonly StallProfileSummary[]) => void): () => void {
    this.listeners.add(listener)
    listener([...this.profiles])
    return () => { this.listeners.delete(listener) }
  }

  /** @param count - number of subsequent list calls that reject. */
  failNext(count: number): void {
    this.failures = count
  }

  /** Hold the next list call until {@link settle}. */
  hold(): void {
    this.holding = true
  }

  /** @param fail - settle the oldest held call with a failure instead of the snapshot. */
  settle(fail = false): void {
    const entry = this.held.shift()
    if (entry === undefined) return
    this.holding = false
    if (fail) entry.reject(new Error('offline'))
    else entry.resolve([...this.profiles])
  }

  /** @param profiles - replacement retained snapshot, published to subscribers. */
  publish(profiles: readonly StallProfileSummary[]): void {
    this.profiles.splice(0, this.profiles.length, ...profiles)
    for (const listener of [...this.listeners]) listener([...this.profiles])
  }

  get subscriberCount(): number {
    return this.listeners.size
  }
}

async function setup() {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  const stalls = new FakeStalls()
  runtime.ctx.provide('inspector', { stalls } as never)
  await runtime.declare({ 'shell.overlay': { kind: 'list', scope: 'root' } })
  const opened = vi.fn<(capture?: StallProfileSummary) => void>()
  const plugin = {
    inject: ['slots', 'locale', 'inspector'],
    apply: (ctx: typeof runtime.ctx) => { registerInspectorLauncher(ctx, opened) },
  }
  const provider = await runtime.mount(plugin)
  const body = runtime.renderSlot('shell.overlay', {})
  return { runtime, locale, provider, body, stalls, plugin, opened }
}

type Bench = Awaited<ReturnType<typeof setup>>

/** The launcher button, addressed by its effective accessible name. */
function launcher(body: Bench['body'], name: string | RegExp = /NodeJS inspector and Host CPU captures/): HTMLElement {
  return body.view.getByRole('button', { name })
}

/** The launcher's inline `[right, bottom]` offsets; empty strings while the stylesheet's corner applies. */
function offsets(button: HTMLElement): [string, string] {
  return [button.style.getPropertyValue('--inspector-launcher-right'), button.style.getPropertyValue('--inspector-launcher-bottom')]
}

/**
 * Lay the 34px launcher out by its offsets, 16px from the corner by default, in jsdom's 1024x768 viewport.
 * @returns a dispatcher of pointer events on the launcher.
 */
function pointers(button: HTMLElement): (type: string, clientX: number, clientY: number, init?: PointerEventInit) => void {
  Object.assign(button, {
    setPointerCapture: () => {},
    getBoundingClientRect: () => {
      const [right, bottom] = offsets(button).map(offset => Number.parseFloat(offset || '16'))
      return { left: window.innerWidth - 34 - right!, top: window.innerHeight - 34 - bottom!, width: 34, height: 34 }
    },
  })
  return (type, clientX, clientY, init = {}) => {
    act(() => { button.dispatchEvent(new PointerEvent(type, { clientX, clientY, pointerId: 1, bubbles: true, ...init })) })
  }
}

/** Click the launcher as a pointer does; `HTMLElement.click()` reports the click count of keyboard activation. */
function pointerClick(button: HTMLElement): void {
  act(() => { button.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true })) })
}

/** Publish a retained snapshot into the rendered launcher. */
function publish(stalls: FakeStalls, profiles: readonly StallProfileSummary[]): void {
  act(() => { stalls.publish(profiles) })
}

/** Open the capture menu and wait until it renders. */
async function openMenu(body: Bench['body']): Promise<void> {
  act(() => { launcher(body).click() })
  await screen.findByRole('menu')
}

/** The menu rows in document order, excluding the pinned footer actions. */
function captureRows(): HTMLElement[] {
  return screen.getAllByRole('menuitem').filter(row => row.textContent !== 'Refresh' && row.textContent !== 'Open NodeJS inspector')
}

/** Local `YYYY-MM-DD` date of one capture. */
function dateText(capturedAt: number): string {
  const at = new Date(capturedAt)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

/** Local `HH:MM:SS` clock of one capture. */
function clockText(capturedAt: number): string {
  const at = new Date(capturedAt)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
}

it('shows the bare launcher until the Worker retains an unviewed capture', async () => {
  const { body, stalls } = await setup()
  expect(launcher(body)).toBeDefined()
  expect(launcher(body).textContent).toBe('')
  expect(launcher(body).getAttribute('aria-haspopup')).toBe('menu')
  expect(launcher(body).getAttribute('aria-expanded')).toBe('false')
  const at = Date.UTC(2026, 0, 2, 3, 4, 5)
  publish(stalls, [profile('1', at, 120)])
  expect(launcher(body, 'NodeJS inspector and Host CPU captures, 1 not viewed').textContent).toBe('1')
  publish(stalls, [profile('1', at, 120), profile('2', at + 1, 5)])
  expect(launcher(body, 'NodeJS inspector and Host CPU captures, 2 not viewed').textContent).toBe('2')
})

it('caps the badge at 99+', async () => {
  const { body, stalls } = await setup()
  const at = Date.UTC(2026, 0, 2, 3, 4, 5)
  publish(stalls, Array.from({ length: 120 }, (_, index) => profile(String(index + 1), at + index, 1)))
  expect(launcher(body, 'NodeJS inspector and Host CPU captures, 120 not viewed').textContent).toBe('99+')
})

it('lists retained captures newest first with local time and duration, then opens one in the panel', async () => {
  const { body, stalls, opened } = await setup()
  const older = Date.UTC(2026, 0, 2, 3, 4, 5)
  const newer = Date.UTC(2026, 0, 2, 3, 4, 9)
  publish(stalls, [profile('7', older, 42), profile('9', newer, 512.6)])
  await openMenu(body)
  expect(screen.getByText('Captured stalls')).toBeDefined()
  const rows = captureRows()
  expect(rows.map(row => row.textContent)).toEqual([
    `${dateText(newer)} ${clockText(newer)}513 ms`,
    `${dateText(older)} ${clockText(older)}42 ms`,
  ])
  expect(rows[0]?.querySelector('time')?.getAttribute('datetime')).toBe(new Date(newer).toISOString())
  act(() => { rows[0]!.click() })
  expect(opened).toHaveBeenCalledWith(profile('9', newer, 512.6))
  expect(screen.queryByRole('menu')).toBeNull()
})

it('omits the date of a capture taken today', async () => {
  const { body, stalls } = await setup()
  const today = Date.now()
  publish(stalls, [profile('1', today, 230)])
  await openMenu(body)
  expect(captureRows().map(row => row.textContent)).toEqual([`${clockText(today)}230 ms`])
})

it('keeps viewed captures viewed across a reload of the same tab', async () => {
  const { runtime, provider, body, stalls, plugin } = await setup()
  const at = Date.UTC(2026, 0, 2, 3, 4, 5)
  publish(stalls, [profile('1', at, 10), profile('2', at + 1, 20)])
  await openMenu(body)
  await screen.findByRole('menuitem', { name: /20 ms/ })
  expect(launcher(body).textContent).toBe('')
  await provider.dispose()
  await act(async () => { await runtime.mount(plugin) })
  expect(launcher(body).textContent).toBe('')
  // A Worker restart reuses id 1 for a new capture; its capture time differs, so it counts as unviewed.
  publish(stalls, [profile('1', at + 60_000, 30)])
  expect(launcher(body, 'NodeJS inspector and Host CPU captures, 1 not viewed').textContent).toBe('1')
})

it('marks the listed captures viewed, drops evicted ids, and counts a returning capture again', async () => {
  const { body, stalls } = await setup()
  const at = Date.UTC(2026, 0, 2, 3, 4, 5)
  publish(stalls, [profile('1', at, 10), profile('2', at + 1, 20)])
  expect(launcher(body, 'NodeJS inspector and Host CPU captures, 2 not viewed')).toBeDefined()
  await openMenu(body)
  expect(await screen.findByRole('menuitem', { name: `${dateText(at + 1)} ${clockText(at + 1)}20 ms` })).toBeDefined()
  expect(launcher(body).textContent).toBe('')
  // Eviction drops the viewed id; the survivor stays viewed.
  publish(stalls, [profile('2', at + 1, 20)])
  expect(launcher(body).textContent).toBe('')
  // The evicted capture returns as a new unviewed one.
  publish(stalls, [profile('1', at, 10), profile('2', at + 1, 20)])
  expect(launcher(body, 'NodeJS inspector and Host CPU captures, 1 not viewed').textContent).toBe('1')
  // A capture retained while the list stays open counts too.
  publish(stalls, [profile('1', at, 10), profile('2', at + 1, 20), profile('3', at + 2, 30)])
  expect(launcher(body, 'NodeJS inspector and Host CPU captures, 2 not viewed').textContent).toBe('2')
})

it('shows the empty state, refreshes on demand, and retries a failed load', async () => {
  const { body, stalls } = await setup()
  await openMenu(body)
  const empty = await screen.findByRole('menuitem', { name: 'No captured stalls' }) as HTMLButtonElement
  expect(empty.disabled).toBe(true)
  expect(stalls.listCalls).toBe(1)
  const at = Date.UTC(2026, 0, 2, 3, 4, 5)
  publish(stalls, [profile('1', at, 10)])
  act(() => { screen.getByRole('menuitem', { name: 'Refresh' }).click() })
  expect(await screen.findByRole('menuitem', { name: /10 ms/ })).toBeDefined()
  expect(stalls.listCalls).toBe(2)
  stalls.failNext(1)
  act(() => { screen.getByRole('menuitem', { name: 'Refresh' }).click() })
  const failed = await screen.findByRole('menuitem', { name: 'Could not load captures' }) as HTMLButtonElement
  expect(failed.disabled).toBe(true)
  act(() => { screen.getByRole('menuitem', { name: 'Refresh' }).click() })
  expect(await screen.findByRole('menuitem', { name: /10 ms/ })).toBeDefined()
})

it('ignores a list result that settles after the menu closed', async () => {
  const { body, stalls } = await setup()
  const at = Date.UTC(2026, 0, 2, 3, 4, 5)
  publish(stalls, [profile('1', at, 10)])
  stalls.hold()
  await openMenu(body)
  act(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
  expect(screen.queryByRole('menu')).toBeNull()
  await act(async () => { stalls.settle() })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(launcher(body).getAttribute('aria-expanded')).toBe('false')
  // A failure settling after close is equally ignored.
  stalls.hold()
  await openMenu(body)
  act(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
  await act(async () => { stalls.settle(true) })
  expect(launcher(body).getAttribute('aria-expanded')).toBe('false')
})

it('switches copy with the active locale', async () => {
  const { body, locale, stalls } = await setup()
  publish(stalls, [profile('1', Date.UTC(2026, 0, 2, 3, 4, 5), 10)])
  act(() => { locale.setLocale('zh') })
  act(() => { launcher(body, 'NodeJS 诊断与 Host CPU 采样，1 条未查看').click() })
  expect(await screen.findByText('卡顿采样')).toBeDefined()
  expect(screen.getByRole('menuitem', { name: '刷新' })).toBeDefined()
  expect(screen.getByRole('menuitem', { name: '打开 NodeJS 诊断' })).toBeDefined()
})

it('disposes the entry and its subscription on unload and starts empty on reload', async () => {
  const { runtime, provider, body, stalls, plugin } = await setup()
  publish(stalls, [profile('1', Date.UTC(2026, 0, 2, 3, 4, 5), 10)])
  expect(stalls.subscriberCount).toBe(1)
  expect(runtime.slots.entries('shell.overlay').some(entry => entry.options.id === ENTRY_ID)).toBe(true)
  await provider.dispose()
  expect(stalls.subscriberCount).toBe(0)
  expect(runtime.slots.entries('shell.overlay').some(entry => entry.options.id === ENTRY_ID)).toBe(false)
  expect(body.container.querySelector('button')).toBeNull()
  await act(async () => { await runtime.mount(plugin) })
  expect(launcher(body, 'NodeJS inspector and Host CPU captures, 1 not viewed').textContent).toBe('1')
})

it('opens the bottom panel without a capture from the menu footer', async () => {
  const { body, opened } = await setup()
  await openMenu(body)
  const focusAtOpen: Array<Element | null> = []
  opened.mockImplementation(() => { focusAtOpen.push(document.activeElement) })
  act(() => { screen.getByRole('menuitem', { name: 'Open NodeJS inspector' }).click() })
  expect(opened).toHaveBeenCalledWith(undefined)
  // The panel records the focused element as the control to refocus on close.
  expect(focusAtOpen).toEqual([launcher(body)])
  expect(screen.queryByRole('menu')).toBeNull()
})

it('follows a dragged pointer inside the viewport and keeps the position across a reload', async () => {
  const { runtime, provider, body, plugin } = await setup()
  const button = launcher(body)
  const pointer = pointers(button)
  expect(offsets(button)).toEqual(['', ''])
  pointer('pointerdown', 990, 735)
  pointer('pointermove', 987, 733)
  expect(offsets(button)).toEqual(['', ''])
  pointer('pointermove', 890, 535)
  expect(offsets(button)).toEqual(['116px', '216px'])
  // Returning within the threshold of the press keeps following the pointer.
  pointer('pointermove', 989, 735)
  expect(offsets(button)).toEqual(['17px', '16px'])
  pointer('pointermove', -5000, -5000)
  expect(offsets(button)).toEqual(['990px', '734px'])
  pointer('pointermove', 5000, 5000)
  expect(offsets(button)).toEqual(['0px', '0px'])
  expect(localStorage.getItem(POSITION_STORAGE_KEY)).toBeNull()
  pointer('pointerup', 890, 535)
  expect(offsets(button)).toEqual(['116px', '216px'])
  expect(localStorage.getItem(POSITION_STORAGE_KEY)).toBe('{"right":116,"bottom":216}')
  // The release of the drag clicks the launcher without opening the list.
  pointerClick(button)
  expect(button.getAttribute('aria-expanded')).toBe('false')
  pointer('pointermove', 400, 400)
  expect(offsets(button)).toEqual(['116px', '216px'])
  // The next drag starts from where the launcher is drawn.
  pointer('pointerdown', 890, 535)
  pointer('pointerup', 880, 535)
  expect(offsets(button)).toEqual(['126px', '216px'])
  await provider.dispose()
  await act(async () => { await runtime.mount(plugin) })
  expect(offsets(launcher(body))).toEqual(['126px', '216px'])
})

it('toggles the list for a press released in place and for keyboard activation after a drag', async () => {
  const { body } = await setup()
  const button = launcher(body)
  const pointer = pointers(button)
  pointer('pointerdown', 990, 735)
  pointer('pointermove', 993, 738)
  pointer('pointerup', 993, 738)
  expect(offsets(button)).toEqual(['', ''])
  expect(localStorage.getItem(POSITION_STORAGE_KEY)).toBeNull()
  pointerClick(button)
  await screen.findByRole('menu')
  pointerClick(button)
  expect(screen.queryByRole('menu')).toBeNull()
  // A drag released where the browser reports no click leaves keyboard activation working.
  pointer('pointerdown', 990, 735)
  pointer('pointerup', 900, 735)
  act(() => { button.click() })
  await screen.findByRole('menu')
  act(() => { button.click() })
  // A press after a drag whose click never arrived toggles the list again.
  pointer('pointerdown', 900, 735)
  pointer('pointerup', 800, 735)
  pointer('pointerdown', 800, 735)
  pointer('pointerup', 800, 735)
  pointerClick(button)
  await screen.findByRole('menu')
})

it('lets a finger travel further than a mouse before the press becomes a drag', async () => {
  const { body } = await setup()
  const button = launcher(body)
  const pointer = pointers(button)
  // A tap whose finger slid 9px is still a tap: the launcher stays and the click opens the list.
  pointer('pointerdown', 990, 735, { pointerType: 'touch' })
  pointer('pointermove', 981, 744, { pointerType: 'touch' })
  pointer('pointerup', 981, 744, { pointerType: 'touch' })
  expect(offsets(button)).toEqual(['', ''])
  pointerClick(button)
  await screen.findByRole('menu')
  pointerClick(button)
  pointer('pointerdown', 990, 735, { pointerType: 'touch' })
  pointer('pointermove', 980, 735, { pointerType: 'touch' })
  expect(offsets(button)).toEqual(['26px', '16px'])
  pointer('pointerup', 980, 735, { pointerType: 'touch' })
  expect(localStorage.getItem(POSITION_STORAGE_KEY)).toBe('{"right":26,"bottom":16}')
})

it('returns to where the press found it when the drag is cancelled', async () => {
  const { body } = await setup()
  const button = launcher(body)
  const pointer = pointers(button)
  for (const end of ['pointercancel', 'lostpointercapture']) {
    pointer('pointerdown', 990, 735)
    pointer('pointermove', 890, 535)
    expect(offsets(button)).toEqual(['116px', '216px'])
    pointer(end, 890, 535)
    expect(offsets(button)).toEqual(['', ''])
    pointer('pointermove', 700, 400)
    pointer('pointerup', 700, 400)
    expect(offsets(button)).toEqual(['', ''])
  }
  expect(localStorage.getItem(POSITION_STORAGE_KEY)).toBeNull()
  // The click after a cancelled drag is an ordinary one.
  pointerClick(button)
  await screen.findByRole('menu')
})

it('follows only the primary button of the pointer that pressed first', async () => {
  const { body } = await setup()
  const button = launcher(body)
  const pointer = pointers(button)
  pointer('pointerdown', 990, 735, { button: 2 })
  pointer('pointermove', 890, 535)
  pointer('pointerup', 890, 535)
  expect(offsets(button)).toEqual(['', ''])
  pointer('pointerdown', 990, 735)
  pointer('pointerdown', 990, 735, { pointerId: 2 })
  pointer('pointermove', 500, 300, { pointerId: 2 })
  pointer('pointerup', 500, 300, { pointerId: 2 })
  pointer('pointercancel', 500, 300, { pointerId: 2 })
  expect(offsets(button)).toEqual(['', ''])
  pointer('pointerup', 890, 535)
  expect(offsets(button)).toEqual(['116px', '216px'])
})

it.each(['not json', 'null', '[116,216]', '{"right":116}', '{"right":116,"bottom":"216"}', '{"right":1e999,"bottom":216}'])(
  'starts in the corner of the stylesheet for the stored position %s', async (stored) => {
    localStorage.setItem(POSITION_STORAGE_KEY, stored)
    const { body } = await setup()
    expect(offsets(launcher(body))).toEqual(['', ''])
  },
)

it('drags without storage and starts in the corner of the stylesheet', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
  const { body } = await setup()
  const button = launcher(body)
  const pointer = pointers(button)
  expect(offsets(button)).toEqual(['', ''])
  pointer('pointerdown', 990, 735)
  pointer('pointerup', 890, 535)
  expect(offsets(button)).toEqual(['116px', '216px'])
})
