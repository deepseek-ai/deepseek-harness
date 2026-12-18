// @vitest-environment jsdom
/**
 * The sidebar header action "Add a folder on another machine": its button, and its flow of the host, the host's
 * connection, and the folder there.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { RemoteError, type RemoteFailure } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { ICON_REGULAR_STROKE } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DirectoryBrowserDialogProps } from '@deepseek-ai/dsh-client-ui-directory-picker-browse/src/client/flow.ts'
import { DirectoryBrowserDialog } from '@deepseek-ai/dsh-client-ui-directory-picker-browse/src/client/flow.ts'
import { en as browserEn } from '@deepseek-ai/dsh-client-ui-directory-picker-browse/src/client/locales.ts'
import {
  AddRemoteWorkspace, type AddRemoteWorkspaceFace, type AddRemoteWorkspaceProps,
} from '../src/client/AddRemoteWorkspace.tsx'
import { en, zh, type ExecHostLocaleKey } from '../src/client/locales.ts'
import type { ExecHostOptionHost, ExecHostOptionListing, ExecHostOptionUnavailableReason } from '../src/types.ts'

afterEach(cleanup)

/** Interpolate one dictionary entry. */
function fill(text: string, params?: Record<string, string>): string {
  return Object.entries(params ?? {}).reduce<string>((value, [name, replacement]) => value.replaceAll(`{${name}}`, replacement), text)
}

function translator(dictionary: Record<ExecHostLocaleKey, string>): AddRemoteWorkspaceProps['t'] {
  return ((key: ExecHostLocaleKey, params?: Record<string, string>): string => fill(dictionary[key], params)) as AddRemoteWorkspaceProps['t']
}

/** One English label the browse package's dialog Factory injects. */
function copy(key: keyof typeof browserEn): string {
  return browserEn[key]
}

/**
 * Stand-in for the renderer's standing seat: the real dialog definition of the browse provider.
 * @param defined - whether this page defines the dialog Factory.
 */
function factories(defined: boolean): RenderFactorySlot {
  return (_name, props, options) => {
    if (!defined) return options?.fallback ?? null
    const t = ((key: keyof typeof browserEn, params?: Record<string, string>): string => fill(browserEn[key], params)) as Parameters<typeof DirectoryBrowserDialog>[0]['t']
    return <DirectoryBrowserDialog {...(props as DirectoryBrowserDialogProps)} t={t} />
  }
}

const BUILD: ExecHostOptionHost = { handle: 'build', displayName: 'Build host' }
const CI: ExecHostOptionHost = { handle: 'ci', displayName: 'CI host' }

/** The execution host's home directory, and one directory below it. */
const HOME: ExecHostOptionListing = {
  path: '/home/build',
  root: '/',
  home: '/home/build',
  crumbs: [
    { name: '/', path: '/', hidden: false },
    { name: 'home', path: '/home', hidden: false },
    { name: 'build', path: '/home/build', hidden: false },
  ],
  directories: [{ name: 'alpha', path: '/home/build/alpha', hidden: false }],
  truncated: false,
}
const ALPHA: ExecHostOptionListing = {
  path: '/home/build/alpha',
  root: '/',
  home: '/home/build',
  crumbs: [...HOME.crumbs, { name: 'alpha', path: '/home/build/alpha', hidden: false }],
  directories: [],
  truncated: false,
}

/** A connection Remote result the flow accepts without opening a host. */
const connected = { ok: true as const, value: undefined }
type Connect = AddRemoteWorkspaceFace['connect']

const missing = (path: string): RemoteFailure =>
  new RemoteError('execHostOption/not-a-directory', `cannot list "${path}": not found`, { path, parent: '/home' })
const unavailable = (reason?: ExecHostOptionUnavailableReason): RemoteFailure =>
  new RemoteError('execHostOption/unavailable', 'the connection closed', { host: 'build', ...reason === undefined ? {} : { reason } })
const unknownHost = (): RemoteFailure => new RemoteError('execHostOption/unknown-host', 'unknown host "build"', { handle: 'build' })
const workspaceFailed = (): RemoteFailure =>
  new RemoteError('execHostOption/workspace-failed', 'EACCES', { host: 'build', cwd: '/home/build' })

/** Render the header action over a scripted face; a listing the script does not name fails with `missing`. */
function renderAction(script: {
  readonly busy?: boolean
  readonly hosts?: readonly ExecHostOptionHost[]
  readonly dictionary?: Record<ExecHostLocaleKey, string>
  readonly defined?: boolean
  readonly connect?: Connect
  readonly listDirectories?: AddRemoteWorkspaceFace['listDirectories']
  readonly createWorkspace?: AddRemoteWorkspaceFace['createWorkspace']
  readonly addWorkspace?: AddRemoteWorkspaceProps['addWorkspace']
} = {}) {
  const hosts = createSnapshotStore<readonly ExecHostOptionHost[]>(script.hosts ?? [BUILD, CI])
  const listings: Readonly<Record<string, ExecHostOptionListing>> = { '/home/build': HOME, '/home/build/alpha': ALPHA }
  const defaultList: AddRemoteWorkspaceFace['listDirectories'] = async (_handle, path) => {
    const resolved = path ?? '/home/build'
    const listed = listings[resolved]
    return listed === undefined ? { ok: false, error: missing(resolved) } : { ok: true, value: listed }
  }
  const defaultCreate: AddRemoteWorkspaceFace['createWorkspace'] = async (handle, cwd) => ({ ok: true, value: { path: `/store/${handle}${cwd}` } })
  const defaultConnect: Connect = async () => connected
  const connect = vi.fn(script.connect ?? defaultConnect)
  const listDirectories = vi.fn(script.listDirectories ?? defaultList)
  const createWorkspace = vi.fn(script.createWorkspace ?? defaultCreate)
  const addWorkspace = vi.fn(script.addWorkspace ?? (async () => true))
  // The callback the header passes now; `ownedAgain` replaces it, as an owner with an inline callback does on every render.
  let handed: AddRemoteWorkspaceProps['addWorkspace'] = addWorkspace
  // The connect call the renderer injects now; `connectAgain` replaces it.
  let injected: Connect = connect
  const seats = {
    t: translator(script.dictionary ?? en),
    useExecHosts: bindSnapshotSelector(hosts),
    listDirectories, createWorkspace,
    renderFactorySlot: factories(script.defined ?? true),
  }
  const props = (busy: boolean) => ({ busy, addWorkspace: handed, connect: injected, ...seats }) as AddRemoteWorkspaceProps
  const view = render(<AddRemoteWorkspace {...props(script.busy ?? false)} />)
  return {
    hosts, connect, listDirectories, createWorkspace, addWorkspace, view,
    /** The header's button. */
    button: (): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name: BUTTON }),
    /** Press the header's button, which starts a flow. */
    press(): void { fireEvent.click(screen.getByRole('button', { name: BUTTON })) },
    /** Render again as the header does while it is busy or idle. */
    owned(busy: boolean): void { view.rerender(<AddRemoteWorkspace {...props(busy)} />) },
    /** Render again with a new header callback, which reaches the same spy. */
    ownedAgain(): void {
      handed = async path => await addWorkspace(path)
      view.rerender(<AddRemoteWorkspace {...props(false)} />)
    },
    /** Render again with a new connect call, which reaches the same spy. */
    connectAgain(): void {
      injected = async (handle, signal, onProgress) => await connect(handle, signal, onProgress)
      view.rerender(<AddRemoteWorkspace {...props(false)} />)
    },
  }
}

