// @vitest-environment jsdom
/**
 * The Edit workspace dialog on SlotTestRuntime: the real entry sits in the
 * frame-wide overlay list under a test-owned share, reads the runtime's
 * Workspace list, environments, and access answers, and declares its own
 * directory-flow hole, which a probe occupant fills the way a picker package
 * does. The write is the observed callback; its wiring to the Controllers
 * belongs to apply.client.spec.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-remotes/client'
import type { EnvironmentId, EnvironmentView, WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { allowAllAccessPlugin, SlotTestRuntime, staticAccessPlugin } from '@deepseek-ai/dsh-client-test-runtime'
import type { EditProjectDialogInjected } from '../src/client/contract/slots.ts'
import { EditProjectDialog } from '../src/client/EditProjectDialog.tsx'
import { en, zh } from '../src/client/locales.ts'
import type { DirectoryResource } from '@deepseek-ai/dsh-workspace/types'

/** Directory resources of the given paths, in order. */
const dirs = (...paths: string[]): DirectoryResource[] => paths.map(path => ({ kind: 'dir', path }))

afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

const eid = (id: string) => id as EnvironmentId
const wid = (id: string) => id as WorkspaceId

/** An environment whose resources are the given folders, the main folder first. */
const environment = (id: string, paths: readonly string[]): EnvironmentView => ({
  environmentId: eid(id),
  resources: dirs(...paths),
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})
const app = environment('env-app', ['/projects/app'])
const docs = environment('env-docs', ['/home/u/docs', '/home/u/notes'])

const projectOf = (id: string, title: string, env: EnvironmentView): WorkspaceView => ({
  workspaceId: wid(id), defaultEnvironmentId: env.environmentId, title, path: env.resources[0]!.path,
  sessionIds: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
})
const alpha = projectOf('alpha', 'Alpha', app)
const beta = projectOf('beta', 'Beta', docs)

const DIRECTORY_FLOW = 'workspace.dialogs.directoryFlow'

/** A Host refusal as the Workspace Controller throws it; the dialog tells the class by its name. */
function refusal(code: string): Error {
  return Object.assign(new Error(`workspace command failed: ${code}: refused`), {
    name: 'WorkspaceCommandError', rpcError: { code, message: 'refused', details: {} },
  })
}

interface BenchOptions {
  readonly projects?: readonly WorkspaceView[]
  readonly environments?: readonly EnvironmentView[]
  /** Host account home; folders below it show as `~`. */
  readonly home?: string
  /** Whether a picker package fills the dialog's directory-flow hole. */
  readonly flow?: boolean
  /** Endpoint actions the Host refuses the reader; none, as for the owner, unless a case names them. */
  readonly refused?: readonly string[]
}

/**
 * Mount the dialog entry with nothing asked for.
 * @param options - the listed Workspaces, the delivered environments, and the composition around the entry.
 * @returns the runtime, the request store's writer, the observed write, and the probe flow's next answer.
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
  const locale = new LocaleRuntime(runtime.ctx)
  locale.setLocale('zh')
  locale.register('common', { zh: commonZh, en: commonEn })
  locale.register('workspace', { zh, en })
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  await runtime.workspaces.update((draft) => { draft.items = [...options.projects ?? [alpha, beta]] })
  await runtime.workspaces.setEnvironments(options.environments ?? [app, docs])

  const request = createSnapshotStore<WorkspaceId | null>(null)
  const hostInfo = createSnapshotStore<RemoteHostFacts>({ home: options.home, isLoopback: true })
  // Live occupancy of the entry's own hole, read as the plugin's apply reads it.
  const directoryFlow: HostObservable<boolean> = {
    getSnapshot: () => runtime.slots.entries(DIRECTORY_FLOW).length > 0,
    subscribe: listener => runtime.slots.subscribe(DIRECTORY_FLOW, listener),
  }
  const writes = {
    settleEditProject: vi.fn<EditProjectDialogInjected['settleEditProject']>(() => { request.set(null) }),
    saveProject: vi.fn<EditProjectDialogInjected['saveProject']>(async () => {}),
    // The Host's answer reaches the dialog through the unavailable directories feed, which a case sets.
    checkFolders: vi.fn<EditProjectDialogInjected['checkFolders']>(() => {}),
    // No folder is inside the Host's installation directory unless a case answers so.
    insideInstallationDirectory: vi.fn<EditProjectDialogInjected['insideInstallationDirectory']>(async () => false),
  }
  await runtime.declare({ 'shell.overlay': { kind: 'list', scope: 'root' } })
  runtime.slots.register({
    name: 'shell.overlay',
    id: 'workspace.edit-project',
    locale: 'workspace',
    inject: (): EditProjectDialogInjected => ({
      hooks: {
        editProjectRequest: request, directoryFlow, hostInfo,
        environments: runtime.workspaces.environments, unavailableDirectories: runtime.workspaces.unavailableDirectories,
      },
      ...writes,
    }),
    children: { [DIRECTORY_FLOW]: { kind: 'single', scope: 'root' } },
  }, EditProjectDialog)

  /** What the probe directory flow answers with while it is open. */
  const probe = { path: '/home/u/work/site' }
  function ProbeFlow({ open, onPicked, onCancel, onError }: PropsRuntime<typeof DIRECTORY_FLOW>) {
    if (!open) return null
    return (
      <div data-testid="directory-flow">
        <button type="button" onClick={() => { onPicked(probe.path) }}>probe pick</button>
        <button type="button" onClick={onCancel}>probe cancel</button>
        <button type="button" onClick={() => { onError('no chooser installed') }}>probe fail</button>
      </div>
    )
  }
  const registerFlow = (): (() => void) => runtime.slots.register({ name: DIRECTORY_FLOW }, ProbeFlow)
  if (options.flow !== false) registerFlow()
  runtime.renderSlot('shell.overlay', {})
  await runtime.flush()

  return {
    runtime, probe, registerFlow, ...writes,
    /** Ask for a Workspace's dialog the way the row menu or another plugin does. */
    ask: (project: WorkspaceView): void => { act(() => { request.set(project.workspaceId) }) },
    /** Pick one folder through the directory flow and wait for the Host's answer about it. */
    addFolder: async (path: string): Promise<void> => {
      probe.path = path
      fireEvent.click(screen.getByRole('button', { name: '添加文件夹' }))
      await act(async () => { fireEvent.click(within(screen.getByTestId('directory-flow')).getByText('probe pick')) })
    },
  }
}

