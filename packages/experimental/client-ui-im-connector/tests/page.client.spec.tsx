// @vitest-environment jsdom
/** The bot page as a user drives it: list, switch, check, edit, replace the secret, remove, and add by scan or credentials. */
import { afterEach, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { AddBot } from '../src/client/AddBot.tsx'
import { BotsPage, type BotsPageProps } from '../src/client/BotsPage.tsx'
import { en } from '../src/client/locales.ts'
import { ImBotsModel } from '../src/client/model.ts'
import type { ImBotView } from '../src/types.ts'
import { bot, fakeRemote, snapshot, streamOf } from './fixtures.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)

function page(options: { bots?: ImBotView[]; platforms?: string[]; defaultDispatch?: boolean } = {}) {
  const remote = fakeRemote()
  remote.snapshot.mockImplementation(async () => ({
    ok: true, value: {
      ...snapshot, bots: options.bots ?? snapshot.bots, platforms: options.platforms ?? snapshot.platforms,
      defaultDispatch: options.defaultDispatch ?? false,
    },
  }))
  const model = new ImBotsModel(remote.face, remote.choices)
  const props = { view: 'page', t, useImBots: bindSnapshotSelector(model.store), model } as BotsPageProps
  const view = render(<BotsPage {...props} />)
  return { remote, model, view }
}

async function card(label = bot.label): Promise<HTMLElement> {
  const title = await screen.findByText(label, { selector: 'strong' })
  return title.closest('article')!
}

it('loads the bots, describes their state and dispatcher, and retries a failed read', async () => {
  const { remote, model } = page()
  expect(screen.getByRole('status').textContent).toBe(en.loading)
  const item = await card()
  expect(within(item).getByText('Feishu / Lark')).toBeTruthy()
  expect(within(item).getByText(en.stateOnline)).toBeTruthy()
  expect(within(item).getByText('Application ID: cli_1')).toBeTruthy()
  expect(within(item).getByText('Allowed users: 1; allowed chats: 0 (0 means any)')).toBeTruthy()
  expect(within(item).getByText('Answered by im with deepseek/v4 in /work')).toBeTruthy()
  remote.snapshot.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'down', {}) })
  await act(async () => { await model.refresh() })
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  await waitFor(() => { expect(screen.queryByText(en.loadFailed)).toBeNull() })
  model.dispose()
})

it('shows an empty list, missing platforms, an open bot and where messages without a dispatcher go', async () => {
  const open: ImBotView = { ...bot, access: { chats: [], users: [], writable: false }, state: { kind: 'stopped' }, enabled: false }
  const first = page({ bots: [], platforms: [] })
  await screen.findByText(en.noPlatforms)
  expect(screen.getByText(en.empty)).toBeTruthy()
  expect(screen.getByRole('button', { name: en.addBot }).hasAttribute('disabled')).toBe(true)
  first.view.unmount()
  page({ bots: [open], defaultDispatch: true })
  const item = await card()
  expect(within(item).getByText(en.openAccess)).toBeTruthy()
  expect(within(item).getByText(en.noDispatchDefault)).toBeTruthy()
  expect(within(item).getByRole('switch').getAttribute('aria-checked')).toBe('false')
  cleanup()
  page({ bots: [open] })
  expect(within(await card()).getByText(en.noDispatchIgnored)).toBeTruthy()
})

it('switches a bot, checks its setup and reports each readiness and failure', async () => {
  const { remote } = page()
  const item = await card()
  fireEvent.click(within(item).getByRole('switch'))
  await waitFor(() => { expect(remote.update).toHaveBeenCalledWith(bot.id, { enabled: false }, expect.any(AbortSignal)) })

  const check = within(item).getByRole('button', { name: en.check })
  fireEvent.click(check)
  await within(item).findByText(en.ready)
  remote.check.mockResolvedValueOnce({ ok: true, value: { kind: 'incomplete', issues: [
    { code: 'scopes', message: 'Missing scopes', items: ['im:resource'], url: 'https://open.feishu.cn/fix' },
    { code: 'credentials', message: 'x' }, { code: 'unpublished', message: 'x', items: [] }, { code: 'events', message: 'x' },
    { code: 'callbacks', message: 'x' }, { code: 'other', message: 'Something else' },
  ] } })
  fireEvent.click(check)
  const issues = await within(item).findByRole('list', { name: en.issues })
  for (const text of [en.issueScopes, en.issueCredentials, en.issueUnpublished, en.issueEvents, en.issueCallbacks, 'Something else', 'im:resource']) {
    expect(within(issues).getByText(text)).toBeTruthy()
  }
  expect(within(issues).getByRole('link', { name: en.resolve }).getAttribute('href')).toBe('https://open.feishu.cn/fix')
  remote.check.mockResolvedValueOnce({ ok: true, value: { kind: 'unknown', error: 'timeout' } })
  fireEvent.click(check)
  await within(item).findByText('The application could not be checked: timeout')
  remote.check.mockResolvedValueOnce({ ok: false, error: new RemoteError('imConnector/unavailable', 'Platform qq is not registered.', {}) })
  fireEvent.click(check)
  await within(item).findByText(en.errorUnavailable)
  expect(within(item).getByText('Platform qq is not registered.')).toBeTruthy()

  const slow = Promise.withResolvers<never>()
  remote.check.mockReturnValueOnce(slow.promise)
  fireEvent.click(check)
  expect(within(item).getByText(en.checking)).toBeTruthy()
  cleanup()
  slow.reject(new Error('late'))
  await Promise.resolve()
})

