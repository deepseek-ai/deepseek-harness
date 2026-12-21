// @vitest-environment jsdom
/** Diff gestures, browser clipboard output, and retained comments at their captured lines. */
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { DiffFile, type DiffFileProps } from '../src/client/DiffFile.tsx'
import { en } from '../src/client/locales.ts'
import { ReviewQueue } from '../src/client/review-queue.ts'
import { SectionReach } from '../src/client/section-reach.ts'
import { selectReviewLines } from '../src/client/review.ts'
import type { ReviewActions } from '../src/client/ReviewComposer.tsx'
import type { ForgeCommentActionsProps } from '../src/client/slots.ts'
import type { ForgeDiffFile } from '../src/types.ts'
import type { ForgeThreadId } from '@deepseek-ai/dsh-experimental-forge/types'
import type { SourcedAnnotation } from '../src/client/annotations.ts'
import type { FileThreads, ThreadActions } from '../src/client/ReviewThreads.tsx'
import { reviewThread } from './thread-fixtures.client.ts'

const file: ForgeDiffFile = { path: 'a.txt', previousPath: null, status: 'modified', binary: false, oversized: false, untracked: false, submodule: false, layer: 'implementation', digest: 'digest', additions: 3, deletions: 2,
  hunks: [{ oldStart: 2, oldLines: 3, newStart: 2, newLines: 4, lines: [' same', '-old first', '-old last', '+new first', '+new last', '+'] }] }
const source = { kind: 'local' as const, scope: 'branch', base: 'origin/main', baseRef: null, commits: null }
const t = makeTranslate(en)
afterEach(() => { cleanup(); document.getSelection()?.removeAllRanges(); localStorage.clear(); vi.restoreAllMocks() })

function mount(overrides: Partial<DiffFileProps> = {}) {
  const addToInput = vi.fn().mockReturnValue(true)
  const records = new ReviewQueue('diff-review')
  const review: ReviewActions = { source, addToInput, records, onQuoted: (item) => { records.recordAgent(item) } }
  const handlers = {
    toggle: vi.fn(), reveal: vi.fn(), expand: vi.fn(), readContext: vi.fn(), view: vi.fn(), write: vi.fn(), actions: () => [],
    section: vi.fn(), nextThread: vi.fn(),
    reach: new SectionReach(), annotation: vi.fn(() => null), fileMenu: vi.fn(() => null), unfold: vi.fn(),
  }
  const props: DiffFileProps = { file, visible: true, expanded: true, large: false, revealed: false,
    text: undefined, open: new Map(), split: true, wrap: true, badge: '', badgeLetter: '', tooltip: 'a.txt',
    viewed: 'unviewed', viewedNote: '', viewedDisabled: false, handlers, review, t, ...overrides }
  const view = render(<DiffFile {...props} />)
  const line = (name: string) => view.getByRole('button', { name: `Select line ${name}` })
  const code = (side: 'L' | 'R', no: number): HTMLElement => {
    const element = view.container.querySelector<HTMLElement>(`[data-review-code][data-${side === 'L' ? 'old' : 'new'}-line="${no}"]`)
    if (element === null) throw new Error('missing displayed line')
    return element
  }
  const select = (side: 'L' | 'R', from: number, to: number) => {
    const start = code(side, from), end = code(side, to)
    fireEvent.pointerDown(start, { button: 0, pointerId: 1 })
    act(() => { document.getSelection()!.setBaseAndExtent(start, 0, end, end.childNodes.length) })
    fireEvent.pointerUp(window, { pointerId: 1 })
  }
  /** The hover plus once the pointer is over a line's number, or null when that side of the row offers none. */
  const hover = (name: string): HTMLElement | null => {
    fireEvent.pointerOver(line(name), { buttons: 0 })
    return view.container.querySelector<HTMLElement>('[data-review-add]')
  }
  const plus = (name: string): HTMLElement => {
    const element = hover(name)
    if (element?.getAttribute('data-review-add') !== name) throw new Error(`missing hover plus ${name}`)
    return element
  }
  return { ...view, props, line, code, select, hover, plus, addToInput, records }
}

it('selects a native range on one side, copies that side, and clears the range when its editor closes', () => {
  const m = mount()
  m.select('R', 3, 4)
  expect(m.getByRole('button', { name: 'Add comment' })).toBeTruthy()
  expect(m.line('R3').getAttribute('aria-pressed')).toBe('true')
  expect(m.line('L3').getAttribute('aria-pressed')).toBe('false')
  const setData = vi.fn()
  const copied = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(copied, 'clipboardData', { value: { setData } })
  fireEvent(m.code('R', 3), copied)
  expect(copied.defaultPrevented).toBe(true)
  expect(setData).toHaveBeenCalledWith('text/plain', 'new first\nnew last')
  fireEvent(document, new Event('selectionchange'))
  expect(m.getByRole('button', { name: 'Add comment' })).toBeTruthy()
  fireEvent.pointerDown(m.getByRole('button', { name: 'Add comment' }), { button: 0 })
  fireEvent.click(m.getByRole('button', { name: 'Add comment' }))
  const input = m.getByRole('textbox')
  fireEvent.change(input, { target: { value: 'Explain this range' } })
  const inputCopy = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(inputCopy, 'clipboardData', { value: { setData } })
  fireEvent(input, inputCopy)
  expect(inputCopy.defaultPrevented).toBe(false)
  fireEvent.click(m.getByRole('button', { name: 'Add to input' }))
  expect(m.addToInput.mock.lastCall?.[0]).toMatchObject({ source, comment: { side: 'R', startLine: 3, endLine: 4, body: 'Explain this range' } })
  expect(document.getSelection()!.isCollapsed).toBe(true)
  expect(m.container.querySelector('[data-forge-review-thread="agent"]')).not.toBeNull()
})

