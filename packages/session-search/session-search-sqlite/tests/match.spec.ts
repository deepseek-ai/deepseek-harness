/** Folding, query terms, verification, scoring, and excerpts. @module */
import { describe, expect, it } from 'vitest'
import { buildExcerpt, compileQuery, matchScore, matchText, type QueryTerm } from '../src/match.ts'
import { cjkGrams, cleanText, codePointLength, decodeStoredText, encodeStoredText, isCjk, TextFolder } from '../src/text.ts'

const folder = new TextFolder()
const foldText = (text: string): string => folder.foldText(text)
const compile = (query: string) => compileQuery(query, folder)
const terms = (query: string): readonly QueryTerm[] => (compile(query) as { terms: readonly QueryTerm[] }).terms
const hit = (text: string, query: string) => matchText(cleanText(text), terms(query), folder)
const excerpt = (text: string, query: string, maxChars: number) => buildExcerpt(text, terms(query), maxChars, folder)

describe('folding', () => {
  it('folds case, compatibility forms, and every spelling of sharp s the same way', () => {
    expect(foldText('Straße ẞ STRASSE')).toBe('strasse ss strasse')
    expect(foldText('ΣΊΣΥΦΟΣ')).toBe('σίσυφοσ')
    expect(foldText('ＡＰＩ ① ﬁle')).toBe('api 1 file')
    expect(foldText('İ')).toBe('i\u0307')
    expect(foldText('sık SIK')).toBe('sık sik')
    expect(foldText('Ꭰꭰ')).toBe('ᎠᎠ')
    expect(foldText('Hello 你好')).toBe('hello 你好')
    expect(foldText('')).toBe('')
  })

  it('folds astral code points and keeps unpaired surrogates', () => {
    expect(foldText('𝒜😀b')).toBe('a😀b')
    expect(foldText('é\uD800')).toBe('é\uD800')
    expect(foldText('é\uD800x')).toBe('é\uD800x')
  })

  it('reports text whose fold differs from its native lowercase', () => {
    expect(folder.foldsBeyondLowercase('Plain ASCII')).toBe(false)
    expect(folder.foldsBeyondLowercase('你好 Café')).toBe(false)
    expect(folder.foldsBeyondLowercase('Straße')).toBe(true)
    expect(folder.foldsBeyondLowercase('ΟΔΟΣ')).toBe(true)
    expect(folder.foldsBeyondLowercase('é😀')).toBe(true)
  })

  it('indexes CJK runs as bigrams plus the last character', () => {
    expect(cjkGrams('ab 会话搜索 x 好')).toBe('会话 话搜 搜索 索 好')
    expect(cjkGrams('no cjk')).toBe('')
    expect(isCjk('会话')).toBe(true)
    expect(isCjk('会a')).toBe(false)
  })

  it('compresses long stored text', () => {
    expect(encodeStoredText('short', 2048)).toBe('short')
    expect(encodeStoredText('é'.repeat(700), 2048)).toBe('é'.repeat(700))
    const repetitive = 'abc '.repeat(1000)
    expect(encodeStoredText(repetitive, 0)).toBe(repetitive)
    const packed = encodeStoredText(repetitive, 2048)
    expect(packed).toBeInstanceOf(Uint8Array)
    expect(decodeStoredText(packed)).toBe(repetitive)
  })

  it('maps every folded unit back to the code point it came from', () => {
    const { folded, starts, ends } = folder.foldWithOffsets('aß😀')
    expect(folded).toBe('ass😀')
    expect(starts).toEqual([0, 1, 1, 2, 2, 4])
    expect(ends).toEqual([1, 2, 2, 4, 4, 4])
  })

  it('stores NFC text with whitespace runs collapsed', () => {
    expect(cleanText('  e\u0301t\u00e9\n\n\tdone\0x  ')).toBe('\u00e9t\u00e9 done x')
    expect(codePointLength('a😀')).toBe(2)
  })
})