it('edits the label and access, replaces the secret, and removes after confirmation', async () => {
  const { remote } = page()
  const item = await card()
  fireEvent.click(within(item).getByRole('button', { name: en.edit }))
  fireEvent.change(within(item).getByLabelText(en.label), { target: { value: ' Renamed ' } })
  fireEvent.change(within(item).getByLabelText(en.chats), { target: { value: 'oc_1, oc_2\n' } })
  fireEvent.click(within(item).getByRole('button', { name: en.save }))
  await waitFor(() => {
    expect(remote.update).toHaveBeenCalledWith(bot.id, {
      label: 'Renamed', access: { users: ['ou_1'], chats: ['oc_1', 'oc_2'], writable: true, dispatch: bot.access.dispatch },
    }, expect.any(AbortSignal))
  })
  await waitFor(() => { expect(within(item).queryByLabelText(en.label)).toBeNull() })

  remote.update.mockResolvedValueOnce({ ok: false, error: new RemoteError('imConnector/configuration', 'Bad options', {}) })
  fireEvent.click(within(item).getByRole('button', { name: en.edit }))
  fireEvent.click(within(item).getByRole('button', { name: en.save }))
  await within(item).findByText(en.errorConfiguration)
  expect(within(item).getByLabelText(en.label)).toBeTruthy()
  fireEvent.click(within(item).getByRole('button', { name: en.cancel }))

  fireEvent.click(within(item).getByRole('button', { name: en.replaceSecret }))
  const save = within(item).getByRole('button', { name: en.save })
  expect(save.hasAttribute('disabled')).toBe(true)
  fireEvent.change(within(item).getByLabelText(en.secretField), { target: { value: 'n3w' } })
  fireEvent.click(save)
  await waitFor(() => { expect(remote.setSecret).toHaveBeenCalledWith(bot.id, 'n3w', expect.any(AbortSignal)) })
  await waitFor(() => { expect(within(item).queryByLabelText(en.secretField)).toBeNull() })
  remote.setSecret.mockResolvedValueOnce({ ok: false, error: new RemoteError('imConnector/not-found', 'gone', {}) })
  fireEvent.click(within(item).getByRole('button', { name: en.replaceSecret }))
  fireEvent.change(within(item).getByLabelText(en.secretField), { target: { value: 'x' } })
  fireEvent.click(within(item).getByRole('button', { name: en.save }))
  await within(item).findByText(en.errorNotFound)
  fireEvent.click(within(item).getByRole('button', { name: en.cancel }))

  fireEvent.click(within(item).getByRole('button', { name: en.remove }))
  let dialog = screen.getByRole('dialog', { name: 'Remove Team bot?' })
  expect(within(dialog).getByText(en.removeDescription)).toBeTruthy()
  fireEvent.click(within(dialog).getAllByRole('button', { name: en.cancel }).at(-1)!)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(remote.remove).not.toHaveBeenCalled()
  fireEvent.click(within(item).getByRole('button', { name: en.remove }))
  dialog = screen.getByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: en.remove }))
  await waitFor(() => { expect(remote.remove).toHaveBeenCalledWith(bot.id, expect.any(AbortSignal)) })
  fireEvent.click(within(item).getByRole('button', { name: en.remove }))
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
})

