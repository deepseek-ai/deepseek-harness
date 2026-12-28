// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives/client'
import { readTextSelection as capture, selectedText as serializeSelection } from '../src/client/chat/text-selection.ts'
import type { ReadMarkdown, TextSelection } from '../src/client/chat/text-selection.ts'

const selectionRef: NonNullable<primitives.MarkdownDelegateProviderProps['selectionRef']> = { current: null }

beforeEach(() => {
  render(<primitives.MarkdownDelegateProvider selectionRef={selectionRef}>{null}</primitives.MarkdownDelegateProvider>)
})

const readMarkdown: ReadMarkdown = (source, range) => selectionRef.current!.readText(source, range)

function readTextSelection(root: HTMLElement, selection: Selection | null) {
  return capture(root, selection, readMarkdown)
}

function selectedText(selection: TextSelection) {
  return serializeSelection(selection, readMarkdown)
}

function readSelection(root: HTMLElement, selection: Selection | null) {
  const result = readTextSelection(root, selection)
  return result === null ? null : { text: selectedText(result) }
}

const markdownLabels = {
  code: { copyLabel: 'Copy', copiedLabel: 'Copied' },
  footnotes: 'Footnotes',
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('quote selection', () => {
  it('limits the selection walk to the shared ancestor of the selected text', () => {
    const view = render(
      <div data-chat-turn="1">
        <div data-text-interaction-source="">
          <p>before</p><p>some <strong>bold</strong> text</p><p>after</p>
        </div>
      </div>,
    )
    const strong = view.container.querySelector('strong')!
    const range = document.createRange()
    range.selectNodeContents(strong.firstChild!)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const walk = vi.spyOn(document, 'createTreeWalker')
    expect(readSelection(view.container, selection)).toEqual({ text: '**bold**' })
    expect(walk.mock.calls[0]?.[0]).toBe(strong)

    range.setStart(strong.previousSibling!, 0)
    expect(readSelection(view.container, selection)).toEqual({ text: 'some **bold**' })
    expect(walk.mock.calls[1]?.[0]).toBe(strong.parentElement)
  })

  it('keeps the enclosing SVG as the first endpoint when selecting part of its text', () => {
    const view = render(
      <div data-chat-turn="1">
        <div data-text-interaction-source=""><p><svg><text>abc</text></svg>after</p></div>
      </div>,
    )
    const paragraph = view.container.querySelector('p')!
    const text = paragraph.querySelector('text')!.firstChild!
    const range = document.createRange()
    range.setStart(text, 1)
    range.setEnd(text, 3)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const result = readTextSelection(view.container, selection)!
    expect(result.range.startContainer).toBe(paragraph)
    expect(result.range.startOffset).toBe(0)
    expect(selectedText(result)).toBe('abc')
  })

  it('trims a single Assistant source once and serializes each unchanged slice once per selection', () => {
    const view = render(
      <div data-chat-turn="1">
        <div data-text-interaction-source=""><strong>first</strong></div>
        <div data-text-interaction-source="">middle</div>
        <div data-text-interaction-source="">last</div>
      </div>,
    )
    const root = view.container
    const sources = root.querySelectorAll('[data-text-interaction-source]')
    const range = document.createRange()
    range.selectNodeContents(root.querySelector('strong')!.firstChild!)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const serialize = vi.spyOn(selectionRef.current!, 'readText')
    const walk = vi.spyOn(document, 'createTreeWalker')
    expect(readSelection(root, selection)).toEqual({ text: '**first**' })
    expect(serialize).toHaveBeenCalledTimes(1)
    expect(walk).toHaveBeenCalledTimes(1)

    range.setEnd(sources[2]!.firstChild!, 4)
    serialize.mockClear()
    const captured = readTextSelection(root, selection)!
    expect(selectedText(captured)).toBe('**first**\n\nmiddle\n\nlast')
    expect(serialize).toHaveBeenCalledTimes(3)
    sources[1]!.textContent = 'updated'
    expect(selectedText(captured)).toBe('**first**\n\nupdated\n\nlast')
    expect(readSelection(root, selection)).toEqual({ text: '**first**\n\nupdated\n\nlast' })
  })

  it('omits unselectable edges from the final Markdown even when the original slice includes them', () => {
    const view = render(
      <div data-chat-turn="1">
        <div data-text-interaction-source=""><span style={{ userSelect: 'none' }}>intro</span>first</div>
        <div data-text-interaction-source="">last<span style={{ userSelect: 'none' }}>outro</span></div>
      </div>,
    )
    const root = view.container
    const sources = root.querySelectorAll('[data-text-interaction-source]')
    const range = document.createRange()
    range.selectNodeContents(sources[0]!)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toEqual({ text: 'first' })
    range.setEnd(sources[1]!, 2)
    expect(readSelection(root, selection)).toEqual({ text: 'first\n\nlast' })
    range.selectNodeContents(sources[0]!.firstChild!)
    expect(readSelection(root, selection)).toBeNull()
  })

  it('extracts one source block and omits Markdown control copy', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <span>Hello </span>
          <button type="button">Copy</button>
          <span>world</span>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.selectNodeContents(sourceRoot)
    range.getBoundingClientRect = () => ({ left: 10, top: 20, width: 30, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toMatchObject({
      text: 'Hello world',
    })
  })

  it('scopes selections to a single User bubble or single Assistant Turn (prose Markdown vs detail plain text)', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-chat-turn="1" data-chat-flow-kind="user">
          <div data-message-bubble="" data-text-interaction-source="">**user literal**</div>
        </div>
        <div data-chat-turn="1" data-chat-flow-kind="turn-process">
          <button type="button" style={{ userSelect: 'none' }}>已完成，用时 3 秒</button>
        </div>
        <div data-chat-turn="1" data-variant="think">
          <div data-text-interaction-source="">internal thought</div>
        </div>
        <div data-chat-turn="1">
          <div data-text-interaction-source="">step one</div>
        </div>
        <div data-chat-group-key="g1" data-chat-turn="1" hidden>
          <button type="button" style={{ userSelect: 'none' }}>Ran bash</button>
          <div data-chat-turn="1" data-variant="think"><div data-group-thought="">group thought</div></div>
          <div data-chat-turn="1" data-open="">
            <div data-disclosure-header="" style={{ userSelect: 'none' }}>运行命令 · Recompile</div>
            <div data-tool="">{'line 1\n    line 2'}</div>
          </div>
        </div>
        <div data-chat-turn="1">
          <button type="button" style={{ visibility: 'hidden' }}>Hidden placeholder</button>
          <span style={{ visibility: 'hidden' }}>hidden note</span>
          {'   '}
          <div data-text-interaction-source=""><pre style={{ whiteSpace: 'pre-wrap' }}>{'return 0;'}</pre></div>
        </div>
        <div data-actions="" style={{ userSelect: 'none' }}><button type="button">Share</button><span>2026-12-22 21:00</span></div>
        <div data-chat-turn="2">
          <div data-text-interaction-source="">next turn reply</div>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sources = view.container.querySelectorAll<HTMLElement>('[data-text-interaction-source]')
    // sources: [0]=user(turn 1), [1]=think(turn 1), [2]=step one(turn 1), [3]=code step(turn 1), [4]=next turn(turn 2)
    const selection = window.getSelection()!
    const range = document.createRange()

    // Contiguous assistant steps in Turn 1 join cleanly as prose Markdown
    range.setStart(sources[2]!.firstChild!, 0)
    range.setEnd(sources[3]!.querySelector('pre')!.firstChild!, 'return 0;'.length)
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toEqual({
      text: 'step one\n\n```\nreturn 0;\n```',
    })

    // User bubble cannot cross into assistant prose even in the same Turn 1, nor across turns
    range.setStart(sources[0]!.firstChild!, 0)
    range.setEnd(sources[2]!.firstChild!, 4)
    expect(readSelection(root, selection)).toBeNull()

    // Non-bubble user boundaries (e.g. command-input / question-reply) reject selections starting in them
    const cmdInput = document.createElement('div')
    cmdInput.setAttribute('data-chat-turn', '1')
    cmdInput.setAttribute('data-command-input', '')
    cmdInput.textContent = '/goal ship it'
    root.insertBefore(cmdInput, root.firstChild)
    range.selectNodeContents(cmdInput)
    expect(readSelection(root, selection)).toBeNull()
    cmdInput.remove()

    // Assistant prose in Turn 1 cannot cross into Turn 2
    range.setStart(sources[2]!.firstChild!, 0)
    range.setEnd(sources[4]!.firstChild!, 4)
    expect(readSelection(root, selection)).toBeNull()

    // Sources without a non-empty `data-chat-turn` attribute stay single-source only
    const unturned = document.createElement('div')
    unturned.setAttribute('data-chat-turn', '')
    unturned.innerHTML = '<div data-text-interaction-source="">a</div><div data-text-interaction-source="">b</div>'
    root.append(unturned)
    const unturnedSources = unturned.querySelectorAll<HTMLElement>('[data-text-interaction-source]')
    range.setStart(unturnedSources[0]!.firstChild!, 0)
    range.setEnd(unturnedSources[1]!.firstChild!, 1)
    expect(readSelection(root, selection)).toBeNull()

    // Standalone unturned `[data-variant="think"]` source extracts detail plain text and rejects while running or blank
    const unturnedThink = document.createElement('div')
    unturnedThink.setAttribute('data-variant', 'think')
    unturnedThink.innerHTML = '<div data-text-interaction-source="">solo thought</div>'
    root.append(unturnedThink)
    const soloThinkSource = unturnedThink.querySelector<HTMLElement>('[data-text-interaction-source]')!
    range.selectNodeContents(soloThinkSource)
    expect(readSelection(root, selection)).toEqual({ text: 'solo thought' })
    const blankToStr = vi.spyOn(selection, 'toString').mockReturnValueOnce('   \n  ')
    expect(readSelection(root, selection)).toBeNull()
    blankToStr.mockRestore()
    unturnedThink.setAttribute('data-state', 'running')
    expect(readSelection(root, selection)).toBeNull()
    unturnedThink.remove()
    unturned.remove()

    // Expanding the intermediate tool group (`hidden = false`) still extracts ONLY assistant prose Markdown, skipping tool details
    const toolGroup = root.querySelector<HTMLElement>('[data-chat-group-key="g1"]')!
    toolGroup.hidden = false
    range.setStart(sources[2]!.firstChild!, 0)
    range.setEnd(sources[3]!.querySelector('pre')!.firstChild!, 'return 0;'.length)
    expect(readSelection(root, selection)).toEqual({
      text: 'step one\n\n```\nreturn 0;\n```',
    })

    // Pure detail selection inside expanded tool output or across thinking + tool output in the same Turn uses `selection.toString()`
    const toolText = toolGroup.querySelector<HTMLElement>('[data-tool]')!.firstChild!
    range.setStart(toolText, 0)
    range.setEnd(toolText, toolText.textContent!.length)
    expect(readSelection(root, selection)).toEqual({ text: 'line 1\n    line 2' })

    // Crossing `think` + `step one` prose + `tool` in the same Turn extracts ONLY `step one` prose Markdown
    range.setStart(sources[1]!.firstChild!, 0)
    range.setEnd(toolText, toolText.textContent!.length)
    expect(readSelection(root, selection)).toEqual({ text: 'step one' })

    // Crossing multiple detail blocks (`group thought` + `tool output`) with zero prose in between merges via `selection.toString()`
    const groupThoughtText = toolGroup.querySelector<HTMLElement>('[data-group-thought]')!.firstChild!
    range.setStart(groupThoughtText, 0)
    range.setEnd(toolText, toolText.textContent!.length)
    const crossDetailToStr = vi.spyOn(selection, 'toString').mockReturnValueOnce('\r\ngroup thought\r\nline 1\n    line 2\n')
    expect(readSelection(root, selection)).toEqual({ text: 'group thought\nline 1\n    line 2' })
    crossDetailToStr.mockRestore()

    const emptyDetailToStr = vi.spyOn(selection, 'toString').mockReturnValueOnce('\n   \n')
    expect(readSelection(root, selection)).toBeNull()
    emptyDetailToStr.mockRestore()

    // Detail selection rejects while streaming/running, across Turns, or on non-detail unmarked text
    toolGroup.setAttribute('data-state', 'running')
    expect(readSelection(root, selection)).toBeNull()
    toolGroup.removeAttribute('data-state')

    const unmarkedStep = document.createElement('div')
    unmarkedStep.setAttribute('data-chat-turn', '1')
    unmarkedStep.textContent = 'interrupted unmarked prose'
    root.insertBefore(unmarkedStep, toolGroup)
    range.setStart(unmarkedStep.firstChild!, 0)
    range.setEnd(toolText, 6)
    expect(readSelection(root, selection)).toBeNull()
    const unmarkedVisual = document.createElement('img')
    unmarkedVisual.setAttribute('src', 'https://example.com/v.png')
    unmarkedStep.replaceChildren(unmarkedVisual)
    range.selectNode(unmarkedVisual)
    expect(readSelection(root, selection)).toBeNull()
    unmarkedStep.remove()

    const detailImg = document.createElement('img')
    detailImg.setAttribute('src', 'https://example.com/tool.png')
    toolGroup.querySelector('[data-open]')!.append(detailImg)
    range.setStart(toolText, 0)
    range.setEndAfter(detailImg)
    expect(readSelection(root, selection)).toEqual({ text: 'line 1\n    line 2' })
    detailImg.remove()

    // Detail selection spanning across another Turn's element (`turnOf !== turn`) rejects cleanly
    const gapNonTurn = document.createElement('div')
    gapNonTurn.setAttribute('data-chat-turn', '2')
    gapNonTurn.setAttribute('data-variant', 'think')
    gapNonTurn.textContent = 'other turn detail'
    toolGroup.insertBefore(gapNonTurn, toolGroup.querySelector('[data-open]'))
    range.setStart(groupThoughtText, 0)
    range.setEnd(toolText, 6)
    expect(readSelection(root, selection)).toBeNull()
    gapNonTurn.remove()

    // Interleaved steering user bubble inside Turn 1 blocks crossing, while offset-0 triple-click before steering clamps cleanly
    const hiddenSteering = document.createElement('div')
    hiddenSteering.hidden = true
    hiddenSteering.setAttribute('data-chat-turn', '1')
    hiddenSteering.setAttribute('data-chat-flow-kind', 'steering')
    hiddenSteering.textContent = 'hidden steering'
    const unselectableUserChrome = document.createElement('div')
    unselectableUserChrome.setAttribute('data-chat-turn', '1')
    unselectableUserChrome.setAttribute('data-pending-steering', '')
    unselectableUserChrome.style.userSelect = 'none'
    unselectableUserChrome.textContent = 'pending chrome'
    const steeringRow = document.createElement('div')
    steeringRow.setAttribute('data-chat-turn', '1')
    steeringRow.setAttribute('data-chat-flow-kind', 'steering')
    steeringRow.innerHTML = '<div data-message-bubble="" data-text-interaction-source="">steer input</div>'
    root.insertBefore(hiddenSteering, toolGroup)
    root.insertBefore(unselectableUserChrome, toolGroup)
    root.insertBefore(steeringRow, toolGroup)
    range.setStart(sources[2]!.firstChild!, 0)
    range.setEnd(sources[3]!.querySelector('pre')!.firstChild!, 'return 0;'.length)
    expect(readSelection(root, selection)).toBeNull()
    range.setStart(sources[2]!.firstChild!, 0)
    range.setEnd(steeringRow, 0)
    expect(readSelection(root, selection)).toEqual({ text: 'step one' })
    range.setEnd(steeringRow.querySelector('[data-message-bubble]')!.firstChild!, 5)
    expect(readSelection(root, selection)).toBeNull()
    const turnRootForCollapse = document.createElement('div')
    turnRootForCollapse.setAttribute('data-chat-turn', '1')
    const innerSteer = document.createElement('div')
    innerSteer.setAttribute('data-chat-flow-kind', 'steering')
    innerSteer.innerHTML = '<div data-message-bubble="">s</div>'
    turnRootForCollapse.append(document.createElement('span'), innerSteer)
    document.body.append(turnRootForCollapse)
    const collapseAtUserRange = document.createRange()
    collapseAtUserRange.setStart(turnRootForCollapse, 1)
    collapseAtUserRange.setEnd(innerSteer, 0)
    selection.removeAllRanges()
    selection.addRange(collapseAtUserRange)
    expect(readSelection(turnRootForCollapse, selection)).toBeNull()
    turnRootForCollapse.remove()
    selection.removeAllRanges()
    selection.addRange(range)
    steeringRow.remove()
    hiddenSteering.remove()
    unselectableUserChrome.remove()

    // Streaming prose block inside the same Turn blocks prose selection when overlapped, while offset-0 touch clamps cleanly
    const streamingStep = document.createElement('div')
    streamingStep.setAttribute('data-chat-turn', '1')
    streamingStep.setAttribute('data-streaming', '')
    streamingStep.textContent = 'live tokens...'
    root.insertBefore(streamingStep, view.container.querySelector('[data-actions]'))
    range.setStart(sources[3]!.querySelector('pre')!.firstChild!, 0)
    range.setEnd(streamingStep, 0)
    expect(readSelection(root, selection)).toEqual({ text: '```\nreturn 0;\n```' })
    range.setEnd(streamingStep.firstChild!, 4)
    expect(readSelection(root, selection)).toBeNull()
    streamingStep.remove()

    toolGroup.hidden = true

    // Triple-click clamping past an unselectable clock row (`user-select: none`) on a single user bubble succeeds
    const clockRow = document.createElement('div')
    clockRow.style.userSelect = 'none'
    clockRow.textContent = '2026-12-22 21:00'
    sources[0]!.parentElement!.append(clockRow)
    range.setStart(sources[0]!.firstChild!, 0)
    range.setEnd(root.querySelectorAll('[data-chat-turn="1"]')[1]!, 0)
    expect(readSelection(root, selection)).toEqual({ text: '**user literal**' })

    // Re-enabled `user-select: text` or `visibility: visible` inside a hidden/unselectable wrapper rejects as real tail text
    const reenabled = document.createElement('span')
    reenabled.style.userSelect = 'text'
    reenabled.textContent = 'selectable tail'
    clockRow.append(reenabled)
    range.setStart(sources[0]!.firstChild!, 0)
    range.setEnd(reenabled.firstChild!, 4)
    expect(readSelection(root, selection)).toBeNull()
    clockRow.remove()

    const visOverride = document.createElement('div')
    visOverride.style.visibility = 'hidden'
    visOverride.innerHTML = '<span style="visibility: visible">visible child</span>'
    root.insertBefore(visOverride, view.container.querySelector('[data-actions]'))
    range.setStart(sources[3]!.querySelector('pre')!.firstChild!, 0)
    range.setEnd(visOverride.querySelector('span')!.firstChild!, 7)
    expect(readSelection(root, selection)).toBeNull()
    visOverride.remove()

    // Crossing from multi-source selection to offset 0 of a trailing step clamps cleanly to the selected steps
    const stepThreeWrap = document.createElement('div')
    stepThreeWrap.setAttribute('data-chat-turn', '1')
    stepThreeWrap.innerHTML = '<div data-text-interaction-source="">step three</div>'
    root.insertBefore(stepThreeWrap, view.container.querySelector('[data-actions]'))
    const stepThree = stepThreeWrap.querySelector<HTMLElement>('[data-text-interaction-source]')!
    range.setStart(sources[2]!.firstChild!, 0)
    range.setEnd(stepThree, 0)
    expect(readSelection(root, selection)).toEqual({ text: 'step one\n\n```\nreturn 0;\n```' })
    range.setEnd(stepThree.firstChild!, 0)
    expect(readSelection(root, selection)).toEqual({ text: 'step one\n\n```\nreturn 0;\n```' })
    stepThreeWrap.remove()

    // Multi-source selection starting or ending inside a nested `[data-text-interaction-source]` child rejects
    const nestedSource = document.createElement('span')
    nestedSource.setAttribute('data-text-interaction-source', '')
    nestedSource.textContent = 'embedded widget'
    sources[3]!.append(nestedSource)
    range.setStart(sources[2]!.firstChild!, 0)
    range.setEnd(nestedSource.firstChild!, 8)
    expect(readSelection(root, selection)).toBeNull()
    nestedSource.remove()
    const nestedLead = document.createElement('span')
    nestedLead.setAttribute('data-text-interaction-source', '')
    nestedLead.textContent = 'lead widget'
    sources[2]!.prepend(nestedLead)
    range.setStart(nestedLead.firstChild!, 0)
    range.setEnd(sources[3]!.querySelector('pre')!.firstChild!, 6)
    expect(readSelection(root, selection)).toBeNull()
    nestedLead.remove()

    // Triple-click clamping past the last participating step when only `user-select: none` actions follow
    range.setStart(sources[2]!.firstChild!, 0)
    range.setEnd(view.container.querySelector('[data-actions]')!, 1)
    expect(readSelection(root, selection)).toEqual({
      text: 'step one\n\n```\nreturn 0;\n```',
    })
    // Extending into Turn 2 rejects
    range.setEnd(sources[4]!.firstChild!, 4)
    expect(readSelection(root, selection)).toBeNull()

    // Selecting within `[data-variant="think"]` extracts detail text, while crossing into same-Turn prose extracts ONLY prose Markdown
    range.setStart(sources[1]!.firstChild!, 0)
    range.setEnd(sources[1]!.firstChild!, 8)
    expect(readSelection(root, selection)).toEqual({ text: 'internal' })
    range.setEnd(sources[2]!.firstChild!, 4)
    expect(readSelection(root, selection)).toEqual({ text: 'step' })

    // Direct `selectedText` calls cover empty detail fallback and empty multi-source tuples
    const emptyOne = document.createElement('div')
    emptyOne.setAttribute('data-text-interaction-source', '')
    emptyOne.innerHTML = '<button type="button">Copy</button>'
    const emptyTwo = document.createElement('div')
    emptyTwo.setAttribute('data-text-interaction-source', '')
    emptyTwo.innerHTML = '<button type="button">More</button>'
    root.append(emptyOne, emptyTwo)
    const emptyRange = document.createRange()
    emptyRange.setStartBefore(emptyOne)
    emptyRange.setEndAfter(emptyTwo)
    expect(selectedText({ source: emptyOne, sources: [emptyOne, emptyTwo], range: emptyRange })).toBeNull()
    expect(selectedText({ mode: 'detail', source: emptyOne, range: emptyRange })).toBeNull()
    emptyOne.remove()
    emptyTwo.remove()

    // Adjacent image-only, `<hr>`-only, or glyphless KaTeX trailing step in the same Turn is never clamped away
    const imgWrap = document.createElement('div')
    imgWrap.setAttribute('data-chat-turn', '1')
    imgWrap.innerHTML = '<div data-text-interaction-source=""><img alt="diagram" src="https://example.com/d.png"></div>'
    const hrWrap = document.createElement('div')
    hrWrap.setAttribute('data-chat-turn', '1')
    hrWrap.innerHTML = '<div data-text-interaction-source=""><hr></div>'
    const ruleKatexWrap = document.createElement('div')
    ruleKatexWrap.setAttribute('data-chat-turn', '1')
    ruleKatexWrap.innerHTML = '<div data-text-interaction-source=""><span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">\\rule{1em}{1em}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true"><span></span></span></span></div>'
    root.insertBefore(imgWrap, view.container.querySelector('[data-actions]'))
    root.insertBefore(hrWrap, view.container.querySelector('[data-actions]'))
    root.insertBefore(ruleKatexWrap, view.container.querySelector('[data-actions]'))
    const imgProse = imgWrap.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const hrProse = hrWrap.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const katexProse = ruleKatexWrap.querySelector<HTMLElement>('[data-text-interaction-source]')!
    range.setStart(sources[3]!.querySelector('pre')!.firstChild!, 0)
    range.setEnd(katexProse, katexProse.childNodes.length)
    expect(readSelection(root, selection)).toEqual({
      text: '```\nreturn 0;\n```\n\n![diagram](https://example.com/d.png)\n\n---\n\n$\\rule{1em}{1em}$',
    })
    range.setStart(imgProse, 0)
    range.setEnd(hrProse, hrProse.childNodes.length)
    expect(readSelection(root, selection)).toEqual({
      text: '![diagram](https://example.com/d.png)\n\n---',
    })
    // Triple-clicking a paragraph right above a CodeBlock (`endContainer = <pre>, endOffset = 0`)
    // trims past the unselectable code banner back into `<p>` so `<pre>`'s scrollport never clips the Quote pill
    const paraBeforeCode = render(
      <div data-chat-flow="">
        <div data-chat-turn="1">
          <div data-text-interaction-source="">
            <div style={{ userSelect: 'none' }}>leading banner</div>
            <p>Compiled <code><button type="button" style={{ userSelect: 'text' }}>hello.cpp</button></code> output:</p>
            <div className="fenceSeat">
              <div style={{ userSelect: 'none' }}>
                <div data-text-interaction-exclude="">code</div>
                <button type="button"><svg viewBox="0 0 4 4" /></button>
              </div>
              <pre style={{ overflowX: 'auto' }}><code>Hello, World!</code></pre>
            </div>
          </div>
        </div>
        <div data-chat-turn="1">
          <div data-text-interaction-source="">
            <img alt="ignored" src="https://example.com/u.png" style={{ userSelect: 'none' }} />
            <a href="https://example.com"><svg viewBox="0 0 4 4" /></a>
            <div data-diagram=""><svg viewBox="0 0 8 8"><path d="M0 0L8 8" /></svg></div>
            <hr />
          </div>
        </div>
      </div>,
    )
    const pbcRoot = paraBeforeCode.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const pbcSources = paraBeforeCode.container.querySelectorAll<HTMLElement>('[data-text-interaction-source]')
    const pbcPara = pbcSources[0]!.querySelector('p')!
    const pbcPre = pbcSources[0]!.querySelector('pre')!
    const pbcRange = document.createRange()
    pbcRange.setStart(pbcSources[0]!, 0)
    pbcRange.setEnd(pbcPre, 0)
    selection.removeAllRanges()
    selection.addRange(pbcRange)
    const trimmedSingle = readTextSelection(pbcRoot, selection)!
    expect(pbcPara.contains(trimmedSingle.range.startContainer)).toBe(true)
    expect(pbcPara.contains(trimmedSingle.range.endContainer)).toBe(true)
    expect(pbcPre.contains(trimmedSingle.range.endContainer)).toBe(false)
    expect(selectedText(trimmedSingle)).toBe('Compiled `hello.cpp` output:')

    // Multi-source drag starting at trailing offset of `step1` (0 chars in step1) into `step2`'s standalone `<svg>` drops empty `step1`
    pbcRange.setStart(pbcSources[0]!, pbcSources[0]!.childNodes.length)
    pbcRange.setEnd(pbcSources[1]!, pbcSources[1]!.childNodes.length)
    const droppedFirst = readTextSelection(pbcRoot, selection)!
    expect(droppedFirst.source).toBe(pbcSources[1])
    expect(droppedFirst.sources).toEqual([pbcSources[1]])

    // Partial `<pre>` whitespace selection preserves preformatted whitespace
    const wsPre = document.createElement('pre')
    wsPre.textContent = '   '
    pbcSources[0]!.append(wsPre)
    pbcRange.selectNodeContents(wsPre)
    expect(readTextSelection(pbcRoot, selection)).not.toBeNull()
    paraBeforeCode.unmount()

    // Visible standalone `<img>` outside sources after the last step blocks trailing clamping while hidden `<img>` is ignored
    const hiddenImg = document.createElement('img')
    hiddenImg.hidden = true
    hiddenImg.setAttribute('src', 'https://example.com/hidden.png')
    root.insertBefore(hiddenImg, view.container.querySelector('[data-actions]'))
    const trailingImg = document.createElement('img')
    trailingImg.setAttribute('src', 'https://example.com/outside.png')
    root.insertBefore(trailingImg, view.container.querySelector('[data-actions]'))
    range.setStart(katexProse, 0)
    range.setEndAfter(trailingImg)
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toBeNull()
  })

  it.each([
    { kind: 'plain text', content: 'last', text: 'last' },
    { kind: 'a soft break', content: 'hello\nworld', text: 'hello world' },
    { kind: 'a hard break', content: <>first<br />second</>, text: 'first\\\nsecond' },
    { kind: 'hidden text', content: <>start<span hidden>hidden</span>end</>, text: 'startend' },
    { kind: 'inline Markdown', content: <>see <a href="https://example.com">docs</a> and <code>flag</code></>, text: 'see [docs](https://example.com) and `flag`' },
  ])('clamps $kind before folded tools at offset 0 and joins when crossing into the next same-Turn prose reply', ({ content, text }) => {
    const view = render(
      <div data-chat-turn="1">
        <div data-text-interaction-source=""><p>first</p><p>{content}</p></div>
        <div hidden>tool output</div>
        <div style={{ display: 'none' }}>collapsed CSS block</div>
        <div style={{ visibility: 'hidden' }}>invisible spacer</div>
        <div aria-hidden="true">decorative divider</div>
        <div data-text-interaction-source=""><span className="katex"><span className="katex-mathml">x</span><span className="katex-html" aria-hidden="true">next</span></span></div>
        <div data-tool-card="">visible tool card</div>
      </div>,
    )
    const nextVisible = view.container.querySelector('.katex-html')!.firstChild!
    const range = document.createRange()
    range.setStart(view.container.querySelector('p:last-child')!.firstChild!, 0)
    range.setEnd(nextVisible, 0)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(view.container, selection)).toEqual({ text })
    expect(range.endContainer).toBe(nextVisible)
    range.setEnd(nextVisible, 1)
    expect(readSelection(view.container, selection)).toEqual({ text: `${text}\n\nnext` })
    range.setEnd(view.container.querySelector('[data-tool-card]')!.firstChild!, 7)
    expect(readSelection(view.container, selection)).toEqual({ text: `${text}\n\nnext` })
  })

  it('ends a selection at its source only when no text follows the source end', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source=""><p>first</p><p>last line.</p></div>
        {'\n'}
        <div data-actions=""><button type="button">Copy</button></div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.setStart(sourceRoot.lastChild!.firstChild!, 0)
    range.setEnd(view.container.querySelector('[data-actions]')!, 0)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const result = readTextSelection(root, selection)!
    expect(result.range.endContainer).toBe(sourceRoot)
    expect(selectedText(result)).toBe('last line.')

    range.setEnd(view.container.querySelector('button')!.firstChild!, 4)
    expect(readSelection(root, selection)).toBeNull()

    range.setStart(sourceRoot, sourceRoot.childNodes.length)
    range.setEnd(view.container.querySelector('[data-actions]')!, 0)
    expect(readSelection(root, selection)).toBeNull()

    const nested = document.createElement('span')
    nested.setAttribute('data-text-interaction-source', '')
    nested.textContent = 'nested'
    sourceRoot.append(nested)
    range.setEnd(nested.firstChild!, 3)
    expect(readSelection(root, selection)).toBeNull()
  })

  it('keeps one visible newline for the Markdown hard-break DOM pair', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <span>first</span><br />{'\n'}<span>second</span>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.selectNodeContents(sourceRoot)
    range.getBoundingClientRect = () => ({ left: 50, top: 60, width: 20, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const candidate = readSelection(root, selection)
    expect(candidate).toMatchObject({
      text: 'first\\\nsecond',
    })
  })

  it('projects Markdown soft line breaks as visible spaces', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source=""><p>{'hello\nworld'}</p></div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.selectNodeContents(sourceRoot)
    range.getBoundingClientRect = () => ({ left: 50, top: 60, width: 20, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toMatchObject({ text: 'hello world' })

    const text = sourceRoot.querySelector('p')!.firstChild!
    range.setStart(text, 6)
    range.setEnd(text, 11)
    expect(readSelection(root, selection)).toMatchObject({ text: 'world' })
  })

  it('omits code banners while restoring fenced or inline Markdown code', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <div data-text-interaction-exclude="">typescript</div>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{'const x = 1\nreturn x'}</pre>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.selectNodeContents(sourceRoot)
    range.getBoundingClientRect = () => ({ left: 50, top: 60, width: 20, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toMatchObject({ text: '```\nconst x = 1\nreturn x\n```' })

    const codeText = sourceRoot.querySelector('pre')!.firstChild!
    range.setStart(codeText, 0)
    range.setEnd(codeText, 'const x = 1'.length)
    expect(readSelection(root, selection)).toMatchObject({ text: '```\nconst x = 1\n```' })
  })

  it('uses one synthetic newline when a hard break has no text-node newline', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <span>first</span><br /><span>second</span>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.selectNodeContents(sourceRoot)
    range.getBoundingClientRect = () => ({ left: 50, top: 60, width: 20, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const candidate = readSelection(root, selection)
    expect(candidate).toMatchObject({
      text: 'first\\\nsecond',
    })
  })

  it('preserves Markdown paragraph breaks between adjacent blocks', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <p>first</p><p>second</p>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.selectNodeContents(sourceRoot)
    range.getBoundingClientRect = () => ({ left: 50, top: 60, width: 20, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const candidate = readSelection(root, selection)
    expect(candidate).toMatchObject({
      text: 'first\n\nsecond',
    })
  })

  it('omits Markdown renderer whitespace between adjacent blocks and restores links', () => {
    const view = render(
      <primitives.MarkdownDelegateProvider openFile={() => {}}>
        <div data-chat-flow="">
          <div data-text-interaction-source="">
            <primitives.MarkdownText
              text={'first [Guide](https://example.com/guide)\n\nsecond [file.ts](src/file.ts#L12)'}
              labels={markdownLabels}
            />
          </div>
        </div>
      </primitives.MarkdownDelegateProvider>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const paragraphs = sourceRoot.querySelectorAll('p')
    expect(paragraphs[0]!.nextSibling?.textContent).toBe('\n')
    const range = document.createRange()
    range.setStart(paragraphs[0]!.firstChild!, 0)
    const fileButton = sourceRoot.querySelector('button')!
    const buttonText = [...fileButton.childNodes].find(node => node.nodeType === Node.TEXT_NODE)!
    range.setEnd(buttonText, 4)
    range.getBoundingClientRect = () => (
      { left: 50, top: 60, width: 20, height: 10 } as DOMRect
    )
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toMatchObject({
      text: 'first [Guide](https://example.com/guide)\n\nsecond [file.ts](src/file.ts#L12)',
    })
  })

  it('maps visible KaTeX text while omitting its duplicate MathML branch', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <span className="katex">
            <span className="katex-mathml">hidden TeX source</span>
            <span className="katex-html" aria-hidden="true">x + 1</span>
          </span>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const visible = view.container.querySelector<HTMLElement>('.katex-html')!
    const range = document.createRange()
    range.selectNodeContents(visible)
    range.getBoundingClientRect = () => ({ left: 50, top: 60, width: 20, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toMatchObject({ text: 'x + 1' })
  })

})

describe('text source boundaries', () => {
  function source(html: string) {
    const root = document.createElement('div')
    const source = document.createElement('div')
    source.setAttribute('data-text-interaction-source', '')
    source.innerHTML = html
    root.append(source)
    const range = document.createRange()
    range.selectNodeContents(source)
    return { root, source, range }
  }

  it('serializes GFM tables and inline code reference buttons', () => {
    const fixture = source('<table><tbody><tr><td>one</td><td>two</td></tr><tr><td style="white-space:pre">three\t</td><td>four</td></tr><tr><td>five</td><td style="white-space:pre">\tsix</td></tr></tbody></table><code><button>reference</button></code>')
    expect(selectedText(fixture)).toBe('| one | two |\n| - | - |\n| three | four |\n| five | six |\n\n`reference`')
  })

  it('omits hidden content, comments, and empty text nodes', () => {
    const fixture = source('<!-- renderer --><span aria-hidden="true">decoration</span><span hidden>hidden</span><span class="sr-only">spoken</span><span>visible</span>')
    fixture.source.append(document.createTextNode(''))
    fixture.range.selectNodeContents(fixture.source)
    expect(selectedText(fixture)).toBe('visible')
    const hidden = fixture.source.querySelector('span')!
    fixture.range.selectNodeContents(hidden)
    expect(selectedText(fixture)).toBeNull()
    fixture.range.setStart(hidden.firstChild!, 0)
    fixture.range.setEnd(hidden.firstChild!, 4)
    expect(selectedText(fixture)).toBeNull()
  })

  it('does not borrow the outer text source of a nested chat area', () => {
    const view = render(<div data-text-interaction-source=""><div data-chat-flow="">nested</div></div>)
    const inner = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const selection = window.getSelection()!
    selection.selectAllChildren(inner)
    expect(readSelection(view.container, selection)).toEqual({ text: 'nested' })
    expect(readSelection(inner, selection)).toBeNull()
  })

  it('rejects whitespace-only and detached sources outside the area', () => {
    const fixture = source('   ')
    expect(selectedText(fixture)).toBeNull()
    const selection = window.getSelection()!
    selection.removeAllRanges()
    expect(readTextSelection(fixture.root, null)).toBeNull()
    expect(readTextSelection(fixture.root, selection)).toBeNull()
    document.body.append(fixture.root)
    try {
      selection.addRange(fixture.range)
      expect(readTextSelection(document.createElement('div'), selection)).toBeNull()
      fixture.source.hidden = true
      expect(readTextSelection(fixture.root, selection)).toBeNull()
    } finally { fixture.root.remove(); selection.removeAllRanges() }
  })

  it('projects text and clamps hidden tails in a document without a browsing context', () => {
    const doc = document.implementation.createHTMLDocument()
    const root = doc.createElement('div')
    const source = doc.createElement('div')
    source.setAttribute('data-text-interaction-source', '')
    source.textContent = 'hello\nworld'
    const folded = doc.createElement('div')
    folded.hidden = true
    folded.textContent = 'folded'
    const after = doc.createElement('div')
    after.textContent = '   \nnext'
    const wsOnly = doc.createElement('div')
    wsOnly.setAttribute('data-text-interaction-source', '')
    wsOnly.textContent = '   '
    root.append(source, folded, after, wsOnly)
    doc.body.append(root)
    const range = doc.createRange()
    const stubSelection = window.getSelection()!
    vi.spyOn(stubSelection, 'rangeCount', 'get').mockReturnValue(1)
    vi.spyOn(stubSelection, 'isCollapsed', 'get').mockReturnValue(false)
    vi.spyOn(stubSelection, 'getRangeAt').mockReturnValue(range)
    range.selectNodeContents(wsOnly)
    expect(readTextSelection(root, stubSelection)).toBeNull()
    range.selectNodeContents(source)
    expect(selectedText({ source, range })).toBe('hello world')

    range.setStart(source.firstChild!, 0)
    range.setEnd(after.firstChild!, 3)
    const clamped = readTextSelection(root, stubSelection)
    expect(clamped === null ? null : selectedText(clamped)).toBe('hello world')

    range.setEnd(after.firstChild!, 5)
    expect(readTextSelection(root, stubSelection)).toBeNull()
  })

  it('reads and projects a selection on a page of another window', () => {
    // A script-isolated plugin runs in its own window while the transcript belongs to the page.
    const frame = document.createElement('iframe')
    document.body.append(frame)
    try {
      const page = frame.contentDocument!
      expect(page.defaultView!.Element).not.toBe(Element)
      const root = page.createElement('div')
      const source = page.createElement('div')
      source.setAttribute('data-text-interaction-source', '')
      source.innerHTML = '<p>one</p><p>two<br>\nthree</p>'
      root.append(source)
      page.body.append(root)
      const range = page.createRange()
      range.selectNodeContents(source)
      const selection = page.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      expect(readSelection(root, selection)).toEqual({ text: 'one\n\ntwo\\\nthree' })
    } finally { frame.remove() }
  })
})
