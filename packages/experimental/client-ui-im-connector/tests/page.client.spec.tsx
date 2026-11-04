// @vitest-environment jsdom
/** The IM bots page as a user drives it: list states, the row switch and menu, the row dialogs and the notices. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { botsActions } from '../src/client/actions.ts'
import { BotsPage, type BotsPageProps } from '../src/client/BotsPage.tsx'
import { BotsToast, createBotToastSource, type BotsToastProps } from '../src/client/BotsToast.tsx'
import { BotsIcon } from '../src/client/BotsIcon.tsx'
import { BundleSummary, type BundleSummaryProps } from '../src/client/BundleSummary.tsx'
import { en } from '../src/client/locales.ts'
import { ImBotsModel } from '../src/client/model.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ImBotId, ImBotView } from '../src/types.ts'
import { bot, fakeRemote, snapshot, streamOf, workspaceStore } from './fixtures.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)

const down = () => ({ ok: false as const, error: new RemoteError('gateway/internal', 'down', {}) })

interface PageOptions {
  bots?: ImBotView[]
  platforms?: string[]
  defaultDispatch?: boolean
  workspaces?: { path: string; title: string }[]
  failFirst?: boolean
}

function page(options: PageOptions = {}) {
  const remote = fakeRemote()
  remote.snapshot.mockImplementation(async () => ({
    ok: true, value: {
      ...snapshot, bots: options.bots ?? snapshot.bots, platforms: options.platforms ?? snapshot.platforms,
      defaultDispatch: options.defaultDispatch ?? false,
    },
  }))
  if (options.failFirst === true) remote.snapshot.mockResolvedValueOnce(down())
  const model = new ImBotsModel(remote.face, remote.choices)
  const toasts = createBotToastSource()
  const props = {
    t, useImBots: bindSnapshotSelector(model.store), useWorkspaces: bindSnapshotSelector(workspaceStore(options.workspaces)),
    ...botsActions(model, toasts),
  } as BotsPageProps
  const toastProps = { t, useToast: bindSnapshotSelector(toasts.store), dismiss: toasts.dismiss } as BotsToastProps
  const view = render(<><BotsPage {...props} /><BotsToast {...toastProps} /></>)
  return { remote, model, toasts, view }
}

async function row(label = bot.label): Promise<HTMLElement> {
  const name = await screen.findByRole('button', { name: `Edit ${label}` })
  return name.closest('li')!
}

function openMenu(item: HTMLElement, action: string): void {
  fireEvent.click(within(item).getByRole('button', { name: `More actions for ${bot.label}` }))
  fireEvent.click(screen.getByRole('menuitem', { name: action }))
}

it('shows the skeleton, then each bot with its platform, state, access and answering agent', async () => {
  const failed: ImBotView = { ...bot, id: 'bot-2' as ImBotView['id'], label: 'Broken', state: { kind: 'failed', error: 'bad secret' } }
  page({ bots: [bot, failed] })
  expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
  const item = await row()
  expect(within(item).getByText(en.productFeishu)).toBeTruthy()
  expect(within(item).getByText(en.stateOnline)).toBeTruthy()
  expect(within(item).getByText(en.accessOwner)).toBeTruthy()
  expect(within(item).getByText('im answers with deepseek/v4')).toBeTruthy()
  const broken = await row('Broken')
  expect(within(broken).getByText(en.stateFailed)).toBeTruthy()
  expect(within(broken).getByText('Reason: bad secret')).toBeTruthy()
  expect(screen.getByRole('list', { name: en.list }).children).toHaveLength(2)
})

it('summarizes open, limited and unanswered bots', async () => {
  const open: ImBotView = { ...bot, access: { chats: [], users: [], writable: false }, owner: undefined }
  const limited: ImBotView = { ...bot, id: 'bot-3' as ImBotView['id'], label: 'Limited', access: { chats: ['oc_1'], users: ['ou_1'], writable: true } }
  page({ bots: [open, limited], defaultDispatch: true })
  const first = await row()
  expect(within(first).getByText(en.accessAnyone)).toBeTruthy()
  expect(within(first).getByText(en.agentDefault)).toBeTruthy()
  expect(within(await row('Limited')).getByText(en.accessLimited)).toBeTruthy()
  cleanup()
  page({ bots: [open] })
  expect(within(await row()).getByText(en.agentNone)).toBeTruthy()
})

it('centers the empty state with its Add bot action, and says when no platform is on', async () => {
  page({ bots: [] })
  const empty = (await screen.findByText(en.emptyTitle)).parentElement!
  expect(within(empty).getByText(en.emptyDescription)).toBeTruthy()
  fireEvent.click(within(empty).getByRole('button', { name: en.addBot }))
  expect(screen.getByRole('dialog', { name: en.addTitle })).toBeTruthy()
  cleanup()
  page({ bots: [], platforms: [] })
  await screen.findByText(en.noPlatforms)
  for (const button of screen.getAllByRole('button', { name: en.addBot })) expect(button.hasAttribute('disabled')).toBe(true)
})

it('shows a centered failure with Retry before the first read, and a compact notice beside retained rows', async () => {
  const { remote, model } = page({ failFirst: true })
  const alert = await screen.findByRole('alert')
  expect(within(alert).getByText(en.loadFailed)).toBeTruthy()
  fireEvent.click(within(alert).getByRole('button', { name: en.retry }))
  await row()
  remote.snapshot.mockResolvedValueOnce(down())
  await act(async () => { await model.refresh() })
  const notice = screen.getByRole('alert')
  expect(screen.getByRole('list', { name: en.list })).toBeTruthy()
  fireEvent.click(within(notice).getByRole('button', { name: en.retry }))
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
})

it('switches a bot and reports a failed switch as a notice', async () => {
  const { remote } = page()
  const item = await row()
  const toggle = within(item).getByRole('switch', { name: `Turn on ${bot.label}` })
  fireEvent.click(toggle)
  await waitFor(() => { expect(remote.update).toHaveBeenCalledWith(bot.id, { enabled: false }, expect.any(AbortSignal)) })
  await waitFor(() => { expect(toggle.hasAttribute('disabled')).toBe(false) })
  remote.update.mockResolvedValueOnce({ ok: false, error: new RemoteError('imConnector/not-found', 'gone', {}) })
  fireEvent.click(toggle)
  await screen.findByText(`The bot was not switched. ${en.errorNotFound}`)
})

it('edits a bot from its name or the menu, keeps the dialog on a failed save, and closes after a save', async () => {
  const { remote } = page({ workspaces: [{ path: '/repo', title: 'Repo' }] })
  const item = await row()
  fireEvent.click(within(item).getByRole('button', { name: `Edit ${bot.label}` }))
  let dialog = screen.getByRole('dialog', { name: en.editTitle })
  fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
  expect(screen.queryByRole('dialog')).toBeNull()

  openMenu(item, en.edit)
  dialog = screen.getByRole('dialog', { name: en.editTitle })
  fireEvent.change(within(dialog).getByLabelText(en.name), { target: { value: ' Renamed ' } })
  expect(within(dialog).getByRole('radio', { name: /Only me/ }).getAttribute('aria-checked')).toBe('true')
  expect(within(dialog).queryByRole('radio', { name: /Keep the current list/ })).toBeNull()
  fireEvent.click(within(dialog).getByRole('radio', { name: /Everyone/ }))
  fireEvent.click(within(dialog).getByRole('switch', { name: en.enabled }))
  fireEvent.click(within(dialog).getByRole('button', { name: en.cwdWorkspaces }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Repo/ }))
  expect(within(dialog).getByLabelText<HTMLInputElement>(en.cwd).value).toBe('/repo')
  remote.update.mockResolvedValueOnce({ ok: false, error: new RemoteError('imConnector/configuration', 'Bad', {}) })
  fireEvent.click(within(dialog).getByRole('button', { name: en.save }))
  await screen.findByText(`Not saved. ${en.errorConfiguration}`)
  expect(screen.getByRole('dialog', { name: en.editTitle })).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: en.save }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(remote.update).toHaveBeenLastCalledWith(bot.id, {
    label: 'Renamed', enabled: false,
    access: { users: [], chats: [], writable: true, dispatch: { ...bot.access.dispatch, cwd: '/repo' } },
  }, expect.any(AbortSignal))
  await screen.findByText(en.toastSaved)
})

it('refuses an incomplete dispatcher in Edit, and drops it when the bot switches to the default agent', async () => {
  const { remote } = page({ workspaces: [], defaultDispatch: true })
  openMenu(await row(), en.edit)
  const dialog = screen.getByRole('dialog', { name: en.editTitle })
  expect(within(dialog).queryByRole('button', { name: en.cwdWorkspaces })).toBeNull()
  fireEvent.change(within(dialog).getByLabelText(en.cwd), { target: { value: 'relative' } })
  fireEvent.click(within(dialog).getByRole('button', { name: en.save }))
  expect(within(dialog).getByText(en.cwdRelative)).toBeTruthy()
  expect(remote.update).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('tab', { name: en.dispatchDefault }))
  expect(within(dialog).getByText(en.noDispatchDefault)).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it('checks a bot from the menu and shows each readiness', async () => {
  const { remote } = page()
  const item = await row()
  remote.check.mockResolvedValueOnce({ ok: true, value: { kind: 'incomplete', issues: [
    { code: 'scopes', message: 'Missing scopes', items: ['im:resource'], url: 'https://open.feishu.cn/fix' },
    { code: 'credentials', message: 'x' }, { code: 'unpublished', message: 'x', items: [] }, { code: 'events', message: 'x' },
    { code: 'callbacks', message: 'x' }, { code: 'other', message: 'Something else' },
  ] } })
  openMenu(item, en.check)
  const dialog = screen.getByRole('dialog', { name: `Setup of ${bot.label}` })
  const issues = await within(dialog).findByRole('list', { name: en.issues })
  for (const text of [en.issueScopes, en.issueCredentials, en.issueUnpublished, en.issueEvents, en.issueCallbacks, 'Something else', 'im:resource']) {
    expect(within(issues).getByText(text)).toBeTruthy()
  }
  expect(within(issues).getByRole('link', { name: en.resolve }).getAttribute('href')).toBe('https://open.feishu.cn/fix')
  remote.check.mockResolvedValueOnce({ ok: true, value: { kind: 'unknown', error: 'timeout' } })
  fireEvent.click(within(dialog).getByRole('button', { name: en.retry }))
  await within(dialog).findByText('The setup could not be checked: timeout')
  remote.check.mockResolvedValueOnce({ ok: false, error: new RemoteError('imConnector/unavailable', 'Platform qq is not registered.', {}) })
  fireEvent.click(within(dialog).getByRole('button', { name: en.retry }))
  await within(dialog).findByText(`The setup could not be checked: ${en.errorUnavailable}`)
  remote.check.mockResolvedValueOnce({ ok: true, value: { kind: 'incomplete', issues: [
    { code: 'review', message: 'x', url: 'https://open.feishu.cn/app/cli_1' }, { code: 'unreadable', message: 'x' },
  ] } })
  fireEvent.click(within(dialog).getByRole('button', { name: en.retry }))
  await within(dialog).findByText(en.awaitingApproval)
  expect(within(dialog).getByText(en.issueReview)).toBeTruthy()
  expect(within(dialog).getByText(en.issueUnreadable)).toBeTruthy()
  expect(within(dialog).getByRole('link', { name: en.viewOnPlatform }).getAttribute('href')).toBe('https://open.feishu.cn/app/cli_1')
  fireEvent.click(within(dialog).getByRole('button', { name: en.retry }))
  await within(dialog).findByText(en.ready)
  const slow = Promise.withResolvers<never>()
  remote.check.mockReturnValueOnce(slow.promise)
  fireEvent.click(within(dialog).getByRole('button', { name: en.retry }))
  expect(within(dialog).getByText(en.checking)).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: en.done }))
  slow.reject(new Error('late'))
  await Promise.resolve()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('replaces the secret, keeping the dialog when the replacement fails', async () => {
  const { remote } = page()
  const item = await row()
  openMenu(item, en.replaceSecret)
  let dialog = screen.getByRole('dialog', { name: en.secretTitle })
  const save = within(dialog).getByRole('button', { name: en.save })
  expect(save.hasAttribute('disabled')).toBe(true)
  fireEvent.change(within(dialog).getByLabelText(en.secretField), { target: { value: 'n3w' } })
  remote.setSecret.mockResolvedValueOnce({ ok: false, error: new RemoteError('imConnector/not-found', 'gone', {}) })
  fireEvent.click(save)
  await screen.findByText(`Secret not replaced. ${en.errorNotFound}`)
  dialog = screen.getByRole('dialog', { name: en.secretTitle })
  fireEvent.click(within(dialog).getByRole('button', { name: en.save }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(remote.setSecret).toHaveBeenLastCalledWith(bot.id, 'n3w', expect.any(AbortSignal))
  await screen.findByText(en.toastSecretReplaced)
  openMenu(item, en.replaceSecret)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.cancel }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('removes a bot after confirmation and reports a failed removal', async () => {
  const { remote } = page()
  const item = await row()
  openMenu(item, en.remove)
  let dialog = screen.getByRole('dialog', { name: `Remove ${bot.label}?` })
  expect(within(dialog).getByText(en.removeDescription)).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
  expect(remote.remove).not.toHaveBeenCalled()
  openMenu(item, en.remove)
  dialog = screen.getByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: en.remove }))
  await waitFor(() => { expect(remote.remove).toHaveBeenCalledWith(bot.id, expect.any(AbortSignal)) })
  await screen.findByText(en.toastRemoved)
  remote.remove.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'lost', {}) })
  openMenu(item, en.remove)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.remove }))
  await screen.findByText(`Not removed. ${en.errorGeneric}`)
  expect(screen.getByRole('list', { name: en.list })).toBeTruthy()
})

it('closes a row dialog whose bot disappears, and clears a notice after it fades', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { remote, model, toasts } = page()
    openMenu(await row(), en.edit)
    remote.snapshot.mockResolvedValue({ ok: true, value: { ...snapshot, bots: [] } })
    await act(async () => { await model.refresh() })
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { toasts.report({ kind: 'saved' }) })
    expect(screen.getByText(en.toastSaved)).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(screen.queryByText(en.toastSaved)).toBeNull()
  } finally { vi.useRealTimers() }
})

it('adds a bot through the page from credentials, and starts and abandons a scan', async () => {
  const { remote } = page({ defaultDispatch: true })
  remote.provision.mockImplementationOnce(() => streamOf([], { hold: true }))
  await row()
  fireEvent.click(screen.getAllByRole('button', { name: en.addBot })[0]!)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.next }))
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(en.name), { target: { value: 'Second' } })
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('tab', { name: en.dispatchDefault }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.showQr }))
  await waitFor(() => { expect(remote.provision).toHaveBeenCalledOnce() })
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.back }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('radio', { name: /Use existing credentials/ }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.next }))
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(en.appIdField), { target: { value: 'cli_2' } })
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(en.secretField), { target: { value: 's' } })
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.addBot }))
  await screen.findByText(en.ready)
  expect(remote.create).toHaveBeenCalledOnce()
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.done }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('dismisses open menus with Escape and keeps a saving dialog open', async () => {
  const { remote } = page({ bots: [{ ...bot, access: { ...bot.access, dispatch: { ...bot.access.dispatch!, agentPreset: 'gone' } } }] })
  const item = await row()
  fireEvent.click(within(item).getByRole('button', { name: `More actions for ${bot.label}` }))
  fireEvent.keyDown(screen.getByRole('menuitem', { name: en.edit }), { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('menuitem')).toBeNull() })

  openMenu(item, en.edit)
  const dialog = screen.getByRole('dialog', { name: en.editTitle })
  const preset = await within(dialog).findByRole('button', { name: `${en.agentPreset} gone` })
  fireEvent.click(preset)
  fireEvent.keyDown(screen.getByRole('menuitem', { name: 'IM' }), { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('menuitem')).toBeNull() })
  fireEvent.click(within(dialog).getByRole('button', { name: en.cwdWorkspaces }))
  fireEvent.keyDown(screen.getByRole('menuitem', { name: /Repo/ }), { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('menuitem')).toBeNull() })

  const slow = Promise.withResolvers<{ ok: true; value: ImBotView }>()
  remote.update.mockReturnValueOnce(slow.promise)
  fireEvent.click(within(dialog).getByRole('button', { name: en.save }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByRole('dialog', { name: en.editTitle })).toBeTruthy()
  slow.resolve({ ok: true, value: bot })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })

  openMenu(item, en.replaceSecret)
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(en.secretField), { target: { value: 'x' } })
  const pending = Promise.withResolvers<{ ok: true; value: undefined }>()
  remote.setSecret.mockReturnValueOnce(pending.promise)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.save }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByRole('dialog', { name: en.secretTitle })).toBeTruthy()
  pending.resolve({ ok: true, value: undefined })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  openMenu(item, en.replaceSecret)
  fireEvent.keyDown(document, { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it('summarizes the bots on the bundle page and opens the IM bots page', async () => {
  const remote = fakeRemote()
  const model = new ImBotsModel(remote.face, remote.choices)
  const openPage = vi.fn()
  const props = { t, view: 'page', useImBots: bindSnapshotSelector(model.store), watch: () => model.watch(), openPage } as BundleSummaryProps
  render(<BundleSummary {...props} />)
  expect(screen.queryByText(/^Bots:/)).toBeNull()
  await screen.findByText('Bots: 1')
  fireEvent.click(screen.getByRole('button', { name: en.openPage }))
  expect(openPage).toHaveBeenCalledOnce()
  model.dispose()
})

it('draws the sidebar glyph at the requested size', () => {
  const { container } = render(<BotsIcon {...{ size: 18, active: false } as Parameters<typeof BotsIcon>[0]} />)
  expect(container.querySelector('svg')?.getAttribute('width')).toBe('18')
})

it('shows a running bot\'s avatar, and its platform mark while it has none or the image fails', async () => {
  const qq: ImBotView = { ...bot, id: brandString<ImBotId>('bot-2'), platform: 'qq', label: 'QQ bot', state: { kind: 'stopped' } }
  const other: ImBotView = { ...bot, id: brandString<ImBotId>('bot-3'), platform: 'slack', label: 'Other bot', state: { kind: 'stopped' } }
  const avatar: ImBotView = { ...bot, state: { kind: 'running', status: 'online', avatar: 'https://example.test/a.png' } }
  page({ bots: [avatar, qq, other] })
  const item = await row()
  const image = item.querySelector('img')!
  expect(image.getAttribute('src')).toBe('https://example.test/a.png')
  expect(image.getAttribute('referrerpolicy')).toBe('no-referrer')
  fireEvent.error(image)
  await waitFor(() => { expect(item.querySelector('img')).toBeNull() })
  expect(item.querySelector('svg path')).toBeTruthy()
  expect((await row('QQ bot')).querySelector('svg path')).toBeTruthy()
  expect((await row('Other bot')).querySelector('[data-icon="dsw-icon-paper-plane-outline-regular"]')).toBeTruthy()
  expect(within(await row('QQ bot')).getByText(en.platformQq)).toBeTruthy()
})

it('offers the owner with its avatar, everyone, and a list it keeps, and asks for an agent when there is no default', async () => {
  const limited: ImBotView = {
    ...bot, ownerAvatar: 'https://example.test/owner.png',
    access: { ...bot.access, users: ['u1', 'u2'], chats: ['oc_1'], writable: false },
  }
  const ownerless: ImBotView = {
    ...bot, id: brandString<ImBotId>('bot-2'), label: 'Plain bot', owner: undefined, access: { users: [], chats: [], writable: true },
  }
  const { remote } = page({ bots: [limited, ownerless], workspaces: [] })
  fireEvent.click(within(await row()).getByRole('button', { name: `Edit ${bot.label}` }))
  let dialog = screen.getByRole('dialog', { name: en.editTitle })
  const owner = within(dialog).getByRole('radio', { name: /Only me/ })
  const avatar = owner.querySelector('img')!
  expect(avatar.getAttribute('src')).toBe('https://example.test/owner.png')
  fireEvent.error(avatar)
  await waitFor(() => { expect(owner.querySelector('img')).toBeNull() })
  const keep = within(dialog).getByRole('radio', { name: /Keep the current list/ })
  expect(keep.getAttribute('aria-checked')).toBe('true')
  expect(within(keep).getByText('2 users and 1 chats can talk to it.')).toBeTruthy()
  expect(within(dialog).queryByRole('tab', { name: en.dispatchDefault })).toBeNull()
  fireEvent.click(within(dialog).getByRole('radio', { name: /Only me/ }))
  fireEvent.click(within(dialog).getByRole('radio', { name: /Keep the current list/ }))
  fireEvent.click(within(dialog).getByRole('button', { name: en.save }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(remote.update).toHaveBeenLastCalledWith(bot.id, {
    label: bot.label, enabled: true,
    access: { users: ['u1', 'u2'], chats: ['oc_1'], writable: true, dispatch: bot.access.dispatch },
  }, expect.any(AbortSignal))

  fireEvent.click(within(await row('Plain bot')).getByRole('button', { name: 'Edit Plain bot' }))
  dialog = screen.getByRole('dialog', { name: en.editTitle })
  expect(within(dialog).queryByRole('radio', { name: /Only me/ })).toBeNull()
  expect(within(dialog).getByRole('radio', { name: /Everyone/ }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(within(dialog).getByRole('button', { name: en.save }))
  expect(within(dialog).getByText(en.dispatchIncomplete)).toBeTruthy()
  expect(remote.update).toHaveBeenCalledOnce()
})
