// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PluginDetailShellProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { ConnectorDetail, type ConnectorDetailProps } from '../src/client/ConnectorDetail.tsx'
import type { ConnectorsState } from '../src/client/connectors-store.ts'
import type { CustomServersOwnerProps } from '../src/client/CustomServersSection.tsx'
import { en, type ConnectorsLocaleKey } from '../src/client/locales.ts'

afterEach(cleanup)

function translator(dictionary: Record<ConnectorsLocaleKey, string>): ConnectorDetailProps['t'] {
  return ((key: ConnectorsLocaleKey, params?: Record<string, string>): string =>
    Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), dictionary[key])) as ConnectorDetailProps['t']
}

type DetailState = Pick<ConnectorsState, 'status' | 'connectors'> & Partial<ConnectorsState>

function renderDetail(entryId: string, state: DetailState, version: string | undefined, language = 'en') {
  const full = (next: DetailState): ConnectorsState => ({ busy: [], failed: null, ...next })
  const store = createSnapshotStore<ConnectorsState>(full(state))
  const locale = createSnapshotStore({ active: language })
  const renderSlot = vi.fn((_name: string, owner: CustomServersOwnerProps) => (
    <div data-custom-servers-slot={owner.view.kind} data-server-id={owner.view.kind === 'server' ? owner.view.id : ''} />
  ))
  const renderFactorySlot = vi.fn((name: string, input: PluginDetailShellProps) => {
    expect(name).toBe('plugins.detail.shell')
    return (
      <div data-shell-factory="">
        {input.notice !== undefined && (
          <p role="alert">
            {input.notice.message}
            {input.notice.actionLabel !== undefined && (
              <button type="button" onClick={input.notice.onAction}>{input.notice.actionLabel}</button>
            )}
          </p>
        )}
        <h3>{input.title}</h3>
        {input.statusTag === undefined ? null : <span>{input.statusTag}</span>}
        {input.description === undefined ? null : <p>{input.description}</p>}
        {input.primaryAction === undefined ? null : (
          <button
            type="button"
            data-icon-kind={input.primaryAction.icon ?? ''}
            aria-label={input.primaryAction.ariaLabel}
            onClick={input.primaryAction.onClick}
          >
            {input.primaryAction.label}
          </button>
        )}
        {input.preview === undefined ? null : (
          <img src={input.preview.src} alt={input.preview.alt} />
        )}
        {input.facts !== undefined && (
          <section aria-label={input.facts.title}>
            <h4>{input.facts.title}</h4>
            <dl>
              {input.facts.items.map((item) => {
                const nameAttr = item.packageName ? '' : undefined
                return (
                  <div key={item.label}>
                    <dt>{item.label}</dt>
                    <dd>{item.mono ? <code data-plugin-name={nameAttr}>{item.value}</code> : item.value}</dd>
                  </div>
                )
              })}
            </dl>
          </section>
        )}
      </div>
    )
  })
  const actions = {
    ensure: vi.fn(),
    retry: vi.fn(),
    install: vi.fn(),
    openPackage: vi.fn(),
    selectEntry: vi.fn(),
    clearSelection: vi.fn(),
    setEnabled: vi.fn(),
    renderSlot,
    renderFactorySlot,
  }
  const props = {
    entryId,
    t: translator(en),
    version,
    ...actions,
    useConnectors: bindSnapshotSelector(store),
    useLocale: bindSnapshotSelector(locale),
  } as ConnectorDetailProps
  const view = render(<ConnectorDetail {...props} />)
  const set = (next: DetailState): void => { act(() => { store.set(full(next)) }) }
  const setLanguage = (active: string): void => { act(() => { locale.set({ active }) }) }
  return { actions, set, setLanguage, view }
}

it('renders an uninstalled official connector through the plugins.detail.shell factory with preview and install action', () => {
  const { actions } = renderDetail('official:linear', { status: 'ready', connectors: { '@deepseek-ai/dsh-linear': 'missing' } }, '1.2.3')
  expect(actions.ensure).toHaveBeenCalledOnce()
  expect(document.querySelector('[data-connector-detail="linear"]')).not.toBeNull()
  expect(screen.getByRole('heading', { name: en['linear.title'] })).toBeTruthy()
  expect(screen.getByText(en.notInstalled)).toBeTruthy()
  const preview = screen.getByRole('img', { name: 'Preview of Linear' })
  expect(preview.getAttribute('src')).toMatch(/previews\/linear\.svg/)
  expect(screen.queryByRole('region')).toBeNull()
  expect(screen.queryByText('1.2.3')).toBeNull()
  const installButton = screen.getByRole('button', { name: 'Install Linear' })
  expect(installButton.getAttribute('data-icon-kind')).toBe('install')
  fireEvent.click(installButton)
  expect(actions.install).toHaveBeenCalledExactlyOnceWith({ spec: '@deepseek-ai/dsh-linear@1.2.3', title: 'Linear', version: '1.2.3' })
})

it('shows a connector\'s Chinese preview in Chinese and its English preview in every other language', () => {
  const { setLanguage } = renderDetail('official:feishu', { status: 'ready', connectors: { '@deepseek-ai/dsh-feishu': 'missing' } }, '1.2.3', 'ja')
  const preview = screen.getByRole('img', { name: 'Preview of Feishu' })
  expect(preview.getAttribute('src')).toMatch(/previews\/feishu\.svg/)
  setLanguage('zh')
  expect(preview.getAttribute('src')).toMatch(/previews\/feishu\.zh\.svg/)
})

it('omits Install when no client release version is embedded', () => {
  renderDetail('official:linear', { status: 'ready', connectors: { '@deepseek-ai/dsh-linear': 'missing' } }, undefined)
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('region')).toBeNull()
  expect(screen.getByRole('img', { name: 'Preview of Linear' })).toBeTruthy()
})

it('reports a failed connector state read with a retry button until the state recovers', () => {
  const { actions, set } = renderDetail('official:feishu', { status: 'error', connectors: {} }, '1.2.3')
  expect(screen.getByRole('alert').textContent).toContain(en.loadFailed)
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  expect(actions.retry).toHaveBeenCalledOnce()
  set({ status: 'loading', connectors: {} })
  expect(screen.getByRole('alert').textContent).toContain(en.loadFailed)
  set({ status: 'ready', connectors: {} })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('delegates existing custom MCP server entries to connectors.custom', () => {
  const server = renderDetail('server:mcp-server-docs', { status: 'ready', connectors: {} }, '1.2.3')
  expect(server.actions.renderSlot).toHaveBeenCalledWith('connectors.custom', {
    view: { kind: 'server', id: 'mcp-server-docs' },
    clearSelection: server.actions.clearSelection,
  })
  expect(document.querySelector('[data-custom-servers-slot="server"]')?.getAttribute('data-server-id')).toBe('mcp-server-docs')
})

it('renders nothing for an unknown entry id', () => {
  const { view } = renderDetail('official:unknown', { status: 'ready', connectors: {} }, '1.2.3')
  expect(view.container.innerHTML).toBe('')
  cleanup()
  const other = renderDetail('other', { status: 'ready', connectors: {} }, '1.2.3')
  expect(other.view.container.innerHTML).toBe('')
})
