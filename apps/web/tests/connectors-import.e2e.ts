/**
 * The Connectors tab imports the MCP servers of the Codex and Claude Code configuration files. The Host reads the files
 * that `CODEX_HOME` and `CLAUDE_CONFIG_DIR` locate, and the dialog lists each server under its source. A picked server
 * becomes a server row of the profile patch whose token stays in credentials. A remote server whose entry names no
 * authentication is connected once during the import, and the one that answers 401 takes OAuth.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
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

/**
 * Start a server that answers every request with 401, as an MCP server that requires authorization answers a request
 * without a token.
 * @returns the server's MCP URL and its close.
 */
async function startProtectedServer(): Promise<{ readonly url: string; close(): Promise<void> }> {
  const server = createServer((_request, response) => {
    response.writeHead(401, { 'www-authenticate': 'Bearer' }).end()
  })
  const listening: PromiseWithResolvers<void> = Promise.withResolvers()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('the protected server has no TCP address')
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => { if (error === undefined) resolve(); else reject(error) })
    }),
  }
}

it('lists the servers of the Codex and Claude Code files under their sources, imports the picked ones as server rows with the token in credentials, and gives OAuth to the server that answers 401', async () => {
  const root = await mkdtemp(join(tmpdir(), 'connectors-import-web-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const docs = await startHttpMcpFixture()
  onTestFinished(() => docs.close())
  const search = await startHttpMcpFixture()
  onTestFinished(() => search.close())
  const tracker = await startProtectedServer()
  onTestFinished(() => tracker.close())

  const codexHome = join(root, 'codex')
  const claudeConfigDir = join(root, 'claude')
  const project = join(root, 'project')
  for (const directory of [codexHome, claudeConfigDir, project]) await mkdir(directory)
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

  const scaffold = await launchWebScaffold({
    profile: { packages: [], bundles: [BUNDLE] },
    // The Host takes the two directories from the launch environment, so the scan reads none of the developer's files.
    openInAppEnvironment: createLaunchEnvironmentSnapshot([
      { source: 'process', values: { CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: claudeConfigDir } },
    ]),
  })
  onTestFinished(() => scaffold.close())
  const home = (...path: string[]): Promise<string> => readFile(join(scaffold.harnessHome, ...path), 'utf8')
  /** What the profile patch holds for MCP servers: the rows it adds, then each override that names a server row. */
  const serverItems = async (): Promise<unknown[]> => (yaml.load(await home('profiles', 'scaffold', 'cordis.patch.yml')) as PatchItem[])
    .flatMap(entry => entry.insert?.filter(row => row.name === SERVER_ROW) ?? (entry.name === SERVER_ROW ? [entry] : []))
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: ZH_BROWSER_LOCALE, reducedMotion: 'reduce' })
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
  const panel = page.locator('[data-plugin-panel]')
  await panel.getByRole('tab', { name: '连接器', exact: true }).click()
  const section = panel.locator('[data-custom-servers]')
  await section.getByText('还没有自定义服务器。').waitFor()

  await panel.getByRole('button', { name: '导入 MCP 服务器', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '从 Codex 和 Claude Code 导入' })
  const codex = dialog.getByRole('region', { name: 'Codex', exact: true })
  const user = dialog.getByRole('region', { name: 'Claude Code（用户作用域）', exact: true })
  const local = dialog.getByRole('region', { name: 'Claude Code（本地作用域）', exact: true })
  // Each source names the file the Host read.
  await codex.getByText(join(codexHome, 'config.toml'), { exact: true }).waitFor()
  await user.getByText(join(claudeConfigDir, '.claude.json'), { exact: true }).waitFor()
  expect(await codex.getByRole('checkbox', { name: 'docs', exact: true }).isChecked()).toBe(true)
  expect(await codex.getByText('请求头：Authorization', { exact: true }).count()).toBe(1)
  expect(await codex.getByRole('checkbox', { name: 'search', exact: true }).isChecked()).toBe(true)
  expect(await user.getByRole('checkbox', { name: 'tracker', exact: true }).isChecked()).toBe(true)
  // A server whose connection DSH does not support is listed with the reason and takes no pick.
  expect(await user.getByRole('checkbox', { name: 'events', exact: true }).isDisabled()).toBe(true)
  expect(await user.getByText('不支持 sse 连接方式', { exact: true }).count()).toBe(1)

  // A local-scope server is listed under its project and starts without a pick. Picking its local command holds the
  // import until the risk is acknowledged.
  await local.getByRole('heading', { name: project, exact: true }).waitFor()
  const files = local.getByRole('checkbox', { name: 'files', exact: true })
  const acknowledgement = dialog.getByRole('checkbox', { name: '我了解这些命令会以我的权限运行', exact: true })
  const confirm = (count: number) => dialog.getByRole('button', { name: `导入 ${count} 个`, exact: true })
  expect(await files.isChecked()).toBe(false)
  expect(await acknowledgement.count()).toBe(0)
  await files.check()
  await acknowledgement.waitFor()
  expect(await confirm(4).isDisabled()).toBe(true)
  await files.uncheck()
  await acknowledgement.waitFor({ state: 'detached' })

  await confirm(3).click()
  const outcome = (name: string) => dialog.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) })
  // The server that answered 401 to the import's connection took OAuth; the one that answered 200 did not.
  await outcome('tracker').getByText('已导入，连接账号后可用', { exact: true }).waitFor({ timeout: 60_000 })
  expect(await outcome('docs').getByText('已导入', { exact: true }).count()).toBe(1)
  expect(await outcome('search').getByText('已导入', { exact: true }).count()).toBe(1)
  await dialog.getByRole('button', { name: '完成', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })

  const item = (name: string, config: Record<string, unknown>) => ({
    id: `mcp-server-${name}`, name: SERVER_ROW, config: { serverName: name, transport: 'streamable-http', ...config },
  })
  // The rows name the token by its credential reference; the token itself is in credentials only. The server that
  // answered 401 was added without authentication, and the override that follows gives its row OAuth.
  expect(await serverItems()).toEqual([
    item('docs', { url: docs.url, headers: { Authorization: 'Bearer ${credential:MCP_DOCS_TOKEN}' } }),
    item('search', { url: search.url, headers: {} }),
    item('tracker', { url: tracker.url, headers: {} }),
    item('tracker', { url: tracker.url, headers: {}, oauth: { credentialKey: 'mcp-client/tracker' } }),
  ])
  expect(await home('.credentials.yaml')).toContain('MCP_DOCS_TOKEN: fixture-token')
  // The imported row connects with the stored token.
  await expect.poll(() => docs.authorization, { timeout: 20_000 }).toContain('Bearer fixture-token')

  const row = (name: string) => section.locator(`[data-custom-server="${name}"]`)
  await row('docs').getByText(docs.url, { exact: true }).waitFor()
  await row('search').getByText(search.url, { exact: true }).waitFor()
  // Only the server that took OAuth has an account, which no one has connected yet.
  const account = row('tracker').locator('[data-connector-account]')
  await expect.poll(() => account.getAttribute('data-connector-account'), { timeout: 20_000 }).toBe('disconnected')
  expect(await account.textContent()).toBe('未连接')
  expect(await row('docs').locator('[data-connector-account]').count()).toBe(0)
  expect(await row('search').locator('[data-connector-account]').count()).toBe(0)
})
