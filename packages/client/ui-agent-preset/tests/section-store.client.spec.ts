import { describe, expect, it, vi } from 'vitest'
import { AgentPresetSectionController } from '../src/client/section-store.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AgentPresetRoster } from '@deepseek-ai/dsh-agent-preset-registry/types'
import { en } from '../src/client/locales.ts'

function fixture() {
  const form = createSnapshotStore<ConfigFormSnapshot<{ selectedDefault?: string; legacyEnabled: boolean }>>({
    status: 'ready', writable: true, revision: 7, value: { selectedDefault: 'standard', legacyEnabled: true }, base: {}, user: {},
  })
  const chat = createSnapshotStore<ConfigFormSnapshot<{ chatEnabled?: boolean }>>({
    status: 'ready', writable: true, revision: 2, value: {}, base: {}, user: {},
  })
  const preference = {
    getSnapshot: () => chat.getSnapshot(),
    set: vi.fn(async (_field: string, enabled: boolean) => {
      chat.set({ ...chat.getSnapshot(), value: { chatEnabled: enabled } })
      return true
    }),
  }
  const remote = { agentPresets: {
    list: vi.fn(async (): Promise<{ ok: true; value: AgentPresetRoster }> => ({
      ok: true, value: { presets: [{ id: 'standard', isDefault: true }] },
    })),
    read: vi.fn(async (id: string) => ({ ok: true as const, value: { agentPreset: id, name: 'Standard', content: '- name: fs\n' } })),
  }, settings: {
    update: vi.fn(async (
      _ns: string, _patch: { selectedDefault?: string; legacyEnabled?: boolean }, _revision?: number,
    ) => ({
      ok: true as const, value: {},
    })),
  } }
  const controller = new AgentPresetSectionController({ remote, configForms: { get: (ns: string) => ns === 'ui-agent-preset' ? preference : form },
    locale: { bind: () => (key: keyof typeof en) => en[key] },
  } as never)
  return { remote, controller, form, preference, state: () => controller.store.getSnapshot() }
}