it('tracks native selection changes, ignores clipboard events without data, and clears a collapsed range', () => {
  const m = mount()
  const first = m.code('L', 2), last = m.code('L', 4)
  fireEvent.pointerDown(first, { button: 0 })
  act(() => { document.getSelection()!.setBaseAndExtent(first, 0, last, last.childNodes.length) })
  fireEvent(document, new Event('selectionchange'))
  expect(m.queryByRole('button', { name: 'Add comment' })).toBeNull()
  fireEvent.pointerCancel(window)
  expect(m.line('L2').getAttribute('aria-pressed')).toBe('true')
  const noClipboard = new Event('copy', { cancelable: true })
  Object.defineProperty(noClipboard, 'clipboardData', { value: null })
  fireEvent(document, noClipboard)
  expect(noClipboard.defaultPrevented).toBe(false)
  act(() => { document.getSelection()!.setBaseAndExtent(last, 0, last, last.childNodes.length) })
  fireEvent(document, new Event('selectionchange'))
  expect(m.line('L2').getAttribute('aria-pressed')).toBe('false')
  expect(m.line('L4').getAttribute('aria-pressed')).toBe('true')
  act(() => { document.getSelection()!.removeAllRanges() })
  const setData = vi.fn()
  const copy = new Event('copy')
  Object.defineProperty(copy, 'clipboardData', { value: { setData } })
  fireEvent(document, copy)
  expect(setData).not.toHaveBeenCalled()
  fireEvent(document, new Event('selectionchange'))
  expect(m.queryByRole('button', { name: 'Add comment' })).toBeNull()
})

