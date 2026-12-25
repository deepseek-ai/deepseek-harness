// Manual acceptance of a retained package. Use a disposable OS account with a graphical session.
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { startMockLlmServer } from '@deepseek-ai/dsh-llm-mock-server'
import { downloadPackage } from '../../../desktop/tests/packaged-chat/artifact.mjs'
import { launchApplication, prepareApplication } from '../../../desktop/tests/packaged-chat/desktop.mjs'

// Observe the startup request made by the renderer. Calling initializeDefault again would change the scenario.
function watchWorkspaceInitialization(context) {
  const failures = new WeakMap()
  context.on('response', async response => {
    const request = response.request()
    if (request.method() !== 'POST' || response.url() !== 'dsh-app://app/api/workspace/initializeDefault') return
    try {
      const frame = request.frame()
      if (frame !== frame.page().mainFrame()) return
      const sent = request.postDataJSON()
      const envelope = await response.json()
      if (sent?.type === 'client-request' && typeof sent.rpcId === 'string' && sent.method === 'workspace/initializeDefault'
        && envelope?.type === 'server-response' && envelope.rpcId === sent.rpcId && envelope.result?.ok === false
        && typeof envelope.result.error?.code === 'string') {
        failures.set(frame.page(), envelope.result.error.code)
      }
    } catch (error) {
      // An unavailable body is inconclusive; keep the ordinary UI timeout and its screenshot.
      console.warn('Could not inspect workspace initialization response:', error.message)
    }
  })
  return failures
}

async function verifyConversation(browser, mock, prompt, reply, key, progress, stage, workspaceFailures) {
  const deadline = Date.now() + 120_000
  let submitted = false
  let submittedPage
  while (Date.now() < deadline) {
    if (!browser.isConnected()) throw new Error('Desktop closed before completing the conversation')
    for (const page of browser.contexts().flatMap(context => context.pages())) {
      if (submittedPage && page !== submittedPage) continue
      progress.page = page
      if (!submitted && workspaceFailures.has(page)) {
        stage('initialize default workspace')
        throw new Error(`workspace/initializeDefault returned ok=false (${workspaceFailures.get(page)})`)
      }
      if (await page.locator('#api-key').isVisible()) {
        stage('configure API key')
        await page.locator('#api-key').click()
        await page.locator('#key-input').fill(key)
        await page.locator('#save-key').click()
        continue
      }
      const composer = page.locator('[data-composer-input][contenteditable=true]').last()
      if (!submitted) stage('wait for new-session composer')
      if (!await composer.isVisible()) continue
      if (!submitted) {
        stage('submit prompt')
        await composer.fill(prompt)
        await composer.press('Enter')
        submitted = true
        submittedPage = page
        stage('wait for completed mock request matching prompt')
      }
      const matched = mock.requests.some(request => request.outcome === 'completed'
        && request.body?.messages?.some(message => message.role === 'user' && JSON.stringify(message.content).includes(prompt)))
      progress.mockRequestCompleted = matched
      const body = page.locator('[data-chat-flow-kind="assistant-step"] p:not([data-markdown-variant="compact"] p)')
        .and(page.getByText(reply, { exact: true })).last()
      if (!matched) {
        stage('wait for completed mock request matching prompt')
      } else if (!await body.evaluateAll(elements => elements.some(element => {
        if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
        const range = document.createRange()
        range.selectNodeContents(element)
        return Array.from(range.getClientRects()).some(rect => {
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
          return rect.width > 0 && rect.height > 0 && hit && element.contains(hit)
        })
      }))) {
        stage('wait for assistant reply in window')
      } else {
        stage('wait for streaming to finish and composer to become editable')
        if (!await page.locator('[data-streaming=true]').count() && await composer.isEditable()) return
      }
    }
    await delay(200)
  }
  throw new Error(`Desktop conversation timed out: submitted=${submitted}, mockRequests=${mock.requests.length}`)
}

