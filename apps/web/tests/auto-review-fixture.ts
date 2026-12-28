/** Explicit source Web layer and optional visual evidence for Auto scenarios. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Locator, Page } from 'playwright'
import type { LaunchOptions } from './scaffold.ts'

/** The same private bundle patch installed by the source Web CLI. */
export const AUTO_REVIEW_FIXTURE = {
  extraOverlayPath: fileURLToPath(new URL('../../../packages/experimental/auto-review/cordis.patch.yml', import.meta.url)),
  extraInstallAnchors: [fileURLToPath(new URL('../../../packages/experimental/auto-review/package.json', import.meta.url))],
} satisfies Pick<LaunchOptions, 'extraOverlayPath' | 'extraInstallAnchors'>

/** Save a fixed-state screenshot when the calling validation requests evidence. */
export async function captureAutoReviewState(page: Page, name: string): Promise<void> {
  const directory = process.env.DSH_AUTO_REVIEW_SCREENSHOT_DIR
  if (directory === undefined) return
  await mkdir(directory, { recursive: true })
  await page.screenshot({ path: join(directory, `${name}.png`), fullPage: true, animations: 'disabled' })
}

/** The call's own row; nested calls render in a `data-subcalls` sibling. */
const OWN_ROW = ':scope > :not([data-subcalls])'

/** What one Tool row shows for Auto mode. */
export interface ReviewMark {
  /** Hover text, also spoken after any visible word. */
  label: string | null
  /** Word beside the shield; null when the row shows the shield alone. */
  word: string | null
  /** Palette of the capsule behind the shield. */
  tone: string | null
  /** Whether the shield is crossed by a slash. */
  slashed: boolean
}

/**
 * The call that one Tool row belongs to.
 * @param row - an element inside the call's Tool row.
 * @returns the call's element, which also holds its nested calls.
 */
export function callOf(row: Locator): Locator {
  return row.locator('xpath=ancestor-or-self::*[@data-chat-call-id][1]')
}

/**
 * Read the Auto mode mark of one call.
 * @param call - the call's element, from {@link callOf}.
 * @param decider - who decided the call, as the mark records it.
 * @returns the mark's hover text, visible word, capsule palette, and icon.
 */
export async function reviewMark(call: Locator, decider: string): Promise<ReviewMark> {
  return await call.locator(`${OWN_ROW} [data-auto-review-badge="${decider}"]`).evaluate(mark => ({
    label: mark.querySelector('[data-auto-review-label]')?.textContent ?? null,
    word: mark.querySelector('[data-auto-review-text]')?.textContent ?? null,
    tone: mark.querySelector('[data-tone]')?.getAttribute('data-tone') ?? null,
    slashed: mark.querySelector('clipPath') !== null,
  }))
}

/**
 * Where the Auto mode mark of one call starts relative to the call's summary line.
 * @param call - the call's element, from {@link callOf}.
 * @returns the distance in CSS pixels from the end of the line to the mark, or null when the call
 * shows no mark.
 */
export async function gapToMark(call: Locator): Promise<number | null> {
  return await call.locator(`${OWN_ROW} [data-disclosure-row]`).first().evaluate((line) => {
    const mark = line.parentElement!.querySelector('[data-auto-review-badge]')
    return mark === null ? null : Math.round(mark.getBoundingClientRect().left - line.getBoundingClientRect().right)
  })
}

/**
 * The blank end of one call's summary line: the part after the summary and any mark.
 * @param call - the call's element, from {@link callOf}.
 * @returns the line's header and a point 4px inside its trailing edge, for a click or hover there.
 */
export async function lineBlank(call: Locator): Promise<{ header: Locator; position: { x: number; y: number } }> {
  const header = call.locator(`${OWN_ROW} [data-disclosure-header]`).first()
  const box = await header.boundingBox()
  if (box === null) throw new Error('the summary line is not rendered')
  return { header, position: { x: box.width - 4, y: box.height / 2 } }
}