it('extends gutter drags only within their side and requires the plus before editing', () => {
  const m = mount()
  fireEvent.pointerDown(m.line('L3'), { button: 2 })
  expect(m.queryByRole('button', { name: 'Add comment' })).toBeNull()
  fireEvent.pointerDown(m.line('L3'), { button: 0 })
  fireEvent.pointerOver(m.line('L4'), { buttons: 0 })
  fireEvent.pointerOver(m.line('R4'), { buttons: 1 })
  expect(m.line('R4').getAttribute('aria-pressed')).toBe('false')
  fireEvent.pointerOver(m.line('L4'), { buttons: 1 })
  expect(m.line('L4').getAttribute('aria-pressed')).toBe('true')
  fireEvent.pointerUp(window)
  fireEvent.click(m.line('R3'), { detail: 1 })
  expect(m.line('R3').getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(m.getByRole('button', { name: 'Add comment' }))
  fireEvent.pointerDown(m.line('R3'), { button: 0 })
  fireEvent.click(m.line('R3'))
  expect(m.getByRole('region', { name: 'Comment on L3–4' })).toBeTruthy()
  fireEvent.pointerDown(m.code('R', 3), { button: 0 })
  fireEvent.pointerUp(window)
  fireEvent.click(m.getByRole('button', { name: 'Cancel' }))
  expect(m.queryByRole('textbox')).toBeNull()
  fireEvent.click(m.line('R3'), { shiftKey: true })
  expect(m.line('R3').getAttribute('aria-pressed')).toBe('true')
})

it('keeps shift text selection and allows ordinary text selection when review actions are absent', () => {
  const m = mount()
  m.select('R', 3, 3)
  const selected = document.getSelection()!.toString()
  fireEvent.pointerDown(m.code('R', 4), { button: 0, shiftKey: true })
  expect(document.getSelection()!.toString()).toBe(selected)
  fireEvent.pointerUp(window)
  fireEvent.pointerDown(m.code('L', 3), { button: 0, shiftKey: true })
  expect(document.getSelection()!.isCollapsed).toBe(true)
  fireEvent.pointerUp(window)
  const { review: _review, ...withoutReview } = m.props
  m.rerender(<DiffFile {...withoutReview} />)
  m.select('R', 3, 4)
  expect(m.queryByRole('button', { name: 'Add comment' })).toBeNull()
  fireEvent.pointerOver(m.code('R', 3))
  expect(m.container.querySelector('[data-review-add]')).toBeNull()
})

it('opens the editor from the hover plus in one press, extending the range on its side while dragging', () => {
  const m = mount()
  expect(m.container.querySelector('[data-review-add]')).toBeNull()
  const plus = m.plus('L3')
  expect(plus.getAttribute('aria-hidden')).toBe('true')
  // One plus serves every line: it leaves a side for the one the pointer enters.
  expect(m.plus('R3')).toBe(plus)
  expect(m.container.querySelectorAll('[data-review-add]')).toHaveLength(1)
  // The pointer over the plus itself keeps it at its line.
  fireEvent.pointerOver(plus, { buttons: 0 })
  expect(plus.getAttribute('data-review-add')).toBe('R3')
  // Away from the lines it names none, and a press on it selects nothing.
  fireEvent.pointerLeave(m.container.querySelector('[data-review]')!)
  expect(plus.hasAttribute('data-review-add')).toBe(false)
  fireEvent.pointerDown(plus, { button: 0 })
  expect(m.line('R3').getAttribute('aria-pressed')).toBe('false')
  fireEvent.pointerDown(m.plus('R3'), { button: 2 })
  expect(m.line('R3').getAttribute('aria-pressed')).toBe('false')
  fireEvent.pointerDown(plus, { button: 0 })
  // Crossing a row extends on the starting side, even over the other column.
  fireEvent.pointerOver(m.line('L4'), { buttons: 1 })
  expect(m.line('L4').getAttribute('aria-pressed')).toBe('false')
  expect(m.line('R4').getAttribute('aria-pressed')).toBe('true')
  fireEvent.pointerOver(m.line('R4'), { buttons: 0 })
  fireEvent.pointerOver(m.line('R5'), { buttons: 1 })
  expect(m.line('R5').getAttribute('aria-pressed')).toBe('true')
  fireEvent.pointerOver(m.line('R4'), { buttons: 1 })
  expect(m.line('R5').getAttribute('aria-pressed')).toBe('false')
  fireEvent.pointerUp(window)
  expect(m.getByRole('region', { name: 'Comment on R3–4' })).toBeTruthy()
  // The open editor leaves the hover plus for the next comment, and the range it froze keeps the highlight.
  expect(plus.getAttribute('data-review-add')).toBe('R4')
  expect(m.line('R3').getAttribute('aria-pressed')).toBe('false')
  expect(m.code('R', 3).closest('[data-diff-side]')!.className).toContain('selected')
  fireEvent.click(m.getByRole('button', { name: 'Cancel' }))
  fireEvent.pointerDown(m.plus('L2'), { button: 0 })
  fireEvent.pointerCancel(window)
  expect(m.queryByRole('textbox')).toBeNull()
  expect(m.line('L2').getAttribute('aria-pressed')).toBe('true')
  // The side that now shows the labeled plus offers no hover plus.
  expect(m.hover('L2')).toBeNull()
  fireEvent.click(m.getByRole('button', { name: 'Add comment' }))
  expect(m.getByRole('region', { name: 'Comment on L2' })).toBeTruthy()
})

it('stands the hover plus beside the hovered number, past both numbers of a unified row', () => {
  // jsdom lays nothing out: each element reports a 40px by 22px box placed by its index in its parent and its row's index.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-review')) return new DOMRect(10, 100, 400, 200)
    const row = this.closest('[data-diff-line], [data-diff-pair]')!
    const rows = Array.from(row.parentElement!.querySelectorAll('[data-diff-line], [data-diff-pair]'))
    return new DOMRect(10 + 40 * Array.from(this.parentElement!.children).indexOf(this), 100 + 22 * rows.indexOf(row), 40, 22)
  })
  const m = mount({ split: false })
  // A context row's plus follows its new number; a deleted row's passes the empty new number after its old one.
  expect(m.plus('R2').style.translate).toBe('76px 11px')
  expect(m.plus('L3').style.translate).toBe('76px 33px')
  // The lines' own scroll offset moves the plus with them.
  Object.defineProperties(m.container.querySelector('[data-review]')!, { scrollLeft: { value: 30 }, scrollTop: { value: 5 } })
  expect(m.plus('R3').style.translate).toBe('106px 82px')
  m.rerender(<DiffFile {...m.props} split />)
  // Side by side, each cell's plus follows its own number; the lines keep their scroll offset.
  const plus = m.plus('L3')
  expect(plus.style.translate).toBe('66px 38px')
  // Hidden, the plus returns to the lines' origin, where its box adds nothing to their scroll range.
  fireEvent.pointerLeave(m.container.querySelector('[data-review]')!)
  expect(plus.style.translate).toBe('')
})

it('names the hover plus by the number its line shows now, after a refresh renumbers or removes the line or draws the plus again', () => {
  const m = mount()
  const hunk = file.hunks[0]!
  const number = m.line('R3').parentElement
  m.plus('R3')
  // A refresh that moves the hunk down keeps each row's number element and renumbers it.
  m.rerender(<DiffFile {...m.props} file={{ ...file, hunks: [{ ...hunk, oldStart: 3, newStart: 3 }] }} />)
  expect(m.line('R4').parentElement).toBe(number)
  expect(m.plus('R4').getAttribute('data-review-add')).toBe('R4')
  // A press on the plus while the pointer rests comments on the line the number shows after the next refresh.
  m.rerender(<DiffFile {...m.props} />)
  const plus = m.container.querySelector<HTMLElement>('[data-review-add]')!
  fireEvent.pointerDown(plus, { button: 0 })
  expect(m.line('R3').getAttribute('aria-pressed')).toBe('true')
  expect(m.line('R4').getAttribute('aria-pressed')).toBe('false')
  fireEvent.pointerUp(window)
  fireEvent.click(within(m.getByRole('region', { name: 'Comment on R3' })).getByRole('button', { name: 'Cancel' }))
  // A refresh that removes the line leaves the resting plus nothing to comment on.
  m.plus('R5')
  m.rerender(<DiffFile {...m.props} file={{ ...file, hunks: [{ ...hunk, newLines: 3, lines: hunk.lines.slice(0, -1) }] }} />)
  fireEvent.pointerDown(plus, { button: 0 })
  expect(m.container.querySelector('[aria-pressed="true"]')).toBeNull()
  // The plus drawn again with the review names the line the pointer is still over.
  m.rerender(<DiffFile {...m.props} />)
  const still = m.line('R3').parentElement
  m.plus('R3')
  const { review, ...withoutReview } = m.props
  m.rerender(<DiffFile {...withoutReview} />)
  m.rerender(<DiffFile {...m.props} review={review} />)
  expect(m.line('R3').parentElement).toBe(still)
  expect(m.plus('R3')).not.toBe(plus)
})

