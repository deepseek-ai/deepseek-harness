/**
 * The single change request review resource: its right-Sidebar tab type and
 * `dsh-resource://forge-review/<url>` address, which names only the change
 * request URL and no Session.
 */

import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import { numberOf } from './status.ts'

/** Kind of the single change request review tab. */
export const REVIEW_KIND = 'forge-review'

/** Registry id of the review tab type, also the key its body and title register under. */
export const REVIEW_ID = '@deepseek-ai/dsh-experimental-client-ui-forge/review'

const PREFIX = 'dsh-resource://forge-review/'

/**
 * Mint the address of one change request's review detail.
 * @param url - web URL of the change request.
 * @returns the `dsh-resource://forge-review/…` address.
 */
export function reviewAddress(url: string): string {
  return `${PREFIX}${encodeURIComponent(url)}`
}

/**
 * Read the change request URL back out of a review address.
 * @param address - a resource address.
 * @returns the URL, or undefined for an address this package did not mint.
 */
export function parseReviewAddress(address: string): string | undefined {
  if (!address.startsWith(PREFIX)) return undefined
  const encoded = address.slice(PREFIX.length)
  if (encoded === '' || encoded.includes('/')) return undefined
  let url: string
  try {
    url = decodeURIComponent(encoded)
  } catch (error) {
    void error // A malformed percent sequence is not an address this package minted.
    return undefined
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch (error) {
    void error // Text that is not an absolute URL is not an address this package minted.
    return undefined
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? url : undefined
}

/**
 * Name a review tab after the change request's number, or after the page when its URL names no number.
 * @param url - web URL of the change request.
 * @param t - forge panel copy.
 * @returns the title in the current language.
 */
export function reviewTitle(url: string, t: TranslateNS<typeof NS>): string {
  const number = numberOf({ ref: null, url })
  return number === null ? t('reviewPage.title') : t('reviewPage.chat.headline', { name: t('change.number', { number }) })
}

/**
 * The review type's registry definition.
 * @param t - forge panel copy, read on every title call.
 * @returns the definition to register.
 */
export function reviewDefinition(t: TranslateNS<typeof NS>): SidebarRightTabDefinition {
  return {
    id: REVIEW_ID,
    kind: REVIEW_KIND,
    priority: 'builtin',
    keepMounted: true,
    patterns: [`${PREFIX}**`],
    canOpen: address => parseReviewAddress(address) !== undefined,
    title: (address) => {
      const url = parseReviewAddress(address)
      return url === undefined ? address : reviewTitle(url, t)
    },
  }
}
