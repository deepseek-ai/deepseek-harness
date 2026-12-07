// @vitest-environment jsdom
/** The New Session option: the environment menu, and the directory browser Factory that picks its directory. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { RemoteError, type RemoteFailure } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DirectoryBrowserDialogProps } from '@deepseek-ai/dsh-client-ui-directory-picker-browse/src/client/flow.ts'
import { DirectoryBrowserDialog } from '@deepseek-ai/dsh-client-ui-directory-picker-browse/src/client/flow.ts'
import { en as browserEn } from '@deepseek-ai/dsh-client-ui-directory-picker-browse/src/client/locales.ts'
import type { EnvironmentFace, EnvironmentSnapshot } from '../src/client/controller.ts'
import { en, zh, type EnvironmentLocaleKey } from '../src/client/locales.ts'
import { EnvironmentOption, type EnvironmentOptionProps } from '../src/client/EnvironmentOption.tsx'
import type { EnvironmentListing, EnvironmentState, EnvironmentUnavailableReason } from '../src/types.ts'

afterEach(cleanup)

/** Interpolate one dictionary entry. */
function fill(text: string, params?: Record<string, string>): string {
  return Object.entries(params ?? {}).reduce<string>((value, [name, replacement]) => value.replaceAll(`{${name}}`, replacement), text)
}

function translator(dictionary: Record<EnvironmentLocaleKey, string>): EnvironmentOptionProps['t'] {
  return ((key: EnvironmentLocaleKey, params?: Record<string, string>): string => fill(dictionary[key], params)) as EnvironmentOptionProps['t']
}

/** One English label the browse package's dialog Factory injects. */
function copy(key: keyof typeof browserEn): string {
  return browserEn[key]
}

/** Stand-in for the renderer's standing seat: renders the real dialog definition the browse provider registers. */
const renderFactorySlot: RenderFactorySlot = (name, props) => {
  if (name !== 'directory.browser.dialog') return null
  const t = ((key: keyof typeof browserEn, params?: Record<string, string>): string => fill(browserEn[key], params)) as Parameters<typeof DirectoryBrowserDialog>[0]['t']
  return <DirectoryBrowserDialog {...(props as DirectoryBrowserDialogProps)} t={t} />
}

const STATE: EnvironmentState = {
  hosts: [{ handle: 'build', displayName: 'Build host' }, { handle: 'ci', displayName: 'CI host' }],
  selection: null,
  startDirectory: '/srv/app',
}

/** The Session's directory on the host, and one directory below it. */
const APP: EnvironmentListing = {
  path: '/srv/app',
  root: '/',
  crumbs: [{ name: '/', path: '/', hidden: false }, { name: 'app', path: '/srv/app', hidden: false }],
  directories: [{ name: 'alpha', path: '/srv/app/alpha', hidden: false }],
  truncated: false,
}
const ALPHA: EnvironmentListing = {
  path: '/srv/app/alpha',
  root: '/',
  crumbs: [
    { name: '/', path: '/', hidden: false }, { name: 'app', path: '/srv/app', hidden: false },
    { name: 'alpha', path: '/srv/app/alpha', hidden: false },
  ],
  directories: [],
  truncated: false,
}

const missing = (path: string, parent: string | null): RemoteFailure =>
  new RemoteError('environmentOption/not-a-directory', `cannot list "${path}": not found`, { path, parent })
const unreachable = (host: string): RemoteFailure =>
  new RemoteError('environmentOption/unavailable', 'the connection closed', { host, reason: 'unreachable' })
const refused = (host: string | null, reason: 'sessionLocked' | 'invalidSelection' | 'aliasConflict'): RemoteFailure =>
  new RemoteError('environmentOption/refused', 'the Host refused the selection', { host, reason })
const unclassified = (): RemoteFailure =>
  new RemoteError('environmentOption/unknown-host', 'unknown host "build"', { handle: 'build' })

/** Render the option over a scripted face; a listing the script does not name fails with `missing`. */
function renderOption(state: EnvironmentSnapshot = { status: 'ready', state: STATE }, script: {
  readonly dictionary?: Record<EnvironmentLocaleKey, string>
  readonly listings?: Readonly<Record<string, EnvironmentListing>>
  readonly listDirectories?: EnvironmentFace['listDirectories']
  readonly select?: EnvironmentFace['select']
  readonly clear?: EnvironmentFace['clear']
} = {}) {
  const store = createSnapshotStore<EnvironmentSnapshot>(state)
  const listings = script.listings ?? { '/srv/app': APP, '/srv/app/alpha': ALPHA }
  const defaultList: EnvironmentFace['listDirectories'] = async (_handle, path) => {
    const listed = listings[path]
    return listed === undefined ? { ok: false, error: missing(path, '/srv') } : { ok: true, value: listed }
  }
  const defaultSelect: EnvironmentFace['select'] = async (handle, cwd) => ({ ok: true, value: { host: handle, cwd } })
  const defaultClear: EnvironmentFace['clear'] = async () => ({ ok: true, value: undefined })
  const listDirectories = vi.fn(script.listDirectories ?? defaultList)
  const select = vi.fn(script.select ?? defaultSelect)
  const clear = vi.fn(script.clear ?? defaultClear)
  const ensure = vi.fn()
  const props: EnvironmentOptionProps = {
    t: translator(script.dictionary ?? en), useEnvironment: bindSnapshotSelector(store),
    ensure, listDirectories, select, clear, renderFactorySlot,
  }
  render(<EnvironmentOption {...props} />)
  return { store, ensure, listDirectories, select, clear }
}

