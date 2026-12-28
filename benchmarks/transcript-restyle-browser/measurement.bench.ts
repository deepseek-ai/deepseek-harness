/** Checks of the measurement itself, on pages with known elements and on written records. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { compareWork, parseBaseline, PLATFORMS, pruneBaseline, recordedWork, selectPlatforms, type RestyleBaseline, type UnneededWork } from './baseline.ts'
import { MEANT_WORK, OPERATIONS, type MeantWork } from './meant-work.ts'
import { observe } from './observe.ts'
import { CATEGORIES, DroppedTraceEvents, readHasRules, readPasses, readRestyles, reportLayoutSelectors, TRACE_ATTEMPTS, traceEvents, untilTraced, WorkNotRecorded, type TraceEvent } from './restyle-trace.ts'

const ROWS = 500

describe('a page with known elements', () => {
  /** Open a page whose #inner holds {@link ROWS} rows of two elements. */
  const open = async (css: string): Promise<{ browser: Browser, page: Page }> => {
    const browser = await chromium.launch({ headless: true })
    onTestFinished(() => browser.close())
    const page = await browser.newPage()
    await page.setContent(`<style>${css}</style><div id="outer"><div id="inner">${'<p><b>x</b></p>'.repeat(ROWS)}</div></div>`)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => { requestAnimationFrame(resolve) })))
    return { browser, page }
  }
  /** Elements that were styled `act` styles, according to this benchmark and to Chromium's own counters. */
  const count = async ({ browser, page }: { browser: Browser, page: Page }, act: () => void): Promise<{ styled: number, reported: number }> => {
    const events = await traceEvents(browser, [...CATEGORIES, 'blink', 'blink_style'], () => page.evaluate(act))
    const reported = events.filter(event => event.name === 'Document::updateStyle').map(event => event.args?.counters?.elementsStyled ?? 0)
    return { styled: readRestyles(events).size, reported: reported.reduce((total, styled) => total + styled, 0) }
  }
  const turnOn = (): void => {
    document.querySelector('#outer')!.className = 'on'
    document.body.getBoundingClientRect()
  }
  /** Every element below #outer inherits `--w`; the padding changes the layout of the size container itself. */
  const CONTAINER = '#inner { container-type: inline-size; padding-left: var(--w) } p { margin-left: var(--w) }'
  const changeWidth = (): void => {
    document.querySelector<HTMLElement>('#outer')!.style.setProperty('--w', '2px')
    document.body.getBoundingClientRect()
  }

  it.each([
    ['the matched elements', '.on p { outline-width: 1px }', ROWS],
    ['their pseudo-elements too', '.on p { outline-width: 1px } p::before { content: "x" }', 2 * ROWS],
    ['nothing for a class that no rule names', '', 0],
  ])('counts %s, as many as Chromium does itself', async (_, css, styled) => {
    expect(await count(await open(css), turnOn)).toEqual({ styled, reported: styled })
  })

  it('counts inserted elements, as many as Chromium does itself', async () => {
    expect(await count(await open(''), () => {
      const added = document.createElement('div')
      added.innerHTML = '<i><b>y</b></i>'.repeat(300)
      document.querySelector('#inner')!.append(added)
      document.body.getBoundingClientRect()
    })).toEqual({ styled: 601, reported: 601 })
  })

  it('counts elements that Chromium styles during a layout, which its own count leaves out', async () => {
    expect(await count(await open(CONTAINER), changeWidth)).toEqual({ styled: 2 + 2 * ROWS, reported: 2 })
  })

  it('finds each evaluated :has() rule, during a layout too', async () => {
    const css = `${CONTAINER} p:has(i) { outline-width: 1px } #outer:has(i) { outline-width: 1px } .absent p:has(i) { outline-width: 1px }`
    const rules = async (report: (page: Page) => Promise<void>): Promise<Record<string, number>> => {
      const { browser, page } = await open(css)
      const events = await traceEvents(browser, CATEGORIES, async () => { await page.evaluate(changeWidth); await report(page) })
      return Object.fromEntries(await readHasRules(page, events))
    }
    // Chromium reports the evaluations of the layout only with a later style update, which this page never makes by itself.
    expect(await rules(() => Promise.resolve())).toEqual({ '(unnamed stylesheet) #outer:has(i)': 1 })
    expect(await rules(reportLayoutSelectors)).toEqual({ '(unnamed stylesheet) #outer:has(i)': 1, '(unnamed stylesheet) p:has(i)': ROWS })
  })

  it('distinguishes identical selectors in different component stylesheets', async () => {
    const { browser, page } = await open('')
    await page.setContent(`<style data-plugin="ui-test" data-path="row.css">p:has(i) { color: red } .on p { color: blue }</style>
      <style data-plugin="ui-test" data-path="row.css.extra">p:has(i) { color: green }</style><div id="outer"><p>x</p></div>`)
    const work = await observe(browser, page, { stylesheets: ['ui-test/row.css'] }, [], () => page.evaluate(turnOn))
    expect([...work.rules.keys()]).toEqual(['ui-test/row.css.extra p:has(i)'])
  })

  it('sets elements apart by area, and leaves out those that the operation is meant to change', async () => {
    const browser = await chromium.launch({ headless: true })
    onTestFinished(() => browser.close())
    const page = await browser.newPage()
    await page.setContent(`<style>.on :is(p, li) { outline-width: 1px } p::before { content: "x" } p:has(i) { opacity: .5 }</style><main>
      <div data-chat-flow><p></p><p class="a1B2c3_row"></p></div><ul data-sidebar-list-area><li></li><li id="pressed"><p></p></li></ul></main>`)
    const pressed = (await page.$$('#pressed'))
    const work = await observe(browser, page, { only: '.a1B2c3_row' }, pressed, () => page.evaluate(() => {
      document.querySelector('main')!.className = 'on'
      document.querySelector('[data-chat-flow]')!.append(document.createElement('p'))
      document.body.getBoundingClientRect()
    }))
    // Each <p> counts with its ::before.
    expect([...work.elements].map(([area, { count }]) => [area, count])).toEqual([['transcript', 2], ['Session list', 1]])
    expect(work.elements.get('transcript')!.detail).toContain('invalidated by .on :is(p, li)')
    expect(work.inserted).toBe(2)
    expect([...work.rules.keys()]).toEqual(['(unnamed stylesheet) p:has(i)'])
  })
})

