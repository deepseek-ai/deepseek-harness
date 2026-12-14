// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionStatsProjection } from '@deepseek-ai/dsh-session-stats/client'
import type { TokenUsageProjection } from '@deepseek-ai/dsh-token-meter/client'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { ActivityPill, UsagePill, formatDuration, type StatPillProps } from '../src/client/chat/StatsPills.tsx'
import { formatTokensPerSecond } from '../src/client/chat/message-chrome.ts'
import { formatCacheHitPercent, formatTokens } from '../src/client/chat/token-format.ts'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locale.ts'
import { chatSnapshotFixture } from './chat-snapshot-fixture.client.ts'

const t: StatPillProps['t'] = makeTranslate(zh, commonZh)
const tEn: StatPillProps['t'] = makeTranslate(en, commonEn)

/** Both composer-dock entries in their registered order, as the dock renders them. */
function StatsPills(props: StatPillProps) {
  return (
    <>
      <ActivityPill {...props} />
      <UsagePill {...props} />
    </>
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('formatters', () => {
  it('omits a redundant decimal zero in cache-hit percentages', () => {
    expect(formatCacheHitPercent(1, 2, 1)).toBe('50')
  })

  it('formats throughput with whole tokens from ten up and one decimal below', () => {
    expect(formatTokensPerSecond(34.4)).toBe('34')
    expect(formatTokensPerSecond(9.96)).toBe('10')
    expect(formatTokensPerSecond(3.14)).toBe('3.1')
    expect(formatTokensPerSecond(-1)).toBe('0')
  })

  it('formats token counts compactly', () => {
    expect(formatTokens(517, tEn)).toBe('517')
    expect(formatTokens(12_240, tEn)).toBe('12.2K')
    expect(formatTokens(517_000, tEn)).toBe('517K')
    expect(formatTokens(1_230_000, tEn)).toBe('1.2M')
  })

  it('formats durations under and over a minute', () => {
    expect(formatDuration(45_230, tEn)).toBe('45.2s')
    expect(formatDuration(162_000, tEn)).toBe('2m42s')
  })
})

describe('composer stats pills', () => {
  const USAGE = { uncachedInputTokens: 10, outputTokens: 5, cacheReadTokens: 90, cacheWriteTokens: 0 }

  /** A whole-log sessionStats value: zeros plus overrides. */
  function sessionStats(overrides: Partial<SessionStatsProjection>): SessionStatsProjection {
    return {
      turns: 0, steps: 0, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0,
      ...overrides,
    }
  }

  /** Stub the projection seat: a key-addressed table of whole values. */
  function projections(values: Record<string, unknown>): StatPillProps['useProjection'] {
    return (key: string) => values[key]
  }

  const TIMED = sessionStats({
    turns: 1, steps: 1, llmMs: 3_800, ttftMs: 800, ttftSteps: 1, decodeMs: 3_000, decodeTokens: 60,
  })
  const COUNTS = sessionStats({ turns: 1, steps: 1 })

  function props(values: {
    sessionStats?: SessionStatsProjection
    tokenUsage?: TokenUsageProjection
  } = { tokenUsage: USAGE, sessionStats: TIMED }): StatPillProps {
    return { usePerformanceUsage: selector => selector('detailed'), useProjection: projections(values), t: tEn }
  }

  function tokenUsage(cacheReadTokens: number, uncachedInputTokens: number) {
    return { uncachedInputTokens, outputTokens: 1, cacheReadTokens, cacheWriteTokens: 0 }
  }

  it('compact keeps only speed and cache hit, with no interactive statistics', () => {
    const view = render(<StatsPills {...props()} usePerformanceUsage={selector => selector('compact')} />)
    expect(view.container.textContent).toBe('20 tok/sCache hit 90%')
    expect(view.queryByRole('button')).toBeNull()
    fireEvent.mouseOver(view.getByText('20 tok/s'))
    expect(view.queryByRole('dialog')).toBeNull()
    view.rerender(<StatsPills {...props()} />)
    expect(view.getAllByRole('button')).toHaveLength(2)
    fireEvent.click(view.getAllByRole('button')[0]!)
    expect(view.getByRole('dialog')).toBeTruthy()
    view.rerender(<StatsPills {...props()} usePerformanceUsage={selector => selector('compact')} />)
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it.each(['compact', 'detailed'] as const)('waits for the first closed step before showing activity in %s mode', (mode) => {
    const pending = { ...TIMED, turns: 0, steps: 0 }
    const view = render(<ActivityPill {...props({ sessionStats: pending })} usePerformanceUsage={select => select(mode)} />)
    expect(view.container.textContent).toBe('')
    view.rerender(<ActivityPill {...props({ sessionStats: TIMED })} usePerformanceUsage={select => select(mode)} />)
    expect(view.container.textContent).toBe(mode === 'compact' ? '20 tok/s' : '1 turns 1 steps·20 tok/s')
  })

  it('compact omits unavailable metrics instead of showing counts', () => {
    const view = render(<StatsPills {...props({ sessionStats: COUNTS })} usePerformanceUsage={selector => selector('compact')} />)
    expect(view.container.textContent).toBe('')
  })

  it('keeps counts static when the Session has no timing figures', () => {
    const view = render(<StatsPills {...props({ sessionStats: COUNTS, tokenUsage: USAGE })} />)
    expect(view.getByText('1 turns 1 steps').closest('button')).toBeNull()
    const usagePill = view.getByRole('button')
    expect(usagePill.textContent).toBe('105 tok·Cache hit 90%')
    expect(usagePill.getAttribute('aria-label')).toBe('105 tok · Cache hit 90%')
  })

  it.each([
    { actual: '98.6%', tokenUsageValue: tokenUsage(986, 14), expected: 'Cache hit 99%' },
    { actual: '99.1%', tokenUsageValue: tokenUsage(991, 9), expected: 'Cache hit 99%' },
    { actual: '99.49%', tokenUsageValue: tokenUsage(9_949, 51), expected: 'Cache hit 99%' },
    { actual: '99.5%', tokenUsageValue: tokenUsage(995, 5), expected: 'Cache hit 99.5%' },
    { actual: '99.94%', tokenUsageValue: tokenUsage(9_994, 6), expected: 'Cache hit 99.9%' },
    { actual: '99.95%', tokenUsageValue: tokenUsage(9_995, 5), expected: 'Cache hit 99.95%' },
    { actual: '99.955%', tokenUsageValue: tokenUsage(19_991, 9), expected: 'Cache hit 99.96%' },
    { actual: '99.985%', tokenUsageValue: tokenUsage(19_997, 3), expected: 'Cache hit 99.99%' },
    { actual: '99.995%', tokenUsageValue: tokenUsage(19_999, 1), expected: 'Cache hit 99.995%' },
    { actual: '99.9975%', tokenUsageValue: tokenUsage(39_999, 1), expected: 'Cache hit 99.998%' },
    {
      actual: 'the closest non-full ratio available from safe integer cumulative counts',
      tokenUsageValue: tokenUsage(Number.MAX_SAFE_INTEGER - 1, 1),
      expected: 'Cache hit 99.99999999999999%',
    },
    { actual: '100%', tokenUsageValue: tokenUsage(10_000, 0), expected: 'Cache hit 100%' },
  ])('formats an actual $actual cache-hit ratio as $expected', ({ tokenUsageValue, expected }) => {
    const view = render(<StatsPills {...props({ tokenUsage: tokenUsageValue })} />)
    expect(view.getAllByRole('button')[0]!.textContent).toContain(expected)
  })

  it('exposes output speed on the counts pill when decode timing exists', () => {
    const view = render(<StatsPills {...props()} />)
    const timePill = view.getAllByRole('button')[0]!
    expect(timePill.textContent).toBe('1 turns 1 steps·20 tok/s')
    expect(timePill.getAttribute('aria-label')).toBe('1 turns 1 steps · 20 tok/s')
  })

  it('marks each pill with its dock entry id', () => {
    const view = render(<StatsPills {...props()} />)
    const pills = [...view.container.querySelectorAll('[data-composer-stat]')]
    expect(pills.map(pill => [pill.getAttribute('data-composer-stat'), pill.textContent])).toEqual([
      ['activity', '1 turns 1 steps·20 tok/s'],
      ['usage', '105 tok·Cache hit 90%'],
    ])
  })

  it('click-opens the time-and-speed dialog carrying the time split and speeds', () => {
    const view = render(<StatsPills {...props()} />)

    const timePill = view.getAllByRole('button')[0]!
    expect(timePill.getAttribute('aria-haspopup')).toBe('dialog')
    expect(timePill.getAttribute('aria-expanded')).toBe('false')
    expect(view.queryByRole('dialog')).toBeNull()

    fireEvent.click(timePill)
    expect(timePill.getAttribute('aria-expanded')).toBe('true')
    const dialog = view.getByRole('dialog')
    expect(dialog.getAttribute('aria-label')).toBe('Session statistics')
    // Portaled out of the composer dock.
    expect(dialog.parentElement).toBe(document.body)
    expect(dialog.firstChild?.textContent).toBe('Session statistics1 turns 1 steps')
    const details = dialog.querySelector('[data-session-stats-details]') as HTMLElement
    expect(details).toBeTruthy()
    expect(details.textContent).toContain('LLM time3.8s')
    // No tool call in this session: the row is absent, not zeroed.
    expect(details.textContent).not.toContain('Tool time')
    expect(details.textContent).toContain('Avg time to first token (TTFT)0.8s')
    expect(details.textContent).toContain('Tokens per second (TPS)20 tok/s')
    // Token accounting lives on the usage pill's own dialog, not here.
    expect(dialog.textContent).not.toContain('Token usage')
  })

  it('click-opens the token-usage dialog carrying the headline total and exact buckets', () => {
    const view = render(<StatsPills {...props()} />)

    const usagePill = view.getAllByRole('button')[1]!
    fireEvent.click(usagePill)
    expect(usagePill.getAttribute('aria-expanded')).toBe('true')
    const dialog = view.getByRole('dialog')
    expect(dialog.getAttribute('aria-label')).toBe('Token usage')
    expect(dialog.parentElement).toBe(document.body)
    // Headline total: all prompt-side buckets (10 + 90 + 0) plus output (5).
    expect(dialog.firstChild?.textContent).toBe('Token usage105 tok')
    const tokens = dialog.querySelector('[data-session-stats-usage]') as HTMLElement
    expect(tokens).toBeTruthy()
    expect(tokens.textContent).toContain('Cache hit90%')
    expect(tokens.textContent).toContain('Uncached input10 tok')
    expect(tokens.textContent).toContain('Cached input90 tok')
    // A session that never wrote cache drops the row rather than showing 0.
    expect(tokens.textContent).not.toContain('Cache write')
    expect(tokens.textContent).toContain('Output5 tok')
    // The time split lives on the counts pill's own dialog, not here.
    expect(dialog.textContent).not.toContain('LLM time')
  })

  it('closes the dialog on Escape or an outside pointerdown', () => {
    const view = render(<StatsPills {...props()} />)
    const timePill = view.getAllByRole('button')[0]!

    fireEvent.click(timePill)
    expect(view.queryByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(view.queryByRole('dialog')).toBeNull()
    expect(timePill.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(timePill)
    // A pointerdown inside the panel keeps it open; one outside closes it.
    fireEvent.pointerDown(view.getByRole('dialog'))
    expect(view.queryByRole('dialog')).toBeTruthy()
    fireEvent.pointerDown(document.body)
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('keeps at most one dialog open: a sibling pill click swaps, never stacks', () => {
    const view = render(<StatsPills {...props()} />)
    const [timePill, usagePill] = [...view.getAllByRole('button')] as [HTMLElement, HTMLElement]

    fireEvent.click(timePill)
    expect(view.getByRole('dialog').getAttribute('aria-label')).toBe('Session statistics')
    // A sibling pill's pointerdown lands outside the open dialog and closes it.
    fireEvent.pointerDown(usagePill)
    fireEvent.click(usagePill)
    const dialogs = view.getAllByRole('dialog')
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0]!.getAttribute('aria-label')).toBe('Token usage')
    expect(timePill.getAttribute('aria-expanded')).toBe('false')
    expect(usagePill.getAttribute('aria-expanded')).toBe('true')
  })

  it('swaps dialogs on keyboard activation of a sibling pill, which fires click without pointerdown', () => {
    const view = render(<StatsPills {...props()} />)
    const [timePill, usagePill] = [...view.getAllByRole('button')] as [HTMLElement, HTMLElement]
    fireEvent.click(timePill)
    // A click inside the panel keeps it open; focus moving away does not close it.
    fireEvent.click(view.getByRole('dialog'))
    fireEvent.focusIn(usagePill)
    expect(view.getByRole('dialog').getAttribute('aria-label')).toBe('Session statistics')
    fireEvent.click(usagePill)
    const dialogs = view.getAllByRole('dialog')
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0]!.getAttribute('aria-label')).toBe('Token usage')
  })

  it.each([
    ['zh', zh, '2 轮 3 步', '20 tok/s'],
    ['en', en, '2 turns 3 steps', '20 tok/s'],
    ['ja', ja, '2ターン 3ステップ', '20 tok/s'],
    ['es', es, '2 turnos, 3 pasos', '20 tok/s'],
    ['fr', fr, '2 tours, 3 étapes', '20 jetons/s'],
    ['de', de, '2 Runden, 3 Schritte', '20 tok/s'],
    ['ru', ru, 'Ходов: 2, шагов: 3', '20 ток/с'],
    ['pt', pt, '2 turnos, 3 etapas', '20 tok/s'],
  ] as const)('localizes projected activity for %s', (_locale, dictionary, counts, speed) => {
    const readings = props({ sessionStats: { ...TIMED, turns: 2, steps: 3 } })
    const translate = makeTranslate(dictionary)
    const view = render(<ActivityPill {...readings} t={translate} />)
    expect(view.getByRole('button', { name: `${counts} · ${speed}` })).toBeTruthy()
    view.rerender(<ActivityPill {...readings} t={translate} usePerformanceUsage={select => select('compact')} />)
    expect(view.container.textContent).toBe(speed)
  })

  it('takes every pill and dialog label from the active locale', () => {
    const view = render(<StatsPills {...props({ sessionStats: TIMED, tokenUsage: tokenUsage(9_995, 5) })} t={t} />)
    const [timePill, usagePill] = [...view.getAllByRole('button')] as [HTMLElement, HTMLElement]
    expect(timePill.textContent).toBe('1 轮 1 步·20 tok/s')
    // Whole-log total 9995 + 5 + 1 compacts to 10K.
    expect(usagePill.textContent).toBe('10K tok·缓存命中 99.95%')
    fireEvent.click(timePill)
    const timeDialog = view.getByRole('dialog')
    expect(timeDialog.getAttribute('aria-label')).toBe('会话统计')
    expect(timeDialog.textContent).toContain('模型用时3.8秒')
    expect(timeDialog.textContent).toContain('首 token 平均（TTFT）0.8秒')
    expect(timeDialog.textContent).toContain('输出速度（TPS）20 tok/s')
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(usagePill)
    const usageDialog = view.getByRole('dialog')
    expect(usageDialog.getAttribute('aria-label')).toBe('Token 用量')
    expect(usageDialog.textContent).toContain('未缓存输入5 tok')
  })

  describe('full reading of a cut-off pill', () => {
    const FULL = '105 tok · Cache hit 90%'

    function renderCut(overflow: boolean, mode: 'detailed' | 'compact' = 'detailed') {
      vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(overflow ? 200 : 80)
      vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(80)
      vi.useFakeTimers()
      return render(<StatsPills {...props()} usePerformanceUsage={selector => selector(mode)} />)
    }
    const tooltipText = (view: ReturnType<typeof render>) => view.queryByRole('tooltip')?.textContent ?? null
    afterEach(() => { vi.useRealTimers() })

    it.each([false, true])('shows on hover after the dock delay only while the label is cut off: %s', (overflow) => {
      const view = renderCut(overflow)
      fireEvent.pointerEnter(view.getAllByRole('button')[1]!)
      expect(tooltipText(view)).toBeNull()
      act(() => { vi.advanceTimersByTime(200) })
      expect(tooltipText(view)).toBe(overflow ? FULL : null)
    })

    it('shows on keyboard focus of a dialog pill', () => {
      const view = renderCut(true)
      fireEvent.keyDown(document.body, { key: 'Tab' })
      fireEvent.focus(view.getAllByRole('button')[1]!)
      expect(tooltipText(view)).toBe(FULL)
    })

    it('yields to the open dialog, whose head carries the counts', () => {
      const view = renderCut(true)
      const [timePill] = view.getAllByRole('button') as [HTMLElement]
      fireEvent.click(timePill)
      fireEvent.pointerEnter(timePill)
      act(() => { vi.advanceTimersByTime(200) })
      expect(tooltipText(view)).toBeNull()
      expect(view.getByRole('dialog').firstChild?.textContent).toBe('Session statistics1 turns 1 steps')
    })

    it('pins a cut-off static reading on tap', () => {
      const view = renderCut(true, 'compact')
      const plainPill = view.getByText('Cache hit 90%').parentElement!
      fireEvent.pointerDown(plainPill, { pointerType: 'touch' })
      fireEvent.click(plainPill)
      expect(tooltipText(view)).toBe('Cache hit 90%')
    })
  })

  it('omits both pills for zero-count projections', () => {
    const view = render(<StatsPills {...props({
      tokenUsage: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      sessionStats: sessionStats({}),
    })} />)
    expect(view.container.textContent).toBe('')
  })

  it('shows only activity when the usage projection is missing', () => {
    const view = render(<StatsPills {...props({ sessionStats: COUNTS })} />)
    expect(view.container.textContent).toBe('1 turns 1 steps')
  })

  it.each(['detailed', 'compact'] as const)('keeps usage independent of missing activity in %s mode', (mode) => {
    const view = render(<StatsPills {...props({ tokenUsage: USAGE })} usePerformanceUsage={select => select(mode)} />)
    expect(view.container.textContent).toBe(mode === 'compact' ? 'Cache hit 90%' : '105 tok·Cache hit 90%')
    view.rerender(<StatsPills {...props({})} usePerformanceUsage={select => select(mode)} />)
    expect(view.container.textContent).toBe('')
  })

  it('hides the usage pill when steps closed without any billed activity', () => {
    // A session whose only turn failed before billing (e.g. an auth error):
    // the counts pill renders alone, not an uninformative zero-token pill.
    const view = render(<StatsPills {...props({
      tokenUsage: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      sessionStats: sessionStats({ turns: 1, steps: 1 }),
    })} />)
    expect(view.container.textContent).toBe('1 turns 1 steps')
    expect(view.queryAllByRole('button')).toHaveLength(0)
  })

  it('keeps the whole-Session readings while paging, streaming and clearing the loaded window', () => {
    const messages = Array.from({ length: 200 }, (_, index) => ({
      kind: 'assistant' as const, seq: index + 1, time: index * 1_000, turn: index + 1, step: 1,
      blocks: [{ kind: 'text' as const, text: 'reply' }],
    }))
    const chat = createSnapshotStore(chatSnapshotFixture({ nodes: messages.slice(-1) }))
    const useChat = bindSnapshotSelector(chat)
    const totals = sessionStats({ ...TIMED, turns: 200, steps: 200, llmMs: 100_000, toolMs: 62_000 })
    const withActivity = props({ sessionStats: totals, tokenUsage: USAGE })
    const usageOnly = props({ tokenUsage: USAGE })
    function Dock(readings: StatPillProps) {
      const loaded = useChat(snapshot => snapshot.timeline.turnOrder.length)
      return <><output>{loaded}</output><StatsPills {...readings} /></>
    }

    const view = render(<Dock {...usageOnly} />)
    expect(view.getByRole('status').textContent).toBe('1')
    expect(view.container.querySelector('[data-composer-stat="activity"]')).toBeNull()
    expect(view.getByRole('button').textContent).toBe('105 tok·Cache hit 90%')

    view.rerender(<Dock {...withActivity} />)
    fireEvent.click(view.getByRole('button', { name: '200 turns 200 steps · 20 tok/s' }))
    const checkReadings = () => {
      expect(view.getByRole('button', { name: '200 turns 200 steps · 20 tok/s' })).toBeTruthy()
      expect(view.getByRole('button', { name: '105 tok · Cache hit 90%' })).toBeTruthy()
      const dialog = view.getByRole('dialog')
      expect(dialog.textContent).toContain('LLM time1m40s')
      expect(dialog.textContent).toContain('Tool time1m2s')
      expect(dialog.textContent).toContain('Avg time to first token (TTFT)0.8s')
      expect(dialog.textContent).toContain('Tokens per second (TPS)20 tok/s')
    }
    checkReadings()
    const openDialog = view.getByRole('dialog')
    view.rerender(<Dock {...props({ sessionStats: { ...totals }, tokenUsage: USAGE })} />)
    expect(view.getByRole('dialog')).toBe(openDialog)
    checkReadings()
    act(() => { chat.set(chatSnapshotFixture({ nodes: messages })) })
    expect(view.getByRole('status').textContent).toBe('200')
    checkReadings()
    act(() => { chat.set(chatSnapshotFixture({
      nodes: messages, partial: { turn: 201, step: 1, blocks: [{ kind: 'text', text: 'next' }] },
    })) })
    expect(view.getByRole('status').textContent).toBe('201')
    checkReadings()
    act(() => { chat.set(chatSnapshotFixture()) })
    expect(view.getByRole('status').textContent).toBe('0')
    checkReadings()
    const updated = { ...totals, steps: 201, decodeTokens: 90, toolMs: 65_000 }
    view.rerender(<Dock {...props({ sessionStats: updated, tokenUsage: USAGE })} />)
    expect(openDialog.textContent).toContain('200 turns 201 steps')
    expect(openDialog.textContent).toContain('Tool time1m5s')
    expect(openDialog.textContent).toContain('Tokens per second (TPS)30 tok/s')
    view.rerender(<Dock {...usageOnly} />)
    expect(view.queryByRole('dialog')).toBeNull()
    expect(view.getByRole('button').textContent).toBe('105 tok·Cache hit 90%')
  })

  it('omits the cache-hit segment when nothing was billed on the input side', () => {
    const view = render(<StatsPills {...props({
      tokenUsage: { uncachedInputTokens: 0, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 },
    })} />)
    const usagePill = view.getAllByRole('button')[0]!
    expect(usagePill.textContent).toBe('7 tok')
    expect(usagePill.getAttribute('aria-label')).toBe('7 tok')
    // Output-only activity still fills the dialog's token rows.
    fireEvent.click(usagePill)
    expect(view.getByRole('dialog').textContent).toContain('Output7 tok')
  })

  it('includes cache writes in the total and the cache-hit denominator', () => {
    const view = render(<StatsPills {...props({
      tokenUsage: {
        uncachedInputTokens: 10,
        outputTokens: 7,
        cacheReadTokens: 90,
        cacheWriteTokens: 100,
      },
    })} />)
    expect(view.getAllByRole('button')[0]!.textContent).toBe('207 tok·Cache hit 45%')
    // A session that did write cache keeps the row, exact.
    fireEvent.click(view.getAllByRole('button')[0]!)
    expect(view.getByRole('dialog').textContent).toContain('Cache write100 tok')
  })
})