/** The option's button. */
function trigger(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('[data-environment] button')
  if (button === null) throw new Error('the option is not rendered')
  return button
}

/** One row of the open menu. */
function item(name: string | RegExp): HTMLElement {
  return screen.getByRole('menuitem', { name })
}

/** Choose a host from the menu, which opens the browser on its Session directory. */
async function browse(name: string): Promise<void> {
  fireEvent.click(trigger())
  fireEvent.click(item(name))
  await screen.findByRole('dialog', { name: copy('browser.title') })
}

/** The dialog's bottom-row button. */
function dialogButton(name: string): HTMLElement {
  return screen.getByRole('button', { name })
}

it('shows nothing while the Host has not described the Session, and nothing once it cannot', () => {
  const { ensure } = renderOption({ status: 'reading' })
  expect(document.querySelector('[data-environment]')).toBeNull()
  expect(ensure).toHaveBeenCalledOnce()
  cleanup()
  renderOption({ status: 'unavailable' })
  expect(document.querySelector('[data-environment]')).toBeNull()
})

it('offers no control when the Host lists no host and nothing is selected', () => {
  renderOption({ status: 'ready', state: { ...STATE, hosts: [] } })
  expect(document.querySelector('[data-environment]')).toBeNull()
})

it('names the local machine and lists the hosts, without a directory stage of its own', () => {
  renderOption()
  expect(trigger().getAttribute('aria-label')).toBe(en.tipLocal)
  expect(trigger().textContent).toContain(en.label)
  fireEvent.click(trigger())
  expect(trigger().getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText(en.tipLocal)).toBeTruthy()
  expect(item('Local machine')).toBeDefined()
  expect(item('Build host')).toBeDefined()
  expect(item('CI host')).toBeDefined()
  // The directory navigation lives in the shared browser, so the menu holds no directory rows.
  expect(screen.queryAllByRole('menuitem')).toHaveLength(3)
})

it('closes the menu from its own button', () => {
  renderOption()
  fireEvent.click(trigger())
  fireEvent.click(trigger())
  expect(trigger().getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('menuitem')).toBeNull()
})

it('opens the shared browser on the chosen host, listing its Session directory', async () => {
  const { listDirectories } = renderOption()
  await browse('Build host')
  expect(listDirectories).toHaveBeenCalledWith('build', '/srv/app', expect.anything())
  // The menu is gone, and the browser shows the level's child directory.
  expect(screen.queryByRole('menuitem')).toBeNull()
  expect(await screen.findByText('alpha')).toBeTruthy()
  // The option creates no folders, so the browser offers no New folder action.
  expect(screen.queryByRole('button', { name: 'New folder' })).toBeNull()
})

it('commits the confirmed directory to the chosen host and closes the browser', async () => {
  const { select } = renderOption()
  await browse('Build host')
  fireEvent.click(await screen.findByText('alpha'))
  await waitFor(() => { expect(dialogButton(copy('browser.open'))).toBeTruthy() })
  fireEvent.click(dialogButton(copy('browser.open')))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(select).toHaveBeenCalledWith('build', '/srv/app/alpha')
})

it('keeps the previous selection when the browser is cancelled', async () => {
  const { select } = renderOption({
    status: 'ready',
    state: { ...STATE, selection: { host: 'build', cwd: '/srv/app' } },
  })
  await browse('Build host')
  fireEvent.click(dialogButton(copy('browser.cancel')))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(select).not.toHaveBeenCalled()
  // The chip still names the committed selection.
  expect(trigger().textContent).toContain('/srv/app')
})