describe('the record of work to optimize', () => {
  const RULE = 'ui-chat/src/client/chat/ChatView.module.css .slot:has([data-moving])'
  const recorded: RestyleBaseline = {
    type: { elements: { composer: { count: 5, of: 5, cause: 'a.css' }, transcript: { count: 40, of: 100, cause: 'b.css' } }, rules: { [RULE]: 'c.css' } },
    scroll: { rules: { [RULE]: 'c.css' } },
  }
  /** Areas with the restyled elements and, unless it is the recorded one, the size. */
  const work = (elements: [string, number, number?][], rules: string[] = []): UnneededWork => ({
    elements: new Map(elements.map(([area, count]) => [area, { count, detail: 'p ×1' }])) as UnneededWork['elements'],
    sizes: new Map(elements.map(([area, , size]) => [area, size ?? (area === 'composer' ? 5 : 100)])) as UnneededWork['sizes'],
    rules: new Map(rules.map(rule => [rule, 3])),
  })

  it('reports work beyond the record, with the entry that would record it', () => {
    const { added, retired } = compareWork('type', work([['composer', 5], ['transcript', 41], ['menu', 1]], [RULE, `${RULE}, .new`]), recorded.type)
    expect(retired).toEqual([])
    expect(added).toEqual([
      expect.stringMatching(/^type: restyled 41 of 100 elements in the transcript, recorded 40 of 100: p ×1\n.*"type" › "elements" › "transcript": \{"count":41,"of":100,"cause":"…"\}$/),
      expect.stringMatching(/^type: restyled 1 of 100 elements in the menu, none recorded/),
      expect.stringContaining(`type: evaluated ${RULE}, .new, 3 times`),
    ])
    expect(compareWork('type', work([['composer', 1]], [RULE])).added).toHaveLength(2)
  })

  it('allows one more for each element added to a recorded area, and for nothing else', () => {
    const added = (elements: [string, number, number]): number => compareWork('type', work([elements], [RULE]), recorded.type).added.length
    expect(added(['composer', 6, 6])).toBe(0)
    expect(added(['composer', 7, 6])).toBe(1)
    expect(added(['composer', 6, 5])).toBe(1)
    // A smaller area does not lower the limit, and an area without an entry has none.
    expect(added(['transcript', 40, 90])).toBe(0)
    expect(added(['menu', 1, 101])).toBe(1)
  })

  it('only mentions recorded work that shrank or disappeared', () => {
    expect(compareWork('type', work([['transcript', 39]]), recorded.type)).toEqual({
      added: [],
      retired: ['type: restyled 0 elements in the composer, recorded 5', 'type: restyled 39 elements in the transcript, recorded 40', `type: no longer evaluates ${RULE}`],
    })
  })

  it('is pruned by removing and lowering entries, never by adding or raising them', () => {
    const observed = new Map([['type', work([['transcript', 39, 120], ['menu', 7]], [`${RULE}, .new`])], ['scroll', work([], [RULE])]])
    expect(pruneBaseline(recorded, new Map([['web', observed]])))
      .toEqual({ scroll: recorded.scroll, type: { elements: { transcript: { count: 39, of: 120, cause: 'b.css' } } } })
    // A grown area updates its entry only while the count did not grow.
    const grown = new Map([['type', work([['composer', 6, 6], ['transcript', 40, 110]], [RULE])], ['scroll', work([])]])
    expect(pruneBaseline(recorded, new Map([['web', grown]])))
      .toEqual({ type: { ...recorded.type, elements: { ...recorded.type!.elements, transcript: { count: 40, of: 110, cause: 'b.css' } } } })
    expect(pruneBaseline(recorded, new Map())).toEqual(recorded)
  })

  it('retains work seen on just one platform and does not borrow another platform’s area size', () => {
    const web = new Map([['type', work([['composer', 2, 5]])]])
    const mac = new Map([['type', work([['composer', 4, 7]], [RULE])]])
    const windows = new Map([['type', work([])]])
    expect(pruneBaseline(recorded, new Map([['web', web], ['darwin', mac], ['win32', windows]]))).toEqual({
      type: { elements: { composer: { count: 4, of: 5, cause: 'a.css' } }, rules: { [RULE]: 'c.css' } },
      scroll: recorded.scroll,
    })
    expect(pruneBaseline(recorded, new Map([['web', web], ['darwin', mac], ['win32', new Map()]]))).toEqual(recorded)
  })

  it('does not grant desktop work to Web or use it to retain a common count', () => {
    const key = 'darwin: type'
    const base = parseBaseline({ ...recorded, [key]: {
      elements: { composer: { count: 7, of: 7, cause: 'd.css' } }, rules: { [`${RULE}.extra`]: 'd.css' },
    } }, OPERATIONS)
    const mac = work([['composer', 6, 7], ['transcript', 40]], [RULE, `${RULE}.extra`])
    expect(compareWork('type', mac, recordedWork(base, 'darwin', 'type')).added).toEqual([])
    expect(compareWork('type', work([['composer', 6, 5]], [`${RULE}.extra`]), recordedWork(base, 'web', 'type')).added).toHaveLength(2)
    const pruned = pruneBaseline(base, new Map([['web', new Map([['type', work([])]])], ['darwin', new Map([['type', mac]])]]))
    expect(pruned.type?.elements?.composer).toBeUndefined()
    expect(pruned[key]?.elements?.composer?.count).toBe(6)
    expect(pruned.type?.elements?.transcript?.count).toBe(40)
  })

  it.each([
    ['an unknown operation', { sleep: { rules: { [RULE]: 'c.css' } } }, 'operation › sleep'],
    ['an unknown platform', { 'other: type': { rules: { [RULE]: 'c.css' } } }, 'operation › other: type'],
    ['an empty operation', { type: {} }, 'type'],
    ['an unknown group', { type: { layouts: {} } }, 'type'],
    ['an unknown area', { type: { elements: { footer: { count: 1, of: 1, cause: 'a.css' } } } }, 'type › elements › area › footer'],
    ['a count of zero', { type: { elements: { menu: { count: 0, of: 1, cause: 'a.css' } } } }, 'type › elements › menu › count'],
    ['a fraction', { type: { elements: { menu: { count: 1.5, of: 2, cause: 'a.css' } } } }, 'type › elements › menu › count'],
    ['an area smaller than the count', { type: { elements: { menu: { count: 2, of: 1, cause: 'a.css' } } } }, 'type › elements › menu › of'],
    ['a missing size', { type: { elements: { menu: { count: 1, cause: 'a.css' } } } }, 'type › elements › menu'],
    ['a missing cause', { type: { elements: { menu: { count: 1, of: 1, reason: 'a.css' } } } }, 'type › elements › menu'],
    ['a blank cause', { type: { rules: { [RULE]: ' ' } } }, 'type › rules'],
    ['a rule without :has()', { type: { rules: { 'a.css .row': 'c.css' } } }, 'type › rules'],
    ['a list', [], 'baseline'],
  ])('rejects %s', (_, value, where) => {
    expect(() => parseBaseline(value, OPERATIONS)).toThrow(`restyle.baseline.json: invalid ${where}`)
  })

  it('holds no work that an operation is meant to do, and has sorted keys', async () => {
    const text = await readFile(join(import.meta.dirname, 'restyle.baseline.json'), 'utf8')
    const baseline = parseBaseline(JSON.parse(text), OPERATIONS)
    expect(text).toBe(`${JSON.stringify(pruneBaseline(baseline, new Map()), null, 2)}\n`)
    for (const operation of OPERATIONS) {
      const meant: MeantWork = MEANT_WORK[operation]
      const recordedRules = PLATFORMS.flatMap(platform => Object.keys(recordedWork(baseline, platform, operation).rules ?? {}))
      for (const rule of recordedRules) {
        for (const sheet of meant.stylesheets ?? []) expect(rule.startsWith(`${sheet} `), `${operation}: ${rule}`).toBe(false)
      }
    }
  })
})

