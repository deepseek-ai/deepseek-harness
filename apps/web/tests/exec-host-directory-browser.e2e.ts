/**
 * Adding a folder of an execution host as a workspace, alongside the adaptive directory picker. The scaffold makes
 * the adaptive row resolve browse through a test-only trusted host, so no OS chooser can open on any host. Both
 * picking surfaces are always-registered Factory providers in this architecture; only the browse backend is mounted.
 * Add workspace keeps opening the browse picker with a host registered, and neither that picker nor the New Session
 * workspace menu changes. The sidebar header gains one button after Add workspace, which leads to the hosts: the list
 * of hosts, then that host's own directory browser, titled with the host's name, through the reusable
 * directory.browser.dialog Factory. With one host listed the button opens that host's browser at once. The folder it
 * confirms becomes a workspace named after the folder, whose first Session runs its tool calls on that host and
 * marks the host in the workspace control above the composer. A host that cannot be opened shows its connection
 * dialog with the reason and the log, also when it is the only host.
 */
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { stringifyEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { EnvironmentId } from '@deepseek-ai/dsh-workspace'
import { compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const INSTALL_ANCHORS = [
  fileURLToPath(new URL('../../../packages/experimental/client-ui-exec-host/package.json', import.meta.url)),
  fileURLToPath(new URL('../../../packages/experimental/exec-host-local/package.json', import.meta.url)),
  fileURLToPath(new URL('../../../packages/experimental/exec-host-ssh/package.json', import.meta.url)),
]

const EXEC_HOST = 'Build machine'
const SSH_EXEC_HOST = 'SSH build machine'
const MANAGED_SSH_EXEC_HOST = 'SSH managed runtime'
const FAILURE_EXPECTED = fileURLToPath(new URL('./expected/exec-host-directory-browser/missing-node.expected.md', import.meta.url))
const RUNTIME_FAILURE_EXPECTED = fileURLToPath(new URL('./expected/exec-host-directory-browser/runtime-install.expected.md', import.meta.url))
const FAKE_OPENSSH = fileURLToPath(new URL('../../../packages/experimental/exec-host-ssh/tests/fixtures/fake-openssh.ts', import.meta.url))

/** Copy of the pages one test drives. */
interface Copy {
  /** The sidebar's add action. */
  readonly add: string
  /** The directory browser dialog of this machine. */
  readonly browser: string
  /** The directory browser's dismissal. */
  readonly cancel: string
  /** The sidebar header's button that adds a folder on another machine, and the dialog that lists the hosts. */
  readonly hosts: string
  /** The directory browser dialog of one host. */
  readonly hostBrowser: (host: string) => string
}

const ENGLISH: Copy = {
  add: 'Add workspace', browser: 'Select Workspace Directory', cancel: 'Cancel',
  hosts: 'Add a folder on another machine',
  hostBrowser: host => `Select a folder on ${host}`,
}
const CHINESE: Copy = {
  add: '添加工作区', browser: '选择工作区目录', cancel: '取消',
  hosts: '添加其他机器上的文件夹',
  hostBrowser: host => `选择 ${host} 上的文件夹`,
}

/** A folder whose name is wider than the workspace control above the composer may be. */
const LONG_FOLDER = 'a-folder-with-a-name-far-longer-than-the-row-above-the-composer-can-show'

/**
 * How long a measurement waits for the page to lay a row out at a new width. The page does so over several frames;
 * the budget is the one a contended CI runner needs.
 */
const SETTLE = { timeout: 15_000 }

/**
 * Check the New Session row at three widths while its workspace control carries the host's mark: the row does not
 * scroll, every control of the row and the mark lie inside it, the mark's icon shows, the workspace title is not
 * shortened below its own limit while the host's name still shows, and the mode control beside the workspace
 * control is not cut.
 * @param page - a page whose New Session row shows the mark.
 */
async function rowFit(page: Page): Promise<void> {
  const size = page.viewportSize()!
  for (const width of [1280, 601, 390]) {
    await page.setViewportSize({ width, height: size.height })
    await expect.poll(async () => ({
      width,
      ...await page.locator('[data-exec-host-mark]').evaluate((mark) => {
        const control = mark.closest('button')!
        const row = control.parentElement!
        const edge = row.getBoundingClientRect()
        const inside = (node: Element): boolean => {
          const box = node.getBoundingClientRect()
          return box.width === 0 || (box.left >= edge.left - 0.5 && box.right <= edge.right + 0.5)
        }
        const host = mark.firstElementChild!
        const name = host.lastElementChild!.getBoundingClientRect()
        // A name the mark wrapped below its one visible line is not shown.
        const nameShown = name.width > 0 && name.top < host.getBoundingClientRect().bottom - 2
        const title = control.querySelector<HTMLElement>(':scope > span:last-of-type')!
        const icon = mark.querySelector('svg')!.getBoundingClientRect()
        const button = control.getBoundingClientRect()
        const mode = row.querySelector('[data-slot="conversation.hero.agentPreset"] button')!
        // The title's own limit cuts a long title in any row; a title narrower than that limit was cut by the row.
        const limit = Number.parseFloat(getComputedStyle(title).maxWidth)
        return {
          scrolls: row.scrollWidth > row.clientWidth,
          inside: [...row.children].every(inside) && inside(mark),
          icon: icon.width > 0 && icon.left >= button.left && icon.right <= button.right,
          titleShortenedBesideHostName: nameShown && title.scrollWidth > title.clientWidth && title.clientWidth < limit - 0.5,
          modeControlCut: [...mode.querySelectorAll<HTMLElement>('span')].some(text => text.scrollWidth > text.clientWidth),
        }
      }),
    }), SETTLE).toEqual({ width, scrolls: false, inside: true, icon: true, titleShortenedBesideHostName: false, modeControlCut: false })
  }
  await page.setViewportSize(size)
}

/** A folder of this machine whose name is wider than the workspace control may be. */
const LONG_LOCAL_FOLDER = 'a-local-folder-with-a-name-far-longer-than-the-row-above-the-composer-can-show'

/** The widest workspace control without a mark, in CSS pixels. */
const UNMARKED_LIMIT = 360

/**
 * Check the workspace control of a Session on this machine at four widths, the last two narrower than the row needs
 * for its controls: the control carries no mark, and the row does not shorten it below the smaller of its own limit
 * and the row's room.
 * @param page - a page whose New Session row names a workspace of this machine with a long title.
 */
async function unmarkedFit(page: Page): Promise<void> {
  const size = page.viewportSize()!
  for (const width of [1280, 601, 487, 365]) {
    await page.setViewportSize({ width, height: size.height })
    await expect.poll(async () => ({
      width,
      ...await page.locator('button[aria-label="Choose workspace"]').evaluate((control, limit) => {
        const row = control.parentElement!
        const style = getComputedStyle(row)
        const room = row.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
        return {
          marked: control.querySelector('[data-exec-host-mark]') !== null,
          shortenedByRow: control.getBoundingClientRect().width < Math.min(limit, room) - 0.5,
        }
      }, UNMARKED_LIMIT),
    }), SETTLE).toEqual({ width, marked: false, shortenedByRow: false })
  }
  await page.setViewportSize(size)
}

/** Windows runs the local execution host alone, so the flow has no list of hosts to show and opens that host at once. */
const ONE_HOST = process.platform === 'win32'

/**
 * Wait for the sidebar header's button that adds a folder on another machine, which the bundle registers once the
 * Host's list of execution hosts reaches the page.
 * @param page - a page of the scaffold.
 * @param copy - the page's language.
 * @returns the button.
 */
async function hostAction(page: Page, copy: Copy): Promise<Locator> {
  const action = page.locator('[data-sidebar-workspace-header]').getByRole('button', { name: copy.hosts, exact: true })
  await action.waitFor({ timeout: 30_000 })
  return action
}

/**
 * The sidebar header's visible buttons.
 * @param page - a page that shows the wide sidebar.
 * @returns each button's accessible name and box, in layout order.
 */
async function headerButtons(page: Page) {
  return await page.locator('[data-sidebar-workspace-header] button').evaluateAll(buttons => buttons
    .filter(button => getComputedStyle(button).visibility === 'visible' && button.getBoundingClientRect().width > 0)
    .map((button) => {
      const box = button.getBoundingClientRect()
      return { name: button.getAttribute('aria-label'), left: Math.round(box.left), width: Math.round(box.width), height: Math.round(box.height) }
    }))
}

/**
 * Choose one host in the list of hosts, where the flow shows one.
 * @param page - a page of the scaffold, whose flow just started.
 * @param copy - the page's language.
 * @param host - display name of the host.
 */
async function chooseHost(page: Page, copy: Copy, host: string): Promise<void> {
  if (ONE_HOST) return
  await page.getByRole('dialog', { name: copy.hosts, exact: true }).getByRole('button', { name: host, exact: true }).click()
}

/**
 * Stage a simulated SSH destination whose home directory is `cwd`: the fake OpenSSH runs its commands on this
 * machine, in a POSIX shell.
 * @param cwd - directory that holds the destination's state and is its home directory.
 * @returns the connection settings of an `exec-host-ssh` row for that destination.
 */
async function sshDestination(cwd: string) {
  const knownHostsFile = join(cwd, 'known_hosts')
  const state = join(cwd, 'fake-ssh.json')
  const keyBase64 = Buffer.alloc(32, 1).toString('base64')
  await writeFile(knownHostsFile, `build.example ssh-ed25519 ${keyBase64}\n`)
  await writeFile(state, JSON.stringify({ hostname: 'build.example', port: '22', userKnownHosts: knownHostsFile, keyType: 'ssh-ed25519', keyBase64, home: cwd }))
  return {
    host: 'build.example', knownHostsFile,
    ssh: [process.execPath, FAKE_OPENSSH, 'ssh', state], sshKeygen: [process.execPath, FAKE_OPENSSH, 'keygen', state],
  }
}

/**
 * The bundle's rows with a local execution host and a simulated SSH destination missing its Node.js binary.
 * @param cwd - working directory of the execution host's daemon process, which also holds the remote workspaces.
 * @returns the overlay patches.
 */
async function execHostRows(cwd: string): Promise<PatchOptions[]> {
  const rows: PatchOptions[] = [{
    insert: [
      { id: 'exec-host', name: '@deepseek-ai/dsh-exec-host' },
      { id: 'exec-host-local', name: '@deepseek-ai/dsh-exec-host-local', config: { handle: 'build', displayName: EXEC_HOST, cwd } },
      { id: 'exec-host-policy', name: '@deepseek-ai/dsh-exec-host-policy' },
      { id: 'client-ui-exec-host', name: '@deepseek-ai/dsh-client-ui-exec-host', config: { workspaces: join(cwd, 'workspaces') } },
    ],
  }]
  if (process.platform === 'win32') return rows
  const ssh = await sshDestination(cwd)
  rows.push({
    insert: [
      { id: 'exec-host-ssh', name: '@deepseek-ai/dsh-exec-host-ssh', config: {
        ...ssh, displayName: SSH_EXEC_HOST, node: join(cwd, 'missing-node'),
      } },
      { id: 'exec-host-ssh-managed', name: '@deepseek-ai/dsh-exec-host-ssh', config: {
        ...ssh, handle: 'ssh-managed', displayName: MANAGED_SSH_EXEC_HOST, bootstrap: { node: { version: '1.0.0' } },
      } },
    ],
  })
  return rows
}

describe('web e2e: workspaces of folders on execution hosts, alongside the adaptive directory picker', () => {
  let world: string | undefined
  let workspace: string
  let stagedHome: string
  let scaffold: WebScaffold
  /** The directory a workspace's new Sessions start in. */
  const mainDirectoryOf = (entry: { readonly defaultEnvironmentId: EnvironmentId }): string =>
    scaffold.ctx.workspaceRegistry.environments.mainDirectory(entry.defaultEnvironmentId)
  let browser: Browser
  let page: Page

  beforeAll(async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-web-e2e-exec-host-')))
    world = root
    stagedHome = join(root, 'home')
    await mkdir(join(stagedHome, 'home-project'), { recursive: true })
    await mkdir(join(stagedHome, LONG_FOLDER), { recursive: true })
    await mkdir(join(root, LONG_LOCAL_FOLDER))
    const overlay = join(root, 'exec-host.overlay.yml')
    await writeFile(overlay, stringifyEntryYaml(await execHostRows(root)))
    scaffold = await launchWebScaffold({ extraOverlayPath: overlay, extraInstallAnchors: INSTALL_ANCHORS })
    workspace = join(scaffold.workspaceCwd, 'workspace')
    await mkdir(join(workspace, 'alpha'), { recursive: true })
    await writeFile(join(workspace, 'where.txt'), 'on the execution host\n')
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    if (world !== undefined) await rm(world, { recursive: true, force: true })
  })

  it('keeps Add workspace, its folder picker and the workspace menu as they are, and adds a folder of an execution host from the sidebar header', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-exec-host-directory-browser'))
    const mounted = [...scaffold.ctx.loader.entries()].filter(entry => entry.fiber !== undefined).map(entry => entry.options.name)
    expect(mounted).toEqual(expect.arrayContaining([
      '@deepseek-ai/dsh-host-directory-picker-auto',
      '@deepseek-ai/dsh-host-directory-picker-browse',
      '@deepseek-ai/dsh-client-ui-directory-picker-browse',
      '@deepseek-ai/dsh-client-ui-directory-picker-native',
      '@deepseek-ai/dsh-client-ui-exec-host',
    ]))
    expect(mounted).not.toContain('@deepseek-ai/dsh-host-directory-picker-native')

    const tripwire = watchConsole(page)
    // The browser's boot audit reports an entry that did not activate, such as a bundle whose import missed the module
    // table, as a console message; the bundle never registers its button then, so the first such report ends the wait below.
    const bootFailures: string[] = []
    let reportBootFailure = (): void => {}
    const bootFailed = new Promise<void>((resolve) => { reportBootFailure = resolve })
    page.on('console', (message) => {
      if (!/did not activate|client-modules/u.test(message.text())) return
      bootFailures.push(message.text())
      reportBootFailure()
    })
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    // The sidebar header gains one button once the bundle has registered it: after Add workspace, 4px from it, in
    // the form of the header's own buttons. A boot failure ends the race first; the pending wait then rejects after
    // teardown, which this test has already failed.
    const offered = hostAction(page, ENGLISH)
    await Promise.race([offered.catch(() => {}), bootFailed])
    expect(bootFailures).toEqual([])
    const action = await offered
    const header = await headerButtons(page)
    expect(header.map(button => button.name)).toEqual(['Search sessions', 'View options', ENGLISH.add, ENGLISH.hosts])
    expect(header[3]).toEqual({ ...header[2], name: ENGLISH.hosts, left: header[2]!.left + header[2]!.width + 4 })
    expect(await action.locator('svg').count()).toBe(1)
    // A pointer that rests on the button is told what it adds.
    await action.hover()
    await page.getByRole('tooltip').filter({ hasText: ENGLISH.hosts }).waitFor({ timeout: 5_000 })
    await page.mouse.move(0, 0)

    // Add workspace opens the directory browser of this machine at once, which can create a folder, whether or not
    // a host is registered. It offers nothing of the bundle.
    const local = page.getByRole('dialog', { name: ENGLISH.browser, exact: true })
    await page.getByRole('button', { name: ENGLISH.add, exact: true }).click()
    await local.getByRole('button', { name: 'New folder' }).waitFor({ timeout: 15_000 })
    expect(await local.getByRole('button', { name: /another machine/u }).count()).toBe(0)
    expect(await page.getByRole('dialog', { name: ENGLISH.hosts, exact: true }).count()).toBe(0)
    await local.getByRole('button', { name: ENGLISH.cancel, exact: true }).click()
    await local.waitFor({ state: 'detached' })
    expect(scaffold.ctx.workspaceRegistry.list().map(mainDirectoryOf)).not.toContain(workspace)

    // The workspace control of the New Session page has no workspace to list yet, so it opens the folder picker at
    // once, as it does without the bundle. A Session on this machine leaves the control its own name and no mark.
    const chip = page.getByRole('button', { name: 'Choose workspace', exact: true })
    expect(await page.locator('[data-exec-host-mark]').count()).toBe(0)
    await chip.click()
    await local.getByRole('button', { name: 'New folder' }).waitFor({ timeout: 15_000 })
    expect(await page.getByRole('menu').count()).toBe(0)
    await local.getByRole('button', { name: ENGLISH.cancel, exact: true }).click()
    await local.waitFor({ state: 'detached' })

    // Stage HOME/USERPROFILE so the spawned local daemon reports a deterministic home instead of the ambient user's.
    const realHome = process.env.HOME
    const realUserProfile = process.env.USERPROFILE
    process.env.HOME = stagedHome
    process.env.USERPROFILE = stagedHome
    const hosts = page.getByRole('dialog', { name: ENGLISH.hosts, exact: true })
    const dialog = page.getByRole('dialog', { name: ENGLISH.hostBrowser(EXEC_HOST), exact: true })
    try {
      // The header's button starts the flow: the list of hosts, or the only host's folders.
      await action.click()
      expect(await local.count()).toBe(0)
      if (!ONE_HOST) {
        // The list holds the hosts alone, each by its display name.
        await hosts.getByRole('button', { name: EXEC_HOST, exact: true }).waitFor({ timeout: 15_000 })
        expect(await hosts.locator('li button').allTextContents()).toEqual([EXEC_HOST, SSH_EXEC_HOST, MANAGED_SSH_EXEC_HOST])
      }
      // Choosing the execution host opens the directory browser on that host's home directory, under the host's name.
      await chooseHost(page, ENGLISH, EXEC_HOST)
      await dialog.getByRole('button', { name: 'Home', exact: true }).waitFor({ timeout: 15_000 })
      if (!ONE_HOST) {
        // Cancel leaves this host's folders, not the flow: the list of hosts comes back, focused on the host left.
        await dialog.getByRole('button', { name: ENGLISH.cancel, exact: true }).click()
        await expect.poll(() => hosts.getByRole('button', { name: EXEC_HOST, exact: true })
          .evaluate(row => row === document.activeElement), { timeout: 15_000 }).toBe(true)
        await chooseHost(page, ENGLISH, EXEC_HOST)
        await dialog.getByRole('button', { name: 'Home', exact: true }).waitFor({ timeout: 15_000 })
      }
      await dialog.getByRole('button', { name: 'home-project' }).waitFor({ timeout: 15_000 })
      // Navigating to a directory on the execution host lists its subdirectories.
      await dialog.getByRole('button', { name: 'Edit path' }).click()
      const pathInput = dialog.getByRole('textbox', { name: 'Edit path' })
      await pathInput.fill(workspace)
      await pathInput.press('Enter')
      await dialog.getByRole('button', { name: 'alpha' }).waitFor({ timeout: 15_000 })
      // An execution host creates no folders, so the dialog offers no New folder action.
      expect(await dialog.getByRole('button', { name: 'New folder' }).count()).toBe(0)
      await dialog.getByRole('button', { name: 'Open', exact: true }).click()
      await dialog.waitFor({ state: 'detached', timeout: 15_000 })
    } finally {
      if (realHome === undefined) delete process.env.HOME
      else process.env.HOME = realHome
      if (realUserProfile === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = realUserProfile
    }

    // The workspace is a directory of the configured store, named after the folder alone, as a local workspace is.
    const store = await realpath(join(world!, 'workspaces'))
    const titled = (name: string) => scaffold.ctx.workspaceRegistry.list()
      .find(entry => mainDirectoryOf(entry).startsWith(store) && basename(mainDirectoryOf(entry)) === name)
    await expect.poll(() => titled('workspace') !== undefined, { timeout: 15_000 }).toBe(true)
    const added = titled('workspace')!
    expect(added.title).toBe('workspace')
    await page.getByRole('treeitem').filter({ hasText: /^workspace/u }).first().waitFor({ timeout: 15_000 })

    // Adding a workspace opens a blank Session in it, which may use the host alone and runs in the chosen folder.
    const started = () => scaffold.ctx.agents.list().find(agent => agent.session.header.cwd === mainDirectoryOf(added))
    await expect.poll(() => started() !== undefined, { timeout: 15_000 }).toBe(true)
    const owner = started()!
    expect(scaffold.ctx.execHostPolicy.allowedHosts(owner.session)).toEqual([{ kind: 'exec-host', id: 'build', cwd: workspace }])
    expect(scaffold.ctx.workingDirectory.host(owner.session)).toEqual({ id: 'build', cwd: workspace })
    // The workspace control above the composer marks the host before the workspace's title, in one button whose name
    // starts with a statement of the host. Nothing of the bundle stands beside the workspace and preset controls.
    const control = page.getByRole('button', { name: `Runs on ${EXEC_HOST} Choose workspace`, exact: true })
    await control.waitFor({ timeout: 15_000 })
    expect(await control.locator('[data-exec-host-mark] > [aria-hidden="true"]').textContent()).toBe(EXEC_HOST)
    expect(await control.locator(':scope > span').last().textContent()).toBe('workspace')
    expect(await control.locator('button, [tabindex]').count()).toBe(0)
    const supplier = await control.locator('[data-slot="conversation.hero.workspace.mark"] > [data-slot-item]').getAttribute('data-plugin')
    expect(supplier).toBe('@deepseek-ai/dsh-client-ui-exec-host')
    expect(await page.locator(`[data-slot="conversation.hero.options"] [data-plugin="${supplier}"]`).count()).toBe(0)
    // At every width the row keeps its controls inside it, and the host's name gives way before the title and the
    // mode control.
    await rowFit(page)
    // A pointer that rests anywhere on the control, here on its title, is told the host and the folder on it, which
    // the row may have shortened or left out. The keyboard's focus is told the same.
    const explained = `Tool calls run on ${EXEC_HOST} in ${workspace}. The file tree, terminals, and diffs of this window show an empty folder on this machine.`
    const tip = page.getByRole('tooltip')
    await control.locator(':scope > span').last().hover()
    await tip.waitFor({ timeout: 5_000 })
    expect(await tip.textContent()).toBe(explained)
    expect(await control.locator('[role="tooltip"]').count()).toBe(0)
    await page.mouse.move(0, 0)
    await tip.waitFor({ state: 'detached', timeout: 5_000 })
    await page.keyboard.press('Shift')
    await control.focus()
    await tip.waitFor({ timeout: 5_000 })
    expect(await tip.textContent()).toBe(explained)
    // With a workspace to list, the control opens the workspace menu, which the tooltip gives way to. The menu is the
    // one it is without the bundle: it ends with Add workspace.
    await page.keyboard.press('Enter')
    const menu = page.getByRole('menu')
    await menu.getByRole('menuitem', { name: 'Add workspace…', exact: true }).waitFor({ timeout: 15_000 })
    expect(await tip.count()).toBe(0)
    expect((await menu.getByRole('menuitem').allTextContents()).at(-1)).toBe('Add workspace…')
    expect(await menu.getByRole('menuitem', { name: /another machine/u }).count()).toBe(0)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    // A second folder of the host, added the same way. Its name is wider than the control may be, which leaves the
    // mark the least room: its icon stays.
    await action.click()
    await chooseHost(page, ENGLISH, EXEC_HOST)
    await dialog.getByRole('button', { name: LONG_FOLDER }).click({ timeout: 15_000 })
    await dialog.getByRole('button', { name: 'Open', exact: true }).click()
    await dialog.waitFor({ state: 'detached', timeout: 15_000 })
    await expect.poll(() => titled(LONG_FOLDER) !== undefined, { timeout: 15_000 }).toBe(true)
    await expect.poll(async () => await control.locator(':scope > span').last().textContent(), { timeout: 15_000 }).toBe(LONG_FOLDER)
    await rowFit(page)
    // A relative path of a tool call resolves in the folder on the host; the local directory holds nothing.
    const { results } = await scaffold.ctx.tools.execute({
      calls: [{ type: 'tool-call', id: ToolCallId('read-on-host'), name: 'read', arguments: JSON.stringify({ file_path: 'where.txt' }) }],
      signal: AbortSignal.timeout(30_000), agent: owner,
    })
    expect(results[0]?.result.content.map(block => block.type === 'text' ? block.text : '').join('')).toContain('on the execution host')
    expect(await readdir(mainDirectoryOf(added))).toEqual([])

    // A Session on this machine has the workspace control it has without the bundle, also with a title too long for
    // the row: no mark, its own name, and a width the row does not shorten below the control's own limit.
    await page.getByRole('button', { name: ENGLISH.add, exact: true }).click()
    await local.getByRole('button', { name: 'Edit path' }).click({ timeout: 15_000 })
    await local.getByRole('textbox', { name: 'Edit path' }).fill(join(world!, LONG_LOCAL_FOLDER))
    await local.getByRole('textbox', { name: 'Edit path' }).press('Enter')
    await local.getByRole('button', { name: 'Open', exact: true }).click()
    await local.waitFor({ state: 'detached', timeout: 15_000 })
    const plain = page.getByRole('button', { name: 'Choose workspace', exact: true })
    await expect.poll(async () => await plain.locator(':scope > span').last().textContent(), { timeout: 15_000 }).toBe(LONG_LOCAL_FOLDER)
    await unmarkedFit(page)

    expect(bootFailures).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 120_000)

  // The fake OpenSSH runs the remote command in /bin/sh.
  it.skipIf(process.platform === 'win32')('shows Chinese recovery instructions and the log when Node.js is missing from the SSH destination, and returns to the hosts', async () => {
    const chinesePage = await browser.newPage({ locale: 'zh-CN' })
    onTestFinished(() => chinesePage.close())
    onTestFailed(() => saveFailureShot(chinesePage, 'web-e2e-exec-host-missing-node'))
    const tripwire = watchConsole(chinesePage)
    await chinesePage.goto(scaffold.authenticatedUrl)
    await (await hostAction(chinesePage, CHINESE)).click()
    const hosts = chinesePage.getByRole('dialog', { name: CHINESE.hosts, exact: true })
    await hosts.getByRole('button', { name: SSH_EXEC_HOST, exact: true }).click()
    // The host cannot be opened, so its connection dialog says why instead of its folders.
    const failed = chinesePage.getByRole('dialog', { name: `无法连接到 ${SSH_EXEC_HOST}`, exact: true })
    const notice = failed.getByRole('alert')
    await notice.getByText(/未找到 Node\.js/u).waitFor({ timeout: 15_000 })
    await compareOrRefreshGolden(FAILURE_EXPECTED, await notice.ariaSnapshot(), webSnapshotMode())
    // The failure replaces the stage and its bar; the diagnostic log stays, in the shared code card.
    expect(await failed.getByRole('progressbar').count()).toBe(0)
    expect(await failed.textContent()).toContain('连接日志')
    expect(await failed.locator('pre').textContent()).toContain('missing-node')
    expect(await failed.getByRole('button', { name: '复制', exact: true }).isVisible()).toBe(true)
    expect(await chinesePage.getByRole('dialog', { name: CHINESE.hostBrowser(SSH_EXEC_HOST), exact: true }).count()).toBe(0)
    // Cancel returns to the hosts, with the focus on the host that was left and no reason above the list.
    await failed.getByRole('button', { name: CHINESE.cancel, exact: true }).click()
    await failed.waitFor({ state: 'detached' })
    await expect.poll(() => hosts.getByRole('button', { name: SSH_EXEC_HOST, exact: true })
      .evaluate(row => row === document.activeElement), SETTLE).toBe(true)
    expect(await hosts.getByRole('alert').count()).toBe(0)
    // Another host can be chosen at once.
    await hosts.getByRole('button', { name: EXEC_HOST, exact: true }).click()
    const dialog = chinesePage.getByRole('dialog', { name: CHINESE.hostBrowser(EXEC_HOST), exact: true })
    await dialog.waitFor({ timeout: 15_000 })
    await dialog.getByRole('button', { name: CHINESE.cancel, exact: true }).click()
    await hosts.locator('li button').first().waitFor()
    expect(await hosts.getByRole('alert').count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('explains how to recover when managed Node installation fails', async () => {
    const runtimePage = await newEnglishPage(browser)
    onTestFinished(() => runtimePage.close())
    onTestFailed(() => saveFailureShot(runtimePage, 'web-e2e-host-runtime-install'))
    await runtimePage.goto(scaffold.authenticatedUrl)
    await (await hostAction(runtimePage, ENGLISH)).click()
    const hosts = runtimePage.getByRole('dialog', { name: ENGLISH.hosts, exact: true })
    await hosts.getByRole('button', { name: MANAGED_SSH_EXEC_HOST, exact: true }).click()
    const failed = runtimePage.getByRole('dialog', { name: `Couldn’t connect to ${MANAGED_SSH_EXEC_HOST}`, exact: true })
    const notice = failed.getByRole('alert').filter({ hasText: 'bootstrap.node.sources' })
    await notice.waitFor({ timeout: 15_000 })
    await compareOrRefreshGolden(RUNTIME_FAILURE_EXPECTED, await notice.ariaSnapshot(), webSnapshotMode())
    expect(await failed.locator('pre').textContent()).toContain('error: ')
    expect(await failed.getByRole('button', { name: 'Retry', exact: true }).isVisible()).toBe(true)
    expect(await failed.getByRole('button', { name: 'Open', exact: true }).count()).toBe(0)
  })
})

// The fake OpenSSH runs the remote command in /bin/sh.
describe.skipIf(process.platform === 'win32')('web e2e: a folder on the only execution host', () => {
  let world: string | undefined
  let node: string
  let scaffold: WebScaffold
  let browser: Browser

  beforeAll(async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-web-e2e-exec-host-one-')))
    world = root
    // The destination's Node.js, which is missing until the case installs it.
    node = join(root, 'node')
    const overlay = join(root, 'exec-host.overlay.yml')
    await writeFile(overlay, stringifyEntryYaml([{
      insert: [
        { id: 'exec-host', name: '@deepseek-ai/dsh-exec-host' },
        { id: 'exec-host-ssh', name: '@deepseek-ai/dsh-exec-host-ssh', config: { ...await sshDestination(root), displayName: SSH_EXEC_HOST, node } },
        { id: 'exec-host-policy', name: '@deepseek-ai/dsh-exec-host-policy' },
        { id: 'client-ui-exec-host', name: '@deepseek-ai/dsh-client-ui-exec-host', config: { workspaces: join(root, 'workspaces') } },
      ],
    }]))
    scaffold = await launchWebScaffold({ extraOverlayPath: overlay, extraInstallAnchors: INSTALL_ANCHORS })
    browser = await chromium.launch()
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    if (world !== undefined) await rm(world, { recursive: true, force: true })
  })

  it('reports in the connection dialog why the only host cannot be opened, retries from there, and then opens its folders at once', async () => {
    const page = await newEnglishPage(browser)
    onTestFinished(() => page.close())
    onTestFailed(() => saveFailureShot(page, 'web-e2e-exec-host-one-host'))
    const tripwire = watchConsole(page)
    // The Host lists this one host from its start to its end.
    await expect.poll(() => scaffold.ctx.execHosts.list().map(host => host.displayName), SETTLE).toEqual([SSH_EXEC_HOST])
    await page.goto(scaffold.authenticatedUrl)
    const action = await hostAction(page, ENGLISH)
    const hosts = page.getByRole('dialog', { name: ENGLISH.hosts, exact: true })
    const failed = page.getByRole('dialog', { name: `Couldn’t connect to ${SSH_EXEC_HOST}`, exact: true })
    const dialog = page.getByRole('dialog', { name: ENGLISH.hostBrowser(SSH_EXEC_HOST), exact: true })
    const focused = (target: Locator): Promise<boolean> => target.evaluate(element => element === document.activeElement)

    // The destination has no Node.js. With one host the flow skips the list, and nothing else on the page would
    // say why no folder dialog comes up, so the connection dialog says it, with the log of the attempt.
    await action.click()
    const notice = failed.getByRole('alert')
    await notice.waitFor({ timeout: 30_000 })
    expect(await notice.textContent()).toContain(`Node.js was not found on ${SSH_EXEC_HOST}`)
    expect(await failed.getByRole('region', { name: 'Connection log', exact: true }).count()).toBe(1)
    expect(await hosts.count()).toBe(0)
    expect(await dialog.count()).toBe(0)

    // Node.js is installed on the destination, and Retry opens the host and then its folders.
    await writeFile(node, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o755 })
    await failed.getByRole('button', { name: 'Retry', exact: true }).click()
    await dialog.getByRole('button', { name: 'Home', exact: true }).waitFor({ timeout: 30_000 })
    expect(await failed.count()).toBe(0)
    // The flow has shown no list, so Cancel ends it, with the focus back on the header's button.
    await dialog.getByRole('button', { name: ENGLISH.cancel, exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    expect(await page.getByRole('dialog').count()).toBe(0)
    await expect.poll(() => focused(action), SETTLE).toBe(true)

    // The next flow has one working host: its folders open at once, without a list or a connection dialog.
    await action.click()
    await dialog.getByRole('button', { name: 'Home', exact: true }).waitFor({ timeout: 30_000 })
    expect(await hosts.count()).toBe(0)
    await dialog.getByRole('button', { name: ENGLISH.cancel, exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    await expect.poll(() => focused(action), SETTLE).toBe(true)
    expect(scaffold.ctx.execHosts.list().map(host => host.displayName)).toEqual([SSH_EXEC_HOST])
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