/** Accessible name of the header's button, and title of the list of hosts. */
const BUTTON = 'Add a folder on another machine'
const LIST = BUTTON
/** What the list of hosts asks for, and what it asks for while it shows why the last choice led nowhere. */
const CHOOSE = 'Choose the machine the folder is on.'
const RETRY = 'Choose the machine to try again.'

/** The sentence under the title of the list of hosts. */
function asked(): string {
  return screen.getByRole('dialog', { name: LIST }).querySelector('p:not([role])')?.textContent ?? ''
}

/** The rows of the host list, by accessible name. */
function listed(): string[] {
  return rows().map(button => button.textContent ?? '')
}

/** The row buttons of the host list, without its close button. */
function rows(): HTMLButtonElement[] {
  return [...screen.getByRole('dialog', { name: LIST }).querySelectorAll<HTMLButtonElement>('li button')]
}

/** Choose one host and wait for the directory browser it opens, which names the host. */
async function browse(name: string): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole('button', { name }))
  return await screen.findByRole('dialog', { name: `Select a folder on ${name}` })
}

/** The directory browser's confirm button, once the browser has a folder to confirm. */
async function confirmable(): Promise<HTMLButtonElement> {
  const open = await screen.findByRole<HTMLButtonElement>('button', { name: copy('browser.open') })
  await waitFor(() => { expect(open.disabled).toBe(false) })
  return open
}

it('renders one plain icon button, named for what it adds, and no dialog until it is pressed', () => {
  const action = renderAction()
  const { container } = action.view
  // The header gives the button its form, so the entry adds no element and no style of its own beside it.
  expect(container.querySelectorAll('button')).toHaveLength(1)
  expect(container.firstElementChild).toBe(action.button())
  // The package's own drawing of a folder and a cloud, at the size, color and stroke of the header's shared glyphs.
  const glyph = action.button().querySelector('svg')
  expect(glyph?.getAttribute('aria-hidden')).toBe('true')
  expect([glyph?.getAttribute('width'), glyph?.getAttribute('height')]).toEqual(['16', '16'])
  expect(glyph?.getAttribute('stroke')).toBe('currentColor')
  expect(glyph?.getAttribute('stroke-width')).toBe(String(ICON_REGULAR_STROKE))
  expect([...glyph?.querySelectorAll('path') ?? []].map(path => path.getAttribute('vector-effect')))
    .toEqual(['non-scaling-stroke', 'non-scaling-stroke'])
  expect(action.button().textContent).toBe('')
  expect(action.button().disabled).toBe(false)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(action.listDirectories).not.toHaveBeenCalled()
})

