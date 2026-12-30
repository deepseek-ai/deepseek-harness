// Images that a program's nested read_image calls returned show while the program's rows are closed.
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { type ToolCallId, createAssistantMessage, createMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-tool-registry-ptc/types'
import { launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot, WEB_FIXTURE_TIME } from './support.ts'
import { openSyntheticSession } from './synthetic-session.ts'

const SEED_ID = 'program-image-preview'
const RED = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
const BLUE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC'

/** Build one closed Turn with two programs that each read the images in order: one succeeds, then one fails. */
async function programFixture(images: readonly ImageAttachmentRef[]): Promise<string> {
  await using fixture = await openSyntheticSession('program-image-preview-source')
  const { session } = fixture
  const args = JSON.stringify({ code: '', description: 'Read the workspace images' })
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Read the workspace images in one program.' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  for (const [step, isError] of [[1, false], [2, true]] as const) {
    const callId = brandString<ToolCallId>(`program-${String(step)}`)
    session.append('step/start', { turn: 1, step })
    session.append('assistant/message', {
      stream: [], turn: 1, step,
      message: createAssistantMessage({
        content: [{ type: 'tool-call', id: callId, name: 'run_code', arguments: args }],
        source: { provider: 'fixture', model: 'fixture' },
      }),
    }, { surfaceOp: 'append' })
    const source = session.append('tool/call', { turn: 1, step, callId, name: 'run_code', arguments: args })
    for (const [index, attachment] of images.entries()) {
      const path = attachment.name!
      const call = {
        rootCallId: callId, parentCallId: callId, subCallId: brandString<ToolCallId>(`${callId}:ptc:${String(index + 1)}`),
        name: 'read_image', arguments: { file_path: path },
      }
      session.append('tool/ptc-dispatch-start', call)
      session.append('tool/ptc-dispatch', {
        ...call, isError: false, meta: { path },
        content: [
          { type: 'text', text: `<path>${path}</path>\n<type>image</type>\n<content>\nimage/png image, 1x1 px, 69 bytes\n</content>` },
          { type: 'image', attachment },
        ],
      })
    }
    session.append('tool/result', {
      turn: 1, step, message: createToolResultMessage({ callId, content: [{ type: 'text', text: isError ? 'Error: stopped halfway' : 'done' }], isError }),
    }, { surfaceOp: 'append', sourceEventSeqs: [source.seq] })
    session.append('step/end', { turn: 1, step })
  }
  session.append('step/start', { turn: 1, step: 3 })
  session.append('assistant/message', {
    stream: [], turn: 1, step: 3,
    message: createMessage({
      role: 'assistant', content: [{ type: 'text', text: 'PROGRAM_IMAGES_DONE' }],
      source: { kind: 'model', provider: 'fixture', model: 'fixture' },
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 3 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const header = {
    type: 'session', version: SESSION_FORMAT_VERSION, id: '{{sessionId}}', createdAt: 0,
    cwd: '{{cwd}}', isSeeded: false, delegationDepth: 0,
  }
  return [
    JSON.stringify(header),
    ...session.snapshotEvents().map(event => JSON.stringify({ ...event, time: WEB_FIXTURE_TIME + event.seq * 1_000 })),
    '',
  ].join('\n')
}

describe('web e2e: images read inside a program', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({})
    const save = (data: string, name: string) =>
      scaffold.ctx.attachments.saveImage({ data: Buffer.from(data, 'base64'), mediaType: 'image/png', name })
    const red = await save(RED, 'red.png')
    const blue = await save(BLUE, 'blue.png')
    await seedSession(scaffold, await programFixture([red, red, blue]), SEED_ID, undefined, { createdAt: WEB_FIXTURE_TIME - 60_000 })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('shows each distinct image once beside the closed program row, and none beside the closed group title', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-program-image-preview'))
    await page.locator('[role="treeitem"]').first().click()
    await page.locator(`[data-row-key="session:${SEED_ID}"]`).click()
    await page.getByText('PROGRAM_IMAGES_DONE', { exact: true }).waitFor({ timeout: 15_000 })
    const thumbnails = (within: Locator) => within.getByRole('button', { name: /, click to view original$/u })
    const names = (within: Locator) => thumbnails(within).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))
    const distinct = ['red.png, click to view original', 'blue.png, click to view original']

    await page.locator('[data-turn-process]').click()
    const group = page.locator('[data-chat-group-key]').filter({ has: page.locator('[data-program-call]') })
    const title = group.locator('[data-process-activity]')
    await title.waitFor()
    expect(await title.locator('xpath=..').locator('img, [role="img"]').count()).toBe(0)

    await title.click()
    const program = group.locator('[data-program-call]').first()
    const header = program.locator('[data-disclosure-header]').first()
    const row = header.locator('[data-disclosure-row]')
    await row.waitFor()
    await expect.poll(() => names(header)).toEqual(distinct)
    expect(await row.getAttribute('aria-expanded')).toBe('false')
    expect((await header.boundingBox())?.height).toBe((await row.boundingBox())?.height)

    // A thumbnail opens the original and leaves the program closed.
    await thumbnails(header).last().click()
    const lightbox = page.getByRole('dialog')
    await lightbox.waitFor()
    await page.keyboard.press('Escape')
    await lightbox.waitFor({ state: 'detached' })
    expect(await row.getAttribute('aria-expanded')).toBe('false')

    // Opening the program leaves the images to the rows of its calls.
    await row.click()
    await expect.poll(() => thumbnails(program.locator('[data-tool="read_image"]')).count()).toBe(3)
    expect(await thumbnails(header).count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })

  it('shows no images beside a failed state, and keeps one thumbnail of a finished program in a narrow window', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-program-image-preview-narrow'))
    const programs = page.locator('[data-program-call]')
    const row = programs.first().locator('[data-disclosure-row]').first()
    if (await row.getAttribute('aria-expanded') === 'true') await row.click()
    const shown = (index: number) => programs.nth(index).locator('[data-disclosure-header]').first().evaluate(header => ({
      images: [...header.querySelectorAll('button')].filter(button => button.checkVisibility()).map(button => button.getAttribute('aria-label')),
      counts: [...header.querySelectorAll('[data-layout]')].filter(count => count.checkVisibility()).map(count => count.textContent),
    }))
    const red = 'red.png, click to view original'
    await expect.poll(() => shown(0)).toEqual({ images: [red, 'blue.png, click to view original'], counts: [] })
    expect(await shown(1)).toEqual({ images: [], counts: [] })

    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => shown(0)).toEqual({ images: [red], counts: ['+1'] })
    expect(await shown(1)).toEqual({ images: [], counts: [] })
    const failed = programs.nth(1).getByText('Failed', { exact: true }).last()
    const line = await programs.nth(1).locator('[data-disclosure-row]').first().boundingBox()
    const state = await failed.boundingBox()
    expect(state!.x + state!.width).toBeLessThanOrEqual(line!.x + line!.width)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })

  it('drops the description with its separator once the row has no room for its text', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-program-image-preview-separators'))
    const row = page.locator('[data-program-call]').nth(1).locator('[data-disclosure-row]').first()
    /** Texts and separators inside the row's visible box, in order. */
    const shown = () => row.evaluate((element) => {
      const clip = element.getBoundingClientRect()
      return [...element.querySelectorAll('span')].flatMap((node) => {
        const box = node.getBoundingClientRect()
        if (node.childElementCount > 0 || box.width === 0 || box.top >= clip.bottom || box.left >= clip.right) return []
        if (node.hasAttribute('data-shimmer-decoration')) return ['·']
        return node.textContent === '' ? [] : [node.textContent]
      })
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(shown).toEqual(['Read file', '×3', '·', 'Read the workspace images', '·', 'Failed'])
    await page.setViewportSize({ width: 260, height: 844 })
    await expect.poll(shown).toEqual(['Read file', '×3', '·', 'Failed'])
  })
})