it('extends a unified hover-plus drag through rows with a line on its side and keeps one plus per row', () => {
  // Old 1–4: keep 1, drop 2, keep 3, keep 4; new 1–4: keep 1, keep 3, added, keep 4.
  const mixed: ForgeDiffFile = { ...file, additions: 1, deletions: 1,
    hunks: [{ oldStart: 1, oldLines: 4, newStart: 1, newLines: 4, lines: [' keep 1', '-drop 2', ' keep 3', '+added', ' keep 4'] }] }
  const m = mount({ split: false, file: mixed })
  fireEvent.pointerDown(m.plus('L2'), { button: 0 })
  // Over the context row the pointer meets its new number, yet the drag extends on the old side.
  fireEvent.pointerOver(m.line('R2'), { buttons: 1 })
  expect(m.line('L3').getAttribute('aria-pressed')).toBe('true')
  // The added row has no old line, so the range stays.
  fireEvent.pointerOver(m.line('R3'), { buttons: 1 })
  expect(m.line('L3').getAttribute('aria-pressed')).toBe('true')
  fireEvent.pointerOver(m.line('R4'), { buttons: 1 })
  fireEvent.pointerUp(window)
  expect(m.getByRole('region', { name: 'Comment on L2–4' })).toBeTruthy()
  fireEvent.click(m.getByRole('button', { name: 'Cancel' }))
  // A gutter drag still extends only over numbers of its own side.
  fireEvent.pointerDown(m.line('L1'), { button: 0 })
  fireEvent.pointerOver(m.line('R2'), { buttons: 1 })
  expect(m.line('L3').getAttribute('aria-pressed')).toBe('false')
  fireEvent.pointerUp(window)
  // The row that shows the labeled plus offers no second hover plus at the same place.
  fireEvent.click(m.line('L3'))
  expect(m.getByRole('button', { name: 'Add comment' })).toBeTruthy()
  expect(m.hover('R2')).toBeNull()
  expect(m.plus('R4').getAttribute('data-review-add')).toBe('R4')
  // Side by side, the deleted line's row has no new line, so a drag on the new side passes over it.
  m.rerender(<DiffFile {...m.props} split />)
  fireEvent.pointerDown(m.plus('R1'), { button: 0 })
  fireEvent.pointerOver(m.line('L2'), { buttons: 1 })
  fireEvent.pointerUp(window)
  expect(m.getByRole('region', { name: 'Comment on R1' })).toBeTruthy()
})

it('offers one hover plus per unified row, on the side its line belongs to', () => {
  const m = mount({ split: false })
  expect(Array.from(m.container.querySelectorAll('[data-diff-line]'), (row) => {
    fireEvent.pointerOver(row)
    return m.container.querySelector('[data-review-add]')?.getAttribute('data-review-add')
  })).toEqual(['R2', 'L3', 'L4', 'R3', 'R4', 'R5'])
  fireEvent.pointerDown(m.plus('L3'), { button: 0 })
  fireEvent.pointerUp(window)
  expect(m.getByRole('region', { name: 'Comment on L3' })).toBeTruthy()
})

it('refuses native, gutter, and hover-plus ranges spanning collapsed context between hunks', () => {
  const m = mount({ file: { ...file, hunks: [...file.hunks,
    { oldStart: 10, oldLines: 1, newStart: 10, newLines: 1, lines: ['-before', '+after'] }] } })
  m.select('R', 4, 10)
  expect(m.queryByRole('button', { name: 'Add comment' })).toBeNull()
  fireEvent.click(m.line('R4'))
  fireEvent.click(m.line('R10'), { shiftKey: true })
  expect(m.line('R4').getAttribute('aria-pressed')).toBe('true')
  expect(m.line('R10').getAttribute('aria-pressed')).toBe('false')
  // A refused press keeps the previous selection, and its release opens no editor for it.
  fireEvent.pointerDown(m.plus('R10'), { button: 0, shiftKey: true })
  fireEvent.pointerUp(window)
  expect(m.queryByRole('textbox')).toBeNull()
  expect(m.line('R4').getAttribute('aria-pressed')).toBe('true')
  expect(m.line('R10').getAttribute('aria-pressed')).toBe('false')
})

it('places left and right records in unified rows and retains outdated records for hidden hunks', () => {
  const m = mount({ split: false })
  act(() => {
    for (const side of ['L', 'R'] as const) m.records.recordAgent({ source, comment: { ...selectReviewLines(file, side, 3, 4)!, body: side } })
    m.records.recordAgent({ source, comment: { ...selectReviewLines(file, 'R', 3, 4)!, hunk: 'old patch', body: 'Outdated' } })
  })
  expect(m.container.querySelectorAll('[data-forge-review-thread]')).toHaveLength(3)
  expect(m.getByText('Outdated')).toBeTruthy()
  fireEvent.click(m.line('L3'))
  fireEvent.click(m.getByRole('button', { name: 'Add comment' }))
  fireEvent.click(m.getByRole('button', { name: 'Cancel' }))
  for (const overrides of [{ binary: true }, { oversized: true }, { hunks: [] }]) {
    m.rerender(<DiffFile {...m.props} file={{ ...file, ...overrides }} />)
    expect(m.container.querySelectorAll('[data-forge-review-thread]')).toHaveLength(3)
  }
  m.rerender(<DiffFile {...m.props} large />)
  expect(m.container.querySelectorAll('[data-forge-review-thread]')).toHaveLength(3)
  expect(within(m.container).getByRole('button', { name: /changed lines/ })).toBeTruthy()
})

