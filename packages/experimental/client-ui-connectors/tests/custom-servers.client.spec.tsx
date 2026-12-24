// @vitest-environment jsdom
/**
 * The custom servers section lists the MCP server rows, its page edits, tests, and removes one server, and its add
 * action asks for a new server's form.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { CustomServersFailureToast, type CustomServersFailureToastProps } from '../src/client/CustomServersFailureToast.tsx'
import { CustomServersSection, type CustomServersSectionProps, type CustomServersView } from '../src/client/CustomServersSection.tsx'
import type { CustomServer, CustomServersState, ProbeState } from '../src/client/custom-servers-store.ts'
import { en, type ConnectorsLocaleKey } from '../src/client/locales.ts'
import { ServerDetail } from '../src/client/ServerDetail.tsx'
import { StdioEnableConfirmation, type StdioEnableConfirmationProps } from '../src/client/StdioEnableConfirmation.tsx'
import { emptyDraft, type ServerDraft } from '../src/server-form.ts'
import type { CustomServerStatus } from '../src/types.ts'

afterEach(cleanup)

const t = ((key: ConnectorsLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as CustomServersSectionProps['t']

const READY: CustomServersState = { status: 'ready', revision: 'r1', servers: [], saving: false, failure: undefined, probes: {}, pendingEnable: null }
const DOCS: Readonly<Record<string, JsonValue>> = {
  serverName: 'docs', transport: 'streamable-http', url: 'https://docs.example/mcp', headers: {}, oauth: { credentialKey: 'mcp-client/docs' },
  startupTimeoutMs: 5000,
}
const WIKI: Readonly<Record<string, JsonValue>> = { ...DOCS, serverName: 'wiki', oauth: { credentialKey: 'mcp-client/wiki' } }
const FILES: Readonly<Record<string, JsonValue>> = { serverName: 'files', transport: 'stdio', command: 'npx', args: [], env: {} }
const ON: CustomServerStatus = { state: 'on' }
const OFF: CustomServerStatus = { state: 'off' }
const REFUSED: CustomServerStatus = { state: 'failed', error: 'connection refused' }

const server = (name: string, raw: CustomServer['raw'], status: CustomServerStatus = ON, inherited = false): CustomServer =>
  ({ id: `mcp-server-${name}`, name, raw, inherited, ...status })

function renderSection(state: Partial<CustomServersState>, view: CustomServersView = { kind: 'server', id: 'mcp-server-docs' }) {
  const store = createSnapshotStore<CustomServersState>({ ...READY, ...state })
  const actions = {
    ensure: vi.fn(), retry: vi.fn(), save: vi.fn(async (_draft: ServerDraft, _id?: string) => true),
    remove: vi.fn(), setEnabled: vi.fn(), toggleServer: vi.fn(), confirmEnable: vi.fn(), cancelEnable: vi.fn(),
    probe: vi.fn(), dismissFailure: vi.fn(), clearSelection: vi.fn(),
  }
  const renderFactorySlot = vi.fn((_name: string, input: { account: string; presentation: 'section' | 'status' }) =>
    <div data-account={input.account} data-presentation={input.presentation} />)
  const input = {
    t, ...actions, renderFactorySlot, useCustomServers: bindSnapshotSelector(store), view,
  } as CustomServersSectionProps
  const rendered = render(<CustomServersSection {...input} />)
  const set = (next: Partial<CustomServersState>): void => { act(() => { store.set({ ...store.getSnapshot(), ...next }) }) }
  return { actions, renderFactorySlot, view: rendered, set }
}

const page = (): HTMLElement | null => document.querySelector('[data-custom-server-page]')
const risk = (): HTMLElement => screen.getByRole('dialog', { name: en['stdio.title'] })

describe('CustomServersSection', () => {
  it('asks for the servers once mounted and shows nothing while the profile cannot hold custom servers', () => {
    const { actions, view } = renderSection({ status: 'unavailable' })
    expect(actions.ensure).toHaveBeenCalledOnce()
    expect(view.container.innerHTML).toBe('')
  })

  it('reports a failed read with a retry button', () => {
    const { actions } = renderSection({ status: 'error' })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(en['custom.loadFailed'])
    fireEvent.click(within(alert).getByRole('button', { name: en.retry }))
    expect(actions.retry).toHaveBeenCalledOnce()
  })

  it('surfaces conflicting or refused changes through the persistent overlay even when no editor is open, and defers to AddServerDialog while open', () => {
    const store = createSnapshotStore<CustomServersState>({
      ...READY,
      failure: { kind: 'conflict', message: 'stale', seq: 1 },
    })
    const addServer = createSnapshotStore(false)
    const dismissFailure = vi.fn()
    const props = {
      t,
      dismissFailure,
      useCustomServers: bindSnapshotSelector(store),
      useAddServer: bindSnapshotSelector(addServer),
    } as CustomServersFailureToastProps
    render(<CustomServersFailureToast {...props} />)
    expect(screen.getByRole('alert').textContent).toContain(en['custom.conflict'])
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: en.close }))
    expect(dismissFailure).toHaveBeenCalledOnce()

    act(() => { store.set({ ...READY, failure: { kind: 'refused', message: 'the server row is gone', seq: 2 } }) })
    expect(screen.getByRole('alert').textContent).toContain(t('custom.refused', { message: 'the server row is gone' }))

    act(() => { addServer.set(true) })
    expect(screen.queryByRole('alert')).toBeNull()
    act(() => { addServer.set(false); store.set({ ...READY, failure: undefined }) })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('edits a server on its page with its account section and saves the form\'s draft under the row\'s id', async () => {
    const { actions, renderFactorySlot } = renderSection(
      { servers: [server('docs', DOCS), server('wiki', WIKI)] },
      { kind: 'server', id: 'mcp-server-docs' },
    )
    const edited = page()!
    expect(within(edited).getByRole('heading', { name: t('form.editTitle', { name: 'docs' }) })).toBeTruthy()
    expect(renderFactorySlot).toHaveBeenLastCalledWith('connector.account', { account: 'mcp:docs', presentation: 'section' })
    expect(edited.querySelector('[data-presentation="section"]')).not.toBeNull()
    expect(within(edited).getByRole('textbox', { name: en['form.name'] })).toHaveProperty('disabled', true)
    expect(within(edited).getByRole('tab', { name: en['form.authOAuth'] }).getAttribute('aria-selected')).toBe('true')
    await act(async () => { fireEvent.click(within(edited).getByRole('button', { name: en['form.save'] })) })
    expect(actions.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'docs', url: 'https://docs.example/mcp', auth: 'oauth' }), 'mcp-server-docs',
    )
  })

  it('tests a server that is on from its page and shows the latest result', () => {
    const { actions, set } = renderSection(
      { servers: [server('files', FILES)], probes: { files: { status: 'running' } } },
      { kind: 'server', id: 'mcp-server-files' },
    )
    const files = page()!
    expect(within(files).getByText(en['custom.probing'])).toBeTruthy()
    expect(within(files).getByRole('button', { name: en['custom.probe'] })).toHaveProperty('disabled', true)
    expect(files.querySelector('[data-account]')).toBeNull()
    set({ probes: { files: { status: 'failed', message: 'refused' } } })
    expect(within(files).getByText(t('custom.probeFailed', { message: 'refused' }))).toBeTruthy()
    fireEvent.click(within(files).getByRole('button', { name: en['custom.probe'] }))
    expect(actions.probe).toHaveBeenCalledWith('files')
  })

  it('offers the test again after a save that enters a secret, once the list holds the saved entry', async () => {
    const { actions, set } = renderSection({ servers: [server('files', FILES)] }, { kind: 'server', id: 'mcp-server-files' })
    const files = page()!
    const test = within(files).getByRole('button', { name: en['custom.probe'] })
    const env = within(files).getByRole('group', { name: en['form.env'] })
    fireEvent.click(within(env).getByRole('button', { name: en['form.addEnv'] }))
    fireEvent.change(within(env).getByRole('textbox', { name: en['form.rowKey'] }), { target: { value: 'TOKEN' } })
    fireEvent.click(within(env).getByRole('checkbox', { name: en['form.rowSecret'] }))
    fireEvent.change(within(env).getByLabelText(en['form.rowValue']), { target: { value: 's3cret' } })
    fireEvent.click(within(files).getByRole('button', { name: en['form.save'] }))
    fireEvent.click(within(risk()).getByRole('checkbox', { name: en['stdio.acknowledge'] }))
    await act(async () => { fireEvent.click(within(risk()).getByRole('button', { name: en['stdio.confirm'] })) })
    expect(actions.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ env: [{ key: 'TOKEN', value: 's3cret', secret: true, ref: undefined }] }), 'mcp-server-files',
    )
    expect(within(env).getByLabelText(en['form.rowValue'])).toHaveProperty('value', '')
    expect(within(env).getByLabelText(en['form.rowValue'])).toHaveProperty('placeholder', en['form.storedSecret'])
    expect(test).toHaveProperty('disabled', true)
    set({ revision: 'r2', servers: [server('files', { ...FILES, env: { TOKEN: '${credential:MCP_FILES_ENV_TOKEN}' } })] })
    expect(test).toHaveProperty('disabled', false)
  })

  it.each([
    ['is switched off', OFF],
    ['did not start', REFUSED],
  ])('offers no account, test, or earlier result on the page of a server that %s', (_case, status) => {
    const { renderFactorySlot } = renderSection(
      { servers: [server('docs', DOCS, status)], probes: { docs: { status: 'passed', tools: 3, truncated: false } } },
      { kind: 'server', id: 'mcp-server-docs' },
    )
    const stopped = page()!
    expect(renderFactorySlot).not.toHaveBeenCalled()
    expect(stopped.querySelector('[data-account]')).toBeNull()
    expect(within(stopped).queryByRole('button', { name: en['custom.probe'] })).toBeNull()
    expect(within(stopped).queryByText(t('custom.probePassed', { count: '3' }))).toBeNull()
    expect(within(stopped).queryByText(t('custom.failed', { message: 'connection refused' })) !== null).toBe(status.state === 'failed')
    expect(within(stopped).getByRole('button', { name: en['custom.remove'] })).toBeTruthy()
  })

  it('removes a server from its page only after its confirmation, then clears selection', () => {
    renderSection({ servers: [server('base', DOCS, ON, true)] }, { kind: 'server', id: 'mcp-server-base' })
    expect(within(page()!).queryByRole('button', { name: en['custom.remove'] })).toBeNull()
    cleanup()
    const { actions } = renderSection({ servers: [server('files', FILES)] }, { kind: 'server', id: 'mcp-server-files' })
    const removal = (): HTMLElement => within(page()!).getByRole('button', { name: en['custom.remove'] })
    fireEvent.click(removal())
    const confirm = screen.getByRole('dialog', { name: t('custom.removeTitle', { name: 'files' }) })
    expect(within(confirm).getByText(en['custom.removeBody'])).toBeTruthy()
    fireEvent.click(within(confirm).getByRole('button', { name: en['form.cancel'] }))
    expect(actions.remove).not.toHaveBeenCalled()
    fireEvent.click(removal())
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['custom.remove'] }))
    expect(actions.remove).toHaveBeenCalledWith('mcp-server-files')
    expect(actions.clearSelection).toHaveBeenCalledOnce()
  })

  it('waits for a list before a named page, and says in the page\'s place that its server is gone or that the form cannot read it', () => {
    const { set } = renderSection({ status: 'loading' }, { kind: 'server', id: 'mcp-server-docs' })
    expect(page()).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    set({ status: 'ready', servers: [server('docs', DOCS)] })
    expect(page()).not.toBeNull()
    set({ servers: [server('docs', undefined)] })
    expect(page()).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe(en['custom.gone'])
    set({ servers: [server('docs', DOCS)] })
    expect(page()).not.toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    set({ servers: [] })
    expect(page()).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe(en['custom.gone'])
    set({ status: 'error' })
    expect(within(screen.getByRole('alert')).getByRole('button', { name: en.retry })).toBeTruthy()
    expect(screen.queryByText(en['custom.gone'])).toBeNull()
  })
})

describe('StdioEnableConfirmation', () => {
  it('renders nothing while idle and asks for risk acknowledgement before confirming a pending stdio server', () => {
    const store = createSnapshotStore<CustomServersState>(READY)
    const confirmEnable = vi.fn()
    const cancelEnable = vi.fn()
    const props = {
      t, confirmEnable, cancelEnable, useCustomServers: bindSnapshotSelector(store),
    } as StdioEnableConfirmationProps
    const view = render(<StdioEnableConfirmation {...props} />)
    expect(view.container.innerHTML).toBe('')

    act(() => { store.set({ ...READY, pendingEnable: server('files', FILES, OFF) }) })
    expect(within(risk()).getByText(t('stdio.enableBody', { command: 'npx' }))).toBeTruthy()
    expect(within(risk()).getByRole('button', { name: en['stdio.enableConfirm'] })).toHaveProperty('disabled', true)
    fireEvent.click(within(risk()).getByRole('checkbox', { name: en['stdio.acknowledge'] }))
    fireEvent.click(within(risk()).getByRole('button', { name: en['form.cancel'] }))
    expect(cancelEnable).toHaveBeenCalledOnce()

    fireEvent.click(within(risk()).getByRole('button', { name: en['stdio.enableConfirm'] }))
    expect(confirmEnable).toHaveBeenCalledOnce()

    // Non-stdio/unreadable fallback command renders an empty string safely.
    act(() => { store.set({ ...READY, pendingEnable: server('odd', undefined, OFF) }) })
    expect(risk()).toBeTruthy()
  })
})

interface PageChange {
  /** The saved server's status; a new server has none. */
  readonly status?: CustomServerStatus
  /** The saved server's entry; a new server has none. */
  readonly entry?: Readonly<Record<string, JsonValue>>
  readonly taken?: readonly string[]
  readonly saving?: boolean
  readonly probe?: ProbeState
  readonly withActions?: boolean
  /** What the save the page asks for resolves to; a refused save by default. */
  readonly saved?: boolean | Promise<boolean>
}

