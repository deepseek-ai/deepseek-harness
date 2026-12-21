import {
  $getSelection, $hasUpdateTag, $isParagraphNode, $isRangeSelection, $isTextNode, COMMAND_PRIORITY_HIGH,
  COMPOSITION_START_TAG, CONTROLLED_TEXT_INSERTION_COMMAND, type LexicalEditor, type RangeSelection,
} from 'lexical'

/**
 * Windows Chromium can reuse the original selection's plain-text offsets after compositionstart.
 * Replacing the selection with Lexical's one-character placeholder would put adjacent text inside
 * that range. A selection inside one plain text node stays in place; Lexical still manages
 * composition, its DOM suffix and undo. A selection that crosses nodes or chips within one
 * paragraph is replaced with one placeholder per native plain-text character; Lexical removes
 * placeholders the composition leaves behind when it ends.
 * @param editor - Composer owning the native selection.
 * @returns Unregister the placeholder handler.
 */
export function registerImeSelection(editor: LexicalEditor): () => void {
  return editor.registerCommand(CONTROLLED_TEXT_INSERTION_COMMAND, (payload) => {
    if (payload !== '\u200B' || !$hasUpdateTag(COMPOSITION_START_TAG) || !editor.isComposing()) return false
    const root = editor.getRootElement()
    const view = root?.ownerDocument.defaultView
    const ua = view?.navigator.userAgent
    if (!root || !view || !ua?.includes('Windows NT') || !ua.includes('Chrome/')) return false
    const selection = $getSelection()
    if (!$isRangeSelection(selection) || selection.isCollapsed()) return false
    if ($isPlainTextSelection(selection)) return true
    const native = view.getSelection()
    if (!native?.rangeCount) return false
    const range = native.getRangeAt(0)
    if (!root.contains(range.commonAncestorContainer)) return false
    if (selection.anchor.getNode().getTopLevelElement() !== selection.focus.getNode().getTopLevelElement()) return false
    const width = plainTextLength(range, root.ownerDocument)
    if (width <= 1) return false
    selection.insertText(payload.repeat(width))
    return true
  }, COMMAND_PRIORITY_HIGH)
}

function $isPlainTextSelection({ anchor, focus, format, style }: RangeSelection): boolean {
  if (anchor.type !== 'text' || focus.type !== 'text' || anchor.key !== focus.key) return false
  const node = anchor.getNode()
  return $isTextNode(node) && node.isSimpleText() && $isParagraphNode(node.getParent())
    && node.getFormat() === format && node.getStyle() === style
}

/** Chromium's IME text counts every text character, including chip labels, and one newline per `<br>`. */
function plainTextLength(range: Range, document: Document): number {
  let length = range.toString().length
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeName === 'BR' && range.intersectsNode(node)) length++
  }
  return length
}
