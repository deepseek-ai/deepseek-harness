/**
 * The label of a changed file in a file's header and the thread list: its name, then its directory in smaller subdued
 * type, each on one line that ends in an ellipsis when space runs out, with the complete path in a tooltip.
 */

import type { CSSProperties, ReactNode } from 'react'
import clsx from 'clsx'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { pathPartsOf } from '@deepseek-ai/dsh-util-workspace-path'
import css from './FileLabel.module.css'

/** Characters of a directory that show before it gives up its place: a shorter stub tells nothing of the path. */
const DIRECTORY_FLOOR = 12

/** Hover delay before the complete path shows, so moving across a list does not flash it. */
const TOOLTIP_DELAY_MS = 500

/**
 * Render a changed file's name and directory. The directory takes only the space the name leaves and shortens at its
 * end; it shows nothing once fewer than {@link DIRECTORY_FLOOR} of its characters fit. The name then shortens at its
 * end. Assistive technology reads the complete path.
 * @param props.path - the file's path in the repository.
 * @param props.tooltip - the hover text, such as both paths of a renamed file; defaults to the path.
 * @param props.className - class of the outer element, which callers size within their row.
 * @returns the label.
 */
export function FileLabel({ path, tooltip, className }: {
  readonly path: string
  readonly tooltip?: string | undefined
  readonly className?: string | undefined
}): ReactNode {
  const { directory, name } = pathPartsOf(path)
  const folder = directory.replace(/[/\\]$/, '')
  // By characters, so a surrogate pair counts once; `ch` over-measures a little in a proportional font, which only
  // hides a directory a few pixels early.
  const floor: CSSProperties & { '--forge-directory-floor': string } = {
    '--forge-directory-floor': `${Math.min(Array.from(folder).length, DIRECTORY_FLOOR)}ch`,
  }
  return (
    <Tooltip label={tooltip ?? path} side="bottom" portal delayMs={TOOLTIP_DELAY_MS} maxWidth={360}>
      <span className={clsx(css.label, className)} data-forge-file-label="">
        <span className={css.parts} aria-hidden="true">
          <span className={css.name}>{name}</span>
          {folder !== '' && <span className={css.directory} style={floor}>{folder}</span>}
        </span>
        <span className={css.visuallyHidden}>{path}</span>
      </span>
    </Tooltip>
  )
}
