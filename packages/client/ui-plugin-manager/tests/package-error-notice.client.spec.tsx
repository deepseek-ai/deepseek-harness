// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ManagementError } from '@deepseek-ai/dsh-api-remotes/client'
import { PackageErrorNotice } from '../src/client/PackageErrorNotice.tsx'
import { en, zh, type PluginManagerLocaleKey } from '../src/client/locales.ts'
import { managementText, type Translate } from '../src/client/presentation.ts'

afterEach(cleanup)

function translate(dictionary: Record<PluginManagerLocaleKey, string>): Translate {
  return ((key: PluginManagerLocaleKey, params?: Record<string, string>): string => Object.entries(params ?? {}).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, value), dictionary[key],
  )) as Translate
}

const incompatible: ManagementError = {
  code: 'incompatible-version',
  incompatible: [{ name: 'example', version: '1.0.0', runtimeVersion: '0.3.0', requirements: { 'engines.dsh': '^0.2.0' } }],
}

const cases: readonly [ManagementError, PluginManagerLocaleKey][] = [
  [incompatible, 'packageErrorVersion'],
  [{ code: 'operation-error', diagnostic: 'package.json: invalid JSON\n' + 'x'.repeat(4000) }, 'packageErrorRead'],
]

describe('package error notices', () => {
  for (const dictionary of [en, zh]) {
    it('shows a missing bundle declaration without a details control', () => {
      const { container } = render(<PackageErrorNotice error={{ code: 'not-bundle' }} t={translate(dictionary)} />)
      expect(screen.getByRole('status').textContent).toBe(dictionary.packageErrorBundle)
      expect(container.querySelector('details')).toBeNull()
      expect(container.querySelector('summary')).toBeNull()
      expect(screen.queryByText(dictionary.packageErrorShow)).toBeNull()
    })

    it.each([undefined, ['win32'], ['linux'], ['wsl'], ['freebsd'], ['win32', 'linux'], ['linux', 'freebsd', 'openbsd']])(
      'shows the complete platform restriction without a details control: %j', (platforms) => {
        const error: ManagementError = { code: 'unsupported-platform', ...(platforms === undefined ? {} : { platforms }) }
        const t = translate(dictionary)
        const { container } = render(<PackageErrorNotice error={error} t={t} />)
        expect(screen.getByRole('status').textContent).toBe(managementText(error, t))
        expect(container.querySelector('details')).toBeNull()
        expect(screen.queryByText(dictionary.packageErrorShow)).toBeNull()
      },
    )

    it.each([incompatible, { code: 'incompatible-version' } as const])('omits removal advice when uninstall is unavailable: %j', (error) => {
      const t = translate(dictionary)
      const { container } = render(<PackageErrorNotice error={error} t={t} canUninstall={false} />)
      fireEvent.click(container.querySelector('summary') as HTMLElement)
      const diagnostic = container.querySelector('p')?.textContent
      expect(diagnostic).toBe(managementText(error, t, false))
      expect(diagnostic).not.toContain(dictionary.reasonIncompatibleInstalled)
      expect(diagnostic).toContain(error === incompatible ? 'engines.dsh ^0.2.0' : dictionary.reasonIncompatibleVersionUnnamed)
      expect(managementText({ ...error, installing: true }, t, false)).toContain(dictionary.reasonIncompatibleInstall)
    })

    it.each(cases)('keeps the category visible and discloses the complete %j diagnostic', (error, key) => {
      const t = translate(dictionary)
      const { container } = render(<PackageErrorNotice error={error} t={t} />)
      expect(screen.getByRole('status').textContent).toBe(dictionary[key])
      const details = container.querySelector('details') as HTMLDetailsElement
      const summary = container.querySelector('summary') as HTMLElement
      expect(details.open).toBe(false)
      fireEvent.click(summary)
      expect(details.open).toBe(true)
      expect(details.querySelector('p')?.textContent).toBe(managementText(error, t))
      fireEvent.click(summary)
      expect(details.open).toBe(false)
    })
  }

  it('keeps an unclassified management refusal in its own words', () => {
    render(<PackageErrorNotice error={{ code: 'unknown-plugin' }} t={translate(en)} />)
    expect(screen.getByRole('status').textContent).toBe(en.reasonUnknownPlugin)
  })

  it('starts another package collapsed and keeps its selected language', () => {
    const { container, rerender } = render(<PackageErrorNotice key="first" error={incompatible} t={translate(en)} />)
    fireEvent.click(container.querySelector('summary') as HTMLElement)
    expect(container.querySelector('details')?.open).toBe(true)
    rerender(<PackageErrorNotice key="second" error={incompatible} t={translate(zh)} />)
    expect(container.querySelector('details')?.open).toBe(false)
    expect(screen.getByRole('status').textContent).toBe(zh.packageErrorVersion)
  })
})
