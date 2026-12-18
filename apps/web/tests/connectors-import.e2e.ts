/**
 * The Connectors tab imports the MCP servers of the Codex, Claude Code, Kimi Code, ZCode, and Antigravity configuration
 * files. The Host reads the files that `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `KIMI_CODE_HOME`, and `HOME` locate, and the
 * dialog lists the servers of one tool at a time, by name. A picked server becomes a server row of the profile patch that carries
 * its URL, and none of its headers. A later import lists no server that a row already holds, and tags a server whose
 * name a row holds with another URL.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import yaml from 'js-yaml'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { startHttpMcpFixture } from '../../../packages/mcp/mcp-client/tests/http-fixture.ts'
import { launchWebScaffold } from './scaffold.ts'
import { connectFreshWorkspaceZh, ZH_BROWSER_LOCALE } from './support.ts'

const BUNDLE = '@deepseek-ai/dsh-client-ui-connectors'
const SERVER_ROW = '@deepseek-ai/dsh-mcp-manager/server'

/** One item of a profile patch: an override that names a row, or the rows the patch adds. */
interface PatchItem {
  readonly name?: string
  readonly insert?: readonly { readonly name: string }[]
}

it('lists the servers of each tool\'s file by name, one tool at a time, imports the picked ones as server rows without their headers, and lists them no more', async () => {
  const root = await mkdtemp(join(tmpdir(), 'connectors-import-web-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const docs = await startHttpMcpFixture()
  onTestFinished(() => docs.close())
  const search = await startHttpMcpFixture()
  onTestFinished(() => search.close())
  const tracker = await startHttpMcpFixture()
  onTestFinished(() => tracker.close())
  const notes = await startHttpMcpFixture()
  onTestFinished(() => notes.close())
  const maps = await startHttpMcpFixture()
  onTestFinished(() => maps.close())
  const sheets = await startHttpMcpFixture()
  onTestFinished(() => sheets.close())

  const codexHome = join(root, 'codex')
  const claudeConfigDir = join(root, 'claude')
  const kimiCodeHome = join(root, 'kimi')
  // ZCode and Antigravity keep their files under the home directory, which `HOME` names for them.
  const home = join(root, 'home')
  const zcodeDirectory = join(home, '.zcode', 'cli')
  const antigravityDirectory = join(home, '.gemini', 'config')
  const project = join(root, 'project')
  for (const directory of [codexHome, claudeConfigDir, kimiCodeHome, zcodeDirectory, antigravityDirectory, project]) {
    await mkdir(directory, { recursive: true })
  }
  await writeFile(join(codexHome, 'config.toml'), [
    '[mcp_servers.docs]',
    `url = "${docs.url}"`,
    'http_headers = { Authorization = "Bearer fixture-token" }',
    '',
    '[mcp_servers.search]',
    `url = "${search.url}"`,
    '',
  ].join('\n'))
  await writeFile(join(claudeConfigDir, '.claude.json'), JSON.stringify({
    mcpServers: {
      tracker: { type: 'http', url: tracker.url },
      events: { type: 'sse', url: 'https://events.example/sse' },
    },
    projects: { [project]: { mcpServers: { files: { command: 'node', args: ['server.js'] } } } },
  }))
  await writeFile(join(kimiCodeHome, 'mcp.json'), JSON.stringify({
    mcpServers: { notes: { url: notes.url, headers: { Authorization: 'Bearer fixture-token' } } },
  }))
  await writeFile(join(zcodeDirectory, 'config.json'), JSON.stringify({
    mcp: { servers: { maps: { type: 'http', url: maps.url, headers: { Authorization: 'Bearer fixture-token' } } } },
  }))
  await writeFile(join(antigravityDirectory, 'mcp_config.json'), JSON.stringify({
    mcpServers: {
      sheets: { serverUrl: sheets.url, headers: { Authorization: 'Bearer fixture-token' } },
      drive: { url: 'https://drive.example/mcp', disabled: true },
    },
  }))

  const scaffold = await launchWebScaffold({
    profile: { packages: [], bundles: [BUNDLE] },
    // The Host takes the directories from the launch environment, so the scan reads none of the developer's files.
    openInAppEnvironment: createLaunchEnvironmentSnapshot([
      { source: 'process', values: { CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: claudeConfigDir, KIMI_CODE_HOME: kimiCodeHome, HOME: home } },
    ]),
  })
  onTestFinished(() => scaffold.close())
  const patch = (): Promise<string> => readFile(join(scaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml'), 'utf8')
  /** What the profile patch holds for MCP servers: the rows it adds, then each override that names a server row. */
  const serverItems = async (): Promise<unknown[]> => (yaml.load(await patch()) as PatchItem[])
    .flatMap(entry => entry.insert?.filter(row => row.name === SERVER_ROW) ?? (entry.name === SERVER_ROW ? [entry] : []))
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: ZH_BROWSER_LOCALE, reducedMotion: 'reduce' })
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
  const panel = page.locator('[data-plugin-panel]')
  const connectors = panel.locator('[data-mine-group="connectors"]')
  const openImport = async (): Promise<void> => {
    await connectors.getByRole('button', { name: '添加 MCP 服务器', exact: true }).click()
    await page.getByRole('menuitem', { name: '导入 MCP 服务器', exact: true }).click()
  }
  await openImport()
  const dialog = page.getByRole('dialog', { name: '导入 MCP 服务器', exact: true })
  await dialog.getByText('只导入名称和 URL 或命令；请求头、环境变量和认证请在导入后设置', { exact: true }).waitFor()
  const tools = dialog.getByRole('group', { name: '来源', exact: true })
  const tool = (name: string) => tools.getByRole('button', { name, exact: true })
  // The list that shows is the group its tool's button names; the lists that do not show are hidden.
  const list = dialog.getByRole('group', { name: /^(Codex|Claude Code|Kimi Code|ZCode|Antigravity)$/ })
  const server = (name: string) => list.getByRole('checkbox', { name, exact: true })
  // The dialog opens on Codex, whose list names its servers and nothing else of them.
  expect(await tool('Codex').getAttribute('aria-pressed')).toBe('true')
  expect(await server('docs').isChecked()).toBe(true)
  expect(await server('search').isChecked()).toBe(true)
  expect(await list.textContent()).toBe('docssearch')

  await tool('Kimi Code').click()
  expect(await server('notes').isChecked()).toBe(true)
  await tool('ZCode').click()
  expect(await server('maps').isChecked()).toBe(true)
  // A server that Antigravity has switched off is listed without a pick, and its tag says so.
  await tool('Antigravity').click()
  expect(await server('sheets').isChecked()).toBe(true)
  expect(await server('drive').isChecked()).toBe(false)
  await list.getByRole('button', { name: '已停用', exact: true }).waitFor()

  await tool('Claude Code').click()
  expect(await server('tracker').isChecked()).toBe(true)
  // A server whose connection DSH does not support takes no pick, and its tag gives the reason.
  expect(await server('events').isDisabled()).toBe(true)
  await list.getByRole('button', { name: '无法导入', exact: true }).hover()
  await page.getByRole('tooltip').getByText('不支持 sse 连接方式', { exact: true }).waitFor()

  // A project's server is listed under the project's folder and starts without a pick. With its local command picked,
  // Import asks in a second dialog, which names the command, and the import waits there for the risk acknowledgement.
  const files = list.getByRole('region', { name: '项目 project', exact: true }).getByRole('checkbox', { name: 'files', exact: true })
  const confirm = dialog.getByRole('button', { name: '导入', exact: true })
  expect(await files.isChecked()).toBe(false)
  await files.check()
  await dialog.getByText('已选 7 个', { exact: true }).waitFor()
  await confirm.click()
  const question = page.getByRole('dialog', { name: '运行本地命令？', exact: true })
  await question.getByText('导入后，DSH 会以你的用户权限在本机运行“node server.js”，不经过沙箱。只导入你信任的命令。', { exact: true }).waitFor()
  const acknowledged = question.getByRole('button', { name: '导入', exact: true })
  expect(await acknowledged.isDisabled()).toBe(true)
  await question.getByRole('checkbox', { name: '我了解这个命令会以我的权限运行', exact: true }).check()
  expect(await acknowledged.isDisabled()).toBe(false)
  await question.getByRole('button', { name: '取消', exact: true }).click()
  await question.waitFor({ state: 'detached' })
  await files.uncheck()

  // The import writes the picks of every list, and the dialog closes once every pick is imported.
  await dialog.getByText('已选 6 个', { exact: true }).waitFor()
  await confirm.click()
  await dialog.waitFor({ state: 'detached', timeout: 60_000 })
  await panel.locator('[data-custom-server-page="docs"]').getByRole('heading', { name: '编辑 docs', exact: true }).waitFor()
  expect(await connectors.getByRole('button', { name: 'docs', exact: true }).getAttribute('aria-current')).toBe('page')

  const item = (name: string, url: string) => ({
    id: `mcp-server-${name}`, name: SERVER_ROW, config: { serverName: name, transport: 'streamable-http', url, headers: {} },
  })
  // Each row carries its URL alone: the header of a Codex, Kimi Code, ZCode, or Antigravity entry is not imported.
  expect(await serverItems()).toEqual([
    item('docs', docs.url), item('search', search.url), item('tracker', tracker.url), item('notes', notes.url), item('maps', maps.url),
    item('sheets', sheets.url),
  ])
  expect(await patch()).not.toContain('fixture-token')

  const expand = connectors.getByRole('button', { name: /^展开其余/ })
  if (await expand.count() > 0) await expand.click()
  for (const [name, url] of [
    ['docs', docs.url],
    ['search', search.url],
    ['tracker', tracker.url],
    ['notes', notes.url],
    ['maps', maps.url],
    ['sheets', sheets.url],
  ] as const) {
    await connectors.getByRole('button', { name, exact: true }).click()
    await expect.poll(() => panel.locator('[data-custom-server-page]').getByRole('textbox', { name: 'URL', exact: true }).inputValue()).toBe(url)
  }
  // The imported row connects without the token of its source entry.
  await expect.poll(() => docs.authorization.length, { timeout: 20_000 }).toBeGreaterThan(0)
  expect(docs.authorization.every(value => value === undefined)).toBe(true)

  // A second import opens past Codex, whose servers the rows all hold, and lists no imported server of Claude Code.
  const cancel = async (): Promise<void> => {
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
  }
  await openImport()
  await server('events').waitFor()
  expect(await tool('Claude Code').getAttribute('aria-pressed')).toBe('true')
  expect(await server('tracker').count()).toBe(0)
  await tool('Codex').click()
  expect(await list.textContent()).toBe('这里的 MCP 服务器都已导入')
  await cancel()

  // A server whose name a row holds with another URL is listed without a pick, and its tag names the conflict.
  await writeFile(join(codexHome, 'config.toml'), [
    '[mcp_servers.docs]',
    `url = "${search.url}"`,
    '',
    '[mcp_servers.search]',
    `url = "${search.url}"`,
    '',
  ].join('\n'))
  await openImport()
  await server('docs').waitFor()
  expect(await tool('Codex').getAttribute('aria-pressed')).toBe('true')
  expect(await server('docs').isDisabled()).toBe(true)
  expect(await server('search').count()).toBe(0)
  await list.getByRole('button', { name: '名称冲突', exact: true }).hover()
  await page.getByRole('tooltip').getByText('名称与已有的服务器“docs”冲突', { exact: true }).waitFor()
  await cancel()
  expect(await serverItems()).toHaveLength(6)
})
