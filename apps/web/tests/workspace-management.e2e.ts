// Web e2e scenarios: workspace management — adding a workspace through the
// composed directory dialog (its own New folder affordance is the product's
// one creation route), the dialog's path editor walking the panes with the
// typed draft, same-basename directory adoption, the rename round
// trip over the real wire (workspace.rename RPC + durable registry), the
// duplicate-name pre-check, the
// flat "In one list" and opt-in Workspace tree views with persisted grouping, the session
// hover card and row action menu, and the session archive round trip (row
// menu → workspace.archiveSession RPC → durable global set → row hidden
// across reload). Zero model calls: workspace.create/rename/archiveSession
// are host RPCs with no model involvement, and the one session row the
// flat/hover/menu/archive scenarios need comes from a seeded fixture (the
// seeded-history seed reused verbatim — no new recording).
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join, sep } from 'node:path'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { checkSessionLog, type SessionId } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'
import { logPath } from '../../../packages/session/session-persistence-jsonl/src/format.ts'
import {
  acknowledgeReloadConnectionLoss, assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, readPersistedEvents, seedSession, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/workspace-management', import.meta.url))
// The seed is another scenario's committed fixture, reused read-only: this
// spec needs any one cold session row, not new recorded content.
const SEED = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))
const MODE = webSnapshotMode()
const BROWSER_EXPECTED = join(SNAPSHOT_DIR, 'directory-browser.expected.md')
const SEED_ID = 'workspace-management-web-e2e'
// Both waits exceed ui-primitives' 200ms POINTER_GRACE_MS. Keep them above
// that value if the shared setting changes.
const POINTER_TRANSIT_MS = 300
const POINTER_HOLD_MS = 600

