import {
  $getSelection, $hasUpdateTag, $isParagraphNode, $isRangeSelection, $isTextNode, COMMAND_PRIORITY_HIGH,
  COMPOSITION_START_TAG, CONTROLLED_TEXT_INSERTION_COMMAND, type LexicalEditor,
} from 'lexical'

/**
 * Windows Chromium can reuse the original selection offsets after compositionstart.
 * Replacing the selection with Lexical's one-character placeholder would put adjacent
 * text inside that range. Consume only the placeholder when a plain text node already
 * hosts the selection; Lexical still manages composition, its DOM suffix and undo.
 * @param editor - Composer owning the native selection.
 * @returns Unregister the placeholder handler.
 */
export function registerImeSelection(editor: LexicalEditor): () => void {
  return editor.registerCommand(CONTROLLED_TEXT_INSERTION_COMMAND, (payload) => {
    if (payload !== '\u200B' || !$hasUpdateTag(COMPOSITION_START_TAG) || !editor.isComposing()) return false
    const ua = editor.getRootElement()?.ownerDocument.defaultView?.navigator.userAgent
    if (!ua?.includes('Windows NT') || !ua.includes('Chrome/')) return false
    const selection = $getSelection()
    if (!$isRangeSelection(selection) || selection.isCollapsed()) return false
    const { anchor, focus } = selection
    if (anchor.type !== 'text' || focus.type !== 'text' || anchor.key !== focus.key) return false
    const node = anchor.getNode()
    return $isTextNode(node) && node.isSimpleText() && $isParagraphNode(node.getParent())
      && node.getFormat() === selection.format && node.getStyle() === selection.style
  }, COMMAND_PRIORITY_HIGH)
}