it('draws a file\'s highlighted lines in the same render, so a changed file never shows its previous text', () => {
  const code = (text: string): ForgeDiffFile => ({ ...file, path: 'a.ts', additions: 1, deletions: 0, status: 'added',
    hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: [`+${text}`] }] })
  const m = mount({ file: code('const value = old()'), split: false })
  const line = (): HTMLElement => m.code('R', 1)
  expect(line().textContent).toBe('const value = old()')
  expect(line().hasAttribute('data-diff-code')).toBe(true)

  m.rerender(<DiffFile {...m.props} file={code('const value = renewed()')} split={false} />)
  expect(line().textContent).toBe('const value = renewed()')
  expect(line().hasAttribute('data-diff-code')).toBe(true)
})

it('keeps a text selection across a render that leaves the file unchanged', () => {
  const m = mount({ file: { ...file, path: 'a.ts' } })
  const start = m.code('R', 3)
  const node = start.firstChild
  act(() => { document.getSelection()!.setBaseAndExtent(start, 0, start, start.childNodes.length) })
  const selected = document.getSelection()?.toString()
  expect(selected).toBe('new first')
  m.rerender(<DiffFile {...m.props} file={{ ...file, path: 'a.ts' }} wrap={false} />)
  expect(m.code('R', 3).firstChild).toBe(node)
  expect(document.getSelection()?.toString()).toBe(selected)
})

it('writes a left and a right comment at once, each under its own column of the row, and focuses an open range again', () => {
  const m = mount()
  const open = (name: string) => {
    fireEvent.click(m.line(name))
    fireEvent.click(m.getByRole('button', { name: 'Add comment' }))
    return m.getByRole('region', { name: `Comment on ${name}` })
  }
  const left = open('L3')
  const right = open('R3')
  const row = left.closest<HTMLElement>('[data-forge-notes]')!
  expect(right.closest('[data-forge-notes]')).toBe(row)
  const [leftCell, rightCell] = Array.from(row.children)
  expect(leftCell!.contains(left)).toBe(true)
  expect(rightCell!.contains(right)).toBe(true)
  // Each cell continues the background of its side's line.
  expect(leftCell!.className).toContain('del')
  expect(rightCell!.className).toContain('add')
  expect(m.line('L3').getAttribute('aria-pressed')).toBe('false')
  fireEvent.change(within(right).getByRole('textbox'), { target: { value: 'Draft' } })
  open('R3')
  expect(m.getAllByRole('region', { name: 'Comment on R3' })).toHaveLength(1)
  expect(document.activeElement).toBe(within(right).getByRole('textbox'))
  expect(within(right).getByRole<HTMLTextAreaElement>('textbox').value).toBe('Draft')
  fireEvent.click(within(left).getByRole('button', { name: 'Cancel' }))
  expect(m.queryByRole('region', { name: 'Comment on L3' })).toBeNull()
  expect(m.getByRole('region', { name: 'Comment on R3' })).toBe(right)
})

it('places side-by-side records in their columns and keeps an editor whose line stops drawing after the lines', () => {
  const m = mount()
  act(() => {
    for (const side of ['L', 'R'] as const) m.records.recordAgent({ source, comment: { ...selectReviewLines(file, side, 3, 4)!, body: side } })
  })
  const threads = Array.from(m.container.querySelectorAll<HTMLElement>('[data-forge-review-thread]'))
  expect(threads.map(thread => thread.closest('[data-forge-notes]'))).toEqual([threads[0]!.closest('[data-forge-notes]'), threads[0]!.closest('[data-forge-notes]')])
  const cells = Array.from(threads[0]!.closest('[data-forge-notes]')!.children)
  expect(threads.map(thread => cells.findIndex(cell => cell.contains(thread)))).toEqual([0, 1])
  // The added blank line has no old line, so the left cell of its row is empty.
  fireEvent.click(m.line('R5'))
  fireEvent.click(m.getByRole('button', { name: 'Add comment' }))
  const editor = m.getByRole('region', { name: 'Comment on R5' })
  const [emptyCell] = Array.from(editor.closest('[data-forge-notes]')!.children)
  expect(emptyCell!.className).toContain('empty')
  expect(emptyCell!.querySelector('[data-forge-comments]')!.childElementCount).toBe(0)
  const shorter = { ...file.hunks[0]!, newLines: 3, lines: file.hunks[0]!.lines.slice(0, -1) }
  m.rerender(<DiffFile {...m.props} file={{ ...file, hunks: [shorter] }} />)
  const code = m.container.querySelector('[data-review]')!
  const rows = Array.from(code.children)
  const moved = m.getByRole('region', { name: 'Comment on R5' })
  expect(moved.parentElement).toBe(code)
  expect(rows.indexOf(moved)).toBeGreaterThan(rows.findLastIndex(row => row.hasAttribute('data-diff-pair')))
})

