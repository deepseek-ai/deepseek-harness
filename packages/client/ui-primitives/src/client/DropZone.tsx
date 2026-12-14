import { useEffect, useState, type DragEvent, type ReactNode } from 'react'
import css from './DropZone.module.css'

/** Viewport rectangle, in px. */
export interface DropZoneRect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** Props of {@link DropZone}. */
export interface DropZoneProps {
  /** Rectangle the zone covers. */
  readonly rect: DropZoneRect
  /** Glyph shown above the label. */
  readonly icon: ReactNode
  /** Localized name of what a drop does. */
  readonly label: string
  /** Show the card only while the pointer is over the zone, for a zone that would otherwise hide what it covers. */
  readonly quiet?: boolean | undefined
  /** Stack above the other zones of the drag, for a zone inside the rectangle of another. */
  readonly raised?: boolean | undefined
  /** Called when the drag is released over the zone. */
  readonly onDrop: () => void
}

/**
 * Drop target over one viewport rectangle for a drag that starts inside the application. The owner renders it
 * through a body portal while such a drag is in flight; it stacks above the narrow-window drawer and its mask,
 * below menus and toasts. Its card, 8px in from every side, is a blurred ground under a dashed frame that takes the
 * accent while the pointer is over the zone.
 *
 * A drag shows one card at a time: while the pointer is over another zone, this zone hides its card, so the card
 * on screen names what a release at the pointer does.
 *
 * The zone claims the drag: `dragenter`, `dragover`, and `drop` over it are cancelled and stop propagating, and
 * `dropEffect` is `copy`, so document-level handlers of the drag's source neither receive the drop nor replace the effect.
 * The zone element carries `data-drop-zone`, which tells an owner that measures the page at `dragstart` to look past it.
 * @param props - rectangle, glyph, label, visibility and stacking options, and the drop callback.
 * @returns the fixed-position zone.
 */
export function DropZone({ rect, icon, label, quiet = false, raised = false, onDrop }: DropZoneProps) {
  const [zone, setZone] = useState<HTMLDivElement | null>(null)
  const [over, setOver] = useState(false)
  const [elsewhere, setElsewhere] = useState(false)
  useEffect(() => {
    if (zone === null) return
    // Capture phase: a zone stops its own drag events before they bubble to the document.
    const track = (event: globalThis.DragEvent): void => {
      const under = (event.target as Partial<Element>).closest?.('[data-drop-zone]')
      setElsewhere(under != null && under !== zone)
    }
    const doc = zone.ownerDocument
    doc.addEventListener('dragenter', track, true)
    doc.addEventListener('dragover', track, true)
    return () => {
      doc.removeEventListener('dragenter', track, true)
      doc.removeEventListener('dragover', track, true)
    }
  }, [zone])
  const accept = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    setOver(true)
  }
  return (
    <div
      ref={setZone}
      className={css.zone}
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
      data-drop-zone=""
      data-active={over || undefined}
      data-quiet={quiet || elsewhere || undefined}
      data-raised={raised || undefined}
      onDragEnter={accept}
      onDragOver={accept}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        event.stopPropagation()
        setOver(false)
        onDrop()
      }}
    >
      <div className={css.card}>
        {icon}
        <span className={css.label}>{label}</span>
      </div>
    </div>
  )
}
