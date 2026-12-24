// @vitest-environment jsdom
/** The body registers into the shared card registry while the Plugins navigation is present, and leaves with its copy on unload. */
import type { ComponentType } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { act, cleanup, render, screen } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ActionCardId } from '@deepseek-ai/dsh-action-cards/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ActionCardDescriptor } from '@deepseek-ai/dsh-client-ui-action-cards/client'
import { FoldedText } from '@deepseek-ai/dsh-client-ui-action-cards/src/client/Card.tsx'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { apply as hostApply } from '../src/index.ts'

afterEach(cleanup)

/** A Client context with every required service and a mock card registry. */
function fixture() {
  hostApply()
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const listeners = new Set<() => void>()
  let connectors = false
  const setConnectors = (enabled: boolean) => {
    connectors = enabled
    for (const listener of listeners) listener()
  }
  const overlay = vi.fn((_options: object, _view: ComponentType<PropsLocale<'pluginRecommendations'>>) => vi.fn())
  ctx.provide('slots', {
    inject: (_slot: string, mount: () => void) => { mount() },
    register: overlay,
    entries: (slot: string) => slot === 'plugins.section.detail' && connectors ? [{ options: { key: 'connectors' } }] : [],
    subscribe: (_slot: string, listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  })
  const unregister = vi.fn()
  const register = vi.fn((_descriptor: ActionCardDescriptor<'pluginRecommendations'>) => unregister)
  ctx.provide('actionCards', { register })
  const describe = vi.fn<(session: SessionId, card: ActionCardId) => Promise<unknown>>().mockResolvedValue({ ok: true, value: { status: 'available', title: { en: 'Session search' },
    description: { en: 'Search past conversations' }, enabled: false } })
  ctx.provide('connection', { state: { getSnapshot: () => 'connected' } })
  ctx.provide('remote', { pluginRecommendations: { describe } })
  ctx.provide('remote:pluginRecommendations', { describe })
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  return { ctx, overlay, unregister, register, describe, locale, setConnectors }
}

it('registers the plugin body and its copy for the plugin lifetime and shares catalog text between cards', async () => {
  const { ctx, unregister, register, describe, locale } = fixture()
  const openBundle = vi.fn()
  ctx.provide('pluginNavigation', { openBundle })
  const fiber = await ctx.plugin({ inject, apply })
  await vi.waitFor(() => { expect(register).toHaveBeenCalledOnce() })
  const descriptor = register.mock.calls[0]![0]
  expect(descriptor).toMatchObject({ action: 'enable_official_plugin', locale: 'pluginRecommendations' })
  expect(locale.bind('pluginRecommendations')('official')).toBe('Official plugin')
  const proposal = { cardId: brandString<ActionCardId>('card'), turn: 1, action: 'enable_official_plugin', title: 'Search', brief: 'Find old sessions.',
    details: { name: 'official-search' } }
  const card = () => <descriptor.Body proposal={proposal} decision={undefined} sessionId={brandString<SessionId>('session-one')} summary={null}
    fallback={null} Folded={FoldedText} act={vi.fn()} t={locale.bind('pluginRecommendations')} />
  render(card())
  await act(async () => {})
  expect(describe).toHaveBeenCalledWith('session-one', 'card')
  screen.getByRole('button', { name: 'View details: Session search' }).click()
  expect(openBundle).toHaveBeenCalledWith('official-search')
  cleanup()
  describe.mockReturnValueOnce(new Promise(() => {}))
  render(card())
  expect(screen.getByText('Search past conversations')).toBeTruthy()
  cleanup()
  describe.mockResolvedValueOnce({ ok: false })
  render(card())
  await act(async () => {})
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('Search past conversations')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Enable' })).toBeTruthy()
  expect(describe).toHaveBeenCalledTimes(3)
  await act(async () => { ctx.emit('connection/reset') })
  expect(describe).toHaveBeenCalledTimes(4)
  expect(screen.getByRole('button', { name: 'Enable' })).toBeTruthy()
  await fiber.dispose()
  expect(unregister).toHaveBeenCalledOnce()
  expect(locale.bind('pluginRecommendations')('official')).toBe('official')
  vi.spyOn(locale, 'register').mockImplementation(() => { throw new Error('registration failed') })
  const failed = ctx.plugin({ inject, apply })
  await expect(failed.await()).rejects.toThrow('registration failed')
  await failed.dispose()
})

it('refreshes only mounted recommendations on each connection reset', async () => {
  const { ctx, register, describe, locale } = fixture()
  ctx.provide('pluginNavigation', { openBundle: vi.fn() })
  await ctx.plugin({ inject, apply })
  await vi.waitFor(() => { expect(register).toHaveBeenCalledOnce() })
  const { Body } = register.mock.calls[0]![0]
  const card = (id: string) => render(<Body proposal={{
    cardId: brandString<ActionCardId>(id), turn: 1, action: 'enable_official_plugin', title: 'Search', brief: '',
    details: { name: 'official-search' },
  }} decision={undefined} sessionId={brandString<SessionId>('session-one')} summary={null}
  fallback={null} Folded={FoldedText} act={vi.fn()} t={locale.bind('pluginRecommendations')} />)
  const reset = async () => {
    describe.mockClear()
    await act(async () => { ctx.emit('connection/reset') })
    return describe.mock.calls.map(call => call[1])
  }
  const first = card('first')
  const second = card('second')
  expect(await reset()).toEqual(['first', 'second'])
  first.unmount()
  expect(await reset()).toEqual(['second'])
  second.unmount()
  expect(await reset()).toEqual([])
  card('third')
  expect(await reset()).toEqual(['third'])
})

it('registers the body only while the Plugins navigation is present', async () => {
  const { ctx, unregister, register } = fixture()
  await ctx.plugin({ inject, apply })
  expect(register).not.toHaveBeenCalled()
  const navigation = ctx.plugin({ apply: (child: Context) => { child.provide('pluginNavigation', { openBundle: vi.fn() }) } })
  await navigation
  await vi.waitFor(() => { expect(register).toHaveBeenCalledOnce() })
  await navigation.dispose()
  await vi.waitFor(() => { expect(unregister).toHaveBeenCalledOnce() })
})

it('links an uninstalled connector to its preview only while the section is registered', async () => {
  const { ctx, register, describe, locale, setConnectors } = fixture()
  const openSection = vi.fn()
  const openBundle = vi.fn()
  ctx.provide('pluginNavigation', { openSection, openBundle })
  await ctx.plugin({ inject, apply })
  await vi.waitFor(() => { expect(register).toHaveBeenCalledOnce() })
  const descriptor = register.mock.calls[0]![0]
  const proposal = { cardId: brandString<ActionCardId>('card'), turn: 1, action: 'enable_official_plugin', title: 'Meeting', brief: '',
    details: { name: '@deepseek-ai/dsh-tencent-meeting' } }
  const run = vi.fn()
  describe.mockResolvedValue({ ok: true, value: { status: 'installable', title: 'Tencent Meeting', description: 'Meetings' } })
  render(<descriptor.Body proposal={proposal} decision={undefined} sessionId={brandString<SessionId>('session-one')} summary={null}
    fallback={null} Folded={FoldedText} act={run} t={locale.bind('pluginRecommendations')} />)
  const details = () => screen.queryByRole('button', { name: /^View details/ })
  expect(details()).toBeNull()
  await screen.findByText('Meetings')
  expect(details()).toBeNull()
  act(() => { setConnectors(true) })
  screen.getByRole('button', { name: 'View details: Tencent Meeting' }).click()
  expect(openSection).toHaveBeenCalledExactlyOnceWith('connectors', 'official:tencent-meeting')
  expect(openBundle).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
  act(() => { setConnectors(false) })
  expect(details()).toBeNull()
  expect(describe).toHaveBeenCalledOnce()
})

it('shows a transient failure after each live attempt, even when the card closes', async () => {
  const { ctx, overlay, register, locale } = fixture()
  ctx.provide('pluginNavigation', { openBundle: vi.fn() })
  await ctx.plugin({ inject, apply })
  await vi.waitFor(() => { expect(register).toHaveBeenCalledOnce() })
  const Notice = overlay.mock.calls[0]![1]
  const { Body } = register.mock.calls[0]![0]
  const t = locale.bind('pluginRecommendations')
  const proposal = { cardId: brandString<ActionCardId>('card'), turn: 1, action: 'enable_official_plugin', title: 'Search', brief: '',
    details: { name: 'official-search' } }
  const run = vi.fn().mockResolvedValue({ status: 'settled', decision: { ...proposal, phase: 'failed' } })
  render(<Notice t={t} />)
  const card = render(<Body proposal={proposal} decision={undefined} sessionId={brandString<SessionId>('session-one')} summary={null}
    fallback={null} Folded={FoldedText} act={run} t={t} />)
  await screen.findByText('Search past conversations')
  expect(screen.queryByRole('alert')).toBeNull()
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  await act(async () => { screen.getByRole('button', { name: 'Enable' }).click() })
  const first = screen.getByRole('alert')
  run.mockResolvedValueOnce({ status: 'refused', reason: 'closing' })
  await act(async () => { screen.getByRole('button', { name: 'Enable' }).click() })
  expect(screen.getByRole('alert').textContent).toBe(t('closing'))
  expect(screen.getByText('Search past conversations')).toBeDefined()
  await act(async () => { screen.getByRole('button', { name: 'Enable' }).click() })
  card.unmount()
  expect(screen.getByRole('alert')).not.toBe(first)
  expect(screen.getByRole('alert').textContent).toBe('Could not enable')
  act(() => { vi.runOnlyPendingTimers() })
  expect(screen.queryByRole('alert')).toBeNull()
})
