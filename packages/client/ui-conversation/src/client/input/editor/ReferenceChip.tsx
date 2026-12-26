/**
 * Visual body of one inline reference chip: the DecoratorNode's React
 * face. Pure display — identity, invalidation, and lifecycle live on the
 * ReferenceChipNode; this component renders whatever the node carries.
 */
import clsx from 'clsx'
import type { ReactNode } from 'react'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ReferenceIconRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ReferenceIconKind } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './ReferenceChip.module.css'
import referenceCss from './composer-editor.module.css'

/** Display inputs of one chip (the node's cached owner projections). */
export interface ReferenceChipData {
  readonly source: string
  readonly reference: string
  readonly label: string
  /** Domain glyph; absent renders the trigger marker instead of an icon. */
  readonly appearance?: ReferenceIconKind | undefined
  /** Owner-resolution failure styling bit. */
  readonly invalid: boolean
}

/** The composer supplies its Session's icon renderer when mounting the portal. */
export interface ReferenceChipProps extends ReferenceChipData {
  readonly renderSlot: PropsRenderSlots<'conversation.input.reference.icon'>['renderSlot']
}

/**
 * Render one inline reference chip.
 * @param props - label, optional domain glyph, and the invalid bit.
 * @returns the chip body (icon + truncating label).
 */
export function ReferenceChip({ source, reference, label, appearance, invalid, renderSlot }: ReferenceChipProps): ReactNode {
  const fallback = appearance === undefined
    ? <span className={css.marker} aria-hidden>@</span>
    : <ReferenceIconRegular kind={appearance} size={14} className={css.icon} />
  return (
    <span className={clsx(referenceCss.reference, css.chip, (appearance === 'file' || appearance === 'browser-tab') && !invalid && referenceCss.openable, invalid && css.invalid)} title={label}>
      {invalid ? fallback : renderSlot('conversation.input.reference.icon',
        { reference, size: 14, className: css.icon }, { entryKey: source, fallback })}
      <span className={css.label}>{label}</span>
    </span>
  )
}