describe('web e2e: workspace management (create / rename / grouping / hover affordances)', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let holdAttachment = false
  let releaseAttachment: (() => void) | undefined

  /**
   * Raise the region header's directory dialog and drive it to a directory via
   * the path-edit affordance. Adding is the header button's only action, so
   * the click lands in the dialog with no menu in between.
   */
  async function browseTo(path: string): Promise<Locator> {
    await page.getByRole('button', { name: 'Add workspace' }).click()
    const dialog = page.getByRole('dialog', { name: 'Select Workspace Directory' })
    await dialog.waitFor({ timeout: 10_000 })
    await dialog.getByRole('button', { name: 'Edit path' }).click()
    const pathInput = dialog.locator('input[aria-label="Edit path"]')
    await pathInput.fill(path)
    // Enter's keydown can retire the editor before keyup; target the focused keyboard, not that retiring node.
    await page.keyboard.press('Enter')
    await pathInput.waitFor({ state: 'detached', timeout: 10_000 })
    await dialog.getByRole('button', { name: 'Edit path', exact: true }).waitFor()
    return dialog
  }

  /**
   * Create a folder inside `parent` through the dialog and adopt it — the
   * product's only route to a brand-new workspace directory.
   */
  async function addNewFolderWorkspace(parent: string, name: string): Promise<void> {
    const dialog = await browseTo(parent)
    await dialog.getByRole('button', { name: 'New folder' }).click()
    await page.getByLabel('Folder name').fill(name)
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    // Creating selects the new folder in the listing; Open adopts it.
    await dialog.getByRole('button', { name: 'Open', exact: true }).click()
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
    await expect.poll(
      () => scaffold.ctx.workspaceRegistry.resolveByPath(join(parent, name)),
      { timeout: 10_000 },
    ).not.toBeUndefined()
    // Adoption also opens a blank Session. Its selected row must reach the
    // browser before a later workspace action can depend on the row positions.
    const row = page.getByRole('treeitem').filter({ hasText: name }).first()
    const section = row.locator('xpath=ancestor::*[contains(@class, "groupSection")][1]')
    await section.locator('[role="treeitem"][aria-selected="true"]').waitFor({ timeout: 10_000 })
  }

  /**
   * Adopt an existing directory. Fresh-agent callers also wait for the
   * browser's Session switch and composer focus before starting another flow.
   */
  async function adoptDirectory(path: string, options: { waitForAgent?: boolean } = {}): Promise<void> {
    const agentsBefore = scaffold.ctx.agents.list().length
    const dialog = await browseTo(path)
    await dialog.getByRole('button', { name: 'Open', exact: true }).click()
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
    await expect.poll(
      () => scaffold.ctx.workspaceRegistry.resolveByPath(path),
      { timeout: 10_000 },
    ).not.toBeUndefined()
    // First adoption births a blank Session+Agent whose workspace attach must
    // settle before a test may delete the registration; re-registration after
    // a delete mints a fresh blank Session+Agent too (no cwd-based reuse
    // exists), so callers opt in only where a fresh attach is possible.
    if (options.waitForAgent === true) {
      await expect.poll(() => scaffold.ctx.agents.list().length, { timeout: 10_000 })
        .toBeGreaterThan(agentsBefore)
      // Host publication precedes the create RPC response. A late Session
      // switch focuses the composer and cancels an open path editor on blur.
      await expect.poll(
        () => page.locator('[data-composer-input][contenteditable="true"]')
          .evaluate(element => element === document.activeElement),
        { timeout: 10_000 },
      ).toBe(true)
    }
  }

  /**
   * Reveal and click a row action, re-hovering if a projection update replaces
   * the row before its hover-only button becomes visible.
   */
  async function clickHoverAction(row: Locator, name: string): Promise<void> {
    const button = row.getByRole('button', { name })
    await expect.poll(async () => {
      await row.hover()
      return await button.isVisible()
    }, { timeout: 10_000 }).toBe(true)
    await button.click()
  }

  beforeAll(async () => {
    scaffold = await launchWebScaffold({})
    // Seed one cold session (Ungrouped bucket) for the flat view + hover card.
    const sessionCwd = join(scaffold.workspaceCwd, 'workspace')
    await mkdir(sessionCwd, { recursive: true })
    await writeFile(join(sessionCwd, 'a.txt'), 'alpha\n')
    await writeFile(join(sessionCwd, 'b.txt'), 'beta\n')
    await seedSession(scaffold, await readFile(SEED, 'utf8'), SEED_ID)
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.routeWebSocket('**/api/remote.mux', (route) => {
      const server = route.connectToServer()
      server.onMessage((message) => {
        const frame = JSON.parse(String(message)) as {
          type: string
          value?: { type: string; workspace?: { sessionIds: string[] } }
        }
        if (holdAttachment && frame.type === 'item' && frame.value?.type === 'upsert'
          && frame.value.workspace?.sessionIds.includes(SEED_ID) === true) {
          holdAttachment = false
          releaseAttachment = () => { route.send(message) }
          return
        }
        route.send(message)
      })
    })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    releaseAttachment = undefined
    await scaffold?.close()
  })

  it('adds two workspaces through the dialog, each on a folder it created', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-ws-create'))
    const add = async (name: string): Promise<void> => {
      await addNewFolderWorkspace(scaffold.workspaceCwd, name)
      // The real workspace materializes in the tree as a group row.
      await expect.poll(() => page.getByText(name, { exact: true }).count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
    }
    await add('alpha-ws')
    await add('beta-ws')
    // Durable on the host: both registered, newest first (create prepends),
    // each titled after the folder the dialog made.
    const titles = scaffold.ctx.workspaceRegistry.list().map(workspace => workspace.title)
    expect(titles.slice(0, 2)).toEqual(['beta-ws', 'alpha-ws'])
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('renames a workspace over the wire with a duplicate-name pre-check', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-ws-rename'))
    const alphaRow = page.locator('[role="treeitem"]').filter({ hasText: 'alpha-ws' }).first()
    await clickHoverAction(alphaRow, 'Workspace actions for alpha-ws')
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    const dialog = page.getByRole('dialog', { name: 'Rename workspace' })
    await dialog.waitFor({ timeout: 10_000 })
    const input = dialog.getByLabel('Workspace name')
    // Client pre-check: a name colliding with another live workspace raises
    // the inline alert and blocks the primary button before any wire call.
    await input.fill('beta-ws')
    await expect.poll(() => dialog.getByRole('alert').count(), { timeout: 5_000 }).toBe(1)
    expect(await dialog.getByRole('button', { name: 'Rename' }).isDisabled()).toBe(true)
    // A fresh name goes through workspace.rename to the durable registry.
    await input.fill('gamma-ws')
    await expect.poll(() => dialog.getByRole('alert').count(), { timeout: 5_000 }).toBe(0)
    await dialog.getByRole('button', { name: 'Rename' }).click()
    await expect.poll(() => page.getByRole('dialog', { name: 'Rename workspace' }).count(), { timeout: 10_000 }).toBe(0)
    await expect.poll(() => page.getByText('gamma-ws', { exact: true }).count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
    expect(await page.getByText('alpha-ws', { exact: true }).count()).toBe(0)
    // Host durability, then reload: the projection is rebuilt from the wire.
    expect(scaffold.ctx.workspaceRegistry.list().map(workspace => workspace.title)).toContain('gamma-ws')
    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await expect.poll(() => page.getByText('gamma-ws', { exact: true }).count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(1)
    // Session restoration focuses the composer; the Workspace list can arrive
    // first. Do not let that focus cancel the next directory dialog's path draft.
    const composer = page.locator('[data-composer-input][contenteditable="true"]')
    await expect.poll(() => composer.evaluate(element => document.activeElement === element), { timeout: 10_000 }).toBe(true)
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('deletes only the Workspace registration and keeps its current Session, folder, and log', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-ws-delete'))
    const slotConsoleErrors: string[] = []
    const transientSlotErrors: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'error' && /slot entry crashed/i.test(message.text())) {
        slotConsoleErrors.push(message.text())
      }
    })
    await page.exposeFunction('recordDshSlotError', (key: string) => {
      if (!transientSlotErrors.includes(key)) transientSlotErrors.push(key)
    })
    await page.evaluate(() => {
      const target = window as unknown as { recordDshSlotError(key: string): Promise<void> }
      const seen = new Set<string>()
      const collect = (): void => {
        for (const node of document.querySelectorAll<HTMLElement>('[data-slot-error]')) {
          const key = node.dataset.slotError ?? ''
          if (!seen.has(key)) {
            seen.add(key)
            void target.recordDshSlotError(key)
          }
        }
      }
      new MutationObserver(collect).observe(document.documentElement, { childList: true, subtree: true })
      collect()
    })
    // Register the scaffold's existing project directory through the real UI.
    await adoptDirectory(scaffold.workspaceCwd, { waitForAgent: true })
    const workspace = await scaffold.ctx.workspaceRegistry.resolveByPath(scaffold.workspaceCwd)
    if (workspace === undefined) throw new Error('GUI did not register the existing project directory')
    holdAttachment = true
    await workspace.attachSession(brandString<SessionId>(SEED_ID))
    const header = (await scaffold.ctx.sessionPersistence.list())
      .map(snapshot => snapshot.header)
      .find(candidate => candidate.id === SEED_ID)
    if (header === undefined) throw new Error('seeded Session log disappeared before deletion')
    const seededLogPath = logPath(scaffold.persistenceRoot, header.cwd, header.id, 'zstd')
    expect(await readFile(join(scaffold.workspaceCwd, 'workspace', 'a.txt'), 'utf8')).toBe('alpha\n')
    await stat(seededLogPath)

    // The attachment stream can lag the Host commit while New Session is
    // already visible. A row count or position cannot identify the seed.
    const groupRow = page.locator('[role="treeitem"]').filter({ hasText: workspace.title }).first()
    await groupRow.waitFor({ timeout: 10_000 })
    // The header row is wrapped by its HoverCard anchor span, so the section
    // is the nearest groupSection ancestor, not the immediate parent.
    const groupSection = groupRow.locator('xpath=ancestor::*[contains(@class, "groupSection")][1]')
    if (await groupRow.getAttribute('aria-expanded') !== 'true') await groupRow.click()
    const blankRow = groupSection.getByRole('treeitem', { name: 'New Session', exact: true })
    await expect.poll(() => blankRow.getAttribute('aria-selected'), { timeout: 10_000 }).toBe('true')
    // The seed is this account's only non-blank Session; its title changes on resume.
    const seededRow = groupSection.locator('[role="treeitem"][aria-selected]')
      .filter({ hasNot: page.getByText('New Session', { exact: true }) })
    await expect.poll(() => releaseAttachment, { timeout: 10_000 }).toBeDefined()
    expect(await seededRow.count()).toBe(0)
    const deliverAttachment = releaseAttachment!
    releaseAttachment = undefined
    deliverAttachment()
    await seededRow.click({ timeout: 10_000 })
    await expect.poll(() => seededRow.getAttribute('aria-selected'), { timeout: 10_000 }).toBe('true')

    await clickHoverAction(groupRow, `Workspace actions for ${workspace.title}`)
    await page.getByRole('menuitem', { name: 'Delete workspace' }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete workspace' })
    await dialog.waitFor({ timeout: 10_000 })
    const copy = await dialog.textContent()
    expect(copy).toContain('workspace list')
    expect(copy).toContain('folder and session logs will be kept')
    expect(copy).toContain('sessions will appear under Ungrouped')
    await dialog.getByRole('button', { name: 'Delete workspace' }).click()
    await expect.poll(() => dialog.count(), { timeout: 10_000 }).toBe(0)

    expect(scaffold.ctx.workspaceRegistry.get(workspace.id)).toBeUndefined()
    await expect.poll(
      () => page.getByRole('button', { name: `Workspace actions for ${workspace.title}` }).count(),
      { timeout: 10_000 },
    ).toBe(0)
    await expect.poll(() => page.getByText('Ungrouped', { exact: true }).count(), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1)
    await expect.poll(
      () => page.locator('[role="treeitem"][aria-selected="true"]').count(),
      { timeout: 10_000 },
    ).toBe(1)
    expect(await readFile(join(scaffold.workspaceCwd, 'workspace', 'a.txt'), 'utf8')).toBe('alpha\n')
    await stat(seededLogPath)
    expect((await readPersistedEvents(scaffold, brandString<SessionId>(SEED_ID))).length).toBeGreaterThan(0)

    // Re-registering the exact deleted path immediately, without a reload, is
    // a supported reversible flow. It creates a fresh Workspace id and does
    // NOT re-adopt the retained (non-blank) Session; the New Session flow
    // mints a fresh blank session and attaches it to the new registration
    // (no cwd-based blank reuse exists, so the account is never empty).
    await adoptDirectory(scaffold.workspaceCwd)
    await expect.poll(
      () => scaffold.ctx.workspaceRegistry.resolveByPath(scaffold.workspaceCwd),
      { timeout: 10_000 },
    ).not.toBeUndefined()
    const reregistered = await scaffold.ctx.workspaceRegistry.resolveByPath(scaffold.workspaceCwd)
    expect(reregistered?.id).toBeDefined()
    expect(reregistered?.id).not.toBe(workspace.id)
    await expect.poll(
      () => reregistered?.sessionIds ?? [],
      { timeout: 10_000 },
    ).not.toEqual([])
    expect(reregistered?.sessionIds).not.toContain(SEED_ID)
    await expect.poll(() => page.getByText('Ungrouped', { exact: true }).count(), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1)
    expect(await readFile(join(scaffold.workspaceCwd, 'workspace', 'a.txt'), 'utf8')).toBe('alpha\n')
    await stat(seededLogPath)

    // Restore the deleted-registry state so reload still verifies deletion
    // persistence independently of the successful re-registration above.
    if (reregistered === undefined) throw new Error('same-path re-registration did not materialize')
    await scaffold.ctx.workspaceRegistry.delete(reregistered.id)
    await expect.poll(
      () => page.getByRole('button', { name: `Workspace actions for ${reregistered.title}` }).count(),
      { timeout: 10_000 },
    ).toBe(0)

    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await expect.poll(() => page.getByText('Ungrouped', { exact: true }).count(), { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1)
    await expect.poll(
      () => page.locator('[role="treeitem"][aria-selected="true"]').count(),
      { timeout: 15_000 },
    ).toBe(1)
    expect(scaffold.ctx.workspaceRegistry.get(workspace.id)).toBeUndefined()
    expect(await readFile(join(scaffold.workspaceCwd, 'workspace', 'a.txt'), 'utf8')).toBe('alpha\n')
    await stat(seededLogPath)
    expect((await readPersistedEvents(scaffold, brandString<SessionId>(SEED_ID))).length).toBeGreaterThan(0)

    expect(transientSlotErrors).toEqual([])
    expect(slotConsoleErrors).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('reuses a deleted title for a different new directory without any transient error surface', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-ws-reuse-title'))
    const title = 'same-name'
    const oldPath = join(scaffold.workspaceCwd, 'adopted', title)
    await mkdir(oldPath, { recursive: true })
    const transientErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    await page.exposeFunction('recordDshTransientWorkspaceError', (message: string) => {
      if (!transientErrors.includes(message)) transientErrors.push(message)
    })
    await page.evaluate(() => {
      const target = window as unknown as {
        recordDshTransientWorkspaceError(message: string): Promise<void>
      }
      const collect = (): void => {
        for (const node of document.querySelectorAll<HTMLElement>('[data-slot-error], [role="alert"]')) {
          const message = node.dataset.slotError ?? node.textContent?.trim() ?? ''
          if (message !== '') void target.recordDshTransientWorkspaceError(message)
        }
      }
      new MutationObserver(collect).observe(document.documentElement, { childList: true, subtree: true })
      collect()
    })

    await adoptDirectory(oldPath)
    await expect.poll(
      () => scaffold.ctx.workspaceRegistry.resolveByPath(oldPath),
      { timeout: 10_000 },
    ).not.toBeUndefined()
    const oldWorkspace = await scaffold.ctx.workspaceRegistry.resolveByPath(oldPath)
    if (oldWorkspace === undefined) throw new Error('old same-name Workspace was not registered')

    const oldRow = page.locator('[role="treeitem"]').filter({ hasText: title }).first()
    await clickHoverAction(oldRow, `Workspace actions for ${title}`)
    await page.getByRole('menuitem', { name: 'Delete workspace' }).click()
    await page.getByRole('dialog', { name: 'Delete workspace' })
      .getByRole('button', { name: 'Delete workspace' }).click()
    await expect.poll(() => scaffold.ctx.workspaceRegistry.get(oldWorkspace.id), { timeout: 10_000 }).toBeUndefined()

    await addNewFolderWorkspace(scaffold.workspaceCwd, title)
    const fresh = scaffold.ctx.workspaceRegistry.list().find(workspace => workspace.title === title)
    expect(fresh?.id).toBeDefined()
    expect(fresh?.id).not.toBe(oldWorkspace.id)
    expect(fresh?.path).toBe(join(scaffold.workspaceCwd, title))
    expect(transientErrors).toEqual([])
    expect(consoleErrors).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('switches to the flat "In one list" view and persists the preference', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-ws-flat'))
    // Grouped default: workspace group rows render (the seeded session sits
    // under Ungrouped; the created workspaces are empty groups).
    await expect.poll(() => page.getByText('Workspaces', { exact: true }).count(), { timeout: 10_000 }).toBe(1)
    // Grouping and ordering moved into the View options menu.
    await page.getByRole('button', { name: 'View options' }).click()
    await page.getByRole('menuitem', { name: 'In one list' }).click()
    // Flat mode: the section label flips and the seeded session is a
    // top-level row with no group headers above it.
    await expect.poll(() => page.getByText('Sessions', { exact: true }).count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
    await expect.poll(() => page.getByText('Ungrouped', { exact: true }).count(), { timeout: 5_000 }).toBe(0)
    await expect.poll(() => page.locator('[role="treeitem"]').count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
    expect(await page.evaluate(() => localStorage.getItem('dsh.workspace.view.v5'))).toContain('flat')
    // Persisted across reload; then restore grouped for inter-spec hygiene.
    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await expect.poll(() => page.getByText('Ungrouped', { exact: true }).count(), { timeout: 15_000 }).toBe(0)
    await page.getByRole('button', { name: 'View options' }).click()
    await page.getByRole('menuitem', { name: 'WorkSpace', exact: true }).click()
    await expect.poll(() => page.getByText('Ungrouped', { exact: true }).count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('matches the directory-browser dialog aria golden at a staged directory', async () => {
    // A staged subtree under the scaffold cwd keeps the listing deterministic
    // (normalizeAria scrubs the cwd), and pointing the in-process host's HOME
    // at the cwd collapses the breadcrumb ancestry into the Home crumb — no
    // machine-specific path segments or real $HOME contents enter the golden.
    const staged = join(scaffold.workspaceCwd, 'browse-golden')
    await mkdir(join(staged, 'alpha'), { recursive: true })
    await mkdir(join(staged, 'beta'), { recursive: true })
    // homedir() reads HOME on POSIX and USERPROFILE on Windows: root both
    // at the scaffold cwd so the golden's ancestry collapses everywhere.
    const realHome = process.env.HOME
    const realUserProfile = process.env.USERPROFILE
    process.env.HOME = scaffold.workspaceCwd
    process.env.USERPROFILE = scaffold.workspaceCwd
    try {
      const dialog = await browseTo(staged)
      await expect.poll(() => dialog.getByText('alpha', { exact: true }).count(), { timeout: 10_000 }).toBe(1)
      const snapshot = await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd)
      await compareOrRefreshGolden(BROWSER_EXPECTED, snapshot, MODE)
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
    } finally {
      if (realHome === undefined) delete process.env.HOME
      else process.env.HOME = realHome
      if (realUserProfile === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = realUserProfile
    }
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('walks the panes with the typed path: deeper past a separator, back up on erase, whole on a miss', async () => {
    // The panes must track the draft without leaving the editor, so the
    // typed text and what is listed under it never disagree.
    // Staged by this scenario itself (mkdir is recursive and idempotent), so
    // running it alone through -t sees the same tree the assertions describe.
    const staged = join(scaffold.workspaceCwd, 'browse-golden')
    await mkdir(join(staged, 'alpha', 'only-under-alpha'), { recursive: true })
    await mkdir(join(staged, 'beta'), { recursive: true })
    const dialog = await browseTo(staged)
    await expect.poll(() => dialog.getByText('alpha', { exact: true }).count(), { timeout: 10_000 }).toBe(1)
    await dialog.getByRole('button', { name: 'Edit path' }).click()
    const path = dialog.getByLabel('Edit path')
    // A directory part no pane lists: the panes walk to it, landing the
    // ordinary two-pane Miller view (level | its children) with the editor
    // still up and the draft intact.
    await path.fill(`${join(staged, 'alpha')}${sep}`)
    await expect.poll(() => dialog.getByText('only-under-alpha', { exact: true }).count(), { timeout: 10_000 }).toBe(1)
    await expect.poll(() => dialog.getByRole('list').count(), { timeout: 10_000 }).toBe(2)
    expect(await path.inputValue()).toBe(`${join(staged, 'alpha')}${sep}`)
    // Erasing back past the separator walks the panes up, so the level being
    // typed is the last pane again (its children no longer stand to its
    // right) and the tail filters it.
    await path.fill(`${staged}${sep}al`)
    await expect.poll(() => dialog.getByText('only-under-alpha', { exact: true }).count(), { timeout: 10_000 }).toBe(0)
    expect(await dialog.getByText('alpha', { exact: true }).count()).toBe(1)
    expect(await dialog.getByText('beta', { exact: true }).count()).toBe(0)
    await expect.poll(() => dialog.getByRole('list').count(), { timeout: 10_000 }).toBe(2)
    // A tail nobody matches is a name still being spelled: the level shows
    // whole instead of emptying under it.
    await path.fill(`${staged}${sep}zzz`)
    await expect.poll(() => dialog.getByText('beta', { exact: true }).count(), { timeout: 10_000 }).toBe(1)
    expect(await dialog.getByText('alpha', { exact: true }).count()).toBe(1)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  /**
   * Expand Ungrouped and return its only non-blank session row. A selected
   * blank Session from a deleted Workspace may also be visible, without actions.
   * @returns the session row locator, already present.
   */
  async function seededSessionRow(target = page) {
    const ungroupedRow = target.getByText('Ungrouped', { exact: true }).locator('..').locator('..')
    const ungroupedSection = ungroupedRow.locator('..')
    // Initial-current auto-expansion can race this gesture; converge on
    // expanded rather than assuming which update wins first.
    await expect.poll(async () => {
      if (await ungroupedRow.getAttribute('aria-expanded') !== 'true') {
        await target.getByText('Ungrouped', { exact: true }).click()
        await target.waitForTimeout(50)
      }
      return await ungroupedRow.getAttribute('aria-expanded')
    }, { timeout: 5_000 }).toBe('true')
    // CSS includes the actions button while it is hidden until row hover.
    const rows = ungroupedSection.locator('[role="treeitem"]')
      .filter({ has: target.locator('button[aria-label^="Session actions for "]') })
    await expect.poll(() => rows.count(), { timeout: 10_000 }).toBe(1)
    return rows.first()
  }

  it('shows the session hover card after a dwell on the row', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-ws-hover'))
    // Dwell on the seeded row; the card opens after a 500ms hover delay,
    // portaled to body.
    const sessionRow = await seededSessionRow()
    const rowTitle = await sessionRow.locator('[class*="title"]').innerText()
    await sessionRow.hover()
    // Card content: the full title plus the Idle status line (no aria role —
    // text anchors are the stable selector).
    await expect.poll(() => page.getByText('Idle', { exact: true }).count(), { timeout: 5_000 }).toBeGreaterThanOrEqual(1)
    // The card is REACHABLE: it sits 8px off the row, so getting to it means
    // crossing ground that belongs to neither. Hovering it must not dismiss
    // it — the hazard this scenario pins.
    const card = page.getByRole('button', { name: `Copy: ${rowTitle}` })
    // The stylesheet anchors the card: beside the row's end edge, its top on the row's top.
    const beside = async (): Promise<{ gap: number; top: number; bottomMargin: number }> => {
      const row = await sessionRow.boundingBox()
      const box = await card.boundingBox()
      if (row === null || box === null) throw new Error('the row or its hover card has no box')
      const height = await page.evaluate(() => window.innerHeight)
      return { gap: box.x - (row.x + row.width), top: box.y - row.y, bottomMargin: height - (box.y + box.height) }
    }
    expect(await beside()).toMatchObject({ gap: 8, top: 0 })
    await card.hover()
    await page.waitForTimeout(POINTER_HOLD_MS)
    expect(await page.getByText('Idle', { exact: true }).count()).toBeGreaterThanOrEqual(1)
    // The full title is the card's primary value: activating anywhere on the
    // card writes it through the browser clipboard and localizes the success
    // feedback through the English locale seat.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    const cardHeight = (await card.boundingBox())?.height
    await card.click()
    const copied = page.getByRole('status').getByText('Copied', { exact: true })
    await copied.waitFor({ timeout: 5_000 })
    await page.waitForTimeout(POINTER_HOLD_MS)
    expect((await card.boundingBox())?.height).toBe(cardHeight)
    expect(await copied.isVisible()).toBe(true)
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(rowTitle)
    // Leaving anchor and card together closes it after the grace.
    await page.getByRole('button', { name: 'Account menu', exact: true }).hover()
    await expect.poll(() => card.count(), { timeout: 5_000 }).toBe(0)
    // In a window too short for the card below the row's top, the card keeps
    // its side and holds its bottom at the viewport's 8px margin.
    const viewport = page.viewportSize()
    const row = await sessionRow.boundingBox()
    if (viewport === null || row === null) throw new Error('no viewport or row box')
    await page.setViewportSize({ width: viewport.width, height: Math.ceil(row.y + row.height + 24) })
    try {
      await sessionRow.hover()
      await card.waitFor({ timeout: 5_000 })
      const held = await beside()
      expect(held).toMatchObject({ gap: 8, bottomMargin: 8 })
      expect(held.top).toBeLessThan(0)
      await page.mouse.move(viewport.width - 20, 4)
      await expect.poll(() => card.count(), { timeout: 5_000 }).toBe(0)
    } finally {
      await page.setViewportSize(viewport)
    }
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('keeps session details beside action tooltips with the tooltips above the card', async () => {
    const hoverPage = await newEnglishPage(browser)
    try {
      const consoleWatch = watchConsole(hoverPage)
      await hoverPage.goto(scaffold.authenticatedUrl)
      const row = await seededSessionRow(hoverPage)
      await row.click()
      await hoverPage.getByText('DONE', { exact: true }).waitFor()
      const title = row.locator('[class*="title"]')
      await expect.poll(() => title.innerText()).not.toBe('Untitled')
      const card = hoverPage.getByRole('button', { name: `Copy: ${await title.innerText()}` })
      const tooltip = hoverPage.getByRole('tooltip')
      const observations: { stage: string; details: boolean; tooltips: string[] }[] = []
      const observe = async (stage: string): Promise<void> => {
        observations.push({ stage, details: await card.count() > 0, tooltips: await tooltip.allTextContents() })
      }
      const clockStart = Date.now()
      await hoverPage.getByRole('button', { name: 'Account menu', exact: true }).hover()
      await hoverPage.clock.install({ time: clockStart })
      await hoverPage.clock.pauseAt(clockStart + 1000)
      await title.hover()
      await hoverPage.clock.runFor(800)
      await card.waitFor()
      await observe('details')
      await row.getByRole('button', { name: /^Session actions for / }).hover()
      await hoverPage.clock.runFor(1000)
      expect(await tooltip.count()).toBe(0)
      expect(await card.count()).toBe(1)
      await observe('more-hover')

      await row.getByRole('button', { name: 'Archive session', exact: true }).hover()
      await hoverPage.clock.runFor(499)
      expect(await card.count()).toBe(1)
      expect(await tooltip.count()).toBe(0)
      await observe('archive-before-dwell')
      await hoverPage.clock.runFor(1)
      await tooltip.filter({ hasText: 'Archive' }).waitFor()
      expect(await card.count()).toBe(1)
      expect(await tooltip.evaluate(el => Number(getComputedStyle(el).zIndex)))
        .toBeGreaterThan(await card.evaluate(el => Number(getComputedStyle(el).zIndex)))
      await observe('archive')
      await row.getByRole('button', { name: 'Pin session', exact: true }).hover()
      await hoverPage.clock.runFor(500)
      await tooltip.filter({ hasText: 'Pin' }).waitFor()
      expect(await card.count()).toBe(1)
      await observe('pin')

      await title.hover()
      await tooltip.waitFor({ state: 'detached' })
      // Advance beyond both the 800ms card dwell and the 500ms action tooltip dwell.
      await hoverPage.clock.runFor(1600)
      expect(await card.count()).toBe(1)
      await observe('back-to-title')

      const menu = row.getByRole('button', { name: /^Session actions for / })
      await menu.click()
      await hoverPage.clock.runFor(1000)
      await hoverPage.getByRole('menu').waitFor()
      expect(await card.count()).toBe(0)
      await hoverPage.keyboard.press('Escape')
      await hoverPage.clock.runFor(1000)
      await hoverPage.getByRole('menu').waitFor({ state: 'detached' })
      await title.hover()
      await hoverPage.clock.runFor(1600)
      expect(await card.count()).toBe(0)
      await observe('menu-closed')

      await hoverPage.getByRole('button', { name: 'Account menu', exact: true }).hover()
      await title.hover()
      await hoverPage.clock.runFor(799)
      expect(await card.count()).toBe(0)
      await hoverPage.clock.runFor(1)
      await card.waitFor()
      await observe('row-reentered')
      await compareOrRefreshGolden(
        fileURLToPath(new URL('./expected/session-row-hover/actions.expected.json', import.meta.url)),
        JSON.stringify(observations, null, 2), MODE,
      )
      expect(consoleWatch.pageErrors).toEqual([])
    } finally {
      await hoverPage.close()
    }
  }, 60_000)

  it('shares one dwell and one visible card across Workspace and Session rows', async () => {
    const hoverScaffold = await launchWebScaffold({})
    let ownedPage: Page | undefined
    try {
      for (const title of ['gamma-ws', 'beta-ws']) {
        const cwd = join(hoverScaffold.workspaceCwd, title)
        await mkdir(cwd, { recursive: true })
        await hoverScaffold.ctx.workspaceRegistry.create(cwd, title)
      }
      const sessionId = brandString<SessionId>('mixed-hover-session')
      await seedSession(hoverScaffold, await readFile(SEED, 'utf8'), sessionId)
      await hoverScaffold.ctx.sessionController.rename({ sessionId, title: 'Mixed hover session' })
      const hoverPage = await newEnglishPage(browser)
      ownedPage = hoverPage
      const consoleWatch = watchConsole(hoverPage)
      await hoverPage.goto(hoverScaffold.authenticatedUrl)
      const session = await seededSessionRow(hoverPage)
      const sessionTitle = await session.locator('[class*="title"]').innerText()
      const workspace = (title: string) => hoverPage.locator('[data-row-key^="workspace:"]')
        .filter({ hasText: title }).locator('[class*="title"]')
      const first = workspace('gamma-ws')
      const second = workspace('beta-ws')
      const card = hoverPage.getByRole('button', { name: /^Copy: / })
      const observations: { stage: string; exclusive: boolean }[] = []
      const clockStart = Date.now()
      await hoverPage.clock.install({ time: clockStart })
      await hoverPage.clock.pauseAt(clockStart + 1000)
      await hoverPage.getByRole('button', { name: 'Account menu', exact: true }).hover()
      await hoverPage.clock.runFor(300)
      await first.hover()
      await hoverPage.clock.runFor(799)
      expect(await card.count()).toBe(0)
      await hoverPage.clock.runFor(1)
      const record = async (stage: string, title: string): Promise<void> => {
        // The clock stays paused: wait for React's commit without advancing another hover dwell.
        await card.getByText(title, { exact: true }).waitFor()
        expect(await card.count()).toBe(1)
        expect(await card.getByText(title, { exact: true }).isVisible()).toBe(true)
        observations.push({ stage, exclusive: true })
      }
      await record('first-workspace-after-dwell', 'gamma-ws')
      await second.hover()
      await record('workspace-to-workspace-immediate', 'beta-ws')
      await session.locator('[class*="title"]').hover()
      await record('workspace-to-session-immediate', sessionTitle)
      await first.hover()
      await record('session-to-workspace-immediate', 'gamma-ws')
      await hoverPage.getByRole('button', { name: 'Account menu', exact: true }).hover()
      await hoverPage.clock.runFor(300)
      expect(await card.count()).toBe(0)
      await second.hover()
      await hoverPage.clock.runFor(799)
      expect(await card.count()).toBe(0)
      await hoverPage.clock.runFor(1)
      await record('list-reentered-after-dwell', 'beta-ws')
      await compareOrRefreshGolden(
        fileURLToPath(new URL('./expected/session-row-hover/mixed-rows.expected.json', import.meta.url)),
        JSON.stringify(observations, null, 2), MODE,
      )
      expect(consoleWatch.pageErrors).toEqual([])
    } finally {
      try { await ownedPage?.close() } finally { await hoverScaffold.close() }
    }
  }, 60_000)

  it('shares the first session dwell across each list and its active hover card', async () => {
    const hoverScaffold = await launchWebScaffold({})
    try {
      const seed = await readFile(SEED, 'utf8')
      await seedSession(hoverScaffold, seed, 'hover-first')
      await seedSession(hoverScaffold, seed, 'hover-second')
      await hoverScaffold.ctx.sessionController.rename({ sessionId: brandString<SessionId>('hover-first'), title: 'Hover first' })
      await hoverScaffold.ctx.sessionController.rename({ sessionId: brandString<SessionId>('hover-second'), title: 'Hover second' })
      for (const layout of ['In one list', 'Workspace Tree']) {
        // Each page owns a browser context, so layout preferences and paused clocks cannot leak between layouts.
        const ui = await newEnglishPage(browser)
        try {
          const consoleWatch = watchConsole(ui)
          await ui.context().grantPermissions(['clipboard-read', 'clipboard-write'])
          await ui.goto(hoverScaffold.authenticatedUrl)
          await ui.getByRole('button', { name: 'View options' }).click()
          await ui.getByRole('menuitem', { name: layout, exact: true }).click()
          if (layout !== 'In one list') {
            const header = ui.getByText('Ungrouped', { exact: true }).locator('..').locator('..')
            await expect.poll(async () => {
              if (await header.getAttribute('aria-expanded') !== 'true') await ui.getByText('Ungrouped', { exact: true }).click()
              return header.getAttribute('aria-expanded')
            }).toBe('true')
          }
          const first = ui.locator('[data-row-key="session:hover-first"]').getByText('Hover first', { exact: true })
          const second = ui.locator('[data-row-key="session:hover-second"]').getByText('Hover second', { exact: true })
          await first.waitFor()
          await second.waitFor()
          const firstCard = ui.getByRole('button', { name: 'Copy: Hover first', exact: true })
          const secondCard = ui.getByRole('button', { name: 'Copy: Hover second', exact: true })
          const observations: { stage: string; first: boolean; second: boolean }[] = []
          const observe = async (stage: string): Promise<void> => {
            observations.push({ stage, first: await firstCard.count() > 0, second: await secondCard.count() > 0 })
          }
          const clockStart = Date.now()
          await ui.clock.install({ time: clockStart })
          await ui.clock.pauseAt(clockStart + 1000)
          await first.hover()
          await ui.clock.runFor(799)
          expect(await firstCard.count()).toBe(0)
          await observe('first-before-dwell')
          await ui.clock.runFor(1)
          await firstCard.waitFor()
          await observe('first-shown')
          await second.hover()
          // Wait for React's commit with the clock paused: an immediate handoff must not need another dwell.
          await secondCard.waitFor()
          expect(await firstCard.count()).toBe(0)
          await observe('second-instant')
          await first.hover()
          await firstCard.waitFor()
          expect(await secondCard.count()).toBe(0)
          await observe('first-instant')

          await firstCard.hover()
          await ui.clock.runFor(500)
          expect(await firstCard.isVisible()).toBe(true)
          await observe('readable-portal')
          await firstCard.click()
          await ui.getByRole('status').getByText('Copied', { exact: true }).waitFor()
          expect(await ui.evaluate(() => navigator.clipboard.readText())).toBe('Hover first')
          await observe('copied-portal')
          await second.hover()
          await secondCard.waitFor()
          expect(await firstCard.count()).toBe(0)
          await observe('portal-return-instant')

          await secondCard.hover()
          await ui.getByRole('button', { name: 'Account menu', exact: true }).hover()
          await ui.clock.runFor(300)
          await secondCard.waitFor({ state: 'detached' })
          expect(await firstCard.count()).toBe(0)
          await observe('outside-cooled')
          await first.hover()
          await ui.clock.runFor(799)
          expect(await firstCard.count()).toBe(0)
          await observe('list-reentry-before-dwell')
          await ui.clock.runFor(1)
          await firstCard.waitFor()
          await observe('list-reentry-shown')
          await compareOrRefreshGolden(
            fileURLToPath(new URL('./expected/session-row-hover/grouped.expected.json', import.meta.url)),
            JSON.stringify(observations, null, 2), MODE,
          )
          expect(consoleWatch.pageErrors).toEqual([])
        } finally {
          await ui.close()
        }
      }
    } finally {
      await hoverScaffold.close()
    }
  })

  it('keeps an open row menu up while the pointer moves between trigger and list', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-ws-row-menu'))
    const sessionRow = await seededSessionRow()
    // The trigger is display:none until its row hovers.
    const trigger = sessionRow.locator('button[aria-label^="Session actions for "]')
    const triggerName = await trigger.getAttribute('aria-label')
    if (triggerName === null) throw new Error('seeded Session row has no actions label')
    await clickHoverAction(sessionRow, triggerName)
    const item = page.getByRole('menuitem', { name: 'Rename' })
    await item.waitFor({ timeout: 5_000 })
    // Into the list, then back up to the trigger across the 4px gap below it:
    // without the gap-crossing grace, that return trip fires the list's
    // pointerleave and closes the menu — a hesitating pointer loses it.
    // Order matters — clicking leaves the pointer ON the trigger, so entering
    // the list has to come first for the return to be a real departure.
    await item.hover()
    await page.waitForTimeout(POINTER_TRANSIT_MS)
    await trigger.hover()
    await page.waitForTimeout(POINTER_HOLD_MS)
    expect(await page.getByRole('menuitem', { name: 'Rename' }).count()).toBe(1)
    // ...and back down into the list, which must still be there to enter.
    await item.hover()
    await page.waitForTimeout(POINTER_HOLD_MS)
    expect(await page.getByRole('menuitem', { name: 'Rename' }).count()).toBe(1)
    // Context menus stay open across pointer departure and dismiss on an outside press.
    await page.getByRole('button', { name: 'Account menu', exact: true }).hover()
    expect(await item.isVisible()).toBe(true)
    await page.locator('[data-row-key]').first().click()
    await expect.poll(() => page.getByRole('menuitem', { name: 'Rename' }).count(), { timeout: 5_000 }).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('archives the seeded session from its row menu, hiding it durably across reload', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-ws-archive'))
    const initialRow = await seededSessionRow()
    // Selecting the seed hides any blank stray left by Workspace deletion,
    // so archiving this last visible Ungrouped Session must remove the bucket.
    await initialRow.click()
    const { title } = await scaffold.ctx.sessionController.rename({
      sessionId: brandString<SessionId>(SEED_ID), title: `Archive target ${SEED_ID}`,
    })
    // A user-owned title binds the locator to this seed across restoration.
    const sessionRow = page.getByRole('treeitem').filter({
      has: page.getByText(title, { exact: true }),
    })
    await expect.poll(() => sessionRow.count(), { timeout: 10_000 }).toBe(1)
    await expect.poll(() => sessionRow.getAttribute('aria-selected'), { timeout: 10_000 }).toBe('true')
    const ungroupedSection = page.getByText('Ungrouped', { exact: true }).locator('..').locator('..').locator('..')
    await expect.poll(() => ungroupedSection.locator('[role="treeitem"]').count(), { timeout: 10_000 }).toBe(2)
    // Row menu: hover reveals the actions button; Archive session commits
    // without a confirmation dialog (non-destructive: log + accounting stay).
    await clickHoverAction(sessionRow, `Session actions for ${title}`)
    await page.getByRole('menuitem', { name: 'Archive session' }).click()
    // The row disappears on the archive-set echo; with no other visible
    // stray, the whole Ungrouped bucket withdraws.
    await expect.poll(() => sessionRow.count(), { timeout: 10_000 }).toBe(0)
    await expect.poll(() => page.getByText('Ungrouped', { exact: true }).count(), { timeout: 10_000 }).toBe(0)
    // Durable on the host: the registry-global set carries the id while the
    // session log itself stays in persistence untouched.
    expect([...scaffold.ctx.workspaceRegistry.archivedSessionIds]).toEqual([brandString<SessionId>(SEED_ID)])
    expect((await scaffold.ctx.sessionPersistence.list()).map(snapshot => snapshot.header.id)).toContain(brandString<SessionId>(SEED_ID))
    // Reload: the hidden state is rebuilt from the workspace.list baseline.
    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await expect.poll(() => page.getByText('Workspaces', { exact: true }).count(), { timeout: 15_000 }).toBe(1)
    // The last Session can leave the new-session page with no selected row.
    // Wait for composer focus so reconnection cannot steal the next editor's focus.
    await expect.poll(
      () => page.locator('[data-composer-input][contenteditable="true"]')
        .evaluate(element => element === document.activeElement),
      { timeout: 15_000 },
    ).toBe(true)
    // The archived row must not resurface (the Ungrouped bucket itself may
    // reappear if selection restore lands on another stray — not this test's
    // concern).
    expect(await sessionRow.count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('opens folders with identical basenames as distinct workspaces', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-ws-duplicate-basename'))
    const firstPath = join(scaffold.workspaceCwd, 'same-basename-a', 'xx')
    const secondPath = join(scaffold.workspaceCwd, 'same-basename-b', 'xx')
    await mkdir(firstPath, { recursive: true })
    await mkdir(secondPath, { recursive: true })

    await adoptDirectory(firstPath, { waitForAgent: true })
    await adoptDirectory(secondPath, { waitForAgent: true })

    const matchingWorkspaces = scaffold.ctx.workspaceRegistry.list()
      .filter(workspace => workspace.title === 'xx')
    expect(matchingWorkspaces.map(workspace => workspace.path).sort())
      .toEqual([firstPath, secondPath].sort())
    await expect.poll(
      () => page.locator('button[aria-label="Workspace actions for xx"]').count(),
      { timeout: 10_000 },
    ).toBe(2)
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('opts into Workspace tree grouping and preserves the parent Workspace session', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-parent-folders'))
    const parentPath = join(scaffold.workspaceCwd, 'folder-group')
    await mkdir(parentPath)
    await addNewFolderWorkspace(parentPath, 'project-one')
    const childWorkspace = (await scaffold.ctx.workspaceRegistry.resolveByPath(join(parentPath, 'project-one')))!
    const childSessionIds = [...childWorkspace.sessionIds]
    const workspaceCount = scaffold.ctx.workspaceRegistry.list().length
    const agentCount = scaffold.ctx.agents.list().length
    await adoptDirectory(parentPath, { waitForAgent: true })
    expect(await page.getByRole('dialog', { name: 'Add workspace', exact: true }).count()).toBe(0)
    expect(scaffold.ctx.workspaceRegistry.list()).toHaveLength(workspaceCount + 1)
    expect(scaffold.ctx.agents.list()).toHaveLength(agentCount + 1)
    expect([...childWorkspace.sessionIds]).toEqual(childSessionIds)
    const parentWorkspace = (await scaffold.ctx.workspaceRegistry.resolveByPath(parentPath))!
    expect(parentWorkspace.sessionIds).toHaveLength(1)
    const parent = page.getByRole('treeitem').filter({ has: page.getByText('folder-group', { exact: true }) })
    const section = parent.locator('xpath=ancestor::*[contains(@class, "groupSection")][1]')
    await page.getByRole('tree', { name: 'Sessions', exact: true }).getByText('project-one', { exact: true }).waitFor()
    expect(await section.getByText('project-one', { exact: true }).count()).toBe(0)
    await page.getByRole('button', { name: 'View options', exact: true }).click()
    const optionsExpected = fileURLToPath(new URL('./expected/workspace-management/grouping-options.expected.md', import.meta.url))
    await compareOrRefreshGolden(optionsExpected, await captureStableAria(page, '[role="menu"]', scaffold.workspaceCwd), MODE)
    await page.getByRole('menuitem', { name: 'Workspace Tree', exact: true }).click()
    await section.getByText('project-one', { exact: true }).waitFor()
    await addNewFolderWorkspace(parentPath, 'project-two')
    const project = section.getByRole('treeitem', { name: 'project-two', exact: true })
    const session = section.locator('[aria-selected="true"]')
    await session.waitFor()
    const parentBounds = (await parent.boundingBox())!
    for (const row of [project, session]) {
      const bounds = (await row.boundingBox())!
      expect(bounds.x).toBeCloseTo(parentBounds.x, 0)
      expect(bounds.width).toBeCloseTo(parentBounds.width, 0)
    }
    const parentLabel = (await parent.getByText('folder-group', { exact: true }).boundingBox())!
    const projectLabel = (await project.getByText('project-two', { exact: true }).boundingBox())!
    expect(projectLabel.x - parentLabel.x).toBeCloseTo(12, 0)
    const expected = fileURLToPath(new URL('./expected/workspace-management/parent-folders.expected.md', import.meta.url))
    await compareOrRefreshGolden(expected, await captureStableAria(
      page, '[aria-label="Workspace actions for folder-group"] >> xpath=ancestor::*[contains(@class, "groupSection")][1]',
      scaffold.workspaceCwd,
    ), MODE)
    const sourceWorkspace = scaffold.ctx.workspaceRegistry.list().find(workspace => workspace.title === 'xx')!
    await sourceWorkspace.setTitle('drag-source')
    const dragSource = page.getByRole('treeitem').filter({ has: page.getByText('drag-source', { exact: true }) })
    await dragSource.waitFor()
    await dragSource.dragTo(parent, { targetPosition: { x: 10, y: 3 } })
    await expect.poll(() => {
      const ordered = scaffold.ctx.workspaceRegistry.list()
      return ordered.findIndex(workspace => workspace.id === sourceWorkspace.id)
        < ordered.findIndex(workspace => workspace.id === parentWorkspace.id)
    }, { timeout: 10_000 }).toBe(true)
    const lastChild = section.getByRole('treeitem', { name: 'project-one', exact: true })
    const targetBounds = (await lastChild.boundingBox())!
    const sectionBounds = (await section.boundingBox())!
    expect(targetBounds.y + targetBounds.height / 2).toBeGreaterThan(sectionBounds.y + sectionBounds.height / 2)
    await dragSource.dragTo(lastChild)
    await expect.poll(() => {
      const ordered = scaffold.ctx.workspaceRegistry.list()
      return ordered.findIndex(workspace => workspace.id === sourceWorkspace.id)
        > ordered.findIndex(workspace => workspace.id === parentWorkspace.id)
    }, { timeout: 10_000 }).toBe(true)
    await section.getByText('project-two', { exact: true }).waitFor()
    await parent.click()
    expect(await parent.locator('[class*="folderActive"]').count()).toBe(1)
    expect(await section.getByText('project-two', { exact: true }).count()).toBe(0)
    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    await parent.waitFor()
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    expect(await parent.getAttribute('aria-expanded')).toBe('false')
    await parent.click()
    await section.getByText('project-two', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'View options', exact: true }).click()
    await page.getByRole('menuitem', { name: 'WorkSpace', exact: true }).click()
    await page.getByRole('tree', { name: 'Sessions', exact: true }).getByText('project-two', { exact: true }).waitFor()
    expect(await section.getByText('project-two', { exact: true }).count()).toBe(0)
    await page.getByRole('button', { name: 'View options', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Workspace Tree', exact: true }).click()
    await section.getByText('project-two', { exact: true }).waitFor()
    const previousParentSessionIds = [...parentWorkspace.sessionIds]
    const newParentSession = page.waitForResponse('**/api/session/create')
    await clickHoverAction(parent, 'New session in folder-group')
    const createdResponse = await newParentSession
    const createdBody = await createdResponse.json() as { result: { ok: boolean; value: { sessionId: string } } }
    expect(createdBody.result.ok).toBe(true)
    const createdSessionId = createdBody.result.value.sessionId
    // The parent Workspace's only member is the blank adopting it created, so New Session returns to it.
    expect(previousParentSessionIds).toEqual([createdSessionId])
    expect(createdResponse.request().postDataJSON()).toHaveProperty('payload.args.request.sessionId', createdSessionId)
    await page.locator(`[data-conversation-session="${createdSessionId}"]`).waitFor()
    await expect.poll(() => section.locator('[aria-selected="true"]').evaluate(row =>
      row.closest('[class*="groupSection"]')?.querySelector('[role="treeitem"]')?.textContent,
    ), { timeout: 10_000 }).toBe('folder-group')
    expect([...parentWorkspace.sessionIds]).toEqual(previousParentSessionIds)
    expect([...childWorkspace.sessionIds]).toEqual(childSessionIds)
    expect(tripwire.pageErrors).toEqual([])
  })

  it.skipIf(MODE === 'record')('issued zero model calls and stayed clean', async () => {
    expect(tripwire.warnings).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, [
      '.gitkeep', 'directory-browser.expected.md', 'new-session.expected.md',
    ])
  })
})

describe('web e2e: New Session after an outdated blank cache', () => {
  it('returns to the startup blank instead of reusing the recorded conversation', async () => {
    const scaffold = await launchWebScaffold({})
    let browser: Browser | undefined
    try {
      const now = Date.UTC(2026, 8, 16)
      const id = await seedSession(scaffold, await readFile(SEED, 'utf8'), 'new-session-stale-blank',
        undefined, { createdAt: now - 60_000 })
      const stored = await scaffold.ctx.sessionPersistence.stat(id)
      if (stored === undefined) throw new Error('seeded Session is missing')
      // A durable log may advance after its last blank projection checkpoint,
      // which then records the cut before the first turn. An unpublished
      // Session over empty in-memory data bound to the scaffold's `sessionData`
      // service writes only the checkpoint, leaving the persisted log intact.
      const blank = Session.fromData(
        new ArraySessionData(checkSessionLog(id, stored.header, undefined, undefined, 'snapshot'), scaffold.ctx.sessionData),
        { mode: 'create' },
      )
      await scaffold.ctx.sessionProjectionCache.write(blank)
      const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd, 'New session regression')
      await workspace.attachSession(id)
      browser = await chromium.launch()
      const page = await newEnglishPage(browser)
      await page.clock.setFixedTime(now)
      const tripwire = watchConsole(page)
      onTestFailed(() => saveFailureShot(page, 'web-e2e-new-session-stale-blank'))

      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      const selected = page.locator('[role="treeitem"][aria-selected="true"]')
      // Startup asks for a new conversation with the stale blank as its reuse
      // candidate; the Host declines the started Session and creates a blank one.
      await expect.poll(() => selected.innerText()).toBe('New Session')
      await expect.poll(() => workspace.sessionIds.length).toBe(2)
      const startupBlank = workspace.sessionIds.find(member => member !== id)
      expect(startupBlank).toBeDefined()
      // The declined Session's projections are reloaded, so its stale blank row reappears.
      await page.getByRole('treeitem', { name: /^Use the read tool twice/ }).click()
      await page.getByRole('tab', { name: 'Chat', exact: true }).waitFor()
      await expect.poll(() => selected.innerText()).not.toBe('New Session')
      const previous = (await selected.innerText()).split('\n')[0]!
      const before = await captureStableAria(page, '[role="tree"]', scaffold.workspaceCwd)

      const creation = page.waitForResponse('**/api/session/create')
      await page.getByRole('button', { name: 'New session', exact: true }).last().click()
      const created = await creation
      // New Session names the blank startup created, not the recorded conversation, and the Host reuses it.
      expect(created.request().postDataJSON()).toHaveProperty('payload.args.request.sessionId', startupBlank)
      expect(await created.json()).toMatchObject({ result: { ok: true, value: { sessionId: startupBlank } } })
      await expect.poll(() => selected.innerText()).toBe('New Session')
      await page.getByRole('tab', { name: 'Chat', exact: true }).waitFor({ state: 'hidden' })
      expect(workspace.sessionIds).toHaveLength(2)
      expect(workspace.sessionIds).toContain(id)
      await page.getByRole('treeitem').filter({ hasText: previous }).waitFor()
      const after = await captureStableAria(page, '[role="tree"]', scaffold.workspaceCwd)
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'new-session.expected.md'),
        `Before New Session\n${before}\nAfter New Session\n${after}`, MODE)
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
    } finally {
      await browser?.close()
      await scaffold.close()
    }
  })
})

it('web e2e: finds a workspace beyond the picker scroll cap and opens a new Session there', async () => {
  const scaffold = await launchWebScaffold({ firstUse: true })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-workspace-picker-search'))

  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  const trigger = page.getByRole('button', { name: 'Choose workspace', exact: true })
  await trigger.getByText('Default workspace', { exact: true }).waitFor()

  const targetPath = join(scaffold.workspaceCwd, 'target-workspace')
  await mkdir(targetPath)
  const target = await scaffold.ctx.workspaceRegistry.create(targetPath, 'Release workspace')
  for (let index = 1; index <= 6; index++) {
    const path = join(scaffold.workspaceCwd, `other-workspace-${index}`)
    await mkdir(path)
    await scaffold.ctx.workspaceRegistry.create(path, `Other workspace ${index}`)
  }

  await trigger.click()
  const search = page.getByRole('searchbox', { name: 'Search workspaces' })
  const card = page.locator('[data-menu-material]').filter({ has: search })
  const result = card.getByRole('menuitem', { name: target.title, exact: true })
  const add = card.getByRole('menuitem', { name: 'Add workspace…', exact: true })
  const searchRow = card.locator('[data-search-field]').filter({ has: search })
  const rows = card.getByRole('menu').locator(':scope > [role="presentation"]').filter({
    has: page.getByRole('menuitem', { name: target.title, exact: true }),
  })
  await expect.poll(() => search.evaluate(element => element === document.activeElement)).toBe(true)
  expect(await searchRow.evaluate((element) => {
    const { borderTopWidth, borderLeftWidth, borderRightWidth, borderBottomWidth } = getComputedStyle(element)
    return [borderTopWidth, borderLeftWidth, borderRightWidth].every(width => width === '0px')
      && parseFloat(borderBottomWidth) > 0
  })).toBe(true)
  const lastOtherWorkspace = rows.getByRole('menuitem', { name: 'Other workspace 6', exact: true })
  await lastOtherWorkspace.waitFor({ state: 'attached' })
  expect((await rows.getByRole('menuitem').allTextContents()).slice(6)).toContain(target.title)
  await expect.poll(() => rows.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)
  const viewportStyle = await rows.evaluate((node) => {
    const style = getComputedStyle(node)
    const rowHeight = parseFloat(style.getPropertyValue('--dsh-menu-row-height'))
    return { overflowY: style.overflowY, maxRows: parseFloat(style.maxHeight) / rowHeight }
  })
  expect(viewportStyle.overflowY).toBe('auto')
  expect(viewportStyle.maxRows).toBeCloseTo(6, 1)
  expect(await rows.getByRole('menuitem', { name: 'Add workspace…', exact: true }).count()).toBe(0)

  await search.fill('missing')
  await card.getByRole('status').filter({ hasText: 'No matching workspaces' }).waitFor()
  expect(await searchRow.getByRole('button', { name: 'Clear search', exact: true }).count()).toBe(0)
  await search.fill('')
  await lastOtherWorkspace.waitFor({ state: 'attached' })

  await search.fill('missing')
  await page.keyboard.press('Tab')
  expect(await add.evaluate(element => element === document.activeElement)).toBe(true)
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'hidden' })
  expect(await trigger.evaluate(element => element === document.activeElement)).toBe(true)
  await page.keyboard.press('Enter')
  await search.waitFor()
  expect(await search.inputValue()).toBe('')

  await search.fill('ReLeAsE')
  await result.waitFor()
  expect(await card.getByRole('menuitem').allTextContents()).toEqual([target.title, 'Add workspace…'])
  expect(await search.evaluate(element => element === document.activeElement)).toBe(true)
  await page.keyboard.press('Enter')
  await search.waitFor({ state: 'hidden' })
  await trigger.getByText(target.title, { exact: true }).waitFor()
  await expect.poll(() => target.sessionIds).toHaveLength(1)
  expect(scaffold.ctx.sessions.get(target.sessionIds[0]!)?.header.cwd).toBe(target.path)
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it('web e2e: asks before adding a workspace inside the installation directory', async () => {
  const scaffold = await launchWebScaffold({ installationDirectory: 'installed' })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-workspace-installation-directory'))

  const inside = join(scaffold.workspaceCwd, 'installed', 'project')
  await mkdir(inside, { recursive: true })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  const browse = page.getByRole('dialog', { name: 'Select Workspace Directory' })
  const pickInside = async (): Promise<void> => {
    await browse.waitFor({ timeout: 10_000 })
    await browse.getByRole('button', { name: 'Edit path' }).click()
    const pathInput = browse.locator('input[aria-label="Edit path"]')
    await pathInput.fill(inside)
    await page.keyboard.press('Enter')
    await pathInput.waitFor({ state: 'detached', timeout: 10_000 })
    await browse.getByRole('button', { name: 'Edit path', exact: true }).waitFor()
    await browse.getByRole('button', { name: 'Open', exact: true }).click()
  }
  const registered = (): Promise<unknown> => scaffold.ctx.workspaceRegistry.resolveByPath(inside)

  await page.getByRole('button', { name: 'Add workspace', exact: true }).click()
  await pickInside()
  const prompt = page.getByRole('dialog', { name: 'Consider another location for this workspace' })
  await prompt.getByText('The selected folder is inside the DSH installation directory.', { exact: false }).waitFor({ timeout: 10_000 })
  expect(await prompt.getByRole('button').allTextContents()).toEqual(['', 'Add anyway', 'Choose again'])
  expect(await registered()).toBeUndefined()

  // Choose again reopens the directory dialog and adds nothing.
  await prompt.getByRole('button', { name: 'Choose again', exact: true }).click()
  await prompt.waitFor({ state: 'detached' })
  await pickInside()
  await prompt.getByRole('button', { name: 'Add anyway', exact: true }).click()
  await prompt.waitFor({ state: 'detached' })
  await expect.poll(registered, { timeout: 10_000 }).not.toBeUndefined()
  await page.getByRole('treeitem').filter({ hasText: 'project' }).first().waitFor({ timeout: 10_000 })
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})
