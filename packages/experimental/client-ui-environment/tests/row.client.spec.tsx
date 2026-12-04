// @vitest-environment jsdom
/** The Session panel row: where the Session's tool calls run now. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { EnvironmentSnapshot } from '../src/client/controller.ts'
import { EnvironmentRow, type EnvironmentRowProps } from '../src/client/EnvironmentRow.tsx'
import { en, type EnvironmentLocaleKey } from '../src/client/locales.ts'
import type { EnvironmentState } from '../src/types.ts'

afterEach(cleanup)

const t = ((key: EnvironmentLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as EnvironmentRowProps['t']

const STATE: EnvironmentState = {
  hosts: [{ handle: 'build', displayName: 'Build box' }],
  selection: null,
  startDirectory: '/srv/app',
}

/** Render the row over a Session projection value and the option's snapshot. */
function renderRow(
  selection: { readonly id: string; readonly cwd: string } | null | undefined,
  snapshot: EnvironmentSnapshot = { status: 'ready', state: STATE },
) {
  const ensure = vi.fn()
  const props = {
    sessionId: 'sess' as SessionId,
    useProjection: (key: string) => key === 'workingDirectoryEnvironment' ? selection : undefined,
    useEnvironment: bindSnapshotSelector(createSnapshotStore<EnvironmentSnapshot>(snapshot)),
    ensure,
    t,
  } as EnvironmentRowProps
  const view = render(<EnvironmentRow {...props} />)
  return { view, ensure }
}

/** The row's visible name and directory. */
function placeOf(container: HTMLElement): { name: string | null; directory: string | null } {
  const place = container.querySelector('[data-session-panel-environment] [tabindex="0"]')
  if (place === null) throw new Error('the row is not rendered')
  const [name, directory] = [...place.children]
  return { name: name?.textContent ?? null, directory: directory?.textContent ?? null }
}

it('names the selected environment and its directory', () => {
  const { view, ensure } = renderRow({ id: 'build', cwd: '/srv/app/alpha' })
  expect(placeOf(view.container)).toEqual({ name: 'Build box', directory: '/srv/app/alpha' })
  expect(ensure).toHaveBeenCalled()
})

it('names the local machine while the Session runs here and the Host lists an environment', () => {
  const { view } = renderRow(null)
  expect(placeOf(view.container)).toEqual({ name: en.label, directory: null })
})

it('keeps the handle of an environment the Host no longer lists', () => {
  const { view } = renderRow({ id: 'gone', cwd: '/w' }, { status: 'ready', state: { ...STATE, hosts: [] } })
  expect(placeOf(view.container)).toEqual({ name: 'gone', directory: '/w' })
})

it('shows nothing with nothing to choose between, and nothing before the Host describes the Session', () => {
  renderRow(null, { status: 'ready', state: { ...STATE, hosts: [] } })
  expect(document.querySelector('[data-session-panel-environment]')).toBeNull()
  cleanup()
  renderRow({ id: 'build', cwd: '/srv' }, { status: 'reading' })
  expect(document.querySelector('[data-session-panel-environment]')).toBeNull()
  cleanup()
  renderRow(undefined, { status: 'unavailable' })
  expect(document.querySelector('[data-session-panel-environment]')).toBeNull()
})
