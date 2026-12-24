/** Cross-Session and single-Session search over Sessions the SQLite persistence backend stores. @module */
import { describe, expect, it } from 'vitest'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionSearchStreamFrame } from '@deepseek-ai/dsh-session-search'
import { event, ids, opening, prompt, reply, sqliteStore, title, toolUse, turn } from './fixtures.ts'

describe('cross-session search', () => {
  it('finds titles, prompts, responses, thinking, and tool calls with highlighted excerpts', async () => {
    const s = await sqliteStore()
    await s.store('a', [
      ...opening(),
      title(2, 'Sqlite design review'),
      prompt(3, 'zebra prompt'),
      reply(4, 'The answer mentions pelican.', 'Thinking about walrus'),
      ...toolUse(5, 'bash', '{"command":"grep otter"}', 'output has narwhal'),
      prompt(8, 'gecko catalog', 'skill-catalog'),
    ], { cwd: '/work/a' })
    const search = await s.mount()
    expect(search.capabilities()).toMatchObject({ enabled: true, indexedFields: ['title', 'prompt', 'response', 'thinking', 'tool-call'] })

    const titled = (await search.search({ query: 'sqlite' })).items[0]
    expect(titled).toMatchObject({ sessionId: 'a', title: 'Sqlite design review', cwd: '/work/a', createdAt: 1000 })
    expect(titled?.match).toMatchObject({ field: 'title', seq: 2, snippet: 'Sqlite design review', highlights: [{ start: 0, end: 6 }] })

    const response = (await search.search({ query: 'pelican' })).items[0]
    expect(response?.match).toMatchObject({ field: 'response', seq: 4, snippet: 'The answer mentions pelican.', highlights: [{ start: 20, end: 27 }] })
    expect((await search.search({ query: 'walrus' })).items[0]?.match.field).toBe('thinking')
    expect((await search.search({ query: 'otter' })).items[0]?.match.field).toBe('tool-call')
    expect(await ids(search, { query: 'narwhal' })).toEqual([])
    expect((await search.search({ query: 'zebra' })).items[0]?.match).toMatchObject({ field: 'prompt', seq: 3, snippet: 'zebra prompt' })
    expect(await ids(search, { query: 'gecko' })).toEqual([])
    expect(await ids(search, { query: 'zebra', fields: ['response'] })).toEqual([])
    expect(await ids(search, { query: 'peli' })).toEqual(['a'])
    expect(await ids(search, { query: 'pelican', fields: ['title'] })).toEqual([])
    expect(await ids(search, { query: 'walrus', fields: ['response'] })).toEqual([])
    expect(await ids(search, { query: '!!!' })).toEqual([])
  })

  it('matches CJK substrings and phrases spanning punctuation', async () => {
    const s = await sqliteStore()
    await s.store('cjk', [...opening(), reply(2, '会话搜索核心指标 uses foo.bar now')])
    const search = await s.mount()
    const hit = (await search.search({ query: '核心' })).items[0]
    expect(hit?.match.snippet.slice(hit.match.highlights[0]?.start, hit.match.highlights[0]?.end)).toBe('核心')
    expect(await ids(search, { query: '搜' })).toEqual(['cjk'])
    expect(await ids(search, { query: '"foo.bar"' })).toEqual(['cjk'])
    expect(await ids(search, { query: 'foo.bar 指标' })).toEqual(['cjk'])
    expect(await ids(search, { query: '核指' })).toEqual([])
  })

  it('indexes reasoning and tool results only when configured', async () => {
    const s = await sqliteStore()
    await s.store('a', [...opening(), reply(2, 'visible', 'secretthought'), ...toolUse(3, 'run', '{}', 'narwhal '.repeat(10), { code: 'E_TOOL', reason: 'tool broke' })])
    const plain = await s.mount({ indexThinking: false, indexPath: ':memory:' })
    expect(plain.capabilities().indexedFields).toEqual(['title', 'prompt', 'response', 'tool-call'])
    expect(await ids(plain, { query: 'secretthought' })).toEqual([])
    const full = await s.mount({ indexToolResults: true, maxToolResultBytes: 20, indexPath: ':memory:' })
    expect(await ids(full, { query: 'narwhal' })).toEqual([])
    expect(await ids(full, { query: 'narwhal', fields: ['tool-result'] })).toEqual(['a'])
    expect(await ids(full, { query: 'broke', fields: ['tool-result'] })).toEqual([])
    const wide = await s.mount({ indexToolResults: true, maxToolResultBytes: 0, indexPath: ':memory:' })
    expect((await wide.search({ query: 'broke', fields: ['tool-result'] })).items[0]?.match.field).toBe('tool-result')
  })

  it('returns each event in every fork that inherits it, and nothing after the fork point', async () => {
    const s = await sqliteStore()
    await s.store('parent', [title(0, 'Parent plan'), ...turn(1, 'ask', 'shared lighthouse')], { cwd: '/w/p' })
    const search = await s.mount()
    expect(await ids(search, { query: 'lighthouse' })).toEqual(['parent'])
    await s.append('parent', turn(7, 'ask', 'later lighthouse'))
    await s.fork('child', 'parent', 7, turn(8, 'ask', 'child only lantern'), { cwd: '/w/p', origin: 'rewind' })
    expect((await ids(search, { query: 'lighthouse' })).sort()).toEqual(['child', 'parent'])
    const child = (await search.search({ query: 'lighthouse', origins: ['rewind'] })).items[0]
    expect(child).toMatchObject({ sessionId: 'child', title: 'Parent plan', parentSession: 'parent', match: { seq: 4 } })
    expect(await ids(search, { query: 'later' })).toEqual(['parent'])
    expect(await ids(search, { query: 'lantern' })).toEqual(['child'])
    expect(await ids(search, { query: 'plan', origins: [null] })).toEqual(['parent'])
    expect(await ids(search, { query: 'plan', parentSessions: [SessionId('parent')] })).toEqual(['child'])
    expect(await ids(search, { query: 'plan', parentSessions: [null] })).toEqual(['parent'])
  })

  it('applies workspace, archive, creation, and event filters before ranking', async () => {
    const s = await sqliteStore()
    for (const [id, cwd, createdAt] of [['x', '/w/one', 100], ['y', '/w/two', 200], ['z', '/w/two', 300]] as const) {
      await s.store(id, [...opening(), { ...title(2, `${id} compass`), time: createdAt }, { ...reply(3, 'compass bearing'), time: createdAt + 5 }], { cwd, createdAt })
    }
    // A Session without a recorded working directory matches unless the caller requires one.
    await s.store('nowhere', [...opening(), { ...reply(2, 'compass'), time: 400 }], { createdAt: 400 })
    const search = await s.mount()
    expect((await ids(search, { query: 'compass' })).sort()).toEqual(['nowhere', 'x', 'y', 'z'])
    expect((await ids(search, { query: 'compass', requireCwd: true, limit: 3 })).sort()).toEqual(['x', 'y', 'z'])
    expect((await ids(search, { query: 'compass', scope: { kind: 'workspace', paths: ['/w/two'] } })).sort()).toEqual(['y', 'z'])
    expect(await ids(search, { query: 'compass', scope: { kind: 'workspace', paths: [] } })).toEqual([])
    expect(await ids(search, { query: 'compass', scope: { kind: 'global' }, excludeSessionIds: [SessionId('x'), SessionId('y'), SessionId('nowhere')] }))
      .toEqual(['z'])
    expect(await ids(search, { query: 'compass', includeSessionIds: [SessionId('y')] })).toEqual(['y'])
    expect(await ids(search, { query: 'compass', includeSessionIds: [] })).toEqual([])
    expect(await ids(search, { query: 'compass', createdAt: { from: 150, to: 250 } })).toEqual(['y'])
    expect(await ids(search, { query: 'compass', excludeSessionIds: [SessionId('nowhere')], createdAt: { from: 150 } })).toEqual(['z', 'y'])
    expect(await ids(search, { query: 'compass', createdAt: { from: 300, to: 100 } })).toEqual([])
    expect(await ids(search, { query: 'bearing', eventTime: { from: 205, to: 205 } })).toEqual(['y'])
    expect(await ids(search, { query: 'compass', fields: ['title'], eventSeq: { from: SessionSeq(3) } })).toEqual([])
    expect(await ids(search, { query: 'compass', origins: [] })).toEqual([])
    expect(await ids(search, { query: 'compass', parentSessions: [] })).toEqual([])
    expect(await ids(search, { query: 'compass', fields: ['tool-result'] })).toEqual([])
  })

  it('streams ranked batches, stops at the limit, and reports more matches', async () => {
    const s = await sqliteStore()
    for (let index = 0; index < 5; index += 1) {
      await s.store(`s${index}`, [...opening(), reply(2, `beacon ${'beacon '.repeat(index)}`)])
    }
    const search = await s.mount({ candidateWindow: 1 })
    const frames: SessionSearchStreamFrame[] = []
    for await (const frame of search.stream({ query: 'beacon', limit: 3 })) frames.push(frame)
    expect(frames.map(frame => frame.type)).toEqual(['matches', 'done'])
    expect(frames.at(-1)).toEqual({ type: 'done', hasMore: true, complete: true })
    // Terms shorter than three code points have no postings; each scan window sends its new Sessions.
    const short: SessionSearchStreamFrame[] = []
    for await (const frame of search.stream({ query: 'be', limit: 3 })) short.push(frame)
    expect(short.filter(frame => frame.type === 'matches')).toHaveLength(3)
    expect(short.at(-1)).toEqual({ type: 'done', hasMore: true, complete: true })
    // A filter no Session can pass ends the stream at once.
    const none: SessionSearchStreamFrame[] = []
    for await (const frame of search.stream({ query: 'beacon', origins: [] })) none.push(frame)
    expect(none).toEqual([{ type: 'done', hasMore: false, complete: true }])
    // Every window scans newest first, and these texts share one event time, so the scan reaches them in
    // reverse insertion order.
    const exhausted = await search.search({ query: 'be', limit: 5 })
    expect(exhausted.items.map(hit => hit.sessionId)).toEqual(['s0', 's1', 's2', 's3', 's4'])
    expect(exhausted.hasMore).toBe(false)
    // More occurrences rank higher, and a text that is exactly the term ranks above one more occurrence.
    const all = await search.search({ query: 'beacon', limit: 5 })
    expect(all.items.map(hit => hit.sessionId)).toEqual(['s4', 's3', 's2', 's0', 's1'])
    expect(all.hasMore).toBe(false)
    // The depth bound ends verification; Sessions it never reached are not reported as further matches.
    const capped = await s.mount({ candidateWindow: 1, candidateLimit: 2, candidateDepth: 2, indexPath: ':memory:' })
    expect(await capped.search({ query: 'beacon' })).toMatchObject({ items: [{}, {}], hasMore: false })
    expect(await capped.search({ query: 'be' })).toMatchObject({ items: [{}, {}], hasMore: false })
  })

  it('keeps the emitted excerpt when a later scan window finds a stronger match in the same Session', async () => {
    const s = await sqliteStore()
    await s.store('a', [...opening(), reply(2, 'x'), reply(3, 'contextual')])
    const search = await s.mount({ candidateWindow: 1 })
    expect(await search.search({ query: 'x' })).toMatchObject({
      items: [{ sessionId: 'a', match: { seq: 3, snippet: 'contextual' } }], complete: true, hasMore: false,
    })
    const within = await search.searchSession({ sessionId: SessionId('a'), query: 'x' })
    expect(within.items.map(match => match.seq)).toEqual([2, 3])
  })

  it('reads older candidates while no more Sessions than the limit matched', async () => {
    const s = await sqliteStore()
    // One match sits below many newer texts that hold the trigrams of the query but not the query itself.
    await s.store('match', [...opening(), { ...reply(2, 'rope ladder'), time: 1 }], { createdAt: 1 })
    for (let index = 0; index < 6; index += 1) {
      await s.store(`decoy${index}`, [...opening(), { ...reply(2, 'rope lad, an adder'), time: 10 + index }], { createdAt: 10 + index })
    }
    const search = await s.mount({ candidateLimit: 2, candidateDepth: 100 })
    expect(await search.search({ query: '"rope ladder"' })).toMatchObject({ items: [{ sessionId: 'match' }], hasMore: false })
    // Verification stops once a Session beyond the limit matched, and reports it.
    expect(await search.search({ query: 'adder', limit: 1 })).toMatchObject({ items: [{}], hasMore: true })
    // The depth bound stops a search that has not filled its limit.
    const shallow = await s.mount({ candidateLimit: 2, candidateDepth: 4, indexPath: ':memory:' })
    expect(await shallow.search({ query: '"rope ladder"' })).toEqual({ items: [], hasMore: false, complete: true })
  })

  it('interleaves title and event matches by score and counts each Session once', async () => {
    const s = await sqliteStore()
    await s.store('t', [...opening(), title(2, 'orchid'), reply(3, 'orchid notes'), ...toolUse(4, 'read', 'orchid.md')])
    await s.store('e', [...opening(), reply(2, `orchid ${'filler '.repeat(50)}`)])
    const search = await s.mount({ candidateWindow: 1 })
    const ranked = await search.search({ query: 'orchid' })
    expect(ranked.items.map(hit => hit.sessionId)).toEqual(['t', 'e'])
    expect(ranked.items[0]?.match.field).toBe('title')
    const excerpts = await search.search({ query: 'orchid' }, { preferContentExcerpt: true })
    expect(excerpts.items.map(hit => hit.sessionId)).toEqual(['t', 'e'])
    expect(excerpts.items[0]?.match).toMatchObject({ field: 'response', snippet: 'orchid notes' })
    const titleLast = await s.mount({ weights: { title: 0 }, indexPath: ':memory:' })
    expect((await titleLast.search({ query: 'orchid', fields: ['title'] })).items.map(hit => hit.sessionId)).toEqual(['t'])
  })

  it('ranks weak titles after event matches and stops at the limit inside a window', async () => {
    const s = await sqliteStore()
    await s.store('both', [...opening(), title(2, 'quasar'), reply(3, 'quasar quasar')])
    await s.store('titled', [title(0, 'quasar')])
    await s.store('body', [...opening(), reply(2, `quasar ${'pad '.repeat(30)}`)])
    const weak = await s.mount({ weights: { title: 0 } })
    const ranked = await weak.search({ query: 'quasar' })
    expect(ranked.items.map(hit => hit.sessionId)).toEqual(['both', 'body', 'titled'])
    expect(ranked.items[0]?.match.field).toBe('response')
    const strong = await s.mount({ indexPath: ':memory:' })
    const first = await strong.search({ query: 'quasar', limit: 1 })
    expect(first.items.map(hit => hit.match.field)).toEqual(['title'])
    expect(first.hasMore).toBe(true)
  })

  it('breaks score ties by recency and reports more Sessions found in one short-query window', async () => {
    const s = await sqliteStore()
    for (const id of ['u', 'v']) await s.store(id, [...opening(), reply(2, 'ok go'), reply(3, 'ok go')])
    const search = await s.mount()
    const first = await search.search({ query: 'ok', limit: 1 })
    // Equal scores rank the later match first; equal Sessions rank in the order the build indexed them.
    expect(first).toMatchObject({ items: [{ sessionId: 'v', match: { seq: 3 } }], hasMore: true })
    expect((await search.search({ query: 'ok go', limit: 1 })).items[0]?.match.seq).toBe(3)
  })

  it('follows appended events and keeps only the latest title searchable', async () => {
    const s = await sqliteStore()
    await s.store('a', [title(0, 'first heading')])
    const search = await s.mount()
    expect(await ids(search, { query: 'first' })).toEqual(['a'])
    await s.append('a', [title(1, 'second heading'), title(2, '   '), event(3, 'turn/start', { turn: 1 }), event(4, 'step/start', { turn: 1, step: 1 }), reply(5, '  '), ...toolUse(6, 'noop', ' ', ' ')])
    expect(await ids(search, { query: 'first' })).toEqual([])
    expect((await search.search({ query: 'second' })).items[0]?.title).toBe('second heading')
  })
})

