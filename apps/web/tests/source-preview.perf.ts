/**
 * Manual, threshold-free source-preview measurements through built Web assets and the shipped profile scaffold.
 *
 * After `pnpm run build`, run from the repository root:
 * DSH_PREVIEW_PERF=1 DSH_PREVIEW_PERF_VARIANT=shiki \
 *   pnpm run test:web:perf:built apps/web/tests/source-preview.perf.ts
 * Use VARIANT=codemirror to turn on the new file preview. Run the two variants serially, with other builds and
 * measured jobs stopped.
 * Results and methodology go to ignored .artifacts/source-preview-perf/<variant>-<unique run>/.
 * Without DSH_PREVIEW_PERF=1 the diagnostic collects and skips, without launching a browser or scaffold.
 *
 * Measurement card:
 * - Operation: real Files clicks, one explicit append, real wheel input, and candidate-only Find Enter after query setup.
 * - Workload: deterministic TypeScript, 600/20,000 lines; default 5,000-line and 2 MiB page caps stay intact.
 * - Entry: launchWebScaffold composes the shipped base/Web bundles; seedSession creates a small synthetic Session.
 *   No model call or API mock participates. Built Client assets and scaffold-loaded Host packages must exist.
 * - Clock: browser event.timeStamp to two requestAnimationFrame opportunities after the observed DOM endpoint.
 *   Input dispatch delay is included. Frames indicate rendering opportunities, not hardware presentation.
 *   Query typing uses zero-delay pressSequentially outside timing. The highlight endpoint requires one visible token,
 *   not a fully highlighted viewport. Input-to-first-frame is separate from consecutive animation-frame gaps.
 *   Frame observation continues for 1,000 ms after the endpoint, through the first frame at/after that deadline;
 *   the final gap and actual observation duration are included. This duration is not operation latency.
 *   Setup, file construction, profile boot, navigation, GC, copy validation, and teardown are excluded.
 * - Cold: fresh Chromium and private scaffold per sample, first source preview; OS disk and Node module caches are not cold.
 *   Warm: the same file reopened after the Files tab unmounts its renderer, retaining document/module/browser caches.
 * - Memory: page-wide CDP heap requested at the endpoint (sample completion delay reported), then after observation,
 *   then after forced GC with the visible document retained. No forced GC during observation; not steady state, peak, or RSS.
 * - Validation: native copy/hash checks run after all measurements against the complete loaded prefix.
 * - Verdict: ten successful samples per workload, every raw sample plus median and nearest-rank p95 (at n=10, the maximum).
 *   No calibrated budget or automatic speedup claim. Shiki is the comparison control; functional tests own behavior.
 * - Exclusions: model/network-provider latency, cold application startup, full 20,000-line load, hidden views,
 *   continuous wheel gestures, peak allocations, and search parity (Shiki has no file-local Find).
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { cpus, platform, release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type CDPSession, type Locator, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { launchWebScaffold, seedSession, watchConsole, webSnapshotMode } from './scaffold.ts'
import { openSyntheticSession } from './synthetic-session.ts'
import { newEnglishPage, REPO_ROOT } from './support.ts'

const SAMPLE_COUNT = 10
const FOLLOWUP_MS = 1_000
const PAGE_LINES = 5_000
const PAGE_BYTES = 2 * 1024 * 1024
const FILE_BYTES = 32 * 1024 * 1024
const CODE = '[data-code-preview]'
const SCROLLER = `${CODE} .cm-scroller, ${CODE} [data-code-block-content]`
const SOURCE_FILE = 'source-preview.perf.ts'
const CASES = [{ name: 'typical', lines: 600 }, { name: 'tail', lines: 20_000 }] as const
type Variant = 'shiki' | 'codemirror'
type Operation = 'open' | 'append' | 'scroll' | 'search'

interface Timing {
  readyMs: number
  firstHighlightedTokenMs: number | null
  inputDispatchDelayMs: number
  inputToFirstFrameMs: number
  maxFrameGapMs: number
  frameGapsMs: number[]
  followupObservationMs: number
  observationDurationMs: number
  trusted: boolean
}

interface HeapSnapshot {
  heapBytes: number
  postGcHeapBytes: number
  domNodes: number
  documentElements: number
  previewElements: number
}

interface Measurement {
  timing: Timing
  memory: {
    endpointHeapBytes: number
    endpointHeapSampleCompletedAfterMs: number
    postObservation: HeapSnapshot
  }
}

interface Sample {
  workload: string
  sample: number
  browser: string
  totalLines: number
  totalBytes: number
  initialLines: number
  initialBytes: number
  appendedLines: number | null
  appendedBytes: number | null
  beforeMemory: HeapSnapshot
  measurements: Record<string, Measurement>
  search: { supported: boolean; query: string | null }
}

function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}

/** Fixed mixed source lines include declarations, branches, strings, Unicode comments, and occasional long literals. */
function sourceLines(count: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const id = String(index + 1).padStart(5, '0')
    const value = (index * 17) % 997
    if (index % 61 === 60) return `export const long_${id} = "${'synthetic_source_'.repeat(32)}";`
    if (index % 4 === 1) return `// Synthetic row ${id}: 本地源码预览; deterministic workload; status=${value}.`
    if (index % 4 === 2) return `export function item_${id}(value: number): number { return value > ${value} ? value + 1 : 0; }`
    return `export const item_${id} = { id: ${value}, label: "PERF_NEEDLE_${id}", enabled: true, tags: ["source", "preview"] };`
  })
}