it('labels the plus on the unified row that ends a right-side range', () => {
  const m = mount({ split: false })
  fireEvent.click(m.line('R4'))
  expect(m.getByRole('button', { name: 'Add comment' })).toBeTruthy()
  expect(m.hover('R4')).toBeNull()
  expect(m.plus('R3').getAttribute('data-review-add')).toBe('R3')
})

/** A plugin annotation on a range of one side, the whole file, or a change it was written on. */
function annotation(key: string, place: SourcedAnnotation['annotation']['place'], digest?: string): SourcedAnnotation {
  return { source: 'notes', annotation: { key, place, version: 1, ...digest === undefined ? {} : { digest } } }
}

/** File threads whose cards share inert actions. */
function lineThreads(lines: FileThreads['lines']): FileThreads {
  const actions: ThreadActions = {
    author: null, addToInput: () => true, openLink: vi.fn(), forge: 'github', readText: vi.fn(), inputFailed: vi.fn(), focused: null,
    writes: null,
  }
  return { lines, file: [], outdated: [], unresolved: lines.length, actions }
}

/** The annotation frames a section draws, in order. */
function frames(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll('[data-forge-annotation]')].map(element => element.getAttribute('data-forge-annotation'))
}

it('draws plugin annotations after the comments of their last line, in the column of their side, through the handler', () => {
  const m = mount({ annotationLimit: 10, annotations: [annotation('r4', { side: 'R', startLine: 3, endLine: 4 }), annotation('l3', { side: 'L', startLine: 3, endLine: 3 })] })
  const rendered = vi.mocked(m.props.handlers.annotation)
  expect(rendered.mock.calls.map(([path, item]) => `${path}:${item.annotation.key}`)).toEqual(['a.txt:l3', 'a.txt:r4'])
  const notes = m.container.querySelector('[data-forge-annotation="notes/l3"]')!.closest('[data-forge-notes]')!
  expect([...notes.children].findIndex(cell => cell.querySelector('[data-forge-annotation]') !== null)).toBe(0)
  const right = m.container.querySelector('[data-forge-annotation="notes/r4"]')!.closest('[data-forge-notes]')!
  expect([...right.children].findIndex(cell => cell.querySelector('[data-forge-annotation]') !== null)).toBe(1)

  m.rerender(<DiffFile {...m.props} split={false} />)
  expect(frames(m.container)).toEqual(['notes/l3', 'notes/r4'])
})

it('places annotations on the whole file first, on an earlier change in their own section, and counts those past the limit', () => {
  const m = mount({
    annotationLimit: 3,
    annotations: [
      annotation('file', 'file'), annotation('old', { side: 'R', startLine: 3, endLine: 3 }, 'other'), annotation('line', { side: 'R', startLine: 3, endLine: 3 }, 'digest'),
      annotation('extra', { side: 'R', startLine: 4, endLine: 4 }),
    ],
  })
  expect(frames(m.container)).toEqual(['notes/file', 'notes/line', 'notes/old'])
  expect(m.container.querySelector('[data-forge-outdated-annotations]')!.textContent).toContain('Annotations on an earlier change · 1')
  expect(m.container.querySelector('[data-forge-hidden-annotations]')!.textContent).toBe('1 more annotations in this file are not shown')
  m.rerender(<DiffFile {...m.props} annotationLimit={undefined} />)
  expect(frames(m.container)).toEqual([])
})

it('places annotations in the collapsed lines that hold them and after the lines when no row shows them', () => {
  const m = mount({ annotationLimit: 10, annotations: [annotation('gap', { side: 'R', startLine: 1, endLine: 1 }), annotation('later', { side: 'R', startLine: 40, endLine: 40 })] })
  const code = m.container.querySelector('[data-review]')!
  const rows = [...code.children]
  const gap = rows.findIndex(row => row.hasAttribute('data-forge-diff-gap'))
  expect(rows[gap + 1]?.getAttribute('data-forge-annotation')).toBe('notes/gap')
  expect(rows.at(-1)?.getAttribute('data-forge-annotation')).toBe('notes/later')

  // A new file has no lines after its hunk, so an annotation past them follows the lines.
  const added: ForgeDiffFile = { ...file, status: 'added', deletions: 0, additions: 2, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: ['+a', '+b'] }] }
  m.rerender(<DiffFile {...m.props} file={added} annotations={[annotation('past', { side: 'R', startLine: 9, endLine: 9 })]} />)
  expect([...m.container.querySelector('[data-review]')!.children].at(-1)?.getAttribute('data-forge-annotation')).toBe('notes/past')
})

