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
  await page.screenshot({ path: join(directory, `${name}.png`), fullPage: true })
}

/** What one Tool row shows for Auto review. */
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
 * Read the Auto review mark of one Tool row.
 * @param card - the Tool row.
 * @param decider - who decided the call, as the mark records it.
 * @returns the mark's hover text, visible word, capsule palette, and icon.
 */
export async function reviewMark(card: Locator, decider: string): Promise<ReviewMark> {
  return await card.locator(`[data-auto-review-badge="${decider}"]`).first().evaluate(mark => ({
    label: mark.querySelector('[data-auto-review-label]')?.textContent ?? null,
    word: mark.querySelector('[data-auto-review-text]')?.textContent ?? null,
    tone: mark.querySelector('[data-tone]')?.getAttribute('data-tone') ?? null,
    slashed: mark.querySelector('clipPath') !== null,
  }))
}
