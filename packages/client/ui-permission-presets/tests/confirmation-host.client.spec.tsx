// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId, SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import type { ConnectionGeneration } from '@deepseek-ai/dsh-client-connection/client'
import type { PresetOption } from '@deepseek-ai/dsh-permission-presets/client'
import { SettingsDescribeMirror } from '@deepseek-ai/dsh-client-ui-settings/src/client/settings-mirror.ts'
import {
  PermissionConfirmationHost,
  type PermissionConfirmationContentOwnerProps,
  type PermissionConfirmationHostProps,
} from '../src/client/PermissionConfirmationHost.tsx'
import type { PermissionCatalogState } from '../src/client/catalog.ts'
import { PermissionConfirmationController, type PermissionSwitch } from '../src/client/confirmation.ts'
import { accessEn } from '../src/client/locales.ts'
import {
  createPermissionModeRegistry,
  isModeSelectable,
  resolveModeConfirmation,
  resolveModePresentation,
  type PermissionModeRegistry,
} from '../src/client/registry.ts'

afterEach(cleanup)

const t: PermissionConfirmationHostProps['t'] = makeTranslate(accessEn)

function permissionView(skipConfirmations: SettingsNamespaceView['value'] | undefined, revision = 1): SettingsNamespaceView {
  return {
    ns: 'permission',
    schema: { uid: 1, refs: { 1: { type: 'object', dict: {} } } },
    value: { defaultPreset: 'workspace-write', ...(skipConfirmations === undefined ? {} : { skipConfirmations }) },
    base: { defaultPreset: 'workspace-write', skipConfirmations: [] },
    autoGenerate: true,
    applies: 'live',
    secrets: [],
    revision,
  }
}

const AUTO: PresetOption = { value: 'auto', name: 'auto', requiresConfirmation: true }
const STRICT: PresetOption = { value: 'strict', name: 'strict' }
const PLAIN: PresetOption = { value: 'workspace-write', name: 'workspace-write' }
const SESSION = 's1' as SessionId
const DECLINED = { confirmed: false, remember: false }
const CONFIRMED = { confirmed: true, remember: false }
const AUTO_CONFIRMATION = { title: 'Enable Auto?', description: 'Runs without a sandbox.', confirmLabel: 'Enable Auto' }

function session(preset: string, sessionId = SESSION): PermissionSwitch {
  return { preset, target: 'session', sessionId }
}

function registerAuto(registry: PermissionModeRegistry): () => void {
  return registry.register('auto', () => ({ label: 'Auto', confirmation: AUTO_CONFIRMATION }))
}

function generationOf(id: number): ConnectionGeneration {
  return { id, host: { home: `/host-${String(id)}` } }
}

/** A controller over a settings mirror, a catalog of `options`, and an empty mode registry. */
async function bench(input: {
  skipConfirmations?: SettingsNamespaceView['value']
  writable?: boolean
  options?: PresetOption[]
  mutate?: (ns: string, ops: { value: string[] }[], revision: number) => Promise<unknown>
} = {}) {
  const mutate = vi.fn(input.mutate ?? ((_ns: string, ops: { value: string[] }[]) =>
    Promise.resolve({ ok: true as const, value: permissionView(ops[0]!.value, 2) })))
  const generation = createSnapshotStore<ConnectionGeneration | undefined>(generationOf(1))
  let describeFails = false
  const ctx = {
    get: (name: string) => (name === 'connection' ? { generation } : undefined),
    remote: {
      settings: {
        describe: () => describeFails
          ? Promise.resolve({ ok: false as const, error: { code: 'unavailable', message: 'host unreachable' } })
          : Promise.resolve({
            ok: true as const,
            value: { writable: input.writable ?? true, hasDocument: true, namespaces: [permissionView(input.skipConfirmations ?? [])] },
          }),
        mutate,
      },
    },
  } as never
  const mirror = new SettingsDescribeMirror(ctx)
  await mirror.ensure()
  const registry = createPermissionModeRegistry()
  const options = input.options ?? [PLAIN, AUTO, STRICT]
  const catalog = createSnapshotStore<PermissionCatalogState>({
    value: { options: [...options], defaultOptions: [...options], defaultPreset: 'workspace-write' },
  })
  const controller = new PermissionConfirmationController(mirror, ctx, registry, catalog)
  return {
    controller, registry, catalog, mutate, mirror, generation,
    setDescribeFails: (failing: boolean) => { describeFails = failing },
  }
}

