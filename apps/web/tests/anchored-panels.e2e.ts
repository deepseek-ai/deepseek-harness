/** Production styles keep floating panels aligned with their triggers across size and scroll changes. */
import { readFile } from 'node:fs/promises'
import { chromium, webkit } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'

const PANELS = [
  { file: 'client/ui-primitives/src/client/Menu.module.css', classes: 'list portal scrollable', align: 'start' },
  { file: 'client/ui-primitives/src/client/Menu.module.css', classes: 'list portal scrollable', align: 'end' },
  { file: 'client/ui-schedule/src/client/TaskMenu.module.css', classes: 'list portal scrollable', align: 'start' },
  { file: 'client/ui-schedule/src/client/TaskMenu.module.css', classes: 'list portal scrollable alignEnd', align: 'end' },
  { file: 'client/ui-schedule/src/client/PickerPopover.module.css', classes: 'panel', align: 'start' },
  { file: 'client/ui-schedule/src/client/ScheduleCatalogAction.module.css', classes: 'menu', align: 'start' },
  { file: 'client/ui-subagent/src/client/SubagentCatalog.module.css', classes: 'menu', align: 'start' },
  { file: 'client/ui-approval/src/client/ApprovalPanel.module.css', classes: 'warningPopover', align: 'end' },
  { file: 'client/ui-conversation/src/client/skeleton/ContextMeter.module.css', classes: 'panel', align: 'start' },
  { file: 'client/ui-chat/src/client/chat/stat-dialog.module.css', classes: 'panel', align: 'start' },
  { file: 'client/ui-model-selection/src/client/ModelSelect.module.css', classes: 'menu', align: 'end' },
  { file: 'client/ui-model-selection/src/client/ModelSelect.module.css', classes: 'menu settingsMenu', align: 'end' },
  { file: 'client/ui-sidebar-documentpreview/src/client/office/FontNotice.module.css', classes: 'panel', align: 'start' },
  { file: 'client/ui-plugin-manager/src/client/PluginManagerPage.module.css', classes: 'registry', align: 'end' },
  { file: 'experimental/session-inspector/src/client/views/inspector.module.css', classes: 'typeFilterPanel', align: 'start' },
] as const

const COMPOSER_PANELS = PANELS.filter(panel => /(?:ContextMeter|stat-dialog|ModelSelect)/.test(panel.file))

/**
 * Mount a panel as its owner does: the model menu and the context panel sit in a box-less document
 * portal, and the model menu reads its anchor name from a custom property that its trigger also sets.
 * @param panel - Panel styles and class names.
 * @param attributes - Extra attributes for the panel element.
 * @param content - Panel children.
 * @returns Panel markup for the synthetic page.
 */
const mountPanel = (panel: (typeof PANELS)[number], attributes: string, content: string) => {
  const card = `<div id="panel" class="${panel.classes}" ${attributes} style="${panel.file.includes('ModelSelect') ? '--dsh-model-anchor' : 'position-anchor'}: --probe">${content}</div>`
  return /(?:ModelSelect|ContextMeter)/.test(panel.file) ? `<div data-document-portal style="display: contents">${card}</div>` : card
}

it.each([{ name: 'Chromium', engine: chromium }, { name: 'WebKit', engine: webkit }])(
  'keeps composer panels on a sticky trigger while the transcript grows ($name)', async ({ engine }) => {
    const browser = await engine.launch()
    onTestFinished(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1000, height: 600 } })
    expect(COMPOSER_PANELS).toHaveLength(4)
    for (const panel of COMPOSER_PANELS) {
      const css = await readFile(new URL(`../../../packages/${panel.file}`, import.meta.url), 'utf8')
      // The transcript and sticky seat are synthetic; the panel placement comes from its owner.
      await page.setContent(`<style>${css}
      html, body { margin: 0; height: 100%; }
      #scroller { height: 100vh; overflow-y: auto; display: flex; flex-direction: column; }
      #transcript { flex: none; }
      #transcript p { margin: 0; height: 40px; }
      #seat { position: sticky; bottom: 0; flex: none; height: 120px; margin-top: auto; }
      #trigger { position: absolute; left: 400px; top: 60px; width: 100px; height: 28px; anchor-name: --probe; }
      #content { height: 80px; width: 180px; }
      </style><div id="scroller"><div id="transcript">${'<p></p>'.repeat(30)}</div>
        <div id="seat"><button id="trigger">Trigger</button></div></div>
      ${mountPanel(panel, '', '<div id="content">Details</div>')}`)
      await page.locator('#scroller').evaluate((node) => { node.scrollTop = node.scrollHeight })
      const gap = () => page.evaluate((align) => {
        const trigger = document.querySelector('#trigger')!.getBoundingClientRect()
        const card = document.querySelector('#panel')!.getBoundingClientRect()
        const side = align === 'end' ? card.right - trigger.right : card.left - trigger.left
        return { above: Math.round(trigger.top - card.bottom), side: Math.round(side) }
      }, panel.align)
      await expect.poll(gap, { message: `${engine.name()}: ${panel.file} opened` }).toEqual({ above: 8, side: 0 })
      // Streaming output appends below the reader's scroll position while the seat stays stuck.
      for (let index = 0; index < 5; index++) {
        await page.locator('#transcript').evaluate((node) => { node.append(document.createElement('p')) })
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      }
      await expect.poll(gap, { message: `${engine.name()}: ${panel.file} after output` }).toEqual({ above: 8, side: 0 })
    }
  })

