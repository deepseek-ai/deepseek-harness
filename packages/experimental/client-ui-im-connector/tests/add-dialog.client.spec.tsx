// @vitest-environment jsdom
/** The Add bot dialog as a user walks it: platform, basics and agent, scan or credentials, then the created bot's setup. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { AddBotDialog } from '../src/client/AddBotDialog.tsx'
import { en } from '../src/client/locales.ts'
import type { DispatchChoices, ProvisionRun } from '../src/client/model.ts'
import type { ProvisionNotice } from '../src/client/actions.ts'
import type { ImBotReadinessView, ImBotView, ImProvisionStart } from '../src/types.ts'
import { bot } from './fixtures.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)

/** A provisioning run the spec drives: it sends notices, then settles. */
function controlledRun(options: { cancelRejects?: boolean } = {}) {
  let notify: ((notice: ProvisionNotice) => void) | undefined
  const settled = Promise.withResolvers<ImBotView>()
  const cancel = vi.fn(() => { if (options.cancelRejects !== false) settled.reject(new Error('cancelled')) })
  const run: ProvisionRun = { done: settled.promise, cancel }
  return {
    run, cancel,
    start: (_request: ImProvisionStart, onNotice: (notice: ProvisionNotice) => void) => { notify = onNotice; return run },
    notice: (value: ProvisionNotice) => { notify?.(value) },
    resolve: settled.resolve,
    reject: settled.reject,
  }
}

/** The provider list the fake dispatch choices offer: none, one without models, or two with one model each. */
function providersOf(providers: boolean | 'empty' | undefined): DispatchChoices['providers'] {
  if (providers === false) return undefined
  if (providers === 'empty') return [{ id: 'none', name: 'None', models: [] }]
  return [
    { id: 'deepseek', name: 'DeepSeek', models: [{ id: 'v4', name: 'V4' }] },
    { id: 'other', name: 'Other', models: [{ id: 'm', name: 'M' }] },
  ]
}

function dialog(options: { platforms?: string[]; presets?: boolean; providers?: boolean | 'empty' } = {}) {
  const onClose = vi.fn()
  const check = vi.fn(async (): Promise<ImBotReadinessView> => ({ kind: 'ready' }))
  const create = vi.fn(async () => bot)
  const provision = vi.fn<(request: ImProvisionStart, onNotice: (notice: ProvisionNotice) => void) => ProvisionRun>()
  const dispatchChoices = vi.fn(async () => ({
    presets: options.presets === false ? undefined : [{ id: 'im', name: 'IM' }],
    providers: providersOf(options.providers),
  }))
  render(<AddBotDialog t={t} actions={{ create, provision, check, dispatchChoices }} platforms={options.platforms ?? ['lark', 'qq']}
    workspaces={[{ path: '/repo', title: 'Repo' }]} onClose={onClose} />)
  return { onClose, check, create, provision, dispatchChoices }
}

const current = (): HTMLElement => screen.getByRole('dialog')

async function fillBasics(name = 'Team bot'): Promise<void> {
  fireEvent.change(within(current()).getByLabelText(en.name), { target: { value: name } })
  fireEvent.click(await within(current()).findByRole('button', { name: `${en.agentPreset} ${en.choose}` }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'IM' }))
  fireEvent.click(within(current()).getByRole('button', { name: `${en.model} ${en.choose}` }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'V4' }))
  fireEvent.change(within(current()).getByLabelText(en.cwd), { target: { value: '/work' } })
}

