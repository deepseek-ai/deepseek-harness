/** SQLite session search over a real SQLite Session store attached read-only. @module */
import { describe, expect, it } from 'vitest'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionSearchStreamFrame } from '@deepseek-ai/dsh-session-search'
import { assistant, ids, sessionStore, toolCall, toolResult } from './fixtures.ts'

describe('cross-session search', () => {
  it('finds titles, prompts, responses, thinking, and tool calls with highlighted excerpts', async () => {
    const store = await sessionStore()
    store.session({ id: 'a', cwd: '/work/a' })
    store.events('a', [
      { seq: 0, type: 'session/title', data: { title: 'Sqlite design review' } },
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'zebra prompt' }, { type: 'image' }], source: { kind: 'user' } } },
      { seq: 5, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'gecko catalog' }], source: { kind: 'skill-catalog', form: 'catalog' } } },
      { seq: 2, type: 'assistant/message', data: assistant('The answer mentions pelican.', 'Thinking about walrus'), zstd: true },
      { seq: 3, type: 'tool/call', data: toolCall('bash', '{"command":"grep otter"}') },
      { seq: 4, type: 'tool/result', data: toolResult('output has narwhal') },
    ])
    const search = await store.mount()
    expect(search.capabilities()).toMatchObject({ enabled: true, indexedFields: ['title', 'prompt', 'response', 'thinking', 'tool-call'] })

    const title = (await search.search({ query: 'sqlite' })).items[0]
    expect(title).toMatchObject({ sessionId: 'a', title: 'Sqlite design review', cwd: '/work/a', createdAt: 1000 })
    expect(title?.match).toMatchObject({ field: 'title', seq: 0, snippet: 'Sqlite design review', highlights: [{ start: 0, end: 6 }] })

    const response = (await search.search({ query: 'pelican' })).items[0]
    expect(response?.match).toMatchObject({ field: 'response', seq: 2, snippet: 'The answer mentions pelican.', highlights: [{ start: 20, end: 27 }] })
    expect((await search.search({ query: 'walrus' })).items[0]?.match.field).toBe('thinking')
    expect((await search.search({ query: 'otter' })).items[0]?.match.field).toBe('tool-call')
    expect(await ids(search, { query: 'narwhal' })).toEqual([])
    expect((await search.search({ query: 'zebra' })).items[0]?.match).toMatchObject({ field: 'prompt', seq: 1, snippet: 'zebra prompt' })
    expect(await ids(search, { query: 'gecko' })).toEqual([])
    expect(await ids(search, { query: 'zebra', fields: ['response'] })).toEqual([])
    expect(await ids(search, { query: 'peli' })).toEqual(['a'])
    expect(await ids(search, { query: 'pelican', fields: ['title'] })).toEqual([])
    expect(await ids(search, { query: 'walrus', fields: ['response'] })).toEqual([])
    expect(await ids(search, { query: '!!!' })).toEqual([])
  })

  it('matches CJK substrings and phrases spanning punctuation', async () => {
    const store = await sessionStore()
    store.session({ id: 'cjk' })
    store.events('cjk', [{ seq: 0, type: 'assistant/message', data: assistant('会话搜索核心指标 uses foo.bar now') }])
    const search = await store.mount()
    const hit = (await search.search({ query: '核心' })).items[0]
    expect(hit?.match.snippet.slice(hit.match.highlights[0]?.start, hit.match.highlights[0]?.end)).toBe('核心')
    expect(await ids(search, { query: '搜' })).toEqual(['cjk'])
    expect(await ids(search, { query: '"foo.bar"' })).toEqual(['cjk'])
    expect(await ids(search, { query: 'foo.bar 指标' })).toEqual(['cjk'])
    expect(await ids(search, { query: '核指' })).toEqual([])
  })

  it('indexes reasoning and tool results only when configured', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [
      { seq: 0, type: 'assistant/message', data: assistant('visible', 'secretthought') },
      { seq: 1, type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'narwhal '.repeat(10) }] }, error: { code: 'E_TOOL', reason: 'tool broke' } } },
    ])
    const plain = await store.mount({ indexThinking: false, indexPath: ':memory:' })
    expect(plain.capabilities().indexedFields).toEqual(['title', 'prompt', 'response', 'tool-call'])
    expect(await ids(plain, { query: 'secretthought' })).toEqual([])
    const full = await store.mount({ indexToolResults: true, maxToolResultBytes: 20, indexPath: ':memory:' })
    expect(await ids(full, { query: 'narwhal' })).toEqual([])
    expect(await ids(full, { query: 'narwhal', fields: ['tool-result'] })).toEqual(['a'])
    expect(await ids(full, { query: 'broke', fields: ['tool-result'] })).toEqual([])
    const wide = await store.mount({ indexToolResults: true, maxToolResultBytes: 0, indexPath: ':memory:' })
    expect((await wide.search({ query: 'broke', fields: ['tool-result'] })).items[0]?.match.field).toBe('tool-result')
  })

  it('returns each event in every fork that inherits it, and nothing after the fork point', async () => {
    const store = await sessionStore()
    store.session({ id: 'parent', cwd: '/w/p' })
    store.events('parent', [
      { seq: 0, type: 'session/title', data: { title: 'Parent plan' } },
      { seq: 1, type: 'assistant/message', data: assistant('shared lighthouse') },
    ])
    const search = await store.mount()
    expect(await ids(search, { query: 'lighthouse' })).toEqual(['parent'])
    store.events('parent', [{ seq: 2, type: 'assistant/message', data: assistant('later lighthouse') }])
    store.session({ id: 'child', cwd: '/w/p', forkOf: { session: 'parent', baseSeq: 2 }, parent: 'parent', origin: 'rewind' })
    store.events('child', [{ seq: 2, type: 'assistant/message', data: assistant('child only lantern') }])
    expect((await ids(search, { query: 'lighthouse' })).sort()).toEqual(['child', 'parent'])
    const child = (await search.search({ query: 'lighthouse', origins: ['rewind'] })).items[0]
    expect(child).toMatchObject({ sessionId: 'child', title: 'Parent plan', parentSession: 'parent', match: { seq: 1 } })
    expect(await ids(search, { query: 'later' })).toEqual(['parent'])
    expect(await ids(search, { query: 'lantern' })).toEqual(['child'])
    expect(await ids(search, { query: 'plan', origins: [null] })).toEqual(['parent'])
    expect(await ids(search, { query: 'plan', parentSessions: [SessionId('parent')] })).toEqual(['child'])
    expect(await ids(search, { query: 'plan', parentSessions: [null] })).toEqual(['parent'])
  })

  it('applies workspace, archive, creation, and event filters before ranking', async () => {
    const store = await sessionStore()
    for (const [id, cwd, createdAt] of [['x', '/w/one', 100], ['y', '/w/two', 200], ['z', '/w/two', 300]] as const) {
      store.session({ id, cwd, createdAt })
      store.events(id, [
        { seq: 0, type: 'session/title', data: { title: `${id} compass` }, time: createdAt },
        { seq: 5, type: 'assistant/message', data: assistant('compass bearing'), time: createdAt + 5 },
      ])
    }
    // A Session without a recorded working directory matches unless the caller requires one.
    store.session({ id: 'nowhere', createdAt: 400 })
    store.events('nowhere', [{ seq: 0, type: 'assistant/message', data: assistant('compass'), time: 400 }])
    const search = await store.mount()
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
    expect(await ids(search, { query: 'compass', fields: ['title'], eventSeq: { from: SessionSeq(1) } })).toEqual([])
    expect(await ids(search, { query: 'compass', origins: [] })).toEqual([])
    expect(await ids(search, { query: 'compass', parentSessions: [] })).toEqual([])
    expect(await ids(search, { query: 'compass', fields: ['tool-result'] })).toEqual([])
  })

  it('streams ranked batches, stops at the limit, and reports more matches', async () => {
    const store = await sessionStore()
    for (let index = 0; index < 5; index += 1) {
      store.session({ id: `s${index}` })
      store.events(`s${index}`, [{ seq: 0, type: 'assistant/message', data: assistant(`beacon ${'beacon '.repeat(index)}`) }])
    }
    const search = await store.mount({ candidateWindow: 1 })
    const frames: SessionSearchStreamFrame[] = []
    for await (const frame of search.stream({ query: 'beacon', limit: 3 })) frames.push(frame)
    expect(frames.map(frame => frame.type)).toEqual(['matches', 'done'])
    expect(frames.at(-1)).toEqual({ type: 'done', hasMore: true, complete: true })
    // Terms shorter than three code points have no postings; each scan window sends its new Sessions.
    const short: SessionSearchStreamFrame[] = []
    for await (const frame of search.stream({ query: 'be', limit: 3 })) short.push(frame)
    expect(short.filter(frame => frame.type === 'matches')).toHaveLength(3)
    expect(short.at(-1)).toEqual({ type: 'done', hasMore: true, complete: true })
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
    const capped = await store.mount({ candidateWindow: 1, candidateLimit: 2, candidateDepth: 2, indexPath: ':memory:' })
    expect(await capped.search({ query: 'beacon' })).toMatchObject({ items: [{}, {}], hasMore: false })
    expect(await capped.search({ query: 'be' })).toMatchObject({ items: [{}, {}], hasMore: false })
  })

  it('keeps the emitted excerpt when a later scan window finds a stronger match in the same Session', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [
      { seq: 0, type: 'assistant/message', data: assistant('x') },
      { seq: 1, type: 'assistant/message', data: assistant('contextual') },
    ])
    const search = await store.mount({ candidateWindow: 1 })
    expect(await search.search({ query: 'x' })).toMatchObject({
      items: [{ sessionId: 'a', match: { seq: 1, snippet: 'contextual' } }], complete: true, hasMore: false,
    })
    const within = await search.searchSession({ sessionId: SessionId('a'), query: 'x' })
    expect(within.items.map(match => match.seq)).toEqual([0, 1])
  })

  it('reads older candidates while no more Sessions than the limit matched', async () => {
    const store = await sessionStore()
    // One match sits below many newer texts that hold the trigrams of the query but not the query itself.
    store.session({ id: 'match', createdAt: 1 })
    store.events('match', [{ seq: 0, time: 1, type: 'assistant/message', data: assistant('rope ladder') }])
    for (let index = 0; index < 6; index += 1) {
      store.session({ id: `decoy${index}`, createdAt: 10 + index })
      store.events(`decoy${index}`, [{ seq: 0, time: 10 + index, type: 'assistant/message', data: assistant('rope lad, an adder') }])
    }
    const search = await store.mount({ candidateLimit: 2, candidateDepth: 100 })
    expect(await search.search({ query: '"rope ladder"' })).toMatchObject({ items: [{ sessionId: 'match' }], hasMore: false })
    // Verification stops once a Session beyond the limit matched, and reports it.
    expect(await search.search({ query: 'adder', limit: 1 })).toMatchObject({ items: [{}], hasMore: true })
    // The depth bound stops a search that has not filled its limit.
    const shallow = await store.mount({ candidateLimit: 2, candidateDepth: 4, indexPath: ':memory:' })
    expect(await shallow.search({ query: '"rope ladder"' })).toEqual({ items: [], hasMore: false, complete: true })
  })

  it('interleaves title and event matches by score and counts each Session once', async () => {
    const store = await sessionStore()
    store.session({ id: 't' })
    store.events('t', [
      { seq: 0, type: 'session/title', data: { title: 'orchid' } },
      { seq: 1, type: 'assistant/message', data: assistant('orchid notes') },
      { seq: 2, type: 'tool/call', data: toolCall('read', 'orchid.md') },
    ])
    store.session({ id: 'e' })
    store.events('e', [{ seq: 0, type: 'assistant/message', data: assistant(`orchid ${'filler '.repeat(50)}`) }])
    const search = await store.mount({ candidateWindow: 1 })
    const result = await search.search({ query: 'orchid' })
    expect(result.items.map(hit => hit.sessionId)).toEqual(['t', 'e'])
    expect(result.items[0]?.match.field).toBe('title')
    const excerpts = await search.search({ query: 'orchid' }, { preferContentExcerpt: true })
    expect(excerpts.items.map(hit => hit.sessionId)).toEqual(['t', 'e'])
    expect(excerpts.items[0]?.match).toMatchObject({ field: 'response', snippet: 'orchid notes' })
    const titleLast = await store.mount({ weights: { title: 0 }, indexPath: ':memory:' })
    expect((await titleLast.search({ query: 'orchid', fields: ['title'] })).items.map(hit => hit.sessionId)).toEqual(['t'])
  })

  it('ranks weak titles after event matches and stops at the limit inside a window', async () => {
    const store = await sessionStore()
    store.session({ id: 'both' })
    store.events('both', [
      { seq: 0, type: 'session/title', data: { title: 'quasar' } },
      { seq: 1, type: 'assistant/message', data: assistant('quasar quasar') },
    ])
    store.session({ id: 'titled' })
    store.events('titled', [{ seq: 0, type: 'session/title', data: { title: 'quasar' } }])
    store.session({ id: 'body' })
    store.events('body', [{ seq: 0, type: 'assistant/message', data: assistant(`quasar ${'pad '.repeat(30)}`) }])
    const weak = await store.mount({ weights: { title: 0 } })
    const ranked = await weak.search({ query: 'quasar' })
    expect(ranked.items.map(hit => hit.sessionId)).toEqual(['both', 'body', 'titled'])
    expect(ranked.items[0]?.match.field).toBe('response')
    const strong = await store.mount({ indexPath: ':memory:' })
    const first = await strong.search({ query: 'quasar', limit: 1 })
    expect(first.items.map(hit => hit.match.field)).toEqual(['title'])
    expect(first.hasMore).toBe(true)
  })

  it('breaks score ties by recency and reports more Sessions found in one short-query window', async () => {
    const store = await sessionStore()
    for (const id of ['u', 'v']) {
      store.session({ id })
      store.events(id, [
        { seq: 0, type: 'assistant/message', data: assistant('ok go') },
        { seq: 1, type: 'assistant/message', data: assistant('ok go') },
      ])
    }
    const search = await store.mount()
    const first = await search.search({ query: 'ok', limit: 1 })
    // Equal scores rank the later match first; equal Sessions rank by storage order.
    expect(first).toMatchObject({ items: [{ sessionId: 'u', match: { seq: 1 } }], hasMore: true })
    expect((await search.search({ query: 'ok go', limit: 1 })).items[0]?.match.seq).toBe(1)
  })

  it('follows appended events and keeps only the latest title searchable', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [{ seq: 0, type: 'session/title', data: { title: 'first heading' } }])
    const search = await store.mount()
    expect(await ids(search, { query: 'first' })).toEqual(['a'])
    store.events('a', [
      { seq: 1, type: 'session/title', data: { title: 'second heading' } },
      { seq: 2, type: 'session/title', data: { title: '   ' } },
      { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '  ' }, { type: 'image' }, 7] } } },
      { seq: 4, type: 'assistant/message', data: 'not an object' },
      { seq: 5, type: 'tool/call', data: { name: '', arguments: '' } },
      { seq: 6, type: 'tool/result', data: { message: { content: [] } } },
    ])
    expect(await ids(search, { query: 'first' })).toEqual([])
    expect((await search.search({ query: 'second' })).items[0]?.title).toBe('second heading')
  })
})