it('explains the button in a tooltip while a pointer rests on it, in the page\'s language', () => {
  vi.useFakeTimers()
  // The tooltip asks whether the device has a pointer that can hover.
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
  try {
    const action = renderAction({ dictionary: zh })
    const button = action.view.getByRole('button', { name: zh.flowTitle })
    fireEvent.pointerEnter(button, { pointerType: 'mouse' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByRole('tooltip').textContent).toBe(zh.flowTitle)
  } finally {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

it('is disabled while the header adds a workspace by another route', () => {
  const action = renderAction({ busy: true })
  expect(action.button().disabled).toBe(true)
  action.press()
  expect(screen.queryByRole('dialog')).toBeNull()
  action.owned(false)
  expect(action.button().disabled).toBe(false)
})

it('lists each host by its name, and no row for this machine', () => {
  renderAction().press()
  const dialog = screen.getByRole('dialog', { name: LIST })
  expect(asked()).toBe(CHOOSE)
  expect(listed()).toEqual(['Build host', 'CI host'])
  // The first row takes the dialog's initial focus.
  expect(rows().map(button => button.hasAttribute('data-modal-autofocus'))).toEqual([true, false])
  expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  // The dialog is outside the header, which gives every button inside it the header's form.
  expect(dialog.closest('body > *')?.contains(screen.getByRole('button', { name: BUTTON }))).toBe(false)
})

it('follows the Host\'s list while the list is open', async () => {
  const action = renderAction()
  action.press()
  action.hosts.set([BUILD, CI, { handle: 'gpu', displayName: 'GPU host' }])
  await waitFor(() => { expect(listed()).toEqual(['Build host', 'CI host', 'GPU host']) })
  // A list that started with a choice keeps being one, also when a single host is left.
  action.hosts.set([CI])
  await waitFor(() => { expect(listed()).toEqual(['CI host']) })
})

it('focuses the first host when the one a person came back from is no longer listed', async () => {
  const action = renderAction()
  action.press()
  await browse('CI host')
  action.hosts.set([BUILD, { handle: 'gpu', displayName: 'GPU host' }])
  fireEvent.click(screen.getByRole('button', { name: copy('browser.cancel') }))
  await waitFor(() => { expect(listed()).toEqual(['Build host', 'GPU host']) })
  expect(rows().map(button => button.hasAttribute('data-modal-autofocus'))).toEqual([true, false])
})

it('adds the handle to hosts that share one display name, in the list, the folder dialog\'s title and its notices, and to no other host', async () => {
  const action = renderAction({
    hosts: [{ handle: 'ssh-a', displayName: 'staging' }, BUILD, { handle: 'ssh-b', displayName: 'staging' }],
    listDirectories: async handle => handle === 'ssh-b' ? { ok: false, error: unavailable('unreachable') } : { ok: true, value: HOME },
    createWorkspace: async () => ({ ok: false, error: workspaceFailed() }),
  })
  action.press()
  // The handle is part of each row's name, so assistive technology hears the difference as well.
  expect(listed()).toEqual(['staging ssh-a', 'Build host', 'staging ssh-b'])
  expect(screen.getByRole('button', { name: 'staging ssh-b' })).toBeTruthy()
  // A name is shown whole: no row carries a tooltip that only a pointer could read.
  expect(rows().some(button => button.querySelector('[title]') !== null || button.hasAttribute('title'))).toBe(false)

  // The dialog of one of the two says which one it is on, and so does what goes wrong there.
  const dialog = await browse('staging ssh-a')
  expect(dialog.querySelector('h2')?.textContent).toBe('Select a folder on staging ssh-a')
  fireEvent.click(await confirmable())
  expect((await screen.findByRole('alert')).textContent).toBe(fill(en.workspaceLocalFailed, { path: '/home/build', host: 'staging ssh-a' }))
  fireEvent.click(screen.getByRole('button', { name: 'staging ssh-b' }))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(fill(en.unreachable, { host: 'staging ssh-b' })) })
  // A host with a name of its own keeps it bare.
  expect((await browse('Build host')).querySelector('h2')?.textContent).toBe('Select a folder on Build host')
})

it('keeps the folder a person browsed to while the header renders again with a new callback, and hands the folder to the latest one', async () => {
  const action = renderAction()
  action.press()
  const dialog = await browse('Build host')
  fireEvent.click(await screen.findByText('alpha'))
  // The dialog has a folder below the home directory selected, with its path editor open.
  await waitFor(() => { expect(action.listDirectories).toHaveBeenCalledWith('build', '/home/build/alpha', expect.any(AbortSignal)) })
  fireEvent.click(await screen.findByRole('button', { name: copy('browser.editPath') }))
  const editor = screen.getByRole<HTMLInputElement>('textbox', { name: copy('browser.editPath') })
  expect(editor.value).toBe('/home/build/alpha/')
  const reads = action.listDirectories.mock.calls.length

  // The header behind the dialog renders again, as it does when a pointer crosses it, and hands over a new callback.
  action.ownedAgain()
  action.ownedAgain()
  await new Promise((resolve) => { setImmediate(resolve) })
  expect(action.listDirectories.mock.calls.filter(([, path]) => path === undefined)).toHaveLength(1)
  expect(action.listDirectories).toHaveBeenCalledTimes(reads)
  expect(dialog.isConnected).toBe(true)
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: copy('browser.editPath') })).toBe(editor)
  expect(editor.value).toBe('/home/build/alpha/')

  // The folder confirmed afterwards reaches the callback of the latest render.
  fireEvent.keyDown(editor, { key: 'Escape' })
  fireEvent.click(await confirmable())
  await waitFor(() => { expect(action.addWorkspace).toHaveBeenCalledWith('/store/build/home/build/alpha') })
})

it('browses the chosen host under a title that names it, and has the header add the workspace of the confirmed directory', async () => {
  let created: (answer: Awaited<ReturnType<AddRemoteWorkspaceFace['createWorkspace']>>) => void = () => {}
  let added: (answer: boolean) => void = () => {}
  const action = renderAction({
    createWorkspace: async () => await new Promise((resolve) => { created = resolve }),
    addWorkspace: async () => await new Promise((resolve) => { added = resolve }),
  })
  action.press()
  const dialog = await browse('Build host')
  expect(dialog.querySelector('h2')?.textContent).toBe('Select a folder on Build host')
  // The dialog asks for its first level in an effect, which runs after the dialog is on the page.
  await waitFor(() => { expect(action.listDirectories).toHaveBeenCalledWith('build', undefined, expect.any(AbortSignal)) })
  expect(await screen.findByRole('button', { name: copy('browser.home') })).toBeTruthy()
  // The Host creates no folder on a host, so the dialog offers no New folder action.
  expect(screen.queryByRole('button', { name: copy('browser.newFolder') })).toBeNull()

  fireEvent.click(await screen.findByText('alpha'))
  const open = await confirmable()
  fireEvent.click(open)
  expect(action.createWorkspace).toHaveBeenCalledWith('build', '/home/build/alpha')
  // The dialog stays up and cannot confirm twice while the Host creates the directory.
  await waitFor(() => { expect(open.disabled).toBe(true) })
  expect(action.addWorkspace).not.toHaveBeenCalled()

  created({ ok: true, value: { path: '/store/abc/alpha' } })
  await waitFor(() => { expect(action.addWorkspace).toHaveBeenCalledWith('/store/abc/alpha') })
  // The header adds the workspace while the dialog stays busy.
  action.owned(true)
  expect(open.disabled).toBe(true)
  expect(dialog.isConnected).toBe(true)

  // Once the header has added it, the flow has ended, and the next press starts another.
  await act(async () => {
    added(true)
    await Promise.resolve()
  })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(screen.queryByRole('alert')).toBeNull()
  action.owned(false)
  action.press()
  expect(listed()).toEqual(['Build host', 'CI host'])
})

