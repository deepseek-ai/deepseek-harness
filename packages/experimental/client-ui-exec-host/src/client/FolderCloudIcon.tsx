/** Glyph of the header action that adds a folder on another machine. */

import type { ReactNode } from 'react'
import { ICON_REGULAR_STROKE } from '@deepseek-ai/dsh-client-ui-primitives/client'

/**
 * Draw the 16px outline of a folder that is open at its lower right, with a cloud in that corner.
 *
 * The shared product icon set has no glyph for a folder on another machine, so this package draws the one its own
 * button needs, at that set's regular stroke, which stays one CSS pixel at any size.
 * @returns the decorative glyph.
 */
export function FolderCloudIcon(): ReactNode {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      stroke="currentColor"
      strokeWidth={ICON_REGULAR_STROKE}
    >
      <path vectorEffect="non-scaling-stroke" d="M6.25 13.433H2.949C2.397 13.433 1.949 12.985 1.949 12.433V3.567C1.949 3.015 2.397 2.567 2.949 2.567H5.545C5.79 2.567 6.02 2.657 6.207 2.818L7.828 4.25C8.01 4.41 8.245 4.5 8.49 4.5H12.933C13.485 4.5 13.933 4.948 13.933 5.5V7.55" />
      <path vectorEffect="non-scaling-stroke" d="M8.952 13.433A1.25 1.25 0 1 1 9.01 10.934A2.05 2.05 0 1 1 13.099 10.633A1.4 1.4 0 1 1 13.102 13.433Z" />
    </svg>
  )
}
