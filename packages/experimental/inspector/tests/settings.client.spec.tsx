// @vitest-environment jsdom
/** Inspector configuration on the Plugins page: registration while the Host serves the entry, staged edits, and the refused limit pair. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, within } from '@testing-library/react'
import { SlotTestRuntime, stubConfigForm, type StubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import { InspectorSettingsForm, type InspectorSettings } from '../src/client/settings/form.ts'
import { en } from '../src/client/settings/locales.ts'
import { registerInspectorSettings } from '../src/client/settings/settings.tsx'
import { apply as applyClient, inject as clientInject } from '../src/client/plugin.ts'

const ENTRY_ID = 'experimental-inspector'
/** The Inspector row of the Developer tools bundle, as the Plugins page keys row configuration. */
const ROW_KEY = '@deepseek-ai/dsh-experimental-inspector-profile#experimental-inspector'
const DEFAULTS: InspectorSettings = {
  captureFetch: true, traceSkill: true, profileStalls: true,
  stallThresholdMs: 200, stallHeartbeatIntervalMs: 50, stallWindowMs: 10_000, stallMaxCaptureMs: 10_000, maxStallProfiles: 20,
}
const runtimes: SlotTestRuntime[] = []
const plugin = {
  inject: ['slots', 'locale', 'configForms'],
  apply: (ctx: SlotTestRuntime['ctx']) => { registerInspectorSettings(ctx) },
}

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function createRuntime(): Promise<SlotTestRuntime> {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'plugins.row.config': { kind: 'keyed', scope: 'root' },
    'settings.section': { kind: 'list', scope: 'root' },
  })
  return runtime
}

/** Publish the Host's accepted values, with `user` as the stored overrides. */
function accept(form: StubConfigForm<InspectorSettings>, user: Partial<InspectorSettings> = {}, writable = true): void {
  act(() => {
    form.publish({ status: 'ready', writable, revision: 3, value: { ...DEFAULTS, ...user }, base: DEFAULTS, user })
  })
}

/** The row's configuration over a stubbed entry form that the Host serves. */
async function renderPage(user: Partial<InspectorSettings> = {}, writable = true, shown: 'page' | 'summary' = 'page') {
  const runtime = await createRuntime()
  const form = stubConfigForm<InspectorSettings>()
  runtime.ctx.provide('configForms', {
    get: () => form.scope,
    whileServed: (_namespaces: readonly string[], register: (served: ReadonlySet<string>) => () => void) => register(new Set([ENTRY_ID])),
  } as never)
  await runtime.mount(plugin)
  accept(form, user, writable)
  const { view } = runtime.renderSlot('plugins.row.config', { view: shown }, { entryKey: ROW_KEY })
  const input = (label: string): HTMLInputElement => view.getByLabelText(label)
  const type = (label: string, text: string): void => { fireEvent.change(input(label), { target: { value: text } }) }
  const save = (): HTMLButtonElement => view.getByRole('button', { name: en.save })
  return { runtime, form, view, input, type, save }
}