it('ends the flow from the list, and returns to the list from a host\'s directory browser with the focus on that host', async () => {
  const action = renderAction()
  action.button().focus()
  action.press()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Build host' }))
  await browse('CI host')
  fireEvent.click(screen.getByRole('button', { name: copy('browser.cancel') }))
  // Leaving one host's folders is not leaving the flow: another host can be chosen.
  await waitFor(() => { expect(listed()).toEqual(['Build host', 'CI host']) })
  // The list opens where a person left it, which in a long list is also the row it scrolls to.
  expect(rows().map(button => button.hasAttribute('data-modal-autofocus'))).toEqual([false, true])
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'CI host' }))
  expect(action.createWorkspace).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).toBeNull()
  await browse('Build host')
  fireEvent.click(screen.getByRole('button', { name: copy('browser.cancel') }))
  await waitFor(() => { expect(listed()).toHaveLength(2) })

  // Closing the list ends the flow, and the focus is back on the header's button.
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(action.button())
  expect(action.addWorkspace).not.toHaveBeenCalled()
})

it.each<[string, RemoteFailure, ExecHostLocaleKey, Record<string, string>]>([
  ['a home directory that is no directory', missing('/home/build'), 'missingDirectory', { path: '/home/build' }],
  ['a host the Host no longer lists', unknownHost(), 'hostUnavailable', { host: 'Build host' }],
  ['a host that cannot be reached', unavailable('unreachable'), 'unreachable', { host: 'Build host' }],
  ['a host without Node.js', unavailable('nodeNotFound'), 'nodeNotFound', { host: 'Build host' }],
  ['a failure with no known cause', unavailable(), 'hostReadFailed', { host: 'Build host' }],
])('returns to the list and explains there %s', async (_case, error, key, params) => {
  const action = renderAction({ listDirectories: async handle => handle === 'build' ? { ok: false, error } : { ok: true, value: HOME } })
  action.press()
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  // A host whose home directory cannot be read has nothing to browse, so the list comes back with the reason.
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe(fill(en[key], params))
  expect(screen.getByRole('dialog', { name: LIST }).contains(alert)).toBe(true)
  // The list now says that choosing the host tries again.
  expect(asked()).toBe(RETRY)
  expect(listed()).toEqual(['Build host', 'CI host'])
  // The focus is on the host that failed, the first row here.
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Build host' }))
  // Choosing the host again reads its home directory again.
  const reads = action.listDirectories.mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  await waitFor(() => { expect(action.listDirectories).toHaveBeenCalledTimes(reads + 1) })
  expect(action.listDirectories.mock.calls.at(-1)?.slice(0, 2)).toEqual(['build', undefined])
  await screen.findByRole('alert')
  // Choosing another host drops the reason, and the list asks its first question again.
  await browse('CI host')
  fireEvent.click(screen.getByRole('button', { name: copy('browser.cancel') }))
  await waitFor(() => { expect(listed()).toHaveLength(2) })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(asked()).toBe(CHOOSE)
})

it('keeps the list free of the failure of a host whose directory browser was already dismissed', async () => {
  let answer: (result: Awaited<ReturnType<AddRemoteWorkspaceFace['listDirectories']>>) => void = () => {}
  renderAction({ listDirectories: async () => await new Promise((resolve) => { answer = resolve }) }).press()
  await browse('Build host')
  fireEvent.click(screen.getByRole('button', { name: copy('browser.cancel') }))
  await waitFor(() => { expect(listed()).toHaveLength(2) })
  // The read fails once its dialog is gone. Whatever the flow made of that is on the page when this act returns.
  await act(async () => { answer({ ok: false, error: unavailable('unreachable') }) })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(asked()).toBe(CHOOSE)
})