it('adds a QQ bot from credentials with its own dispatcher chosen from the Host lists', async () => {
  const { remote } = page({ defaultDispatch: true })
  fireEvent.click(await screen.findByRole('button', { name: en.addBot }))
  const form = screen.getByRole('region', { name: en.addBot })
  fireEvent.change(within(form).getByLabelText(en.platform), { target: { value: 'qq' } })
  expect(within(form).queryByRole('tablist', { name: en.product })).toBeNull()
  fireEvent.change(within(form).getByLabelText(en.label), { target: { value: 'QQ bot' } })
  fireEvent.click(within(form).getByRole('tab', { name: en.methodCredentials }))
  fireEvent.change(within(form).getByLabelText(en.appIdField), { target: { value: ' 1029 ' } })
  fireEvent.change(within(form).getByLabelText(en.secretField), { target: { value: 'secret' } })
  expect(within(form).getByText(en.openAccess)).toBeTruthy()
  expect(within(form).getByText(en.noDispatchDefault)).toBeTruthy()
  fireEvent.click(within(form).getByLabelText(en.writable))
  fireEvent.click(within(form).getByLabelText(en.ownDispatch))
  const add = within(form).getByRole('button', { name: en.create })
  expect(within(form).getByText(en.dispatchIncomplete)).toBeTruthy()
  expect(add.hasAttribute('disabled')).toBe(true)
  const preset = await within(form).findByRole('combobox', { name: en.agentPreset })
  fireEvent.change(preset, { target: { value: 'im' } })
  fireEvent.change(within(form).getByRole('combobox', { name: en.provider }), { target: { value: 'deepseek' } })
  fireEvent.change(within(form).getByRole('combobox', { name: en.model }), { target: { value: 'v4' } })
  fireEvent.change(within(form).getByLabelText(en.cwd), { target: { value: 'relative' } })
  expect(within(form).getByText(en.cwdRelative)).toBeTruthy()
  fireEvent.change(within(form).getByLabelText(en.cwd), { target: { value: 'C:\\work' } })
  fireEvent.change(within(form).getByLabelText(en.users), { target: { value: 'u1 u2' } })
  fireEvent.click(add)
  await waitFor(() => {
    expect(remote.create).toHaveBeenCalledWith({
      platform: 'qq', label: 'QQ bot', appId: '1029', secret: 'secret', options: {},
      access: { users: ['u1', 'u2'], chats: [], writable: false, dispatch: { agentPreset: 'im', provider: 'deepseek', model: 'v4', cwd: 'C:\\work' } },
    }, expect.any(AbortSignal))
  })
  await waitFor(() => { expect(screen.queryByRole('region', { name: en.addBot })).toBeNull() })
})

it('keeps a typed dispatcher when the Host lists nothing, and an unknown value it does not list', async () => {
  const { remote } = page()
  remote.presets.mockResolvedValueOnce(undefined)
  const item = await card()
  fireEvent.click(within(item).getByRole('button', { name: en.edit }))
  const preset = await within(item).findByRole<HTMLInputElement>('textbox', { name: en.agentPreset })
  expect(preset.value).toBe('im')
  fireEvent.change(preset, { target: { value: 'custom' } })
  const provider = within(item).getByRole('combobox', { name: en.provider })
  fireEvent.change(provider, { target: { value: 'deepseek' } })
  expect(within(item).getByRole<HTMLSelectElement>('combobox', { name: en.model }).value).toBe('v4')
  cleanup()

  const other = page({ bots: [{ ...bot, access: { ...bot.access, dispatch: { agentPreset: 'gone', provider: 'old', model: 'm', cwd: '\\\\server\\share' } } }] })
  other.remote.providers.mockResolvedValueOnce(undefined)
  const second = await card()
  fireEvent.click(within(second).getByRole('button', { name: en.edit }))
  const choice = await within(second).findByRole('combobox', { name: en.agentPreset })
  expect(within(choice).getByRole('option', { name: 'gone' })).toBeTruthy()
  expect(within(second).getByRole('textbox', { name: en.model })).toBeTruthy()
  fireEvent.change(within(second).getByRole('textbox', { name: en.provider }), { target: { value: 'new' } })
  expect(within(second).getByRole<HTMLInputElement>('textbox', { name: en.model }).value).toBe('')
  fireEvent.click(within(second).getByLabelText(en.ownDispatch))
  fireEvent.click(within(second).getByLabelText(en.ownDispatch))
  cleanup()

  const third = page({ bots: [{ ...bot, access: { ...bot.access, dispatch: { ...bot.access.dispatch!, provider: 'absent' } } }] })
  const late = Promise.withResolvers<undefined>()
  third.remote.presets.mockReturnValueOnce(late.promise)
  const fourth = await card()
  fireEvent.click(within(fourth).getByRole('button', { name: en.edit }))
  fireEvent.click(within(fourth).getByRole('button', { name: en.cancel }))
  late.resolve(undefined)
  fireEvent.click(within(fourth).getByRole('button', { name: en.edit }))
  expect((await within(fourth).findByRole('combobox', { name: en.model })).children).toHaveLength(2)
})

