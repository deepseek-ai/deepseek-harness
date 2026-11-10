/** Session panel listing every call Auto review decided on, filterable by risk, user approval, outcome, and decider. */
import { useMemo, useState, type ReactNode } from 'react'
import { Button, IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {} from '../types.ts'
import {
  FILTER_DIMENSIONS, FILTER_VALUES, NO_FILTER, filterActive, filterReviewedCalls, reviewedCalls, toggleFilter,
  type ReviewFilter, type ReviewFilterDimension, type ReviewedCall,
} from './review-model.ts'
import { ReviewTag } from './ReviewBadge.tsx'
import type { AutoReviewLocaleKey, NS } from './locales.ts'
import css from './ReviewPanel.module.css'

type Translate = TranslateNS<typeof NS>

/** Full props of the panel body. */
export type ReviewPanelProps = Pick<PropsRuntime<'sidebar.right.pane.tab'>, 'useProjection'> & PropsLocale<typeof NS>

/**
 * Localized name of one filter value.
 * @param dimension - the value's dimension.
 * @param value - the value.
 * @param t - Auto review translator.
 * @returns the value's label.
 */
function valueLabel(dimension: ReviewFilterDimension, value: string, t: Translate): string {
  return t(`value.${dimension}.${value}` as AutoReviewLocaleKey)
}

/**
 * Trigger label of one filter menu.
 * @param dimension - the menu's dimension.
 * @param selected - its selected values.
 * @param t - Auto review translator.
 * @returns "Risk: any", "Risk: High", or "Risk: 2 selected".
 */
export function filterLabel(dimension: ReviewFilterDimension, selected: readonly string[], t: Translate): string {
  const name = t(`filter.${dimension}`)
  const [only] = selected
  if (selected.length > 1 || only === undefined) {
    return selected.length === 0 ? t('filter.any', { dimension: name }) : t('filter.many', { dimension: name, count: selected.length })
  }
  return t('filter.one', { dimension: name, value: valueLabel(dimension, only, t) })
}

function FilterMenu({ dimension, filter, onChange, t }: {
  dimension: ReviewFilterDimension
  filter: ReviewFilter
  onChange: (next: ReviewFilter) => void
  t: Translate
}): ReactNode {
  const [open, setOpen] = useState(false)
  const selected: readonly string[] = filter[dimension]
  const items: MenuEntry[] = FILTER_VALUES[dimension].map(value => ({ id: value, label: valueLabel(dimension, value, t) }))
  const trigger = (
    <Button
      variant="outline"
      size="sm"
      aria-haspopup="menu"
      aria-expanded={open}
      data-auto-review-filter={dimension}
      onClick={() => { setOpen(!open) }}
    >
      {filterLabel(dimension, selected, t)}
      <IconChevronDownOutlineRegular size={12} />
    </Button>
  )
  return (
    <Menu
      open={open}
      anchor={trigger}
      items={items}
      portal
      selectedIds={selected}
      onSelect={(id) => { onChange(toggleFilter(filter, dimension, id)) }}
      onClose={() => { setOpen(false) }}
    />
  )
}

function RowDetails({ row, t }: { row: ReviewedCall; t: Translate }): ReactNode {
  switch (row.decider) {
    case 'reviewer': return (
      <>
        {row.rationale !== undefined && <p className={css.rationale}>{row.rationale}</p>}
        {row.rejectedSiblings !== undefined && (
          <p className={css.note}>{t('row.stopped', { calls: row.rejectedSiblings.join(', ') })}</p>
        )}
        {row.route !== undefined && <p className={css.note}>{t('row.model', { model: `${row.route.provider}/${row.route.model}` })}</p>}
      </>
    )
    case 'user':
    case 'nobody': return row.failure === undefined
      ? null
      : <p className={css.note}>{t('row.failure', { cause: row.failure.message })}</p>
    case 'safe-call': return null
    /* v8 ignore next -- unreachable: the switch covers the closed union. */
    default: return assertNever(row, 'Auto review decider')
  }
}

function ReviewRow({ row, t }: { row: ReviewedCall; t: Translate }): ReactNode {
  return (
    <li className={css.row} data-auto-review-row={row.callId} data-outcome={row.outcome}>
      <div className={css.rowHead}>
        <span className={css.tool}>{row.toolName}</span>
        {row.count > 1 && <span className={css.position}>{t('row.call', { index: row.index, count: row.count })}</span>}
        <span className={css.outcome} data-outcome={row.outcome}>{valueLabel('outcome', row.outcome, t)}</span>
      </div>
      <div className={css.tagLine}><ReviewTag row={row} t={t} /></div>
      <RowDetails row={row} t={t} />
    </li>
  )
}

/**
 * Render the panel: filters, then the matching calls, newest first.
 * @param props - the Session projection hook and copy.
 * @returns the panel body.
 */
export function ReviewPanel({ useProjection, t }: ReviewPanelProps): ReactNode {
  const view = useProjection('autoReview')
  // Newest response first; the calls of one response keep their order.
  const rows = useMemo(() => reviewedCalls(view === undefined ? undefined : { responses: [...view.responses].reverse() }), [view])
  const [filter, setFilter] = useState<ReviewFilter>(NO_FILTER)
  const shown = useMemo(() => filterReviewedCalls(rows, filter), [rows, filter])
  if (rows.length === 0) return <div className={css.panel} data-auto-review-panel=""><p className={css.empty}>{t('panel.empty')}</p></div>
  return (
    <div className={css.panel} data-auto-review-panel="">
      <div className={css.filters} role="group" aria-label={t('panel.label')}>
        {FILTER_DIMENSIONS.map(dimension => (
          <FilterMenu key={dimension} dimension={dimension} filter={filter} onChange={setFilter} t={t} />
        ))}
      </div>
      <div className={css.summary}>
        <span role="status">{t('panel.count', { shown: shown.length, total: rows.length })}</span>
        {filterActive(filter) && (
          <Button variant="ghost" size="sm" onClick={() => { setFilter(NO_FILTER) }}>{t('panel.clear')}</Button>
        )}
      </div>
      {shown.length === 0
        ? <p className={css.empty}>{t('panel.noMatch')}</p>
        : (
          <ul className={css.list} aria-label={t('panel.label')}>
            {shown.map(row => <ReviewRow key={row.key} row={row} t={t} />)}
          </ul>
        )}
    </div>
  )
}