const button = (name: string): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name })
const nameField = (): HTMLInputElement => screen.getByLabelText<HTMLInputElement>('工作区名称')
const folderList = () => within(screen.getByRole('list', { name: '目录' }))
/** The folder rows of the open dialog, as `[full path, name, parent folder]`. */
function folderRows(): (readonly [string | null, string, string])[] {
  return folderList().queryAllByRole('listitem').map((row) => {
    const folder = row.querySelector('[title]')!
    const [name, parent] = [...folder.children].map(part => part.textContent ?? '')
    return [folder.getAttribute('title'), name ?? '', parent ?? ''] as const
  })
}
const folderPaths = (): (string | null)[] => folderRows().map(([path]) => path)

describe('EditProjectDialog', () => {
  it('shows nothing until a Workspace is asked for, and nothing for a Workspace the list does not hold', async () => {
    const b = await bench()
    expect(screen.queryByRole('dialog')).toBeNull()
    b.ask(projectOf('deleted', 'Deleted', app))
    expect(screen.queryByRole('dialog')).toBeNull()

    // A Workspace deleted while its dialog is open leaves nothing to edit.
    b.ask(alpha)
    expect(screen.getByRole('dialog', { name: '编辑工作区' })).toBeTruthy()
    await b.runtime.workspaces.update((draft) => { draft.items = [beta] })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('starts every asked-for dialog from its own Workspace, never from the draft of the dialog it replaces', async () => {
    const b = await bench()
    b.ask(beta)
    fireEvent.change(nameField(), { target: { value: 'Half typed' } })
    fireEvent.click(button('移除 notes'))
    b.ask(alpha)
    expect(nameField().value).toBe('Alpha')
    expect(folderPaths()).toEqual(['/projects/app'])
    b.ask(beta)
    expect(nameField().value).toBe('Beta')
    expect(folderPaths()).toEqual(['/home/u/docs', '/home/u/notes'])
  })

  describe('the name', () => {
    it('renames a Workspace to a name another Workspace has: only a blank name is blocked, and the save holds the dialog until it lands', async () => {
      const b = await bench()
      const saving = Promise.withResolvers<undefined>()
      b.saveProject.mockReturnValueOnce(saving.promise)
      b.ask(beta)
      const input = nameField()
      expect(input.value).toBe('Beta')
      fireEvent.change(input, { target: { value: '   ' } })
      expect(button('保存').disabled).toBe(true)
      // Workspaces are told apart by id, so the name of another Workspace raises no alert and saves.
      fireEvent.change(input, { target: { value: ' Alpha ' } })
      expect(screen.queryByRole('alert')).toBeNull()
      expect(button('保存').disabled).toBe(false)
      fireEvent.click(button('保存'))
      // Only the changed field is written.
      expect(b.saveProject.mock.calls).toStrictEqual([[beta, { title: 'Alpha' }]])

      // While saving: the name, the folder controls, and the actions wait, and close requests are ignored.
      expect(input.disabled).toBe(true)
      for (const name of ['保存', '取消', '添加文件夹', '设为主目录', '移除 docs', '移除 notes']) expect(button(name).disabled).toBe(true)
      fireEvent.keyDown(document, { key: 'Escape' })
      fireEvent.click(button('关闭'))
      expect(b.settleEditProject).not.toHaveBeenCalled()
      expect(screen.getByRole('dialog', { name: '编辑工作区' })).toBeTruthy()
      await act(async () => { saving.resolve(undefined) })
      expect(b.settleEditProject).toHaveBeenCalledOnce()
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('saves a folder change of a Workspace that shares its name with another one, without writing the name', async () => {
      // Two Workspaces may share a name: a second Workspace in one folder starts with the folder's name too.
      const twin = projectOf('twin', 'Alpha', docs)
      const b = await bench({ projects: [alpha, twin, beta] })
      b.ask(twin)
      expect(nameField().value).toBe('Alpha')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(button('保存').disabled).toBe(false)
      // A folder change saves alone; the name that stayed is not written.
      fireEvent.click(button('移除 notes'))
      await act(async () => { fireEvent.click(button('保存')) })
      expect(b.saveProject.mock.calls).toStrictEqual([[twin, { resources: dirs('/home/u/docs') }]])
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('saves on Enter outside text composition, keeps a refused save open with its reason, and closes on Cancel', async () => {
      const b = await bench()
      b.saveProject.mockRejectedValueOnce(refusal('workspace/invalid-path'))
      b.ask(alpha)
      const input = nameField()
      // Focus selects the name, so typing replaces it.
      fireEvent.focus(input)
      expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'Alpha'.length])
      // Enter on a blank name does nothing; other keys never save.
      fireEvent.change(input, { target: { value: ' ' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      fireEvent.change(input, { target: { value: 'Renamed' } })
      fireEvent.keyDown(input, { key: 'a' })
      // Enter that confirms an input-method candidate is not a save.
      fireEvent.compositionStart(input)
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(b.saveProject).not.toHaveBeenCalled()
      fireEvent.compositionEnd(input)
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(b.saveProject).toHaveBeenCalledExactlyOnceWith(alpha, { title: 'Renamed' })
      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toBe('保存失败，请重试。')
      })
      // The dialog stays for another try; the next edit takes the reason away.
      expect(input.disabled).toBe(false)
      expect(b.settleEditProject).not.toHaveBeenCalled()
      fireEvent.change(input, { target: { value: 'Renamed again' } })
      expect(screen.queryByRole('alert')).toBeNull()
      fireEvent.click(button('取消'))
      expect(b.settleEditProject).toHaveBeenCalledOnce()
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it.each([
      ['a value that is not an Error', 'denied'],
      ['an Error the Workspace Controller did not throw', new Error('boom')],
    ])('reports %s as the general failure, without its text', async (_case, reason) => {
      const b = await bench()
      b.saveProject.mockRejectedValueOnce(reason)
      b.ask(alpha)
      fireEvent.change(nameField(), { target: { value: 'Other' } })
      fireEvent.click(button('保存'))
      await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('保存失败，请重试。') })
    })

    it.each([
      ['workspace/not-found'],
      ['workspace/environment-not-found'],
    ])('says the Workspace is gone when the Host answers %s', async (code) => {
      const b = await bench()
      b.saveProject.mockRejectedValueOnce(refusal(code))
      b.ask(alpha)
      fireEvent.change(nameField(), { target: { value: 'Other' } })
      fireEvent.click(button('保存'))
      await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('这个工作区已不存在。') })
    })

    it('writes no name the reader did not type when the Workspace was renamed from elsewhere', async () => {
      const b = await bench()
      b.ask(beta)
      const renamed: WorkspaceView = { ...beta, title: 'Renamed elsewhere' }
      await b.runtime.workspaces.update((draft) => { draft.items = [alpha, renamed] })
      fireEvent.click(button('移除 notes'))
      fireEvent.click(button('保存'))
      expect(b.saveProject.mock.calls).toStrictEqual([[renamed, { resources: dirs('/home/u/docs') }]])
    })

    it('follows a rename from elsewhere until the first name edit, and keeps the typed name after it', async () => {
      const b = await bench()
      b.ask(beta)
      await b.runtime.workspaces.update((draft) => { draft.items = [alpha, { ...beta, title: 'Renamed elsewhere' }] })
      expect(nameField().value).toBe('Renamed elsewhere')
      fireEvent.change(nameField(), { target: { value: 'Typed here' } })
      const renamedAgain: WorkspaceView = { ...beta, title: 'Renamed again' }
      await b.runtime.workspaces.update((draft) => { draft.items = [alpha, renamedAgain] })
      expect(nameField().value).toBe('Typed here')
      fireEvent.click(button('保存'))
      expect(b.saveProject.mock.calls).toStrictEqual([[renamedAgain, { title: 'Typed here' }]])
    })

    it('labels an automatically titled Workspace in the reader’s language and writes nothing for an untouched name', async () => {
      const firstUse = projectOf('first-use', 'default-workspace', app)
      const b = await bench({ projects: [firstUse, beta] })
      b.ask(firstUse)
      expect(nameField().value).toBe('默认工作区')
      expect(screen.queryByRole('alert')).toBeNull()
      // Confirming what the dialog opened with changes nothing, so the row keeps following the language.
      fireEvent.click(button('保存'))
      expect(b.saveProject).not.toHaveBeenCalled()
      expect(b.settleEditProject).toHaveBeenCalledOnce()
      expect(screen.queryByRole('dialog')).toBeNull()

      // Neither does typing the stored automatic title; a real change is saved as typed.
      b.ask(firstUse)
      fireEvent.change(nameField(), { target: { value: 'default-workspace' } })
      fireEvent.keyDown(nameField(), { key: 'Enter' })
      expect(b.saveProject).not.toHaveBeenCalled()
      expect(b.settleEditProject).toHaveBeenCalledTimes(2)
      b.ask(firstUse)
      fireEvent.change(nameField(), { target: { value: 'Mine' } })
      fireEvent.click(button('保存'))
      expect(b.saveProject).toHaveBeenCalledExactlyOnceWith(firstUse, { title: 'Mine' })
    })
  })

  describe('the folders', () => {
    it('shows each folder by name and parent folder, with the account home as ~ and the full path on hover', async () => {
      const everyPath = environment('env-paths', ['/home/u/docs', '/home/u', '/data', String.raw`C:\work`, '/srv/www/site/'])
      const b = await bench({ projects: [projectOf('paths', 'Paths', everyPath)], environments: [everyPath], home: '/home/u' })
      b.ask(projectOf('paths', 'Paths', everyPath))
      expect(folderRows()).toEqual([
        ['/home/u/docs', 'docs', '~'],
        // The home itself has no parent to show.
        ['/home/u', '~', ''],
        // A folder directly under a root keeps that root as its parent.
        ['/data', 'data', '/'],
        [String.raw`C:\work`, 'work', 'C:\\'],
        ['/srv/www/site/', 'site', '/srv/www'],
      ])
    })

    it('marks the main folder, makes another folder the main one, removes folders down to the last, and saves the list', async () => {
      const b = await bench()
      b.ask(beta)
      const rows = (): HTMLElement[] => folderList().getAllByRole('listitem')
      // The first folder is the main one, where a new Session starts; every other folder can take its place.
      expect(within(rows()[0]!).getByText('主目录')).toBeTruthy()
      expect(within(rows()[0]!).queryByRole('button', { name: '设为主目录' })).toBeNull()
      expect(within(rows()[1]!).queryByText('主目录')).toBeNull()
      fireEvent.click(within(rows()[1]!).getByRole('button', { name: '设为主目录' }))
      expect(folderPaths()).toEqual(['/home/u/notes', '/home/u/docs'])
      expect(within(rows()[0]!).getByText('主目录')).toBeTruthy()

      await b.addFolder('/srv/extra')
      expect(folderPaths()).toEqual(['/home/u/notes', '/home/u/docs', '/srv/extra'])
      // Removing the main folder hands its place to the next one.
      fireEvent.click(button('移除 notes'))
      expect(folderPaths()).toEqual(['/home/u/docs', '/srv/extra'])
      fireEvent.click(button('移除 docs'))
      expect(folderPaths()).toEqual(['/srv/extra'])
      // A Workspace keeps at least one folder: the last one cannot be removed and needs no main mark.
      expect(button('移除 extra').disabled).toBe(true)
      expect(screen.queryByText('主目录')).toBeNull()
      expect(screen.queryByRole('button', { name: '设为主目录' })).toBeNull()

      fireEvent.click(button('保存'))
      // The name stayed, so only the folders are written.
      expect(b.saveProject.mock.calls).toStrictEqual([[beta, { resources: dirs('/srv/extra') }]])
      await waitFor(() => { expect(b.settleEditProject).toHaveBeenCalledOnce() })
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('saves a new name and new folders together, and nothing once the list is back where it was', async () => {
      const b = await bench()
      b.ask(beta)
      fireEvent.click(button('设为主目录'))
      fireEvent.click(button('设为主目录'))
      expect(folderPaths()).toEqual(['/home/u/docs', '/home/u/notes'])
      fireEvent.click(button('保存'))
      expect(b.saveProject).not.toHaveBeenCalled()
      expect(b.settleEditProject).toHaveBeenCalledOnce()

      b.ask(beta)
      fireEvent.change(nameField(), { target: { value: 'Handbook' } })
      fireEvent.click(button('设为主目录'))
      fireEvent.click(button('保存'))
      expect(b.saveProject.mock.calls).toStrictEqual([[beta, { title: 'Handbook', resources: dirs('/home/u/notes', '/home/u/docs') }]])
    })

    it('adds folders through the directory flow, one picking interaction at a time, and lists a folder picked twice once', async () => {
      const b = await bench({ home: '/home/u' })
      b.ask(alpha)
      // A single folder is the main one without a mark.
      expect(folderRows()).toEqual([['/projects/app', 'app', '/projects']])
      expect(screen.queryByText('主目录')).toBeNull()

      fireEvent.click(button('添加文件夹'))
      expect(button('添加文件夹').disabled).toBe(true)
      await act(async () => { fireEvent.click(within(screen.getByTestId('directory-flow')).getByText('probe pick')) })
      expect(screen.queryByTestId('directory-flow')).toBeNull()
      expect(folderRows()).toEqual([['/projects/app', 'app', '/projects'], ['/home/u/work/site', 'site', '~/work']])
      // The added folder joins after the main one, which now carries the mark.
      expect(within(folderList().getAllByRole('listitem')[0]!).getByText('主目录')).toBeTruthy()
      await b.addFolder('/home/u/work/site')
      await b.addFolder('/projects/app')
      expect(folderPaths()).toEqual(['/projects/app', '/home/u/work/site'])
      // The Host is asked about a new folder alone, never about one the list already holds.
      expect(b.insideInstallationDirectory.mock.calls).toStrictEqual([['/home/u/work/site']])

      fireEvent.click(button('保存'))
      expect(b.saveProject.mock.calls).toStrictEqual([[alpha, { resources: dirs('/projects/app', '/home/u/work/site') }]])
    })

    it('reports a failed or cancelled folder pick without changing the folders', async () => {
      const b = await bench()
      b.ask(alpha)
      fireEvent.click(button('添加文件夹'))
      fireEvent.click(within(screen.getByTestId('directory-flow')).getByText('probe cancel'))
      expect(screen.queryByTestId('directory-flow')).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
      fireEvent.click(button('添加文件夹'))
      fireEvent.click(within(screen.getByTestId('directory-flow')).getByText('probe fail'))
      expect(screen.queryByTestId('directory-flow')).toBeNull()
      expect(screen.getByRole('alert').textContent).toBe('no chooser installed')
      expect(folderPaths()).toEqual(['/projects/app'])
      // The next successful pick takes the reason away.
      await b.addFolder('/srv/site')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(folderPaths()).toEqual(['/projects/app', '/srv/site'])
    })

    it('keeps the dialog open and names the folder problem when the Host refuses the folders, until the next folder edit', async () => {
      const b = await bench()
      b.saveProject.mockRejectedValueOnce(refusal('workspace/environment-resources-invalid'))
      b.ask(beta)
      fireEvent.click(button('设为主目录'))
      fireEvent.click(button('保存'))
      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toBe('有文件夹不存在或不是文件夹，请移除后重试。')
      })
      expect(b.settleEditProject).not.toHaveBeenCalled()
      expect(button('保存').disabled).toBe(false)
      // The edited list stays for another try.
      expect(folderPaths()).toEqual(['/home/u/notes', '/home/u/docs'])
      fireEvent.click(button('移除 docs'))
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('offers Add folder only while a picker package fills the dialog’s directory-flow hole', async () => {
      const b = await bench({ flow: false })
      b.ask(beta)
      expect(screen.queryByRole('button', { name: '添加文件夹' })).toBeNull()
      // The other folder controls do not depend on a picker.
      expect(button('设为主目录')).toBeTruthy()
      // A picker package activating later fills the hole; the open dialog follows.
      const dispose = b.registerFlow()
      await b.runtime.flush()
      expect(button('添加文件夹')).toBeTruthy()
      dispose()
      await b.runtime.flush()
      expect(screen.queryByRole('button', { name: '添加文件夹' })).toBeNull()
    })

    it('withdraws an open folder pick when the picker package unloads, so a returning one starts from Add folder', async () => {
      const b = await bench({ flow: false })
      const dispose = b.registerFlow()
      await b.runtime.flush()
      b.ask(alpha)
      fireEvent.click(button('添加文件夹'))
      expect(screen.getByTestId('directory-flow')).toBeTruthy()
      // The occupant unloads mid-pick: nobody is left to answer or cancel.
      dispose()
      await b.runtime.flush()
      expect(screen.queryByTestId('directory-flow')).toBeNull()
      b.registerFlow()
      await b.runtime.flush()
      // The returning occupant finds no pick in progress, and Add folder starts a new one.
      expect(screen.queryByTestId('directory-flow')).toBeNull()
      expect(button('添加文件夹').disabled).toBe(false)
      await b.addFolder('/srv/site')
      expect(folderPaths()).toEqual(['/projects/app', '/srv/site'])
    })

    it('says under the list a reader may change that the change reaches the Workspace’s existing Sessions', async () => {
      const b = await bench()
      b.ask(beta)
      const hint = screen.getByText('目录的修改对这个工作区的全部会话生效，已有会话从下一轮开始使用新的目录')
      // Under the folder list, and there before any edit.
      expect(hint.previousElementSibling?.querySelector('[data-project-folder]')).not.toBeNull()
      fireEvent.click(button('移除 notes'))
      expect(hint.isConnected).toBe(true)
      // A refused save adds its reason below the hint.
      b.saveProject.mockRejectedValueOnce(refusal('workspace/environment-resources-invalid'))
      fireEvent.click(button('保存'))
      const alert = await screen.findByRole('alert')
      expect(alert.previousElementSibling).toBe(hint)
    })

    describe('a folder the Host does not have', () => {
      const TAG = '不可用'
      /** One folder row: its glyph, the texts after its name, and whether it may become the main folder. */
      const rowOf = (name: string) => {
        const row = folderList().getByText(name, { exact: true }).closest('li') as HTMLElement
        return {
          row,
          icon: row.querySelector('[data-icon]')?.getAttribute('data-icon'),
          texts: [...row.querySelector('[title]')!.children].map(part => part.textContent),
          makeMainDisabled: within(row).queryByRole<HTMLButtonElement>('button', { name: '设为主目录' })?.disabled,
        }
      }

      it('is marked when the dialog opens: a tag in place of its path, the warning glyph, and no way to make it the main folder', async () => {
        const b = await bench()
        b.ask(beta)
        // The saved folders are asked about as the dialog opens, and no row is marked before the answer.
        expect(b.checkFolders).toHaveBeenCalledExactlyOnceWith(dirs('/home/u/docs', '/home/u/notes'))
        expect(screen.queryByText(TAG)).toBeNull()
        await b.runtime.workspaces.setUnavailableDirectories(['/home/u/notes'])
        expect(rowOf('notes')).toMatchObject({ icon: 'dsw-icon-warning-triangle-outline-regular', texts: ['notes', TAG], makeMainDisabled: true })
        expect(rowOf('notes').row.hasAttribute('data-unavailable')).toBe(true)
        // The full path stays on the row, and the tag says why.
        expect(folderRows()).toContainEqual(['/home/u/notes', 'notes', TAG])
        expect(screen.getByText(TAG).getAttribute('title')).toBe('这个文件夹不存在，或者不是文件夹')
        expect(rowOf('docs')).toMatchObject({ icon: 'dsw-icon-folder-close-regular', texts: ['docs', '/home/u'] })
        expect(rowOf('docs').row.hasAttribute('data-unavailable')).toBe(false)
        // It can still be removed, and the rest saves as before.
        fireEvent.click(button('移除 notes'))
        fireEvent.click(button('保存'))
        expect(b.saveProject.mock.calls).toStrictEqual([[beta, { resources: dirs('/home/u/docs') }]])
      })

      it('is asked about again when the window comes back to the front, so a restored folder loses its tag', async () => {
        const b = await bench()
        await b.runtime.workspaces.setUnavailableDirectories(['/home/u/notes'])
        b.ask(beta)
        expect(screen.getByText(TAG)).toBeTruthy()
        b.checkFolders.mockClear()
        fireEvent.focus(window)
        expect(b.checkFolders).toHaveBeenCalledExactlyOnceWith(dirs('/home/u/docs', '/home/u/notes'))
        await b.runtime.workspaces.setUnavailableDirectories([])
        expect(screen.queryByText(TAG)).toBeNull()
        expect(rowOf('notes')).toMatchObject({ texts: ['notes', '/home/u'], makeMainDisabled: false })
        // The listener leaves with the dialog.
        fireEvent.click(button('取消'))
        b.checkFolders.mockClear()
        fireEvent.focus(window)
        expect(b.checkFolders).not.toHaveBeenCalled()
      })

      it('is marked after the Host refuses a list that adds it, and the reason points at the tag', async () => {
        const b = await bench()
        b.ask(alpha)
        await b.addFolder('/home/u/work/site')
        // The list is not checked again for a folder this dialog added, before the save.
        expect(b.checkFolders.mock.calls).toStrictEqual([[dirs('/projects/app')]])
        b.saveProject.mockRejectedValueOnce(refusal('workspace/environment-resources-invalid'))
        fireEvent.click(button('保存'))
        const alert = await screen.findByRole('alert')
        // Until the answer arrives there is no tag to point at.
        expect(alert.textContent).toBe('有文件夹不存在或不是文件夹，请移除后重试。')
        expect(b.checkFolders).toHaveBeenLastCalledWith(dirs('/projects/app', '/home/u/work/site'))
        await b.runtime.workspaces.setUnavailableDirectories(['/home/u/work/site'])
        expect(rowOf('site')).toMatchObject({ icon: 'dsw-icon-warning-triangle-outline-regular', texts: ['site', TAG] })
        expect(alert.textContent).toBe('标为「不可用」的文件夹不存在或不是文件夹，请移除后重试。')
        // Removing it clears the reason, and the list saves.
        fireEvent.click(button('移除 site'))
        expect(screen.queryByRole('alert')).toBeNull()
      })

      it('stays unmarked for a reader who may not ask the Host about folders', async () => {
        const b = await bench({ refused: ['workspace/checkResources'] })
        b.ask(beta)
        fireEvent.focus(window)
        expect(b.checkFolders).not.toHaveBeenCalled()
        expect(screen.queryByText(TAG)).toBeNull()
        // A refused list shows the reason without a tag to point at, and asks nothing.
        await b.addFolder('/home/u/work/site')
        expect(b.insideInstallationDirectory).not.toHaveBeenCalled()
        b.saveProject.mockRejectedValueOnce(refusal('workspace/environment-resources-invalid'))
        fireEvent.click(button('保存'))
        expect((await screen.findByRole('alert')).textContent).toBe('有文件夹不存在或不是文件夹，请移除后重试。')
        expect(b.checkFolders).not.toHaveBeenCalled()
      })
    })

    describe('a folder inside the Host’s installation directory', () => {
      const TITLE = '建议添加其他位置的文件夹'
      const prompt = () => within(screen.getByRole('dialog', { name: TITLE }))
      /** The Host's refusal of a list over one folder inside its installation directory. */
      const withheld = (path: string): Error => Object.assign(new Error('withheld'), {
        name: 'WorkspaceCommandError', rpcError: { code: 'workspace/installation-directory', message: 'withheld', details: { path } },
      })

      it('is asked about when it is picked, and joins the list once the person keeps it', async () => {
        const b = await bench()
        let answer!: (inside: boolean) => void
        b.insideInstallationDirectory.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve }))
        b.ask(alpha)
        fireEvent.click(button('添加文件夹'))
        fireEvent.click(within(screen.getByTestId('directory-flow')).getByText('probe pick'))
        // Until the Host answers, the folder is not listed and no second pick starts.
        expect(folderPaths()).toEqual(['/projects/app'])
        expect(button('添加文件夹').disabled).toBe(true)
        await act(async () => { answer(true) })
        expect(prompt().getByText('所选文件夹位于 DSH 安装目录内。更新 DSH 时会替换整个安装目录，保存在其中的文件可能会丢失。')).toBeTruthy()
        expect(folderPaths()).toEqual(['/projects/app'])

        fireEvent.click(prompt().getByRole('button', { name: '仍要添加' }))
        expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull()
        expect(folderPaths()).toEqual(['/projects/app', '/home/u/work/site'])
        fireEvent.click(button('保存'))
        expect(b.saveProject.mock.calls).toStrictEqual([[
          alpha, { resources: dirs('/projects/app', '/home/u/work/site'), acceptInstallationDirectory: true },
        ]])
      })

      it('stays out of the list when the person chooses again or closes the question', async () => {
        const b = await bench()
        b.insideInstallationDirectory.mockImplementation(async path => path.startsWith('/installed'))
        b.ask(alpha)
        await b.addFolder('/installed/data')
        fireEvent.click(prompt().getByRole('button', { name: '重新选择' }))
        expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull()
        // Choosing again reopens the picker; a folder elsewhere joins without a question.
        b.probe.path = '/srv/site'
        await act(async () => { fireEvent.click(within(screen.getByTestId('directory-flow')).getByText('probe pick')) })
        expect(folderPaths()).toEqual(['/projects/app', '/srv/site'])

        await b.addFolder('/installed/data')
        fireEvent.click(prompt().getByRole('button', { name: '关闭' }))
        expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull()
        expect(screen.queryByTestId('directory-flow')).toBeNull()
        expect(folderPaths()).toEqual(['/projects/app', '/srv/site'])
        fireEvent.click(button('保存'))
        expect(b.saveProject.mock.calls).toStrictEqual([[alpha, { resources: dirs('/projects/app', '/srv/site') }]])
      })

      it('is accepted in a save only while the list still holds it', async () => {
        const b = await bench()
        b.insideInstallationDirectory.mockImplementation(async path => path.startsWith('/installed'))
        b.ask(alpha)
        await b.addFolder('/installed/data')
        fireEvent.click(prompt().getByRole('button', { name: '仍要添加' }))
        await b.addFolder('/srv/site')
        fireEvent.click(button('移除 data'))
        fireEvent.click(button('保存'))
        expect(b.saveProject.mock.calls).toStrictEqual([[alpha, { resources: dirs('/projects/app', '/srv/site') }]])
      })

      it('is asked about at the save for a reader who may not ask the Host when picking', async () => {
        const b = await bench({ refused: ['workspace/checkResources'] })
        b.ask(alpha)
        await b.addFolder('/installed/data')
        expect(folderPaths()).toEqual(['/projects/app', '/installed/data'])
        b.saveProject.mockRejectedValueOnce(withheld('/installed/data'))
        fireEvent.click(button('保存'))
        // No picker picked the folder just now, so Cancel takes the place of choosing again.
        await waitFor(() => { expect(prompt().getByRole('button', { name: '取消' })).toBeTruthy() })
        expect(prompt().queryByRole('button', { name: '重新选择' })).toBeNull()
        expect(screen.queryByRole('alert')).toBeNull()
        fireEvent.click(prompt().getByRole('button', { name: '取消' }))
        expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull()
        expect(b.settleEditProject).not.toHaveBeenCalled()
        expect(folderPaths()).toEqual(['/projects/app', '/installed/data'])

        b.saveProject.mockRejectedValueOnce(withheld('/installed/data'))
        fireEvent.click(button('保存'))
        await waitFor(() => { expect(prompt().getByRole('button', { name: '仍要添加' })).toBeTruthy() })
        fireEvent.click(prompt().getByRole('button', { name: '仍要添加' }))
        await waitFor(() => { expect(b.settleEditProject).toHaveBeenCalledTimes(1) })
        expect(b.saveProject).toHaveBeenLastCalledWith(
          alpha, { resources: dirs('/projects/app', '/installed/data'), acceptInstallationDirectory: true },
        )
      })
    })

    it('shows the folders without controls to a reader who may not change the Workspace’s environment', async () => {
      const b = await bench({ refused: ['workspace/updateEnvironment'] })
      b.ask(beta)
      expect(folderPaths()).toEqual(['/home/u/docs', '/home/u/notes'])
      // No list to change, so nothing to say about changing it.
      expect(screen.queryByText('目录的修改对这个工作区的全部会话生效，已有会话从下一轮开始使用新的目录')).toBeNull()
      // The main folder is still told apart; nothing can be reordered, removed, or added.
      expect(within(folderList().getAllByRole('listitem')[0]!).getByText('主目录')).toBeTruthy()
      expect(folderList().queryAllByRole('button')).toEqual([])
      expect(screen.queryByRole('button', { name: '添加文件夹' })).toBeNull()
      // The name still saves.
      fireEvent.change(nameField(), { target: { value: 'Handbook' } })
      fireEvent.click(button('保存'))
      expect(b.saveProject.mock.calls).toStrictEqual([[beta, { title: 'Handbook' }]])
    })

    it('shows the Workspace’s main folder without controls until the Host delivers its environment', async () => {
      const b = await bench({ environments: [app] })
      b.ask(beta)
      expect(folderPaths()).toEqual(['/home/u/docs'])
      expect(folderList().queryAllByRole('button')).toEqual([])
      expect(screen.queryByRole('button', { name: '添加文件夹' })).toBeNull()
      expect(screen.queryByText('目录的修改对这个工作区的全部会话生效，已有会话从下一轮开始使用新的目录')).toBeNull()
      // The environment arriving brings its folders, their controls and the hint to the open dialog.
      await b.runtime.workspaces.setEnvironments([app, docs])
      expect(folderPaths()).toEqual(['/home/u/docs', '/home/u/notes'])
      expect(screen.getByText('目录的修改对这个工作区的全部会话生效，已有会话从下一轮开始使用新的目录')).toBeTruthy()
      expect(button('设为主目录')).toBeTruthy()
      expect(button('添加文件夹')).toBeTruthy()
    })

    it('follows a folder change from elsewhere until the first folder edit, and keeps the edited list after it', async () => {
      const b = await bench()
      b.ask(beta)
      await b.runtime.workspaces.setEnvironments([app, environment('env-docs', ['/home/u/docs', '/home/u/notes', '/srv/shared'])])
      expect(folderPaths()).toEqual(['/home/u/docs', '/home/u/notes', '/srv/shared'])
      fireEvent.click(button('移除 shared'))
      await b.runtime.workspaces.setEnvironments([app, environment('env-docs', ['/home/u/docs'])])
      expect(folderPaths()).toEqual(['/home/u/docs', '/home/u/notes'])
      // The edited list differs from what the environment holds now, so it is written.
      fireEvent.click(button('保存'))
      expect(b.saveProject.mock.calls).toStrictEqual([[beta, { resources: dirs('/home/u/docs', '/home/u/notes') }]])
    })
  })
})
