import { describe, expect, it, vi } from 'vitest'
import { AgentPresetSectionController } from '../src/client/section-store.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AgentPresetRoster } from '@deepseek-ai/dsh-agent-preset-registry/types'
import { en } from '../src/client/locales.ts'

function fixture() {
  const form = createSnapshotStore<ConfigFormSnapshot<{ selectedDefault?: string; default?: string }>>({
    status: 'ready', writable: true, revision: 7, value: { selectedDefault: 'minimal' }, base: {}, user: {},
  })
  const remote = { agentPresets: {
    list: vi.fn(async (): Promise<{ ok: true; value: AgentPresetRoster }> => ({
      ok: true, value: { presets: [{ id: 'standard', isDefault: true }] },
    })),
    read: vi.fn(async (id: string) => ({ ok: true as const, value: { agentPreset: id, name: 'Standard', content: '- name: fs\n' } })),
  }, settings: {
    update: vi.fn(async (_ns: string, _patch: { selectedDefault?: string; legacyEnabled?: boolean }, _revision?: number) => ({
      ok: true as const, value: {},
    })),
  } }
  const controller = new AgentPresetSectionController({ remote, configForms: { get: () => form },
    locale: { bind: () => (key: keyof typeof en) => en[key] },
  } as never)
  return { remote, controller, form, state: () => controller.store.getSnapshot() }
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
    await controller.makeDefault('standard', sync)
    expect(remote.settings.update).toHaveBeenCalledWith('agent-preset-registry', { selectedDefault: 'standard' }, undefined)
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
    remote.agentPresets.list.mockResolvedValueOnce({ ok: true, value: { presets: [{ id: 'standard', isDefault: false }] } })

    await controller.makeDefault('standard', sync)

    expect(remote.settings.update).toHaveBeenCalledOnce()
    expect(sync).not.toHaveBeenCalled()
  })
})

describe('Legacy availability', () => {
  const enabled = { ok: true as const, value: {
    legacyEnabled: true, presets: [{ id: 'ptc', isDefault: false }, { id: 'standard', isDefault: true }],
  } }
  const disabled = { ok: true as const, value: {
    legacyEnabled: false, presets: [{ id: 'ptc', isDefault: true }],
  } }

  it('disables Legacy and moves its default to Code in a single revision-fenced write', async () => {
    const { controller, remote, state } = fixture()
    const sync = vi.fn(async () => undefined)
    remote.agentPresets.list.mockResolvedValueOnce(enabled).mockResolvedValueOnce(disabled)
    await controller.load()
    await controller.setLegacy(false, sync)
    expect(remote.settings.update).toHaveBeenCalledExactlyOnceWith('agent-preset-registry', {
      legacyEnabled: false, selectedDefault: 'ptc',
    }, 7)
    expect(state().legacyEnabled).toBe(false)
    expect(sync).toHaveBeenCalledExactlyOnceWith('ptc')
  })

  it.each(['standard', 'ptc'])('enables Legacy without changing the effective default (saved %s)', async (selectedDefault) => {
    const { controller, remote, form } = fixture()
    form.set({ ...form.getSnapshot(), value: { selectedDefault } })
    remote.agentPresets.list.mockResolvedValueOnce(disabled)
    await controller.load()
    await controller.setLegacy(true)
    const patch = selectedDefault === 'standard' ? { legacyEnabled: true, selectedDefault: 'ptc' } : { legacyEnabled: true }
    expect(remote.settings.update).toHaveBeenCalledExactlyOnceWith('agent-preset-registry', patch, 7)
  })

  it('preserves Code when enabling Legacy over a profile that pins the former Standard default', async () => {
    const { controller, remote, form } = fixture()
    form.set({ ...form.getSnapshot(), value: { default: 'standard' } })
    remote.agentPresets.list.mockResolvedValueOnce(disabled)
    await controller.load()
    await controller.setLegacy(true)
    expect(remote.settings.update).toHaveBeenCalledExactlyOnceWith('agent-preset-registry', {
      legacyEnabled: true, selectedDefault: 'ptc',
    }, 7)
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
