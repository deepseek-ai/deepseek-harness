/** Streaming reasoning previews through the assembled Chat and a paused model adapter. */
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import {
  captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode,
} from './scaffold.ts'
import { connectFreshWorkspace, expandOwningTurnProcess, newEnglishPage, writeComposerDraft } from './support.ts'

const SUMMARY = `Next paragraph: ${'inspect the loaded context and pending tools '.repeat(8).trim()}`
const DELTAS = ['First paragraph', `\nDetails\n\n\n${SUMMARY}`, '\nMore detail', '\n\nExpanded update']
const UI_EXPECTED = fileURLToPath(new URL('./expected/reasoning-preview/running.expected.md', import.meta.url))
/** Computed mask of the animated whale: the ui-chat package asset URL, whose `@` is percent-encoded. */
const WHALE_MASK = /^url\("([^"]*\/plugins\/@deepseek-ai\/dsh-client-ui-chat\/assets\/running-whale%402x-[0-9a-f]{12}\.png)"\)$/

class PausedReasoningAdapter extends LlmAdapter {
  constructor(private readonly prefix: string) { super() }
  override async listModels(provider: string) { return [{ provider, id: 'paused', name: `${provider}/paused` }] }
  readonly stages = DELTAS.map(text => ({
    text,
    arrived: Promise.withResolvers<undefined>(),
    proceed: Promise.withResolvers<undefined>(),
  }))

