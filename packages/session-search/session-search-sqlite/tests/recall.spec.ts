/**
 * Recall of substring queries through both sources: the cases PR #2451 measured
 * against `unicode61` token matching, plus CJK, numbers, hyphens, identifiers,
 * paths, compatibility forms, and the folding limits this provider keeps.
 * @module
 */
import { describe, expect, it } from 'vitest'
import { assistant, ids, jsonlStore, sessionStore, turns } from './fixtures.ts'

/** Stored text, query, and whether the query finds the text. */
const CASES: ReadonlyArray<readonly [string, string, boolean]> = [
  // Cases from PR #2451, all of which `unicode61` token matching missed.
  ['rare-needle-19739', 'edle-1973', true],
  ['مرحبا بالعالم', 'حبا بالع', true],
  ['नमस्ते दुनिया', 'मस्ते दुनि', true],
  ['你好世界', '好世界', true],
  ['pairing 👩‍💻 complete', '👩‍💻', true],
  ['user?.profile_name', 'ser?.profile_na', true],
  ['Straße', 'STRASSE', true],
  // Trigrams of a candidate that does not contain the query are rejected by verification.
  ['abc bcd', 'abcd', false],
  // CJK queries of one and two characters scan stored text instead of trigrams.
  ['会话搜索核心指标', '会', true],
  ['会话搜索核心指标', '会话', true],
  ['会话搜索核心指标', '核心指', true],
  ['会话搜索核心指标', '核指', false],
  ['カタカナの検索', 'タカ', true],
  ['세션 검색 기능', '션 검', true],
  // Numbers, versions, hyphens, and identifiers match anywhere inside a word.
  ['build 19739 finished', '973', true],
  ['released v0.2.3-alpha.4 today', '0.2.3', true],
  ['released v0.2.3-alpha.4 today', '2.3-al', true],
  ['a pre-release build', 'pre-rel', true],
  ['a pre-release build', 'prerelease', false],
  ['call session_search now', 'n_se', true],
  ['getSessionSearch()', 'sessionsearch', true],
  ['open /Users/me/.dsh/sessions/a.jsonl', '.dsh/sess', true],
  ['see https://github.com/o/r/pull/2451 please', 'pull/245', true],
  ['exit code 0x7f', '0X7F', true],
  // Compatibility forms and full case folding.
  ['the ＡＰＩ key', 'api', true],
  ['CAFÉ open', 'café', true],
  ['ΣΊΣΥΦΟΣ', 'σίσυφος', true],
  ['party 🎉 time', '🎉', true],
  ['use x?.y here', '?.', true],
  // Accents and the Turkish dotted capital are not folded away.
  ['café open', 'cafe', false],
  ['İstanbul trip', 'istanbul', false],
  ['sık', 'sik', false],
  ['sik', 'sık', false],
  ['sık', 'sık', true],
  // Terms combine with AND in any order; a quoted phrase must be contiguous.
  ['alpha beta gamma', 'gamma alpha', true],
  ['alpha beta gamma', '"gamma alpha"', false],
  ['run the\n\nbuild', '"the build"', true],
]

describe.each(['sqlite-store', 'persistence'] as const)('substring recall through the %s source', (source) => {
  it.each(CASES)('stored %j, query %j, found %s', async (text, query, found) => {
    let search
    if (source === 'sqlite-store') {
      const store = await sessionStore()
      store.session({ id: 'doc' })
      store.events('doc', [{ seq: 0, type: 'assistant/message', data: assistant(text) }])
      search = await store.mount()
    } else {
      const store = await jsonlStore()
      await store.store('doc', turns(0, text))
      search = await store.mount()
    }
    expect(await ids(search, { query })).toEqual(found ? ['doc'] : [])
    if (found) {
      const match = (await search.search({ query })).items[0]?.match
      expect(match?.highlights.length).toBeGreaterThan(0)
    }
  })
})
