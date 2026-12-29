/** Text-height image thumbnails for the end of a one-line row, magnified on hover. @module */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import type { ContextMenuBindings } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import {
  DraggableImage, HoverCard, IconRefreshOutlineRegular, ImageLightbox, type FileDragActions,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ImageLoader, MessageImageLabels, MessageImageSpec } from './MessageImage.tsx'
import { useImageUrl } from './use-image-url.ts'
import css from './InlineImages.module.css'

/** Thumbnails drawn before the rest become a count, so the row's own text keeps its width. */
const VISIBLE_IMAGES = 3
/** Hover dwell before the magnified image opens: long enough to cross a thumbnail without one. */
const MAGNIFY_DELAY_MS = 200
/** Height limit of a magnified image, equal to the stylesheet's limit for images of unknown size. */
const MAGNIFIED_MAX_HEIGHT = 240

/** Images and the shared gallery services an inline group draws with. */
export interface InlineImagesProps {
  readonly images: readonly MessageImageSpec[]
  readonly load: ImageLoader
  readonly labels: MessageImageLabels
  readonly fileDrag: FileDragActions
  readonly getTriggerProps: ContextMenuBindings['getTriggerProps']
}

/**
 * Whether the element has entered the viewport since it mounted. Folded rows stay mounted, so their
 * thumbnails read no image bytes until a reader reveals them.
 */
function useSeen(target: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const element = target.current
    if (seen || element === null) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting)) setSeen(true)
    })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [seen, target])
  return seen
}

/**
 * Size a magnified image from its recorded dimensions, so the hover card is placed at its final height
 * before the image decodes. An image without them sizes itself once it loads.
 */
function magnifiedSize(image: MessageImageSpec): CSSProperties | undefined {
  const { width, height } = 'attachment' in image ? image.attachment : image.preview
  if (width === undefined || height === undefined) return undefined
  return { width: width * Math.min(1, MAGNIFIED_MAX_HEIGHT / height), aspectRatio: `${width} / ${height}` }
}

function InlineImage({ image, load, labels, fileDrag, getTriggerProps }: Omit<InlineImagesProps, 'images'> & {
  readonly image: MessageImageSpec
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const attachment = 'attachment' in image ? image.attachment : undefined
  const preview = 'preview' in image ? image.preview : undefined
  const [cached] = useState(() => attachment !== undefined && load.peek?.(attachment) !== undefined)
  const seen = useSeen(ref)
  const { url, failed, retry } = useImageUrl(attachment, load, cached || seen)
  const [open, setOpen] = useState(false)
  // Closing the original returns focus to the thumbnail, which must not magnify it again by itself.
  const [returned, setReturned] = useState(false)
  const close = useCallback(() => { setOpen(false); setReturned(true) }, [])
  const rearm = useCallback(() => { setReturned(false) }, [])
  const src = preview?.url ?? url
  const name = ('attachment' in image ? image.label : undefined) ?? preview?.name ?? attachment?.name ?? labels.image
  const media = attachment === undefined ? {} : { mediaType: attachment.mediaType }
  const contextMenuProps = getTriggerProps(src === null ? undefined : { kind: 'image', value: { url: src, name, ...media } })
  if (failed) {
    return (
      <button type="button" className={css.thumbnail} data-failed title={labels.loadFailed} aria-label={labels.loadFailed}
        onClick={retry}><IconRefreshOutlineRegular size={12} /></button>
    )
  }
  if (src === null) return <span ref={ref} className={css.thumbnail} role="img" aria-label={labels.loading} aria-busy />
  return (
    <>
      <HoverCard inline above openDelayMs={MAGNIFY_DELAY_MS} disabled={open || returned}
        anchor={(
          <button type="button" className={css.thumbnail} aria-label={labels.openNamed(name)} {...contextMenuProps}
            onPointerEnter={rearm} onBlur={rearm} onClick={() => { setOpen(true) }}>
            <DraggableImage fileDrag={fileDrag} src={src} alt={name} name={preview?.name ?? attachment?.name ?? 'image'} />
          </button>
        )}
        content={(
          <span className={css.magnified}>
            <img src={src} alt="" style={magnifiedSize(image)} />
            <span className={css.caption}>{name}</span>
          </span>
        )} />
      {open && <ImageLightbox src={src} alt={name} labels={labels.lightbox} onClose={close} contextMenuProps={contextMenuProps} />}
    </>
  )
}

/** What an image shows: its content address, or the address of a local preview. */
function imageId(image: MessageImageSpec): string {
  return 'attachment' in image ? image.attachment.attachmentId : image.preview.url
}

/**
 * Render inline thumbnails, one per distinct image, so an image read twice takes one place.
 * Pointing at one shows it magnified with its name; activating it opens the original. A container of at most
 * 460px keeps the first thumbnail only.
 * @param props - images in order, repeats included, and the gallery's loader, labels, drag, and menu services.
 * @returns the first thumbnails and a count of the others.
 */
export function InlineImages({ images, ...services }: InlineImagesProps) {
  const seen = new Set<string>()
  const distinct = images.filter(image => !seen.has(imageId(image)) && seen.add(imageId(image)))
  return (
    <span className={css.group}>
      {distinct.slice(0, VISIBLE_IMAGES).map((image, index) => (
        <span key={imageId(image)} className={css.item} data-rest={index === 0 ? undefined : ''}>
          <InlineImage image={image} {...services} />
        </span>
      ))}
      {distinct.length > VISIBLE_IMAGES && <span className={css.more} data-layout="wide">{`+${distinct.length - VISIBLE_IMAGES}`}</span>}
      {distinct.length > 1 && <span className={css.more} data-layout="narrow">{`+${distinct.length - 1}`}</span>}
    </span>
  )
}