it('opens the only host\'s directory browser at once, with no list to choose from', async () => {
  const action = renderAction({ hosts: [BUILD] })
  action.press()
  const dialog = await screen.findByRole('dialog', { name: 'Select a folder on Build host' })
  expect(screen.queryByRole('dialog', { name: LIST })).toBeNull()
  await waitFor(() => { expect(action.listDirectories).toHaveBeenCalledWith('build', undefined, expect.any(AbortSignal)) })
  // A second host that appears meanwhile does not take the dialog away.
  action.hosts.set([BUILD, CI])
  await screen.findByRole('button', { name: copy('browser.home') })
  expect(dialog.isConnected).toBe(true)

  fireEvent.click(await confirmable())
  await waitFor(() => { expect(action.addWorkspace).toHaveBeenCalledWith('/store/build/home/build') })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it('ends a flow that skipped the list when the only host\'s directory browser is dismissed', async () => {
  const action = renderAction({ hosts: [BUILD] })
  action.button().focus()
  action.press()
  await screen.findByRole('dialog', { name: 'Select a folder on Build host' })
  fireEvent.click(screen.getByRole('button', { name: copy('browser.cancel') }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(action.button())
})

it('reports in the list of hosts that the only host\'s home directory could not be read, although the flow skipped the list', async () => {
  let reachable = false
  const action = renderAction({
    hosts: [BUILD],
    listDirectories: async () => reachable ? { ok: true, value: HOME } : { ok: false, error: unavailable('unreachable') },
  })
  action.button().focus()
  action.press()
  // Nothing else on the page would say why no folder dialog came up.
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe(fill(en.unreachable, { host: 'Build host' }))
  expect(screen.getByRole('dialog', { name: LIST }).contains(alert)).toBe(true)
  // With one host and nothing to choose between, the list says what choosing it does.
  expect(asked()).toBe(RETRY)
  expect(listed()).toEqual(['Build host'])
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Build host' }))

  // The host can be tried again from there, and its folder dialog now has the list to return to.
  reachable = true
  await browse('Build host')
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: copy('browser.cancel') }))
  await waitFor(() => { expect(listed()).toEqual(['Build host']) })
  // Closing the report ends the flow with the focus on the header's button.
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(action.button())
})

it('reports in the list of hosts that the only host\'s folder could not be added as a workspace', async () => {
  const action = renderAction({ hosts: [BUILD], createWorkspace: async () => ({ ok: false, error: workspaceFailed() }) })
  action.press()
  await screen.findByRole('dialog', { name: 'Select a folder on Build host' })
  fireEvent.click(await confirmable())
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe(fill(en.workspaceLocalFailed, { path: '/home/build', host: 'Build host' }))
  expect(screen.getByRole('dialog', { name: LIST }).contains(alert)).toBe(true)
  expect(asked()).toBe(RETRY)
  expect(listed()).toEqual(['Build host'])
  expect(action.addWorkspace).not.toHaveBeenCalled()
})

it('names in the directory browser the folder that could not be read below the home directory, in the page\'s language', async () => {
  const action = renderAction({
    dictionary: zh,
    listDirectories: async (_handle, path) => path === undefined ? { ok: true, value: HOME } : { ok: false, error: unavailable() },
  })
  fireEvent.click(action.view.getByRole('button', { name: zh.flowTitle }))
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  const dialog = await screen.findByRole('dialog', { name: fill(zh.browserTitle, { host: 'Build host' }) })
  fireEvent.click(await screen.findByText('alpha'))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe(fill(zh.directoryReadFailed, { path: '/home/build/alpha', host: 'Build host' }))
  // The browser still shows the level above, so the failure stays in it.
  expect(dialog.contains(alert)).toBe(true)
})

it.each<[string, RemoteFailure, ExecHostLocaleKey, Record<string, string>]>([
  ['the directory is gone', missing('/home/build'), 'missingDirectory', { path: '/home/build' }],
  ['the Host no longer lists the host', unknownHost(), 'hostUnavailable', { host: 'Build host' }],
  ['the host cannot be reached', unavailable('unreachable'), 'unreachable', { host: 'Build host' }],
  ['the host is unavailable for no known cause', unavailable(), 'workspaceFailed', { path: '/home/build', host: 'Build host' }],
  ['this machine cannot create its directory', workspaceFailed(), 'workspaceLocalFailed', { path: '/home/build', host: 'Build host' }],
])('returns to the list and explains there that the workspace was not created when %s', async (_case, error, key, params) => {
  const action = renderAction({ createWorkspace: async () => ({ ok: false, error }) })
  action.press()
  await browse('Build host')
  fireEvent.click(await confirmable())
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe(fill(en[key], params))
  expect(screen.getByRole('dialog', { name: LIST }).contains(alert)).toBe(true)
  expect(asked()).toBe(RETRY)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Build host' }))
  expect(action.addWorkspace).not.toHaveBeenCalled()
  // The host's folder dialog opens again from there, and can confirm again.
  await browse('Build host')
  expect((await confirmable()).disabled).toBe(false)
})

it('says that this machine could not create its folder, without advice about the host, in the page\'s language', async () => {
  const action = renderAction({ dictionary: zh, createWorkspace: async () => ({ ok: false, error: workspaceFailed() }) })
  fireEvent.click(action.view.getByRole('button', { name: zh.flowTitle }))
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  fireEvent.click(await confirmable())
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe(fill(zh.workspaceLocalFailed, { path: '/home/build', host: 'Build host' }))
  expect(alert.textContent).toContain('本机')
  expect(alert.textContent).not.toBe(fill(zh.workspaceFailed, { path: '/home/build', host: 'Build host' }))
  expect(screen.getByRole('dialog', { name: zh.flowTitle }).textContent).toContain(zh.flowRetry)
})

it('opens the host\'s folder dialog on the folder that failed, and on its home directory once that is left', async () => {
  let creatable = false
  const action = renderAction({
    createWorkspace: async (handle, cwd) => creatable ? { ok: true, value: { path: `/store/${handle}${cwd}` } } : { ok: false, error: workspaceFailed() },
  })
  /** The host and path of the first read a dialog made after `reads` earlier ones: the level it started on. */
  const startedOn = (reads: number): unknown[] | undefined => action.listDirectories.mock.calls[reads]?.slice(0, 2)
  /** Confirm the folder `alpha` below the home directory, which the Host then fails to create a workspace for. */
  const failOnAlpha = async (): Promise<void> => {
    fireEvent.click(await screen.findByText('alpha'))
    await waitFor(() => { expect(action.listDirectories).toHaveBeenCalledWith('build', '/home/build/alpha', expect.any(AbortSignal)) })
    fireEvent.click(await confirmable())
    expect((await screen.findByRole('alert')).textContent)
      .toBe(fill(en.workspaceLocalFailed, { path: '/home/build/alpha', host: 'Build host' }))
  }
  action.press()
  await browse('Build host')
  await failOnAlpha()

  // Choosing the host again starts on the folder that failed, so trying again is one press.
  let reads = action.listDirectories.mock.calls.length
  const dialog = await browse('Build host')
  await waitFor(() => { expect(startedOn(reads)).toEqual(['build', '/home/build/alpha']) })
  expect(dialog.querySelector('h2')?.textContent).toBe('Select a folder on Build host')
  fireEvent.click(await confirmable())
  await waitFor(() => { expect(action.createWorkspace).toHaveBeenCalledTimes(2) })
  expect(action.createWorkspace.mock.calls.at(-1)).toEqual(['build', '/home/build/alpha'])
  await screen.findByRole('alert')

  // A person who leaves that dialog starts at the home directory the next time.
  await browse('Build host')
  fireEvent.click(screen.getByRole('button', { name: copy('browser.cancel') }))
  await waitFor(() => { expect(listed()).toHaveLength(2) })
  reads = action.listDirectories.mock.calls.length
  await browse('Build host')
  await waitFor(() => { expect(startedOn(reads)).toEqual(['build', undefined]) })

  // The folder fails again, another host is chosen meanwhile, and the first host then starts at home as well.
  await failOnAlpha()
  await browse('CI host')
  fireEvent.click(screen.getByRole('button', { name: copy('browser.cancel') }))
  await waitFor(() => { expect(listed()).toHaveLength(2) })
  reads = action.listDirectories.mock.calls.length
  await browse('Build host')
  await waitFor(() => { expect(startedOn(reads)).toEqual(['build', undefined]) })

  // Once the folder can be created, confirming it from where it failed adds the workspace.
  await failOnAlpha()
  creatable = true
  await browse('Build host')
  fireEvent.click(await confirmable())
  await waitFor(() => { expect(action.addWorkspace).toHaveBeenCalledWith('/store/build/home/build/alpha') })
})

it('starts at the home directory again when the folder that failed cannot be read any more', async () => {
  let gone = false
  const action = renderAction({
    listDirectories: async (_handle, path) => {
      if (path === undefined || path === '/home/build') return { ok: true, value: HOME }
      return gone ? { ok: false, error: missing(path) } : { ok: true, value: ALPHA }
    },
    createWorkspace: async () => ({ ok: false, error: workspaceFailed() }),
  })
  action.press()
  await browse('Build host')
  fireEvent.click(await screen.findByText('alpha'))
  await waitFor(() => { expect(action.listDirectories).toHaveBeenCalledWith('build', '/home/build/alpha', expect.any(AbortSignal)) })
  fireEvent.click(await confirmable())
  await screen.findByRole('alert')

  // The folder is gone from the host: its dialog has no level to start on, and the list says so.
  gone = true
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(fill(en.missingDirectory, { path: '/home/build/alpha' })) })
  // The next choice of the host does not ask for that folder again.
  const reads = action.listDirectories.mock.calls.length
  await browse('Build host')
  await waitFor(() => { expect(action.listDirectories.mock.calls[reads]?.slice(0, 2)).toEqual(['build', undefined]) })
})

