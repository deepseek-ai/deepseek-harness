// @vitest-environment jsdom
/** The New Session option: the execution-host menu, and the directory browser Factory that picks its directory. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { RemoteError, type RemoteFailure } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DirectoryBrowserDialogProps } from '@deepseek-ai/dsh-client-ui-directory-picker-browse/src/client/flow.ts'
import { DirectoryBrowserDialog } from '@deepseek-ai/dsh-client-ui-directory-picker-browse/src/client/flow.ts'
import { en as browserEn } from '@deepseek-ai/dsh-client-ui-directory-picker-browse/src/client/locales.ts'
import type { ExecHostFace, ExecHostSnapshot } from '../src/client/controller.ts'
import { en, zh, type ExecHostLocaleKey } from '../src/client/locales.ts'
import { ExecHostOption, type ExecHostOptionProps } from '../src/client/ExecHostOption.tsx'
import type { ExecHostOptionListing, ExecHostOptionState, ExecHostOptionUnavailableReason } from '../src/types.ts'

afterEach(cleanup)

/** Interpolate one dictionary entry. */
function fill(text: string, params?: Record<string, string>): string {
  return Object.entries(params ?? {}).reduce<string>((value, [name, replacement]) => value.replaceAll(`{${name}}`, replacement), text)
}