describe('Inspector settings page', () => {
  it('shows every live field with its label, hint, and current value', async () => {
    const { view, input } = await renderPage({ captureFetch: false, stallThresholdMs: 350 })
    for (const [label, hint, checked] of [
      [en.captureFetch, en.captureFetchHint, 'false'], [en.traceSkill, en.traceSkillHint, 'true'],
      [en.profileStalls, en.profileStallsHint, 'true'],
    ] as const) {
      const control = view.getByRole('switch', { name: label })
      expect(control.getAttribute('aria-checked')).toBe(checked)
      expect(document.getElementById(control.getAttribute('aria-describedby')!)?.textContent).toBe(hint)
    }
    for (const [label, hint, value] of [
      [en.stallThreshold, en.stallThresholdHint, '350'], [en.stallHeartbeat, en.stallHeartbeatHint, '50'],
      [en.stallWindow, en.stallWindowHint, '10000'], [en.stallMaxCapture, en.stallMaxCaptureHint, '10000'],
      [en.maxStallProfiles, 'How many captures the inspector keeps, at most 20; lowering it removes the oldest captures.', '20'],
    ] as const) {
      expect(input(label).value).toBe(value)
      expect(document.getElementById(input(label).getAttribute('aria-describedby')!)?.textContent).toBe(hint)
    }
    expect(view.getAllByText(en.overridden)).toHaveLength(1)
  })

  it('groups the fetch switch under Network and the stall controls, in order, under Stall capture', async () => {
    const { view } = await renderPage({ profileStalls: false })
    /** Accessible names of a group's switches and inputs in document order. */
    const controls = (group: string): Array<string | null | undefined> => [
      ...view.getByRole('region', { name: group }).querySelectorAll<HTMLButtonElement | HTMLInputElement>('[role="switch"], input'),
    ].map(control => control instanceof HTMLInputElement ? control.labels?.[0]?.textContent : control.getAttribute('aria-label'))
    expect(controls(en.networkSection)).toEqual([en.captureFetch])
    expect(controls(en.stallSection)).toEqual([
      en.profileStalls, en.stallThreshold, en.stallHeartbeat, en.stallMaxCapture, en.stallWindow, en.maxStallProfiles, en.traceSkill,
    ])
    // The limits stay editable while stall capture is off.
    for (const field of within(view.getByRole('region', { name: en.stallSection })).getAllByRole<HTMLInputElement>('textbox')) {
      expect(field.disabled).toBe(false)
    }
  })

  it('renders its one-line description alone when the Plugins page asks for the summary', async () => {
    const { view } = await renderPage({}, true, 'summary')
    expect(view.getByText(en.summary)).toBeDefined()
    expect(view.queryByRole('switch')).toBeNull()
    expect(view.queryByRole('button', { name: en.save })).toBeNull()
  })

  it('stages edits until Save and writes them in one revision-fenced mutation', async () => {
    const { form, view, type, save } = await renderPage()
    expect(save().disabled).toBe(true)
    fireEvent.click(view.getByRole('switch', { name: en.profileStalls }))
    type(en.stallThreshold, '300')
    expect(view.getByRole('switch', { name: en.profileStalls }).getAttribute('aria-checked')).toBe('false')
    expect(form.mutate).not.toHaveBeenCalled()
    expect(save().disabled).toBe(false)

    await act(async () => { fireEvent.click(save()); await Promise.resolve() })
    expect(form.mutate).toHaveBeenCalledExactlyOnceWith([
      { op: 'set', path: ['profileStalls'], value: false },
      { op: 'set', path: ['stallThresholdMs'], value: 300 },
    ], 3)
  })

  it('writes nothing for a switch returned to its accepted state, and clears an override through its reset', async () => {
    const { form, view, input, save } = await renderPage({ maxStallProfiles: 5 })
    fireEvent.click(view.getByRole('switch', { name: en.captureFetch }))
    fireEvent.click(view.getByRole('switch', { name: en.captureFetch }))
    expect(save().disabled).toBe(true)

    fireEvent.click(view.getByRole('button', { name: en.reset }))
    expect(input(en.maxStallProfiles).value).toBe('20')
    await act(async () => { fireEvent.click(save()); await Promise.resolve() })
    expect(form.mutate).toHaveBeenCalledExactlyOnceWith([{ op: 'unset', path: ['maxStallProfiles'] }], 3)
  })

  it('marks both fields of a heartbeat interval that is not smaller than the threshold and refuses to save it', async () => {
    const { form, view, input, type, save } = await renderPage()
    const invalid = (label: string): boolean => input(label).getAttribute('aria-invalid') === 'true'
    type(en.stallHeartbeat, '200')
    expect([invalid(en.stallHeartbeat), invalid(en.stallThreshold)]).toEqual([true, true])
    expect(view.getByText(en.invalidHeartbeatOrder)).toBeDefined()
    expect(view.getByText(en.invalidThresholdOrder)).toBeDefined()
    expect(save().disabled).toBe(true)
    fireEvent.click(save())
    expect(form.mutate).not.toHaveBeenCalled()

    type(en.stallHeartbeat, '199')
    expect([invalid(en.stallHeartbeat), invalid(en.stallThreshold)]).toEqual([false, false])
    expect(save().disabled).toBe(false)

    // Lowering the threshold alone makes the unchanged pair invalid as well.
    type(en.stallHeartbeat, '50')
    type(en.stallThreshold, '50')
    expect([invalid(en.stallHeartbeat), invalid(en.stallThreshold)]).toEqual([true, true])
    expect(save().disabled).toBe(true)
  })

  it('reports a heartbeat interval that is no accepted number as such, not as a broken pair', async () => {
    const { view, input, type, save } = await renderPage()
    type(en.stallHeartbeat, '0')
    expect(input(en.stallHeartbeat).getAttribute('aria-invalid')).toBe('true')
    expect(input(en.stallThreshold).getAttribute('aria-invalid')).toBeNull()
    expect(view.getByText(en.invalidDuration)).toBeDefined()
    expect(view.queryByText(en.invalidHeartbeatOrder)).toBeNull()
    expect(save().disabled).toBe(true)
  })

  it('checks the pair against the inherited value of a field that Save would clear', async () => {
    const { input, type, save } = await renderPage({ stallThresholdMs: 1000, stallHeartbeatIntervalMs: 500 })
    expect(input(en.stallHeartbeat).getAttribute('aria-invalid')).toBeNull()
    type(en.stallThreshold, '')
    expect(input(en.stallHeartbeat).getAttribute('aria-invalid')).toBe('true')
    expect(save().disabled).toBe(true)
    type(en.stallHeartbeat, '')
    expect(input(en.stallHeartbeat).getAttribute('aria-invalid')).toBeNull()
    expect(save().disabled).toBe(false)
  })

  it.each([
    [en.stallWindow, '0', en.invalidDuration],
    [en.stallMaxCapture, '1.5', en.invalidDuration],
    [en.stallThreshold, 'soon', en.invalidDuration],
    [en.maxStallProfiles, '21', 'Enter a whole number from 1 to 20, or leave blank to use the default.'],
  ])('refuses %s set to %s', async (label, text, message) => {
    const { view, input, type, save } = await renderPage()
    type(label, text)
    expect(input(label).getAttribute('aria-invalid')).toBe('true')
    expect(view.getByText(message)).toBeDefined()
    expect(save().disabled).toBe(true)
  })

  it('disables every control while the document is read-only', async () => {
    const { view, input } = await renderPage({}, false)
    expect(view.getByRole('status').textContent).toBe(en.readOnly)
    for (const control of view.getAllByRole<HTMLButtonElement>('switch')) expect(control.disabled).toBe(true)
    expect(input(en.stallThreshold).disabled).toBe(true)
  })

  it('refuses a direct save of an unordered pair and saves once the pair is ordered', async () => {
    const stub = stubConfigForm<InspectorSettings>()
    stub.publish({ status: 'ready', writable: true, revision: 1, value: DEFAULTS, base: DEFAULTS, user: {} })
    const form = new InspectorSettingsForm(stub.scope)
    const face = form.inject()
    face.edit('stallHeartbeatIntervalMs', '500')
    expect(face.hooks.inspectorSettings.getSnapshot()).toMatchObject({ dirty: true, invalid: true, unordered: true })
    face.save()
    expect(stub.mutate).not.toHaveBeenCalled()

    face.edit('stallThresholdMs', '501')
    expect(face.hooks.inspectorSettings.getSnapshot()).toMatchObject({ invalid: false, unordered: false })
    face.save()
    await vi.waitFor(() => { expect(stub.mutate).toHaveBeenCalledTimes(1) })
    form.dispose()
    expect(stub.listenerCount()).toBe(0)
  })
})