it('walks a Feishu scan: platform, basics, the QR code that a later notice replaces, then the created bot and its setup', async () => {
  const d = dialog()
  const scan = controlledRun()
  d.provision.mockImplementation(scan.start)
  expect(current().getAttribute('aria-label')).toBe(en.addTitle)
  expect(within(current()).getByRole('radio', { name: /Feishu \/ Lark/ }).getAttribute('aria-checked')).toBe('true')
  expect(within(current()).getByRole('radio', { name: en.platformQq }).querySelector('svg')).toBeTruthy()
  fireEvent.click(within(current()).getByRole('button', { name: en.next }))

  expect(current().getAttribute('aria-label')).toBe('Set up the Feishu / Lark bot')
  const next = within(current()).getByRole('button', { name: en.showQr })
  expect(next.hasAttribute('disabled')).toBe(true)
  fireEvent.click(within(current()).getByRole('tab', { name: en.productLark }))
  await fillBasics()
  fireEvent.click(within(current()).getByRole('button', { name: en.showQr }))

  expect(current().getAttribute('aria-label')).toBe(en.scanTitle)
  expect(within(current()).getByText(en.requesting)).toBeTruthy()
  expect(within(current()).getByRole('button', { name: en.waiting }).hasAttribute('disabled')).toBe(true)
  expect(d.provision).toHaveBeenCalledWith({
    platform: 'lark', label: 'Team bot', options: { platform: 'lark' }, admitOwner: true,
    access: { users: [], chats: [], writable: true, dispatch: { agentPreset: 'im', provider: 'deepseek', model: 'v4', cwd: '/work' } },
  }, expect.any(Function))

  scan.notice({ kind: 'notice', message: 'Scan the QR code with the Feishu or Lark app', url: 'https://open.feishu.cn/page?user_code=AB', code: 'AB-CD' })
  const first = await within(current()).findByRole('img', { name: en.qrCode })
  expect(first.querySelector('path')?.getAttribute('d')).toMatch(/^M\d+ \d+h1v1h-1z/)
  expect(within(current()).getByText('Code: AB-CD')).toBeTruthy()
  expect(within(current()).getByText(en.scanLark)).toBeTruthy()
  expect(within(current()).queryByText(/Feishu or Lark app$/)).toBeNull()
  expect(within(current()).getByText(en.waitingConfirm)).toBeTruthy()
  const firstPath = first.querySelector('path')?.getAttribute('d')
  scan.notice({ kind: 'notice', message: 'again', url: 'https://open.feishu.cn/page?user_code=EF' })
  await waitFor(() => { expect(within(current()).getByRole('img', { name: en.qrCode }).querySelector('path')?.getAttribute('d')).not.toBe(firstPath) })
  expect(within(current()).queryByText(/^Code:/)).toBeNull()

  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  fireEvent.click(within(current()).getByRole('button', { name: en.openLink }))
  expect(open).toHaveBeenCalledWith('https://open.feishu.cn/page?user_code=EF', '_blank', 'noopener,noreferrer')
  open.mockRestore()
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  fireEvent.click(within(current()).getByRole('button', { name: en.copyLink }))
  await within(current()).findByRole('button', { name: en.copied })
  expect(writeText).toHaveBeenCalledWith('https://open.feishu.cn/page?user_code=EF')

  scan.resolve({ ...bot, label: 'Team bot' })
  await waitFor(() => { expect(current().getAttribute('aria-label')).toBe(en.doneTitle) })
  expect(within(current()).getByText('Team bot is added. Its app setup is checked below.')).toBeTruthy()
  expect(within(current()).getByText('App ID: cli_1')).toBeTruthy()
  await within(current()).findByText(en.ready)
  expect(d.check).toHaveBeenCalledWith(bot.id, expect.any(AbortSignal))
  fireEvent.click(within(current()).getByRole('button', { name: en.done }))
  expect(d.onClose).toHaveBeenCalledOnce()
})

