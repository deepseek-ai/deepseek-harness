// @vitest-environment jsdom
/** The Session panel row: where the Session's tool calls run now. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ExecHostSnapshot } from '../src/client/controller.ts'
import { ExecHostRow, type ExecHostRowProps } from '../src/client/ExecHostRow.tsx'
import { en, type ExecHostLocaleKey } from '../src/client/locales.ts'
import type { ExecHostOptionState } from '../src/types.ts'

afterEach(cleanup)

const t = ((key: ExecHostLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as ExecHostRowProps['t']

const STATE: ExecHostOptionState = {
  hosts: [{ handle: 'build', displayName: 'Build box' }],
  selection: null,
}

/** Render the row over a Session projection value and the row's snapshot. */
function renderRow(
  selection: { readonly id: string; readonly cwd: string } | null | undefined,
  snapshot: ExecHostSnapshot = { status: 'ready', state: STATE },
) {
  const ensure = vi.fn()
  const props = {
    sessionId: 'sess' as SessionId,
    useProjection: (key: string) => key === 'workingDirectoryHost' ? selection : undefined,
    useExecHost: bindSnapshotSelector(createSnapshotStore<ExecHostSnapshot>(snapshot)),
    ensure,
    t,
  } as ExecHostRowProps
  const view = render(<ExecHostRow {...props} />)
  return { view, ensure }
}

/** The row's visible name and directory. */
function placeOf(container: HTMLElement): { name: string | null; directory: string | null } {
  const place = container.querySelector('[data-session-panel-exec-host] [tabindex="0"]')
  if (place === null) throw new Error('the row is not rendered')
  const [name, directory] = [...place.children]
  return { name: name?.textContent ?? null, directory: directory?.textContent ?? null }
}

it('names the selected execution host and its directory', () => {
  const { view, ensure } = renderRow({ id: 'build', cwd: '/srv/app/alpha' })
  expect(placeOf(view.container)).toEqual({ name: 'Build box', directory: '/srv/app/alpha' })
  expect(ensure).toHaveBeenCalled()
})

it('names this machine while the Session runs here and the Host lists an execution host', () => {
  const { view } = renderRow(null)
  expect(placeOf(view.container)).toEqual({ name: en.label, directory: null })
})

it('explains where the Session runs when the row is tapped, as touch has no hover', () => {
  const { view } = renderRow({ id: 'build', cwd: '/srv/app' })
  const place = view.container.querySelector<HTMLElement>('[data-session-panel-exec-host] [tabindex="0"]')
  if (place === null) throw new Error('the row is not rendered')
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.click(place)
  expect(screen.getByRole('tooltip').textContent).toBe(
    'Tool calls run on Build box in /srv/app. The file tree, terminals, and diffs of this window show an empty folder on this machine.',
  )
})

it('keeps the handle of an execution host the Host no longer lists', () => {
  const { view } = renderRow({ id: 'gone', cwd: '/w' }, { status: 'ready', state: { ...STATE, hosts: [] } })
  expect(placeOf(view.container)).toEqual({ name: 'gone', directory: '/w' })
})

it('shows nothing with nothing to choose between, and nothing before the Host describes the Session', () => {
  renderRow(null, { status: 'ready', state: { ...STATE, hosts: [] } })
  expect(document.querySelector('[data-session-panel-exec-host]')).toBeNull()
  cleanup()
  renderRow({ id: 'build', cwd: '/srv' }, { status: 'reading' })
  expect(document.querySelector('[data-session-panel-exec-host]')).toBeNull()
  cleanup()
  renderRow(undefined, { status: 'unavailable' })
  expect(document.querySelector('[data-session-panel-exec-host]')).toBeNull()
})
