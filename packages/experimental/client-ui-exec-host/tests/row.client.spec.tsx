// @vitest-environment jsdom
/** The Session panel row: where the Session's tool calls run now. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ExecHostRow, type ExecHostRowProps } from '../src/client/ExecHostRow.tsx'
import type { ExecHostListStatus } from '../src/client/hosts.ts'
import { en, type ExecHostLocaleKey } from '../src/client/locales.ts'
import type { ExecHostOptionHost } from '../src/types.ts'

afterEach(cleanup)

const t = ((key: ExecHostLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as ExecHostRowProps['t']

const HOSTS: readonly ExecHostOptionHost[] = [{ handle: 'build', displayName: 'Build box' }]

/** Render the row over a Session projection value and the page's host list. */
function renderRow(
  selection: { readonly id: string; readonly cwd: string } | null | undefined,
  hosts: readonly ExecHostOptionHost[] = HOSTS,
  status: ExecHostListStatus = 'listed',
) {
  const props = {
    sessionId: 'sess' as SessionId,
    useProjection: (key: string) => key === 'workingDirectoryHost' ? selection : undefined,
    useExecHosts: bindSnapshotSelector(createSnapshotStore<readonly ExecHostOptionHost[]>(hosts)),
    useExecHostsStatus: bindSnapshotSelector(createSnapshotStore<ExecHostListStatus>(status)),
    t,
  } as ExecHostRowProps
  return { view: render(<ExecHostRow {...props} />) }
}

/** The row's visible name and directory. */
function placeOf(container: HTMLElement): { name: string | null; directory: string | null } {
  const place = container.querySelector('[data-session-panel-exec-host] [tabindex="0"]')
  if (place === null) throw new Error('the row is not rendered')
  const [name, directory] = [...place.children]
  return { name: name?.textContent ?? null, directory: directory?.textContent ?? null }
}

it('names the selected execution host and its directory', () => {
  const { view } = renderRow({ id: 'build', cwd: '/srv/app/alpha' })
  expect(placeOf(view.container)).toEqual({ name: 'Build box', directory: '/srv/app/alpha' })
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
  const { view } = renderRow({ id: 'gone', cwd: '/w' }, [])
  expect(placeOf(view.container)).toEqual({ name: 'gone', directory: '/w' })
})

it('names a host by its handle once the stream of the Host\'s list failed, without calling it unlisted', () => {
  const { view } = renderRow({ id: 'build', cwd: '/srv/app' }, [], 'failed')
  expect(placeOf(view.container)).toEqual({ name: 'build', directory: '/srv/app' })
  const place = view.container.querySelector<HTMLElement>('[data-session-panel-exec-host] [tabindex="0"]')
  if (place === null) throw new Error('the row is not rendered')
  fireEvent.click(place)
  expect(screen.getByRole('tooltip').textContent).toBe(
    'Tool calls run on build in /srv/app. The file tree, terminals, and diffs of this window show an empty folder on this machine.',
  )
})

it('shows nothing with nothing to choose between, before the Host sent its hosts, and before the Session\'s projection arrived', () => {
  renderRow(null, [])
  expect(document.querySelector('[data-session-panel-exec-host]')).toBeNull()
  cleanup()
  renderRow(null, [], 'failed')
  expect(document.querySelector('[data-session-panel-exec-host]')).toBeNull()
  cleanup()
  renderRow({ id: 'build', cwd: '/srv' }, [], 'pending')
  expect(document.querySelector('[data-session-panel-exec-host]')).toBeNull()
  cleanup()
  renderRow(undefined)
  expect(document.querySelector('[data-session-panel-exec-host]')).toBeNull()
})