function renderPage(initial: ServerDraft, change: PageChange = {}) {
  const { status, entry, taken = [], saving = false, probe, withActions = false, saved = false } = change
  const onSave = vi.fn(async (_draft: ServerDraft) => saved), onProbe = vi.fn(), onDelete = vi.fn()
  render(<ServerDetail initial={initial} status={status} entry={entry} taken={taken} saving={saving} t={t}
    account={<div data-account-section />} probe={probe} onProbe={withActions ? onProbe : undefined}
    onDelete={withActions ? onDelete : undefined} onSave={onSave} />)
  const root = page()!
  return { onSave, onProbe, onDelete, root, save: () => { fireEvent.click(within(root).getByRole('button', { name: en['form.save'] })) } }
}

const typeInto = (scope: HTMLElement, name: string, value: string): void => {
  fireEvent.change(within(scope).getByRole('textbox', { name }), { target: { value } })
}

const REMOTE: ServerDraft = { ...emptyDraft(), name: 'docs', url: 'https://docs.example/mcp' }
const LOCAL: ServerDraft = { ...emptyDraft(), name: 'files', transport: 'stdio', command: 'npx' }

describe('ServerDetail', () => {
  it('shows the problems only after a save attempt, against the names it is given', () => {
    const form = renderPage({ ...emptyDraft(), name: 'docs' }, { taken: ['docs'] })
    expect(within(form.root).queryByRole('alert')).toBeNull()
    form.save()
    expect(within(form.root).getByRole('alert').textContent).toBe(en['problem.name-taken'] + en['problem.url-invalid'])
    expect(form.onSave).not.toHaveBeenCalled()
    cleanup()
    const edit = renderPage(REMOTE, { status: ON, taken: ['wiki'] })
    edit.save()
    expect(edit.onSave).toHaveBeenCalledOnce()
  })

  it('limits the name of an OAuth server only while its saved entry names no grant', () => {
    const draft: ServerDraft = { ...REMOTE, name: 'Docs_1', auth: 'oauth' }
    const kept = renderPage(draft, { status: ON, entry: { oauth: { credentialKey: 'mcp-client/team-docs' } } })
    kept.save()
    expect(kept.onSave).toHaveBeenCalledOnce()
    cleanup()
    const named = renderPage(draft, { status: ON, entry: {} })
    named.save()
    expect(within(named.root).getByRole('alert').textContent).toBe(en['problem.name-oauth'])
    expect(named.onSave).not.toHaveBeenCalled()
  })

  it('offers the token or OAuth fields for the chosen authentication and keeps a stored token unless replaced', () => {
    const form = renderPage({ ...REMOTE, auth: 'token', tokenRef: 'MCP_DOCS_TOKEN' })
    const token = form.root.querySelector('input[type="password"]') as HTMLInputElement
    expect(token.placeholder).toBe(en['form.storedSecret'])
    fireEvent.change(token, { target: { value: 'n3w' } })
    fireEvent.click(within(form.root).getByRole('tab', { name: en['form.authOAuth'] }))
    typeInto(form.root, en['form.clientId'], 'app')
    typeInto(form.root, en['form.scope'], 'read')
    form.save()
    expect(form.onSave).toHaveBeenCalledWith(expect.objectContaining({ auth: 'oauth', token: 'n3w', clientId: 'app', scope: 'read' }))
    fireEvent.click(within(form.root).getByRole('tab', { name: en['form.authToken'] }))
    expect((form.root.querySelector('input[type="password"]') as HTMLInputElement).value).toBe('n3w')
    fireEvent.click(within(form.root).getByRole('tab', { name: en['form.authNone'] }))
    expect(form.root.querySelector('input[type="password"]')).toBeNull()
    cleanup()
    const fresh = renderPage({ ...emptyDraft(), name: 'wiki', url: 'https://wiki.example/mcp' })
    fireEvent.click(within(fresh.root).getByRole('tab', { name: en['form.authToken'] }))
    expect(fresh.root.querySelector('input[type="password"]')).toHaveProperty('placeholder', '')
  })

  it('edits header rows, including a secret row whose stored value stays unless replaced', () => {
    const form = renderPage({ ...REMOTE, headers: [{ key: 'X-Key', value: '', secret: true, ref: 'MCP_DOCS_HEADER_X_KEY' }] })
    const headers = within(form.root).getByRole('group', { name: en['form.headers'] })
    expect(within(headers).getByLabelText(en['form.rowValue'])).toHaveProperty('placeholder', en['form.storedSecret'])
    fireEvent.click(within(headers).getByRole('button', { name: en['form.addHeader'] }))
    const keys = within(headers).getAllByRole('textbox', { name: en['form.rowKey'] })
    fireEvent.change(keys[1]!, { target: { value: 'X-Team' } })
    const values = within(headers).getAllByLabelText(en['form.rowValue'])
    fireEvent.change(values[1]!, { target: { value: 'core' } })
    expect(values[1]).toHaveProperty('placeholder', en['form.rowValue'])
    fireEvent.click(within(headers).getAllByRole('checkbox', { name: en['form.rowSecret'] })[0]!)
    form.save()
    expect(form.onSave).toHaveBeenLastCalledWith(expect.objectContaining({
      headers: [{ key: 'X-Key', value: '', secret: false, ref: undefined }, { key: 'X-Team', value: 'core', secret: false }],
    }))
    fireEvent.click(within(headers).getAllByRole('button', { name: en['form.removeRow'] })[0]!)
    expect(within(headers).getAllByRole('textbox', { name: en['form.rowKey'] })).toHaveLength(1)
  })

  it('keeps the inputs of the rows below a removed header or argument row', () => {
    const remote = renderPage({ ...REMOTE, headers: [{ key: 'X-A', value: '1', secret: false }, { key: 'X-B', value: '2', secret: false }] })
    const headers = within(remote.root).getByRole('group', { name: en['form.headers'] })
    const below = within(headers).getAllByRole('textbox', { name: en['form.rowKey'] })[1]!
    fireEvent.click(within(headers).getAllByRole('button', { name: en['form.removeRow'] })[0]!)
    expect(within(headers).getByRole('textbox', { name: en['form.rowKey'] })).toBe(below)
    expect(below).toHaveProperty('value', 'X-B')
    cleanup()

    const local = renderPage({ ...LOCAL, args: ['--root', '/srv'] })
    const args = within(local.root).getByRole('group', { name: en['form.args'] })
    const last = within(args).getByRole('textbox', { name: t('form.argLabel', { index: '2' }) })
    fireEvent.click(within(args).getAllByRole('button', { name: en['form.removeRow'] })[0]!)
    expect(within(args).getByRole('textbox', { name: t('form.argLabel', { index: '1' }) })).toBe(last)
    expect(last).toHaveProperty('value', '/srv')
  })

  it('confirms a new local command before saving it, with one row per argument', () => {
    const form = renderPage({ ...emptyDraft(), name: 'files' })
    fireEvent.click(within(form.root).getByRole('tab', { name: en['form.stdio'] }))
    typeInto(form.root, en['form.command'], ' npx files-server ')
    const args = within(form.root).getByRole('group', { name: en['form.args'] })
    fireEvent.click(within(args).getByRole('button', { name: en['form.addArg'] }))
    fireEvent.click(within(args).getByRole('button', { name: en['form.addArg'] }))
    fireEvent.click(within(args).getByRole('button', { name: en['form.addArg'] }))
    typeInto(args, t('form.argLabel', { index: '1' }), '--root')
    typeInto(args, t('form.argLabel', { index: '2' }), '/srv')
    fireEvent.click(within(args).getAllByRole('button', { name: en['form.removeRow'] })[2]!)
    typeInto(form.root, en['form.cwd'], '/srv')
    const env = within(form.root).getByRole('group', { name: en['form.env'] })
    fireEvent.click(within(env).getByRole('button', { name: en['form.addEnv'] }))
    fireEvent.change(within(env).getByRole('textbox', { name: en['form.rowKey'] }), { target: { value: 'MODE' } })
    form.save()
    expect(within(risk()).getByText(t('stdio.body', { command: 'npx files-server' }))).toBeTruthy()
    expect(within(risk()).getByRole('button', { name: en['stdio.confirm'] })).toHaveProperty('disabled', true)
    fireEvent.click(within(risk()).getByRole('button', { name: en['form.cancel'] }))
    expect(screen.queryByRole('dialog', { name: en['stdio.title'] })).toBeNull()
    expect(form.onSave).not.toHaveBeenCalled()

    form.save()
    fireEvent.click(within(risk()).getByRole('checkbox', { name: en['stdio.acknowledge'] }))
    fireEvent.click(within(risk()).getByRole('button', { name: en['stdio.confirm'] }))
    expect(form.onSave).toHaveBeenCalledWith(expect.objectContaining({
      transport: 'stdio', command: ' npx files-server ', args: ['--root', '/srv'], cwd: '/srv', env: [{ key: 'MODE', value: '', secret: false }],
    }))
  })

  it('saves the local command of a server that is switched off without the confirmation', () => {
    const form = renderPage(LOCAL, { status: OFF })
    form.save()
    expect(screen.queryByRole('dialog', { name: en['stdio.title'] })).toBeNull()
    expect(form.onSave).toHaveBeenCalledOnce()
  })

  it.each([
    ['is on', ON],
    ['did not start', REFUSED],
  ])('confirms the local command of a server that %s before saving it', (_case, status) => {
    const form = renderPage(LOCAL, { status })
    form.save()
    expect(within(risk()).getByText(t('stdio.body', { command: 'npx' }))).toBeTruthy()
    expect(form.onSave).not.toHaveBeenCalled()
  })

  it('says why a server did not start', () => {
    const failed = renderPage(REMOTE, { status: REFUSED })
    expect(within(failed.root).getByText(t('custom.failed', { message: 'connection refused' }))).toBeTruthy()
    cleanup()
    const running = renderPage(REMOTE, { status: ON })
    expect(running.root.textContent).not.toContain('connection refused')
  })

  it('shows the account section and the latest test, tests only an unchanged draft, and removes after its confirmation', () => {
    const form = renderPage(REMOTE, { status: ON, withActions: true, probe: { status: 'passed', tools: 2, truncated: false } })
    expect(form.root.querySelector('[data-account-section]')).not.toBeNull()
    expect(within(form.root).getByText(t('custom.probePassed', { count: '2' }))).toBeTruthy()
    const test = within(form.root).getByRole('button', { name: en['custom.probe'] })
    fireEvent.click(test)
    expect(form.onProbe).toHaveBeenCalledOnce()
    typeInto(form.root, en['form.url'], 'https://docs.example/v2')
    expect(test).toHaveProperty('disabled', true)

    const removal = (): HTMLElement => within(form.root).getByRole('button', { name: en['custom.remove'] })
    fireEvent.click(removal())
    const confirm = screen.getByRole('dialog', { name: t('custom.removeTitle', { name: 'docs' }) })
    expect(within(confirm).getByText(en['custom.removeBody'])).toBeTruthy()
    fireEvent.click(within(confirm).getByRole('button', { name: en['form.cancel'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(removal())
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.close }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(form.onDelete).not.toHaveBeenCalled()
    fireEvent.click(removal())
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['custom.remove'] }))
    expect(form.onDelete).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('reads a saved draft as its entry reads, and keeps a refused draft and a draft edited while its save ran', async () => {
    const stored: ServerDraft = { ...REMOTE, auth: 'token', tokenRef: 'MCP_DOCS_TOKEN' }
    const token = (): HTMLInputElement => page()!.querySelector('input[type="password"]')!
    const edit = (form: ReturnType<typeof renderPage>): void => {
      fireEvent.change(token(), { target: { value: 'n3w' } })
      typeInto(form.root, en['form.url'], ' https://docs.example/v2 ')
    }
    const saved = renderPage(stored, { status: ON, saved: true })
    edit(saved)
    await act(async () => { saved.save() })
    expect(saved.onSave).toHaveBeenCalledWith(expect.objectContaining({ token: 'n3w', url: ' https://docs.example/v2 ' }))
    expect(token()).toHaveProperty('value', '')
    expect(token()).toHaveProperty('placeholder', en['form.storedSecret'])
    expect(within(saved.root).getByRole('textbox', { name: en['form.url'] })).toHaveProperty('value', 'https://docs.example/v2')
    cleanup()

    const refused = renderPage(stored, { status: ON })
    edit(refused)
    await act(async () => { refused.save() })
    expect(token()).toHaveProperty('value', 'n3w')
    cleanup()

    const answer = Promise.withResolvers<boolean>()
    const running = renderPage(stored, { status: ON, saved: answer.promise })
    edit(running)
    running.save()
    fireEvent.change(token(), { target: { value: 'n3wer' } })
    await act(async () => { answer.resolve(true) })
    expect(token()).toHaveProperty('value', 'n3wer')
  })

  it('keeps Save unavailable while a save runs', () => {
    const form = renderPage(REMOTE, { saving: true })
    expect(within(form.root).getByRole('button', { name: en['form.save'] })).toHaveProperty('disabled', true)
  })
})
