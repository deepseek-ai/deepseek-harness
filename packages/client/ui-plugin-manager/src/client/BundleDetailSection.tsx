/** A bundle's long description on its page: the Markdown document the Host reads for it. */
import { useCallback, useEffect, useMemo, type ReactNode } from 'react'
import { DetailDocument, detailDocumentState, useDetailDocumentLabels, type MarkdownPathImages } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { bundleDetailKey, type BundleDetailFailure, type BundleDetailsState } from './detail-store.ts'

type Translate = PropsLocale<'pluginManager'>['t']

const FAILURE_KEYS = {
  'too-large': 'detailTooLarge',
  'network': 'detailNetwork',
  'denied': 'detailFailed',
  'git-unavailable': 'detailFailed',
  'invalid': 'detailInvalid',
  'other': 'detailFailed',
} as const satisfies Record<BundleDetailFailure, string>

/** What the section reads and calls; the page passes them from its injected face. */
export interface BundleDetailSectionProps {
  readonly name: string
  readonly version: string | undefined
  /** Whether the bundle's files are unavailable, so the Host reads its offered version from the npm file CDNs. */
  readonly fromNpm: boolean
  readonly language: string
  readonly details: BundleDetailsState
  readonly t: Translate
  readonly load: (name: string, version: string | undefined, language: string, fromNpm: boolean) => void
  readonly retry: (name: string, version: string | undefined, language: string, fromNpm: boolean) => void
  readonly image: (name: string, document: string, destination: string, fromNpm: boolean) => string | undefined
}

/** A single relative Markdown image lifted out of a bundle's detail document for the hero preview. */
export interface BundleDocumentImage {
  readonly src: string
  readonly alt: string
}

/**
 * Resolve a document consisting only of one relative Markdown image for the hero.
 * @param props - the same Host-owned document and image resolver used by the overview.
 * @returns the resolved image URL and alt text, or undefined for other document forms or unavailable reads.
 */
export function bundleDocumentImage(props: BundleDetailSectionProps): BundleDocumentImage | undefined {
  const state = props.details[bundleDetailKey(props.name, props.version, props.language)]
  if (state?.status !== 'ready' || state.detail.status !== 'found') return undefined
  const text = state.detail.markdown.trim()
  const match = /^!\[[^\]]*\]\(([^\s)]+)\)\s*$/u.exec(text)
  if (match?.[1] === undefined) return undefined
  const src = props.image(props.name, state.detail.path, match[1], props.fromNpm)
  return src === undefined ? undefined : { src, alt: text.slice(2, text.indexOf('](')) }
}

/**
 * Whether the bundle has Overview content to show below the hero (a document with content or an error state to retry).
 * A document consisting solely of one image is omitted when that image already appears in the hero preview.
 * Other documents, including third-party bundle documents, remain in Overview.
 * @param props - the bundle detail state and image resolver.
 * @param hasHeroPreview - whether this detail page already displays a hero preview.
 * @returns `true` when the Overview tab should be displayed.
 */
export function bundleDocumentHasOverview(props: BundleDetailSectionProps, hasHeroPreview: boolean): boolean {
  const state = props.details[bundleDetailKey(props.name, props.version, props.language)]
  if (state === undefined) return false
  if (state.status === 'loading') return state.retrying === true
  if (state.status === 'error') return true
  if (state.detail.status !== 'found') return false
  if (hasHeroPreview && bundleDocumentImage(props) !== undefined) return false
  return state.detail.markdown.trim().length > 0
}

/**
 * Read and render a bundle's detail document in the active language; relative images load from the Host beside it.
 * @param props - the bundle, the language, the reads, and the page's callbacks.
 * @returns the section, or null when the bundle has no document.
 */
export function BundleDetailSection(props: BundleDetailSectionProps): ReactNode {
  const { name, version, fromNpm, language, details, t, load, retry, image } = props
  const key = bundleDetailKey(name, version, language)
  const state = details[key]
  useEffect(() => { load(name, version, language, fromNpm) }, [key, details])
  const labels = useDetailDocumentLabels({
    title: t('detailTitle'), loading: t('detailLoading'), retry: t('retry'), copy: t('copy'), copied: t('copied'),
    codeBlock: t('codeBlock.title'), wrap: t('codeBlock.wrap'), unwrap: t('codeBlock.unwrap'), footnotes: t('detailFootnotes'),
  })
  const detail = state?.status === 'ready' ? state.detail : undefined
  const document = detail?.status === 'found' ? detail.path : undefined
  const images = useMemo<MarkdownPathImages | undefined>(
    () => document === undefined ? undefined : { resolve: value => image(name, document, value, fromNpm) },
    [name, document, fromNpm, image],
  )
  const shown = detailDocumentState(state?.status === 'error'
    ? { status: 'error', message: t(FAILURE_KEYS[state.failure]) }
    : state === undefined || state.status === 'loading' ? state : { status: 'ready', markdown: detail?.status === 'found' ? detail.markdown : undefined })
  const retryDetail = useCallback((): void => { retry(name, version, language, fromNpm) },
    [fromNpm, language, name, retry, version])
  return <DetailDocument state={shown} labels={labels} images={images} onRetry={retryDetail} />
}
