// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import { SettingsDescribeMirror } from '@deepseek-ai/dsh-client-ui-settings/src/client/settings-mirror.ts'
import {
  PermissionConfirmationHost,
  type PermissionConfirmationContentOwnerProps,
  type PermissionConfirmationHostProps,
} from '../src/client/PermissionConfirmationHost.tsx'
import { PermissionConfirmationController } from '../src/client/confirmation.ts'
import { accessEn } from '../src/client/locales.ts'
import {
  createPermissionModeRegistry,
  resolveModeConfirmation,
  resolveModePresentation,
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

describe('PermissionModeRegistry', () => {
  it('registers, resolves, rejects duplicate ids, and removes on dispose idempotently', () => {
    const registry = createPermissionModeRegistry()
    const dispose = registry.register('auto', () => ({
      label: 'Auto',
      badge: 'EXP',
      description: 'Model reviewed',
      confirmation: {
        title: 'Enable Auto?',
        description: 'No sandbox.',
        confirmLabel: 'Enable Auto',
      },
    }))
    expect(registry.resolve('auto')?.label).toBe('Auto')
    expect(() => registry.register('auto', () => ({ label: 'Dup' }))).toThrow(/already registered/)
    expect(resolveModePresentation(registry.store.getSnapshot(), { value: 'auto', name: 'auto' })).toMatchObject({
      label: 'Auto',
      badge: 'EXP',
    })
    expect(resolveModePresentation(registry.store.getSnapshot(), { value: 'custom-mode', name: 'custom-mode' }))
      .toEqual({ label: 'Custom Mode' })
    expect(resolveModeConfirmation(registry.store.getSnapshot(), 'auto', 'default')?.title).toBe('Enable Auto?')
    expect(resolveModeConfirmation(registry.store.getSnapshot(), 'missing', 'session')).toBeUndefined()

    dispose()
    dispose()
    expect(registry.resolve('auto')).toBeUndefined()
  })
})

describe('PermissionConfirmationController and PermissionConfirmationHost', () => {
  it('renders the middle-content slot, gates confirm, persists skipConfirmations, and skips future prompts', async () => {
    const mutate = vi.fn((_ns: string, ops: { value: string[] }[]) =>
      Promise.resolve({ ok: true as const, value: permissionView(ops[0]!.value, 2) }))
    const ctx = {
      remote: {
        settings: {
          describe: () => Promise.resolve({
            ok: true as const,
            value: { writable: true, hasDocument: true, namespaces: [permissionView(['other', 42, ''])] },
          }),
          mutate,
        },
      },
    } as never
    const mirror = new SettingsDescribeMirror(ctx)
    await mirror.ensure()
    const registry = createPermissionModeRegistry()
    registry.register('auto', () => ({
      label: 'Auto',
      confirmation: {
        title: 'Enable Auto?',
        description: 'Runs without a sandbox.',
        confirmLabel: 'Enable Auto',
      },
    }))
    const controller = new PermissionConfirmationController(mirror, ctx, registry)

    let receivedOwner: PermissionConfirmationContentOwnerProps | undefined
    const hostProps = {
      usePendingConfirmation: bindSnapshotSelector(controller.pending),
      usePermissionModes: bindSnapshotSelector(registry.store),
      usePermissionSkip: bindSnapshotSelector(controller.skipObservable),
      renderSlot: (_name: string, owner: PermissionConfirmationContentOwnerProps, opts: { entryKey: string }) => {
        receivedOwner = owner
        return (
          <div data-testid={`slot-${opts.entryKey}`}>
            <span>Review model: Same as conversation</span>
            <button type="button" onClick={owner.dismiss}>Open settings</button>
          </div>
        )
      },
      confirm: (remember: boolean) => { controller.confirm(remember) },
      cancel: () => { controller.cancel() },
      t,
    } as never as PermissionConfirmationHostProps
    render(<PermissionConfirmationHost {...hostProps} />)

    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    let opened = false
    act(() => { opened = controller.request({ preset: 'auto', target: 'session', onConfirm, onCancel }) })
    expect(opened).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Enable Auto?' })).toBeDefined()
    expect(screen.getByTestId('slot-auto').textContent).toContain('Review model: Same as conversation')
    expect(receivedOwner?.preset).toBe('auto')
    expect(receivedOwner?.target).toBe('session')

    // Auxiliary action inside the middle slot dismisses the dialog without switching.
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }))
    expect(onCancel).toHaveBeenCalledOnce()
    expect(onConfirm).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()

    // Reopen, check both consent + don't remind me, and confirm.
    act(() => { opened = controller.request({ preset: 'auto', target: 'session', onConfirm, onCancel }) })
    expect(opened).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'I understand the risks and want to continue' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Don’t remind me next time' }))
    fireEvent.click(screen.getByRole('button', { name: 'Enable Auto' }))

    expect(onConfirm).toHaveBeenCalledOnce()
    expect(onConfirm).toHaveBeenCalledWith(true)
    expect(mutate).toHaveBeenCalledWith(
      'permission',
      [{ op: 'set', path: ['skipConfirmations'], value: ['other', 'auto'] }],
      1,
    )
    await vi.waitFor(() => { expect(controller.isSkipped('auto')).toBe(true) })

    // Next request skips the modal and calls onConfirm immediately.
    expect(controller.request({ preset: 'auto', target: 'session', onConfirm })).toBe(false)
    expect(onConfirm).toHaveBeenCalledTimes(2)
    expect(onConfirm).toHaveBeenLastCalledWith(false)
    expect(screen.queryByRole('dialog')).toBeNull()

    controller.dispose()
  })

  it('clears a pending confirmation when its mode unregisters and defers skip writes when persistSkipInConfirm is true', async () => {
    const mutate = vi.fn(() => Promise.resolve({ ok: true as const, value: permissionView(['auto'], 2) }))
    const ctx = {
      remote: {
        settings: {
          describe: () => Promise.resolve({
            ok: true as const,
            value: { writable: true, hasDocument: true, namespaces: [permissionView([])] },
          }),
          mutate,
        },
      },
    } as never
    const mirror = new SettingsDescribeMirror(ctx)
    await mirror.ensure()
    const registry = createPermissionModeRegistry()
    const unregisterAuto = registry.register('auto', () => ({
      label: 'Auto',
      confirmation: {
        title: 'Enable Auto?',
        description: 'Runs without a sandbox.',
        confirmLabel: 'Enable Auto',
      },
    }))
    const controller = new PermissionConfirmationController(mirror, ctx, registry)

    // Unregistering the mode clears its open pending confirmation and runs onCancel.
    const onCancel = vi.fn()
    expect(controller.request({ preset: 'auto', target: 'session', onConfirm: vi.fn(), onCancel })).toBe(true)
    expect(controller.pending.getSnapshot()?.preset).toBe('auto')
    unregisterAuto()
    expect(controller.pending.getSnapshot()).toBeNull()
    expect(onCancel).toHaveBeenCalledOnce()

    // Re-register and confirm with persistSkipInConfirm: controller delegates skip persistence to onConfirm.
    registry.register('auto', () => ({
      label: 'Auto',
      confirmation: {
        title: 'Enable Auto?',
        description: 'Runs without a sandbox.',
        confirmLabel: 'Enable Auto',
      },
    }))
    const onConfirm = vi.fn()
    expect(controller.request({
      preset: 'auto',
      target: 'default',
      onConfirm,
      persistSkipInConfirm: true,
    })).toBe(true)
    controller.confirm(true)
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(true)
    expect(mutate).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('hides remember when read-only or allowSkip is false and absorbs persistSkip failures', async () => {
    const mutate = vi.fn(() => Promise.reject(new Error('network down')))
    const ctx = {
      remote: {
        settings: {
          describe: () => Promise.resolve({
            ok: true as const,
            value: { writable: true, hasDocument: true, namespaces: [permissionView(null)] },
          }),
          mutate,
        },
      },
    } as never
    const mirror = new SettingsDescribeMirror(ctx)
    await mirror.ensure()
    const registry = createPermissionModeRegistry()
    registry.register('strict', () => ({
      label: 'Strict',
      confirmation: {
        title: 'Strict?',
        description: 'Always confirm.',
        confirmLabel: 'Enable Strict',
        allowSkip: false,
      },
    }))
    const controller = new PermissionConfirmationController(mirror, ctx, registry)
    // Calling confirm/cancel when idle is a no-op.
    controller.confirm(true)
    controller.cancel()
    await controller.persistSkip('strict')
    expect(mutate).toHaveBeenCalledOnce()
    // Absent namespace or read-only skips persistence cleanly.
    const emptyCtx = {
      remote: {
        settings: {
          describe: () => Promise.resolve({ ok: true as const, value: { writable: false, hasDocument: false, namespaces: [] } }),
          mutate: vi.fn(),
        },
      },
    } as never
    const emptyMirror = new SettingsDescribeMirror(emptyCtx)
    await emptyMirror.ensure()
    const readonlyController = new PermissionConfirmationController(emptyMirror, emptyCtx, registry)
    await readonlyController.persistSkip('strict')
    expect(readonlyController.skipState.getSnapshot()).toEqual({ skipped: new Set(), writable: false })

    // allowSkip: false hides the remember checkbox even when writable.
    const hostProps = {
      usePendingConfirmation: bindSnapshotSelector(controller.pending),
      usePermissionModes: bindSnapshotSelector(registry.store),
      usePermissionSkip: bindSnapshotSelector(createSnapshotStore({ skipped: new Set<string>(), writable: true })),
      renderSlot: () => null,
      confirm: (remember: boolean) => { controller.confirm(remember) },
      cancel: () => { controller.cancel() },
      t,
    } as never as PermissionConfirmationHostProps
    render(<PermissionConfirmationHost {...hostProps} />)
    const onConfirm = vi.fn()
    act(() => { controller.request({ preset: 'strict', target: 'session', onConfirm }) })
    expect(screen.queryByRole('checkbox', { name: 'Don’t remind me next time' })).toBeNull()
    act(() => { controller.clearIf(item => item.preset === 'strict') })
    expect(screen.queryByRole('dialog')).toBeNull()
    controller.dispose()
    readonlyController.dispose()
    // persistSkip after dispose is a no-op.
    await controller.persistSkip('strict')
  })

  it('handles duplicate skipConfirmations, refused writes, and non-object view values safely', async () => {
    const mutate = vi.fn(() => Promise.resolve({ ok: false as const, error: { code: 'settings/conflict', message: 'stale' } }))
    const ctx = {
      remote: {
        settings: {
          describe: () => Promise.resolve({
            ok: true as const,
            value: {
              writable: true,
              hasDocument: true,
              namespaces: [{ ...permissionView(['auto']), value: null }],
            },
          }),
          mutate,
        },
      },
    } as never
    const mirror = new SettingsDescribeMirror(ctx)
    await mirror.ensure()
    const registry = createPermissionModeRegistry()
    const controller = new PermissionConfirmationController(mirror, ctx, registry)
    expect(controller.isSkipped('auto')).toBe(false)
    await controller.persistSkip('auto')
    expect(mutate).toHaveBeenCalledOnce()
    controller.dispose()

    const dupMutate = vi.fn()
    const dupCtx = {
      remote: {
        settings: {
          describe: () => Promise.resolve({
            ok: true as const,
            value: { writable: true, hasDocument: true, namespaces: [permissionView(['auto'])] },
          }),
          mutate: dupMutate,
        },
      },
    } as never
    const dupMirror = new SettingsDescribeMirror(dupCtx)
    await dupMirror.ensure()
    const dupController = new PermissionConfirmationController(dupMirror, dupCtx, registry)
    await dupController.persistSkip('auto')
    expect(dupMutate).not.toHaveBeenCalled()
    dupController.dispose()
  })
})
