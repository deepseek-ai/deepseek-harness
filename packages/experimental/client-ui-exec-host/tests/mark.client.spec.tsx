// @vitest-environment jsdom
/** The mark of the New Session workspace control: the execution host a Session's tool calls run on. */
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ExecHostMark, type ExecHostMarkProps } from '../src/client/ExecHostMark.tsx'
import type { ExecHostListStatus } from '../src/client/hosts.ts'
import { en, zh, type ExecHostLocaleKey } from '../src/client/locales.ts'
import type { ExecHostOptionHost } from '../src/types.ts'

beforeEach(() => {
  vi.useFakeTimers()
  // A hover-capable pointer, and the keyboard as the last input, as on a desktop page before any pointer moved.
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
  fireEvent.keyDown(document.body, { key: 'Tab' })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function translator(dictionary: Record<ExecHostLocaleKey, string>): ExecHostMarkProps['t'] {
  return ((key: ExecHostLocaleKey, params?: Record<string, string>): string =>
    Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), dictionary[key])) as ExecHostMarkProps['t']
}

const HOSTS: readonly ExecHostOptionHost[] = [{ handle: 'build', displayName: 'Build machine' }]
const ON_BUILD = { id: 'build', cwd: '/home/dev/projects/acme-api' }
const TIP = `Tool calls run on Build machine in ${ON_BUILD.cwd}. The file tree, terminals, and diffs of this window show an empty folder on this machine.`

type Selection = { readonly id: string; readonly cwd: string } | null | undefined

/**
 * Render the mark where the workspace control seats it: inside the control's one button, which names itself by the
 * mark and then by its own label.
 */
function renderMark(selection: Selection, options: {
  readonly hosts?: readonly ExecHostOptionHost[]
  readonly status?: ExecHostListStatus
  readonly dictionary?: Record<ExecHostLocaleKey, string>
  /** Render the mark alone, outside any button. */
  readonly bare?: boolean
} = {}) {
  const hosts = createSnapshotStore<readonly ExecHostOptionHost[]>(options.hosts ?? HOSTS)
  const status = createSnapshotStore<ExecHostListStatus>(options.status ?? 'listed')
  const current = { selection }
  const onClick = vi.fn()
  const props = {
    sessionId: 'sess' as SessionId,
    useProjection: (key: string) => key === 'workingDirectoryHost' ? current.selection : undefined,
    useExecHosts: bindSnapshotSelector(hosts),
    useExecHostsStatus: bindSnapshotSelector(status),
    t: translator(options.dictionary ?? en),
  } as ExecHostMarkProps
  const control = () => options.bare === true
    ? <ExecHostMark {...props} />
    : (
      <button type="button" id="control" aria-label="Choose workspace" aria-labelledby="marks control" onClick={onClick}>
        <span id="marks"><ExecHostMark {...props} /></span>
        <span>acme-api</span>
      </button>
    )
  const view = render(control())
  return {
    view, hosts, status, onClick,
    marks: view.container.querySelector<HTMLElement>('#marks')!,
    control: view.container.querySelector<HTMLElement>('#control')!,
    /** Render again after the Session's log names another machine. */
    moveTo(next: Selection): void {
      current.selection = next
      view.rerender(control())
    },
  }
}

/** What the mark shows: its visible name, or null when the icon stands alone. */
function visibleName(): string | null {
  const shown = document.querySelector('[data-exec-host-mark] > [aria-hidden="true"]')
  if (shown === null) throw new Error('the mark is not rendered')
  expect(shown.querySelectorAll('svg')).toHaveLength(1)
  return shown.querySelector('span:last-child:not(:first-child)')?.textContent ?? null
}

/** Move a pointer of one kind onto an element. */
function enter(element: HTMLElement, pointerType = 'mouse'): void {
  fireEvent(element, createEvent.pointerEnter(element, { pointerType }))
}

/** Let a hovering pointer rest for the tooltip's delay. */
function rest(): void {
  act(() => { vi.advanceTimersByTime(500) })
}