function mountHost(
  { controller, registry }: Pick<Awaited<ReturnType<typeof bench>>, 'controller' | 'registry'>,
  renderSlot: (owner: PermissionConfirmationContentOwnerProps, entryKey: string) => unknown = () => null,
) {
  const hostProps = {
    usePendingConfirmation: bindSnapshotSelector(controller.pending),
    usePermissionModes: bindSnapshotSelector(registry.store),
    usePermissionSkip: bindSnapshotSelector(controller.skipState),
    renderSlot: (_name: string, owner: PermissionConfirmationContentOwnerProps, opts: { entryKey: string }) =>
      renderSlot(owner, opts.entryKey),
    confirm: (remember: boolean) => { controller.confirm(remember) },
    cancel: () => { controller.cancel() },
    t,
  } as never as PermissionConfirmationHostProps
  return render(<PermissionConfirmationHost {...hostProps} />)
}

describe('PermissionModeRegistry', () => {
  it('merges registered fields over the Host option, rejects duplicate ids, and removes on dispose idempotently', () => {
    const registry = createPermissionModeRegistry()
    const dispose = registry.register('auto', option => ({
      label: `Auto (${option.name})`,
      badge: 'EXP',
      confirmation: AUTO_CONFIRMATION,
    }))
    expect(() => registry.register('auto', () => ({ label: 'Dup' }))).toThrow(/already registered/)
    const modes = registry.store.getSnapshot()
    expect(resolveModePresentation(modes, { ...AUTO, description: 'From the Host' })).toMatchObject({
      label: 'Auto (auto)',
      badge: 'EXP',
      description: 'From the Host',
    })
    expect(resolveModePresentation(modes, { value: 'custom-mode', name: 'custom-mode' })).toEqual({ label: 'Custom Mode' })
    expect(resolveModeConfirmation(modes, AUTO, 'default')?.title).toBe('Enable Auto?')
    expect(resolveModeConfirmation(modes, STRICT, 'session')).toBeUndefined()

    dispose()
    dispose()
    expect(registry.store.getSnapshot().has('auto')).toBe(false)
  })

  it('offers a mode whose Host requires a confirmation only while a registration supplies the warning', () => {
    const registry = createPermissionModeRegistry()
    expect(isModeSelectable(registry.store.getSnapshot(), AUTO, 'session')).toBe(false)
    expect(isModeSelectable(registry.store.getSnapshot(), AUTO, 'default')).toBe(false)
    expect(isModeSelectable(registry.store.getSnapshot(), PLAIN, 'session')).toBe(true)
    registry.register('auto', () => ({ confirmation: AUTO_CONFIRMATION }))
    expect(isModeSelectable(registry.store.getSnapshot(), AUTO, 'session')).toBe(true)
    expect(isModeSelectable(registry.store.getSnapshot(), AUTO, 'default')).toBe(true)
  })
})

