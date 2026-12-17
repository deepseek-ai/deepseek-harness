// @vitest-environment jsdom
/** Creation overlays reuse the server form while keeping failed drafts available for retry. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { AddServerDialog, type AddServerDialogProps } from '../src/client/AddServerDialog.tsx'
import type { CustomServersState } from '../src/client/custom-servers-store.ts'
import { en, type ConnectorsLocaleKey } from '../src/client/locales.ts'

afterEach(cleanup)

const t = ((key: ConnectorsLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as AddServerDialogProps['t']

it('opens only for creation, retains a refused draft, and reports the created name after a successful save', async () => {
  const adding = createSnapshotStore(false)
  const servers = createSnapshotStore<CustomServersState>({ status: 'ready', revision: 'r1', servers: [],
    saving: false, failure: undefined, probes: {}, pendingEnable: null })
  const actions = { save: vi.fn(async () => false), closeAdd: vi.fn(), added: vi.fn(), retry: vi.fn(), dismissFailure: vi.fn() }
  const view = render(<AddServerDialog {...{ t, ...actions, useAddServer: bindSnapshotSelector(adding),
    useCustomServers: bindSnapshotSelector(servers) } as AddServerDialogProps} />)
  expect(view.container.innerHTML).toBe('')
  act(() => { adding.set(true) })
  const dialog = screen.getByRole('dialog', { name: en['form.addTitle'] })
  expect(within(dialog).queryByRole('heading', { level: 3 })).toBeNull()
  expect(within(dialog).queryByRole('button', { name: en['custom.remove'] })).toBeNull()
  const name = within(dialog).getByRole('textbox', { name: en['form.name'] })
  const url = within(dialog).getByRole('textbox', { name: en['form.url'] })
  fireEvent.change(name, { target: { value: 'notes' } })
  fireEvent.change(url, { target: { value: 'https://notes.example/mcp' } })
  const save = within(dialog).getByRole('button', { name: en['form.save'] })
  await act(async () => { fireEvent.click(save) })
  expect(actions.added).not.toHaveBeenCalled()
  act(() => { servers.set({ ...servers.getSnapshot(), failure: { kind: 'refused', message: 'Read-only profile', seq: 1 } }) })
  expect(within(dialog).getByRole('alert').textContent).toContain('Read-only profile')
  expect(within(dialog).getByRole('textbox', { name: en['form.name'] })).toBe(name)
  expect(url).toHaveProperty('value', 'https://notes.example/mcp')
  act(() => {
    servers.set({
      ...servers.getSnapshot(),
      status: 'error',
      failure: { kind: 'conflict', message: 'Conflict', seq: 2 },
      servers: [{ id: 'mcp-server-existing', name: 'existing', state: 'on', inherited: false, raw: { transport: 'streamable-http', url: 'https://existing.example/mcp' } }],
    })
  })
  const alerts = within(dialog).getAllByRole('alert')
  expect(alerts.map(node => node.textContent).join(' ')).toContain(en['custom.loadFailed'])
  expect(alerts.map(node => node.textContent).join(' ')).toContain(en['custom.conflict'])
  fireEvent.click(within(dialog).getByRole('button', { name: en.retry }))
  expect(actions.retry).toHaveBeenCalledOnce()
  act(() => { servers.set({ ...servers.getSnapshot(), status: 'ready', failure: undefined }) })
  actions.save.mockResolvedValueOnce(true)
  await act(async () => { fireEvent.click(save) })
  expect(actions.save).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'notes', url: 'https://notes.example/mcp' }))
  expect(actions.added).toHaveBeenCalledExactlyOnceWith('notes')
  fireEvent.click(within(dialog).getAllByRole('button', { name: en.close })[0]!)
  expect(actions.closeAdd).toHaveBeenCalledOnce()
  act(() => { servers.set({ ...servers.getSnapshot(), status: 'unavailable' }) })
  expect(screen.queryByRole('dialog')).toBeNull()
})
