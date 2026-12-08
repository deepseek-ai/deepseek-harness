/** Single change request review resource addresses, titles, and type definitions. */
import { describe, expect, it } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import {
  REVIEW_ID, REVIEW_KIND, parseReviewAddress, reviewAddress, reviewDefinition, reviewTitle,
} from '../src/client/review-address.ts'
import { en, zh } from '../src/client/locales.ts'

const URL = 'https://github.com/octo/demo/pull/7'

describe('review addresses', () => {
  it('round-trips an HTTP(S) change request URL without a Session', () => {
    expect(reviewAddress(URL)).toBe(`dsh-resource://forge-review/${encodeURIComponent(URL)}`)
    expect(parseReviewAddress(reviewAddress(URL))).toBe(URL)
    expect(parseReviewAddress(reviewAddress('http://gitlab.example/group/app/-/merge_requests/3')))
      .toBe('http://gitlab.example/group/app/-/merge_requests/3')
    expect(reviewAddress(URL)).not.toContain('session')
  })

  it.each([
    'dsh-resource://file/x',
    'dsh-resource://forge-review/',
    `dsh-resource://forge-review/${encodeURIComponent(URL)}/extra`,
    'dsh-resource://forge-review/%E0%A4%A',
    `dsh-resource://forge-review/${encodeURIComponent('ftp://example.test/a')}`,
  ])('rejects %s', (address) => {
    expect(parseReviewAddress(address)).toBeUndefined()
  })

  it('names the tab by the change request number and falls back to the page name', () => {
    expect(reviewTitle(URL, makeTranslate(en))).toBe('Review #7')
    expect(reviewTitle(URL, makeTranslate(zh))).toBe('评审 #7')
    expect(reviewTitle('https://example.test/review', makeTranslate(en))).toBe('Code review')
  })
})

describe('reviewDefinition', () => {
  it('claims and titles the review addresses', () => {
    const definition = reviewDefinition(makeTranslate(en))
    expect(definition).toMatchObject({ id: REVIEW_ID, kind: REVIEW_KIND, keepMounted: true, patterns: ['dsh-resource://forge-review/**'] })
    expect(definition.canOpen?.(reviewAddress(URL))).toBe(true)
    expect(definition.title(reviewAddress(URL))).toBe('Review #7')
    expect(definition.canOpen?.('dsh-resource://forge-review/not-a-url')).toBe(false)
    expect(definition.title('dsh-resource://forge-review/not-a-url')).toBe('dsh-resource://forge-review/not-a-url')
  })
})