describe('query terms', () => {
  it('splits on whitespace, keeps quoted spans whole, and closes an unclosed quote at the end', () => {
    expect(compile('   ')).toBeUndefined()
    expect(compile('""')).toBeUndefined()
    expect(compile('Foo foo "exact  one" "open phrase')?.terms.map(term => term.folded)).toEqual(['foo', 'exact one', 'open phrase'])
    expect(compile('会话 ab')).toEqual({ terms: [{ folded: '会话', length: 2 }, { folded: 'ab', length: 2 }], trigrams: undefined })
    expect(compile('a "b"c')?.trigrams).toBeUndefined()
  })

  it('ANDs quoted trigrams of long terms and samples at most 24 of them', () => {
    expect(compile('edle-1973')?.trigrams).toBe('"edl" AND "dle" AND "le-" AND "e-1" AND "-19" AND "197" AND "973"')
    expect(compile('say "q""x"')?.trigrams).toBe('"say"')
    expect(compile('a"""b')?.trigrams).toBe('"a""""" AND """""""" AND """""b"')
    const long = compile('abcdefghijklmnopqrstuvwxyz0123456789')?.trigrams as string
    const grams = long.split(' AND ')
    expect(grams.length).toBeLessThanOrEqual(25)
    expect(grams[0]).toBe('"abc"')
    expect(grams.at(-1)).toBe('"789"')
  })
})

describe('verification and scoring', () => {
  it('requires every term as a folded substring', () => {
    expect(hit('rare-needle-19739', 'edle-1973')).toBeDefined()
    expect(hit('Straße', 'STRASSE')).toBeDefined()
    expect(hit('abc', 'abcd')).toBeUndefined()
    expect(hit('alpha beta', 'alpha gamma')).toBeUndefined()
  })

  it('counts occurrences and classifies word boundaries per term', () => {
    expect(hit('latest contest test', 'test')).toMatchObject({ hits: 3, words: [2], whole: false })
    expect(hit('latest', 'test')).toMatchObject({ hits: 1, words: [0] })
    expect(hit('testing', 'test')).toMatchObject({ words: [1] })
    expect(hit('test', 'test')).toMatchObject({ whole: true, words: [2] })
    expect(hit('a.b', '.')).toMatchObject({ words: [2] })
    expect(hit('x😀y', '😀')).toMatchObject({ words: [2] })
    expect(hit('😀b c', 'b')).toMatchObject({ words: [2] })
    expect(hit('𝒜b', 'b')).toMatchObject({ words: [0] })
    expect(hit('你好世界', '好世')).toMatchObject({ words: [0] })
    // One term opening a word does not credit another term found only inside a word.
    expect(hit('missingDescription', 'missing script')).toMatchObject({ words: [1, 0] })
    expect(hit('Missing Script', 'missing script')).toMatchObject({ whole: true, words: [2, 2] })
  })

  it('measures the longest in-order run of adjacent terms and the shortest stretch holding every term', () => {
    // Terms joined by up to three non-word units form a run; a word between them, or reversed order, breaks it.
    expect(hit('ERR_NO_SCRIPT  Missing script: dev', 'missing script: dev')).toMatchObject({ run: 17, span: 19, query: 17 })
    expect(hit('script then missing', 'missing script')).toMatchObject({ run: 7, span: 19 })
    expect(hit('missing the script', 'missing script')).toMatchObject({ run: 7, span: 18 })
    expect(hit('missing - script', 'missing script')).toMatchObject({ run: 13 })
    expect(hit('missing ---- script', 'missing script')).toMatchObject({ run: 7 })
    // A repeated term keeps the window open until its last copy leaves; every occurrence counts past the tracked ones.
    expect(hit('alpha alpha beta', 'alpha beta')).toMatchObject({ hits: 3, run: 9, span: 10 })
    expect(hit('beta alpha alpha', 'alpha beta')).toMatchObject({ span: 10 })
    expect(hit('alpha alpha x beta', 'alpha beta')).toMatchObject({ run: 5, span: 12 })
    expect(hit('alpha x beta alpha x x beta', 'alpha beta')).toMatchObject({ span: 10 })
    expect(hit('x '.repeat(300), 'x')).toMatchObject({ hits: 300, span: 1 })
    // A single term is its own run.
    expect(hit('a needle b', 'needle')).toMatchObject({ run: 6, span: 6, query: 6 })
  })

  it('describes text with a code point that folds beyond its lowercase on the full fold', () => {
    // The native lowercase keeps `ß`, so it would count one occurrence where the excerpt highlights two.
    expect(hit('strasse Straße', 'strasse')).toMatchObject({ hits: 2, length: 'strasse strasse'.length })
    expect(excerpt('strasse Straße', 'strasse', 40).highlights).toHaveLength(2)
  })

  it('ranks whole matches, whole words, more occurrences, and shorter texts higher', () => {
    const score = (text: string, query: string) => matchScore(hit(text, query) as NonNullable<ReturnType<typeof hit>>)
    expect(score('test', 'test')).toBeGreaterThan(score('test run', 'test'))
    expect(score('a test b', 'test')).toBeGreaterThan(score('a latest b', 'test'))
    expect(score('test test', 'test')).toBeGreaterThan(score('test word', 'test'))
    expect(score('test', 'test')).toBeGreaterThan(score(`test ${'x'.repeat(5000)}`, 'test'))
    expect(score('missing script', 'missing script')).toBeGreaterThan(score('missing the script', 'missing script'))
    expect(score('missing the script', 'missing script')).toBeGreaterThan(score(`missing ${'x '.repeat(200)}script`, 'missing script'))
    expect(score('the missing script', 'missing script')).toBeGreaterThan(score('missingDescription', 'missing script'))
  })
})