it('folds the hunks a lens folds into one row that shows them, holding the threads and annotations on their lines', () => {
  const two: ForgeDiffFile = { ...file, additions: 4, deletions: 3, hunks: [file.hunks[0]!, { oldStart: 10, oldLines: 1, newStart: 11, newLines: 2, lines: ['-o', '+n', '+m'] }] }
  const thread = reviewThread({ path: 'a.txt' })
  const m = mount({
    file: two, folded: { hunks: new Set([1]), lens: 'Exports' }, annotationLimit: 10,
    annotations: [
      annotation('left', { side: 'L', startLine: 10, endLine: 10 }), annotation('right', { side: 'R', startLine: 12, endLine: 12 }),
      annotation('kept', { side: 'R', startLine: 3, endLine: 3 }), annotation('end', { side: 'R', startLine: 40, endLine: 40 }),
    ],
    threads: lineThreads([
      { thread, place: { kind: 'line', side: 'R', startLine: 11, endLine: 11 } },
      { thread: reviewThread({ path: 'a.txt', id: 'thread-end' as ForgeThreadId }), place: { kind: 'line', side: 'R', startLine: 40, endLine: 40 } },
    ]),
  })
  const fold = m.container.querySelector<HTMLElement>('[data-forge-lens-fold]')!
  expect(fold.getAttribute('data-forge-lens-fold')).toBe('1')
  expect(fold.textContent).toBe('1 changes unrelated to “Exports” foldedShow')
  const rows = [...m.container.querySelector('[data-review]')!.children]
  const at = rows.indexOf(fold)
  expect(rows[at + 1]?.hasAttribute('data-forge-thread')).toBe(true)
  expect(rows.slice(at + 2, at + 4).map(row => row.getAttribute('data-forge-annotation'))).toEqual(['notes/left', 'notes/right'])
  expect(m.container.querySelector('[data-old-line="10"]')).toBeNull()
  fireEvent.click(fold)
  expect(m.props.handlers.unfold).toHaveBeenCalledWith('a.txt')
})

it('keeps a hunk with an open comment form or a comment saved in the browser drawn when a lens would fold it', () => {
  const two: ForgeDiffFile = { ...file, additions: 4, deletions: 3, hunks: [file.hunks[0]!, { oldStart: 10, oldLines: 1, newStart: 11, newLines: 2, lines: ['-o', '+n', '+m'] }] }
  const folded = { hunks: new Set([1]), lens: 'Exports' }
  const m = mount({ file: two })
  fireEvent.click(m.line('R12'))
  fireEvent.click(m.getByRole('button', { name: 'Add comment' }))
  fireEvent.change(m.getByRole('textbox'), { target: { value: 'half written' } })
  m.rerender(<DiffFile {...m.props} file={two} folded={folded} />)
  expect(m.container.querySelector('[data-forge-lens-fold]')).toBeNull()
  expect((m.getByRole('textbox') as HTMLTextAreaElement).value).toBe('half written')

  // Once the form became a saved comment, its hunk still stays drawn, with the comment on its line.
  fireEvent.click(m.getByRole('button', { name: 'Add to input' }))
  m.rerender(<DiffFile {...m.props} file={two} folded={folded} />)
  expect(m.container.querySelector('[data-forge-lens-fold]')).toBeNull()
  expect(m.code('R', 12)).toBeTruthy()
  expect(m.container.querySelector('[data-forge-review-thread="agent"]')).not.toBeNull()

  // Without either, the hunk folds.
  localStorage.clear()
  const fresh = mount({ file: two, folded })
  expect(fresh.container.querySelector('[data-forge-lens-fold]')).not.toBeNull()
})

it('draws line annotations after a note that replaces the lines and lists the plugin rows of the file menu', () => {
  const m = mount({ file: { ...file, binary: true, hunks: [] }, annotationLimit: 10, annotations: [annotation('bin', { side: 'R', startLine: 1, endLine: 1 })] })
  expect(frames(m.container)).toEqual(['notes/bin'])
  vi.mocked(m.props.handlers.fileMenu).mockImplementation((_file, dismiss) => <button type="button" role="menuitem" onClick={dismiss}>Pin a note</button>)
  fireEvent.click(m.getByRole('button', { name: 'More actions for a.txt' }))
  fireEvent.click(within(document.body).getByRole('menuitem', { name: 'Pin a note' }))
  expect(vi.mocked(m.props.handlers.fileMenu).mock.calls[0]?.[0]).toBe(m.props.file)
  expect(within(document.body).queryByRole('menuitem', { name: 'Pin a note' })).toBeNull()
})

it('hands the comment text to a plugin action, keeping the form with the message it returns and closing it otherwise', async () => {
  const owners: ForgeCommentActionsProps[] = []
  const deliver = vi.fn<(body: string) => Promise<string | undefined>>().mockResolvedValueOnce('Not pinned').mockResolvedValueOnce(undefined)
  const m = mount()
  const review: ReviewActions = {
    ...m.props.review!,
    renderActions: (owner) => {
      owners.push({ target: { sessionId: 's' as never, source: { kind: 'local' } }, ...owner })
      return <button type="button" disabled={owner.empty || owner.busy} onClick={() => { owner.send(deliver) }}>Pin</button>
    },
  }
  m.rerender(<DiffFile {...m.props} review={review} />)
  fireEvent.click(m.line('R4'))
  fireEvent.click(m.getByRole('button', { name: 'Add comment' }))
  expect(owners.at(-1)).toMatchObject({ selection: { path: 'a.txt', side: 'R', startLine: 4, endLine: 4 }, empty: true, busy: false })
  fireEvent.change(m.getByRole('textbox', { name: 'Leave a comment…' }), { target: { value: 'Pin me' } })
  await act(async () => { fireEvent.click(m.getByRole('button', { name: 'Pin' })) })
  expect(deliver).toHaveBeenCalledWith('Pin me')
  expect(m.getByRole('alert').textContent).toBe('Not pinned')
  await act(async () => { fireEvent.click(m.getByRole('button', { name: 'Pin' })) })
  expect(m.queryByRole('region', { name: 'Comment on R4' })).toBeNull()
})