it('offers a new QR code after expiry, Retry after another failure, and goes back by aborting the run', async () => {
  const d = dialog({ platforms: ['qq'] })
  const runs: ReturnType<typeof controlledRun>[] = []
  d.provision.mockImplementation((request, onNotice) => {
    const run = controlledRun()
    runs.push(run)
    return run.start(request, onNotice)
  })
  fireEvent.click(within(current()).getByRole('button', { name: en.next }))
  expect(within(current()).queryByRole('tablist', { name: en.product })).toBeNull()
  fireEvent.click(within(current()).getByLabelText(en.admitOwner))
  await fillBasics('QQ bot')
  fireEvent.click(within(current()).getByRole('button', { name: en.showQr }))
  expect(d.provision.mock.calls[0]?.[0]).toMatchObject({ platform: 'qq', options: {}, admitOwner: false })
  runs[0]!.notice({ kind: 'notice', message: 'Scan', url: 'https://q.qq.com/bind' })
  await within(current()).findByText(en.scanQq)
  runs[0]!.reject(new RemoteError('imConnector/provision-failed', 'expired', { reason: 'expired' }))
  await within(current()).findByText(en.errorExpired)
  expect(within(current()).queryByRole('img', { name: en.qrCode })).toBeNull()
  fireEvent.click(within(current()).getByRole('button', { name: en.newCode }))
  expect(d.provision).toHaveBeenCalledTimes(2)
  runs[1]!.reject(new RemoteError('imConnector/provision-failed', 'Platform said no', {}))
  await within(current()).findByText(en.errorProvision)
  fireEvent.click(within(current()).getByRole('button', { name: en.retry }))
  runs[2]!.reject(new Error('Socket closed'))
  await within(current()).findByText(en.errorGeneric)
  expect(within(current()).getByText('Socket closed')).toBeTruthy()
  fireEvent.click(within(current()).getByRole('button', { name: en.retry }))
  fireEvent.click(within(current()).getByRole('button', { name: en.back }))
  expect(runs[3]!.cancel).toHaveBeenCalledOnce()
  runs[3]!.notice({ kind: 'notice', message: 'late', url: 'https://late' })
  expect(current().getAttribute('aria-label')).toBe('Set up the QQ bot')
  expect(within(current()).queryByRole('alert')).toBeNull()
  expect(d.onClose).not.toHaveBeenCalled()
})