  release(): void {
    for (const stage of this.stages) stage.proceed.resolve(undefined)
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: 'block-start', index: 0, blockType: 'reasoning' }
    if (this.prefix !== '') yield { type: 'reasoning-delta', index: 0, text: this.prefix }
    for (const stage of this.stages) {
      yield { type: 'reasoning-delta', index: 0, text: stage.text }
      stage.arrived.resolve(undefined)
      await stage.proceed.promise
      options.signal?.throwIfAborted()
    }
    yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: this.prefix + DELTAS.join('') } }
    yield { type: 'block-start', index: 1, blockType: 'text' }
    yield { type: 'text-delta', index: 1, text: 'Done' }
    yield { type: 'block-end', index: 1, block: { type: 'text', text: 'Done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

it.each(['plain', 'signature'])('shows completed paragraph first lines with a right-edge fade (%s)', async (format) => {
  const scaffold = await launchWebScaffold()
  const adapter = new PausedReasoningAdapter(format === 'signature' ? '<signature>metadata.payload</signature>\n\n' : '')
  try {
    scaffold.ctx.effect(() => scaffold.ctx.llm.registerAdapter(['reasoning-preview-test'], adapter))
    await scaffold.ctx.agentDefaultModel.saveSelection({ provider: 'reasoning-preview-test', model: 'paused' })
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      const console = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await connectFreshWorkspace(page, scaffold.workspaceCwd)
      await page.setViewportSize({ width: 480, height: 1000 })
      const input = page.locator('[data-composer-input]').first()
      const settled = scaffold.whenTurnSettled()
      await writeComposerDraft(page, input, 'Show a streamed reasoning preview.')
      await input.press('Enter')

      const [first, second, third, fourth] = adapter.stages
      if (first === undefined || second === undefined || third === undefined || fourth === undefined) {
        throw new Error('preview stages are incomplete')
      }
      await first.arrived.promise
      const reasoning = page.locator('[data-variant="think"][data-state="running"]')
      await expandOwningTurnProcess(page, reasoning)
      await reasoning.waitFor()
      const whale = page.locator('[data-chat-running] span[aria-hidden="true"]:has(> svg)')
      const animatedWhale = whale.locator(':scope > span')
      const restingWhale = whale.locator(':scope > svg')
      await whale.waitFor()
      const prompt = (await page.locator('[data-chat-flow-kind="user"]').getByText('Show a streamed reasoning preview.', { exact: true }).boundingBox())!
      const running = (await page.locator('[data-chat-running]').boundingBox())!
      await page.mouse.move(prompt.x + 1, prompt.y + prompt.height / 2)
      await page.mouse.down()
      await page.mouse.move(running.x + running.width - 4, running.y + running.height - 4, { steps: 10 })
      await page.mouse.up()
      const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '')
      expect(selected).toContain('Show a streamed reasoning preview.')
      expect(selected).not.toContain('Deep diving')
      await page.evaluate(() => { window.getSelection()?.removeAllRanges() })
      expect(await whale.locator('animate').count()).toBe(0)
      const expectStaticWhale = async () => {
        await expect.poll(() => animatedWhale.isVisible()).toBe(false)
        await expect.poll(() => restingWhale.isVisible()).toBe(true)
        expect(await animatedWhale.evaluate(element => getComputedStyle(element).maskImage)).toBe('none')
        const colors = await restingWhale.locator('path').evaluate((path) => {
          const probe = document.createElement('span')
          probe.style.cssText = 'color: Canvas; forced-color-adjust: none'
          document.body.append(probe)
          try {
            const style = getComputedStyle(path)
            return {
              stroke: style.stroke.toLowerCase() === 'currentcolor' ? style.color : style.stroke,
              canvas: getComputedStyle(probe).color,
              length: (path as SVGPathElement).getTotalLength(),
            }
          } finally { probe.remove() }
        })
        expect(colors.stroke).not.toBe('none')
        expect(colors.stroke).not.toBe('transparent')
        expect(colors.stroke).not.toBe(colors.canvas)
        expect(colors.length).toBeGreaterThan(0)
      }
      try {
        await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' })
        await expect.poll(() => animatedWhale.isVisible()).toBe(true)
        expect(await animatedWhale.evaluate(element => getComputedStyle(element).maskMode)).toBe('alpha')
        const imageSize = await animatedWhale.evaluate(async (element, mask) => {
          const source = getComputedStyle(element).maskImage.match(new RegExp(mask))?.[1]
          if (source === undefined) throw new Error('Running whale mask must use the ui-chat package asset URL')
          const image = new Image()
          image.src = source
          await image.decode()
          return [image.naturalWidth, image.naturalHeight]
        }, WHALE_MASK.source)
        expect(imageSize).toEqual([28, 28])
        expect(await restingWhale.isVisible()).toBe(false)
        const firstWhaleFrame = await whale.screenshot({ animations: 'allow' })
        await expect.poll(async () => !(await whale.screenshot({ animations: 'allow' })).equals(firstWhaleFrame), {
          timeout: 5000,
        }).toBe(true)
        await page.emulateMedia({ reducedMotion: 'reduce' })
        await expectStaticWhale()
        await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' })
        await expectStaticWhale()
      } finally {
        await page.emulateMedia({ reducedMotion: null, forcedColors: null })
      }
      expect(await reasoning.getAttribute('data-preview')).toBeNull()
      expect(await reasoning.textContent()).not.toContain('metadata.payload')

      first.proceed.resolve(undefined)
      await second.arrived.promise
      const preview = reasoning.locator('[data-streaming]:not([inert] *)')
      await expect.poll(() => preview.textContent()).toBe('First paragraph')
      expect(await preview.isVisible()).toBe(true)
      await preview.evaluate((element) => { element.setAttribute('data-retained-preview', 'true') })

      second.proceed.resolve(undefined)
      await third.arrived.promise
      await expect.poll(() => preview.textContent()).toBe(SUMMARY)
      expect(await preview.getAttribute('data-retained-preview')).toBe('true')
      expect(await preview.evaluate(element => getComputedStyle(element).maskImage)).toContain('linear-gradient')
      expect(await preview.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
      expect(await reasoning.getByRole('button').getAttribute('aria-expanded')).toBe('false')
      await compareOrRefreshGolden(UI_EXPECTED,
        await captureStableAria(page, '[data-variant="think"]', scaffold.workspaceCwd), webSnapshotMode())

      await reasoning.getByRole('button').click()
      await reasoning.getByText('More detail', { exact: false }).waitFor()
      expect(await reasoning.textContent()).not.toContain('metadata.payload')
      third.proceed.resolve(undefined)
      await fourth.arrived.promise
      await reasoning.getByText('Expanded update', { exact: true }).waitFor()
      expect(await reasoning.textContent()).not.toContain('metadata.payload')
      fourth.proceed.resolve(undefined)
      await settled
      await page.getByText('Done', { exact: true }).waitFor()
      await whale.waitFor({ state: 'detached' })
      expect(console.pageErrors).toEqual([])
      expect(console.warnings).toEqual([])
    } finally {
      adapter.release()
      await browser.close()
    }
  } finally {
    adapter.release()
    await scaffold.close()
  }
})
