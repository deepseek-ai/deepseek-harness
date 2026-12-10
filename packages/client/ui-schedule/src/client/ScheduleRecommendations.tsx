/** Built-in task recommendations under the empty task catalog; choosing one prefills a new Session. */
import { useCallback, useId, type ReactNode } from 'react'
import { Button, IconClockOutlineRegular, IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TaskManagerKey } from './task-manager-locales.ts'
import {
  BranchGlyph, CalendarCheckGlyph, CloudSunGlyph, DumbbellGlyph, IssueGlyph, NewspaperGlyph, PluginCheckGlyph,
  SunriseGlyph, type TileGlyphProps,
} from './RecommendationArtwork.tsx'
import css from './TaskManagerPage.module.css'

const RECOMMENDATIONS = [
  { id: 'dailyBrief', Glyph: SunriseGlyph },
  { id: 'weeklyReview', Glyph: CalendarCheckGlyph },
  { id: 'issueScan', Glyph: IssueGlyph },
  { id: 'pluginCompat', Glyph: PluginCheckGlyph },
  { id: 'topicTracking', Glyph: NewspaperGlyph },
  { id: 'branchCleanup', Glyph: BranchGlyph },
  { id: 'weather', Glyph: CloudSunGlyph },
  { id: 'workout', Glyph: DumbbellGlyph },
] as const satisfies readonly { readonly id: string; readonly Glyph: (props: TileGlyphProps) => ReactNode }[]

/** Props of the recommendation section. */
export interface ScheduleRecommendationsProps {
  /** Task-manager copy. */
  readonly t: (key: TaskManagerKey) => string
  /**
   * Start a new Session with a recommendation's request prefilled.
   * @param prompt - the recommendation's localized request.
   */
  readonly onUse: (prompt: string) => void
}

/** One recommendation tile, with the action that prefills a new Session from it. */
function RecommendationTile({ id, Glyph, baseId, t, onUse }: {
  readonly id: (typeof RECOMMENDATIONS)[number]['id']
  readonly Glyph: (props: TileGlyphProps) => ReactNode
  readonly baseId: string
  readonly t: (key: TaskManagerKey) => string
  readonly onUse: (prompt: string) => void
}) {
  const choose = useCallback((): void => { onUse(t(`recommend.${id}.prompt`)) }, [id, onUse, t])
  return (
    <li>
      <Button
        className={css.recommendation}
        aria-label={t(`recommend.${id}.title`)}
        aria-describedby={`${baseId}-${id}-description ${baseId}-${id}-schedule`}
        onClick={choose}
      >
        <span className={css.tile}>
          <Glyph className={css.tileGlyph} />
          <IconPlusOutlineRegular className={css.tilePlus} size={18} />
        </span>
        <span className={css.recommendationContent}>
          <span className={css.recommendationTitle}>{t(`recommend.${id}.title`)}</span>
          <span className={css.recommendationDetails}>
            <span id={`${baseId}-${id}-description`} className={css.recommendationDescription}>
              {t(`recommend.${id}.description`)}
            </span>
            <span id={`${baseId}-${id}-schedule`} className={css.recommendationWhen}>
              <IconClockOutlineRegular className={css.whenGlyph} size={14} />
              {t(`recommend.${id}.schedule`)}
            </span>
          </span>
        </span>
      </Button>
    </li>
  )
}

/**
 * Render the built-in recommendations as a two-column grid of tiles, each with
 * its title, description, and default run time.
 * @param props - copy and the prefill action.
 * @returns the section listing every recommendation.
 */
export function ScheduleRecommendations({ t, onUse }: ScheduleRecommendationsProps): ReactNode {
  const baseId = useId()
  return (
    <section className={css.recommendations} aria-labelledby={`${baseId}-heading`} data-testid="schedule-recommendations">
      <h2 id={`${baseId}-heading`} className={css.recommendationsHeading}>{t('recommend.heading')}</h2>
      <ul className={css.recommendationGrid}>
        {RECOMMENDATIONS.map(({ id, Glyph }) => (
          <RecommendationTile key={id} id={id} Glyph={Glyph} baseId={baseId} t={t} onUse={onUse} />
        ))}
      </ul>
    </section>
  )
}