describe('single-session search', () => {
  it('ranks matches inside one Session and bounds them', async () => {
    const s = await sqliteStore()
    await s.store('a', [...opening(), title(2, 'harbor log'), reply(3, 'harbor one'), reply(4, 'harbor two'), ...toolUse(5, 'grep', 'harbor')], { cwd: '/w' })
    await s.store('b', [...opening(), reply(2, 'harbor elsewhere')])
    const search = await s.mount()
    const all = await search.searchSession({ sessionId: SessionId('a'), query: 'harbor' })
    expect(all).toMatchObject({ sessionId: 'a', cwd: '/w', hasMore: false })
    expect(all).not.toHaveProperty('title')
    expect(all.items.map(hit => hit.seq).sort()).toEqual([2, 3, 4, 6])
    const bounded = await search.searchSession({
      sessionId: SessionId('a'), query: 'harbor', limit: 2, seq: { from: SessionSeq(3), to: SessionSeq(6) }, time: { to: 60 },
    })
    expect(bounded.items).toHaveLength(2)
    expect(bounded.hasMore).toBe(true)
    expect((await search.searchSession({ sessionId: SessionId('a'), query: 'harbor', fields: ['tool-call'] })).items.map(hit => hit.field)).toEqual(['tool-call'])
    expect((await search.searchSession({ sessionId: SessionId('b'), query: 'harbor', fields: ['title'] })).items).toEqual([])
    expect((await search.searchSession({ sessionId: SessionId('b'), query: '...' })).items).toEqual([])
    expect((await search.searchSession({ sessionId: SessionId('b'), query: '""' })).items).toEqual([])
    expect((await search.searchSession({ sessionId: SessionId('b'), query: 'harbor', fields: ['tool-result'] })).items).toEqual([])
    expect((await search.searchSession({ sessionId: SessionId('a'), query: 'ha' })).items.map(hit => hit.seq).sort()).toEqual([2, 3, 4, 6])
    await expect(search.searchSession({ sessionId: SessionId('missing'), query: 'harbor' }))
      .rejects.toMatchObject({ code: 'SESSION_SEARCH_SESSION_NOT_FOUND' })
  })
})
