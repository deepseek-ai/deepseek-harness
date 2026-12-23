/**
 * Shared unified detail hero and reusable `plugins.detail.shell` Component Factory.
 * Both `PackageDetail` (in `PluginManagerPage.tsx`) and external `plugins.section.detail` contributors
 * share this single hero, 16:9 preview stage, and facts-block implementation.
 */
import { useCallback, useState, type ReactNode } from 'react'
import {
  Button, FailureNotice, IconPackageAddOutlineRegular, IconWarningOutlineRegular, PluginArtworkDefault, PluginArtworkSubagent, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './slot-contract.ts'
import type { BundleDocumentImage } from './BundleDetailSection.tsx'
import type { Translate } from './presentation.ts'
import css from './PluginManagerPage.module.css'
import unified from './UnifiedPluginDetail.module.css'

/** Icon size for detail hero and card artwork. */
export const CARD_ARTWORK_SIZE = 36
/** Icon size for bundle row artwork. */
export const ROW_ARTWORK_SIZE = 30

/**
 * Manifest images remain isolated from the page DOM; a failed decode keeps the position's default artwork.
 * @param props - optional image URL, row variant flag, and rendered icon size in pixels.
 * @returns the rendered `<img>` or fallback artwork SVG.
 */
export function PackageArtwork({ src, row = false, size = row ? ROW_ARTWORK_SIZE : CARD_ARTWORK_SIZE }: {
  readonly src: string | undefined
  readonly row?: boolean
  readonly size?: number
}): ReactNode {
  const [failedSource, setFailedSource] = useState<string>()
  const Fallback = row ? PluginArtworkSubagent : PluginArtworkDefault
  return src === undefined || src === failedSource
    ? <Fallback size={size} />
    : <img className={css.packageImage} src={src} width={size} height={size} alt="" onError={() => { setFailedSource(src) }} />
}

/**
 * Inline 16:9 feature preview with loading skeleton and error fallback.
 * @param props - image URL and alt text, plugin title, and translator.
 * @returns the preview stage element.
 */
export function BundleFeaturePreview({ image, title, t }: {
  readonly image: BundleDocumentImage
  readonly title: string
  readonly t: Translate
}): ReactNode {
  const source = image.src
  const [settled, setSettled] = useState<{ readonly source: string; readonly status: 'ready' | 'failed' }>()
  const failed = settled?.status === 'failed' && settled.source === source
  const loading = !failed && !(settled?.status === 'ready' && settled.source === source)
  const observeImage = useCallback((element: HTMLImageElement | null) => {
    if (element !== null && element.complete) {
      setSettled({ source, status: element.naturalWidth > 0 ? 'ready' : 'failed' })
    }
  }, [source])
  const alt = image.alt || t('unifiedPreviewFor', { name: title })
  return (
    <div className={unified.preview} data-plugin-preview>
      <div className={unified.previewStage} data-preview-loading={loading || undefined} aria-busy={loading}>
        {failed ? (
          <span className={unified.previewMissing} role="status" aria-label={t('unifiedPreviewMissing')}>
            <IconWarningOutlineRegular size={24} aria-hidden="true" />
          </span>
        ) : (
          <>
            {loading && (
              <span className={`${unified.previewSkeleton} ${css.skeletonFill}`} data-plugin-preview-skeleton aria-hidden="true" />
            )}
            <img
              key={source}
              ref={observeImage}
              src={source}
              width={640}
              height={360}
              alt={alt}
              onLoad={() => { setSettled({ source, status: 'ready' }) }}
              onError={() => { setSettled({ source, status: 'failed' }) }}
            />
          </>
        )}
      </div>
    </div>
  )
}

/**
 * Shared two-column detail hero (identity column + optional 16:9 feature preview).
 * @param props - icon URL, title, optional badges/description/actions/preview, and translator.
 * @returns the hero grid element.
 */
export function PluginDetailHero({ iconSrc, hasError, title, badges, description, actions, preview, previewKey, t }: {
  readonly iconSrc: string | undefined
  readonly title: string
  readonly badges?: ReactNode
  readonly description?: string | undefined
  readonly actions?: ReactNode
  readonly preview?: BundleDocumentImage | undefined
  readonly previewKey?: string | undefined
  readonly hasError?: boolean
  readonly t: Translate
}): ReactNode {
  return (
    <div className={unified.hero} data-has-preview={preview !== undefined ? 'true' : 'false'}>
      <div className={unified.identity} data-has-error={hasError || undefined}>
        <span className={unified.icon} aria-hidden="true">
          <PackageArtwork key={iconSrc} src={iconSrc} />
        </span>
        <div className={unified.headingRow} data-no-description={description === undefined || undefined}>
          <h3>{title}</h3>
          {badges}
        </div>
        {description === undefined ? null : <p className={unified.description}>{description}</p>}
        <div className={unified.actions}>
          {actions}
        </div>
      </div>
      {preview === undefined ? null : <BundleFeaturePreview key={previewKey} image={preview} title={title} t={t} />}
    </div>
  )
}

/**
 * Registered `plugins.detail.shell` Component Factory for external `plugins.section.detail` contributors.
 * Renders the unified detail hero, optional inline notice, and optional right-aligned facts block.
 * @param props - shell input data/callbacks and the `pluginManager` translator.
 * @returns the unified detail shell element.
 */
export function PluginDetailShell(props: FactoryComponentPropsOf<'plugins.detail.shell'>): ReactNode {
  const { iconSrc, title, statusTag, description, notice, primaryAction, preview, facts, t } = props
  let primaryActionNode: ReactNode = null
  if (primaryAction !== undefined) {
    primaryActionNode = (
      <Button
        variant="primary"
        size="md"
        className={unified.actionControl}
        icon={primaryAction.icon === 'install' ? <IconPackageAddOutlineRegular size={16} /> : undefined}
        aria-label={primaryAction.ariaLabel}
        onClick={primaryAction.onClick}
      >
        {primaryAction.label}
      </Button>
    )
  }
  return (
    <div className={unified.detail}>
      {notice !== undefined && (
        <FailureNotice className={unified.shellNotice} message={notice.message}
          retryBusy={notice.retryBusy} retryFailed={notice.retryFailed} retryLabel={notice.actionLabel} onRetry={notice.onAction} />
      )}
      <PluginDetailHero
        iconSrc={iconSrc}
        title={title}
        badges={statusTag === undefined ? null : <Tag className={css.statusTag}>{statusTag}</Tag>}
        description={description}
        actions={primaryActionNode}
        preview={preview === undefined ? undefined : { src: preview.src, alt: preview.alt ?? '' }}
        previewKey={preview?.src}
        t={t}
      />
      {facts !== undefined && (
        <div className={unified.shellFactsArea}>
          <section className={unified.shellFacts} aria-label={facts.title} data-plugin-versions>
            <h4>{facts.title}</h4>
            <dl className={unified.shellFactsList}>
              {facts.items.map((item) => {
                const nameAttr = item.packageName ? '' : undefined
                return (
                  <div key={item.label}>
                    <dt>{item.label}</dt>
                    <dd>
                      {item.mono ? (
                        <code data-plugin-name={nameAttr}>{item.value}</code>
                      ) : item.value}
                    </dd>
                  </div>
                )
              })}
            </dl>
          </section>
        </div>
      )}
    </div>
  )
}
