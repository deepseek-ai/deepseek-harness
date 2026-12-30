/** Text-height image thumbnails for the end of a one-line row, magnified on hover. @module */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import type { ContextMenuBindings } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import {
  DraggableImage, HoverCard, IconRefreshOutlineRegular, ImageLightbox, type FileDragActions,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ImageLoader, MessageImageLabels, MessageImageSpec, StoredImageSpec } from './MessageImage.tsx'
import { useImageUrl } from './use-image-url.ts'
import css from './InlineImages.module.css'

/** Thumbnails drawn before the rest become a count, so the row's own text keeps its width. */
const VISIBLE_IMAGES = 3
/** Hover dwell before the magnified image opens: long enough to cross a thumbnail without one. */
const MAGNIFY_DELAY_MS = 200
/** Height limit of a magnified image, equal to the stylesheet's limit for images of unknown size. */
const MAGNIFIED_MAX_HEIGHT = 240

/**
 * Name what one gallery entry shows, so repeats of an image compare equal.
 * @param image - the entry.
 * @returns the attachment id, or the address the entry displays.
 */
export function imageKey(image: MessageImageSpec): string {
  if ('attachment' in image) return image.attachment.attachmentId
  return 'preview' in image ? image.preview.url : image.remote.url
}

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
function magnifiedSize(image: StoredImageSpec): CSSProperties | undefined {
  const { width, height } = 'attachment' in image ? image.attachment : image.preview
  if (width === undefined || height === undefined) return undefined
  return { width: width * Math.min(1, MAGNIFIED_MAX_HEIGHT / height), aspectRatio: `${width} / ${height}` }
}

/**
 * The hover card of one thumbnail: the image over its name.
 * @param src - the address the thumbnail displays.
 * @param name - the image's display name.
 * @param size - the image's box when its dimensions are recorded.
 * @param remote - whether the address is on the web, which then loads without a Referer.
 * @returns the card content.
 */
function magnified(src: string, name: string, size: CSSProperties | undefined, remote: boolean): ReactNode {
  return (
    <span className={css.magnified}>
      <img src={src} alt="" style={size} referrerPolicy={remote ? 'no-referrer' : undefined} />
      <span className={css.caption}>{name}</span>
    </span>
  )
}

function InlineImage({ image, load, labels, fileDrag, getTriggerProps }: Omit<InlineImagesProps, 'images'> & {
  readonly image: StoredImageSpec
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
        content={magnified(src, name, magnifiedSize(image), false)} />
      {open && <ImageLightbox src={src} alt={name} labels={labels.lightbox} onClose={close} contextMenuProps={contextMenuProps} />}
    </>
  )
}

/** The web image of a gallery entry. */
type RemoteImageSpec = Extract<MessageImageSpec, { readonly remote: unknown }>['remote']

/**
 * A web image's thumbnail: loaded from its own address without a Referer. It links to the page the image was
 * found on, and without such a page it is a plain box.
 */
function InlineRemoteImage({ remote, labels, onError }: {
  readonly remote: RemoteImageSpec
  readonly labels: MessageImageLabels
  readonly onError: (url: string) => void
}) {
  const name = remote.name ?? labels.image
  const picture = (
    <img src={remote.url} alt={name} loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false}
      onError={() => { onError(remote.url) }} />
  )
  const thumbnail = remote.href === undefined
    ? <span className={css.thumbnail} data-remote="image">{picture}</span>
    : <a className={css.thumbnail} data-remote="link" href={remote.href} target="_blank" rel="noopener noreferrer">{picture}</a>
  return (
    <HoverCard inline above openDelayMs={MAGNIFY_DELAY_MS} anchor={thumbnail}
      content={magnified(remote.url, name, undefined, true)} />
  )
}

/** No web image has failed to load. */
const NONE_FAILED: ReadonlySet<string> = new Set()

/**
 * Render inline thumbnails, one per distinct image, so an image read or found twice takes one place.
 * Pointing at one shows it magnified with its name; activating it opens the original, or for a web image the
 * page it was found on. A web image that fails to load leaves the group, which draws nothing once none of its
 * thumbnails remain. A container of at most 460px keeps the first thumbnail only.
 * @param props - images in order, repeats included, and the gallery's loader, labels, drag, and menu services.
 * @returns the first thumbnails and a count of the others.
 */
export function InlineImages({ images, ...services }: InlineImagesProps) {
  const [failed, setFailed] = useState(NONE_FAILED)
  const fail = useCallback((url: string) => { setFailed(previous => new Set(previous).add(url)) }, [])
  const seen = new Set<string>()
  const distinct = images.filter(image => !seen.has(imageKey(image)) && seen.add(imageKey(image)))
  const drawn = distinct.slice(0, VISIBLE_IMAGES).flatMap((image, index) =>
    'remote' in image && failed.has(image.remote.url) ? [] : [{ image, index }])
  if (drawn.length === 0) return null
  return (
    <span className={css.group} data-first-missing={drawn[0]?.index === 0 ? undefined : ''}>
      {drawn.map(({ image, index }) => (
        <span key={imageKey(image)} className={css.item} data-rest={index === 0 ? undefined : ''}>
          {'remote' in image
            ? <InlineRemoteImage remote={image.remote} labels={services.labels} onError={fail} />
            : <InlineImage image={image} {...services} />}
        </span>
      ))}
      {distinct.length > VISIBLE_IMAGES && <span className={css.more} data-layout="wide">{`+${distinct.length - VISIBLE_IMAGES}`}</span>}
      {distinct.length > 1 && <span className={css.more} data-layout="narrow">{`+${distinct.length - 1}`}</span>}
    </span>
  )
}