describe('one run', () => {
  it('checks every layout unless some are selected, and rejects an unknown or repeated one', () => {
    expect(selectPlatforms(undefined)).toEqual(PLATFORMS)
    expect(selectPlatforms('')).toEqual(PLATFORMS)
    expect(selectPlatforms('win32,darwin')).toEqual(['darwin', 'win32'])
    for (const raw of ['macos', 'web,', 'web,web']) expect(() => selectPlatforms(raw)).toThrow(`got ${JSON.stringify(raw)}`)
  })

  it('starts over after dropped trace events only, and never after a violation', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    onTestFinished(() => { log.mockRestore() })
    const run = async (...attempts: { violations?: string[], failure?: Error }[]): Promise<{ calls: number, error?: unknown }> => {
      let calls = 0
      const error: unknown = await untilTraced((violations) => {
        const { violations: found = [], failure } = attempts[calls++] ?? {}
        violations.push(...found)
        return failure === undefined ? Promise.resolve() : Promise.reject(failure)
      }).then(() => undefined, (error: unknown) => error)
      return { calls, error }
    }
    const failure = new DroppedTraceEvents('dropped')
    expect(await run({ failure })).toEqual({ calls: 2, error: undefined })
    expect(await run({ failure }, { failure }, { failure }, { failure })).toEqual({ calls: TRACE_ATTEMPTS, error: failure })
    expect(await run({ failure: new Error('other') })).toMatchObject({ calls: 1, error: new Error('other') })
    // Violations stay, all of them, when events are dropped afterwards.
    const violated = await run({ violations: ['type: a', 'scroll: b'], failure })
    expect(violated).toMatchObject({ calls: 1, error: { message: '2 violations:\n  type: a\n  scroll: b', cause: failure } })
    expect(violated.error).toBeInstanceOf(WorkNotRecorded)
    expect(await run({ failure }, { violations: ['type: a'] })).toMatchObject({ calls: 2, error: { message: '1 violations:\n  type: a' } })
  })

  it('counts styles by pass and page, and leaves out styles computed outside a pass', () => {
    const span = (name: string, ts: number, dur: number, pid = 1): TraceEvent => ({ name, ph: 'X', pid, ts, dur })
    const styles = (from: number, count: number, pid = 1): TraceEvent[] => Array.from({ length: count }, (_, i) => ({ name: 'StyleResolver::ResolveStyle', ph: 'I', pid, ts: from + i / 1000 }))
    expect(readPasses([
      span('UpdateLayoutTree', 10, 5), ...styles(11, 2), span('Layout', 20, 9), ...styles(21, 600), ...styles(50, 900), span('Layout', 60, 1),
      span('UpdateLayoutTree', 8, 90, 2), ...styles(12, 40, 2),
    ])).toEqual({ passes: [40, 2, 600], layouts: 2 })
  })
})