it('shows the QR code of a Feishu scan, the latest notice, and cancels without a failure', async () => {
  const { remote } = page()
  remote.provision.mockImplementationOnce(() => streamOf([
    { kind: 'notice', message: 'Preparing' },
    { kind: 'notice', message: 'Scan the code', url: 'https://open.larksuite.com/page/cli?user_code=AB', code: 'AB-CD' },
  ], { hold: true }))
  fireEvent.click(await screen.findByRole('button', { name: en.addBot }))
  const form = screen.getByRole('region', { name: en.addBot })
  fireEvent.change(within(form).getByLabelText(en.label), { target: { value: 'Scanned' } })
  fireEvent.click(within(form).getByRole('tab', { name: en.productLark }))
  expect(within(form).queryByLabelText(en.users)).toBeNull()
  fireEvent.click(within(form).getByRole('button', { name: en.startScan }))
  const qr = await screen.findByRole('img', { name: en.qrCode })
  expect(qr.querySelector('path')?.getAttribute('d')).toMatch(/^M\d+ \d+h1v1h-1z/)
  expect(screen.getByRole('link', { name: en.openLink }).getAttribute('href')).toContain('user_code=AB')
  expect(screen.getByText('Code: AB-CD')).toBeTruthy()
  expect(screen.getByText('Scan with the Feishu / Lark app on your phone, or open the link, then confirm.')).toBeTruthy()
  expect(remote.provision).toHaveBeenCalledWith({
    platform: 'lark', label: 'Scanned', options: { platform: 'lark' }, access: { users: [], chats: [], writable: true }, admitOwner: true,
  }, expect.any(AbortSignal))
  fireEvent.click(screen.getByRole('button', { name: en.cancel }))
  const back = await screen.findByRole('region', { name: en.addBot })
  expect(within(back).queryByRole('alert')).toBeNull()
  fireEvent.click(within(back).getByRole('button', { name: en.cancel }))
  expect(screen.queryByRole('region', { name: en.addBot })).toBeNull()
})

it('offers a new QR code after expiry and names a refused or failed scan', async () => {
  const { remote } = page()
  const failed = (reason?: string, message = 'Platform said no') => streamOf([], {
    fail: new RemoteError('imConnector/provision-failed', message, reason === undefined ? {} : { reason }),
  })
  remote.provision.mockImplementationOnce(() => failed('expired'))
  fireEvent.click(await screen.findByRole('button', { name: en.addBot }))
  const form = screen.getByRole('region', { name: en.addBot })
  fireEvent.change(within(form).getByLabelText(en.label), { target: { value: 'Scanned' } })
  fireEvent.click(within(form).getByLabelText(en.admitOwner))
  expect(within(form).getByLabelText(en.users)).toBeTruthy()
  fireEvent.click(within(form).getByRole('button', { name: en.startScan }))
  await screen.findByText(en.errorExpired)
  remote.provision.mockImplementationOnce(() => failed('denied'))
  fireEvent.click(screen.getByRole('button', { name: en.newCode }))
  await screen.findByText(en.errorDenied)
  remote.provision.mockImplementationOnce(() => failed())
  fireEvent.click(screen.getByRole('button', { name: en.startScan }))
  await screen.findByText(en.errorProvision)
  expect(screen.getByText('Platform said no')).toBeTruthy()
  remote.provision.mockImplementationOnce(() => streamOf([], { fail: new RemoteError('imConnector/conflict', 'exists', {}) }))
  fireEvent.click(screen.getByRole('button', { name: en.startScan }))
  await screen.findByText(en.errorConflict)
  remote.provision.mockImplementationOnce(() => streamOf([], { fail: new Error('') }))
  fireEvent.click(screen.getByRole('button', { name: en.startScan }))
  await screen.findByText(en.errorGeneric)
  remote.provision.mockImplementationOnce(() => streamOf([], { fail: 'odd' }))
  fireEvent.click(screen.getByRole('button', { name: en.startScan }))
  await waitFor(() => { expect(remote.provision).toHaveBeenCalledTimes(6) })
  await screen.findByText(en.errorGeneric)
  remote.provision.mockImplementationOnce(() => streamOf([], { hold: true }))
  fireEvent.click(screen.getByRole('button', { name: en.startScan }))
  await screen.findByText(en.waitingForCode)
  cleanup()
})

it('renders an empty platform choice when no platform is registered', () => {
  const remote = fakeRemote()
  render(<AddBot t={t} model={new ImBotsModel(remote.face, remote.choices)} platforms={[]} defaultDispatch={false} onClose={() => {}} />)
  expect(screen.getByRole('button', { name: en.startScan }).hasAttribute('disabled')).toBe(true)
})
