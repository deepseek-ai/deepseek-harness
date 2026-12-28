import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, stubConfigForm, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { TeamModePane, TeamModeToggle, type TeamModePaneInjected } from '../src/client/TeamModeToggle.tsx'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionPanelActivities } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import { TeamTaskContent } from '../src/client/TeamBoard.tsx'
import { TeamCommandRow } from '../src/client/TeamCommandRow.tsx'
import { TeamDisableConfirmation, type TeamDisableConfirmationInjected } from '../src/client/TeamDisableConfirmation.tsx'
import { TeamModelIcon } from '../src/client/TeamModelIcon.tsx'
import { apply, inject } from '../src/client/index.ts'
import { apply as nodeApply } from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

async function bench() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry).await()
  const collapseHeader = ctx.slots.register({
    name: 'root',
    children: {
      'conversation.session.panel.activity.item.content': { kind: 'keyed', scope: 'session' },
      'conversation.input.model': { kind: 'single', scope: 'session' },
      'shell.overlay': { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  const contentSlot = () => ctx.slots.entries('conversation.session.panel.activity.item.content')
    .find(candidate => candidate.component === TeamTaskContent)
  return { ctx, fiber, contentSlot, collapseHeader }
}

describe('task-board browser plugin', () => {
  it('registers disposable expanded content slot and shared-tasks activity source when sessions + sessionPanelActivities arrive', async () => {
    const b = await bench()
    expect(inject).toEqual(['slots', 'locale'])
    expect(b.contentSlot()).toMatchObject({ options: { key: 'shared-tasks' }, locale: 'agent-team' })
    const t = b.ctx.locale.bind('agent-team')
    expect(t('tasks')).toBe('Shared tasks')

    const sid = brandString<SessionId>('root-session')
    const list = createSnapshotStore({
      ids: [sid],
      byId: {},
      phase: 'ready',
      projectionsBySession: {
        [sid]: {
          state: 'ready',
          error: null,
          values: {
            agentTeam: {
              enabled: true,
              tasks: [
                {
                  id: 'task-1', revision: 1, subject: 'Build', description: 'Details',
                  status: 'in_progress', ownerId: sid, ownerName: 'lead',
                  blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [],
                },
              ],
            },
          },
        },
      },
    })
    const removed = vi.fn()
    const register = vi.fn<SessionPanelActivities['register']>(() => removed)
    b.ctx.provide('sessions', { list } as never)
    b.ctx.provide('sessionPanelActivities', { register } as never)
    await vi.waitFor(() => { expect(register).toHaveBeenCalledOnce() })

    const activity = register.mock.calls[0]![0]
    expect(activity.id).toBe('shared-tasks')
    expect(activity.order).toBe(250)
    expect(activity.showOnIsland).toBe(false)
    expect(activity.title()).toBe('Shared tasks')
    const snapshot = activity.observe(sid)
    const onChange = vi.fn()
    const off = snapshot.subscribe(onChange)
    const initial = snapshot.getSnapshot()
    expect(initial).toHaveLength(1)
    expect(initial[0]).toMatchObject({ id: 'task-1', status: 'running', text: 'Build', action: { kind: 'expand' } })
    expect(snapshot.getSnapshot()).toBe(initial)
    b.ctx.locale.setLocale('zh')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(activity.title()).toBe('共享任务')
    off()

    await b.fiber.dispose()
    expect(removed).toHaveBeenCalledOnce()
    expect(b.contentSlot()).toBeUndefined()
    expect(t('tasks')).toBe('tasks')
  })

  it('re-registers activity content slot when the parent slot is declared again', async () => {
    const b = await bench()
    expect(b.contentSlot()).toBeDefined()
    b.collapseHeader()
    expect(b.contentSlot()).toBeUndefined()
    b.ctx.slots.register({
      name: 'root',
      children: {
        'conversation.session.panel.activity.item.content': { kind: 'keyed', scope: 'session' },
      },
    } as never, () => null)
    await Promise.resolve()
    expect(b.contentSlot()).toBeDefined()
    await b.fiber.dispose()
  })

  it('registers the summary and settings pane when Agent Teams arrives and reports each execution outcome', async () => {
    const b = await bench()
    b.ctx.slots.register({
      name: 'conversation.input.model',
      children: {
        'conversation.input.model.teamIcon': { kind: 'single', scope: 'session', inline: true },
        'conversation.input.model.options': { kind: 'list', scope: 'session' },
        'conversation.input.model.pane': { kind: 'keyed', scope: 'session' },
      },
    } as never, () => null)
    const entry = () => b.ctx.slots.entries('conversation.input.model.options')
      .find(candidate => candidate.component === TeamModeToggle)
    const page = () => b.ctx.slots.entries('conversation.input.model.pane')
      .find(candidate => candidate.component === TeamModePane)
    const icon = () => b.ctx.slots.entries('conversation.input.model.teamIcon')
      .find(candidate => candidate.component === TeamModelIcon)
    expect(entry()).toBeUndefined()
    expect(page()).toBeUndefined()
    expect(icon()).toBeUndefined()
    const setEnabled = vi.fn<Context['remote']['agentTeams']['setEnabled']>()
    new TestRemote(b.ctx, { agentTeams: { setEnabled } })
    await vi.waitFor(() => { expect(entry()).toBeDefined(); expect(page()).toBeDefined(); expect(icon()).toBeDefined() })
    expect(entry()).toMatchObject({ options: { id: 'agent-team' }, locale: 'agent-team' })
    expect(entry()!.inject).toBeUndefined()
    expect(page()).toMatchObject({ options: { key: 'agent-team' }, locale: 'agent-team' })
    const injected = page()!.inject as (sessionId: SessionId) => Record<string, unknown>
    const value: object = injected(brandString<SessionId>('chosen-session'))
    const mode = value as TeamModePaneInjected
    setEnabled.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(mode.selectTeamMode(true)).resolves.toBeNull()
    expect(setEnabled).toHaveBeenLastCalledWith('chosen-session', true)
    const t = b.ctx.locale.bind('agent-team')
    const defaults = stubConfigForm()
    const get = vi.fn(() => defaults.scope)
    b.ctx.provide('configForms', { get } as never)
    setEnabled.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(mode.selectTeamMode(true)).resolves.toBeNull()
    expect(get).toHaveBeenCalledWith('agent-team')
    expect(defaults.set).toHaveBeenCalledWith('defaultEnabled', true)
    defaults.set.mockResolvedValueOnce(false)
    setEnabled.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(mode.selectTeamMode(false)).resolves.toBe(t('mode.defaultFailed'))
    expect(setEnabled).toHaveBeenLastCalledWith('chosen-session', false)
    setEnabled.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'connection failed', {}) })
    await expect(mode.selectTeamMode(true)).rejects.toThrow('connection failed')
    expect(defaults.set).toHaveBeenCalledTimes(2)
    const overlayEntry = () => b.ctx.slots.entries('shell.overlay').find(candidate => candidate.component === TeamDisableConfirmation)
    const overlayValue: object = overlayEntry()!.inject!()
    const overlay = overlayValue as TeamDisableConfirmationInjected
    const request = overlay.hooks.disableRequest
    expect(request.getSnapshot()).toBeNull()
    const beforeConfirmation = setEnabled.mock.calls.length
    mode.requestDisableConfirmation()
    expect(request.getSnapshot()).toEqual({ sessionId: 'chosen-session' })
    expect(setEnabled).toHaveBeenCalledTimes(beforeConfirmation)
    overlay.cancelDisable(brandString<SessionId>('other-session'))
    expect(request.getSnapshot()).toEqual({ sessionId: 'chosen-session' })
    setEnabled.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(overlay.disableTeam(brandString<SessionId>('chosen-session'))).resolves.toBeNull()
    expect(setEnabled).toHaveBeenLastCalledWith('chosen-session', false)
    expect(defaults.set).toHaveBeenLastCalledWith('defaultEnabled', false)
    expect(defaults.set).toHaveBeenCalledTimes(3)
    defaults.set.mockRejectedValueOnce(new Error('offline'))
    setEnabled.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(overlay.disableTeam(brandString<SessionId>('chosen-session'))).resolves.toBe(t('mode.defaultFailed'))
    overlay.cancelDisable(brandString<SessionId>('chosen-session'), t('mode.defaultFailed'))
    expect(request.getSnapshot()).toEqual({ sessionId: 'chosen-session', warning: t('mode.defaultFailed') })
    overlay.cancelDisable(brandString<SessionId>('chosen-session'))
    expect(request.getSnapshot()).toBeNull()
    mode.requestDisableConfirmation()
    await b.fiber.dispose()
    expect(entry()).toBeUndefined()
    expect(page()).toBeUndefined()
    expect(icon()).toBeUndefined()
    expect(overlayEntry()).toBeUndefined()
    expect(request.getSnapshot()).toBeNull()
  })

  it('binds Team command receipts to the command slot lifetime without Remote services', async () => {
    const b = await bench()
    const entry = () => b.ctx.slots.entries('conversation.chat.commandview').find(value => value.component === TeamCommandRow)
    expect(entry()).toBeUndefined()
    b.collapseHeader()
    const registerParent = () => b.ctx.slots.register({
      name: 'root',
      children: { 'conversation.chat.commandview': { kind: 'keyed', scope: 'session' } },
    } as never, () => null)
    const collapse = registerParent()
    await vi.waitFor(() => { expect(entry()).toBeDefined() })
    expect(entry()).toMatchObject({ options: { key: 'team' }, locale: 'agent-team' })
    expect(entry()!.inject).toBeUndefined()
    collapse()
    expect(entry()).toBeUndefined()
    registerParent()
    await vi.waitFor(() => { expect(entry()).toBeDefined() })
    await b.fiber.dispose()
    expect(entry()).toBeUndefined()
  })

  it('keeps the node half inert', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