/** The row a saved comment follows in the side-by-side view: the row before the notes row that holds its card. */
function rowBefore(card: HTMLElement): Element {
  const row = card.closest('[data-forge-notes]')?.previousElementSibling
  if (row === null || row === undefined) throw new Error('the card follows a row')
  return row
}

it('moves a saved comment with its lines under their new numbers and tags it once one of them changed', () => {
  const m = mount()
  act(() => { m.records.recordAgent({ source, comment: { ...selectReviewLines(file, 'R', 3, 4)!, body: 'Moved' } }) })
  const hunk = file.hunks[0]!
  const shifted: ForgeDiffFile = { ...file, additions: 4, hunks: [{ ...hunk, newLines: 5, lines: ['+inserted', ...hunk.lines] }] }
  m.rerender(<DiffFile {...m.props} file={shifted} />)
  const moved = m.getByRole('region', { name: 'Comment on R4–5' })
  expect(within(moved).queryByText('Code updated')).toBeNull()
  expect(rowBefore(moved).querySelector('[data-new-line="5"]')).not.toBeNull()

  // The second commented line was rewritten: the comment names the lines it was written on and stays at their place.
  const changed: ForgeDiffFile = { ...file, hunks: [{ ...hunk, lines: [' same', '-old first', '-old last', '+new first', '+rewritten', '+'] }] }
  m.rerender(<DiffFile {...m.props} file={changed} />)
  const outdated = m.getByRole('region', { name: 'Comment on R3–4' })
  expect(within(outdated).getByText('Code updated')).toBeTruthy()
  expect(rowBefore(outdated).querySelector('[data-new-line="4"]')).not.toBeNull()
})

it('puts saved comments whose place no row draws after the collapsed or folded lines that hold it, else after the lines, by line', () => {
  const two: ForgeDiffFile = { ...file, additions: 4, deletions: 3, hunks: [file.hunks[0]!, { oldStart: 20, oldLines: 1, newStart: 21, newLines: 2, lines: ['-o', '+n', '+m'] }] }
  const gone = (side: 'L' | 'R', line: number, body: string) => ({ source, comment: { path: 'a.txt', side, startLine: line, endLine: line, hunk: 'gone', body } })
  const m = mount({ file: two, split: false })
  act(() => {
    m.records.recordAgent(gone('R', 12, 'Later'))
    m.records.recordAgent(gone('R', 10, 'Earlier'))
    m.records.recordAgent(gone('L', 9, 'Old side'))
  })
  const bodies = (from: Element | undefined): (string | undefined)[] => {
    const found: (string | undefined)[] = []
    for (let row = from?.nextElementSibling; row?.hasAttribute('data-forge-review-thread') === true; row = row.nextElementSibling) {
      found.push(row.querySelector('[class*="plain"]')?.textContent ?? undefined)
    }
    return found
  }
  // The unchanged lines between the two hunks hold all three places.
  const gaps = (): Element[] => [...m.container.querySelectorAll('[data-forge-diff-gap]')]
  expect(bodies(gaps()[1])).toEqual(['Old side', 'Earlier', 'Later'])
  expect(m.getAllByText('Code updated')).toHaveLength(3)

  // A lens that folds both hunks folds the lines between them too, and the comments follow the fold.
  m.rerender(<DiffFile {...m.props} file={two} split={false} folded={{ hunks: new Set([0, 1]), lens: 'Exports' }} />)
  expect(bodies(m.container.querySelector('[data-forge-lens-fold]') ?? undefined)).toEqual(['Old side', 'Earlier', 'Later'])

  // A new file has no lines after its hunk, so a place past them follows the lines.
  const added: ForgeDiffFile = { ...file, status: 'added', deletions: 0, additions: 2, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: ['+a', '+b'] }] }
  m.rerender(<DiffFile {...m.props} file={added} split={false} />)
  const rows = [...m.container.querySelector('[data-review]')!.children]
  expect(rows.slice(-2).map(row => row.querySelector('[class*="plain"]')?.textContent)).toEqual(['Earlier', 'Later'])
})

it('tags a comment draft kept in the browser once its hunk or the head changed and then offers no move into the review', () => {
  const change = { kind: 'change' as const, url: 'https://github.com/o/r/pull/1', headSha: 'a', commits: null }
  localStorage.setItem('draft-place', JSON.stringify({
    comments: [{ source: change, comment: { ...selectReviewLines(file, 'R', 3, 4)!, body: 'Draft' } }], records: [], body: '', event: 'comment', uncertain: null,
  }))
  const records = new ReviewQueue('draft-place')
  const queue = vi.fn<NonNullable<ReviewActions['queue']>>()
  const review = (headSha: string): ReviewActions => ({ source: { ...change, headSha }, addToInput: () => true, records, queue })
  const m = mount({ review: review('a') })
  expect(m.getByRole('button', { name: 'Start review' })).toBeTruthy()
  expect(m.queryByText('Code updated')).toBeNull()

  // The same lines at another head: the draft keeps its line, and it can no longer be published as written.
  m.rerender(<DiffFile {...m.props} review={review('b')} />)
  const draft = m.getByRole('region', { name: 'Comment on R3–4' })
  expect(within(draft).getByText('Code updated')).toBeTruthy()
  expect(m.queryByRole('button', { name: 'Start review' })).toBeNull()
  expect(rowBefore(draft).querySelector('[data-new-line="4"]')).not.toBeNull()
})