it('keeps the folder dialog while the header adds another workspace, and hands the folder over once the header is free', async () => {
  let created: (answer: Awaited<ReturnType<AddRemoteWorkspaceFace['createWorkspace']>>) => void = () => {}
  const action = renderAction({ createWorkspace: async () => await new Promise((resolve) => { created = resolve }) })
  action.press()
  const dialog = await browse('Build host')
  const open = await confirmable()
  fireEvent.click(open)
  await waitFor(() => { expect(action.createWorkspace).toHaveBeenCalledOnce() })
  // The header starts adding a workspace by another route before the Host has created the directory.
  action.owned(true)
  await act(async () => {
    created({ ok: true, value: { path: '/store/abc/build' } })
    await Promise.resolve()
  })
  // A request now would be refused and the folder lost, so the flow waits with its dialog, which is frozen.
  await new Promise((resolve) => { setImmediate(resolve) })
  expect(action.addWorkspace).not.toHaveBeenCalled()
  expect(dialog.isConnected).toBe(true)
  expect(open.disabled).toBe(true)
  expect(screen.queryByRole('alert')).toBeNull()

  // The header is free again: the folder is handed over, and the flow ends when the header has answered.
  action.owned(false)
  await waitFor(() => { expect(action.addWorkspace).toHaveBeenCalledWith('/store/abc/build') })
  expect(action.addWorkspace).toHaveBeenCalledOnce()
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it('hands the header nothing when the action is withdrawn while the flow waits for the header', async () => {
  const action = renderAction()
  action.press()
  await browse('Build host')
  action.owned(true)
  // The folder dialog is frozen while the header is busy, so the confirmation is the one made just before.
  action.owned(false)
  fireEvent.click(await confirmable())
  action.owned(true)
  await waitFor(() => { expect(action.createWorkspace).toHaveBeenCalledOnce() })
  await new Promise((resolve) => { setImmediate(resolve) })
  expect(action.addWorkspace).not.toHaveBeenCalled()
  action.view.unmount()
  await new Promise((resolve) => { setImmediate(resolve) })
  expect(action.addWorkspace).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('ends the flow without a report of its own when the header does not add the workspace', async () => {
  // The header shows a directory the Host refuses in its own dialog, and a request it refuses adds nothing.
  const action = renderAction({ addWorkspace: async () => false })
  action.press()
  await browse('Build host')
  fireEvent.click(await confirmable())
  await waitFor(() => { expect(action.addWorkspace).toHaveBeenCalledWith('/store/build/home/build') })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(action.addWorkspace).toHaveBeenCalledOnce()
})

it('hands the header nothing for a workspace the Host creates after the action was withdrawn', async () => {
  let created: (answer: Awaited<ReturnType<AddRemoteWorkspaceFace['createWorkspace']>>) => void = () => {}
  const action = renderAction({ createWorkspace: async () => await new Promise((resolve) => { created = resolve }) })
  action.press()
  await browse('Build host')
  fireEvent.click(await confirmable())
  await waitFor(() => { expect(action.createWorkspace).toHaveBeenCalledOnce() })
  const reads = action.listDirectories.mock.calls.length
  action.view.unmount()
  created({ ok: true, value: { path: '/store/late' } })
  await new Promise((resolve) => { setImmediate(resolve) })
  // Neither the header nor the Host hears from the flow again, and nothing of it is left on the page.
  expect(action.addWorkspace).not.toHaveBeenCalled()
  expect(action.listDirectories).toHaveBeenCalledTimes(reads)
  expect(action.createWorkspace).toHaveBeenCalledOnce()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('says that the page has no folder browser, and ends the flow when that notice is closed', async () => {
  const action = renderAction({ defined: false })
  action.press()
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  expect((await screen.findByRole('alert')).textContent).toBe(en.browserMissing)
  expect(screen.queryByRole('list')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

/** The connection dialog of one host, while its open runs. */
const opening = (host: string): string => fill(en.connectTitle, { host })
/** The connection dialog of one host, once its open failed. */
const notOpened = (host: string): string => fill(en.connectFailedTitle, { host })
const unreachable = (): RemoteFailure => unavailable('unreachable')

it('opens the chosen host before its folders, without a dialog for a connection that is open already', async () => {
  const action = renderAction()
  action.press()
  await browse('CI host')
  expect(action.connect).toHaveBeenCalledWith('ci', expect.any(AbortSignal), expect.any(Function))
  // The folders are read once the connection is open.
  await waitFor(() => { expect(action.listDirectories).toHaveBeenCalledWith('ci', undefined, expect.any(AbortSignal)) })
  expect(action.connect.mock.invocationCallOrder[0]).toBeLessThan(action.listDirectories.mock.invocationCallOrder[0]!)
  expect(screen.queryByRole('dialog', { name: opening('CI host') })).toBeNull()
})

it('reveals progress only for a connection that does not settle promptly, then opens the host\'s folders', async () => {
  let finish: (value: typeof connected) => void = () => {}
  let report: Parameters<Connect>[2] = () => {}
  const connect = vi.fn<Connect>(async (_handle, _signal, onProgress) => {
    report = onProgress
    return await new Promise((resolve) => { finish = resolve })
  })
  const action = renderAction({ connect })
  action.press()
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  // Inside the delay the list of hosts stays, and nothing covers it.
  expect(screen.queryByRole('dialog', { name: opening('Build host') })).toBeNull()
  expect(listed()).toEqual(['Build host', 'CI host'])
  const dialog = await screen.findByRole('dialog', { name: opening('Build host') }, { timeout: 5_000 })
  expect(screen.queryByRole('dialog', { name: LIST })).toBeNull()
  expect(dialog.textContent).toContain(en.connectWaiting)
  await act(async () => {
    report({ kind: 'stage', stage: 'node' })
    report({ kind: 'log', line: 'first line' })
    report({ kind: 'log', line: 'warn: slow mirror' })
  })
  expect(screen.getByRole('status').textContent).toBe(en['stage.node'])
  expect(dialog.querySelector('pre')?.textContent).toBe('first line\nwarn: slow mirror')
  expect(() => { report({ kind: 'unexpected' } as never) }).toThrow('unreachable variant')
  expect(action.listDirectories).not.toHaveBeenCalled()
  await act(async () => { finish(connected) })
  await screen.findByRole('dialog', { name: 'Select a folder on Build host' })
  expect(screen.queryByRole('dialog', { name: opening('Build host') })).toBeNull()
  expect(action.listDirectories).toHaveBeenCalledWith('build', undefined, expect.any(AbortSignal))
})

it('shows why a host could not be opened, with the log of the attempt and only its newest 200 lines', async () => {
  const connect = vi.fn<Connect>(async (_handle, _signal, onProgress) => {
    for (let index = 0; index < 205; index++) onProgress({ kind: 'log', line: `line ${String(index)}` })
    return { ok: false, error: unreachable() }
  })
  const action = renderAction({ connect })
  action.press()
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  const dialog = await screen.findByRole('dialog', { name: notOpened('Build host') })
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(fill(en.unreachable, { host: 'Build host' }))
  const lines = dialog.querySelector('pre')?.textContent.split('\n') ?? []
  expect(lines).toHaveLength(200)
  expect([lines[0], lines.at(-1)]).toEqual(['line 5', 'line 204'])
  // No folder of a host that could not be opened is read.
  expect(action.listDirectories).not.toHaveBeenCalled()
})

it('names in the page\'s language what a connection failed for, with a fallback when the cause is unknown', async () => {
  const failure = new RemoteError('execHostOption/unavailable', 'Node executable node was not found', { host: 'build', reason: 'nodeNotFound' })
  const chinese = renderAction({ dictionary: zh, connect: async () => ({ ok: false, error: failure }) })
  fireEvent.click(chinese.view.getByRole('button', { name: zh.flowTitle }))
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  const dialog = await screen.findByRole('dialog', { name: fill(zh.connectFailedTitle, { host: 'Build host' }) })
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(fill(zh.nodeNotFound, { host: 'Build host' }))
  cleanup()

  const action = renderAction({ connect: async () => ({ ok: false, error: new RemoteError('gateway/internal', 'no connection', {}) }) })
  action.press()
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  expect((await screen.findByRole('dialog', { name: notOpened('Build host') })).querySelector('[role="alert"]')?.textContent)
    .toBe(en.connectFailedBody)
})

it('names a host that shares its display name by its handle in the connection dialog as well', async () => {
  const action = renderAction({
    hosts: [{ handle: 'ssh-a', displayName: 'staging' }, { handle: 'ssh-b', displayName: 'staging' }],
    connect: async () => ({ ok: false, error: unreachable() }),
  })
  action.press()
  fireEvent.click(screen.getByRole('button', { name: 'staging ssh-b' }))
  const dialog = await screen.findByRole('dialog', { name: notOpened('staging ssh-b') })
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(fill(en.unreachable, { host: 'staging ssh-b' }))
  expect(action.connect).toHaveBeenCalledWith('ssh-b', expect.any(AbortSignal), expect.any(Function))
})

it('lets a later choice replace a connection in flight and ignores what the replaced one reports', async () => {
  const attempts: {
    readonly handle: string
    readonly signal: AbortSignal
    readonly report: Parameters<Connect>[2]
    readonly finish: (value: Awaited<ReturnType<Connect>>) => void
  }[] = []
  const connect = vi.fn<Connect>(async (handle, signal, report) =>
    await new Promise((finish) => { attempts.push({ handle, signal, report, finish }) }))
  const action = renderAction({ connect })
  action.press()
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  // Still inside the delay: the list is up, so another host can be chosen.
  fireEvent.click(screen.getByRole('button', { name: 'CI host' }))
  expect(attempts.map(attempt => [attempt.handle, attempt.signal.aborted])).toEqual([['build', true], ['ci', false]])
  await screen.findByRole('dialog', { name: opening('CI host') }, { timeout: 5_000 })
  // The replaced open reports and then succeeds while the second host still connects. The page stays on the second
  // host's connection, and reads no folder of a host that is not open.
  await act(async () => {
    attempts[0]?.report({ kind: 'log', line: 'late line' })
    attempts[0]?.finish(connected)
  })
  expect(screen.getByRole('dialog', { name: opening('CI host') }).querySelector('pre')?.textContent).toBe('')
  expect(screen.queryByRole('dialog', { name: 'Select a folder on CI host' })).toBeNull()
  expect(screen.queryByRole('dialog', { name: 'Select a folder on Build host' })).toBeNull()
  expect(action.listDirectories).not.toHaveBeenCalled()
  // Cancel abandons the open and returns to the list, with the focus on the host that was left.
  fireEvent.click(screen.getByRole('button', { name: en.cancel }))
  expect(attempts[1]?.signal.aborted).toBe(true)
  expect(listed()).toEqual(['Build host', 'CI host'])
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'CI host' }))
  expect(screen.queryByRole('alert')).toBeNull()
  // The abandoned open's late success opens nothing.
  await act(async () => { attempts[1]?.finish(connected) })
  expect(screen.queryByRole('dialog', { name: 'Select a folder on CI host' })).toBeNull()
  expect(action.listDirectories).not.toHaveBeenCalled()
})

it('retries a failed connection from its dialog, starting from an empty stage and log', async () => {
  let finish: (value: typeof connected) => void = () => {}
  let calls = 0
  const connect = vi.fn<Connect>(async (_handle, _signal, onProgress) => {
    calls++
    if (calls > 1) return await new Promise((resolve) => { finish = resolve })
    onProgress({ kind: 'stage', stage: 'node' })
    onProgress({ kind: 'log', line: 'error: first attempt' })
    return { ok: false, error: unreachable() }
  })
  const action = renderAction({ connect })
  action.press()
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  const failed = await screen.findByRole('dialog', { name: notOpened('Build host') })
  expect(failed.querySelector('pre')?.textContent).toBe('error: first attempt')
  fireEvent.click(screen.getByRole('button', { name: en.connectRetry }))
  // The retry shows at once, without the delay of a first attempt.
  const retried = screen.getByRole('dialog', { name: opening('Build host') })
  expect(screen.getByRole('status').textContent).toBe(en.connectWaiting)
  expect(retried.querySelector('pre')?.textContent).toBe('')
  await act(async () => { finish(connected) })
  await screen.findByRole('dialog', { name: 'Select a folder on Build host' })
  expect(connect).toHaveBeenCalledTimes(2)
})

it('opens the only host at once, and reports in the connection dialog why it could not be opened', async () => {
  let reachable = false
  const connect = vi.fn<Connect>(async () => reachable ? connected : { ok: false, error: unreachable() })
  const action = renderAction({ hosts: [BUILD], connect })
  action.button().focus()
  action.press()
  // The flow skipped the list, and nothing else on the page would say why no folder dialog came up.
  const dialog = await screen.findByRole('dialog', { name: notOpened('Build host') })
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(fill(en.unreachable, { host: 'Build host' }))
  expect(screen.queryByRole('dialog', { name: LIST })).toBeNull()
  // Retry opens the host's folders once it can be reached.
  reachable = true
  fireEvent.click(screen.getByRole('button', { name: en.connectRetry }))
  await screen.findByRole('dialog', { name: 'Select a folder on Build host' })
  expect(screen.queryByRole('dialog', { name: LIST })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: copy('browser.cancel') }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(action.button())
})

it('ends a flow that skipped the list when the only host\'s connection dialog is left, and ignores the late success', async () => {
  let finish: (value: typeof connected) => void = () => {}
  let signal: AbortSignal | undefined
  const connect = vi.fn<Connect>(async (_handle, attempt) => {
    signal = attempt
    return await new Promise((resolve) => { finish = resolve })
  })
  const action = renderAction({ hosts: [BUILD], connect })
  action.button().focus()
  action.press()
  // Inside the delay the flow shows no dialog at all.
  expect(screen.queryByRole('dialog')).toBeNull()
  await screen.findByRole('dialog', { name: opening('Build host') }, { timeout: 5_000 })
  fireEvent.click(screen.getByRole('button', { name: en.close }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(signal?.aborted).toBe(true)
  expect(document.activeElement).toBe(action.button())
  await act(async () => { finish(connected) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(action.listDirectories).not.toHaveBeenCalled()
})

it('opens the only host once, also when the page hands over another connect call while its connection dialog shows', async () => {
  const connect = vi.fn<Connect>(async () => await new Promise(() => {}))
  const action = renderAction({ hosts: [BUILD], connect })
  action.press()
  const dialog = await screen.findByRole('dialog', { name: opening('Build host') }, { timeout: 5_000 })
  // Another open would abort this one and take its dialog away for the length of the delay.
  action.connectAgain()
  expect(connect).toHaveBeenCalledOnce()
  expect(connect.mock.calls[0]?.[1].aborted).toBe(false)
  expect(dialog.isConnected).toBe(true)
  expect(screen.getByRole('dialog', { name: opening('Build host') })).toBe(dialog)
})

it('keeps the folder that failed when its host cannot be opened and the connection dialog is left', async () => {
  let reachable = true
  const action = renderAction({
    connect: async () => reachable ? connected : { ok: false, error: unreachable() },
    createWorkspace: async () => ({ ok: false, error: workspaceFailed() }),
  })
  action.press()
  await browse('Build host')
  fireEvent.click(await screen.findByText('alpha'))
  await waitFor(() => { expect(action.listDirectories).toHaveBeenCalledWith('build', '/home/build/alpha', expect.any(AbortSignal)) })
  fireEvent.click(await confirmable())
  await screen.findByRole('alert')

  // The host cannot be opened now. Cancel in its connection dialog returns to the list.
  reachable = false
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  await screen.findByRole('dialog', { name: notOpened('Build host') })
  fireEvent.click(screen.getByRole('button', { name: en.cancel }))
  expect(listed()).toEqual(['Build host', 'CI host'])
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Build host' }))

  // Its folder dialog was not shown, so the folder was not left: once the host opens, the dialog starts on it.
  reachable = true
  const reads = action.listDirectories.mock.calls.length
  await browse('Build host')
  await waitFor(() => { expect(action.listDirectories.mock.calls[reads]?.slice(0, 2)).toEqual(['build', '/home/build/alpha']) })
})

it('aborts an opening connection when the action is withdrawn', async () => {
  let signal: AbortSignal | undefined
  const connect = vi.fn<Connect>(async (_handle, attempt) => {
    signal = attempt
    return await new Promise(() => {})
  })
  const action = renderAction({ connect })
  action.press()
  fireEvent.click(screen.getByRole('button', { name: 'Build host' }))
  await waitFor(() => { expect(connect).toHaveBeenCalledOnce() })
  action.view.unmount()
  expect(signal?.aborted).toBe(true)
})
