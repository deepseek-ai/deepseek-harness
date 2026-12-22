/**
 * Unified review and worktree opt-in through the shipped plugin manager, profile, and Loader, and the worktree rows
 * without the forge rows.
 */

import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { FiberState } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-experimental-worktree'
import type {} from '@deepseek-ai/dsh-experimental-client-ui-forge'
import type {} from '@deepseek-ai/dsh-client-ui-worktree'
import type { Page } from 'playwright'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, PLUGIN_TOGGLE_SETTLE_MS, saveFailureShot } from './support.ts'

const BUNDLE = '@deepseek-ai/dsh-experimental-forge-bundle'
const STANDALONE = '@deepseek-ai/dsh-experimental-tool-worktree'
const exec = promisify(execFile)

/**
 * Launch the Web app with the in-page directory picker and the given overlays, connect a fresh Workspace, and run
 * Git in its directory without the machine's configuration. The test's teardown closes the browser and the app.
 * @param overlays - overlay files beside this spec, applied after the directory picker's.
 * @param failureShot - name of the screenshot a failed test saves.
 * @returns the app, the page with its console watch, the Workspace's Agent and directory, and the Git runner.
 */
async function openWorkspace(overlays: readonly string[], failureShot: string) {
  const scaffold = await launchWebScaffold({
    extraOverlayPath: ['./pin-browse-picker.overlay.yml', ...overlays].map(overlay => fileURLToPath(new URL(overlay, import.meta.url))),
  })
  const browserPromise = chromium.launch()
  onTestFinished(async () => {
    try {
      await (await browserPromise).close()
    } finally {
      await scaffold.close()
    }
  })
  const browser = await browserPromise
  const page: Page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, failureShot))
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  await connectFreshWorkspace(page, scaffold.workspaceCwd)
  const agent = scaffold.ctx.agents.list()[0]
  if (agent === undefined) throw new Error('connected workspace did not create an Agent')
  const repository = agent.session.header.cwd
  if (repository === undefined) throw new Error('connected workspace has no directory')
  const git = (...args: string[]) => exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: repository,
    env: {
      ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '', GIT_CONFIG_PARAMETERS: '', GIT_CONFIG_COUNT: '0',
      GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined,
    },
  })
  return { scaffold, page, tripwire, agent, repository, git }
}