it('names the host of a Session on an execution host before the workspace: an icon, the name, and a separator', () => {
  const { marks } = renderMark(ON_BUILD)
  const mark = marks.querySelector<HTMLElement>('[data-exec-host-mark]')!
  expect(visibleName()).toBe('Build machine')
  // The icon and the visible name, the statement for assistive technology, then the line before the workspace.
  expect([...mark.children].map(part => part.textContent)).toEqual(['Build machine', 'Runs on Build machine', ''])
})

it('states the host once in the control\'s name, whole, whatever the row leaves of the visible name', () => {
  renderMark(ON_BUILD)
  // The visible name is hidden from assistive technology, so the name reads the statement and then the control's own label.
  expect(screen.getByRole('button', { name: 'Runs on Build machine Choose workspace' })).toBeTruthy()
  cleanup()
  renderMark(ON_BUILD, { dictionary: zh })
  expect(screen.getByRole('button', { name: '在 Build machine 上运行 Choose workspace' })).toBeTruthy()
})

it('is content of the control\'s one button: nothing in it takes focus or a click of its own', () => {
  const { marks, onClick } = renderMark(ON_BUILD)
  expect(marks.querySelectorAll('button, a, input, [tabindex], [role], [title]')).toHaveLength(0)
  fireEvent.click(screen.getByText('Build machine'))
  expect(onClick).toHaveBeenCalledOnce()
  expect(screen.getAllByRole('button')).toHaveLength(1)
})

it.each([
  ['a Session on this machine', null],
  ['a Session whose log names no machine yet', undefined],
])('shows nothing for %s, whatever hosts are listed, and explains nothing', (_case, selection) => {
  const { marks, control } = renderMark(selection)
  expect(marks.innerHTML).toBe('')
  expect(screen.getByRole('button', { name: 'Choose workspace' })).toBeTruthy()
  enter(control)
  rest()
  expect(screen.queryByRole('tooltip')).toBeNull()
})

it('is the icon alone until the Host has sent its list, then the display name, without the handle in between', () => {
  const { hosts, status, control } = renderMark({ id: 'ssh-dev', cwd: '/srv' }, { hosts: [], status: 'pending' })
  expect(visibleName()).toBeNull()
  // Neither the accessible name nor a tooltip states the handle meanwhile.
  expect(screen.getByRole('button', { name: 'Choose workspace' })).toBeTruthy()
  enter(control)
  rest()
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent(control, createEvent.pointerLeave(control, { pointerType: 'mouse' }))
  // The list arrives in two steps, the hosts and then the fact that the Host answered.
  act(() => { hosts.set([{ handle: 'ssh-dev', displayName: 'dev' }]) })
  expect(visibleName()).toBeNull()
  act(() => { status.set('listed') })
  expect(visibleName()).toBe('dev')
  expect(screen.getByRole('button', { name: 'Runs on dev Choose workspace' })).toBeTruthy()
})

it('follows the list: a host that is renamed, and one the list no longer holds, which keeps its handle', () => {
  const { hosts, control } = renderMark(ON_BUILD)
  act(() => { hosts.set([{ handle: 'build', displayName: 'Build box' }]) })
  expect(visibleName()).toBe('Build box')
  act(() => { hosts.set([{ handle: 'ci', displayName: 'CI machine' }]) })
  expect(visibleName()).toBe('build')
  expect(screen.getByRole('button', { name: 'Runs on build Choose workspace' })).toBeTruthy()
  // Only a list the Host sent can say that the machine is gone.
  enter(control)
  rest()
  expect(screen.getByRole('tooltip').textContent).toBe(`Tool calls run on build in ${ON_BUILD.cwd}. That machine is no longer available.`)
})

it('names the host by its handle once the list\'s stream failed, and does not call the machine unavailable', () => {
  const { control } = renderMark(ON_BUILD, { hosts: [], status: 'failed' })
  expect(visibleName()).toBe('build')
  enter(control)
  rest()
  expect(screen.getByRole('tooltip').textContent).toBe(TIP.replace('Build machine', 'build'))
})

