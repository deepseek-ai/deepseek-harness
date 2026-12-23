// Web e2e scenarios: a Workspace's folders through the shipped Web composition —
// the Edit workspace dialog opened from the sidebar Workspace row and from the
// Session panel, adding and removing folders, the main folder and where the
// New Session page starts, a save the Host refuses, a name and a folder list
// saved together, the Session panel's Workspace and folder rows, and a
// picked folder that already is a Workspace's main folder. Zero model calls:
// every write is a Host RPC, blank Sessions never start a turn, and the
// Sessions with a turn are seeded from another scenario's committed fixture,
// read without change to that file.
import { mkdir, readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { abbreviateHomePath } from '@deepseek-ai/dsh-util-workspace-path'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import type { DirectoryResource } from '@deepseek-ai/dsh-workspace/types'
import {
  acknowledgeReloadConnectionLoss, captureStableAria, compareOrRefreshGolden, launchWebScaffold, readPersistedEvents,
  seedSession, selectedSessionFixture, watchConsole, webSnapshotMode, workspaceMainDirectory, type WebConsoleTripwire,
  type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

/** Directory resources of the given paths, in order. */
const dirs = (...paths: string[]): DirectoryResource[] => paths.map(path => ({ kind: 'dir', path }))

const MODE = webSnapshotMode()
const EXPECTED_DIR = fileURLToPath(new URL('./expected/project-folders', import.meta.url))
// Another scenario's committed fixture, reused read-only. Any generation's path names the role; the
// scenario reads the highest one, whose log names the environment the Session followed.
const TURN_SEED = fileURLToPath(new URL('../../../snapshots/web/fresh-round-trip/session.v3.jsonl', import.meta.url))
/** The event that names the environment a recording followed, as the committed fixture spells it. */
const RECORDED_ENVIRONMENT = '{"type":"environment/change","data":{"id":"{{id:1}}"}}'
const WAIT = { timeout: 10_000 }

/** One scenario's Host and page. */
interface World<Seeded> {
  readonly scaffold: WebScaffold
  readonly page: Page
  readonly tripwire: WebConsoleTripwire
  /** What the scenario's seed step returned. */
  readonly seeded: Seeded
}

/** One row of the Edit workspace dialog's folder list: its name, and what the row offers. */
interface FolderRow {
  readonly name: string
  /** Whether the row carries the Main folder mark. */
  readonly main: boolean
  readonly canBecomeMain: boolean
  readonly removable: boolean
}

describe.skipIf(MODE === 'record')('web e2e: Workspace folders', () => {
  let browser: Browser

  beforeAll(async () => {
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser?.close()
  })

  /**
   * Boot one Host, seed it, and open its page. Each scenario owns its Host,
   * temporary roots, and page; the file shares only the browser process.
   * @param seed - creates the folders and Workspaces the scenario starts from.
   * @returns the Host, the page, its console tripwire, and the seed's result.
   */
  async function openWorld<Seeded>(seed: (scaffold: WebScaffold) => Promise<Seeded>): Promise<World<Seeded>> {
    const scaffold = await launchWebScaffold({})
    onTestFinished(() => scaffold.close())
    const seeded = await seed(scaffold)
    const page = await newEnglishPage(browser)
    onTestFinished(() => page.close())
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    return { scaffold, page, tripwire, seeded }
  }

  /**
   * Run a scenario's browser steps and its console tripwire. A failure saves
   * the page first: the page closes before a failure hook could capture it.
   */
  async function steps(world: World<unknown>, shot: string, run: () => Promise<void>): Promise<void> {
    try {
      await run()
      expect(world.tripwire.pageErrors).toEqual([])
      expect(world.tripwire.warnings).toEqual([])
    } catch (error) {
      await saveFailureShot(world.page, shot)
      throw error
    }
  }

  /** Create a folder under the scenario's temporary root. */
  async function folder(scaffold: WebScaffold, name: string): Promise<string> {
    const path = join(scaffold.workspaceCwd, name)
    await mkdir(path, { recursive: true })
    return path
  }

  /** The folders the Host stores for a Workspace, the main folder first. */
  function storedFolders(scaffold: WebScaffold, project: Workspace): string[] {
    return scaffold.ctx.workspaceRegistry.environments.require(project.defaultEnvironmentId).resources.map(resource => resource.path)
  }

  /** The New Session page's Workspace chip. */
  const projectChip = (page: Page): Locator => page.getByRole('button', { name: 'Choose workspace', exact: true })

  /**
   * Wait until the composer holds the keyboard. A Session switch focuses it,
   * and one that lands late would take the focus out of a menu or a path editor.
   */
  async function composerFocused(page: Page): Promise<void> {
    await expect.poll(
      () => page.locator('[data-composer-input][contenteditable="true"]').evaluate(element => element === document.activeElement),
      WAIT,
    ).toBe(true)
  }

  /** The Session the main view shows, read from the selected sidebar row. */
  async function shownSession(page: Page): Promise<SessionId | undefined> {
    const selected = page.locator('[role="treeitem"][aria-selected="true"]')
    if (await selected.count() !== 1) return undefined
    const key = await selected.getAttribute('data-row-key')
    return key?.startsWith('session:') === true ? brandString<SessionId>(key.slice('session:'.length)) : undefined
  }

  /** Wait until the main view shows a Session created in `cwd`, and return it. */
  async function shownSessionIn(world: World<unknown>, cwd: string): Promise<SessionId> {
    let shown: SessionId | undefined
    await expect.poll(async () => {
      shown = await shownSession(world.page)
      return shown === undefined ? undefined : world.scaffold.ctx.sessions.get(shown)?.header.cwd
    }, WAIT).toBe(cwd)
    if (shown === undefined) throw new Error(`no Session in ${cwd} is shown`)
    return shown
  }

  /** The stored log of a blank Session: no turn, so no environment record yet, and no directory change. */
  const BLANK = { environmentChanges: 0, directoryChanges: 0, turns: 0 }

  /** How many events a Session's stored log holds of each kind a folder change could add. */
  async function storedLog(
    scaffold: WebScaffold, id: SessionId,
  ): Promise<{ environmentChanges: number; directoryChanges: number; turns: number }> {
    const events = await readPersistedEvents(scaffold, id)
    return {
      environmentChanges: events.filter(event => event.type === 'environment/change').length,
      directoryChanges: events.filter(event => event.type === 'workspace-root/change').length,
      turns: events.filter(event => event.type === 'turn/start').length,
    }
  }

  /** Press one of a sidebar Workspace row's actions, which show while the row is hovered. */
  async function pressProjectRowAction(page: Page, projectId: string, name: string): Promise<void> {
    const row = page.locator(`[data-row-key="workspace:${projectId}"]`)
    const action = row.getByRole('button', { name, exact: true })
    // A list update can replace the row before its hover-only button shows.
    await expect.poll(async () => {
      await row.hover()
      return action.isVisible()
    }, WAIT).toBe(true)
    await action.click()
  }

  /** Open the Edit workspace dialog from a sidebar Workspace row's menu. */
  async function openEditProject(page: Page, project: Workspace, title = project.title): Promise<Locator> {
    await pressProjectRowAction(page, project.id, `Workspace actions for ${title}`)
    await page.getByRole('menuitem', { name: 'Edit workspace…', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Edit workspace', exact: true })
    await dialog.waitFor(WAIT)
    return dialog
  }

  /** Open a Session from its sidebar row, expanding collapsed groups until the row shows. */
  async function openSession(page: Page, id: SessionId): Promise<void> {
    const row = page.locator(`[data-row-key="session:${id}"]`)
    await expect.poll(async () => {
      if (await row.isVisible()) return true
      const collapsed = page.locator('[role="tree"][aria-label="Sessions"] [role="treeitem"][aria-expanded="false"]').first()
      if (await collapsed.count() > 0) await collapsed.click()
      return row.isVisible()
    }, WAIT).toBe(true)
    await row.click()
    await page.locator(`[data-conversation-session="${id}"]`).getByText('DONE', { exact: true }).waitFor(WAIT)
  }

  /** Show the Session panel of the open Session, and return its Environment section. */
  async function showEnvironmentSection(page: Page): Promise<Locator> {
    const toggle = page.locator('[data-session-panel-toggle]')
    await toggle.waitFor(WAIT)
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    const section = page.locator('[data-session-panel] [data-session-panel-section="environment"]')
    await section.waitFor(WAIT)
    return section
  }

  /** Reload the page and wait for the frame; the reload's own connection loss is no tripwire. */
  async function reload(world: World<unknown>): Promise<void> {
    const warningStart = world.tripwire.warnings.length
    await world.page.reload({ waitUntil: 'load' })
    await world.page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    acknowledgeReloadConnectionLoss(world.tripwire, warningStart)
  }

  /** Answer the open directory dialog with one existing directory. */
  async function chooseDirectory(page: Page, path: string): Promise<void> {
    const dialog = page.getByRole('dialog', { name: 'Select folder', exact: true })
    await dialog.waitFor(WAIT)
    await dialog.getByRole('button', { name: 'Edit path', exact: true }).click()
    const pathInput = dialog.locator('input[aria-label="Edit path"]')
    await pathInput.fill(path)
    // Enter's keydown can retire the editor before keyup; target the focused keyboard, not that retiring node.
    await page.keyboard.press('Enter')
    await pathInput.waitFor({ state: 'detached', ...WAIT })
    await dialog.getByRole('button', { name: 'Edit path', exact: true }).waitFor()
    await dialog.getByRole('button', { name: 'Open', exact: true }).click()
    await dialog.waitFor({ state: 'hidden', ...WAIT })
  }

  /** Add one existing directory to the open Edit workspace dialog's folder list. */
  async function addFolder(dialog: Locator, path: string): Promise<void> {
    await dialog.getByRole('button', { name: 'Add folder', exact: true }).click()
    await chooseDirectory(dialog.page(), path)
  }

  /** The folder rows of the Edit workspace dialog, in order. */
  async function folderRows(dialog: Locator): Promise<FolderRow[]> {
    const rows = dialog.locator('[data-project-folder]')
    const described: FolderRow[] = []
    for (let index = 0; index < await rows.count(); index++) {
      const row = rows.nth(index)
      const remove = row.getByRole('button', { name: /^Remove / })
      described.push({
        name: (await remove.getAttribute('aria-label'))?.replace(/^Remove /, '') ?? '',
        main: await row.getByText('Main folder', { exact: true }).count() === 1,
        canBecomeMain: await row.getByRole('button', { name: 'Set as main folder', exact: true }).count() === 1,
        removable: await remove.isEnabled(),
      })
    }
    return described
  }

  it('opens Edit workspace from the Workspace row menu, adds a folder, and keeps the saved list', async () => {
    const world = await openWorld(async (scaffold) => {
      const alpha = await scaffold.ctx.workspaceRegistry.create(await folder(scaffold, 'alpha'))
      return { alpha, library: await folder(scaffold, 'shared-lib') }
    })
    const { scaffold, page, seeded: { alpha, library } } = world
    const alphaPath = workspaceMainDirectory(scaffold, alpha)
    await steps(world, 'web-e2e-project-folders-add', async () => {
      await projectChip(page).getByText('alpha', { exact: true }).waitFor(WAIT)
      await composerFocused(page)
      const first = await shownSessionIn(world, alphaPath)
      await expect.poll(() => storedLog(scaffold, first), WAIT).toEqual(BLANK)

      // A Workspace with one folder: the row carries no mark, and the last folder cannot be removed.
      const dialog = await openEditProject(page, alpha)
      const name = dialog.getByRole('textbox', { name: 'Workspace name', exact: true })
      const save = dialog.getByRole('button', { name: 'Save', exact: true })
      expect(await name.inputValue()).toBe('alpha')
      expect(await folderRows(dialog)).toEqual([{ name: 'alpha', main: false, canBecomeMain: false, removable: false }])

      // A second folder: the first one is marked as the main folder, and either can go.
      await addFolder(dialog, library)
      await expect.poll(() => folderRows(dialog), WAIT).toEqual([
        { name: 'alpha', main: true, canBecomeMain: false, removable: true },
        { name: 'shared-lib', main: false, canBecomeMain: true, removable: true },
      ])
      // Each row shows its folder's parent with the account home abbreviated, a spelling the capture does not
      // tokenize by itself when the scaffold's root folder is inside the home folder.
      await compareOrRefreshGolden(
        join(EXPECTED_DIR, 'edit-project-dialog.expected.md'),
        await captureStableAria(page, '[role="dialog"][aria-label="Edit workspace"]', scaffold.workspaceCwd, {
          replacements: [[abbreviateHomePath(scaffold.workspaceCwd, homedir()), '{{cwd}}']],
        }), MODE,
      )
      // A folder picked twice is listed once.
      await addFolder(dialog, library)
      expect((await folderRows(dialog)).map(row => row.name)).toEqual(['alpha', 'shared-lib'])
      // Nothing is written before Save.
      expect(storedFolders(scaffold, alpha)).toEqual([alphaPath])
      await save.click()
      await dialog.waitFor({ state: 'hidden', ...WAIT })
      expect(storedFolders(scaffold, alpha)).toEqual([alphaPath, library])
      expect(alpha.title).toBe('alpha')
      // The main folder stayed, so the page keeps its blank Session, and the write added nothing to that Session's log.
      expect(await shownSessionIn(world, alphaPath)).toBe(first)
      expect(await storedLog(scaffold, first)).toEqual(BLANK)
      expect([...alpha.sessionIds]).toEqual([first])

      // The saved list is what the dialog opens with, in this page and in a reloaded one.
      const reopened = await openEditProject(page, alpha)
      expect((await folderRows(reopened)).map(row => row.name)).toEqual(['alpha', 'shared-lib'])
      await reopened.getByRole('button', { name: 'Cancel', exact: true }).click()
      await reopened.waitFor({ state: 'hidden', ...WAIT })
      await reload(world)
      await composerFocused(page)
      const reloaded = await openEditProject(page, alpha)
      await expect.poll(async () => (await folderRows(reloaded)).map(row => row.name), WAIT).toEqual(['alpha', 'shared-lib'])

      // Removing the second folder leaves the last one, which cannot be removed.
      await reloaded.getByRole('button', { name: 'Remove shared-lib', exact: true }).click()
      await expect.poll(() => folderRows(reloaded), WAIT).toEqual([
        { name: 'alpha', main: false, canBecomeMain: false, removable: false },
      ])
      await reloaded.getByRole('button', { name: 'Save', exact: true }).click()
      await reloaded.waitFor({ state: 'hidden', ...WAIT })
      expect(storedFolders(scaffold, alpha)).toEqual([alphaPath])
    })
  })

  it('makes another folder the main folder and starts the New Session page there', async () => {
    const world = await openWorld(async (scaffold) => {
      const registry = scaffold.ctx.workspaceRegistry
      const alpha = await registry.create(await folder(scaffold, 'alpha'))
      const staging = await folder(scaffold, 'staging')
      await registry.environments.setResources(alpha.defaultEnvironmentId, dirs(workspaceMainDirectory(scaffold, alpha), staging))
      return { alpha, staging }
    })
    const { scaffold, page, seeded: { alpha, staging } } = world
    const alphaPath = workspaceMainDirectory(scaffold, alpha)
    await steps(world, 'web-e2e-project-folders-main', async () => {
      await projectChip(page).getByText('alpha', { exact: true }).waitFor(WAIT)
      await composerFocused(page)
      const first = await shownSessionIn(world, alphaPath)
      await expect.poll(() => storedLog(scaffold, first), WAIT).toEqual(BLANK)

      const dialog = await openEditProject(page, alpha)
      expect((await folderRows(dialog)).map(row => ({ name: row.name, main: row.main }))).toEqual([
        { name: 'alpha', main: true }, { name: 'staging', main: false },
      ])
      await dialog.locator('[data-project-folder]').nth(1).getByRole('button', { name: 'Set as main folder', exact: true }).click()
      await expect.poll(() => folderRows(dialog), WAIT).toEqual([
        { name: 'staging', main: true, canBecomeMain: false, removable: true },
        { name: 'alpha', main: false, canBecomeMain: true, removable: true },
      ])
      expect(storedFolders(scaffold, alpha)).toEqual([alphaPath, staging])
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await dialog.waitFor({ state: 'hidden', ...WAIT })
      expect(storedFolders(scaffold, alpha)).toEqual([staging, alphaPath])

      // A blank Session stays in the folder it was created in, so the page shows the Workspace's blank Session for the new main folder.
      const second = await shownSessionIn(world, staging)
      expect(second).not.toBe(first)
      expect(scaffold.ctx.workspaceRegistry.resolveBySession(second)?.id).toBe(alpha.id)
      expect(await projectChip(page).innerText()).toBe('alpha')
      expect(scaffold.ctx.sessions.get(first)?.header.cwd).toBe(alphaPath)
      expect(await storedLog(scaffold, first)).toEqual(BLANK)
      await composerFocused(page)

      // New Session and a reload both stay in the main folder.
      const creation = page.waitForResponse('**/api/session/create')
      await pressProjectRowAction(page, alpha.id, 'New session in alpha')
      const created = await (await creation).json() as { result: { ok: boolean; value: { sessionId: string } } }
      expect(created.result).toMatchObject({ ok: true, value: { sessionId: second } })
      await reload(world)
      expect(await shownSessionIn(world, staging)).toBe(second)
      expect([...alpha.sessionIds].sort()).toEqual([first, second].sort())
    })
  })

  it('keeps the dialog open with the reason when the Host refuses the folder list', async () => {
    const world = await openWorld(async (scaffold) => {
      const alpha = await scaffold.ctx.workspaceRegistry.create(await folder(scaffold, 'alpha'))
      return { alpha, vanishing: await folder(scaffold, 'vanishing') }
    })
    const { scaffold, page, seeded: { alpha, vanishing } } = world
    const alphaPath = workspaceMainDirectory(scaffold, alpha)
    await steps(world, 'web-e2e-project-folders-refused', async () => {
      await projectChip(page).getByText('alpha', { exact: true }).waitFor(WAIT)
      await composerFocused(page)
      const dialog = await openEditProject(page, alpha)
      await addFolder(dialog, vanishing)
      await expect.poll(async () => (await folderRows(dialog)).map(row => row.name), WAIT).toEqual(['alpha', 'vanishing'])
      // The directory disappears between the pick and the save, so the Host refuses the list.
      await rm(vanishing, { recursive: true })
      const save = dialog.getByRole('button', { name: 'Save', exact: true })
      await save.click()
      const alert = dialog.getByRole('alert')
      await alert.waitFor(WAIT)
      expect(await alert.count()).toBe(1)
      // After the refusal the dialog asks the Host about the edited list, which marks the folder that is gone.
      // The reason is the dialog's own sentence, not the Host's text, and points at the tag.
      const gone = dialog.locator('[data-project-folder][data-unavailable]')
      await gone.waitFor(WAIT)
      expect(await dialog.locator('[data-project-folder]').evaluateAll(rows => rows.map(row => row.hasAttribute('data-unavailable')))).toEqual([false, true])
      expect(await gone.getByText('Unavailable', { exact: true }).getAttribute('title')).toBe('This folder is missing or is not a folder')
      expect(await gone.getByRole('button', { name: 'Set as main folder', exact: true }).isDisabled()).toBe(true)
      expect(await alert.innerText()).toBe('A folder marked Unavailable is missing or is not a folder. Remove it and try again.')
      expect(await dialog.isVisible()).toBe(true)
      expect((await folderRows(dialog)).map(row => row.name)).toEqual(['alpha', 'vanishing'])
      expect(storedFolders(scaffold, alpha)).toEqual([alphaPath])

      // Changing the list withdraws the reason, and the form is usable again.
      await dialog.getByRole('button', { name: 'Remove vanishing', exact: true }).click()
      await expect.poll(() => alert.count(), WAIT).toBe(0)
      expect(await save.isEnabled()).toBe(true)
      await save.click()
      await dialog.waitFor({ state: 'hidden', ...WAIT })
      expect(storedFolders(scaffold, alpha)).toEqual([alphaPath])

      // A write names each resource's kind. The Gateway refuses a kind the wire type does not hold, and
      // the environment keeps its resources.
      const owner = new Peer(scaffold.ctx, { principal: { kind: 'owner' } })
      onTestFinished(() => owner.dispose())
      const write = (resources: readonly object[]): Promise<unknown> => scaffold.ctx.typertGateway.invoke({
        peer: owner, namespace: 'workspace', method: 'updateEnvironment',
        args: { request: { environmentId: alpha.defaultEnvironmentId, resources } },
      })
      await expect(write([{ kind: 'volume', path: alphaPath }])).rejects.toMatchObject({ code: 'gateway/input-invalid' })
      await expect(write([{ path: alphaPath }])).rejects.toMatchObject({ code: 'gateway/input-invalid' })
      expect(storedFolders(scaffold, alpha)).toEqual([alphaPath])
      await expect(write([{ kind: 'dir', path: alphaPath }])).resolves.toMatchObject({
        environment: { environmentId: alpha.defaultEnvironmentId, resources: [{ kind: 'dir', path: alphaPath }] },
      })
      // The folder check takes the same resources: it answers for a list nothing stores, and the Gateway
      // refuses another kind before the registry is asked.
      const check = (resources: readonly object[]): Promise<unknown> => scaffold.ctx.typertGateway.invoke({
        peer: owner, namespace: 'workspace', method: 'checkResources', args: { request: { resources } },
      })
      await expect(check(dirs(vanishing, alphaPath))).resolves.toEqual({ unavailable: dirs(vanishing) })
      await expect(check([{ kind: 'volume', path: alphaPath }])).rejects.toMatchObject({ code: 'gateway/input-invalid' })
    })
  })

  it('saves a new name and a new folder list together', async () => {
    const world = await openWorld(async (scaffold) => {
      const alpha = await scaffold.ctx.workspaceRegistry.create(await folder(scaffold, 'alpha'))
      return { alpha, docs: await folder(scaffold, 'docs') }
    })
    const { scaffold, page, seeded: { alpha, docs } } = world
    const alphaPath = workspaceMainDirectory(scaffold, alpha)
    await steps(world, 'web-e2e-project-folders-rename', async () => {
      await projectChip(page).getByText('alpha', { exact: true }).waitFor(WAIT)
      await composerFocused(page)
      const first = await shownSessionIn(world, alphaPath)

      const dialog = await openEditProject(page, alpha)
      await addFolder(dialog, docs)
      await expect.poll(async () => (await folderRows(dialog)).map(row => row.name), WAIT).toEqual(['alpha', 'docs'])
      const name = dialog.getByRole('textbox', { name: 'Workspace name', exact: true })
      await name.fill('Alpha service')
      // Enter in the name field saves the whole form.
      await name.press('Enter')
      await dialog.waitFor({ state: 'hidden', ...WAIT })
      expect(alpha.title).toBe('Alpha service')
      expect(storedFolders(scaffold, alpha)).toEqual([alphaPath, docs])
      await projectChip(page).getByText('Alpha service', { exact: true }).waitFor(WAIT)
      await page.locator(`[data-row-key="workspace:${alpha.id}"]`).getByText('Alpha service', { exact: true }).waitFor(WAIT)
      expect(await shownSessionIn(world, alphaPath)).toBe(first)

      // The dialog opens with both as saved.
      const reopened = await openEditProject(page, alpha, 'Alpha service')
      expect(await reopened.getByRole('textbox', { name: 'Workspace name', exact: true }).inputValue()).toBe('Alpha service')
      expect((await folderRows(reopened)).map(row => row.name)).toEqual(['alpha', 'docs'])
      await reopened.getByRole('button', { name: 'Cancel', exact: true }).click()
      await reopened.waitFor({ state: 'hidden', ...WAIT })
    })
  })

  it('names the Workspace and the folders in the Session panel and opens Edit workspace from the Workspace row', async () => {
    const seedId = brandString<SessionId>('project-folders-panel')
    const strayId = brandString<SessionId>('project-folders-ungrouped')
    const world = await openWorld(async (scaffold) => {
      const registry = scaffold.ctx.workspaceRegistry
      // A seeded Session works in the scaffold's root folder, so the Workspace starts there.
      const project = await registry.create(scaffold.workspaceCwd, 'Service')
      const docs = await folder(scaffold, 'docs')
      await registry.environments.setResources(project.defaultEnvironmentId, dirs(scaffold.workspaceCwd, docs))
      // The recording names the environment it followed; this Host stores the Workspace's one under another id.
      const recording = await readFile(await selectedSessionFixture(TURN_SEED), 'utf8')
      const record = { id: project.defaultEnvironmentId }
      if (recording.split(RECORDED_ENVIRONMENT).length !== 2) throw new Error('the seed fixture no longer names exactly one environment')
      const named = JSON.stringify({ type: 'environment/change', data: record })
      await seedSession(scaffold, recording.replace(RECORDED_ENVIRONMENT, named), seedId)
      await project.attachSession(seedId)
      // The same recording once more, as a Session no Workspace lists.
      await seedSession(scaffold, recording, strayId)
      return { project, record, docs }
    })
    const { scaffold, page, seeded: { project, record, docs } } = world
    await steps(world, 'web-e2e-project-folders-panel', async () => {
      // The Session's main folder is the scaffold's root folder, so the row also shows that folder's parent,
      // which the capture does not tokenize by itself.
      const shownRoot = abbreviateHomePath(scaffold.workspaceCwd, homedir())
      const rowKinds = (section: Locator): Promise<string[]> => section.locator('[data-session-panel-row]').evaluateAll(rows =>
        rows.map(row => row.hasAttribute('data-session-panel-environment') ? 'project' : 'folder'))

      await openSession(page, seedId)
      const section = await showEnvironmentSection(page)
      const projectRow = section.locator('[data-session-panel-environment]')
      const mainFolder = section.locator('[data-session-panel-project]')
      // The row of the Workspace that lists the Session leads; the folder row names the folder the Session was created in.
      await expect.poll(() => rowKinds(section), WAIT).toEqual(['project', 'folder'])
      expect(await projectRow.getByText('Service', { exact: true }).count()).toBe(1)
      expect(await mainFolder.getByText(basename(shownRoot), { exact: true }).count()).toBe(1)
      // The Session's log names the Workspace's environment, which holds a second folder. The main folder row
      // counts it in place of its own parent folder and lists it once the row is pressed.
      const recorded = (await readPersistedEvents(scaffold, seedId))
        .flatMap(event => event.type === 'environment/change' ? [event.data] : [])
      expect(recorded).toEqual([record])
      expect(storedFolders(scaffold, project)).toEqual([scaffold.workspaceCwd, docs])
      expect(await mainFolder.getByText('+1', { exact: true }).count()).toBe(1)
      expect(await mainFolder.getByText(dirname(shownRoot), { exact: true }).count()).toBe(0)
      expect(await section.getByText('docs', { exact: true }).count()).toBe(0)
      const expand = mainFolder.getByRole('button', { name: `Main folder ${basename(shownRoot)}, and 1 more`, exact: true })
      expect(await expand.getAttribute('aria-expanded')).toBe('false')
      expect(await expand.evaluate(node => getComputedStyle(node).cursor)).toBe('pointer')
      await expand.click()
      await expect.poll(() => rowKinds(section), WAIT).toEqual(['project', 'folder', 'folder'])
      const otherFolder = section.locator('[data-session-panel-folder]')
      expect(await otherFolder.getByText('docs', { exact: true }).count()).toBe(1)
      // The other folder hangs off a tree line: the trunk runs under the main folder's icon outside the
      // indented child row, turns to meet the last child row's start edge, and its icon stays left of the main folder's name.
      const tree = await section.evaluate((node) => {
        const main = node.querySelector('[data-session-panel-project]')!
        const other = node.querySelector('[data-session-panel-folder]')!
        const left = (element: Element): number => element.getBoundingClientRect().left - main.getBoundingClientRect().left
        const mainIcon = main.querySelector('[data-row-part="icon"]')!
        const branch = getComputedStyle(other, '::before')
        const otherRow = left(other)
        const trunk = otherRow + Number.parseFloat(branch.left)
        return {
          mainIconLeft: left(mainIcon),
          mainIconRight: left(mainIcon) + mainIcon.getBoundingClientRect().width,
          mainName: left(main.querySelector('[data-row-part="content"]')!),
          otherRow,
          otherIcon: left(other.querySelector('[data-row-part="icon"]')!),
          trunk,
          branchEnd: trunk + Number.parseFloat(branch.width),
          line: branch.borderInlineStartWidth,
          turn: branch.borderBlockEndWidth,
          // One pseudo-element draws the trunk and the final turn; no ::after is used.
          after: getComputedStyle(other, '::after').content,
        }
      })
      expect(tree.trunk).toBeGreaterThan(tree.mainIconLeft)
      expect(tree.trunk).toBeLessThan(tree.mainIconRight)
      expect(tree.branchEnd).toBeCloseTo(tree.otherRow, 1)
      expect(tree.branchEnd).toBeLessThan(tree.otherIcon)
      expect(tree.otherIcon).toBeLessThan(tree.mainName)
      expect(tree).toMatchObject({ line: '1px', turn: '1px', after: 'none' })
      expect(await expand.getAttribute('aria-expanded')).toBe('true')
      // The Edit workspace button shows without its row being hovered.
      await page.mouse.move(5, 5)
      const edit = projectRow.getByRole('button', { name: 'Edit workspace', exact: true })
      expect(await edit.isVisible()).toBe(true)
      expect(await projectRow.locator('[data-row-part="menu"]').evaluate(part => getComputedStyle(part).opacity)).toBe('1')
      await compareOrRefreshGolden(
        join(EXPECTED_DIR, 'panel-environment.expected.md'),
        await captureStableAria(page, '[data-session-panel] [data-session-panel-section="environment"]', scaffold.workspaceCwd, {
          replacements: [[shownRoot, '{{cwd}}'], [dirname(shownRoot), '{{parent}}']],
        }), MODE,
      )

      // Each row's tooltip says what the row names.
      const tooltip = page.getByRole('tooltip')
      await projectRow.getByText('Service', { exact: true }).hover()
      await tooltip.filter({ hasText: 'Workspace environment' }).filter({ hasText: 'Service' }).waitFor(WAIT)
      await expand.hover()
      await tooltip.filter({ hasText: 'Main folder' }).filter({ hasText: shownRoot }).waitFor(WAIT)
      await otherFolder.getByText('docs', { exact: true }).hover()
      await tooltip.filter({ hasText: 'Folder' }).filter({ hasText: abbreviateHomePath(docs, homedir()) }).waitFor(WAIT)
      await page.mouse.move(5, 5)
      await tooltip.waitFor({ state: 'detached', ...WAIT })
      // The next press hides the other folder again.
      await expand.click()
      await expect.poll(() => rowKinds(section), WAIT).toEqual(['project', 'folder'])

      // The button opens the dialog of the Workspace that lists the Session.
      await edit.click()
      const dialog = page.getByRole('dialog', { name: 'Edit workspace', exact: true })
      await dialog.waitFor(WAIT)
      expect(await dialog.getByRole('textbox', { name: 'Workspace name', exact: true }).inputValue()).toBe('Service')
      expect((await folderRows(dialog)).map(row => ({ name: row.name, main: row.main }))).toEqual([
        { name: basename(shownRoot), main: true }, { name: 'docs', main: false },
      ])
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await dialog.waitFor({ state: 'hidden', ...WAIT })
      expect(project.title).toBe('Service')

      // The second folder disappears from the Host. The Host watches no folder, so the rows ask about their
      // folders when the window comes back to the front. The reader closed the list above, so the answer does
      // not open it: the count asks for attention instead, in its badge and in the button's name.
      await rm(docs, { recursive: true })
      await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
      const toggle = mainFolder.locator('button[data-row-part="body"]')
      const count = mainFolder.locator('[data-folder-badge="count"]')
      await expect.poll(() => count.getAttribute('data-attention'), WAIT).toBe('')
      expect(await toggle.getAttribute('aria-label')).toBe(`Main folder ${basename(shownRoot)}, and 1 more, 1 unavailable`)
      expect(await toggle.getAttribute('aria-expanded')).toBe('false')
      expect(await rowKinds(section)).toEqual(['project', 'folder'])
      // The attention badge shares the count's capsule and differs in its tint.
      const badge = (locator: Locator): Promise<{ radius: string; height: string; background: string }> => locator.evaluate((node) => {
        const style = getComputedStyle(node)
        return { radius: style.borderTopLeftRadius, height: style.height, background: style.backgroundColor }
      })
      const attentionCount = await badge(count)
      expect(attentionCount).toMatchObject({ radius: '999px', height: '16px' })

      // Rows that mount anew follow the answer: the list opens by itself, and the folder is marked on its own
      // row, with the badge in place of its parent folder.
      await openSession(page, strayId)
      await showEnvironmentSection(page)
      await openSession(page, seedId)
      await showEnvironmentSection(page)
      await otherFolder.getByText('Unavailable', { exact: true }).waitFor(WAIT)
      expect(await toggle.getAttribute('aria-expanded')).toBe('true')
      const marked = (): Promise<boolean[]> => section.locator('[data-session-panel-row]').evaluateAll(rows => rows.map(row => row.hasAttribute('data-unavailable')))
      expect(await marked()).toEqual([false, false, true])
      expect(await mainFolder.getByText('Unavailable', { exact: true }).count()).toBe(0)
      expect(await otherFolder.getByText(dirname(abbreviateHomePath(docs, homedir())), { exact: true }).count()).toBe(0)
      expect(await badge(otherFolder.locator('[data-folder-badge="unavailable"]'))).toEqual(attentionCount)
      await compareOrRefreshGolden(
        join(EXPECTED_DIR, 'panel-environment-unavailable.expected.md'),
        await captureStableAria(page, '[data-session-panel] [data-session-panel-section="environment"]', scaffold.workspaceCwd, {
          replacements: [[shownRoot, '{{cwd}}'], [dirname(shownRoot), '{{parent}}']],
        }), MODE,
      )
      await otherFolder.getByText('docs', { exact: true }).hover()
      await tooltip.filter({ hasText: 'Folder unavailable' }).filter({ hasText: abbreviateHomePath(docs, homedir()) }).waitFor(WAIT)
      await page.mouse.move(5, 5)
      await tooltip.waitFor({ state: 'detached', ...WAIT })
      await toggle.click()
      await expect.poll(() => rowKinds(section), WAIT).toEqual(['project', 'folder'])
      expect(await marked()).toEqual([false, false])
      expect(await count.getAttribute('data-attention')).toBe('')

      // The dialog marks the same folder as it opens: it cannot become the main folder, and removing it saves.
      await edit.click()
      await dialog.waitFor(WAIT)
      const gone = dialog.locator('[data-project-folder][data-unavailable]')
      await gone.waitFor(WAIT)
      expect(await gone.getByText('Unavailable', { exact: true }).count()).toBe(1)
      // The dialog draws the same badge as the panel.
      expect(await badge(gone.getByText('Unavailable', { exact: true }))).toEqual(attentionCount)
      expect(await gone.getByRole('button', { name: 'Set as main folder', exact: true }).isDisabled()).toBe(true)
      expect(await dialog.getByRole('alert').count()).toBe(0)
      await compareOrRefreshGolden(
        join(EXPECTED_DIR, 'edit-project-dialog-unavailable.expected.md'),
        await captureStableAria(page, '[role="dialog"][aria-label="Edit workspace"]', scaffold.workspaceCwd, {
          replacements: [[shownRoot, '{{cwd}}'], [dirname(shownRoot), '{{parent}}']],
        }), MODE,
      )
      await dialog.getByRole('button', { name: 'Remove docs', exact: true }).click()
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await dialog.waitFor({ state: 'hidden', ...WAIT })
      expect(storedFolders(scaffold, project)).toEqual([scaffold.workspaceCwd])
      // With one folder left, the main folder row shows its parent folder again.
      await expect.poll(() => mainFolder.getByText('+1', { exact: true }).count(), WAIT).toBe(0)
      expect(await mainFolder.getByText(dirname(shownRoot), { exact: true }).count()).toBe(1)

      // A Session no Workspace lists has no Workspace row; its folder row stays, with the parent folder and no count.
      await openSession(page, strayId)
      const straySection = await showEnvironmentSection(page)
      await expect.poll(() => rowKinds(straySection), WAIT).toEqual(['folder'])
      expect(await straySection.getByRole('button', { name: 'Edit workspace', exact: true }).count()).toBe(0)
      expect(await straySection.locator('[data-session-panel-project]').getByText(basename(shownRoot), { exact: true }).count()).toBe(1)
      expect(await straySection.locator('[data-session-panel-project]').getByText(dirname(shownRoot), { exact: true }).count()).toBe(1)
      expect(await straySection.locator('[data-session-panel-project] button[data-row-part="body"]').count()).toBe(0)
    })
  })

  it('opens the Workspace a picked folder already is the main folder of, without asking', async () => {
    const world = await openWorld(async (scaffold) => {
      const registry = scaffold.ctx.workspaceRegistry
      const alpha = await registry.create(await folder(scaffold, 'alpha'))
      const beta = await registry.create(await folder(scaffold, 'beta'))
      return { alpha, beta }
    })
    const { scaffold, page, seeded: { alpha, beta } } = world
    const registry = scaffold.ctx.workspaceRegistry
    const alphaPath = workspaceMainDirectory(scaffold, alpha)
    const betaPath = workspaceMainDirectory(scaffold, beta)
    await steps(world, 'web-e2e-project-folders-existing', async () => {
      // Startup opens the newest Workspace.
      await projectChip(page).getByText('beta', { exact: true }).waitFor(WAIT)
      await composerFocused(page)
      const betaSession = await shownSessionIn(world, betaPath)

      // From the sidebar header.
      await page.getByRole('button', { name: 'Add workspace', exact: true }).click()
      await chooseDirectory(page, alphaPath)
      await projectChip(page).getByText('alpha', { exact: true }).waitFor(WAIT)
      const alphaSession = await shownSessionIn(world, alphaPath)
      expect(registry.resolveBySession(alphaSession)?.id).toBe(alpha.id)
      expect(await page.getByRole('dialog').count()).toBe(0)
      expect(registry.list().map(project => project.id)).toEqual([beta.id, alpha.id])
      await composerFocused(page)

      // From the Workspace menu, whose rows only pick a Workspace.
      await projectChip(page).click()
      const menu = page.locator('[data-menu-material]').filter({ has: page.getByRole('menuitem', { name: 'Add workspace…', exact: true }) })
      await menu.waitFor(WAIT)
      expect(await menu.getByRole('menuitem').allTextContents()).toEqual(['beta', 'alpha', 'Add workspace…'])
      expect(await menu.getByRole('button').count()).toBe(0)
      await menu.getByRole('menuitem', { name: 'Add workspace…', exact: true }).click()
      await chooseDirectory(page, betaPath)
      await projectChip(page).getByText('beta', { exact: true }).waitFor(WAIT)
      expect(await shownSessionIn(world, betaPath)).toBe(betaSession)
      expect(await page.getByRole('dialog').count()).toBe(0)
      expect(registry.list().map(project => project.id)).toEqual([beta.id, alpha.id])
      expect([...alpha.sessionIds]).toEqual([alphaSession])
      expect([...beta.sessionIds]).toEqual([betaSession])
    })
  })
})
