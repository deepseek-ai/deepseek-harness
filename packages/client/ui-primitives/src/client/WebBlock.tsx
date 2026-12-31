import { useState } from 'react'
import clsx from 'clsx'
import { MarkdownText, type MarkdownLabels } from './markdown/MarkdownText.tsx'
import { LinkIconMedium } from './LinkIcon.tsx'
import css from './WebBlock.module.css'

/** The image an image-search source was found for. */
export interface WebSourceImageView {
  /** Address of the image; loaded when it is http(s) and no http(s) thumbnail is given. */
  url: string
  /** Address of a reduced copy; loaded in place of `url` when it is http(s). */
  thumbnailUrl?: string | undefined
  /** Text alternative of the image. */
  alt?: string | undefined
}

/**
 * One citeable source drawn in a search card: the projection of the contract's
 * `WebSource`, with the optional fields kept optional so a provider that
 * returned only a URL still renders (its hostname becomes the label).
 */
export interface WebSourceView {
  /** The source URL; becomes a safe external link when it is http(s). */
  url: string
  /** The source title; when absent the URL's hostname labels the link. */
  title?: string | undefined
  /** A short excerpt or summary shown under the link. */
  snippet?: string | undefined
  /** Publication/crawl timestamp, a provider-supplied string shown under the link. */
  publishedAt?: string | undefined
  /** The image this source was found for; the source then draws as a thumbnail tile instead of a list row. */
  image?: WebSourceImageView | undefined
}

/**
 * A `web_search` card: an optional answer over the sources. Sources that carry
 * an image draw as a thumbnail grid, the others as a capped citation list.
 */
export interface WebSearchBlockProps {
  kind: 'search'
  /** Localized chrome supplied by the owning render site. */
  labels: WebBlockLabels
  /** The provider-generated answer, rendered as markdown above the sources. */
  answer?: string | undefined
  /** The cited sources, in provider order. */
  sources: WebSourceView[]
  /** True when the tool cut the source list to its result cap. */
  truncated: boolean
  /** Extra class merged onto the wrapper (callers position; this component draws). */
  className?: string | undefined
}

/** A `web_fetch` card: the retrieval summary for one fetched URL. */
export interface WebFetchBlockProps {
  kind: 'fetch'
  /** Localized chrome supplied by the owning render site. */
  labels: WebBlockLabels
  /** The final URL after allowed redirects; becomes a safe external link when http(s). */
  url: string
  /** HTTP status code of the fetched response. */
  statusCode: number
  /** True when the provider or the output cap cut the fetched content. */
  truncated: boolean
  /** Extra class merged onto the wrapper (callers position; this component draws). */
  className?: string | undefined
}

/** A completed web retrieval card, discriminated by `kind`. */
export type WebBlockProps = WebSearchBlockProps | WebFetchBlockProps

/** Localized chrome for {@link WebBlock}. */
export interface WebBlockLabels {
  noResults: string
  sourcesTruncated: string
  http: string
  contentTruncated: string
  markdown: MarkdownLabels
}

/**
 * The URL to link to, or undefined when the URL must render as plain text. Only
 * http(s) becomes a navigable external anchor, so a `javascript:`/`data:`/`file:`
 * URL or an unparseable string never reaches the DOM as an href. This is the
 * http(s) subset of the allowlist MarkdownText applies to untrusted links —
 * MarkdownText also permits `mailto:`, deliberately excluded here since a
 * retrieval URL is never a mail address.
 * @param url - the source or fetch URL, from tool result content.
 * @returns the href to use, or undefined for plain text.
 */
function safeHref(url: string): string | undefined {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:' ? url : undefined
  } catch {
    return undefined
  }
}

/**
 * The link's visible label: the title when the provider gave one, otherwise the
 * URL's hostname, falling back to the raw URL when it does not parse OR parses
 * to an empty hostname (a `file:`/`data:`/`javascript:` URL), so a label is
 * never blank.
 * @param url - the source URL.
 * @param title - the provider title, if any.
 * @returns the label text.
 */
function linkLabel(url: string, title: string | undefined): string {
  if (title !== undefined && title !== '') return title
  try {
    const { hostname } = new URL(url)
    return hostname === '' ? url : hostname
  } catch {
    return url
  }
}

