// Web e2e gallery: every clickable link and artifact form the chat renders,
// in one settled keyless turn — the regression anchor for unifying link
// styles. One fixture turn produces:
// - prose: Markdown link, reference-style link, mailto link, inline-code URL,
//   produced-file mention, a known-site link carrying that site's own leading
//   mark, plus inert contrasts (ambiguous basename, unwritten
//   file, command code, URL-with-flags code, javascript: destination,
//   footnote superscript, remote image, fenced code block with its copy chrome)
// - artifacts: seven produced files (chips overflow into the "+N" remainder
//   and the show-in-folder affordance) with a failed write excluded
// - tool rows: write/edit/str_replace_editor/read file links, a failure row
//   without one, and — expanded — the web-search source links (one non-http
//   source stays inert) and answer link, the web-fetch URL, the read card's
//   inert path label and fold toggle, the diff card's inert path header, the
//   grep card's fold-only file headers, a failing bash card's exit status, and
//   a generic tool card's IN/OUT surfaces.
// Image thumbnails and subagent rows stay out: the first needs real attachment
// bytes (image-display.expected.client.e2e.ts owns that route) and the second needs a
// child session (subagent-conversation owns it).
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { type ToolCallId, createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { openSyntheticSession } from './synthetic-session.ts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-session-title'
import {
  assertFixtureInventory,
  captureStableAria,
  compareOrRefreshGolden,
  launchWebScaffold,
  seedSession,
  watchConsole,
  webSnapshotMode,
  type WebScaffold,
} from './scaffold.ts'
import { openSettings, expandTurnProcesses, newEnglishPage, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/clickable-links-gallery', import.meta.url))
const UI_EXPECTED = fileURLToPath(new URL('./expected/clickable-links-gallery/ui.expected.md', import.meta.url))
// The golden holds the show-in-folder affordance; pin the native-opener
// capability so headless Linux CI and desktop developer hosts expose the same
// UI branch.
const OVERLAY = fileURLToPath(new URL('./clickable-links-gallery.overlay.yml', import.meta.url))
const MODE = webSnapshotMode()
const SEED_ID = 'clickable-links-gallery-web-e2e'
const DONE = 'LINK_GALLERY_DONE'
// Seeded events and browser time share a day independently of host timezones.
const GALLERY_TIME = Date.UTC(2026, 0, 15, 12)

const GUIDE_URL = 'https://docs.example.test/guide'
const HTTP_URL = 'http://docs.example.test/plain'
const API_URL = 'https://docs.example.test/api'
const RELEASES_URL = 'https://docs.example.test/releases'
const MAILTO_URL = 'mailto:owner@example.test'
const SOURCE_URL = 'https://docs.example.test/links'
const INERT_SOURCE_URL = 'ftp://mirror.example.test/spec'
const FETCH_URL = 'https://docs.example.test/tokens'
// A mapped host, so the prose pins that the leading glyph is the site's mark
// rather than the globe the unmapped docs host keeps.
const REPO_URL = 'https://github.com/example/link-gallery'

/** One-part text content for a built message. */
function text(value: string): { type: 'text'; text: string }[] {
  return [{ type: 'text', text: value }]
}

/** A settled root tool call: its call event arguments plus result content/meta. */
interface GalleryCall {
  name: string
  args: Record<string, unknown>
  result: string
  meta?: JsonValue
  isError?: true
}

/** The five successful writes; docs/press.md and src/tokens.css join via other tools. */
const WRITES = ['site/report.html', 'a/style.css', 'b/style.css', 'site/index.html', 'site/app.js']

const LONG_COMMAND_DESCRIPTION = 'Check every generated stylesheet and component theme against the shared design tokens, inspect the application pages for inconsistent colors, and report all remaining lint failures before publishing the production build'

/** The gallery turn's tool calls, in surface order. */
const CALLS: GalleryCall[] = [
  ...WRITES.map(path => ({
    name: 'write',
    args: { file_path: path, content: `content of ${path}\n` },
    result: `Created ${path}`,
  })),
  {
    name: 'edit',
    args: {
      file_path: 'src/tokens.css',
      old_string: '--inline-code: #EBEEF2;',
      new_string: '--inline-code: #F5F5F5;',
    },
    result: 'Edited src/tokens.css',
    meta: {
      diffs: [{
        path: 'src/tokens.css',
        oldText: '--inline-code: #EBEEF2;\n',
        newText: '--inline-code: #F5F5F5;\n',
      }],
    },
  },
  {
    name: 'str_replace_editor',
    args: { command: 'create', path: 'docs/press.md', file_text: '# Press kit\n' },
    result: 'Created docs/press.md',
    meta: { diffs: [{ path: 'docs/press.md', oldText: null, newText: '# Press kit\n' }] },
  },
  {
    name: 'write',
    args: { file_path: 'c/broken.css', content: 'nope\n' },
    result: 'permission denied: c/broken.css',
    isError: true,
  },
  {
    name: 'read',
    args: { file_path: 'docs/guide.md' },
    // The read card validates the model-facing envelope, not just the meta:
    // without <path>/<type>/<content> the row falls back to the generic card.
    result: [
      '<path>docs/guide.md</path>',
      '<type>file</type>',
      '<content>',
      ...Array.from({ length: 12 }, (_, index) =>
        index === 0 ? '# Link style guide' : `guide line ${String(index + 1)}`),
      '</content>',
    ].join('\n'),
    meta: {
      path: 'docs/guide.md',
      offset: 1,
      lines: Array.from({ length: 12 }, (_, index) => ({
        number: index + 1,
        text: index === 0 ? '# Link style guide' : `guide line ${String(index + 1)}`,
      })),
      totalLines: 12,
    },
  },
  {
    name: 'grep',
    args: { pattern: 'linkColor' },
    result: 'nine matches across three files',
    meta: {
      shape: 'matches',
      files: ['a/style.css', 'b/style.css', 'src/tokens.css'].map(path => ({
        path,
        matches: [3, 7, 11].map(lineNumber => ({ lineNumber, line: '  color: var(--linkColor);' })),
      })),
      truncated: false,
      total: 9,
    },
  },
  {
    name: 'glob',
    args: { pattern: '**/*.css' },
    result: 'a/style.css\nb/style.css\nsrc/tokens.css',
    meta: { shape: 'paths', paths: ['a/style.css', 'b/style.css', 'src/tokens.css'], truncated: false, total: 3 },
  },
  {
    name: 'bash',
    args: { command: 'ls site', description: 'List the built site' },
    result: 'report.html\nindex.html\napp.js\n',
  },
  {
    name: 'bash',
    args: { command: 'pnpm run lint', description: 'Run the lint gate', workdir: 'site' },
    result: 'style.css: unexpected hex literal\n[exit code: 1]',
  },
  {
    name: 'bash',
    args: { command: 'pnpm run lint:styles', description: LONG_COMMAND_DESCRIPTION, workdir: 'site' },
    result: 'theme.css: unexpected hex literal\n[exit code: 1]',
  },
  {
    name: 'bash',
    args: { command: 'pnpm run build', description: 'Build the site', workdir: 'site' },
    result: '(no output)\n[timed out after 100ms]\n[exit code: null]',
  },
  {
    name: 'web_search',
    args: { queries: ['clickable link styles', 'produced files ui'] },
    result: 'Two sources found.',
    meta: {
      truncated: false,
      answer: `Unify links per [the guide](${GUIDE_URL}).`,
      sources: [
        { url: SOURCE_URL, title: 'Link styles reference', snippet: 'One cursor token, one focus ring.' },
        { url: INERT_SOURCE_URL, title: 'Mirror spec (non-http)', snippet: 'A non-http source renders inert.' },
      ],
    },
  },
  {
    name: 'web_fetch',
    args: { url: FETCH_URL },
    result: 'Design token reference page.',
    meta: { url: FETCH_URL, statusCode: 200, truncated: false },
  },
  {
    name: 'design_tokens_sync',
    args: { source: 'design-platform.css', dryRun: false },
    result: '{"synced":true,"tokens":12}',
  },
]

/**
 * Build the settled gallery turn: every call above plus a link-dense closing prose.
 * @param imageUrl - scaffold-hosted image the prose embeds (kept same-origin so
 *   the tripwire stays clean; the varying origin is tokenized in the golden).
 */
async function galleryFixture(imageUrl: string): Promise<string> {
  await using fixture = await openSyntheticSession('clickable-links-gallery-source')
  const { session } = fixture
  session.append('turn/start', { turn: 1 })
  const user = session.append('user/message', createUserMessage({
    content: text('Assemble the link gallery: write the report and styles, inspect the sources, and summarize.'),
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('session/title', {
    title: 'Clickable links gallery',
    messageSeqs: [user.seq],
    source: { kind: 'fallback' },
  })
  session.append('step/start', { turn: 1, step: 1 })
  const calls = CALLS.map((call, index) => ({
    ...call,
    callId: brandString<ToolCallId>(`gallery-${String(index)}`),
    argsJson: JSON.stringify(call.args),
  }))
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: createAssistantMessage({
      content: calls.map(call => ({
        type: 'tool-call' as const,
        id: call.callId,
        name: call.name,
        arguments: call.argsJson,
      })),
      source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    }),
  }, { surfaceOp: 'append' })
  for (const call of calls) {
    const source = session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: call.callId,
      name: call.name,
      arguments: call.argsJson,
    })
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId: call.callId,
        content: text(call.result),
        isError: call.isError === true,
      }),
      ...(call.meta === undefined ? {} : { meta: call.meta }),
    }, { surfaceOp: 'append', sourceEventSeqs: [source.seq] })
  }
  session.append('step/end', { turn: 1, step: 1 })
  session.append('step/start', { turn: 1, step: 2 })
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 2,
    message: createAssistantMessage({
      content: text([
        '## Link gallery',
        '',
        `Docs: [style guide](${GUIDE_URL}) and \`${API_URL}\`; see [the release notes][rel], `
        + `contact [the maintainer](${MAILTO_URL}), and check the fine print[^1].`,
        '',
        `Preview: [plain HTTP](${HTTP_URL}).`,
        '',
        `Upstream: [the repository](${REPO_URL}).`,
        '',
        `Inert contrasts: \`curl ${API_URL}\`, \`javascript:alert(1)\`, and \`pnpm run build\`.`,
        '',
        'Wrote `report.html` plus two `style.css` copies; `notes.md` untouched.',
        '',
        `![Token preview](${imageUrl})`,
        '',
        '```css',
        '--inline-code: #F5F5F5;',
        '```',
        '',
        DONE,
        '',
        `[rel]: ${RELEASES_URL}`,
        '',
        '[^1]: Footnote references stay inert superscripts.',
      ].join('\n')),
      source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 2 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  return [
    JSON.stringify({
      type: 'session',
      version: SESSION_FORMAT_VERSION,
      id: '{{sessionId}}',
      createdAt: 0,
      cwd: '{{cwd}}',
      isSeeded: false,
      delegationDepth: 0,
    }),
    ...session.snapshotEvents().map(event => JSON.stringify({
      ...event,
      time: GALLERY_TIME + event.seq * 1_000,
    })),
    '',
  ].join('\n')
}

describe('web e2e: clickable links gallery', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let imageUrl: string
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ extraOverlayPath: OVERLAY })
    imageUrl = new URL('/favicon.svg', scaffold.baseUrl).toString()
    await seedSession(scaffold, await galleryFixture(imageUrl), SEED_ID, undefined, { createdAt: GALLERY_TIME })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.context().route(/https?:\/\/docs\.example\.test\/.*/u, async route => route.fulfill({
      contentType: 'text/html',
      body: `<h1>${new URL(route.request().url()).pathname}</h1>`,
    }))
    await page.clock.setFixedTime(GALLERY_TIME + 60_000)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it.skipIf(MODE === 'record')('renders every clickable link and artifact form of the settled turn', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-clickable-links-gallery'))
    const groupRow = page.locator('[role="treeitem"]').first()
    await groupRow.waitFor({ timeout: 15_000 })
    await groupRow.click()
    const sessionRow = page.locator('[role="treeitem"]').nth(1)
    await sessionRow.waitFor({ timeout: 10_000 })
    await sessionRow.click()
    await expect.poll(() => page.getByText(DONE, { exact: true }).count(), { timeout: 15_000 }).toBe(1)

    // Markdown prose: plain, reference-style, and mailto links plus the
    // inline-code URL are anchors; the URL-with-flags code, the javascript:
    // destination, and plain command code stay inert.
    const markdown = page.locator('[class*="markdown"]')
    await expect.poll(() => markdown.locator(`a[href="${GUIDE_URL}"]`).count(), { timeout: 10_000 }).toBe(1)
    expect(await markdown.locator(`a[href="${RELEASES_URL}"]`).count()).toBe(1)
    expect(await markdown.locator(`a[href="${HTTP_URL}"]`).count()).toBe(1)
    expect(await markdown.locator(`a[href="${MAILTO_URL}"]`).count()).toBe(1)
    const inlineCodeLink = markdown.locator(`code a[href="${API_URL}"]`)
    expect(await inlineCodeLink.count()).toBe(1)
    expect(await inlineCodeLink.getAttribute('target')).toBe('_blank')
    expect(await page.getByText(`curl ${API_URL}`, { exact: true }).locator('a').count()).toBe(0)
    expect(await page.getByText('javascript:alert(1)', { exact: true }).locator('a').count()).toBe(0)
    expect(await markdown.locator(`img[src="${imageUrl}"]`).count()).toBe(1)

    // Produced files: one unique-basename mention links; the shared basename
    // and the unwritten file stay inert code. The seeded session carries no
    // recorded change summary, so no changed-files card follows the prose.
    const mentions = markdown.locator('code button')
    expect(await mentions.count()).toBe(1)
    expect(await mentions.first().getAttribute('title')).toBe('site/report.html')
    expect(await page.locator('[data-changed-files]').count()).toBe(0)
    expect(await page.locator('button[aria-label="Open c/broken.css"]').count()).toBe(0)

    // Tool rows: five writes, the edit, and the read carry the dotted file
    // link; the failed write row does not, and neither does str_replace_editor
    // — TOOL_VARIANTS has no entry for it, so it falls to the generic row with
    // no openable path even though its create still joins the produced chips.
    expect(await page.locator('button[class*="fileLink"]').count()).toBe(7)
    // The collapsed web-fetch row's summary is its URL, opened in a new tab.
    const fetchSummaryLink = page.locator(`a[class*="fileLink"][href="${FETCH_URL}"]`)
    expect(await fetchSummaryLink.count()).toBe(1)
    expect(await fetchSummaryLink.getAttribute('target')).toBe('_blank')

    await expandTurnProcesses(page)
    const failedCommands = [
      { description: 'Run the lint gate', long: false },
      { description: LONG_COMMAND_DESCRIPTION, long: true },
    ].map(({ description, long }) => ({
      row: page.locator('[data-sample="bash"] [data-disclosure-row]').filter({ hasText: description }),
      long,
    }))
    try {
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect.poll(() => page.locator('body').evaluate(element => element.hasAttribute('data-ds-dark-theme'))).toBe(colorScheme === 'dark')
        for (const { row, long } of failedCommands) {
          const exitBadge = row.getByText('exit code 1', { exact: true })
          await exitBadge.waitFor()
          for (const width of ['760px', '260px']) {
            await row.evaluate((element, value) => { element.closest<HTMLElement>('[data-sample]')!.style.width = value }, width)
            const geometry = await exitBadge.evaluate((badge) => {
              const description = badge.previousElementSibling!
              const header = badge.closest('[data-disclosure-header]')!
              const row = badge.closest('[data-disclosure-row]')!
              const textRect = description.getBoundingClientRect()
              const badgeRect = badge.getBoundingClientRect()
              const headerRect = header.getBoundingClientRect()
              const rowRect = row.getBoundingClientRect()
              return {
                neutral: getComputedStyle(description).color === getComputedStyle(row).color,
                fits: badgeRect.right <= headerRect.right + 1 && badgeRect.bottom <= headerRect.bottom + 1,
                inline: Math.abs(badgeRect.top - textRect.top) < 5,
                truncated: description.scrollWidth > description.clientWidth,
                ellipsis: getComputedStyle(description).textOverflow === 'ellipsis',
                singleLine: Math.abs(rowRect.height - textRect.height) < 1,
                height: rowRect.height,
                headerWidth: headerRect.width,
                gap: badgeRect.left - textRect.right,
              }
            })
            const context = JSON.stringify({ width, colorScheme, long, ...geometry })
            expect(geometry.neutral, context).toBe(true)
            expect(geometry.fits, context).toBe(true)
            expect(geometry.inline, context).toBe(true)
            expect(geometry.singleLine, context).toBe(true)
            expect(geometry.height, context).toBeCloseTo(24, 0)
            expect(geometry.headerWidth, context).toBeCloseTo(Number.parseFloat(width), 0)
            if (long || width === '760px') expect(geometry.truncated, context).toBe(long)
            expect(geometry.ellipsis, context).toBe(true)
            expect(geometry.gap, context).toBeCloseTo(8, 0)
          }
        }
      }
    } finally {
      for (const { row } of failedCommands) await row.evaluate((element) => { element.closest<HTMLElement>('[data-sample]')!.style.width = '' })
      await page.emulateMedia({ colorScheme: null })
    }
    // Clicking the collapsed summary link opens the page without expanding the row.
    const fetchPopupPromise = page.waitForEvent('popup')
    await fetchSummaryLink.click()
    const fetchPopup = await fetchPopupPromise
    try {
      await fetchPopup.waitForURL(FETCH_URL)
    } finally {
      await fetchPopup.close()
    }
    expect(await page.locator('[data-web="fetch"]').count()).toBe(0)
    // Row-center and right-edge clicks can hit a nested summary link inside a
    // content-width disclosure button; left-edge clicks hit the icon/verb and
    // expand the card.
    for (const row of [
      /^Search clickable link styles/,
      /^Fetch /,
      /^Read docs\/guide\.md/,
      /^Edit src\/tokens\.css/,
      /^Grep linkColor/,
      /Run the lint gate|pnpm run lint/,
      /Build the site/,
    ]) {
      const toggle = page.getByRole('button', { name: row }).first()
      await toggle.waitFor({ timeout: 10_000 })
      const box = await toggle.boundingBox()
      await toggle.click(box === null ? {} : { position: { x: 8, y: box.height / 2 } })
    }
    const noExitCommand = page.locator('[data-sample="bash"]').filter({ hasText: 'Build the site' })
    expect(await noExitCommand.getAttribute('data-state')).toBe('error')
    expect(await noExitCommand.locator('[data-disclosure-row]').getByText('no exit code', { exact: true }).count()).toBe(1)
    const noExitTerminal = page.locator('[data-terminal]').filter({ hasText: 'pnpm run build' })
    expect(await noExitTerminal.getByText('no exit code', { exact: true }).count()).toBe(1)
    expect(await noExitTerminal.getByText('[timed out after 100ms]', { exact: true }).count()).toBe(1)
    expect(await noExitTerminal.getByText('[exit code: null]', { exact: true }).count()).toBe(0)
    // Both generic rows (the unclassified str_replace_editor and the unknown
    // design_tokens_sync) expand to their IN/OUT surfaces.
    const genericRows = page.getByRole('button', { name: /^Tool call/ })
    for (let index = 0; index < await genericRows.count(); index += 1) {
      const toggle = genericRows.nth(index)
      const box = await toggle.boundingBox()
      await toggle.click(box === null ? {} : { position: { x: box.width - 8, y: box.height / 2 } })
    }
    const sourceLink = page.locator(`a[href="${SOURCE_URL}"]`)
    await expect.poll(() => sourceLink.count(), { timeout: 10_000 }).toBe(1)
    expect(await page.locator('a[href^="ftp:"]').count()).toBe(0)
    expect(await page.locator(`a[href="${FETCH_URL}"]`).count()).toBe(2)
    expect(await page.locator(`a[href="${GUIDE_URL}"]`).count()).toBe(2)

    const snapshot = (await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd))
      .split(SEED_ID).join('{{seededId}}')
      .split(imageUrl).join('{{imageUrl}}')
    await compareOrRefreshGolden(UI_EXPECTED, snapshot, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, ['ui.expected.md'])

    // The link language itself — ARIA records none of it, so pin the computed
    // styles. Markdown links use medium weight, keep the surrounding prose
    // color, and carry a resting 1.5px solid underline in the light dimmed
    // gray; artifact and tool links keep the brand link blue and dotted hover
    // affordance. Light theme, so the link alias resolves to deepseek-500.
    const LINK_BLUE = 'rgb(65, 118, 230)'
    const UNDERLINE_LIGHT = 'rgb(225, 229, 238)'
    const UNDERLINE_DARK = 'rgb(67, 69, 74)'
    const styleOf = async (target: ReturnType<Page['locator']>, property: string): Promise<string> =>
      target.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property)
    const guideLink = markdown.locator(`a[href="${GUIDE_URL}"]`).first()
    const paragraphColor = await styleOf(markdown.locator('p').first(), 'color')
    for (const [name, link] of [
      ['markdown anchor', guideLink],
      ['file mention', mentions.first()],
    ] as const) {
      expect.soft(await styleOf(link, 'color'), `${name} color`).toBe(paragraphColor)
      expect.soft(await styleOf(link, 'font-weight'), `${name} weight`).toBe('500')
      expect.soft(await styleOf(link, 'text-decoration-line'), `${name} underline`).toBe('underline')
      expect.soft(await styleOf(link, 'text-decoration-style'), `${name} style`).toBe('solid')
      expect.soft(await styleOf(link, 'text-decoration-color'), `${name} underline color`).toBe(UNDERLINE_LIGHT)
      expect.soft(await styleOf(link, 'text-decoration-thickness'), `${name} thickness`).toBe('1.5px')
      expect.soft(await styleOf(link, 'text-underline-offset'), `${name} offset`).toBe('3px')
      expect.soft(await link.locator('svg').count(), `${name} glyph`).toBe(1)
    }
    for (const [name, link] of [
      ['search source', sourceLink.first()],
      ['fetch url', page.locator(`[data-web="fetch"] a[href="${FETCH_URL}"]`)],
    ] as const) {
      expect.soft(await styleOf(link, 'color'), `${name} color`).toBe(LINK_BLUE)
      expect.soft(await styleOf(link, 'font-weight'), `${name} weight`).toBe('500')
      expect.soft(await styleOf(link, 'text-decoration-line'), `${name} at rest`).toBe('none')
      expect.soft(await link.locator('svg').count(), `${name} glyph`).toBe(1)
    }
    // A mapped host leads with its own mark; the unmapped docs host keeps the
    // globe in the same seat.
    const repoLink = markdown.locator(`a[href="${REPO_URL}"]`)
    expect(await repoLink.count()).toBe(1)
    const repoMark = await repoLink.locator('svg path').first().getAttribute('d')
    const globeMark = await guideLink.locator('svg path').first().getAttribute('d')
    expect(repoMark).not.toBe(globeMark)
    await guideLink.hover()
    expect(await styleOf(guideLink, 'text-decoration-line')).toBe('underline')
    expect(await styleOf(guideLink, 'text-decoration-style')).toBe('solid')
    expect(await styleOf(guideLink, 'text-decoration-thickness')).toBe('1.5px')
    expect(await styleOf(guideLink, 'text-underline-offset')).toBe('3px')
    await mentions.first().hover()
    expect(await styleOf(mentions.first(), 'text-decoration-line')).toBe('underline')
    expect(await styleOf(mentions.first(), 'text-decoration-style')).toBe('solid')
    expect(await styleOf(mentions.first(), 'text-decoration-color')).toBe(UNDERLINE_LIGHT)
    // The excluded grey affordance: tool-row file links keep their own color.
    expect(await styleOf(page.locator('button[class*="fileLink"]').first(), 'color')).not.toBe(LINK_BLUE)

    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(() => page.locator('body').evaluate(element => element.hasAttribute('data-ds-dark-theme'))).toBe(true)
    const darkParagraphColor = await styleOf(markdown.locator('p').first(), 'color')
    expect(darkParagraphColor).not.toBe(paragraphColor)
    expect(await styleOf(guideLink, 'color')).toBe(darkParagraphColor)
    expect(await styleOf(mentions.first(), 'color')).toBe(darkParagraphColor)
    expect(await styleOf(guideLink, 'text-decoration-color')).toBe(UNDERLINE_DARK)
    expect(await styleOf(mentions.first(), 'text-decoration-color')).toBe(UNDERLINE_DARK)
    expect(await styleOf(sourceLink.first(), 'color')).toBe('rgb(122, 170, 255)')
    await page.emulateMedia({ colorScheme: null })

    // Ordinary message HTTP(S) links delegate to the right Sidebar Browser.
    await guideLink.click()
    const browserAddress = page.locator('[data-rightbar-col]').getByRole('textbox', { name: 'Enter an HTTP(S) address' })
    await expect.poll(() => browserAddress.inputValue()).toBe(GUIDE_URL)
    await markdown.locator(`a[href="${HTTP_URL}"]`).click()
    await expect.poll(() => browserAddress.inputValue()).toBe(HTTP_URL)

    await openSettings(page, 'en')
    await page.getByRole('button', { name: 'In-App Sidebar', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Default Browser', exact: true }).click()
    await expect.poll(() => scaffold.ctx.settings.describe().find(row => row.ns === 'ui-chat')?.value).toMatchObject({ linkOpening: 'new-tab' })
    await page.keyboard.press('Escape')
    const popupPromise = page.waitForEvent('popup')
    await guideLink.click()
    const popup = await popupPromise
    try {
      await popup.waitForURL(GUIDE_URL)
      expect(await popup.evaluate(() => window.opener === null)).toBe(true)
      expect(await browserAddress.inputValue()).toBe(HTTP_URL)
    } finally {
      await popup.close()
    }

    await page.reload()
    await openSettings(page, 'en')
    await page.getByRole('button', { name: 'Default Browser', exact: true }).click()
    await page.getByRole('menuitem', { name: 'In-App Sidebar', exact: true }).click()
    await expect.poll(() => scaffold.ctx.settings.describe().find(row => row.ns === 'ui-chat')?.value).toMatchObject({ linkOpening: 'sidebar' })
    await page.keyboard.press('Escape')
    await guideLink.click()
    await expect.poll(() => browserAddress.inputValue()).toBe(GUIDE_URL)
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)
})
