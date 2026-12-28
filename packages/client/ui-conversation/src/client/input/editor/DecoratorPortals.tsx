/**
 * Decorator render loop: portals every decorator node's React face into its
 * host element (what @lexical/react's composer does internally, scoped to
 * this composer's needs). Chip DOM identity rides the NodeKey — text edits
 * around a chip never remount its portal.
 */
import * as React from 'react'
import { createPortal } from 'react-dom'
import type { ReactNode } from 'react'
import type { LexicalEditor, NodeKey } from 'lexical'
import { ReferenceChip, type ReferenceChipData, type ReferenceChipProps } from './ReferenceChip.tsx'

type Decoration = React.JSX.Element | ReferenceChipData

/** Portal-loop props. */
export interface DecoratorPortalsProps {
  /** The bound editor; null (no-session) renders nothing. */
  readonly editor: LexicalEditor | null
  readonly renderSlot: ReferenceChipProps['renderSlot']
}

/**
 * Render every decorator's React face into its editor host element.
 * @param props - the editor to observe.
 * @returns the live portal set.
 */
export function DecoratorPortals({ editor, renderSlot }: DecoratorPortalsProps): ReactNode {
  const [decorators, setDecorators] = React.useState<Record<NodeKey, Decoration>>(
    () => editor === null ? {} : editor.getDecorators<Decoration>(),
  )
  React.useLayoutEffect(() => {
    if (editor === null) return
    setDecorators(editor.getDecorators<Decoration>())
    return editor.registerDecoratorListener<Decoration>((next) => { setDecorators(next) })
  }, [editor])
  if (editor === null) return null
  return (
    <>
      {Object.entries(decorators).map(([key, decoration]) => {
        const el = editor.getElementByKey(key)
        if (el === null) return null
        const face = 'source' in decoration ? <ReferenceChip {...decoration} renderSlot={renderSlot} /> : decoration
        return createPortal(face, el, key)
      })}
    </>
  )
}