it.each([
  ['sessionLocked', en.refusedUse],
  ['invalidSelection', en.invalidSelection],
  ['aliasConflict', en.aliasConflict],
] as const)('pins the reason a %s refusal stays where it was', async (reason, message) => {
  const { select } = renderOption(undefined, { select: async () => ({ ok: false, error: refused('build', reason) }) })
  await browse('Build host')
  fireEvent.click(dialogButton(copy('browser.open')))
  expect(await screen.findByRole('status')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe(fill(message, { host: 'Build host' }))
  expect(select).toHaveBeenCalledOnce()
})

it.each([
  [unreachable('build'), en.unreachable],
  [new RemoteError('environmentOption/unavailable', 'the directory check failed', { host: 'build' }), en.switchFailed],
  [unclassified(), en.invalidSelection],
  [new RemoteError('gateway/internal', 'internal transport diagnostic', {}), en.switchFailed],
])('pins the localized notice for a failed remote selection (%s)', async (failure, message) => {
  renderOption(undefined, { select: async () => ({ ok: false, error: failure }) })
  await browse('Build host')
  fireEvent.click(dialogButton(copy('browser.open')))
  expect((await screen.findByRole('status')).textContent).toBe(fill(message, { host: 'Build host' }))
})

it('returns the Session\'s tool calls to the local machine', async () => {
  const { clear } = renderOption({
    status: 'ready',
    state: { ...STATE, selection: { host: 'build', cwd: '/srv/app' } },
  })
  fireEvent.click(trigger())
  fireEvent.click(item('Local machine'))
  await waitFor(() => { expect(clear).toHaveBeenCalledOnce() })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('pins each reason a return to the local machine did not happen', async () => {
  for (const [failure, key] of [[refused(null, 'sessionLocked'), en.refusedLocal], [unreachable('build'), en.localUnavailable]] as const) {
    const { clear } = renderOption(undefined, { clear: async () => ({ ok: false, error: failure }) })
    fireEvent.click(trigger())
    fireEvent.click(item('Local machine'))
    await waitFor(() => { expect(clear).toHaveBeenCalledOnce() })
    await waitFor(() => { expect(screen.getByRole('status').textContent).toBe(fill(key)) })
    cleanup()
  }
  renderOption(undefined, { clear: async () => ({ ok: false, error: new RemoteError('environmentOption/unknown-host', 'boom', { handle: 'build' }) }) })
  fireEvent.click(trigger())
  fireEvent.click(item('Local machine'))
  await waitFor(() => { expect(screen.getByRole('status').textContent).toBe(fill(en.localFailed)) })
})

it.each([
  'unreachable', 'nodeNotFound', 'nodeUnsupported', 'sshDependencyMissing', 'sshHostKeyUntrusted', 'daemonIncompatible', 'bootstrapFailed',
] as const satisfies readonly EnvironmentUnavailableReason[])('shows the %s recovery notice', async (reason) => {
  const failure = new RemoteError('environmentOption/unavailable', 'Host diagnostic', { host: 'build', reason })
  renderOption(undefined, { listDirectories: async () => ({ ok: false, error: failure }) })
  await browse('Build host')
  expect((await screen.findByRole('alert')).textContent).toBe(fill(en[reason], { host: 'Build host' }))
})

it('shows a selection whose host is gone, and can still return to the local machine', () => {
  renderOption({ status: 'ready', state: { ...STATE, hosts: [], selection: { host: 'gone', cwd: '/w' } } })
  expect(trigger().getAttribute('aria-label')).toBe(fill(en.tipStale, { handle: 'gone', cwd: '/w' }))
  fireEvent.click(trigger())
  expect(item('Local machine')).toBeDefined()
})

it('shows the browser failure when the host cannot list the directory it asked for', async () => {
  const { listDirectories } = renderOption(undefined, {
    listDirectories: async (_handle, path) => ({ ok: false, error: missing(path, '/srv') }),
  })
  await browse('Build host')
  expect(listDirectories).toHaveBeenCalledWith('build', '/srv/app', expect.anything())
  expect((await screen.findByRole('alert')).textContent).toBe(fill(en.missingDirectory, { path: '/srv/app' }))
})

it('shows the missing Node.js recovery instructions in Chinese when opening a remote directory', async () => {
  const failure = new RemoteError('environmentOption/unavailable', 'Node executable node was not found', {
    host: 'build', reason: 'nodeNotFound',
  })
  renderOption(undefined, { dictionary: zh, listDirectories: async () => ({ ok: false, error: failure }) })
  await browse('Build host')
  expect((await screen.findByRole('alert')).textContent).toBe(fill(zh.nodeNotFound, { host: 'Build host' }))
})

it('shows a localized fallback when the directory failure has no known cause', async () => {
  const failure = new RemoteError('gateway/internal', 'internal transport diagnostic', {})
  renderOption(undefined, { listDirectories: async () => ({ ok: false, error: failure }) })
  await browse('Build host')
  expect((await screen.findByRole('alert')).textContent).toBe(fill(en.directoryReadFailed, { path: '/srv/app', host: 'Build host' }))
})

it('reports a host that is no longer listed as an invalid selection', async () => {
  const failure = new RemoteError('environmentOption/unknown-host', 'unknown host "build"', { handle: 'build' })
  renderOption(undefined, { listDirectories: async () => ({ ok: false, error: failure }) })
  await browse('Build host')
  expect((await screen.findByRole('alert')).textContent).toBe(fill(en.invalidSelection, { host: 'Build host' }))
})

it('disables the rows while the Host records a selection', async () => {
  let settle: (() => void) | undefined
  renderOption(undefined, {
    clear: async () => {
      await new Promise<void>((resolve) => { settle = resolve })
      return { ok: true, value: undefined }
    },
  })
  fireEvent.click(trigger())
  fireEvent.click(item('Local machine'))
  await waitFor(() => { expect(trigger().disabled).toBe(true) })
  await act(async () => { settle?.() })
  await waitFor(() => { expect(trigger().disabled).toBe(false) })
})