describe('the preset roster', () => {
  it('reads the roster once for simultaneous loads and surfaces failed reads', async () => {
    const { controller, remote, state } = fixture()
    await Promise.all([controller.load(), controller.load()])
    expect(remote.agentPresets.list).toHaveBeenCalledOnce()
    expect(state()).toMatchObject({ status: 'ready', rows: [{ id: 'standard', isDefault: true }], view: null })
    remote.agentPresets.list.mockRejectedValueOnce(new Error('offline'))
    await controller.load()
    expect(state()).toMatchObject({ status: 'error', error: 'offline' })
    remote.agentPresets.list.mockResolvedValueOnce({ ok: false, error: { message: 'refused' } } as never)
    await controller.load()
    expect(state().error).toBe('refused')
    remote.agentPresets.list.mockRejectedValueOnce('gone')
    await controller.load()
    expect(state().error).toBe('gone')
  })

  it('opens one declared composition for reading and keeps a failed read out of the viewer', async () => {
    const { controller, remote, state } = fixture()
    await controller.view('standard')
    expect(remote.agentPresets.read).toHaveBeenCalledWith('standard')
    expect(state().view).toEqual({ id: 'standard', title: 'Standard', content: '- name: fs\n' })
    controller.closeView()
    expect(state().view).toBeNull()
    remote.agentPresets.read.mockResolvedValueOnce({ ok: true, value: { agentPreset: 'mine', content: '[]\n' } } as never)
    await controller.view('mine')
    expect(state().view).toEqual({ id: 'mine', title: 'mine', content: '[]\n' })
    remote.agentPresets.read.mockResolvedValueOnce({ ok: false, error: { message: 'Unknown agent preset: gone' } } as never)
    await controller.view('gone')
    expect(state()).toMatchObject({ view: null, error: 'Unknown agent preset: gone' })
    remote.agentPresets.read.mockRejectedValueOnce(new Error('offline'))
    await controller.view('standard')
    expect(state()).toMatchObject({ view: null, error: 'offline' })
  })

  it('ignores a read that settles after the viewer closes or a newer read opens', async () => {
    const { controller, remote, state } = fixture()
    const late = Promise.withResolvers<Awaited<ReturnType<typeof remote.agentPresets.read>>>()
    remote.agentPresets.read.mockImplementationOnce(() => late.promise)
    const first = controller.view('standard')
    controller.closeView()
    late.resolve({ ok: true, value: { agentPreset: 'standard', name: 'Standard', content: 'old' } })
    await first
    expect(state().view).toBeNull()

    const failed = Promise.withResolvers<Awaited<ReturnType<typeof remote.agentPresets.read>>>()
    remote.agentPresets.read.mockImplementationOnce(() => failed.promise)
    const stale = controller.view('standard')
    await controller.view('mine')
    failed.reject(new Error('stale read'))
    await stale
    expect(state()).toMatchObject({ error: null, view: { id: 'mine', content: '- name: fs\n' } })
  })

  it('keeps default selection and blank-session synchronization on their existing settings path', async () => {
    const { controller, remote, state } = fixture()
    const sync = vi.fn(async () => undefined)
    await controller.load()
    await controller.makeDefault('standard', sync)
    expect(remote.settings.update).toHaveBeenCalledWith('agent-preset-registry', { selectedDefault: 'standard' }, 7)
    expect(sync).toHaveBeenCalledWith('standard')
    remote.settings.update.mockRejectedValueOnce(new Error('read only'))
    await controller.makeDefault('minimal')
    expect(state()).toMatchObject({ saving: false, error: 'read only' })
  })

  it('prevents a second default write and reports blank-session synchronization failures', async () => {
    const { controller, remote, state } = fixture()
    let release!: () => void
    const wait = new Promise<void>((resolve) => { release = resolve })
    remote.settings.update.mockImplementationOnce(async () => { await wait; return { ok: true, value: {} } })
    await controller.load()
    const pending = controller.makeDefault('standard', async () => 'Session already started')
    await controller.makeDefault('standard')
    expect(remote.settings.update).toHaveBeenCalledOnce()
    release()
    await pending
    expect(state().error).toBe('Session already started')
  })

  it('skips blank-session synchronization when the roster marks no default', async () => {
    const { controller, remote } = fixture()
    const sync = vi.fn(async () => undefined)
    await controller.load()
    remote.agentPresets.list.mockResolvedValueOnce({ ok: true, value: { presets: [{ id: 'standard', isDefault: false }] } })

    await controller.makeDefault('standard', sync)

    expect(remote.settings.update).toHaveBeenCalledOnce()
    expect(sync).not.toHaveBeenCalled()
  })
})

