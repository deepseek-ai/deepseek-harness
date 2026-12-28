/**
 * A remote server added from the Connectors section's `+` header action is an MCP server row of the profile patch
 * whose token stays in credentials: the row follows its sidebar switch, the manager probes with the stored token,
 * and removal deletes both.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import yaml from 'js-yaml'
import { chromium, type Browser } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { startHttpMcpFixture, type HttpMcpFixture } from '../../../packages/mcp/mcp-client/tests/http-fixture.ts'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspaceZh, settleResponsiveLayout, ZH_BROWSER_LOCALE } from './support.ts'

const BUNDLE = '@deepseek-ai/dsh-client-ui-connectors'
const ROW = 'mcp-server-fixture'

/** One item of a profile patch: an override that names a row, or the rows the patch adds. */
interface PatchItem {
  readonly id?: string
  readonly insert?: readonly { readonly id: string }[]
}

it('opens the new server form from the Connectors section `+` button, adds a remote server with a bearer token, switches it off and on, replaces the token, tests it, and removes the row and token', async () => {
  const owned: { scaffold?: WebScaffold; browser?: Browser; fixture?: HttpMcpFixture } = {}
  onTestFinished(async () => {
    try { await owned.browser?.close() } finally {
      try { await owned.scaffold?.close() } finally { await owned.fixture?.close() }
    }
  })
  const fixture = owned.fixture = await startHttpMcpFixture()
  const scaffold = owned.scaffold = await launchWebScaffold({ profile: { packages: [], bundles: [BUNDLE] } })
  const home = (...path: string[]): Promise<string> => readFile(join(scaffold.harnessHome, ...path), 'utf8')
  /** What the profile patch holds for the server: the row it adds, then each override that names the row. */
  const patched = async (): Promise<unknown[]> => (yaml.load(await home('profiles', 'scaffold', 'cordis.patch.yml')) as PatchItem[])
    .flatMap(item => item.insert?.filter(row => row.id === ROW) ?? (item.id === ROW ? [item] : []))
  const browser = owned.browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: ZH_BROWSER_LOCALE, reducedMotion: 'reduce' })
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
  const panel = page.locator('[data-plugin-panel]')
  const connectorsSection = panel.locator('[data-mine-group="connectors"]')
  await connectorsSection.waitFor()

  await connectorsSection.getByRole('button', { name: '添加 MCP 服务器', exact: true }).click()
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/connectors-custom-servers/add-menu.expected.md', import.meta.url)),
    await captureStableAria(page, '[role="menu"]', scaffold.workspaceCwd), webSnapshotMode())
  await page.getByRole('menuitem', { name: '添加 MCP 服务器', exact: true }).click()
  const adding = page.getByRole('dialog', { name: '添加 MCP 服务器', exact: true })
  await adding.waitFor()
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/connectors-custom-servers/add-dialog.expected.md', import.meta.url)),
    await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd), webSnapshotMode())
  await adding.getByRole('textbox', { name: '名称', exact: true }).fill('fixture')
  await adding.getByRole('textbox', { name: 'URL', exact: true }).fill(fixture.url)
  await adding.getByRole('tab', { name: 'Bearer 令牌', exact: true }).click()
  await adding.getByLabel('令牌', { exact: true }).fill('fixture-token')
  await adding.getByRole('button', { name: '保存', exact: true }).click()
  await adding.waitFor({ state: 'detached' })
  const serverPage = panel.locator('[data-custom-server-page]')

  // Saving selects the new server in the Connectors section as the first entry and switches to its edit page.
  await serverPage.getByRole('heading', { name: '编辑 fixture' }).waitFor()
  const urlInput = serverPage.getByRole('textbox', { name: 'URL', exact: true })
  const editor = await urlInput.elementHandle()
  await urlInput.fill(`${fixture.url}?draft`)
  await connectorsSection.getByRole('button', { name: '添加 MCP 服务器', exact: true }).click()
  await page.getByRole('menuitem', { name: '添加 MCP 服务器', exact: true }).click()
  await adding.getByRole('button', { name: '关闭', exact: true }).click()
  expect(await editor!.evaluate(element => element.isConnected)).toBe(true)
  expect(await urlInput.inputValue()).toBe(`${fixture.url}?draft`)
  await urlInput.fill(fixture.url)
  for (const width of [1920, 1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await settleResponsiveLayout(page)
    if (!await serverPage.isVisible()) await connectorsSection.getByRole('button', { name: 'fixture', exact: true }).click()
    const geometry = await serverPage.evaluate((element) => {
      const form = element.getBoundingClientRect()
      const pane = element.closest('[class*="detailPane"]')!.getBoundingClientRect()
      const content = element.closest('[data-plugin-section-detail]')!.parentElement!.getBoundingClientRect()
      const fields = element.querySelector('label')!.getBoundingClientRect()
      return {
        width: form.width, paneWidth: pane.width, center: (form.left + form.right - pane.left - pane.right) / 2,
        top: form.top - content.top, formWidth: fields.width, formInset: fields.left - form.left,
      }
    })
    expect(geometry.width).toBe(Math.min(960, geometry.paneWidth - (width === 390 ? 40 : 80)))
    expect(geometry.formWidth).toBe(geometry.width)
    expect(geometry.formInset).toBe(0)
    expect(Math.abs(geometry.center)).toBeLessThanOrEqual(0.5)
    expect(geometry.top).toBe(width === 390 ? 20 : 44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
    expect(await editor!.evaluate(element => element.isConnected)).toBe(true)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await settleResponsiveLayout(page)
  const rowButton = connectorsSection.getByRole('button', { name: 'fixture', exact: true })
  await rowButton.waitFor()
  expect(await connectorsSection.locator('[data-enabled] > button').first().textContent()).toBe('fixture')
  const row = rowButton.locator('..')
  // A server without OAuth has no account section.
  expect(await serverPage.locator('[data-connector-account]').count()).toBe(0)
  const added = {
    id: ROW,
    name: '@deepseek-ai/dsh-mcp-manager/server',
    config: { serverName: 'fixture', transport: 'streamable-http', url: fixture.url, headers: { Authorization: 'Bearer ${credential:MCP_FIXTURE_TOKEN}' } },
  }
  expect(await patched()).toEqual([added])
  expect(await home('.credentials.yaml')).toContain('MCP_FIXTURE_TOKEN: fixture-token')

  await row.hover()
  const enabled = (checked: boolean) => row.getByRole('switch', { name: '启用 fixture', exact: true, checked })
  await enabled(true).click()
  await enabled(false).waitFor()
  expect(await patched()).toEqual([added, { id: ROW, disabled: true }])
  await enabled(false).click()
  await enabled(true).waitFor()
  expect(await patched()).toEqual([added])

  // A save that enters a secret leaves the form without changes, so the test is available on the same page.
  const test = serverPage.getByRole('button', { name: '测试连接', exact: true })
  const token = serverPage.getByLabel('令牌', { exact: true })
  await token.fill('replaced-token')
  expect(await test.isDisabled()).toBe(true)
  await serverPage.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => test.isDisabled(), { timeout: 10_000 }).toBe(false)
  expect(await token.inputValue()).toBe('')
  expect(await home('.credentials.yaml')).toContain('MCP_FIXTURE_TOKEN: replaced-token')

  await test.click()
  await serverPage.getByText('连接成功，共 1 个工具').waitFor()
  expect(fixture.authorization).toContain('Bearer replaced-token')

  await serverPage.getByRole('button', { name: '删除', exact: true }).click()
  await page.getByRole('dialog', { name: '删除 fixture？' }).getByRole('button', { name: '删除', exact: true }).click()
  await rowButton.waitFor({ state: 'detached' })
  expect(await patched()).toEqual([])
  // The removal deletes the token after the row, so the list can be empty before the token is gone.
  await expect.poll(() => home('.credentials.yaml'), { timeout: 10_000 }).not.toContain('MCP_FIXTURE_TOKEN')
})