describe('excerpts', () => {
  it('highlights every occurrence in stored-text offsets', () => {
    expect(excerpt('', 'a', 20)).toEqual({ snippet: '', highlights: [] })
    expect(excerpt('Straße und Strasse', 'strasse', 40))
      .toEqual({ snippet: 'Straße und Strasse', highlights: [{ start: 0, end: 6 }, { start: 11, end: 18 }] })
    expect(excerpt('İstanbul', 'i̇st', 40)).toEqual({ snippet: 'İstanbul', highlights: [{ start: 0, end: 3 }] })
    expect(excerpt('abc', 'zz', 20)).toEqual({ snippet: 'abc', highlights: [] })
    // Overlapping and touching occurrences merge into one mark.
    expect(excerpt('abcd xyz', 'ab bc abc cd xy z', 40).highlights).toEqual([{ start: 0, end: 4 }, { start: 5, end: 8 }])
  })

  it('centers on the longest run of adjacent terms, not an earlier stray occurrence', () => {
    const text = `run dev here ${'z '.repeat(60)}error: missing script dev ${'w '.repeat(60)}`
    const { snippet, highlights } = excerpt(text, 'missing script dev', 40)
    expect(snippet).toContain('missing script dev')
    expect(highlights.map(span => snippet.slice(span.start, span.end))).toEqual(['missing', 'script', 'dev'])
    // Without a run, the shortest stretch holding every term leads the excerpt.
    const scattered = excerpt(`alpha ${'q '.repeat(60)}beta x alpha ${'r '.repeat(60)}`, 'alpha beta', 30)
    expect(scattered.snippet).toContain('beta x alpha')
  })

  it('bounds long text around the first match, counting ellipses', () => {
    const long = `${'x '.repeat(40)}needle ${'y '.repeat(40)}`
    const middle = excerpt(long, 'needle', 30)
    expect(Array.from(middle.snippet)).toHaveLength(30)
    expect(middle.snippet.startsWith('…') && middle.snippet.endsWith('…')).toBe(true)
    const span = middle.highlights[0] as { start: number; end: number }
    expect(middle.snippet.slice(span.start, span.end)).toBe('needle')
    const tail = excerpt(`${'z '.repeat(40)}end`, 'end', 12)
    expect(tail.snippet.startsWith('…') && tail.snippet.endsWith('end')).toBe(true)
    expect(Array.from(tail.snippet)).toHaveLength(12)
    const head = excerpt(`😀needle ${'w '.repeat(30)}`, 'needle', 10)
    expect(head.snippet).toBe('😀needle w…')
    expect(head.highlights).toEqual([{ start: 2, end: 8 }])
    expect(excerpt('a'.repeat(50), 'zz', 10).snippet).toBe(`${'a'.repeat(9)}…`)
  })
})