describe('Chat availability', () => {
  const agent = { id: 'ptc', isDefault: true }
  const chat = { id: 'chat', isDefault: false }
  const roster = { ok: true as const, value: { presets: [agent, chat] } }
  const chatDefault = { ok: true as const, value: { presets: [{ id: 'ptc', isDefault: false }, { id: 'chat', isDefault: true }] } }

  it('waits for saved preferences before replacing a Chat default', async () => {
    const { controller, remote, form, preference } = fixture()
    const saved = form.getSnapshot()
    form.set({ ...saved, status: 'loading', revision: undefined, value: undefined })
    remote.agentPresets.list.mockResolvedValue(chatDefault)
    await controller.load()
    await controller.makeDefault('ptc')
    expect(remote.settings.update).not.toHaveBeenCalled()
    form.set({ ...saved, value: { selectedDefault: 'chat', legacyEnabled: false } })
    await controller.makeDefault('ptc')
    expect(remote.settings.update).not.toHaveBeenCalled()
    await controller.load()
    await controller.makeDefault('ptc')
    expect(preference.set).toHaveBeenCalledExactlyOnceWith('chatEnabled', true)
    expect(remote.settings.update).toHaveBeenCalledOnce()
  })

  it.each(['chat', undefined])('preserves a saved Chat preference without copying a deployment default (%s)', async (selectedDefault) => {
    const { controller, remote, form, preference, state } = fixture()
    form.set({ ...form.getSnapshot(), value: { legacyEnabled: false, ...selectedDefault ? { selectedDefault } : {} } })
    remote.agentPresets.list.mockResolvedValueOnce(chatDefault).mockResolvedValueOnce(roster)
    await controller.load()
    expect(state().chatEnabled).toBe(true)
    await controller.setChat(false)
    expect(preference.set).not.toHaveBeenCalled()
    await controller.makeDefault('ptc')
    expect(remote.settings.update).toHaveBeenCalledExactlyOnceWith('agent-preset-registry', { selectedDefault: 'ptc' }, 7)
    expect(state().chatEnabled).toBe(selectedDefault === 'chat')
  })

  it('leaves a named chat override visible without a switch', async () => {
    const { controller, remote, state, preference } = fixture()
    const custom = { ...chat, name: 'Custom mode' }
    remote.agentPresets.list.mockResolvedValue({ ok: true, value: { presets: [agent, custom] } })
    await controller.load()
    await controller.setChat(true)
    expect(state().rows).toEqual([agent, custom])
    expect(state().chatEnabled).toBeUndefined()
    expect(preference.set).not.toHaveBeenCalled()
  })

  it('accepts concurrent activation when a refused write reloads the same preference', async () => {
    const { controller, remote, state, preference } = fixture()
    remote.agentPresets.list.mockResolvedValue(roster)
    await controller.load()
    expect(state().rows).toEqual([agent])
    const save = preference.set.getMockImplementation()!
    preference.set.mockImplementationOnce(async () => { await save('chatEnabled', true); return false })
    await controller.setChat(true)
    expect(state()).toMatchObject({ chatEnabled: true, rows: [agent, chat], error: null })
    await controller.setChat(true)
    expect(preference.set).toHaveBeenCalledOnce()
  })

  it('reports an unsuccessful activation without dropping the saved default', async () => {
    const { controller, remote, state, preference, form } = fixture()
    remote.agentPresets.list.mockResolvedValue(roster)
    await controller.load()
    preference.set.mockResolvedValue(false)
    await controller.setChat(true)
    expect(state()).toMatchObject({ chatEnabled: false, rows: [agent], saving: false, error: en.chatSaveError })
    form.set({ ...form.getSnapshot(), value: { selectedDefault: 'chat', legacyEnabled: false } })
    remote.agentPresets.list.mockResolvedValue(chatDefault)
    await controller.load()
    await controller.makeDefault('ptc')
    expect(remote.settings.update).not.toHaveBeenCalled()
    expect(state().error).toBe(en.chatSaveError)
  })
})

