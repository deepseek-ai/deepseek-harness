// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import { PluginDetailShell } from '../src/client/PluginDetailShell.tsx'
import { en, type PluginManagerLocaleKey } from '../src/client/locales.ts'
import type { PluginDetailShellProps } from '../src/client/slot-contract.ts'

afterEach(cleanup)

type ShellProps = FactoryComponentPropsOf<'plugins.detail.shell'>

const t = ((key: PluginManagerLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as ShellProps['t']

function renderShell(input: PluginDetailShellProps) {
  const props = {
    ...input,
    t,
    renderFactorySlot: vi.fn(),
    useFactorySlot: vi.fn(),
  } as ShellProps
  return render(<PluginDetailShell {...props} />)
}

it('renders the hero, status tag, install action, 16:9 preview, notice, and facts block', () => {
  const onAction = vi.fn()
  const onClick = vi.fn()
  renderShell({
    iconSrc: '/assets/linear.svg',
    title: 'Linear',
    statusTag: 'Not installed',
    description: 'Track issues.',
    notice: { message: 'Failed to read state', actionLabel: 'Retry', onAction },
    primaryAction: { label: 'Install', ariaLabel: 'Install Linear', icon: 'install', onClick },
    preview: { src: '/assets/previews/linear.svg', alt: 'Preview of Linear' },
    facts: {
      title: 'Version information',
      items: [
        { label: 'Package name', value: '@deepseek-ai/dsh-linear', mono: true, packageName: true },
        { label: 'Channel', value: 'Official' },
        { label: 'Spec', value: 'npm', mono: true },
      ],
    },
  })

  expect(screen.getByRole('alert').textContent).toContain('Failed to read state')
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(onAction).toHaveBeenCalledOnce()

  expect(screen.getByRole('heading', { name: 'Linear' })).toBeTruthy()
  expect(screen.getByText('Not installed')).toBeTruthy()
  expect(screen.getByText('Track issues.')).toBeTruthy()

  const installButton = screen.getByRole('button', { name: 'Install Linear' })
  expect(installButton.querySelector('[data-icon="dsw-icon-package-add-outline-regular"]')).not.toBeNull()
  fireEvent.click(installButton)
  expect(onClick).toHaveBeenCalledOnce()

  const preview = screen.getByRole('img', { name: 'Preview of Linear' })
  expect(preview.getAttribute('width')).toBe('640')
  expect(preview.getAttribute('height')).toBe('360')
  fireEvent.load(preview)
  expect(preview.closest('[data-preview-loading]')).toBeNull()

  const region = screen.getByRole('region', { name: 'Version information' })
  expect(within(region).getByText('@deepseek-ai/dsh-linear').hasAttribute('data-plugin-name')).toBe(true)
  expect(within(region).getByText('Official').closest('code')).toBeNull()
  expect(within(region).getByText('npm').hasAttribute('data-plugin-name')).toBe(false)
})

it('renders minimal shell without optional sections and handles preview fallback and plain action', () => {
  const onClick = vi.fn()
  renderShell({
    title: 'Minimal',
    notice: { message: 'Read-only notice' },
    primaryAction: { label: 'Open', onClick },
    preview: { src: '/assets/previews/missing.svg' },
  })

  expect(screen.getByRole('alert').textContent).toBe('Read-only notice')
  expect(screen.getByRole('button', { name: 'Open' }).querySelector('[data-icon]')).toBeNull()
  const preview = screen.getByRole('img', { name: 'Preview of Minimal' })
  fireEvent.error(preview)
  const placeholder = screen.getByRole('status', { name: en.unifiedPreviewMissing })
  expect(placeholder.textContent).toBe('')
  expect(placeholder.querySelector('[data-icon="dsw-icon-warning-outline-regular"]')).not.toBeNull()
  expect(screen.queryByRole('region')).toBeNull()
})

it('omits the preview column when no preview is supplied', () => {
  const { container } = renderShell({ title: 'Plain' })
  expect(container.querySelector('[data-has-preview="false"]')).not.toBeNull()
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})