async function main() {
  const { values } = parseArgs({ options: { run: { type: 'string' }, attempt: { type: 'string' }, 'output-dir': { type: 'string' }, help: { type: 'boolean' } } })
  const usage = 'pnpm --dir apps/desktop test:packaged-chat --run <package-run-id> --attempt <build-attempt> [--output-dir <directory>]'
  if (values.help) { console.log(usage); return }
  if (![values.run, values.attempt].every(value => /^[1-9]\d*$/.test(value))) throw new Error(usage)
  const directory = await mkdtemp(join(tmpdir(), 'dsh-packaged-chat-'))
  const cleanup = []
  const onCleanup = (name, dispose) => cleanup.push({ name, dispose })
  onCleanup('remove temporary profile and package', () => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))
  const failures = []
  const outputRoot = resolve(values['output-dir'] ?? tmpdir())
  await mkdir(outputRoot, { recursive: true })
  const output = await mkdtemp(join(outputRoot, `dsh-chat-${values.run}-${values.attempt}-`))
  const report = { run: values.run, attempt: values.attempt, platform: process.platform, arch: process.arch,
    startedAt: new Date().toISOString(), phases: [] }
  const progress = { stage: '', page: undefined }
  let since = performance.now()
  function stage(name) {
    if (name === progress.stage) return
    const now = performance.now()
    if (progress.stage) {
      const elapsedMs = Math.round(now - since)
      report.phases.push({ stage: progress.stage, elapsedMs })
      console.log(`TIMING ${progress.stage}: ${elapsedMs} ms`)
    }
    since = now
    progress.stage = name
  }
  console.log(`Diagnostic directory: ${output}`)
  try {
    stage('resolve artifact')
    const artifact = await downloadPackage(values.run, values.attempt, directory, stage)
    stage('prepare package')
    const app = await prepareApplication(artifact, directory, onCleanup, stage)
    const marker = randomUUID()
    const prompt = `Desktop smoke request ${marker}`
    const reply = `Desktop smoke response ${marker}`
    const key = 'sk-' + marker.replaceAll('-', '')
    stage('start loopback mock and configure test profile')
    const mock = await startMockLlmServer({ apiKey: key, sequence: ['success'], repeatLast: true, successText: reply })
    onCleanup('stop mock server', () => mock.close())
    const home = join(directory, 'home')
    await mkdir(home)
    await writeFile(join(home, '.env'), `DEEPSEEK_BASE_URL=${mock.baseURL}\nDEEPSEEK_API_KEY=${key}\n`)
    const env = { ...process.env, DSH_HOME: home, DEEPSEEK_BASE_URL: mock.baseURL, DEEPSEEK_API_KEY: key, DSH_TELEMETRY_DISABLED: '1' }
    for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete env[name]
    stage('launch application')
    let browser
    // Release the process tree before closing its CDP client; either close path can exit Electron.
    onCleanup('disconnect renderer', async () => { if (browser?.isConnected()) await browser.close() })
    const endpoint = await launchApplication(app, directory, env, onCleanup)
    stage('connect to renderer')
    browser = await chromium.connectOverCDP(endpoint, { timeout: 15_000 })
    const workspaceFailures = watchWorkspaceInitialization(browser.contexts()[0])
    stage('wait for Desktop window')
    await verifyConversation(browser, mock, prompt, reply, key, progress, stage, workspaceFailures)
  } catch (error) {
    const failure = `${process.platform}/${process.arch} run ${values.run} attempt ${values.attempt}: ${progress.stage}`
    report.failureStage = progress.stage
    if (progress.mockRequestCompleted !== undefined) report.mockRequestCompleted = progress.mockRequestCompleted
    console.error(`FAIL ${failure}: ${error.message}`)
    failures.push(error)
  } finally {
    if (progress.page && !progress.page.isClosed()) {
      try {
        stage('capture window screenshot')
        const path = join(output, 'window.png')
        await progress.page.screenshot({ path, timeout: 5000, mask: [progress.page.locator('input[type=password]')] })
        report.screenshot = 'window.png'
        console.log(`Window screenshot for run ${values.run}/${values.attempt}: ${path}`)
      } catch (captureError) {
        failures.push(captureError)
        report.failureStage ??= 'capture window screenshot'
      }
    }
    for (const { name, dispose } of cleanup.reverse()) {
      stage(name)
      try { await dispose() } catch (error) {
        report.failureStage ??= name
        failures.push(error)
      }
    }
  }
  stage('')
  report.status = failures.length ? 'failed' : 'passed'
  if (failures.length) {
    report.failureStage ??= 'cleanup'
    report.errors = failures.map(error => error.message)
  }
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  if (failures.length) throw new AggregateError(failures, 'Packaged Desktop smoke failed')
  console.log(`PASS ${process.platform}/${process.arch} run ${values.run} attempt ${values.attempt}: mock request and completed assistant reply verified`)
}

await main()