describe('Inspector configuration registration', () => {
  /** One Host view of a served entry. */
  function served(ns: string, revision = 0) {
    return { ns, schema: {}, value: {}, applies: 'live', secrets: [], revision }
  }

  async function bench(namespaces: string[]) {
    const runtime = await createRuntime()
    const describeSettings = vi.fn(() => Promise.resolve({
      ok: true, value: { writable: true, hasDocument: true, namespaces: namespaces.map(ns => served(ns)) },
    }))
    runtime.remote.provideNamespaces({ settings: { describe: describeSettings } })
    await runtime.ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
    const rows = (): Array<string | undefined> => runtime.slots.entries('plugins.row.config').map(entry => entry.options.key)
    return { runtime, describeSettings, rows }
  }

  it('configures the Inspector row of the Developer tools bundle only while the Host serves the entry', async () => {
    const { runtime, describeSettings, rows } = await bench(['shell'])
    await runtime.mount(plugin)
    await vi.waitFor(() => { expect(describeSettings).toHaveBeenCalled() })
    expect(rows()).toEqual([])

    describeSettings.mockResolvedValue({ ok: true, value: { writable: true, hasDocument: true, namespaces: [served(ENTRY_ID, 1)] } })
    runtime.remote.emit('settings/document-updated', [ENTRY_ID, 1])
    await vi.waitFor(() => { expect(rows()).toEqual([ROW_KEY]) })
    // Settings lists `settings.section` entries; the Inspector contributes none.
    expect(runtime.slots.entries('settings.section')).toEqual([])

    describeSettings.mockResolvedValue({ ok: true, value: { writable: true, hasDocument: true, namespaces: [] } })
    runtime.remote.emit('settings/document-updated', [ENTRY_ID, 2])
    await vi.waitFor(() => { expect(rows()).toEqual([]) })
  })

  it('removes the configuration with the plugin', async () => {
    const { runtime, rows } = await bench([ENTRY_ID])
    const mounted = await runtime.mount(plugin)
    await vi.waitFor(() => { expect(rows()).toEqual([ROW_KEY]) })
    await mounted.dispose()
    expect(rows()).toEqual([])
  })

  it('is registered by the Client entry without a reachable Worker, and leaves with it', async () => {
    const { runtime, rows } = await bench([ENTRY_ID])
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 503 }))))
    vi.spyOn(runtime.ctx.logger, 'warn').mockImplementation(() => undefined)
    const fiber = runtime.ctx.plugin({ inject: [...clientInject], apply: applyClient })
    await fiber.await()
    expect(runtime.ctx.get('inspector')).toBeUndefined()
    await vi.waitFor(() => { expect(rows()).toEqual([ROW_KEY]) })
    await fiber.dispose()
    expect(rows()).toEqual([])
  })
})