function translator(dictionary: Record<ExecHostLocaleKey, string>): ExecHostOptionProps['t'] {
  return ((key: ExecHostLocaleKey, params?: Record<string, string>): string => fill(dictionary[key], params)) as ExecHostOptionProps['t']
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

const STATE: ExecHostOptionState = {
  hosts: [{ handle: 'build', displayName: 'Build host' }, { handle: 'ci', displayName: 'CI host' }],
  selection: null,
}

/** The execution host's home directory, and one directory below it. */
const APP: ExecHostOptionListing = {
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
  crumbs: [
    { name: '/', path: '/', hidden: false },
    { name: 'home', path: '/home', hidden: false },
    { name: 'build', path: '/home/build', hidden: false },
    { name: 'alpha', path: '/home/build/alpha', hidden: false },
  ],
  directories: [],
  truncated: false,
}

const missing = (path: string, parent: string | null): RemoteFailure =>
  new RemoteError('execHostOption/not-a-directory', `cannot list "${path}": not found`, { path, parent })
const unreachable = (host: string): RemoteFailure =>
  new RemoteError('execHostOption/unavailable', 'the connection closed', { host, reason: 'unreachable' })
const refused = (host: string | null, reason: 'sessionLocked' | 'invalidSelection' | 'aliasConflict'): RemoteFailure =>
  new RemoteError('execHostOption/refused', 'the Host refused the selection', { host, reason })
const unclassified = (): RemoteFailure =>
  new RemoteError('execHostOption/unknown-host', 'unknown host "build"', { handle: 'build' })

/** A connection Remote result the option accepts without opening a host. */
const connected = { ok: true as const, value: undefined }

/** Render the option over a scripted face; a listing the script does not name fails with `missing`. */
function renderOption(state: ExecHostSnapshot = { status: 'ready', state: STATE }, script: {
  readonly dictionary?: Record<ExecHostLocaleKey, string>
  readonly listings?: Readonly<Record<string, ExecHostOptionListing>>
  readonly connect?: ExecHostFace['connect']
  readonly listDirectories?: ExecHostFace['listDirectories']
  readonly select?: ExecHostFace['select']
  readonly clear?: ExecHostFace['clear']
} = {}) {
  const store = createSnapshotStore<ExecHostSnapshot>(state)
  const listings = script.listings ?? { '/home/build': APP, '/home/build/alpha': ALPHA }
  const defaultList: ExecHostFace['listDirectories'] = async (_handle, path) => {
    const resolved = path ?? '/home/build'
    const listed = listings[resolved]
    return listed === undefined ? { ok: false, error: missing(resolved, '/home') } : { ok: true, value: listed }
  }
  const defaultConnect: ExecHostFace['connect'] = async () => connected
  const defaultSelect: ExecHostFace['select'] = async (handle, cwd) => ({ ok: true, value: { host: handle, cwd } })
  const defaultClear: ExecHostFace['clear'] = async () => ({ ok: true, value: undefined })
  const connect = vi.fn(script.connect ?? defaultConnect)
  const listDirectories = vi.fn(script.listDirectories ?? defaultList)
  const select = vi.fn(script.select ?? defaultSelect)
  const clear = vi.fn(script.clear ?? defaultClear)
  const ensure = vi.fn()
  const props: ExecHostOptionProps = {
    t: translator(script.dictionary ?? en), useExecHost: bindSnapshotSelector(store),
    ensure, connect, listDirectories, select, clear, renderFactorySlot,
  }
  render(<ExecHostOption {...props} />)
  return { store, ensure, connect, listDirectories, select, clear }
}

/** The option's button. */
function trigger(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('[data-exec-host] button')
  if (button === null) throw new Error('the option is not rendered')
  return button
}

/** One row of the open menu. */
function item(name: string | RegExp): HTMLElement {
  return screen.getByRole('menuitem', { name })
}

/** Open the menu and choose one host row. */
function chooseHost(name: string): void {
  fireEvent.click(trigger())
  fireEvent.click(item(name))
}

/** Choose a host from the menu, which opens the browser on its home directory. */
async function browse(name: string): Promise<void> {
  chooseHost(name)
  await screen.findByRole('dialog', { name: copy('browser.title') })
}

/** The dialog's bottom-row button. */
function dialogButton(name: string): HTMLElement {
  return screen.getByRole('button', { name })
}

it('shows nothing while the Host has not described the Session, and nothing once it cannot', () => {
  const { ensure } = renderOption({ status: 'reading' })
  expect(document.querySelector('[data-exec-host]')).toBeNull()
  expect(ensure).toHaveBeenCalledOnce()
  cleanup()
  renderOption({ status: 'unavailable' })
  expect(document.querySelector('[data-exec-host]')).toBeNull()
})

it('offers no control when the Host lists no host and nothing is selected', () => {
  renderOption({ status: 'ready', state: { ...STATE, hosts: [] } })
  expect(document.querySelector('[data-exec-host]')).toBeNull()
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

it('opens the shared browser on the chosen host, starting at its home directory', async () => {
  const { connect, listDirectories } = renderOption()
  await browse('Build host')
  expect(connect).toHaveBeenCalledWith('build', expect.any(AbortSignal), expect.any(Function))
  expect(listDirectories).toHaveBeenCalledWith('build', undefined, expect.anything())
  // The menu is gone, and the browser shows the level's child directory.
  expect(screen.queryByRole('menuitem')).toBeNull()
  expect(await screen.findByRole('button', { name: copy('browser.home') })).toBeTruthy()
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
  expect(select).toHaveBeenCalledWith('build', '/home/build/alpha')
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
  await screen.findByText('alpha')
  fireEvent.click(dialogButton(copy('browser.open')))
  expect(await screen.findByRole('status')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe(fill(message, { host: 'Build host' }))
  expect(select).toHaveBeenCalledOnce()
})

it.each([
  [unreachable('build'), en.unreachable],
  [new RemoteError('execHostOption/unavailable', 'the directory check failed', { host: 'build' }), en.switchFailed],
  [unclassified(), en.invalidSelection],
  [new RemoteError('gateway/internal', 'internal transport diagnostic', {}), en.switchFailed],
])('pins the localized notice for a failed remote selection (%s)', async (failure, message) => {
  renderOption(undefined, { select: async () => ({ ok: false, error: failure }) })
  await browse('Build host')
  await screen.findByText('alpha')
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
  renderOption(undefined, { clear: async () => ({ ok: false, error: new RemoteError('execHostOption/unknown-host', 'boom', { handle: 'build' }) }) })
  fireEvent.click(trigger())
  fireEvent.click(item('Local machine'))
  await waitFor(() => { expect(screen.getByRole('status').textContent).toBe(fill(en.localFailed)) })
})

it.each([
  'unreachable', 'nodeNotFound', 'nodeUnsupported', 'nodeBootstrapFailed',
  'sshDependencyMissing', 'sshHostKeyUntrusted', 'daemonIncompatible', 'bootstrapFailed',
] as const satisfies readonly ExecHostOptionUnavailableReason[])('shows the %s recovery notice', async (reason) => {
  const failure = new RemoteError('execHostOption/unavailable', 'Host diagnostic', { host: 'build', reason })
  renderOption(undefined, { connect: async () => ({ ok: false, error: failure }) })
  chooseHost('Build host')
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
    listDirectories: async (_handle, path) => ({ ok: false, error: missing(path ?? '/home/build', '/home') }),
  })
  await browse('Build host')
  expect(listDirectories).toHaveBeenCalledWith('build', undefined, expect.anything())
  expect((await screen.findByRole('alert')).textContent).toBe(fill(en.missingDirectory, { path: '/home/build' }))
})

it('shows an unavailable reason from a directory read', async () => {
  const failure = new RemoteError('execHostOption/unavailable', 'daemon gone', { host: 'build', reason: 'daemonIncompatible' })
  renderOption(undefined, { listDirectories: async () => ({ ok: false, error: failure }) })
  await browse('Build host')
  expect((await screen.findByRole('alert')).textContent).toBe(fill(en.daemonIncompatible, { host: 'Build host' }))
})

it('shows the missing Node.js recovery instructions in Chinese when connecting', async () => {
  const failure = new RemoteError('execHostOption/unavailable', 'Node executable node was not found', {
    host: 'build', reason: 'nodeNotFound',
  })
  renderOption(undefined, { dictionary: zh, connect: async () => ({ ok: false, error: failure }) })
  chooseHost('Build host')
  expect((await screen.findByRole('alert')).textContent).toBe(fill(zh.nodeNotFound, { host: 'Build host' }))
})

it('shows a localized fallback when the home or directory failure has no known cause', async () => {
  const failure = new RemoteError('gateway/internal', 'internal transport diagnostic', {})
  renderOption(undefined, { listDirectories: async () => ({ ok: false, error: failure }) })
  await browse('Build host')
  expect((await screen.findByRole('alert')).textContent).toBe(fill(en.hostReadFailed, { host: 'Build host' }))
  cleanup()
  renderOption(undefined, {
    listDirectories: async (_handle, path) => path === undefined ? { ok: true, value: APP } : { ok: false, error: failure },
  })
  await browse('Build host')
  fireEvent.click(await screen.findByText('alpha'))
  expect((await screen.findByRole('alert')).textContent).toBe(fill(en.directoryReadFailed, { path: '/home/build/alpha', host: 'Build host' }))
})

it('reports a host that is no longer listed as an invalid selection', async () => {
  const failure = new RemoteError('execHostOption/unknown-host', 'unknown host "build"', { handle: 'build' })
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


it('uses a localized fallback for a connection failure with no known cause', async () => {
  renderOption(undefined, {
    connect: async () => ({ ok: false, error: new RemoteError('gateway/internal', 'no connection', {}) }),
  })
  chooseHost('Build host')
  const dialog = await screen.findByRole('dialog', { name: fill(en.connectFailedTitle, { host: 'Build host' }) })
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(en.connectFailedBody)
})

it('reveals progress only for a connection that does not settle promptly, then opens the browser', async () => {
  let finish: (value: { ok: true; value: undefined }) => void = () => {}
  let report: Parameters<ExecHostFace['connect']>[2] = () => {}
  const connect = vi.fn<ExecHostFace['connect']>(async (_handle, _signal, onProgress) => {
    report = onProgress
    return await new Promise((resolve) => { finish = resolve })
  })
  renderOption(undefined, { connect })
  chooseHost('Build host')
  expect(screen.queryByRole('dialog', { name: fill(en.connectTitle, { host: 'Build host' }) })).toBeNull()
  const dialog = await screen.findByRole('dialog', { name: fill(en.connectTitle, { host: 'Build host' }) }, { timeout: 5_000 })
  expect(dialog.textContent).toContain(en.connectWaiting)
  await act(async () => {
    report({ kind: 'stage', stage: 'node' })
    report({ kind: 'log', line: 'first line' })
    report({ kind: 'log', line: 'warn: slow mirror' })
  })
  expect(screen.getByRole('status').textContent).toBe(en['stage.node'])
  expect(dialog.querySelector('pre')?.textContent).toBe('first line\nwarn: slow mirror')
  expect(() => { report({ kind: 'unexpected' } as never) }).toThrow('unreachable variant')
  await act(async () => { finish(connected) })
  await screen.findByRole('dialog', { name: copy('browser.title') })
  expect(screen.queryByRole('dialog', { name: fill(en.connectTitle, { host: 'Build host' }) })).toBeNull()
  fireEvent.click(dialogButton(copy('browser.cancel')))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(document.activeElement).toBe(trigger())
})

it('keeps the log of a failed connection and only its newest 200 lines', async () => {
  const connect = vi.fn<ExecHostFace['connect']>(async (_handle, _signal, onProgress) => {
    for (let index = 0; index < 205; index++) onProgress({ kind: 'log', line: `line ${String(index)}` })
    return { ok: false, error: unreachable('Build host') }
  })
  renderOption(undefined, { connect })
  chooseHost('Build host')
  const dialog = await screen.findByRole('dialog', { name: fill(en.connectFailedTitle, { host: 'Build host' }) })
  const lines = dialog.querySelector('pre')?.textContent.split('\n') ?? []
  expect(lines).toHaveLength(200)
  expect([lines[0], lines.at(-1)]).toEqual(['line 5', 'line 204'])
})

it('lets a later choice replace a connection in flight and ignores what the replaced one reports', async () => {
  const attempts: { readonly handle: string; readonly signal: AbortSignal; readonly report: Parameters<ExecHostFace['connect']>[2]; readonly finish: (value: Awaited<ReturnType<ExecHostFace['connect']>>) => void }[] = []
  const connect = vi.fn<ExecHostFace['connect']>(async (handle, signal, report) =>
    await new Promise((finish) => { attempts.push({ handle, signal, report, finish }) }))
  const { clear } = renderOption(undefined, { connect })
  chooseHost('Build host')
  // Still inside the delay: no dialog covers the option, so another host can be chosen.
  chooseHost('CI host')
  expect(attempts.map(attempt => [attempt.handle, attempt.signal.aborted])).toEqual([['build', true], ['ci', false]])
  await screen.findByRole('dialog', { name: fill(en.connectTitle, { host: 'CI host' }) }, { timeout: 5_000 })
  await act(async () => {
    attempts[0]?.report({ kind: 'log', line: 'late line' })
    attempts[0]?.finish({ ok: false, error: unreachable('Build host') })
  })
  expect(screen.getByRole('dialog', { name: fill(en.connectTitle, { host: 'CI host' }) }).querySelector('pre')?.textContent).toBe('')
  fireEvent.click(screen.getByRole('button', { name: en.cancel }))
  expect(attempts[1]?.signal.aborted).toBe(true)

  // Returning to the local machine inside the delay abandons the attempt as well.
  chooseHost('Build host')
  fireEvent.click(trigger())
  fireEvent.click(screen.getByRole('menuitem', { name: en.label }))
  expect(attempts[2]?.signal.aborted).toBe(true)
  await waitFor(() => { expect(clear).toHaveBeenCalledOnce() })
  await act(async () => { attempts[2]?.finish(connected) })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('retries a failed connection from its dialog, starting from an empty stage and log', async () => {
  let finish: (value: { ok: true; value: undefined }) => void = () => {}
  let calls = 0
  const connect = vi.fn<ExecHostFace['connect']>(async (_handle, _signal, onProgress) => {
    calls++
    if (calls > 1) return await new Promise((resolve) => { finish = resolve })
    onProgress({ kind: 'stage', stage: 'node' })
    onProgress({ kind: 'log', line: 'error: first attempt' })
    return { ok: false, error: unreachable('Build host') }
  })
  renderOption(undefined, { connect })
  chooseHost('Build host')
  const failed = await screen.findByRole('dialog', { name: fill(en.connectFailedTitle, { host: 'Build host' }) })
  expect(failed.querySelector('[role="alert"]')?.textContent).toBe(fill(en.unreachable, { host: 'Build host' }))
  expect(failed.querySelector('pre')?.textContent).toBe('error: first attempt')
  fireEvent.click(screen.getByRole('button', { name: en.connectRetry }))
  // The retry shows at once, without the delay of a first attempt.
  const retried = screen.getByRole('dialog', { name: fill(en.connectTitle, { host: 'Build host' }) })
  expect(screen.getByRole('status').textContent).toBe(en.connectWaiting)
  expect(retried.querySelector('pre')?.textContent).toBe('')
  await act(async () => { finish(connected) })
  await screen.findByRole('dialog', { name: copy('browser.title') })
  expect(connect).toHaveBeenCalledTimes(2)
})

it('cancels a slow connection and ignores its late success', async () => {
  let finish: (value: { ok: true; value: undefined }) => void = () => {}
  let signal: AbortSignal | undefined
  const connect = vi.fn<ExecHostFace['connect']>(async (_handle, attempt) => {
    signal = attempt
    return await new Promise((resolve) => { finish = resolve })
  })
  renderOption(undefined, { connect })
  chooseHost('Build host')
  await screen.findByRole('dialog', { name: fill(en.connectTitle, { host: 'Build host' }) }, { timeout: 5_000 })
  fireEvent.click(screen.getByRole('button', { name: en.close }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(signal?.aborted).toBe(true)
  expect(document.activeElement).toBe(trigger())
  await act(async () => { finish(connected) })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('aborts an opening connection when the option unmounts', async () => {
  let signal: AbortSignal | undefined
  const connect = vi.fn<ExecHostFace['connect']>(async (_handle, attempt) => {
    signal = attempt
    return await new Promise(() => {})
  })
  renderOption(undefined, { connect })
  chooseHost('Build host')
  await waitFor(() => { expect(connect).toHaveBeenCalledOnce() })
  cleanup()
  expect(signal?.aborted).toBe(true)
})