describe('Legacy availability', () => {
  const enabled = { ok: true as const, value: {
    legacyEnabled: true, presets: [{ id: 'ptc', isDefault: false }, { id: 'standard', isDefault: true }],
  } }
  const disabled = { ok: true as const, value: {
    legacyEnabled: false, presets: [{ id: 'ptc', isDefault: true }],
  } }

  it.each(['ptc', 'chat', 'team'])('uses the Host fallback %s after disabling Legacy', async (fallback) => {
    const { controller, remote, state } = fixture()
    const sync = vi.fn(async () => undefined)
    remote.agentPresets.list.mockResolvedValueOnce({ ok: true, value: {
      legacyEnabled: true, presets: [{ id: fallback, isDefault: false }, { id: 'standard', isDefault: true }],
    } }).mockResolvedValueOnce({ ok: true, value: {
      legacyEnabled: false, presets: [{ id: fallback, isDefault: true }],
    } })
    await controller.load()
    await controller.setLegacy(false, sync)
    expect(remote.settings.update).toHaveBeenCalledExactlyOnceWith('agent-preset-registry', { legacyEnabled: false }, 7)
    expect(state().legacyEnabled).toBe(false)
    expect(sync).toHaveBeenCalledExactlyOnceWith(fallback)
  })

  it.each([
    { current: 'ptc', value: { legacyEnabled: false } },
    { current: 'chat', value: { legacyEnabled: false, selectedDefault: 'standard' } },
    { current: 'team', value: { legacyEnabled: false, selectedDefault: 'team' } },
  ])('preserves the effective default $current when enabling Legacy', async ({ current, value }) => {
    const { controller, remote, form } = fixture()
    form.set({ ...form.getSnapshot(), value })
    remote.agentPresets.list.mockResolvedValueOnce({ ok: true, value: {
      legacyEnabled: false, presets: [{ id: current, isDefault: true }],
    } })
    await controller.load()
    await controller.setLegacy(true)
    expect(remote.settings.update).toHaveBeenCalledExactlyOnceWith('agent-preset-registry', {
      legacyEnabled: true, selectedDefault: current,
    }, 7)
  })

  it('never invents a default or switches a blank task when a profile has no fallback', async () => {
    const { controller, remote, form, state } = fixture()
    const sync = vi.fn(async () => undefined)
    remote.agentPresets.list.mockResolvedValueOnce({ ok: true, value: {
      legacyEnabled: true, presets: [{ id: 'standard', isDefault: true }],
    } }).mockResolvedValue({ ok: true, value: { legacyEnabled: false, presets: [] } })
    await controller.load()
    await controller.setLegacy(false, sync)
    expect(state()).toMatchObject({ status: 'ready', rows: [], legacyEnabled: false })
    expect(sync).not.toHaveBeenCalled()
    form.set({ ...form.getSnapshot(), revision: 8, value: { legacyEnabled: false, selectedDefault: 'standard' } })
    await controller.load()
    await controller.setLegacy(true)
    expect(remote.settings.update.mock.calls).toEqual([
      ['agent-preset-registry', { legacyEnabled: false }, 7],
      ['agent-preset-registry', { legacyEnabled: true }, 8],
    ])
  })

  it('never writes a previous roster default against a newer settings revision', async () => {
    const { controller, remote, form } = fixture()
    const next = { ok: true as const, value: { legacyEnabled: false, presets: [{ id: 'chat', isDefault: true }] } }
    remote.agentPresets.list.mockResolvedValueOnce(disabled).mockResolvedValue(next)
    await controller.load()
    form.set({ ...form.getSnapshot(), revision: 8, value: { legacyEnabled: false, selectedDefault: 'chat' } })
    await controller.setLegacy(true)
    expect(remote.settings.update).not.toHaveBeenCalled()
    await controller.load()
    await controller.setLegacy(true)
    expect(remote.settings.update).toHaveBeenCalledExactlyOnceWith('agent-preset-registry', {
      legacyEnabled: true, selectedDefault: 'chat',
    }, 8)
  })

  it.each([false, true])('repeats an invalidated roster read before publishing (first failed: %s)', async (failed) => {
    const { controller, remote, form, state } = fixture()
    const old = Promise.withResolvers<Awaited<ReturnType<typeof remote.agentPresets.list>>>()
    remote.agentPresets.list.mockImplementationOnce(() => old.promise).mockResolvedValueOnce(disabled)
    const first = controller.load()
    await Promise.resolve()
    form.set({ ...form.getSnapshot(), revision: 8, value: { legacyEnabled: false } })
    const refreshed = controller.load(true)
    await controller.setLegacy(true)
    expect(remote.settings.update).not.toHaveBeenCalled()
    if (failed) old.reject(new Error('superseded'))
    else old.resolve(enabled)
    await Promise.all([first, refreshed])
    expect(state()).toMatchObject({ status: 'ready', legacyEnabled: false, settingsRevision: 8, error: null })
    expect(remote.agentPresets.list).toHaveBeenCalledTimes(2)
  })

  it('reports refusal without switching the blank Session', async () => {
    const { controller, remote, state } = fixture()
    const sync = vi.fn(async () => undefined)
    remote.agentPresets.list.mockResolvedValue(enabled)
    remote.settings.update.mockResolvedValueOnce({ ok: false, error: { message: 'Revision changed' } } as never)
    await controller.load()
    await controller.setLegacy(false, sync)
    expect(state()).toMatchObject({ saving: false, legacyEnabled: true, error: en.legacySaveError })
    expect(sync).not.toHaveBeenCalled()
  })

  it('does not reapply the previous default if the refreshed roster is unavailable', async () => {
    const { controller, remote, state } = fixture()
    const sync = vi.fn(async () => undefined)
    remote.agentPresets.list.mockResolvedValueOnce(enabled).mockRejectedValueOnce(new Error('offline'))
    await controller.load()
    await controller.setLegacy(false, sync)
    expect(state()).toMatchObject({ saving: false, status: 'error', error: 'offline' })
    expect(sync).not.toHaveBeenCalled()
  })

  it.each([
    { status: 'loading' as const }, { status: 'unavailable' as const },
    { writable: false }, { revision: undefined },
  ])('avoids writing without an accepted writable configuration %j', async (patch) => {
    const { controller, remote, form } = fixture()
    remote.agentPresets.list.mockResolvedValue(disabled)
    await controller.load()
    form.set({ ...form.getSnapshot(), ...patch })
    await controller.setLegacy(true)
    expect(remote.settings.update).not.toHaveBeenCalled()
  })
})