it('follows the Session to another host, and to this machine', () => {
  const view = renderMark(ON_BUILD, { hosts: [...HOSTS, { handle: 'ci', displayName: 'CI machine' }] })
  // The projection follows the Session's log, so a host the model changed to shows without a read.
  view.moveTo({ id: 'ci', cwd: '/srv' })
  expect(visibleName()).toBe('CI machine')
  view.moveTo(null)
  expect(view.marks.innerHTML).toBe('')
})

it('explains the host and the folder in a tooltip of the control while a pointer rests anywhere on it', () => {
  const { control } = renderMark(ON_BUILD)
  // The pointer enters the control over its title, not over the mark.
  enter(control)
  expect(screen.queryByRole('tooltip')).toBeNull()
  rest()
  const bubble = screen.getByRole('tooltip')
  expect(bubble.textContent).toBe(TIP)
  // The bubble stands outside the button: it is no part of the control's name, and a press on it is no press of the control.
  expect(control.contains(bubble)).toBe(false)
  expect(screen.getByRole('button', { name: 'Runs on Build machine Choose workspace' })).toBeTruthy()
  fireEvent(control, createEvent.pointerLeave(control, { pointerType: 'mouse' }))
  expect(screen.queryByRole('tooltip')).toBeNull()
})

it('shows the same tooltip while the keyboard focuses the control, and withdraws it on blur', () => {
  const { control } = renderMark(ON_BUILD)
  fireEvent.focus(control)
  expect(screen.getByRole('tooltip').textContent).toBe(TIP)
  fireEvent.blur(control)
  expect(screen.queryByRole('tooltip')).toBeNull()
  // Focus that a pointer press gave the control raises nothing.
  fireEvent.pointerDown(document.body)
  fireEvent.focus(control)
  expect(screen.queryByRole('tooltip')).toBeNull()
})

it('withdraws the tooltip when the control is pressed, and keeps it away while the control\'s menu is open', () => {
  const { control, onClick } = renderMark(ON_BUILD)
  enter(control)
  rest()
  expect(screen.getByRole('tooltip')).toBeTruthy()
  // The press opens the control's menu, which the bubble must not cover.
  fireEvent.click(control)
  expect(onClick).toHaveBeenCalledOnce()
  expect(screen.queryByRole('tooltip')).toBeNull()
  control.setAttribute('aria-expanded', 'true')
  fireEvent(control, createEvent.pointerLeave(control, { pointerType: 'mouse' }))
  enter(control)
  rest()
  expect(screen.queryByRole('tooltip')).toBeNull()
  control.setAttribute('aria-expanded', 'false')
  enter(control)
  rest()
  expect(screen.getByRole('tooltip')).toBeTruthy()
})

it('raises no tooltip for a touch, which opens the control\'s menu, and a touch withdraws one the keyboard raised', () => {
  const { control } = renderMark(ON_BUILD)
  enter(control, 'touch')
  rest()
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.focus(control)
  expect(screen.getByRole('tooltip')).toBeTruthy()
  fireEvent(control, createEvent.pointerDown(control, { pointerType: 'touch' }))
  expect(screen.queryByRole('tooltip')).toBeNull()
})

it('lets go of the control when the Session leaves the host', () => {
  const view = renderMark(ON_BUILD)
  fireEvent.focus(view.control)
  expect(screen.getByRole('tooltip')).toBeTruthy()
  view.moveTo(null)
  expect(screen.queryByRole('tooltip')).toBeNull()
  // The control is the workspace control of a Session on this machine again: nothing follows its pointer.
  enter(view.control)
  rest()
  fireEvent.blur(view.control)
  fireEvent.focus(view.control)
  expect(screen.queryByRole('tooltip')).toBeNull()
})

it('is its own anchor where it stands in no button', () => {
  renderMark(ON_BUILD, { bare: true })
  const mark = document.querySelector<HTMLElement>('[data-exec-host-mark]')!
  enter(mark)
  rest()
  expect(screen.getByRole('tooltip').textContent).toBe(TIP)
})
