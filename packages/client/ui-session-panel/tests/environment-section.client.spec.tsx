// @vitest-environment jsdom
/**
 * The Environment section over the production slot runtime, as the plugin
 * registers it: the row of the Workspace that lists the Session, with its Edit
 * Workspace button, above the row of the Session's main folder.
 */
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, fireEvent } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import {
  allowAllAccessPlugin, SlotTestRuntime, staticAccessPlugin, syncedConfig, usePinnedBrowserLanguages,
} from '@deepseek-ai/dsh-client-test-runtime'
import { apply as applyMenus, inject as injectMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { EnvironmentId, WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { apply, inject } from '../src/client/index.ts'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)

const SID = 'session-1' as SessionId
const SECTION = 'conversation.session.panel.section'

function project(id: string, sessionIds: readonly SessionId[], title = id): WorkspaceView {
  return {
    workspaceId: id as WorkspaceId, defaultEnvironmentId: `env-${id}` as EnvironmentId, title, path: `/Users/me/${id}`, sessionIds,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

interface BenchOptions {
  /** Whether the Workspace UI, which owns the Edit workspace dialog, is loaded. */
  readonly workspaceUi?: boolean
  /** Endpoint actions the Host refuses the reader; none, as for the owner, unless a case names them. */
  readonly refused?: readonly string[]
  /** Directory the Session list holds for the Session; `null` holds none. */
  readonly cwd?: string | null
}

/**
 * Mount the plugin beside the context menu it renders its More button through, and show the
 * Environment section for one Session, created in `/Users/me/app` unless a case says otherwise.
 * @param options - the composition around the plugin and the Session's listed directory.
 * @returns the runtime, the locale, the section's view, its rows, and the recorded dialog requests.
 */
async function bench(options: BenchOptions = {}) {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const refused = options.refused ?? []
  if (refused.length > 0) {
    // The runtime's allow-all access row gives way to one that refuses the named actions on every resource.
    await Promise.all([...runtime.ctx[Context.components].get(allowAllAccessPlugin)?.fibers ?? []].map(fiber => fiber.dispose()))
    await runtime.ctx.use(staticAccessPlugin(action => !refused.includes(action))).await()
  }
  // The Workspace access Hook, which the Workspace UI publishes over the access service in production.
  runtime.slots.provideRoot({
    keyedHooks: {
      workspaceAccess: (workspaceId, action) => action === undefined
        ? undefined
        : runtime.ctx.get('remoteAccess')?.source('workspace', workspaceId, action),
    },
  })
  const locale = new LocaleRuntime(runtime.ctx)
  // The locale plugin's apply registers the shared vocabulary, which names an automatically titled Workspace.
  locale.register('common', { zh: commonZh, en: commonEn })
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.provide('shortcuts', { catalog: createSnapshotStore([]) })
  runtime.remote.$host = { home: '/Users/me', isLoopback: true }
  await runtime.mount({ inject: [...injectMenus], apply: applyMenus }, syncedConfig({ resolutionTimeoutMs: 1000 }))
  const editProject = vi.fn<(workspaceId: WorkspaceId) => void>()
  if (options.workspaceUi !== false) runtime.ctx.provide('uiWorkspace', { editProject } as never)
  await runtime.declare({ [SECTION]: { kind: 'list', scope: 'session' } })
  await runtime.mount({ inject: [...inject], apply })
  await runtime.sessions.add({ id: SID, summary: options.cwd === null ? {} : { cwd: options.cwd ?? '/Users/me/app' } })
  const session = runtime.sessions.retain(SID)
  onTestFinished(() => { session.release() })
  await session.ready
  const section = runtime.renderSlot(SECTION, { presentation: 'docked', dismissOverlay: () => {} }, { session })
  /** The section's rows in order: `environment` or `folder`, with the text each shows. */
  const rows = (): string[] => [...section.container.querySelectorAll<HTMLElement>('[data-session-panel-row]')].map((row) => {
    const kind = row.hasAttribute('data-session-panel-environment') ? 'environment' : 'folder'
    const parts = [...(row.querySelector('[data-row-part="content"]')?.firstElementChild?.childNodes ?? [])].map(part => part.textContent)
    return `${kind}: ${parts.join(' · ')}`
  })
  return { runtime, locale, section, rows, editProject }
}

describe('Environment section', () => {
  it('shows the Workspace that lists the Session above the Session\'s main folder', async () => {
    const { runtime, section, rows } = await bench()
    // A Session no Workspace lists has no Workspace to name.
    expect(rows()).toEqual(['folder: app · ~'])
    await runtime.workspaces.update((draft) => { draft.items = [project('docs', []), project('app', [SID], 'Storefront')] })
    expect(rows()).toEqual(['environment: Storefront', 'folder: app · ~'])
    expect(section.view.getAllByRole('button', { name: '编辑工作区' })).toHaveLength(1)
    await runtime.workspaces.update((draft) => { draft.items = [project('docs', []), project('app', [])] })
    expect(rows()).toEqual(['folder: app · ~'])
    expect(section.view.queryByRole('button', { name: '编辑工作区' })).toBeNull()
  })

  it('names an automatically titled Workspace in the reader\'s language', async () => {
    const { runtime, locale, section, rows } = await bench()
    await runtime.workspaces.update((draft) => { draft.items = [project('app', [SID], 'default-workspace')] })
    expect(rows()).toEqual(['environment: 默认工作区', 'folder: app · ~'])
    fireEvent.keyDown(document.body, { key: 'Tab' })
    const name = section.container.querySelector<HTMLElement>('[data-session-panel-environment] [tabindex="0"]')!
    fireEvent.focus(name)
    expect(section.view.getByRole('tooltip', { hidden: true }).textContent).toBe('工作区环境\n默认工作区')
    fireEvent.blur(name)
    act(() => { locale.setLocale('en') })
    expect(rows()).toEqual(['environment: Default workspace', 'folder: app · ~'])
    expect(section.view.getByRole('button', { name: 'Edit workspace' })).toBeTruthy()
  })

  it('opens the Edit workspace dialog of the Workspace that lists the Session from the row\'s button', async () => {
    const { runtime, section, rows, editProject } = await bench()
    await runtime.workspaces.update((draft) => { draft.items = [project('docs', []), project('app', [SID])] })
    fireEvent.click(section.view.getByRole('button', { name: '编辑工作区' }))
    expect(editProject).toHaveBeenCalledExactlyOnceWith('app')
    // The Session listed by another Workspace names and edits that one.
    await runtime.workspaces.update((draft) => { draft.items = [project('docs', [SID]), project('app', [])] })
    expect(rows()).toEqual(['environment: docs', 'folder: app · ~'])
    fireEvent.click(section.view.getByRole('button', { name: '编辑工作区' }))
    expect(editProject).toHaveBeenLastCalledWith('docs')
  })

  it('names the Workspace without the button for a reader who may not rename the Workspace', async () => {
    const { runtime, section, rows, editProject } = await bench({ refused: ['workspace/rename'] })
    await runtime.workspaces.update((draft) => { draft.items = [project('app', [SID])] })
    expect(rows()).toEqual(['environment: app', 'folder: app · ~'])
    expect(section.view.queryByRole('button', { name: '编辑工作区' })).toBeNull()
    expect(editProject).not.toHaveBeenCalled()
  })

  it('shows only the main folder while the Workspace UI is not loaded, and the Workspace row once it loads', async () => {
    const { runtime, section, rows } = await bench({ workspaceUi: false })
    await runtime.workspaces.update((draft) => { draft.items = [project('app', [SID])] })
    expect(rows()).toEqual(['folder: app · ~'])
    expect(section.view.queryByRole('button', { name: '编辑工作区' })).toBeNull()
    // The row arrives with the service, without a reload.
    const editProject = vi.fn<(workspaceId: WorkspaceId) => void>()
    runtime.ctx.provide('uiWorkspace', { editProject } as never)
    await vi.waitFor(async () => {
      await runtime.flush()
      expect(rows()).toEqual(['environment: app', 'folder: app · ~'])
    })
    fireEvent.click(section.view.getByRole('button', { name: '编辑工作区' }))
    expect(editProject).toHaveBeenCalledExactlyOnceWith('app')
  })

  it('names the folder the Session was created in, in one row, after its working directory moved elsewhere', async () => {
    const { runtime, section, rows } = await bench()
    // The shared More button renders once a plugin contributes actions for directories.
    await runtime.mount({
      inject: ['contextMenus'],
      apply: (ctx: Context) => {
        ctx.effect(() => ctx.contextMenus.register({ id: 'probe', target: 'directory', order: 0, resolve: () => [] }))
      },
    })
    await runtime.workspaces.update((draft) => { draft.items = [{ ...project('app', [SID]), path: '/Users/me/elsewhere' }] })
    await runtime.sessions.setProjection(SID, 'workingDirectory', '/Users/me/app/.worktrees/fix')
    expect(rows()).toEqual(['environment: app', 'folder: app · ~'])
    expect(section.view.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['编辑工作区', '主目录操作'])
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.focus(section.container.querySelector<HTMLElement>('[data-session-panel-project] [tabindex="0"]')!)
    expect(section.view.getByRole('tooltip', { hidden: true }).textContent).toBe('主目录\n~/app')
  })

  const resources = (...paths: string[]) => paths.map(path => ({ kind: 'dir' as const, path }))
  /** The saved environment of the `app` Workspace with these folders, the main folder first. */
  const environment = (...paths: string[]) => ({
    environmentId: 'env-app' as EnvironmentId, resources: resources(...paths),
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  })

  it('follows the Workspace\'s environment: counts its other folders on the main folder row and lists them on a click', async () => {
    const { runtime, section, rows } = await bench()
    await runtime.workspaces.update((draft) => { draft.items = [project('app', [SID])] })
    expect(rows()).toEqual(['environment: app', 'folder: app · ~'])
    // The environment arrives after the row is on screen.
    await runtime.workspaces.setEnvironments([environment('/Users/me/app', '/Users/me/api')])
    await runtime.flush()
    expect(rows()).toEqual(['environment: app', 'folder: app · +1'])
    fireEvent.click(section.view.getByRole('button', { name: '主目录 app，另有 1 个目录' }))
    expect(rows()).toEqual(['environment: app', 'folder: app · +1', 'folder: api · ~'])
    // A folder added elsewhere joins the open list; one folder left closes it into the plain row.
    await runtime.workspaces.setEnvironments([environment('/Users/me/app', '/Users/me/api', '/srv/shared')])
    await runtime.flush()
    expect(rows()).toEqual(['environment: app', 'folder: app · +2', 'folder: api · ~', 'folder: shared · /srv'])
    await runtime.workspaces.setEnvironments([environment('/Users/me/app')])
    await runtime.flush()
    expect(rows()).toEqual(['environment: app', 'folder: app · ~'])
  })

  it('asks the Workspace Controller about the shown folders, and marks the ones it holds unavailable', async () => {
    const { runtime, section, rows } = await bench()
    const checks = (): unknown[] => runtime.workspaces.calls.filter(call => call.method === 'checkResources').map(call => call.args[0])
    // The main folder is asked about as its row mounts.
    expect(checks()).toEqual([resources('/Users/me/app')])
    await runtime.workspaces.update((draft) => { draft.items = [project('app', [SID])] })
    await runtime.workspaces.setEnvironments([environment('/Users/me/app', '/Users/me/api')])
    await runtime.flush()
    expect(checks().at(-1)).toEqual(resources('/Users/me/app', '/Users/me/api'))
    // The Controller's answer reaches the rows: the list opens, and the folder is marked on its own row.
    await runtime.workspaces.setUnavailableDirectories(['/Users/me/api'])
    await runtime.flush()
    expect(rows()).toEqual(['environment: app', 'folder: app · +1', 'folder: api · 不可用'])
    expect(section.view.getByRole('button', { name: '主目录 app，另有 1 个目录，其中 1 个不可用' }).getAttribute('aria-expanded')).toBe('true')
    // With the main folder alone unavailable the list closes again: nobody pressed the row.
    await runtime.workspaces.setUnavailableDirectories(['/Users/me/app'])
    await runtime.flush()
    expect(rows()).toEqual(['environment: app', 'folder: app · 不可用 · +1'])
    await runtime.workspaces.setUnavailableDirectories([])
    await runtime.flush()
    expect(rows()).toEqual(['environment: app', 'folder: app · +1'])
  })

  it('asks the Workspace Controller nothing for a reader the Host refuses the folder check', async () => {
    const { runtime, rows } = await bench({ refused: ['workspace/checkResources'] })
    await runtime.workspaces.update((draft) => { draft.items = [project('app', [SID])] })
    await runtime.workspaces.setEnvironments([environment('/Users/me/app', '/Users/me/api')])
    await runtime.flush()
    fireEvent.focus(window)
    expect(runtime.workspaces.calls.filter(call => call.method === 'checkResources')).toEqual([])
    expect(rows()).toEqual(['environment: app', 'folder: app · +1'])
  })

  it('names the working directory, then the Workspace\'s folder, while the Session list holds no directory for the Session', async () => {
    const { runtime, rows } = await bench({ cwd: null })
    expect(rows()).toEqual([])
    await runtime.workspaces.update((draft) => { draft.items = [project('app', [SID])] })
    expect(rows()).toEqual(['environment: app', 'folder: app · ~'])
    await runtime.sessions.setProjection(SID, 'workingDirectory', '/srv/checkout')
    expect(rows()).toEqual(['environment: app', 'folder: checkout · /srv'])
  })
})