describe('single-session search', () => {
  it('ranks matches inside one Session and bounds them', async () => {
    const store = await sessionStore()
    store.session({ id: 'a', cwd: '/w' })
    store.events('a', [
      { seq: 0, type: 'session/title', data: { title: 'harbor log' } },
      { seq: 1, type: 'assistant/message', data: assistant('harbor one') },
      { seq: 2, type: 'assistant/message', data: assistant('harbor two') },
      { seq: 3, type: 'tool/call', data: toolCall('grep', 'harbor') },
    ])
    store.session({ id: 'b' })
    store.events('b', [{ seq: 0, type: 'assistant/message', data: assistant('harbor elsewhere') }])
    const search = await store.mount()
    const all = await search.searchSession({ sessionId: SessionId('a'), query: 'harbor' })
    expect(all).toMatchObject({ sessionId: 'a', cwd: '/w', hasMore: false })
    expect(all).not.toHaveProperty('title')
    expect(all.items.map(hit => hit.seq).sort()).toEqual([0, 1, 2, 3])
    const bounded = await search.searchSession({
      sessionId: SessionId('a'), query: 'harbor', limit: 2, seq: { from: SessionSeq(1), to: SessionSeq(3) }, time: { to: 30 },
    })
    expect(bounded.items).toHaveLength(2)
    expect(bounded.hasMore).toBe(true)
    expect((await search.searchSession({ sessionId: SessionId('a'), query: 'harbor', fields: ['tool-call'] })).items.map(hit => hit.field)).toEqual(['tool-call'])
    expect((await search.searchSession({ sessionId: SessionId('b'), query: 'harbor', fields: ['title'] })).items).toEqual([])
    expect((await search.searchSession({ sessionId: SessionId('b'), query: '...' })).items).toEqual([])
    expect((await search.searchSession({ sessionId: SessionId('b'), query: '""' })).items).toEqual([])
    expect((await search.searchSession({ sessionId: SessionId('b'), query: 'harbor', fields: ['tool-result'] })).items).toEqual([])
    expect((await search.searchSession({ sessionId: SessionId('a'), query: 'ha' })).items.map(hit => hit.seq).sort()).toEqual([0, 1, 2, 3])
    await expect(search.searchSession({ sessionId: SessionId('missing'), query: 'harbor' }))
      .rejects.toMatchObject({ code: 'SESSION_SEARCH_SESSION_NOT_FOUND' })
  })
})
