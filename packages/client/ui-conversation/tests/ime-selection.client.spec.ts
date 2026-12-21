// @vitest-environment jsdom
import { registerPlainText } from '@lexical/plain-text'
import {
  $addUpdateTag, $createParagraphNode, $createTextNode, $getRoot, $getSelection, $isRangeSelection,
  $setCompositionKey, COMPOSITION_START_TAG, CONTROLLED_TEXT_INSERTION_COMMAND, createEditor, ElementNode,
  type TextNode, UNDO_COMMAND,
} from 'lexical'
import { createEmptyHistoryState, registerHistory } from '@lexical/history'
import { expect, it, vi } from 'vitest'
import { registerImeSelection } from '../src/client/input/editor/ime-selection.ts'

const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/148.0'
const electron = `${chrome} Electron/44.11.5`

it.each([
  ['这句话刚刚好有10个字', 4, 0, ['好'], '好刚好有10个字'],
  ['ABCDEFGHIJKLMN', 2, 5, ['你好'], 'AB你好FGHIJKLMN'],
  ['软件上', 0, 2, ['软件'], '软件上'],
  ['你好，请问有什么可以帮您？', 5, 3, ['我'], '你好，我有什么可以帮您？'],
  ['这句话刚刚好有10个字', 0, 4, ['h', 'ha', 'hao', '好'], '好刚好有10个字'],
  ['ABCDEFG', 3, 0, ['n', 'ni', 'nih', 'niha', 'nihao', '你好'], '你好DEFG'],
  ['ABCDEFG', 3, 0, ['n', ''], 'DEFG'],
  ['前😀文🚀后', 4, 1, ['h', '好'], '前好🚀后'],
  ['软件上', 0, 1, ['硬'], '硬件上'],
  ['软件上', 3, 0, ['全部'], '全部'],
] as const)('preserves the native replacement range in %s from %i to %i through %j', async (text, anchor, focus, updates, expected) => {
  const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(updates.length > 1 ? chrome : electron)
  const root = document.createElement('div')
  root.contentEditable = 'true'
  document.body.append(root)
  const editor = createEditor({ onError(error) { throw error } })
  const plain = registerPlainText(editor)
  const stop = registerImeSelection(editor)
  const history = registerHistory(editor, createEmptyHistoryState(), 1000)
  try {
    editor.setRootElement(root)
    editor.update(() => {
      const node = $createTextNode(text)
      $getRoot().append($createParagraphNode().append(node))
      node.select(anchor, focus)
    }, { discrete: true })
    const target = root.querySelector('span')?.firstChild
    if (!(target instanceof Text)) throw new Error('Missing text node')
    const selection = document.getSelection()
    if (!selection) throw new Error('Missing selection')
    selection.setBaseAndExtent(target, anchor, target, focus)
    root.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await Promise.resolve()
    const read = (): string => editor.getEditorState().read(() => $getRoot().getTextContent())
    expect(editor.isComposing()).toBe(true)
    expect(read()).toBe(text)
    expect([selection.anchorOffset, selection.focusOffset]).toEqual([anchor, focus])
    editor.getEditorState().read(() => {
      const range = $getSelection()
      if (!$isRangeSelection(range)) throw new Error('Missing composition range')
      expect([range.anchor.offset, range.focus.offset]).toEqual([anchor, focus])
    })
    expect(selection.toString()).toBe(text.slice(Math.min(anchor, focus), Math.max(anchor, focus)))
    const start = Math.min(anchor, focus)
    const suffix = text.slice(Math.max(anchor, focus))
    let width = Math.abs(anchor - focus)
    for (const data of updates) {
      selection.setBaseAndExtent(target, start, target, start + width)
      root.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data }))
      const input = { bubbles: true, inputType: 'insertCompositionText', isComposing: true, data }
      root.dispatchEvent(new InputEvent('beforeinput', input))
      target.replaceData(start, width, data)
      width = data.length
      selection.collapse(target, start + width)
      root.dispatchEvent(new InputEvent('input', input))
      await Promise.resolve()
      expect(read()).toBe(text.slice(0, start) + data + suffix)
    }
    root.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: updates.at(-1) ?? '' }))
    await Promise.resolve()
    expect(editor.isComposing()).toBe(false)
    expect(read()).toBe(expected)
    expect(root.textContent).toBe(expected)
    if (text !== expected) {
      editor.dispatchCommand(UNDO_COMMAND, undefined)
      await Promise.resolve()
      expect(read()).toBe(text)
    }
  } finally {
    history()
    stop()
    plain()
    editor.setRootElement(null)
    root.remove()
    ua.mockRestore()
  }
})

class InlineNode extends ElementNode {
  static override getType() { return 'test-inline' }
  static override clone(node: InlineNode) { return new InlineNode(node.getKey()) }
  override isInline() { return true }
  override createDOM() { return document.createElement('span') }
  override updateDOM() { return false }
}

interface Fallback {
  name: string
  setup?: (node: TextNode) => void
  agent?: string
  data?: string
  composing?: boolean
  start?: boolean
}

it.each<Fallback>([
  { name: 'caret', setup: node => node.select(1, 1) },
  { name: 'element', setup: node => node.getParentOrThrow().select(0, 1) },
  { name: 'token', setup: node => node.setMode('token') },
  { name: 'segmented', setup: node => node.setMode('segmented') },
  { name: 'format mismatch', setup: (node) => { node.select(0, 2).toggleFormat('bold') } },
  { name: 'style mismatch', setup: (node) => { node.select(0, 2).setStyle('color: red') } },
  { name: 'inline parent', setup(node) {
    node.getParentOrThrow().append(new InlineNode().append(node))
    node.select(0, 2)
  } },
  { name: 'cross-node selection', setup(node) {
    const next = $createTextNode('DEF').toggleFormat('bold')
    node.insertAfter(next)
    node.select(0, 2).focus.set(next.getKey(), 1, 'text')
  } },
  { name: 'non-Windows', agent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/148.0' },
  { name: 'non-Chromium', agent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/148.0' },
  { name: 'ordinary insertion', data: '好' },
  { name: 'outside composition', composing: false },
  { name: 'without start tag', start: false },
])('leaves insertion to Lexical for $name', ({ setup, agent = chrome, data = '\u200B', composing = true, start = true }) => {
  const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  const editor = createEditor({ nodes: [InlineNode], onError(error) { throw error } })
  const stop = registerImeSelection(editor)
  try {
    editor.setRootElement(document.createElement('div'))
    editor.update(() => {
      const node = $createTextNode('ABC')
      const paragraph = $createParagraphNode().append(node)
      $getRoot().append(paragraph)
      node.select(0, 2)
      setup?.(node)
      if (composing) $setCompositionKey(node.getKey())
      if (start) $addUpdateTag(COMPOSITION_START_TAG)
      expect(editor.dispatchCommand(CONTROLLED_TEXT_INSERTION_COMMAND, data)).toBe(false)
    }, { discrete: true })
  } finally {
    stop()
    editor.setRootElement(null)
    ua.mockRestore()
  }
})