it('persists the unified review and worktree switch and retains checkouts after disabling', async () => {
  const { scaffold, page, tripwire, agent, repository, git } = await openWorkspace([], 'web-e2e-worktree-opt-in')
  await git('init', '-b', 'main')
  await git('config', 'core.autocrlf', 'false')
  await writeFile(join(repository, 'retained.txt'), 'retained checkout\n')
  await git('add', 'retained.txt')
  await git('-c', 'user.name=Worktree fixture', '-c', 'user.email=worktree@example.invalid', '-c', 'commit.gpgSign=false',
    'commit', '-m', 'initial')

  const tools = () => scaffold.ctx.tools.getAll(agent).map(tool => tool.name)
  const rows = () => [...scaffold.ctx.loader.entries()]
    .filter(entry => ['worktree', 'tool-worktree', 'worktree-ui'].includes(entry.options.id) && entry.fiber?.state === FiberState.ACTIVE)
  const selectedBundles = async (): Promise<string[]> => {
    const manifest = JSON.parse(await readFile(join(scaffold.harnessHome, 'profiles/scaffold/package.json'), 'utf8')) as {
      dsh: { profile: { bundles: string[] } }
    }
    return manifest.dsh.profile.bundles
  }
  const openPlugins = async () => {
    await page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Plugins', exact: true }).click()
    const panel = page.locator('[data-plugin-panel]')
    await panel.getByRole('heading', { name: 'Plugins', exact: true }).waitFor()
    return panel
  }
  let panel = await openPlugins()
  let card = panel.locator(`[data-mine-group="experimental"] [data-plugin-package="${BUNDLE}"]`)
  await card.getByRole('button', { name: 'Change requests & worktrees', exact: true }).click()
  const detail = panel.locator(`[data-plugin-detail="${BUNDLE}"]`)
  await detail.waitFor()
  expect(await panel.locator(`[data-plugin-package="${STANDALONE}"]`).count()).toBe(0)
  expect(await detail.getByText('Experimental', { exact: true }).count()).toBe(1)
  let toggle = detail.getByRole('switch', { name: 'Enable Change requests & worktrees', exact: true })
  expect(await toggle.getAttribute('aria-checked')).toBe('false')
  expect(await selectedBundles()).not.toContain(BUNDLE)
  expect(rows()).toEqual([])
  expect(scaffold.ctx.get('worktrees')).toBeUndefined()
  expect(scaffold.ctx.get('forgePanel')).toBeUndefined()
  expect(scaffold.ctx.get('worktreeUi')).toBeUndefined()
  expect(tools()).not.toContain('enter_worktree')
  expect(tools()).not.toContain('exit_worktree')

  await toggle.click()
  await expect.poll(() => rows().length, { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe(3)
  await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
  expect(await selectedBundles()).toContain(BUNDLE)
  expect(tools()).toContain('enter_worktree')
  expect(tools()).toContain('exit_worktree')
  expect(scaffold.ctx.get('forgePanel')).toBeDefined()
  expect(scaffold.ctx.get('worktreeUi')).toBeDefined()
  const created = { path: join(repository, '.agents/worktrees/gui-opt-in'), baseCommit: (await git('rev-parse', 'HEAD')).stdout.trim() }
  const result = await scaffold.ctx.tools.execute({
    agent, signal: new AbortController().signal,
    calls: [{ type: 'tool-call', id: brandString<ToolCallId>('gui-opt-in'), name: 'enter_worktree', arguments: JSON.stringify({ name: 'gui-opt-in' }) }],
  })
  expect(result.results[0]?.result.isError).not.toBe(true)
  expect(result.results[0]?.result.value).toEqual({ ...created, branch: 'gui-opt-in', repositoryRoot: repository, created: true })
  expect(await readFile(join(created.path, 'retained.txt'), 'utf8')).toBe('retained checkout\n')
  expect(scaffold.ctx.workingDirectory.get(agent.session)).toBe(created.path)

  await page.reload({ waitUntil: 'load' })
  panel = await openPlugins()
  card = panel.locator(`[data-mine-group="experimental"] [data-plugin-package="${BUNDLE}"]`)
  await card.getByRole('button', { name: 'Change requests & worktrees', exact: true }).click()
  toggle = panel.locator(`[data-plugin-detail="${BUNDLE}"]`).getByRole('switch', { name: 'Enable Change requests & worktrees', exact: true })
  await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('true')
  expect(tools()).toContain('enter_worktree')
  await toggle.click()
  await expect.poll(() => rows().length, { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe(0)
  await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
  expect(await selectedBundles()).not.toContain(BUNDLE)
  expect(scaffold.ctx.get('worktrees')).toBeUndefined()
  expect(scaffold.ctx.get('forgePanel')).toBeUndefined()
  expect(scaffold.ctx.get('worktreeUi')).toBeUndefined()
  expect(tools()).not.toContain('enter_worktree')
  expect(tools()).not.toContain('exit_worktree')
  expect(await readFile(join(created.path, 'retained.txt'), 'utf8')).toBe('retained checkout\n')
  expect((await git('show-ref', '--verify', 'refs/heads/gui-opt-in')).stdout).toContain(created.baseCommit)
  expect(scaffold.ctx.workingDirectory.get(agent.session)).toBe(created.path)

  await page.reload({ waitUntil: 'load' })
  panel = await openPlugins()
  await panel.locator(`[data-plugin-package="${BUNDLE}"]`).getByRole('button').click()
  await expect.poll(() => panel.getByRole('switch', { name: 'Enable Change requests & worktrees', exact: true })
    .getAttribute('aria-checked')).toBe('false')
  expect(tools()).not.toContain('enter_worktree')
  expect(await selectedBundles()).not.toContain(BUNDLE)
  expect(tripwire.pageErrors).toEqual([])
})

it('offers the worktree option without the forge rows and requests the branch it shows after a read on window focus', async () => {
  const { scaffold, page, tripwire, agent, repository, git } = await openWorkspace(['./worktree-only.overlay.yml'], 'web-e2e-worktree-only')
  const commit = async (file: string): Promise<void> => {
    await writeFile(join(repository, file), `${file}\n`)
    await git('add', file)
    await git('-c', 'user.name=Worktree fixture', '-c', 'user.email=worktree@example.invalid', '-c', 'commit.gpgSign=false',
      'commit', '-m', file)
  }

  expect(scaffold.ctx.get('worktrees')).toBeDefined()
  expect(scaffold.ctx.get('worktreeUi')).toBeDefined()
  expect(scaffold.ctx.get('forgePanel')).toBeUndefined()
  expect(scaffold.ctx.get('forge')).toBeUndefined()
  // The directory becomes a checkout after the page opened it; the option reads it again when the window regains focus.
  const option = page.locator('[data-forge-worktree]')
  expect(await option.count()).toBe(0)
  await git('init', '-b', 'main')
  await git('config', 'core.autocrlf', 'false')
  await commit('main.txt')
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  await option.getByText('main', { exact: true }).waitFor({ timeout: 20_000 })

  // A branch switched outside the Session shows after the next read, and checking the option requests the branch it shows.
  await git('checkout', '-b', 'other')
  await commit('other.txt')
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  await option.getByText('other', { exact: true }).waitFor({ timeout: 20_000 })
  await option.getByRole('checkbox', { name: 'New worktree', exact: true }).check()
  await expect.poll(() => scaffold.ctx.worktrees.sessionState(agent.session).request, { timeout: 20_000 })
    .toEqual({ from: 'refs/heads/other', name: null })
  await option.getByRole('button', { name: 'From other', exact: true }).waitFor({ timeout: 20_000 })
  expect(tripwire.pageErrors).toEqual([])
})