/**
 * A single URL rendered as a safe external anchor, or as plain text when the
 * URL is not an http(s) link.
 * @param props.url - the URL to render.
 * @param props.label - the visible label.
 * @param props.className - class for the anchor or the plain span.
 * @returns the anchor or span element.
 */
function SafeLink({ url, label, className }: { url: string; label: string; className?: string | undefined }) {
  const href = safeHref(url)
  if (href === undefined) return <span className={className}>{label}</span>
  return (
    <a className={className} href={href} target="_blank" rel="noopener noreferrer">
      <LinkIconMedium kind="url" href={href} className={css.linkIcon} />
      {label}
    </a>
  )
}

/**
 * One source row in a search card: the safe link plus its snippet and date. The
 * `<li value>` pins the source's 1-based citation index explicitly rather than
 * relying on the `<ol>`'s implicit numbering, so a row reads by its real index
 * even inside the scroll container.
 * @param props.source - the source to render.
 * @param props.ordinal - the source's 1-based position in the full list.
 * @returns the source list item.
 */
function SourceItem({ source, ordinal }: { source: WebSourceView; ordinal: number }) {
  return (
    <li className={css.source} value={ordinal}>
      <SafeLink url={source.url} label={linkLabel(source.url, source.title)} className={css.sourceLink} />
      {source.snippet !== undefined && source.snippet !== '' && (
        <div className={css.snippet}>{source.snippet}</div>
      )}
      {source.publishedAt !== undefined && source.publishedAt !== '' && (
        <div className={css.published}>{source.publishedAt}</div>
      )}
    </li>
  )
}

/** A source that carries an image, as a thumbnail tile draws it. */
type WebImageSourceView = WebSourceView & { image: WebSourceImageView }

/** One source with its 1-based position in provider order. */
interface SourceEntry<S extends WebSourceView = WebSourceView> {
  source: S
  ordinal: number
}

/**
 * Whether an entry's source carries an image.
 * @param entry - the entry to test.
 * @returns true for a source a thumbnail tile draws.
 */
function isImageEntry(entry: SourceEntry): entry is SourceEntry<WebImageSourceView> {
  return entry.source.image !== undefined
}

/**
 * The address a tile loads: the thumbnail when it is http(s), otherwise the
 * image itself when that is.
 * @param image - the source's image.
 * @returns the address, or undefined when neither is http(s).
 */
function tileSource(image: WebSourceImageView): string | undefined {
  const thumbnail = image.thumbnailUrl === undefined ? undefined : safeHref(image.thumbnailUrl)
  return thumbnail ?? safeHref(image.url)
}

/** One image of a search card, as a preview outside the card draws it. */
export interface WebImagePreview {
  /** The http(s) address the image's tile loads. */
  url: string
  /** The tile's caption: the source title, or its hostname without one. */
  name: string
  /** The source page; absent when the source URL is not http(s). */
  href?: string
}

/**
 * List the images a search card loads in its tiles, for a preview outside the card.
 * @param sources - the card's sources, in provider order.
 * @returns one entry, in source order, per source whose image has an http(s) address.
 */
export function webImagePreviews(sources: readonly WebSourceView[]): WebImagePreview[] {
  const previews: WebImagePreview[] = []
  for (const source of sources) {
    const url = source.image === undefined ? undefined : tileSource(source.image)
    if (url === undefined) continue
    const href = safeHref(source.url)
    previews.push({ url, name: linkLabel(source.url, source.title), ...href === undefined ? {} : { href } })
  }
  return previews
}

/**
 * The thumbnail of one tile. Without a loadable address, or after a load
 * failure, the box holds the image's alt text when that says more than the
 * tile's caption, and is otherwise empty.
 * @param props.src - the http(s) address to load, or undefined when the image has none.
 * @param props.alt - the image's text alternative.
 * @param props.caption - the tile's caption, which the fallback does not repeat.
 * @returns the image, its text fallback, or nothing.
 */