it.each([{ name: 'Chromium', engine: chromium }, { name: 'WebKit', engine: webkit }])(
  'retains horizontal anchors when tall panels exhaust both sides ($name)', async ({ engine }) => {
    const browser = await engine.launch()
    onTestFinished(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1400, height: 600 } })
    for (const panel of PANELS) {
      const css = await readFile(new URL(`../../../packages/${panel.file}`, import.meta.url), 'utf8')
      // Only content volume is synthetic; placement and viewport limits come from each owner.
      await page.setContent(`<style>${css}
      #panel { display: flex; flex-direction: column; }
      #scroller { overflow: auto; min-height: 0; }
      #content { height: 2000px; width: 180px; flex: none; }
      #trigger { position: absolute; left: 700px; top: 286px; width: 100px; height: 28px; anchor-name: --probe; }
      </style><button id="trigger">Trigger</button>
      ${mountPanel(panel, `data-anchor-align="${panel.align}"`, '<div id="scroller"><div id="content">Long list</div></div>')}`)
      const card = page.locator('#panel')
      const horizontalError = () => card.evaluate((node, align) => {
        const bounds = node.getBoundingClientRect()
        const trigger = document.querySelector('#trigger')!.getBoundingClientRect()
        return Math.abs(align === 'end' ? bounds.right - trigger.right : bounds.left - trigger.left)
      }, panel.align)
      await expect.poll(horizontalError, { message: `${engine.name()}: ${panel.file} (${panel.align})` }).toBeLessThan(1)
      const bounds = await card.boundingBox()
      expect(bounds).not.toBeNull()
      expect(bounds!.y).toBeGreaterThanOrEqual(12)
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(588)
      expect(await page.locator('#scroller').evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)

      // Each opening mounts a new portal, without a previous native fallback choice.
      await page.locator('#content').evaluate((node) => { node.style.height = '60px' })
      await card.evaluate((node) => { node.replaceWith(node.cloneNode(true)) })
      await expect.poll(() => card.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(120)
      await expect.poll(horizontalError).toBeLessThan(1)
      const short = await card.boundingBox()
      expect(short!.y + short!.height <= 286 || short!.y >= 314).toBe(true)

      const opensAbove = /(?:ApprovalPanel|ContextMeter|stat-dialog|ModelSelect)/.test(panel.file)
      await page.locator('#trigger').evaluate((node, top) => { node.style.top = `${top}px` }, opensAbove ? 24 : 548)
      await card.evaluate((node) => { node.replaceWith(node.cloneNode(true)) })
      await expect.poll(() => card.evaluate((node, above) => {
        const rect = node.getBoundingClientRect()
        return above ? rect.top >= 52 : rect.bottom <= 548
      }, opensAbove), { message: `${engine.name()}: flipped ${panel.file}` }).toBe(true)

      await page.setViewportSize({ width: 390, height: 600 })
      await page.locator('#trigger').evaluate((node) => { node.style.left = '145px'; node.style.top = '286px' })
      await page.locator('#content').evaluate((node) => { node.style.height = '2000px' })
      await expect.poll(() => card.evaluate((node) => {
        const rect = node.getBoundingClientRect()
        return rect.left >= 12 && rect.right <= 378 && rect.top >= 12 && rect.bottom <= 588
      }), { message: `${engine.name()}: constrained ${panel.file}` }).toBe(true)
      await page.setViewportSize({ width: 1400, height: 600 })
    }
  })