describe('PermissionConfirmationController and PermissionConfirmationHost', () => {
  it('renders the middle-content slot, gates confirm, and reports the opt-out to the asking surface', async () => {
    const b = await bench({ skipConfirmations: ['other', 42, ''] })
    registerAuto(b.registry)
    let receivedOwner: PermissionConfirmationContentOwnerProps | undefined
    mountHost(b, (owner, entryKey) => {
      receivedOwner = owner
      return (
        <div data-testid={`slot-${entryKey}`}>
          <span>Review model: Same as conversation</span>
          <button type="button" onClick={owner.dismiss}>Open settings</button>
        </div>
      )
    })

    let first!: ReturnType<typeof b.controller.ask>
    act(() => { first = b.controller.ask(session('auto')) })
    expect(screen.getByRole('dialog', { name: 'Enable Auto?' })).toBeDefined()
    expect(screen.getByTestId('slot-auto').textContent).toContain('Review model: Same as conversation')
    expect(receivedOwner?.preset).toBe('auto')
    expect(receivedOwner?.target).toBe('session')

    // An action inside the middle slot dismisses the dialog without switching.
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }))
    expect(await first).toEqual(DECLINED)
    expect(screen.queryByRole('dialog')).toBeNull()

    let second!: ReturnType<typeof b.controller.ask>
    act(() => { second = b.controller.ask(session('auto')) })
    fireEvent.click(screen.getByRole('checkbox', { name: 'I understand the risks and want to continue' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Don’t remind me next time' }))
    fireEvent.click(screen.getByRole('button', { name: 'Enable Auto' }))
    expect(await second).toEqual({ confirmed: true, remember: true })
    // The asking surface saves the opt-out; the controller writes nothing on its own.
    expect(b.mutate).not.toHaveBeenCalled()

    await b.controller.persistSkip('auto')
    expect(b.mutate).toHaveBeenCalledWith(
      'permission',
      [{ op: 'set', path: ['skipConfirmations'], value: ['other', 'auto'] }],
      1,
    )
    expect(b.controller.skipState.getSnapshot().skipped.has('auto')).toBe(true)
    expect(await b.controller.ask(session('auto'))).toEqual(CONFIRMED)
    expect(screen.queryByRole('dialog')).toBeNull()
    b.controller.dispose()
  })

  it('declines a mode whose Host requires a confirmation while no registration supplies the warning', async () => {
    const b = await bench()
    expect(await b.controller.ask(session('auto'))).toEqual(DECLINED)
    expect(await b.controller.ask({ preset: 'auto', target: 'default' })).toEqual(DECLINED)
    expect(b.controller.pending.getSnapshot()).toBeNull()
    // A mode without the Host mark and without a registration needs no acknowledgement.
    expect(await b.controller.ask(session('workspace-write'))).toEqual(CONFIRMED)
    // A preset the catalog does not offer is never confirmed.
    expect(await b.controller.ask(session('missing'))).toEqual(DECLINED)

    registerAuto(b.registry)
    const asked = b.controller.ask({ preset: 'auto', target: 'default' })
    expect(b.controller.pending.getSnapshot()).toEqual({ request: { preset: 'auto', target: 'default' }, option: AUTO })
    b.controller.confirm(false)
    expect(await asked).toEqual(CONFIRMED)
    b.controller.dispose()
  })

  it('declines the open dialog when its mode unregisters, its preset leaves the catalog, or the catalog is lost', async () => {
    const b = await bench()
    const unregister = registerAuto(b.registry)
    const unregistered = b.controller.ask(session('auto'))
    unregister()
    expect(await unregistered).toEqual(DECLINED)
    expect(b.controller.pending.getSnapshot()).toBeNull()

    registerAuto(b.registry)
    const removed = b.controller.ask(session('auto'))
    b.catalog.set({ value: { options: [PLAIN], defaultOptions: [PLAIN], defaultPreset: 'workspace-write' } })
    expect(await removed).toEqual(DECLINED)

    b.catalog.set({ value: { options: [PLAIN, AUTO], defaultOptions: [PLAIN, AUTO], defaultPreset: 'workspace-write' } })
    const lost = b.controller.ask(session('auto'))
    // An unrelated catalog publication keeps the dialog.
    b.catalog.set({ value: { options: [AUTO], defaultOptions: [AUTO], defaultPreset: 'auto' } })
    expect(b.controller.pending.getSnapshot()).not.toBeNull()
    b.catalog.set({ value: null })
    expect(await lost).toEqual(DECLINED)
    expect(await b.controller.ask(session('auto'))).toEqual(DECLINED)
    b.controller.dispose()
  })

  it('declines the earlier request when replaced, cancelled for a matching switch, aborted, or disposed', async () => {
    const b = await bench()
    registerAuto(b.registry)
    const replaced = b.controller.ask(session('auto'))
    const replacement = b.controller.ask(session('auto', 's2' as SessionId))
    expect(await replaced).toEqual(DECLINED)

    // A cancellation scoped to another Session leaves the dialog open.
    b.controller.cancel(request => request.target === 'session' && request.sessionId === SESSION)
    expect(b.controller.pending.getSnapshot()?.request).toEqual(session('auto', 's2' as SessionId))
    b.controller.cancel(request => request.target === 'session' && request.sessionId === 's2')
    expect(await replacement).toEqual(DECLINED)

    const abort = new AbortController()
    const aborted = b.controller.ask(session('auto'), abort.signal)
    abort.abort()
    expect(await aborted).toEqual(DECLINED)
    expect(b.controller.pending.getSnapshot()).toBeNull()
    expect(await b.controller.ask(session('auto'), abort.signal)).toEqual(DECLINED)
    // The abort of a settled request does not decline a later dialog.
    const settled = new AbortController()
    const confirmed = b.controller.ask(session('auto'), settled.signal)
    b.controller.confirm(false)
    expect(await confirmed).toEqual(CONFIRMED)
    const later = b.controller.ask(session('auto'))
    settled.abort()
    expect(b.controller.pending.getSnapshot()).not.toBeNull()

    b.controller.dispose()
    expect(await later).toEqual(DECLINED)
    // A disposed controller approves nothing, including a mode that needs no acknowledgement.
    expect(await b.controller.ask(session('workspace-write'))).toEqual(DECLINED)
    await b.controller.persistSkip('auto')
    expect(b.mutate).not.toHaveBeenCalled()
  })

  it('hides remember when read-only or allowSkip is false and absorbs persistSkip failures', async () => {
    const b = await bench({ skipConfirmations: ['strict'], mutate: () => Promise.reject(new Error('network down')) })
    b.registry.register('strict', () => ({
      confirmation: { title: 'Strict?', description: 'Always confirm.', confirmLabel: 'Enable Strict', allowSkip: false },
    }))
    registerAuto(b.registry)
    // Calling confirm/cancel when idle is a no-op.
    b.controller.confirm(true)
    b.controller.cancel()
    await b.controller.persistSkip('auto')
    expect(b.mutate).toHaveBeenCalledOnce()

    mountHost(b)
    // allowSkip: false ignores a saved opt-out and offers no new one.
    let strict!: ReturnType<typeof b.controller.ask>
    act(() => { strict = b.controller.ask(session('strict')) })
    expect(screen.getByRole('dialog', { name: 'Strict?' })).toBeDefined()
    expect(screen.queryByRole('checkbox', { name: 'Don’t remind me next time' })).toBeNull()
    act(() => { b.controller.cancel() })
    expect(await strict).toEqual(DECLINED)
    expect(screen.queryByRole('dialog')).toBeNull()
    b.controller.dispose()
    cleanup()

    const readOnly = await bench({ writable: false })
    registerAuto(readOnly.registry)
    expect(readOnly.controller.skipState.getSnapshot()).toEqual({ skipped: new Set(), writable: false })
    await readOnly.controller.persistSkip('auto')
    expect(readOnly.mutate).not.toHaveBeenCalled()
    mountHost(readOnly)
    act(() => { void readOnly.controller.ask(session('auto')) })
    expect(screen.getByRole('dialog', { name: 'Enable Auto?' })).toBeDefined()
    expect(screen.queryByRole('checkbox', { name: 'Don’t remind me next time' })).toBeNull()
    readOnly.controller.dispose()
  })

  it('handles duplicate skipConfirmations, refused writes, and non-object view values safely', async () => {
    const refused = await bench({
      skipConfirmations: null,
      mutate: () => Promise.resolve({ ok: false as const, error: { code: 'settings/conflict', message: 'stale' } }),
    })
    expect(refused.controller.skipState.getSnapshot().skipped.has('auto')).toBe(false)
    await refused.controller.persistSkip('auto')
    expect(refused.mutate).toHaveBeenCalledOnce()
    expect(refused.controller.skipState.getSnapshot().skipped.has('auto')).toBe(false)
    refused.controller.dispose()

    const duplicate = await bench({ skipConfirmations: ['auto'] })
    await duplicate.controller.persistSkip('auto')
    expect(duplicate.mutate).not.toHaveBeenCalled()
    duplicate.controller.dispose()
  })

  it('drops the mirrored opt-out when the connection generation changes or a settings refresh fails', async () => {
    const b = await bench({ skipConfirmations: ['auto'] })
    registerAuto(b.registry)
    expect(b.controller.skipState.getSnapshot().skipped.has('auto')).toBe(true)
    expect(await b.controller.ask(session('auto'))).toEqual(CONFIRMED)

    b.generation.set(generationOf(2))
    expect(b.controller.skipState.getSnapshot()).toEqual({ skipped: new Set(), writable: false })
    const replaced = b.controller.ask(session('auto'))
    expect(b.controller.pending.getSnapshot()).not.toBeNull()
    b.controller.confirm(false)
    expect(await replaced).toEqual(CONFIRMED)
    b.controller.dispose()

    const failed = await bench({ skipConfirmations: ['auto'] })
    registerAuto(failed.registry)
    failed.setDescribeFails(true)
    await failed.mirror.load()
    expect(failed.mirror.getSnapshot().error).not.toBeNull()
    expect(failed.controller.skipState.getSnapshot()).toEqual({ skipped: new Set(), writable: false })
    await failed.controller.persistSkip('auto')
    expect(failed.mutate).not.toHaveBeenCalled()
    const asked = failed.controller.ask(session('auto'))
    expect(failed.controller.pending.getSnapshot()).not.toBeNull()
    failed.controller.cancel()
    expect(await asked).toEqual(DECLINED)
    failed.controller.dispose()
  })

  it('starts a replacement dialog with unchecked boxes', async () => {
    const b = await bench()
    registerAuto(b.registry)
    mountHost(b)
    let first!: ReturnType<typeof b.controller.ask>
    act(() => { first = b.controller.ask(session('auto')) })
    const acknowledge = screen.getByRole('checkbox', { name: 'I understand the risks and want to continue' }) as HTMLInputElement
    fireEvent.click(acknowledge)
    expect(acknowledge.checked).toBe(true)

    let second!: ReturnType<typeof b.controller.ask>
    act(() => { second = b.controller.ask(session('auto', 's2' as SessionId)) })
    expect(await first).toEqual(DECLINED)
    const replacement = screen.getByRole('checkbox', { name: 'I understand the risks and want to continue' }) as HTMLInputElement
    expect(replacement.checked).toBe(false)
    b.controller.cancel()
    expect(await second).toEqual(DECLINED)
    b.controller.dispose()
  })
})