it('closes during a scan by aborting the run without reporting a failure', async () => {
  const d = dialog()
  const scan = controlledRun()
  d.provision.mockImplementation(scan.start)
  fireEvent.click(within(current()).getByRole('button', { name: en.next }))
  await fillBasics()
  fireEvent.click(within(current()).getByRole('button', { name: en.showQr }))
  fireEvent.click(within(current()).getByRole('button', { name: en.close }))
  expect(scan.cancel).toHaveBeenCalledOnce()
  expect(d.onClose).toHaveBeenCalledOnce()
  await Promise.resolve()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('adds a bot from existing credentials, showing a refused attempt in the dialog', async () => {
  const d = dialog({ platforms: ['qq'] })
  fireEvent.click(within(current()).getByRole('button', { name: en.next }))
  fireEvent.change(within(current()).getByLabelText(en.name), { target: { value: ' QQ bot ' } })
  expect(within(current()).getByText(en.dispatchLater)).toBeTruthy()
  fireEvent.click(within(current()).getByRole('radio', { name: /Use existing credentials/ }))
  expect(within(current()).queryByLabelText(en.admitOwner)).toBeNull()
  fireEvent.click(within(current()).getByRole('button', { name: en.next }))

  expect(current().getAttribute('aria-label')).toBe(en.credentialsTitle)
  expect(within(current()).getByText('Copy them from the app page on the QQ developer platform.')).toBeTruthy()
  const add = within(current()).getByRole('button', { name: en.addBot })
  expect(add.hasAttribute('disabled')).toBe(true)
  fireEvent.change(within(current()).getByLabelText(en.appIdField), { target: { value: ' 1029 ' } })
  fireEvent.change(within(current()).getByLabelText(en.secretField), { target: { value: 'secret' } })
  expect(within(current()).getByText(en.accessChoiceAnyoneDescription)).toBeTruthy()
  d.create.mockRejectedValueOnce(new RemoteError('imConnector/conflict', 'exists', {}))
  fireEvent.click(add)
  await within(current()).findByText(en.errorConflict)
  expect(d.create).toHaveBeenCalledWith({
    platform: 'qq', label: 'QQ bot', appId: '1029', secret: 'secret', options: {},
    access: { users: [], chats: [], writable: true, dispatch: undefined },
  })
  d.check.mockResolvedValueOnce({ kind: 'unknown', error: 'timeout' })
  fireEvent.click(within(current()).getByRole('button', { name: en.addBot }))
  await within(current()).findByText('The setup could not be checked: timeout')
  expect(current().getAttribute('aria-label')).toBe(en.doneTitle)
  fireEvent.click(within(current()).getByRole('button', { name: en.close }))
  expect(d.onClose).toHaveBeenCalledOnce()
})

it('goes back through the steps and states an incomplete or relative agent before continuing', async () => {
  dialog({ presets: false, providers: false })
  fireEvent.click(within(current()).getByRole('radio', { name: /QQ/ }))
  fireEvent.click(within(current()).getByRole('button', { name: en.next }))
  fireEvent.click(within(current()).getByRole('button', { name: en.back }))
  expect(within(current()).getByRole('radio', { name: /QQ/ }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(within(current()).getByRole('button', { name: en.next }))
  fireEvent.change(within(current()).getByLabelText(en.name), { target: { value: 'Bot' } })
  expect(within(current()).getByText(en.dispatchLater)).toBeTruthy()
  fireEvent.change(await within(current()).findByLabelText(en.agentPreset), { target: { value: 'typed' } })
  expect(within(current()).queryByText(en.dispatchLater)).toBeNull()
  fireEvent.click(within(current()).getByRole('button', { name: en.showQr }))
  expect(within(current()).getByText(en.dispatchIncomplete)).toBeTruthy()
  fireEvent.change(within(current()).getByLabelText(en.provider), { target: { value: 'p' } })
  fireEvent.change(within(current()).getByLabelText(en.model), { target: { value: 'm' } })
  fireEvent.change(within(current()).getByLabelText(en.cwd), { target: { value: 'relative' } })
  expect(within(current()).getByText(en.cwdRelative)).toBeTruthy()
  fireEvent.click(within(current()).getByRole('button', { name: en.cwdWorkspaces }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Repo/ }))
  fireEvent.click(within(current()).getByRole('radio', { name: /Use existing credentials/ }))
  fireEvent.click(within(current()).getByRole('button', { name: en.next }))
  fireEvent.click(within(current()).getByRole('button', { name: en.back }))
  expect(within(current()).getByLabelText<HTMLInputElement>(en.cwd).value).toBe('/repo')
  fireEvent.click(within(current()).getByRole('button', { name: en.close }))
})

it('disables Next without a platform', () => {
  dialog({ platforms: [] })
  expect(within(current()).getByRole('button', { name: en.next }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(within(current()).getByRole('button', { name: en.cancel }))
})

it('ignores a run that settles after it was abandoned, and a setup check that settles after the dialog closed', async () => {
  const d = dialog()
  const scan = controlledRun({ cancelRejects: false })
  d.provision.mockImplementation(scan.start)
  fireEvent.click(within(current()).getByRole('button', { name: en.next }))
  await fillBasics()
  fireEvent.click(within(current()).getByRole('button', { name: en.showQr }))
  fireEvent.click(within(current()).getByRole('button', { name: en.back }))
  scan.resolve(bot)
  await Promise.resolve()
  expect(current().getAttribute('aria-label')).toBe('Set up the Feishu / Lark bot')

  const late = controlledRun()
  d.provision.mockImplementation(late.start)
  const checks = [Promise.withResolvers<ImBotReadinessView>(), Promise.withResolvers<ImBotReadinessView>()]
  d.check.mockReturnValueOnce(checks[0]!.promise)
  fireEvent.click(within(current()).getByRole('button', { name: en.showQr }))
  late.resolve(bot)
  await within(current()).findByText(en.checking)
  cleanup()
  checks[0]!.resolve({ kind: 'ready' })

  const again = dialog()
  const second = controlledRun()
  again.provision.mockImplementation(second.start)
  again.check.mockReturnValueOnce(checks[1]!.promise)
  fireEvent.click(within(current()).getByRole('button', { name: en.next }))
  await fillBasics()
  fireEvent.click(within(current()).getByRole('button', { name: en.showQr }))
  second.resolve(bot)
  await within(current()).findByText(en.checking)
  cleanup()
  checks[1]!.reject(new Error('late'))
  await Promise.resolve()
})

it('takes typed text where the Host lists no model', async () => {
  dialog({ providers: 'empty' })
  fireEvent.click(within(current()).getByRole('button', { name: en.next }))
  expect(await within(current()).findByLabelText(en.provider)).toBeTruthy()
  expect(within(current()).getByRole('button', { name: `${en.agentPreset} ${en.choose}` })).toBeTruthy()
})
