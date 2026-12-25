import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'

const root = join(process.env.RUNNER_TEMP, 'smoke-evidence')
await mkdir(root, { recursive: true })
const entries = await readdir(root, { withFileTypes: true })
const directory = entries.find(entry => entry.isDirectory() && entry.name.startsWith('dsh-chat-'))
const output = directory ? join(root, directory.name) : root
if (existsSync(join(output, 'window.png'))) process.exit(0)

const reportPath = join(output, 'report.json')
const report = existsSync(reportPath) ? JSON.parse(await readFile(reportPath, 'utf8')) : {
  status: 'failed', failureStage: 'runner setup or test entry',
  run: process.env.PACKAGE_RUN, attempt: process.env.PACKAGE_ATTEMPT,
}
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n')
const chrome = {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  win32: join(process.env.PROGRAMFILES ?? '', 'Google/Chrome/Application/chrome.exe'),
  linux: 'google-chrome',
}[process.platform]
const temp = await mkdtemp(join(tmpdir(), 'dsh-diagnostic-'))
try {
  const page = join(temp, 'failure.html')
  const details = JSON.stringify(report, null, 2).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  await writeFile(page, '<meta charset="utf-8"><h1>Desktop smoke diagnostics</h1><p>Application screenshot unavailable</p><pre style="white-space:pre-wrap">' + details + '</pre>')
  const image = join(output, 'diagnostic.png')
  execFileSync(chrome, ['--headless', '--disable-gpu', '--no-first-run', '--user-data-dir=' + join(temp, 'profile'),
    '--window-size=1200,900', '--screenshot=' + image, pathToFileURL(page).href], { timeout: 30_000 })
  if (!(await stat(image)).size) throw new Error('Empty diagnostic screenshot')
  report.screenshot = 'diagnostic.png'
  report.imageKind = 'diagnostics page (application screenshot unavailable)'
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n')
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 5 })
}