function TileImage({ src, alt, caption }: { src: string | undefined; alt: string; caption: string }) {
  const [failed, setFailed] = useState(false)
  if (src !== undefined && !failed) {
    return (
      <img className={css.tileImage} src={src} alt={alt} loading="lazy" decoding="async"
        referrerPolicy="no-referrer" onError={() => { setFailed(true) }} />
    )
  }
  if (alt === '' || alt === caption) return null
  return <span className={css.tileAlt}>{alt}</span>
}

/**
 * One image source in a search card: the thumbnail over a caption, linking to
 * the source page when its URL is http(s). An image address that is not
 * http(s) never reaches `src`.
 * @param props.source - the source to render.
 * @returns the tile list item.
 */
function ImageTile({ source }: { source: WebImageSourceView }) {
  const caption = linkLabel(source.url, source.title)
  const src = tileSource(source.image)
  const href = safeHref(source.url)
  const tile = (
    <>
      <span className={css.tileFrame}>
        {/* Keyed by address so another image starts unfailed. */}
        <TileImage key={src} src={src} alt={source.image.alt ?? ''} caption={caption} />
      </span>
      <span className={css.tileCaption} title={caption}>{caption}</span>
    </>
  )
  if (href === undefined) return <li className={css.tile}><span className={css.tileLink}>{tile}</span></li>
  return (
    <li className={css.tile}>
      <a className={css.tileLink} href={href} target="_blank" rel="noopener noreferrer">{tile}</a>
    </li>
  )
}

/**
 * The search card body: the answer over the sources. Image sources draw as a
 * thumbnail grid and the others as the citation list; each scrolls in place
 * once it exceeds its container height.
 * @param props - see {@link WebSearchBlockProps}.
 * @returns the search card element.
 */
function WebSearchBlock({ answer, sources, truncated, labels, className }: WebSearchBlockProps) {
  // A provider may legitimately return no answer and no sources; the chat WebRow
  // does not show the raw result content, so without this the user would see an
  // empty card. Mirror the backend's `No results found.` render text.
  const empty = (answer === undefined || answer === '') && sources.length === 0
  // A settled result's sources never change, so a source's position in provider order identifies it.
  const entries: SourceEntry[] = sources.map((source, index) => ({ source, ordinal: index + 1 }))
  const tiles = entries.filter(isImageEntry)
  const rows = entries.filter(entry => !isImageEntry(entry))
  return (
    <div className={clsx(css.block, className)} data-web="search">
      {answer !== undefined && answer !== '' && (
        <div className={css.answer}><MarkdownText text={answer} labels={labels.markdown} /></div>
      )}
      {empty && <div className={css.empty}>{labels.noResults}</div>}
      {tiles.length > 0 && (
        <ul className={css.tiles}>
          {tiles.map(({ source, ordinal }) => <ImageTile key={ordinal} source={source} />)}
        </ul>
      )}
      {/* A result without image sources always draws the list, which is empty beside an answer alone. */}
      {!empty && (tiles.length === 0 || rows.length > 0) && (
        <ol className={css.sources}>
          {rows.map(({ source, ordinal }) => <SourceItem key={ordinal} source={source} ordinal={ordinal} />)}
        </ol>
      )}
      {truncated && <div className={css.truncated}>{labels.sourcesTruncated}</div>}
    </div>
  )
}

/**
 * The fetch card body: the linked URL and its HTTP status.
 * @param props - see {@link WebFetchBlockProps}.
 * @returns the fetch card element.
 */
function WebFetchBlock({ url, statusCode, truncated, labels, className }: WebFetchBlockProps) {
  return (
    <div className={clsx(css.block, css.fetch, className)} data-web="fetch">
      <SafeLink url={url} label={url} className={css.fetchUrl} />
      <div className={css.fetchMeta}>
        <span className={css.status}>{labels.http} {statusCode}</span>
        {truncated && <span className={css.truncated}>{labels.contentTruncated}</span>}
      </div>
    </div>
  )
}

/**
 * Render a completed web retrieval as a structured card.
 * @param props - see {@link WebBlockProps}; `kind` selects the search or fetch body.
 * @returns the web card element.
 */
export function WebBlock(props: WebBlockProps) {
  return props.kind === 'search' ? <WebSearchBlock {...props} /> : <WebFetchBlock {...props} />
}