async function sessionFixture(): Promise<string> {
  await using fixture = await openSyntheticSession('source-preview-performance')
  const { session } = fixture
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Inspect the synthetic source file.' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    stream: [], turn: 1, step: 1,
    message: createAssistantMessage({
      content: [{ type: 'text', text: 'Synthetic source is ready in Files.' }],
      source: { provider: 'fixture', model: 'fixture' },
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return [JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: '{{sessionId}}',
    createdAt: 0, cwd: '{{cwd}}', isSeeded: false, delegationDepth: 0 }),
  ...session.snapshotEvents().map(event => JSON.stringify(event)), ''].join('\n')
}

/** Probe state belongs to one JSHandle and is disposed even when browser input fails. */
async function measure(
  page: Page, cdp: CDPSession, variant: Variant, operation: Operation, input: () => Promise<void>, query = '',
): Promise<Measurement> {
  const probe = await page.evaluateHandle(({ operation, variant, codeSelector, scrollerSelector, query, followupMs }) => {
    const scroller = () => document.querySelector<HTMLElement>(scrollerSelector)
    const initialTop = scroller()?.scrollTop ?? 0
    const initialHeight = scroller()?.scrollHeight ?? 0
    let start: number | undefined
    let dispatchDelay = 0
    let trusted = false
    let lastFrame: number | undefined
    let firstFrame: number | undefined
    const gaps: number[] = []
    let readyAt: number | undefined
    let highlightedAt: number | undefined
    let endpointAt: number | undefined
    let readyFrames = 0
    let highlightedFrames = 0
    let raf = 0
    let finish: (value: Timing | null) => void = () => {}
    let reachedEndpoint: (value: number | null) => void = () => {}
    const result = new Promise<Timing | null>((resolve) => { finish = resolve })
    const endpoint = new Promise<number | null>((resolve) => { reachedEndpoint = resolve })
    const eventName = ({ open: 'pointerdown', append: 'pointerdown', scroll: 'wheel', search: 'keydown' } as const)[operation]
    const onInput = (event: Event) => {
      if (start !== undefined) return
      if (operation === 'search' && !(event instanceof KeyboardEvent && event.key === 'Enter'
        && event.target instanceof HTMLInputElement && event.target.closest('.cm-search'))) return
      start = event.timeStamp
      dispatchDelay = performance.now() - start
      trusted = event.isTrusted
    }
    document.addEventListener(eventName, onInput, { capture: true, passive: true })
    const dispose = () => {
      document.removeEventListener(eventName, onInput, { capture: true })
      cancelAnimationFrame(raf)
      clearTimeout(timer)
      reachedEndpoint(null)
      finish(null)
    }
    const timer = setTimeout(dispose, 30_000)
    const tick = () => {
      const now = performance.now()
      if (start !== undefined) {
        if (lastFrame === undefined) firstFrame = now - start
        else gaps.push(now - lastFrame)
        lastFrame = now
        if (endpointAt === undefined) {
          const code = document.querySelector(codeSelector)
          const port = scroller()
          const viewport = port?.getBoundingClientRect()
          const visible = (node: Element) => {
            const rect = node.getBoundingClientRect()
            return viewport !== undefined && rect.width > 0 && rect.height > 0
              && rect.top < viewport.bottom && rect.bottom > viewport.top
              && rect.left < viewport.right && rect.right > viewport.left
          }
          const lineSelector = variant === 'codemirror' ? '.cm-content > .cm-line' : 'pre code .line'
          const firstLine = code?.querySelector(lineSelector)
          const hasSource = firstLine?.textContent?.startsWith('export const item_00001') === true
          const token = code?.querySelector(variant === 'codemirror' ? '.cm-line .tok-keyword' : '.shiki .line span[style]')
          const hasHighlight = token != null && visible(token)
          let ready = false
          if (operation === 'open') ready = hasSource && firstLine != null && visible(firstLine)
          if (operation === 'append') ready = (port?.scrollHeight ?? 0) > initialHeight * 1.5
            && document.querySelector<HTMLButtonElement>('[data-textpreview-more]')?.disabled === false
          if (operation === 'scroll' && port !== null) {
            const visibleSource = [...port.querySelectorAll(lineSelector)]
              .some(line => line.textContent?.trim() !== '' && visible(line))
            ready = port.scrollTop > initialTop + 1 && visibleSource
          }
          if (operation === 'search') {
            const match = code?.querySelector('.cm-searchMatch-selected')
            const rect = match?.getBoundingClientRect()
            ready = match?.textContent === query && rect !== undefined && viewport !== undefined
              && rect.top >= viewport.top && rect.bottom <= viewport.bottom
          }
          readyFrames = ready ? readyFrames + 1 : 0
          highlightedFrames = ready && hasHighlight ? highlightedFrames + 1 : 0
          if (readyFrames >= 3 && readyAt === undefined) readyAt = now - start
          if (highlightedFrames >= 3 && highlightedAt === undefined) highlightedAt = now - start
          if (readyAt !== undefined && (operation !== 'open' || highlightedAt !== undefined)) {
            endpointAt = now
            reachedEndpoint(now)
          }
        }
        if (endpointAt !== undefined && now - endpointAt >= followupMs) {
          finish({ readyMs: readyAt!, firstHighlightedTokenMs: operation === 'open' ? highlightedAt! : null,
            inputDispatchDelayMs: dispatchDelay, inputToFirstFrameMs: firstFrame!,
            maxFrameGapMs: Math.max(...gaps), frameGapsMs: gaps,
            followupObservationMs: now - endpointAt, observationDurationMs: now - start, trusted })
          dispose()
          return
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    const diagnostic = () => ({
      inputObserved: start !== undefined, readyAt, highlightedAt, endpointAt,
      renderer: variant, codePresent: document.querySelector(codeSelector) !== null,
      scrollTop: scroller()?.scrollTop, scrollHeight: scroller()?.scrollHeight,
      clientHeight: scroller()?.clientHeight,
      renderedLines: scroller()?.querySelectorAll(variant === 'codemirror' ? '.cm-line' : 'pre code .line').length,
      query: document.querySelector<HTMLInputElement>('.cm-search input[name="search"]')?.value,
      selectedMatch: document.querySelector('.cm-searchMatch-selected')?.textContent,
      failure: document.querySelector('[data-textpreview-failed]')?.textContent,
    })
    return { result, endpoint, diagnostic, dispose }
  }, { operation, variant, codeSelector: CODE, scrollerSelector: SCROLLER, query, followupMs: FOLLOWUP_MS })
  try {
    await input()
    const endpointAt = await probe.evaluate(async value => await value.endpoint)
    if (endpointAt === null) throw new Error(`${operation}: endpoint timeout: ${JSON.stringify(await probe.evaluate(value => value.diagnostic()))}`)
    const heap = await cdp.send('Runtime.getHeapUsage')
    const sampleDelay = await page.evaluate(endpoint => performance.now() - endpoint, endpointAt)
    const result = await probe.evaluate(async value => await value.result)
    if (result === null) throw new Error(`${operation}: observation timeout: ${JSON.stringify(await probe.evaluate(value => value.diagnostic()))}`)
    expect(result.trusted, `${operation}: actual browser input`).toBe(true)
    expect(sampleDelay, `${operation}: endpoint heap sample must finish within observation`).toBeLessThan(result.followupObservationMs)
    return { timing: result, memory: { endpointHeapBytes: heap.usedSize,
      endpointHeapSampleCompletedAfterMs: sampleDelay, postObservation: await memory(page, cdp) } }
  } finally {
    try { await probe.evaluate((value) => { value.dispose() }) } finally { await probe.dispose() }
  }
}

async function memory(page: Page, cdp: CDPSession): Promise<HeapSnapshot> {
  const heap = await cdp.send('Runtime.getHeapUsage')
  await cdp.send('HeapProfiler.collectGarbage')
  const retained = await cdp.send('Runtime.getHeapUsage')
  const counters = await cdp.send('Memory.getDOMCounters')
  const elements = await page.evaluate(selector => ({
    documentElements: document.querySelectorAll('*').length,
    previewElements: document.querySelector(selector)?.querySelectorAll('*').length ?? 0,
  }), CODE)
  return { heapBytes: heap.usedSize, postGcHeapBytes: retained.usedSize, domNodes: counters.nodes, ...elements }
}

async function click(page: Page, cdp: CDPSession, variant: Variant, target: Locator, operation: 'open' | 'append'): Promise<Measurement> {
  // Trial click checks enabled/stable/hit-target readiness before the timed pointer input.
  await target.click({ trial: true })
  const rect = await target.boundingBox()
  if (rect === null) throw new Error(`${operation}: input target has no bounds`)
  return await measure(page, cdp, variant, operation, async () => {
    await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
  })
}

async function scroll(page: Page, cdp: CDPSession, variant: Variant): Promise<Measurement> {
  const port = page.locator(SCROLLER)
  const rect = await port.boundingBox()
  if (rect === null) throw new Error('source scrollport has no bounds')
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
  return await measure(page, cdp, variant, 'scroll', async () => { await page.mouse.wheel(0, 560) })
}

/** Native editor selection/copy verifies the CodeMirror document; Shiki's copy reads its rendered pre. Both run outside timing. */
async function verifyPrefix(page: Page, lines: readonly string[], loaded: number): Promise<number> {
  const expected = lines.slice(0, loaded).join('\n')
  const code = page.locator(CODE)
  const editor = code.locator('.cm-content')
  await page.evaluate(() => navigator.clipboard.writeText('unverified'))
  if (await editor.count() > 0) {
    await editor.press('ControlOrMeta+a')
    await editor.press('ControlOrMeta+c')
  } else {
    const copy = code.getByRole('button', { name: 'Copy', exact: true })
    await copy.waitFor()
    await copy.click()
  }
  await expect.poll(async () => sha256(await page.evaluate(() => navigator.clipboard.readText())),
    { timeout: 10_000 }).toBe(sha256(expected))
  expect(await page.locator('[data-textpreview-failed]').count()).toBe(0)
  return Buffer.byteLength(expected)
}

async function runSample(variant: Variant, workload: typeof CASES[number], sample: number): Promise<Sample> {
  const stage = (name: string) => { console.log(`[${variant}/${workload.name}/${sample}] ${name}`) }
  stage('launch scaffold')
  const root = await mkdtemp(join(tmpdir(), 'dsh-source-preview-perf-'))
  try {
    const overlay = join(root, 'paging.patch.yml')
    await writeFile(overlay, `- id: workspace-files\n  config:\n    maxLines: ${PAGE_LINES}\n    maxBytes: ${PAGE_BYTES}\n    maxFileBytes: ${FILE_BYTES}\n`
      + `- id: ui-sidebar-documentpreview\n  config:\n    newFilePreview: ${String(variant === 'codemirror')}\n`)
    const scaffold = await launchWebScaffold({ extraOverlayPath: overlay, profile: { packages: [], hmr: false } })
    let browser: Browser | undefined
    try {
      const lines = sourceLines(workload.lines)
      const source = lines.join('\n')
      for (let offset = 0; offset < lines.length; offset += PAGE_LINES) {
        expect(Buffer.byteLength(lines.slice(offset, offset + PAGE_LINES).join('\n'))).toBeLessThan(PAGE_BYTES)
      }
      expect(Buffer.byteLength(source)).toBeLessThan(FILE_BYTES)
      await writeFile(join(scaffold.workspaceCwd, SOURCE_FILE), source)
      await seedSession(scaffold, await sessionFixture(), 'source-preview-performance')
      stage('launch browser and load Web')
      browser = await chromium.launch()
      const page = await newEnglishPage(browser)
      page.setDefaultTimeout(30_000)
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
      stage('select seeded session and open Files')
      const workspace = page.locator('[data-row-key^="workspace:"]').first()
      await workspace.waitFor({ state: 'visible' })
      if (await workspace.getAttribute('aria-expanded') === 'false') await workspace.click()
      await page.locator('[data-row-key="session:source-preview-performance"]').click()
      await page.getByText('Synthetic source is ready in Files.', { exact: true }).waitFor()
      await page.locator('[data-sidebar-right-expand]').click()
      await page.locator('[data-sidebar-right-guide-entry="files"]').click()
      const column = page.locator('[data-rightbar-col]:visible')
      const filesTab = column.locator('[data-dockkit-tab]').filter({ has: page.getByText('Files', { exact: true }) })
      const file = column.locator('[data-files-entry="file"]').getByRole('button', { name: SOURCE_FILE, exact: true })
      await file.waitFor({ state: 'visible' })
      const cdp = await page.context().newCDPSession(page)
      const initialLines = Math.min(PAGE_LINES, lines.length)
      const report: Sample = {
        workload: workload.name, sample, browser: browser.version(), totalLines: lines.length,
        totalBytes: Buffer.byteLength(source), initialLines, initialBytes: Buffer.byteLength(lines.slice(0, initialLines).join('\n')),
        appendedLines: null, appendedBytes: null, measurements: {}, beforeMemory: await memory(page, cdp),
        search: { supported: variant === 'codemirror', query: null },
      }
      stage('cold open')
      report.measurements.coldOpen = await click(page, cdp, variant, file, 'open')
      expect(await page.locator(`${CODE} .cm-editor`).count()).toBe(variant === 'codemirror' ? 1 : 0)
      expect(await page.locator(`${CODE} .md-code-block`).count()).toBe(variant === 'shiki' ? 1 : 0)
      stage('unmount preview and warm open')
      await filesTab.click()
      await page.locator(CODE).waitFor({ state: 'detached' })
      report.measurements.warmOpen = await click(page, cdp, variant, file, 'open')
      stage('scroll initial page')
      report.measurements.scrollInitial = await scroll(page, cdp, variant)
      if (lines.length > PAGE_LINES) {
        stage('return to top and append')
        await page.locator(SCROLLER).evaluate((node) => { node.scrollTop = 0 })
        await page.waitForFunction(({ selector, variant }) => {
          const port = document.querySelector<HTMLElement>(selector)
          const line = port?.querySelector(variant === 'codemirror' ? '.cm-content > .cm-line' : 'pre code .line')
          return port != null && port.scrollTop <= 1 && line?.textContent?.startsWith('export const item_00001') === true
            && line.getBoundingClientRect().bottom > port.getBoundingClientRect().top
        }, { selector: SCROLLER, variant })
        report.measurements.append = await click(page, cdp, variant, page.locator('[data-textpreview-more]'), 'append')
        report.appendedLines = Math.min(PAGE_LINES * 2, lines.length)
        stage('scroll appended page')
        report.measurements.scrollAppended = await scroll(page, cdp, variant)
      }
      if (variant === 'codemirror') {
        const loaded = report.appendedLines ?? initialLines
        const target = Math.floor(loaded * 0.8 / 4) * 4 + 1
        const query = `PERF_NEEDLE_${String(target).padStart(5, '0')}`
        expect(lines[target - 1]).toContain(query)
        stage('prepare Find query')
        await page.locator(CODE).getByRole('button', { name: 'Find in file', exact: true }).click()
        const find = page.locator(CODE).getByRole('textbox', { name: 'Find', exact: true })
        await find.pressSequentially(query, { delay: 0 })
        expect(await find.inputValue()).toBe(query)
        stage('Find Enter')
        report.measurements.search = await measure(page, cdp, variant, 'search', async () => {
          await find.press('Enter')
        }, query)
        report.search.query = query
      }
      stage('verify loaded content after all measurements')
      const verifiedBytes = await verifyPrefix(page, lines, report.appendedLines ?? initialLines)
      if (report.appendedLines === null) expect(verifiedBytes).toBe(report.initialBytes)
      else report.appendedBytes = verifiedBytes
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
      stage('sample complete')
      return report
    } finally {
      try { await browser?.close() } finally { await scaffold.close() }
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function aggregate(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return { n: sorted.length, median: sorted.length % 2 === 0
    ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!,
  p95: sorted[Math.ceil(sorted.length * 0.95) - 1]!, min: sorted[0]!, max: sorted.at(-1)! }
}

function summarize(samples: readonly Sample[]) {
  return Object.fromEntries(CASES.map(({ name }) => {
    const selected = samples.filter(sample => sample.workload === name)
    const metrics = new Map<string, number[]>()
    const add = (key: string, value: number) => { metrics.set(key, [...metrics.get(key) ?? [], value]) }
    for (const sample of selected) {
      for (const [operation, { timing, memory }] of Object.entries(sample.measurements)) {
        if (timing.firstHighlightedTokenMs !== null) add(`${operation}.firstHighlightedTokenMs`, timing.firstHighlightedTokenMs)
        for (const field of ['readyMs', 'inputDispatchDelayMs', 'inputToFirstFrameMs', 'maxFrameGapMs',
          'followupObservationMs', 'observationDurationMs'] as const) add(`${operation}.${field}`, timing[field])
        add(`${operation}.endpointHeapBytes`, memory.endpointHeapBytes)
        add(`${operation}.endpointHeapSampleCompletedAfterMs`, memory.endpointHeapSampleCompletedAfterMs)
        for (const field of ['heapBytes', 'postGcHeapBytes', 'domNodes', 'documentElements', 'previewElements'] as const) {
          add(`${operation}.postObservation.${field}`, memory.postObservation[field])
        }
        add(`${operation}.postObservation.postGcHeapDeltaBytes`, memory.postObservation.postGcHeapBytes - sample.beforeMemory.postGcHeapBytes)
      }
    }
    return [name, { samples: selected.length, metrics: Object.fromEntries([...metrics].map(([key, values]) => [key, aggregate(values)])) }]
  }))
}

describe.skipIf(process.env.DSH_PREVIEW_PERF !== '1')('source preview manual performance diagnostic', () => {
  let variant: Variant
  let output: string
  let metadata: object
  const samples: Sample[] = []
  beforeAll(async () => {
    const requested = process.env.DSH_PREVIEW_PERF_VARIANT
    if (requested !== 'shiki' && requested !== 'codemirror') throw new Error('Set DSH_PREVIEW_PERF_VARIANT=shiki or codemirror')
    if (webSnapshotMode() !== 'replay') throw new Error('Performance diagnostic requires DSH_SNAPSHOT=replay')
    variant = requested
    const parent = join(REPO_ROOT, '.artifacts/source-preview-perf')
    await mkdir(parent, { recursive: true })
    output = await mkdtemp(join(parent, `${variant}-`))
    const diagnostic = await readFile(fileURLToPath(import.meta.url), 'utf8')
    const previewDir = 'packages/client/ui-sidebar-documentpreview'
    const sourceFiles = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', `${previewDir}/src`,
      `${previewDir}/package.json`, `${previewDir}/tsdown.config.ts`], { cwd: REPO_ROOT, encoding: 'utf8' }).trim().split('\n').sort()
    const sourceHashes = Object.fromEntries(await Promise.all(sourceFiles.map(async path =>
      [path, sha256(await readFile(join(REPO_ROOT, path)))] as const)))
    const builtDir = join(REPO_ROOT, previewDir, 'lib')
    const builtFiles = (await readdir(builtDir)).filter(name => /^client(?:\.|-).*\.js$|^client\.js$/.test(name)).sort()
    if (!builtFiles.includes('client.js')) throw new Error('Build the checkout before measuring its source preview')
    const builtHashes = Object.fromEntries(await Promise.all(builtFiles.map(async name =>
      [name, sha256(await readFile(join(builtDir, name)))] as const)))
    metadata = {
      schemaVersion: 2, variant, samplesPerWorkload: SAMPLE_COUNT, followupTargetMs: FOLLOWUP_MS, startedAt: new Date().toISOString(),
      revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(),
      trackedDiffSha256: sha256(execFileSync('git', ['diff', 'HEAD', '--', 'packages', 'apps', 'pnpm-lock.yaml'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })),
      sourceHashes, builtHashes, diagnosticSha256: sha256(diagnostic), methodology: diagnostic.slice(0, diagnostic.indexOf('*/') + 2),
      platform: platform(), release: release(), arch: process.arch, node: process.version,
      cpu: cpus()[0]?.model, logicalCpus: cpus().length, viewport: { width: 1680, height: 1000 },
      caps: { pageLines: PAGE_LINES, pageBytes: PAGE_BYTES, fileBytes: FILE_BYTES },
      fixtureSha256: Object.fromEntries(CASES.map(value => [value.name, sha256(sourceLines(value.lines).join('\n'))])),
      hostEvidence: 'Shipped profile composition with built Host plugins; source-resolved test orchestration, not a standalone CLI-process sample.',
      appendEndpoint: 'Scrollable document height increases and Load more is enabled, followed by two frames; appended-page highlighting is not timed.',
      searchInput: 'Trusted Enter keydown after zero-delay pressSequentially query setup; typing is excluded.',
      highlightEndpoint: 'First visible highlighted token observed for three frames; not full-viewport highlighting.',
      observation: 'One second after the endpoint, ending on the first subsequent animation frame; includes its final interval. Duration is not latency.',
      memory: 'CDP endpoint heap with sample completion delay; post-observation heap before and after forced GC. Includes endpoint CDP sampling overhead; no steady-state or peak claim.',
      validation: 'Loaded prefix copied and hashed only after all measured operations; initial dimensions describe the fixture page cap.',
      quantiles: 'Median and nearest-rank p95. At ten samples p95 is the maximum; no robust population-tail estimate.',
      negativeControl: 'Run the identical diagnostic against the Shiki revision; no timing assertion or calibrated CI gate.',
    }
    await writeFile(join(output, 'metadata.json'), JSON.stringify(metadata, null, 2) + '\n')
    console.log(`Source preview performance artifacts: ${output}`)
  })
  for (const workload of CASES) {
    for (let sample = 1; sample <= SAMPLE_COUNT; sample++) {
      it(`${workload.name} sample ${sample}/${SAMPLE_COUNT}`, async () => {
        const result = await runSample(variant, workload, sample)
        await writeFile(join(output, `${workload.name}-${sample}.json`), JSON.stringify(result, null, 2) + '\n')
        samples.push(result)
      })
    }
  }
  afterAll(async () => {
    if (output === undefined) return
    await writeFile(join(output, 'report.json'), JSON.stringify({ metadata,
      complete: samples.length === CASES.length * SAMPLE_COUNT, samples,
      summary: samples.length === CASES.length * SAMPLE_COUNT ? summarize(samples) : null,
    }, null, 2) + '\n')
  })
})
